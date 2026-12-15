'use strict';

/* LFL ↔ Excel eşliği (ürün sahibi kararı 2026-12-15: "Excel kendi hesaplasa ne çıkarsa").
   Buyer Log hesabı değişmez; ekranda görünen değer Excel'in göstereceğiyle aynı yuvarlanır,
   kopyalama/Excel'e aktarma ise Excel'in hesapta kullanacağı TAM değeri taşır. Böylece
   Excel'de yapıştırılan iki FOB hücresiyle =B/C-1, Buyer Log'daki değişimle birebir aynıdır
   (eskiden pano yalnız yuvarlanmış "$ 3,28" metnini taşıyor, Excel 5,13% buluyordu). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const rules = require('../public/business-rules');
const engine = require('../public/lfl-calculation-engine');
const exporter = require('../public/table-export');
const { createTableSearch } = require('./helpers/bl-table-search');

const ROOT = path.join(__dirname, '..');
const LFL = fs.readFileSync(path.join(ROOT, 'public', 'lfl.js'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');

function loadApi() {
  const context = {
    BLTableSearch: createTableSearch(),
    BLBusinessRules: rules,
    window: { classifyDtrByManufacturer() { return 'DTR'; }, isNonDtrManufacturer() { return false; }, BLLflCalculationEngine: engine, BLTableExport: exporter },
    document: { getElementById() { return null; }, querySelectorAll() { return []; }, addEventListener() {} },
    localStorage: { getItem() { return null; }, setItem() {} },
    console, setTimeout, clearTimeout,
  };
  vm.runInNewContext(LFL, context, { filename: 'public/lfl.js' });
  return context.window.__lflTest;
}

const row = (id, fob, quantity, season, extra = {}) => ({ id, orderCode: id, colourCode: 'K01', modelName: `M-${id}`, mag: 'CK4E', mmyg: 'MMYG1',
  classification: 'KEY ORME SWEAT-LISANS', manufacturer: 'MFR', country: 'CHINA', buyingGroup: 'ORME', buyer: 'BUYER', season,
  inStoreMonth: season === 'W7' ? '2027-07' : '2026-07', fob, quantity, ...extra });

test('excelRound Excel ROUND ile aynıdır: 15 anlamlı hane, yarım değer sıfırdan uzağa', () => {
  assert.equal(typeof engine.excelRound, 'function');
  assert.equal(engine.excelRound(2.675, 2), 2.68);
  assert.equal(engine.excelRound(-2.675, 2), -2.68);
  // Hesapla üretilmiş, tam yarımın bir ulp altındaki değer: Excel 15 haneye indirip 1,01 gösterir.
  assert.equal(engine.excelRound(1.0049999999999997, 2), 1.01);
  assert.equal(engine.excelRound(3.28396, 2), 3.28);
  assert.equal(engine.excelRound(0.0125, 3), 0.013);
  assert.equal(engine.excelRound(0, 2), 0);
  assert.equal(Object.is(engine.excelRound(-0.001, 2), -0), false);
  assert.equal(engine.excelRound(null, 2), null);
  assert.equal(engine.excelRound('x', 2), null);
});

test('LFL ekranı ortalamayı Excel gibi yuvarlar, % iki hanelidir', () => {
  const api = loadApi();
  assert.equal(api.money(1.0049999999999997, 'USD'), '$ 1,01');
  assert.equal(api.money(3.28396, 'TRY'), '₺ 3,28');
  assert.equal(api.pct(5.30028), '+5,30%');
  assert.equal(api.pct(-13.6), '-13,60%');
  assert.equal(api.comparablePct(0), '0,00%');
});

test('Excel’e giden tam değerle yapılan =B/C-1 Buyer Log değişimine birebir eşittir', () => {
  const api = loadApi();
  // Güncel ağırlıklı FOB 3,284 / kıyas 3,1187: ekranda 3,28 / 3,12 görünür.
  const current = api.summary([row('C1', 3.30, 600, 'W7'), row('C2', 3.26, 400, 'W7')]);
  const previous = api.summary([row('P1', 3.15, 500, 'W6'), row('P2', 3.0874, 500, 'W6')]);
  const change = api.metricBetween(current, previous, 'change');
  assert.equal(api.moneySummary(current), '$ 3,28');
  assert.equal(api.moneySummary(previous), '$ 3,12');
  assert.equal(api.comparablePct(change), '+5,30%');

  // Kopyalama (ızgara) ve Excel'e aktarma aynı tipli hücreyi kullanır: tam değer + ekran biçimi.
  const cur = api.lflSummaryCell(current), prev = api.lflSummaryCell(previous), pct = api.lflChangeCell(change, 'metric');
  assert.equal(cur.z, '"$ "#,##0.00');
  assert.ok(Math.abs(cur.v - 3.284) < 1e-12, `tam değer taşınmalı: ${cur.v}`);
  assert.equal(pct.z, '+0.00%;-0.00%;0.00%');
  assert.ok(Math.abs((cur.v / prev.v - 1) - pct.v) < 1e-12, 'Excel =B/C-1 ile Buyer Log değişimi aynı olmalı');
  // Yuvarlanmış metinle (eski pano) Excel 5,13% bulurdu; bu fark artık oluşmaz.
  assert.ok(Math.abs((3.28 / 3.12 - 1) * 100 - change) > 0.1);
});

test('çok para birimli veya boş ortalama sayı olarak taşınmaz; adet ve TRY biçimi doğru', () => {
  const api = loadApi();
  const mixed = api.summary([row('A', 3, 10, 'W7'), row('B', 100, 10, 'W7', { country: 'TURKIYE' })]);
  // Karışık para birimi sayı olarak taşınmaz (yanlış toplanmasın): ekrandaki metin kalır.
  assert.equal(typeof api.lflSummaryCell(mixed).v, 'string');
  assert.equal(api.lflSummaryCell(api.summary([])).v, null);
  const lira = api.summary([row('T', 120.456, 10, 'W7', { country: 'TURKIYE' })]);
  const liraCell = api.lflSummaryCell(lira);
  assert.equal(liraCell.z, '"₺ "#,##0.00');
  assert.ok(Math.abs(liraCell.v - 120.456) < 1e-9, `TRY tam değer: ${liraCell.v}`);
  assert.equal(api.lflChangeCell(null, 'metric').v, null);
  const cell = api.columnExcelCell({ key: 'qty', value: r => r.qty, display: r => String(r.qty), type: 'number', integer: true }, { qty: 62998 });
  assert.equal(cell.v, 62998);
  assert.equal(cell.z, '#,##0');
});

test('table-export toHTML sayı hücresine Excel tam değerini (x:num) ve biçimini yazar', () => {
  const matrix = exporter.buildMatrix({ records: [{ fob: '$ 3,28', chg: '+5,30%', name: 'SWEAT' }], columns: [{ k: 'name' }, { k: 'fob' }, { k: 'chg' }] });
  const html = exporter.toHTML(matrix, { cell: col => (col === 1 ? { num: 3.284, numFmt: '"$ "#,##0.00' } : col === 2 ? { num: 0.0530028, numFmt: '0.00%' } : {}) });
  assert.match(html, /<table[^>]*xmlns:x="urn:schemas-microsoft-com:office:excel"/);
  assert.match(html, /<td x:num="3\.284" style="[^"]*mso-number-format:'\\0022\$ \\0022#,##0\.00';[^"]*">\$ 3,28<\/td>/);
  assert.match(html, /<td x:num="0\.0530028" style="[^"]*mso-number-format:'0\.00%';[^"]*">\+5,30%<\/td>/);
  assert.match(html, /<td style="[^"]*">SWEAT<\/td>/);
  // Sayı verilmeyen tabloda çıktı aynen kalır (CP/Siparişler kopyası etkilenmez).
  assert.doesNotMatch(exporter.toHTML(matrix), /x:num|xmlns:x/);
  assert.doesNotMatch(exporter.toHTML(matrix, { cell: () => ({ num: NaN }) }), /x:num/);
});

test('ortak tablo kopyalaması LFL tablolarında tam değeri taşır (kaynak sözleşmesi)', () => {
  // LFL tabloları ortak çatıda hücre/aralık seçimiyle kopyalanır (BLGridClipboard); hücre değeri
  // Excel'e aktarmayla aynı tipli tanımdan gelir (columnExcelCell → x:num + mso-number-format).
  assert.match(APP, /if\(typeof config\.copyText==='function'\)registerFrameworkGridClipboard\(config\);/);
  assert.match(APP, /cellValue:typeof config\.copyValue==='function'\?\(row,column\)=>config\.copyValue\(column,row\):undefined/);
  assert.match(LFL, /copyValue:\(col,row\)=>\{const def=columnByKey\.get\(col\.k\);return def&&def\.key!=='__modelImage'\?columnExcelCell\(def,row\._source\|\|row\):null;\}/);
  // FOB ortalamaları özet hücresi, değişimler tipli değişim hücresi olarak tanımlıdır.
  for (const key of ['currentAvg', 'previousAvg', 'currentFob', 'previousFob']) assert.match(LFL, new RegExp(`\\{key:'${key}'[^\\n]*summary:[a-z]=>`), key);
  for (const key of ['priceChange', 'fobChange']) assert.match(LFL, new RegExp(`\\{key:'${key}'[^\\n]*change:'metric'`), key);
  // Eski metin yolu ve paralel kopya tanımı kalmadı.
  assert.doesNotMatch(LFL, /exportDisplay:true|copyCell:|function columnExcelValue/);
  assert.doesNotMatch(APP, /_blCopyMeta|genericTableCopyMeta/);
});
