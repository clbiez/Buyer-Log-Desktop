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
function built(asasRows, iasRows, extra = {}) {
  const overrides = {
    antrepoMatchConfig: parse.defaultAntrepoMatchConfig(),
    submap: {}, delmap: {}, suppfobmap: {}, suppfobmetamap: {}, notesmap: {}, licensormap: {},
    pricingRules: [], transitRules: [],
    ...extra,
  };
  const orders = parse.parseASASRows(asasRows, overrides.antrepoMatchConfig).orders;
  const map = parse.parseAntrepoRows(iasRows, overrides.antrepoMatchConfig);
  const cp = parse.buildCPRowsFromASAS(orders, map, overrides), ordersRows = parse.buildOrdersRowsFromASAS(orders, map, overrides);
  return {
    cp,
    summary: parse.buildOrderSummaryRowsFromASAS(orders, map, overrides),
    // Sunucu yolları: özet, aynı hesapta kurulan CP / Siparişler satırlarının lojistik alanlarını yeniden kullanır.
    summaryFromCp: parse.buildOrderSummaryRowsFromASAS(orders, map, overrides, { logisticRows: cp }),
    summaryFromShared: parse.buildOrderSummaryRowsFromASAS(orders, map, overrides, { logisticRows: parse.buildSharedOrderProjectionRowsFromASAS(orders, map, overrides).orders }),
    orders: ordersRows,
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

test('Sipariş Özeti STATUS / Ant. Arrival / Del. Type Siparişler (CP) ile aynı kuraldan gelir', () => {
  const LOGISTIC = ['STATUS', 'Ant. Arrival', 'Del. Type'];
  const same = (result, label) => {
    const orderRow = result.orders.find(row => String(row['Order Code']) === '4100001');
    const summaryRow = result.summary.find(row => String(row['Order Code']) === '4100001');
    for (const key of LOGISTIC) assert.deepEqual(summaryRow[key], orderRow[key], `${label}: ${key}`);
    // Yeniden kullanım yolu bağımsız kurulumla aynı satırı üretir (aynı girdi → aynı sonuç).
    const json = value => JSON.parse(JSON.stringify(value));
    for (const variant of ['summaryFromCp', 'summaryFromShared']) assert.deepEqual(json(result[variant]), json(result.summary), `${label}: ${variant}`);
    return { orderRow, summaryRow };
  };
  // Kısmen yüklenmiş açık sipariş: IAS parsiyeli Depoda, kalan bakiye üretimde → Özet de "Üretimde" (eskiden "Depoda").
  const partial = same(built([asas({ 'Kalan Alım Sipariş Miktarı': 6000, 'Antrepoya Giren Miktar': 4000 })], [ias({ 'Vasita Tanim': 'UCAK', 'Yükleme Toplam Adet': 4000 })]), 'parsiyel');
  assert.equal(partial.summaryRow.STATUS, 'Üretimde'); // i18n-ignore
  // Kapanmış sipariş, IAS kaydı yok / var; IAS kaydı olmayan açık sipariş; elle vasıta seçimi.
  same(built([asas({ 'Kalan Alım Sipariş Miktarı': 0, 'Antrepoya Giren Miktar': 10000 })], []), 'kapalı IAS yok');
  same(built([asas({ 'Kalan Alım Sipariş Miktarı': 0, 'Antrepoya Giren Miktar': 10000 })], [ias()]), 'kapalı IAS var');
  same(built([asas()], []), 'açık IAS yok');
  const manual = same(built([asas()], [], { delmap: { 4100001: 'Uçak' } }), 'elle vasıta');
  assert.equal(manual.summaryRow['Del. Type'], 'Uçak');
  // Genel Bakış "Kalan" ASAS kalan alım olarak kalır (etiketi "Depoya Girmemiş").
  assert.equal(partial.summaryRow.Remaining, 6000);
});

test('Sipariş özeti satırında vasıta / Ex-factory yaması kayıt anı bağlamıyla artımlı uygulanır; bağlam yoksa tam kuruluma düşer', () => {
  const { applyIncrementalProjectionPatch } = require(path.join(ROOT, 'server', 'lib', 'projection-row-patch.js'));
  const { orderSummaryLogisticContext } = require(path.join(ROOT, 'server', 'lib', 'projection-rewrite.js'));
  const LOGISTIC = ['STATUS', 'Ant. Arrival', 'Del. Type'];
  const json = value => JSON.parse(JSON.stringify(value ?? null));
  const cases = [
    { label: 'açık IAS yok', asasRows: [asas()], iasRows: [] },
    { label: 'parsiyel', asasRows: [asas({ 'Kalan Alım Sipariş Miktarı': 6000, 'Antrepoya Giren Miktar': 4000 })], iasRows: [ias({ 'Yükleme Toplam Adet': 4000 })] },
    { label: 'kapalı IAS var', asasRows: [asas({ 'Kalan Alım Sipariş Miktarı': 0, 'Antrepoya Giren Miktar': 10000 })], iasRows: [ias()] },
  ];
  for (const { label, asasRows, iasRows } of cases) {
    for (const [name, patch, extra] of [
      ['Uçak', { delType: 'Uçak' }, { delmap: { 4100001: 'Uçak' } }],
      ['Ex-factory', { dates: { exFactory: '2026-02-01' } }, { datemap: { 4100001: { ex: '2026-02-01' } } }],
    ]) {
      const base = { antrepoMatchConfig: parse.defaultAntrepoMatchConfig() };
      const orders = parse.parseASASRows(asasRows, base.antrepoMatchConfig).orders;
      const map = parse.parseAntrepoRows(iasRows, base.antrepoMatchConfig);
      const before = built(asasRows, iasRows).summary[0];
      const after = { ...base, submap: {}, delmap: {}, suppfobmap: {}, suppfobmetamap: {}, notesmap: {}, licensormap: {}, pricingRules: [], transitRules: [], ...extra };
      // Bağımsız taban: kayıttan sonraki override'larla tam kurulum (tarih override'ı sunucudaki gibi uygulanır).
      const full = parse.buildOrderSummaryRowsFromASAS(parse.applyDateOverrides(orders, after), map, after)[0];
      const item = { orderCode: 4100001, patch: { model: 'MODEL-1', ccode: 'C01', ...patch } };
      const context = { delmap: after.delmap, notesmap: {}, transitRules: [], orderSummaryLogistic: orderSummaryLogisticContext([item], orders, map, after) };
      const patched = applyIncrementalProjectionPatch(json(before), item.patch, context, true, { orderSummary: true });
      // Yama gerçekten bir şey değiştirir (aksi hâlde eşitlik boş geçerdi): üretimdeki bakiyenin varışı kayar.
      if (label === 'açık IAS yok') assert.notDeepEqual(json(full['Ant. Arrival']), json(before['Ant. Arrival']), `${label} / ${name}: değişim`);
      for (const key of LOGISTIC) assert.deepEqual(json(patched[key]), json(full[key]), `${label} / ${name}: ${key}`);
      assert.equal(Object.prototype.hasOwnProperty.call(patched, '_logisticSegments'), false, 'özet satırı segment taşımaz');
      assert.throws(() => applyIncrementalProjectionPatch(json(before), item.patch, { ...context, orderSummaryLogistic: null }, true, { orderSummary: true }),
        error => error.code === 'ROW_PATCH_REQUIRES_FULL_BUILD', `${label} / ${name}: bağlamsız`);
    }
  }
});

test('Genel Bakış ASAS kalan alımı "Depoya Girmemiş" olarak etiketler (CP "Kalan Adet" ile karışmaz)', () => {
  const fs = require('node:fs');
  const breakdown = fs.readFileSync(path.join(ROOT, 'public', 'overview-breakdown.js'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
  assert.match(breakdown, /'not received':'depoya girmemiş'/);
  assert.doesNotMatch(breakdown, /'left':'kalan'/);
  assert.match(main, /'Not Received Units':'Depoya Girmemiş Adet'/);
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
