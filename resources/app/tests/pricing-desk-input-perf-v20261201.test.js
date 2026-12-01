'use strict';
/* Fiyat Masası giriş takılması (v2026-12-01). Gerçek tarayıcı profili (20 talep ×
   80 model × 5 üretici): Enter başına 50–105 ms uzun görev üç kaynaktan geliyordu:
   1) her fiyat girişinde (giriş + sunucu yanıtı) tüm quotation deposunun iki kez
      JSON'a çevrilip localStorage'a yazılması,
   2) matris içindeki odak/sınıf değişimlerinin workspace-blur.js'in tüm belgeyi
      tarayan kontrolünü tetiklemesi (seçim açılır panelinin zaten gizliyken her
      seçim değişiminde yeniden gizlenmesi dahil),
   3) ≤100 modelli matrislerde tüm satırların çizilmesi (satır başına ~1,5 ms). */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8');
const QUOTATIONS = read('quotations.js'), BLUR = read('workspace-blur.js'), DESK = read('pricing-desk.js'), SELECTION = read('selection-action-bar.js');

function persistHarness({ timers = true } = {}) {
  const start = QUOTATIONS.indexOf('  const Q_PERSIST_DELAY_MS='), end = QUOTATIONS.indexOf('  async function qApi(');
  assert.ok(start > 0 && end > start, 'kalıcılık bloğu bulunamadı');
  const writes = [], listeners = {}, docListeners = {}, queue = [];
  const env = {
    STORAGE_KEY: 'lcw.quotations.v1',
    BLStorage: { setItem: (key, value) => writes.push([key, value]) },
    qLoad: () => state, showToast: () => { throw new Error('önbellek yazımı başarısız'); }, qLang: tr => tr,
    window: { addEventListener: (name, fn) => { listeners[name] = fn; } },
    document: { visibilityState: 'visible', addEventListener: (name, fn) => { docListeners[name] = fn; } },
    setTimeout: timers ? (fn => { queue.push(fn); return queue.length; }) : undefined,
    clearTimeout: timers ? (() => {}) : undefined,
    requestIdleCallback: undefined,
  };
  const state = { version: 2, requests: [{ id: 'r1', items: [{ id: 'l1', price: '1' }] }] };
  const names = Object.keys(env);
  const factory = new Function(...names, `${QUOTATIONS.slice(start, end)}\nreturn {qPersistLocal,qPersistLocalNow,qFlushPersistLocal};`);
  return { api: factory(...names.map(name => env[name])), writes, listeners, docListeners, queue, state, env };
}

test('ardışık yerel önbellek yazımları tek tam yazıma birleşir; son hâl yazılır', () => {
  const h = persistHarness();
  for (let i = 0; i < 10; i++) { h.state.requests[0].items[0].price = String(i); assert.equal(h.api.qPersistLocal(), true); }
  assert.equal(h.writes.length, 0, 'giriş anında tüm depo yazılmaz');
  assert.equal(h.queue.length, 1, 'tek zamanlayıcı kurulur');
  h.queue.shift()();
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0][0], 'lcw.quotations.v1');
  assert.equal(JSON.parse(h.writes[0][1]).requests[0].items[0].price, '9', 'en son değer yazılır');
  h.api.qPersistLocal();assert.equal(h.queue.length, 1, 'yazımdan sonra yeni değişiklik yeniden zamanlanır');
});

test('sayfa gizlenir/kapanırken bekleyen yazım hemen yapılır; bekleyen yoksa yazılmaz', () => {
  const h = persistHarness();
  h.listeners.pagehide();assert.equal(h.writes.length, 0, 'bekleyen yazım yokken boş yazım yapılmaz');
  h.api.qPersistLocal();h.listeners.pagehide();assert.equal(h.writes.length, 1);
  h.queue.shift()();assert.equal(h.writes.length, 1, 'zamanlayıcı aynı veriyi ikinci kez yazmaz');
  h.api.qPersistLocal();h.listeners.beforeunload();assert.equal(h.writes.length, 2);
  h.api.qPersistLocal();h.env.document.visibilityState = 'hidden';h.docListeners.visibilitychange();assert.equal(h.writes.length, 3);
});

test('zamanlayıcı olmayan ortamda eskisi gibi anında yazar', () => {
  const h = persistHarness({ timers: false });
  h.api.qPersistLocal();h.api.qPersistLocal();
  assert.equal(h.writes.length, 2);
});

test('matris yoğun alan olarak işaretlenir; içindeki odak gezinmesi blur taramasını tetiklemez', () => {
  assert.match(QUOTATIONS, /class="quotationTableWrap pdMatrixWrap" data-pd-matrix data-blur-skip>/);
  assert.match(BLUR, /const focusSchedule=event=>\{const el=event&&event\.target;if\(el&&el\.nodeType===1&&el\.closest\('\[data-blur-skip\]'\)\)return;schedule\(\);\};/);
  assert.match(BLUR, /addEventListener\('focusin',focusSchedule\)/);
  assert.match(BLUR, /addEventListener\('focusout',focusSchedule\)/);
  assert.doesNotMatch(BLUR, /addEventListener\('focus(in|out)',schedule\)/);
});

test('seçim açılır paneli zaten gizliyken yeniden yazılmaz (boş mutasyon üretmez)', () => {
  assert.match(SELECTION, /if\(panel&&!panel\.hidden\)panel\.hidden=true;/);
  assert.doesNotMatch(SELECTION, /if\(panel\)panel\.hidden=true;/);
});

test('matris 30 modelden büyükse sanal pencere kullanır ve ilk çizim görünür alanla sınırlıdır', () => {
  assert.match(DESK, /const MATRIX_VIRTUAL_MIN=30;/);
  assert.match(DESK, /const virtual=matrix\.models\.length>MATRIX_VIRTUAL_MIN,initialEnd=virtual\?matrixInitialRows\(\):matrix\.models\.length,/);
  const fn = DESK.match(/function matrixInitialRows\(\)\{[^\n]+\}/)[0];
  const rows = height => new Function('window', `${fn};return matrixInitialRows();`)({ innerHeight: height });
  assert.equal(rows(900), 25);assert.equal(rows(200), 12);assert.equal(rows(4000), 40);assert.equal(rows(undefined), 25);
});
