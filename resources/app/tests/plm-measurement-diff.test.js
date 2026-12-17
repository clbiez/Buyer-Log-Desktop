'use strict';

/* PLM ölçü fark modülü (public/plm-measurement-diff.js) — saf birim testleri.
   Tablolar sentetiktir; uçtan uca senaryolar tests/fixtures/plm-measurement-synthetic.json'u kullanır. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { diffMeasurementTables, alignMany, DEFAULT_THRESHOLD } = require('../public/plm-measurement-diff.js');
const measurementTable = require('../server/lib/plm-measurement-table.js');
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
/* pom: [code, { beden: değer }, { tolerance, critical, grade, name }] */
function table(baseSizeCode, sizeCodes, poms, source = 'style') {
  return deepFreeze({
    source,
    id: '',
    baseSizeCode,
    sizeCodes,
    poms: poms.map(([code, values, extra = {}]) => ({
      code,
      name: extra.name || code,
      critical: extra.critical === true,
      gradeRule: extra.gradeRule === undefined ? null : extra.gradeRule,
      tolerance: extra.tolerance || { minus: 1, plus: 1 },
      values: Object.fromEntries(Object.entries(values).map(([size, value]) => [size, { value, grade: extra.grade ? extra.grade[size] ?? null : null }])),
    })),
  });
}
const SIZES = ['S', 'M', 'L'];
const rowOf = (diff, key) => diff.rows.find(row => row.key === key);

test('aynı tablolar: fark yok, tüm satırlar eşleşir, sonuç deterministik ve girdi değişmez', () => {
  const a = table('M', SIZES, [['A01', { S: 40, M: 42, L: 44 }], ['B01', { S: 30, M: 31, L: 32 }]]);
  const b = table('M', SIZES, [['A01', { S: 40, M: 42, L: 44 }], ['B01', { S: 30, M: 31, L: 32 }]]);
  const diff = diffMeasurementTables(a, b);
  assert.equal(diff.threshold, DEFAULT_THRESHOLD);
  assert.equal(diff.toleranceSource, 'reference');
  assert.deepEqual(diff.rows.map(row => [row.key, row.status, row.ambiguous]), [['A01#1', 'matched', false], ['B01#1', 'matched', false]]);
  assert.equal(diff.summary.matched, 2);
  assert.equal(diff.summary.cellsCompared, 6);
  assert.equal(diff.summary.changedCells, 0);
  assert.equal(diff.summary.overThresholdCells, 0);
  assert.equal(rowOf(diff, 'A01#1').cells.M.status, 'same');
  assert.equal(rowOf(diff, 'A01#1').maxAbsDelta, 0);
  assert.deepEqual(diffMeasurementTables(a, b), diff);
});

test('eşik: |fark| ≥ 0,5 vurgulanır; kayan nokta 0,01\'e yuvarlanır; eşik ayarlanabilir', () => {
  const ref = table('M', SIZES, [['A01', { S: 10.1, M: 20, L: 30 }]], 'style');
  const tgt = table('M', SIZES, [['A01', { S: 10.6, M: 20.4, L: 29.5 }]]);
  const diff = diffMeasurementTables(ref, tgt);
  const cells = rowOf(diff, 'A01#1').cells;
  assert.equal(cells.S.delta, 0.5);
  assert.equal(cells.S.overThreshold, true, 'tam eşik vurgulanır');
  assert.equal(cells.M.delta, 0.4);
  assert.equal(cells.M.overThreshold, false);
  assert.equal(cells.L.delta, -0.5);
  assert.equal(cells.L.overThreshold, true, 'azalış da vurgulanır');
  assert.equal(diff.summary.overThresholdCells, 2);
  assert.equal(diff.summary.rowsOverThreshold, 1);
  assert.equal(diffMeasurementTables(ref, tgt, { threshold: 1 }).summary.overThresholdCells, 0);
  const zero = diffMeasurementTables(ref, tgt, { threshold: 0 });
  assert.equal(zero.threshold, 0);
  assert.equal(zero.summary.overThresholdCells, 3, 'eşik 0: her değişim');
  assert.equal(diffMeasurementTables(ref, ref, { threshold: 0 }).summary.overThresholdCells, 0, 'değişmeyen hücre eşik 0\'da da vurgulanmaz');
  for (const bad of ['abc', -1, null, '', NaN, Infinity]) {
    assert.equal(diffMeasurementTables(ref, tgt, { threshold: bad }).threshold, DEFAULT_THRESHOLD, String(bad));
  }
  assert.equal(diffMeasurementTables(ref, tgt, { threshold: '0.75' }).threshold, 0.75);
});

test('tolerans yönlüdür; eşitlik aşım değildir; varsayılan referans tarafının toleransı', () => {
  const ref = table('M', SIZES, [['A01', { S: 40, M: 42, L: 44 }, { tolerance: { minus: 0.5, plus: 1 } }]]);
  const tgt = table('M', SIZES, [['A01', { S: 41, M: 43.5, L: 43 }, { tolerance: { minus: 2, plus: 2 } }]]);
  const diff = diffMeasurementTables(ref, tgt);
  const row = rowOf(diff, 'A01#1');
  assert.deepEqual(row.tolerance, { minus: 0.5, plus: 1, from: 'reference' });
  assert.equal(row.cells.S.overTolerance, false, '+1 = artı tolerans');
  assert.equal(row.cells.M.overTolerance, true, '+1,5 > artı tolerans');
  assert.equal(row.cells.L.overTolerance, true, '−1 > eksi tolerans 0,5');
  assert.equal(diff.summary.overToleranceCells, 2);
  const targetSide = diffMeasurementTables(ref, tgt, { toleranceSource: 'target' });
  assert.equal(targetSide.toleranceSource, 'target');
  assert.deepEqual(rowOf(targetSide, 'A01#1').tolerance, { minus: 2, plus: 2, from: 'target' });
  assert.equal(targetSide.summary.overToleranceCells, 0);
});

test('tolerans eksikse diğer tarafa düşülür; hiç yoksa aşım işaretlenmez', () => {
  const noTol = { tolerance: { minus: null, plus: null } };
  const ref = table('M', SIZES, [['A01', { S: 40, M: 42, L: 44 }, noTol], ['B01', { S: 1, M: 1, L: 1 }, noTol]]);
  const tgt = table('M', SIZES, [['A01', { S: 42, M: 42, L: 44 }, { tolerance: { minus: 1, plus: 1 } }], ['B01', { S: 5, M: 1, L: 1 }, noTol]]);
  const diff = diffMeasurementTables(ref, tgt);
  assert.deepEqual(rowOf(diff, 'A01#1').tolerance, { minus: 1, plus: 1, from: 'target' });
  assert.equal(rowOf(diff, 'A01#1').cells.S.overTolerance, true);
  assert.deepEqual(rowOf(diff, 'B01#1').tolerance, { minus: null, plus: null, from: null });
  assert.equal(rowOf(diff, 'B01#1').cells.S.overTolerance, false);
  assert.equal(rowOf(diff, 'B01#1').cells.S.overThreshold, true);
  const mixed = diffMeasurementTables(
    table('M', SIZES, [['A01', { M: 1 }, { tolerance: { minus: 0.5, plus: null } }]]),
    table('M', SIZES, [['A01', { M: 1 }, { tolerance: { minus: 3, plus: 2 } }]]));
  assert.deepEqual(mixed.rows[0].tolerance, { minus: 0.5, plus: 2, from: 'mixed' });
});

test('tekrarlı pomCode, aynı sayı: sırayla eşlenir, belirsiz değildir, iç içe sıra korunur', () => {
  const ref = table('M', SIZES, [['PRT', { M: 10 }], ['A01', { M: 40 }], ['PRT', { M: 20 }], ['PRT', { M: 30 }]]);
  const tgt = table('M', SIZES, [['PRT', { M: 10.5 }], ['A01', { M: 40 }], ['PRT', { M: 20 }], ['PRT', { M: 31 }]]);
  const diff = diffMeasurementTables(ref, tgt);
  assert.deepEqual(diff.rows.map(row => row.key), ['PRT#1', 'A01#1', 'PRT#2', 'PRT#3']);
  assert.ok(diff.rows.every(row => row.status === 'matched' && !row.ambiguous));
  assert.deepEqual(diff.rows.map(row => row.cells.M.delta), [0.5, 0, 0, 1]);
  assert.deepEqual(diff.summary.ambiguousCodes, []);
});

test('tekrarlı pomCode, farklı sayı: kodun tüm satırları belirsiz; fazlası eklendi/çıktı', () => {
  const ref = table('M', SIZES, [['PRT', { M: 10 }], ['PRT', { M: 20 }], ['PRT', { M: 30 }], ['A01', { M: 40 }]]);
  const tgt = table('M', SIZES, [['PRT', { M: 10 }], ['A01', { M: 40 }], ['PRT', { M: 30 }]]);
  const diff = diffMeasurementTables(ref, tgt);
  assert.deepEqual(diff.rows.map(row => [row.key, row.status, row.ambiguous]), [
    ['PRT#1', 'matched', true],
    ['A01#1', 'matched', false],
    ['PRT#2', 'matched', true],
    ['PRT#3', 'removed', true],
  ]);
  assert.equal(rowOf(diff, 'PRT#2').cells.M.delta, 10, 'sıra eşlemesi kayma yapabilir: bu yüzden belirsiz');
  assert.deepEqual(diff.summary.ambiguousCodes, ['PRT']);
  assert.equal(diff.summary.ambiguousRows, 3);
  const grown = diffMeasurementTables(tgt, ref);
  assert.deepEqual(grown.rows.filter(row => row.code === 'PRT').map(row => [row.key, row.status, row.ambiguous]), [
    ['PRT#1', 'matched', true], ['PRT#2', 'matched', true], ['PRT#3', 'added', true],
  ]);
});

test('eklenen ve çıkan POM: tek tarafta olan kod belirsiz değildir; çıkanlar sonda', () => {
  const ref = table('M', SIZES, [['A01', { M: 40 }], ['D01', { M: 37 }], ['C01', { M: 14 }]]);
  const tgt = table('M', SIZES, [['A01', { M: 40 }], ['E01', { M: 5 }], ['C01', { M: 14 }]]);
  const diff = diffMeasurementTables(ref, tgt);
  assert.deepEqual(diff.rows.map(row => [row.key, row.status, row.ambiguous]), [
    ['A01#1', 'matched', false], ['E01#1', 'added', false], ['C01#1', 'matched', false], ['D01#1', 'removed', false],
  ]);
  const added = rowOf(diff, 'E01#1');
  assert.equal(added.reference, null);
  assert.equal(added.cells.M.status, 'missingReference');
  assert.equal(added.cells.M.delta, null);
  assert.equal(added.maxAbsDelta, null);
  assert.equal(rowOf(diff, 'D01#1').cells.M.status, 'missingTarget');
  assert.equal(diff.summary.added, 1);
  assert.equal(diff.summary.removed, 1);
  assert.equal(diff.summary.cellsCompared, 2, 'tek taraflı hücre fark sayılmaz');
});

test('eksik beden: eklenen/çıkan bedenler, birleşik sıra ve ortak bedende eksik hücre', () => {
  const ref = table('M', ['XS', 'S', 'M', 'L'], [['A01', { XS: 38, S: 40, M: 42, L: 44 }]]);
  const tgt = table('M', ['S', 'M', 'L', 'XL'], [['A01', { S: 40, M: 42, XL: 46 }]]);
  const diff = diffMeasurementTables(ref, tgt);
  assert.deepEqual(diff.sizes, { order: ['XS', 'S', 'M', 'L', 'XL'], common: ['S', 'M', 'L'], added: ['XL'], removed: ['XS'] });
  const cells = rowOf(diff, 'A01#1').cells;
  assert.equal(cells.XS.status, 'missingTarget');
  assert.equal(cells.XL.status, 'missingReference');
  assert.equal(cells.L.status, 'missingTarget', 'ortak bedende hedef değeri yok');
  assert.equal(cells.M.status, 'same');
  const both = diffMeasurementTables(table('M', ['M'], [['A01', {}]]), table('M', ['M'], [['A01', {}]]));
  assert.equal(both.rows[0].cells.M.status, 'empty');
  const middle = diffMeasurementTables(table('M', ['S', 'M', 'L'], []), table('M', ['S', 'L'], []));
  assert.deepEqual(middle.sizes.order, ['S', 'M', 'L'], 'çıkan beden referanstaki yerine döner');
});

test('null gradeRule ve grade adımı farkı etkilemez (yalnız ölçü değeri karşılaştırılır)', () => {
  const ref = table('M', SIZES, [['A01', { S: 40, M: 42, L: 44 }, { gradeRule: null, grade: { S: -2, M: 42, L: 2 } }]]);
  const tgt = table('M', SIZES, [['A01', { S: 40, M: 42, L: 44 }, { gradeRule: { id: '1', name: 'GR' }, grade: { S: -3, M: 42, L: 3 } }]]);
  const diff = diffMeasurementTables(ref, tgt);
  assert.equal(diff.summary.changedCells, 0);
  assert.equal(rowOf(diff, 'A01#1').reference.gradeRule, null);
});

test('farklı baz beden: bildirilir, hücreler beden koduyla karşılaştırılır', () => {
  const ref = table('S', SIZES, [['A01', { S: 40, M: 42, L: 44 }]]);
  const tgt = table('M', SIZES, [['A01', { S: 40, M: 42.5, L: 44 }]]);
  const diff = diffMeasurementTables(ref, tgt);
  assert.deepEqual(diff.baseSize, { reference: 'S', target: 'M', changed: true, known: true });
  assert.equal(rowOf(diff, 'A01#1').cells.M.delta, 0.5);
  assert.deepEqual(diffMeasurementTables(table('', SIZES, []), tgt).baseSize, { reference: '', target: 'M', changed: false, known: false });
  assert.equal(diffMeasurementTables(tgt, tgt).baseSize.changed, false);
});

test('kritik satırlar istenirse öne alınır (kararlı); kritiklik iki taraftan okunur', () => {
  const ref = table('M', SIZES, [['A01', { M: 1 }], ['B01', { M: 1 }, { critical: true }], ['C01', { M: 1 }], ['D01', { M: 1 }, { critical: true }]], 'pattern');
  const tgt = table('M', SIZES, [['A01', { M: 1 }], ['B01', { M: 1 }], ['C01', { M: 1 }], ['D01', { M: 1 }]]);
  assert.deepEqual(diffMeasurementTables(ref, tgt).rows.map(row => row.key), ['A01#1', 'B01#1', 'C01#1', 'D01#1']);
  const ordered = diffMeasurementTables(ref, tgt, { criticalFirst: true });
  assert.deepEqual(ordered.rows.map(row => [row.key, row.critical]), [['B01#1', true], ['D01#1', true], ['A01#1', false], ['C01#1', false]]);
});

test('sade tablo biçimi kabul edilir: sizes/baseSize adları ve düz sayı değerler; kod trim', () => {
  const ref = deepFreeze({ baseSize: 'M', sizes: ['S', 'M'], poms: [{ code: ' A01 ', values: { S: 40, M: 42 } }, { code: '', values: { M: 1 } }, null] });
  const tgt = deepFreeze({ baseSize: 'M', sizes: ['S', 'M'], poms: [{ code: 'A01', values: { S: 40, M: 43 }, tolerance: { minus: -0.5, plus: 0.5 } }] });
  const diff = diffMeasurementTables(ref, tgt);
  assert.equal(diff.rows.length, 1);
  assert.equal(diff.rows[0].key, 'A01#1');
  assert.equal(diff.rows[0].cells.M.delta, 1);
  assert.equal(diff.rows[0].cells.M.overTolerance, true, 'referans toleransı yok → hedefin büyüklük toleransı');
  assert.deepEqual(diffMeasurementTables(null, undefined).rows, []);
});

test('uçtan uca: kopya kaynağı (referans) → yeni model (hedef); sentetik yanıt → temel normalize → adaptör → fark', () => {
  const target = measurementTable.styleTable(N.measurementDetail(core('styleDetail')), { styleId: 900001 });
  const reference = measurementTable.styleTable(N.measurementDetail(core('copiedFromDetail')), { styleId: 900000 });
  const diff = diffMeasurementTables(reference, target);
  assert.deepEqual(diff.baseSize, { reference: '7-8Y', target: '9-10Y', changed: true, known: true });
  assert.deepEqual(diff.sizes.added, []);
  assert.deepEqual(diff.sizes.removed, []);
  assert.deepEqual(diff.rows.map(row => [row.key, row.status, row.ambiguous]), [
    ['A01#1', 'matched', false],
    ['B01#1', 'matched', false],
    ['PRT01#1', 'matched', true],
    ['PRT01#2', 'added', true],
    ['C01#1', 'matched', false],
    ['D01#1', 'removed', false],
  ]);
  const length = rowOf(diff, 'A01#1');
  assert.deepEqual(['5-6Y', '7-8Y', '9-10Y', '11-12Y', '13-14Y'].map(size => length.cells[size].delta), [0, 0, 0.5, 0.5, 0.5]);
  assert.equal(length.overThresholdCount, 3);
  assert.equal(length.overToleranceCount, 0);
  const chest = rowOf(diff, 'B01#1');
  assert.equal(chest.cells['9-10Y'].delta, 1);
  assert.equal(chest.cells['9-10Y'].overTolerance, false, '+1 = tolerans');
  assert.equal(chest.cells['13-14Y'].delta, 1.5);
  assert.equal(chest.cells['13-14Y'].overTolerance, true);
  assert.equal(rowOf(diff, 'C01#1').cells['13-14Y'].status, 'missingTarget', 'yeni modelde silinmiş hücre');
  assert.deepEqual(diff.summary.ambiguousCodes, ['PRT01']);
  assert.equal(diff.summary.rowsOverTolerance, 1);
});

test('uçtan uca: blok kalıp (referans) → model, kritik POM önde', () => {
  const info = measurementTable.patternHeader(N.patternMeasurementInfo(core('patternInformation')));
  const pattern = measurementTable.patternTable(N.patternMeasurementDetail(core('patternDetail')), { patternId: info.patternId, baseSizeCode: info.baseSize.code });
  const model = measurementTable.styleTable(N.measurementDetail(core('styleDetail')));
  const diff = diffMeasurementTables(pattern, model, { criticalFirst: true });
  assert.deepEqual(diff.rows.slice(0, 2).map(row => [row.key, row.critical]), [['B01#1', true], ['C01#1', true]]);
  const chest = rowOf(diff, 'B01#1');
  assert.equal(chest.cells['9-10Y'].delta, 1);
  assert.deepEqual(chest.tolerance, { minus: 0.5, plus: 0.5, from: 'reference' });
  assert.equal(chest.cells['9-10Y'].overTolerance, true, 'kalıbın ±0,5 toleransı aşıldı');
  assert.deepEqual(diff.rows.filter(row => row.status === 'added').map(row => row.key), ['PRT01#1', 'PRT01#2'], 'kalıpta olmayan baskı yerleri');
  assert.equal(diff.baseSize.changed, false);
});

test('alignMany: varsayılan referansın baz bedeni, sütun başına değer ve sapma', () => {
  const pattern = table('M', SIZES, [['A01', { S: 40, M: 42, L: 44 }], ['B01', { M: 30 }, { critical: true, tolerance: { minus: 0.5, plus: 0.5 } }]], 'pattern');
  const modelA = table('M', SIZES, [['A01', { M: 42.5 }], ['B01', { M: 31 }]]);
  const modelB = table('L', ['L', 'XL'], [['A01', { L: 45 }], ['X01', { L: 3 }]]);
  const view = alignMany([pattern, modelA, modelB], { criticalFirst: true });
  assert.equal(view.size, 'M');
  assert.equal(view.referenceIndex, 0);
  assert.deepEqual(view.columns.map(column => [column.source, column.baseSizeCode, column.hasSize, column.reference]), [
    ['pattern', 'M', true, true], ['style', 'M', true, false], ['style', 'L', false, false],
  ]);
  assert.deepEqual(view.rows.map(row => row.key), ['B01#1', 'A01#1', 'X01#1']);
  const chest = view.rows[0];
  assert.equal(chest.critical, true);
  assert.deepEqual(chest.values, [30, 31, null]);
  assert.deepEqual(chest.deltas, [null, 1, null]);
  assert.deepEqual(chest.overThreshold, [false, true, false]);
  assert.deepEqual(chest.overTolerance, [false, true, false]);
  assert.deepEqual(chest.present, [true, true, false]);
  const length = view.rows[1];
  assert.deepEqual(length.values, [42, 42.5, null]);
  assert.deepEqual(length.present, [true, true, true], 'B modelinde POM var, seçili bedende değeri yok');
  assert.deepEqual(view.rows[2].present, [false, false, true]);
  const atLarge = alignMany([pattern, modelA, modelB], { size: 'L' });
  assert.equal(atLarge.size, 'L');
  assert.deepEqual(atLarge.rows.find(row => row.key === 'A01#1').deltas, [null, null, 1]);
});

test('alignMany: belirsiz eşleme yayılır, referans seçilebilir, boş girdi güvenli', () => {
  const a = table('M', SIZES, [['PRT', { M: 10 }], ['PRT', { M: 20 }]]);
  const b = table('M', SIZES, [['PRT', { M: 10 }]]);
  const c = table('M', SIZES, [['PRT', { M: 10 }], ['PRT', { M: 21 }]]);
  const view = alignMany([a, b, c]);
  assert.deepEqual(view.rows.map(row => [row.key, row.ambiguous]), [['PRT#1', true], ['PRT#2', true]]);
  assert.deepEqual(view.rows[1].deltas, [null, null, 1]);
  const fromB = alignMany([a, b, c], { reference: 1 });
  assert.equal(fromB.referenceIndex, 1);
  assert.deepEqual(fromB.rows.map(row => row.key), ['PRT#1', 'PRT#2']);
  assert.equal(alignMany([a, b], { reference: 9 }).referenceIndex, 0);
  assert.deepEqual(alignMany([]), { size: '', referenceIndex: 0, threshold: DEFAULT_THRESHOLD, toleranceSource: 'reference', columns: [], rows: [] });
  assert.deepEqual(alignMany(null).rows, []);
});
