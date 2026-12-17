'use strict';

/* Yeni PLM BOM Kontrol motoru. Tutarlılık testleri eski bom-control.test.js
   motor senaryolarının yeni girdi biçimine (bom.status / children) birebir
   taşınmış hâlidir; bütünlük (Y1–Y9) testleri sentetik fixture kullanır.
   Gerçek model, kumaş, tedarikçi verisi veya PLM yanıtı içermez. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const E = require('../public/plm-bom-control-engine.js');

const fabric = code => ({ componentCode: code, componentName: 'Single Jersey', mainCategoryName: 'Fabric', categoryGroupName: 'Knit', categoryName: 'Main Fabric', quantity: 0.35 });
const label = code => ({ componentCode: code, componentName: 'Brand Label', mainCategoryName: 'Trims', categoryGroupName: 'Label', categoryName: 'Woven Label', quantity: 1 });
const print = code => ({ componentCode: code, componentName: 'Front Print', mainCategoryName: 'Embellishment', categoryGroupName: 'Artwork', categoryName: 'Print', quantity: 1 });
const model = (plmId, components, status = 'full') => ({ plmId, label: 'M' + plmId, bom: { status, components } });

function group(count, build) {
  return Array.from({ length: count }, (_, i) => model(String(1000 + i), build(i)));
}

/* ---------- Tutarlılık: eski senaryolar ---------- */

test('stale label code copied from a previous season is flagged in an otherwise common slot', () => {
  const models = group(30, i => [fabric('FAB-1'), label(i === 7 ? 'LBL-S6-OLD' : 'LBL-NEW'), print('PR-' + i)]);
  const result = E.analyze(models, { slotLevel: 'category' });
  const labelSlot = result.slots.find(slot => slot.label.includes('Woven Label'));
  assert.equal(labelSlot.mode, 'auto-common');
  assert.equal(labelSlot.findings.length, 1);
  assert.deepEqual(labelSlot.findings[0], { plmId: '1007', kind: 'different', missing: ['LBL-NEW'], extra: ['LBL-S6-OLD'], severity: 'warning' });
  // Model bazlı farklı baskı kodları sapma üretmez.
  const printSlot = result.slots.find(slot => slot.label.includes('Print'));
  assert.equal(printSlot.mode, 'auto-model');
  assert.equal(printSlot.findings.length, 0);
  assert.equal(result.summary.flaggedModels, 1);
});

test('user marks override auto mode: common gives errors, model silences the slot', () => {
  const models = group(10, i => [fabric(i < 8 ? 'FAB-1' : 'FAB-X'), print('PR-' + i)]);
  const fabricKey = E.slotOf(fabric('x'), 'category').markKey;
  const printKey = E.slotOf(print('x'), 'category').markKey;
  const marked = E.analyze(models, { slotLevel: 'category', marks: { [fabricKey]: 'common', [printKey]: 'model' } });
  const fabricSlot = marked.slots.find(slot => slot.markKey === fabricKey);
  assert.equal(fabricSlot.mode, 'common');
  assert.deepEqual(fabricSlot.findings.map(item => [item.plmId, item.severity]), [['1008', 'error'], ['1009', 'error']]);
  assert.equal(marked.slots.find(slot => slot.markKey === printKey).mode, 'model');
  assert.equal(marked.summary.errors, 2);

  const silenced = E.analyze(models, { slotLevel: 'category', marks: { [fabricKey]: 'model' } });
  assert.equal(silenced.slots.find(slot => slot.markKey === fabricKey).findings.length, 0);
});

test('missing common item and scattered common slot are reported', () => {
  const models = group(5, i => (i === 4 ? [print('P')] : [label('L1'), print('P')]));
  const result = E.analyze(models, { slotLevel: 'group' });
  const slot = result.slots.find(item => item.label === 'Trims › Label');
  assert.deepEqual(slot.findings.map(item => [item.plmId, item.kind]), [['1004', 'absent']]);

  const scatter = group(4, i => [fabric('F' + i)]);
  const key = E.slotOf(fabric('x'), 'category').markKey;
  const scattered = E.analyze(scatter, { marks: { [key]: 'common' } });
  assert.equal(scattered.slots[0].mode, 'scattered');
  assert.equal(scattered.summary.scatteredSlots, 1);
});

test('models without a fully read BOM are excluded from comparison and listed', () => {
  const models = [
    ...group(4, () => [label('L1')]),
    model('9', [], 'missing'),
    model('10', [label('L-OTHER')], 'partial'),
    { plmId: '11', label: 'No bom object' },
  ];
  const result = E.analyze(models, {});
  assert.equal(result.bomModelCount, 4);
  assert.deepEqual(result.noBom, ['9', '10', '11']);
  assert.deepEqual(result.partial, ['10']);
  assert.equal(result.slots[0].findings.length, 0);
});

test('set style parts compare separately but share the same mark key', () => {
  const a = E.slotOf({ ...fabric('F'), setPart: 'A' }, 'category');
  const b = E.slotOf({ ...fabric('F'), setPart: 'B' }, 'category');
  assert.notEqual(a.key, b.key);
  assert.equal(a.markKey, b.markKey);
  assert.equal(E.slotOf(fabric('F'), 'main').markKey, 'main:fabric');
});

test('rows collapse to one model per PLM ID and build a multi-level breakdown tree', () => {
  const rows = [
    { 'PLM ID': '1', 'Model Name': 'Tee', Category: 'T-Shirt', License: 'Brand A', Colour: 'Red' },
    { 'PLM ID': '1', 'Model Name': 'Tee', Category: 'T-Shirt', License: 'Brand A', Colour: 'Blue' },
    { 'PLM ID': '2', 'Model Name': 'Tee 2', Category: 'T-Shirt', License: 'Brand B' },
    { 'PLM ID': '3', 'Model Name': 'Sweat', Category: 'Sweatshirt', License: '' },
    { 'PLM ID': '', 'Model Name': 'No PLM' },
  ];
  const models = E.modelsFromRows(rows, { fields: ['Category', 'License', 'Colour'] });
  assert.equal(models.length, 3);
  assert.equal(models[0].rowCount, 2);
  assert.equal(models[0].dims.Colour, 'Blue / Red');
  const { root, byId } = E.buildTree(models, ['Category', 'License']);
  assert.equal(root.models.length, 3);
  assert.deepEqual(root.children.map(node => node.value), ['Sweatshirt', 'T-Shirt']);
  const tshirt = byId.get(JSON.stringify(['T-Shirt']));
  assert.deepEqual(tshirt.children.map(node => node.value), ['Brand A', 'Brand B']);
  const blank = byId.get(JSON.stringify(['Sweatshirt'])).children[0];
  assert.equal(blank.value, '');
});

test('one aggregate is re-evaluated per mark change without re-aggregating', () => {
  const models = group(6, i => [fabric(i === 5 ? 'FAB-X' : 'FAB-1')]);
  const agg = E.aggregate(models, 'category');
  const key = E.slotOf(fabric('x'), 'category').markKey;
  assert.equal(E.evaluate(agg, {}).slots[0].mode, 'auto-common');
  assert.equal(E.evaluate(agg, { marks: { [key]: 'common' } }).summary.errors, 1);
  assert.equal(E.evaluate(agg, { marks: { [key]: 'model' } }).summary.errors, 0);
  assert.deepEqual(E.analyze(models, { marks: { [key]: 'common' } }).summary, E.evaluate(agg, { marks: { [key]: 'common' } }).summary);
});

test('a fully read but empty BOM is compared: every common item is reported missing', () => {
  const models = [...group(4, () => [label('L1'), fabric('F1')]), model('77', [])];
  const result = E.analyze(models, {});
  assert.equal(result.bomModelCount, 5);
  assert.deepEqual(result.noBom, []);
  for (const slot of result.slots) assert.deepEqual(slot.findings.map(item => [item.plmId, item.kind]), [['77', 'absent']]);
});

test('mark normalization drops unknown values', () => {
  assert.deepEqual(E.normalizeMarks({ a: 'common', b: 'model', c: 'other', '': 'common' }), { a: 'common', b: 'model' });
});

test('component identity falls back from code to name to usage description', () => {
  assert.equal(E.codeOf({ componentCode: ' C-1 ', componentName: 'X' }).key, 'c-1');
  assert.equal(E.codeOf({ componentName: 'Brand Label' }).code, 'Brand Label');
  assert.equal(E.codeOf({ description: 'Neck' }).key, 'neck');
  assert.equal(E.codeOf({}), null);
});

test('duplicate rows of the same code in one model sum their quantities', () => {
  const models = group(3, i => (i === 0 ? [label('L1'), label('L1')] : [label('L1')]));
  const slot = E.analyze(models, {}).slots[0];
  assert.deepEqual(slot.codes[0].quantities, [{ value: 1, count: 2 }, { value: 2, count: 1 }]);
});

/* ---------- Tutarlılık: takım modelleri ---------- */

const setModel = (plmId, parts, extra = {}) => ({
  plmId, label: 'S' + plmId, ...extra,
  children: parts.map(([part, components, status = 'full']) => ({ part, plmId: plmId + part, bom: { status, components } })),
});

test('set parts are flattened with their part label and compared per part', () => {
  const models = [
    setModel('1', [['A', [fabric('F-TOP')]], ['B', [fabric('F-BOTTOM')]]]),
    setModel('2', [['A', [fabric('F-TOP')]], ['B', [fabric('F-BOTTOM')]]]),
    setModel('3', [['A', [fabric('F-TOP')]], ['B', [fabric('F-OLD')]]]),
  ];
  const result = E.analyze(models, {});
  assert.deepEqual(result.slots.map(slot => slot.part).sort(), ['A', 'B']);
  const partB = result.slots.find(slot => slot.part === 'B');
  assert.deepEqual(partB.findings.map(item => [item.plmId, item.kind, item.extra]), [['3', 'different', ['F-OLD']]]);
  assert.equal(result.slots.find(slot => slot.part === 'A').findings.length, 0);
});

test('a set counts as fully read only when every part (and its own BOM, if given) is read', () => {
  assert.equal(E.bomStatus(setModel('1', [['A', []], ['B', []]])), 'full');
  assert.equal(E.bomStatus(setModel('1', [['A', []], ['B', [], 'missing']])), 'partial');
  assert.equal(E.bomStatus(setModel('1', [['A', [], 'missing'], ['B', [], 'missing']])), 'missing');
  assert.equal(E.bomStatus(setModel('1', [['A', []]], { bom: { status: 'partial', components: [] } })), 'partial');
  assert.equal(E.bomStatus({ plmId: '9', bom: { status: 'weird' } }), 'missing');
});

/* ---------- Bütünlük (Y1–Y9) ---------- */

const MAT = 'Material', TRIM = 'Trim', EMB = 'Embellishment';
const APPROVED = 900, DRAFT = 901, GRAPHIC_OK = 800, GRAPHIC_WAIT = 801;
const BRAND = 10, OTHER_BRAND = 11, UNLICENSED = 199;
const mat = (id, extra = {}) => ({ componentType: MAT, componentId: id, componentName: 'Fabric ' + id, mainCategoryName: 'Fabric', categoryGroupName: 'Knit', categoryName: 'Main Fabric', weight: 180, compositionTypeNames: ['Cotton'], isMain: false, quantity: 1, ...extra });
const trim = (id, extra = {}) => ({ componentType: TRIM, componentId: id, componentName: 'Trim ' + id, mainCategoryName: 'Trims', categoryGroupName: 'Label', categoryName: 'RFID', quantity: 1, ...extra });
const emb = (id, extra = {}) => ({ componentType: EMB, componentId: id, componentName: 'Print ' + id, mainCategoryName: 'Embellishment', categoryGroupName: 'Artwork', categoryName: 'Print', quantity: 1, ...extra });
const general = (extra = {}) => ({ mainMaterialId: 1, licenseBrandId: UNLICENSED, licenseCharacterId: null, rfIdTrimId: 50, isSet: false, ...extra });

/* PLM veri katmanının lisans modülü (resolveLicense / isNoLicenseBrand / STATUS)
   sözleşmesinin sentetik test dublörü; lisanssız kuralı motorda değil burada. */
const STATUS = Object.freeze({ RESOLVED: 'resolved', UNLICENSED: 'unlicensed', NEEDS_CHARACTER: 'needs-character', MISSING: 'missing', UNAVAILABLE: 'unavailable' });
const licenceApi = {
  STATUS,
  isNoLicenseBrand: brandId => Number(brandId) === UNLICENSED,
  resolveLicense(general) {
    if (!general) return { status: STATUS.UNAVAILABLE };
    if (general.licenseBrandId == null) return { status: STATUS.MISSING };
    if (Number(general.licenseBrandId) === UNLICENSED) return { status: STATUS.UNLICENSED };
    return { status: general.licenseCharacterId == null ? STATUS.NEEDS_CHARACTER : STATUS.RESOLVED };
  },
};
const fabricDetail = (rates, extra = {}) => ({ workflowStatusId: APPROVED, materialCompositionList: rates.map((rate, i) => ({ compositionTypeName: 'Fibre ' + i, rate })), ...extra });

function library(extra = {}) {
  return {
    material: { 1: fabricDetail([95, 5]), 2: fabricDetail([100]), ...(extra.material || {}) },
    trim: { 50: { workflowStatusId: APPROVED }, 51: { workflowStatusId: APPROVED }, ...(extra.trim || {}) },
    embellishment: { 70: { workflowStatusId: APPROVED, graphicApprovalStatusId: GRAPHIC_OK, licenseBrandId: BRAND }, 71: { workflowStatusId: APPROVED, graphicApprovalStatusId: GRAPHIC_OK, licenseBrandId: null }, ...(extra.embellishment || {}) },
  };
}
const approval = { libraryWorkflowIds: [APPROVED], graphicApprovalIds: [GRAPHIC_OK] };
/* fabricFields: true → satırlar canlı BOM okumasından gelir (isMain, weight,
   compositionTypeNames okundu). Yerel BOM deposu bu alanları tutmaz. */
const single = (components, generalExtra = {}, status = 'full') => ({ plmId: '500', label: 'Synthetic', general: general(generalExtra), bom: { status, components, fabricFields: true } });
const cleanComponents = () => [mat(1, { isMain: true }), mat(2), trim(50), trim(51)];
const rulesOf = result => result.findings.map(item => [item.rule, item.kind, item.severity, item.part]);
function check(modelValue, options = {}) {
  return E.integrityOf(modelValue, { library: library(options.library), approval: options.approval === undefined ? approval : options.approval, licence: options.licence === undefined ? licenceApi : options.licence });
}

test('a consistent unlicensed model with approved library records has no integrity findings', () => {
  const result = check(single(cleanComponents()));
  assert.deepEqual(result.findings, []);
  assert.deepEqual([result.errors, result.warnings, result.unverified], [0, 0, 0]);
});

test('Y1: main material in general information must be the single isMain material row', () => {
  assert.deepEqual(rulesOf(check(single(cleanComponents(), { mainMaterialId: null }))), [['Y1', 'general-missing', 'error', '']]);
  // isMain null "girilmemiş"tir: ana satır sayılmaz.
  assert.deepEqual(rulesOf(check(single([mat(1, { isMain: null }), trim(50)]))), [['Y1', 'bom-main-missing', 'error', '']]);
  assert.deepEqual(rulesOf(check(single([mat(1, { isMain: true }), mat(2, { isMain: true }), trim(50)]))), [['Y1', 'bom-main-multiple', 'error', '']]);
  const mismatch = check(single([mat(1), mat(2, { isMain: true }), trim(50)])).findings[0];
  assert.equal(mismatch.rule, 'Y1');
  assert.equal(mismatch.kind, 'mismatch');
  assert.equal(mismatch.expected, '1');
  assert.equal(mismatch.actual, '2');
  assert.deepEqual(mismatch.fixIn, ['general', 'bom']);
});

test('Y2 / Y3: every material row needs gsm and composition', () => {
  const result = check(single([mat(1, { isMain: true, weight: null }), mat(2, { weight: 0, compositionTypeNames: [' '] }), trim(50)]));
  assert.deepEqual(rulesOf(result), [
    ['Y2', 'gsm-missing', 'warning', ''],
    ['Y2', 'gsm-missing', 'warning', ''],
    ['Y3', 'composition-missing', 'warning', ''],
  ]);
  assert.deepEqual(result.findings.map(item => item.componentId), ['1', '2', '2']);
});

test('Y4: fabric composition percentages must add up to 100', () => {
  const off = check(single(cleanComponents()), { library: { material: { 2: fabricDetail([60, 35]) } } });
  assert.deepEqual(rulesOf(off), [['Y4', 'composition-total', 'error', '']]);
  assert.equal(off.findings[0].actual, 95);
  const rounding = check(single(cleanComponents()), { library: { material: { 2: fabricDetail([33.335, 33.33, 33.33]) } } });
  assert.deepEqual(rounding.findings, []);
  const unread = check(single(cleanComponents()), { library: { material: { 2: { workflowStatusId: APPROVED } } } });
  assert.deepEqual(rulesOf(unread), [['Y4', 'composition-unread', 'unverified', '']]);
});

test('Y5: library records must be approved; unknown approval values are reported as unverifiable', () => {
  const draft = check(single(cleanComponents()), { library: { trim: { 51: { workflowStatusId: DRAFT, workflowStatusName: 'Draft' } } } });
  assert.deepEqual(rulesOf(draft), [['Y5', 'library-not-approved', 'warning', '']]);
  assert.equal(draft.findings[0].componentId, '51');
  assert.equal(draft.findings[0].actualName, 'Draft');
  assert.deepEqual(draft.findings[0].fixIn, ['trim']);

  const unknown = check(single(cleanComponents()), { approval: null });
  assert.deepEqual(rulesOf(unknown), [['Y5', 'approval-values-unknown', 'unverified', '']]);
  assert.deepEqual(unknown.findings[0].componentIds, ['1', '2', '50', '51']);

  // Detayda iş akışı durumu yoksa (kumaş detayı bu alanı taşımayabilir) onaysız sayılmaz.
  const noStatus = check(single(cleanComponents()), { library: { material: { 2: fabricDetail([100], { workflowStatusId: null }) } } });
  assert.deepEqual(rulesOf(noStatus), [['Y5', 'workflow-unread', 'unverified', '']]);
  assert.deepEqual(noStatus.findings[0].componentIds, ['2']);

  // Aynı kayıt iki satırda olsa da bir kez değerlendirilir; okunamayan detay ayrı bildirilir.
  const missing = check(single([...cleanComponents(), mat(2), trim(99)]));
  assert.deepEqual(rulesOf(missing), [['library', 'detail-unread', 'unverified', '']]);
  assert.equal(missing.findings[0].componentId, '99');
});

test('unknown workflow approval values: trim details are not needed and Y5 reports every library record as unverifiable', () => {
  const lib = library();
  delete lib.trim[50];
  delete lib.trim[51];
  const result = E.integrityOf(single(cleanComponents()), { library: lib, approval: {}, licence: licenceApi });
  assert.deepEqual(rulesOf(result), [['Y5', 'approval-values-unknown', 'unverified', '']]);
  assert.deepEqual(result.findings[0].componentIds, ['1', '2', '50', '51']);
});

test('libraryRequests lists only the library records a rule can use, once each, across set parts', () => {
  const unknown = E.libraryRequests(single([...cleanComponents(), mat(2), emb(70)]), { approval: {} });
  assert.deepEqual(unknown, [{ type: 'material', id: '1' }, { type: 'material', id: '2' }, { type: 'embellishment', id: '70' }]);
  const configured = E.libraryRequests(single(cleanComponents()), { approval });
  assert.deepEqual(configured.map(item => item.type + ':' + item.id), ['material:1', 'material:2', 'trim:50', 'trim:51']);
  const set = {
    plmId: '600', general: general({ isSet: true }),
    children: [
      { part: 'A', plmId: '601', bom: { status: 'full', components: [mat(1), emb(70)] } },
      { part: 'B', plmId: '602', bom: { status: 'full', components: [mat(1), mat(3)] } },
      { part: 'C', plmId: '603', bom: { status: 'missing', components: [mat(9)] } },
    ],
  };
  assert.deepEqual(E.libraryRequests(set, { approval: {} }).map(item => item.type + ':' + item.id), ['material:1', 'embellishment:70', 'material:3']);
  assert.deepEqual(E.libraryRequests({ plmId: '1' }, {}), []);
});

test('Y6: a licensed model needs approved graphics; unknown approval values are unverifiable', () => {
  const licensed = { licenseBrandId: BRAND, licenseCharacterId: 31 };
  assert.deepEqual(check(single([...cleanComponents(), emb(70)], licensed)).findings, []);
  const waiting = check(single([...cleanComponents(), emb(70)], licensed), { library: { embellishment: { 70: { workflowStatusId: APPROVED, graphicApprovalStatusId: GRAPHIC_WAIT, licenseBrandId: BRAND } } } });
  assert.deepEqual(rulesOf(waiting), [['Y6', 'graphic-not-approved', 'error', '']]);
  const unknown = check(single([...cleanComponents(), emb(70)], licensed), { approval: { libraryWorkflowIds: [APPROVED] } });
  assert.deepEqual(rulesOf(unknown), [['Y6', 'approval-values-unknown', 'unverified', '']]);
  // Lisanssız modelde grafik onayı aranmaz.
  const unlicensed = check(single([...cleanComponents(), emb(71)]), { library: { embellishment: { 71: { workflowStatusId: APPROVED, graphicApprovalStatusId: GRAPHIC_WAIT } } } });
  assert.deepEqual(unlicensed.findings, []);
});

test('Y7: a print licence brand must match the model licence brand', () => {
  const other = check(single([...cleanComponents(), emb(70)], { licenseBrandId: OTHER_BRAND, licenseCharacterId: 31 }));
  assert.deepEqual(rulesOf(other), [['Y7', 'licence-brand-mismatch', 'error', '']]);
  assert.equal(other.findings[0].expected, String(OTHER_BRAND));
  assert.equal(other.findings[0].actual, String(BRAND));
  // Lisanssız modelde lisanslı baskı da uyuşmazlıktır.
  const onUnlicensed = check(single([...cleanComponents(), emb(70)]));
  assert.deepEqual(rulesOf(onUnlicensed), [['Y7', 'licence-brand-mismatch', 'error', '']]);
  assert.equal(onUnlicensed.findings[0].expected, '');
  // Markasız baskı ya da lisanssız markalı baskı uyuşmazlık değildir; karakteri girilmemiş lisanslı model de lisanslıdır.
  assert.deepEqual(check(single([...cleanComponents(), emb(71)], { licenseBrandId: BRAND, licenseCharacterId: null })).findings, []);
  assert.deepEqual(check(single([...cleanComponents(), emb(71)]), { library: { embellishment: { 71: { workflowStatusId: APPROVED, graphicApprovalStatusId: GRAPHIC_OK, licenseBrandId: UNLICENSED } } } }).findings, []);
  // Model lisansı girilmemişse Y6 / Y7 doğrulanamaz.
  assert.deepEqual(rulesOf(check(single([...cleanComponents(), emb(70)], { licenseBrandId: null }))), [
    ['Y6', 'model-licence-unknown', 'unverified', ''],
    ['Y7', 'model-licence-unknown', 'unverified', ''],
  ]);
  // Lisans modülü verilmezse lisans kuralları uydurulmaz, doğrulanamaz.
  assert.deepEqual(rulesOf(check(single([...cleanComponents(), emb(70)]), { licence: null })), [
    ['Y6', 'licence-rule-unavailable', 'unverified', ''],
    ['Y7', 'licence-rule-unavailable', 'unverified', ''],
  ]);
  assert.equal(E.licenceKind({ licenseBrandId: BRAND }, licenceApi), 'licensed');
  assert.equal(E.licenceKind({ licenseBrandId: UNLICENSED }, licenceApi), 'unlicensed');
  assert.equal(E.licenceKind({ licenseBrandId: null }, licenceApi), 'unknown');
  assert.equal(E.licenceKind({ licenseBrandId: BRAND }, null), 'unavailable');
});

test('the engine holds no licence rule of its own', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public/plm-bom-control-engine.js'), 'utf8');
  assert.doesNotMatch(source, /\b199\b|No\s+Licen[cs]e|['"]999['"]/i);
});

test('Y8: the RFID trim in general information must be among the BOM trim rows', () => {
  assert.deepEqual(rulesOf(check(single([mat(1, { isMain: true }), mat(2), trim(51)]))), [['Y8', 'rfid-trim-missing', 'error', '']]);
  // RFID trimi girilmemişse bu kural değil ürün kartı hazırlığı bildirir.
  assert.deepEqual(check(single([mat(1, { isMain: true }), mat(2), trim(51)], { rfIdTrimId: null })).findings, []);
  // Bir Material satırının id'si RFID trimiyle aynı olsa da Trim satırı sayılmaz.
  assert.deepEqual(rulesOf(check(single([mat(1, { isMain: true }), mat(50), trim(51)]), { library: { material: { 50: fabricDetail([100]) } } })), [['Y8', 'rfid-trim-missing', 'error', '']]);
});

test('an unread BOM or general information is unverifiable, never reported as a defect', () => {
  assert.deepEqual(rulesOf(check(single([], {}, 'missing'))), [['bom', 'unread', 'unverified', '']]);
  assert.deepEqual(rulesOf(check(single([], {}, 'partial'))), [['bom', 'unread', 'unverified', '']]);
  const noGeneral = check({ plmId: '1', bom: { status: 'full', fabricFields: true, components: cleanComponents() } });
  assert.deepEqual(rulesOf(noGeneral), [['general', 'unread', 'unverified', '']]);
});

test('stored BOM rows without fabric fields: Y1–Y3 are unverifiable, never defects; local rules still run', () => {
  // Yerel BOM deposu satırı: isMain / weight / compositionTypeNames yok.
  const stored = component => { const { isMain, weight, compositionTypeNames, ...rest } = component; return rest; };
  const model = { plmId: '510', general: general({ rfIdTrimId: 52 }), bom: { status: 'full', components: [stored(mat(1)), stored(mat(2)), trim(50), trim(51)] } };
  const local = E.integrityOf(model, { library: {}, approval, licence: licenceApi });
  const byRule = local.findings.map(item => [item.rule, item.kind, item.severity]);
  assert.ok(!byRule.some(([rule]) => ['Y1', 'Y2', 'Y3'].includes(rule)), 'okunmamış alan kusur sayılmaz');
  assert.deepEqual(byRule.filter(([rule]) => rule === 'bom'), [['bom', 'fabric-fields-unread', 'unverified']]);
  // Y8 yalnız genel bilgi + Trim satırı ister: yerel veriyle çalışır.
  assert.deepEqual(byRule.filter(([rule]) => rule === 'Y8'), [['Y8', 'rfid-trim-missing', 'error']]);
  // Kütüphane ayrıntısı okunmadan Y4–Y7 karar vermez.
  assert.ok(local.findings.filter(item => item.rule === 'library').every(item => item.kind === 'detail-unread' && item.severity === 'unverified'));
  assert.equal(local.errors, 1);
  assert.equal(local.warnings, 0);
  // Ana kumaş genel bilgide boşsa bu, BOM alanı gerektirmeden kusurdur.
  const noMain = E.integrityOf({ ...model, general: general({ mainMaterialId: null, rfIdTrimId: 50 }) }, { library: {}, approval, licence: licenceApi });
  assert.deepEqual(noMain.findings.filter(item => item.rule === 'Y1').map(item => item.kind), ['general-missing']);
  // Canlı ayrıntı okununca (fabricFields: true) aynı model tam denetlenir.
  const live = check({ ...model, general: general(), bom: { status: 'full', fabricFields: true, components: cleanComponents() } });
  assert.deepEqual(live.findings, []);
});

test('Y9: set parts are checked one by one and findings carry the part label', () => {
  const set = {
    plmId: '600', label: 'Synthetic set',
    general: general({ isSet: true, mainMaterialId: null, licenseBrandId: BRAND, licenseCharacterId: 31, rfIdTrimId: 50 }),
    children: [
      { part: 'A', plmId: '601', general: general({ mainMaterialId: 1, licenseBrandId: null, rfIdTrimId: null }), bom: { status: 'full', fabricFields: true, components: [mat(1, { isMain: true }), emb(70)] } },
      { part: 'B', plmId: '602', general: general({ mainMaterialId: 2, licenseBrandId: null, rfIdTrimId: null }), bom: { status: 'full', fabricFields: true, components: [mat(1, { isMain: true }), trim(50)] } },
    ],
  };
  const result = check(set);
  // Parça B'de ana kumaş uyuşmuyor; A'nın baskısı ana modelin lisansıyla (BRAND) uyumlu; RFID trimi B'de bulunur.
  assert.deepEqual(rulesOf(result), [['Y1', 'mismatch', 'error', 'B']]);

  const otherBrand = check({ ...set, general: { ...set.general, licenseBrandId: OTHER_BRAND } });
  assert.deepEqual(rulesOf(otherBrand), [['Y7', 'licence-brand-mismatch', 'error', 'A'], ['Y1', 'mismatch', 'error', 'B']].sort((a, b) => a[3].localeCompare(b[3])));

  // RFID trimi hiçbir parçada yoksa ana modele bağlanır; bir parça okunamadıysa aranmaz.
  const noRfid = { ...set, children: [set.children[0], { ...set.children[1], bom: { status: 'full', fabricFields: true, components: [mat(2, { isMain: true })] } }] };
  assert.deepEqual(rulesOf(check(noRfid)), [['Y8', 'rfid-trim-missing', 'error', '']]);
  const unread = { ...set, children: [set.children[0], { ...set.children[1], bom: { status: 'missing', components: [] } }] };
  assert.deepEqual(rulesOf(check(unread)), [['bom', 'unread', 'unverified', 'B']]);

  // Takım olduğu bilinen ama parçaları okunamayan model.
  assert.deepEqual(rulesOf(check({ plmId: '700', general: general({ isSet: true }) })), [['Y9', 'set-children-missing', 'unverified', '']]);
});

test('analyzeIntegrity summarises per model, per rule and the approval configuration state', () => {
  const models = [
    single(cleanComponents()),
    { ...single([mat(1, { isMain: true, weight: null }), trim(51)]), plmId: '501' },
  ];
  const result = E.analyzeIntegrity(models, { library: library(), approval: { libraryWorkflowIds: [APPROVED] }, licence: licenceApi });
  assert.equal(result.summary.checkedModels, 2);
  assert.equal(result.summary.flaggedModels, 1);
  assert.deepEqual(result.summary.byRule.Y2, { error: 0, warning: 1, unverified: 0 });
  assert.deepEqual(result.summary.byRule.Y8, { error: 1, warning: 0, unverified: 0 });
  assert.deepEqual(result.approval, { libraryWorkflow: 'configured', graphic: 'unknown' });
  assert.equal(result.models.get('501').errors, 1);
  assert.equal(result.models.get('500').findings.length, 0);
});

/* ---------- Sözleşme ---------- */

test('engine and readiness modules stay pure: no network, DOM or PLM writes', () => {
  for (const file of ['public/plm-bom-control-engine.js', 'public/plm-product-card-readiness.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.doesNotMatch(source, /\bfetch\s*\(|XMLHttpRequest|require\(['"](?:https?|net)['"]\)|document\.|corenectum-api-client/i, file);
    assert.doesNotMatch(source, /\b(?:Save|Update|Delete|Insert|Create)[A-Z]\w*\s*\(/, file);
  }
});
