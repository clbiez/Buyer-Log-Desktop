'use strict';
/* Fiyat Masası — modeli fiyat talebinden silme (v2026-12-02).

   Teklif satırları tasarım gereği yalnız eklenir: çok kullanıcılı birleşim (mergeRequestCopies),
   Shared Hub çoğaltması ve tam kayıt (PUT, keepConcurrentLines) bir satırın kaybolmasını başka
   cihazın eklemesi sayıp geri getirir. Bu yüzden silme, satırın defter olayıyla ilerleyen
   `removed` durumudur (drop gibi): cihazlar arasında yakınsar, Geri Al ile geri alınır. Silme
   işaretini yalnız özel uç nokta (setLinesRemoved) değiştirir; tam kayıt — eski sürüm istemcininki
   dahil — silinmiş satırı geri getiremez. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ROOT = path.join(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-model-removal-'));
process.env.BUYER_LOG_SERVER_DATA_ROOT = path.join(tmpRoot, 'server-data');
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
const store = require(path.join(ROOT, 'server', 'lib', 'quotations-store.js'));
const ledger = require(path.join(ROOT, 'server', 'lib', 'quotation-ledger.js'));

const owner = { id: 'owner', role: 'user', displayName: 'Owner' }, stranger = { id: 'stranger', role: 'user', displayName: 'Stranger' };
function create() {
  const items = [];
  for (const m of [1, 2]) for (const mfr of ['A', 'B']) items.push({ id: `l${m}${mfr}`, modelKey: `kol:${m}`, rowId: m, modelCode: `M-${m}`, manufacturer: mfr, price: mfr === 'A' ? '3,00' : '', approved: false, dropped: false });
  return store.createRequest(owner, { source: 'collection', manufacturers: [{ name: 'A' }, { name: 'B' }], items });
}
const fresh = id => store.loadStore().requests.find(req => req.id === id);
const line = (req, id) => req.items.find(item => item.id === id);

test('modelin satırları silinir: removed işareti, defter olayı ve revizyon', () => {
  const req = create();
  const result = store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], true);
  assert.equal(result.changed, true);
  const saved = fresh(req.id);
  for (const id of ['l1A', 'l1B']) {
    assert.equal(line(saved, id).removed, true);
    assert.ok(line(saved, id).history.some(event => event.type === 'remove'), 'silme defterde iz bırakır');
  }
  assert.equal(line(saved, 'l1A').price, '3,00', 'fiyat defterde/satırda korunur (geri alınabilir)');
  assert.equal(line(saved, 'l2A').removed, false, 'diğer model etkilenmez');
  assert.equal(store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], true).changed, false, 'tekrar silmek değişiklik değildir');
});

test('geri alma satırları geri getirir; olay defterde', () => {
  const req = create();store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], true);
  store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], false);
  const saved = fresh(req.id);
  assert.equal(line(saved, 'l1A').removed, false);assert.ok(line(saved, 'l1A').history.some(event => event.type === 'restore'));
  assert.equal(line(saved, 'l1A').price, '3,00');
});

test('yetkisiz kullanıcı silemez; bilinmeyen satır ya da boş liste reddedilir', () => {
  const req = create();
  assert.throws(() => store.setLinesRemoved(stranger, req.id, ['l1A'], true), error => error.statusCode === 403);
  assert.throws(() => store.setLinesRemoved(owner, req.id, ['yok'], true), error => error.statusCode === 400);
  assert.throws(() => store.setLinesRemoved(owner, req.id, [], true), error => error.statusCode === 400);
  assert.equal(store.setLinesRemoved(owner, 'missing', ['l1A'], true), null);
});

test('tam kayıt (yeni istemci satırı göndermez, eski istemci removed alanını bilmez) silinmiş satırı geri getirmez', () => {
  const req = create();store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], true);
  const current = fresh(req.id);
  // Yeni istemci: silinmiş satırlar listede yok.
  store.updateRequest(owner, req.id, { ...current, note: 'a', items: current.items.filter(item => !item.removed) });
  assert.equal(line(fresh(req.id), 'l1A').removed, true);
  // Eski istemci: satırı removed alanı olmadan (ve fiyat değiştirerek) gönderir.
  const old = fresh(req.id);
  store.updateRequest(owner, req.id, { ...old, note: 'b', items: old.items.map(({ removed, ...item }) => item.id === 'l1A' ? { ...item, price: '9,00' } : item) });
  const saved = fresh(req.id);
  assert.equal(line(saved, 'l1A').removed, true, 'eski istemcinin tam kaydı silme işaretini sıfırlamaz');
});

test('silinen modelin aynı üreticiyle yeniden eklenmesi kabul edilir (silinmiş hücre "dolu" sayılmaz)', () => {
  const req = create();store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], true);
  const current = fresh(req.id);
  const items = [...current.items.filter(item => !item.removed), { id: 'l1A-new', modelKey: 'kol:1', rowId: 1, modelCode: 'M-1', manufacturer: 'A', price: '', approved: false, dropped: false }];
  store.updateRequest(owner, req.id, { ...current, items });
  assert.ok(fresh(req.id).items.some(item => item.id === 'l1A-new' && !item.removed), 'yeni satır düşürülmez');
});

test('geri getirilen onaylı satır, bu arada onaylanmış başka satırla model başına iki onay bırakmaz', () => {
  const req = create();
  store.patchLine(owner, req.id, 'l1A', { approved: true });
  store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], true);
  const current = fresh(req.id);
  store.updateRequest(owner, req.id, { ...current, items: [...current.items.filter(item => !item.removed), { id: 'l1C', modelKey: 'kol:1', rowId: 1, modelCode: 'M-1', manufacturer: 'A', price: '2,50', approved: false, dropped: false }] });
  store.patchLine(owner, req.id, 'l1C', { approved: true });
  store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], false);
  const approved = fresh(req.id).items.filter(item => item.modelKey === 'kol:1' && item.approved && !item.removed);
  assert.equal(approved.length, 1);assert.equal(approved[0].id, 'l1C', 'sonradan verilen onay korunur');
});

test('kopyalar birleşirken silme ve geri alma yakınsar; eşit damgada silme kazanır', () => {
  const base = store.normalizeRequest({ id: 'q-merge', source: 'collection', ownerId: owner.id, updatedAt: '2026-12-02T08:00:00.000Z', manufacturers: [{ name: 'A' }],
    items: [{ id: 'x', modelKey: 'kol:1', manufacturer: 'A', price: '3', rev: 1, updatedAt: '2026-12-02T08:00:00.000Z', history: [] }] });
  const removed = ledger.applyLineChange(base.items[0], { removed: true }, owner, { at: '2026-12-02T09:00:00.000Z' }).line;
  const a = { ...base, updatedAt: '2026-12-02T09:00:00.000Z', items: [removed] }, b = base;
  assert.equal(ledger.mergeRequestCopies(a, b).items[0].removed, true);assert.equal(ledger.mergeRequestCopies(b, a).items[0].removed, true, 'sıradan bağımsız');
  const restored = ledger.applyLineChange(removed, { removed: false }, owner, { at: '2026-12-02T10:00:00.000Z' }).line;
  assert.equal(ledger.mergeRequestCopies({ ...a, items: [removed] }, { ...a, updatedAt: '2026-12-02T10:00:00.000Z', items: [restored] }).items[0].removed, false, 'sonraki geri alma kazanır');
  // Eski sürüm sunucu alanı bilmez: aynı damgalı kopyada removed yoktur → silme korunur.
  const oldCopy = { ...a, items: [{ ...removed, removed: undefined }] };
  assert.equal(ledger.mergeRequestCopies(a, oldCopy).items[0].removed, true);assert.equal(ledger.mergeRequestCopies(oldCopy, a).items[0].removed, true);
});

/* ---------- Bağımsız inceleme bulguları (v2026-12-02) ---------- */
test('talep birleştirme: etkin satır silinmiş satıra gömülmez, silinmiş satırın onayı etkin satıra taşınmaz', () => {
  const target = create(), source = create();
  store.setLinesRemoved(owner, target.id, ['l1A', 'l1B'], true);                 // hedefte model silinmiş
  store.patchLine(owner, source.id, 'l1A', { approved: true });                  // kaynakta aynı model onaylı
  store.patchLine(owner, source.id, 'l2A', { approved: true });
  store.setLinesRemoved(owner, source.id, ['l2A', 'l2B'], true);                 // kaynakta 2. model silinmiş (onaylıyken)
  store.mergeRequests(owner, source.id, target.id);
  const merged = fresh(target.id), active = merged.items.filter(item => !item.removed);
  const m1 = active.filter(item => item.modelKey === 'kol:1');
  assert.ok(m1.some(item => item.manufacturer === 'A' && item.approved && item.price === '3,00'), 'kaynağın etkin onaylı fiyatı görünür kalır');
  const m2 = active.filter(item => item.modelKey === 'kol:2');
  assert.equal(m2.some(item => item.approved), false, 'silinmiş satırın onayı etkin satıra geçmez');
  assert.ok(merged.items.some(item => item.removed), 'silinmiş satırlar geçmişleriyle durur');
});

test('silinmiş satır eski üretici adını "kullanmaz": yeniden adlandırma hayalet sütun bırakmaz', () => {
  const req = create();store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], true);
  const current = fresh(req.id);
  store.updateRequest(owner, req.id, { ...current, manufacturers: [{ name: 'A2' }, { name: 'B' }], items: current.items.filter(item => !item.removed).map(item => item.manufacturer === 'A' ? { ...item, manufacturer: 'A2' } : item) });
  assert.deepEqual(fresh(req.id).manufacturers.map(item => item.name).sort(), ['A2', 'B']);
  store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], false);
  assert.ok(fresh(req.id).manufacturers.some(item => item.name === 'A'), 'geri gelen satırın üreticisi listeye döner (satır görünmez kalmaz)');
});

test('model yeniden eklendikten sonra geri alma hücrede ikinci etkin satır açmaz; kayıtlar arası onay birbirini etkilemez', () => {
  const req = create();store.patchLine(owner, req.id, 'l1A', { approved: true });
  store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], true);
  const current = fresh(req.id);
  store.updateRequest(owner, req.id, { ...current, items: [...current.items.filter(item => !item.removed), { id: 'l1A-new', modelKey: 'kol:1', rowId: 1, modelCode: 'M-1', manufacturer: 'A', price: '', approved: false, dropped: false }] });
  const result = store.setLinesRemoved(owner, req.id, ['l1A', 'l1B'], false);
  assert.deepEqual(result.skipped, ['l1A'], 'dolu hücredeki eski satır silinmiş kalır');
  const cell = fresh(req.id).items.filter(item => item.modelKey === 'kol:1' && item.manufacturer === 'A' && !item.removed);
  assert.equal(cell.length, 1);
  // v2026-12-02 (kullanıcı kararı): kayıtlar arası onay birbirini etkilemez; eski kayıt geçmiş olarak aynen kalır.
  const a = create(), b = create();
  store.patchLine(owner, a.id, 'l2A', { approved: true });store.setLinesRemoved(owner, a.id, ['l2A', 'l2B'], true);
  store.patchLine(owner, b.id, 'l2A', { approved: true });
  store.setLinesRemoved(owner, a.id, ['l2A', 'l2B'], false);
  assert.equal(line(fresh(a.id), 'l2A').approved, true, 'geri gelen satır kendi kaydındaki onayını korur');assert.equal(line(fresh(b.id), 'l2A').approved, true);
});

test('çoğaltma birleşimi: silinmiş satır, yeniden eklenen boş etkin satırı fazlalık saydırıp düşürmez', () => {
  const base = { id: 'q-r', source: 'collection', ownerId: owner.id, updatedAt: '2026-12-02T09:00:00.000Z', manufacturers: [{ name: 'A' }, { name: 'B' }],
    items: [{ id: 'old', modelKey: 'kol:1', manufacturer: 'A', price: '3', removed: true, rev: 2, updatedAt: '2026-12-02T09:00:00.000Z', history: [{ id: 'e1', type: 'remove', at: '2026-12-02T09:00:00.000Z', by: 'owner' }] }] };
  const a = { ...base, updatedAt: '2026-12-02T10:00:00.000Z', items: [...base.items, { id: 'newA', modelKey: 'kol:1', manufacturer: 'A', price: '', rev: 0, history: [] }] };
  const b = { ...base, updatedAt: '2026-12-02T10:01:00.000Z', items: [...base.items, { id: 'b', modelKey: 'kol:1', manufacturer: 'B', price: '', rev: 0, history: [] }] };
  for (const merged of [ledger.mergeRequestCopies(a, b), ledger.mergeRequestCopies(b, a)]) {
    assert.ok(merged.items.some(item => item.id === 'newA'), 'yeniden eklenen etkin satır kalır');
    assert.ok(merged.items.some(item => item.id === 'old' && item.removed), 'silinmiş satır geçmişiyle kalır');
  }
});

/* ---------- Güncel kayıt kuralı (v2026-12-02, kullanıcı kararı): eski kayıt geçmiş olarak aynen kalır ---------- */
test('yeni kayıtta onay vermek eski kayıttaki onayı kaldırmaz (model başına tek onay yalnız aynı kayıt içinde)', () => {
  const old = create(), fresh2 = create();
  store.patchLine(owner, old.id, 'l1A', { approved: true });
  store.patchLine(owner, fresh2.id, 'l1A', { approved: true });
  assert.equal(line(fresh(old.id), 'l1A').approved, true, 'eski kayıt değişmez');
  assert.equal(line(fresh(fresh2.id), 'l1A').approved, true);
  // Aynı kayıt içinde tek onay sürer.
  store.patchLine(owner, fresh2.id, 'l1B', { price: '2,90' });store.patchLine(owner, fresh2.id, 'l1B', { approved: true });
  assert.equal(line(fresh(fresh2.id), 'l1A').approved, false);
  // LCW AI / Office yolu (approveLine) da aynı kural.
  const third = create();store.approveLine(owner, third.id, 'l1A', true);
  assert.equal(line(fresh(fresh2.id), 'l1B').approved, true, 'başka kayıttaki onay korunur');
});
test('taşınan önceki teklif işareti (carriedFrom) saklanır ve doğrulanır', () => {
  const req = store.createRequest(owner, { source: 'collection', manufacturers: [{ name: 'A' }], items: [{ id: 'c1', modelKey: 'kol:1', rowId: 1, manufacturer: 'A', price: '3,00', carriedFrom: { requestId: 'q-old', lineId: 'x', price: '3,00', at: '2026-11-01T00:00:00.000Z', source: 'quotation', extra: 'drop' } }] });
  assert.deepEqual(line(fresh(req.id), 'c1').carriedFrom, { requestId: 'q-old', lineId: 'x', price: '3,00', at: '2026-11-01T00:00:00.000Z', source: 'quotation' });
  const bad = store.createRequest(owner, { source: 'collection', manufacturers: [{ name: 'A' }], items: [{ id: 'c2', modelKey: 'kol:1', rowId: 1, manufacturer: 'A', price: '', carriedFrom: 'x' }] });
  assert.equal(line(fresh(bad.id), 'c2').carriedFrom, null);
});
