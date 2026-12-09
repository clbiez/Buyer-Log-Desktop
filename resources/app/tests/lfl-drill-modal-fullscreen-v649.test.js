'use strict';

/* v6.49 — LFL alt detay pencereleri (Selected/Compared Portfolio Detail,
 * MAG · MMYG · Classification drill-down) neredeyse tam ekrana genişletildi.
 *
 * Kullanıcı isteği: "alt detay açılır pencereleri ekranda çok küçük kalıyor
 * ve detaylar okunmuyor. pencereleri maksimum seviyede genişlet ve
 * tabloların sütunlarını açılır pencereye sığdırmaya çalışma."
 *
 * Portföy düğmeleri ve drill-down tek yan yana modalı (ensureLflPortfolioModal)
 * kullanır; .lflPortfolioModalPanel boyutu ikisini de kapsar.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'lfl.css'), 'utf8');
const LFL_JS = fs.readFileSync(path.join(ROOT, 'public', 'lfl.js'), 'utf8');

function ruleBody(css, selector) {
  const idx = css.indexOf(selector);
  assert.ok(idx >= 0, `${selector} bulunmalı`);
  const open = css.indexOf('{', idx);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

/* -------------------------------------------------------------- 1) BOYUT */

test('v6.49 panel eski 1500x780 sınırını taşımıyor, viewport\'a yakın', () => {
  const body = ruleBody(CSS, '.lflPortfolioModalPanel{');
  assert.doesNotMatch(body, /min\(1500px/, 'eski sabit üst sınır kalkmış olmalı');
  assert.doesNotMatch(body, /min\(780px/);
  assert.match(body, /width:calc\(100vw - 20px\)/);
  assert.match(body, /height:calc\(100vh - 20px\)/);
});

test('v6.49 dış kapsayıcının kenar boşluğu küçültüldü (daha fazla alan panele ayrılıyor)', () => {
  const body = ruleBody(CSS, '.lflPortfolioModal{position:fixed');
  assert.match(body, /padding:10px;/);
  assert.doesNotMatch(body, /padding:22px;/);
});

test('v6.49 masaüstü ve mobil artık aynı ölçüyü kullanıyor (tutarlı davranış)', () => {
  // Mobil breakpoint zaten calc(100vw - 20px) kullanıyordu; masaüstü artık
  // onunla aynı formülü paylaşıyor — iki ayrı "maksimum genişlik" tanımı yok.
  const desktop = ruleBody(CSS, '.lflPortfolioModalPanel{');
  const mobileBlock = CSS.slice(CSS.indexOf('@media(max-width:760px){.lflPortfolioModal{padding:10px;}'));
  assert.match(desktop, /calc\(100vw - 20px\)/);
  assert.match(mobileBlock.slice(0, 300), /calc\(100vw - 20px\)/);
});

/* --------------------------------------------------- 2) SÜTUNLAR SIKIŞTIRILMIYOR */

test('v6.49 tablo düzeni hâlâ doğal genişlikte (sığdırmaya zorlanmıyor)', () => {
  // table-layout:auto + white-space:nowrap = sütun genişliği İÇERİĞE göre
  // belirlenir, panele SIĞDIRILMAZ; taşarsa .lflPortfolioModalTableWrap
  // içinde yatay kaydırma devreye girer. Bu davranış BİLEREK korunuyor.
  const tableRule = ruleBody(CSS, '.lflTable{width:100%;border-collapse:separate;border-spacing:0;table-layout:auto;');
  assert.match(CSS.slice(CSS.indexOf('.lflTable{width:100%'), CSS.indexOf('.lflTable{width:100%') + 200), /table-layout:auto/);
  const tdRule = ruleBody(CSS, '.lflTable td{');
  assert.match(tdRule, /white-space:nowrap/);
  assert.doesNotMatch(tdRule, /text-overflow:ellipsis/, 'hücreler kırpılmamalı, taşan tablo scroll ile erişilmeli');
});

test('Yan yana portföy: her yarı kendi alanında kayar, sabit 1460px genişlik zorlanmaz', () => {
  // Ürün sahibi kararı (2026-12-09): iki portföy ekrana sığmalı; önemli
  // sütunlar varsayılan görünür, diğerleri Sütunlar panelinden açılır. Taşan
  // tablo yine kendi .lflSplitTableWrap alanında yatay kayar.
  assert.doesNotMatch(CSS, /min-width:1460px/);
  assert.match(ruleBody(CSS, '.lflSplitBody{'), /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(ruleBody(CSS, '.lflSplitTableWrap{'), /overflow:auto/);
});

/* ------------------------------------------- 3) TEK YAN YANA MODAL HER YOLU KAPSIYOR */

test('Portföy düğmeleri ve drill-down aynı yan yana modalı açar (solda seçili, sağda kıyaslanan)', () => {
  assert.ok(LFL_JS.includes("modal.className='lflPortfolioModal lflSplitModal';"));
  assert.ok(LFL_JS.includes('lflPortfolioModalPanel lflSplitPanel'));
  assert.ok(LFL_JS.indexOf("side('current','lflSplitCurrentTable')") < LFL_JS.indexOf("side('compare','lflSplitCompareTable')"), 'sol taraf seçili portföy olmalı');
  assert.doesNotMatch(LFL_JS, /ensureLflDetailModal|lflDetailAccess|BLDetailDrawer/);
  assert.match(LFL_JS, /function openLflDetailModal\(\)\{showLflPortfolioModal\(\{source:'analysis'\}\);\}/);
  assert.match(LFL_JS, /showLflPortfolioModal\(\{source:'drill',title,currentRows:currentRows\|\|\[\],compareRows:previousRows\|\|\[\]/);
});
