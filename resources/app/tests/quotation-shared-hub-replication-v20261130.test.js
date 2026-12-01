'use strict';

/* FİYAT TALEBİ SHARED HUB PAYLAŞIMI (v2026-11-30).
   Kök neden (RED): quotations.json kurulum başına yereldir ve eşler arası kanal
   fiyat taleplerini taşımaz; yetkiler doğru olsa da başka kullanıcının
   talepleri ve teklif fiyatları hiçbir cihaza ulaşmıyordu.
   Her test iki ya da üç gerçek "cihaz" süreci (ayrı veri kökü, ortak hub
   klasörü) çalıştırır; quotations-store ve quotation-replication gerçektir. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { replicaFile, readEnvelope, teamFile, readTeamEnvelope } = require('../server/lib/quotation-replication');

const USERS = {
  owner: { id: 'owner', role: 'buyer' }, friend: { id: 'friend', role: 'buyer' }, viewer: { id: 'viewer', role: 'buyer' },
  outsider: { id: 'outsider', role: 'buyer' }, editor: { id: 'editor', role: 'buyer' }, moderator: { id: 'moderator', role: 'moderator' },
  mod2: { id: 'mod2', role: 'moderator' }, member: { id: 'member', role: 'buyer' },
};
// friend: owner'ın Koleksiyonunda edit; viewer: view; outsider: izinsiz; editor: yalnız kayda özel düzenleyici.
const GRANTS = { friend: { owner: 'edit' }, viewer: { owner: 'view' } };

async function devices(t, specs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-quotation-hub-'));
  const hub = path.join(root, 'hub');
  fs.mkdirSync(hub, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = {};
  for (const [name, live] of Object.entries(specs)) {
    const data = path.join(root, name);
    fs.mkdirSync(data, { recursive: true });
    const child = fork(path.join(__dirname, 'helpers', 'quotation-replica-device.js'), [], {
      env: { ...process.env, BUYER_LOG_SERVER_DATA_ROOT: data, QR_HUB: hub, QR_USERS: JSON.stringify(USERS), QR_GRANTS: JSON.stringify(GRANTS), QR_LIVE: JSON.stringify(live) },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    await new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    let seq = 0;
    const pending = new Map();
    child.on('message', message => { const entry = pending.get(message.id); if (!entry) return; pending.delete(message.id); message.ok ? entry.resolve(message.value) : entry.reject(Object.assign(new Error(message.error.message), { code: message.error.code })); });
    out[name] = new Proxy({}, { get: (_target, cmd) => args => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); child.send({ id, cmd, args }); }) });
  }
  return { hub, ...out };
}
const line = (modelKey, extra = {}) => ({ modelKey, manufacturer: 'Demo Üretici A', ...extra }); // i18n-ignore
const ids = list => list.map(request => request.id).sort();
const sync = async (...list) => { for (const device of list) { await device.publish(); await device.poll({ force: true }); } };

test('sahibin talebi ve fiyatı Koleksiyon izinli arkadaşın cihazına ulaşır; arkadaşın fiyatı sahibe döner', async t => {
  const { hub, ownerPc, friendPc, outsiderPc } = await devices(t, { ownerPc: ['owner'], friendPc: ['friend'], outsiderPc: ['outsider'] });
  const request = await ownerPc.create({ user: 'owner', payload: { source: 'collection', manufacturers: [{ name: 'Demo Üretici A' }], items: [line('kol:1', { price: '4,10' })] } }); // i18n-ignore
  // RED kanıtı: yayım/yoklama olmadan arkadaşın cihazında kayıt yoktur.
  assert.deepEqual(ids(await friendPc.visible({ user: 'friend' })), []);
  await sync(ownerPc, friendPc, outsiderPc);
  const seen = (await friendPc.visible({ user: 'friend' })).find(item => item.id === request.id);
  assert.ok(seen, 'arkadaş sahibin talebini görür');
  assert.equal(seen.items[0].price, '4,10', 'teklif fiyatı da gelir');
  assert.deepEqual(ids((await outsiderPc.all()).requests), [], 'izinsiz kullanıcının cihazına kayıt hiç inmez');

  const lineId = seen.items[0].id;
  await friendPc.patchLine({ user: 'friend', id: request.id, lineId, patch: { price: '3,95' } });
  await sync(friendPc, ownerPc);
  const back = (await ownerPc.visible({ user: 'owner' })).find(item => item.id === request.id);
  assert.equal(back.items[0].price, '3,95', 'Koleksiyon edit izinli arkadaşın fiyatı sahibe ulaşır');
  assert.ok(back.items[0].history.some(event => event.by === 'friend'), 'defterde yazan kişi korunur');
  const envelope = await readEnvelope(replicaFile(hub, 'owner'), 'owner');
  assert.deepEqual(envelope.requests.map(item => item.ownerId), ['owner'], 'sahip dosyası yalnız o sahibin taleplerini taşır');
});

test('eşzamanlı düzenlemeler kaybolmaz; eski kopya gizliliği ve durumu geri almaz', async t => {
  const { ownerPc, friendPc, viewerPc } = await devices(t, { ownerPc: ['owner'], friendPc: ['friend'], viewerPc: ['viewer'] });
  const request = await ownerPc.create({ user: 'owner', payload: { source: 'collection', manufacturers: [{ name: 'Demo Üretici A' }, { name: 'Demo Üretici B' }], items: [line('kol:1'), line('kol:2', { manufacturer: 'Demo Üretici B' })] } }); // i18n-ignore
  await sync(ownerPc, friendPc, viewerPc);
  const [l1, l2] = request.items.map(item => item.id);
  // Aynı anda: sahip kaydı kapatır ve l1'e fiyat girer; arkadaş (eski kopyayla) l2'ye fiyat girer.
  await ownerPc.setStatus({ user: 'owner', id: request.id, status: 'closed' });
  await ownerPc.patchLine({ user: 'owner', id: request.id, lineId: l1, patch: { price: '5,00' } });
  await new Promise(resolve => setTimeout(resolve, 5));
  await friendPc.patchLine({ user: 'friend', id: request.id, lineId: l2, patch: { price: '6,00' } });
  await sync(ownerPc, friendPc, ownerPc, viewerPc);
  for (const [pc, user] of [[ownerPc, 'owner'], [friendPc, 'friend'], [viewerPc, 'viewer']]) {
    const copy = (await pc.visible({ user })).find(item => item.id === request.id);
    assert.deepEqual(copy.items.map(item => item.price).sort(), ['5,00', '6,00'], `${user}: iki fiyat da korunur`);
    assert.equal(copy.status, 'closed', `${user}: arkadaşın daha yeni satır düzenlemesi kapanışı geri almaz`);
  }
  // Gizlilik: sahip gizler, arkadaş eski kopyayla sonra fiyat girer → gizlilik korunur.
  await ownerPc.setPrivate({ user: 'owner', id: request.id, value: true });
  await new Promise(resolve => setTimeout(resolve, 5));
  await friendPc.patchLine({ user: 'friend', id: request.id, lineId: l1, patch: { price: '5,10' } });
  await sync(friendPc, ownerPc, friendPc, viewerPc);
  const ownerCopy = (await ownerPc.visible({ user: 'owner' })).find(item => item.id === request.id);
  assert.equal(ownerCopy.private, true, 'eski kopya gizliliği kaldırmaz');
  assert.equal(ownerCopy.items.find(item => item.id === l1).price, '5,10', 'gizlenmeden önceki kopyadaki eşzamanlı fiyat yine birleşir');
  assert.equal((await friendPc.visible({ user: 'friend' })).some(item => item.id === request.id), false, 'gizli kayıt Koleksiyon izinliye görünmez');
  assert.equal((await viewerPc.visible({ user: 'viewer' })).some(item => item.id === request.id), false);
});

test('gizli kayıt yeni cihazlara inmez; kayda özel düzenleyici alır; Moderatör rolü tek başına kayıt çekmez', async t => {
  const { ownerPc, viewerPc, editorPc, modPc } = await devices(t, { ownerPc: ['owner'], viewerPc: ['viewer'], editorPc: ['editor'], modPc: ['moderator'] });
  const request = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:9')] } });
  await ownerPc.setEditors({ user: 'owner', id: request.id, editorIds: ['editor'] });
  await ownerPc.setPrivate({ user: 'owner', id: request.id, value: true });
  await sync(ownerPc, viewerPc, editorPc, modPc);
  assert.deepEqual(ids((await viewerPc.all()).requests), [], 'view izinli kullanıcının cihazına gizli kayıt inmez');
  assert.deepEqual(ids(await editorPc.visible({ user: 'editor' })), [request.id]);
  assert.deepEqual(ids((await modPc.all()).requests), [], 'Moderatör rolü başkalarının taleplerini cihaza toplu çekmez');
  await ownerPc.setPrivate({ user: 'owner', id: request.id, value: false });
  await sync(ownerPc, viewerPc);
  assert.deepEqual(ids(await viewerPc.visible({ user: 'viewer' })), [request.id], 'gizlilik kalkınca görünür olur');
});

test('yeni izin verilince dosya değişmese de kayıtlar gelir; birleştirilen (arşiv) kayıt geri dönmez', async t => {
  const { ownerPc, outsiderPc } = await devices(t, { ownerPc: ['owner'], outsiderPc: ['outsider'] });
  const a = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:1')] } });
  const b = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:2')] } });
  await sync(ownerPc, outsiderPc);
  assert.deepEqual(ids((await outsiderPc.all()).requests), []);
  await outsiderPc.setGrant({ grantee: 'outsider', owner: 'owner', value: 'view' });
  await outsiderPc.poll({});
  assert.deepEqual(ids(await outsiderPc.visible({ user: 'outsider' })), [a.id, b.id].sort(), 'erişim imzası değişince uzak kopya yeniden okunur');
  await ownerPc.merge({ user: 'owner', sourceId: a.id, targetId: b.id });
  await sync(ownerPc, outsiderPc);
  assert.deepEqual(ids(await outsiderPc.visible({ user: 'outsider' })), [b.id], 'birleştirilen kaynak her cihazda arşivlenir');
  await outsiderPc.publish();
  await ownerPc.poll({ force: true });
  assert.deepEqual(ids(await ownerPc.visible({ user: 'owner' })), [b.id], 'eski kopya arşivi geri almaz');
});

test('bozuk ortak dosyanın üzerine yazılmaz; yerel kayıt korunur ve yayım beklemede kalır', async t => {
  const { hub, ownerPc } = await devices(t, { ownerPc: ['owner'] });
  const request = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:1')] } });
  const file = replicaFile(hub, 'owner');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"version":1,"ownerId":"owner","requests":[],"deletedRequests":{},"sha256":"bozuk"}'); // i18n-ignore
  const results = await ownerPc.publish();
  assert.equal(results[0].error, 'QUOTATION_REPLICA_CHECKSUM');
  assert.match(fs.readFileSync(file, 'utf8'), /"sha256":"bozuk"/, 'dosya değiştirilmedi'); // i18n-ignore
  assert.deepEqual(await ownerPc.pending(), ['owner'], 'yayım beklemede kalır');
  assert.deepEqual(ids((await ownerPc.all()).requests), [request.id]);
  fs.unlinkSync(file);
  await ownerPc.publish();
  assert.deepEqual(await ownerPc.pending(), [], 'dosya düzelince yayımlanır');
});

test('yayım sürerken kaydedilen düzenleme eşitlendi sayılmaz, sonraki yayımla hub’a gider', async t => {
  const { hub, ownerPc } = await devices(t, { ownerPc: ['owner'] });
  const request = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:1')] } });
  await ownerPc.publish();
  await ownerPc.update({ user: 'owner', id: request.id, patch: { note: 'n1' } });
  await ownerPc.armEditDuringPublish({ user: 'owner', id: request.id, patch: { note: 'n2-yayim-sirasinda' } }); // i18n-ignore
  await ownerPc.publish();
  assert.deepEqual(await ownerPc.pending(), ['owner'], 'yayım sırasındaki düzenleme bekleyen kalır');
  await ownerPc.publish();
  const envelope = await readEnvelope(replicaFile(hub, 'owner'), 'owner');
  assert.equal(envelope.requests[0].note, 'n2-yayim-sirasinda'); // i18n-ignore
  assert.deepEqual(await ownerPc.pending(), []);
});

test('kaybolan ya da başka cihazın kısmi görünümüyle yeniden yazılan sahip dosyası yeniden tamamlanır', async t => {
  const { hub, ownerPc } = await devices(t, { ownerPc: ['owner'] });
  const a = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:1')] } });
  const b = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:2')] } });
  await ownerPc.publish();
  const file = replicaFile(hub, 'owner');
  // Başka cihaz yalnız a'yı görerek dosyayı yeniden oluşturmuş (b eksik).
  const envelope = await readEnvelope(file, 'owner');
  const partial = { version: 1, ownerId: 'owner', requests: envelope.requests.filter(item => item.id === a.id), deletedRequests: {} };
  partial.sha256 = require('../server/lib/quotation-replication').envelopeChecksum(partial);
  fs.writeFileSync(file, JSON.stringify(partial));
  await ownerPc.poll({ force: true });
  assert.deepEqual(await ownerPc.pending(), ['owner'], 'kısmi uzak kopya eşitlenmiş sayılmaz');
  await ownerPc.publish();
  assert.deepEqual(ids((await readEnvelope(file, 'owner')).requests), [a.id, b.id].sort());
  fs.unlinkSync(file);
  await ownerPc.poll({ force: true });
  await ownerPc.publish();
  assert.deepEqual(ids((await readEnvelope(file, 'owner')).requests), [a.id, b.id].sort(), 'silinen dosya yeniden yazılır');
});

test('başka sahibin dosyasındaki mezar taşı henüz gelmemiş talebi engellemez', async t => {
  const { hub, ownerPc, friendPc } = await devices(t, { ownerPc: ['owner'], friendPc: ['friend'] });
  const request = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:1')] } });
  const forged = { version: 1, ownerId: 'viewer', requests: [], deletedRequests: { [request.id]: '2999-01-01T00:00:00.000Z' } };
  forged.sha256 = require('../server/lib/quotation-replication').envelopeChecksum(forged);
  fs.mkdirSync(path.dirname(replicaFile(hub, 'viewer')), { recursive: true });
  fs.writeFileSync(replicaFile(hub, 'viewer'), JSON.stringify(forged));
  await friendPc.poll({ force: true });
  await ownerPc.publish();
  await friendPc.poll({ force: true });
  assert.deepEqual(ids(await friendPc.visible({ user: 'friend' })), [request.id]);
});

test('arşiv alanları birleşme sırasından bağımsızdır (birleşmeli, değişmeli, eşgüçlü)', () => {
  const { mergeRequestCopies } = require('../server/lib/quotation-ledger');
  const base = { id: 'q', ownerId: 'owner', items: [], rounds: [], round: 1 };
  const copies = [
    { ...base, updatedAt: '2026-11-30T10:00:03Z', archived: true, archiveReason: 'merged', mergedIntoId: 'q1', mergedAt: '2026-11-30T10:00:01Z' },
    { ...base, updatedAt: '2026-11-30T10:00:01Z', archived: true, archiveReason: 'merged', mergedIntoId: 'q2', mergedAt: '2026-11-30T10:00:02Z' },
    { ...base, updatedAt: '2026-11-30T10:00:05Z', archived: false, note: 'x', metaUpdatedAt: '2026-11-30T10:00:05Z' },
  ];
  const view = value => JSON.stringify(['archived', 'mergedIntoId', 'mergedAt'].map(key => value[key]));
  const [a, b, c] = copies;
  const expected = view(mergeRequestCopies(mergeRequestCopies(a, b), c));
  for (const [x, y, z] of [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]) {
    assert.equal(view(mergeRequestCopies(mergeRequestCopies(x, y), z)), expected);
    assert.equal(view(mergeRequestCopies(x, mergeRequestCopies(y, z))), expected);
  }
  assert.equal(JSON.parse(expected)[1], 'q2', 'en son birleştirme hedefi kazanır');
  const ab = mergeRequestCopies(a, b);
  assert.equal(view(mergeRequestCopies(ab, ab)), view(ab));
});

/* FİYAT MASASI EKİBİ ORTAK KLASÖRDE (v2026-12-01). Kök neden (RED):
   quotation-team.json yalnız Moderatörün cihazındaydı; ekip üyelerinin cihazında
   ekip boş görünüyor, ekip yetkisiyle görüntüleme/düzenleme çalışmıyordu. */
test('Moderatörün ekibi ortak klasörle her cihaza ulaşır; ekip üyesi sahibin kaydını görür ve düzenler', async t => {
  const { hub, modPc, ownerPc, memberPc } = await devices(t, { modPc: ['moderator'], ownerPc: ['owner'], memberPc: ['member'] });
  const request = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:1')] } });
  await ownerPc.publish();
  await modPc.setTeam({ user: 'moderator', members: { owner: 'edit', member: 'edit' } });
  // RED kanıtı: yayım/yoklama olmadan ekip üyesinin cihazında ekip boştur.
  assert.deepEqual((await memberPc.team()).members, {});
  await modPc.publish();
  assert.deepEqual((await readTeamEnvelope(teamFile(hub))).stamps.member.level, 'edit');
  await memberPc.poll({});
  assert.deepEqual((await memberPc.team()).members, { member: 'edit', owner: 'edit' }, 'ekip üye cihazına ulaşır');
  const seen = (await memberPc.visible({ user: 'member' })).find(item => item.id === request.id);
  assert.ok(seen, 'ekip yetkisiyle sahibin kaydı üyenin cihazına iner (aynı yoklamada)');
  await memberPc.patchLine({ user: 'member', id: request.id, lineId: seen.items[0].id, patch: { price: '7,70' } });
  await sync(memberPc, ownerPc);
  assert.equal((await ownerPc.visible({ user: 'owner' })).find(item => item.id === request.id).items[0].price, '7,70', 'ekip üyesinin fiyatı sahibe döner');
  // Çıkarma: üye çıkarılınca cihazında ekip yetkisi kalkar (kayıt API'de görünmez).
  await modPc.setTeam({ user: 'moderator', members: { owner: 'edit' } });
  await modPc.publish();
  await memberPc.poll({});
  assert.deepEqual((await memberPc.team()).members, { owner: 'edit' });
  assert.equal((await memberPc.visible({ user: 'member' })).some(item => item.id === request.id), false, 'çıkarılan üye artık görmez');
});

test('iki Moderatörün eşzamanlı ekip değişiklikleri kaybolmaz; çıkarılan üye eski kopyadan geri gelmez', async t => {
  const { hub, modPc, mod2Pc } = await devices(t, { modPc: ['moderator'], mod2Pc: ['mod2'] });
  await modPc.setTeam({ user: 'moderator', members: { owner: 'edit', viewer: 'view' } });
  await sync(modPc, mod2Pc);
  assert.deepEqual((await mod2Pc.team()).members, { owner: 'edit', viewer: 'view' });
  // Çevrimdışı/eşzamanlı: biri viewer'ı çıkarır, diğeri member ekler ve owner'ı view yapar.
  await modPc.setTeam({ user: 'moderator', members: { owner: 'edit' } });
  await new Promise(resolve => setTimeout(resolve, 5));
  await mod2Pc.setTeam({ user: 'mod2', members: { owner: 'view', viewer: 'view', member: 'edit' } });
  await sync(modPc, mod2Pc, modPc);
  const expected = { member: 'edit', owner: 'view' };
  assert.deepEqual((await modPc.team()).members, expected, 'iki değişiklik de korunur; aynı kişide son değişiklik geçerli');
  assert.deepEqual((await mod2Pc.team()).members, expected);
  assert.deepEqual((await readTeamEnvelope(teamFile(hub))).stamps.viewer.level, '', 'çıkarma damgası korunur');
  // Eski (damgasız) ekip dosyası olan üçüncü cihaz çıkarılan üyeyi geri getiremez.
  await modPc.writeLegacyTeam({ members: { viewer: 'edit', owner: 'edit' } });
  await sync(modPc, mod2Pc);
  assert.deepEqual((await mod2Pc.team()).members, expected, 'damgasız eski kopya yeni değişiklikleri ezmez');
  assert.deepEqual((await modPc.team()).members, expected);
});

test('ilk açılışta yalnız yerel ekip dosyası ortak klasöre taşınır; açık ekip penceresinin eski kaydı reddedilir', async t => {
  const { hub, modPc, mod2Pc, memberPc } = await devices(t, { modPc: ['moderator'], mod2Pc: ['mod2'], memberPc: ['member'] });
  await modPc.writeLegacyTeam({ members: { owner: 'edit', member: 'view' } });
  assert.equal(await modPc.teamPending(), true);
  await modPc.publish();
  assert.equal(await modPc.teamPending(), false);
  assert.ok(fs.existsSync(teamFile(hub)));
  await memberPc.poll({});
  assert.deepEqual((await memberPc.team()).members, { member: 'view', owner: 'edit' }, 'mevcut ekip kaybolmadan herkese ulaşır');
  const staleRevision = (await modPc.team())._revision;
  await mod2Pc.poll({});
  await mod2Pc.setTeam({ user: 'mod2', members: { owner: 'edit', member: 'view', viewer: 'view' } });
  await mod2Pc.publish();
  await modPc.poll({});
  await assert.rejects(modPc.setTeam({ user: 'moderator', members: { owner: 'edit' }, revision: staleRevision }), error => error.code === 'QUOTATION_TEAM_CONFLICT', 'uzak değişiklikten sonra eski pencere kaydı 409');
  assert.deepEqual((await modPc.team()).members, { member: 'view', owner: 'edit', viewer: 'view' });
});

test('bozuk ekip paylaşım dosyasının üzerine yazılmaz; yerel ekip korunur', async t => {
  const { hub, modPc } = await devices(t, { modPc: ['moderator'] });
  const file = teamFile(hub);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"version":1,"kind":"quotation-team","stamps":{},"sha256":"bozuk"}'); // i18n-ignore
  await modPc.setTeam({ user: 'moderator', members: { owner: 'edit' } });
  const results = await modPc.publish();
  assert.equal(results.find(item => item.team).error, 'QUOTATION_TEAM_REPLICA_CHECKSUM');
  assert.match(fs.readFileSync(file, 'utf8'), /"sha256":"bozuk"/); // i18n-ignore
  assert.deepEqual((await modPc.team()).members, { owner: 'edit' });
  assert.equal(await modPc.teamPending(), true, 'yayım beklemede kalır');
});

test('sunucu bağlantısı: yazım yayım planlar, okuma yoklar, uygulanan değişiklik istemcileri yeniler (kaynak sözleşmesi)', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf8');
  assert.match(server, /quotationStore\.onSaved\(\(\) => scheduleQuotationPublish\(\)\)/);
  assert.match(server, /touchQuotationLiveUser\(req\.currentUser\.id\);\n  const store = quotationsVisibleTo\(req\.currentUser\);/);
  assert.match(server, /onApplied: \(\) => \{ void sharedRevisionStore\.update\('quotation'/);
  assert.match(server, /trialPolicy: trialWritePolicy,\n  getSharedSyncRoot: async \(\) => \(await syncSettings\.read\(\)\)\.sharedSyncRoot,\n  stateFile: path\.join\(LOCAL_DATA_ROOT, 'quotation-replication-state\.json'\)/);
});
