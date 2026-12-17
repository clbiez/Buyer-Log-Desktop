'use strict';

/* PLM ölçü tablosu route'ları ve pencere sözleşmesi. Fixture'lar sentetiktir
   (tests/fixtures/plm-measurement-synthetic.json); ağ çağrısı yoktur: temel
   katmanın fetcher'ları sahte bir API ile değiştirilir, normalize ediciler gerçektir. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const plmIndex = require('../server/lib/plm');
const { normalizers: N } = plmIndex.fetchers;
const fixture = require('./fixtures/plm-measurement-synthetic.json');
const core = name => structuredClone(fixture[name].data.coreNectumResultData);

function fakeApp() {
  const routes = {};
  const register = method => (route, ...handlers) => { routes[`${method} ${route}`] = handlers; };
  return { routes, post: register('POST'), get: register('GET') };
}
function routeDeps(api, links = {}) {
  const audits = [], upserts = [];
  return {
    audits, upserts,
    deps: {
      plm: { ...plmIndex, forUser: () => api },
      express: { json: options => ({ json: options }) },
      automationError: (res, err, fallback) => res.status(Number(err && err.statusCode) || 500).json({ error: err && err.message || fallback, code: err && err.code || 'AUTOMATION_ERROR' }),
      loadPlmStyleLinks: () => ({ links }),
      normalizePlmId: value => String(value == null ? '' : value).trim(),
      upsertPlmStyleLinks: items => { upserts.push(...items); return { added: items.length, updated: 0, links: items, count: items.length, revision: 1, updatedAt: 'fixture' }; },
      userAccess: { requireAnyArea: (...areas) => ({ areas }), appendAudit: (...args) => audits.push(args) },
    },
  };
}
async function invoke(handlers, body) {
  const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, set() { return this; }, json(payload) { this.body = payload; return this; } };
  await handlers[handlers.length - 1]({ currentUser: { id: 'u1' }, query: {}, body }, res);
  return res;
}
const plmError = (code, message = code) => Object.assign(new Error(message), { code });

/* Sentetik PLM: 900001 (kod 1000001) kopyası 900009 (kod 1000009); blok 7001. */
function fakeApi(overrides = {}) {
  const calls = [];
  const log = (name, ...args) => calls.push([name, ...args]);
  const api = {
    calls,
    findStyleByPlmCode: async code => {
      log('findStyleByPlmCode', code);
      if (code === '1000001') return { styleId: 900001, plmCode: '1000001', styleName: 'SYNTHETIC STYLE A', seasonName: 'S27' };
      if (code === '1000009') return { styleId: 900009, plmCode: '1000009', styleName: 'SYNTHETIC SOURCE', seasonName: 'S26' };
      throw plmError('PLM_STYLE_NOT_FOUND');
    },
    modelInfo: async styleId => {
      log('modelInfo', styleId);
      if (styleId === 900001) return { plmCode: '1000001', styleName: 'SYNTHETIC STYLE A', copiedFrom: { styleId: 900009, styleName: 'SYNTHETIC SOURCE', plmCode: '1000009' } };
      return { plmCode: '9999999', styleName: 'OTHER', copiedFrom: null };
    },
    measurementInfo: async styleId => { log('measurementInfo', styleId); return N.measurementInfo(core('styleInformation')); },
    measurementDetail: async (styleId, options) => {
      log('measurementDetail', styleId, options.includePassiveSizes);
      if (styleId === 900009) return N.measurementDetail(core('copiedFromDetail'));
      if (styleId === 900404) throw plmError('PLM_API_UNSUCCESSFUL', 'fixture failure');
      return N.measurementDetail(core('styleDetail'));
    },
    patternMeasurementInfo: async id => { log('patternMeasurementInfo', id); return N.patternMeasurementInfo(core('patternInformation')); },
    patternMeasurementDetail: async id => { log('patternMeasurementDetail', id); return N.patternMeasurementDetail(core('patternDetail')); },
    patternWhereUsed: async (id, page) => { log('patternWhereUsed', id, page); return N.patternWhereUsed(core('patternWhereUsed')); },
    ...overrides,
  };
  return api;
}
function register(api, links) {
  const app = fakeApp();
  const ctx = routeDeps(api, links);
  require('../server/routes/plm-measurement-routes')(app, ctx.deps);
  return { app, ...ctx };
}

test('route\'lar Koleksiyon/CP/Siparişler yetkisi ister, ayrı dosyadadır ve server.js\'e bağlıdır', () => {
  const { app } = register(fakeApi());
  assert.deepEqual(Object.keys(app.routes).sort(), [
    'POST /api/plm/measurement/pattern',
    'POST /api/plm/measurement/pattern/where-used',
    'POST /api/plm/measurement/style',
    'POST /api/plm/measurement/styles',
  ]);
  for (const handlers of Object.values(app.routes)) assert.deepEqual(handlers[0], { areas: ['koleksiyon', 'cp', 'orders'] });
  assert.match(read('server/server.js'), /require\('\.\/routes\/plm-measurement-routes'\)\(app,/);
});

test('style: PLM koduyla çözülür, bağlantı yazılır; başlık, pasifsiz tablo, kopya kaynağı ve blok kalıp döner', async () => {
  const api = fakeApi();
  const { app, upserts, audits } = register(api);
  const res = await invoke(app.routes['POST /api/plm/measurement/style'], { plmCode: '1000001' });
  assert.equal(res.statusCode, 200);
  const body = res.body;
  assert.deepEqual(body.style, { styleId: '900001', plmCode: '1000001', styleName: 'SYNTHETIC STYLE A' });
  assert.equal(body.header.baseSize.code, '9-10Y');
  assert.equal(body.table.baseSizeCode, '9-10Y');
  assert.ok(body.table.poms.length > 0);
  assert.deepEqual(body.copiedFrom, { styleId: '900009', plmCode: '1000009', styleName: 'SYNTHETIC SOURCE' });
  assert.deepEqual(body.pattern, { patternId: '7001', name: 'SYN-BLOCK-TEE' });
  assert.deepEqual(body.errors, {});
  assert.deepEqual(upserts.map(link => [link.plmId, link.styleId]), [['1000001', '900001']]);
  assert.ok(body.styleLinks, 'yeni bağlantı istemciye bildirilir');
  assert.deepEqual(api.calls.find(call => call[0] === 'measurementDetail'), ['measurementDetail', 900001, false], 'pasif bedenler istenmez');
  assert.equal(audits.length, 0, 'önbellekten okuma denetlenmez');
  assert.doesNotMatch(JSON.stringify(body), /SYNTHETIC PERSON/, 'kişi adı yanıta girmez');
});

test('style: eskimiş kayıtlı bağlantı PLM koduyla yeniden çözülür; fresh denetlenir', async () => {
  const api = fakeApi();
  const { app, upserts, audits } = register(api, { 1000001: { styleId: '555' } });
  const res = await invoke(app.routes['POST /api/plm/measurement/style'], { plmCode: '1000001', fresh: true });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(api.calls.filter(call => call[0] === 'modelInfo').map(call => call[1]), [555, 900001]);
  assert.equal(res.body.style.styleId, '900001');
  assert.deepEqual(upserts.map(link => [link.plmId, link.styleId]), [['1000001', '900001']]);
  assert.equal(audits[0][1], 'PLM_MEASUREMENT_REFRESH');
});

test('style: bölüm hatası pencereyi düşürmez; hepsi düşerse 502; oturum hatası durdurur; kod yoksa 400', async () => {
  const partial = register(fakeApi({ measurementInfo: async () => { throw plmError('PLM_API_UNSUCCESSFUL'); } }));
  const ok = await invoke(partial.app.routes['POST /api/plm/measurement/style'], { styleId: 900001 });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.errors.info.code, 'PLM_API_UNSUCCESSFUL');
  assert.equal(ok.body.header, null);
  assert.equal(ok.body.pattern, null, 'başlık yoksa blok kalıp bilinmez');
  assert.ok(ok.body.table, 'tablo yine döner');

  const fail = async () => { throw plmError('PLM_API_UNSUCCESSFUL', 'fixture down'); };
  const none = register(fakeApi({ modelInfo: fail, measurementInfo: fail, measurementDetail: fail }));
  const bad = await invoke(none.app.routes['POST /api/plm/measurement/style'], { styleId: 900001 });
  assert.equal(bad.statusCode, 502);
  assert.equal(bad.body.code, 'PLM_API_UNSUCCESSFUL');

  const token = register(fakeApi({ measurementInfo: async () => { throw Object.assign(plmError('CORENECTUM_API_TOKEN_INVALID'), { statusCode: 401 }); } }));
  const stopped = await invoke(token.app.routes['POST /api/plm/measurement/style'], { styleId: 900001 });
  assert.equal(stopped.statusCode, 401);
  assert.equal(stopped.body.code, 'CORENECTUM_API_TOKEN_INVALID');

  const missing = await invoke(partial.app.routes['POST /api/plm/measurement/style'], {});
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body.code, 'PLM_CODE_REQUIRED');
});

test('styles: sıralı, tekrarlar tek okuma, öğe hatası listeyi düşürmez, en fazla 12 model', async () => {
  const api = fakeApi();
  const { app } = register(api);
  const route = app.routes['POST /api/plm/measurement/styles'];
  const res = await invoke(route, { items: [{ styleId: 900009 }, { styleId: '900009' }, { plmCode: '1000001' }, { styleId: 900404 }, {}] });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.results.map(result => [result.styleId, Boolean(result.table), result.error && result.error.code]), [
    ['900009', true, undefined], ['900001', true, undefined], ['900404', false, 'PLM_API_UNSUCCESSFUL'],
  ]);
  assert.deepEqual(api.calls.filter(call => call[0] === 'measurementDetail').map(call => call[1]), [900009, 900001, 900404]);
  assert.ok(!api.calls.some(call => call[0] === 'modelInfo' || call[0] === 'measurementInfo'), 'karşılaştırma yalnız ölçü detayını okur');
  const tooMany = await invoke(route, { items: Array.from({ length: 13 }, (_, index) => ({ styleId: index + 1 })) });
  assert.equal(tooMany.statusCode, 413);
  assert.equal((await invoke(route, {})).statusCode, 400);
});

test('pattern ve where-used: kritik POM işaretli tablo; sayfa boyutu sınırlı, satırlar tekilleşir', async () => {
  const api = fakeApi();
  const { app } = register(api);
  const pattern = await invoke(app.routes['POST /api/plm/measurement/pattern'], { patternId: '7001' });
  assert.equal(pattern.statusCode, 200);
  assert.equal(pattern.body.pattern.patternId, '7001');
  assert.equal(pattern.body.table.source, 'pattern');
  assert.ok(pattern.body.table.poms.some(pom => pom.critical === true));
  assert.equal((await invoke(app.routes['POST /api/plm/measurement/pattern'], { patternId: 'x' })).statusCode, 400);

  const used = await invoke(app.routes['POST /api/plm/measurement/pattern/where-used'], { patternId: 7001, pageNumber: 2, pageSize: 5000 });
  assert.equal(used.statusCode, 200);
  assert.deepEqual(api.calls.find(call => call[0] === 'patternWhereUsed'), ['patternWhereUsed', 7001, { pageNumber: 2, pageSize: 200 }]);
  assert.deepEqual(used.body.items.map(item => item.styleId), ['900001', '900002']);
  assert.equal(used.body.pageNumber, 2);
});

test('pencere lazy yüklenir: perf-runtime özelliği, sağ tık menüsü; index.html betik etiketi yok', () => {
  const perf = read('public/perf-runtime.js');
  assert.match(perf, /plmMeasurement:\['plm-measurement-diff\.js\?rev=1','plm-measurement\.js\?rev=1'\]/);
  assert.match(perf, /plmMeasurement:\['plm-measurement\.css'\]/);
  assert.match(read('public/row-context-menu.js'), /ensureFeature\('plmMeasurement'\)[\s\S]{0,200}BLPlmMeasurement\.openForRow\(/);
  assert.doesNotMatch(read('public/index.html'), /plm-measurement(?:-diff)?\.js/);
  const ui = read('public/plm-measurement.js');
  assert.match(ui, /BLPlmMeasurementDiff/, 'fark kuralları tek yerde: saf modül');
  assert.doesNotMatch(ui, /\/api\/corenectum/, 'pencere PLM\'ye doğrudan bağlanmaz');
  for (const route of ['/api/plm/measurement/style', '/api/plm/measurement/styles', '/api/plm/measurement/pattern', '/api/plm/measurement/pattern/where-used']) assert.ok(ui.includes(`'${route}'`), route);
  assert.match(ui, /ensureLibrary\('xlsx'\)/, 'Excel kütüphanesi ihtiyaç anında yüklenir');
});
