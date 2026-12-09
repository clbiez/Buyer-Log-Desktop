'use strict';

/* Ortak sütun genişliği modülü (table-column-resize.js): kullanıcı genişlik
   vermediyse sütunlar kabın genişliğine sığdırılır. Önceki tek geçişli orantılı
   kısma, minimumuna takılan sütunların açığını dağıtmadığı için toplamı kabın
   üstünde bırakıyor ve gereksiz yatay kaydırma üretiyordu (LFL yan yana rapor). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'table-column-resize.js'), 'utf8');

function element() {
  return { style: {}, classList: { add() {} }, dataset: {}, addEventListener() {}, appendChild() {} };
}
function load() {
  const window = { localStorage: { getItem() { return null; }, setItem() {} } };
  const document = { createElement: () => element(), body: element() };
  vm.runInNewContext(SRC, { window, document });
  return window.BLTableColumnResize;
}
function fakeTable(count, available) {
  const cells = Array.from({ length: count }, () => element());
  const cols = [];
  const colgroup = { set innerHTML(_) { cols.length = 0; }, appendChild(col) { cols.push(col); } };
  const table = { ...element(), tHead: { rows: [{ cells }] }, parentElement: { clientWidth: available }, querySelector: () => colgroup, insertBefore() {} };
  return { table, cols };
}
const memoryStore = () => ({ get: () => null, set() {}, save() {} });

test('sığdırma minimumuna takılan sütunun açığını diğer sütunlardan karşılar', () => {
  const api = load();
  const columns = [
    { key: 'img', label: 'Görsel', type: 'num', minPx: 76 },
    { key: 'id', label: 'Sipariş / Model', type: 'text', minPx: 140 },
    { key: 'sup', label: 'Üretici / Sezon', type: 'text', minPx: 120 },
    { key: 'date', label: 'In-Store', type: 'date', minPx: 80 },
    { key: 'fob', label: 'FOB', type: 'num', minPx: 70 },
    { key: 'qty', label: 'Miktar', type: 'num', minPx: 70 },
    { key: 'amount', label: 'Tutar', type: 'num', minPx: 106 },
  ];
  const { table, cols } = fakeTable(columns.length, 688);
  api.apply(table, { columns, store: memoryStore() });
  const widths = cols.map(col => parseInt(col.style.width, 10));
  const total = widths.reduce((sum, px) => sum + px, 0);
  assert.ok(total <= 688, `toplam ${total}px kabı (688px) aşmamalı`);
  widths.forEach((px, i) => assert.ok(px >= columns[i].minPx, `${columns[i].key} ${px}px < min ${columns[i].minPx}px`));
});

test('kap tüm minimumlardan darsa sütunlar minimumda kalır, kaydırma kapta oluşur', () => {
  const api = load();
  const columns = [{ key: 'a', type: 'text', minPx: 150 }, { key: 'b', type: 'text', minPx: 150 }];
  const { table, cols } = fakeTable(2, 200);
  api.apply(table, { columns, store: memoryStore() });
  assert.deepEqual(cols.map(col => col.style.width), ['150px', '150px']);
});

test('genişlik yeterliyse varsayılan genişlikler değişmez', () => {
  const api = load();
  const columns = [{ key: 'a', label: 'A', type: 'num' }, { key: 'b', label: 'B', type: 'text' }];
  const { table, cols } = fakeTable(2, 2000);
  api.apply(table, { columns, store: memoryStore() });
  assert.deepEqual(cols.map(col => col.style.width), ['96px', '156px']);
});
