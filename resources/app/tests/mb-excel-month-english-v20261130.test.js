'use strict';
// MB Listesi Excel'inde MB MONTH (Model Budget Month) sütunu, hücreye hangi
// biçimde girilmiş olursa olsun (202703 · 2027-06 · HAZİRAN 2027 · May 2027)
// tek kanonik İngilizce biçimde yazılır: "JUNE 2027". Uygulama dili TR olsa da
// MB dosyası İngilizce kalır.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const APP=fs.readFileSync(path.join(__dirname,'..','public','app-main.js'),'utf8');
function between(source,start,end){const a=source.indexOf(start),b=source.indexOf(end,a+start.length);assert.ok(a>=0,start+' missing');assert.ok(b>a,end+' missing');return source.slice(a,b);}

function loadMonthApi(appLang){
  const helpers=between(APP,'function norm(s)','\n')+'\n'+between(APP,'function turknorm(s){','\n}\n')+'\n}\n';
  const block=between(APP,'const KOL_MONTHS_TR=','// ===================== Collection In-Store period picker');
  const ctx={appLang};
  vm.runInNewContext(`${helpers}\n${block}\nthis.kolMonthDisplay=kolMonthDisplay;this.kolMbMonthExport=kolMbMonthExport;`,ctx);
  return ctx;
}

test('MB MONTH export is always canonical English "MONTH YYYY" regardless of input format or UI language',()=>{
  for(const lang of ['tr','en']){
    const api=loadMonthApi(lang);
    const cases=[['202703','MARCH 2027'],['202702','FEBRUARY 2027'],['HAZİRAN 2027','JUNE 2027'],['MAYIS 2027','MAY 2027'],
      ['MAY 2027','MAY 2027'],['June 2027','JUNE 2027'],['2027-06','JUNE 2027'],['06/2027','JUNE 2027'],['şubat 2027','FEBRUARY 2027'],[' 202605 ','MAY 2026']];
    for(const [input,expected] of cases)assert.equal(api.kolMbMonthExport(input),expected,`${lang}: ${input}`);
    assert.equal(api.kolMbMonthExport(''),'');
    assert.equal(api.kolMbMonthExport(null),'');
    // v5.28 kuralı korunur: tam tarih/geçersiz değer ay bilgisi değildir.
    assert.equal(api.kolMbMonthExport('Fri Apr 03 2026 00:00:00 GMT+0300'),'');
  }
  // Ekrandaki gösterim dile göre kalır.
  assert.equal(loadMonthApi('tr').kolMonthDisplay('202706'),'HAZİRAN 2027');
  assert.equal(loadMonthApi('en').kolMonthDisplay('202706'),'JUNE 2027');
});

test('MB Excel column 15 (MB MONTH) uses the English export formatter, not the raw cell value',()=>{
  const block=between(APP,'function mbValue(row,index,forExcel=false)','function mbHeaderFill');
  assert.match(block,/case 15:return kolMbMonthExport\(row\.inStoreMonth\);/);
  assert.doesNotMatch(block,/case 15:return row\.inStoreMonth/);
});
