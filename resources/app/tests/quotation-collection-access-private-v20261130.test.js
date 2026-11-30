'use strict';

/* Kullanıcı kararı (2026-11-30):
   · Koleksiyonda verilen izin quotation için yeterlidir: sahibin Koleksiyonunda
     "edit" izni olan kişi o sahibin Koleksiyon kaynaklı taleplerini düzenler,
     "view" izni görüntüler. Quotation içinde ayrıca yetki vermek gerekmez.
   · Kayıt sahibi bir talebi diğer kullanıcılardan gizleyebilir: gizli kaydı
     yalnız sahip, kayda özel düzenleyiciler ve Moderatör görür. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.BUYER_LOG_SERVER_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-quotation-collection-access-'));
const store = require('../server/lib/quotations-store');
const { createQuotationVisibility } = require('../server/lib/quotation-visibility');

const users = {
  owner: { id: 'owner', role: 'buyer' },
  collectionEditor: { id: 'collectionEditor', role: 'buyer' },
  collectionViewer: { id: 'collectionViewer', role: 'buyer' },
  recordEditor: { id: 'recordEditor', role: 'buyer' },
  outsider: { id: 'outsider', role: 'buyer' },
  moderator: { id: 'moderator', role: 'moderator' },
};
const grants = { collectionEditor: { owner: 'edit' }, collectionViewer: { owner: 'view' } };
const level = (profile, ownerId) => (profile.id === ownerId ? 'edit' : (grants[profile.id] || {})[ownerId] || null);
store.setCollectionAccessResolver(level);
const visibility = createQuotationVisibility({ canEdit: store.canEdit, collectionAccessLevel: level, hasPermission: () => false, authoritativeOrderRows: () => [], canEditOrder: () => false });
const visibleIds = profile => store.requestsForUser(profile, { canView: request => visibility.visibleTo(profile, request) }).requests.map(request => request.id);
const item = (extra = {}) => ({ modelKey: 'm1', manufacturer: 'Üretici A', price: '4,85', ...extra });

test.after(() => fs.rmSync(process.env.BUYER_LOG_SERVER_DATA_ROOT, { recursive: true, force: true }));

test('Koleksiyon edit izni düzenleme, view izni yalnız görüntüleme verir', () => {
  const request = store.createRequest(users.owner, { source: 'collection', items: [item()] });
  assert.equal(store.canEdit(users.collectionEditor, request), true, 'Koleksiyon edit izni quotation düzenlemeyi açar');
  assert.equal(store.canEdit(users.collectionViewer, request), false, 'view izni düzenleme açmaz');
  assert.ok(visibleIds(users.collectionViewer).includes(request.id), 'view izni kaydı gösterir');
  assert.ok(visibleIds(users.collectionEditor).includes(request.id));
  assert.ok(!visibleIds(users.outsider).includes(request.id), 'izinsiz kullanıcı görmez');
  const saved = store.updateRequest(users.collectionEditor, request.id, { ...request, note: 'Koleksiyon editörü yazdı' });
  assert.equal(saved.note, 'Koleksiyon editörü yazdı');
  assert.throws(() => store.updateRequest(users.collectionViewer, request.id, { ...saved, note: 'x' }), error => error.code === 'QUOTATION_EDIT_DENIED');
  // CP kaynaklı talepte Koleksiyon izni düzenleme açmaz (sipariş kapsamı geçerli).
  const cp = store.createRequest(users.owner, { source: 'cp', items: [item({ orderCode: '4100000' })] });
  assert.equal(store.canEdit(users.collectionEditor, cp), false);
});

test('Gizli kayıt yalnız sahip, kayda özel düzenleyici ve Moderatör içindir', () => {
  const request = store.createRequest(users.owner, { source: 'collection', items: [item({ modelKey: 'm2' })], private: true });
  assert.equal(request.private, false, 'oluşturma gizliliği istemciden almaz; sahip ayrıca açar');
  store.setEditors(users.owner, request.id, ['recordEditor'], Object.keys(users));
  assert.throws(() => store.setPrivate(users.collectionEditor, request.id, true), error => error.code === 'QUOTATION_ACCESS_DENIED', 'yalnız sahip gizler');
  assert.throws(() => store.setPrivate(users.recordEditor, request.id, true), error => error.code === 'QUOTATION_ACCESS_DENIED');
  assert.equal(store.setPrivate(users.owner, request.id, true).private, true);

  for (const profile of [users.owner, users.recordEditor, users.moderator]) assert.ok(visibleIds(profile).includes(request.id), `${profile.id} gizli kaydı görür`);
  for (const profile of [users.collectionEditor, users.collectionViewer, users.outsider]) assert.ok(!visibleIds(profile).includes(request.id), `${profile.id} gizli kaydı görmez`);
  const current = store.loadStore().requests.find(entry => entry.id === request.id);
  assert.equal(store.canEdit(users.collectionEditor, current), false, 'Koleksiyon edit izni gizli kaydı düzenleyemez');

  // Tam kayıt güncellemesi gizliliği istemciden değiştiremez.
  const updated = store.updateRequest(users.recordEditor, request.id, { ...current, private: false, note: 'editör' });
  assert.equal(updated.private, true);

  // Birleştirmede gizli kaynağın içeriği hedef üzerinden açılmaz.
  const target = store.createRequest(users.owner, { source: 'collection', items: [item({ modelKey: 'm3' })] });
  const merged = store.mergeRequests(users.owner, request.id, target.id);
  assert.equal(merged.request.private, true);

  assert.equal(store.setPrivate(users.owner, target.id, false).private, false);
  assert.ok(visibleIds(users.collectionViewer).includes(target.id), 'gizlilik kaldırılınca Koleksiyon izni yeniden geçerli');
});

test('Pricing Desk ekibi gizli kaydı açmaz', () => {
  const request = store.createRequest(users.owner, { source: 'collection', items: [item({ modelKey: 'm4' })] });
  store.setTeam(users.moderator, { owner: 'edit', outsider: 'edit' }, Object.keys(users), store.loadTeam()._revision);
  assert.equal(store.canEdit(users.outsider, request), true);
  const hidden = store.setPrivate(users.owner, request.id, true);
  assert.equal(store.canEdit(users.outsider, hidden), false);
  assert.equal(store.teamCanView(users.outsider, hidden), false);
  assert.ok(!visibleIds(users.outsider).includes(request.id));
});

test('istemci ve sunucu aynı kuralla bağlanır (kaynak sözleşmesi)', () => {
  const root = path.join(__dirname, '..');
  const server = fs.readFileSync(path.join(root, 'server/server.js'), 'utf8');
  const client = fs.readFileSync(path.join(root, 'public/quotations.js'), 'utf8');
  const desk = fs.readFileSync(path.join(root, 'public/pricing-desk.js'), 'utf8');
  assert.match(server, /quotationStore\.setCollectionAccessResolver\(quotationCollectionAccessLevel\)/);
  assert.match(server, /app\.patch\('\/api\/quotations\/:id\/privacy'/);
  assert.match(server, /team: publicQuotationTeam\(\), collectionAccess \}/);
  assert.match(client, /if\(req\.private\)return false;\s*if\(req\.source==='collection'&&qCollectionAccess\[qNorm\(req\.ownerId\)\]==='edit'\)return true;/);
  assert.match(client, /data-q-toggle-private/);
  assert.match(client, /private:req\?\.private===true/);
  assert.match(desk, /Q\(\)\?\.collectionAccess\?\.\(\)\?\.\[clean\(req\.ownerId\)\]==='edit'/);
});

test('istemci qCanEditRequest Koleksiyon izni ve gizlilikte sunucu canEdit ile aynı kararı verir', () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '..', 'public/quotations.js'), 'utf8');
  const slice = (from, to) => { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return source.slice(a, b); };
  const script = [
    "const qNorm=value=>String(value==null?'':value).trim();",
    'const qCurrentUserId=()=>qNorm(currentUser.id);',
    "const qIsModerator=()=>currentUser.role==='moderator';",
    'const qTeamLevel=()=>"";',
    slice('  function qCanEditRequest(req){', '  function qCanManageAccess(req){'),
  ].join('\n');
  store.setTeam(users.moderator, {}, Object.keys(users), store.loadTeam()._revision);
  const open = store.createRequest(users.owner, { source: 'collection', items: [item({ modelKey: 'm5' })] });
  const hidden = store.setPrivate(users.owner, store.createRequest(users.owner, { source: 'collection', items: [item({ modelKey: 'm6' })] }).id, true);
  for (const user of Object.values(users)) {
    const collectionAccess = Object.fromEntries(Object.entries(grants[user.id] || {}));
    const c = { currentUser: user, qCollectionAccess: collectionAccess };
    vm.createContext(c); vm.runInContext(`var qCollectionAccess=this.qCollectionAccess;\n${script}\nthis.can=qCanEditRequest;`, c);
    for (const request of [open, hidden]) assert.equal(c.can(request), store.canEdit(user, request), `${user.id} → ${request.id}`);
  }
});
