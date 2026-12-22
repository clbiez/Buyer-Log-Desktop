'use strict';

// Çok dönemli LFL (W7 → W6 → W5), dönem şeridi ay eşlemesi ve Çok Boyutlu senaryo
// alt kırılım matrisi. Hesap motoru ana raporla aynıdır; burada yalnız yeni bağlantılar
// (ay kaydırma, zincir adımları, matris toplamı) ve kaynak sözleşmesi sabitlenir.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const rules = require('../public/business-rules');
const engine = require('../public/lfl-calculation-engine');
const tableExport = require('../public/table-export.js');
const { createTableSearch } = require('./helpers/bl-table-search');

const ROOT = path.join(__dirname, '..');
const LFL = fs.readFileSync(path.join(ROOT, 'public', 'lfl.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const LAYOUT = fs.readFileSync(path.join(ROOT, 'public', 'lfl.css'), 'utf8');
const MANIFEST = fs.readFileSync(path.join(ROOT, 'public', 'ui-components.css'), 'utf8');

function loadApi({ currentSeason = 'W7', compareSeason = 'W6', lang = 'tr' } = {}) {
  const controls = { lflCurrentSeason: { value: currentSeason }, lflCompareSeason: { value: compareSeason } };
  const context = {
    BLTableSearch: createTableSearch(),
    BLBusinessRules: rules,
    appLang: lang,
    window: { classifyDtrByManufacturer() { return 'DTR'; }, isNonDtrManufacturer() { return false; }, BLLflCalculationEngine: engine, BLTableExport: tableExport },
    document: { getElementById(id) { return controls[id] || null; }, querySelectorAll() { return []; }, addEventListener() {} },
    localStorage: { getItem() { return null; }, setItem() {} },
    console, setTimeout, clearTimeout,
  };
  vm.runInNewContext(LFL.replace('window.__lflTest={', 'window.__lflTest={state,compute,'), context, { filename: 'public/lfl.js' });
  return { api: context.window.__lflTest, controls };
}

const YEAR = { W5: 2025, W6: 2026, W7: 2027 };
function row(id, season, month, classification, fob, quantity) {
  return { id, orderCode: id, modelName: `M-${id}`, mag: 'MAG1', mmyg: 'MMYG1', classification, productDescription: classification,
    manufacturer: 'MFR', country: 'CHINA', buyingGroup: 'BG', buyer: 'B', season, inStoreMonth: `${YEAR[season]}-${month}`, fob, quantity };
}
// Her sezon bir öncekine göre BODY +%10, SWEAT +%5; adet karması sabit.
const ROWS = [
  row('a7', 'W7', '07', 'BODY', 1.21, 100), row('b7', 'W7', '08', 'SWEAT', 4.41, 100), row('s7', 'W7', '06', 'BODY', 1.21, 2),
  row('a6', 'W6', '07', 'BODY', 1.1, 100), row('b6', 'W6', '08', 'SWEAT', 4.2, 100),
  row('a5', 'W5', '07', 'BODY', 1, 100), row('b5', 'W5', '08', 'SWEAT', 4, 100), row('n5', 'W5', '09', 'ONLY-W5', 9, 50),
];
const DIMS = ['mag', 'mmyg', 'classification'];
// vm bağlamındaki diziler başka bir realm'dendir; deepStrictEqual için düz JSON'a çevrilir.
const plain = value => JSON.parse(JSON.stringify(value));
const close = (actual, expected, msg) => assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, `${msg}: ${actual} ≠ ${expected}`);

test('season year offset: same prefix uses the season number gap; unresolved gap returns 0', () => {
  const { api } = loadApi();
  assert.equal(api.seasonYearOffset('W7', 'W6'), 1);
  assert.equal(api.seasonYearOffset('W7', 'W5'), 2);
  assert.equal(api.seasonYearOffset('6W26', '6W25'), 1);
  assert.equal(api.seasonYearOffset('W7', 'W7'), 0);
  assert.equal(api.seasonYearOffset('W5', 'W7'), 0, 'a later season is never an automatic comparison');
  assert.equal(api.seasonYearOffset('6W26', '6S26'), 0, 'different prefix without data cannot be aligned');
});

test('auto periods follow the current months shifted by the season gap; manual periods stay untouched', () => {
  const { api } = loadApi();
  api.setPeriodStateForTest({ rows: ROWS, currentMonths: ['2027-07', '2027-08'], compareMonths: [], compareAuto: true,
    extraPeriods: [{ id: 'p2', season: 'W5', months: [], auto: true }, { id: 'p3', season: 'W5', months: ['2025-09'], auto: false }] });
  const synced = plain(api.syncAutoPeriodsForTest());
  assert.deepEqual(synced.compareMonths, ['2026-07', '2026-08']);
  assert.deepEqual(synced.extraPeriods[0].months, ['2025-07', '2025-08']);
  assert.deepEqual(synced.extraPeriods[1].months, ['2025-09'], 'manual selection is never overwritten');
  // Güncel aylar değişince otomatik dönemler aynı takvim aylarına kayar.
  api.setPeriodStateForTest({ currentMonths: ['2027-07'] });
  assert.deepEqual(plain(api.syncAutoPeriodsForTest()).extraPeriods[0].months, ['2025-07']);
});

test('period notes warn about missing months, mismatched calendar months and spill-over months', () => {
  const { api } = loadApi();
  api.setPeriodStateForTest({ rows: ROWS, currentMonths: ['2027-06', '2027-07', '2027-08'], compareAuto: false });
  const stats = { months: ['2027-06', '2027-07', '2027-08'], qty: new Map([['2027-06', 2], ['2027-07', 100], ['2027-08', 100]]), total: 202 };
  const current = api.periodStatusItems({ key: 'current', season: 'W7', dateField: 'inStore', months: new Set(['2027-06', '2027-07', '2027-08']) }, stats, stats);
  assert.ok(current.some(([tone, text]) => tone === 'info' && /Haz 27/.test(text) && /taşma/.test(text)), 'low-share month is flagged as spill-over');
  const compareStats = { months: ['2026-07', '2026-08'], qty: new Map([['2026-07', 100], ['2026-08', 100]]), total: 200 };
  const manual = api.periodStatusItems({ key: 'compare', season: 'W6', dateField: 'inStore', months: new Set(['2026-06', '2026-07']), auto: false }, compareStats, stats);
  assert.ok(manual.some(([tone, text]) => tone === 'warn' && /Ay karşılığı farklı/.test(text)));
  assert.ok(manual.some(([tone, text]) => tone === 'warn' && /Veri yok: Haz 26/.test(text)));
  const html = api.periodMonthsHtml({ key: 'compare', id: 'compare', season: 'W6', dateField: 'inStore', months: new Set(['2026-06', '2026-07']), auto: false }, compareStats);
  assert.match(html, /class="lflPeriodMonth isSelected isMissing"[^>]*data-period-month="2026-06"/);
  assert.match(html, /data-period-auto="compare"(?! checked)/);
  assert.match(html, /aria-pressed="true"/);
});

test('chain steps reuse the main LFL rule; direct and chained totals are both reported', () => {
  const { api } = loadApi();
  api.setLflMethodForTest('fisher');
  const current = ROWS.filter(r => r.season === 'W7' && r.inStoreMonth !== '2027-06'), w6 = ROWS.filter(r => r.season === 'W6'), w5 = ROWS.filter(r => r.season === 'W5');
  const steps = api.periodChainSteps([{ id: 'p2', season: 'W5', dateField: 'inStore', selectedPeriods: new Set() }], [w5], w6, DIMS);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].season, 'W5');
  // W6 → W5 adımı: BODY %10, SWEAT %5 (ONLY-W5 yalnız bir dönemde → LFL dışında).
  const expectedStep = api.fisherChangeRows(w6, w5.filter(r => r.classification !== 'ONLY-W5'), DIMS, 'change');
  close(steps[0].priceChange, expectedStep, 'W6/W5 step');
  const first = api.fisherChangeRows(current, w6, DIMS, 'change');
  const chained = api.chainLinkedChange({ priceChange: first, chain: steps });
  close(chained, ((1 + first / 100) * (1 + expectedStep / 100) - 1) * 100, 'chained = compounded steps');
  assert.equal(api.chainLinkedChange({ priceChange: null, chain: steps }), null, 'a missing step never yields a partial chain');
});

test('group rows carry one chain cell per extra period, each compared with the previous period', () => {
  const { api } = loadApi();
  const w6Body = ROWS.filter(r => r.id === 'a6'), w5Body = ROWS.filter(r => r.id === 'a5');
  const cells = api.groupChainCells({ chainRows: [w5Body] }, api.summary(w6Body), 1);
  assert.equal(cells.length, 1);
  assert.equal(cells[0].qty, 100);
  close(cells[0].change, 10, 'BODY W6/W5');
  assert.equal(api.groupChainCells({}, api.summary(w6Body), 1)[0].change, null, 'no rows in the older period → no change');
});

test('scenario matrix splits each scenario by breakdown; the total equals the scenario LFL', () => {
  const { api } = loadApi();
  api.setPeriodStateForTest({ rows: ROWS, breakdown: DIMS, matrixDim: '' });
  api.setLflMethodForTest('weighted');
  const s1 = api.scenarioComparisonResult(ROWS, { id: 's1', name: 'W7 vs W6', currentSeason: 'W7', compareSeason: 'W6', currentMonths: [], compareMonths: [], filters: {}, inheritGlobal: false }, {});
  const s2 = api.scenarioComparisonResult(ROWS, { id: 's2', name: 'W6 vs W5', currentSeason: 'W6', compareSeason: 'W5', currentMonths: [], compareMonths: [], filters: {}, inheritGlobal: false }, {});
  const dims = api.scenarioMatrixDims();
  assert.deepEqual([...dims], DIMS);
  const matrix = api.scenarioBreakdownMatrix([s1, s2], dims);
  const keys = plain(matrix.rows.map(r => r.key)).sort();
  assert.deepEqual(keys, ['MAG1 · MMYG1 · BODY', 'MAG1 · MMYG1 · ONLY-W5', 'MAG1 · MMYG1 · SWEAT']);
  const body = matrix.rows.find(r => r.key.endsWith('BODY'));
  close(body.cells[1].change, 10, 'BODY W6/W5 in scenario 2');
  const only = matrix.rows.find(r => r.key.endsWith('ONLY-W5'));
  assert.equal(only.cells[1].change, null, 'one-sided row has no LFL change');
  const columns = api.scenarioBreakdownColumns([s1, s2], matrix);
  assert.deepEqual(plain(columns.map(c => c.key)), ['key', 's0c', 's0p', 's0d', 's0q', 's1c', 's1p', 's1d', 's1q']);
  const change = columns.find(c => c.key === 's1d');
  const footer = change.footer(matrix.rows);
  close(footer.v * 100, s2.priceChange, 'matrix total = scenario card LFL');
  assert.equal(footer.className, s2.priceChange < 0 ? 'good' : 'bad');
  // Pano/Excel toplam satırı aynı tanımı kullanır; adet sütunu toplanır.
  const cells = api.lflFooterCells(columns, matrix.rows);
  assert.equal(cells[0].v, 'Toplam');
  close(cells[7].v * 100, s2.priceChange, 'clipboard total');
  assert.equal(cells[8].v, 200, 'scenario 2 current (W6) units are summed');
  // Kırılım değişince satırlar o boyuta göre yeniden kurulur.
  api.setPeriodStateForTest({ matrixDim: 'classification' });
  assert.deepEqual([...api.scenarioMatrixDims()], ['classification']);
});

test('source contract: period strip, chain card and scenario matrix are wired, bilingual and layout-only', () => {
  assert.match(HTML, /id="lflPeriodCards"/);
  assert.match(HTML, /id="lflPeriodAddBtn"[\s\S]*?data-i18n-tr="Kıyas Dönemi Ekle" data-i18n-en="Add Comparison Period"/);
  assert.match(HTML, /class="lflButton lflButton--tonal lflShiftYearBtn" id="lflShiftYear"/);
  assert.match(HTML, /<div class="lflCard lflPeriodChainCard" id="lflPeriodChain" hidden><\/div>/);
  assert.match(HTML, /data-scenario-view="breakdown"[^>]*data-i18n-tr="Alt kırılımlar" data-i18n-en="Sub-breakdowns"/);
  assert.match(HTML, /<table id="lflScenarioBreakdownTable">/);
  assert.doesNotMatch(HTML, /lflDimBtn_currentMonth|lflDimBtn_compareMonth|lflPeriodDimWrap/, 'old facet-bar month buttons are gone');
  assert.match(LFL, /renderTrialImpact\(a\);renderKpis\(a\);renderPeriodChain\(a\);renderInsights\(a\);/);
  assert.match(LFL, /lflAnalysisCacheKey\(currentPeriod,comparePeriod,dims,extraPeriods\)/);
  assert.match(LFL, /scenarioBreakdown:'lflScenarioBreakdown'/);
  assert.match(LFL, /view:state\.customCompare\.view==='breakdown'\?'breakdown':'summary',matrixDim:state\.customCompare\.matrixDim\|\|''/);
  assert.match(LAYOUT, /\.lflPeriodExtraHost\{display:contents;\}/);
  assert.match(MANIFEST, /\.lflPeriodCard,\.lflPeriodMonth,\.lflChainNode,\.lflChainTotal,/, 'frames come from the shared frame list');
  assert.match(MANIFEST, /#view-lfl \.lflPeriodMonth\.isAuto \{border:var\(--ui-stitch-strong\) !important;\}/);
});

test('cache key separates chains: adding a comparison period never returns the two-period result', () => {
  const { api } = loadApi();
  const period = { season: 'W7', dateField: 'inStore', selectedPeriods: new Set() };
  const base = api.lflAnalysisCacheKey(period, period, {});
  const chained = api.lflAnalysisCacheKey(period, period, {}, [{ season: 'W5', dateField: 'inStore', selectedPeriods: new Set(['2025-07']) }]);
  assert.notEqual(base, chained);
  assert.equal(api.lflAnalysisCacheKey(period, period, {}, []), base);
});

test('English UI: chain card, period notes and month chips are translated', () => {
  const { api } = loadApi({ lang: 'en' });
  api.setPeriodStateForTest({ rows: ROWS, currentMonths: ['2027-07'] });
  const stats = { months: ['2026-07'], qty: new Map([['2026-07', 100]]), total: 100 };
  const notes = api.periodStatusItems({ key: 'compare', season: 'W6', dateField: 'inStore', months: new Set(['2026-08']), auto: false }, stats, stats);
  assert.ok(notes.every(([, text]) => !/[ğüşıöçĞÜŞİÖÇ]/.test(text)), JSON.stringify(notes));
  const html = api.periodMonthsHtml({ key: 'compare', id: 'compare', season: 'W6', dateField: 'inStore', months: new Set(['2026-07']), auto: true }, stats);
  assert.match(html, /Match current/);
  assert.match(html, />Jul 26</);
  assert.doesNotMatch(html, /Güncelle eşle|Tümü|Ana aylar/);
});

test('comparison headers stay short when more than two months are selected', () => {
  const { api } = loadApi();
  const header = months => api.comparisonColumnHeader({ season: 'W7', selectedPeriods: new Set(months) }, 'FOB');
  assert.equal(header(['2027-11', '2027-12', '2028-01']), 'W7 FOB\nKas 27 – Oca 28 · 3 ay', 'contiguous across the year end');
  assert.equal(header(['2027-07', '2027-09', '2027-10']), 'W7 FOB\nTem 27, Eyl 27, Eki 27', 'gaps keep every month visible');
  assert.equal(header(['2027-05', '2027-04']), 'W7 FOB\nMayıs 2027\nNisan 2027', 'two months keep the existing full labels');
});

test('English period note writes the percent sign after the number', () => {
  const { api } = loadApi({ lang: 'en' });
  api.setPeriodStateForTest({ rows: ROWS, currentMonths: ['2027-07', '2027-08'] });
  const stats = { months: ['2027-07', '2027-08'], qty: new Map([['2027-07', 100], ['2027-08', 100]]), total: 200 };
  const notes = api.periodStatusItems({ key: 'current', season: 'W7', dateField: 'inStore', months: new Set(['2027-07', '2027-08']) }, stats, stats);
  assert.ok(notes.some(([, text]) => /100% of season units/.test(text)), JSON.stringify(notes));
});

test('period month stats: one season index serves every card; months outside the season are not counted', () => {
  const { api } = loadApi();
  api.setPeriodStateForTest({ rows: [...ROWS, row('z7', 'W7', '07', 'BODY', 1.21, -5)] });
  const s7 = api.periodMonthStats('current', 'W7', 'inStore');
  const s5 = api.periodMonthStats('extra', 'W5', 'inStore');
  const all = api.periodMonthStats('compare', '', 'inStore');
  assert.deepEqual(plain(s7.months), ['2027-06', '2027-07', '2027-08']);
  assert.equal(s7.total, 202);
  assert.equal(s7.qty.get('2027-06'), 2);
  assert.deepEqual(plain(s5.months), ['2025-07', '2025-08', '2025-09']);
  assert.equal(s5.total, 250);
  assert.equal(all.total, 652, 'no season = every season; negative quantity adds no weight');
  s7.qty.set('2027-07', 0);
  assert.equal(api.periodMonthStats('current', 'W7', 'inStore').qty.get('2027-07'), 100, 'each card gets its own copy');
  // Kart başına tüm satırlar yeniden filtrelenmez: dizin tarih alanı + filtre başına bir kez kurulur.
  const body = LFL.slice(LFL.indexOf('function periodMonthStats('), LFL.indexOf('const shareOf='));
  assert.doesNotMatch(body, /filterRows\(/);
  assert.match(LFL, /function periodSeasonIndex\(field\)/);
  assert.match(LFL, /function seasonMonthCenters\(\)/);
});

// İçgörü metinleri: yalnız fiyatı düşen kırılım "iyileşme", yalnız artan "artış" diye adlandırılır;
// hacim oranı kıyas dönemi büyük olsa da gerçek oranı yazar (%100'de kesilmez).
test('best/worst insight never calls an increase an improvement', () => {
  const { api } = loadApi();
  const g = (key, priceChange) => ({ key, priceChange });
  const allUp = api.bestWorstInsightText([g('A', 1.5), g('B', 8), g('C', 3)]);
  assert.doesNotMatch(allUp, /iyileşmesi:/);
  assert.match(allUp, /Fiyatı düşen kırılım yok\./);
  assert.match(allUp, /En yüksek fiyat artışı: B \(\+8,00%\)/);
  assert.match(allUp, /En düşük artış: A \(\+1,50%\)/);
  const mixed = api.bestWorstInsightText([g('A', -4), g('B', 6), g('C', -1)]);
  assert.match(mixed, /En yüksek fiyat iyileşmesi: A \(-4,00%\)/);
  assert.match(mixed, /En yüksek fiyat artışı: B \(\+6,00%\)/);
  const allDown = api.bestWorstInsightText([g('A', -4), g('C', -1)]);
  assert.match(allDown, /Fiyatı artan kırılım yok\./);
  assert.match(allDown, /En düşük iyileşme: C \(-1,00%\)/);
  assert.match(api.bestWorstInsightText([g('A', 0)]), /fiyat değişimi yok/);
  assert.equal(api.bestWorstInsightText([g('A', null)]), '');
  const { api: en } = loadApi({ lang: 'en' });
  assert.match(en.bestWorstInsightText([g('A', 2), g('B', 5)]), /No breakdown has a lower price\. Largest price increase: B \(\+5,00%\)\. Smallest increase: A \(\+2,00%\)\./);
});

test('volume insight reports the real comparison/current ratio, also above 100%', () => {
  const { api } = loadApi();
  assert.equal(api.volumeRatioInsightText({ qty: 100 }, { qty: 130 }), 'Kıyas dönemi hacmi, güncel dönem hacminin yaklaşık %130 seviyesinde.');
  assert.equal(api.volumeRatioInsightText({ qty: 200 }, { qty: 50 }), 'Kıyas dönemi hacmi, güncel dönem hacminin yaklaşık %25 seviyesinde.');
  assert.equal(api.volumeRatioInsightText({ qty: 0 }, { qty: 50 }), '');
  const { api: en } = loadApi({ lang: 'en' });
  assert.equal(en.volumeRatioInsightText({ qty: 100 }, { qty: 130 }), 'Comparison-period volume is about 130% of the current-period volume.');
  assert.doesNotMatch(LFL, /Math\.min\(a\.current\.qty,a\.previous\.qty\)/);
});

test('English month label does not repeat the word month (MB Month months)', () => {
  const { api } = loadApi({ lang: 'en' });
  const html = api.periodMonthsHtml({ key: 'compare', id: 'compare', season: 'W6', dateField: 'inStore', months: new Set(), auto: true }, { months: ['2026-07'], qty: new Map([['2026-07', 10]]), total: 10 });
  assert.match(html, /Months · MB Month/);
  assert.doesNotMatch(html, /MB Month months/);
});

test('summary defaults to all units, independently of the breakdown, including disjoint periods', () => {
  const { api, controls } = loadApi({ lang: 'en' });
  const rows = [
    row('1', 'W7', '08', 'BODY', 2.188223, 54386),
    row('2', 'W7', '08', 'CARDIGAN', 5.01226, 1632),
    row('3', 'W6', '08', 'BODY', 2.654, 15834),
    row('4', 'W5', '08', 'CARDIGAN', 6.1364, 6196),
    row('5', 'W7', '07', 'BODY', 77, 50000),
    row('6', 'W6', '08', 'BODY', 0, 10000),
  ];
  api.setPeriodStateForTest({ rows, breakdown: ['classification', 'mmyg'], currentMonths: ['2027-08'],
    extraPeriods: [{ season: 'W5', months: ['2025-08'] }] });
  const a = api.compute();
  assert.equal(a.current.qty, 56018);
  assert.equal(a.previous.qty, 15834);
  assert.equal(a.priceChange.toFixed(2), '-14.45');
  assert.equal(a.chain[0].priceChange.toFixed(2), '-56.75');
  close(a.chainDirect.selected, api.metricBetween(a.current, a.chain[0].summary), 'direct');
  close(api.chainLinkedChange(a), a.chainDirect.selected, 'linked');
  close(a.improvement, -a.priceChange, 'improvement');
  assert.equal(a.groups.length, 2);
  assert.equal(a.groups.find(g => g.key.includes('CARDIGAN')).priceChange, null);
  assert.equal(a.groups.find(g => g.key.includes('BODY')).priceChange.toFixed(2), '-17.55');
  assert.match(api.fobChangeKpi(a), /data-lfl-method="all" aria-pressed="true"[^>]*>All units/);
  controls.lflPeriodChain = {};
  api.renderPeriodChain(a);
  assert.match(controls.lflPeriodChain.innerHTML, /All units/);
  assert.doesNotMatch(controls.lflPeriodChain.innerHTML, /present in both|No comparable data/);
  for (const method of ['weighted', 'fisher']) {
    api.state.lflMethod = method;
    api.state.sharedOnly = true;
    const shared = api.compute();
    assert.equal(shared.priceChange.toFixed(2), '-17.55');
    assert.equal(shared.chain[0].priceChange, null);
    assert.equal(api.chainLinkedChange(shared), null);
    assert.match(api.fobChangeKpi(shared), new RegExp('data-lfl-method="' + method + '" aria-pressed="true"'));
    api.state.sharedOnly = false;
    close(api.compute().priceChange, a.priceChange, 'switch back');
  }
  api.setPeriodStateForTest({ breakdown: ['mmyg'] });
  close(api.compute().priceChange, a.priceChange, 'coarser breakdown');
});

test('all units respects currency boundaries, missing values and rate differences including zero', () => {
  const { api } = loadApi();
  const current = row('1', 'W7', '08', 'NEW', 20, 100);
  const previous = { ...row('2', 'W6', '08', 'OLD', 2, 100), country: 'TURKIYE' };
  api.setPeriodStateForTest({ rows: [current, previous] });
  assert.equal(api.compute().priceChange, null);
  api.applyMetricForTest('customsRate', [{ order: '1', qty: 100, customsRate: 0 }, { order: '2', qty: 100, customsRate: .12 }]);
  close(api.compute().priceChange, -.12, 'USD rate difference');
  assert.match(api.fobChangeKpi(api.compute()), /Tüm adetler/);
  api.applyMetricForTest('integralLast', [{ order: '1', qty: 100, integralLast: 5 }]);
  assert.equal(api.compute().priceChange, null);
});
