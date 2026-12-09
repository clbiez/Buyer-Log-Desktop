'use strict';

/* FOB sonrası gerçekleşen → Siparişler: sorgu, indirgeme, paket, ayrı depo,
   okuma anında satıra ekleme (okuma modeli işçisi + tarayıcı tek fonksiyon),
   ekran önbelleğine gömülmeme ve yetki. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-postfob-orders-'));
process.env.BUYER_LOG_LOCAL_DATA_ROOT = root;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const report = require('../server/lib/postfob-report');
const pf = require('../server/lib/postfob-orders');
const analysis = require('../public/postfob-analysis');
const intakeReport = require('../server/lib/intake-report');
const zlib = require('node:zlib');
const store = require('../server/lib/postfob-orders-store');
const view = require('../public/postfob-orders-view');

const liveSchema = (orderType = 'WChar') => intakeReport.allowedSchema({
  columns: report.DIMENSIONS.map(item => { const p = intakeReport.sourceParts(item.source); return { table: p.table, name: p.name, kind: 'column', dataType: item.key === 'order' ? orderType : 'WChar' }; }),
  measures: report.MEASURES.map(item => ({ table: 'Measures', name: intakeReport.sourceParts(item.source).name, kind: 'measure' })),
});

// Saha dışa aktarımındaki biçim (FOB_Sonrasi_Maliyet_20261208): 7 haneli sipariş, 3 karakter renk.
const cube = [
  { order: '1337453', model: 'W6DU21Z4', colour: 'R2H', qty: 6061, fob: 3.74, landedActual: 3.9468, landedForecast: 4.05, integralLast: 4.84, customsRate: 0.1066 },
  { order: '1289816', model: 'W6D790Z4', colour: 'HJY', qty: 7913, fob: 1.54, landedActual: 1.7032, landedForecast: 1.68, integralLast: 2.1735 },
  // Aynı sipariş-renk için ikinci model satırı: adet ağırlıklı tek satıra iner.
  { order: '1289816', model: 'W6D790Z5', colour: 'HJY', qty: 2087, fob: 1.60, landedActual: 1.90, landedForecast: 1.70, integralLast: 2.2 },
  // Adet 0 / ölçü yok: satır var ama gerçekleşen yok ("bekliyor").
  { order: '1341707', model: 'W6EU75Z4', colour: 'R2F', qty: 0, fob: null, landedActual: null, landedForecast: null },
];

test('sorgu: sipariş kodu partileri TREATAS ile, sezon/ufuk zorunluluğu olmadan, sipariş × model × renk düzeyinde', () => {
  const plan = pf.buildQueries({ liveFields: liveSchema(), orderCodes: ['1337453', '1337453', ' 1289816 ', '', null, 'X-1341707'], batchSize: 2 });
  assert.equal(plan.orderCount, 3);
  assert.equal(plan.queries.length, 2);
  const [first] = plan.queries;
  assert.match(first.query, /TREATAS\(\{ "1289816", "1337453" \}, 'Urun'\[sipariskod\]\)/);
  assert.match(first.query, /'Urun'\[Modelkod\]/);
  assert.match(first.query, /'Urun'\[Renkkod\]/);
  assert.doesNotMatch(first.query, /SatisUlke|SezonKod/);
  assert.match(first.query, /"landedForecast", \[TR Antrepo Landed Ongoru USD\]|"landedForecast", 'Measures'\[TR Antrepo Landed Ongoru USD\]/);
  assert.equal(first.headerMap["'Urun'[sipariskod]"], 'order');
});

test('sorgu: sayısal sipariş alanında çevrilemeyen kod atlanır ve raporlanır', () => {
  const plan = pf.buildQueries({ liveFields: liveSchema('Int64'), orderCodes: ['1337453', '00123'] });
  assert.equal(plan.queries.length, 1);
  assert.match(plan.queries[0].query, /TREATAS\(\{ 123, 1337453 \}|TREATAS\(\{ 00123, 1337453 \}/);
});

test('eşleme anahtarı: sipariş yalnız rakam ve baştaki sıfırsız, renk büyük harf', () => {
  assert.equal(pf.lineKey(' 01337453 ', 'r2h'), '1337453|R2H');
  assert.equal(pf.lineKey('LC-1337453', 'R2H'), '1337453|R2H');
  assert.equal(pf.lineKey('', 'R2H'), '');
  assert.equal(pf.lineKey('1337453', ''), '');
});

test('indirgeme Genel Bakış ile aynı hesap: birim adet ağırlıklı, oran oranların değil toplamların oranı', () => {
  const lines = pf.summarizeLines(cube);
  const hjy = lines.get('1289816|HJY');
  const expected = analysis.summarize(cube.filter(row => row.order === '1289816'));
  assert.equal(hjy.lines, 2);
  assert.equal(hjy.models, 'W6D790Z4, W6D790Z5');
  // Saklama hassasiyeti: USD 4, oran/sapma kesri 5 ondalık (ekranın iki basamak fazlası).
  assert.ok(Math.abs(hjy.landedActual - expected.landedActual) <= 0.5e-4);
  assert.ok(Math.abs(hjy.forecastGap - expected.forecastGap) <= 0.5e-5);
  assert.ok(Math.abs(hjy.landedToFob - expected.landedToFob) <= 0.5e-5);
  assert.equal(hjy.qty, 10000);
  assert.equal(hjy.wQty, undefined, 'adet ağırlığı qty alanıdır; ayrı yazılmaz');
  assert.ok(Math.abs(hjy.wForecast - (7913 * 1.68 + 2087 * 1.70)) <= 0.005);
  const pending = lines.get('1341707|R2F');
  assert.equal(pending.qty, 0);
  assert.equal(pending.landedActual, null);
});

test('paket + satır birleştirme: eşleşen, bekleyen ve küpte olmayan ayrı; sapma yüzde puanı', () => {
  const packed = pf.pack(pf.summarizeLines(cube), { orderCount: 3, cubeRows: cube.length, fetchedAt: '2026-12-08T11:05:00.000Z' });
  assert.ok(pf.isPacked(packed));
  assert.equal(packed.keys.length, 3);
  assert.equal(packed.revision, pf.pack(pf.summarizeLines([...cube].reverse()), {}).revision, 'içerik kimliği satır sırasından bağımsız');
  const rows = [
    { 'Order Code': '1337453', 'C.Code': 'R2H' },
    { 'Order Code': '1341707', 'C.Code': 'R2F' },
    { 'Order Code': '1999999', 'C.Code': 'R2H' },
    { 'Order Code': '1337453', 'C.Code': 'XXX' },
  ];
  const result = view.attach(rows, packed);
  assert.deepEqual(result, { matched: 2, total: 4 });
  assert.equal(view.lineState(rows[0]), 'matched');
  assert.equal(rows[0]._pfState, undefined, 'eşleşen satırın durumu türetilir, yazılmaz');
  assert.equal(rows[0]['PF landedActual'], 3.9468);
  assert.ok(Math.abs(rows[0]['PF forecastGap'] - (3.9468 - 4.05) / 4.05 * 100) < 1e-3);
  assert.ok(Math.abs(rows[0]._pfWForecast - 6061 * 4.05) <= 0.005);
  assert.equal(rows[0]._pfModels, 'W6DU21Z4');
  assert.equal(view.lineState(rows[1]), 'pending');
  assert.equal('PF landedActual' in rows[1], false, 'boş değer yazılmaz');
  assert.equal(rows[1]['PF qty'], 0);
  assert.equal(view.lineState(rows[2]), 'missing');
  assert.equal(rows[2]['PF landedActual'], undefined);
  assert.equal(view.lineState(rows[3]), 'missing');
  assert.equal(view.lineState({ 'Order Code': '1' }), '', 'veri hiç gelmedi');
  // Aynı paketle ikinci ekleme sonucu değiştirmez.
  const again = JSON.stringify(rows);
  view.attach(rows, packed);
  assert.equal(JSON.stringify(rows), again);
});

test('ağırlıklı alt ortalama: payda ağırlığıyla oran = Genel Bakış toplam oranı', () => {
  const packed = pf.pack(pf.summarizeLines(cube), {});
  const rows = [{ 'Order Code': '1337453', 'C.Code': 'R2H' }, { 'Order Code': '1289816', 'C.Code': 'HJY' }, { 'Order Code': '1341707', 'C.Code': 'R2F' }];
  view.attach(rows, packed);
  let num = 0, den = 0;
  for (const row of rows) { const g = row['PF forecastGap'], w = row._pfWForecast; if (Number.isFinite(g) && w > 0) { num += g * w; den += w; } }
  const total = analysis.summarize(cube).forecastGap * 100;
  // Saklama sapmayı 0,001 puan adımında tutar; ekran 0,1 puan gösterir.
  assert.ok(Math.abs(num / den - total) <= 0.5e-3, `${num / den} vs ${total}`);
});

test('ekran önbelleği: FOB sonrası Siparişler projeksiyonuna, girdi anahtarına ve model snapshot\'ına girmez', () => {
  // Satıra gömmek 30k satırda yenilemeyi ~1,8 sn uzatıyordu; paket ayrı depodadır.
  for (const file of ['../server/lib/compute-tasks.js', '../server/lib/derived-input-keys.js', '../server/lib/model-snapshot.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, file), 'utf8'), /postfob/i, file);
  }
  const server = fs.readFileSync(path.join(__dirname, '../server/server.js'), 'utf8');
  assert.doesNotMatch(server, /attachToOrders|postfobAllowed|runtime\.postfobOrders|snapshot\.postfobOrders/);
  // Saha: küp sorgusu ~90 sn → yenileme beklemez. Plan anlık; sorgu yayından SONRA arka planda.
  const refreshBody = server.slice(server.indexOf('const postfobPlan = planPostFobOrders('), server.indexOf("markPhase('page-cache');"));
  assert.doesNotMatch(refreshBody, /await[^;\n]*(fetchPostFobOrders|startPostFobOrdersBackground)|runRefreshTelemetry\(telemetry, 'Post-FOB'/);
  assert.ok(refreshBody.indexOf("publishRefreshedRuntime(id, staged)") < refreshBody.indexOf('await applyPostFobOrdersPlan(id, postfobPlan);'), 'arka plan işi veri yayınlandıktan sonra başlar');
  assert.match(server, /postfobResult = postfobPlan\.orderCodes \? \{ state: 'pending' \} : postfobPlan\.result;/);
  assert.doesNotMatch(server, /postfobOrdersStore\.read\(/, 'ana süreç önceki paketi ayrıştırmaz (tarih özet dosyasından)');
});

test('ayrı depo: yaz → oku (sıkıştırılmış + ayrıştırılmış), kimlik içerikten, sil; bozuk dosya yok sayılır', async () => {
  const packed = pf.pack(pf.summarizeLines(cube), { fetchedAt: '2026-12-08T11:05:00.000Z' });
  assert.equal(await store.readCompressed('pf-user'), null);
  const written = await store.write('pf-user', packed);
  const compressed = await store.readCompressed('pf-user');
  assert.equal(compressed.revision, written.revision);
  assert.deepEqual(JSON.parse(zlib.gunzipSync(compressed.buffer)), packed);
  assert.deepEqual((await store.read('pf-user')).keys, packed.keys);
  await store.write('pf-user', packed);
  assert.equal((await store.readCompressed('pf-user')).revision, written.revision, 'aynı paket → aynı kimlik');
  await store.write('pf-user', pf.pack(pf.summarizeLines(cube.slice(1)), { fetchedAt: '2026-12-08T11:05:00.000Z' }));
  assert.notEqual((await store.readCompressed('pf-user')).revision, written.revision);
  await assert.rejects(store.write('pf-user', { keys: [] }), TypeError);
  fs.writeFileSync(store.filePath('pf-broken'), 'bozuk');
  assert.equal(await store.read('pf-broken'), null);
  await store.remove('pf-user');
  await store.remove('pf-user');
  assert.equal(await store.readCompressed('pf-user'), null);
});

test('okuma modeli: paket kimliği nesle girer, baytlar yalnız veri kümesi yüklenirken gider, işçi yalnız sorgu dokununca ekler', async () => {
  const worker = require('../server/lib/read-model/read-model-worker');
  const { createReadModelService } = require('../server/lib/read-model/read-model-service');
  const tasksLib = require('../server/lib/compute-tasks');
  const rows = [{ _id: 1, 'Order Code': '1337453', 'C.Code': 'R2H', 'Order Quantity': 10 }, { _id: 2, 'Order Code': '1999999', 'C.Code': 'R2H', 'Order Quantity': 5 }];
  const buffer = zlib.gzipSync(Buffer.from(tasksLib.serialize({ rows }, 'projection')));
  let sidecar = { buffer: zlib.gzipSync(Buffer.from(JSON.stringify(pf.pack(pf.summarizeLines(cube), {})))), revision: 'rev1' };
  const sent = [];
  const user = { id: 'pf-rm', status: 'ACTIVE' };
  const service = createReadModelService({
    guard: { capture: () => ({ key: 'k', assertBuild() {}, assertResponse() {} }) },
    loadProjection: async () => ({ value: { buffer, uncompressedBytes: buffer.length * 10 }, manifest: { activeGeneration: 'g-pf-' + process.pid, modules: { orders: { checksum: 'c1' } } }, assertResponse() {}, release() {} }),
    loadSidecar: async (_req, module) => (module === 'orders' ? sidecar : null),
    runCompute: async (task, payload) => { sent.push({ buffer: Boolean(payload.buffer), sidecar: Boolean(payload.sidecar) }); return { value: worker.execute(task, { ...payload }), release() {} }; },
  });
  const query = extra => ({ version: 1, columns: [{ k: 'Order Code' }], offset: 0, limit: 10, ...extra });
  const plain = JSON.parse((await service.query({ currentUser: user }, 'orders', query())).body);
  assert.equal(plain.rows[0]['PF landedActual'], undefined, 'FOB sonrası sütunu yokken satıra eklenmez');
  assert.deepEqual(sent.map(item => item.sidecar), [false, true], 'paket yalnız veri kümesi yüklenirken gönderilir');
  const withPf = JSON.parse((await service.query({ currentUser: user }, 'orders', query({ columns: [{ k: 'Order Code' }, { k: 'PF landedActual', type: 'num' }] }))).body);
  assert.equal(withPf.rows[0]['PF landedActual'], 3.9468);
  assert.equal(withPf.rows[1]._pfState, 'missing');
  assert.equal(sent.at(-1).buffer, false, 'aynı nesil: veri kümesi yeniden gönderilmez');
  const sorted = JSON.parse((await service.query({ currentUser: user }, 'orders', query({ sort: { key: 'PF landedActual', dir: -1 } }))).body);
  assert.equal(sorted.rows[0]['Order Code'], '1337453');
  // Paket arka planda değişince yanıt nesli değişir; veri kümesi YENİDEN GÖNDERİLMEZ, yalnız paket değişir.
  sidecar = { buffer: zlib.gzipSync(Buffer.from(JSON.stringify(pf.pack(pf.summarizeLines(cube.map(row => ({ ...row, landedActual: row.landedActual == null ? null : row.landedActual + 1 }))), {})))), revision: 'rev2' };
  const sentBefore = sent.length;
  const afterResponse = await service.query({ currentUser: user }, 'orders', query({ columns: [{ k: 'PF landedActual', type: 'num' }] }));
  assert.match(afterResponse.generation, /:srev2$/);
  const after = JSON.parse(afterResponse.body);
  assert.equal(after.rows[0]['PF landedActual'], 4.9468);
  assert.deepEqual(sent.slice(sentBefore).map(item => [item.buffer, item.sidecar]), [[false, false], [false, true]], 'önce paketsiz sorgu, sonra yalnız paket; projeksiyon yeniden çözülmez');
  // Paket kaldırıldı (yetki/sipariş yok): eski değerler satırda kalmaz.
  sidecar = null;
  const removed = JSON.parse((await service.query({ currentUser: user }, 'orders', query({ columns: [{ k: 'PF landedActual', type: 'num' }] }))).body);
  assert.equal(removed.rows[0]['PF landedActual'], undefined);
  assert.equal(removed.rows[1]._pfState, undefined);
  assert.equal(sent.at(-1).buffer, false);
  assert.equal(view.queryNeeds({ footer: { averages: [{ key: 'FOB ($)', qtyKey: '_pfWFob' }] } }), true);
  assert.equal(view.queryNeeds({ columns: [{ k: 'FOB ($)' }], filters: [{ key: 'Season', op: 'eq', value: 'PF 1' }] }), false, 'filtre değeri sayılmaz');
  assert.equal(view.queryNeeds({ base: [{ key: 'PF forecastGap', op: 'range', min: 1 }] }), true, 'yüzey (facets) filtresi');
  assert.equal(view.queryNeeds({ groups: { status: [{ key: 'PF qty', op: 'not-blank' }] } }), true);
  assert.equal(view.queryNeeds({ column: { key: 'PF landedToFob' } }), true);
});

test('detach: attach\'ın yazdığı tüm alanları siler; yeniden attach yalnız yeni paketi gösterir', () => {
  const rows = [{ 'Order Code': '1337453', 'C.Code': 'R2H', Other: 1 }, { 'Order Code': '1999999', 'C.Code': 'R2H' }];
  view.attach(rows, pf.pack(pf.summarizeLines(cube), {}));
  assert.ok(rows[0]['PF landedActual'] > 0 && rows[0]._pfModels && rows[1]._pfState === 'missing');
  view.detach(rows);
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [{ 'Order Code': '1337453', 'C.Code': 'R2H', Other: 1 }, { 'Order Code': '1999999', 'C.Code': 'R2H' }]);
  assert.equal(view.lineState(rows[0]), '');
});

test('durum özeti: yalnız bilinen alanlar, kaldırma özeti de siler, bozuk dosya null', async () => {
  assert.equal(await store.readStatus('pf-status'), null);
  await store.write('pf-status', pf.pack(pf.summarizeLines(cube), {}));
  const saved = await store.writeStatus('pf-status', { state: 'error', code: 'X', kept: true, keptAt: '2026-12-08T20:00:00.000Z', fetchedAt: 'bozuk', extra: 'gizli' });
  assert.deepEqual(await store.readStatus('pf-status'), saved);
  assert.equal(saved.fetchedAt, null); assert.equal('extra' in saved, false);
  await assert.rejects(store.writeStatus('pf-status', { state: 'running' }), TypeError);
  fs.writeFileSync(store.statusPath('pf-status'), '{bozuk');
  assert.equal(await store.readStatus('pf-status'), null);
  await store.remove('pf-status');
  assert.equal(fs.existsSync(store.statusPath('pf-status')), false);
});

test('pencere satırı bellekteki tam satırın yerine geçerken FOB sonrası alanları taşınır, eski değerler silinir', () => {
  const known = { 'Order Code': '1', 'PF landedActual': 1, _pfState: 'missing', Other: 'x' };
  view.copyFields({ 'Order Code': '1', 'Order Quantity': 3 }, known);
  assert.equal(known['PF landedActual'], 1, 'sorgu FOB sonrası alanına dokunmadıysa satır değişmez');
  view.copyFields({ 'PF landedActual': 2, 'PF qty': 5, _pfModels: 'M' }, known);
  assert.deepEqual(known, { 'Order Code': '1', Other: 'x', 'PF landedActual': 2, 'PF qty': 5, _pfModels: 'M' });
});

test('partili yürütücü: kesme sınırına ulaşan parti eksik işaretlenir, iptal hatası yayılır', async () => {
  const plan = pf.buildQueries({ liveFields: liveSchema(), orderCodes: ['1', '2', '3'], batchSize: 1 });
  plan.queries.forEach(query => { query.maxRows = 1; });
  const fetched = await pf.fetchLines({ plan, runRows: async () => ({ rows: [{ order: '1', model: 'M', colour: 'C', qty: '1', fob: '2' }] }) });
  assert.equal(fetched.rows.length, 3);
  assert.equal(fetched.truncated, true);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(pf.fetchLines({ plan, signal: controller.signal, runRows: async () => ({ rows: [] }) }), error => error.code === 'REFRESH_CANCELLED');
});

/* ---------------------------------------------- Siparişler görünüm katmanı */
const APP = fs.readFileSync(path.join(__dirname, '../public/app-main.js'), 'utf8');

test('görünüm: sütun anahtarları sunucu satır alanlarıyla aynı; yerleşik yalnız üç temel sütun, diğerleri eklenince', () => {
  assert.deepEqual(view.METRICS.map(item => item.metric).sort(), [...pf.LINE_METRICS].sort());
  for (const item of view.METRICS) assert.equal(item.k, view.PREFIX + item.metric);
  // Ürün sahibi (2026-12-09): yerleşik yalnız bu üçü; diğerleri Sütun Ekle → Veri Tabanından ile eklenir.
  assert.deepEqual(view.columns().map(c => c.k), ['PF landedActual', 'PF landedToFob', 'PF forecastGap']);
  assert.deepEqual(view.extras().map(item => item.k), view.METRICS.filter(item => !['landedActual', 'landedToFob', 'forecastGap'].includes(item.metric)).map(item => item.k));
  assert.equal(view.extras().length, 13);
  const withExtra = view.columns(['PF integralToFob', 'PF postFob', 'PF landedActual', 'yok']);
  assert.deepEqual(withExtra.map(c => c.k), ['PF landedActual', 'PF postFob', 'PF landedToFob', 'PF forecastGap', 'PF integralToFob'], 'metrik sırası korunur, bilinmeyen anahtar yok sayılır');
  assert.deepEqual(withExtra.filter(c => c.postfobExtra).map(c => c.k), ['PF postFob', 'PF integralToFob']);
  const columns = withExtra;
  for (const c of columns) assert.equal(c.defaultHidden, undefined, c.k);
  for (const c of columns) {
    assert.equal(c.type, 'num'); assert.equal(c.group, view.GROUP); assert.equal(c.postfob, true);
    assert.ok(c.labelTr && c.labelEn && c.labelTr !== '' && c.labelEn !== '', c.k);
  }
  // Ağırlık alanları sunucunun yazdığı alanlardır (birim metriklerde küp adedi).
  assert.deepEqual(Object.keys(view.ROW_WEIGHT_FIELDS).sort(), [...pf.WEIGHT_KEYS].sort());
  const weightFields = new Set([...Object.values(view.ROW_WEIGHT_FIELDS), view.PREFIX + 'qty']);
  for (const item of view.METRICS.filter(m => m.weight)) assert.ok(weightFields.has(item.weight), item.k);
});

test('görünüm: erişim yalnız OAB.VIEW yetkisiyle (sunucu postfobOrdersAllowed ile aynı kapı)', () => {
  assert.equal(view.allowed({ capabilities: ['OAB.VIEW'] }), true);
  assert.equal(view.allowed({ capabilities: ['ORDERS.VIEW'] }), false);
  assert.equal(view.allowed({}), false);
  assert.equal(view.allowed(null), false);
});

test('görünüm: biçim USD (₺ yok), oran ×, sapma işaretli yüzde; hücre ipucu tembel bağlanır', () => {
  const def = key => view.def(key);
  assert.equal(view.format(def('PF landedActual'), 3.9468, 'tr'), '$3,95');
  assert.equal(view.format(def('PF postFob'), -0.125, 'en'), '−$0.13');
  assert.equal(view.format(def('PF landedToFob'), 1.0553, 'tr'), '1,055×');
  assert.equal(view.format(def('PF forecastGap'), -2.5481, 'tr'), '−2,5%');
  assert.equal(view.format(def('PF forecastGap'), 3.04, 'en'), '+3.0%');
  assert.equal(view.format(def('PF forecastGap'), null, 'en'), '');
  const html = view.cellHtml({ k: 'PF forecastGap' }, { Country: 'TURKEY', 'PF forecastGap': 3.04 }, 'tr');
  assert.match(html, /data-bl-price-field="PF forecastGap"/);
  assert.doesNotMatch(html, /pfAnomaly|pfOver|pfUnder/, 'sınır yoksa büyük sapma da nötr');
  assert.doesNotMatch(html, /title=|₺/);
  assert.match(view.cellHtml({ k: 'PF landedActual' }, { _pfState: 'missing' }, 'tr'), /pfEmpty/);
});

test('anomali: Tukey sınırı (Q1/Q3 ± 1,5×IQR, doğrusal çeyrek), küçük örnekte üretilmez; Genel Bakış aynı fonksiyonu kullanır', () => {
  assert.equal(view.tukeyBounds([1, 2, 3, 4, 5, 6, 7]), null, '8 değerden az');
  const b = view.tukeyBounds([1, 2, 3, 4, 5, 6, 7, 8, null, NaN]);
  assert.deepEqual({ q1: b.q1, q3: b.q3, median: b.median, lower: b.lower, upper: b.upper, sample: b.sample }, { q1: 2.75, q3: 6.25, median: 4.5, lower: -2.5, upper: 11.5, sample: 8 });
  assert.equal(analysis.MIN_OUTLIER_SAMPLE, view.MIN_TUKEY_SAMPLE);
  const rows = [1, 2, 3, 4, 5, 6, 7, 8].map(r => ({ qty: 1, fob: 1, landedActual: r }));
  assert.deepEqual(analysis.outlierBounds(rows), view.tukeyBounds(rows.map(analysis.rowRatio)));
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../public/postfob-analysis.js'), 'utf8'), /function quantile/, 'kural tek yerde');
});

test('anomali: sınır paketteki tüm satırlardan; yalnız sınır dışı yüzde kırmızı, ipucu aralığı söyler; detach sınırı siler', () => {
  // 9 sipariş: sapmalar −2…+2 % civarı, biri +40 % (aykırı), biri −35 % (aykırı).
  const gaps = [-2, -1, 0, 1, 2, 1.5, -1.5, 40, -35];
  const lines = gaps.map((gap, i) => ({ order: String(2000000 + i), model: 'M' + i, colour: 'AAA', qty: 100, fob: 1, landedForecast: 2, landedActual: 2 * (1 + gap / 100) }));
  const packed = pf.pack(pf.summarizeLines(lines), {});
  const rows = gaps.map((_, i) => ({ 'Order Code': String(2000000 + i), 'C.Code': 'AAA' }));
  rows.push({ 'Order Code': '2999999', 'C.Code': 'AAA' });
  view.attach(rows, packed);
  const item = view.def('PF forecastGap');
  const flagged = rows.filter(row => view.isAnomaly(item, row)).map(row => row['Order Code']);
  assert.deepEqual(flagged, ['2000007', '2000008']);
  assert.match(view.cellHtml(item, rows[7], 'tr'), /pfCell pfAnomaly/);
  assert.doesNotMatch(view.cellHtml(item, rows[0], 'tr'), /pfAnomaly/);
  assert.equal(rows[9]._pfBand_forecastGap, undefined, 'küpte olmayan satıra sınır yazılmaz');
  assert.equal(rows[0]._pfBand_forecastGap, rows[1]._pfBand_forecastGap, 'tek paylaşılan metin');
  assert.equal(view.isAnomaly(view.def('PF landedToFob'), rows[7]), false, 'yalnız yüzde sütunları');
  const tip = view.hoverLines('PF forecastGap', rows[7], 'tr').join('\n');
  assert.match(tip, /Anomali: normal aralık .+ dışında \(Tukey: Q1 .+, Q3 .+ ± 1,5×IQR; 9 sipariş\+renk satırı\)/);
  assert.match(view.hoverLines('PF forecastGap', rows[0], 'en').join('\n'), /Normal range: .+ \(Tukey: .+ ± 1\.5×IQR; 9 order\+colour lines\)/);
  view.detach(rows);
  assert.equal(JSON.stringify(rows[7]), JSON.stringify({ 'Order Code': '2000007', 'C.Code': 'AAA' }));
});

test('ekle/kaldır: metrik kişisel listeye girer, sütunlar yeniden kurulur, görünür olur; kaldırınca düzen ve sıralama temizlenir', () => {
  const vm = require('node:vm');
  const fnOf = name => { const start = APP.indexOf(`function ${name}(`); assert.ok(start >= 0, name); return APP.slice(start, APP.indexOf('\n}', start) + 2); };
  const store = {}, calls = [];
  const context = {
    BLStorage: { getItem: key => store[key] ?? null, setItem: (key, value) => { store[key] = value; } },
    BLPostFobOrders: view, globalThis: null,
    state: { ordersSort: { key: 'PF postFob', dir: -1 } },
    colmgr: { orders: { hidden: new Set(['PF postFob']) } },
    syncOrdersColumnsFromCp: () => calls.push('sync'),
    forgetPersistedColumnKeys: (table, keys) => calls.push('forget:' + keys.join(',')),
    placeColumnInGroup: (table, key, group) => calls.push(`place:${key}:${group === view.GROUP}`),
  };
  context.globalThis = context;
  vm.runInNewContext(`const ORDERS_POSTFOB_EXTRA_KEY='lcw.ordersPostfobColumns.v1';${fnOf('ordersPostfobExtraKeys')}${fnOf('setOrdersPostfobExtra')}this.keys=ordersPostfobExtraKeys;this.set=setOrdersPostfobExtra;`, context);
  store['lcw.ordersPostfobColumns.v1'] = JSON.stringify(['PF landedActual', 'bozuk', 'PF fob']);
  assert.deepEqual([...context.keys()], ['PF fob'], 'temel sütun ve bilinmeyen anahtar listeye girmez');
  assert.equal(context.set('PF postFob', true), true);
  assert.deepEqual(JSON.parse(store['lcw.ordersPostfobColumns.v1']), ['PF fob', 'PF postFob']);
  assert.equal(context.colmgr.orders.hidden.has('PF postFob'), false, 'eklenen sütun görünür');
  assert.deepEqual(calls.splice(0), ['sync', 'place:PF postFob:true']);
  assert.equal(context.set('PF postFob', false), true);
  assert.deepEqual(JSON.parse(store['lcw.ordersPostfobColumns.v1']), ['PF fob']);
  assert.deepEqual(calls.splice(0), ['forget:PF postFob', 'sync']);
  assert.equal(context.state.ordersSort.key, null, 'kaldırılan sütundaki sıralama temizlenir');
});

test('Sütun Ekle → Veri Tabanından: Siparişler\'de FOB sonrası kaynağı; Alanlar\'da yalnız kaldırılır; Genişletilmiş\'e girmez', () => {
  const fnOf = name => { const start = APP.indexOf(`function ${name}(`); assert.ok(start >= 0, name); return APP.slice(start, APP.indexOf('\n}', start) + 2); };
  assert.match(fnOf('ordersColumnsFromCp'), /postfob\.columns\(ordersPostfobExtraKeys\(\)\)/);
  const modal = fnOf('openCpModelColumnModal');
  assert.match(modal, /^function openCpModelColumnModal\(editId,rerenderFn,options\)\{\n  const tableKey=options&&options\.tableKey\|\|'cp';/);
  assert.match(modal, /tableKey==='orders'&&!editId&&window\.BLPostFobOrders\?\.allowed\(\)/, 'yalnız Siparişler ve yetkili kullanıcı');
  assert.match(modal, /BLPostFobOrders\.extras\(\)\.filter\(item=>!ordersPostfobExtraKeys\(\)\.includes\(item\.k\)\)/, 'eklenmiş metrik tekrar listelenmez');
  assert.match(modal, /'Post-FOB · Actual \(calculated from the cube\)':'FOB Sonrası · Gerçekleşen \(küpten hesaplanan\)'/);
  assert.match(modal, /if\(selectedConnectionId===POSTFOB_SOURCE\)\{\n      if\(!selectedField\|\|!selectedField\.postfobKey\)/);
  assert.match(modal, /close\(\);addOrdersPostfobColumn\(selectedField\.postfobKey,rerenderFn\);return;/);
  assert.match(APP, /if\(action==='column'\)openCpModelColumnModal\(null,done,\{tableKey\}\);/);
  assert.match(fnOf('tableFieldsColumn'), /col\.postfobExtra\?'postfob':'system'/);
  assert.match(fnOf('tableFieldsColumn'), /canRename:kind==='system'\?labelEditable:kind!=='postfob',canDelete:\['formula','model','note','personalNote','postfob'\]/);
  assert.match(fnOf('tableFieldsDeleteColumn'), /else if\(meta\.kind==='postfob'\)removeOrdersPostfobColumn\(meta\.col\.k,done\);/);
  assert.match(fnOf('tableViewDefaultExtendedKeys'), /&&!meta\.postfob&&/);
  assert.doesNotMatch(APP, /defaultAllHidden|allShown/, 'geçici gizleme mekanizması kaldırıldı');
  assert.match(fs.readFileSync(path.join(__dirname, '../public/ui-components.css'), 'utf8'), /#ordersTable td\.pfCell\.pfAnomaly\s*\{color:var\(--ui-danger\)/);
});

test('görünüm: öngörü sapması ipucu hangi ölçüyü, formülü, ağırlığı ve eşleşmeyi kullandığını gösterir', () => {
  const packed = pf.pack(pf.summarizeLines(cube), { fetchedAt: '2026-12-08T11:05:00.000Z' });
  const rows = [{ 'Order Code': '1337453', 'C.Code': 'R2H' }, { 'Order Code': '1289816', 'C.Code': 'HJY' }, { 'Order Code': '1341707', 'C.Code': 'R2F' }, { 'Order Code': '1999999', 'C.Code': 'R2H' }];
  view.attach(rows, packed);
  view.setRefreshMeta({ fetchedAt: '2026-12-08T11:05:00.000Z' });
  const lines = view.hoverLines('PF forecastGap', rows[0], 'tr');
  const text = lines.join('\n');
  assert.match(lines[0], /^Öngörü Sapması · −2,5%$/);
  assert.match(text, /\(Landed gerçekleşen − Landed öngörü\) ÷ Landed öngörü/);
  assert.match(text, /\[TR Antrepo Landed Gerceklesen USD\]/);
  assert.match(text, /\[TR Antrepo Landed Ongoru USD\]/);
  assert.match(text, /= \(\$3,95 − \$4,05\) ÷ \$4,05 = −2,5%/);
  assert.match(text, /\[NetSipariş Miktarı\] 6\.061 adet/);
  assert.match(text, /sipariş 1337453 \+ renk R2H · 1 model satırı \(W6DU21Z4\)/);
  assert.match(text, /FiyatMaliyetKontrolRapor/);
  assert.match(text, /Σ adet×\(gerçekleşen − öngörü\) ÷ Σ adet×öngörü/);
  // İki model satırı: adet ağırlıklı birleşim görünür.
  assert.match(view.hoverLines('PF forecastGap', rows[1], 'en').join('\n'), /2 model lines \(W6D790Z4, W6D790Z5\)/);
  // Boş hücrenin nedeni: bekliyor / küpte yok.
  assert.match(view.hoverLines('PF forecastGap', rows[2], 'tr').join('\n'), /henüz oluşmadı/);
  assert.match(view.hoverLines('PF forecastGap', rows[3], 'en').join('\n'), /no line for this order \+ colour/);
});

test('görünüm: alt satır tanımı sütunun kendi ağırlığını kullanır; ağırlıklı ortalama Genel Bakış oranına eşit', () => {
  const entries = new Map(view.footerEntries('tr'));
  assert.equal(entries.has('PF qty'), false, 'küp adedi ortalanmaz, toplanır');
  const gap = entries.get('PF forecastGap');
  assert.equal(gap.qtyKey, '_pfWForecast'); assert.equal(gap.signed, true);
  assert.equal(entries.get('PF landedToFob').qtyKey, '_pfWFob');
  assert.equal(entries.get('PF postFob').qtyKey, '_pfWPostFob');
  const rows = [{ 'Order Code': '1337453', 'C.Code': 'R2H' }, { 'Order Code': '1289816', 'C.Code': 'HJY' }, { 'Order Code': '1341707', 'C.Code': 'R2F' }];
  view.attach(rows, pf.pack(pf.summarizeLines(cube), {}));
  const weighted = (key, spec) => { let num = 0, den = 0; for (const row of rows) { const v = row[key], q = spec.getQty(row); if (typeof v === 'number' && q > 0) { num += v * q; den += q; } } return num / den; };
  const total = analysis.summarize(cube);
  // Ekran hassasiyetinin (0,1 puan / 0,001× / $0,01) en az 100 kat altında.
  assert.ok(Math.abs(weighted('PF forecastGap', gap) - total.forecastGap * 100) <= 0.5e-3);
  assert.ok(Math.abs(weighted('PF landedToFob', entries.get('PF landedToFob')) - total.landedToFob) <= 1e-5);
  assert.ok(Math.abs(weighted('PF postFob', entries.get('PF postFob')) - total.postFob) <= 1e-4);
  assert.ok(Math.abs(weighted('PF landedActual', entries.get('PF landedActual')) - total.landedActual) <= 1e-4);
  assert.equal(gap.format(-2.04), '−2,0%');
});

test('Siparişler kaynak sözleşmesi: sütunlar yalnız Siparişler\'e ve yetkili kullanıcıya; hücre/ipucu/alt satır bağlı', () => {
  const fnOf = name => { const start = APP.indexOf(`function ${name}(`); assert.ok(start >= 0, name); return APP.slice(start, APP.indexOf('\n}', start) + 2); };
  assert.match(fnOf('ordersColumnsFromCp'), /if\(postfob&&postfob\.allowed\(\)\)\{/);
  assert.match(fnOf('ordersCellHtml'), /if\(column\.postfob\)return BLPostFobOrders\.cellHtml\(column,row,appLang\);/);
  assert.match(fnOf('bindOrdersPostFobHover'), /postfob\.hoverLines\(field,row,appLang\)/);
  assert.match(fnOf('ordersRMFooterSpec'), /qtyKey:spec\.qtyKey\|\|'Order Quantity',\.\.\.\(spec\.signed\?\{signed:true\}:\{\}\)/);
  // Yenileme FOB sonrası küpünü beklemez: ayrı aşama yok; bitince durum izlenir ve Siparişler yeniden okunur.
  assert.doesNotMatch(APP.slice(APP.indexOf('const REFRESH_PHASE_LABELS'), APP.indexOf('function refreshPhaseLabel')), /postfob/);
  assert.match(fnOf('watchPostFobRefresh'), /fetch\('\/api\/orders-postfob\/status'/);
  assert.match(fnOf('watchPostFobRefresh'), /if\(status\.state==='done'\)ordersPostfobChanged\(\);/);
  assert.match(fnOf('ordersPostfobChanged'), /if\(!ordersPostfobNeeded\(\)\)return;\n  ordersRMInvalidate\('postfob'\);/);
  assert.match(fnOf('ordersPostfobSync'), /if\(reattach\)BLPostFobOrders\.detach\(rows\);/);
  // Tam satır yolu: paket yalnız gerekince istenir ve aynı attach ile eklenir; pencere satırı alanları taşır.
  assert.match(fnOf('renderOrdersNow'), /^function renderOrdersNow\(\)\{\n  if\(!state\.orders\)return;\n  cpPlmDetailsSync\(\);\n  ordersPostfobSync\(\);/);
  assert.match(fnOf('ordersPostfobSync'), /!ordersPostfobNeeded\(\)\)return;/);
  assert.match(fnOf('ordersPostfobSync'), /fetch\('\/api\/orders-postfob'/);
  assert.match(fnOf('ordersPostfobSync'), /BLPostFobOrders\.attach\(rows,pack\)/);
  assert.match(fnOf('ordersRMDecorate'), /BLPostFobOrders\?\.copyFields\(raw,known\)/);
  assert.match(fnOf('ordersRMEnsureRange'), /if\(idsOnly&&missing\.length\)await ordersPostfobReady\(\);/);
  // CP sütunları FOB sonrası grubunu içermez.
  assert.doesNotMatch(APP.slice(APP.indexOf('const CP_COLS'), APP.indexOf('const ORDERS_STATUS_COL')), /PF |FOB Sonrası/);
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.ok(html.indexOf('postfob-orders-view.js') > 0 && html.indexOf('postfob-orders-view.js') < html.indexOf('src="app-main.js'), 'görünüm modülü app-main.js öncesinde yüklenir');
});
