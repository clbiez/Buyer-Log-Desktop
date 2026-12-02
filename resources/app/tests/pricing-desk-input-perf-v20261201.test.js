'use strict';
/* Fiyat Masası hız ve veri güvenliği (v2026-12-01). Gerçek tarayıcı profili (20 talep ×
   80 model × 5 üretici) ile bulunan kök nedenler ve bunları kapatan sözleşmeler:
   1) Her fiyat girişinde (giriş + sunucu yanıtı) tüm quotation deposu iki kez JSON'a çevrilip
      tek localStorage anahtarına yazılıyordu → talep başına, yalnız değişeni yazan, boşta
      dilimlenen önbellek (kullanıcıya özel anahtar).
   2) Matris içindeki odak/sınıf değişimleri workspace-blur.js'in tüm belgeyi tarayan
      kontrolünü tetikliyordu (zaten gizli seçim panelinin yeniden gizlenmesi dahil).
   3) ≤100 modelli matrislerde tüm satırlar çiziliyordu; talep geçişinde liste paneli de
      baştan çiziliyordu; referans yüklenince matris ikinci kez çiziliyordu.
   4) Kayıt planı ve sunucu yanıtı tüm talebi (satır geçmişiyle) kopyalıyordu.
   5) Gönderilmemiş/başarısız fiyat varken kapanışta uyarı yoktu (sessiz veri kaybı riski). */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8');
const QUOTATIONS = read('quotations.js'), DESK_CSS = read('pricing-desk.css'), BLUR = read('workspace-blur.js'), DESK = read('pricing-desk.js'), SELECTION = read('selection-action-bar.js'), STORAGE = read('user-storage.js');
const slice = (from, to) => { const a = QUOTATIONS.indexOf(from), b = QUOTATIONS.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, 'bulunamadı: ' + from); return QUOTATIONS.slice(a, b); };

/* ---------- 1) Yerel önbellek ---------- */
function persistHarness({ timers = true, stored = {} } = {}) {
  const block = slice('  const STORAGE_INDEX_KEY=', '  async function qApi(');
  const store = new Map(Object.entries(stored)), writes = [], removes = [], listeners = {}, docListeners = {}, timeouts = [], idles = [], toasts = [];
  const env = {
    STORAGE_KEY: 'lcw.quotations.v1',
    BLStorage: { getItem: key => store.has(key) ? store.get(key) : null, setItem: (key, value) => { writes.push(key); store.set(key, String(value)); }, removeItem: key => { removes.push(key); store.delete(key); } },
    qLoad: () => state, showToast: message => toasts.push(message), qLang: tr => tr,
    window: { addEventListener: (name, fn) => { listeners[name] = fn; } },
    document: { visibilityState: 'visible', addEventListener: (name, fn) => { docListeners[name] = fn; } },
    setTimeout: timers ? (fn => { timeouts.push(fn); return timeouts.length; }) : undefined,
    clearTimeout: timers ? (() => {}) : undefined,
    requestIdleCallback: timers ? ((fn) => { idles.push(fn); }) : undefined,
  };
  const state = { version: 2, requests: [{ id: 'r1', items: [{ id: 'l1', price: '1' }] }, { id: 'r2', items: [{ id: 'l2', price: '2' }] }] };
  const names = Object.keys(env);
  const api = new Function(...names, `${block}\nreturn {qPersistLocal,qPersistLocalNow,qFlushPersistLocal,qReadLocalCache};`)(...names.map(name => env[name]));
  const drain = (budget = 50) => { while (timeouts.length || idles.length) { if (timeouts.length) timeouts.shift()(); else idles.shift()({ timeRemaining: () => budget, didTimeout: false }); } };
  return { api, store, writes, removes, listeners, docListeners, timeouts, idles, toasts, state, env, drain };
}

test('önbellek talep başına yazılır; yalnız içeriği değişen talep yeniden yazılır', () => {
  const h = persistHarness();
  h.api.qPersistLocal();assert.equal(h.writes.length, 0, 'giriş anında yazılmaz');
  h.drain();
  assert.deepEqual(h.writes.sort(), ['lcw.quotations.v2.index', 'lcw.quotations.v2.req.r1', 'lcw.quotations.v2.req.r2']);
  assert.deepEqual(JSON.parse(h.store.get('lcw.quotations.v2.index')).ids, ['r1', 'r2']);
  h.writes.length = 0;
  for (let i = 0; i < 10; i++) { h.state.requests[1].items[0].price = String(i); h.api.qPersistLocal(); }
  assert.equal(h.timeouts.length, 1, 'ardışık çağrılar tek tura birleşir');
  h.drain();
  assert.deepEqual(h.writes, ['lcw.quotations.v2.req.r2', 'lcw.quotations.v2.index'], 'değişmeyen r1 yeniden yazılmaz');
  assert.equal(JSON.parse(h.store.get('lcw.quotations.v2.req.r2')).items[0].price, '9');
});

test('tur boşta dilimlenir; tur sırasında gelen değişiklik kaybolmaz, yeni tura kalır', () => {
  const h = persistHarness();
  h.state.requests = Array.from({ length: 6 }, (_, i) => ({ id: 'r' + i, items: [{ id: 'l', price: String(i) }] }));
  h.api.qPersistLocal();h.timeouts.shift()();
  let calls = 0;h.idles.shift()({ timeRemaining: () => (calls++ < 2 ? 50 : 0), didTimeout: false });
  const firstSlice = h.writes.filter(key => key.includes('.req.')).length;
  assert.ok(firstSlice > 0 && firstSlice < 6, 'ilk dilim tüm talepleri yazmadan durur: ' + firstSlice);
  h.state.requests[0].items[0].price = 'yeni';h.api.qPersistLocal();
  h.drain();
  assert.equal(JSON.parse(h.store.get('lcw.quotations.v2.req.r0')).items[0].price, 'yeni', 'tur sırasında değişen talep sonraki turda yazılır');
  assert.equal(JSON.parse(h.store.get('lcw.quotations.v2.index')).ids.length, 6);
});

test('silinen talebin anahtarı kaldırılır; eski cihaz geneli v1 anahtarı ilk başarılı yazımda silinir', () => {
  const h = persistHarness({ stored: { 'lcw.quotations.v1': '{"requests":[]}' } });
  h.api.qPersistLocalNow();assert.equal(h.store.has('lcw.quotations.v1'), false);
  h.state.requests = h.state.requests.filter(req => req.id !== 'r1');h.api.qPersistLocalNow();
  assert.equal(h.store.has('lcw.quotations.v2.req.r1'), false);assert.deepEqual(JSON.parse(h.store.get('lcw.quotations.v2.index')).ids, ['r2']);
});

test('okuma dizin sırasını korur; dizin yoksa null döner (v1 yedeğine düşülür)', () => {
  const h = persistHarness({ stored: { 'lcw.quotations.v2.index': '{"version":2,"ids":["b","a","missing"]}', 'lcw.quotations.v2.req.a': '{"id":"a"}', 'lcw.quotations.v2.req.b': '{"id":"b"}' } });
  assert.deepEqual(h.api.qReadLocalCache().requests.map(req => req.id), ['b', 'a']);
  assert.equal(persistHarness().api.qReadLocalCache(), null);
  assert.match(QUOTATIONS, /let parsed=qReadLocalCache\(\);\n\s*if\(!parsed\)try\{parsed=JSON\.parse\(BLStorage\.getItem\(STORAGE_KEY\)/);
});

test('sayfa gizlenir/kapanırken bekleyen ya da süren yazım hemen tamamlanır', () => {
  const h = persistHarness();
  h.listeners.pagehide();assert.equal(h.writes.length, 0, 'bekleyen yazım yokken yazılmaz');
  h.api.qPersistLocal();h.listeners.pagehide();assert.equal(h.store.has('lcw.quotations.v2.req.r2'), true);
  const g = persistHarness();g.api.qPersistLocal();g.timeouts.shift()();
  g.idles.shift()({ timeRemaining: () => 0, didTimeout: false });assert.equal(g.store.has('lcw.quotations.v2.req.r1'), false, 'süre yokken dilim yazmaz');
  g.env.document.visibilityState = 'hidden';g.docListeners.visibilitychange();
  assert.equal(g.store.has('lcw.quotations.v2.req.r1') && g.store.has('lcw.quotations.v2.req.r2'), true, 'gizlenince süren tur tamamlanır');
  const b = persistHarness();b.api.qPersistLocal();b.listeners.beforeunload();assert.equal(b.store.has('lcw.quotations.v2.index'), true);
});

test('yazım hatası sessiz kalmaz; zamanlayıcısız ortamda anında yazar; anahtarlar kullanıcıya özel ve eşitlenmez', () => {
  const h = persistHarness({ timers: false });
  h.api.qPersistLocal();assert.equal(h.store.has('lcw.quotations.v2.req.r1'), true);
  h.env.BLStorage.setItem = () => { throw new Error('quota'); };
  assert.equal(h.api.qPersistLocalNow(), false);assert.equal(h.toasts.length, 1);
  const scoped = STORAGE.slice(STORAGE.indexOf('var prefixes=['), STORAGE.indexOf('var SYNCED=['));
  assert.match(scoped, /'lcw\.quotations\.v2\.'/);
  assert.doesNotMatch(STORAGE.slice(STORAGE.indexOf('var SYNCED=[')), /'lcw\.quotations\.v2\.'/);
});

/* ---------- 4) Kayıt planı ve hafif anlık görüntü ---------- */
function planHarness() {
  const qNorm = value => String(value ?? '').trim();
  const qMoneyNumber = value => { const n = Number(String(value ?? '').replace(',', '.')); return String(value ?? '').trim() === '' ? NaN : n; };
  const code = `${slice('  const qServerState=new Map()', '  function qReapplyPendingLines(')}
    ${slice('  const qSamePriceText=', '  let qConflictNoticeAt=0;')}
    return {qRememberServerState,qPlanSave,qServerSnapshot,qRequestShape,serverState:qServerState,expected:qExpectedState};`;
  return new Function('qNorm', 'qMoneyNumber', code)(qNorm, qMoneyNumber);
}
const request = () => ({ id: 'q', note: 'n', capacityConfirmed: false, manufacturers: [{ name: 'A', email: '' }], models: [], sortOrder: 0, round: 2, rounds: [{ round: 1 }],
  items: [1, 2, 3].map(i => ({ id: 'l' + i, modelKey: 'm' + i, manufacturer: 'A', price: String(i), approved: false, dropped: false, options: [{ id: 'o', price: '1' }], rev: i, updatedAt: 't', updatedBy: 'u', history: Array.from({ length: 200 }, (_, k) => ({ type: 'price', value: k })) })) });

test('sunucu anlık görüntüsü satır geçmişini taşımaz ama tam kopyayla aynı şekil/rev/fiyat bilgisini taşır', () => {
  const p = planHarness(), req = request();
  const snap = p.qServerSnapshot(req);
  assert.equal(snap.items[0].history, undefined);assert.equal(snap.items[0].updatedAt, undefined);assert.equal(snap.rounds, undefined);
  assert.equal(snap.items[1].rev, 2);assert.deepEqual(snap.items[0].options, req.items[0].options);
  assert.notEqual(snap.items[0].options, req.items[0].options, 'derin kopya');
  assert.equal(p.qRequestShape(snap), p.qRequestShape(JSON.parse(JSON.stringify(req))));
});

test('yapı değişmeyen kayıtta türetilen beklenen hâl, tam kopya ile aynı sonraki planı üretir', () => {
  // Aynı düzenleme dizisi: tabandan türetme (yeni yol) ve her adımda tam kopya (eski yol) aynı işlemleri üretmeli.
  const run = mode => {
    const p = planHarness(), req = request();p.qRememberServerState(req);const plans = [];
    const steps = [r => { r.items[0].price = '9'; }, r => { r.items[1].approved = true; }, r => { r.items[0].price = '9'; r.items[2].dropped = true; }, r => { r.items[0].price = '1'; delete r.items[1].approved; }, r => { r.note = 'yeni'; r.items[1].price = '5'; }, r => { r.items[1].price = '6'; }];
    for (const step of steps) {
      step(req);const plan = p.qPlanSave(req);plans.push(JSON.stringify(plan));
      if (mode === 'full') p.expected.set(req.id, JSON.parse(JSON.stringify(req)));
    }
    return plans;
  };
  const derived = run('derived'), full = run('full');
  assert.deepEqual(derived, full);
  assert.match(derived[4], /"structural":true/);assert.match(derived[0], /"structural":false/);
  assert.match(derived[3], /"lineId":"l2","patch":\{"approved":false\}/);
});

test('yapı değişmeyen kayıtta tüm talep kopyalanmaz; değişmeyen satır nesneleri paylaşılır', () => {
  const p = planHarness(), req = request();p.qRememberServerState(req);
  const base = p.expected.get('q');req.items[0].price = '7';p.qPlanSave(req);
  const next = p.expected.get('q');
  assert.notEqual(next, base);assert.equal(next.items[1], base.items[1]);assert.notEqual(next.items[0], base.items[0]);
  assert.equal(next.items[0].price, '7');assert.equal(base.items[0].price, '1', 'taban (sunucu hâli) değişmez');
  assert.equal(p.serverState.get('q').items[0].price, '1');
});

/* ---------- 5) Kapanış koruması ---------- */
test('gönderilmemiş, yolda ya da başarısız fiyat varken kapanış durdurulur; odaktaki hücre önce kuyruğa alınır', () => {
  assert.match(QUOTATIONS, /function qHasUnsavedWork\(\)\{return qPendingLines\.size>0\|\|qSyncState\.inflight>0\|\|qSyncState\.unsaved\.size>0\|\|qStructuralSaves\.size>0\|\|\(typeof qRemovalsPending==='number'&&qRemovalsPending>0\);\}/, 'yoldaki model silme/geri alma da bekleyen iştir (v2026-12-02)');
  assert.match(QUOTATIONS, /window\.addEventListener\('beforeunload',event=>\{if\(!qHasUnsavedWork\(\)\)return;event\.preventDefault\(\);event\.returnValue='';\}\);/);
  assert.match(QUOTATIONS, /hasUnsavedWork:\(\)=>qHasUnsavedWork\(\),/);
  const guard = DESK.slice(DESK.indexOf("window.addEventListener('beforeunload',event=>{"), DESK.indexOf('},{capture:true});'));
  assert.match(guard, /commitInput\(host,view\.req,input\)/);assert.match(guard, /commitTarget\(host,view\.req,input\)/);
  // Pencere dinleyici sırasına güvenilmez: hücreyi kuyruğa alan dinleyici kapanışı kendisi de durdurur.
  assert.match(guard, /if\(Q\(\)\?\.hasUnsavedWork\?\.\(\)\)\{event\.preventDefault\(\);event\.returnValue='';\}/);
  assert.match(DESK, /\},\{capture:true\}\);/, 'koruma bubble aşamasındaki kontrolden önce çalışır');
});

/* ---------- 2) Blur taraması ---------- */
test('matris yoğun alan olarak işaretlenir; içindeki odak gezinmesi blur taramasını tetiklemez', () => {
  assert.match(QUOTATIONS, /class="quotationTableWrap pdMatrixWrap" data-pd-matrix data-blur-skip>/);
  assert.match(BLUR, /const focusSchedule=event=>\{const el=event&&event\.target;if\(el&&el\.nodeType===1&&el\.closest\('\[data-blur-skip\]'\)\)return;schedule\(\);\};/);
  assert.match(BLUR, /addEventListener\('focusin',focusSchedule\)/);assert.match(BLUR, /addEventListener\('focusout',focusSchedule\)/);
  assert.doesNotMatch(BLUR, /addEventListener\('focus(in|out)',schedule\)/);
});

test('seçim açılır paneli zaten gizliyken yeniden yazılmaz (boş mutasyon üretmez)', () => {
  assert.match(SELECTION, /if\(panel&&!panel\.hidden\)panel\.hidden=true;/);
  assert.doesNotMatch(SELECTION, /if\(panel\)panel\.hidden=true;/);
});

/* ---------- 3) Çizim ---------- */
test('matris 30 modelden büyükse sanal pencere; ilk çizim bilinen satır yüksekliğiyle yalnız görünen satırlar', () => {
  assert.match(DESK, /const MATRIX_VIRTUAL_MIN=30;/);
  assert.match(DESK, /const virtual=matrix\.models\.length>MATRIX_VIRTUAL_MIN,hinted=virtual&&matrixHinted\(\),initialEnd=virtual\?matrixInitialRows\(\):matrix\.models\.length,/);
  const block = DESK.slice(DESK.indexOf('  const matrixHints='), DESK.indexOf('  function matrixAfterPaint('));
  const api = new Function('window', `${block};return {matrixHints,matrixInitialRows};`);
  const cold = api({ innerHeight: 900 });assert.equal(cold.matrixInitialRows(), 25);
  const warm = api({ innerHeight: 900 });warm.matrixHints.rowHeight = 62;warm.matrixHints.viewport = 540;assert.equal(warm.matrixInitialRows(), 10);
  // İlk karede ResizeObserver tampon satır eklemez; tampon ve gerçek ölçüm boyamadan sonra gelir.
  assert.match(DESK, /if\(view\.observedHeight===undefined\|\|height===view\.observedHeight\)\{view\.observedHeight=height;return;\}/);
  assert.match(DESK, /if\(!hinted\)matrixRenderWindow\(view\);\n\s*else matrixAfterPaint\(/);
});

test('Enter gezinmesi geometriyi yazımdan önce okur; pencere değişmediyse DOM’a dokunmaz; flaş zorunlu yerleşim yapmaz', () => {
  assert.match(DESK, /const view=matrixViews\.get\(host\),geometry=view\?\.virtual\?matrixGeometryNow\(view\):null;\n\s*commitInput\(host,req,input\);/);
  assert.match(DESK, /if\(view\.windowKey===keepKey&&view\.windowModels===matrix\.models&&view\.windowTbody===tbody\)return;/);
  assert.match(DESK, /next\.focus\(view\?\.virtual&&!dc\?\{preventScroll:true\}:undefined\)/);
  assert.doesNotMatch(DESK, /void td\.offsetWidth/);
  assert.match(DESK, /if\(head\.__pdHtml!==html\)\{head\.innerHTML=html;head\.__pdHtml=html;\}/);
});

test('talep seçimi listeyi baştan çizmez; referans yüklenince yalnız referans hücreleri yenilenir', () => {
  assert.match(QUOTATIONS, /if\(btn\.isConnected&&nav\.contains\(btn\)\)\{nav\.querySelectorAll\('\.quotationNavItem\.isActive'\)\.forEach\(item=>item\.classList\.remove\('isActive'\)\);btn\.classList\.add\('isActive'\);qRenderDetail\(\);\}/);
  assert.match(DESK, /Q\(\)\.withCollectionRead\(\(\)=>patchReferenceCells\(\)\):patchReferenceCells\(\)/);
  assert.match(DESK, /if\(String\(matrixLayout\.sort\?\.key\|\|''\)\.startsWith\('ref:'\)\)\{rerenderMatrices\(\);return;\}/);
});

test('matris model görseli satır yüksekliğini doldurur ama aşmaz; model sütunu görsel kadar genişler', () => {
  // Satır: 4 px üst/alt dolgu + 3 satırlık model metni (~53 px, gerçek tarayıcıda ölçüldü, satır 60,7 px).
  const rule = DESK_CSS.match(/\.pdModel \.pdThumb\{width:(\d+)px;height:(\d+)px;flex:0 0 (\d+)px\}/);
  assert.ok(rule, 'matris görsel kuralı bulunamadı');
  const [, width, height, basis] = rule.map(Number);
  assert.ok(height >= 48 && height <= 52, 'görsel satır içeriğini doldurur ve satırı uzatmaz: ' + height);
  assert.equal(width, basis);assert.ok(width >= 40, 'görsel oranı korunur');
  assert.match(DESK, /const COL_DEFAULT=\{model:208,/, 'varsayılan model sütunu görsel büyümesi kadar (+18 px) genişler');
});
