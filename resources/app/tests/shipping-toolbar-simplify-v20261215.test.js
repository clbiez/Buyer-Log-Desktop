'use strict';

/* 2026-12-15 — NAKLİYE KIYASLAMA: TEK ARAÇ ÇUBUĞU.
 *
 * Eskiden iki çubuk (paylaşılan vfBar + #shipSecondaryToolbar) ve ~19 kontrol
 * vardı; Filtreleri Temizle ve Filtre profili Nakliye'de iş yapmıyordu, Sütunlar
 * CSS ile gizliydi, kopyalamanın üç ayrı girişi vardı. Şimdi:
 *   - tek #shipTableToolbar: sayaç · Geri/İleri · Navlun / Kur / Sil · Kopyala ▾ /
 *     Excel · Gizlenenler (yalnız gizli satır varken) · ⋯ (PLM, genişlik, Görünüm)
 *   - detay tablosunun kendi başlığı: aç/kapa (kalıcı, Motion+) + Sütunlar/Sığdır/Dondur
 *   - Nakliye'de vfBar görünmez; paylaşılan düğmeler modül çubuğuna taşınır.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const APP = read('public/app-main.js');
const HTML = read('public/index.html');
const APPCSS = read('public/app.css');
const EXPCSS = read('public/experience.css');
const UICSS = read('public/ui-components.css');

const fn = name => {
  const match = APP.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}`));
  assert.ok(match, `${name} bulunmalı`);
  return match[0];
};
const section = (() => {
  const start = HTML.indexOf('<section id="view-shipping"');
  assert.ok(start > 0, '#view-shipping bulunmalı');
  return HTML.slice(start, HTML.indexOf('</section>', start));
})();
const tag = id => {
  const match = section.match(new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>`));
  assert.ok(match, `#${id} bulunmalı`);
  return match[0];
};
const inside = (outerId, innerId) => {
  const start = section.indexOf(`id="${outerId}"`);
  assert.ok(start > 0, `#${outerId} bulunmalı`);
  const inner = section.indexOf(`id="${innerId}"`);
  assert.ok(inner > start, `#${innerId}, #${outerId} içinde olmalı`);
  return section.slice(start, inner);
};

test('Nakliye tek, duyarlı bir tablo araç çubuğu kullanır', () => {
  assert.doesNotMatch(HTML, /shipSecondaryToolbar/);
  assert.doesNotMatch(HTML, /shipCopyCompareBtn/);
  const bar = tag('shipTableToolbar');
  assert.match(bar, /class="toolbar tableActionToolbar"/);
  assert.match(bar, /data-responsive-toolbar="shipping"/);
  assert.match(bar, /data-overflow-menu="shipMoreMenu"/);
  assert.equal((section.match(/class="toolbar\b/g) || []).length, 1, 'yalnız bir araç çubuğu');
  assert.match(tag('shipCount'), /aria-live="polite"/);
});

test('Modül işlemleri etiketli; seçim gerektirenler seçimsiz pasif', () => {
  for (const id of ['shipFreightBtn', 'shipUpdateFxBtn', 'shipDeleteBtn']) {
    inside('shipTableActions', id);
    assert.match(tag(id), /data-tb-compact="icon"/);
  }
  assert.match(tag('shipUpdateFxBtn'), /\bdisabled\b/);
  assert.match(tag('shipDeleteBtn'), /\bdisabled\b/);
  const sel = fn('updateShipSelectionActions');
  assert.match(sel, /shipUpdateFxBtn/);
  assert.match(sel, /shipDeleteBtn/);
  assert.match(sel, /updateShipCount\(\)/);
  const count = fn('updateShipCount');
  assert.match(count, /rows/);
  assert.match(count, /seçili/);
  assert.match(EXPCSS, /#shipTableToolbar:not\(\[data-toolbar-compact\]\) #shipTableActions>\.tbtn\[data-tb-compact="icon"\]/);
  assert.match(UICSS, /#shipTableToolbar:not\(\[data-toolbar-compact\]\) #shipTableActions>\.tbtn\[data-tb-compact="icon"\]/);
});

test('Seyrek işlemler ⋯ menüsünde; Gizlenenler yalnız gizli satır varken görünür', () => {
  inside('shipMoreMenu', 'shipPlmSyncBtn');
  inside('shipMoreMenu', 'shipResetWidthsBtn');
  assert.match(tag('shipMoreWrap'), /data-tb-overflow="never"/);
  assert.match(APP, /\['shipMoreBtn','shipMoreMenu'\]/);
  assert.match(tag('shipHiddenRowsWrap'), /\bhidden\b/);
  assert.match(fn('updateShipHiddenRowsUi'), /shipHiddenRowsWrap/);
});

test('Detay tablosu araçları kendi başlığında; aç/kapa kalıcı ve Motion+ ile', () => {
  inside('shipDetailTools', 'shipColsBtn');
  assert.doesNotMatch(APPCSS, /#shipColsWrap\{display:none/);
  const toggle = tag('shipTableToggle');
  assert.match(toggle, /aria-expanded="true"/);
  assert.match(toggle, /aria-controls="shipTablePanel"/);
  assert.match(APP, /const SHIP_DETAIL_HIDDEN_KEY='buyerlog\.shipCompare\.detailHidden\.v1';/);
  const vis = fn('applyShipTableVisibility');
  assert.match(vis, /BLMotionPlus\?\.disclosure/);
  assert.match(vis, /shipDetailTools/);
  assert.match(APP, /BLStorage\.setItem\(SHIP_DETAIL_HIDDEN_KEY/);
});

test('Nakliye vfBar göstermez; paylaşılan düğmeler modül çubuğuna yerleşir', () => {
  assert.match(APP, /const allowed=\['cp','orders','koleksiyon'\]\.includes\(tab\);/);
  assert.match(HTML, /const allowed=\['cp','orders','koleksiyon'\]\.includes\(activeTab\(\)\)/);
  const place = fn('placeShippingSharedActions');
  assert.match(place, /placeSharedActionsBefore\('shipFreightBtn',\['undoBtn','redoBtn'\]\)/);
  assert.match(place, /placeSharedActionsBefore\('shipExportBtn',\['navCopy','navCopyMenuBtn'\]\)/);
  assert.match(place, /appendSharedTableActions\('shipDetailTools',\['navFitColumnsBtn','navFreezeBtn'\]\)/);
  assert.match(place, /vfProfileMenuNode\('view'\)/);
  assert.doesNotMatch(place, /vfProfileMenuNode\('filter'\)|navClearFilters/);
  assert.doesNotMatch(fn('restoreSharedTableActions'), /ship/);
});

test('Nakliye tabloları pencere-kalanı yüksekliğine indirilmez (0 px regresyonu); tavan CSS ve yalnız ekranda', () => {
  assert.match(fn('fitTableHeights'), /if\(tw\.closest\('#view-shipping'\)\)\{ tw\.style\.maxHeight=''; tw\.style\.minHeight=''; return; \}/);
  const screen = APPCSS.match(/@media screen\{[^@]*#shipTablePanel>\.tablewrap[^@]*?\n\}/);
  assert.ok(screen, 'Nakliye tavanları yalnız ekranda');
  assert.match(screen[0], /#shipDecision \.shipCompareWrap\{max-height:calc\(100vh - 220px\);\}/);
  assert.match(screen[0], /#shipTablePanel>\.tablewrap\{max-height:calc\(100vh - 140px\);\}/);
});
