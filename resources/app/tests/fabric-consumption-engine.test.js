'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const E = require('../public/fabric-consumption-engine');

/* Sentetik ölçü tabloları: gerçek model verisi değildir. Beklenen değerler,
   kör testlerde dondurulan Python referans modelinin (v2.2 + alt düzeltmesi)
   aynı tablolarla ürettiği sayılardır; JS motoru 24 gerçek pastal satırında da
   referansla birebir (göreli fark < 1e-15) eşleşti. */
const SIZES = ['9y-10y', '10y-11y', '11y-12y', '12y-13y'];
const chart = rows => ({
  sizes: SIZES.slice(),
  baseSize: '9y-10y',
  poms: Object.entries(rows).map(([code, values], index) => ({
    key: `${code}#${index}`, code, values: Object.fromEntries(SIZES.map((size, i) => [size, values[i]])),
  })),
});
const TOP = {
  W170: [40, 42, 44, 46], L04: [50, 53, 56, 59], A476: [6, 6, 6, 6], S65: [44, 47, 50, 53],
  S87: [16, 16.5, 17, 17.5], S22: [9, 9.5, 10, 10.5], S26: [6, 6, 6, 6], C13: [17, 17.5, 18, 18.5],
  C11: [7, 7, 7.5, 7.5], C12: [2, 2, 2, 2], W01: [34, 35, 36, 37], S01: [18, 19, 20, 21],
  H01: [24, 25, 26, 27], H02: [33, 34, 35, 36], P81: [16, 17, 18, 19], P80: [20, 21, 22, 23], C22: [2, 2, 2, 2],
};
const BOTTOM = {
  W20: [42, 44, 46, 48], W11g: [34, 35, 36, 37], L19: [22, 23, 24, 25], L21: [30, 31, 32, 33],
  L23: [60, 64, 68, 72], W51: [30, 32, 34, 36], W22: [18, 19, 20, 21], W39g: [12, 12.5, 13, 13.5],
  B04: [4, 4, 4, 4], L34: [7, 7, 7, 7], W40: [12, 12.5, 13, 13.5], P100: [18, 19, 20, 21], P101: [15, 16, 17, 18],
  P111: [16, 17, 18, 19],
};
const MIX = { '9y-10y': 1, '10y-11y': 2, '11y-12y': 2, '12y-13y': 1 };
const close = (actual, expected, label) => assert.ok(Math.abs(actual / expected - 1) < 1e-12, `${label}: ${actual} ≠ ${expected}`);
const line = (gsm, widthM) => ({ gsm, widthM, fire: 1.03 });

test('top: main and rib lines match the frozen reference model', () => {
  const result = E.estimate({
    chart: chart(TOP), family: 'top', assortment: MIX,
    structure: { ribSeparate: true },
    lines: { main: line(240, 1.80), rib: line(300, 1.20) },
  });
  assert.equal(result.ok, true);
  const main = result.lines.find(item => item.id === 'main');
  const rib = result.lines.find(item => item.id === 'rib');
  close(main.netM2, 0.921023979340516, 'main net');
  close(main.grams, 276.59092929218787, 'main grams');
  close(rib.netM2, 0.19105000000000003, 'rib net');
  close(rib.grams, 76.98593703148427, 'rib grams');
  close(result.total, main.grams + rib.grams, 'total');
  assert.equal(result.markerCount, 6);
  assert.equal(result.band, 0.10);
  close(main.low, main.grams * 0.9, 'low');
  assert.ok(result.usedPoms.includes('W170') && result.usedPoms.includes('C13'));
});

test('bottom: self-fabric pocket bag and cargo pocket, ×0.925 bottom factor, separate bag line', () => {
  const selfBag = E.estimate({
    chart: chart(BOTTOM), family: 'bottom', assortment: MIX,
    structure: { ribSeparate: true }, lines: { main: line(260, 1.85), rib: line(300, 1.2) },
  });
  const separate = E.estimate({
    chart: chart(BOTTOM), family: 'bottom', assortment: MIX,
    structure: { ribSeparate: true, bagSeparate: true },
    lines: { main: line(260, 1.85), rib: line(300, 1.2), bag: line(120, 1.8) },
  });
  const main = separate.lines.find(item => item.id === 'main');
  const bag = separate.lines.find(item => item.id === 'bag');
  close(main.netM2, 1.2996833333333333, 'bottom net without bag');
  close(main.grams, 387.97597322530873, 'bottom grams');
  close(bag.netM2, 0.07973333333333334, 'bag net');
  close(main.netM2 + bag.netM2, selfBag.lines[0].netM2, 'bag moves between lines without loss');
  assert.equal(separate.band, 0.06);
  const unfixed = E.unitGrams(main.netM2, line(260, 1.85), 6, { bottomFactor: false });
  close(main.grams, unfixed * 0.925, 'bottom factor applies to the main line');
  close(bag.grams, E.unitGrams(bag.netM2, line(120, 1.8), 6), 'no bottom factor on the bag line');
});

test('a missing measurement stops the estimate and names the code and size, never as zero', () => {
  const rows = { ...TOP, L04: [50, null, 56, 59] };
  const result = E.estimate({ chart: chart(rows), family: 'top', assortment: MIX, lines: { main: line(240, 1.8) } });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'missingMeasurements');
  assert.deepEqual(result.missing, [{ line: 'main', code: 'L04', size: '10y-11y' }]);
  const outside = E.estimate({ chart: chart(rows), family: 'top', assortment: { '9y-10y': 2 }, lines: { main: line(240, 1.8) } });
  assert.equal(outside.ok, true, 'a size outside the assortment does not block the estimate');
  assert.equal(outside.lines[0].perSize['10y-11y'], null);
});

test('an unknown fabric parameter leaves the line and the total unknown instead of zero', () => {
  const result = E.estimate({
    chart: chart(TOP), family: 'top', assortment: MIX,
    structure: { ribSeparate: true }, lines: { main: line(240, 1.8), rib: { gsm: null, widthM: 1.2, fire: 1.03 } },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.lines.find(item => item.id === 'rib'), { id: 'rib', netM2: result.lines[1].netM2, status: 'needsInput', problem: 'gsm' });
  assert.equal(result.total, null);
  assert.equal(result.totalLow, null);
});

test('assortment: default is a flat 9y-10y … 14y-15y spread, never the base size alone', () => {
  const full = { sizes: ['5y-6y', '6y-7y', '7y-8y', '8y-9y', '9y-10y', '10y-11y', '11y-12y', '12y-13y', '13y-14y', '14y-15y', '15y-16y'], poms: [] };
  assert.deepEqual(E.defaultAssortment(full), { '9y-10y': 1, '10y-11y': 1, '11y-12y': 1, '12y-13y': 1, '13y-14y': 1, '14y-15y': 1 });
  const small = { sizes: ['2y-3y', '3y-4y', '4y-5y', '9y-10y'], poms: [] };
  assert.deepEqual(E.defaultAssortment(small), { '2y-3y': 1, '3y-4y': 1, '4y-5y': 1, '9y-10y': 1 });
  const flagged = E.estimate({ chart: chart(TOP), family: 'top', assortment: MIX, assortmentIsDefault: true, lines: { main: line(240, 1.8) } });
  assert.ok(flagged.warnings.some(item => item.code === 'defaultAssortment'));
  assert.equal(flagged.band, 0.15);
  assert.deepEqual(E.estimate({ chart: chart(TOP), family: 'top', assortment: { '16y-17y': 1 }, lines: { main: line(240, 1.8) } }),
    { ok: false, error: 'assortmentSize', unknownSizes: ['16y-17y'] });
  assert.equal(E.estimate({ chart: chart(TOP), family: 'top', assortment: { '9y-10y': 1.5 }, lines: { main: line(240, 1.8) } }).error, 'assortment');
  assert.equal(E.estimate({ chart: chart(TOP), family: 'top', assortment: {}, lines: { main: line(240, 1.8) } }).error, 'assortment');
});

test('family comes from the measurement points; ambiguous charts are left to the user', () => {
  assert.equal(E.detectFamily(chart(TOP)), 'top');
  assert.equal(E.detectFamily(chart(BOTTOM)), 'bottom');
  assert.equal(E.detectFamily(chart({ ...TOP, ...BOTTOM })), null);
  assert.equal(E.detectFamily(chart({ W170: [1, 1, 1, 1] })), null);
  assert.equal(E.estimate({ chart: chart(TOP), family: '', assortment: MIX, lines: {} }).error, 'family');
});

test('weak cases widen the band: sleeveless, layered sleeve, pattern matching, duplicate POM', () => {
  const { S65, S87, S22, S26, ...sleeveless } = TOP;
  const atlet = E.estimate({ chart: chart(sleeveless), family: 'top', assortment: MIX, lines: { main: line(150, 1.8) } });
  assert.ok(atlet.warnings.some(item => item.code === 'sleeveless'));
  assert.equal(atlet.band, 0.15);
  const pattern = E.estimate({ chart: chart(TOP), family: 'top', assortment: MIX, structure: { patternMatching: true }, lines: { main: line(240, 1.8) } });
  const plain = E.estimate({ chart: chart(TOP), family: 'top', assortment: MIX, lines: { main: line(240, 1.8) } });
  assert.ok(pattern.lines[0].grams > plain.lines[0].grams * 1.15, 'pattern matching uses the lower marker efficiency');
  const layered = E.estimate({ chart: chart({ ...TOP, S100: [12, 12.5, 13, 13.5] }), family: 'top', assortment: MIX, structure: { layered: true }, lines: { main: line(240, 1.8) } });
  assert.ok(layered.lines[0].netM2 > plain.lines[0].netM2);
  assert.ok(layered.warnings.some(item => item.code === 'layered'));
  const duplicated = chart(TOP);
  duplicated.poms.push({ key: 'W170#dup', code: 'W170', values: { '9y-10y': 1, '10y-11y': 1, '11y-12y': 1, '12y-13y': 1 } });
  const dup = E.estimate({ chart: duplicated, family: 'top', assortment: MIX, lines: { main: line(240, 1.8) } });
  close(dup.lines[0].grams, plain.lines[0].grams, 'first occurrence of a duplicated code is used');
  assert.deepEqual(dup.warnings.find(item => item.code === 'duplicatePom'), { code: 'duplicatePom', detail: 'W170' });
});

test('rib-less trouser hem takes its width from W38', () => {
  const { W39g, W40, L34, ...rest } = BOTTOM;
  const withW38 = E.estimate({ chart: chart({ ...rest, W38: [12, 12.5, 13, 13.5] }), family: 'bottom', assortment: MIX, lines: { main: line(260, 1.85) } });
  const withW40 = E.estimate({ chart: chart({ ...rest, W40: [12, 12.5, 13, 13.5] }), family: 'bottom', assortment: MIX, lines: { main: line(260, 1.85) } });
  close(withW38.lines[0].grams, withW40.lines[0].grams, 'W38 stands in for W40');
  const neither = E.estimate({ chart: chart(rest), family: 'bottom', assortment: MIX, lines: { main: line(260, 1.85) } });
  assert.equal(neither.error, 'missingMeasurements');
  assert.equal(neither.missing[0].code, 'W39g|W40');
});

test('PLM measurement Excel export is read into the same chart shape', () => {
  const rows = [
    ['General Information'], ['ERP Code', 'X1'], ['PLM Code', '1234567'], ['Style Name', 'DEMO'], [],
    ['Measurement Information'], ['Base Size', '9y-10y'], [],
    ['Sequence', 'Critical POM', 'POM Code', 'POM Name', 'POM Detail TR', 'POM Detail EN', 'E-Commerce Measurements', 'Grading Template', 'Tol +', 'Tol -', '9-10', '10/11'],
    [10, 'Critical', 'L04 ', 'BODY LENGTH', '', '', '', 'T', 1, 1, 50, '53,5'],
    [20, 'Normal', 'E01', 'PRINT', '', '', '', 'T', 1, 1, '', 'x'],
    [30, 'Normal', '', '', '', '', '', '', '', '', '', ''],
  ];
  const parsed = E.chartFromSheetRows(rows);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.chart.plmCode, '1234567');
  assert.equal(parsed.chart.baseSize, '9y-10y');
  assert.deepEqual(parsed.chart.sizes, ['9y-10y', '10y-11y']);
  assert.deepEqual(parsed.chart.poms.map(pom => [pom.code, pom.values]), [
    ['L04', { '9y-10y': 50, '10y-11y': 53.5 }],
    ['E01', { '9y-10y': null, '10y-11y': null }],
  ]);
  assert.deepEqual(E.chartFromSheetRows([['nothing']]), { ok: false, error: 'noMeasurementHeader' });
});

test('size labels normalise to the PLM size code', () => {
  for (const [label, code] of [['9', '9y-10y'], ['9-10', '9y-10y'], ['9/10', '9y-10y'], ['9y-10y', '9y-10y'], [' 14Y-15Y ', '14y-15y'], ['S', 'S'], ['9-12', '9-12'], ['34', '34'], ['28-29', '28-29'], ['16', '16y-17y']]) {
    assert.equal(E.normalizeSizeCode(label), code, label);
  }
  assert.equal(E.sizeAge('11y-12y'), 11);
  assert.equal(E.sizeAge('M'), null);
});

test('older PLM size labels with a "YAS" suffix are the same kids sizes', () => {
  for (const [label, code] of [['9/10 YAS', '9y-10y'], ['13/14 YAS', '13y-14y'], ['5/6 YAŞ', '5y-6y'], ['9-10 yaş', '9y-10y'], ['9/10YAS', '9y-10y'], ['6/9 AY', '6/9 AY'], ['YAS', 'YAS']]) {
    assert.equal(E.normalizeSizeCode(label), code, label);
  }
  const old = E.normalizeChart({
    baseSize: '9/10 YAS',
    sizes: ['8/9 YAS', '9/10 YAS', '10/11 YAS', '11/12 YAS', '12/13 YAS', '13/14 YAS', '14/15 YAS', '15/16 YAS'],
    poms: [{ key: 'p1', code: 'W170', values: { '9/10 YAS': 40 } }],
  });
  assert.equal(old.baseSize, '9y-10y');
  assert.ok(old.sizes.every(size => E.sizeAge(size) != null), 'inside the tested kids range');
  assert.deepEqual(Object.keys(E.defaultAssortment(old)), ['9y-10y', '10y-11y', '11y-12y', '12y-13y', '13y-14y', '14y-15y']);
  assert.deepEqual(old.poms[0].values, { '9y-10y': 40 });
});

test('a sleeve-length measurement the model does not support stops the estimate instead of a sleeveless result', () => {
  const { S65, ...noSupportedLength } = TOP;
  const raglan = chart(noSupportedLength);
  raglan.poms.push({ key: 'S95#x', code: 'S95', name: 'ARM LENGTH-SHORT SLEEVE-RAGLANE-COLLAR FROM THE HOUSE', values: { '9y-10y': 30, '10y-11y': 31, '11y-12y': 32, '12y-13y': 33 } });
  const result = E.estimate({ chart: raglan, family: 'top', assortment: MIX, lines: { main: line(150, 1.8) } });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'unsupportedSleeve');
  assert.deepEqual(result.codes, ['S95']);
  // Kodu bilinmeyen ama adı kol boyu olan ölçü de sessizce kolsuz sayılmaz.
  const named = chart(noSupportedLength);
  named.poms.push({ key: 'S777#x', code: 'S777', name: 'SLEEVE LENGTH-NEW METHOD', values: { '9y-10y': 40 } });
  assert.deepEqual(E.estimate({ chart: named, family: 'top', assortment: MIX, lines: { main: line(150, 1.8) } }).codes, ['S777']);
  // Desteklenen kol boyu varken ek bir ölçü hesabı değiştirmez; gerçekten kolsuz tablo kolsuz kalır.
  const both = chart(TOP);
  both.poms.push({ key: 'S95#y', code: 'S95', name: 'ARM LENGTH-SHORT SLEEVE-RAGLANE', values: { '9y-10y': 30 } });
  const plain = E.estimate({ chart: chart(TOP), family: 'top', assortment: MIX, lines: { main: line(240, 1.8) } });
  close(E.estimate({ chart: both, family: 'top', assortment: MIX, lines: { main: line(240, 1.8) } }).lines[0].grams, plain.lines[0].grams, 'supported length wins');
  const { S87, S22, S26, ...sleeveless } = noSupportedLength;
  assert.ok(E.estimate({ chart: chart(sleeveless), family: 'top', assortment: MIX, lines: { main: line(150, 1.8) } }).warnings.some(item => item.code === 'sleeveless'));
  // Alt ürün etkilenmez.
  const bottom = chart(BOTTOM);
  bottom.poms.push({ key: 'S95#z', code: 'S95', name: 'ARM LENGTH-SHORT SLEEVE-RAGLANE', values: { '9y-10y': 30 } });
  assert.equal(E.estimate({ chart: bottom, family: 'bottom', assortment: MIX, lines: { main: line(240, 1.5) } }).ok, true);
});

test('normalizeChart maps PLM size labels to one size code form for both sources', () => {
  const raw = {
    baseSize: '9-10Y',
    sizes: ['9-10Y', '10Y-11Y', '11/12', 'XL', '10-11y'],
    poms: [{ key: 'p1', code: 'W170', values: { '9-10Y': 40, '10Y-11Y': 42, '11/12': 44, XL: 50, '10-11y': 99 } }],
  };
  const chart = E.normalizeChart(raw);
  assert.deepEqual(chart.sizes, ['9y-10y', '10y-11y', '11y-12y', 'XL']);
  assert.equal(chart.baseSize, '9y-10y');
  assert.deepEqual(chart.poms[0].values, { '9y-10y': 40, '10y-11y': 42, '11y-12y': 44, XL: 50 });
  assert.equal(raw.sizes[0], '9-10Y', 'input is not mutated');
  assert.deepEqual(E.normalizeChart(chart), chart, 'idempotent');
  assert.deepEqual(Object.keys(E.defaultAssortment(chart)), ['9y-10y', '10y-11y', '11y-12y']);
  assert.equal(E.normalizeChart(null), null);
});

/* Blok kalıp ölçüsü (yedek): yalnız hesabın eksik bulduğu hücre doldurulur;
   modelde olan ölçü ve altın değerler değişmez, uyarı + zayıf aralık gelir. */
test('block pattern measurements fill only the missing cells, with a warning and the weak band', () => {
  const block = chart({ ...BOTTOM, W20: [40, 41, 42, 43], W11g: [99, 99, 99, 99] });
  const complete = E.estimate({ chart: chart(BOTTOM), blockChart: block, family: 'bottom', assortment: MIX, structure: { ribSeparate: true }, lines: { main: line(260, 1.85), rib: line(300, 1.2) } });
  const golden = E.estimate({ chart: chart(BOTTOM), family: 'bottom', assortment: MIX, structure: { ribSeparate: true }, lines: { main: line(260, 1.85), rib: line(300, 1.2) } });
  assert.deepEqual(complete, golden, 'a complete style chart ignores the block');

  const holes = { ...BOTTOM, W20: [42, null, 46, 48] };
  delete holes.W11g;
  const input = { chart: chart(holes), family: 'bottom', assortment: MIX, structure: { ribSeparate: true }, lines: { main: line(260, 1.85), rib: line(300, 1.2) } };
  assert.equal(E.estimate(input).error, 'missingMeasurements', 'without a block the rule stays: missing is not zero');
  const filled = E.estimate({ ...input, blockChart: block });
  assert.equal(filled.ok, true);
  const warning = filled.warnings.find(item => item.code === 'blockFill');
  assert.deepEqual(warning.cells.map(cell => `${cell.code}@${cell.size}`).sort(), ['W11g@10y-11y', 'W11g@11y-12y', 'W11g@12y-13y', 'W11g@9y-10y', 'W20@10y-11y'].sort());
  assert.equal(filled.band, E.CONSTANTS.band.weak);
  // Elle doldurulmuş eşdeğer tablo aynı sonucu verir: yalnız eksik hücreler bloktan.
  const manual = { ...BOTTOM, W20: [42, 41, 46, 48], W11g: [99, 99, 99, 99] };
  const expected = E.estimate({ ...input, chart: chart(manual) });
  close(filled.total, expected.total, 'block-filled total');
  assert.deepEqual(input.chart.poms.find(pom => pom.code === 'W20').values['10y-11y'], null, 'the input chart is not mutated');

  const stillMissing = E.estimate({ ...input, blockChart: chart({ W20: [1, 1, 1, 1] }) });
  assert.equal(stillMissing.error, 'missingMeasurements');
  assert.ok(stillMissing.missing.every(item => item.code === 'W11g'));
  assert.deepEqual(stillMissing.blockFilled.map(cell => cell.code), ['W20']);
});

test('a chart that is itself the block pattern is flagged and gets the weak band', () => {
  const result = E.estimate({ chart: chart(TOP), chartSource: 'block', family: 'top', assortment: MIX, structure: { ribSeparate: true }, lines: { main: line(240, 1.80), rib: line(300, 1.20) } });
  assert.ok(result.warnings.some(item => item.code === 'blockChart'));
  assert.equal(result.band, E.CONSTANTS.band.weak);
  close(result.lines[0].grams, 276.59092929218787, 'the numbers themselves are unchanged');
});
