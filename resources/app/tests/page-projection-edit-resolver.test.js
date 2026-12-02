'use strict';
/* Page projection edit hints use the real IAM authority (Moderator ASAS snapshot).
   2026-12: the CP Checklist authority resolver was removed with the checklist;
   the shared order-code edit resolver it was tested beside is kept. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { createRequire } = require('node:module');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-projection-edit-'));
Object.assign(process.env, { BUYER_LOG_SERVER_DATA_ROOT: root, BUYER_LOG_AUTH_DATA_ROOT: root, BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'), BUYER_LOG_CENTRAL_IAM_ENABLED: '0' });
const iam = require('../server/lib/iam-core');
const seed = iam.migrateStore({ schemaVersion: 8, _revision: 1,
  moderator: { id: 'moderator', role: 'moderator', systemRole: 'moderator', username: 'moderator', enabled: true },
  users: [{ id: 'a', role: 'buyer', systemRole: 'buyer', username: 'a', displayName: 'Buyer A', enabled: true, dataScope: { mode: 'CUSTOM', buyers: ['Buyer A'] } }],
  orderAccess: { '1001': [{ buyer: 'Buyer A' }], '1002': [{ buyer: 'Buyer B' }], '1003': [{ buyer: 'Buyer A' }, { buyer: 'Buyer B' }] },
});
fs.writeFileSync(path.join(root, 'user-access.json'), JSON.stringify(seed));
const userAccess = require('../server/lib/user-access').buildUserAccess({ ensureDataLoaded: async () => {}, getOrders: () => [] });
const serverPath = path.join(__dirname, '../server/server.js'), source = fs.readFileSync(serverPath, 'utf8');
function fn(name) { const at = source.indexOf('function ' + name + '('); assert.ok(at >= 0); return source.slice(at, source.indexOf('\n}', at) + 2); }
const rows = [1001, 1002, 1003].map(code => ({ 'Order Code': code, 'Model Name': 'MODEL-' + code, 'PLM ID': code + 10000, 'C.Code': '01', Buyer: 'Buyer A' }));
const context = { require: createRequire(serverPath), Map, Set, userAccess };
vm.createContext(context);
vm.runInContext(['orderRowsForCode', 'canUserEditOrderCode'].map(fn).join('\n'), context);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
test('on-demand projection edit hints compute permission once per projection and keep foreign/mixed ownership closed',()=>{
 vm.runInContext(fn('pageProjectionEditResolver'),context);
 const hasPermission=userAccess.hasPermission;let calls=0;
 userAccess.hasPermission=(...args)=>{calls++;return hasPermission(...args);};
 try{
  const profile=userAccess.profileById('moderator'),canEdit=context.pageProjectionEditResolver(profile);for(let i=0;i<1000;i++)assert.equal(canEdit(rows[i%3]),true);assert.equal(calls,1);
  const buyer=context.pageProjectionEditResolver(userAccess.profileById('a'));assert.equal(buyer(rows[0]),true);assert.equal(buyer(rows[1]),false);assert.equal(buyer(rows[2]),false);assert.equal(context.pageProjectionEditResolver(null)(rows[0]),false);
  const denied=context.pageProjectionEditResolver(userAccess.profileById('a'));assert.equal(denied(rows[1]),false,'new invocation must not reuse the previous moderator result');
 }finally{userAccess.hasPermission=hasPermission;}
});
