'use strict';

/* PLM ürün kartı hazırlığı: sentetik alan değerleri; gerçek model verisi yok. */
const test = require('node:test');
const assert = require('node:assert/strict');

const R = require('../public/plm-product-card-readiness.js');

const complete = (extra = {}) => ({
  rfIdTypeId: 3, rfIdTrimId: 50, productMainDefinitionId: 12, licenseCharacterId: null,
  ceSignId: 1, rfIdFeatureIds: [2], washInformationId: 7, labelSilhouetteValueId: 4,
  isHasSideSeams: false, isHasWaistBandOrBelt: true, isMetalDetectorExempt: false,
  productMainDefinitionStatusId: 2, blockFitId: 9, fitThreeDimensionValueId: 5, ipStateId: 4,
  ...extra,
});
const statusOf = (result, id) => result.items.find(item => item.id === id).status;

test('stage order comes from the name prefix, not from the lookup id', () => {
  const lookup = [
    { id: 14, name: '5-Approved / Create Product Card' },
    { id: 10, name: '4- Ready to Handover' },
    { id: 13, name: '1- In Design Process' },
    { id: 11, name: '3- Measurement Table Ready' },
    { id: 12, name: '2- Design Done' },
  ];
  assert.deepEqual(R.sortStages(lookup).map(item => item.id), [13, 12, 11, 10, 14]);
  assert.equal(R.stageNumber('5-Approved / Create Product Card'), 5);
  assert.equal(R.stageNumber(' 1- In Design Process'), 1);
  assert.equal(R.stageNumber('Approved'), null);
});

test('the list is shown before stage 5 and when the stage is unknown, hidden from stage 5 on', () => {
  assert.equal(R.evaluate(complete(), { stageName: '4- Ready to Handover' }).visible, true);
  assert.equal(R.evaluate(complete(), { stageName: '5-Approved / Create Product Card' }).visible, false);
  const unknown = R.evaluate(complete(), {});
  assert.equal(unknown.visible, true);
  assert.equal(unknown.stage.known, false);
});

test('a complete card is ready and lists nothing', () => {
  const result = R.evaluate(complete(), { stageName: '3- Measurement Table Ready', licensed: false });
  assert.equal(result.ready, true);
  assert.equal(result.blocking, 0);
  assert.deepEqual(result.bySection, []);
  assert.equal(statusOf(result, 'licenseCharacterId'), 'notRequired');
});

test('yes/no questions: null is missing, false is a valid answer', () => {
  const result = R.evaluate(complete({ isHasSideSeams: null, isHasWaistBandOrBelt: false, isMetalDetectorExempt: undefined }));
  assert.equal(statusOf(result, 'isHasSideSeams'), 'missing');
  assert.equal(statusOf(result, 'isHasWaistBandOrBelt'), 'ok');
  assert.equal(statusOf(result, 'isMetalDetectorExempt'), 'missing');
  assert.equal(result.ready, false);
  assert.equal(result.blocking, 2);
});

test('lookup fields: any chosen value counts (No CE Marking included); empty, 0 and empty lists are missing', () => {
  assert.equal(statusOf(R.evaluate(complete({ ceSignId: { id: 1, name: 'No CE Marking' } })), 'ceSignId'), 'ok');
  assert.equal(statusOf(R.evaluate(complete({ ceSignId: null })), 'ceSignId'), 'missing');
  assert.equal(statusOf(R.evaluate(complete({ washInformationId: 0 })), 'washInformationId'), 'missing');
  assert.equal(statusOf(R.evaluate(complete({ rfIdFeatureIds: [] })), 'rfIdFeatureIds'), 'missing');
  assert.equal(statusOf(R.evaluate(complete({ rfIdFeatureIds: null })), 'rfIdFeatureIds'), 'missing');
});

test('product main definition status accepts only Approved (2) and Approved via list (4)', () => {
  assert.equal(statusOf(R.evaluate(complete({ productMainDefinitionStatusId: 4 })), 'productMainDefinitionStatusId'), 'ok');
  assert.equal(statusOf(R.evaluate(complete({ productMainDefinitionStatusId: { id: 2, name: '' } })), 'productMainDefinitionStatusId'), 'ok');
  const rejected = R.evaluate(complete({ productMainDefinitionStatusId: 3, productMainDefinitionDescription: ' synthetic reason ' }));
  const item = rejected.items.find(entry => entry.id === 'productMainDefinitionStatusId');
  assert.equal(item.status, 'notApproved');
  assert.equal(item.reason, 'synthetic reason');
  assert.equal(statusOf(R.evaluate(complete({ productMainDefinitionStatusId: 1 })), 'productMainDefinitionStatusId'), 'notApproved');
  assert.equal(statusOf(R.evaluate(complete({ productMainDefinitionStatusId: 5 })), 'productMainDefinitionStatusId'), 'unrecognized');
  assert.equal(statusOf(R.evaluate(complete({ productMainDefinitionStatusId: null })), 'productMainDefinitionStatusId'), 'missing');
});

test('IP status must be IP4-Approved (4)', () => {
  assert.equal(statusOf(R.evaluate(complete({ ipStateId: 3 })), 'ipStateId'), 'notApproved');
  assert.equal(statusOf(R.evaluate(complete({ ipStateId: 7 })), 'ipStateId'), 'unrecognized');
  assert.equal(statusOf(R.evaluate(complete({ ipStateId: null })), 'ipStateId'), 'missing');
});

test('license character is required only for licensed models; unknown licence is unverifiable', () => {
  assert.equal(statusOf(R.evaluate(complete(), { licensed: true }), 'licenseCharacterId'), 'missing');
  assert.equal(statusOf(R.evaluate(complete({ licenseCharacterId: 31 }), { licensed: true }), 'licenseCharacterId'), 'ok');
  assert.equal(statusOf(R.evaluate(complete(), { licensed: false }), 'licenseCharacterId'), 'notRequired');
  const unknown = R.evaluate(complete());
  assert.equal(statusOf(unknown, 'licenseCharacterId'), 'unverified');
  assert.equal(unknown.ready, false);
  assert.equal(unknown.blocking, 0);
  assert.equal(unknown.unverified, 1);
});

test('fields of a PLM section that could not be read are unverifiable, not missing', () => {
  const result = R.evaluate(complete({ ceSignId: null, ipStateId: null }), { licensed: false, unreadSources: ['other'] });
  assert.equal(statusOf(result, 'ceSignId'), 'unverified');
  assert.equal(statusOf(result, 'washInformationId'), 'unverified');
  assert.equal(statusOf(result, 'ipStateId'), 'missing');
  assert.equal(result.ready, false);
  assert.deepEqual(R.SECTION_SOURCE, { general: 'general', extra: 'other', measurement: 'size', fmh: 'fmh' });
});

test('the readiness module holds no licence rule of its own', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public/plm-product-card-readiness.js'), 'utf8');
  assert.doesNotMatch(source, /\b199\b|licenseBrandId|licenceState/);
});

test('missing fields are grouped by PLM section in tab order with the PLM screen label', () => {
  const result = R.evaluate(complete({ ipStateId: null, blockFitId: null, ceSignId: null, rfIdTypeId: null }), { licensed: false });
  assert.deepEqual(result.bySection.map(group => group.section), ['general', 'extra', 'measurement', 'fmh']);
  assert.deepEqual(result.bySection.map(group => group.items.map(item => item.label)), [['RFID Type'], ['CE Marking'], ['Block Fit'], ['IP Status']]);
  assert.deepEqual(result.bySection[3].label, { tr: 'FMH Information', en: 'FMH Information' });
});

test('the default required list is the single source and can be narrowed or replaced', () => {
  const expected = {
    general: ['rfIdTypeId', 'rfIdTrimId', 'productMainDefinitionId', 'licenseCharacterId'],
    extra: ['ceSignId', 'rfIdFeatureIds', 'washInformationId', 'labelSilhouetteValueId', 'isHasSideSeams', 'isHasWaistBandOrBelt', 'isMetalDetectorExempt', 'productMainDefinitionStatusId'],
    measurement: ['blockFitId', 'fitThreeDimensionValueId'],
    fmh: ['ipStateId'],
  };
  for (const [section, ids] of Object.entries(expected)) {
    assert.deepEqual(R.DEFAULT_REQUIRED_FIELDS.filter(item => item.section === section).map(item => item.id), ids);
  }
  assert.ok(Object.isFrozen(R.DEFAULT_REQUIRED_FIELDS) && Object.isFrozen(R.DEFAULT_REQUIRED_FIELDS[0]));
  const narrowed = R.evaluate({}, { requiredFields: ['ceSignId', 'unknownField'] });
  assert.deepEqual(narrowed.items.map(item => item.id), ['ceSignId']);
  const custom = R.evaluate({ seasonId: 4 }, { requiredFields: [{ id: 'seasonId', section: 'general', label: 'Season', check: 'filled' }, { id: 'bad', section: 'nowhere', check: 'filled' }] });
  assert.deepEqual(custom.items.map(item => [item.id, item.status]), [['seasonId', 'ok']]);
});

test('every status text has Turkish and English', () => {
  for (const [key, text] of Object.entries(R.STATUS_TEXT)) {
    assert.ok(text.tr && text.en, key);
  }
});

/* Model kartı (veri katmanı loadStyleCard çıktısı) → hazırlık listesi. */
function cardOf(fields, extra = {}) {
  const general = {}, other = {}, size = {}, fmh = {};
  for (const def of R.resolveFields()) {
    const target = { general, other, size, fmh }[def.source];
    if (Object.prototype.hasOwnProperty.call(fields, def.id)) target[def.id] = fields[def.id];
  }
  other.productMainDefinitionDescription = fields.productMainDefinitionDescription;
  return {
    general: { ...general, workflowStatusName: '3-Fixture Stage' },
    model: { workFlowStatusName: 'ignored when general has a stage' },
    other, size, fmh, errors: {},
    license: { status: 'unlicensed' },
    ...extra,
  };
}

test('fromCard reads each field from its own PLM section, the stage and the licence from the card', () => {
  const ready = R.fromCard(cardOf(complete()));
  assert.equal(ready.stage.number, 3);
  assert.equal(ready.visible, true);
  assert.equal(ready.ready, true);
  assert.equal(ready.licensed, false);

  // Aynı ad başka bölümde dolu olsa da alan yalnız kendi bölümünden okunur.
  const misplaced = cardOf(complete({ blockFitId: null }));
  misplaced.general.blockFitId = 77;
  assert.equal(statusOf(R.fromCard(misplaced), 'blockFitId'), 'missing');

  // Okunamayan bölüm (card.errors ya da null) doğrulanamadı; lisans durumu karttan.
  const partial = R.fromCard(cardOf(complete(), { size: null, errors: { fmh: { code: 'X' } }, license: { status: 'needs-character' } }));
  assert.equal(statusOf(partial, 'blockFitId'), 'unverified');
  assert.equal(statusOf(partial, 'ipStateId'), 'unverified');
  assert.equal(partial.licensed, true);
  assert.equal(R.fromCard(cardOf(complete(), { license: { status: 'missing' } })).licensed, null);

  // Aşama genel bilgide yoksa model bilgisinden; ikisi de yoksa bilinmiyor (liste görünür).
  const fromModel = cardOf(complete());
  delete fromModel.general.workflowStatusName;
  fromModel.model = { workFlowStatusName: '5-Approved / Create Product Card' };
  assert.equal(R.fromCard(fromModel).visible, false);
  assert.equal(R.fromCard(null).stage.known, false);

  // Onaylanmamış ana tanımın gerekçesi kendi bölümünden gelir.
  const rejected = R.fromCard(cardOf(complete({ productMainDefinitionStatusId: 3, productMainDefinitionDescription: 'Fixture reason' })));
  const item = rejected.items.find(entry => entry.id === 'productMainDefinitionStatusId');
  assert.deepEqual([item.status, item.reason], ['notApproved', 'Fixture reason']);
});
