'use strict';

/* Saha: LFL Kıyas Alanı "Supp FOB" seçilince bütün KPI'lar boş kalıyordu
   ("Değeri olan adet: güncel %0 · kıyas %0"). LFL Excel'inde Supp FOB sütunu
   yoktur; Supp FOB, CP/Backlog'da iş kuralıyla (siparişe uygulanmış değer >
   License Royalty kuralı > DTR'de FOB) hesaplanır. LFL artık aynı kuralı
   /api/lfl/supplier-fob ucundan, satır sırasına hizalı olarak alır. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const parse = require('../server/lib/parse');
const db = require('../server/db');
const engine = require('../public/lfl-calculation-engine');
const lflSource = fs.readFileSync(path.join(ROOT, 'public', 'lfl.js'), 'utf8');

const RULES = [
  { id: 'disney-tr', license: 'Marvel', licensor: 'Disney', opdStart: '2026-01-01', opdEnd: '2026-12-31', countryGroup: 'TR', royalty: 10, hologramCost: 0 },
  { id: 'disney-yd', license: 'Marvel', licensor: 'Disney', opdStart: '2026-01-01', opdEnd: '2026-12-31', countryGroup: 'NON-TR', royalty: 10, hologramCost: 0 },
];
function options(extra = {}) { return { ...db.defaultOverrides(), nonDtrManufacturers: ['Factory A'], pricingRules: RULES, ...extra }; }
function asasOrder(extra = {}) {
  return { ocode: 7301, model: 'MODEL A', ccode: 'C01', colour: 'BLACK', license: 'Marvel', licensor: '', manufacturer: 'Factory A', season: 'W7',
    countryRaw: 'CHINA', buyerGrup: 'LISANS', merch: 'CU4E', category: 'T-Shirt', qty: 10, kalan: 10, fob: 5, antrepo: 0, merkezSevkeHazirKalan: 0,
    opd: new Date(2026, 2, 1), ex: new Date(2026, 6, 1), retail: new Date(2026, 7, 1), mb: new Date(2026, 7, 15), plm: 101, ...extra };
}
function lflRow(extra = {}) {
  return { id: 'S:1', orderCode: '7301', modelName: 'MODEL A', colourCode: 'C01', license: 'Marvel', licensor: '', manufacturer: 'Factory A', season: 'W7',
    country: 'CHINA', classification: 'T-Shirt', opd: '2026-03-01', fob: 5, quantity: 10, ...extra };
}

test('LFL satırının Supp FOB değeri aynı siparişin CP Supp. FOB değeriyle aynıdır (License Royalty kuralı)', () => {
  const cp = parse.buildCPRowsFromASAS([asasOrder()], {}, options())[0]['Supp. FOB'];
  assert.ok(Number.isFinite(cp) && cp > 0, 'kural CP tarafında Supp FOB üretir');
  assert.equal(parse.lflRowSupplierFob(lflRow(), options()), cp);
  const cpTr = parse.buildCPRowsFromASAS([asasOrder({ countryRaw: 'TURKIYE' })], {}, options())[0]['Supp. FOB'];
  assert.equal(parse.lflRowSupplierFob(lflRow({ country: 'TURKIYE' }), options()), cpTr);
});

test('Supp FOB önceliği: elle uygulanmış değer > kural > DTR için FOB; kuralı olmayan NON-DTR satır boştur', () => {
  const key = parse.orderLineKey('7301', 'MODEL A', 'C01');
  const manual = options({ suppfobmap: { [key]: 7.25 }, suppfobmetamap: { [key]: { source: 'manual', origin: 'manual' } } });
  assert.equal(parse.lflRowSupplierFob(lflRow(), manual), 7.25);
  assert.equal(parse.buildCPRowsFromASAS([asasOrder()], {}, manual)[0]['Supp. FOB'], 7.25);
  assert.equal(parse.lflRowSupplierFob(lflRow({ licensor: 'DTR', license: '', manufacturer: 'Own Factory' }), options()), 5);
  assert.equal(parse.lflRowSupplierFob(lflRow({ opd: '2025-03-01' }), options()), null, 'kural dönemi dışı NON-DTR satır değer üretmez');
  assert.equal(parse.lflRowSupplierFob(lflRow({ fob: null, licensor: 'DTR', license: '' }), options()), null, 'FOB yoksa 0 üretilmez');
});

test('Önbellekli çözücü karışık veride her satırda CP Supp. FOB ile aynı sonucu verir', () => {
  const licenses = ['Marvel', 'Frozen', 'Barbie', 'Batman', ''];
  const licensors = ['Disney', 'Mattel', 'WB'];
  const rules = [];
  for (let i = 0; i < 40; i++) rules.push({ id: `r${i}`, license: licenses[i % 4], licensor: licensors[i % 3], opdStart: `202${5 + i % 2}-0${1 + i % 6}-01`,
    opdEnd: i % 7 ? `202${5 + i % 2}-12-31` : '', countryGroup: i % 2 ? 'TR' : 'NON-TR', royalty: 8 + i % 5, hologramCost: i % 4 ? 0 : 0.1, ...(i % 5 === 0 ? { category: 'T-Shirt' } : {}) });
  let seed = 11; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const rows = [], orders = [];
  for (let i = 0; i < 600; i++) {
    const day = new Date(Date.UTC(2025, 0, 1) + Math.floor(rnd() * 730) * 86400000);
    const license = licenses[i % 5], licensor = i % 6 === 0 ? 'DTR' : (i % 4 === 0 ? licensors[i % 3] : '');
    const row = lflRow({ orderCode: String(9000 + i), modelName: `M${i % 40}`, colourCode: `C${i % 3}`, license, licensor, manufacturer: `F${i % 3}`,
      season: `W${5 + i % 2}`, country: ['CHINA', 'TURKIYE', 'EGYPT'][i % 3], classification: i % 5 ? 'Kazak' : 'T-Shirt', opd: day.toISOString().slice(0, 10), fob: Math.round((3 + rnd() * 20) * 100) / 100 });
    rows.push(row);
    orders.push(asasOrder({ ocode: 9000 + i, model: row.modelName, ccode: row.colourCode, license, licensor, manufacturer: row.manufacturer, season: row.season,
      countryRaw: row.country, category: row.classification, fob: row.fob, opd: new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()) }));
  }
  const key = parse.orderLineKey('9007', 'M7', 'C1');
  const ov = options({ pricingRules: rules, nonDtrManufacturers: ['F0', 'F1', 'F2'], licensorMerges: [{ from: 'WB', to: 'Disney' }],
    suppfobmap: { [key]: 9.5 }, suppfobmetamap: { [key]: { source: 'manual', origin: 'manual' } } });
  const resolve = parse.createLflSupplierFobResolver(ov);
  const cp = parse.buildCPRowsFromASAS(orders, {}, ov).map(item => { const v = Number(item['Supp. FOB']); return item['Supp. FOB'] != null && v > 0 ? v : null; });
  assert.deepEqual(rows.map(resolve), cp);
  assert.ok(cp.filter(v => v != null).length > 100, 'kıyas anlamlı sayıda kural sonucu içerir');
  assert.equal(resolve(rows[7]), 9.5);
});

function mountRoutes(runtime, overrides) {
  const routes = new Map();
  const register = method => (url, ...handlers) => routes.set(`${method} ${url}`, handlers);
  const areas = [];
  require('../server/routes/lfl-routes')({ get: register('GET'), post: register('POST') }, {
    sourceUserId: req => req.currentUser.id, cacheForUser: () => runtime, ensureDataLoaded: async () => {}, initialDataLoadPromises: new Map(),
    loadFromModels: async () => runtime, sourceFilterReadiness: () => ({ ready: true }), sourceFilterReadinessMessage: () => 'filter',
    userAccess: { requireArea: area => { areas.push(area); return (_req, _res, next) => next && next(); }, publicProfile: user => user, appendAudit() {},
      filterRowsByScope: (user, rows) => rows.filter(item => user.scopes.mags.includes(item.mag)) },
    attachModelImageIdentities: rows => rows, modelImageIdentityOrders: () => [], withFabricDimensions: meta => ({ ...(meta || {}) }),
    effectiveOverridesForUser: () => overrides,
    sendDateSafeJson: (res, data) => res.json(JSON.parse(JSON.stringify(data))), apiError: (res, error) => res.status(500).json({ error: error.message }),
  });
  async function call(key, query, user) {
    const res = { code: 200, headers: {}, set(name, value) { this.headers[name] = value; return this; }, status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
    await routes.get(key).at(-1)({ query, currentUser: user, body: {} }, res);
    return res;
  }
  return { call, areas };
}

test('/api/lfl/supplier-fob değerleri kullanıcının kapsamındaki /api/lfl satır sırasıyla döner; farklı kapsam 409 alır', async () => {
  const runtime = { lflLoadedAt: 'v1', lflMeta: {}, lflRows: [
    lflRow({ id: 'S:1', mag: 'A' }), lflRow({ id: 'S:2', mag: 'B', orderCode: '7302' }), lflRow({ id: 'S:3', mag: 'A', licensor: 'DTR', license: '', fob: 4 }),
  ] };
  const { call, areas } = mountRoutes(runtime, options());
  const user = { id: 'buyer', scopes: { mags: ['A'] } };
  const list = await call('GET /api/lfl', {}, user);
  assert.deepEqual(list.data.rows.map(item => item.id), ['S:1', 'S:3']);
  const supp = await call('GET /api/lfl/supplier-fob', { version: list.data.asas.version }, user);
  assert.equal(supp.code, 200);
  assert.equal(supp.headers['Cache-Control'], 'no-store');
  assert.equal(supp.data.rowCount, 2);
  assert.equal(supp.data.values[0], parse.lflRowSupplierFob(runtime.lflRows[0], options()));
  assert.equal(supp.data.values[1], 4);
  assert.ok(areas.includes('lfl'));
  const other = await call('GET /api/lfl/supplier-fob', { version: list.data.asas.version }, { id: 'buyer', scopes: { mags: ['B'] } });
  assert.equal(other.code, 409);
  assert.equal(other.data.code, 'LFL_ASAS_STALE');
  assert.equal((await call('GET /api/lfl/supplier-fob', {}, user)).code, 400);
  assert.ok(!Object.prototype.hasOwnProperty.call(runtime.lflRows[0], 'systemSupplierFob'), 'sunucu runtime satırı değişmez');
});

test('Motor iş kuralı Supp FOB değerini kaynak sütundan önce kullanır; yoksa kaynak sütuna düşer', () => {
  assert.equal(engine.metricValue({ fob: 5, supplierFob: 6, systemSupplierFob: 5.5 }, 'supplierFob'), 5.5);
  assert.equal(engine.metricValue({ fob: 5, supplierFob: 6, systemSupplierFob: null }, 'supplierFob'), 6);
  assert.equal(engine.metricValue({ fob: 5, fobIsSupplier: true }, 'supplierFob'), 5);
  assert.equal(engine.metricValue({ fob: 5 }, 'supplierFob'), null);
});

test('İstemci Supp FOB seçilince değerleri tembel ister, ASAS sürümüyle hizalar ve LFL yenilenince sıfırlar', () => {
  assert.match(lflSource, /fetch\(`\/api\/lfl\/supplier-fob\?version=\$\{encodeURIComponent\(asas\.version\)\}`/);
  assert.match(lflSource, /Number\(data\.rowCount\)!==asas\.sourceRows\.length/);
  assert.match(lflSource, /row\.systemSupplierFob=/);
  assert.match(lflSource, /supplierFob:\{status:'idle',error:''\}\};/, 'durum ASAS yükleme nesnesinde: yeni LFL okuması sıfırlar');
  assert.match(lflSource, /if\(state\.metric==='supplierFob'&&state\.serverRows\.length&&state\.asas&&state\.asas\.supplierFob&&state\.asas\.supplierFob\.status==='idle'\)void loadSupplierFob\(\);/);
});
