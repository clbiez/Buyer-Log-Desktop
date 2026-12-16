'use strict';
/* v20261216 — Backlog sekmeli düzeni, tembel bölüm yükleme, Teslimat Riski kapsam notu
 * ve pivot "Operasyon Aşaması" kırılımı. Ürün sahibi kararı: önerilerin tamamı kabul. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, 'public', file), 'utf8');
const INDEX = read('index.html');
const OVERVIEW = read('backlog-overview.js');
const DELIVERY = read('backlog-delivery-analysis.js');
const PLAN_ACTUAL = read('backlog-plan-actual.js');
const APP = read('app-main.js');
const V3 = require('../public/backlog-v3-report.js');
const parse = require('../server/lib/parse');

const backlogSection = () => INDEX.slice(INDEX.indexOf('<section id="view-backlog"'), INDEX.indexOf('<section id="view-automations"'));

test('sekme çubuğu ortak sekme sistemine bağlı, adlandırılmış ve TR/EN', () => {
  const section = backlogSection();
  assert.match(section, /<div class="blvTabs" id="backlogTabs" data-bl-tabs="line" role="tablist" aria-label="Backlog bölümleri" data-i18n-aria-label-tr="Backlog bölümleri" data-i18n-aria-label-en="Backlog sections">/);
  const tabs = [...section.matchAll(/<button type="button" role="tab" class="blvTab" id="backlogTab-(\w+)" data-blv-tab="\1" aria-controls="(\w+)" aria-selected="(true|false)" tabindex="(0|-1)"><span data-i18n-tr="([^"]+)" data-i18n-en="([^"]+)">/g)];
  assert.deepEqual(tabs.map(m => m[1]), ['summary', 'flow', 'risk', 'pa', 'pivot']);
  assert.deepEqual(tabs.map(m => m[2]), ['backlogOverview', 'backlogOverview', 'backlogAnalysis', 'backlogPlanActualModule', 'backlogPivotPanel']);
  assert.equal(tabs.filter(m => m[3] === 'true').length, 1, 'tek seçili sekme');
  assert.deepEqual(tabs.map(m => m[6]), ['Summary', 'Flow', 'Delivery Risk', 'Planned vs Actual', 'Pivot']);
  for (const [panel, keys] of [['backlogOverview', 'summary flow'], ['backlogPlanActualModule', 'pa'], ['backlogAnalysis', 'risk'], ['backlogPivotPanel', 'pivot']]) {
    assert.match(section, new RegExp(`id="${panel}"[^>]*role="tabpanel" data-blv-tab-panel="${keys}"`), panel);
  }
  // Pivot tablosu ve ağaç kontrolleri pivot panelinin içinde kalır.
  const pivot = section.slice(section.indexOf('id="backlogPivotPanel"'));
  assert.ok(pivot.indexOf('id="backlogTreeTable"') > 0 && pivot.indexOf('id="backlogCollapseAllBtn"') > 0);
});

test('tüm sekmeler için tek üst eylem çubuğu; Legacy Excel düğmesi aynı kimlik ve etiketle görünür kalır', () => {
  const section = backlogSection();
  const bar = section.slice(section.indexOf('id="backlogTopActions"'), section.indexOf('id="backlogKpi"'));
  const order = ['backlogOverviewFilter', 'backlogOverviewRefresh', 'backlogPivotSettingsBtn', 'backlogExcelOptionsBtn', 'backlogPresentBtn', 'backlogExportBtn', 'backlogExportV3Btn', 'backlogExportV3MenuBtn'];
  const at = order.map(id => bar.indexOf(`id="${id}"`));
  assert.ok(at.every(index => index >= 0), 'eylemler üst çubukta: ' + at.join(','));
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'sıra korunur');
  assert.match(bar, /id="backlogExportBtn"[^>]*><svg class="ic"><use href="#i-download"\/><\/svg> <span data-i18n-tr="Excel Legacy" data-i18n-en="Excel Legacy">Excel Legacy<\/span><\/button>/);
  assert.doesNotMatch(bar, /backlogExportBtn"[^>]*hidden/);
  assert.match(bar, /id="backlogOverviewRefresh"[^>]*data-i18n-title-tr="Seçili sekmeyi yenile" data-i18n-title-en="Refresh the selected tab"/);
  // Genel Bakış'ın ayrı daraltma başlığı kalktı; görünürlüğü sekme belirler.
  assert.doesNotMatch(section, /id="backlogOverviewToggle"/);
});

test('V3 Excel menüsü Escape ile kapanır ve odak açan düğmeye döner', () => {
  const start = APP.indexOf('(function bindBacklogV3Menu(){');
  const block = APP.slice(start, APP.indexOf('})();', start));
  assert.match(block, /e\.key==='Escape'&&!menu\.hidden\)close\(true\)/);
  assert.match(block, /if\(focus\)toggle\.focus\(\)/);
});

/* ---------------------------------------------------------- sekme davranışı (vm) */
function element(id, extra = {}) {
  const listeners = {}, attrs = {}, classes = new Set();
  return Object.assign({ id, innerHTML: '', hidden: false, style: {}, dataset: {}, offsetParent: {}, tabIndex: 0, listeners, attrs,
    classList: { add: c => classes.add(c), remove: c => classes.delete(c), toggle: (c, on) => { if (on === undefined ? !classes.has(c) : on) classes.add(c); else classes.delete(c); }, contains: c => classes.has(c) },
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); }, removeEventListener() {},
    setAttribute(name, value) { attrs[name] = String(value); }, getAttribute: name => (name in attrs ? attrs[name] : null),
    querySelector: () => null, querySelectorAll: () => [], contains: () => true, focus() {} }, extra);
}
function loadTabs(storedTab) {
  const ids = new Map();
  const add = el => { ids.set(el.id, el); return el; };
  const tabs = ['summary', 'flow', 'risk', 'pa', 'pivot'].map(key => add(element('backlogTab-' + key, { dataset: { blvTab: key } })));
  const panels = [['backlogOverview', 'summary flow'], ['backlogAnalysis', 'risk'], ['backlogPlanActualModule', 'pa'], ['backlogPivotPanel', 'pivot']]
    .map(([id, keys]) => add(element(id, { dataset: { blvTabPanel: keys } })));
  add(element('backlogTabs', { querySelectorAll: sel => (sel === '[data-blv-tab]' ? tabs : []) }));
  add(element('backlogContent', { querySelectorAll: sel => (sel === '[data-blv-tab-panel]' ? panels : []) }));
  for (const id of ['backlogOverviewBody', 'backlogOverviewFilter', 'backlogOverviewFilterCount', 'backlogOverviewRefresh']) add(element(id));
  const store = new Map([['lcw.backlog.tab.v1', storedTab]]), requests = [], shown = [], events = [];
  const document = { readyState: 'complete', documentElement: { lang: 'tr' }, body: element('body', { dataset: { activeTab: 'backlog' } }),
    getElementById: id => ids.get(id) || null, addEventListener() {}, dispatchEvent: event => events.push(event.detail.tab),
    createElement: () => element('created') };
  const context = { document, localStorage: { getItem: key => (store.has(key) ? store.get(key) : null), setItem: (key, value) => store.set(key, String(value)) },
    BLBacklogV3Report: V3, BLOrderDecisionEngine: require('../public/order-decision-engine.js'), BL_READ_MODEL_BACKLOG_V3: true, AbortController, URLSearchParams, Date, setTimeout, clearTimeout, DOMException, Intl, console,
    fetch: async url => { requests.push(String(url)); return new Promise(() => {}); },
    requestAnimationFrame: () => 0, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    backlogExportQueryParams: () => ({ format: 'json', lazyDimensions: '1', groupBy: 'stage' }),
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    BLBacklogAnalysis: { onTabShown: () => shown.push('risk') }, BLBacklogPlanActual: { onTabShown: () => shown.push('pa') },
    addEventListener() {}, removeEventListener() {} };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(OVERVIEW, context, { filename: 'backlog-overview.js' });
  const click = key => { const target = { closest: () => tabs.find(tab => tab.dataset.blvTab === key) }; ids.get('backlogTabs').listeners.click.forEach(fn => fn({ target })); };
  return { context, ids, tabs, panels, store, requests, shown, events, click };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 60));

test('gizli sekmedeki Genel Bakış veri istemez; sekme açılınca bir kez ister', async () => {
  const ui = loadTabs('risk');
  assert.equal(ui.context.BLBacklogTabs.mounted(), true);
  assert.equal(ui.context.BLBacklogTabs.active(), 'risk');
  assert.deepEqual(ui.panels.map(panel => panel.hidden), [true, false, true, true], 'yalnız Teslimat Riski paneli görünür');
  assert.deepEqual(ui.tabs.map(tab => tab.attrs['aria-selected']), ['false', 'false', 'true', 'false', 'false']);
  ui.context.BLBacklogOverview.onBacklogRendered({ rowsInputRevision: 'r1' });
  await settle();
  assert.deepEqual(ui.requests, [], 'Teslimat Riski sekmesindeyken Genel Bakış modeli istenmez');
  ui.click('summary');
  await settle();
  assert.equal(ui.requests.filter(url => url === '/api/read-model/backlog/v3').length, 1, 'Özet açılınca model istenir');
  assert.equal(ui.store.get('lcw.backlog.tab.v1'), 'summary', 'seçim hatırlanır');
  assert.deepEqual(ui.panels.map(panel => panel.hidden), [false, true, true, true]);
  assert.equal(ui.panels[0].attrs['aria-labelledby'], 'backlogTab-summary');
  ui.click('pa');
  await settle();
  assert.deepEqual(ui.shown, ['pa'], 'Plan & Gerçekleşen sekmesi açılınca modüle haber verilir');
  assert.deepEqual(ui.events, ['summary', 'pa']);
});

test('Özet ve Akış aynı modelden farklı bölümleri çizer; sekme yoksa eski tek sayfa korunur', () => {
  const start = OVERVIEW.indexOf('function render(){'), end = OVERVIEW.indexOf('\n/* --------------------------------------------------------- tooltip', start);
  const run = (mounted, tab) => {
    const host = { innerHTML: '' };
    const parts = { stageFlow: 'FLOW', hero: 'HERO', specialStrip: 'SPECIAL', qualityStrip: 'QUALITY', groupCard: 'GROUP', flowCard: 'TIMELINE' };
    const context = { $: id => (id === 'backlogOverviewBody' ? host : null), state: { open: true }, filterOpen: false, updateFilterButton() {}, hideTip() {}, loading: false, error: '',
      model: { count: 3 }, remote: null, overviewRequest: null, backendModelEnabled: () => true, R: () => ({}), ensurePriorityIndex() {}, requestAnimationFrame() {},
      tabsMounted: () => mounted, activeTab: tab, overviewTabActive: () => !mounted || tab === 'summary' || tab === 'flow', tips: null, openers: null };
    for (const [name, marker] of Object.entries(parts)) context[name] = () => marker;
    vm.runInNewContext(OVERVIEW.slice(start, end) + '\nrender();', context);
    return host.innerHTML.replace(/<div class="blvGap"><\/div>/, '|');
  };
  assert.equal(run(true, 'summary'), 'FLOWHEROSPECIALQUALITYGROUP');
  assert.equal(run(true, 'flow'), 'TIMELINE');
  assert.equal(run(true, 'risk'), '', 'gizli sekmede çizim yok');
  assert.equal(run(false, 'risk'), 'FLOWHEROSPECIALQUALITYGROUP|TIMELINE');
});

test('Teslimat Riski ve Plan & Gerçekleşen gizli sekmede hesaplamaz, sekme açılınca yeniler', () => {
  const refresh = DELIVERY.slice(DELIVERY.indexOf('async function refresh(force) {'), DELIVERY.indexOf('/* ---', DELIVERY.indexOf('async function refresh(force) {')));
  assert.match(refresh, /if \(tabHidden\(\)\) \{ state\.deferred = true; return; \}/);
  assert.match(DELIVERY, /function onTabShown\(\) \{\n\s*if \(state\.deferred\) void refresh\(false\);/);
  assert.match(DELIVERY, /host\.hidden = tabHidden\(\);/, 'çizim paneli başka sekmede görünür yapmaz');
  assert.match(DELIVERY, /window\.BLBacklogAnalysis = \{[^}]*onTabShown/);
  assert.match(PLAN_ACTUAL, /if\(value&&!data&&!loading&&tabShown\(\)\)void refresh\(\);/);
  assert.match(PLAN_ACTUAL, /if\(state\.open&&tabShown\(\)\)void refresh\(\);\}\}/);
  assert.match(PLAN_ACTUAL, /onTabShown:\(\)=>openModule\(true\)/);
});

/* -------------------------------------------------------- Teslimat Riski kapsamı */
function coverageNote(model, measure = 'qty') {
  const start = DELIVERY.indexOf('  function coverageOf(model) {'), end = DELIVERY.indexOf('  function renderHeader() {', start);
  const context = { model, state: { measure }, measureOf: m => (measure === 'orders' ? m.orders : m.qty), L: (tr, en) => tr, esc: String, int: v => String(Math.round(v)),
    pct: v => '%' + Math.round(v), measureWord: () => (measure === 'orders' ? 'sipariş' : 'adet') };
  return vm.runInNewContext(DELIVERY.slice(start, end) + '\n({coverageOf, html: renderCoverageNote(model)})', context);
}
const outcome = (qty, orders) => ({ qty, orders });

test('Teslimat Riski: hesaplanamayan pay yarıyı geçince kapsam açıkça yazılır', () => {
  const half = coverageNote({ totals: outcome(1000, 10), deliveryOutcome: { UNKNOWN: outcome(600, 6) } });
  assert.match(half.html, /Sonuçlar toplamın yalnız %40 kadarını kapsar/);
  assert.match(half.html, /600 adet için teslimat tahmini hesaplanamadı/);
  assert.match(half.html, /data-outcome="UNKNOWN"/, 'hesaplanamayan siparişler tek tıkla açılır');
  assert.equal(coverageNote({ totals: outcome(1000, 10), deliveryOutcome: { UNKNOWN: outcome(400, 4) } }).html, '', 'çoğunluk hesaplanıyorsa not yok');
  const none = coverageNote({ totals: outcome(1000, 10), deliveryOutcome: { UNKNOWN: outcome(1000, 10) } });
  assert.match(none.html, /Teslimat tahmini hiçbir satır için hesaplanamadı/);
  assert.equal(none.coverageOf({ totals: outcome(1000, 10), deliveryOutcome: { UNKNOWN: outcome(1000, 10) } }).covered, 0);
  // Hiç hesaplanamıyorsa boş sonuç kartları yerine yalnız kurulum çağrısı ve veri kalitesi çizilir.
  const render = DELIVERY.slice(DELIVERY.indexOf('    const computed = coverageOf(model).covered > 0;'), DELIVERY.indexOf('    bind(host);', DELIVERY.indexOf('    const computed = coverageOf(model).covered > 0;')));
  assert.match(render, /\$\{renderTransitRuleWarning\(model\)\}\n\s*\$\{renderCoverageNote\(model\)\}\n\s*\$\{computed \? `\$\{renderOutcomeRow\(model\)\}/);
  assert.match(render, /` : ''\}\n\s*\$\{renderDataQuality\(model\)\}`;/);
});

test('Teslimat Riski başlığı ortak ölçü tanımını gösterir', () => {
  assert.match(DELIVERY, /window\.BLBacklogV3Report\?\.definition\?\.\(key, lang\(\)\)/);
  assert.match(DELIVERY, /<\/button>\$\{definitionMark\('deliveryRisk'\)\}/);
  assert.match(V3.definition('deliveryRisk', 'tr').help, /yol süresi kuralı veya gerekli tarihi olmayan/i);
  assert.match(V3.definition('deliveryRisk', 'en').help, /Unknown\.$/);
});

/* ------------------------------------------------------ pivot: Operasyon Aşaması */
const ov = () => ({ notesmap: {}, submap: {}, suppfobmap: {}, suppfobmetamap: {}, delmap: {}, licensormap: {}, datemap: {}, pricingRules: [], transitRules: [] });
const order = (extra = {}) => ({ ocode: 1001, model: 'DEMO', ccode: '01', colour: 'BLACK', season: 'S7', countryRaw: 'TURKIYE', manufacturer: 'DEMO', category: 'KNIT', buyer: 'BUYER', buyerGrup: 'KIDS', line: 'LINE', qty: 100, kalan: 100,
  opd: new Date(2026, 0, 1), ex: new Date(2026, 10, 1), retail: new Date(2026, 11, 1), mb: new Date(2026, 11, 15), ...extra });

test('pivot Operasyon Aşaması Genel Bakış ile aynı ad ve boru hattı sırasını kullanır', () => {
  const statuses = [['Depoda', 30], ['Retaile Aktarım Bekliyor', 10], ['Yol Operasyonları', 20]];
  const map = parse.parseAntrepoRows(statuses.map(([status, qty], i) => ({ 'Sipariş Kod': 1001, 'Ürün Ad': 'DEMO', 'Renk Kod': '01', 'Supplier Portal Statü': status, 'Yükleme Toplam Adet': qty, 'Net Alım Sipariş Miktarı': 100, Container: 'C' + i }))); // i18n-ignore
  const report = parse.buildBacklogGrouped([order()], map, ov(), { groupBy: ['stage', 'status'] });
  const labels = report.tree.map(node => node.label);
  const expected = V3.PIPELINE_ORDER.map(key => V3.STAGES.find(stage => stage.key === key).tr).filter(label => labels.includes(label));
  assert.deepEqual(labels, expected, 'boru hattı sırası');
  assert.deepEqual(labels, ['Üretimde', 'Yolda', 'Retaile Aktarım Bekliyor', 'Depoda']); // i18n-ignore
  assert.equal(report.tree.reduce((sum, node) => sum + node.qty, 0), report.totalQty, 'aşamalar toplamı Toplam adede eşit');
  assert.ok(report.tree.every(node => Array.isArray(node.children) && node.children.length >= 1), 'ham durum alt kırılımda kalır');
  assert.equal(parse.BACKLOG_DIM_LABELS.stage, 'Operasyon Aşaması'); // i18n-ignore
});

test('pivot varsayılanı aşama ile başlar; eski kayıtlı düzene bir kez eklenir', () => {
  assert.match(APP, /const BACKLOG_DEFAULT_GROUP_BY = \['stage','status','antrepoDate'\];/);
  assert.match(APP, /const BACKLOG_PIVOT_DEFAULTS_VERSION = 2;/);
  const restore = APP.slice(APP.indexOf('function restoreBacklogAutoState'), APP.indexOf('\n}\n', APP.indexOf('function restoreBacklogAutoState')));
  assert.match(restore, /pivotDefaultsVersion/);
  assert.match(restore, /'stage'/);
});

/* ------------------------------------------- Ö7: kullanılmayan Backlog arka planda iş yapmaz */
test('Backlog sol menüde Planla & Yürüt grubunun sonundadır', () => {
  const group = INDEX.slice(INDEX.indexOf('data-i18n-en="Plan &amp; Execute"'), INDEX.indexOf('data-i18n-en="Commercial"'));
  const tabs = [...group.matchAll(/<button data-tab="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(tabs, ['cp', 'orders', 'shipping', 'backlog']);
});

test('yenileme kullanılmayan Backlog için arka plan isteği atmaz; rozet "Bekliyor" göstermez', () => {
  const refresh = APP.slice(APP.indexOf('backlogLoadedOnce=false;backlogPrefetch=null;++backlogFetchGeneration;'), APP.indexOf('// Fiyat & Üretici Analizi hazırladığı'));
  assert.match(refresh, /if\(backlogRecentlyUsed\(\)\)\{\n\s*window\.BLModulePreparation\?\.setStatus\('backlog','loading'\);\n\s*void prefetchBacklogForRefresh\(\)/);
  assert.match(refresh, /\}else window\.BLModulePreparation\?\.setStatus\('backlog','pending'\);/);
  assert.match(APP, /function fetchCurrentBacklog\(\)\{\n.*\n  backlogVisitedThisSession=true;/);
  const fn = APP.slice(APP.indexOf('function backlogRecentlyUsed('), APP.indexOf('\n}\n', APP.indexOf('function backlogRecentlyUsed(')) + 2);
  const run = (visited, stored, now) => vm.runInNewContext(fn + ';backlogRecentlyUsed(now)', { backlogVisitedThisSession: visited, now, BACKLOG_WARMUP_RECENT_DAYS: 14,
    BLStorage: { getItem: () => (stored == null ? null : JSON.stringify({ backlog: stored })) }, JSON, Number });
  const day = 864e5, now = Date.UTC(2026, 11, 16);
  assert.equal(run(true, null, now), true);
  assert.equal(run(false, null, now), false);
  assert.equal(run(false, now - 14 * day, now), true);
  assert.equal(run(false, now - 15 * day, now), false);
});

test('Pivot Operasyon Aşaması değerleri EN arayüzde İngilizce görünür (yalnız gösterim)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
  const start = src.indexOf('function backlogValueLabelUI(dim,label){');
  assert.ok(start > 0, 'backlogValueLabelUI tanımlı');
  const fn = src.slice(start, src.indexOf('\n}\n', start) + 2);
  const run = appLang => [...vm.runInNewContext(`${fn};[backlogValueLabelUI('stage','Üretimde'),backlogValueLabelUI('stage','Durum Belirsiz'),backlogValueLabelUI('status','Üretimde'),backlogValueLabelUI('stage','Bilinmeyen')]`, {
    appLang, window: { BLBacklogV3Report: require('../public/backlog-v3-report.js') },
  })];
  assert.deepEqual(run('en'), ['In Production', 'Status Unknown', 'Üretimde', 'Bilinmeyen']);
  assert.deepEqual(run('tr'), ['Üretimde', 'Durum Belirsiz', 'Üretimde', 'Bilinmeyen']);
  assert.match(src, /<span class="backlogTreeLabel">\$\{escapeHtml\(String\(backlogValueLabelUI\(backlogGroupBy\[r\.depth\],r\.label\)\)\)\}<\/span>/);
  assert.match(src, /tab==='backlog' && typeof renderBacklogDimOrder==='function'\)\{ renderBacklogDimOrder\(\); if\(lastBacklogFlat\.length\) renderBacklogFlatRows\(lastBacklogFlat\); \}/, 'dil değişiminde pivot satırları yeniden çizilir');
});
