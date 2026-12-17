'use strict';
/* PLM model kartında tek model BOM kontrolü (server/lib/plm-bom-check.js).
   Sentetik fixture: gerçek model/kumaş/tedarikçi verisi yok. PLM çağrıları
   sahte api nesnesiyle; canlı PLM isteği yapılmaz. */
const test = require('node:test');
const assert = require('node:assert/strict');
const check = require('../server/lib/plm-bom-check');
const license = require('../server/lib/plm/plm-license');

const row = (type, id, extra = {}) => ({
  styleBomComponentId: 'r' + id, componentType: type, componentId: String(id), componentCode: 'C' + id,
  componentName: type + ' ' + id, mainCategoryName: type === 'Trim' ? 'Trims' : type === 'Material' ? 'Fabric' : 'Embellishment',
  categoryGroupName: 'G', categoryName: type === 'Embellishment' ? 'Print' : 'K', description: '', quantity: 1, ...extra,
});
const storedEntry = (rows, extra = {}) => ({ plmId: '400001', styleId: '900001', isSetStyle: false, fetchedAt: '2026-12-01T10:00:00.000Z', fullCoverage: 'all-normalized', fullComponents: rows, setComponents: [], ...extra });
const general = (extra = {}) => ({ styleId: 900001, plmCode: '400001', mainMaterialId: 1, licenseBrandId: 199, licenseBrandName: 'No License', licenseCharacterId: null, rfIdTrimId: 50, ...extra });
const noNetwork = new Proxy({}, { get: (_, key) => () => { throw new Error('PLM must not be called: ' + String(key)); } });
const kinds = result => result.findings.map(item => [item.rule, item.kind, item.severity, item.part]);

test('local check uses only the stored BOM and the card general: no PLM call, Y1–Y3 unverifiable, Y8 decided', () => {
  const store = { entry: plmId => (plmId === '400001' ? storedEntry([row('Material', 1), row('Trim', 51)]) : null) };
  const out = check.localCheck({ plmCode: '400001', general: general({ extra: 'dropped' }) }, { store, licence: license, api: noNetwork });
  assert.equal(out.phase, 'local');
  assert.equal(out.storedAt, '2026-12-01T10:00:00.000Z');
  assert.deepEqual(kinds(out.result).filter(([rule]) => rule !== 'library'), [
    ['bom', 'fabric-fields-unread', 'unverified', ''],
    ['Y5', 'approval-values-unknown', 'unverified', ''],
    ['Y8', 'rfid-trim-missing', 'error', ''],
  ]);
  assert.ok(out.result.findings.some(item => item.rule === 'library' && item.kind === 'detail-unread' && item.componentId === '1'));

  const missing = check.localCheck({ plmCode: '400002', general: general() }, { store, licence: license });
  assert.deepEqual(kinds(missing.result), [['bom', 'unread', 'unverified', '']]);
  assert.equal(missing.storedAt, null);
});

test('local check of a stored set: one part per child PLM code, part rows only', () => {
  const rows = [row('Material', 1, { setPart: 'A' }), row('Trim', 50, { setPart: 'A' }), row('Material', 2, { setPart: 'B' })];
  const entry = storedEntry(rows, { isSetStyle: true, setComponents: [{ label: 'A', childPlmId: '400011', childStyleId: '900011' }, { label: 'B', childPlmId: '400012', childStyleId: '900012' }] });
  const model = check.localModel(entry, '400001', general());
  assert.deepEqual(model.children.map(child => [child.part, child.bom.components.map(item => item.componentId)]), [['400011', ['1', '50']], ['400012', ['2']]]);
  assert.equal(model.bom, undefined);
  const partial = check.localModel({ ...entry, fullCoverage: 'decoration-only', fullComponents: [] }, '400001', general());
  assert.deepEqual(partial.children.map(child => child.bom.status), ['partial', 'partial']);
});

function fakeApi(data) {
  const calls = [];
  let active = 0, peak = 0;
  const call = name => async (id) => {
    calls.push(name + ':' + id); active += 1; peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    active -= 1;
    const value = data[name] && data[name][id];
    if (value instanceof Error) throw value;
    if (value === undefined) throw Object.assign(new Error('not found'), { code: 'PLM_API_UNSUCCESSFUL' });
    return structuredClone(value);
  };
  const api = {};
  for (const name of ['generalInfo', 'modelInfo', 'styleBomInformation', 'fabricById', 'trimById', 'embellishmentById']) api[name] = call(name);
  return { api, calls, peak: () => peak };
}
const fabric = rates => ({ materialCompositionList: rates.map((rate, i) => ({ compositionTypeName: 'Fibre ' + i, rate })) });

test('detail check reads only this model: general, model, BOM and the library records a rule can use, one at a time', async () => {
  const bomRows = [row('Material', 1, { isMain: true, weight: 180, compositionTypeNames: ['Cotton'] }), row('Material', 2, { isMain: false, weight: null, compositionTypeNames: ['Cotton'] }), row('Trim', 50), row('Trim', 51), row('Embellishment', 70)];
  const fake = fakeApi({
    generalInfo: { 900001: general() },
    modelInfo: { 900001: { isSet: false, childs: [] } },
    styleBomInformation: { 900001: { components: bomRows } },
    fabricById: { 1: fabric([95, 5]), 2: fabric([60, 30]) },
    embellishmentById: { 70: { workflowStatusId: 5, graphicApprovalStatusId: 3, licenseBrandId: 12, licenseBrandName: 'Fixture Brand' } },
  });
  const out = await check.detailCheck({ plmCode: '400001', styleId: 900001 }, { api: fake.api, licence: license, language: 'tr' });
  assert.equal(out.phase, 'detail');
  assert.deepEqual(fake.calls, ['generalInfo:900001', 'modelInfo:900001', 'styleBomInformation:900001', 'fabricById:1', 'fabricById:2', 'embellishmentById:70']);
  assert.equal(fake.peak(), 1, 'PLM okumaları sıralı');
  assert.deepEqual(out.library, { requested: 3, read: 3 });
  assert.deepEqual(kinds(out.result), [
    ['Y2', 'gsm-missing', 'warning', ''],
    ['Y4', 'composition-total', 'error', ''],
    ['Y5', 'approval-values-unknown', 'unverified', ''],
    ['Y7', 'licence-brand-mismatch', 'error', ''],
  ]);
  assert.deepEqual(out.approval, { libraryWorkflow: 'unknown', graphic: 'unknown' });
});

test('detail check of a set reads each part; part labels are child PLM codes; a failed read is unverifiable', async () => {
  const fake = fakeApi({
    generalInfo: { 900001: general({ mainMaterialId: null, rfIdTrimId: null }), 900011: general({ plmCode: '400011', mainMaterialId: 1, rfIdTrimId: null }) },
    modelInfo: { 900001: { isSet: true, childs: [{ styleId: 900001, plmCode: '400001' }, { styleId: 900011, plmCode: '400011' }, { styleId: 900012, plmCode: '400012' }] } },
    styleBomInformation: { 900011: { components: [row('Material', 1, { isMain: true, weight: 150, compositionTypeNames: ['Cotton'] })] } },
    fabricById: { 1: fabric([100]) },
  });
  const out = await check.detailCheck({ plmCode: '400001', styleId: 900001 }, { api: fake.api, licence: license });
  assert.deepEqual(fake.calls.filter(call => !call.startsWith('fabricById')), ['generalInfo:900001', 'modelInfo:900001', 'generalInfo:900011', 'styleBomInformation:900011', 'generalInfo:900012', 'styleBomInformation:900012']);
  assert.deepEqual(kinds(out.result).filter(([rule]) => rule !== 'Y5'), [
    ['bom', 'unread', 'unverified', '400012'],
    ['general', 'unread', 'unverified', '400012'],
  ]);
});

test('a session error stops the detail check; other read errors do not', async () => {
  const expired = Object.assign(new Error('expired'), { code: 'CORENECTUM_API_TOKEN_INVALID' });
  const fake = fakeApi({ generalInfo: { 900001: general() }, modelInfo: { 900001: { isSet: false } }, styleBomInformation: { 900001: expired } });
  await assert.rejects(check.detailCheck({ plmCode: '400001', styleId: 900001 }, { api: fake.api, licence: license }), { code: 'CORENECTUM_API_TOKEN_INVALID' });
  await assert.rejects(check.detailCheck({ plmCode: '400001' }, { api: fake.api, licence: license }), { code: 'PLM_STYLE_ID_REQUIRED' });
});

test('a closed card cancels the detail check: no read starts after the signal aborts', async () => {
  // Temel şeridi gibi: iptal edilmiş sinyalle başlayan okuma PLM_REQUEST_CANCELLED atar.
  const controller = new AbortController();
  const calls = [];
  const read = name => async (id, opts) => {
    calls.push(name);
    if (opts && opts.signal && opts.signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'PLM_REQUEST_CANCELLED' });
    if (name === 'generalInfo') { controller.abort(); return general(); }
    throw new Error('unexpected read ' + name);
  };
  const api = Object.fromEntries(['generalInfo', 'modelInfo', 'styleBomInformation', 'fabricById', 'trimById', 'embellishmentById'].map(name => [name, read(name)]));
  await assert.rejects(check.detailCheck({ plmCode: '400001', styleId: 900001 }, { api, licence: license, signal: controller.signal }), { code: 'PLM_REQUEST_CANCELLED' });
  assert.deepEqual(calls, ['generalInfo', 'modelInfo']);
});

test('library reads are bounded; records beyond the bound stay unverifiable', async () => {
  const rows = Array.from({ length: check.MAX_LIBRARY_READS + 3 }, (_, i) => row('Material', 1000 + i, { isMain: i === 0, weight: 100, compositionTypeNames: ['Cotton'] }));
  const fabrics = Object.fromEntries(rows.map(item => [item.componentId, fabric([100])]));
  const fake = fakeApi({ generalInfo: { 900001: general({ mainMaterialId: 1000, rfIdTrimId: null }) }, modelInfo: { 900001: { isSet: false } }, styleBomInformation: { 900001: { components: rows } }, fabricById: fabrics });
  const out = await check.detailCheck({ plmCode: '400001', styleId: 900001 }, { api: fake.api, licence: license });
  assert.deepEqual(out.library, { requested: check.MAX_LIBRARY_READS + 3, read: check.MAX_LIBRARY_READS });
  assert.equal(out.result.findings.filter(item => item.kind === 'detail-unread').length, 3);
});

test('approval values stay unknown until verified in PLM: no guessed ids', () => {
  assert.deepEqual(check.APPROVAL, {});
  assert.ok(Object.isFrozen(check.APPROVAL));
});

/* ---------------- Route ---------------- */
function mount(overrides = {}) {
  const routes = {};
  const app = { post: (route, ...handlers) => { routes['POST ' + route] = handlers; } };
  const used = [];
  require('../server/routes/plm-bom-check-routes')(app, {
    automationError: (res, err) => res.status(Number(err && err.statusCode) || 500).json({ ok: false, error: err && err.message, code: err && err.code }),
    express: { json: options => ({ json: options }) },
    normalizePlmId: value => String(value == null ? '' : value).trim(),
    userAccess: { requireArea: area => ({ area }) },
    plm: { license, forUser: userId => { used.push(userId); return overrides.api || noNetwork; } },
    store: { entry: () => storedEntry([row('Trim', 50)]), isFullBom: () => true },
    ...overrides.deps,
  });
  return { handlers: routes['POST /api/plm/bom-check'], used, routes };
}
async function invoke(handlers, body) {
  const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, set() { return this; }, json(payload) { this.body = payload; return this; }, on() {} };
  await handlers[handlers.length - 1]({ currentUser: { id: 'u1' }, body }, res);
  return res;
}

test('bom-check route: Collection permission, local phase never reaches PLM, detail reads as the user', async () => {
  const { handlers, used, routes } = mount();
  assert.deepEqual(Object.keys(routes), ['POST /api/plm/bom-check']);
  assert.deepEqual(handlers[0], { area: 'koleksiyon' });
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server/server.js'), 'utf8'), /require\('\.\/routes\/plm-bom-check-routes'\)\(app,/);

  const local = await invoke(handlers, { plmCode: '400001', general: general({ rfIdTrimId: 50 }) });
  assert.equal(local.statusCode, 200);
  assert.equal(local.body.phase, 'local');
  assert.deepEqual(used, [], 'yerel aşama PLM oturumu açmaz');

  assert.equal((await invoke(handlers, {})).statusCode, 400);

  const fake = fakeApi({ generalInfo: { 900001: general() }, modelInfo: { 900001: { isSet: false } }, styleBomInformation: { 900001: { components: [] } } });
  const detailMount = mount({ api: fake.api });
  const detail = await invoke(detailMount.handlers, { plmCode: '400001', styleId: 900001, detail: true, language: 'en' });
  assert.equal(detail.body.phase, 'detail');
  assert.deepEqual(detailMount.used, ['u1']);
  const failed = await invoke(detailMount.handlers, { plmCode: '400001', detail: true });
  assert.deepEqual([failed.statusCode, failed.body.code], [400, 'PLM_STYLE_ID_REQUIRED']);
});
