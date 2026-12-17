'use strict';

/* PLM kumaş görünümleri (public/plm-fabric-card.js) — model kartı kumaş bölümü
   ve toplu alım fırsatları. Bölüm HTML'i saf motorlarla tarayıcı bağlamında
   (vm) üretilir; bağlantılar kaynak sözleşmesiyle denetlenir.
   Tüm veriler sentetiktir: gerçek model, kumaş, tedarikçi ya da PLM cevabı yok. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadCard(lang, extra) {
  const sandbox = { appLang: lang, console, Map, Set, Promise, ...(extra || {}) };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const file of ['public/fabric-cards-engine.js', 'public/plm-fabric-summary.js', 'public/plm-fabric-bulk.js', 'public/plm-fabric-card.js']) {
    vm.runInContext(read(file), sandbox, { filename: file });
  }
  return sandbox;
}

const FABRICS = [
  { componentType: 'Material', componentId: 900001, componentCode: 'SYN-001', categoryName: 'Three Thread', categoryGroupName: 'Circular', weight: 260, compositionTypeNames: ['65,00% Cotton', '35,00% Polyester'], labelPlacementName: 'Main Fabric', isMain: true, description: 'GÖVDE' }, // i18n-ignore
  { componentType: 'Material', componentId: 900002, componentCode: 'SYN-002', categoryName: '1x1 Rib', categoryGroupName: 'Circular', weight: null, compositionTypeNames: [], labelPlacementName: '2.Fabric', isMain: false, description: 'YAKA' }, // i18n-ignore
];
function readyState(extra) {
  return { mode: 'row', plmCode: '1000001', card: { styleId: 5000001 }, fabric: { status: 'ready', rows: FABRICS, error: null, token: 1, whereUsed: null, whereUsedCache: new Map() }, ...(extra || {}) };
}
const WHERE_USED = {
  ok: true, materialId: '900001', pageSize: 200, totalStyleCount: 4, totalQuantity: 9,
  rows: [
    { styleId: 5000001, plmCode: '1000001', styleName: 'Synthetic A', seasonName: 'S1', quantity: 1, workflowStatusName: 'Open', buyerGroupName: 'G1' },
    { styleId: 5000002, plmCode: '1000002', styleName: 'Synthetic B', seasonName: 'S1', quantity: 3, workflowStatusName: 'Open', buyerGroupName: 'G1' },
    { styleId: 5000003, plmCode: '1000003', styleName: 'Synthetic C', seasonName: 'S2', quantity: null, workflowStatusName: 'Open', buyerGroupName: 'G2' },
  ],
};

test('kumaş bölümü: kopyalanabilir özet, rol tablosu, eksik alan notu (TR/EN)', () => {
  const tr = loadCard('tr');
  const html = tr.BLPlmFabricCard.section(readyState());
  assert.match(html, /data-fabric-slot|Kumaşlar \(PLM BOM\)/);
  assert.match(html, /data-fabric-summary>Ana: Three Thread 260 gsm 65% Pamuk 35% Polyester \(GÖVDE\) · Ribana: 1x1 Rib \(YAKA\)</); // i18n-ignore
  assert.match(html, /Özeti kopyala/);
  assert.match(html, /1 kumaşta gramaj PLM&#39;de girilmemiş · 1 kumaşta karışım PLM&#39;de girilmemiş/);
  assert.match(html, /data-fabric-where-used="900001"/);
  assert.match(html, /data-fabric-where-used="900002"/);

  const en = loadCard('en');
  const htmlEn = en.BLPlmFabricCard.section(readyState());
  assert.match(htmlEn, /Fabrics \(PLM BOM\)/);
  assert.match(htmlEn, /data-fabric-summary>Main: Three Thread 260 gsm 65% Cotton 35% Poliester \(GÖVDE\) · Rib: 1x1 Rib \(YAKA\)</); // i18n-ignore
  assert.match(htmlEn, /Copy summary/);
});

test('kumaş bölümü yalnız satır kartında; yükleniyor/hata/boş durumları', () => {
  const { BLPlmFabricCard: card } = loadCard('tr');
  assert.equal(card.section({ mode: 'add' }), '');
  assert.equal(card.section(null), '');
  assert.match(card.section({ mode: 'row', card: { styleId: 1 } }), /okunuyor/);
  assert.match(card.section(readyState({ fabric: { status: 'ready', rows: [{ componentType: 'Decoration', componentId: 1 }], whereUsedCache: new Map() } })), /kumaş satırı yok/);
  const withCardError = loadCard('tr', { BLPlmStyleCard: { errorText: () => 'KART-HATA-METNİ' } }); // i18n-ignore
  assert.match(withCardError.BLPlmFabricCard.section(readyState({ fabric: { status: 'error', error: { code: 'X' }, rows: [], whereUsedCache: new Map() } })), /KART-HATA-METNİ/); // i18n-ignore
});

test('kullanan modeller: mevcut model dışlanır, PLM adedi etiketi, BL işareti, sezon filtresi', () => {
  const sandbox = loadCard('tr', { BLCollectionSpreadsheetBridge: { rows: () => [{ plmId: '1000003' }] } });
  const state = readyState();
  state.fabric.whereUsed = { materialId: '900001', status: 'ready', data: WHERE_USED, season: '' };
  const html = sandbox.BLPlmFabricCard.section(state);
  assert.match(html, /Bu kumaşı kullanan diğer modeller · Ana: Three Thread/);
  assert.doesNotMatch(html, /Synthetic A/, 'açık model listede tekrar görünmez');
  assert.match(html, /Synthetic B/);
  assert.match(html, /Synthetic C/);
  assert.match(html, /PLM adedi/);
  assert.match(html, /Anlamı doğrulanmadı/);
  assert.match(html, /tone-ok">BL&#39;de</);
  assert.match(html, /\(1 bilinmiyor\)/);
  assert.match(html, /PLM&#39;de 4 model/);
  assert.match(html, /<option value="S2">S2<\/option>/);

  state.fabric.whereUsed.season = 'S2';
  const filtered = sandbox.BLPlmFabricCard.section(state);
  assert.doesNotMatch(filtered, /Synthetic B/);
  assert.match(filtered, /Synthetic C/);
  assert.match(filtered, /<option value="S2" selected>/);

  const en = loadCard('en');
  const stateEn = readyState();
  stateEn.fabric.whereUsed = { materialId: '900001', status: 'ready', data: { ...WHERE_USED, totalStyleCount: 300 }, season: '' };
  const htmlEn = en.BLPlmFabricCard.section(stateEn);
  assert.match(htmlEn, /Other styles using this fabric/);
  assert.match(htmlEn, /PLM qty/);
  assert.match(htmlEn, /first 3 read/);
});

test('sunucu metni HTML olarak çizilmez', () => {
  const { BLPlmFabricCard: card } = loadCard('tr');
  const state = readyState({ fabric: { status: 'ready', rows: [{ ...FABRICS[0], description: '<img src=x onerror=alert(1)>' }], whereUsedCache: new Map() } });
  const html = card.section(state);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test('PLM kartı bağlantısı: ayrı tembel grup, satır kartında yüklenir, temel grup değişmez', () => {
  const perf = read('public/perf-runtime.js');
  assert.match(perf, /plmStyleCard:\['plm-card-engine\.js\?rev=1','plm-product-card-readiness\.js\?rev=1','plm-card-checks\.js\?rev=1','plm-style-card\.js\?rev=2'\]/);
  assert.match(perf, /plmFabric:\['plm-fabric-summary\.js\?rev=1','plm-fabric-bulk\.js\?rev=1','plm-fabric-card\.js\?rev=1'\]/);
  const card = read('public/plm-style-card.js');
  assert.match(card, /fabricSlot\(state\),\n    \]\.join\(''\)/);
  assert.match(card, /state\.mode === 'row' \? `<div data-fabric-slot>/);
  assert.match(card, /global\.BLPlmFabricCard\?\.bind\(handle\.body, state\);/);
  assert.match(card, /renderCard\(state, handle\);\n        loadFabrics\(state, handle, fresh\);/);
  assert.match(card, /ensureFeature\?\.\('plmFabric'\)/);
  assert.match(card, /const api = \{ openForRow, openAddByCode, errorText, openModal \};/);
  const view = read('public/plm-fabric-card.js');
  assert.match(view, /postJson\('\/api\/plm\/style-fabrics', \{ styleId, fresh: Boolean\(fresh\) \}\)/);
  assert.match(view, /postJson\('\/api\/plm\/fabric-where-used', \{ materialId \}\)/);
  assert.doesNotMatch(view, /\/api\/corenectum|batchEdit|kolRows\s*=/, 'görünüm PLM\'ye doğrudan bağlanmaz, BL satırı değiştirmez');
  const css = read('public/plm-style-card.css');
  assert.match(css, /\.plmFabricSummary\{/);
  assert.doesNotMatch(css.slice(css.indexOf('.plmFabricSummary')), /#[0-9a-f]{3,6}\b/i, 'kumaş CSS\'i yalnız token kullanır');
});

test('toplu alım: PLM SYNC menüsünden açılır, yalnız yerel BOM deposunu okur', () => {
  const html = read('public/index.html');
  const menu = html.slice(html.indexOf('id="kolPlmSyncMenu"'), html.indexOf('id="kolPlmImportFile"'));
  assert.match(menu, /id="kolPlmFabricBulkBtn"[^>]*data-i18n-title-en="[^"]+"[\s\S]*data-i18n-tr="Toplu Alım Fırsatları" data-i18n-en="Bulk Buying Opportunities"/);
  const app = read('public/app-main.js');
  assert.match(app, /getElementById\('kolPlmFabricBulkBtn'\)[\s\S]{0,260}ensureFeature\('plmStyleCard'\)[\s\S]{0,80}ensureFeature\('plmFabric'\)[\s\S]{0,80}openBulk\(\{sources:kolPlmFabricBulkSources\}\)/);
  const sources = app.slice(app.indexOf('function kolPlmFabricBulkSources('), app.indexOf("document.getElementById('kolPlmFabricBulkBtn')"));
  assert.match(sources, /'collection','collectionQuantity'/);
  assert.match(sources, /'orders','orderQuantity'/);
  assert.match(sources, /Array\.isArray\(state\.orders\?\.rows\)\?state\.orders\.rows:null/, 'yüklenmemiş siparişler boş listeyle karışmaz');
  assert.match(app, /window\.BLPlmFabricCard\?\.refreshLanguage\?\.\(\);/);
  const view = read('public/plm-fabric-card.js');
  const bulk = view.slice(view.indexOf('/* ---------------- Toplu alım'), view.indexOf('/* Dil değişince'));
  assert.deepEqual([...bulk.matchAll(/postJson\('([^']+)'/g)].map(match => match[1]), ['/api/plm-sync/bom/fabrics'], 'toplu alım PLM\'ye istek atmaz');
  assert.match(bulk, /entry\.coverage === 'full'/, 'eski (yalnız baskı) BOM kaydı "kumaş yok" sayılmaz');
  // Büyük Koleksiyon: gruplama sezon başına bir kez; model listeleri grup açılınca, ilk 200 fırsat.
  assert.match(bulk, /const BULK_ROWS = 200;/);
  assert.match(bulk, /model\.resultSeason !== model\.season/);
  assert.match(bulk, /details\.open && list && group && !list\.childElementCount\) list\.innerHTML = modelList\(model, group\)/);
});
