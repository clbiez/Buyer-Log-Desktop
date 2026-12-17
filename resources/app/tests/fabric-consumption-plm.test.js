'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const measurementApi = require('../server/lib/corenectum-measurement-api');
const bomApi = require('../server/lib/corenectum-bom-api');
const { fetchPlmInputs } = require('../server/lib/fabric-consumption-plm');
const { normalizePlmId } = require('../server/lib/plm-id');
const styleApi = require('../server/lib/corenectum-style-api');

/* Sentetik CoreNectum yanıtları; alan adları 2026-12-17 canlı keşif
   raporundaki şemayla aynıdır, değerler uydurmadır. */
const cell = (id, code, value, extra = {}) => ({ productSizeId: id, productSizeCode: code, pomSizeValue: value, gradeRuleSizeValue: 0, styleMeasurementSizeIsDeleted: false, ...extra });
const measurementPayload = () => ({
  data: { coreNectumResultData: {
    styleMeasurementId: 9, baseProductSizeId: 691, baseProductSizeCode: null,
    sizeColumns: ['9y-10y', '10y-11y'],
    createdBy: 'Kişi Adı', modifiedBy: 'Kişi Adı',
    poms: [
      { sequence: 20, styleMeasurementPomId: 502, pomCode: 'W170', pomName: 'CHEST', toleranceMinusMetric: 0.7, tolerancePlusMetric: 1, sizeValues: [cell(691, '9y-10y', 45.5), cell(692, '10y-11y', 47)] },
      { sequence: 10, styleMeasurementPomId: 501, pomCode: 'L04 ', pomName: 'BODY LENGTH', sizeValues: [cell(691, '9y-10y', 57), cell(692, '10y-11y', '60'), cell(700, '16y-17y', 70, { styleMeasurementSizeIsDeleted: true })] },
      { sequence: 30, styleMeasurementPomId: 503, pomCode: 'E01', sizeValues: [cell(691, '9y-10y', null)] },
      { sequence: 40, styleMeasurementPomId: 504, pomCode: 'E01', sizeValues: [cell(691, '9y-10y', 3)] },
    ],
  } },
});
const bomPayload = styleId => ({
  data: { coreNectumResultData: { styleBom: { styleId, styleBomComponents: [
    { componentType: 'Material', mainCategoryName: 'Knit', categoryGroupName: 'Circular', categoryName: '2*2 Rib', componentName: '30/1 380 gsm', weight: 380, isMain: false, labelPlacementName: '2.Fabric', description: 'KOL UCU + ETEK UCU', compositionTypeNames: ['95,00% Cotton', '5,00% Elastane'], quantity: 1 },
    { componentType: 'Material', mainCategoryName: 'Knit', categoryName: 'Three Thread', componentName: 'Three Thread 260 gsm', weight: 260, isMain: true, labelPlacementName: 'Main Fabric', description: 'ANA BEDEN + KAPÜŞON', quantity: 1 },
    { componentType: 'Material', mainCategoryName: 'Knit', categoryName: 'Jersey', componentName: 'Süprem 150', weight: 150, isMain: false, description: 'CEP TORBASI' },
    { componentType: 'Material', mainCategoryName: 'Knit', categoryName: 'Jersey', componentName: 'Süprem 150', weight: 0, isMain: false, description: 'ENSE BİYESİ' },
    { componentType: 'Material', mainCategoryName: 'Embellishment', categoryName: 'Print', description: 'FRONT' },
    { componentType: 'Trim', mainCategoryName: 'Knit', categoryName: 'Label' },
  ] } } },
});

test('measurement detail becomes the engine chart: trimmed codes, sequence order, base size by id, deleted sizes out', () => {
  assert.deepEqual(measurementApi.measurementRequestBody('2628028'), { styleId: 2628028, includePassiveSizes: false });
  assert.throws(() => measurementApi.measurementRequestBody('PLM-1'), /Style ID/);
  const result = measurementApi.normalizeMeasurement(measurementPayload());
  assert.equal(result.ok, true);
  const { chart } = result;
  assert.equal(chart.baseSize, '9y-10y');
  assert.deepEqual(chart.sizes, ['9y-10y', '10y-11y']);
  assert.deepEqual(chart.poms.map(pom => pom.code), ['L04', 'W170', 'E01', 'E01']);
  assert.deepEqual(chart.poms.map(pom => pom.key), ['501', '502', '503', '504']);
  assert.deepEqual(chart.poms[0].values, { '9y-10y': 57, '10y-11y': 60 });
  assert.deepEqual(chart.poms[1].tolerance, { minus: 0.7, plus: 1 });
  assert.equal(chart.poms[2].values['9y-10y'], null, 'an empty PLM cell stays unknown, not zero');
  assert.doesNotMatch(JSON.stringify(chart), /Kişi Adı/, 'person fields are never read');
  assert.deepEqual(measurementApi.normalizeMeasurement({ data: { coreNectumResultData: { poms: [] } } }), { ok: false, error: 'noMeasurement' });
  assert.deepEqual(measurementApi.normalizeMeasurement(null), { ok: false, error: 'noMeasurement' });
});

test('BOM fabric lines carry gsm, usage and a suggested role without changing the stored BOM analysis', () => {
  const lines = bomApi.fabricLines(bomPayload(77));
  assert.deepEqual(lines.map(line => [line.role, line.categoryName, line.gsm, line.usage]), [
    ['main', 'Three Thread', 260, 'ANA BEDEN + KAPÜŞON'],
    ['rib', '2*2 Rib', 380, 'KOL UCU + ETEK UCU'],
    ['bag', 'Jersey', 150, 'CEP TORBASI'],
    ['other', 'Jersey', null, 'ENSE BİYESİ'],
  ]);
  assert.equal(lines[1].composition, '95,00% Cotton, 5,00% Elastane');
  assert.equal(lines[0].construction, 'knit');
  const stored = bomApi.analyzeBom(bomPayload(77)).fullComponents;
  assert.ok(stored.length > 0);
  assert.ok(stored.every(item => !('weight' in item) && !('role' in item) && !('gsm' in item)), 'the BOM store fingerprint input is unchanged');
});

function fakePlm({ links = {}, styleListRows = [], bomStyleId } = {}) {
  const calls = [];
  const postJson = async (url, body) => {
    calls.push({ endpoint: url.split('/').pop(), body });
    if (url === styleApi.GET_STYLE_LIST_URL) return { data: { coreNectumResultData: { styleListResult: styleListRows } } };
    if (url === measurementApi.GET_STYLE_MEASUREMENT_DETAIL_URL) return measurementPayload();
    if (url === bomApi.GET_STYLE_BOM_INFORMATION_URL) return bomPayload(bomStyleId ?? body.styleId);
    throw new Error(`unexpected ${url}`);
  };
  return { calls, deps: { normalizePlmId, loadLinks: () => ({ links }), postJson, now: () => Date.UTC(2026, 11, 17) } };
}

test('PLM inputs use the linked styleId and never send the PLM Code as a styleId', async () => {
  const { calls, deps } = fakePlm({ links: { 2172888: { plmId: '2172888', styleId: '2628028' } } });
  const result = await fetchPlmInputs('2172888', deps);
  assert.equal(result.plmId, '2172888');
  assert.equal(result.styleId, '2628028');
  assert.equal(result.chart.poms.length, 4);
  assert.equal(result.fabrics[0].role, 'main');
  assert.equal(result.fetchedAt, '2026-12-17T00:00:00.000Z');
  assert.deepEqual(calls.map(call => call.endpoint).sort(), ['GetStyleBomInformation', 'GetStyleMeasurementDetail']);
  assert.ok(calls.every(call => call.body.styleId === 2628028));
  assert.ok(calls.every(call => /^Get/.test(call.endpoint)), 'read-only PLM calls only');
});

test('without a stored link the styleId comes from GetStyleList and nothing is written back', async () => {
  const { calls, deps } = fakePlm({ styleListRows: [{ plmCode: '2172888', styleId: 2628028, styleName: 'DEMO' }] });
  let wrote = false;
  const result = await fetchPlmInputs('2172888', { ...deps, upsertLinks: () => { wrote = true; } });
  assert.equal(result.styleId, '2628028');
  assert.equal(calls[0].endpoint, 'GetStyleList');
  assert.equal(wrote, false);
  const missing = fakePlm({ styleListRows: [] });
  await assert.rejects(fetchPlmInputs('2172888', missing.deps), error => error.code === 'PLM_NOT_FOUND' && error.statusCode === 404);
  assert.deepEqual(missing.calls.map(call => call.endpoint), ['GetStyleList'], 'no measurement request without a verified styleId');
  await assert.rejects(fetchPlmInputs('abc', missing.deps), error => error.code === 'VALIDATION_ERROR');
});

test('a BOM answering for another style stops the request', async () => {
  const { deps } = fakePlm({ links: { 2172888: { plmId: '2172888', styleId: '2628028' } }, bomStyleId: 1 });
  await assert.rejects(fetchPlmInputs('2172888', deps), error => error.code === 'PLM_BOM_STYLE_MISMATCH');
});

test('the measurement endpoint is an allow-listed read and the route stores nothing', () => {
  assert.match(measurementApi.GET_STYLE_MEASUREMENT_DETAIL_URL, /\/corenectum\/service\/api\/StyleMainInformation\/GetStyleMeasurementDetail$/);
  // Rota, server.js'in verdiği yeni PLM istemcisini kullanır; izin listesi onun
  // salt-okuma kayıt defterindedir (yazma fiili olan uç orada eklenemez).
  const plmEndpoints = require('../server/lib/plm/plm-endpoints');
  const def = plmEndpoints.endpoint(measurementApi.GET_STYLE_MEASUREMENT_DETAIL_URL);
  assert.ok(def && plmEndpoints.ALLOWED_ENDPOINTS.has(def.url), 'measurement detail must be allow-listed');
  assert.match(plmEndpoints.actionName(def.path), /^Get/);
  assert.ok(plmEndpoints.endpoint(bomApi.GET_STYLE_BOM_INFORMATION_URL), 'BOM information must be allow-listed');
  const server = fs.readFileSync(path.join(__dirname, '../server/server.js'), 'utf8');
  assert.match(server, /const coreNectumApiClient = require\('\.\/lib\/plm\/plm-client'\)/);
  const route = fs.readFileSync(path.join(__dirname, '../server/routes/fabric-consumption-routes.js'), 'utf8');
  assert.match(route, /app\.post\('\/api\/fabric-consumption\/plm-inputs', userAccess\.requireAnyArea\('koleksiyon', 'cp', 'orders'\)/);
  const lib = fs.readFileSync(path.join(__dirname, '../server/lib/fabric-consumption-plm.js'), 'utf8');
  assert.doesNotMatch(lib, /upsertLinks\s*:|atomicWriteJson|writeFile/);
});
