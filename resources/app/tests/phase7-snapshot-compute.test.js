'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),os=require('node:os');
const {createComputeService}=require('../server/lib/compute-service'),{jsonToBuffer}=require('../server/lib/large-json');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'bl-snapshot-compute-')),service=createComputeService({root});t.after(async()=>{await service.close();await fsp.rm(root,{recursive:true,force:true});});return {root,service};}
test('DS-08: snapshot encoding runs on the common pool and preserves exact JSON bytes',async t=>{
 const {service}=fixture(t),state={revision:7,records:Object.fromEntries(Array.from({length:3000},(_,i)=>['r'+i,{text:'ü\\n'.repeat(100),date:new Date('2026-01-01Z'),missing:undefined,nan:NaN,arr:[undefined,null,-0]}]))};
 const lease=await service.encodeLocalDbSnapshot(state);
 try{assert.ok(lease.metrics.threadId>0);assert.deepEqual(Buffer.from(lease.value.buffer),jsonToBuffer(state));assert.equal(lease.value.revision,7);}finally{lease.release();}
 assert.equal(service.stats().leasedOutputBytes,0);
});
test('DS-08: small snapshots retain their cheap local path',async t=>{
 const {service}=fixture(t),state={revision:0,records:{}};const lease=await service.encodeLocalDbSnapshot(state);
 try{assert.deepEqual(Buffer.from(lease.value.buffer),jsonToBuffer(state));assert.equal(service.stats().workerCount,0);}finally{lease.release();}
});
test('DS-08: a real pool capacity rejection retains the existing durable JSON capacity',async t=>{
 const {root}=fixture(t),{createComputePool}=require('../server/lib/compute-pool');
 const service=createComputeService({root,pool:createComputePool({memoryBudgetBytes:160*1024*1024})});t.after(()=>service.close());
 const state={revision:8,records:{large:{text:'x'.repeat(5*1024*1024)}}},lease=await service.encodeLocalDbSnapshot(state);
 try{assert.deepEqual(Buffer.from(lease.value.buffer),jsonToBuffer(state));assert.equal(lease.metrics.fallbackReason,'COMPUTE_JOB_TOO_LARGE');assert.equal(service.stats().workerCount,0);}finally{lease.release();}
});
for(const code of ['COMPUTE_QUEUE_BUSY','COMPUTE_TIMEOUT','COMPUTE_WORKER_FAILED'])test(`DS-08: ${code} cannot turn a valid checkpoint into a failed save`,async t=>{
 const {root}=fixture(t),service=createComputeService({root,pool:{run:async()=>{throw Object.assign(Error(code),{code});},close:async()=>{}}});t.after(()=>service.close());
 const state={revision:9,records:{large:{text:'x'.repeat(300000)}}},lease=await service.encodeLocalDbSnapshot(state);
 try{assert.deepEqual(Buffer.from(lease.value.buffer),jsonToBuffer(state));assert.equal(lease.metrics.fallbackReason,code);}finally{lease.release();}
});
test('DS-08: JSON-compatible toJSON values retain the pre-worker encoding contract',async t=>{
 const {service}=fixture(t),state={revision:10,records:{custom:{toJSON(){return {value:'compatible'};}}}};
 const lease=await service.encodeLocalDbSnapshot(state);try{assert.deepEqual(Buffer.from(lease.value.buffer),jsonToBuffer(state));assert.equal(lease.metrics.fallbackReason,'COMPUTE_INPUT_ENCODING');}finally{lease.release();}
});
/* 8.0.30 saha (2 GB BuyerLogLocal.db): işçi tahmini (96 MiB + 8×girdi) bütçeyi aştığı için iş her yazımda
   reddediliyordu, ama ondan ÖNCE durum v8.serialize ile ikinci bir ~2 GB tampona kopyalanıyordu. Önceki dosya
   boyutu kopyanın reddedileceğini kesin gösteriyorsa (v8 ≥ JSON'un yarısı varsayımı) kopya yapılmaz. */
test('a checkpoint whose previous file is far over the pool budget skips the transfer copy and keeps exact bytes',async t=>{
 const {root}=fixture(t),calls=[];
 const pool={run:async(...args)=>{calls.push(args);throw Object.assign(Error('x'),{code:'COMPUTE_JOB_TOO_LARGE'});},stats:()=>({memoryBudgetBytes:160*1024*1024}),setGeneration(){},close:async()=>{}};
 const service=createComputeService({root,pool});t.after(()=>service.close());
 // Fonksiyon v8.serialize'ı düşürür: kopya denenseydi neden COMPUTE_INPUT_ENCODING olurdu.
 const state={revision:11,records:{a:{text:'x'.repeat(300000),fn(){}}}};
 const lease=await service.encodeLocalDbSnapshot(state,{previousBytes:400*1024*1024});
 try{assert.deepEqual(Buffer.from(lease.value.buffer),jsonToBuffer(state));assert.equal(lease.metrics.fallbackReason,'COMPUTE_JOB_TOO_LARGE');assert.equal(calls.length,0);}finally{lease.release();}
 // Bütçeye sığabilecek önceki boyut eski yolu korur.
 const small=await service.encodeLocalDbSnapshot({revision:12,records:{a:{text:'x'.repeat(300000)}}},{previousBytes:1024*1024});
 try{assert.equal(calls.length,1);assert.equal(small.metrics.fallbackReason,'COMPUTE_JOB_TOO_LARGE');}finally{small.release();}
});
test('the local DB passes the previous snapshot size to the encoder',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'bl-snapshot-hint-'));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
 const file=path.join(root,'BuyerLogLocal.db'),hints=[];
 const {createLocalDb}=require('../server/lib/local-db');
 const db=createLocalDb(file,{walMaxBytes:1,encodeSnapshot:async(state,options={})=>{hints.push(options.previousBytes);return {value:{buffer:jsonToBuffer(state),revision:state.revision},release(){}};}});
 for(let i=0;i<4;i++)await db.queuePatch({id:'r'+i,patch:{v:i},origin:'test'});
 assert.ok(hints.length>=1,'snapshot written');
 assert.ok(hints.some(value=>Number.isSafeInteger(value)&&value>0),JSON.stringify(hints));
});
test('local DB section counts are numeric only and count every section without building key arrays',()=>{
 const {localDbSectionCounts}=require('../server/lib/local-db');
 const counts=localDbSectionCounts({records:{a:{secret:'x'},b:{}},events:{e1:{},e2:{},e3:{}},appliedEvents:{e1:{}},journal:[{},{}],conflicts:[{}],syncLedger:{eventIds:{x:1},acknowledgedEventIds:{}},tombstones:{t:1},appliedPackages:{p:1},assets:{},causalKnowledge:{d:3}});
 assert.deepEqual(counts,{records:2,tombstones:1,events:3,appliedEvents:1,appliedPackages:1,journal:2,journalSettled:0,journalOpen:2,conflicts:1,ledgerEventIds:1,ackEventIds:0,assets:0,causalKnowledge:1});
 assert.ok(Object.values(counts).every(Number.isInteger));
 assert.deepEqual(localDbSectionCounts(null).records,0);
 const server=fs.readFileSync(path.join(__dirname,'..','server','server.js'),'utf8');
 assert.match(server,/\[LOCAL_DB\] sections fileMiB=/);
});
// Bağımsız inceleme (8.0.30): üretim kablosu ipucunu düşürüyordu; iki yarı ayrı test edildiği için kaçtı.
test('production wiring forwards the encoder options (previous snapshot size) to the compute service',()=>{
 const server=fs.readFileSync(path.join(__dirname,'..','server','server.js'),'utf8');
 assert.match(server,/encodeSnapshot:\(state,options\)=>require\('\.\/lib\/compute-runtime'\)\.getComputeService\(\)\.encodeLocalDbSnapshot\(state,options\)/);
});
