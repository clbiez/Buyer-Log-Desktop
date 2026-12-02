'use strict';
// Fiyat Masası matrisi: (1) kaydırınca gövde metni yapışkan başlığın üstüne
// çizilmez; (2) Model / Klasman / Ürün Ana Tanım / Kumaş / MB Ay / Adet ve ek
// Koleksiyon sütunları başlıktaki ▾ ile değer seçerek filtrelenir.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const E=require('../public/pricing-desk-engine'),BR=require('../public/business-rules');
const read=name=>fs.readFileSync(path.join(__dirname,'../public',name),'utf8');
const deskSource=read('pricing-desk.js'),ui=read('ui-components.css');

const ITEM_FIELDS={
  m1:{classification:'Sweat',inStoreMonth:'JULY 27',productMainDefinition:'Sweatshirt',fabric:'Three Thread'},
  m2:{classification:'Tshirt',inStoreMonth:'AUGUST 27',productMainDefinition:'T-Shirt',fabric:'Single Jersey'},
  m3:{classification:'Sweat',inStoreMonth:'AUGUST 27',productMainDefinition:'Sweatshirt',fabric:'Three Thread'},
};
function desk(lang='en'){
  const store=new Map();
  const api={canEdit:()=>true,findRow:()=>null,itemCategory:(req,item)=>ITEM_FIELDS[item.modelKey].classification,itemTarget:()=>'1,50',
    itemFabric:(req,item)=>ITEM_FIELDS[item.modelKey].fabric,ownerLabel:()=>'',imageSrc:()=>'',thumb:()=>'',selectedColumns:()=>['quantity','inStoreMonth','season'],
    columnLabel:key=>({inStoreMonth:'MB Month',quantity:'Quantity',season:'Season'})[key]||key,
    monthCode:value=>({'JULY 27':'202707','AUGUST 27':'202708'})[value]||'',
    fieldValue:(req,item,key)=>key==='season'?'27SS':(ITEM_FIELDS[item.modelKey][key]||'')};
  const window={BLPricingDeskEngine:E,BLBusinessRules:BR,BL_QUOTATIONS:{desk:api}};
  const ctx={window,document:{addEventListener(){},getElementById:()=>null},BLStorage:{getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)},appLang:lang};
  vm.createContext(ctx);vm.runInContext(deskSource,ctx);
  return {api:window.BLPricingDesk._test,store};
}
function request(){
  return {id:'demo',source:'collection',manufacturers:[{name:'Demo Mill A'},{name:'Demo Mill B'}],items:[
    {id:'a1',modelKey:'m1',modelCode:'MODEL-B',manufacturer:'Demo Mill A',price:'1,62',approved:true},
    {id:'b1',modelKey:'m1',modelCode:'MODEL-B',manufacturer:'Demo Mill B',price:'1,40'},
    {id:'a2',modelKey:'m2',modelCode:'MODEL-A',manufacturer:'Demo Mill A',price:'2,10'},
    {id:'a3',modelKey:'m3',modelCode:'MODEL-C',manufacturer:'Demo Mill A',price:''},
  ]};
}
const keys=list=>Array.from(list,m=>m.modelKey).join(',');

test('sticky matrix header paints above scrolled body cells',()=>{
  const rule=selector=>{const at=ui.indexOf(`html[data-ui-system="manifest"] ${selector} {`);assert.ok(at>=0,`missing rule ${selector}`);return ui.slice(at,ui.indexOf('}',at));};
  assert.match(rule('.pdMatrix thead th'),/z-index:var\(--ui-z-sticky\)/,'header cells sit on the sticky layer');
  assert.match(rule('.pdMatrix thead .pdModelHead'),/z-index:var\(--ui-z-sticky-column\)/,'frozen corner stays above both axes');
  assert.match(rule('.pdMatrix .pdModelHead,html[data-ui-system="manifest"] .pdMatrix .pdModelCell'),/z-index:var\(--ui-z-sticky\)/,'frozen Model column stays above scrolled data cells; only the corner overlaps it');
  assert.match(rule('.pdMatrix thead .pdTarget,html[data-ui-system="manifest"] .pdMatrix thead .pdQuotesCol,html[data-ui-system="manifest"] .pdMatrix thead .pdRefsCol,html[data-ui-system="manifest"] .pdMatrix thead .pdSummary'),/z-index:var\(--ui-z-sticky\)/,'price column headers do not drop back to the data layer');
  assert.doesNotMatch(ui,/\.pdMatrix thead[^{]*\{z-index:var\(--ui-z-data\)/,'no header cell may share the body data layer');
});

test('model-level filters narrow the matrix, cascade value lists and keep the shown set',()=>{
  const {api,store}=desk(),req=request(),models=E.requestMatrix(req).models;
  const dims=api.matrixFilterDims({summary:['quantity','inStoreMonth'],extra:['season']});
  assert.deepEqual(Array.from(dims),['model','classification','productMainDefinition','fabric','field:quantity','field:inStoreMonth','field:season']);
  const valid=new Set(dims);
  assert.equal(keys(api.filterMatrixModels(req,models,valid)),'m1,m2,m3','no filter shows every model');
  assert.deepEqual(Array.from(api.matrixFilterValues(req,models,'classification',valid)),['Sweat','Tshirt']);
  api.setMatrixFilter(req,'classification',['Sweat']);
  assert.equal(keys(api.filterMatrixModels(req,models,valid)),'m1,m3');
  assert.deepEqual(Array.from(api.matrixFilterValues(req,models,'field:inStoreMonth',valid)),['JULY 27','AUGUST 27'],'values cascade from other filters, chronological order');
  api.setMatrixFilter(req,'field:inStoreMonth',['AUGUST 27']);
  assert.equal(keys(api.filterMatrixModels(req,models,valid)),'m3');
  assert.equal(api.matrixFilterCount(req,valid),2);
  assert.deepEqual(Array.from(api.matrixFilterValues(req,models,'classification',valid)),['Sweat','Tshirt'],'own filter is excluded from its value list');
  assert.equal(api.matrixFilterCount(req,new Set(['model'])),0,'filters on hidden columns are not applied');
  assert.equal(keys(api.filterMatrixModels(req,models,new Set(['model']))),'m1,m2,m3');
  const view={req,items:req.items,matrix:{...E.requestMatrix(req),models:api.filterMatrixModels(req,models,valid),manufacturers:['Demo Mill A']}};
  req.items=req.items.map(line=>({...line}));
  assert.equal(keys(api.matrixCurrent(view).models),'m3','an acknowledged save does not bring filtered-out models back');
  api.setMatrixFilter(req,'field:inStoreMonth',null);api.clearMatrixFilters(req);
  assert.equal(api.matrixFilterCount(req,valid),0);
  assert.equal(store.has('lcw.pricingDesk.matrixFilters'),false,'value filters stay in the session, never in user storage');
});

test('filter UI uses the shared column filter panel, header button and TR/EN text',()=>{
  assert.match(deskSource,/class="thFilterBtn pdFilterBtn/,'header uses the shared ▾ filter button');
  // v2026-12-02: panel ortak yardımcıdan (openValueFilter) kurulur; matris sınıfı extraClass ile eklenir.
  assert.match(deskSource,/panel\.className=`colFilterPanel quotationColFilterPanel\$\{extraClass\?' '\+extraClass:''\}`/,'panel reuses the shared filter panel styles');
  assert.match(deskSource,/extraClass:'pdMatrixFilterPanel'/);
  assert.match(deskSource,/data-pd-clear-filters/);
  assert.match(deskSource,/L\('Klasman','Classification'\)/);assert.match(deskSource,/L\('Kumaş','Fabric'\)/);
  assert.match(deskSource,/L\('Filtreyle eşleşen model yok\./);
});
