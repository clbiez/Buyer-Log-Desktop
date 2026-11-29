'use strict';

// Hızlı filtre sağ tık "bu hariç tümü" sözleşmesi. Gerçek tarayıcı kabulü:
// scripts/quick-filter-right-click-acceptance.js (tek çizim, sonra sol tık).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');
const groups = read('kpi-groups.js');
const main = read('app-main.js');
const artwork = read('collection-artwork-detail.js');

function contextmenuBlock() {
  const start = groups.indexOf("document.addEventListener('contextmenu',e=>{");
  assert.notEqual(start, -1, 'hızlı filtre sağ tık delegasyonu bulunmalı');
  return groups.slice(start, groups.indexOf('});', start) + 3);
}

test('sağ tık yalnız seçimsiz grupta çalışır ve tıklanan hariç tüm çipleri seçer', () => {
  const block = contextmenuBlock();
  assert.match(block, /closest\('\.kpiGroup \.kpi'\)/);
  assert.match(block, /if\(chips\.some\(el=>el\.classList\.contains\('active'\)\)\) return;/,
    'grupta seçim varken sağ tık hiçbir şey yapmamalı (yalnız ilk tıklama)');
  assert.match(block, /others=chips\.filter\(el=>el!==chip\)/);
  assert.match(block, /others\.forEach\(el=>el\.click\(\)\)/,
    'her çipin kendi tıklama işleyicisi çalışmalı (değer eşleme tek yerde)');
  assert.match(block, /window\.runQuickFilterBatch\(run\)/, 'toplu seçim tek çizimle yapılmalı');
  assert.match(block, /e\.preventDefault\(\)/);
});

test('Tümü/hesaplanıyor çipleri ve kesilmiş (+N) başlıklar toplu seçime girmez', () => {
  const block = contextmenuBlock();
  assert.match(groups, /QUICK_SKIP='\[data-act\],\[data-computed-pending\]'/);
  assert.match(block, /grp\.dataset\.truncated==='1'\) return;/,
    'görünmeyen değerler varken "bu hariç tümü" eksik seçim üretirdi');
  assert.match(groups, /label\.querySelector\('\.kpiGroupMore'\)\) grp\.dataset\.truncated='1';/);
});

test('ipucu TR/EN', () => {
  assert.match(groups, /'Right-click a value to select all the others'/);
  assert.match(groups, /'Bir değere sağ tıklayın: o hariç tümü seçilir'/);
});

test('render kapısı CP, Siparişler ve Koleksiyon çizimini toplu işte bir kez yapar', () => {
  assert.match(main, /function renderCP\(\)\{ if\(typeof quickFilterBatchDefer==='function'&&quickFilterBatchDefer\(renderCP\)\)return;/);
  assert.match(main, /function renderOrders\(\)\{ if\(typeof quickFilterBatchDefer==='function'&&quickFilterBatchDefer\(renderOrders\)\)return;/);
  assert.match(main, /function renderKol\(\)\{\n[^\n]*\n  if\(typeof quickFilterBatchDefer==='function'&&quickFilterBatchDefer\(renderKol\)\) return;/);
  assert.match(artwork, /global\.quickFilterBatchDefer\(wrapped\)\) return undefined;/,
    'renderKol sarmalayıcısı da toplu iş sırasında ertelenmeli');

  const start = main.indexOf('let _quickFilterBatchDepth=0;');
  const end = main.indexOf('function renderCP()');
  const ctx = { calls: [] };
  vm.runInNewContext(`${main.slice(start, end)}
    const a=()=>calls.push('a'), b=()=>calls.push('b');
    calls.push(quickFilterBatchDefer(a));
    runQuickFilterBatch(()=>{ for(let i=0;i<5;i++){ quickFilterBatchDefer(a); quickFilterBatchDefer(b); }
      runQuickFilterBatch(()=>quickFilterBatchDefer(a)); calls.push('work'); });
    try{ runQuickFilterBatch(()=>{ quickFilterBatchDefer(b); throw new Error('x'); }); }catch(_){ calls.push('threw'); }
    calls.push(quickFilterBatchDefer(a));`, ctx);
  assert.deepEqual(ctx.calls, [false, 'work', 'a', 'b', 'b', 'threw', false],
    'toplu iş dışında erteleme yok; içinde her render tek kez, hata olsa da kapı kapanır');
});
