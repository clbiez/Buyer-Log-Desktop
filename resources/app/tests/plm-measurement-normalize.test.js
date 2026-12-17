'use strict';

/* PLM ölçü tablosu normalizasyonu — sentetik fixture (tests/fixtures/plm-measurement-synthetic.json). */
const test = require('node:test');
const assert = require('node:assert/strict');
const normalize = require('../server/lib/plm-measurement-normalize.js');
const fixture = require('./fixtures/plm-measurement-synthetic.json');

const clone = value => structuredClone(value);
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}
const styleTable = () => normalize.normalizeStyleMeasurementDetail(clone(fixture.styleDetail), { styleId: '900001' });

test('model tablosu: pomCode trim, sequence sırası ve aynı kod içindeki occurrence', () => {
  const table = styleTable();
  assert.equal(table.source, 'style');
  assert.equal(table.id, '900001');
  assert.equal(table.measurementId, '50001');
  assert.deepEqual(table.poms.map(pom => [pom.code, pom.occurrence]), [['A01', 1], ['B01', 1], ['PRT01', 1], ['PRT01', 2], ['C01', 1]]);
  assert.deepEqual(table.poms.map(pom => pom.key), ['smp:80001', 'smp:80002', 'smp:80003', 'smp:80004', 'smp:80005']);
  assert.equal(table.poms[2].description, 'Front print from HPS');
  assert.equal(table.poms[3].description, 'Back print from CB');
});

test('model tablosu: baz beden baseProductSizeId ile bulunur (kod null gelir)', () => {
  const table = styleTable();
  assert.equal(table.baseSizeCode, '9-10Y');
  assert.ok(!table.warnings.includes('baseSizeUnknown'));
});

test('model tablosu: pasif beden ve yalnız silinmiş hücrelerde kalan beden gizlenir', () => {
  const table = styleTable();
  assert.equal(table.hasPassiveSizes, true);
  assert.deepEqual(table.sizeCodes, ['5-6Y', '7-8Y', '9-10Y', '11-12Y', '13-14Y']);
  const chest = table.poms.find(pom => pom.code === 'B01');
  assert.equal(chest.values['15-16Y'], undefined, 'pasif beden değeri alınmaz');
  assert.equal(chest.values['17-18Y'], undefined, 'silinmiş hücre alınmaz');
  const sleeve = table.poms.find(pom => pom.code === 'C01');
  assert.equal(sleeve.values['13-14Y'], undefined, 'bu POM için silinmiş hücre boş kalır');
  assert.ok(table.sizeCodes.includes('13-14Y'), 'başka POM\'da canlı olan beden listede kalır');
});

test('model tablosu: null gradeRule, grade adımı, tolerans büyüklüğü ve virgüllü sayı', () => {
  const table = styleTable();
  const length = table.poms.find(pom => pom.code === 'A01');
  assert.equal(length.gradeRule, null);
  assert.equal(length.values['9-10Y'].value, 46);
  assert.equal(length.values['9-10Y'].grade, null);
  const chest = table.poms.find(pom => pom.code === 'B01');
  assert.deepEqual(chest.gradeRule, { id: '11', name: 'GR-A' });
  assert.deepEqual(chest.tolerance, { minus: 1, plus: 1 });
  assert.deepEqual(chest.values['5-6Y'], { value: 34, grade: -2 });
  assert.deepEqual(chest.values['9-10Y'], { value: 38, grade: 38 });
  assert.deepEqual(chest.part, { id: '1', name: 'Body' });
});

test('model tablosu: kodsuz POM alınmaz ve uyarı yazılır; girdi değişmez', () => {
  const input = deepFreeze(clone(fixture.styleDetail));
  const table = normalize.normalizeStyleMeasurementDetail(input);
  assert.ok(table.warnings.includes('pomWithoutCode'));
  assert.equal(table.poms.some(pom => pom.name === 'Code-less row'), false);
});

test('düz dizi sizeColumns kod sayılır; yalnız bilinen id ise koda çevrilir', () => {
  const copied = normalize.normalizeStyleMeasurementDetail(clone(fixture.copiedFromDetail));
  assert.deepEqual(copied.sizeCodes, ['5-6Y', '7-8Y', '9-10Y', '11-12Y', '13-14Y']);
  assert.equal(copied.baseSizeCode, '7-8Y');
  const byId = clone(fixture.copiedFromDetail);
  byId.data.coreNectumResultData.sizeColumns = [105, 104, 103, 102, 101];
  assert.deepEqual(normalize.normalizeStyleMeasurementDetail(byId).sizeCodes, ['13-14Y', '11-12Y', '9-10Y', '7-8Y', '5-6Y']);
  const numericCodes = clone(fixture.copiedFromDetail);
  for (const pom of numericCodes.data.coreNectumResultData.poms) {
    pom.sizeValues.forEach((cell, index) => { cell.productSizeCode = String(34 + index * 2); cell.productSizeId = 101 + index; });
  }
  numericCodes.data.coreNectumResultData.sizeColumns = ['34', '36', '38', '40', '42'];
  numericCodes.data.coreNectumResultData.baseProductSizeId = 103;
  const numericTable = normalize.normalizeStyleMeasurementDetail(numericCodes);
  assert.deepEqual(numericTable.sizeCodes, ['34', '36', '38', '40', '42'], 'sayısal beden kodu id sanılmaz');
  assert.equal(numericTable.baseSizeCode, '38');
});

test('baz beden bulunamazsa bilgi yanıtının kodu yedek olur; o da yoksa uyarı', () => {
  const payload = clone(fixture.styleDetail);
  delete payload.data.coreNectumResultData.baseProductSizeId;
  assert.equal(normalize.normalizeStyleMeasurementDetail(payload, { baseSizeCode: '9-10Y' }).baseSizeCode, '9-10Y');
  const unknown = normalize.normalizeStyleMeasurementDetail(payload);
  assert.equal(unknown.baseSizeCode, '');
  assert.ok(unknown.warnings.includes('baseSizeUnknown'));
});

test('boş ölçü ile tanınmayan yanıt ayrılır', () => {
  const empty = normalize.normalizeStyleMeasurementDetail({ data: { coreNectumResultData: { poms: [] } } });
  assert.deepEqual(empty.poms, []);
  assert.ok(empty.warnings.includes('noPoms'));
  assert.ok(!empty.warnings.includes('unexpectedShape'));
  for (const payload of [null, {}, { data: {} }, { data: { coreNectumResultData: 'x' } }]) {
    const table = normalize.normalizeStyleMeasurementDetail(payload);
    assert.deepEqual(table.poms, []);
    assert.ok(table.warnings.includes('unexpectedShape'), JSON.stringify(payload));
  }
  assert.ok(normalize.normalizeStyleMeasurementDetail({ data: { coreNectumResultData: { poms: {} } } }).warnings.includes('unexpectedShape'));
});

test('bilgi yanıtı: başlık alanları, d.M.yyyy tarihleri ve kişi adı alınmaması', () => {
  const info = normalize.normalizeStyleMeasurementInformation(clone(fixture.styleInformation));
  assert.deepEqual(info, {
    styleMeasurementId: '50001',
    baseSize: { id: '103', code: '9-10Y' },
    sizeRange: { id: '21', name: 'KIDS 5-14' },
    fit3d: 'Regular',
    blockFit: { id: '7001', name: 'SYN-BLOCK-TEE' },
    technicalMeetingNotes: 'Sentetik teknik toplantı notu.',
    modelRiskNote: 'Sentetik risk notu.',
    createdDate: '2026-03-07',
    modifiedDate: '2026-12-31',
    latestRevisionNumber: 3,
    basedOnRevisionNumber: 2,
  });
  assert.doesNotMatch(JSON.stringify(info), /SYNTHETIC PERSON/);
  assert.equal(normalize.normalizeStyleMeasurementInformation({}), null);
});

test('d.M.yyyy ayrıştırma geçersiz tarihi reddeder', () => {
  assert.equal(normalize.parseDmy('1.1.2026'), '2026-01-01');
  assert.equal(normalize.parseDmy('05.11.2026 14:30'), '2026-11-05');
  assert.equal(normalize.parseDmy('31.2.2026'), null);
  assert.equal(normalize.parseDmy('2026-01-01'), null);
  assert.equal(normalize.parseDmy(''), null);
  assert.equal(normalize.parseDmy(null), null);
});

test('blok kalıp: baz beden bilgi yanıtından, criticalPom ve tolerancePlus/Minus', () => {
  const info = normalize.normalizePatternMeasurementInformation(clone(fixture.patternInformation));
  assert.deepEqual(info, { patternId: '7001', sizeRange: { id: '21', name: 'KIDS 5-14' }, baseSize: { id: '103', code: '9-10Y' } });
  const table = normalize.normalizePatternMeasurementDetail(clone(fixture.patternDetail), { patternId: 7001, baseSizeCode: info.baseSize.code });
  assert.equal(table.source, 'pattern');
  assert.equal(table.id, '7001');
  assert.equal(table.baseSizeCode, '9-10Y');
  assert.deepEqual(table.sizeCodes, ['5-6Y', '7-8Y', '9-10Y', '11-12Y', '13-14Y']);
  assert.deepEqual(table.poms.map(pom => [pom.key, pom.critical]), [['A01#1', false], ['B01#1', true], ['C01#1', true]]);
  const chest = table.poms[1];
  assert.equal(chest.code, 'B01');
  assert.deepEqual(chest.tolerance, { minus: 0.5, plus: 0.5 });
  assert.equal(chest.description, '1 cm below armhole');
  const withoutBase = normalize.normalizePatternMeasurementDetail(clone(fixture.patternDetail));
  assert.ok(withoutBase.warnings.includes('baseSizeUnknown'));
});

test('kalıp bilgi yanıtı sizeRange nesnesi ya da metni olabilir', () => {
  const nested = normalize.normalizePatternMeasurementInformation({ data: { coreNectumResultData: { patternId: 5, sizeRange: { id: 9, name: 'ADULT' }, baseProductSizeCode: 'M' } } });
  assert.deepEqual(nested.sizeRange, { id: '9', name: 'ADULT' });
  assert.equal(nested.baseSize.code, 'M');
  const plain = normalize.normalizePatternMeasurementInformation({ data: { coreNectumResultData: { sizeRange: 'ADULT S-XL' } } });
  assert.deepEqual(plain.sizeRange, { id: '', name: 'ADULT S-XL' });
});

test('WhereUsed (şema varsayımı): styleId zorunlu, tekilleştirme ve sayfalama', () => {
  const page = normalize.normalizePatternWhereUsed(clone(fixture.patternWhereUsed));
  assert.equal(page.recognized, true);
  assert.equal(page.total, 3);
  assert.equal(page.rawCount, 4);
  assert.deepEqual(page.items, [
    { styleId: '900001', plmCode: '1000001', styleName: 'SYNTHETIC STYLE A', season: 'S27' },
    { styleId: '900002', plmCode: '1000002', styleName: 'SYNTHETIC STYLE B', season: 'S27' },
  ]);
  assert.equal(normalize.whereUsedHasMore(page, 1, 50), false);
  assert.equal(normalize.whereUsedHasMore(page, 1, 2), true, 'toplam biliniyorsa ona bakılır');
});

test('WhereUsed savunmacı okuma: dizi kök, farklı liste anahtarları, iç içe style, tanınmayan şekil', () => {
  const asArray = normalize.normalizePatternWhereUsed({ data: { coreNectumResultData: [{ styleId: 1 }, { styleId: 2 }] } });
  assert.deepEqual(asArray.items.map(item => item.styleId), ['1', '2']);
  assert.equal(asArray.total, null);
  assert.equal(normalize.whereUsedHasMore(asArray, 1, 2), true, 'toplam yoksa dolu sayfa devam demektir');
  assert.equal(normalize.whereUsedHasMore(asArray, 1, 3), false);
  for (const key of normalize.WHERE_USED_LIST_KEYS) {
    const page = normalize.normalizePatternWhereUsed({ data: { coreNectumResultData: { [key]: [{ styleId: 7 }], totalRecordCount: 1 } } });
    assert.deepEqual(page.items.map(item => item.styleId), ['7'], key);
    assert.equal(page.total, 1);
  }
  const nested = normalize.normalizePatternWhereUsed({ data: { coreNectumResultData: { items: [{ style: { styleId: 8, plmCode: 99, styleName: 'S' } }] } } });
  assert.deepEqual(nested.items, [{ styleId: '8', plmCode: '99', styleName: 'S', season: '' }]);
  const onlyId = normalize.normalizePatternWhereUsed({ data: { coreNectumResultData: { items: [{ id: 3, styleName: 'X' }] } } });
  assert.deepEqual(onlyId.items, [], 'genel id styleId sayılmaz');
  const unknown = normalize.normalizePatternWhereUsed({ data: { coreNectumResultData: { something: 1 } } });
  assert.equal(unknown.recognized, false);
  assert.equal(normalize.whereUsedHasMore(unknown, 1, 50), false);
  assert.equal(normalize.normalizePatternWhereUsed(null).recognized, false);
});
