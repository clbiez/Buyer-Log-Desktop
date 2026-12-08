'use strict';
/* ASAS'ta yükleme onayı (Buying Son Onay Tarihi) dolu, IAS'ta siparişin HİÇ kaydı yokken
   Buyer Log bakiyesi "Üretimde" değil "Yükleme Onayı Verildi" görünür ve lojistik akışında
   Yükleme Onay Tarihi boş kalmaz. Tek kural: BLBusinessRules.loadingApprovalBalanceStatus. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const parse = require(path.join(ROOT, 'server', 'lib', 'parse.js'));
const rules = require(path.join(ROOT, 'public', 'business-rules.js'));
const APPROVED = 'Yükleme Onayı Verildi'; // i18n-ignore

function asas(overrides = {}) {
  return {
    'Sipariş Kod': 'A', 'Model Adı': 'MODEL-1', 'Renk Kod': 'C01', 'Renk': 'SİYAH',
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
    'Sipariş Kod': 'A', 'Ürün Ad': 'MODEL-1', 'Renk Kod': 'C01', 'Renk Tanım': 'SİYAH',
    'Supplier Portal Statü': 'Yol Operasyonları', 'Tahmini Antrepo Giriş Tarihi': '2026-03-01',
    'HANDOVER Tarihi': '2026-02-20', 'Vasita Tanim': 'Gemi', 'Yükleme Toplam Adet': 3000,
    'Net Alım Sipariş Miktarı': 10000,
    ...overrides,
  };
}
function ov(extra = {}) {
  return {
    antrepoMatchConfig: parse.defaultAntrepoMatchConfig(),
    submap: {}, delmap: {}, suppfobmap: {}, suppfobmetamap: {}, notesmap: {}, licensormap: {},
    pricingRules: [], transitRules: [],
    ...extra,
  };
}
function parsed(asasRows, iasRows, overrides = ov()) {
  const orders = parse.parseASASRows(asasRows, overrides.antrepoMatchConfig).orders;
  const map = parse.parseAntrepoRows(iasRows, overrides.antrepoMatchConfig);
  return { orders, map, overrides };
}
const SHIP_CONF = { 'Buying Son Onay Tarihi': '2026-01-10' };

test('kural: yalnız IAS kaydı yok + onay tarihi var + üretim durumu', () => {
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Üretimde', '2026-01-10', false), APPROVED);
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Üretimde', new Date(2026, 0, 10), false), APPROVED);
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Üretimde', null, false), 'Üretimde');
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Üretimde', '', false), 'Üretimde');
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Üretimde', 'geçersiz', false), 'Üretimde');
  // Parsiyeli olan siparişte ASAS'ın tek "son onay" tarihi kalan bakiyeye devredilmez.
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Üretimde', '2026-01-10', true), 'Üretimde');
  // Üretim dışı durumlara dokunulmaz.
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Eksik Yükleme', '2026-01-10', false), 'Eksik Yükleme');
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Depoda', '2026-01-10', false), 'Depoda');
  // Yalnız gösterim etiketi: hesaplamalarda (transit/ETA/Priority/risk) bugünkü gibi üretim bakiyesi.
  assert.strictEqual(rules.operationalStageOf(APPROVED), 'PRODUCTION');
  assert.strictEqual(rules.operationalStageOf('Loading Approval Given'), 'PRODUCTION');
  assert.strictEqual(rules.isProductionStatus(APPROVED), true);
  assert.strictEqual(rules.isLoadingApprovalGivenStatus('LOADING APPROVAL GIVEN'), true);
  assert.strictEqual(rules.isLoadingApprovalGivenStatus('Yükleme Operasyonları'), false);
});

test('Backlog/CP: onaylı ve IAS kaydı olmayan sipariş bakiyesi "Yükleme Onayı Verildi", onay tarihi korunur', () => {
  const { orders, map, overrides } = parsed([asas(SHIP_CONF)], []);
  const rows = parse.buildBacklogOperationalRows(orders, map, overrides);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0]._status, APPROVED);
  assert.strictEqual(rows[0]._segmentKind, 'production');
  assert.ok(rows[0].shipConf instanceof Date, 'bakiye segmenti onay tarihini taşımalı');
  assert.ok(rows[0]._arr, 'antrepo tahmini Ex-Factory üzerinden hesaplanmaya devam eder');

  const [cp] = parse.buildCPRowsFromASAS(orders, map, overrides);
  assert.strictEqual(cp.STATUS, APPROVED);
  assert.deepStrictEqual(cp._logisticStatusValues, [APPROVED]);
  assert.strictEqual(cp._logisticSegments[0].kind, 'production');
  assert.strictEqual(cp._logisticSegments[0].status, APPROVED);

  const [summary] = parse.buildOrderSummaryRowsFromASAS(orders, map, overrides);
  assert.strictEqual(summary.STATUS, APPROVED);
  assert.strictEqual(summary['Del. Type'], 'Gemi');
});

test('Onay tarihi yoksa ya da IAS parsiyeli varsa bakiye Üretimde kalır', () => {
  let p = parsed([asas()], []);
  let rows = parse.buildBacklogOperationalRows(p.orders, p.map, p.overrides);
  assert.strictEqual(rows[0]._status, 'Üretimde');
  assert.strictEqual(rows[0].shipConf, null);

  p = parsed([asas(SHIP_CONF)], [ias()]);
  rows = parse.buildBacklogOperationalRows(p.orders, p.map, p.overrides);
  const production = rows.find(row => row._segmentKind === 'production');
  assert.ok(production);
  assert.strictEqual(production._status, 'Üretimde');
  assert.strictEqual(production.shipConf, null, 'parsiyelli siparişte bakiye önceki onayı devralmaz');
  assert.ok(rows.find(row => row._segmentKind === 'ias').shipConf instanceof Date);
});

test('Pasif sipariş onaylı olsa da Depoda kalır', () => {
  const { orders, map, overrides } = parsed([asas({ ...SHIP_CONF, 'Kalan Alım Sipariş Miktarı': 0 })], []);
  const rows = parse.buildBacklogOperationalRows(orders, map, overrides);
  assert.strictEqual(rows[0]._status, 'Depoda');
});

test('İstemci: lojistik akışı onaylı bakiyede onay tarihini ve TR/EN etiketi gösterir', () => {
  const js = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
  assert.match(js, /'Yükleme Onayı Verildi':'Loading Approval Given'/);
  assert.match(js, /'Loading Approval Given':'Yükleme Onayı Verildi'/);
  assert.match(js, /segment\.synthetic&&!BLBusinessRules\.isLoadingApprovalGivenStatus\(segment\.status\)\?'—'/);
  assert.match(js, /segment\.kind==='production'&&BLBusinessRules\.isLoadingApprovalGivenStatus\(segment\.status\)\) return appLang==='en'\?'Loading approved · no IAS record yet':'Yükleme onayı verildi · IAS kaydı yok'/);
});
