'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const pins=require('../public/row-pins');
const ROOT=path.join(__dirname,'..');
const source=name=>fs.readFileSync(path.join(ROOT,name),'utf8');

function memoryStore(){
  const values=new Map();
  return {getItem:key=>values.has(key)?values.get(key):null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key),values};
}

test('CP and Orders share one pin scope; Collection has its own',()=>{
  assert.equal(pins.scopeOf('cp'),'orders');
  assert.equal(pins.scopeOf('orders'),'orders');
  assert.equal(pins.scopeOf('koleksiyon'),'collection');
  assert.equal(pins.scopeOf('ship'),'');
  assert.ok(pins.storageKey('orders').startsWith(pins.PREFIX));
});

test('pin/unpin persists per scope, dedupes and enforces the 20 limit without silent loss',()=>{
  const storage=memoryStore(),events=[];
  const store=pins.createStore({storage,now:()=>1000,onChange:event=>events.push(event)});
  const first=store.pin('orders',[{key:'1|A|X',snap:{exf:'2027-01-12',status:'Üretimde',qty:'1200'}},{key:'1|A|X'}]);
  assert.deepEqual(first.added,['1|A|X']);
  assert.deepEqual(first.existing,['1|A|X']);
  assert.ok(store.has('orders','1|A|X'));
  assert.equal(store.has('collection','1|A|X'),false,'scopes are independent');
  const many=Array.from({length:25},(_,i)=>({key:`${i+2}|M|C`}));
  const result=store.pin('orders',many);
  assert.equal(store.count('orders'),pins.LIMIT);
  assert.equal(result.added.length,pins.LIMIT-1);
  assert.equal(result.rejected.length,25-(pins.LIMIT-1),'over-limit keys are reported back, not dropped silently');
  assert.equal(store.unpin('orders',['1|A|X','missing']),1);
  assert.equal(store.has('orders','1|A|X'),false);
  assert.equal(store.clear('orders'),pins.LIMIT-1);
  assert.equal(storage.values.has(pins.storageKey('orders')),false,'empty list removes the key');
  assert.ok(events.every(event=>event.scope==='orders'));
});

test('split keeps the active sort order inside both partitions',()=>{
  const rows=[{k:'a'},{k:'b'},{k:'c'},{k:'d'},{k:'e'}];
  const {pinned,rest}=pins.split(rows,row=>row.k,new Set(['d','b']));
  assert.deepEqual(pinned.map(row=>row.k),['b','d']);
  assert.deepEqual(rest.map(row=>row.k),['a','c','e']);
  const none=pins.split(rows,row=>row.k,new Set());
  assert.equal(none.rest,rows,'no pins → original array, no copy');
});

test('change marker compares tracked fields; baseline fills only missing snapshots; acknowledge resets',()=>{
  const storage=memoryStore();
  const store=pins.createStore({storage,now:()=>5});
  store.pin('orders',[{key:'9|M|C',snap:{exf:'2027-01-12',status:'Üretimde',qty:'100'}},{key:'8|M|C'}]);
  assert.deepEqual(store.changes('orders','9|M|C',{exf:'2027-01-19',status:'Üretimde',qty:'100'}),[{field:'exf',from:'2027-01-12',to:'2027-01-19'}]);
  assert.deepEqual(store.changes('orders','8|M|C',{exf:'x'}),[],'no snapshot → no marker');
  assert.equal(store.baseline('orders',[{key:'8|M|C',snap:{exf:'2027-02-01'}},{key:'9|M|C',snap:{exf:'2099-01-01'}}]),true);
  assert.equal(store.item('orders','8|M|C').s.exf,'2027-02-01');
  assert.equal(store.item('orders','9|M|C').s.exf,'2027-01-12','baseline never overwrites a seen snapshot');
  assert.equal(store.acknowledge('orders',[{key:'9|M|C',snap:{exf:'2027-01-19',status:'Üretimde',qty:'100'}}]),true);
  assert.deepEqual(store.changes('orders','9|M|C',{exf:'2027-01-19',status:'Üretimde',qty:'100'}),[]);
});

test('merged state over the limit keeps the newest pins; corrupt storage reads as empty',()=>{
  const items=Array.from({length:23},(_,i)=>({k:`${i}|M|C`,t:i}));
  const state=pins.parseState(JSON.stringify({v:1,items}));
  assert.equal(state.items.length,pins.LIMIT);
  assert.equal(state.items[0].k,'3|M|C');
  assert.deepEqual(pins.parseState('{not json').items,[]);
  assert.deepEqual(pins.parseState(JSON.stringify({items:[{k:''},{k:'x'.repeat(600)},{k:'ok'},{k:'ok'}]})).items.map(item=>item.k),['ok']);
});

test('collapsed band preference is per screen',()=>{
  const storage=memoryStore();
  const store=pins.createStore({storage});
  store.setCollapsed('cp',true);
  assert.equal(store.collapsed('cp'),true);
  assert.equal(store.collapsed('orders'),false);
  store.setCollapsed('cp',false);
  assert.equal(store.collapsed('cp'),false);
});

test('HTML builders are bilingual, escaped and never invent a note system',()=>{
  const tr=pins.buttonHtml({pinned:true,changes:[{field:'exf',from:'12.01',to:'19.01'}],note:'<b>Hindistan</b>'});
  assert.match(tr,/aria-pressed="true"/);
  assert.match(tr,/Sabitlemeyi kaldır/);
  assert.match(tr,/Kişisel Not: &lt;b&gt;Hindistan/);
  assert.match(tr,/Ex-Factory: 12\.01 → 19\.01/);
  assert.match(tr,/hasChange/);
  const en=pins.buttonHtml({pinned:false,en:true,shortcut:'Alt+P'});
  assert.match(en,/aria-label="Pin"/);
  assert.match(en,/Shortcut: Alt\+P/);
  assert.doesNotMatch(en,/isPinned/);
  // Sabitlenmemiş satır her satıra svg+use ağacı eklemez (Tümü kipinde CP kaydırma layout'u ölçülerek düşürüldü).
  assert.doesNotMatch(en,/<svg|<use/);
  assert.ok(tr.includes(pins.GLYPH),'pinned rows keep the shared #i-pin glyph');
  const band=pins.bandHtml({count:3,shown:2,hidden:1,completed:1,changed:1,colspan:12});
  assert.match(band,/colspan="12"/);
  assert.match(band,/Sabitlenenler/);
  assert.match(band,/1 sabitlenen satır filtre dışında/);
  assert.match(band,/data-pin-act="unpin-completed"/);
  assert.match(band,/data-pin-act="ack"/);
  assert.match(band,/Tümünü kaldır/);
  const bandEn=pins.bandHtml({en:true,count:3,shown:3,collapsed:true,colspan:4});
  assert.match(bandEn,/3 rows hidden/);
  assert.match(bandEn,/>Show</);
  // Koleksiyon birimi modeldir (tüm renk opsiyonlarıyla); metin satır demez.
  const kol=pins.bandHtml({count:2,shown:1,hidden:1,unit:'model',colspan:5});
  assert.match(kol,/1 sabitlenen model filtre dışında/);
  assert.doesNotMatch(kol,/satır filtre/);
  const kolEn=pins.bandHtml({en:true,count:2,shown:2,hidden:1,revealed:true,collapsed:true,unit:'model',colspan:5});
  assert.match(kolEn,/2 models hidden/);
  assert.match(kolEn,/1 filtered-out pinned models shown/);
  assert.match(kolEn,/data-pin-act="reveal" aria-pressed="true"/);
  // "Yalnız sabitlenenler" görünümünde daraltma anlamsızdır: yalnız "Tüm satırlar" çıkışı kalır.
  const only=pins.bandHtml({count:2,shown:2,only:true,colspan:5});
  assert.match(only,/data-pin-act="show-all"/);
  assert.doesNotMatch(only,/data-pin-act="collapse"/);
  assert.equal(pins.rangeSuffix(3,false),' + 3 sabit');
  assert.equal(pins.rangeSuffix(0,true),'');
});

test('pins sync per user through BLStorage and stay out of profile copies',()=>{
  const client=source('public/user-storage.js'),server=source('server/lib/user-preferences.js');
  const synced=client.slice(client.indexOf('var SYNCED=['),client.indexOf('];',client.indexOf('var SYNCED=[')));
  assert.match(synced,/'bl\.rowPins\.v1\.'/);
  assert.match(client.slice(0,client.indexOf('var formerlyDeviceWide')),/'bl\.rowPins\.v1\.'/,'per-user local mirror');
  assert.match(server,/'bl\.rowPins\.v1\.'/);
  const workspace=server.slice(server.indexOf('const WORKSPACE_CATEGORY_PREFIXES'),server.indexOf('const WORKSPACE_CATEGORIES'));
  assert.doesNotMatch(workspace,/rowPins/,'personal pins are not transferred in workspace/profile copies');
});
