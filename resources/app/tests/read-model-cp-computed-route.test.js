'use strict';
/* WS5 (#1078): CP hesaplanmış sütun servisi ve POST /api/read-model/cp/computed
   sözleşmesi — CP alan yetkisi, kapsam yalıtımı (kapsam dışı satır yanıta girmez),
   önbelleğin kullanıcılar arasında paylaşılmaması, bağlam/dil/gün ile önbellek,
   boş ve dolu delta, bayat nesil yeniden denemesi,
   gövde doğrulaması ve gerçek compute-pool işçisinde uçtan uca görev. */
const test=require('node:test'),assert=require('node:assert/strict');
const zlib=require('node:zlib'),crypto=require('node:crypto');
const express=require('express');
const tasks=require('../server/lib/compute-tasks'),access=require('../server/lib/compute-access');
const worker=require('../server/lib/read-model/read-model-worker');
const engine=require('../server/lib/read-model/query-engine');
const task=require('../server/lib/read-model/cp-computed-task');
const {createCpComputedService,validateRequest}=require('../server/lib/read-model/cp-computed-service');
const {createContextLoader}=require('../server/lib/read-model/overview-model-service');
const registerRoutes=require('../server/lib/read-model/cp-computed-routes');
const Rules=require('../public/cp-rules-engine');

function source(){
  const rows=Array.from({length:60},(_,i)=>({ocode:9000+i,model:'Model '+i,ccode:'R'+(i%3),colour:'Red',buyer:i%2?'Buyer A':'Buyer B',merch:'M',ageGroup:'A',buyerGrup:i%3?'G1':'G2',
    license:['Disney','Marvel'][i%2],manufacturer:'Demo '+(i%4),season:['S6','W6','S7'][i%3],countryRaw:i%5?'TURKIYE':'EGYPT',qty:100+i*90,kalan:i%7?10+i:0,fob:5+i,
    ex:new Date(2026,i%12,3),retail:new Date(2027,6,1),mb:new Date(2027,8,1)}));
  return {loadedAt:'r1',asasOrders:rows,asasOrdersByTarget:{cp:rows,orders:rows},antrepoMap:{},lflRows:[]};
}
function projection(user){
  const src=source();
  const ctx=access.createAccessContext({userId:user.id,systemRole:user.all?'moderator':'buyer',manageAll:user.all,viewScope:{all:user.all,mode:user.all?'ALL':'CUSTOM',buyers:['Buyer A']},
    editScopes:{buyers:['Buyer A']},authority:Object.fromEntries(src.asasOrders.map(row=>[row.ocode,[row]])),profiles:[]});
  const rows=tasks.buildProjections(src,{modules:['cp'],overrides:{},horizons:{},access:ctx}).cp.rows;
  const buffer=zlib.gzipSync(Buffer.from(tasks.serialize({rows},'projection')));
  return {rows,buffer,checksum:crypto.createHash('sha256').update(buffer).digest('hex')};
}
const users={
  moderator:{id:'moderator',all:true,areas:['cp','orders','overview'],status:'ACTIVE',enabled:true},
  buyerA:{id:'buyerA',all:false,areas:['cp','overview'],status:'ACTIVE',enabled:true},
  overviewOnly:{id:'overviewOnly',all:true,areas:['overview'],status:'ACTIVE',enabled:true},
};
let harnessId=0;
function harness({day='2026-11-20',realGuard=false}={}){
  const state={generation:`g${++harnessId}-${process.pid}`,stale:0,revoked:new Set(),extraRules:[],contextRevision:'c1',day,contextHash:'h1',mutate:null};
  const guard={capture(req,area){
    const profile=req.currentUser;
    if(!profile.areas.includes(area))throw Object.assign(Error('Bu alana erişim yetkiniz yok. / You do not have access to this area.'),{code:'AREA_FORBIDDEN',statusCode:403,errorEn:'You do not have access to this area.'});
    const check=()=>{if(state.revoked.has(profile.id))throw Object.assign(Error('stale / stale'),{code:'COMPUTE_STALE_GENERATION',statusCode:409});};
    // compute-read-guard ile aynı biçim: veri sürümü (contextHash/sourceToken) her yazmada değişir.
    if(realGuard){const initial={userId:profile.id,contextHash:state.contextHash,accessHash:profile.all?'all':'scoped',sourceToken:state.generation};return {profile,key:JSON.stringify(initial),...initial,assertResponse:check};}
    return {profile,key:JSON.stringify({userId:profile.id,scope:profile.all?'all':'scoped'}),assertResponse:check};
  }};
  const loadProjection=async req=>{
    if(state.stale>0){state.stale--;throw Object.assign(Error('stale'),{code:'COMPUTE_STALE_GENERATION',statusCode:409});}
    if(!req.currentUser.areas.includes('cp'))throw Object.assign(Error('forbidden'),{code:'AREA_FORBIDDEN',statusCode:403});
    let built=projection(req.currentUser);
    if(state.mutate){const rows=structuredClone(built.rows);state.mutate(rows);const buffer=zlib.gzipSync(Buffer.from(tasks.serialize({rows},'projection')));built={rows,buffer,checksum:crypto.createHash('sha256').update(buffer).digest('hex')};}
    return {value:{buffer:built.buffer,uncompressedBytes:built.buffer.length*10},manifest:{activeGeneration:state.generation,modules:{cp:{checksum:built.checksum}}},assertResponse(){},release(){}};
  };
  const loadContext=createContextLoader({
    // 2026-11-21: yerleşik kural yok; eski tanımlar kullanıcı kuralı olarak kurulur.
    preferences:{load:()=>({entries:{...Object.fromEntries(Object.entries(require('./fixtures/legacy-builtin-rules').storeEntries({extraPriority:state.extraRules})).map(([k,v])=>[k,{value:v}])),
      'lcw.cp.assistant.v1':{value:JSON.stringify({settings:{targetType:'retail'}})}}})},
    roleEntries:()=>({}),managedRules:()=>null,transitRules:()=>[{id:'t',seasons:[],countries:[],delType:'',days:30}],
    revision:()=>state.contextRevision});
  const allOrders=new Map(source().asasOrders.map(row=>[row.ocode,row]));
  const calls=[];
  const runCompute=async(name,payload,options)=>{
    assert.equal(name,'read-model-cp-computed');
    const call={buffer:Boolean(payload.dataset&&payload.dataset.buffer),since:payload.since,options,warmOnly:Boolean(payload.warmOnly)};calls.push(call);
    const value=await task.execute(structuredClone(payload),{cache:worker.cache,engine});
    // #1078 satır yaması: sıcak tahminli deneme soğuk hesap gerekiyorsa hesap yapmadan `cold` döner (bkz. computing()).
    call.cold=Boolean(value&&value.cold);
    return {value,release(){}};
  };
  const service=createCpComputedService({guard,loadProjection,runCompute,loadContext,today:()=>state.day});
  return {state,service,calls,allOrders};
}
const req=user=>({currentUser:user});
const columns=out=>JSON.parse(out.body);
// Hesap yapan işçi işleri: sıcak tahminli `cold` yoklaması (hesapsız) sayılmaz.
const computing=calls=>calls.filter(call=>!call.cold);

test('request validation: version, lang, since token and unknown keys',()=>{
  for(const bad of [null,[],{},{version:2},{version:1,lang:'de'},{version:1,since:5},{version:1,since:'x'.repeat(65)},{version:1,since:'a b'},{version:1,rows:[]}])
    assert.throws(()=>validateRequest(bad),error=>error.code==='READ_MODEL_QUERY_INVALID'&&error.statusCode===400,JSON.stringify(bad));
  assert.deepEqual(validateRequest({version:1}),{lang:'tr',since:null});
  assert.deepEqual(validateRequest({version:1,lang:'en',since:'abc_-9'}),{lang:'en',since:'abc_-9'});
  // 2026-12: checklist kaldırıldı; bekleyen cevap katmanı (answers) artık bilinmeyen anahtardır.
  for(const answers of [{},{'a::y':{state:'open'}}])
    assert.throws(()=>validateRequest({version:1,answers}),error=>error.code==='READ_MODEL_QUERY_INVALID'&&error.statusCode===400,JSON.stringify(answers));
});

test('authorization: CP area is required; scoped user gets only rows in scope; cache never crosses users',async()=>{
  worker.cache.clear();task.clearHosts();
  const {service}=harness();
  await assert.rejects(service.computed(req(users.overviewOnly),{version:1}),error=>error.statusCode===403&&error.code==='AREA_FORBIDDEN');
  const all=columns(await service.computed(req(users.moderator),{version:1}));
  const scoped=columns(await service.computed(req(users.buyerA),{version:1}));
  const allIds=new Set(all.rows.map(row=>row[0])),scopedIds=scoped.rows.map(row=>row[0]);
  const inScope=new Set(projection(users.buyerA).rows.map(row=>String(row._id)));
  assert.equal(all.total,projection(users.moderator).rows.length);assert.equal(scoped.total,inScope.size);
  assert.ok(scoped.total>0&&scoped.total<all.total,'kapsam daraltıldı');
  assert.ok(scopedIds.every(id=>inScope.has(id)&&allIds.has(id)),'kapsam dışı satır yanıta girmedi');
  assert.deepEqual(scoped.fields,task.FIELDS);
  // Satır demeti (8 alan): öncelik kodu dolu, etiket dizileri var.
  assert.deepEqual(task.FIELDS,['id','priority','calculationStatus','trackingTags','priorityTags','actionReasons','signals','basePriority']);
  assert.ok(all.rows.every(row=>row.length===task.FIELDS.length&&typeof row[1]==='string'&&row[1]&&Array.isArray(row[3])&&Array.isArray(row[4])));
});

test('cache and delta: same request hits; language, context revision and day miss; unchanged since is an empty delta without the worker',async()=>{
  worker.cache.clear();task.clearHosts();
  const {service,state,calls}=harness();
  const first=await service.computed(req(users.moderator),{version:1});
  assert.equal(first.cached,false);assert.equal(calls.length,2,'ilk istek veri kümesini bir kez gönderdi (eksik → yeniden)');
  assert.equal(calls[0].buffer,false);assert.equal(calls[1].buffer,true);
  const head=columns(first);
  assert.equal((await service.computed(req(users.moderator),{version:1})).cached,true);
  const empty=await service.computed(req(users.moderator),{version:1,since:head.token});
  assert.equal(calls.length,2,'değişmeyen bağlamda işçiye gidilmedi');
  assert.deepEqual(columns(empty).rows,[]);assert.equal(columns(empty).delta,true);
  // Dil: barındırıcı dile bağlıdır (ayrı önbellek ve barındırıcı).
  const en=columns(await service.computed(req(users.moderator),{version:1,lang:'en'}));
  assert.equal(en.lang,'en');assert.equal(computing(calls).length,3);
  assert.equal(calls.at(-2).cold,true,'yeni dil = yeni barındırıcı: sıcak yoklama hesapsız döndü');assert.equal(calls.at(-1).warmOnly,false);
  assert.deepEqual(en.rows.map(row=>row[0]),head.rows.map(row=>row[0]));
  // Gün değişimi: kararlar yerel güne bağlıdır.
  state.day='2026-11-21';
  assert.equal((await service.computed(req(users.moderator),{version:1})).cached,false);
  assert.equal(computing(calls).length,4);
  // Kişisel öncelik kuralı (barındırıcı girdisi) değişince eski token'a delta verilmez:
  // yeni barındırıcı tam yanıt döner ve kural sonucu satıra yansır. (Veri değişiminde
  // yalnız etkilenen satırların deltası: 'an edit …' testi.)
  const latest=columns(await service.computed(req(users.moderator),{version:1}));
  const pick=latest.rows.find(row=>row[1]!=='CRITICAL');
  assert.ok(pick,'CRITICAL olmayan satır var');
  const target=projection(users.moderator).rows.find(row=>String(row._id)===pick[0]);
  state.extraRules=[Rules.normalizeRule({id:'one-order',kind:'priority',target:'CRITICAL',name:'Tek sipariş',conditions:[{field:'Order Code',operator:'eq',value:String(target['Order Code'])}]})];
  const body=columns(await service.computed(req(users.moderator),{version:1,since:latest.token}));
  assert.equal(body.delta,false,'kural değişikliği eski geçmişe delta üretmez');assert.equal(body.rows.length,body.total);
  assert.equal(body.rows.find(row=>row[0]===String(target._id))[1],'CRITICAL','kural sonucu satırda');
  const before=new Map(latest.rows.map(row=>[row[0],row[1]])),orderOf=new Map(projection(users.moderator).rows.map(row=>[String(row._id),String(row['Order Code'])]));
  const raised=body.rows.filter(row=>row[1]!==before.get(row[0]));
  assert.ok(raised.length>=1&&raised.every(row=>orderOf.get(row[0])===String(target['Order Code'])),'kural yalnız hedef siparişi etkiler');
  // Bilinmeyen token: tam yanıt.
  state.contextRevision='c3';
  const full=columns(await service.computed(req(users.moderator),{version:1,since:'unknown-token'}));
  assert.equal(full.delta,false);assert.equal(full.rows.length,full.total);
});

test('stale generation during the read is a 409 that the route retries; body, size and area errors',async()=>{
  worker.cache.clear();task.clearHosts();
  const {service,state}=harness();
  const app=express();
  const userAccess={sessionProfile:r=>r.currentUser,hasArea:(u,a)=>u.areas.includes(a)};
  app.use((r,_res,next)=>{r.currentUser=users[r.get('x-user')];next();});
  registerRoutes(app,{userAccess,apiError:(res,err)=>res.status(500).json({ok:false,code:err.code}),cpComputedService:service,getComputeReadGuard:()=>null});
  const server=app.listen(0);
  try{
    const url=`http://127.0.0.1:${server.address().port}/api/read-model/cp/computed`;
    const post=(user,payload)=>fetch(url,{method:'POST',headers:{'content-type':'application/json','x-user':user},body:typeof payload==='string'?payload:JSON.stringify(payload)});
    state.stale=2;
    const ok=await post('moderator',{version:1});
    assert.equal(ok.status,200);
    const json=await ok.json();
    assert.equal(json.ok,true);assert.equal(json.version,1);assert.equal(json.columns.total,projection(users.moderator).rows.length);assert.equal(json.columns.rows.length,json.columns.total);
    state.stale=5;
    const stale=await post('moderator',{version:1});
    assert.equal(stale.status,409);assert.equal((await stale.json()).code,'COMPUTE_STALE_GENERATION');
    state.stale=0;
    assert.equal((await post('overviewOnly',{version:1})).status,403);
    assert.equal((await post('moderator','{bad')).status,400);
    assert.equal((await post('moderator',JSON.stringify({version:1,since:'x'.repeat(1100*1024)}))).status,413);
    const invalid=await post('moderator',{version:1,lang:'de'});
    assert.equal(invalid.status,400);assert.equal((await invalid.json()).code,'READ_MODEL_QUERY_INVALID');
    // Yetki okuma sırasında düşerse yanıt verilmez (409).
    state.revoked.add('moderator');
    assert.equal((await post('moderator',{version:1,lang:'en'})).status,409);
  }finally{server.close();}
});

test('real compute-pool worker: async task runs once, shares the dataset cache and reserves decision memory',async()=>{
  const {createComputePool}=require('../server/lib/compute-pool');
  const MiB=1024*1024;
  const pool=createComputePool({memoryBudgetBytes:1024*MiB,maxWorkers:1,workerFile:require.resolve('../server/lib/read-model/read-model-worker.js')});
  try{
    const {state}=harness();
    const estimates=[];
    const service=createCpComputedService({
      guard:{capture:r=>({profile:r.currentUser,key:'k-'+r.currentUser.id,assertResponse(){}})},
      loadProjection:async r=>{const built=projection(r.currentUser);return {value:{buffer:built.buffer,uncompressedBytes:built.buffer.length*10},manifest:{activeGeneration:state.generation,modules:{cp:{checksum:built.checksum}}},assertResponse(){},release(){}};},
      loadContext:()=>({key:'c1',value:{userId:'moderator',entries:{},managedRules:null,transitRules:[]}}),
      runCompute:(name,payload,options)=>{estimates.push(options.estimatedBytes);return pool.run(name,payload,options);},
      today:()=>state.day,
    });
    const out=await service.computed(req(users.moderator),{version:1});
    const body=columns(out);
    assert.equal(body.total,projection(users.moderator).rows.length);assert.equal(body.rows.length,body.total);
    // İlk iş sıcak yoklamadır (warmOnly: soğuk hesap yapamaz, karar payı istemez); veri kümesini yükleyip hesaplayan iş payı ayırır.
    assert.equal(estimates[0],96*MiB,'sıcak yoklama');
    assert.ok(estimates.length>=2&&estimates.slice(1).every(value=>value>96*MiB),'karar katmanı payı ayrıldı');
    // Önbellekteki veri kümesiyle ikinci hesap (bağlam değişti): veri kümesi yeniden gönderilmez.
    const second=await createCpComputedService({
      guard:{capture:r=>({profile:r.currentUser,key:'k-'+r.currentUser.id,assertResponse(){}})},
      loadProjection:async r=>{const built=projection(r.currentUser);return {value:{buffer:built.buffer,uncompressedBytes:built.buffer.length*10},manifest:{activeGeneration:state.generation,modules:{cp:{checksum:built.checksum}}},assertResponse(){},release(){}};},
      loadContext:()=>({key:'c2',value:{userId:'moderator',entries:{},managedRules:null,transitRules:[]}}),
      runCompute:(name,payload,options)=>{estimates.push(payload.dataset.buffer?'buffer':'cached');return pool.run(name,payload,options);},
      today:()=>state.day,
    }).computed(req(users.moderator),{version:1});
    assert.equal(estimates.at(-1),'cached');
    assert.equal(columns(second).total,body.total);
    // Sorgu görevi aynı işçide hâlâ çalışır (eşzamanlı dinleyici bu görevi yanıtlamaz).
    assert.deepEqual((await pool.run('health',{},{estimatedBytes:MiB,ownerKey:'read-model',generation:'1'})).value,{ok:true});
  }finally{await pool.close();}
});

test('an edit (new generation, new data version) keeps the decision host and recomputes only the affected rows (#1078 alt PR 3)',async()=>{
  worker.cache.clear();task.clearHosts();
  const {service,state,calls}=harness({realGuard:true});
  const first=await service.computed(req(users.moderator),{version:1});
  const coldLoad=calls.filter(call=>call.buffer).at(-1).options.estimatedBytes;
  assert.equal(first.timing.phases.incremental,undefined);
  const before=new Map(columns(first).rows.map(row=>[row[0],JSON.stringify(row)]));
  // Düzenleme: yeni projeksiyon nesli + guard veri sürümü değişir (override yazımı); bir satırın notu.
  state.generation+='-e1';state.contextHash='h2';state.mutate=rows=>{rows[5].Notes='düzenlendi';};
  const second=await service.computed(req(users.moderator),{version:1});
  assert.equal(second.cached,false);
  assert.ok(!(second.timing.phases.hostMs>0),'barındırıcı yeniden kurulmadı');
  // Sıcak barındırıcıda yeni nesil yüklemesi soğuk karar payını istemez (havuz boştaki işçiyi kapatmasın).
  const warmLoad=calls.filter(call=>call.buffer).at(-1).options.estimatedBytes;
  assert.ok(warmLoad<coldLoad,`sıcak tahmin ${warmLoad} < soğuk ${coldLoad}`);
  assert.equal(second.timing.phases.incremental.changed,1,JSON.stringify(second.timing.phases.incremental));
  assert.ok(second.timing.phases.incremental.targets<before.size,'yalnız etkilenen satırlar');
  // Eski neslin veri kümesi işçide birikmez (veri sürümü kapsamı açmaz; bellek bütçesi aşılıp işçi yeniden başlamaz).
  assert.equal(worker.cache.stats().entries,1,'aynı kullanıcı/yetki kapsamının eski nesli düştü');
  // Delta düzenlemeden sonra da çalışır (geçmiş eski satırları tutmaz; kimlik parmak izi yeter).
  const delta=columns(await service.computed(req(users.moderator),{version:1,since:columns(first).token}));
  assert.equal(delta.delta,true);assert.ok(delta.rows.length<before.size,`delta ${delta.rows.length}`); // not hesaplanmış sütunlara girmez: boş delta doğru
  // Tam hesapla aynı sonuç.
  worker.cache.clear();task.clearHosts();
  const fresh=harness({realGuard:true});fresh.state.mutate=state.mutate;
  const full=await fresh.service.computed(req(users.moderator),{version:1});
  assert.equal(full.timing.phases.incremental,undefined);
  assert.deepEqual(columns(second).rows,columns(full).rows);
  // Takvim/gün bağımlılığı (revision) ya da yetki kapsamı değişince barındırıcı paylaşılmaz.
  state.contextRevision='c2';state.generation+='-e2';
  const third=await service.computed(req(users.moderator),{version:1});
  assert.equal(third.timing.phases.incremental,undefined,'revision değişti → tam hesap');
  const scoped=await service.computed(req(users.buyerA),{version:1});
  assert.equal(scoped.timing.phases.incremental,undefined,'başka yetki kapsamı → ayrı barındırıcı');
});

test('client abort is not forwarded to the worker job (the pool would terminate the worker and drop the decision host); a closed request never starts one',async()=>{
  worker.cache.clear();task.clearHosts();
  const {service,calls}=harness();
  const live=new AbortController();
  const out=await service.computed(req(users.moderator),{version:1},{signal:live.signal});
  assert.equal(out.cached,false);
  assert.ok(calls.length>=1&&calls.every(call=>call.options.signal===undefined),'işçi işine iptal sinyali gitmedi');
  const closed=new AbortController();closed.abort();
  const before=calls.length;
  await assert.rejects(service.computed(req(users.moderator),{version:1,lang:'en'},{signal:closed.signal}),error=>error.code==='COMPUTE_ABORTED'&&error.statusCode===499);
  assert.equal(calls.length,before,'kapanmış istek işçiye verilmedi');
});
