'use strict';
// I akışı (2026-12-06): Backlog ilk açılışında gereksiz iş kaldırılır, çıktı aynı kalır.
const test=require('node:test');
const assert=require('node:assert/strict');
const parse=require('../server/lib/parse');
const dimension=require('../public/date-dimension');

const ov=()=>({notesmap:{},submap:{},suppfobmap:{},suppfobmetamap:{},delmap:{},licensormap:{},datemap:{},pricingRules:[],transitRules:[]});
const order=(index,extra={})=>({ocode:5200000+index,model:'DEMO-'+index,ccode:'01',colour:'BLACK',season:'S7',countryRaw:'TURKIYE',manufacturer:'DEMO',category:'KNIT',
  buyer:'BUYER',buyerGrup:'KIDS',line:'LINE',qty:100,kalan:100,opd:new Date(2026,0,1),ex:new Date(2026,10,1),retail:new Date(2026,11,1),mb:new Date(2026,11,15),...extra});
const MONTH_FIELDS=[['Orijinal Exfactory Merch Ay','ex'],['Retail Depo Merch Yil Ay','retail'],['Model Bütçe Merch Yil Ay','mb']]; // i18n-ignore
const WEEK_FIELDS=[['Model Bütçe Yil Hafta','mb'],['Retail Depo Merch Yil Hafta','retail']]; // i18n-ignore
const week=value=>{const key=dimension.bucketKey(value,'week');return key?key.replace('-W','-'):'';};
// Beklenen değer bellekten bağımsız, doğrudan takvim motorundan hesaplanır.
function assertBuckets(rows,orders){
  assert.equal(rows.length,orders.length);
  rows.forEach((row,index)=>{
    for(const [header,field] of MONTH_FIELDS)assert.equal(row[header],dimension.bucketKey(orders[index][field],'month'),header+' #'+index);
    for(const [header,field] of WEEK_FIELDS)assert.equal(row[header],week(orders[index][field]),header+' #'+index);
  });
}

test('Backlog şablon satırları takvim kovasını satır başına değil farklı gün başına hesaplar',()=>{
  // 60 sipariş, her alanda aynı gün (her sipariş kendi Date nesnesiyle): ex → ay; retail ve mb → ay + hafta.
  const orders=Array.from({length:60},(_,index)=>order(index));
  const original=dimension.bucketKey;let calls=0;
  dimension.bucketKey=function(){calls++;return original.apply(this,arguments);};
  let rows;
  try{rows=parse.buildBacklogTemplateRows(orders,{},ov(),{});}finally{dimension.bucketKey=original;}
  assert.equal(calls,5,'5 farklı (gün, ayrıntı) çifti için 5 çağrı; satır başına yeniden hesap yok');
  assertBuckets(rows,orders);
});

test('Takvim kovası belleği farklı günleri, boş ve Date olmayan değerleri karıştırmaz',()=>{
  const days=[new Date(2026,11,27),new Date(2026,11,28),new Date(2027,0,3),new Date(2027,0,4),new Date(2026,5,30),new Date(2026,6,1)];
  const orders=Array.from({length:48},(_,index)=>order(index,{
    ex:new Date(days[index%days.length].getTime()),
    retail:new Date(days[(index+1)%days.length].getTime()),
    // Model Bütçe: Date, boş, ISO metin ve geçersiz Date sırayla.
    mb:[new Date(days[(index+2)%days.length].getTime()),null,'2026-12-28',new Date(NaN)][index%4],
  }));
  assertBuckets(parse.buildBacklogTemplateRows(orders,{},ov(),{}),orders);
});

test('Takvim kovası belleği çağrıya özeldir: merch takvimi değişince eski kova dönmez',()=>{
  const orders=Array.from({length:6},(_,index)=>order(index,{retail:new Date(2026,11,28),mb:new Date(2026,11,29)}));
  dimension.clearMerchCalendar();
  try{
    const legacy=parse.buildBacklogTemplateRows(orders,{},ov(),{});
    assertBuckets(legacy,orders);
    // 28.12.2026 haftası LCW takviminde 2027 Ocak 1. hafta; ISO takviminde 2026 Aralık 53. hafta.
    dimension.setMerchCalendar({weeks:[{lcwYear:2027,lcwWeek:1,lcwMonth:1,lcwMonthWeek:1,start:'2026-12-28',end:'2027-01-03'}]});
    const merch=parse.buildBacklogTemplateRows(orders,{},ov(),{});
    assertBuckets(merch,orders);
    assert.notEqual(merch[0]['Retail Depo Merch Yil Hafta'],legacy[0]['Retail Depo Merch Yil Hafta']); // i18n-ignore
    assert.equal(merch[0]['Retail Depo Merch Yil Ay'],dimension.bucketKey('2026-12-28','month')); // i18n-ignore
  }finally{dimension.clearMerchCalendar();}
});

test('Satır belleği isabetinde sipariş kapsamı (tarih yaması, ufuk, yetki süzmesi) yeniden kurulmaz; sonuç aynı',()=>{
  const tasks=require('../server/lib/compute-tasks');
  const orders=Array.from({length:40},(_,index)=>order(index,{retail:new Date(2026,11,1+index%20)}));
  const source={loadedAt:'r1',asasOrders:orders,asasOrdersByTarget:{backlog:orders},antrepoMap:{},antrepoMapByTarget:{backlog:{}}};
  const data=()=>({overrides:ov(),horizons:{},headers:['Sipariş Kod'],sourceRevision:'rev-open-1',rowsRevision:'rows-1',calendar:{configured:false},options:{},sourceColumns:[],today:'2026-12-06'}); // i18n-ignore
  const json=(kind,extra={})=>tasks.serialize(tasks.buildBacklog(kind,source,{...data(),...extra}),'api');
  const kinds=[['delivery-items',{}],['rows',{rowIndices:[3,0]}],['export',{}],['v3-items',{}]];
  // Beklenen: her tür belleksiz (soğuk) üretilir.
  const expected=kinds.map(([kind,extra])=>{tasks._clearRowsMemo();return json(kind,extra);});
  const original=parse.applyDateOverrides;let scoped=0;
  parse.applyDateOverrides=function(){scoped++;return original.apply(this,arguments);};
  try{
    tasks._clearRowsMemo();
    json('v3-items');
    assert.equal(scoped,1,'ilk görev kapsamı bir kez kurar');
    const warm=kinds.map(([kind,extra])=>json(kind,extra));
    assert.equal(scoped,1,'bellek isabetli görevler kapsamı yeniden kurmaz');
    assert.deepEqual(warm,expected);
    // Bellekten yararlanmayan türler kapsamı kurmaya devam eder.
    tasks.buildBacklog('grouped',source,{...data(),options:{groupBy:['season']}});
    assert.equal(scoped,2);
  }finally{parse.applyDateOverrides=original;tasks._clearRowsMemo();}
});
