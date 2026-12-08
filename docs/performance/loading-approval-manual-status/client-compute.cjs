'use strict';
// Taze süreç: verilen uygulama kökünün istemci motorlarını koşar; BL_PERF_WARMUP ısınma + BL_PERF_ROUNDS ölçüm turu, medyan.
const fs=require('fs'),path=require('path');
const [app,cpFile,backlogFile]=process.argv.slice(2);
const BR=require(path.join(app,'public/business-rules.js'));
const Readiness=require(path.join(app,'public/cp-readiness-engine.js'));
const Delivery=require(path.join(app,'public/backlog-delivery-engine.js'));
const cp=JSON.parse(fs.readFileSync(cpFile,'utf8')),backlog=JSON.parse(fs.readFileSync(backlogFile,'utf8'));
const today=BR.defaultDateOrdinal('2026-12-08');
const median=a=>{const s=[...a].sort((x,y)=>x-y);return s[Math.floor(s.length/2)];};
const WARM=Number(process.env.BL_PERF_WARMUP||0),ROUNDS=Number(process.env.BL_PERF_ROUNDS||5);
const readiness=[],delivery=[];let reasons=0,etas=0;
for(let round=0;round<WARM;round++){for(const row of cp)Readiness.analyzeOrder(row,{today});for(const row of backlog)Delivery.analyzeOrder(row,{today});}
for(let round=0;round<ROUNDS;round++){
  let t=performance.now();for(const row of cp)reasons+=Readiness.analyzeOrder(row,{today}).riskReasons.length;readiness.push(performance.now()-t);
  t=performance.now();for(const row of backlog){const r=Delivery.analyzeOrder(row,{today});if(r&&r.eta!=null)etas++;}delivery.push(performance.now()-t);
}
process.stdout.write(JSON.stringify({readiness,readinessMedian:median(readiness),delivery,deliveryMedian:median(delivery),reasons:reasons/ROUNDS,etas:etas/ROUNDS}));
