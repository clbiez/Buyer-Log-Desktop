'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createTableSearch } = require('./helpers/bl-table-search');

// Yalnız arka plandaki rapor çizimini atla. Sepet ve düğme olayları gerçek LFL kodunu çalıştırır.
const script = fs.readFileSync(require.resolve('../public/lfl.js'), 'utf8')
  .replace('window.__lflTest={', 'render=()=>{};window.__lflTest={state,load,');

function setup() {
  const models = ['2027-10', '2027-11'].map((month, id) => ({
    id: id + 1, month, modelKod: 'Model ' + id, mag: 'MAG', mmyg: 'MMYG',
    classification: 'K1', country: 'Bangladesh', buyingGroup: 'BG', buyer: 'Buyer', quantity: 100,
  }));
  const selected = models.map(model => model.id);
  const window = {
    BLLflCalculationEngine: require('../public/lfl-calculation-engine'),
    BLCollection: { rows: () => models, selectedIds: () => selected, monthCodeFor: row => row.month, fobFor: () => ({ fob: 4 }) },
  };
  let modal;
  const document = {
    getElementById: id => id === 'lflCurrentSeason' ? { value: 'W7' } : null,
    addEventListener() {}, removeEventListener() {}, querySelectorAll: () => [],
    body: { appendChild(node) { modal = node; } },
    createElement() {
      const controls = {};
      return {
        dataset: {}, addEventListener() {}, remove() { modal = null; },
        querySelector(selector) {
          return controls[selector] ||= {
            dataset: {}, style: {}, firstElementChild: {}, setAttribute() {}, removeAttribute() {},
            addEventListener(type, handler) { this[type] = handler; },
          };
        },
      };
    },
  };
  vm.runInNewContext(script, {
    window, document, BLTableSearch: createTableSearch(), BLBusinessRules: require('../public/business-rules'),
    localStorage: { getItem() {}, setItem() {} }, console, setTimeout, clearTimeout,
    fetch: async () => { throw Error('offline'); },
  });
  const api = window.__lflTest;
  const rows = [{ ...models[0], season: 'W7', inStoreMonth: '2027-10' }];
  api.setPeriodStateForTest({ rows, currentMonths: ['2027-10'] });
  const control = selector => modal.querySelector(selector);
  api.openTrialPanel({ seedIds: selected });
  assert.equal(control('#lflTrialDraftList').dataset.view, 'outside');
  assert.equal(control('#lflTrialApply').disabled, false);
  control('#lflTrialApply').click();
  assert.equal(api.trialActiveCount(), 2);
  api.openTrialPanel();
  return { api, control, rows, selected };
}

test('Aktif trialı kaldır tüm modelleri temizler ve Koleksiyon seçimi sepeti yeniden doldurmaz', () => {
  const { api, control, rows, selected } = setup();
  control('[data-trial-remove]').click();
  assert.equal(api.trialConfiguredCount(), 0);
  assert.equal(api.trialActiveCount(), 0);
  assert.equal(api.state.rows, rows);
  assert.deepEqual(selected, [1, 2]);
  api.openTrialPanel();
  assert.equal(control('#lflTrialApply').disabled, true);
  assert.doesNotMatch(control('#lflTrialDraftList').innerHTML, /data-trial-draft/);
  control('[data-trial-remove]').click();
  api.openTrialPanel({ seedIds: [2] });
  control('#lflTrialApply').click();
  assert.deepEqual([...api.state.trial.items.keys()], ['2']);
});

test('Kaldırma sırasında başarısız olan yenileme eski Trial satırlarını geri getirmez', async () => {
  const { api, control, rows } = setup();
  const refresh = api.load(false, { preserveOnError: true, silent: true });
  control('[data-trial-remove]').click();
  assert.equal(await refresh, false);
  assert.equal(api.state.trial.rows.length, 0);
  assert.equal(api.state.rows, rows);
});

test('Başarısız yenileme değişmeyen aktif Trial ve ASAS verisini korur', async () => {
  const { api } = setup();
  const { rows, asas, trial } = api.state;
  const trialRows = trial.rows;
  assert.equal(await api.load(false, { preserveOnError: true, silent: true }), false);
  assert.equal(api.state.asas, asas);
  assert.equal(api.state.rows, rows);
  assert.equal(api.state.trial.rows, trialRows);
  assert.equal(api.trialActiveCount(), 2);
});
