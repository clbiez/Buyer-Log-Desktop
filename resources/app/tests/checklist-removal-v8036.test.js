'use strict';

/* 8.0.36 — CP Checklist / Collection checklist sütunları / Test Raporu / Layout
   Kontrol kaldırıldı (ürün sahibi kararı, arşivsiz kalıcı silme). Bu dosya o
   kararın KALICI sözleşmelerini kilitler:
     1) dropChecklistRules: kind:'checklist' kurallar, [@checklist:…] okuyan
        öncelik kuralları (koşul, işlenen, formül) ve bunlara [@rule:] ile
        (geçişli) bağlı kurallar düşer; ilgisiz öncelik kuralları dokunulmadan kalır.
     2) normalizeRules / normalizeManagedRules / mergeWithDefaults / effectiveRules
        bunu her yükleme yolunda uygular.
     3) Sunucu kişisel tercihleri lcw.cp.checklist.* ve lcw.cp.rules.checklist.*
        kayıtlarını yüklemede düşürür ve yazımlarını reddeder.
     4) purgeRetiredModuleData yalnız sabit adları, veri kökünün DOĞRUDAN altında
        siler; bağlantıyla kök dışına çıkmaz; ilgisiz dosyalara dokunmaz.
     5) Silme yalnız runLocalDbMaintenance içinde, deneme onayından SONRA çalışır.
     6) Koleksiyon özel sütun normalizasyonu checklist:true sütunları düşürür. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-checklist-removal-'));
for (const key of ['BUYER_LOG_DATA_ROOT', 'BUYER_LOG_LOCAL_DATA_ROOT', 'BUYER_LOG_SERVER_DATA_ROOT', 'BUYER_LOG_AUTH_DATA_ROOT']) process.env[key] = root;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const APP = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(APP, file), 'utf8');
const Rules = require('../public/cp-rules-engine.js');
const { purgeRetiredModuleData, RETIRED_ENTRIES } = require('../server/lib/retired-module-data');
const { loadAppMainFunctions, extractFunction } = require('./helpers/app-main-functions');

const QTY = [{ field: '@qty', operator: 'gt', value: 0 }];
const priority = (id, extra = {}) => ({ id, kind: 'priority', target: 'WATCH', name: id, conditions: QTY, ...extra });
const ids = list => list.map(rule => rule.id);

test('dropChecklistRules drops checklist rules, @checklist readers and their transitive @rule dependents', () => {
  const unrelated = priority('unrelated', { conditions: [{ field: '@daysToLoad', operator: 'lte', value: 14 }] });
  const unrelatedChain = priority('unrelated-chain', { conditions: [{ field: '@rule:unrelated', operator: 'eq', value: 'matched' }] });
  const input = [
    { id: 'check', kind: 'checklist', name: 'Check', conditions: QTY },
    priority('cond', { conditions: [{ field: '@checklist:pps', operator: 'in', value: ['open'] }] }),
    priority('right-operand', { conditions: [{ field: '@qty', operator: 'eq', right: { type: 'field', field: '@checklist:pps' } }] }),
    priority('offset-operand', { conditions: [{ left: { type: 'field', field: '@daysToLoad', offsetField: '@checklist:gs' }, operator: 'lte', value: 0 }] }),
    priority('formula', { mode: 'formula', formula: '=AND([@qty]>0,[@checklist:fabric]="rejected")' }),
    priority('depends-on-check', { conditions: [{ field: '@rule:check', operator: 'eq', value: 'matched' }] }),
    priority('depends-on-formula', { mode: 'formula', formula: '=[@rule:formula]="matched"' }),
    priority('second-hop', { conditions: [{ field: '@rule:depends-on-check', operator: 'eq', value: 'notMatched' }] }),
    unrelated,
    unrelatedChain,
  ];
  const snapshot = JSON.stringify(input);
  const result = Rules.dropChecklistRules(input);
  assert.deepEqual(ids(result.rules), ['unrelated', 'unrelated-chain']);
  assert.equal(result.rules[0], unrelated, 'unrelated rules are returned untouched (same object)');
  assert.equal(result.rules[1], unrelatedChain);
  assert.deepEqual(result.removedIds.sort(), ['check', 'cond', 'depends-on-check', 'depends-on-formula', 'formula', 'offset-operand', 'right-operand', 'second-hop']);
  assert.equal(JSON.stringify(input), snapshot, 'input list is not mutated');

  const clean = [unrelated, unrelatedChain];
  const untouched = Rules.dropChecklistRules(clean);
  assert.equal(untouched.rules, clean, 'nothing to drop: the same list is returned');
  assert.deepEqual(untouched.removedIds, []);

  // Seed ids (removed elsewhere, e.g. in the Moderator release) also cascade.
  const seeded = Rules.dropChecklistRules([priority('reads-seed', { conditions: [{ field: '@rule:gone', operator: 'eq', value: 'matched' }] }), unrelated], ['gone']);
  assert.deepEqual(ids(seeded.rules), ['unrelated']);
  assert.deepEqual(seeded.removedIds, ['reads-seed']);
});

test('normalizeRules, mergeWithDefaults, normalizeManagedRules and effectiveRules apply the checklist drop', () => {
  const personal = [
    { id: 'old-check', kind: 'checklist', name: 'Old check', conditions: QTY },
    priority('reads-check', { conditions: [{ field: '@checklist:old-check', operator: 'eq', value: 'open' }] }),
    priority('own'),
    priority('reads-managed-check', { conditions: [{ field: '@rule:mod-check', operator: 'eq', value: 'matched' }] }),
  ];
  assert.deepEqual(ids(Rules.normalizeRules(personal)), ['own', 'reads-managed-check']);
  assert.deepEqual(ids(Rules.mergeWithDefaults(personal)), ['own', 'reads-managed-check']);
  assert.ok(Rules.normalizeRules(personal).every(rule => rule.kind === 'priority'));

  const managed = Rules.normalizeManagedRules({
    revision: 3,
    rules: [{ id: 'mod-check', kind: 'checklist', name: 'Hologram', conditions: QTY }, priority('mod-priority', { target: 'ACTION_TODAY' })],
    deletedRuleIds: [],
    checklistStatuses: [{ id: 'custom:lab', tr: 'Lab', en: 'Lab' }],
  });
  assert.deepEqual(ids(managed.rules), ['mod-priority']);
  assert.equal(managed.rules[0].managed, true);
  assert.deepEqual(managed.retiredRuleIds, ['mod-check']);
  assert.ok(!Object.keys(managed).includes('retiredRuleIds'), 'retired ids are not part of the persisted schema');
  assert.ok(!Object.keys(managed).includes('checklistStatuses'), 'retired checklist statuses are not kept');

  // A personal rule depending on a checklist rule dropped from the Moderator release also drops.
  assert.deepEqual(ids(Rules.effectiveRules(personal, [], managed)), ['own', 'mod-priority']);
  // The retired ids survive a re-normalization of an already normalized release.
  assert.deepEqual(ids(Rules.effectiveRules(personal, [], { ...managed, retiredRuleIds: managed.retiredRuleIds })), ['own', 'mod-priority']);
});

test('server preferences drop retired checklist entries on load and reject writes to them', () => {
  const prefs = require('../server/lib/user-preferences');
  const userId = 'removal-user';
  for (const key of ['lcw.cp.checklist.v1', 'lcw.cp.checklist.custom-statuses.v1', 'lcw.cp.rules.checklist.v1']) {
    assert.equal(prefs.isSyncedKey(key), false, key);
    assert.equal(prefs.categoryForKey(key), null, key);
  }
  assert.equal(prefs.isSyncedKey('lcw.cp.rules.priority.v1'), true, 'priority rules stay synced');
  assert.equal(prefs.categoryForKey('lcw.cp.rules.priority.v1'), 'rules');
  assert.equal(prefs.isSyncedKey('lcw.cp.assistant.v1'), true);

  const stamp = '2026-11-30T10:00:00.000Z';
  const file = path.join(root, 'user-preferences', `${prefs.safeId(userId)}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ userId, _updatedAt: stamp, entries: {
    'lcw.cp.checklist.v1': { value: '{"PO1::tests":{"state":"approved"}}', updatedAt: stamp },
    'lcw.cp.rules.checklist.v1': { value: '{"rules":[]}', updatedAt: stamp },
    'lcw.cp.rules.priority.v1': { value: '{"rules":[]}', updatedAt: stamp },
  }, deletions: { 'lcw.cp.checklist.v1': stamp } }));
  const loaded = prefs.load(userId);
  assert.deepEqual(Object.keys(loaded.entries), ['lcw.cp.rules.priority.v1']);
  assert.deepEqual(loaded.deletions, {});

  const changed = prefs.applyEntryChanges(userId, { 'lcw.cp.checklist.v1': '{}', 'lcw.cp.rules.checklist.v1': '{}', 'lcw.cp.assistant.v1': '{}' }, []);
  assert.deepEqual(changed.rejected.map(item => [item.key, item.reason]).sort(), [['lcw.cp.checklist.v1', 'not-synced'], ['lcw.cp.rules.checklist.v1', 'not-synced']]);
  const merged = prefs.merge(userId, { 'lcw.cp.checklist.v1': { value: '{}', updatedAt: new Date().toISOString() } });
  assert.deepEqual(merged.rejected, [{ key: 'lcw.cp.checklist.v1', reason: 'not-synced' }]);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(stored.entries).sort(), ['lcw.cp.assistant.v1', 'lcw.cp.rules.priority.v1'], 'the persisted copy shrinks on the next save');
  // Role/workspace entries cannot carry them either.
  assert.deepEqual(Object.keys(prefs.normalizeWorkspaceEntryMap({ 'lcw.cp.rules.checklist.v1': '{}', 'lcw.cp.rules.priority.v1': '{}' })), ['lcw.cp.rules.priority.v1']);
});

test('purgeRetiredModuleData deletes only its fixed names directly under the root', () => {
  const base = fs.mkdtempSync(path.join(root, 'purge-'));
  fs.writeFileSync(path.join(base, 'test-reports.json'), '12345');
  fs.mkdirSync(path.join(base, 'checklist-attachments', 'PO1'), { recursive: true });
  fs.writeFileSync(path.join(base, 'checklist-attachments', 'PO1', 'a.pdf'), '1234567890');
  fs.mkdirSync(path.join(base, 'layout-control-history'));
  // Unrelated data: other files, a same-named file one level deeper, a look-alike name.
  fs.writeFileSync(path.join(base, 'overrides.json'), '{}');
  fs.mkdirSync(path.join(base, 'nested'));
  fs.writeFileSync(path.join(base, 'nested', 'test-reports.json'), 'keep');
  fs.writeFileSync(path.join(base, 'test-reports.json.bak'), 'keep');

  const result = purgeRetiredModuleData({ root: base });
  assert.deepEqual(result.removed.sort(), ['checklist-attachments', 'layout-control-history', 'test-reports.json']);
  assert.equal(result.bytes, 15);
  for (const name of result.removed) assert.equal(fs.existsSync(path.join(base, name)), false, name);
  assert.equal(fs.readFileSync(path.join(base, 'overrides.json'), 'utf8'), '{}');
  assert.equal(fs.readFileSync(path.join(base, 'nested', 'test-reports.json'), 'utf8'), 'keep');
  assert.equal(fs.readFileSync(path.join(base, 'test-reports.json.bak'), 'utf8'), 'keep');

  // Missing names are skipped; repeating is safe.
  assert.deepEqual(purgeRetiredModuleData({ root: base }), { removed: [], bytes: 0 });
  assert.deepEqual(purgeRetiredModuleData({ root: path.join(base, 'does-not-exist') }), { removed: [], bytes: 0 });
  assert.deepEqual(purgeRetiredModuleData({}), { removed: [], bytes: 0 });
  // Only plain names directly under the root are honoured.
  fs.writeFileSync(path.join(root, 'outside.json'), 'keep');
  assert.deepEqual(purgeRetiredModuleData({ root: base, entries: ['../outside.json', 'nested/test-reports.json'] }).removed, []);
  assert.equal(fs.readFileSync(path.join(root, 'outside.json'), 'utf8'), 'keep');
  assert.ok(RETIRED_ENTRIES.every(name => name === path.basename(name)));
  assert.ok(Object.isFrozen(RETIRED_ENTRIES));
});

test('purgeRetiredModuleData never follows a symlink out of the root', t => {
  const base = fs.mkdtempSync(path.join(root, 'purge-link-'));
  const outside = fs.mkdtempSync(path.join(root, 'outside-'));
  fs.writeFileSync(path.join(outside, 'evidence.pdf'), 'keep');
  fs.writeFileSync(path.join(outside, 'checklist-supplier-sync.json'), 'keep');
  try {
    fs.symlinkSync(outside, path.join(base, 'checklist-attachments'), 'dir');
    fs.symlinkSync(path.join(outside, 'checklist-supplier-sync.json'), path.join(base, 'checklist-supplier-sync.json'), 'file');
  } catch (error) {
    if (error && (error.code === 'EPERM' || error.code === 'EACCES')) { t.skip('symlinks are not permitted on this machine'); return; }
    throw error;
  }
  const result = purgeRetiredModuleData({ root: base });
  assert.deepEqual(result.removed.sort(), ['checklist-attachments', 'checklist-supplier-sync.json']);
  assert.equal(fs.existsSync(path.join(base, 'checklist-attachments')), false, 'only the link itself is removed');
  assert.equal(fs.readFileSync(path.join(outside, 'evidence.pdf'), 'utf8'), 'keep', 'the link target outside the root is untouched');
  assert.equal(fs.readFileSync(path.join(outside, 'checklist-supplier-sync.json'), 'utf8'), 'keep');
});

test('server purges retired module data only inside local DB maintenance, after trial confirmation', () => {
  const server = read('server/server.js');
  const calls = server.match(/purgeRetiredModuleData\(/g) || [];
  assert.equal(calls.length, 1, 'exactly one call site');
  const maintenance = server.slice(server.indexOf('async function runLocalDbMaintenance()'), server.indexOf('function ensureLocalDbMaintenanceReady()'));
  assert.match(maintenance, /require\('\.\/lib\/retired-module-data'\)\.purgeRetiredModuleData\(\{ root: SERVER_DATA_ROOT \}\)/);
  assert.match(maintenance, /logRuntimeFailure\('retiredModuleData', error\)/, 'a purge failure never blocks the rest of maintenance');
  assert.equal((server.match(/retired-module-data/g) || []).length, 1, 'the module is required nowhere else');
  // Maintenance is only started through the trial-confirmed gate.
  const ensure = extractFunction(server, 'ensureLocalDbMaintenanceReady');
  const confirmed = ensure.indexOf('trialWritePolicy.whenConfirmed(resolve)');
  const run = ensure.indexOf('runLocalDbMaintenance()');
  assert.ok(confirmed > 0 && run > confirmed, 'maintenance waits for trialWritePolicy.whenConfirmed');
  const direct = (server.match(/runLocalDbMaintenance\(\)/g) || []).length;
  assert.equal(direct, 2, 'only the definition and the gated call');
});

test('Collection custom column normalization drops retired checklist columns', () => {
  const app = read('public/app-main.js');
  const api = loadAppMainFunctions(['kolWithoutRetiredChecklistCols', 'kolNormalizeCustomCols'], { KOL_COLS: [{ k: 'model' }] });
  const columns = [
    { k: 'c_check', label: 'Fabric Test', checklist: true },
    { k: 'c_note', label: 'Note', w: 120 },
    { k: 'c_flag', label: 'Flag', checklist: false },
    null,
  ];
  assert.deepEqual(api.kolWithoutRetiredChecklistCols(columns).map(col => col && col.k), ['c_note', 'c_flag', null]);
  // The vm realm returns its own arrays; compare plain copies.
  assert.deepEqual([...api.kolNormalizeCustomCols(columns)].map(col => col.k), ['c_note', 'c_flag']);
  assert.ok(api.kolNormalizeCustomCols(columns).every(col => !('checklist' in col)), 'normalized columns never carry the retired flag');
  assert.deepEqual([...api.kolWithoutRetiredChecklistCols(undefined)], []);
  // Remote/baseline workspace structures are filtered the same way before merging.
  assert.ok((app.match(/columns:kolWithoutRetiredChecklistCols\(/g) || []).length >= 2, 'remote and baseline structures drop checklist columns');
});

/* Bağımsız inceleme (8.0.36): loadOverrides moderatör kurallarını zaten normalize ettiği için düşen
   kimlikler ikinci normalizasyonda kayboluyordu; [@rule:M] = notMatched diyen kişisel kural, bulunmayan
   M yüzünden tüm siparişlere uyuyordu. Düşen kimlikler artık ortak belgede kalıcıdır. */
test('düşen moderatör kural kimlikleri yeniden normalizasyonda korunur ve bağlı kişisel kuralı düşürür', () => {
  const { normalizeCpManagedRules } = require('../server/db');
  const Rules = require('../public/cp-rules-engine');
  const raw = { rules: [
    { id: 'M', name: 'Kumaş açık', managed: true, mode: 'basic', conditions: [{ field: '@checklist:fabric', op: 'eq', right: { type: 'value', value: 'open' } }], target: 'ACTION_THIS_WEEK' },
    { id: 'K', name: 'Geç', managed: true, mode: 'formula', formula: '[DelayDays] > 3', target: 'ACTION_THIS_WEEK' },
  ] };
  const loaded = normalizeCpManagedRules(raw);
  assert.deepEqual(loaded.rules.map(rule => rule.id), ['K']);
  assert.deepEqual(loaded.retiredRuleIds, ['M']);
  const again = normalizeCpManagedRules(loaded);
  assert.deepEqual(again.retiredRuleIds, ['M'], 'second normalization (route / decision context) keeps the retired ids');
  const personal = [{ id: 'P', name: 'M yoksa', mode: 'formula', formula: '[@rule:M] = "notMatched"', target: 'ACTION_THIS_WEEK' },
    { id: 'Q', name: 'Bağımsız', mode: 'formula', formula: '[DelayDays] > 10', target: 'ACTION_THIS_WEEK' }];
  const effective = Rules.effectiveRules(personal, [], again).map(rule => rule.id);
  assert.ok(!effective.includes('P'), 'personal rule depending on a retired moderator rule is dropped');
  assert.ok(effective.includes('Q') && effective.includes('K'));
});

test('moderatör yayını kalıcı düşen kimlik listesini silmez', () => {
  const db = fs.readFileSync(path.join(__dirname, '../server/db.js'), 'utf8');
  const body = db.slice(db.indexOf('function replaceCpManagedRules('), db.indexOf('function replaceTransitAnalysis('));
  assert.match(body, /mergeRetiredRuleIds\(ov\.cpManagedRules && ov\.cpManagedRules\.retiredRuleIds/);
});

test('tarayıcı deposu kaldırılan checklist anahtarlarını eşitlemez ve açılışta siler', () => {
  const src = fs.readFileSync(path.join(__dirname, '../public/user-storage.js'), 'utf8');
  assert.match(src, /RETIRED_PREFIXES=\['lcw\.cp\.checklist\.','lcw\.cp\.rules\.checklist\.'\]/);
  assert.match(src, /function synced\(key\)\{key=String\(key\);return !retired\(key\)&&/);
  assert.match(src, /RETIRED_PREFIXES\.some\(function\(p\)\{return suffix\.indexOf\(p\)===0;\}\)\)\{native\.removeItem\(storedKey\)/);
});
