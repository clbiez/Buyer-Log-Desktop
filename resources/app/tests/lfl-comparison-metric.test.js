'use strict';

/* LFL kıyas alanı: yalnız FOB (varsayılan) ve Supp FOB. NON-DTR siparişler
   isteğe bağlı olarak hesaplamadan çıkarılır. Portföy detayı yan yana açılır
   (solda seçili, sağda kıyaslanan). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const rules = require('../public/business-rules');
const engine = require('../public/lfl-calculation-engine');
const { createTableSearch } = require('./helpers/bl-table-search');

const ROOT = path.join(__dirname, '..');
const LFL = fs.readFileSync(path.join(ROOT, 'public', 'lfl.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} != ${expected}`);

function loadApi({ nonDtr = [] } = {}) {
  const context = {
    BLTableSearch: createTableSearch(),
    BLBusinessRules: rules,
    window: { classifyDtrByManufacturer(name) { return nonDtr.includes(name) ? 'NON-DTR' : 'DTR'; }, isNonDtrManufacturer(name) { return nonDtr.includes(name); }, BLLflCalculationEngine: engine },
    document: { getElementById() { return null; }, querySelectorAll() { return []; }, addEventListener() {} },
    localStorage: { getItem() { return null; }, setItem() {} },
    console, setTimeout, clearTimeout,
  };
  vm.runInNewContext(LFL, context, { filename: 'public/lfl.js' });
  return context.window.__lflTest;
}

function row(id, classification, fob, quantity, season, extra = {}) {
  return { id, orderCode: id, colourCode: 'K01', modelName: `M-${id}`, mag: 'CK4E', mmyg: 'MMYG1', classification, productDescription: classification,
    manufacturer: 'MFR', country: 'CHINA', buyingGroup: 'ORME', buyer: 'BUYER', season, inStoreMonth: season === 'W7' ? '2027-07' : '2026-07', fob, quantity, ...extra };
}
const DIMS = ['mag', 'mmyg', 'classification'];

test('catalog: only FOB (default) and Supp FOB are offered', () => {
  assert.equal(engine.DEFAULT_METRIC, 'fob');
  assert.deepEqual(engine.METRICS.map(m => m.key), ['fob', 'supplierFob']);
  assert.equal(engine.normalizeMetric('landedActual'), 'fob', 'removed fields fall back to FOB');
  for (const metric of engine.METRICS) assert.ok(metric.tr && metric.en, `${metric.key} needs TR + EN labels`);
  for (const removed of ['buildCostIndex', 'metricValueValid', 'metricCurrency']) assert.equal(engine[removed], undefined, `${removed} removed`);
});

test('supplier FOB prefers the system rule, then the supplier column, never FOB as a silent fallback', () => {
  assert.equal(engine.metricValue({ fob: 5, supplierFob: 4.5, systemSupplierFob: 4.2 }, 'supplierFob'), 4.2);
  assert.equal(engine.metricValue({ fob: 5, supplierFob: 4.5 }, 'supplierFob'), 4.5);
  assert.equal(engine.metricValue({ fob: 5, fobIsSupplier: true }, 'supplierFob'), 5);
  assert.equal(engine.metricValue({ fob: 5 }, 'supplierFob'), null);
  assert.equal(engine.metricValue({ fob: 5, supplierFob: 4.5 }, 'fob'), 5);
});

test('LFL analysis follows the selected field end to end and keeps FOB as default', () => {
  const api = loadApi();
  const current = [row('101', 'BODY', 2, 100, 'W7', { supplierFob: 1.8 }), row('102', 'SWEAT', 4, 100, 'W7', { supplierFob: 3.6 })];
  const previous = [row('201', 'BODY', 2, 100, 'W6', { supplierFob: 1.5 }), row('202', 'SWEAT', 4, 100, 'W6')];
  near(api.comparableMetricBetweenRows(current, previous, DIMS, 'change'), 0, 'FOB unchanged');
  assert.equal(api.metricLabel(), 'FOB');
  api.applyMetricForTest('supplierFob');
  // SWEAT kıyas tarafında Supp FOB yok: ortak çift yalnız BODY.
  near(api.comparableMetricBetweenRows(current, previous, DIMS, 'change'), (1.8 / 1.5 - 1) * 100, 'Supp FOB');
  assert.equal(api.metricLabel(), 'Supp FOB');
  assert.equal(api.metricChangeLabel(), 'Supp FOB Değişimi');
  assert.ok(api.detailColumns().some(col => col.key === 'lflMetricValue'), 'Supp FOB value column shown in detail');
});

test('NON-DTR orders are excluded from the calculation only when chosen', () => {
  const api = loadApi({ nonDtr: ['NONDTR-MFR'] });
  const rows = [
    row('a', 'BODY', 2, 100, 'W7', { inStore: '2027-07-01' }),
    row('b', 'BODY', 3, 100, 'W7', { inStore: '2027-07-01', manufacturer: 'NONDTR-MFR' }),
  ];
  const ids = () => api.filterRows(rows, { season: 'W7', months: new Set(['2027-07']) }).map(r => r.id);
  assert.deepEqual(ids(), ['a', 'b'], 'default: included');
  api.setExcludeNonDtrForTest(true);
  assert.deepEqual(ids(), ['a'], 'excluded');
  const period = { season: 'W7', dateField: 'inStore', selectedPeriods: new Set() };
  const excludedKey = api.lflAnalysisCacheKey(period, period, {});
  api.setExcludeNonDtrForTest(false);
  assert.notEqual(api.lflAnalysisCacheKey(period, period, {}), excludedKey, 'analysis cache separates the two choices');
  assert.deepEqual(ids(), ['a', 'b']);
});

test('source contract: two-option selector, NON-DTR control, persisted and cache-aware state', () => {
  assert.match(HTML, /<select id="lflMetricSelect"[^>]*><option value="fob">FOB<\/option><option value="supplierFob">Supp FOB<\/option><\/select>/);
  assert.match(HTML, /data-i18n-tr="Kıyas Alanı" data-i18n-en="Comparison Field"/);
  assert.match(HTML, /<label for="lflNonDtrSelect" data-i18n-tr="NON-DTR Siparişler" data-i18n-en="NON-DTR Orders">/);
  assert.match(HTML, /<option value="exclude" data-i18n-tr="Hesaplamadan çıkar" data-i18n-en="Excluded from calculation">/);
  assert.match(HTML, /id="lflMetricHint"/);
  assert.doesNotMatch(LFL, /\/api\/postfob\/state|loadCostIndex|EMPTY_COST/, 'cost source removed');
  assert.match(LFL, /metric:state\.metric,excludeNonDtr:!!state\.excludeNonDtr\};/, 'analysis cache key');
  assert.match(LFL, /metric:lflEngine\.normalizeMetric\(state\.metric\),excludeNonDtr:!!state\.excludeNonDtr,lflMethod:normalizeLflMethod\(state\.lflMethod\)\};/, 'persisted');
  assert.match(LFL, /metric:state\.metric,excludeNonDtr:!!state\.excludeNonDtr,lflMethod:normalizeLflMethod\(state\.lflMethod\),\n/, 'scenario key');
  assert.match(LFL, /state\.excludeNonDtr=saved\.excludeNonDtr===true;/);
  assert.match(LFL, /\$\('lflNonDtrSelect'\)\?\.addEventListener\('change'/);
  assert.match(LFL, /'Hesaplamadan çıkar'/);
});

test('split portfolio detail: important columns visible, the rest default-hidden but selectable', () => {
  assert.match(LFL, /const LFL_SPLIT_DEFAULT_VISIBLE=new Set\(\['__report_identity','__report_supplier','inStore','fob','lflMetricValue','quantity','amount'\]\);/);
  // Alt detay raporunun Rapor görünümüyle aynı projeksiyon motoru.
  assert.match(LFL, /layout\.project\(base,'lfl',window\.BLCanonicalFields,labels\)/);
  assert.match(LFL, /<div class="blDetailReportPrimary">/);
  assert.match(LFL, /defaultHidden:col\.defaultHidden===true/);
  const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
  assert.match(APP, /defaultHidden:c\.defaultHidden===true,\n    _genericIndex:index,/);
  assert.match(LFL, /splitCurrent:'lflSplitCurrent',splitCompare:'lflSplitCompare'/);
});
