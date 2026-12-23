/* Buyer Log v4.07 — shared quotations, status lifecycle and record-level editing permissions */
(() => {
  'use strict';

  const STORAGE_KEY = 'lcw.quotations.v1';
  const MIGRATION_KEY = 'lcw.quotations.serverMigrated.v4.07';
  const COLUMN_WIDTHS_KEY = 'lcw.quotations.columnWidths.v1';
  const LEGACY_DROP_DETACH_KEY = 'lcw.quotations.dropDetached.v2.82';
  const NOTEBOOK_DETACH_KEY = 'lcw.quotations.notebookDetached.v4.76';
  const qColumnDefaults = Object.freeze({model:260,category:140,manufacturer:180,target:125,best:190,price:170,approved:90});
  const qColumnMinimums = Object.freeze({model:110,category:80,manufacturer:100,target:90,best:130,price:125,approved:64});
  let qColumnWidths = null;
  let qState = null;
  let qProfiles = [];
  // Fiyat Masası ekibi (Moderatör yönetir; sunucu quotations-store.loadTeam ile aynı kural).
  let qTeam = {members:{},revision:0};
  // Oturumdaki kullanıcının Koleksiyon izinleri (sahip → view|edit); sunucunun canEdit kuralıyla aynı.
  let qCollectionAccess = {};
  let qHydrated = false;
  let qReady = null;
  let qSaveQueue = Promise.resolve();
  let qSaveFailureSerial=0,qSaveFailureError=null;
  let qStatusFilter = 'active';
  let qActiveSource = 'collection';
  let qActiveId = null;
  let qDragId = null;
  let qDragMoved = false;
  let qWorkspaceMounted = false;
  let qWorkspaceMode = '';
  let qWorkspaceSelectedLineId = '';
  let qPricingHistoryRows = null;
  let qPricingHistorySelected = null;
  const qTableStates = new Map();
  let qTableFilterPanel = null;
  let qTableFilterDocHandler = null;

  const qNow = () => new Date().toISOString();
  const qId = prefix => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
  const qLang = (tr,en) => (typeof appLang !== 'undefined' && appLang === 'en') ? en : tr;
  const qNorm = value => String(value == null ? '' : value).trim();
  const parseTableSearchTerms=globalThis.BLTableSearch.parseTerms;
  const tableSearchMatches=globalThis.BLTableSearch.matches;
  const qEsc = value => typeof escapeHtml === 'function' ? escapeHtml(String(value == null ? '' : value)) : String(value == null ? '' : value)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  const qCurrentUser = () => (typeof state!=='undefined'&&state.currentUser)||window.BL_USER_CONTEXT||{};
  const qCurrentUserId = () => qNorm(qCurrentUser()?.id);
  const qIsModerator = () => qCurrentUser()?.role==='moderator';

  // Alternatif fiyatlar (bkz. server/lib/quotations-store.js normalizeOptions).
  function qNormalizeOptions(list){
    return (Array.isArray(list)?list:[]).slice(0,10).map(option=>({id:qNorm(option?.id)||qId('opt'),label:qNorm(option?.label).slice(0,120),price:qNorm(option?.price).slice(0,120),note:qNorm(option?.note).slice(0,500)})).filter(option=>option.label||option.price||option.note);
  }
  /* Üreticisi henüz seçilmemiş modeller (bkz. server/lib/quotations-store.js
     normalizeModels). Send to Pricing üretici seçmeden talep açabilir; ilk
     üretici satırı eklenince model bu listeden düşer. */
  const Q_MODEL_FIELDS=['modelKey','rowId','orderCode','plmId','modelCode','license','category','colour','fabric','season','picture','inStoreMonth','quantity','targetPrice'];
  function qModelSeed(item){
    const seed={};Q_MODEL_FIELDS.forEach(key=>{seed[key]=key==='rowId'?((item?.rowId!==null&&item?.rowId!==''&&Number.isFinite(Number(item?.rowId)))?Number(item.rowId):null):key==='quantity'?qNumOrNull(item?.quantity):qNorm(item?.[key]);});
    return seed;
  }
  function qNormalizeModels(list){
    const seen=new Set();
    return (Array.isArray(list)?list:[]).filter(Boolean).map(qModelSeed).filter(seed=>seed.modelKey&&!seen.has(seed.modelKey)&&seen.add(seed.modelKey));
  }
  function qPruneModels(req){
    const lined=new Set((req?.items||[]).map(item=>item.modelKey));
    if(req)req.models=(req.models||[]).filter(model=>!lined.has(model.modelKey));
    return req;
  }
  function qNormalizeRequest(req){
    const current=qCurrentUser();
    const created=req?.createdAt||qNow();
    const ownerId=qNorm(req?.ownerId)||qNorm(current?.id);
    return {
      id:qNorm(req?.id)||qId('quotation'),
      source:req?.source==='cp'?'cp':'collection',
      origin:req?.origin==='manual-collection'?'manual-collection':'',
      createdAt:created,updatedAt:req?.updatedAt||created,
      status:req?.status==='closed'?'closed':'active',closedAt:req?.status==='closed'?qNorm(req?.closedAt||req?.updatedAt||created):'',
      ownerId,ownerName:qNorm(req?.ownerName)||qNorm(current?.displayName||current?.username||ownerId),
      editorIds:[...new Set((Array.isArray(req?.editorIds)?req.editorIds:[]).map(qNorm).filter(id=>id&&id!==ownerId))],
      private:req?.private===true,
      note:qNorm(req?.note).slice(0,10000),
      capacityConfirmed:!!req?.capacityConfirmed,
      // Elle verilen ad ve dikkat rengi; yalnız /label ucu yazar (sunucu tam kayıt kaydında korur).
      name:qRequestNameValue(req?.name),color:qRequestColorValue(req?.color),
      manufacturers:Array.isArray(req?.manufacturers)?req.manufacturers.map(m=>({name:qNorm(m?.name),email:qNorm(m?.email)})).filter(m=>m.name):[],
      // Fiyat talebinden silinmiş model satırları (removed, v2026-12-02) istemcide hiç görünmez: Masa, Koleksiyon
      // yansıması ve dışa aktarımlar onları okumaz. Sunucu ve Shared Hub işaretli satırı taşımaya devam eder.
      items:Array.isArray(req?.items)?req.items.filter(item=>item&&!item.removed).map(item=>({
        id:qNorm(item.id)||qId('quote-line'),modelKey:qNorm(item.modelKey),rowId:(item.rowId!==null&&item.rowId!==''&&Number.isFinite(Number(item.rowId)))?Number(item.rowId):null,
        orderCode:qNorm(item.orderCode),plmId:qNorm(item.plmId),modelCode:qNorm(item.modelCode),license:qNorm(item.license),
        category:qNorm(item.category),colour:qNorm(item.colour),fabric:qNorm(item.fabric),season:qNorm(item.season),
        picture:qNorm(item.picture),inStoreMonth:qNorm(item.inStoreMonth),quantity:qNumOrNull(item.quantity),targetPrice:qNorm(item.targetPrice),
        manufacturer:qNorm(item.manufacturer),manufacturerEmail:qNorm(item.manufacturerEmail),price:qNorm(item.price),approved:!!item.approved,dropped:!!item.dropped,
        priceLabel:qNorm(item.priceLabel).slice(0,120),priceNote:qNorm(item.priceNote).slice(0,500),options:qNormalizeOptions(item.options),
        // Fiyat Defteri alanları sunucu tarafından yazılır; istemci yalnız taşır.
        carriedFrom:qNormalizeCarried(item.carriedFrom),
        rev:Number.isFinite(Number(item.rev))&&Number(item.rev)>0?Math.floor(Number(item.rev)):0,updatedAt:qNorm(item.updatedAt),updatedBy:qNorm(item.updatedBy),
        history:Array.isArray(item.history)?item.history.filter(event=>event&&typeof event==='object'&&event.type).slice(-200):[],
      })).filter(item=>item.modelKey&&item.manufacturer):[],
      models:qNormalizeModels(req?.models),
      sortOrder:Number.isFinite(Number(req?.sortOrder))?Number(req.sortOrder):0,
      round:Number.isFinite(Number(req?.round))&&Number(req.round)>=1?Math.floor(Number(req.round)):1,
      rounds:Array.isArray(req?.rounds)?req.rounds.filter(round=>round&&typeof round==='object').slice(-50):[],
    };
  }
  const Q_COLOR_LABELS={red:['Kırmızı','Red'],amber:['Sarı','Amber'],green:['Yeşil','Green'],blue:['Mavi','Blue'],brown:['Kahverengi','Brown'],slate:['Gri','Grey']};
  function qRequestNameValue(value){const engine=globalThis.BLPricingWorkspaceEngine;return engine?.requestName?engine.requestName(value):qNorm(value).replace(/\s+/g,' ').slice(0,120);}
  function qRequestColorValue(value){const engine=globalThis.BLPricingWorkspaceEngine;const key=qNorm(value).toLowerCase();return engine?.requestColor?engine.requestColor(key):(Q_COLOR_LABELS[key]?key:'');}
  function qRequestColors(){return globalThis.BLPricingWorkspaceEngine?.REQUEST_COLORS||Object.keys(Q_COLOR_LABELS);}
  /* Satır → talep sahibi. Koleksiyon satır kimlikleri kullanıcı başına 1'den
     başlar; başka bir buyer'ın talebindeki rowId 5, bakan kişinin kendi 5
     numaralı satırı DEĞİLDİR. Eşleme bu yüzden daima sahip üzerinden yapılır. */
  const qItemOwners=new WeakMap();
  function qTrackOwners(req){(req?.items||[]).forEach(item=>{if(item&&typeof item==='object')qItemOwners.set(item,qNorm(req.ownerId));});return req;}
  function qLineOwnerId(line){
    if(!line||typeof line!=='object')return '';
    if(qItemOwners.has(line))return qItemOwners.get(line);
    const owner=(qState?.requests||[]).find(req=>(req.items||[]).includes(line));
    return owner?qNorm(owner.ownerId):'';
  }

  function qLoad(){
    if(qState) return qState;
    let parsed=qReadLocalCache();
    if(!parsed)try{parsed=JSON.parse(BLStorage.getItem(STORAGE_KEY)||'null');}catch(e){}
    if(!parsed||!Array.isArray(parsed.requests))parsed={version:2,requests:[]};
    qState={version:2,requests:parsed.requests.filter(Boolean).map(qNormalizeRequest).map(qTrackOwners)};
    return qState;
  }
  /* YEREL ÖNBELLEK (v2026-12-01). Sunucuya ulaşılamayan açılışta gösterilen önbellektir;
     kaydın kaynağı sunucuya giden satır olaylarıdır (qLoad oturumda bir kez okur).
     Eskiden tek anahtar (lcw.quotations.v1) her fiyat girişinde tüm taleplerle iki kez
     baştan yazılıyordu: Fiyat Masası'nda Enter başına ~50 ms takılma; veri büyüdükçe
     daha da uzun. Artık:
     - Talep başına bir anahtar (lcw.quotations.v2.req.<id>) + sıra dizini; yalnız
       içeriği değişen talep yeniden yazılır (son yazılan metinle karşılaştırılır).
     - Yazım ilk çağrıdan kısa süre sonra, tarayıcı boştayken ve ~6 ms'lik dilimlerle
       yapılır; yazım sürerken gelen değişiklik bir sonraki tura kalır.
     - Sayfa gizlenir/kapanırken bekleyen yazım tek seferde, hemen tamamlanır.
     - Anahtarlar kullanıcıya özeldir (user-storage.js); eski cihaz geneli v1 anahtarı
       ilk başarılı yazımda kaldırılır.
     Zamanlayıcı olmayan ortamda (testler) eskisi gibi anında yazar. */
  const STORAGE_INDEX_KEY='lcw.quotations.v2.index',STORAGE_REQUEST_PREFIX='lcw.quotations.v2.req.';
  const Q_PERSIST_DELAY_MS=1500,Q_PERSIST_SLICE_MS=6;
  const qPersistWritten=new Map();
  let qPersistPending=false,qPersistTimer=null,qPersistRun=null,qPersistLegacyCleared=false,qPersistFailNoticeAt=0;
  function qReadLocalCache(){
    try{
      const index=JSON.parse(BLStorage.getItem(STORAGE_INDEX_KEY)||'null');
      if(!index||!Array.isArray(index.ids))return null;
      const requests=[];
      index.ids.forEach(id=>{const raw=BLStorage.getItem(STORAGE_REQUEST_PREFIX+id);if(raw==null)return;try{const req=JSON.parse(raw);if(req&&typeof req==='object'){requests.push(req);qPersistWritten.set(String(id),raw);}}catch(_){}});
      qPersistLegacyCleared=true;
      return {version:2,requests};
    }catch(_){return null;}
  }
  function qPersistFailed(){
    const now=Date.now();if(now-qPersistFailNoticeAt<10000)return;qPersistFailNoticeAt=now;
    if(typeof showToast==='function')showToast(qLang('Fiyat çalışmaları yerel önbelleğe kaydedilemedi.','Quotations could not be cached locally.'));
  }
  // Tek tur: sıradaki talepleri yazar; süre biterse kaldığı yerden devam etmek üzere false döner.
  // Tur, başladığı andaki talep listesinin kopyası üzerinde ilerler (araya giren ekleme/silme
  // sırayı kaydırmaz); tur sırasında gelen değişiklik qPersistPending ile yeni tura kalır.
  function qPersistStep(run,hasTime){
    const requests=run.list||(run.list=qLoad().requests.slice());
    while(run.index<requests.length){
      if(hasTime&&!hasTime())return false;
      const req=requests[run.index++],id=String(req?.id||'');if(!id||run.seen.has(id))continue;
      run.seen.add(id);run.ids.push(id);
      const raw=JSON.stringify(req);
      if(qPersistWritten.get(id)===raw)continue;
      try{BLStorage.setItem(STORAGE_REQUEST_PREFIX+id,raw);qPersistWritten.set(id,raw);}catch(_){run.failed=true;}
    }
    const keep=run.seen;
    try{
      BLStorage.setItem(STORAGE_INDEX_KEY,JSON.stringify({version:2,ids:run.ids}));
      [...qPersistWritten.keys()].forEach(id=>{if(!keep.has(id)){BLStorage.removeItem(STORAGE_REQUEST_PREFIX+id);qPersistWritten.delete(id);}});
      if(!run.failed&&!qPersistLegacyCleared){BLStorage.removeItem(STORAGE_KEY);qPersistLegacyCleared=true;}
    }catch(_){run.failed=true;}
    if(run.failed)qPersistFailed();
    return true;
  }
  function qPersistLocalNow(){
    qPersistPending=false;
    if(qPersistTimer){clearTimeout(qPersistTimer);qPersistTimer=null;}
    qPersistRun=null;
    const run={index:0,ids:[],seen:new Set(),failed:false,list:null};
    qPersistStep(run,null);
    return !run.failed;
  }
  function qPersistSlice(deadline){
    if(!qPersistRun)return;
    const run=qPersistRun,started=Date.now();
    const hasTime=()=>deadline&&typeof deadline.timeRemaining==='function'&&!deadline.didTimeout?deadline.timeRemaining()>1:Date.now()-started<Q_PERSIST_SLICE_MS;
    if(!qPersistStep(run,hasTime)){qPersistIdle(qPersistSlice);return;}
    if(qPersistRun!==run)return;
    qPersistRun=null;
    if(qPersistPending){qPersistPending=false;qPersistLocal();}
  }
  function qPersistIdle(work){
    if(typeof requestIdleCallback==='function')requestIdleCallback(work,{timeout:1000});
    else setTimeout(()=>work(null),0);
  }
  /* GÜNCEL KAYIT KURALI (v2026-12-02, kullanıcı kararı). Aynı Koleksiyon modeli × üretici hücresi birden
     çok fiyat talebi kaydında olabilir (yeniden teklif). Güncel satır, o hücreyi içeren en son AÇILAN
     (createdAt) kayıttaki satırdır; eski kayıtlar fiyat geçmişi olarak aynen kalır. Koleksiyon'a fiyat ve
     onaylı üretici yalnız güncel satırdan yansır; Koleksiyon'dan elle giriş güncel kayda yazılır; Koleksiyon
     sayaçları ve Analiz yalnız güncel satırları sayar. Eski kayıtta düzenleme güncel fiyatı değiştirmez. */
  let qStateVersion=0,qCurrentIndexCache={version:-1,rows:null,rowCount:-1,map:null,keys:null};
  function qNormalizeCarried(value){
    if(!value||typeof value!=='object')return null;
    const requestId=qNorm(value.requestId).slice(0,160),lineId=qNorm(value.lineId).slice(0,160),price=qNorm(value.price).slice(0,120),at=qNorm(value.at).slice(0,80),source=value.source==='collection'?'collection':'quotation';
    return price?{requestId,lineId,price,at,source}:null;
  }
  /* Güncel kayıt kuralı (v2026-12-02): bir modelin GÜNCEL kaydı, o modeli içeren en son AÇILAN
     (createdAt|id) Koleksiyon fiyat talebidir; eski kayıtlardaki satırları fiyat geçmişidir.
     Model bazında karar verilir: onay da kayıt içinde tektir, böylece bir model için Koleksiyon'a
     yalnız tek kayıt fiyat ve onay yazar. Koleksiyon'dan elle girilen fiyatların ortak kovası
     (origin=manual-collection) karara katılmaz: Koleksiyon değeri o yolda zaten doğrudan yazılır. */
  /* Model kimliği çözümlenmiş Koleksiyon satırıdır (qFindCollectionRow ile aynı yeniden bağlama kuralı): kutudan
     yeni kimlikle dönmüş modelin eski kaydı (rowId 7) ile yeni kaydı (rowId 99) aynı modeldir. Satır bulunamazsa
     ham rowId ayrı bir ad alanında kalır; böylece silinmiş modelin numarası başka canlı modelle karışmaz. */
  function qResolveCurrentKey(req,line){
    const owner=qNorm(req?.ownerId);let row=null;
    try{row=qFindCollectionRow(line,owner);}catch(_){row=null;}
    if(row){const scope=qRowsForOwner(owner),id=scope?scope.idOf(row):row.id;return `${owner}|r:${id}`;}
    return `${owner}|x:${line?.rowId??qNorm(line?.modelKey)}`;
  }
  function qCurrentKey(req,line){
    const keys=qCurrentLineIndex()&&qCurrentIndexCache.keys;
    return (line&&typeof line==='object'&&keys?.get(line))||qResolveCurrentKey(req,line);
  }
  function qRequestStamp(req){return `${qNorm(req?.createdAt)}|${qNorm(req?.id)}`;}
  // Talepler (qStateVersion) veya yüklü Koleksiyon satırları değişince yeniden kurulur. Üreticisiz açılan kaydın
  // modelleri (req.models) de modeli içerir: o kayıt en yeniyse eski kayıt geçmiş olur.
  function qCurrentLineIndex(){
    const rows=typeof kolRows!=='undefined'&&Array.isArray(kolRows)?kolRows:null,rowCount=rows?rows.length:-1;
    const cache=qCurrentIndexCache;
    if(cache.map&&cache.version===qStateVersion&&cache.rows===rows&&cache.rowCount===rowCount)return cache.map;
    // Fiyat/onay/drop girişi de qPersistLocal ile sürümü artırır ama hangi kaydın güncel olduğunu değiştirmez:
    // taleplerin yapısı (satır dizileri, sayıları, açılış zamanı, sahibi) aynıysa indeks yeniden kurulmaz.
    const shape=qCurrentIndexShape();
    if(cache.map&&cache.rows===rows&&cache.rowCount===rowCount&&qSameIndexShape(cache.shape,shape)){cache.version=qStateVersion;return cache.map;}
    const map=new Map(),keys=new WeakMap();
    const build=()=>(qState?.requests||[]).forEach(req=>{
      if(req?.source!=='collection'||req.origin==='manual-collection')return;
      const stamp=qRequestStamp(req);
      [...(req.items||[]),...(req.models||[])].forEach(line=>{
        if(!line||typeof line!=='object')return;
        const key=qResolveCurrentKey(req,line),prev=map.get(key);keys.set(line,key);
        if(!prev||stamp>prev.stamp)map.set(key,{stamp,request:req});
      });
    });
    qWithCollectionRead(build);
    qCurrentIndexCache={version:qStateVersion,rows,rowCount,map,keys,shape};
    return map;
  }
  function qCurrentIndexShape(){
    const out=[];
    (qState?.requests||[]).forEach(req=>{if(req?.source==='collection')out.push(req,req.items,(req.items||[]).length,req.models,(req.models||[]).length,req.createdAt,req.ownerId,req.origin);});
    return out;
  }
  function qSameIndexShape(a,b){
    if(!a||a.length!==b.length)return false;
    for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
    return true;
  }
  function qIsCurrentLine(req,line){
    if(!req||!line||req.source!=='collection')return true;
    const map=qCurrentLineIndex(),key=qCurrentIndexCache.keys?.get(line)||qResolveCurrentKey(req,line),hit=map.get(key);
    return !hit||hit.request.id===req.id;
  }
  // Eski kayıttaki satır için güncel (daha yeni) kaydı döndürür; satır güncelse null.
  function qNewerRequestFor(req,line){
    if(qIsCurrentLine(req,line))return null;
    return qCurrentLineIndex().get(qCurrentKey(req,line))?.request||null;
  }
  // Yeni kayda taşınacak önceki teklif: modelin güncel kaydındaki bu üreticinin geçerli fiyatı.
  // Yeni kaydın açılış zamanı mevcut kayıtlardan kesin büyüktür: aynı milisaniyede açılan iki kayıtta
  // güncel kayıt rastgele id son ekine kalmaz (açılış sırası = güncellik sırası).
  function qNextCreatedAt(){
    let latest=0;(qState?.requests||[]).forEach(req=>{const t=Date.parse(req?.createdAt||'');if(Number.isFinite(t)&&t>latest)latest=t;});
    const now=Date.parse(qNow());
    return Number.isFinite(now)&&now>latest?qNow():new Date(latest+1).toISOString();
  }
  function qPreviousOffer(ownerId,seed,manufacturer){
    const key=qResolveCurrentKey({ownerId},seed),index=qCurrentLineIndex(),req=index.get(key)?.request;if(!req)return null;
    const name=qNorm(manufacturer).toLocaleLowerCase('tr-TR');
    const line=(req.items||[]).find(item=>qCurrentIndexCache.keys.get(item)===key&&qNorm(item.manufacturer).toLocaleLowerCase('tr-TR')===name);
    if(!line||line.dropped||!qValidPrice(line.price))return null;
    return {req,line};
  }
  function qPersistLocal(){
    qStateVersion++;
    if(typeof setTimeout!=='function'||typeof clearTimeout!=='function')return qPersistLocalNow();
    if(qPersistPending)return true;
    qPersistPending=true;
    if(qPersistRun)return true; // süren tur bitince yeniden başlar
    qPersistTimer=setTimeout(()=>{
      qPersistTimer=null;if(!qPersistPending||qPersistRun)return;
      qPersistPending=false;qPersistRun={index:0,ids:[],seen:new Set(),failed:false,list:null};
      qPersistIdle(qPersistSlice);
    },Q_PERSIST_DELAY_MS);
    return true;
  }
  function qFlushPersistLocal(){if(qPersistPending||qPersistRun)qPersistLocalNow();}
  if(typeof window!=='undefined'&&typeof window.addEventListener==='function'){
    window.addEventListener('pagehide',qFlushPersistLocal);window.addEventListener('beforeunload',qFlushPersistLocal);
    if(typeof document!=='undefined'&&typeof document.addEventListener==='function')document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')qFlushPersistLocal();});
  }
  async function qApi(path,options={}){
    const response=await fetch(path,{credentials:'same-origin',cache:'no-store',...options,headers:{...(options.body?{'Content-Type':'application/json'}:{}),...(options.headers||{})}});
    const data=await response.json().catch(()=>({}));
    if(!response.ok){const error=new Error(data.error||response.statusText||qLang('Quotation işlemi başarısız.','Quotation operation failed.'));error.code=data.code;error.status=response.status;throw error;}
    return data;
  }
  // Sunucuda artık bulunmayan alanlar temizlenir, kalanlar üzerine yazılır; nesne kimliği korunur.
  function qMergeRequestInPlace(existing,normalized){
    if(!existing||existing===normalized)return normalized;
    Object.keys(existing).forEach(key=>{ if(!Object.prototype.hasOwnProperty.call(normalized,key)) delete existing[key]; });
    Object.assign(existing,normalized);
    return existing;
  }
  /*
   * Sunucudan dönen kaydı yerel depoya yazar.
   *
   * NESNE KİMLİĞİ KORUNUR. Eskiden st.requests[index] yeni bir nesneyle
   * DEĞİŞTİRİLİYORDU; oysa ekrandaki bütün olay dinleyicileri (Drop, Onayla,
   * fiyat girişi, sil) render sırasındaki `req` nesnesini kapatıyor ve
   * getLine=id=>req.items.find(...) satırı o nesne üzerinden arıyor.
   *
   * Sonuç şu hataydı: ilk Drop çalışıyor, arka planda PUT tamamlanınca depodaki
   * nesne yenisiyle değişiyor, ekrandaki dinleyiciler ARTIK DEPODA OLMAYAN eski
   * nesneyi güncelliyordu. qRenderDetail ise qActiveRequest() ile depodaki YENİ
   * nesneyi çiziyordu — yani tıklama hiçbir şey yapmamış gibi görünüyor, ikinci
   * tıklama gerekiyordu.
   *
   * Alanları yerinde birleştirmek bu sınıfın tamamını kapatır: dinleyiciler aynı
   * nesneyi tutmaya devam eder, içeriği sunucudan gelen hâle güncellenir.
   */
  function qReplaceRequest(request){
    const normalized=qNormalizeRequest(request),st=qLoad(),index=st.requests.findIndex(item=>item.id===normalized.id);
    // Fiyat Defteri kancası (sunucu hâli + bekleyen satır değişiklikleri); bkz. qAfterServerRequest.
    const after=typeof qAfterServerRequest==='function'?qAfterServerRequest:null;
    if(index<0){st.requests.unshift(normalized);if(after)after(normalized,normalized);qPersistLocal();return normalized;}
    // Aynı talebin gönderilmemiş yapı kaydı kuyruktaysa bu (eski) yanıt onun req
    // nesnesine birleşmez: aradaki düzenleme (ör. ikinci üretici) silinmez. Sunucu
    // hâli yine hatırlanır; son kaydın yanıtı birleşir.
    const existing=qStructuralSaves.has(normalized.id)?st.requests[index]:qMergeRequestInPlace(st.requests[index],normalized);
    if(after)after(existing,normalized);
    qPersistLocal();return existing;
  }
  function qAfterServerRequest(target,serverCopy){qTrackOwners(target);qRememberServerState(serverCopy);qReapplyPendingLines(target);}
  /* FİYAT DEFTERİ — satır bazlı kaydetme.
     qServerState: sunucunun son bildirdiği hâl (satır rev'leri dahil).
     qExpectedState: sunucu hâli + kuyruktaki değişiklikler; qSave farkı buna
     göre çıkarır, aynı değişiklik iki kez gönderilmez.
     qPendingLines: henüz gönderilmemiş satır değişiklikleri. Bir yanıt talebi
     sunucu hâliyle değiştirdiğinde bu değişiklikler yeniden uygulanır; böylece
     bir yanıt beklenirken girilen ikinci fiyat ekrandan ve kuyruktan düşmez. */
  const qServerState=new Map(),qExpectedState=new Map(),qPendingLines=new Map();
  const qLineStateKeys=['price','approved','dropped'];
  const qClonePlain=value=>JSON.parse(JSON.stringify(value));
  // İki haritanın değerleri salt okunurdur (yalnız .set ile değiştirilir); tek kopya paylaşılır.
  /* Sunucu/beklenen hâl anlık görüntüsü yalnız okunan alanları taşır: satır kimliği ve tüm şekil
     alanları (qRequestShape), fiyat/onay/drop ve rev. Satır geçmişi (satır başına 200 olaya kadar),
     updatedAt/updatedBy ve tur listesi hiçbir tüketici tarafından okunmaz; her sunucu yanıtında ve
     yüklemede tüm talebin geçmişiyle kopyalanması gereksiz bekleme yaratıyordu. qRequestShape bu
     alanları zaten dışarıda bıraktığı için tam kopyayla aynı şekil metnini üretir. */
  const qSnapshotOmitItemKeys=new Set(['history','updatedAt','updatedBy']);
  function qServerSnapshot(req){
    return qClonePlain({id:req.id,note:req.note,capacityConfirmed:req.capacityConfirmed,manufacturers:req.manufacturers,models:req.models,sortOrder:req.sortOrder,
      items:(req.items||[]).map(item=>{const copy={};Object.keys(item||{}).forEach(key=>{if(!qSnapshotOmitItemKeys.has(key))copy[key]=item[key];});return copy;})});
  }
  function qRememberServerState(req){if(req?.id){const copy=qServerSnapshot(req);qServerState.set(req.id,copy);qExpectedState.set(req.id,copy);}}
  function qReapplyPendingLines(req){
    let touched=false;
    (req?.items||[]).forEach(item=>{const pending=qPendingLines.get(`${req.id}\u0000${item.id}`);if(pending){Object.assign(item,pending.patch);touched=true;}});
    if(touched)qExpectedState.set(req.id,qServerSnapshot(req));
    return req;
  }
  /* Kuyrukta gönderilmemiş yapı kaydı (tam PUT) olan talepler. PUT gövdesi görev
     çalışınca req nesnesinden kurulur; bu sırada gelen hydrate o nesneyi sunucu
     hâliyle ezerse kullanıcının düzenlemesi (ör. yeni üretici) gönderilmeden kaybolur. */
  const qStructuralSaves=new Map();
  function qStructuralSave(id,delta){const next=(qStructuralSaves.get(id)||0)+delta;if(next>0)qStructuralSaves.set(id,next);else qStructuralSaves.delete(id);}
  const qSamePriceText=(a,b)=>{const x=qMoneyNumber(a),y=qMoneyNumber(b);if(Number.isFinite(x)||Number.isFinite(y))return Number.isFinite(x)&&Number.isFinite(y)&&Math.round(x*10000)===Math.round(y*10000);return qNorm(a)===qNorm(b);};
  const qRequestShape=req=>JSON.stringify({note:req.note,capacityConfirmed:!!req.capacityConfirmed,manufacturers:req.manufacturers,models:req.models||[],sortOrder:req.sortOrder,items:(req.items||[]).map(item=>{const copy={...item};['price','approved','dropped','rev','updatedAt','updatedBy','history'].forEach(key=>delete copy[key]);return copy;})});
  function qPlanSave(req){
    const base=qExpectedState.get(req.id);
    if(!base)return {known:false,ops:[],structural:true};
    const baseItems=new Map((base.items||[]).map(item=>[item.id,item])),ops=[];
    (req.items||[]).forEach(item=>{
      const prior=baseItems.get(item.id);if(!prior)return;
      const patch={};
      if(!qSamePriceText(prior.price,item.price))patch.price=qNorm(item.price);
      if(!!prior.dropped!==!!item.dropped)patch.dropped=!!item.dropped;
      if(!!prior.approved!==!!item.approved)patch.approved=!!item.approved;
      if(Object.keys(patch).length)ops.push({lineId:item.id,patch});
    });
    const shape=qRequestShape(req),structural=shape!==qStateShape(base);
    // Yapı aynıysa beklenen hâl tam kopya yerine tabandan türetilir: yalnız fiyat/onay/drop
    // alanı değişen satır yeni nesne olur, diğerleri paylaşılır (haritalar salt okunur).
    // qPlanSave'in okuduğu her alan (satır kimliği, fiyat/onay/drop, şekil) tam kopyayla aynıdır;
    // Enter başına tüm talebin JSON kopyası (~2–3 ms, satır geçmişiyle büyür) alınmaz.
    const next=structural?qServerSnapshot(req):qExpectedFromBase(base,req);
    qStateShapes.set(next,shape);qExpectedState.set(req.id,next);
    return {known:true,ops,structural};
  }
  const qStateShapes=new WeakMap();
  function qStateShape(state){let shape=qStateShapes.get(state);if(shape==null){shape=qRequestShape(state);qStateShapes.set(state,shape);}return shape;}
  function qExpectedFromBase(base,req){
    const current=new Map((req.items||[]).map(item=>[item.id,item]));
    return {...base,items:(base.items||[]).map(item=>{
      const cur=current.get(item.id);if(!cur)return item;
      let copy=null;
      qLineStateKeys.forEach(key=>{
        const has=Object.prototype.hasOwnProperty.call(cur,key)&&cur[key]!==undefined,value=has?cur[key]:undefined;
        if(has?item[key]===value:!Object.prototype.hasOwnProperty.call(item,key))return;
        copy=copy||{...item};if(has)copy[key]=value;else delete copy[key];
      });
      return copy||item;
    })};
  }
  let qConflictNoticeAt=0;
  /* KAYIT DURUMU (v2026-11-29). Geçici hata (ağ kesintisi, 5xx, sunucunun kendi
     denemelerini tüketen çekişme 409'u) fiyatı düşürmez: değişiklik kuyrukta ve
     ekranda kalır, hücre "kaydedilmedi" işaretlenir ve artan aralıkla yeniden
     gönderilir. Çevrimdışıyken deneme sayılmaz; bağlantı gelince hemen denenir.
     Denemeler tükenirse ya da hata kalıcıysa (403/404/422) eskisi gibi sunucu
     hâline dönülür: kaydedilmemiş fiyat kaydedilmiş gibi gösterilmez. */
  const Q_RETRY_DELAYS=[2000,4000,8000,15000,30000,30000,30000,30000];
  const qSyncState={inflight:0,unsaved:new Map(),lastOkAt:0};
  function qSyncEmit(){try{window.dispatchEvent(new CustomEvent('bl:quotation-sync'));}catch(_){}}
  function qSyncStatus(){return {inflight:qSyncState.inflight,unsaved:qSyncState.unsaved.size,lastOkAt:qSyncState.lastOkAt,offline:typeof navigator!=='undefined'&&navigator.onLine===false};}
  // Gönderilemeyen yapı kaydında (ör. tablodan eklenen üretici) sunucunun henüz tanımadığı satırlar da kaydedilmemiş görünür.
  function qStructuralUnsavedLineIds(requestId){
    if(!qSyncState.unsaved.has(`${requestId}\u0000*`))return [];
    const req=qLoad().requests.find(item=>item.id===requestId);
    return (req?.items||[]).filter(item=>!qServerKnowsLine(requestId,item.id)).map(item=>item.id);
  }
  function qLineUnsaved(requestId,lineId){return qSyncState.unsaved.has(`${requestId}\u0000${lineId}`)||qStructuralUnsavedLineIds(requestId).includes(lineId);}
  function qUnsavedLines(){return [...qSyncState.unsaved.values()].flatMap(item=>item.structural?qStructuralUnsavedLineIds(item.requestId).map(lineId=>({requestId:item.requestId,lineId})):[{requestId:item.requestId,lineId:item.lineId}]);}
  const qTransientSaveError=err=>!err?.status||err.status>=500||(err.status===409&&['REVISION_CONFLICT','SHARED_WRITE_BUSY'].includes(err.code));
  function qRetryLineSoon(req,lineId,source,delay){
    const key=`${req.id}\u0000${lineId}`;
    setTimeout(()=>{if(qPendingLines.has(key)&&qSyncState.unsaved.has(key))qQueueLineOp(req,{lineId,patch:{}},source);},delay);
  }
  /* KESİNTİDE VAZGEÇMEME (v2026-12-01, P0). Ağ hatası/5xx (sunucu çöküp yeniden başlarken) kalıcı
     hata değildir: değişiklik ekranda "kaydedilmedi" olarak kalır ve en çok 30 sn aralıkla sunucu
     dönene kadar yeniden denenir; kapanış koruması bekleyen işi görür. Eskiden 8 denemeden (~2,5 dk)
     sonra sunucu hâline dönülüyor, ardışık çöküşlerde girilen fiyat siliniyordu. Gerçek çekişme
     (409) ve kalıcı hatalar (403/404/422) eskisi gibi sınırlıdır. */
  // Çevrimdışı bildirilse de zamanlayıcı kurulur: masaüstünde sunucu yereldir (ağ olmadan da dönebilir).
  const qRetryDelay=(attempt,offline=false)=>offline?Q_RETRY_DELAYS[Q_RETRY_DELAYS.length-1]:Q_RETRY_DELAYS[Math.min(Math.max(0,attempt-1),Q_RETRY_DELAYS.length-1)];
  // Uzun süren kesintide (~2,5 dk) değişiklik bırakılmaz ama kullanıcı bir kez açıkça uyarılır.
  let qLongOutageNoticeAt=0;
  function qLongOutageNotice(attempt){
    if(attempt!==Q_RETRY_DELAYS.length||Date.now()-qLongOutageNoticeAt<60000||typeof showToast!=='function')return;
    qLongOutageNoticeAt=Date.now();
    showToast(qLang('Sunucuya uzun süredir ulaşılamıyor. Kaydedilmemiş fiyatlar ekranda kırmızı işaretli korunuyor ve otomatik yeniden deneniyor; uygulamayı kapatmayın.','The server has been unreachable for a while. Unsaved prices are kept on screen marked red and retried automatically; do not close the app.'));
  }
  const qRetryAllowed=(err,attempt)=>qTransientSaveError(err)&&(err?.status!==409||attempt<=Q_RETRY_DELAYS.length);
  if(typeof window!=='undefined'&&typeof window.addEventListener==='function')window.addEventListener('online',()=>{qSyncState.unsaved.forEach(item=>{const req=qLoad().requests.find(r=>r.id===item.requestId);if(!req)return;if(item.structural)qRetryStructuralSoon(req.id,0);else qRetryLineSoon(req,item.lineId,item.source,0);});qSyncEmit();});
  // Sunucunun bildiği son hâlde bu satır yoksa (yeni eklenen üretici/model satırı) satır olayı
  // gönderilmez: satır ve fiyatı tam kayıtla (PUT) gider. Aksi hâlde sunucu 404 verir ve istemci
  // sunucu hâline dönerek eklenen üreticiyi ve fiyatlarını siler (saha, v8.0.29).
  function qServerKnowsLine(requestId,lineId){const known=qServerState.get(requestId);return !known||(known.items||[]).some(item=>item.id===lineId);}
  function qQueueLineOp(req,op,source){
    const key=`${req.id}\u0000${op.lineId}`,pending=qPendingLines.get(key);
    qPendingLines.set(key,{requestId:req.id,lineId:op.lineId,patch:{...(pending?.patch||{}),...op.patch},source:source||pending?.source||'manual'});
    return qQueue(async()=>{
      const next=qPendingLines.get(key);if(!next)return;
      qPendingLines.delete(key);
      if(!qServerKnowsLine(req.id,op.lineId)){qSyncState.unsaved.delete(key);qSendStructural(req);return;}
      const baseRev=qServerState.get(req.id)?.items?.find(item=>item.id===op.lineId)?.rev;
      qSyncState.inflight++;qSyncEmit();
      try{
        const data=await qApi(`/api/quotations/${encodeURIComponent(req.id)}/lines/${encodeURIComponent(op.lineId)}`,{method:'PATCH',body:JSON.stringify({...next.patch,baseRev:baseRev??null,source:next.source})});
        if(data.request)qReplaceRequest(data.request);
        (Array.isArray(data.affected)?data.affected:[]).forEach(item=>qReplaceRequest(item));
        if(!qPendingLines.has(key))qSyncState.unsaved.delete(key);qSyncState.lastOkAt=Date.now();
        if(data.conflict&&Date.now()-qConflictNoticeAt>4000&&typeof showToast==='function'){
          qConflictNoticeAt=Date.now();
          showToast(qLang('Bu satır başka bir kullanıcı tarafından da değiştirilmişti; önceki değer Fiyat Geçmişi’nde saklandı.','This line had also been changed by another user; the previous value is kept in Pricing History.'));
        }
      }catch(err){
        qSaveFailureSerial++;qSaveFailureError=err;
        const prior=qSyncState.unsaved.get(key),offline=typeof navigator!=='undefined'&&navigator.onLine===false;
        const attempt=(prior?.attempt||0)+(offline?0:1);
        if(qRetryAllowed(err,attempt)){
          // Değişiklik kuyruğa geri döner; bu arada girilen daha yeni değer kazanır.
          const newer=qPendingLines.get(key);
          qPendingLines.set(key,{...next,patch:{...next.patch,...(newer?.patch||{})},source:newer?.source||next.source});
          qSyncState.unsaved.set(key,{requestId:req.id,lineId:op.lineId,attempt,source:next.source});
          if(!prior&&typeof showToast==='function')showToast(qLang('Fiyat kaydedilemedi; ekranda kırmızı işaretli, otomatik yeniden deneniyor.','Price was not saved; it is marked red and will be retried automatically.'));
          qLongOutageNotice(attempt);qRetryLineSoon(req,op.lineId,next.source,qRetryDelay(attempt,offline));
          return;
        }
        // Sunucu satırı tanımıyorsa ve sunucu hâlinde de yoksa bu, gönderilememiş bir yapı değişikliğidir:
        // sunucu hâline dönülmez (satır silinirdi), tam kayıtla yeniden gönderilir.
        if(err?.status===404&&!qServerKnowsLine(req.id,op.lineId)&&(req.items||[]).some(item=>item.id===op.lineId)){qSyncState.unsaved.delete(key);qSendStructural(req);return;}
        qSyncState.unsaved.delete(key);
        if(typeof showToast==='function')showToast(err?.message||qLang('Fiyat kaydedilemedi.','Price could not be saved.'));
        // Kalıcı hata ya da tükenen yeniden deneme: ekran (açık masa dahil) kaydedilmemiş fiyatı göstermeye devam etmez.
        if(qTransientSaveError(err)||err?.status===403||err?.status===404||err?.status===409||err?.status===422){const before=qOpenWorkspaceSignature();await qHydrateShared(true);qRefreshOpenWorkspace(before);}
      }finally{qSyncState.inflight=Math.max(0,qSyncState.inflight-1);qSyncEmit();}
    });
  }
  /* KAPANIŞ KORUMASI (v2026-12-01). Gönderilmemiş, yolda olan ya da yeniden denenen fiyat
     veya yapı kaydı varken sayfa/sekme kapanırsa değişiklik sessizce kaybolurdu (kuyruk
     yalnız bellekte). Diğer modüllerle aynı yoldan (beforeunload → Electron "Kaydedilmemiş
     değişiklikler var" sorusu) kullanıcı durdurulur. Açık matris hücresindeki yazılmış
     ama henüz onaylanmamış değer pricing-desk.js'te bu kontrolden önce kuyruğa alınır. */
  function qHasUnsavedWork(){return qPendingLines.size>0||qSyncState.inflight>0||qSyncState.unsaved.size>0||qStructuralSaves.size>0||(typeof qRemovalsPending==='number'&&qRemovalsPending>0);}
  if(typeof window!=='undefined'&&typeof window.addEventListener==='function')window.addEventListener('beforeunload',event=>{if(!qHasUnsavedWork())return;event.preventDefault();event.returnValue='';});
  // Kaynak etiketi (matris, yapıştırma, Excel dönüşü…) bir sonraki qSave'deki satır olaylarına geçer.
  let qNextLineSource='';
  function qWithLineSource(source,work){const previous=qNextLineSource;qNextLineSource=source;try{return work();}finally{qNextLineSource=previous;}}
  async function qHydrateShared(force=false){
    if(qHydrated&&!force)return qLoad();
    const legacy=qLoad().requests.slice();
    try{
      let data=await qApi('/api/quotations');
      qProfiles=Array.isArray(data.profiles)?data.profiles:[];
      qTeam={members:data.team&&typeof data.team.members==='object'&&data.team.members?data.team.members:{},revision:Number(data.team&&data.team._revision)||0};
      qCollectionAccess=data.collectionAccess&&typeof data.collectionAccess==='object'?data.collectionAccess:{};
      const migrated=BLStorage.getItem(MIGRATION_KEY)==='1';
      if(!migrated&&legacy.length){
        try{
          const imported=await qApi('/api/quotations/import',{method:'POST',body:JSON.stringify({requests:legacy})});
          if(Array.isArray(imported.requests))data={...data,requests:imported.requests};
        }catch(importErr){
          // Ortak depoda zaten kayıt varsa sıradan kullanıcıların eski tarayıcı
          // önbelleğini yeniden içe aktarmasına izin verilmez. Bu durumda sunucu
          // verisini göstermeye devam et; bütün yüklemeyi yerel kopyaya düşürme.
          if(importErr?.status!==403)throw importErr;
        }
        BLStorage.setItem(MIGRATION_KEY,'1');
      }
      // Açık masanın dinleyicileri render anındaki talep nesnesini tutar; görünen içerik
      // değişmediğinde yeniden çizim yapılmaz. Yeni nesne vermek, sonraki düzenlemeyi
      // (ör. tablodan üretici ekleme) depoda olmayan nesneye yazdırır: kimlik korunur.
      // Gönderilmemiş yapı kaydı olan talep ezilmez; sunucu hâli (revler) yine
      // hatırlanır, kayıt yanıtı qReplaceRequest ile birleşir.
      const previous=new Map(qLoad().requests.map(req=>[req.id,req]));
      qServerState.clear();qExpectedState.clear();
      qState={version:2,requests:(Array.isArray(data.requests)?data.requests:[]).map(qNormalizeRequest).map(req=>{
        const existing=previous.get(req.id);previous.delete(req.id);qRememberServerState(req);
        return existing&&qStructuralSaves.has(req.id)?existing:qMergeRequestInPlace(existing,req);
      }).map(qTrackOwners)};
      qState.requests.forEach(qReapplyPendingLines);
      qHydrated=true;qPersistLocal();qSyncState.lastOkAt=Date.now();qSyncEmit();
      qProjectForeignLineEdits();
      qNotifyCollectionQuotes();
    }catch(err){
      qHydrated=true;
      if(typeof showToast==='function')showToast(qLang('Ortak quotation kayıtları yüklenemedi; yerel önbellek gösteriliyor. ','Shared quotations could not be loaded; showing the local cache. ')+(err?.message||''));
    }
    return qLoad();
  }
  /* Koleksiyon'daki Teklif & Onay şeridi / Veri Sağlığı açık teklif sayısını
     quotation verisinden okur. Ortak veri değiştiyse (talep kimliği/güncelleme
     zamanı imzası) ve Koleksiyon açıksa tablo bir kez tazelenir. */
  let qCollectionQuoteSignature='';
  function qNotifyCollectionQuotes(){
    const signature=qLoad().requests.map(req=>`${req.id}:${req.updatedAt||''}:${req.status||''}`).join('|');
    if(signature===qCollectionQuoteSignature)return;
    qCollectionQuoteSignature=signature;
    if(typeof renderKol==='function'&&document.body?.dataset?.activeTab==='koleksiyon')renderKol();
  }
  function qQueue(task){
    qSaveQueue=qSaveQueue.then(task,task);
    return qSaveQueue;
  }
  function qSave(requests=null,optionSwapId=null){
    qPersistLocal();
    const list=(Array.isArray(requests)?requests:[requests]).filter(Boolean);
    if(!list.length)return true;
    // Fiyat/onay/drop değişiklikleri satır olayı olarak gider (PATCH); yalnız
    // talep alanı (not, kapasite, üretici, satır kümesi) değiştiyse tam kayıt
    // yapılır. Fark çağrı anında çıkarılır: sonradan gelen bir yanıt bu
    // değişikliği ezemez.
    list.forEach(req=>{
      const plan=qPlanSave(req);
      let structural=plan.structural;
      plan.ops.forEach(op=>{
        // Ana fiyat ve alternatifleri aynı revizyonda değiştir. Önce PATCH gönderilirse
        // revizyon ilerler ve sunucu sonraki PUT içindeki alternatifleri reddeder.
        if(op.lineId===optionSwapId||!qServerKnowsLine(req.id,op.lineId))structural=true;
        else qQueueLineOp(req,op,qNextLineSource);
      });
      if(structural)qSendStructural(req);
    });
    return true;
  }
  /* YAPISAL KAYIT (tam PUT): üretici/model/satır kümesi, not, kapasite. Gövde gönderim anında
     req nesnesinden kurulur (o ana kadarki fiyatlar dahil). Sayaç (qStructuralSaves) kayıt
     sunucuya ulaşana ya da kalıcı hatayla bitene kadar düşmez: bu sürede hydrate yerel hâli
     ezmez ve kapanış koruması uyarır. Geçici hatada (ağ/5xx, sunucu yeniden başlıyor) talep
     başına tek zamanlayıcıyla yeniden denenir; kalıcı hatada beklenen hâl sunucu hâline
     sıfırlanır ki sonraki kayıt yapı farkını yeniden görsün. */
  const qStructuralRetries=new Map();
  function qSendStructural(req){
    if(!req?.id)return;
    qStructuralSave(req.id,1);
    qQueue(async()=>{
      // Her satır, bilinen son sunucu revizyonuyla gönderilir: başka bir
      // kullanıcının bu arada girdiği fiyat bu kayıtla ezilmez.
      // Satırın gönderilen revizyonu, yerel değerin dayandığı revizyondur (sunucunun son revizyonundan
      // büyük olamaz). Yapı kaydı beklerken gelen hydrate sunucu hâlini ilerletir ama yerel satıra
      // birleşmez; en son sunucu revizyonunu göndermek, başka kullanıcının bu arada girdiği fiyatı eski
      // yerel fiyatla ezerdi. Sunucu, eski revizyonlu satırda kendi değerini korur (reconcileLines).
      const known=new Map((qServerState.get(req.id)?.items||[]).map(item=>[item.id,item.rev||0]));
      const body={...req,items:(req.items||[]).map(item=>known.has(item.id)?{...item,rev:Math.min(known.get(item.id),Math.max(0,Number(item.rev)||0))}:item)};
      const key=`${req.id}\u0000*`;
      let data=null,err=null;
      try{data=await qApi(`/api/quotations/${encodeURIComponent(req.id)}`,{method:'PUT',body:JSON.stringify(body)});}catch(error){err=error;}
      if(!err){
        // Bekleyen bir yeniden deneme varsa tuttuğu sayaç da bırakılır (bu gönderim en güncel hâli taşıdı).
        const retry=qStructuralRetries.get(req.id);if(retry?.timer)clearTimeout(retry.timer);if(retry?.pending)qStructuralSave(req.id,-1);qStructuralRetries.delete(req.id);
        qSyncState.unsaved.delete(key);qSyncState.lastOkAt=Date.now();
        // Sayaç yanıt birleştirilmeden önce düşer: birleşme yalnız bekleyen başka yapı kaydı yoksa yapılır.
        qStructuralSave(req.id,-1);
        if(data.request)qReplaceRequest(data.request);
        // Çevrimdışıyken ana fiyat yapılan opsiyon da ancak sunucu onayından sonra yansır.
        if(data.request&&retry?.optionSwaps){
          for(const [id,price] of retry.optionSwaps){
            const saved=data.request.items.find(item=>item.id===id),live=req.items.find(item=>item.id===id);
            if(saved&&live&&qSamePriceText(saved.price,price)&&qSamePriceText(live.price,price))qWritePriceToCollection(req,live);
          }
          qRefreshCollection();
        }
        qSyncEmit();return;
      }
      qSaveFailureSerial++;qSaveFailureError=err;
      const offline=typeof navigator!=='undefined'&&navigator.onLine===false;
      const retry=qStructuralRetries.get(req.id)||{attempt:0,timer:null};
      retry.attempt+=offline?0:1;
      if(qRetryAllowed(err,retry.attempt)){
        if(!qSyncState.unsaved.has(key)&&typeof showToast==='function')showToast(qLang('Değişiklik kaydedilemedi; ekranda korunuyor, sunucu dönünce otomatik kaydedilecek.','The change was not saved; it is kept on screen and will be saved automatically when the server is back.'));
        qSyncState.unsaved.set(key,{requestId:req.id,lineId:'*',attempt:retry.attempt,structural:true});
        // Bu talep için zaten bir yeniden deneme bekliyorsa o, gönderim anındaki en güncel hâli taşır.
        // Talep başına tek bekleyen deneme sayacı tutar; o, gönderim anındaki en güncel hâli taşır.
        qLongOutageNotice(retry.attempt);
        if(retry.pending)qStructuralSave(req.id,-1);
        else{retry.pending=true;retry.timer=setTimeout(()=>qRetryStructuralNow(req.id),qRetryDelay(retry.attempt,offline));}
        qStructuralRetries.set(req.id,retry);qSyncEmit();
        return;
      }
      if(retry.timer)clearTimeout(retry.timer);if(retry.pending)qStructuralSave(req.id,-1);qStructuralRetries.delete(req.id);qSyncState.unsaved.delete(key);
      qStructuralSave(req.id,-1);
      const server=qServerState.get(req.id);if(server)qExpectedState.set(req.id,server);
      if(typeof showToast==='function')showToast((err?.message||qLang('Quotation kaydedilemedi.','Quotation could not be saved.')));
      // Sunucunun kalıcı olarak reddettiği değişiklik kaydedilmiş gibi ekranda kalmaz (satır olaylarıyla aynı kural).
      if(!qStructuralSaves.has(req.id)){const before=qOpenWorkspaceSignature();await qHydrateShared(true);qRefreshOpenWorkspace(before);}
      qSyncEmit();
    });
  }
  // Bekleyen yeniden deneme sayacı (qStructuralSave) zaten artıktır; gönderim sayacı devralır.
  function qRetryStructuralNow(requestId){
    const retry=qStructuralRetries.get(requestId);if(!retry||!retry.pending)return;
    retry.timer=null;retry.pending=false;
    const req=qLoad().requests.find(item=>item.id===requestId);
    if(!req){qStructuralRetries.delete(requestId);qSyncState.unsaved.delete(`${requestId}\u0000*`);qStructuralSave(requestId,-1);qSyncEmit();return;}
    qStructuralSave(requestId,-1);qSendStructural(req);
  }
  function qRetryStructuralSoon(requestId,delay){
    const retry=qStructuralRetries.get(requestId);if(!retry||!retry.pending)return;
    if(retry.timer)clearTimeout(retry.timer);
    retry.timer=setTimeout(()=>qRetryStructuralNow(requestId),delay);
  }

  /* MODEL SİLME / GERİ ALMA (v2026-12-02). Modelin satırları sunucuda defter olayıyla `removed` olur
     (POST /lines/removed); istemci onları göstermez. Ekrandan hemen kalkar; sunucu reddeder ya da
     ulaşılamazsa modeller geri gelir ve kullanıcı bilgilendirilir (sessiz yarım hâl yok). Talebin
     gönderilmemiş yapı kaydı varken silme yapılmaz: yoldaki tam kayıt silinen satırı geri getirebilirdi.
     Üreticisi olmayan bekleyen modeller (req.models) fiyat taşımaz; tam kayıtla listeden çıkar. */
  function qRemovalBlocked(req,lines){
    if(qStructuralSaves.has(req.id)||lines.some(line=>!qServerKnowsLine(req.id,line.id))){
      if(typeof showToast==='function')showToast(qLang('Son değişiklikler hâlâ kaydediliyor; birkaç saniye sonra yeniden deneyin.','Recent changes are still being saved; try again in a few seconds.'));
      return true;
    }
    return false;
  }
  // Kuyruktaki/yoldaki silme–geri alma isteği bekleyen iştir (kapanış koruması; kuyruğa girmeden sayılır).
  let qRemovalsPending=0;
  function qSendLinesRemoved(req,lineIds,removed){
    qRemovalsPending++;qSyncEmit();
    return qQueue(async()=>{
      try{
        const data=await qApi(`/api/quotations/${encodeURIComponent(req.id)}/lines/removed`,{method:'POST',body:JSON.stringify({lineIds,removed,source:removed?'manual':'undo'})});
        if(data.request)qReplaceRequest(data.request);
        return data;
      }finally{qRemovalsPending=Math.max(0,qRemovalsPending-1);qSyncEmit();}
    });
  }
  function qRemoveModels(req,modelKeys){
    if(!req||!qCanEditRequest(req)){qViewOnlyNotice(req);return null;}
    const keys=new Set((Array.isArray(modelKeys)?modelKeys:[]).map(qNorm).filter(Boolean));if(!keys.size)return null;
    const lines=(req.items||[]).filter(item=>keys.has(item.modelKey)),models=(req.models||[]).filter(model=>keys.has(model.modelKey));
    if(!lines.length&&!models.length)return null;
    if(qRemovalBlocked(req,lines))return null;
    const record={requestId:req.id,modelKeys:[...keys],lines:lines.map(line=>({line,index:req.items.indexOf(line)})),models:models.map(model=>({model,index:req.models.indexOf(model)}))};
    req.items=req.items.filter(item=>!keys.has(item.modelKey));
    if(models.length)req.models=req.models.filter(model=>!keys.has(model.modelKey));
    qPersistLocal();
    const rollback=error=>{
      record.lines.slice().sort((a,b)=>a.index-b.index).forEach(({line,index})=>{if(!req.items.some(item=>item.id===line.id))req.items.splice(Math.min(index,req.items.length),0,line);});
      record.models.slice().sort((a,b)=>a.index-b.index).forEach(({model,index})=>{if(!(req.models||[]).some(item=>item.modelKey===model.modelKey)){req.models=req.models||[];req.models.splice(Math.min(index,req.models.length),0,model);}});
      qPersistLocal();
      if(typeof showToast==='function')showToast(qLang('Modeller silinemedi; tabloya geri yüklendi. ','The models could not be removed; they were restored to the table. ')+(error?.message||''));
      if(typeof qRenderDetail==='function')qRenderDetail();
      return false;
    };
    const done=(async()=>{
      try{
        if(lines.length)await qSendLinesRemoved(req,lines.map(line=>line.id),true);
        // Sunucu yanıtı talebi yerinde birleştirir ve bekleyen modelleri geri getirir: yerel çıkarma yanıttan sonra yeniden uygulanır.
        if(models.length){req.models=(req.models||[]).filter(model=>!keys.has(model.modelKey));qPersistLocal();qSave(req);}
        return true;
      }catch(error){return rollback(error);}
    })();
    return {record,done};
  }
  function qRestoreModels(record){
    const req=qLoad().requests.find(item=>item.id===record?.requestId);if(!req)return null;
    if(!qCanEditRequest(req)){qViewOnlyNotice(req);return null;}
    if(qStructuralSaves.has(req.id)){qRemovalBlocked(req,[]);return null;}
    const lines=(record.lines||[]).filter(({line})=>!req.items.some(item=>item.id===line.id));
    lines.slice().sort((a,b)=>a.index-b.index).forEach(({line,index})=>req.items.splice(Math.min(index,req.items.length),0,line));
    const models=(record.models||[]).filter(({model})=>!(req.models||[]).some(item=>item.modelKey===model.modelKey)&&!req.items.some(item=>item.modelKey===model.modelKey));
    const addModels=()=>{models.forEach(({model,index})=>{if((req.models||[]).some(item=>item.modelKey===model.modelKey))return;req.models=req.models||[];req.models.splice(Math.min(index,req.models.length),0,model);});};
    addModels();
    qPersistLocal();
    const done=(async()=>{
      try{
        const data=lines.length?await qSendLinesRemoved(req,lines.map(({line})=>line.id),false):null;
        // Model bu arada aynı üreticiyle yeniden eklendiyse sunucu eski satırı geri getirmez (hücrede tek satır).
        const skipped=Array.isArray(data?.skipped)?data.skipped.length:0;
        if(skipped&&typeof showToast==='function')showToast(qLang(`${skipped} teklif satırı, model aynı üreticiyle yeniden eklendiği için geri getirilmedi.`,`${skipped} quote line(s) were not restored because the model was added again with the same manufacturer.`));
        // Yanıt bekleyen modelleri sunucu hâline döndürmüş olabilir: geri ekleme yanıttan sonra yeniden uygulanır.
        if(models.length){addModels();qPersistLocal();qSave(req);}
        return true;
      }catch(error){
        const ids=new Set(lines.map(({line})=>line.id));req.items=req.items.filter(item=>!ids.has(item.id));
        qPersistLocal();if(typeof showToast==='function')showToast(qLang('Geri alma kaydedilemedi. ','Undo could not be saved. ')+(error?.message||''));
        if(typeof qRenderDetail==='function')qRenderDetail();
        return false;
      }
    })();
    return {done};
  }
  /* KOLEKSİYON SİLME ↔ FİYAT MASASI (v2026-12-07). Koleksiyon'da silinen modellerin teklif satırları Fiyat
     Masası'ndan da kalkar; Koleksiyon kutusundan (ya da Geri Al ile) geri gelince yeniden görünür. Eşleme ve
     kural sunucuda tektir (quotations-store setCollectionRowsRemoved); burada yalnız satır kimliği ve model
     kimlik alanları gönderilir. groups: [{ownerId, anyOwner, rows}] — çoklu sahip görünümünde sahip başına. */
  const Q_COLLECTION_ROW_FIELDS=['id','plmId','PLM ID','modelKod','modelCode','Model Name','orderCode','Order Code','_sourceOrderCode'];
  function qCollectionRowRef(row,id){const out={};Q_COLLECTION_ROW_FIELDS.forEach(key=>{if(row?.[key]!=null&&row[key]!=='')out[key]=row[key];});out.id=id;return out;}
  async function qSyncCollectionRows(groups,removed){
    const payload=(Array.isArray(groups)?groups:[]).map(group=>({ownerId:qNorm(group?.ownerId),anyOwner:group?.anyOwner===true,rows:(group?.rows||[]).filter(Boolean).map(row=>qCollectionRowRef(row,row?.id))})).filter(group=>(group.ownerId||group.anyOwner)&&group.rows.length);
    if(!payload.length)return null;
    // Kuyruktaki tam kayıtlar önce sunucuya ulaşır: silmeden sonra eski kopya ekrana dönmez.
    await qFlushSaves();
    try{
      const data=await qApi('/api/quotations/collection-rows',{method:'POST',body:JSON.stringify({groups:payload,removed:removed===true})});
      (Array.isArray(data.requests)?data.requests:[]).forEach(request=>qReplaceRequest(request));
      if(data.changed){
        const search=typeof document!=='undefined'?document.getElementById('quotationSearch'):null;
        if(qWorkspaceMounted)qRenderWorkspaceAll(search?.value||'');
        if(typeof showToast==='function')showToast(removed===true
          ?qLang(`Silinen modeller Fiyat Masası'ndan da kaldırıldı (${data.changed} fiyat talebi).`,`The deleted models were also removed from the Pricing Desk (${data.changed} quotation request(s)).`)
          :qLang(`Geri yüklenen modeller Fiyat Masası'nda yeniden görünüyor (${data.changed} fiyat talebi).`,`The restored models are visible again on the Pricing Desk (${data.changed} quotation request(s)).`));
      }
      if(data.denied&&typeof showToast==='function')showToast(qLang(`${data.denied} fiyat talebini düzenleme yetkiniz olmadığı için Fiyat Masası'nda değiştirilmedi.`,`${data.denied} quotation request(s) were not changed on the Pricing Desk because you cannot edit them.`));
      if(data.skipped&&typeof showToast==='function')showToast(qLang(`${data.skipped} teklif satırı, model aynı üreticiyle yeniden eklendiği için geri getirilmedi.`,`${data.skipped} quote line(s) were not restored because the model was added again with the same manufacturer.`));
      return data;
    }catch(err){
      if(typeof showToast==='function')showToast((removed===true
        ?qLang('Modeller Koleksiyon\'da silindi ancak Fiyat Masası güncellenemedi: ','The models were deleted in Collection, but the Pricing Desk could not be updated: ')
        :qLang('Modeller Koleksiyon\'a geri yüklendi ancak Fiyat Masası güncellenemedi: ','The models were restored to Collection, but the Pricing Desk could not be updated: '))+(err?.message||''));
      return null;
    }
  }
  // Quotation içeriği ile durum değişikliği iki farklı API çağrısıdır. Kullanıcı
  // fiyat hücresinden doğrudan "Kapandı" seçimine geçtiğinde durum PATCH'i, fiyat
  // PUT'undan önce sunucuya ulaşırsa kapalı kayıt eski içerikle dönebilir ve sıradaki
  // PUT kapalı kayıt korumasına takılır. Durum değiştirmeden önce bütün bekleyen
  // içerik kayıtlarının tamamlanmasını beklemek bu yarışı ortadan kaldırır.
  async function qFlushSaves(){
    try{await qSaveQueue;}catch(_){}
    return true;
  }

  qReady=qHydrateShared().then(result=>{qDetachLegacyNotebookPages();return result;});

  function qSourceLabel(source){ return source==='cp' ? 'CP' : qLang('Koleksiyon','Collection'); }
  function qStatusLabel(status){return status==='closed'?qLang('Kapandı','Closed'):qLang('Devam ediyor','In progress');}
  function qProfileName(userId){const profile=qProfiles.find(item=>item.id===userId);return qNorm(profile?.displayName||profile?.username||userId)||'—';}
  function qOwnerLabel(req){const profile=qProfiles.find(item=>item.id===req?.ownerId);return qNorm(profile?.displayName||profile?.username||req?.ownerName||req?.ownerId)||'—';}
  function qEditorNames(req){return (Array.isArray(req?.editorIds)?req.editorIds:[]).map(qProfileName).filter(Boolean);}
  /* Ekip renkleri ve Fiyat Masası ekibi (v2026-11-29). Renk, kayıtlarda ve ekipte
     görünen kişilerin kimlik sırasından gelir (BLPricingDeskEngine.teamPalette);
     aynı kayıtları gören herkes aynı rengi görür. Ekip üyeliği Moderatördedir. */
  function qTeamLevel(userId){const id=qNorm(userId),level=Object.prototype.hasOwnProperty.call(qTeam.members,id)?qTeam.members[id]:'';return level==='edit'||level==='view'?level:'';}
  function qTeamEngine(){return typeof window!=='undefined'?window.BLPricingDeskEngine||null:null;}
  function qTeamPaletteSource(){return [...qLoad().requests,...Object.keys(qTeam.members).map(ownerId=>({ownerId}))];}
  function qTeamPalette(){const engine=qTeamEngine();return engine?.teamPalette?engine.teamPalette(qTeamPaletteSource()):new Map();}
  function qInitials(name){const engine=qTeamEngine();return engine?.initials?engine.initials(name):(qNorm(name).slice(0,2).toLocaleUpperCase('tr-TR')||'?');}
  function qOwnerChipHtml(req,palette){
    const owner=qOwnerLabel(req),color=palette.get(qNorm(req?.ownerId))||0,self=qNorm(req?.ownerId)===qCurrentUserId();
    return `<span class="blTeamColor quotationOwnerChip${self?' isSelf':''}" data-team-color="${color}" title="${qEsc(qLang(`Talebi açan: ${owner}`,`Opened by: ${owner}`))}"><span class="quotationOwnerMark" aria-hidden="true">${qEsc(qInitials(owner))}</span><span class="quotationOwnerName">${qEsc(self?qLang(`${owner} (ben)`,`${owner} (me)`):owner)}</span></span>`;
  }
  function qDate(value,withTime=true){
    const d=new Date(value); if(Number.isNaN(d.getTime())) return '';
    return d.toLocaleString((typeof appLang!=='undefined'&&appLang==='en')?'en-GB':'tr-TR',withTime?{dateStyle:'short',timeStyle:'short'}:{dateStyle:'short'});
  }
  function qMoneyNumber(value){
    if(typeof kolParseMoneyNum==='function') return kolParseMoneyNum(value);
    const text=qNorm(value).replace(/[$£€\s]/g,'').replace(/\.(?=\d{3}(?:\D|$))/g,'').replace(',','.');
    const n=Number(text); return Number.isFinite(n)?n:NaN;
  }
  function qMoneyDisplay(value){
    const n=qMoneyNumber(value); if(!Number.isFinite(n)) return qNorm(value);
    if(typeof kolFormatMoneyDisplay==='function') return kolFormatMoneyDisplay(String(n));
    return n.toFixed(2);
  }
  function qValidPrice(value){ const n=qMoneyNumber(value); return Number.isFinite(n)&&n>0; }

  /* KAYIT ADI VE RENGİ (v2026-12-07). Ad elle düzeltilir; adı olmayan (eski) kayıtta sezon + gün gösterilir.
     Kural ve renk anahtarları tek yerde: pricing-workspace-engine (sunucu da aynısını kullanır). */
  // "Diğer" menüsündeki renk bölümü: her renk adıyla yazılır, seçili olan işaretlidir (yalnız renkle anlatılmaz).
  function qColorMenuItems(req){
    const current=qRequestColorValue(req?.color);
    return `<hr class="toolbarMoreDivider" role="separator"><div class="toolbarMoreLabel quotationColorMenuLabel">${qEsc(qLang('Kayıt rengi','Record color'))}</div>${['',...qRequestColors()].map(key=>`<button type="button" class="tbtn quotationColorMenuItem" data-q-set-color="${qEsc(key)}" aria-pressed="${key===current?'true':'false'}">${key?`<span class="quotationColorDot" data-q-color="${qEsc(key)}" aria-hidden="true"></span>`:'<svg class="ic" aria-hidden="true"><use href="#i-x"/></svg>'}<span>${qEsc(key?qColorLabel(key):qLang('Renk yok','No color'))}</span>${key===current?'<svg class="ic quotationColorMenuCheck" aria-hidden="true"><use href="#i-check"/></svg>':''}</button>`).join('')}`;
  }
  function qColorLabel(key){const pair=Q_COLOR_LABELS[key];return pair?qLang(pair[0],pair[1]):qLang('Renk yok','No color');}
  function qDefaultRequestName(req){return qNorm(globalThis.BLPricingWorkspaceEngine?.defaultRequestName?.(req));}
  // Ad yoksa gösterilen: elle girilen fiyat kaydında sabit etiket, diğerlerinde sezon + gün.
  function qRequestDisplayName(req){
    if(qNorm(req?.name))return qNorm(req.name);
    if(req?.origin==='manual-collection')return qLang('Elle Girilen Fiyatlar','Manual Prices');
    return qDefaultRequestName(req);
  }
  function qRequestTitle(req){
    const named=qNorm(req?.name);if(named)return named;
    if(req?.origin==='manual-collection')return qLang('Koleksiyon · Elle Girilen Fiyatlar','Collection · Manual Prices');
    const fallback=qDefaultRequestName(req);if(fallback)return fallback;
    const names=[...new Set(req.manufacturers.map(m=>m.name).filter(Boolean))];
    const first=names.slice(0,2).join(', '), more=names.length>2?` +${names.length-2}`:'';
    return `${qSourceLabel(req.source)} · ${first||qLang('Üretici yok','No manufacturer')}${more}`;
  }
  function qModelCount(req){ return new Set([...req.items,...(req.models||[])].map(x=>x.modelKey)).size; }
  function qWorkspaceRequestTitle(req){
    // Kayıt adında model adı gösterilmez (ürün sahibi kararı 2026-12-07); içerik model/üretici sayısıyla okunur.
    return qRequestDisplayName(req)||qRequestTitle(req);
  }

  // Quotation kayıtları Notebook'tan tamamen bağımsızdır. v4.76 geçişi,
  // eski sürümlerin otomatik oluşturduğu quotation not sayfalarını bir kez temizler;
  // kullanıcının normal not sayfalarına dokunmaz.
  function qDetachLegacyNotebookPages(){
    if(typeof BLStorage==='undefined')return;
    try{
      if(BLStorage.getItem(NOTEBOOK_DETACH_KEY)==='1')return;
      if(typeof todoLoad==='function'&&typeof todoSave==='function'){
        const st=todoLoad();
        const before=Array.isArray(st.pages)?st.pages.length:0;
        st.pages=(Array.isArray(st.pages)?st.pages:[]).filter(page=>page?.type!=='quotation'&&!qNorm(page?.quotationId));
        if(!st.pages.some(page=>page.id===st.activeId))st.activeId=st.pages[0]?.id||null;
        if(!st.pages.length){
          const title=typeof todoText==='function'?todoText().untitled:qLang('İsimsiz not','Untitled note');
          const page={id:qId('todo'),title,text:'',updatedAt:qNow()};
          st.pages.push(page);st.activeId=page.id;
        }
        if(st.pages.length!==before)todoSave(null);
      }
      BLStorage.setItem(NOTEBOOK_DETACH_KEY,'1');
    }catch(e){}
  }

  /* Talep sahibinin Koleksiyon satırları. Yüklü Koleksiyon sayfası o sahibin
     sayfasıysa (veya ortak sayfa / çoklu görünüm) kolRows kullanılır; değilse
     Fiyat Masası'nın salt okunur sahip önbelleğine bakılır. Hiçbiri yoksa
     null döner: başka bir sahibin satırı ASLA eşlenmez. Bağlam bilinmiyorsa
     (eski kurulum / test) eski davranış korunur. */
  const qRowCollections=new WeakMap();
  // İndeksler yalnız tek senkron okuma/çizim boyunca yaşar. Yerel yapısal
  // değişiklikler sunucu revizyonunu beklemeden bir sonraki okumada görülür.
  let qCollectionRead=null;
  function qWithCollectionRead(read){
    if(qCollectionRead)return read();
    qCollectionRead={owners:new Map(),readers:new Map()};
    try{return read();}finally{qCollectionRead=null;}
  }
  function qLoadedWorkspaceOwner(){return typeof kolWorkspaceOwnerId!=='undefined'?qNorm(kolWorkspaceOwnerId):'';}
  function qLoadedWorkspaceMode(){return typeof kolWorkspaceMode!=='undefined'?String(kolWorkspaceMode||''):'';}
  function qSharedWorkspaceMode(){return typeof kolWorkspaceSharedMode!=='undefined'&&Boolean(kolWorkspaceSharedMode);}
  function qRowsForOwner(ownerId){
    const owner=qNorm(ownerId);
    if(qCollectionRead?.owners.has(owner))return qCollectionRead.owners.get(owner);
    const scope=qResolveRowsForOwner(owner);
    if(qCollectionRead)qCollectionRead.owners.set(owner,scope);
    return scope;
  }
  function qResolveRowsForOwner(ownerId){
    const loaded=typeof kolRows!=='undefined'&&Array.isArray(kolRows)?kolRows:null;
    const owner=qNorm(ownerId),loadedOwner=qLoadedWorkspaceOwner();
    if(!owner||!loadedOwner)return loaded?{rows:loaded,idOf:row=>row.id}:null;
    if(loaded&&qLoadedWorkspaceMode()==='multi')return {rows:loaded.filter(row=>qNorm(row._collectionOwnerId)===owner),idOf:row=>row._collectionSourceId??row.id,all:loaded};
    if(loaded&&(loadedOwner===owner||qSharedWorkspaceMode()))return {rows:loaded,idOf:row=>row.id};
    const cached=window.BLPricingDesk?.ownerRows?.(owner);
    return Array.isArray(cached)?{rows:cached,idOf:row=>row.id}:null;
  }
  /* SATIR KİMLİĞİ KOPUKLUĞU (v2026-12-02). Teklif satırı Koleksiyon satırına rowId ile bağlıdır. Koleksiyon
     geri dönüşüm kutusundan geri yüklenen model eskiden YENİ kimlik alıyordu; satırın görseli, ürün tanımı ve
     Koleksiyon'a yansıtması kopuyordu. Kimlik tutmazsa satır, TEKİL eşleşmeyle bulunur: sipariş kodu →
     PLM ID + renk kodu → model kodu + renk. Birden çok aday varsa eşleşme yapılmaz (yanlış satıra bağlanmaz).
     Kimlik tutsa da PLM ID ve model kodu birlikte çelişiyorsa (kimlik başka modele verilmiş) bağ kullanılmaz. */
  // Kod karşılaştırması: büyük/küçük harf ve Türkçe noktalı/noktasız i farkı yok sayılır (YI = yı = Yİ).
  function qIdentityPart(value){return qNorm(value).toUpperCase().replace(/İ/g,'I');}
  function qIdentityKeys({order,plm,code,model,colour}){
    const keys=[];
    // Renk kodu ve renk adı ayrı anahtarlardır: teklif satırı yalnız renk adını taşıyabilir.
    if(order)keys.push(`o|${order}`);
    if(plm&&code)keys.push(`p|${plm}|c:${code}`);
    if(plm&&colour)keys.push(`p|${plm}|n:${colour}`);
    if(model&&code)keys.push(`m|${model}|c:${code}`);
    if(model&&colour)keys.push(`m|${model}|n:${colour}`);
    return keys;
  }
  function qRowIdentityKeys(row){
    return qIdentityKeys({order:qIdentityPart(row?._sourceOrderCode),plm:qIdentityPart(row?.plmId||row?.['PLM ID']),code:qIdentityPart(row?.colourCode||row?.['C.Code']||row?.['Colour Code']),model:qIdentityPart(row?.modelKod||row?.['Model Name']),colour:qIdentityPart(row?.colour||row?.['Colour'])});
  }
  function qLineIdentityKeys(line){
    return qIdentityKeys({order:qIdentityPart(line?.orderCode),plm:qIdentityPart(line?.plmId),code:qIdentityPart(line?.colourCode),model:qIdentityPart(line?.modelCode),colour:qIdentityPart(line?.colour)});
  }
  // anahtar → satır; aynı anahtarı iki satır taşıyorsa null (belirsiz, eşleşme yapılmaz).
  function qIdentityIndex(rows){
    const map=new Map();
    (rows||[]).forEach(row=>qRowIdentityKeys(row).forEach(key=>map.set(key,map.has(key)&&map.get(key)!==row?null:row)));
    return map;
  }
  function qMatchByIdentity(index,line){
    for(const key of qLineIdentityKeys(line)){const hit=index.get(key);if(hit)return hit;}
    return null;
  }
  function qRowContradicts(row,line){
    // Hızlı yol (sıcak çizim): PLM ID eksik ya da birebir aynıysa çelişki yoktur; normalleştirme yalnız farkta.
    const rawLine=line?.plmId,rawRow=row?.plmId||row?.['PLM ID'];
    if(!rawLine||!rawRow||rawLine===rawRow)return false;
    const linePlm=qIdentityPart(rawLine),rowPlm=qIdentityPart(rawRow);
    const lineModel=qIdentityPart(line?.modelCode),rowModel=qIdentityPart(row?.modelKod||row?.['Model Name']);
    return Boolean(linePlm&&rowPlm&&linePlm!==rowPlm&&lineModel&&rowModel&&lineModel!==rowModel);
  }
  function qFindCollectionRow(line,ownerId){
    const scope=qRowsForOwner(ownerId!=null?ownerId:qLineOwnerId(line));
    if(!scope) return null;
    const rows=scope.rows,idOf=scope.idOf;
    let found=null;
    if(qCollectionRead){
      if(!scope.byId){
        scope.byId=new Map();scope.byOrder=new Map();
        rows.forEach(row=>{
          const id=Number(idOf(row)),order=qNorm(row._sourceOrderCode).toLocaleLowerCase('tr-TR');
          if(Number.isFinite(id)&&!scope.byId.has(id))scope.byId.set(id,row);
          if(!scope.byOrder.has(order))scope.byOrder.set(order,row);
        });
      }
      found=scope.byId.get(Number(line.rowId))||null;
      if(found&&qRowContradicts(found,line))found=null;
      if(!found&&line.orderCode)found=scope.byOrder.get(line.orderCode.toLocaleLowerCase('tr-TR'))||null;
      if(!found){if(!scope.byIdentity)scope.byIdentity=qIdentityIndex(rows);found=qMatchByIdentity(scope.byIdentity,line);}
    }else if(Number.isFinite(Number(line.rowId))){
      found=rows.find(r=>Number(idOf(r))===Number(line.rowId))||null;
      if(found&&qRowContradicts(found,line))found=null;
    }
    if(!qCollectionRead&&!found&&line.orderCode){
      found=rows.find(r=>qNorm(r._sourceOrderCode).toLocaleLowerCase('tr-TR')===line.orderCode.toLocaleLowerCase('tr-TR'))||null;
    }
    if(!qCollectionRead&&!found)found=qMatchByIdentity(qIdentityIndex(rows),line);
    if(found)qRowCollections.set(found,scope.all||rows);
    return found;
  }

  /* Koleksiyon Veri Sağlığı / Teklif & Onay şeridi için satır başına açık
     teklif durumu. Her sahip kapsamı için bir kimlik dizini kurulur; satır
     başına tarama yapılmaz. Kapalı talepler ve drop edilen satırlar sayılmaz.
     Dönen WeakMap Koleksiyon satır nesnesiyle anahtarlanır. */
  function collectionQuoteIndex(){
    const out=new WeakMap(),scopes=new Map();
    const loaded=typeof kolRows!=='undefined'&&Array.isArray(kolRows)?new Set(kolRows):null;
    if(!loaded)return out;
    qLoad().requests.forEach(req=>{
      if(req.status==='closed')return;
      (req.items||[]).forEach(line=>{
        if(line.dropped||!qIsCurrentLine(req,line))return;
        const owner=qLineOwnerId(line);
        if(!scopes.has(owner)){
          const scope=qRowsForOwner(owner),byId=new Map(),rows=[];
          if(scope)scope.rows.forEach(row=>{if(loaded.has(row)){byId.set(Number(scope.idOf(row)),row);rows.push(row);}});
          scopes.set(owner,{byId,rows,identity:null});
        }
        // Kimlik kopuksa (ör. kutudan geri yüklenen model) satır tekil model kimliğiyle bulunur (qFindCollectionRow ile aynı kural).
        const entryScope=scopes.get(owner);
        let row=entryScope.byId.get(Number(line.rowId))||null;
        if(row&&qRowContradicts(row,line))row=null;
        if(!row){if(!entryScope.identity)entryScope.identity=qIdentityIndex(entryScope.rows);row=qMatchByIdentity(entryScope.identity,line);}
        if(!row)return;
        const entry=out.get(row)||{waiting:0,offers:0,approved:0,requestIds:new Set()};
        if(qValidPrice(line.price))entry.offers++;else entry.waiting++;
        if(line.approved===true)entry.approved++;
        entry.requestIds.add(req.id);
        out.set(row,entry);
      });
    });
    return out;
  }

  function qCollectionEffectiveValue(row,key){
    try{
      const api=window.BLCollectionModelGroups;
      const rows=row&&qRowCollections.get(row)||(typeof kolRows!=='undefined'&&Array.isArray(kolRows)?kolRows:null);
      if(qCollectionRead&&api?.createValueReader&&rows){
        if(!qCollectionRead.readers.has(rows))qCollectionRead.readers.set(rows,api.createValueReader(rows,{lazy:true}));
        return qCollectionRead.readers.get(rows)(row,key);
      }
      if(api?.effectiveValue&&rows)return api.effectiveValue(row,key,rows);
    }catch(_){ }
    return row?.[key];
  }
  /* Quotation satırı Koleksiyon'a ancak satırı taşıyan sayfa talep sahibinin
     yüklü ve düzenlenebilir sayfasıysa yazılır. Böylece (1) sahibin Koleksiyon
     sayfasını düzenleme yetkisiyle açmış editörün girdiği fiyat da sahibin
     Koleksiyon'una yansır; (2) başka bir buyer'ın sayfası açıkken kendi
     teklifimin fiyatı aynı numaralı yabancı satıra yazılmaz. */
  function qCanProjectToCollection(req){
    if(!req)return false;
    const loadedOwner=qLoadedWorkspaceOwner();
    if(!loadedOwner)return req.ownerId===qCurrentUserId();
    if(typeof kolWorkspaceCanEdit!=='undefined'&&!kolWorkspaceCanEdit)return false;
    if(qLoadedWorkspaceMode()==='multi')return false;
    if(qSharedWorkspaceMode())return req.ownerId===qCurrentUserId();
    return loadedOwner===qNorm(req.ownerId);
  }

  function qCollectionImageSrc(row,item=null){
    const plmId=qNorm(row?.plmId||row?.['PLM ID']||item?.plmId),colourCode=qNorm(row?.colourCode||row?.['C.Code']||row?.['Colour Code']||item?.colourCode);
    // Kanonik kayıt renk ADI taşıyan anahtar da tutar (plm:X|colour:Y|name:Z).
    // Ana Koleksiyon görünümü (canonicalModelImageSource) rengi zaten
    // veriyordu; Pricing History vermediği için adlı kayıtlar ıskalanıp legacy
    // picture/img değerine düşülüyordu.
    const colourName=qNorm(row?.colour||row?.['Colour']||row?.['Renk']||item?.colour);
    // Koleksiyon ile aynı sıra (kolModelImageSources): paylaşılan replika →
    // kanonik kayıt → sunucunun çözdüğü PLM görseli → satır img/imgRef. İstemci
    // kaydı CP yüklenene kadar boştur; sunucu alanları olmadan görüntüleme izinli
    // kullanıcı (ve yeniden açılışta sahip) görseli göremiyordu.
    const shared=qNorm(row?._sharedCollectionImageUrl);
    if(shared)return shared;
    const canonicalKnown=window.BLModelImageCache?.hasRegistryKey?.(plmId,colourCode,colourName)||false;
    const canonical=window.BLModelImageCache?.resolveRegistrySource?.(plmId,colourCode,'/api/collection-images',colourName)||'';
    if(canonicalKnown)return canonical;
    const serverPlm=qNorm(row?._serverPlmImageUrl);
    if(serverPlm)return serverPlm;
    if(row){
      const direct=qNorm(row.img||row.Picture||row.picture);
      if(direct)return direct;
      const ref=qNorm(row.imgRef);
      if(ref)return `/api/collection-images/${encodeURIComponent(ref)}`;
    }
    return qNorm(item?.picture);
  }
  function qCachedModelThumb(source,{modelId='',plmId='',modelName='',colourCode='',colour='',classes='quotationModelThumb'}={}){
    const src=qNorm(source)||window.BLDetailImages?.sourceFor?.({plmId:plmId||modelId,modelName,colourCode,colour})||'';
    if(window.BLDetailImages?.thumbHtml)return window.BLDetailImages.thumbHtml(src,{modelId:modelId||plmId||modelName,plmId:plmId||modelId,modelName,colourCode,colour},{classes,allowEmpty:true,title:qLang('Büyük önizleme için üzerine gelin','Hover for large preview')});
    if(!src)return '';
    if(classes==='qhModelImage')return `<img class="qhModelImage" src="${qEsc(src)}" alt="" loading="lazy" decoding="async" fetchpriority="low">`;
    return `<img class="${qEsc(classes)}" src="${qEsc(src)}" alt="" loading="lazy" decoding="async" fetchpriority="low">`;
  }

  /* #1079 WS6d — BL_READ_MODEL_QUOTATIONS (varsayılan AÇIK). CP kaynaklı satırın
     her hücresi qFindCpRow çağırır; eski yol tam state.cp.rows listesini sipariş →
     PLM → model sırasıyla her çağrıda doğrusal tarar (30k satır × 300 kalemde ~53 sn).
     Okuma kapsamında (qWithCollectionRead) her anahtar türü için ilk eşleşmeyi tutan
     dizin bir kez ve yalnız gerektiğinde kurulur; find ile aynı satırı döndürür.
     Kapsam dışında eski doğrusal yol aynen çalışır. Geri dönüş:
     window.BL_READ_MODEL_QUOTATIONS=false ya da buyerlog.readModel.quotations.v1='0'. */
  const Q_CP_INDEX_STORAGE_KEY='buyerlog.readModel.quotations.v1'; // i18n-ignore
  let qCpIndexEnabledCache=null;
  function qCpIndexEnabled(){
    if(typeof window!=='undefined'&&typeof window.BL_READ_MODEL_QUOTATIONS==='boolean')return window.BL_READ_MODEL_QUOTATIONS;
    if(qCpIndexEnabledCache===null){try{qCpIndexEnabledCache=localStorage.getItem(Q_CP_INDEX_STORAGE_KEY)!=='0';}catch(_){qCpIndexEnabledCache=true;}}
    return qCpIndexEnabledCache;
  }
  const Q_CP_KEYS={
    order:r=>qNorm(r._sourceOrderCode||r['Order Code']).toLocaleLowerCase('tr-TR'),
    plm:r=>qNorm(r.plmId||r['PLM ID']).toLocaleLowerCase('tr-TR'),
    model:r=>qNorm(r.modelKod||r['Model Name']).toLocaleLowerCase('tr-TR'),
  };
  function qCpIndexLookup(rows,kind,key){
    let index=qCollectionRead.cp;
    if(!index||index.rows!==rows)index=qCollectionRead.cp={rows,maps:{}};
    let map=index.maps[kind];
    if(!map){
      map=index.maps[kind]=new Map();
      const keyOf=Q_CP_KEYS[kind];
      for(const row of rows){const k=keyOf(row);if(!map.has(k))map.set(k,row);}
    }
    return map.get(key)||null;
  }
  function qFindCpRow(line){
    const rows=(typeof state!=='undefined'&&state.cp&&Array.isArray(state.cp.rows))?state.cp.rows:[];
    if(!rows.length) return null;
    if(qCollectionRead&&qCpIndexEnabled()){
      for(const [kind,value] of [['order',line.orderCode],['plm',line.plmId],['model',line.modelCode]]){
        const key=qNorm(value).toLocaleLowerCase('tr-TR');
        if(!key)continue;
        const hit=qCpIndexLookup(rows,kind,key);
        if(hit)return hit;
      }
      return null;
    }
    const order=qNorm(line.orderCode).toLocaleLowerCase('tr-TR');
    if(order){
      const byOrder=rows.find(r=>qNorm(r._sourceOrderCode||r['Order Code']).toLocaleLowerCase('tr-TR')===order);
      if(byOrder) return byOrder;
    }
    const plm=qNorm(line.plmId).toLocaleLowerCase('tr-TR');
    if(plm){
      const byPlm=rows.find(r=>qNorm(r.plmId||r['PLM ID']).toLocaleLowerCase('tr-TR')===plm);
      if(byPlm) return byPlm;
    }
    const model=qNorm(line.modelCode).toLocaleLowerCase('tr-TR');
    if(model){
      const byModel=rows.find(r=>qNorm(r.modelKod||r['Model Name']).toLocaleLowerCase('tr-TR')===model);
      if(byModel) return byModel;
    }
    return null;
  }

  function qCanEditRequest(req){
    if(!req)return false;
    const userId=qCurrentUserId();
    if(qIsModerator()||req.ownerId===userId||(Array.isArray(req.editorIds)&&req.editorIds.includes(userId)))return true;
    // Gizli kayıt: Koleksiyon izni ve Fiyat Masası ekibi düzenleme açmaz (sunucu canEdit ile aynı).
    if(req.private)return false;
    if(req.source==='collection'&&qCollectionAccess[qNorm(req.ownerId)]==='edit')return true;
    return qTeamLevel(userId)==='edit'&&Boolean(qTeamLevel(req.ownerId));
  }
  function qCanManageAccess(req){return Boolean(req&&(qIsModerator()||req.ownerId===qCurrentUserId()));}
  // v6.51 — Kapalı kayıtlarda içerik düzenleme yasağı kaldırıldı; yalnız
  // sahiplik/erişim kontrolü (qCanEditRequest) kaldı.
  function qCanEditLine(req,_item){return Boolean(req&&qCanEditRequest(req));}
  function qCanDeleteRequest(req){return qCanManageAccess(req);}
  function qViewOnlyNotice(req){
    if(typeof showToast!=='function')return;
    showToast(req?.status==='closed'
      ?qLang('Bu quotation kapalıdır. Düzenlemek için önce Devam ediyor durumuna alın.','This quotation is closed. Reopen it before editing.')
      :qLang('Bu quotation için yalnız görüntüleme yetkiniz var. Kayıt sahibinin düzenleme yetkisi vermesi gerekir.','You have view-only access to this quotation. The owner must grant editing permission.'));
  }

  function qFabricValue(row){
    if(!row) return '';
    const direct=qNorm(qCollectionEffectiveValue(row,'fabric')); if(direct) return direct;
    const parts=[qCollectionEffectiveValue(row,'Kumaş Tipi'),qCollectionEffectiveValue(row,'kumasTipi'),qCollectionEffectiveValue(row,'Karışım'),qCollectionEffectiveValue(row,'karisim'),qCollectionEffectiveValue(row,'Gramaj'),qCollectionEffectiveValue(row,'fabricWeight')]
      .map(qNorm).filter((value,index,all)=>value&&all.indexOf(value)===index);
    return parts.join(' · ');
  }

  function qItemFabric(req,item){
    return qNorm(item.fabric) || qFabricValue(req.source==='collection'?qFindCollectionRow(item):qFindCpRow(item));
  }

  const DESK_DEFAULT_COLUMNS=['productMainDefinition','quantity','inStoreMonth','fabric'];
  function qDeskColumnCatalog(){
    return (window.BLCollectionColumns?.catalog?.()||DESK_DEFAULT_COLUMNS.map(key=>({key})))
      .filter(column=>!['picture','modelKod'].includes(column.key));
  }
  function qDeskColumnLabel(key){
    if(key==='productMainDefinition')return qLang('Ürün Tanımı','Product Description');
    if(key==='quantity')return qLang('Adet','Quantity');
    if(key==='inStoreMonth')return qLang('MB Ay','MB Month');
    if(key==='fabric')return qLang('Kumaş kartı özeti','Fabric Card summary');
    return window.BLCollectionColumns?.label?.(key)||key;
  }
  function qDeskColumnsStorageKey(){return 'lcw.pricingDesk.columns.v1:'+qCurrentUserId();}
  function qDeskSelectedColumns(){
    if(qCollectionRead?.deskColumns)return qCollectionRead.deskColumns;
    let saved=null;
    try{saved=JSON.parse(BLStorage.getItem(qDeskColumnsStorageKey())||'null');}catch(_){ }
    const valid=new Set(qDeskColumnCatalog().map(column=>column.key));
    const selected=[...new Set((Array.isArray(saved)?saved:DESK_DEFAULT_COLUMNS).filter(key=>valid.has(key)))];
    if(qCollectionRead)qCollectionRead.deskColumns=selected;
    return selected;
  }
  function qDeskSaveColumns(keys){
    const valid=new Set(qDeskColumnCatalog().map(column=>column.key));
    const selected=[...new Set((Array.isArray(keys)?keys:DESK_DEFAULT_COLUMNS).filter(key=>valid.has(key)))];
    const rank=key=>DESK_DEFAULT_COLUMNS.includes(key)?DESK_DEFAULT_COLUMNS.indexOf(key):DESK_DEFAULT_COLUMNS.length;
    selected.sort((a,b)=>rank(a)-rank(b));
    try{BLStorage.setItem(qDeskColumnsStorageKey(),JSON.stringify(selected));}catch(_){ }
  }
  function qDeskFieldRaw(req,item,key){
    const row=req.source==='collection'?qFindCollectionRow(item):qFindCpRow(item);
    return row?qCollectionEffectiveValue(row,key):item?.[key];
  }
  function qDeskFieldValue(req,item,key){
    // Collection catalog keys are module bindings; effective values preserve model/colour inheritance.
    const value=qDeskFieldRaw(req,item,key);
    if(key==='fabric')return qItemFabricSummary(req,item);
    // Adet Koleksiyon ile aynı yazılır (1.000 nokta ayracı, dilden bağımsız).
    if(key==='quantity'){
      const raw=qNorm(value),n=typeof value==='number'?value:(!raw?NaN:typeof kolParseQuantityNum==='function'?kolParseQuantityNum(raw):(/^\d+$/.test(raw)?Number(raw):NaN));
      return Number.isFinite(n)?Math.trunc(n).toLocaleString('tr-TR'):qNorm(value);
    }
    if(key==='inStoreMonth')return qDeskMonthText(value);
    return qNorm(value);
  }
  /* MB Ay kısa yazımı: 202707 / "JULY 2027" → JULY 27 (TR: TEMMUZ 27). Ay kodu
     Koleksiyon'un kendi ayrıştırıcısından (kolMonthCode) okunur; tanınmayan
     değer olduğu gibi gösterilir. */
  const Q_MONTHS={tr:['OCAK','ŞUBAT','MART','NİSAN','MAYIS','HAZİRAN','TEMMUZ','AĞUSTOS','EYLÜL','EKİM','KASIM','ARALIK'],en:['JANUARY','FEBRUARY','MARCH','APRIL','MAY','JUNE','JULY','AUGUST','SEPTEMBER','OCTOBER','NOVEMBER','DECEMBER']}; // i18n-ignore — ay adları iki dilde birlikte tanımlı
  function qDeskMonthCode(value){
    const raw=qNorm(value);if(!raw)return '';
    if(typeof kolMonthCode==='function'){try{return String(kolMonthCode(raw)||'');}catch(_){return '';}}
    const m=/^(\d{4})[-/. ]?(\d{1,2})$/.exec(raw);
    if(m)return Number(m[2])>=1&&Number(m[2])<=12?m[1]+String(m[2]).padStart(2,'0'):'';
    const named=/^(\S+)\s+(\d{4})$/.exec(raw.toLocaleUpperCase('tr-TR'));
    const index=named?Math.max(Q_MONTHS.tr.indexOf(named[1]),Q_MONTHS.en.indexOf(named[1].replace(/İ/g,'I'))):-1;
    return index>=0?named[2]+String(index+1).padStart(2,'0'):'';
  }
  function qDeskMonthText(value){
    const code=qDeskMonthCode(value);if(!code)return qNorm(value);
    return `${Q_MONTHS[typeof appLang!=='undefined'&&appLang==='en'?'en':'tr'][Number(code.slice(4))-1]} ${code.slice(2,4)}`;
  }
  /* Fiyat Masası "Hedef Fiyat" hücresi Koleksiyon'un Target Price hücresidir.
     Yalnız fiyatın Koleksiyon'a yansıtılabildiği talepte (yüklü çalışma alanının
     sahibi, düzenleme yetkisi) yazılır; yazım Koleksiyon'un kanonik hücre yolundan
     (commitKolEditor: geri al, modele bağlı alan koruması, FOB yeniden hesabı,
     kayıt) geçer. Başka buyer'ın talebinde hedef salt okunurdur. */
  function qCanEditDeskTarget(req,item){
    if(!req||req.source!=='collection'||!qCanEditRequest(req)||!qCanProjectToCollection(req))return false;
    if(typeof commitKolEditor!=='function'||typeof kolWorkspaceCanEdit==='undefined'||!kolWorkspaceCanEdit)return false;
    const row=qFindCollectionRow(item);
    return Boolean(row&&typeof kolRows!=='undefined'&&Array.isArray(kolRows)&&kolRows.includes(row));
  }
  function qSetDeskTarget(req,item,value){
    if(!qCanEditDeskTarget(req,item))return false;
    const row=qFindCollectionRow(item),input=document.createElement('input');
    input.className='kolMoneyCell';input.dataset.id=String(row.id);input.dataset.k='targetPrice';input.value=qNorm(value);
    let ok=false;try{ok=commitKolEditor(input,{rerender:false})!==false;}catch(_){ok=false;}
    if(ok)qRefreshCollection();
    return ok;
  }
  function qItemFabricSummary(req,item){
    const row=req.source==='collection'?qFindCollectionRow(item):qFindCpRow(item);
    const raw=qNorm(row?qCollectionEffectiveValue(row,'fabric'):null)||qItemFabric(req,item);
    return typeof kolFabricDisplay==='function'?kolFabricDisplay(raw):raw;
  }
  function qDeskColumnsPanelHtml(req){
    const selected=new Set(qDeskSelectedColumns());
    return `<div class="pdPanelHead"><b>${qEsc(qLang('Koleksiyon sütunları','Collection columns'))}</b><span>${qEsc(qLang('Seçim her iki görünümde kullanılır ve sizin için kaydedilir. Kumaş kartı özeti modelin altında görünür.','Your selection is saved for both views. The Fabric Card summary appears below the model.'))}</span></div>
      <div class="pdColumnsList">${qDeskColumnCatalog().map(column=>`<label class="pdCheck"><input type="checkbox" data-pd-column="${qEsc(column.key)}" ${selected.has(column.key)?'checked':''}><span>${qEsc(qDeskColumnLabel(column.key))}</span></label>`).join('')}</div>
      ${window.BLPricingDesk?.matrixColumnsPanelHtml?.(req)||''}
      <div class="pdPanelActions"><button type="button" class="tbtn" data-pd-columns-reset>${qEsc(qLang('Varsayılanlar','Defaults'))}</button><button type="button" class="tbtn" data-pd-columns-cancel>${qEsc(qLang('Vazgeç','Cancel'))}</button><button type="button" class="tbtn" data-pd-columns-apply>${qEsc(qLang('Uygula','Apply'))}</button></div>`;
  }
  function qBindDeskColumns(host,req){
    const trigger=host.querySelector('[data-pd-columns]'),panel=host.querySelector('[data-pd-columns-panel]');
    if(!trigger||!panel)return;
    const close=()=>{panel.hidden=true;trigger.setAttribute('aria-expanded','false');trigger.focus({preventScroll:true});};
    trigger.addEventListener('click',()=>{
      if(!panel.hidden){close();return;}
      qCommitActivePriceInput(req,host);
      panel.innerHTML=qDeskColumnsPanelHtml(req);panel.hidden=false;trigger.setAttribute('aria-expanded','true');
      window.BLMotionPlus?.play?.('overlay',panel);
      panel.querySelector('input')?.focus({preventScroll:true});
      panel.querySelector('[data-pd-columns-cancel]').onclick=close;
      panel.querySelector('[data-pd-columns-reset]').onclick=()=>{panel.querySelectorAll('[data-pd-column]').forEach(box=>box.checked=DESK_DEFAULT_COLUMNS.includes(box.dataset.pdColumn));panel.querySelectorAll('[data-pd-matrix-col]').forEach(box=>box.checked=true);};
      panel.querySelector('[data-pd-columns-apply]').onclick=()=>{
        qDeskSaveColumns([...panel.querySelectorAll('[data-pd-column]:checked')].map(box=>box.dataset.pdColumn));
        window.BLPricingDesk?.applyMatrixColumnsPanel?.(req,panel);
        // A removed column must not leave an invisible filter or sort behind.
        const keys=new Set(qListColumns().map(column=>column.key));
        qTableStates.forEach(table=>{
          Object.keys(table.filters).forEach(key=>{if(!keys.has(key))delete table.filters[key];});
          if(!keys.has(table.sort.key))table.sort={key:'',dir:1};
        });
        qRenderDetail();host.querySelector('[data-pd-columns]')?.focus({preventScroll:true});
      };
    });
    panel.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}});
  }

  function qItemCategory(req,item){
    if(qNorm(item?.category)) return qNorm(item.category);
    const row=req?.source==='collection'?qFindCollectionRow(item):qFindCpRow(item);
    return qNorm(qCollectionEffectiveValue(row,'urunTipi') || row?.['Category'] || row?.category);
  }

  function qItemTargetPrice(req,item){
    // Başka sahibin Koleksiyon talebinde de sahibin güncel satır hedefi okunur
    // (qFindCollectionRow sahip kapsamlıdır); aksi hâlde sahip ile görüntüleyen
    // aynı satırda farklı Hedef/Δ Hedef görüyordu. Koleksiyon bağlamı yoksa
    // yabancı satır eşlenmez: talepteki hedef kullanılır.
    if(req?.ownerId&&req.ownerId!==qCurrentUserId()&&!(req.source==='collection'&&qLoadedWorkspaceOwner()))return qNorm(item?.targetPrice);
    const row=req?.source==='collection'?qFindCollectionRow(item):qFindCpRow(item);
    if(row){
      if(req?.source==='collection' && Object.prototype.hasOwnProperty.call(row,'targetPrice')) return qNorm(qCollectionEffectiveValue(row,'targetPrice'));
      if(req?.source==='cp'){
        if(Object.prototype.hasOwnProperty.call(row,'targetPrice')) return qNorm(row.targetPrice);
        if(Object.prototype.hasOwnProperty.call(row,'Supp. FOB')) return qNorm(row['Supp. FOB']);
      }
    }
    return qNorm(item?.targetPrice);
  }

  function qTargetDelta(targetValue,priceValue){
    const target=qMoneyNumber(targetValue),price=qMoneyNumber(priceValue);
    if(!Number.isFinite(target)||target<=0||!Number.isFinite(price)||price<=0) return null;
    const percent=((price-target)/target)*100;
    const rounded=Math.abs(percent)<0.05?0:Math.round(percent*10)/10;
    const locale=(typeof appLang!=='undefined'&&appLang==='en')?'en-GB':'tr-TR';
    const amount=Math.abs(rounded).toLocaleString(locale,{minimumFractionDigits:Number.isInteger(rounded)?0:1,maximumFractionDigits:1});
    return {target,price,percent:rounded,meetsTarget:price<=target,text:rounded===0?'0%':`${rounded<0?'−':'+'}${amount}%`};
  }

  // `kol:<rowId>` yalnız TEK kullanıcının Koleksiyon çalışma alanında anlamlıdır:
  // rowId'ler kullanıcı başına 1'den başlar ve veri taşıma / yeniden import /
  // reset sonrası yeniden dağıtılır. Bu yüzden aynı modelKey tek başına "aynı
  // model" demek değildir. Eşleşme için (1) Koleksiyon kayıtlarında aynı
  // quotation sahibi ve (2) kayıt anındaki PLM ID / Model adı anlık
  // görüntülerinden en az birinin uyuşması gerekir. Tek alanın (ör. yalnız
  // model adı) revize edilmesi eşleşmeyi bozmaz; ikisi de farklıysa bu artık
  // başka bir modeldir ve eski fiyat ona taşınmaz.
  function qIdentityCompatible(a,b){
    const pairs=[[a?.plmId,b?.plmId],[a?.modelCode,b?.modelCode]]
      .map(([x,y])=>[qNorm(x).toLocaleLowerCase('tr-TR'),qNorm(y).toLocaleLowerCase('tr-TR')])
      .filter(([x,y])=>x&&y);
    return !pairs.length||pairs.some(([x,y])=>x===y);
  }
  function qSameCollectionOwner(reqA,reqB){
    return qNorm(reqA?.ownerId)===qNorm(reqB?.ownerId);
  }
  function qLineMatchesCollectionIdentity(line,row){
    const model={plmId:qCollectionEffectiveValue(row,'plmId'),modelCode:qCollectionEffectiveValue(row,'modelKod')};
    return Boolean(qNorm(line?.plmId)&&qNorm(model.plmId)||qNorm(line?.modelCode)&&qNorm(model.modelCode))&&qIdentityCompatible(line,model);
  }
  function qBestForModel(req,item){
    let best=null;
    const source=req?.source==='cp'?'cp':'collection';
    const modelKey=qNorm(item?.modelKey);
    if(!modelKey)return null;
    // Best Price is shared across every quotation for the same source/model.
    // The price remains owned by its original quotation line; only the derived
    // Best Price / Mfr view is global.
    qLoad().requests.forEach(otherReq=>{
      if(otherReq.source!==source)return;
      if(source==='collection'&&!qSameCollectionOwner(req,otherReq))return;
      (otherReq.items||[]).forEach(line=>{
        if(qNorm(line.modelKey)!==modelKey||!qValidPrice(line.price))return;
        if(!qIdentityCompatible(item,line))return;
        const price=qMoneyNumber(line.price);
        if(!best||price<best.price){
          best={price,manufacturer:qNorm(line.manufacturer),lineId:line.id};
        }
      });
    });
    return best;
  }


  function qItemDropped(_req,item){
    return !!item?.dropped;
  }

  function qDetachLegacyCollectionDrops(){
    try{if(BLStorage.getItem(LEGACY_DROP_DETACH_KEY)==='1')return 0;}catch(e){}
    if(typeof kolRows==='undefined'||!Array.isArray(kolRows)||!kolRows.length)return 0;
    const affectedRows=new Set();
    qLoad().requests.forEach(req=>{
      if(req.source!=='collection'||req.ownerId!==qCurrentUserId())return;
      req.items.forEach(item=>{if(item.dropped&&Number.isFinite(Number(item.rowId)))affectedRows.add(Number(item.rowId));});
    });
    let changed=0;
    kolRows.forEach(row=>{
      if(affectedRows.has(Number(row.id))&&row.dropped){row.dropped=false;changed++;}
    });
    if(changed&&typeof saveKolRows==='function')saveKolRows();
    try{BLStorage.setItem(LEGACY_DROP_DETACH_KEY,'1');}catch(e){}
    if(changed&&typeof renderKol==='function'&&document.body?.dataset?.activeTab==='koleksiyon')renderKol();
    return changed;
  }

  function qBuildExportRows(req){
    const groups=new Map();
    (req?.items||[]).forEach((item,index)=>{
      let row=groups.get(item.modelKey);
      if(!row){
        const current=req.ownerId===qCurrentUserId()?(req.source==='collection'?qFindCollectionRow(item):qFindCpRow(item)):null;
        row=current?{...current}:{};
        row.id=row.id??item.rowId??index+1;
        row.plmId=qNorm(row.plmId||row['PLM ID']||item.plmId);
        row.modelKod=qNorm(qCollectionEffectiveValue(row,'modelKod')||row['Model Name']||item.modelCode);
        row.lisans=qNorm(qCollectionEffectiveValue(row,'lisans')||row['License']||item.license);
        row.urunTipi=qNorm(qCollectionEffectiveValue(row,'urunTipi')||row['Category']||item.category);
        row.colour=qNorm(row.colour||row['Colour']||item.colour);
        row.fabric=qFabricValue(row)||qNorm(item.fabric);
        row.season=qNorm(qCollectionEffectiveValue(row,'season')||row['Season']||item.season);
        row.targetPrice=qItemTargetPrice(req,item);
        row.img=qCollectionImageSrc(row,item);
        row._quotationPrices={};
        row._quotationApprovals={};
        groups.set(item.modelKey,row);
      }
      row._quotationPrices[item.manufacturer]=qNorm(item.price);
      row._quotationApprovals[item.manufacturer]=!!item.approved;
    });
    return [...groups.values()];
  }

  async function qExportRequest(req,button){
    const bridge=window.BL_KOL_PRICING_EXCEL;
    if(!bridge?.build||!bridge?.download){
      if(typeof showToast==='function')showToast(qLang('Excel oluşturma modülü hazır değil.','Excel export module is not ready.'));
      return false;
    }
    // #1079 WS6d: tek senkron okuma; CP/Koleksiyon satır aramaları kapsam dizinini kullanır.
    const rows=qWithCollectionRead(()=>qBuildExportRows(req));
    if(!rows.length){if(typeof showToast==='function')showToast(qLang('Aktarılacak model yok.','There are no models to export.'));return false;}
    const names=[...new Set([...(req.manufacturers||[]).map(m=>qNorm(m.name)),...(req.items||[]).map(item=>qNorm(item.manufacturer))].filter(Boolean))];
    const extraColumns=names.map(name=>({
      label:`[${name}] Quotation Price`,width:24,money:true,
      value:row=>row._quotationPrices?.[name]||'',
      approved:row=>!!row._quotationApprovals?.[name],
    }));
    const old=button?.innerHTML;
    if(button){button.disabled=true;button.textContent=qLang('Hazırlanıyor…','Preparing…');}
    try{
      const date=new Date(req.createdAt||Date.now()),pad=value=>String(value).padStart(2,'0');
      const safeTitle=(typeof kolSafePricingFileName==='function'?kolSafePricingFileName(qRequestTitle(req)):qRequestTitle(req).replace(/[^A-Za-z0-9._-]+/g,'_'))||'Quotation_History';
      const fileName=`Quotation_History_${safeTitle}_${date.getFullYear()}${pad(date.getMonth()+1)}${pad(date.getDate())}.xlsx`;
      const workbook=await bridge.build(rows,safeTitle,{extraColumns,fileName,sheetName:'Quotation History'});
      bridge.download(workbook);
      if(typeof showToast==='function')showToast(qLang(`Quotation Excel oluşturuldu (${rows.length} model).`,`Quotation Excel created (${rows.length} models).`));
      return true;
    }catch(err){
      if(typeof showToast==='function')showToast(qLang('Quotation Excel oluşturulamadı: ','Quotation Excel could not be created: ')+(err?.message||String(err)));
      return false;
    }finally{if(button){button.disabled=false;button.innerHTML=old;}}
  }

  /* Koleksiyon satırındaki fiyat haritası quotation kaleminden yazılır.
     v5.99: DÜŞÜLEN (dropped) kalem artık haritadan SİLİNİR. Önceden yalnız
     yazma vardı; düşülen bir üreticinin fiyatı Koleksiyon'da kalmaya devam
     ediyor ve Best Price hesabına giriyordu. Aynı sebeple onaylı üretici de
     düşülünce temizlenir — silinmiş bir teklifin üreticisi "nihai üretici"
     olarak kalmamalı. */
  function qCollectionPricingMap(row){
    const value=qCollectionEffectiveValue(row,'pricing');
    return value&&typeof value==='object'&&!Array.isArray(value)?{...value}:{...(row?.pricing||{})};
  }

  /* Quotations, Collection tablosundaki fiyatı ham row.pricing üzerinden
     değiştiremez. Model/renk gruplarında pricing modelSharedValues veya
     variantOverrides içinden okunabilir; ham satırı değiştirmek bu durumda
     Pricing History'yi temizlerken Collection'da eski Best Price'ın görünmeye
     devam etmesine yol açar. Bu yardımcı, app-main'deki kanonik grup yazma
     kurallarıyla aynı depoya yazar. Bir variant quotation satırı açıkça o
     renge aittir; linked ise fiyat değişikliği otomatik olarak renk override'ı
     olur. Parent satır ise paylaşılmış model fiyatını günceller. */
  function qWriteCollectionGroupedValue(row,key,value){
    if(!row||!key)return row;
    const api=window.BLCollectionModelGroups;
    const members=api?.groupFor?.(kolRows,row.modelGroupId)||[];
    const grouped=members.length>1;
    const overridden=api?.hasVariantOverride?api.hasVariantOverride(row,key):Boolean(row.variantOverrides&&Object.prototype.hasOwnProperty.call(row.variantOverrides,key));
    let nextRows=null;
    if(grouped&&api){
      if(overridden||row.modelGroupRole==='variant') nextRows=api.setVariantOverride?.(kolRows,row.id,key,value)||null;
      else if(row.modelGroupRole==='parent') nextRows=api.setSharedValue?.(kolRows,row.modelGroupId,key,value)||null;
    }
    if(Array.isArray(nextRows)){
      kolRows=typeof kolNormalizeModelGroups==='function'?kolNormalizeModelGroups(nextRows):nextRows;
      return kolRows.find(item=>String(item?.id)===String(row.id))||row;
    }
    row[key]=value;
    return row;
  }

  function qWritePriceToCollection(req,line,{save=true}={}){
    if(!req||!qCanProjectToCollection(req))return false;
    // Eski (geçmiş) kayıttaki düzenleme Koleksiyon'daki güncel fiyatı/onayı değiştirmez.
    if(!qIsCurrentLine(req,line))return false;
    let row=qFindCollectionRow(line); if(!row) return false;
    const manufacturer=qNorm(line.manufacturer); if(!manufacturer)return false;
    const pricing=qCollectionPricingMap(row);
    if(line.dropped) delete pricing[manufacturer];
    else pricing[manufacturer]=qValidPrice(line.price)?qMoneyDisplay(line.price):qNorm(line.price);
    row=qWriteCollectionGroupedValue(row,'pricing',pricing);

    const currentConfirmed=qNorm(qCollectionEffectiveValue(row,'confirmedManufacturer')||row.confirmedManufacturer);
    let nextConfirmed=currentConfirmed;
    if(line.dropped&&currentConfirmed===manufacturer) nextConfirmed='';
    else if(line.approved&&qValidPrice(line.price)) nextConfirmed=manufacturer;
    else if(currentConfirmed===manufacturer&&!line.approved) nextConfirmed='';
    if(nextConfirmed!==currentConfirmed)row=qWriteCollectionGroupedValue(row,'confirmedManufacturer',nextConfirmed);

    if(typeof kolApplyRulePricing==='function') kolApplyRulePricing(row);
    if(save&&typeof saveKolRows==='function') saveKolRows();
    return true;
  }

  function qSameCollectionRow(row,line){
    const candidate=qFindCollectionRow(line);
    return Boolean(candidate&&String(candidate.id)===String(row?.id));
  }
  function qLatestCollectionLine(row,manufacturer,{approvedOnly=false}={}){
    let hit=null;
    qLoad().requests.forEach(request=>{
      if(request.source!=='collection'||request.ownerId!==qCurrentUserId())return;
      (request.items||[]).forEach(item=>{
        if(item.dropped||qNorm(item.manufacturer)!==qNorm(manufacturer)||!qSameCollectionRow(row,item))return;
        if(approvedOnly&&(!item.approved||!qValidPrice(item.price)))return;
        const stamp=qRequestStamp(request);
        if(!hit||stamp>=hit.stamp)hit={request,item,stamp};
      });
    });
    return hit;
  }
  function qLatestApprovedCollectionLine(row){
    let hit=null;
    qLoad().requests.forEach(request=>{
      if(request.source!=='collection'||request.ownerId!==qCurrentUserId())return;
      (request.items||[]).forEach(item=>{
        if(item.dropped||!item.approved||!qValidPrice(item.price)||!qSameCollectionRow(row,item)||!qIsCurrentLine(request,item))return;
        const stamp=qRequestStamp(request);
        if(!hit||stamp>=hit.stamp)hit={request,item,stamp};
      });
    });
    return hit;
  }

  /* Bir quotation tamamen silindiğinde Pricing History zaten qState üzerinden
     kaybolur. Collection tarafı ise ayrı bir projection tuttuğu için silinen
     request'in model+üretici hücrelerini kalan quotation kayıtlarından yeniden
     kurmak gerekir. Yalnız silinen request'in dokunduğu üreticiler uzlaştırılır;
     böylece quotation dışı legacy/manual fiyatlara dokunulmaz. */
  function qReconcileCollectionAfterRequestRemoval(removedRequest){return qReconcileCollectionForRequest(removedRequest,false);}
  /* Çöp Kutusu'ndan geri yükleme silmenin tersidir: talep yerel duruma geri
     eklendikten sonra aynı hücreler yeniden kurulur, böylece silmede Koleksiyon'dan
     kalkan fiyatlar ve onaylı üretici de geri gelir. */
  function qReconcileCollectionAfterRequestRestore(restoredRequest){return qReconcileCollectionForRequest(restoredRequest,true);}
  function qReconcileCollectionForRequest(request,restored){
    if(!request||request.source!=='collection'||request.ownerId!==qCurrentUserId())return 0;
    const affected=new Map();
    (request.items||[]).forEach(item=>{
      const row=qFindCollectionRow(item),manufacturer=qNorm(item.manufacturer);
      if(!row||!manufacturer)return;
      const key=String(row.id);
      if(!affected.has(key))affected.set(key,{row,manufacturers:new Set()});
      affected.get(key).manufacturers.add(manufacturer);
    });
    let changed=0;
    affected.forEach(({row:initialRow,manufacturers})=>{
      let row=kolRows.find(item=>String(item?.id)===String(initialRow.id))||initialRow;
      const pricing=qCollectionPricingMap(row);
      manufacturers.forEach(manufacturer=>{
        const remaining=qLatestCollectionLine(row,manufacturer);
        if(remaining)pricing[manufacturer]=qValidPrice(remaining.item.price)?qMoneyDisplay(remaining.item.price):qNorm(remaining.item.price);
        else delete pricing[manufacturer];
      });
      row=qWriteCollectionGroupedValue(row,'pricing',pricing);

      const currentConfirmed=qNorm(qCollectionEffectiveValue(row,'confirmedManufacturer')||row.confirmedManufacturer);
      if(restored){
        // Onaylı üretici yalnız en güncel onaylı satır geri yüklenen talepteyse ve
        // hücre boşsa ya da bu talebin üreticilerinden birini gösteriyorsa geri
        // yazılır; arada elle seçilmiş başka bir üretici ezilmez.
        const latestApproved=qLatestApprovedCollectionLine(row);
        if(latestApproved&&latestApproved.request.id===request.id&&(!currentConfirmed||manufacturers.has(currentConfirmed))){
          const next=qNorm(latestApproved.item.manufacturer);
          if(next!==currentConfirmed)row=qWriteCollectionGroupedValue(row,'confirmedManufacturer',next);
        }
      }else if(currentConfirmed&&manufacturers.has(currentConfirmed)){
        const remainingApproved=qLatestApprovedCollectionLine(row);
        row=qWriteCollectionGroupedValue(row,'confirmedManufacturer',remainingApproved?qNorm(remainingApproved.item.manufacturer):'');
      }
      if(typeof kolApplyRulePricing==='function')kolApplyRulePricing(row);
      changed++;
    });
    if(changed&&typeof saveKolRows==='function')saveKolRows();
    return changed;
  }

  /* Sahibin istemcisinde uzlaştırma: editör (veya başka cihaz) sahibin talep
     satırında fiyat/onay/drop değiştirdiyse, sahip Koleksiyon'unu açtığında bu
     değişiklik Koleksiyon'a bir kez yansıtılır. Her satırın yansıtılan son
     değişiklik zamanı saklanır; sahibin Koleksiyon'da sonradan yaptığı elle
     düzeltme her açılışta geri alınmaz. Yalnız sunucu defterinde değişikliği
     başka bir kullanıcıya ait görünen satırlar işlenir. */
  const PROJECTED_KEY='lcw.quotations.projectedLineEdits.v1';
  function qProjectForeignLineEdits(){
    if(typeof kolRows==='undefined'||!Array.isArray(kolRows)||!kolRows.length)return 0;
    let raw=null;try{raw=BLStorage.getItem(PROJECTED_KEY);}catch(_){raw=null;}
    let stamps={};try{stamps=JSON.parse(raw||'{}')||{};}catch(_){stamps={};}
    /* Yalnız talep SAHİBİNİN istemcisi yansıtır: düzenleyicinin kendi girdiği
       fiyat sahibin Koleksiyon'una zaten qWritePriceToCollection ile yazılır;
       düzenleyici istemcisinin sahibin eski kayıtlarını yeniden yazması, sahibin
       Koleksiyon'da elle yaptığı düzeltmeyi ezerdi. Bu cihazdaki ilk çalışmada
       mevcut kayıtlar yalnız işaretlenir (yeni cihaz eski değerleri geri yazmaz). */
    const me=qCurrentUserId(),firstRun=raw==null;let changed=0,dirty=false;
    // Yerel ayarlı küçük harf dönüşümü pahalıdır; çalışma içinde üretici adı başına bir kez yapılır.
    const pending=new Map(),lowered=new Map(),cellKey=item=>{const name=qNorm(item.manufacturer);if(!lowered.has(name))lowered.set(name,name.toLocaleLowerCase('tr-TR'));return `${qNorm(item.rowId)}|${lowered.get(name)}`;};
    const owned=qLoad().requests.filter(req=>!(req.source!=='collection'||qNorm(req.ownerId)!==me||!qCanProjectToCollection(req)));
    /* Hücrenin en yeni satır değişikliği BÜTÜN satırlardan bulunur: sahibin
       kendi (bu ya da diğer cihazındaki, Koleksiyon'dan elle düzeltme dahil)
       daha yeni değişikliği ve daha önce yansıtılmış daha yeni bir editör
       değişikliği, geç görünen eski bir editör değişikliğiyle geri alınmaz. */
    const candidates=[];
    owned.forEach(req=>{
      (req.items||[]).forEach(item=>{
        const at=qNorm(item.updatedAt),by=qNorm(item.updatedBy);
        if(!at||!by||by===me)return;
        if(!qIsCurrentLine(req,item))return;
        if(String(stamps[item.id]||'')>=at)return;
        stamps[item.id]=at;dirty=true;
        if(firstRun)return;
        candidates.push({req,item,at,key:cellKey(item)});
      });
    });
    if(candidates.length){
      // Yalnız yeni yabancı değişikliğin modelleri taranır (değişiklik yoksa ek maliyet yok).
      // rowId normalize edilmiş (sayı/null) değerdir; üyelik ham değerle denetlenir.
      const rows=new Set(candidates.map(entry=>entry.item.rowId)),keys=new Map(candidates.map(entry=>[entry.item,entry.key])),latestAt=new Map();
      owned.forEach(req=>(req.items||[]).forEach(item=>{if(!rows.has(item.rowId)||!qIsCurrentLine(req,item))return;const at=qNorm(item.updatedAt);if(!at)return;const key=keys.get(item)||cellKey(item);if(at>(latestAt.get(key)||''))latestAt.set(key,at);}));
      candidates.forEach(({req,item,at,key})=>{
        /* Aynı model × üretici için birden çok talep olabilir (yeniden teklif).
           Yalnız en yeni satır yansıtılır; eşit zamanda onaylı olan kazanır.
           Böylece eski talepteki satır yeni onayı ve fiyatı geri almaz. */
        if((latestAt.get(key)||'')>at)return;
        const prev=pending.get(key);
        const newer=!prev||at>prev.at||(at===prev.at&&item.approved===true&&prev.item.approved!==true);
        if(newer)pending.set(key,{req,item,at});
      });
    }
    [...pending.values()].sort((a,b)=>a.at.localeCompare(b.at)).forEach(({req,item})=>{if(qWritePriceToCollection(req,item,{save:false}))changed++;});
    if(dirty){
      const entries=Object.entries(stamps).sort((a,b)=>String(b[1]).localeCompare(String(a[1]))).slice(0,5000);
      try{BLStorage.setItem(PROJECTED_KEY,JSON.stringify(Object.fromEntries(entries)));}catch(_){}
    }else if(firstRun){try{BLStorage.setItem(PROJECTED_KEY,'{}');}catch(_){}}
    if(changed){if(typeof saveKolRows==='function')saveKolRows();qRefreshCollection();}
    return changed;
  }

  function qRefreshCollection(){
    if(typeof document!=='undefined' && document.body?.dataset?.activeTab==='koleksiyon' && typeof renderKol==='function') renderKol();
  }

  async function recordRequest(source,rows,manufacturers){
    await qReady;
    const src=source==='cp'?'cp':'collection';
    const safeRows=Array.isArray(rows)?rows.filter(Boolean):[];
    const safeMfrs=(Array.isArray(manufacturers)?manufacturers:[]).map(m=>({name:qNorm(m?.name),email:qNorm(m?.email)})).filter(m=>m.name);
    // Üretici seçimi isteğe bağlıdır: üreticisiz talep modelleri req.models ile taşır,
    // üreticiler sonra Fiyat Masası'ndan elle eklenir.
    if(!safeRows.length)return null;
    if(src==='cp'&&safeRows.some(row=>row._canEdit===false)){qViewOnlyNotice();return null;}
    const created=qNextCreatedAt(),user=qCurrentUser();
    const req={id:qId('quotation'),source:src,createdAt:created,updatedAt:created,status:'active',closedAt:'',ownerId:qCurrentUserId(),ownerName:qNorm(user?.displayName||user?.username),editorIds:[],note:'',capacityConfirmed:false,manufacturers:safeMfrs,items:[],models:[],sortOrder:Date.now()};
    safeRows.forEach((row,ri)=>{
      const modelSeed=src==='collection'?`kol:${row.id}`:`cp:${qNorm(row._sourceOrderCode)||qNorm(row.plmId)||qNorm(row.modelKod)||ri}`;
      const base={
          modelKey:modelSeed,rowId:src==='collection'?Number(row.id):null,
          orderCode:qNorm(row._sourceOrderCode||row['Order Code']),plmId:qNorm(row.plmId||row['PLM ID']),modelCode:qNorm(row.modelKod||row['Model Name']),license:qNorm(row.lisans||row['License']),
          category:qNorm(row.urunTipi||row['Category']),colour:qNorm(row.colour||row['Colour']),colourCode:qNorm(row.colourCode||row['C.Code']||row['Colour Code']),fabric:qFabricValue(row),season:qNorm(row.season||row['Season']),
          picture:qCollectionImageSrc(row),inStoreMonth:qNorm(row.inStoreMonth||row['In Store Month']||row['In-Store (Model Budget)']||row.inStore),quantity:Number.isFinite(qMoneyNumber(row.quantity!=null?row.quantity:row['Order Quantity']))?qMoneyNumber(row.quantity!=null?row.quantity:row['Order Quantity']):null,targetPrice:qNorm(row.targetPrice||row['Supp. FOB']),
      };
      if(!safeMfrs.length){req.models.push(qModelSeed(base));return;}
      safeMfrs.forEach((m,mi)=>{
        // Önceki teklif yeni kayda taşınır (eski kayıt değişmez): önce hücrenin güncel fiyat talebi satırı,
        // yoksa Koleksiyon'daki fiyat. Taşınan fiyat "önceki" olarak işaretlenir; revize edilince işaret kalkar.
        const previous=src==='collection'&&qCanProjectToCollection(req)?qPreviousOffer(req.ownerId,base,m.name):null;
        const collectionPrice=row.pricing&&row.pricing[m.name];
        const oldPrice=previous?previous.line.price:collectionPrice;
        const carriedFrom=previous?{requestId:previous.req.id,lineId:previous.line.id,price:qMoneyDisplay(previous.line.price),at:previous.req.createdAt||'',source:'quotation'}:(qValidPrice(collectionPrice)?{requestId:'',lineId:'',price:qMoneyDisplay(collectionPrice),at:'',source:'collection'}:null);
        req.items.push({
          id:qId(`quote-${ri}-${mi}`),...base,
          manufacturer:m.name,manufacturerEmail:m.email,price:qValidPrice(oldPrice)?qMoneyDisplay(oldPrice):'',approved:src==='collection'&&qNorm(row.confirmedManufacturer)===m.name&&qValidPrice(oldPrice),dropped:false,
          ...(carriedFrom?{carriedFrom}:{}),
        });
      });
    });
    try{
      const data=await qApi('/api/quotations',{method:'POST',body:JSON.stringify(req)});
      const saved=qReplaceRequest(data.request||req);qActiveSource=src;qActiveId=saved.id;return saved;
    }catch(err){
      if(typeof showToast==='function')showToast(qLang('Quotation kaydı oluşturulamadı: ','Quotation could not be created: ')+(err?.message||String(err)));
      return null;
    }
  }


  /* Koleksiyon'da elle girilen fiyatlar ayrı ayrı quotation oluşturmaz.
     Kullanıcının tek "manual-collection" quotation'ı altında toplanır.
     Mevcut gerçek quotation satırı varsa v6.34 davranışı korunur ve o satır
     yerinde güncellenir; yalnız hiçbir mevcut satır yoksa manuel kovaya eklenir. */
  async function recordManualCollectionPrice(row,manufacturer,{price,approved=false,_retried=false}={}){
    await qReady;
    if(!row)return null;
    const raw=manufacturer&&typeof manufacturer==='object'?manufacturer:{name:manufacturer};
    const m={name:qNorm(raw?.name),email:qNorm(raw?.email)};
    if(!m.name)return null;
    const rowId=Number(row.id);
    if(!Number.isFinite(rowId))return null;
    const displayPrice=qValidPrice(price)?qMoneyDisplay(price):(qValidPrice(row.pricing?.[m.name])?qMoneyDisplay(row.pricing[m.name]):'');
    if(!displayPrice)return null;

    // Başka bir quotation içinde bu model + üretici zaten varsa yeni manuel
    // satır açma; kullanıcının düzenlediği gerçek kaydı yerinde güncelle.
    const existing=findCollectionLine(rowId,m.name);
    if(existing){
      const updated=updateCollectionLine(rowId,m.name,{price:displayPrice,approved:Boolean(approved)});
      if(updated){
        await qFlushSaves();
        const req=qLoad().requests.find(r=>r.id===existing.requestId)||null;
        return {request:req,created:false,added:false,updatedExisting:true};
      }
    }

    // Çoklu pencere / cihazda mümkün olduğunca güncel ortak durumu gör.
    await qHydrateShared(true);
    let bucket=qLoad().requests.find(req=>req?.source==='collection'
      &&req?.origin==='manual-collection'
      &&req?.ownerId===qCurrentUserId()
      &&qCanEditRequest(req));

    const buildItem=()=>({
      id:qId('manual-price'),modelKey:`kol:${rowId}`,rowId,
      orderCode:qNorm(row._sourceOrderCode||row['Order Code']),plmId:qNorm(row.plmId||row['PLM ID']),modelCode:qNorm(row.modelKod||row['Model Name']),license:qNorm(row.lisans||row['License']),
      category:qNorm(row.urunTipi||row['Category']),colour:qNorm(row.colour||row['Colour']),colourCode:qNorm(row.colourCode||row['C.Code']||row['Colour Code']),fabric:qFabricValue(row),season:qNorm(row.season||row['Season']),
      picture:qCollectionImageSrc(row),inStoreMonth:qNorm(row.inStoreMonth||row['In Store Month']||row['In-Store (Model Budget)']||row.inStore),quantity:Number.isFinite(qMoneyNumber(row.quantity!=null?row.quantity:row['Order Quantity']))?qMoneyNumber(row.quantity!=null?row.quantity:row['Order Quantity']):null,targetPrice:qNorm(row.targetPrice||row['Supp. FOB']),
      manufacturer:m.name,manufacturerEmail:m.email,price:displayPrice,approved:Boolean(approved),dropped:false,
    });

    if(!bucket){
      const created=qNow(),user=qCurrentUser();
      const req={
        id:qId('quotation-manual'),source:'collection',origin:'manual-collection',
        createdAt:created,updatedAt:created,status:'active',closedAt:'',
        ownerId:qCurrentUserId(),ownerName:qNorm(user?.displayName||user?.username),
        editorIds:[],note:'',capacityConfirmed:false,manufacturers:[m],
        items:[buildItem()],sortOrder:Date.now()
      };
      try{
        const data=await qQueue(()=>qApi('/api/quotations',{method:'POST',body:JSON.stringify(req)}));
        const saved=qReplaceRequest(data.request||req);qActiveSource='collection';qActiveId=saved.id;
        return {request:saved,created:true,added:true,updatedExisting:false};
      }catch(err){
        if(err?.status===409&&!_retried){
          await qHydrateShared(true);
          return recordManualCollectionPrice(row,m,{price:displayPrice,approved,_retried:true});
        }
        if(typeof showToast==='function')showToast(qLang('Manuel quotation kaydı oluşturulamadı: ','Manual quotation could not be created: ')+(err?.message||String(err)));
        return null;
      }
    }

    const sameName=(a,b)=>qNorm(a).toLocaleLowerCase('tr-TR')===qNorm(b).toLocaleLowerCase('tr-TR');
    const mfr=bucket.manufacturers.find(item=>sameName(item?.name,m.name));
    if(!mfr)bucket.manufacturers.push(m);
    else if(!qNorm(mfr.email)&&m.email)mfr.email=m.email;

    let line=(bucket.items||[]).find(item=>Number(item?.rowId)===rowId&&sameName(item?.manufacturer,m.name));
    if(line){
      const fresh=buildItem(),keepId=line.id;
      Object.assign(line,fresh,{id:keepId,dropped:false});
    }else{
      line=buildItem();bucket.items.push(line);
    }
    bucket.updatedAt=qNow();
    try{
      const data=await qQueue(()=>qApi(`/api/quotations/${encodeURIComponent(bucket.id)}`,{method:'PUT',body:JSON.stringify(bucket)}));
      const saved=qReplaceRequest(data.request||bucket);qActiveSource='collection';qActiveId=saved.id;
      return {request:saved,created:false,added:true,updatedExisting:false};
    }catch(err){
      if(err?.status===409&&!_retried){
        await qHydrateShared(true);
        return recordManualCollectionPrice(row,m,{price:displayPrice,approved,_retried:true});
      }
      if(typeof showToast==='function')showToast(qLang('Manuel quotation kaydı güncellenemedi: ','Manual quotation could not be updated: ')+(err?.message||String(err)));
      return null;
    }
  }

  async function renameManufacturer(oldName,newName){
    await qReady;
    const old=qNorm(oldName),next=qNorm(newName);if(!old||!next||old===next)return;
    const affected=[];
    qLoad().requests.forEach(req=>{
      // v6.52 — "eski kayıtlara da yansıt": kapalı kayıtları atlayan şart
      // kaldırıldı (v6.51'de içerik düzenleme kilidi zaten kalkmıştı, bu
      // fonksiyon o karardan bağımsız kendi eski kısıtlamasını taşıyordu).
      // Sahiplik kontrolü (yalnız kendi kayıtların) BİLEREK korunuyor.
      if(req.ownerId!==qCurrentUserId())return;
      let changed=false;
      req.manufacturers.forEach(m=>{if(m.name===old){m.name=next;changed=true;}});
      req.items.forEach(item=>{if(item.manufacturer===old){item.manufacturer=next;changed=true;}});
      if(changed){req.updatedAt=qNow();affected.push(req);}
    });
    if(affected.length)qSave(affected);
  }

  /* v6.52 — Koleksiyon'da bir modelin PLM ID / Model Name / Category / Colour /
     Season / License alanı değiştiğinde, o modele ait quotation satırları da
     senkronlanır. Eşleşme item.rowId (Koleksiyon satırının KALICI kimliği)
     üzerinden yapılır — model adı DEĞİŞSE BİLE rowId sabit kaldığı için doğru
     satır bulunur. recordRequest ile AYNI alan haritasını kullanır, aksi halde
     iki yol zamanla ayrışıp bir kısmı güncel bir kısmı bayat kalırdı.
     Yalnız GERÇEKTEN DEĞİŞEN alanlar `updates` içinde gelir; boş obje veya
     eşleşme yoksa hiçbir şey yapılmaz. Kapalı kayıtlar da (v6.51'den beri
     düzenlenebilir oldukları için) senkronlanır; sahiplik kontrolü
     renameManufacturer ile tutarlı şekilde uygulanır. */
  const KOL_MODEL_FIELD_MAP=Object.freeze({modelKod:'modelCode',plmId:'plmId',urunTipi:'category',colour:'colour',season:'season',lisans:'license'});
  // kolFieldKey Koleksiyon'daki hücre anahtarıdır (ör. 'modelKod'); çağıran
  // taraf (app-main.js) quotation item şemasını (modelCode vb.) bilmek zorunda
  // kalmasın diye eşleme burada, tek yerde çözülür.
  function syncModelFields(rowId,kolFieldKey,value){
    const id=Number(rowId),itemField=KOL_MODEL_FIELD_MAP[kolFieldKey];
    if(!Number.isFinite(id)||!itemField)return;
    const next=qNorm(value);
    const affected=[];
    qLoad().requests.forEach(req=>{
      if(req.ownerId!==qCurrentUserId())return;
      let changed=false;
      req.items.forEach(item=>{
        if(item.rowId!==id)return;
        if(item[itemField]!==next){item[itemField]=next;changed=true;}
      });
      if(changed){req.updatedAt=qNow();affected.push(req);}
    });
    if(affected.length)qSave(affected);
  }
  async function syncModelFieldsDurable(rowId,key,value){
    const before=qSaveFailureSerial;syncModelFields(rowId,key,value);await qFlushSaves();if(qSaveFailureSerial!==before)throw qSaveFailureError;
  }

  function qMoveRequest(dragId,targetId,placeAfter=false){
    const st=qLoad(),drag=st.requests.find(r=>r.id===dragId),target=st.requests.find(r=>r.id===targetId);
    if(!drag||!target||drag.id===target.id||drag.source!==target.source)return false;
    if(!qCanEditRequest(drag)||!qCanEditRequest(target)){qViewOnlyNotice(drag);return false;}
    const source=drag.source,ordered=st.requests.filter(r=>r.source===source).sort((a,b)=>(Number(b.sortOrder)||0)-(Number(a.sortOrder)||0));
    const from=ordered.findIndex(r=>r.id===dragId);if(from<0)return false;
    ordered.splice(from,1);
    let to=ordered.findIndex(r=>r.id===targetId);if(to<0)return false;
    if(placeAfter)to+=1;
    const before=ordered[to-1],after=ordered[to];
    if(before&&after)drag.sortOrder=((Number(before.sortOrder)||0)+(Number(after.sortOrder)||0))/2;
    else if(before)drag.sortOrder=(Number(before.sortOrder)||0)-1;
    else if(after)drag.sortOrder=(Number(after.sortOrder)||0)+1;
    else drag.sortOrder=Date.now();
    drag.updatedAt=qNow();qSave(drag);return true;
  }

  async function qMergeRequest(dragId,targetId){
    const st=qLoad(),source=st.requests.find(r=>r.id===dragId),target=st.requests.find(r=>r.id===targetId);
    if(!source||!target||source.id===target.id||source.source!==target.source)return false;
    if(!qCanDeleteRequest(source)||!qCanDeleteRequest(target)){qViewOnlyNotice(source);return false;}
    // v6.51 — v6.47'de sunucu ve sürükleme (draggable) tarafı kapalı kayıtlara
    // açılmıştı ama BU istemci ön-kontrolü (drop sonrası, sunucuya istek
    // gitmeden önce) gözden kaçmıştı; kapalı kayıt sürüklenebiliyordu ama
    // bırakıldığında burada sessizce reddediliyordu. Artık kaldırıldı.
    const message=qLang(
      `“${qRequestTitle(source)}” kaydı “${qRequestTitle(target)}” kaydının içine birleştirilsin mi? Hedef kayıt korunacak, kaynak kayıt kaldırılacaktır.`,
      `Merge “${qRequestTitle(source)}” into “${qRequestTitle(target)}”? The target record will be kept and the source record removed.`
    );
    if(!confirm(message))return false;
    try{
      await qFlushSaves();
      const data=await qApi('/api/quotations/merge',{method:'POST',body:JSON.stringify({sourceId:source.id,targetId:target.id})});
      if(!data.request)throw new Error(qLang('Birleştirilmiş kayıt alınamadı.','The merged record was not returned.'));
      st.requests=st.requests.filter(item=>item.id!==data.removedId&&item.id!==data.request.id);
      st.requests.push(qNormalizeRequest(data.request));qTableStates.delete(data.removedId);qPersistLocal();
      qActiveId=data.request.id;
      if(typeof showToast==='function')showToast(qLang('Quotation kayıtları birleştirildi.','Quotation records were merged.'));
      return true;
    }catch(err){if(typeof showToast==='function')showToast(err?.message||qLang('Quotation kayıtları birleştirilemedi.','Quotation records could not be merged.'));return false;}
  }

  function qClearDragMarks(host){
    if(!host) return;
    host.querySelectorAll('.isDragging,.dropBefore,.dropAfter,.dropMerge').forEach(el=>{el.classList.remove('isDragging','dropBefore','dropAfter','dropMerge');el.setAttribute('aria-grabbed','false');});
  }

  async function qDeleteRequest(req){
    if(!req)return false;
    if(!qCanDeleteRequest(req)){qViewOnlyNotice(req);return false;}
    // Sahibin kendi açık talebini silmesi onu ekip için de kapatır (sunucu: hideRequest); başkasının talebini silmek kişiseldir.
    const closesForTeam=qNorm(req.ownerId)===qCurrentUserId()&&req.status!=='closed';
    const msg=closesForTeam
      ?qLang(`Bu fiyat çalışması sizin görünümünüzden kaldırılacak ve diğer kullanıcılar için Kapanmış olarak işaretlenecek (Devam Eden listesinde görünmez). ${Q_TRASH_DAYS} gün boyunca Çöp Kutusu'ndan geri yükleyebilirsiniz; geri yüklenince yeniden açılır. Devam edilsin mi?`,`This quotation request will be removed from your view and marked as Closed for other users (it will not appear under In Progress). You can restore it from the Trash for ${Q_TRASH_DAYS} days; restoring reopens it. Continue?`)
      :qLang(`Bu fiyat çalışması yalnızca sizin görünümünüzden kaldırılacak ve ${Q_TRASH_DAYS} gün boyunca Çöp Kutusu'ndan eksiksiz geri yüklenebilecek. Diğer kullanıcılar etkilenmez. Devam edilsin mi?`,`This quotation request will only be removed from your view and can be fully restored from the Trash for ${Q_TRASH_DAYS} days. Other users are not affected. Continue?`);
    if(!confirm(msg))return false;
    try{await qApi(`/api/quotations/${encodeURIComponent(req.id)}`,{method:'DELETE'});}
    catch(err){if(typeof showToast==='function')showToast(err?.message||qLang('Fiyat çalışması Çöp Kutusu\'na taşınamadı.','Quotation request could not be moved to the Trash.'));return false;}
    const st=qLoad();st.requests=st.requests.filter(item=>item.id!==req.id);qTableStates.delete(req.id);qPersistLocal();
    // Pricing History qState'ten türediği için request silinince kendiliğinden
    // temizlenir. Collection ise fiyat projection'ını ayrıca tuttuğundan aynı
    // silmeyi kanonik grouped-pricing deposuna da uzlaştır.
    qReconcileCollectionAfterRequestRemoval(req);
    qRefreshCollection();
    const search=document.getElementById('quotationSearch');
    qActiveId=qVisibleRequests(qActiveSource,search?.value||'')[0]?.id||qVisibleRequests(qActiveSource,'')[0]?.id||null;
    if(qWorkspaceMounted)qRenderWorkspaceAll(search?.value||'');else{qRenderNav(search?.value||'');qRenderDetail();}
    if(typeof showToast==='function')showToast(qLang(`Fiyat çalışması Çöp Kutusu'na taşındı; ${Q_TRASH_DAYS} gün içinde geri yükleyebilirsiniz.`,`Quotation request moved to the Trash; you can restore it within ${Q_TRASH_DAYS} days.`));
    return true;
  }

  /* ÇÖP KUTUSU (v2026-12-06). Silinen fiyat talepleri Q_TRASH_DAYS gün listelenir
     ve geri yüklenebilir. Kayıt sunucuda hiç silinmediği için geri yüklenen talep,
     silindiği andan sonraki diğer kullanıcı değişiklikleri dahil eksiksiz döner.
     Liste yalnız pencere açılınca okunur; sıcak yola yük bindirmez. */
  const Q_TRASH_DAYS=90;
  // Çöp Kutusu ucu silme yetkisini ister; yetkisiz kullanıcıya işe yaramayan düğme gösterilmez.
  function qCanUseTrash(){return typeof window.BLHasCapability!=='function'||window.BLHasCapability('QUOTATIONS.DELETE');}
  function qTrashDaysLeft(entry){
    const time=Date.parse(entry?.expiresAt||'');
    return Number.isFinite(time)?Math.max(0,Math.ceil((time-Date.now())/86400000)):null;
  }
  function qTrashRowHtml(entry){
    const labels=(entry.modelLabels||[]).map(qNorm).filter(Boolean);
    const extra=Math.max(0,(Number(entry.modelCount)||0)-labels.length);
    const title=labels.length?`${labels.join(', ')}${extra?` +${extra}`:''}`:qLang('Modelsiz fiyat talebi','Quotation request without models');
    const left=qTrashDaysLeft(entry);
    const meta=[
      `${qSourceLabel(entry.source)} · ${qStatusLabel(entry.status)}`,
      qNorm(entry.ownerName)||'',
      qLang(`${Number(entry.modelCount)||0} model · ${Number(entry.manufacturerCount)||0} üretici`,`${Number(entry.modelCount)||0} models · ${Number(entry.manufacturerCount)||0} manufacturers`),
      entry.deletedAt?qLang(`Silindi: ${qDate(entry.deletedAt)}`,`Deleted: ${qDate(entry.deletedAt)}`):qLang('Silinme tarihi bilinmiyor','Deletion date unknown'),
      left==null?'':qLang(`${left} gün kaldı`,`${left} days left`),
    ].filter(Boolean).join(' · ');
    return `<div class="quotationAccessUser quotationTrashRow" data-trash-row="${qEsc(entry.id)}"><span class="quotationTrashInfo"><strong title="${qEsc(title)}">${qEsc(title)}</strong><small>${qEsc(meta)}</small></span><button type="button" class="tbtn" data-trash-restore="${qEsc(entry.id)}"><svg class="ic"><use href="#i-refresh"/></svg>${qEsc(qLang('Geri Yükle','Restore'))}</button></div>`;
  }
  async function qRestoreFromTrash(id){
    const data=await qApi(`/api/quotations/${encodeURIComponent(id)}/restore`,{method:'POST'});
    if(!data.request)throw new Error(qLang('Geri yüklenen kayıt alınamadı.','The restored record was not returned.'));
    const restored=qReplaceRequest(data.request);
    // Silmede Koleksiyon'dan kaldırılan fiyat ve onaylı üretici geri kurulur.
    qReconcileCollectionAfterRequestRestore(restored);
    qRefreshCollection();
    qActiveId=restored.id;
    const search=document.getElementById('quotationSearch');
    if(qWorkspaceMounted)qRenderWorkspaceAll(search?.value||'');else{qRenderNav(search?.value||'');qRenderDetail();}
    return restored;
  }
  function qOpenQuotationTrash(){
    document.getElementById('quotationTrashModal')?.remove();
    const overlay=document.createElement('div');overlay.id='quotationTrashModal';overlay.className='warnOverlay quotationAccessOverlay';overlay.dataset.uiMigrated='commercial';
    overlay.innerHTML=`<div class="modalCard quotationAccessCard" role="dialog" aria-modal="true" aria-labelledby="quotationTrashTitle">
      <div class="verHistTop"><div><h2 id="quotationTrashTitle">${qEsc(qLang('Çöp Kutusu','Trash'))}</h2></div><button type="button" class="verHistClose" data-trash-close aria-label="${qEsc(qLang('Kapat','Close'))}"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <p class="verHistSub quotationTrashSub">${qEsc(qLang(`Sildiğiniz fiyat talepleri ${Q_TRASH_DAYS} gün burada kalır ve tüm modelleri, üretici teklifleri, onayları ve fiyat geçmişiyle geri yüklenebilir. Süre dolunca kayıt listeden düşer. Silme yalnız sizin görünümünüzü etkiler.`,`Quotation requests you delete stay here for ${Q_TRASH_DAYS} days and can be restored with all their models, manufacturer quotes, approvals and price history. After that they leave this list. Deleting only affects your own view.`))}</p>
      <div class="quotationAccessList" data-trash-list><div class="verHistEmpty">${qEsc(qLang('Yükleniyor…','Loading…'))}</div></div>
      <div class="verHistFoot"><span style="flex:1"></span><button type="button" class="tbtn" data-trash-close>${qEsc(qLang('Kapat','Close'))}</button></div>
    </div>`;
    document.body.appendChild(overlay);
    let releaseKeyboard=()=>{};
    const close=()=>{releaseKeyboard();overlay.remove();};
    releaseKeyboard=window.BLUI?.bindDialogKeyboard(overlay,{onEscape:close})||(()=>{});
    overlay.querySelectorAll('[data-trash-close]').forEach(button=>button.addEventListener('click',close));
    overlay.addEventListener('click',event=>{if(event.target===overlay)close();});
    const list=overlay.querySelector('[data-trash-list]');
    let entries=[];
    const render=()=>{if(list)list.innerHTML=entries.map(qTrashRowHtml).join('')||`<div class="verHistEmpty">${qEsc(qLang('Çöp Kutusu boş.','The Trash is empty.'))}</div>`;};
    qApi('/api/quotations/trash').then(data=>{entries=Array.isArray(data.entries)?data.entries:[];render();})
      .catch(err=>{if(list)list.innerHTML=`<div class="verHistEmpty">${qEsc(err?.message||qLang('Çöp Kutusu okunamadı.','The Trash could not be loaded.'))}</div>`;});
    list?.addEventListener('click',async event=>{
      const button=event.target.closest?.('[data-trash-restore]');if(!button)return;
      const id=button.dataset.trashRestore;
      button.disabled=true;
      try{
        await qRestoreFromTrash(id);
        entries=entries.filter(entry=>entry.id!==id);render();
        if(typeof showToast==='function')showToast(qLang('Fiyat talebi geri yüklendi.','Quotation request restored.'));
      }catch(err){
        button.disabled=false;
        if(err?.status===410||err?.status===404){entries=entries.filter(entry=>entry.id!==id);render();}
        if(typeof showToast==='function')showToast(err?.message||qLang('Fiyat talebi geri yüklenemedi.','Quotation request could not be restored.'));
      }
    });
  }

  function qPricingEngine(){ return window.BLPricingWorkspaceEngine||null; }
  let qNavStats=null;
  function qRequestMatchesStatus(req,key=qStatusFilter){
    const engine=qPricingEngine();
    if(engine?.requestMatchesFilter){
      if(qNavStats&&!qNavStats.has(req))qNavStats.set(req,engine.requestStats?.(req));
      return engine.requestMatchesFilter(req,key,qNavStats?.get(req));
    }
    if(key==='all')return true;
    if(key==='active'||key==='in_progress')return req.status!=='closed';
    if(key==='closed')return req.status==='closed';
    return req.status!=='closed';
  }

  /* ARAMA KAYIT İÇİNİ DE SÜZER (v2026-12-03). Kutu eskiden yalnız soldaki kayıt listesini süzüyordu: kayıttaki bir
     model eşleşince kayıt listede kalıyor, ama açık kaydın tablosu (Matris/Liste) tüm modelleri gösteriyordu. Satır
     metni tek yerde tanımlıdır; kayıt listesi ve tablo aynı alanlarla eşleşir. Arama yalnız kayıt düzeyindeki bir
     alana uyuyorsa (sahip, tarih, durum…) tablo süzülmez: boş tablo yerine kaydın tamamı görünür. */
  function qItemSearchText(req,item){return [item.modelCode,item.plmId,item.orderCode,item.manufacturer,item.license,item.colour,item.season,qItemCategory(req,item)].join(' ').toLocaleLowerCase('tr-TR');}
  function qSearchQueryNow(){return typeof document!=='undefined'?qNorm(document.getElementById('quotationSearch')?.value):'';}
  // Eşleşen satırlar ve model anahtarları; süzme yoksa null.
  function qSearchMatch(req,query=qSearchQueryNow()){
    const terms=parseTableSearchTerms(query);if(!req||!terms.length)return null;
    const items=new Set(),modelKeys=new Set();
    [...(req.items||[]),...(req.models||[])].forEach(item=>{if(item&&tableSearchMatches(qItemSearchText(req,item),terms,{plainMode:'contains'})){items.add(item);modelKeys.add(item.modelKey);}});
    return items.size?{items,modelKeys,query}:null;
  }
  function qVisibleRequests(source,query=''){
    const terms=parseTableSearchTerms(query);
    // Fiyat Masası buyer kapsamı (Ben / seçili buyer'lar / tümü). Masa yüklü değilse herkes görünür (eski davranış).
    const scope=window.BLPricingDesk?.scopeAllows;
    return qLoad().requests.filter(req=>req.source===source).filter(req=>qRequestMatchesStatus(req)).filter(req=>typeof scope!=='function'||scope(req)).filter(req=>{
      if(!terms.length)return true;
      const hay=[qRequestTitle(req),qDate(req.createdAt),qOwnerLabel(req),qStatusLabel(req.status)].join(' ').toLocaleLowerCase('tr-TR')+' '+[...req.items,...(req.models||[])].map(item=>qItemSearchText(req,item)).join(' ');
      return tableSearchMatches(hay,terms,{plainMode:'contains'});
    }).sort((a,b)=>(Number(b.sortOrder)||0)-(Number(a.sortOrder)||0)||String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  function qActiveRequest(){
    const list=qVisibleRequests(qActiveSource,'');
    let req=list.find(r=>r.id===qActiveId);
    if(!req){req=list[0]||null;qActiveId=req?.id||null;}
    return req;
  }

  function qRenderStatusTabs(){
    const host=document.getElementById('quotationStatusTabs');if(!host)return;
    // Sayılar listeyle (qVisibleRequests) aynı Buyer kapsamını kullanır; aksi hâlde
    // "Devam Eden 1" altında "0 kayıt" görünürdü.
    const scope=window.BLPricingDesk?.scopeAllows;
    const sourceRows=qLoad().requests.filter(req=>req.source===qActiveSource&&(typeof scope!=='function'||scope(req)));
    const keys=[...host.querySelectorAll('[data-quotation-status-filter]')].map(button=>button.dataset.quotationStatusFilter);
    const counts=Object.fromEntries(keys.map(key=>[key,sourceRows.filter(req=>qRequestMatchesStatus(req,key)).length]));
    host.querySelectorAll('[data-quotation-status-filter]').forEach(button=>{
      const key=button.dataset.quotationStatusFilter;
      button.classList.toggle('isActive',key===qStatusFilter);
      button.setAttribute('aria-pressed',key===qStatusFilter?'true':'false');
      const count=button.querySelector('[data-status-count]');if(count)count.textContent=String(counts[key]||0);
    });
  }

  function qRenderNav(query=''){
    qNavStats=new Map();
    try{return qWithCollectionRead(()=>qRenderNavContent(query));}finally{qNavStats=null;}
  }
  function qRenderNavContent(query=''){
    const host=document.getElementById('quotationNav');if(!host)return;
    const list=qVisibleRequests(qActiveSource,query);
    const count=document.getElementById('quotationCount');
    if(count){
      const active=list.find(req=>req.id===qActiveId),match=active?qSearchMatch(active,query):null,total=active?new Set([...(active.items||[]),...(active.models||[])].map(item=>item.modelKey)).size:0;
      count.textContent=match?qLang(`${list.length} kayıt · ${match.modelKeys.size}/${total} model`,`${list.length} records · ${match.modelKeys.size}/${total} models`):qLang(`${list.length} kayıt`,`${list.length} records`);
    }
    qRenderStatusTabs();
    if(!list.length){
      // Boş liste metni panelin dilini (Fiyat Talebi Grupları) ve görünen sekmeyi söyler; arama
      // sonuç vermediyse kayıt yokmuş gibi değil, eşleşme yok diye yazılır.
      const byStatus={active:qLang('Devam eden fiyat talebi bulunmuyor.','No quotations in progress.'),'waiting-approval':qLang('Onay bekleyen fiyat talebi bulunmuyor.','No quotations waiting for approval.'),approved:qLang('Onaylı fiyat talebi bulunmuyor.','No approved quotations.'),closed:qLang('Kapalı fiyat talebi bulunmuyor.','No closed quotations.')};
      const empty=parseTableSearchTerms(query).length?qLang('Aramayla eşleşen fiyat talebi yok.','No quotations match the search.'):(byStatus[qStatusFilter]||qLang('Henüz fiyat talebi yok.','No quotations yet.'));
      host.innerHTML=`<div class="verHistEmpty">${qEsc(empty)}</div>`;return;
    }
    const palette=qTeamPalette();
    const itemHtml=(req,grouped)=>{
      const active=req.id===qActiveId,canEdit=qCanEditRequest(req),contentCanEdit=canEdit;
      /* v6.47 — Sürükleyip BİRLEŞTİRME artık kapalı kayıtlarda da mümkün
         (kullanıcı kararı: "kapalı kayıt hem kaynak hem hedef olabilsin, tam
         serbest"). Bu, kapalı kaydın KENDİ İÇERİĞİNİ düzenleme iznini
         (contentCanEdit — fiyat girişi, onay kutusu) DEĞİŞTİRMEZ; yalnız
         sürükleme/birleştirme yetkisi ayrı tutulur ve sunucudaki
         canManageAccess ile aynı kurala (qCanManageAccess) bağlanır — statü
         kontrolü yoktur, çünkü merge artık statüden bağımsız. */
      const canDrag=qCanManageAccess(req);
      const mfr=req.manufacturers.map(m=>m.name).join(', ');
      /* Masa (workspace) listesi zaten tek kaynağa süzülür; kaynak rozeti tekrardır
         ve dar sütunda üst satırı taşırıp listeyi yatay kaydırıyordu. Tarih burada
         yalnız gün olarak yazılır; tam zaman title'da kalır. */
      const color=qRequestColorValue(req.color);
      return `<button type="button" draggable="${canDrag?'true':'false'}" aria-grabbed="false" data-team-color="${palette.get(qNorm(req.ownerId))||0}"${color?` data-q-color="${qEsc(color)}"`:''} class="blTeamColor verHistNavItem quotationNavItem${canDrag?' navSortableItem':''}${active?' isActive':''}${canEdit?'':' quotationViewOnly'}${req.status==='closed'?' isClosed':''}" data-quotation-id="${qEsc(req.id)}">
        <span class="verHistNavTop">${color?`<span class="quotationColorDot" data-q-color="${qEsc(color)}" role="img" aria-label="${qEsc(qLang('Renk','Color')+': '+qColorLabel(color))}" title="${qEsc(qColorLabel(color))}"></span>`:''}${qWorkspaceMounted?'':`<span class="quotationSourceBadge">${qEsc(qSourceLabel(req.source))}</span>`}<span class="quotationStatusBadge ${req.status==='closed'?'isClosed':'isActive'}">${qEsc(qStatusLabel(req.status))}</span><span class="verHistNavDate" title="${qEsc(qDate(req.createdAt))}">${qEsc(qDate(req.createdAt,!qWorkspaceMounted))}</span>${canDrag?'<span class="navDragGrip" aria-hidden="true">⋮⋮</span>':''}</span>
        ${grouped?'':qOwnerChipHtml(req,palette)}
        <span class="quotationNavTitle">${qEsc(qWorkspaceMounted?qWorkspaceRequestTitle(req):(mfr||qLang('Üretici belirtilmedi','No manufacturer')))}</span>
        <span class="quotationNavMeta">${qEsc(qLang(`${qModelCount(req)} model · ${req.manufacturers.length} üretici`,`${qModelCount(req)} models · ${req.manufacturers.length} manufacturers`))}${canEdit?'':` · 🔒 ${qEsc(qLang('Yalnız görüntüleme','View only'))}`}</span>
      </button>`;
    };
    /* SAHİBE GÖRE GRUPLAMA (v2026-12-03, ürün sahibi kararı: "gürültüyü önlemek için"). Fiyat Masası listesi
       kayıtları açan kullanıcının adı altında aç/kapa gruplar. Kendi grubun ve açık kaydın grubu açık başlar;
       kullanıcının aç/kapa tercihi hatırlanır; aramada eşleşen gruplar açılır. Tek sahip varsa başlık çizilmez. */
    const groups=new Map();
    list.forEach(req=>{const owner=qNorm(req.ownerId);if(!groups.has(owner))groups.set(owner,[]);groups.get(owner).push(req);});
    if(!qWorkspaceMounted||groups.size<2){host.innerHTML=list.map(req=>itemHtml(req,false)).join('');return;}
    const self=qCurrentUserId(),searching=parseTableSearchTerms(query).length>0,stored=qNavGroupState();
    const ordered=[...groups].sort(([a,ra],[b,rb])=>(b===self)-(a===self)||qOwnerLabel(ra[0]).localeCompare(qOwnerLabel(rb[0]),'tr'));
    host.innerHTML=ordered.map(([owner,requests])=>{
      const holdsActive=requests.some(req=>req.id===qActiveId);
      const open=searching||(Object.prototype.hasOwnProperty.call(stored,owner)?stored[owner]===true:(owner===self||holdsActive));
      const name=qOwnerLabel(requests[0]),bodyId=`quotationNavGroup-${qNorm(owner).replace(/[^A-Za-z0-9_-]/g,'_')}`;
      return `<div class="quotationNavGroup${open?' isOpen':''}" data-q-nav-group-wrap="${qEsc(owner)}">
        <button type="button" class="quotationNavGroupHead" data-q-nav-group="${qEsc(owner)}" aria-expanded="${open?'true':'false'}" aria-controls="${qEsc(bodyId)}" title="${qEsc(open?qLang(`${name} kayıtlarını gizle`,`Hide ${name}'s records`):qLang(`${name} kayıtlarını göster`,`Show ${name}'s records`))}">
          <svg class="ic quotationNavGroupChevron" aria-hidden="true"><use href="#i-chevron-${open?'down':'right'}"/></svg>${qOwnerChipHtml(requests[0],palette)}<span class="quotationNavGroupCount">${requests.length}</span>
        </button>
        <div class="quotationNavGroupBody" id="${qEsc(bodyId)}"${open?'':' hidden'}>${open?requests.map(req=>itemHtml(req,true)).join(''):''}</div>
      </div>`;
    }).join('');
  }
  const NAV_GROUPS_KEY='lcw.pricingDesk.navGroups.v1';
  function qNavGroupState(){try{const value=JSON.parse(BLStorage.getItem(NAV_GROUPS_KEY)||'{}');return value&&typeof value==='object'?value:{};}catch(_){return {};}}
  function qToggleNavGroup(owner,open){const state=qNavGroupState();state[qNorm(owner)]=Boolean(open);try{BLStorage.setItem(NAV_GROUPS_KEY,JSON.stringify(state));}catch(_){}}

  function qTableState(req){
    let tableState=qTableStates.get(req.id);
    if(!tableState){
      tableState={sort:{key:'',dir:1},filters:{},view:{scrollTop:0,scrollLeft:0}};
      qTableStates.set(req.id,tableState);
    }
    return tableState;
  }

  function qLoadColumnWidths(){
    if(qColumnWidths) return qColumnWidths;
    let saved={};
    try{saved=JSON.parse(BLStorage.getItem(COLUMN_WIDTHS_KEY)||'{}')||{};}catch(e){}
    qColumnWidths={};
    Object.keys(qColumnDefaults).forEach(key=>{
      const value=Number(saved[key]);
      qColumnWidths[key]=Number.isFinite(value)
        ?Math.max(qColumnMinimums[key],Math.min(640,Math.round(value)))
        :qColumnDefaults[key];
    });
    Object.entries(saved).forEach(([key,value])=>{if(key.startsWith('collection:')&&Number.isFinite(Number(value)))qColumnWidths[key]=Math.max(80,Math.min(640,Number(value)));});
    return qColumnWidths;
  }
  function qSaveColumnWidths(){
    try{BLStorage.setItem(COLUMN_WIDTHS_KEY,JSON.stringify(qLoadColumnWidths()));return true;}catch(e){return false;}
  }
  function qColumnWidth(key){return qLoadColumnWidths()[key]||qColumnDefaults[key]||(key.startsWith('collection:')?150:100);}
  function qColumnTotalWidth(){return qListColumns().reduce((sum,col)=>sum+qColumnWidth(col.key),0);}
  function qSetColumnWidth(key,value,save=false){
    if(!qTableCol(key)) return qColumnWidth(key);
    const numeric=Number(value);
    const width=Math.max(qColumnMinimums[key]||80,Math.min(640,Math.round(Number.isFinite(numeric)?numeric:(qColumnDefaults[key]||150))));
    qLoadColumnWidths()[key]=width;
    if(save)qSaveColumnWidths();
    return width;
  }

  const qTableCols=[
    {key:'model',tr:'Model',en:'Model',value:(_req,item)=>qNorm(item.modelCode||item.plmId||item.orderCode),sort:'text'},
    {key:'manufacturer',tr:'Üretici',en:'Manufacturer',value:(_req,item)=>qNorm(item.manufacturer),sort:'text'},
    {key:'target',tr:'Hedef Fiyat',en:'Target Price',value:(req,item)=>qValidPrice(qItemTargetPrice(req,item))?`$${qMoneyDisplay(qItemTargetPrice(req,item))}`:'',number:(item,req)=>qMoneyNumber(qItemTargetPrice(req,item)),sort:'number',align:'right'},
    {key:'best',tr:'En İyi Fiyat / Üretici',en:'Best Price / Mfr',value:(req,item)=>{const best=qBestForModel(req,item);return best?`$${qMoneyDisplay(best.price)} · ${best.manufacturer}`:'';},number:(item,req)=>qBestForModel(req,item)?.price,sort:'number',align:'right'},
    {key:'price',tr:'Teklif Fiyatı',en:'Quotation Price',value:(req,item)=>{const price=qValidPrice(item.price)?`$${qMoneyDisplay(item.price)}`:qNorm(item.price),delta=qTargetDelta(qItemTargetPrice(req,item),item.price);return delta?`${delta.text} ${price}`:price;},number:item=>qMoneyNumber(item.price),sort:'number',align:'right'},
    {key:'approved',tr:'Onay',en:'Approval',value:(_req,item)=>item.approved?qLang('Onaylı','Approved'):qLang('Onaysız','Not approved'),number:item=>item.approved?1:0,sort:'number',align:'center'},
  ];
  function qListColumns(){
    if(qCollectionRead?.deskListColumns)return qCollectionRead.deskListColumns;
    const fields=qDeskSelectedColumns().filter(key=>key!=='fabric').map(key=>({key:'collection:'+key,field:key,tr:qDeskColumnLabel(key),en:qDeskColumnLabel(key),value:(req,item)=>qDeskFieldValue(req,item,key),sort:key==='quantity'||key==='inStoreMonth'?'number':'text',number:(item,req)=>{const raw=qDeskFieldRaw(req,item,key);if(raw==null||raw==='')return NaN;if(key==='inStoreMonth'){const code=qDeskMonthCode(raw);return code?Number(code):NaN;}return typeof kolParseQuantityNum==='function'?kolParseQuantityNum(raw):Number(raw);}}));
    const columns=[qTableCols[0],...fields,...qTableCols.slice(1)];
    if(qCollectionRead)qCollectionRead.deskListColumns=columns;
    return columns;
  }
  function qTableCol(key){ return qListColumns().find(col=>col.key===key); }
  function qFilterValue(req,item,key){ const col=qTableCol(key); return col?qNorm(col.value(req,item)):''; }
  function qRowsPassingFilters(req,excludeKey=''){
    const tableState=qTableState(req);
    return req.items.filter(item=>Object.entries(tableState.filters).every(([key,values])=>key===excludeKey||!values||values.has(qFilterValue(req,item,key))));
  }
  function qVisibleTableItems(req){
    const tableState=qTableState(req);
    const search=qSearchMatch(req);
    const rows=qRowsPassingFilters(req).filter(item=>!search||search.items.has(item)).map((item,index)=>({item,index}));
    const col=qTableCol(tableState.sort.key);
    if(col){
      rows.sort((a,b)=>{
        let comparison=0;
        if(col.sort==='number'){
          const av=col.number(a.item,req),bv=col.number(b.item,req),aValid=Number.isFinite(av),bValid=Number.isFinite(bv);
          if(aValid&&bValid) comparison=av-bv;
          else if(aValid) comparison=-1;
          else if(bValid) comparison=1;
        }else{
          comparison=BLBusinessRules.compareChronologicalValues(qFilterValue(req,a.item,col.key),qFilterValue(req,b.item,col.key));
        }
        return comparison?comparison*tableState.sort.dir:a.index-b.index;
      });
    }
    return rows.map(row=>row.item);
  }
  function qCloseTableFilter(){
    if(qTableFilterPanel){qTableFilterPanel.remove();qTableFilterPanel=null;}
    if(qTableFilterDocHandler){document.removeEventListener('mousedown',qTableFilterDocHandler,true);qTableFilterDocHandler=null;}
  }
  function qSortTable(req,key,dir){
    const tableState=qTableState(req);
    tableState.sort=dir?{key,dir}:tableState.sort.key===key?{key,dir:tableState.sort.dir*-1}:{key,dir:1};
    qCloseTableFilter(); qRenderDetail();
  }
  function qOpenTableFilter(req,key,anchor){
    qCloseTableFilter();
    if(typeof closeHeaderFilter==='function') closeHeaderFilter();
    const col=qTableCol(key); if(!col) return;
    const tableState=qTableState(req), universe=qRowsPassingFilters(req,key);
    const values=[...new Set(universe.map(item=>qFilterValue(req,item,key)))].sort(BLBusinessRules.compareChronologicalValues);
    const current=tableState.filters[key];
    const orderedValues=values.slice().sort((a,b)=>Number(Boolean(current?.has(b)))-Number(Boolean(current?.has(a))));
    const panel=document.createElement('div'); panel.className='colFilterPanel quotationColFilterPanel';panel.dataset.uiMigrated='commercial';
    panel.innerHTML=`<div class="cfpSortBar"><button type="button" class="cfpSortBtn" data-qdir="1">${qEsc(qLang('A→Z Sırala','Sort A→Z'))}</button><button type="button" class="cfpSortBtn" data-qdir="-1">${qEsc(qLang('Z→A Sırala','Sort Z→A'))}</button></div>
      <input type="text" class="cfpSearch" placeholder="${qEsc(qLang('Ara…','Search…'))}">
      <div class="cfpHeader"><button type="button" class="cfpAll" data-v="all">${qEsc(qLang('Tümü','All'))}</button><button type="button" class="cfpAll" data-v="none">${qEsc(qLang('Temizle','Clear'))}</button></div>
      <div class="cfpList">${orderedValues.map((value,index)=>{const checked=!current||current.has(value),display=value||qLang('(boş)','(blank)');return `<label class="cfpItem" data-filter-order="${values.indexOf(value)}" data-txt="${qEsc(display.toLocaleLowerCase('tr-TR'))}"><input type="checkbox" value="${qEsc(value)}" ${checked?'checked':''}> ${value?qEsc(value):`<i>${qEsc(display)}</i>`}</label>`;}).join('')}</div>
      <div class="cfpApplyRow"><button type="button" class="cfpApplySelection">${qEsc(qLang('Uygula','Apply'))}</button><button type="button" class="cfpAddSelection">${qEsc(qLang('Geçerli Seçime Ekle','Add to Current'))}</button><button type="button" class="numFilterClear cfpRemoveSelection">${qEsc(qLang('Filtreyi Kaldır','Remove Filter'))}</button></div>`;
    document.body.appendChild(panel); qTableFilterPanel=panel;
    window.BLFloatingPlacement?.place(panel,anchor,{left:rect=>rect.right-286});
    const pin=()=>{if(typeof pinCheckedFilterChoices==='function')pinCheckedFilterChoices(panel);};
    panel.querySelector('.cfpList')?.addEventListener('change',event=>{if(event.target.matches('input[type="checkbox"]'))pin();});
    pin();
    window.BLMerchHierarchy?.decorate?.(panel.querySelector('.cfpList'),col.label||key);
    const visibleBoxes=()=>[...panel.querySelectorAll('.cfpItem')].filter(item=>item.style.display!=='none').map(item=>item.querySelector('input'));
    panel.querySelectorAll('.cfpSortBtn').forEach(btn=>btn.addEventListener('click',()=>qSortTable(req,key,Number(btn.dataset.qdir)||1)));
    panel.querySelectorAll('.cfpAll').forEach(btn=>btn.addEventListener('click',()=>{visibleBoxes().forEach(box=>box.checked=btn.dataset.v==='all');pin();}));
    const search=panel.querySelector('.cfpSearch');
    search.addEventListener('input',()=>{const terms=parseTableSearchTerms(search.value);panel.querySelectorAll('.cfpItem').forEach(item=>item.style.display=tableSearchMatches(item.dataset.txt,terms,{plainMode:'contains'})?'':'none');});
    const apply=add=>{
      const chosen=visibleBoxes().filter(box=>box.checked).map(box=>box.value);
      const next=new Set(add?[...(tableState.filters[key]||[]),...chosen]:chosen);
      if(next.size===values.length&&values.every(value=>next.has(value))) delete tableState.filters[key];
      else tableState.filters[key]=next;
      qCloseTableFilter(); qRenderDetail();
    };
    panel.querySelector('.cfpApplySelection').addEventListener('click',()=>apply(false));
    panel.querySelector('.cfpAddSelection').addEventListener('click',()=>apply(true));
    panel.querySelector('.cfpRemoveSelection').addEventListener('click',()=>{delete tableState.filters[key];qCloseTableFilter();qRenderDetail();});
    search.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();apply(false);}});
    qTableFilterDocHandler=event=>{if(qTableFilterPanel&&!qTableFilterPanel.contains(event.target)&&event.target!==anchor)qCloseTableFilter();};
    setTimeout(()=>document.addEventListener('mousedown',qTableFilterDocHandler,true),0);
    setTimeout(()=>search.focus(),0);
  }

  function qDeltaClass(delta){return delta?(delta.meetsTarget?'isAtOrBelowTarget':'isAboveTarget'):'isEmpty';}
  function qPriceDeltaMarkup(req,item){
    const delta=qTargetDelta(qItemTargetPrice(req,item),item?.price);
    const title=delta?qLang(`Target Price farkı: ${delta.text}`,`Difference from Target Price: ${delta.text}`):'';
    return `<span class="quotationPriceDelta ${qDeltaClass(delta)}" title="${qEsc(title)}">${delta?qEsc(delta.text):''}</span>`;
  }
  function qBestMarkup(req,item){
    const best=qBestForModel(req,item);
    if(!best)return '<span class="quotationBestEmpty">—</span>';
    return `<span class="quotationBestPrice">$${qEsc(qMoneyDisplay(best.price))}</span><span class="quotationBestManufacturer" title="${qEsc(best.manufacturer)}">${qEsc(best.manufacturer)}</span>`;
  }
  function qUpdateModelPricingCells(req,modelKey,table){
    if(!req||!modelKey||!table||typeof table.querySelectorAll!=='function')return;
    qWithCollectionRead(()=>qUpdateModelPricingCellsRead(req,modelKey,table));
  }
  function qUpdateModelPricingCellsRead(req,modelKey,table){
    const byId=new Map(req.items.map(item=>[item.id,item]));
    table.querySelectorAll('[data-quote-line]').forEach(row=>{
      const item=byId.get(row.dataset.quoteLine);if(!item||item.modelKey!==modelKey)return;
      const options=item.options?.length&&row.querySelector('.quotationOptions.hasOptions');
      if(options){
        options.title=qOptionDetails(item,item.options).tip;
        options.querySelector('button')?.setAttribute('aria-label',options.title);
      }
      const bestCell=row.querySelector('[data-quote-best]');if(bestCell)bestCell.innerHTML=qBestMarkup(req,item);
      const delta=qTargetDelta(qItemTargetPrice(req,item),item.price),deltaEl=row.querySelector('.quotationPriceDelta');
      if(deltaEl){
        deltaEl.textContent=delta?delta.text:'';
        deltaEl.classList.remove('isAtOrBelowTarget','isAboveTarget','isEmpty');
        deltaEl.classList.add(qDeltaClass(delta));
        deltaEl.title=delta?qLang(`Target Price farkı: ${delta.text}`,`Difference from Target Price: ${delta.text}`):'';
      }
    });
  }

  // Ad/renk: satırlara dokunmayan dar uç; sonuç bütün kopyalara Shared Hub üzerinden yayılır.
  async function qSetLabel(req,patch){
    if(!req||!qCanEditRequest(req)){qViewOnlyNotice(req);return false;}
    try{
      const data=await qApi(`/api/quotations/${encodeURIComponent(req.id)}/label`,{method:'PATCH',body:JSON.stringify(patch)});
      qReplaceRequest(data.request||{...req,...patch});
      const search=document.getElementById('quotationSearch');
      if(qWorkspaceMounted)qRenderWorkspaceAll(search?.value||'');else{qRenderNav(search?.value||'');qRenderDetail();}
      return true;
    }catch(err){
      if(typeof showToast==='function')showToast(err?.message||qLang('Kayıt adı veya rengi kaydedilemedi.','The record name or color could not be saved.'));
      const search=document.getElementById('quotationSearch');
      if(qWorkspaceMounted)qRenderWorkspaceAll(search?.value||'');else qRenderDetail();
      return false;
    }
  }

  async function qChangeStatus(req,status){
    if(!req||!qCanEditRequest(req)){qViewOnlyNotice(req);return false;}
    const next=status==='closed'?'closed':'active';
    // Hücreden ayrılma olayı tarayıcı/odak sırasına göre gecikebilir. Durum
    // değişikliğinden önce ekrandaki aktif fiyatı açıkça commit et ve tüm fiyat/
    // onay/drop kayıtlarının sunucuya ulaşmasını bekle. Kapatma yalnız quotation
    // listesindeki takip durumunu değiştirir; Koleksiyon ve Pricing History verisini
    // silmez, sıfırlamaz veya yeniden hesaplamaz.
    qCommitActivePriceInput(req,document.getElementById('quotationModal'));
    await qFlushSaves();
    try{
      const data=await qApi(`/api/quotations/${encodeURIComponent(req.id)}/status`,{method:'PATCH',body:JSON.stringify({status:next})});
      const saved=qReplaceRequest(data.request||{...req,status:next,closedAt:next==='closed'?qNow():''});
      const search=document.getElementById('quotationSearch');
      if(qStatusFilter!=='all'&&!qRequestMatchesStatus(saved,qStatusFilter))qActiveId=qVisibleRequests(qActiveSource,search?.value||'')[0]?.id||null;
      if(qWorkspaceMounted)qRenderWorkspaceAll(search?.value||'');else{qRenderNav(search?.value||'');qRenderDetail();}
      if(typeof showToast==='function')showToast(next==='closed'?qLang('Quotation yalnız takip listesinde kapatıldı; fiyat geçmişi ve Koleksiyon verileri korunur.','Quotation was closed only in the tracking list; Pricing History and Collection data are retained.'):qLang('Quotation yeniden devam ediyor durumuna alındı.','Quotation reopened.'));
      return true;
    }catch(err){if(typeof showToast==='function')showToast(err?.message||qLang('Quotation durumu değiştirilemedi.','Quotation status could not be changed.'));return false;}
  }

  function qOpenAccessModal(req){
    if(!req||!qCanManageAccess(req)){qViewOnlyNotice(req);return;}
    document.getElementById('quotationAccessModal')?.remove();
    const candidates=qProfiles.filter(profile=>profile.id&&profile.id!==req.ownerId);
    const overlay=document.createElement('div');overlay.id='quotationAccessModal';overlay.className='warnOverlay quotationAccessOverlay';overlay.dataset.uiMigrated='commercial';
    const rows=candidates.map(profile=>`<label class="quotationAccessUser" data-access-user-row data-search="${qEsc(`${profile.displayName||''} ${profile.username||''}`.toLocaleLowerCase('tr-TR'))}"><input type="checkbox" value="${qEsc(profile.id)}" ${req.editorIds.includes(profile.id)?'checked':''}><span class="quotationAccessAvatar">${qEsc(String(profile.displayName||profile.username||'?').trim().split(/\s+/).slice(0,2).map(v=>v[0]).join('').toLocaleUpperCase('tr-TR'))}</span><span><strong>${qEsc(profile.displayName||profile.username||profile.id)}</strong><small>${qEsc(profile.username||profile.role||'')}</small></span></label>`).join('');
    overlay.innerHTML=`<div class="modalCard quotationAccessCard" role="dialog" aria-modal="true" aria-labelledby="quotationAccessTitle">
      <div class="verHistTop"><div><h2 id="quotationAccessTitle">${qEsc(qLang('Düzenleme Yetkisi','Editing Permission'))}</h2><p class="verHistSub">${qEsc(qLang(`Kayıt sahibi: ${qOwnerLabel(req)}. Seçilen kullanıcılar bu quotation içeriğini düzenleyebilir.`,`Owner: ${qOwnerLabel(req)}. Selected users can edit this quotation.`))}</p></div><button type="button" class="verHistClose" data-access-close><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="quotationAccessTools"><input type="search" data-access-search placeholder="${qEsc(qLang('Kullanıcı ara…','Search users…'))}" autocomplete="off"><button type="button" class="tbtn" data-access-clear>${qEsc(qLang('Tümünü kaldır','Clear all'))}</button></div>
      <div class="quotationAccessList">${rows||`<div class="verHistEmpty">${qEsc(qLang('Yetki verilebilecek başka kullanıcı yok.','No other users are available.'))}</div>`}</div>
      <div class="verHistFoot"><button type="button" class="tbtn" data-access-close>${qEsc(qLang('Vazgeç','Cancel'))}</button><span style="flex:1"></span><button type="button" class="tbtn primary" data-access-save>${qEsc(qLang('Yetkileri Kaydet','Save Permissions'))}</button></div>
    </div>`;
    document.body.appendChild(overlay);
    let releaseKeyboard=()=>{};
    const close=()=>{releaseKeyboard();overlay.remove();};
    releaseKeyboard=window.BLUI?.bindDialogKeyboard(overlay,{onEscape:close})||(()=>{});
    overlay.querySelectorAll('[data-access-close]').forEach(button=>button.addEventListener('click',close));
    overlay.addEventListener('click',event=>{if(event.target===overlay)close();});
    overlay.querySelector('[data-access-clear]')?.addEventListener('click',()=>overlay.querySelectorAll('input[type="checkbox"]').forEach(input=>{input.checked=false;}));
    overlay.querySelector('[data-access-search]')?.addEventListener('input',event=>{const value=qNorm(event.target.value).toLocaleLowerCase('tr-TR');overlay.querySelectorAll('[data-access-user-row]').forEach(row=>{row.hidden=Boolean(value&&!row.dataset.search.includes(value));});});
    overlay.querySelector('[data-access-save]')?.addEventListener('click',async event=>{
      const button=event.currentTarget,editorIds=[...overlay.querySelectorAll('input[type="checkbox"]:checked')].map(input=>input.value);
      button.disabled=true;
      try{
        const data=await qApi(`/api/quotations/${encodeURIComponent(req.id)}/editors`,{method:'PATCH',body:JSON.stringify({editorIds})});
        qReplaceRequest(data.request||{...req,editorIds});close();
        const search=document.getElementById('quotationSearch');if(qWorkspaceMounted)qRenderWorkspaceAll(search?.value||'');else{qRenderNav(search?.value||'');qRenderDetail();}
        if(typeof showToast==='function')showToast(qLang('Quotation düzenleme yetkileri güncellendi.','Quotation editing permissions updated.'));
      }catch(err){button.disabled=false;if(typeof showToast==='function')showToast(err?.message||qLang('Yetkiler kaydedilemedi.','Permissions could not be saved.'));}
    });
    setTimeout(()=>overlay.querySelector('[data-access-search]')?.focus(),0);
  }

  /* Gizli kayıt: sahip, kaydı Koleksiyon izni/Fiyat Masası ekibi/sipariş kapsamıyla
     görenlerden gizler; kayda özel düzenleyiciler ve Moderatör görmeye devam eder. */
  async function qTogglePrivate(req){
    if(!req||!qCanManageAccess(req)){qViewOnlyNotice(req);return;}
    const next=!req.private;
    if(next&&!confirm(qLang('Bu kayıt diğer kullanıcılardan gizlenecek. Yalnız siz, Düzenleme Yetkisi verdiğiniz kişiler ve Moderatör görebilir. Devam edilsin mi?','This record will be hidden from other users. Only you, the people you granted Editing Permission, and the Moderator can see it. Continue?')))return;
    try{
      const data=await qApi(`/api/quotations/${encodeURIComponent(req.id)}/privacy`,{method:'PATCH',body:JSON.stringify({private:next})});
      qReplaceRequest(data.request||{...req,private:next});
      const search=document.getElementById('quotationSearch');if(qWorkspaceMounted)qRenderWorkspaceAll(search?.value||'');else{qRenderNav(search?.value||'');qRenderDetail();}
      if(typeof showToast==='function')showToast(next?qLang('Kayıt diğer kullanıcılardan gizlendi.','The record is now hidden from other users.'):qLang('Kayıt Koleksiyon izni olan kullanıcılara yeniden görünür.','The record is visible again to users with Collection access.'));
    }catch(err){if(typeof showToast==='function')showToast(err?.message||qLang('Gizlilik ayarı kaydedilemedi.','The privacy setting could not be saved.'));}
  }

  /* Ekip Yetkisi (Moderatör yetki yönetimi, v2026-11-29). İki sekme:
     · Fiyat Masası: ekipteki kişiler birbirlerinin fiyat taleplerini görür; Düzenleme
       seviyesi fiyat da girer. Yetki dinamik: çıkarılan kişi anında kaybeder, yeni
       talepler kendiliğinden kapsanır. Diğer kullanıcılar ekibi salt okunur görür.
     · Koleksiyon (yalnız Moderatör): seçilen sahibin Koleksiyonu için kişi başına
       Görüntüleme/Düzenleme izni. Yazım mevcut sahip adına izin yolundan geçer. */
  function qOpenTeamAccessModal(initialTab='pricing'){
    document.getElementById('quotationTeamModal')?.remove();
    const editable=qIsModerator(),palette=qTeamPalette();
    let tab=editable&&initialTab==='collection'?'collection':'pricing';
    const candidates=qProfiles.filter(profile=>profile.id&&profile.role!=='moderator').sort((a,b)=>qNorm(a.displayName||a.username).localeCompare(qNorm(b.displayName||b.username),'tr'));
    const shown=editable?candidates:candidates.filter(profile=>qTeamLevel(profile.id));
    const overlay=document.createElement('div');overlay.id='quotationTeamModal';overlay.className='warnOverlay quotationAccessOverlay';overlay.dataset.uiMigrated='commercial';
    const option=(value,label,level)=>`<option value="${value}" ${level===value?'selected':''}>${qEsc(label)}</option>`;
    const mark=(id,name)=>`<span class="blTeamColor quotationOwnerMark" data-team-color="${palette.get(id)||0}" aria-hidden="true">${qEsc(qInitials(name))}</span>`;
    const rows=shown.map(profile=>{const name=qNorm(profile.displayName||profile.username||profile.id),level=qTeamLevel(profile.id);return `<label class="quotationAccessUser" data-access-user-row data-search="${qEsc(`${profile.displayName||''} ${profile.username||''}`.toLocaleLowerCase('tr-TR'))}">${mark(profile.id,name)}<span>${qEsc(name)}</span><span style="flex:1"></span><select data-team-level="${qEsc(profile.id)}" aria-label="${qEsc(qLang(`${name} ekip yetkisi`,`${name} team access`))}" ${editable?'':'disabled'}>${option('',qLang('Ekipte değil','Not in team'),level)}${option('view',qLang('Görüntüleme','View'),level)}${option('edit',qLang('Düzenleme','Edit'),level)}</select></label>`;}).join('');
    const sub=editable
      ?qLang('Ekipteki herkes, ekipteki kişilerin açtığı tüm fiyat taleplerini görür. Düzenleme seviyesindekiler fiyat da girer. Çıkarılan kişi yetkisini hemen kaybeder; yeni talepler kendiliğinden kapsanır.','Everyone in the team sees all quotations opened by team members. People with Edit access can also enter prices. Removed people lose access immediately; new quotations are covered automatically.')
      :qLang('Ekibi Moderatör yönetir. Ekipteki kişiler, ekipteki herkesin fiyat taleplerini görür; Düzenleme seviyesindekiler fiyat da girer.','The Moderator manages the team. Team members see quotations opened by anyone in the team; people with Edit access can also enter prices.');
    const tabs=editable?`<div class="pricingWorkspaceTabs quotationTeamTabs" role="tablist" aria-label="${qEsc(qLang('Yetki türü','Permission type'))}"><button type="button" role="tab" data-team-tab="pricing"><span>${qEsc(qLang('Fiyat Masası','Pricing Desk'))}</span></button><button type="button" role="tab" data-team-tab="collection"><span>${qEsc(qLang('Koleksiyon','Collection'))}</span></button></div>`:'';
    overlay.innerHTML=`<div class="modalCard quotationAccessCard" role="dialog" aria-modal="true" aria-labelledby="quotationTeamTitle">
      <div class="verHistTop"><div><h2 id="quotationTeamTitle">${qEsc(qLang('Ekip Yetkisi','Team Access'))}</h2></div><button type="button" class="verHistClose" data-team-close aria-label="${qEsc(qLang('Kapat','Close'))}"><svg class="ic"><use href="#i-x"/></svg></button></div>
      ${tabs}
      <div role="tabpanel" class="quotationTeamPane" data-team-pane="pricing">
        <p class="verHistSub">${qEsc(sub)}</p>
        <div class="quotationAccessTools"><input type="search" data-access-search placeholder="${qEsc(qLang('Kullanıcı ara…','Search users…'))}" autocomplete="off">${editable?`<button type="button" class="tbtn" data-team-all-edit>${qEsc(qLang('Herkese düzenleme','Edit for everyone'))}</button><button type="button" class="tbtn" data-team-clear>${qEsc(qLang('Tümünü çıkar','Remove all'))}</button>`:''}</div>
        <div class="quotationAccessList">${rows||`<div class="verHistEmpty">${qEsc(editable?qLang('Ekibe eklenebilecek kullanıcı yok.','No users are available for the team.'):qLang('Fiyat Masası ekibi henüz kurulmadı.','The Pricing Desk team has not been set up yet.'))}</div>`}</div>
        <div class="verHistFoot"><button type="button" class="tbtn" data-team-close>${qEsc(editable?qLang('Vazgeç','Cancel'):qLang('Kapat','Close'))}</button><span style="flex:1"></span>${editable?`<button type="button" class="tbtn primary" data-team-save>${qEsc(qLang('Ekibi Kaydet','Save Team'))}</button>`:''}</div>
      </div>
      ${editable?`<div role="tabpanel" class="quotationTeamPane" data-team-pane="collection" hidden>
        <p class="verHistSub">${qEsc(qLang('Seçilen kişinin Koleksiyonuna kimin erişeceğini belirle. Değişiklik seçer seçmez kaydedilir. Düzenleme izni, kişinin kendi Koleksiyon düzenleme yetkisi de varsa geçerlidir.','Choose who can access the selected person\'s Collection. Changes are saved as soon as you pick them. Edit access applies when the person also has their own Collection edit permission.'))}</p>
        <div class="quotationAccessTools"><label class="quotationCollectionOwner"><span>${qEsc(qLang('Koleksiyon sahibi','Collection owner'))}</span><select data-kperm-owner aria-label="${qEsc(qLang('Koleksiyon sahibi','Collection owner'))}"></select></label><button type="button" class="tbtn" data-kperm-all-view>${qEsc(qLang('Herkese görüntüleme','View for everyone'))}</button></div>
        <div class="quotationAccessList" data-kperm-list><div class="verHistEmpty">${qEsc(qLang('Yükleniyor…','Loading…'))}</div></div>
        <div class="verHistFoot"><span style="flex:1"></span><button type="button" class="tbtn" data-team-close>${qEsc(qLang('Kapat','Close'))}</button></div>
      </div>`:''}
    </div>`;
    document.body.appendChild(overlay);
    let releaseKeyboard=()=>{};
    const close=()=>{releaseKeyboard();overlay.remove();};
    releaseKeyboard=window.BLUI?.bindDialogKeyboard(overlay,{onEscape:close})||(()=>{});
    overlay.querySelectorAll('[data-team-close]').forEach(button=>button.addEventListener('click',close));
    overlay.addEventListener('click',event=>{if(event.target===overlay)close();});
    overlay.querySelector('[data-access-search]')?.addEventListener('input',event=>{const value=qNorm(event.target.value).toLocaleLowerCase('tr-TR');overlay.querySelectorAll('[data-access-user-row]').forEach(row=>{row.hidden=Boolean(value&&!row.dataset.search.includes(value));});});
    overlay.querySelector('[data-team-all-edit]')?.addEventListener('click',()=>overlay.querySelectorAll('[data-access-user-row]:not([hidden]) select[data-team-level]').forEach(select=>{select.value='edit';}));
    overlay.querySelector('[data-team-clear]')?.addEventListener('click',()=>overlay.querySelectorAll('select[data-team-level]').forEach(select=>{select.value='';}));
    overlay.querySelector('[data-team-save]')?.addEventListener('click',async event=>{
      const button=event.currentTarget,members={};
      overlay.querySelectorAll('select[data-team-level]').forEach(select=>{if(select.value==='view'||select.value==='edit')members[select.dataset.teamLevel]=select.value;});
      button.disabled=true;
      try{
        const data=await qApi('/api/quotations/team',{method:'PUT',body:JSON.stringify({members,revision:qTeam.revision})});
        qTeam={members:data.team&&data.team.members||{},revision:Number(data.team&&data.team._revision)||0};close();
        await qHydrateShared(true);
        const search=document.getElementById('quotationSearch');if(qWorkspaceMounted)qRenderWorkspaceAll(search?.value||'');else qRenderNav(search?.value||'');
        if(typeof showToast==='function')showToast(qLang(`Fiyat Masası ekibi kaydedildi (${Object.keys(qTeam.members).length} kişi).`,`Pricing Desk team saved (${Object.keys(qTeam.members).length} people).`));
      }catch(err){button.disabled=false;if(err?.status===409)void qHydrateShared(true);if(typeof showToast==='function')showToast(err?.message||qLang('Ekip kaydedilemedi.','The team could not be saved.'));}
    });
    // Koleksiyon sekmesi: tüm izinler Moderatör ucundan okunur, her değişiklik tek istekle yazılır.
    let kperm=null,kpermLoading=null;
    const kList=overlay.querySelector('[data-kperm-list]'),kOwner=overlay.querySelector('[data-kperm-owner]'),kAll=overlay.querySelector('[data-kperm-all-view]');
    const grantOf=(ownerId,granteeId)=>kperm?.grants.find(grant=>grant.ownerId===ownerId&&grant.granteeId===granteeId)?.level||'';
    const userName=user=>qNorm(user.displayName||user.username||user.id);
    const renderCollection=()=>{
      if(!kperm||!kList||!kOwner)return;
      const owner=kOwner.value,others=kperm.users.filter(user=>user.id!==owner);
      kList.innerHTML=others.map(user=>{const name=userName(user),level=grantOf(owner,user.id);return `<label class="quotationAccessUser">${mark(user.id,name)}<span>${qEsc(name)}</span><span style="flex:1"></span><select data-kperm-grantee="${qEsc(user.id)}" aria-label="${qEsc(qLang(`${name} Koleksiyon izni`,`${name} Collection access`))}">${option('',qLang('Erişim yok','No access'),level)}${option('view',qLang('Görüntüleme','View'),level)}${option('edit',qLang('Düzenleme','Edit'),level)}</select></label>`;}).join('')||`<div class="verHistEmpty">${qEsc(qLang('İzin verilebilecek başka kullanıcı yok.','No other users are available.'))}</div>`;
    };
    const writeGrant=async(ownerId,granteeId,level)=>{
      const path=`/api/collection-permissions/${encodeURIComponent(granteeId)}`;
      if(level)await qApi(path,{method:'PUT',body:JSON.stringify({level,ownerId})});else await qApi(path,{method:'DELETE',body:JSON.stringify({ownerId})});
      kperm.grants=kperm.grants.filter(grant=>!(grant.ownerId===ownerId&&grant.granteeId===granteeId));
      if(level)kperm.grants.push({ownerId,granteeId,level});
    };
    const loadCollection=()=>kpermLoading||(kpermLoading=qApi('/api/collection-permissions-admin').then(data=>{
      kperm={grants:Array.isArray(data.grants)?data.grants:[],users:(Array.isArray(data.users)?data.users:[]).slice().sort((a,b)=>userName(a).localeCompare(userName(b),'tr'))};
      if(kOwner){kOwner.innerHTML=kperm.users.map(user=>`<option value="${qEsc(user.id)}">${qEsc(userName(user))}</option>`).join('');}
      renderCollection();
    }).catch(err=>{kpermLoading=null;if(kList)kList.innerHTML=`<div class="verHistEmpty">${qEsc(err?.message||qLang('Koleksiyon izinleri okunamadı.','Collection permissions could not be loaded.'))}</div>`;}));
    kOwner?.addEventListener('change',renderCollection);
    kList?.addEventListener('change',async event=>{
      const select=event.target.closest?.('select[data-kperm-grantee]');if(!select||!kperm)return;
      const owner=kOwner.value,grantee=select.dataset.kpermGrantee,previous=grantOf(owner,grantee);
      select.disabled=true;
      try{await writeGrant(owner,grantee,select.value);if(typeof showToast==='function')showToast(qLang('Koleksiyon izni kaydedildi.','Collection access saved.'));}
      catch(err){select.value=previous;if(typeof showToast==='function')showToast(err?.message||qLang('Koleksiyon izni kaydedilemedi.','Collection access could not be saved.'));}
      finally{select.disabled=false;}
    });
    kAll?.addEventListener('click',async()=>{
      if(!kperm)return;
      const owner=kOwner.value,targets=kperm.users.filter(user=>user.id!==owner&&!grantOf(owner,user.id));
      kAll.disabled=true;let done=0;
      try{for(const user of targets){await writeGrant(owner,user.id,'view');done++;}
        if(typeof showToast==='function')showToast(qLang(`${done} kişiye görüntüleme izni verildi; mevcut izinler korundu.`,`View access granted to ${done} people; existing access was kept.`));}
      catch(err){if(typeof showToast==='function')showToast(qLang(`${done} kişiye izin verildi, sonra durdu: `,`Access granted to ${done} people, then stopped: `)+(err?.message||''));}
      finally{kAll.disabled=false;renderCollection();}
    });
    const showTab=next=>{
      tab=next;
      overlay.querySelectorAll('[data-team-tab]').forEach(button=>{const active=button.dataset.teamTab===tab;button.setAttribute('aria-selected',active?'true':'false');button.classList.toggle('isActive',active);});
      overlay.querySelectorAll('[data-team-pane]').forEach(pane=>{pane.hidden=pane.dataset.teamPane!==tab;});
      if(tab==='collection')void loadCollection();
    };
    overlay.querySelectorAll('[data-team-tab]').forEach(button=>button.addEventListener('click',()=>showTab(button.dataset.teamTab)));
    showTab(tab);
    setTimeout(()=>overlay.querySelector(tab==='collection'?'[data-kperm-owner]':'[data-access-search]')?.focus(),0);
  }

  function qOpenQuotationNote(req){
    if(!req)return;
    document.getElementById('quotationNoteModal')?.remove();
    const editable=qCanEditRequest(req);
    const overlay=document.createElement('div');
    overlay.id='quotationNoteModal';
    overlay.className='warnOverlay quotationNoteOverlay';overlay.dataset.uiMigrated='commercial';
    overlay.innerHTML=`<div class="modalCard quotationNoteCard" role="dialog" aria-modal="true" aria-labelledby="quotationNoteTitle">
      <div class="verHistTop"><div><h2 id="quotationNoteTitle">${qEsc(qLang('Quotation Notu','Quotation Note'))}</h2><p class="verHistSub">${qEsc(qRequestTitle(req))}</p></div><button type="button" class="verHistClose" data-qnote-close aria-label="${qEsc(qLang('Kapat','Close'))}"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="quotationNoteBody">
        <textarea class="noteEditorArea quotationNoteArea" data-qnote-area maxlength="10000" placeholder="${qEsc(qLang('Quotation bazlı notunuzu yazın…','Write a note for this quotation…'))}" ${editable?'':'readonly'}>${qEsc(req.note||'')}</textarea>
        <div class="quotationNoteCount"><span data-qnote-count>${qNorm(req.note).length}</span> / 10000</div>
      </div>
      <div class="verHistFoot"><button type="button" class="tbtn" data-qnote-close>${qEsc(qLang('Kapat','Close'))}</button><span style="flex:1"></span>${editable?`<button type="button" class="tbtn primary" data-qnote-save>${qEsc(qLang('Notu Kaydet','Save Note'))}</button>`:''}</div>
    </div>`;
    document.body.appendChild(overlay);
    const area=overlay.querySelector('[data-qnote-area]');
    let releaseKeyboard=()=>{};
    const close=()=>{releaseKeyboard();overlay.remove();};
    releaseKeyboard=window.BLUI?.bindDialogKeyboard(overlay,{onEscape:close})||(()=>{});
    overlay.querySelectorAll('[data-qnote-close]').forEach(btn=>btn.addEventListener('click',close));
    overlay.addEventListener('click',event=>{if(event.target===overlay)close();});
    area?.addEventListener('input',()=>{const count=overlay.querySelector('[data-qnote-count]');if(count)count.textContent=String(area.value.length);});
    overlay.querySelector('[data-qnote-save]')?.addEventListener('click',event=>{
      const button=event.currentTarget;
      button.disabled=true;
      req.note=qNorm(area?.value).slice(0,10000);
      req.updatedAt=qNow();
      qSave(req);
      close();if(qWorkspaceMounted)qRenderWorkspaceAll(document.getElementById('quotationSearch')?.value||'');else qRenderDetail();
      if(typeof showToast==='function')showToast(qLang('Quotation notu kaydedildi.','Quotation note saved.'));
    });
    setTimeout(()=>area?.focus(),0);
  }

  /* Liste görünümü: satırın alternatif fiyatları teklif fiyatının altında özetlenir
     (sütun düzeni sabit kalır). Düzenleme Fiyat Masası'nın ortak alternatif
     panelinden yapılır; masa yüklü değilse yalnız okunur özet gösterilir. */
  function qOptionDetails(item,list){
    const money=value=>qValidPrice(value)?`$${qMoneyDisplay(value)}`:(qNorm(value)||'—');
    const labelOf=(option,i)=>option.label||qLang(`Opsiyon ${i+1}`,`Option ${i+1}`);
    const name=qNorm(item.priceLabel)||qLang('Ana teklif','Main offer');
    const tip=list.length?[`${qLang('Ana fiyat','Main price')} · ${name}: ${money(item.price)}${qNorm(item.priceNote)?` · ${qNorm(item.priceNote)}`:''}`,...list.map((option,i)=>`${qLang('Alternatif','Alternative')} · ${labelOf(option,i)}: ${money(option.price)}${option.note?` · ${option.note}`:''}`)].join('\n'):qLang('Alternatif fiyat ekle','Add alternative price');
    const summary=list.map((option,i)=>`${labelOf(option,i)} ${money(option.price)}`).join(' · ');
    return {name,tip,summary};
  }
  function qOptionsMarkup(item,canEdit){
    const list=qNormalizeOptions(item.options),canOpen=typeof window.BLPricingDesk?.openOptions==='function';
    if(!list.length&&!(canEdit&&canOpen))return '';
    const {name,tip,summary}=qOptionDetails(item,list);
    const badge=list.length?qLang(`ANA · ${name}`,`MAIN · ${name}`):qLang('+ OPS','+ OPT');
    const control=canOpen?`<button type="button" class="pdOptBadge${list.length?' hasOptions':''}" data-quote-options="${qEsc(item.id)}" aria-label="${qEsc(tip)}">${qEsc(badge)}</button>`:`<span class="pdOptBadge hasOptions">${qEsc(badge)}</span>`;
    return `<div class="quotationOptions${list.length?' hasOptions':''}" title="${qEsc(tip)}">${control}${list.length?`<span class="quotationOptionsText">${qEsc(summary)}</span>`:''}</div>`;
  }
  function qRenderDetail(){
    return qWithCollectionRead(()=>qRenderDetailContent());
  }
  function qRenderDetailContent(){
    qCloseTableFilter();
    const host=document.getElementById('quotationDetail'); if(!host) return;
    const previousWrap=host.querySelector('.quotationTableWrap');
    const previousRequestId=qNorm(host.dataset.quotationRequestId);
    if(previousWrap&&previousRequestId){
      const previousReq=qLoad().requests.find(item=>item.id===previousRequestId);
      if(previousReq){
        const previousState=qTableState(previousReq);
        previousState.view={scrollTop:previousWrap.scrollTop,scrollLeft:previousWrap.scrollLeft};
      }
    }
    const req=qActiveRequest();
    if(!req){
      delete host.dataset.quotationRequestId;
      // Boş durum, Koleksiyon ile aynı ortak kart desenini (BLUI.stateView) kullanır.
      const emptyTitle=qLang('Fiyat çalışması seçilmedi','No quotation selected'),emptyDetail=qLang('Sol panelden bir fiyat çalışması seç.','Select a quotation request from the left panel.');
      host.innerHTML=`<div class="quotationEmpty">${window.BLUI?.stateView?window.BLUI.stateView({kind:'empty',icon:'bl-n13',title:emptyTitle,detail:emptyDetail}):qEsc(emptyDetail)}</div>`;
      return;
    }
    if(qDeskSelectedColumns().includes('fabric')&&typeof kolFabricCardsEnsureLoaded==='function')kolFabricCardsEnsureLoaded();
    host.dataset.quotationRequestId=req.id;
    const tableState=qTableState(req), visibleItems=qVisibleTableItems(req);
    // Fiyat Masası: Koleksiyon talepleri varsayılan olarak model × üretici matrisinde açılır.
    const desk=window.BLPricingDesk,matrixMode=Boolean(qWorkspaceMounted&&desk?.renderMatrix&&desk.detailView?.(req)==='matrix');
    const viewToggle=qWorkspaceMounted&&desk?.renderMatrix?`<div class="pdViewToggle" role="group" aria-label="${qEsc(qLang('Görünüm','View'))}"><button type="button" data-pd-view="matrix" aria-pressed="${matrixMode?'true':'false'}" class="${matrixMode?'isActive':''}">${qEsc(qLang('Matris','Matrix'))}</button><button type="button" data-pd-view="list" aria-pressed="${matrixMode?'false':'true'}" class="${matrixMode?'':'isActive'}">${qEsc(qLang('Liste','List'))}</button></div>`:'';
    const supplierCount=new Set(req.items.map(item=>item.manufacturer)).size;
    const approvedCount=new Set(req.items.filter(item=>item.approved).map(item=>item.modelKey)).size;
    const requestCanEdit=qCanEditRequest(req),contentCanEdit=requestCanEdit,canManageAccess=qCanManageAccess(req),canDelete=qCanDeleteRequest(req);
    const rows=matrixMode?'':visibleItems.map(item=>{
      const lineCanEdit=qCanEditLine(req,item);
      const targetValue=qItemTargetPrice(req,item),target=qValidPrice(targetValue)?`$${qMoneyDisplay(targetValue)}`:'—';
      const fabric=qDeskSelectedColumns().includes('fabric')?qItemFabricSummary(req,item):'';
      const collectionRow=req.source==='collection'?qFindCollectionRow(item):null;
      const dropped=qItemDropped(req,item);
      const modelImage=qCollectionImageSrc(collectionRow,item);
      const imageHtml=req.source==='collection'?qCachedModelThumb(modelImage,{modelId:item.plmId||item.modelCode,plmId:item.plmId||collectionRow?.plmId||'',modelName:item.modelCode||collectionRow?.modelKod||'',colourCode:collectionRow?.colourCode||'',colour:collectionRow?.colour||'',classes:'quotationModelThumb'}):'';
      const cells={
        model:`<td><div class="quotationModelCell">${imageHtml}<div class="quotationModelText"><div class="quotationModelName">${qEsc(item.modelCode||item.plmId||item.orderCode||'—')}</div>${fabric?`<div class="quotationModelMeta" title="${qEsc(fabric)}">${qEsc(fabric)}</div>`:''}</div></div></td>`,
        manufacturer:`<td><span class="quotationManufacturer" title="${qEsc(item.manufacturer)}">${qEsc(item.manufacturer)}</span></td>`,
        target:`<td class="quotationMoney">${qEsc(target)}</td>`,
        best:`<td class="quotationBestCell" data-quote-best="${qEsc(item.modelKey)}">${qBestMarkup(req,item)}</td>`,
        price:`<td class="quotationMoney${lineCanEdit?'':' viewOnlyCell'}"><div class="quotationPriceEditor">${qPriceDeltaMarkup(req,item)}<input type="text" inputmode="decimal" class="quotationPriceInput" data-quote-price="${qEsc(item.id)}" value="${qEsc(qValidPrice(item.price)?qMoneyDisplay(item.price):item.price)}" placeholder="0.00" aria-label="${qEsc(qLang('Teklif fiyatı','Quotation price'))}" ${lineCanEdit?'':'disabled title="'+qEsc(qLang('Yalnız görüntüleme','View only'))+'"'}></div>${qOptionsMarkup(item,lineCanEdit&&!dropped)}</td>`,
        approved:`<td style="text-align:center;"><button type="button" class="quotationApproveBtn${item.approved?' isApproved':''}" data-quote-approve="${qEsc(item.id)}" aria-pressed="${item.approved?'true':'false'}" ${lineCanEdit?'':'disabled'} title="${qEsc(item.approved?qLang('Onayı kaldır','Remove approval'):qLang('Bu üreticiyi ve fiyatı onayla','Approve this manufacturer and price'))}">✓</button></td>`
      };
      return `<tr data-quote-line="${qEsc(item.id)}" class="${dropped?'quotationDroppedLine ':''}${lineCanEdit?'':'rowViewOnly'}">${qListColumns().map(column=>{
        if(cells[column.key])return cells[column.key];
        const value=column.value(req,item)||'—';
        return `<td><span class="pdCollectionValue" title="${qEsc(value)}">${qEsc(value)}</span></td>`;
      }).join('')}</tr>`;
    }).join('');
    const headers=qListColumns().map(col=>{
      const filtered=!!tableState.filters[col.key], sorted=tableState.sort.key===col.key, arrow=sorted?(tableState.sort.dir===1?'▲':'▼'):'';
      return `<th data-qcol="${qEsc(col.key)}" class="${filtered?'columnFilterActive':''}" style="${col.align?`text-align:${col.align};`:''}"><div class="thInner"><button type="button" class="quotationSortLabel thLabel" data-qsort="${qEsc(col.key)}">${qEsc(qLang(col.tr,col.en))}<span class="arrow">${arrow}</span></button><button type="button" class="thFilterBtn quotationFilterBtn${filtered?' filterActive':''}" data-qfilter="${qEsc(col.key)}" title="${qEsc(qLang('Filtrele','Filter'))}">▾</button></div><span class="quotationColResize" data-qresize="${qEsc(col.key)}" role="separator" aria-orientation="vertical" title="${qEsc(qLang('Sütun genişliğini ayarla; çift tıklayarak sıfırla','Resize column; double-click to reset'))}"></span></th>`;
    }).join('');
    const columnGroup=qListColumns().map(col=>`<col data-qcol-width="${qEsc(col.key)}" style="width:${qColumnWidth(col.key)}px">`).join('');
    const tableWidth=qColumnTotalWidth();
    const activeFilterCount=Object.keys(tableState.filters).length;
    const editorNames=qEditorNames(req),permissionText=editorNames.length
      ?qLang(`Düzenleyebilir: ${editorNames.join(', ')}`,`Can edit: ${editorNames.join(', ')}`)
      :qLang('Başka kullanıcıya düzenleme yetkisi verilmedi.','No other user has editing permission.');
    const statusControl=requestCanEdit
      ?`<label class="quotationStatusControl"><span>${qEsc(qLang('Durum','Status'))}</span><select data-quotation-status><option value="active" ${req.status!=='closed'?'selected':''}>${qEsc(qLang('Devam ediyor','In progress'))}</option><option value="closed" ${req.status==='closed'?'selected':''}>${qEsc(qLang('Kapandı','Closed'))}</option></select></label>`
      :`<span class="quotationStatusBadge ${req.status==='closed'?'isClosed':'isActive'}">${qEsc(qStatusLabel(req.status))}</span>`;
    const noteValue=qNorm(req.note),notePreview=noteValue.replace(/\s+/g,' ').slice(0,180);
    const noteLabel=notePreview||qLang('Quotation notu ekle…','Add quotation note…');
    const reminderItems=qReminderItems(req),reminderManufacturers=qReminderRecipients(req,reminderItems).length;
    const reminderDisabled=!requestCanEdit||req.status==='closed'||reminderManufacturers===0;
    const reopenDraftOwner=req.origin!=='manual-collection'&&req.ownerId===qCurrentUserId();
    const reopenDraftCount=reopenDraftOwner?Number(window.BLPrepareEmail?.pricingDraftCount?.(req.id)||0):0;
    const reopenDraftAction=reopenDraftOwner?`<button type="button" class="tbtn quotationReopenDraftBtn" data-q-reopen-draft ${reopenDraftCount?'':'disabled'} title="${qEsc(reopenDraftCount?qLang('Bu fiyat talebinin e-posta taslağını yeniden aç','Re-open the e-mail draft for this pricing request'):qLang('Yeniden açılabilir taslak yok veya retry süresi doldu','No reopenable draft is available or the retry window has expired'))}"><svg class="ic"><use href="#i-mail"/></svg>${qEsc(qLang('Taslak E-Postayı Yeniden Aç','Re-open Draft E-Mail'))}${reopenDraftCount>1?` <span class="quotationActionCount">${reopenDraftCount}</span>`:''}</button>`:'';
    const prepareEmailState=qPrepareEmailState(req);
    const prepareEmailAction=req.source==='collection'?`<button type="button" class="tbtn quotationPrepareEmailBtn" data-q-prepare-email ${prepareEmailState.ok?'':'disabled'} title="${qEsc(prepareEmailState.reason)}"><svg class="ic"><use href="#i-mail"/></svg>${qEsc(qLang('E-Posta Hazırla','Prepare E-Mail'))}</button>`:'';
    const plmSyncAction=req.source==='collection'&&window.BLDetailImages?.modelImagesButtonHtml?window.BLDetailImages.modelImagesButtonHtml('quotationDetailPlmSync'):'';
    const workspaceReminder=qWorkspaceMounted&&req.source==='collection'?`<button type="button" class="tbtn quotationReminderBtn" data-q-send-reminder ${reminderDisabled?'disabled':''} title="${qEsc(reminderManufacturers?qLang(`${reminderManufacturers} üreticiden fiyat bekleniyor`,`${reminderManufacturers} manufacturer(s) are awaiting quotation`):qLang('Fiyatı beklenen üretici yok','No manufacturer is awaiting quotation'))}"><svg class="ic"><use href="#i-mail"/></svg>${qEsc(qLang('Hatırlatma Gönder','Send Reminder'))}${reminderManufacturers?` <span class="quotationActionCount">${reminderManufacturers}</span>`:''}</button>`:'';
    const summaryText=[qDate(req.createdAt),qLang(`${qModelCount(req)} model`,`${qModelCount(req)} models`),qLang(`${supplierCount} üretici`,`${supplierCount} manufacturers`),qLang(`${approvedCount} onay`,`${approvedCount} approvals`),...(visibleItems.length!==req.items.length?[qLang(`${visibleItems.length}/${req.items.length} satır`,`${visibleItems.length}/${req.items.length} rows`)]:[])].join(' · ');
    const manufacturerNames=req.manufacturers.map(m=>m.name).join(', ');
    /* Sade başlık: sık kullanılan eylemler görünür kalır; ikincil eylemler ortak
       toolbarMoreMenu çekmecesinde toplanır (DESIGN_SYSTEM: aynı işi yapan
       eylemler tek çekmecede). Düğme data-* kimlikleri ve işleyicileri aynıdır. */
    const moreItems=`${prepareEmailAction}${reopenDraftAction}${qWorkspaceMounted&&req.source==='collection'?`<button type="button" class="tbtn" data-q-open-collection><svg class="ic"><use href="#i-hanger"/></svg>${qEsc(qLang('Koleksiyonda Aç','Open in Collection'))}</button>`:''}${canManageAccess?`<button type="button" class="tbtn quotationAccessBtn" data-manage-quotation-access title="${qEsc(qLang('Bu quotation için düzenleme yetkisi ver','Grant editing permission for this quotation'))}"><svg class="ic"><use href="#i-users-group"/></svg>${qEsc(qLang('Düzenleme Yetkisi','Editing Permission'))}</button><button type="button" class="tbtn quotationPrivacyBtn" data-q-toggle-private title="${qEsc(req.private?qLang('Kaydı Koleksiyon izni olan kullanıcılara yeniden göster','Show this record again to users with Collection access'):qLang('Kaydı yalnız siz ve seçtiğiniz düzenleyiciler görsün','Only you and the editors you selected can see this record'))}"><svg class="ic"><use href="#i-eye-off"/></svg>${qEsc(req.private?qLang('Diğer kullanıcılara göster','Show to other users'):qLang('Diğer kullanıcılardan gizle','Hide from other users'))}</button>`:''}<button type="button" class="tbtn quotationExportBtn" data-export-quotation="${qEsc(req.id)}" title="${qEsc(qLang('Bu fiyat çalışmasını Excel’e aktar','Export this quotation request to Excel'))}"><svg class="ic"><use href="#i-file-export"/></svg>${qEsc(qLang('Excel’e Aktar','Export to Excel'))}</button>${requestCanEdit?qColorMenuItems(req):''}<hr class="toolbarMoreDivider" role="separator"><button type="button" class="tbtn quotationDeleteMenuItem" data-delete-quotation="${qEsc(req.id)}" ${canDelete?'':'disabled'} title="${qEsc(canDelete?qLang('Fiyat çalışmasını sil','Delete quotation request'):qLang('Yalnız kayıt sahibi silebilir','Only the owner can delete'))}"><svg class="ic"><use href="#i-trash"/></svg>${qEsc(qLang('Sil','Delete'))}</button>`;
    /* Kompakt başlık (tabloya alan): başlık + durum bir satır; özet, sahip/yetki,
       not ve kapasite ikinci satırda. Tam metinler araç ipucunda kalır. */
    const titleText=qRequestTitle(req),ownerText=`${qLang('Kayıt sahibi','Owner')}: ${qOwnerLabel(req)}`;
    const reqColor=qRequestColorValue(req.color),displayName=qRequestDisplayName(req)||titleText;
    // Ad: düzenleme yetkisi olan yerinde düzeltir (Enter/odak kaybı kaydeder, Esc geri alır). Boş ad sezon + güne döner.
    const titleControl=requestCanEdit
      ?`<input type="text" class="quotationNameInput" data-q-name maxlength="${window.BLPricingWorkspaceEngine?.REQUEST_NAME_MAX||120}" value="${qEsc(displayName)}" placeholder="${qEsc(qDefaultRequestName(req)||qLang('Kayıt adı','Record name'))}" aria-label="${qEsc(qLang('Kayıt adı','Record name'))}" title="${qEsc(qLang('Kayıt adını düzenle — Enter kaydeder, Esc geri alır','Edit the record name — Enter saves, Esc reverts'))}">`
      :`<h3 title="${qEsc(displayName)}">${qEsc(displayName)}</h3>`;
    // Renk başlıkta yalnız kare işarettir (dar başlıkta yer kaplamaz); seçim "Diğer" menüsündedir.
    const colorControl=reqColor?`<span class="quotationColorDot" data-q-color="${qEsc(reqColor)}" role="img" aria-label="${qEsc(qLang('Renk','Color')+': '+qColorLabel(reqColor))}" title="${qEsc(qLang('Renk','Color')+': '+qColorLabel(reqColor))}"></span>`:'';
    host.innerHTML=`<div class="quotationDetailHead">
        <div class="quotationDetailIdentity"><div class="quotationTitleLine">${colorControl}${titleControl}${statusControl}</div><div class="quotationSubLine"><p class="quotationSummaryLine" title="${qEsc([summaryText,manufacturerNames,ownerText,permissionText].filter(Boolean).join('\n'))}">${qEsc(summaryText)}<span class="quotationOwnership"> · <strong>${qEsc(qLang('Kayıt sahibi','Owner'))}:</strong> ${qEsc(qOwnerLabel(req))}${editorNames.length?` · ${qEsc(permissionText)}`:''}${req.private?` · <span class="quotationPrivateBadge" title="${qEsc(qLang('Yalnız kayıt sahibi ve seçilen düzenleyiciler görür','Only the owner and selected editors can see it'))}"><svg class="ic"><use href="#i-eye-off"/></svg>${qEsc(qLang('Gizli','Private'))}</span>`:''}</span></p><div class="quotationMetaStrip">
        <button type="button" class="quotationNoteTrigger${noteValue?' hasValue':''}" data-quotation-note title="${qEsc(noteValue||qLang('Quotation notunu aç','Open quotation note'))}">
          <svg class="ic"><use href="#i-notebook"/></svg><span>${qEsc(qLang('Not','Note'))}</span><em>${qEsc(noteLabel)}</em>
        </button>
        <label class="quotationCapacityToggle${req.capacityConfirmed?' isConfirmed':''}" title="${qEsc(qLang('Bu quotation için üretim kapasitesi teyit edildi','Production capacity is confirmed for this quotation'))}">
          <input type="checkbox" data-quotation-capacity ${req.capacityConfirmed?'checked':''} ${contentCanEdit?'':'disabled'}>
          <span aria-hidden="true">✓</span><b>Capacity Confirmed</b>
        </label>
      </div></div></div>
        <div class="quotationHeadActions">${viewToggle}<button type="button" class="tbtn" data-pd-columns aria-expanded="false">${qEsc(qLang('Sütunlar','Columns'))}</button>${plmSyncAction}${workspaceReminder}${activeFilterCount?`<button type="button" class="tbtn quotationClearFilters" title="${qEsc(qLang('Tüm tablo filtrelerini kaldır','Remove all table filters'))}">${qEsc(qLang('Filtreleri Temizle','Clear Filters'))}</button>`:''}<div class="toolbarMoreWrap quotationMoreWrap"><button type="button" class="tbtn quotationMoreBtn" data-q-more aria-haspopup="true" aria-expanded="false" title="${qEsc(qLang('Diğer işlemler','More actions'))}"><svg class="ic"><use href="#i-dots"/></svg><span>${qEsc(qLang('Diğer','More'))}</span></button><div class="toolbarMoreMenu quotationMoreMenu" data-q-more-menu hidden>${moreItems}</div></div></div>
      </div>
      <div class="pdColumnsPanel" data-pd-columns-panel hidden></div>
      ${matrixMode?`<div class="quotationTableWrap pdMatrixWrap" data-pd-matrix data-blur-skip></div>`:`<dialog class="pdOptionsPanel" data-pd-options-panel hidden></dialog><div class="quotationTableWrap"><table class="quotationTable" style="width:${tableWidth}px;min-width:${tableWidth}px"><colgroup>${columnGroup}</colgroup><thead><tr>${headers}</tr></thead><tbody>${rows||`<tr><td colspan="${qListColumns().length}"><div class="quotationFilteredEmpty">${qEsc(qLang('Seçili filtrelere uyan satır yok.','No rows match the selected filters.'))}</div></td></tr>`}</tbody></table></div>`}
      ${(!requestCanEdit?`<div class="quotationCpNotice">${qEsc(qLang(`Bu kayıt ${qOwnerLabel(req)} tarafından oluşturuldu. Görüntüleyebilirsiniz; düzenleme için kayıt sahibinin yetki vermesi gerekir.`,`This record was created by ${qOwnerLabel(req)}. You can view it; the owner must grant editing permission.`))}</div>`:(req.source==='cp'?`<div class="quotationCpNotice">${qEsc(qLang('CP quotation kayıtları takip amaçlıdır. Buradaki fiyat ve onay değişiklikleri CP tablosuna geri aktarılmaz.','CP quotations are for tracking. Price and approval changes here are not written back to the CP table.'))}</div>`:''))}`;
    qBindDetail(req);
    qBindDeskColumns(host,req);
    host.querySelectorAll('[data-pd-view]').forEach(button=>button.addEventListener('click',()=>{qCommitActivePriceInput(req,host);window.BLPricingDesk?.setDetailView?.(req,button.dataset.pdView);qRenderDetail();}));
    if(matrixMode)desk.renderMatrix(host.querySelector('[data-pd-matrix]'),req);
    else host.querySelectorAll('[data-quote-options]').forEach(button=>button.addEventListener('click',()=>{const line=req.items.find(item=>item.id===button.dataset.quoteOptions);if(!line)return;qCommitActivePriceInput(req,host);window.BLPricingDesk?.openOptions?.(host,req,line);}));
    if(req.source==='collection'){
      window.BLDetailImages?.bindModelImagesButton?.('quotationDetailPlmSync');
      window.BLDetailImages?.registerScope?.(host,{contextType:'quotations-detail',label:qLang('Quotation Detayı','Quotation Detail'),identities:visibleItems.map((item,index)=>{const row=qFindCollectionRow(item);return {plmId:item.plmId||row?.plmId||'',styleName:item.modelCode||row?.modelKod||'',colourCode:row?.colourCode||'',colour:row?.colour||'',rowId:item.id||String(index),hasImage:null};}),repaint:qRenderDetail});
    }
    if(qWorkspaceMounted)qMarkWorkspaceSelectedLine(visibleItems);
    const wrap=host.querySelector('.quotationTableWrap');
    if(wrap){
      const view=tableState.view||{scrollTop:0,scrollLeft:0};
      wrap.scrollTop=Number(view.scrollTop)||0;
      wrap.scrollLeft=Number(view.scrollLeft)||0;
      wrap.addEventListener('scroll',()=>{tableState.view={scrollTop:wrap.scrollTop,scrollLeft:wrap.scrollLeft};},{passive:true});
    }
  }

  function qApplyPrice(req,line,inputValue,withOptions=false){
    let value=qNorm(inputValue);
    if(value){const n=qMoneyNumber(value);if(Number.isFinite(n)) value=qMoneyDisplay(n);}
    line.price=value;
    if(!qValidPrice(value)) line.approved=false;
    req.updatedAt=qNow();
    // Opsiyon değişiminde Koleksiyon'a yalnız sunucunun doğruladığı fiyat yansır.
    if(!withOptions&&req.source==='collection') qWritePriceToCollection(req,line);
    qSave(req,withOptions?line.id:null);
    if(!withOptions)qRefreshCollection();
    return value;
  }
  /* Tablodan üretici / satır ekleme. Send to Pricing kullanmadan fiyat veren
     bir üretici talebe eklenir; talepteki her model (ya da yalnız istenen
     modeller) için boş fiyatlı satır açılır. Satır kümesi değiştiği için kayıt
     tam talep (PUT) olarak gider; sunucu yeni satırı deftere işler. */
  const qMfrKey=value=>qNorm(value).toLocaleUpperCase('tr-TR').replace(/\s+/g,' ');
  function qManufacturerSuggestions(){
    const map=new Map(),add=item=>{const name=qNorm(item?.name);if(!name)return;const key=qMfrKey(name),current=map.get(key);if(!current)map.set(key,{name,email:qNorm(item?.email)});else if(!current.email&&qNorm(item?.email))current.email=qNorm(item.email);};
    if(typeof kolManufacturers!=='undefined'&&Array.isArray(kolManufacturers))kolManufacturers.forEach(add);
    qLoad().requests.forEach(req=>(req.manufacturers||[]).forEach(add));
    return [...map.values()].sort((a,b)=>a.name.localeCompare(b.name,'tr'));
  }
  function qAddManufacturerLines(req,raw,{modelKeys=null}={}){
    if(!req||!qCanEditRequest(req)){qViewOnlyNotice(req);return null;}
    const typed=qNorm(raw?.name).slice(0,240);if(!typed)return null;
    const known=(req.manufacturers||[]).find(item=>qMfrKey(item.name)===qMfrKey(typed))||qManufacturerSuggestions().find(item=>qMfrKey(item.name)===qMfrKey(typed));
    const m={name:qNorm(known?.name)||typed,email:qNorm(raw?.email)||qNorm(known?.email)};
    const listed=(req.manufacturers||[]).find(item=>qMfrKey(item.name)===qMfrKey(m.name));
    if(!listed)req.manufacturers.push(m);else if(!qNorm(listed.email)&&m.email)listed.email=m.email;
    const seeds=new Map();[...(req.items||[]),...(req.models||[])].forEach(item=>{if(item.modelKey&&!seeds.has(item.modelKey))seeds.set(item.modelKey,item);});
    const wanted=Array.isArray(modelKeys)?new Set(modelKeys):null,added=[];
    seeds.forEach((seed,modelKey)=>{
      if(wanted&&!wanted.has(modelKey))return;
      if(req.items.some(item=>item.modelKey===modelKey&&qMfrKey(item.manufacturer)===qMfrKey(m.name)))return;
      const line={...seed,id:qId('quote-add'),manufacturer:m.name,manufacturerEmail:m.email,price:'',approved:false,dropped:false,priceLabel:'',priceNote:'',options:[],rev:0,updatedAt:'',updatedBy:'',history:[]};
      delete line.carriedFrom;
      req.items.push(line);added.push(line);
    });
    if(!added.length&&listed)return {manufacturer:m,added};
    qPruneModels(req);qTrackOwners(req);req.updatedAt=qNow();qSave(req);
    return {manufacturer:m,added};
  }
  /* Alternatif fiyatların kaydı. Ana fiyat matristen girilir; burada ana
     fiyatın etiketi/notu ile alternatif listesi yazılır (tam talep kaydı). */
  function qSaveLineOptions(req,line,{priceLabel='',priceNote='',options=[]}={},mainPrice=null){
    if(!req||!line||!qCanEditLine(req,line)){qViewOnlyNotice(req);return false;}
    line.priceLabel=qNorm(priceLabel).slice(0,120);line.priceNote=qNorm(priceNote).slice(0,500);
    line.options=qNormalizeOptions(options).map(option=>({...option,price:qValidPrice(option.price)?qMoneyDisplay(option.price):option.price}));
    if(mainPrice!=null)qApplyPrice(req,line,mainPrice,true);
    else{req.updatedAt=qNow();qSave(req);}
    return true;
  }
  // Taslak ayrıca kaydedilmez. Önceki ana fiyat, taslaktaki etiketi ve notuyla saklanır.
  function qPromoteLineOption(req,line,optionId,draft=line){
    if(!req||!line||!qCanEditLine(req,line)){qViewOnlyNotice(req);return false;}
    const option=(draft.options||[]).find(item=>item.id===optionId);
    if(line.dropped||!option||!qValidPrice(option.price))return false;
    const previous={id:option.id,label:qNorm(draft.priceLabel),price:qNorm(line.price),note:qNorm(draft.priceNote)};
    const keepPrevious=Boolean(previous.price||previous.label||previous.note);
    const options=draft.options.map(item=>item.id===option.id?(keepPrevious?previous:null):item).filter(Boolean);
    return qSaveLineOptions(req,line,{priceLabel:option.label,priceNote:option.note,options},option.price);
  }
  // Ana fiyat girişiyle açılan pencere, PATCH yanıtından sonra eski satırı tutabilir.
  // Yalnız düzenlenen alanları karşılaştır; revizyon veya başka bir hücre değişebilir.
  function qOptionState(line){
    return line&&JSON.stringify([line.modelKey,line.manufacturer,!!line.dropped,qValidPrice(line.price)?qMoneyDisplay(line.price):qNorm(line.price),qNorm(line.priceLabel),qNorm(line.priceNote),line.options||[]]);
  }
  async function qCommitLineOptions(request,opened,draft,promoteId=null){
    const initial=qOptionState(opened);
    await qFlushSaves();
    const req=qLoad().requests.find(item=>item.id===request.id);
    const findLine=record=>record?.items.find(item=>item.id===opened.id);
    const line=findLine(req);
    if(!line||qOptionState(line)!==initial)return 'conflict';
    if(qLineUnsaved(req.id,line.id))return 'failed';
    const failures=qSaveFailureSerial;
    const accepted=promoteId?qPromoteLineOption(req,line,promoteId,draft):qSaveLineOptions(req,line,draft);
    if(!accepted)return 'failed';
    const expected=qOptionState(line);
    await qFlushSaves();
    const retry=qStructuralRetries.get(req.id);
    if(retry?.pending){
      if(promoteId&&req.source==='collection'){
        if(!retry.optionSwaps)retry.optionSwaps=new Map();
        retry.optionSwaps.set(line.id,line.price);
      }
      return 'pending';
    }
    if(qSaveFailureSerial!==failures)return 'failed';
    const saved=findLine(qServerState.get(req.id));
    if(qOptionState(saved)!==expected)return 'conflict';
    if(promoteId){
      if(req.source==='collection')qWritePriceToCollection(req,findLine(req));
      qRefreshCollection();
    }
    return 'saved';
  }
  async function qApplyPricesBatch(requestId,changes,source='import'){
    const preview=qLoad().requests.find(item=>item.id===requestId),batch=changes.map(change=>{const line=preview?.items.find(item=>item.id===change.lineId);return {...change,identity:Object.fromEntries(['modelKey','rowId','manufacturer','plmId','modelCode','orderCode'].map(key=>[key,line?.[key]]))};});
    await qFlushSaves();
    return qQueue(async()=>{
      const req=qLoad().requests.find(item=>item.id===requestId);
      if(!req||!qCanEditRequest(req))throw Object.assign(new Error(qLang('Güncel fiyat düzenleme yetkisi gerekli.','Current price edit permission is required.')),{status:403});
      const data=await qApi(`/api/quotations/${encodeURIComponent(requestId)}/lines/batch`,{method:'POST',body:JSON.stringify({changes:batch,source})});
      if(data.request){const saved=qReplaceRequest(data.request),ids=new Set(changes.map(item=>item.lineId));if(saved.source==='collection')saved.items.filter(item=>ids.has(item.id)).forEach(item=>qWritePriceToCollection(saved,item));}
      qRefreshCollection();return data;
    });
  }

  function qCommitPriceInput(req,input,options={}){
    if(!req||!input)return false;
    const line=req.items.find(item=>item.id===input.dataset.quotePrice);if(!line)return false;
    if(!qCanEditLine(req,line)){qViewOnlyNotice(req);return false;}
    const raw=qNorm(input.value),last=qNorm(input.dataset.lastCommitted);
    if(!options.force && raw===last){
      input.dataset.dirty='0';
      return false;
    }
    const value=qApplyPrice(req,line,input.value);
    input.value=value;
    input.dataset.lastCommitted=value;
    input.dataset.dirty='0';
    const row=input.closest('[data-quote-line]');
    const approve=row?.querySelector('[data-quote-approve]');
    if(approve){
      approve.classList.toggle('isApproved',!!line.approved);
      approve.setAttribute('aria-pressed',line.approved?'true':'false');
      approve.title=line.approved?qLang('Onayı kaldır','Remove approval'):qLang('Bu üreticiyi ve fiyatı onayla','Approve this manufacturer and price');
    }
    const table=input.closest?.('table.quotationTable');
    qUpdateModelPricingCells(req,line.modelKey,table);
    if(qWorkspaceMounted){
      qRenderStatusTabs();
      if(!['active','all'].includes(qStatusFilter)&&!qRequestMatchesStatus(req,qStatusFilter)){qActiveId=qVisibleRequests(qActiveSource,document.getElementById('quotationSearch')?.value||'')[0]?.id||null;qRenderWorkspaceAll(document.getElementById('quotationSearch')?.value||'');}
    }
    return true;
  }

  function qCommitActivePriceInput(req,scope){
    const input=typeof document!=='undefined'?document.activeElement:null;
    if(!input?.classList?.contains('quotationPriceInput'))return false;
    if(scope&&typeof scope.contains==='function'&&!scope.contains(input))return false;
    return qCommitPriceInput(req,input);
  }

  function qToggleApproval(req,line){
    if(!qCanEditLine(req,line)){qViewOnlyNotice(req);return;}
    if(!qValidPrice(line.price)){if(typeof showToast==='function')showToast(qLang('Onaylamak için önce geçerli bir teklif fiyatı gir.','Enter a valid quotation price before approval.'));return;}
    const affected=new Set(window.BLPricingWorkspaceEngine.approveQuotationLine(qLoad().requests,req,line,!line.approved,qCanEditRequest));affected.forEach(request=>request.updatedAt=qNow());
    // Eski (geçmiş) kayıttaki onay o kaydın içinde kalır; Koleksiyon onayı yalnız güncel kayıttan gelir.
    if(req.source==='collection'&&qCanProjectToCollection(req)&&qIsCurrentLine(req,line)){
      const row=qFindCollectionRow(line);
      if(row){
        window.BLPricingWorkspaceEngine.applyApprovedPrice(row,line,qMoneyDisplay,qNorm);
        if(typeof kolApplyRulePricing==='function')kolApplyRulePricing(row);
        if(typeof saveKolRows==='function')saveKolRows();
      }
    }
    qSave([...affected]);qRefreshCollection();if(qWorkspaceMounted)qRenderWorkspaceAll(document.getElementById('quotationSearch')?.value||'');else qRenderDetail();
  }

  function qToggleDrop(req,line){
    if(!req||!line||req.source!=='collection') return false;
    if(!qCanEditLine(req,line)){qViewOnlyNotice(req);return false;}
    const next=!qItemDropped(req,line);
    // Drop belongs to one manufacturer line only. Other manufacturers in the
    // same quotation and the same model in other quotations stay untouched.
    line.dropped=next;
    req.updatedAt=qNow();
    qSave(req);if(qWorkspaceMounted)qRenderWorkspaceAll(document.getElementById('quotationSearch')?.value||'');else qRenderDetail();
    // v5.99: Drop işareti Koleksiyon'a da yansıtılır — düşülen üreticinin
    // fiyatı Best Price hesabında kalmaya devam ediyordu. Drop kaldırılınca
    // fiyat aynı yoldan geri yazılır.
    qWritePriceToCollection(req,line);
    qRefreshCollection();
    if(typeof showToast==='function')showToast(next?qLang('Yalnız bu üretici satırı Drop olarak işaretlendi.','Only this manufacturer line was marked as Drop.'):qLang('Bu üretici satırındaki Drop işareti kaldırıldı.','Drop mark removed from this manufacturer line.'));
    return next;
  }

  /* Koleksiyon fiyat çekmecesinden teklif silme: bir üreticinin bu modeldeki
     defter satırları Fiyat Masası'nın kanonik silme biçimiyle (Drop) düşürülür.
     Satır kayıttan çıkarılmaz (iz kalır), fakat Best Price, onay ve Koleksiyon
     fiyatından çekilir. Hepsi-ya-hiçbiri: düzenleme yetkisi olmayan tek bir satır
     varsa hiçbir satır düşürülmez; Koleksiyon'da yarım silme kalmaz. */
  function qDropCollectionLines(entries){
    const live=(Array.isArray(entries)?entries:[]).filter(entry=>entry&&entry.req&&entry.line&&entry.req.source==='collection'&&!entry.line.dropped);
    const blocked=live.find(({req,line})=>!qCanEditLine(req,line));
    if(blocked){qViewOnlyNotice(blocked.req);return false;}
    if(!live.length)return 0;
    const touched=new Set(),stamp=qNow();
    live.forEach(({req,line})=>{line.dropped=true;req.updatedAt=stamp;touched.add(req);});
    qSave([...touched]);
    live.forEach(({req,line})=>qWritePriceToCollection(req,line,{save:false}));
    if(typeof saveKolRows==='function')saveKolRows();
    return live.length;
  }

  function qBindColumnResize(host){
    const table=host.querySelector('.quotationTable'); if(!table) return;
    const applyTableWidth=()=>{
      const width=qColumnTotalWidth();
      table.style.width=width+'px';
      table.style.minWidth=width+'px';
    };
    host.querySelectorAll('[data-qresize]').forEach(handle=>{
      const key=handle.dataset.qresize;
      handle.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();});
      handle.addEventListener('dblclick',event=>{
        event.preventDefault();event.stopPropagation();
        const width=qSetColumnWidth(key,qColumnDefaults[key]||150,true);
        const col=[...table.querySelectorAll('col[data-qcol-width]')].find(node=>node.dataset.qcolWidth===key);
        if(col)col.style.width=width+'px';
        applyTableWidth();
      });
      handle.addEventListener('pointerdown',event=>{
        if(event.button!==0)return;
        event.preventDefault();event.stopPropagation();
        const th=handle.closest('th');
        const startX=event.clientX;
        const startWidth=th?.getBoundingClientRect().width||qColumnWidth(key);
        document.body.classList.add('quotationColumnResizing');
        const move=moveEvent=>{
          const width=qSetColumnWidth(key,startWidth+(moveEvent.clientX-startX),false);
          const col=[...table.querySelectorAll('col[data-qcol-width]')].find(node=>node.dataset.qcolWidth===key);
          if(col)col.style.width=width+'px';
          applyTableWidth();
        };
        const stop=()=>{
          document.removeEventListener('pointermove',move,true);
          document.removeEventListener('pointerup',stop,true);
          document.removeEventListener('pointercancel',stop,true);
          document.body.classList.remove('quotationColumnResizing');
          qSaveColumnWidths();
        };
        document.addEventListener('pointermove',move,true);
        document.addEventListener('pointerup',stop,true);
        document.addEventListener('pointercancel',stop,true);
      });
    });
  }


  function qBindDetail(req){
    const host=document.getElementById('quotationDetail'); if(!host) return;
    const getLine=id=>req.items.find(x=>x.id===id);
    qBindColumnResize(host);
    host.querySelectorAll('[data-qsort]').forEach(btn=>btn.addEventListener('click',()=>qSortTable(req,btn.dataset.qsort)));
    host.querySelectorAll('[data-qfilter]').forEach(btn=>btn.addEventListener('click',event=>{event.stopPropagation();qOpenTableFilter(req,btn.dataset.qfilter,btn);}));
    host.querySelector('.quotationClearFilters')?.addEventListener('click',()=>{qTableState(req).filters={};qRenderDetail();});
    const moreBtn=host.querySelector('[data-q-more]'),moreMenu=host.querySelector('[data-q-more-menu]');
    const closeMore=(restoreFocus=true)=>{if(!moreMenu||moreMenu.hidden)return;moreMenu.hidden=true;moreBtn?.setAttribute('aria-expanded','false');window.BLLayerSystem?.closeMenu?.(moreMenu,{restoreFocus});};
    moreBtn?.addEventListener('click',event=>{
      event.stopPropagation();if(!moreMenu)return;if(!moreMenu.hidden){closeMore();return;}
      window.BLLayerSystem?.closeMenu?.(moreMenu,{restoreFocus:false});
      moreMenu.hidden=false;moreBtn.setAttribute('aria-expanded','true');
      window.BLLayerSystem?.openMenu?.(moreMenu,{trigger:moreBtn,label:qLang('Diğer işlemler','More actions'),onClose:()=>closeMore()});
    });
    // Eylem seçilince çekmece kapanır; dış tıklamayı ortak closeOtherToolbarAndColumnPopups kapatır.
    moreMenu?.addEventListener('click',event=>{if(event.target.closest('button:not([disabled])'))closeMore(false);});
    host.querySelector('[data-export-quotation]')?.addEventListener('click',event=>void qExportRequest(req,event.currentTarget));
    host.querySelector('[data-manage-quotation-access]')?.addEventListener('click',()=>qOpenAccessModal(req));
    host.querySelector('[data-q-toggle-private]')?.addEventListener('click',()=>void qTogglePrivate(req));
    host.querySelector('[data-quotation-note]')?.addEventListener('click',()=>qOpenQuotationNote(req));
    const nameInput=host.querySelector('[data-q-name]');
    if(nameInput){
      let cancelled=false;
      nameInput.addEventListener('keydown',event=>{
        if(event.key==='Enter'){event.preventDefault();nameInput.blur();}
        else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();cancelled=true;nameInput.value=qRequestDisplayName(req);nameInput.blur();}
      });
      nameInput.addEventListener('blur',()=>{
        if(cancelled){cancelled=false;return;}
        const next=qRequestNameValue(nameInput.value);
        // Değişmemiş varsayılan ad kaydedilmez (eski kayıtta gösterilen sezon + gün yazıya dökülmez).
        if(next===qRequestDisplayName(req)||(!next&&!qNorm(req.name))){nameInput.value=qRequestDisplayName(req);return;}
        void qSetLabel(req,{name:next});
      });
    }
    host.querySelectorAll('[data-q-set-color]').forEach(button=>button.addEventListener('click',()=>{
      const key=qRequestColorValue(button.dataset.qSetColor);
      if(key!==qRequestColorValue(req.color))void qSetLabel(req,{color:key});
    }));
    host.querySelector('[data-q-send-reminder]')?.addEventListener('click',()=>qOpenReminder(req));
    host.querySelector('[data-q-prepare-email]')?.addEventListener('click',()=>qOpenPrepareEmail(req));
    host.querySelector('[data-q-reopen-draft]')?.addEventListener('click',event=>{
      const reopen=window.BLPrepareEmail?.reopenPricingRequest;
      if(typeof reopen!=='function'){if(typeof showToast==='function')showToast(qLang('Taslak yeniden açma özelliği hazır değil.','Draft reopen is not available.'));return;}
      void Promise.resolve(reopen(req.id,event.currentTarget)).finally(()=>{if(document.getElementById('quotationDetail'))qRenderDetail();});
    });
    host.querySelector('[data-q-open-collection]')?.addEventListener('click',()=>qOpenRequestInCollection(req));
    host.querySelector('[data-quotation-capacity]')?.addEventListener('change',event=>{
      if(!qCanEditLine(req,req.items[0])){event.target.checked=!!req.capacityConfirmed;qViewOnlyNotice(req);return;}
      req.capacityConfirmed=!!event.target.checked;
      req.updatedAt=qNow();
      event.target.closest('.quotationCapacityToggle')?.classList.toggle('isConfirmed',req.capacityConfirmed);
      qSave(req);
      if(typeof showToast==='function')showToast(req.capacityConfirmed?qLang('Capacity Confirmed işaretlendi.','Capacity Confirmed was checked.'):qLang('Capacity Confirmed kaldırıldı.','Capacity Confirmed was cleared.'));
    });
    host.querySelector('[data-quotation-status]')?.addEventListener('change',event=>void qChangeStatus(req,event.target.value));
    host.querySelectorAll('.quotationPriceInput').forEach(input=>{
      input.dataset.lastCommitted=input.value;
      input.dataset.dirty='0';
      input.addEventListener('input',()=>{
        input.dataset.dirty=qNorm(input.value)===qNorm(input.dataset.lastCommitted)?'0':'1';
      });
      // `change` bazı tarayıcı/odak geçişlerinde DOM yeniden çizilmeden önce
      // çalışmayabilir. `blur` ikinci güvenlik katmanıdır; lastCommitted kontrolü
      // aynı değerin iki kez kaydedilmesini önler.
      input.addEventListener('change',()=>qCommitPriceInput(req,input));
      input.addEventListener('blur',()=>qCommitPriceInput(req,input));
      input.addEventListener('keydown',e=>{
        if(e.isComposing)return;
        const inputs=[...host.querySelectorAll('.quotationPriceInput')],i=inputs.indexOf(input);
        if(e.key==='Enter'||e.key==='ArrowDown'||e.key==='ArrowUp'){
          e.preventDefault();
          qCommitPriceInput(req,input);
          const nextIndex=e.key==='ArrowUp'?Math.max(0,i-1):Math.min(inputs.length-1,i+1);
          const next=inputs[nextIndex];
          if(next){next.focus();next.select();}
        }
      });
      input.addEventListener('paste',e=>{
        const text=e.clipboardData?.getData('text/plain')||''; if(!/[\t\r\n]/.test(text)) return;
        e.preventDefault();
        const values=text.split(/\r?\n/).flatMap(row=>row.split('\t')).map(qNorm).filter((v,i,a)=>v!==''||i<a.length-1);
        const inputs=[...host.querySelectorAll('.quotationPriceInput')],start=inputs.indexOf(input);let changed=0;
        values.forEach((value,offset)=>{const target=inputs[start+offset];if(!target)return;target.value=value;if(qCommitPriceInput(req,target))changed++;});
        if(changed&&typeof showToast==='function')showToast(qLang(`${changed} teklif hücresi yapıştırıldı.`,`${changed} quotation cells pasted.`));
      });
    });
    if(req.source==='collection') host.querySelectorAll('.quotationModelThumb').forEach(img=>{
      if(img.dataset.detailPreviewBound==='1')return; // ortak katman (bindDetailModelThumbs) zaten bağladı
      window.BLImageRuntime?.observe?.(img);
      img.addEventListener('mouseenter',e=>{if(window.BLImageRuntime?.scheduleHover)window.BLImageRuntime.scheduleHover(img,e);else if(typeof kolShowImgPopup==='function')kolShowImgPopup(img.src,e);});
      img.addEventListener('mousemove',e=>{const pop=document.getElementById('kolImgPopup');if(pop&&typeof kolPositionPopup==='function')kolPositionPopup(pop,e);});
      img.addEventListener('mouseleave',()=>{if(typeof kolHideImgPopup==='function')kolHideImgPopup();});
    });
    if(qWorkspaceMounted)host.querySelector('tbody')?.addEventListener('click',event=>{
      if(event.target.closest('button,input,select,a,label'))return;
      const row=event.target.closest('[data-quote-line]');if(!row)return;
      qWorkspaceSelectedLineId=row.dataset.quoteLine||'';
      host.querySelectorAll('[data-quote-line]').forEach(tr=>tr.classList.toggle('isWorkspaceSelected',tr.dataset.quoteLine===qWorkspaceSelectedLineId));
    });
    host.querySelectorAll('[data-quote-approve]').forEach(btn=>btn.addEventListener('click',()=>{const line=getLine(btn.dataset.quoteApprove);if(line)qToggleApproval(req,line);}));
    host.querySelector('[data-delete-quotation]')?.addEventListener('click',()=>qDeleteRequest(req));
  }

  async function openModal(source='collection'){
    qWorkspaceMounted=false;qWorkspaceMode='';const pageHost=document.getElementById('quotationWorkspacePage');if(pageHost)pageHost.innerHTML='';
    await qReady;
    await qHydrateShared(true);
    qDetachLegacyCollectionDrops();
    qCloseTableFilter();qDragId=null;qDragMoved=false;
    qActiveSource=source==='cp'?'cp':'collection';qStatusFilter='active';
    const sourceRequests=qVisibleRequests(qActiveSource,'');
    if(!sourceRequests.some(r=>r.id===qActiveId))qActiveId=sourceRequests[0]?.id||null;
    document.getElementById('quotationModal')?.remove();
    const modal=document.createElement('div');modal.id='quotationModal';modal.className='warnOverlay';modal.dataset.uiMigrated='commercial';
    modal.innerHTML=`<div class="modalCard verHistCard todoCard quotationCard" role="dialog" aria-modal="true" aria-labelledby="quotationTitle">
      <div class="verHistTop"><div><h2 id="quotationTitle">${qEsc(qLang('Fiyat Çalışmaları','Quotations'))}</h2><p class="verHistSub">${qEsc(qActiveSource==='cp'?qLang('Tüm kullanıcıların CP quotation kayıtları','CP quotations from all users'):qLang('Tüm kullanıcıların Koleksiyon quotation kayıtları','Collection quotations from all users'))}</p></div><button type="button" class="verHistClose" data-close-quotation title="${qEsc(qLang('Kapat','Close'))}"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="quotationStatusTabs" id="quotationStatusTabs" role="group" aria-label="${qEsc(qLang('Quotation durumu','Quotation status'))}">
        <button type="button" data-quotation-status-filter="active" class="isActive" aria-pressed="true"><span>${qEsc(qLang('Devam ediyor','In progress'))}</span><b data-status-count>0</b></button>
        <button type="button" data-quotation-status-filter="closed" aria-pressed="false"><span>${qEsc(qLang('Kapandı','Closed'))}</span><b data-status-count>0</b></button>
        <button type="button" data-quotation-status-filter="all" aria-pressed="false"><span>${qEsc(qLang('Tümü','All'))}</span><b data-status-count>0</b></button>
      </div>
      <div class="verHistTools"><input type="search" id="quotationSearch" placeholder="${qEsc(qLang('Model, üretici veya kayıt sahibi ara…','Search model, manufacturer or owner…'))}" autocomplete="off"><span class="verHistCount" id="quotationCount"></span></div>
      <div class="verHistBody"><div class="verHistNav" id="quotationNav"></div><div class="quotationDetail" id="quotationDetail"></div></div>
      <div class="verHistFoot"><span class="verHistCount">${qEsc(qLang('Kapanan kayıtlar saklanır; düzenleme yalnız kayıt sahibi ve yetkilendirilen kullanıcılara açıktır.','Closed records are retained; editing is limited to the owner and authorized users.'))}</span><span style="flex:1"></span><button type="button" class="tbtn" data-close-quotation>${qEsc(qLang('Kapat','Close'))}</button></div>
    </div>`;
    document.body.appendChild(modal);
    const search=modal.querySelector('#quotationSearch');
    // Modal içindeki herhangi bir başka kontrole tıklama, odaktaki fiyat hücresini
    // DOM yeniden çizilmeden önce kaydeder. Böylece fareyle liste, filtre, durum,
    // onay veya kapatma düğmesine geçişte yazılan değer kaybolmaz.
    modal.addEventListener('pointerdown',event=>{
      const active=document.activeElement;
      if(active!==event.target&&active?.classList?.contains('quotationPriceInput')){
        qCommitActivePriceInput(qActiveRequest(),modal);
      }
    },true);
    let closing=false;
    const close=()=>{
      if(closing)return;
      closing=true;
      qCommitActivePriceInput(qActiveRequest(),modal);
      void qFlushSaves().finally(()=>{
        qCloseTableFilter();qDragId=null;qDragMoved=false;document.body.classList.remove('quotationColumnResizing');if(typeof kolHideImgPopup==='function')kolHideImgPopup();document.getElementById('quotationAccessModal')?.remove();modal.remove();
      });
    };
    modal.querySelectorAll('[data-close-quotation]').forEach(btn=>btn.addEventListener('click',close));
    modal.addEventListener('click',e=>{if(e.target===modal)close();});
    search.addEventListener('input',()=>qRenderNav(search.value));
    modal.querySelector('#quotationStatusTabs')?.addEventListener('click',event=>{
      const button=event.target.closest('[data-quotation-status-filter]');if(!button)return;
      qCommitActivePriceInput(qActiveRequest(),modal);
      qStatusFilter=button.dataset.quotationStatusFilter||'active';
      const current=qLoad().requests.find(req=>req.id===qActiveId);
      if(!current||current.source!==qActiveSource||(qStatusFilter!=='all'&&current.status!==qStatusFilter))qActiveId=qVisibleRequests(qActiveSource,search.value)[0]?.id||null;
      qRenderNav(search.value);qRenderDetail();
    });
    const nav=modal.querySelector('#quotationNav');
    nav.addEventListener('dragstart',e=>{
      const item=e.target.closest('[data-quotation-id]');if(!item||item.draggable!==true)return;
      qDragId=item.dataset.quotationId;qDragMoved=false;
      item.classList.add('isDragging');item.setAttribute('aria-grabbed','true');
      if(e.dataTransfer){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',qDragId);}
    });
    nav.addEventListener('dragover',e=>{
      const item=e.target.closest('[data-quotation-id]');
      if(!item||!qDragId||item.dataset.quotationId===qDragId||item.draggable!==true)return;
      e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect='move';
      nav.querySelectorAll('.dropBefore,.dropAfter,.dropMerge').forEach(el=>el.classList.remove('dropBefore','dropAfter','dropMerge'));
      const rect=item.getBoundingClientRect(),ratio=(e.clientY-rect.top)/Math.max(1,rect.height);
      item.classList.add(ratio<0.22?'dropBefore':(ratio>0.78?'dropAfter':'dropMerge'));
    });
    nav.addEventListener('drop',async e=>{
      const item=e.target.closest('[data-quotation-id]');
      if(!item||!qDragId||item.dataset.quotationId===qDragId||item.draggable!==true)return;
      e.preventDefault();const dragId=qDragId,targetId=item.dataset.quotationId,merge=item.classList.contains('dropMerge'),placeAfter=item.classList.contains('dropAfter');
      qDragMoved=true;qDragId=null;qClearDragMarks(nav);
      const changed=merge?await qMergeRequest(dragId,targetId):qMoveRequest(dragId,targetId,placeAfter);
      qDragMoved=Boolean(changed);qRenderNav(search.value);qRenderDetail();setTimeout(()=>{qDragMoved=false;},0);
    });
    nav.addEventListener('dragend',()=>{qClearDragMarks(nav);qDragId=null;setTimeout(()=>{qDragMoved=false;},0);});
    nav.addEventListener('click',e=>{if(qDragMoved){e.preventDefault();return;}const btn=e.target.closest('[data-quotation-id]');if(!btn)return;qCommitActivePriceInput(qActiveRequest(),modal);qActiveId=btn.dataset.quotationId;qRenderNav(search.value);qRenderDetail();});
    qRenderNav('');qRenderDetail();setTimeout(()=>search.focus(),0);
  }

  function setPrice(requestId,lineId,value){
    const req=qLoad().requests.find(r=>r.id===requestId),line=req?.items.find(x=>x.id===lineId);
    if(!req||!line||!qCanEditLine(req,line)){if(req)qViewOnlyNotice(req);return false;}
    qApplyPrice(req,line,value);return true;
  }
  function toggleApproval(requestId,lineId){
    const req=qLoad().requests.find(r=>r.id===requestId),line=req?.items.find(x=>x.id===lineId);
    if(!req||!line) return false;
    qToggleApproval(req,line); return true;
  }
  /* v6.34 — Koleksiyon'daki "düzenle" penceresi için mevcut teklif satırını bulur.
     Eskiden o pencere HER ZAMAN recordRequest() çağırıyordu, yani fiyat zaten bir
     Quotations kaydından gelmiş olsa bile kaynağı değiştirmeyip YENİ bir kayıt
     açıyordu; ekranda iki ayrı kayıt görünüyor ve onay/kapasite izi bölünüyordu.
     En GÜNCEL, düşürülmemiş (dropped) ve düzenlenebilir satır seçilir. */
  function findCollectionLine(rowId,manufacturer){
    const id=Number(rowId), name=qNorm(manufacturer);
    if(!Number.isFinite(id)||!name) return null;
    let hit=null;
    qLoad().requests.forEach(req=>{
      // v6.51 — kapalı kayıtlar artık düzenlenebilir olduğu için arama
      // kapsamından ATLANMIYOR; atlansaydı Koleksiyon'dan "düzenle" dendiğinde
      // mevcut kapalı kaydı bulamayıp v6.34'ün çözdüğü "çift kayıt" sorunu
      // kapalı kayıtlar için yeniden ortaya çıkardı.
      req.items.forEach(line=>{
        if(line.dropped) return;
        if(Number(line.rowId)!==id) return;
        if(qNorm(line.manufacturer)!==name) return;
        if(!qCanEditLine(req,line)) return;
        // Koleksiyon'dan elle giriş yalnız modelin güncel kaydına yazılır; geçmiş kayıt değişmez.
        if(!qIsCurrentLine(req,line)) return;
        const stamp=qRequestStamp(req);
        if(!hit||stamp>hit.stamp) hit={stamp,requestId:req.id,lineId:line.id,price:line.price,approved:line.approved===true};
      });
    });
    if(!hit) return null;
    return {requestId:hit.requestId,lineId:hit.lineId,price:hit.price,approved:hit.approved};
  }
  // Var olan satırı YERİNDE günceller: fiyat ve/veya onay. Kayıt bulunamazsa false
  // döner ve çağıran yeni kayıt açmaya karar verir.
  function updateCollectionLine(rowId,manufacturer,{price,approved}={}){
    const found=findCollectionLine(rowId,manufacturer);
    if(!found) return false;
    const req=qLoad().requests.find(r=>r.id===found.requestId);
    const line=req?.items.find(x=>x.id===found.lineId);
    if(!req||!line) return false;
    if(price!==undefined) qApplyPrice(req,line,price);
    if(approved!==undefined && (line.approved===true)!==Boolean(approved)) qToggleApproval(req,line);
    return true;
  }


  function qCollectionRowsForRequest(req){
    const seen=new Set(),rows=[];
    (req?.items||[]).forEach(item=>{
      const row=qFindCollectionRow(item);if(!row)return;
      const key=String(row.id??item.rowId??item.orderCode??item.modelKey);
      if(seen.has(key))return;seen.add(key);rows.push(row);
    });
    return rows;
  }

  function qReminderItems(req){
    if(!req||req.status==='closed')return [];
    return (req.items||[]).filter(item=>item&&!qItemDropped(req,item)&&!qValidPrice(item.price));
  }

  function qReminderRecipients(req,items){
    const out=new Map();
    (items||[]).forEach(item=>{
      const name=qNorm(item?.manufacturer);if(!name)return;
      const requestContact=(req?.manufacturers||[]).find(m=>qNorm(m?.name).toLocaleLowerCase('tr-TR')===name.toLocaleLowerCase('tr-TR'));
      const email=qNorm(item?.manufacturerEmail)||qNorm(requestContact?.email);
      const key=name.toLocaleLowerCase('tr-TR');
      if(!out.has(key)||(!out.get(key).email&&email))out.set(key,{name,email});
    });
    return [...out.values()];
  }

  function qReminderRows(req,items){
    return (items||[]).map((item,index)=>{
      const collectionRow=req?.source==='collection'?qFindCollectionRow(item):null;
      return {
        ...(collectionRow||{}),
        id:collectionRow?.id??(-(index+1)),
        plmId:qNorm(collectionRow?.plmId)||qNorm(item.plmId),
        modelKod:qNorm(collectionRow?.modelKod)||qNorm(item.modelCode),
        colour:qNorm(collectionRow?.colour)||qNorm(item.colour),
        season:qNorm(collectionRow?.season)||qNorm(item.season),
        quantity:collectionRow?.quantity??item.quantity??'',
        targetPrice:qNorm(collectionRow?.targetPrice)||qNorm(item.targetPrice),
        manufacturer:qNorm(item.manufacturer),
        buyingSampleManufacturer:qNorm(item.manufacturer),
        _quotationReminderRequestId:qNorm(req?.id),
        _quotationReminderLineId:qNorm(item?.id)
      };
    });
  }

  function qOpenReminder(req){
    if(!req||req.status==='closed'){
      if(typeof showToast==='function')showToast(qLang('Kapalı quotation için hatırlatma gönderilemez.','A reminder cannot be sent for a closed quotation.'));
      return false;
    }
    if(!qCanEditRequest(req)){qViewOnlyNotice(req);return false;}
    const items=qReminderItems(req),recipients=qReminderRecipients(req,items);
    if(!items.length||!recipients.length){
      if(typeof showToast==='function')showToast(qLang('Bu quotation içinde fiyatı beklenen üretici yok.','No manufacturer is waiting to quote in this request.'));
      return false;
    }
    const bridge=window.BLPrepareEmail?.openQuotationReminder;
    if(typeof bridge!=='function'){
      if(typeof showToast==='function')showToast(qLang('E-posta hazırlama altyapısı henüz hazır değil.','The e-mail preparation service is not ready yet.'));
      return false;
    }
    return bridge({rows:qReminderRows(req,items),recipients,requestId:req.id,count:items.length});
  }

  function qOpenRequestInCollection(req,line=null){
    const target=line||req?.items?.find(item=>item.id===qWorkspaceSelectedLineId)||req?.items?.[0];
    if(typeof switchTab==='function')switchTab('koleksiyon');
    setTimeout(()=>{
      const search=document.getElementById('kolSearch');
      if(search&&target){search.value=qNorm(target.modelCode||target.plmId||target.orderCode);search.dispatchEvent(new Event('input',{bubbles:true}));}
      else if(typeof renderKol==='function')renderKol();
    },0);
  }

  function qBindWorkspaceNav(nav,search,root){
    if(!nav)return;
    nav.addEventListener('dragstart',e=>{
      const item=e.target.closest('[data-quotation-id]');if(!item||item.draggable!==true)return;
      qDragId=item.dataset.quotationId;qDragMoved=false;item.classList.add('isDragging');item.setAttribute('aria-grabbed','true');
      if(e.dataTransfer){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',qDragId);}
    });
    nav.addEventListener('dragover',e=>{
      const item=e.target.closest('[data-quotation-id]');if(!item||!qDragId||item.dataset.quotationId===qDragId||item.draggable!==true)return;
      e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect='move';
      nav.querySelectorAll('.dropBefore,.dropAfter,.dropMerge').forEach(el=>el.classList.remove('dropBefore','dropAfter','dropMerge'));
      const rect=item.getBoundingClientRect(),ratio=(e.clientY-rect.top)/Math.max(1,rect.height);item.classList.add(ratio<0.22?'dropBefore':(ratio>0.78?'dropAfter':'dropMerge'));
    });
    nav.addEventListener('drop',async e=>{
      const item=e.target.closest('[data-quotation-id]');if(!item||!qDragId||item.dataset.quotationId===qDragId||item.draggable!==true)return;
      e.preventDefault();const dragId=qDragId,targetId=item.dataset.quotationId,merge=item.classList.contains('dropMerge'),placeAfter=item.classList.contains('dropAfter');
      qDragMoved=true;qDragId=null;qClearDragMarks(nav);const changed=merge?await qMergeRequest(dragId,targetId):qMoveRequest(dragId,targetId,placeAfter);
      qDragMoved=Boolean(changed);qRenderWorkspaceAll(search?.value||'');setTimeout(()=>{qDragMoved=false;},0);
    });
    nav.addEventListener('dragend',()=>{qClearDragMarks(nav);qDragId=null;setTimeout(()=>{qDragMoved=false;},0);});
    nav.addEventListener('click',e=>{
      const head=e.target.closest('[data-q-nav-group]');
      if(head){e.preventDefault();qToggleNavGroup(head.dataset.qNavGroup,head.getAttribute('aria-expanded')!=='true');qRenderNav(search?.value||'');nav.querySelector(`[data-q-nav-group="${CSS.escape(head.dataset.qNavGroup)}"]`)?.focus();return;}
      if(qDragMoved){e.preventDefault();return;}const btn=e.target.closest('[data-quotation-id]');if(!btn)return;
      qCommitActivePriceInput(qActiveRequest(),root);qActiveId=btn.dataset.quotationId;qWorkspaceSelectedLineId='';
      // Seçim listedeki hiçbir içeriği değiştirmez (yalnız vurgu): liste ve durum sekmeleri baştan
      // çizilmez (her talep için istatistik hesabı); yalnız ayrıntı çizilir.
      if(btn.isConnected&&nav.contains(btn)){nav.querySelectorAll('.quotationNavItem.isActive').forEach(item=>item.classList.remove('isActive'));btn.classList.add('isActive');qRenderDetail();}
      else qRenderWorkspaceAll(search?.value||'');
    });
  }

  function qRenderWorkspaceAll(query=''){
    if(!qWorkspaceMounted)return;

    qRenderNav(query);qRenderDetail();
  }
  /* Uzak değişiklik (başka kullanıcının fiyatı/onayı) açık Fiyat Masası'na
     yansır: refresh yalnız qState'i tazeliyordu, açık matris eski değeri
     gösteriyordu. Kullanıcı bir alanı düzenliyorsa veya bir panel açıksa çizim
     yazdığını ezmez; odak masadan çıkınca bir kez uygulanır. Görünmeyen masa
     çizilmez (sekmeye dönüşte mount zaten yeniden çizer). */
  let qOpenWorkspaceRefreshPending=false;
  const Q_DESK_PANELS='[data-pd-options-panel],[data-pd-columns-panel],[data-pd-import-panel],[data-pd-mfr-panel],[data-pd-round-panel]';
  const Q_DESK_SCROLLERS=['#quotationNav','.pdMatrixScroll','.quotationTableWrap'];
  // Masada görünen içeriğin imzası: liste + açık talebin satırları. Uzak yenileme
  // görünen hiçbir şeyi değiştirmediyse masa yeniden çizilmez.
  function qOpenWorkspaceSignature(){
    if(!qWorkspaceMounted||qWorkspaceMode!=='quotations')return '';
    const list=qVisibleRequests(qActiveSource,document.getElementById('quotationSearch')?.value||''),active=qLoad().requests.find(req=>req.id===qActiveId);
    return JSON.stringify([list.map(req=>[req.id,req.updatedAt,req.status,req.round]),active?[active.id,active.updatedAt,active.round,(active.manufacturers||[]).length,(active.models||[]).length,(active.items||[]).map(item=>[item.id,item.rev,item.price,item.approved,item.dropped])]:null]);
  }
  function qRefreshOpenWorkspace(before=null){
    if(!qWorkspaceMounted||qWorkspaceMode!=='quotations')return;
    const host=document.getElementById('quotationWorkspacePage'),detail=document.getElementById('quotationDetail');
    if(!host||!detail||host.offsetParent===null)return;
    if(before!=null&&before===qOpenWorkspaceSignature())return;
    const active=document.activeElement;
    const editing=Boolean(active&&host.contains(active)&&active.matches?.('input:not([type="search"]),textarea,select,[contenteditable="true"]'));
    const panelOpen=[...detail.querySelectorAll(Q_DESK_PANELS)].some(panel=>!panel.hidden);
    if(editing||panelOpen){
      // Matriste yazarken: yapı aynıysa değişen hücreler yerinde güncellenir (odak ve yazılan metin
      // korunur), liste de yenilenir; başlık özetleri ve sıralama odak tablodan çıkınca tam yenilemeyle tazelenir.
      const matrixHost=detail.querySelector?.('[data-pd-matrix]'),activeReq=qLoad().requests.find(req=>req.id===qActiveId);
      if(editing&&!panelOpen&&matrixHost&&matrixHost.contains(active)&&window.BLPricingDesk?.patchMatrix?.(matrixHost,activeReq)){
        const search=document.getElementById('quotationSearch');qRenderNav(search?.value||'');
      }
      if(qOpenWorkspaceRefreshPending)return;
      qOpenWorkspaceRefreshPending=true;
      host.addEventListener('focusout',()=>setTimeout(()=>{qOpenWorkspaceRefreshPending=false;qRefreshOpenWorkspace();},0),{once:true});
      return;
    }
    // Kaydırma (matris sanal penceresi dahil), seçili talep ve odak korunur.
    const requestId=qActiveId,focusedId=active&&host.contains(active)?active.dataset?.quotationId||'':'';
    const scrolls=Q_DESK_SCROLLERS.map(selector=>{const el=host.querySelector(selector);return el?{selector,top:el.scrollTop,left:el.scrollLeft}:null;}).filter(Boolean);
    qRenderWorkspaceAll(document.getElementById('quotationSearch')?.value||'');
    if(qActiveId!==requestId)return;
    scrolls.forEach(saved=>{const el=host.querySelector(saved.selector);if(!el)return;el.scrollTop=saved.top;el.scrollLeft=saved.left;el.dispatchEvent(new Event('scroll'));});
    if(focusedId)[...host.querySelectorAll('[data-quotation-id]')].find(el=>el.dataset.quotationId===focusedId)?.focus?.({preventScroll:true});
  }

  async function mountWorkspace(host,{source='collection',preserveContext=true}={}){
    if(!host)return false;
    await qReady;await qHydrateShared(true);qDetachLegacyCollectionDrops();
    document.getElementById('quotationModal')?.remove();
    qWorkspaceMounted=true;qWorkspaceMode='quotations';qActiveSource=source==='cp'?'cp':'collection';
    if(!preserveContext||!['active','waiting-approval','approved','closed','all'].includes(qStatusFilter))qStatusFilter='active';
    const candidates=qVisibleRequests(qActiveSource,'');if(!candidates.some(req=>req.id===qActiveId))qActiveId=candidates[0]?.id||null;
    host.innerHTML=`<div class="pricingWorkspaceShell quotationWorkspaceShell">
      <div class="quotationWorkspaceTopBar"><h1 title="${qEsc(qLang('Fiyat taleplerini, üretici tekliflerini ve onay kararlarını tek yerde yönet.','Manage pricing requests, supplier quotes and approval decisions in one place.'))}">${qEsc(qLang('Fiyat Teklifleri','Quotations'))}</h1>
      <div class="quotationStatusTabs pricingWorkspaceTabs" id="quotationStatusTabs" role="group">
        <button type="button" data-quotation-status-filter="active"><span>${qEsc(qLang('Devam Eden','In Progress'))}</span><b data-status-count>0</b></button>
        <button type="button" data-quotation-status-filter="waiting-approval"><span>${qEsc(qLang('Onay Bekleyen','Waiting Approval'))}</span><b data-status-count>0</b></button>
        <button type="button" data-quotation-status-filter="approved"><span>${qEsc(qLang('Onaylı','Approved'))}</span><b data-status-count>0</b></button>
        <button type="button" data-quotation-status-filter="closed"><span>${qEsc(qLang('Kapalı','Closed'))}</span><b data-status-count>0</b></button>
        <button type="button" data-quotation-status-filter="all"><span>${qEsc(qLang('Tümü','All'))}</span><b data-status-count>0</b></button>
      </div>
      <div class="pricingWorkspaceSearch"><input type="search" id="quotationSearch" placeholder="${qEsc(qLang('Model, üretici veya kayıt sahibi ara…','Search model, manufacturer or owner…'))}" autocomplete="off"><span id="quotationCount"></span></div>
      <div class="pricingWorkspaceHeaderActions"><button type="button" class="tbtn primary" data-q-new-pricing><svg class="ic"><use href="#i-copy-plus"/></svg>${qEsc(qLang('Yeni Fiyat Talebi','New Quotation'))}</button><button type="button" class="tbtn" data-q-open-collection-main><svg class="ic"><use href="#i-hanger"/></svg>${qEsc(qLang('Koleksiyonu Aç','Open Collection'))}</button><button type="button" class="tbtn" data-q-team title="${qEsc(qLang('Fiyat Masası ekibi: kimin kimin taleplerini görüp düzenleyebileceği (Moderatör yönetir).','Pricing Desk team: who can view and edit whose quotations (managed by the Moderator).'))}"><svg class="ic"><use href="#i-users-group"/></svg>${qEsc(qLang('Ekip Yetkisi','Team Access'))}</button>${qCanUseTrash()?`<button type="button" class="tbtn" data-q-trash title="${qEsc(qLang(`Silinen fiyat talepleri ${Q_TRASH_DAYS} gün burada kalır ve geri yüklenebilir.`,`Deleted quotation requests stay here for ${Q_TRASH_DAYS} days and can be restored.`))}"><svg class="ic"><use href="#i-trash"/></svg>${qEsc(qLang('Çöp Kutusu','Trash'))}</button>`:''}</div></div>
      <div class="pricingWorkspaceGrid"><aside class="pricingWorkspaceNav"><div class="pricingPaneTitle">${qEsc(qLang('Fiyat Talebi Grupları','Quotation Groups'))}</div><div class="verHistNav" id="quotationNav"></div></aside><main class="quotationDetail pricingWorkspaceMain" id="quotationDetail"></main></div>
    </div>`;
    const search=host.querySelector('#quotationSearch');
    host.addEventListener('pointerdown',event=>{const active=document.activeElement;if(active!==event.target&&active?.classList?.contains('quotationPriceInput'))qCommitActivePriceInput(qActiveRequest(),host);},true);
    let searchDetailTimer=null,searchDetailKey='';
    // Liste her tuşta; açık tablo (Matris/Liste) yalnız yazma durunca ve eşleşen model kümesi değiştiyse bir kez
    // çizilir: kayıt düzeyine uyan aramada ya da aynı sonuçta açık tablo/editör yerinde kalır.
    // Anahtar eşleşen SATIRLARI da kapsar: Liste görünümü satır bazında süzülür; aynı modelde farklı üretici
    // satırına geçen arama (ACME → SILKEN) model kümesini değiştirmese de tablo yeniden çizilmeli.
    const searchDetailKeyOf=()=>{const match=qSearchMatch(qActiveRequest(),search.value);return match?[...match.items].map(item=>`${qNorm(item.modelKey)}\u0001${qNorm(item.id)}`).sort().join('\u0000'):'';};
    search?.addEventListener('input',()=>qRenderNav(search.value));
    search?.addEventListener('input',()=>{
      if(searchDetailTimer)clearTimeout(searchDetailTimer);
      searchDetailTimer=setTimeout(()=>{searchDetailTimer=null;const key=searchDetailKeyOf();if(key===searchDetailKey)return;searchDetailKey=key;qRenderDetail();},180);
    });
    host.querySelector('#quotationStatusTabs')?.addEventListener('click',event=>{
      const button=event.target.closest('[data-quotation-status-filter]');if(!button)return;qCommitActivePriceInput(qActiveRequest(),host);
      qStatusFilter=button.dataset.quotationStatusFilter||'active';const list=qVisibleRequests(qActiveSource,search?.value||'');
      if(!list.some(req=>req.id===qActiveId))qActiveId=list[0]?.id||null;qWorkspaceSelectedLineId='';qRenderWorkspaceAll(search?.value||'');
    });
    qBindWorkspaceNav(host.querySelector('#quotationNav'),search,host);
    host.querySelector('[data-q-new-pricing]')?.addEventListener('click',()=>openSendToPricing({rows:null,count:window.BLCollection?.selectedIds?.().length||0}));
    host.querySelector('[data-q-open-collection-main]')?.addEventListener('click',()=>{if(typeof switchTab==='function')switchTab('koleksiyon');});
    host.querySelector('[data-q-team]')?.addEventListener('click',()=>qOpenTeamAccessModal());
    host.querySelector('[data-q-trash]')?.addEventListener('click',()=>qOpenQuotationTrash());
    qRenderWorkspaceAll('');return true;
  }

  async function openWorkspaceFromCollection(rows=null){
    await qReady;await qHydrateShared(true);const selected=Array.isArray(rows)&&rows.length?rows:(window.BLCollection?.selectedRows?.()||[]),engine=qPricingEngine();
    if(selected.length&&engine?.lineMatchesRow){
      const hit=qLoad().requests.filter(req=>req.source==='collection').sort((a,b)=>String(b.updatedAt||b.createdAt).localeCompare(String(a.updatedAt||a.createdAt))).find(req=>(req.items||[]).some(item=>selected.some(row=>engine.lineMatchesRow(item,row))));
      if(hit)qActiveId=hit.id;
    }
    qStatusFilter='active';if(typeof switchTab==='function')switchTab('quotations');return true;
  }

  /* Prepare E-Mail (mevcut quotation): kayıttaki modeller için sıfırdan fiyat
     talebi e-postası hazırlar. Önce alıcı kitlesi sorulur (mevcut üreticiler ya
     da yeni üretici), ardından Send to Pricing penceresi bu talebe bağlı açılır:
     yeni quotation kaydı açılmaz; seçilen ve talepte olmayan üretici aynı talebe
     boş fiyat satırlarıyla eklenir, taslaklar "Taslak E-Postayı Yeniden Aç"a bağlanır. */
  function qPrepareEmailManufacturers(req){
    const active=new Set((req?.items||[]).filter(item=>!qItemDropped(req,item)).map(item=>qMfrKey(item.manufacturer)));
    return [...new Map((req?.manufacturers||[]).filter(m=>active.has(qMfrKey(m.name))).map(m=>[qMfrKey(m.name),qNorm(m.name)])).values()].filter(Boolean);
  }
  function qPrepareEmailState(req){
    if(!req||req.source!=='collection')return {ok:false,reason:qLang('E-posta hazırlama yalnız Koleksiyon quotation kayıtlarında kullanılabilir.','E-mail preparation is available only for Collection quotations.')};
    if(req.status==='closed')return {ok:false,reason:qLang('Kapalı quotation için e-posta hazırlanamaz; önce durumu Devam ediyor yap.','An e-mail cannot be prepared for a closed quotation; set it to In progress first.')};
    if(!qCanEditRequest(req))return {ok:false,reason:qLang('Bu quotation için düzenleme yetkin yok.','You do not have editing permission for this quotation.')};
    return {ok:true,reason:qLang('Bu quotation kaydı için sıfırdan fiyat talebi e-postası hazırla','Prepare a new pricing request e-mail for this quotation')};
  }
  function qOpenPrepareEmail(req){
    const state=qPrepareEmailState(req);
    if(!state.ok){if(typeof showToast==='function')showToast(state.reason);return false;}
    const rows=qCollectionRowsForRequest(req),models=qModelCount(req),existing=qPrepareEmailManufacturers(req);
    // Taslak sonrası "Fiyatlamada" işareti Koleksiyon çalışma alanına yazılır; başka
    // sahibin satırlarına buradan yazılmaz.
    const workspaceRows=typeof kolRows!=='undefined'&&Array.isArray(kolRows)?new Set(kolRows):null;
    if(!rows.length||!workspaceRows||rows.some(row=>!workspaceRows.has(row))){
      if(typeof showToast==='function')showToast(qLang('Bu quotation’ın modelleri açık Koleksiyon çalışma alanında bulunamadı. Önce kaydı Koleksiyonda açın.','This quotation’s models are not in the open Collection workspace. Open the record in Collection first.'));
      return false;
    }
    document.getElementById('quotationPrepareEmailModal')?.remove();
    const overlay=document.createElement('div');overlay.id='quotationPrepareEmailModal';overlay.className='warnOverlay quotationAccessOverlay';overlay.dataset.uiMigrated='commercial';
    const option=(value,title,text,checked,disabled=false)=>`<label class="quotationPrepareChoice${disabled?' isDisabled':''}"><input type="radio" name="quotationPrepareAudience" value="${value}" ${checked?'checked':''} ${disabled?'disabled':''}><span><strong>${qEsc(title)}</strong><small>${qEsc(text)}</small></span></label>`;
    const partial=rows.length<models?qLang(` · ${rows.length}/${models} model Koleksiyonda bulundu`,` · ${rows.length}/${models} models found in Collection`):'';
    overlay.innerHTML=`<div class="modalCard quotationAccessCard quotationPrepareCard" role="dialog" aria-modal="true" aria-labelledby="quotationPrepareTitle">
      <div class="verHistTop"><div><h2 id="quotationPrepareTitle">${qEsc(qLang('E-Posta Hazırla','Prepare E-Mail'))}</h2><p class="verHistSub">${qEsc(qRequestTitle(req)+' · '+qLang(`${rows.length} model`,`${rows.length} models`)+partial)}</p></div><button type="button" class="verHistClose" data-prepare-close aria-label="${qEsc(qLang('Kapat','Close'))}">×</button></div>
      <div class="quotationPrepareChoices" role="radiogroup" aria-label="${qEsc(qLang('E-posta kime hazırlanacak?','Who is the e-mail for?'))}">
        ${option('existing',qLang('Mevcut üreticilere','To existing manufacturers'),existing.length?qLang(`${existing.length} üretici seçili gelir: ${existing.join(', ')}`,`${existing.length} manufacturer(s) preselected: ${existing.join(', ')}`):qLang('Bu quotation’da aktif üretici yok.','This quotation has no active manufacturer.'),existing.length>0,!existing.length)}
        ${option('new',qLang('Yeni üreticiye','To a new manufacturer'),qLang('Üreticiyi Send to Pricing penceresinde seç; bu quotation’a boş fiyat satırlarıyla eklenir.','Pick the manufacturer in Send to Pricing; it is added to this quotation with empty price cells.'),!existing.length)}
      </div>
      <div class="verHistFoot"><button type="button" class="tbtn" data-prepare-close>${qEsc(qLang('Vazgeç','Cancel'))}</button><span style="flex:1"></span><button type="button" class="tbtn primary" data-prepare-continue>${qEsc(qLang('Devam','Continue'))}</button></div>
    </div>`;
    document.body.appendChild(overlay);
    let releaseKeyboard=()=>{};
    const close=()=>{releaseKeyboard();overlay.remove();};
    releaseKeyboard=window.BLUI?.bindDialogKeyboard(overlay,{onEscape:close})||(()=>{});
    overlay.querySelectorAll('[data-prepare-close]').forEach(button=>button.addEventListener('click',close));
    overlay.addEventListener('click',event=>{if(event.target===overlay)close();});
    overlay.querySelector('[data-prepare-continue]').addEventListener('click',()=>{
      const audience=overlay.querySelector('input[name="quotationPrepareAudience"]:checked')?.value||'new';close();
      // Ön seçim Koleksiyon üretici listesiyle eşleşir; talepteki ama listede olmayan
      // üretici (Fiyat Masası'nda elle eklenmiş) Hatırlatma akışındaki gibi listeye alınır.
      if(audience==='existing'&&typeof kolManufacturers!=='undefined'&&Array.isArray(kolManufacturers)){
        existing.forEach(name=>{
          if(kolManufacturers.some(m=>m&&qMfrKey(m.name)===qMfrKey(name)))return;
          const listed=(req.manufacturers||[]).find(m=>qMfrKey(m.name)===qMfrKey(name));
          kolManufacturers.push({name,email:qNorm(listed?.email)||(typeof prepareEmailLookupEmail==='function'?prepareEmailLookupEmail(name):'')});
        });
      }
      void openSendToPricing({rows,existingRequestId:req.id,btnId:'quotationPrepareEmailVirtualBtn',preselect:audience==='existing'?existing:[],
        subtitle:audience==='existing'?qLang(`Mevcut quotation için ${existing.length} üreticiye yeni fiyat talebi e-postası · yeni quotation kaydı açılmaz`,`New pricing request e-mail to ${existing.length} existing manufacturer(s) · no new quotation is created`):qLang('Yeni üreticiyi seç · üretici bu quotation’a eklenir, yeni quotation kaydı açılmaz','Pick the new manufacturer · it is added to this quotation, no new quotation is created')});
    });
    setTimeout(()=>overlay.querySelector('input[name="quotationPrepareAudience"]:checked')?.focus(),0);
    return true;
  }
  /* Send to Pricing onayında (mevcut talep modu) seçilen üreticileri talebe ekler. */
  async function qAttachManufacturersToRequest(requestId,manufacturers){
    const req=qLoad().requests.find(item=>item.id===requestId);
    if(!req||!qCanEditRequest(req)){if(req)qViewOnlyNotice(req);return null;}
    for(const m of Array.isArray(manufacturers)?manufacturers:[]){
      if(!qNorm(m?.name))continue;
      if(!qAddManufacturerLines(req,{name:m.name,email:m.email}))return null;
    }
    if(qWorkspaceMounted){const search=document.getElementById('quotationSearch');qRenderWorkspaceAll(search?.value||'');}
    return req;
  }
  async function openSendToPricing(ctx={}){
    const selected=Array.isArray(ctx.rows)?ctx.rows:(window.BLCollection?.selectedRows?.()||[]);
    if(!selected.length){
      if(typeof showToast==='function')showToast(qLang('Önce Collection ekranından en az bir model seç.','Select at least one model in Collection first.'));
      if(typeof switchTab==='function')switchTab('koleksiyon');return false;
    }
    const preflight=window.BLCollection?.pricingPreflight
      ? await window.BLCollection.pricingPreflight(selected)
      : {proceed:true};
    if(!preflight?.proceed)return false;
    if(typeof renderKolMfrModal!=='function')return false;
    renderKolMfrModal({rows:Array.isArray(ctx.rows)?ctx.rows:null,count:selected.length,btnId:ctx.btnId||'kolSendPricingBtn',persist:ctx.persist!==false,defaultTopicKind:'pricing',pricingTaskV2:true,...(Array.isArray(ctx.preselect)?{preselect:ctx.preselect}:{}),...(ctx.existingRequestId?{existingRequestId:String(ctx.existingRequestId)}:{}),title:'Send to Pricing',subtitle:ctx.subtitle||qLang('Seçili modeller için üreticilerden fiyat talebi oluştur.','Create pricing requests for the selected models and manufacturers.')});
    return true;
  }

  setTimeout(qDetachLegacyCollectionDrops,0);
  document.getElementById('kolQuotationsBtn')?.addEventListener('click',()=>openWorkspaceFromCollection());
  document.getElementById('cpQuotationsBtn')?.addEventListener('click',()=>openModal('cp'));


  /* ===================== FİYAT GEÇMİŞİ =====================
     Seçili modellerin bugüne kadar ALDIĞI fiyatları tek tabloda toplar.
     Veri zaten burada: her Send to Pricing talebi model + üretici + fiyat + o günkü
     hedef + onay durumu + tarih ile saklanıyor. Bu ekran yeni veri üretmez, yalnızca
     mevcut kayıtları okur — hiçbir satır değiştirilmez.
     Kullanıcı kararı: yalnız GEÇERLİ fiyatlar gösterilir; drop edilmiş satırlar ve
     henüz fiyat girilmemiş talep satırları listelenmez. */
  // Number(null) ve Number('') sıfır döndürür; Number.isFinite(0) da doğrudur. Bu yüzden
  // adet boş olduğunda yedek değere düşülmeden 0 yazılıyordu. Bu yardımcı boş/geçersiz
  // değeri açıkça "yok" sayar.
  function qNumOrNull(value){
    if(value==null) return null;
    if(typeof value==='string'&&!value.trim()) return null;
    const n=Number(value);
    return Number.isFinite(n)?n:null;
  }
  function qhEsc(v){ return String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function qhSafeImageSrc(value){
    const src=String(value==null?'':value).trim();
    if(!src) return '';
    if(/^(?:data:image\/(?:png|jpe?g|gif|webp);base64,|blob:|https?:\/\/|\/)/i.test(src)) return qhEsc(src);
    return '';
  }
  function qhEn(){ return typeof appLang!=='undefined' && appLang==='en'; }
  // PRICING HISTORY MODEL KİMLİĞİ.
  //
  // Koleksiyon satırının PLM ID, Model Adı, Category, Season vb. alanları kullanıcı
  // tarafından revize edilebilir. Fiyat geçmişini bu değişken alanlarla bağlamak,
  // model kartı düzenlendiği anda geçmişin görünmez olmasına neden oluyordu.
  //
  // Yeni öncelik:
  //   1) Koleksiyon satırının değişmeyen rowId / `kol:<rowId>` modelKey kimliği,
  //   2) Eski quotation kayıtları için PLM ID + Model Adı geriye uyumluluğu.
  //
  // Böylece bir modelin bilgileri güncellense de quotation fiyatları aynı model
  // kartına bağlı kalır. Duplicate Model yeni bir rowId aldığı için eski modelin
  // fiyat geçmişini devralmaz.
  function qhModelKeys(row){
    if(!row) return [];
    const plm=qNorm(row.plmId||row['PLM ID']).toLocaleLowerCase('tr-TR');
    const model=qNorm(row.modelKod||row['Model Name']).toLocaleLowerCase('tr-TR');
    const keys=[];
    if(plm||model) keys.push(plm+'\u0000'+model);
    return keys;
  }
  function qhItemKey(item){
    return qNorm(item?.plmId).toLocaleLowerCase('tr-TR')+'\u0000'+qNorm(item?.modelCode).toLocaleLowerCase('tr-TR');
  }
  function qhStableRowKeys(row){
    const rawId=qNorm(row?.id);
    if(!rawId)return [];
    return [`row:${rawId}`,`model:kol:${rawId}`];
  }
  function qhStableItemKeys(req,item){
    if(req?.source!=='collection')return [];
    const keys=[];
    const rowId=qNorm(item?.rowId);
    const modelKey=qNorm(item?.modelKey);
    if(rowId)keys.push(`row:${rowId}`);
    if(modelKey&&modelKey.startsWith('kol:'))keys.push(`model:${modelKey}`);
    return keys;
  }
  function qhRowMeta(row){
    const rawQty=row?.quantity!=null?row.quantity:row?.['Order Quantity'];
    const quantity=qMoneyNumber(rawQty);
    const stableKeys=qhStableRowKeys(row);
    const legacyKey=qhModelKeys(row)[0]||'';
    return {
      identityKey:stableKeys[0]||(`legacy:${legacyKey}`),
      stableKeys,legacyKey,
      row,
      model:qNorm(row?.modelKod||row?.['Model Name']),
      plmId:qNorm(row?.plmId||row?.['PLM ID']),
      picture:qNorm(row?.img||row?.Picture||row?.picture)||(qNorm(row?.imgRef)?`/api/collection-images/${encodeURIComponent(qNorm(row.imgRef))}`:''),
      colourCode:qNorm(row?.colourCode||row?.['C.Code']||row?.['Colour Code']),
      season:qNorm(row?.season||row?.['Season']),
      inStoreMonth:qNorm(row?.inStoreMonth||row?.['In Store Month']||row?.['In-Store (Model Budget)']||row?.inStore),
      category:qNorm(row?.urunTipi||row?.['Category']||row?.category),
      quantity:Number.isFinite(quantity)?quantity:null,
    };
  }
  function qhSelectionIndex(rows){
    const stable=new Map(),legacy=new Map(),all=[];
    (Array.isArray(rows)?rows:[]).forEach(row=>{
      const meta=qhRowMeta(row);
      all.push(meta);
      meta.stableKeys.forEach(key=>stable.set(key,meta));
      if(meta.legacyKey){
        // Aynı PLM + Model çifti birden fazla seçili satırda varsa eski kayıt için
        // tahmini eşleştirme yapma. Stable row kimliği olan yeni kayıtlar etkilenmez.
        legacy.set(meta.legacyKey,legacy.has(meta.legacyKey)?null:meta);
      }
    });
    return {stable,legacy,all};
  }
  function qhStableMatchValid(req,item,meta){
    const rowOwner=qNorm(meta?.row?._collectionOwnerId)||qCurrentUserId();
    if(qNorm(req?.ownerId)!==qNorm(rowOwner))return false;
    return qIdentityCompatible(item,{plmId:meta?.plmId,modelCode:meta?.model});
  }
  function qhSelectedMeta(req,item,index){
    const stableKeys=qhStableItemKeys(req,item);
    for(const key of stableKeys){
      const meta=index.stable.get(key);
      // rowId kullanıcı başına ve yeniden import sonrası tekrar kullanılabilir;
      // başka sahibin ya da artık başka modele ait eski bir kalemi bu satıra bağlama.
      if(meta&&qhStableMatchValid(req,item,meta))return meta;
    }
    // Stable Koleksiyon kimliği bulunan bir quotation satırını PLM + Model
    // benzerliğiyle başka bir satıra bağlama. Bu özellikle Duplicate Model'in
    // kaynak modelin fiyat geçmişini devralmasını engeller. Legacy fallback yalnız
    // rowId/modelKey taşımayan eski kayıtlar içindir.
    if(stableKeys.length)return null;
    return index.legacy.get(qhItemKey(item))||null;
  }
  function qhCollect(rows){
    const index=qhSelectionIndex(rows),out=[];
    if(!index.all.length) return out;
    // Quotation'ın `closed` olması yalnız Quotations penceresindeki takip
    // filtresidir. Pricing History bütün aktif ve kapalı kayıtları birlikte okur.
    qLoad().requests.forEach(req=>{
      (req.items||[]).forEach(item=>{
        if(item.dropped) return;
        if(!qValidPrice(item.price)) return;
        const meta=qhSelectedMeta(req,item,index);
        if(!meta) return;
        const delta=qTargetDelta(item.targetPrice,item.price);
        out.push({
          // Ekrandaki model başlığı güncel Koleksiyon kartından gelir; fiyat,
          // üretici, hedef ve tarih quotation kaydının tarihsel değerleridir.
          identityKey:meta.identityKey||(`legacy:${qhItemKey(item)}`),
          // v5.96: Fiyat Geçmişi bir GÖRÜNÜMDÜR — her satır bir quotation
          // kaleminden türer. Kalemin kimliğini taşımak, buradaki düzenleme ve
          // silmenin doğrudan o kayda uygulanmasını sağlar; böylece Quotations
          // ekranı ayrıca güncellenmez, aynı kaydı okuduğu için kendiliğinden
          // aynı sonucu gösterir.
          requestId:req.id, itemId:item.id,
          collectionRow:meta.row,
          model:meta.model||qNorm(item.modelCode)||qNorm(item.plmId)||'—',
          plmId:meta.plmId||qNorm(item.plmId),
          picture:meta.picture||qNorm(item.picture)||'',
          colourCode:meta.colourCode||qNorm(item.colourCode)||'',
          season:meta.season||qNorm(item.season)||'',
          inStoreMonth:meta.inStoreMonth||qNorm(item.inStoreMonth)||'',
          category:qItemCategory(req,item)||meta.category||'',
          quantity:qNumOrNull(meta.quantity)??qNumOrNull(item.quantity),
          manufacturer:qNorm(item.manufacturer),
          email:qNorm(item.manufacturerEmail),
          createdAt:req.createdAt||req.updatedAt||'',
          price:qMoneyNumber(item.price),
          target:qMoneyNumber(item.targetPrice),
          deltaPct:delta?delta.percent:null,
          deltaText:delta?delta.text:'—',
          meetsTarget:delta?delta.meetsTarget:null,
          approved:!!item.approved,
          capacityConfirmed:!!req.capacityConfirmed,
          source:req.source==='cp'?'CP':(qhEn()?'Collection':'Koleksiyon'),
        });
      });
    });
    return out;
  }

  const QH_SORTS={
    model:(a,b)=>a.model.localeCompare(b.model,'tr-TR',{numeric:true,sensitivity:'base'}),
    manufacturer:(a,b)=>a.manufacturer.localeCompare(b.manufacturer,'tr-TR',{sensitivity:'base'}),
    date:(a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)),
    price:(a,b)=>(a.price||0)-(b.price||0),
    target:(a,b)=>(a.target||0)-(b.target||0),
    delta:(a,b)=>((a.deltaPct==null?Infinity:a.deltaPct)-(b.deltaPct==null?Infinity:b.deltaPct)),
  };
  function qhFmtDate(iso){
    if(!iso) return '—';
    const d=new Date(iso);
    if(isNaN(d)) return '—';
    return d.toLocaleDateString(qhEn()?'en-GB':'tr-TR');
  }
  function qhMoney(n){
    return Number.isFinite(n)?n.toLocaleString(qhEn()?'en-GB':'tr-TR',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
  }
  // Model bazlı özet: HER MODEL TEK SATIR, sütunlar üreticiler.
  // Bir üretici aynı modele zaman içinde birden çok fiyat vermiş olabilir; hücrede EN SON
  // geçerli teklif gösterilir (güncel duruşu yansıtan fiyat odur), kaç teklif olduğu da
  // hücrede belirtilir. Hedef fiyat da en son talepten alınır.
  /* FİYAT GEÇMİŞİNDE DÜZENLEME / SİLME (v5.96)

     Fiyat Geçmişi ayrı bir veri kümesi değil, quotation kalemleri üzerinden
     kurulan bir görünümdür. Bu yüzden burada yapılan değişiklik doğrudan
     quotation kaydına yazılır — Quotations ekranı aynı kaydı okuduğu için
     ayrıca senkronize edilmesine gerek kalmaz, tek kaynak korunur.

     Silme, kalemi kayıttan ÇIKARMAZ; `dropped` olarak işaretler. Kalemin
     kendisini silmek, o kaleme bağlı onay/kapasite bilgisini ve teklif
     satırının varlığını da yok ederdi; `dropped` hem Fiyat Geçmişi'nden hem
     Quotations listesinden düşürür ama kaydın izini bırakır. */
  function qhFindItem(requestId,itemId){
    const request=qLoad().requests.find(item=>item.id===requestId);
    if(!request)return null;
    const item=(request.items||[]).find(entry=>entry.id===itemId);
    return item?{request,item}:null;
  }
  async function qhUpdatePrice(requestId,itemId,rawPrice){
    const found=qhFindItem(requestId,itemId);
    if(!found)return {ok:false,reason:'missing'};
    const price=qMoneyNumber(rawPrice);
    if(!qValidPrice(price))return {ok:false,reason:'invalid'};
    if(qMoneyNumber(found.item.price)===price)return {ok:false,reason:'unchanged'};
    found.item.price=price;
    found.request.updatedAt=new Date().toISOString();
    qSave(found.request);
    // Koleksiyon'daki fiyat haritası ve Best Price da güncellenmeli; aksi halde
    // revize yalnız Quotations ekranında görünürdü (v5.99).
    qWritePriceToCollection(found.request,found.item);
    qRefreshCollection();
    return {ok:true,price};
  }
  async function qhDropItem(requestId,itemId){
    const found=qhFindItem(requestId,itemId);
    if(!found)return {ok:false,reason:'missing'};
    found.item.dropped=true;
    found.request.updatedAt=new Date().toISOString();
    qSave(found.request);
    // Düşülen fiyat Koleksiyon'dan da çıkmalı (Best Price ve üretici bilgisi).
    qWritePriceToCollection(found.request,found.item);
    qRefreshCollection();
    return {ok:true};
  }

  function qhPivot(data){
    const models=new Map(); const mfrs=new Set();
    data.forEach(r=>{
      mfrs.add(r.manufacturer);
      const key=r.identityKey||r.plmId+'\u0000'+r.model;
      let m=models.get(key);
      if(!m){ m={key,model:r.model,plmId:r.plmId,picture:r.picture,colourCode:r.colourCode||'',season:r.season,inStoreMonth:r.inStoreMonth,category:r.category,quantity:r.quantity,target:r.target,targetAt:r.createdAt,cells:new Map()}; models.set(key,m); }
      if(!m.picture&&r.picture)m.picture=r.picture;
      if(!m.season&&r.season)m.season=r.season;
      if(!m.inStoreMonth&&r.inStoreMonth)m.inStoreMonth=r.inStoreMonth;
      if(!m.category&&r.category)m.category=r.category;
      if(!Number.isFinite(m.quantity)&&Number.isFinite(r.quantity))m.quantity=r.quantity;
      if(String(r.createdAt)>String(m.targetAt||'')){m.target=r.target;m.targetAt=r.createdAt;if(r.picture)m.picture=r.picture;if(r.season)m.season=r.season;if(r.inStoreMonth)m.inStoreMonth=r.inStoreMonth;if(r.category)m.category=r.category;if(Number.isFinite(r.quantity))m.quantity=r.quantity;}
      const prev=m.cells.get(r.manufacturer),count=(prev?.count||0)+1;
      if(!prev||String(r.createdAt)>=String(prev.createdAt))m.cells.set(r.manufacturer,{price:r.price,deltaPct:r.deltaPct,deltaText:r.deltaText,meetsTarget:r.meetsTarget,approved:r.approved,capacityConfirmed:r.capacityConfirmed,createdAt:r.createdAt,count,requestId:r.requestId,itemId:r.itemId,manufacturer:r.manufacturer});
      else prev.count=count;
    });
    const sorted=[...mfrs].sort((a,b)=>a.localeCompare(b,'tr-TR',{sensitivity:'base'}));
    return {models:[...models.values()],manufacturers:qhApplyMfrOrder(sorted)};
  }

  /* ===================================================================
     v6.35 — ÜRETİCİ BAZLI GÖRÜNÜMDE SÜTUN SIRASI
     Üretici sütunları alfabetik sabitti. Kullanıcı başlıkları sürükleyerek
     kendi sırasını kurabiliyor; sıra kullanıcı tercihi olarak saklanıyor.
     Saklanan liste yalnız bir SIRA İPUCUdur: kaydedilmiş sırada olmayan üretici
     (yeni gelen) alfabetik konumunu koruyarak sona eklenir, listeden düşen
     üretici sessizce yok sayılır. Böylece kayıtlı sıra veriyi asla filtrelemez.
     =================================================================== */
  const QH_MFR_ORDER_KEY='lcw.priceHistory.mfrOrder.v1';
  function qhLoadMfrOrder(){
    try{ const raw=JSON.parse(BLStorage.getItem(QH_MFR_ORDER_KEY)||'[]'); return Array.isArray(raw)?raw.map(v=>String(v)):[]; }
    catch(e){ return []; }
  }
  function qhSaveMfrOrder(list){
    try{ BLStorage.setItem(QH_MFR_ORDER_KEY,JSON.stringify((Array.isArray(list)?list:[]).map(String).slice(0,200))); }catch(e){}
  }
  function qhApplyMfrOrder(manufacturers){
    const saved=qhLoadMfrOrder();
    if(!saved.length)return [...manufacturers];
    const known=new Set(manufacturers);
    const ordered=saved.filter(name=>known.has(name));
    const seen=new Set(ordered);
    manufacturers.forEach(name=>{ if(!seen.has(name))ordered.push(name); });
    return ordered;
  }
  function qhDownload(blob,name){
    if(window.BLExcelExportSize&&window.BLExcelExportSize.isWorkbookName(name)){window.BLExcelExportSize.deliver(blob,name);return;}
    const url=URL.createObjectURL(blob),a=document.createElement('a');
    a.href=url; a.download=name; document.body.appendChild(a); a.click();
    setTimeout(()=>{ try{a.remove(); URL.revokeObjectURL(url);}catch(e){} },0);
  }
  // MODEL BAZLI FİYAT SIRALAMASI.
  //
  // Bir modelin satırındaki üretici fiyatları arasında en ucuz üç FARKLI fiyat
  // altın / gümüş / bronz olarak işaretlenir. Eşit fiyatlar aynı basamağı paylaşır
  // (iki üretici aynı en iyi fiyatı verdiyse ikisi de altındır) ve bir sonraki
  // farklı fiyat üçüncü değil, ikinci sıraya geçer — kullanıcı "en iyi ikinci
  // fiyat" derken değeri kastediyor, satır sayısını değil.
  //
  // Onaylanmış (confirmed) fiyatın yeşili bu boyamanın ÜSTÜNDEDİR: onay bir sonuç,
  // madalya ise bir kıyaslamadır ve onayın görünürlüğü kaybolmamalı.
  function qhPriceRanks(model,mfrs){
    const prices=[];
    mfrs.forEach(name=>{
      const cell=model.cells.get(name);
      if(cell&&Number.isFinite(cell.price)) prices.push(cell.price);
    });
    const distinct=[...new Set(prices)].sort((a,b)=>a-b).slice(0,3);
    const rankOf=new Map(distinct.map((price,i)=>[price,i+1]));
    return price=>(Number.isFinite(price)?(rankOf.get(price)||0):0);
  }

  function qhOrderedOffers(model,mfrs){
    return mfrs.map(manufacturer=>{
      const cell=model.cells.get(manufacturer);
      return cell&&Number.isFinite(cell.price)?{...cell,manufacturer}:null;
    }).filter(Boolean).sort((a,b)=>a.price-b.price||a.manufacturer.localeCompare(b.manufacturer,'tr-TR',{numeric:true,sensitivity:'base'}));
  }

  function qhCapacityMarkup(cell){
    if(!cell?.capacityConfirmed)return '';
    const title=qhEn()?'Capacity Confirmed':'Kapasite teyit edildi';
    return `<span class="qhCapacityTick" title="${qhEsc(title)}" aria-label="${qhEsc(title)}">✓</span>`;
  }

  function qhBindImagePreviews(modal){
    modal.querySelectorAll('.qhModelImage').forEach(img=>{
      if(img.dataset.previewBound==='1'||img.dataset.detailPreviewBound==='1')return;
      img.dataset.previewBound='1';
      window.BLImageRuntime?.observe?.(img);
      img.addEventListener('mouseenter',event=>{if(window.BLImageRuntime?.scheduleHover)window.BLImageRuntime.scheduleHover(img,event);else if(typeof kolShowImgPopup==='function')kolShowImgPopup(img.currentSrc||img.src,event);});
      img.addEventListener('mousemove',event=>{const popup=document.getElementById('kolImgPopup');if(popup&&typeof kolPositionPopup==='function')kolPositionPopup(popup,event);});
      img.addEventListener('mouseleave',()=>{if(typeof kolHideImgPopup==='function')kolHideImgPopup();});
    });
  }

  async function qhExportExcel(models,mfrs,viewMode='matrix'){
    const en=qhEn();
    if(window.BLPerf) await window.BLPerf.ensureLibrary('exceljs');
    if(typeof ExcelJS==='undefined'){if(typeof showToast==='function')showToast(en?'The Excel engine could not be loaded.':'Excel motoru yüklenemedi.');return;}
    const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet(en?'Pricing History':'Fiyat Gecmisi');
    const APPROVED_FILL={type:'pattern',pattern:'solid',fgColor:{argb:'FFE7F6EC'}};
    const RANK_FILLS=[
      {type:'pattern',pattern:'solid',fgColor:{argb:'FFFBF0D0'}},
      {type:'pattern',pattern:'solid',fgColor:{argb:'FFECEEF1'}},
      {type:'pattern',pattern:'solid',fgColor:{argb:'FFF6E6D8'}},
    ];
    if(viewMode==='ranked'){
      const maxRank=Math.max(0,...models.map(m=>qhOrderedOffers(m,mfrs).length));
      const head=[en?'Picture':'Görsel',en?'Season':'Sezon',en?'Model Budget Month':'Model Bütçe Ayı',en?'Category':'Kategori',en?'Model Name':'Model Adı',en?'Quantity':'Adet','PLM ID',en?'Target':'Hedef',...Array.from({length:maxRank},(_,i)=>`${i+1}.`)];
      ws.addRow(head);
      models.forEach(m=>{
        const offers=qhOrderedOffers(m,mfrs);
        const row=[m.picture?(en?'Available':'Var'):'',m.season,m.inStoreMonth,m.category,m.model,Number.isFinite(m.quantity)?m.quantity:null,m.plmId,Number.isFinite(m.target)?m.target:null];
        offers.forEach(c=>row.push(`${qhMoney(c.price)} · ${c.manufacturer}`));
        while(row.length<head.length)row.push('');
        const added=ws.addRow(row);
        offers.forEach((cell,i)=>{
          const fill=cell.approved?APPROVED_FILL:(i<3?RANK_FILLS[i]:null);
          if(fill)added.getCell(9+i).fill=fill;
        });
      });
      ws.columns.forEach((col,i)=>{col.width=i===0?11:(i===4?28:(i===3?22:(i===2?18:(i>=8?24:14))));if(i===5)col.numFmt='#,##0';if(i===7)col.numFmt='"$"#,##0.00';});
    }else{
      const head=[en?'Picture':'Görsel',en?'Season':'Sezon',en?'Model Budget Month':'Model Bütçe Ayı',en?'Category':'Kategori',en?'Model Name':'Model Adı',en?'Quantity':'Adet','PLM ID',en?'Target':'Hedef'];
      mfrs.forEach(m=>{head.push(m,`${m} %`);});ws.addRow(head);
      const MFR_FIRST_COL=9;
      models.forEach(m=>{const row=[m.picture? (en?'Available':'Var'):'',m.season,m.inStoreMonth,m.category,m.model,Number.isFinite(m.quantity)?m.quantity:null,m.plmId,Number.isFinite(m.target)?m.target:null];mfrs.forEach(name=>{const c=m.cells.get(name);row.push(c&&Number.isFinite(c.price)?c.price:null);row.push(c&&c.deltaPct!=null?c.deltaPct/100:null);});
        const added=ws.addRow(row);
        const rankFor=qhPriceRanks(m,mfrs);
        mfrs.forEach((name,i)=>{
          const cell=m.cells.get(name);
          if(!cell)return;
          const rank=rankFor(cell.price);
          const fill=cell.approved?APPROVED_FILL:(rank?RANK_FILLS[rank-1]:null);
          if(!fill)return;
          const priceCol=MFR_FIRST_COL+i*2;
          added.getCell(priceCol).fill=fill;
          added.getCell(priceCol+1).fill=fill;
        });
      });
      ws.columns.forEach((col,i)=>{col.width=i===0?11:(i===4?28:(i===3?22:(i===2?18:14)));if(i===5)col.numFmt='#,##0';if(i===7||(i>=8&&(i-8)%2===0))col.numFmt='#,##0.00';if(i>=8&&(i-8)%2===1)col.numFmt='+0.0%;-0.0%;0%';});
    }
    ws.getRow(1).font={bold:true};ws.getRow(1).alignment={vertical:'middle',wrapText:true};
    ws.views=[{state:'frozen',xSplit:5,ySplit:1}];
    const buf=await wb.xlsx.writeBuffer(),stamp=new Date().toISOString().slice(0,10);
    qhDownload(new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),`${en?'Pricing_History':'Fiyat_Gecmisi'}_${viewMode==='ranked'?(en?'Price_Order':'Fiyat_Sirasi'):(en?'Manufacturer':'Uretici')}_${stamp}.xlsx`);
  }

  async function openPriceHistory(rows){
    await qReady;
    await qHydrateShared(true);
    const en=qhEn();
    const data=qhCollect(rows);
    const pivot0=qhPivot(data), models=pivot0.models, manufacturers=pivot0.manufacturers;
    document.getElementById('_priceHistoryModal')?.remove();
    const modal=document.createElement('div');
    modal.id='_priceHistoryModal'; modal.className='warnOverlay';modal.dataset.uiMigrated='commercial';
    modal.innerHTML=`<div class="modalCard qhCard" role="dialog" aria-modal="true" aria-labelledby="qhTitle">
      <div class="verHistTop">
        <div>
          <h2 id="qhTitle">${qhEsc(en?'Pricing history':'Fiyat geçmişi')}</h2>
          <p class="verHistSub">${qhEsc(en
            ? `${models.length} model · ${manufacturers.length} manufacturer. Each cell shows the most recent valid quote.`
            : `${models.length} model · ${manufacturers.length} üretici. Her hücrede o üreticinin EN SON geçerli teklifi görünür.`)}</p>
        </div>
        <div class="qhTopActions">
          <div class="qhViewSwitch" role="group" aria-label="${qhEsc(en?'Pricing history view':'Fiyat geçmişi görünümü')}">
            <button type="button" class="qhViewBtn" data-qhview="matrix">${qhEsc(en?'By manufacturer':'Üretici bazlı')}</button>
            <button type="button" class="qhViewBtn isActive" data-qhview="ranked">${qhEsc(en?'Price order':'Fiyat sırası')}</button>
          </div>
          ${window.BLDetailImages?.modelImagesButtonHtml?window.BLDetailImages.modelImagesButtonHtml('qhPlmSync'):''}
          <button type="button" class="verHistClose" data-qh="close" aria-label="${qhEsc(en?'Close':'Kapat')}"><svg class="ic"><use href="#i-x"/></svg></button>
        </div>
      </div>
      <div class="qhTools">
        <input type="search" id="qhSearch" placeholder="${qhEsc(en?'Model, category, PLM ID, season, in-store…':'Model, kategori, PLM ID, sezon, in-store…')}">
        <select id="qhSeason"><option value="">${qhEsc(en?'All seasons':'Tüm sezonlar')}</option>${[...new Set(models.map(m=>m.season).filter(Boolean))].sort(BLBusinessRules.compareSeasonNumberThenLetter).map(value=>`<option value="${qhEsc(value)}">${qhEsc(value)}</option>`).join('')}</select>
        <select id="qhMfr"><option value="">${qhEsc(en?'All manufacturers':'Tüm üreticiler')}</option>${manufacturers.map(m=>`<option value="${qhEsc(m)}">${qhEsc(m)}</option>`).join('')}</select>
        <label class="qhChk"><input type="checkbox" id="qhUnder"> ${qhEsc(en?'Only at/below target':'Yalnız hedefin altındakiler')}</label>
        <span class="qhCount" id="qhCount"></span>
        <button type="button" class="tbtn" id="qhExcel"><svg class="ic"><use href="#i-file-export"/></svg>${qhEsc(en?'Excel':'Excel')}</button>
      </div>
      <div class="qhBody">
        ${models.length?'<table class="qhTable qhPivot"><thead></thead><tbody></tbody></table>'
        :`<div class="verHistEmpty">${qhEsc(en?'No pricing has been recorded for the selected models yet.':'Seçili modeller için henüz kayıtlı bir fiyat yok.')}</div>`}
      </div>
      <div class="verHistFoot"><button type="button" class="tbtn" data-qh="close">${qhEsc(en?'Close':'Kapat')}</button></div>
    </div>`;
    document.body.appendChild(modal);

    let sortKey='model', sortDir=1, viewMode='ranked';
    // Fiyat silinince/değişince yeniden hesaplanabilmeli (v5.96).
    let orderedColumnCount=Math.max(0,...models.map(m=>qhOrderedOffers(m,manufacturers).length));
    const $=id=>modal.querySelector('#'+id);
    function visibleModels(){
      const terms=parseTableSearchTerms(($('qhSearch')?.value)||'');
      const season=($('qhSeason')?.value)||'';
      const mfr=($('qhMfr')?.value)||'';
      const under=!!$('qhUnder')?.checked;
      return models.filter(m=>{
        if(season && m.season!==season) return false;
        if(mfr && !m.cells.has(mfr)) return false;
        if(under){
          const cells=mfr?[m.cells.get(mfr)]:[...m.cells.values()];
          if(!cells.some(c=>c&&c.meetsTarget)) return false;
        }
        if(terms.length){
          const hay=`${m.model} ${m.category} ${m.plmId} ${m.season} ${m.inStoreMonth}`.toLocaleLowerCase('tr-TR');
          if(!tableSearchMatches(hay,terms,{plainMode:'contains'})) return false;
        }
        return true;
      });
    }
    function cmp(a,b){
      if(sortKey==='model') return a.model.localeCompare(b.model,'tr-TR',{numeric:true,sensitivity:'base'});
      if(sortKey==='season') return BLBusinessRules.compareChronologicalValues(a.season,b.season);
      if(sortKey==='inStoreMonth') return BLBusinessRules.compareChronologicalValues(a.inStoreMonth,b.inStoreMonth);
      if(sortKey==='category') return String(a.category).localeCompare(String(b.category),'tr-TR',{numeric:true,sensitivity:'base'});
      if(sortKey==='quantity') return (Number(a.quantity)||0)-(Number(b.quantity)||0);
      if(sortKey==='target') return (a.target||0)-(b.target||0);
      if(sortKey.startsWith('mfr:')){
        const name=sortKey.slice(4),pa=a.cells.get(name)?.price,pb=b.cells.get(name)?.price;
        if(!Number.isFinite(pa)&&!Number.isFinite(pb)) return 0;
        if(!Number.isFinite(pa)) return 1*sortDir;
        if(!Number.isFinite(pb)) return -1*sortDir;
        return pa-pb;
      }
      if(sortKey.startsWith('rank:')){
        const index=Number(sortKey.slice(5))||0,pa=qhOrderedOffers(a,manufacturers)[index]?.price,pb=qhOrderedOffers(b,manufacturers)[index]?.price;
        if(!Number.isFinite(pa)&&!Number.isFinite(pb)) return 0;
        if(!Number.isFinite(pa)) return 1*sortDir;
        if(!Number.isFinite(pb)) return -1*sortDir;
        return pa-pb;
      }
      return 0;
    }
    const table=modal.querySelector('.qhTable'),thead=table?.querySelector('thead'),tbody=table?.querySelector('tbody');
    let shown=[];
    function paintHead(){
      if(!thead||!table)return;
      table.classList.toggle('qhOrdered',viewMode==='ranked');
      const tail=viewMode==='ranked'
        ?Array.from({length:orderedColumnCount},(_,i)=>`<th data-qhsort="rank:${i}" class="isNum qhOrderHead"><span>${i+1}.</span><i class="qhArrow"></i></th>`).join('')
        :manufacturers.map(m=>`<th data-qhsort="mfr:${qhEsc(m)}" data-qhmfr="${qhEsc(m)}" draggable="true" class="isNum qhMfrHead" title="${qhEsc(en?'Drag to reorder':'Sırayı değiştirmek için sürükle')}"><span>${qhEsc(m)}</span><i class="qhArrow"></i></th>`).join('');
      thead.innerHTML=`<tr>
        <th class="qhPictureHead"><span>${qhEsc(en?'Picture':'Görsel')}</span></th>
        <th data-qhsort="season"><span>${qhEsc(en?'Season':'Sezon')}</span><i class="qhArrow"></i></th>
        <th data-qhsort="inStoreMonth"><span>${qhEsc(en?'Model Budget Month':'Model Bütçe Ayı')}</span><i class="qhArrow"></i></th>
        <th data-qhsort="category"><span>${qhEsc(en?'Category':'Kategori')}</span><i class="qhArrow"></i></th>
        <th data-qhsort="model"><span>${qhEsc(en?'Model Name':'Model Adı')}</span><i class="qhArrow"></i></th>
        <th data-qhsort="quantity" class="isNum"><span>${qhEsc(en?'Quantity':'Adet')}</span><i class="qhArrow"></i></th>
        <th data-qhsort="target" class="isNum"><span>${qhEsc(en?'Target':'Hedef')}</span><i class="qhArrow"></i></th>${tail}</tr>`;
    }
    function paint(){
      if(!tbody) return;
      shown=visibleModels().sort((a,b)=>{ const c=cmp(a,b); return c!==0?c*sortDir:a.model.localeCompare(b.model,'tr-TR'); });
      tbody.innerHTML=shown.map(m=>{
        let priceCells='';
        if(viewMode==='ranked'){
          const offers=qhOrderedOffers(m,manufacturers);
          priceCells=Array.from({length:orderedColumnCount},(_,i)=>{
            const c=offers[i];if(!c)return '<td class="isNum qhEmpty">—</td>';
            const cls=c.deltaPct==null?'':(c.meetsTarget?'qhGood':'qhBad');
            return `<td class="isNum qhOrderCell qhEditable${c.approved?' qhApproved':''}" data-qh-req="${qhEsc(c.requestId||'')}" data-qh-item="${qhEsc(c.itemId||'')}" data-qh-price="${qhEsc(String(c.price))}" title="${qhEsc(en?'Double-click to edit':'Düzenlemek için çift tıklayın')}"><span class="qhOrderPrice">${qhCapacityMarkup(c)}${qhEsc(qhMoney(c.price))}</span>${c.approved?`<span class="qhApprovalMark">${qhEsc(en?'Approved':'Onaylı')}</span>`:''}<span class="qhOrderMfr" title="${qhEsc(c.manufacturer)}">${qhEsc(c.manufacturer)}</span><span class="qhDelta ${cls}">${qhEsc(c.deltaText)}</span><button type="button" class="qhCellDrop" data-qh-drop aria-label="${qhEsc(en?'Delete price':'Fiyatı sil')}" title="${qhEsc(en?'Delete price':'Fiyatı sil')}">×</button></td>`;
          }).join('');
        }else{
          const rankFor=qhPriceRanks(m,manufacturers);
          priceCells=manufacturers.map(name=>{
            const c=m.cells.get(name);
            if(!c) return '<td class="isNum qhEmpty">—</td>';
            const cls=c.deltaPct==null?'':(c.meetsTarget?'qhGood':'qhBad');
            const extra=c.count>1?`<span class="qhSub">${c.count} ${qhEsc(en?'quotes':'teklif')}</span>`:'';
            const rank=rankFor(c.price);
            const rankLabel=rank?(en?['Best price','2nd best price','3rd best price'][rank-1]:['En iyi fiyat','En iyi ikinci fiyat','En iyi üçüncü fiyat'][rank-1]):'';
            const medal=rank?`<i class="qhMedal qhMedal${rank}" title="${qhEsc(rankLabel)}" aria-label="${qhEsc(rankLabel)}">${rank}</i>`:'';
            return `<td class="isNum qhEditable${c.approved?' qhApproved':''}" data-qh-req="${qhEsc(c.requestId||'')}" data-qh-item="${qhEsc(c.itemId||'')}" data-qh-price="${qhEsc(String(c.price))}" title="${qhEsc(en?'Double-click to edit':'Düzenlemek için çift tıklayın')}"><span class="qhPrice">${medal}${qhCapacityMarkup(c)}${qhEsc(qhMoney(c.price))}</span>${c.approved?`<span class="qhApprovalMark">${qhEsc(en?'Approved':'Onaylı')}</span>`:''}<span class="qhDelta ${cls}">${qhEsc(c.deltaText)}</span>${extra}<button type="button" class="qhCellDrop" data-qh-drop aria-label="${qhEsc(en?'Delete price':'Fiyatı sil')}" title="${qhEsc(en?'Delete price':'Fiyatı sil')}">×</button></td>`;
          }).join('');
        }
        return `<tr>
          <td class="qhPictureCell">${qCachedModelThumb(qhSafeImageSrc(m.picture)?m.picture:'',{modelId:m.plmId||m.model,plmId:m.plmId||'',modelName:m.model||'',colourCode:m.colourCode||'',classes:'qhModelImage'})}</td>
          <td>${qhEsc(m.season||'—')}</td><td>${qhEsc(m.inStoreMonth||'—')}</td>
          <td>${qhEsc(m.category||'—')}</td>
          <td>${qhEsc(m.model)}<span class="qhSub">${qhEsc(m.plmId)}</span></td>
          <td class="isNum">${Number.isFinite(m.quantity)?qhEsc(Math.round(m.quantity).toLocaleString(en?'en-GB':'tr-TR')):'—'}</td>
          <td class="isNum">${qhEsc(qhMoney(m.target))}</td>${priceCells}</tr>`;
      }).join('');
      const cnt=$('qhCount');if(cnt)cnt.textContent=`${shown.length} / ${models.length} model`;
      qhBindImagePreviews(modal);
      window.BLDetailImages?.registerScope?.(modal.querySelector('.qhCard'),{contextType:'pricing-history-modal',label:qLang('Fiyat Geçmişi','Pricing History'),identities:shown.map((m,index)=>({plmId:m.plmId||'',styleName:m.model||'',colourCode:m.colourCode||'',rowId:String(index),hasImage:null})),repaint:paint});
      window.BLDetailImages?.bindModelImagesButton?.('qhPlmSync');
      modal.querySelectorAll('[data-qhsort]').forEach(th=>{const active=th.dataset.qhsort===sortKey;th.classList.toggle('isSorted',active);th.classList.toggle('isDesc',active&&sortDir===-1);});
      modal.querySelectorAll('[data-qhview]').forEach(btn=>btn.classList.toggle('isActive',btn.dataset.qhview===viewMode));
    }
    /* Hücre düzenleme ve silme (v5.96).
       Değişiklik quotation kaydına yazılır; ekranı tazelemek için veri
       yeniden toplanır. Böylece madalyalar, hedef farkı ve sıralama da
       yeni fiyata göre yeniden hesaplanır — yalnız hücre metnini
       değiştirmek tabloyu tutarsız bırakırdı. */
    async function qhRefreshFromStore(){
      const fresh=qhCollect(rows);
      const pivot=qhPivot(fresh);
      models.length=0; models.push(...pivot.models);
      manufacturers.length=0; manufacturers.push(...pivot.manufacturers);
      orderedColumnCount=Math.max(0,...models.map(m=>qhOrderedOffers(m,manufacturers).length));
      repaint();
    }
    function qhBeginEdit(cell){
      if(cell.querySelector('.qhCellInput'))return;
      const requestId=cell.dataset.qhReq, itemId=cell.dataset.qhItem;
      if(!requestId||!itemId){ if(typeof showToast==='function')showToast(en?'This price cannot be edited here.':'Bu fiyat burada düzenlenemez.'); return; }
      const current=cell.dataset.qhPrice||'';
      const input=document.createElement('input');
      input.type='text'; input.className='qhCellInput'; input.value=current; input.setAttribute('inputmode','decimal');
      cell.classList.add('qhEditing'); cell.appendChild(input);
      input.focus(); input.select();
      let done=false;
      const finish=async commit=>{
        if(done)return; done=true;
        cell.classList.remove('qhEditing');
        input.remove();
        if(!commit)return;
        const result=await qhUpdatePrice(requestId,itemId,input.value);
        if(result.ok){
          await qhRefreshFromStore();
          if(typeof showToast==='function')showToast(en?'Price updated; the quotation record changed too.':'Fiyat güncellendi; quotation kaydı da değişti.');
        }else if(result.reason==='invalid'&&typeof showToast==='function'){
          showToast(en?'Enter a valid price.':'Geçerli bir fiyat girin.');
        }else if(result.reason==='missing'&&typeof showToast==='function'){
          showToast(en?'The quotation line could not be found.':'Quotation kalemi bulunamadı.');
        }
      };
      input.addEventListener('keydown',event=>{
        if(event.key==='Enter'){ event.preventDefault(); finish(true); }
        // ESC yalnız düzenlemeyi iptal etmeli, pencereyi kapatmamalı.
        else if(event.key==='Escape'){ event.preventDefault(); event.stopPropagation(); finish(false); }
      });
      input.addEventListener('blur',()=>finish(true));
      input.addEventListener('dblclick',event=>event.stopPropagation());
    }
    tbody?.addEventListener('dblclick',event=>{
      const cell=event.target.closest('td.qhEditable');
      if(cell)qhBeginEdit(cell);
    });
    tbody?.addEventListener('click',async event=>{
      const button=event.target.closest('[data-qh-drop]');
      if(!button)return;
      event.preventDefault(); event.stopPropagation();
      const cell=button.closest('td.qhEditable'); if(!cell)return;
      const requestId=cell.dataset.qhReq, itemId=cell.dataset.qhItem;
      if(!requestId||!itemId)return;
      // Onaylı fiyatlar da silinebilir (kullanıcı kararı) ama sessizce değil:
      // silinen satır Quotations ekranından da düşeceği için teyit isteniyor.
      const label=cell.dataset.qhPrice||'';
      if(!window.confirm(en?`Delete this price (${label})? It will be removed from the quotation record too.`:`Bu fiyat (${label}) silinsin mi? Quotation kaydından da düşecek.`))return;
      const result=await qhDropItem(requestId,itemId);
      if(result.ok){
        await qhRefreshFromStore();
        if(typeof showToast==='function')showToast(en?'Price deleted; the quotation record changed too.':'Fiyat silindi; quotation kaydı da değişti.');
      }
    });
    function repaint(){paintHead();paint();}
    /* v6.35 — Üretici sütunlarının sürükle-bırak sıralaması.
       Dinleyiciler thead'e DELEGE edilir: paintHead() her çizimde başlıkları
       yeniden kurduğu için başlık elemanına doğrudan bağlanan dinleyici ilk
       yeniden çizimde kopardı. */
    let qhDragMfr='';
    function qhMoveManufacturer(from,to){
      const source=manufacturers.indexOf(from), target=manufacturers.indexOf(to);
      if(source<0||target<0||source===target)return false;
      manufacturers.splice(target,0,manufacturers.splice(source,1)[0]);
      qhSaveMfrOrder(manufacturers);
      return true;
    }
    thead?.addEventListener('dragstart',e=>{
      const th=e.target.closest('.qhMfrHead');if(!th)return;
      qhDragMfr=th.dataset.qhmfr||'';
      th.classList.add('qhDragging');
      if(e.dataTransfer){e.dataTransfer.effectAllowed='move';try{e.dataTransfer.setData('text/plain',qhDragMfr);}catch(_){}}
    });
    thead?.addEventListener('dragover',e=>{
      if(!qhDragMfr)return;
      const th=e.target.closest('.qhMfrHead');if(!th||th.dataset.qhmfr===qhDragMfr)return;
      e.preventDefault();
      if(e.dataTransfer)e.dataTransfer.dropEffect='move';
      thead.querySelectorAll('.qhDropTarget').forEach(el=>el.classList.remove('qhDropTarget'));
      th.classList.add('qhDropTarget');
    });
    thead?.addEventListener('drop',e=>{
      const th=e.target.closest('.qhMfrHead');
      if(!qhDragMfr||!th){qhDragMfr='';return;}
      e.preventDefault();
      const moved=qhMoveManufacturer(qhDragMfr,th.dataset.qhmfr||'');
      qhDragMfr='';
      if(moved)repaint();
    });
    thead?.addEventListener('dragend',()=>{
      qhDragMfr='';
      thead.querySelectorAll('.qhDragging,.qhDropTarget').forEach(el=>el.classList.remove('qhDragging','qhDropTarget'));
    });
    thead?.addEventListener('click',e=>{
      const th=e.target.closest('[data-qhsort]');if(!th)return;
      const key=th.dataset.qhsort;if(key===sortKey)sortDir=-sortDir;else{sortKey=key;sortDir=1;}paint();
    });
    modal.querySelectorAll('[data-qhview]').forEach(btn=>btn.addEventListener('click',()=>{
      viewMode=btn.dataset.qhview==='ranked'?'ranked':'matrix';
      if((viewMode==='ranked'&&!sortKey.startsWith('rank:'))||(viewMode==='matrix'&&sortKey.startsWith('rank:')))sortKey='model';
      repaint();
    }));
    ['qhSearch','qhSeason','qhMfr','qhUnder'].forEach(id=>{const el=$(id);if(!el)return;el.addEventListener(el.tagName==='INPUT'&&el.type==='search'?'input':'change',paint);});
    $('qhExcel')?.addEventListener('click',async()=>{
      const btn=$('qhExcel');if(btn)btn.disabled=true;
      try{await qhExportExcel(shown,manufacturers,viewMode);}
      catch(err){if(typeof showToast==='function')showToast((en?'Excel export failed: ':'Excel aktarımı başarısız: ')+(err?.message||err));}
      finally{if(btn)btn.disabled=false;}
    });
    repaint();
    const close=()=>{document.removeEventListener('keydown',onKey);if(typeof kolHideImgPopup==='function')kolHideImgPopup();modal.remove();};
    const onKey=e=>{if(e.key==='Escape')close();};
    document.addEventListener('keydown',onKey);
    modal.addEventListener('click',e=>{if(e.target===modal||e.target.closest('[data-qh="close"]'))close();});
    $('qhSearch')?.focus();
  }


  /* Karar paneli kaldırıldı: hedef/teklif/onay bilgisi zaten tabloda. Yalnız
     seçili satır vurgusu korunur (tablo tıklaması ve yeniden çizimde). */
  function qMarkWorkspaceSelectedLine(items){
    const visible=Array.isArray(items)?items:[];
    if(!visible.some(item=>item.id===qWorkspaceSelectedLineId))qWorkspaceSelectedLineId='';
    document.querySelectorAll('#quotationDetail [data-quote-line]').forEach(tr=>tr.classList.toggle('isWorkspaceSelected',!!qWorkspaceSelectedLineId&&tr.dataset.quoteLine===qWorkspaceSelectedLineId));
  }

  function qHistoryRowsFromContext(rows){
    const selected=Array.isArray(rows)&&rows.length?rows:(Array.isArray(qPricingHistoryRows)&&qPricingHistoryRows.length?qPricingHistoryRows:(window.BLCollection?.rows?.()||[]));
    return selected;
  }
  const PRICING_HISTORY_COLUMNS_KEY='lcw.pricingHistory.columns.v1';
  const PRICING_HISTORY_DEFAULT_COLUMNS=['picture','inStoreMonth','modelKod','manufacturer','urunTipi','season','fob','targetPrice','delta','createdAt','status','source'];
  const PRICING_HISTORY_EXTRA_COLUMNS=[
    {key:'manufacturer',label:'Supplier',labelTr:'Üretici',group:'History',type:'text'},
    {key:'fob',label:'FOB',labelTr:'FOB',group:'History',type:'money'},
    {key:'targetPrice',label:'Target Price',labelTr:'Hedef',group:'History',type:'money'},
    {key:'delta',label:'Δ',labelTr:'Δ',group:'History',type:'percentage'},
    {key:'createdAt',label:'Date',labelTr:'Tarih',group:'History',type:'date'},
    {key:'status',label:'Status',labelTr:'Durum',group:'History',type:'text'},
    {key:'source',label:'Source',labelTr:'Kaynak',group:'History',type:'text'},
  ];
  let qPricingHistoryColumns=null;
  function qHistoryColumnDefinitions(){
    const shared=window.BLCollectionColumns?.catalog?.()||[
      {key:'picture',label:'Picture',type:'image'},
      {key:'inStoreMonth',label:'Model Budget Month',type:'text'},
      {key:'modelKod',label:'Model Name',type:'text'},
    ];
    const seen=new Set(),all=[];
    [...shared,...PRICING_HISTORY_EXTRA_COLUMNS].forEach(column=>{
      const key=String(column?.key||'').trim();if(!key||seen.has(key))return;
      seen.add(key);all.push({...column,key});
    });
    return all;
  }
  function qHistoryLoadColumns(){
    const valid=new Set(qHistoryColumnDefinitions().map(column=>column.key));
    let saved=null;
    try{saved=JSON.parse(BLStorage.getItem(PRICING_HISTORY_COLUMNS_KEY)||'null');}catch(_){ }
    const values=Array.isArray(saved)?saved:(Array.isArray(saved?.visible)?saved.visible:null);
    const selected=[];
    (values||PRICING_HISTORY_DEFAULT_COLUMNS).forEach(key=>{
      key=String(key||'');if(valid.has(key)&&!selected.includes(key))selected.push(key);
    });
    return selected.length?selected:PRICING_HISTORY_DEFAULT_COLUMNS.filter(key=>valid.has(key));
  }
  function qHistoryVisibleColumns(){
    if(!Array.isArray(qPricingHistoryColumns))qPricingHistoryColumns=qHistoryLoadColumns();
    const definitions=qHistoryColumnDefinitions(),byKey=new Map(definitions.map(column=>[column.key,column]));
    return qPricingHistoryColumns.map(key=>byKey.get(key)).filter(Boolean);
  }
  function qHistorySaveColumns(){
    try{BLStorage.setItem(PRICING_HISTORY_COLUMNS_KEY,JSON.stringify(qPricingHistoryColumns||[]));}catch(_){ }
  }
  function qHistoryColumnLabel(column){
    if(column?.key==='picture')return qLang('Görsel','Picture');
    if(column?.labelTr)return qLang(column.labelTr,column.label||column.key);
    return window.BLCollectionColumns?.label?.(column?.key)||column?.label||column?.key||'';
  }
  function qHistoryRawValue(record,column){
    const key=column?.key;
    if(key==='picture')return record.picture;
    if(key==='modelKod')return record.model;
    if(key==='plmId')return record.plmId;
    if(key==='manufacturer')return record.manufacturer;
    if(key==='fob')return record.price;
    if(key==='targetPrice')return record.target;
    if(key==='delta')return record.deltaPct;
    if(key==='createdAt')return record.createdAt;
    if(key==='status')return record.approved?qLang('Onaylı','Approved'):qLang('Teklif','Quote');
    if(key==='source')return record.source;
    return record.collectionRow?.[key]??record[key]??'';
  }
  function qHistoryCellHtml(column,record){
    const key=column?.key,value=qHistoryRawValue(record,column);
    if(key==='picture'){
      const imageSource=record.collectionRow?qCollectionImageSrc(record.collectionRow):record.picture;
      const image=qCachedModelThumb(imageSource,{modelId:record.plmId||record.model,plmId:record.plmId||'',modelName:record.model||'',colourCode:record.colourCode||'',classes:'pricingHistoryThumb'});
      return `<td class="pricingHistoryPictureCell">${image||'<span class="pricingHistoryImageEmpty">—</span>'}</td>`;
    }
    if(key==='modelKod')return `<td><b>${qEsc(record.model)}</b><small>${qEsc(record.plmId||'')}</small></td>`;
    if(key==='fob')return `<td class="num">$${qEsc(qhMoney(record.price))}</td>`;
    if(key==='targetPrice')return `<td class="num">${Number.isFinite(record.target)?'$'+qEsc(qhMoney(record.target)):'—'}</td>`;
    if(key==='delta')return `<td class="num ${record.deltaPct!=null?(record.deltaPct<=0?'isGood':'isBad'):''}">${record.deltaPct==null?'—':qEsc(`${record.deltaPct>0?'+':''}${record.deltaPct.toFixed(1)}%`)}</td>`;
    if(key==='createdAt')return `<td>${qEsc(qhFmtDate(record.createdAt))}</td>`;
    if(key==='status')return `<td><span class="pricingStatusChip ${record.approved?'isSuccess':'isNeutral'}">${qEsc(record.approved?qLang('Onaylı','Approved'):qLang('Teklif','Quote'))}</span></td>`;
    if(key==='source')return `<td><button type="button" class="linkBtn" data-ph-source="${qEsc(record.requestId)}">${qEsc(record.requestId.slice(-8))}</button></td>`;
    return `<td>${qEsc(value==null||value===''?'—':value)}</td>`;
  }
  function qHistoryColumnsPanelHtml(){
    const visible=new Set(qHistoryVisibleColumns()),ordered=qHistoryColumnDefinitions().slice().sort((a,b)=>{
      const ai=qPricingHistoryColumns.indexOf(a.key),bi=qPricingHistoryColumns.indexOf(b.key);
      return (ai<0?Number.MAX_SAFE_INTEGER:ai)-(bi<0?Number.MAX_SAFE_INTEGER:bi);
    });
    return `<div class="pricingHistoryColumnsHint">${qEsc(qLang('Koleksiyon başlıklarını seçin ve sıralayın.','Choose and reorder Collection headers.'))}</div>${ordered.map(column=>{const index=qPricingHistoryColumns.indexOf(column.key),active=index>=0;return `<div class="pricingHistoryColumnOption"><label><input type="checkbox" data-ph-column-visible="${qEsc(column.key)}"${active?' checked':''}> <span>${qEsc(qHistoryColumnLabel(column))}</span></label>${active?`<button type="button" class="iconBtn" data-ph-column-up="${qEsc(column.key)}"${index?'':' disabled'}>↑</button><button type="button" class="iconBtn" data-ph-column-down="${qEsc(column.key)}"${index<qPricingHistoryColumns.length-1?'':' disabled'}>↓</button>`:''}</div>`;}).join('')}`;
  }
  function qHistoryFilters(data,host){
    const value=id=>qNorm(host.querySelector(id)?.value),model=value('[data-ph-model]'),mfr=value('[data-ph-mfr]'),cat=value('[data-ph-category]'),season=value('[data-ph-season]'),inStoreMonth=value('[data-ph-in-store-month]'),query=value('[data-ph-search]').toLocaleLowerCase('tr-TR');
    return data.filter(r=>(!model||r.model===model)&&(!mfr||r.manufacturer===mfr)&&(!cat||r.category===cat)&&(!season||r.season===season)&&(!inStoreMonth||r.inStoreMonth===inStoreMonth)&&(!query||`${r.model} ${r.manufacturer} ${r.category} ${r.season} ${r.inStoreMonth} ${r.plmId}`.toLocaleLowerCase('tr-TR').includes(query)));
  }
  function qHistoryOptions(values,label){return `<option value="">${qEsc(label)}</option>${[...new Set(values.filter(Boolean))].sort(BLBusinessRules.compareChronologicalValues).map(v=>`<option value="${qEsc(v)}">${qEsc(v)}</option>`).join('')}`;}
  function qHistoryChart(records){
    const sorted=[...records].sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt))).slice(-24);if(!sorted.length)return `<div class="pricingEmptyState">${qEsc(qLang('Grafik için fiyat kaydı yok.','No price records for the chart.'))}</div>`;
    const prices=sorted.map(r=>r.price).filter(Number.isFinite),min=Math.min(...prices),max=Math.max(...prices),range=Math.max(.01,max-min),w=420,h=170,pad=24;
    const pts=sorted.map((r,i)=>{const x=pad+(sorted.length===1?(w-2*pad)/2:i*(w-2*pad)/(sorted.length-1)),y=h-pad-((r.price-min)/range)*(h-2*pad);return {x,y,r};});
    const poly=pts.map(p=>`${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),hs=qPricingEngine()?.historySummary?.(records)||{},lineY=n=>h-pad-((n-min)/range)*(h-2*pad);
    return `<svg class="pricingHistoryChartSvg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${qEsc(qLang('Fiyat trendi','Price trend'))}"><g class="grid"><line x1="${pad}" y1="${pad}" x2="${pad}" y2="${h-pad}"/><line x1="${pad}" y1="${h-pad}" x2="${w-pad}" y2="${h-pad}"/></g>${Number.isFinite(hs.average)?`<line class="avg" x1="${pad}" y1="${lineY(hs.average)}" x2="${w-pad}" y2="${lineY(hs.average)}"/>`:''}${Number.isFinite(hs.best)?`<line class="best" x1="${pad}" y1="${lineY(hs.best)}" x2="${w-pad}" y2="${lineY(hs.best)}"/>`:''}<polyline class="series" points="${poly}" fill="none"/>${pts.map(p=>`<circle cx="${p.x}" cy="${p.y}" r="3"><title>${qEsc(`${qhFmtDate(p.r.createdAt)} · ${p.r.manufacturer} · $${qhMoney(p.r.price)}`)}</title></circle>`).join('')}</svg><div class="pricingChartLegend"><span><i class="series"></i>${qEsc(qLang('Teklif','Quote'))}</span><span><i class="avg"></i>${qEsc(qLang('Ortalama','Average'))}</span><span><i class="best"></i>${qEsc(qLang('En iyi','Best'))}</span></div>`;
  }

  function qRenderPricingHistory(host){
    const all=qhCollect(qHistoryRowsFromContext(qPricingHistoryRows)),filtered=qHistoryFilters(all,host),summary=qPricingEngine()?.historySummary?.(filtered)||{};
    const modelOptionSummary=window.BLModelOptionStats?.getModelOptionStats?.(filtered,{modelKey:(row,index)=>window.BLModelOptionStats.modelKey({plmId:row?.plmId,modelKod:row?.model},index),optionMode:'unique',optionKey:row=>row?.identityKey||row?.itemId})||{modelCount:0,optionCount:filtered.length};
    const kpis=host.querySelector('[data-ph-kpis]');if(kpis)kpis.innerHTML=[
      [qLang('Model','Models'),modelOptionSummary.modelCount],[qLang('Opsiyon','Options'),modelOptionSummary.optionCount],[qLang('Geçmiş En İyi','Historical Best'),Number.isFinite(summary.best)?'$'+qhMoney(summary.best)+(summary.bestManufacturer?` · ${summary.bestManufacturer}`:''):'—'],[qLang('Ortalama Fiyat','Average Price'),Number.isFinite(summary.average)?'$'+qhMoney(summary.average):'—'],[qLang('Tedarikçi','Suppliers'),summary.suppliers||0],[qLang('Fiyat Yayılımı','Price Spread'),Number.isFinite(summary.spreadPct)?summary.spreadPct.toFixed(1)+'%':'—']
    ].map(([l,v])=>`<div class="pricingMetric isHistory"><span>${qEsc(l)}</span><b>${qEsc(v)}</b></div>`).join('');
    const columns=qHistoryVisibleColumns(),thead=host.querySelector('[data-ph-head]');if(thead)thead.innerHTML=columns.map(column=>`<th>${qEsc(qHistoryColumnLabel(column))}</th>`).join('');
    const panel=host.querySelector('[data-ph-columns-panel]');if(panel)panel.innerHTML=qHistoryColumnsPanelHtml();
    const table=host.querySelector('[data-ph-body]');if(table)table.innerHTML=filtered.length?filtered.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).map(r=>`<tr data-ph-record="${qEsc(r.requestId)}:${qEsc(r.itemId)}" class="${qPricingHistorySelected===`${r.requestId}:${r.itemId}`?'isSelected':''}">${columns.map(column=>qHistoryCellHtml(column,r)).join('')}</tr>`).join(''):`<tr><td colspan="${Math.max(1,columns.length)}"><div class="pricingEmptyState">${qEsc(qLang('Bu filtrelerde fiyat geçmişi bulunamadı.','No pricing history for these filters.'))}</div></td></tr>`;
    const chart=host.querySelector('[data-ph-chart]');if(chart)chart.innerHTML=qHistoryChart(filtered);
    const selected=filtered.find(r=>`${r.requestId}:${r.itemId}`===qPricingHistorySelected)||filtered[0]||null;if(selected)qPricingHistorySelected=`${selected.requestId}:${selected.itemId}`;
    const detail=host.querySelector('[data-ph-detail]');if(detail){
      if(!selected)detail.innerHTML=`<div class="pricingEmptyState">${qEsc(qLang('Bir geçmiş fiyat kaydı seç.','Select a historical price record.'))}</div>`;
      else{const modelRecords=all.filter(r=>r.identityKey===selected.identityKey),hs=qPricingEngine()?.historySummary?.(modelRecords)||{},vsAvg=Number.isFinite(hs.average)&&hs.average>0?((selected.price-hs.average)/hs.average)*100:null,vsBest=Number.isFinite(hs.best)&&hs.best>0?((selected.price-hs.best)/hs.best)*100:null;
        detail.innerHTML=`<h3>${qEsc(selected.model)}</h3><p>${qEsc(selected.manufacturer)} · ${qEsc(qhFmtDate(selected.createdAt))}</p><dl class="pricingDecisionStats"><div><dt>${qEsc(qLang('Seçili Fiyat','Selected Price'))}</dt><dd>$${qEsc(qhMoney(selected.price))}</dd></div><div><dt>${qEsc(qLang('Geçmiş Ortalama','Historical Average'))}</dt><dd>${Number.isFinite(hs.average)?'$'+qEsc(qhMoney(hs.average)):'—'}</dd></div><div><dt>${qEsc(qLang('Geçmiş En İyi','Historical Best'))}</dt><dd>${Number.isFinite(hs.best)?'$'+qEsc(qhMoney(hs.best)):'—'}</dd></div><div><dt>${qEsc(qLang('Ortalamaya Göre','vs Average'))}</dt><dd class="${vsAvg!=null?(vsAvg<=0?'isGood':'isBad'):''}">${vsAvg==null?'—':`${vsAvg>0?'+':''}${vsAvg.toFixed(1)}%`}</dd></div><div><dt>${qEsc(qLang('En İyiye Göre','vs Best'))}</dt><dd class="${vsBest!=null?(vsBest<=0?'isGood':'isBad'):''}">${vsBest==null?'—':`${vsBest>0?'+':''}${vsBest.toFixed(1)}%`}</dd></div></dl><div class="pricingDecisionActions"><button type="button" class="tbtn primary" data-ph-benchmark>${qEsc(qLang('Benchmark Olarak Uygula','Apply as Benchmark'))}</button><button type="button" class="tbtn" data-ph-open-source="${qEsc(selected.requestId)}">${qEsc(qLang('Kaynak Quotation','Source Quotation'))}</button></div>`;
        detail.querySelector('[data-ph-benchmark]')?.addEventListener('click',()=>qApplyHistoryBenchmark(selected));detail.querySelector('[data-ph-open-source]')?.addEventListener('click',()=>qOpenHistorySource(selected.requestId));
      }
    }
    window.BLDetailImages?.registerScope?.(host,{contextType:'pricing-history',label:qLang('Fiyat Geçmişi','Pricing History'),identities:filtered.map((record,index)=>({plmId:record.plmId||'',styleName:record.model||'',colourCode:record.colourCode||'',rowId:`${record.requestId||''}:${record.itemId||index}`,hasImage:null})),repaint:()=>qRenderPricingHistory(host)});
    window.BLDetailImages?.bindThumbs?.(host);
    table?.querySelectorAll('[data-ph-record]').forEach(tr=>tr.addEventListener('click',event=>{if(event.target.closest('button,a,input'))return;qPricingHistorySelected=tr.dataset.phRecord;qRenderPricingHistory(host);}));
    table?.querySelectorAll('[data-ph-source]').forEach(btn=>btn.addEventListener('click',event=>{event.stopPropagation();qOpenHistorySource(btn.dataset.phSource);}));
    panel?.querySelectorAll('[data-ph-column-visible]').forEach(input=>input.addEventListener('change',()=>{const key=input.dataset.phColumnVisible;if(input.checked){if(!qPricingHistoryColumns.includes(key))qPricingHistoryColumns.push(key);}else if(qPricingHistoryColumns.length>1)qPricingHistoryColumns=qPricingHistoryColumns.filter(item=>item!==key);qHistorySaveColumns();qRenderPricingHistory(host);}));
    panel?.querySelectorAll('[data-ph-column-up],[data-ph-column-down]').forEach(button=>button.addEventListener('click',()=>{const key=button.dataset.phColumnUp||button.dataset.phColumnDown,index=qPricingHistoryColumns.indexOf(key),step=button.dataset.phColumnUp?-1:1;if(index<0)return;const target=index+step;if(target<0||target>=qPricingHistoryColumns.length)return;[qPricingHistoryColumns[index],qPricingHistoryColumns[target]]=[qPricingHistoryColumns[target],qPricingHistoryColumns[index]];qHistorySaveColumns();qRenderPricingHistory(host);}));
  }

  function qOpenHistorySource(requestId){qActiveId=requestId;qStatusFilter='all';if(typeof switchTab==='function')switchTab('quotations');}
  function qApplyHistoryBenchmark(record){
    const found=qhFindItem(record.requestId,record.itemId),row=found?qFindCollectionRow(found.item):null;if(!row){if(typeof showToast==='function')showToast(qLang('Collection modeli bulunamadı.','Collection model was not found.'));return false;}
    if(typeof kolWorkspaceCanEdit!=='undefined'&&!kolWorkspaceCanEdit){if(typeof showToast==='function')showToast(qLang('Bu Collection üzerinde düzenleme yetkin yok.','You do not have editing permission for this Collection.'));return false;}
    if(!confirm(qLang(`${record.model} için $${qhMoney(record.price)} geçmiş fiyatı Hedef Fiyat olarak kullanılsın mı?`,`Use historical price $${qhMoney(record.price)} as Target Price for ${record.model}?`)))return false;
    row.targetPrice=qMoneyDisplay(record.price);if(typeof saveKolRows==='function')saveKolRows();if(typeof renderKol==='function')renderKol();if(typeof showToast==='function')showToast(qLang('Geçmiş fiyat Hedef Fiyat olarak uygulandı.','Historical price was applied as Target Price.'));return true;
  }

  async function mountPricingHistory(host,{preserveContext=true,rows=null}={}){
    if(!host)return false;await qReady;await qHydrateShared(true);qWorkspaceMounted=false;qWorkspaceMode='pricinghistory';if(Array.isArray(rows)&&rows.length)qPricingHistoryRows=rows;else if(!preserveContext)qPricingHistoryRows=null;
    const base=qhCollect(qHistoryRowsFromContext(qPricingHistoryRows));qPricingHistoryColumns=qHistoryLoadColumns();
    host.innerHTML=`<div class="pricingWorkspaceShell pricingHistoryShell"><div class="pricingWorkspaceHeader"><div><h1>${qEsc(qLang('Fiyat Geçmişi','Pricing History'))}</h1><p>${qEsc(qLang('Geçmiş fiyatları aktif benchmark ve karar desteği olarak kullan.','Use historical prices as active benchmarks and decision support.'))}</p></div><div class="pricingWorkspaceHeaderActions">${window.BLDetailImages?.modelImagesButtonHtml?window.BLDetailImages.modelImagesButtonHtml('pricingHistoryPlmSync'):''}<button type="button" class="tbtn" data-ph-back><svg class="ic"><use href="#i-chevron-left"/></svg>${qEsc(qLang('Koleksiyona Dön','Back to Collection'))}</button><button type="button" class="tbtn" data-ph-open-quotes>${qEsc(qLang('Quotations Aç','Open Quotations'))}</button><button type="button" class="tbtn" data-ph-export><svg class="ic"><use href="#i-file-export"/></svg>${qEsc(qLang('Excel','Export'))}</button></div></div>
      <div class="pricingHistoryFilters"><input type="search" data-ph-search placeholder="${qEsc(qLang('Model, üretici veya kategori ara…','Search model, supplier or category…'))}"><select data-ph-model>${qHistoryOptions(base.map(r=>r.model),qLang('Tüm Modeller','All Models'))}</select><select data-ph-mfr>${qHistoryOptions(base.map(r=>r.manufacturer),qLang('Tüm Üreticiler','All Suppliers'))}</select><select data-ph-category>${qHistoryOptions(base.map(r=>r.category),qLang('Tüm Kategoriler','All Categories'))}</select><select data-ph-season>${qHistoryOptions(base.map(r=>r.season),qLang('Tüm Sezonlar','All Seasons'))}</select><select data-ph-in-store-month>${qHistoryOptions(base.map(r=>r.inStoreMonth),qLang('Tüm Model Bütçe Ayı','All Model Budget Months'))}</select></div>
      <div class="pricingWorkspaceKpis" data-ph-kpis></div><div class="pricingHistoryGrid"><div class="pricingHistoryTablePane"><div class="pricingPaneTitle pricingHistoryTableTitle"><span>${qEsc(qLang('Geçmiş Fiyat Kayıtları','Historical Price Records'))}</span><button type="button" class="tbtn" data-ph-columns>${qEsc(qLang('Sütunlar','Columns'))}</button></div><div class="pricingHistoryColumnsPanel" data-ph-columns-panel hidden></div><div class="pricingHistoryTableWrap"><table class="pricingHistoryTable"><thead><tr data-ph-head></tr></thead><tbody data-ph-body></tbody></table></div></div><aside class="pricingHistoryAnalysis"><div class="pricingPaneTitle">${qEsc(qLang('Fiyat Trendi','Price Trend'))}</div><div data-ph-chart></div><div class="pricingPaneTitle">${qEsc(qLang('Seçili Fiyat Karşılaştırması','Selected Price Comparison'))}</div><div data-ph-detail></div></aside></div></div>`;
    host.querySelectorAll('[data-ph-search],[data-ph-model],[data-ph-mfr],[data-ph-category],[data-ph-season],[data-ph-in-store-month]').forEach(el=>el.addEventListener(el.tagName==='INPUT'?'input':'change',()=>qRenderPricingHistory(host)));
    window.BLDetailImages?.bindModelImagesButton?.('pricingHistoryPlmSync');
    host.querySelector('[data-ph-columns]')?.addEventListener('click',()=>{const panel=host.querySelector('[data-ph-columns-panel]');if(panel)panel.hidden=!panel.hidden;});
    host.querySelector('[data-ph-back]')?.addEventListener('click',()=>{if(typeof switchTab==='function')switchTab('koleksiyon');});host.querySelector('[data-ph-open-quotes]')?.addEventListener('click',()=>{if(typeof switchTab==='function')switchTab('quotations');});
    host.querySelector('[data-ph-export]')?.addEventListener('click',async event=>{const btn=event.currentTarget;btn.disabled=true;try{const data=qHistoryFilters(qhCollect(qHistoryRowsFromContext(qPricingHistoryRows)),host),pivot=qhPivot(data);await qhExportExcel(pivot.models,pivot.manufacturers,'ranked');}finally{btn.disabled=false;}});
    qRenderPricingHistory(host);return true;
  }
  // v2026-12-02: Fiyat Masası'nda ayrı Geçmiş sekmesi yok. Koleksiyon/CP'deki "Fiyat Geçmişi" seçili modellerin
  // geçmişini (eski fiyat talebi kayıtları dahil) fiyat geçmişi penceresinde açar; model yoksa Masa açılır.
  async function openPricingHistoryWorkspace(rows=null){if(Array.isArray(rows)&&rows.length)return openPriceHistory(rows);if(typeof switchTab==='function')switchTab('quotations');return true;}

  function syncCollectionPricingUI(){
    // Collection V3 is intentionally spreadsheet-first. Pricing Workspace V2
    // used to inject a KPI action band and a right Selection Summary panel here.
    // Keep this exported hook only for backward compatibility and to remove stale
    // nodes after hot upgrades; pricing calculations remain canonical for the
    // Quotations and Pricing History workspaces.
    const toolbar=document.getElementById('kolTableToolbar');
    const panel=toolbar?.closest('.panel');
    const layout=document.getElementById('kolPricingLayout');
    if(layout&&panel&&layout.parentNode){
      layout.parentNode.insertBefore(panel,layout);
      layout.remove();
    }else{
      document.getElementById('kolPricingSelectionSummary')?.remove();
    }
    document.getElementById('kolPricingActionBar')?.remove();
    return true;
  }

  /* Fiyat Masası iç API'si (pricing-desk.js). Masa, Turlar, Geçmiş ve Analiz
     ekranları quotation verisine ve işlemlerine yalnız bu yüzeyden erişir;
     fiyat ve onay yazımı qApplyPrice ve qToggleApproval üzerinden Fiyat
     Defteri satır olaylarına dönüşür. */
  const qDeskApi={
    searchMatch:req=>qSearchMatch(req),
    ready:()=>qReady,hydrate:(force=true)=>qHydrateShared(force),flush:()=>qFlushSaves(),
    requests:()=>qLoad().requests,profiles:()=>qProfiles,team:()=>qTeam,collectionAccess:()=>qCollectionAccess,syncStatus:qSyncStatus,lineUnsaved:qLineUnsaved,unsavedLines:qUnsavedLines,currentUserId:qCurrentUserId,isModerator:qIsModerator,
    canEdit:qCanEditRequest,canManage:qCanManageAccess,findRow:qFindCollectionRow,rowValue:qCollectionEffectiveValue,withCollectionRead:qWithCollectionRead,
    identityMatchesRow:qLineMatchesCollectionIdentity,
    imageSrc:qCollectionImageSrc,thumb:qCachedModelThumb,selectedColumns:qDeskSelectedColumns,columnLabel:qDeskColumnLabel,fieldValue:qDeskFieldValue,fieldRaw:qDeskFieldRaw,monthCode:qDeskMonthCode,canEditTarget:qCanEditDeskTarget,setTarget:qSetDeskTarget,itemFabricSummary:qItemFabricSummary,itemCategory:qItemCategory,itemTarget:qItemTargetPrice,itemFabric:qItemFabric,
    targetDelta:qTargetDelta,ownerLabel:qOwnerLabel,profileName:qProfileName,requestTitle:qRequestTitle,workspaceTitle:qWorkspaceRequestTitle,
    moneyDisplay:qMoneyDisplay,moneyNumber:qMoneyNumber,validPrice:qValidPrice,date:qDate,lineOwnerId:qLineOwnerId,
    applyPrice(req,line,value,source='matrix'){if(!req||!line||!qCanEditLine(req,line)){qViewOnlyNotice(req);return null;}return qWithLineSource(source,()=>qApplyPrice(req,line,value));},
    applyPricesBatch:qApplyPricesBatch,
    manufacturerSuggestions:qManufacturerSuggestions,
    addManufacturer(req,manufacturer,options){return qAddManufacturerLines(req,manufacturer,options);},
    saveLineOptions(req,line,value){return qCommitLineOptions(req,line,value);},
    promoteOption(req,line,optionId,draft){return qCommitLineOptions(req,line,draft,optionId);},
    setApproval(req,line,approved,source='matrix'){if(!req||!line||(line.approved===true)===Boolean(approved))return false;qWithLineSource(source,()=>qToggleApproval(req,line));return true;},
    selectRequest(id){qActiveId=id||null;qWorkspaceSelectedLineId='';},activeRequestId:()=>qActiveId,activeRequest:()=>qActiveRequest(),
    setStatusFilter(key){qStatusFilter=key||'active';},
    refreshFabricSummary(){const host=document.getElementById('quotationDetail');if(!host||host.querySelector('[data-pd-columns-panel]:not([hidden])')||host.contains(document.activeElement)||!window.getSelection?.()?.isCollapsed)return;qRenderDetail();},
    renderDetail:()=>qRenderDetail(),renderAll:()=>qRenderWorkspaceAll(document.getElementById('quotationSearch')?.value||''),
    reminder:req=>qOpenReminder(req),applyBenchmark:record=>qApplyHistoryBenchmark(record),
    dropLines:entries=>qDropCollectionLines(entries),
    commitActive:host=>qCommitActivePriceInput(qActiveRequest(),host),isCurrentLine:(req,line)=>qIsCurrentLine(req,line),newerRequestFor:(req,line)=>qNewerRequestFor(req,line),hasUnsavedWork:()=>qHasUnsavedWork(),removeModels:(req,modelKeys)=>qRemoveModels(req,modelKeys),restoreModels:record=>qRestoreModels(record),
    mountWorkspace:(host,options)=>mountWorkspace(host,options),mountHistoryTable:(host,options)=>mountPricingHistory(host,options),
    isWorkspaceMounted:()=>qWorkspaceMounted,
  };
  window.BL_QUOTATIONS={collectionQuoteIndex,openTeamAccess:qOpenTeamAccessModal,openPriceHistory,openPricingHistoryWorkspace,mountPricingHistory,mountWorkspace,openWorkspaceFromCollection,openSendToPricing,openPrepareEmail:qOpenPrepareEmail,attachManufacturers:qAttachManufacturersToRequest,syncCollectionPricingUI,recordRequest,recordManualCollectionPrice,open:openModal,save:qSave,refresh:()=>{const before=qOpenWorkspaceSignature();return qHydrateShared(true).then(result=>{qRefreshOpenWorkspace(before);return result;});},renameManufacturer,syncModelFields,setPrice,toggleApproval,findCollectionLine,updateCollectionLine,sendReminder(requestId){const req=qLoad().requests.find(r=>r.id===requestId);return req?qOpenReminder(req):false;},toggleDrop(requestId,lineId){const req=qLoad().requests.find(r=>r.id===requestId),line=req?.items.find(x=>x.id===lineId);return req&&line?qToggleDrop(req,line):false;},syncModelFieldsDurable,desk:qDeskApi,exportRequest(requestId){const req=qLoad().requests.find(r=>r.id===requestId);return req?qExportRequest(req):false;},moveRequest:qMoveRequest,deleteRequest:qDeleteRequest,syncCollectionRows:qSyncCollectionRows};
})();
