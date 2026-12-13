'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'public', 'ui-components.css'), 'utf8');

test('v10.50 CP ve Orders sütun filtreleri, filtre eylemini ve sütun adını birlikte bildirir', () => {
  const renderStart = APP.indexOf('function renderFullTable(');
  const renderEnd = APP.indexOf('function renderColumns(', renderStart);
  const render = APP.slice(renderStart, renderEnd);

  assert.match(render, /const filterLabel=appLang==='en'\?`Filter: \$\{columnLabel\}`:`Filtrele: \$\{columnLabel\}`;/);
  assert.match(render, /class="thFilterBtn\$\{active\}"[^>]*aria-label="\$\{escapeHtml\(filterLabel\)\}"/);
  assert.match(render, /const checkFilterLabel=appLang==='en'\?'Filter by checked rows':'İşaretlenenlere göre filtrele';/);
  assert.match(render, /class="thFilterBtn chkFilterBtn\$\{checkFilterActive\?' filterActive':''\}"[^>]*aria-label="\$\{escapeHtml\(checkFilterLabel\)\}"/);
});


test('CP ve Orders seçim şeridi 8px olur; filtre hover ve klavye odağında erişilir', () => {
  assert.match(APP, /const MANAGED_CHECK_COLUMN_WIDTH=8;/);
  // v2026-12-12: şerit 8px kalır; kişisel sabitleme iğnesi aynı denetim hücresine +20px ekler (yalnız CP/Siparişler).
  assert.match(APP, /const ROW_PIN_RAIL_EXTRA=20;/);
  assert.match(APP, /return MANAGED_CHECK_COLUMN_WIDTH\+\(\(tableKey==='cp'\|\|tableKey==='orders'\)&&window\.BLRowPins\?ROW_PIN_RAIL_EXTRA:0\);/);
  assert.match(APP, /withChk\?managedCheckColumnWidth\(tableKey\):0/);
  assert.match(APP, /data-key="__chk"\$\{chkWidth!==MANAGED_CHECK_COLUMN_WIDTH\?' data-pin-rail="1"':''\} style="width:\$\{chkWidth\}px"/);
  assert.match(CSS, /\.chkTh:is\(:hover,:focus-within\)>\.chkFilterBtn/);
  assert.match(CSS, /col:is\(\[data-key="__chk"\]/);
  assert.match(CSS, /width:var\(--ui-row-select-width\)/);
});
