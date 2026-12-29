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

const DD = require('../public/date-dimension.js');
const weeks = [
  { year: 2026, week: 14, month: 4, monthWeek: 1, start: '2026-03-30' },
  { year: 2026, week: 18, month: 4, monthWeek: 5, start: '2026-04-27' },
  { year: 2027, week: 1, month: 1, monthWeek: 1, start: '2026-12-28' },
];

test('LCW görünümü filtredeki ayı ve hafta yılını kullanır, Global gerçek ayı ve ISO haftayı korur', t => {
  t.after(() => DD.clearMerchCalendar());
  DD.setMerchCalendar({ weeks });
  for (const [iso, globalMonth] of [['2026-03-30', 'MART'], ['2026-05-03', 'MAYIS']]) {
    assert.equal(DD.bucketKey(iso, 'month'), '2026-04');
    assert.equal(Format.format(iso, 'lcw-month', 'tr'), 'NİSAN 2026');
    assert.equal(Format.format(iso, 'lcw-month', 'en'), 'APRIL 2026');
    assert.equal(Format.format(iso, 'month', 'tr'), globalMonth + ' 2026');
  }
  assert.equal(Format.format('31.12.26', 'lcw-month', 'tr'), 'OCAK 2027');
  assert.equal(Format.format('31.12.26', 'lcw-week', 'tr'), '1. Hafta, 2027');
  assert.equal(Format.format('2027-01-01', 'lcw-week', 'en'), '1. Week of 2027');
  assert.equal(Format.format('2027-01-01', 'week', 'en'), '53. Week of 2026');
  assert.equal(Format.format('2027-01-01', 'date', 'en'), '01.01.27');
});

test('eksik takvimde dönem uydurulmaz, takvim değişikliği hemen yansır', t => {
  t.after(() => DD.clearMerchCalendar());
  DD.clearMerchCalendar();
  assert.equal(Format.format('2026-03-31', 'lcw-month', 'tr'), '31.03.26');
  DD.setMerchCalendar({ weeks });
  assert.equal(Format.format('2026-03-31', 'lcw-month', 'tr'), 'NİSAN 2026');
  assert.equal(Format.format('2026-05-04', 'lcw-week', 'tr'), '04.05.26');
  assert.equal(Format.format('TBD', 'lcw-week', 'tr'), 'TBD');
  DD.setMerchCalendar({ weeks: [{ ...weeks[0], month: 3 }] });
  assert.equal(Format.format('2026-03-31', 'lcw-month', 'tr'), 'MART 2026');
});

test('her tablo kendi takvimini saklar, eski tercihler Global kalır ve iki menü aynı seçenekleri sunar', t => {
  const original = globalThis.BLStorage;
  t.after(() => { globalThis.BLStorage = original; Format.load(); });
  let saved = '{"cp":{"OPD":"month"},"orders":{"OPD":"week"}}';
  globalThis.BLStorage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  Format.load();
  for (const table of ['cp', 'orders', 'koleksiyon']) {
    Format.set(table, 'mb', 'lcw-month');
    Format.set(table, 'retail', 'lcw-week');
    Format.load();
    assert.equal(Format.get(table, 'mb'), 'lcw-month');
    assert.equal(Format.get(table, 'retail'), 'lcw-week');
    assert.ok(Format.usesMerchCalendar(table));
    Format.set(table, 'mb', 'date');
    Format.set(table, 'retail', 'week');
    assert.equal(Format.usesMerchCalendar(table), false);
  }
  assert.equal(Format.get('cp', 'OPD'), 'month');
  assert.equal(Format.get('orders', 'OPD'), 'week');
  assert.equal(Format.widestSample('lcw-week', 'en'), Format.widestSample('week', 'en'));
  assert.equal(Format.widestSample('lcw-month', 'tr'), Format.widestSample('month', 'tr'));
  for (const source of [APP, SPREADSHEET]) assert.match(source, /api\.menuItems\(/);
  const items = Format.menuItems('lcw-week', 'tr');
  assert.deepEqual(items.filter(i => i.heading).map(i => i.heading), ['LCW Merch Calendar', 'Global Calendar']);
  assert.deepEqual(items.filter(i => i.checked).map(i => i.mode), ['lcw-week']);
  assert.equal(new Set(items.filter(i => i.mode).map(i => i.ariaLabel)).size, 5);
});

test('CP ve Siparişler rapor, detay ve Excel çıktılarında seçili iş dönemini metin olarak korur', t => {
  const { loadAppMainFunctions, extractFunction } = require('./helpers/app-main-functions');
  const drawer = fs.readFileSync(path.join(ROOT, 'public', 'detail-drawer.js'), 'utf8');
  const key = 'OPD', row = { OPD: '2026-05-01' };
  DD.setMerchCalendar({ weeks });
  t.after(() => { DD.clearMerchCalendar(); Format.load(); });
  const app = loadAppMainFunctions([
    'detailTableViewSnapshot', 'isTableDateDisplayColumn', 'tableDateColumnHasCustomFormat',
    'columnDateFormatMode', 'columnDateText', 'tableCellDisplayText',
  ], {
    window: { BLDateDisplayFormat: Format }, appLang: 'tr', coerceDateLoose: Format.toDate,
    cpLogisticHasDetails: () => false, isDateColType: type => type === 'date',
    tableViewAllKeys: () => [key], normalizedColumnOrder: () => [key],
    colmgr: { cp: { hidden: new Set() }, orders: { hidden: new Set() } },
    COLS_BY_TABLE: { cp: [{ k: key, type: 'date' }], orders: [{ k: key, type: 'date' }] },
    tableColumnLabel: () => key, tableColumnGroupLabel: () => '', colWidthPx: () => 100,
    tableViewPresetState: () => 'all', tableViewEffectiveKeys: () => [key],
  });
  const excel = new Function('valueOf', ['excelValueOf', 'excelFormatOf'].map(name => extractFunction(drawer, name)).join('\n')
    + '\nreturn {excelValueOf, excelFormatOf};')((col, record) => col.format(col.value(record), record));
  Format.set('cp', key, 'lcw-month');
  Format.set('orders', key, 'month');
  for (const [table, expected] of [['cp', 'NİSAN 2026'], ['orders', 'MAYIS 2026']]) {
    const col = app.detailTableViewSnapshot(table).columns[0];
    assert.equal(col.format(col.value(row), row), expected);
    assert.equal(excel.excelValueOf(col, row), expected);
    assert.equal(excel.excelFormatOf(col, row), '@');
    assert.equal(row.OPD, '2026-05-01');
  }
});

test('geç gelen takvim yalnız LCW sütunu olan açık tabloyu yeniler ve açık editörü bekler', t => {
  const { loadAppMainFunctions } = require('./helpers/app-main-functions');
  t.after(() => Format.load());
  let paints = 0, blur;
  const editor = { matches: () => true, addEventListener: (name, fn) => { assert.equal(name, 'blur'); blur = fn; } };
  const table = { contains: el => el === editor };
  const document = { getElementById: () => table, activeElement: editor };
  const deferred = new Set();
  const { refreshMerchDateColumns } = loadAppMainFunctions(['refreshMerchDateColumns'], {
    document, window: { BLDateDisplayFormat: Format }, TABLE_REPORT_TABLE_IDS: { cp: 'cpTable', orders: 'ordersTable' },
    _tableRangeViews: new Map([[table, { rerender: () => paints++ }]]), _deferredTabRenders: deferred,
    currentActiveTab: () => 'cp', setTimeout: fn => fn(),
  });
  Format.set('cp', 'OPD', 'lcw-week');
  Format.set('orders', 'OPD', 'lcw-month');
  refreshMerchDateColumns('orders');
  assert.ok(deferred.has('orders'));
  refreshMerchDateColumns('cp');
  assert.equal(paints, 0);
  document.activeElement = null;
  blur();
  assert.equal(paints, 1);
  Format.set('cp', 'OPD', 'month');
  refreshMerchDateColumns('cp');
  assert.equal(paints, 1);
});
