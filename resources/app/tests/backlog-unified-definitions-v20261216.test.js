'use strict';

/* 2026-12-16 ürün sahibi kararı: Backlog'daki ölçüler tek tanım setinden okunur.
   Ekran ipucu, Sunum ve Excel Backlog V3 › Tanımlar aynı ad ve açıklamayı kullanır;
   "Riskli adet" artık "CP risk işaretli" adını taşır (Teslimat Riski'nin "Riskli"
   sınıfıyla karışmaz). Excel haftalık akışında toplam satırı ve yıllı hafta etiketi. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const V3 = require('../public/backlog-v3-report.js');
const ExcelJS = require('../public/vendor/exceljs.min.js');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

function row(overrides = {}) {
  return {
    'Sezon':'W26', 'Buyer':'Ayşe', 'Sipariş Kod':'1001', 'Model Adı':'MODEL', 'Renk Kod':'01',
    'Adet':100, 'GÜNCEL DURUM\n(STATUS)':'Üretimde', 'RİSK\n(PRIORITY)':'YOK',
    'REVİZE YÜKLEME TARİHİ\n(EX-FACTORY)':'2025-12-30', 'ANTREPO GİRİŞ TARİHİ':'2026-01-20',
    ...overrides,
  };
}
const rows = [
  row(),
  row({ 'Sipariş Kod':'1002', 'Adet':50, 'GÜNCEL DURUM\n(STATUS)':'Yolda', 'REVİZE YÜKLEME TARİHİ\n(EX-FACTORY)':'2026-01-08' }),
  row({ 'Sipariş Kod':'1003', 'Adet':30, 'GÜNCEL DURUM\n(STATUS)':'Depoda', 'RİSK\n(PRIORITY)':'VAR', 'REVİZE YÜKLEME TARİHİ\n(EX-FACTORY)':'2026-01-08' }),
  row({ 'Sipariş Kod':'1004', 'Adet':20, 'GÜNCEL DURUM\n(STATUS)':'Yüklemede', 'REVİZE YÜKLEME TARİHİ\n(EX-FACTORY)':'' }),
];
const TODAY = '2026-01-15';

test('tek tanım seti: her ölçü TR/EN ad ve açıklama taşır', () => {
  assert.deepEqual([...V3.DEFINITION_ORDER], ['total', 'loaded', 'overdue', 'cpRisk', 'deliveryRisk', 'shortage', 'unknown', 'special', 'priority']);
  for (const key of V3.DEFINITION_ORDER) {
    for (const lang of ['tr', 'en']) {
      const d = V3.definition(key, lang);
      assert.ok(d.label && d.help.length > 30, key + '/' + lang);
    }
    assert.notEqual(V3.definition(key, 'tr').help, V3.definition(key, 'en').help, key + ' iki dilde ayrı metin');
  }
  assert.equal(V3.definition('cpRisk', 'tr').label, 'CP risk işaretli');
  assert.equal(V3.definition('cpRisk', 'en').label, 'CP risk-flagged');
  assert.match(V3.definition('loaded', 'tr').help, /Durum Belirsiz/, 'yüklendi oranının Durum Belirsiz içerdiği açık yazılır');
  assert.match(V3.definition('deliveryRisk', 'tr').help, /yol süresi/);
  assert.equal(V3.noPriorityLabel('tr'), '(CP öncelik etiketi yok)');
  assert.equal(V3.noPriorityLabel('en'), '(no CP priority tag)');
});

test('hafta etiketi: ekranda kısa, Excel için hafta yılıyla', () => {
  const items = V3.normalizeRows(rows, { today:TODAY });
  const short = V3.timeline(items, 'exFactory', { today:TODAY });
  assert.deepEqual(short.map(w => w.label), ['H1 · 29.12', 'H2 · 05.01']);
  const long = V3.timeline(items, 'exFactory', { today:TODAY, withYear:true });
  assert.deepEqual(long.map(w => w.label), ['2026 · H1 · 29.12', '2026 · H2 · 05.01'], '29.12.2025 haftası 2026-H1');
  assert.equal(V3.isoWeekYear('2024-12-30'), 2025);
  assert.equal(V3.isoWeekYear('2027-01-01'), 2026);
});

test('Excel Backlog V3: Tanımlar sayfası, haftalık toplam satırı, CP risk adı', async () => {
  const out = await V3.buildXlsx({ rows, headers:Object.keys(rows[0]), groupBy:'buyer' }, { ExcelJS, lang:'tr', today:TODAY });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(out.data);
  const names = book.worksheets.map(ws => ws.name);
  assert.deepEqual(names.slice(0, 4), ['Backlog Özet', 'Haftalık Akış', 'Kırılımlar', 'Backlog V3']);
  assert.equal(names[names.length - 1], 'Tanımlar');
  const texts = ws => { const all = []; ws.eachRow(r => r.eachCell(c => { if (typeof c.value === 'string') all.push(c.value); })); return all; };

  const defs = texts(book.getWorksheet('Tanımlar'));
  for (const key of V3.DEFINITION_ORDER) {
    const d = V3.definition(key, 'tr');
    assert.ok(defs.includes(d.label) && defs.includes(d.help), 'Tanımlar: ' + key);
  }
  assert.ok(defs.includes('Durum Belirsiz'), 'aşama tablosu');

  const all = book.worksheets.flatMap(texts);
  assert.ok(!all.some(v => /^Riskli (adet|sipariş)$/.test(v)), 'belirsiz "Riskli adet" adı kalmadı');
  assert.ok(all.includes('CP risk işaretli adet'));

  const flow = book.getWorksheet('Haftalık Akış');
  const ft = texts(flow);
  assert.ok(ft.includes('2026 · H1 · 29.12'), 'yıllı hafta etiketi: ' + ft.join('|'));
  let totalRow = null;
  flow.eachRow((r, no) => { if (!totalRow && r.getCell(2).value === 'Toplam' && typeof r.getCell(3).value === 'number') totalRow = no; });
  assert.ok(totalRow, 'Ex-Factory tablosunda Toplam satırı');
  assert.equal(flow.getCell(totalRow, 3).value, 180, 'haftaların toplamı (tarihsiz 20 adet hariç)');
  assert.equal(flow.getCell(totalRow, 4).value, 100, 'Ex-F geçti toplamı');
  assert.ok(ft.some(v => /Tarihi olmayan 20 adet/.test(v)), 'tarihsiz adet notu');

  const en = await V3.buildXlsx({ rows, headers:Object.keys(rows[0]), groupBy:'buyer' }, { ExcelJS, lang:'en', today:TODAY });
  const enBook = new ExcelJS.Workbook();
  await enBook.xlsx.load(en.data);
  assert.equal(enBook.worksheets[enBook.worksheets.length - 1].name, 'Definitions');
  assert.ok(texts(enBook.getWorksheet('Definitions')).includes(V3.definition('overdue', 'en').help));
});

test('Sunum ve Genel Bakış aynı CP risk adını ve tanım sözlüğünü kullanır', () => {
  const presentation = read('public/backlog-presentation-report.js');
  assert.doesNotMatch(presentation, /L\('Riskli adet'/, 'Sunum "Riskli adet" adını kullanmaz');
  assert.match(presentation, /def\('cpRisk'\)\.label/);
  const overview = read('public/backlog-overview.js');
  assert.match(overview, /R\(\)\.noPriorityLabel\(lang\(\)\)/);
  assert.match(overview, /function helpTip\(/);
});
