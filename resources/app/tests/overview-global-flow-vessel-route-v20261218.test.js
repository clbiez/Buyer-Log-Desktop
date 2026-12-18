'use strict';
/* Global Flow — "VesselFinder'da Aç" bağlantısı ve IAS Gemi Hat Bilgisi ile
   Ümit Burnu koridoru. Konum hâlâ hesaplanan operasyonel ilerlemedir; Buyer Log
   siteden veri okumaz, yalnız gemi adıyla arama sayfasını kullanıcıya açar. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const flow=require('../public/overview-global-flow.js');
const parse=require('../server/lib/parse.js');
const SOURCE=fs.readFileSync(path.join(__dirname,'..','public','overview-global-flow.js'),'utf8');
const R=flow.ROUTING;
const DAY=86400000;
const NOW=Date.UTC(2026,11,18);
const iso=ms=>new Date(ms).toISOString().slice(0,10);
const SEA_RULES=[{delType:'Gemi',days:70,countries:[],seasons:[]},{delType:'Gemi + Uçak',days:35,countries:[],seasons:[]}];
const CAPE_ORIGINS=['Bangladesh','China','Vietnam','Cambodia','Myanmar','Indonesia','Japan','South Korea','Sri Lanka','India','Pakistan','UAE'];
const lonLat=points=>points.map(p=>[p.lon,p.lat]);

function cpRow(extra={}){
  return {'Order Code':'1001','Model Name':'MODEL-1','C.Code':'01','Colour':'SİYAH','PLM ID':'55','Season':'W26','Country':'Bangladesh','Manufacturer':'SUP','Buyer':'Ayşe','Buyer Grup (TR)':'WOMEN','STATUS':'Üretimde','Del. Type':'Gemi','Order Quantity':1000,'Priority':'',...extra};
}
function segment(extra={}){return {id:'partial-0',kind:'partial',partialNo:1,quantity:100,status:'Yol Operasyonları',arrival:null,delType:'Gemi',handover:iso(NOW-20*DAY),sourceRow:1,importFile:'',containerNo:'',vesselName:'',seaRoute:'',...extra};}
function transitRec(id,extra={},row={}){
  const [rec]=flow.shipmentPartialsFromRows([cpRow({'Order Code':id,...row,_logisticSegments:[segment({sourceRow:Number(String(id).replace(/\D/g,''))||1,...extra})]})],'cp');
  return rec;
}
function minLat(points){return Math.min(...points.map(p=>p.lat));}
// Kızıldeniz + Süveyş kutusu: Ümit Burnu rotası buraya hiç girmez.
function touchesSuez(points){return points.some(p=>p.lon>32&&p.lon<44&&p.lat>12&&p.lat<31.5);}

test('gemi gövdesi adı IAS sefer kodu biçimlerinden ayıklanır; grup anahtarı değişmez',()=>{
  const cases=[
    ['MSC ANNA / 123E','MSC ANNA'],
    ['EVER GIVEN ( 2W51R)','EVER GIVEN'],
    ['CMA CGM TAGE - 2AB3CD1EF','CMA CGM TAGE'],
    ['ER KOBE-123E','ER KOBE'],
    ['MAERSK KOLKATA V.A1234B','MAERSK KOLKATA'],
    ['COSCO SHIPPING ARIES AB123C','COSCO SHIPPING ARIES'],
    ['  ONE   HAMBURG ','ONE HAMBURG'],
    ['MSC AURORA','MSC AURORA'],
    ['',''],[null,''],
  ];
  for(const [input,hull] of cases)assert.equal(flow.vesselHullName(input),hull,String(input));
  // Araç gruplaması bugünkü gibi sefer dahil tam ad üzerinden kalır.
  assert.notEqual(transitRec('A1',{vesselName:'MSC ANNA / 123E'}).vesselKey,transitRec('A2',{vesselName:'MSC ANNA / 124E'}).vesselKey);
});

test('VesselFinder bağlantısı yalnız gemi gövdesi adıyla arama sayfasını kurar',()=>{
  assert.equal(flow.vesselFinderUrl('MSC ANNA / 123E'),'https://www.vesselfinder.com/vessels?name=MSC%20ANNA');
  assert.equal(flow.vesselFinderUrl('A&B ŞİP'),'https://www.vesselfinder.com/vessels?name=A%26B%20%C5%9E%C4%B0P');
  assert.equal(flow.vesselFinderUrl(''),'');
  assert.equal(flow.vesselFinderUrl('   '),'');
});

test('detay çekmecesi bağlantıyı kullanıcının tarayıcısında açar; modül siteden veri çekmez',()=>{
  assert.match(SOURCE,/async function openRecordsDrawer\(title,records,subtitle,options\)/);
  assert.match(SOURCE,/const vesselUrl=options&&options\.vesselUrl\|\|'';/);
  assert.match(SOURCE,/label:L\('VesselFinder’da Aç','Open in VesselFinder'\),run:\(\)=>\{window\.open\(vesselUrl,'_blank','noopener,noreferrer'\);\}/);
  assert.match(SOURCE,/openRecordsDrawer\(title,v\.records,[^;]*\{vesselUrl:vesselFinderUrl\(v\.vesselName\)\}\);return;\}/,'gemi aracı gemi bağlantısını çekmeceye geçirir');
  assert.match(SOURCE,/\{vesselUrl:p&&p\.leg\.mode==='sea'\?vesselFinderUrl\(hit\.rec\.vesselName\):''\}/,'tekil sevkiyat yalnız deniz ayağında bağlantı alır');
  assert.doesNotMatch(SOURCE,/fetch\([^)]*vessel/i);
  assert.doesNotMatch(SOURCE,/fetch\([^)]*VESSELFINDER/);
});

test('Gemi Hat Bilgisi Ümit Burnu / Süveyş olarak sınıflanır',()=>{
  assert.equal(flow.seaRouteKind('Ümit Burnu'),'cape');
  assert.equal(flow.seaRouteKind('ÜMİT BURNU'),'cape');
  assert.equal(flow.seaRouteKind('Cape of Good Hope'),'cape');
  assert.equal(flow.seaRouteKind('Süveyş Kanalı'),'suez');
  assert.equal(flow.seaRouteKind('SUEZ CANAL'),'suez');
  assert.equal(flow.seaRouteKind(''),'');
  assert.equal(flow.seaRouteKind('Bilinmiyor'),'');
});

test('Ümit Burnu koridoru aynı limandan çıkar, Süveyş’e girmez, Cape Agulhas’ı dolaşır ve İstanbul’da biter',()=>{
  const arrival=lonLat([R.ARRIVAL_PORT])[0];
  for(const country of CAPE_ORIGINS){
    const cape=R.capeSea(country),suez=R.sea(country);
    assert.ok(cape.length>10,country);
    assert.deepEqual(lonLat(cape.slice(0,1)),lonLat(suez.slice(0,1)),country+' aynı limandan çıkar');
    assert.deepEqual(lonLat(cape.slice(-1))[0],arrival,country+' İstanbul limanında biter');
    assert.ok(minLat(cape)<-34,country+' Ümit Burnu’nu dolaşır');
    assert.ok(!touchesSuez(cape),country+' Süveyş/Kızıldeniz’e girmez');
    assert.ok(touchesSuez(suez),country+' varsayılan rota Süveyş’ten geçer');
  }
  for(const country of ['Egypt','Australia','Turkey',''])assert.deepEqual(R.capeSea(country),[],country+' için Ümit Burnu varyantı yok');
});

test('Güney Afrika rotası ortak Atlantik koridoruna taşındıktan sonra aynı kalır',()=>{
  const route=lonLat(R.sea('South Africa'));
  assert.deepEqual(route.slice(1,11),[[18.1,-34.3],[5,-28],[-2,-15],[-5,0],[-18,5],[-24,15],[-22,25],[-16,32],[-9,35],[-5.5,35.9]]);
  assert.deepEqual(route.at(-1),lonLat([R.ARRIVAL_PORT])[0]);
});

test('routeLegsFor yalnız saf deniz ayağında Ümit Burnu koridorunu seçer',()=>{
  const plain=flow.routeLegsFor('Bangladesh','sea');
  assert.deepEqual(flow.routeLegsFor('Bangladesh','sea','Süveyş Kanalı'),plain);
  assert.deepEqual(flow.routeLegsFor('Bangladesh','sea',''),plain);
  const cape=flow.routeLegsFor('Bangladesh','sea','Ümit Burnu');
  assert.equal(cape.length,1);assert.ok(minLat(cape[0].points)<-34);
  assert.notEqual(cape[0].key,plain[0].key,'Ümit Burnu ayağı ayrı rota anahtarı taşır');
  assert.deepEqual(flow.routeLegsFor('Bangladesh','sea-air','Ümit Burnu'),flow.routeLegsFor('Bangladesh','sea-air'));
  assert.deepEqual(flow.routeLegsFor('Egypt','sea','Ümit Burnu'),flow.routeLegsFor('Egypt','sea'),'varyantı olmayan ülke Süveyş’e düşer');
});

test('aynı gemide Gemi Hat Bilgisi çoğunluğu kazanır; eşitlikte Süveyş; adsız parsiyel kendi rotasını kullanır',()=>{
  const records=[
    transitRec('A1',{vesselName:'MSC AURORA / 1E',seaRoute:'Ümit Burnu'}),
    transitRec('A2',{vesselName:'MSC AURORA / 1E',seaRoute:'Ümit Burnu',handover:iso(NOW-24*DAY)}),
    transitRec('A3',{vesselName:'MSC AURORA / 1E',seaRoute:'Süveyş Kanalı',handover:iso(NOW-22*DAY)}),
    transitRec('B1',{vesselName:'EVER GIVEN / 9W',seaRoute:'Ümit Burnu'}),
    transitRec('B2',{vesselName:'EVER GIVEN / 9W',seaRoute:'Süveyş Kanalı'}),
    transitRec('C1',{vesselName:'',seaRoute:'Ümit Burnu',handover:iso(NOW-40*DAY)}),
  ];
  const model=flow.buildFlowModel(records,{rules:SEA_RULES,now:NOW});
  const aurora=model.vehicles.filter(v=>v.vesselKey===records[0].vesselKey);
  assert.equal(aurora.length,1,'çoğunluk kuralı gemiyi tek araçta tutar');
  assert.equal(aurora[0].records.length,3);assert.equal(aurora[0].seaRoute,'cape');
  assert.ok(minLat(aurora[0].leg.points)<-34);
  const given=model.vehicles.filter(v=>v.vesselKey===records[3].vesselKey);
  assert.equal(given.length,1);assert.equal(given[0].seaRoute,'');
  assert.deepEqual(given[0].leg.points,flow.routeLegsFor('Bangladesh','sea')[0].points,'eşitlikte bugünkü Süveyş koridoru');
  const unnamed=model.vehicles.find(v=>v.records.some(r=>r.orderCode==='C1'));
  assert.equal(unnamed.seaRoute,'cape');
  assert.ok(model.edges.some(e=>e.mode==='sea'&&Math.min(e.a.lat,e.b.lat)<-34),'Ümit Burnu rota çizgisi araçla birlikte çizilir');
});

test('Ümit Burnu varyantı olmayan çıkış (Mısır) kendi rotasında kalır ve gemi çoğunluğuna oy vermez',()=>{
  const vessel={vesselName:'MSC NILE / 4W',seaRoute:'Ümit Burnu'};
  const records=[
    transitRec('E1',vessel,{Country:'Egypt'}),transitRec('E2',vessel,{Country:'Egypt'}),
    transitRec('B1',{vesselName:'MSC NILE / 4W',seaRoute:'Süveyş Kanalı'}),
  ];
  assert.equal(records[0].origin.name,'Egypt');
  const model=flow.buildFlowModel(records,{rules:SEA_RULES,now:NOW});
  const egypt=model.vehicles.find(v=>v.records.some(r=>r.orderCode==='E1'));
  assert.equal(egypt.seaRoute,'','Mısır aracı Ümit Burnu diye etiketlenmez');
  assert.deepEqual(egypt.leg.points,flow.routeLegsFor('Egypt','sea')[0].points);
  const bangladesh=model.vehicles.find(v=>v.records.some(r=>r.orderCode==='B1'));
  assert.equal(bangladesh.seaRoute,'');assert.ok(touchesSuez(bangladesh.leg.points),'Mısır oyları Bangladeş ayağını Ümit Burnu’na çevirmez');
});

test('Gemi Hat Bilgisi yoksa model bugünküyle aynıdır',()=>{
  const build=route=>flow.buildFlowModel([
    transitRec('A1',{vesselName:'MSC AURORA',seaRoute:route}),
    transitRec('A2',{vesselName:'',seaRoute:route,handover:iso(NOW-30*DAY)}),
  ],{rules:SEA_RULES,now:NOW});
  const shape=m=>m.vehicles.map(v=>[v.legKey,v.records.length,v.progress]).concat(m.edges.map(e=>e.key));
  assert.deepEqual(shape(build('Süveyş Kanalı')),shape(build('')));
});

test('IAS Gemi Hat Bilgisi CP segmentine, Backlog parsiyeline ve harita kaydına taşınır',()=>{
  const ov={antrepoMatchConfig:parse.defaultAntrepoMatchConfig(),submap:{},delmap:{},suppfobmap:{},suppfobmetamap:{},notesmap:{},licensormap:{},pricingRules:[],transitRules:[]};
  const asasRow={'Sipariş Kod':'A','Model Adı':'MODEL-1','Renk Kod':'C01','Renk':'SİYAH','Net Alım Sipariş Miktarı':10000,'Kalan Alım Sipariş Miktarı':3000,'FOB Fiyatı':5,'Üretici':'SUPPLIER','Sezon':'W6','Buyer Grup (TR)':'BG','Siparişin Üretildiği Ülke':'BANGLADES','Orijinal Exfactory Merch Tarih':'2026-01-01','Retail Depo Tarih Yıl Ay Gün':'2026-06-01','Model Bütçe Tarih Yıl Ay Gün':'2026-06-15'};
  const iasRow=extra=>({'Sipariş Kod':'A','Ürün Ad':'MODEL-1','Renk Kod':'C01','Renk Tanım':'SİYAH','Supplier Portal Statü':'Yol Operasyonları','Tahmini Antrepo Giriş Tarihi':'2026-03-01','HANDOVER Tarihi':'2026-02-20','Vasita Tanim':'Gemi','Yükleme Toplam Adet':3000,'Net Alım Sipariş Miktarı':10000,'İthalat Dosya No':'IMP-1','Konteyner No':'CONT-1','Gemi Ad':'MSC AURORA','Gemi Hat Bilgisi':'Ümit Burnu',...extra});
  const orders=parse.parseASASRows([asasRow],ov.antrepoMatchConfig).orders;
  const map=parse.parseAntrepoRows([iasRow(),iasRow({'İthalat Dosya No':'IMP-2','Konteyner No':'CONT-2','Gemi Hat Bilgisi':'','Supplier Portal Statü':'Depoda','Yükleme Toplam Adet':4000})],ov.antrepoMatchConfig);
  const cp=parse.buildCPRowsFromASAS(orders,map,ov);
  const partials=cp[0]._logisticSegments.filter(s=>s.kind==='partial');
  assert.deepEqual(partials.map(s=>[s.importFile,s.seaRoute]).sort(),[['IMP-1','Ümit Burnu'],['IMP-2','']]);
  const records=flow.shipmentPartialsFromRows(cp,'cp');
  assert.ok(records.some(r=>r.shipmentFile==='IMP-1'&&r.seaRoute==='cape'&&r.state==='transit'));
  const backlog=parse.buildBacklogTemplateRows(orders,map,ov,{},[]);
  assert.ok(backlog.some(row=>row._partial&&row._partial.importFile==='IMP-1'&&row._partial.seaRoute==='Ümit Burnu'));
  assert.ok(flow.shipmentPartialsFromRows(backlog,'backlog').some(r=>r.shipmentFile==='IMP-1'&&r.seaRoute==='cape'));
});

test('eski IAS anlık görüntüsü Gemi Hat Bilgisi’ni kaynak alanlarından aynı kuralla çözer',()=>{
  const ov={antrepoMatchConfig:parse.defaultAntrepoMatchConfig(),submap:{},delmap:{},suppfobmap:{},suppfobmetamap:{},notesmap:{},licensormap:{},pricingRules:[],transitRules:[]};
  const asasRow={'Sipariş Kod':'A','Model Adı':'MODEL-1','Renk Kod':'C01','Renk':'SİYAH','Net Alım Sipariş Miktarı':10000,'Kalan Alım Sipariş Miktarı':3000,'FOB Fiyatı':5,'Üretici':'SUPPLIER','Sezon':'W6','Buyer Grup (TR)':'BG','Siparişin Üretildiği Ülke':'BANGLADES','Orijinal Exfactory Merch Tarih':'2026-01-01','Retail Depo Tarih Yıl Ay Gün':'2026-06-01','Model Bütçe Tarih Yıl Ay Gün':'2026-06-15'};
  const orders=parse.parseASASRows([asasRow],ov.antrepoMatchConfig).orders;
  const map=parse.parseAntrepoRows([{'Sipariş Kod':'A','Ürün Ad':'MODEL-1','Renk Kod':'C01','Renk Tanım':'SİYAH','Supplier Portal Statü':'Yol Operasyonları','HANDOVER Tarihi':'2026-02-20','Vasita Tanim':'Gemi','Yükleme Toplam Adet':3000,'İthalat Dosya No':'IMP-1'}],ov.antrepoMatchConfig);
  let rewritten=0;
  (function strip(value,depth){
    if(!value||typeof value!=='object'||depth>6)return;
    if(Object.prototype.hasOwnProperty.call(value,'seaRoute')&&Object.prototype.hasOwnProperty.call(value,'vesselName')){
      delete value.seaRoute;value._sourceFields={...(value._sourceFields||{}),'Gemi Hat Bilgisi':'Ümit Burnu'};rewritten++;return;
    }
    (value instanceof Map?[...value.values()]:Object.values(value)).forEach(child=>strip(child,depth+1));
  })(map,0);
  assert.ok(rewritten>0,'fixture eski anlık görüntüye çevrildi');
  const cp=parse.buildCPRowsFromASAS(orders,map,ov);
  assert.deepEqual(cp[0]._logisticSegments.filter(s=>s.kind==='partial').map(s=>s.seaRoute),['Ümit Burnu']);
});

test('okuma modeli Gemi Hat Bilgisi’ni taşır ve eski alan listesini reddeder',()=>{
  assert.ok(flow.READ_MODEL_RECORD_FIELDS.includes('seaRoute'));
  const payload=flow.encodeReadModelRecords([cpRow({_logisticSegments:[segment({vesselName:'MSC AURORA',seaRoute:'Ümit Burnu'})]})],'cp',{sourceRevision:'r1'});
  const wire=JSON.parse(JSON.stringify(payload));
  const [rec]=flow.hydrateReadModelRecords(wire);
  assert.equal(rec.seaRoute,'cape','harita kaydı yalnız rota türünü taşır');
  assert.throws(()=>flow.hydrateReadModelRecords({...wire,fields:wire.fields.filter(f=>f!=='seaRoute')}),/contract mismatch/);
});
