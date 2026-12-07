'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const publicDir = path.join(__dirname, '..', 'public');
const styles = fs.readFileSync(path.join(publicDir, 'ui-components.css'), 'utf8');
const tokens = fs.readFileSync(path.join(publicDir, 'ui-tokens.css'), 'utf8');
// Seçim kutusu dikiş diliyle tek ortak bloktur (DESIGN_SYSTEM.md §10.2); tablo içindeki ve
// dışındaki kare onay kutuları aynı görünümü paylaşır.
const start = styles.indexOf('/* Seçim kutusu = dikişli kutu (DESIGN_SYSTEM.md §10.2).');
const end = styles.indexOf('/* Shared visual states for compact view and price pickers. */', start);
const selectionCss = start >= 0 && end > start ? styles.slice(start, end) : '';

test('Square selection boxes share one theme-token-based stitched appearance', () => {
  assert.ok(selectionCss, 'shared component rules missing');
  assert.match(selectionCss, /\[data-ui-migrated\] input\[type="checkbox"\]:not\(table :is\(\.rowChk,/);
  for (const key of ['--ui-surface', '--ui-text', '--ui-stitch-strong', '--ui-stitch-on-ink', '--ui-accent', '--ui-radius']) {
    assert.ok(selectionCss.includes('var(' + key + ')'), 'missing theme token ' + key);
  }
  assert.match(selectionCss, /border-radius:var\(--ui-radius\)!important/);
  assert.doesNotMatch(selectionCss, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, 'no fixed palette values in shared control');
  // Eski yerel/doğal kutu katmanları geri gelmez: tek kaynak bu bloktur.
  assert.doesNotMatch(styles, /input\[type="checkbox"\][^{]*\{[^}]*appearance:auto/);
  assert.doesNotMatch(styles, /#cpTable input\[type="checkbox"\]\{/);
});

test('Selection box supports unchecked, checked, partial, focused and disabled states', () => {
  assert.match(selectionCss, /:is\(:checked,:indeterminate\)\{/);
  assert.match(selectionCss, /:checked::after\{/);
  assert.match(selectionCss, /:indeterminate::after\{/);
  assert.match(selectionCss, /:focus-visible\{\s*outline:2px solid var\(--ui-accent\)!important/);
  assert.match(selectionCss, /:disabled\{/);
  assert.match(selectionCss, /cursor:default/);
});

test('Light and dark themes supply the needed selector state colors', () => {
  for (const selector of [':root{', ':root[data-theme="dark"]{']) {
    const at = tokens.indexOf(selector);
    assert.notEqual(at, -1, 'missing theme ' + selector);
  }
  for (const key of ['--ui-thread-strong:', '--ui-thread-on-ink:', '--ui-surface:', '--ui-text:', '--ui-accent:']) {
    assert.ok(tokens.includes(key), 'missing canonical token ' + key);
  }
});
