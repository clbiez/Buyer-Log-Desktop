'use strict';
/* Sipariş checklist'leri (2026-12-16): kullanıcının kurduğu, koşula uyan siparişlerde
   tek "Checklist" sütununda etiket olarak görünen, aşamaları kullanıcı adlı kişisel
   kontrol listeleri. Saf motor: tanım/ilerleme deposu, formül (CP kural motoru) ile
   eşleşme, etiket durumları, filtre/metin, LCW AI cevabı okuma ve taslak doğrulama. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../public/order-checklists');
const Rules = require('../public/cp-rules-engine');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

const FABRIC = { id: 'chk_fabric1', name: 'Fabric booking', formula: '=AND([@stage]="PRODUCTION",[@daysToLoad]<=30)', steps: [] };
const PORTAL = { id: 'chk_portal1', name: 'Portal girişi', formula: '=AND([Line]="DTR",IN([License],"A","B","C","D","E"))', steps: ['Talep', 'Girildi', 'Onaylandı'] };

function facts(row, derived) { return { row, derived: derived || {} }; }

test('storage keys never fall under the retired CP Checklist prefixes', () => {
  assert.equal(C.PREFIX, 'bl.orderChecklists.v1.');
  for (const retired of ['lcw.cp.checklist.', 'lcw.cp.rules.checklist.']) {
    assert.ok(!C.DEFS_KEY.startsWith(retired) && !C.PROGRESS_KEY.startsWith(retired));
  }
  // Kişisel depo hesapla taşınır: sunucu ve istemci senkron listelerinde aynı önek.
  assert.match(read('server/lib/user-preferences.js'), /'bl\.orderChecklists\.v1\.'/);
  assert.match(read('public/user-storage.js'), /'bl\.orderChecklists\.v1\.'/);
});

test('definitions are normalized: no built-ins, limits, unique ids/names, clean steps', () => {
  assert.deepEqual(C.parseDefs('').items, [], 'nothing is built in');
  assert.deepEqual(C.parseDefs('not json').items, []);
  const steps = ['  Talep  ', 'Girildi', 'girildi', '', 'x'.repeat(80), ...Array.from({ length: 12 }, (_, i) => `S${i}`)];
  const parsed = C.parseDefs(JSON.stringify({ v: 1, items: [
    { id: 'chk_a1', name: '  Fabric   booking ', formula: '=[Line]="DTR"', steps },
    { id: 'chk_a1', name: 'Duplicate id', formula: '=TRUE' },
    { id: 'bad id', name: 'fabric BOOKING', formula: '=TRUE' },
    { id: 'chk_b2', name: '', formula: '=TRUE' },
    { id: 'chk_c3', name: 'No formula', formula: '' },
  ] }));
  assert.equal(parsed.items.length, 1, 'duplicate id/name, nameless and formula-less items are dropped');
  const item = parsed.items[0];
  assert.equal(item.name, 'Fabric booking');
  assert.equal(item.enabled, true);
  assert.deepEqual(item.steps.slice(0, 3), ['Talep', 'Girildi', 'x'.repeat(C.LIMITS.step)]);
  assert.equal(item.steps.length, C.LIMITS.steps);
  const many = C.parseDefs(JSON.stringify({ items: Array.from({ length: 50 }, (_, i) => ({ id: `chk_n${i}`, name: `N${i}`, formula: '=TRUE' })) }));
  assert.equal(many.items.length, C.LIMITS.checklists);
  const round = C.parseDefs(C.serializeDefs(parsed));
  assert.deepEqual(round.items, parsed.items, 'serialize/parse round-trips');
  assert.match(C.normalizeChecklist({ name: 'x', formula: '=TRUE' }).id, /^chk_[a-z0-9]{6,}$/);
  const noted = C.normalizeChecklist({ name: 'x', formula: '=TRUE', note: `  Üretimdeki  siparişler ${'y'.repeat(400)}` });
  assert.equal(noted.note.indexOf('Üretimdeki siparişler'), 0, 'note is a trimmed plain sentence');
  assert.equal(noted.note.length, C.LIMITS.note);
  assert.equal(C.normalizeChecklist({ name: 'x', formula: '=TRUE' }).note, '');
});

test('conditions use the CP rule formula engine: columns, derived fields, TODAY, OR/AND', () => {
  const compiled = C.compile([FABRIC, PORTAL, { id: 'chk_off1', name: 'Off', formula: '=TRUE', enabled: false }], Rules);
  assert.equal(compiled.list.length, 2, 'disabled checklists are not evaluated');
  assert.equal(compiled.needsDerived, true, 'a formula reading @fields needs the decision facts');
  const dtrA = facts({ Line: 'DTR', License: 'A' }, { '@stage': 'PRODUCTION', '@daysToLoad': 12 });
  assert.deepEqual(C.matchIds(compiled, dtrA), ['chk_fabric1', 'chk_portal1']);
  const loaded = facts({ Line: 'DTR', License: 'Z' }, { '@stage': 'LOADING', '@daysToLoad': 3 });
  assert.deepEqual(C.matchIds(compiled, loaded), []);
  // Bilinmeyen değer eşleşmez (kural motoru §4): boş yükleme günü 30'dan küçük sayılmaz.
  assert.deepEqual(C.matchIds(compiled, facts({}, { '@stage': 'PRODUCTION' })), []);
  const columnsOnly = C.compile([PORTAL], Rules);
  assert.equal(columnsOnly.needsDerived, false, 'column-only formulas never pay for decision facts');
  const days = C.compile([{ id: 'chk_d1', name: 'Days', formula: '=DAYS_BETWEEN(TODAY(),[Ex-factory])<=30' }], Rules);
  assert.deepEqual(C.matchIds(days, { row: { 'Ex-factory': '2026-12-20' }, derived: {}, today: '2026-12-16' }), ['chk_d1']);
  assert.deepEqual(C.matchIds(days, { row: { 'Ex-factory': '2027-03-01' }, derived: {}, today: '2026-12-16' }), []);
  const broken = C.compile([{ id: 'chk_x1', name: 'Broken', formula: '=AND(' }], Rules);
  assert.equal(broken.list[0].error.length > 0, true, 'an invalid saved formula never matches and reports its error');
  assert.deepEqual(C.matchIds(broken, dtrA), []);
});

test('tags: open → progress → done; single-step checklist; progress kept per line and checklist', () => {
  const defs = C.parseDefs(JSON.stringify({ items: [FABRIC, PORTAL] }));
  let progress = C.parseProgress('');
  const key = '1001|MODEL A|C01';
  let tags = C.tagsFor(['chk_fabric1', 'chk_portal1'], defs, progress.p[key]);
  assert.deepEqual(tags.map(t => [t.id, t.state, t.done, t.total]), [['chk_fabric1', 'open', 0, 1], ['chk_portal1', 'open', 0, 3]]);
  progress = C.setProgress(progress, key, 'chk_portal1', 2, 1000);
  progress = C.setProgress(progress, key, 'chk_fabric1', 1, 1001);
  tags = C.tagsFor(['chk_fabric1', 'chk_portal1'], defs, progress.p[key]);
  assert.deepEqual(tags.map(t => t.state), ['done', 'progress']);
  assert.equal(tags[1].lastStep, 'Girildi');
  assert.equal(tags[1].nextStep, 'Onaylandı');
  assert.equal(C.plainText(tags), '✓ Fabric booking · Portal girişi (2/3 Girildi)');
  assert.deepEqual(C.filterTokens(tags), ['✓ Fabric booking', 'Portal girişi']);
  assert.equal(C.plainText([]), '', 'no checklist → empty cell');
  // Geri alma: 0 kaydı siler; adım sayısının üstü sınırlanır.
  progress = C.setProgress(progress, key, 'chk_fabric1', 0, 1002);
  assert.equal(progress.p[key].chk_fabric1, undefined);
  progress = C.setProgress(progress, key, 'chk_portal1', 99, 1003, 3);
  assert.equal(progress.p[key].chk_portal1.d, 3);
  const round = C.parseProgress(C.serializeProgress(progress));
  assert.deepEqual(round.p, progress.p);
});

test('progress is pruned when a checklist is deleted or loses steps, and is capped', () => {
  const defs = C.parseDefs(JSON.stringify({ items: [{ ...PORTAL, steps: ['Tek'] }] }));
  let progress = C.parseProgress(JSON.stringify({ v: 1, p: {
    a: { chk_portal1: { d: 3, t: 5 }, chk_gone: { d: 1, t: 5 } },
    b: { chk_gone: { d: 1, t: 4 } },
  } }));
  progress = C.pruneProgress(progress, defs);
  assert.deepEqual(progress.p, { a: { chk_portal1: { d: 1, t: 5 } } });
  const big = { v: 1, p: {} };
  for (let i = 0; i < C.LIMITS.progress + 50; i++) big.p[`k${i}`] = { chk_portal1: { d: 1, t: i } };
  const capped = C.pruneProgress(C.parseProgress(JSON.stringify(big)), defs);
  assert.equal(Object.keys(capped.p).length, C.LIMITS.progress, 'oldest entries go first');
  assert.ok(!capped.p.k0 && capped.p[`k${C.LIMITS.progress + 49}`]);
});

test('draft validation: name, unique name, valid formula with known fields, no rule references', () => {
  const fields = ['Line', 'License', '@stage', '@daysToLoad', 'Ex-factory'];
  const ok = C.validateDraft({ name: 'Portal', formula: PORTAL.formula, steps: ['A'] }, { fieldIds: fields, existing: [] });
  assert.equal(ok.ok, true);
  const codes = draft => C.validateDraft(draft, { fieldIds: fields, existing: [{ id: 'chk_other', name: 'Portal' }] }).errors.map(e => e.code);
  assert.deepEqual(codes({ name: '', formula: PORTAL.formula }), ['NAME_REQUIRED']);
  assert.deepEqual(codes({ name: 'portal', formula: PORTAL.formula }), ['NAME_DUPLICATE']);
  assert.deepEqual(codes({ id: 'chk_other', name: 'Portal', formula: PORTAL.formula }), [], 'editing itself is not a duplicate');
  assert.deepEqual(codes({ name: 'X', formula: '' }), ['FORMULA_REQUIRED']);
  assert.deepEqual(codes({ name: 'X', formula: '=[Nope]="1"' }), ['FORMULA_INVALID']);
  assert.deepEqual(codes({ name: 'X', formula: '=[@rule:abc]="matched"' }), ['FORMULA_INVALID']);
  const err = C.validateDraft({ name: '', formula: '' }, { fieldIds: fields }).errors[0];
  assert.ok(err.tr && err.en, 'every error carries TR and EN text');
});

test('LCW AI answer: build / clarify / unsupported; display labels become field ids', () => {
  const catalog = { derived: Rules.DERIVED_FIELDS, columns: [{ id: 'Line', tr: 'Line', en: 'Line' }, { id: 'License', tr: 'Lisans', en: 'License' }] };
  const build = C.readAiResult({ data: { mode: 'build', name: 'Fabric booking', formula: '```formula\n=AND([Aşama]="PRODUCTION",[Yüklemeye kalan gün]<=30)\n```', steps: ['Rezervasyon', ' Onay '], explanation: 'ok', assumptions: ['30 gün'] } }, { catalog, Rules });
  assert.equal(build.mode, 'build');
  assert.equal(build.formula, '=AND([@stage]="PRODUCTION",[@daysToLoad]<=30)');
  assert.deepEqual(build.steps, ['Rezervasyon', 'Onay']);
  assert.deepEqual(build.assumptions, ['30 gün']);
  const clarify = C.readAiResult({ data: { mode: 'clarify', question: 'Hangi sütun?', options: ['Line', 'Special Code', '', 'a', 'b', 'c', 'd'] } }, { catalog, Rules });
  assert.equal(clarify.mode, 'clarify');
  assert.deepEqual(clarify.options, ['Line', 'Special Code', 'a', 'b', 'c', 'd'].slice(0, 6));
  assert.equal(C.readAiResult({ data: { mode: 'unsupported', explanation: 'no' } }, { catalog, Rules }).mode, 'unsupported');
  assert.equal(C.readAiResult({ data: { mode: 'build', name: 'x', formula: '' } }, { catalog, Rules }).mode, 'error');
  assert.equal(C.readAiResult(null, { catalog, Rules }).mode, 'error');
});

test('preview counts matching rows and samples order codes', () => {
  const compiled = C.compile([PORTAL], Rules);
  const rows = [{ 'Order Code': '1', 'Model Name': 'A', Line: 'DTR', License: 'B', 'Order Quantity': 10 },
    { 'Order Code': '2', 'Model Name': 'B', Line: 'DTR', License: 'Q', 'Order Quantity': 5 },
    { 'Order Code': '3', 'Model Name': 'C', Line: 'dtr', License: 'e', 'Order Quantity': 7 }];
  const result = C.preview(compiled.list[0], rows.map(row => facts(row)), rows);
  assert.equal(result.count, 2, 'text comparison is case-insensitive like the rule engine');
  assert.equal(result.total, 3);
  assert.deepEqual(result.sample, ['1 A', '3 C']);
});

test('LCW AI checklists contract: mode build/clarify/unsupported, steps list and planner rules', () => {
  const prompt = require('../server/lib/lcwai/lcwai-prompt');
  const contract = prompt.contractFor('checklists');
  assert.ok(contract, 'contract is registered in the single CONTRACTS registry');
  for (const field of ['mode', 'name', 'formula', 'steps', 'question', 'options', 'assumptions', 'explanation', 'warnings']) assert.ok(contract.fields[field], field);
  assert.equal(contract.fields.steps.type, 'string[]');
  const built = prompt.buildPrompt({ source: 'checklists', task: 'DTR siparişlerde portal girişi', context: { today: '2026-12-16' }, guide: '# guide', lang: 'tr' });
  assert.match(built.prompt, /CHECKLIST/);
  assert.match(built.prompt, /mode="clarify"/);
  assert.doesNotMatch(built.prompt, /Soru sorma; en iyi cevabını ver/, 'the checklist planner may ask one clarifying question');
  const parsed = prompt.parseStructured(JSON.stringify({ mode: 'build', name: 'X', formula: '=TRUE', steps: ['A', 'B'], explanation: '' }), 'checklists');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.data.steps, ['A', 'B']);
});

/* ------------------------------------------------------------------ arayüz
   order-checklists-ui.js gerçek DOM olmadan, yalnız ihtiyaç duyduğu küresellerle yüklenir. */
function loadUi(options) {
  const vm = require('node:vm');
  const store = new Map(Object.entries(options.storage || {}));
  const listeners = [];
  const window = {
    BLOrderChecklists: C,
    BLCpRulesEngine: Rules,
    BLStorage: { getItem: key => (store.has(key) ? store.get(key) : null), setItem: (key, value) => store.set(key, String(value)) },
    BLCpChecklistHost: { columnKey: 'Checklists', loadedRows: () => null },
    BLCpAssistant: options.assistant,
    BLPerf: { ensureFeature: () => Promise.resolve() },
    BL_CP_DECISION_DATA_REVISION: () => 1,
    addEventListener: () => {},
  };
  const document = { addEventListener: (type) => listeners.push(type), querySelectorAll: () => [], documentElement: { lang: 'tr' } };
  const context = vm.createContext({ window, document, appLang: options.lang || 'tr', lineKeyOfRow: row => String(row['Order Code'] || ''), setTimeout: () => 0, clearTimeout: () => {}, requestAnimationFrame: () => 0, performance: { now: () => 0 }, CSS: { escape: value => value }, console, Promise, Map, Set, WeakMap, Date, Math, JSON, Number, String, Array, Object, Boolean, RegExp });
  vm.runInContext(read('public/order-checklists-ui.js'), context, { filename: 'order-checklists-ui.js' });
  return { ui: window.BLOrderChecklistsUI, store, listeners };
}
// vm içindeki diziler başka realm'den gelir; karşılaştırmadan önce düz veriye çevrilir.
const plain = value => JSON.parse(JSON.stringify(value));

test('UI: Checklist cell shows one tag per matching checklist, empty cell otherwise, escapes user text', () => {
  const defs = C.serializeDefs({ items: [
    { id: 'chk_xss1', name: '<img src=x onerror=alert(1)>', formula: '=[Line]="DTR"', steps: [] },
    { id: 'chk_portal1', name: 'Portal girişi', formula: '=[Line]="DTR"', steps: ['Girildi', 'Onaylandı'] },
  ] });
  const progress = C.serializeProgress(C.setProgress({ p: {} }, '41001', 'chk_portal1', 1, 1, 2));
  const { ui } = loadUi({ storage: { [C.DEFS_KEY]: defs, [C.PROGRESS_KEY]: progress } });
  const html = ui.cellHtml({ 'Order Code': '41001', Line: 'DTR' });
  assert.doesNotMatch(html, /<img/, 'user-written names are escaped');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /data-chk-key="41001"/);
  assert.match(html, /data-tone="blue"[^>]*>Portal girişi · 1\/2</, 'stage progress is shown on the tag');
  assert.match(html, /data-tone="orange"/, 'an untouched checklist is an open (orange) tag');
  assert.equal(ui.cellHtml({ 'Order Code': '41002', Line: 'KB' }), '<td class="chkTd"></td>', 'no matching checklist → empty cell');
  assert.equal(ui.plainText({ 'Order Code': '41001', Line: 'DTR' }), '<img src=x onerror=alert(1)> · Portal girişi (1/2 Girildi)');
  assert.deepEqual(plain(ui.filterTokens({ 'Order Code': '41002', Line: 'KB' })), []);
});

test('UI: derived-field checklists wait for the decision facts instead of guessing (no ISBLANK false positive)', () => {
  const defs = C.serializeDefs({ items: [
    { id: 'chk_blank1', name: 'Stage unknown', formula: '=ISBLANK([@stage])', steps: [] },
    { id: 'chk_line1', name: 'DTR', formula: '=[Line]="DTR"', steps: [] },
  ] });
  const row = { 'Order Code': '41001', Line: 'DTR' };
  const waiting = loadUi({ storage: { [C.DEFS_KEY]: defs } }).ui;
  assert.deepEqual(plain(waiting.filterTokens(row)), ['DTR'], 'only column-only checklists are evaluated while facts are loading');
  const ready = loadUi({ storage: { [C.DEFS_KEY]: defs }, assistant: { ruleFactsFor: r => ({ row: r, derived: { '@stage': 'PRODUCTION' } }) } }).ui;
  assert.deepEqual(plain(ready.filterTokens(row)), ['DTR']);
  const unknown = loadUi({ storage: { [C.DEFS_KEY]: defs }, assistant: { ruleFactsFor: r => ({ row: r, derived: {} }) } }).ui;
  assert.deepEqual(plain(unknown.filterTokens(row)), ['Stage unknown', 'DTR']);
  assert.equal(loadUi({ storage: {} }).ui.hasChecklists(), false, 'nothing is built in');
});

test('wiring: CP-only lazy column, client-side filter/sort fallback, toolbar entry, lazy feature', () => {
  const app = read('public/app-main.js');
  assert.match(app, /\{k:'Checklists', label:'Checklist', type:'checklist', weight:\d+, group:'Öncelik', defaultHidden:true\}/);
  assert.match(app, /const CP_CHECKLIST_COL=CP_COLS\.find\(c=>c\.type==='checklist'\)\.k;/);
  assert.match(app, /filter\(c=>c\.type!=='plmSample'&&c\.type!=='checklist'\)/, 'Orders does not copy the CP-only column');
  assert.match(app, /const CP_RM_CLIENT_TYPES=new Set\(\[[^\]]*'checklist'[^\]]*\]\);/, 'windowed CP falls back to full rows for this column');
  assert.match(app, /case 'checklist': return cpChecklistCellHtml\(r\);/);
  assert.match(app, /if\(c\.type==='checklist'\) return window\.BLOrderChecklistsUI\?window\.BLOrderChecklistsUI\.plainText\(r\):'';/);
  assert.match(app, /prepared\.kind==='checklist'/);
  assert.match(app, /if\(cpChecklistDefined\(\)\)void cpChecklistEnsure\(\);/, 'files load only when the user has checklists');
  // İlk kayıtta sütun, tablo yeniden çizilmeden önce açılır (aksi halde sonraki çizime kalıyordu).
  const persist = read('public/order-checklists-ui.js').match(/function persistDefs\(items, options\) \{[\s\S]*?\n  \}/)[0];
  assert.ok(persist.indexOf('showColumn()') > 0 && persist.indexOf('showColumn()') < persist.indexOf('host().rerender()'));
  const html = read('public/index.html');
  assert.match(html, /id="cpOrderChecklistsBtn"[^>]*data-i18n-title-tr="[^"]+"[^>]*data-i18n-title-en="[^"]+"/);
  const perf = read('public/perf-runtime.js');
  assert.match(perf, /orderChecklists:\['cp-rules-engine\.js','order-checklists\.js\?rev=\d+','order-checklists-ui\.js\?rev=\d+'\]/);
  assert.match(perf, /orderChecklists:\['automations-fields\.css'\]/);
  // Türetilmiş alanlar öncelik geçişinin aynı analizinden okunur; ısıtma mevcut karar worker'ıdır.
  const assistant = read('public/cp-overview-assistant.js');
  assert.match(assistant, /decisionRuntime\.analysis\(row, ruleFactsCache\.ctx\)/);
  assert.match(assistant, /function warmRuleFacts\(rows\)[\s\S]{0,200}decisionRuntime\.computeAsync\(rows, baseDecisionContext\(\)\)/);
  assert.match(read('public/cp-decision-runtime.js'), /function analysis\(value,context\)\{begin\(\);return row\(value,context\);\}/);
});

/* Yol görünümü (2026-12-19): checklist'ler T&A şablonundaki kişisel kuralla yolda taş olur.
   Kural tanımla birlikte saklanır; anlamı ve sınırları cp-road-engine.js'tedir. */
test('road T&A rule is kept with the definition in shape only and survives editing', () => {
  const item = C.normalizeChecklist({ id: 'chk_ta1', name: 'Kumaş geliş', formula: '=TRUE', ta: { anchor: 'exFactory', offset: -30 } });
  assert.deepEqual(item.ta, { anchor: 'exFactory', offset: -30 });
  assert.equal(C.normalizeChecklist({ name: 'x', formula: '=TRUE' }).ta, null, 'no rule → not on the time axis');
  assert.equal(C.normalizeChecklist({ name: 'x', formula: '=TRUE', ta: { anchor: 'opd', offset: 1.5 } }).ta, null);
  assert.equal(C.normalizeChecklist({ name: 'x', formula: '=TRUE', ta: 'exFactory' }).ta, null);
  assert.deepEqual(C.parseDefs(C.serializeDefs({ items: [item] })).items[0].ta, item.ta, 'round-trips');
  // Checklist penceresinde düzenleme kuralı düşürmez.
  const save = read('public/order-checklists-ui.js').match(/async function saveDraft\(\) \{[\s\S]*?\n  \}/)[0];
  assert.match(save, /ta: existing \? existing\.ta : null/);
});

test('UI: road items carry state, steps, done day and rule; rules and ticks are personal', () => {
  const defs = C.serializeDefs({ items: [
    { id: 'chk_fab1', name: 'Kumaş geliş', formula: '=[Line]="DTR"', steps: [], ta: { anchor: 'exFactory', offset: -30 } },
    { id: 'chk_port1', name: 'Portal upload', formula: '=[Line]="DTR"', steps: ['Foto', 'Ölçü'] },
    { id: 'chk_kb1', name: 'KB only', formula: '=[Line]="KB"', steps: [] },
  ] });
  const doneAt = new Date(2026, 11, 10, 15, 30).getTime();
  const progress = C.serializeProgress(C.setProgress({ p: {} }, '41001', 'chk_fab1', 1, doneAt, 1));
  const { ui, store } = loadUi({ storage: { [C.DEFS_KEY]: defs, [C.PROGRESS_KEY]: progress } });
  const row = { 'Order Code': '41001', Line: 'DTR' };
  const items = plain(ui.roadItems(row));
  assert.deepEqual(items.map(item => [item.id, item.state, item.doneAt, item.rule]), [
    ['chk_fab1', 'done', '2026-12-10', { anchor: 'exFactory', offset: -30 }],
    ['chk_port1', 'open', '', null],
  ], 'done day is the local day of the tick; KB-only checklist does not match');
  assert.deepEqual(items[1].steps, ['Foto', 'Ölçü']);
  assert.deepEqual(plain(ui.roadDefs()).map(def => [def.id, def.name, def.rule]), [
    ['chk_fab1', 'Kumaş geliş', { anchor: 'exFactory', offset: -30 }], ['chk_port1', 'Portal upload', null], ['chk_kb1', 'KB only', null]]);
  assert.equal(ui.setRoadRules({ chk_port1: { anchor: 'opd', offset: 14 }, chk_fab1: null }), true);
  assert.deepEqual(plain(ui.roadDefs()).map(def => def.rule), [null, { anchor: 'opd', offset: 14 }, null]);
  assert.deepEqual(JSON.parse(store.get(C.DEFS_KEY)).items[1].ta, { anchor: 'opd', offset: 14 }, 'saved in the personal store');
  assert.equal(ui.stepRow(row, 'chk_port1', 1), true);
  assert.deepEqual(plain(ui.roadItems(row)).find(item => item.id === 'chk_port1').done, 1);
  assert.equal(ui.stepRow(row, 'chk_port1', -1), true);
  assert.equal(plain(ui.roadItems(row)).find(item => item.id === 'chk_port1').state, 'open');
  assert.equal(ui.stepRow(row, 'chk_kb1', 1), false, 'a checklist that does not match the row is not ticked');
});
