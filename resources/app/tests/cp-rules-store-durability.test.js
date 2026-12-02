'use strict';
/* Kural ve ayar kayıtlarının dayanıklılığı (kişisel CP Kuralları deposu).
   Okunamayan ya da bozuk bir kayıt varsayılanlarla EZİLMEZ; diğer kayıtlar
   yarım yazılmaz; bağımsız depodaki kurallar yine yüklenir; eski PREF_KEY
   içindeki kurallar kayıpsız taşınır.
   2026-12: CP Checklist kaldırıldı. Bu davranış önce checklist kayıtları
   (lcw.cp.rules.checklist.v1, adoptSharedChecklistDefinitions) üzerinden
   sınanıyordu; artık yalnız öncelik deposu ve tercih kaydıyla sınanır. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const Rules = require('../public/cp-rules-engine');
const PREF_KEY = 'lcw.cp.assistant.v1';
const PRIORITY_KEY = 'lcw.cp.rules.priority.v1';

function browser(saved = new Map()) {
  const storage = { getItem: k => saved.has(k) ? saved.get(k) : null, setItem: (k, v) => saved.set(k, String(v)), removeItem: k => saved.delete(k) };
  const toasts = [];
  const ctx = { console, Map, Set, WeakMap, Date, JSON, Promise, localStorage: storage,
    BLStorage: { ...storage, actualKey: k => 'user.' + k, native: storage }, BL_USER_CONTEXT: { id: 'buyer' },
    BLOrderDecisionEngine: require('../public/order-decision-engine'),
    BLCpRulesEngine: Rules,
    BLCpReadinessEngine: { analyzeOrder: row => row, summarizeAnalyses: orders => ({ orders }), recount: model => model },
    BLCpDecisionRuntime: require('../public/cp-decision-runtime'),
    appLang: 'en',
    document: { documentElement: { lang: 'en' }, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null },
    setTimeout: () => 0, clearTimeout: () => {},
    CustomEvent: class { constructor(type, props) { this.type = type; Object.assign(this, props); } },
    addEventListener: () => {}, dispatchEvent: () => {}, showToast: message => toasts.push(message),
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/cp-overview-assistant.js'), 'utf8'), ctx);
  return { ctx, saved, toasts, assistant: ctx.BLCpAssistant };
}
const priorityRule = id => Rules.normalizeRule({ id, kind: 'priority', target: 'WATCH', name: id, conditions: [{ field: '@qty', operator: 'gt', value: 0 }] });

test('unreadable preferences and rules cannot be replaced by defaults or partially overwritten', () => {
  for (const [damagedKey, otherKey] of [[PREF_KEY, PRIORITY_KEY], [PRIORITY_KEY, PREF_KEY]]) {
    const saved = new Map([[damagedKey, 'BROKEN']]);
    const b = browser(saved);
    assert.throws(() => b.assistant.addPriorityTag({ tr: 'Demo' }), /Okunamayan|unreadable/);
    assert.equal(saved.get(damagedKey), 'BROKEN');
    assert.equal(saved.has(otherKey), false, 'preflight must prevent partial overwrites');
    assert.ok(b.toasts.some(message => /unreadable/.test(message)), 'the user is told why the save was refused');
  }
});

test('independent priority rules still load when preferences are damaged', () => {
  const rule = priorityRule('kept');
  const b = browser(new Map([[PREF_KEY, 'BROKEN'], [PRIORITY_KEY, JSON.stringify({ version: 2, rules: [rule], deletedRuleIds: [] })]]));
  assert.ok(b.assistant._state.rules.some(r => r.id === 'kept'));
});

test('malformed rule metadata is preserved rather than replaced with defaults', () => {
  for (const damagedKey of [PREF_KEY, PRIORITY_KEY]) {
    const raw = JSON.stringify({ rules: [priorityRule('custom')], deletedRuleIds: 123 });
    const saved = new Map([[damagedKey, raw]]);
    const b = browser(saved);
    assert.throws(() => b.assistant.addPriorityTag({ tr: 'Demo' }), /Okunamayan|unreadable/);
    assert.equal(saved.get(damagedKey), raw);
  }
});

test('legacy rules in the preference record migrate to the priority store without loss', () => {
  const legacy = JSON.stringify({ rules: [priorityRule('legacy')], deletedRuleIds: [] });
  const saved = new Map([[PREF_KEY, legacy]]);
  const b = browser(saved);
  assert.ok(b.assistant._state.rules.some(r => r.id === 'legacy'));
  const migrated = JSON.parse(saved.get(PRIORITY_KEY));
  assert.deepEqual(migrated.rules.map(r => r.id), ['legacy']);
  assert.equal(JSON.parse(saved.get(PREF_KEY)).rules, undefined, 'the source is cleared only after the rule store was written');
});

test('failed rule migration retains the legacy source for the next start', () => {
  const legacy = JSON.stringify({ rules: [priorityRule('legacy')] });
  const saved = new Map([[PREF_KEY, legacy]]);
  const set = saved.set.bind(saved);
  saved.set = (k, v) => { if (k === PRIORITY_KEY) throw Error('storage full'); return set(k, v); };
  const b = browser(saved);
  assert.ok(b.assistant._state.rules.some(r => r.id === 'legacy'));
  assert.equal(saved.get(PREF_KEY), legacy, 'failed migration must keep its source');
  assert.ok(browser(saved).assistant._state.rules.some(r => r.id === 'legacy'));
});
