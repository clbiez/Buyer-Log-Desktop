'use strict';
/* Koleksiyon renk opsiyonları — "Model Bloğu" görsel hiyerarşisi (kaynak sözleşmesi).
   Ana renk satırı grup başlığı bandı taşır; alt opsiyonda modele bağlı (düzenlenemez)
   hücre soluk, renk özelindeki (düzenlenebilir) hücre tam mürekkep görünür. Kurallar
   yalnız tasarım tokenlarını kullanır ve 30k satırlık tabloda stil hesabını büyütecek
   `:has()` seçicisi içermez. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'ui-components.css'), 'utf8');
const start = css.indexOf('/* Model Bloğu — renk opsiyonu hiyerarşisi');
const end = css.indexOf('/* /Model Bloğu */');
const block = start >= 0 && end > start ? css.slice(start, end) : '';

test('Model Bloğu bloğu ui-components.css manifest katmanında tanımlı', () => {
  assert.ok(block, 'Model Bloğu CSS bloğu bulunamadı');
});

test('ana renk satırı bant + üst ayraç; seçim/hover zeminini ezmeyen yarı saydam katman', () => {
  assert.match(block, /tr\.kolModelGroupParent>td\{[^}]*box-shadow:inset 0 0 0 100vmax color-mix\(in srgb,var\(--ui-accent\) 7%,transparent\)/);
  assert.doesNotMatch(block, /tr\.kolModelGroupParent>td\{[^}]*background(-color)?:/, 'ana renk bandı background-color ile seçim/hover zeminini ezmemeli');
  assert.match(block, /tr\.kolModelGroupParent>td,[^{]*tr\[data-model-group-role="single"\]>td\{[^}]*border-top:2px solid var\(--ui-group-divider\)/);
  assert.match(block, /tr\.kolModelGroupParent td\[data-key="modelKod"\] \.editCell\{[^}]*font-weight:700/);
});

test('grup sol şeridi yalnız gutter hücresinde, sütun koordinatını değiştirmez', () => {
  assert.match(block, /tr\.kolModelGroupVariant>td\.kolSpreadsheetRowGutter\{[^}]*box-shadow:inset 3px 0 0 var\(--ui-accent\)/);
  assert.match(block, /tr\.kolModelGroupParent>td\.kolSpreadsheetRowGutter\{[^}]*box-shadow:inset 3px 0 0 var\(--ui-accent\),inset 0 0 0 100vmax/);
});

test('alt opsiyonda modele bağlı hücre soluk, renk özelindeki hücre vurgulu', () => {
  assert.match(block, /tr\.kolModelGroupVariant td\[data-kol-inherited="1"\][^{]*\{[^}]*color:var\(--ui-text-muted\)/);
  assert.match(block, /tr\.kolModelGroupVariant td:not\(\[data-kol-inherited="1"\]\)[^{]*\.editCell\{[^}]*color:var\(--ui-text\)[^}]*font-weight:600/);
  assert.match(block, /tr\.kolModelGroupVariant td\[data-key="modelKod"\]::before\{/);
});

test('renk özeline çevrilmiş alan köşe işaretiyle ayrışır', () => {
  assert.match(block, /tr\.kolModelGroupVariant>td\[data-kol-override="1"\]:not\(\.kolArtworkManual\)::after\{[^}]*border-color:transparent var\(--ui-accent\) transparent transparent/);
});

test('blok yalnız token kullanır; gradyan ve :has() içermez', () => {
  assert.doesNotMatch(block, /gradient\(/, 'düz tasarım: gradyan yok');
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b(?![-\w])/i, 'keyfi hex renk yok');
  assert.doesNotMatch(block, /:has\(/, ':has() seçicisi yok');
});
