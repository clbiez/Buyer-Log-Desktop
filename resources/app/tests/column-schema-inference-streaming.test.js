'use strict';
// Akış B (2026-12-06): tür çıkarımı satırlarda ara dizi kurmadan gezinir. Sonuç, eski
// (map + filter ile değer dizisi kuran) algoritmayla her girdide aynı olmalıdır.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const schema=require('../public/column-schema');
const source=fs.readFileSync(path.join(__dirname,'..','public','column-schema.js'),'utf8');

// Değişiklik öncesi inferType + valuesOf (main 73eec43) — başvuru uygulaması.
const CODE_HINT=/(code|kod|id|no|number|numara|plm|style|model|colour|color|season|order)/i;
const DATE_HINT=/(date|tarih|day|g[uü]n|opd|handover|retail|instore|ex.?factory|arrival)/i;
const nonEmpty=value=>value!==null&&value!==undefined&&!(typeof value==='string'&&value.trim()==='');
function referenceType(column,rows){
  const field=column.k,label=column.label||field,joined=`${field} ${label}`;
  const values=(Array.isArray(rows)?rows:[]).map(row=>row&&row[field]).filter(nonEmpty);
  if(!values.length)return 'text';
  if(CODE_HINT.test(joined)&&values.some(value=>/^0\d+$/.test(String(value).trim())))return 'code/id';
  const dateHint=DATE_HINT.test(joined);
  const dateEvidence=values.some(value=>{const text=String(value).trim();return /[-\/]/.test(text)||/^\d{8}$/.test(text);});
  if((dateHint&&dateEvidence||dateEvidence&&values.length>1)&&values.every(value=>Boolean(schema.parseDate(value)))){
    return values.some(value=>/T|\s\d{1,2}:\d{2}/.test(String(value)))?'datetime':'date';
  }
  if(dateHint&&dateEvidence)return 'text';
  if(field&&CODE_HINT.test(field)&&values.some(value=>/^[+-]?\d+$/.test(String(value).trim())))return 'code/id';
  let integer=true;
  for(const value of values){
    const number=schema.parseNumber(value);
    if(number===null)return 'text';
    if(!Number.isInteger(number))integer=false;
  }
  return integer?'integer':'decimal';
}
function rng(seed){let s=seed>>>0;return()=>{s=(s+0x6D2B79F5)>>>0;let t=Math.imul(s^(s>>>15),1|s);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};}
// Takma adla (tarih/adet/para) çözülmeyen alan adları: çıkarım yolu çalışır.
const FIELDS=[['Zeta','Zeta'],['Custom','Order Code'],['Custom','Free Text'],['Xq','Model No'],['Wk','Handover Day'],['Vv','Tarih Notu'],['Uu','Season'],['Tt','Açıklama'],['Rr','Ex-Factory Plan'],['Qq','Miktar Notu']];
const POOLS=[
  ()=>['abc','x-1','Tri Kot','',null,undefined,' ','12a'],
  ()=>['12','0','-7','1.234','1,5','3.75','1.234.567','+4',12,3.5,0],
  ()=>['0042','007','12','abc','0','00'],
  ()=>['2026-12-01','2026/1/5','20261201','01.12.2026','1/2/26','2026-12-01T10:30:00','2026-12-01 09:05',20261201,new Date(2026,0,5)],
  ()=>['20261345','2026-13-01','31.02.2026','2026-12-01','99999999'],
  ()=>['',null,undefined,'   ',false,true,0,NaN,Infinity],
  ()=>['12345678','87654321','20260101','123','1-2','a/b','12:30','T','5 10:20'],
];
test('akışlı tür çıkarımı eski değer-dizili algoritmayla aynı türü verir (rastgele girdi)',()=>{
  const random=rng(20261206);let compared=0;
  const kinds=new Set();
  for(let round=0;round<6000;round++){
    const [k,label]=FIELDS[Math.floor(random()*FIELDS.length)],column={k,label};
    // Çıkarım yolunda olmayan (takma ad/üst veri) sütun karşılaştırmaya girmez.
    if(schema.resolveColumnSchema(column,[]).dataType!=='text')continue;
    const mix=1+Math.floor(random()*3),pool=[];
    for(let i=0;i<mix;i++)pool.push(...POOLS[Math.floor(random()*POOLS.length)]());
    const length=Math.floor(random()*9),rows=[];
    for(let i=0;i<length;i++){
      const roll=random();
      if(roll<0.06)rows.push(null);
      else if(roll<0.1)rows.push(undefined);
      else if(roll<0.13)rows.push({});
      else rows.push({[k]:pool[Math.floor(random()*pool.length)]});
    }
    if(random()<0.05)rows.length+=2; // seyrek dizi (pencereli sağlayıcı)
    const expected=referenceType(column,rows),actual=schema.resolveColumnSchema(column,rows).dataType;
    assert.equal(actual,expected,`${k}/${label}: ${JSON.stringify(rows)}`);
    kinds.add(expected);compared++;
  }
  assert.ok(compared>4000,'yeterli karşılaştırma yapılmadı: '+compared);
  for(const kind of ['text','code/id','date','datetime','integer','decimal'])assert.ok(kinds.has(kind),'kapsanmayan tür: '+kind);
});
test('satır olmayan dizi öğeleri ve dizi olmayan kaynak eski yolla aynı yorumlanır',()=>{
  const column={k:'Zeta',label:'Zeta'};
  for(const rows of [null,undefined,'abc',{length:2},[0,''],[0,0],['',''],[false],[{Zeta:'1'},0]]){
    assert.equal(schema.resolveColumnSchema(column,rows).dataType,referenceType(column,rows),JSON.stringify(rows));
  }
});
test('metin sütununda tür kararı tüm satırlar okunmadan verilir; değer dizisi kurulmaz',()=>{
  let reads=0;
  const rows=Array.from({length:30000},(_,i)=>({get Zeta(){reads++;return 'serbest metin '+i;}}));
  assert.equal(schema.resolveColumnSchema({k:'Zeta',label:'Zeta'},rows).dataType,'text');
  // Eski yol 30.000 okuma + iki 30.000'lik dizi kurardı; yeni yol ilk değerlerde karar verir.
  assert.ok(reads<10,'okuma sayısı: '+reads);
  assert.doesNotMatch(source,/function valuesOf\(/);
  assert.doesNotMatch(source,/\.map\(row => row && row\[field\]\)\.filter\(nonEmpty\)/);
});
test('sayı ve tarih sütunları hâlâ tüm değerlere bakar (son satırdaki istisna türü değiştirir)',()=>{
  const numbers=Array.from({length:500},(_,i)=>({Zeta:String(i+1)}));
  assert.equal(schema.resolveColumnSchema({k:'Zeta',label:'Zeta'},numbers).dataType,'integer');
  assert.equal(schema.resolveColumnSchema({k:'Zeta',label:'Zeta'},[...numbers,{Zeta:'1,5'}]).dataType,'decimal');
  assert.equal(schema.resolveColumnSchema({k:'Zeta',label:'Zeta'},[...numbers,{Zeta:'x'}]).dataType,'text');
  const dates=Array.from({length:200},(_,i)=>({Zeta:`2026-01-${String(1+i%28).padStart(2,'0')}`}));
  assert.equal(schema.resolveColumnSchema({k:'Zeta',label:'Zeta'},dates).dataType,'date');
  assert.equal(schema.resolveColumnSchema({k:'Zeta',label:'Zeta'},[...dates,{Zeta:'2026-01-05T08:00:00'}]).dataType,'datetime');
  assert.equal(schema.resolveColumnSchema({k:'Zeta',label:'Zeta'},[...dates,{Zeta:'yok'}]).dataType,'text');
});
