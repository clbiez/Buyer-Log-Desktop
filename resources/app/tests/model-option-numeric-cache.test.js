'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),stats=require('../public/model-option-stats');
test('33k numeric order identities do not evict model/colour text or change counts',()=>{
 const rows=Array.from({length:33000},(_,index)=>({'PLM ID':880000+index%30,'Model Name':`ıslak model ${index%30}`,'C.Code':`S${index%4}`,'Order Code':4100000+index}));
 const original=String.prototype.toLocaleUpperCase;let calls=0;String.prototype.toLocaleUpperCase=function(...args){calls++;return original.apply(this,args);};
 try{
  stats.getModelOptionStats(rows);assert.equal(stats.getOrderCount(rows),33000);
  assert.ok(calls<100,`numeric IDs must not thrash the model text cache (${calls})`);
 }finally{String.prototype.toLocaleUpperCase=original;}
 assert.equal(stats.orderKey({'Order Code':'00123'}),'order:00123');
 assert.equal(stats.orderKey({'Order Code':1e21}),'order:1E+21');
});

test('high-cardinality summaries avoid repeated locale conversions without losing Turkish case rules',()=>{
 const rows=Array.from({length:15000},(_,i)=>({'PLM ID':i,'Model Name':'ABC '+i,'C.Code':'S'+i}));
 const original=String.prototype.toLocaleUpperCase;let calls=0;
 String.prototype.toLocaleUpperCase=function(...args){calls++;return original.apply(this,args);};
 try {
  const result=stats.getModelOptionStats(rows,{optionMode:'unique'});
  assert.deepEqual(result,{rowCount:15000,modelCount:15000,optionCount:15000});
  assert.ok(calls<100,'ASCII names without lowercase i can use ordinary uppercase');
 } finally {String.prototype.toLocaleUpperCase=original;}
 assert.equal(stats.orderKey({'Order Code':' i  ı '}),'order:İ I');
 assert.equal(stats.orderKey({'Order Code':' a  b '}),'order:A B');
 assert.equal(stats.orderKey({'Order Code':'Işık'}),'order:IŞIK');
});
