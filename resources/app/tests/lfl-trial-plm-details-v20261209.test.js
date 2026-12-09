'use strict';

/* LFL Trial modelleri görsel ve PLM Kumaş / Artwork detayını ASAS satırlarıyla
   aynı kimlikten alır. Kök neden: Trial satırı Koleksiyon modelinin PLM ID ve
   renk kodunu taşımıyordu; görsel eşleşmesi ve PLM detayı (yalnız ASAS satırları
   için gelen meta.plmDetails) bu yüzden boş kalıyordu. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const rules = require('../public/business-rules');
const { createTableSearch } = require('./helpers/bl-table-search');

const LFL = fs.readFileSync(path.join(__dirname, '..', 'public', 'lfl.js'), 'utf8');

function loadApi(fetchImpl) {
  const window = {
    classifyDtrByManufacturer() { return 'DTR'; }, isNonDtrManufacturer() { return false; },
    BLLflCalculationEngine: require('../public/lfl-calculation-engine'),
    BLCollection: {
      fobFor() { return { fob: 4, source: 'fob', base: 4, royalty: 0, hologram: 0 }; },
      monthCodeFor() { return '2027-04'; }, quantityFor() { return 500; },
      imageFor(row) { return row.plmId ? '' : `/api/collection-images/${row.imgRef}`; },
    },
  };
  const context = {
    BLTableSearch: createTableSearch(), BLBusinessRules: rules, window,
    document: { getElementById() { return null; }, querySelectorAll() { return []; }, addEventListener() {} },
    localStorage: { getItem() { return null; }, setItem() {} },
    console, setTimeout, clearTimeout,
  };
  if (fetchImpl) context.fetch = fetchImpl;
  vm.runInNewContext(LFL, context, { filename: 'public/lfl.js' });
  return window.__lflTest;
}
const scope = { season: 'W7', months: ['2027-04'], filters: {} };
const model = { id: 'trial-1', plmId: '00214233', modelKod: 'NBA-11-YD', colourCode: 'K01', colour: 'SİYAH', mag: 'CU4E', mmyg: 'CUW4', urunTipi: 'K1', country: 'Bangladesh', buyingGroup: 'LİSANS', buyer: 'BUYER', quantity: 500 };

test('Trial satırı Koleksiyon modelinin PLM ID ve renk kimliğini taşır (görsel eşleşmesi)', () => {
  const api = loadApi();
  const built = api.trialRowFrom(api.trialDraftFromModel(model, scope, null), scope);
  assert.ok(built.row, JSON.stringify(built.missing));
  assert.equal(built.row.plmId, '00214233');
  assert.equal(built.row.colourCode, 'K01');
  assert.equal(built.row.colour, 'SİYAH');
});

test('Trial PLM Kumaş / Artwork kalıcı PLM deposundan bir kez okunur ve satıra yazılır', async () => {
  const calls = [];
  const api = loadApi(async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, json: async () => ({ entries: { 214233: { plmFabric: 'Three Thread Brushed 260 gsm', plmArtwork: 'Baskı', plmArtworkEn: 'Print', kumasTipi: '3 İplik' } } }) };
  });
  const draft = api.trialDraftFromModel(model, scope, null);
  const before = api.trialRowFrom(draft, scope).row;
  assert.ok(!before.plmFabric || /^\(boş/i.test(before.plmFabric), `detay gelmeden boş: ${before.plmFabric}`);
  await api.loadTrialPlmDetails([before]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/plm-model-details/batch');
  assert.deepEqual(calls[0].body.plmIds, ['214233']);
  const after = api.trialRowFrom(draft, scope).row;
  assert.equal(after.plmFabric, 'Three Thread Brushed 260 gsm');
  assert.equal(after.plmArtwork, 'Baskı');
  assert.equal(after.plmArtworkEn, 'Print');
  assert.equal(after.kumasTipi, '3 İplik');
  assert.equal(after.fabricInfoSource, 'PLM');
  await api.loadTrialPlmDetails([after]);
  assert.equal(calls.length, 1, 'aynı PLM ID tekrar istenmez');
});

test('PLM ID\'siz Trial modeli görseli Koleksiyon hücresindeki kaynaktan alır', () => {
  const api = loadApi();
  const noPlm = { ...model, id: 'trial-2', plmId: '', imgRef: 'kol-77.jpg' };
  const row = api.trialRowFrom(api.trialDraftFromModel(noPlm, scope, null), scope).row;
  assert.equal(row.trialImage, '/api/collection-images/kol-77.jpg');
  // Görsel hücresi: kanonik eşleşme yoksa Trial satırı Koleksiyon görselini kullanır.
  assert.match(LFL, /if\(!match\?\.source&&row&&row\.isTrial&&row\.trialImage\)match=\{\.\.\.match,source:row\.trialImage\};/);
  const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
  assert.match(APP, /imageFor\(row\)\{ const source=kolCollectionProjectionSource\(row\); return overviewCollectionSummaryImage\(source\); \},/);
});
