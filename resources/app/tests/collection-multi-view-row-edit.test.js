'use strict';
// Birleşik (çoklu) Koleksiyon görünümünde satır bazlı düzenleme.
// Kullanıcı bulgusu: başka bir buyer'ın modellerini görmek için ikinci sahip
// seçilince tablo tamamen salt okunur oluyor, kişi kendi modellerini de
// düzenleyemiyordu. Artık kendi satırlarım ve bana "Düzenleme" izni veren
// sahiplerin satırları düzenlenir; "Görüntüleme" izinli sahiplerin satırları
// hiçbir yolla sunucuya yazılmaz. Testler gerçek kaynak kodunu çalıştırır.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const groups = require('../public/collection-model-groups.js');
const SRC = fs.readFileSync(path.join(__dirname, '../public/app-main.js'), 'utf8');
const cut = (from, to) => { const a = SRC.indexOf(from), b = SRC.indexOf(to, a + 1); assert.ok(a > 0 && b > a, from); return SRC.slice(a, b); };
const fn = name => { const a = SRC.indexOf(`function ${name}(`); assert.ok(a > 0, name); const b = SRC.indexOf('\n}', a); return SRC.slice(a, b + 2); };
const clone = value => JSON.parse(JSON.stringify(value));

function harness({ me = 'me', items, drafts = {}, respond, migrate = row => row } = {}) {
  const store = new Map(Object.entries(drafts).map(([owner, rows]) => [`bl.collection.multiPending.${owner}.v1`, JSON.stringify({ schemaVersion: 1, ownerId: owner, rows })]));
  const requests = [], toasts = [], feedback = [], timers = [];
  const server = new Map(items.map(item => [item.owner.id, new Map(item.workspace.rows.map(row => [String(row.id), clone(row)]))]));
  const defaultRespond = (ownerId, body) => {
    const rows = server.get(ownerId), applied = [], conflicts = [];
    for (const up of body.upserts) {
      const stored = rows.get(String(up.id));
      if (!stored) { conflicts.push({ id: up.id, reason: 'row-missing', current: null }); continue; }
      if (Number(stored._rev || 0) !== Number(up._rev || 0)) { conflicts.push({ id: up.id, reason: 'row-revision', current: clone(stored) }); continue; }
      const next = { ...clone(up), _rev: Number(stored._rev || 0) + 1 }; rows.set(String(up.id), next); applied.push({ id: up.id, kind: 'changed', rev: next._rev });
    }
    return { status: 200, body: { ok: true, revision: 1, applied, conflicts } };
  };
  const ctx = {
    window: { BLCollectionModelGroups: groups, BL_USER_CONTEXT: { id: me } }, console,
    kolSelected: new Set(), kolRows: [], appLang: 'tr',
    migrateKolRow: migrate, kolNormalizeLflCountryExclusions: value => value || [], norm: v => String(v == null ? '' : v).trim(),
    KOL_STATUS_API: { normalize: () => [] }, kolNormalizeCustomCols: cols => cols,
    refreshSubmfrList() {}, loadKolColState() {}, kolWorkspaceSetReadonly() {}, renderKol() {}, renderKolScopeFilters() {}, scheduleOverviewCollectionSummaryRender() {},
    kolHasActiveRowEditor: () => false, kolReportReplication() {},
    kolSetSaveFeedback: status => feedback.push(status), showToast: message => toasts.push(message),
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {}, updateKolUndoRedoButtons() {},
    // Taslaklar kullanıcıya ayrılmış BLStorage'dadır.
    BLStorage: { getItem: key => (store.has(key) ? store.get(key) : null), setItem: (key, value) => store.set(key, String(value)), removeItem: key => store.delete(key) },
    fetch: async (url, options) => {
      const ownerId = decodeURIComponent(url.split('/').pop()), body = JSON.parse(options.body);
      requests.push({ ownerId, method: options.method, body });
      const out = (respond || defaultRespond)(ownerId, body, defaultRespond);
      return { ok: out.status < 400, status: out.status, statusText: 'x', json: async () => out.body };
    },
  };
  vm.createContext(ctx);
  vm.runInContext([
    'var kolWorkspaceMode="single",kolWorkspaceOwnerId="me",kolWorkspaceRevision=0,kolWorkspaceCanEdit=true,kolLflCountryExclusions,kolLflCountryExclusionsByOwner,kolStatusCatalog,kolManufacturers,kolCustomCols,kolNextId,kolUndoStack,kolRedoStack,kolUndoSummaryStack=[],kolRedoSummaryStack=[],kolBulkHistoryBusy=false;',
    fn('kolValueEqual'), fn('kolPersistableRow'), fn('kolCloneConflictValue'), fn('kolMergeLocalRowDelta'), fn('kolNormalizeModelGroups'),
    cut('const KOL_MULTI_LOCAL_KEYS=', 'function kolApplyCombinedWorkspaces(items){'),
    cut('function kolApplyCombinedWorkspaces(items){', '\nasync function kolLoadWorkspaceBatch('),
    'this.api={undo:()=>kolUndoStack,pushUndo:()=>{kolUndoStack.push([]);},apply:kolApplyCombinedWorkspaces,rows:()=>kolRows,setRows:r=>{kolRows=r;},canEdit:kolCanEditRow,canEditAny:kolMultiCanEditAny,save:kolSaveMultiNow,saveRows:kolMultiSaveRows,collect:kolMultiCollect,quoteId:kolQuotationRowId,mode:()=>kolWorkspaceMode,globalCanEdit:()=>kolWorkspaceCanEdit};',
  ].join('\n'), ctx);
  const api = ctx.api;
  api.apply(items);
  const rowOf = (owner, id) => api.rows().find(row => row._collectionOwnerId === owner && String(row._collectionSourceId) === String(id));
  return { ctx, api, rowOf, requests, toasts, feedback, store, server, timers };
}
const ws = (id, rows, canEdit) => ({ owner: { id, displayName: id.toUpperCase() }, access: { canEdit }, workspace: { _revision: 4, rows, manufacturers: [], customColumns: [], statusCatalog: [] } });
const legacy = (id, extra = {}) => ({ id, modelKod: `M${id}`, plmId: `P${id}`, colourCode: `C${id}`, _rev: 2, ...extra });

test('own and edit-granted rows are editable; view-only rows and the global workspace flag stay read-only', () => {
  const { api, rowOf } = harness({ items: [ws('me', [legacy(1)], true), ws('editor', [legacy(1)], true), ws('viewer', [legacy(1)], false)] });
  assert.equal(api.mode(), 'multi');
  assert.equal(api.globalCanEdit(), false, 'single-owner actions (add/import/structure) remain closed');
  assert.equal(api.canEditAny(), true);
  assert.equal(api.canEdit(rowOf('me', 1)), true);
  assert.equal(api.canEdit(rowOf('editor', 1)), true);
  assert.equal(api.canEdit(rowOf('viewer', 1)), false);
  assert.equal(api.quoteId(rowOf('me', 1)), 1, 'own row syncs quotations with its real id');
  assert.ok(Number.isNaN(api.quoteId(rowOf('editor', 1))), 'other owner rows never sync with a synthetic id');
});

test('an edit is written to its owner with the real id, original group identity and only the changed field', async () => {
  const { api, rowOf, requests } = harness({ items: [ws('me', [legacy(1), legacy(2)], true), ws('viewer', [legacy(1)], false)] });
  const row = rowOf('me', 2);
  assert.ok(row.id < 0 && String(row.modelGroupId).startsWith('me:'), 'combined row carries a synthetic id and prefixed group');
  row.note = 'yeni not';
  rowOf('viewer', 1).note = 'must never be sent';
  assert.equal(api.saveRows(), true);
  const result = await api.save();
  assert.equal(result.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].ownerId, 'me');
  assert.equal(requests[0].method, 'PATCH');
  const sent = requests[0].body.upserts;
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { ...legacy(2), note: 'yeni not' }, 'legacy source row + edited field; no synthetic id or derived group fields');
  assert.deepEqual(requests[0].body.expectedExistingIds, ['2']);
  assert.deepEqual(requests[0].body.deletes, []);
});

test('a second edit after a save diffs against the acknowledged row and its new revision', async () => {
  const { api, rowOf, requests } = harness({ items: [ws('me', [legacy(1)], true)] });
  rowOf('me', 1).note = 'a'; api.saveRows(); await api.save();
  rowOf('me', 1).season = 'SS27'; api.saveRows(); await api.save();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].body.upserts, [{ ...legacy(1), note: 'a', season: 'SS27', _rev: 3 }]);
  await api.save();
  assert.equal(requests.length, 2, 'clean view sends nothing');
});

test('every local edit is secured as a per-owner draft and cleared only after the server accepts it', async () => {
  let fail = true;
  const h = harness({ items: [ws('me', [legacy(1)], true), ws('editor', [legacy(7)], true)], respond: (owner, body, ok) => (fail ? { status: 503, body: { error: 'offline' } } : ok(owner, body)) });
  h.rowOf('editor', 7).note = 'taslak';
  h.api.saveRows();
  const draft = JSON.parse(h.store.get('bl.collection.multiPending.editor.v1'));
  assert.deepEqual(draft.rows.map(row => [row.id, row.local.note, row.base._rev]), [['7', 'taslak', 2]]);
  assert.equal(h.store.has('bl.collection.multiPending.me.v1'), false);
  const failed = await h.api.save();
  assert.equal(failed.ok, false);
  assert.ok(h.store.has('bl.collection.multiPending.editor.v1'), 'failed save keeps the draft');
  assert.match(h.toasts.join('\n'), /korunuyor/);
  fail = false;
  assert.equal((await h.api.save()).ok, true);
  assert.equal(h.store.has('bl.collection.multiPending.editor.v1'), false);
});

test('a reloaded combined view restores the pending draft and saves it', async () => {
  const draft = { me: [{ id: '1', base: legacy(1), local: { ...legacy(1), note: 'kapanmadan önce' } }] };
  const { api, rowOf, requests } = harness({ items: [ws('me', [legacy(1)], true)], drafts: draft });
  assert.equal(rowOf('me', 1).note, 'kapanmadan önce');
  await api.save();
  assert.equal(requests[0].body.upserts[0].note, 'kapanmadan önce');
});

test('own-row conflict: remote fields are kept, my field wins and the save retries', async () => {
  const h = harness({ items: [ws('me', [legacy(1, { note: 'eski', season: 'AW26' })], true)] });
  h.server.get('me').set('1', { ...legacy(1, { note: 'eski', season: 'SS27' }), _rev: 5 });
  h.rowOf('me', 1).note = 'benim';
  h.api.saveRows();
  await h.api.save();
  assert.equal(h.requests.length, 2, 'conflict then rebased retry');
  assert.equal(h.server.get('me').get('1').note, 'benim');
  assert.equal(h.server.get('me').get('1').season, 'SS27', 'remote change to another field survives');
});

test('edit-granted owner conflict on the same field keeps the value saved first and says so', async () => {
  const h = harness({ items: [ws('editor', [legacy(1, { note: 'eski', season: 'AW26' })], true)] });
  h.server.get('editor').set('1', { ...legacy(1, { note: 'onların', season: 'AW26' }), _rev: 5 });
  const row = h.rowOf('editor', 1); row.note = 'benim'; row.season = 'SS28';
  h.api.saveRows();
  const result = await h.api.save();
  const saved = h.server.get('editor').get('1');
  assert.equal(saved.note, 'onların', 'value saved first is kept');
  assert.equal(saved.season, 'SS28', 'non-conflicting field is still written');
  assert.match(h.toasts.join('\n'), /önce değiştirdi.*note/);
  assert.equal(result.outcome.rejected.size, 1);
});

test('a server refusal for a view-only owner is never attempted and view-only drafts are ignored', async () => {
  const draft = { viewer: [{ id: '1', base: legacy(1), local: { ...legacy(1), note: 'x' } }] };
  const { api, rowOf, requests } = harness({ items: [ws('viewer', [legacy(1)], false), ws('me', [legacy(1)], true)], drafts: draft });
  assert.equal(rowOf('viewer', 1).note, undefined);
  await api.save();
  assert.deepEqual(requests, []);
});

test('combined-view wiring: row-level gates, routing and default-closed global actions', () => {
  assert.match(fn('saveKolRows'), /if\(!kolWorkspaceCanEdit\)return kolWorkspaceMode==='multi'&&kolMultiCanEditAny\(\)\?kolMultiSaveRows\(\):true;/);
  assert.match(SRC, /async function kolSaveWorkspaceNow\(saveOptions\)\{[\s\S]{0,400}if\(kolWorkspaceMode==='multi'&&!options\.preparedChange\)return kolSaveMultiNow\(\);/);
  assert.match(fn('commitKolEditor'), /if\(!kolCanEditRowId\(el\?\.dataset\?\.id\)\)return false;/);
  assert.match(fn('commitKolPriceEditor'), /if\(!kolCanEditRowId\(el\?\.dataset\?\.id\)\)return false;/);
  assert.match(fn('kolSpreadsheetValidateValue'), /if\(!kolCanEditRow\(row\)\)return \{ok:false,reason:'readonly'\};/);
  assert.match(SRC, /async function kolSpreadsheetPreviewBatch\(operations,summary=\{\}\)\{\n  if\(kolWorkspaceMode==='multi'\)return kolSpreadsheetPreviewBatchMulti\(operations,summary\);/);
  assert.match(SRC, /canEdit:\(\)=>kolCanEditAnyRow\(\),canEditRow:kolCanEditRowId,/);
  assert.match(fn('kolApplyCombinedWorkspaces'), /kolWorkspaceCanEdit=false;/, 'global single-owner actions stay closed');
  assert.match(fn('kolRequireWorkspaceEdit'), /birleşik görünümde kullanılamaz/);
  assert.match(fn('kolRequireWorkspaceEdit'), /not available in the combined view/);
  // Taslak düzenleyen kullanıcıya aittir: aynı cihazdaki başka profil onu kendi kimliğiyle göndermez.
  const userStorage = fs.readFileSync(path.join(__dirname, '../public/user-storage.js'), 'utf8');
  assert.match(userStorage, /'bl\.collection\.multiPending\.'/);
  assert.match(fn('kolMultiReadDraft'), /BLStorage\.getItem\(kolMultiDraftKey\(ownerId\)\)/);
  const spreadsheet = fs.readFileSync(path.join(__dirname, '../public/collection-spreadsheet.js'), 'utf8');
  assert.match(spreadsheet, /bridge\(\)\?\.canEditRow&&!bridge\(\)\.canEditRow\(rowId\)\)return false;/);
});

// --- Bağımsız inceleme bulguları için regresyonlar ---
const withDefaults = row => { if (row.trPrice === undefined) row.trPrice = ''; if (row.licensor === undefined) row.licensor = ''; return row; };

test('legacy row without migration defaults: an unrelated remote edit is not mistaken for a clash', async () => {
  const h = harness({ migrate: withDefaults, items: [ws('editor', [legacy(1)], true)] });
  h.server.get('editor').set('1', { ...legacy(1), season: 'SS30', _rev: 5 });
  h.rowOf('editor', 1).trPrice = '5';
  h.api.saveRows();
  await h.api.save();
  const saved = h.server.get('editor').get('1');
  assert.equal(saved.trPrice, '5', 'my value is written');
  assert.equal(saved.season, 'SS30', 'their field is kept');
  assert.equal(saved.licensor, undefined, 'migration defaults are not written');
  assert.doesNotMatch(h.toasts.join('\n'), /önce değiştirdi/);
});

test('a stale draft never overwrites a newer value of the same field, even on my own Collection', async () => {
  const draft = { me: [{ id: '1', base: legacy(1, { note: 'a' }), local: { ...legacy(1, { note: 'eski taslak' }) } }] };
  const h = harness({ items: [ws('me', [{ ...legacy(1, { note: 'tek görünümde yeni' }), _rev: 3 }], true)], drafts: draft });
  assert.equal(h.rowOf('me', 1).note, 'tek görünümde yeni');
  assert.match(h.toasts.join('\n'), /önce değiştirdi/);
  await h.api.save();
  assert.equal(h.requests.length, 0);
  assert.equal(h.store.has('bl.collection.multiPending.me.v1'), false, 'resolved draft is cleared');
});

test('a restored draft is queued for saving and drafts for vanished rows are dropped', () => {
  const draft = { me: [{ id: '1', base: legacy(1), local: { ...legacy(1), note: 'x' } }, { id: '99', base: legacy(99), local: { ...legacy(99), note: 'y' } }] };
  const h = harness({ items: [ws('me', [legacy(1)], true)], drafts: draft });
  assert.ok(h.timers.length >= 1, 'save queued after restore');
  const stored = JSON.parse(h.store.get('bl.collection.multiPending.me.v1'));
  assert.deepEqual(stored.rows.map(row => row.id), ['1'], 'missing row entry no longer kept');
});

test('a conflict merge clears undo history so undo cannot write back the other user\'s overwritten values', async () => {
  const h = harness({ items: [ws('me', [legacy(1, { note: 'a', season: 'AW26' })], true)] });
  h.api.pushUndo();
  h.server.get('me').set('1', { ...legacy(1, { note: 'a', season: 'SS27' }), _rev: 5 });
  h.rowOf('me', 1).note = 'b'; h.api.saveRows();
  await h.api.save();
  assert.equal(h.api.undo().length, 0);
});

test('review regressions are wired: note peers stay within owner, background derivations and checklist/buying-sample gates', () => {
  assert.match(fn('commitKolEditor'), /if\(String\(peer\._collectionOwnerId\?\?''\)!==String\(row\._collectionOwnerId\?\?''\)\)return;/);
  assert.match(fn('openCollectionNoteEditor'), /if\(String\(peer\._collectionOwnerId\?\?''\)!==String\(row\._collectionOwnerId\?\?''\)\)return;/);
  for (const name of ['kolSyncLicensorsFromRules', 'kolSyncRulePricing', 'syncKolPlmFromCp', 'kolMigrateInlineImagesToServer'])
    assert.match(fn(name), /kolWorkspaceMode==='multi'/, name + ' must not mutate combined rows in the background');
  assert.equal((fn('kolChecklistCellHtml').match(/\$\{kolCanEditRow\(row\)\?'':' disabled aria-disabled="true"'\}/g) || []).length, 2);
  assert.match(SRC, /row=kolRows\.find\(r=>r\.id===id\);if\(!row\|\|btn\.disabled\|\|!kolRequireRowEdit\(row\)\)return;/);
  assert.match(SRC, /async function kolFlushBeforeScopeChange\(\)/);
  assert.equal((SRC.match(/if\(!await kolFlushBeforeScopeChange\(\)\)return;/g) || []).length, 2, 'My records / All buttons honour a failed flush');
});
