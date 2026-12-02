'use strict';
/* Yerel DB'nin veri büyüdükçe açılışı yavaşlatmaması için sözleşmeler:
   - Tamamlanmış tek seferlik geçiş her açılışta tam anlık görüntüyü yeniden
     yazmaz (300 MB'lık DB'de her açılışta ~3x DB boyutu disk yazımı ve
     onlarca saniyelik kira/olay döngüsü kilidi ölçüldü).
   - Yüklenmiş + onaylanmış eski journal kayıtlarının tam payload'ı sınırsız
     birikmez; kimlik/sıra defteri ve bekleyen işler korunur. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createLocalDb } = require('../server/lib/local-db');
const { quarantineLegacyCollectionDeltas } = require('../server/lib/collection-replication');

async function tempDb(t, options) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'buyerlog-startup-rewrite-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'BuyerLogLocal.db');
  const db = createLocalDb(file, options);
  await db.ensure();
  return { root, file, db };
}
const stamp = file => { const s = fs.statSync(file); return `${s.ino}-${s.size}-${s.mtimeMs}`; };

test('tamamlanmış Collection karantina geçişi açılışta DB anlık görüntüsünü yeniden yazmaz', async t => {
  const { root, file, db } = await tempDb(t);
  await db.queuePatch({ id: 'cp-order:1', patch: { importance: 'High' } });
  const first = await quarantineLegacyCollectionDeltas({ localDb: db, workspaceFileForOwner: () => path.join(root, 'absent.json') });
  assert.equal(first.skipped, undefined);
  const before = stamp(file);
  const traces = [];
  const second = await quarantineLegacyCollectionDeltas({ localDb: db, workspaceFileForOwner: () => path.join(root, 'absent.json'), onTrace: name => traces.push(name) });
  assert.equal(second.skipped, true);
  assert.equal(stamp(file), before, 'no-op migration must not rewrite the snapshot');
  assert.deepEqual(traces, ['COLLECTION_LEGACY_DELTA_QUARANTINED']);
  // A fresh process (new instance, same files) also skips without rewriting.
  const reopened = createLocalDb(file);
  const third = await quarantineLegacyCollectionDeltas({ localDb: reopened, workspaceFileForOwner: () => path.join(root, 'absent.json') });
  assert.equal(third.skipped, true);
  assert.equal(stamp(file), before);
});

async function settledFixture(t, { total = 120, unackedAt = null, pending = 3, journalRetention = { keepTail: 10, minBatch: 20 } } = {}) {
  const ctx = await tempDb(t, { walMaxBytes: 64 * 1024 * 1024, journalRetention });
  const { db } = ctx;
  const bulk = await db.queuePatches(Array.from({ length: total }, (_, i) => ({ id: `cp-order:${i % 40}`, patch: { suppFob: String(i), note: 'x'.repeat(50) } })));
  const ids = bulk.results.map(item => item.eventId);
  await db.markSynced(ids);
  const acked = unackedAt == null ? ids : ids.filter((_, i) => i !== unackedAt);
  await db.markAcknowledgedThrough(Math.floor(total / 2));
  await db.markAcknowledged(acked);
  const open = await db.queuePatches(Array.from({ length: pending }, (_, i) => ({ id: `cp-order:p${i}`, patch: { importance: 'High' } })));
  return { ...ctx, ids, openIds: open.results.map(item => item.eventId) };
}

test('otomatik saklama yalnız yüklenmiş+onaylanmış öneki düşürür; iş verisi, bekleyenler ve onay sayıları aynı kalır', async t => {
  const { db, file, ids, openIds } = await settledFixture(t);
  const before = { hash: await db.businessHash(), pending: await db.pendingCount(), unacked: await db.unacknowledgedCount(), stats: await db.stats() };
  const result = await db.pruneJournal();
  assert.equal(result.pruned, 110, 'keeps the newest settled tail and every open event');
  const state = await db.read();
  assert.equal(state.journal.length, 10 + openIds.length);
  assert.deepEqual(state.journal.slice(-openIds.length).map(item => item.eventId), openIds);
  assert.equal(await db.businessHash(), before.hash);
  assert.equal(await db.pendingCount(), before.pending);
  assert.equal(await db.unacknowledgedCount(), before.unacked, 'pruning must neither acknowledge nor un-acknowledge events');
  const after = await db.stats();
  assert.equal(after.acknowledged, before.stats.acknowledged);
  assert.equal(after.ledgerEventIds, 110);
  assert.equal(state.syncLedger.compactedThrough, 110);
  for (const id of ids.slice(0, 110)) { assert.equal(state.events[id], undefined); assert.ok(state.syncLedger.eventIds[id]); }
  // Replaying a pruned local event (WAL/backup replay or echo) stays a duplicate.
  const replay = await db.queuePatch({ id: 'cp-order:0', patch: { suppFob: 'replayed' }, eventId: ids[0] });
  assert.equal(replay.duplicate, true);
  assert.notEqual((await db.read()).records['cp-order:0'].suppFob, 'replayed');
  // Fresh process sees the identical durable state; no second rewrite is needed.
  const reopened = createLocalDb(file, { walMaxBytes: 64 * 1024 * 1024, journalRetention: { keepTail: 10, minBatch: 20 } });
  assert.equal(await reopened.businessHash(), before.hash);
  assert.equal(await reopened.unacknowledgedCount(), before.unacked);
  const statBefore = stamp(file);
  assert.deepEqual(await reopened.pruneJournal(), { pruned: 0, skipped: true });
  assert.equal(stamp(file), statBefore, 'below threshold no snapshot is written');
});

test('onaylanmamış bir olay, sırası üstündeki yerleşmiş geçmişin budanmasını durdurur', async t => {
  const { db, ids } = await settledFixture(t, { unackedAt: 80 });
  const result = await db.pruneJournal();
  // Contiguous ACK covers 1..60; event #81 is open. Only sequences 1..80 are eligible: 80 - keepTail(10) = 70.
  assert.equal(result.pruned, 70);
  const state = await db.read();
  assert.ok(state.journal.some(item => item.eventId === ids[80] && !item.acknowledged), 'open event payload stays');
  assert.ok(state.syncLedger.compactedThrough < 81, 'published watermark never passes an open event');
});

test('saklama anlık görüntü yazımına eklenir ve kapatılabilir', async t => {
  const on = await settledFixture(t);
  await on.db.transaction(async () => null);
  assert.equal((await on.db.read()).journal.length, 13, 'an existing snapshot write prunes without an extra write');
  const off = await settledFixture(t, { journalRetention: false });
  await off.db.transaction(async () => null);
  assert.equal((await off.db.read()).journal.length, 123);
  assert.deepEqual(await off.db.pruneJournal(), { pruned: 0, skipped: true });
});

test('WAL döndürme eşiği küçük DB için aynı kalır, büyük DB için sınırlı biçimde büyür', () => {
  const { walRotationLimits } = require('../server/lib/local-db');
  assert.deepEqual(walRotationLimits(200 * 1024), { bytes: 1024 * 1024, entries: 2000 });
  assert.deepEqual(walRotationLimits(16 * 1024 * 1024), { bytes: 1024 * 1024, entries: 2000 });
  const mid = walRotationLimits(160 * 1024 * 1024);
  assert.equal(mid.bytes, 10 * 1024 * 1024); assert.equal(mid.entries, 10240);
  assert.deepEqual(walRotationLimits(2 * 1024 * 1024 * 1024), { bytes: 32 * 1024 * 1024, entries: 20000 });
  assert.deepEqual(walRotationLimits(2 * 1024 * 1024 * 1024, 4096), { bytes: 4096, entries: 2000 }, 'explicit limit wins');
});

test('cihaz kimliği küçük DB için de tüm dosya senkron parse edilmeden başlıktan okunur', async t => {
  const { file, db } = await tempDb(t);
  await db.queuePatches(Array.from({ length: 50 }, (_, i) => ({ id: `cp-order:${i}`, patch: { note: 'x'.repeat(200) } })));
  await db.transaction(async () => null);
  const expected = (await db.read()).deviceId;
  const original = fs.readFileSync;
  const fullReads = [];
  fs.readFileSync = function (target, ...rest) { if (path.resolve(String(target)) === file) fullReads.push(target); return original.call(this, target, ...rest); };
  try { assert.equal(createLocalDb(file).getDeviceId(), expected); }
  finally { fs.readFileSync = original; }
  assert.deepEqual(fullReads, [], 'boot must not synchronously read/parse the whole snapshot for the device id');
});

test('başlığı farklı sıralı eski DB dosyasında cihaz kimliği yine bulunur', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'buyerlog-deviceid-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'BuyerLogLocal.db');
  fs.writeFileSync(file, JSON.stringify({ records: { a: { x: 1 } }, deviceId: 'legacy-device-1', schemaVersion: 3 }));
  assert.equal(createLocalDb(file).getDeviceId(), 'legacy-device-1');
});

test('eşzamanlı ilk yüklemeler tek tam okumayı paylaşır; kooperatif yükleme aynı durumu verir', async t => {
  const { file, db } = await tempDb(t);
  await db.queuePatches(Array.from({ length: 300 }, (_, i) => ({ id: `cp-order:${i}`, patch: { note: 'z'.repeat(300), suppFob: String(i) } })));
  await db.transaction(async () => null);
  const expected = await db.businessHash();
  const original = fsp.readFile;
  let snapshotReads = 0;
  fsp.readFile = function (target, ...rest) { if (path.resolve(String(target)) === file) snapshotReads += 1; return original.call(this, target, ...rest); };
  try {
    const cooperative = createLocalDb(file, { cooperativeLoad: true });
    const [a, b] = await Promise.all([cooperative.read(), cooperative.read()]);
    assert.equal(a, b, 'both callers receive the same loaded state');
    assert.equal(snapshotReads, 1, 'concurrent loads must not parse the snapshot twice');
    assert.equal(await cooperative.businessHash(), expected);
  } finally { fsp.readFile = original; }
});

test('açılış sırası: konum → geri yükleme kurtarması → DB yükleme; ilk ekran tam DB yüklemesini beklemez', () => {
  const SERVER = fs.readFileSync(path.join(__dirname, '../server/server.js'), 'utf8');
  assert.match(SERVER, /createLocalDb\(LOCAL_DB_FILE, \{[^}]*cooperativeLoad:true/);
  assert.match(SERVER, /const restoreRecoveryPromise = localDbLocationPromise\.then\(/, 'recovery runs once the DB location is known, before the DB is loaded');
  assert.match(SERVER, /const startupDataGate = restoreRecoveryPromise\.then\(/);
  const ready = SERVER.slice(SERVER.indexOf('const localDbReadyPromise = (async () => {'));
  assert.ok(ready.indexOf('await startupDataGate') > 0 && ready.indexOf('await startupDataGate') < ready.indexOf('await localDb.ensure()'), 'DB load waits for restore recovery');
  const data = SERVER.slice(SERVER.indexOf("app.get('/api/data'"), SERVER.indexOf("app.get('/api/data'") + 600);
  assert.match(data, /await startupDataGate;/);
  assert.doesNotMatch(data, /await localDbReadyPromise/, 'first screen must not wait for the full DB parse');
});

/* 8.0.33 saha (BuyerLogLocal.db 2030 MiB, yalnız 26.907 kayıt / 1.085 journal): ortak belgeler
   belge başına tek kayıt olarak aynalandığından tek bir düzenleme belgenin değişen alanının TAMAMINI
   journal'a yazar. 8.0.35 saha (8.0.34 logu): 25'lik kuyruk ve 125'lik eşikle DB 485 → 1133 MiB'a çıktı
   (journal 25 → 69, ~15 MiB/olay; Koleksiyon çalışma alanı). Kuyruk artık sayı (25) VE boyutla (8 MiB)
   sınırlı, budama her anlık görüntüde; en yeni yerleşmiş olay kalır. Yerleşmemiş hiçbir olay atılmaz. */
test('varsayılan saklama küçük olaylarda 25 tutar ve eşik beklemeden budar; açık olaylar korunur', async t => {
  const { db, openIds } = await settledFixture(t, { total: 30, journalRetention: {} });
  const result = await db.pruneJournal();
  assert.equal(result.pruned, 5, 'default keeps the newest 25 small settled events');
  const state = await db.read();
  assert.equal(state.journal.length, 25 + openIds.length);
  assert.deepEqual(state.journal.slice(-openIds.length).map(item => item.eventId), openIds);
  assert.deepEqual(await db.pruneJournal(), { pruned: 0, skipped: true }, 'nothing more to drop → no snapshot write');
});

test('büyük olaylarda kuyruk 8 MiB ile sınırlıdır; en yeni yerleşmiş olay bütçeyi aşsa da kalır', () => {
  const { pruneSettledJournal } = require('../server/lib/local-db');
  const item = (seq, mib) => ({ eventId: 'e' + seq, id: 'collection-workspaces:o', localSequence: seq, uploaded: true, acknowledged: true, patch: { rows: 'x'.repeat(mib * 1024 * 1024) } });
  const state = { journal: [1, 2, 3, 4, 5, 6].map(seq => item(seq, 3)), events: {} };
  assert.equal(pruneSettledJournal(state, {}).pruned, 4, '3 MiB × 2 fits 8 MiB, a third does not');
  assert.deepEqual(state.journal.map(entry => entry.localSequence), [5, 6]);
  const huge = { journal: [item(1, 20), item(2, 20)], events: {} };
  assert.equal(pruneSettledJournal(huge, {}).pruned, 1);
  assert.deepEqual(huge.journal.map(entry => entry.localSequence), [2], 'newest settled event always stays');
});

/* Yalnız yerel olay yazıldığı anda yerleşmiştir ama karşı cihaza ancak sonraki paylaşılan paketin kapsama
   aralığıyla duyurulur. Journal'dan düşerse kapsama yanlış sıradan başlar ve alıcının checkpoint'i takılır
   (kuyruk 0'a indirildiğinde sync-scope-moderator-authority testinde yakalandı). Koleksiyon çalışma alanları
   bu türdendir (bağımsız inceleme): düşmez, payload'ı atılır. */
test('duyurulmamış yerel olaylar journal\'da kalır ama payload\'ı atılır; sonraki paylaşılan yüklemeden sonra düşer', async t => {
  const { pruneSettledJournal } = require('../server/lib/local-db');
  const settled = (seq, localOnly = false) => ({ eventId: 'e' + seq, id: 'store:x', localSequence: seq, uploaded: true, acknowledged: true, patch: { v: seq }, ...(localOnly ? { localOnly: true } : {}) });
  const state = { journal: [settled(1), settled(2, true), settled(3, true)], events: {} };
  assert.deepEqual([pruneSettledJournal(state, { keepTail: 0 })].map(r => [r.pruned, r.stripped]), [[1, 2]]);
  assert.deepEqual(state.journal.map(entry => [entry.localSequence, entry.patch, entry.payloadPruned]), [[2, undefined, true], [3, undefined, true]], 'local-only events above the last shared upload stay without payload');
  assert.equal(state.syncLedger.transportThrough, 1);
  assert.equal(state.syncLedger.compactedThrough, 1, 'published sequence does not move over un-announced local events');
  assert.equal(pruneSettledJournal(state, { keepTail: 0 }).pruned, 0, 'already stripped entries cause no further write');
  state.journal.push(settled(4));
  assert.equal(pruneSettledJournal(state, { keepTail: 0 }).pruned, 3);
  assert.equal(state.syncLedger.transportThrough, 4);
  state.journal.push(settled(5, true));
  assert.deepEqual((({ pruned, stripped }) => [pruned, stripped])(pruneSettledJournal(state, { keepTail: 0 })), [0, 1], 'seq 5 is not announced yet');
  // Sınır yeniden açılışta korunur (ledger normalizasyonu alanı düşürmez).
  const { db } = await tempDb(t);
  await db.queuePatch({ id: 'cp-order:1', patch: { v: 1 } });
  const raw = await db.read();
  raw.syncLedger.transportThrough = 7;
  const file = db.getFile(); fs.writeFileSync(file, JSON.stringify(raw)); try { fs.rmSync(file + '.wal'); } catch (_) {}
  assert.equal((await createLocalDb(file).read()).syncLedger.transportThrough, 7);
});

// Saha şekli (8.0.34 logu): compactedThrough=100, journal'da 69 yerleşmiş yerel Koleksiyon olayı (~15 MiB).
test('saha şekli: büyük yerel Koleksiyon olaylarının payload\'ı atılır, en yenisi tam kalır, sıra defteri değişmez', () => {
  const { pruneSettledJournal } = require('../server/lib/local-db');
  const big = 'x'.repeat(2 * 1024 * 1024);
  const journal = Array.from({ length: 69 }, (_, i) => ({ eventId: 'c' + (101 + i), id: 'store:collection-workspaces/owner.json', localSequence: 101 + i, uploaded: true, acknowledged: true, localOnly: true, patch: { rows: big } }));
  const state = { journal, events: {}, syncLedger: { compactedThrough: 100, eventIds: {}, acknowledgedEventIds: {} } };
  const result = pruneSettledJournal(state, {});
  assert.equal(result.pruned, 0, 'nothing above the published boundary leaves the journal');
  assert.equal(result.stripped, 66, '2 MiB entries (+ envelope): newest 3 fit the 8 MiB tail');
  assert.equal(state.journal.length, 69);
  assert.ok(JSON.stringify(state.journal).length < 9 * 1024 * 1024, 'journal shrinks from ~138 MiB to the tail');
  assert.equal(state.syncLedger.compactedThrough, 100);
  assert.deepEqual(result.collections, { 'store:collection-workspaces': 66 });
});

test('düşen yerleşmiş olaylar koleksiyon adına göre sayılır; kayıt kimliği taşınmaz', () => {
  const { pruneSettledJournal } = require('../server/lib/local-db');
  const item = (seq, id) => ({ eventId: 'e' + seq, id, localSequence: seq, uploaded: true, acknowledged: true });
  const state = { journal: [item(1, 'store:collection-workspaces/owner-1.json'), item(2, 'store:collection-workspaces/owner-2.json'), item(3, 'cp-order:7300001')], events: {} };
  const result = pruneSettledJournal(state, { keepTail: 0 });
  assert.equal(result.pruned, 3);
  assert.deepEqual(result.collections, { 'store:collection-workspaces': 2, 'cp-order': 1 });
  assert.equal(state.journal.length, 0);
});

test('yerel DB tanı satırı journal\'ın yerleşmiş ve açık sayısını ayırır', () => {
  const { localDbSectionCounts } = require('../server/lib/local-db');
  const counts = localDbSectionCounts({ journal: [{ uploaded: true, acknowledged: true }, { uploaded: true }, {}, null] });
  assert.equal(counts.journal, 4);
  assert.equal(counts.journalSettled, 1);
  assert.equal(counts.journalOpen, 2);
});

/* 8.0.34 saha (8.0.33 logu): journalSettled=1085, journalOpen=0, ama açılış bakımı (güncelleme denemesi
   onayından sonra çalışır) bitmeden sunucu bellek taşmasıyla çöküyordu: 2 GB DB okunduktan sonra yerleşmiş
   payload'lar 3,5 GB heap tutuyordu. Yerleşmiş önek artık okuma anında BELLEKTE düşer (diske yazılmaz —
   deneme sırasında yazma yok); küçülmüş hal ilk bakımda tek anlık görüntüyle kalıcı olur. */
test('okuma anında yerleşmiş journal bellekte budanır, dosya bakıma kadar değişmez, bakım bir kez yazar', async t => {
  const { file, openIds } = await settledFixture(t, { total: 300, journalRetention: false });
  const before = stamp(file);
  const db = createLocalDb(file, { walMaxBytes: 64 * 1024 * 1024 });
  const state = await db.read();
  assert.equal(state.journal.length, 25 + openIds.length, 'settled prefix is dropped in memory at load');
  assert.equal(state.__retentionPending, 275);
  assert.deepEqual(state.__retentionCollections, { 'cp-order': 275 });
  assert.deepEqual(state.journal.slice(-openIds.length).map(item => item.eventId), openIds, 'open events stay');
  assert.equal(stamp(file), before, 'reading must not write the snapshot (update trial safety)');
  const hash = await db.businessHash();
  const result = await db.pruneJournal();
  assert.equal(result.skipped, false);
  assert.ok(stamp(file) !== before, 'maintenance persists the smaller state once');
  // Diskteki anlık görüntü artık budanmış journal'ı taşır (WAL olmadan da).
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).journal.length, 25 + openIds.length, 'persisted snapshot holds the pruned journal');
  assert.deepEqual(await db.pruneJournal(), { pruned: 0, skipped: true }, 'nothing left to persist');
  const reopened = createLocalDb(file);
  assert.equal((await reopened.read()).journal.length, 25 + openIds.length);
  assert.equal(await reopened.businessHash(), hash);
  // Kapatılmış saklama okuma anında da budamaz.
  const off = await settledFixture(t, { total: 200, journalRetention: false });
  const offDb = createLocalDb(off.file, { journalRetention: false });
  assert.equal((await offDb.read()).journal.length, 200 + off.openIds.length);
});
