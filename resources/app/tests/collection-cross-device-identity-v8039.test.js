'use strict';

/*
 * 8.0.39 — 10 BİLGİSAYAR / ORTAK AĞ KLASÖRÜ E2E BULGULARI (Koleksiyon)
 *
 * scripts/sync-e2e/e2e10-ui.cjs ile 10 ayrı kurulum + tek hub + gerçek tarayıcıda
 * yeniden üretildi (REPORT-e2e10.md):
 *   K1 (P0) Farklı bilgisayarlarda aynı anda eklenen yeni satırlar aynı kimliği
 *      (1000, 1001) alıyor. Replikasyon birini yeni kimliğe taşırken eski kimlikten
 *      türeyen `mg_single_*` grubunu ve variantId'yi koruyordu → iki kullanıcının
 *      modeli aynı grubun ana/varyantı oldu. Yeni satırın revizyonu da cihazlar
 *      arası aynı olduğundan istemcinin eski kimlikle yazımı CAS'ı geçip başka
 *      kullanıcının modelinin üzerine yazıyordu → 20 eklemeden 9'u kayıp, 4 çift.
 *   K2/K3 (P1) Paylaşılan sayfada satır revizyonu çakışması istemciyi kalıcı
 *      "kaydedilemedi" durumuna sokuyor ya da düzenleme sessizce düşüyordu.
 *   K4 (P2) Eşzamanlı yapı değişikliğinde silinen üretici/sütun geri geliyordu.
 *   K6 (P3) Silinmiş satırın çakışmasında "benim değerim" yazmadan 'incoming'
 *      kapanıyordu; "silinmeyi kabul et" satırı silmiyordu.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-identity-v8039-'));
Object.assign(process.env, {
  BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'server'),
  BUYER_LOG_DATA_ROOT: path.join(root, 'app'),
  BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'),
  BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'),
});
const store = require('../server/lib/collection-workspaces');
const { mergeCollectionWorkspaces, createCollectionReplication } = require('../server/lib/collection-replication');
const { loadAppMainFunctions } = require('./helpers/app-main-functions');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const clone = value => JSON.parse(JSON.stringify(value));
const APP_MAIN = fs.readFileSync(path.join(__dirname, '../public/app-main.js'), 'utf8');
const SERVER = fs.readFileSync(path.join(__dirname, '../server/server.js'), 'utf8');
const ROUTES = fs.readFileSync(path.join(__dirname, '../server/routes/oab-batch-routes.js'), 'utf8');
const WORKER = fs.readFileSync(path.join(__dirname, '../server/collection-save-worker.js'), 'utf8');

const seed = [{ id: 1, modelKod: 'SEED', not: 'initial', _rev: 1 }];
const base = { ownerId: 'owner', rows: clone(seed), nextId: 1000, _revision: 1, manufacturers: [], customColumns: [] };

test('K1: replikasyon kimlik çakışmasında taşınan satır eski kimlikten türeyen grubu/varyantı taşımaz', () => {
  const local = { ...clone(base), _revision: 2, nextId: 1001, rows: [...clone(seed), { id: 1000, recordId: 'rec-U0', modelKod: 'U0-A', modelGroupId: 'mg_single_h1000', modelGroupRole: 'single', variantId: 'variant_h1000', _rev: 2 }] };
  const remote = { ...clone(base), _revision: 2, nextId: 1001, rows: [...clone(seed), { id: 1000, recordId: 'rec-U1', modelKod: 'U1-A', modelGroupId: 'mg_single_h1000', modelGroupRole: 'single', variantId: 'variant_h1000', _rev: 2 }] };
  const { workspace, conflicts } = mergeCollectionWorkspaces(clone(base), local, remote);
  assert.deepEqual(conflicts, []);
  const u0 = workspace.rows.find(row => row.recordId === 'rec-U0'), u1 = workspace.rows.find(row => row.recordId === 'rec-U1');
  assert.equal(u1.id, 1000);
  assert.notEqual(u0.id, 1000, 'yerel model yeni kimliğe taşınır');
  assert.equal(u0.modelGroupId, undefined, 'tekil grup eski kimlikten türediği için düşer');
  assert.equal(u0.variantId, undefined, 'varyant kimliği düşer');
  assert.equal(u1.modelGroupId, 'mg_single_h1000', 'kimliğini koruyan satırın grubu değişmez');
});

test('K1: yeni satır istemcinin kalıcı kaydını taşır; kopya kayıt yeni kayıt alır', () => {
  const current = { ...clone(base), rows: [...clone(seed), { id: 2, recordId: 'rec-A', modelKod: 'A', _rev: 1 }] };
  const result = store.applyRowChanges(current, { upserts: [{ id: 1000, recordId: 'rec-new', modelKod: 'NEW' }, { id: 1003, recordId: 'rec-new', modelKod: 'TWIN' }, { id: 1001, recordId: 'rec-A', modelKod: 'COPY' }], deletes: [], expectedExistingIds: [], expectedNewIds: ['1000', '1001', '1003'], nextId: 1004 });
  assert.equal(result.saved.rows.find(row => row.id === 1000).recordId, 'rec-new');
  const twin = result.applied.find(item => String(item.id) === '1003');
  assert.ok(twin.recordId && twin.recordId !== 'rec-new', 'aynı partide kaydı kopyalanan satır yeni kayıt alır ve istemciye bildirilir');
  assert.equal(result.saved.rows.some(row => row.id === 1001), false, 'sayfada başka kimlikte duran kayıt ikinci kez eklenmez');
  const relocated = result.conflicts.find(item => String(item.id) === '1001');
  assert.equal(relocated.reason, 'row-identity');
  assert.equal(relocated.current, null);
  assert.equal(relocated.relocated.id, '2');
});

test('K1: kaydı olmayan eski satıra başka kaydın düzenlemesi yazılmaz; silinmiş sanılan taşınmış satır çoğaltılmaz', () => {
  const legacy = store.applyRowChanges({ ...clone(base), rows: [{ id: 1000, modelKod: 'LEGACY', _rev: 2 }, { id: 1002, recordId: 'rec-U0', modelKod: 'U0', _rev: 3 }] },
    { upserts: [{ id: 1000, recordId: 'rec-U0', modelKod: 'U0-EDIT', _rev: 2 }], deletes: [], expectedExistingIds: ['1000'], expectedNewIds: [], nextId: 1003 });
  assert.equal(legacy.saved.rows.find(row => row.id === 1000).modelKod, 'LEGACY', 'kaydı olmayan satır da başka kaydın düzenlemesiyle ezilmez');
  assert.equal(legacy.conflicts[0].reason, 'row-identity');
  assert.equal(legacy.conflicts[0].relocated.id, '1002');
  const restored = store.applyRowChanges({ ...clone(base), rows: [{ id: 1002, recordId: 'rec-U0', modelKod: 'U0', _rev: 3 }] },
    { upserts: [{ id: 1000, recordId: 'rec-U0', modelKod: 'U0', not: 'mine', _rev: 2 }], deletes: [], expectedExistingIds: ['1000'], expectedNewIds: [], nextId: 1003, mergeOnRevisionConflict: true, rowBases: { 1000: { fields: {}, absent: ['not'] } } });
  assert.equal(restored.saved.rows.length, 1, 'taşınmış kayıt silinmiş sanılıp ikinci kez geri getirilmez');
  assert.equal(restored.conflicts[0].reason, 'row-identity');
  assert.equal(restored.conflicts[0].relocated.id, '1002');
});

test('K1: başka kaydın üzerine eski kimlikle yazım reddedilir ve kaydın taşındığı kimlik bildirilir', () => {
  // Cihaz A'nın yerel sunucusu replikasyondan sonra: 1000 = U1'in modeli, U0'ın modeli 1002'ye taşındı.
  // İki yeni satırın revizyonu cihazlar arası aynı (2): eskiden bu yazım CAS'ı geçiyordu.
  const current = { ...clone(base), _revision: 3, rows: [...clone(seed), { id: 1000, recordId: 'rec-U1', modelKod: 'U1-A', _rev: 2 }, { id: 1002, recordId: 'rec-U0', modelKod: 'U0-A', _rev: 3 }] };
  const result = store.applyRowChanges(clone(current), { upserts: [{ id: 1000, recordId: 'rec-U0', modelKod: 'U0-A-RENAMED', _rev: 2 }], deletes: [], expectedExistingIds: ['1000'], expectedNewIds: [], nextId: 1003 });
  assert.equal(result.changed, false);
  assert.equal(result.saved.rows.find(row => row.id === 1000).modelKod, 'U1-A', 'başka kullanıcının modeli ezilmez');
  assert.equal(result.conflicts[0].reason, 'row-identity');
  assert.equal(result.conflicts[0].relocated.id, '1002');
});

test('K1: kaydı göndermeyen düzenleme mevcut kaydı korur', () => {
  const current = { ...clone(base), rows: [{ id: 1, recordId: 'rec-1', modelKod: 'SEED', _rev: 1 }] };
  const result = store.applyRowChanges(current, { upserts: [{ id: 1, modelKod: 'SEED', not: 'x', _rev: 1 }], deletes: [], expectedExistingIds: ['1'], expectedNewIds: [], nextId: 2 });
  assert.equal(result.saved.rows[0].recordId, 'rec-1');
});

const NAMES = ['kolRowKey', 'kolRowEqual', 'kolValueEqual', 'kolRowChangedFromBase', 'kolMergeLocalRowDelta', 'kolCloneConflictValue', 'kolReportConflicts',
  'kolRowIndexById', 'kolResetLocalHistory', 'kolRekeyLocalRow', 'kolAllocRowId', 'kolKnownMaxRowId', 'kolDecorateRowChange', 'kolRecordOf', 'kolNewRecordId', 'kolRowBaseDelta', 'kolCollectChanges', 'kolStructureSignature',
  'kolRetargetRowDom', 'kolSameRecordContent', 'kolAdoptRelocatedNewRow', 'kolVacateRowIdFor'];
function client({ rows, baseRows = rows, own = false, nextId = 2000 }) {
  const globals = {
    kolRows: clone(rows), kolNextId: nextId, kolWorkspaceOwnerId: 'owner', kolWorkspaceMode: 'single', kolWorkspaceRevision: 3,
    kolBaseline: { ownerId: 'owner', rows: new Map(baseRows.map(row => [String(row.id), clone(row)])), structure: '', expectedNewIds: new Set(), expectedExistingIds: new Set() },
    kolRowIdFloorCache: { rows: null, length: -1, max: 0, baseline: null, baselineSize: -1, baselineMax: 0 },
    kolSelected: new Set(), kolTransientTopRowId: null, kolRemotePatchLog: [], kolUndoStack: [], kolUndoSummaryStack: [], kolRedoStack: [], kolRedoSummaryStack: [],
    kolCustomCols: [], kolManufacturers: [], kolLflCountryExclusions: [],
    kolPersistableRow: row => ({ ...row }), kolNormalizeModelGroups: list => list, migrateKolRow: row => ({ ...row }), kolStatusEntries: () => [], kolManufacturersForPersistence: () => [],
    kolIsOwnWorkspace: () => own, kolPersistPendingWorkspace: () => true, updateKolUndoRedoButtons: () => {}, showToast: () => {},
    appLang: 'tr', JSON, Map, Set, Number, String, Math, Object, Array, Date, crypto: globalThis.crypto, window: {},
  };
  const api = loadAppMainFunctions(NAMES, globals);
  api.context.kolBaseline.structure = api.kolStructureSignature();
  return api;
}

test('K1: istemci yeni satıra kalıcı kayıt verir; kopya satır kaynağın kaydını taşımaz', () => {
  const api = client({ rows: [{ id: 1, recordId: 'rec-1', modelKod: 'SEED', _rev: 1 }, { id: 2, recordId: 'rec-1', modelKod: 'COPY' }, { id: 3, modelKod: 'NEW' }], baseRows: [{ id: 1, recordId: 'rec-1', modelKod: 'SEED', _rev: 1 }], own: true });
  const change = api.kolDecorateRowChange(api.kolCollectChanges());
  const records = change.upserts.map(row => row.recordId);
  assert.equal(records.length, 2);
  assert.ok(records.every(Boolean) && !records.includes('rec-1') && records[0] !== records[1]);
  assert.equal(api.context.kolRows[2].recordId, records[1], 'atanan kayıt tablodaki satıra da yazılır');
  assert.equal(change.mergeOnRevisionConflict, undefined, 'kendi sayfasında istemci yeniden uygular');
});

test('K1: yanıtı kaybolan yeni satır aynı kayıtla yeniden gönderilir (kendi satırı çoğaltılmaz)', () => {
  const api = client({ rows: [{ id: 1, recordId: 'rec-1', modelKod: 'SEED', _rev: 1 }, { id: 5, modelKod: 'NEW' }], baseRows: [{ id: 1, recordId: 'rec-1', modelKod: 'SEED', _rev: 1 }], own: true });
  const first = api.kolDecorateRowChange(api.kolCollectChanges()).upserts[0].recordId;
  const retry = api.kolDecorateRowChange(api.kolCollectChanges()).upserts[0].recordId;
  assert.equal(retry, first);
  const reloaded = client({ rows: [{ id: 1, recordId: 'rec-1', modelKod: 'SEED', _rev: 1 }, { id: 5, recordId: first, modelKod: 'NEW' }], baseRows: [{ id: 1, recordId: 'rec-1', modelKod: 'SEED', _rev: 1 }], own: true });
  assert.equal(reloaded.kolDecorateRowChange(reloaded.kolCollectChanges()).upserts[0].recordId, first, 'sayfa yenilendikten sonra da kayıt korunur');
});

test('K1: row-identity yanıtı yerel modeli taşındığı kimliğe yerel farkıyla geçirir, diğer modeli gösterir', () => {
  const mineBase = { id: 1000, recordId: 'rec-U0', modelKod: 'U0-A', not: '', modelGroupId: 'mg_single_h1000', _rev: 2 };
  const api = client({ rows: [{ ...mineBase, not: 'mine' }], baseRows: [mineBase] });
  const other = { id: 1000, recordId: 'rec-U1', modelKod: 'U1-A', not: '', _rev: 2 };
  const moved = { id: 1002, recordId: 'rec-U0', modelKod: 'U0-A', not: '', _rev: 3 };
  assert.equal(api.kolReportConflicts([{ id: '1000', reason: 'row-identity', current: other, relocated: { id: '1002', row: moved } }]), true);
  const rows = api.context.kolRows;
  assert.deepEqual(rows.map(row => `${row.id}:${row.recordId}:${row.modelKod}:${row.not}`).sort(), ['1000:rec-U1:U1-A:', '1002:rec-U0:U0-A:mine']);
  assert.equal(rows.find(row => row.id === 1002).modelGroupId, undefined, 'eski kimliğin tekil grubu taşınmaz');
  const change = api.kolCollectChanges();
  assert.deepEqual(clone(change.upserts.map(row => `${row.id}:${row._rev}:${row.not}`)), ['1002:3:mine'], 'yalnız taşınan kayıt CAS ile güncellenir');
});

test('K1: yeni satırın kaydı başka kimlikte: içerik aynıysa taşınan satır benimsenir, farklıysa yeni kayıtla ayrı model kalır', () => {
  const seedRow = { id: 1, recordId: 'rec-1', modelKod: 'SEED', _rev: 1 };
  const same = client({ rows: [seedRow, { id: 5, recordId: 'rec-N', modelKod: 'NEW', variantId: 'v5' }], baseRows: [seedRow] });
  assert.equal(same.kolReportConflicts([{ id: '5', reason: 'row-identity', current: null, relocated: { id: '7', row: { id: 7, recordId: 'rec-N', modelKod: 'NEW', _rev: 2 } } }]), true);
  assert.deepEqual(same.context.kolRows.map(row => `${row.id}:${row.recordId}`), ['1:rec-1', '7:rec-N'], 'yanıtı kaybolan kendi satırımız çoğaltılmaz');
  const after = same.kolCollectChanges();
  assert.deepEqual([after.upserts?.length || 0, after.deletes?.length || 0], [0, 0], 'benimsenen satır yeniden gönderilmez, eski kimlik silinmez');
  const copy = client({ rows: [seedRow, { id: 5, recordId: 'rec-1', modelKod: 'COPY' }], baseRows: [seedRow] });
  copy.kolReportConflicts([{ id: '5', reason: 'row-identity', current: null, relocated: { id: '1', row: seedRow } }]);
  const rows = copy.context.kolRows;
  assert.deepEqual(rows.map(row => `${row.id}:${row.modelKod}`), ['1:SEED', '5:COPY'], 'farklı içerikli model kaynağın üzerine taşınmaz');
  assert.ok(rows[1].recordId && rows[1].recordId !== 'rec-1', 'ayrı model yeni kayıt alır');
});

test('K1: kimliği başka kayda geçen yeni satır yalnız içerik aynıysa taşınan kayıtla eşleşir', () => {
  const api = client({ rows: [{ id: 1000, recordId: 'rec-S', modelKod: 'COPY-EDITED' }], baseRows: [] });
  api.context.kolBaseline.expectedNewIds.add('1000');
  const other = { id: 1000, recordId: 'rec-X', modelKod: 'X', _rev: 2 };
  api.kolReportConflicts([{ id: '1000', reason: 'row-identity', current: other, relocated: { id: '1', row: { id: 1, recordId: 'rec-S', modelKod: 'SOURCE', _rev: 4 } } }]);
  const rows = api.context.kolRows;
  assert.equal(rows.find(row => row.id === 1000).modelKod, 'X');
  const mine = rows.find(row => row.modelKod === 'COPY-EDITED');
  assert.ok(mine && mine.id !== 1 && mine.id !== 1000 && mine.recordId !== 'rec-S', 'kopya kaynak modelin (1) üzerine yazılmaz');
  assert.equal(api.context.kolBaseline.rows.has('1'), false, 'kaynak satır bu istemcide düzenlenmiş sayılmaz');
});

test('K1: taşınan kayıt, yeni kimliğinde duran kaydedilmemiş yeni satırı silmez (açık düzenleyici o satırla gider)', () => {
  const mineBase = { id: 1000, recordId: 'rec-A', modelKod: 'A', _rev: 3 };
  const api = client({ rows: [{ id: 1001, recordId: 'rec-B', modelKod: '', not: 'B-token' }, { ...mineBase, not: 'edit' }], baseRows: [mineBase] });
  api.context.kolBaseline.expectedNewIds.add('1001');
  api.kolReportConflicts([{ id: '1000', reason: 'row-identity', current: { id: 1000, recordId: 'rec-X', modelKod: 'X', _rev: 4 }, relocated: { id: '1001', row: { id: 1001, recordId: 'rec-A', modelKod: 'A', _rev: 5 } } }]);
  const rows = api.context.kolRows;
  assert.deepEqual(rows.map(row => `${row.recordId}:${row.modelKod}:${row.not || ''}`).sort(), ['rec-A:A:edit', 'rec-B::B-token', 'rec-X:X:']);
  const b = rows.find(row => row.recordId === 'rec-B');
  assert.ok(b.id !== 1001 && b.id !== 1000, 'yeni satır taşınan kaydın kimliğinden çıkar');
  assert.equal(api.context.kolBaseline.expectedNewIds.has(String(b.id)), true);
});

test('Geri al / korunan satır: sunucu satırı benimsenince geçmiş sıfırlanır, gönderimden sonra silinen birleşik satır geri gelmez', () => {
  assert.match(APP_MAIN, /if\(adoptedServerRows\)kolResetLocalHistory\(\);/);
  assert.match(APP_MAIN, /else if\(item\.kind==='kept'\)\{kolRows\.push\(server\);index=kolRows\.length-1;\}/);
});

test('K1: çoklu görünüm başka kaydın satırına düzenleme birleştirmez; taşınan kayda yazar', () => {
  assert.match(APP_MAIN, /if\(conflict\.reason==='row-identity'&&conflict\.current\)\{/);
  assert.match(APP_MAIN, /if\(moved\.length\)await kolSaveMultiMovedRows\(ownerId,moved,outcome\);/);
  assert.match(APP_MAIN, /expectedExistingIds:upserts\.map\(row=>String\(row\.id\)\),expectedNewIds:\[\]/);
});

test('K2/K3: paylaşılan sayfada satır revizyonu çakışması alan bazında birleşir; aynı alan çakışmaya yazılır', () => {
  const stored = { id: 1, recordId: 'rec-1', modelKod: 'SEED', not: 'initial', qty: 200, season: 'S27', _rev: 3 };
  const current = { ...clone(base), rows: [stored] };
  const result = store.applyRowChanges(clone(current), {
    upserts: [{ id: 1, recordId: 'rec-1', modelKod: 'SEED', not: 'editor note', qty: 100, season: 'W27', _rev: 1 }], deletes: [], expectedExistingIds: ['1'], expectedNewIds: [], nextId: 2,
    mergeOnRevisionConflict: true, rowBases: { 1: { fields: { not: 'initial', season: 'W26' }, absent: [] } },
  });
  assert.deepEqual(result.conflicts, []);
  const row = result.saved.rows[0];
  assert.equal(row.not, 'editor note', 'diğer tarafın değiştirmediği alan uygulanır');
  assert.equal(row.qty, 200, 'yerelde değişmeyen alan ezilmez');
  assert.equal(row.season, 'S27', 'aynı alanda önce kaydedilen değer kalır');
  assert.equal(row._rev, 4);
  assert.deepEqual(result.mergeConflicts.map(item => [item.field, item.current, item.incoming]), [['season', 'S27', 'W27']]);
  assert.equal(result.applied[0].kind, 'merged');
});

test('K2/K3: paylaşılan sayfada silme ile düzenleme yarışı replikasyonla aynı kuralla çözülür', () => {
  const kept = store.applyRowChanges({ ...clone(base), rows: [{ id: 1, modelKod: 'SEED', not: 'edited', _rev: 3 }] }, { upserts: [], deletes: [{ id: 1, _rev: 1 }], expectedExistingIds: [], expectedNewIds: [], nextId: 2, mergeOnRevisionConflict: true, rowBases: {} });
  assert.equal(kept.saved.rows.length, 1, 'eşzamanlı düzenlenen satır silinmez');
  assert.equal(kept.applied[0].kind, 'kept');
  assert.deepEqual(kept.mergeConflicts.map(item => [item.field, item.incoming]), [['_deleted', 'yerelde silindi']]);
  const restored = store.applyRowChanges({ ...clone(base), rows: [] }, { upserts: [{ id: 1, modelKod: 'SEED', not: 'mine', _rev: 1 }], deletes: [], expectedExistingIds: ['1'], expectedNewIds: [], nextId: 2, mergeOnRevisionConflict: true, rowBases: { 1: { fields: { not: 'initial' }, absent: [] } } });
  assert.equal(restored.saved.rows[0].not, 'mine', 'başka kullanıcının sildiği satıra girilen değer kaybolmaz');
  assert.deepEqual(restored.mergeConflicts.map(item => [item.field, item.current, item.incoming]), [['_deleted', 'uzakta silindi', 'yerelde değiştirildi']]);
  assert.equal(restored.rowPatches[0].kind, 'added');
});

test('K2/K3: paylaşılan sayfada istemci değişen alanların tabanını gönderir ve birleşik satırı benimser', () => {
  const baseRow = { id: 1, recordId: 'rec-1', modelKod: 'SEED', not: 'initial', season: 'W26', _rev: 1 };
  const api = client({ rows: [{ ...baseRow, not: 'editor note' }], baseRows: [baseRow] });
  const change = api.kolDecorateRowChange(api.kolCollectChanges());
  assert.equal(change.mergeOnRevisionConflict, true);
  assert.deepEqual(clone(change.rowBases), { 1: { fields: { not: 'initial' }, absent: [] } });
  assert.match(APP_MAIN, /if\(item\.row&&\(item\.kind==='merged'\|\|item\.kind==='kept'\)\)\{\s*const server=migrateKolRow/);
  assert.match(APP_MAIN, /if\(change&&!options\.preparedChange\)kolDecorateRowChange\(change\);/);
  assert.match(WORKER, /mergeConflicts: result\.mergeConflicts/);
  assert.match(ROUTES, /recordCollectionMergeConflicts\(ownerId, mergeConflicts\)/, 'kaybeden değer Senkron çakışmalarına yazılır');
  assert.match(ROUTES, /\.\.\.\(unrecordedMergeConflicts\.length \? \{ unrecordedMergeConflicts \} : \{\}\)/, 'yazılamayan çakışma yanıtta döner');
  assert.match(APP_MAIN, /Array\.isArray\(data\.unrecordedMergeConflicts\)&&data\.unrecordedMergeConflicts\.length/);
  assert.match(SERVER, /recordCollectionMergeConflicts: \(ownerId, conflicts\) => collectionReplication\.recordLocalMergeConflicts\(ownerId, conflicts\)/);
});

test('K4: eşzamanlı yapı değişikliğinde silinen üretici/sütun geri gelmez', () => {
  const b = { ...clone(base), manufacturers: [{ name: 'M1' }, { name: 'M2' }, { name: 'M3' }], customColumns: [{ k: 'c1' }, { k: 'c2' }] };
  const local = { ...clone(b), _revision: 2, manufacturers: [{ name: 'M1' }, { name: 'M2' }, { name: 'M3' }, { name: 'MX' }], customColumns: [{ k: 'c1' }, { k: 'c2' }, { k: 'c3' }] };
  const remote = { ...clone(b), _revision: 2, manufacturers: [{ name: 'M1' }, { name: 'M2' }], customColumns: [{ k: 'c1' }] };
  const { workspace } = mergeCollectionWorkspaces(clone(b), local, remote);
  assert.deepEqual(workspace.manufacturers.map(item => item.name), ['M1', 'M2', 'MX']);
  assert.deepEqual(workspace.customColumns.map(item => item.k), ['c1', 'c3']);
  const both = mergeCollectionWorkspaces(clone(b), { ...clone(b), _revision: 2, manufacturers: [{ name: 'M1' }, { name: 'M3' }] }, { ...clone(b), _revision: 2, manufacturers: [{ name: 'M1' }, { name: 'M2' }] }).workspace;
  assert.deepEqual(both.manufacturers.map(item => item.name), ['M1'], 'iki taraftaki iki silme de korunur');
  const noBase = mergeCollectionWorkspaces(null, { ...clone(b), manufacturers: [{ name: 'A' }] }, { ...clone(b), manufacturers: [{ name: 'B' }] }).workspace;
  assert.deepEqual(noBase.manufacturers.map(item => item.name), ['B', 'A'], 'tabansız birleşimde hiçbir öğe düşmez');
  const cols = { ...clone(base), customColumns: [{ k: 'c1', label: 'Eski' }, { k: 'c2', label: 'İki' }] };
  const editVsDelete = mergeCollectionWorkspaces(clone(cols), { ...clone(cols), _revision: 2, customColumns: [{ k: 'c1', label: 'Yeni' }, { k: 'c2', label: 'İki' }] }, { ...clone(cols), _revision: 2, customColumns: [{ k: 'c2', label: 'İki' }] }).workspace;
  assert.deepEqual(editVsDelete.customColumns.map(item => item.label), ['İki', 'Yeni'], 'bir tarafta silinen öğe diğer tarafta düzenlendiyse düzenleme kalır');
});

test('K6: çakışma çözümü gerçek sonucu kaydeder', async () => {
  const replication = createCollectionReplication({ workspaces: { loadWorkspace: () => ({}), replaceWorkspaceReplica: async () => ({}) }, permissions: { accessLevel: () => 'edit' }, trialPolicy: { assertConfirmed() {} } });
  await replication.recordLocalMergeConflicts('owner', [{ rowId: '7', field: 'not', current: 'a', incoming: 'b' }, { rowId: '8', field: '_deleted', current: 'uzakta silindi', incoming: 'yerelde değiştirildi' }]);
  const [first, second] = await replication.listMergeConflicts(['owner']);
  const deletedRow = await replication.resolveMergeConflict(first.conflictId, 'incoming', async () => 'row-deleted');
  assert.equal(deletedRow.resolution, 'row-deleted', 'silinmiş satıra değer yazılmış gibi kapanmaz');
  let applied = null;
  const keepMine = await replication.resolveMergeConflict(second.conflictId, 'current', async (item, choice) => { applied = choice; });
  assert.equal(applied, null, '"Benimkini koru" korunan satırı silmez, hiçbir şey yazmaz');
  assert.equal(keepMine.resolution, 'current');
  assert.match(SERVER, /if \(current && choice === 'incoming' && conflict\.incoming === 'yerelde silindi'\) change/);
  assert.match(SERVER, /\} else if \(!current\) \{\s*return 'row-deleted';/);
});

test('K5: ertelenen uzak değişiklik olay kaçırılsa da düzenleyici kapanınca uygulanır; kirli durumda düşürülmez', () => {
  assert.match(APP_MAIN, /if\(kolHasActiveWorkspaceEditor\(\)\|\|kolWorkspaceSaving\|\|kolWorkspaceSaveTimer\)\{kolWatchDeferredRemoteChanges\(\);return;\}\s*kolResumeDeferredRemoteChanges\(\);/);
  assert.match(APP_MAIN, /kolRemoteReloadPendingOwner=ownerId;\s*return;\s*\}\s*if\(kolHasActiveWorkspaceEditor\(\)\)\{kolRemoteReloadPendingOwner=ownerId;kolWatchDeferredRemoteChanges\(\);return;\}/);
  assert.match(APP_MAIN, /kolDeferredPatches=deferred;\s*if\(deferred\.length\)kolWatchDeferredRemoteChanges\(\);/);
});

test('K5: klavyeyle tamamlanan kayıttan sonra ertelenen uzak değişiklik beklemez', () => {
  assert.match(APP_MAIN, /if\(result&&result\.ok&&!result\.pending&&!kolHasActiveWorkspaceEditor\(\)\)kolResumeDeferredRemoteChanges\(\);/);
});
