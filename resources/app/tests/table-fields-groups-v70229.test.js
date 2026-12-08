'use strict';

/* v7.0.229 — Alanlar (ana başlık) katmanı, CP/Orders/Koleksiyon ana başlık
   düzeni; kaldırılan Koleksiyon Checklist sütunlarının temizlenmesi.
   Korunan davranışlar:
   - CP / Orders / Koleksiyon sütunları kullanıcının verdiği ana başlık ve sıra
     düzeninde tanımlıdır; Sipariş Tipi ve Buying Numunesi Koleksiyon
     tablosunda sütun değildir (satırdaki alan yaşar).
   - Kayıtlı sütun sırası sürüm geçişinde korunur; yeni varsayılan yalnız daha
     önce kişisel yerleşim kaydı olmayan kullanıcıya uygulanır.
   - Alanlar katmanı Odak / Genişletilmiş tanımlarını değiştirmez; döngü
     Preset → Tümü → Gizli → Preset şeklindedir.
   - Kaldırılan Koleksiyon Checklist sütunları (checklist:true) yüklemede atılır. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const APP = read('public/app-main.js');
const INDEX = read('public/index.html');
const plain = value => JSON.parse(JSON.stringify(value));

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} bulunmalı`);
  const open = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`${name} kapanmıyor`);
}
function extractConst(source, name) {
  const start = source.indexOf(`const ${name} =`) >= 0 ? source.indexOf(`const ${name} =`) : source.indexOf(`const ${name}=`);
  assert.ok(start >= 0, `${name} bulunmalı`);
  const end = source.indexOf(';\n', start);
  return source.slice(start, end + 1);
}
function columnBlock(startMarker, endMarker) {
  const block = APP.slice(APP.indexOf(startMarker), APP.indexOf(endMarker));
  return [...block.matchAll(/\{k:'([^']+)'[^\n]*?group:'([^']+)'/g)].map(match => [match[1], match[2]]);
}

test('CP ana başlıkları ve varsayılan sıra kullanıcı düzeniyle birebir', () => {
  const cols = columnBlock('const CP_COLS = [', 'const ORDERS_STATUS_COL');
  assert.deepEqual(cols, [
    ['Priority', 'Öncelik'],
    ['PLM Numune', 'PLM Numune'],
    ['Merch Marka Yaş Grup Kod', 'Marka Detayları'], ['Merch Alt Grup Kod', 'Marka Detayları'], ['Buyer Grup (TR)', 'Marka Detayları'], ['Buyer', 'Marka Detayları'],
    ['__picture', 'Model Detayları'], ['Line', 'Model Detayları'], ['Ürün Tanım', 'Model Detayları'], ['Category', 'Model Detayları'], ['PLM ID', 'Model Detayları'], ['Model Name', 'Model Detayları'], ['Artwork Detail', 'Model Detayları'], ['Fabric (PLM)', 'Model Detayları'], ['C.Code', 'Model Detayları'], ['Colour', 'Model Detayları'], ['Special Code', 'Model Detayları'],
    ['Season', 'Sipariş Detayları'], ['Country', 'Sipariş Detayları'], ['Manufacturer', 'Sipariş Detayları'], ['Sub-Manufacturer', 'Sipariş Detayları'], ['Order Code', 'Sipariş Detayları'], ['Importance', 'Sipariş Detayları'], ['FOB ($)', 'Sipariş Detayları'], ['Supp. FOB', 'Sipariş Detayları'], ['Order Quantity', 'Sipariş Detayları'], ['Shipment Quantity', 'Sipariş Detayları'], ['Remaining Units', 'Sipariş Detayları'], ['%', 'Sipariş Detayları'],
    ['Licensor', 'Lisans Detayları'], ['License', 'Lisans Detayları'],
    ['Original Ex-factory', 'Tarihler'], ['OPD', 'Tarihler'], ['Ex-factory', 'Tarihler'], ['LT', 'Tarihler'], ['Retail Date', 'Tarihler'], ['Ex→Retail', 'Tarihler'], ['In-Store (Model Budget)', 'Tarihler'],
    ['Kumaş Tipi', 'Kumaş Detayları'], ['Kumaş Kategorisi', 'Kumaş Detayları'], ['Kumaşçı Ülkesi', 'Kumaş Detayları'], ['Kumaşçı', 'Kumaş Detayları'], ['Karışım', 'Kumaş Detayları'], ['İplik No', 'Kumaş Detayları'], ['Gramaj', 'Kumaş Detayları'],
    ['Del. Type', 'Lojistik'], ['STATUS', 'Lojistik'], ['Buying Son Onay Tarihi', 'Lojistik'], ['HANDOVER Tarihi', 'Lojistik'], ['Ant. Arrival', 'Lojistik'],
    // v20261121: aşama tahmini bilgi sütunları (varsayılan gizli).
    ['Stage ETA', 'Lojistik'], ['Current Stage', 'Lojistik'],
    ['Notes', 'Notlar'], ['Ek Not', 'Notlar'], ['__personalOrderNote', 'Notlar'],
  ]);
  // Original Ex-F. ayrı ASAS Dates alanıdır; iki satır üreticisi de kullanır.
  assert.equal((APP.match(/'Original Ex-factory':o\.originalExFactoryDate\|\|null, 'Ex-factory':o\.ex/g) || []).length, 2);
});

test('Orders Sipariş Durumu Sipariş Detayları başlığının başında durur', () => {
  const context = { ORDERS_STATUS_COL: { k: 'Active/Inactive', group: 'Sipariş Detayları' } };
  vm.runInNewContext(`${extractFunction(APP, 'ordersColumnsFromCp')};this.fn=ordersColumnsFromCp;`, context);
  const out = context.fn([{ k: 'Priority' }, { k: 'Buyer' }, { k: 'Season' }, { k: 'Country' }]);
  // v20261116: Priority Siparişler'e döndü (Öncelik başlığı başta); Sipariş Durumu yine Season'dan önce.
  assert.deepEqual(plain(out.map(c => c.k)), ['Priority', 'Buyer', 'Active/Inactive', 'Season', 'Country']);
});

test('Koleksiyon ana başlıkları; Sipariş Tipi ve Buying Numunesi tabloda yok, alan satırda yaşar', () => {
  const cols = columnBlock('const KOL_COLS = [', 'let kolCustomCols');
  const keys = cols.map(([key]) => key);
  assert.ok(!keys.includes('mbOrderType'));
  assert.ok(!keys.includes('buyingSampleManufacturer'));
  const groups = Object.fromEntries(cols);
  assert.deepEqual(['mag', 'mmyg', 'buyingGroup', 'buyer'].map(k => groups[k]), Array(4).fill('Marka Detayları'));
  assert.equal(groups.not, 'Notlar');
  assert.deepEqual(['licensor', 'lisans', 'royalty', 'hologramCost'].map(k => groups[k]), Array(4).fill('Lisans Detayları'));
  assert.deepEqual(['country', 'delType', 'exFactory', 'retail', 'exToRetail', 'inStore'].map(k => groups[k]), Array(6).fill('Tarihler & Sevkiyat'));
  assert.deepEqual(['targetPrice', 'fob'].map(k => groups[k]), ['Fiyatlandırma', 'Fiyatlandırma']);
  assert.deepEqual(['endeksmatik', 'ydLanded', 'trLanded'].map(k => groups[k]), Array(3).fill('Endeksmatik & Avantaj'));
  const migrate = extractFunction(APP, 'migrateKolRow');
  assert.match(migrate, /'mbOrderType'/);
  assert.match(migrate, /'buyingSampleManufacturer'/);
  // Onaylı Fiyat → Onaylı Üretici Fiyatı
  assert.match(APP, /__confirmedPrice__:\{kind:'confirmedPrice',label:'Approved Mfr\. Price',group:'Fiyatlandırma'\}/);
  assert.match(APP, /'Approved Mfr\. Price':'Onaylı Üretici Fiyatı'/);
});

test('Koleksiyon varsayılan sırası kullanıcı düzenini izler; Tarihler doğrudan Fiyatlandırma ile devam eder', () => {
  const fn = extractFunction(APP, 'kolDefaultDisplayOrder');
  const preferred = fn.slice(fn.indexOf('const preferred=['), fn.indexOf('];', fn.indexOf('const preferred=[')));
  assert.doesNotMatch(preferred, /checklist/i, 'checklist sütunları kaldırıldı');
  const keys = [...preferred.matchAll(/'([^']+)'/g)].map(match => match[1]);
  assert.deepEqual(keys, [
    'mag', 'mmyg', 'buyingGroup', 'buyer',
    'season', 'inStoreWeek', 'inStoreMonth', 'durum', 'productMainDefinition', 'urunTipi', 'plmId', 'modelKod', 'colourCode', 'colour', 'specialCode', 'line', 'artworkDetail', 'fabric',
    // Model Sınıfı (salt okunur, türetilmiş): Kumaş'ın sağında, Model Detayları grubunda.
    '__modelClass__', 'assortment', 'fit', 'quantity',
    'not',
    'licensor', 'lisans', 'royalty', 'hologramCost',
    'country', 'delType', 'exFactory', 'retail', 'exToRetail', 'inStore',
    // #798: fiyat referansları ve sezon etkisi Fiyatlandırma grubunda, onaylı fiyat ile FOB arasında.
    'targetPrice', '__bestPrice__', '__confirmedName__', '__confirmedPrice__', '__previousSeason__', '__lfl__', '__seasonImpact__', 'fob',
    'endeksmatik', 'ydLanded', 'trLanded',
  ]);
});

test('CP / Orders layout migrasyonu kayıtlı kullanıcı sırasına dokunmaz ve yalnız sürüm damgasını yazar', () => {
  const context = {
    COLS_BY_TABLE: { cp: [{ k: 'A' }, { k: 'B' }, { k: 'C' }], orders: [{ k: 'S' }, { k: 'A' }] },
  };
  vm.runInNewContext(`${extractConst(APP, 'CP_ORDERS_COLUMN_LAYOUT_VERSION')}const COLUMN_LAYOUT_REGROUP=new Set();${extractFunction(APP, 'migrateCpOrdersColumnLayout')};this.fn=migrateCpOrdersColumnLayout;this.regroup=COLUMN_LAYOUT_REGROUP;this.version=CP_ORDERS_COLUMN_LAYOUT_VERSION;`, context);
  const saved = {
    cp: { order: ['C', '__db_1', 'A', 'B', '__f_1'], hidden: ['B'], widthPx: { A: 120 } },
    orders: { order: ['A', 'S'], hidden: [], widthPx: {} },
  };
  const before = plain({ cp: saved.cp, orders: saved.orders });
  assert.equal(context.fn(saved), true);
  assert.deepEqual(plain(saved.cp), before.cp);
  assert.deepEqual(plain(saved.orders), before.orders);
  assert.equal(saved._layout.cpOrders, context.version);
  assert.equal(context.regroup.size, 0);
  saved.cp.order = ['B', 'A', 'C'];
  assert.equal(context.fn(saved), false);
  assert.deepEqual(plain(saved.cp.order), ['B', 'A', 'C']);
  assert.match(extractFunction(APP, 'loadAutoTableColumnState'), /if\(migrateCpOrdersColumnLayout\(saved\)\)writeAutoTableColumnStateSnapshot\(\);/);
});

test('Koleksiyon layout migrasyonu kayıtlı sırayı yeni varsayılana zorla sıfırlamaz', () => {
  const load = extractFunction(APP, 'loadKolColState');
  assert.match(APP, /const KOL_COL_LAYOUT_VERSION = 7;/);
  assert.doesNotMatch(load, /kolResetDisplayOrderKeepingCustom/);
  assert.match(load, /kolColOrder = kolNormalizeDisplayOrder\(obj\.order\)/);
  assert.match(load, /obj\.layoutVersion=KOL_COL_LAYOUT_VERSION/);
});

test('eski başlık adları yeni kanonik başlığa katılır; görünen ad TR/EN', () => {
  const context = { appLang: 'en', L: value => value };
  vm.runInNewContext(`${extractConst(APP, 'TABLE_COLUMN_GROUP_LABELS')}${extractConst(APP, 'LEGACY_COLUMN_GROUP_ALIASES')}${extractFunction(APP, 'canonicalColumnGroup')}${extractFunction(APP, 'tableColumnGroupLabel')};this.canonical=canonicalColumnGroup;this.label=tableColumnGroupLabel;this.setLang=v=>{appLang=v;};`, context);
  assert.equal(context.canonical('Order Info'), 'Sipariş Detayları');
  assert.equal(context.canonical('  kumaş '), 'Kumaş Detayları');
  assert.equal(context.canonical('Database'), 'Database');
  assert.equal(context.label('Marka Detayları'), 'Brand Details');
  context.setLang('tr');
  assert.equal(context.label('Order Info'), 'Sipariş Detayları');
});

function fieldsHarness(options = {}) {
  const store = {};
  const context = {
    appLang: 'tr',
    BLStorage: { getItem: key => store[key] ?? null, setItem: (key, value) => { store[key] = value; } },
    catalog: options.catalog || [
      { group: 'Model Detayları', keys: ['PLM ID', 'Model Name'] },
      { group: 'Kumaş Detayları', keys: ['Kumaş Tipi', 'Gramaj'] },
    ],
    presets: options.presets || { focus: ['PLM ID', 'Model Name'], extended: ['PLM ID', 'Model Name', 'Gramaj'], all: ['PLM ID', 'Model Name', 'Kumaş Tipi', 'Gramaj'] },
    toasts: [],
  };
  vm.runInNewContext(`
    const LEGACY_COLUMN_GROUP_ALIASES={};
    ${extractFunction(APP, 'canonicalColumnGroup')}
    const tableViewLastAppliedPreset=Object.create(null);
    let hidden=new Set();
    function tableViewAllKeys(){return ['PLM ID','Model Name','Kumaş Tipi','Gramaj'];}
    function tableViewGroupCatalog(){return catalog;}
    function tableViewPresetKeys(tableKey,preset){return presets[preset];}
    function tableViewHiddenKeys(){return hidden;}
    function showToast(message){toasts.push(message);}
    function tableViewApplyVisibility(tableKey,visible){hidden=new Set(tableViewAllKeys().filter(key=>!visible.has(key)));return true;}
    function renderTableViewContext(){}
    ${extractConst(APP, 'TABLE_GROUP_OVERRIDES_KEY')}
    ${extractFunction(APP, 'tableGroupOverridesStored')}
    ${extractFunction(APP, 'tableGroupOverrides')}
    ${extractFunction(APP, 'saveTableGroupOverride')}
    ${extractFunction(APP, 'tableViewApplyGroupOverrides')}
    ${extractFunction(APP, 'tableViewEffectiveKeys')}
    ${extractFunction(APP, 'tableViewPresetState')}
    ${extractFunction(APP, 'tableGroupMode')}
    ${extractFunction(APP, 'tableViewBasePreset')}
    ${extractFunction(APP, 'tableViewPresetName')}
    ${extractFunction(APP, 'tableGroupModeLabel')}
    ${extractFunction(APP, 'tableGroupNextMode')}
    ${extractFunction(APP, 'cycleTableGroupMode')}
    function applyTableViewPreset(tableKey,preset){tableViewLastAppliedPreset[tableKey]=preset;return tableViewApplyVisibility(tableKey,new Set(tableViewEffectiveKeys(tableKey,preset)));}
    function resetTableColumnGroupOverrides(){return false;}
    function activeTableInfo(){return null;}
    ${extractFunction(APP, 'resetTableGroupOverrides')}
    this.api={applyTableViewPreset,cycleTableGroupMode,tableGroupModeLabel,tableViewPresetState,tableViewEffectiveKeys,resetTableGroupOverrides,visible:()=>tableViewAllKeys().filter(key=>!hidden.has(key))};
  `, context);
  return { ...context.api, store, toasts: context.toasts };
}

test('Alanlar: Odak → Kumaş: Odak → Tümü → Gizli → Odak; Odak tanımı değişmez', () => {
  const api = fieldsHarness();
  api.applyTableViewPreset('cp', 'focus');
  assert.equal(api.tableGroupModeLabel('cp', 'Kumaş Detayları'), 'Odak');
  api.cycleTableGroupMode('cp', 'Kumaş Detayları');
  assert.equal(api.tableGroupModeLabel('cp', 'Kumaş Detayları'), 'Tümü');
  assert.deepEqual(plain(api.visible()), ['PLM ID', 'Model Name', 'Kumaş Tipi', 'Gramaj']);
  // Görünüm hâlâ Odak sayılır (Odak + Alanlar katmanı); Odak'ın kendi tanımı aynıdır.
  assert.equal(api.tableViewPresetState('cp'), 'focus');
  assert.ok(!Object.keys(api.store).some(key => key.startsWith('lcw.tableViewFocus')));
  api.cycleTableGroupMode('cp', 'Kumaş Detayları');
  assert.equal(api.tableGroupModeLabel('cp', 'Kumaş Detayları'), 'Gizli');
  assert.deepEqual(plain(api.visible()), ['PLM ID', 'Model Name']);
  api.cycleTableGroupMode('cp', 'Kumaş Detayları');
  assert.equal(api.tableGroupModeLabel('cp', 'Kumaş Detayları'), 'Odak');
  assert.deepEqual(api.store['lcw.tableGroupOverrides.v1'], '{}');
});

test('Alanlar katmanı preset değişiminde korunur; Tümü görünümünde ara Tümü adımı atlanır', () => {
  const api = fieldsHarness();
  api.applyTableViewPreset('cp', 'focus');
  api.cycleTableGroupMode('cp', 'Kumaş Detayları');
  api.applyTableViewPreset('cp', 'extended');
  assert.deepEqual(plain(api.visible()), ['PLM ID', 'Model Name', 'Kumaş Tipi', 'Gramaj']);
  api.resetTableGroupOverrides('cp');
  assert.deepEqual(plain(api.visible()), ['PLM ID', 'Model Name', 'Gramaj']);
  api.applyTableViewPreset('cp', 'all');
  api.cycleTableGroupMode('cp', 'Model Detayları');
  assert.equal(api.tableGroupModeLabel('cp', 'Model Detayları'), 'Gizli');
  api.cycleTableGroupMode('cp', 'Model Detayları');
  assert.equal(api.tableGroupModeLabel('cp', 'Model Detayları'), 'Tümü');
});

test('Alanlar son görünür başlığı gizlemez', () => {
  const api = fieldsHarness();
  api.applyTableViewPreset('cp', 'focus');
  assert.equal(api.cycleTableGroupMode('cp', 'Model Detayları'), true); // → Tümü
  api.cycleTableGroupMode('cp', 'Model Detayları'); // → Gizli: hiç sütun kalmaz
  assert.equal(api.toasts.length, 1);
  assert.deepEqual(plain(api.visible()), ['PLM ID', 'Model Name']);
});

test('Üç tabloda her görünümün sağındaki kalem Alanlar ekranını açar ve TR/EN erişilebilirdir', () => {
  for (const key of ['cp', 'orders', 'koleksiyon']) {
    for (const view of ['focus', 'extended', 'all']) {
      const row = INDEX.split('\n').find(line => line.includes(`data-table-view-preset="${view}" data-table-key="${key}"`));
      assert.ok(row, `${key}/${view} görünümü bulunur`);
      assert.match(row, /class="blViewPresetRow"/);
      assert.match(row, new RegExp(`</button><button type="button" class="tableFieldsBtn blViewEdit" data-table-fields="${key}" data-fields-view="${view}"`));
      assert.match(row, /aria-haspopup="dialog"/);
      assert.match(row, /data-i18n-aria-label-tr="Alanları düzenle" data-i18n-aria-label-en="Edit fields"/);
      assert.match(row, /<use href="#i-pencil"\/>/);
    }
  }
  assert.doesNotMatch(INDEX, /class="tableViewPreset tableFieldsBtn"/);
  assert.match(APP, /document\.addEventListener\('click',event=>\{\s*const button=event\.target\.closest\?\.\('\[data-table-fields\]'\)/);
  assert.match(read('public/user-storage.js'), /'lcw\.tableGroupOverrides\.'/);
  assert.match(read('server/lib/user-preferences.js'), /'lcw\.tableGroupOverrides\.'/);
});

test('Kaldırılan Koleksiyon Checklist sütunları yüklemede atılır; diğer özel sütunlar korunur', () => {
  const context = {};
  vm.runInNewContext(`const KOL_COLS=[{k:'season'}];${extractFunction(APP, 'kolWithoutRetiredChecklistCols')}${extractFunction(APP, 'kolNormalizeCustomCols')};this.normalize=kolNormalizeCustomCols;`, context);
  const out = plain(context.normalize([
    { k: 'c_1', label: 'Not A' },
    { k: 'c_2', label: 'Fabric Test', checklist: true },
    { k: 'season', label: 'Sistem anahtarı' },
  ]));
  assert.deepEqual(out.map(c => c.k), ['c_1']);
  assert.equal(out[0].checklist, undefined, 'normalize edilen sütun checklist bayrağı taşımaz');
  assert.doesNotMatch(extractFunction(APP, 'kolColumnGroupFor'), /Checklist/);
  assert.doesNotMatch(APP, /function kolChecklistCellHtml\(|function kolSetChecklistStatus\(|KOL_CHECKLIST_STATUSES/);
});

test('Alanlar çekmecesi: Tümü de tiklenir; hariç tutulanlar ayrı saklanır, yeni sütunlar Tümü\'ye girer', () => {
  const store = {};
  const context = { BLStorage: { getItem: key => store[key] ?? null, setItem: (key, value) => { store[key] = value; } }, allKeys: ['A', 'B', 'C'], COLS_BY_TABLE: { cp: [] } };
  vm.runInNewContext(`
    ${extractConst(APP, 'TABLE_VIEW_FOCUS_KEY')}
    ${extractConst(APP, 'TABLE_VIEW_EDITABLE_PRESETS')}
    function tableViewAllKeys(){return allKeys;}
    function tableViewFocusKeys(){return ['A'];}
    function tableViewDefaultExtendedKeys(){return ['A','B'];}
    ${extractFunction(APP, 'tableViewPresetStored')}
    ${extractFunction(APP, 'tableViewSavedPresetKeys')}
    ${extractFunction(APP, 'tableViewAllHiddenKeys')}
    ${extractFunction(APP, 'tableViewPresetKeys')}
    ${extractFunction(APP, 'saveTableViewPreset')}
    this.keys=tableViewPresetKeys;this.save=saveTableViewPreset;`, context);
  assert.equal(context.save('cp', 'all', ['A', 'C']), true);
  assert.deepEqual(plain(context.keys('cp', 'all')), ['A', 'C']);
  assert.deepEqual(JSON.parse(store['lcw.tableViewFocus.v1']).cp, { allHidden: ['B'] });
  context.allKeys.push('D');
  assert.deepEqual(plain(context.keys('cp', 'all')), ['A', 'C', 'D']);
  assert.equal(context.save('cp', 'focus', ['C']), true);
  assert.deepEqual(plain(context.keys('cp', 'focus')), ['C']);
  assert.equal(context.save('cp', 'extended', []), false);
  // defaultAllHidden (ör. FOB sonrası ayrıntıları): Tümü'ye kendiliğinden girmez; kullanıcı eklerse allShown'da kalır.
  context.allKeys.splice(0, Infinity, 'A', 'P1', 'P2');
  context.COLS_BY_TABLE.orders = [{ k: 'A' }, { k: 'P1', defaultAllHidden: true }, { k: 'P2', defaultAllHidden: true }];
  assert.deepEqual(plain(context.keys('orders', 'all')), ['A']);
  assert.equal(context.save('orders', 'all', ['A', 'P2']), true);
  assert.deepEqual(plain(context.keys('orders', 'all')), ['A', 'P2']);
  assert.deepEqual(JSON.parse(store['lcw.tableViewFocus.v1']).orders, { allHidden: ['P1'], allShown: ['P2'] });
  assert.equal(context.save('orders', 'all', ['A']), true);
  assert.deepEqual(plain(context.keys('orders', 'all')), ['A']);
  assert.deepEqual(JSON.parse(store['lcw.tableViewFocus.v1']).orders, { allHidden: ['P1', 'P2'] });
});

test('Alanlar çekmecesi: başlık açılır, tikler, düzenle / formül / sil ve ekleme komutları; sıralama başlık içinde', () => {
  const fn = extractFunction(APP, 'renderTableFieldsMenu');
  assert.match(fn, /data-table-fields-toggle=/);
  assert.match(fn, /data-table-fields-preset="\$\{preset\}"/);
  assert.match(fn, /data-table-fields-group-preset=/);
  assert.match(fn, /data-table-fields-formula=/);
  assert.match(fn, /data-table-fields-rename=/);
  assert.match(fn, /data-table-fields-delete=/);
  assert.match(fn, /dragged\.dataset\.group===row\.dataset\.group/);
  assert.doesNotMatch(fn, /<section/, 'section öğeleri sayfa görünümü kuralıyla gizlenir');
  const move = extractFunction(APP, 'tableFieldsMoveColumn');
  assert.match(move, /if\(key==='__picture__'\|\|targetKey==='__picture__'\)return false;/);
  assert.match(move, /cs\.order=order;saveAutoTableColumnState\(\);/);
  assert.match(extractFunction(APP, 'tableFieldsKolPlan'), /return kolNormalizeDisplayOrder\(order\);/);
  assert.match(move, /const next=tableFieldsKolPlan\(key,targetKey,after,targetGroup\);/);
  assert.match(move, /kolColOrder=next;saveKolColState\(\);/);
  const del = extractFunction(APP, 'tableFieldsDeleteColumn');
  assert.match(del, /removeFormulaColumn\(/);
  assert.match(del, /removeCpModelColumn\(/);
  assert.match(del, /removeCpNoteColumn\(/);
  assert.match(del, /kolRemoveCustomColumn\(key,done\)/);
  // Çekmeceden açılan diyaloglar çekmeceyi kapatmaz.
  assert.match(extractFunction(APP, 'openTableFieldsMenu'), /\.warnOverlay,\.modalCard,\[aria-modal="true"\]/);
});

test('Alanlar çekmecesi: Koleksiyon serbest sütunu başka başlığa sürüklenince başlığı kendiliğinden değişir', () => {
  // Sistem sütunlarının başlığı sabit; serbest sütun başlığını soldaki komşusundan alır.
  // z, Endeksmatik gibi normalizasyonda her zaman sona sabitlenen başlıktır.
  const fixed = { a1: 'A', a2: 'A', b1: 'B', b2: 'B', z: 'Z' };
  const saved = [];
  const context = {
    appLang: 'tr', kolColOrder: ['a1', 'a2', 'b1', 'b2', 'x', 'z'], toasts: [],
    kolDefaultDisplayOrder: () => ['a1', 'a2', 'b1', 'b2', 'x', 'z'],
    kolNormalizeDisplayOrder: order => [...order.filter(key => key !== 'z'), 'z'],
    kolColumnGroupFor: (key, order) => {
      if (fixed[key]) return fixed[key];
      for (let i = order.indexOf(key) - 1; i >= 0; i -= 1) if (fixed[order[i]]) return fixed[order[i]];
      return 'A';
    },
    saveKolColState: () => saved.push(context.kolColOrder.slice()),
    showToast: message => context.toasts.push(message),
    tableFieldsRerender: () => {},
    tableFieldsColumn: (_table, key) => ({ kind: fixed[key] ? 'system' : 'custom' }),
    // Bu test serbest sütun davranışını sınar; sistem sütunu kişisel başlık
    // eşlemesi table-fields-cross-group-heading testindedir.
    tableFieldsKolSystemMovable: () => false,
  };
  vm.runInNewContext(`${extractFunction(APP, 'tableFieldsCanChangeGroup')}${extractFunction(APP, 'tableFieldsKolPlan')}${extractFunction(APP, 'tableFieldsMoveColumn')};this.move=tableFieldsMoveColumn;this.can=tableFieldsCanChangeGroup;this.plan=tableFieldsKolPlan;`, context);
  assert.equal(context.can('koleksiyon', 'x'), true);
  assert.equal(context.can('koleksiyon', 'b1'), false);
  // B başlığındaki x, A'nın son sütununun ardına bırakılır → A başlığına geçer.
  assert.equal(context.move('koleksiyon', 'x', 'a2', true, 'A'), true);
  assert.deepEqual(plain(context.kolColOrder), ['a1', 'a2', 'x', 'b1', 'b2', 'z']);
  assert.equal(context.kolColumnGroupFor('x', context.kolColOrder), 'A');
  // B'nin ilk sütununun ÖNÜNE bırakılırsa soldaki A'ya düşerdi; B'de kalacak taraf seçilir.
  assert.equal(context.move('koleksiyon', 'x', 'b1', false, 'B'), true);
  assert.deepEqual(plain(context.kolColOrder), ['a1', 'a2', 'b1', 'x', 'b2', 'z']);
  assert.equal(context.kolColumnGroupFor('x', context.kolColOrder), 'B');
  assert.equal(saved.length, 2);
  // Sona sabitlenen başlık serbest sütunu tutamaz: plan yok, çekmece hedefi kabul etmez.
  assert.equal(context.plan('x', 'z', true, 'Z'), null);
  assert.equal(context.plan('x', 'z', false, 'Z'), null);
  assert.equal(context.move('koleksiyon', 'x', 'z', true, 'Z'), false);
  assert.equal(saved.length, 2);
  const fn = extractFunction(APP, 'renderTableFieldsMenu');
  assert.match(fn, /data-table-fields-drop-group=/);
  assert.match(fn, /dragged\.dataset\.crossGroup==='1'/);
  assert.match(fn, /crossFits\(row\.dataset\.tableFieldsCol,row\.dataset\.group\)/);
  assert.match(fn, /dragged\.dataset\.group!==group&&crossFits\(target,group\)/);
  assert.match(fn, /Drag a column onto another heading to move it there/);
  assert.match(fn, /Bir sütunu başka bir başlığa sürükleyerek o başlığa taşıyın/);
  // Tutamaç yazı tipine bağlı '⋮⋮' karakterleri yerine 2×3 noktalı SVG ikondur.
  assert.match(fn, /class="tableFieldsDrag[^"]*" aria-hidden="true"><svg class="ic"><use href="#i-grip"\/><\/svg><\/span>/);
  assert.doesNotMatch(fn, /⋮⋮/);
  assert.match(INDEX, /<symbol id="i-grip" viewBox="0 0 24 24">/);
});
