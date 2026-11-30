'use strict';

/* FİYAT MASASI — EKİP ÇALIŞMASI (v2026-11-29).

   Dağınık lokasyonlarda 8 kişilik fiyatlama etkinliği için:
   1) Sol listede talebin sahibi öne çıkar; her kişi ekipte sabit bir renk alır
      (renk kayıtlarda görünen kişilerden kimlik sırasıyla atanır; aynı kayıtları
      gören herkes aynı rengi görür).
   2) Matris hücresi fiyatı kimin girdiğini Fiyat Defteri'nin son geçerli
      teklif olayından gösterir (geri alma olayı düşülür).
   3) Fiyat Masası ekibi (Moderatör yönetir): üye kişiler ekipteki herkesin
      fiyat taleplerini görür; "düzenleme" seviyesindeki üyeler fiyat da girer.
      Yetki kayıtlara yazılmaz, tek yerde (quotations-store) dinamik hesaplanır:
      üyelikten çıkarma anında geri alır, yeni talepler kendiliğinden kapsanır.
      Kayıt başına editör yetkisi ve sahiplik kuralları değişmez. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-pricing-team-'));
process.env.BUYER_LOG_SERVER_DATA_ROOT = path.join(tmpRoot, 'server-data');
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const E = require(path.join(ROOT, 'public', 'pricing-desk-engine.js'));
const store = require(path.join(ROOT, 'server', 'lib', 'quotations-store.js'));
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

const offer = (id, price, at, by, extra = {}) => ({ id, type: 'offer', price, at, by, byName: `Ad ${by}`, round: 1, ...extra });

test('fiyatı giren kişi son geçerli teklif olayından okunur; geri alma ve onay olayı sahibi değiştirmez', () => {
  const line = { id: 'l1', price: '9,40', history: [
    offer('e1', '9,80', '2026-11-29T08:00:00.000Z', 'ayse'),
    offer('e2', '9,40', '2026-11-29T08:05:00.000Z', 'mehmet'),
    { id: 'e3', type: 'approve', at: '2026-11-29T08:06:00.000Z', by: 'zeynep', byName: 'Ad zeynep', round: 1 },
  ] };
  assert.deepEqual(E.priceEnteredBy(line, { ownerId: 'o', createdAt: '2026-11-29T07:00:00.000Z' }), { by: 'mehmet', byName: 'Ad mehmet', at: '2026-11-29T08:05:00.000Z' });
  const undone = { ...line, price: '9,80', history: [...line.history, offer('e4', '9,80', '2026-11-29T08:07:00.000Z', 'zeynep', { source: 'undo' })] };
  assert.equal(E.priceEnteredBy(undone, {}).by, 'ayse');
  assert.equal(E.priceEnteredBy({ id: 'l2', price: '', history: [offer('e5', '9', '2026-11-29T08:00:00.000Z', 'ayse')] }, {}), null, 'boş fiyatta giren kişi gösterilmez');
  assert.equal(E.priceEnteredBy({ id: 'l3', price: '7', history: [] }, { ownerId: 'o', ownerName: 'Sahip', createdAt: '2026-11-29T07:00:00.000Z' }).by, 'o', 'defteri olmayan eski satır sahibine düşer');
});

test('ekip paleti sıradan bağımsız, sekiz kişiye kadar çakışmasız ve belirlenimcidir', () => {
  const requests = Array.from({ length: 8 }, (_, i) => ({ ownerId: `u${7 - i}`, editorIds: [`u${i}`] }));
  const a = E.teamPalette(requests), b = E.teamPalette([...requests].reverse());
  assert.deepEqual([...a.entries()], [...b.entries()]);
  assert.equal(new Set(a.values()).size, 8);
  assert.ok([...a.values()].every(n => Number.isInteger(n) && n >= 1 && n <= 8));
  assert.equal(E.teamPalette([...requests, { ownerId: 'u9', editorIds: [] }]).get('u9'), E.teamPalette([...requests, { ownerId: 'u9' }]).get('u9'));
  assert.equal(E.teamPalette([]).size, 0);
  assert.equal(E.initials('Ayşe Yılmaz'), 'AY');
  assert.equal(E.initials('mehmet'), 'ME');
  assert.equal(E.initials(''), '?');
});

const owner = { id: 'owner', role: 'user', displayName: 'Sahip' };
const other = { id: 'other', role: 'user', displayName: 'Diğer' };
const viewer = { id: 'viewer', role: 'user', displayName: 'İzleyici' };
const outsider = { id: 'outsider', role: 'user', displayName: 'Dışarıdan' };
const moderator = { id: 'mod', role: 'moderator', displayName: 'Moderatör' };
const VALID = ['owner', 'other', 'viewer', 'outsider', 'mod'];
const payload = (title = 'Talep') => ({ source: 'collection', note: title, manufacturers: [{ name: 'A' }], items: [{ id: `i-${title}`, modelKey: 'kol:1', model: 'M1', manufacturer: 'A', price: '' }] });
const visibleIds = profile => store.requestsForUser(profile, { canView: () => false }).requests.map(item => item.id);

test('ekibi yalnız Moderatör değiştirir; geçersiz kullanıcı ve seviye elenir', () => {
  assert.throws(() => store.setTeam(owner, { owner: 'edit' }, VALID), error => error.code === 'QUOTATION_TEAM_DENIED' && error.statusCode === 403);
  const team = store.setTeam(moderator, { owner: 'edit', other: 'edit', viewer: 'view', yok: 'edit', outsider: 'admin' }, VALID, store.loadTeam()._revision);
  assert.deepEqual(team.members, { other: 'edit', owner: 'edit', viewer: 'view' });
  assert.equal(team.updatedBy, 'mod');
  assert.deepEqual(store.loadTeam().members, team.members);
});

test('eşzamanlı ekip kaydı sessizce ezilmez; revizyonsuz kayıt reddedilir', () => {
  const rev = store.loadTeam()._revision;
  store.setTeam(moderator, { owner: 'edit' }, VALID, rev);
  assert.throws(() => store.setTeam(moderator, { other: 'edit' }, VALID, rev), error => error.code === 'QUOTATION_TEAM_CONFLICT' && error.statusCode === 409);
  assert.throws(() => store.setTeam(moderator, { other: 'edit' }, VALID), error => error.code === 'QUOTATION_TEAM_CONFLICT');
  assert.deepEqual(store.loadTeam().members, { owner: 'edit' });
});

test('okuma yolu eski yedeği geri yüklemez; asıl dosya okunamazsa kısa süre son geçerli ekip, sonra yetkisiz', async () => {
  const file = path.join(process.env.BUYER_LOG_SERVER_DATA_ROOT, 'quotation-team.json');
  store.setTeam(moderator, { owner: 'edit', other: 'edit' }, VALID, store.loadTeam()._revision);
  store.setTeam(moderator, { owner: 'edit' }, VALID, store.loadTeam()._revision);
  const request = store.createRequest(owner, payload('yedek'));
  // Yedekte "other" hâlâ üye (eski sürüm). Asıl dosya bozulursa okuma yedeğe düşmemeli.
  fs.writeFileSync(`${file}.bak`, JSON.stringify({ schemaVersion: 1, members: { owner: 'edit', other: 'edit' }, _revision: 1 }));
  fs.writeFileSync(file, '{bozuk');
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(store.canEdit(other, request), false, 'çıkarılmış üye yedekten geri gelmez');
  assert.equal(fs.readFileSync(file, 'utf8'), '{bozuk', 'okuma yolu dosyayı değiştirmez');
  // Kira içindeki Moderatör kaydı onarır.
  store.setTeam(moderator, { owner: 'edit' }, VALID, 1);
  assert.deepEqual(store.loadTeam().members, { owner: 'edit' });
});

test('nesne prototip adları ekip üyesi sayılmaz', () => {
  store.setTeam(moderator, { owner: 'edit' }, VALID, store.loadTeam()._revision);
  const request = store.createRequest(owner, payload('proto'));
  assert.equal(store.canEdit({ id: 'constructor', role: 'user' }, request), false);
  assert.equal(store.teamCanView({ id: 'toString', role: 'user' }, request), false);
  assert.equal(store.canEdit(other, { ...request, ownerId: 'constructor' }), false);
  store.setTeam(moderator, {}, VALID, store.loadTeam()._revision);
});

test('ekip yetkisi dinamiktir: düzenleme üyesi fiyat girer, görüntüleme üyesi yalnız görür, ekip dışı göremez; çıkarma anında geri alır', () => {
  store.setTeam(moderator, { owner: 'edit', other: 'edit', viewer: 'view' }, VALID, store.loadTeam()._revision);
  const request = store.createRequest(owner, payload('ekip'));
  assert.deepEqual(request.editorIds, [], 'yetki kayda yazılmaz');
  assert.equal(store.canEdit(other, request), true);
  assert.equal(store.canEdit(viewer, request), false);
  assert.equal(store.canEdit(outsider, request), false);
  assert.ok(visibleIds(other).includes(request.id));
  assert.ok(visibleIds(viewer).includes(request.id));
  assert.ok(!visibleIds(outsider).includes(request.id));
  const line = request.items[0];
  const patched = store.patchLine(other, request.id, line.id, { price: '3,40', source: 'matrix' });
  assert.equal(patched.changed, true);
  assert.throws(() => store.patchLine(viewer, request.id, line.id, { price: '1' }), error => error.code === 'QUOTATION_EDIT_DENIED');
  assert.equal(store.canManageAccess(other, request), false, 'ekip üyesi kayıt yetkilerini yönetemez');
  // Ekip dışı sahibin kaydı kapsam dışıdır.
  const foreign = store.createRequest(outsider, payload('dis'));
  assert.equal(store.canEdit(other, foreign), false);
  assert.ok(!visibleIds(other).includes(foreign.id));
  // Üyelikten çıkarma anında geri alır.
  store.setTeam(moderator, { owner: 'edit', viewer: 'view' }, VALID, store.loadTeam()._revision);
  assert.equal(store.canEdit(other, request), false);
  assert.ok(!visibleIds(other).includes(request.id));
  store.setTeam(moderator, {}, VALID, store.loadTeam()._revision);
  assert.ok(!visibleIds(viewer).includes(request.id));
});

test('eski toplu editör yolu kaldırıldı; yeni kayıt istemci editör listesini kabul etmez', () => {
  assert.equal(typeof store.addTeamEditors, 'undefined');
  const created = store.createRequest(owner, { ...payload('istemci'), editorIds: ['other'] }, { validUserIds: VALID });
  assert.deepEqual(created.editorIds, []);
});

test('arayüz sözleşmesi: sahip rozeti listede başta, hücrede giren kişi, ekip yetkisi rotası ve TR/EN metinler', () => {
  const q = read('public/quotations.js'), pd = read('public/pricing-desk.js'), server = read('server/server.js'), css = read('public/pricing-workspace.css'), pdCss = read('public/pricing-desk.css');
  assert.match(q, /quotationOwnerChip/);
  assert.ok(q.indexOf('quotationOwnerChip') < q.indexOf('quotationNavTitle">${qEsc(qWorkspaceMounted'), 'sahip rozeti başlıktan önce çizilir');
  assert.match(q, /data-q-team/);
  assert.match(q, /qLang\('Ekip Yetkisi','Team Access'\)/);
  assert.match(q, /\/api\/quotations\/team/);
  assert.doesNotMatch(q, /team-editors|qTeamEditorIds|lcw\.pricingDesk\.team\.v1/, 'sahip bazlı eski ekip yolu kalmadı');
  assert.match(q, /qLang\('Görüntüleme','View'\)/);
  assert.match(q, /qLang\('Düzenleme','Edit'\)/);
  assert.match(q, /function qTeamLevel\(/);
  // Moderatör yetki yönetimi: Koleksiyon sekmesi mevcut sahip adına izin yolunu kullanır.
  assert.match(q, /qApi\('\/api\/collection-permissions-admin'\)/);
  assert.match(q, /method:'PUT',body:JSON\.stringify\(\{level,ownerId\}\)/);
  assert.match(q, /method:'DELETE',body:JSON\.stringify\(\{ownerId\}\)/);
  assert.match(q, /openTeamAccess:qOpenTeamAccessModal/);
  assert.match(q, /editable&&initialTab==='collection'/, 'Koleksiyon sekmesi yalnız Moderatöre');
  const app = read('public/app-main.js');
  assert.match(app, /\$\{kolIsModerator\(\)\?`<div class="kolPermAdmin">/);
  assert.match(app, /window\.BL_QUOTATIONS\.openTeamAccess\('collection'\)/);
  assert.match(pd, /data-who="\$\{esc\(who\.initials\)\}"/);
  assert.match(pd, /E\.priceEnteredBy\(/);
  assert.match(server, /app\.put\('\/api\/quotations\/team', userAccess\.requireCapability\('QUOTATIONS\.VIEW'\)/);
  assert.doesNotMatch(server, /team-editors/);
  // Express ilk eşleşen rotayı çalıştırır: ekip rotası kayıt rotasından önce olmalı ('team' kayıt kimliği sayılmasın).
  assert.ok(server.indexOf("app.put('/api/quotations/team'") < server.indexOf("app.put('/api/quotations/:id'"), 'ekip rotası /:id rotasından önce');
  assert.match(server, /team: publicQuotationTeam\(\)/);
  assert.match(server, /return \{ members: team\.members, _revision: team\._revision \}/, 'istemciye yalnız üyeler ve revizyon');
  const shared = read('public/ui-components.css'), tokens = read('public/ui-tokens.css');
  // Görünüm ortak Manifest katmanında, tek token üzerinden; modül CSS yalnız yerleşim taşır.
  assert.match(tokens, /--ui-team-color:var\(--ui-text-muted\);/);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) assert.match(shared, new RegExp(`\\.blTeamColor\\[data-team-color="${n}"\\] \\{--ui-team-color:var\\(--ui-chart-${n}\\)`));
  assert.doesNotMatch(css + pdCss, /team-color[^;{}]*:|color:|font|background|box-shadow/i, 'modül CSS görünüm tanımlamaz');
  // Performans (L2): sınıfsız öznitelik seçicisi her öğede denetlenir; hücrede görünür
  // metin kutusu yerine fiyat altı çizgisi kullanılır, baş harf yalnız üzerine gelince açılır.
  assert.doesNotMatch(shared, /(^|[},\s])\[data-team-color/m, 'ekip rengi seçicisi sınıfa bağlı');
  assert.match(pdCss, /\.pdCell:hover \.pdCellOpt\[data-who\]::after[^{]*\{content:attr\(data-who\)/);
  assert.doesNotMatch(pd, /pdEnteredBy/, 'hücre başına ek düğüm yok');
  assert.match(shared, /td\.pdCell\.blTeamColor:not\(\.isDropped\) \.pdCellInput \{text-decoration:underline 3px var\(--ui-team-color\)/);
});

test('istemci qCanEditRequest ekip kuralında sunucu canEdit ile aynı kararı verir', () => {
  const vm = require('node:vm');
  const source = read('public/quotations.js');
  const slice = (from, to) => { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return source.slice(a, b); };
  const script = [
    "const qNorm=value=>String(value==null?'':value).trim();",
    'const qCurrentUserId=()=>qNorm(currentUser.id);',
    "const qIsModerator=()=>currentUser.role==='moderator';",
    // Koleksiyon izni bu testin kapsamı dışında (bkz. quotation-collection-access-private-v20261130).
    'const qCollectionAccess={};',
    slice('  function qTeamLevel(userId){', '  function qTeamEngine(){'),
    slice('  function qCanEditRequest(req){', '  function qCanManageAccess(req){'),
  ].join('\n');
  const members = { owner: 'edit', other: 'edit', viewer: 'view' };
  store.setTeam(moderator, members, VALID, store.loadTeam()._revision);
  const requests = [store.createRequest(owner, payload('p1')), store.createRequest(outsider, payload('p2')), store.createRequest(viewer, payload('p3'))];
  for (const user of [owner, other, viewer, outsider, moderator]) {
    const c = { currentUser: user, qTeam: { members } };
    vm.createContext(c); vm.runInContext(`var qTeam=this.qTeam;\n${script}\nthis.can=qCanEditRequest;`, c);
    for (const request of requests) assert.equal(c.can(request), store.canEdit(user, request), `${user.id} → ${request.ownerId}`);
  }
  store.setTeam(moderator, {}, VALID, store.loadTeam()._revision);
});
