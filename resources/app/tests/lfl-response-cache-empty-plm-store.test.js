'use strict';

/* Akış D (2026-12-06): PLM BOM deposu dosyası yokken plmBomStore.load() her
   çağrıda YENİ boş depo nesnesi döndürür. /api/lfl yanıt önbelleği depoyu nesne
   kimliğiyle karşılaştırdığı için her istekte görsel kimliği + PLM zenginleştirmesini
   baştan kuruyordu (30k satırda istek başına ~0,9 sn eşzamanlı sunucu işi). Model
   içermeyen depolar aynı çıktıyı ürettiğinden önbellek yeniden kullanılır; yanıt
   birebir aynı kalır. Dolu depo yine nesne kimliğiyle karşılaştırılır. */

const test = require('node:test');
const assert = require('node:assert/strict');
const plmBomStore = require('../server/lib/plm-bom-store');

function row(id) {
  return { id, orderCode: `DEMO-${id}`, plmId: `88${id}`, mag: 'A', mmyg: 'DEMO', classification: 'KAZAK', season: 'S7', inStore: '2027-01-10', fob: 10, quantity: 100,
    manufacturer: 'DEMO A', country: 'CHINA', buyingGroup: 'DEMO', buyer: 'DEMO', _asas: { Renk: 'MAVİ' } };
}

function mountRoutes(runtime, counters) {
  const routes = new Map();
  const register = method => (url, ...handlers) => routes.set(`${method} ${url}`, handlers);
  require('../server/routes/lfl-routes')({ get: register('GET'), post: register('POST') }, {
    sourceUserId: req => req.currentUser.id, cacheForUser: () => runtime, ensureDataLoaded: async () => {}, initialDataLoadPromises: new Map(),
    loadFromModels: async () => runtime, sourceFilterReadiness: () => ({ ready: true }), sourceFilterReadinessMessage: () => 'filter',
    userAccess: { requireArea: () => (_req, _res, next) => next && next(), publicProfile: user => user, appendAudit() {}, filterRowsByScope: (_user, rows) => rows },
    attachModelImageIdentities: rows => { counters.attach++; return rows; }, modelImageIdentityOrders: () => { counters.orders++; return []; },
    withFabricDimensions: meta => ({ ...(meta || {}) }),
    sendDateSafeJson: (res, data) => res.json(JSON.parse(JSON.stringify(data))), apiError: (res, error) => res.status(500).json({ error: error.message }),
  });
  return async () => {
    const res = { code: 200, set() { return this; }, status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
    await routes.get('GET /api/lfl').at(-1)({ query: {}, currentUser: { id: 'buyer' }, body: {} }, res);
    return res;
  };
}

test('/api/lfl: model içermeyen PLM deposu her okumada yeni nesne olsa da zenginleştirme bir kez kurulur ve yanıt aynı kalır', async t => {
  const original = plmBomStore.load;
  t.after(() => { plmBomStore.load = original; });
  plmBomStore.load = () => plmBomStore.emptyStore();
  const counters = { attach: 0, orders: 0 };
  const runtime = { lflLoadedAt: 'v1', lflMeta: {}, lflRows: [row(1), row(2), row(3)] };
  const call = mountRoutes(runtime, counters);
  const first = await call(), second = await call();
  assert.equal(first.code, 200);
  assert.deepEqual(second.data, first.data, 'önbellekten dönen yanıt birebir aynı');
  assert.equal(counters.attach, 1, 'görsel kimliği zenginleştirmesi yalnız bir kez kurulur');
  assert.equal(counters.orders, 1, 'model görsel sipariş dizini yalnız bir kez kurulur');
});

test('/api/lfl: dolu PLM deposu değişince (yeni nesne) zenginleştirme yeniden kurulur', async t => {
  const original = plmBomStore.load;
  t.after(() => { plmBomStore.load = original; });
  const full = () => ({ ...plmBomStore.emptyStore(), models: { 881: { plmId: '881' } } });
  let store = full();
  plmBomStore.load = () => store;
  const counters = { attach: 0, orders: 0 };
  const runtime = { lflLoadedAt: 'v1', lflMeta: {}, lflRows: [row(1), row(2)] };
  const call = mountRoutes(runtime, counters);
  await call(); await call();
  assert.equal(counters.attach, 1, 'aynı dolu depo nesnesi önbelleği kullanır');
  store = full();
  await call();
  assert.equal(counters.attach, 2, 'yeni dolu depo nesnesi önbelleği geçersiz kılar');
  plmBomStore.load = () => null;
  await call(); await call();
  assert.equal(counters.attach, 3, 'okunamayan depo (null) kendi kimliğiyle bir kez kurulur');
});
