'use strict';
// LFL kopyalama / Excel'e Aktar tipli hücre kuralı (2026-12-15 kullanıcı bulgusu):
// · para hücresi "$ 3,28" METNİ değil sayı + "$" biçimi,
// · kıyas verisi olmayan değişim boş (eskiden num(null)=0 → Excel'de 0),
// · değişim formülü yalnız sonucu motorla birebir aynıysa yazılır,
// · toplam satırı tek tanımdan (col.total) ve Excel'de SUBTOTAL ile.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const T=require('../public/table-export.js');
const Engine=require('../public/lfl-calculation-engine.js');

const SOURCE=fs.readFileSync(path.join(__dirname,'..','public','lfl.js'),'utf8');
const BLOCK=SOURCE.slice(SOURCE.indexOf('  /* ===== Tipli dışa aktarım'),SOURCE.indexOf('  function tableVisibleColumnKeys('));

function load(mode='ratio'){
  const num=value=>{const n=Number(value);return Number.isFinite(n)?n:null;};
  const context={
    window:{BLTableExport:T},num,norm:value=>String(value==null?'':value).trim(),isEn:()=>false,
    integer:value=>{const n=num(value);return n==null?'—':Math.round(n).toLocaleString('tr-TR');},
    moneySummary:sum=>sum.currencies.map(c=>`${c} ${sum.byCurrency[c].avg}`).join(' · '),
    metricMode:()=>mode,
    columnRawValue:(col,row)=>col.value?col.value(row):row?.[col.key],
    columnLabel:col=>typeof col.label==='function'?col.label():col.label,
    dateObject:value=>{const m=String(value||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);return m?new Date(Number(m[1]),Number(m[2])-1,Number(m[3])):null;},
    dateTR:value=>String(value||''),
    totalFooterByKey:(visible,values)=>JSON.stringify(values),
  };
  vm.createContext(context);
  vm.runInContext(`${BLOCK};globalThis.api={lflSummaryCell,lflChangeCell,lflChangeFormula,columnExcelCell,columnDisplayText,totalsFooter,lflFooterCells,lflSheetSpec};`,context);
  return context.api;
}
const rowMeta=row=>({valid:row.quantity>0&&row.fob>0,quantity:row.quantity,fob:row.fob,currency:row.currency,order:row.order,model:row.model});
const summary=rows=>Engine.summary(rows,{rowMeta,dtrTypeForRow:()=>'DTR'});
function group(key,current,previous){
  const c=summary(current),p=summary(previous);
  return {key,current:c,previous:p,priceChange:Engine.metricBetween(c,p,'change','ratio'),qty:c.qty,previousQty:p.qty};
}
function columns(api){
  return [
    {key:'key',label:'Category',value:g=>g.key,type:'text'},
    {key:'currentAvg',label:'W6 FOB\nEylül 2026',value:g=>g.current.avg,display:g=>'$ x',summary:g=>g.current,type:'number'},
    {key:'previousAvg',label:'W5 FOB',value:g=>g.previous.avg,display:g=>'$ y',summary:g=>g.previous,type:'number'},
    {key:'priceChange',label:'FOB Change',value:g=>g.priceChange,change:'metric',formula:(ref,g)=>api.lflChangeFormula(ref('currentAvg'),ref('previousAvg'),g.current,g.previous),cellClass:g=>g.priceChange==null?'muted':(g.priceChange<0?'good':'bad'),type:'number'},
    {key:'qty',label:'W6 Units',value:g=>g.qty,type:'number',integer:true,total:'sum'},
    {key:'previousQty',label:'W5 Units',value:g=>g.previousQty,type:'number',integer:true,total:'sum'},
  ];
}
const usd=(fob,quantity,order)=>({fob,quantity,currency:'USD',order,model:order});
const sweat=group('SWEAT',[usd(3.3,60000,'A'),usd(3.2654,57985,'B')],[usd(3.12,34718,'C')]);
const takim=group('TAKIM',[usd(5.65,61955,'D')],[]);

test('money is a number with $ format, missing change is empty, change is a fraction',()=>{
  const api=load(),cols=columns(api);
  const fob=api.columnExcelCell(cols[1],sweat);
  assert.equal(typeof fob.v,'number');assert.equal(fob.z,T.FORMATS.usd);
  assert.ok(Math.abs(fob.v-sweat.current.avg)<1e-12,'full precision, not the rounded screen text');
  assert.deepEqual({...api.columnExcelCell(cols[2],takim)},{v:null});
  assert.deepEqual({...api.columnExcelCell(cols[3],takim)},{v:null},'no comparable data must not become 0');
  const change=api.columnExcelCell(cols[3],sweat);
  assert.equal(change.z,T.FORMATS.percentSigned);assert.equal(change.tone,'bad');
  assert.ok(Math.abs(change.v-sweat.priceChange/100)<1e-12);
  assert.equal(api.columnExcelCell(cols[4],takim).z,T.FORMATS.integer);
});

test('mixed TRY + USD summary stays readable text and gets no formula',()=>{
  const api=load();
  const mixed=group('MIX',[usd(3,10,'A'),{fob:100,quantity:5,currency:'TRY',order:'B',model:'B'}],[usd(2.5,10,'C')]);
  assert.equal(typeof api.lflSummaryCell(mixed.current).v,'string');
  assert.equal(api.lflChangeFormula('B2','C2',mixed.current,mixed.previous),null);
});

test('change formula reproduces the engine value exactly and follows the metric mode',()=>{
  const api=load();
  assert.equal(api.lflChangeFormula('B2','C2',sweat.current,sweat.previous),'B2/C2-1');
  const viaFormula=sweat.current.avg/sweat.previous.avg-1;
  assert.ok(Math.abs(viaFormula-sweat.priceChange/100)<1e-12,'Excel formula = engine LFL change');
  assert.equal(api.lflChangeFormula(null,'C2',sweat.current,sweat.previous),null,'hidden source column → value only');
  assert.equal(load('difference').lflChangeFormula('B2','C2',sweat.current,sweat.previous),'B2-C2');
  const diff=load('difference').lflChangeCell(0.0123,'metric');
  assert.deepEqual({...diff},{v:0.0123,z:T.FORMATS.rateSigned});
});

test('sheet spec wires row formulas, SUBTOTAL totals and conditional change colour',()=>{
  const api=load(),cols=columns(api),spec=api.lflSheetSpec(cols,[sweat,takim]);
  assert.equal(spec.columns[1].header,'W6 FOB\nEylül 2026');
  assert.equal(spec.rows[0][3].f,'B2/C2-1');
  assert.equal(spec.rows[1][3].f,undefined,'no comparison → no formula');
  assert.equal(spec.rows[0][3].tone,undefined,'colour comes from conditional formatting');
  assert.deepEqual({...spec.columns[3].tone},{good:'<',threshold:.0005});
  assert.equal(spec.footer[0].v,'Toplam');
  assert.equal(spec.footer[4].f,'SUBTOTAL(109,E2:E3)');
  assert.equal(spec.footer[4].v,sweat.qty+takim.qty);
  assert.equal(spec.footer[5].f,'SUBTOTAL(109,F2:F3)');
  assert.equal(spec.footer[3].v,null);
  // Genişlik içerikten: en uzun görünen değer kesilmez, sınırlar 10..50.
  const longest=Math.max(...spec.rows.map(row=>String(row[0].text??row[0].v).length));
  assert.ok(spec.columns[0].width>=Math.min(50,longest+2),'first column fits its longest value');
  spec.columns.forEach(col=>assert.ok(col.width>=10&&col.width<=50));
});

test('screen footer, copied total and Excel total share one definition',()=>{
  const api=load(),cols=columns(api);
  const footer=api.totalsFooter(cols);
  assert.equal(footer([sweat,takim],[]),JSON.stringify({qty:(sweat.qty+takim.qty).toLocaleString('tr-TR'),previousQty:sweat.previousQty.toLocaleString('tr-TR')}));
  assert.equal(api.totalsFooter([{key:'name'}]),null);
  const copied=api.lflFooterCells(cols,[sweat,takim]);
  assert.equal(copied[4].f,undefined,'clipboard total has no formula');
  assert.equal(copied[4].text,(sweat.qty+takim.qty).toLocaleString('tr-TR'));
});

test('order code is an identifier text without thousands dots; multi-line header is copy-friendly',()=>{
  const api=load();
  const cell=api.columnExcelCell({key:'orderCode',type:'text'},{orderCode:'1.234.567'});
  assert.deepEqual({...cell},{v:'1234567',z:'@'});
  // Renk kodu metin kalır: baştaki sıfırlar Excel'de sayıya dönüşüp kaybolmaz (v6.31 sözleşmesi).
  assert.deepEqual({...api.columnExcelCell({key:'colourCode',type:'text'},{colourCode:'0012'})},{v:'0012',z:'@'});
  assert.equal(api.columnDisplayText({key:'x',display:()=>'—'},{}),'');
});
