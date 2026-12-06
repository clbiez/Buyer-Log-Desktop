'use strict';
/* CP / Siparişler PLM alanları (Artwork Detail, Fabric (PLM)) çizim yolundan bağımsızdır.
   Aynı veri + aynı PLM BOM deposu → eski çizim yolu (açılışta erken açılan CP) ile pencereli
   okuma modeli yolu (hazırlık bittikten sonra açılan CP/Siparişler) aynı son duruma varır.
   Eşitleme satırların belleğe girdiği anda ve çizim yönlendiricisinde tek işlevle tetiklenir;
   girdiler değişmediyse tam satır taraması yinelenmez (30k satırda her çizimde ~100 ms'ydi). */
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {extractFunction}=require('./helpers/app-main-functions');
const ROOT=path.join(__dirname,'..');
const SOURCE=fs.readFileSync(path.join(ROOT,'public','app-main.js'),'utf8');
const MODULE=fs.readFileSync(path.join(ROOT,'public','cp-plm-details.js'),'utf8');
const slice=(start,end)=>{const i=SOURCE.indexOf(start);assert.ok(i>=0,start);const j=SOURCE.indexOf(end,i);assert.ok(j>i,end);return SOURCE.slice(i,j);};
const KEYS=['Artwork Detail','Fabric (PLM)'];
const ENTRIES={
  201:{styleId:'S201',hasPrint:true,summary:'Ön: 1 | Toplam: 1',fabric:'Orme,180 gsm,100% Cotton'},
  202:{styleId:'S202',hasPrint:false,fabric:'Triko,320 gsm'},
  204:{styleId:'S204',hasPrint:true,summary:'Arka: 1 | Toplam: 1',fabric:''},
};
// 203: BOM deposunda kayıt yok. Aynı model birden çok siparişte.
const cpData=()=>[['a','201'],['b','0202'],['c','203'],['d','204'],['e','201']].map(([id,plm])=>({_id:id,'PLM ID':plm,'Order Code':'OC-'+id}));
const settle=async()=>{for(let i=0;i<16;i++)await new Promise(resolve=>setTimeout(resolve,0));};
const plm=rows=>Object.fromEntries(rows.map(row=>[row._id,KEYS.map(key=>row[key])]));

function createModule(entries=ENTRIES){
  const calls=[],counter={summary:0};
  const window={document:{documentElement:{lang:'tr'}},BLCollectionArtworkDetail:{summaryFor:entry=>{
    counter.summary+=1;
    return entry.hasPrint?entry.summary:(window.document.documentElement.lang==='en'?'No print':'Baskı yok');
  }}};
  const context=vm.createContext({window,Date,Set,Map,Promise,Number,String,JSON,Array,Object,setTimeout,fetch:async(_url,opts)=>{
    const body=JSON.parse(opts.body);calls.push(body.plmIds);
    await new Promise(resolve=>setTimeout(resolve,0));
    return {ok:true,json:async()=>({ok:true,revision:1,entries:Object.fromEntries(body.plmIds.filter(id=>entries[id]).map(id=>[id,entries[id]]))})};
  }});
  vm.runInContext(MODULE,context);
  return {window,context,calls,counter,api:window.BLCPPlmDetails};
}

/* Gerçek app-main.js parçaları: tek eşitleme işlevi + veri değişimi dinleyicisi, iki çizim
   yönlendiricisi ve pencere satırı yerleştiricileri. Çizim gövdeleri ve sunucu sorgusu stub. */
function createApp(){
  const mod=createModule(),listeners={};
  mod.window.addEventListener=(type,fn)=>{(listeners[type]||(listeners[type]=[])).push(fn);};
  mod.context.__windowed={cp:false,orders:false};
  mod.context.__draws=[];
  vm.runInContext(`
    var state={cp:null,orders:null};
    var cpRM={rows:null},ordersRM={rows:null};
    function cpPlmPatchCells(){}
    function renderCP(){__draws.push('cp');renderCPNow();}
    function renderOrders(){__draws.push('orders');renderOrdersRoute();}
    function cpReadModelEnabled(){return true;}
    function ordersReadModelEnabled(){return true;}
    function renderCPFromReadModel(){return __windowed.cp;}
    function renderOrdersFromReadModel(){return __windowed.orders;}
    function ensureCpLoaded(){}
    function ensureOrdersLoaded(){}
    function renderCPNow(){__draws.push('cp-legacy');}
    function renderOrdersNow(){__draws.push('orders-legacy');}
    ${slice('let cpPlmDetailsActive','/* Sessiz arka plan BOM tazelemesi')}
    ${slice('const renderCPNowLegacy=renderCPNow;','// ================= ORDERS')}
    ${extractFunction(SOURCE,'renderOrdersRoute')}
    ${extractFunction(SOURCE,'cpRMPlace')}
    ${extractFunction(SOURCE,'ordersRMPlace')}
    globalThis.app={state,cpRM,ordersRM,renderCP,renderOrders,cpRMPlace,ordersRMPlace};
  `,mod.context);
  const app=mod.context.app;
  const dataChanged=reason=>(listeners['bl:global-flow-data-changed']||[]).forEach(fn=>fn({detail:{reason}}));
  const store=total=>Array.from({length:total},(_,i)=>({_rmPending:true,_rmIndex:i}));
  return {...mod,app,dataChanged,store,windowed:mod.context.__windowed,draws:mod.context.__draws};
}

// (a) Açılır açılmaz CP: tam satırlar yüklenir, ilk çizim eski yoldan.
async function earlyLegacyFlow(){
  const t=createApp();
  t.app.state.cp={rows:cpData()};t.dataChanged('cp-projection-loaded');
  t.app.renderCP();await settle();
  return t;
}

test('eski gövdeler eşitlemeyi çağırmaz; iki çizim yönlendiricisi yol seçmeden önce aynı işlevi çağırır',()=>{
  assert.doesNotMatch(extractFunction(SOURCE,'renderCPNow'),/cpPlmDetailsSync/);
  assert.doesNotMatch(extractFunction(SOURCE,'renderOrdersNow'),/cpPlmDetailsSync/);
  assert.doesNotMatch(extractFunction(SOURCE,'renderCPFromReadModel'),/cpPlmDetailsSync|BLCPPlmDetails/);
  assert.doesNotMatch(extractFunction(SOURCE,'renderOrdersFromReadModel'),/cpPlmDetailsSync|BLCPPlmDetails/);
  assert.match(SOURCE,/renderCPNow=function renderCPNowRoute\(\)\{\s*cpPlmDetailsSync\(\);\s*if\(cpReadModelEnabled\(\)\)\{/);
  assert.match(extractFunction(SOURCE,'renderOrdersRoute'),/^function renderOrdersRoute\(\)\{\s*cpPlmDetailsSync\(\);\s*if\(!ordersReadModelEnabled\(\)\)return renderOrdersNow\(\);/);
});

test('CP: erken (eski yol) ve geç (pencereli, tam satırlar bellekte) akış aynı PLM alanlarına varır',async()=>{
  const early=await earlyLegacyFlow();
  assert.deepEqual(plm(early.app.state.cp.rows),{
    a:['Ön: 1 | Toplam: 1','Orme,180 gsm,100% Cotton'],b:['Baskı yok','Triko,320 gsm'],c:['',''],d:['Arka: 1 | Toplam: 1',''],e:['Ön: 1 | Toplam: 1','Orme,180 gsm,100% Cotton'],
  });
  assert.ok(early.draws.includes('cp-legacy'));

  // (b) Hazırlık bitti: tam satırlar arka planda yüklendi; CP açılınca pencereli yol çizer.
  const late=createApp();
  late.app.state.cp={rows:cpData()};late.dataChanged('cp-projection-loaded');
  assert.equal(late.calls.length,0,'CP/Siparişler gösterilmeden PLM özeti okunmaz (görünmeyen modül hazırlık başlatmaz)');
  late.windowed.cp=true;
  late.app.cpRM.rows=late.store(5);
  late.app.renderCP();
  late.app.cpRMPlace(0,late.app.state.cp.rows.slice(0,3)); // pencere satırları tam satırlarla aynı nesne
  await settle();
  assert.ok(!late.draws.includes('cp-legacy'),'eski gövde hiç çizmedi');
  assert.deepEqual(plm(late.app.state.cp.rows),plm(early.app.state.cp.rows));
  assert.deepEqual([...late.api.ids()].sort(),[...early.api.ids()].sort(),'sessiz BOM tazelemesi aynı modelleri görür');
});

test('CP: tam satırlar bellekte değilken pencere satırları yerleştikçe eşitlenir (ardışık pencereler dahil)',async()=>{
  const early=await earlyLegacyFlow(),expected=plm(early.app.state.cp.rows);
  const t=createApp(),fresh=cpData();
  t.windowed.cp=true;
  t.app.renderCP();                       // sorgu yolda: depo henüz yok
  t.app.cpRM.rows=t.store(5);
  t.app.cpRMPlace(0,fresh.slice(0,2));    // ilk pencere
  t.app.cpRMPlace(2,fresh.slice(2,5));    // ilk okuma sürerken gelen sonraki pencere
  t.draws.length=0;
  await settle();
  assert.deepEqual(plm(fresh),expected);
  assert.ok(t.draws.includes('cp'),'özetler gelince görünür tablo yeniden çizilir');
  assert.ok(!t.draws.includes('cp-legacy'));
  assert.deepEqual([...t.api.ids()].sort(),['201','202','203','204']);
  // Yeni sorgu yeni depo kurar; önbellekteki modeller okuma beklemeden yerleşir.
  const again=cpData();t.calls.length=0;
  t.app.cpRM.rows=t.store(5);t.app.cpRMPlace(0,again);
  assert.deepEqual(plm(again),expected,'eşzamanlı: çizimden önce');
  await settle();assert.equal(t.calls.length,0);
});

test('toplu yükleme (Excel / kopya / aralık): satırlar okunmadan önce PLM özetleri hazırdır',async()=>{
  const early=await earlyLegacyFlow(),expected=plm(early.app.state.cp.rows);
  for(const [table,ensure,placeholderStore] of [['cp','cpRMEnsureRange','cpRM'],['orders','ordersRMEnsureRange','ordersRM']]){
    const t=createApp(),fresh=cpData();
    t.context.__fresh=fresh;
    vm.runInContext(`${extractFunction(SOURCE,ensure)}
      var CP_RM_BULK_PAGE=2,ORDERS_RM_BULK_PAGE=2;
      function cpRMFetchRange(offset,limit){return Promise.resolve({offset,rows:__fresh.slice(offset,offset+limit)});}
      function ordersRMFetchRange(offset,limit){return Promise.resolve({offset,rows:__fresh.slice(offset,offset+limit)});}
      function cpRMDecorate(rows){return rows;}
      function ordersRMDecorate(rows){return rows;}
      function ordersRMFullRow(){return null;}
      function cpRMScheduleRepaint(){}
      function ordersRMScheduleRepaint(){}
      globalThis.ensureRange=${ensure};`,t.context);
    const store=t.app[placeholderStore];
    store.rows=t.store(5);store.total=5;store.signature='s';
    assert.equal(await t.context.ensureRange(0,5),true,table);
    assert.deepEqual(plm(fresh),expected,table+': beklemeden sonra ek gecikme olmadan eşit');
  }
});

test('Siparişler: pencereli yol ve ertelenmiş tam satır yüklemesi çizim olmadan aynı PLM alanlarına varır',async()=>{
  const early=await earlyLegacyFlow(),expected=plm(early.app.state.cp.rows);
  const t=createApp(),fresh=cpData();
  t.windowed.orders=true;
  t.app.renderOrders();
  t.app.ordersRM.rows=t.store(5);t.app.ordersRMPlace(0,fresh);
  await settle();
  assert.deepEqual(plm(fresh),expected);
  assert.ok(!t.draws.includes('orders-legacy'));
  // Sütun paneli / seçimli dışa aktarım tam satırları çizim olmadan yükler (deferRender).
  const full=cpData();t.draws.length=0;
  t.app.state.orders={rows:full};t.dataChanged('orders-projection-loaded');
  assert.deepEqual(plm(full),expected,'yükleme anında, eşzamanlı');
  assert.deepEqual(JSON.parse(JSON.stringify(t.draws)),[],'eşitleme çizim tetiklemedi');
});

test('girdiler değişmediyse tam satır taraması ve özet hesabı yinelenmez; kaynak, önbellek veya dil değişince yinelenir',async()=>{
  const {api,window,counter,calls}=createModule();
  let scanned=0;
  const tracked=rows=>rows.map(row=>new Proxy(row,{get(target,key){if(key==='PLM ID')scanned+=1;return target[key];}}));
  const cp=tracked(cpData()),orders=tracked(cpData());
  await api.sync({cpRows:cp,ordersRows:orders});
  assert.equal(calls.length,1);
  assert.equal(cp[0]['Artwork Detail'],'Ön: 1 | Toplam: 1');
  scanned=0;counter.summary=0;
  for(let i=0;i<5;i++)await api.sync({cpRows:cp,ordersRows:orders});
  assert.equal(scanned,0,'aynı kaynak + aynı önbellek: satır okunmaz');
  assert.equal(counter.summary,0);
  assert.equal(calls.length,1);
  assert.deepEqual([...api.ids()].sort(),['201','202','203','204']);
  assert.equal(scanned,0,'model listesi de yeniden taranmaz');

  // Özet model başına bir kez kurulur (aynı model çok satırda tekrarlar).
  const replaced=tracked(cpData());
  await api.sync({cpRows:replaced,ordersRows:orders});
  assert.equal(replaced[4]['Fabric (PLM)'],'Orme,180 gsm,100% Cotton','yeni satır dizisi eşitlendi');
  assert.ok(counter.summary>0&&counter.summary<=3,`özet model başına: ${counter.summary}`);

  window.document.documentElement.lang='en';
  await api.sync({cpRows:replaced,ordersRows:orders});
  assert.equal(replaced[1]['Artwork Detail'],'No print','dil açık girdidir');
  assert.equal(orders[1]['Artwork Detail'],'No print');

  scanned=0;
  await api.refresh();
  assert.ok(scanned>0,'önbellek yenilenince satırlar yeniden eşitlenir');
});

test('yerleşen pencere satırları: bilinen model okuma beklemez, bilinmeyen model okunur ve satır dışı kaynaklar korunur',async()=>{
  const {api,calls}=createModule();
  let repaints=0;
  const store=Array.from({length:4},(_,i)=>({_rmPending:true,_rmIndex:i}));
  const first=[{_id:1,'PLM ID':'201'}];
  store[0]=first[0];
  await api.sync({cpRows:store,ordersRows:[],repaint:()=>{repaints+=1;},rows:first});
  assert.equal(first[0]['Fabric (PLM)'],'Orme,180 gsm,100% Cotton');
  assert.equal(repaints,1);
  const next=[{_id:2,'PLM ID':'201'},{_id:3,'PLM ID':'204'}];
  store[1]=next[0];store[2]=next[1];calls.length=0;repaints=0;
  const pending=api.sync({cpRows:store,ordersRows:[],rows:next});
  assert.equal(next[0]['Artwork Detail'],'Ön: 1 | Toplam: 1','önbellekteki model eşzamanlı');
  assert.equal(next[1]['Artwork Detail'],undefined);
  await pending;await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[['204']],'yalnız eksik model okunur');
  assert.equal(next[1]['Artwork Detail'],'Arka: 1 | Toplam: 1');
  assert.equal(repaints,1);
});
