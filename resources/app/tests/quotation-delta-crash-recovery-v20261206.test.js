'use strict';

/* KABUL EDİLMİŞ FİYAT ÇÖKME SONRASI KAYBOLMAZ (v2026-12-06, 10 cihaz E2E F1).
   RED ile kanıtlanan kök neden (orijinal kodda da): Shared Hub'a bağlı kurulumda delta deposu
   yetkilidir; quotations-store.saveStore legacy quotations.json'u eşzamanlı (dayanıklı) yazar ama
   delta journal'ına yansıtmayı ateşle-unut yapar. HTTP 200 journal kalıcı olmadan döner. Süreç bu
   pencerede öldürülürse (çökme, görev yöneticisi, elektrik) legacy dosya yeni değerleri taşır, fakat
   yeniden açılışta yetkili delta eski kaydı döndürür: kabul edilmiş son fiyatlar 10 cihazın hepsinden
   sessizce kaybolur (scripts/sync-e2e/pricing-10-devices.cjs F1; tek cihaz + hub repro'sunda orijinal
   kod 3 koşuda 0/5/1 fiyat kaybetti).
   Kural: delta kaydının revizyonu legacy dosyanınkinden küçükse (journal çökmede kaybolmuş) legacy
   kazanır ve deltaya yeniden yansıtılır. Quotations belgesi eşler arası kanaldan gelmez (LOCAL_ONLY);
   delta ancak aynı saveStore'dan ilerler, legacy daha yeni olamaz — yalnız çökme penceresi. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-quote-crash-'));
process.env.BUYER_LOG_SERVER_DATA_ROOT = path.join(tmpRoot, 'server-data');
test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
const store = require('../server/lib/quotations-store');
const { toDocumentRecord } = require('../server/lib/delta-store');

function fakeDelta(initial) {
  const memory = new Map(Object.entries(initial || {}));
  const mirrored = [];
  return {
    mirrored, memory,
    isAuthoritative: true, writesLegacy: true,
    readAllSync: () => Object.fromEntries(memory),
    // Gerçek delta gibi: bellek hemen, journal sonra (burada hiç) — çökme penceresi.
    mirror: (_collection, records) => { for (const [id, record] of Object.entries(records)) { memory.set(id, record); mirrored.push(id); } return Promise.resolve({ ok: true }); },
  };
}

test('çökme penceresinde journal\'a ulaşmamış kabul edilmiş yazım yeniden açılışta geri gelir', () => {
  const owner = { id: 'owner', role: 'buyer', displayName: 'Sahip' };
  // Çalışan süreç: delta bağlı; iki kayıt yapılır, ikisi de belleğe ve legacy dosyaya gider.
  const running = fakeDelta();
  store.attachDeltaStore(running);
  const request = store.createRequest(owner, { source: 'collection', manufacturers: [{ name: 'A' }], items: [{ id: 'l1', modelKey: 'kol:1', manufacturer: 'A', price: '' }] });
  const journaled = running.memory.get('quotations.json'); // bu kayıt journal'a ulaşmış olsun
  store.patchLine(owner, request.id, 'l1', { price: '9,90' });
  assert.equal(store.loadStore().requests[0].items[0].price, '9,90', 'HTTP 200 dönen değer');
  // SIGKILL: journal yalnız ilk kaydı tutuyor; legacy dosya ikinciyi de tutuyor.
  const restarted = fakeDelta({ 'quotations.json': journaled });
  store.attachDeltaStore(restarted);
  const after = store.loadStore();
  assert.equal(after.requests[0].items[0].price, '9,90', 'kabul edilmiş fiyat çökmeden sonra kaybolmaz');
  assert.ok(restarted.mirrored.includes('quotations.json'), 'legacy durum deltaya yeniden yansıtılır');
  assert.equal(store.loadStore().requests[0].items[0].price, '9,90');
});

test('delta legacy dosyadan yeni ya da eşitse delta yetkili kalır (legacy yalnız çökme penceresinde kazanır)', () => {
  const owner = { id: 'owner2', role: 'buyer', displayName: 'Sahip 2' };
  const running = fakeDelta();
  store.attachDeltaStore(running);
  store.createRequest(owner, { source: 'collection', items: [] });
  const current = store.loadStore();
  // Delta'da legacy'den daha yeni bir revizyon (ör. legacy yazımı ertelenmiş) — delta kazanır.
  const newer = { ...current, requests: current.requests.map(r => ({ ...r, note: 'delta' })), _revision: current._revision + 1 };
  const restarted = fakeDelta({ 'quotations.json': toDocumentRecord(newer) });
  store.attachDeltaStore(restarted);
  assert.ok(store.loadStore().requests.every(r => r.note === 'delta'));
  assert.deepEqual(restarted.mirrored, []);
});
