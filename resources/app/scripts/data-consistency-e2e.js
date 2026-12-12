'use strict';
/* Uçtan uca veri tutarlılığı denetimi (gerçek sunucu + demo veri).
 *
 *   node scripts/data-consistency-e2e.js [--rows 220]
 *
 * İzole bir Buyer Log sunucusu demo kaynaklarla açılır (scripts/lib/multiuser-app.js). Kaynak Excel'ler
 * uygulama ayrıştırıcısından BAĞIMSIZ okunur ve her modülün API çıktısı sipariş bazında karşılaştırılır:
 * CP, Siparişler, Sipariş Özeti (Genel Bakış), Genel Bakış satırları, Backlog detay, LFL (ASAS),
 * Fiyat Analizi, okuma modeli sorgusu, hazır sayfa önbelleği ve Koleksiyon kataloğu. Sonra CP'de bir
 * satır düzenlenir ve değişikliğin tüm modüllere yayıldığı denetlenir.
 * Kontrollerden biri başarısızsa çıkış kodu 1'dir. "Bilinen tanım farkları" bilgi amaçlıdır: modüller
 * bilinçli olarak farklı birimde (sipariş / üretim bakiyesi) veya ham kaynakla çalışır.
 */
const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('xlsx');
const rules = require('../public/business-rules');
const { startServer } = require('./lib/multiuser-app');

const argValue = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const COUNTRY_EN = { TURKIYE: 'Turkey', MISIR: 'Egypt', BANGLADES: 'Bangladesh', CIN: 'China', Georgia: 'Georgia', FAS: 'Morocco' }; // i18n-ignore
const norm = v => {
  if (v == null || v === '') return '';
  if (typeof v === 'number') return String(Math.round(v * 10000) / 10000);
  const s = String(v).trim();
  if (/^\d{4}-\d\d-\d\dT/.test(s)) return s.slice(0, 10);
  return /^-?\d+(\.\d+)?$/.test(s) ? String(Math.round(Number(s) * 10000) / 10000) : s;
};
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const sum = (rows, f) => rows.reduce((s, r) => s + (Number(f(r)) || 0), 0);
const results = [];
const check = (name, failures, detail = '') => { results.push({ name, ok: !failures.length }); console.log(`${failures.length ? 'FAIL' : 'PASS'}  ${name}${detail ? ` — ${detail}` : ''}`); failures.slice(0, 5).forEach(f => console.log(`      ${f}`)); };

function readSheet(file, headerRow) {
  const wb = XLSX.readFile(file), aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true });
  const header = aoa[headerRow];
  return aoa.slice(headerRow + 1).filter(r => r.length).map(r => Object.fromEntries(header.map((k, i) => [k, r[i]])));
}
// Kaynaktan bağımsız beklenti (iş kuralı tanımından): kavram → ASAS sütunu.
const SOURCE = { season: 'Sezon', manufacturer: 'Üretici', license: 'Lisans', category: 'Ürün Klasman', modelName: 'Model Adı', plm: 'Plm Kod', ccode: 'Renk Kod', colour: 'Renk', fob: 'FOB Fiyatı', orderQty: 'Net Alım Sipariş Miktarı', retail: 'Retail Depo Tarih Yıl Ay Gün', inStore: 'Model Bütçe Tarih Yıl Ay Gün', opd: 'Sipariş Yerleştirme MerchTarih', buyer: 'Buyer', buyerGroup: 'Buyer Grup (TR)', line: 'Line', mag: 'Merch Alt Grup Kod', mmyg: 'Merch Marka Yaş Grup Kod', specialCode: 'Özel Kod 1' }; // i18n-ignore
const CP_FIELDS = { season: 'Season', manufacturer: 'Manufacturer', license: 'License', category: 'Category', modelName: 'Model Name', plm: 'PLM ID', ccode: 'C.Code', colour: 'Colour', fob: 'FOB ($)', orderQty: 'Order Quantity', retail: 'Retail Date', inStore: 'In-Store (Model Budget)', opd: 'OPD', buyer: 'Buyer', buyerGroup: 'Buyer Grup (TR)', line: 'Line', mag: 'Merch Alt Grup Kod', mmyg: 'Merch Marka Yaş Grup Kod', specialCode: 'Special Code', country: 'Country', exFactory: 'Ex-factory', delType: 'Del. Type' };
const MODULE_FIELDS = {
  price: { season: 'season', manufacturer: 'manufacturer', license: 'license', category: 'category', modelName: 'model', plm: 'plm', ccode: 'ccode', colour: 'colour', fob: 'fob', orderQty: 'qty', retail: 'retail', inStore: 'mb', opd: 'opd', buyer: 'buyer', buyerGroup: 'buyerGrup', line: 'line', mag: 'merch', mmyg: 'ageGroup', specialCode: 'ozel', exFactory: 'ex' },
  lfl: { season: 'season', manufacturer: 'manufacturer', license: 'license', category: 'classification', modelName: 'modelName', plm: 'plmId', ccode: 'colourCode', fob: 'fob', orderQty: 'quantity', retail: 'retailDate', inStore: 'inStore', opd: 'opd', buyer: 'buyer', buyerGroup: 'buyingGroup', line: 'line', mag: 'mag', mmyg: 'mmyg' },
  backlog: { season: 'Sezon', manufacturer: 'Üretici', license: 'Lisans', category: 'Ürün Klasman', modelName: 'Model Adı', ccode: 'Renk Kod', colour: 'Renk', fob: 'FOB Fiyatı', orderQty: 'Net Alım Sipariş Miktarı', retail: 'Retail Depo Tarih Yıl Ay Gün', inStore: 'Model Bütçe Tarih Yıl Ay Gün', opd: 'Sipariş Yerleştirme MerchTarih', buyer: 'Buyer', buyerGroup: 'Buyer Grup (TR)', line: 'Line', specialCode: 'Özel Kod 1', country: 'Siparişin Üretildiği Ülke', exFactory: 'REVİZE YÜKLEME TARİHİ\n(EX-FACTORY)', delType: 'YÜKLEME TİPİ' }, // i18n-ignore
};
const pick = (row, map) => Object.fromEntries(Object.entries(map).filter(([, key]) => key in row).map(([concept, key]) => [concept, row[key]]));
const indexBy = (rows, codeKey, map) => { const m = new Map(); for (const r of rows || []) { const c = String(r[codeKey]); if (!m.has(c)) m.set(c, []); m.get(c).push({ raw: r, v: pick(r, map) }); } return m; };

async function main() {
  const server = await startServer({ demoRows: Number(argValue('--rows', 220)) || 220 });
  const cookie = server.moderatorCookie;
  const get = async url => { const r = await server.api(url, { cookie }); if (r.status !== 200) throw new Error(`${url}: ${r.status}`); return r.data; };
  const post = async (url, body) => (await server.api(url, { method: 'POST', cookie, body }));
  try {
    const fetchAll = async () => ({
      data: await get('/api/data'), cp: await get('/api/data/cp'), orders: await get('/api/data/orders'), overview: await get('/api/data/overview'),
      catalog: await get('/api/data/collection-catalog'), ppCp: await get('/api/page-projection/cp'), ppOrders: await get('/api/page-projection/orders'),
      backlog: await get('/api/backlog'), backlogDetail: (await post('/api/backlog-detail', { path: '' })).data, lfl: await get('/api/lfl'),
      price: await get('/api/data/price-analysis'), rmOrders: (await post('/api/read-model/orders/query', { version: 1, limit: 1000 })).data.result,
    });
    const s = await fetchAll();
    const source = path.join(server.root, 'source');
    const asas = readSheet(path.join(source, 'ASAS - Demo.xlsx'), 2);
    const A = new Map(asas.map(r => [String(r['Sipariş Kod']), r]));
    const codes = [...A.keys()];
    const mods = {
      cp: indexBy(s.cp.rows, 'Order Code', CP_FIELDS), 'page-cache cp': indexBy(s.ppCp.rows, 'Order Code', CP_FIELDS),
      orders: indexBy(s.orders.orders, 'Order Code', CP_FIELDS), 'page-cache orders': indexBy(s.ppOrders.rows, 'Order Code', CP_FIELDS),
      'read-model orders': indexBy(s.rmOrders.rows, 'Order Code', CP_FIELDS), summary: indexBy(s.data.orderSummary, 'Order Code', CP_FIELDS),
      price: indexBy(s.price.rows, 'ocode', MODULE_FIELDS.price), lfl: indexBy(s.lfl.rows.filter(r => r.sheet === 'ASAS'), 'orderCode', MODULE_FIELDS.lfl),
      backlog: indexBy(s.backlogDetail.rows, 'Sipariş Kod', MODULE_FIELDS.backlog), // i18n-ignore
    };
    console.log(`Kaynak: ${codes.length} ASAS siparişi · sunucu kökü ${server.root}\n`);

    // 1) Kapsam
    const coverage = [];
    for (const [name, m] of Object.entries(mods)) {
      if (name.endsWith('cp')) continue;
      const missing = codes.filter(c => !m.has(c)), extra = [...m.keys()].filter(c => !A.has(c));
      if (missing.length || extra.length) coverage.push(`${name}: eksik ${missing.length}, fazla ${extra.length}`);
    }
    const activeCodes = s.orders.orders.filter(r => Number(r['Remaining Units']) > 0).map(r => String(r['Order Code'])).sort();
    if (JSON.stringify([...mods.cp.keys()].sort()) !== JSON.stringify(activeCodes)) coverage.push('CP kapsamı ≠ kalan adedi olan siparişler');
    if (s.overview.rows.length !== codes.length) coverage.push(`Genel Bakış satırı ${s.overview.rows.length} ≠ ${codes.length}`);
    check('Kapsam: her ASAS siparişi her modülde; CP = açık siparişler', coverage);

    // 2) Kimlik alanları kaynakla birebir
    const identity = [];
    for (const code of codes) {
      const src = A.get(code);
      const expected = { ...Object.fromEntries(Object.entries(SOURCE).map(([c, k]) => [c, src[k]])), country: COUNTRY_EN[src['Siparişin Üretildiği Ülke']],
        exFactory: src['Buying Son Onay Tarihi'] || src['Orijinal Exfactory Merch Tarih'] }; // i18n-ignore
      for (const [name, m] of Object.entries(mods)) {
        const row = (m.get(code) || [])[0]; if (!row) continue;
        for (const [concept, value] of Object.entries(row.v)) {
          if (concept === 'delType' || !(concept in expected)) continue;
          if (name === 'lfl' && concept === 'exFactory') continue;
          if ((name === 'price' || name === 'lfl') && concept === 'country') continue;
          if (norm(value) !== norm(expected[concept])) identity.push(`${name} ${code} ${concept}: ${norm(value)} ≠ kaynak ${norm(expected[concept])}`);
        }
      }
    }
    check('Kimlik/adet/FOB/tarih alanları kaynakla aynı (Ex-factory = yükleme onayı ‖ ASAS)', identity);

    // 3) Adet değişmezleri ve toplamlar
    const qty = [];
    const asasQty = sum(asas, r => r['Net Alım Sipariş Miktarı']), asasKalan = sum(asas, r => r['Kalan Alım Sipariş Miktarı']); // i18n-ignore
    s.orders.orders.forEach(r => { if (r['Order Quantity'] !== r['Shipment Quantity'] + r['Remaining Units']) qty.push(`Siparişler ${r['Order Code']}: adet ≠ yüklenen + kalan`); });
    for (const [code, rows] of mods.backlog) { const total = sum(rows, r => r.raw['Adet']); if (total !== Number(A.get(code)['Net Alım Sipariş Miktarı'])) qty.push(`Backlog ${code}: Adet toplamı ${total}`); } // i18n-ignore
    const totals = { 'Backlog totalQty': s.backlog.totalQty, 'Backlog detay Adet': sum(s.backlogDetail.rows, r => r['Adet']), 'Siparişler': sum(s.orders.orders, r => r['Order Quantity']), 'Özet': sum(s.data.orderSummary, r => r['Order Quantity']), 'Genel Bakış': sum(s.overview.rows, r => r['Order Quantity']), 'Fiyat Analizi': sum(s.price.rows, r => r.qty), 'LFL (ASAS)': sum(s.lfl.rows.filter(r => r.sheet === 'ASAS'), r => r.quantity) };
    for (const [k, v] of Object.entries(totals)) if (v !== asasQty) qty.push(`${k} toplam adet ${v} ≠ ASAS ${asasQty}`);
    for (const [k, v] of Object.entries({ 'Özet Remaining': sum(s.data.orderSummary, r => r.Remaining), 'Backlog Kalan': sum(s.backlogDetail.rows, r => r['Kalan Alım Sipariş Miktarı']) })) if (v !== asasKalan) qty.push(`${k} ${v} ≠ ASAS kalan ${asasKalan}`); // i18n-ignore
    check('Adet değişmezleri ve modül toplamları', qty, `ASAS toplam ${asasQty}, kalan ${asasKalan}`);

    // 4) Aynı verinin farklı okuma yolları
    const paths = [];
    const strip = rows => JSON.stringify(rows.map(r => { const x = { ...r }; delete x._canEdit; delete x._canEditShared; return x; }));
    if (strip(s.cp.rows) !== strip(s.ppCp.rows)) paths.push('CP: /api/data/cp ≠ sayfa önbelleği');
    if (strip(s.orders.orders) !== strip(s.ppOrders.rows)) paths.push('Siparişler: /api/data/orders ≠ sayfa önbelleği');
    for (const r of s.rmOrders.rows) { const o = (mods.orders.get(String(r['Order Code'])) || [])[0]; if (!o || JSON.stringify(o.v) !== JSON.stringify(pick(r, CP_FIELDS))) paths.push(`okuma modeli ${r['Order Code']} ≠ Siparişler`); }
    const again = await get('/api/data/cp'); if (JSON.stringify(again.rows) !== JSON.stringify(s.cp.rows)) paths.push('CP tekrar okuması farklı');
    const distinct = (rows, k) => JSON.stringify([...new Set(rows.map(r => r[k]).filter(v => v !== '' && v != null).map(String))].sort());
    for (const [key, field] of Object.entries({ category: 'Category', buyingGroup: 'Buyer Grup (TR)', manufacturer: 'Manufacturer', season: 'Season', license: 'License', licensor: 'Licensor', country: 'Country', line: 'Line' }))
      if (s.catalog.catalogs[key] && JSON.stringify([...s.catalog.catalogs[key]].map(String).sort()) !== distinct(s.cp.rows, field)) paths.push(`Koleksiyon kataloğu ${key} ≠ CP değerleri`);
    check('Okuma yolları eşit (canlı hesap = sayfa önbelleği = okuma modeli; katalog = CP)', paths);

    // 5) Kanonik değer yazımı (aynı değer tek yazımla)
    const spelling = [];
    const delTypes = [...s.cp.rows, ...s.orders.orders, ...s.data.orderSummary].map(r => r['Del. Type']).concat(s.backlogDetail.rows.map(r => r['YÜKLEME TİPİ'])); // i18n-ignore
    for (const v of new Set(delTypes.filter(Boolean))) { const canonical = rules.normalizeTransitDelType(v); if (canonical && canonical !== v) spelling.push(`Del. Type "${v}" (kanonik "${canonical}")`); }
    const lflLicensorIsLicense = s.lfl.rows.filter(r => r.sheet === 'ASAS' && r.licensor && r.licensor === r.license && !A.get(r.orderCode)?.['Lisansör']).length; // i18n-ignore
    if (lflLicensorIsLicense) spelling.push(`LFL: ${lflLicensorIsLicense} satırda Lisansör = Lisans sütunu`);
    check('Kanonik yazım (Del. Type, LFL Lisansör)', spelling);

    // 6) Düzenleme yayılımı
    const propagation = [];
    const target = s.cp.rows.find(r => !(r._logisticSegments || []).some(x => x.kind === 'partial'));
    const approved = s.cp.rows.find(r => r['Buying Son Onay Tarihi']);
    const code = String(target['Order Code']);
    const want = { retail: addDays(norm(target['Retail Date']), 5), inStore: addDays(norm(target['In-Store (Model Budget)']), 3), delType: target['Del. Type'] === 'Uçak' ? 'Gemi' : 'Uçak' };
    const identity2 = { model: target['Model Name'], ccode: target['C.Code'] };
    const saved = await post('/api/overrides/rows', { items: [{ orderCode: Number(code), patch: { ...identity2, dates: { retailDate: want.retail, inStoreDate: want.inStore }, delType: want.delType, notes: { Notes: 'E2E' } }, base: { ...identity2, dates: { retailDate: null, inStoreDate: null }, delType: null, notes: { Notes: '' } } }] });
    if (saved.status !== 200 || !saved.data.applied?.length) propagation.push(`kayıt ${saved.status}`);
    if (approved) {
      const blocked = await post('/api/overrides/rows', { items: [{ orderCode: Number(approved['Order Code']), patch: { model: approved['Model Name'], ccode: approved['C.Code'], dates: { exFactory: '2030-01-01' } }, base: { model: approved['Model Name'], ccode: approved['C.Code'], dates: { exFactory: null } } }] });
      if (blocked.status !== 409) propagation.push(`yükleme onaylı Ex-factory düzenlemesi reddedilmedi (${blocked.status})`);
    }
    const after = await fetchAll();
    const rowsAfter = {
      cp: indexBy(after.cp.rows, 'Order Code', CP_FIELDS), 'page-cache cp': indexBy(after.ppCp.rows, 'Order Code', CP_FIELDS), orders: indexBy(after.orders.orders, 'Order Code', CP_FIELDS),
      'page-cache orders': indexBy(after.ppOrders.rows, 'Order Code', CP_FIELDS), 'read-model orders': indexBy(after.rmOrders.rows, 'Order Code', CP_FIELDS),
      summary: indexBy(after.data.orderSummary, 'Order Code', CP_FIELDS), backlog: indexBy(after.backlogDetail.rows, 'Sipariş Kod', MODULE_FIELDS.backlog), price: indexBy(after.price.rows, 'ocode', MODULE_FIELDS.price), // i18n-ignore
    };
    for (const [name, m] of Object.entries(rowsAfter)) {
      const row = (m.get(code) || [])[0]; if (!row) { propagation.push(`${name}: satır yok`); continue; }
      for (const concept of ['retail', 'inStore', 'delType']) if (concept in row.v && norm(row.v[concept]) !== want[concept]) propagation.push(`${name} ${concept}: ${norm(row.v[concept])} ≠ ${want[concept]}`);
    }
    check(`CP düzenlemesi tüm modüllere yayılır (sipariş ${code})`, propagation);

    // 7) Sipariş Özeti (Genel Bakış) STATUS / Ant. Arrival / Del. Type = CP (ürün kararı 2026-12-12), düzenlemeden önce ve sonra
    const summaryVsCp = [];
    let compared = 0;
    const LOGISTIC = ['STATUS', 'Ant. Arrival', 'Del. Type'];
    for (const [label, snap] of [['önce', s], ['sonra', after]]) {
      const cpByCode = new Map(snap.cp.rows.map(r => [String(r['Order Code']), r]));
      const lists = [['/api/data', snap.data.orderSummary], ['sayfa önbelleği', snap.ppOrders.orderSummary]].filter(([, rows]) => Array.isArray(rows));
      for (const [source, rows] of lists) for (const r of rows) {
        const c = cpByCode.get(String(r['Order Code'])); if (!c) continue;
        compared++;
        for (const k of LOGISTIC) if (norm(r[k]) !== norm(c[k])) summaryVsCp.push(`${label} ${source} ${r['Order Code']} ${k}: ${norm(r[k])} ≠ CP ${norm(c[k])}`);
      }
    }
    check('Sipariş Özeti lojistik alanları = CP (düzenleme öncesi ve sonrası)', summaryVsCp, `${compared} satır karşılaştırıldı`);

    // Bilgi: bilinçli tanım farkları
    console.log('\nBilinen tanım farkları (bilgi):');
    console.log(`  Genel Bakış "Depoya Girmemiş Adet" = ASAS kalan alım ${asasKalan}; CP/Siparişler "Remaining Units" = yüklenmemiş ${sum(s.orders.orders, r => r['Remaining Units'])}`);
    console.log('  LFL Ex-F. ASAS orijinal Ex-factory, ülke ham kaynak değeri; CP düzenlemeleri LFL\'e yansımaz (kaynak kıyası).');
  } finally { await server.close(); }
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${failed ? 'FAIL' : 'PASS'} — ${results.length - failed}/${results.length} kontrol geçti.`);
  process.exitCode = failed ? 1 : 0;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
