'use strict';

/* v2026-12-08 — TR/YD Landed Avantaj'ın veritabanı (FiyatMaliyetKontrolRapor)
   Veri Yönetimi'nde görünmüyordu: kaynak kartı yalnız kayıt adını ("FOB Sonrası
   Maliyet") ve "1 modül" sayısını yazıyordu; TR/YD adı yalnız aşağıdaki ufuk
   satırında geçiyordu. Kart artık beslediği modülleri adlarıyla listeler. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/data-management.js'), 'utf8');

function harness(language) {
  const feed = (sourceId, enabled = true) => ({ sourceId, sourceName: sourceId, enabled, filterBounded: true, layer: 'source' });
  const label = (tr, en) => (language === 'en' ? en : tr);
  const model = {
    canManage: true,
    sources: [
      { id: 'mc_postfob_default', name: 'FOB Sonrası Maliyet', profileId: 'postfob-cost', profileLabel: 'Fiyat Maliyet Kontrol', status: 'ready', moduleCount: 1, connection: { server: 'F5_S41', catalog: 'FiyatMaliyetKontrolRapor' }, feedableModules: ['postfob'] },
      { id: 'asas', name: 'ASAS', profileId: 'asas-orders', profileLabel: 'ASAS', status: 'ready', moduleCount: 2, connection: { server: 's', catalog: 'ASAS' }, feedableModules: ['cp', 'orders', 'lfl'] },
      { id: 'idle', name: 'IDLE', profileId: 'asas-orders', profileLabel: 'ASAS', status: 'ready', moduleCount: 0, connection: { server: 's', catalog: 'X' }, feedableModules: ['cp'] },
    ],
    modules: [
      { id: 'cp', label: 'CP', feeds: [feed('asas')] },
      { id: 'orders', label: label('Siparişler', 'Orders'), feeds: [feed('asas')] },
      { id: 'lfl', label: 'LFL', feeds: [feed('asas', false)] },
      { id: 'postfob', label: label('FOB Sonrası Maliyet · TR/YD Landed Avantaj', 'Post-FOB Cost · TR/YD Landed Advantage'), feeds: [feed('mc_postfob_default')] },
    ],
    mergedFilters: [],
    matrix: { cells: {} },
  };
  const window = { localStorage: { getItem: () => null } };
  const context = vm.createContext({ window, appLang: language, CSS: { escape: value => value } });
  const instrumented = source.replace(/\}\)\(\);\s*$/, `
    window.testCard = { sourceCard, setup: payload => { model = payload; } };
  })();`);
  vm.runInContext(instrumented, context);
  window.testCard.setup(model);
  return { api: window.testCard, model };
}

test('Post-FOB database card names the TR/YD Landed Advantage widget it feeds (TR + EN)', () => {
  for (const language of ['tr', 'en']) {
    const { api, model } = harness(language);
    const html = api.sourceCard(model.sources[0]);
    assert.match(html, language === 'en' ? /TR\/YD Landed Advantage/ : /TR\/YD Landed Avantaj/);
    assert.match(html, /class="dmSourceMeta dmSourceFeeds"/);
  }
});

test('card lists only enabled feeds in module order; a source feeding nothing shows no feeds line', () => {
  const { api, model } = harness('tr');
  const asas = api.sourceCard(model.sources[1]);
  const line = (asas.match(/<span class="dmSourceMeta dmSourceFeeds"[^>]*>([^<]*)<\/span>/) || [])[1];
  assert.equal(line, 'CP · Siparişler');
  assert.doesNotMatch(api.sourceCard(model.sources[2]), /dmSourceFeeds/);
});
