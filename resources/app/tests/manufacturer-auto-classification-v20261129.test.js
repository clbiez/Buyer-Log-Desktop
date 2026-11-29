'use strict';

/*
 * Kullanıcı talebi (özet): "Üretici kartlarında ülke ve üretim alanı (örme,
 * dokuma, denim…) Buyer Log tarafından siparişlerden doldurulsun; kullanıcı
 * seçmek zorunda kalmasın. Üretici kartlarını Yenile butonu bu özellikleri
 * revize etsin."
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const engine = require('../public/manufacturer-cards-engine.js');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const row = (extra = {}) => ({ Manufacturer: 'ABC TEKSTİL', 'Sub-Manufacturer': '', Licensor: '', License: '', 'Order Quantity': 1000, 'Order Code': 'O1', _isActive: true, ...extra });

function withStore(work) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-mfr-classify-'));
  const previous = process.env.BUYER_LOG_SERVER_DATA_ROOT;
  process.env.BUYER_LOG_SERVER_DATA_ROOT = root;
  for (const key of Object.keys(require.cache)) if (/server[\\/](user-data|lib[\\/]email-groups-store)\.js$/.test(key)) delete require.cache[key];
  try { return work(require('../server/lib/email-groups-store')); }
  finally {
    if (previous == null) delete process.env.BUYER_LOG_SERVER_DATA_ROOT; else process.env.BUYER_LOG_SERVER_DATA_ROOT = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('production area spellings collapse to one canonical area; unknown values stay as written', () => {
  for (const value of ['Örme', 'ORME', 'knit', 'Knitted']) assert.equal(engine.productionArea(value), 'Örme');
  for (const value of ['Dokuma', 'WOVEN']) assert.equal(engine.productionArea(value), 'Dokuma');
  for (const value of ['Triko', 'Sweater', 'Flat Knit']) assert.equal(engine.productionArea(value), 'Triko');
  for (const value of ['Denim', 'KOT']) assert.equal(engine.productionArea(value), 'Denim');
  assert.equal(engine.productionArea('  Aksesuar '), 'Aksesuar');
  assert.equal(engine.productionArea(''), '');
  assert.equal(engine.productionAreaKey('knit'), engine.productionAreaKey('Örme'));
  assert.notEqual(engine.productionAreaKey('Denim'), engine.productionAreaKey('Dokuma'));
});

test('cards derive country and every production area from order rows, largest volume first', () => {
  const rows = [
    row({ Manufacturer: 'B MILLS', Country: 'Bangladesh', 'Kumaş Kategorisi': 'Dokuma', 'Order Quantity': 3000 }),
    row({ Manufacturer: 'B MILLS', Country: 'Bangladesh', 'Kumaş Kategorisi': 'DENIM', 'Order Quantity': 5000, 'Order Code': 'O2' }),
    row({ Manufacturer: 'B MILLS', Country: 'India', 'Kumaş Kategorisi': 'woven', 'Order Quantity': 1000, 'Order Code': 'O3' }),
    row({ Manufacturer: 'A KNIT', Country: 'India', 'Order Quantity': 800, 'Order Code': 'O4' }),
  ];
  const result = engine.buildCards(rows, [], { today: '2026-11-29' });
  const b = result.cards.find(card => card.key === engine.nameKey('B MILLS'));
  assert.deepEqual(b.classification, { country: 'Bangladesh', areas: ['Denim', 'Dokuma'] });
  assert.deepEqual(b.areas.map(item => item.name), ['Denim', 'Dokuma']);
  const a = result.cards.find(card => card.key === engine.nameKey('A KNIT'));
  // Kumaş kategorisi yoksa alan "bilinmiyor"dur: boş liste, uydurma değer yok.
  assert.deepEqual(a.classification, { country: 'India', areas: [] });
});

test('classification writes country and areas onto cards, reusing headings and skipping locked or unchanged cards', () => withStore(store => {
  const actor = { id: 'u1', name: 'User' }, other = { id: 'u2', name: 'Other' };
  const a = store.createRecord({ manufacturer: 'A KNIT', email: 'a@a.co' }, actor).record;
  const b = store.createRecord({ manufacturer: 'B MILLS', email: 'b@b.co', note: 'keep' }, actor).record;
  const c = store.createRecord({ manufacturer: 'C LOCKED', email: 'c@c.co' }, actor).record;
  store.acquireLock(c.id, other);
  const knitHeading = store.loadStore().types.find(item => item.name === 'Örme');

  const first = store.classifyRecords([
    { id: a.id, countryName: 'India', areaNames: ['KNIT'] },
    { id: b.id, countryName: 'Bangladesh', areaNames: ['Denim', 'Dokuma'] },
    { id: c.id, countryName: 'Turkey', areaNames: ['Triko'] },
    { id: 'missing', countryName: 'Peru', areaNames: [] },
  ], actor);
  assert.equal(first.summary.updated.length, 2);
  assert.deepEqual(first.summary.locked, ['C LOCKED']);
  const loaded = store.loadStore();
  const heading = (list, id) => (list.find(item => item.id === id) || {}).name;
  const savedA = loaded.records.find(item => item.id === a.id), savedB = loaded.records.find(item => item.id === b.id);
  assert.equal(heading(loaded.countries, savedA.countryId), 'India');
  assert.equal(savedA.typeId, knitHeading.id, 'KNIT mevcut "Örme" başlığına bağlanır, yeni başlık açılmaz');
  assert.deepEqual(savedB.typeIds.map(id => heading(loaded.types, id)), ['Denim', 'Dokuma']);
  assert.equal(savedB.typeId, savedB.typeIds[0]);
  assert.ok(savedB.classifiedAt, 'otomatik sınıflandırma zamanı tutulur');
  assert.equal(savedB.note, 'keep');
  assert.equal(savedB.email, 'b@b.co');
  assert.equal(loaded.types.filter(item => item.name === 'Örme').length, 1);
  assert.equal(loaded.records.find(item => item.id === c.id).countryId, '', 'başkasının düzenlediği karta dokunulmaz');

  // Aynı sonuç tekrar gelirse yazma yapılmaz (revizyon ve updatedAt değişmez).
  const revision = loaded._revision;
  const again = store.classifyRecords([{ id: a.id, countryName: 'india', areaNames: ['Örme'] }], actor);
  assert.equal(again.summary.updated.length, 0);
  assert.equal(store.loadStore()._revision, revision);

  // Siparişte kumaş kategorisi yoksa mevcut alan silinmez (bilinmiyor ≠ yok).
  store.classifyRecords([{ id: b.id, countryName: 'India', areaNames: [] }], actor);
  const afterEmpty = store.loadStore().records.find(item => item.id === b.id);
  assert.equal(heading(store.loadStore().countries, afterEmpty.countryId), 'India');
  assert.equal(afterEmpty.typeIds.length, 2);
}));

test('cards created from ASAS start with derived areas, and a heading used as a secondary area cannot be deleted', () => withStore(store => {
  const actor = { id: 'u1', name: 'User' };
  store.createFromAsas([{ manufacturer: 'D DENIM', countryName: 'Pakistan', areaNames: ['Denim', 'Woven'] }], actor);
  const loaded = store.loadStore();
  const record = loaded.records.find(item => item.manufacturer === 'D DENIM');
  assert.deepEqual(record.typeIds.map(id => loaded.types.find(item => item.id === id).name), ['Denim', 'Dokuma']);
  assert.ok(record.classifiedAt);
  const withoutWoven = loaded.types.filter(item => item.name !== 'Dokuma');
  assert.throws(() => store.replaceHeadings('type', withoutWoven, loaded._revision), /kayıt var/);
}));

test('a manual area change on an unclassified card replaces the area list', () => withStore(store => {
  const actor = { id: 'u1', name: 'User' };
  const record = store.createRecord({ manufacturer: 'E', email: 'e@e.co' }, actor).record;
  const types = store.loadStore().types;
  store.acquireLock(record.id, actor);
  const saved = store.updateRecord(record.id, { typeId: types[1].id }, actor, store.loadStore()._revision).record;
  assert.deepEqual(saved.typeIds, [types[1].id]);
  assert.equal(saved.typeId, types[1].id);
}));

test('Refresh revises card country and areas for managers; the editor no longer asks for them', () => {
  const PAGE = read('public/manufacturers.js'), EG = read('public/email-groups.js'), SERVER = read('server/server.js');
  assert.match(SERVER, /app\.post\('\/api\/email-groups\/classify', userAccess\.requirePermission\('manageBusinessRules'\)/);
  assert.match(PAGE, /async function syncClassification\(/);
  assert.match(PAGE, /api\('\/api\/email-groups\/classify'/);
  assert.match(PAGE, /\[data-mfp-refresh\][\s\S]{0,120}syncClassification\(/);
  assert.match(PAGE, /areaNames: card\.classification\.areas/);
  // Otomatik sınıflandırılan kartta ülke / alan seçimi gösterilmez ve kaydetme bunları geri yazmaz.
  assert.match(EG, /record\.classifiedAt/);
  assert.match(EG, /delete record\.countryId; delete record\.typeId;/);
  assert.match(EG, /\(record\.typeIds && record\.typeIds\.length \? record\.typeIds : \[record\.typeId\]\)/);
});
