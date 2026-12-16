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
  // IAS kaydı var ama tarihi bilinmiyor: ASAS'ın tek "son onay" tarihi kalan bakiyeye devredilmez.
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

test('Onay tarihi yoksa ya da onay parsiyele aitse bakiye Üretimde kalır', () => {
  let p = parsed([asas()], []);
  let rows = parse.buildBacklogOperationalRows(p.orders, p.map, p.overrides);
  assert.strictEqual(rows[0]._status, 'Üretimde');
  assert.strictEqual(rows[0].shipConf, null);

  // Onay (10.01) parsiyelin Handover'ından (20.02) önce: onay o parsiyele aittir.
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
  // v20261216: onay tarihi lojistik akışının sipariş satırında bir kez görünür (onaylı bakiyede de);
  // parsiyel/bakiye şeritleri onay tarihi taşımaz, üretim bakiyesi önceki onayı devralmış görünmez.
  assert.match(js, /<div class="cpFlowOrderLine" data-no-i18n>[^\n]*\$\{en\?'Loading approval':'Yükleme onayı'\} <b>\$\{fmtDate\(loadingApproval\)\|\|'—'\}<\/b>/);
  const fn = name => { const i = js.indexOf(`function ${name}(`); assert.ok(i >= 0, name); return js.slice(i, js.indexOf('\nfunction ', i + 10)); };
  for (const name of ['cpFlowLaneInfoHtml', 'cpFlowPlainSpec', 'cpFlowResultHtml']) assert.doesNotMatch(fn(name), /loadingApproval/);
  assert.match(js, /segment\.kind==='production'&&BLBusinessRules\.isLoadingApprovalGivenStatus\(segment\.status\)\) return appLang==='en'\?'Loading approved · no IAS record yet':'Yükleme onayı verildi · IAS kaydı yok'/);
});

test('Onaya dayalı ETA: onaylı bakiyede ETA onay (= etkin Ex-Factory) + transit, bugüne kaydırılmaz; indirim uyarısı yok', () => {
  const base = { exFactory: '2026-07-15', retailDate: '2026-12-01', status: 'Üretimde', delType: 'Gemi', rules: [], today: '2026-07-25' };
  const production = rules.computePriorityFlags(base);
  const approved = rules.computePriorityFlags({ ...base, status: APPROVED });
  const days = approved.transitDays;
  assert.ok(Number.isFinite(Number(days)));
  assert.strictEqual(approved.estimatedAntrepo, rules.defaultDateOrdinal('2026-07-15') + Number(days));
  assert.strictEqual(production.estimatedAntrepo, rules.defaultDateOrdinal('2026-07-25') + Number(days), 'üretim bugünkü gibi kayar');
  assert.ok(production.signals.some(signal => signal.code === 'DISCOUNT_DELAY'));
  assert.ok(!approved.signals.some(signal => signal.code === 'DISCOUNT_DELAY'), 'onaylı bakiyede indirim uyarısı yok');
  assert.strictEqual(approved.handoverWarning, false, 'Action Priority HANDOVER_PENDING davranışı değişmez');

  const risk = input => rules.computeBacklogRisk({ segmentKind: 'production', exFactory: '2026-07-15', today: '2026-07-25', transitDays: 70, retailDate: '2026-12-01', ...input });
  assert.strictEqual(risk({ status: APPROVED }).estimatedAntrepo, rules.defaultDateOrdinal('2026-07-15') + 70);
  assert.strictEqual(risk({ status: 'Üretimde' }).estimatedAntrepo, rules.defaultDateOrdinal('2026-07-25') + 70);
});

test('Teslimat motorları: onaylı bakiyede PRODUCTION_DELAY ve EX_FACTORY_OVERDUE üretilmez', () => {
  const engine = require(path.join(ROOT, 'public', 'backlog-delivery-engine.js'));
  const ord = engine.defaultOrdinal;
  const row = status => ({
    'Sipariş Kod': '1', 'Model Adı': 'M', 'Renk Kod': 'C', 'GÜNCEL DURUM\n(STATUS)': status, 'YÜKLEME TİPİ': 'Gemi',
    'Retail Depo Tarih Yıl Ay Gün': '2026-09-20', 'Orijinal Exfactory Merch Tarih': '2026-08-01',
    'REVİZE YÜKLEME TARİHİ\n(EX-FACTORY)': '2026-08-01', 'Adet': 100, // i18n-ignore
    _backlogExcel: { transitDays: 70, transitRule: { delType: 'Gemi', days: 70 } },
  });
  const run = status => engine.analyzeOrder(row(status), { today: ord('2026-09-05'), dateOrdinal: ord });
  assert.ok(run('Üretimde').riskReasons.includes('PRODUCTION_DELAY'));
  const approved = run(APPROVED);
  assert.ok(!approved.riskReasons.includes('PRODUCTION_DELAY'));
  assert.strictEqual(approved.eta, ord('2026-08-01') + 70);
  const readiness = fs.readFileSync(path.join(ROOT, 'public', 'cp-readiness-engine.js'), 'utf8');
  assert.match(readiness, /if \(preLoad && !loadingApproved && daysToLoad != null && daysToLoad < 0\) reasons\.push\('EX_FACTORY_OVERDUE'\)/);
});

test('Parsiyelli sipariş: onay tüm parsiyellerin Handover/Talep tarihinden SONRAYSA kalan bakiye onaylı; belirsizse Üretimde', () => {
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Üretimde', '2026-03-10', [{ handover: '2026-02-20' }, { loadingRequest: '2026-03-01' }]), APPROVED);
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Üretimde', '2026-03-10', [{ handover: '2026-03-10' }]), 'Üretimde', 'aynı gün: onay o parsiyele ait olabilir');
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Üretimde', '2026-03-10', [{ handover: '2026-02-20' }, { handover: null, loadingRequest: null }]), 'Üretimde', 'tarihsiz parsiyel: belirsiz');
  assert.strictEqual(rules.loadingApprovalBalanceStatus('Üretimde', '2026-03-10', [{ handover: '2026-02-20', loadingRequest: '2026-03-15' }]), 'Üretimde');

  // Uçtan uca: 3.000 adet parsiyel 20.02'de teslim edildi, ASAS son onayı 10.03 → kalan 7.000 onaylı.
  let p = parsed([asas({ 'Buying Son Onay Tarihi': '2026-03-10' })], [ias()]);
  let rows = parse.buildBacklogOperationalRows(p.orders, p.map, p.overrides);
  let balance = rows.find(row => row._segmentKind === 'production');
  assert.strictEqual(balance._status, APPROVED);
  assert.ok(balance.shipConf instanceof Date);
  const [cp] = parse.buildCPRowsFromASAS(p.orders, p.map, p.overrides);
  assert.strictEqual(cp._logisticSegments.find(s => s.kind === 'production').status, APPROVED);

  // Onay parsiyelin handover'ından önce → onay o parsiyele aittir, bakiye Üretimde.
  p = parsed([asas({ 'Buying Son Onay Tarihi': '2026-02-10' })], [ias()]);
  rows = parse.buildBacklogOperationalRows(p.orders, p.map, p.overrides);
  balance = rows.find(row => row._segmentKind === 'production');
  assert.strictEqual(balance._status, 'Üretimde');
  assert.strictEqual(balance.shipConf, null);
});
