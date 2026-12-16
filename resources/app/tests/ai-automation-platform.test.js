'use strict';

/* Konuşarak otomasyon (2026-12): LCW AI yalnız bir PLAN (JSON) önerir; plan
   sunucuda deterministik olarak verinin gerçek alan/değerlerine karşı denetlenir,
   eksikler seçenekli soruya dönüşür ve otomasyon yalnız kullanıcı onayıyla
   kurulur. Eski "Automation Code" (BUYERLOG_AUTOMATION) dili kaldırıldı; kayıtlı
   eski AI koşulları sessizce kaybolmaz, filtrelere çevrilir ya da otomasyon
   kapatılıp gözden geçirmeye alınır. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const registry = require('../server/lib/ai-capability-registry');
const plan = require('../server/lib/automation-plan');
const legacy = require('../server/lib/automation-legacy-ai');
const recipeStore = require('../server/lib/automation-recipe-store');
const fieldCheck = require('../server/lib/automation-field-check');

const KEYS = ['Order Code', 'Model Name', 'Manufacturer', 'STATUS', 'Ex-factory', 'Aksiyon Önceliği', 'Order Quantity'];
const VALUES = { STATUS: ['Open', 'Closed', 'Cancelled'], Manufacturer: ['Alfa Triko', 'Beta Knit'], 'Aksiyon Önceliği': ['Kritik', 'Bugün Aksiyon', 'Yolunda'] };
const ctx = (extra = {}) => ({
  keys: KEYS,
  resolveKey: (field, list, source) => fieldCheck.resolveKey(field, list, source),
  distinct: key => VALUES[key] || null,
  emailGroups: [{ id: 'group_1', name: 'Planlama' }, { id: 'group_2', name: 'Kalite Ekibi' }],
  selfEmail: 'buyer@example.test',
  recipientKey: list => (list.includes('Manufacturer') ? 'Manufacturer' : ''),
  request: 'test isteği',
  ...extra,
});

test('veri kataloğu kaynağa özeldir: CP alanları INTAKE kataloğuna sızmaz', () => {
  const intake = registry.sourceSpecificFields('intake');
  assert.ok(intake.some(field => field.aliases.includes('Merch Yil Ay')));
  assert.equal(intake.some(field => field.id === 'buyer'), false);
  assert.ok(registry.sourceSpecificFields('cp').some(field => field.id === 'orderStatus'));
  assert.deepEqual([...plan.SOURCES], [...registry.DATASET_IDS], 'plan kaynak listesi katalogla tek liste');
});

test('plan → kapalı dünya tarif: zaman ifadesi, aynı alanda VEYA ve plan', () => {
  const out = plan.compile({
    name: 'Yaklaşan yüklemeler', source: 'cp',
    filters: [
      { field: 'Ex-factory', op: 'within_days', from: 0, to: 7 },
      { field: 'status', op: 'in', values: ['open', 'Closed'] },
    ],
    schedule: { mode: 'weekly', weekdays: ['pazartesi', 'Friday'], time: '9:05' },
    action: { type: 'notify', channels: ['bell'] },
  }, ctx());
  assert.equal(out.ok, true, JSON.stringify(out.issues));
  assert.deepEqual(out.recipe.filters, [
    { field: 'Ex-factory', operator: 'gte', value: '@today' },
    { field: 'Ex-factory', operator: 'lte', value: '@today+7d' },
    { field: 'STATUS', operator: 'in', value: 'Open,Closed' },
  ]);
  assert.deepEqual(out.recipe.schedule, { enabled: true, mode: 'weekly', weekdays: [1, 5], time: '09:05', intervalHours: 24 });
  assert.equal(out.recipe.purpose, 'notify');
  assert.deepEqual(out.recipe.notify.channels, ['bell']);
  assert.equal(out.recipe.steps.length + out.recipe.appActions.length + out.recipe.terminalCode.length, 0, 'AI planı web adımı/kod üretemez');
});

test('bilinmeyen alan ve değer sessizce kabul edilmez; en yakın gerçek seçenekler sorulur', () => {
  const field = plan.compile({ source: 'cp', filters: [{ field: 'Uretici Firma', op: 'eq', value: 'Alfa Triko' }], action: { type: 'notify' } }, ctx());
  assert.equal(field.ok, false);
  assert.equal(field.issues[0].kind, 'field_missing');
  assert.ok(field.issues[0].options.includes('Manufacturer'));
  const value = plan.compile({ source: 'cp', filters: [{ field: 'Aksiyon Önceliği', op: 'eq', value: 'Kiritik' }], action: { type: 'notify' } }, ctx());
  assert.equal(value.ok, false);
  assert.equal(value.issues[0].kind, 'value_unknown');
  assert.equal(value.issues[0].options[0], 'Kritik');
  const op = plan.compile({ source: 'cp', filters: [{ field: 'STATUS', op: 'matches_regex', value: '.*' }], action: { type: 'notify' } }, ctx());
  assert.equal(op.issues[0].kind, 'operator_invalid');
  assert.equal(plan.compile(null, ctx()).ok, false);
});

test('liste değeri ayraç içeremez; "gün içinde" iki koşul sayılır ve 20 sınırı açılmış sayıya uygulanır', () => {
  const single = plan.compile({ source: 'cp', filters: [{ field: 'Manufacturer', op: 'in', values: ['Alfa Triko'] }], action: { type: 'notify' } }, ctx({ distinct: () => null }));
  assert.equal(single.ok, true);
  const one = plan.compile({ source: 'cp', filters: [{ field: 'Manufacturer', op: 'in', values: ['Knit, Ltd'] }], action: { type: 'notify' } }, ctx({ distinct: () => null }));
  assert.deepEqual(one.recipe.filters, [{ field: 'Manufacturer', operator: 'eq', value: 'Knit, Ltd' }], 'tek değer eşittir koşuluna çevrilir');
  const many = plan.compile({ source: 'cp', filters: [{ field: 'Manufacturer', op: 'in', values: ['Knit, Ltd', 'Alfa'] }], action: { type: 'notify' } }, ctx({ distinct: () => null }));
  assert.deepEqual(many.issues.map(issue => issue.kind), ['value_separator']);
  const days = { field: 'Ex-factory', op: 'within_days', from: 0, to: 3 };
  assert.equal(plan.compile({ source: 'cp', filters: Array(10).fill(days), action: { type: 'notify' } }, ctx()).ok, true);
  assert.deepEqual(plan.compile({ source: 'cp', filters: Array(11).fill(days), action: { type: 'notify' } }, ctx()).issues.map(issue => issue.kind), ['too_many_filters']);
});

test('e-posta: adres AI’dan alınmaz; grup adla eşlenir, üretici kipi kart adres defterini kullanır', () => {
  const group = plan.compile({ source: 'cp', action: { type: 'email', to: 'group', group: 'planlama' } }, ctx());
  assert.equal(group.ok, true);
  assert.equal(group.recipe.email.groupId, 'group_1');
  assert.equal(group.recipe.email.deliveryMode, 'draft');
  const address = plan.compile({ source: 'cp', action: { type: 'email', to: 'someone@outside.test' } }, ctx());
  assert.equal(address.ok, false);
  assert.equal(address.issues[0].kind, 'email_group');
  assert.deepEqual(address.issues[0].options, ['Planlama', 'Kalite Ekibi']);
  assert.doesNotMatch(JSON.stringify(address.recipe), /outside\.test/);
  const maker = plan.compile({ source: 'cp', action: { type: 'email', to: 'manufacturer' } }, ctx());
  assert.equal(maker.ok, true);
  assert.equal(maker.recipe.email.recipientMode, 'field');
  assert.equal(maker.recipe.email.recipientField, 'Manufacturer');
  assert.equal(maker.recipe.email.languageMode, 'auto');
  const noField = plan.compile({ source: 'cp', action: { type: 'email', to: 'manufacturer' } }, ctx({ recipientKey: () => '' }));
  assert.equal(noField.issues[0].kind, 'recipient_field_missing');
});

test('"önce/en fazla" koşulu tarihi ya da sayısı boş satırı seçmez: plan görünür "dolu" koşulu ekler', () => {
  const out = plan.compile({ source: 'cp', filters: [{ field: 'Ex-factory', op: 'lt', value: '@today' }, { field: 'Order Quantity', op: 'lte', value: 100 }, { field: 'Order Quantity', op: 'gt', value: 10 }], action: { type: 'notify' } }, ctx());
  assert.equal(out.ok, true, JSON.stringify(out.issues));
  assert.deepEqual(out.recipe.filters, [
    { field: 'Ex-factory', operator: 'not_empty', value: '' },
    { field: 'Ex-factory', operator: 'lt', value: '@today' },
    { field: 'Order Quantity', operator: 'not_empty', value: '' },
    { field: 'Order Quantity', operator: 'lte', value: '100' },
    { field: 'Order Quantity', operator: 'gt', value: '10' },
  ]);
  const { filterRows } = require('../server/lib/dataset-filters');
  const rows = [{ 'Ex-factory': '' }, { 'Ex-factory': '2026-01-05' }, { 'Ex-factory': '2027-01-05' }];
  const resolved = out.recipe.filters.slice(0, 2).map(rule => ({ ...rule, value: rule.value === '@today' ? '2026-12-16' : rule.value }));
  assert.deepEqual(filterRows(rows, resolved), [{ 'Ex-factory': '2026-01-05' }]);
});

test('veri okunamayan kaynakta plan, alan ve değerlerin ilk çalıştırmada denetleneceğini söyler', () => {
  const out = plan.compile({ source: 'intake', filters: [{ field: 'Status', op: 'neq', value: 'Yuklendi' }], action: { type: 'notify' } }, ctx({ keys: [] }));
  assert.equal(out.ok, true);
  assert.ok(out.notes.some(note => /ilk çalıştırmada/.test(note.tr) && /first run/.test(note.en)), JSON.stringify(out.notes));
  const loaded = plan.compile({ source: 'cp', action: { type: 'notify' } }, ctx());
  assert.ok(!loaded.notes.some(note => /ilk çalıştırmada/.test(note.tr)), 'veri okunduysa not yok');
});

test('bana haber ver: e-posta kanalı yalnız kullanıcının kendi profil adresine; adres yoksa not ile düşer', () => {
  const out = plan.compile({ source: 'cp', action: { type: 'notify', channels: ['email', 'inbox'] } }, ctx({ selfEmail: '' }));
  assert.equal(out.ok, true);
  assert.deepEqual(out.recipe.notify.channels, ['inbox']);
  assert.ok(out.notes.some(note => /e-posta|email/i.test(note.tr + note.en)));
  assert.equal(out.recipe.email.groupId, '');
});

test('eski AI koşulları: filtreye çevrilir ama anlam farkı yüzünden otomasyon her durumda kapatılıp gözden geçirmeye alınır', () => {
  const base = { name: 'Eski', source: 'cp', purpose: 'email', enabled: true, schedule: { enabled: true, mode: 'daily', time: '09:00' }, filters: [{ field: 'Manufacturer', operator: 'eq', value: 'Alfa Triko' }] };
  const ok = recipeStore.normalizeRecipe({ ...base, ai: { origin: 'ai_import', sourceCode: 'BUYERLOG_AUTOMATION 1.0', definition: { conditions: [
    // Eski derleyicinin kaydettiği biçim: { kind:'function', function:'DAYS_UNTIL', args:[alan] }.
    { kind: 'function', function: 'DAYS_UNTIL', args: ['Ex-factory'], operator: 'between', value: [0, 7] },
    { field: 'STATUS', operator: 'in', value: ['Open', 'Closed'] },
  ] } } });
  /* Eski motor boş/sayısal olmayan hücrede < ve > için false dönüyor, Türkçe
     karakterleri katlıyor ve "0,00"ı 0 sayıyordu; yeni filtre motoru bunları farklı
     değerlendirir. Çeviri görünür olur ama kullanıcı onaylamadan çalışmaz. */
  assert.equal(ok.enabled, false);
  assert.equal(ok.schedule.enabled, false);
  assert.equal(ok.ai.status, 'needs_review');
  assert.equal(ok.ai.legacyUnconverted, 0);
  assert.equal(ok.ai.sourceCode, 'BUYERLOG_AUTOMATION 1.0');
  assert.deepEqual(ok.filters.slice(1), [
    { field: 'Ex-factory', operator: 'gte', value: '@today' },
    { field: 'Ex-factory', operator: 'lte', value: '@today+7d' },
    { field: 'STATUS', operator: 'in', value: 'Open,Closed' },
  ]);
  const again = recipeStore.normalizeRecipe(ok);
  assert.deepEqual(again.filters, ok.filters, 'göç idempotent');
  assert.equal(again.ai.status, 'needs_review', 'kayıttan yeniden okununca gözden geçirme düşmez');
  const acknowledged = recipeStore.normalizeRecipe({ ...ok, enabled: true, ai: { ...ok.ai, status: 'active' } });
  assert.equal(acknowledged.enabled, true, 'kullanıcı onayından sonra açılabilir');
  assert.equal(acknowledged.ai.status, 'active');
  const view = fs.readFileSync(path.join(ROOT, 'public/automations.js'), 'utf8');
  assert.match(view, /legacyUnconverted/, 'gözden geçirme metni çevrilen ve çevrilemeyen durumu ayırır');
  const bad = recipeStore.normalizeRecipe({ ...base, ai: { origin: 'ai_import', definition: { conditions: [{ field: 'STATUS', operator: 'in', value: ['A, B'] }] } } });
  assert.equal(bad.enabled, false);
  assert.equal(bad.schedule.enabled, false);
  assert.equal(bad.ai.status, 'needs_review');
  assert.equal(bad.ai.legacyUnconverted, 1);
  assert.deepEqual(bad.filters, base.filters, 'çevrilemeyen koşul yarım uygulanmaz');
  assert.equal(legacy.convertCondition({ field: 'X', operator: 'regex', value: '.*' }), null);
});

test('tarif deposu AI kaynağını sınırlı tutar; sır ve bilinmeyen alan saklanmaz', () => {
  const normalized = recipeStore.normalizeRecipe({ name: 'AI', source: 'cp', purpose: 'notify', ai: {
    origin: 'ai_plan', status: 'active', request: 'x'.repeat(5000), password: 'must-not-persist', token: 'secret',
    plan: { source: 'cp', filters: [] }, sourceCode: 'not for ai_plan',
  } });
  assert.equal(normalized.ai.origin, 'ai_plan');
  assert.equal(normalized.ai.request.length, 2000);
  assert.deepEqual(normalized.ai.plan, { source: 'cp', filters: [] });
  assert.equal(normalized.ai.sourceCode, '');
  assert.equal(Object.prototype.hasOwnProperty.call(normalized.ai, 'password'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(normalized.ai, 'token'), false);
  const huge = recipeStore.normalizeRecipe({ source: 'cp', ai: { origin: 'ai_plan', plan: { blob: 'y'.repeat(30000) } } });
  assert.equal(huge.ai.plan, null);
  assert.equal(recipeStore.normalizeRecipe({ source: 'cp', ai: { origin: 'unknown' } }).ai, null);
  assert.deepEqual(recipeStore.normalizeRecipe({ source: 'cp', purpose: 'notify' }).notify.channels, ['bell', 'inbox']);
});

test('plan ve göç modülleri kod çalıştırma ilkeli içermez', () => {
  for (const file of ['server/lib/automation-plan.js', 'server/lib/automation-legacy-ai.js', 'server/lib/ai-capability-registry.js', 'public/automation-composer.js']) {
    assert.doesNotMatch(read(file), /(?<!\.)\beval\s*\(|(?<!\.)\bnew\s+Function\s*\(|(?<!\.)\bspawn\s*\(|(?<!\.)\bexec\s*\(/, file);
  }
  for (const file of ['automation-language.js', 'ai-automation-compiler.js', 'ai-automation-compatibility.js', 'ai-guide-generator.js']) {
    assert.equal(fs.existsSync(path.join(ROOT, 'server/lib', file)), false, file + ' kaldırıldı');
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'public/ai-automation-import.js')), false, 'harici AI’ya kopyala/yapıştır yolu kaldırıldı');
});

test('otomasyon arayüzü oluşturucuyu tembel yükler; ana iş akışı plan denetimi ve onaydır', () => {
  const runtime = read('public/perf-runtime.js');
  const app = read('public/app-main.js');
  assert.match(runtime, /automations:\['automation-assistant\.js','automation-composer\.js','automations\.js'\]/);
  assert.match(runtime, /if\(name==='automations'&&typeof global\.initAutomationStudio==='function'&&global\.BLAutomationComposer\)return true;/);
  assert.doesNotMatch(app, /initAiAutomationImport/);
  const ui = read('public/automations.js');
  assert.match(ui, /window\.BLAutomationComposer\.mount\(host,/);
  // Modül açılışında alan listesi (veri seti) okunmaz; ana sayfa yalnız kayıtlı durumdan çizilir.
  const init = ui.slice(ui.indexOf('window.initAutomationStudio'));
  assert.doesNotMatch(init.slice(0, 600), /loadFields\(/);
});

test('sunucu planı denetler, yalnız geçerli planı kaydeder ve eski AI uç noktaları kapalıdır', () => {
  const server = read('server/server.js');
  for (const endpoint of ['/api/automations/plan/check', '/api/automations/plan/create', '/api/automations/notices']) assert.ok(server.includes(endpoint), endpoint);
  for (const endpoint of ['/api/automations/ai/capabilities', '/api/automations/ai/guide', '/api/automations/ai/analyze', '/api/automations/ai/preview', '/api/automations/ai/import']) assert.equal(server.includes(endpoint), false, endpoint);
  const create = server.slice(server.indexOf("app.post('/api/automations/plan/create'"));
  assert.match(create.slice(0, 2500), /AUTOMATION_PLAN_INCOMPLETE/);
  assert.match(create.slice(0, 2500), /const normalized=automationNormalizePayload\(recipe,req\.currentUser\.id\),saved=automationRecipeStore\.createRecipe\(/);
  assert.match(server, /AUTOMATION_LEGACY_REVIEW_REQUIRED/);
  assert.doesNotMatch(server, /automationLanguage\.|aiAutomationCompiler|aiAutomationCompatibility/);
});
