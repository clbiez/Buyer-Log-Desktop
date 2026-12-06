'use strict';

/* FİYAT TALEBİ BİRLEŞİMİ = OLAYLARIN ARDIŞIK UYGULANMASI (v2026-12-06).

   10 cihaz / 10 kullanıcı / tek Shared Hub E2E (scripts/sync-e2e/pricing-10-devices.cjs)
   bulguları; RED ile kanıtlanan kök nedenler:
   B1) Ortak satırın fiyat/onay/drop/silme alanlarının hepsi satır updatedAt'i yeni olan kopyadan
       geliyordu. Bayat kopyada verilen onay ya da yapılan model silme, başka cihazda daha sonra
       kabul edilmiş fiyatı eski değere (silmede boşa) döndürüyordu; fiyat yalnız defterde kalıyordu.
   B2) Model başına tek onay yalnız yazım anındaki yerel depoda uygulanıyordu: iki cihazda aynı
       modelin farklı üreticisine verilen onaylar birleşimde ikisi de onaylı kalıyordu.
   B8) İki cihazın aynı üreticiyi eşzamanlı ekleyip fiyat girmesiyle aynı model × üretici
       hücresinde iki durumlu satır kalıcı oluyordu.
   B6) Birleştirme (merge) sırasında başka cihazda kaynak talebe girilen fiyat arşivli kaynakta
       kalıyor, hedefe hiç ulaşmıyordu.
   Referans davranış: aynı olaylar tek cihazda (at, id) sırasıyla patchLine/setLinesRemoved ile
   uygulansaydı ne olacaksa o. Sentetik veri. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-quote-event-order-'));
process.env.BUYER_LOG_SERVER_DATA_ROOT = path.join(tmpRoot, 'server-data');
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const ROOT = path.join(__dirname, '..');
const store = require(path.join(ROOT, 'server', 'lib', 'quotations-store.js'));
const ledger = require(path.join(ROOT, 'server', 'lib', 'quotation-ledger.js'));

const A = { id: 'user-a', role: 'buyer', displayName: 'Kullanıcı A' };
const B = { id: 'user-b', role: 'buyer', displayName: 'Kullanıcı B' };
const OWNER = { id: 'owner', role: 'buyer', displayName: 'Sahip' };
const T = s => `2026-12-06T09:00:${String(s).padStart(2, '0')}.000Z`;
const clone = value => JSON.parse(JSON.stringify(value));
const merge = ledger.mergeRequestCopies;

function request(lines) {
  return store.normalizeRequest({ id: 'q-1', source: 'collection', ownerId: OWNER.id, ownerName: 'Sahip', createdAt: T(0), updatedAt: T(0),
    manufacturers: [{ name: 'Atölye X' }, { name: 'Atölye Y' }],
    items: lines.map(([id, modelKey, manufacturer]) => ({ id, modelKey, manufacturer, price: '', approved: false, dropped: false, rev: 0, updatedAt: '', history: [] })) });
}
// Sunucunun patchLine kuralıyla tek satır değişikliği (model başına tek onay dahil).
function patch(req, lineId, change, profile, at) {
  const out = clone(req), index = out.items.findIndex(item => item.id === lineId), line = out.items[index];
  const result = ledger.applyLineChange(line, change, profile, { at });
  out.items[index] = { ...line, ...result.line };
  if (result.line.approved && !line.approved) out.items = out.items.map(item => {
    if (item.id === lineId || item.modelKey !== line.modelKey || !item.approved) return item;
    return { ...item, ...ledger.applyLineChange(item, { approved: false }, profile, { at, source: 'exclusive' }).line };
  });
  out.updatedAt = at;
  return out;
}
const lineOf = (req, id) => req.items.find(item => item.id === id);
function both(a, b, check) { for (const merged of [merge(a, b), merge(b, a)]) check(merged); assert.deepEqual(merge(a, b), merge(b, a), 'değişmeli'); }

test('B1: bayat kopyada verilen onay, başka cihazda daha sonra girilen fiyatı ezmez (onay korunur)', () => {
  let base = request([['l1', 'kol:1', 'Atölye X']]);
  base = patch(base, 'l1', { price: '4,00' }, OWNER, T(1));
  const a = patch(base, 'l1', { price: '5,55' }, A, T(2));         // A: yeni fiyat
  const b = patch(base, 'l1', { approved: true }, B, T(3));        // B: 4,00'ı görerek onaylar
  both(a, b, merged => {
    const line = lineOf(merged, 'l1');
    assert.equal(line.price, '5,55', 'daha sonra kabul edilen fiyat kalır');
    assert.equal(line.approved, true, 'tek cihazda da onaylı satıra yeni geçerli fiyat onayı düşürmez');
    assert.equal(line.updatedAt, T(3));
  });
});

test('B1: bayat kopyada onay kaldırma, daha yeni fiyatı ezmez; silme + geri alma fiyatı boşaltmaz', () => {
  let base = request([['l1', 'kol:1', 'Atölye X'], ['l2', 'kol:2', 'Atölye X']]);
  base = patch(patch(base, 'l1', { price: '4,00', approved: true }, OWNER, T(1)), 'l2', { price: '4,50' }, OWNER, T(1));
  const a = patch(patch(base, 'l1', { price: '6,00' }, A, T(2)), 'l2', { price: '6,10' }, A, T(2));
  let b = patch(base, 'l1', { approved: false }, B, T(3));
  b = patch(b, 'l2', { removed: true }, B, T(4));
  both(a, b, merged => {
    assert.equal(lineOf(merged, 'l1').price, '6,00');
    assert.equal(lineOf(merged, 'l1').approved, false, 'daha sonraki onay kaldırma geçerli');
    assert.equal(lineOf(merged, 'l2').price, '6,10', 'silinen satırın fiyatı korunur');
    assert.equal(lineOf(merged, 'l2').removed, true);
  });
  const restored = patch(merge(a, b), 'l2', { removed: false }, B, T(5));
  assert.equal(lineOf(merge(restored, a), 'l2').price, '6,10', 'geri alınan modelin fiyatı boş dönmez');
});

test('B1: onaydan sonra başka cihazda fiyat silinirse onay düşer (tek cihazdaki kural)', () => {
  let base = request([['l1', 'kol:1', 'Atölye X']]);
  base = patch(base, 'l1', { price: '4,00' }, OWNER, T(1));
  const a = patch(base, 'l1', { approved: true }, A, T(2));
  const b = patch(base, 'l1', { price: '' }, B, T(3));
  both(a, b, merged => {
    const line = lineOf(merged, 'l1');
    assert.equal(line.price, '');
    assert.equal(line.approved, false);
    const last = line.history.filter(event => event.type === 'approve' || event.type === 'unapprove').pop();
    assert.equal(last.type, 'unapprove', 'defter son durumu açıklar (türetilmiş olay)');
  });
});

test('B2: iki cihazda aynı modele farklı üretici onayı → birleşimde yalnız sonraki onay kalır', () => {
  let base = request([['x', 'kol:1', 'Atölye X'], ['y', 'kol:1', 'Atölye Y'], ['z', 'kol:2', 'Atölye X']]);
  base = patch(patch(patch(base, 'x', { price: '4,00' }, OWNER, T(1)), 'y', { price: '4,20' }, OWNER, T(1)), 'z', { price: '3,00', approved: true }, OWNER, T(1));
  const a = patch(base, 'x', { approved: true }, A, T(2));
  const b = patch(base, 'y', { approved: true }, B, T(3));
  both(a, b, merged => {
    assert.equal(lineOf(merged, 'x').approved, false, 'önceki onay düşer');
    assert.equal(lineOf(merged, 'y').approved, true, 'sonraki onay kalır');
    assert.equal(lineOf(merged, 'z').approved, true, 'başka modelin onayı etkilenmez');
    assert.equal(lineOf(merged, 'x').price, '4,00', 'fiyat korunur');
    assert.equal(lineOf(merged, 'x').history.filter(event => event.type === 'unapprove').length, 1, 'kaldırılan onay defterde görünür');
  });
  const m = merge(a, b);
  assert.deepEqual(merge(m, m), m, 'eşgüçlü');
  assert.deepEqual(merge(m, a), m, 'aynı kopyanın ikinci teslimi sonucu değiştirmez');
  // Sonra x yeniden onaylanırsa (tek cihaz kuralı) y düşer; eski türetilmiş olay geri gelmez.
  const again = patch(m, 'x', { approved: true }, A, T(4));
  both(again, b, merged => { assert.equal(lineOf(merged, 'x').approved, true); assert.equal(lineOf(merged, 'y').approved, false); });
});

test('B2: üçüncü cihazda daha sonra verilip geri alınan onay, önceki onayı da kaldırır (ardışık uygulama)', () => {
  let base = request([['x', 'kol:1', 'Atölye X'], ['y', 'kol:1', 'Atölye Y']]);
  base = patch(patch(base, 'x', { price: '4,00' }, OWNER, T(1)), 'y', { price: '4,20' }, OWNER, T(1));
  const a = patch(base, 'x', { approved: true }, A, T(2));
  const c = patch(patch(base, 'y', { approved: true }, B, T(3)), 'y', { approved: false }, B, T(4));
  const results = [merge(merge(a, c), base), merge(a, merge(c, base)), merge(merge(base, c), a)];
  for (const merged of results) {
    assert.equal(lineOf(merged, 'x').approved, false);
    assert.equal(lineOf(merged, 'y').approved, false);
  }
  assert.deepEqual(results[1], results[0]);
});

test('aynı hücreye iki cihazın eklediği durumlu satırlar korunur; alternatif fiyatlar düşmez (inceleme #3, B8 geri alındı)', () => {
  /* B8 emilimi defterlenmeyen durumu (alternatif fiyat, miktar, taşınan teklif) düşürüyordu; main'deki
     "durumlu satır hiçbir zaman düşmez" kuralına dönüldü. İkiz hücre ürün kararı olarak açık. */
  const base = request([['l1', 'kol:1', 'Atölye X']]);
  const add = (copy, id, price, option, profile, at) => {
    const out = clone(copy);
    out.manufacturers.push({ name: 'Atölye Z' });
    out.items.push(store.normalizeRequest({ items: [{ id, modelKey: 'kol:1', manufacturer: 'Atölye Z', price: '', rev: 0, history: [], options: [{ id: `o-${id}`, label: option[0], price: option[1] }] }] }).items[0]);
    return patch(out, id, { price }, profile, at);
  };
  const a = add(base, 'z-a', '5,00', ['Alt A', '4,50'], A, T(2)), b = add(base, 'z-b', '6,00', ['Alt B', '5,10'], B, T(3));
  both(a, b, merged => {
    const cell = merged.items.filter(item => item.modelKey === 'kol:1' && item.manufacturer === 'Atölye Z');
    assert.deepEqual(cell.map(item => item.id).sort(), ['z-a', 'z-b'], 'iki durumlu satır da kalır');
    assert.deepEqual(cell.flatMap(item => item.options.map(option => option.label)).sort(), ['Alt A', 'Alt B']);
  });
});

test('B6 + birleştirme olayı: birleştirmeyle eşzamanlı kaynak-talep fiyatı hedefe ulaşır; birleştirme kuralı korunur', () => {
  const lines = (prefix, prices) => prices.map(([model, price], i) => ({ id: `${prefix}-${i}`, modelKey: model, manufacturer: 'Atölye X', price, rev: 0, history: [] }));
  // Hedef (kol:1 dolu 5,00) ve kaynak (kol:1 daha sonra 6,00; kol:2 boş). Birleştirme hedefteki dolu değeri korur.
  const target = store.createRequest(OWNER, { source: 'collection', manufacturers: [{ name: 'Atölye X' }], items: lines('t', [['kol:1', '5,00']]) });
  const source = store.createRequest(OWNER, { source: 'collection', manufacturers: [{ name: 'Atölye X' }], items: lines('s', [['kol:1', '6,00'], ['kol:2', '']]) });
  const before = clone(store.loadStore());
  const merged = store.mergeRequests(OWNER, source.id, target.id).request;
  const cell1 = merged.items.find(item => item.modelKey === 'kol:1');
  assert.equal(cell1.price, '5,00', 'hedefteki dolu fiyat korunur');
  // Birleşim sonrası defter, birleştirmenin seçimini açıklar: başka cihazdaki kopyayla birleşince geri dönmez.
  assert.equal(ledger.applyEventState({ ...cell1 }, ledger.realHistory(cell1.history)).price, '5,00', 'defter = birleştirme seçimi');
  // Başka cihaz (birleştirmeyi görmeden) kaynak talepteki kol:2 satırına fiyat girer.
  const remoteSource = clone(before.requests.find(item => item.id === source.id));
  const lineIndex = remoteSource.items.findIndex(item => item.modelKey === 'kol:2');
  const priced = ledger.applyLineChange(remoteSource.items[lineIndex], { price: '6,66' }, B, { at: new Date(Date.now() + 1000).toISOString() });
  remoteSource.items[lineIndex] = { ...remoteSource.items[lineIndex], ...priced.line };
  remoteSource.updatedAt = priced.line.updatedAt;
  const remote = { requests: [clone(before.requests.find(item => item.id === target.id)), remoteSource], deletedRequests: {} };
  for (const combined of [store.mergeReplicaCopies(OWNER.id, remote, store.ownerReplica(OWNER.id)), store.mergeReplicaCopies(OWNER.id, store.ownerReplica(OWNER.id), remote)]) {
    const t = combined.requests.find(item => item.id === target.id), s = combined.requests.find(item => item.id === source.id);
    assert.equal(s.archived, true, 'kaynak arşivli kalır');
    assert.equal(t.items.find(item => item.modelKey === 'kol:2').price, '6,66', 'eşzamanlı fiyat hedefe iletilir');
    assert.equal(t.items.find(item => item.modelKey === 'kol:1').price, '5,00', 'birleştirme kuralı geri alınmaz');
  }
  // İçe alma yolu (mergeReplicas) da iletir.
  store.mergeReplica(OWNER.id, remote, { accept: () => true });
  const local = store.loadStore().requests.find(item => item.id === target.id);
  assert.equal(local.items.find(item => item.modelKey === 'kol:2').price, '6,66');
});
