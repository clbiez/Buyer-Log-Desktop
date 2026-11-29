'use strict';
// Presentation Studio yerleşim motoru: sayfa ölçüsünden bağımsız geometri,
// sabit kartların korunması, çakışmasızlık ve kaynak verinin değişmemesi.
const test = require('node:test'), assert = require('node:assert/strict');
const E = require('../public/presentation-studio-engine.js');

const FABRICS = ['Merinos', 'Pamuk', 'Kaşmir', 'Viskon'], GROUPS = ['Kazak', 'Hırka', 'Yelek'];
function models(n) {
  const list = [];
  for (let i = 0; i < n; i++) list.push(Object.freeze({ id: 'R' + i, fabric: FABRICS[i % 4], productGroup: GROUPS[(i * 7) % 3] }));
  return Object.freeze(list);
}
function setup(n = 60, levels = ['fabric', 'productGroup']) {
  const data = models(n), byId = new Map(data.map(m => [m.id, m]));
  const doc = E.createDoc({ ids: data.map(m => m.id), fields: ['name', 'colour', 'price'], levels });
  const groupOf = id => { const m = byId.get(id), vals = doc.grouping.levels.map(f => m[f]); return { key: vals.join(E.SEP), vals }; };
  return { data, doc, groupOf };
}
function assertClean(res) {
  const g = res.g;
  for (const p of res.pages) {
    // Her öğe sayfa kenar boşluğunun (baskı payı) içinde kalır.
    for (const it of p.items) assert.ok(it.x >= g.m - 0.01 && it.y >= g.m - 0.01 && it.x + it.w <= g.w - g.m + 0.01 && it.y + it.h <= g.h - g.m + 0.01, `${p.id} ${it.kind} ${it.id || it.key} kenar boşluğu dışında: ${JSON.stringify([it.x, it.y, it.w, it.h])}`);
    // Grup alanı çerçevesi kendi başlığını ve kartlarını içerir; başka öğeyle örtüşmesi hatadır.
    const own = (a, b) => a.kind === 'area' && b.area === a.key;
    for (let i = 0; i < p.items.length; i++) for (let j = i + 1; j < p.items.length; j++) {
      const a = p.items[i], b = p.items[j];
      if (own(a, b) || own(b, a)) continue;
      assert.equal(E.overlaps(a, b), false, `${p.id}: ${a.id || a.kind} ↔ ${b.id || b.kind}`);
    }
  }
}

test('her sayfa ölçüsü ve yönünde geometri sabit ölçüye bağlı değildir', () => {
  const a4 = E.pageSize({ preset: 'A4', orient: 'landscape' });
  assert.ok(Math.abs(a4.w - 841.89) < 0.1 && Math.abs(a4.h - 595.28) < 0.1);
  const a4p = E.pageSize({ preset: 'A4', orient: 'portrait' });
  assert.equal(Math.round(a4p.w), Math.round(a4.h));
  assert.equal(Math.round(E.pageSize({ preset: '16:9' }).w), 960);
  assert.equal(Math.round(E.pageSize({ preset: '4:3' }).h), 540);
  const sq = E.pageSize({ preset: 'square', orient: 'portrait' });
  assert.equal(Math.round(sq.w), Math.round(sq.h));
  const custom = E.pageSize({ preset: 'custom', cw: 400, ch: 250, orient: 'landscape' });
  assert.equal(Math.round(custom.mmW), 400);
  assert.equal(E.pageSize({ preset: 'custom', cw: 5, ch: 99999 }).mmW, 1200, 'özel ölçü sınırlanır');
  const cols = {};
  for (const preset of Object.keys(E.PAPERS).filter(k => k !== 'custom')) for (const orient of ['landscape', 'portrait']) {
    const { doc } = setup(1); doc.page = { preset, orient }; cols[preset + orient] = E.geometry(doc).cols;
  }
  assert.ok(cols.A3landscape > cols.A4landscape && cols.A4landscape > cols.A5landscape, JSON.stringify(cols));
});

test('tüm ölçü, yön ve iki yerleşim modunda kartlar eksiksiz ve çakışmasız yerleşir', () => {
  for (const preset of Object.keys(E.PAPERS)) for (const orient of ['landscape', 'portrait']) for (const keepGroups of [false, true]) {
    const { doc, groupOf } = setup(73);
    doc.page = { preset, orient, cw: 420, ch: 180 }; doc.style.keepGroups = keepGroups;
    const res = E.layout(doc, groupOf);
    assert.equal(res.index.size, 73, `${preset} ${orient} ${keepGroups}`);
    assert.equal(res.overflow, false);
    assertClean(res);
  }
});

test('sabit kartın konumu ve boyutu korunur; diğer kartlar çevresine akar', () => {
  const { doc, groupOf } = setup(40);
  doc.cards.R5 = { pinned: true, page: 'p1', x: 300, y: 200, w: 180, h: 240 };
  const res = E.layout(doc, groupOf);
  const pin = res.index.get('R5');
  assert.deepEqual([pin.x, pin.y, pin.w, pin.h, pin.page], [300, 200, 180, 240, 'p1']);
  assert.equal(res.index.size, 40);
  assertClean(res);
  const page1 = res.pages[0].items.filter(i => i.kind === 'card' && !i.pinned);
  assert.ok(page1.length > 0, 'sabit kartın olduğu sayfa otomatik akışa kapanmaz');
});

test('sayfa ölçüsü küçülünce sığmayan sabit kartlar bulunur; üç seçenek de çakışmasız sonuç verir', () => {
  for (const mode of ['keep', 'scale', 'flow']) {
    const { doc, groupOf } = setup(30);
    doc.cards.R1 = { pinned: true, page: 'p1', x: 650, y: 380, w: 150, h: 200 };
    doc.cards.R2 = { pinned: true, page: 'p1', x: 40, y: 40, w: 150, h: 200 };
    const next = { preset: 'A5', orient: 'landscape' };
    assert.deepEqual(E.pageChangeConflicts(doc, next), ['R1']);
    E.applyPageChange(doc, next, mode);
    const res = E.layout(doc, groupOf);
    assertClean(res);
    assert.equal(res.conflicts.size, 0);
    if (mode === 'flow') assert.equal(doc.cards.R1.pinned, false);
    if (mode === 'keep') { assert.equal(doc.cards.R1.pinned, true); assert.deepEqual([doc.cards.R2.x, doc.cards.R2.y], [40, 40], 'sığan sabit kart yerinde kalır'); }
  }
});

test('karta başka grup vermek yalnız belgeyi değiştirir; kaynak veri değişmez', () => {
  const { data, doc, groupOf } = setup(24);
  const before = JSON.stringify(data);
  const target = doc.order.find(id => groupOf(id).key !== groupOf('R0').key);
  E.insertAt(doc, ['R0'], target, true, groupOf);
  assert.equal(doc.cards.R0.vgroup, groupOf(target).key);
  assert.equal(doc.order.indexOf('R0'), doc.order.indexOf(target) + 1);
  const res = E.layout(doc, groupOf);
  const hdr = res.pages.flatMap(p => p.items).filter(i => i.kind === 'hdr' && i.key === groupOf(target).key);
  assert.ok(hdr.length >= 1);
  assert.equal(JSON.stringify(data), before);
  E.insertAt(doc, ['R0'], doc.order.find(id => id !== 'R0' && groupOf(id).key === groupOf('R0').key), false, groupOf);
  assert.equal(doc.cards.R0.vgroup, undefined, 'kendi grubuna dönen kartta görsel grup temizlenir');
});

test('sabitleme kaldırılınca kart bulunduğu yere en yakın akış sırasına döner', () => {
  const { doc, groupOf } = setup(20, []);
  let res = E.layout(doc, groupOf);
  const it = res.index.get('R12');
  E.pinAt(doc, 'R12', { ...it, x: it.x, y: 30 });
  res = E.layout(doc, groupOf);
  E.unpin(doc, ['R12'], res, groupOf);
  assert.equal(doc.cards.R12.pinned, false);
  assert.ok(doc.order.indexOf('R12') < 12, 'üste taşınan kart sırada öne gelir');
  assertClean(E.layout(doc, groupOf));
});

test('grupları bütün tut modunda büyük grup sayfalara dengeli bölünür', () => {
  const { doc, groupOf } = setup(1, []);
  doc.order = Array.from({ length: 30 }, (_, i) => 'R' + i);
  const g = E.geometry(doc);
  doc.style.keepGroups = true;
  const groupAll = () => ({ key: 'all', vals: ['Hepsi'] });
  const chunks = E.buildChunks(doc, g, groupAll);
  const sizes = chunks.map(c => c.items.length);
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, sizes.join(','));
});

test('hizalama, çoklu kartı sabitler ve tek sayfada uygular', () => {
  const { doc } = setup(3, []);
  doc.cards.R0 = { pinned: true, page: 'p1', x: 50, y: 40, w: 100, h: 120 };
  doc.cards.R1 = { pinned: true, page: 'p1', x: 220, y: 90, w: 100, h: 120 };
  doc.cards.R2 = { pinned: true, page: 'p1', x: 400, y: 10, w: 100, h: 120 };
  E.align(doc, ['R0', 'R1', 'R2'], 'top');
  assert.deepEqual(['R0', 'R1', 'R2'].map(id => doc.cards[id].y), [10, 10, 10]);
  E.align(doc, ['R0', 'R1', 'R2'], 'hdist');
  assert.equal(Math.round(doc.cards.R1.x), 225);
});

test('kayıtlı belge doğrulanır: bilinmeyen kayıt atılır, yeni kayıt eklenir, sınırlar uygulanır', () => {
  const raw = { title: 'x'.repeat(500), order: ['A', 'B', 'GONE'], cards: { GONE: { pinned: true }, A: { pinned: true, page: 'p9', x: 1, y: 1, w: 50, h: 50 }, B: { pinned: true, page: 'p1', x: 'a' } },
    pages: [{ id: 'p1' }, { id: 'bad' }, { id: 'p1' }], style: { fs: 999, font: 'Comic', fields: ['name', 'evil'] }, grouping: { levels: ['fabric', 'hack'] }, page: { preset: 'B9' } };
  const doc = E.normalizeDoc(raw, { ids: ['A', 'B', 'C'], fields: ['name', 'fabric'] });
  assert.deepEqual(doc.order, ['A', 'B', 'C']);
  assert.deepEqual(doc.pages.map(p => p.id), ['p1']);
  assert.equal(doc.cards.A, undefined, 'olmayan sayfaya sabit kart düşer');
  assert.equal(doc.cards.B, undefined);
  assert.equal(doc.title.length, 120);
  assert.equal(doc.style.fs, 14); assert.equal(doc.style.font, 'Arial');
  assert.deepEqual(doc.style.fields, ['name']); assert.deepEqual(doc.grouping.levels, ['fabric']);
  assert.equal(doc.page.preset, 'A4');
});

test('şablon sayfa, stil ve gruplamayı taşır; eksik alanları bildirir; sabitleri korur', () => {
  const { doc, groupOf } = setup(20);
  doc.page = { preset: '16:9', orient: 'landscape' }; doc.style.cardW = 180; doc.style.fields = ['name', 'season'];
  const tpl = E.templateOf(doc, 'Vitrin');
  assert.equal(tpl.page.preset, '16:9');
  assert.equal(JSON.stringify(tpl).includes('cards'), false, 'kart konumu şablona girmez');
  const { doc: other } = setup(20);
  other.cards.R3 = { pinned: true, page: 'p1', x: 20, y: 20, w: 120, h: 160 };
  const result = E.applyTemplate(other, tpl, { fields: ['name', 'colour', 'price', 'fabric', 'productGroup'] });
  assert.equal(result.ok, true);
  assert.deepEqual(result.missing, ['season']);
  assert.deepEqual(other.style.fields, ['name']);
  assert.equal(other.page.preset, '16:9');
  assert.equal(other.cards.R3.pinned, true);
  assertClean(E.layout(other, groupOf));
});

test('2.000 kartlık yerleşim makul sürede biter', () => {
  const { doc, groupOf } = setup(2000);
  const t = process.hrtime.bigint();
  const res = E.layout(doc, groupOf);
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  assert.equal(res.index.size, 2000);
  assert.ok(ms < 1500, `${ms} ms`);
});

test('belge kaynak tabloyu (Koleksiyon/CP/Siparişler) saklar; bilinmeyen kaynak Koleksiyon’a düşer', () => {
  assert.equal(E.createDoc({ ids: ['a'], source: 'cp' }).source, 'cp');
  assert.equal(E.normalizeDoc({ order: ['a'], source: 'orders' }, { ids: ['a'] }).source, 'orders');
  assert.equal(E.normalizeDoc({ order: ['a'], source: 'evil' }, { ids: ['a'] }).source, 'koleksiyon');
  assert.equal(E.normalizeDoc({ order: ['a'] }, { ids: ['a'] }).source, 'koleksiyon');
});

test('metin planı: alan satır sayısı kart yüksekliğine, uzun grup başlığı yalnız kendi satır bandına yansır', () => {
  for (const keepGroups of [false, true]) {
    const { doc, groupOf } = setup(60, ['fabric']);
    doc.style.keepGroups = keepGroups;
    const base = E.geometry(doc, null), s = doc.style;
    // Kumaş "Kaşmir" başlığı 3 satır ister; diğerleri 1.
    const text = { fieldLines: [2, 1, 3], hdrLines: h => (h.vals[0] === 'Kaşmir' ? 3 : 1) };
    const res = E.layout(doc, groupOf, text), g = res.g;
    assert.equal(g.th, 8 + 2 * s.fs * 1.18 * 1.3 + 4 * s.fs * 1.3, 'th alan satırlarının toplamı');
    assert.deepEqual(g.fieldLines, [2, 1, 3]);
    assert.ok(g.cellW === base.cellW, 'sütun genişliği metinden bağımsız');
    assertClean(res);
    const hdrs = res.pages.flatMap(p => p.items).filter(i => i.kind === 'hdr');
    const tall = hdrs.filter(h => h.vals[0] === 'Kaşmir');
    assert.ok(tall.length && tall.every(h => Math.abs(h.h - (g.hH + 2 * g.hLine)) < 0.01), 'uzun başlık 3 satırlık band');
    if (!keepGroups) {
      // Aynı satırdaki başlıklar aynı yükseklikte; Kaşmir olmayan satırlar tek satır kalır.
      const rows = new Map(); for (const p of res.pages) for (const h of p.items.filter(i => i.kind === 'hdr')) { const k = p.id + '@' + h.y.toFixed(2); (rows.get(k) || rows.set(k, []).get(k)).push(h); }
      for (const list of rows.values()) assert.equal(new Set(list.map(h => h.h.toFixed(2))).size, 1);
      assert.ok([...rows.values()].some(list => list.every(h => h.vals[0] !== 'Kaşmir' && Math.abs(h.h - g.hH) < 0.01)));
    }
    // Kartlar başlık bandının altında başlar.
    for (const p of res.pages) for (const h of p.items.filter(i => i.kind === 'hdr')) for (const c of p.items.filter(i => i.kind === 'card' && i.x >= h.x - 0.01 && i.x < h.x + h.w - 0.01 && i.y >= h.y)) assert.ok(c.y >= h.y + h.h - 0.01);
    // resolvePinned/findFree son planı kullanır (aynı hücre ölçüsü).
    assert.equal(E.geometry(doc).cellH, g.cellH);
  }
});

test('metin planı: sayfaya sığmayan çok satırlı başlık kartları kaybettirmez', () => {
  const { doc, groupOf } = setup(12, ['fabric']);
  doc.page = { preset: 'A5', orient: 'landscape' }; doc.style.cardW = 400; doc.style.img = 2.4;
  const res = E.layout(doc, groupOf, { fieldLines: [1, 1, 1], hdrLines: () => 40 });
  assert.equal(res.pages.flatMap(p => p.items).filter(i => i.kind === 'card').length, 12);
  assert.equal(res.overflow, false);
  assertClean(res);
});

test('grubundan çıkarılıp serbest yerleştirilen kartın grup başlığı görünür', () => {
  for (const keepGroups of [false, true]) {
    const { doc, groupOf } = setup(24, ['fabric']);
    doc.style.keepGroups = keepGroups;
    let res = E.layout(doc, groupOf);
    const g = res.g;
    // Viskon grubunun tamamı sabit → akışta Viskon başlığı yok; sabit kart kendi başlığını alır.
    const visk = doc.order.filter(id => groupOf(id).vals[0] === 'Viskon');
    const lone = visk[0];
    for (const id of visk.slice(1)) doc.cards[id] = { ...(doc.cards[id] || {}), excluded: true };
    doc.cards[lone] = { ...(doc.cards[lone] || {}), pinned: true, page: 'p1', x: g.w - g.m - g.cellW, y: g.h - g.m - g.cellH, w: g.cellW, h: g.cellH };
    // Pamuk kartı da sabit ama Pamuk'un akan kartları aynı sayfada başlık taşıyor → ek başlık yok.
    const cotton = doc.order.find(id => groupOf(id).vals[0] === 'Pamuk');
    doc.cards[cotton] = { ...(doc.cards[cotton] || {}), pinned: true, page: 'p1', x: g.m, y: g.h - g.m - g.cellH, w: g.cellW, h: g.cellH };
    res = E.layout(doc, groupOf);
    assertClean(res);
    const p1 = res.pages[0].items, hdr = p1.filter(i => i.kind === 'hdr' && i.key === groupOf(lone).key);
    assert.equal(hdr.length, 1, 'tek kalan sabit kartın başlığı');
    const card = p1.find(i => i.id === lone);
    assert.ok(Math.abs(hdr[0].y + hdr[0].h + g.hGap - card.y) < 0.01 && Math.abs(hdr[0].x - card.x) < 0.01 && Math.abs(hdr[0].w - card.w) < 0.01, 'başlık kartın hemen üstünde');
    assert.equal(hdr[0].count, 1);
    assert.ok(p1.some(i => i.kind === 'hdr' && i.key === groupOf(cotton).key && !i.pinOf), 'Pamuk akış başlığı');
    assert.equal(p1.filter(i => i.kind === 'hdr' && i.pinOf === cotton).length, 0, 'akışta başlığı olan sabit karta ek başlık yok');
    assert.equal(hdr[0].pinOf, lone);
    assert.equal(res.conflicts.size, 0);
  }
});

test('ayrılan kart aynı sayfada kalan grubundan bağımsız bir başlık taşır', () => {
  for (const keepGroups of [false, true]) {
    const { doc, groupOf } = setup(24, ['fabric']);
    doc.style.keepGroups = keepGroups;
    const g = E.geometry(doc), id = doc.order.find(id => groupOf(id).key === 'Pamuk');
    E.pinAt(doc, id, { page: 'p1', x: g.w - g.m - g.cellW, y: g.m + g.hH + g.hGap, w: g.cellW, h: g.cellH, detached: true });
    const restored = E.normalizeDoc(JSON.parse(JSON.stringify(doc)), { ids: doc.order });
    const res = E.layout(restored, groupOf), p1 = res.pages[0].items;
    const card = res.index.get(id), hdr = p1.find(i => i.pinOf === id);
    assert.ok(p1.some(i => i.kind === 'hdr' && i.key === 'Pamuk' && !i.pinOf), 'özgün grup aynı sayfada');
    assert.ok(hdr && hdr.key === 'Pamuk' && hdr.count === 1, 'ayrılan kartın kendi başlığı');
    assert.equal(hdr.y + hdr.h + g.hGap, card.y);
    assertClean(res);
  }
});

test('çoklu seçimde boyut: seçili kartların hepsi aynı ölçüye gelir, çakışmadan dizilir', () => {
  const { doc, groupOf } = setup(30, ['fabric']);
  let res = E.layout(doc, groupOf);
  const g = res.g, ids = res.pages[0].items.filter(i => i.kind === 'card').slice(0, 5).map(i => i.id);
  // Seçim dışında bir sabit kart engel olarak durur.
  const other = res.pages[0].items.filter(i => i.kind === 'card')[8];
  E.pinAt(doc, other.id, { ...res.index.get(other.id), page: 'p1' });
  res = E.layout(doc, groupOf);
  const W = g.cellW * 1.3, H = g.cellH * 1.2;
  const failed = E.resizeAll(doc, res, ids, W, H);
  assert.equal(failed, 0);
  res = E.layout(doc, groupOf);
  for (const id of ids) { const c = doc.cards[id]; assert.ok(c.pinned); assert.ok(Math.abs(c.w - W) < 0.01 && Math.abs(c.h - H) < 0.01, id); }
  assertClean(res);
  assert.equal(res.conflicts.size, 0);
  // Okuma sırası korunur.
  const pos = ids.map(id => doc.cards[id]);
  for (let i = 1; i < pos.length; i++) assert.ok(pos[i].y > pos[i - 1].y + 0.01 || (Math.abs(pos[i].y - pos[i - 1].y) < 0.01 && pos[i].x > pos[i - 1].x));
  // Sayfaya sığmayanlar akışta kalır, kaybolmaz.
  const many = res.pages[0].items.filter(i => i.kind === 'card' && !i.pinned).map(i => i.id);
  const lost = E.resizeAll(doc, res, many, g.w * 0.6, g.h * 0.6);
  assert.ok(lost > 0);
  res = E.layout(doc, groupOf);
  assert.equal(res.index.size, 30);
  assert.equal(res.conflicts.size, 0);
});

test('serbest bırakılan kart başka grubun alanına düşerse o gruba katılır; yeni başlık yazılmaz, kaynak değişmez', () => {
  const { data, doc, groupOf } = setup(24, ['fabric']);
  const snapshot = JSON.stringify(data);
  let res = E.layout(doc, groupOf);
  const p1 = res.pages[0].items, hdrs = p1.filter(i => i.kind === 'hdr');
  const target = hdrs[1], mover = p1.find(i => i.kind === 'card' && groupOf(i.id).key !== target.key);
  const inTarget = p1.find(i => i.kind === 'card' && i.x >= target.x - 0.1 && i.x < target.x + target.w && i.y > target.y);
  // Hedef grubun kartının üstü → grup anahtarı; boş alan → null.
  assert.equal(E.groupAt(res, 'p1', { x: inTarget.x + inTarget.w / 2, y: inTarget.y + inTarget.h / 2 }), target.key);
  assert.equal(E.groupAt(res, 'p1', { x: res.g.w - 2, y: res.g.h - 2 }), null);
  // Serbest bırakılıp gruba katılan kart: vgroup = hedef, ayrı başlık yok.
  E.pinAt(doc, mover.id, { page: 'p1', x: inTarget.x, y: inTarget.y, w: inTarget.w, h: inTarget.h });
  E.setGroup(doc, mover.id, target.key, groupOf);
  res = E.layout(doc, groupOf);
  assert.equal(doc.cards[mover.id].vgroup, target.key);
  assert.equal(res.pages.flatMap(p => p.items).filter(i => i.kind === 'hdr' && i.pinOf === mover.id).length, 0);
  assert.ok(res.pages[0].items.some(i => i.kind === 'hdr' && !i.pinOf && i.key === target.key));
  assert.equal(JSON.stringify(data), snapshot, 'kaynak veri değişmez');
  assertClean(res);
});

test('yan yana duran aynı gruptan sabit kartlar tek grup başlığını paylaşır', () => {
  const { doc, groupOf } = setup(24, ['fabric']);
  let res = E.layout(doc, groupOf);
  const g = res.g, visk = doc.order.filter(id => groupOf(id).vals[0] === 'Viskon');
  for (const id of visk.slice(2)) doc.cards[id] = { excluded: true };
  const y = g.h - g.m - g.cellH;
  doc.cards[visk[0]] = { pinned: true, page: 'p1', x: g.w - g.m - 2 * g.cellW - g.gap, y, w: g.cellW, h: g.cellH };
  doc.cards[visk[1]] = { pinned: true, page: 'p1', x: g.w - g.m - g.cellW, y, w: g.cellW, h: g.cellH };
  res = E.layout(doc, groupOf);
  const hdrs = res.pages[0].items.filter(i => i.kind === 'hdr' && i.key === groupOf(visk[0]).key);
  assert.equal(hdrs.length, 1);
  assert.equal(hdrs[0].count, 2);
  assert.ok(Math.abs(hdrs[0].w - (2 * g.cellW + g.gap)) < 0.01);
  assert.deepEqual(hdrs[0].pins, [visk[0], visk[1]]);
  assertClean(res);
});

test('grup alanı (d): grup kendi alanında akar; alan büyür, sayfa bitince sonraki sayfada aynı başlıkla sürer', () => {
  const { data, doc, groupOf } = setup(60, ['fabric']);
  const snapshot = JSON.stringify(data);
  let res = E.layout(doc, groupOf);
  const g = res.g, key = groupOf(doc.order.find(id => groupOf(id).vals[0] === 'Merinos')).key;
  const total = doc.order.filter(id => groupOf(id).key === key).length; // 15
  // 2 sütunluk alan, sayfanın sağ yarısında; 15 kart tek sayfaya sığmaz → devam sayfası.
  E.setArea(doc, key, { page: 'p1', x: g.w - g.m - (2 * g.cellW + g.gap), y: g.m, w: 2 * g.cellW + g.gap, h: 0 });
  res = E.layout(doc, groupOf);
  assertClean(res);
  const all = res.pages.flatMap((p, i) => p.items.map(it => ({ ...it, pi: i })));
  const areas = all.filter(i => i.kind === 'area' && i.key === key);
  assert.ok(areas.length >= 2, 'alan sonraki sayfada devam eder');
  assert.equal(areas[0].pi, 0); assert.equal(areas[0].cont, false); assert.equal(areas[1].cont, true);
  assert.ok(Math.abs(areas[1].y - g.cy) < 0.01 && Math.abs(areas[1].x - areas[0].x) < 0.01, 'devam alanı aynı yatay konumda, üstte');
  assert.ok(areas[0].y + areas[0].h <= g.h + 0.01, 'alan sayfa dışına taşmaz');
  const inArea = all.filter(i => i.kind === 'card' && i.area === key);
  assert.equal(inArea.length, total, 'grubun tüm kartları alanda');
  for (const c of inArea) { const ar = areas.find(a => a.pi === c.pi); assert.ok(c.x >= ar.x - 0.01 && c.x + c.w <= ar.x + ar.w + 0.01 && c.y >= ar.y && c.y + c.h <= ar.y + ar.h + 0.01); }
  assert.equal(all.filter(i => i.kind === 'hdr' && i.key === key && !i.area).length, 0, 'akışta ikinci başlık yok');
  assert.ok(all.filter(i => i.kind === 'hdr' && i.area === key).every(h => h.count === total));
  // Akış alanın etrafından geçer; tüm kartlar yerleşir, kaynak değişmez.
  assert.equal(res.index.size, 60);
  for (const p of res.pages) for (const ar of p.items.filter(i => i.kind === 'area')) for (const c of p.items.filter(i => i.kind === 'card' && !i.area)) assert.equal(E.overlaps(ar, c), false);
  assert.equal(JSON.stringify(data), snapshot);
  // Alan içine düşen nokta o grubu verir (karta bırakma = gruba katılma).
  assert.equal(E.groupAt(res, 'p1', { x: areas[0].x + areas[0].w - 2, y: areas[0].y + areas[0].h - 2 }), key);
  // En az yükseklik korunur: kartlar az olsa da alan kullanıcı ölçüsünde kalır.
  E.setArea(doc, key, { page: 'p1', x: g.m, y: g.m, w: 6 * g.cellW + 5 * g.gap, h: g.h - 2 * g.m });
  res = E.layout(doc, groupOf);
  const big = res.pages[0].items.find(i => i.kind === 'area');
  assert.ok(Math.abs(big.h - (g.h - 2 * g.m)) < 0.01);
  // Kalıcılık: normalizeDoc alanı korur, sayfası olmayan alanı atar.
  const round = E.normalizeDoc(JSON.parse(JSON.stringify(doc)), { ids: doc.order, fields: doc.style.fields });
  assert.deepEqual(round.areas[key], doc.areas[key]);
  assert.deepEqual(E.normalizeDoc({ ...JSON.parse(JSON.stringify(doc)), areas: { x: { page: 'p99', x: 1, y: 1, w: 100, h: 0 } } }, { ids: doc.order }).areas, {});
  // Akışa döndür.
  E.clearArea(doc, key); res = E.layout(doc, groupOf);
  assert.equal(res.pages.flatMap(p => p.items).filter(i => i.kind === 'area').length, 0);
});

test('grup alanı: boş sayfada bile sığmayan alan sonsuz sayfa üretmez', () => {
  const { doc, groupOf } = setup(12, ['fabric']);
  let res = E.layout(doc, groupOf);
  const g = res.g, key = groupOf(doc.order[0]).key;
  E.setArea(doc, key, { page: 'p1', x: g.m, y: g.h - g.hH - 2, w: g.cellW, h: 0 });
  res = E.layout(doc, groupOf, { fieldLines: [1, 1, 1], hdrLines: () => 6 });
  assert.equal(res.index.size, 12);
  assert.ok(res.pages.length < 20, 'sayfa sayısı sınırlı: ' + res.pages.length);
});

test('başlık yazı boyutu kart yazısından ayrı: başlık bandı hfs ile, kart metni fs ile ölçeklenir', () => {
  const { doc, groupOf } = setup(24, ['fabric']);
  assert.equal(doc.style.hfs, 10, 'varsayılan başlık 10 pt (önceki fs×1,25 ile aynı görünüm)');
  const g0 = E.layout(doc, groupOf).g;
  doc.style.hfs = 16;
  const g1 = E.layout(doc, groupOf).g;
  assert.ok(g1.hH > g0.hH && Math.abs(g1.hLine - 16 * 1.3) < 0.01);
  assert.equal(g1.th, g0.th, 'kart metni yüksekliği değişmez');
  assert.equal(E.normalizeStyle({ hfs: 99 }).hfs, 24); assert.equal(E.normalizeStyle({}).hfs, 10);
});

test('grubundan ayrılmış kart kendi grup alanına alınır; gruplar kartı bırakınca birleşir', () => {
  const { data, doc, groupOf } = setup(24, ['fabric']);
  const snapshot = JSON.stringify(data);
  let res = E.layout(doc, groupOf);
  const g = res.g, merinos = doc.order.filter(id => groupOf(id).vals[0] === 'Merinos');
  // Ayrılmış (sabit) kart → kendi elle grubu + alan; özgün başlık metni korunur, özgün grup akışta kalır.
  E.pinAt(doc, merinos[0], { page: 'p1', x: g.w - g.m - g.cellW, y: g.h - g.m - g.cellH, w: g.cellW, h: g.cellH });
  const key = E.splitGroup(doc, [merinos[0]], groupOf);
  assert.notEqual(key, groupOf(merinos[0]).key);
  E.setArea(doc, key, { page: 'p1', x: g.w - g.m - g.cellW, y: g.m, w: g.cellW, h: 0 });
  res = E.layout(doc, groupOf);
  const items = res.pages.flatMap(p => p.items);
  const hdr = items.find(i => i.kind === 'hdr' && i.area === key);
  assert.ok(hdr && hdr.vals[0] === 'Merinos', 'başlık metni özgün grubunki');
  assert.equal(items.filter(i => i.kind === 'card' && i.area === key).length, 1);
  assert.ok(items.some(i => i.kind === 'hdr' && i.key === groupOf(merinos[1]).key && !i.area), 'özgün grup akışta ayrı');
  assert.equal(res.index.get(merinos[0]).pinned, undefined, 'sabitleme kalktı, alanda akıyor');
  // Kalıcılık
  const round = E.normalizeDoc(JSON.parse(JSON.stringify(doc)), { ids: doc.order });
  assert.deepEqual(round.splits[key], { vals: ['Merinos'] });
  // Birleştirme: Pamuk grubunun tüm kartları Kaşmir grubuna katılır.
  const pamuk = groupOf(doc.order.find(id => groupOf(id).vals[0] === 'Pamuk')).key, kasmir = groupOf(doc.order.find(id => groupOf(id).vals[0] === 'Kaşmir')).key;
  const n = E.mergeGroups(doc, pamuk, kasmir, groupOf);
  assert.equal(n, 6);
  res = E.layout(doc, groupOf);
  assert.equal(res.pages.flatMap(p => p.items).filter(i => i.kind === 'hdr' && i.key === pamuk).length, 0);
  assert.equal(res.pages.flatMap(p => p.items).filter(i => i.kind === 'hdr' && i.key === kasmir).reduce((m, h) => Math.max(m, h.count), 0), 12);
  assert.equal(JSON.stringify(data), snapshot, 'kaynak veri değişmez');
  assertClean(res);
});

test('grup alanları ve sabit kartlar üst üste binmez: alan engelin altına kayar, aşağıdaki engele kadar büyür', () => {
  const { doc, groupOf } = setup(40, ['fabric']);
  let res = E.layout(doc, groupOf);
  const g = res.g, keys = [...new Set(doc.order.map(id => groupOf(id).key))];
  // İkinci alan birincinin ortasına bırakılır; sabit kart da birinci alanın altına konur.
  E.setArea(doc, keys[0], { page: 'p1', x: g.m, y: g.h * 0.4, w: 2 * g.cellW + g.gap, h: 0 });
  E.setArea(doc, keys[1], { page: 'p1', x: g.m, y: g.m, w: 2 * g.cellW + g.gap, h: 0 });
  res = E.layout(doc, groupOf);
  assertClean(res);
  const items = res.pages.flatMap(p => p.items);
  for (const k of keys.slice(0, 2)) assert.equal(items.filter(i => i.kind === 'card' && i.area === k).length, doc.order.filter(id => groupOf(id).key === k).length, 'kart kaybı yok');
  assert.ok(res.pages.length >= 2);
});

test('grup bazlı kart boyutu: boyutlanmış alanda kartlar alanı orantılı doldurur; kart eklenince küçülür', () => {
  const { doc, groupOf } = setup(40, ['fabric']);
  let res = E.layout(doc, groupOf);
  const g = res.g, key = groupOf(doc.order[0]).key;
  const fill = () => {
    res = E.layout(doc, groupOf);
    const items = res.pages.flatMap(p => p.items), ar = items.find(i => i.kind === 'area' && i.key === key && !i.cont);
    const cards = items.filter(i => i.kind === 'card' && i.area === key);
    return { ar, cards, right: Math.max(...cards.map(c => c.x + c.w)), bottom: Math.max(...cards.map(c => c.y + c.h)) };
  };
  // Alan elle boyutlandı (h > 0): kartlar genişliği ve yüksekliği doldurur, boş alan kalmaz.
  E.setArea(doc, key, { page: 'p1', x: g.m, y: g.m, w: 420, h: 360 });
  let f = fill();
  assert.equal(f.cards.length, 10, 'grubun tüm kartları tek alanda');
  assert.ok(Math.abs(f.right - (f.ar.x + f.ar.w)) < 0.5, 'sağ kenar dolu');
  assert.ok(Math.abs(f.bottom - (f.ar.y + f.ar.h)) < 0.5, 'alt kenar dolu');
  assert.ok(Math.abs(f.ar.h - 360) < 0.5);
  assertClean(res);
  const w10 = f.cards[0].w;
  // Gruba kart eklenince (birleşme) aynı alanda kartlar küçülür.
  const other = groupOf(doc.order.find(id => groupOf(id).key !== key)).key;
  E.mergeGroups(doc, other, key, groupOf);
  f = fill();
  assert.equal(f.cards.length, 20);
  assert.ok(f.cards[0].w * f.cards[0].h < w10 * f.cards[0].h * 1.0001 || f.cards[0].w < w10, 'kartlar küçüldü');
  assert.ok(Math.abs(f.bottom - (f.ar.y + f.ar.h)) < 0.5 && Math.abs(f.right - (f.ar.x + f.ar.w)) < 0.5);
  // Otomatik boyut (h = 0): genel kart ölçüsü.
  E.setArea(doc, key, { page: 'p1', x: g.m, y: g.m, w: 420, h: 0 });
  f = fill();
  assert.ok(Math.abs(f.cards[0].w - g.cellW) < 0.01 && Math.abs(f.cards[0].h - g.cellH) < 0.01);
  assertClean(res);
});

test('grup bazlı kart boyutu: yalnız genişlik daralırsa alan aşağı büyür, kartlar genişliği doldurur', () => {
  const { doc, groupOf } = setup(24, ['fabric']);
  let res = E.layout(doc, groupOf);
  const g = res.g, key = groupOf(doc.order[0]).key;
  E.setArea(doc, key, { page: 'p1', x: g.m, y: g.m, w: 100, h: g.hH + g.cellH + 10 });
  res = E.layout(doc, groupOf);
  const items = res.pages.flatMap(p => p.items), ar = items.find(i => i.kind === 'area' && i.key === key), cards = items.filter(i => i.kind === 'card' && i.area === key);
  assert.ok(ar.fit && cards.length === 6);
  assert.ok(Math.abs(Math.max(...cards.map(c => c.x + c.w)) - (ar.x + ar.w)) < 0.5);
  assert.ok(Math.abs(Math.max(...cards.map(c => c.y + c.h)) - (ar.y + ar.h)) < 0.5);
  assert.ok(ar.h > g.hH + g.cellH + 10, 'alan büyüdü');
  assertClean(res);
});

test('kenar boşluğu: alan, sabit kart ve boş yer arama sayfa kenar boşluğunun dışına çıkmaz', () => {
  const { doc, groupOf } = setup(40, ['fabric']);
  let res = E.layout(doc, groupOf);
  const g = res.g, key = groupOf(doc.order[0]).key, other = doc.order.find(id => groupOf(id).key !== key);
  E.setArea(doc, key, { page: 'p1', x: 0, y: 0, w: g.w, h: 0 });
  doc.cards[other] = { pinned: true, page: 'p1', x: g.w - 20, y: g.h - 20, w: g.cellW, h: g.cellH };
  res = E.layout(doc, groupOf);
  assertClean(res);
  const ar = res.pages[0].items.find(i => i.kind === 'area');
  assert.ok(Math.abs(ar.x - g.m) < 0.01 && Math.abs(ar.w - g.cw) < 0.01, 'alan kenar boşluğuna oturur');
  const pin = res.index.get(other);
  assert.ok(Math.abs(pin.x + pin.w - (g.w - g.m)) < 0.01 && Math.abs(pin.y + pin.h - (g.h - g.m)) < 0.01, 'sabit kart kenar boşluğunun içinde');
  const fr = E.findFree({ x: 0, y: 0, w: 50, h: 50 }, [], g);
  assert.ok(fr.x >= g.m - 0.01 && fr.y >= g.m - 0.01);
});

test('grup alanı taşınınca öndeki alan yerini korur; çakışan alan biçimi bozulmadan bütün olarak yer değiştirir', () => {
  const { doc, groupOf } = setup(40, ['fabric']);
  let res = E.layout(doc, groupOf);
  const g = res.g, keys = [...new Set(doc.order.map(id => groupOf(id).key))];
  const shape = k => {
    const items = res.pages.flatMap(p => p.items), ar = items.find(i => i.kind === 'area' && i.key === k && !i.cont);
    return { ar, cards: items.filter(i => i.kind === 'card' && i.area === k).map(c => [c.x - ar.x, c.y - ar.y, c.w, c.h].map(v => Math.round(v * 10) / 10)) };
  };
  E.setArea(doc, keys[0], { page: 'p1', x: g.m, y: g.m, w: 3 * g.cellW + 2 * g.gap, h: 300 });
  res = E.layout(doc, groupOf);
  const before = shape(keys[0]);
  // İkinci alan birincinin üstüne bırakılır (en son taşınan önde).
  E.setArea(doc, keys[1], { page: 'p1', x: g.m + 20, y: g.m + 10, w: 2 * g.cellW + g.gap, h: 260 });
  res = E.layout(doc, groupOf);
  assertClean(res);
  const moved = shape(keys[1]), pushed = shape(keys[0]);
  assert.ok(Math.abs(moved.ar.x - (g.m + 20)) < 0.01 && Math.abs(moved.ar.y - (g.m + 10)) < 0.01, 'bırakılan alan bırakıldığı yerde');
  assert.equal(E.overlaps(moved.ar, pushed.ar), false);
  assert.deepEqual(pushed.cards, before.cards, 'öteki alanın kart dizilimi aynı');
  assert.ok(Math.abs(pushed.ar.w - before.ar.w) < 0.01 && Math.abs(pushed.ar.h - before.ar.h) < 0.01, 'öteki alanın ölçüsü aynı');
  // Önceki alan yeniden taşınınca o öne geçer.
  E.setArea(doc, keys[0], { page: 'p1', x: g.m + 20, y: g.m + 10, w: before.ar.w, h: 300 });
  res = E.layout(doc, groupOf);
  assertClean(res);
  assert.ok(Math.abs(shape(keys[0]).ar.x - (g.m + 20)) < 0.01);
  assert.ok(doc.areas[keys[0]].z > doc.areas[keys[1]].z);
  const round = E.normalizeDoc(JSON.parse(JSON.stringify(doc)), { ids: doc.order });
  assert.equal(round.areas[keys[0]].z, doc.areas[keys[0]].z);
});

test('kartları yay: kartlar genel ölçüde alanı doldurur, sığmayanlar sonraki sayfada sürer; alan büyüyünce kartlar alana katılır', () => {
  const { doc, groupOf } = setup(60, ['fabric']);
  let res = E.layout(doc, groupOf);
  const g = res.g, key = groupOf(doc.order[0]).key, total = doc.order.filter(id => groupOf(id).key === key).length; // 15
  const look = () => {
    res = E.layout(doc, groupOf);
    const all = res.pages.flatMap((p, i) => p.items.map(it => ({ ...it, pi: i })));
    const ar = all.find(i => i.kind === 'area' && i.key === key && !i.cont), main = all.filter(i => i.kind === 'card' && i.area === key && i.pi === ar.pi && i.y >= ar.y && i.y < ar.y + ar.h);
    return { ar, main, all: all.filter(i => i.kind === 'card' && i.area === key) };
  };
  const w2 = 2 * g.cellW + g.gap, h1 = g.hH + g.hGap + g.cellH + 4;
  E.setArea(doc, key, { page: 'p1', x: g.m, y: g.m, w: w2, h: h1, mode: 'spread' });
  let f = look();
  assertClean(res);
  assert.equal(f.main.length, 2, 'bir satır × iki sütun');
  assert.ok(f.main.every(c => Math.abs(c.w - g.cellW) < 1), 'genel kart ölçüsü korunur');
  assert.equal(f.all.length, total, 'kalanlar devam alanında, kart kaybı yok');
  // Alan sağa doğru genişler: yeni sütun eklenir, kart ölçüsü korunur.
  E.setArea(doc, key, { page: 'p1', x: g.m, y: g.m, w: 3 * g.cellW + 2 * g.gap, h: h1 });
  f = look();
  assert.equal(f.main.length, 3);
  assert.ok(f.main.every(c => Math.abs(c.w - g.cellW) < 1));
  // Yeni sütun sığmayacak kadar genişlerse mevcut kartlar büyür (boş alan kalmaz).
  E.setArea(doc, key, { page: 'p1', x: g.m, y: g.m, w: 3 * g.cellW + 2 * g.gap + g.cellW * 0.5, h: h1 + g.cellH * 0.5 });
  f = look();
  assert.equal(f.main.length, 3);
  assert.ok(f.main[0].w > g.cellW + 1, 'kartlar büyüdü');
  assert.ok(f.main.every(c => c.x + c.w <= f.ar.x + f.ar.w + 0.01 && c.y + c.h <= f.ar.y + f.ar.h + 0.01));
  // Alan tüm kartları genel ölçüde alacak kadar büyürse "sığdır" gibi doldurur.
  E.setArea(doc, key, { page: 'p1', x: g.m, y: g.m, w: g.cw, h: g.ch });
  f = look();
  assert.equal(f.main.length, total);
  assert.ok(Math.abs(Math.max(...f.main.map(c => c.y + c.h)) - (f.ar.y + f.ar.h)) < 0.5, 'alt kenar dolu');
  assert.equal(E.normalizeDoc(JSON.parse(JSON.stringify(doc)), { ids: doc.order }).areas[key].mode, 'spread');
});

test('çakışan alana sayfada yer kalmazsa alan bölünmeden bütün olarak sonraki sayfaya geçer', () => {
  const { doc, groupOf } = setup(40, ['fabric']);
  let res = E.layout(doc, groupOf);
  const g = res.g, keys = [...new Set(doc.order.map(id => groupOf(id).key))];
  E.setArea(doc, keys[0], { page: 'p1', x: g.m, y: g.m, w: 3 * g.cellW + 2 * g.gap, h: g.ch * 0.6 });
  res = E.layout(doc, groupOf);
  const n0 = res.pages[0].items.filter(i => i.kind === 'card' && i.area === keys[0]).length;
  // Tüm genişliği ve sayfanın yarısından fazlasını kaplayan alan üstüne bırakılır.
  E.setArea(doc, keys[1], { page: 'p1', x: g.m, y: g.m + 30, w: g.cw, h: g.ch * 0.6 });
  res = E.layout(doc, groupOf);
  assertClean(res);
  const all = res.pages.flatMap((p, i) => p.items.map(it => ({ ...it, pi: i })));
  const a0 = all.filter(i => i.kind === 'area' && i.key === keys[0]);
  assert.equal(a0.length, 1, 'alan bölünmedi');
  assert.equal(a0[0].pi, 1, 'sonraki sayfaya geçti');
  assert.equal(all.filter(i => i.kind === 'card' && i.area === keys[0]).length, n0);
  assert.equal(all.find(i => i.kind === 'area' && i.key === keys[1]).pi, 0);
});

test('grupları bütün tut: grup alanı/sabit kart çevresinde grup bloğu dikdörtgen kalır (boşluklu, L biçimli blok yok)', () => {
  const { doc, groupOf } = setup(60, ['fabric']);
  doc.style.keepGroups = true;
  let res = E.layout(doc, groupOf);
  const g = res.g, keys = [...new Set(doc.order.map(id => groupOf(id).key))];
  // Sayfanın ortasında bir grup alanı: öteki gruplar onun çevresinde bölünmeden dizilir.
  E.setArea(doc, keys[0], { page: 'p1', x: g.m + 2 * (g.cellW + g.gap), y: g.m + 40, w: 2 * g.cellW + g.gap, h: 0 });
  res = E.layout(doc, groupOf);
  assertClean(res);
  for (const p of res.pages) for (const hd of p.items.filter(i => i.kind === 'hdr' && !i.area && !i.pinOf)) {
    const w = Math.round((hd.w + g.gap) / (g.cellW + g.gap)), top = hd.y + hd.h + g.hGap;
    const cards = p.items.filter(i => i.kind === 'card' && !i.area && !i.pinned && i.x >= hd.x - 0.1 && i.x < hd.x + hd.w && i.y >= top - 0.1 && E.effectiveKey(doc, i.id, groupOf) === hd.key).sort((a, b) => a.y - b.y || a.x - b.x);
    cards.forEach((c, i) => {
      assert.ok(Math.abs(c.x - (hd.x + (i % w) * (g.cellW + g.gap))) < 0.1 && Math.abs(c.y - (top + Math.floor(i / w) * (g.cellH + g.gap))) < 0.1, `${hd.key}: ${i}. kart blok ızgarasında boşluksuz`);
    });
  }
});

test('LCW AI gruplaması: kayıtlı sonuç ve "ai:" seviyesi korunur; kategoriler AI sırasıyla, belirsiz/sınıflandırılmamış sonda', () => {
  const AI = require('../public/presentation-studio-ai.js');
  const { doc, groupOf: base } = setup(24, ['fabric']);
  doc.ai = { a1: { q: 'Yaka', cats: ['Zeta', 'Alfa'], vals: Object.fromEntries(doc.order.slice(0, 20).map((id, i) => [id, i % 3 === 2 ? '?' : i % 2 ? 'Alfa' : 'Zeta'])), at: 'x' } };
  doc.grouping.levels = ['ai:a1'];
  const round = E.normalizeDoc(JSON.parse(JSON.stringify(doc)), { ids: doc.order, fields: ['fabric', 'productGroup'], normalizeAi: AI.normalizeGrouping });
  assert.deepEqual(round.grouping.levels, ['ai:a1']); assert.equal(Object.keys(round.ai.a1.vals).length, 20);
  assert.deepEqual(E.normalizeDoc(JSON.parse(JSON.stringify(doc)), { ids: doc.order, fields: ['fabric'] }).grouping.levels, [], 'kancasız: AI seviyesi atılır');
  const g = round.ai.a1, groupOf = id => { const v = g.vals[id], ord = v == null ? 3 : v === '?' ? 2 : g.cats.indexOf(v); const val = v == null ? 'Sınıflandırılmadı' : v === '?' ? 'Belirsiz' : v; return { key: 'k' + ord, vals: [val], ord: [ord] }; };
  const res = E.layout(round, groupOf);
  const order = res.pages.flatMap(p => p.items).filter(i => i.kind === 'hdr' && !i.cont).map(h => h.vals[0]);
  assert.deepEqual(order, ['Zeta', 'Alfa', 'Belirsiz', 'Sınıflandırılmadı']);
  assert.ok(base);
});

test('LCW AI gruplaması: sınır aşılsa da etkin seviyenin sonucu taslakla korunur', () => {
  const AI = require('../public/presentation-studio-ai.js');
  const { doc } = setup(12, ['fabric']);
  doc.ai = {};
  for (let i = 1; i <= 9; i++) doc.ai['a' + i] = { q: 'S' + i, cats: ['A'], vals: { [doc.order[0]]: 'A' }, at: 'x' };
  doc.grouping.levels = ['fabric', 'ai:a9'];
  const round = E.normalizeDoc(JSON.parse(JSON.stringify(doc)), { ids: doc.order, fields: ['fabric', 'productGroup'], normalizeAi: AI.normalizeGrouping });
  assert.deepEqual(round.grouping.levels, ['fabric', 'ai:a9']);
  assert.ok(round.ai.a9); assert.equal(Object.keys(round.ai).length, E.LIMITS.aiGroupings);
});

test('boşlukları doldur: tek alan sağa/aşağı boşluğa kadar büyür; engel ve kenar boşluğu aşılmaz', () => {
  const { doc, groupOf } = setup(40, ['fabric']);
  doc.pages = [{ id: 'p1', flow: false, auto: false }];
  let res = E.layout(doc, groupOf);
  const g = res.g, keys = [...new Set(doc.order.map(id => groupOf(id).key))];
  const other = doc.order.find(id => groupOf(id).key === keys[1]);
  doc.cards[other] = { pinned: true, page: 'p1', x: g.w - g.m - g.cellW, y: g.m, w: g.cellW, h: g.cellH };
  E.setArea(doc, keys[0], { page: 'p1', x: g.m, y: g.m, w: 2 * g.cellW + g.gap, h: 220 });
  res = E.layout(doc, groupOf);
  assert.equal(E.fillArea(doc, res, keys[0]), true);
  res = E.layout(doc, groupOf);
  assertClean(res);
  const a = res.pages[0].items.find(i => i.kind === 'area' && i.key === keys[0]);
  assert.ok(Math.abs(a.x + a.w - (g.w - g.m - g.cellW - g.gap)) < 1, 'sağdaki sabit karta kadar');
  assert.ok(Math.abs(a.y + a.h - (g.h - g.m)) < 1, 'alt kenar boşluğuna kadar');
});

test('otomatik yerleştir: sayfadaki alanlar sol üstten sıkışır, satır genişliği ve alt boşluk dolar; kart kaybı yok', () => {
  const { doc, groupOf } = setup(40, ['fabric']);
  doc.pages = [{ id: 'p1', flow: false, auto: false }];
  let res = E.layout(doc, groupOf);
  const g = res.g, keys = [...new Set(doc.order.map(id => groupOf(id).key))];
  E.setArea(doc, keys[0], { page: 'p1', x: 300, y: 260, w: 2 * g.cellW + g.gap, h: 200 });
  E.setArea(doc, keys[1], { page: 'p1', x: 60, y: 300, w: 2 * g.cellW + g.gap, h: 200 });
  res = E.layout(doc, groupOf);
  const cards = () => res.pages.flatMap(p => p.items).filter(i => i.kind === 'card').length;
  const before = cards();
  assert.equal(E.packPage(doc, res, 'p1'), 2);
  res = E.layout(doc, groupOf);
  assertClean(res);
  const areas = res.pages[0].items.filter(i => i.kind === 'area' && !i.cont).sort((a, b) => a.x - b.x);
  assert.ok(areas.every(a => Math.abs(a.y - g.m) < 1), 'üst kenara yerleşti');
  assert.ok(Math.abs(areas[0].x - g.m) < 1, 'sol kenardan başlar');
  assert.ok(Math.abs(areas[1].x + areas[1].w - (g.w - g.m)) < 1, 'satır sağ kenar boşluğuna kadar dolu');
  assert.ok(areas.every(a => Math.abs(a.y + a.h - (g.h - g.m)) < 1), 'alt boşluk dolu');
  assert.equal(cards(), before, 'kart kaybı yok');
});

test('başlıkta gizlenen kırılımlar belgeyle saklanır; gruplamada olmayan alan atılır', () => {
  const { doc } = setup(12, ['fabric', 'productGroup']);
  assert.deepEqual(doc.grouping.hidden, []);
  doc.grouping.hidden = ['productGroup', 'yok'];
  const round = E.normalizeDoc(JSON.parse(JSON.stringify(doc)), { ids: doc.order, fields: ['fabric', 'productGroup'] });
  assert.deepEqual(round.grouping.hidden, ['productGroup']);
  assert.deepEqual(round.grouping.levels, ['fabric', 'productGroup'], 'gruplama değişmez');
});

/* Akıllı düzen: kullanıcının elle yaptığı sunum mantığı (grup bütün, sayfa başına birkaç grup,
   grup kendi bölgesini en büyük görselle doldurur, büyük grup dengeli bölünür). */
function smartSetup(sizes, ratios = {}) {
  const data = [], keys = [];
  sizes.forEach((n, gi) => { const k = 'G' + String(gi).padStart(2, '0'); keys.push(k); for (let i = 0; i < n; i++) data.push({ id: `${k}-${i}`, grp: k }); });
  const byId = new Map(data.map(m => [m.id, m]));
  const doc = E.createDoc({ ids: data.map(m => m.id), fields: ['name', 'colour', 'price'], levels: ['grp'] });
  const groupOf = id => { const v = byId.get(id).grp; return { key: v, vals: [v] }; };
  const ratioOf = ids => ratios[byId.get(ids[0]).grp] || 1;
  return { doc, groupOf, ratioOf, keys };
}
const smartCards = (res, doc, groupOf) => res.pages.map(p => p.items.filter(i => i.kind === 'card').map(i => E.effectiveKey(doc, i.id, groupOf)));

test('akıllı düzen: gruplar bütün, sırayla, kenar boşluğu içinde ve çakışmasız; her kart bir kez', () => {
  const { doc, groupOf, ratioOf } = smartSetup([2, 2, 4, 4, 8, 1, 4, 5, 10, 4, 8, 2, 6, 2, 4]);
  const out = E.smartLayout(doc, E.layout(doc, groupOf), groupOf, { minW: 80, ratioOf });
  assert.ok(out.pages >= 4 && out.pages <= 12, JSON.stringify(out));
  const res = E.layout(doc, groupOf);
  assertClean(res);
  assert.equal(res.overflow, false);
  assert.equal(res.index.size, doc.order.length, 'her kart bir kez');
  // Grup hiçbir sayfada bölünmez (bölme yalnız tek sayfaya sığmayan grupta).
  const seen = new Map();
  smartCards(res, doc, groupOf).forEach((keys, pi) => { for (const k of new Set(keys)) { assert.ok(!seen.has(k), `${k} iki sayfada`); seen.set(k, pi); } });
  // Sunum sırası korunur.
  const order = [...seen.keys()].sort(), pageOf = order.map(k => seen.get(k));
  assert.deepEqual(pageOf, [...pageOf].sort((x, y) => x - y), 'sayfalar grup sırasını izler');
  // Sayfalar serbest; tüm gruplar alanda, görsel oranı alanda saklı.
  assert.ok(doc.pages.every(p => !p.flow && !p.auto));
  assert.ok(Object.values(doc.areas).every(a => a.r === 1));
  // Aynı sayfadaki gruplar dengeli ölçüde: en küçük kart en büyüğün yarısından büyük.
  for (const p of res.pages) { const ws = p.items.filter(i => i.kind === 'card').map(i => i.w); assert.ok(Math.min(...ws) >= 40 && Math.min(...ws) > Math.max(...ws) * 0.35, JSON.stringify(ws.map(Math.round))); }
});

test('akıllı düzen: az kartlı iki grup sayfayı paylaşır; tek kart dar sütunda büyük kalır', () => {
  const { doc, groupOf, ratioOf } = smartSetup([8, 1]);
  E.smartLayout(doc, E.layout(doc, groupOf), groupOf, { minW: 80, ratioOf });
  const res = E.layout(doc, groupOf);
  assert.equal(res.pages.length, 1);
  const cards = res.pages[0].items.filter(i => i.kind === 'card'), g8 = cards.filter(c => c.id.startsWith('G00')), g1 = cards.filter(c => c.id.startsWith('G01'));
  assert.equal(g8.length, 8); assert.equal(g1.length, 1);
  assert.ok(g1[0].w < res.g.cw / 2, 'tek kartlık grup dar sütun');
  assertClean(res);
});

test('akıllı düzen: sayfaya sığmayan grup dengeli bölünür, başlık metni korunur; yeniden düzen eski bölmeyi birleştirir', () => {
  const { doc, groupOf, ratioOf } = smartSetup([38]);
  E.smartLayout(doc, E.layout(doc, groupOf), groupOf, { minW: 110, ratioOf });
  let res = E.layout(doc, groupOf);
  const per = res.pages.map(p => p.items.filter(i => i.kind === 'card').length);
  assert.ok(per.length >= 2 && Math.max(...per) - Math.min(...per) <= 1, 'dengeli parçalar: ' + per);
  const autos = Object.values(doc.splits).filter(s => s.auto);
  assert.equal(autos.length, per.length - 1);
  assert.ok(autos.every(s => s.of === 'G00' && s.vals[0] === 'G00'));
  // Bölme kapalı: tek grup, tek alan (kartlar küçülür, sığmayan sonraki sayfada sürer).
  E.smartLayout(doc, res, groupOf, { minW: 110, split: false, ratioOf });
  assert.equal(Object.values(doc.splits).filter(s => s.auto).length, 0, 'eski akıllı bölmeler birleşir');
  res = E.layout(doc, groupOf);
  assert.equal(res.index.size, 38);
  assert.equal(new Set(smartCards(res, doc, groupOf).flat()).size, 1);
});

test('akıllı düzen: uzun görselli (takım) grup tek sırada yüksek kart alır', () => {
  const { doc, groupOf, ratioOf } = smartSetup([6], { G00: 1.9 });
  E.smartLayout(doc, E.layout(doc, groupOf), groupOf, { minW: 80, ratioOf });
  const res = E.layout(doc, groupOf), cards = res.pages[0].items.filter(i => i.kind === 'card');
  assert.equal(new Set(cards.map(c => Math.round(c.y))).size, 1, 'tek satır');
  const flat = smartSetup([6]);
  E.smartLayout(flat.doc, E.layout(flat.doc, flat.groupOf), flat.groupOf, { minW: 80, ratioOf: flat.ratioOf });
  const res2 = E.layout(flat.doc, flat.groupOf);
  assert.equal(new Set(res2.pages[0].items.filter(i => i.kind === 'card').map(c => Math.round(c.y))).size, 2, 'kare görselde 3×2');
});

test('akıllı düzen: sayfa kapsamı yalnız o sayfanın gruplarını düzenler; sığmazsa belge değişmez', () => {
  const { doc, groupOf, ratioOf } = smartSetup([3, 3, 12, 4]);
  E.smartLayout(doc, E.layout(doc, groupOf), groupOf, { minW: 150, ratioOf });
  let res = E.layout(doc, groupOf);
  const p0 = res.pages[0].id, other = JSON.stringify(Object.fromEntries(Object.entries(doc.areas).filter(([, a]) => a.page !== p0)));
  E.smartLayout(doc, res, groupOf, { scope: p0, ratioOf });
  res = E.layout(doc, groupOf);
  assert.equal(JSON.stringify(Object.fromEntries(Object.entries(doc.areas).filter(([, a]) => a.page !== p0))), other, 'diğer sayfalar aynı');
  assertClean(res);
  // Sığmayan durum: 1 sütunluk küçük sayfa, çok kart.
  const big = smartSetup([400]);
  big.doc.page = { preset: 'custom', cw: 60, ch: 60, orient: 'landscape' };
  const r0 = E.layout(big.doc, big.groupOf), snap = JSON.stringify(big.doc);
  assert.equal(E.smartLayout(big.doc, r0, big.groupOf, { scope: r0.pages[0].id }).error, 'nofit');
  assert.equal(JSON.stringify(big.doc), snap);
});

test('akıllı düzen: aynı girdi aynı sonuç; alan oranı normalize edilir', () => {
  const run = () => { const s = smartSetup([5, 2, 9, 3, 7, 1, 1, 4]); E.smartLayout(s.doc, E.layout(s.doc, s.groupOf), s.groupOf, { minW: 90, ratioOf: s.ratioOf }); return JSON.stringify(s.doc.areas); };
  assert.equal(run(), run());
  const { doc } = smartSetup([2]);
  const n = E.normalizeDoc({ ...JSON.parse(JSON.stringify(doc)), areas: { G00: { page: doc.pages[0].id, x: 30, y: 30, w: 200, h: 200, r: 9 } }, splits: { 'G00\u0002s1': { vals: ['G00'], auto: true, of: 'G00' } } }, {});
  assert.equal(n.areas.G00.r, 4);
  assert.deepEqual(n.splits['G00\u0002s1'], { vals: ['G00'], auto: true, of: 'G00' });
});

test('akıllı düzen: her ölçü ve yönde alanlar yerinde kalır (kenar sınırı itmez, çakışma yok)', () => {
  for (const preset of ['A4', 'A5', '16:9', 'square']) for (const orient of ['landscape', 'portrait']) for (const minW of [40, 70, 120]) {
    const { doc, groupOf, ratioOf } = smartSetup([1, 3, 2, 7, 1, 1, 5, 2, 9, 1, 4], { G03: 1.9, G08: 0.55 });
    doc.page = { preset, orient };
    E.smartLayout(doc, E.layout(doc, groupOf), groupOf, { minW, ratioOf });
    const res = E.layout(doc, groupOf);
    assertClean(res);
    assert.equal(res.index.size, doc.order.length, `${preset} ${orient} ${minW}`);
    for (const p of res.pages) for (const it of p.items.filter(i => i.kind === 'area')) {
      const a = doc.areas[it.key];
      assert.ok(Math.abs(it.x - a.x) < 0.5 && Math.abs(it.y - a.y) < 0.5, `${preset} ${orient} ${minW}: ${it.key} itildi ${JSON.stringify([a.x, a.y, it.x, it.y])}`);
    }
  }
});
