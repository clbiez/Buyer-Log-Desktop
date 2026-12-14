'use strict';

/*
 * Sezon Kapanış Raporu motoru — hacim, termin (sipariş ve adet ağırlıklı),
 * LFL fiyat, FOB sonrası, pazarlık kazancı ve üretici karması.
 * Ana kural: her sayı kendi listesinden türetilir; sayı ile liste ayrışamaz.
 * Eksik kaynak 0 değil "missing" durumudur.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fields = require('../public/canonical-fields.js');
const engine = require('../public/season-close-engine.js');
const cards = require('../public/manufacturer-cards-engine.js');

const TODAY = '2026-12-14';
const order = (code, extra = {}) => ({
  'Order Code': code, 'C.Code': 'S01', 'Model Name': `Model ${code}`, Season: '6W26', 'Buyer Grup (TR)': 'KIDS BOY', 'Merch Alt Grup Kod': 'KB',
  Country: 'Egypt', Manufacturer: 'NILE KNIT', 'Sub-Manufacturer': 'NILE KNIT', 'FOB ($)': 5, _isActive: true,
  'Order Quantity': 1000, 'Shipment Quantity': 0, 'Remaining Units': 1000, _logisticSegments: [], ...extra,
});
const partial = (quantity, status) => ({ kind: 'partial', quantity, status });
const ORDERS = [
  // Tam yüklendi, depoda, zamanında.
  order('41001', { 'Order Quantity': 1000, 'Shipment Quantity': 1000, 'Remaining Units': 0, _logisticSegments: [partial(1000, 'Depoda')],
    _initialInspection: '2026-10-01', 'Ex-factory': '2026-10-01', 'Buying Son Onay Tarihi': '2026-09-30' }),
  // Yarısı yolda, revize ve 10 gün geç.
  order('41002', { 'Order Quantity': 3000, 'Shipment Quantity': 1500, 'Remaining Units': 1500, _logisticSegments: [partial(1500, 'Yolda'), { kind: 'production', quantity: 1500, status: 'Üretimde' }],
    _initialInspection: '2026-10-01', 'Ex-factory': '2026-10-08', 'Buying Son Onay Tarihi': '2026-10-11' }),
  // Açık ve gecikmiş, yüklenmedi.
  order('41003', { 'Buyer Grup (TR)': 'KIDS GIRL', 'Merch Alt Grup Kod': 'KG', 'Order Quantity': 2000, 'Remaining Units': 2000,
    _initialInspection: '2026-11-20', 'Ex-factory': '2026-11-20' }),
  // Başka sezon: hiçbir toplama girmez.
  order('41009', { Season: '6S27', 'Order Quantity': 9999, 'Remaining Units': 9999 }),
];
const lflRow = (season, extra) => ({ season, mag: 'KB', mmyg: 'A1', classification: 'KAZAK', buyingGroup: 'KIDS BOY', country: 'Egypt', manufacturer: 'NILE KNIT', orderCode: `${season}-${extra.fob}`, modelName: 'M', ...extra });
const LFL_ROWS = [
  lflRow('6W26', { fob: 5.5, quantity: 1000 }),
  lflRow('6W26', { fob: 4.0, quantity: 500, manufacturer: 'DELTA TEXTILE' }),
  lflRow('6W25', { fob: 5.0, quantity: 800 }),
  lflRow('6W25', { fob: 4.4, quantity: 600, manufacturer: 'OLD KNIT' }),
  lflRow('6W26', { fob: 7.0, quantity: 400, buyingGroup: 'KIDS GIRL', mag: 'KG' }),
];
const observation = row => ({ source: 'lfl', row, raw: row, season: row.season, price: row.fob, currency: 'USD', quantity: row.quantity, modelKey: row.orderCode,
  model: row.modelName, manufacturer: row.manufacturer, country: row.country, buyingGroup: row.buyingGroup, mag: row.mag, mmyg: row.mmyg, classification: row.classification });
const LFL = LFL_ROWS.map(observation);

const build = extra => engine.build({ orders: ORDERS, fields, season: '6W26', breakdown: 'buyingGroup', group: '', today: TODAY, ...extra });
const listSum = (report, id) => report.lists[id].items.reduce((sum, item) => sum + item.value, 0);

test('seasons are read from Orders, newest first by the shared chronology rule', () => {
  // Sıra business-rules kronolojisidir (compareSeasonNewestFirst).
  assert.deepEqual(engine.seasons(ORDERS, fields), ['6W26', '6S27']);
});

test('volume funnel: every quantity equals the sum of its own order list', () => {
  const report = build();
  const v = report.volume;
  assert.equal(v.ordered.qty, 6000);
  assert.equal(v.ordered.orders, 3);
  assert.equal(v.loaded.qty, 2500);
  assert.equal(v.warehouse.qty, 1000);
  assert.equal(v.transit.qty, 1500);
  assert.equal(v.remaining.qty, 3500);
  for (const key of ['ordered', 'loaded', 'warehouse', 'transit', 'remaining']) {
    assert.equal(listSum(report, v[key].list), v[key].qty, `${key} sayı = liste`);
  }
  assert.deepEqual(report.lists[v.transit.list].items.map(item => item.row['Order Code']), ['41002']);
  assert.equal(v.plan.status, 'missing', 'plan kaynağı yoksa 0 değil kaynak yok');
});

test('a group filter scopes every section to that buying group', () => {
  const report = build({ group: 'KIDS GIRL' });
  assert.equal(report.volume.ordered.qty, 2000);
  assert.deepEqual(report.groups.map(g => g.label), ['KIDS BOY', 'KIDS GIRL']);
  const mag = build({ breakdown: 'mag', group: 'KB' });
  assert.equal(mag.volume.ordered.qty, 4000);
});

test('delivery reuses the manufacturer card calculation and adds quantity-weighted rates', () => {
  const report = build();
  const scope = ORDERS.filter(row => row.Season === '6W26');
  assert.deepEqual(report.delivery.orders, cards.summarizePerformance(scope, TODAY).orders);
  assert.equal(report.delivery.orders.onTimeRate, 1 / 2);
  assert.equal(report.delivery.units.onTimeRate, 1000 / 4000);
  assert.equal(report.delivery.orders.avgDelayDays, 10);
  const lists = report.delivery.lists;
  assert.equal(report.lists[lists.onTime].items.length, report.delivery.orders.onTime);
  assert.equal(report.lists[lists.late].items.length, report.delivery.orders.loaded - report.delivery.orders.onTime);
  assert.equal(report.lists[lists.revised].items.length, report.delivery.orders.revised);
  assert.equal(report.lists[lists.openOverdue].items.length, report.delivery.orders.openOverdue);
  assert.equal(listSum(report, lists.onTimeUnits), report.delivery.units.onTimeQty);
});

test('price uses the LFL engine against the previous same-prefix season and lists the rows', () => {
  const missing = build();
  assert.equal(missing.price.status, 'missing');
  assert.equal(missing.price.reason, 'no-lfl');
  const report = build({ lflObservations: LFL, group: 'KIDS BOY' });
  assert.equal(report.price.status, 'ok');
  assert.equal(report.price.previousSeason, '6W25');
  const usd = report.price.currencies.find(item => item.currency === 'USD');
  // 6W26 KIDS BOY: (5.5*1000 + 4*500) / 1500 = 5.0 ; 6W25: (5*800 + 4.4*600)/1400
  assert.equal(usd.current, 5);
  assert.equal(usd.currentQty, 1500);
  assert.ok(Math.abs(usd.previous - (5 * 800 + 4.4 * 600) / 1400) < 1e-9);
  assert.ok(Math.abs(report.price.fisher - (5 / ((5 * 800 + 4.4 * 600) / 1400) - 1) * 100) < 1e-9);
  assert.equal(listSum(report, report.price.lists.current), usd.currentQty, 'güncel liste = ortalamanın adedi');
  assert.equal(listSum(report, report.price.lists.comparable), report.price.comparableQty);
  // Kapsamsız: KIDS GIRL satırı ortalamaya girer ama kıyas sezonunda karşılığı yoktur (kapsama dışı).
  const all = build({ lflObservations: LFL });
  assert.equal(listSum(all, all.price.lists.current), 1900);
  assert.equal(all.price.comparableQty, 1500);
  assert.ok(Math.abs(all.price.fisher - report.price.fisher) < 1e-9);
  const noPrevious = build({ lflObservations: LFL.filter(obs => obs.season === '6W26') });
  assert.equal(noPrevious.price.status, 'missing');
  assert.equal(noPrevious.price.reason, 'no-previous-season');
  // Aynı önekli önceki yıl yoksa başka sezona (6S27) düşülmez: 0 değil kaynak yok.
  const otherPrefix = build({ lflObservations: [...LFL.filter(obs => obs.season === '6W26'), observation(lflRow('6S27', { fob: 6, quantity: 300 }))] });
  assert.equal(otherPrefix.price.status, 'missing');
  assert.equal(otherPrefix.price.reason, 'no-previous-season');
  assert.equal(otherPrefix.mix.status, 'missing');
});

test('supplier mix names new and exiting manufacturers with their own rows', () => {
  const report = build({ lflObservations: LFL, group: 'KIDS BOY' });
  assert.equal(report.mix.status, 'ok');
  assert.deepEqual(report.mix.newcomers.map(m => m.name), ['DELTA TEXTILE']);
  assert.deepEqual(report.mix.leavers.map(m => m.name), ['OLD KNIT']);
  const leaver = report.mix.leavers[0];
  assert.equal(listSum(report, leaver.list), 600);
  const nile = report.mix.shares.find(m => m.name === 'NILE KNIT');
  assert.ok(Math.abs(nile.share - 1000 / 1500 * 100) < 1e-9);
  assert.ok(Math.abs(nile.previousShare - 800 / 1400 * 100) < 1e-9);
});

test('post-FOB landed ratio appears only with cost rows and only for USD orders', () => {
  assert.equal(build().landed.status, 'missing');
  const cost = [{ order: '41001', colour: 'S01', qty: 1000, landedActual: 6, fob: 5 }, { order: '41002', colour: 'S01', qty: 3000, landedActual: 6.5, fob: 5 }];
  const report = build({ costRows: cost });
  assert.equal(report.landed.status, 'ok');
  // (6*1000 + 6.5*3000) / (5*1000 + 5*3000)
  assert.ok(Math.abs(report.landed.ratio - (6000 + 19500) / 20000) < 1e-9);
  assert.equal(report.lists[report.landed.list].items.length, 2);
  assert.equal(listSum(report, report.landed.list), 4000);
});

test('negotiation gain uses Pricing Desk rounds for lines of the selected season only', () => {
  assert.equal(build().negotiation.status, 'missing');
  const line = (id, model, manufacturer, season, prices) => ({ id, modelKey: model, manufacturer, season, price: String(prices[prices.length - 1]),
    history: prices.map((price, i) => ({ id: `${id}-${i}`, type: 'offer', price: String(price), at: `2026-0${i + 1}-01T00:00:00Z`, round: i + 1 })) });
  const requests = [{ id: 'R1', createdAt: '2026-01-01', items: [line('l1', 'M1', 'NILE KNIT', '6W26', [10, 9]), line('l2', 'M2', 'NILE KNIT', '6W26', [8, 7.2]), line('l3', 'M3', 'NILE KNIT', '6S27', [5, 1])] }];
  const report = build({ pricingRequests: requests });
  assert.equal(report.negotiation.status, 'ok');
  assert.equal(report.negotiation.models, 2);
  // İlk tur ortalaması 9, güncel 8.1 → %-10.
  assert.ok(Math.abs(report.negotiation.gainPct - (-10)) < 1e-9);
  assert.equal(report.lists[report.negotiation.list].items.length, 2);
  const none = build({ pricingRequests: [{ id: 'R2', items: [line('x', 'M9', 'X', '6S27', [5, 4])] }] });
  assert.equal(none.negotiation.status, 'missing');
  assert.equal(none.negotiation.reason, 'no-season-requests');
});

test('breakdown table rows add up to the season totals', () => {
  const report = build({ lflObservations: LFL });
  const total = report.table.reduce((sum, row) => sum + row.ordered, 0);
  assert.equal(total, report.volume.ordered.qty);
  const boy = report.table.find(row => row.label === 'KIDS BOY');
  assert.equal(listSum(report, boy.list), boy.ordered);
  assert.equal(boy.onTimeRate, 1 / 2);
});

test('excel sheets are pure, bilingual and carry the same numbers', () => {
  const report = build({ lflObservations: LFL });
  const tr = engine.exportSheets(report, 'tr'), en = engine.exportSheets(report, 'en');
  assert.deepEqual(tr.map(sheet => sheet.name), ['Özet', 'Kırılım', 'Siparişler']);
  assert.deepEqual(en.map(sheet => sheet.name), ['Summary', 'Breakdown', 'Orders']);
  const ordered = tr[0].rows.find(row => row.Metrik === 'Sipariş adedi');
  assert.equal(ordered.Değer, 6000);
  const plan = en[0].rows.find(row => row.Metric === 'Plan (OAB/INTAKE)');
  assert.equal(plan.Value, null);
  assert.match(plan.Note, /source/i);
  assert.equal(tr[2].rows.length, 3);
});

test('the same input gives the same report (today is an explicit input)', () => {
  const a = JSON.stringify(build({ lflObservations: LFL }), (key, value) => key === 'row' ? undefined : value);
  const b = JSON.stringify(build({ lflObservations: LFL }), (key, value) => key === 'row' ? undefined : value);
  assert.equal(a, b);
  assert.throws(() => engine.build({ orders: ORDERS, fields, season: '6W26' }), /today/);
});
