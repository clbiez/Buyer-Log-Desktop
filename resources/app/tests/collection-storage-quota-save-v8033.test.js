'use strict';
/* 8.0.33 saha: sunucu kesintisinde Koleksiyon satırları görselleri base64 taşıdığı için tarayıcı
   deposu kotası doldu ("exceeded the quota"). saveKolRows yerel önbellek yazımı fırlatınca catch'e
   düşüyor ve sunucu kaydını kuyruğa alan kolQueueWorkspaceSave HİÇ çağrılmıyordu: değişiklik yalnız
   ekranda kalıyor, sunucu dönse de kaydedilmiyordu. Yerel kopya önbellektir; sunucu kaydı her durumda
   kuyruğa girer ve kullanıcı uygulamayı kapatmaması için uyarılır. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
const start = APP.indexOf('function saveKolRows(){');
const source = APP.slice(start, APP.indexOf('\n}\n', start) + 3);

function run({ quota }) {
  const calls = [];
  const quotaError = () => { throw Object.assign(new Error("Setting the value of 'x' exceeded the quota."), { name: 'QuotaExceededError' }); };
  const context = {
    appLang: 'tr', kolBulkPreparing: false, kolWorkspaceCanEdit: true, kolWorkspaceMode: 'single', kolWorkspaceSaving: false,
    kolRows: [{ id: 1 }], kolWorkspaceOwnerId: 'u1', kolManufacturers: [], kolCustomCols: [], kolNextId: 2, kolWorkspaceRevision: 3,
    KOL_STORAGE_KEY: 'lcw.koleksiyon.rows.v1', JSON, Date,
    kolNormalizeModelGroups: rows => rows, kolMultiCanEditAny: () => false, kolMultiSaveRows: () => true,
    kolWorkspaceLocalKey: owner => 'local:' + owner, kolManufacturersForPersistence: () => [], kolStatusEntries: () => [],
    BLStorage: { setItem: quota ? quotaError : () => calls.push('cache') },
    localStorage: { setItem: quota ? quotaError : () => calls.push('local') },
    kolPersistPendingWorkspace: status => { calls.push('pending:' + status); return !quota; },
    kolQueueWorkspaceSave: () => calls.push('server'),
    scheduleOverviewCollectionSummaryRender: () => calls.push('render'),
    showToast: message => calls.push('toast:' + message),
  };
  vm.createContext(context);
  vm.runInContext(source + '\nresult = saveKolRows();', context);
  return { result: context.result, calls };
}

test('a full browser storage quota still queues the server save and warns not to close the app', () => {
  const { result, calls } = run({ quota: true });
  assert.ok(calls.includes('server'), 'server save must be queued even when the local cache write fails');
  assert.ok(calls.some(call => call.startsWith('pending:')), 'pending marker is still attempted');
  assert.equal(result, true);
  const toast = calls.find(call => call.startsWith('toast:'));
  assert.ok(toast && /sunucuya/.test(toast) && /kapatma/.test(toast), toast);
});

test('a normal save writes the local cache and queues the server save without a warning', () => {
  const { result, calls } = run({ quota: false });
  assert.deepEqual(calls.filter(call => ['cache', 'local', 'server'].includes(call)), ['cache', 'local', 'server']);
  assert.equal(calls.some(call => call.startsWith('toast:')), false);
  assert.equal(result, true);
});

test('the quota warning is not repeated on every edit', () => {
  const ctxCalls = [];
  const APP2 = source + '\nfirst = saveKolRows(); second = saveKolRows();';
  const quotaError = () => { throw new Error('exceeded the quota'); };
  const context = { appLang: 'en', kolBulkPreparing: false, kolWorkspaceCanEdit: true, kolWorkspaceMode: 'single', kolWorkspaceSaving: false, kolRows: [], kolWorkspaceOwnerId: 'u1',
    kolManufacturers: [], kolCustomCols: [], kolNextId: 1, kolWorkspaceRevision: 1, KOL_STORAGE_KEY: 'k', JSON, Date,
    kolNormalizeModelGroups: rows => rows, kolWorkspaceLocalKey: () => 'l', kolManufacturersForPersistence: () => [], kolStatusEntries: () => [],
    BLStorage: { setItem: quotaError }, localStorage: { setItem: quotaError }, kolPersistPendingWorkspace() {}, kolQueueWorkspaceSave: () => ctxCalls.push('server'),
    scheduleOverviewCollectionSummaryRender() {}, showToast: message => ctxCalls.push('toast:' + message) };
  vm.createContext(context); vm.runInContext(APP2, context);
  assert.equal(ctxCalls.filter(call => call === 'server').length, 2);
  assert.equal(ctxCalls.filter(call => call.startsWith('toast:')).length, 1);
  assert.match(ctxCalls.find(call => call.startsWith('toast:')), /still being saved to the server/);
});
