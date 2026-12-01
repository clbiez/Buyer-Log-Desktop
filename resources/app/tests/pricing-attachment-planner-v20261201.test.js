'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const P=require('../public/pricing-attachment-planner');
const MB=1024*1024,LIMIT=P.LIMIT_BYTES,FLOOR=P.MODEL_TIERS.length-1;
const APP=fs.readFileSync(path.join(__dirname,'../public/app-main.js'),'utf8');
const INDEX=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
function between(a,b){const i=APP.indexOf(a),j=APP.indexOf(b,i+a.length);assert.ok(i>=0&&j>i,`${a} … ${b}`);return APP.slice(i,j);}

// Size of a model file at a tier as a share of its original (measured PDF curve, ≈45 % at the floor).
const CURVE=[1.2,0.87,0.71,0.64,0.57,0.51,0.45];
function model(id,orig,calls,curve=CURVE){return {id,origBytes:orig,sizeAt:async tier=>{calls.push([id,tier]);return Math.round(orig*curve[tier]);}};}
const eff=(orig,tier)=>tier<0?orig:Math.min(orig,Math.round(orig*CURVE[tier]));
function body(levels){return async level=>levels[Math.min(level,levels.length-1)];}
const sumDraft=(d,extra=0)=>d.reduce((s,i)=>s+i.bytes,extra);

test('original files that already fit are never rendered or reduced',async()=>{
  const calls=[];
  const r=await P.plan({bodySize:body([{excel:2*MB,inline:0.3*MB}]),files:[model('a',3*MB,calls),model('b',2*MB,calls)]});
  assert.deepEqual(r,{mode:'single',bodyLevel:0,tier:-1});
  assert.deepEqual(calls,[]);
});

test('Excel/table thumbnails shrink before any model file is touched',async()=>{
  const calls=[];
  const levels=[{excel:7*MB,inline:0.6*MB},{excel:4*MB,inline:0.4*MB},{excel:2.5*MB,inline:0.3*MB},{excel:1.5*MB,inline:0.2*MB},{excel:0.9*MB,inline:0.1*MB}];
  const r=await P.plan({bodySize:body(levels),files:[model('a',3*MB,calls),model('b',3*MB,calls)]});
  assert.equal(r.mode,'single');assert.equal(r.tier,-1);
  assert.equal(r.bodyLevel,2,'first (best) thumbnail level that leaves room for original model files');
  assert.deepEqual(calls,[]);
});

test('model files use the best tier that fits and never go below the readability floor',async()=>{
  const calls=[];
  const r=await P.plan({bodySize:body([{excel:1*MB,inline:0}]),files:[1,2,3,4,5,6].map(i=>model('m'+i,1.6*MB,calls))});
  assert.equal(r.mode,'single');
  assert.ok(r.tier>=0&&r.tier<=FLOOR);
  assert.ok(1*MB+6*eff(1.6*MB,r.tier)<=LIMIT);
  assert.ok(1*MB+6*eff(1.6*MB,r.tier-1)>LIMIT,'the next better tier would not fit');
  assert.ok(calls.every(([,tier])=>tier<=FLOOR));
});

test('when the floor does not fit one e-mail, files are split into drafts instead of being crushed',async()=>{
  const calls=[];
  const files=Array.from({length:10},(_,i)=>model('pdf'+i,0.8*MB,calls));
  const levels=[{excel:7*MB,inline:0.5*MB},{excel:6.5*MB,inline:0.4*MB},{excel:6.2*MB,inline:0.3*MB},{excel:6*MB,inline:0.25*MB},{excel:5.9*MB,inline:0.2*MB}];
  const r=await P.plan({bodySize:body(levels),files});
  assert.equal(r.mode,'multi');
  assert.ok(r.drafts.length>=2);
  assert.ok(calls.every(([,tier])=>tier>=0&&tier<=FLOOR),'no tier beyond the readability floor is ever requested');
  r.drafts.forEach((d,i)=>assert.ok(sumDraft(d,(i===0?5.9*MB:0)+0.2*MB)<=LIMIT-P.MULTIPART_SAFETY_BYTES));
  assert.deepEqual(r.drafts.flat().map(x=>x.id).sort(),files.map(f=>f.id).sort(),'every file is delivered exactly once');
});

test('multipart keeps original quality when compression would not save a draft',async()=>{
  const calls=[];
  // Already-compressed files barely shrink: 3 drafts with or without re-encoding.
  const flat=P.MODEL_TIERS.map(()=>0.97);
  const r=await P.plan({bodySize:body([{excel:1*MB,inline:0}]),files:['a','b','c'].map(id=>model(id,6*MB,calls,flat))});
  assert.equal(r.mode,'multi');assert.equal(r.tier,-1);assert.equal(r.drafts.length,3);
});

test('multipart picks the best tier among plans with the fewest drafts',async()=>{
  const calls=[];
  const files=Array.from({length:8},(_,i)=>model('f'+i,3*MB,calls));
  const r=await P.plan({bodySize:body([{excel:1*MB,inline:0}]),files});
  assert.equal(r.mode,'multi');
  const drafts=tier=>P.pack(files.map(f=>({id:f.id,bytes:eff(f.origBytes,tier)})),LIMIT-P.MULTIPART_SAFETY_BYTES-1*MB,LIMIT-P.MULTIPART_SAFETY_BYTES).length;
  const fewest=drafts(FLOOR);
  assert.equal(r.drafts.length,fewest);
  assert.ok(r.tier>=0&&drafts(r.tier-1)>fewest,'the next better tier would need another draft');
});

test('rendered copies larger than the original keep the original bytes',async()=>{
  const r=await P.plan({bodySize:body([{excel:9*MB,inline:0}]),files:[{id:'vector',origBytes:0.7*MB,sizeAt:async()=>2*MB}]});
  assert.equal(r.mode,'multi');
  assert.equal(r.drafts.flat().find(x=>x.id==='vector').bytes,Math.ceil(0.7*MB));
});

test('a file that cannot fit an empty draft even at the floor is excluded, never split',async()=>{
  const calls=[];
  // 30 MB at the floor is still 13.5 MB > one draft; the 2 MB files are delivered normally.
  const r=await P.plan({bodySize:body([{excel:1*MB,inline:0}]),files:[model('huge',30*MB,calls),model('a',2*MB,calls),model('b',2*MB,calls)]});
  assert.equal(r.mode,'multi');
  assert.deepEqual(r.excluded.map(x=>x.id),['huge']);
  assert.equal(r.excluded[0].bytes,eff(30*MB,FLOOR));
  assert.ok(r.drafts.flat().every(x=>x.id!=='huge'&&!x.chunk));
  assert.deepEqual(r.drafts.flat().map(x=>x.id).sort(),['a','b']);
  assert.equal(r.drafts.length,1,'excluding the file must not create empty drafts');
  assert.ok(P.pack([{id:'big',bytes:20*MB}],5*MB,9*MB).flat().length===0,'pack never places an oversized item');
});

test('a file too big as original but fitting at a lower tier steps down alone, others keep their tier',async()=>{
  const calls=[];
  // 12 MB original → floor 5.4 MB fits a draft; the small files stay original.
  const r=await P.plan({bodySize:body([{excel:1*MB,inline:0}]),files:[model('big',12*MB,calls),model('s1',4*MB,calls,P.MODEL_TIERS.map(()=>0.99)),model('s2',4*MB,calls,P.MODEL_TIERS.map(()=>0.99))]});
  assert.equal(r.mode,'multi');assert.deepEqual(r.excluded,[]);
  const big=r.drafts.flat().find(x=>x.id==='big');
  assert.ok(big.tier>=0&&big.tier<=FLOOR&&big.bytes<=LIMIT-P.MULTIPART_SAFETY_BYTES);
  assert.ok(eff(12*MB,big.tier-1)>LIMIT-P.MULTIPART_SAFETY_BYTES||big.tier===0,'steps down only as far as needed');
});

test('an Excel/table that cannot fit even with the smallest thumbnails is reported, not truncated',async()=>{
  await assert.rejects(P.plan({bodySize:body([{excel:12*MB,inline:0}]),files:[]}),{code:'PRICING_BODY_TOO_LARGE'});
});

test('image tiers never go below the readable long side and never upscale',()=>{
  assert.equal(P.imageScaleFor(FLOOR,4000,3000),P.MODEL_TIERS[FLOOR].img.s);
  assert.equal(P.imageScaleFor(FLOOR,1600,1200),P.IMAGE_MIN_LONG_SIDE/1600);
  assert.equal(P.imageScaleFor(FLOOR,900,600),1);
  assert.ok(P.MODEL_TIERS.every(t=>t.pdf.s>=1.5),'PDF floor stays at scale 1.5');
});

test('app wiring: planner is loaded, drives both draft flows and every draft re-uses one run cache',()=>{
  assert.ok(INDEX.indexOf('pricing-attachment-planner.js')>=0&&INDEX.indexOf('pricing-attachment-planner.js')<INDEX.indexOf('app-main.js?'));
  const planner=between('async function pricingPrepareAttachmentPlans(','function kolPricingMailHtml(');
  assert.match(planner,/const P=window\.BLPricingAttachmentPlanner/);assert.match(planner,/await P\.plan\(\{/);
  assert.doesNotMatch(APP,/PRICING_UNIFORM_TIERS|pricingCompressImageFile|pricingCompressPdfFile/);
  const flow=between("modal.querySelector('#kolMfrConfirm')","function prepareEmailOpenQuotationReminder(");
  assert.match(flow,/const runCtx=pricingAttachmentRunContext\(\)/);
  assert.match(flow,/runCtx\.destroy\(\)/);
  assert.equal((flow.match(/pricingPrepareAttachmentPlans\(/g)||[]).length,2);
  // The pricing flow plans once for all manufacturers (same models and files).
  assert.match(flow,/sharedPricingPlans=sharedPricingPlans\|\|await pricingPrepareAttachmentPlans\(/);
});

test('render service and PDF worker are wired: cache first, worker pool, main-thread fallback, no binary parts',()=>{
  const plannerAt=INDEX.indexOf('pricing-attachment-planner.js'),serviceAt=INDEX.indexOf('pricing-render-service.js');
  assert.ok(plannerAt>=0&&serviceAt>plannerAt&&serviceAt<INDEX.indexOf('app-main.js?'),'service loads after planner, before app-main');
  const ctx=between('function pricingAttachmentRunContext(','async function pricingGzipFile(');
  assert.match(ctx,/S\.variant\(item\.file,tier,fallback\)/);
  assert.match(ctx,/pricingMainThreadGroup\(/);
  assert.doesNotMatch(APP,/pricingMultipartInstructions|BuyerLog_Attachment_Instructions|chunkedNames/);
  const results=between('function kolShowPricingDraftResults(','// Teklifler sayfası');
  assert.match(results,/data-pricing-excluded-files/);
  assert.match(results,/attachmentPlan\?\.excluded/);
  const SERVICE=fs.readFileSync(path.join(__dirname,'../public/pricing-render-service.js'),'utf8');
  assert.match(SERVICE,/indexedDB\.open\('buyerlog-pricing-derived',1\)/);
  assert.match(SERVICE,/crypto\.subtle\.digest\('SHA-256'/);
  assert.match(SERVICE,/if\(pool\.broken\)return;/,'no background warming without a worker');
  const WORKER=fs.readFileSync(path.join(__dirname,'../public/pricing-pdf-worker.js'),'utf8');
  assert.match(WORKER,/disableFontFace: true, canvasFactory: new OffscreenCanvasFactory\(\), filterFactory: new NoFilterFactory\(\)/);
  assert.match(WORKER,/canvas\.convertToBlob\(\{ type: 'image\/jpeg', quality \}\)/);
  // Stored TP files are downloaded in parallel and large PDF sets are warmed in background.
  assert.match(APP,/blMapWithConcurrency\(wanted,4,/);
  assert.match(APP,/function warmPricingFilesIfLarge\(\)/);
});

test('background pre-render only when reduction is certain, and only the first-probed scale group',()=>{
  assert.equal(P.warmTier(9*MB),null,'files that may fit after the Excel shrinks are not prepared');
  assert.equal(P.warmTier(LIMIT),null);
  assert.equal(P.warmTier(12*MB),0,'needs ~70 % → the 1.75 scale group is probed first');
  assert.equal(P.warmTier(40*MB),FLOOR,'needs < 55 % → the floor group is probed first');
  const modal=between('function warmPricingFilesIfLarge(){','function syncStoredFilesForTopic(){');
  assert.match(modal,/P\.warmTier\(/);
  assert.match(modal,/pricingWarmModelFiles\(items\.filter\(x=>x\.isPdf\)\.map\(x=>x\.file\),tier\)/);
  assert.doesNotMatch(between('async function kolUploadStoredModelFile(','async function kolDeleteStoredModelFile('),/Warm/);
  assert.equal((APP.match(/pricingWarmModelFiles\(/g)||[]).length,2,'only definition + Send to Pricing window');
  assert.match(APP,/window\.BLPricingRenderService\?\.cancelWarm\?\.\(\);\n    closeSubmfrDrop\(\); modal\.remove\(\);/);
  const SERVICE=fs.readFileSync(path.join(__dirname,'../public/pricing-render-service.js'),'utf8');
  assert.match(SERVICE,/function cancelWarm\(\)\{warmQueue\.length=0;\}/);
  assert.doesNotMatch(SERVICE,/await variant\(e\.file,floor,e\.fallbackGroup\)/,'no second (unneeded) group');
});

