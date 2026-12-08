'use strict';

// Hızlı filtrelerde seçili değer (2026-12-08): başlığın yanında kalan seçim, seçilmemiş
// başlıklarla aynı süs dikişini ve soluk zemini taşıdığı için ayırt edilemiyordu (22px,
// 11px büyük harf). Seçim artık tek ortak kuralla dolu vurgu "dikişli etiket"tir.
const test = require('node:test');
const assert = require('node:assert/strict');
const manifestCss = require('./helpers/manifest-css');

const CSS = manifestCss().replace(/\/\*[\s\S]*?\*\//g, '');
const rule = selector => {
  const found = (CSS.match(/[^{}]+\{[^{}]*\}/g) || []).filter(r => r.slice(0, r.indexOf('{')).trim() === selector);
  assert.equal(found.length, 1, `${selector} tek ortak kural olmalı`);
  return found[0].slice(found[0].indexOf('{') + 1, -1);
};

test('hızlı filtrede seçili değer vurgu zeminli, başlıkla aynı yükseklikte ve okunur', () => {
  const chip = rule('.kpiGroup>.kpi.active');
  assert.match(chip, /background:var\(--ui-accent\)!important/);
  assert.match(chip, /color:var\(--ui-on-accent\)!important/);
  assert.match(chip, /min-height:28px/, 'grup başlığıyla (28px) aynı yükseklik');
  assert.match(rule('.kpiGroup>.kpi.active:hover'), /background:var\(--ui-accent-hover\)!important/);
  assert.match(rule('.kpiGroup>.kpi.active :is(.n,.l),.kpiGroup>.kpi.active::after'), /color:var\(--ui-on-accent\)!important/);
  const label = rule('.kpiGroup>.kpi.active .l');
  assert.match(label, /font-size:var\(--ui-font-xs\)!important/);
  assert.match(label, /text-transform:none/);
  assert.match(label, /font-family:var\(--ui-font-body\)!important/);
});

test('seçili değer dikişli etikettir: ikincil süs dikişi değil, ters iplik', () => {
  const stitchRules = (CSS.match(/[^{}]+\{[^{}]*outline:var\(--ui-stitch[^{}]*\}/g) || []);
  const primary = stitchRules.filter(r => r.trim().startsWith(':is(.primary,[data-ui-variant="primary"],'));
  assert.equal(primary.length, 1);
  assert.match(primary[0], /\.kpiGroup>\.kpi\.active[,)]/);
  assert.match(primary[0], /outline:var\(--ui-stitch-on-ink\)/);
  const secondary = stitchRules.filter(r => r.trim().startsWith(':is(.navActionBtn,.tbtn,.upl-btn,.lflButton,.cpaBtn,'));
  assert.equal(secondary.length, 1);
  const head = secondary[0].slice(0, secondary[0].indexOf('{'));
  const exclusions = head.slice(head.indexOf('):not(') + 6);
  assert.match(exclusions, /\.kpiGroup>\.kpi\.active[,)]/, 'seçili değer süs dikişinden hariç tutulmalı');
});

test('Koleksiyon seçimi modüle özel soluk paletle ortak seçimi ezmez', () => {
  assert.doesNotMatch(CSS, /#kolQuickFilters \.kpi\[aria-pressed="true"\]\{/);
});
