'use strict';
/* CP YOL KİLOMETRE TAŞLARI EKİPÇE PAYLAŞILIR (2026-12-18, ürün sahibi kararı: ekip ortak)
 *
 * cp-order 'milestones' alanı notlar gibi ORTAK alandır: siparişi düzenleme kapsamı olan herkes
 * yazar, sahip kuralına girmez. Her taş ayrı alt alandır (local-db COMPOSITE_FIELDS): üç kişinin
 * aynı siparişin üç farklı taşını aynı anda girmesi çakışmaz; aynı taşın eşzamanlı farklı
 * yazımı sessizce ezilmez, çakışma açılır. Sunucu kaydı taş bazlı karşılaştırmalıdır ve
 * global orders revizyon kilidine (eski yol CAS) girmez. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-cp-road-'));
Object.assign(process.env, {
  BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'server-data'), BUYER_LOG_DATA_ROOT: path.join(root, 'app-data'),
  BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local-data'), BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'),
});
const db = require('../server/db');
const policy = require('../server/lib/shared-sync-policy');
const cpStore = require('../server/lib/cp-shared-store');
const overrideScope = require('../server/lib/override-scope');
const syncSettings = require('../server/lib/sync-settings');
const { createOwnershipResolver } = require('../server/lib/cp-field-ownership');
const { createSimulation } = require('./helpers/sync-sim');
const R = require('../public/cp-road-engine');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const ID = 'cp-order:3300123|MINECR|EQ';
const LD = { date: '2026-11-15', status: 'done', by: 'u1', byName: 'Ayşe', at: '2026-11-15T09:00:00.000Z' };

test('milestones: ortak paylaşılan alan; sahip kuralına girmez; tek kaynak kimlikler', () => {
  assert.ok(policy.PEER_CP_FIELDS.has('milestones'));
  assert.ok(policy.COLLABORATIVE_CP_FIELDS.has('milestones'));
  assert.equal(policy.OWNER_CP_FIELDS.has('milestones'), false);
  assert.equal(cpStore.FIELDS.milestones, 'milestonemap');
  assert.ok(overrideScope.ORDER_SCOPED_MAPS.includes('milestonemap'), 'kapsam dışı siparişin taşları görünmez');
  assert.ok(policy.MASTER_OVERRIDE_FIELDS ? policy.MASTER_OVERRIDE_FIELDS.has('cpRoadTemplate') : true);
  for (const direction of ['outgoing', 'incoming']) {
    const delta = policy.sanitizeDelta({ id: ID, patch: { milestones: { ld: LD }, delivery: 'Gemi' }, subfields: { milestones: ['ld'] } }, direction);
    assert.deepStrictEqual(delta.patch, { milestones: { ld: LD } }, direction);
    assert.deepStrictEqual(policy.sanitizeDelta({ id: ID, patch: { milestones: null } }, direction).patch, { milestones: null }, direction);
  }
  // Sahip olmayanın paketi: sahibe bağlı alanlar düşer, taşlar ve alt alan listesi kalır.
  const stripped = policy.withoutOwnerCpFields({ id: ID, deviceId: 'd', patch: { milestones: { ld: LD }, dates: { ex: '2026-12-01' } }, subfields: { dates: ['ex'], milestones: ['ld'] } });
  assert.deepStrictEqual(stripped.patch, { milestones: { ld: LD } });
  assert.deepStrictEqual(stripped.subfields, { milestones: ['ld'] });
  assert.equal(policy.conflictInPeerScope({ id: ID, type: 'field', field: 'milestones' }), true);
  const business = policy.businessRecordsFromState({ records: { [ID]: { milestones: { ld: LD }, _revision: 2 } } });
  assert.deepStrictEqual(business[ID].milestones, { ld: LD }, 'iş checkpoint\'i taşları taşır');
  // Eş yetenek ilanı: yeni alanı ilan etmeyen eski sürüm eşi raporlanır (head bu listeden yazılır).
  const settingsSource = fs.readFileSync(path.join(__dirname, '..', 'server', 'lib', 'sync-settings.js'), 'utf8');
  assert.match(settingsSource, /const CP_PEER_FIELDS = Object\.freeze\(\[\.\.\.PEER_CP_FIELDS\]\.sort\(\)\);/);
  assert.ok(syncSettings);
});

test('cp-shared-store: yalnız değişen taşlar alt alan olarak bildirilir; tarih alt alanları korunur', () => {
  const overrides = { milestonemap: { [ID.slice(9)]: { ld: LD, fit: { status: 'open', note: 'x' } } } };
  const key = ID.slice(9);
  assert.deepStrictEqual(cpStore.patchFromOrderPatch(overrides, key, { milestones: { ld: null } }), { milestones: overrides.milestonemap[key] });
  assert.deepStrictEqual(cpStore.subfieldsFromOrderPatch({ milestones: { ld: null, hack: {} } }), { milestones: ['ld'] });
  assert.deepStrictEqual(cpStore.subfieldsFromOrderPatch({ dates: { exFactory: '2026-12-01' }, milestones: { fit: {} } }), { dates: ['ex'], milestones: ['fit'] });
  assert.equal(cpStore.subfieldsFromOrderPatch({ notes: { Notes: 'x' } }), null);
  assert.deepStrictEqual(cpStore.patchFromOrderPatch({ milestonemap: {} }, key, { milestones: { ld: null } }), { milestones: null });
});

const resolve = createOwnershipResolver(
  { 1001: [{ buyer: 'Demo Owner' }] },
  [{ id: 'owner', username: 'Demo Owner' }, { id: 'other', username: 'Demo Other' }],
);
const ownerOf = (id, userId) => resolve({ recordId: id, userId });
const SIM_ID = 'cp-order:1001';
async function simulation(t, { devices = 3, owned = true, seed = 1218 } = {}) {
  const sim = await createSimulation({ seed, devices, clock: index => 1000 + index });
  t.after(() => sim.close());
  if (owned) for (const device of sim.devices) device.db.setSharedOwnerResolver(ownerOf);
  await sim.syncRound(); await sim.replicator.flush();
  return sim;
}
// Gerçek uygulamadaki gibi: yazar kendi yerel görünümünün tamamını, değiştirdiği taşı alt alan olarak gönderir.
async function write(device, id, value, at, userId) {
  const current = (await device.db.read()).records[SIM_ID]?.milestones || {};
  const milestones = { ...current };
  if (value == null) delete milestones[id]; else milestones[id] = value;
  return device.db.queuePatch({ id: SIM_ID, patch: { milestones: Object.keys(milestones).length ? milestones : null }, userId, at, subfields: { milestones: [id] } });
}
async function everywhere(sim) {
  return Promise.all(sim.devices.map(async device => {
    const state = await device.db.read();
    return { milestones: state.records[SIM_ID]?.milestones ?? null, open: state.conflicts.filter(item => !item.resolved) };
  }));
}

test('üç kişi aynı siparişin farklı taşlarını eşzamanlı girer (sahip olmayan dahil): hepsi her cihazda, çakışma yok', async t => {
  const sim = await simulation(t);
  const [a, b, c] = sim.devices;
  await write(a, 'ld', { date: '2026-11-15', status: 'done' }, '2026-12-18T10:00:00Z', 'owner');
  await write(b, 'fabric', { date: '2026-11-20', status: 'done' }, '2026-12-18T10:00:01Z', 'other');
  await write(c, 'inspection', { date: '2026-12-10', status: 'failed', note: 'AQL' }, '2026-12-18T10:00:02Z', 'other');
  await sim.syncRound(); await sim.settle();
  for (const result of await everywhere(sim)) {
    assert.deepEqual(Object.keys(result.milestones).sort(), ['fabric', 'inspection', 'ld']);
    assert.equal(result.milestones.inspection.status, 'failed');
    assert.equal(result.open.length, 0);
  }
  // Bir taşın silinmesi diğerlerini götürmez.
  await write(b, 'fabric', null, '2026-12-18T11:00:00Z', 'other');
  await sim.syncRound(); await sim.settle();
  for (const result of await everywhere(sim)) assert.deepEqual(Object.keys(result.milestones).sort(), ['inspection', 'ld']);
  await sim.assertInvariants();
});

test('aynı taşın eşzamanlı farklı yazımı sessizce ezilmez: çakışma açılır, diğer taş uygulanır', async t => {
  const sim = await simulation(t, { devices: 2, seed: 1219 });
  const [a, b] = sim.devices;
  await write(a, 'pps', { date: '2026-12-01', status: 'done' }, '2026-12-18T10:00:00Z', 'other');
  await write(b, 'pps', { date: '2026-12-02', status: 'failed', note: 'Yıkama' }, '2026-12-18T10:00:01Z', 'other');
  await write(b, 'gs', { date: '2026-12-05', status: 'done' }, '2026-12-18T10:00:02Z', 'other');
  await sim.syncRound(); await sim.settle();
  const [ra, rb] = await everywhere(sim);
  assert.equal(ra.milestones.gs.date, '2026-12-05');
  assert.equal(rb.milestones.gs.date, '2026-12-05');
  assert.equal(ra.milestones.pps.status, 'done');
  assert.equal(rb.milestones.pps.status, 'failed');
  for (const result of [ra, rb]) {
    assert.equal(result.open.length, 1);
    assert.equal(result.open[0].field, 'milestones');
    assert.equal(result.open[0].incoming.gs.date, '2026-12-05', 'çakışma seçeneği diğer taşı geri almaz');
  }
});

test('db.patchCpMilestones: damga + geçmiş, taş bazlı karşılaştırma, orders CAS\'ına dokunmaz, satır anahtarı zorunlu', () => {
  const code = 5100001, line = { orderCode: code, model: 'MODEL-1', ccode: 'C01' };
  const ordersBefore = Number(db.loadOverrides()._revisions.orders) || 0;
  const first = db.patchCpMilestones([{ ...line, changes: { inspection: { base: null, next: { date: '2026-12-10', status: 'failed', note: 'AQL 2.5' } }, ld: { base: null, next: { date: '2026-11-15', status: 'done' } } } }], { actor: { id: 'u1', name: 'Ayşe' } });
  assert.equal(first.updated, 1);
  assert.equal(first.conflicts.length, 0);
  const saved = first.applied[0].milestones;
  assert.equal(saved.inspection.byName, 'Ayşe');
  assert.ok(saved.inspection.at);
  assert.equal(Number(db.loadOverrides()._revisions.orders) || 0, ordersBefore, 'eski yol CAS belirteci ilerlemez');
  assert.equal(Number(db.loadOverrides()._revisions.cpMilestones), 1);
  const key = db.overrideWriteKey(code, { model: 'MODEL-1', ccode: 'C01' });
  assert.deepEqual(Object.keys(db.loadOverrides().milestonemap[key]).sort(), ['inspection', 'ld']);

  // Başka kullanıcı aynı taşı (base: eski görünüm) farklı yazarsa çakışır; hiçbir taş yazılmaz.
  const stale = db.patchCpMilestones([{ ...line, changes: { inspection: { base: null, next: { date: '2026-12-11', status: 'done' } }, fit: { base: null, next: { status: 'open', note: 'x' } } } }], { actor: { id: 'u2', name: 'Mert' } });
  assert.equal(stale.updated, 0);
  assert.deepEqual(stale.conflicts[0].ids, ['inspection']);
  assert.equal(stale.conflicts[0].current.inspection.status, 'failed');
  assert.equal(db.loadOverrides().milestonemap[key].fit, undefined);

  // Güncel base ile: re-inspection geçti, kaldı olayı geçmişte kalır; başka taşın base'i bayat olsa da dokunulmadıysa sorun yok.
  const pass = db.patchCpMilestones([{ ...line, changes: { inspection: { base: saved.inspection, next: { date: '2026-12-14', status: 'done', note: 'Re-inspection' } } } }], { actor: { id: 'u2', name: 'Mert' } });
  assert.equal(pass.updated, 1);
  const inspection = db.loadOverrides().milestonemap[key].inspection;
  assert.equal(inspection.status, 'done');
  assert.equal(inspection.history[0].status, 'failed');
  assert.equal(inspection.byName, 'Mert');

  // Aynı değeri yeniden kaydetmek çakışma değildir (no-op).
  const same = db.patchCpMilestones([{ ...line, changes: { ld: { base: null, next: { date: '2026-11-15', status: 'done' } } } }], { actor: { id: 'u3' } });
  assert.equal(same.updated, 0);
  assert.equal(same.conflicts.length, 0);

  // Silme: son taş da gidince satır anahtarı kalkar.
  const now = db.loadOverrides().milestonemap[key];
  db.patchCpMilestones([{ ...line, changes: { ld: { base: now.ld, next: null }, inspection: { base: now.inspection, next: null } } }], { actor: { id: 'u1' } });
  assert.equal(Object.hasOwn(db.loadOverrides().milestonemap, key), false);

  // Doğrulama: satır kimliği ve geçerli kayıt zorunlu (sipariş anahtarına yazılmaz: diğer renkleri etkilerdi).
  assert.throws(() => db.patchCpMilestones([{ orderCode: code, changes: { ld: { next: { date: '2026-11-15' } } } }]), error => error.code === 'VALIDATION_ERROR');
  assert.throws(() => db.patchCpMilestones([{ ...line, changes: { exFactory: { next: { date: '2026-11-15' } } } }]), error => error.code === 'VALIDATION_ERROR');
  assert.throws(() => db.patchCpMilestones([{ ...line, changes: { fit: { next: { status: 'done' } } } }]), error => error.code === 'VALIDATION_ERROR' && /date|tarih/i.test(error.message));
});

test('db.replaceCpRoadTemplate: geçerli şablon kaydedilir, geçersiz reddedilir; null örnek şablondur', () => {
  assert.equal(db.loadOverrides().cpRoadTemplate, null);
  const saved = db.replaceCpRoadTemplate({ items: { pps: { anchor: 'exFactory', offset: -25 }, ld: null } }, 0);
  assert.deepEqual(saved.template, { items: { pps: { anchor: 'exFactory', offset: -25 } }, shiftToWorkday: true, showPlm: true });
  // PLM numune seçimi ekip kuralıyla saklanır ve geri okunur.
  assert.equal(db.replaceCpRoadTemplate({ items: { pps: { anchor: 'exFactory', offset: -25 } }, showPlm: false }, 1).template.showPlm, false);
  assert.equal(R.normalizeTemplate(db.loadOverrides().cpRoadTemplate).showPlm, false);
  assert.equal(saved.revision, 1);
  assert.throws(() => db.replaceCpRoadTemplate({ items: { pps: { anchor: 'retail', offset: -25 } } }, 2), error => error.code === 'VALIDATION_ERROR' && error.details.length === 1);
  assert.throws(() => db.replaceCpRoadTemplate({ items: {} }, 0), error => error.code === 'REVISION_CONFLICT');
  assert.deepEqual(R.normalizeTemplate(db.loadOverrides().cpRoadTemplate).items, { pps: { anchor: 'exFactory', offset: -25 } });
});

test('rotalar: CP alanı, kapsam kontrolü, iş kuralı yetkisi ve Moderatör yayımı', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf8');
  const routes = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'cp-road-routes.js'), 'utf8');
  assert.match(server, /require\('\.\/routes\/cp-road-routes'\)\(app, \{/);
  assert.match(routes, /app\.put\('\/api\/cp-road\/template', userAccess\.requireArea\('cp'\), userAccess\.requirePermission\('manageBusinessRules'\)/);
  assert.match(routes, /publishSharedMasterChange\('cpRoadTemplate', req\)/);
  assert.match(routes, /app\.post\('\/api\/cp-road\/milestones', userAccess\.requireArea\('cp'\)[\s\S]{0,400}rejectUnauthorizedOrders\(req, res, items\.map/);
  // Okuma: görülemeyen siparişin taşları dönmez.
  assert.match(routes, /if \(!visible\.get\(code\)\) continue;/);
  // Ortak alan: sahip kuralı yok (rejectSharedOwnerWrites çağrılmaz).
  assert.doesNotMatch(routes, /rejectSharedOwnerWrites/);
  // Master değişikliği istemciye ve checkpoint karşılaştırmasına girer; canlı sinyal yalnız CP alanına.
  assert.match(server, /'productionCalendar','cpRoadTemplate','cpManagedRules','tableReportLayouts'\]\) \{/);
  assert.match(server, /if \(event\.area === 'cpMilestones'\) return userAccess\.hasArea\(profile, 'cp'\);/);
});

test('kayıp zaman ortak kayıtta ayrı taş alt alanıdır; eski sürümün tanımadığı kimlik başka taş yazılınca silinmez', () => {
  const code = 5100077, line = { orderCode: code, model: 'MODEL-L', ccode: 'C07' };
  const lost = { date: '2026-11-02', until: '2026-11-11', process: 'pps', note: 'PPS geç geldi' };
  const first = db.patchCpMilestones([{ ...line, changes: { lost1: { base: null, next: lost } } }], { actor: { id: 'u1', name: 'Ayşe' } });
  assert.deepEqual({ ...first.applied[0].milestones.lost1, at: undefined }, { ...lost, by: 'u1', byName: 'Ayşe', at: undefined });
  assert.throws(() => db.patchCpMilestones([{ ...line, changes: { lost2: { base: null, next: { date: '2026-11-02', until: '2026-11-03', process: 'closure' } } } }]), error => error.code === 'VALIDATION_ERROR');
  // Sonradan eklenecek bir kimlik (bu sürüm tanımaz) kayıtta durur; başka taşın yazımı onu silmez.
  const key = first.applied[0].key, ov = db.loadOverrides();
  ov.milestonemap[key].futureRange9 = { date: '2026-12-01', until: '2026-12-02' };
  db.saveOverrides(ov);
  db.patchCpMilestones([{ ...line, changes: { lost1: { base: first.applied[0].milestones.lost1, next: null }, ld: { base: null, next: { date: '2026-11-15', status: 'done' } } } }], { actor: { id: 'u2' } });
  const stored = db.loadOverrides().milestonemap[key];
  assert.deepEqual(Object.keys(stored).sort(), ['futureRange9', 'ld']);
  // Alt alan bildirimi ve birleştirme izinli listesi tek kaynaktan (MANUAL_IDS).
  assert.deepStrictEqual(cpStore.subfieldsFromOrderPatch({ milestones: { lost3: {}, ld: null } }), { milestones: ['ld', 'lost3'] });
});

test('start-only PPS survives shared storage, rejects stale edits and keeps start history', () => {
  const line={orderCode:9088721,model:'PPS-1',ccode:'PP'};
  const save=(base,next)=>db.patchCpMilestones([{...line,changes:{pps:{base,next}}}]);
  const start='2026-12-01',first=save(null,{start}).applied[0].milestones.pps;
  assert.equal(first.start,start);
  const second=save(first,{start:'2026-12-02',target:'2026-12-12'}).applied[0].milestones.pps;
  assert.equal(second.history[0].start,start);
  assert.deepEqual(save(first,{start,date:'2026-12-06'}).conflicts[0].ids,['pps']);
  assert.throws(()=>save(second,{start,date:'2026-11-01'}),{code:'VALIDATION_ERROR'});
  const final=save(second,{...second,date:'2026-12-09',status:'done'}).applied[0].milestones.pps;
  assert.equal(final.start,'2026-12-02');
  assert.equal(final.date,'2026-12-09');
  assert.equal(final.target,'2026-12-12');
  assert.equal(save(final,null).applied[0].milestones.pps,undefined);
});

test('repeated PPS and named events merge as separate fields and deletes survive unrelated writes',async t=>{
  const sim=await simulation(t),[a,b,c]=sim.devices;
  const first={start:'2026-12-01',date:'2026-12-02',status:'failed'},second={start:'2026-12-03'},other={label:'AOP CAD',start:'2026-12-06'};
  assert.deepEqual(cpStore.subfieldsFromOrderPatch({milestones:{pps_2:null,custom4_2:other,opd_2:first,hack_2:first}}).milestones.sort(),['custom4_2','pps_2']);
  await write(a,'pps',first,'2026-12-18T11:00:00Z','owner');
  await write(b,'pps_2',second,'2026-12-18T11:00:01Z','other');
  await write(c,'custom4_2',other,'2026-12-18T11:00:02Z','other');
  await sim.syncRound();await sim.settle();
  for(const r of await everywhere(sim))assert.deepEqual(r.milestones,{pps:first,pps_2:second,custom4_2:other});
  await write(a,'pps_2',null,'2026-12-18T12:00:00Z','owner');
  await write(b,'pps_3',second,'2026-12-18T12:00:01Z','other');
  await sim.syncRound();await sim.settle();
  for(const r of await everywhere(sim)){
    assert.deepEqual(r.milestones,{pps:first,pps_3:second,custom4_2:other});
    assert.equal(r.open.length,0);
  }
  await sim.assertInvariants();
});
