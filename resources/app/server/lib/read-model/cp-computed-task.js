'use strict';
/* CP hesaplanmış sütunlar (#1078, WS5 alt PR 1): okuma modeli işçisinde
 * kullanıcının CP satırları için öncelik ve karar sonuçlarını üretir.
 *
 * Mantık ikinci kez yazılmaz:
 *  - Karar katmanı: WS2a barındırıcısı (overview-decision-host.js), yani
 *    istemcinin `cpAssistant` özelliğiyle yüklediği cp-overview-assistant.js ve
 *    motorlar. Satır kararı `computeDecisionsForRows` ile alınır.
 *  - Öncelik sütunları: app-main.js syncUnifiedPrioritiesForTable /
 *    applyUnifiedPriorityAnalysis ile aynı alanlar; revizyonlu satırların temel
 *    önceliği BLRevision.baselineRow gölge satırında aynı motorla hesaplanır.
 *
 * Satır verisi WS2a'nın 'cp-overview' veri kümesiyle paylaşılır (aynı anahtar,
 * aynı tarayıcı biçimi hazırlığı; ikinci 30k kopya tutulmaz). Hesap paylaşılan
 * satırlara alan YAZMAZ; değerler `current.out` haritasında durur.
 *
 * Barındırıcı (kullanıcı kapsamı + dil + bağlam) anahtarıyla küçük LRU'da tutulur.
 *
 * Yük: { dataset:{datasetKey,scopeKey,buffer?}, scopeKey, lang, since?, context }
 * Çıktı (version 2): { version, lang, token, delta, total, fields, rows:[[...]], removed:[id] }
 * version 2 (2026-12, CP Checklist kaldırıldı): satır demeti 8 alandır; checklist/orderKey/optionId yok.
 */
const crypto=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {createDecisionHost}=require('./overview-decision-host');
const {prepareCpRows}=require('./overview-row-prep');
const parseLib=require('../parse');
const {stringifyWithDates}=require('../json-dates');
const {applyIncrementalProjectionPatch,projectionPatchMatches}=require('../projection-row-patch');
const MAX_HOSTS=2,HISTORY=4;
// Satır demeti alanları; istemci (app-main.js applyCpComputedRow) aynı sırayı okur.
const FIELDS=Object.freeze(['id','priority','calculationStatus','trackingTags','priorityTags','actionReasons','signals','basePriority']);
const {COLUMNS_VERSION}=require('./cp-computed-service');
const hosts=new Map();
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');

function datasetFor(spec,deps,loads){
  const {cache,engine}=deps;
  let dataset=cache.get(spec.datasetKey);
  if(dataset)return dataset;
  if(spec.virtual)return virtualDataset(spec,deps,loads);
  if(!spec.buffer)return null;
  const started=performance.now();
  dataset=engine.decodeDataset(spec.buffer);spec.buffer=null;
  prepareCpRows(dataset.rows);
  cache.set(spec.datasetKey,spec.scopeKey,dataset);
  loads.cp=performance.now()-started;
  return dataset;
}

/* Bekleyen satır yaması (#1078 WS5): yeni projeksiyon nesli (sayfa önbelleği yeniden yazımı) beklenmeden
   işçideki son veri kümesine kaydedilen yamalar uygulanır. Gerçek yolla aynı dönüşüm zinciri:
   satır diske yazılan biçime (yerel gün tarihleri) serileştirilir → applyIncrementalProjectionPatch
   (server.js yeniden yazımıyla TEK tanım) → her yama arasında yine disk biçimi → işçi çözümü
   (normalizeRows) + prepareCpRows. Yalnız eşleşen satırlar kopyalanır; diğerleri aynı nesnedir.
   Satırlar yalnız temel veri kümesinde (kullanıcının yetki kapsamına süzülmüş projeksiyon) aranır:
   kapsam dışı sipariş yamada eşleşmez, veri kümesine girmez.
   spec.virtual: { baseKey, steps:[{ items:[{orderCode,patch}], context:{notesmap,noteColumnDefs,transitRules,delmap?} }] } */
const projectionDate=d=>{const p=n=>String(n).padStart(2,'0');return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;};
const diskJson=value=>stringifyWithDates(value,projectionDate);
function diskRow(row){
  return JSON.parse(diskJson(row));
}
function workerRow(raw,engine){
  const row=engine.prepareDataset([JSON.parse(diskJson(raw))]).rows[0];
  prepareCpRows([row]);
  return row;
}
const IDENTITY_FIELDS=['_id','_matchOcode','Order Code','C.Code','Model'];
function orderIndexOf(dataset){
  if(dataset.orderIndex)return dataset.orderIndex;
  const index=new Map();
  dataset.rows.forEach((row,i)=>{const key=parseLib.orderCodeKey(row&&row['Order Code']);if(!index.has(key))index.set(key,[]);index.get(key).push(i);});
  return dataset.orderIndex=index;
}
function virtualDataset(spec,{cache,engine},loads){
  const base=cache.get(spec.virtual.baseKey);
  if(!base)return null;
  const started=performance.now();
  const index=orderIndexOf(base),rows=base.rows.slice(),working=new Map();
  for(const step of Array.isArray(spec.virtual.steps)?spec.virtual.steps:[]){
    const context=step&&step.context||{};
    const overrides={notesmap:context.notesmap||{},noteColumnDefs:context.noteColumnDefs||[],transitRules:context.transitRules||[],delmap:context.delmap||null,cpRowStored:context.cpRowStored||null};
    for(const item of Array.isArray(step&&step.items)?step.items:[]){
      for(const i of index.get(parseLib.orderCodeKey(item&&item.orderCode))||[]){
        const current=working.has(i)?working.get(i):rows[i];
        if(!projectionPatchMatches(current,item))continue;
        const raw=working.has(i)?JSON.parse(diskJson(current)):diskRow(current);
        applyIncrementalProjectionPatch(raw,item.patch,overrides,true,{cpStored:true});
        working.set(i,raw);
      }
    }
  }
  const changedIds=new Set();let identityStable=true;
  for(const [i,raw] of working){
    const row=workerRow(raw,engine),before=rows[i];
    if(IDENTITY_FIELDS.some(key=>String((before&&before[key])??'')!==String(row[key]??'')))identityStable=false;
    rows[i]=row;changedIds.add(String(row&&row._id!=null?row._id:''));
  }
  const dataset={rows,haystacks:base.haystacks,bytes:base.bytes,orderIndex:index,
    virtual:{baseRows:new WeakRef(base.rows),changedIds,identityStable}};
  cache.set(spec.datasetKey,spec.scopeKey,dataset);
  loads.rowPatch={ms:performance.now()-started,rows:changedIds.size};
  return dataset;
}
/* Gerçek nesil doğrulaması: projeksiyon yeniden yazımının yamaladığı ham CP satırları işçi biçimine
   getirilir ve veri kümesindeki aynı _id satırının kaynak özetiyle karşılaştırılır. */
function verifyRows(dataset,rowsJson,engine){
  let list=[];try{list=JSON.parse(rowsJson||'[]');}catch(_){return {checked:0,mismatched:1,ids:['<parse>']};}
  const byId=new Map();for(const row of dataset.rows)if(row&&row._id!=null)byId.set(String(row._id),row);
  let checked=0,mismatched=0;const ids=[];
  for(const raw of Array.isArray(list)?list:[]){
    if(!raw||raw._id==null)continue;
    const id=String(raw._id),mine=byId.get(id);checked++;
    if(!mine||rowDigest(mine)!==rowDigest(workerRow(diskRow(raw),engine))){mismatched++;if(ids.length<10)ids.push(id);}
  }
  return {checked,mismatched,ids};
}

/* Karar bağlamı: değişirse barındırıcı yeniden kurulur. */
// Barındırıcının okumadığı arayüz tercihleri (tek tanım: overview-model-service createContextLoader).
// Bağlam yükleyicisi bunları zaten çıkarır; burada eski/doğrudan yüklerde de anahtara girmez.
const {UI_ONLY_ENTRY}=require('./overview-model-service');
function hostKeyOf(payload){
  const context=payload.context||{},entries={...(context.entries||{})};
  for(const key of Object.keys(entries))if(UI_ONLY_ENTRY.test(key))delete entries[key];
  return hash(JSON.stringify([payload.scopeKey||'',payload.lang==='en'?'en':'tr',String(context.userId||''),entries,
    context.managedRules||null,context.transitRules||[]]));
}

async function createEntry(payload){
  const host=await createDecisionHost({...payload.context,lang:payload.lang});
  if(!host||typeof host.decide!=='function')throw Object.assign(new Error('CP computed host failed to start'),{code:'CP_COMPUTED_HOST_FAILED'});
  return {host,history:[],current:null};
}

/* app-main.js computeFlags → applyFormulas gölge satırı (yalnız Ex→Retail ve LT). */
function shadowFormulas(win,transitRules){
  const BR=win.BLBusinessRules,Q=require('../../../public/read-model-query').internals;
  const ordinal=v=>{const d=Q.coerceDateLoose(v);return d?Math.trunc(Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000):null;};
  return shadow=>{
    const common=BR.computePriorityFlags({
      exFactory:shadow['Ex-factory'],retailDate:shadow['Retail Date'],inStoreDate:shadow['In-Store (Model Budget)'],
      antArrival:shadow['Ant. Arrival'],handoverDate:shadow['HANDOVER Tarihi'],shipConfirmationDate:shadow['Buying Son Onay Tarihi'],
      status:shadow['STATUS'],shortage:Number(shadow._logisticShortageQty)>0,shortageQty:shadow._logisticShortageQty,
      shortageNote:Number(shadow._logisticShortageQty)>0&&shadow._logisticAllPartialsInWarehouse===true,
      delType:shadow['Del. Type'],season:shadow.Season,country:shadow.Country,rules:transitRules,today:new Date(),
    },ordinal);
    const a=ordinal(shadow['OPD']),b=ordinal(shadow['Ex-factory']);
    shadow['Ex→Retail']=common.exr==null?'':common.exr;
    shadow['LT']=a==null||b==null?'':b-a;
  };
}

/* targets: yalnız bu satırlar hesaplanır (artımlı yol). */
function computeRows(entry,rows,transitRules,targets=null){
  const {host}=entry,win=host.window,OD=win.BLOrderDecisionEngine,Model=win.BLOverviewModel,Rev=win.BLRevision;
  const phases={};let started=performance.now();
  const list=targets||rows;
  const decision=host.decide(list.slice());
  phases.decisionMs=performance.now()-started;started=performance.now();
  const code=value=>Model.actionPriorityCode(value,OD);
  const out=new Map(),bases=[];
  for(const row of list){
    const analysis=decision&&decision.byRow?decision.byRow.get(row):null;
    out.set(row,{
      priority:code(analysis&&analysis.priority)||'ON_TRACK',
      calculationStatus:analysis&&analysis.calculationStatus||'KNOWN',
      trackingTags:Array.isArray(analysis&&analysis.trackingTags)?analysis.trackingTags.slice():[],
      priorityTags:Array.isArray(analysis&&analysis.priorityTags)?analysis.priorityTags.slice():[],
      actionReasons:analysis&&Array.isArray(analysis.actionReasons)?analysis.actionReasons.slice():[],
      signals:analysis&&Array.isArray(analysis.signals)?analysis.signals.slice():[],
      basePriority:null,
      // Yalnız artımlı plan için (aynı siparişin satırları birlikte yeniden hesaplanır); demete girmez.
      orderKey:analysis&&analysis.orderKey||'',
    });
    let revised=[];try{revised=Rev.revisedDateKeys(row)||[];}catch(_){revised=[];}
    if(revised.length)bases.push(row);
  }
  if(bases.length){
    const derive=shadowFormulas(win,transitRules);
    const shadows=bases.map(row=>Rev.baselineRow(row,derive));
    const baseResult=host.decide(shadows);
    shadows.forEach((shadow,index)=>{
      const analysis=baseResult&&baseResult.byRow?baseResult.byRow.get(shadow):null;
      const value=code(analysis&&analysis.priority)||'ON_TRACK';
      shadow['Priority']=value;out.get(bases[index]).basePriority=value;
    });
  }
  phases.priorityMs=performance.now()-started;
  return {out,phases};
}

/* Hesaplanmış sütunlar: barındırıcı + satır değerleri. Aynı veri kümesi ve aynı yerel gün
   için önceki sonuç yeniden kullanılır (pencere/yüzey sorguları
   her filtrede yeniden hesap yapmaz). Dönen: {dataset, entry, current, hostMs, loads, reused}
   ya da {missing:[...]}. current: {rows, out:Map(row→değerler), serialized:Map(id→demet JSON),
   digests:Map(id→özet), phases}. */
async function ensureComputed(payload,deps){
  const loads={};
  if(!payload||!payload.dataset)throw Object.assign(new Error('Invalid compute request'),{code:'COMPUTE_JOB_INVALID'});
  const dataset=datasetFor(payload.dataset,deps,loads);
  // warm: bu bağlamın barındırıcısı ve önceki sonucu işçide hazır (yeni nesil artımlı hesaplanır; servis bellek
  // tahminini buna göre verir — soğuk karar payı istenirse havuz boştaki işçiyi kapatıp barındırıcıyı düşürür).
  if(!dataset)return {missing:['cp'],warm:Boolean(payload.context&&hosts.get(hostKeyOf(payload))?.current)};
  if(!payload.context)return {missing:['context']};
  const verify=payload.verify&&typeof payload.verify.rowsJson==='string'?verifyRows(dataset,payload.verify.rowsJson,deps.engine):null;
  const key=hostKeyOf(payload);
  let entry=hosts.get(key),hostMs=0;
  // warmOnly (#1078 satır yaması): servis işi sıcak bellek tahminiyle gönderdi. Soğuk hesap (barındırıcı yok ya da
  // tam hesap gerekiyor) bu tahmini aşar; havuz işçiyi emekli eder ve bütün veri kümeleri/barındırıcılar düşer.
  // Bunun yerine hesap yapılmadan `cold` döner; servis aynı isteği soğuk tahminle yeniden gönderir.
  const cold=()=>({missing:['cp'],warm:false,cold:true});
  if(entry){hosts.delete(key);hosts.set(key,entry);}
  else if(payload.warmOnly)return cold();
  else{
    const hostStarted=performance.now();
    entry=await createEntry(payload);
    hostMs=performance.now()-hostStarted;
    hosts.set(key,entry);
    while(hosts.size>MAX_HOSTS)hosts.delete(hosts.keys().next().value);
  }
  const rows=dataset.rows;
  const signature=JSON.stringify([new Date().toDateString()]);
  if(entry.current&&entry.current.rows===rows&&entry.current.signature===signature)return {dataset,entry,current:entry.current,hostMs,loads,reused:true,verify};
  const transitRules=payload.context.transitRules||[];
  /* Satır kaynak özetleri yalnız yeni bir nesil geldiğinde (düzenleme) alınır; soğuk/tam hesap ödemez.
     Önceki neslin özeti hesaptan SONRA alınabilir: hesap paylaşılan satırlara alan yazmaz
     (parite testi değişen satır sayısının birebir eşitliğiyle bekçiler; varsayım bozulursa her satır
     değişmiş görünür ve tam hesaba düşülür — yanlış sonuç değil). */
  // Bekleyen satır yaması veri kümesi: değişen satırlar bilinir; kimlik ve diğer satırların özetleri önceki sonuçtan.
  const virtual=dataset.virtual,hinted=Boolean(virtual&&entry.current&&virtual.baseRows.deref()===entry.current.rows);
  const identity=hinted&&virtual.identityStable?entry.current.identity:sourceIdentity(rows);
  const previous=entry.current&&entry.current.signature===signature&&entry.current.identity===identity&&!payload.forceFull?entry.current:null;
  let source=null,sourceMs=0,changed=null;
  if(previous&&hinted){
    const sourceStarted=performance.now();
    changed=[...virtual.changedIds].filter(Boolean);
    if(previous.source){source=new Map(previous.source);for(const row of rows)if(virtual.changedIds.has(String(row&&row._id!=null?row._id:'')))source.set(String(row._id),rowDigest(row));}
    sourceMs=performance.now()-sourceStarted;
  }else if(previous){
    const sourceStarted=performance.now();
    if(!previous.source)previous.source=sourceDigests(previous.rows);
    source=sourceDigests(rows);
    changed=[];for(const [id,digest] of source)if(previous.source.get(id)!==digest)changed.push(id);
    sourceMs=performance.now()-sourceStarted;
  }
  const incremental=previous?incrementalPlan(previous,rows,changed):null;
  if(!incremental&&payload.warmOnly)return cold();
  if(virtual)virtual.baseRows=new WeakRef([]);
  const {out,phases}=incremental?(incremental.targets.length?computeRows(entry,rows,transitRules,incremental.targets):{out:new Map(),phases:{}}):computeRows(entry,rows,transitRules);
  if(source)phases.sourceMs=sourceMs;
  const serialized=new Map(),digests=new Map();
  for(const row of rows){
    const id=String(row&&row._id!=null?row._id:'');
    if(!id)continue;
    let v=out.get(row);
    if(!v&&incremental){
      // Etkilenmeyen satır: önceki değerler aynı kimlikle taşınır.
      const oldRow=incremental.oldById.get(id);
      v=previous.out.get(oldRow);out.set(row,v);
      serialized.set(id,previous.serialized.get(id));digests.set(id,previous.digests.get(id));
      continue;
    }
    const json=JSON.stringify([id,v.priority,v.calculationStatus,v.trackingTags,v.priorityTags,v.actionReasons,v.signals,v.basePriority]);
    serialized.set(id,json);digests.set(id,crypto.createHash('sha1').update(json).digest('base64'));
  }
  if(incremental){phases.incremental={changed:incremental.changed,targets:incremental.targets.length,...(hinted?{rowPatch:true}:{})};}
  entry.current={rows,signature,out,serialized,digests,phases,source,identity};
  return {dataset,entry,current:entry.current,hostMs,loads,reused:false,incremental:Boolean(incremental),verify};
}
/* Satırın kaynak özeti ve kimlik parmak izi (_id → satır kimliği). */
function rowDigest(row){return crypto.createHash('sha1').update(JSON.stringify(row)).digest('base64');}
function sourceDigests(rows){
  const digests=new Map();
  for(const row of rows){
    const id=String(row&&row._id!=null?row._id:'');
    if(!id)continue;
    digests.set(id,rowDigest(row));
  }
  return digests;
}
function sourceIdentity(rows){
  const identity=crypto.createHash('sha1');
  for(const row of rows){
    const id=String(row&&row._id!=null?row._id:'');
    if(!id)continue;
    identity.update(id+'\u0001'+String(row._matchOcode??'')+'\u0001'+String(row['Order Code']??'')+'\u0001'+String(row['C.Code']??'')+'\u0001'+String(row['Model']??'')+'\u0002');
  }
  return identity.digest('base64');
}
/* Artımlı plan: kaynağı değişen satırlar + aynı siparişin satırları (karar satırlar arası
   etkiler). Kimlik eşlemesi değiştiyse ya da değişim büyükse null (tam hesap). */
const INCREMENTAL_MAX=Number(process.env.BUYER_LOG_CP_INCREMENTAL_MAX)||2000;
function incrementalPlan(previous,rows,changed){
  if(changed.length>INCREMENTAL_MAX)return null;
  const oldById=new Map(),groups=new Map();
  const groupKeys=values=>values&&values.orderKey?['o:'+values.orderKey]:[];
  for(const row of previous.rows){
    const id=String(row&&row._id!=null?row._id:'');if(!id)continue;
    oldById.set(id,row);
    for(const key of groupKeys(previous.out.get(row))){if(!groups.has(key))groups.set(key,new Set());groups.get(key).add(id);}
  }
  const affected=new Set(changed);
  for(const id of changed)for(const key of groupKeys(previous.out.get(oldById.get(id))))for(const other of groups.get(key)||[])affected.add(other);
  if(affected.size>INCREMENTAL_MAX)return null;
  const targets=rows.filter(row=>affected.has(String(row&&row._id!=null?row._id:'')));
  return {targets,oldById,changed:changed.length};
}

async function execute(payload,deps){
  const started=performance.now();
  const computed=await ensureComputed(payload,deps);
  if(computed.missing)return {missing:computed.missing,warm:computed.warm,...(computed.cold?{cold:true}:{})};
  const {entry,current,hostMs,loads}=computed,rows=current.rows,serialized=current.serialized,digests=current.digests;
  // Delta, aynı barındırıcının aynı veri kümesi üzerindeki son HISTORY sonucundan birine göre
  // (istemci araya giren bağlam olayıyla bir sonucu atmış olabilir). Satır başına yalnız özet tutulur.
  // Delta: aynı barındırıcının son HISTORY sonucuna göre. Yeni nesilde (düzenleme sonrası) kimlik eşlemesi
  // (_id → satır) aynıysa delta geçerlidir; istemci yalnız değişen satırları alır.
  const previous=payload.since?entry.history.find(item=>item.token===payload.since&&item.identity===current.identity):null,delta=Boolean(previous);
  const parts=[],removed=[];
  for(const [id,json] of serialized)if(!delta||previous.digests.get(id)!==digests.get(id))parts.push(json);
  if(delta)for(const id of previous.digests.keys())if(!serialized.has(id))removed.push(id);
  const token=crypto.randomBytes(9).toString('base64url');
  // Eski neslin satırları tutulmaz (barındırıcı nesiller boyu yaşar; bellek bütçesi): kimlik parmak izi yeterli.
  entry.history.unshift({token,digests,identity:current.identity});entry.history.length=Math.min(entry.history.length,HISTORY);
  const lang=payload.lang==='en'?'en':'tr';
  const body=`{"version":${COLUMNS_VERSION},"lang":${JSON.stringify(lang)},"token":${JSON.stringify(token)},"delta":${delta?'true':'false'},"total":${serialized.size},"fields":${JSON.stringify(FIELDS)},"rows":[${parts.join(',')}],"removed":${JSON.stringify(removed)}}`;
  return {body,timing:{loadMs:loads.cp||0,queryMs:performance.now()-started-(loads.cp||0),totalMs:performance.now()-started,rows:rows.length,
    changed:parts.length,delta,reused:computed.reused,phases:{hostMs,...(computed.reused?{}:current.phases)},
    // Tanı: veri kümesi yeniden çözüldüyse (önbellekten düştüyse) kararlar baştan hesaplanır.
    datasetReloaded:Boolean(loads.cp),rowPatch:loads.rowPatch||null,datasetCache:typeof deps.cache.stats==='function'?deps.cache.stats():null},
    verify:computed.verify||null};
}
function clearHosts(){hosts.clear();}
function hostCount(){return hosts.size;}
module.exports={execute,ensureComputed,clearHosts,hostCount,hostKeyOf,UI_ONLY_ENTRY,FIELDS,COLUMNS_VERSION,MAX_HOSTS};
