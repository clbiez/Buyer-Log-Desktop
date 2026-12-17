'use strict';

/* PLM kumaş ortaklığı / toplu alım fırsatları (public/plm-fabric-bulk.js) — saf motor.
   Tüm veriler sentetiktir: gerçek model, kumaş, tedarikçi ya da PLM cevabı yok. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bulk = require('../public/plm-fabric-bulk.js');

function fabric(id, overrides) {
  return { componentType: 'Material', mainCategoryName: 'Knit', categoryGroupName: 'Circular', componentId: id, categoryName: 'Three Thread', labelPlacementName: 'Main Fabric', isMain: true, weight: 260, description: 'GÖVDE', ...overrides };
}
const RIB = fabric('900002', { categoryName: '2*2 Rib', labelPlacementName: '2.Fabric', isMain: false, weight: 380, description: 'YAKA' });
const TRIM = { componentType: 'Trim', mainCategoryName: 'Trims', componentId: '800001' };

function fixture() {
  return {
    collection: [
      { plmId: '1001', season: 'SS27', quantity: '1.200', label: 'Synthetic A' },
      { plmId: '1001', season: 'SS27', quantity: 300 }, // aynı modelin ikinci renk satırı
      { plmId: '_1002', season: 'SS27', quantity: '800' },
      { plmId: '1003', season: 'AW27', quantity: '' },
      { plmId: '1004', season: 'AW27', quantity: '500' },
      { plmId: '1005', season: 'SS27', quantity: '50' },
      { plmId: 'not-an-id', season: 'SS27', quantity: '999' },
    ],
    orders: [
      { plmId: '1001', season: 'SS27', quantity: '1.000' },
      { plmId: '1002.0', season: 'SS27', quantity: 'abc' },
      { plmId: '1006', season: 'AW27', quantity: '40' },
    ],
    boms: {
      1001: [fabric('900001'), RIB, TRIM],
      1002: [fabric('900001', { description: 'ÖN + ARKA' }), fabric('900001', { description: 'KOL' })],
      1003: [fabric('900001'), RIB],
      1004: [fabric('900009', { weight: 180 })],
      1005: [TRIM],
      // 1006: BOM yok
    },
  };
}

test('adet ayrıştırma: binlik ayraç, ondalık, okunamayan değer null', () => {
  assert.equal(bulk.quantityOf('1.200'), 1200);
  assert.equal(bulk.quantityOf('1,200'), 1200);
  assert.equal(bulk.quantityOf('12,0'), 12);
  assert.equal(bulk.quantityOf(' 800 '), 800);
  assert.equal(bulk.quantityOf(0), 0);
  assert.equal(bulk.quantityOf(''), null);
  assert.equal(bulk.quantityOf('abc'), null);
  assert.equal(bulk.quantityOf('-5'), null);
  assert.equal(bulk.quantityOf(Number.NaN), null);
});

test('gruplama: aynı materialId kullanan modeller, Koleksiyon ve Siparişler adedi ayrı (toplanmaz)', () => {
  const result = bulk.group(fixture());
  const main = result.groups.find(entry => entry.materialId === '900001');
  assert.deepEqual(main.models.map(model => model.plmId), ['1001', '1002', '1003']);
  assert.equal(main.modelCount, 3);
  assert.equal(main.opportunity, true);
  // Koleksiyon: 1200 + 300 + 800; 1003 boş → bilinmeyen satır
  assert.deepEqual(main.collectionQty, { total: 2300, rows: 4, unknownRows: 1 });
  // Siparişler: 1001 → 1000; 1002 okunamadı → bilinmeyen
  assert.deepEqual(main.ordersQty, { total: 1000, rows: 2, unknownRows: 1 });
  // Aynı modelde aynı kumaş iki satırda → model bir kez, kullanım yerleri birleşik
  assert.deepEqual(main.models[1].usages, ['ÖN + ARKA', 'KOL']);

  const rib = result.groups.find(entry => entry.materialId === '900002');
  assert.deepEqual(rib.models.map(model => [model.plmId, model.role]), [['1001', 'rib'], ['1003', 'rib']]);
  const single = result.groups.find(entry => entry.materialId === '900009');
  assert.equal(single.opportunity, false);
  assert.deepEqual(result.opportunities.map(entry => entry.materialId), ['900001', '900002']);
});

test('kapsam: BOM yok ve kumaş satırı yok ayrı sayılır; geçersiz PLM ID atlanır', () => {
  const { stats } = bulk.group(fixture());
  assert.deepEqual(stats, { models: 6, modelsWithoutBom: 1, modelsWithoutFabric: 1 });
});

test('hiç bilinen adet yoksa toplam 0 değil null', () => {
  const result = bulk.group({ collection: [{ plmId: '1', season: 'SS27', quantity: '' }, { plmId: '2', season: 'SS27' }], boms: { 1: [fabric('7')], 2: [fabric('7')] } });
  assert.deepEqual(result.groups[0].collectionQty, { total: null, rows: 2, unknownRows: 2 });
  assert.deepEqual(result.groups[0].ordersQty, { total: null, rows: 0, unknownRows: 0 });
});

test('sezon filtresi ve sezon kırılımı; çok sezonlu modelin adedi sezona bölünmez', () => {
  const data = fixture();
  const ss = bulk.group(data, { season: 'ss27' });
  assert.equal(ss.stats.models, 3);
  const main = ss.groups.find(entry => entry.materialId === '900001');
  assert.deepEqual(main.models.map(model => model.plmId), ['1001', '1002']);
  assert.deepEqual(main.seasons.map(bucket => [bucket.season, bucket.modelCount, bucket.collectionQty.total]), [['SS27', 2, 2300]]);
  assert.equal(ss.groups.some(entry => entry.materialId === '900009'), false);

  data.collection.push({ plmId: '1003', season: 'SS27', quantity: '100' });
  const all = bulk.group(data);
  const shared = all.groups.find(entry => entry.materialId === '900001');
  const bySeason = Object.fromEntries(shared.seasons.map(bucket => [bucket.season, bucket]));
  assert.equal(bySeason.AW27.modelCount, 1);
  assert.equal(bySeason.AW27.collectionQty.total, null);
  assert.equal(bySeason.SS27.modelCount, 3);
  assert.equal(bySeason.SS27.collectionQty.total, 2300);
  assert.equal(shared.collectionQty.total, 2400);
  assert.deepEqual(bulk.seasonsOf(data), ['AW27', 'SS27']);
});

test('sıralama ve eşik: model sayısı, sonra Koleksiyon adedi; minModels ayarlanabilir', () => {
  const result = bulk.group(fixture(), { minModels: 1 });
  assert.deepEqual(result.groups.map(entry => entry.materialId), ['900001', '900002', '900009']);
  assert.equal(result.opportunities.length, 3);
  assert.equal(bulk.group(fixture(), { minModels: 0 }).minModels, 2);
});

test('BOM kaynağı Map ya da fonksiyon olabilir', () => {
  const data = fixture();
  const asMap = new Map(Object.entries(data.boms));
  const viaMap = bulk.group({ ...data, boms: asMap });
  const viaFn = bulk.group({ ...data, boms: id => data.boms[id] });
  const plain = bulk.group(data);
  assert.deepEqual(viaMap.groups.map(entry => entry.materialId), plain.groups.map(entry => entry.materialId));
  assert.deepEqual(viaFn.stats, plain.stats);
});

test('tarayıcı: UMD global BLPlmFabricBulk, özet motorunu global üzerinden kullanır', () => {
  const root = path.join(__dirname, '..', 'public');
  const sandbox = { console };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const file of ['fabric-cards-engine.js', 'plm-fabric-summary.js', 'plm-fabric-bulk.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });
  }
  assert.ok(sandbox.BLPlmFabricBulk);
  const data = fixture();
  assert.equal(sandbox.BLPlmFabricBulk.group(data).opportunities.length, bulk.group(data).opportunities.length);
  const src = fs.readFileSync(path.join(root, 'plm-fabric-bulk.js'), 'utf8');
  assert.doesNotMatch(src, /\bdocument\.|\bwindow\.|fetch\(/);
});

/* fabricWhereUsed cevabı: docs/plm/README.md WhereUsed biçimi (PR #1412), sentetik değerler. */
function whereUsed() {
  return {
    totalStyleCount: 4,
    totalQuantity: 9999,
    rows: [
      { styleId: 501, plmCode: '1001', styleName: 'Synthetic A', seasonName: 'SS27', quantity: 1200, workflowStatusName: 'Synthetic status', buyerGroupName: 'Synthetic group' },
      { styleId: 502, plmCode: '1002', styleName: 'Synthetic B', seasonName: 'SS27', quantity: null, workflowStatusName: '', buyerGroupName: '' },
      { styleId: 503, plmCode: '2001', styleName: 'Synthetic C', seasonName: 'AW27', quantity: 300, workflowStatusName: '', buyerGroupName: '' },
      { styleId: 504, plmCode: '2002', styleName: 'Synthetic D', seasonName: 'AW26', quantity: 40, workflowStatusName: '', buyerGroupName: '' },
    ],
  };
}

test('kullanılan modeller: açık model çıkarılır, BL modelleri işaretlenir, PLM adedi bilinmeyeni 0 saymaz', () => {
  const view = bulk.whereUsedView(whereUsed(), { currentStyleId: 501, blPlmIds: new Set(['1002', '_2001']) });
  assert.deepEqual(view.rows.map(row => [row.plmCode, row.inBl]), [['1002', true], ['2001', true], ['2002', false]]);
  assert.equal(view.excludedCurrent, 1);
  assert.equal(view.inBlCount, 2);
  assert.equal(view.plmQuantity, 340);
  assert.equal(view.unknownQuantityRows, 1);
  assert.deepEqual(view.seasons, ['AW26', 'AW27', 'SS27']);
  assert.equal(view.totalStyleCount, 4);
  assert.equal(view.partial, false);
  // Açık model PLM koduyla da tanınır.
  assert.equal(bulk.whereUsedView(whereUsed(), { currentPlmCode: '2002' }).rows.some(row => row.plmCode === '2002'), false);
});

test('kullanılan modeller: sezon filtresi ve PLM toplamı sayfadan büyükse kısmi sonuç', () => {
  const view = bulk.whereUsedView(whereUsed(), { season: 'ss27', blPlmIds: ['1001'] });
  assert.deepEqual(view.rows.map(row => row.plmCode), ['1001', '1002']);
  assert.equal(view.plmQuantity, 1200);
  assert.deepEqual(view.seasons, ['AW26', 'AW27', 'SS27']);
  const page = whereUsed();
  page.totalStyleCount = 120;
  assert.equal(bulk.whereUsedView(page).partial, true);
  const empty = bulk.whereUsedView({});
  assert.deepEqual([empty.rows.length, empty.plmQuantity, empty.totalStyleCount, empty.partial], [0, null, null, false]);
});
