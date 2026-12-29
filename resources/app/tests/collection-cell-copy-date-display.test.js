'use strict';

/* Koleksiyon hücre kopyası tarihi ekrandaki gibi taşır.
 * Kullanıcı: Ex-Factory Date sütunu kopyalanıp dışarı (Excel/Outlook)
 * yapıştırıldığında "2027-04-05" geliyordu; Buyer Log'da "05.04.27" görünüyor.
 * Hücre aralığı kopyası (Ctrl+C, sağ tık Kopyala / Başlıklarla kopyala) ham ISO
 * kaydı panoya yazıyordu. Pano artık görünen metni (GG.AA.YY · Ay · Hafta)
 * taşır; uygulama içi yapıştırma ve Ctrl+D ham ISO ile kaydı korur. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SHEET = fs.readFileSync(path.join(ROOT, 'public', 'collection-spreadsheet.js'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
const TableExport = require('../public/table-export.js');
const Format = require('../public/date-display-format.js');

function extract(name) {
  const match = SHEET.match(new RegExp(`  function ${name}\\([^\\n]*\\n`));
  assert.ok(match, `${name} bulunamadı`);
  return match[0];
}

function harness(rows, mode = 'date', calls = { dateFormat: 0, rawValue: 0 }) {
  const bridgeApi = {
    rawValue: (row, key) => { calls.rawValue++; return row ? row[key] : ''; },
    dateFormat: key => { calls.dateFormat++; return key === 'exFactory' ? mode : null; },
    dateText: (key, value) => Format.format(value, mode, 'en'),
    landedCopyToken: id => `BL-TR-LANDED:${id}`,
  };
  const rowById = new Map(rows.map(row => [String(row.id), row]));
  const source = ['valueForCoord', 'rawFabricValueForCoord', 'rawCellValue', 'selectedMatrix'].map(extract).join('');
  // eslint-disable-next-line no-new-func
  return new Function('state', 'visibleCells', 'coordForCell', 'bridge', 'Engine', 'global', 'selectionToken',
    `${source}return {selectedMatrix};`)(
    { multiCells: new Set(), active: { r: 0, c: 0 }, rowById },
    () => rows.map(row => [{ key: 'exFactory', rowId: row.id }, { key: 'note', rowId: row.id }]),
    td => td,
    () => bridgeApi,
    { rangeBounds: () => ({ r1: 0, r2: rows.length - 1, c1: 0, c2: 1 }) },
    {},
    coord => `${coord.rowId}\u0000${coord.key}`,
  );
}

test('hücre kopyası tarihi GG.AA.YY yazar; ham ISO yalnız uygulama içi matriste kalır', () => {
  const { selectedMatrix } = harness([{ id: 1, exFactory: '2027-04-05', note: 'a' }, { id: 2, exFactory: '', note: 'b' }]);
  const result = selectedMatrix();
  assert.deepEqual(result.matrix, [['05.04.27', 'a'], ['', 'b']]);
  assert.deepEqual(result.rawMatrix, [['2027-04-05', 'a'], ['', 'b']]);
});

test('tarih sütunu kararı kopya başına sütun başına bir kez; kayıt hücre başına bir kez okunur', () => {
  const calls = { dateFormat: 0, rawValue: 0 };
  const rows = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, exFactory: '2027-04-05', note: 'x' }));
  harness(rows, 'date', calls).selectedMatrix();
  // Köprünün dateFormat'ı sütun kataloğunu kurar; hücre başına çağrılırsa kopya 3 kat yavaşlıyordu (L1 ölçümü).
  assert.equal(calls.dateFormat, 2);
  assert.equal(calls.rawValue, 100);
});

test('Ay/Hafta görünümünde hücre kopyası ekrandaki metni taşır', () => {
  const month = harness([{ id: 1, exFactory: '2027-04-05', note: '' }], 'month').selectedMatrix();
  assert.equal(month.matrix[0][0], 'APRIL 2027');
  assert.equal(month.rawMatrix[0][0], '2027-04-05');
  const week = harness([{ id: 1, exFactory: '2027-05-31', note: '' }], 'week').selectedMatrix();
  assert.equal(week.matrix[0][0], '22. Week of 2027');
});

test('köprü tarih sütununu ve ekran metnini verir; HTML GG/AA/YY maskesi ve x:num seri taşır', () => {
  assert.match(APP, /dateFormat:key=>kolDescriptorByKey\(key\)\?\.col\?\.date\?columnDateFormatMode\('koleksiyon',key\):null,/);
  assert.match(APP, /dateText:\(key,value\)=>columnDateText\('koleksiyon',key,value\),/);
  assert.match(SHEET, /else if\(bridge\(\)\?\.dateFormat\?\.\(key\)==='date'\)dateColumns\.push\(c-bounds\.c1\);/);
  const html = TableExport.toSafeHTML({ headers: ['Ex-Factory Date', 'Note'], rows: [['05.04.27', 'a']] }, { dateColumns: [0] });
  // Pano metni GG/AA/YY (ürün kararı 2026-12-15); Excel x:num seri numarasını (05.04.2027) GG/AA/YY gösterir.
  assert.match(html, /<td x:num="46482" style="[^"]*mso-number-format:'dd\\0022\/\\0022mm\\0022\/\\0022yy';">05\/04\/27<\/td>/);
  assert.doesNotMatch(html, /2027-04-05/);
  assert.doesNotMatch(html.split('<td').slice(-1)[0], /mso-number-format/);
});

test('LCW Nisan seçilince pano iş ayını, iç yapıştırma Mart tarihini taşır', t => {
  const DD = require('../public/date-dimension');
  t.after(() => DD.clearMerchCalendar());
  DD.setMerchCalendar({ weeks: [{ year: 2026, week: 14, month: 4, monthWeek: 1, start: '2026-03-30' }] });
  const { matrix, rawMatrix } = harness([{ id: 1, exFactory: '2026-03-31', note: '' }], 'lcw-month').selectedMatrix();
  assert.equal(matrix[0][0], 'APRIL 2026');
  assert.equal(rawMatrix[0][0], '2026-03-31');
});
