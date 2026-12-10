'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, 'public', file), 'utf8');
const SOURCES = ['index.html', 'app-main.js', 'lfl.js', 'detail-drawer.js', 'row-context-menu.js', 'ui-components.css']
  .map(file => [file, read(file)]);

// TROY sitesi kapandı (2026-12): sipariş/sevkiyat köprüleri, çift tık açıcısı
// ve sağ tık menüsündeki TROY seçenekleri kaldırıldı. Yeni site için çözüm
// ayrıca ele alınacak; o zamana kadar ölü bağlantı geri gelmemeli.
test('retired TROY bridges are not generated anywhere in the app', () => {
  for (const [file, src] of SOURCES) {
    assert.doesNotMatch(src, /troy\.lcwaikiki\.com/i, `${file}: TROY URL`);
    assert.doesNotMatch(src, /\bORDER_URL\b|\bSHIP_URL\b/, `${file}: TROY URL helper`);
    assert.doesNotMatch(src, /Open TROY|TROY Order|TROY Shipment/, `${file}: TROY menu label`);
    assert.doesNotMatch(src, /class="lnk"|a\.lnk|BRIDGE_LINK_SELECTOR/, `${file}: TROY bridge link/handler`);
  }
});

test('order code cell stays plain text but keeps copy and context-menu hooks', () => {
  const app = read('app-main.js');
  assert.match(app, /case 'ordercode': return `<td class="num"\$\{oc\?' data-ordercode-cell="1"':''\} data-copy-text="\$\{escapeHtml\(oc\|\|''\)\}">\$\{oc\?fmtOC\(oc\):''\}<\/td>`;/);
  assert.match(app, /case 'retail': return `<td>\$\{escapeHtml\(columnDateText\(tableKey,c\.k,v\)\)\}<\/td>`;/);
});
