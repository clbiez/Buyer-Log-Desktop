'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { fetchPlmInputs, fetchBlockChart, chartFromDetail, fabricLines } = require('../server/lib/fabric-consumption-plm');
const { normalizePlmId } = require('../server/lib/plm-id');
const plmClient = require('../server/lib/plm/plm-client');
const fetchers = require('../server/lib/plm/plm-fetchers');
const endpoints = require('../server/lib/plm/plm-endpoints');

/* Sentetik CoreNectum yanıtları: alan adları 2026-12-17 canlı keşif
   raporundaki şemayla aynıdır, kodlar/adlar/değerler uydurmadır. İstekler
   gerçek PLM istemcisi + temel katman fetcher'larından geçer (ağ yok). */
const cell = (id, code, value, extra = {}) => ({ productSizeId: id, productSizeCode: code, pomSizeValue: value, gradeRuleSizeValue: 0, styleMeasurementSizeIsDeleted: false, ...extra });
const measurementCore = () => ({
  styleMeasurementId: 9, baseProductSizeId: 691, baseProductSizeCode: null,
  sizeColumns: ['9y-10y', '10y-11y'],
  createdBy: 'Kişi Adı', modifiedBy: 'Kişi Adı',
  poms: [
    { sequence: 20, styleMeasurementPomId: 502, pomCode: 'W170', pomName: 'CHEST', toleranceMinusMetric: 0.7, tolerancePlusMetric: 1, sizeValues: [cell(691, '9y-10y', 45.5), cell(692, '10y-11y', 47)] },
    { sequence: 10, styleMeasurementPomId: 501, pomCode: 'L04 ', pomName: 'BODY LENGTH', sizeValues: [cell(691, '9y-10y', 57), cell(692, '10y-11y', '60'), cell(700, '16y-17y', 70, { styleMeasurementSizeIsDeleted: true })] },
    { sequence: 30, styleMeasurementPomId: 503, pomCode: 'E01', sizeValues: [cell(691, '9y-10y', null)] },
    { sequence: 40, styleMeasurementPomId: 504, pomCode: 'E01', sizeValues: [cell(691, '9y-10y', 3)] },
  ],
});
const bomCore = styleId => ({ styleBom: { styleId, styleBomComponents: [
  { componentType: 'Material', componentId: 900002, mainCategoryName: 'Knit', categoryGroupName: 'Circular', categoryName: '2*2 Rib', componentName: '30/1 380 gsm', weight: 380, isMain: false, labelPlacementName: '2.Fabric', description: 'KOL UCU + ETEK UCU', compositionTypeNames: ['95,00% Cotton', '5,00% Elastane'], quantity: 1 },
  { componentType: 'Material', componentId: 900001, mainCategoryName: 'Knit', categoryName: 'Three Thread', componentName: 'Three Thread 260 gsm', weight: 260, isMain: null, labelPlacementName: 'Main Fabric', description: 'ANA BEDEN + KAPÜŞON', quantity: 1, createdBy: 'Kişi Adı' },
  { componentType: 'Material', componentId: 900003, mainCategoryName: 'Knit', categoryName: 'Jersey', componentName: 'Süprem 150', weight: 150, isMain: false, description: 'CEP TORBASI' },
  { componentType: 'Material', componentId: 900003, mainCategoryName: 'Knit', categoryName: 'Jersey', componentName: 'Süprem 150', weight: 0, isMain: false, description: 'ENSE BİYESİ' },
  { componentType: 'Material', componentId: 900004, mainCategoryName: 'Lace', categoryName: 'Tulle', componentName: 'Synthetic tulle', weight: 40, isMain: false, description: 'ETEK' },
  { componentType: 'Trim', componentId: 800001, mainCategoryName: 'Knit', categoryName: 'Label' },
] } });
const fabricCore = materialId => ({
  900001: { materialId: 900001, name: 'Three Thread', weight: 260, width: 0, widthUOMId: 2 },
  900002: { materialId: 900002, name: '2*2 Rib', weight: 380, width: 125, widthUOMId: 2 },
  900003: { materialId: 900003, name: 'Süprem', weight: 150, width: 180, widthUOMId: 2 },
})[materialId] || {};
const blockCore = () => ({ poms: [
  { sequence: 1, pomCode: 'W20', pomName: 'THIGH WIDTH', sizeValues: [{ productSizeCode: '9-10Y', pomSizeValue: 30 }, { productSizeCode: '10-11Y', pomSizeValue: 31 }] },
  { sequence: 2, pomCode: 'L04', sizeValues: [{ productSizeCode: '9-10Y', pomSizeValue: 55 }] },
] });

const SET = { plmId: '2900100', styleId: 9100100 };
const TOP = { plmId: '2900101', styleId: 9100101 };
const BOTTOM = { plmId: '2900102', styleId: 9100102 };
function modelCore(styleId) {
  if (styleId === SET.styleId) {
    return { style: { styleId, plmCode: SET.plmId, styleName: 'SYN SET', isSet: true, childs: [
      { styleId: TOP.styleId, plmCode: TOP.plmId, styleName: 'SYN TOP', createdBy: 'Kişi Adı' },
      { styleId: BOTTOM.styleId, plmCode: BOTTOM.plmId, styleName: 'SYN BOTTOM' },
      { styleId: SET.styleId, plmCode: SET.plmId, styleName: 'SYN SET' },
    ] } };
  }
  const piece = [TOP, BOTTOM].find(item => item.styleId === styleId);
  return { style: { styleId, plmCode: piece ? piece.plmId : '2172888', styleName: 'DEMO', isSet: false, childs: [] } };
}

function fixtureSettings() {
  return { normalizeToken: value => String(value || '').trim(), getToken: () => 'fixture-token', currentTokenGeneration: () => 1, markTokenRejected: () => {}, publicSettings: () => ({ mode: 'fixture', source: 'fixture' }) };
}
function fakePlm({ links = {}, styleListRows = [], bomStyleId, measurement = measurementCore, block = blockCore, sizeInfo = { blockFitId: 4400, blockFitName: 'SYN BLOCK' }, model = modelCore } = {}) {
  const calls = [];
  const byPath = Object.fromEntries(Object.values(endpoints.ENDPOINTS).map(def => [def.url, def.key]));
  const fetch = async (url, init) => {
    const parsed = new URL(url);
    const key = byPath[parsed.origin + parsed.pathname];
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ key, endpoint: parsed.pathname.split('/').pop(), method: init.method, body });
    const core = {
      STYLE_LIST: () => ({ styleListResult: styleListRows }),
      MODEL_INFO: () => model(body.styleId),
      MEASUREMENT_DETAIL: () => measurement(body.styleId),
      STYLE_BOM_INFORMATION: () => bomCore(bomStyleId ?? body.styleId),
      FABRIC_BY_ID: () => ({ fabric: fabricCore(body.materialId) }),
      SIZE_INFO: () => ({ styleSizeInformation: sizeInfo }),
      PATTERN_MEASUREMENT_DETAIL: () => block(body.patternId),
    }[key];
    if (!core) throw new Error(`unexpected ${url}`);
    const payload = { data: { coreNectumResultData: core(), success: true, message: '', statusType: 1 } };
    return { ok: true, status: 200, text: async () => JSON.stringify(payload), headers: { get: () => 'application/json' } };
  };
  const client = plmClient.createPlmClient({ settings: fixtureSettings(), fetch, sleep: async () => {} });
  const api = fetchers.createPlmApi({ client }).forUser('u1');
  return { calls, deps: { api, normalizePlmId, loadLinks: () => ({ links }), now: () => Date.UTC(2026, 11, 17) } };
}

test('measurement detail becomes the engine chart: trimmed codes, sequence order, base size by id, deleted sizes out', () => {
  const detail = fetchers.normalizers.measurementDetail(measurementCore());
  const chart = chartFromDetail(detail);
  assert.equal(chart.baseSize, '9y-10y');
  assert.deepEqual(chart.sizes, ['9y-10y', '10y-11y']);
  assert.deepEqual(chart.poms.map(pom => pom.code), ['L04', 'W170', 'E01', 'E01']);
  assert.deepEqual(chart.poms.map(pom => pom.key), ['501', '502', '503', '504']);
  assert.deepEqual(chart.poms[0].values, { '9y-10y': 57, '10y-11y': 60 });
  assert.equal(chart.poms[2].values['9y-10y'], null, 'an empty PLM cell stays unknown, not zero');
  assert.doesNotMatch(JSON.stringify(chart), /Kişi Adı/, 'person fields are never read');
  assert.equal(chartFromDetail(fetchers.normalizers.measurementDetail({ poms: [] })), null);
  assert.equal(chartFromDetail(null), null);
  // Pasif beden ve silinmiş hücre tabloya girmez.
  const passive = chartFromDetail({ passiveProductSizeIds: [692], sizeColumns: [{ productSizeId: 691, productSizeCode: '9y-10y' }, { productSizeId: 692, productSizeCode: '10y-11y' }], poms: [{ pomCode: 'L04', sizeValues: [{ productSizeId: 691, productSizeCode: '9y-10y', pomSizeValue: 57 }, { productSizeId: 692, productSizeCode: '10y-11y', pomSizeValue: 60 }] }] });
  assert.deepEqual(passive.sizes, ['9y-10y']);
  assert.deepEqual(passive.poms[0].values, { '9y-10y': 57 });
});

test('every BOM material is a fabric line: roles, usage, and an unrecognised type is kept, not dropped', () => {
  const lines = fabricLines(fetchers.normalizers.bomInformation(bomCore(77)).components);
  assert.deepEqual(lines.map(line => [line.role, line.categoryName, line.gsm, line.usage, line.construction]), [
    ['main', 'Three Thread', 260, 'ANA BEDEN + KAPÜŞON', 'knit'],
    ['rib', '2*2 Rib', 380, 'KOL UCU + ETEK UCU', 'knit'],
    ['bag', 'Jersey', 150, 'CEP TORBASI', 'knit'],
    ['other', 'Jersey', null, 'ENSE BİYESİ', 'knit'],
    ['other', 'Tulle', 40, 'ETEK', ''],
  ], 'main comes from the "Main Fabric" placement when isMain is unset; the Trim row is not a fabric');
  assert.equal(lines[4].typeName, 'Lace');
  assert.equal(lines[1].composition, '95,00% Cotton, 5,00% Elastane');
  assert.equal(lines[0].materialId, '900001');
});

test('fabric row, material id and main fabric follow the PLM fabric summary rule (one rule, one place)', () => {
  const summary = require('../public/plm-fabric-summary.js');
  const components = fetchers.normalizers.bomInformation(bomCore(77)).components;
  const lines = fabricLines(components);
  const rows = components.filter(summary.isMaterialRow);
  assert.equal(lines.length, rows.length, 'exactly the summary\'s fabric rows');
  const expected = rows.map(row => [summary.materialIdOf(row), summary.isMain(row)])
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  assert.deepEqual(lines.map(line => [line.materialId, line.isMain]), expected);
  const lib = fs.readFileSync(path.join(__dirname, '../server/lib/fabric-consumption-plm.js'), 'utf8');
  assert.match(lib, /require\('\.\.\/\.\.\/public\/plm-fabric-summary\.js'\)/);
  assert.match(lib, /fabricSummary\.isMaterialRow\(/);
  assert.match(lib, /fabricSummary\.isMain\(/);
  assert.match(lib, /fabricSummary\.materialIdOf\(/);
  assert.doesNotMatch(lib, /MAIN FABRIC|ANA KUMAS|'MATERIAL'/, 'no second copy of the fabric rules');
});

test('PLM inputs use the linked styleId, check it against the model PLM code and read widths from the fabric library', async () => {
  const { calls, deps } = fakePlm({ links: { 2172888: { plmId: '2172888', styleId: '2628028' } } });
  const result = await fetchPlmInputs({ plmId: '2172888' }, deps);
  assert.equal(result.kind, 'piece');
  assert.equal(result.plmId, '2172888');
  assert.equal(result.styleId, '2628028');
  assert.equal(result.styleName, 'DEMO');
  assert.equal(result.chart.poms.length, 4);
  assert.equal(result.fetchedAt, '2026-12-17T00:00:00.000Z');
  assert.deepEqual(result.fabrics.map(line => [line.role, line.widthM]), [['main', null], ['rib', 1.25], ['bag', 1.8], ['other', null], ['other', null]],
    'width 0 in PLM stays unknown; only the lines used in the calculation are looked up');
  assert.deepEqual(calls.map(call => call.endpoint), ['GetStyleGeneralInformation', 'GetStyleMeasurementDetail', 'GetStyleBomInformation', 'GetFabricById', 'GetFabricById', 'GetFabricById']);
  assert.ok(calls.filter(call => call.body && 'styleId' in call.body).every(call => call.body.styleId === 2628028), 'the PLM Code is never sent as a styleId');
  assert.ok(calls.every(call => /^Get/.test(call.endpoint) && call.method === 'POST'), 'read-only PLM calls only');
});

test('without a stored link the styleId comes from Style List; nothing is written back', async () => {
  const { calls, deps } = fakePlm({ styleListRows: [{ plmCode: '2172888', styleId: 2628028, styleName: 'DEMO' }] });
  let wrote = false;
  const result = await fetchPlmInputs({ plmId: '2172888' }, { ...deps, upsertLinks: () => { wrote = true; } });
  assert.equal(result.styleId, '2628028');
  assert.equal(calls[0].endpoint, 'GetStyleList');
  assert.equal(calls[0].body.includeSetChildParts, true, 'set pieces are searchable by their own PLM code');
  assert.equal(wrote, false);
  const missing = fakePlm({ styleListRows: [] });
  await assert.rejects(fetchPlmInputs({ plmId: '2172888' }, missing.deps), error => error.code === 'PLM_STYLE_NOT_FOUND' && error.statusCode === 404);
  assert.deepEqual(missing.calls.map(call => call.endpoint), ['GetStyleList'], 'no measurement request without a verified styleId');
  await assert.rejects(fetchPlmInputs({ plmId: 'abc' }, missing.deps), error => error.code === 'VALIDATION_ERROR');
});

test('a stale link is resolved again by PLM code; a client styleId of another model is refused', async () => {
  const stale = fakePlm({ links: { [TOP.plmId]: { plmId: TOP.plmId, styleId: String(BOTTOM.styleId) } }, styleListRows: [{ plmCode: TOP.plmId, styleId: TOP.styleId }] });
  const result = await fetchPlmInputs({ plmId: TOP.plmId }, stale.deps);
  assert.equal(result.styleId, String(TOP.styleId));
  const wrong = fakePlm();
  await assert.rejects(fetchPlmInputs({ plmId: TOP.plmId, styleId: BOTTOM.styleId }, wrong.deps), error => error.code === 'PLM_STYLE_MISMATCH' && error.statusCode === 409);
  assert.deepEqual(wrong.calls.map(call => call.endpoint), ['GetStyleGeneralInformation'], 'no measurement is read for a mismatching styleId');
});

test('a set code opens into its pieces without reading the set itself', async () => {
  const { calls, deps } = fakePlm({ links: { [SET.plmId]: { plmId: SET.plmId, styleId: String(SET.styleId) } } });
  const result = await fetchPlmInputs({ plmId: SET.plmId }, deps);
  assert.equal(result.kind, 'set');
  assert.equal(result.styleName, 'SYN SET');
  assert.deepEqual(result.children, [
    { plmId: TOP.plmId, styleId: String(TOP.styleId), styleName: 'SYN TOP' },
    { plmId: BOTTOM.plmId, styleId: String(BOTTOM.styleId), styleName: 'SYN BOTTOM' },
  ], 'the set itself is not listed as its own piece');
  assert.deepEqual(calls.map(call => call.endpoint), ['GetStyleGeneralInformation']);
  assert.doesNotMatch(JSON.stringify(result), /Kişi Adı/);
  const piece = await fetchPlmInputs({ plmId: TOP.plmId, styleId: TOP.styleId }, deps);
  assert.equal(piece.kind, 'piece');
  assert.equal(piece.styleId, String(TOP.styleId));
});

test('a BOM answering for another style stops the request', async () => {
  const { deps } = fakePlm({ links: { 2172888: { plmId: '2172888', styleId: '2628028' } }, bomStyleId: 1 });
  await assert.rejects(fetchPlmInputs({ plmId: '2172888' }, deps), error => error.code === 'PLM_BOM_STYLE_MISMATCH');
});

test('block pattern chart comes from the size information blockFitId, only on request', async () => {
  const { calls, deps } = fakePlm({ links: { [TOP.plmId]: { plmId: TOP.plmId, styleId: String(TOP.styleId) } } });
  const result = await fetchBlockChart({ plmId: TOP.plmId, styleId: TOP.styleId }, deps);
  assert.deepEqual(result.block, { id: '4400', name: 'SYN BLOCK' });
  assert.deepEqual(result.chart.sizes, ['9-10Y', '10-11Y']);
  assert.deepEqual(result.chart.poms.map(pom => [pom.code, pom.values]), [['W20', { '9-10Y': 30, '10-11Y': 31 }], ['L04', { '9-10Y': 55 }]]);
  assert.deepEqual(calls.map(call => call.endpoint), ['GetStyleGeneralInformation', 'GetStyleSizeInformation', 'GetPatternMeasurementDetail']);
  assert.equal(calls[2].body.patternId, 4400);
  const none = fakePlm({ sizeInfo: {} });
  const empty = await fetchBlockChart({ plmId: TOP.plmId, styleId: TOP.styleId }, none.deps);
  assert.deepEqual([empty.block, empty.chart], [null, null]);
  assert.ok(!none.calls.some(call => call.endpoint === 'GetPatternMeasurementDetail'));
});

test('the routes read PLM only through the new data layer and store nothing', () => {
  for (const key of ['MODEL_INFO', 'MEASUREMENT_DETAIL', 'STYLE_BOM_INFORMATION', 'FABRIC_BY_ID', 'SIZE_INFO', 'PATTERN_MEASUREMENT_DETAIL', 'STYLE_LIST']) {
    const def = endpoints.ENDPOINTS[key];
    assert.ok(endpoints.ALLOWED_ENDPOINTS.has(def.url), key);
    assert.match(endpoints.actionName(def.path), /^Get/, key);
  }
  const route = fs.readFileSync(path.join(__dirname, '../server/routes/fabric-consumption-routes.js'), 'utf8');
  assert.match(route, /const access = userAccess\.requireAnyArea\('koleksiyon', 'cp', 'orders'\);/);
  assert.match(route, /app\.post\('\/api\/fabric-consumption\/plm-inputs', access,/);
  assert.match(route, /app\.post\('\/api\/fabric-consumption\/block-chart', access,/);
  assert.match(route, /deps\.plm \|\| require\('\.\.\/lib\/plm'\)/);
  const lib = fs.readFileSync(path.join(__dirname, '../server/lib/fabric-consumption-plm.js'), 'utf8');
  assert.doesNotMatch(lib, /upsertLinks\s*:|atomicWriteJson|writeFile|corenectum-|postJson/);
  assert.equal(fs.existsSync(path.join(__dirname, '../server/lib/corenectum-measurement-api.js')), false, 'the separate measurement normalizer is gone');
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../server/lib/corenectum-bom-api.js'), 'utf8'), /fabricLines/);
});
