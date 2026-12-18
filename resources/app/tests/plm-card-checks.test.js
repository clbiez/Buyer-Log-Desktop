'use strict';
/* PLM model kartındaki "Ürün kartı hazırlığı" ve "BOM kontrolü" bölümleri
   (public/plm-card-checks.js). DOM'suz: render HTML metni, bind sahte kökle;
   ağ yalnız sahte fetch. Sentetik veri. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

function load(t) {
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    delete global.BLPlmCardChecks;
    delete global.BLPlmProductCardReadiness;
    delete global.appLang;
  });
  delete global.BLPlmCardChecks;
  delete require.cache[require.resolve('../public/plm-card-checks')];
  global.BLPlmProductCardReadiness = require('../public/plm-product-card-readiness');
  return require('../public/plm-card-checks');
}
const card = (extra = {}) => ({
  plmCode: '400001', styleId: 900001,
  general: { workflowStatusName: '2-Fixture', mainMaterialId: 1, rfIdTrimId: 50, rfIdTypeId: 3, productMainDefinitionId: 12 },
  model: { isSet: false }, other: { ceSignId: 1 }, size: { blockFitId: 9 }, fmh: { ipStateId: 4 }, errors: {},
  license: { status: 'unlicensed' },
  ...extra,
});
const flush = () => new Promise(resolve => setImmediate(resolve));
function fakeFetch(payloads) {
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    const payload = payloads.shift();
    return { ok: payload.ok !== false, status: payload.ok === false ? 409 : 200, json: async () => payload };
  };
  return calls;
}
const root = button => ({ querySelector: selector => (selector === '[data-card-bom-detail]' ? button : null) });

test('readiness is shown before stage 5 from card data alone; hidden from stage 5 on', t => {
  const checks = load(t);
  fakeFetch([]);
  const html = checks.render({ card: card() });
  assert.match(html, /data-card-readiness/);
  assert.match(html, /Ürün kartı hazırlığı/);
  assert.match(html, /rfIdTrimId|RFID Trim|washInformationId|Wash/i);
  const late = checks.render({ card: card({ general: { workflowStatusName: '5-Approved / Create Product Card' } }) });
  assert.doesNotMatch(late, /data-card-readiness/);
  assert.match(late, /data-card-bom-check/, 'BOM kontrolü aşamadan bağımsız');
});

test('opening the card runs the local BOM check only: no detail, no style id, the card general is sent', async t => {
  const checks = load(t);
  const calls = fakeFetch([{ ok: true, phase: 'local', storedAt: '2026-12-01T10:00:00.000Z', result: { findings: [
    { rule: 'Y8', kind: 'rfid-trim-missing', severity: 'error', part: '' },
    { rule: 'bom', kind: 'fabric-fields-unread', severity: 'unverified', part: '' },
    { rule: 'library', kind: 'detail-unread', severity: 'unverified', part: '', componentId: '1' },
  ], errors: 1, warnings: 0, unverified: 2 } }]);
  const state = { card: card() };
  let renders = 0;
  checks.render(state);
  checks.bind(state, root(null), () => { renders += 1; });
  checks.bind(state, root(null), () => { renders += 1; });
  await flush(); await flush();
  assert.equal(calls.length, 1, 'yerel kontrol bir kez');
  assert.equal(calls[0].url, '/api/plm/bom-check');
  assert.equal(calls[0].body.detail, undefined);
  assert.equal(calls[0].body.styleId, undefined);
  assert.deepEqual([calls[0].body.general.rfIdTrimId, calls[0].body.general.isSet], [50, false]);
  assert.equal(renders, 1);
  const html = checks.render(state);
  assert.match(html, /RFID trimi BOM&#39;un Trim satırlarında yok|RFID trimi BOM'un Trim satırlarında yok/);
  assert.match(html, /PLM&#39;e istek gönderilmedi|PLM'e istek gönderilmedi/);
  assert.match(html, /1 kumaş\/baskı kaydı okunmadı/);
  global.appLang = 'en';
  assert.match(checks.render(state), /No PLM request was sent/);
});

test('the detailed check reads this style only, on request, and shows the PLM read', async t => {
  const checks = load(t);
  const calls = fakeFetch([
    { ok: true, phase: 'local', result: { findings: [], errors: 0, warnings: 0, unverified: 0 } },
    { ok: true, phase: 'detail', readAt: '2026-12-17T12:00:00.000Z', library: { requested: 3, read: 3 }, result: { findings: [{ rule: 'Y4', kind: 'composition-total', severity: 'error', part: '', actual: 90, componentCode: 'F-1' }], errors: 1, warnings: 0, unverified: 0 } },
    { ok: false, code: 'CORENECTUM_API_TOKEN_INVALID' },
  ]);
  const state = { card: card() };
  const button = {};
  checks.render(state);
  checks.bind(state, root(button), () => {});
  await flush(); await flush();
  checks.bind(state, root(button), () => {});
  await button.onclick();
  assert.deepEqual(calls[1].body, { plmCode: '400001', styleId: 900001, detail: true, language: 'tr' });
  const html = checks.render(state);
  assert.match(html, /toplamı %100 değil \(%90\)/);
  assert.match(html, /yalnız bu model · 3\/3 kütüphane kaydı/);
  checks.bind(state, root(button), () => {});
  await button.onclick();
  const failed = checks.render(state);
  assert.match(failed, /CORENECTUM_API_TOKEN_INVALID/);
  assert.match(failed, /toplamı %100 değil/, 'önceki sonuç hata sırasında korunur');
});

test('a refreshed card restarts the checks; a result for the old card is dropped', async t => {
  const checks = load(t);
  fakeFetch([{ ok: true, phase: 'local', result: { findings: [{ rule: 'Y8', kind: 'rfid-trim-missing', severity: 'error', part: '' }], errors: 1, warnings: 0, unverified: 0 } }]);
  const state = { card: card() };
  checks.render(state);
  checks.bind(state, root(null), () => {});
  state.card = card({ plmCode: '400001' });
  checks.render(state);
  await flush(); await flush();
  assert.equal(state.checks.bom.status, 'idle', 'eski kartın sonucu yeni karta yazılmaz');
});

test('every finding the engine can produce has Turkish and English text', t => {
  const checks = load(t);
  const engine = read('public/plm-bom-control-engine.js');
  const kinds = new Set([...engine.matchAll(/finding\('([\w]+)', '([\w-]+)'/g)].map(match => match[1] + ':' + match[2]));
  assert.ok(kinds.size >= 15);
  const special = new Set(['library:detail-unread', 'bom:unread']);
  for (const key of kinds) {
    if (special.has(key)) continue;
    const pair = checks.FINDING_TEXT[key];
    assert.ok(pair && pair.tr && pair.en && pair.tr !== pair.en, 'metin yok: ' + key);
  }
  for (const pair of Object.values(checks.FINDING_TEXT)) {
    assert.equal((pair.tr.match(/\{\w+\}/g) || []).join(), (pair.en.match(/\{\w+\}/g) || []).join());
  }
});

test('wiring: lazy with the PLM card, single endpoint, read-only, shared motion API', () => {
  const perf = read('public/perf-runtime.js');
  assert.match(perf, /plmStyleCard:\['plm-card-engine\.js\?rev=1','plm-product-card-readiness\.js\?rev=1','plm-card-checks\.js\?rev=1','plm-style-card\.js\?rev=3'\]/);
  const html = read('public/index.html');
  assert.doesNotMatch(html, /plm-card-checks\.js|plm-product-card-readiness\.js/, 'kartla birlikte lazy yüklenir');
  const card = read('public/plm-style-card.js');
  assert.match(card, /checks\(\)\?\.render\?\.\(state\)/);
  assert.match(card, /checks\(\)\?\.bind\?\.\(state, handle\.body,/);
  const source = read('public/plm-card-checks.js');
  const urls = [...source.matchAll(/['"`](\/api\/[^'"`?]+)/g)].map(match => match[1]);
  assert.deepEqual([...new Set(urls)], ['/api/plm/bom-check']);
  assert.doesNotMatch(source, /lcwai|\/api\/plm-sync|method: 'PUT'|method: 'DELETE'/i);
  assert.match(source, /BLMotionPlus\.play\('card'/);
});
