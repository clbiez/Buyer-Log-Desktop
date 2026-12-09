'use strict';

/* LFL kıyas alanı: FOB (varsayılan), Supp FOB ve FOB Sonrası maliyet alanları
   (Landed, FOB sonrası, Integral, gümrük/navlun/ek maliyet oranları). NON-DTR siparişler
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

test('catalog: FOB is the default; custom comparisons cover supplier, landed, integral and cost rates', () => {
  assert.equal(engine.DEFAULT_METRIC, 'fob');
  assert.equal(engine.normalizeMetric('unknown'), 'fob');
  assert.deepEqual(engine.METRICS.filter(m => m.group === 'standard').map(m => m.key), ['fob']);
  for (const key of ['supplierFob', 'landedActual', 'postFob', 'integralLast', 'customsRate', 'freightRate', 'extraRate']) {
    const metric = engine.metricDef(key);
    assert.equal(metric.key, key);
    assert.equal(metric.group, 'custom');
    assert.ok(metric.tr && metric.en, `${key} needs TR + EN labels`);
  }
  assert.equal(engine.metricDef('landedForecast').key, 'landedForecast');
  assert.deepEqual(engine.METRICS.filter(m => m.mode === 'difference').map(m => m.key), ['customsRate', 'freightRate', 'extraRate']);
  // Maliyet kaynaklı alanlar USD'dir; Türkiye satırı da USD kovasına girer.
  assert.equal(engine.metricCurrency('landedActual', { country: 'TURKIYE' }), 'USD');
  assert.equal(engine.metricCurrency('fob', { country: 'TURKIYE' }), 'TRY');
});

test('supplier FOB prefers the system rule, then the supplier column, never FOB as a silent fallback', () => {
  assert.equal(engine.metricValue({ fob: 5, supplierFob: 4.5, systemSupplierFob: 4.2 }, 'supplierFob'), 4.2);
  assert.equal(engine.metricValue({ fob: 5, supplierFob: 4.5 }, 'supplierFob'), 4.5);
  assert.equal(engine.metricValue({ fob: 5, fobIsSupplier: true }, 'supplierFob'), 5);
  assert.equal(engine.metricValue({ fob: 5 }, 'supplierFob'), null);
  assert.equal(engine.metricValue({ fob: 5, supplierFob: 4.5 }, 'fob'), 5);
});

test('cost index matches order digits × colour, weights by quantity and never borrows another colour', () => {
  const index = engine.buildCostIndex([
    // Aynı sipariş × renk iki satış ülkesine bölünmüş: adet ağırlıklı birleşir.
    { order: '1.234', colour: 'K01', qty: 100, fob: 4, landedActual: 5, customsRate: 0.1 },
    { order: '1234', colour: 'k-01', qty: 300, fob: 4, landedActual: 6, customsRate: 0.2 },
    // Çok renkli sipariş: eşleşmeyen renk başka rengin maliyetini almaz.
    { order: '777', colour: 'A', qty: 10, fob: 2, landedActual: 3 },
    { order: '777', colour: 'B', qty: 10, fob: 2, landedActual: 9 },
    // Tek renkli sipariş: renk kodu yazımı farklıysa sipariş düzeyine düşülür.
    { order: '888', colour: '005', qty: 10, fob: 2, landedActual: 2.5, integralLast: 3 },
    { order: '999', colour: 'X', qty: 0, fob: 2, landedActual: 99 },
  ]);
  const hit = index.lookup({ orderCode: '1234', colourCode: 'K01' });
  near(hit.landedActual, (100 * 5 + 300 * 6) / 400, 'landed');
  near(hit.customsRate, (100 * 0.1 + 300 * 0.2) / 400, 'customs');
  near(hit.postFob, (100 * 1 + 300 * 2) / 400, 'post-FOB = landed − FOB');
  assert.equal(index.lookup({ orderCode: '777', colourCode: 'C' }), null);
  near(index.lookup({ orderCode: '777', colourCode: 'B' }).landedActual, 9, 'own colour');
  near(index.lookup({ orderCode: '888', colourCode: 'K5' }).integralLast, 3, 'single-colour fallback');
  near(index.lookup({ orderCode: '888', colourCode: '5' }).landedActual, 2.5, 'leading zeros ignored');
  assert.equal(index.lookup({ orderCode: '999', colourCode: 'X' }), null, 'zero quantity rows are ignored');
  assert.equal(engine.metricValue({ orderCode: '1234', colourCode: 'K01' }, 'landedActual', null), null);
});

test('rate metrics compare as a difference in the same unit; zero is a valid rate', () => {
  assert.equal(engine.metricValueValid('customsRate', 0), true);
  assert.equal(engine.metricValueValid('landedActual', 0), false);
  const current = { byCurrency: { USD: { avg: 0.15, qty: 10 } } }, reference = { byCurrency: { USD: { avg: 0.10, qty: 10 } } };
  near(engine.metricBetween(current, reference, 'change', 'difference'), 0.05, 'difference');
  near(engine.metricBetween(current, reference, 'improvement', 'difference'), -0.05, 'improvement');
  near(engine.metricBetween(current, reference, 'change'), 50, 'ratio mode unchanged');
  // Karma-nötr fark: Paasche ve Laspeyres farklarının ortalaması (Bennet).
  const cells = [{ currency: 'USD', cq: 300, cw: 300 * 0.2, rq: 100, rw: 100 * 0.1 }, { currency: 'USD', cq: 100, cw: 100 * 0.05, rq: 100, rw: 100 * 0.05 }];
  const changes = engine.comparableChanges({ cells }, 'difference');
  const paasche = (300 * 0.1 + 0) / 400, laspeyres = (100 * 0.1 + 0) / 200;
  near(changes.fisher, (paasche + laspeyres) / 2, 'mix-neutral difference');
  near(changes.weighted, (300 * 0.2 + 100 * 0.05) / 400 - (100 * 0.1 + 100 * 0.05) / 200, 'weighted difference');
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
  const cost = [
    { order: '101', colour: 'K01', qty: 1, fob: 2, landedActual: 2.6, freightRate: 0.04 },
    { order: '102', colour: 'K01', qty: 1, fob: 4, landedActual: 5, freightRate: 0.06 },
    { order: '201', colour: 'K01', qty: 1, fob: 2, landedActual: 2.4, freightRate: 0.05 },
  ];
  api.applyMetricForTest('landedActual', cost);
  near(api.comparableMetricBetweenRows(current, previous, DIMS, 'change'), (2.6 / 2.4 - 1) * 100, 'Landed: only matched pairs');
  near(api.metricCoverage(current), 100, 'current coverage');
  near(api.metricCoverage(previous), 50, 'comparison coverage');
  assert.match(api.moneySummary(api.summary(current)), /\$/);

  api.applyMetricForTest('freightRate', cost);
  near(api.comparableMetricBetweenRows(current, previous, DIMS, 'change'), -0.01, 'freight rate difference');
  assert.equal(api.comparablePct(-0.01), 'Δ -0,010');
  assert.equal(api.metricChangeLabel(), 'Navlun oranı Farkı');

  api.applyMetricForTest('landedActual', null);
  assert.equal(api.comparableMetricBetweenRows(current, previous, DIMS, 'change'), null, 'no cost data → no comparison, never FOB fallback');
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

test('source contract: selector, NON-DTR control, lazy guarded cost source, persisted and cache-aware state', () => {
  assert.match(HTML, /<select id="lflMetricSelect"[^>]*><option value="fob">FOB<\/option><\/select>/);
  assert.match(LFL, /<optgroup label="\$\{esc\(isEn\(\)\?'Custom comparisons':'Özel kıyaslamalar'\)\}">/);
  assert.match(HTML, /data-i18n-tr="Kıyas Alanı" data-i18n-en="Comparison Field"/);
  assert.match(HTML, /<label for="lflNonDtrSelect" data-i18n-tr="NON-DTR Siparişler" data-i18n-en="NON-DTR Orders">/);
  assert.match(HTML, /<option value="exclude" data-i18n-tr="Hesaplamadan çıkar" data-i18n-en="Excluded from calculation">/);
  assert.match(HTML, /id="lflMetricHint"/);
  // Yetki korumalı FOB Sonrası uç noktası yeniden kullanılır; yalnız maliyet alanı seçilince istenir.
  assert.match(LFL, /fetch\('\/api\/postfob\/state'/);
  assert.match(LFL, /if\(activeMetric\(\)\.source==='cost'&&state\.cost\.status==='idle'\)void loadCostIndex\(\);/);
  assert.match(LFL, /res\.status===401\|\|res\.status===403\)next=\{\.\.\.EMPTY_COST\(\),status:'forbidden'\}/);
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
