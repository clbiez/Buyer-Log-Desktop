'use strict';

/* PLM standart kumaş özeti (public/plm-fabric-summary.js) — saf motor, canlı test.
   Tüm veriler sentetiktir: gerçek model, kumaş, tedarikçi ya da PLM cevabı yok. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const summary = require('../public/plm-fabric-summary.js');

function material(overrides) {
  return {
    componentType: 'Material',
    mainCategoryName: 'Knit',
    categoryGroupName: 'Circular',
    componentId: '900001',
    componentCode: 'SYN-001',
    componentName: '',
    prefix: '',
    categoryName: 'Three Thread',
    labelPlacementName: 'Main Fabric',
    isMain: true,
    weight: 260,
    description: 'GÖVDE',
    ...overrides,
  };
}
const BOM = [
  material({ compositionTypeNames: ['35,00% Polyester', '65,00% Cotton'] }),
  { componentType: 'Trim', mainCategoryName: 'Trims', componentId: '800001', componentName: 'Synthetic label' },
  { componentType: 'Embellishment', mainCategoryName: 'Embellishment', componentId: '800002', componentName: 'Synthetic print' },
  material({ componentId: '900003', componentCode: 'SYN-003', componentName: 'Jersey 150 gsm %100 Pamuk', categoryName: 'Jersey', labelPlacementName: '3.Fabric', isMain: false, weight: 0, description: 'CEP TORBASI' }),
  material({ componentId: '900002.0', componentCode: 'SYN-002', categoryName: '2*2 Rib', labelPlacementName: '2.Fabric', isMain: false, weight: '380', compositionTypeNames: ['95,00% Cotton', '5,00% Elastane'], description: 'YAKA' }),
  material({ componentId: '_900002', componentCode: 'SYN-002', categoryName: '2*2 Rib', labelPlacementName: '2.Fabric', isMain: false, weight: 380, compositionTypeNames: [], description: 'KOL UCU + ETEK UCU' }),
];

test('kumaş satırı tanıma: yalnız componentType "Material"; ana kategori (ör. Knit) kumaş işareti değildir', () => {
  assert.equal(summary.isMaterialRow(material()), true);
  assert.equal(summary.isMaterialRow({ componentType: ' material ' }), true);
  assert.equal(summary.isMaterialRow({ componentType: 'Trim', mainCategoryName: 'Knit' }), false);
  assert.equal(summary.isMaterialRow({ componentType: 'Embellishment', mainCategoryName: 'Embellishment' }), false);
  assert.equal(summary.isMaterialRow({ mainCategoryName: 'Knit' }), false);
  assert.equal(summary.isMaterialRow(null), false);
});

test('karışım: compositionTypeNames "65,00% Cotton" biçimi normalize edilir, büyükten küçüğe sıralanır', () => {
  const [item] = summary.summarize([material({ compositionTypeNames: ['32,50% Polyester', '%67,5 Cotton', 'not a share', '0,00% Viscose'] })]).items;
  assert.equal(item.composition, '67.5% Cotton 32.5% Polyester');
  assert.equal(item.compositionSource, 'bom');
});

test('yedek: weight ve compositionTypeNames yoksa prefix metninden okunur', () => {
  const [item] = summary.summarize([material({ weight: 0, prefix: '30/1 Ne Compact 180 gsm 100% Cotton', compositionTypeNames: undefined })]).items;
  assert.equal(item.gsm, 180);
  assert.equal(item.gsmSource, 'name');
  assert.equal(item.composition, '100% Cotton');
  assert.equal(item.compositionSource, 'name');
});

test('materialId kanonik: alt çizgi, .0 ve baştaki sıfır atılır; materialId alanı önceliklidir', () => {
  assert.equal(summary.materialIdOf({ componentId: '_000123' }), '123');
  assert.equal(summary.materialIdOf({ componentId: '123.0' }), '123');
  assert.equal(summary.materialIdOf({ componentId: 123 }), '123');
  assert.equal(summary.materialIdOf({ materialId: '456', componentId: '123' }), '456');
  assert.equal(summary.materialIdOf({ componentId: '0' }), '');
  assert.equal(summary.materialIdOf({}), '');
});

test('özet: ana kumaş önce, sonra yerleşim numarası; aynı materialId tek kalemde birleşir', () => {
  const result = summary.summarize(BOM);
  assert.deepEqual(result.items.map(item => item.materialId), ['900001', '900002', '900003']);
  assert.deepEqual(result.items.map(item => item.role), ['main', 'rib', 'jersey']);
  const rib = result.items[1];
  assert.deepEqual(rib.usages, ['YAKA', 'KOL UCU + ETEK UCU']);
  assert.equal(rib.gsm, 380);
  assert.equal(rib.gsmSource, 'bom');
  assert.equal(rib.composition, '95% Cotton 5% Elastane');
  assert.equal(result.missingWeight, 0);
  assert.equal(result.missingComposition, 0);
});

test('özet: gramaj BOM weight yoksa kumaş adındaki birimli değerden okunur; uydurulmaz', () => {
  const [jersey] = summary.summarize([BOM[3]]).items;
  assert.equal(jersey.gsm, 150);
  assert.equal(jersey.gsmSource, 'name');
  assert.equal(jersey.composition, '100% Pamuk');
  assert.equal(jersey.compositionSource, 'name');

  const [bare] = summary.summarize([material({ weight: null, componentName: 'Synthetic fabric' })]).items;
  assert.equal(bare.gsm, null);
  assert.equal(bare.composition, '');
  const line = summary.format([material({ weight: 0, componentName: '' })], 'tr');
  assert.doesNotMatch(line, /\b0 gsm/);
  assert.equal(line, 'Ana: Three Thread (GÖVDE)');
});

test('tek satır TR/EN özet: kumaş kartlarıyla aynı karışım biçimi ve terim kuralı', () => {
  assert.equal(
    summary.format(BOM, 'tr'),
    'Ana: Three Thread 260 gsm 65% Pamuk 35% Polyester (GÖVDE) · Ribana: 2*2 Rib 380 gsm 95% Pamuk 5% Elastan (YAKA + KOL UCU + ETEK UCU) · Süprem: Jersey 150 gsm 100% Pamuk (CEP TORBASI)',
  );
  assert.equal(
    summary.format(BOM, 'en'),
    'Main: Three Thread 260 gsm 65% Cotton 35% Poliester (GÖVDE) · Rib: 2*2 Rib 380 gsm 95% Cotton 5% Elastane (YAKA + KOL UCU + ETEK UCU) · Single Jersey: Jersey 150 gsm 100% Cotton (CEP TORBASI)',
  );
  // summarize() sonucu da aynı satırı verir; özet satır sonu içermez (kopyalanabilir).
  assert.equal(summary.format(summary.summarize(BOM), 'tr'), summary.format(BOM, 'tr'));
  assert.doesNotMatch(summary.format(BOM, 'tr'), /[\r\n]/);
});

test('rol etiketleri: türü tanınmayan kumaş yerleşim numarasıyla, tekrarlar sıra numarasıyla adlanır', () => {
  const rows = [
    material(),
    material({ componentId: '900010', categoryName: 'Interlock', labelPlacementName: '2.Fabric', isMain: false }),
    material({ componentId: '900011', categoryName: 'Pique', labelPlacementName: '3.Fabric', isMain: false }),
    material({ componentId: '900012', categoryName: 'Mesh', labelPlacementName: '', isMain: false }),
    material({ componentId: '900013', categoryName: '1x1 Rib', labelPlacementName: '', isMain: false }),
    material({ componentId: '900014', categoryName: 'Kaşkorse', labelPlacementName: '', isMain: false }),
  ];
  const items = summary.summarize(rows).items;
  assert.deepEqual(items.map(item => summary.roleLabel(item, 'tr')), ['Ana', 'Interlok', '3. Kumaş', 'Kumaş', 'Ribana', 'Ribana 2']);
  assert.deepEqual(items.map(item => summary.roleLabel(item, 'en')), ['Main', 'Interlock', 'Fabric 3', 'Fabric', 'Rib', 'Rib 2']);
});

test('ana kumaş isMain bayrağı yoksa yerleşim adından tanınır; ondalık gramaj dile göre yazılır', () => {
  const [item] = summary.summarize([material({ isMain: undefined, labelPlacementName: 'Main Fabric', weight: 182.5, componentName: '' })]).items;
  assert.equal(item.role, 'main');
  assert.equal(summary.formatItem(item, 'tr'), 'Ana: Three Thread 182,5 gsm (GÖVDE)');
  assert.equal(summary.formatItem(item, 'en'), 'Main: Three Thread 182.5 gsm (GÖVDE)');
});

test('imza: dilden ve satır sırasından bağımsız, kumaş seti değişince değişir', () => {
  const reversed = BOM.slice().reverse();
  assert.equal(summary.signature(BOM), summary.signature(reversed));
  assert.equal(summary.signature(BOM), '900001@260|900002@380|900003@150');
  const changed = BOM.map(row => (row.componentId === '900001' ? { ...row, weight: 280 } : row));
  assert.notEqual(summary.signature(changed), summary.signature(BOM));
  assert.equal(summary.signature([]), '');
  assert.equal(summary.format([], 'tr'), '');
});

test('tarayıcı: UMD global BLPlmFabricSummary, BLFabricCards üzerinden aynı özeti verir; DOM kullanılmaz', () => {
  const root = path.join(__dirname, '..', 'public');
  const sandbox = { console };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const file of ['fabric-cards-engine.js', 'plm-fabric-summary.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });
  }
  assert.ok(sandbox.BLPlmFabricSummary);
  assert.equal(sandbox.BLPlmFabricSummary.format(BOM, 'en'), summary.format(BOM, 'en'));
  const src = fs.readFileSync(path.join(root, 'plm-fabric-summary.js'), 'utf8');
  assert.doesNotMatch(src, /\bdocument\.|\bwindow\.|fetch\(/);
});

test('plm-temel BomComponent biçimi: sayısal componentId, null gramaj, üç durumlu isMain, library nesnesi', () => {
  // server/lib/plm/plm-fetchers.js normalizeBomComponent çıktısının biçimi (PR #1412, sentetik değerler).
  const rows = [
    { styleBomComponentId: 11, componentType: 'Material', componentId: 900001, componentCode: '', componentName: 'Synthetic fleece', mainCategoryName: 'Knit', categoryGroupName: 'Circular', categoryName: 'Three Thread', weight: 260, compositionTypeNames: ['65,00% Cotton', '35,00% Polyester'], labelPlacementName: 'Main Fabric', isMain: null, description: 'GÖVDE', prefix: '30/1 Ne', gauge: '', quantity: 1, library: { kind: 'material', materialId: 900001 } },
    { styleBomComponentId: 12, componentType: 'Material', componentId: 900002, componentCode: '', componentName: 'Synthetic rib', mainCategoryName: 'Knit', categoryGroupName: 'Circular', categoryName: '2*2 Rib', weight: null, compositionTypeNames: [], labelPlacementName: '2.Fabric', isMain: false, description: 'YAKA', prefix: '', gauge: '', quantity: 1, library: { kind: 'material', materialId: 900002 } },
    { styleBomComponentId: 13, componentType: 'Trim', componentId: 800001, componentName: 'Synthetic label', isMain: null, quantity: 1, library: { kind: 'trim', trimId: 800001 } },
  ];
  const result = summary.summarize(rows);
  assert.deepEqual(result.items.map(item => [item.materialId, item.role, item.gsm]), [['900001', 'main', 260], ['900002', 'rib', null]]);
  assert.equal(result.missingWeight, 1);
  assert.equal(result.missingComposition, 1);
  assert.equal(summary.format(rows, 'tr'), 'Ana: Three Thread 260 gsm 65% Pamuk 35% Polyester (GÖVDE) · Ribana: 2*2 Rib (YAKA)');
  assert.equal(summary.signature(rows), '900001@260|900002@');
});
