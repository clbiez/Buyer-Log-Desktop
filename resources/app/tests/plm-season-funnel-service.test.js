'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const service = require('../server/lib/plm-season-funnel-service');
const registerRoutes = require('../server/routes/plm-season-funnel-routes');

/* Sentetik fixture: kurgusal PLM kodları (9xxxxx), styleId = kod + 1e6,
   DEMO adlar. Gerçek PLM yanıtı, model ya da kişi adı yoktur. */
function codes(count, start = 900001) {
  return Array.from({ length: count }, (_, i) => String(start + i));
}
function styleRow(code, extra = {}) {
  return {
    styleId: Number(code) + 1000000,
    plmCode: String(code),
    styleName: `DEMO-${code}`,
    seasonId: 71, seasonName: 'DEMO SEASON',
    merchSubGroupId: 501, merchSubGroupName: 'Demo Subgroup A',
    buyerGroupId: 601, buyerGroupName: 'Demo Buyer Group',
    workflowStatusId: 903, workflowStatusName: '1- Demo Design',
    orderStatusName: 'Demo Stage 1',
    mainFabricInfo: 'DEMO FABRIC',
    ...extra,
  };
}
/* Sahte PLM API: styleList çağrılarını kaydeder; yanıtı `respond` üretir. */
function fakeApi(respond) {
  const calls = [];
  let active = 0, peak = 0;
  return {
    calls,
    get peak() { return peak; },
    async styleList(params, options) {
      calls.push({ params, options });
      active += 1; peak = Math.max(peak, active);
      await new Promise(resolve => setImmediate(resolve));
      active -= 1;
      const value = await respond(params, options, calls.length);
      if (value instanceof Error) throw value;
      return value;
    },
  };
}
const byFilter = (exclude = new Set()) => params => {
  const requested = params.filters[0].value;
  return { rows: requested.filter(code => !exclude.has(code)).map(code => styleRow(code)), totalCount: null };
};

test('BL PLM codes are read in sequential batches of 100 through the PLM data layer styleList', async () => {
  const api = fakeApi(byFilter());
  const list = codes(250);
  const result = await service.loadFunnelRows(api, { plmCodes: [...list].reverse() });
  assert.equal(api.calls.length, 3);
  assert.equal(api.peak, 1);
  assert.deepEqual(api.calls.map(call => call.params.filters[0].value.length), [100, 100, 50]);
  for (const { params, options } of api.calls) {
    assert.deepEqual(Object.keys(params).sort(), ['filters', 'includeSetChildParts', 'pageNumber', 'pageSize']);
    assert.equal(params.filters[0].column, 'plmCode');
    assert.equal(params.filters[0].operator, 10);
    assert.equal(params.pageNumber, 1);
    assert.equal(params.pageSize, 200);
    assert.equal(params.includeSetChildParts, true);
    assert.equal(options.fresh, false);
  }
  assert.equal(result.requested, 250);
  assert.equal(result.rows.length, 250);
  assert.equal(result.requests, 3);
  assert.deepEqual([result.notFound, result.ambiguous, result.unreadable, result.errors], [[], [], [], []]);
});

test('every requested code ends up in exactly one list: rows, notFound, ambiguous or unreadable', async () => {
  const list = codes(5);
  const api = fakeApi(() => ({
    rows: [
      styleRow(list[0]),
      styleRow(list[1]),
      styleRow(list[1], { styleId: 2999999 }),
      styleRow(list[3]), { ...styleRow(list[3]) },
      styleRow('912345'),
    ],
    totalCount: null,
  }));
  const result = await service.loadFunnelRows(api, { plmCodes: list });
  assert.deepEqual(result.rows.map(row => row.plmCode), [list[0], list[3]]);
  assert.deepEqual(result.ambiguous, [list[1]]);
  assert.deepEqual(result.notFound, [list[2], list[4]]);
  assert.deepEqual(result.unreadable, []);
  // Set parçası gibi istenmeyen kod huniye girmez.
  assert.equal(result.rows.some(row => row.plmCode === '912345'), false);
});

test('returned rows keep only whitelisted funnel fields and no person-like or unrelated PLM fields', async () => {
  const api = fakeApi(params => ({ rows: params.filters[0].value.map(code => styleRow(code, { designerName: 'Person Name', buyer: 'Person Name' })), totalCount: null }));
  const result = await service.loadFunnelRows(api, { plmCodes: codes(2) });
  const engine = require('../public/plm-season-funnel-engine');
  for (const row of result.rows) assert.deepEqual(Object.keys(row), engine.ROW_FIELDS);
  const text = JSON.stringify(result);
  assert.equal(text.includes('Person Name'), false);
  assert.equal(text.includes('DEMO FABRIC'), false);
});

test('a failed batch makes only its codes unreadable; other batches still load', async () => {
  const failure = Object.assign(new Error('CoreNectum API isteği başarısız (HTTP 500).'), { code: 'CORENECTUM_API_HTTP_ERROR', details: { remoteStatus: 500, secret: 'never-copied' } });
  const list = codes(150);
  const api = fakeApi((params, options, call) => (call === 1 ? failure : byFilter()(params)));
  const result = await service.loadFunnelRows(api, { plmCodes: list });
  assert.equal(result.rows.length, 50);
  assert.deepEqual(result.unreadable, list.slice(0, 100));
  assert.deepEqual(result.notFound, []);
  assert.deepEqual(result.errors, [{ code: 'CORENECTUM_API_HTTP_ERROR', message: 'CoreNectum API isteği başarısız (HTTP 500).' }]);
  assert.equal(JSON.stringify(result).includes('never-copied'), false);
});

test('session errors and cancellation stop the whole read', async () => {
  const tokenError = Object.assign(new Error('denied'), { code: 'CORENECTUM_API_TOKEN_INVALID' });
  await assert.rejects(service.loadFunnelRows(fakeApi(() => tokenError), { plmCodes: codes(3) }), error => error.code === 'CORENECTUM_API_TOKEN_INVALID');
  const controller = new AbortController();
  const api = fakeApi((params, options, call) => { if (call === 1) controller.abort(); return byFilter()(params); });
  await assert.rejects(service.loadFunnelRows(api, { plmCodes: codes(250) }, { signal: controller.signal }), error => error.code === 'PLM_REQUEST_CANCELLED');
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].options.signal, controller.signal);
});

test('full pages continue within a batch; an exhausted page limit leaves missing codes unreadable, not "not found"', async () => {
  const list = codes(3);
  const filler = start => Array.from({ length: service.PAGE_SIZE }, (_, i) => styleRow(String(950000 + start + i)));
  // 2. sayfa kısa: parti tamamlandı, bulunmayan kod "PLM'de yok".
  const twoPages = fakeApi((params) => (params.pageNumber === 1 ? { rows: [styleRow(list[0]), ...filler(0).slice(1)], totalCount: null } : { rows: [styleRow(list[1])], totalCount: null }));
  const done = await service.loadFunnelRows(twoPages, { plmCodes: list });
  assert.deepEqual(twoPages.calls.map(call => call.params.pageNumber), [1, 2]);
  assert.deepEqual(done.rows.map(row => row.plmCode), [list[0], list[1]]);
  assert.deepEqual(done.notFound, [list[2]]);
  // Toplam bildirildiyse fazladan sayfa istenmez.
  const exact = fakeApi(() => ({ rows: [styleRow(list[0]), ...filler(0).slice(1)], totalCount: service.PAGE_SIZE }));
  await service.loadFunnelRows(exact, { plmCodes: list });
  assert.equal(exact.calls.length, 1);
  // Her sayfa dolu: sınırda durulur, bulunmayanlar "okunamadı".
  const endless = fakeApi(params => ({ rows: filler(params.pageNumber * 1000), totalCount: null }));
  const capped = await service.loadFunnelRows(endless, { plmCodes: list });
  assert.equal(endless.calls.length, service.MAX_PAGES_PER_BATCH);
  assert.deepEqual(capped.unreadable, list);
  assert.deepEqual(capped.notFound, []);
});

test('fresh is passed to the data layer and scope rules come from the engine', async () => {
  const api = fakeApi(byFilter());
  await service.loadFunnelRows(api, { plmCodes: ['900001'] }, { fresh: true });
  assert.equal(api.calls[0].options.fresh, true);
  await assert.rejects(service.loadFunnelRows(api, { plmCodes: [] }), error => error.code === 'PLM_FUNNEL_MODELS_REQUIRED' && error.statusCode === 400);
  await assert.rejects(service.loadFunnelRows(api, { plmCodes: ['x'] }), error => error.code === 'PLM_FUNNEL_INVALID_ID');
  const result = await service.loadFunnelRows(api, { plmCodes: ['0900001', '900001.0', '900001'] }, { now: () => Date.UTC(2026, 11, 17) });
  assert.equal(result.requested, 1);
  assert.equal(result.fetchedAt, '2026-12-17T00:00:00.000Z');
});

function routeHarness(serviceImpl) {
  const handlers = {};
  const audits = [];
  const areas = [];
  registerRoutes({ post: (path, ...chain) => { handlers[path] = chain; } }, {
    automationError: (res, err) => res.status(Number(err && err.statusCode) || 500).json({ error: err.message, code: err.code }),
    express: { json: () => 'json-parser' },
    userAccess: { requireArea: area => { areas.push(area); return 'area-guard'; }, appendAudit: (...args) => audits.push(args) },
    plm: { forUser: id => ({ userId: id }) },
    service: serviceImpl,
  });
  const chain = handlers['/api/plm/season-funnel'];
  async function call(body) {
    const res = new EventEmitter();
    res.writableFinished = false;
    res.statusCode = 200;
    res.status = code => { res.statusCode = code; return res; };
    res.set = () => res;
    res.json = payload => { res.payload = payload; res.writableFinished = true; return res; };
    const pending = chain[chain.length - 1]({ body, currentUser: { id: 'user-1' } }, res);
    return { res, pending };
  }
  return { chain, areas, audits, call };
}

test('route is Collection-only, returns the service result and audits only a fresh read', async () => {
  const seen = [];
  const harness = routeHarness({ loadFunnelRows: async (api, input, options) => { seen.push({ api, input, fresh: options.fresh }); return { requested: 1, rows: [], notFound: ['900001'], ambiguous: [], unreadable: [], errors: [], requests: 1, fetchedAt: 'x' }; } });
  assert.deepEqual(harness.areas, ['koleksiyon']);
  assert.deepEqual(harness.chain.slice(0, 2), ['area-guard', 'json-parser']);
  const first = await harness.call({ plmCodes: ['900001'] });
  await first.pending;
  assert.equal(first.res.statusCode, 200);
  assert.equal(first.res.payload.ok, true);
  assert.deepEqual(first.res.payload.notFound, ['900001']);
  assert.deepEqual(seen[0], { api: { userId: 'user-1' }, input: { plmCodes: ['900001'] }, fresh: false });
  assert.equal(harness.audits.length, 0);
  const refreshed = await harness.call({ plmCodes: ['900001'], fresh: true });
  await refreshed.pending;
  assert.equal(harness.audits.length, 1);
  assert.equal(harness.audits[0][1], 'PLM_SEASON_FUNNEL_REFRESH');
});

test('route maps validation errors and stops reading when the client disconnects', async () => {
  const engine = require('../public/plm-season-funnel-engine');
  const invalid = routeHarness({ loadFunnelRows: async (api, input) => engine.validateFunnelScope(input) });
  const bad = await invalid.call({ plmCodes: [] });
  await bad.pending;
  assert.equal(bad.res.statusCode, 400);
  assert.equal(bad.res.payload.code, 'PLM_FUNNEL_MODELS_REQUIRED');
  let signal;
  const slow = routeHarness({ loadFunnelRows: (api, input, options) => { signal = options.signal; return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { code: 'PLM_REQUEST_CANCELLED' })))); } });
  const pending = await slow.call({ plmCodes: ['900001'] });
  pending.res.emit('close');
  await pending.pending;
  assert.equal(signal.aborted, true);
  assert.equal(pending.res.payload, undefined);
});

test('route registration keeps the multi-line form the server source helper inlines', () => {
  // Tek satırlık kayıt, helper'ın düzenli ifadesini sonraki bölüme taşıyıp
  // (ör. OAB) kaynak sözleşme testlerini boş metne düşürür.
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '../server/server.js'), 'utf8');
  assert.match(server, /^require\('\.\/routes\/plm-season-funnel-routes'\)\(app, \{\n  automationError,\n  express,\n  userAccess,\n\}\);$/m);
  const source = require('./helpers/server-source')();
  assert.equal(source.split("app.post('/api/plm/season-funnel'").length - 1, 1);
  assert.doesNotMatch(source, /registerPlmSeasonFunnelRoutes/);
  assert.ok(source.indexOf("app.post('/api/plm/season-funnel'") < source.indexOf("app.get('/api/oab/auth/status'"));
});

