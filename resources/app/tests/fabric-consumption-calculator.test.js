'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('Fabric Consumption follows License Cards in every Tools list and in Data Management', () => {
  const html = read('public/index.html');
  for (const menu of ['cpToolsMenu', 'ordersToolsMenu', 'kolToolsMenu']) {
    const start = html.indexOf(`id="${menu}"`);
    const end = html.indexOf('</div>', start);
    const lines = html.slice(start, end).split('\n').filter(line => /<button/.test(line));
    const royalty = lines.findIndex(line => line.includes('data-license-royalty'));
    assert.ok(royalty >= 0, menu);
    assert.match(lines[royalty + 1] || '', /data-fabric-consumption[^>]*>.*data-i18n-tr="Sarfiyat Hesaplama" data-i18n-en="Fabric Consumption"/, menu);
  }
  assert.match(html, /<template data-bl-style="fabric-consumption-calculator\.css"/);
  const dm = read('public/data-management.js');
  const ids = [...dm.matchAll(/\{ id: '(mbExFactory|licenseFob|royalty|fabricConsumption)'/g)].map(match => match[1]);
  assert.deepEqual(ids, ['mbExFactory', 'licenseFob', 'royalty', 'fabricConsumption']);
});

test('the calculator loads lazily: engine before view, style only with the feature', () => {
  const perf = read('public/perf-runtime.js');
  assert.match(perf, /fabricConsumptionCalculator:\['fabric-consumption-engine\.js','fabric-consumption-calculator\.js'\]/);
  assert.match(perf, /fabricConsumptionCalculator:\['fabric-consumption-calculator\.css'\]/);
  const html = read('public/index.html');
  assert.doesNotMatch(html, /<script[^>]+fabric-consumption/, 'no eager script tag');
  const main = read('public/app-main.js');
  assert.match(main, /await window\.BLPerf\.ensureFeature\('fabricConsumptionCalculator'\);\s*window\.BLFabricConsumptionCalculator\.open\(\{models,opener\}\)/);
  assert.match(main, /window\.BLFabricConsumptionCalculator\?\.refreshLanguage\(\);/);
});

test('selected models come from canonical plmId/modelName bindings, one window per PLM ID', () => {
  const main = read('public/app-main.js');
  const start = main.indexOf('function fabricConsumptionSelectedModels(){');
  const body = main.slice(start, main.indexOf('async function openFabricConsumptionCalculator', start));
  assert.match(body, /value\(row,module,'plmId'\)/);
  assert.match(body, /value\(row,module,'modelName'\)/);
  assert.match(body, /kolValidSelectedRows\(\)/);
  assert.match(body, /selectedCpRowsForAction\(\)/);
  assert.match(body, /seen\.has\(plmId\)/);
});

test('the calculator never stores calculations and reads PLM only through the read-only route', () => {
  const view = read('public/fabric-consumption-calculator.js');
  assert.doesNotMatch(view, /localStorage|sessionStorage|indexedDB|method:\s*'(PUT|PATCH|DELETE)'/);
  const fetches = [...view.matchAll(/fetch\('([^']+)'/g)].map(match => match[1]);
  assert.deepEqual(fetches, ['/api/fabric-consumption/plm-inputs']);
  assert.match(view, /plmKey\(calc\.plmId\)/, 'an Excel chart of another model is refused');
  assert.match(view, /window\.BLMotionPlus\?\.play\('overlay', panel\)/);
  const css = read('public/fabric-consumption-calculator.css');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'colours come from design tokens');
  const shared = read('public/ui-components.css');
  assert.match(shared, /:is\(\.lcFloatingFob,\.mbCalc,\.fccCalc,\.fccDock\)\{z-index:var\(--ui-z-popover\)/);
});
