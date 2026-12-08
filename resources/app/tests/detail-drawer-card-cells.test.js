'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const drawer = require('../public/detail-drawer.js');
const fabricCards = require('../public/fabric-cards-engine.js');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');

test('Alt detay raporu: PLM kumaş / artwork alanları kart hücresi türüne eşlenir', () => {
  assert.equal(drawer.cardKindOf({ key: 'plmFabric' }), 'fabric');
  assert.equal(drawer.cardKindOf({ key: 'Fabric (PLM)' }), 'fabric');
  assert.equal(drawer.cardKindOf({ key: 'fabric' }), 'fabric', 'Koleksiyon PLM kumaş alanı');
  assert.equal(drawer.cardKindOf({ key: 'x', plmDetail: 'artwork' }), 'artwork');
  assert.equal(drawer.cardKindOf({ key: 'Artwork Detail' }), 'artwork');
  assert.equal(drawer.cardKindOf({ key: 'artworkDetail' }), 'artwork');
  assert.equal(drawer.cardKindOf({ key: 'orderCode', label: 'PLM Kumaş' }), '', 'yalnız alan anahtarı belirler');
  assert.equal(drawer.cardKindOf(null), '');
});

test('Alt detay raporu: ekrandaki PLM kumaş metni kumaş kodundan karta bağlanır', () => {
  const raw = '364632-Örme,Üç İplik,30/1 Pamuk,70 D Polliester,20/1 Pamuk Polliester,240 gsm,%65 Pamuk, %35 Polliester,Reaktif'; // i18n-ignore — PLM örnek verisi
  assert.deepEqual(fabricCards.parts(raw).map(part => part.code), ['364632']);
  assert.deepEqual(fabricCards.parts('Baskı yok'), [], 'kodsuz metin düz metin kalır'); // i18n-ignore — örnek veri
});

test('Alt detay raporu: kart yalnız görünümdür; arama, kopyalama ve Excel ham metni kullanır', () => {
  const js = read('detail-drawer.js');
  assert.match(js, /const card=kind\?root\.BLCellChips\?\.cardHtml\?\.\(kind,raw\):null;/);
  assert.match(js, /<span class="blDetailSrText">'\+escapeHtml\(text\)/, 'ekran okuyucu tam metni okur');
  assert.match(js, /if\(part\.card\)return part\.html;/);
  assert.match(js, /function reportCellText\(col,row\)\{[\s\S]*?textValue\(field,row\)/);
  assert.doesNotMatch(js.slice(js.indexOf('function excelValueOf'), js.indexOf('function excelFormatOf')), /cardHtml/);
  assert.match(js, /if\(\(col\.fields\|\|\[col\]\)\.some\(field=>cardKindOf\(field\)\)\)px=Math\.max\(px,CARD_COL_MIN\);/, 'kart sütunu dar varsayılanla parçalanmaz');
  assert.match(js, /function repaintCells\(\)\{if\(active&&document\.getElementById\(CLIPBOARD_TABLE_ID\)\)renderTable\(\);\}/);
});

test('Kart HTML tablolardaki kumaş / artwork hücresiyle aynı kaynaktan gelir ve kart değişince rapor yenilenir', () => {
  const app = read('app-main.js');
  const api = app.slice(app.indexOf('cardHtml(kind,raw){'), app.indexOf('// Hücre değeri satırda saklanmayan'));
  assert.match(api, /kolFabricParts\(text\)\.length/);
  assert.match(api, /fabricCardCellParts\(text\)/);
  assert.match(api, /const api=window\.BLCollectionArtworkDetail;[\s\S]*?api\.cellCards\(null,text\)/);
  assert.match(api, /detailCardCellCache\.set\(key,out\)/, 'tekrarlayan metin bir kez kurulur');
  assert.match(app, /kolFabricMemoryCache=null;detailCardCellCache\.clear\(\);/, 'kart değişince önbellek temizlenir');
  assert.match(app, /function fabricCardsRepaintTables\(\)\{[\s\S]*?window\.BLDetailDrawer\?\.repaintCells\?\.\(\);\n\}/);
  const css = read('app.css'), ui = read('ui-components.css');
  assert.match(css, /:is\(#kolTable,#cpTable,#ordersTable,\.pdMatrix,#blDetailTable\) tbody \.blCellChip\{/);
  assert.match(ui, /:is\(#kolTable,#cpTable,#ordersTable,\.pdMatrix,#blDetailTable\) tbody \.blCellChip \{/);
  assert.match(ui, /#blDetailTable tbody \.kolFabricCode \{/);
});

test('Alt detay raporu görseli satır yüksekliğini doldurur; sütun genişliği JS ve CSS’te aynı', () => {
  const js = read('detail-drawer.js'), css = read('detail-drawer.css');
  const width = Number(/const IMAGE_COL_WIDTH=(\d+);/.exec(js)[1]);
  assert.ok(width >= 90, 'görsel sütunu eski 74px küçük kutudan geniş');
  assert.match(css, new RegExp('--bl-detail-image-col:' + width + 'px'));
  assert.doesNotMatch(js, /showImages\?74:0|width:74px/);
  assert.match(css, /\.blDetailDrawer \.blDetailImageCell img:not\(\.isPlaceholder\)\{position:absolute;inset:4px;width:calc\(100% - 8px\);height:calc\(100% - 8px\);max-width:none;max-height:none;object-fit:contain\}/);
  assert.match(css, /\.blDetailDrawer \.blDetailImageCell\{position:relative;height:var\(--bl-detail-image-row\)/);
  // L2 ölçümü: kart DOM'u ekran dışında stil/yerleşim maliyeti üretmez (300 satırlık parça Main ile aynı).
  assert.match(css, /\.blDetailCardCell\{[^}]*content-visibility:auto;contain-intrinsic-size:auto 48px\}/);
});
