'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/data-management.js'), 'utf8');

function harness(language = 'tr', canManage = true) {
  const sources = ['asas', 'ias', 'intake'].map(id => ({ id, name: id.toUpperCase(), revision: id + '-revision' }));
  const modules = ['cp', 'orders', 'backlog', 'lfl', 'priceanalysis', 'intake'].map(id => ({
    id, label: id.toUpperCase(), feeds: (id === 'intake' ? ['intake'] : ['asas', 'ias']).map(sourceId => ({
      sourceId, sourceName: sourceId.toUpperCase(), sourceRole: sourceId === 'ias' ? 'antrepo' : sourceId,
      enabled: true, locked: !(sourceId === 'ias' && id === 'orders'), filterBounded: true,
      filterName: id === 'cp' ? 'CP demo' : id === 'intake' ? 'Intake demo' : 'Shared demo', layer: 'source',
      linked: !['cp', 'intake'].includes(id), definition: {},
    })),
  }));
  const model = { canManage, sources, modules, mergedFilters: [], matrix: { cells: {} } };
  for (const module of modules) for (const source of sources) model.matrix.cells[`${source.id}:${module.id}`] = 'unavailable';
  const slots = Object.fromEntries(['cp', 'linked', 'intake'].map(id => [`[data-horizon-mount="${id}"]`, { id }]));
  const root = {
    querySelector: selector => slots[selector] || null,
    querySelectorAll: () => Object.values(slots),
  };
  const calls = [];
  const window = {
    localStorage: { getItem: () => null },
    BLDataFilterEditor: { open: (slot, context) => calls.push({ slot, context }) },
    loadFromServer: (...args) => { calls.push(args); return new Promise(() => {}); },
  };
  const context = vm.createContext({ window, appLang: language, CSS: { escape: value => value } });
  const instrumented = source.replace(/\}\)\(\);\s*$/, `
    window.testPanel = { horizonPanel, openFilterEditor, refreshHorizon, drawerGroup, horizonFeeds,
      setup: (payload, host) => { model = payload; root = host; } };
  })();`);
  vm.runInContext(instrumented, context);
  window.testPanel.setup(model, root);
  return { api: window.testPanel, window, model, root, calls };
}

test('one panel renders CP, shared modules and independent INTAKE / Post-FOB Cost / OAB Cube with one source chip each', () => {
  for (const language of ['tr', 'en']) {
    const { api } = harness(language);
    const html = api.horizonPanel();
    assert.deepEqual([...html.matchAll(/data-horizon-row="([^"]+)"/g)].map(match => match[1]), ['cp', 'linked', 'intake', 'postfob', 'oabcube']);
    assert.equal((html.match(/data-open-filter=/g) || []).length, 5);
    assert.match(html, language === 'en' ? /Other modules/ : /Diğer modüller/);
    assert.doesNotMatch(html, /data-refresh-horizon="intake"/);
  }
  assert.doesNotMatch(source, /data-dm-panel="modules"|data-view="|function matrixTable\(/);
});

test('INTAKE filter opens its own drawer tab even though it is sixth in the read model', () => {
  const { api, calls, root } = harness();
  // v2026-11-04 — Çekmece sekmesi INTAKE ufkunu ve onun tek kaynağını seçer.
  assert.equal(api.drawerGroup('intake').id, 'intake');
  assert.deepEqual(JSON.parse(JSON.stringify(api.horizonFeeds(api.drawerGroup('intake')).map(entry => entry.feed.sourceId))), ['intake']);
  assert.equal(api.drawerGroup('orders').id, 'linked');
  api.openFilterEditor('intake', 'intake', root.querySelector('[data-horizon-mount="intake"]'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].slot.id, 'intake');
  assert.equal(calls[0].context.moduleId, 'intake');
  assert.equal(calls[0].context.pair, null);
});

test('shared row retains optional IAS Orders connection without unlocking required feeds', () => {
  const { api, model } = harness();
  let html = api.horizonPanel();
  assert.match(html, /data-toggle="ias:orders" data-next="off"/);
  assert.doesNotMatch(html, /data-toggle="(?:asas:|ias:backlog|intake:)/);
  model.modules.find(module => module.id === 'orders').feeds.pop();
  model.matrix.cells['ias:orders'] = 'off';
  html = api.horizonPanel();
  assert.match(html, /data-toggle="ias:orders" data-next="on"/);
  assert.match(html, /data-open-filter="backlog:ias"/);
});

test('viewers can edit personal filters and see disconnected state without connection writes', () => {
  const { api, model } = harness('en', false);
  model.modules.find(module => module.id === 'intake').feeds = [];
  const html = api.horizonPanel();
  assert.match(html, /Not connected to any source/);
  assert.match(html, /data-open-filter="cp:asas"/);
  assert.doesNotMatch(html, /data-toggle=/);
});

test('CP, shared modules and standalone LFL keep their refresh targets; INTAKE stays independent', () => {
  const { api, calls, window } = harness();
  for (const id of ['cp', 'linked', 'lfl', 'intake']) api.refreshHorizon(id);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    [true, ['cp']], [true, ['orders', 'backlog', 'lfl', 'priceanalysis']], [true, ['lfl']],
  ]);
  window.BL_REFRESH_BUSY = true;
  api.refreshHorizon('cp');
  assert.equal(calls.length, 3);
  assert.match(api.horizonPanel(), /data-refresh-horizon="cp" disabled/);
});

/* v20261215 — "Düzenleme yapmak ve menüyü anlamak çocuk oyuncağı olsun."
   Kurallar uzun cümleyle değil satırın yeriyle anlatılır: Yenile yalnız bu
   ekrandan yenilenen bölümde; filtre koşul başına çiptir ve tıklanınca o
   kaynağın filtresi açılır; filtresiz widget ufku uyarı gibi görünmez. */
test('panel sections: main horizons refresh here, widgets/screens only edit filters, settings last', () => {
  for (const language of ['tr', 'en']) {
    const { api } = harness(language);
    const html = api.horizonPanel();
    const sections = [...html.matchAll(/data-horizon-section="([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(sections, ['main', 'standalone', 'settings']);
    const section = id => html.slice(html.indexOf(`data-horizon-section="${id}"`), html.indexOf('</section>', html.indexOf(`data-horizon-section="${id}"`)));
    assert.deepEqual([...section('main').matchAll(/data-horizon-row="([^"]+)"/g)].map(match => match[1]), ['cp', 'linked']);
    assert.deepEqual([...section('standalone').matchAll(/data-horizon-row="([^"]+)"/g)].map(match => match[1]), ['intake', 'postfob', 'oabcube']);
    assert.doesNotMatch(section('standalone'), /data-refresh-horizon=/);
    assert.match(section('main'), /data-source-timer="all"/);
    assert.match(section('settings'), /id="autoRefreshSelect"[\s\S]*id="sourceWatchToggle"[\s\S]*id="asasFabricControl"/);
  }
});

test('filter shows one chip per condition, OR groups separated; chip opens that source', () => {
  const { api, model } = harness('en');
  const feed = model.modules.find(module => module.id === 'cp').feeds.find(entry => entry.sourceId === 'asas');
  feed.filterParts = [['Sezon: S7, W7', 'Ürün Tanım: Kazak ve Hırka'], ['Buyer: DEMO']];
  feed.filterText = 'Sezon: S7, W7 ve Ürün Tanım: Kazak ve Hırka VEYA Buyer: DEMO';
  const html = api.horizonPanel();
  const button = html.slice(html.indexOf('data-open-filter="cp:asas"'), html.indexOf('</button>', html.indexOf('data-open-filter="cp:asas"')));
  assert.deepEqual([...button.matchAll(/<span class="dmCond">([^<]+)<\/span>/g)].map(match => match[1]),
    ['Sezon: S7, W7', 'Ürün Tanım: Kazak ve Hırka', 'Buyer: DEMO']);
  assert.equal((button.match(/class="dmCondOr">or</g) || []).length, 1);
  assert.match(button, /title="Click to edit\nSezon: S7, W7/);
  // Parçasız eski kayıt özet metni tek çip olarak gösterir.
  const intake = model.modules.find(module => module.id === 'intake').feeds[0];
  intake.filterText = 'Sezon: S7';
  // Filtre adı çiplerin önünde düz metindir.
  assert.match(api.horizonPanel(), /data-open-filter="intake:intake"[^>]*>Intake demo<span class="dmCond">Sezon: S7<\/span><\/button>/);
});

test('unbounded INTAKE warns; unbounded widget horizon is muted and explains the season choice', () => {
  const { api, model } = harness('en');
  model.modules.find(module => module.id === 'intake').feeds[0].filterBounded = false;
  model.modules.find(module => module.id === 'intake').needsFilter = true;
  model.modules.push({ id: 'postfob', label: 'POSTFOB', needsFilter: true, feeds: [{ sourceId: 'postfob', sourceName: 'Post-FOB', enabled: true, locked: true, filterBounded: false, filterName: '', layer: 'source' }] });
  const html = api.horizonPanel();
  const row = id => html.slice(html.indexOf(`data-horizon-row="${id}"`), html.indexOf('data-horizon-row=', html.indexOf(`data-horizon-row="${id}"`) + 20));
  assert.match(row('intake'), /class="dmFeedFilter isUnbounded"/);
  assert.match(row('intake'), /class="dmWarn"/);
  assert.match(row('postfob'), /class="dmFeedFilter isWidget"/);
  assert.doesNotMatch(row('postfob'), /dmWarn|isUnbounded/);
  assert.match(row('postfob'), /Without a horizon, a season is selected in the widget/);
});

test('refresh buttons say "Refresh" and keep their own tooltip after a refresh finishes', () => {
  const { api } = harness('en');
  const html = api.horizonPanel();
  const button = id => (html.match(new RegExp(`<button type="button" class="tbtn" data-refresh-horizon="${id}"[\\s\\S]*?</button>`)) || [''])[0];
  assert.match(button('cp'), /data-idle-title="Refresh CP"[\s\S]*>Refresh<\/button>/);
  assert.match(button('linked'), /data-idle-title="Refresh other modules \+ CP"[\s\S]*>Refresh<\/button>/);
  assert.match(button('lfl'), /data-idle-title="Refresh LFL only[^"]*"[\s\S]*>LFL only<\/button>/);
  // bl-refresh-finished düğmeyi kendi ipucuna döndürür; Yalnız LFL artık "Diğer modüller" ipucunu almaz.
  assert.match(source, /button\.title = button\.dataset\.idleTitle \|\| textOf\(group\.refresh\);/);
});

test('merged-filter note: dismissal survives a language switch; the note text follows the language', () => {
  const { api, window, model } = harness('en');
  model.mergedFilters = [{ sourceId: 'asas', sourceName: 'ASAS', moduleId: 'lfl', filterName: '', filterText: 'Buyer excluding: Y', filterKey: 'Buyer dışında: Y' }];
  const html = api.horizonPanel();
  assert.match(html, /data-merged-note[\s\S]*previous filter: Buyer excluding: Y/);
  // TR'de "Anladım" denmiş not (Türkçe metinle kaydedilmiş parmak izi) EN'de de gizli kalır.
  window.localStorage.getItem = () => 'asas:lfl:Buyer dışında: Y';
  assert.doesNotMatch(api.horizonPanel(), /data-merged-note/);
});

test('language switch on the open screen re-reads the summary so server-written text follows too', () => {
  assert.match(source, /function refreshLanguage\(\) \{[\s\S]*?activeTab === 'source'\) void load\(\);[\s\S]*?if \(!horizonDrawer\) return;/);
});

test('refresh setting notes do not repeat the setting name', () => {
  const APP = fs.readFileSync(path.join(__dirname, '../public/app-main.js'), 'utf8');
  const slice = (from, to) => APP.slice(APP.indexOf(from), APP.indexOf(to, APP.indexOf(from)));
  const note = slice('function autoRefreshNoteText(){', 'function renderAutoRefreshState(){');
  assert.ok(note.length > 0, 'autoRefreshNoteText must exist');
  assert.doesNotMatch(note, /Auto refresh:|Otomatik yenileme:/);
  assert.match(slice('function renderAutoRefreshState(){', "window.addEventListener('bl-refresh-finished'"), /note\.textContent=autoRefreshNoteText\(\)/);
  const watch = slice('function sourceWatchLabel(){', 'setTimeout(()=>scheduleSourceWatch');
  assert.doesNotMatch(watch, /Update when source changes:|Kaynak değişince güncelle:/);
});

test('a module running on its own personal filter inside the shared row gets its own line; the main line stays the shared filter', () => {
  const personal = (module, filterParts) => Object.assign(module.feeds.find(feed => feed.sourceId === 'asas'), {
    layer: 'personal', layerKey: 'personal', layerRemovable: true, filterName: '', filterParts, filterText: filterParts.map(group => group.join(' ve ')).join(' VEYA '),
  });
  const row = html => (html.match(/data-horizon-row="linked"[\s\S]*?(?=data-horizon-row="intake")/) || [''])[0];

  // Backlog kişisel: ana satır ortak filtre (Orders), Backlog ayrı satırda rozetle.
  const one = harness('tr');
  personal(one.model.modules.find(module => module.id === 'backlog'), [['Sezon: W27']]);
  const linked = row(one.api.horizonPanel());
  assert.match(linked, /data-open-filter="orders:asas"[^>]*>Shared demo<\/button>/);
  assert.match(linked, /<span class="dmFeedSource">ASAS · BACKLOG<\/span>\s*<button[^>]*data-open-filter="backlog:asas"[^>]*>[^]*?<span class="dmCond">Sezon: W27<\/span><\/button>\s*<button[^>]*data-clear-layer="backlog:asas"/);
  assert.equal((linked.match(/data-open-filter="[^"]+:asas"/g) || []).length, 2);

  // Temsilci (Orders) kişiselse ana satır yine ORTAK filtreyi gösterir; Orders ayrı satırdadır.
  const two = harness('tr');
  personal(two.model.modules.find(module => module.id === 'orders'), [['Sezon: W28']]);
  const linked2 = row(two.api.horizonPanel());
  assert.match(linked2, /data-open-filter="backlog:asas"[^>]*>Shared demo<\/button>/);
  assert.match(linked2, /ASAS · ORDERS<\/span>\s*<button[^>]*data-open-filter="orders:asas"[^>]*>[^]*?Sezon: W28/);
  // Tek modüllü satırda (CP) kişisel filtre doğrudan, rozetiyle gösterilir; ek satır yok.
  personal(two.model.modules.find(module => module.id === 'cp'), [['Sezon: W29']]);
  const cp = (two.api.horizonPanel().match(/data-horizon-row="cp"[\s\S]*?(?=data-horizon-row="linked")/) || [''])[0];
  assert.equal((cp.match(/data-open-filter="cp:asas"/g) || []).length, 1);
  assert.match(cp, /Sezon: W29[\s\S]*data-clear-layer="cp:asas"/);
});
