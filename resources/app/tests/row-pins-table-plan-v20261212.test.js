'use strict';
/* Satır sabitleme — app-main tablo planı DAVRANIŞ testi.
   Üretimdeki fonksiyonlar (rowPinTablePlan, rowPinKolPlan, rowPinDerivedPlace, rowPinLiveSource,
   bindTableSearchRender) kaynaktan çıkarılıp gerçek BLRowPins deposuyla çalıştırılır.
   Korunan davranışlar: filtreye uyan sabitlenenler ayrı blok olur ve sayfalanan kalandan çıkar;
   filtre dışındakiler yalnız "Göster" ile gelir; "Yalnız sabitlenenler" kalanı boşaltır; sunucu
   penceresi türetilmiş satır dizisine doğru konuma yazılır; Koleksiyon'da birim modeldir. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const pins=require('../public/row-pins');
const {loadAppMainFunctions}=require('./helpers/app-main-functions');

const APP=fs.readFileSync(path.join(__dirname,'..','public','app-main.js'),'utf8');
const PLAN_FNS=['rowPinStore','rowPinScope','rowPinKolParent','rowPinKolKey','rowPinKeyOf','rowPinDateText','rowPinSnap','rowPinComplete',
  'rowPinMembers','rowPinEntryState','rowPinViewState','rowPinFinishPlan','rowPinKolLegacyIds','rowPinKolMatch','rowPinKolPlan','rowPinTablePlan','rowPinLiveSource','rowPinDerivedPlace'];

function memoryStore(){
  const values=new Map();
  return {getItem:key=>values.has(key)?values.get(key):null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)};
}
// vm bağlamındaki diziler ayrı realm'dedir: karşılaştırmadan önce bu realm'e kopyala.
const ids=(list,field='_id')=>Array.from(list,row=>row[field]);
const orderRow=(id,key,extra={})=>({_id:id,key,'Ex-factory':'2027-01-10',STATUS:'Üretimde','Order Quantity':'100',...extra}); // i18n-ignore

function load(extra={},more=[]){
  const elements=new Map();
  const window={BLRowPins:pins,BLStorage:memoryStore(),BLBusinessRules:{operationalStageOf:status=>status==='Yolda'?'IN_TRANSIT':'PRODUCTION'}}; // i18n-ignore
  const fns=loadAppMainFunctions([...PLAN_FNS,...more],{
    window,navigator:{platform:'Linux'},rowPinView:{only:{},reveal:{}},_rowPinMembers:new Map(),_rowPinStore:null,
    rowPinsChanged(){},
    lineKeyOfRow:row=>row.key,lineCodeOfRow:row=>String(row.key||'').split('|')[0],
    partialViewEnabled:()=>false,state:{cp:{rows:[]},orders:{rows:[]},cpSort:{key:'',dir:1},ordersSort:{key:'',dir:1}},
    sortRows:rows=>rows,fmtDate:value=>String(value),toNum:value=>(value==null||value===''?null:Number(value)),
    norm:value=>String(value??'').trim(),kolRecordOf:row=>row.recordId||'',kolRows:[],kolSort:{key:''},kolWorkspaceMode:'single',kolWorkspaceOwnerId:'u0',kolBaseline:null,
    kolGroupMembersIndex:()=>new Map(),kolCompareRowsForActiveSort:()=>0,
    document:{getElementById:id=>elements.get(id)||null},
    ...extra,
  });
  return {fns,ctx:fns.context,window,elements};
}

test('legacy path: pinned rows leave the paged rest; outside-filter pins appear only on reveal',()=>{
  const {fns,ctx}=load();
  const rows=[1,2,3,4,5,6].map(i=>orderRow(i,`L${i}|M${i}|C`));
  ctx.state.cp.rows=rows;ctx.state.orders.rows=rows;
  const view=[rows[0],rows[1],rows[2],rows[3]];
  const store=fns.rowPinStore();
  store.pin('orders',[{key:'L3|M3|C'},{key:'L6|M6|C'}]);
  const plan=fns.rowPinTablePlan('cp',view,{});
  assert.deepEqual(ids(plan.matched),[3]);
  assert.deepEqual(ids(plan.outside),[6]);
  assert.deepEqual(ids(plan.shown),[3]);
  assert.deepEqual(ids(plan.rest),[1,2,4],'pinned row is not counted again in pagination');
  assert.deepEqual(Array.from(plan.pinnedIds).sort(),['3','6']);
  ctx.rowPinView.reveal.cp=true;
  assert.deepEqual(ids(fns.rowPinTablePlan('cp',view,{}).shown),[3,6]);
  ctx.rowPinView.only.cp=true;
  const only=fns.rowPinTablePlan('cp',view,{});
  assert.equal(only.rest.length,0,'"Pinned only" empties the rest');
  assert.equal(only.collapsed,false,'collapse never applies in pinned-only view');
  ctx.rowPinView.only.cp=false;ctx.rowPinView.reveal.cp=false;
  store.setCollapsed('cp',true);
  const collapsed=fns.rowPinTablePlan('cp',view,{});
  assert.equal(collapsed.shown.length,0);
  assert.deepEqual(ids(collapsed.rest),[1,2,4],'collapsed pins stay out of the rest (band shows the count)');
  assert.equal(fns.rowPinTablePlan('orders',view,{}).collapsed,false,'collapse is per screen');
});

test('Road uses the final pinned page and counts only displayed pins in CP and Orders',()=>{
  const {fns,ctx,elements}=load({
    TABLE_REPORT_TABLE_IDS:{cp:'cpTable',orders:'ordersTable'},_tableRangeViews:new Map(),_rowPinLastPlan:new Map(),
  },['tableRangeVisibleRows','tableRangeTotalRows','roadTableSource']);
  const rows=[1,2,3,4].map(i=>orderRow(i,`L${i}|M${i}|C`));
  ctx.state.cp.rows=ctx.state.orders.rows=rows;
  const store=fns.rowPinStore();
  store.pin('orders',[{key:rows[1].key},{key:rows[3].key}]);
  for(const key of ['cp','orders']){
    const table={};
    elements.set(key+'Table',table);
    const road=fns.roadTableSource(key);
    const draw=(filtered,expected,total)=>{
      const plan=fns.rowPinTablePlan(key,filtered,{});
      ctx._rowPinLastPlan.set(key,plan);
      const rest=plan?plan.rest:filtered,visibleRows=rest.slice(0,1);
      ctx._tableRangeViews.set(table,{rows:rest,visibleRows});
      table._blRenderedRows=plan?[...plan.shown,...visibleRows]:visibleRows;
      assert.equal(road.rows(),table._blRenderedRows,'reuse the table page, including live window replacements');
      assert.deepEqual(ids(road.rows()),expected);
      assert.equal(road.total(),total);
      assert.equal(fns.tableRangeVisibleRows(key),visibleRows,'report pagination stays independent');
    };
    draw([rows[1]],[2],1);
    draw(rows.slice(0,3),[2,1],3);
    ctx.rowPinView.reveal[key]=true;
    draw(rows.slice(0,3),[2,4,1],4);
    store.setCollapsed(key,true);
    draw(rows.slice(0,3),[1],2);
    ctx.rowPinView.only[key]=true;
    draw(rows.slice(0,3),[2,4],2);
  }
});

test('change marker and completion suggestion come from tracked fields, never silently unpin',()=>{
  const {fns,ctx}=load();
  const row=orderRow(1,'L1|M1|C',{'Ex-factory':'2027-02-01',STATUS:'Yolda'}); // i18n-ignore
  ctx.state.cp.rows=[row];
  const store=fns.rowPinStore();
  store.pin('orders',[{key:'L1|M1|C',snap:{exf:'2027-01-10',status:'Yolda',qty:'100'}}]); // i18n-ignore
  const plan=fns.rowPinTablePlan('cp',[row],{});
  assert.deepEqual(Array.from(plan.changes.get(row),change=>change.field),['exf']);
  assert.deepEqual(Array.from(plan.completedKeys),['L1|M1|C']);
  assert.ok(store.has('orders','L1|M1|C'),'completion only suggests; the pin stays');
  store.acknowledge('orders',plan.ack);
  assert.equal(fns.rowPinTablePlan('cp',[row],{}).changes.size,0);
});

test('no pins: plan is null and stale view flags reset',()=>{
  const {fns,ctx}=load();
  ctx.rowPinView.only.cp=true;
  assert.equal(fns.rowPinTablePlan('cp',[orderRow(1,'L1|M1|C')],{}),null);
  assert.equal(ctx.rowPinView.only.cp,false);
  assert.equal(fns.rowPinTablePlan('ship',[],{}),null,'unsupported tables never get a plan');
});

test('read model: server pin positions split the windowed store and live source drops unpinned rows',()=>{
  const {fns}=load();
  const store=fns.rowPinStore();
  store.pin('orders',[{key:'A|1|C'},{key:'B|2|C'},{key:'C|3|C'}]);
  const full=[0,1,2,3,4,5].map(i=>i===2?{_rmPending:true}:orderRow(i,`X${i}|0|C`));
  const pinA=orderRow(41,'A|1|C'),pinB=orderRow(42,'B|2|C'),pinC=orderRow(43,'C|3|C');
  const source={rows:[pinA,pinB,pinC],index:[4,-1,1]};
  const plan=fns.rowPinTablePlan('cp',full,{pinSource:source});
  assert.deepEqual(ids(plan.matched),[41,43],'server order is kept inside the block');
  assert.deepEqual(ids(plan.outside),[42]);
  assert.deepEqual(Array.from(plan.skipped),[1,4]);
  assert.equal(plan.rest.length,4);
  assert.ok(!plan.rest.includes(full[1])&&!plan.rest.includes(full[4]));
  const text=store.keys('orders').join('\u0001');
  assert.equal(fns.rowPinLiveSource(source,text),source,'unchanged pin list reuses the server answer');
  store.unpin('orders',['B|2|C']);
  const live=fns.rowPinLiveSource(source,text);
  assert.deepEqual(ids(live.rows),[41,43]);
  assert.deepEqual(Array.from(live.index),[4,1]);
});

test('read model: arriving windows are written into the derived [pinned…, rest…] rows',()=>{
  const {fns,elements}=load();
  const base=new Array(6).fill(null);
  const derivedRows=['pA','pC','r0','r2','r3','r5'];
  elements.set('cpTable',{_blRowPinDerived:{rows:derivedRows,base,skip:[1,4],prefix:2}});
  fns.rowPinDerivedPlace('cpTable',base,0,['w0','w1','w2','w3','w4','w5']);
  assert.deepEqual(derivedRows,['pA','pC','w0','w2','w3','w5'],'pinned positions are skipped, rest keeps its order');
  fns.rowPinDerivedPlace('cpTable',[],0,['x']);
  assert.equal(derivedRows[2],'w0','a different store never writes into the derived rows');
});

test('collection: unit is the model; colour options travel with the pinned parent',()=>{
  const parent={id:1,recordId:'R1',modelGroupId:'g1',modelGroupRole:'parent'};
  const variantA={id:2,recordId:'R1a',modelGroupId:'g1',modelGroupRole:'variant'};
  const variantB={id:3,recordId:'R1b',modelGroupId:'g1',modelGroupRole:'variant'};
  const single2={id:4,recordId:'R2'},single3={id:5,recordId:'R3'};
  const index=new Map([['g1',[parent,variantA,variantB]]]);
  const {fns}=load({kolRows:[parent,variantA,variantB,single2,single3]});
  fns.rowPinStore().pin('collection',[{key:'R1'},{key:'R3'}]);
  const plan=fns.rowPinKolPlan([single2,parent,variantA,variantB],index);
  assert.equal(plan.unit,'model');
  assert.deepEqual(ids(plan.matched,'id'),[1]);
  assert.deepEqual(ids(plan.shown,'id'),[1,2,3],'all visible colour options stay in the block');
  assert.deepEqual(ids(plan.outside,'id'),[5]);
  assert.deepEqual(ids(plan.rest,'id'),[4]);
  assert.deepEqual(Array.from(plan.pinnedIds).sort(),['1','2','3','5']);
  assert.equal(fns.rowPinKeyOf('koleksiyon',variantB,index),'R1','a colour option resolves to its model key');
});

/* 2026-12-15 saha: 8.0.39 öncesi kaydedilmiş modellerde recordId yoktur (yalnız yeni satır alır).
   Sabitleme bunları "kaydedilmemiş" sayıp "Satırı sabitlemeden önce kaydedin" diyordu; kayıtlı
   modelin sahip sayfasındaki kimliği kalıcıdır ve anahtar olur. Gerçekten kaydedilmemiş satır yine anahtarsızdır. */
const KOL_IDENTITY_FNS=['kolRecordOf','kolRowKey','kolMultiOwnerOf','kolMultiSourceKey'];
test('collection: saved models without recordId are pinnable by owner + server id; unsaved rows are not',()=>{
  const legacy={id:7,plmId:'2113512'},fresh={id:9,plmId:''},modern={id:8,recordId:'R8'};
  const parent={id:10,modelGroupId:'g10',modelGroupRole:'parent'},variant={id:11,modelGroupId:'g10',modelGroupRole:'variant'};
  const index=new Map([['g10',[parent,variant]]]);
  const baseline={ownerId:'u1',rows:new Map([['7',{}],['8',{}],['10',{}],['11',{}]]),expectedNewIds:new Set()};
  const {fns,ctx}=load({kolWorkspaceMode:'single',kolWorkspaceOwnerId:'u1',kolBaseline:baseline,kolRows:[legacy,fresh,modern,parent,variant]},KOL_IDENTITY_FNS);
  assert.equal(fns.rowPinKeyOf('koleksiyon',legacy,index),'row:u1:7','a saved model without recordId gets a stable owner + id key');
  assert.equal(fns.rowPinKeyOf('koleksiyon',modern,index),'R8','recordId stays the key when present');
  assert.equal(fns.rowPinKeyOf('koleksiyon',variant,index),'row:u1:10','a colour option still resolves to its parent model');
  assert.equal(fns.rowPinKeyOf('koleksiyon',fresh,index),'','an unsaved new row has a provisional id: no key');
  baseline.rows.set('9',{});baseline.expectedNewIds.add('9');
  assert.equal(fns.rowPinKeyOf('koleksiyon',fresh,index),'','a restored pending new row is still unsaved');
  fns.rowPinStore().pin('collection',[{key:'row:u1:7'}]);
  const plan=fns.rowPinKolPlan([modern,fresh],index);
  assert.deepEqual(ids(plan.outside,'id'),[7],'a pinned legacy model outside the filter is found by the same key');
  const multi={id:-3,_collectionSourceId:7,_collectionOwnerId:'u1'};
  ctx.kolWorkspaceMode='multi';ctx.kolWorkspaceOwnerId='__multi__';ctx.kolBaseline=null;
  assert.equal(fns.rowPinKeyOf('koleksiyon',multi,new Map()),'row:u1:7','combined view keys the same model identically');
});

test('collection: pinning a saved legacy model pins it instead of asking to save',()=>{
  const legacy={id:7,plmId:'2113512'},fresh={id:9};
  const toasts=[];
  const {fns}=load({kolWorkspaceMode:'single',kolWorkspaceOwnerId:'u1',kolBaseline:{ownerId:'u1',rows:new Map([['7',{}]]),expectedNewIds:new Set()},
    kolRows:[legacy,fresh],appLang:'en',showToast:message=>toasts.push(message),rowPinUnpinWithUndo:()=>0},[...KOL_IDENTITY_FNS,'rowPinToggleRows']);
  fns.rowPinToggleRows('koleksiyon',[legacy]);
  assert.deepEqual(toasts,[],'no "save the row" toast for a saved model');
  assert.ok(fns.rowPinStore().has('collection','row:u1:7'));
  fns.rowPinToggleRows('koleksiyon',[fresh]);
  assert.deepEqual(toasts,['Save the row before pinning it.'],'a truly unsaved row still asks to be saved');
});

test('search box renders once per value; change after input does not rebuild the table',()=>{
  const {bindTableSearchRender}=loadAppMainFunctions(['bindTableSearchRender']);
  const listeners={},el={value:'',addEventListener:(type,fn)=>{listeners[type]=fn;}};
  let now=0,later=0;
  bindTableSearchRender(el,()=>now++,()=>later++);
  el.value='GLITTER';listeners.input();listeners.change();
  assert.equal(later,1);
  assert.equal(now,0,'blur/Enter after typing must not re-render (it swallowed the first click)');
  el.value='LCW';listeners.change();
  assert.equal(now,1,'a value set by code still renders on change');
});

test('wiring: CP, Orders and Collection render pins through the shared plan and keep exports pin-free',()=>{
  assert.match(APP,/const pinPlan=pinUi\?rowPinTablePlan\(tableKey,/);
  assert.match(APP,/pinSource:rowPinLiveSource\(cpRM\.pinned,cpRM\.pinText\)/);
  assert.match(APP,/pinSource:rowPinLiveSource\(ordersRM\.pinned,ordersRM\.pinText\)/);
  assert.match(APP,/rowPinDerivedPlace\('cpTable',/);
  assert.match(APP,/rowPinDerivedPlace\('ordersTable',/);
  assert.match(APP,/pinPlan=pinUi\?rowPinKolPlan\(rows,groupMembersById\):null/);
  assert.match(APP,/renderTableRangeControls\(table,'koleksiyon',pinPlan\?pinPlan\.rest:rows,renderKol,\{pinned:pinPlan\?pinPlan\.shown\.length:0\}\)/);
  assert.match(APP,/window\.BLRowPinActions=\{/);
  assert.match(APP,/bindTableSearchRender\(el,renderCP,renderCPDebounced\)/);
  assert.match(APP,/bindTableSearchRender\(el,renderOrders,renderOrdersDebounced\)/);
  // Görsel kopya / Excel satır kurucusu pin göstermez.
  assert.ok((APP.match(/pinDisplay=false/g)||[]).length>=2,'row builders for copy/export run without pin markup');
});

test('wiring: right-click, selection bar and spreadsheet grid share BLRowPinActions; band row is not a grid row',()=>{
  const read=name=>fs.readFileSync(path.join(__dirname,'..','public',name),'utf8');
  const bar=read('selection-action-bar.js'),menu=read('row-context-menu.js'),sheet=read('collection-spreadsheet.js'),html=read('index.html');
  for(const key of ['cp','orders','koleksiyon'])assert.match(bar,new RegExp(`${key}:\\{unit:[^\\n]*actions:\\[\\['pin',''\\]`));
  assert.match(bar,/dataset\.selectionRun==='pin'\)\{root\.BLRowPinActions\?\.toggleSelection\?\.\(lastKey\)/);
  assert.match(bar,/signature\?\.\(key\)\?\?''\)\+'\|'\+pinState\(key\)/,'pin state change re-renders the bar label');
  assert.match(menu,/BLRowPinActions/);
  assert.match(sheet,/BLRowPinActions\.menuEntries\('collection',contextRow\.id\)/);
  assert.equal((sheet.match(/#kolTable tbody tr'/g)||[]).length,0,'every grid row query skips the pinned band row');
  assert.match(html,/<symbol id="i-pin"/);
  assert.ok(html.indexOf('row-pins.js?v=')>0&&html.indexOf('row-pins.js?v=')<html.indexOf('app-main.js?v='),'row-pins loads before app-main');
});

test('perf: tab return keeps the painted body with a pinned band; band follows scroll via CSS, no layout reads per render',()=>{
  const {paintPlanDomIntact}=loadAppMainFunctions(['paintPlanDomIntact']);
  const thead={querySelector:()=>({cells:{length:3}})};
  const tr=(cls='')=>({cells:[{classList:{contains:()=>false}}],classList:{contains:name=>name===cls}});
  const plans=[{},{}];
  assert.equal(paintPlanDomIntact(thead,{rows:[tr('blPinBand'),tr(),tr()]},plans,3,1),true,'band row is counted as the lead');
  assert.equal(paintPlanDomIntact(thead,{rows:[tr(),tr(),tr()]},plans,3,1),false,'a missing band never reuses the body');
  assert.equal(paintPlanDomIntact(thead,{rows:[tr(),tr()]},plans,3),true,'unpinned tables keep the old contract');
  assert.match(APP,/paintPlanDomIntact\(thead,tbody,prePlans,cols\.length\+\(withChk\?1:0\),pinPlan\?1:0\)/);
  assert.match(APP,/const planHeadHtml=planEligible&&pinPlan\?theadHtml\+'\\u0002'\+rowPinBandHtml\(pinPlan,/);
  const follow=APP.slice(APP.indexOf('function rowPinFollowBand('),APP.indexOf('/* Sağ tık ve seçim çubuğu'));
  assert.doesNotMatch(follow,/scrollLeft|clientWidth|getBoundingClientRect/,'reading layout here forced a ~180 ms synchronous layout on 30k rows');
  assert.match(follow,/new ResizeObserver/);
  const css=fs.readFileSync(path.join(__dirname,'..','public','ui-components.css'),'utf8');
  assert.match(css,/\.blPinBandInner\{position:sticky;/);
  assert.match(css,/tr\.blPinBand>td\.blPinBandCell\{[^}]*overflow:clip;/,'overflow:hidden would trap the sticky band inside the cell');
  assert.doesNotMatch(css,/\.blPinBtn[^{]*\{[^}]*(?:opacity:0|display:none)/,'row buttons exist only on pinned rows; no hidden per-row boxes');
  const tokens=fs.readFileSync(path.join(__dirname,'..','public','ui-tokens.css'),'utf8');
  assert.match(tokens,/--ui-pin-mask:url\("data:image\/svg\+xml,/);
  // Alt öğe :is() listesi sınıf kovasına düşmez; ray genişliği her td/th'de denenmesin diye ayrı seçicilerdir.
  assert.doesNotMatch(css,/blPinRails>:is\(thead,tbody\)>tr>:is\(/);
  assert.match(css,/#cpTable\.blPinRails>tbody>tr>td\.chkCell,/);
});

test('perf: unpinned rows carry no pin markup and no hover script; the rail pin is a CSS :hover pseudo-element',()=>{
  const toggled=[];
  const {rowPinRailClick,rowPinButtonHtml}=loadAppMainFunctions(['rowPinRailClick','rowPinButtonHtml'],{
    window:{BLRowPins:pins},appLang:'tr',rowPinKeyOf:()=>'',rowPinPersonalNote:()=>'',ROW_PIN_RAIL_HIT:20,
    rowPinToggleIds:(key,list)=>toggled.push([key,...list]),
  });
  assert.equal(rowPinButtonHtml('cp',{_id:1},null),'','no per-row button for unpinned rows (measured ~2-3 ms per 50-row virtual paint)');
  assert.match(rowPinButtonHtml('cp',{_id:1},null,true),/class="blPinBtn isPinned"/);
  assert.equal(rowPinButtonHtml('cp',{_id:1,_rmPending:true},null,true),'');
  // İğne bölgesi seçim hücresinin sağ 20 pikselidir (CP/Siparişler: 8px şerit + 20px; Koleksiyon: gutter'ın sağ kenarı).
  const tbody={},table={tBodies:[tbody]};
  const cellOf=(opts={})=>{
    const tr={parentElement:opts.parent||tbody,dataset:{id:opts.id===undefined?'7':opts.id},classList:{contains:name=>name==='blPinnedRow'&&opts.pinnedRow===true}};
    return {tagName:opts.tag||'TD',parentElement:tr,classList:{contains:name=>name==='chkCell'&&opts.chk!==false},dataset:{kolRail:opts.rail},
      querySelector:()=>opts.pinned?{}:null,getBoundingClientRect:()=>({left:100,right:128})};
  };
  const click=(target,x)=>({target,clientX:x,prevented:false,preventDefault(){this.prevented=true;},stopPropagation(){}});
  const hit=click(cellOf(),120);
  assert.equal(rowPinRailClick(table,'cp',hit),true);
  assert.equal(hit.prevented,true);
  assert.deepEqual(toggled.map(x=>Array.from(x)),[['cp','7']]);
  assert.equal(rowPinRailClick(table,'cp',click(cellOf(),104)),false,'the selection strip keeps its own click');
  for(const [opts,why] of [[{rail:'variant'},'colour options pin with their model'],[{pinned:true},'pinned rows keep their own button'],
    [{pinnedRow:true},'pinned block rows'],[{id:''},'pending/spacer rows have no id'],[{parent:{}},'header rows are not body rows'],
    [{chk:false},'only the selection cell'],[{tag:'INPUT'},'the checkbox keeps its click']])assert.equal(rowPinRailClick(table,'cp',click(cellOf(opts),120)),false,why);
  assert.equal(toggled.length,1);
  // Hover yolunda betik yoktur: imleç tablodayken kaydırma ve imlecin altındaki yeniden çizim ek iş yapmaz.
  const bind=APP.slice(APP.indexOf('function rowPinBindTable('),APP.indexOf('function rowPinFollowBand('));
  assert.doesNotMatch(bind,/'(?:mouseover|mouseout|mouseenter|mouseleave|mousemove|pointerover|pointermove|focusin|focusout)'/);
  assert.match(bind,/if\(rowPinRailClick\(table,tableKey,event\)\)return;/);
  assert.doesNotMatch(APP,/blPinGhost|rowPinGhost|blPinHoverRow/);
  const css=fs.readFileSync(path.join(__dirname,'..','public','ui-components.css'),'utf8');
  assert.doesNotMatch(css,/blPinGhost|blPinHoverRow/);
  // Kutu her uygun satırda gizli durur; hover/odak yalnız visibility değiştirir. Hover'da kutu oluşturmak tablo
  // yerleşimini kirletip imleç tablodayken kaydırmayı ~5 ms yavaşlatıyordu (ölçüm 2026-12-13).
  for(const id of ['cpTable','ordersTable']){
    assert.ok(css.includes(`#${id}.blPinRails>tbody>tr[data-id]:not(.blPinnedRow)>td.chkCell::after,`),`${id} base`);
    for(const state of ['hover','focus-within'])assert.ok(css.includes(`#${id}.blPinRails>tbody>tr[data-id]:not(.blPinnedRow):${state}>td.chkCell::after`),`${id} ${state}`);
  }
  assert.ok(css.includes('#kolTable.blPinRails>tbody>tr[data-id]:not(.blPinnedRow)>td.chkCell:not([data-kol-rail="variant"])::after{content:"";'),'kol base');
  for(const state of ['hover','focus-within'])
    assert.ok(css.includes(`#kolTable.blPinRails>tbody>tr[data-id]:not(.blPinnedRow):${state}>td.chkCell:not([data-kol-rail="variant"])::after`),`kol ${state}`);
  const base=/td\.chkCell:not\(\[data-kol-rail="variant"\]\)::after\{(content:"";position:absolute;[^}]*)\}/.exec(css);
  assert.ok(base,'base rule');
  assert.match(base[1],/mask:var\(--ui-pin-mask\)/);
  assert.match(base[1],/visibility:hidden$/,'hidden until the row is hovered or focused');
  assert.match(css,/:focus-within>td\.chkCell:not\(\[data-kol-rail="variant"\]\)::after\{visibility:visible\}/,'state rule only flips visibility');
  assert.match(css,/#kolTable\.blPinRails>tbody>tr\[data-id\]:not\(\.blPinnedRow\)>td\.chkCell:not\(\[data-kol-rail="variant"\]\)::after\{left:auto;right:3px\}/,'Koleksiyon pin sits at the gutter edge');
  assert.doesNotMatch(css,/:(?:hover|focus-within)>td\.chkCell(?::not\([^)]*\))?::after\{(?!visibility:visible\})/,'hover must not create or restyle the box beyond visibility');
});
