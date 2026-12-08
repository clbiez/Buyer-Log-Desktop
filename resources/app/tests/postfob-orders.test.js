'use strict';

/* FOB sonrası gerçekleşen → Siparişler: sorgu, indirgeme, paket, satır
   birleştirme, snapshot gidiş-dönüşü, projeksiyon anahtarı ve yetki. */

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
const tasks = require('../server/lib/compute-tasks');
const derivedKeys = require('../server/lib/derived-input-keys');
const snapshot = require('../server/lib/model-snapshot');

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
  const result = pf.attachToOrders(rows, packed);
  assert.deepEqual(result, { matched: 2, total: 4 });
  const view = require('../public/postfob-orders-view');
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
});

test('ağırlıklı alt ortalama: payda ağırlığıyla oran = Genel Bakış toplam oranı', () => {
  const packed = pf.pack(pf.summarizeLines(cube), {});
  const rows = [{ 'Order Code': '1337453', 'C.Code': 'R2H' }, { 'Order Code': '1289816', 'C.Code': 'HJY' }, { 'Order Code': '1341707', 'C.Code': 'R2F' }];
  pf.attachToOrders(rows, packed);
  let num = 0, den = 0;
  for (const row of rows) { const g = row['PF forecastGap'], w = row._pfWForecast; if (Number.isFinite(g) && w > 0) { num += g * w; den += w; } }
  const total = analysis.summarize(cube).forecastGap * 100;
  // Saklama sapmayı 0,001 puan adımında tutar; ekran 0,1 puan gösterir.
  assert.ok(Math.abs(num / den - total) <= 0.5e-3, `${num / den} vs ${total}`);
});

test('projeksiyon: yalnız postfobAllowed=true iken Siparişler satırına yazılır, CP satırına asla', () => {
  const asas = [{ ocode: '1337453', ccode: 'R2H' }];
  const packed = pf.pack(pf.summarizeLines(cube), {});
  const source = { asasOrders: asas, asasOrdersByTarget: null, antrepoMap: {}, postfobOrders: packed };
  const original = require('../server/lib/parse');
  const saved = { cp: original.buildCPRowsFromASAS, orders: original.buildOrdersRowsFromASAS, shared: original.buildSharedOrderProjectionRowsFromASAS };
  original.buildSharedOrderProjectionRowsFromASAS = () => ({ cp: [{ 'Order Code': '1337453', 'C.Code': 'R2H' }], orders: [{ 'Order Code': '1337453', 'C.Code': 'R2H' }] });
  original.buildCPRowsFromASAS = () => [{ 'Order Code': '1337453', 'C.Code': 'R2H' }];
  original.buildOrdersRowsFromASAS = () => [{ 'Order Code': '1337453', 'C.Code': 'R2H' }];
  try {
    const denied = tasks.buildProjections(source, { modules: ['orders', 'cp'], overrides: {} });
    assert.equal(denied.orders.rows[0]['PF landedActual'], undefined);
    const allowed = tasks.buildProjections(source, { modules: ['orders', 'cp'], overrides: {}, postfobAllowed: true });
    assert.equal(allowed.orders.rows[0]['PF landedActual'], 3.9468);
    assert.equal(allowed.cp.rows[0]['PF landedActual'], undefined);
  } finally {
    original.buildCPRowsFromASAS = saved.cp; original.buildOrdersRowsFromASAS = saved.orders; original.buildSharedOrderProjectionRowsFromASAS = saved.shared;
  }
});

test('Siparişler projeksiyon anahtarı yalnız FOB sonrası revizyonu değişince değişir; CP anahtarı değişmez', async () => {
  const base = { asasOrders: [{ ocode: '1' }], antrepoMap: {} };
  const a = derivedKeys.keys(base, 'ctx', {}, { version: '1', day: 'd' });
  const withPf = { ...base, postfobOrders: { revision: 'r1' } };
  const b = derivedKeys.keys(withPf, 'ctx', {}, { version: '1', day: 'd' });
  const c = derivedKeys.keys({ ...base, postfobOrders: { revision: 'r2' } }, 'ctx', {}, { version: '1', day: 'd' });
  assert.equal(a.cp, b.cp);
  assert.notEqual(a.orders, b.orders);
  assert.notEqual(b.orders, c.orders);
  const asyncKeys = await derivedKeys.keysAsync(withPf, 'ctx', {}, { version: '1', day: 'd' });
  assert.deepEqual(asyncKeys, b, 'eşzamanlı ve kooperatif anahtar aynı');
});

test('model snapshot v3 gidiş-dönüşü FOB sonrası paketini korur', async () => {
  const packed = pf.pack(pf.summarizeLines(cube), { fetchedAt: '2026-12-08T11:05:00.000Z' });
  const payload = { loadedAt: '2026-12-08T11:05:00.000Z', sources: {}, asasOrders: [{ ocode: '1337453' }], asasOrdersByTarget: null, antrepoMap: {}, lflRows: [], postfobOrders: packed };
  await snapshot.saveModelSnapshotAsync('postfob-roundtrip', payload);
  const decoded = await snapshot.loadModelSnapshotAsync('postfob-roundtrip');
  assert.ok(pf.isPacked(decoded.postfobOrders));
  assert.deepEqual(decoded.postfobOrders.keys, packed.keys);
  assert.deepEqual(decoded.postfobOrders.values, packed.values);
  assert.equal(decoded.postfobOrders.revision, packed.revision);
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
const view = require('../public/postfob-orders-view');
const APP = fs.readFileSync(path.join(__dirname, '../public/app-main.js'), 'utf8');

test('görünüm: sütun anahtarları sunucu satır alanlarıyla aynı; dört sütun görünür, diğerleri Alanlar\'dan', () => {
  assert.deepEqual(view.METRICS.map(item => item.metric).sort(), [...pf.LINE_METRICS].sort());
  for (const item of view.METRICS) assert.equal(item.k, pf.columnKey(item.metric));
  const columns = view.columns();
  assert.deepEqual(columns.filter(c => !c.defaultHidden).map(c => c.k), ['PF landedActual', 'PF postFob', 'PF landedToFob', 'PF forecastGap']);
  for (const c of columns) {
    assert.equal(c.type, 'num'); assert.equal(c.group, view.GROUP); assert.equal(c.postfob, true);
    assert.ok(c.labelTr && c.labelEn && c.labelTr !== '' && c.labelEn !== '', c.k);
  }
  // Ağırlık alanları sunucunun yazdığı alanlardır (birim metriklerde küp adedi).
  const weightFields = new Set([...Object.values(pf.ROW_WEIGHT_FIELDS), pf.columnKey('qty')]);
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
  assert.match(html, /pfOver/);
  assert.doesNotMatch(html, /title=|₺/);
  assert.match(view.cellHtml({ k: 'PF landedActual' }, { _pfState: 'missing' }, 'tr'), /pfEmpty/);
});

test('görünüm: öngörü sapması ipucu hangi ölçüyü, formülü, ağırlığı ve eşleşmeyi kullandığını gösterir', () => {
  const packed = pf.pack(pf.summarizeLines(cube), { fetchedAt: '2026-12-08T11:05:00.000Z' });
  const rows = [{ 'Order Code': '1337453', 'C.Code': 'R2H' }, { 'Order Code': '1289816', 'C.Code': 'HJY' }, { 'Order Code': '1341707', 'C.Code': 'R2F' }, { 'Order Code': '1999999', 'C.Code': 'R2H' }];
  pf.attachToOrders(rows, packed);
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
  pf.attachToOrders(rows, pf.pack(pf.summarizeLines(cube), {}));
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
  assert.match(APP, /postfob: \{ tr:'FOB sonrası gerçekleşen', en:'Post-FOB actuals' \}/);
  // CP sütunları FOB sonrası grubunu içermez.
  assert.doesNotMatch(APP.slice(APP.indexOf('const CP_COLS'), APP.indexOf('const ORDERS_STATUS_COL')), /PF |FOB Sonrası/);
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.ok(html.indexOf('postfob-orders-view.js') > 0 && html.indexOf('postfob-orders-view.js') < html.indexOf('src="app-main.js'), 'görünüm modülü app-main.js öncesinde yüklenir');
});
