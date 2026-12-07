'use strict';
// Akış B (2026-12-06): CP/Siparişler'e dönüşte tablo, üretilecek çıktı son çizimle aynıysa yeniden
// kurulmaz; değişen her girdi (veri, seçim, sütun, sıralama, dil, ortam) özeti değiştirir ve normal çizim sürer.
// app-main.js DOM'a sıkı bağlıdır: saf yardımcılar kaynak dilimiyle canlı, akış kaynak sözleşmesiyle sınanır.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..','public');
const APP=fs.readFileSync(path.join(root,'app-main.js'),'utf8');
const TRACKING=fs.readFileSync(path.join(root,'table-header-tracking.js'),'utf8');
function block(source,start,end){
  const from=source.indexOf(start);assert.ok(from>=0,'başlangıç bulunamadı: '+start);
  const to=source.indexOf(end,from+start.length);assert.ok(to>from,'bitiş bulunamadı: '+end);
  return source.slice(from,to);
}
function planHelpers(environment={}){
  const env={dpr:1,htmlClass:'',dataset:{uiSystem:'manifest'},bodyClass:'',...environment};
  const context={window:{get devicePixelRatio(){return env.dpr;}},document:{documentElement:{get className(){return env.htmlClass;},get dataset(){return env.dataset;}},body:{get className(){return env.bodyClass;}}}};
  vm.runInNewContext(block(APP,'function paintPlanHash(','function renderFullTable(')+';this.api={paintPlanHash,paintPlanKey,paintPlanDomIntact};',context);
  return {...context.api,env};
}
const RENDER=block(APP,'function renderFullTable(','window.BLTableFramework=');
const col={html:'<col data-key="__chk" style="width:8px"><col data-key="A" style="width:100px">',totalPx:108};
const thead='<tr class="colRow"><th data-k="A">A</th></tr>';
const rows=()=>[{id:'#1',classes:[],html:'<td>1</td>',detail:''},{id:'#2',classes:['rowDirty'],html:'<td>2</td>',detail:''}];

test('çizim planı özeti aynı girdide aynıdır; her bileşen değişince değişir',()=>{
  const {paintPlanKey}=planHelpers(),base=paintPlanKey(col,thead,rows(),true);
  assert.equal(paintPlanKey(col,thead,rows(),true),base);
  const changed=[
    paintPlanKey(col,thead,rows(),false),
    paintPlanKey({...col,totalPx:109},thead,rows(),true),
    paintPlanKey({...col,html:col.html.replace('100px','101px')},thead,rows(),true),
    paintPlanKey(col,thead.replace('>A<','>B<'),rows(),true),
    paintPlanKey(col,thead,rows().slice(0,1),true),
    paintPlanKey(col,thead,rows().map((r,i)=>i?{...r,html:'<td>3</td>'}:r),true),
    paintPlanKey(col,thead,rows().map((r,i)=>i?{...r,classes:[]}:r),true),
    paintPlanKey(col,thead,rows().map((r,i)=>i?r:{...r,detail:'<td colspan="2">d</td>'}),true),
    paintPlanKey(col,thead,rows().reverse(),true),
    paintPlanKey(col,thead,rows().map((r,i)=>i?{...r,id:'#9'}:r),true),
    paintPlanKey(col,thead,rows().map((r,i)=>i?{...r,id:''}:r),true),
  ];
  changed.forEach((key,index)=>assert.notEqual(key,base,'değişmedi: '+index));
  assert.equal(new Set(changed).size,changed.length);
});
test('sınıf, hücre ve detay sınırları özetleşirken karışmaz',()=>{
  const {paintPlanKey}=planHelpers();
  const a=paintPlanKey(col,thead,[{id:'#1',classes:['x'],html:'y',detail:''}],true);
  const b=paintPlanKey(col,thead,[{id:'#1',classes:[],html:'xy',detail:''}],true);
  const c=paintPlanKey(col,thead,[{id:'#1',classes:['x'],html:'',detail:'y'}],true);
  const d=paintPlanKey(col,thead,[{id:'',classes:['#1','x'],html:'y',detail:''}],true);
  assert.equal(new Set([a,b,c,d]).size,4);
  assert.match(RENDER,/const plan=\{id:r\._id==null\?'':'#'\+r\._id,classes,html:rowHtml\};/);
});
test('ortam değişince (yakınlaştırma, tema/arayüz nitelikleri) özet değişir; satır HTML\'i saklanmaz',()=>{
  const helpers=planHelpers(),base=helpers.paintPlanKey(col,thead,rows(),true);
  helpers.env.dpr=1.25;const zoomed=helpers.paintPlanKey(col,thead,rows(),true);
  helpers.env.dpr=1;helpers.env.dataset={uiSystem:'manifest',theme:'dark'};const themed=helpers.paintPlanKey(col,thead,rows(),true);
  helpers.env.dataset={uiSystem:'manifest'};helpers.env.bodyClass='compact';const body=helpers.paintPlanKey(col,thead,rows(),true);
  helpers.env.bodyClass='';
  assert.equal(new Set([base,zoomed,themed,body]).size,4);
  assert.equal(helpers.paintPlanKey(col,thead,rows(),true),base);
  // 400 satır × 16 KB'lik satır HTML'i için özet birkaç KB kalır.
  const big=Array.from({length:300},(_,i)=>({id:'#'+i,classes:[],html:'<td>'+'ş'.repeat(16000)+i+'</td>',detail:''}));
  assert.ok(helpers.paintPlanKey(col,thead,big,true).length<12000);
});
test('plan dışı bir yol tabloyu değiştirdiyse (satır sayısı, boş durum, sanal boşluk) koruma yapılmaz',()=>{
  const {paintPlanDomIntact}=planHelpers();
  const cell=(cls='')=>({classList:{contains:name=>cls.split(' ').includes(name)}});
  const tr=(cells=3,cls='',firstCellClass='')=>({classList:{contains:name=>cls.split(' ').includes(name)},cells:Object.assign(Array.from({length:cells},(_,i)=>cell(i?'':firstCellClass)),{})});
  const thead=n=>({querySelector:selector=>selector==='tr.colRow'&&n?{cells:{length:n}}:null});
  const plans=[{detail:''},{detail:'<td>d</td>'}];
  assert.equal(paintPlanDomIntact(thead(3),{rows:[tr(),tr(),tr(1)]},plans,3),true);
  assert.equal(paintPlanDomIntact(thead(0),{rows:[tr(),tr(),tr(1)]},plans,3),false);
  assert.equal(paintPlanDomIntact(thead(2),{rows:[tr(),tr(),tr(1)]},plans,3),false);
  assert.equal(paintPlanDomIntact(thead(3),{rows:[tr(),tr()]},plans,3),false);
  assert.equal(paintPlanDomIntact(thead(3),{rows:[tr(),tr(),tr(1,'virtualSpacerRow')]},plans,3),false);
  assert.equal(paintPlanDomIntact(thead(3),{rows:[tr(1,'','empty'),tr(),tr()]},plans,3),false);
});
test('koruma yalnız sekmeye dönüş çiziminde ve yalnız CP/Siparişler pencereli çiziminde istenir',()=>{
  const switchTab=block(APP,'function switchTab(tab){','\nfunction ');
  assert.match(switchTab,/renderForTabReturn\('cp',renderCP\)/);
  assert.match(switchTab,/renderForTabReturn\('orders',renderOrders\)/);
  // Dönüş işareti yalnız eşzamanlı çağrı boyunca doludur; hata olsa da geri alınır.
  assert.match(APP,/function renderForTabReturn\(tab,render\)\{\s*const previous=_tabReturnPaint;_tabReturnPaint=tab;\s*try\{render\(\);\}finally\{_tabReturnPaint=previous;\}\s*\}/);
  assert.equal((APP.match(/_tabReturnPaint=(?!=)/g)||[]).length,3,'işaret yalnız tanım ve renderForTabReturn içinde yazılır');
  assert.match(block(APP,'function cpRMPaintTable(){','\nfunction '),/footerTotals:cpRMFooterTotals,\s*paintPlanTab:'cp'\}/);
  assert.match(block(APP,'function ordersRMPaintTable(){','\nfunction '),/footerTotals:ordersRMFooterTotals,\s*paintPlanTab:'orders'\}/);
  assert.equal((APP.match(/paintPlanTab:/g)||[]).length,2,'plan yalnız CP ve Siparişler pencereli çiziminde tutulur');
});
test('renderFullTable: koruma isteği yakalanan opts\'a taşınmaz; aynı nesneler ve sağlam DOM şarttır',()=>{
  // Koruma yalnız switchTab'ın o sekme için yaptığı dönüş çizimi sürerken istenir; başlık dinleyicilerinin
  // yakaladığı opts ile yapılan sonraki (sürükle, sağ tık, tümünü seç) çizimler her zaman tam çizer.
  assert.match(RENDER,/keepRequested=Boolean\(opts\.paintPlanTab\)&&opts\.paintPlanTab===_tabReturnPaint;/);
  assert.match(RENDER,/kept=Boolean\(last&&last\.key===planKey&&last\.fullRows===fullRows&&last\.sortState===sortState&&last\.onSort===onSort&&last\.selSet===selSet\s*&&last\.tbody===tbody&&last\.token===tbody\._renderToken&&paintPlanDomIntact\(/);
  // Plan yalnız pencerelenmeyen, boş olmayan, tek geçişte çizilen gövde için tutulur.
  assert.match(RENDER,/const planEligible = Boolean\(colPlan\) && rows\.length>0 && rows\.length<=VIRTUALIZE_ROW_THRESHOLD;/);
  assert.match(APP,/const VIRTUALIZE_ROW_THRESHOLD = 300;/);
  // Her tam çizim planı yeniler ya da (uygun değilse) siler: eski plan başka bir çizimden sonra kullanılamaz.
  assert.match(RENDER,/if\(!kept\)table\._blPaintPlan=planKey\?\{key:planKey,fullRows,sortState,onSort,selSet,tbody,token:renderToken\}:null;/);
  // Korunan başlıkta "tümünü seç" durumu yine güncellenir (başka sayfadaki seçim görünür satırı değiştirmez).
  assert.match(RENDER,/if\(kept\)\{\s*if\(withChk\)syncSelectAllState\(document\.getElementById\(`\$\{tableId\}_selAll`\)\);\s*\}else\{/);
  // Korunan gövdede satır kurulumu ve görsel devri çalışmaz; alt bilgi, dondurma, görsel ölçüsü ve pano her zaman çalışır.
  const tail=RENDER.slice(RENDER.indexOf('if(!kept)table._blPaintPlan='));
  for(const call of ['renderQuantityTotalsFooter(','applyFreeze(tableId, tableKey, withChk)','applyTableImageSizeDom(tableKey)',"window.BLGridClipboard?.afterRender?.(tableId)"])assert.ok(tail.includes(call),'kuyruk adımı eksik: '+call);
  assert.doesNotMatch(tail,/if\(!?kept\)(?!table\._blPaintPlan)/);
});
test('renderFullTable: satır planı ve DOM\'a dökme aynı çıktıyı üretir; dış çağrılar iki argümanla çağırır',()=>{
  assert.match(RENDER,/function rowPlan\(r,rowIdx,withDetail\)\{/);
  assert.match(RENDER,/const buildRow=\(r,rowIdx,plan\)=>\{\s*plan=plan\|\|rowPlan\(r,rowIdx,false\);/);
  // Plan verilmeyen (eski) yolda detay HTML'i rowPostBuildFn'den SONRA üretilir: çağrı sırası değişmedi.
  assert.match(RENDER,/opts\.rowPostBuildFn\(tr,r,rowIdx,cols\);\s*if\(typeof opts\.detailRowHtmlFn==='function'\)\{\s*const detailHtml=plan\.detail!==undefined\?plan\.detail:opts\.detailRowHtmlFn\(r,cols,withChk,rowIdx\);/);
  // buildRow'un üçüncü argümanı plandır: dış çağrılar (görsel olarak kopyala) yalnız (satır, dizin) verir.
  const calls=APP.match(/_blBuildRow\([^)]*\)/g)||[];
  assert.ok(calls.length>=4);
  calls.forEach(call=>assert.match(call,/^_blBuildRow\([^,()]+,[^,()]+\)$/,call));
  assert.doesNotMatch(APP,/\.map\((?:live|table)\._blBuildRow\)/);
});
test('başlık yeniden kurulurken eski gövdeyle eşzamanlı yerleşim zorlanmaz; kare ölçümü her çizimde doğrular',()=>{
  assert.match(RENDER,/const h0 = table\._blGroupRowHeight \|\| groupRowEl\.offsetHeight \|\| 26;/);
  assert.match(RENDER,/const measured = groupRowEl\.offsetHeight;\s*if\(measured\)table\._blGroupRowHeight=measured;\s*const h = measured \|\| 26;/);
  assert.equal((RENDER.match(/groupRowEl\.offsetHeight/g)||[]).length,2);
});
test('başlık takibi: tüm grup ölçüleri okunur, sonra stiller yazılır (grup başına zorunlu yerleşim yok)',()=>{
  const log=[];
  const makeLabel=()=>({className:'blGroupFollowLabel',style:new Proxy({},{set(target,key,value){log.push('write');target[key]=value;return true;}})});
  const makeTh=(left,right,frozen)=>{const label=makeLabel();return {
    querySelector:selector=>selector===':scope > .blGroupFollowLabel'?label:null,classList:{contains:name=>name==='frzL'&&frozen},
    getBoundingClientRect(){log.push('read');return {left,right};},label};};
  const ths=[makeTh(0,200,true),makeTh(200,700,false),makeTh(700,1600,false),makeTh(1600,1700,false)];
  const thead={querySelector:()=>null,querySelectorAll:()=>ths};
  const table={tHead:thead,getAttribute:()=>null,closest:()=>wrap};
  const wrap={clientWidth:1000,clientLeft:0,isConnected:true,querySelector:()=>table,getBoundingClientRect:()=>({left:0,right:1000}),addEventListener(){}};
  const frames=[];
  const window={addEventListener(){}};
  vm.runInNewContext(TRACKING,{window,document:{readyState:'complete',addEventListener(){},getElementById:id=>id==='cpTable'?table:null},
    requestAnimationFrame:fn=>{frames.push(fn);},MutationObserver:class{observe(){}},ResizeObserver:class{observe(){}}});
  assert.equal(frames.length,1);frames.shift()();
  const firstWrite=log.indexOf('write');
  assert.equal(log.filter(entry=>entry==='read').length,4);
  assert.ok(firstWrite===4,'okumalar yazımlardan önce bitmeli: '+log.join(','));
  // Sonuç geometri hesabıyla aynı: görünmeyen grup gizlenir, görünenler ortalanır.
  const expected=ths.map(th=>window.BLTableGroupTracking.computeTrack(th.getBoundingClientRect(),{left:0,right:1000},0,th.classList.contains('frzL')));
  ths.forEach((th,index)=>{
    assert.equal(th.label.style.visibility,expected[index].visible?'':'hidden');
    if(expected[index].visible){assert.equal(th.label.style.maxWidth,expected[index].maxWidth+'px');assert.equal(th.label.style.transform,'translate3d('+expected[index].dx+'px,0,0)');}
  });
  assert.equal(expected[3].visible,false);
});
