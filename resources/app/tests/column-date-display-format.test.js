'use strict';

/* Sütun bazlı tarih görünümü (Koleksiyon / CP / Orders).
   Kullanıcı tarih sütununu GG.AA.YY yerine "MARCH 2027" veya
   "22. Week of 2027" görünümünde görebilir; dışa aktarım ve kopyalama
   ekrandaki metni taşır. Koleksiyon MB Week / MB Month sütunları bu
   ayarın dışında kalır. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const SPREADSHEET = fs.readFileSync(path.join(ROOT, 'public', 'collection-spreadsheet.js'), 'utf8');
const Format = require('../public/date-display-format.js');
const ExcelDates = require('../public/excel-date-utils.js');
const TableExport = require('../public/table-export.js');

function fnBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} bulunamadı`);
  const signatureEnd = /\)\s*\{/g;
  signatureEnd.lastIndex = start;
  // Varsayılan parametredeki `{}` gövde sanılmasın: imzanın kapanışından sonraki ilk `{`.
  const brace = source.indexOf('{', signatureEnd.exec(source).index);
  let depth = 0;
  for (let i = brace; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`${name} kapanmadı`);
}

test('ay görünümü dile göre büyük harf ay + yıl yazar', () => {
  assert.equal(Format.format('2027-03-15', 'month', 'en'), 'MARCH 2027');
  assert.equal(Format.format('2027-03-15', 'month', 'tr'), 'MART 2027');
  assert.equal(Format.format('2027-02-01', 'month', 'tr'), 'ŞUBAT 2027');
  assert.equal(Format.format('2027-08-01', 'month', 'tr'), 'AĞUSTOS 2027');
  assert.equal(Format.format(new Date(2027, 8, 10), 'month', 'en'), 'SEPTEMBER 2027');
});

test('hafta görünümü ISO/GLB haftası ve ISO hafta yılı kullanır', () => {
  assert.equal(Format.format('2027-05-31', 'week', 'en'), '22. Week of 2027');
  assert.equal(Format.format('2027-05-31', 'week', 'tr'), '22. Hafta, 2027');
  // Yıl sınırı: 01.01.2027 Cuma → 2026'nın 53. haftası; 03.01.2028 Pazartesi → 2028 1. hafta.
  assert.equal(Format.format('2027-01-01', 'week', 'en'), '53. Week of 2026');
  assert.equal(Format.format('2025-12-29', 'week', 'en'), '1. Week of 2026');
  assert.equal(Format.format('2028-01-03', 'week', 'en'), '1. Week of 2028');
  // date-dimension ile aynı GLB haftası.
  const DD = require('../public/date-dimension.js');
  for (const iso of ['2026-01-01', '2026-06-15', '2027-12-31', '2028-12-31']) {
    const d = DD.parseDate(iso);
    assert.deepEqual(Format.isoWeek(d), { year: DD.isoWeekYear(d), week: DD.isoWeekNumber(d) }, iso);
  }
});

test('varsayılan görünüm GG.AA.YY; boş ve çözülemeyen değer kaybolmaz', () => {
  assert.equal(Format.format('2027-05-31', 'date', 'tr'), '31.05.27');
  assert.equal(Format.format('2027-05-31', 'bilinmeyen', 'en'), '31.05.27');
  assert.equal(Format.format('', 'month', 'en'), '');
  assert.equal(Format.format(null, 'week', 'en'), '');
  assert.equal(Format.format('TBD', 'month', 'en'), 'TBD');
  assert.equal(Format.format('31.02.2027', 'month', 'en'), '31.02.2027');
});

test('seçim tablo + sütun başına saklanır, varsayılan saklanmaz', () => {
  const store = new Map();
  const previous = globalThis.BLStorage;
  globalThis.BLStorage = { getItem: key => (store.has(key) ? store.get(key) : null), setItem: (key, value) => store.set(key, String(value)) };
  try {
    Format.load();
    assert.equal(Format.get('cp', 'Ex-factory'), 'date');
    assert.ok(Format.set('cp', 'Ex-factory', 'month'));
    assert.ok(Format.set('koleksiyon', 'retail', 'week'));
    assert.equal(Format.get('cp', 'Ex-factory'), 'month');
    assert.equal(Format.get('orders', 'Ex-factory'), 'date', 'CP ve Orders bağımsızdır');
    assert.equal(Format.set('ship', 'x', 'month'), false, 'yalnız üç tablo desteklenir');
    // Hesapla eşitlenen kişisel sütun düzeni önekinde tutulur.
    assert.match(Format.STORAGE_KEY, /^lcw\.table\.columnState\./);
    assert.deepEqual(JSON.parse(store.get(Format.STORAGE_KEY)), { cp: { 'Ex-factory': 'month' }, koleksiyon: { retail: 'week' } });
    Format.set('cp', 'Ex-factory', 'date');
    assert.deepEqual(JSON.parse(store.get(Format.STORAGE_KEY)), { koleksiyon: { retail: 'week' } });
    // Hesap eşitlemesi yeni değeri yazınca load() bellekteki kopyayı yeniler.
    store.set(Format.STORAGE_KEY, JSON.stringify({ orders: { OPD: 'week', bad: 'x' }, junk: { a: 'month' } }));
    Format.load();
    assert.equal(Format.get('orders', 'OPD'), 'week');
    assert.equal(Format.get('orders', 'bad'), 'date');
    assert.equal(Format.get('koleksiyon', 'retail'), 'date');
  } finally {
    globalThis.BLStorage = previous;
    Format.load();
  }
});

test('Excel tarih normalizasyonu metin biçimli (@) hücreyi tarihe çevirmez', () => {
  // Kök neden: tarih başlıklı sütunda "MARCH 2027" metni 01.03.27'ye,
  // "AĞUSTOS 2027" ise yanlışlıkla 01.01.27'ye çevriliyordu.
  assert.ok(ExcelDates.parseDate('MARCH 2027'), 'ön koşul: ayrıştırıcı ay metnini tarih sayar');
  const cells = [
    [{ value: 'Ex-Factory' }, { value: 'Retail Date' }],
    [{ value: 'MARCH 2027', numFmt: '@' }, { value: '31.05.2027' }],
    [{ value: 'AĞUSTOS 2027', numFmt: '@' }, { value: '' }],
  ];
  const ws = {
    rowCount: cells.length, columnCount: 2,
    getRow: r => ({ getCell: c => cells[r - 1][c - 1] }),
  };
  ExcelDates.normalizeExcelJsWorksheetDateColumns(ws);
  assert.equal(cells[1][0].value, 'MARCH 2027');
  assert.equal(cells[2][0].value, 'AĞUSTOS 2027');
  assert.equal(typeof cells[1][1].value, 'number', 'biçimsiz tarih metni eskisi gibi gerçek tarihe döner');
});

test('pano HTML\'i metin sütununa mso-number-format:@ yazar', () => {
  const matrix = TableExport.buildMatrix({
    records: [{ a: 'MARCH 2027', b: '31.05.27' }],
    columns: ['a', 'b'],
    columnLabel: c => c,
    cellText: (c, row) => row[c],
  });
  const html = TableExport.toSafeHTML(matrix, { textColumns: [0] });
  const cells = html.match(/<td style="[^"]*">[^<]*<\/td>/g);
  assert.match(cells[0], /mso-number-format:'\\@'/);
  assert.doesNotMatch(cells[1], /mso-number-format/);
  assert.doesNotMatch(TableExport.toSafeHTML(matrix), /mso-number-format/, 'seçenek yoksa davranış aynı');
});

test('modül app-main\'den önce yüklenir', () => {
  const module = INDEX.indexOf('date-display-format.js');
  assert.ok(module > 0 && module < INDEX.indexOf('app-main.js'));
});

test('CP/Orders tarih hücreleri, revizyonu ve dışa aktarımı sütun görünümünü kullanır', () => {
  const cell = fnBody(APP, 'cellHtml');
  for (const kind of ['retail', 'date']) assert.match(cell, new RegExp(`case '${kind}': return \`<td>\\$\\{escapeHtml\\(columnDateText\\(tableKey,c\\.k,v\\)\\)\\}</td>\`;`));
  // Retail ve MB aynı gövdeyi kullanır. Her alanın kendi yürütme yolunu denetle.
  for (const kind of ['exfactory', 'retailEdit', 'instoreEdit']) {
    const branch = cell.match(new RegExp(`case '${kind}':\\s*(?:case '[^']+':\\s*)*\\{([\\s\\S]*?)\\n    \\}`));
    assert.ok(branch, kind);
    assert.match(branch[1], /const dateText = columnDateText\(tableKey,c\.k,v\);/, kind);
    assert.match(branch[1], /const body = rev \? revisionHtml\(c\.k, rev, undefined, tableKey\) : \(escapeHtml\(dateText\)\|\|'—'\);/, kind);
  }
  // Tek kalan fmtDate serbest metin sütunundaki Date değeri içindir; tarih tipleri kullanmaz.
  assert.equal((cell.match(/fmtDate\(/g) || []).length, 1, 'tarih tipleri doğrudan GG.AA.YY yazmaz');
  assert.match(fnBody(APP, 'revisionText'), /columnDateText\(tableKey,key,value\)/);
  // Filtre/okuma modeli sözleşmesi korunur: cellPlainText ham GG.AA.YY kalır.
  assert.doesNotMatch(fnBody(APP, 'cellPlainText'), /columnDateText/);
  const display = fnBody(APP, 'tableCellDisplayText');
  assert.match(display, /return cellPlainText\(c,r,cf\)/);
  assert.match(display, /cpLogisticArrivalPlainText\(r,format\)/);
  // Kopyalama ve Excel dışa aktarımı ekrandaki metni METİN olarak taşır.
  assert.match(fnBody(APP, 'exportMatrix'), /tableCellDisplayText\(tableKey,c,r/);
  assert.match(fnBody(APP, 'buildManagedTableStyledCopy'), /tableCellDisplayText\(tableKey,c,r,flags\[rowIndex\]\)/);
  assert.match(fnBody(APP, 'buildManagedTableStyledCopy'), /cellStyleFor\(c,r,flags\[rowIndex\],tableKey\)/);
  assert.match(fnBody(APP, 'cellStyleFor'), /tableDateColumnHasCustomFormat\(tableKey,c\)\) numFmt = "mso-number-format:'\\\\@';"/);
  assert.match(fnBody(APP, 'exportStyledDomTable'), /cellOptions\.displayText=tableCellDisplayText\(opts\.tableKey,column,record,cf\)/);
  assert.match(fnBody(APP, '_xlsCellFromTd'), /if\(hasDisplayText\) return \{v:text,t:'s',s:\{\.\.\.s,numFmt:'@'\}\};/);
  assert.match(fnBody(APP, 'registerManagedGridClipboard'), /textColumns:dateTextColumnIndexes\(tableKey,rangeColumns\)/);
});

test('Koleksiyon yalnız gerçek tarih sütunlarında görünüm sunar; MB Week/Month dokunulmaz', () => {
  // Ex-Factory, Retail Date ve MB Date tarih; MB Week / MB Month dönem alanı (date bayrağı yok).
  for (const key of ['exFactory', 'retail', 'inStore']) assert.match(APP, new RegExp(`\\{k:'${key}', label:'[^']+', w:110, date:true,`));
  assert.match(APP, /dateFormat:descriptor\?\.kind==='base'&&descriptor\.col\?\.date/);
  assert.match(APP, /escapeHtml\(columnDateText\('koleksiyon',c\.k,val\)\|\|'—'\)/);
  const summary = fnBody(APP, 'kolGroupSummaryFormatBaseValue');
  assert.match(summary, /if\(column\.date\)return columnDateText\('koleksiyon',column\.k,value\)\|\|'';/);
  assert.match(summary, /if\(column\.inStorePeriod==='week'\)return kolWeekDisplay\(value,row\?\.inStore\);/);
  assert.match(summary, /if\(column\.inStorePeriod==='month'\)return kolMonthDisplay\(value\);/);
  const exportBody = fnBody(APP, 'kolExportWithImages');
  assert.match(exportBody, /c\.date&&raw&&columnDateFormatMode\('koleksiyon',c\.k\)!=='date'\)\{cell\.value=kolExportSingleLineText\(columnDateText\('koleksiyon',c\.k,raw\)\);cell\.numFmt='@';/);
  assert.match(exportBody, /d\.col\?\.date&&columnDateFormatMode\('koleksiyon',d\.k\)!=='date'\)cell\.numFmt='@';/);
  assert.match(fnBody(APP, 'buildCollectionStyledCopy'), /column\.date&&columnDateFormatMode\('koleksiyon',column\.k\)!=='date'\)\{format='\\\\@'/);
  assert.match(SPREADSHEET, /BLDateDisplayFormat\?\.isCustom\?\.\('koleksiyon'/);
});

test('sağ tık menüsü yalnız tarih sütununa görünüm seçeneği ekler ve hesap eşitlemesinde yenilenir', () => {
  const menu = fnBody(APP, 'openColumnVisibilityMenu');
  assert.match(menu, /appLang==='en'\?'Date display':'Tarih görünümü'/);
  assert.match(menu, /setAttribute\('role','menuitemradio'\)/);
  assert.match(fnBody(APP, 'openManagedTableColumnMenu'), /isTableDateDisplayColumn\(current\)/);
  assert.match(fnBody(APP, 'reloadPersistedTableColumnStateAfterHydration'), /BLDateDisplayFormat\?\.load\?\.\(\)/);
  for (const mode of Format.MODES) {
    assert.ok(Format.modeLabel(mode, 'tr') && Format.modeLabel(mode, 'en'));
    assert.notEqual(Format.modeLabel(mode, 'tr'), Format.modeLabel(mode, 'en'));
  }
});
