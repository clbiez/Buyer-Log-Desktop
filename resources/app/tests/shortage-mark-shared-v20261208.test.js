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

/* ---- Paylaşım öncesi işaretlerin tek seferlik yayımı (cp-shortage-backfill.js) ---- */
const fsp = require('node:fs/promises');
const backfill = require(path.join(ROOT, 'server', 'lib', 'cp-shortage-backfill'));

async function headOf(sim, viewer, owner) {
  return path.join(sim.devices[viewer].mirror, 'BUYER_LOG_SYNC', 'changes', encodeURIComponent(sim.devices[owner].id), '_head.json');
}

test('eski sürümde konmuş işaret: eşler alanı ilan edene kadar beklenir, sonra bir kez yayımlanır ve eşe ulaşır', { timeout: 90000 }, async () => {
  const sim = await createSimulation({ seed: 81209, devices: 2 });
  const id = 'cp-order:3300124|MINECR|EQ', other = 'cp-order:3300125|MINECR|EQ';
  const [a, b] = sim.devices;
  try {
    await sim.syncRound(); await sim.replicator.flush();
    // Eski sürüm: alan izin listesinde yok, giden ve gelen pakette silinir.
    policy.PEER_CP_FIELDS.delete('shortage');
    try {
      await a.db.queuePatch({ id, patch: { shortage: { ...MARK, by: 'user-0' } }, userId: 'user-0' });
      // B'nin kendi işareti: A onu yeniden yayımlamaz (yazar B).
      await b.db.queuePatch({ id: other, patch: { shortage: { ...MARK, by: 'user-1' } }, userId: 'user-1' });
      await sim.settle();
    } finally { policy.PEER_CP_FIELDS.add('shortage'); }
    assert.strictEqual((await b.db.read()).records[id], undefined, 'eski sürümde işaret B\'ye gitmemiş olmalı');

    // B eski sürümde kalmış gibi: A'nın gördüğü B head'i alanı ilan etmiyor → bekle, hiçbir şey yazma.
    const bHeadAtA = await headOf(sim, 0, 1);
    const head = JSON.parse(await fsp.readFile(bHeadAtA, 'utf8'));
    delete head.cpPeerFields;
    await fsp.writeFile(bHeadAtA, JSON.stringify(head));
    let status = await a.sync.syncOnce();
    assert.strictEqual(status.cpPeerCapabilityKnown, true);
    assert.ok(status.cpFieldUnsupportedPeers.some(item => item.deviceId === b.id && item.missing.includes('shortage')));
    const journalBefore = (await a.db.read()).journal.length;
    assert.deepStrictEqual(await backfill.runShortageBackfill({ localDb: a.db, status }), { ran: false, reason: 'peers-not-ready' });
    const waiting = await a.db.read();
    assert.strictEqual(waiting.journal.length, journalBefore);
    assert.ok(!waiting.migrations[backfill.MIGRATION_KEY]);

    // B güncellendi: head alanı yeniden ilan eder.
    head.cpPeerFields = [...policy.PEER_CP_FIELDS].sort();
    await fsp.writeFile(bHeadAtA, JSON.stringify(head));
    status = await a.sync.syncOnce();
    assert.deepStrictEqual(status.cpFieldUnsupportedPeers, []);
    const result = await backfill.runShortageBackfill({ localDb: a.db, status });
    assert.deepStrictEqual(result, { ran: true, republished: 1, ownerSkipped: 0 });
    await sim.settle();
    assert.deepStrictEqual((await b.db.read()).records[id].shortage, { ...MARK, by: 'user-0' });
    // B'nin işareti A tarafından taşınmadı; B kendi geçişinde taşır.
    assert.strictEqual((await a.db.read()).records[other], undefined);
    const bStatus = await b.sync.syncOnce();
    assert.deepStrictEqual(await backfill.runShortageBackfill({ localDb: b.db, status: bStatus }), { ran: true, republished: 1, ownerSkipped: 0 });
    await sim.settle();
    assert.deepStrictEqual((await a.db.read()).records[other].shortage, { ...MARK, by: 'user-1' });

    // Tek seferlik: ikinci çağrı yazmaz.
    const after = (await a.db.read()).journal.length;
    assert.strictEqual((await backfill.runShortageBackfill({ localDb: a.db, status: await a.sync.syncOnce() })).ran, false);
    assert.strictEqual((await a.db.read()).journal.length, after);
    const states = await Promise.all(sim.devices.map(device => device.db.read()));
    for (const state of states) assert.strictEqual(state.conflicts.filter(item => !item.resolved).length, 0);
  } finally { policy.PEER_CP_FIELDS.add('shortage'); await sim.close(); }
});

test('geri doldurma seçimi: yalnız bu cihazın dolu işaretleri; kapı eski/bilinmeyen eşte kapalı; sahibi olmayan atlanır', async () => {
  const state = { deviceId: 'dev-a', records: {
    'cp-order:1|M|C': { shortage: { qty: 1, by: 'u1' }, _fieldWriters: { shortage: { d: 'dev-a', s: 3 } } },
    'cp-order:2|M|C': { shortage: { qty: 2, by: 'u2' }, _fieldWriters: { shortage: { d: 'dev-b', s: 9 } } },
    'cp-order:3|M|C': { shortage: null, _fieldWriters: { shortage: { d: 'dev-a', s: 4 } } },
    'cp-order:4|M|C': { shortage: { qty: 4, by: 'u1' } },
    'store:x.json': { shortage: { qty: 5 } },
  } };
  assert.deepStrictEqual(backfill.candidates(state, 'dev-a').map(item => item.id), ['cp-order:1|M|C', 'cp-order:4|M|C']);
  assert.strictEqual(await backfill.peersReady({ online: true, cpPeerCapabilityKnown: false, cpFieldUnsupportedPeers: [] }), false, 'v1 eş var: bilinmiyor');
  assert.strictEqual(await backfill.peersReady({ online: true, cpPeerCapabilityKnown: true }), false, 'eski sync durumu: alan yok');
  assert.strictEqual(await backfill.peersReady({ online: true, cpPeerCapabilityKnown: true, cpFieldUnsupportedPeers: [{ deviceId: 'x', missing: ['notes'] }] }), true);
  assert.strictEqual(await backfill.peersReady({ online: false, cpPeerCapabilityKnown: true, cpFieldUnsupportedPeers: [] }), false);
  // Eski sürüm eş: etkinse (son sağlık raporu taze) bekle; etkin değilse (emekli kurulum) beklemez; bilinmiyorsa bekle.
  const old = { online: true, cpPeerCapabilityKnown: true, cpFieldUnsupportedPeers: [{ deviceId: 'old', missing: ['shortage'] }] };
  assert.strictEqual(await backfill.peersReady(old), false);
  assert.strictEqual(await backfill.peersReady(old, { isActive: async () => true }), false);
  assert.strictEqual(await backfill.peersReady(old, { isActive: async id => id !== 'old' }), true);

  const queued = [];
  let migrations = {};
  const fakeDb = {
    getDeviceId: () => 'dev-a',
    read: async () => ({ ...state, migrations }),
    queuePatches: async items => { queued.push(...items); return { count: items.length }; },
    transaction: async fn => { const next = { migrations }; await fn(next); migrations = next.migrations; },
  };
  const ready = { online: true, cpPeerCapabilityKnown: true, cpFieldUnsupportedPeers: [] };
  const result = await backfill.runShortageBackfill({ localDb: fakeDb, status: ready, ownerOf: (id, userId) => ({ known: true, allowed: userId === 'u1' && id === 'cp-order:1|M|C' }) });
  assert.deepStrictEqual(result, { ran: true, republished: 1, ownerSkipped: 1 });
  assert.deepStrictEqual(queued.map(item => [item.id, item.userId, item.patch.shortage.qty]), [['cp-order:1|M|C', 'u1', 1]]);
  assert.strictEqual(migrations[backfill.MIGRATION_KEY].republished, 1);
});

test('sunucu geri doldurmayı sync tamamlanınca çağırır; sync head alanları ilan eder', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const start = server.indexOf('async function publishSyncHealth');
  const body = server.slice(start, server.indexOf('\n}\n', start));
  assert.match(body, /cpShortageBackfill\.runShortageBackfill\(\{ localDb, status, ownerOf/);
  const sync = fs.readFileSync(path.join(ROOT, 'server', 'lib', 'sync-settings.js'), 'utf8');
  assert.match(sync, /cpPeerFields: CP_PEER_FIELDS/);
});

test('eski eş varken etkinlik denetimi aralıklı: her sync sağlık raporu okumaz', async () => {
  let checks = 0, t = 0, reads = 0;
  const db = { getDeviceId: () => 'd', read: async () => { reads++; return { records: {}, migrations: {} }; }, queuePatches: async () => ({}), transaction: async fn => fn({ migrations: {} }) };
  const status = { online: true, cpPeerCapabilityKnown: true, cpFieldUnsupportedPeers: [{ deviceId: 'old', missing: ['shortage'] }] };
  const isActive = async () => { checks++; return true; };
  assert.strictEqual((await backfill.runShortageBackfill({ localDb: db, status, isActive, clock: () => t })).reason, 'peers-not-ready');
  t += 60000;
  await backfill.runShortageBackfill({ localDb: db, status, isActive, clock: () => t });
  assert.strictEqual(checks, 1, 'aralık dolmadan yeniden denetlenmez');
  assert.strictEqual(reads, 0, 'kapı kapalıyken yerel DB okunmaz');
  t += backfill.LIVENESS_INTERVAL_MS;
  const result = await backfill.runShortageBackfill({ localDb: db, status, isActive: async () => { checks++; return false; }, clock: () => t });
  assert.strictEqual(checks, 2);
  assert.deepStrictEqual(result, { ran: true, republished: 0, ownerSkipped: 0 });
});
