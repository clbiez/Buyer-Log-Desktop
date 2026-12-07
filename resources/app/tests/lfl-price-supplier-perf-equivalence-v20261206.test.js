'use strict';

/* Akış D (2026-12-06 uçtan uca hızlandırma): LFL · Fiyat & Üretici Analizi ·
   Üreticiler ilk açılışındaki hızlı yollar, eski hesapla BİREBİR aynı sonucu
   vermelidir. Her test yeni yolu eski tanımın kopyasıyla (referans) çok sayıda
   girdide karşılaştırır; önbellek dolu/boş ve taşma durumları dahil. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fields = require('../public/canonical-fields.js');
require('../public/canonical-module-bindings.js')(fields);
const lflEngine = require('../public/lfl-calculation-engine.js');
const insights = require('../public/price-supplier-insights-engine.js');
const cards = require('../public/manufacturer-cards-engine.js');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// Eski tanım: pick her değeri metne çevirerek boşluk denetler, nameKey önbelleksiz katlar.
function legacyCardsEngine() {
  const file = path.join(__dirname, '../public/manufacturer-cards-engine.js');
  const source = fs.readFileSync(file, 'utf8');
  const fast = "        if (typeof value === 'number' || typeof value === 'boolean' || value instanceof Date) return value;\n";
  const memo = '    if (raw.length > 160) return foldNameKey(raw);';
  assert.ok(source.includes(fast) && source.includes(memo), 'hızlı yollar kaynakta bulunmalı');
  const legacySource = source.replace(fast, '').replace(memo, '    return foldNameKey(raw);');
  const saved = globalThis.BLManufacturerCards;
  const m = new Module(file); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(legacySource, file);
  globalThis.BLManufacturerCards = saved;
  return m.exports;
}

const TR = ['I', 'i', 'İ', 'ı', 'Ş', 'ş', 'Ç', 'ç', 'Ü', 'ü', 'Ö', 'ö', 'Ğ', 'ğ', ' ', '\t', 'A', 'r', 'k', '-', '.', '2', 'é'];
function samples(count) {
  const out = [null, undefined, '', ' ', 'TR', ' tr ', 'Türkiye', 'TÜRKİYE', 'turkey', 'Bangladeş', '  viet   nam ', 0, 12, true, false, 'x'.repeat(200)];
  for (let i = 0; i < count; i++) out.push(Array.from({ length: 1 + (i % 11) }, (_, j) => TR[(i * 7 + j * 13) % TR.length]).join(''));
  return out;
}

test('LFL motoru countryKey önbellekli yolu eski normalleştirmeyle aynı sonucu verir (önbellek taşması dahil)', () => {
  const reference = value => String(value == null ? '' : value).trim().toLocaleUpperCase('tr-TR').replace(/İ/g, 'I').replace(/Ş/g, 'S').replace(/Ç/g, 'C').replace(/Ö/g, 'O').replace(/Ü/g, 'U').replace(/Ğ/g, 'G').replace(/\s+/g, ' ');
  const values = samples(5000);
  for (let round = 0; round < 2; round++) for (const value of values) {
    assert.equal(lflEngine.countryKey(value), reference(value), JSON.stringify(value));
    assert.equal(lflEngine.currencyForRow({ country: value }), ['TURKIYE', 'TURKEY', 'TR'].includes(reference(value)) ? 'TRY' : 'USD');
  }
});

test('canonical valueReader her modül/alan ve satır biçiminde value() ile aynı değeri okur', () => {
  const moduleIds = ['collection', 'cp', 'orders', 'backlog', 'overview', 'lfl', 'logistics', 'antrepo', 'openCosting'];
  const ids = Object.keys(fields.fields);
  const rowsFor = moduleId => {
    const keys = [...new Set(ids.flatMap(id => (fields.bindingFor(moduleId, id) || { keys: [] }).keys))];
    const variants = [];
    keys.forEach((key, i) => {
      const exact = { [key]: `v${i}`, other: 'x' };
      const cased = { [key.toUpperCase()]: `u${i}`, [key.toLowerCase()]: `l${i}` };
      const tokenized = { [` ${key.replace(/\s+/g, '_')}. `]: `t${i}`, [key + '!']: `b${i}` };
      const empty = { [key]: '', [key.toUpperCase()]: `fallback${i}` };
      const nullish = { [key]: null, [key + ' ']: `n${i}` };
      const nonEnumerable = {}; Object.defineProperty(nonEnumerable, key, { value: `hidden${i}`, enumerable: false });
      variants.push(exact, cased, tokenized, empty, nullish, nonEnumerable);
    });
    const all = {}; keys.forEach((key, i) => { all[i % 3 ? key.toUpperCase() : key] = i % 5 ? `a${i}` : ''; });
    variants.push(all, {}, null, 'text', Object.create(null));
    return variants;
  };
  let checked = 0;
  for (const moduleId of moduleIds) {
    for (const row of rowsFor(moduleId)) {
      const read = fields.valueReader(row, moduleId);
      for (const id of [...ids, 'Order Code', 'C.Code', 'unknown-field']) {
        assert.equal(read(id), fields.value(row, moduleId, id), `${moduleId}.${id} ${JSON.stringify(row)}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 10000);
});

test('canonicalObservation okuyucu ile eski value() tabanlı gözlemle birebir aynı', () => {
  const legacy = (row, moduleId, base) => insights.canonicalObservation(row, moduleId, base, { value: fields.value, valueReader: (r, m) => id => fields.value(r, m, id) });
  const lflRow = { id: 'ASAS:3', orderCode: '4100000', modelName: 'DISNEY Pijama', plmId: '880000', productDescription: 'PIJAMA', colourCode: 'E03', mag: 'D4', mmyg: 'KB', brandDirectorate: '', classification: 'PIJAMA', season: '6W26', inStore: '2027-01-20', inStoreMonth: '2027-01', fob: 8.97, quantity: 4600, manufacturer: 'EGE ORME', country: 'TURKIYE', buyer: 'Mert Y.', buyingGroup: 'KIDS BOY', license: 'DISNEY', currency: 'TRY' };
  const orderRow = { 'Order Code': '42', 'Model Name': 'M', Manufacturer: 'ACME', 'Sub-Manufacturer': 'SUB', Country: 'Çin', 'Merch Alt Grup Kod': 'A1', 'Order Quantity': '1200', 'FOB ($)': '4,5', STATUS: 'OPEN', season: '7S26', colour: 'MAVİ' };
  for (const [row, moduleId] of [[lflRow, 'lfl'], [{ ...lflRow, Collection: 'C1', 'Product Group': 'PG' }, 'lfl'], [orderRow, 'orders'], [orderRow, 'cp'], [{ productDescription: 'Basic', productMainDefinition: 'Örme' }, 'collection']]) {
    const base = { rowId: 7, quantity: row.quantity ? Number(row.quantity) : null, price: 1, currency: 'USD' };
    assert.deepEqual(insights.canonicalObservation(row, moduleId, base, fields), legacy(row, moduleId, base));
    assert.deepEqual(insights.orderPriceObservation(row, moduleId, 'fob', 3, fields), insights.orderPriceObservation(row, moduleId, 'fob', 3, { value: fields.value, valueReader: (r, m) => id => fields.value(r, m, id) }));
  }
});

test('Fiyat analizi periodValues önbelleği aynı listeyi verir ve çağıranın değiştirmesine karşı kopya döner', () => {
  const observations = [];
  for (let i = 0; i < 400; i++) observations.push({ season: ['6W26', '6W25', '7S26'][i % 3], price: 1 + (i % 7), currency: i % 4 ? 'USD' : 'TRY', quantity: 10 + i, model: `m${i % 50}`, inStoreMonth: `2027-${String(1 + (i % 12)).padStart(2, '0')}`, opdMonth: i % 5 ? `2026-${String(1 + (i % 9)).padStart(2, '0')}` : '' });
  const dataset = insights.prepare(observations);
  const reference = (field, season = '') => { const set = new Set(); for (const rec of dataset.records) { if (season && rec.season !== season) continue; const value = rec.periods && rec.periods[field]; if (value) set.add(value); } return [...set].sort((a, b) => a.localeCompare(b, 'tr', { numeric: true })); };
  for (let round = 0; round < 2; round++) for (const field of ['inStore', 'opd', 'unknown']) for (const season of ['', '6W26', ' 7S26 ', 'none']) {
    const got = insights.periodValues(dataset, field, season);
    assert.deepEqual(got, reference(insights.PERIOD_FIELDS[field] ? field : 'inStore', season.trim()));
    got.push('mutated');
  }
  assert.ok(!Object.keys(dataset).includes('periodValueCache'), 'önbellek sayılabilir alan olarak veri kümesine eklenmez');
});

test('Üretici kartları: pick hızlı yolu ve nameKey önbelleği eski tanımla aynı kartları üretir', () => {
  const day = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
  const rows = [];
  for (let i = 0; i < 3000; i++) {
    rows.push({
      'Order Code': String(1000 + i), Manufacturer: ['Ege Örme', 'EGE ORME', 'Kaya Tekstil', '', 'İstanbul Knit'][i % 5], 'Sub-Manufacturer': i % 3 ? 'Alt Üretici A' : '',
      License: i % 4 ? '' : 'DISNEY', Licensor: i % 8 ? '' : 'DTR', 'DTR/Non-DTR': ['', 'NON-DTR', 'DTR'][i % 3], Country: i % 2 ? 'Türkiye' : 'Çin',
      'Merch Alt Grup Kod': `M${i % 6}`, 'Order Quantity': i % 9 ? 100 + i : '', 'Remaining Units': i % 3 ? 5 : 0, 'FOB ($)': i % 7 ? 3.5 : '4,25', Season: '6W26', 'Buying Group': ['KIDS BOY', 'Örme', 'Dokuma'][i % 3],
      'Ex-factory': i % 6 ? day(2026, 1 + (i % 12), 1 + (i % 27)) : '2026-05-03', 'Initial Inspection': i % 4 ? day(2026, 1 + (i % 12), 3) : 46000 + i, _asasExFactory: i % 5 ? '' : day(2026, 2, 2),
      'Buying Son Onay Tarihi': i % 3 ? null : day(2026, 3, 1 + (i % 20)), _isActive: i % 10 ? undefined : true, 'Active/Inactive': i % 11 ? '' : 'Active',
    });
  }
  const records = [{ manufacturer: 'Ege Örme', aliases: ['EGE ORME'] }, { manufacturer: 'Kaya Tekstil' }];
  const options = { today: day(2026, 6, 15) };
  const legacy = legacyCardsEngine();
  const expected = legacy.buildCards(rows, records, options);
  assert.deepEqual(cards.buildCards(rows, records, options), expected, 'önbellek boş');
  assert.deepEqual(cards.buildCards(rows, records, options), expected, 'önbellek dolu');
  assert.deepEqual(cards.splitRowsByResponsibleManufacturer(rows), legacy.splitRowsByResponsibleManufacturer(rows));
  const fold = value => String(value == null ? '' : value).trim().replace(/[ıiİIşŞğĞüÜöÖçÇ]/g, ch => ({ 'ı': 'I', 'i': 'I', 'İ': 'I', 'I': 'I', 'ş': 'S', 'Ş': 'S', 'ğ': 'G', 'Ğ': 'G', 'ü': 'U', 'Ü': 'U', 'ö': 'O', 'Ö': 'O', 'ç': 'C', 'Ç': 'C' })[ch]).normalize('NFKD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  for (let round = 0; round < 2; round++) for (const value of samples(3000)) assert.equal(cards.nameKey(value), fold(value), JSON.stringify(value));
});

test('LFL görsel kimliği: tek geçişli Türkçe katlama eski split/join zinciriyle aynı eşleşmeleri verir', () => {
  const file = path.join(__dirname, '../server/lib/lfl.js');
  const source = fs.readFileSync(file, 'utf8');
  const fast = "  return norm(value).toUpperCase().replace(/[İŞÇÖÜĞ]/g, ch => MODEL_IMAGE_TEXT_FOLD[ch]).replace(/\\s+/g, ' ').trim();";
  assert.ok(source.includes(fast), 'tek geçişli katlama kaynakta bulunmalı');
  const legacySource = source.replace(fast, "  let text = norm(value).toUpperCase();\n  [['İ', 'I'], ['I', 'I'], ['Ş', 'S'], ['Ç', 'C'], ['Ö', 'O'], ['Ü', 'U'], ['Ğ', 'G']].forEach(([a, b]) => { text = text.split(a).join(b); });\n  return text.replace(/\\s+/g, ' ').trim();");
  const m = new Module(file); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file)); m._compile(legacySource, file);
  const current = require('../server/lib/lfl.js');
  const names = ['Ege Örme Şort', 'EGE ÖRME ŞORT', 'çiçek  i̇ki', 'Garfield-1-YD', ' ığdır ', 'straße', 'ÜĞİŞÇÖ', 'Model\tX'];
  const orders = [], rows = [];
  for (let i = 0; i < 2000; i++) {
    const model = names[i % names.length] + (i % 3 ? '' : ' ' + i % 7), colour = ['e03', 'E03', 'ç1', 'Ç1 '][i % 4];
    orders.push({ model, ccode: colour, ocode: i % 5 ? `00${4100 + (i % 40)}.0` : '', plm: i % 11 ? `0088${i % 9}.00` : '', colour: ['Mavi', 'MAVİ', ''][i % 3] });
    rows.push({ id: i, modelName: names[(i * 3) % names.length], colourCode: colour.toLowerCase(), orderCode: `${4100 + (i % 40)}`, plmId: i % 13 ? '' : '880', colour: i % 2 ? '' : 'Kırmızı' });
  }
  assert.deepEqual(current.attachModelImageIdentities(rows, orders), m.exports.attachModelImageIdentities(rows, orders));
});

test('LFL senaryo sonucu kimlik/addan bağımsız kapsamla önbelleğe alınır; her senaryo kendi kimliği ve adıyla döner', () => {
  const vm = require('node:vm');
  const rules = require('../public/business-rules');
  const { createTableSearch } = require('./helpers/bl-table-search');
  const context = { BLTableSearch: createTableSearch(), BLBusinessRules: rules, window: { classifyDtrByManufacturer() { return 'DTR'; }, isNonDtrManufacturer() { return false; } },
    document: { getElementById() { return null; }, querySelectorAll() { return []; }, addEventListener() {} }, localStorage: { getItem() { return null; }, setItem() {} }, console, setTimeout, clearTimeout };
  context.window.BLLflCalculationEngine = lflEngine;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/lfl.js'), 'utf8'), context, { filename: 'public/lfl.js' });
  const api = context.window.__lflTest;
  const scope = { currentSeason: '6W26', compareSeason: '6W25', currentMonths: ['2027-01'], compareMonths: ['2026-01'], filters: { country: ['TURKIYE'] }, inheritGlobal: false };
  const first = { id: 'cmp_a', name: 'Karşılaştırma 1', ...scope }, second = { id: 'cmp_b', name: 'Karşılaştırma 2', ...scope };
  assert.equal(api.scenarioResultCacheKey(first), api.scenarioResultCacheKey(second), 'aynı kapsam aynı anahtar');
  assert.notEqual(api.scenarioResultCacheKey(first), api.scenarioResultCacheKey({ ...second, compareMonths: ['2026-02'] }), 'farklı kapsam farklı anahtar');
  assert.notEqual(api.scenarioResultCacheKey({ ...first, inheritGlobal: true }), api.scenarioResultCacheKey(first), 'devralma kapsamın parçasıdır');
  const a = api.cachedScenarioComparisonResult(first), b = api.cachedScenarioComparisonResult(second);
  assert.equal(api.cachedScenarioComparisonResult(first), a, 'aynı senaryo önbellekteki aynı nesneyi alır');
  assert.equal(b.id, 'cmp_b'); assert.equal(b.name, 'Karşılaştırma 2'); assert.equal(b.value, 'Karşılaştırma 2');
  const direct = api.scenarioComparisonResult([], second);
  const plain = value => JSON.stringify(value, (k, v) => (Object.prototype.toString.call(v) === '[object Set]' ? [...v] : v));
  for (const key of Object.keys(direct)) assert.equal(plain(b[key]), plain(direct[key]), key);
});
