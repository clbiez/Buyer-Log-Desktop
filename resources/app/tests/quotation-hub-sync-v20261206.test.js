'use strict';

/* FİYAT TALEBİ SHARED HUB — 10 CİHAZ E2E BULGULARI (v2026-12-06).
   RED ile kanıtlanan kök nedenler (scripts/sync-e2e/pricing-10-devices.cjs, pricing-replica-stamp-race.cjs):
   B3) publishOwnerInternal sahip dosyasının damgasını kira BIRAKILDIKTAN sonra alıyordu; arada başka
       cihazın yayımı okunmadan "görüldü" işaretleniyor, dosya yeniden değişene (ya da 30 dk'lık tam
       yenilemeye) kadar içe alınmıyordu (10 cihazda ~13 dk yakınsamama).
   B5) Fiyat Masası ekibi kurulumun kendi veri kökündeydi (LOCAL_ONLY); Moderatörün kurduğu ekip diğer
       kurulumlarda boştu.
   B7) Düzenleyiciliği kaldırılan kullanıcının çevrimdışı satır yazımı geri gelince yayımlanıyordu.
   Gerçek quotations-store + quotation-replication; cihazlar ayrı veri köklü süreçlerdir. Sentetik veri. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-quotation-hub-sync-'));
process.env.BUYER_LOG_SERVER_DATA_ROOT = path.join(tmpRoot, 'in-process');
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
const store = require('../server/lib/quotations-store');
const replication = require('../server/lib/quotation-replication');

const USERS = { owner: { id: 'owner', role: 'buyer' }, friend: { id: 'friend', role: 'buyer' }, editor: { id: 'editor', role: 'buyer' }, member: { id: 'member', role: 'buyer' }, moderator: { id: 'moderator', role: 'moderator' } };
const GRANTS = { friend: { owner: 'edit' } };
async function devices(t, specs) {
  const root = fs.mkdtempSync(path.join(tmpRoot, 'devices-'));
  const hub = path.join(root, 'hub');
  fs.mkdirSync(hub, { recursive: true });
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
const sync = async (...list) => { for (const device of list) { await device.publish(); await device.poll({ force: true }); } };

test('B3: kira bittikten sonra başka cihazın yaptığı yayım "görüldü" sayılmaz; sonraki yoklama içe alır', async () => {
  const hub = path.join(tmpRoot, 'stamp-hub'), owner = 'owner-7';
  fs.mkdirSync(hub, { recursive: true });
  const file = replication.replicaFile(hub, owner);
  const writeDeviceB = () => {
    // Cihaz B'nin yayımı: kira altında oku → kendi talebini ekle → gerçek zarf biçimiyle yaz.
    const remote = JSON.parse(fs.readFileSync(file, 'utf8'));
    const extra = store.normalizeRequest({ id: 'quotation-from-device-b', ownerId: owner, source: 'collection', note: 'B', items: [] });
    const envelope = { version: 1, ownerId: owner, requests: [...remote.requests, extra].sort((a, b) => a.id.localeCompare(b.id)), deletedRequests: remote.deletedRequests || {}, updatedAt: new Date().toISOString() };
    envelope.sha256 = replication.envelopeChecksum(envelope);
    fs.writeFileSync(`${file}.b.tmp`, JSON.stringify(envelope)); fs.renameSync(`${file}.b.tmp`, file);
  };
  // Eski kodda damga kira dışında fsp.stat ile alınıyordu; yarış tam o ana yerleştirilir.
  const fsp = require('node:fs/promises'), realStat = fsp.stat;
  let armed = false, injected = false;
  fsp.stat = async function (target, ...rest) {
    if (armed && path.resolve(String(target)) === path.resolve(file)) { armed = false; injected = true; await new Promise(resolve => setTimeout(resolve, 15)); writeDeviceB(); }
    return realStat.call(this, target, ...rest);
  };
  try {
    const rep = replication.createQuotationReplication({ store, getSharedSyncRoot: async () => hub, stateFile: path.join(tmpRoot, 'stamp-state.json'), accept: () => true, accessSignature: () => 'sig' });
    store.createRequest({ id: owner, displayName: 'Sahip 7', role: 'buyer' }, { source: 'collection', note: 'A', items: [] });
    await rep.poll({ force: true });
    armed = true;
    await rep.publishPending();
    armed = false;
    // Düzeltilmiş kodda kira dışında stat yoktur: B'nin yayımı A'nın yayımından hemen sonra gelir.
    if (!injected) { await new Promise(resolve => setTimeout(resolve, 15)); writeDeviceB(); }
    await rep.poll();
    await rep.poll({ force: true });
    assert.ok(store.loadStore().requests.some(request => request.id === 'quotation-from-device-b'), 'B cihazının yayımı içe alınır');
  } finally { fsp.stat = realStat; }
});

test('B3: damga zarf sağlamasını içerir (aynı boyut ve mtime ile farklı yayım ayrılır)', async () => {
  const file = path.join(tmpRoot, 'stamp-probe.json');
  const write = sha => fs.writeFileSync(file, JSON.stringify({ version: 1, ownerId: 'o', requests: [], deletedRequests: {}, sha256: sha }));
  write('a'.repeat(64));
  const at = new Date('2026-12-06T10:00:00.000Z');
  fs.utimesSync(file, at, at);
  const first = await replication.fileStamp(file);
  write('b'.repeat(64));
  fs.utimesSync(file, at, at);
  const second = await replication.fileStamp(file);
  assert.equal(first.ownerId, 'o');
  assert.notEqual(first.stamp, second.stamp);
});

test('B5: Moderatörün Fiyat Masası ekibi hub üzerinden diğer kurulumlara ulaşır ve yetki verir', async t => {
  const { ownerPc, modPc, memberPc } = await devices(t, { ownerPc: ['owner'], modPc: ['moderator'], memberPc: ['member'] });
  const request = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:1')] } });
  await sync(ownerPc, memberPc);
  // member'ın cihazına kayıt henüz inmez (izin yok); ekip kurulunca hem görür hem düzenler.
  const team = await modPc.setTeam({ user: 'moderator', members: { member: 'edit', owner: 'edit' }, revision: 0 });
  assert.equal(team._revision, 1);
  await memberPc.syncTeam();
  assert.deepEqual((await memberPc.team()).members, { member: 'edit', owner: 'edit' }, 'ekip başka kurulumda da geçerli');
  await sync(ownerPc, memberPc);
  assert.equal(await memberPc.canEdit({ user: 'member', id: request.id }), true, 'ekip üyesi başka kurulumda düzenleyebilir');
  // Eşzamanlı eski revizyonlu kayıt reddedilir (CAS hub'da).
  await assert.rejects(memberPc.setTeam({ user: 'moderator', members: {}, revision: 0 }), error => error.code === 'QUOTATION_TEAM_CONFLICT');
  await modPc.setTeam({ user: 'moderator', members: {}, revision: 1 });
  await memberPc.syncTeam();
  assert.deepEqual((await memberPc.team()).members, {}, 'üyelikten çıkarma da ulaşır');
});

test('B5: hub ayarlanmadan önce yerelde kurulan ekip hub\'a tohumlanır', async t => {
  const { modPc, memberPc } = await devices(t, { modPc: ['moderator'], memberPc: ['member'] });
  await modPc.setTeam({ user: 'moderator', members: { member: 'view' }, revision: 0, hub: false });
  await modPc.syncTeam();
  await memberPc.syncTeam();
  assert.deepEqual((await memberPc.team()).members, { member: 'view' });
});

test('karantina sonrası başka cihazın yerel olayları kaybolmaz; yetki değişikliği eski fiyatları silmez (inceleme #1/#2)', async t => {
  /* İkinci model incelemesi (v2026-12-06): B7 reddi + B4 karantinası birlikte meşru dönemde yayımlanmış
     düzenleyici ve sahip fiyatlarını her yerde boşaltıyordu. B7 reddi geri alındı (ürün kararı açık);
     çevrimdışı-öncelikli birleşim olay kaybetmez. */
  const { hub, ownerPc, editorPc } = await devices(t, { ownerPc: ['owner'], editorPc: ['editor', 'owner'] });
  const request = await ownerPc.create({ user: 'owner', payload: { source: 'collection', items: [line('kol:1'), line('kol:2')] } });
  await ownerPc.setEditors({ user: 'owner', id: request.id, editorIds: ['editor'] });
  await ownerPc.setPrivate({ user: 'owner', id: request.id, value: true });
  await sync(ownerPc, editorPc);
  const [k1, k2] = request.items.map(item => item.id);
  await editorPc.patchLine({ user: 'editor', id: request.id, lineId: k1, patch: { price: '5,00' } });
  await editorPc.patchLine({ user: 'owner', id: request.id, lineId: k2, patch: { price: '7,00' } });
  await editorPc.publish();
  const file = replication.replicaFile(hub, 'owner');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(0, 40));
  await ownerPc.setEditors({ user: 'owner', id: request.id, editorIds: [] });
  await ownerPc.publish(); // karantina + sahibin (bayat) kopyası
  // Düzenleyici cihazı yoklamada hub'ın eksik olduğunu görür (bekleyen olur), yayımlar; sahip yoklar.
  await sync(editorPc, ownerPc, editorPc, ownerPc);
  for (const [name, device] of [['owner', ownerPc], ['editorPc', editorPc]]) {
    const copy = (await device.all()).requests.find(item => item.id === request.id);
    assert.equal(copy.items.find(item => item.id === k1).price, '5,00', `${name}: meşru düzenleyici fiyatı kalır`);
    assert.equal(copy.items.find(item => item.id === k2).price, '7,00', `${name}: sahibin fiyatı kalır`);
  }
  const envelope = await replication.readEnvelope(file, 'owner');
  assert.deepEqual(envelope.requests[0].items.map(item => item.price).sort(), ['5,00', '7,00']);
});

test('ekip: hub ile hiç eşitlenmemiş iki kurulumun ekipleri ilk karşılaşmada birleşir (inceleme #7)', async t => {
  const { aPc, bPc } = await devices(t, { aPc: ['moderator'], bPc: ['moderator'] });
  await aPc.setTeam({ user: 'moderator', members: { owner: 'edit' }, revision: 0, hub: false });
  await aPc.setTeam({ user: 'moderator', members: { owner: 'edit', friend: 'view' }, revision: 1, hub: false });
  await bPc.setTeam({ user: 'moderator', members: { member: 'edit' }, revision: 0, hub: false });
  await aPc.syncTeam();
  await bPc.syncTeam();
  await aPc.syncTeam();
  const expected = { friend: 'view', member: 'edit', owner: 'edit' };
  assert.deepEqual((await aPc.team()).members, expected, 'A kurulumu iki ekibi de görür');
  assert.deepEqual((await bPc.team()).members, expected, 'B kurulumunun ekibi iz bırakmadan ezilmez');
  // Bağlandıktan sonra hub yetkilidir: çıkarma da yayılır.
  const current = await aPc.team();
  await aPc.setTeam({ user: 'moderator', members: { owner: 'edit' }, revision: current._revision });
  await bPc.syncTeam();
  assert.deepEqual((await bPc.team()).members, { owner: 'edit' });
});

test('ekip: bozuk hub ekip dosyası karantinaya alınır, yerelden yeniden tohumlanır; kayıt kodlu hata verir (inceleme #7)', async t => {
  const { hub, modPc, memberPc } = await devices(t, { modPc: ['moderator'], memberPc: ['member'] });
  await modPc.setTeam({ user: 'moderator', members: { member: 'edit' }, revision: 0 });
  const teamFile = path.join(hub, 'BUYER_LOG_SYNC', 'quotations', 'team.json');
  fs.writeFileSync(teamFile, '{"members":');
  const synced = await modPc.syncTeam();
  assert.ok(synced.quarantined, 'bozuk dosya karantinaya alınır');
  assert.ok(fs.readdirSync(path.dirname(teamFile)).some(name => name.startsWith('team.json.corrupt-')), 'bozuk içerik silinmez');
  await memberPc.syncTeam();
  assert.deepEqual((await memberPc.team()).members, { member: 'edit' }, 'yerelden yeniden tohumlanan ekip ulaşır');
  fs.writeFileSync(teamFile, '{"members":');
  const team = await modPc.team();
  const saved = await modPc.setTeam({ user: 'moderator', members: { member: 'view' }, revision: team._revision });
  assert.equal(saved.members.member, 'view', 'kayıt bozuk hub dosyasını onarır (kodsuz 500 yok)');
});

test('ekip eşitlemesi asenkron ve damgalıdır: hub dosyası değişmediyse yeniden okunmaz (inceleme #8)', async () => {
  const hub = path.join(tmpRoot, 'team-stamp-hub');
  fs.mkdirSync(hub, { recursive: true });
  const moderator = { id: 'moderator', role: 'moderator' };
  const first = store.syncTeamFromHub(hub);
  assert.ok(first && typeof first.then === 'function', 'eşitleme Promise döndürür (olay döngüsünü bloklamaz)');
  await first;
  store.setTeam(moderator, { member: 'edit' }, ['member'], store.loadTeam()._revision, { sharedRoot: hub });
  assert.equal((await store.syncTeamFromHub(hub)).skipped, undefined);
  const again = await store.syncTeamFromHub(hub);
  assert.equal(again.skipped, true, 'değişmeyen hub dosyası okunmaz');
});
