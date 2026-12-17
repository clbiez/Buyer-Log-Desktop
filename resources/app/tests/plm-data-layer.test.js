'use strict';

/* Yeni PLM veri katmanı (server/lib/plm) ve üzerine kurulan 4 özellik.
   Tüm fixture'lar sentetiktir: kodlar/adlar uydurmadır, gerçek PLM yanıtı,
   model/kumaş/tedarikçi kodu veya kişi adı içermez. Ağ çağrısı yoktur. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const endpoints = require('../server/lib/plm/plm-endpoints');
const normalize = require('../server/lib/plm/plm-normalize');
const plmClient = require('../server/lib/plm/plm-client');
const fetchers = require('../server/lib/plm/plm-fetchers');
const license = require('../server/lib/plm/plm-license');
const styleCard = require('../server/lib/plm/plm-style-card');
const plmIndex = require('../server/lib/plm');
const engine = require('../public/plm-card-engine');

/* ---------------- Ortak sahte altyapı ---------------- */
function fixtureSettings() {
  const rejected = [];
  return {
    rejected,
    normalizeToken: value => String(value || '').trim(),
    getToken: () => 'fixture-token',
    currentTokenGeneration: () => 7,
    markTokenRejected: generation => rejected.push(generation),
    publicSettings: () => ({ mode: 'fixture', source: 'fixture' }),
  };
}
function envelope(core, extra = {}) {
  return { data: { coreNectumResultData: core, success: true, message: '', statusType: 1, ...extra } };
}
function response(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300, status,
    text: async () => JSON.stringify(payload),
    arrayBuffer: async () => Buffer.from('%PDF-fixture').buffer,
    headers: { get: () => 'application/pdf' },
  };
}
/* handler({ url, method, body, query }) → { payload, status } | payload */
function fakeTransport(handler) {
  const calls = [];
  let active = 0, peak = 0;
  const fetch = async (url, init) => {
    const parsed = new URL(url);
    const call = { url: parsed.origin + parsed.pathname, method: init.method, body: init.body ? JSON.parse(init.body) : null, query: Object.fromEntries(parsed.searchParams), headers: init.headers };
    calls.push(call);
    active += 1; peak = Math.max(peak, active);
    try {
      await new Promise(resolve => setTimeout(resolve, 2));
      const out = await handler(call);
      if (out && out.__status) return response(out.payload, out.__status);
      return response(out);
    } finally { active -= 1; }
  };
  return { fetch, calls, get peak() { return peak; } };
}
function makeClient(handler, extra = {}) {
  const settings = fixtureSettings();
  const transport = fakeTransport(handler);
  const client = plmClient.createPlmClient({ settings, fetch: transport.fetch, sleep: async () => {}, ...extra });
  return { client, settings, transport };
}
const pathOf = key => endpoints.ENDPOINTS[key].url;

/* ---------------- Uç nokta kaydı ---------------- */
test('kayıt yalnız okuma: her uç Get… ile başlar; yazma adlı iki eski okuma dışında istisna yok', () => {
  assert.deepEqual([...endpoints.LEGACY_WRITE_NAMED_READS].sort(), ['CreateTechnicalSheetReport', 'SetStyleChildStyleColorAssociation']);
  for (const def of Object.values(endpoints.ENDPOINTS)) {
    const action = endpoints.actionName(def.path);
    if (endpoints.LEGACY_WRITE_NAMED_READS.includes(action)) continue;
    assert.match(action, /^get/i, def.path);
    assert.doesNotMatch(action, endpoints.WRITE_VERB, def.path);
  }
  for (const verb of ['Create', 'Update', 'Delete', 'Save', 'Set', 'Assign', 'Publish', 'Bulk', 'Run']) {
    assert.throws(() => endpoints.assertReadOnlyRegistry({ BAD: { method: 'POST', path: `StyleMainInformation/${verb}StyleThing` } }), /okuma ucu değil/, verb);
  }
  assert.throws(() => endpoints.assertReadOnlyRegistry({ BAD: { method: 'DELETE', path: 'StyleMainInformation/GetStyleThing' } }), /desteklenmeyen metot/);
});

test('görevdeki tüm okuma uçları kayıtlı; sorumlu bilgisi ucu bilinçli olarak yok', () => {
  const paths = new Set(Object.values(endpoints.ENDPOINTS).map(def => def.path));
  for (const expected of [
    'StyleList/GetStyleList', 'StyleMainInformation/GetStyleGeneralInformation', 'ModelMainInformation/GetStyleGeneralInformation',
    'StyleMainInformation/GetStyleOtherInformation', 'StyleMainInformation/GetStyleSizeInformation', 'StyleMainInformation/GetStyleFMHInformation',
    'StyleMainInformation/GetStyleDateInformation', 'StyleMainInformation/GetStyleOptions', 'genericlookup/get',
    'LicenseCharacter/GetLicenseCharacterListByLicenseBrand', 'StyleMainInformation/GetStyleBomInformation', 'ModelMainInformation/GetStyleBom',
    'FabricOperation/GetFabricById', 'FabricOperation/GetFabricWhereUsedList', 'TrimOperation/GetTrimById', 'EmbellishmentOperation/GetEmbellishmentById',
    'StyleMainInformation/GetStyleMeasurementInformation', 'StyleMainInformation/GetStyleMeasurementDetail', 'StyleMainInformation/GetStyleSizeList',
    'PatternOperation/GetPatternById', 'PatternOperation/GetPatternMeasurementInformation', 'PatternOperation/GetPatternMeasurementDetail',
    'PatternOperation/GetPatternWhereUsedList',
    // Yeni katmana taşınan eski özellikler
    'StyleMainInformation/GetStyleImages', 'ReportOperations/CreateTechnicalSheetReport', 'StyleMainInformation/SetStyleChildStyleColorAssociation', 'Request/GetRequestList',
  ]) assert.ok(paths.has(expected), expected);
  assert.ok(![...paths].some(p => /Responsible/i.test(p)), 'GetStyleResponsibleInformation eklenmez');
  assert.equal(endpoints.ENDPOINTS.GENERIC_LOOKUP.method, 'GET');
  assert.equal(endpoints.ENDPOINTS.SET_CHILD_COLOR_ASSOCIATION.method, 'GET');
});

test('eski istemci yalnız BOM kontrolünün uçlarını tutar ve hepsi yeni kayıtta var', () => {
  const legacy = require('../server/lib/corenectum-api-client');
  assert.equal(legacy.ALLOWED_ENDPOINTS.size, 3);
  for (const url of legacy.ALLOWED_ENDPOINTS) assert.ok(endpoints.ALLOWED_ENDPOINTS.has(url), url);
  assert.equal(legacy.postBuffer, undefined);
  assert.equal(legacy.testConnection, undefined);
});

test('eski istemciyi yalnız eski BOM kontrolü kullanır (plm-kontrol silecek)', () => {
  const users = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
      if (!entry.name.endsWith('.js')) continue;
      if (/require\(['"][./]*(?:lib\/)?corenectum-api-client['"]\)/.test(fs.readFileSync(full, 'utf8'))) users.push(path.relative(ROOT, full).split(path.sep).join('/'));
    }
  };
  walk(path.join(ROOT, 'server'));
  assert.deepEqual(users, ['server/lib/plm-bom-sync.js']);
  assert.match(read('server/lib/corenectum-api-client.js'), /plm-kontrol/);
});

/* ---------------- Normalize ---------------- */
test('normalize: metin kırpılır, kimlik pozitif tamsayı, is… üç durumlu (null ≠ false)', () => {
  assert.equal(normalize.text('  Fixture Season \u0000 '), 'Fixture Season');
  assert.equal(normalize.text({ a: 1 }), '');
  assert.equal(normalize.id('0'), null);
  assert.equal(normalize.id('12.0'), 12);
  assert.equal(normalize.id(-3), null);
  assert.equal(normalize.bool3(null), null);
  assert.equal(normalize.bool3(''), null);
  assert.equal(normalize.bool3(false), false);
  assert.equal(normalize.bool3('true'), true);
  assert.equal(normalize.bool3(0), false);
  assert.equal(normalize.positiveNum(0), null);
  assert.equal(normalize.dmyToIso('5.3.2026'), '2026-03-05');
  assert.equal(normalize.dmyToIso('31.2.2026'), null);
  assert.equal(normalize.hex('a1b2c3'), '#A1B2C3');
  assert.equal(normalize.hex('#zzz'), '');
});

test('normalize: kişi alanları düşer; statü ve tarih alanları kalır', () => {
  for (const key of ['createdBy', 'modifiedByName', 'designer', 'designerName', 'responsibleUserName', 'ownerName', 'buyer', 'buyerName', 'technologistName', 'approverUserName', 'createdUserId', 'email'])
    assert.ok(normalize.isPersonKey(key), key);
  for (const key of ['createdDate', 'materialTechnologistControlName', 'buyerGroupName', 'styleName', 'seasonName'])
    assert.ok(!normalize.isPersonKey(key), key);
  const safe = normalize.safeFields({ code: ' X1 ', isActive: null, isMain: 'false', trimId: '9', createdBy: 'Fixture Person', nested: { designerName: 'Fixture Person', name: 'Inner' }, list: [{ ownerName: 'P', value: 1 }] });
  assert.deepEqual(safe, { code: 'X1', isActive: null, isMain: false, trimId: 9, nested: { name: 'Inner' }, list: [{ value: 1 }] });
});

/* ---------------- İstemci ---------------- */
test('sıralı şerit: zarf açılır, normalize edilmiş sonuç önbelleğe girer; fresh atlar; styleId geçersiz kılar', async () => {
  let version = 1;
  const { client, transport } = makeClient(() => envelope({ value: version, createdBy: 'Fixture Person' }));
  const normalizeFn = core => ({ value: core.value }); // ham kişi alanı önbelleğe girmez
  const opts = { body: { styleId: 11 }, entity: { type: 'style', id: 11 }, normalize: normalizeFn };
  assert.deepEqual(await client.call('u1', 'GENERAL_INFO', opts), { value: 1 });
  version = 2;
  const cached = await client.call('u1', 'GENERAL_INFO', opts);
  assert.deepEqual(cached, { value: 1 });
  cached.value = 99; // dönen nesne önbelleği bozmaz
  assert.deepEqual(await client.call('u1', 'GENERAL_INFO', opts), { value: 1 });
  assert.equal(transport.calls.length, 1);
  assert.deepEqual(await client.call('u1', 'GENERAL_INFO', { ...opts, fresh: true }), { value: 2 });
  assert.equal(transport.calls.length, 2);
  version = 3;
  assert.deepEqual(await client.call('u2', 'GENERAL_INFO', opts), { value: 3 }, 'kullanıcılar önbellek paylaşmaz');
  assert.equal(client.invalidate('u1', { styleId: 11 }), 1);
  assert.deepEqual(await client.call('u1', 'GENERAL_INFO', opts), { value: 3 });
  assert.equal(transport.calls[0].headers.Authorization, 'Bearer fixture-token');
  assert.equal(transport.calls[0].body.styleId, 11);
});

test('sıralı şerit aynı anda tek istek gönderir; aynı çağrılar tek isteği paylaşır', async () => {
  const { client, transport } = makeClient(call => envelope({ id: call.body.styleId }));
  const run = id => client.call('u1', 'OTHER_INFO', { body: { styleId: id }, entity: { type: 'style', id }, normalize: core => core });
  const results = await Promise.all([run(1), run(2), run(3), run(1)]);
  assert.deepEqual(results.map(item => item.id), [1, 2, 3, 1]);
  assert.equal(transport.peak, 1, 'PLM\'yi boğmaz');
  assert.equal(transport.calls.length, 3);
});

test('success:false PLM_API_UNSUCCESSFUL olur; normalize zorunlu; izinsiz uç ve yanlış metot reddedilir', async () => {
  const { client, transport } = makeClient(() => envelope(null, { success: false, message: 'fixture failure' }));
  await assert.rejects(client.call('u1', 'GENERAL_INFO', { body: { styleId: 1 }, normalize: core => core }), { code: 'PLM_API_UNSUCCESSFUL' });
  await assert.rejects(client.call('u1', 'GENERAL_INFO', { body: { styleId: 1 } }), { code: 'PLM_NORMALIZE_REQUIRED' });
  const forbidden = endpoints.BASE_URL + 'StyleMainInformation/SaveStyleGeneralInformation';
  await assert.rejects(client.call('u1', forbidden, { normalize: core => core }), { code: 'CORENECTUM_API_ENDPOINT_NOT_ALLOWED' });
  await assert.rejects(client.postJson('u1', forbidden, {}), { code: 'CORENECTUM_API_ENDPOINT_NOT_ALLOWED' });
  assert.throws(() => client.getJson('u1', pathOf('GENERAL_INFO'), {}), { code: 'CORENECTUM_API_METHOD_NOT_ALLOWED' });
  assert.equal(transport.calls.length, 1);
});

test('401 token kuşağını reddedilmiş işaretler; hata token değeri taşımaz', async () => {
  const { client, settings } = makeClient(() => ({ __status: 401, payload: {} }));
  const error = await client.call('u1', 'GENERAL_INFO', { body: { styleId: 1 }, normalize: core => core }).catch(err => err);
  assert.equal(error.code, 'CORENECTUM_API_TOKEN_INVALID');
  assert.deepEqual(error.details, { remoteStatus: 401, tokenGeneration: 7 });
  assert.deepEqual(settings.rejected, [7]);
  assert.doesNotMatch(JSON.stringify({ message: error.message, details: error.details }), /fixture-token/);
});

test('toplu şerit eşzamanlılığı sınırlıdır; rapor (ikili) paylaşılmaz ve önbelleğe girmez', async () => {
  const { client, transport } = makeClient(() => envelope({ styleListResult: [] }));
  await Promise.all(Array.from({ length: 20 }, (_, i) => client.postJson('u1', pathOf('STYLE_LIST'), { page: i })));
  assert.ok(transport.peak <= plmClient.BULK_MAX_CONCURRENT, `peak ${transport.peak}`);
  assert.equal(transport.calls.length, 20);
  const before = transport.calls.length;
  const sheets = await Promise.all([1, 2].map(() => client.postBuffer('u1', client.TECHNICAL_SHEET_URL, { styleId: 1, languageId: 2 })));
  assert.equal(transport.calls.length - before, 2);
  assert.ok(sheets.every(sheet => Buffer.isBuffer(sheet.buffer) && sheet.contentType === 'application/pdf'));
});

/* ---------------- Fetcher'lar ---------------- */
function apiWith(handler) {
  const made = makeClient(handler);
  return { ...made, api: fetchers.createPlmApi({ client: made.client }).forUser('u1') };
}
const listRow = (plmCode, styleId, extra = {}) => ({ plmCode, styleId, styleName: `FIXTURE STYLE ${styleId}`, specialCode: `ERP-${styleId}`, seasonName: 'Fixture Season', createdBy: 'Fixture Person', ...extra });

test('findStyleByPlmCode: searchText = kod, birebir plmCode eşleşmesi; yok/çok için açık hata', async () => {
  const { api, transport } = apiWith(call => {
    const code = call.body.searchCriteria.searchText;
    if (code === '100001') return envelope({ styleListResult: [listRow(100001, 501), listRow(1000012, 502)] });
    if (code === '100002') return envelope({ styleListResult: [listRow(1000021, 503)] });
    return envelope({ styleListResult: [listRow(100003, 504), listRow(100003, 505)] });
  });
  const row = await api.findStyleByPlmCode('100001');
  assert.equal(row.styleId, 501);
  assert.equal(row.plmCode, '100001');
  assert.equal(row.createdBy, undefined);
  const body = transport.calls[0].body;
  assert.equal(body.searchCriteria.searchText, '100001');
  assert.equal(body.includeSetChildParts, true);
  assert.equal(body.pageSize, fetchers.STYLE_LIST_PAGE_SIZE);
  await assert.rejects(api.findStyleByPlmCode('100002'), { code: 'PLM_STYLE_NOT_FOUND' });
  await assert.rejects(api.findStyleByPlmCode('100003'), { code: 'PLM_STYLE_AMBIGUOUS' });
  await assert.rejects(api.findStyleByPlmCode(''), { code: 'PLM_CODE_REQUIRED' });
});

test('styleList gövdesi: filtre kolonu/operatörü doğrulanır, sayfa boyutu sınırlıdır', () => {
  const body = fetchers.styleListBody({ filters: [{ column: 'plmCode', operator: 10, value: ['1', '2'] }], pageSize: 5000 });
  assert.deepEqual(body.filterCriterias, [{ filterColumnName: 'plmCode', filterOperator: 10, filterValue: '1,2' }]);
  assert.equal(body.pageSize, 200);
  assert.equal(body.favoriteGroupId, null);
  assert.throws(() => fetchers.styleListBody({ filters: [{ column: 'plm code;', operator: 0, value: '1' }] }), { code: 'PLM_FILTER_INVALID' });
  assert.throws(() => fetchers.styleListBody({ filters: [{ column: 'plmCode', operator: 7, value: '1' }] }), { code: 'PLM_FILTER_INVALID' });
});

test('lookup: typeId 43 hiç istenmez; diğerleri GET sorgusuyla', async () => {
  const { api, transport } = apiWith(() => envelope({ result: [{ id: 1, name: ' Fixture A ', code: 'A' }, { id: 0, name: 'skip' }] }));
  await assert.rejects(api.lookup(43), { code: 'PLM_LOOKUP_TOO_LARGE' });
  assert.equal(transport.calls.length, 0);
  assert.deepEqual(await api.lookup(fetchers.LOOKUP_TYPES.LICENSE_BRAND), [{ id: 1, name: 'Fixture A', code: 'A' }]);
  assert.equal(transport.calls[0].method, 'GET');
  assert.deepEqual(transport.calls[0].query, { typeId: '66', pageMasterName: fetchers.LOOKUP_PAGE_MASTER });
});

test('genel (A) ve model (B): beyaz liste, kişi alanı yok, set alt modelleri normalize', async () => {
  const { api } = apiWith(call => {
    if (call.url === pathOf('GENERAL_INFO')) return envelope({ styleId: 501, plmCode: 100001, styleName: ' FIXTURE STYLE ', seasonName: ' Fixture Season ', isLicenseCompatible: null, isPack: false, createdBy: 'Fixture Person', designerName: 'Fixture Person', suggestedLicenseBrandId: 5 });
    return envelope({ style: { styleId: 501, plmCode: 100001, isSet: true, createdBy: 'Fixture Person', designer: 'Fixture Person', childs: [{ styleId: 601, plmCode: 200001, styleName: 'CHILD A', modifiedBy: 'Fixture Person' }, { styleId: 0 }] } });
  });
  const general = await api.generalInfo(501);
  assert.equal(general.plmCode, '100001');
  assert.equal(general.styleName, 'FIXTURE STYLE');
  assert.equal(general.isLicenseCompatible, null);
  assert.equal(general.isPack, false);
  const model = await api.modelInfo(501);
  assert.equal(model.isSet, true);
  assert.deepEqual(model.childs.map(child => [child.styleId, child.plmCode]), [[601, '200001']]);
  for (const item of [general, model]) assert.doesNotMatch(JSON.stringify(item), /Fixture Person|createdBy|designer|modifiedBy/);
});

test('beden (D) patternId taşır; ölçü detayı temel bedeni sütundan ya da değerlerden çözer', async () => {
  const detail = { baseProductSizeId: 22, sizeColumns: [{ productSizeId: 21, productSizeCode: 'S' }, { productSizeId: 22, productSizeCode: 'M' }], poms: [{ styleMeasurementPomId: 9, pomCode: 'P1', sizeValues: [{ productSizeId: 22, productSizeCode: 'M', pomSizeValue: '10,5' }] }] };
  const { api, transport } = apiWith(call => {
    if (call.url === pathOf('SIZE_INFO')) return envelope({ blockFitId: 77, blockFitName: 'Fixture Block', fitThreeDimensionValueName: 'Fixture Fit' });
    if (call.body.styleId === 2) return envelope({ ...detail, sizeColumns: [] });
    return envelope(detail);
  });
  const size = await api.sizeInfo(1);
  assert.equal(size.patternId, 77);
  const first = await api.measurementDetail(1, { includePassiveSizes: true });
  assert.equal(first.baseProductSizeCode, 'M');
  assert.equal(first.poms[0].key, 9);
  assert.equal(first.poms[0].sizeValues[0].pomSizeValue, 10.5);
  assert.equal(transport.calls.at(-1).body.includePassiveSizes, true);
  assert.equal((await api.measurementDetail(2)).baseProductSizeCode, 'M', 'sütun yoksa değerlerden');
});

test('kumaş eni/gramajı 0 → null; BOM bileşeni kütüphane referansı taşır; teknik föy dil eşlemesi', async () => {
  const { api, transport } = apiWith(call => {
    if (call.url === pathOf('FABRIC_BY_ID')) return envelope({ materialId: 31, code: 'FAB-FIXTURE', width: 0, weight: '180' });
    if (call.url === pathOf('STYLE_BOM_INFORMATION')) return envelope({ styleBom: { styleId: 1, styleBomComponents: [{ componentType: 'Material', componentId: 31 }, { componentType: 'Embellishment', componentId: 41 }, { componentType: 'Other', componentId: 51 }] } });
    return envelope({});
  });
  const fabric = await api.fabricById(31);
  assert.equal(fabric.width, null);
  assert.equal(fabric.weight, 180);
  const bom = await api.styleBomInformation(1);
  assert.deepEqual(bom.components.map(item => item.library), [{ kind: 'material', materialId: 31 }, { kind: 'embellishment', trimId: 41 }, null]);
  await api.technicalSheet(1, 'tr');
  await api.technicalSheet(1, 'en');
  assert.deepEqual(transport.calls.slice(-2).map(call => call.body.languageId), [1, 2]);
  await assert.rejects(api.generalInfo('abc'), { code: 'PLM_STYLE_ID_REQUIRED' });
});

test('taşınan istek listesi fetcher\'ı kişi adı döndürmez; önbelleğe de kişi adı girmez', async () => {
  const { api } = apiWith(() => envelope({ requestListResult: [{ requestCode: 7001, requestId: 7001, styleId: 501, itemCode: 100001, requestSubTypeName: 'Fixture Sub', supplierName: 'Fixture Supplier', responsibleUserName: 'Fixture Person', approverUserName: 'Fixture Person' }] }));
  const requests = await api.requestList(501);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].requestCode, '7001', 'numune talebi ekranının eski biçimi: kimlik metin');
  assert.doesNotMatch(JSON.stringify(requests), /Fixture Person|UserName/);
});

/* ---------------- Lisans ---------------- */
test('lisans: 199 / "999" / " No License" lisanssız; karakter boşsa soru; öneri alanı asıl değer değil', () => {
  assert.equal(license.resolveLicense({ licenseBrandId: 199, licenseBrandName: ' No License' }).status, 'unlicensed');
  assert.equal(license.resolveLicense({ licenseBrandId: 12, licenseBrandCode: '999', licenseBrandName: 'Whatever' }).status, 'unlicensed');
  assert.equal(license.resolveLicense({ licenseBrandName: ' No License ' }).token, '');
  assert.deepEqual(license.resolveLicense({ licenseBrandId: 12, licenseBrandName: 'Brand X' }), { status: 'needs-character', brand: { id: 12, name: 'Brand X' }, character: null, token: null });
  assert.equal(license.resolveLicense({ suggestedLicenseBrandId: 12, suggestedLicenseBrandName: 'Brand X' }).status, 'missing');
  assert.equal(license.resolveLicense(null).status, 'unavailable');
  const resolved = license.resolveLicense({ licenseBrandId: 12, licenseBrandName: 'Brand X', licenseCharacterId: 5, licenseCharacterName: 'Brand X- Hero One' });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.token, 'Hero One');
  assert.equal(license.characterDisplayName('Other- Hero Two', ''), 'Hero Two');
  assert.equal(license.characterDisplayName('Web-Hero', 'Brand X'), 'Web-Hero', 'tireli ad bölünmez');
  assert.deepEqual(license.characterOptions([{ id: 2, name: 'Brand X- Zeta' }, { id: 1, name: 'Brand X- Alpha' }, { id: 0, name: 'skip' }], 'Brand X').map(item => item.displayName), ['Alpha', 'Zeta']);
});

/* ---------------- Model kartı ---------------- */
function fakeApi(overrides = {}) {
  const calls = [];
  const base = {
    findStyleByPlmCode: async code => ({ styleId: 501, plmCode: code, styleName: 'FIXTURE STYLE', specialCode: 'ERP-1' }),
    generalInfo: async () => ({ plmCode: '100001', styleName: 'FIXTURE STYLE', lcwCode: 'ERP-1', seasonName: 'Fixture Season', licenseBrandId: 199, licenseBrandName: ' No License' }),
    modelInfo: async () => ({ isSet: true, childs: [{ styleId: 501, plmCode: '100001' }, { styleId: 601, plmCode: '200001', styleName: 'CHILD A' }] }),
    otherInfo: async () => ({ stageName: 'Fixture Stage' }),
    sizeInfo: async () => ({ fitThreeDimensionValueName: 'Fixture Fit' }),
    fmhInfo: async () => ({}),
    dateInfo: async () => ({}),
    styleOptions: async () => [],
  };
  const api = {};
  for (const [name, fn] of Object.entries({ ...base, ...overrides })) api[name] = async (...args) => { calls.push(name); return fn(...args); };
  return { api, calls };
}

test('model kartı: bölümler sırayla okunur, bölüm hatası kartı düşürmez, alt modeller kendisi hariç', async () => {
  const { api, calls } = fakeApi({ otherInfo: async () => { throw Object.assign(new Error('fixture'), { code: 'CORENECTUM_API_HTTP_ERROR' }); } });
  const card = await styleCard.loadStyleCard(api, { plmCode: '100001' });
  assert.deepEqual(calls, ['findStyleByPlmCode', ...styleCard.SECTIONS.map(([, method]) => method)]);
  assert.equal(card.other, null);
  assert.equal(card.errors.other.code, 'CORENECTUM_API_HTTP_ERROR');
  assert.equal(card.license.status, 'unlicensed');
  assert.deepEqual(card.children.map(child => child.plmCode), ['200001']);
  assert.deepEqual(styleCard.styleLinkFromCard(card), { plmId: '100001', styleId: '501', styleName: 'FIXTURE STYLE', specialCode: 'ERP-1', season: 'Fixture Season' });
});

test('model kartı: oturum hatası işi durdurur; hiçbir bölüm okunamazsa ilk hata atılır', async () => {
  const auth = fakeApi({ modelInfo: async () => { throw Object.assign(new Error('expired'), { code: 'CORENECTUM_API_TOKEN_INVALID' }); } });
  await assert.rejects(styleCard.loadStyleCard(auth.api, { styleId: 501 }), { code: 'CORENECTUM_API_TOKEN_INVALID' });
  assert.ok(!auth.calls.includes('otherInfo'));
  const failing = {};
  for (const [, method] of styleCard.SECTIONS) failing[method] = async () => { throw Object.assign(new Error(method), { code: 'X_' + method }); };
  await assert.rejects(styleCard.loadStyleCard(fakeApi(failing).api, { styleId: 501 }), { code: 'X_generalInfo' });
});

/* ---------------- Kart motoru (istemci, saf) ---------------- */
test('kart senkronu: boşsa doldur, farklıysa uyar (ezme), sütunsuz alan salt okunur, çeviri yoksa tahmin yok', () => {
  const card = {
    general: { seasonName: 'W26 Fixture', lineName: 'Line Raw', merchSubGroupName: 'M12 - Fixture Sub', productMainDefinitionName: 'Unknown Def', lcwCode: 'ERP-2', brandName: 'Fixture Brand', workflowStatusName: 'Fixture Status' },
    size: { fitThreeDimensionValueName: 'Slim', blockFitName: 'Fixture Block' },
    other: { stageName: '' },
  };
  const bl = { season: 'W26', line: '', mag: 'M99', productMainDefinition: '', fit: 'slim', specialCode: '' };
  const translate = (kind, raw) => (kind === 'line' && raw === 'Line Raw' ? 'LINE-ASAS' : '');
  const rows = Object.fromEntries(engine.compareCard(card, key => bl[key], { translate }).map(row => [row.id, row]));
  assert.equal(rows.season.status, 'same');
  assert.equal(rows.line.status, 'fill');
  assert.equal(rows.line.plmValue, 'LINE-ASAS');
  assert.equal(rows.merchSubGroup.status, 'differs');
  assert.deepEqual([rows.merchSubGroup.blValue, rows.merchSubGroup.plmValue], ['M99', 'M12']);
  assert.equal(rows.productMainDefinition.status, 'untranslated');
  assert.equal(rows.fit.status, 'same', 'büyük/küçük harf farkı fark sayılmaz');
  assert.equal(rows.erpCode.status, 'fill');
  assert.equal(rows.productMainGroup.status, 'plm-only');
  assert.equal(rows.stage.status, 'plm-only');
  assert.deepEqual(engine.fillOperations(Object.values(rows)).map(op => [op.key, op.value]), [['line', 'LINE-ASAS'], ['specialCode', 'ERP-2']]);
  const ids = engine.PLM_CARD_FIELDS.map(field => field.id);
  assert.deepEqual(ids, ['season', 'line', 'productMainGroup', 'merchGroup', 'merchSubGroup', 'productMainDefinition', 'fit', 'blockFit', 'erpCode', 'workflowStatus', 'stage']);
});

test('renk örnekleri: hex varsa renkli, yoksa nötr çip + kod; colorFamily ile gruplama ve filtre', () => {
  const options = [
    { styleOptionId: 1, colorFamily: 'Blue', colorDetail: { colorCode: 'C2', name: 'Fixture Blue', hexCode: '#1a2b3c' } },
    { styleOptionId: 2, colorFamily: 'Blue', colorDetail: { colorCode: 'C1', name: 'Fixture Navy', hexCode: '' } },
    { styleOptionId: 3, colorFamily: '', colorDetail: { colorCode: 'C3', name: 'Fixture Misc' } },
    { styleOptionId: 4, colorFamily: 'Red', colorDetail: { colorCode: 'C4', name: 'Fixture Red', hexCode: '#ABCDEF' } },
  ];
  const all = engine.groupSwatches(options);
  assert.deepEqual(all.families, ['Blue', 'Red', ''], 'ailesiz en sonda');
  assert.equal(all.total, 4);
  assert.deepEqual(all.groups[0].items.map(item => [item.code, item.hasHex, item.hexCode]), [['C1', false, ''], ['C2', true, '#1A2B3C']]);
  const red = engine.groupSwatches(options, 'Red');
  assert.deepEqual(red.groups.map(group => group.family), ['Red']);
  assert.doesNotMatch(read('public/plm-card-engine.js'), /#[0-9A-F]{6}['"]/i, 'nötr çip rengi tasarım tokenından gelir');
});

/* ---------------- Route'lar ---------------- */
function fakeApp() {
  const routes = {};
  const register = method => (route, ...handlers) => { routes[`${method} ${route}`] = handlers; };
  return { routes, post: register('POST'), get: register('GET') };
}
function routeDeps(plm, links = {}) {
  const audits = [], upserts = [];
  return {
    audits, upserts,
    deps: {
      plm,
      express: { json: options => ({ json: options }) },
      automationError: (res, err, fallback) => res.status(Number(err && err.statusCode) || 500).json({ error: err && err.message || fallback, code: err && err.code || 'AUTOMATION_ERROR' }),
      loadPlmStyleLinks: () => ({ links }),
      normalizePlmId: value => String(value == null ? '' : value).trim(),
      upsertPlmStyleLinks: items => { upserts.push(...items); return { added: items.length, updated: 0, links: items, count: items.length, revision: 1, updatedAt: 'fixture' }; },
      userAccess: { requireArea: area => ({ area }), appendAudit: (...args) => audits.push(args) },
    },
  };
}
async function invoke(handlers, req) {
  const res = { statusCode: 200, body: null, on() { return this; }, status(code) { this.statusCode = code; return this; }, set() { return this; }, json(payload) { this.body = payload; return this; } };
  await handlers[handlers.length - 1]({ currentUser: { id: 'u1' }, query: {}, ...req }, res);
  return res;
}

test('route\'lar Koleksiyon yetkisi ister ve server.js\'e bağlıdır', () => {
  const app = fakeApp();
  require('../server/routes/plm-data-routes')(app, routeDeps(plmIndex).deps);
  assert.deepEqual(Object.keys(app.routes).sort(), ['GET /api/plm/license-characters', 'POST /api/plm/license/resolve', 'POST /api/plm/style-card']);
  for (const handlers of Object.values(app.routes)) assert.deepEqual(handlers[0], { area: 'koleksiyon' });
  assert.match(read('server/server.js'), /require\('\.\/routes\/plm-data-routes'\)\(app,/);
});

test('style-card route: eskimiş styleId bağlantısı PLM koduyla yeniden çözülür; bağlantı yazılır; yenile denetlenir', async () => {
  const seen = [];
  const plm = {
    ...plmIndex,
    forUser: () => ({}),
    styleCard: {
      ...plmIndex.styleCard,
      loadStyleCard: async (_api, input, options) => {
        seen.push({ ...input, fresh: options.fresh });
        return input.styleId ? { styleId: input.styleId, plmCode: '999998', styleName: 'OTHER' } : { styleId: 777, plmCode: '100001', styleName: 'FIXTURE STYLE', general: { lcwCode: 'ERP-1', seasonName: 'Fixture Season' } };
      },
    },
  };
  const { deps, upserts, audits } = routeDeps(plm, { 100001: { styleId: '555' } });
  const app = fakeApp();
  require('../server/routes/plm-data-routes')(app, deps);
  const res = await invoke(app.routes['POST /api/plm/style-card'], { body: { plmCode: '100001', fresh: true } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen, [{ styleId: 555, plmCode: '100001', fresh: true }, { plmCode: '100001', fresh: true }]);
  assert.equal(res.body.card.styleId, 777);
  assert.deepEqual(upserts.map(link => [link.plmId, link.styleId]), [['100001', '777']]);
  assert.equal(audits[0][1], 'PLM_STYLE_CARD_REFRESH');
  const missing = await invoke(app.routes['POST /api/plm/style-card'], { body: {} });
  assert.equal(missing.statusCode, 400);
});

test('lisans çözüm route\'u: sıralı, öğe hatası mevcut akışa düşer, oturum hatası tüm isteği durdurur, parti sınırlı', async () => {
  let auth = false;
  const api = {
    findStyleByPlmCode: async code => { if (code === '300003') throw Object.assign(new Error('none'), { code: 'PLM_STYLE_NOT_FOUND' }); return { styleId: 900, plmCode: code, styleName: 'S' }; },
    generalInfo: async styleId => {
      if (auth) throw Object.assign(new Error('expired'), { code: 'CORENECTUM_API_TOKEN_INVALID', statusCode: 409 });
      return styleId === 901 ? { licenseBrandId: 12, licenseBrandName: 'Brand X', licenseCharacterId: 5, licenseCharacterName: 'Brand X- Hero One' } : { licenseBrandId: 199 };
    },
  };
  const { deps, upserts } = routeDeps({ ...plmIndex, forUser: () => api }, { 300001: { styleId: '901' } });
  const app = fakeApp();
  require('../server/routes/plm-data-routes')(app, deps);
  const handlers = app.routes['POST /api/plm/license/resolve'];
  const res = await invoke(handlers, { body: { items: [{ plmId: '300001' }, { plmId: '300002' }, { plmId: '300003' }, { plmId: '300001' }] } });
  assert.deepEqual(res.body.results.map(item => [item.plmId, item.status, item.token]), [['300001', 'resolved', 'Hero One'], ['300002', 'unlicensed', ''], ['300003', 'unavailable', null]]);
  assert.deepEqual(upserts.map(link => link.plmId), ['300002']);
  auth = true;
  const failed = await invoke(handlers, { body: { items: [{ plmId: '300001' }] } });
  assert.equal(failed.body.code, 'CORENECTUM_API_TOKEN_INVALID');
  const tooMany = await invoke(handlers, { body: { items: Array.from({ length: 101 }, (_, i) => ({ plmId: String(i + 1) })) } });
  assert.equal(tooMany.statusCode, 413);
});

/* ---------------- İstemci (tarayıcı) sözleşmeleri ---------------- */
const modelGroups = require('../public/collection-model-groups');

function freshResolver() {
  delete global.BLPlmLicenseResolver;
  delete require.cache[require.resolve('../public/plm-license-resolver')];
  return require('../public/plm-license-resolver');
}
/* Koleksiyon köprüsünün sahtesi: batchEdit değerleri yazar ve kaynağını kaydeder;
   bağlı renk satırı 'linked' ile reddedilir (gerçek köprüdeki gibi). */
function fakeCollection(t, rows, options = {}) {
  const calls = { edits: [], saves: 0, renders: 0, toasts: [] };
  const saved = { bridge: global.BLCollectionSpreadsheetBridge, groups: global.BLCollectionModelGroups, toast: global.showToast };
  global.BLCollectionModelGroups = modelGroups;
  global.BLCollectionSpreadsheetBridge = {
    rows: () => rows,
    canEdit: () => options.canEdit !== false,
    canEditRow: () => true,
    validateValue: rowId => (rows.find(row => row.id === rowId).linked ? { ok: false, reason: 'linked' } : { ok: true }),
    batchEdit(ops, summary) {
      calls.edits.push({ ops, source: summary.source });
      ops.forEach(op => { rows.find(row => row.id === op.rowId)[op.key] = op.value; });
      return { ok: true, changed: ops.length };
    },
    saveRows: () => { calls.saves += 1; return true; },
    render: () => { calls.renders += 1; },
  };
  global.showToast = (message, opts) => { calls.toasts.push({ message, opts }); return () => {}; };
  t.after(() => {
    global.BLCollectionSpreadsheetBridge = saved.bridge;
    global.BLCollectionModelGroups = saved.groups;
    global.showToast = saved.toast;
    delete global.BLPlmLicenseResolver;
  });
  return calls;
}
const licenceResults = [
  { plmId: '1', status: 'resolved', token: 'Hero One', brand: { id: 12, name: 'Brand X' } },
  { plmId: '2', status: 'resolved', token: 'Hero One', brand: { id: 12, name: 'Brand X' } },
  { plmId: '3', status: 'needs-character', token: null, brand: { id: 12, name: 'Brand X' } },
  { plmId: '4', status: 'unlicensed', token: '', brand: { id: 199, name: 'No License' } },
  { plmId: '5', status: 'resolved', token: 'Unknown Hero', brand: { id: 12, name: 'Brand X' } },
  { plmId: '6', status: 'missing' },
  { plmId: '7', status: 'resolved', token: 'Hero One', brand: { id: 12, name: 'Brand X' } },
];

test('arka plan lisansı: PLM değeri boş ya da içe aktarmanın yazdığı lisansa yazılır; kullanıcı değeri ezilmez; karakter eksikse işaretlenir', t => {
  const rows = [
    { id: 1, plmId: '1', lisans: 'GUESS', _plmValues: { lisans: 'GUESS' } },            // içe aktarmanın yazdığı tahmin
    { id: 2, plmId: '2', lisans: 'USER VALUE', _plmValues: { lisans: 'GUESS' } },        // kullanıcı değiştirmiş
    { id: 3, plmId: '3', lisans: '' },                                                  // karakter eksik
    { id: 4, plmId: '4', lisans: 'GUESS', _plmValues: { lisans: 'GUESS' } },            // PLM: lisanssız
    { id: 5, plmId: '5', lisans: '' },                                                  // ASAS karşılığı yok
    { id: 6, plmId: '6', lisans: 'GUESS', _plmValues: { lisans: 'GUESS' } },            // PLM'de lisans bilgisi yok
    { id: 7, plmId: '7', lisans: 'GUESS', _plmValues: { lisans: 'GUESS' } },            // ASAS siparişi bu PLM'i biliyor
    { id: 8, plmId: '1', lisans: '', linked: true },                                    // bağlı renk satırı
  ];
  const calls = fakeCollection(t, rows);
  const resolver = freshResolver();
  const out = resolver.applyResults(licenceResults, {
    translate: token => (token === 'Hero One' ? 'ASAS HERO' : ''),
    knownValue: plmId => (plmId === '7' ? 'ASAS ORDER LICENCE' : ''),
  });
  assert.deepEqual(rows.map(row => row.lisans), ['ASAS HERO', 'USER VALUE', '', '', '', 'GUESS', 'ASAS ORDER LICENCE', '']);
  assert.equal(calls.edits.length, 1, 'tek geri alma adımı');
  assert.equal(calls.edits[0].source, 'plm-licence');
  assert.deepEqual(calls.edits[0].ops.map(op => op.rowId), [1, 4, 7], 'bağlı renk satırına ve kullanıcı değerine yazılmaz');
  assert.equal(out.written, 3);
  assert.equal(out.kept, 1);
  assert.deepEqual(out.needsCharacter, [3]);
  assert.deepEqual(out.untranslated, [5]);
  assert.equal(out.missing, 1);
  assert.equal(rows[0]._plmSource.licenseSource, 'plm');
  assert.equal(rows[0]._plmValues.lisans, 'ASAS HERO', 'sonraki senkron yazılan PLM değerini PLM\'e ait sayar');
  assert.equal(rows[1]._plmSource.licenseSource, undefined, 'kullanıcı değeri PLM kaynaklı sayılmaz');
  assert.equal(rows[2]._plmSource.licenseStatus, 'needs-character');
  assert.equal(rows[2]._plmSource.licenseBrand, 'Brand X');
  assert.equal(rows[3]._plmValues.lisans, undefined);
  assert.equal(rows[4]._plmSource.licenseStatus, 'untranslated');
  assert.equal(rows[4]._plmSource.licenseToken, 'Unknown Hero');
  assert.equal(rows[5]._plmSource, undefined, 'PLM\'de lisans yoksa satıra dokunulmaz');
  assert.ok(calls.saves >= 1 && calls.renders >= 1);
  // Kullanıcı kartta karakter seçer: sahiplik kuralı atlanır, çeviri yoksa ad olduğu gibi yazılır.
  const chosen = resolver.applyChoice({ plmId: '2', brand: { id: 12, name: 'Brand X' }, character: { id: 5, name: 'Hero Two', displayName: 'Hero Two' } }, { translate: () => '' });
  assert.equal(chosen.written, 1);
  assert.equal(rows[1].lisans, 'Hero Two');
  assert.equal(calls.edits.at(-1).source, 'plm-card-licence');
  // Salt okunur çalışma alanında hiçbir şey yazılmaz.
  const readonlyRows = [{ id: 1, plmId: '1', lisans: '' }];
  const readonlyCalls = fakeCollection(t, readonlyRows, { canEdit: false });
  assert.equal(freshResolver().applyResults(licenceResults, { translate: () => 'X' }).readonly, true);
  assert.equal(readonlyCalls.edits.length, 0);
});

test('arka plan lisansı: sıralı küçük partiler, arayüz meşgulken bekler, tek yazım; içe aktarma beklenmez', async t => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const rows = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, plmId: String(100 + i), lisans: '' }));
  const calls = fakeCollection(t, rows);
  const resolver = freshResolver();
  let active = 0, peak = 0;
  const bodies = [];
  global.fetch = async (url, options) => {
    active += 1; peak = Math.max(peak, active);
    const items = JSON.parse(options.body).items;
    bodies.push(items.length);
    await new Promise(resolve => setTimeout(resolve, 2));
    active -= 1;
    return { ok: true, status: 200, json: async () => ({ ok: true, results: items.map(item => ({ plmId: item.plmId, status: 'resolved', token: 'Hero One', brand: { id: 12, name: 'Brand X' } })) }) };
  };
  let busy = true;
  setTimeout(() => { busy = false; }, 30);
  const handle = resolver.enqueue(rows.map(row => ({ plmId: row.plmId })), { translate: () => 'ASAS HERO', isBusy: () => busy, contextKey: () => 'ws' });
  assert.equal(handle.queued, 25);
  assert.equal(calls.edits.length, 0, 'enqueue anında yazmaz; içe aktarma beklemeden biter');
  await handle.done;
  assert.deepEqual(bodies, [10, 10, 5]);
  assert.equal(peak, 1, 'PLM lisans istekleri sıralı');
  assert.equal(calls.edits.length, 1, 'meşguliyet bitince tek geri alınabilir yazım');
  assert.ok(rows.every(row => row.lisans === 'ASAS HERO'));
  assert.ok(calls.toasts.some(item => /Durdur|Stop/.test(JSON.stringify(item.opts.actions || []))), '20+ modelde durdurma eylemli ilerleme bildirimi');
  assert.equal(resolver.isRunning(), false);
});

test('arka plan lisansı: iptal açık isteği keser ve hiçbir şey yazmaz; çalışma alanı değişirse sessizce durur; PLM\'e ulaşılamazsa tahmin kalır', async t => {
  const originalFetch = global.fetch;
  t.after(() => { global.fetch = originalFetch; });
  const rows = [{ id: 1, plmId: '1', lisans: 'GUESS', _plmValues: { lisans: 'GUESS' } }];
  const calls = fakeCollection(t, rows);
  let resolver = freshResolver();
  let aborted = false;
  global.fetch = (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => { aborted = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
  });
  const handle = resolver.enqueue([{ plmId: '1' }], { translate: () => 'ASAS HERO' });
  resolver.cancel('user');
  await handle.done;
  assert.equal(aborted, true);
  assert.equal(calls.edits.length, 0);
  assert.equal(rows[0].lisans, 'GUESS');
  assert.match(calls.toasts.at(-1).message, /durduruldu/);

  resolver = freshResolver();
  let context = 'ws-a';
  global.fetch = async (url, options) => {
    context = 'ws-b'; // okuma sürerken kullanıcı başka çalışma alanına geçti
    const items = JSON.parse(options.body).items;
    return { ok: true, status: 200, json: async () => ({ ok: true, results: items.map(item => ({ plmId: item.plmId, status: 'resolved', token: 'Hero One', brand: { id: 12, name: 'Brand X' } })) }) };
  };
  const toastsBefore = calls.toasts.length;
  await resolver.enqueue([{ plmId: '1' }], { translate: () => 'ASAS HERO', contextKey: () => context }).done;
  assert.equal(calls.edits.length, 0, 'başka çalışma alanının satırlarına yazılmaz');
  assert.equal(calls.toasts.length, toastsBefore, 'bağlam değişimi sessiz');

  resolver = freshResolver();
  global.fetch = async () => ({ ok: false, status: 409, json: async () => ({ ok: false, code: 'CORENECTUM_API_TOKEN_REQUIRED', error: 'token' }) });
  await resolver.enqueue([{ plmId: '1' }], { translate: () => 'ASAS HERO' }).done;
  assert.equal(calls.edits.length, 0);
  assert.equal(rows[0].lisans, 'GUESS');
  assert.match(calls.toasts.at(-1).message, /PLM oturumu yok/);
});

test('lisans kapsamı: yeni model her zaman, mevcut model yalnız lisans boş ve tasarım kaynağı lisanslıysa; PLM lisansı ad tahminiyle ezilmez', () => {
  const app = read('public/app-main.js');
  const source = app.slice(app.indexOf('function kolPlmPrepareLicences'), app.indexOf('// PLM lisans adının ASAS karşılığı'));
  const kolRows = [
    { id: 1, plmId: '10', lisans: 'USER' },                                                       // mevcut, dolu
    { id: 2, plmId: '20', lisans: '' },                                                           // mevcut, boş
    { id: 3, plmId: '30', lisans: 'PLM HERO', _plmSource: { licenseSource: 'plm', licenseStatus: 'resolved', licenseToken: 'Hero' } },
  ];
  const prepare = new Function('kolRows', 'norm', 'kolPlmNormalizeId', 'kolPlmIsLicensedDesignSource', 'window', `${source}; return kolPlmPrepareLicences;`)(
    kolRows, value => String(value == null ? '' : value).trim(), value => String(value == null ? '' : value).trim(),
    value => value === 'LICENCE', { BLCollectionModelGroups: modelGroups });
  const parsed = [
    { plmId: '10', lisans: 'GUESS', _plmSource: { designSourceRaw: 'LICENCE', brandToken: 'G' } },
    { plmId: '20', lisans: 'GUESS', _plmSource: { designSourceRaw: 'LICENCE', brandToken: 'G' } },
    { plmId: '21', lisans: '', _plmSource: { designSourceRaw: 'IN HOUSE', brandToken: '' } },
    { plmId: '20', lisans: '', _plmSource: { designSourceRaw: 'IN HOUSE', brandToken: '' } },
    { plmId: '30', lisans: 'GUESS', _plmSource: { designSourceRaw: 'LICENCE', brandToken: 'G' } },
    { plmId: '40', lisans: 'GUESS', _plmSource: { designSourceRaw: 'LICENCE', brandToken: 'G' } },
  ];
  assert.deepEqual(prepare(parsed).sort(), ['20', '21', '40']);
  // Lisansı PLM'den gelen model: tahmin yazılmaz ve çeviri sorusu çıkmaz (brandToken boş).
  assert.equal(parsed[4].lisans, 'PLM HERO');
  assert.equal(parsed[4]._plmSource.brandToken, '');
  assert.equal(parsed[4]._plmSource.licenseSource, 'plm');
  assert.equal(parsed[0].lisans, 'GUESS', 'diğer modellerde mevcut akış aynen');
});

test('lisans route\'u istemci bağlantıyı kesince kalan modelleri PLM\'den okumaz', async () => {
  const seen = [];
  const { EventEmitter } = require('node:events');
  const res = Object.assign(new EventEmitter(), { statusCode: 200, body: null, writableFinished: false, writableEnded: false, destroyed: false,
    status(code) { this.statusCode = code; return this; }, set() { return this; }, json(payload) { this.body = payload; this.writableEnded = true; return this; } });
  const api = {
    findStyleByPlmCode: async code => ({ styleId: Number(code), plmCode: code, styleName: 'S' }),
    generalInfo: async (styleId, options) => {
      seen.push({ styleId, signal: Boolean(options && options.signal) });
      if (seen.length === 1) res.emit('close'); // istemci arka plan işini iptal etti
      return { licenseBrandId: 199 };
    },
  };
  const { deps } = routeDeps({ ...plmIndex, forUser: () => api }, { 1: { styleId: '1' }, 2: { styleId: '2' }, 3: { styleId: '3' } });
  const app = fakeApp();
  require('../server/routes/plm-data-routes')(app, deps);
  const handlers = app.routes['POST /api/plm/license/resolve'];
  await handlers[handlers.length - 1]({ currentUser: { id: 'u1' }, query: {}, body: { items: [{ plmId: '1' }, { plmId: '2' }, { plmId: '3' }] } }, res);
  assert.deepEqual(seen, [{ styleId: 1, signal: true }]);
  assert.equal(res.body, null, 'kapanmış bağlantıya yanıt yazılmaz');
});

test('iptal edilebilir PLM çağrısı paylaşılmaz: sahibinin iptali aynı veriyi bekleyen isteği düşürmez', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let fetches = 0;
  const client = plmClient.createPlmClient({
    settings: fixtureSettings(), sleep: async () => {},
    fetch: (url, init) => new Promise((resolve, reject) => {
      fetches += 1;
      if (init && init.signal) init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      gate.then(() => resolve(response(envelope({ ok: 1 }))));
    }),
  });
  const controller = new AbortController();
  const options = { body: { styleId: 1 }, entity: { type: 'style', id: 1 }, normalize: core => core };
  const cancellable = client.call('u1', 'GENERAL_INFO', { ...options, signal: controller.signal });
  const plain = client.call('u1', 'GENERAL_INFO', options);
  controller.abort();
  release();
  await assert.rejects(cancellable, error => error.code === 'PLM_REQUEST_CANCELLED' || error.name === 'AbortError');
  assert.deepEqual(await plain, { ok: 1 });
  assert.ok(fetches >= 1);
});

test('özellikler lazy yüklenir ve kart yazımı yalnız geri alınabilir Koleksiyon köprüsünden geçer', () => {
  const perf = read('public/perf-runtime.js');
  // Kart motoru önce; ürün kartı hazırlığı ve BOM kontrolü bölümleri kartla aynı lazy pakette.
  assert.match(perf, /plmStyleCard:\['plm-card-engine\.js\?rev=1','plm-product-card-readiness\.js\?rev=1','plm-card-checks\.js\?rev=1','plm-style-card\.js\?rev=2'\]/);
  assert.match(perf, /plmLicense:\['plm-license-resolver\.js\?rev=1'\]/);
  assert.match(perf, /plmStyleCard:\['plm-style-card\.css'\]/);
  const app = read('public/app-main.js');
  assert.match(app, /ensureFeature\('plmStyleCard'\)[\s\S]{0,200}openAddByCode\(\)/);
  assert.match(app, /ensureFeature\?\.\('plmLicense'\)/);
  // İçe aktarma lisans için PLM'yi beklemez: normalize ve Excel yolunda yalnız kapsam
  // hesaplanır (ağ yok); PLM okuması kayıttan sonra arka plan kuyruğuna girer.
  assert.doesNotMatch(app, /kolPlmApplyPlmLicenses/);
  const normalize = app.slice(app.indexOf('async function kolPlmNormalizeAndTranslate'), app.indexOf('function kolBuildPlmImportPlan'));
  assert.match(normalize, /const licenceTargets=kolPlmPrepareLicences\(rows\);/);
  assert.doesNotMatch(normalize, /await[^;]*(Licen|license\/resolve)/);
  const excel = app.slice(app.indexOf('async function importKolPlmExcelFile'), app.indexOf("document.getElementById('kolPlmImportFile')?.addEventListener"));
  assert.match(excel, /const licenceTargets=kolPlmPrepareLicences\(parsed\.rows\);/);
  assert.doesNotMatch(excel, /await[^;]*Licen/);
  assert.match(excel, /kolPlmQueueLicenceRefresh\(licenceTargets,/);
  assert.equal((app.match(/kolPlmQueueLicenceRefresh\(translated\.licenceTargets,/g) || []).length, 4, 'seçili, ID listesi ve senkronun iki dalı');
  assert.match(read('public/collection-plm-drag-import.js'), /kolPlmQueueLicenceRefresh\(translated\.licenceTargets, created\)/);
  assert.match(read('public/collection-plm-drag-import.js'), /row\._plmValues = kolPlmValuesOf\(row\);/);
  // Arka plan yazımı açık pencere / süren içe aktarma / yazılmakta olan hücre varken bekler.
  const busy = app.slice(app.indexOf('function kolPlmLicenceUiBusy'), app.indexOf('function kolPlmOpenCardForRowId'));
  assert.match(busy, /cpaModalOverlay/);
  // index.html'de gizli statik aria-modal diyaloglar var: yalnız görünür pencere sayılır, yoksa iş hiç yazmaz.
  assert.match(busy, /\.some\(el=>el\.getClientRects\(\)\.length>0\)/);
  assert.match(busy, /button\[aria-busy="true"\]/);
  assert.match(busy, /blPlmDragBusy/);
  // Boş License hücresinde karakter eksik / ASAS karşılığı yok işareti (mevcut ⚠ düzeni).
  assert.match(app, /const plmLicenceHint=!cur&&c\.k==='lisans'\?kolPlmLicenceHint\(r\):'';/);
  assert.match(app, /html\+=unknown\|\|plmLicenceHint/);
  assert.match(read('public/row-context-menu.js'), /ensureFeature\('plmStyleCard'\)[\s\S]{0,200}openForRow\(/);
  assert.match(read('public/index.html'), /id="kolPlmAddByCodeBtn"[^>]*data-i18n-en="Add by PLM Code"|data-i18n-en="Add by PLM Code"[^>]*id="kolPlmAddByCodeBtn"|id="kolPlmAddByCodeBtn"[\s\S]{0,400}Add by PLM Code/);
  const card = read('public/plm-style-card.js');
  assert.match(card, /batchEdit\(/);
  assert.match(card, /source: 'plm-card-fill'/);
  assert.match(card, /source: 'plm-card-take'/);
  assert.match(card, /createFromPlmIds\(/);
  assert.doesNotMatch(card, /\/api\/corenectum|kolRows\s*=/, 'kart PLM\'ye doğrudan bağlanmaz ve satırları doğrudan değiştirmez');
});

/* Sarfiyat (#1414) yeni katmanın fetcher'larıyla okur: model bilgisi (PLM kodu
   doğrulaması), ölçü ve BOM sıralı şeritten, izin listesinden geçer. */
test('sarfiyat PLM girdileri yeni katmanın fetcher\'larından okunur', async () => {
  const { fetchPlmInputs } = require('../server/lib/fabric-consumption-plm');
  const { client, transport } = makeClient(call => (call.url === pathOf('MODEL_INFO') ? envelope({ style: { styleId: 9000001, plmCode: '1000001', isSet: false } }) : envelope({})));
  const result = await fetchPlmInputs({ plmId: '1000001' }, {
    api: fetchers.createPlmApi({ client }).forUser('u1'),
    normalizePlmId: value => String(value || '').replace(/\D/g, ''),
    loadLinks: () => ({ links: { 1000001: { plmId: '1000001', styleId: '9000001' } } }),
  });
  assert.equal(result.styleId, '9000001');
  assert.deepEqual(transport.calls.map(call => call.url), [pathOf('MODEL_INFO'), pathOf('MEASUREMENT_DETAIL'), pathOf('STYLE_BOM_INFORMATION')]);
  assert.ok(transport.calls.every(call => call.method === 'POST' && call.body.styleId === 9000001));
});
