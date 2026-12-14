'use strict';

/* Genel Bakış ana ekranı (Android modeli): saf yerleşim motoru ve DOM
   denetleyicisinin sözleşmesi. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../public/overview-layout.js');

const ROOT = path.join(__dirname, '..');
const INDEX = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const HOME = fs.readFileSync(path.join(ROOT, 'public', 'overview-home.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'overview-home.css'), 'utf8');
const STORAGE = fs.readFileSync(path.join(ROOT, 'public', 'user-storage.js'), 'utf8');

const noOverlap = items => {
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    assert.equal(L.overlaps(items[i], items[j]), false, `${items[i].key} ↔ ${items[j].key}`);
  }
};
const item = (state, key) => L.locate(state, key)?.item;
// Güncel varsayılan sürümünde kaydedilmiş v2 düzeni (daha eski kayıtlar bir kez varsayılana döner).
const saved = record => ({ version: 2, defaultsRevision: L.DEFAULTS_REVISION, ...record });

test('varsayılan ana ekran: üç sayfa, her widget tek kez, çakışmasız ve ızgara içinde', () => {
  const state = L.defaults();
  assert.equal(state.version, 2);
  assert.equal(state.pages.length, 3);
  assert.equal(state.density, 'comfortable');
  // 8.0.30 ürün sahibi düzeni: harita + saatler/notlar; OAB + OAB Küp; TR/YD + FOB Sonrası + INTAKE.
  assert.deepEqual(state.pages.map(page => page.items.map(i => i.key)), [
    ['globalFlowMap', 'launchpad', 'notes'], ['oab', 'oabCube'], ['trydAdvantage', 'postFob', 'intake'],
  ]);
  assert.equal(L.isDefaultLayout(state), true);
  const keys = state.pages.flatMap(page => page.items.map(i => i.key));
  // Seçmeli (optIn) widget'lar varsayılan düzende yoktur; çekmeceden eklenir.
  assert.deepEqual([...keys].sort(), L.widgets.filter(key => !L.spec(key).optIn).sort());
  state.pages.forEach(page => {
    noOverlap(page.items);
    page.items.forEach(i => { assert.ok(i.x >= 0 && i.x + i.w <= L.COLS); const s = L.spec(i.key); assert.ok(i.w >= s.minW && i.h >= s.minH); });
  });
  assert.deepEqual(L.normalize(null), state);
});

test('normalize bilinmeyen widget\'ı atar, boyutu sözleşmeye kıstırır, bozuk çakışmayı çözer', () => {
  const state = L.normalize(saved({ known: L.widgets, pages: [{ items: [
    { key: 'unknown', x: 0, y: 0, w: 4, h: 4 },
    { key: 'oab', x: 10, y: 0, w: 1, h: 99 },
    { key: 'notes', x: 0, y: 0, w: 4, h: 4 },
    { key: 'notes', x: 5, y: 5, w: 4, h: 4 },
  ] }] }));
  const oab = item(state, 'oab');
  assert.equal(oab.w, L.spec('oab').minW);
  assert.equal(oab.h, L.spec('oab').maxH);
  assert.ok(oab.x + oab.w <= L.COLS);
  assert.equal(state.pages[0].items.filter(i => i.key === 'notes').length, 1);
  noOverlap(state.pages[0].items);
  assert.equal(L.locate(state, 'unknown'), null);
});

test('kaldırılan widget gizli kalır; sonradan eklenen yeni widget ilk sayfaya kendiliğinden gelir', () => {
  let state = L.removeWidget(L.defaults(), 'notes');
  state = L.normalize(JSON.parse(JSON.stringify(state)));
  assert.equal(L.locate(state, 'notes'), null);
  assert.ok(L.hiddenWidgets(state).includes('notes'));
  const older = L.normalize(saved({ known: L.widgets.filter(k => k !== 'postFob'), pages: [{ items: [{ key: 'oab', x: 0, y: 0, w: 12, h: 8 }] }] }));
  assert.equal(L.locate(older, 'postFob').page, 0);
  noOverlap(older.pages[0].items);
});

test('taşıma: komşu widget önce aynı satırda yana kayarak yer açar, yer yoksa aşağı itilir', () => {
  const base = L.normalize(saved({ known: L.widgets, pages: [{ items: [
    { key: 'intake', x: 0, y: 0, w: 8, h: 6 },
    { key: 'notes', x: 8, y: 0, w: 4, h: 6 },
    { key: 'oab', x: 0, y: 6, w: 12, h: 8 },
  ] }] }));
  const swapped = L.moveWidget(base, 'notes', 0, 0);
  assert.deepEqual(item(swapped, 'notes'), { key: 'notes', x: 0, y: 0, w: 4, h: 6 });
  assert.equal(item(swapped, 'intake').x, 4);
  assert.equal(item(swapped, 'intake').y, 0);
  const pushed = L.moveWidget(base, 'oab', 0, 0);
  assert.equal(item(pushed, 'oab').y, 0);
  assert.ok(item(pushed, 'intake').y >= 8);
  noOverlap(pushed.pages[0].items);
});

test('boyutlandırma min/max sözleşmesine uyar ve çakışanları iter', () => {
  const base = L.defaults();
  const tiny = L.resizeWidget(base, 'notes', { w: 1, h: 1 });
  assert.equal(item(tiny, 'notes').w, L.spec('notes').minW);
  assert.equal(item(tiny, 'notes').h, L.spec('notes').minH);
  const wide = L.resizeWidget(base, 'notes', { w: 12 });
  assert.equal(item(wide, 'notes').w, 12);
  noOverlap(wide.pages[wide.page].items);
});

test('ilk uygun yer, boşluk kapatma ve boyut sınıfı', () => {
  assert.deepEqual(L.firstFit([{ key: 'a', x: 0, y: 0, w: 6, h: 3 }], 6, 3), { x: 6, y: 0 });
  assert.deepEqual(L.firstFit([{ key: 'a', x: 0, y: 0, w: 12, h: 3 }], 4, 2), { x: 0, y: 3 });
  const compacted = L.compact([{ key: 'a', x: 0, y: 4, w: 6, h: 2 }, { key: 'b', x: 6, y: 9, w: 6, h: 2 }]);
  assert.deepEqual(compacted.map(i => i.y), [0, 0]);
  assert.deepEqual(L.sizeClass({ w: 3, h: 2 }), { w: 's', h: 's' });
  assert.deepEqual(L.sizeClass({ w: 12, h: 9 }), { w: 'xl', h: 'xl' });
});

test('sayfalar: widget başka sayfaya gönderilir, dolu sayfa silinmez, boş sayfa silinir, en fazla MAX_PAGES', () => {
  let state = L.defaults();
  state = L.sendToPage(state, 'notes', 1);
  assert.equal(L.locate(state, 'notes').page, 1);
  noOverlap(state.pages[1].items);
  assert.equal(L.removePage(state, 1).pages.length, 3, 'dolu sayfa silinmez');
  state = L.addPage(state);
  assert.equal(state.pages.length, 4);
  assert.equal(state.page, 3);
  assert.equal(L.removePage(state, 3).pages.length, 3);
  for (let i = 0; i < 10; i++) state = L.addPage(state);
  assert.equal(state.pages.length, L.MAX_PAGES);
  assert.equal(L.pageName(L.renamePage(state, 0, 'Sabah').pages[0], 0, 'tr'), 'Sabah');
  assert.equal(L.pageName({ name: null }, 3, 'en'), 'Page 4');
});

test('eski kayıtlar (v1 ya da önceki varsayılan sürümü) güncellemeden sonra bir kez yeni varsayılana döner', () => {
  const v1 = L.normalize({ order: ['oab', 'notes', 'launchpad'], hidden: ['intake'], widths: { notes: 'half' } });
  assert.deepEqual(v1, L.defaults());
  const previous = L.normalize({ version: 2, known: L.widgets, pages: [{ items: [{ key: 'oab', x: 0, y: 0, w: 12, h: 8 }] }] });
  assert.deepEqual(previous, L.defaults(), 'önceki sürümün kişisel düzeni bir kez sıfırlanır');
  // Yeni sürümde kaydedilen kişisel düzen korunur (kullanıcı sonra istediği gibi düzenler).
  const mine = L.normalize(saved({ known: L.widgets, density: 'compact', pages: [{ items: [{ key: 'oab', x: 0, y: 0, w: 12, h: 8 }] }] }));
  assert.equal(mine.density, 'compact');
  assert.deepEqual(mine.pages[0].items.map(i => i.key), ['oab']);
  assert.equal(L.isDefaultLayout(mine), false);
  assert.equal(L.normalize(mine).defaultsRevision, L.DEFAULTS_REVISION);
});

test('ana ekran DOM kancaları ve denetleyici sözleşmesi', () => {
  for (const id of ['ovDashboardGrid', 'ovHomePager', 'ovHomeDots', 'ovLayoutEditBtn', 'ovLayoutEditPanel', 'ovHomeAddWidgetBtn', 'ovHomeCompactBtn', 'ovHomeAddPageBtn', 'ovHomeRemovePageBtn', 'ovLayoutResetBtn', 'ovLayoutDoneBtn']) {
    assert.match(INDEX, new RegExp(`id="${id}"`), id);
  }
  for (const key of L.widgets) assert.match(INDEX, new RegExp(`data-overview-widget="${key}"`), key);
  assert.match(INDEX, /overview-home\.js/);
  assert.match(INDEX, /overview-home\.css/);
  assert.match(HOME, /STORAGE_KEY='buyerlog\.overview\.layout\.v2'/);
  assert.match(HOME, /LEGACY_KEY='buyerlog\.overview\.layout\.v1'/);
  assert.match(STORAGE, /'buyerlog\.overview\.layout\.'/, 'yerleşim kullanıcı-kapsamlı saklanır');
  assert.match(HOME, /LONG_PRESS_MS=\d+/);
  assert.match(HOME, /EDGE_DWELL_MS=\d+/);
  assert.match(HOME, /ovHomeDropRemove/);
  assert.match(HOME, /data-home-resize/);
  assert.match(HOME, /event\.shiftKey\)commit\(L\.resizeWidget/);
  assert.match(HOME, /event\.key==='Delete'/);
  assert.match(HOME, /openDrawer/);
  // İçerik düzenleme sırasında etkileşimsizdir; kalkan ayrı ızgara öğesidir.
  assert.match(CSS, /\.ovHome\.isEditing>\[data-overview-widget\]\{pointer-events:none;\}/);
});

test('widget\'lar boyutlarına uyar: boyut kapsayıcısı, kaydırılan gövde ve dar pencere düzeni', () => {
  assert.match(CSS, /\.ovHome>\[data-overview-widget\]\{[^}]*container:ovw \/ size/);
  assert.match(CSS, /grid-template-rows:repeat\(var\(--ov-rows\),var\(--ov-row\)\)/);
  // Dünya saatleri tek satırlık şerittir; dar widget'ta ikincil metinler gizlenir.
  assert.match(CSS, /@container ovw \(max-width:620px\)\{\.ovClockBarDate>span/);
  assert.match(CSS, /\.ovHome>#globalFlowMapWidget \.globalFlowCanvasWrap\{height:100%/);
  assert.match(CSS, /\.ovHome>#oabSection \.oabTableWrap/);
  assert.match(CSS, /@media\(max-width:900px\)\{\s*\.ovHome\{grid-template-columns:minmax\(0,1fr\)/);
  // Dünya saati kartları kaldırılan radar stil sayfasından buraya taşındı.
  assert.match(CSS, /\.ovClockCard\{/);
});

test('senkron düzen kaydı yüklemede damgalanmaz; sunucudan gelen düzen yeniden okunur', () => {
  const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
  const init = HOME.slice(HOME.indexOf('function init(){'), HOME.indexOf('function reload(){'));
  assert.doesNotMatch(init, /persist\(\)/);
  assert.match(HOME, /reload,\n/);
  assert.match(APP, /if\(sync&&Number\(sync\.applied\)>0\)\{\s*(?:\/\/[^\n]*\n\s*)?refreshPersonalOrderNoteColumns\(\);\s*window\.BLOverviewHome\?\.reload\?\.\(\);/);
  // Widget kabuğu flex'tir; satır içi display:block gövde kaydırmasını bozar.
  assert.doesNotMatch(APP, /getElementById\('ovCollectionSummary'\)[\s\S]{0,200}root\.style\.display='block'/);
});

test('sayfa kenarı taşıması hareketsiz bırakılsa da korunur; iptal başlangıç sayfasına döner; pointercancel uzun basmayı iptal eder', () => {
  assert.match(HOME, /updateMove\(s\.lastX,s\.lastY\);/);
  assert.match(HOME, /state=L\.setPage\(state,s\.originPage\)/);
  assert.match(HOME, /pointercancel',\(\)=>\{\n\s*if\(longPress\)\{clearTimeout\(longPress\.timer\);longPress=null;\}/);
});

test('Dünya saatleri tek satıra sabittir; eski yüksek kayıt kısalınca alttaki boşluk kapanır', () => {
  assert.equal(L.spec('launchpad').maxH, 1);
  const state = L.defaults();
  state.pages[0].items.forEach(entry => { if (entry.key === 'launchpad') entry.h = 4; else if (entry.x >= 6) entry.y += 3; });
  const next = L.normalize(state);
  assert.equal(item(next, 'launchpad').h, 1);
  assert.deepEqual(next.pages[0].items.map(i => [i.key, i.y]), L.defaults().pages[0].items.map(i => [i.key, i.y]));
  noOverlap(next.pages[0].items);
  // Yanındaki widget çekilmez; yalnız gerçekten boşalan sütunlardaki widget'lar yukarı gelir.
  const side = L.normalize(saved({ page: 0, known: L.widgets.slice(), pages: [{ items: [
    { key: 'launchpad', x: 0, y: 0, w: 6, h: 4 }, { key: 'notes', x: 6, y: 0, w: 6, h: 4 }, { key: 'oab', x: 0, y: 4, w: 12, h: 4 },
  ] }] }));
  assert.deepEqual(side.pages[0].items.map(i => [i.key, i.y, i.h]), [['launchpad', 0, 1], ['notes', 0, 4], ['oab', 4, 4]]);
  assert.equal(item(L.resizeWidget(L.defaults(), 'launchpad', { h: 5 }), 'launchpad').h, 1);
});

test('seçmeli widget (Sezon Kapanış) varsayılanda yok, eski kayda kendiliğinden eklenmez, çekmeceden eklenir', () => {
  assert.equal(L.spec('seasonClose').optIn, true);
  assert.equal(L.spec('seasonClose').group, 'commercial');
  assert.equal(L.locate(L.defaults(), 'seasonClose'), null);
  assert.ok(L.hiddenWidgets(L.defaults()).includes('seasonClose'));
  // Widget'ı hiç bilmeyen (önceki sürümde kaydedilmiş) düzen: ilk sayfaya otomatik yerleşmez.
  const older = L.normalize(saved({ known: L.widgets.filter(k => k !== 'seasonClose'), pages: [{ items: [{ key: 'oab', x: 0, y: 0, w: 12, h: 8 }] }] }));
  assert.equal(L.locate(older, 'seasonClose'), null);
  const added = L.addWidget(L.defaults(), 'seasonClose', 0);
  assert.equal(L.locate(added, 'seasonClose').page, 0);
  noOverlap(added.pages[0].items);
  assert.equal(L.locate(L.normalize(JSON.parse(JSON.stringify(added))), 'seasonClose').page, 0, 'eklenen widget kalıcıdır');
});
