'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {describeRelease,entityLabel,ENTITY_LABELS}=require('../server/lib/master-release-summary');
const release={version:7,note:'Demo not',publishedBy:'demo-mod',publishedAt:'2026-11-28T09:00:00Z',changedEntities:['cpManagedRules','pricingRules','futureEntity']};

test('release summary resolves publisher display name and TR/EN labels without mutating signed metadata',()=>{
  const frozen=JSON.stringify(release);
  const out=describeRelease(release,id=>id==='demo-mod'?'Demo Moderatör':null);
  assert.equal(JSON.stringify(release),frozen);
  assert.equal(out.publishedBy,'demo-mod');assert.equal(out.publishedByName,'Demo Moderatör');
  assert.deepEqual(out.changedEntities,release.changedEntities);
  assert.deepEqual(out.changedLabels[0],{id:'cpManagedRules',tr:'CP Moderatör kuralları',en:'CP Moderator rules'});
  assert.deepEqual(out.changedLabels[1],{id:'pricingRules',tr:'Fiyat kuralları',en:'Pricing rules'});
});
test('unknown entity keeps its technical id; unresolved or throwing name lookup never invents a name',()=>{
  assert.deepEqual(entityLabel('futureEntity'),{id:'futureEntity',tr:'futureEntity',en:'futureEntity'});
  assert.deepEqual(entityLabel('__proto__'),{id:'__proto__',tr:'__proto__',en:'__proto__'});
  assert.equal(describeRelease(release,()=>null).publishedByName,'');
  assert.equal(describeRelease(release,()=>{throw new Error('store down');}).publishedByName,'');
  assert.equal(describeRelease(null,()=>'x'),null);
  assert.deepEqual(describeRelease({version:1,publishedBy:'a'},()=>'' ).changedLabels,[]);
});
test('every entity emitted by changedMasterEntities has a TR/EN label',()=>{
  const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'../server/server.js'),'utf8');
  const body=src.slice(src.indexOf('async function changedMasterEntities('),src.indexOf('/* Merch Calendar yerel dosyadan okunur'));
  const ids=new Set([...body.matchAll(/changed\.add\('([A-Za-z]+)'\)/g)].map(m=>m[1]));
  const list=body.match(/for \(const field of \[([^\]]+)\]\)/);for(const m of list[1].matchAll(/'([A-Za-z]+)'/g))ids.add(m[1]);
  assert.ok(ids.size>=20);
  for(const id of ids){assert.ok(Object.hasOwn(ENTITY_LABELS,id),`label missing: ${id}`);assert.ok(ENTITY_LABELS[id].tr&&ENTITY_LABELS[id].en);}
});
