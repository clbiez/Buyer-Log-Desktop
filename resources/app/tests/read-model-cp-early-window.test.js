'use strict';
/* Akış G (2026-12-06): açılışta erken CP tıklaması — "erken pencere".
   Tam CP satırları henüz yüklenmemişken (eski yolun da çizecek bir şeyi yokken) pencereli sorgu eski
   yükleme ile PARALEL istenir; sunucu hesaplanmış sütunları sıcaksa (oturum açılışı ön ısıtması) yanıt
   yüklemeden önce gelir ve ilk satırlar pencereden çizilir. Korunan sözleşmeler:
   - İlk çizim soğuk hesabı BEKLEMEZ: eski yol aynen sürer; önce hangisi hazırsa o çizer (#1078 satır yaması).
   - Görsel kaydı çizimden ÖNCE uygulanır (2026-10-12): pencere satırlarının kapsamlı kaydı yanıtla gelir;
     kayıt yoksa erken pencere çizilmez (eski yol).
   - Tam satırlar yüklüyse davranış bugünküyle aynıdır (sorgu yok, eski yol). */
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http');
const express=require('express');
const {extractFunction}=require('./helpers/app-main-functions');
const registerRoutes=require('../server/lib/read-model/cp-computed-routes');
const SOURCE=fs.readFileSync(path.join(__dirname,'..','public','app-main.js'),'utf8');

// ── Sunucu: pencere yanıtına kapsamlı görsel kaydı ────────────────────────────────────────────
async function withServer(deps,run){
  const app=express();
  registerRoutes(app,{userAccess:{sessionProfile:()=>({id:'u1',enabled:true,status:'ACTIVE'}),hasArea:()=>true},apiError:(res,err)=>res.status(500).json({ok:false,error:String(err&&err.message||err)}),...deps});
  const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const post=async(url,body)=>{const response=await fetch(`http://127.0.0.1:${server.address().port}${url}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:response.status,body:await response.json()};};
  try{return await run(post);}finally{await new Promise(resolve=>server.close(resolve));}
}
const ROWS=[{_id:1,'PLM ID':'1001','C.Code':'R1','Order Code':'A'},{_id:2,'PLM ID':'1002','C.Code':'B2','Order Code':'B'}];
const fakeService=seen=>({
  query:async(req,body)=>{seen.push(body);return {generation:'g1',timing:{},result:{total:2,offset:0,ids:[1,2],rows:ROWS.map(row=>({...row})),computed:[null,null]}};},
  facets:async(req,body)=>{seen.push(body);return {generation:'g1',timing:{},result:{total:2}};},
});

test('window response carries the image registry scoped to its own rows only when asked; the flag never reaches the strict query validator',async()=>{
  const seen=[];
  const parse=require('../server/lib/parse');
  const inScope=parse.plmColourImageKey(parse.normalizePlmImageId('1001'),parse.normalizeCpImageColourCode('R1'));
  const outOfScope=parse.plmColourImageKey(parse.normalizePlmImageId('9999'),parse.normalizeCpImageColourCode('R1'));
  assert.ok(inScope&&outOfScope&&inScope!==outOfScope);
  const imagemap={[inScope]:'ref-in-scope',[`${inScope}|name:kirmizi`]:'ref-named',[outOfScope]:'ref-other-user'};
  await withServer({cpComputedService:fakeService(seen),loadCpImagemap:()=>imagemap},async post=>{
    const asked=await post('/api/read-model/cp/query',{version:1,lang:'tr',imageRegistry:true,query:{version:1}});
    assert.equal(asked.status,200);
    const registry=asked.body.result.imageRegistry;
    assert.equal(registry.ok,true);
    assert.deepEqual(registry.imagemap,{[inScope]:'ref-in-scope',[`${inScope}|name:kirmizi`]:'ref-named'},'yalnız dönen satırların kayıtları; başka kapsamın görseli sızmaz');
    assert.ok(registry.scopeKeys.includes(inScope)&&!registry.scopeKeys.includes(outOfScope));
    assert.deepEqual(seen[0],{version:1,lang:'tr',query:{version:1}},'bayrak servis doğrulayıcısına gitmez');
    const plain=await post('/api/read-model/cp/query',{version:1,lang:'tr',query:{version:1}});
    assert.equal(plain.status,200);assert.equal('imageRegistry' in plain.body.result,false,'istenmeden eklenmez');
    const facets=await post('/api/read-model/cp/facets',{version:1,lang:'tr',imageRegistry:true,facets:{version:1}});
    assert.equal(facets.status,200);assert.deepEqual(seen[2],{version:1,lang:'tr',imageRegistry:true,facets:{version:1}},'sayaç isteğinde bayrak ayıklanmaz: katı doğrulayıcı reddeder');
  });
});

test('window image registry fails closed: a registry that cannot be read fails the request instead of returning rows without it',async()=>{
  await withServer({cpComputedService:fakeService([]),loadCpImagemap:()=>{throw new Error('overrides unreadable');}},async post=>{
    const out=await post('/api/read-model/cp/query',{version:1,lang:'tr',imageRegistry:true,query:{version:1}});
    assert.notEqual(out.status,200);assert.equal(out.body.ok,false);
  });
  await withServer({cpComputedService:fakeService([])},async post=>{
    const out=await post('/api/read-model/cp/query',{version:1,lang:'tr',imageRegistry:true,query:{version:1}});
    assert.notEqual(out.status,200,'kayıt kaynağı bağlı değilse satır dönmez');
  });
});

// ── İstemci: erken pencere ────────────────────────────────────────────────────────────────────
function client({cp=null,computedEnabled=true,startupReady=true}={}){
  const calls={posts:[],renders:0,deferred:[],order:[],marks:[]};
  let settle=null;
  const ctx=vm.createContext({window:{BLPerf:{mark:(name,detail)=>calls.marks.push([name,detail]),record(){}},BLModulePreparation:{setStatus(){}},dispatchEvent(){}},CustomEvent:function(){},
    document:{getElementById:()=>null},performance:{now:()=>0},console,Promise,
    applyCoreAutoFilterState(){},cpReadModelSpec:()=>({ok:true,columns:[]}),cpRMSignature:()=>JSON.stringify([ctx.cpRM.epoch,'tr','view']),renderCorePageLoadingState(){},cpRMQueryBody:()=>({}),cpPlmDetailsSync(){calls.plmSync=(calls.plmSync||0)+1;},
    currentActiveTab:()=>'cp',renderCP(){calls.renders++;},cpComputedEnabled:()=>computedEnabled,_deferredTabRenders:{add:tab=>calls.deferred.push(tab)},
    cpRMPost(url,field,body){calls.posts.push([url,field]);return new Promise((resolve,reject)=>{settle={resolve,reject};});},
    cpRMResetStore(signature){ctx.cpRM.rows=[];ctx.cpRM.signature=signature;},cpRMPlace(){},cpRMRequestFacets(){calls.facets=(calls.facets||0)+1;},cpRecordRowsVisible(){},
    cpRMDecorate(rows,computed,registry){calls.order.push(registry?'decorate+registry':'decorate');return rows;},
    cpRMPaintTable(){calls.order.push('paint');},
    // Satır sabitleme: pin listesi boş (pinli satırlar row-pins-table-plan testinde).
    rowPinQueryKeys:()=>[],cpRMPinnedFrom:()=>null});
  vm.runInContext(`var state={cp:${cp?'{rows:[]}':'null'}};var cpRM={seq:0,facetsSeq:0,epoch:0,legacyReason:'',signature:'',rows:null,unsupportedSignature:'',early:null,earlyResult:null,flight:null,windows:new Set()};
    var cpComputed={readyOnce:false};var primaryScreenReadySignaled=${startupReady};const CP_RM_WINDOW=200;
    ${extractFunction(SOURCE,'cpRMEarlyWindow')};${extractFunction(SOURCE,'renderCPFromReadModel')};
    globalThis.render=renderCPFromReadModel;globalThis.s={state,cpRM,cpComputed};`,ctx);
  return {ctx,calls,resolve:value=>settle.resolve(value),reject:error=>settle.reject(error),tick:()=>new Promise(resolve=>setImmediate(resolve))};
}
const payload=(extra={})=>({generation:'g1',timing:{},result:{total:1,offset:0,rows:[{_id:1}],computed:[null],imageRegistry:{ok:true,imagemap:{},scopeKeys:[]},...extra}});

test('full rows already loaded: unchanged — legacy path, no query waits on the cold computed host',()=>{
  const {ctx,calls}=client({cp:true});
  assert.equal(ctx.render(),false);assert.equal(ctx.s.cpRM.legacyReason,'computed-warming');assert.equal(calls.posts.length,0);
});

test('computed columns switched off (preference or fallback flag): no early window — the session stays on the legacy path exactly as before',()=>{
  const {ctx,calls}=client({computedEnabled:false});
  assert.equal(ctx.render(),false);assert.equal(ctx.s.cpRM.legacyReason,'computed-warming');
  assert.equal(calls.posts.length,0,'sunucu hesaplanmış sütunları kapalıyken pencereli yola geçilmez');
});

test('startup with CP as the opening screen: no early window before the primary screen is ready — the startup gate keeps its legacy first paint',()=>{
  const {ctx,calls}=client({startupReady:false});
  assert.equal(ctx.render(),false);assert.equal(ctx.s.cpRM.legacyReason,'computed-warming');
  assert.equal(calls.posts.length,0,'açılış kapısı (waitForStartupPrimaryScreen) bugünkü yolu izler');
});

test('early window: the legacy load is not blocked; one parallel window query; a warm server paints from the window with the registry applied before paint',async()=>{
  const {ctx,calls,resolve,tick}=client();
  assert.equal(ctx.render(),false,'eski yol aynen sürer: ilk çizim soğuk hesabı beklemez');
  assert.equal(ctx.s.cpRM.legacyReason,'computed-warming');
  assert.equal(ctx.render(),false);
  assert.equal(calls.posts.length,1,'aynı görünüm için tek erken sorgu (yinelenen renderCP yeni istek açmaz)');
  resolve(payload());await tick();
  assert.equal(ctx.s.cpComputed.readyOnce,true,'yanıt geldi: sunucu barındırıcısı sıcak');
  assert.equal(calls.renders,1,'tablo yeniden çizilir');
  assert.equal(ctx.render(),true,'pencereli yol');await tick();
  assert.equal(calls.posts.length,1,'erken yanıt yeniden kullanılır; ikinci sorgu yok');
  assert.deepEqual(calls.order,['decorate+registry','paint'],'görsel kaydı çizimden önce uygulanır');
  assert.equal(ctx.s.cpRM.early,null,'erken yanıt bir kez tüketilir');
  assert.equal(calls.facets||0,0,'erken pencere sayaç istemez: sayaçlar tam satırlar gelince tazeleme sorgusuyla istenir (harita/hazırlık işleri gecikmez)');
  // Tam satırlar geldi (veri olayı imzayı geçersiz kılar): aynı pencere yeni sorgu BEKLENMEDEN tam satır nesneleriyle
  // (düzenlenebilir) hemen yeniden çizilir; tazeleme sorgusu her zamanki gibi ardından gider.
  vm.runInContext("state.cp={rows:[]};cpRM.signature='';cpRM.epoch++;",ctx);
  assert.equal(ctx.render(),true);
  assert.deepEqual(calls.order,['decorate+registry','paint','decorate+registry','paint'],'yeniden bağlama eşzamanlı (sorgu yanıtı beklenmez)');
  assert.equal(calls.posts.length,2,'tazeleme sorgusu yine gider');
  assert.equal(ctx.render(),true);assert.equal(calls.posts.length,2,'aynı görünümün sorgusu yoldayken yinelenen çizim çağrısı yeni istek açmaz');
  assert.equal(calls.order.length,4,'yoldaki sorgu beklenirken yeniden bağlama/çizim de yinelenmez');
  assert.equal(ctx.s.cpRM.earlyResult,null,'yeniden bağlama bir kez');
  assert.equal(calls.plmSync,1,'eski yolun yükleme sonu çizimindeki PLM ayrıntı eşitlemesi aynı anda çalışır');
  resolve(payload());await tick();
  assert.equal(calls.facets,1,'tazeleme yanıtı sayaçları ister');
  assert.equal(ctx.s.cpRM.flight,null,'yanıt gelince yoldaki sorgu kaydı kalkar');
});

test('early window loses the race: full rows arrive first → response is ignored and the legacy table opens as before',async()=>{
  const {ctx,calls,resolve,tick}=client();
  ctx.render();
  vm.runInContext('state.cp={rows:[]};',ctx);
  resolve(payload());await tick();
  assert.equal(ctx.s.cpComputed.readyOnce,false);assert.equal(calls.renders,0);
  assert.equal(ctx.render(),false);assert.equal(ctx.s.cpRM.legacyReason,'computed-warming');assert.equal(calls.order.length,0);
});

test('early window fails closed: no registry in the response, a stale epoch or an error leaves the legacy path untouched',async()=>{
  let harness=client();
  harness.ctx.render();harness.resolve(payload({imageRegistry:undefined}));await harness.tick();
  assert.equal(harness.ctx.s.cpComputed.readyOnce,false,'kayıtsız yanıtla çizilmez');assert.equal(harness.calls.renders,0);
  harness.ctx.render();assert.equal(harness.calls.posts.length,1,'aynı görünüm için yeniden denenmez');

  harness=client();
  harness.ctx.render();harness.ctx.s.cpRM.epoch++;harness.resolve(payload());await harness.tick();
  assert.equal(harness.ctx.s.cpComputed.readyOnce,false,'veri değişti: bayat erken yanıt kullanılmaz');assert.equal(harness.calls.renders,0);

  harness=client();
  harness.ctx.render();harness.reject(Object.assign(new Error('busy'),{status:503}));await harness.tick();
  assert.equal(harness.ctx.s.cpComputed.readyOnce,false);assert.equal(harness.calls.renders,0);
  assert.equal(harness.ctx.render(),false,'hata kullanıcıya gösterilmez; eski yol sürer');
});

test('window queries ask for the row-scoped image registry only while full rows are missing; fresh rows get it before they are placed',async()=>{
  const sent=[];
  const ctx=vm.createContext({cpRMEnvelope:async(field,body)=>({version:1,lang:'tr',[field]:body}),cpRMRequest:(url,envelope)=>{sent.push(envelope);return Promise.resolve({});}});
  vm.runInContext(`var state={cp:null};${extractFunction(SOURCE,'cpRMPost')};globalThis.post=cpRMPost;globalThis.state=state;`,ctx);
  await ctx.post('/q','query',{offset:0});
  await ctx.post('/q','query',{offset:0,fields:['_id']});
  await ctx.post('/f','facets',{});
  vm.runInContext('state.cp={rows:[]};',ctx);
  await ctx.post('/q','query',{offset:0});
  assert.deepEqual(sent.map(envelope=>envelope.imageRegistry===true),[true,false,false,false],'yalnız tam satırlar yokken, satır pencere isteğinde');

  const decorate=extractFunction(SOURCE,'cpRMDecorate');
  assert.match(decorate,/function cpRMDecorate\(serverRows,computed,registry\)/);
  assert.match(decorate,/if\(registry&&!state\.cp\)applyCpStartupImageRegistry\(registry,rows\);/,'yalnız tam satırlar yokken, yalnız yeni (tam satıra bağlanmamış) pencere satırlarına');
  // Pencere satırlarını yerleştiren her çağrı (ilk pencere, kaydırma penceresi, toplu doldurma) kaydı iletir.
  assert.equal(SOURCE.split('cpRMDecorate(result.rows||[],result.computed,result.imageRegistry)').length-1,3);
  // Sabitlenen satırlar da aynı yanıtın kaydıyla süslenir.
  assert.equal(SOURCE.split('cpRMDecorate(pinned.rows,pinned.computed,result.imageRegistry)').length-1,1);
  assert.equal(SOURCE.split('cpRMDecorate(').length-1,6,'kayıtsız çağrı yok (3 çağrı + erken pencere yeniden bağlama + sabitlenenler + tanım)');
});

// ── Erken pencere satırlarında kilit ipucu (koordinatör ek işi, 2026-12-06) ───────────────────────
/* Erken pencere satırları tam satırlar bağlanana kadar salt-okunurdur; neden yetki değil yüklemedir. Boş hücrenin
   kilit ipucu bu yüzden "yalnız görüntüleme yetkiniz var" DEMEZ. Gerçekten yetkisiz satırın metni değişmez. */
function lockTip({row,cp=null,lang='tr',text='—',sharedField=false}){
  const cell=extractFunction(SOURCE,'cellHtml');
  const line=cell.split('\n').find(candidate=>candidate.trim().startsWith('const tip = '));
  assert.ok(line,'viewOnly ipucu satırı');
  const ctx=vm.createContext({r:row,state:{cp},appLang:lang,text,sharedField,L:tr=>'DICT:'+tr});
  // İpucu metnini seçen kural cellHtml dışındaki cpRowLockTip'tedir; gerçek kaynak aynı bağlamda çalışır.
  return vm.runInContext(`${extractFunction(SOURCE,'cpRowLockTip')};${line.trim()};tip`,ctx);
}
test('lock tooltip: early-window rows say data is loading (TR/EN at render time); rows the user really cannot edit keep the permission text',()=>{
  const early={_canEdit:false,_rmAwaitingRows:true},denied={_canEdit:false};
  assert.equal(lockTip({row:early}),'Veriler yükleniyor; düzenleme birazdan açılacak.');
  assert.equal(lockTip({row:early,lang:'en'}),'Data is still loading; editing will be available shortly.');
  assert.equal(lockTip({row:denied}),'DICT:Bu sipariş için yalnız görüntüleme yetkiniz var.','yetkisiz satırın metni değişmez');
  assert.equal(lockTip({row:early,cp:{rows:[]}}),'DICT:Bu sipariş için yalnız görüntüleme yetkiniz var.','tam satırlar geldikten sonra erken metin kalmaz: eski kural');
  assert.equal(lockTip({row:early,text:'29.12.26'}),'29.12.26','dolu hücrede ipucu değerin kendisidir (değişmedi)');
  assert.equal(lockTip({row:{...early,_canEditShared:false},sharedField:true,cp:{rows:[]}}),'Paylaşılan alanları yalnız sipariş sahibi değiştirebilir.','paylaşılan alan metni değişmedi');
});
test('only window rows painted without full rows are marked as awaiting them; rows bound to full rows never carry the mark',()=>{
  const run=cp=>{
    const full={_id:1};
    const ctx=vm.createContext({cpRMFullRow:raw=>cp&&raw._id===1?full:null,applyCpComputedRow(){},reviveServerDates(){},applyCpStartupImageRegistry(){},applyLicensorRulesToLoadedRows(){},
      recalcSuppFobForRow(){},applyFormulas(){},ensurePlmSampleAccessors(){},window:{}});
    vm.runInContext(`var state={cp:${cp?'{rows:[]}':'null'}};${extractFunction(SOURCE,'cpRMDecorate')};globalThis.out=cpRMDecorate([{_id:1},{_id:2}],[null,null],null);`,ctx);
    return ctx.out;
  };
  // vm bağlamının dizisi ana bağlam dizisine kopyalanır (deepEqual prototipi de karşılaştırır).
  assert.deepEqual([...run(false)].map(row=>row._rmAwaitingRows===true),[true,true],'tam satırlar yokken pencere satırları işaretlenir');
  const bound=run(true);
  assert.equal('_rmAwaitingRows' in bound[0],false,'tam satır nesnesine işaret yazılmaz (iş verisi değişmez)');
  assert.equal('_rmAwaitingRows' in bound[1],false,'tam satırlar yüklüyken bağlanamayan satır da işaretlenmez: eski kural');
});
