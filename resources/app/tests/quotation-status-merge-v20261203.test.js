'use strict';

/* KAPANIŞ YAPIŞKANDIR — birleşim cebiri ve damga güvenliği (v2026-12-03).
   Kopyalar her cihazda farklı sırayla birleşir; durum alanları (status, closedAt, statusUpdatedAt)
   değişmeli, birleşmeli ve eşgüçlü olmalı, aksi hâlde cihazlar farklı durum gösterir. Kapanış yalnız
   ondan sonraki açık "yeniden aç" ile geri alınır; damgasız açık kopya kapanışı geri alamaz. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.BUYER_LOG_SERVER_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-status-merge-'));
const ledger = require('../server/lib/quotation-ledger');
const store = require('../server/lib/quotations-store');
test.after(() => fs.rmSync(process.env.BUYER_LOG_SERVER_DATA_ROOT, { recursive: true, force: true }));

const STAMPS = ['', '2026-11-20T10:00:00.000Z', '2026-11-25T10:00:00.000Z', '2026-12-01T10:00:00.000Z', '2026-12-02T10:00:00.000Z'];
let seed = 7;
const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
function copy() {
  const closed = rand(2) === 1;
  return store.normalizeRequest({
    id: 'r1', ownerId: 'u1', source: 'collection', createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: STAMPS[1 + rand(4)], metaUpdatedAt: STAMPS[rand(5)], note: ['', 'a', 'b'][rand(3)],
    status: closed ? 'closed' : 'active', closedAt: closed ? STAMPS[1 + rand(4)] : '', statusUpdatedAt: STAMPS[rand(5)],
    items: [{ id: 'l1', modelKey: 'kol:1', manufacturer: 'A', price: '1' }],
  });
}
const merge = (a, b) => store.normalizeRequest(ledger.mergeRequestCopies(a, b));
const statusOf = value => JSON.stringify([value.status, value.closedAt, value.statusUpdatedAt]);

test('durum alanları birleşmesi değişmeli, birleşmeli ve eşgüçlüdür (rastgele 3000 üçlü)', () => {
  for (let i = 0; i < 3000; i++) {
    const a = copy(), b = copy(), c = copy();
    assert.equal(statusOf(merge(a, b)), statusOf(merge(b, a)), 'değişmeli');
    assert.equal(statusOf(merge(merge(a, b), c)), statusOf(merge(a, merge(b, c))), 'birleşmeli');
    assert.equal(statusOf(merge(a, a)), statusOf(a), 'eşgüçlü');
  }
});

test('damgasız açık kopya kapanışı geri alamaz; sonraki açık yeniden açma kazanır', () => {
  const base = { id: 'r1', ownerId: 'u1', source: 'collection', items: [] };
  const closedLegacy = store.normalizeRequest({ ...base, status: 'closed', closedAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z' });
  const staleActive = store.normalizeRequest({ ...base, status: 'active', updatedAt: '2026-12-02T10:00:00.000Z', metaUpdatedAt: '2026-12-02T10:00:00.000Z', note: 'yeni not' }); // i18n-ignore
  const merged = merge(staleActive, closedLegacy);
  assert.equal(merged.status, 'closed');
  assert.equal(merged.note, 'yeni not', 'not ayrı damgasıyla korunur'); // i18n-ignore
  const reopened = store.normalizeRequest({ ...base, status: 'active', statusUpdatedAt: '2026-11-21T10:00:00.000Z', updatedAt: '2026-11-21T10:00:00.000Z' });
  assert.equal(merge(closedLegacy, reopened).status, 'active', 'kapanıştan sonraki açık yeniden açma');
});

test('bozuk/yerel biçimli damga kaydı kilitlemez ve setStatus’u düşürmez', () => {
  assert.equal(ledger.isoStamp('25.11.2026 10:00'), '');
  assert.equal(ledger.isoStamp('9999-99-99T99:99:99Z'), '');
  assert.equal(store.normalizeRequest({ id: 'x', statusUpdatedAt: '25.11.2026 10:00' }).statusUpdatedAt, '');
  // Bozuk kapanış damgalı kapalı kopya, damgasız açık kopyaya karşı kapalı kalır; geçerli yeniden açma ise onu geçer.
  const closedBad = store.normalizeRequest({ id: 'x', status: 'closed', closedAt: '25.11.2026 10:00' });
  assert.equal(merge(closedBad, store.normalizeRequest({ id: 'x', status: 'active' })).status, 'closed');
  assert.equal(merge(closedBad, store.normalizeRequest({ id: 'x', status: 'active', statusUpdatedAt: '2026-11-01T10:00:00.000Z' })).status, 'active');
  // Gerçek depo: bozuk kapanış damgalı kayıt yeniden açılabilir (RangeError yok).
  const owner = { id: 'owner', role: 'buyer' };
  const created = store.createRequest(owner, { source: 'collection', statusUpdatedAt: '9999-12-31T00:00:00.000Z', items: [{ modelKey: 'kol:1', manufacturer: 'A' }] });
  assert.equal(created.statusUpdatedAt, '', 'istemcinin getirdiği durum damgası kabul edilmez');
  const closed = store.setStatus(owner, created.id, 'closed');
  assert.equal(closed.status, 'closed');
  assert.ok(closed.statusUpdatedAt && closed.statusUpdatedAt === closed.closedAt);
  const reopened = store.setStatus(owner, created.id, 'active');
  assert.equal(reopened.status, 'active');
  assert.ok(reopened.statusUpdatedAt > closed.statusUpdatedAt, 'yeniden açma damgası kapanıştan sonra (nedensel)');
  assert.equal(reopened.metaUpdatedAt, created.metaUpdatedAt, 'durum değişikliği not damgasını ilerletmez');
});
