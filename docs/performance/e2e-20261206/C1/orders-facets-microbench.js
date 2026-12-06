'use strict';
// node --expose-gc docs/performance/e2e-20261206/C1/orders-facets-microbench.js <appRoot> [rows]
const path=require('node:path');const root=path.resolve(process.argv[2]);const rows=Number(process.argv[3]||30000);
const {performance}=require('node:perf_hooks');
const parity=require(path.join(root,'tests/helpers/read-model-parity.cjs'));
const parse=require(path.join(root,'server/lib/parse'));
const tasks=require(path.join(root,'server/lib/compute-tasks'));
const engine=require(path.join(root,'server/lib/read-model/query-engine'));
const facets=require(path.join(root,'server/lib/read-model/orders-facets'));
const TODAY='2026-12-06';
const json=(()=>{const fx=parity.makeFixture({rows,today:TODAY});
const asas=parse.parseASASRows(fx.asas),antrepo=parse.parseAntrepoRows(fx.antrepo);
const built=tasks.buildProjections({loadedAt:'r1',asasOrders:asas.orders,asasOrdersByTarget:{orders:asas.orders},antrepoMap:antrepo,lflRows:[]},{modules:['orders'],overrides:{},horizons:{}});
return tasks.serialize(built.orders.rows,'projection');})();
const dataset=engine.prepareDataset(JSON.parse(json));
const heap=()=>{for(let i=0;i<4;i++)gc();return process.memoryUsage().heapUsed;};
const h0=heap();
const cols=[{k:'Order Quantity',type:'int'},{k:'Ex-factory',type:'exfactory'}];
const reqs={clear:{version:1,columns:cols,today:TODAY,kpi:true,sums:['Order Quantity'],footer:{sums:['Order Quantity'],averages:[{key:'FOB ($)',qtyKey:'Order Quantity'}]}},
  a:{version:1,columns:cols,today:TODAY,kpi:true,sums:['Order Quantity'],search:{text:'a',plainMode:'contains'},footer:{sums:['Order Quantity'],averages:[{key:'FOB ($)',qtyKey:'Order Quantity'}]}}};
const out={rows:dataset.rows.length};
let h1=null;
for(const [name,req] of Object.entries(reqs)){
  const s=[];let h;
  for(let i=0;i<7;i++){const t=performance.now();h=facets.runOrdersFacets(dataset,req);s.push(+(performance.now()-t).toFixed(1));if(h1===null)h1=heap();}
  out[name]={cold:s[0],warm:s.slice(1),hash:require('node:crypto').createHash('sha256').update(JSON.stringify(h)).digest('hex').slice(0,16)};
}
out.retainedAfterFirstMiB=+((h1-h0)/1048576).toFixed(2);out.retainedEndMiB=+((heap()-h0)/1048576).toFixed(2);out.datasetHeapMiB=+(h0/1048576).toFixed(1);
console.log(JSON.stringify(out));
