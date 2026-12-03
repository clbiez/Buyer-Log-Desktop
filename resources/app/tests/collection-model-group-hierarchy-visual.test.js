'use strict';
/* Koleksiyon renk opsiyonları — "Model Bloğu" görsel hiyerarşisi (kaynak sözleşmesi).
   Ana renk satırı grup başlığı bandı taşır; alt opsiyonda modele bağlı (düzenlenemez)
   hücre soluk, renk özelindeki (düzenlenebilir) hücre tam mürekkep görünür. Kurallar
   Manifest sözleşmesine uyar (yeni kenarlık/gölge/gradyan yok; 3px sol şerit seçili
   satır işaretidir) ve 30k satırlık tabloda stil hesabını büyütecek `:has()` içermez. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'ui-components.css'), 'utf8');
const start = css.indexOf('/* Model Bloğu — renk opsiyonu hiyerarşisi');
const end = css.indexOf('/* /Model Bloğu */');
const block = start >= 0 && end > start ? css.slice(start, end) : '';
const rules = block.replace(/\/\*[\s\S]*?\*\//g, '');

test('Model Bloğu bloğu ui-components.css manifest katmanında tanımlı', () => {
  assert.ok(block, 'Model Bloğu CSS bloğu bulunamadı');
});

test('ana renk bandı satır zemininde; hover/seçim/aralık hücre zeminleri üstüne boyanır', () => {
  assert.match(rules, /tr\.kolModelGroupParent\{background-color:color-mix\(in srgb,var\(--ui-accent\) 7%,var\(--ui-surface\)\)\}/);
  assert.match(rules, /tr\.kolModelGroupParent>td\.kolSpreadsheetRowGutter\{background-color:color-mix\(in srgb,var\(--ui-accent\) 7%,var\(--ui-surface\)\)\}/, 'yapışkan gutter bandı kesmez');
  assert.match(rules, /tr\.kolModelGroupParent:hover>td\{background-color:color-mix\(in srgb,var\(--ui-accent\) 11%,var\(--ui-surface\)\)!important\}/, 'ana renk satırında hover geri bildirimi kaybolmaz');
  // Özgüllük sırası: genel hover (0,3,4) < ana renk hover (0,4,4) < satır seçimi
  // :has(:checked) (0,4,5) < aralık/aktif hücre (#kolTable id'li). Hover, seçim ve
  // aktif/düzenlenen hücre zeminini ezmemeli: seçicide id olmamalı.
  const hover = rules.split('\n').find(line => line.includes('tr.kolModelGroupParent:hover>td{')) || '';
  assert.equal(hover.slice(0, hover.indexOf('{')), 'html[data-ui-system="manifest"] .tablewrap tbody tr.kolModelGroupParent:hover>td');
  assert.doesNotMatch(rules, /tr\.kolModelGroupParent>td\{/, 'bant hücre zeminini ezmez');
  assert.match(rules, /tr\.kolModelGroupParent td\[data-key="modelKod"\] \.editCell\{[^}]*font-weight:700/);
});

test('alt opsiyonda modele bağlı hücre soluk, renk özelindeki hücre vurgulu', () => {
  assert.match(rules, /tr\.kolModelGroupVariant td\[data-kol-inherited="1"\][^{]*\{[^}]*color:var\(--ui-text-muted\)/);
  assert.match(rules, /tr\.kolModelGroupVariant td:not\(\[data-kol-inherited="1"\]\)[^{]*\.editCell\{[^}]*color:var\(--ui-text\)[^}]*font-weight:600/);
  assert.match(rules, /tr\.kolModelGroupVariant td\[data-key="modelKod"\]::before\{content:"└"/);
});

test('renk özeline çevrilmiş alan köşe işaretiyle ayrışır', () => {
  assert.match(rules, /tr\.kolModelGroupVariant>td\[data-kol-override="1"\]:not\(\.kolArtworkManual\)::after\{[^}]*background:var\(--ui-accent\);clip-path:polygon\(/);
});

test('Manifest sözleşmesi: yalnız token; kenarlık, gölge, gradyan ve :has() yok', () => {
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b(?![-\w])/i, 'keyfi hex renk yok');
  assert.doesNotMatch(rules, /(?:^|[;{])\s*(?:border(?:-[a-z]+)*|box-shadow|outline)\s*:/m, 'yeni kenarlık/gölge yok');
  assert.doesNotMatch(rules, /gradient\(|:has\(/);
});

/* Saha 2026-12-03: dondurulmuş sütunlar yatay kaydırıldığında alt opsiyon satırında
   şeffaf sticky hücreler alttan kayan metni gösteriyor, metinler üst üste biniyordu;
   modele bağlı (kapalı) hücre de düzenlenebilir hücreden yeterince ayrışmıyordu. */
test('alt opsiyon hücreleri opak: dondurulmuş sütun alttan kayan metni göstermez', () => {
  const variantTd = css.match(/tr\.kolModelGroupVariant>td \{([^}]*)\}/);
  assert.ok(variantTd, 'alt opsiyon td zemin kuralı yok');
  assert.match(variantTd[1], /background-color:var\(--ui-surface\)/);
  assert.doesNotMatch(variantTd[1], /transparent|!important/, 'şeffaf/!important zemin sticky hücreyi ve hover/seçimi bozar');
  const linked = css.match(/#kolTable tbody td\.kolLinkedCell \{([^}]*)\}/);
  assert.ok(linked, 'kolLinkedCell kuralı yok');
  assert.match(linked[1], /background:color-mix\(in srgb,var\(--ui-surface-strong\) \d+%,var\(--ui-surface\)\)!important/);
  assert.match(linked[1], /cursor:not-allowed/);
  assert.doesNotMatch(css, /td\.kolLinkedCell(?:\.[\w-]+)*\s*\{\s*background:transparent/, 'kilitli hücre şeffaf kalmamalı');
});

test('modele bağlı hücrede yanıltıcı "Yaz veya seç" placeholder gizli', () => {
  assert.match(rules, /tr\.kolModelGroupVariant td\[data-kol-inherited="1"\] \.editCell::placeholder\{color:transparent!important\}/);
});
