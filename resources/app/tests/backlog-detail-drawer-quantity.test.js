'use strict';
// Backlog detay çekmecesinin başlık miktarı pivotla aynı ölçüyü toplar: operasyon
// satırının "Adet"i. Parsiyelli siparişte her satır aynı Net Alım Sipariş
// Miktarı'nı taşır; onu toplamak pivotun iki katına kadar çıkan bir sayı veriyordu.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const canonical=require('../server/lib/canonical-fields.js');
const layout=require('../public/detail-report-layout.js');
const source=fs.readFileSync(require.resolve('../public/detail-drawer.js'),'utf8');
const start=source.indexOf('function renderReportStats(rows){'),end=source.indexOf('\n',source.indexOf('stats.innerHTML=',start));

function stats(moduleId,columns,rows){
  const host={innerHTML:''};
  const context={document:{querySelector:()=>host},active:{columns},root:{BLDetailReportLayout:layout,BLCanonicalFields:canonical},
    detailModule:()=>moduleId,rawValueOf:(col,row)=>row[col.key],clean:v=>String(v==null?'':v).trim(),L:tr=>tr,isEn:()=>false,escapeHtml:v=>String(v)};
  vm.runInNewContext(source.slice(start,end)+'\n}\nrenderReportStats(rows);',{...context,rows});
  return host.innerHTML;
}

test('Backlog "Adet" resolves to the operational quantity, not the collection quantity',()=>{
  assert.equal(canonical.canonicalId('backlog','Adet'),'shipmentQuantity');
  for(const other of ['cp','orders','overview','collection'])assert.notEqual(canonical.canonicalId(other,'Adet'),'shipmentQuantity');
});

test('Backlog detail headline sums Adet across partial rows, matching the pivot',()=>{
  const columns=['Sipariş Kod','Model Adı','Net Alım Sipariş Miktarı','Adet'].map(key=>({key,label:key}));
  const rows=[
    {'Sipariş Kod':'4100001','Model Adı':'A','Net Alım Sipariş Miktarı':1000,'Adet':600},
    {'Sipariş Kod':'4100001','Model Adı':'A','Net Alım Sipariş Miktarı':1000,'Adet':400},
    {'Sipariş Kod':'4100002','Model Adı':'B','Net Alım Sipariş Miktarı':500,'Adet':500},
  ];
  const html=stats('backlog',columns,rows);
  assert.match(html,/^<div><b>1\.500<\/b><span>Adet<\/span><\/div>/,html);
  assert.doesNotMatch(html,/2\.500/);
});

test('CP detail headline still sums the order quantity',()=>{
  const columns=['Order Code','Order Quantity'].map(key=>({key,label:key}));
  const html=stats('cp',columns,[{'Order Code':'1','Order Quantity':10},{'Order Code':'2','Order Quantity':5}]);
  assert.match(html,/^<div><b>15<\/b><span>Order Quantity<\/span><\/div>/,html);
});
