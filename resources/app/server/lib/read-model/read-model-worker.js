'use strict';
/* compute-pool işçisi: okuma modeli sorgularını arka uç ana olay döngüsü
   dışında çalıştırır. Çözülmüş veri kümesi (kullanıcı+bağlam+modül+nesil)
   anahtarıyla işçide sınırlı LRU'da tutulur; ana iş parçacığı yalnız ilk
   sorguda sıkıştırılmış projeksiyonu gönderir. */
const {parentPort,threadId}=require('node:worker_threads');
const {performance}=require('node:perf_hooks');
const zlib=require('node:zlib');
globalThis.BLCanonicalFields=require('../canonical-fields');
const dates=require('../../../public/date-dimension');
const engine=require('./query-engine');
// Görev → aynı veri kümesi üzerinde çalışan saf işleyici. Siparişler yüzeyleri (#1076)
// ilk kullanımda yüklenir.
const HANDLERS={
  'read-model-query':(dataset,query)=>engine.executeQuery(dataset,query),
  'read-model-orders-facets':(dataset,query)=>require('./orders-facets').runOrdersFacets(dataset,query),
};
const MiB=1024*1024;

function createDatasetCache({maxEntries=4,maxBytes=768*MiB}={}){
  const entries=new Map();let bytes=0;
  function remove(key){const entry=entries.get(key);if(!entry)return;entries.delete(key);bytes-=entry.bytes;}
  return {
    get(key){const entry=entries.get(key);if(entry){entries.delete(key);entries.set(key,entry);}return entry||null;},
    set(key,scope,entry){
      // Aynı kullanıcı/modül kapsamının eski nesilleri anında düşer.
      for(const [other,value] of entries)if(value.scope===scope&&other!==key)remove(other);
      remove(key);entry.scope=scope;entries.set(key,entry);bytes+=entry.bytes;
      while(entries.size>maxEntries||bytes>maxBytes){const oldest=entries.keys().next().value;if(oldest===key)break;remove(oldest);}
    },
    clear(){entries.clear();bytes=0;},
    stats(){return {entries:entries.size,bytes};},
  };
}
const cache=createDatasetCache();

/* FOB sonrası paketini veri kümesinin satırlarına ilk ihtiyaçta bir kez ekler
   (görünen sütun, filtre, sıralama, alt ortalama ağırlığı). Sütunu açmayan
   kullanıcı açma/ekleme maliyeti ödemez. Ekleme tarayıcıyla aynı fonksiyondur. */
function attachSidecar(dataset,query){
  if(!dataset.sidecar||dataset.sidecarAttached)return 0;
  const postfob=require('../../../public/postfob-orders-view');
  if(!postfob.queryNeeds(query))return 0;
  const started=performance.now();
  // Bozuk paket sorguyu düşürmez: FOB sonrası hücreleri "veri yok" kalır (sonraki yenileme yazar).
  try{postfob.attach(dataset.rows,JSON.parse(zlib.gunzipSync(dataset.sidecar).toString('utf8')));}
  catch(_){}
  dataset.sidecarAttached=true;dataset.sidecar=null;
  return performance.now()-started;
}
/* Paket yenilendi (arka plan FOB sonrası sorgusu): veri kümesi yeniden
   çözülmez; eski alanlar silinir, yeni paket yine ilk ihtiyaçta eklenir.
   Bayt tahmini korunur (paket boyutu yenilemeler arasında aynı mertebede). */
function swapSidecar(dataset,payload){
  const started=performance.now();
  if(dataset.sidecarAttached)require('../../../public/postfob-orders-view').detach(dataset.rows);
  dataset.sidecar=payload.sidecar?Buffer.from(payload.sidecar):null;payload.sidecar=null;
  dataset.sidecarAttached=false;dataset.sidecarRevision=String(payload.sidecarRevision||'');
  return performance.now()-started;
}
function execute(task,payload){
  if(task==='health')return {ok:true};
  // Akış Haritası kayıt modeli (#1075): tembel yüklenir, sorgu yolunu etkilemez.
  if(task==='global-flow-records')return require('./global-flow-model').execute(payload);
  if(task==='read-model-backlog-v3')return require('./backlog-v3-model').execute(payload);
  const handler=Object.hasOwn(HANDLERS,task)?HANDLERS[task]:null;
  if(!handler)throw Object.assign(Error('Invalid compute request'),{code:'COMPUTE_JOB_INVALID'});
  const started=performance.now();
  let dataset=cache.get(payload.datasetKey),loadMs=0;
  if(!dataset){
    if(!payload.buffer)return {missing:true};
    const load=performance.now();
    dataset=engine.decodeDataset(payload.buffer);payload.buffer=null;
    // Ek veri (Siparişler: FOB sonrası paketi) sıkıştırılmış tutulur; açılması aşağıda, gerekince.
    if(payload.sidecar){dataset.sidecar=Buffer.from(payload.sidecar);payload.sidecar=null;dataset.bytes+=dataset.sidecar.length*10;}
    dataset.sidecarRevision=String(payload.sidecarRevision||'');
    loadMs=performance.now()-load;
    cache.set(payload.datasetKey,payload.scopeKey,dataset);
  }else if(String(payload.sidecarRevision||'')!==String(dataset.sidecarRevision||'')){
    // Veri kümesi aynı, ek paket değişti: yalnız paket istenir (projeksiyon yeniden gönderilmez).
    if(!payload.sidecarSwap)return {missing:true,sidecarOnly:true};
    loadMs=swapSidecar(dataset,payload);
  }
  loadMs+=attachSidecar(dataset,payload.query);
  // Tarih kovaları iş takvimine bağlıdır; her iş kendi takvimini kurar.
  if(payload.calendar&&payload.calendar.configured)dates.setMerchCalendar(payload.calendar.calendar);else dates.clearMerchCalendar();
  const queryStarted=performance.now();
  let body;
  try{body=engine.serializeResult(handler(dataset,payload.query));}
  catch(error){
    // Doğrulama hatası işçiyi emekli etmemeli (önbellek korunur): değer olarak döner.
    if(error&&error.statusCode===400)return {error:{code:error.code,detail:error.detail||null}};
    throw error;
  }
  const queryMs=performance.now()-queryStarted;
  return {body,timing:{loadMs,queryMs,totalMs:performance.now()-started,rows:dataset.rows.length}};
}

if(parentPort)parentPort.on('message',message=>{
  if(message?.type!=='run'||Object.hasOwn(ASYNC_TASKS,message.task))return;
  const start=performance.now();
  try{
    const value=execute(message.task,message.payload||{});
    const memory=process.memoryUsage(),outputBytes=(value.body?Buffer.byteLength(value.body):value.buffer?value.buffer.byteLength:0)+4096;
    parentPort.postMessage({type:'result',id:message.id,ok:true,value,metrics:{threadId,executionMs:performance.now()-start,retainedBytes:memory.heapUsed+memory.arrayBuffers,outputBytes}});
  }catch(error){parentPort.postMessage({type:'result',id:message.id,ok:false,error:{code:error?.code||'COMPUTE_WORKER_FAILED'}});}
});
// Asenkron görevler (karar barındırıcısı kurar); aynı veri kümesi önbelleğini paylaşır.
// Genel Bakış modeli (#1074), CP hesaplanmış sütunlar (#1078).
const ASYNC_TASKS={'read-model-overview':'./overview-model-task','read-model-cp-computed':'./cp-computed-task','read-model-cp-query':'./cp-query-task'};
if(parentPort)parentPort.on('message',message=>{
  if(message?.type!=='run'||!Object.hasOwn(ASYNC_TASKS,message.task))return;
  const start=performance.now();
  Promise.resolve().then(()=>require(ASYNC_TASKS[message.task]).execute(message.payload||{},{cache,engine})).then(value=>{
    const memory=process.memoryUsage(),outputBytes=(value.body?Buffer.byteLength(value.body):0)+4096;
    parentPort.postMessage({type:'result',id:message.id,ok:true,value,metrics:{threadId,executionMs:performance.now()-start,retainedBytes:memory.heapUsed+memory.arrayBuffers,outputBytes}});
  }).catch(error=>{parentPort.postMessage({type:'result',id:message.id,ok:false,error:{code:error?.code||'COMPUTE_WORKER_FAILED'}});});
});
/* İşçi kendi heap sınırını aştığında (read-model-pool yerel geri dönüşü) aynı görevler
   sunucu iş parçacığında bu modülün kendi önbelleğiyle çalışır. Takvim kurulumu
   compute-service kapasite yolundaki compute-worker.execute ile aynıdır: değer sunucunun
   kendi takvim kaydının projeksiyonudur. */
function runTask(task,payload){
  if(Object.hasOwn(ASYNC_TASKS,task))return Promise.resolve().then(()=>require(ASYNC_TASKS[task]).execute(payload||{},{cache,engine}));
  return Promise.resolve().then(()=>execute(task,payload||{}));
}
module.exports={execute,runTask,createDatasetCache,cache};
