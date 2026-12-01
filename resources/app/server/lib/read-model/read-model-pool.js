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
function readModelPoolOptions(env=process.env){
  const mb=Number(env.BL_READ_MODEL_MEMORY_MB);
  return {workerFile:path.join(__dirname,'read-model-worker.js'),maxWorkers:1,maxPending:32,timeoutMs:60000,
    // Varsayılan: 1 GiB veya makine belleğinin 1/4'ü (hangisi küçükse), en az 256 MiB.
    memoryBudgetBytes:Number.isFinite(mb)&&mb>=128&&mb<=4096?Math.floor(mb)*MiB:Math.max(256*MiB,Math.min(1024*MiB,Math.floor(os.totalmem()/4)))};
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
   yedek iş bitince bırakılır. */
const isPlainObject=value=>value!==null&&typeof value==='object'&&!ArrayBuffer.isView(value)&&!(value instanceof ArrayBuffer)&&!Array.isArray(value);
function restoreTransferred(value,backups,depth=0){
  if(value instanceof ArrayBuffer)return backups.get(value)||value;
  if(depth>3||!isPlainObject(value))return value;
  const out={};
  for(const [key,item] of Object.entries(value))out[key]=restoreTransferred(item,backups,depth+1);
  return out;
}
function defaultRunLocal(task,payload){return require('./read-model-worker').runTask(task,payload);}
function withLocalFallback(inner,{label='main',runLocal=defaultRunLocal,log=message=>console.log(message)}={}){
  let local=false,tail=Promise.resolve(),fallbacks=0,localRuns=0;
  function runLocally(task,payload,options){
    const run=tail.then(async()=>{
      if(options.signal?.aborted)throw Object.assign(new Error('Hesaplama iptal edildi. / Compute operation cancelled.'),{code:'COMPUTE_ABORTED',statusCode:499});
      const started=Date.now();localRuns++;
      const value=await runLocal(task,payload);
      return {value,metrics:{threadId:0,fallbackReason:'READ_MODEL_WORKER_OUT_OF_MEMORY',durationMs:Date.now()-started},release(){}};
    });
    tail=run.then(()=>{},()=>{});
    return run;
  }
  return {
    run(task,payload,options={}){
      if(local)return runLocally(task,payload,options);
      const transfer=Array.isArray(options.transferList)?options.transferList.filter(item=>item instanceof ArrayBuffer):[];
      const backups=new Map(transfer.map(buffer=>[buffer,buffer.slice(0)]));
      return inner.run(task,payload,options).catch(error=>{
        if(error?.code!=='COMPUTE_JOB_TOO_LARGE'||error.workerOutOfMemory!==true)throw error;
        if(!local){local=true;fallbacks++;log(`[READ_MODEL] worker-out-of-memory pool=${label} task=${task} → server thread`);}
        return runLocally(task,restoreTransferred(payload,backups),options);
      });
    },
    stats(){return {...inner.stats(),localFallback:local,localFallbacks:fallbacks,localRuns};},
    setGeneration:(...args)=>inner.setGeneration(...args),
    close:()=>inner.close(),
  };
}
function getReadModelPool(){return pool||(pool=withLocalFallback(createComputePool(readModelPoolOptions()),{label:'main'}));}
/* Şerit ilk Siparişler sorgusunda kurulur (açılış maliyeti yok); bütçe ana havuzla aynı kuraldır.
   Boşta bırakma: iki havuz ayrı bütçe tuttuğundan tek havuzda yer açmak için emekli edilecek
   önbellekler ikisinde birden kalabilir (30k ölçümü: şerit ~360 MB veri kümesi). Şerit, son işinden
   idleMs (varsayılan 60 sn, BL_READ_MODEL_QUERY_LANE_IDLE_MS) sonra hâlâ boşsa işçisini bırakır:
   şerit işlerinin nesli artırılır, havuz eski nesildeki boş işçiyi emekli eder (setGeneration).
   Sonraki sorgu veri kümesini yeniden yükler (servisin `missing` yolu). */
function laneIdleMs(env=process.env){const ms=Number(env.BL_READ_MODEL_QUERY_LANE_IDLE_MS);return Number.isFinite(ms)&&ms>=1000?Math.floor(ms):60000;}
function createQueryLanePool({poolOptions=readModelPoolOptions(),idleMs=laneIdleMs(),createPool=createComputePool}={}){
  const inner=withLocalFallback(createPool(poolOptions),{label:'lane'});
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
module.exports={getReadModelPool,getReadModelQueryLanePool,createQueryLanePool,withLocalFallback,laneIdleMs,closeReadModelPool,readModelPoolOptions,queryLaneEnabled,usesQueryLane,QUERY_LANE_TASKS};
