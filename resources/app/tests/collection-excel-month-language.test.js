'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ExcelJS = require('../public/vendor/exceljs.min.js');
const CanonicalFields = require('../public/canonical-fields.js');
const CapacityRequest = require('../public/capacity-request-export.js');
const ExcelDates = require('../public/excel-date-utils.js');

const APP = fs.readFileSync(path.join(__dirname, '../public/app-main.js'), 'utf8');
const TEMPLATES = fs.readFileSync(path.join(__dirname, '../public/excel-templates.js'), 'utf8');

function between(source, start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}

const storedMonths = ['AĞUSTOS 2027', 'August 2027', 202709, '2027-09', ' 09/2027 ', 'Mayıs 2027',
  'MAY 2027', 'Mart 2027', '', null, '2027-13', 'Fri Apr 03 2026 00:00:00 GMT+0300'];
const expectedMonths = {
  tr: ['AĞUSTOS 2027', 'AĞUSTOS 2027', 'EYLÜL 2027', 'EYLÜL 2027', 'EYLÜL 2027', 'MAYIS 2027',
    'MAYIS 2027', 'MART 2027', '', '', '', ''],
  en: ['AUGUST 2027', 'AUGUST 2027', 'SEPTEMBER 2027', 'SEPTEMBER 2027', 'SEPTEMBER 2027', 'MAY 2027',
    'MAY 2027', 'MARCH 2027', '', '', '', ''],
};

function loadApp(lang) {
  const column = { k: 'inStoreMonth', label: 'Model Budget Month', inStorePeriod: 'month' };
  const noop = () => {};
  const ctx = vm.createContext({
    appLang: lang,
    window: {
      BLCanonicalFields: CanonicalFields,
      BLCapacityRequest: CapacityRequest,
      BLExcelDates: ExcelDates,
    },
    ExcelJS, Date, kolManufacturers: [],
    BLExcelDates: ExcelDates,
    kolSyncRulePricing: noop, kolEnsureExcelStatusList: noop, kolAddQuotationWorksheet: noop,
    kolEffectiveValue: (row, key) => row[key], columnSchemaFor: noop,
    kolCollectionProjectionSource: row => row, kolCollectionProjectionSummary: noop,
    kolExportDescriptors: () => [{ kind: 'base', k: column.k, label: column.label, col: column }],
    kolPricingExcelCols: () => [column], kolDescriptorWidth: () => 128, kolColWidth: () => 128,
    kolExcelImageMetrics: () => ({ colChars: 20, rowPt: 50 }),
    kolPrepareModelExcelImage: noop, kolAddCellBoundExcelImage: noop,
    kolSafePricingFileName: value => value,
    kolConfirmedPricing: noop, kolConfirmedDisplay: noop, kolLandedCalc: noop, kolEffectivePricing: noop,
    kolExportSingleLineText: value => String(value ?? ''),
    kolParseMoneyNum: () => NaN, kolParseQuantityNum: () => NaN, coerceDateLoose: () => null,
    prepareEmailColumnIsPicture: () => false,
  });
  ctx.kolDownloadBuffer = buffer => { ctx.buffer = buffer; };
  vm.runInContext([
    between(APP, 'function norm(s)', '\n'),
    between(APP, 'function turknorm(s){', '\n}\n') + '\n}',
    between(APP, 'const KOL_MONTHS_TR=', '// ===================== Collection In-Store period picker'),
    between(APP, 'async function kolBuildPricingRequestWorkbook(', 'window.BL_KOL_PRICING_EXCEL='),
    between(APP, 'function prepareEmailTopicCell(', 'function prepareEmailSubjectSegment('),
    between(APP, 'async function kolExportWithImages(', 'function kolEnsureExcelStatusList('),
    between(APP, 'const MB_LIST_HEADERS', 'async function mbExportExcel('),
    TEMPLATES,
  ].join('\n'), ctx);
  return { ctx, column };
}

test('Collection and MB Excel files use the application language for legacy month values', async () => {
  for (const lang of ['tr', 'en']) {
    const { ctx } = loadApp(lang);
    const rows = storedMonths.map(inStoreMonth => ({ inStoreMonth }));
    await ctx.kolExportWithImages(rows, 'Collection');
    const visual = new ExcelJS.Workbook();
    await visual.xlsx.load(ctx.buffer);
    const mb = ctx.mbBuildWorkbook(rows);
    const reloadedMb = new ExcelJS.Workbook();
    await reloadedMb.xlsx.load(await mb.xlsx.writeBuffer());

    for (const [book, column] of [[visual, 2], [reloadedMb, 16]]) {
      const sheet = book.worksheets[0];
      assert.deepEqual(rows.map((_, i) => sheet.getCell(i + 2, column).value ?? ''), expectedMonths[lang]);
    }
    assert.deepEqual(rows.map(row => row.inStoreMonth), storedMonths);
  }
});

test('MB Excel preserves the calendar day and writes dates as GG/AA/YY, never month-first m/d/yy', async () => {
  const { ctx } = loadApp('tr');
  const calendarDay = new Date(2027, 3, 3);
  ctx.coerceDateLoose = value => value;
  const workbook = ctx.mbBuildWorkbook([{ exFactory: calendarDay, retail: calendarDay, inStore: calendarDay }]);
  const exported = new ExcelJS.Workbook();
  await exported.xlsx.load(await workbook.xlsx.writeBuffer());
  for (const column of [13, 14, 15]) {
    const cell = exported.worksheets[0].getCell(2, column);
    assert.ok(cell.value instanceof Date);
    assert.equal(cell.value.toISOString(), '2027-04-03T00:00:00.000Z');
    // Ürün kuralı 2026-12-15: MB Excel'de tarih AA/GG/YY geliyordu; her yerel ayarda GG/AA/YY olmalı.
    assert.equal(cell.numFmt, ExcelDates.DATE_FORMAT);
  }
});

test('pricing Excel, email attachments, Style Management and custom templates use the same month labels', async () => {
  for (const lang of ['tr', 'en']) {
    const { ctx, column } = loadApp(lang);
    const rows = storedMonths.map(inStoreMonth => ({ inStoreMonth }));
    const pricing = await ctx.kolBuildPricingRequestWorkbook(rows, 'Demo');
    const reloaded = new ExcelJS.Workbook();
    await reloaded.xlsx.load(pricing.buffer);

    assert.deepEqual(rows.map((_, i) => reloaded.worksheets[0].getCell(i + 2, 2).value ?? ''), expectedMonths[lang]);
    assert.deepEqual(rows.map(row => ctx.prepareEmailTopicCell(row, column).value), expectedMonths[lang]);
    assert.deepEqual(rows.map(row => ctx.kolStyleExportValue(column, row)), expectedMonths[lang]);
    const templateRecords = ctx.window.BLExcelTemplates.records(rows, 'collection');
    assert.deepEqual(Array.from(templateRecords, row => row.inStoreMonth), expectedMonths[lang]);
  }
});
