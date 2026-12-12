'use strict';
/* Uçtan uca veri tutarlılığı denetiminde (2026-12-12, demo veri + gerçek sunucu) bulunan iki
   modüller arası sapmanın kalıcı bekçisi.
   1) Aynı IAS vasıtası CP / Siparişler / Sipariş Özeti'nde ham yazımla ("GEMI", "UCAK"),
      Backlog'da ve üretim bakiyesinde normalize yazımla ("Gemi", "Uçak") görünüyordu: Siparişler
      Del. Type filtresinde aynı vasıta iki ayrı değer oluyordu. Tek kural:
      BLBusinessRules.normalizeTransitDelType (Backlog 'YÜKLEME TİPİ' ile aynı).
   2) LFL ASAS ayrıştırıcısı Lisansör sütunu yokken bulanık başlık eşlemesiyle "Lisans"
      sütununu Lisansör sayıyordu ("LISANSOR".includes("LISANS")): LFL Lisansör boyutu lisans
      adlarını, sunucu dtrType ise her satırı NON-DTR gösteriyordu. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const parse = require(path.join(ROOT, 'server', 'lib', 'parse.js'));
const lfl = require(path.join(ROOT, 'server', 'lib', 'lfl.js'));

function asas(overrides = {}) {
  return {
    'Sipariş Kod': '4100001', 'Model Adı': 'MODEL-1', 'Renk Kod': 'C01', 'Renk': 'SİYAH',
    'Net Alım Sipariş Miktarı': 10000, 'Kalan Alım Sipariş Miktarı': 10000, 'Antrepoya Giren Miktar': 0,
    'Kalan Alım Sipariş Miktarı_Merkez Sevke Hazır Depo': 0, 'FOB Fiyatı': 5, 'Üretici': 'SUPPLIER',
    'Sezon': 'W6', 'Buyer Grup (TR)': 'BG', 'Siparişin Üretildiği Ülke': 'CIN',
    'Orijinal Exfactory Merch Tarih': '2026-01-01', 'Retail Depo Tarih Yıl Ay Gün': '2026-06-01',
    'Model Bütçe Tarih Yıl Ay Gün': '2026-06-15',
    ...overrides,
  };
}
function ias(overrides = {}) {
  return {
    'Sipariş Kod': '4100001', 'Ürün Ad': 'MODEL-1', 'Renk Kod': 'C01', 'Renk Tanım': 'SİYAH',
    'Supplier Portal Statü': 'Depoda', 'Tahmini Antrepo Giriş Tarihi': '2026-03-01', // i18n-ignore
    'HANDOVER Tarihi': '2026-02-20', 'Vasita Tanim': 'GEMI', 'Yükleme Toplam Adet': 10000,
    'Net Alım Sipariş Miktarı': 10000,
    ...overrides,
  };
}
function built(asasRows, iasRows) {
  const overrides = {
    antrepoMatchConfig: parse.defaultAntrepoMatchConfig(),
    submap: {}, delmap: {}, suppfobmap: {}, suppfobmetamap: {}, notesmap: {}, licensormap: {},
    pricingRules: [], transitRules: [],
  };
  const orders = parse.parseASASRows(asasRows, overrides.antrepoMatchConfig).orders;
  const map = parse.parseAntrepoRows(iasRows, overrides.antrepoMatchConfig);
  return {
    cp: parse.buildCPRowsFromASAS(orders, map, overrides),
    summary: parse.buildOrderSummaryRowsFromASAS(orders, map, overrides),
    backlog: parse.buildBacklogTemplateRows(orders, map, overrides, ['4100001']),
  };
}

test('IAS vasıtası CP, Sipariş Özeti ve Backlog\'da aynı yazımla görünür', () => {
  for (const [raw, expected] of [['GEMI', 'Gemi'], ['UCAK', 'Uçak'], ['gemi', 'Gemi']]) {
    // Kapanmış sipariş: satırın Del. Type'ı IAS parsiyelinden gelir.
    const closed = built([asas({ 'Kalan Alım Sipariş Miktarı': 0, 'Antrepoya Giren Miktar': 10000 })], [ias({ 'Vasita Tanim': raw })]);
    const cpRow = closed.cp.find(row => String(row['Order Code']) === '4100001') || null;
    const summaryRow = closed.summary.find(row => String(row['Order Code']) === '4100001');
    const backlogRow = closed.backlog.find(row => String(row['Sipariş Kod']) === '4100001');
    if (cpRow) assert.equal(cpRow['Del. Type'], expected, `CP ${raw}`);
    assert.equal(summaryRow['Del. Type'], expected, `Özet ${raw}`);
    assert.equal(backlogRow['YÜKLEME TİPİ'], expected, `Backlog ${raw}`);

    // Açık sipariş + parsiyel: parsiyel segmenti de normalize yazımı taşır.
    const open = built([asas({ 'Kalan Alım Sipariş Miktarı': 6000, 'Antrepoya Giren Miktar': 4000 })], [ias({ 'Vasita Tanim': raw, 'Yükleme Toplam Adet': 4000 })]);
    const partial = open.cp[0]._logisticSegments.find(segment => segment.kind === 'partial');
    assert.equal(partial.delType, expected, `CP parsiyel ${raw}`);
    assert.ok(open.cp[0]._logisticDelTypeValues.every(value => value === 'Gemi' || value === expected), `CP filtre değerleri ${raw}`);
  }
});

test('LFL: Lisansör sütunu yokken Lisans sütunu Lisansör sayılmaz', () => {
  const row = {
    'Sipariş Kod': '1234567', 'Model Adı': 'MODEL A', 'Renk Kod': 'C01', 'FOB Fiyatı': 5.5,
    'Net Alım Sipariş Miktarı': 1000, Sezon: 'S7', 'Model Bütçe Tarih Yıl Ay Gün': '2027-02-01',
    'Merch Alt Grup Kod': 'MAG1', 'Merch Marka Yaş Grup Kod': 'MMYG1', 'Ürün Klasman': 'KAZAK',
    Üretici: 'ÜRETİCİ A', 'Siparişin Üretildiği Ülke': 'INDIA', 'Buyer Grup (TR)': 'GRUP A', Buyer: 'BUYER A',
    Lisans: 'DISNEY',
  };
  const parsed = lfl.parseLFLRows([row], 'ASAS');
  assert.equal(parsed.rows[0].license, 'DISNEY');
  assert.equal(parsed.rows[0].licensor, '');
  assert.equal(parsed.rows[0].dtrType, '');
  assert.equal(parsed.meta.sheets[0].mappedHeaders.licensor, undefined);

  // Gerçek Lisansör sütunu varsa okunmaya devam eder.
  const withLicensor = lfl.parseLFLRows([{ ...row, Lisansör: 'DTR' }], 'ASAS');
  assert.equal(withLicensor.rows[0].licensor, 'DTR');
  assert.equal(withLicensor.rows[0].dtrType, 'DTR');
});
