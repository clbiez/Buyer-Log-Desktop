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

test('V3 kayıt klonu: iç içe düz nesneler derlenmiş yoldan geçer, sonuç JSON gidiş-dönüşüyle aynı',()=>{
  const tasks=require('../server/lib/compute-tasks'),items=require('../server/lib/read-model/backlog-v3-items');
  const apiDate=value=>JSON.parse(tasks.serialize({v:value})).v;
  const roundTrip=row=>JSON.parse(tasks.serialize(row));
  const clone=items.createRowCloner(apiDate);
  // Gerçek şablon satırları (_partial, _backlogExcel: dizi, tarih, null ve iç nesne taşır).
  const orders=Array.from({length:30},(_,index)=>order(index,{retail:new Date(2026,11,1+index%9)}));
  const rows=parse.buildBacklogTemplateRows(orders,{},ov(),{});
  assert.ok(rows.length>0&&rows.every(row=>row._backlogExcel&&typeof row._backlogExcel==='object'&&row._partial));
  assert.deepStrictEqual(rows.map(clone),rows.map(roundTrip));
  // Çekişmeli iç değerler: düşen değer, sarmalayıcı, toJSON, dizi, '__proto__', sınıf örneği, null prototip.
  const proto=Object.defineProperty({ok:2},'__proto__',{value:{polluted:true},enumerable:true});
  const hostile=[
    {n:{a:1,b:undefined,c:'x'}},{n:{a:1,f:()=>1}},{n:{s:Symbol('s'),d:new Date(2026,0,2)}},
    {n:{num:new Number(3),str:new String('s'),bool:new Boolean(false),nan:NaN,inf:-Infinity}},
    {n:{t:{toJSON:()=>({z:1})},arr:[1,undefined,{d:new Date('2026-03-09T21:00:00.000Z'),u:undefined}],bad:new Date('x')}},
    {n:{deep:{deeper:{deepest:{d:new Date(2026,5,30),u:undefined,k:null}}}}},
    {n:proto},{n:Object.assign(Object.create(null),{a:1,inner:{b:2}})},{n:new Map([[1,2]])},{n:{'a"b':1,"c'd":{'e\n(F)':2,'`${process.exit(1)}`':3}}},
    {n:{1:'bir',b:'iki',0:'sıfır'}},{n:new Number(5)},{n:[{a:{b:new Date(2026,0,2)}}]},
  ];
  assert.deepStrictEqual(hostile.map(clone),hostile.map(roundTrip));
  assert.deepStrictEqual(hostile.map(clone).map(row=>JSON.stringify(row)),hostile.map(roundTrip).map(row=>JSON.stringify(row)),'anahtar sırası da aynı');
  assert.equal(({}).polluted,undefined,'prototip kirlenmez');
  // Sınırsız biçim (veri anahtarlı sözlük) ve çok anahtarlı iç nesne genel yola düşer; sonuç yine aynı.
  const dictionaries=Array.from({length:150},(_,index)=>({n:{['kod-'+index]:{d:new Date(2026,0,1+index%20),u:index%2?undefined:1}}}));
  const wide={n:Object.fromEntries(Array.from({length:200},(_,index)=>['k'+index,index%3?new Date(2026,0,1+index%20):{x:index}]))};
  assert.deepStrictEqual([...dictionaries,wide].map(clone),[...dictionaries,wide].map(roundTrip));
  // Sınır dolduktan sonra da bilinen satır biçimi doğru klonlanır.
  assert.deepStrictEqual(rows.map(clone),rows.map(roundTrip));
});

test('V3 kayıt klonu: iç nesne biçimi bir kez derlenir, derlenen iç biçim sayısı sınırlıdır',()=>{
  const items=require('../server/lib/read-model/backlog-v3-items');
  const Native=Function;let compiled=0;
  globalThis.Function=new Proxy(Native,{construct(target,args){compiled++;return Reflect.construct(target,args);},apply(target,self,args){compiled++;return Reflect.apply(target,self,args);}});
  try{
    const clone=items.createRowCloner(value=>value.toISOString());
    for(let index=0;index<50;index++)clone({a:index,n:{b:index,m:{c:index}}});
    assert.equal(compiled,3,'satır + iki iç biçim birer kez derlenir (iç nesne genel jsonValue gezintisine düşmez)');
    compiled=0;
    for(let index=0;index<500;index++)clone({a:index,n:{['kod-'+index]:1}});
    assert.ok(compiled<=64,'sınırsız iç biçim derlenmez: '+compiled);
  }finally{globalThis.Function=Native;}
});
