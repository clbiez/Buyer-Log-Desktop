'use strict';
// 7.0.319 sadeleştirme: tutarlı segment/sekme, çerçeveli menü satırları, tek bağlantı
// düğmesi, Görünüm menüsü, seçim çubuğu, katlanabilir Veri Yönetimi panelleri.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=f=>fs.readFileSync(path.join(__dirname,'../public',f),'utf8');
const HTML=read('index.html'),CSS=read('ui-components.css'),MOTION=read('motion-plus.js'),BAR=read('selection-action-bar.js');
const block=CSS.slice(CSS.indexOf('/* ===== v7.0.319'));

test('vurgu dolgusu yalnız birincil eylemde: segmentler seçim zemini, sekmeler alt çizgi kullanır',()=>{
  assert.match(block,/html:root\[data-ui-system="manifest"\] :is\(\.ovPremiumSegment,[^)]*\.bpaSeg2[^)]*,\.cpaSeg\) > button:is\(\.isActive,\.is-active,\.is-on,\.active,\[aria-pressed="true"\],\[aria-selected="true"\]\) \{background:var\(--ui-selected\) !important;color:var\(--ui-selected-ink\) !important/);
  // Test Report (.trFocusTabs) was removed; the single-view Studio no longer renders .cpaStudioTabs.
  assert.match(block,/:is\(\.ovHomePager,\.pdTabs,\.dmLabTabs,\.psaTabs(?:,\.cpaStudioTabs)?\) > button:is\([^)]*\)::after \{content:"";position:absolute;left:0;right:0;bottom:0;height:2px;background:var\(--ui-accent\)/);
  assert.match(block,/:is\(\.toolbarMoreMenu,\.railAppearanceMenu,#corporateConnections\) :is\([^)]*\) \{border:1px solid var\(--ui-group-divider\) !important;box-shadow:none !important;background:transparent !important/);
  assert.match(block,/:is\(\.dmTitle,\.autoHeader h2,\.ovInboxHead > b\) \{font:600 var\(--ui-font-xl\)\/1\.15 var\(--ui-font-heading\) !important;letter-spacing:\.6px !important;text-transform:uppercase/);
});

test('Motion+ seçim çizgisini yalnız transform/opacity ile kaydırır ve hareket kapalıyken çalışmaz',()=>{
  const fn=MOTION.slice(MOTION.indexOf('function slideSegment()'),MOTION.indexOf('function updateActivity('));
  assert.match(fn,/if\(!press\|\|!enabled\(\)\)return;/);
  assert.match(fn,/\{opacity:1,transform:'translate3d\('/);
  assert.doesNotMatch(fn,/backgroundColor|width:|left:\s*\[/);
  assert.match(MOTION,/doc\.addEventListener\('pointerdown',rememberSegment,true\);\s*doc\.addEventListener\('click',slideSegment\);/);
});

test('üst çubukta tek Bağlantılar düğmesi üç oturum düğmesini ve durum noktalarını taşır',()=>{
  assert.match(HTML,/id="corporateConnectionsBtn" aria-haspopup="true" aria-expanded="false" aria-controls="corporateConnections"[^>]*data-i18n-title-en="Corporate connections"/);
  for(const key of ['lcwai','plm','oab'])assert.match(HTML,new RegExp(`data-corporate-dot="${key}"`));
  assert.match(HTML,/class="corporateConnections" id="corporateConnections"[^>]*hidden>/);
  assert.match(read('corporate-connections-toolbar.js'),/if \(dot\) dot\.dataset\.state = state;/);
  assert.match(block,/\.accessModeBadge \{display:none !important/);
});

test('Görünüm menüsü dil, tema ve boyut düğmelerini aynı kimliklerle toplar',()=>{
  const menu=HTML.slice(HTML.indexOf('id="railAppearanceMenu"'),HTML.indexOf('</aside>'));
  for(const id of ['railLangBtn','railThemeBtn','railFontSizeBtn'])assert.match(menu,new RegExp(`id="${id}"`));
  assert.match(HTML,/id="railAppearanceBtn" aria-haspopup="true" aria-expanded="false" aria-controls="railAppearanceMenu"[^>]*data-i18n-title-en="Appearance: language, theme and interface size"/);
});

function mountBar({tab='cp',cp=0,disabled={}}={}){
  const listeners={},nodes={};
  const el=()=>({hidden:false,dataset:{},children:[],attrs:{},className:'',id:'',innerHTML:'',appendChild(c){this.children.push(c);},setAttribute(k,v){this.attrs[k]=v;},addEventListener(t,f){(this.l||(this.l={}))[t]=f;},contains:()=>false,querySelector:()=>null});
  for(const id of ['navCopy','cpExcelBtn','cpToolsBtn'])nodes[id]={id,disabled:Boolean(disabled[id]),clicks:0,click(){this.clicks++;}};
  const body=el(),bodyClasses=new Set();
  body.dataset.activeTab=tab;
  body.classList={add:name=>bodyClasses.add(name),remove:name=>bodyClasses.delete(name)};
  const document={readyState:'complete',body,createElement:el,getElementById:id=>nodes[id]||null,addEventListener:(t,f)=>{listeners[t]=f;}};
  const window={document,appLang:'tr',requestAnimationFrame:f=>{f();return 1;},setInterval:()=>1,clearInterval(){},MutationObserver:class{observe(){}}};
  const ctx={window,appLang:'tr',state:{cpSelected:new Set(Array.from({length:cp},(_,i)=>i)),ordersSelected:new Set()},kolSelected:new Set()};
  vm.runInNewContext(BAR,ctx);
  return {ctx,bar:body.children[0].children[0],bodyClasses,nodes,fire:()=>listeners.change({target:{}})};
}

test('seçim çubuğu yalnız seçim varken görünür, gerçek düğmelerin pasif durumunu yansıtır',()=>{
  const empty=mountBar({cp:0});
  assert.equal(empty.bar.hidden,true);
  assert.equal(empty.bodyClasses.has('blSelectionBarVisible'),false);
  const s=mountBar({cp:3,disabled:{cpExcelBtn:false,navCopy:true}});
  assert.equal(s.bar.hidden,false);
  assert.equal(s.bodyClasses.has('blSelectionBarVisible'),true);
  assert.match(s.bar.innerHTML,/<b>3<\/b> satır seçili/);
  assert.match(s.bar.innerHTML,/data-selection-target="navCopy" disabled/);
  assert.match(s.bar.innerHTML,/data-selection-target="cpExcelBtn">/);
  s.ctx.state.cpSelected.clear();s.fire();
  assert.equal(s.bar.hidden,true);
  assert.equal(s.bodyClasses.has('blSelectionBarVisible'),false);
  const other=mountBar({tab:'overview',cp:5});
  assert.equal(other.bar.hidden,true);
});

test('seçim çubuğu iş mantığı içermez: yalnız sayfadaki düğmeye tıklar',()=>{
  assert.match(BAR,/const target=doc\.getElementById\(button\.dataset\.selectionTarget\|\|''\);\s*if\(target&&!target\.disabled\)target\.click\(\);/);
  assert.doesNotMatch(BAR,/fetch\(|\.delete\(|\.clear\(\)|localStorage/);
  // Motion+ is defined in the head for the first startup paint; the selection
  // bar still loads once, after its motion API and the application shell.
  assert.equal((HTML.match(/<script src="selection-action-bar\.js\?/g)||[]).length,1);
  assert.ok(HTML.indexOf('src="motion-plus.js?')<HTML.indexOf('src="selection-action-bar.js?'));
  assert.ok(HTML.indexOf('src="app-main.js?')<HTML.indexOf('src="selection-action-bar.js?'));
});

test('Veri Yönetimi panelleri başlıktan katlanır; durum kullanıcıya ayrılmış anahtarda saklanır',()=>{
  const dm=read('data-management.js');
  for(const key of ['modes','tools','refresh'])assert.match(dm,new RegExp(`data-dm-panel="${key}"`));
  assert.doesNotMatch(dm,/data-dm-panel="modules"/,'Modules are managed in the unified Horizon panel');
  assert.match(dm,/const panelToggle = event\.target\.closest\('\[data-dm-panel-toggle\]'\);/);
  assert.match(dm,/decorateCollapsiblePanels\(\);\s*syncSourceModes\(\);\s*\}/);
  assert.match(read('user-storage.js'),/'bl\.dataManagement\.'/);
  assert.match(block,/\.dmPanelBody\[hidden\] \{display:none !important/);
  assert.match(dm,/BLMotionPlus\.disclosure\(body, !isCollapsed/);
  assert.match(dm,/toggle\.setAttribute\('aria-controls', body\.id\)/);
});

test('harita ülke etiketleri düğüm ve araç işaretlerinin üstüne yazılmaz',()=>{
  const flow=read('overview-global-flow.js'),fn=flow.slice(flow.indexOf('function drawCountryLabels('),flow.indexOf('function drawReferenceHubs('));
  assert.match(fn,/const rects=\(scene\.symbols\|\|\[\]\)\.filter\(/);
  assert.match(fn,/!rects\.some\(r=>/);
});

test('Koleksiyon × çubuğu gizlemez, model seçimlerini temizler',()=>{
  const s=mountBar({tab:'koleksiyon'});
  const cleared=[];
  s.ctx.kolSelected.add(7);
  s.ctx.window.BLManagedSelection={clear(key){cleared.push(key);s.ctx.kolSelected.clear();}};
  s.fire();
  assert.equal(s.bar.hidden,false);
  assert.match(s.bar.innerHTML,/data-selection-dismiss title="Tüm seçimleri temizle"/);
  assert.doesNotMatch(s.bar.innerHTML,/Seçim çubuğunu gizle/);
  s.bar.l.click({target:{closest:()=>({dataset:{selectionDismiss:''}})},stopPropagation(){}});
  assert.deepEqual(cleared,['koleksiyon']);
  assert.equal(s.ctx.kolSelected.size,0);
  assert.equal(s.bar.hidden,true);
});

test('BLManagedSelection Koleksiyon seçimini kendi tablosuyla temizler ve geri alınabilir tutar',()=>{
  const main=read('app-main.js');
  const fn=main.slice(main.indexOf('function managedSelectionSet('),main.indexOf('// Seçim çubuğu her tıklamada'));
  const toasts=[];let renders=0;
  const ctx={state:{cpSelected:new Set(),ordersSelected:new Set()},kolSelected:new Set([1,2]),appLang:'tr',
    renderKol(){renders++;},renderCP(){},renderOrders(){},kolRowIndexById:id=>id===1?0:-1,
    showToast(msg,opts){toasts.push(opts);},window:{}};
  vm.runInNewContext(fn+';this.change=managedSelectionChange;',ctx);
  ctx.change('koleksiyon',selected=>selected.clear());
  assert.equal(ctx.kolSelected.size,0);
  assert.equal(renders,1);
  ctx.kolSelected=new Set();
  toasts[0].onAction('undo');
  assert.deepEqual([...ctx.kolSelected],[1]);
  assert.equal(renders,2);
});

test('Fiyat Masası boş durumu ortak BLUI kart desenini TR/EN kullanır',()=>{
  const q=read('quotations.js');
  assert.match(q,/qLang\('Fiyat çalışması seçilmedi','No quotation selected'\)/);
  assert.match(q,/window\.BLUI\.stateView\(\{kind:'empty',icon:'bl-n13',title:emptyTitle,detail:emptyDetail\}\)/);
});

test('Filtreleri Temizle diğer araç düğmeleri gibi ortak çerçeveyi kullanır',()=>{
  const rule=CSS.slice(CSS.indexOf('.toolbar>.navActionBtn.toolbarFramedAction {'),CSS.indexOf('}',CSS.indexOf('.toolbar>.navActionBtn.toolbarFramedAction {')));
  assert.ok(rule.length>0);
  assert.doesNotMatch(rule,/border:0/);
});

test('× seçimi temizler; aynı sayıda yeni seçim yapıldığında çubuk tekrar görünür',()=>{
  const s=mountBar({cp:1});
  const cleared=[];
  s.ctx.window.BLManagedSelection={
    clear(key){cleared.push(key);s.ctx.state.cpSelected.clear();},
    snapshot(){return {rows:[],hidden:[]};},
  };
  s.fire();
  assert.equal(s.bar.hidden,false);
  s.bar.l.click({target:{closest:()=>({dataset:{selectionDismiss:''}})},stopPropagation(){}});
  assert.deepEqual(cleared,['cp']);
  assert.equal(s.ctx.state.cpSelected.size,0);
  assert.equal(s.bar.hidden,true);
  s.ctx.state.cpSelected.add('other');s.fire();
  assert.equal(s.bar.hidden,false);
});
