'use strict';

/* Konuşarak otomasyon (2026-12) — "Bana haber ver" ve plan yardımcıları.
 *
 * KORUNAN DAVRANIŞLAR
 *  1) Eşleşme varsa çalışma sonucu bir bildirim (result.notice) taşır; yoksa
 *     bildirim üretilmez (her sabah "0 kayıt" gürültüsü yok).
 *  2) E-posta kanalı yalnız kullanıcının KENDİ profil adresine, açılmadan,
 *     taslak üretir; adres yoksa sessizce atlanmaz, sonuçta yazılır.
 *  3) Canlı bildirim sinyali yalnız otomasyonun sahibine gider; yetkilendirici
 *     yoksa hiç gitmez.
 *  4) Zil geçmişine aynı çalışma bir kez eklenir.
 *  5) Tarih koşulu gün.ay.yıl biçimindeki veriyi doğru karşılaştırır.
 *  6) Kullanıcının seçtiği seçenek plana yalnız sorunun işaret ettiği yerde uygulanır.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const { createAutomationExecutor, automationAnalyze } = require('../server/lib/automation-execution-service');
const { compare, filterRows } = require('../server/lib/dataset-filters');
const live = require('../server/lib/live-events');
const composer = require('../public/automation-composer.js');

function executor({ selfEmail = 'me@example.test', drafts = [] } = {}) {
  return createAutomationExecutor({
    automationDataset: async () => { throw new Error('dataset verilmeli'); },
    automationAnalyze,
    automationRunAppActions: async () => { throw new Error('notify uygulama eylemi çalıştırmaz'); },
    automationSteps: () => { throw new Error('notify web adımı çalıştırmaz'); },
    agentBrowserConnector: { run: async () => { throw new Error('notify tarayıcı açmaz'); } },
    automationSplitRecipients: () => { throw new Error('notify alıcı bölmez'); },
    automationEmailGroup: () => { throw new Error('notify gruba yazmaz'); },
    automationEmail: { createDraft: async input => { drafts.push(input); return { filename: `d${drafts.length}.eml`, opened: false }; } },
    backlogAutomation: { resolveCommunicationLanguage: () => 'tr' },
    createAuthorityGuard: () => async () => ({ id: 'u1' }),
    automationSelfEmail: () => selfEmail,
    automationNoticeRow: row => row['Order Code'],
  });
}
const ROWS = [{ 'Order Code': 'PO-1', Manufacturer: 'Alfa' }, { 'Order Code': 'PO-2', Manufacturer: 'Alfa' }, { 'Order Code': 'PO-3', Manufacturer: 'Beta' }];
const RECIPE = { id: 'r1', name: 'Kritikler', purpose: 'notify', source: 'cp', notify: { channels: ['bell', 'inbox', 'email'], message: 'Kontrol et' }, analysis: { groupBy: 'Manufacturer', operation: 'count', topN: 5 }, email: { reportFields: ['Order Code'], languageMode: 'en' } };
const dataset = rows => ({ total: 10, matched: rows.length, items: rows, sample: rows.slice(0, 5) });

test('notify: eşleşme bildirimi üretir; e-posta kanalı yalnız kendi adrese açılmamış taslaktır', async () => {
  const drafts = [];
  const result = await executor({ drafts })('u1', { id: 'u1' }, RECIPE, { dataset: dataset(ROWS), trigger: 'schedule' });
  assert.equal(result.notice.matched, 3);
  assert.equal(result.notice.total, 10);
  assert.equal(result.notice.message, 'Kontrol et');
  assert.deepEqual(result.notice.channels, ['bell', 'inbox', 'email']);
  assert.deepEqual(result.notice.sample, ['PO-1', 'PO-2', 'PO-3']);
  assert.equal(result.notice.summary[0].key, 'Alfa');
  assert.equal(drafts.length, 1);
  assert.deepEqual(drafts[0].to, ['me@example.test']);
  assert.deepEqual([drafts[0].cc, drafts[0].bcc], [[], []]);
  assert.equal(drafts[0].open, false);
  assert.equal(drafts[0].language, 'en');
  assert.match(result.notice.emailDraft, /\/api\/automations\/mail-drafts\/d1\.eml$/);
  assert.equal(result.outcome, 'completed');
});

test('notify: eşleşme yoksa bildirim ve taslak yok; deneme (dry run) taslak üretmez', async () => {
  const drafts = [];
  const none = await executor({ drafts })('u1', { id: 'u1' }, RECIPE, { dataset: dataset([]) });
  assert.equal(none.notice, undefined);
  const dry = await executor({ drafts })('u1', { id: 'u1' }, RECIPE, { dataset: dataset(ROWS), dryRun: true });
  assert.equal(dry.notice.matched, 3);
  assert.equal(drafts.length, 0);
});

test('notify: profilde e-posta yoksa e-posta kanalı sonuçta açıkça atlanmış görünür', async () => {
  const drafts = [];
  const result = await executor({ selfEmail: '', drafts })('u1', { id: 'u1' }, RECIPE, { dataset: dataset(ROWS) });
  assert.equal(result.notice.emailSkipped, 'no_profile_email');
  assert.equal(drafts.length, 0);
});

test('canlı otomasyon bildirimi yetkilendirici yoksa hiç gitmez; varsa yalnız sahibine', async () => {
  const received = [[], []];
  const entries = received.map((list, i) => live.addClient({ write: s => list.push(JSON.parse(s.slice(6))) }, String(i), { req: { id: `u${i}` } }));
  const flush = () => new Promise(resolve => setTimeout(resolve, 450));
  try {
    live.notifyChange('automation-notices', null, { ownerId: 'u0' });
    await flush();
    assert.deepEqual(received, [[], []], 'varsayılan: kapalı');
    live.setReloadAuthorizer((entry, event) => event.area === 'automation-notices' && String(entry.req.id) === String(event.ownerId));
    live.notifyChange('automation-notices', null, { ownerId: 'u0' });
    await flush();
    assert.equal(received[0].length, 1);
    assert.equal(received[0][0].area, 'automation-notices');
    assert.equal(received[1].length, 0);
  } finally {
    for (const entry of entries) live.removeClient(entry);
    live.setReloadAuthorizer(null);
  }
  const server = read('server/server.js');
  assert.match(server, /if \(event\.area === 'automation-notices'\) return Boolean\(event\.ownerId\) && String\(profile\.id\) === String\(event\.ownerId\);/);
  assert.match(server, /const automationScheduledRunner=require\('\.\/lib\/automation-scheduled-runner'\)\.createScheduledRunner\(\{[^\n]*onFinished:automationSignalNotice/);
  const notices = server.slice(server.indexOf("app.get('/api/automations/notices'"));
  assert.match(notices.slice(0, 600), /run\.ownerId===ownerId/, 'yalnız kendi çalışmaları');
});

test('zil: aynı çalışma bildirim geçmişine bir kez eklenir; yetkisiz kullanıcıda istek yok', async () => {
  const history = [], fetches = [], timers = [], store = new Map();
  let allowed = false;
  const listeners = {};
  const window = {
    appLang: 'tr',
    BLStorage: { getItem: key => store.get(key) || null, setItem: (key, value) => store.set(key, value) },
    BLCanAccessArea: area => allowed && area === 'automations',
    notificationHistoryAdd: (...args) => history.push(args),
    showToast: () => {},
    addEventListener: (type, fn) => { listeners[type] = fn; },
    dispatchEvent: () => true,
  };
  const at = new Date().toISOString();
  const context = {
    window, document: { documentElement: { lang: 'tr' } }, CustomEvent: class { constructor(type) { this.type = type; } },
    setTimeout: fn => { timers.push(fn); return timers.length; },
    fetch: async url => { fetches.push(url); return { ok: true, json: async () => ({ notices: [
      { runId: 'run1', recipeName: 'Kritikler', matched: 2, channels: ['bell', 'inbox'], at },
      { runId: 'run2', recipeName: 'Kutu', matched: 1, channels: ['inbox'], at },
    ] }) }; },
  };
  vm.runInNewContext(read('public/automation-notices.js'), context);
  await window.BLAutomationNotices.refresh();
  assert.equal(fetches.length, 0, 'otomasyon yetkisi yokken istek atılmaz');
  allowed = true;
  await window.BLAutomationNotices.refresh();
  await window.BLAutomationNotices.refresh();
  assert.equal(fetches.length, 2);
  assert.equal(history.length, 1, 'yalnız zil kanalı ve yalnız bir kez');
  assert.match(history[0][0], /Kritikler: 2 kayıt koşula uydu/);
  assert.equal(JSON.stringify(history[0][2]), JSON.stringify({ module: 'automations' }));
  assert.equal(window.BLAutomationNotices.list().length, 2, 'İstisna Kutusu listeyi okur');
  assert.equal(typeof listeners['buyerlog:automation-notices-changed'], 'function');
  // Açılışta tek okuma: okunduktan sonra yetki olayı ve zamanlayıcı yeniden istemez.
  listeners['bl:user-access-applied']();
  for (const fn of timers) fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetches.length, 2, 'açılış okumaları tekrar istek atmaz');
  // Elle çalıştırmada kısa uyarı tekrarlanmaz (ekran kendi sonucunu gösterir); planlı çalışmada gösterilir.
  assert.match(read('public/automation-notices.js'), /bell\.filter\(notice => notice\.trigger !== 'manual' && now - Date\.parse\(notice\.at\) < RECENT_MS\)/);
});

test('tarih koşulu gün.ay.yıl ve gün/ay/yıl veriyi gün önce okuyarak karşılaştırır; içermez çalışır', () => {
  assert.equal(compare('20.09.2026', 'gte', '2026-09-01'), true);
  assert.equal(compare('01.09.2026', 'gte', '2026-09-02'), false);
  assert.equal(compare('01/02/2026', 'gt', '2026-01-15'), true, '1 Şubat, 2 Ocak değil');
  assert.equal(compare('2026-09-01', 'lte', '2026-09-01'), true);
  // Geçersiz gün (31 Şubat) 3 Mart'a yuvarlanıp tarih sayılmaz; tarih koşulunu sağlamaz.
  assert.equal(compare('31.02.2026', 'gte', '2026-03-03'), false);
  assert.equal(compare('31.02.2026', 'gt', '2026-01-01'), false);
  assert.equal(compare('2026-02-31', 'gt', '2026-03-02'), false, 'geçersiz ISO gün 3 Mart\'a taşmaz');
  // Karşılaştırma takvim günü düzeyindedir: saat taşıyan hücre o günün dışına düşmez.
  assert.equal(compare('2026-12-16 10:00', 'lte', '2026-12-16'), true);
  assert.equal(compare('2026-12-16T01:00:00', 'gte', '2026-12-16'), true);
  assert.equal(compare('16.12.2026 23:59', 'lte', '2026-12-16'), true);
  assert.equal(compare('2026/12/16', 'gte', '2026-12-16'), true);
  assert.equal(compare('2026.12.17', 'gt', '2026-12-16'), true);
  // Saat dilimli an (JSON'a yazılmış yerel gece yarısı) yerel takvim gününe iner.
  const localMidnight = new Date(2026, 11, 16, 0, 0, 0).toISOString();
  assert.equal(compare(localMidnight, 'gte', '2026-12-16'), true);
  assert.equal(compare(localMidnight, 'lte', '2026-12-16'), true);
  const rows = [{ Durum: 'Yüklendi' }, { Durum: 'Üretimde' }];
  assert.deepEqual(filterRows(rows, [{ field: 'Durum', operator: 'not_contains', value: 'yük' }]), [{ Durum: 'Üretimde' }]);
});

test('oluşturucu: seçilen seçenek yalnız sorunun işaret ettiği yere uygulanır', () => {
  const plan = { source: 'cp', filters: [{ field: 'Uretici', op: 'eq', value: 'Alfa' }, { field: 'Durum', op: 'eq', value: 'Acik' }], action: { type: 'email', to: 'group', group: 'Plan', columns: ['Uretici'] } };
  const field = composer.patchPlan(plan, { kind: 'field_missing', field: 'Uretici' }, 'Manufacturer');
  assert.equal(field.filters[0].field, 'Manufacturer');
  assert.deepEqual(field.action.columns, ['Manufacturer']);
  assert.equal(field.filters[1].field, 'Durum');
  assert.equal(plan.filters[0].field, 'Uretici', 'girdi değişmez');
  const value = composer.patchPlan(plan, { kind: 'value_unknown', index: 1, value: 'Acik', op: 'eq' }, 'Açık');
  assert.equal(value.filters[1].value, 'Açık');
  assert.equal(value.filters[0].value, 'Alfa');
  const group = composer.patchPlan(plan, { kind: 'email_group' }, 'Planlama');
  assert.equal(group.action.group, 'Planlama');
  assert.equal(composer.todayIso(new Date(2026, 11, 5)), '2026-12-05');
});

test('İstisna Kutusu otomasyon uyarılarını CP yetkisinden bağımsız gösterir; uygulama canlı sinyali iletir', () => {
  const inbox = read('public/exception-inbox-view.js');
  assert.match(inbox, /\(notice\.channels\|\|\[\]\)\.includes\('inbox'\)/);
  assert.match(inbox, /T\('Otomasyon uyarıları','Automation alerts'\)/);
  const app = read('public/app-main.js');
  assert.match(app, /payload\.area==='automation-notices'/);
  assert.match(read('public/perf-runtime.js'), /'kpi-groups\.js','automation-notices\.js'/);
});

test('dil değişimi otomasyon kabuğunu yeniden çizer; LCW AI oluşturucu oturumu korunur', () => {
  // Kusur (2026-12 gerçek uygulama denetimi): applyLanguage otomasyon sekmesini hiç
  // yeniden çizmiyordu; sözlük güvenlik ağı örnek cümleleri yarı çeviriyordu.
  assert.match(read('public/app-main.js'), /else if\(tab==='automations'\) window\.BLAutomations\?\.refreshLanguage\?\.\(\);/);
  const ui = read('public/automations.js');
  assert.match(ui, /const kept=composer\?document\.getElementById\('autoComposer'\):null;kept\?\.remove\(\);shellLang=tr\('tr','en'\);/);
  assert.match(ui, /if\(kept\)\{host\.querySelector\('#autoComposer'\)\.replaceWith\(kept\);composer\.render\(\);\}else mountComposer\(\);/);
  // Başka sekmedeyken dil değiştiyse geri dönüşte kabuk yeni dilde çizilir.
  assert.match(ui, /if\(host\.dataset\.ready==='1'\)\{if\(shellLang&&shellLang!==tr\('tr','en'\)\)refreshLanguage\(\);else renderAll\(\);return;\}/);
  // Oluşturucu yeniden çizilirken yazılan istek kaybolmaz.
  const composerSource = read('public/automation-composer.js');
  assert.match(composerSource, /const typed = host\.querySelector\('\[data-composer-input\]'\)\?\.value \|\| '';/);
  assert.match(composerSource, /input\.value = typed;/);
});

test('özet "N gün içinde" çiftini tek cümleyle anlatır; önizleme tarihi gün.ay.yıl', () => {
  const A = require('../public/automation-assistant.js');
  const filters = [{ field: 'Ex-factory', operator: 'gte', value: '@today' }, { field: 'Ex-factory', operator: 'lte', value: '@today+7d' }, { field: 'STATUS', operator: 'eq', value: 'Açık' }];
  assert.deepEqual(A.describeFilters(filters, 'tr'), ['“Ex-factory” “bugün” ile “bugünden 7 gün sonra” arasında', '“STATUS” eşittir “Açık”']);
  assert.deepEqual(A.describeFilters(filters, 'en'), ['“Ex-factory” between “today” and “7 days after today”', '“STATUS” equals “Açık”']);
  // Farklı alanlar birleştirilmez.
  assert.equal(A.describeFilters([{ field: 'A', operator: 'gte', value: '1' }, { field: 'B', operator: 'lte', value: '2' }], 'tr').length, 2);
  assert.match(read('public/automation-composer.js'), /<td>\$\{esc\(cellText\(row\[column\]\)\)\}<\/td>/);
});
