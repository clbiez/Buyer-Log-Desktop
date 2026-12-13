'use strict';
/* Kişisel sabitleme × okuma modeli: sorgu sırası, penceresi ve toplamı değişmez;
   sonuca yalnız sabitlenenlerin konumu/satırları eklenir (filtre dışı -1). */
const test=require('node:test');
const assert=require('node:assert/strict');
const shared=require('../public/read-model-query');
const engine=require('../server/lib/read-model/query-engine');
const cpQuery=require('../server/lib/read-model/cp-query');
const {rowLineKey}=require('../server/lib/parse');

const COLUMNS=[{k:'Order Code',type:'ro'},{k:'Model Name',type:'ro'},{k:'C.Code',type:'ro'},{k:'STATUS',type:'ro'},{k:'Order Quantity',type:'num'}];
function row(id,code,model,colour,status,qty){return {_id:id,'Order Code':code,'Model Name':model,'C.Code':colour,STATUS:status,'Order Quantity':qty};}
const ROWS=[
  row(1,'1001','Model A','C01','Üretimde',300),
  row(2,'1002','Model B','C02','Depoda',100),
  row(3,'1003','Model Ç','C03','Üretimde',500),
  row(4,'1004','Model D','C04','Üretimde',200),
  row(5,'01005','Model E','C05','Depoda',400),
];
const keyOf=r=>rowLineKey(r);
const pinnedError=error=>error&&error.code==='READ_MODEL_QUERY_INVALID'&&/pinned/.test(String(error.detail||''));

test('orders query: pinned info is additive; window, order and total are unchanged',()=>{
  const dataset=engine.prepareDataset(ROWS);
  const base={version:1,columns:COLUMNS,filters:[{key:'STATUS',op:'in',values:['Üretimde']}],sort:{key:'Order Quantity',dir:-1},offset:0,limit:2};
  const plain=engine.executeQuery(dataset,base);
  const pinned=engine.executeQuery(dataset,{...base,pinned:[keyOf(ROWS[3]),keyOf(ROWS[1]),keyOf(ROWS[4])]});
  assert.deepEqual(pinned.rows.map(r=>r._id),plain.rows.map(r=>r._id));
  assert.equal(pinned.total,plain.total);
  assert.equal(plain.pinned,undefined,'no pins → no extra payload');
  // Eşleşen (Üretimde) pin sıralı sonuçta konumuyla; Depoda olanlar filtre dışı (-1), etkin sıralamada.
  assert.deepEqual(pinned.pinned.rows.map(r=>r._id),[4,5,2]);
  assert.deepEqual(pinned.pinned.index,[2,-1,-1]);
  assert.equal(pinned.pinned.rows[0]._rowIndex,3,'source index travels like window rows');
  assert.ok(dataset.lineKeys instanceof WeakMap,'line keys are cached per dataset row');
});

test('pinned keys are validated (≤20 strings) and part of the query signature',()=>{
  assert.throws(()=>shared.validateQuery({version:1,pinned:'1|A|B'}),pinnedError);
  assert.throws(()=>shared.validateQuery({version:1,pinned:Array.from({length:21},(_,i)=>`${i}|A|B`)}),pinnedError);
  assert.throws(()=>shared.validateQuery({version:1,pinned:['']}),pinnedError);
  assert.deepEqual(shared.validateQuery({version:1,pinned:['1|A|B','1|A|B']}).pinned,['1|A|B']);
  assert.equal(shared.validateQuery({version:1,pinned:[]}).pinned,null);
  assert.notEqual(engine.signature({version:1,pinned:['1|A|B']}),engine.signature({version:1}));
});

test('CP query: pinned rows carry positions and stay out of the result order',()=>{
  const helpers={computedOf:()=>({priority:'ON_TRACK',priorityTags:[],trackingTags:[]}),code:v=>v||'',rank:()=>0,codes:()=>['ON_TRACK']};
  const dataset={rows:ROWS};
  const request={version:1,columns:COLUMNS,base:[{key:'STATUS',op:'in',values:['Üretimde']}],groups:{},today:'2026-12-12',sort:{key:'Order Quantity',dir:1},offset:0,limit:10};
  const plain=cpQuery.runCpQuery(dataset,request,helpers);
  const result=cpQuery.runCpQuery(dataset,{...request,pinned:[keyOf(ROWS[2]),keyOf(ROWS[4]),'9999|NOPE|X']},helpers);
  assert.deepEqual(result.ids,plain.ids);
  assert.equal(result.total,plain.total);
  assert.deepEqual(result.pinned.ids,['3','5']);
  assert.deepEqual(result.pinned.index,[plain.ids.indexOf('3'),-1]);
  assert.throws(()=>cpQuery.runCpQuery(dataset,{...request,pinned:Array.from({length:21},(_,i)=>`${i}|A|B`)},helpers),pinnedError);
});

test('server and client line keys agree (leading zeros, Turkish letters, spacing)',()=>{
  const fs=require('node:fs'),path=require('node:path');
  const app=fs.readFileSync(path.join(__dirname,'..','public','app-main.js'),'utf8');
  const pick=name=>{const start=app.indexOf(`function ${name}(`);let depth=0,i=app.indexOf('{',start);for(;i<app.length;i++){if(app[i]==='{')depth++;else if(app[i]==='}'&&--depth===0)break;}return app.slice(start,i+1);};
  const lineKeyOfRow=new Function(`${pick('turknorm')}\n${pick('lineKeyOfRow')}\nreturn lineKeyOfRow;`)();
  [row(1,'01005','  Model  Ç ','c-ş1'),row(2,1005,'Mödel İ','C01'),row(3,'AB-00077','x','y')].forEach(sample=>{
    assert.equal(lineKeyOfRow(sample),rowLineKey(sample),JSON.stringify(sample));
  });
});
