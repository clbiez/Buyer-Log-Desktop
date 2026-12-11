'use strict';

// LFL filtre panelleri: (1) açık panel #view-lfl'nin görünür alanından taşmaz — taşan panel
// yatay kaydırılabilir görünümü sola kaydırıyor, filtre çubuğu imlecin altından kaçıyordu;
// (2) panel açıkken seçim etiketi uzasa da buton genişliği kilitli kalır, satır kırılıp
// buton/panel yer değiştirmez. Davranış gerçek tarayıcıda sentetik veriyle de doğrulandı.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'lfl.js'), 'utf8');
const block = (start, end) => {
  const from = JS.indexOf(start), to = JS.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `${start} bulunmalı`);
  return JS.slice(from, to);
};

test('lflPanelShift paneli yalnız taşma kadar, sol sınırı aşmadan sola kaydırır', () => {
  const { lflPanelShift } = vm.runInNewContext(`${block('  function lflPanelShift(', '  function keepLflPanelInView(')};({lflPanelShift})`, {});
  assert.equal(lflPanelShift(100, 280, 8, 1000), 0, 'sığan panel kaymaz');
  assert.equal(lflPanelShift(720, 280, 8, 1000), 0, 'tam sınırda kaymaz');
  assert.equal(lflPanelShift(900, 280, 8, 1000), 180, 'taşma kadar kayar');
  assert.equal(lflPanelShift(100, 1200, 8, 1000), 92, 'görünümden geniş panel sol sınırda durur');
  assert.equal(lflPanelShift(4, 1200, 8, 1000), 0, 'sol sınırın solundaki panel daha da sola itilmez');
});

test('panel yerleşimle (left) ve #view-lfl görünür alanına göre konumlanır; transform kullanılmaz', () => {
  const src = block('  function keepLflPanelInView(', '  function placeLflPanel(');
  assert.match(src, /panel\.closest\('#view-lfl'\)/);
  assert.match(src, /maxRight=view\.clientWidth-LFL_PANEL_GUTTER/);
  assert.match(src, /panel\.style\.left=/);
  assert.doesNotMatch(src, /transform|translateX/);
  assert.match(src, /getComputedStyle\(panel\)\.position!=='absolute'/, 'telefon düzenindeki fixed panel CSS\'e bırakılır');
  assert.match(JS, /function placeLflPanel\(panel\)\{keepLflPanelInView\(panel\);window\.requestAnimationFrame\?\.\(\(\)=>keepLflPanelInView\(panel\)\);\}/);
});

test('filtre paneli açılış, seçim sonrası yeniden çizim, özel kıyas ve pencere boyutunda konumlanır', () => {
  assert.match(JS, /if\(willOpen\)\{lockFacetButtonWidth\(btn\);updateFilterButton\(dim\);renderFacetPanel\(dim\);placeLflPanel\(panel\);window\.BLMotionPlus\?\.play\('overlay',panel\);/);
  assert.match(JS, /const rerender=\(\)=>\{updateFilterButton\(dim\);saveFilters\(\);render\(\);renderFacetPanel\(dim\);placeLflPanel\(panel\);\};/);
  assert.match(JS, /renderCustomComparePanel\(state\.analysis\|\|compute\(\),axisIndex\);placeLflPanel\(panel\);/);
  assert.match(JS, /window\.addEventListener\('resize',\(\)=>\{document\.querySelectorAll\('#view-lfl \.lflDimPanel:not\(\[hidden\]\),#view-lfl \.lflCustomComparePanel:not\(\[hidden\]\)'\)\.forEach\(keepLflPanelInView\);\}\);/);
});

test('panel açıkken buton genişliği kilitli; etiket ad + rozet, kapanınca tam etiket', () => {
  assert.match(block('  function filterButtonText(', '  function updateFilterButton('), /if\(!set\.size\|\|\$\(`lflDimBtn_\$\{dim\}`\)\?\.style\.width\)return label;/);
  assert.match(block('  function closePanels(', '  function lflPanelShift('), /if\(releaseFacetButtonWidth\(btn\)\)updateFilterButton\(dim\);/);
  const lock = block('  function lockFacetButtonWidth(', '  function releaseFacetButtonWidth(');
  assert.match(lock, /btn\.style\.width=`\$\{width\}px`/);
  assert.match(lock, /wrap\.getBoundingClientRect\(\)\.right\+reserve<=barRight/, 'rozet payı yalnız satır sonunu aşmıyorsa eklenir');
});
