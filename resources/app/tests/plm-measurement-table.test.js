'use strict';

/* PLM ölçü tablosu adaptörü (server/lib/plm-measurement-table.js).
   Ham sentetik yanıtlar (tests/fixtures/plm-measurement-synthetic.json) önce
   temel katmanın normalize edicilerinden geçer; adaptör yalnız onların çıktısını görür. */
const test = require('node:test');
const assert = require('node:assert/strict');
const table = require('../server/lib/plm-measurement-table.js');
const { normalizers: N } = require('../server/lib/plm').fetchers;
const fixture = require('./fixtures/plm-measurement-synthetic.json');

const core = name => structuredClone(fixture[name].data.coreNectumResultData);
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}
const styleDetail = () => N.measurementDetail(core('styleDetail'));
const styleTable = () => table.styleTable(styleDetail(), { styleId: 900001 });

test('model tablosu: temel çıktısından, sequence sırası ve aynı kod içindeki occurrence', () => {
  const t = styleTable();
  assert.equal(t.source, 'style');
  assert.equal(t.id, '900001');
  assert.equal(t.measurementId, '50001');
  assert.equal(t.unit, 'cm');
  assert.deepEqual(t.poms.map(pom => [pom.code, pom.occurrence]), [['A01', 1], ['B01', 1], ['PRT01', 1], ['PRT01', 2], ['C01', 1]]);
  assert.deepEqual(t.poms.map(pom => pom.key), ['smp:80001', 'smp:80002', 'smp:80003', 'smp:80004', 'smp:80005']);
  assert.equal(t.poms[2].description, 'Front print from HPS');
  assert.equal(t.poms[3].description, 'Back print from CB');
});

test('model tablosu: baz beden temel katmanın çözdüğü koddur', () => {
  const t = styleTable();
  assert.equal(t.baseSizeCode, '9-10Y');
  assert.ok(!t.warnings.includes('baseSizeUnknown'));
});

test('model tablosu: pasif beden ve yalnız silinmiş hücrelerde kalan beden gizlenir', () => {
  const t = styleTable();
  assert.equal(t.hasPassiveSizes, true);
  assert.deepEqual(t.sizeCodes, ['5-6Y', '7-8Y', '9-10Y', '11-12Y', '13-14Y']);
  const chest = t.poms.find(pom => pom.code === 'B01');
  assert.equal(chest.values['15-16Y'], undefined, 'pasif beden değeri alınmaz');
  assert.equal(chest.values['17-18Y'], undefined, 'silinmiş hücre alınmaz');
  const sleeve = t.poms.find(pom => pom.code === 'C01');
  assert.equal(sleeve.values['13-14Y'], undefined, 'bu POM için silinmiş hücre boş kalır');
  assert.ok(t.sizeCodes.includes('13-14Y'), 'başka POM\'da canlı olan beden listede kalır');
  const flagged = styleDetail();
  flagged.passiveProductSizeIds = [];
  flagged.sizeColumns.find(column => column.productSizeCode === '15-16Y').isPassive = true;
  assert.ok(!table.styleTable(flagged).sizeCodes.includes('15-16Y'), 'sütundaki isPassive da gizler');
});

test('model tablosu: null gradeRule, grade adımı, tolerans büyüklüğü ve virgüllü sayı', () => {
  const t = styleTable();
  const length = t.poms.find(pom => pom.code === 'A01');
  assert.equal(length.gradeRule, null);
  assert.equal(length.values['9-10Y'].value, 46, '"46,0" temel katmanda sayı olur');
  assert.equal(length.values['9-10Y'].grade, null);
  const chest = t.poms.find(pom => pom.code === 'B01');
  assert.deepEqual(chest.gradeRule, { id: '11', name: 'GR-A' });
  assert.deepEqual(chest.tolerance, { minus: 1, plus: 1 }, 'eksi tolerans negatif yazılsa da büyüklük');
  assert.deepEqual(chest.values['5-6Y'], { value: 34, grade: -2 });
  assert.deepEqual(chest.values['9-10Y'], { value: 38, grade: 38 });
  assert.deepEqual(chest.part, { id: '1', name: 'Body' });
});

test('model tablosu: kodsuz POM alınmaz ve uyarı yazılır; girdi değişmez', () => {
  const detail = deepFreeze(styleDetail());
  const t = table.styleTable(detail);
  assert.ok(t.warnings.includes('pomWithoutCode'));
  assert.equal(t.poms.some(pom => pom.name === 'Code-less row'), false);
});

test('düz dizi sizeColumns kod sayılır; yalnız bilinen id ise koda çevrilir; sayısal beden kodu korunur', () => {
  const copied = table.styleTable(N.measurementDetail(core('copiedFromDetail')));
  assert.deepEqual(copied.sizeCodes, ['5-6Y', '7-8Y', '9-10Y', '11-12Y', '13-14Y']);
  assert.equal(copied.baseSizeCode, '7-8Y');
  const byId = core('copiedFromDetail');
  byId.sizeColumns = [105, 104, 103, 102, 101];
  assert.deepEqual(table.styleTable(N.measurementDetail(byId)).sizeCodes, ['13-14Y', '11-12Y', '9-10Y', '7-8Y', '5-6Y']);
  const numeric = core('copiedFromDetail');
  for (const pom of numeric.poms) {
    pom.sizeValues.forEach((cell, index) => { cell.productSizeCode = String(34 + index * 2); cell.productSizeId = 101 + index; });
  }
  numeric.sizeColumns = ['34', '36', '38', '40', '42'];
  numeric.baseProductSizeId = 103;
  const numericTable = table.styleTable(N.measurementDetail(numeric));
  assert.deepEqual(numericTable.sizeCodes, ['34', '36', '38', '40', '42'], 'sayısal beden kodu id sanılmaz');
  assert.equal(numericTable.baseSizeCode, '38');
});

test('baz beden bulunamazsa bilgi yanıtının kodu yedek olur; o da yoksa uyarı', () => {
  const raw = core('styleDetail');
  delete raw.baseProductSizeId;
  const detail = N.measurementDetail(raw);
  assert.equal(table.styleTable(detail, { baseSizeCode: '9-10Y' }).baseSizeCode, '9-10Y');
  const unknown = table.styleTable(detail);
  assert.equal(unknown.baseSizeCode, '');
  assert.ok(unknown.warnings.includes('baseSizeUnknown'));
});

test('boş ölçü ile tanınmayan girdi ayrılır', () => {
  const empty = table.styleTable(N.measurementDetail({ poms: [] }));
  assert.deepEqual(empty.poms, []);
  assert.ok(empty.warnings.includes('noPoms'));
  assert.ok(!empty.warnings.includes('unexpectedShape'));
  for (const input of [null, undefined, 'x', [], { poms: {} }]) {
    const t = table.styleTable(input);
    assert.deepEqual(t.poms, []);
    assert.deepEqual(t.warnings, ['unexpectedShape'], JSON.stringify(input));
  }
});

test('başlık: temel ölçü bilgisinden beyaz liste; ISO tarih; kişi adı yok', () => {
  const header = table.measurementHeader(N.measurementInfo(core('styleInformation')));
  assert.deepEqual(header, {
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
  assert.doesNotMatch(JSON.stringify(header), /SYNTHETIC PERSON/);
  assert.equal(table.measurementHeader(null), null);
});

test('blok kalıp: baz beden bilgi yanıtından, criticalPom ve tolerancePlus/Minus', () => {
  const header = table.patternHeader(N.patternMeasurementInfo(core('patternInformation')), 7001);
  assert.deepEqual(header, { patternId: '7001', sizeRange: { id: '21', name: 'KIDS 5-14' }, baseSize: { id: '103', code: '9-10Y' } });
  const t = table.patternTable(N.patternMeasurementDetail(core('patternDetail')), { patternId: 7001, baseSizeCode: header.baseSize.code });
  assert.equal(t.source, 'pattern');
  assert.equal(t.id, '7001');
  assert.equal(t.baseSizeCode, '9-10Y');
  assert.deepEqual(t.sizeCodes, ['5-6Y', '7-8Y', '9-10Y', '11-12Y', '13-14Y']);
  assert.deepEqual(t.poms.map(pom => [pom.key, pom.critical]), [['A01#1', false], ['B01#1', true], ['C01#1', true]]);
  const chest = t.poms[1];
  assert.equal(chest.code, 'B01');
  assert.deepEqual(chest.tolerance, { minus: 0.5, plus: 0.5 });
  assert.equal(chest.description, '1 cm below armhole');
  assert.ok(table.patternTable(N.patternMeasurementDetail(core('patternDetail'))).warnings.includes('baseSizeUnknown'));
});

test('WhereUsed (şema varsayımı): tekilleştirme, styleId ya da plmCode, sayfalama', () => {
  const result = N.patternWhereUsed(core('patternWhereUsed'));
  const page = table.whereUsedPage(result, 1, 50);
  assert.equal(page.total, 3);
  assert.equal(page.hasMore, false);
  assert.deepEqual(page.items, [
    { styleId: '900001', plmCode: '1000001', styleName: 'SYNTHETIC STYLE A', season: 'S27', workflowStatus: '' },
    { styleId: '900002', plmCode: '1000002', styleName: 'SYNTHETIC STYLE B', season: 'S27', workflowStatus: '' },
  ]);
  assert.equal(table.whereUsedPage(result, 1, 2).hasMore, true, 'toplam biliniyorsa ona bakılır');
  const noTotal = { totalCount: null, rows: [{ styleId: 1 }, { plmCode: '22' }] };
  assert.deepEqual(table.whereUsedPage(noTotal, 1, 2).items.map(item => [item.styleId, item.plmCode]), [['1', ''], ['', '22']]);
  assert.equal(table.whereUsedPage(noTotal, 1, 2).hasMore, true, 'toplam yoksa dolu sayfa devam demektir');
  assert.equal(table.whereUsedPage(noTotal, 1, 3).hasMore, false);
  assert.deepEqual(table.whereUsedPage(null, 1, 50), { items: [], total: null, pageNumber: 1, pageSize: 50, hasMore: false });
});

test('tek ölçü normalizer\'ı: sarfiyat çizelgesi temel + ortak adaptörden gelir; nesne sütun ve pasif beden sızmaz', () => {
  const fabric = require('../server/lib/corenectum-measurement-api.js');
  const source = require('node:fs').readFileSync(require.resolve('../server/lib/corenectum-measurement-api.js'), 'utf8');
  assert.match(source, /require\('\.\/plm\/plm-fetchers'\)/);
  assert.match(source, /require\('\.\/plm-measurement-table'\)/);
  assert.doesNotMatch(source, /sizeValues|styleMeasurementSizeIsDeleted/, 'yanıt hücreleri ikinci kez çözülmez');

  const result = fabric.normalizeMeasurement(fixture.styleDetail);
  assert.equal(result.ok, true);
  const expected = styleTable();
  assert.equal(result.chart.baseSize, expected.baseSizeCode);
  assert.deepEqual(result.chart.sizes, expected.sizeCodes, 'pasif ve yalnız silinmiş bedenler yok');
  assert.ok(!result.chart.sizes.some(size => /object/i.test(size)), 'nesne biçimli sizeColumns kod olarak okunur');
  assert.deepEqual(result.chart.poms.map(pom => [pom.key, pom.code]), expected.poms.map(pom => [pom.key.replace(/^smp:/, ''), pom.code]));
  const a01 = result.chart.poms.find(pom => pom.code === 'A01');
  assert.deepEqual(a01.values, Object.fromEntries(Object.entries(expected.poms.find(pom => pom.code === 'A01').values).map(([size, cell]) => [size, cell.value])));
  assert.deepEqual(fabric.normalizeMeasurement({ data: { coreNectumResultData: { poms: [] } } }), { ok: false, error: 'noMeasurement' });
});
