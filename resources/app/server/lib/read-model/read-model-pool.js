'use strict';
/* Okuma modeli için ayrı, küçük compute-pool örneği. Paylaşılan compute
   işçisi (workers/compute-worker.js) bu WS'nin sahipliğinde değildir; aynı
   havuz motoru (bellek bütçesi, kuyruk, zaman aşımı, iptal) kendi işçi
   dosyasıyla kullanılır. Varsayılan tek işçi: çözülmüş veri kümesi önbelleği
   tek kopya kalır. Boştayken işçi unref edilir; süreç kapanışını tutmaz.

   Kısa sorgu şeridi (#1071 WS7): havuz önceliği yalnız kuyruğu sıralar, süren
   işi kesmez. Tek işçide CP hesaplanmış sütun / Genel Bakış gibi saniyeler süren
   bir iş çalışırken kullanıcının açtığı Siparişler sorgusu (işçide ~10 ms) o işin
   bitmesini bekliyordu. Siparişler veri kümesi sorguları bu yüzden aynı işçi
   dosyasını çalıştıran ayrı, tek işçili bir havuza gider. Siparişler veri kümesini
   başka görev kullanmaz: veri kümesi ana işçiden şeride taşınır, kopyalanmaz.
   Görev kodu, projeksiyon baytları ve nesil anahtarı aynıdır; yalnız iş parçacığı
   değişir (işçi genelindeki iş takvimi gibi durum iş başına kurulur, şeritler
   arasında paylaşılmaz). Anahtar: BL_READ_MODEL_QUERY_LANE=0 tek havuza döner. */
const path=require('node:path'),os=require('node:os');
const {createComputePool}=require('../compute-pool');
const MiB=1024*1024;
let pool=null,lanePool=null;
// Şeride giren görevler: yalnız veri kümesi üzerinde çalışan saf sorgular. CP sorgusu
// (read-model-cp-query) hesaplanmış sütun önbelleğine bağlı olduğundan ana işçide kalır.
const QUERY_LANE_TASKS=Object.freeze(new Set(['read-model-query','read-model-orders-facets']));
const QUERY_LANE_MODULES=Object.freeze(new Set(['orders']));
function queryLaneEnabled(env=process.env){return String(env.BL_READ_MODEL_QUERY_LANE??'1')!=='0';}
function usesQueryLane(task,module){return QUERY_LANE_TASKS.has(task)&&QUERY_LANE_MODULES.has(module);}
/* Ayrı süreç (8.0.41): okuma modeli işçileri (ana + Siparişler şeridi) sunucuyla
   ortak ~4 GB Electron heap kafesini paylaşmaz (lib/process-worker.js). Sahada
   işçiler kendi 1 GiB sınırında kalırken toplam kafes dolup sunucu düşüyordu.
   Geri dönüş: BL_READ_MODEL_PROCESS=0 → worker_threads (önceki davranış). */
function processIsolationEnabled(env=process.env){return String(env.BL_READ_MODEL_PROCESS??'1')!=='0';}
/* Varsayılan bütçe (8.0.42): makine belleğinin 1/4'ü, en az 256 MiB; üst sınır ayrı süreçte
   3 GiB, iş parçacığında 1 GiB. 1 GiB sınırı işçilerin sunucuyla ortak ~4 GB kafesi paylaştığı
   döneme aitti; ayrı süreçte işçinin kendi heap'i vardır (compute-pool işçi heap'ini de bütçeyle,
   en fazla 3072 MB, sınırlar). Saha (2026-12-09, 16 GB RAM, ASAS 630 MiB): Siparişler veri kümesi
   tahmini 1 GiB'yi aşıp "İşlem bellek bütçesine sığmıyor" ile reddediliyordu. Tahmin gerçeğe
   yakındır (30k ölçümü: tahmin 541 MiB, şerit süreci RSS 523 MiB); çarpan değil sınır yanlıştı. */
const PROCESS_BUDGET_CAP=3072*MiB,THREAD_BUDGET_CAP=1024*MiB;
function readModelPoolOptions(env=process.env,{totalMem=os.totalmem()}={}){
  const mb=Number(env.BL_READ_MODEL_MEMORY_MB),isolated=processIsolationEnabled(env);
  const cap=isolated?PROCESS_BUDGET_CAP:THREAD_BUDGET_CAP;
  return {workerFile:path.join(__dirname,'read-model-worker.js'),maxWorkers:1,maxPending:32,timeoutMs:60000,
    ...(isolated?{WorkerClass:require('../process-worker').ProcessWorker}:{}),
    memoryBudgetBytes:Number.isFinite(mb)&&mb>=128&&mb<=4096?Math.floor(mb)*MiB:Math.max(256*MiB,Math.min(cap,Math.floor(totalMem/4)))};
}
/* İşçi bellek aşımında yerel geri dönüş (8.0.30).
   İşçinin heap sınırı artık gerçekten uygulanıyor (lib/worker-heap-limits). Veri kümesi
   sınıra sığmazsa işçi ERR_WORKER_OUT_OF_MEMORY ile durur ve havuz işi
   COMPUTE_JOB_TOO_LARGE + workerOutOfMemory ile reddeder. Eskiden bu durumda CP/Siparişler
   pencereleri boş kalırdı (istemcinin bu yol için geri dönüşü yok). Bunun yerine aynı görev
   sunucu iş parçacığında çalışır ve havuz bu süreç boyunca yerel kalır: işçi her istekte
   veri kümesini yeniden yükleyip yeniden taşmaz. Yerel işler sıralıdır (tek kopya).
   İşçiye taşınan (transfer) tamponlar gönderimden önce yedeklenir; işçi taşarsa yerel
   çalışma aynı baytları alır. Tamponlar Electron'un ortak JS heap alanına sayılmaz;
   yedek iş bitince bırakılır.
   Ayrı süreç kipinde (8.0.42, localFallback:false) bu geri dönüş YAPILMAZ: işçi sunucunun
   heap'ini paylaşmadığı için taşma sunucuyu tehdit etmez, işi sunucu iş parçacığına almak ise
   tehdit eder (aynı büyük veri kümesi ana heap'e girer). Taşma kontrollü 413 olarak döner,
   havuz yerel kipe kilitlenmez; sonraki istek yeni süreçte yeniden denenir. */
const isPlainObject=value=>value!==null&&typeof value==='object'&&!ArrayBuffer.isView(value)&&!(value instanceof ArrayBuffer)&&!Array.isArray(value);
function restoreTransferred(value,backups,depth=0){
  if(value instanceof ArrayBuffer)return backups.get(value)||value;
  if(depth>3||!isPlainObject(value))return value;
  const out={};
  for(const [key,item] of Object.entries(value))out[key]=restoreTransferred(item,backups,depth+1);
  return out;
}
function defaultRunLocal(task,payload){return require('./read-model-worker').runTask(task,payload);}
/* Sunucu iş parçacığının boş heap'i. Electron'da ana süreç ve işçiler ortak ~4 GB alanı paylaşır;
   alan dolarsa tüm sunucu çöker (boş bir CP/Siparişler penceresinden kötü). Bu yüzden yerel çalışma
   yalnız işin tahmini + güvenlik payı ana heap'te boş kalıyorsa yapılır; aksi halde istek kontrollü
   hatayla döner (bağımsız inceleme, 8.0.30). */
const LOCAL_RESERVE_BYTES=768*MiB;
function defaultHeapHeadroom(){const stats=require('node:v8').getHeapStatistics();return stats.heap_size_limit-stats.used_heap_size;}
const tooLarge=cause=>Object.assign(new Error('İşlem bellek bütçesine sığmıyor. / Operation exceeds the memory budget.'),{code:'COMPUTE_JOB_TOO_LARGE',statusCode:413,errorEn:'Operation exceeds the memory budget.',...(cause?{cause}:{})});
// İşçi yolunda görev hataları {code} ile döner ve havuz bilinmeyenleri COMPUTE_WORKER_FAILED yapar;
// yerel yol iç hata metnini istemciye taşımaz.
const workerFailed=cause=>Object.assign(new Error('Hesaplama işçisi tamamlanamadı. / Compute worker failed.'),{code:'COMPUTE_WORKER_FAILED',statusCode:500,errorEn:'Compute worker failed.',cause});
const toMiB=bytes=>Math.round((Number(bytes)||0)/MiB);
function withLocalFallback(inner,{label='main',localFallback=true,runLocal=defaultRunLocal,headroom=defaultHeapHeadroom,log=message=>console.log(message)}={}){
  let overflowed=false,tail=Promise.resolve(),fallbacks=0,localRuns=0,localQueued=0,localActive=0,innerInFlight=0,innerClosing=null;
  // Taşmadan sonra işçi kullanılmaz: elindeki işler bitince havuz kapanır, veri kümesi önbelleği
  // ortak alanda ikinci kopya olarak kalmaz.
  function retireInner(){if(overflowed&&!innerInFlight&&!innerClosing)innerClosing=Promise.resolve(inner.close()).catch(()=>{});}
  function runLocally(task,payload,options){
    localQueued++;
    const run=tail.then(async()=>{
      localQueued--;
      if(options.signal?.aborted)throw Object.assign(new Error('Hesaplama iptal edildi. / Compute operation cancelled.'),{code:'COMPUTE_ABORTED',statusCode:499});
      const need=(Number(options.estimatedBytes)||64*MiB)+LOCAL_RESERVE_BYTES;
      if(headroom()<need)throw tooLarge();
      const started=Date.now();localRuns++;localActive++;
      try{
        let value;
        try{value=await runLocal(task,payload);}catch(error){throw error?.code==='COMPUTE_ABORTED'?error:workerFailed(error);}
        return {value,metrics:{threadId:0,fallbackReason:'READ_MODEL_WORKER_OUT_OF_MEMORY',durationMs:Date.now()-started},release(){}};
      }finally{localActive--;}
    });
    tail=run.then(()=>{},()=>{});
    return run;
  }
  return {
    run(task,payload,options={}){
      if(overflowed)return runLocally(task,payload,options);
      const transfer=Array.isArray(options.transferList)?options.transferList.filter(item=>item instanceof ArrayBuffer):[];
      const backups=new Map(transfer.map(buffer=>[buffer,buffer.slice(0)]));
      innerInFlight++;
      return inner.run(task,payload,options).finally(()=>{innerInFlight--;retireInner();}).catch(error=>{
        if(error?.code!=='COMPUTE_JOB_TOO_LARGE')throw error;
        const sizes=`estimatedMiB=${toMiB(options.estimatedBytes)} budgetMiB=${toMiB(inner.stats?.().memoryBudgetBytes)}`;
        if(error.workerOutOfMemory!==true){log(`[READ_MODEL] job-too-large pool=${label} task=${task} ${sizes}`);throw error;}
        if(!localFallback){log(`[READ_MODEL] worker-out-of-memory pool=${label} task=${task} ${sizes} → rejected (process worker)`);throw error;}
        if(!overflowed){overflowed=true;fallbacks++;log(`[READ_MODEL] worker-out-of-memory pool=${label} task=${task} → server thread`);retireInner();}
        return runLocally(task,restoreTransferred(payload,backups),options);
      });
    },
    stats(){
      const base=inner.stats();
      // Yerel işler de meşguliyettir: ön ısıtmanın "havuz sessiz" denetimi onları görür.
      return {...base,pending:(base.pending||0)+localQueued,activeWorkers:(base.activeWorkers||0)+localActive,localFallback:overflowed,localFallbacks:fallbacks,localRuns};
    },
    setGeneration:(...args)=>inner.setGeneration(...args),
    close:()=>innerClosing||inner.close(),
  };
}
// Ayrı süreç işçisi (WorkerClass) varsa sunucu iş parçacığına geri dönüş yok.
const fallbackFor=poolOptions=>!(poolOptions&&poolOptions.WorkerClass);
function getReadModelPool(){
  if(pool)return pool;
  const options=readModelPoolOptions();
  return (pool=withLocalFallback(createComputePool(options),{label:'main',localFallback:fallbackFor(options)}));
}
/* Şerit ilk Siparişler sorgusunda kurulur (açılış maliyeti yok); bütçe ana havuzla aynı kuraldır.
   Boşta bırakma: iki havuz ayrı bütçe tuttuğundan tek havuzda yer açmak için emekli edilecek
   önbellekler ikisinde birden kalabilir (30k ölçümü: şerit ~360 MB veri kümesi). Şerit, son işinden
   idleMs (varsayılan 60 sn, BL_READ_MODEL_QUERY_LANE_IDLE_MS) sonra hâlâ boşsa işçisini bırakır:
   şerit işlerinin nesli artırılır, havuz eski nesildeki boş işçiyi emekli eder (setGeneration).
   Sonraki sorgu veri kümesini yeniden yükler (servisin `missing` yolu). */
function laneIdleMs(env=process.env){const ms=Number(env.BL_READ_MODEL_QUERY_LANE_IDLE_MS);return Number.isFinite(ms)&&ms>=1000?Math.floor(ms):60000;}
function createQueryLanePool({poolOptions=readModelPoolOptions(),idleMs=laneIdleMs(),createPool=createComputePool,...fallbackOptions}={}){
  const inner=withLocalFallback(createPool(poolOptions),{...fallbackOptions,label:'lane',localFallback:fallbackFor(poolOptions)});
  let epoch=1,active=0,timer=null,releases=0;
  const owners=new Set();
  function arm(){
    clearTimeout(timer);
    timer=setTimeout(()=>{
      timer=null;const st=inner.stats();
      if(active||st.pending||st.activeWorkers||!st.workerCount)return;
      epoch++;releases++;
      for(const owner of owners)inner.setGeneration(owner,String(epoch));
    },idleMs);
    timer.unref?.();
  }
  return {
    run(task,payload,options={}){
      const owner=String(options.ownerKey??'');owners.add(owner);active++;
      return inner.run(task,payload,{...options,generation:String(epoch)}).finally(()=>{active--;if(!active)arm();});
    },
    stats(){return {...inner.stats(),laneEpoch:epoch,laneIdleReleases:releases,laneIdleMs:idleMs};},
    setGeneration:(...args)=>inner.setGeneration(...args),
    close(){clearTimeout(timer);timer=null;return inner.close();},
  };
}
function getReadModelQueryLanePool(){return lanePool||(lanePool=createQueryLanePool());}
async function closeReadModelPool(){
  const current=[pool,lanePool].filter(Boolean);pool=null;lanePool=null;
  await Promise.all(current.map(p=>p.close()));
}
module.exports={getReadModelPool,getReadModelQueryLanePool,createQueryLanePool,withLocalFallback,laneIdleMs,closeReadModelPool,readModelPoolOptions,processIsolationEnabled,queryLaneEnabled,usesQueryLane,QUERY_LANE_TASKS};
