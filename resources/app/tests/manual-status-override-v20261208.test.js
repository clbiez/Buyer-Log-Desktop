'use strict';
/* Manuel statü (statusmap): Buyer Log bakiyesine sabit listeden statü verilir; ETA, öncelik ve Backlog
   raporlarına yansır; ekipçe paylaşılır; gerçek IAS kaydı gelince düşer; kaynak değişince çakışma işaretlenir. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const parse = require(path.join(ROOT, 'server', 'lib', 'parse.js'));
const rules = require(path.join(ROOT, 'public', 'business-rules.js'));
const policy = require(path.join(ROOT, 'server', 'lib', 'shared-sync-policy.js'));
const cpStore = require(path.join(ROOT, 'server', 'lib', 'cp-shared-store.js'));
const scope = require(path.join(ROOT, 'server', 'lib', 'override-scope.js'));

const APPROVED = 'Yükleme Onayı Verildi'; // i18n-ignore
const TRANSIT = 'Yol Operasyonları'; // i18n-ignore

function asas(overrides = {}) {
  return {
    'Sipariş Kod': '1001', 'Model Adı': 'MODEL-1', 'Renk Kod': 'C01', 'Renk': 'SİYAH',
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
    'Sipariş Kod': '1001', 'Ürün Ad': 'MODEL-1', 'Renk Kod': 'C01', 'Renk Tanım': 'SİYAH',
    'Supplier Portal Statü': TRANSIT, 'Tahmini Antrepo Giriş Tarihi': '2026-03-01',
    'HANDOVER Tarihi': '2026-02-20', 'Vasita Tanim': 'Gemi', 'Yükleme Toplam Adet': 3000,
    'Net Alım Sipariş Miktarı': 10000,
    ...overrides,
  };
}
const KEY = parse.orderLineKey('1001', 'MODEL-1', 'C01');
function ov(statusmap = {}) {
  return {
    antrepoMatchConfig: parse.defaultAntrepoMatchConfig(),
    submap: {}, delmap: {}, suppfobmap: {}, suppfobmetamap: {}, notesmap: {}, licensormap: {},
    pricingRules: [], transitRules: [], statusmap,
  };
}
function build(asasRows, iasRows, statusmap) {
  const overrides = ov(statusmap);
  const orders = parse.parseASASRows(asasRows, overrides.antrepoMatchConfig).orders;
  const map = parse.parseAntrepoRows(iasRows, overrides.antrepoMatchConfig);
  return {
    segments: parse.buildBacklogOperationalRows(orders, map, overrides),
    cp: parse.buildCPRowsFromASAS(orders, map, overrides)[0],
    detail: parse.buildBacklogDetailRows(orders, map, overrides, {}),
  };
}
const record = (status, extra = {}) => ({ [KEY]: { status, note: '', sourceStatus: 'Üretimde', sourceLoadedQty: 0, setAt: '2026-12-08T00:00:00Z', by: 'u1', byName: 'U 1', ...extra } });

test('sabit liste: kaynak statü metinleri, Eksik Yükleme hariç', () => {
  assert.ok(rules.MANUAL_STATUS_OPTIONS.includes(APPROVED));
  assert.ok(rules.MANUAL_STATUS_OPTIONS.includes(TRANSIT));
  assert.ok(!rules.MANUAL_STATUS_OPTIONS.includes('Eksik Yükleme'));
  assert.strictEqual(rules.manualStatusOption('yol operasyonları'), TRANSIT);
  assert.strictEqual(rules.manualStatusOption('Serbest metin'), null);
});

test('kaynak bağlamı: her aktif satır kaynak statüyü ve IAS yüklenen adedi taşır (düzenleyici tabanı)', () => {
  const { cp } = build([asas()], [ias()], {});
  const source = row => (Object.hasOwn(row, '_statusSource') ? row._statusSource : row.STATUS); // istemci cpManualStatusSource ile aynı
  assert.strictEqual(source(cp), 'Üretimde');
  assert.strictEqual(cp._iasLoadedQty, 3000);
  assert.ok(!Object.hasOwn(cp, '_statusOverride'), 'kayıt yoksa alan gönderilmez');
  // Varsayılan değerler yanıta yazılmaz (30k satırda bayt): kaynak STATUS'a eşit, adet 0.
  const plain = build([asas()], [], {}).cp;
  assert.strictEqual(plain.STATUS, 'Üretimde');
  assert.ok(!Object.hasOwn(plain, '_statusSource') && !Object.hasOwn(plain, '_iasLoadedQty') && !Object.hasOwn(plain, '_statusOverride'));
  const js = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
  assert.match(js, /function cpManualStatusSource\(row\)\{\n  return row&&Object\.prototype\.hasOwnProperty\.call\(row,'_statusSource'\)\?norm\(row\._statusSource\):norm\(row&&row\.STATUS\);/);
  assert.doesNotMatch(js.replace(/function cpManualStatusSource[\s\S]*?\n\}/, ''), /row\._statusSource/, 'kaynak statü yalnız yardımcıdan okunur');
});

test('üretim sonrası manuel statü hesaplara ve Backlog raporuna yansır', () => {
  const { segments, cp, detail } = build([asas()], [], record(TRANSIT));
  const balance = segments[0];
  assert.strictEqual(balance._status, TRANSIT);
  assert.strictEqual(balance._segmentKind, 'manual');
  assert.strictEqual(balance.kalan, 0, 'üretim bakiyesi sayılmaz');
  assert.strictEqual(cp.STATUS, TRANSIT);
  assert.strictEqual(cp['Remaining Units'], 0, 'yüklenmiş sayılır');
  assert.strictEqual(cp._logisticSegments[0].id, 'manual-0');
  assert.strictEqual(cp._logisticSegments[0].manualStatus, true);
  assert.strictEqual(cp._statusOverride.state, 'active');
  assert.strictEqual(rules.operationalStageOf(cp.STATUS), 'IN_TRANSIT');
  assert.strictEqual(detail[0]['GÜNCEL DURUM\n(STATUS)'], TRANSIT);

  const warehouse = build([asas()], [], record('Depoda'));
  assert.strictEqual(warehouse.segments[0].antrepo, 10000, 'Depoda: depo adedi');
  assert.strictEqual(warehouse.cp.STATUS, 'Depoda');
});

test('üretim aşamasındaki manuel statü bakiye olarak kalır (Yükleme Onayı Verildi → onaya dayalı ETA)', () => {
  const { segments, cp } = build([asas()], [], record(APPROVED));
  assert.strictEqual(segments[0]._segmentKind, 'production');
  assert.strictEqual(segments[0]._status, APPROVED);
  assert.strictEqual(cp.STATUS, APPROVED);
  assert.strictEqual(cp._logisticSegments[0].manualStatus, true);
});

test('gerçek IAS kaydı gelince manuel değer düşer (expired); bakiye kalmazsa da düşer', () => {
  let r = build([asas()], [ias()], record(TRANSIT, { sourceLoadedQty: 0 }));
  const balance = r.segments.find(s => s._segmentKind === 'production');
  assert.strictEqual(balance._status, 'Üretimde');
  assert.strictEqual(r.cp._statusOverride.state, 'expired');

  // Kayıt parsiyel varken girildiyse (taban 3.000) aynı IAS tablosunda uygulanmaya devam eder.
  r = build([asas()], [ias()], record(TRANSIT, { sourceLoadedQty: 3000 }));
  assert.strictEqual(r.cp._statusOverride.state, 'active');
  assert.strictEqual(r.segments.find(s => s._segmentKind === 'manual')._status, TRANSIT);

  r = build([asas()], [ias({ 'Yükleme Toplam Adet': 10000 })], record(TRANSIT, { sourceLoadedQty: 0 }));
  assert.strictEqual(r.cp._statusOverride.state, 'expired');
});

test('kaynak değişti → conflict (uygulanmaya devam eder); kaynak manuel değere ulaştı → caughtUp', () => {
  // Kayıt "Üretimde" iken girildi; ASAS onayı geldi → kaynak artık Yükleme Onayı Verildi.
  let r = build([asas({ 'Buying Son Onay Tarihi': '2026-01-10' })], [], record(TRANSIT));
  assert.strictEqual(r.cp._statusOverride.state, 'conflict');
  assert.strictEqual(r.cp._statusOverride.sourceStatusAtSet, 'Üretimde');
  assert.strictEqual(r.cp._statusOverride.sourceStatusNow, APPROVED);
  assert.strictEqual(r.cp.STATUS, TRANSIT);

  r = build([asas({ 'Buying Son Onay Tarihi': '2026-01-10' })], [], record(APPROVED));
  assert.strictEqual(r.cp._statusOverride.state, 'caughtUp');
  assert.strictEqual(r.cp._logisticSegments[0].manualStatus, false);
});

test('liste dışı kayıt yok sayılır', () => {
  const { cp } = build([asas()], [], record('Uydurma'));
  assert.strictEqual(cp.STATUS, 'Üretimde');
  assert.ok(!Object.hasOwn(cp, '_statusOverride'));
});

test('ekip paylaşımı: cp-order status alanı eşler arası kanalda, sahip yazar; kapsam kırpması', () => {
  assert.ok(policy.PEER_CP_FIELDS.has('status'));
  assert.strictEqual(cpStore.FIELDS.status, 'statusmap');
  assert.ok(scope.ORDER_SCOPED_MAPS.includes('statusmap'));
  const delta = policy.sanitizeDelta({ id: 'cp-order:1', patch: { status: { status: TRANSIT }, delivery: 'x' } }, 'outgoing');
  assert.deepStrictEqual(Object.keys(delta.patch), ['status']);
  // Sahip yazar kuralı: paylaşılan alanlardan sahibe bağlı olanlar (OWNER_CP_FIELDS, tek kaynak).
  assert.ok(policy.OWNER_CP_FIELDS.has('status'));
  const server = fs.readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  assert.match(server, /const fields = sharedSyncPolicy\.OWNER_CP_FIELDS;/);
  const localDb = fs.readFileSync(path.join(ROOT, 'server', 'lib', 'local-db.js'), 'utf8');
  assert.match(localDb, /SHARED_CP_FIELDS = sharedSyncPolicy\.OWNER_CP_FIELDS/);
});

test('"IAS kaydı yok" istisnası: onaylı bakiye (3 günden eski) ve manuel statülü bakiye İstisna Kutusu\'nda, öncelik tabanı yok', async () => {
  const readiness = require(path.join(ROOT, 'public', 'cp-readiness-engine.js'));
  const inbox = require(path.join(ROOT, 'public', 'exception-inbox.js'));
  const decision = require(path.join(ROOT, 'public', 'order-decision-engine.js'));
  assert.ok(inbox.TYPES.includes('IAS_RECORD_MISSING'));
  const today = rules.defaultDateOrdinal('2026-01-20');
  const analyze = row => readiness.analyzeOrder(row, { today }).riskReasons;

  const approvedOld = build([asas({ 'Buying Son Onay Tarihi': '2026-01-10' })], [], {}).cp;
  assert.ok(analyze(approvedOld).includes('IAS_RECORD_MISSING'));
  const approvedFresh = build([asas({ 'Buying Son Onay Tarihi': '2026-01-19' })], [], {}).cp;
  assert.ok(!analyze(approvedFresh).includes('IAS_RECORD_MISSING'), 'yeni onay: IAS güncellenmesi için tolerans');
  const manual = build([asas()], [], record(TRANSIT)).cp;
  assert.ok(analyze(manual).includes('IAS_RECORD_MISSING'));
  const plain = build([asas()], [], {}).cp;
  assert.ok(!analyze(plain).includes('IAS_RECORD_MISSING'));

  const policy = decision.REASON_POLICY || {};
  if (policy.IAS_RECORD_MISSING) assert.strictEqual(policy.IAS_RECORD_MISSING.actionFloor, null);
  const fields = require(path.join(ROOT, 'public', 'canonical-fields.js'));
  const out = await inbox.project([approvedOld, plain], { fields, analyze: row => readiness.analyzeOrder(row, { today }), yield: () => Promise.resolve() });
  assert.strictEqual(out.counts.IAS_RECORD_MISSING, 1);
});

test('İstemci: lojistik akışında Statüyü düzelt / Kaynağa dön, STATUS işareti, yenileme sonrası gözden geçirme', () => {
  const js = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
  assert.match(js, /\$\{cpShortageActionHtml\(row,segment,segments\)\}\$\{cpManualStatusActionHtml\(row,segment\)\}/);
  assert.match(js, /if\(cpManualStatusClick\(e,el,tableKey\)\)return;/);
  assert.match(js, /setTimeout\(\(\)=>\{void reviewCpManualStatuses\(\);\},0\);/);
  // Düşen kayıtlar (IAS geldi / kaynak yetişti) temizlenir; kaynağı değişenler sorulur.
  assert.match(js, /\['expired','caughtUp'\]\.includes\(row\._statusOverride\.state\)/);
  assert.match(js, /row\._statusOverride\.state==='conflict'/);
  // "Koru" güncel kaynak tabanıyla yeniden kaydeder; "Güncel kaynakla düzelt" kaydı siler.
  assert.match(js, /cpManualStatusPatch\(row,keep\?\{status:info\.status,note:info\.note\}:null\)/);
  assert.match(js, /'importance','shortage','status'\]\.some\(field=>Object\.hasOwn\(body,field\)\)/);
});
