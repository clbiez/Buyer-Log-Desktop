'use strict';
/* Akış J (2026-12-06): "Tümü" (sanal pencere) kipinde okuma modeli penceresi gelince gövde
   yalnız çizili aralıktaki bir satır değiştiyse yeniden kurulur. Uzak kaydırmada istenen pencerenin
   ±2 komşusu ön-getirilir; eski yol her gelen pencere için aynı satırları baştan çiziyordu
   (adım başına 1–2 gereksiz ~150–200 ms boyama). Üretimdeki setupVirtualizedBody ve
   cpRM/ordersRM yeniden boyama zamanlayıcıları vm'de, sahte gövdeyle çalıştırılır. */
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { extractFunction } = require('./helpers/app-main-functions');
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');

function makeWorld(kind) {
  const paints = [], frames = [];
  const flush = () => { while (frames.length) frames.shift()(); };
  const scrollHost = { clientHeight: 520, scrollTop: 0, addEventListener() {}, querySelector: () => tbody };
  const tbody = {
    rows: [], _virtualState: null,
    replaceChildren(frag) { this.rows = frag.children; paints.push(frag.children.map(r => r.key)); },
    querySelector() { return this.rows[0] || null; },
    set innerHTML(_) { this.rows = []; },
  };
  const table = { id: kind + 'Table', tBodies: [tbody], closest: () => scrollHost };
  const ctx = vm.createContext({
    Math, Map, Set, WeakMap, Array,
    document: {
      createDocumentFragment: () => ({ children: [], appendChild(n) { if (n.key !== undefined) this.children.push(n); } }),
      createElement: () => ({ className: '', innerHTML: '' }),
      getElementById: id => (id === table.id ? table : null),
    },
    window: { requestAnimationFrame: fn => { frames.push(fn); return frames.length; } },
    requestAnimationFrame: fn => { frames.push(fn); return frames.length; },
    BLImageRuntime: { adoptLoaded() {}, release() {} },
    seedVirtualRowHeight: () => 26,
    currentActiveTab: () => kind,
  });
  const RM = kind === 'cp' ? 'cpRM' : 'ordersRM';
  vm.runInContext(`const VIRTUALIZE_BUFFER_ROWS=15;const _pendingTableRenders=new Map();const _tableRangeViews=new WeakMap();
    const ${RM}={rows:null,repaintFrame:0};
    ${extractFunction(SOURCE, 'setupVirtualizedBody')}
    ${extractFunction(SOURCE, RM + 'ScheduleRepaint')}
    globalThis.rm=${RM};globalThis.setup=setupVirtualizedBody;globalThis.schedule=${RM}ScheduleRepaint;`, ctx);
  // Zamanlayıcı kareyi ister; kare ayrı çalışır (gerçek rAF gibi).
  ctx.repaint = () => { ctx.schedule(); flush(); };
  const rows = Array.from({ length: 3000 }, (_, i) => ({ _rmPending: true, _rmIndex: i }));
  ctx.rm.rows = rows; table._blRenderedRowsSource = rows;
  ctx.setup(tbody, table, rows, (row, i) => ({ key: (row._rmPending ? 'p' : 'r') + i }), 54);
  return { ctx, rows, paints, scrollHost, tbody, place(from, to) { for (let i = from; i < to; i++) rows[i] = { _rmIndex: i }; } };
}

for (const kind of ['cp', 'orders']) {
  test(`${kind}: neighbour window outside the painted range does not rebuild the virtual body`, () => {
    const w = makeWorld(kind);
    w.scrollHost.scrollTop = 1294 * 26; w.tbody._virtualState.paint();
    assert.equal(w.paints.length, 2);
    const state = w.tbody._virtualState, [start, end] = [state.renderedStart, state.renderedEnd];
    assert.ok(start >= 1200 && end <= 1400, 'painted range lies inside window 6');
    // Pencere 6 (gerekli) gelir: çizili satırlar değişti → bir boyama, bekleyen satır kalmaz.
    w.place(1200, 1400); w.ctx.repaint();
    assert.equal(w.paints.length, 3);
    assert.ok(w.paints[2].every(k => k[0] === 'r'), 'loaded rows painted');
    // Komşu pencereler (4, 5, 7, 8) gelir: çizili aralık aynı nesneler → gövde yeniden kurulmaz.
    for (const [from, to] of [[800, 1000], [1000, 1200], [1400, 1600], [1600, 1800]]) { w.place(from, to); w.ctx.repaint(); }
    assert.equal(w.paints.length, 3, 'prefetched neighbour windows must not repaint identical rows');
    assert.equal(state.renderedStart, start); assert.equal(state.renderedEnd, end);
  });

  test(`${kind}: a window that replaces any painted row still repaints, and scrolling still paints the new range`, () => {
    const w = makeWorld(kind);
    const state = w.tbody._virtualState;
    assert.equal(w.paints.length, 1);
    // Çizili aralığın son satırını içeren pencere: tek satır değişse bile yeniden boyanır.
    const last = state.renderedEnd - 1;
    w.rows[last] = { _rmIndex: last }; w.ctx.repaint();
    assert.equal(w.paints.length, 2);
    assert.equal(w.paints[1][w.paints[1].length - 1], 'r' + last);
    // Değişiklik yok → boyama yok; kaydırma pencereyi değiştirdiyse zamanlayıcı da çizer (eski davranış).
    w.ctx.repaint(); assert.equal(w.paints.length, 2);
    w.scrollHost.scrollTop = 500 * 26; w.ctx.repaint();
    assert.equal(w.paints.length, 3);
    assert.ok(state.renderedStart > 400);
  });
}

test('both read-model repaint schedulers use the changed-rows repaint, not an unconditional rebuild', () => {
  for (const fn of ['cpRMScheduleRepaint', 'ordersRMScheduleRepaint']) {
    const src = extractFunction(SOURCE, fn);
    assert.match(src, /virtual\.repaintIfRowsChanged\(\)/, fn);
    assert.doesNotMatch(src, /virtual\.renderedStart=-1/, fn);
  }
});
