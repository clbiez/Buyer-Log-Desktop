'use strict';

/* Ürün kuralı (2026-12-15): Buyer Log'un ürettiği her Excel dosyasında ve her
   pano (kopyala → Excel'e yapıştır) çıktısında tarih GG/AA/YY görünür.

   Bulunan kusur: Koleksiyon → MB Excel tarih sütunlarına açıkça ay-önce
   "m/d/yy" yazıyordu (dosyada AA/GG/YY). Şablon motoru ve ExcelJS, biçimsiz
   tarihe Excel'in yerel "kısa tarih"ini (yerleşik 14 = ABD ayarında A/G/YYYY)
   veriyordu. Panoda tarih yalnız metinle gidiyordu; Excel değeri yerel ayara
   göre ayrıştırıyordu. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const dates = require('../public/excel-date-utils.js');
const TableExport = require('../public/table-export.js');
const templates = require('../public/excel-template-engine.js');
const formulas = require('../public/backlog-excel-formulas.js');
const ExcelJS = require('../public/vendor/exceljs.min.js');
const JSZip = require('../public/vendor/jszip.min.js');
let XLSX = null; try { XLSX = require('xlsx'); } catch (_) {}

const DEC_5 = new Date(2026, 11, 5); // 05.12.2026 — gün ≤ 12: ay-önce okunursa 12 Mayıs olur
const SERIAL = dates.excelSerial(DEC_5);

test('kanonik Excel tarih biçimi GG/AA/YY ve sabit "/" (yerel ayar ayracı değil)', () => {
  assert.equal(dates.DATE_FORMAT, 'dd"/"mm"/"yy');
  assert.equal(SERIAL, 46361);
  if (XLSX) assert.equal(XLSX.SSF.format(dates.DATE_FORMAT, SERIAL), '05/12/26');
});

test('ExcelJS normalizer: seri sayı + ay-önce biçim (eski MB m/d/yy) GG/AA/YY olur', async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('S');
  ws.getCell('A1').value = SERIAL; ws.getCell('A1').numFmt = 'm/d/yy';
  ws.getCell('B1').value = DEC_5; // biçimsiz Date → ExcelJS yerleşik 14 (mm-dd-yy) yazardı
  ws.getCell('C1').value = SERIAL; ws.getCell('C1').numFmt = 'mmm-yy'; // dönem biçimi korunur
  ws.getCell('D1').value = 1234; ws.getCell('D1').numFmt = '#,##0'; // sayı biçimine dokunulmaz
  dates.normalizeExcelJsWorkbookDateColumns(wb);
  const out = new ExcelJS.Workbook(); await out.xlsx.load(await wb.xlsx.writeBuffer());
  const sheet = out.worksheets[0];
  assert.equal(sheet.getCell('A1').numFmt, dates.DATE_FORMAT);
  assert.equal(sheet.getCell('B1').numFmt, dates.DATE_FORMAT);
  assert.equal(sheet.getCell('B1').value.toISOString().slice(0, 10), '2026-12-05');
  assert.equal(sheet.getCell('C1').numFmt, 'mmm-yy');
  assert.equal(sheet.getCell('D1').numFmt, '#,##0');
});

test('SheetJS yazımı: aoa_to_sheet tarihi (yerleşik m/d/yy) GG/AA/YY yazılır', { skip: !XLSX }, () => {
  const ws = XLSX.utils.aoa_to_sheet([['Tarih', 'Kod'], [DEC_5, 'x']]);
  ws.C2 = { t: 'n', v: SERIAL, z: 'm/d/yy' };
  ws['!ref'] = 'A1:C2';
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'S');
  dates.normalizeWorkbookDateColumns(wb, XLSX);
  assert.equal(ws.A2.t, 'n'); assert.equal(ws.A2.v, SERIAL); assert.equal(ws.A2.z, dates.DATE_FORMAT);
  assert.equal(ws.C2.z, dates.DATE_FORMAT);
  const read = XLSX.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer', cellNF: true });
  assert.equal(read.Sheets.S.A2.w, '05/12/26');
});

test('şablon motoru: yerel kısa tarih (14) ve ay-önce özel biçim GG/AA/YY olur; metin ay korunur', async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('T');
  ws.addRow(['Genel', 'Ay-önce', 'Metin ay', 'Kısa tarih']);
  ws.getCell('B2').numFmt = 'm/d/yy';
  ws.getCell('C2').numFmt = 'd-mmm-yy';
  ws.getCell('D2').numFmt = 'mm-dd-yy'; // ExcelJS bunu yerleşik 14 olarak yazar
  const config = { sheetName: 'T', headerRow: 1, dataRow: 2, columns: [1, 2, 3, 4].map(column => ({ column, field: 'd' })) };
  const output = await templates.fill(await wb.xlsx.writeBuffer(), config, [{ d: DEC_5 }], JSZip, dates);
  const read = new ExcelJS.Workbook(); await read.xlsx.load(output);
  const sheet = read.worksheets[0];
  for (const ref of ['A2', 'B2', 'D2']) assert.equal(sheet.getCell(ref).numFmt, dates.DATE_FORMAT, ref);
  assert.equal(sheet.getCell('C2').numFmt, 'd-mmm-yy');
  for (const ref of ['A2', 'B2', 'C2', 'D2']) assert.equal(sheet.getCell(ref).value.toISOString().slice(0, 10), '2026-12-05', ref);
  const styles = await (await JSZip.loadAsync(output)).file('xl/styles.xml').async('string');
  assert.equal((styles.match(/formatCode="dd&quot;\/&quot;mm&quot;\/&quot;yy"/g) || []).length, 1, 'kanonik biçim bir kez tanımlanır');
});

test('pano HTML: tarih hücresi x:num seri + GG/AA/YY maskesi taşır; pano metni GG/AA/YY', () => {
  assert.equal(TableExport.MSO_DATE_FORMAT, 'dd\\0022/\\0022mm\\0022/\\0022yy');
  const copied = TableExport.toHTML({ headers: ['Ex-Factory'], rows: [['05.12.26'], ['—']] }, { cell: (_c, _r, text) => ({ style: 'padding:0;', date: text }) });
  assert.match(copied, /xmlns:x="urn:schemas-microsoft-com:office:excel"/);
  assert.match(copied, /<td x:num="46361" style="[^"]*mso-number-format:'dd\\0022\/\\0022mm\\0022\/\\0022yy';">05\.12\.26<\/td>/);
  assert.match(copied, /<td style="padding:0;mso-data-placement:same-cell;">—<\/td>/, 'tarih olmayan metin seri almaz');

  const typed = TableExport.toSafeHTML({ headers: ['Tarih'], rows: [['05.12.26']], rawRows: [['05.12.26']], values: [[{ v: DEC_5 }]] });
  assert.match(typed, /<td x:num="46361" style="[^"]*mso-number-format:'dd\\0022\/\\0022mm\\0022\/\\0022yy';">05\/12\/26<\/td>/);
  assert.doesNotMatch(typed, /dd\.mm\.yy/);
  // Çağıranın stili (cellStyleFor) maskeyi zaten taşıyorsa ikinci kez yazılmaz.
  const styled = TableExport.toHTML({ headers: ['T'], rows: [['05.12.26']] }, { includeHeaders: false, cell: (_c, _r, text) => ({ style: "mso-number-format:'" + TableExport.MSO_DATE_FORMAT + "';", date: text }) });
  assert.equal(styled.split('mso-number-format').length - 1, 1);
  assert.match(styled, / x:num="46361"/);
  // Düz metin (TSV): tarih sütunu GG/AA/YY (ürün kararı 2026-12-15); tarih bildirilmeyen sütun aynen.
  assert.equal(TableExport.toTSV({ headers: ['Tarih'], rows: [['05.12.26']] }, { includeHeaders: false, dateColumns: [0] }), '05/12/26');
  assert.equal(TableExport.toTSV({ headers: ['Kod'], rows: [['05.12.26']] }, { includeHeaders: false }), '05.12.26');
});

test('içe okuma gün-önce: saatli iki haneli yıl ay-önce (12 Mayıs) okunmaz', () => {
  for (const text of ['05/12/26', '05/12/26 10:30', '5/12/26 0:00', '05.12.2026', '05-12-2026 08:00']) {
    assert.equal(dates.parseDate(text).getTime(), DEC_5.getTime(), 'BLExcelDates ' + text);
    assert.equal(formulas.normalizedDate(text).getTime(), DEC_5.getTime(), 'BLBacklogExcel ' + text);
  }
  for (const text of ['12/31/26', '12/31/26 10:00', '31/02/2026']) {
    assert.equal(dates.parseDate(text), null, 'BLExcelDates ' + text);
    assert.equal(formulas.normalizedDate(text), null, 'BLBacklogExcel ' + text);
  }
});

test('kaynak bekçisi: Excel/pano çıktısında ay-önce veya sabit dd.mm.yy tarih biçimi kalmaz', () => {
  const files = [
    ...fs.readdirSync(path.join(ROOT, 'public')).filter(name => name.endsWith('.js')).map(name => path.join(ROOT, 'public', name)),
    path.join(ROOT, 'server', 'workers', 'excel-worker.js'),
    path.join(ROOT, 'server', 'lib', 'lcwai-output', 'output-xlsx.js'),
  ];
  const offenders = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const lines = source.split('\n');
    lines.forEach((line, index) => {
      if (/numFmt\s*[:=]\s*'(?:m\/d\/yy|mm-dd-yy|dd\.mm\.yyyy?)'|\.z\s*=\s*'dd\.mm\.yy|mso-number-format:'dd\.mm\.yy|formatCode="dd\.mm\.yyyy?"|numFmtId="14"/.test(line)) {
        offenders.push(path.relative(ROOT, file) + ':' + (index + 1));
      }
    });
  }
  assert.deepEqual(offenders, []);
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
  const mb = app.slice(app.indexOf('function mbBuildWorkbook('), app.indexOf('async function mbExportExcel('));
  assert.match(mb, /cell\.numFmt=BLExcelDates\.DATE_FORMAT;/);
  // Tablo içi çok hücreli yerel seçim kopyası da tarih hücresini x:num ile gönderir.
  const rangeCopy = app.slice(app.indexOf("document.addEventListener('copy', e=>{"), app.indexOf('// ================= SUNUCUDAN OTOMATİK VERİ ÇEKME'));
  assert.match(rangeCopy, /date:copyDateCell\(col,meta\.tableKey,text\)/);
  assert.doesNotMatch(mb, /numFmt\s*=\s*'m\/d\/yy'/);
});
