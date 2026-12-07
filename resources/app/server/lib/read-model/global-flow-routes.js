'use strict';
/* POST /api/read-model/global-flow/model — Küresel Akış Haritası okuma modeli (#1075).
 *
 * İstek: { version:1, source:'backlog', query:{…backlogExportQueryParams} }
 *   `query`, /api/backlog-export?projection=global-flow ile aynı parametrelerdir;
 *   seçenekler GET rotasıyla birebir aynı kurulur (backlogExportOptions; eşitlik
 *   tests/read-model-global-flow-route.test.js bekçisiyle server.js'e karşı
 *   sabitlenir), aynı compute okuma servisi ve önbelleğiyle kullanıcının Backlog
 *   harita projeksiyonu alınır. Global 100 MB JSON ayrıştırıcısından önce kaydolur:
 *   yetki gövdeden önce, rota kendi küçük gövde sınırını uygular.
 * Yanıt (200, gzip JSON): public/overview-global-flow.js encodeReadModelRecords
 *   { version, source, sourceRevision, fields, priorityFields, count, rows:[[…]] }
 *   + ETag ve X-Read-Model-Timing başlıkları. If-None-Match aynı ETag'i taşırsa 304.
 * Yetki: Backlog alanı (requireArea) + assertSourceFilters; satır kapsamı
 *   projeksiyonun kendisinden gelir (kapsam dışı satır projeksiyona girmez).
 * Hatalar: 400 READ_MODEL_QUERY_INVALID · 409 COMPUTE_STALE_GENERATION (3 denemeden sonra) /
 *   SOURCE_FILTER_REQUIRED · 503 COMPUTE_QUEUE_BUSY — apiError biçiminde.
 * Hesap okuma modeli işçisinde yapılır. Sonuç (gzip kayıt yükü) girdi KİMLİĞİYLE yeniden
 * kullanılır: compute okuma koruyucusunun damgası (kullanıcı, yetki hash'i, kaynak nesli,
 * ortak override/takvim revizyonları + gün = computeReadContext) + projeksiyon parametreleri
 * + gün. Bu, compute okuma servisinin kendi anahtarının ([damga, görev, parametreler])
 * üst kümesidir; o önbellek 60 sn TTL ile düşünce (Genel Bakış'a dönüş) projeksiyon ve kayıtlar
 * yeniden hesaplanmaz. Kapsam (kullanıcı + parametreler) başına yalnız en yeni kimlik tutulur;
 * toplam kayıt/bayt sınırlıdır (30k: ~1,9 MB gzip). İsabet de yanıt öncesi damgayı yeniden
 * doğrular (yetki/nesil değiştiyse 409 → yeniden deneme). ETag yanıt baytlarının özetidir:
 * aynı içerik yeniden hesaplansa da istemcinin If-None-Match'i gövdesiz 304 alır.
 */
const STALE_ATTEMPTS=3;
const QUERY_KEYS=Object.freeze(['format','retailFrom','retailTo','inStoreFrom','inStoreTo','exFactoryFrom','exFactoryTo','buyerGrup','groupBy','dimFilters','analysisFilters','antrepoFrom','antrepoTo','antrepoDateLevels','sourceColumns','projection','previewLimit']);
const MAX_VALUE_LENGTH=256*1024;

function invalid(detail){return Object.assign(new Error('Geçersiz harita modeli isteği. / Invalid map model request.'),{code:'READ_MODEL_QUERY_INVALID',statusCode:400,detail});}
// Yalnız backlog-export'un okuduğu metin parametreleri kabul edilir.
function normalizeRequest(body){
  const value=body&&typeof body==='object'?body:{};
  if(value.version!==1)throw invalid('version');
  if((value.source||'backlog')!=='backlog')throw invalid('source');
  const raw=value.query&&typeof value.query==='object'&&!Array.isArray(value.query)?value.query:{},query={};
  for(const [key,item] of Object.entries(raw)){
    // Backlog'un yalnız istemci tarafı parametreleri (ör. lazyDimensions) yok sayılır.
    if(!QUERY_KEYS.includes(key)||item==null)continue;
    if(typeof item!=='string'&&typeof item!=='number'&&typeof item!=='boolean')throw invalid('query.'+key);
    const text=String(item);if(text.length>MAX_VALUE_LENGTH)throw invalid('query.'+key);
    query[key]=text;
  }
  return query;
}
// server.js GET /api/backlog-export içindeki satır içi seçenek nesnesinin aynısı.
function backlogExportOptions(q){
  let dimFilters={};try{dimFilters=JSON.parse(q.dimFilters||'{}');}catch{}
  return {retailFrom:q.retailFrom,retailTo:q.retailTo,inStoreFrom:q.inStoreFrom,inStoreTo:q.inStoreTo,exFactoryFrom:q.exFactoryFrom,exFactoryTo:q.exFactoryTo,buyerGrup:q.buyerGrup,groupBy:String(q.groupBy||'').split(',').filter(Boolean),dimFilters,analysisFilters:q.analysisFilters,antrepoFrom:q.antrepoFrom,antrepoTo:q.antrepoTo,antrepoDateLevels:q.antrepoDateLevels?String(q.antrepoDateLevels).split(',').filter(Boolean):undefined};
}
const dayKey=(now=new Date())=>`${now.getFullYear()}-${now.getMonth()+1}-${now.getDate()}`;
const RESULT_CACHE_LIMITS=Object.freeze({maxEntries:4,maxBytes:16*1024*1024});
// Kimlik → sonuç. Aynı kapsamın (kullanıcı + parametreler) yeni kimliği eskisinin yerini alır.
function createResultCache({maxEntries,maxBytes}=RESULT_CACHE_LIMITS){
  const entries=new Map();let bytes=0;
  const remove=key=>{const entry=entries.get(key);if(!entry)return;entries.delete(key);bytes-=entry.bytes;};
  return {
    get(key){const entry=entries.get(key);if(!entry)return null;entries.delete(key);entries.set(key,entry);return entry.value;},
    put(key,scope,value){
      for(const [other,entry] of entries)if(entry.scope===scope)remove(other);
      const size=value.buffer.byteLength;if(size>maxBytes)return;
      entries.set(key,{scope,value,bytes:size});bytes+=size;
      while(entries.size>maxEntries||bytes>maxBytes)remove(entries.keys().next().value);
    },
    stats:()=>({entries:entries.size,bytes,maxEntries,maxBytes}),
  };
}

function registerGlobalFlowRoutes(app,deps){
  const {userAccess,assertSourceFilters,prepareComputeBacklog,backlogReadConsumer,apiError,sendComputedResponse}=deps;
  // Kayıt, compute okuma servisi kurulmadan önce yapılır; servis ilk istekte alınır.
  const computeReads=()=>deps.getComputeReads();
  const json=require('express').json({limit:'512kb'});
  const runCompute=deps.runReadModelCompute||((task,payload,options)=>require('./read-model-pool').getReadModelPool().run(task,payload,options));
  // Kimlik damgası compute okuma servisinin kullandığı koruyucudan alınır; yoksa önbellek kapalıdır.
  const readGuard=()=>typeof deps.getComputeReadGuard==='function'?deps.getComputeReadGuard():null;
  const results=createResultCache(deps.resultCacheLimits||RESULT_CACHE_LIMITS);
  const counters={requests:0,computed:0,reused:0};
  async function recordsFor(lease,signal){
    const source=lease.value&&lease.value.buffer;
    if(!source)throw Object.assign(new Error('Backlog projeksiyonu boş. / Backlog projection is empty.'),{code:'COMPUTE_WORKER_FAILED',statusCode:500});
    // Projeksiyon Buffer'ı compute okuma önbelleğiyle paylaşılır: aktarım için kopyalanır.
    const bytes=Uint8Array.from(Buffer.isBuffer(source)?source:Buffer.from(source));
    const uncompressed=Number(lease.value.uncompressedBytes)||bytes.byteLength*8;
    const result=await runCompute('global-flow-records',{buffer:bytes.buffer},{signal,ownerKey:'read-model',generation:'1',inputBytes:bytes.byteLength,estimatedBytes:64*1024*1024+uncompressed*4,transferList:[bytes.buffer]});
    try{
      const value=result.value;
      if(!value||!value.buffer)throw Object.assign(new Error('Hesaplama işçisi tamamlanamadı. / Compute worker failed.'),{code:'COMPUTE_WORKER_FAILED',statusCode:500});
      const buffer=Buffer.from(value.buffer.buffer?value.buffer.buffer:value.buffer,value.buffer.byteOffset||0,value.buffer.byteLength);
      // ETag: yanıt baytlarının özeti. İstemci öncelik değişiminde koşullu ister; içerik aynıysa
      // (yeniden hesaplanmış olsa bile) gövdesiz 304 alır.
      const etag=`"gf-${require('node:crypto').createHash('sha256').update(buffer).digest('hex').slice(0,32)}"`;
      counters.computed++;
      return {buffer,uncompressedBytes:value.uncompressedBytes,count:value.count,timing:value.timing,etag};
    }finally{result.release?.();}
  }
  app.post('/api/read-model/global-flow/model',userAccess.requireArea('backlog'),(req,res,next)=>json(req,res,error=>{
    if(!error)return next();
    const tooLarge=error.type==='entity.too.large';
    return res.status(tooLarge?413:400).set('Cache-Control','no-store').json({ok:false,code:tooLarge?'READ_MODEL_BODY_TOO_LARGE':'READ_MODEL_BODY_INVALID',
      error:tooLarge?'İstek gövdesi çok büyük.':'İstek gövdesi geçerli JSON değil.',errorEn:tooLarge?'Request body is too large.':'Request body is not valid JSON.'});
  }),async(req,res)=>{
    const consumer=backlogReadConsumer(req,res);
    try{
      counters.requests++;
      const q=normalizeRequest(req.body);
      assertSourceFilters(['backlog'],req);await prepareComputeBacklog(req);
      if(consumer.signal.aborted)return;
      const params={options:backlogExportOptions(q),sourceColumns:String(q.sourceColumns||'').split(',').map(value=>value.trim()).filter(Boolean),previewLimit:Math.min(500,Math.max(0,Number(q.previewLimit)||0)),includeSourceDetails:false,mapProjection:true};
      for(let attempt=1;;attempt++){
        // Projeksiyon edinimi de denemenin içindedir: compute okuma servisi
        // hazırlık sırasında nesil değişirse COMPUTE_STALE_GENERATION fırlatır.
        let lease=null,handed=false;
        try{
          // Damga, compute okuma servisinin kendi damgasıyla aynı tikte alınır (arada await yok).
          const guard=readGuard(),captured=guard?guard.capture(req,'backlog'):null;
          const identity=captured?JSON.stringify([captured.key,params,dayKey()]):null;
          let out=identity?results.get(identity):null,cached=Boolean(out);
          if(cached)counters.reused++;
          else{
            lease=await computeReads().run(req,'backlog','backlog-export',params,{cache:true,signal:consumer.signal});
            out=await recordsFor(lease,consumer.signal);
            if(consumer.signal.aborted)return;
            // Sonuç yalnız damga hesap boyunca değişmediyse bu kimlikle saklanır.
            lease.assertResponse?.();captured?.assertResponse();
            if(identity)results.put(identity,JSON.stringify([captured.userId,params]),out);
          }
          if(consumer.signal.aborted)return;
          const assertResponse=()=>{lease?.assertResponse?.();captured?.assertResponse();};
          assertResponse();
          if(String(req.headers?.['if-none-match']||'')===out.etag)
            return res.status(304).set('Cache-Control','no-store').set('ETag',out.etag).end();
          handed=true;
          return sendComputedResponse(req,res,{value:out,assertResponse,release:()=>lease?.release()},
            {headers:{'ETag':out.etag,'X-Read-Model-Timing':JSON.stringify({count:out.count,...(out.timing||{}),...(cached?{cached:true}:{})})}});
        }catch(err){
          if(err?.code!=='COMPUTE_STALE_GENERATION'||attempt>=STALE_ATTEMPTS||res.headersSent||consumer.signal.aborted)throw err;
        }finally{if(!handed)lease?.release();}
      }
    }catch(err){if(!consumer.signal.aborted)apiError(res,err,'Harita okuma modeli hazırlanamadı.');}
    finally{consumer.dispose();}
  });
  return {stats:()=>({...counters}),cacheStats:()=>results.stats()};
}
module.exports=registerGlobalFlowRoutes;
module.exports.normalizeRequest=normalizeRequest;
module.exports.QUERY_KEYS=QUERY_KEYS;
module.exports.backlogExportOptions=backlogExportOptions;
module.exports.createResultCache=createResultCache;
module.exports.RESULT_CACHE_LIMITS=RESULT_CACHE_LIMITS;
