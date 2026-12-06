'use strict';

/* Model görseli küçük resim önbelleği HESABA aittir (2026-12-06).
 *
 * Değişmez: özel sahipli bir görselin küçük resmi, aynı cihaz/tarayıcı
 * profilindeki başka bir hesaba ya da oturumsuz bir sayfaya hiçbir istemci
 * önbelleği yoluyla (CacheStorage, bellek haritası, peekThumbnail, pano)
 * verilmez. Yetkinin tek kaynağı sunucudur; önbellek yalnız aynı hesabın
 * daha önce yetkiyle aldığı görseli hızlandırır.
 *
 * Sunucunun `no-store` dediği (özel sahipli) görselin küçük resmi diske hiç
 * yazılmaz: hesap ayrımı sayfanın bildiği kimliğe dayanır, yanıtı yetkilendiren
 * ise oturum çerezidir; ikisi başka sekmedeki hesap değişimiyle ayrışabilir.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const fs = require('node:fs');
const path = require('node:path');

const { createModelImageCache } = require('../public/model-image-cache.js');

const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
const PRIVATE_SOURCE = '/api/collection-images/ci_private_a';
const PRIVATE_B_SOURCE = '/api/collection-images/ci_private_b';
const SHARED_SOURCE = '/api/collection-images/ci_shared_1';
const LEGACY_NAME = 'buyer-log-model-thumbnails-v2';

// Tarayıcı profili: adlandırılmış önbellekleriyle tek CacheStorage.
function browserProfile() {
  const stores = new Map();
  const reads = [];
  const cacheFor = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const entries = stores.get(name);
    return {
      async match(request) { reads.push(name); return entries.get(request.url)?.clone(); },
      async put(request, response) { entries.set(request.url, response.clone()); },
      async delete(request) { return entries.delete(request.url); },
      async keys() { return [...entries.keys()].map(url => new Request(url)); },
    };
  };
  return {
    stores, reads,
    caches: {
      async open(name) { return cacheFor(String(name)); },
      async delete(name) { return stores.delete(String(name)); },
      async keys() { return [...stores.keys()]; },
      async has(name) { return stores.has(String(name)); },
    },
  };
}

/* Sunucu (server.js /api/collection-images/:id ile aynı kural): özel sahipli
   görsel yalnız `access` içindeki oturuma ve `private, no-store` ile verilir;
   diğer görseller her oturuma `immutable` gider. Oturum çerezi (session.user)
   sayfanın bildiği kimlikten (BL_USER_CONTEXT) ayrıdır. */
const defaultAccess = () => ({ [PRIVATE_SOURCE]: ['buyer-a'], [PRIVATE_B_SOURCE]: ['buyer-b'] });
function page(profile, { user, session = user, access = defaultAccess(), counters }) {
  let objectId = 0;
  const env = {
    caches: profile.caches,
    location: { origin: 'http://localhost:4173' },
    Request, Response, Blob, FileReader: class {
      readAsDataURL(blob) { this.result = `data:${blob.type};base64,AAAA`; queueMicrotask(() => this.onload?.()); }
    },
    session: { user: session },
    fetch: async source => {
      counters.fetches++;
      if (!env.session.user) return new Response('', { status: 401 });
      const owners = access[source];
      if (owners && !owners.includes(env.session.user)) return new Response('', { status: 403 });
      return new Response(new Blob([`bytes:${source}`], { type: 'image/jpeg' }), { status: 200, headers: { 'Cache-Control': owners ? 'private, no-store' : 'private, max-age=31536000, immutable' } });
    },
    URL: {
      createObjectURL() { return `blob:${user || 'anon'}-${++objectId}`; },
      revokeObjectURL() { counters.revoked++; },
    },
    Image: class FakeImage {
      set src(value) { this._src = value; queueMicrotask(() => this.onload?.()); }
      get src() { return this._src; }
      async decode() {}
    },
  };
  if (user) env.BL_USER_CONTEXT = { id: user };
  const cache = createModelImageCache(env, { thumbnailer: async () => new Blob(['webp-thumb'], { type: 'image/webp' }) });
  return { env, cache };
}

const newCounters = () => ({ fetches: 0, revoked: 0 });
const settle = () => new Promise(resolve => setImmediate(resolve));
const request = { modelId: '2108736', colourCode: 'BLUE-01', source: PRIVATE_SOURCE };
const sharedRequest = { modelId: '99', colourCode: 'RED', source: SHARED_SOURCE };
const diskEntries = profile => [...profile.stores.values()].reduce((sum, entries) => sum + entries.size, 0);

test('A hesabının özel küçük resmi aynı tarayıcı profilinde B hesabına diskten verilmez', async () => {
  const profile = browserProfile();
  const a = page(profile, { user: 'buyer-a', counters: newCounters() });
  assert.match(await a.cache.getThumbnail(request), /^blob:buyer-a-/);

  const counters = newCounters();
  const b = page(profile, { user: 'buyer-b', counters });
  await assert.rejects(b.cache.getThumbnail(request), /could not be loaded/i);
  assert.equal(counters.fetches, 1, 'B için karar sunucuya sorulur; önbellek yetkinin önüne geçmez');
  assert.equal(b.cache.peekThumbnail(PRIVATE_SOURCE), '', 'B belleğinde de küçük resim oluşmaz');
  await assert.rejects(b.cache.bind({ dataset: { src: PRIVATE_SOURCE } }), /could not be loaded/i);
  await assert.rejects(b.cache.getClipboardDataUrl(request), /403/, 'pano yolu da sunucu yetkisinden geçer');
});

test('oturum kapandıktan sonra (kimlik yok, çerez yok) disk okunmaz ve yazılmaz', async () => {
  const profile = browserProfile();
  const a = page(profile, { user: 'buyer-a', counters: newCounters() });
  await a.cache.getThumbnail(request);
  await a.cache.getThumbnail(sharedRequest);
  await settle();
  profile.reads.length = 0;
  const sizeBefore = diskEntries(profile);
  assert.equal(sizeBefore, 1, 'yalnız paylaşılan görselin küçük resmi diskte');

  const counters = newCounters();
  const loggedOut = page(profile, { user: '', session: '', counters });
  await assert.rejects(loggedOut.cache.getThumbnail(request), /could not be loaded/i);
  assert.equal(counters.fetches, 1, 'oturumsuz istek sunucuya gider ve reddedilir');
  assert.deepEqual(profile.reads, [], 'kimlik bilinmeden disk önbelleğinden okuma yapılmaz');

  // Kimlik çözülememiş ama çerez geçerli bir sayfa da diske hiçbir şey bırakmaz.
  const unknown = page(profile, { user: '', session: 'buyer-a', counters: newCounters() });
  assert.match(await unknown.cache.getThumbnail(request), /^blob:/);
  assert.match(await unknown.cache.getThumbnail({ modelId: '7', colourCode: 'X', source: '/api/collection-images/ci_shared_2' }), /^blob:/);
  await settle();
  assert.deepEqual(profile.reads, []);
  assert.equal(diskEntries(profile), sizeBefore, 'kimliksiz yazım yok');
  assert.equal(unknown.cache.diskCacheName(), '');
});

test('aynı hesap yeniden açılışta paylaşılan küçük resmi ağa çıkmadan kendi disk önbelleğinden alır', async () => {
  const profile = browserProfile();
  const first = page(profile, { user: 'buyer-a', counters: newCounters() });
  await first.cache.getThumbnail(sharedRequest);

  const counters = newCounters();
  const reopened = page(profile, { user: 'buyer-a', counters });
  assert.match(await reopened.cache.getThumbnail(sharedRequest), /^blob:buyer-a-/);
  assert.equal(counters.fetches, 0, 'disk isabeti korunur');
  assert.deepEqual([...new Set(profile.reads)], [first.cache.diskCacheName()]);
  assert.notEqual(first.cache.diskCacheName(), page(profile, { user: 'buyer-b', counters: newCounters() }).cache.diskCacheName());
});

test('kimlikleri yalnız dosya adına uymayan karakterle ayrılan hesaplar aynı önbelleğe düşmez', () => {
  const profile = browserProfile();
  const names = ['a.b', 'a_b', 'a b', 'A.B'].map(user => page(profile, { user, counters: newCounters() }).cache.diskCacheName());
  assert.equal(new Set(names).size, names.length);
});

test('sayfa yenilenmeden hesap değişirse bellekteki küçük resimler yeni hesaba taşınmaz', async () => {
  const profile = browserProfile(), counters = newCounters();
  const tab = page(profile, { user: 'buyer-a', counters });
  const url = await tab.cache.getThumbnail(request);
  await tab.cache.preloadOriginal(request);
  assert.equal(tab.cache.peekThumbnail(PRIVATE_SOURCE), url);
  assert.deepEqual(tab.cache.stats(), { thumbnailMemoryEntries: 1, originalMemoryEntries: 1, thumbnailInFlight: 0, originalInFlight: 0 });

  // Başka sekmede hesap değişti: çerez ve sayfanın bildiği kimlik artık B.
  tab.env.session.user = 'buyer-b';
  tab.env.BL_USER_CONTEXT = { id: 'buyer-b' };
  assert.equal(tab.cache.peekThumbnail(PRIVATE_SOURCE), '', 'sıcak önizleme yolu A’nın küçük resmini vermez');
  assert.equal(counters.revoked, 1, 'A’nın object URL’i bırakılır');
  assert.deepEqual(tab.cache.stats(), { thumbnailMemoryEntries: 0, originalMemoryEntries: 0, thumbnailInFlight: 0, originalInFlight: 0 });
  const before = counters.fetches;
  await assert.rejects(tab.cache.getThumbnail(request), /could not be loaded/i);
  assert.equal(counters.fetches, before + 1, 'B için sunucuya sorulur');
});

test('hesap değişimi sırasında süren indirme yeni hesaba teslim edilmez ve onun diskine yazılmaz', async () => {
  const profile = browserProfile(), counters = newCounters();
  const tab = page(profile, { user: 'buyer-a', counters });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const original = tab.env.fetch;
  tab.env.fetch = async source => { const response = await original(source); await gate; return response; };
  const pending = tab.cache.getThumbnail(request);
  await settle();
  tab.env.BL_USER_CONTEXT = { id: 'buyer-b' };
  release();
  await assert.rejects(pending, error => error.code === 'BL_IMAGE_CANCELLED');
  await settle();
  assert.equal(tab.cache.peekThumbnail(PRIVATE_SOURCE), '');
  assert.equal(profile.stores.get(tab.cache.diskCacheName())?.size || 0, 0, 'B’nin önbelleği boş kalır');
  assert.equal(tab.cache.stats().thumbnailMemoryEntries, 0);
});

test('eski ayrımsız önbellek açılışta silinir ve hiçbir hesap için okunmaz', async () => {
  const profile = browserProfile();
  // Eski sürümden kalan, başka hesabın özel küçük resimlerini taşıyabilen ortak önbellek.
  const legacy = await profile.caches.open(LEGACY_NAME);
  await legacy.put(new Request('http://localhost:4173/.buyer-log-cache/model-thumb/x/y.webp'), new Response(new Blob(['old'])));
  await (await profile.caches.open('unrelated-cache')).put(new Request('http://localhost:4173/z'), new Response('z'));
  profile.reads.length = 0;

  const counters = newCounters();
  const b = page(profile, { user: 'buyer-b', counters });
  await b.cache.legacyDiskPurged;
  assert.equal(await profile.caches.has(LEGACY_NAME), false, 'ortak önbellek kaldırılır');
  assert.equal(await profile.caches.has('unrelated-cache'), true, 'Buyer Log küçük resim ailesi dışındaki önbelleğe dokunulmaz');
  await assert.rejects(b.cache.getThumbnail(request));
  assert.ok(!profile.reads.includes(LEGACY_NAME), 'eski önbellekten okuma yapılmaz');

  // Kimlik olmasa da temizlik çalışır (silme hiçbir veriyi açığa çıkarmaz).
  await (await profile.caches.open(LEGACY_NAME)).put(new Request('http://localhost:4173/a'), new Response('a'));
  await page(profile, { user: '', session: '', counters: newCounters() }).cache.legacyDiskPurged;
  assert.equal(await profile.caches.has(LEGACY_NAME), false);
});

test('görsel düşürme ve tam sıfırlama cihazdaki bütün hesapların disk kopyasını kaldırır', async () => {
  const profile = browserProfile();
  const a = page(profile, { user: 'buyer-a', counters: newCounters() });
  const b = page(profile, { user: 'buyer-b', counters: newCounters() });
  const other = { modelId: '98', colourCode: 'RED', source: '/api/collection-images/ci_other' };
  for (const item of [a, b]) { await item.cache.getThumbnail(sharedRequest); await item.cache.getThumbnail(other); }
  const sizes = () => [a, b].map(item => profile.stores.get(item.cache.diskCacheName())?.size || 0);
  assert.deepEqual(sizes(), [2, 2]);

  // Silinen/değişen görsel başka profilin diskinden de geri gelemez.
  await a.cache.invalidate([SHARED_SOURCE]);
  assert.deepEqual(sizes(), [1, 1]);

  await (await profile.caches.open(LEGACY_NAME)).put(new Request('http://localhost:4173/a'), new Response('a'));
  await b.cache.clearAll();
  assert.deepEqual([...profile.stores.keys()].filter(name => name.startsWith('buyer-log-model-thumbnails')), []);
});

test('özel (no-store) görselin küçük resmi diske yazılmaz; her oturumda sunucu yetkisinden geçer', async () => {
  const profile = browserProfile(), access = defaultAccess();
  const counters = newCounters();
  const first = page(profile, { user: 'buyer-a', access, counters });
  const url = await first.cache.getThumbnail(request);
  await first.cache.getThumbnail(sharedRequest);
  await settle();
  assert.equal(profile.stores.get(first.cache.diskCacheName()).size, 1, 'diskte yalnız paylaşılan (immutable) görselin küçük resmi var');
  assert.equal(first.cache.peekThumbnail(PRIVATE_SOURCE), url, 'aynı sayfada bellekten anında gelir');
  assert.equal(await first.cache.getThumbnail(request), url);
  assert.equal(counters.fetches, 2, 'aynı sayfada yeniden indirme yok');

  // Yeniden açılış: özel görsel yeniden sorulur, paylaşılan diskten gelir.
  const reopenedCounters = newCounters();
  const reopened = page(profile, { user: 'buyer-a', access, counters: reopenedCounters });
  assert.match(await reopened.cache.getThumbnail(request), /^blob:buyer-a-/);
  assert.match(await reopened.cache.getThumbnail(sharedRequest), /^blob:buyer-a-/);
  assert.equal(reopenedCounters.fetches, 1);

  // Erişim geri alındı: aynı hesabın kendi cihazında da küçük resim kalmaz.
  access[PRIVATE_SOURCE] = [];
  const revoked = page(profile, { user: 'buyer-a', access, counters: newCounters() });
  await assert.rejects(revoked.cache.getThumbnail(request), /could not be loaded/i);
  assert.equal(revoked.cache.peekThumbnail(PRIVATE_SOURCE), '');
});

test('başka sekmede hesap değişince bayat sekme, yeni hesabın özel küçük resmini eski hesabın diskine bırakmaz', async () => {
  const profile = browserProfile();
  // Sekme A olarak açıldı; başka sekmede B'ye geçildi. Çerez ortak: istekler B olarak
  // yetkilendirilir, bayat sekmenin bildiği kimlik ise hâlâ A'dır.
  const stale = page(profile, { user: 'buyer-a', counters: newCounters() });
  stale.env.session.user = 'buyer-b';
  const bPrivate = { modelId: '55', colourCode: 'B1', source: PRIVATE_B_SOURCE };
  assert.match(await stale.cache.getThumbnail(bPrivate), /^blob:/, 'sunucu B oturumuna verdi; bayat sekme gösterir');
  await settle();
  assert.equal(profile.stores.get(stale.cache.diskCacheName())?.size || 0, 0, 'A’nın disk önbelleğine yazılmaz');

  // Gerçek A oturumu: B'nin özel görseli hiçbir önbellekten gelmez.
  const counters = newCounters();
  const genuineA = page(profile, { user: 'buyer-a', counters });
  await assert.rejects(genuineA.cache.getThumbnail(bPrivate), /could not be loaded/i);
  assert.equal(counters.fetches, 1, 'karar sunucuya sorulur');
  assert.equal(genuineA.cache.peekThumbnail(PRIVATE_B_SOURCE), '');
});

test('hesap değişimiyle bırakılan indirme BLImageRuntime’da negatif önbelleğe girmez', async () => {
  const start = APP.indexOf('const BLImageRuntime=(()=>{');
  const end = APP.indexOf('window.BLImageRuntime=BLImageRuntime;', start);
  assert.ok(start >= 0 && end > start);
  class FakeImage {
    set src(value) { this._src = value; if (value) queueMicrotask(() => this.onload && this.onload()); }
    get src() { return this._src; }
  }
  let mode = 'cancel';
  const window = {
    requestIdleCallback: cb => cb({ timeRemaining: () => 50, didTimeout: false }),
    localStorage: null,
    BLModelImageCache: {
      peekThumbnail: () => '',
      getThumbnail: async () => {
        if (mode === 'cancel') throw Object.assign(new Error('Model image state was reset.'), { code: 'BL_IMAGE_CANCELLED' });
        if (mode === 'denied') throw new Error('Image could not be loaded.');
        return 'blob:ok';
      },
    },
  };
  const runtime = new Function('window', 'Image', 'IntersectionObserver', 'modelImageUrl', 'kolShowImgPopup',
    `${APP.slice(start, end)};return BLImageRuntime;`)(window, FakeImage, undefined, value => value, () => {});

  await assert.rejects(runtime.load(PRIVATE_SOURCE), error => error.code === 'BL_IMAGE_CANCELLED');
  assert.equal(runtime.failed.has(PRIVATE_SOURCE), false, 'bırakılan iş başarısızlık sayılmaz');
  mode = 'ok';
  await runtime.load(PRIVATE_SOURCE);
  assert.equal(runtime.isLoaded(PRIVATE_SOURCE), true, 'yeni hesap yetkiliyse görsel beklemeden yüklenir');

  // Gerçek hata (ör. 403) eskisi gibi kısa süreli negatif önbelleğe girer.
  mode = 'denied';
  await assert.rejects(runtime.load(PRIVATE_B_SOURCE), /could not be loaded/i);
  assert.equal(runtime.failed.has(PRIVATE_B_SOURCE), true);
  await assert.rejects(runtime.load(PRIVATE_B_SOURCE), /negatively cached/i);
});

test('disk önbelleği kapalı-varsayılandır: yalnız sunucunun açıkça kalıcı dediği yanıt diske yazılır', async () => {
  const cases = [
    ['private, max-age=31536000, immutable', true],
    ['public, max-age=600', true],
    [null, false],
    ['', false],
    ['private', false],
    ['max-age=0', false],
    ['private, max-age=31536000, no-cache', false],
    ['private, max-age=31536000, immutable, no-store', false],
    ['NO-STORE', false],
  ];
  for (const [header, persisted] of cases) {
    const profile = browserProfile(), counters = newCounters();
    const first = page(profile, { user: 'buyer-a', counters });
    first.env.fetch = async () => { counters.fetches++; return new Response(new Blob(['bytes'], { type: 'image/jpeg' }), { status: 200, headers: header === null ? {} : { 'Cache-Control': header } }); };
    assert.match(await first.cache.getThumbnail(sharedRequest), /^blob:/);
    await settle();
    assert.equal(diskEntries(profile), persisted ? 1 : 0, `Cache-Control: ${header}`);
  }

  // Paylaşılan görsel yeniden açılışta ağa çıkmaz (kalıcı yanıtın disk isabeti korunur).
  const profile = browserProfile();
  await page(profile, { user: 'buyer-a', counters: newCounters() }).cache.getThumbnail(sharedRequest);
  const reloaded = newCounters();
  assert.match(await page(profile, { user: 'buyer-a', counters: reloaded }).cache.getThumbnail(sharedRequest), /^blob:/);
  assert.equal(reloaded.fetches, 0);

  // `data:` kaynağı içeriğin kendisidir; başlık taşımaz ve eskisi gibi diske yazılır.
  const inline = browserProfile(), inlinePage = page(inline, { user: 'buyer-a', counters: newCounters() });
  inlinePage.env.fetch = async () => new Response(new Blob(['inline'], { type: 'image/png' }));
  await inlinePage.cache.getThumbnail({ modelId: '1', colourCode: 'A', source: 'data:image/png;base64,AAAA' });
  await settle();
  assert.equal(diskEntries(inline), 1);
});
