'use strict';
/* C1 (2026-12-06): yüzey sayım satırı (model · opsiyon · sipariş) için veri kümesi başına yoğun kimlik dizini
 * (server/lib/read-model/model-option-index.js).
 * 1) Eşdeğerlik: her eşleşen alt küme ve sırada BLModelOptionStats.getModelOptionStats(…,{optionMode:'unique'}) +
 *    getOrderCount ile birebir aynı.
 * 2) Sıra numarasına bağlı anahtar (kimliksiz + modelsiz satır) olan veri kümesi gerçek fonksiyonlara düşer.
 * 3) Sözleşme: dizin veri kümesi satır dizisi başına BİR kez kurulur (ikinci istek yeniden kurmaz); satır yaması
 *    yeni dizi üretir → yeniden kurulur. Tutulan bellek satır başına 3 × Int32 (metin tutulmaz).
 * 4) CP ve Siparişler yüzeyleri bu dizini kullanır ve sonuçları değişmez.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const index=require('../server/lib/read-model/model-option-index');
const facets=require('../server/lib/read-model/orders-facets');
const cpQuery=require('../server/lib/read-model/cp-query');
const optionStats=require('../public/model-option-stats');

function rng(seed){let x=seed>>>0||1;return ()=>{x^=x<<13;x>>>=0;x^=x>>>17;x^=x<<5;x>>>=0;return x/4294967296;};}
function fixture(count,seed=11){
  const r=rng(seed),pick=list=>list[Math.floor(r()*list.length)];
  return Array.from({length:count},(_,i)=>({_id:`r${i}`,'Order Code':i%13===0?'':pick(['5000001',' 5000002','ABC-1','abc-1',String(5000000+(i%900))]),
    STATUS:pick(['Production','In Transit','']),Season:pick(['S5','W5']),'Ex-factory':new Date(2026,11,1+(i%40)),
    'Model Name':i%11===0?'':pick([`Model ${i%97}`,'kız tişört','KIZ TİŞÖRT','  Kız   Tişört ']),'C.Code':i%7===0?'':pick(['R','k','i','ı','İ']),
    plmId:i%5===0?`P${i%31}`:'',styleId:i%19===0?`S${i%3}`:'','Order Quantity':String(i%300)}));
}
const want=list=>{const s=optionStats.getModelOptionStats(list,{optionMode:'unique'});return {rowCount:s.rowCount,modelCount:s.modelCount,optionCount:s.optionCount,orderCount:optionStats.getOrderCount(list)};};

test('sayım satırı BLModelOptionStats ile birebir aynı (alt kümeler, sıra, boş)', () => {
  const rows=fixture(900,23);
  const all=rows.map((_,i)=>i);
  for(const idx of [all,all.slice().reverse(),all.filter(i=>i%3===0),all.filter(i=>i%7===0).reverse(),[],[5]]){
    assert.deepEqual(index.modelOptionStats(rows,idx),want(idx.map(i=>rows[i])));
  }
});

test('sıra numarasına bağlı anahtarlı veri kümesi gerçek fonksiyonlara düşer', () => {
  const rows=fixture(50,3);
  rows[4]={'C.Code':''};rows[9]={'C.Code':'R'};rows[12]={_id:'0','C.Code':''};
  const idx=[12,9,4,0,1,2];
  assert.equal(index.indexOf(rows).exact,false);
  assert.deepEqual(index.modelOptionStats(rows,idx),want(idx.map(i=>rows[i])));
});

test('dizin satır dizisi başına bir kez kurulur; yeni dizi yeniden kurulur; metin tutulmaz', () => {
  const rows=fixture(400,5);
  const before=index.stats().builds;
  const a=index.indexOf(rows),b=index.indexOf(rows);
  assert.equal(a,b);
  assert.equal(index.stats().builds-before,1);
  for(const key of ['model','option','order'])assert.ok(a[key] instanceof Int32Array&&a[key].length===rows.length,key);
  const patched=rows.slice();patched[3]={...rows[3],'Model Name':'Yeni Model'};
  assert.notEqual(index.indexOf(patched),a);
  assert.equal(index.stats().builds-before,2);
  assert.deepEqual(index.modelOptionStats(patched,patched.map((_,i)=>i)),want(patched));
});

test('Siparişler ve CP yüzeyleri dizini kullanır; ikinci istek yeniden kurmaz', () => {
  const rows=fixture(300,9),dataset={rows,haystacks:new WeakMap()};
  const request={version:1,today:'2026-12-06',kpi:true,sums:['Order Quantity']};
  const first=facets.runOrdersFacets(dataset,request);
  const before=index.stats().builds;
  const second=facets.runOrdersFacets(dataset,{...request,search:{text:'kız',plainMode:'contains'}});
  assert.equal(index.stats().builds,before,'ikinci Siparişler isteği dizini yeniden kurmamalı');
  assert.deepEqual(first.stats,want(rows));
  assert.equal(second.stats.rowCount,second.total);
  assert.ok(second.total>0&&second.total<rows.length);
  const helpers={computedOf:()=>null,code:value=>value?String(value):'',rank:()=>Number.POSITIVE_INFINITY,codes:()=>['P1']};
  const cp=cpQuery.runCpFacets(dataset,request,helpers);
  assert.equal(index.stats().builds,before,'CP yüzeyleri aynı satır dizisinde dizini yeniden kurmamalı');
  assert.deepEqual(cp.stats,want(rows));
});

test('büyük/küçük harf, Türkçe ve özel karakterli anahtarlarda sayım aynı (keyText birebirliği)', () => {
  const names=['straße','STRASSE','Straße ','ımbat','IMBAT','İmbat','imbat','ǆ','Ǆ','ǅ','ﬁ','FI','  a  b ','A B','123','０１','Ω','ω','ς','Σ'];
  const rows=[];let n=0;
  for(const model of names)for(const colour of ['r','R','ı','I','i','İ',''])for(const plm of ['','p1','P1'])
    rows.push({_id:`x${n++}`,'Model Name':model,'C.Code':colour,plmId:plm,'Order Code':model});
  const all=rows.map((_,i)=>i);
  for(const idx of [all,all.filter(i=>i%2),all.filter(i=>i%5===1).reverse()])
    assert.deepEqual(index.modelOptionStats(rows,idx),want(idx.map(i=>rows[i])));
});
