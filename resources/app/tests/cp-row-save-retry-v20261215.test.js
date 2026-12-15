'use strict';
/* Saha 2026-12-15: sunucu 2 saat boyunca CP yazımlarını 503 ile düşürdü. İstemci başarısız satır kaydının
   birimini siliyor, değeri ekranda bırakıyor ve yalnız 3,5 sn'lik bir bildirim gösteriyordu; kullanıcı Ex-F.
   revizesini ekranında gördü, yeniden açılışta kayboldu. Sözleşme: geçici hata (ağ / 5xx / yazma kilidi meşgul)
   düzenlemeyi unutmaz; base korunur, kayıt bekleyen yazma olarak (kapanış uyarısı + yeniden yükleme koruması)
   artan aralıkla yeniden denenir. Kalıcı hata (4xx) bugünkü yolda kalır. */
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const SOURCE=fs.readFileSync(path.join(__dirname,'..','public','app-main.js'),'utf8');
const BLOCK=SOURCE.slice(SOURCE.indexOf("const CP_ROW_SAVE_STORAGE_KEY='bl.cpRowSave.v1';"),SOURCE.indexOf('window.BLCpRowSave={'));
const key='123|m1|c1';
const row=()=>({_id:7,'Order Code':123,'Model Name':'M1','C.Code':'C1','Ex-factory':null});
const httpError=(status,code='')=>Object.assign(new Error('fail'),{status,code});
const ack=server=>body=>{
  const item=body.items[0];server.dates={...server.dates,...item.patch.dates};
  return {applied:[{orderCode:item.orderCode,key,noop:false,current:JSON.parse(JSON.stringify(server))}],conflicts:[],revisions:{orders:1,suppFob:0}};
};
function load(responses){
  const requests=[],toasts=[],errors=[],timers=new Map();
  const ctx=vm.createContext({console,JSON,Object,Array,Map,Set,Promise,Number,String,Boolean,Error,Date,Math,
    window:{BL_CP_ROW_SAVE:true,BL_CLIENT_ID:'tab-1',isCapturingOverrideBatch:()=>false,dispatchEvent(){},adoptAckRevision(){}},
    localStorage:{getItem:()=>null},CustomEvent:class{constructor(type){this.type=type;}},
    state:{cp:{rows:[]},cpDirty:new Set(),overrides:{datemap:{}},storeRevisions:{orders:0}},appLang:'tr',CP_NOTE_COLUMN_DEFS:[],
    fetchJSON:async(url,opts)=>{requests.push(JSON.parse(opts.body));const next=responses.shift();if(next instanceof Error)throw next;return typeof next==='function'?next(JSON.parse(opts.body)):next;},
    lineKeyOfRow:r=>`${r['Order Code']}|${r['Model Name']}|${r['C.Code']}`.toLowerCase(),
    lineIdentity:r=>({model:r['Model Name'],ccode:r['C.Code']}),
    showToast:message=>toasts.push(message),notifyOverrideSaveError:message=>errors.push(message),
    schedulePendingOverrideWrite:(name,delay,run)=>timers.set(name,{delay,run}),
    refreshRowEverywhere(){},loadFromServer:async()=>{},invalidateUnifiedPriorityDecisions(){},applyFormulas(){},syncCpProductionLogisticSegment(){},
    coerceDateLoose:value=>value,pendingOverrideWriteCount:()=>timers.size,currentActiveTab:()=>'overview'});
  vm.runInContext(`function overrideSyncKey(row,orderCode){return lineKeyOfRow(row)||String(orderCode==null?'':orderCode);}
    ${BLOCK}
    globalThis.api={cpRowTouch,cpRowSaveDatePlan,cpRowSaveSend,cpRowSaveRetryable,rowSave:cpRowSave};`,ctx);
  // Zamanlayıcıyı çalıştırır (gerçek schedulePendingOverrideWrite gibi: çalışmadan önce kayıttan çıkar).
  const fire=async()=>{const [[name,entry]]=[...timers];timers.delete(name);entry.run();await ctx.api.rowSave.queue;await new Promise(r=>setImmediate(r));return entry.delay;};
  return {ctx,api:ctx.api,requests,toasts,errors,timers,fire};
}
// Ex-F. düzenlemesi: saveDateOverrides gibi birimi işaretle, haritayı değiştir, planla ve gönder.
async function editExFactory(ctx,api,r,iso){
  api.cpRowTouch(r,['Ex-factory'],true);r['Ex-factory']=iso;ctx.state.overrides.datemap[key]={ex:iso};
  const plan=api.cpRowSaveDatePlan(r,123,{exFactory:iso});
  return api.cpRowSaveSend(r,123,plan.patch,plan.units);
}

for(const [label,failure] of [['server 503 (stuck recovery intent)',httpError(503,'DATA_INTEGRITY_ERROR')],['network error',new TypeError('Failed to fetch')],['write lock busy',httpError(409,'SHARED_WRITE_BUSY')]]){
  test(`an Ex-F. revision that fails with ${label} is kept and retried until the server stores it`,async()=>{
    const r=row(),server={dates:{exFactory:null}};
    const {ctx,api,requests,toasts,timers,fire}=load([failure,httpError(503,'DATA_INTEGRITY_ERROR'),ack(server)]);
    const error=await editExFactory(ctx,api,r,'2027-02-10').then(()=>null,err=>err);
    assert.equal(error.cpRowRetrying,true,'caller is told the change will be retried');
    assert.equal(api.rowSave.units.get(key)?.has('dates:exFactory'),true,'the failed unit is NOT forgotten');
    assert.equal(timers.size,1,'retry is a pending write (unload warning + reload guard)');
    assert.equal(await fire(),2000);
    assert.equal(timers.size,1,'second failure reschedules');
    assert.equal(await fire(),5000,'backoff grows');
    assert.equal(server.dates.exFactory,'2027-02-10','the revision reaches the server');
    assert.equal(requests.length,3);
    for(const body of requests){
      assert.deepEqual(body.items[0].patch.dates,{exFactory:'2027-02-10'});
      assert.deepEqual(body.items[0].base,{dates:{exFactory:null}},'every retry compares against the pre-edit stored value (CAS kept)');
    }
    assert.equal(api.rowSave.units.size,0,'acked: nothing pending');assert.equal(timers.size,0);
    assert.match(toasts.at(-1),/Bekleyen değişiklik sunucuya kaydedildi/);
  });
}

test('a permanent 4xx failure keeps today\'s behaviour (no retry loop)',async()=>{
  const r=row();const {ctx,api,timers}=load([httpError(400,'VALIDATION')]);
  const error=await editExFactory(ctx,api,r,'2027-02-10').then(()=>null,err=>err);
  assert.equal(Boolean(error.cpRowRetrying),false);assert.equal(timers.size,0);assert.equal(api.rowSave.units.size,0);
  assert.equal(api.cpRowSaveRetryable(httpError(403,'FORBIDDEN')),false);
  assert.equal(api.cpRowSaveRetryable(Object.assign(new Error('x'),{code:'USER_SELECTION_REQUIRED'})),false);
});

test('a newer edit of the same unit supersedes the scheduled retry (the latest value wins, no stale resend)',async()=>{
  const r=row(),server={dates:{exFactory:null}};
  const {ctx,api,requests,timers,fire}=load([httpError(503),ack(server)]);
  await editExFactory(ctx,api,r,'2027-02-10').catch(()=>{});
  assert.equal(timers.size,1);
  await editExFactory(ctx,api,r,'2027-03-01');
  assert.equal(server.dates.exFactory,'2027-03-01');
  assert.deepEqual(requests[1].items[0].base,{dates:{exFactory:null}},'newer save still compares against the last stored value');
  await fire();
  assert.equal(requests.length,2,'superseded retry sends nothing');
  assert.equal(server.dates.exFactory,'2027-03-01');
});

test('date and generic CP save failures tell the user the change is retried, in TR and EN',()=>{
  const dates=SOURCE.slice(SOURCE.indexOf('function saveDateOverrides('),SOURCE.indexOf('function saveDateOverrides(')+4000);
  assert.match(dates,/err\.cpRowRetrying/);
  assert.match(dates,/otomatik yeniden denenecek/);assert.match(dates,/retried automatically/);
  assert.match(SOURCE,/err\.deniedOrderCodes=data\.deniedOrderCodes\|\|\[\]; err\.status=res\.status; throw err;/,'fetchJSON exposes the HTTP status');
  // Kapanış uyarısı bekleyen yazmaları sayar (yeniden deneme bu kayda girer).
  assert.match(SOURCE,/window\.addEventListener\('beforeunload', e=>\{\s*const pending = \(typeof pendingOverrideWriteCount==='function'\) \? pendingOverrideWriteCount\(\) : 0;/);
});
