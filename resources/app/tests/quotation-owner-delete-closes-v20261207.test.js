'use strict';

/* SAHİBİN SİLMESİ = EKİP İÇİN KAPANIŞ (v2026-12-07, ürün sahibi kararı): "Aktiflerde arkadaşlarım
   sadece ben ne görüyorsam onu görmeli; kapanmışlarda geçmişi görebilirler."
   Saha: sahipte 1 açık talep, ekip arkadaşlarında aynı sahibin 40 açık talebi. Neden: 8.0.28'den beri
   "Sil" yalnız silenin görünümünü gizliyordu; talep depoda açık kaldığı için ekipte Devam Eden'de sayıldı. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.BUYER_LOG_SERVER_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-quotation-owner-delete-'));
const store = require('../server/lib/quotations-store');
const engine = require('../public/pricing-workspace-engine');

test.after(() => fs.rmSync(process.env.BUYER_LOG_SERVER_DATA_ROOT, { recursive: true, force: true }));

const owner = { id: 'owner', role: 'buyer', displayName: 'Owner' };
const mate = { id: 'mate', role: 'buyer' };
const moderator = { id: 'mod', role: 'moderator' };
const line = (modelKey, manufacturer) => ({ modelKey, modelCode: modelKey.toUpperCase(), manufacturer, price: '4,85' });
const find = id => store.loadStore().requests.find(request => request.id === id);
const inProgressFor = profile => store.requestsForUser(profile, { canView: () => true }).requests.filter(request => engine.requestMatchesFilter(request, 'active')).map(request => request.id);
const closedFor = profile => store.requestsForUser(profile, { canView: () => true }).requests.filter(request => engine.requestMatchesFilter(request, 'closed')).map(request => request.id);
const visibilityFile = id => path.join(process.env.BUYER_LOG_SERVER_DATA_ROOT, 'quotation-visibility', `${id}.json`);

test('sahip kendi açık talebini silince ekip onu Devam Eden yerine Kapanmış altında görür', () => {
  const kept = store.createRequest(owner, { source: 'collection', items: [line('k1', 'Üretici A')] });
  const removed = store.createRequest(owner, { source: 'collection', items: [line('r1', 'Üretici A')] });
  store.hideRequest(owner, removed.id);

  assert.equal(find(removed.id).status, 'closed', 'kapanış depoya yazılır (Shared Hub ile yayılır)');
  assert.ok(find(removed.id).statusUpdatedAt, 'nedensel durum damgası');
  assert.ok(!inProgressFor(owner).includes(removed.id));
  assert.ok(inProgressFor(owner).includes(kept.id));
  assert.ok(!inProgressFor(mate).includes(removed.id), 'ekip arkadaşının Devam Eden listesi sahibinkiyle aynı');
  assert.ok(inProgressFor(mate).includes(kept.id));
  assert.ok(closedFor(mate).includes(removed.id), 'geçmiş Kapanmış altında görünür');
  assert.ok(!closedFor(owner).includes(removed.id), 'sahipte Çöp Kutusu\'nda kalır');
});

test('geri yükleme sahibin silerken kapattığı talebi yeniden açar; zaten kapalı talep kapalı kalır', () => {
  const open = store.createRequest(owner, { source: 'collection', items: [line('o1', 'Üretici A')] });
  store.hideRequest(owner, open.id);
  const restored = store.restoreRequest(owner, open.id);
  assert.equal(restored.status, 'active');
  assert.equal(find(open.id).status, 'active');
  assert.ok(inProgressFor(mate).includes(open.id));

  const closed = store.createRequest(owner, { source: 'collection', items: [line('c1', 'Üretici A')] });
  store.setStatus(owner, closed.id, 'closed');
  store.hideRequest(owner, closed.id);
  assert.equal(store.restoreRequest(owner, closed.id).status, 'closed', 'silmeden önce kapalıydı');
});

test('silindikten sonra başkası yeniden açıp kapattıysa geri yükleme o kararı ezmez', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [line('x1', 'Üretici A')] });
  store.hideRequest(owner, request.id);
  store.setStatus(moderator, request.id, 'active');
  store.setStatus(moderator, request.id, 'closed');
  assert.equal(store.restoreRequest(owner, request.id).status, 'closed');
});

test('başkasının talebini silmek (Moderatör) kişisel gizlemedir; talep sahibinde ve ekipte açık kalır', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [line('m1', 'Üretici A')] });
  store.hideRequest(moderator, request.id);
  assert.equal(find(request.id).status, 'active');
  assert.ok(inProgressFor(owner).includes(request.id));
  assert.ok(inProgressFor(mate).includes(request.id));
});

test('tek seferlik onarım: eski sürümde sahibinin silip açık bıraktığı talepler kapatılır, yeniden açılanlar tekrar kapatılmaz', () => {
  const legacy = store.createRequest(owner, { source: 'collection', items: [line('l1', 'Üretici A')] });
  const othersHidden = store.createRequest(owner, { source: 'collection', items: [line('l2', 'Üretici A')] });
  // 8.0.28–8.0.38 dosya biçimi: yalnız `hidden`, kapanış yok.
  const write = (id, hidden) => { fs.mkdirSync(path.dirname(visibilityFile(id)), { recursive: true }); const raw = fs.existsSync(visibilityFile(id)) ? JSON.parse(fs.readFileSync(visibilityFile(id), 'utf8')) : { schemaVersion: 1, hidden: {} }; Object.assign(raw.hidden, hidden); fs.writeFileSync(visibilityFile(id), JSON.stringify(raw)); };
  write('owner', { [legacy.id]: '2026-12-01T10:00:00.000Z' });
  write('mate', { [othersHidden.id]: '2026-12-01T10:00:00.000Z' });
  assert.ok(inProgressFor(mate).includes(legacy.id), 'hata: sahibin sildiği talep ekipte açık');

  const first = store.closeOwnerHiddenRequests();
  assert.equal(first.closed, 1);
  assert.equal(find(legacy.id).status, 'closed');
  assert.ok(!inProgressFor(mate).includes(legacy.id));
  assert.ok(closedFor(mate).includes(legacy.id));
  assert.equal(find(othersHidden.id).status, 'active', 'sahibi olmayanın gizlemesi kapatmaz');

  assert.equal(store.closeOwnerHiddenRequests().closed, 0, 'eşgüçlü');
  store.setStatus(moderator, legacy.id, 'active');
  assert.equal(store.closeOwnerHiddenRequests().closed, 0, 'bilerek yeniden açılan talep her açılışta kapatılmaz');
  assert.equal(find(legacy.id).status, 'active');
  // Onarımın kapattığı talep geri yüklemede yeniden açılır mı? Moderatör o arada açtığı için zaten açık.
  assert.equal(store.restoreRequest(owner, legacy.id).status, 'active');
});

test('kapanış sahip kopyasıyla ekip cihazına yayılır (Shared Hub birleştirmesi)', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [line('h1', 'Üretici A')] });
  const before = JSON.parse(JSON.stringify(find(request.id)));
  store.hideRequest(owner, request.id);
  const published = store.ownerReplica('owner');
  // Ekip cihazındaki eski (açık) kopya ile sahibin yayımladığı kopya birleşir: kapanış kazanır.
  const merged = store.mergeReplicaCopies('owner', published, { requests: [before], deletedRequests: {} });
  assert.equal(merged.requests.find(item => item.id === request.id).status, 'closed');
});

test('istemci ve sunucu sözleşmesi: sahip onayı ekip kapanışını TR/EN anlatır, uç yazma yeniden denemesi kullanır', () => {
  const Q = fs.readFileSync(path.join(__dirname, '..', 'public', 'quotations.js'), 'utf8');
  const a = Q.indexOf('async function qDeleteRequest(req){'), b = Q.indexOf('function qPricingEngine', a);
  const remove = Q.slice(a, b);
  assert.match(remove, /closesForTeam=qNorm\(req\.ownerId\)===qCurrentUserId\(\)&&req\.status!=='closed'/);
  assert.match(remove, /diğer kullanıcılar için Kapanmış/);
  assert.match(remove, /marked as Closed for other users/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf8');
  assert.match(server, /withQuotationWriteRetry\(\(\) => quotationStore\.hideRequest\(req\.currentUser, req\.params\.id\)\)/);
  assert.match(server, /withQuotationWriteRetry\(\(\) => quotationStore\.restoreRequest\(req\.currentUser, req\.params\.id\)\)/);
  assert.match(server, /quotationStore\.closeOwnerHiddenRequests\(\)/);
});
