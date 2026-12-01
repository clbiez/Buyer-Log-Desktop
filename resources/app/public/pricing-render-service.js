/* Buyer Log — Send to Pricing küçültme servisi (tarayıcı).
   · Türetilmiş önbellek: küçültülmüş model dosyası kopyaları içerik özeti (SHA-256) +
     kademe sürümü + kademe anahtarıyla bellekte ve IndexedDB'de tutulur. Asıl dosyalar
     /api/model-files deposundadır; bu önbellek silinebilir ve yeniden üretilebilir
     (300 MB / 30 gün sınırı, en eski kullanılan önce silinir). Hiçbir senkron yükü yoktur.
   · PDF'ler Web Worker havuzunda (OffscreenCanvas) küçültülür; ortam desteklemezse veya
     işçi hata verirse çağıranın ana iş parçacığı yedeği kullanılır.
   · warm(): Send to Pricing penceresi açılınca, küçültme kesinse, büyük PDF'lerin
     kademeleri arka planda hazırlanır; onaylandığında hazır olan kopyalar beklenmez. */
(function(global){
  'use strict';
  const P=global.BLPricingAttachmentPlanner;
  if(!P)return;
  const script=global.document&&global.document.currentScript&&global.document.currentScript.src||'';
  const VERSION='t1:'+JSON.stringify([P.MODEL_TIERS,P.IMAGE_MIN_LONG_SIDE]);
  const MEMORY_CAP=160*1024*1024,DB_CAP=300*1024*1024,DB_TTL=30*24*3600*1000;
  const WARM_MIN_FILE_BYTES=512*1024;
  const isPdf=file=>/pdf$/i.test(String(file&&file.type||''))||/\.pdf$/i.test(String(file&&file.name||''));
  const groupOf=(kind,tier)=>kind==='pdf'?P.MODEL_TIERS.map((t,i)=>i).filter(i=>P.MODEL_TIERS[i].pdf.s===P.MODEL_TIERS[tier].pdf.s):[tier];

  // ---- içerik özeti
  const hashes=new WeakMap();
  function fileHash(file){
    if(!hashes.has(file))hashes.set(file,(async()=>{
      const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
      return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')+':'+file.size;
    })());
    return hashes.get(file);
  }

  // ---- bellek (LRU, bayt sınırlı)
  const memory=new Map();let memoryBytes=0;
  function memGet(key){const v=memory.get(key);if(v===undefined)return undefined;memory.delete(key);memory.set(key,v);return v;}
  function memSet(key,blob){
    const old=memory.get(key);if(old)memoryBytes-=old?old.size:0;memory.delete(key);
    memory.set(key,blob);memoryBytes+=blob?blob.size:0;
    for(const [k,v] of memory){if(memoryBytes<=MEMORY_CAP)break;memory.delete(k);memoryBytes-=v?v.size:0;}
  }

  // ---- IndexedDB (isteğe bağlı; yoksa sessizce devre dışı)
  let dbPromise=null;
  function db(){
    if(dbPromise)return dbPromise;
    dbPromise=new Promise(resolve=>{
      try{
        if(!global.indexedDB)return resolve(null);
        const req=global.indexedDB.open('buyerlog-pricing-derived',1);
        req.onupgradeneeded=()=>{const store=req.result.createObjectStore('variants',{keyPath:'key'});store.createIndex('lastUsed','lastUsed');};
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>resolve(null);req.onblocked=()=>resolve(null);
      }catch(_){resolve(null);}
    });
    return dbPromise;
  }
  const tx=(d,mode,fn)=>new Promise(resolve=>{try{const t=d.transaction('variants',mode);const out=fn(t.objectStore('variants'));t.oncomplete=()=>resolve(out&&out.result!==undefined?out.result:true);t.onerror=t.onabort=()=>resolve(null);}catch(_){resolve(null);}});
  async function dbGet(key){
    const d=await db();if(!d)return undefined;
    const rec=await tx(d,'readonly',s=>s.get(key));
    if(!rec||typeof rec!=='object')return undefined;
    if(Date.now()-rec.lastUsed>24*3600*1000)tx(d,'readwrite',s=>s.put({...rec,lastUsed:Date.now()}));
    return rec.blob===null?null:rec.blob;
  }
  let evictTimer=0;
  async function dbPut(records){
    const d=await db();if(!d)return;
    await tx(d,'readwrite',s=>{records.forEach(r=>s.put({...r,lastUsed:Date.now(),size:r.blob?r.blob.size:0}));});
    clearTimeout(evictTimer);evictTimer=setTimeout(evict,2000);
  }
  async function evict(){
    const d=await db();if(!d)return;
    const rows=await new Promise(resolve=>{const out=[];try{const t=d.transaction('variants','readonly');const c=t.objectStore('variants').index('lastUsed').openKeyCursor();
      // Yalnız anahtar/zaman okunur; boyut için hafif ikinci okuma gerekmez: kayıtlar sıralı silinir.
      c.onsuccess=()=>{const cur=c.result;if(cur){out.push({key:cur.primaryKey,lastUsed:cur.key});cur.continue();}};t.oncomplete=()=>resolve(out);t.onerror=()=>resolve(out);}catch(_){resolve(out);}});
    let total=0;const sizes=new Map();
    await tx(d,'readonly',s=>{rows.forEach(r=>{const q=s.get(r.key);q.onsuccess=()=>{const v=q.result;sizes.set(r.key,v?v.size||0:0);};});});
    rows.forEach(r=>{total+=sizes.get(r.key)||0;});
    const drop=[];const now=Date.now();
    for(const r of rows){if(total<=DB_CAP&&now-r.lastUsed<=DB_TTL)break;drop.push(r.key);total-=sizes.get(r.key)||0;}
    if(drop.length)await tx(d,'readwrite',s=>{drop.forEach(k=>s.delete(k));});
  }

  // ---- PDF işçi havuzu
  const POOL_SIZE=Math.max(1,Math.min(3,(Number(global.navigator&&global.navigator.hardwareConcurrency)||2)-1));
  const pool={workers:[],queue:[],broken:!(typeof global.Worker==='function'&&typeof global.OffscreenCanvas==='function'),seq:0,idle:0};
  function workerUrl(){const base=script?new URL('pricing-pdf-worker.js',script):new URL('pricing-pdf-worker.js',global.location.href);if(script)base.search=new URL(script).search;return base.href;}
  function spawn(){
    const w=new global.Worker(workerUrl());const slot={w,busy:null};
    w.onmessage=e=>{const job=slot.busy;slot.busy=null;if(job&&e.data&&e.data.id===job.id){if(e.data.ok)job.resolve(e.data.buffers);else{if(/unsupported|importScripts|NetworkError/i.test(String(e.data.error||'')))pool.broken=true;job.reject(new Error(e.data.error||'pdf-worker-failed'));}}pump();};
    w.onerror=e=>{const job=slot.busy;slot.busy=null;pool.broken=true;if(job)job.reject(new Error(e&&e.message||'pdf-worker-error'));terminateAll();};
    pool.workers.push(slot);return slot;
  }
  function terminateAll(){pool.workers.forEach(s=>{try{s.w.terminate();}catch(_){}});pool.workers=[];const q=pool.queue.splice(0);q.forEach(j=>j.reject(new Error('pdf-worker-stopped')));}
  function pump(){
    clearTimeout(pool.idle);
    while(pool.queue.length){
      let slot=pool.workers.find(s=>!s.busy);
      if(!slot&&pool.workers.length<POOL_SIZE)slot=spawn();
      if(!slot)break;
      const job=pool.queue.shift();slot.busy=job;
      slot.w.postMessage({id:job.id,buf:job.buf,scale:job.scale,qualities:job.qualities},[job.buf]);
    }
    // Boşta kalan işçiler bellek tutmasın.
    if(!pool.queue.length&&pool.workers.every(s=>!s.busy))pool.idle=setTimeout(terminateAll,60000);
  }
  async function workerRender(file,scale,qualities){
    if(pool.broken)throw new Error('pdf-worker-unavailable');
    const buf=await file.arrayBuffer();
    return await new Promise((resolve,reject)=>{pool.queue.push({id:++pool.seq,buf,scale,qualities,resolve,reject});pump();});
  }

  // ---- ana iş parçacığı yedekleri tek tek çalışır (arayüzü boğmamak için)
  let mainChain=Promise.resolve();
  function onMain(fn){const run=mainChain.then(fn,fn);mainChain=run.catch(()=>{});return run;}

  const pending=new Map();
  /* variant(file,tier,fallbackGroup): o kademenin küçültülmüş Blob'u ya da null.
     fallbackGroup(tiers) → Map(tier→Blob|null): ana iş parçacığında aynı grubu üretir. */
  async function variant(file,tier,fallbackGroup){
    const kind=isPdf(file)?'pdf':'image';
    const hash=await fileHash(file);
    const key=t=>hash+'|'+VERSION+'|'+t;
    const hit=memGet(key(tier));if(hit!==undefined)return hit;
    const group=groupOf(kind,tier),groupKey=hash+'|'+VERSION+'|g'+group.join(',');
    if(!pending.has(groupKey))pending.set(groupKey,(async()=>{
      // Önceki oturumda üretilmiş grup varsa yeniden üretilmez.
      const stored=await Promise.all(group.map(t=>dbGet(key(t))));
      if(stored.every(b=>b!==undefined)){group.forEach((t,i)=>memSet(key(t),stored[i]));return;}
      let blobs=null;
      if(kind==='pdf'&&!pool.broken){
        try{
          const qualities=group.map(t=>P.MODEL_TIERS[t].pdf.q);
          const buffers=await workerRender(file,P.MODEL_TIERS[tier].pdf.s,qualities);
          blobs=new Map(group.map((t,i)=>[t,buffers[i]?new Blob([buffers[i]],{type:'application/pdf'}):null]));
        }catch(_){blobs=null;}
      }
      if(!blobs)blobs=await onMain(()=>fallbackGroup(group));
      const records=[];
      group.forEach(t=>{const b=blobs.get(t)||null;memSet(key(t),b);records.push({key:key(t),blob:b});});
      dbPut(records);
    })().finally(()=>pending.delete(groupKey)));
    await pending.get(groupKey);
    const out=memGet(key(tier));
    return out===undefined?null:out;
  }

  // ---- arka plan ön-hazırlığı
  const warmQueue=[];let warming=false;
  const idle=fn=>typeof global.requestIdleCallback==='function'?global.requestIdleCallback(fn,{timeout:3000}):setTimeout(fn,300);
  /* warm(entries): [{file,tier,fallbackGroup}] — yalnız istenen kademenin ölçek grubu
     (planlayıcının ilk deneyeceği grup) arka planda hazırlanır. Aynı istek planlayıcıdan
     gelirse bekleyen iş paylaşılır; iş tekrarlanmaz. cancelWarm() kuyruğu boşaltır
     (pencere gönderilmeden kapanınca); çalışan iş biter ve önbelleğe girer. */
  function warm(entries){
    // Yalnız PDF'ler ve yalnız işçi havuzu varken: ana iş parçacığında arka plan render
    // arayüzü dondurur; görseller gönderim anında zaten hızlı küçülür.
    if(pool.broken)return;
    (entries||[]).forEach(e=>{const f=e&&e.file;if(f&&isPdf(f)&&f.size>=WARM_MIN_FILE_BYTES)warmQueue.push(e);});
    if(!warming&&warmQueue.length){warming=true;idle(runWarm);}
  }
  async function runWarm(){
    const floor=P.MODEL_TIERS.length-1;
    try{
      while(warmQueue.length){
        const batch=warmQueue.splice(0,POOL_SIZE);
        await Promise.all(batch.map(async e=>{try{await variant(e.file,Math.max(0,Math.min(floor,Number(e.tier)||0)),e.fallbackGroup);}catch(_){}}));
      }
    }finally{warming=false;}
  }

  function cancelWarm(){warmQueue.length=0;}

  global.BLPricingRenderService=Object.freeze({variant,warm,cancelWarm,fileHash,poolSize:POOL_SIZE,
    // Tanı/test: işçi havuzunu kapatıp ana iş parçacığı yedeğini zorlar.
    _debug:{get broken(){return pool.broken;},disableWorkers(){pool.broken=true;terminateAll();},memoryBytes:()=>memoryBytes,clearMemory(){memory.clear();memoryBytes=0;},
      async resetStore(){memory.clear();memoryBytes=0;const d=await db();if(d)d.close();dbPromise=null;await new Promise(r=>{const q=global.indexedDB.deleteDatabase('buyerlog-pricing-derived');q.onsuccess=q.onerror=q.onblocked=()=>r();});}}});
})(typeof window!=='undefined'?window:globalThis);
