'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const E = require('../public/collection-price-ladder-engine.js');
const postfob = require('../public/postfob-orders-view.js');

// Normalleştirilmiş Koleksiyon satırı: UI canonical alanlardan üretir.
let seq = 0;
const row = (over = {}) => ({ id: String(++seq), modelId: 'm' + seq, role: 'single', season: 'S26', mag: 'MAG1', category: 'TSHIRT', label: 'Model ' + seq, price: 5, currency: 'USD', ...over });

test('renk varyantları tek model noktası sayılır; fiyat ebeveynden okunur', () => {
  const rows = [
    row({ id: 'a', modelId: 'G1', role: 'parent', price: 6 }),
    row({ id: 'b', modelId: 'G1', role: 'variant', price: 6 }),
    row({ id: 'c', modelId: 'G1', role: 'variant', price: 6.4 }),
    row({ id: 'd', modelId: 'G2', role: 'single', price: 4 }),
  ];
  const models = E.modelPoints(rows);
  assert.equal(models.length, 2);
  const g1 = models.find(m => m.modelId === 'G1');
  assert.equal(g1.price, 6);
  assert.equal(g1.rowId, 'a');
  assert.deepEqual(g1.rowIds, ['a', 'b', 'c']);
  assert.deepEqual(g1.variantSpread, { min: 6, max: 6.4 });
  assert.equal(models.find(m => m.modelId === 'G2').variantSpread, null);
});

test('ebeveynin fiyatı yoksa ilk fiyatlı varyant kullanılır; fiyatsız model sıfır değil eksik sayılır', () => {
  const models = E.modelPoints([
    row({ id: 'p', modelId: 'G', role: 'parent', price: null }),
    row({ id: 'v', modelId: 'G', role: 'variant', price: 7 }),
    row({ id: 'x', modelId: 'H', role: 'single', price: null }),
  ]);
  assert.equal(models.find(m => m.modelId === 'G').price, 7);
  const h = models.find(m => m.modelId === 'H');
  assert.equal(h.price, null);
  const ladder = E.buildLadder(models, { dimension: 'category' });
  assert.equal(ladder.groups[0].missingPrice, 1);
  assert.equal(ladder.groups[0].stats.count, 1);
});

test('kırılım: klasman, MAG ve MAG · klasman; sezon birden fazlaysa anahtara girer', () => {
  const models = E.modelPoints([
    row({ mag: 'A', category: 'X', price: 1 }), row({ mag: 'A', category: 'Y', price: 2 }), row({ mag: 'B', category: 'X', price: 3 }),
  ]);
  assert.deepEqual(E.buildLadder(models, { dimension: 'category' }).groups.map(g => g.label), ['X', 'Y']);
  assert.deepEqual(E.buildLadder(models, { dimension: 'mag' }).groups.map(g => g.label), ['A', 'B']);
  assert.deepEqual(E.buildLadder(models, { dimension: 'magCategory' }).groups.map(g => g.label), ['A · X', 'A · Y', 'B · X']);
  const two = E.modelPoints([row({ season: 'S25', price: 1 }), row({ season: 'S26', price: 2 })]);
  const labels = E.buildLadder(two, { dimension: 'category' }).groups.map(g => g.label);
  assert.deepEqual(labels, ['S25 · TSHIRT', 'S26 · TSHIRT']);
  assert.throws(() => E.buildLadder(models, { dimension: 'buyer' }), /dimension/);
});

test('istatistikler tek para biriminde; diğer para birimi ayrıca sayılır ve karışmaz', () => {
  const models = E.modelPoints([
    row({ price: 2 }), row({ price: 4 }), row({ price: 6 }), row({ price: 8 }),
    row({ price: 500, currency: 'TRY' }), row({ price: 900, currency: 'TRY' }), row({ price: 3, currency: 'EUR' }),
  ]);
  const ladder = E.buildLadder(models, { dimension: 'category', baseCurrency: 'USD' });
  const g = ladder.groups[0];
  assert.equal(g.stats.count, 4);
  assert.equal(g.stats.min, 2);
  assert.equal(g.stats.max, 8);
  assert.equal(g.stats.median, 5);
  assert.equal(g.stats.p25, 3.5);
  assert.equal(g.stats.p75, 6.5);
  assert.deepEqual(g.otherCurrency, [{ currency: 'TRY', count: 2 }, { currency: 'EUR', count: 1 }]);
  assert.equal(ladder.otherCurrencyCount, 3);
  assert.ok(g.points.every(p => p.models.every(m => m.currency === 'USD')));
});

test('aynı fiyattaki modeller tek noktada listelenir', () => {
  const models = E.modelPoints([row({ price: 5, label: 'A' }), row({ price: 5, label: 'B' }), row({ price: 6, label: 'C' })]);
  const g = E.buildLadder(models, { dimension: 'category' }).groups[0];
  assert.deepEqual(g.points.map(p => [p.price, p.models.map(m => m.label)]), [[5, ['A', 'B']], [6, ['C']]]);
});

test('bant dışı modeller mevcut Tukey kuralıyla (postfob tukeyBounds) bulunur; küçük örnekte üretilmez', () => {
  const prices = [4, 4.2, 4.4, 4.5, 4.6, 4.8, 5, 5.2, 12];
  const models = E.modelPoints(prices.map(price => row({ price })));
  const g = E.buildLadder(models, { dimension: 'category' }).groups[0];
  const bounds = postfob.tukeyBounds(prices);
  assert.equal(g.bounds.upper, bounds.upper);
  assert.equal(g.bounds.lower, bounds.lower);
  assert.deepEqual(g.outliers.map(m => m.price), [12]);
  assert.ok(g.points.find(p => p.price === 12).outlier);
  const small = E.buildLadder(E.modelPoints([1, 2, 30].map(price => row({ price }))), { dimension: 'category' }).groups[0];
  assert.equal(small.bounds, null);
  assert.deepEqual(small.outliers, []);
  assert.equal(E.MIN_OUTLIER_SAMPLE, postfob.MIN_TUKEY_SAMPLE);
});

test('kümeler ve belirgin boşluklar medyana göre eşikle ayrılır (parametrik)', () => {
  const prices = [3, 3.1, 3.2, 5, 5.1, 5.2, 5.3];
  const models = E.modelPoints(prices.map(price => row({ price })));
  const g = E.buildLadder(models, { dimension: 'category', gapPct: 15 }).groups[0];
  // medyan 5 → eşik 0,75; 3,2→5 aralığı 1,8 belirgin, diğerleri değil.
  assert.deepEqual(g.gaps.map(x => [x.from, x.to]), [[3.2, 5]]);
  assert.equal(Math.round(g.gaps[0].pct), 36);
  assert.deepEqual(g.clusters.map(c => [c.from, c.to, c.count]), [[3, 3.2, 3], [5, 5.3, 4]]);
  const loose = E.buildLadder(models, { dimension: 'category', gapPct: 40 }).groups[0];
  assert.equal(loose.gaps.length, 0);
  assert.equal(loose.clusters.length, 1);
  assert.equal(E.DEFAULT_GAP_PCT, 15);
});

test('bant dışı modeller boşluk/küme üretmez; ayrı listelenir', () => {
  const prices = [7.5, 7.7, 7.9, 8.1, 8.3, 8.5, 8.7, 8.9, 9.1, 25];
  const g = E.buildLadder(E.modelPoints(prices.map(price => row({ price }))), { dimension: 'category', gapPct: 15 }).groups[0];
  assert.deepEqual(g.outliers.map(m => m.price), [25]);
  assert.deepEqual(g.gaps, []);
  assert.deepEqual(g.clusters.map(c => [c.from, c.to, c.count]), [[7.5, 9.1, 9]]);
});

test('LY model noktaları: aynı modelin siparişleri adet ağırlıklı FOB ile tek noktadır', () => {
  const ly = E.lyModelPoints([
    { modelKey: 'K1', label: 'K1', price: 4, quantity: 100, currency: 'USD' },
    { modelKey: 'K1', label: 'K1', price: 5, quantity: 300, currency: 'USD' },
    { modelKey: 'K2', label: 'K2', price: 6, quantity: 50, currency: 'USD' },
    { modelKey: 'K3', label: 'K3', price: 0, quantity: 50, currency: 'USD' },
    { modelKey: 'K4', label: 'K4', price: 7, quantity: 0, currency: 'USD' },
  ]);
  assert.deepEqual(ly.map(p => [p.modelId, p.price]), [['K1', 4.75], ['K2', 6]]);
  assert.equal(ly[0].orderCount, 2);
});

test('LY kıyası: kaynak yoksa "0" değil no-source; varsa merdiven ve kayma', () => {
  const models = E.modelPoints([4, 5, 6].map(price => row({ price })));
  const g = E.buildLadder(models, { dimension: 'category' }).groups[0];
  const none = E.compareLy(g, null);
  assert.equal(none.status, 'no-source');
  assert.equal(none.shift, null);
  assert.equal(none.ly, null);
  const empty = E.compareLy(g, { points: [], coverage: { found: 0, total: 1 } });
  assert.equal(empty.status, 'no-source');
  const lyPoints = E.lyModelPoints([4, 4.5, 5].map((price, i) => ({ modelKey: 'L' + i, label: 'L' + i, price, quantity: 10, currency: 'USD' })));
  const ready = E.compareLy(g, { points: lyPoints, coverage: { found: 1, total: 1 } });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.ly.stats.median, 4.5);
  assert.equal(ready.shift.median.abs, 0.5);
  assert.equal(Math.round(ready.shift.median.pct * 100) / 100, 11.11);
  assert.equal(ready.shift.modelCount, 0);
  const partial = E.compareLy(g, { points: lyPoints, coverage: { found: 1, total: 2 } });
  assert.equal(partial.status, 'partial');
});

test('LY anahtarları grup içindeki farklı sezon · MAG · klasman bileşimlerinden temsilci satırla çıkar', () => {
  const models = E.modelPoints([
    row({ id: 'r1', mag: 'A', category: 'X' }), row({ id: 'r2', mag: 'A', category: 'X' }), row({ id: 'r3', mag: 'B', category: 'X' }),
  ]);
  const g = E.buildLadder(models, { dimension: 'category' }).groups[0];
  assert.deepEqual(g.lyKeys.map(k => [k.mag, k.category, k.rowId]), [['A', 'X', 'r1'], ['B', 'X', 'r3']]);
});

test('motor saf kalır: DOM/ağ yok, mevcut quantile ve tukey yeniden kullanılır', () => {
  const src = read('public/collection-price-ladder-engine.js');
  assert.doesNotMatch(src, /document\.|window\.|fetch\(|XMLHttpRequest|localStorage/);
  assert.match(src, /tukeyBounds/);
  assert.match(src, /quantile/);
  assert.doesNotMatch(src, /function quantile|function tukeyBounds/);
});
