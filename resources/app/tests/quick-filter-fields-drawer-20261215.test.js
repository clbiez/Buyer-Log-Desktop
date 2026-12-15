'use strict';

/*
 * 2026-12-15 — HIZLI FİLTRE SEÇİMİ = ALANLAR ÇEKMECESİ, KOLEKSİYON FİLTRE KAPSAMI
 *
 * Kullanıcı talepleri (birebir):
 *   "quick filters ekranı da Sütun seçim ekranı ile aynı olsun, sadece görünüm bazlı
 *    tik atmak yerine hangi sütunların quick filters'da görüneceğini seçeyim."
 *   "koleksiyondaki tüm sütunlar quick filters alanında seçime açık gelmiyor, mesela
 *    onaylı üretici v.s. süzemiyorum."
 *   "Koleksiyon tablosunda fiyat sütununun filtrelemesinde sadece onaylılar, sadece
 *    onaysızlar gibi filtreleme özelliği getir. Compact görünümde sütunları
 *    filtreleyemiyorum."
 *
 * KORUNAN DAVRANIŞLAR
 *   1) CP, Siparişler ve Koleksiyon tek çekmeceyi kullanır: Alanlar çekmecesinin
 *      başlık/sütun ağacı ve araması, görünüm tikleri yerine tek "Hızlı filtre" tiki.
 *   2) Koleksiyon'da seçilebilir başlıklar tablo sütun filtresiyle aynı kümedir:
 *      türetilmiş Conf. Manufacturer / Best Price / Approved Mfr. Price / Model Sınıfı
 *      ve fiyat onayı dahil; filtre olmayan sütun (görsel, Endeksmatik, LFL) sunulmaz.
 *   3) Fiyat onayı tek kaynaktan (__confirmation__) okunur ve fiyat sütunlarının
 *      başlık filtresinde "Yalnız onaylılar / Yalnız onaysızlar" olarak sunulur.
 *   4) Kompakt görünümün birleşik fiyat hücreleri filtre düğmesi taşır ve içindeki
 *      alanın Detay görünümündeki filtresini açar.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'app.css'), 'utf8');
const SPREADSHEET_CSS = fs.readFileSync(path.join(ROOT, 'public', 'collection-spreadsheet.css'), 'utf8');
function between(start, end) {
  const a = APP.indexOf(start), b = APP.indexOf(end, a + start.length);
  assert.ok(a >= 0, 'Missing ' + start);
  assert.ok(b > a, 'Missing ' + end);
  return APP.slice(a, b);
}

function collectionQuickContext(saved) {
  const store = saved === undefined ? {} : { 'lcw.collection.quickDims.v1': JSON.stringify(saved) };
  const sandbox = {
    appLang: 'tr',
    renders: 0,
    opened: null,
    BLStorage: { getItem: key => (key in store ? store[key] : null), setItem: (key, value) => { store[key] = String(value); }, removeItem: key => { delete store[key]; } },
    kolColDefs: () => [
      { k: 'inStoreMonth', label: 'Model Budget Month' }, { k: 'durum', label: 'Durum' }, { k: 'urunTipi', label: 'Category' },
      { k: 'fob', label: 'FOB', money: true }, { k: 'endeksmatik', label: 'Endeksmatik', noFilter: true },
      { k: '__kc_1', label: 'Özel Sütun', custom: true },
    ],
    kolColumnLabel: col => col.label,
    kolSyntheticColLabel: key => ({ __bestPrice__: 'Best Price', __confirmedName__: 'Conf. Manufacturer', __confirmedPrice__: 'Approved Mfr. Price', __modelClass__: 'Model Sınıfı' })[key] || key,
    tableColumnGroupLabel: group => group,
    tableViewGroupCatalog: () => [
      { group: 'Model Detayları', label: 'Model Detayları', keys: ['__picture__', 'inStoreMonth', 'durum', 'urunTipi', '__modelClass__'] },
      { group: 'Fiyatlandırma', label: 'Fiyatlandırma', keys: ['__bestPrice__', '__confirmedName__', '__confirmedPrice__', '__lfl__', 'fob'] },
      { group: 'Endeksmatik & Avantaj', label: 'Endeksmatik & Avantaj', keys: ['endeksmatik'] },
    ],
    openQuickFilterFieldsMenu: spec => { sandbox.opened = spec; },
    renderKolQuickFilters: () => { sandbox.renders += 1; },
    document: { getElementById: () => null },
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(
    between('const KOL_CONFIRMED_NAME_FILTER_KEY = ', '/* #1079 WS6a')
    + between('function kolFilterMeta(', '/* Structured Fabric Card facets.')
    + between('const KOL_QUICK_DEFAULT_KEYS = ', 'function kolQuickScoped('), ctx);
  return { ctx, store };
}

test('Koleksiyon hızlı filtre kataloğu: türetilmiş fiyat sütunları ve fiyat onayı seçilebilir, filtre olmayanlar sunulmaz', () => {
  const { ctx } = collectionQuickContext();
  const catalog = vm.runInContext('kolQuickFilterCatalog()', ctx);
  const byGroup = Object.fromEntries(catalog.map(entry => [entry.group, entry.keys]));
  assert.deepEqual(byGroup['Model Detayları'], ['inStoreMonth', 'durum', 'urunTipi', '__modelClass__'], 'görsel sütunu başlık olamaz');
  assert.deepEqual(byGroup['Fiyatlandırma'], ['__bestPrice__', '__confirmedName__', '__confirmedPrice__', '__confirmation__', 'fob'],
    'Conf. Manufacturer (onaylı üretici) ve fiyat sütunları seçilebilir; fiyat onayı Approved Mfr. Price altında; LFL süzülemez');
  assert.ok(!byGroup['Endeksmatik & Avantaj'], 'noFilter sütunu (Endeksmatik) sunulmaz, boş başlık listelenmez');
  assert.deepEqual(byGroup.__kolQuickOther__, ['__kc_1'], 'katalogda olmayan özel sütun Diğer altında kalır');
  assert.equal(vm.runInContext("kolQuickFilterLabel('__confirmation__')", ctx), 'Fiyat onayı');
  assert.equal(vm.runInContext("kolQuickFilterLabel('__confirmedName__')", ctx), 'Conf. Manufacturer');
});

test('Koleksiyon hızlı filtre seçimi: varsayılan korunur, kayıtlı seçim tablo sırasıyla çizilir, bilinmeyen anahtar düşer', () => {
  let { ctx } = collectionQuickContext();
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('loadKolQuickDims()', ctx).map(dim => dim.key))), ['inStoreMonth', 'durum', 'urunTipi']);
  ({ ctx } = collectionQuickContext(['fob', '__confirmation__', 'yokOlanSutun', '__confirmedName__']));
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('loadKolQuickDims()', ctx).map(dim => dim.key))), ['__confirmedName__', '__confirmation__', 'fob']);
});

test('Koleksiyon çekmece sözleşmesi: tik anında kaydedilir ve şeridi çizer; varsayılana dön kişisel kaydı siler', () => {
  const { ctx, store } = collectionQuickContext();
  vm.runInContext('openKolQuickFiltersEditor()', ctx);
  const spec = ctx.opened;
  assert.equal(spec.id, 'koleksiyon');
  assert.equal(spec.isOn('durum'), true);
  assert.equal(spec.customized(), false);
  spec.set(['__confirmedName__', '__confirmation__'], true);
  spec.set(['durum'], false);
  assert.deepEqual(JSON.parse(store['lcw.collection.quickDims.v1']).sort(), ['__confirmation__', '__confirmedName__', 'inStoreMonth', 'urunTipi'].sort());
  assert.equal(spec.isOn('__confirmedName__'), true);
  assert.equal(spec.isOn('durum'), false);
  assert.equal(spec.customized(), true);
  assert.equal(ctx.renders, 2, 'her tik şeridi bir kez çizer');
  spec.reset();
  assert.equal(store['lcw.collection.quickDims.v1'], undefined);
  assert.equal(spec.isOn('durum'), true);
  assert.equal(spec.blockReason('fob'), '', 'Koleksiyon\'da başlık sınırı yoktur (önceki davranış)');
});

test('Fiyat sütunları ekrandaki fiyat metniyle süzülür; fiyat onayı tek kaynaktan okunur', () => {
  const ctx = vm.createContext({
    norm: value => String(value == null ? '' : value).trim(),
    kolConfirmedPricing: row => (row.approved ? { name: row.approved, price: row.price } : null),
    kolConfirmedDisplay: row => (row.approved ? { name: row.approved, price: row.price, isFallback: false } : row.best ? { name: 'BEST', price: row.best, isFallback: true } : null),
    kolBestPricing: row => (row.best ? { name: 'BEST', price: row.best } : null),
    kolFormatMoneyDisplay: value => Number(value).toFixed(2).replace('.', ','),
    kolColDefs: () => [], kolEffectiveValue: (row, key) => row[key], kolStatusSnapshotEnabled: () => true,
  });
  vm.runInContext(between('const KOL_CONFIRMED_NAME_FILTER_KEY = ', '/* #1079 WS6a') + between('function kolFilterValueReader(', 'function kolFilterMeta('), ctx);
  const value = vm.runInContext('kolFilterValue', ctx);
  const reader = vm.runInContext('kolFilterValueReader', ctx);
  assert.equal(reader('__bestPrice__')({ best: 4.2 }), value({ best: 4.2 }, '__bestPrice__'), 'satır okuyucusu ve kolFilterValue aynı kuralı paylaşır');
  assert.equal(value({ best: 4.2 }, '__bestPrice__'), '$4,20');
  assert.equal(value({ approved: 'ACME', price: 4.5, best: 4.2 }, '__confirmedPrice__'), '$4,50');
  assert.equal(value({ best: 4.2 }, '__confirmedPrice__'), '$4,20', 'onay yokken hücre Best Price referansını gösterir; filtre de aynısını görür');
  assert.equal(value({ approved: 'ACME', price: 4.5 }, '__confirmation__'), 'confirmed');
  assert.equal(value({ best: 4.2 }, '__confirmation__'), 'notConfirmed', 'Best Price referansı onay sayılmaz');
});

test('Fiyat onayı seçimi fiyat sütunlarının başlık filtresinde ve Kompakt hücrelerde sunulur', () => {
  assert.match(APP, /const KOL_APPROVAL_FILTER_HOST_KEYS = Object\.freeze\(\['targetPrice','fob','__bestPrice__','__confirmedName__','__confirmedPrice__','ydLanded','trLanded','__priceStrip__','__landedSummary__'\]\);/);
  const header = between('function openKolHeaderFilter(', "document.getElementById('kolClearColFiltersBtn')");
  assert.match(header, /if\(KOL_APPROVAL_FILTER_HOST_KEYS\.includes\(key\)\)\{panel\.insertAdjacentHTML\('afterbegin',kolApprovalFilterHtml\(\)\);bindKolApprovalFilter\(panel\);\}/);
  const approval = between('function kolApprovalFilterHtml(){', 'function kolCompactFilterKeys(');
  assert.match(approval, /'Yalnız onaylılar'/);
  assert.match(approval, /'Yalnız onaysızlar'/);
  assert.match(approval, /kolColFilters\[KOL_CONFIRMATION_FILTER_KEY\]=new Set\(\[value\]\)/, 'aynı __confirmation__ filtre kabı kullanılır');
  assert.match(approval, /releaseKolTransientTopRow\(\);saveKolColState\(\);panel\.remove\(\);renderKol\(\);/);
  assert.match(SPREADSHEET_CSS, /\.kolApprovalFilterOptions\{display:grid;grid-template-columns:auto 1fr 1fr;/);
});

test('Best Price ve Approved Mfr. Price başlıkları filtre düğmesi taşır; Kompakt birleşik hücreler alan filtresini açar', () => {
  const render = between('function renderKol()', "const kolCheckActive=");
  assert.match(render, /if\(d\.kind==='best'\) return `<th data-kcol="\$\{d\.k\}" data-kol-filter="__bestPrice__"[^`]*\$\{syntheticFilterBtn\('__bestPrice__',d\.label\)\}/);
  assert.match(render, /if\(d\.kind==='confirmedPrice'\) return `<th[^`]*\$\{syntheticFilterBtn\('__confirmedPrice__',d\.label\)\}/);
  assert.match(render, /const filterable=kolCompactFilterKeys\(d\)\.length>0\|\|KOL_APPROVAL_FILTER_HOST_KEYS\.includes\(d\.k\)/);
  assert.match(render, /class="thFilterBtn kolCompactFilterBtn\$\{filtered\?' filterActive':''\}" data-kol-compact="\$\{d\.k\}"/);
  assert.match(APP, /thead\.querySelectorAll\('\.kolCompactFilterBtn\[data-kol-compact\]'\)\.forEach/);
  const compact = between('function kolCompactFilterKeys(', '// ---- Koleksiyon: sütun başlığı değer filtresi');
  assert.match(compact, /KOL_FILTERABLE_SYNTHETIC_KEYS\.includes\(key\)\|\|kolColDefs\(\)\.some\(col=>col\.k===key&&!col\.noFilter\)/);
  assert.match(compact, /panel\.remove\(\);openKolHeaderFilter\(button\.dataset\.kolCompactField,anchorEl\);/, 'alan seçilince Detay görünümündeki filtre açılır');
});

test('Filtre profili türetilmiş sütun ve fiyat onayı filtrelerini düşürmez', () => {
  assert.match(APP, /if\(\(kolColDefs\(\)\.some\(c=>c\.k===k\)\|\|KOL_FILTERABLE_SYNTHETIC_KEYS\.includes\(k\)\|\|k===KOL_CONFIRMATION_FILTER_KEY\) && Array\.isArray\(vals\) && vals\.length\) kolColFilters\[k\]=kolCanonicalFilterSelection\(k,vals\);/);
});

test('Ortak hızlı filtre çekmecesi Alanlar çekmecesinin yapısını tek tik sütunuyla kullanır', () => {
  const drawer = between('let quickFilterFieldsSpec=null;', 'window.BLQuickFilterFields=Object.freeze(');
  assert.match(drawer, /class="tableFieldsGroupToggle" data-table-fields-toggle=/, 'aynı açılır başlık satırı');
  assert.match(drawer, /<span class="tableFieldsPresetHead isActive">\$\{escapeHtml\(quickHead\)\}<\/span>/, 'tek "Hızlı filtre" sütun başlığı');
  assert.doesNotMatch(drawer, /TABLE_FIELDS_PRESETS/, 'Odak/Genişletilmiş/Tümü tikleri yoktur');
  assert.match(drawer, /applyTableFieldsSearch\(menu,stateKey\)/, 'arama Alanlar çekmecesinin süzgecini kullanır');
  assert.match(drawer, /const stateKey=`qf:\$\{spec\.id\}`/, 'arama/açık başlık durumu Alanlar çekmecesinden ayrı tutulur');
  assert.match(drawer, /closeQuickFilterFieldsMenu\(\);closeTableFieldsMenu\(\);/, 'iki çekmece üst üste açılmaz');
  assert.match(APP, /closeTableFieldsMenu\(\);closeQuickFilterFieldsMenu\(\);/);
  assert.match(drawer, /tableFieldsCheckbox\(`data-qf-fields-group=/, 'başlık tiki tümünü seçer/kaldırır (üç durumlu)');
  assert.match(CSS, /\.quickFilterFieldsMenu \.tableFieldsChecks\{grid-template-columns:104px;\}/);
  assert.match(APP, /wrap\.querySelector\('#kolQuickFiltersEdit'\)\?\.addEventListener\('click',\(\)=>openKolQuickFiltersEditor\(\)\);/);
  assert.doesNotMatch(APP, /quickFilterEditorCard|_kolQuickFiltersModal/, 'eski Koleksiyon penceresi kalmamalı');
});

test('Hızlı filtre sayımı sütunu başlık başına bir kez çözer (5.000 satırda L2 kapısı)', () => {
  assert.match(APP, /function kolFilterValue\(row,key\)\{return kolFilterValueReader\(key\)\(row\);\}/);
  const scoped = between('function kolQuickScoped(', 'function renderKolQuickFilters(');
  assert.match(scoped, /\.map\(\(\[k,set\]\)=>\[set,kolFilterValueReader\(k\)\]\)/);
  assert.doesNotMatch(scoped, /kolFilterValue\(r,/, 'satır başına sütun araması (kolColDefs().find) sıcak yola dönmemeli');
  const strip = between('function renderKolQuickFilters(){', '// ================= PRICING PREFLIGHT');
  assert.doesNotMatch(strip, /kolFilterValue\(r,/);
});
