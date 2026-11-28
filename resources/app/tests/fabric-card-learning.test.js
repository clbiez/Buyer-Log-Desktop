'use strict';
/* Fabric Card: learned translations, short-summary split and Details ↔ summary link. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const seg=require('../public/fabric-card-segments');

const learnedCard={code:'369577',summarySource:'manual',updatedAt:'2026-11-26T10:00:00Z',
  summarySegments:{tr:['İki İplik Şardonsuz','30/24','220 gsm','60% Pamuk 40% Polyester'],en:['Two Thread Terry Unbrushed','30/24','220 gsm','60% Cotton 40% Poliester']}};

test('a summary without a yarn piece is split by slot instead of being left empty',()=>{
  const card={summary:'İki İplik Şardonsuz · 240 gsm · 60% Pamuk 40% Polyester',summaryEn:'Two Thread Terry · 240 gsm · 60% Cotton 40% Poliester'};
  const pieces=seg.fromCard(card);
  assert.equal(pieces.legacy,false);
  assert.deepEqual(pieces.tr,['İki İplik Şardonsuz','','240 gsm','60% Pamuk 40% Polyester']);
  assert.deepEqual(pieces.en,['Two Thread Terry','','240 gsm','60% Cotton 40% Poliester']);
  assert.equal(seg.validatePair(pieces.tr,pieces.en).ok,true);
  // Ambiguous shapes (two weights, unknown numeric text) are never guessed.
  assert.equal(seg.classify('240 gsm · 260 gsm'),null);
  assert.equal(seg.classify('Örme, İki İplik, 240'),null);
  assert.equal(seg.fromCard({summary:'Unstructured legacy text, 12 x'}).legacy,true);
});

test('a piece present in only one language is derived from the glossary or memory',()=>{
  const memory=seg.learn([learnedCard]);
  const onlyTr=seg.fromCard({summary:'İki İplik Şardonsuz · 240 gsm · 70% Pamuk 30% Polyester'},memory);
  assert.deepEqual(onlyTr.en,['Two Thread Terry Unbrushed','','240 gsm','70% Cotton 30% Poliester']);
  const onlyEn=seg.fromCard({summary:'',summaryEn:'Single Jersey · 30/1 · 150 gsm · 100% Cotton'});
  assert.deepEqual(onlyEn.tr,['Süprem','30/1','150 gsm','100% Pamuk']);
  // Unbrushed two-thread now has a deterministic glossary entry too.
  assert.equal(seg.translateKnown('İki İplik Şardonsuz','type','tr').value,'Unbrushed Two Thread');
});

test('translation memory learns only manual cards, newest first, numbers preserved',()=>{
  const older={...learnedCard,updatedAt:'2026-10-01T00:00:00Z',summarySegments:{tr:learnedCard.summarySegments.tr,en:['Old Two Thread','30/24','220 gsm','60% Cotton 40% Poliester']}};
  const ai={...learnedCard,summarySource:'ai',updatedAt:'2027-01-01T00:00:00Z',summarySegments:{tr:learnedCard.summarySegments.tr,en:['AI Two Thread','30/24','220 gsm','60% Cotton 40% Poliester']}};
  const memory=seg.learn(new Map([['a',learnedCard],['b',older],['c',ai]]));
  assert.equal(seg.recall(memory,'type','tr','iki iplik şardonsuz'),'Two Thread Terry Unbrushed');
  assert.equal(seg.recall(memory,0,'en','Two Thread Terry Unbrushed'),'İki İplik Şardonsuz');
  assert.equal(seg.recall(memory,'composition','tr','55% Pamuk 45% Polyester'),'55% Cotton 45% Poliester');
  assert.equal(seg.recall(memory,'weight','tr','220 gsm'),'','weight stays deterministic');
  assert.equal(seg.recall(memory,'type','tr','Süprem'),'');
  assert.equal(seg.recall(null,'type','tr','İki İplik Şardonsuz'),'');
});

test('saved translations are proposed for other cards, respecting manual overrides',()=>{
  const memory=seg.learn([learnedCard]);
  const cards=new Map([
    ['369577',learnedCard],
    ['366992',{code:'366992',summarySource:'manual',summary:'İki İplik Şardonsuz · 240 gsm · 60% Pamuk 40% Polyester',summaryEn:'Two Thread Terry · 240 gsm · 60% Cotton 40% Poliester'}],
    ['366993',{code:'366993',summarySource:'ai',summarySegments:{tr:['İki İplik Şardonsuz','','240 gsm','100% Pamuk'],en:['Two Thread Manual','','240 gsm','100% Cotton']},translationOverrides:{tr:[false,false,false,false],en:[true,false,false,false]}}],
    ['366994',{code:'366994',summarySource:'rule',summary:'Süprem · 150 gsm · 100% Pamuk',summaryEn:'Single Jersey · 150 gsm · 100% Cotton'}],
  ]);
  const updates=seg.suggestUpdates(cards,memory,{exclude:'369577'});
  assert.deepEqual(updates.map(u=>u.code),['366992']);
  assert.deepEqual(updates[0].after.en,['Two Thread Terry Unbrushed','','240 gsm','60% Cotton 40% Poliester']);
  assert.deepEqual(updates[0].changed,[0]);
  assert.equal(seg.validatePair(updates[0].after.tr,updates[0].after.en).ok,true);
});

test('new rule/AI cards adopt learned translations without inventing values',()=>{
  const memory=seg.learn([learnedCard]);
  const card={code:'1',summary:'İki İplik Şardonsuz · 240 gsm · 60% Pamuk 40% Polyester',summaryEn:'Two Thread Şardonsuz · 240 gsm · 60% Cotton 40% Poliester',summarySource:'ai'};
  const next=seg.applyMemory(card,memory);
  assert.equal(next.summaryEn,'Two Thread Terry Unbrushed · — · 240 gsm · 60% Cotton 40% Poliester');
  assert.deepEqual(next.summarySegments.tr,['İki İplik Şardonsuz','','240 gsm','60% Pamuk 40% Polyester']);
  const untouched={code:'2',summary:'Süprem · 150 gsm · 100% Pamuk',summaryEn:'Single Jersey · 150 gsm · 100% Cotton'};
  assert.equal(seg.applyMemory(untouched,memory),untouched);
});

test('card dialog links Details to summary pieces and offers learned updates by preview',()=>{
  const app=fs.readFileSync(path.join(__dirname,'..','public','app-main.js'),'utf8');
  const ui=fs.readFileSync(path.join(__dirname,'..','public','fabric-card-segment-ui.js'),'utf8');
  assert.match(app,/KOL_FABRIC_SEGMENT_DETAILS=Object\.freeze\(\['type','yarn','weight','composition'\]\)/);
  assert.match(app,/onValues:syncDetailsFromSegments/);
  assert.match(app,/segmentEditor\.setPart\(uiLang,index,event\.target\.value\)/);
  assert.match(app,/memory:kolFabricTranslationMemory\(\)/);
  assert.match(app,/kolFabricOfferLearnedUpdates\(card\)/);
  assert.match(app,/expectedRevisionId:item\.card\.revisionId/);
  assert.match(app,/kolFabricMemoryCache=null;/);
  assert.match(ui,/engine\.recall\(memory,index,lang,text\)/);
  assert.match(ui,/function complete\(adoptLearned\)/);
  assert.match(ui,/setPart\(lang,index,value\)/);
});

test('fabric batch preview is not blocked by hidden static dialogs',()=>{
  const app=fs.readFileSync(path.join(__dirname,'..','public','app-main.js'),'utf8');
  const html=fs.readFileSync(path.join(__dirname,'..','public','index.html'),'utf8');
  assert.match(html,/role="dialog" aria-modal="true"/,'index.html keeps hidden static dialogs');
  assert.match(app,/function kolFabricUiBusy\(\)\{\n\s*return \[\.\.\.document\.querySelectorAll\([^)]*\)\]\.some\(el=>el\.getClientRects\(\)\.length>0\);/);
});
