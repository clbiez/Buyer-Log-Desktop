'use strict';
// Satır hover ışığı tablo düzenine girmemeli. Chromium, tr::before/::after sözde
// öğesini (absolute/fixed olsa bile) sabit düzenli tabloda fazladan sütun sayar:
// colgroup toplamından geniş tabloda (Nakliye Kıyaslama, width:100%) boşluğu o
// sahte sütun alır ve fare satıra her girdiğinde tablo daralır, çıkınca genişler.
// Işık, motion-plus.js'in seçtiği static bir hücrenin ::after'ında çizilir; static
// hücrede containing block tr olduğundan inset:0 yine bütün satırı kaplar.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const script = fs.readFileSync(path.join(__dirname, '../public/motion-plus.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../public/ui-components.css'), 'utf8');
const freeze = fs.readFileSync(path.join(__dirname, '../public/table-freeze.js'), 'utf8');

test('row hover light never adds a pseudo-element box to the table row', () => {
  assert.doesNotMatch(css + freeze, /tr\.blSoftRowHover(?:\.blRowHoverActive)?::(?:after|before)/);
  assert.doesNotMatch(freeze, /selectionRows\+'::after/);
  assert.match(css, /tr\.blSoftRowHover>\.blRowLightCell::after\{content:"";position:absolute;inset:0;pointer-events:none;/);
  assert.match(css, /tr\.blSoftRowHover\.blRowHoverActive>\.blRowLightCell::after\{opacity:1\}/);
  assert.match(freeze, /selectionRows\+'>\.blRowLightCell::after\{z-index:var\(--ui-z-frozen-cell\)\}'/);
});

function harness(cellStyles) {
  const events = {}, animations = [];
  const onScreen = { isConnected: true, hidden: false, closest: () => null, getBoundingClientRect: () => ({ left: 10, top: 20, right: 790, bottom: 50, width: 780, height: 30 }) };
  const classSet = () => { const set = new Set(); return { set, add: c => set.add(c), remove: c => set.delete(c), toggle: (c, on) => on ? set.add(c) : set.delete(c) }; };
  const cells = cellStyles.map((style, index) => ({
    ...onScreen, tagName: 'TD', index, style, classList: classSet(),
    querySelector: selector => index === 0 && selector.includes('shipCompareChk') ? {} : null,
    animate(frames, options) { animations.push({ target: index, options }); return { addEventListener() {}, cancel() {} }; },
  }));
  const tbody = { tagName: 'TBODY', parentElement: { className: 'shipCompare', id: '' } };
  const row = {
    ...onScreen, tagName: 'TR', parentElement: tbody, firstElementChild: cells[0], cells, classList: classSet(),
    animate() { animations.push({ target: 'row' }); return { addEventListener() {}, cancel() {} }; },
  };
  const target = { closest: selector => selector === 'tbody tr' ? row : null };
  const doc = {
    documentElement: { dataset: { blMotion: 'on' } }, body: { dataset: { activeTab: 'shipping' } },
    visibilityState: 'visible', readyState: 'complete', querySelector: () => null, querySelectorAll: () => [],
    getElementById: () => null, addEventListener(name, fn) { (events[name] ??= []).push(fn); },
  };
  const root = {
    document: doc, innerWidth: 1200, innerHeight: 800,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: (el, pseudo) => el && el.style
      ? (pseudo ? { content: el.style.after || 'none', opacity: '0' } : { display: el.style.display || 'table-cell', position: el.style.position || 'static' })
      : { opacity: '0', getPropertyValue: () => '' },
    setTimeout: () => 0, clearTimeout() {}, addEventListener() {},
  };
  vm.runInNewContext(script, { window: root });
  return { row, cells, animations, hover: () => { for (const fn of events.pointerover || []) fn({ target, relatedTarget: null }); } };
}

test('pointer hover lights the last static visible cell, never the row or the sticky selection cell', () => {
  const { row, cells, animations, hover } = harness([
    { position: 'sticky' }, {}, {}, { after: '""' }, { display: 'none' },
  ]);
  hover();
  assert.ok(row.classList.set.has('blSoftRowHover') && row.classList.set.has('blRowHoverActive'));
  assert.deepEqual(cells.map(cell => cell.classList.set.has('blRowLightCell')), [false, false, true, false, false]);
  const light = animations.filter(item => item.options?.pseudoElement === '::after');
  assert.deepEqual(light.map(item => item.target), [2]);
  assert.equal(animations.some(item => item.target === 'row'), false);
});

test('without a static cell the row keeps the plain CSS hover and gets no light', () => {
  const { row, animations, hover } = harness([{ position: 'sticky' }, { position: 'relative' }]);
  hover();
  assert.equal(row.classList.set.size, 0);
  assert.equal(animations.length, 0);
});
