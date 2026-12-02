'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,'../public',name),'utf8');
function button(dataset){return {dataset,addEventListener(type,fn){assert.equal(type,'click');this.click=()=>fn({stopPropagation(){}});}};}
function handlerBlock(source,start,end){const from=source.indexOf(start),to=source.indexOf(end,from);assert.ok(from>=0&&to>from);return source.slice(from,to);}

test('LFL bulk actions select visible values, preserve hidden selections and other dimensions',()=>{
  const selected=new Set(['Hidden']),state={filters:{manufacturer:selected,country:new Set(['TR'])}};
  const rows=Array.from({length:20},(_,i)=>({hidden:i>=17,querySelector:()=>({value:`Demo ${i}`})}));
  const all=button({lflBulk:'all'}),clear=button({lflBulk:'clear'});let renders=0;
  const panel={querySelectorAll(selector){if(selector==='[data-lfl-bulk]')return [all,clear];assert.equal(selector,'.lflDimOption[data-search]');return rows;}};
  const code=handlerBlock(read('lfl.js'),"    panel.querySelectorAll('[data-lfl-bulk]')","    panel.querySelectorAll('.lflDimCheck')");
  vm.runInNewContext(code,{panel,state,dim:'manufacturer',rerender(){renders++;}});
  all.click();assert.equal(selected.size,18);assert.ok(selected.has('Demo 16'));assert.ok(!selected.has('Demo 17'));
  all.click();assert.equal(selected.size,18,'idempotent');
  clear.click();assert.deepEqual([...selected],['Hidden']);assert.deepEqual([...state.filters.country],['TR']);
  rows.forEach(row=>row.hidden=false);all.click();assert.equal(selected.size,21);
  clear.click();assert.deepEqual([...selected],['Hidden']);assert.equal(renders,5);
});

test('Pricing Desk filters use the shared BL filter panel: Select all keeps all 20 options, apply persists, other dimensions are preserved',()=>{
  // v2026-12-02: <details> listeleri yerine ortak colFilterPanel (tek açık panel, dışarı tıklayınca kapanır).
  // Toplu seçim panelde görünen kutuları işaretler; Uygula sonucu nextValueFilter belirler.
  const source=read('pricing-desk.js');
  const fn=handlerBlock(source,'  function nextValueFilter(','  function openValueFilter(');
  const run=vm.runInNewContext(`${fn};({nextValueFilter})`,{}).nextValueFilter,nextValueFilter=(...args)=>{const out=run(...args);return out==null?out:[...out];};
  const values=Array.from({length:20},(_,i)=>`Demo ${i}`);
  assert.equal(nextValueFilter(values,null,values,false),null,'tümü seçili = filtre yok');
  assert.deepEqual(nextValueFilter(values,null,values.slice(0,17),false),values.slice(0,17));
  assert.deepEqual(nextValueFilter(values,new Set(['Demo 0']),['Demo 5'],true),['Demo 0','Demo 5'],'Geçerli Seçime Ekle birleştirir');
  assert.equal(nextValueFilter(values,new Set(values.slice(0,10)),values.slice(10),true),null);
  const opener=handlerBlock(source,"    body.querySelectorAll('[data-pd-afilter-open]')","    body.querySelectorAll('[data-pd-acell]')");
  assert.match(opener,/const next=\{\.\.\.\(a\.filters\|\|\{\}\)\};if\(list&&list\.length\)next\[dim\]=list;else delete next\[dim\];/,'diğer boyutlar korunur');
  assert.match(opener,/store\.set\(ANALYSIS_KEY,analysisPrefs\(\)\);renderAnalysis\(body\);/,'kalıcı');
  assert.match(source,/panel\.querySelectorAll\('\.cfpAll'\)\.forEach\(btn=>btn\.addEventListener\('click',\(\)=>\{visibleBoxes\(\)\.forEach\(box=>\{box\.checked=btn\.dataset\.v==='all';\}\)/,'Tümü/Temizle görünen değerleri işaretler');
});
