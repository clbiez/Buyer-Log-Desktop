'use strict';
/*
 * Açılış satır geçişleri — kayıpsız hızlandırma (2026-12-06, akış A).
 *
 * CP + Siparişler tam projeksiyonu açılışta satır satır işlenir (~55 bin satır):
 * tarih dönüşümü, satır anahtarı, paylaşılan alan yetkisi. Ölçüm (30k fixture, CPU
 * profili): sunucu tarihleri 'YYYY-MM-DD' gelir ve coerceDateLoose'un en YAVAŞ
 * yoluna düşer (iki boşa regex + üçüncü regex + doğrulama); turknorm her çağrıda
 * yedi split/join yapar; applyCpSharedEditAccess yalnız sipariş kodunu kullandığı
 * halde satır başına iki kez tam satır anahtarı (dört turknorm) kurar.
 *
 * Bu testler hızlı yolların ESKİ davranışla birebir aynı sonucu verdiğini sabitler:
 * oracle, değişiklik öncesi kodun buraya alınmış kopyasıdır.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadAppMainFunctions, extractFunction } = require('./helpers/app-main-functions');

const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');

// ---- Oracle: değişiklik öncesi uygulamalar (main 73eec43) ----
function turknormOracle(s) {
  let x = String(s == null ? '' : s).toUpperCase();
  const pairs = [['İ', 'I'], ['I', 'I'], ['Ş', 'S'], ['Ç', 'C'], ['Ö', 'O'], ['Ü', 'U'], ['Ğ', 'G']];
  pairs.forEach(([a, b]) => { x = x.split(a).join(b); });
  return x.replace(/\s+/g, ' ').trim();
}
function lineKeyOracle(row) {
  if (!row) return '';
  const code = String(row['Order Code'] == null ? '' : row['Order Code']).replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  if (!code) return '';
  return `${code}|${turknormOracle(row['Model Name'])}|${turknormOracle(row['C.Code'])}`;
}
function makeDateOnlyOracle(y, m, d) {
  y = Number(y); m = Number(m); d = Number(d);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? dt : null;
}
function dateOnlyFromDateObjectOracle(v) {
  if (!(v instanceof Date) || isNaN(v)) return null;
  const localMidnight = v.getHours() === 0 && v.getMinutes() === 0 && v.getSeconds() === 0 && v.getMilliseconds() === 0;
  const utcMidnight = v.getUTCHours() === 0 && v.getUTCMinutes() === 0 && v.getUTCSeconds() === 0 && v.getUTCMilliseconds() === 0;
  if (utcMidnight && !localMidnight) return makeDateOnlyOracle(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate());
  return makeDateOnlyOracle(v.getFullYear(), v.getMonth() + 1, v.getDate());
}
function coerceDateLooseOracle(v) {
  if (v instanceof Date) return dateOnlyFromDateObjectOracle(v);
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    const whole = Math.trunc(v);
    if (whole >= 10000101 && whole <= 99991231) return makeDateOnlyOracle(Math.trunc(whole / 10000), Math.trunc((whole % 10000) / 100), whole % 100);
    if (v > 0 && v < 3000000) { const utc = new Date(Math.round((v - 25569) * 86400000)); return makeDateOnlyOracle(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate()); }
    return null;
  }
  const s = String(v).trim(); if (!s) return null;
  if (s.length > 10 && s.charCodeAt(4) === 45 && /^\d{4}-\d{1,2}-\d{1,2}T/.test(s)) return dateOnlyFromDateObjectOracle(new Date(s));
  let m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return makeDateOnlyOracle(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{2}|\d{4})(?:\s|$)/);
  if (m) { const y = +m[3] < 100 ? 2000 + (+m[3]) : +m[3]; return makeDateOnlyOracle(y, +m[2], +m[1]); }
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return makeDateOnlyOracle(+m[1], +m[2], +m[3]);
  if (/^\d{4}-\d{1,2}-\d{1,2}T/.test(s)) return dateOnlyFromDateObjectOracle(new Date(s));
  const n = Number(s.replace(',', '.')); return Number.isFinite(n) ? coerceDateLooseOracle(n) : null;
}

// Deterministik sözde rastgele (test tekrar üretilebilir kalsın).
function rng(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }

function loadDates() {
  const cache = new Map();
  const api = loadAppMainFunctions(['makeDateOnly', 'dateOnlyFromDateObject', 'excelSerialToDateOnly', 'coerceDateLoose'], { window: {}, _isoDayCache: cache, ISO_DAY_CACHE_MAX: 20000 });
  return { ...api, cache, context: api.context };
}

test('turknorm: tek geçişli dönüşüm eski yedi split/join sonucuyla birebir aynıdır', () => {
  const { turknorm } = loadAppMainFunctions(['turknorm']);
  const fixed = [null, undefined, '', ' ', 0, 12.5, true, 'İstanbul', 'ıspanak', 'IŞIK', 'şçöüğ ŞÇÖÜĞ', 'i̇stanbul', 'İ̇', 'ǅ ß ﬁ', 'straße', '  çok   boşluk\t\n var  ',
    'KAZAK A', ' em space', 'a​b', 'Ｆｕｌｌ', 'model-01/İ|Ş', 'ÂâÎîÛû', 'x'.repeat(300) + 'ş', { toString() { return ' nesne Ö '; } }];
  const random = rng(7), alphabet = 'abcçdefgğhıijklmnoöprsştuüvyzABCÇDEFGĞHIİJKLMNOÖPRSŞTUÜVYZ0123456789 \t\n -_/|.İ̇ß';
  const corpus = fixed.slice();
  for (let i = 0; i < 4000; i++) { let s = ''; const len = Math.floor(random() * 24); for (let j = 0; j < len; j++) s += alphabet[Math.floor(random() * alphabet.length)]; corpus.push(s); }
  for (const value of corpus) assert.equal(turknorm(value), turknormOracle(value), JSON.stringify(String(value)));
});

test('lineKeyOfRow ve lineCodeOfRow: anahtar aynı kalır, kod anahtarın ilk parçasıdır', () => {
  const { lineKeyOfRow, lineCodeOfRow } = loadAppMainFunctions(['turknorm', 'lineCodeOfRow', 'lineKeyOfRow']);
  const rows = [null, undefined, {}, { 'Order Code': null }, { 'Order Code': '' }, { 'Order Code': 'ABC' }, { 'Order Code': 0 }, { 'Order Code': '000' }, { 'Order Code': '0001234567' },
    { 'Order Code': 1234567, 'Model Name': 'Kazak İnce', 'C.Code': 'şyh' }, { 'Order Code': 'SO-00123/4', 'Model Name': 'A|B', 'C.Code': 'C|1' }, { 'Order Code': 12.5, 'Model Name': null, 'C.Code': undefined },
    { 'Order Code': ' 77 ', 'Model Name': '  çift   boşluk ', 'C.Code': 7 }];
  const random = rng(11);
  for (let i = 0; i < 2000; i++) rows.push({ 'Order Code': random() < 0.1 ? '' : String(Math.floor(random() * 1e7)).padStart(random() < 0.3 ? 10 : 1, '0'), 'Model Name': 'Model ' + Math.floor(random() * 500) + (random() < 0.2 ? ' ığüşöç' : ''), 'C.Code': random() < 0.1 ? null : 'c' + Math.floor(random() * 40) });
  for (const row of rows) {
    assert.equal(lineKeyOfRow(row), lineKeyOracle(row));
    // Kayma bekçisi: kod yardımcısı ÜRETİMDEKİ satır anahtarının ilk parçasıyla aynı kalır.
    assert.equal(lineCodeOfRow(row), lineKeyOfRow(row).split('|')[0]);
    assert.equal(lineCodeOfRow(row), lineKeyOracle(row).split('|')[0]);
  }
});

test('coerceDateLoose: YYYY-MM-DD hızlı yolu eski regex yoluyla aynı günü (veya null) verir', () => {
  const { coerceDateLoose, context } = loadDates();
  // Date girdileri üretim kodunun realm'inde kurulur (vm'de instanceof Date çapraz realm'de tutmaz).
  const inRealm = ms => vm.runInContext('new Date(' + ms + ')', context);
  const values = ['2026-11-05', '2026-02-29', '2024-02-29', '2026-02-30', '2026-13-01', '2026-00-10', '2026-04-31', '0099-01-01', '0000-01-01', '9999-12-31', '1970-01-01', '2026-03-29', '2026-10-25',
    ' 2026-11-05 ', '2026-11-05\n', '2026-1-5', '2026-11-5', '2026-1-05', '20261105', '05.11.2026', '5/11/26', '05-11-2026', '2026-11-05T00:00:00.000Z', '2026-11-04T21:00:00.000Z', '2026-11-05T10:30:00',
    '2026/11/05', '2026-11-0a', '2026-1a-05', 'abcd-ef-gh', '２０２６-11-05', '2026-11-05x', '2026–11–05', '', '   ', null, undefined, 46000, 20261105, '46000', '46000,5', 'x',
    inRealm(new Date(2026, 10, 5).getTime()), inRealm(new Date(2026, 10, 5, 13, 30).getTime()), inRealm('NaN'), inRealm(Date.UTC(2026, 10, 5))];
  const random = rng(3);
  for (let i = 0; i < 6000; i++) {
    const y = 1900 + Math.floor(random() * 250), m = Math.floor(random() * 14), d = Math.floor(random() * 33);
    values.push(String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0'));
  }
  const time = value => value === null ? null : value.getTime();
  for (const value of values) {
    const isDate = Object.prototype.toString.call(value) === '[object Date]';
    const expected = coerceDateLooseOracle(isDate ? new Date(value.getTime()) : value), actual = coerceDateLoose(value), again = coerceDateLoose(value);
    const label = isDate ? 'Date ' + value.getTime() : JSON.stringify(value);
    // Çapraz realm (vm) nesnesi: instanceof yerine yapı etiketiyle doğrulanır.
    assert.ok(actual === null || Object.prototype.toString.call(actual) === '[object Date]', label);
    assert.equal(time(actual), time(expected), label);
    // Bellekten gelen ikinci çağrı da aynı günü verir.
    assert.equal(time(again), time(expected), label + ' (bellek)');
  }
});

test('coerceDateLoose: belleklenen gün her çağrıda YENİ Date döndürür; satırlar arası paylaşım yoktur', () => {
  const { coerceDateLoose, cache } = loadDates();
  const first = coerceDateLoose('2026-11-05'), second = coerceDateLoose('2026-11-05');
  assert.notEqual(first, second);
  first.setDate(20);
  assert.equal(second.getDate(), 5);
  assert.equal(coerceDateLoose('2026-11-05').getDate(), 5);
  // Bellek sınırlıdır: yalnız zaman damgası tutar ve kapasiteyi aşmaz.
  for (let i = 0; i < 45000; i++) coerceDateLoose(String(1900 + (i % 8000)).padStart(4, '0') + '-' + String(1 + (i % 12)).padStart(2, '0') + '-' + String(1 + (i % 28)).padStart(2, '0'));
  assert.ok(cache.size <= 20000, 'bellek kapasitesi aşıldı: ' + cache.size);
  for (const value of cache.values()) assert.ok(value === null || typeof value === 'number');
});

test('priorityIndexFromRows: tek normalleştirmeli anahtarlar cpPriorityIdentity ile aynı dizini kurar', () => {
  const moreUrgent = (a, b) => (a < b ? a : b);
  const api = loadAppMainFunctions(['cpPriorityIdentityPart', 'cpPriorityIdentity', 'cpPriorityHeaderKey', 'priorityIndexFromRows'], {
    _cpPriorityIdentityCache: new Map(), window: { BLOrderDecisionEngine: { moreUrgent } }, actionPriorityCode: value => String(value || '').trim().toUpperCase(),
  });
  // Oracle: değişiklik öncesi gövde; anahtarlar üretimdeki cpPriorityIdentity ile kurulur.
  const oracle = rows => {
    const line = new Map(), orderColour = new Map(), order = new Map();
    const merge = (map, key, entry) => {
      if (!key) return;
      const prev = map.get(key);
      if (!prev) { map.set(key, { priority: entry.priority, priorityTags: new Set(entry.priorityTags), trackingTags: new Set(entry.trackingTags), count: 1, model: entry.model, colour: entry.colour }); return; }
      prev.count += 1; prev.priority = moreUrgent(prev.priority, entry.priority);
      entry.trackingTags.forEach(tag => prev.trackingTags.add(tag)); entry.priorityTags.forEach(tag => prev.priorityTags.add(tag));
    };
    for (const row of rows || []) {
      if (!row) continue;
      const priority = String(row.Priority || '').trim().toUpperCase(); if (!priority) continue;
      const orderCode = row['Order Code']; if (!String(orderCode == null ? '' : orderCode).trim()) continue;
      const model = row['Model Name'], colour = row['C.Code'];
      const entry = { priority, priorityTags: Array.isArray(row._priorityTags) ? row._priorityTags.filter(Boolean) : [], trackingTags: Array.isArray(row._trackingTags) ? row._trackingTags.filter(Boolean) : [] };
      merge(line, api.cpPriorityIdentity(orderCode, model, colour), entry);
      merge(orderColour, api.cpPriorityIdentity(orderCode, colour), entry);
      merge(order, api.cpPriorityIdentity(orderCode), { ...entry, model: api.cpPriorityIdentityPart(model), colour: api.cpPriorityIdentityPart(colour) });
    }
    return { line, orderColour, order };
  };
  const random = rng(19), pick = list => list[Math.floor(random() * list.length)];
  const rows = [null, { Priority: 'A' }, { Priority: '', 'Order Code': 5 }, { Priority: 'B', 'Order Code': '   ' }, { Priority: 'B', 'Order Code': ' 12 ', 'Model Name': null, 'C.Code': undefined },
    { Priority: 'C', 'Order Code': 12, 'Model Name': '  kazak   ince ', 'C.Code': 'blk', _priorityTags: ['x', '', 'y'], _trackingTags: [null, 't'] }];
  for (let i = 0; i < 3000; i++) rows.push({ Priority: pick(['A', 'B', 'C', '', 'a']), 'Order Code': pick([1001, '1001', ' 1002', 1003, '', null, 'so 7']), 'Model Name': pick(['Kazak', 'kazak ', 'HIRKA  uzun', null, 'ışık']), 'C.Code': pick(['BLK', 'blk', '', null, 7]),
    _priorityTags: pick([undefined, ['p1'], ['p1', 'p2', '']]), _trackingTags: pick([undefined, ['t1'], ['t2', null]]) });
  const plain = index => ['line', 'orderColour', 'order'].map(name => [...index[name]].map(([key, value]) => [key, value.priority, [...value.priorityTags], [...value.trackingTags], value.count, value.model, value.colour]));
  assert.deepEqual(JSON.parse(JSON.stringify(plain(api.priorityIndexFromRows(rows)))), JSON.parse(JSON.stringify(plain(oracle(rows)))));
  assert.ok(api.priorityIndexFromRows(rows).line.size > 10);
});

test('CP yüklemesi: registry isteği projeksiyonla birlikte başlar, aynı yanıt satırlar hazır olunca uygulanır', async () => {
  const order = [], state = { cp: null, cpLogisticExpanded: new Set() };
  let registryPromise = null, received = null;
  const api = loadAppMainFunctions(['ensureCpLoaded','carryLogisticExpanded','cpLogisticExpandedSet','lineKeyOfRow'], {
    state, cpLoadPromise: null, window: { BLModulePreparation: { setStatus() {} } }, appLang: 'tr', console, overviewCpLoadState: 'idle', overviewCpLoadError: '',
    currentActiveTab: () => 'overview', renderCorePageLoadingState() {}, cpClientWorkInProgress: () => false, backgroundWarmupUnrendered: new Set(), _unifiedPriorityDataRevision: 0,
    fetch: (url, init) => { order.push('fetch ' + url + ' ' + init.cache); registryPromise = Promise.reject(new Error('registry down')); return registryPromise; },
    fetchProjectionWithFallback: async module => { order.push('projection ' + module); return { payload: { rows: [{ 'Order Code': 1 }] } }; },
    reviveServerDates: rows => order.push('revive ' + rows.length),
    refreshCpStartupImageRegistry: async (rows, request) => { order.push('registry rows ' + rows.length); received = request; await request; },
    applyCpSharedEditAccess: async () => { order.push('shared-edit'); },
    showToast: message => order.push('toast ' + message), applyPricingRulesToLoadedRows() { order.push('pricing'); }, invalidateUnifiedPriorityDecisions() {}, syncCpModelColumns() {},
    buildCPFilters() {}, applyCoreAutoFilterState() {}, refreshSubmfrList() {}, refreshLicenseList() {}, refreshLicensorList() {}, renderCP() { order.push('render'); }, scheduleOverviewRender() {},
    // Manuel statü gözden geçirmesi yükleme bittikten sonra ayrı görevde çalışır; bu sözleşmenin dışında.
    setTimeout() {}, reviewCpManualStatuses: async () => {},
  });
  assert.equal(await api.ensureCpLoaded({ deferRender: true }), true);
  // İstek satırlar gelmeden başlar; uygulama yine satırlar işlendikten sonra ve fiyat kurallarından öncedir.
  assert.deepEqual(order.slice(0, 5), ['fetch /api/model-images/registry/cp no-store', 'projection cp', 'revive 1', 'registry rows 1', 'shared-edit']);
  assert.equal(received, registryPromise, 'aynı istek kullanılır; ikinci registry isteği atılmaz');
  assert.equal(order.filter(item => item.startsWith('fetch ')).length, 1);
  // Registry düşerse eski davranış: uyarı gösterilir, CP yine yüklenir (yakalanmamış ret oluşmaz).
  assert.ok(order.some(item => item.startsWith('toast Bazı kayıtlı model görselleri')));
  assert.ok(order.indexOf('pricing') > order.indexOf('shared-edit'));
  assert.equal(state.cp.rows.length, 1);
});

test('açılış yolu: paylaşılan alan yetkisi yalnız sipariş kodunu kurar, Siparişler satırları kopyalanmaz', () => {
  const access = extractFunction(APP, 'applyCpSharedEditAccess');
  assert.doesNotMatch(access, /lineKeyOfRow\(/, 'yalnız kod gerekir; tam satır anahtarı (iki turknorm) kurulmaz');
  assert.equal((access.match(/lineCodeOfRow\(row\)/g) || []).length, 2);
  const orders = extractFunction(APP, 'ensureOrdersLoaded');
  assert.doesNotMatch(orders, /rows\.map\(row=>\(\{\.\.\.row/, '30 bin satır nesnesi ikinci kez kopyalanmaz');
  assert.match(orders, /for\(const row of rows\)row\._canEdit=false;/);
  assert.match(orders, /state\.orders=\{fname:`Sunucu: \$\{sourceName\}`,rows\};/);
});

test('Siparişler satırı yerinde işaretleme, eski kopyalama ile aynı satır içeriğini ve anahtar sırasını üretir', () => {
  const make = () => [{ a: 1, _canEdit: true, b: 2 }, { a: 1, b: 2 }, { _canEdit: false }, {}];
  const copied = make().map(row => ({ ...row, _canEdit: false }));
  const inPlace = make(); for (const row of inPlace) row._canEdit = false;
  assert.deepEqual(inPlace, copied);
  assert.deepEqual(inPlace.map(row => Object.keys(row)), copied.map(row => Object.keys(row)));
});
