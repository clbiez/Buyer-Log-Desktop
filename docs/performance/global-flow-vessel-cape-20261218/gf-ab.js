'use strict';
// Global Flow sıcak yol A/B: 30k demo fixture, tek süreç = tek ölçüm koşusu.
// Kullanım: node gf-ab.js <app-dir> <label>  → stdout'a JSON satırı.
// IAS sayfasına sentetik 'Gemi Ad' ve 'Gemi Hat Bilgisi' sütunları eklenir (Main ikincisini yok sayar).
const path=require('node:path'),crypto=require('node:crypto');
const app=path.resolve(process.argv[2]),label=process.argv[3]||'';
const XLSX=require(path.join(app,'node_modules','xlsx'));
const parse=require(path.join(app,'server/lib/parse'));
const tasks=require(path.join(app,'server/lib/compute-tasks'));
const model=require(path.join(app,'server/lib/read-model/global-flow-model'));
const flow=require(path.join(app,'public/overview-global-flow'));
const {build}=require(path.join(app,'scripts/generate-demo-data.js'));
const ROWS=Number(process.env.GF_ROWS||30000),TODAY='2026-01-15',NOW=Date.UTC(2026,0,15);
const RULES=[{delType:'Gemi',days:70,countries:[],seasons:[]},{delType:'Uçak',days:15,countries:[],seasons:[]},{delType:'Tır',days:10,countries:[],seasons:[]}];
const codes=['CRITICAL','ACTION_TODAY','WATCH','',''];
globalThis.BLCpPriorityIndex={lookup(order,modelName,colour){const key=String(order)+'|'+modelName+'|'+colour;let h=7;for(const ch of key)h=(h*31+ch.charCodeAt(0))>>>0;const priority=codes[h%codes.length];if(!priority&&h%7===0)return null;return {priority,trackingTags:h%3===0?['WATCH']:[],priorityTags:h%4===0?['prio:demo-tag']:[]};}};
const gc=typeof global.gc==='function'?global.gc:()=>{};
const now=()=>Number(process.hrtime.bigint())/1e6;
const t=()=>{gc();return now();};
const data=build({rows:ROWS,seed:7,today:new Date(TODAY+'T00:00:00Z')});
const header=data.antrepo[0];
const ias=[header.concat(['Gemi Ad','Gemi Hat Bilgisi'])].concat(data.antrepo.slice(1).map((row,i)=>row.concat(['DEMO VESSEL '+(i%160)+' / '+(100+i%7)+'E',i%10<7?'Ümit Burnu':'Süveyş Kanalı'])));
const fixtureHash=crypto.createHash('sha256').update(JSON.stringify([data.asas,ias])).digest('hex').slice(0,16);
const asasBook=XLSX.utils.book_new();XLSX.utils.book_append_sheet(asasBook,XLSX.utils.aoa_to_sheet(data.asas),'ASAS');
const iasBook=XLSX.utils.book_new();XLSX.utils.book_append_sheet(iasBook,XLSX.utils.aoa_to_sheet(ias),'IAS');
const iterations=[];
for(let it=0;it<3;it++){
  const s={};let a=t();
  const orders=parse.parseASASWorkbook(asasBook).orders;s.parseAsas=now()-a;a=t();
  const antrepoMap=parse.parseAntrepoWorkbook(iasBook);s.parseIas=now()-a;a=t();
  const source={loadedAt:'ab',asasOrders:orders,asasOrdersByTarget:{cp:orders,orders,backlog:orders},antrepoMap};
  const value=tasks.buildBacklog('export',source,{overrides:{},horizons:{},options:{},headers:[],sourceColumns:[],rowsRevision:'rows',sourceRevision:'ab-src',includeSourceDetails:false,mapProjection:true});
  const exported=JSON.parse(tasks.serialize(value));s.backlogExport=now()-a;a=t();
  const wire=JSON.parse(JSON.stringify(model.buildRecordsPayload(exported)));s.serverPayload=now()-a;a=t();
  const records=flow.hydrateReadModelRecords(wire);s.hydrate=now()-a;a=t();
  const m=flow.buildFlowModel(records,{rules:RULES,now:NOW});s.buildFlowModel=now()-a;
  s.total=s.parseAsas+s.parseIas+s.backlogExport+s.serverPayload+s.hydrate+s.buildFlowModel;
  s.records=records.length;s.vehicles=m.vehicles.length;s.edges=m.edges.length;s.wireBytes=Buffer.byteLength(JSON.stringify(wire));
  s.capeVehicles=m.vehicles.filter(v=>v.seaRoute==='cape').length;
  iterations.push(s);
}
const mem=process.memoryUsage();
console.log(JSON.stringify({label,node:process.version,rows:ROWS,fixtureHash,iterations,rssMB:+(mem.rss/1048576).toFixed(1),heapUsedMB:+(mem.heapUsed/1048576).toFixed(1)}));
