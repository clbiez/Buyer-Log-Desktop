'use strict';

/* FİYAT MASASI ÇÖP KUTUSU (v2026-12-06, kullanıcı kararı): silinen fiyat talepleri
   90 gün Çöp Kutusu'nda listelenir ve EKSİKSİZ geri yüklenir. Silme yalnız silen
   kullanıcının görünümünü etkiler; kayıt depoda bütün kalır, bu yüzden silindikten
   sonra başka kullanıcının yaptığı değişiklik de geri yüklenen kayıtta bulunur. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.BUYER_LOG_SERVER_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-quotation-trash-'));
const store = require('../server/lib/quotations-store');

test.after(() => fs.rmSync(process.env.BUYER_LOG_SERVER_DATA_ROOT, { recursive: true, force: true }));

const owner = { id: 'owner', role: 'buyer', displayName: 'Owner' };
const editor = { id: 'editor', role: 'buyer' };
const DAY = 24 * 60 * 60 * 1000;
const line = (modelKey, manufacturer, extra = {}) => ({ modelKey, modelCode: modelKey.toUpperCase(), manufacturer, price: '4,85', ...extra });
const visibleIds = profile => store.requestsForUser(profile).requests.map(request => request.id);

test('silinen talep Çöp Kutusu\'nda özetiyle 90 gün listelenir, aktif listeden çıkar', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [line('m1', 'Üretici A'), line('m1', 'Üretici B'), line('m2', 'Üretici A')], models: [{ modelKey: 'm3', modelCode: 'M3' }] });
  assert.ok(store.hideRequest(owner, request.id));
  assert.ok(!visibleIds(owner).includes(request.id));

  const trash = store.trashForUser(owner);
  assert.equal(trash.retentionDays, 90);
  const entry = trash.entries.find(item => item.id === request.id);
  assert.ok(entry, 'silinen kayıt kutuda');
  assert.equal(entry.modelCount, 3);
  assert.equal(entry.manufacturerCount, 2);
  assert.deepEqual(entry.modelLabels, ['M1', 'M2', 'M3']);
  assert.equal(Date.parse(entry.expiresAt) - Date.parse(entry.deletedAt), 90 * DAY);
  assert.ok(!('items' in entry), 'liste ağır satır verisi taşımaz');

  // 89. gün hâlâ kutuda, 91. gün düşer.
  const deletedAt = Date.parse(entry.deletedAt);
  assert.ok(store.trashForUser(owner, { at: deletedAt + 89 * DAY }).entries.some(item => item.id === request.id));
  assert.ok(!store.trashForUser(owner, { at: deletedAt + 91 * DAY }).entries.some(item => item.id === request.id));
});

test('geri yükleme silme sonrası değişiklikler dahil kaydı eksiksiz döndürür', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [line('m1', 'Üretici A'), line('m2', 'Üretici B')], note: 'Sezon notu' });
  store.setEditors(owner, request.id, ['editor'], ['owner', 'editor']);
  store.hideRequest(owner, request.id);

  // Silindikten sonra düzenleyici fiyat girer ve onaylar: değişiklik kayda işlemeye devam eder.
  const target = store.loadStore().requests.find(item => item.id === request.id);
  const lineId = target.items[0].id;
  store.patchLine(editor, request.id, lineId, { price: '5,10', approved: true });
  assert.ok(visibleIds(editor).includes(request.id), 'silme diğer kullanıcıyı etkilemez');

  const restored = store.restoreRequest(owner, request.id);
  const current = store.loadStore().requests.find(item => item.id === request.id);
  assert.deepEqual(restored, current, 'geri yüklenen kayıt depodaki tam kayıttır');
  assert.equal(restored.items.length, 2);
  assert.equal(restored.note, 'Sezon notu');
  const restoredLine = restored.items.find(item => item.id === lineId);
  assert.equal(restoredLine.price, '5,10');
  assert.equal(restoredLine.approved, true);
  assert.ok(restoredLine.history.length >= 1, 'fiyat defteri korunur');
  assert.ok(visibleIds(owner).includes(request.id));
  assert.ok(!store.trashForUser(owner).entries.some(item => item.id === request.id), 'kutudan çıkar');
});

test('90 gün dolan kayıt geri yüklenmez (410) ve gizli kalır; asıl kayıt silinmez', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [line('m9', 'Üretici A')] });
  store.hideRequest(owner, request.id);
  const deletedAt = Date.parse(store.trashForUser(owner).entries.find(item => item.id === request.id).deletedAt);
  assert.throws(() => store.restoreRequest(owner, request.id, { at: deletedAt + 91 * DAY }), error => error.code === 'QUOTATION_TRASH_EXPIRED' && error.statusCode === 410);
  assert.ok(!visibleIds(owner).includes(request.id));
  assert.ok(store.loadStore().requests.some(item => item.id === request.id), 'diğer kullanıcıların verisi korunur');
  // Süre içinde aynı kayıt geri yüklenebilir.
  assert.equal(store.restoreRequest(owner, request.id, { at: deletedAt + 89 * DAY }).id, request.id);
});

test('Çöp Kutusu kişiseldir ve görüntüleme yetkisine bağlıdır', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [line('m5', 'Üretici A')] });
  store.hideRequest(owner, request.id);
  assert.ok(!store.trashForUser(editor).entries.some(item => item.id === request.id), 'başka kullanıcının kutusunda görünmez');
  const stranger = { id: 'stranger', role: 'buyer' };
  const other = store.createRequest(owner, { source: 'collection', items: [line('m6', 'Üretici A')] });
  store.hideRequest(stranger, other.id);
  assert.ok(!store.trashForUser(stranger, { canView: () => false }).entries.some(item => item.id === other.id), 'yetkisi kalkan kayıt listelenmez');
  assert.ok(store.trashForUser(stranger, { canView: () => true }).entries.some(item => item.id === other.id));
});

test('istemci: silme Çöp Kutusu\'na taşır, geri yükleme Koleksiyon projeksiyonunu yeniden kurar (TR/EN)', () => {
  const Q = fs.readFileSync(path.join(__dirname, '..', 'public', 'quotations.js'), 'utf8');
  const block = (start, end) => { const a = Q.indexOf(start); const b = Q.indexOf(end, a + start.length); assert.ok(a >= 0 && b > a, start); return Q.slice(a, b); };
  assert.match(Q, /const Q_TRASH_DAYS=90;/);
  const remove = block('async function qDeleteRequest(req){', 'function qPricingEngine');
  assert.match(remove, /Çöp Kutusu/);
  assert.match(remove, /Trash/);
  const restore = block('async function qRestoreFromTrash(id){', 'function qOpenQuotationTrash');
  assert.match(restore, /\/restore`,\{method:'POST'\}/);
  assert.match(restore, /qReplaceRequest\(data\.request\)/);
  assert.match(restore, /qReconcileCollectionAfterRequestRestore\(restored\)/);
  assert.match(restore, /qRefreshCollection\(\)/);
  const modal = block('function qOpenQuotationTrash(){', 'function qPricingEngine');
  assert.match(modal, /qApi\('\/api\/quotations\/trash'\)/);
  assert.match(modal, /qLang\('Çöp Kutusu','Trash'\)/);
  assert.match(Q, /data-q-trash/);
  assert.match(Q, /querySelector\('\[data-q-trash\]'\)\?\.addEventListener\('click',\(\)=>qOpenQuotationTrash\(\)\)/);
  const core = block('function qReconcileCollectionForRequest(request,restored){', 'function qRefreshCollection');
  assert.match(core, /latestApproved\.request\.id===request\.id/);
});

test('sunucu: Çöp Kutusu ucu kişisel görünürlük yetkisiyle okunur', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf8');
  assert.match(server, /app\.get\('\/api\/quotations\/trash', userAccess\.requireCapability\('QUOTATIONS\.DELETE'\)/);
  assert.match(server, /quotationStore\.trashForUser\(req\.currentUser, \{ canView: request => quotationVisibility\.visibleTo\(req\.currentUser, request\) \}\)/);
});
