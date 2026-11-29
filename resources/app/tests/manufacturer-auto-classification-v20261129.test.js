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

test('buyer groups collapse to one production area; sub-groups follow their area, others stay as written', () => {
  for (const value of ['ORME', 'ORME ALT', 'ORME BASIC', 'Örme', 'knit']) assert.equal(engine.productionArea(value), 'Örme');
  for (const value of ['DOKUMA ALT', 'DOKUMA UST', 'Dokuma', 'WOVEN']) assert.equal(engine.productionArea(value), 'Dokuma');
  for (const value of ['TRIKO', 'Triko', 'Flat Knit', 'FLAT KNIT TOP']) assert.equal(engine.productionArea(value), 'Triko');
  for (const value of ['DENIM', 'Denim', 'KOT']) assert.equal(engine.productionArea(value), 'Denim');
  // Üretim alanına karşılık gelmeyen buyer gruplar uydurulmaz, yazıldığı gibi kalır.
  assert.equal(engine.productionArea('LISANS'), 'LISANS');
  assert.equal(engine.productionArea('TAKIM'), 'TAKIM');
  assert.equal(engine.productionArea('ORMEX'), 'ORMEX', 'yalnız tam kelime öneki eşleşir');
  assert.equal(engine.productionArea(''), '');
  assert.equal(engine.productionAreaKey('ORME ALT'), engine.productionAreaKey('Örme'));
  assert.notEqual(engine.productionAreaKey('Denim'), engine.productionAreaKey('Dokuma'));
});

test('cards take every production area from the Buyer Group, never from the fabric category', () => {
  const rows = [
    row({ Manufacturer: 'B MILLS', Country: 'Bangladesh', 'Buyer Grup (TR)': 'DOKUMA UST', 'Kumaş Kategorisi': 'Örme', 'Order Quantity': 3000 }),
    row({ Manufacturer: 'B MILLS', Country: 'Bangladesh', 'Buyer Grup (TR)': 'DENIM', 'Kumaş Kategorisi': 'Örme', 'Order Quantity': 5000, 'Order Code': 'O2' }),
    row({ Manufacturer: 'B MILLS', Country: 'India', 'Buying Group': 'DOKUMA ALT', 'Order Quantity': 1000, 'Order Code': 'O3' }),
    row({ Manufacturer: 'A KNIT', Country: 'India', 'Kumaş Kategorisi': 'Örme', 'Order Quantity': 800, 'Order Code': 'O4' }),
  ];
  const result = engine.buildCards(rows, [], { today: '2026-11-29' });
  const b = result.cards.find(card => card.key === engine.nameKey('B MILLS'));
  assert.deepEqual(b.classification, { country: 'Bangladesh', areas: ['Denim', 'Dokuma'] });
  assert.deepEqual(b.areas.map(item => item.name), ['Denim', 'Dokuma']);
  assert.equal(b.areas.find(item => item.name === 'Dokuma').qty, 4000, 'alt gruplar (DOKUMA UST + ALT) tek alanda toplanır');
  const a = result.cards.find(card => card.key === engine.nameKey('A KNIT'));
  // Buyer grup yoksa alan boştur; kumaş kategorisine düşülmez.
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

  // Kullanıcı kararı: değer yalnız database'den gelir. Siparişte kumaş
  // kategorisi yoksa alan boşalır; kullanılmayan başlık kalmaz.
  store.classifyRecords([{ id: b.id, countryName: 'India', areaNames: [] }], actor);
  const afterEmpty = store.loadStore();
  const emptied = afterEmpty.records.find(item => item.id === b.id);
  assert.equal(heading(afterEmpty.countries, emptied.countryId), 'India');
  assert.deepEqual(emptied.typeIds, []);
  assert.equal(emptied.typeId, '');
  assert.ok(!afterEmpty.countries.some(item => item.name === 'Bangladesh'), 'kullanılmayan ülke başlığı silinir');
  assert.ok(!afterEmpty.types.some(item => item.name === 'Denim'), 'kullanılmayan alan başlığı silinir');
}));

test('Refresh never touches a manually defined manufacturer; database-known manufacturers take database values', () => withStore(store => {
  // Kullanıcı kararı: "Sisteme manuel tanımlanmış bir üretici varsa bunu silmesin."
  const actor = { id: 'u1', name: 'User' };
  const seen = store.createRecord({ manufacturer: 'SEEN', email: 's@s.co' }, actor).record;
  const derivedElsewhere = store.createRecord({ manufacturer: 'OTHER SCOPE', email: 'o@o.co' }, actor).record;
  store.classifyRecords([{ id: derivedElsewhere.id, countryName: 'Egypt', areaNames: ['Örme'] }], actor);
  const before = store.loadStore();
  const manualCountry = { id: 'h-manual', name: 'Hindistan', order: before.countries.length };
  const manualType = { id: 'h-manual-type', name: 'Triko', order: before.types.length };
  store.replaceHeadings('country', [...before.countries, manualCountry], before._revision);
  store.replaceHeadings('type', [...store.loadStore().types, manualType], store.loadStore()._revision);
  const manual = store.createRecord({ manufacturer: 'MANUAL ONLY', email: 'm@m.co', countryId: manualCountry.id, typeId: manualType.id }, actor).record;
  // Database'in tanıdığı üreticiye eskiden elle girilmiş değer.
  store.saveStore(current => ({ ...current, records: current.records.map(item => (item.id === seen.id ? { ...item, countryId: manualCountry.id, typeId: manualType.id } : item)) }), null);

  store.classifyRecords([{ id: seen.id, countryName: 'India', areaNames: ['Denim'] }], actor);
  const loaded = store.loadStore();
  const heading = (list, id) => (list.find(item => item.id === id) || {}).name;
  const byId = id => loaded.records.find(item => item.id === id);
  assert.equal(heading(loaded.countries, byId(seen.id).countryId), 'India');
  assert.deepEqual(byId(seen.id).typeIds.map(id => heading(loaded.types, id)), ['Denim']);
  assert.ok(byId(manual.id), 'elle tanımlanmış üretici silinmez');
  assert.equal(heading(loaded.countries, byId(manual.id).countryId), 'Hindistan', 'elle tanımlanmış üreticinin ülkesi korunur');
  assert.deepEqual(byId(manual.id).typeIds.map(id => heading(loaded.types, id)), ['Triko']);
  assert.equal(byId(manual.id).classifiedAt, '');
  assert.equal(heading(loaded.countries, byId(derivedElsewhere.id).countryId), 'Egypt', 'başka kullanıcının database sonucu korunur');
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

test('country and area are entered by hand only while the database does not know the manufacturer', () => withStore(store => {
  const actor = { id: 'u1', name: 'User' };
  const types = store.loadStore().types;
  // Elle tanımlanan üretici: ülke / alan elle girilebilir; database kökeni iddia edilemez.
  const record = store.createRecord({ manufacturer: 'E', email: 'e@e.co', typeId: types[1].id, classifiedAt: '2026-01-01' }, actor).record;
  assert.equal(record.typeId, types[1].id); assert.equal(record.classifiedAt, '');
  store.acquireLock(record.id, actor);
  const edited = store.updateRecord(record.id, { typeId: types[2].id, note: 'n' }, actor, store.loadStore()._revision).record;
  assert.deepEqual(edited.typeIds, [types[2].id]); assert.equal(edited.note, 'n');
  // Database tanıdıktan sonra elle değişiklik kabul edilmez.
  store.classifyRecords([{ id: record.id, countryName: 'India', areaNames: ['Denim'] }], actor);
  const classified = store.loadStore().records.find(item => item.id === record.id);
  store.acquireLock(record.id, actor);
  const kept = store.updateRecord(record.id, { typeId: types[0].id, countryId: '', note: 'x' }, actor, store.loadStore()._revision).record;
  assert.deepEqual(kept.typeIds, classified.typeIds); assert.equal(kept.countryId, classified.countryId); assert.equal(kept.note, 'x');
}));

test('Refresh revises card country and areas for managers; the editor no longer asks for them', () => {
  const PAGE = read('public/manufacturers.js'), EG = read('public/email-groups.js'), SERVER = read('server/server.js');
  assert.match(SERVER, /app\.post\('\/api\/email-groups\/classify', userAccess\.requirePermission\('manageBusinessRules'\)/);
  assert.match(PAGE, /async function syncClassification\(/);
  assert.match(PAGE, /api\('\/api\/email-groups\/classify'/);
  assert.match(PAGE, /\[data-mfp-refresh\][\s\S]{0,120}syncClassification\(/);
  assert.match(PAGE, /areaNames: card\.classification\.areas/);
  // Database'in tanıdığı kartta seçim yoktur ve kaydetme bunları göndermez;
  // elle tanımlanan üreticide seçim açıktır.
  assert.match(EG, /draft\.classifiedAt \? `<div class="egField egFieldWide">/);
  assert.match(EG, /data-eg-input="countryId"/);
  assert.match(EG, /if \(record\.classifiedAt\) \{ delete record\.countryId; delete record\.typeId; \}/);
  assert.match(EG, /\(record\.typeIds && record\.typeIds\.length \? record\.typeIds : \[record\.typeId\]\)/);
});
