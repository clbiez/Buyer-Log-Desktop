'use strict';

/* EKSİK ADET İŞARETİ EKİPÇE PAYLAŞILIR (2026-12-08)
 *
 * Saha: CP Tracker'da "Eksik adet olarak işaretle" ile kapatılan bakiye, işaretleyen
 * kullanıcıda "Eksik Yükleme" görünürken diğer kullanıcıda "Üretimde" kalıyordu.
 * Kök neden: cp-order 'shortage' alanı eşler arası izin listesinde (PEER_CP_FIELDS)
 * yoktu; sanitizeDelta onu giden ve gelen pakette siliyordu. İşaret yalnız yazan
 * cihazın overrides.shortagemap'inde kalıyordu. Artık manuel statü gibi ekipçe
 * paylaşılır; yazma yetkisi diğer paylaşılan alanlar gibi sipariş sahibindedir.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const policy = require(path.join(ROOT, 'server', 'lib', 'shared-sync-policy'));
const cpStore = require(path.join(ROOT, 'server', 'lib', 'cp-shared-store'));
const { createSimulation } = require('./helpers/sync-sim');

const MARK = { markedAt: '2026-12-08T09:00:00.000Z', by: 'u1', byName: 'Owner', qty: 257 };

test('shortage eşler arası kanalda: giden ve gelen paket alanı korur, yerel alan yine elenir', () => {
  assert.ok(policy.PEER_CP_FIELDS.has('shortage'));
  assert.strictEqual(cpStore.FIELDS.shortage, 'shortagemap');
  for (const direction of ['outgoing', 'incoming']) {
    const delta = policy.sanitizeDelta({ id: 'cp-order:1|M|C', patch: { shortage: MARK, delivery: 'x' } }, direction);
    assert.ok(delta, direction);
    assert.deepStrictEqual(Object.keys(delta.patch), ['shortage'], direction);
    // İşaretin kaldırılması (alan tombstone'u) da taşınır.
    const cleared = policy.sanitizeDelta({ id: 'cp-order:1|M|C', patch: { shortage: null } }, direction);
    assert.ok(cleared && Object.hasOwn(cleared.patch, 'shortage') && cleared.patch.shortage === null, direction);
  }
});

test('sahip alan listesi tek kaynaktan: yerel DB sahip kuralı ve sunucu sahip kontrolü OWNER_CP_FIELDS okur', () => {
  assert.ok(policy.OWNER_CP_FIELDS.has('shortage'));
  const localDb = fs.readFileSync(path.join(ROOT, 'server', 'lib', 'local-db.js'), 'utf8');
  assert.match(localDb, /SHARED_CP_FIELDS = sharedSyncPolicy\.OWNER_CP_FIELDS/);
  const server = fs.readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const start = server.indexOf('function rejectSharedOwnerWrites');
  const body = server.slice(start, server.indexOf('\n}\n', start));
  assert.match(body, /sharedSyncPolicy\.OWNER_CP_FIELDS/);
  assert.doesNotMatch(body, /\['dates', 'subManufacturer'/);
});

test('istemci: paylaşılan alan yazma yetkisi olmayan kullanıcıya işaret düğmesi gösterilmez', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
  const start = app.indexOf('function cpShortageActionHtml');
  const body = app.slice(start, app.indexOf('\n}\n', start));
  assert.match(body, /_canEditShared===false/);
  const setStart = app.indexOf('async function cpSetShortageMark');
  const setBody = app.slice(setStart, app.indexOf('\n}\n', setStart));
  assert.match(setBody, /_canEditShared===false/);
});

test('iki cihaz: A\'nın işareti ve kaldırması B\'ye ulaşır', { timeout: 60000 }, async () => {
  const sim = await createSimulation({ seed: 81208, devices: 2 });
  try {
    await sim.syncRound(); await sim.replicator.flush();
    const id = 'cp-order:3300123|MINECR|EQ';
    const [a, b] = sim.devices;
    await a.db.queuePatch({ id, patch: { shortage: MARK }, userId: 'user-0' });
    await sim.settle();
    let remote = (await b.db.read()).records[id];
    assert.deepStrictEqual(remote && remote.shortage, MARK);
    await a.db.queuePatch({ id, patch: { shortage: null }, userId: 'user-0' });
    await sim.settle();
    remote = (await b.db.read()).records[id];
    assert.strictEqual(remote && remote.shortage, null);
  } finally { await sim.close(); }
});
