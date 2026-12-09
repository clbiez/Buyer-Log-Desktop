'use strict';
/* Genel Bakış widget değer filtrelerinde "Tümünü seç" (OAB Küp, FOB Sonrası,
   TR/YD, INTAKE). Görünen değerler topluca seçilir/kaldırılır; seçim sınırı
   aşılırsa Uygula kapanır, değerler sessizce kesilmez. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = file => fs.readFileSync(path.join(PUBLIC, file), 'utf8');
const api = require('../public/filter-value-select.js');
const text = (tr) => tr;

/* Yalnız attach'in kullandığı DOM yüzeyi. */
function el(tag, cls = '') {
  const node = {
    tag, className: cls, dataset: {}, hidden: false, disabled: false, textContent: '', title: '', children: [], listeners: {}, attrs: {},
    setAttribute(name, value) { this.attrs[name] = value; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    emit(type, event) { (this.listeners[type] || []).forEach(fn => fn(event)); },
    prepend(child) { this.children.unshift(child); },
    before(child) { this.beforeNode = child; },
  };
  return node;
}
function setup(values, selectedValues = [], max = 500) {
  const apply = el('button', 'tbtn primary');
  const actions = el('div', 'intakeFilterActions');
  actions.children.push(apply);
  actions.querySelector = sel => (sel === '.primary' ? apply : null);
  let shown = values.map(value => ({ value }));
  const list = el('div', 'intakeFilterValues');
  list.querySelectorAll = () => shown;
  const popover = el('div', 'intakeFilterPopover');
  popover.querySelector = sel => (sel === '.intakeFilterActions' ? actions : null);
  const selected = new Set(selectedValues);
  let draws = 0;
  global.document = { createElement: tag => el(tag) };
  const handle = api.attach({ popover, list, selected, redraw: () => { draws += 1; }, max, text });
  const button = actions.children[0];
  return { handle, button, apply, actions, selected, popover, setShown: next => { shown = next.map(value => ({ value })); }, draws: () => draws };
}

test('saf hesap: görünenler seçili değilse hepsini seçer, hepsi seçiliyse yalnız görünenleri kaldırır', () => {
  const selected = new Set(['GİZLİ']);
  assert.equal(api.toggleVisible(selected, ['A', 'B']), true);
  assert.deepEqual([...selected].sort(), ['A', 'B', 'GİZLİ']);
  assert.equal(api.allSelected(selected, ['A', 'B']), true);
  assert.equal(api.toggleVisible(selected, ['A', 'B']), false);
  assert.deepEqual([...selected], ['GİZLİ'], 'aramada görünmeyen seçim korunur');
  assert.equal(api.allSelected(selected, []), false, 'boş liste tümü seçili sayılmaz');
  assert.equal(api.overLimit(new Set(['a', 'b', 'c']), 2), true);
  assert.equal(api.overLimit(new Set(['a', 'b']), 2), false);
});

test('düğme Temizle/Uygula satırının başına eklenir ve tıklanınca görünenleri seçip kaldırır', () => {
  const ctx = setup(['BANGLADEŞ', 'ÇİN']);
  assert.equal(ctx.button.className, 'tbtn intakeFilterSelectAll');
  assert.equal(ctx.button.textContent, 'Tümünü seç');
  ctx.button.emit('click');
  assert.deepEqual([...ctx.selected], ['BANGLADEŞ', 'ÇİN']);
  assert.equal(ctx.draws(), 1, 'liste yeniden çizilir');
  assert.equal(ctx.button.textContent, 'Seçimi kaldır');
  ctx.button.emit('click');
  assert.equal(ctx.selected.size, 0);
  assert.equal(ctx.button.textContent, 'Tümünü seç');
});

test('arama sonucu boşsa düğme kapalıdır; tek tek işaretleme etiketi günceller', () => {
  const ctx = setup(['A', 'B'], ['A']);
  assert.equal(ctx.button.textContent, 'Tümünü seç');
  ctx.selected.add('B');
  ctx.popover.emit('change', { target: { matches: () => true } });
  assert.equal(ctx.button.textContent, 'Seçimi kaldır');
  ctx.setShown([]);
  ctx.handle.sync();
  assert.equal(ctx.button.disabled, true);
});

test('sınırı aşan seçim Uygula düğmesini kapatır ve uyarı gösterir; sessiz kesme yok', () => {
  const ctx = setup(['A', 'B', 'C'], [], 2);
  ctx.button.emit('click');
  assert.equal(ctx.selected.size, 3);
  assert.equal(ctx.apply.disabled, true);
  assert.equal(ctx.actions.beforeNode.hidden, false);
  assert.match(ctx.actions.beforeNode.textContent, /En fazla 2 değer/);
  ctx.button.emit('click');
  assert.equal(ctx.apply.disabled, false);
  assert.equal(ctx.actions.beforeNode.hidden, true);
});

test('dört widget değer filtresi ortak yardımcıyı kaydettikleri sınırla bağlar; yardımcı açılışta yüklenir', () => {
  assert.match(read('index.html'), /<script src="floating-placement\.js\?v=__BL_ASSET_VERSION__"><\/script>\n<script src="filter-value-select\.js\?v=__BL_ASSET_VERSION__"><\/script>/);
  for (const [file, max] of [['oab-cube.js', 500], ['postfob.js', 500], ['tryd-advantage.js', 500], ['intake.js', 1000]]) {
    const src = read(file);
    assert.match(src, new RegExp(`BLFilterValueSelect\\?\\.attach\\(\\{ popover, list, selected, redraw: draw, max: ${max}, text \\}\\)`), file);
    assert.match(src, new RegExp(`\\[\\.\\.\\.selected\\]\\.slice\\(0, ${max}\\)`), `${file}: kayıt sınırı yardımcıyla aynı`);
  }
  const css = read('app.css');
  assert.match(css, /\.intakeFilterActions>\.intakeFilterSelectAll\{margin-right:auto;\}/);
});
