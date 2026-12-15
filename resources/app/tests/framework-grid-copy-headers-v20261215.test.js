'use strict';
// Ortak tablo çatısı (BLTableFramework) rapor tabloları — ör. LFL — kopyalama
// kaydına bağlı değildi: tarayıcının ham kopyası başlıksız ve koyu tema
// renkliydi. Artık hücre/aralık seçimi + Ctrl+C çok hücrede başlıklı, tipli kopya üretir.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const BLTableExport=require('../public/table-export.js');
const Grid=require('../public/grid-clipboard.js');

const APP=fs.readFileSync(path.join(__dirname,'..','public','app-main.js'),'utf8');
const BLOCK=APP.slice(APP.indexOf('const FRAMEWORK_CLIPBOARD_TABLES=new Set();'),APP.indexOf('// ---------- clipboard copy (with headers AND formatting) ----------'));

function setup(){
  const registered=new Map(),cleared=[],copied=[],toasts=[];
  const table={isConnected:true,getClientRects:()=>[1],_blRenderedRows:[{_id:1,_source:{name:'SWEAT',fob:3.2827}},{_id:2,_source:{name:'TAKIM',fob:5.65}}],_blRenderedColumns:[{k:'name',label:'Category'},{k:'fob',label:'W6 FOB\nEylül 2026'}]};
  const context={
    window:{BLGridClipboard:{register:(id,config)=>registered.set(id,config),clear:id=>cleared.push(id),selectionSize:Grid.selectionSize,serialize:Grid.serialize,diagnostics:{record(){}}}},
    document:{getElementById:()=>table},BLTableExport,appLang:'tr',visibleCols:()=>[],
    copyRichToClipboard:async(html,plain)=>{copied.push({html,plain});return true;},
    showToast:message=>toasts.push(message),
  };
  vm.createContext(context);
  vm.runInContext(`${BLOCK};globalThis.register=registerFrameworkGridClipboard;`,context);
  const config={tableId:'lflGroupTable',tableKey:'lflGroup',copyText:(col,row)=>col.k==='fob'?`$ ${row._source.fob}`:row._source.name,copyValue:(col,row)=>col.k==='fob'?{v:row._source.fob,z:BLTableExport.FORMATS.usd}:{v:row._source.name}};
  return {context,registered,cleared,copied,toasts,table,config};
}

test('framework tables register header-aware, typed grid copy',async()=>{
  const env=setup();env.context.register(env.config);
  const entry=env.registered.get('lflGroupTable');
  assert.ok(entry,'table is registered with BLGridClipboard');
  assert.equal(entry.header(env.table._blRenderedColumns[1]),'W6 FOB · Eylül 2026');
  const range={startRow:0,endRow:1,startColumn:0,endColumn:1};
  const matrix=Grid.buildMatrix({rows:env.table._blRenderedRows,columns:env.table._blRenderedColumns,range,header:entry.header,value:entry.value,cellValue:entry.cellValue,exporter:BLTableExport});
  // Ctrl+C sends includeHeaders:false (CP/Orders Excel convention); report tables still copy headers for ranges.
  assert.equal(await entry.copy(matrix,range,{}, {includeHeaders:false}),true);
  assert.match(env.copied[0].plain,/^Category\tW6 FOB · Eylül 2026\r\n/);
  assert.match(env.copied[0].html,/x:num="3\.2827"/);
  assert.match(env.toasts[0],/başlıklarıyla/);
});

test('single cell copy is value only; selecting one report table clears the others',async()=>{
  const env=setup();env.context.register(env.config);env.context.register({...env.config,tableId:'lflManufacturerVolumeTable'});
  const entry=env.registered.get('lflGroupTable');
  const range={startRow:0,endRow:0,startColumn:1,endColumn:1};
  const matrix=Grid.buildMatrix({rows:env.table._blRenderedRows,columns:env.table._blRenderedColumns,range,header:entry.header,value:entry.value,cellValue:entry.cellValue,exporter:BLTableExport});
  await entry.copy(matrix,range,{}, {includeHeaders:false});
  assert.equal(env.copied[0].plain,'$ 3.2827');
  entry.selectionChanged({rows:1,columns:1,cells:1});
  assert.deepEqual(env.cleared,['lflManufacturerVolumeTable']);
});

test('BLTableFramework.render opts in only when the screen supplies copy text',()=>{
  assert.match(APP,/if\(typeof config\.copyText==='function'\)registerFrameworkGridClipboard\(config\);/);
  const LFL=fs.readFileSync(path.join(__dirname,'..','public','lfl.js'),'utf8');
  assert.match(LFL,/copyValue:\(col,row\)=>\{const def=columnByKey\.get\(col\.k\);return def&&def\.key!=='__modelImage'\?columnExcelCell\(def,row\._source\|\|row\):null;\}/);
  assert.match(LFL,/data-lfl-copy/,'LFL tables offer a whole-table Copy action');
});
