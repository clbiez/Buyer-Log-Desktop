'use strict';

/* Ürün kararı (2026-12-15, ikinci tur):
   1) Panoya giden tarih METNİ de GG/AA/YY (düz metin/TSV ve HTML hücre metni);
      ekran GG.AA.YY kalır. Excel değeri x:num seri numarasından alır.
   2) Sayısal gün-ay-yıl metni hiçbir modülde ay-önce okunmaz: V8
      new Date("05.12.26") ve Date.parse onu 12 Mayıs okur. Kural tek yerde:
      BLExcelDates.numericDayFirst. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, 'public', file), 'utf8');
const dates = require('../public/excel-date-utils.js');
globalThis.BLExcelDates = dates;
const TableExport = require('../public/table-export.js');
const grid = require('../public/grid-clipboard.js');

const DEC_5 = new Date(2026, 11, 5);
const DEC_5_UTC = Date.UTC(2026, 11, 5);
const DAY_FIRST = ['05.12.26', '05/12/26', '5-12-26', '05/12/26 10:30', '05.12.2026'];
const INVALID = ['12/31/26', '31.02.2026', '12/31/26 10:00'];

test('merkezi kural: numericDayFirst gün-önce, iki haneli yıl 70+ → 19xx; geçersiz gün null', () => {
  assert.deepEqual(dates.numericDayFirst('05.12.26'), { match: true, parts: { year: 2026, month: 12, day: 5 } });
  assert.deepEqual(dates.numericDayFirst('05/12/2026 10:30').parts, { year: 2026, month: 12, day: 5 });
  assert.equal(dates.numericDayFirst('5.12.75').parts.year, 1975);
  assert.deepEqual(dates.numericDayFirst('12/31/26'), { match: true, parts: null });
  assert.deepEqual(dates.numericDayFirst('2026-12-05'), { match: false, parts: null });
  assert.deepEqual(dates.numericDayFirst('01.2026'), { match: false, parts: null });
});

test('modül çözümleyicileri sayısal gün-ay-yılı gün-önce okur, ay-önce metni reddeder', () => {
  const fx = require('../public/fx-import-engine.js');
  const cards = require('../public/manufacturer-cards-engine.js');
  const flow = require('../public/overview-global-flow.js');
  const chart = require('../public/backlog-chart.js');
  const plan = require('../public/excel-import-plan.js');
  const formulas = require('../public/backlog-excel-formulas.js');
  const source = read('oab.js');
  const oabCtx = { global: { BLExcelDates: dates }, require };
  vm.createContext(oabCtx);
  vm.runInContext(source.slice(source.indexOf('  let oabDatesApi = null;'), source.indexOf('  function oabDaysBetweenCalendar(')), oabCtx);

  for (const text of DAY_FIRST) {
    assert.equal(fx.monthFromValue(text), '2026-12', 'FX ' + text);
    assert.equal(cards.dayValue(text), DEC_5_UTC, 'Üretici kartı ' + text);
    assert.equal(flow.parseDateMs(text), DEC_5_UTC, 'Overview akışı ' + text);
    assert.equal(chart.parseDate(text).getTime(), DEC_5.getTime(), 'Backlog grafik ' + text);
    assert.equal(plan.parseDateValue({ value: text }).getTime(), DEC_5.getTime(), 'Excel içe aktarma ' + text);
    assert.equal(formulas.normalizedDate(text).getTime(), DEC_5.getTime(), 'Backlog formül ' + text);
    assert.equal(oabCtx.oabParseDate(text).getTime(), DEC_5.getTime(), 'OAB ' + text);
  }
  for (const text of INVALID) {
    assert.equal(fx.monthFromValue(text), null, 'FX ' + text);
    assert.equal(cards.dayValue(text), null, 'Üretici kartı ' + text);
    assert.equal(flow.parseDateMs(text), null, 'Overview akışı ' + text);
    assert.equal(chart.parseDate(text), null, 'Backlog grafik ' + text);
    assert.equal(plan.parseDateValue({ value: text }), null, 'Excel içe aktarma ' + text);
    assert.equal(formulas.normalizedDate(text), null, 'Backlog formül ' + text);
    assert.equal(oabCtx.oabParseDate(text), null, 'OAB ' + text);
  }
  // ISO ve metin ay biçimleri eskisi gibi okunur.
  assert.equal(flow.parseDateMs('2026-12-05'), DEC_5_UTC);
  assert.equal(cards.dayValue('2026-12-05'), DEC_5_UTC);
  assert.equal(fx.monthFromValue('2026-12'), '2026-12');
  assert.equal(fx.monthFromValue('12.2026'), '2026-12');
});

test('pano metni: tarih sütunu ve tipli tarih GG/AA/YY; tarih olmayan metin aynen', () => {
  assert.equal(TableExport.clipboardDateText('05.12.26'), '05/12/26');
  assert.equal(TableExport.clipboardDateText('05.12.2026'), '05/12/26');
  assert.equal(TableExport.clipboardDateText(DEC_5), '05/12/26');
  for (const text of ['W49', 'MARCH 2027', '—', '', '05.12.26 10:30', '1.234,50']) assert.equal(TableExport.clipboardDateText(text), text);

  const matrix = { headers: ['Tarih', 'Kod'], rows: [['05.12.26', '05.12.26']], rawRows: [['05.12.26', '05.12.26']] };
  assert.equal(TableExport.toTSV(matrix, { includeHeaders: false, dateColumns: [0] }), '05/12/26\t05.12.26');
  const html = TableExport.toSafeHTML(matrix, { includeHeaders: false, dateColumns: [0] });
  assert.match(html, /<td x:num="46361" style="[^"]*mso-number-format:'dd\\0022\/\\0022mm\\0022\/\\0022yy';">05\/12\/26<\/td>/);
  assert.match(html, /mso-data-placement:same-cell;">05\.12\.26<\/td>/, 'tarih bildirilmeyen sütun aynen');

  const typed = { headers: ['Tarih'], rows: [['05.12.26']], rawRows: [['05.12.26']], values: [[{ v: DEC_5 }]] };
  assert.equal(TableExport.toTSV(typed, { includeHeaders: false }), '05/12/26');
  assert.match(TableExport.toSafeHTML(typed, { includeHeaders: false }), /x:num="46361"[^>]*>05\/12\/26<\/td>/);

  // Ortak ızgara serileştirmesi tarih sütunlarını hem düz metne hem HTML'e iletir.
  const payload = grid.serialize(matrix, TableExport, { includeHeaders: false, dateColumns: [0] });
  assert.equal(payload.plain, '05/12/26\t05.12.26');
  assert.match(payload.html, /x:num="46361"[^>]*>05\/12\/26<\/td>/);
});

test('kaynak bekçisi: her pano yolu tarih metnini GG/AA/YY ve Excel değerini x:num ile verir', () => {
  const app = read('app-main.js');
  const exportMatrix = app.slice(app.indexOf('function exportMatrix('), app.indexOf('function buildTSV('));
  assert.match(exportMatrix, /cellText: \(c,r\)=>copyDateText\(c,tableKey,tableCellDisplayText\(/, 'eski tablo kopyası');
  const managed = app.slice(app.indexOf('async function buildManagedTableStyledCopy('), app.indexOf('async function buildManagedTableStyledCopy(') + 3000);
  assert.match(managed, /cellText:\(c,r,rowIndex\)=>copyDateText\(c,tableKey,tableCellDisplayText\(/, 'CP/Siparişler Kopyala');
  const kol = app.slice(app.indexOf('async function buildCollectionStyledCopy('), app.indexOf('async function buildManagedTableStyledCopy('));
  assert.match(kol, /kolCopyDateDescriptor\(col\)\?BLTableExport\.clipboardDateText\(text\):text/, 'Koleksiyon Kopyala metni');
  assert.match(kol, /const date=kolCopyDateDescriptor\(descriptor\)\?text:null;/, 'Koleksiyon Kopyala x:num');
  const rangeCopy = app.slice(app.indexOf("document.addEventListener('copy', e=>{"), app.indexOf('// ================= SUNUCUDAN OTOMATİK VERİ ÇEKME'));
  assert.match(rangeCopy, /cellText:\(col,row\)=>copyDateText\(col,meta\.tableKey,getText\(/, 'tablo içi yerel seçim');
  // CP/Siparişler Ctrl+C ve tablo rapor çekmecesi ortak ızgara serileştirmesine tarih sütunlarını verir.
  assert.equal((app.match(/dateColumns:copyDateColumnIndexes\(/g) || []).length, 2);
  assert.match(app, /dateColumns:copyDateColumnIndexes\(tableKey,rangeColumns\)/);
  assert.match(app, /dateColumns:copyDateColumnIndexes\(collection\?'koleksiyon':key,columns\)/);
  // Shipping: tek tarih hücresi x:num, birleşik metin GG/AA/YY.
  assert.equal((app.match(/format:fmtDate\}/g) || []).length, 0);
  assert.equal((app.match(/format:shipClipboardDate,date:true\}/g) || []).length, 7);
  assert.match(app, /shipComparisonFlatHtml\(matrix,dateColumns\)/);
  const shipHtml = app.slice(app.indexOf('function shipCopyTableHtml('), app.indexOf('function shipCopyTablePlain('));
  const shipPlain = app.slice(app.indexOf('function shipCopyTablePlain('), app.indexOf('function shipCopyTablePlain(') + 1800);
  for (const part of [shipHtml, shipPlain]) assert.doesNotMatch(part, /fmtDate\(/);

  const spreadsheet = read('collection-spreadsheet.js');
  assert.match(spreadsheet, /plain=exporter\.toTSV\(safe,\{includeHeaders,dateColumns\}\)/, 'Koleksiyon hücre görünümü');
  const drawer = read('detail-drawer.js');
  assert.match(drawer, /cellValue:\(row,col\)=>clipboardDateValue\(col,row\)/, 'detay raporu');
  assert.match(read('grid-clipboard.js'), /toTSV\(matrix,\{includeHeaders,dateColumns:options\.dateColumns\}\)/);
});

test('Buyer Log içi yapıştırma GG/AA/YY pano metnini gün-önce okur', () => {
  const app = read('app-main.js');
  const ctx = { toISODate: d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` };
  vm.createContext(ctx);
  vm.runInContext(app.slice(app.indexOf('function parseKeyboardDateToISO('), app.indexOf('function dateValueISO(')), ctx);
  assert.equal(ctx.parseKeyboardDateToISO('05/12/26'), '2026-12-05');
  assert.equal(ctx.parseKeyboardDateToISO('05.12.26'), '2026-12-05');
});
