'use strict';

/* FİYAT MASASI — EKİP ÇALIŞMASI (v2026-11-29).

   Dağınık lokasyonlarda 8 kişilik fiyatlama etkinliği için:
   1) Sol listede talebin sahibi öne çıkar; her kişi ekipte sabit bir renk alır
      (renk kayıtlarda görünen kişilerden kimlik sırasıyla atanır; aynı kayıtları
      gören herkes aynı rengi görür).
   2) Matris hücresi fiyatı kimin girdiğini Fiyat Defteri'nin son geçerli
      teklif olayından gösterir (geri alma olayı düşülür).
   3) Ekip yetkisi: sahibi tek işlemle kendi kayıtlarının tümüne aynı editörleri
      ekler; yeni açılan kayıt seçili ekibi doğrudan editör olarak alır. Yetki
      kuralı değişmez: yalnız sahibin kendi kayıtları, yalnız geçerli kullanıcılar. */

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
const moderator = { id: 'mod', role: 'moderator', displayName: 'Moderatör' };
const VALID = ['owner', 'other', 'mod', 'u1', 'u2', 'u3'];
const payload = (title = 'Talep') => ({ source: 'collection', note: title, manufacturers: [{ name: 'A' }], items: [{ id: `i-${title}`, modelKey: 'kol:1', model: 'M1', manufacturer: 'A', price: '' }] });

test('yeni kayıt seçili ekibi editör alır; sahip, geçersiz ve tekrarlı kimlik elenir; doğrulama listesi yoksa editör yazılmaz', () => {
  const created = store.createRequest(owner, { ...payload('yeni'), editorIds: ['u1', 'u1', 'owner', 'yok'] }, { validUserIds: VALID });
  assert.deepEqual(created.editorIds, ['u1']);
  const legacy = store.createRequest(owner, { ...payload('eski'), editorIds: ['u1'] });
  assert.deepEqual(legacy.editorIds, [], 'doğrulanmamış istemci listesi kabul edilmez');
});

test('ekip yetkisi yalnız sahibin kendi kayıtlarına tek kayıtla eklenir; mevcut editörler korunur', () => {
  const mine = store.createRequest(owner, payload('mine'));
  store.setEditors(owner, mine.id, ['u3'], VALID);
  const mine2 = store.createRequest(owner, payload('mine2'));
  const theirs = store.createRequest(other, payload('theirs'));
  const before = store.loadStore()._revision;
  const result = store.addTeamEditors(owner, ['u1', 'u2', 'owner', 'yok'], VALID);
  assert.equal(store.loadStore()._revision, before + 1, 'tek dosya yazımı');
  const find = id => store.loadStore().requests.find(item => item.id === id);
  assert.deepEqual(find(mine.id).editorIds.sort(), ['u1', 'u2', 'u3']);
  assert.deepEqual(find(mine2.id).editorIds.sort(), ['u1', 'u2']);
  assert.deepEqual(find(theirs.id).editorIds, [], 'başkasının kaydına dokunulmaz');
  assert.ok(result.updated >= 2);
  const again = store.addTeamEditors(owner, ['u1', 'u2'], VALID);
  assert.equal(again.updated, 0);
  assert.equal(store.loadStore()._revision, before + 1, 'değişiklik yoksa yazım yok');
  const modResult = store.addTeamEditors(moderator, ['u1'], VALID);
  assert.equal(modResult.updated, 0, 'Moderatör de yalnız kendi kayıtlarına toplu ekler');
  assert.deepEqual(find(theirs.id).editorIds, []);
});

test('arayüz sözleşmesi: sahip rozeti listede başta, hücrede giren kişi, ekip yetkisi rotası ve TR/EN metinler', () => {
  const q = read('public/quotations.js'), pd = read('public/pricing-desk.js'), server = read('server/server.js'), css = read('public/pricing-workspace.css'), pdCss = read('public/pricing-desk.css');
  assert.match(q, /quotationOwnerChip/);
  assert.ok(q.indexOf('quotationOwnerChip') < q.indexOf('quotationNavTitle">${qEsc(qWorkspaceMounted'), 'sahip rozeti başlıktan önce çizilir');
  assert.match(q, /data-q-team-editors/);
  assert.match(q, /qLang\('Ekip Yetkisi','Team Access'\)/);
  assert.match(q, /\/api\/quotations\/team-editors/);
  assert.match(q, /editorIds:qTeamEditorIds\(\)/);
  assert.match(pd, /data-who="\$\{esc\(who\.initials\)\}"/);
  assert.match(pd, /E\.priceEnteredBy\(/);
  assert.match(server, /app\.post\('\/api\/quotations\/team-editors', userAccess\.requireCapability\('QUOTATIONS\.EDIT'\)/);
  assert.match(server, /quotationStore\.createRequest\(req\.currentUser, req\.body \|\| \{\}, \{ validUserIds/);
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
