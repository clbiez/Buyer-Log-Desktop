'use strict';

/* PLM kumaş route'ları (server/routes/plm-fabric-routes.js).
   Sahte app + sahte PLM katmanı + sahte BOM deposu; tüm veriler sentetiktir. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const register = require('../server/routes/plm-fabric-routes');
const bomStore = require('../server/lib/plm-bom-store');

function fakeApp() {
  const routes = {};
  const add = method => (route, ...handlers) => { routes[`${method} ${route}`] = handlers; };
  return { routes, post: add('POST'), get: add('GET') };
}
function deps(overrides) {
  return {
    express: { json: options => ({ json: options }) },
    automationError: (res, err, fallback) => res.status(Number(err && err.statusCode) || 500).json({ error: err && err.message || fallback, code: err && err.code || 'AUTOMATION_ERROR' }),
    normalizePlmId: value => String(value == null ? '' : value).trim().replace(/^_+/, ''),
    userAccess: { requireArea: area => ({ area }) },
    ...overrides,
  };
}
async function invoke(handlers, req) {
  const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, set() { return this; }, json(payload) { this.body = payload; return this; } };
  await handlers[handlers.length - 1]({ currentUser: { id: 'u1' }, ...req }, res);
  return res;
}
const MATERIAL = { styleBomComponentId: 11, componentType: 'Material', componentId: 900001, componentCode: 'SYN-1', componentName: 'Synthetic fleece', mainCategoryName: 'Knit', categoryGroupName: 'Circular', categoryName: 'Three Thread', weight: 260, compositionTypeNames: ['65,00% Cotton', '35,00% Polyester'], labelPlacementName: 'Main Fabric', isMain: true, description: 'GÖVDE', prefix: '30/1 Ne', gauge: '', quantity: 1, library: { kind: 'material', materialId: 900001 } };
const TRIM = { styleBomComponentId: 12, componentType: 'Trim', componentId: 800001, componentName: 'Synthetic label', quantity: 1, library: { kind: 'trim', trimId: 800001 } };

test('route\'lar Koleksiyon yetkisi ister ve server.js\'e bağlıdır', () => {
  const app = fakeApp();
  register(app, deps({ plm: {}, bomStore: {} }));
  assert.deepEqual(Object.keys(app.routes).sort(), ['POST /api/plm-sync/bom/fabrics', 'POST /api/plm/fabric-where-used', 'POST /api/plm/style-fabrics']);
  for (const handlers of Object.values(app.routes)) assert.deepEqual(handlers[0], { area: 'koleksiyon' });
  const server = fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf8');
  assert.match(server, /require\('\.\/routes\/plm-fabric-routes'\)\(app,/);
});

test('style-fabrics: yalnız kumaş satırları, beyaz listeli alanlar; fresh iletilir; styleId zorunlu', async () => {
  const calls = [];
  const api = { styleBomInformation: async (styleId, options) => { calls.push([styleId, options.fresh]); return { styleId, styleBomId: 5, components: [MATERIAL, TRIM] }; } };
  const app = fakeApp();
  register(app, deps({ plm: { forUser: () => api }, bomStore: {} }));
  const res = await invoke(app.routes['POST /api/plm/style-fabrics'], { body: { styleId: 777, fresh: true } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, [[777, true]]);
  assert.equal(res.body.fabrics.length, 1);
  assert.equal(res.body.fabrics[0].componentId, 900001);
  assert.deepEqual(res.body.fabrics[0].compositionTypeNames, ['65,00% Cotton', '35,00% Polyester']);
  assert.equal('library' in res.body.fabrics[0], false);
  assert.equal('quantity' in res.body.fabrics[0], false, 'BOM quantity sarfiyat değildir, taşınmaz');
  const missing = await invoke(app.routes['POST /api/plm/style-fabrics'], { body: { styleId: 'abc' } });
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body.code, 'PLM_STYLE_ID_REQUIRED');
});

test('style-fabrics: BOM başka modele aitse veri dönmez; PLM oturum hatası iletilir', async () => {
  let mode = 'mismatch';
  const api = { styleBomInformation: async () => {
    if (mode === 'auth') throw Object.assign(new Error('expired'), { code: 'CORENECTUM_API_TOKEN_INVALID', statusCode: 409 });
    return { styleId: 999, components: [MATERIAL] };
  } };
  const app = fakeApp();
  register(app, deps({ plm: { forUser: () => api }, bomStore: {} }));
  const res = await invoke(app.routes['POST /api/plm/style-fabrics'], { body: { styleId: 777 } });
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, 'PLM_BOM_STYLE_MISMATCH');
  assert.equal(res.body.fabrics, undefined);
  mode = 'auth';
  const auth = await invoke(app.routes['POST /api/plm/style-fabrics'], { body: { styleId: 777 } });
  assert.equal(auth.statusCode, 409);
  assert.equal(auth.body.code, 'CORENECTUM_API_TOKEN_INVALID');
});

test('fabric-where-used: tek sayfa 200, toplamlar ve satırlar iletilir; kimlik zorunlu', async () => {
  const calls = [];
  const api = { fabricWhereUsed: async (materialId, params, options) => {
    calls.push([materialId, params, options.fresh]);
    return { totalStyleCount: 3, totalQuantity: 1500, rows: [{ styleId: 501, plmCode: '1001', styleName: 'Synthetic A', seasonName: 'SS27', quantity: 1200, workflowStatusName: '', buyerGroupName: '' }] };
  } };
  const app = fakeApp();
  register(app, deps({ plm: { forUser: () => api }, bomStore: {} }));
  const res = await invoke(app.routes['POST /api/plm/fabric-where-used'], { body: { materialId: '900001' } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, [[900001, { pageNumber: 1, pageSize: 200 }, false]]);
  assert.deepEqual([res.body.totalStyleCount, res.body.totalQuantity, res.body.rows.length, res.body.pageSize], [3, 1500, 1, 200]);
  const missing = await invoke(app.routes['POST /api/plm/fabric-where-used'], { body: { materialId: 0 } });
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body.code, 'PLM_MATERIAL_ID_REQUIRED');
});

test('bom/fabrics: PLM\'ye gitmez; depodan yalnız kumaş satırları, eski kayıt "decorations-only"; parti sınırlı', async () => {
  const store = {
    _revision: 4,
    models: {
      1001: { plmId: '1001', fullCoverage: 'all-normalized', fullComponents: [{ componentType: 'Material', componentId: '900001', categoryName: 'Jersey', description: 'GÖVDE' }, { componentType: 'Trim', componentId: '800001' }] },
      1002: { plmId: '1002', components: [{ componentType: 'Embellishment', componentId: '700001' }] },
    },
  };
  const plm = { forUser() { throw new Error('PLM çağrılmamalı'); } };
  const app = fakeApp();
  register(app, deps({ plm, bomStore: { load: () => store, fabricEntry: bomStore.fabricEntry } }));
  const handlers = app.routes['POST /api/plm-sync/bom/fabrics'];
  const res = await invoke(handlers, { body: { plmIds: ['1001', '_1002', '1003', '1001'] } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual([res.body.requested, res.body.found, res.body.revision], [3, 2, 4]);
  assert.deepEqual(res.body.entries['1001'].fabrics.map(item => item.componentId), ['900001']);
  assert.equal(res.body.entries['1001'].coverage, 'full');
  assert.deepEqual(res.body.entries['1002'], { plmId: '1002', coverage: 'decorations-only', fetchedAt: null, fabrics: [] });
  const bad = await invoke(handlers, { body: {} });
  assert.equal(bad.statusCode, 400);
  const tooMany = await invoke(handlers, { body: { plmIds: Array.from({ length: 1001 }, (_, i) => String(i + 1)) } });
  assert.equal(tooMany.statusCode, 413);
});
