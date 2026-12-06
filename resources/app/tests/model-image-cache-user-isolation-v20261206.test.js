'use strict';

/* Model görseli küçük resim önbelleği HESABA aittir (2026-12-06).
 *
 * Değişmez: özel sahipli bir görselin küçük resmi, aynı cihaz/tarayıcı
 * profilindeki başka bir hesaba ya da oturumsuz bir sayfaya hiçbir istemci
 * önbelleği yoluyla (CacheStorage, bellek haritası, peekThumbnail, pano)
 * verilmez. Yetkinin tek kaynağı sunucudur; önbellek yalnız aynı hesabın
 * daha önce yetkiyle aldığı görseli hızlandırır.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createModelImageCache } = require('../public/model-image-cache.js');

const PRIVATE_SOURCE = '/api/collection-images/ci_private_a';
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

/* Sunucu: özel görseli yalnız `allowed` kümesindeki oturuma verir. Oturum
   çerezi (session.user) sayfanın bildiği kimlikten (BL_USER_CONTEXT) ayrıdır. */
function page(profile, { user, session = user, allowed = ['buyer-a'], counters }) {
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
      if (!allowed.includes(env.session.user)) return new Response('', { status: 403 });
      return new Response(new Blob([`bytes:${source}`], { type: 'image/jpeg' }), { status: 200 });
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
  await settle();
  profile.reads.length = 0;
  const sizeBefore = [...profile.stores.values()].reduce((sum, entries) => sum + entries.size, 0);
  assert.equal(sizeBefore, 1);

  const counters = newCounters();
  const loggedOut = page(profile, { user: '', session: '', counters });
  await assert.rejects(loggedOut.cache.getThumbnail(request), /could not be loaded/i);
  assert.equal(counters.fetches, 1, 'oturumsuz istek sunucuya gider ve reddedilir');
  assert.deepEqual(profile.reads, [], 'kimlik bilinmeden disk önbelleğinden okuma yapılmaz');

  // Kimlik çözülememiş ama çerez geçerli bir sayfa da diske hiçbir şey bırakmaz.
  const unknown = page(profile, { user: '', session: 'buyer-a', counters: newCounters() });
  assert.match(await unknown.cache.getThumbnail(request), /^blob:/);
  await settle();
  assert.deepEqual(profile.reads, []);
  assert.equal([...profile.stores.values()].reduce((sum, entries) => sum + entries.size, 0), sizeBefore, 'kimliksiz yazım yok');
  assert.equal(unknown.cache.diskCacheName(), '');
});

test('aynı hesap yeniden açılışta küçük resmi ağa çıkmadan kendi disk önbelleğinden alır', async () => {
  const profile = browserProfile();
  const first = page(profile, { user: 'buyer-a', counters: newCounters() });
  await first.cache.getThumbnail(request);

  const counters = newCounters();
  const reopened = page(profile, { user: 'buyer-a', counters });
  assert.match(await reopened.cache.getThumbnail(request), /^blob:buyer-a-/);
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
  const everyone = ['buyer-a', 'buyer-b'];
  const a = page(profile, { user: 'buyer-a', allowed: everyone, counters: newCounters() });
  const b = page(profile, { user: 'buyer-b', allowed: everyone, counters: newCounters() });
  const other = { modelId: '99', colourCode: 'RED', source: '/api/collection-images/ci_other' };
  for (const item of [a, b]) { await item.cache.getThumbnail(request); await item.cache.getThumbnail(other); }
  const sizes = () => [a, b].map(item => profile.stores.get(item.cache.diskCacheName())?.size || 0);
  assert.deepEqual(sizes(), [2, 2]);

  // Silinen/değişen görsel başka profilin diskinden de geri gelemez.
  await a.cache.invalidate([PRIVATE_SOURCE]);
  assert.deepEqual(sizes(), [1, 1]);

  await (await profile.caches.open(LEGACY_NAME)).put(new Request('http://localhost:4173/a'), new Response('a'));
  await b.cache.clearAll();
  assert.deepEqual([...profile.stores.keys()].filter(name => name.startsWith('buyer-log-model-thumbnails')), []);
});
