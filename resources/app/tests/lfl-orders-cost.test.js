'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { createTableSearch } = require('./helpers/bl-table-search');
const engine = require('../public/lfl-calculation-engine');
const orders = require('../server/lib/postfob-orders');
const view = require('../public/postfob-orders-view');
const script = fs.readFileSync(require.resolve('../public/lfl.js'), 'utf8')
  .replace('window.__lflTest={', 'window.__lflTest={state,loadCostIndex,compute,renderMetricControl,');
const response = (data, status = 200) => ({ status, ok: status < 400, json: async () => data });
function client(fetch, lang = 'en') {
  const controls = { lflCurrentSeason: { value: 'W7' }, lflCompareSeason: { value: 'W6' }, lflMetricHint: {} };
  const window = { BLLflCalculationEngine: engine, BLPostFobOrders: view, BLTableExport: require('../public/table-export'),
    classifyDtrByManufacturer: () => 'DTR' };
  vm.runInNewContext(script, { window, fetch, AbortController, appLang: lang, BLBusinessRules: require('../public/business-rules'),
    BLTableSearch: createTableSearch(), document: { getElementById: id => controls[id], querySelectorAll: () => [], addEventListener() {} },
    localStorage: { getItem() {}, setItem() {} }, console, setTimeout, clearTimeout });
  const api = window.__lflTest;
  api.applyMetricForTest('landedActual');
  return { api, window, hint: controls.lflMetricHint };
}
const line = n => ({ order: String(n), colour: 'K01', qty: 100, fob: 1, landedActual: n, landedForecast: n + 1,
  integralLast: n + 2, customsRate: n / 100, freightRate: n / 10, extraRate: (n - 5) / 100 });
const row = n => ({ orderCode: '00' + n, colourCode: 'k01', modelName: 'M', manufacturer: 'ABC', country: 'TURKIYE',
  mag: 'MAG', mmyg: 'MMYG', classification: 'BODY', season: 'W' + n, inStoreMonth: '202' + n + '-07', fob: 20, quantity: n * 10 });
const packed = lines => orders.pack(orders.summarizeLines(lines));
const near = (actual, expected) => assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, actual + ' != ' + expected);

test('W7/W6/W5: all seven metrics use Orders values beyond the Overview limit, including zero rates', async () => {
  const lines = [7, 6, 5].map(line);
  const pack = packed([...lines, { ...line(7), colour: 'K02', landedActual: 100 },
    ...Array.from({ length: 10000 }, (_, i) => line(10000 + i))]);
  const requests = [];
  const { api, hint } = client(async url => {
    requests.push(url);
    return response(url === '/api/orders-postfob' ? pack : { snapshot: { rows: [line(6)], truncated: true } });
  });
  const rows = [7, 6, 5].map(row);
  const ordersRows = rows.map(r => ({ 'Order Code': r.orderCode, 'C.Code': r.colourCode }));
  view.attach(ordersRows, pack);
  api.setPeriodStateForTest({ rows, extraPeriods: [{ season: 'W5', months: ['2025-07'] }] });
  assert.equal(api.compute().current.qty, 0);
  await api.loadCostIndex();
  assert.deepEqual(requests, ['/api/orders-postfob']);
  for (const { key, mode } of engine.METRICS.filter(m => m.source === 'cost')) {
    api.state.metric = key;
    api.setPeriodStateForTest({ rows });
    const a = api.compute(), [c, p, old] = ordersRows.map(r => r['PF ' + key]);
    near(a.current.avg, c);
    near(a.previous.avg, p);
    near(a.chain[0].summary.avg, old);
    assert.equal(a.chain[0].qty, 50);
    const change = (x, y) => mode === 'difference' ? x - y : (x / y - 1) * 100;
    near(a.weightedPriceChange, change(c, p));
    near(a.fisherPriceChange, change(c, p));
    near(a.chain[0].priceChange, change(p, old));
    near(a.groups[0].chain[0].change, change(p, old));
    near(api.manufacturerVolumes(a.currentRows, a.compareRows)[0].fobChange, change(c, p));
    near(api.detailColumns().find(col => col.key === 'lflMetricValue').excel(rows[2]).v, old);
    api.renderMetricControl(a);
    assert.match(hint.textContent, /Orders.*W5.*100%/);
  }
});

test('packed post-FOB uses paired cube rows only, and never substitutes another colour, Trial or a missing value', async () => {
  const pack = packed([line(7), { ...line(7), fob: null, landedActual: 11 }, { ...line(6), landedActual: null }]);
  const { api } = client(async () => response(pack));
  api.applyMetricForTest('postFob');
  await api.loadCostIndex();
  near(api.summary([row(7)]).avg, 6);
  assert.equal(api.summary([row(6), { ...row(7), colourCode: 'K02' }, { ...row(7), isTrial: true, orderCode: 'TRIAL-7' }]).qty, 0);
});

test('an absent Orders pack allows a separately guarded complete snapshot, never a capped snapshot', async () => {
  for (const truncated of [false, true]) {
    const { api, hint } = client(async url => url === '/api/orders-postfob' ? response(null, 204) :
      response({ snapshot: { rows: [line(7)], truncated } }), 'tr');
    await api.loadCostIndex();
    api.renderMetricControl();
    assert.equal(api.summary([{ ...row(7), orderCode: '7' }]).qty, truncated ? 0 : 70);
    assert.match(hint.textContent, truncated ? /sınır/ : /Genel Bakış/);
  }
});

test('denied Orders requests do not retry against another source', async () => {
  const calls = [];
  const { api } = client(async url => { calls.push(url); return response({}, 403); });
  await api.loadCostIndex();
  assert.equal(api.state.cost.status, 'forbidden');
  assert.deepEqual(calls, ['/api/orders-postfob']);
});

test('background Orders refresh invalidates cached costs without fetching while hidden or accepting a late response', async () => {
  let release;
  const old = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const { api, window } = client(async () => ++calls === 1 ? old : response(packed([line(7)])));
  const pending = api.loadCostIndex();
  window.invalidateLflPostFob();
  assert.equal(calls, 1);
  await api.loadCostIndex();
  release(response(packed([{ ...line(7), landedActual: 19 }])));
  await pending;
  near(api.summary([row(7)]).avg, 7);
  window.invalidateLflPostFob();
  assert.equal(api.summary([row(7)]).qty, 0);
  assert.equal(calls, 2);
  const app = fs.readFileSync(require.resolve('../public/app-main.js'), 'utf8');
  assert.match(app, /function ordersPostfobChanged\(\)\{[^}]*window\.invalidateLflPostFob/);
});
