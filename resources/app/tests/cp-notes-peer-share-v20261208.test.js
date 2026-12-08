'use strict';

/* SİPARİŞ NOTU EKİPÇE PAYLAŞILIR (2026-12-08)
 *
 * Saha: CP'deki 1. not sütunu (Notes / "Sipariş Notu") ekip arkadaşlarında görünmüyor, Backlog
 * raporunun 'buying note' sütununa da gelmiyordu. Kök neden: cp-order 'notes' alanı eşler arası
 * izin listesinde (PEER_CP_FIELDS) yoktu; sanitizeDelta onu giden ve gelen pakette siliyor, iş
 * checkpoint'i de taşımıyordu. Not yalnız yazan cihazın overrides.notesmap'inde kalıyordu.
 *
 * Karar: 'notes' paylaşılır ama sahibe bağlı DEĞİLDİR (istemci notu _canEditShared ile kilitlemez;
 * siparişi düzenleme kapsamı olan herkes yazar). Sahip kuralı OWNER_CP_FIELDS'te kalır.
 * Paylaşım öncesi yazılmış yerel notlar tek seferlik işaretlenir: eşin farklı notu ya da
 * checkpoint onarımı onları sessizce ezmez, alan çakışması açılır.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const policy = require(path.join(ROOT, 'server', 'lib', 'shared-sync-policy'));
const cpStore = require(path.join(ROOT, 'server', 'lib', 'cp-shared-store'));
const { createLocalDb } = require(path.join(ROOT, 'server', 'lib', 'local-db'));
const { createSimulation } = require('./helpers/sync-sim');

const ID = 'cp-order:3300123|MINECR|EQ';
const NOTE = { Notes: 'Kumaş gecikti, 12.12 yükleme', NotesHtml: '', EkNot: '', EkNotHtml: '', NotesAt: '2026-12-08T09:00:00.000Z', NotesBy: 'u1', NotesByName: 'Ayşe' };

test('notes eşler arası kanalda; sahip kuralına girmez; not sütunları ve teslim tipi yerel kalır', () => {
  assert.ok(policy.PEER_CP_FIELDS.has('notes'));
  assert.ok(policy.COLLABORATIVE_CP_FIELDS.has('notes'));
  assert.equal(policy.OWNER_CP_FIELDS.has('notes'), false);
  for (const field of ['dates', 'subManufacturer', 'suppFob', 'suppFobMeta', 'importance', 'status', 'shortage']) assert.ok(policy.OWNER_CP_FIELDS.has(field), field);
  assert.strictEqual(cpStore.FIELDS.notes, 'notesmap');
  for (const direction of ['outgoing', 'incoming']) {
    const delta = policy.sanitizeDelta({ id: ID, notesShared: true, patch: { notes: NOTE, noteColumns: { c1: 'x' }, delivery: 'Gemi' } }, direction);
    assert.deepStrictEqual(delta.patch, { notes: NOTE }, direction);
    // Notun silinmesi (alan tombstone'u) da taşınır.
    const cleared = policy.sanitizeDelta({ id: ID, notesShared: true, patch: { notes: null } }, direction);
    assert.ok(cleared && cleared.patch.notes === null, direction);
  }
  // Paylaşım işareti taşımayan giden yerel yazım (eski sürüm journal'ı, overrides tohumlaması) notu yayımlamaz;
  // gelen eş paketinde işaret aranmaz.
  assert.equal(policy.sanitizeDelta({ id: ID, patch: { notes: NOTE } }, 'outgoing'), null);
  assert.deepStrictEqual(policy.sanitizeDelta({ id: ID, patch: { notes: NOTE, suppFob: 3 } }, 'outgoing').patch, { suppFob: 3 });
  assert.deepStrictEqual(policy.sanitizeDelta({ id: ID, patch: { notes: NOTE } }, 'incoming').patch, { notes: NOTE });
  assert.equal(policy.conflictInPeerScope({ id: ID, type: 'field', field: 'notes' }), true);
  const business = policy.businessRecordsFromState({ records: { [ID]: { notes: NOTE, delivery: 'Gemi', _revision: 2 } } });
  assert.deepStrictEqual(business[ID].notes, NOTE, 'iş checkpoint\'i notu taşır');
  assert.equal(business[ID].delivery, undefined);
});

test('sahip olmayanın paketi: sahibe bağlı alanlar düşer, not kalır', () => {
  const stripped = policy.withoutOwnerCpFields({ id: ID, deviceId: 'd', patch: { notes: NOTE, dates: { ex: '2026-12-01' }, suppFob: 3 }, subfields: { dates: ['ex'] } });
  assert.deepStrictEqual(stripped.patch, { notes: NOTE });
  assert.equal(stripped.subfields, undefined);
  assert.equal(policy.withoutOwnerCpFields({ id: ID, patch: { dates: { ex: '2026-12-01' } } }), null);
  assert.equal(policy.withoutOwnerCpFields({ id: 'store:email-groups.json', patch: { notes: NOTE } }), null);
  const server = fs.readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const start = server.indexOf('function sharedHubDeltaFilter');
  const body = server.slice(start, server.indexOf('\n}\n', start));
  assert.match(body, /withoutOwnerCpFields\(delta\)/, 'Shared Hub sahip filtresi notu düşürmez');
  const reject = server.slice(server.indexOf('function rejectSharedOwnerWrites'));
  assert.match(reject.slice(0, reject.indexOf('\n}\n')), /sharedSyncPolicy\.OWNER_CP_FIELDS/);
  // İstemci notu sahip olmayana da düzenlenebilir bırakır (paylaşılan alan kilidi notları kapsamaz).
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
  assert.match(app, /\(item\.fields\|\|\[\]\)\.every\(field=>\['Notes','Ek Not'\]\.includes\(field\.key\)\)/);
});

test('paylaşım öncesi notlar tek seferlik işaretlenir; boş not işaretlenmez; işaret yalnız bir kez', () => {
  const state = { deviceId: 'dev-a', records: {
    [ID]: { notes: NOTE, _fieldWriters: { notes: { d: 'dev-a', s: 4 } } },
    'cp-order:2': { notes: { Notes: '', EkNot: '' } },
    'cp-order:3': { dates: { ex: '2026-12-01' } },
    'store:settings.json': { notes: NOTE },
  } };
  assert.equal(policy.markPreShareNotes(state), 1);
  assert.deepStrictEqual(state.records[ID]._fieldWriters.notes, { d: `dev-a${policy.PRE_SHARE_NOTES_WRITER_SUFFIX}`, s: 4 });
  assert.equal(state.records['cp-order:2']._fieldWriters, undefined);
  assert.equal(state.records['store:settings.json']._fieldWriters, undefined);
  assert.equal(policy.markPreShareNotes(state), 0, 'idempotent');
  // Yazarı yerel sanarak yazılmış eski not kendiliğinden yayımlanmaz (Moderatör iş checkpoint'i / özet).
  assert.equal(policy.businessRecordsFromState({ records: { [ID]: { ...state.records[ID], suppFob: 3 } } })[ID].notes, undefined);
  // Yalnız eski notu olan satır değersiz kalır: checkpoint onarımı onu "eksik" sayıp senkronu durdurmaz.
  const metaOnly = policy.businessRecordsFromState({ records: { [ID]: state.records[ID] } })[ID];
  assert.ok(metaOnly && !Object.keys(metaOnly).some(key => policy.PEER_CP_FIELDS.has(key)));
  assert.equal(policy.scopeCheckpointRecords('business', { [ID]: metaOnly })[ID], undefined, 'alıcı değersiz kaydı almaz');
  assert.equal(state.migrations.notesPeerShare.marked, 1);

  const hold = policy.preShareNotesHold(state.records[ID], { notes: { ...NOTE, Notes: 'uzak not' }, _revision: 9 });
  assert.ok(hold && hold.current.Notes === NOTE.Notes && hold.incoming.Notes === 'uzak not');
  assert.equal(policy.preShareNotesHold(state.records[ID], { notes: { ...NOTE } }), null, 'aynı not çakışma değildir');
  assert.equal(policy.preShareNotesHold({ notes: NOTE, _fieldWriters: { notes: { d: 'dev-a', s: 5 } } }, { notes: { Notes: 'x' } }), null, 'paylaşılmış not normal kurala tabidir');
  const server = fs.readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  assert.match(server, /sharedSyncPolicy\.preShareNotesHold\(next\.records\[id\], remoteRecords\[id\]\)/, 'checkpoint onarımı işaretli yerel notu korur');
});

async function legacyDb(t, mutate) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'buyerlog-notes-share-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'BuyerLogLocal.db');
  const first = createLocalDb(file);
  await first.queuePatch({ id: ID, patch: { notes: NOTE }, userId: 'u1' });
  await first.compact();
  // Paylaşım öncesi sürümün diski: geçiş işareti yok.
  const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
  delete raw.migrations.notesPeerShare;
  if (mutate) mutate(raw);
  await fsp.writeFile(file, JSON.stringify(raw));
  return { file, deviceId: raw.deviceId };
}

test('eski yerel not: eşin farklı notu (yerel sırayı görmüş olsa da) sessizce ezmez, çakışma açar', async t => {
  const { file, deviceId } = await legacyDb(t);
  const db = createLocalDb(file);
  const before = await db.read();
  assert.ok(policy.isPreShareNotesWriter(before.records[ID]._fieldWriters.notes));
  const result = await db.applyDelta({ id: ID, patch: { notes: { ...NOTE, Notes: 'B notu', NotesBy: 'u2' } }, deviceId: 'peer-b', localSequence: 1, sourceLastSeq: 1,
    seen: { [deviceId]: 999 }, revision: 50, baseRevision: 0, eventId: 'peer-b-1', userId: 'u2', at: '2026-12-08T10:00:00.000Z' });
  assert.equal(result.conflicts.length, 1);
  const after = await db.read();
  assert.equal(after.records[ID].notes.Notes, NOTE.Notes, 'yerel not korunur');
  const conflicts = await db.listConflicts();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].field, 'notes');
});

test('eski yerel not: yerel cihaz notu yeniden yazınca iz gerçek yazara döner ve not paylaşılır', async t => {
  const { file, deviceId } = await legacyDb(t);
  const db = createLocalDb(file);
  await db.queuePatch({ id: ID, patch: { notes: { ...NOTE, Notes: 'güncel' } }, userId: 'u1' });
  const state = await db.read();
  assert.equal(state.records[ID]._fieldWriters.notes.d, deviceId);
  const item = state.journal.at(-1);
  assert.equal(item.notesShared, true);
  assert.deepStrictEqual(policy.sanitizeDelta(item, 'outgoing').patch.notes.Notes, 'güncel');
});

test('eski sürümün WAL işlemi (paylaşım işaretsiz) oynatılınca not yerel kalır ve işaretlenir; her açılışta aynı', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'buyerlog-notes-wal-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'BuyerLogLocal.db');
  const db = createLocalDb(file);
  await db.queuePatch({ id: 'cp-order:9', patch: { suppFob: 1 } });
  await db.compact();
  // Paylaşım öncesi sürümün WAL kaydı: notesShared alanı yok; anlık görüntüde geçiş işareti yok.
  const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
  delete raw.migrations.notesPeerShare;
  await fsp.writeFile(file, JSON.stringify(raw));
  const old = createLocalDb(file);
  await old.queuePatch({ id: ID, patch: { notes: NOTE }, preShareNotes: true });
  for (let round = 0; round < 2; round++) {
    const state = await createLocalDb(file).read();
    assert.ok(policy.isPreShareNotesWriter(state.records[ID]._fieldWriters.notes), `açılış ${round}`);
    const item = state.journal.find(entry => entry.id === ID);
    assert.equal(item.notesShared, undefined);
    assert.equal(policy.sanitizeDelta(item, 'outgoing'), null, 'eski not yayımlanmaz');
  }
});

test('overrides tohumlaması paylaşım öncesi not olarak yazılır', () => {
  const store = fs.readFileSync(path.join(ROOT, 'server', 'lib', 'cp-shared-store.js'), 'utf8');
  assert.match(store, /seedMissing\(COLLECTION, entries, \{ userId: actorIdOf\(actor\), preShareNotes: true \}\)/);
  const delta = fs.readFileSync(path.join(ROOT, 'server', 'lib', 'delta-store.js'), 'utf8');
  assert.match(delta, /mirror\(collection, missing, preShareNotes \? \{ preShareNotes: true \} : \{\}\)/);
});

test('iki cihaz: A\'nın notu, B\'nin düzeltmesi ve silme her iki cihaza ulaşır', { timeout: 60000 }, async () => {
  const sim = await createSimulation({ seed: 81209, devices: 2 });
  try {
    await sim.syncRound(); await sim.replicator.flush();
    const [a, b] = sim.devices;
    await a.db.queuePatch({ id: ID, patch: { notes: NOTE }, userId: 'user-0' });
    await sim.settle();
    assert.deepStrictEqual((await b.db.read()).records[ID].notes, NOTE);
    const edited = { ...NOTE, Notes: 'B düzeltti', NotesBy: 'u2', NotesByName: 'Mehmet' };
    await b.db.queuePatch({ id: ID, patch: { notes: edited }, userId: 'user-1' });
    await sim.settle();
    assert.deepStrictEqual((await a.db.read()).records[ID].notes, edited);
    await a.db.queuePatch({ id: ID, patch: { notes: null }, userId: 'user-0' });
    await sim.settle();
    for (const device of [a, b]) {
      const state = await device.db.read();
      assert.strictEqual(state.records[ID].notes, null);
      assert.equal(state.conflicts.filter(item => !item.resolved).length, 0);
    }
  } finally { await sim.close(); }
});

/* TOPLU YAYIM (2026-12-08, ürün sahibi kararı): eski notlar, oturumdaki kullanıcının düzenleyebildiği
   siparişlerde bir kez yayımlanır. Eşte farklı eski not varsa sessiz ezme yok, alan çakışması açılır. */
test('toplu yayım: yalnız izin verilen satır yayımlanır, değer aynen kalır, iz gerçek yazara döner', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'buyerlog-notes-publish-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const db = createLocalDb(path.join(root, 'BuyerLogLocal.db'));
  const other = 'cp-order:4400001|M|C';
  await db.queuePatches([
    { id: ID, patch: { notes: NOTE }, preShareNotes: true },
    { id: other, patch: { notes: { ...NOTE, Notes: 'başka sipariş' } }, preShareNotes: true },
    { id: 'cp-order:4400002', patch: { notes: { Notes: '', EkNot: '' } }, preShareNotes: true },
  ]);
  const pendingBefore = await db.pendingCount();
  const result = await db.publishPreShareNotes({ userId: 'u1', allow: id => id === ID });
  assert.deepStrictEqual(result, { candidates: 1, published: 1, skipped: 0, denied: 1 }, 'boş not aday değildir; yetkisiz satır sayılır');
  const state = await db.read();
  assert.deepStrictEqual(state.records[ID].notes, NOTE);
  assert.equal(state.records[ID]._fieldWriters.notes.d, state.deviceId);
  assert.ok(policy.isPreShareNotesWriter(state.records[other]._fieldWriters.notes), 'yetkisiz satır yerel kalır');
  const item = state.journal.at(-1);
  assert.equal(item.notesShared, true);
  assert.deepStrictEqual(policy.sanitizeDelta(item, 'outgoing').patch, { notes: NOTE });
  assert.equal(await db.pendingCount(), pendingBefore + 1, 'tek yayım yazımı kuyruğa girer');
  assert.deepStrictEqual(await db.publishPreShareNotes({ userId: 'u1', allow: id => id === ID }), { candidates: 0, published: 0, skipped: 0, denied: 1 }, 'tekrar çalışmaz');
});

test('toplu yayım sunucuda: kullanıcının düzenleme yetkisi, tohumlama sonrası, yarışta eski değer yazılmaz', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const start = server.indexOf('function schedulePreShareNotesPublish');
  const body = server.slice(start, server.indexOf('\n}\n', start));
  assert.match(body, /canUserEditOrderCode\(profile, code, \{ manageAll \}\)/);
  assert.match(body, /!cpSeedSettled/);
  assert.match(server, /cpSeedSettled = true; preShareNotesPublished\.clear\(\);/);
  // Yetki görüntüsü ilk istekte boşsa kullanıcı "bitti" sayılmaz; reddedilen satır seyrek yeniden taranır.
  assert.match(body, /result\.denied \? Date\.now\(\) \+ PRE_SHARE_NOTES_RETRY_MS : Infinity/);
  const localDb = fs.readFileSync(path.join(ROOT, 'server', 'lib', 'local-db.js'), 'utf8');
  const fn = localDb.slice(localDb.indexOf('async function publishPreShareNotes'));
  assert.match(fn.slice(0, fn.indexOf('\n  }\n')), /queuePatches\(items, \{ assertCurrent \}\)/);
});

test('iki cihaz: A\'nın eski notu yayımlanınca B\'ye ulaşır; B\'nin farklı eski notu ezilmez, çakışma açılır', { timeout: 60000 }, async () => {
  const sim = await createSimulation({ seed: 81210, devices: 2 });
  try {
    await sim.syncRound(); await sim.replicator.flush();
    const [a, b] = sim.devices;
    const only = 'cp-order:5500001|M|C';
    await a.db.queuePatches([{ id: ID, patch: { notes: NOTE }, preShareNotes: true }, { id: only, patch: { notes: { ...NOTE, Notes: 'yalnız A' } }, preShareNotes: true }]);
    await b.db.queuePatch({ id: ID, patch: { notes: { ...NOTE, Notes: 'B eski notu', NotesBy: 'u2' } }, preShareNotes: true });
    await sim.settle();
    assert.equal((await b.db.read()).records[only], undefined, 'yayımdan önce eski not gitmez');
    await a.db.publishPreShareNotes({ userId: 'user-0' });
    await sim.settle();
    const stateB = await b.db.read();
    assert.equal(stateB.records[only].notes.Notes, 'yalnız A');
    assert.equal(stateB.records[ID].notes.Notes, 'B eski notu', 'B\'nin notu korunur');
    const open = stateB.conflicts.filter(item => !item.resolved);
    assert.equal(open.length, 1); assert.equal(open[0].field, 'notes'); assert.equal(open[0].incoming.Notes, NOTE.Notes);
  } finally { await sim.close(); }
});
