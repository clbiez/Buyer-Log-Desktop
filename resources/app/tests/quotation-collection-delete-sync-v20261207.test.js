'use strict';

/* KOLEKSİYON SİLME ↔ FİYAT MASASI (v2026-12-07, ürün sahibi kararı): Koleksiyon'da silinen model Fiyat
   Masası'ndan da kalkar; Koleksiyon kutusundan (ya da Geri Al ile) geri gelince orada da geri gelir.
   Fiyat Masası'nda elle silinen satır Koleksiyon geri yüklemesiyle dirilmez. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.BUYER_LOG_SERVER_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-quotation-collection-sync-'));
const store = require('../server/lib/quotations-store');

test.after(() => fs.rmSync(process.env.BUYER_LOG_SERVER_DATA_ROOT, { recursive: true, force: true }));

const owner = { id: 'owner', role: 'buyer', displayName: 'Owner' };
const other = { id: 'other', role: 'buyer', displayName: 'Other' };
const stranger = { id: 'stranger', role: 'buyer' };
const line = (rowId, modelKey, manufacturer, extra = {}) => ({ rowId, modelKey, modelCode: modelKey.toUpperCase(), plmId: `PLM-${modelKey}`, manufacturer, price: '4,85', ...extra });
const row = (id, modelKey, extra = {}) => ({ id, modelKod: modelKey.toUpperCase(), plmId: `PLM-${modelKey}`, ...extra });
const find = id => store.loadStore().requests.find(request => request.id === id);
const live = id => find(id).items.filter(item => !item.removed).map(item => item.modelKey).sort();
const visible = (profile, id) => store.requestsForUser(profile).requests.find(request => request.id === id);

test('Koleksiyon satırı silinince bağlı teklif satırları kalkar; geri yüklenince geri gelir (açık ve kapalı talepler)', () => {
  const open = store.createRequest(owner, { source: 'collection', items: [line(1, 'm1', 'A'), line(1, 'm1', 'B'), line(2, 'm2', 'A')] });
  const closed = store.createRequest(owner, { source: 'collection', items: [line(1, 'm1', 'C')] });
  store.setStatus(owner, closed.id, 'closed');

  const removed = store.setCollectionRowsRemoved(owner, [{ ownerId: 'owner', rows: [row(1, 'm1')] }], true);
  assert.equal(removed.changed, 2);
  assert.equal(removed.lines, 3);
  assert.deepEqual(live(open.id), ['m2']);
  assert.deepEqual(live(closed.id), []);
  const event = find(open.id).items.find(item => item.modelKey === 'm1').history.at(-1);
  assert.equal(event.type, 'remove');
  assert.equal(event.source, 'collection', 'defter olayı Koleksiyon kaynaklı');

  const restored = store.setCollectionRowsRemoved(owner, [{ ownerId: 'owner', rows: [row(1, 'm1')] }], false);
  assert.equal(restored.lines, 3);
  assert.deepEqual(live(open.id), ['m1', 'm1', 'm2']);
  assert.equal(find(open.id).items.find(item => item.modelKey === 'm1' && item.manufacturer === 'A').price, '4,85', 'fiyat ve defter korunur');
});

test('Fiyat Masası\'nda elle silinen satır Koleksiyon geri yüklemesiyle dirilmez', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [line(5, 'm5', 'A'), line(5, 'm5', 'B')] });
  const manual = find(request.id).items.find(item => item.manufacturer === 'B');
  store.setLinesRemoved(owner, request.id, [manual.id], true);
  store.setCollectionRowsRemoved(owner, [{ ownerId: 'owner', rows: [row(5, 'm5')] }], true);
  store.setCollectionRowsRemoved(owner, [{ ownerId: 'owner', rows: [row(5, 'm5')] }], false);
  const items = find(request.id).items;
  assert.equal(items.find(item => item.manufacturer === 'A').removed, false);
  assert.equal(items.find(item => item.manufacturer === 'B').removed, true);
});

test('eşleme talep sahibine bağlıdır; çelişen bağ ve kopya satır etkilenmez; rowId taşımayan eski satır sipariş koduyla bulunur', () => {
  const mine = store.createRequest(owner, { source: 'collection', items: [line(7, 'm7', 'A')] });
  const theirs = store.createRequest(other, { source: 'collection', items: [line(7, 'x7', 'A')] });
  // rowId 7 başka bir modele verilmiş (PLM ve model kodu birlikte farklı): bağ kullanılmaz.
  const stale = store.createRequest(owner, { source: 'collection', items: [line(8, 'zz', 'A')] });
  const legacy = store.createRequest(owner, { source: 'collection', items: [line(null, 'm9', 'A', { orderCode: '12345' })] });
  const cp = store.createRequest(owner, { source: 'cp', items: [line(7, 'm7', 'A')] });

  store.setCollectionRowsRemoved(owner, [{ ownerId: 'owner', rows: [row(7, 'm7'), row(8, 'other-model'), row(99, 'm9', { orderCode: '12345' })] }], true);
  assert.deepEqual(live(mine.id), []);
  assert.deepEqual(live(theirs.id), ['x7'], 'başka sahibin aynı numaralı satırı');
  assert.deepEqual(live(stale.id), ['zz'], 'çelişen bağ');
  assert.deepEqual(live(legacy.id), [], 'sipariş koduyla eşleşen eski satır');
  assert.deepEqual(live(cp.id), ['m7'], 'CP kaynaklı talep Koleksiyon satırına bağlı değildir');
});

test('üreticisiz bekleyen model kenara alınır ve geri gelir; yeniden eklendiyse ikinci kopya açılmaz', () => {
  const request = store.createRequest(owner, { source: 'collection', models: [{ modelKey: 'p1', rowId: 11, modelCode: 'P1', plmId: 'PLM-p1' }, { modelKey: 'p2', rowId: 12, modelCode: 'P2', plmId: 'PLM-p2' }] });
  store.setCollectionRowsRemoved(owner, [{ ownerId: 'owner', rows: [row(11, 'p1'), row(12, 'p2')] }], true);
  assert.deepEqual(find(request.id).models, []);
  assert.deepEqual(find(request.id).collectionRemovedModels.map(model => model.modelKey).sort(), ['p1', 'p2']);
  // Tam kayıt (PUT) kenara alınanları silmez.
  store.updateRequest(owner, request.id, { ...find(request.id), collectionRemovedModels: [] });
  assert.equal(find(request.id).collectionRemovedModels.length, 2);
  // p2 bu arada yeniden eklendi.
  store.updateRequest(owner, request.id, { ...find(request.id), models: [{ modelKey: 'p2', rowId: 12, modelCode: 'P2', plmId: 'PLM-p2' }] });
  store.setCollectionRowsRemoved(owner, [{ ownerId: 'owner', rows: [row(11, 'p1'), row(12, 'p2')] }], false);
  assert.deepEqual(find(request.id).models.map(model => model.modelKey).sort(), ['p1', 'p2']);
  assert.deepEqual(find(request.id).collectionRemovedModels, []);
});

test('yetki: düzenleyemediği talep değişmez ve sayılır; ortak çalışma alanı tüm sahipleri kapsar; geçersiz girdi 400', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [line(21, 'm21', 'A')] });
  const result = store.setCollectionRowsRemoved(stranger, [{ ownerId: 'owner', rows: [row(21, 'm21')] }], true);
  assert.equal(result.denied, 1);
  assert.deepEqual(live(request.id), ['m21']);
  const shared = store.createRequest(other, { source: 'collection', items: [line(22, 'm22', 'A')] });
  const moderator = { id: 'mod', role: 'moderator' };
  store.setCollectionRowsRemoved(moderator, [{ anyOwner: true, rows: [row(22, 'm22')] }], true);
  assert.deepEqual(live(shared.id), []);
  assert.ok(!visible(other, shared.id).items.some(item => item.modelKey === 'm22' && !item.removed));
  assert.throws(() => store.setCollectionRowsRemoved(owner, [], true), error => error.statusCode === 400);
});

test('istemci sözleşmesi: Koleksiyon silme, kutudan geri yükleme ve Geri Al/İleri Al Fiyat Masası\'nı eşitler (TR/EN)', () => {
  const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
  const Q = fs.readFileSync(path.join(__dirname, '..', 'public', 'quotations.js'), 'utf8');
  const fn = name => { const a = APP.indexOf(`function ${name}(`); const b = APP.indexOf('\n}\n', a); assert.ok(a >= 0 && b > a, name); return APP.slice(a, b); };
  assert.match(fn('deleteKolSelectedRows'), /saveKolRows\(\); renderKol\(\);\n    kolSyncPricingDeskRows\(removedRows,true\);/);
  assert.match(APP, /kolSyncPricingDeskRows\(restored\.map\(entry=>\(\{\.\.\.\(entry\.row\|\|\{\}\),id:entry\.row&&entry\.row\.id!=null\?entry\.row\.id:entry\.rowId\}\)\),false\);/);
  assert.match(fn('kolUndoLocal'), /kolSyncPricingDeskDiff\(rowsBeforeUndo\);/);
  assert.match(fn('kolRedoLocal'), /kolSyncPricingDeskDiff\(rowsBeforeRedo\);/);
  assert.match(fn('kolPricingDeskRowGroups'), /id:row\._collectionSourceId\?\?row\.id/);
  assert.match(Q, /qApi\('\/api\/quotations\/collection-rows',\{method:'POST'/);
  assert.match(Q, /syncCollectionRows:qSyncCollectionRows/);
  assert.match(Q, /Silinen modeller Fiyat Masası'ndan da kaldırıldı/);
  assert.match(Q, /The deleted models were also removed from the Pricing Desk/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf8');
  assert.match(server, /app\.post\('\/api\/quotations\/collection-rows', userAccess\.requireCapability\('QUOTATIONS\.EDIT'\)/);
  assert.match(server, /result\.requests\.filter\(request => quotationVisibility\.visibleTo\(req\.currentUser, request\)\)/);
});
