'use strict';

/*
 * 8.0.38 — KOLEKSİYONDA "GİRDİĞİM MODELLER KENDİLİĞİNDEN SİLİNDİ"
 *
 * Saha bildirimi (kullanıcı kendi Koleksiyonuna model giriyordu). Gerçek sunucu +
 * iki Playwright oturumuyla yeniden üretilen kayıp yolları:
 *   1) İki pencere/cihaz aynı anda model ekledi: ikisi aynı kimliği aldı; yeniden
 *      uygulamada yerel model uzak modelin üzerine birleştirildi, sonraki kayıt
 *      "satır zaten var" diye reddedildi → iki modelden biri kayboldu ("ok" döndü).
 *   2) Sayaç (kolNextId) tablodaki kimliğin altına düşünce yeni satır mevcut
 *      modelin kimliğini aldı ve onun üzerine yazıldı.
 *   3) Düzenleme izinli kullanıcının eklediği model STRUCTURE_REVISION_CONFLICT ile
 *      reddedildi; yeniden uygulama yalnız sahibe açıktı → model sunucuya hiç gitmedi.
 *   4) Geri Al tam tablo anlık görüntüsünü geri yüklüyor; uzaktan gelen satır
 *      anlık görüntüde olmadığı için geri almada siliniyordu.
 *   5) Dokunulmamış açık hücre, odak kaybında eski değerini geri yazıyordu.
 * Sunucu tarafı (replikasyon denetimi):
 *   6) Paylaşılan klasör eski kopyaya döndüğünde son modeller silme sayılıp yayılıyordu.
 *   7) Ana dosya OKUNAMADIĞINDA (kilit/izin) .bak geri yükleniyor, son kayıt geri alınıyordu.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-row-loss-v8038-'));
Object.assign(process.env, {
  BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'server'),
  BUYER_LOG_DATA_ROOT: path.join(root, 'app'),
  BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'),
  BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'),
});
const store = require('../server/lib/collection-workspaces');
const { mergeCollectionWorkspaces } = require('../server/lib/collection-replication');
const { readJsonWithValidatedBackup, readJsonWithValidatedBackupAsync } = require('../server/lib/safe-json-read');
const { loadAppMainFunctions } = require('./helpers/app-main-functions');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const APP_MAIN = fs.readFileSync(path.join(__dirname, '../public/app-main.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const NAMES = ['kolKnownMaxRowId', 'kolAllocRowId', 'kolRekeyLocalRow', 'kolRepairDuplicateRowIds', 'kolRowKey', 'kolRowEqual', 'kolValueEqual',
  'kolRowChangedFromBase', 'kolMergeLocalRowDelta', 'kolCollectChanges', 'kolStructureSignature', 'kolReportConflicts', 'kolRebaseOwnWorkspace',
  'kolRebaseHistoryOnRemotePatches', 'kolApplyRemoteHistory', 'kolSnapshot', 'kolEditorUntouched', 'kolRowIndexById', 'kolWithoutRetiredChecklistCols'];

function client({ rows, baseRows = rows, revision, own = true, nextId = 1, remote = null }) {
  const globals = {
    kolRows: clone(rows), kolNextId: nextId, kolWorkspaceOwnerId: 'owner', kolWorkspaceMode: 'single', kolWorkspaceRevision: revision,
    kolBaseline: { ownerId: 'owner', rows: new Map(baseRows.map(row => [String(row.id), clone(row)])), structure: '' },
    kolRowIdFloorCache: { rows: null, length: -1, max: 0, baseline: null, baselineSize: -1, baselineMax: 0 },
    kolSelected: new Set(), kolTransientTopRowId: null, kolRemotePatchSeq: 0, kolRemotePatchLog: [], kolSnapshotSeq: new WeakMap(), KOL_REMOTE_PATCH_LOG_MAX: 20000, kolUndoStack: [], kolUndoSummaryStack: [], kolRedoStack: [], kolRedoSummaryStack: [],
    kolCustomCols: [], kolManufacturers: [], kolStatusCatalog: [], kolLflCountryExclusions: [],
    kolPersistableRow: row => ({ ...row }), kolNormalizeModelGroups: list => list, migrateKolRow: row => ({ ...row }),
    kolStatusEntries: () => [], kolManufacturersForPersistence: () => [], kolNormalizeCustomCols: list => list || [],
    kolNormalizeStatusCatalog: list => list || [], kolNormalizeLflCountryExclusions: list => list || [],
    kolIsOwnWorkspace: () => own, kolPersistPendingWorkspace: () => true, kolReportReplication: () => {}, kolWorkspaceLocalKey: () => 'k',
    refreshSubmfrList: () => {}, loadKolColState: () => {}, renderKol: () => {}, scheduleOverviewCollectionSummaryRender: () => {}, updateKolUndoRedoButtons: () => {},
    showToast: () => {}, console: { warn: () => {} }, localStorage: { setItem: () => {} }, appLang: 'tr', JSON, Map, Set, Number, String, Math, Object, Array,
    window: {},
    fetch: async () => ({ ok: true, json: async () => ({ workspace: clone(remote) }) }),
  };
  const api = loadAppMainFunctions(NAMES, globals);
  api.context.kolBaseline.structure = api.kolStructureSignature();
  return api;
}
const ids = rows => Array.from(rows, row => `${row.id}:${row.modelKod}`).sort();

test('ayırıcı sayacı tablodaki/temeldeki en büyük kimliğin altına indirmez', () => {
  const api = client({ rows: [{ id: 1, modelKod: 'M-1', _rev: 1 }, { id: 2, modelKod: 'M-2', _rev: 1 }], revision: 1, nextId: 1 });
  assert.equal(api.kolAllocRowId(), 3);
  assert.equal(api.kolAllocRowId(), 4);
});

test('yinelenen kimlik kaydedilmeden onarılır: kayıtlı model ezilmez', () => {
  const saved = [{ id: 1, modelKod: 'M-1', _rev: 4 }];
  const api = client({ rows: [{ id: 1, modelKod: 'NEW' }, ...saved], baseRows: saved, revision: 4 });
  assert.deepEqual(clone(api.kolCollectChanges().duplicateIds), ['1'], 'fark yinelenen kimliği yakalar');
  assert.match(APP_MAIN, /if\(!options\.preparedChange&&change&&change\.duplicateIds\)\{kolRepairDuplicateRowIds\(\);/);
  assert.equal(api.kolRepairDuplicateRowIds(), 1);
  const change = api.kolCollectChanges();
  assert.deepEqual(clone(change.upserts.map(row => `${row.id}:${row.modelKod}`)), ['2:NEW']);
  assert.deepEqual(clone(change.expectedNewIds), ['2']);
  const applied = store.applyRowChanges({ ownerId: 'owner', rows: clone(saved), _revision: 4 }, change);
  assert.deepEqual(ids(applied.saved.rows), ['1:M-1', '2:NEW']);
});

test('iki pencere aynı kimlikle model ekledi: yeniden uygulama ikisini de korur', async () => {
  const start = [{ id: 1, modelKod: 'M-1', _rev: 1 }, { id: 2, modelKod: 'M-2', _rev: 1 }];
  let server = { ownerId: 'owner', rows: clone(start), _revision: 1, nextId: 3 };
  // A penceresi 3 kimliğiyle ekleyip kaydetti.
  server = store.applyRowChanges(server, { upserts: [{ id: 3, modelKod: 'FROM-A' }], deletes: [], expectedExistingIds: [], expectedNewIds: ['3'], nextId: 4, baseRevision: 1, structure: { order: ['3', '1', '2'] } }).saved;
  // B penceresi eski sürümdeydi, aynı kimliği başka modele verdi; yapı çakışması → yeniden uygulama.
  const b = client({ rows: [{ id: 3, modelKod: 'FROM-B' }, ...start], baseRows: start, revision: 1, remote: server });
  b.context.kolBaseline.expectedNewIds = new Set(['3']);
  assert.equal(await b.kolRebaseOwnWorkspace('owner'), true);
  assert.deepEqual(ids(b.context.kolRows), ['1:M-1', '2:M-2', '3:FROM-A', '4:FROM-B']);
  const change = b.kolCollectChanges();
  const after = store.applyRowChanges(server, change);
  assert.deepEqual(clone(after.conflicts), []);
  assert.deepEqual(ids(after.saved.rows), ['1:M-1', '2:M-2', '3:FROM-A', '4:FROM-B']);
});

test('onayı kaybolmuş kendi yeni satırı yeniden uygulamada çoğaltılmaz', async () => {
  const start = [{ id: 1, modelKod: 'M-1', _rev: 1 }];
  const server = store.applyRowChanges({ ownerId: 'owner', rows: clone(start), _revision: 1 }, { upserts: [{ id: 2, modelKod: 'MINE' }], deletes: [], expectedExistingIds: [], expectedNewIds: ['2'], nextId: 3 }).saved;
  const api = client({ rows: [{ id: 2, modelKod: 'MINE' }, ...start], baseRows: start, revision: 1, remote: server });
  api.context.kolBaseline.expectedNewIds = new Set(['2']);
  assert.equal(await api.kolRebaseOwnWorkspace('owner'), true);
  assert.deepEqual(ids(api.context.kolRows), ['1:M-1', '2:MINE']);
  const change = api.kolCollectChanges();
  assert.ok(change.empty || !change.upserts.length, 'aynı satır yeniden gönderilmez');
});

test('Düzenleme izinli kullanıcı da yapı çakışmasından sonra yeniden uygular; sahibin aynı satırdaki değeri ezilmez', async () => {
  assert.doesNotMatch(APP_MAIN.match(/const canRebase=[^;]+;/)[0], /kolIsOwnWorkspace/);
  const start = [{ id: 1, modelKod: 'M-1', not: '', _rev: 1 }];
  const server = { ownerId: 'owner', rows: [{ id: 1, modelKod: 'M-1', not: 'owner note', _rev: 2 }, { id: 5, modelKod: 'OWNER-NEW', _rev: 2 }], _revision: 2, nextId: 6 };
  const editor = client({ own: false, rows: [{ id: 9, modelKod: 'EDITOR-NEW' }, { id: 1, modelKod: 'M-1', not: 'editor note', _rev: 1 }], baseRows: start, revision: 1, remote: server });
  editor.context.kolBaseline.expectedNewIds = new Set(['9']);
  assert.equal(await editor.kolRebaseOwnWorkspace('owner'), true);
  const after = store.applyRowChanges(server, editor.kolCollectChanges());
  assert.ok(after.saved.rows.some(row => row.modelKod === 'EDITOR-NEW'), 'düzenleyicinin modeli kaydedilir');
  assert.equal(after.saved.rows.find(row => String(row.id) === '1').not, 'owner note', 'aynı satır CAS ile korunur');
  assert.deepEqual(after.conflicts.map(item => item.reason), ['row-revision']);
});

test('"satır zaten var" yanıtı: yerel yeni model yeni kimlik alır, uzak model eklenir', () => {
  const api = client({ rows: [{ id: 3, modelKod: 'LOCAL' }, { id: 1, modelKod: 'M-1', _rev: 1 }], baseRows: [{ id: 1, modelKod: 'M-1', _rev: 1 }], revision: 2 });
  api.context.kolBaseline.expectedNewIds = new Set(['3']);
  assert.equal(api.kolReportConflicts([{ id: '3', reason: 'row-exists', current: { id: 3, modelKod: 'REMOTE', _rev: 2 } }]), true);
  assert.deepEqual(ids(api.context.kolRows), ['1:M-1', '3:REMOTE', '4:LOCAL']);
  assert.deepEqual([...api.context.kolBaseline.expectedNewIds], ['4']);
});

test('Geri Al anlık görüntüsü uzaktan gelen satırı silmez', () => {
  const api = client({ rows: [{ id: 1, modelKod: 'M-1', _rev: 1 }], revision: 1 });
  api.context.kolUndoStack.push(api.kolSnapshot());
  api.context.kolRows.push({ id: 2, modelKod: 'LOCAL-EDIT' }); // geri alınacak yerel değişiklik
  api.kolRebaseHistoryOnRemotePatches([{ key: 'id:7', kind: 'added', row: { id: 7, modelKod: 'REMOTE', _rev: 2 } }, { key: 'id:1', kind: 'changed', row: { id: 1, modelKod: 'M-1b', _rev: 2 } }]);
  const restored = api.kolApplyRemoteHistory(api.context.kolUndoStack.pop());
  assert.deepEqual(ids(restored), ['1:M-1b', '7:REMOTE']);
  // Uzak yamadan SONRA alınan anlık görüntüye aynı yama yeniden uygulanmaz.
  const later = api.kolSnapshot();
  assert.equal(api.kolApplyRemoteHistory(later), later);
  assert.match(APP_MAIN, /kolRows = kolApplyRemoteHistory\(kolUndoStack\.pop\(\)\);/);
  assert.match(APP_MAIN, /kolRows = kolApplyRemoteHistory\(kolRedoStack\.pop\(\)\);/);
});

test('dokunulmamış metin hücresi odak kaybında kaydedilmez', () => {
  const api = client({ rows: [], revision: 0 });
  assert.equal(api.kolEditorUntouched({ editor: { tagName: 'INPUT', type: 'text', value: 'old', defaultValue: 'old' } }), true);
  assert.equal(api.kolEditorUntouched({ editor: { tagName: 'INPUT', type: 'text', value: 'typed', defaultValue: 'old' } }), false);
  assert.equal(api.kolEditorUntouched({ editor: { tagName: 'INPUT', type: 'checkbox', value: 'on', defaultValue: 'on' } }), false);
  assert.equal(api.kolEditorUntouched({ editor: { tagName: 'SELECT', value: 'a' } }), false);
  assert.match(APP_MAIN, /if\(snap\.route==='kol'\)\{\s*if\(kolEditorUntouched\(snap\)\) return false;/);
});

test('replikasyon: paylaşılan klasör eski kopyaya döndüğünde yeni satırlar silinmez', () => {
  const rows = n => Array.from({ length: n }, (_, i) => ({ id: i + 1, modelKod: 'M' + (i + 1), _rev: 1 }));
  const p0 = { rows: rows(5), _revision: 3, nextId: 6 };
  const p2 = { rows: [...rows(5), { id: 100, modelKod: 'NEW-100', _rev: 4 }, { id: 101, modelKod: 'NEW-101', _rev: 5 }], _revision: 5, nextId: 102 };
  const { workspace } = mergeCollectionWorkspaces(p2, clone(p2), clone(p0));
  assert.deepEqual(workspace.rows.map(row => row.id).sort((a, b) => a - b), [1, 2, 3, 4, 5, 100, 101]);
  // Yerel kopya tabandan geride (yedekten geri alındı): son satır silinmiş sayılmaz.
  const merged = mergeCollectionWorkspaces(p2, clone(p0), clone(p2)).workspace;
  assert.ok(merged.rows.some(row => row.id === 101));
  // Olağan birleşim (taban iki tarafın atası) silmeyi hâlâ yayar.
  const remoteDeleted = { rows: rows(4), _revision: 6, nextId: 6 };
  assert.deepEqual(mergeCollectionWorkspaces(clone(p0), clone(p0), remoteDeleted).workspace.rows.map(row => row.id), [1, 2, 3, 4]);
});

test('ana dosya okunamazsa .bak geri yüklenmez (yalnız ayrıştırma hatasında yedeğe dönülür)', async () => {
  const dir = fs.mkdtempSync(path.join(root, 'json-'));
  const file = path.join(dir, 'ws.json');
  fs.mkdirSync(file); // EISDIR: okunamayan ama bozuk olmayan ana dosya
  fs.writeFileSync(file + '.bak', JSON.stringify({ rows: ['old'] }));
  let restored = false;
  assert.throws(() => readJsonWithValidatedBackup(file, { restore: () => { restored = true; } }), error => error.code === 'DATA_INTEGRITY_ERROR');
  await assert.rejects(readJsonWithValidatedBackupAsync(file, { restore: async () => { restored = true; } }), error => error.code === 'DATA_INTEGRITY_ERROR');
  assert.equal(restored, false);
  assert.ok(fs.statSync(file).isDirectory(), 'ana dosya kenara alınmaz');
  // Bozuk (ayrıştırılamayan) ana dosyada yedek hâlâ kullanılır.
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{bozuk');
  fs.writeFileSync(broken + '.bak', JSON.stringify({ ok: true }));
  assert.deepEqual(readJsonWithValidatedBackup(broken, {}), { ok: true });
});
