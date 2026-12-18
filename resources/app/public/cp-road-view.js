/* Buyer Log — CP Yol görünümü (2026-12-18).
 * Tablo ve Rapor görünümüne ek üçüncü CP görünümü: her sipariş satırı ortak zaman
 * ekseninde bir yoldur; üzerinde Geliştirme → Üretim → Lojistik → Satış kilometre
 * taşları durur. Sistem tarihleri (OPD, Ex-F., Yükleme onayı, Handover, Antrepo,
 * In-Store, Retail) salt okunurdur; manuel taşlar (Dummy PO, LD, Kumaş, Aksesuar,
 * Fit / PPS / GS onay-yorum, Final inspection, Fabrika kapanışı, Diğer olay) ekipçe
 * paylaşılır ve taş bazlı karşılaştırmayla kaydedilir (/api/cp-road/milestones).
 * Resmî tatil ve üretim kapanışları Üretim takviminden bant olarak çizilir.
 * Satırlar tablonun o anki filtre, sıralama ve sayfa aralığından gelir; görünmeyen
 * sekmede çizim yapılmaz. Saf kurallar cp-road-engine.js'tedir (BLCpRoad).
 */
(function(root){
'use strict';
const doc=root.document;if(!doc)return;
const R=root.BLCpRoad;if(!R)return;
const MODE_KEY='buyerlog.cpRoadMode.v1',ZOOM_KEY='buyerlog.cpRoadZoom.v1';
const CHUNK=200,READ_BATCH=500,MAX_SPAN=800;
const ZOOMS=['fit','3','6','12'];
const PHASES=['dev','production','logistics','sales'];
const PHASE_LABELS={dev:{tr:'Geliştirme',en:'Development'},production:{tr:'Üretim',en:'Production'},logistics:{tr:'Lojistik',en:'Logistics'},sales:{tr:'Satış',en:'Sales'},other:{tr:'Diğer olaylar',en:'Other events'}};
const ANCHOR_LABELS={exFactory:{tr:'Ex-F.',en:'Ex-F.'},opd:{tr:'OPD',en:'OPD'}};

// appLang app-main.js'te global let bağıdır; pencere nesnesinin özelliği değildir.
const isEn=()=>{try{return typeof appLang!=='undefined'?appLang==='en':doc.documentElement.lang==='en';}catch(_){return false;}};
const L=(tr,en)=>isEn()?en:tr;
const T=pair=>pair?(isEn()?pair.en:pair.tr):'';
const lang=()=>isEn()?'en':'tr';
const esc=value=>String(value==null?'':value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const clean=value=>String(value==null?'':value).replace(/\s+/g,' ').trim();
const locale=()=>isEn()?'en-GB':'tr-TR';
const num=value=>Number(value||0).toLocaleString(locale());
function fmt(iso){if(!iso)return '—';const [y,m,d]=String(iso).split('-');return `${d}.${m}.${String(y).slice(-2)}`;}
const signed=n=>(n>0?'+':n<0?'−':'')+Math.abs(n);
const dayUnit=()=>L('g','d');
function relDays(n){if(n==null)return '';if(n===0)return L('bugün','today');return n>0?L(`${n} g sonra`,`in ${n} d`):L(`${-n} g önce`,`${-n} d ago`);}
function store(){return root.BLStorage||root.localStorage;}
function readStore(key){try{return store().getItem(key);}catch(_){return null;}}
function writeStore(key,value){try{if(value==null)store().removeItem(key);else store().setItem(key,value);}catch(_){}}
function headers(){return {'Content-Type':'application/json',...(root.BL_CLIENT_ID?{'X-Client-Id':root.BL_CLIENT_ID}:{})};}
function toast(message){try{if(typeof root.showToast==='function')root.showToast(message);}catch(_){}}
const todayIso=()=>R.isoDate(new Date());

let adapter=null,frame=0,limit=CHUNK,active=null,playEntrance=false;
let zoom=ZOOMS.includes(readStore(ZOOM_KEY))?readStore(ZOOM_KEY):'fit';
const cache=new Map(),loading=new Set(),failed=new Set();
let readGeneration=0;
let template=null,templateRequest=null,templateFailed=false;
const scopes=new Map();
let lanesByRef=new Map(),trackWidth=640;
let editor=null,templateDialog=null;

/* ---------- mod ---------- */
function isActive(){if(active===null)active=readStore(MODE_KEY)==='1';return active;}
function wrapOf(){return adapter?.table?.()?.closest?.('.tablewrap')||null;}
function host(create){
  const wrap=wrapOf();if(!wrap)return null;
  let el=wrap.querySelector(':scope > [data-cp-road-view]');
  if(el||!create)return el;
  el=doc.createElement('div');el.className='cpRoadView';el.dataset.cpRoadView='';
  // TR/EN metni görünüm kendisi çizer; genel çeviri sözlüğü (Antrepo/Depo eşanlamlıları) içeriğe dokunmaz.
  el.dataset.noI18n='';
  el.innerHTML='<div class="cpRoadBar"><b data-road-title></b><span class="cpRoadCount" data-road-count></span>'+
    '<span class="cpRoadZoom" role="group" data-road-zoom></span><span class="cpRoadLegend" data-road-legend></span>'+
    '<span class="cpRoadBarActions"><button type="button" class="tbtn" data-road-template></button><button type="button" class="tbtn" data-road-exit></button></span></div>'+
    '<div class="cpRoadNotice" data-road-notice hidden></div><div class="cpRoadAxisRow" data-road-axis></div><div class="cpRoadLanes" data-road-lanes></div>';
  wrap.appendChild(el);
  el.addEventListener('click',event=>{
    if(event.target.closest('[data-road-exit]')){setMode(false);return;}
    const z=event.target.closest('[data-road-zoom-value]');
    if(z){zoom=z.dataset.roadZoomValue;writeStore(ZOOM_KEY,zoom==='fit'?null:zoom);render();return;}
    if(event.target.closest('[data-road-template]')){void openTemplate(event.target.closest('[data-road-template]'));return;}
    if(event.target.closest('[data-road-retry]')){invalidate();return;}
    if(event.target.closest('[data-road-more]')){limit+=CHUNK;render();return;}
    const lane=event.target.closest('[data-road-ref]');
    if(lane)void openEditor(lane.dataset.roadRef,lane);
  });
  el.addEventListener('keydown',event=>{
    if(event.key!=='Enter'&&event.key!==' ')return;
    const lane=event.target.closest?.('[data-road-ref]');
    if(!lane||event.target!==lane)return;
    event.preventDefault();void openEditor(lane.dataset.roadRef,lane);
  });
  return el;
}
function setMode(on){
  on=Boolean(on);active=on;writeStore(MODE_KEY,on?'1':null);limit=CHUNK;
  const el=host(false),wrap=wrapOf();
  if(on){playEntrance=true;readGeneration++;cache.clear();failed.clear();render();}
  else{if(el)el.hidden=true;wrap?.classList.remove('cpRoadMode');closeEditor();}
  try{adapter?.changed?.(on);}catch(_){}
  return true;
}
function toggle(){return setMode(!isActive());}
function register(value){adapter=value;if(isActive())schedule();}
function flush(){
  frame=0;
  if(!adapter||!isActive())return;
  if(doc.body?.dataset?.activeTab!=='cp')return; // Sekme açılınca tablo yeniden çizilir ve buraya döner.
  render();
}
function schedule(){
  if(!isActive())return;
  if(!frame)frame=root.requestAnimationFrame?root.requestAnimationFrame(flush):root.setTimeout(flush,0);
}
function invalidate(){readGeneration++;cache.clear();loading.clear();failed.clear();schedule();if(editor&&!editor.saving)void refreshEditor();}
function invalidateTemplate(){template=null;templateFailed=false;schedule();}

/* ---------- veri ---------- */
function dateIso(value){if(value==null||value==='')return '';try{return adapter?.dateIso?adapter.dateIso(value)||'':R.isoDate(value);}catch(_){return '';}}
function canonical(row,id){const F=root.BLCanonicalFields;try{return F?F.value(row,'cp',id):undefined;}catch(_){return undefined;}}
// Ortak alanlar kanonik kimlikle; CP'ye özgü lojistik alanlar CP satır anahtarıyla okunur.
function factsOf(row){
  return {
    opd:dateIso(canonical(row,'orderPlacementDate')),exFactory:dateIso(canonical(row,'exFactory')),
    originalExFactory:dateIso(row&&row['Original Ex-factory']),loading:dateIso(row&&row['Buying Son Onay Tarihi']),
    handover:dateIso(row&&row['HANDOVER Tarihi']),arrival:dateIso(row&&row['Ant. Arrival']),
    inStore:dateIso(canonical(row,'inStore')),retail:dateIso(canonical(row,'retailDate')),
  };
}
function plmOf(row){
  const api=root.BLPlmSampleRequests;if(!api)return {};
  try{return api.orderMilestones(api.plmIdOfRow(row,'cp'),api.rowStage(row))||{};}catch(_){return {};}
}
function identityOf(row){const id=adapter.identity(row)||{};return {orderCode:id.orderCode,model:clean(id.model),ccode:clean(id.ccode)};}
const identityComplete=id=>Boolean(id.orderCode&&id.model&&id.ccode);
function canEditRow(row){try{return Boolean(adapter.serverBacked?.())&&adapter.canEdit(row)!==false;}catch(_){return false;}}

function requestMissing(lanes){
  if(!adapter.serverBacked?.())return;
  const want=[];
  for(const lane of lanes){
    if(cache.has(lane.ref)||loading.has(lane.ref)||failed.has(lane.ref))continue;
    const id=identityOf(lane.row);
    if(!identityComplete(id)){cache.set(lane.ref,{});continue;}
    want.push({ref:lane.ref,...id});if(want.length>=READ_BATCH)break;
  }
  if(!want.length)return;
  const generation=readGeneration;
  want.forEach(item=>loading.add(item.ref));
  root.fetch('/api/cp-road/milestones/read',{method:'POST',headers:headers(),body:JSON.stringify({items:want})})
    .then(response=>response.ok?response.json():Promise.reject(new Error('read '+response.status)))
    .then(data=>{
      if(generation!==readGeneration)return;
      const got=new Map((Array.isArray(data&&data.items)?data.items:[]).map(item=>[String(item.ref),item.milestones]));
      // Yanıtta olmayan satır: görülemeyen sipariş ya da kaydı yok → boş.
      for(const item of want)cache.set(item.ref,R.normalizeEntries(got.get(item.ref)));
    })
    .catch(err=>{if(generation===readGeneration)want.forEach(item=>failed.add(item.ref));console.warn('[CP Yol] kilometre taşları okunamadı',err);})
    .finally(()=>{want.forEach(item=>loading.delete(item.ref));schedule();});
}
async function readOne(lane){
  const id=identityOf(lane.row);
  if(!adapter.serverBacked?.()||!identityComplete(id))return cache.get(lane.ref)||{};
  const response=await root.fetch('/api/cp-road/milestones/read',{method:'POST',headers:headers(),body:JSON.stringify({items:[{ref:lane.ref,...id}]})});
  if(!response.ok)throw new Error('read '+response.status);
  const data=await response.json();
  const item=(data.items||[]).find(entry=>String(entry.ref)===lane.ref);
  const entries=R.normalizeEntries(item&&item.milestones);
  cache.set(lane.ref,entries);failed.delete(lane.ref);
  return entries;
}
function ensureTemplate(force){
  if(templateRequest)return templateRequest;
  if(template&&!force)return Promise.resolve(template);
  if(!adapter?.serverBacked?.()){template={value:null,revision:0,example:true};return Promise.resolve(template);}
  templateRequest=root.fetch('/api/cp-road/template',{cache:'no-store'})
    .then(response=>response.ok?response.json():Promise.reject(new Error('template '+response.status)))
    .then(data=>{template={value:R.normalizeTemplate(data.template),revision:Number(data.revision)||0,example:data.example===true};templateFailed=false;return template;})
    .catch(err=>{templateFailed=true;console.warn('[CP Yol] T&A şablonu okunamadı',err);template=template||{value:{items:{},shiftToWorkday:true},revision:0,example:false,failed:true};return template;})
    .finally(()=>{templateRequest=null;schedule();});
  return templateRequest;
}

/* ---------- üretim takvimi: kapsam (ülke + üretici kapanışı) ---------- */
function scopeOf(row){
  const runtime=root.BLProductionCalendarRuntime;
  let country='',makers=[];
  try{country=runtime?runtime.rowCountry(row,'cp'):'';makers=runtime?runtime.rowMakers(row,'cp'):[];}catch(_){}
  const key=country+'|'+(runtime&&country?runtime.makerKeys(makers).join('~'):'');
  let scope=scopes.get(key);
  if(scope)return scope;
  const days=new Map(),bands=new Map();
  const info=iso=>{
    if(!runtime||!country)return null;
    if(days.has(iso))return days.get(iso);
    let out=null;
    try{
      const r=runtime.assess(country,iso,{makers}).result;
      if(r)out={level:r.level,label:r.level==='closure'?(r.closures||[]).map(item=>clean(item.label)||L('Kapanış dönemi','Closure period')).join(', '):(r.holidays||[]).map(item=>clean(item.name)).join(', ')};
    }catch(_){out=null;}
    days.set(iso,out);return out;
  };
  scope={key,country,info,bands,calendar:country?{isOff:iso=>info(iso)}:null};
  scopes.set(key,scope);
  return scope;
}
function bandsOf(scope,axis){
  if(!scope.country)return [];
  const id=axis.min+'|'+axis.max;
  if(!scope.bands.has(id))scope.bands.set(id,R.offBands(R.fromOrdinal(axis.min),R.fromOrdinal(axis.max),scope.info,MAX_SPAN+60));
  return scope.bands.get(id);
}

/* ---------- eksen ---------- */
function axisOf(lanes,today){
  const t=R.ordinal(today);
  let lo=t,hi=t;
  for(const lane of lanes){const span=lane.road.span;if(!span)continue;lo=Math.min(lo,R.ordinal(span.min));hi=Math.max(hi,R.ordinal(span.max));}
  let min,max;
  if(zoom==='fit'){
    min=lo-5;max=hi+7;
    if(max-min<45){const pad=45-(max-min);min-=Math.floor(pad/2);max+=Math.ceil(pad/2);}
    if(max-min>MAX_SPAN){min=Math.max(min,t-Math.round(MAX_SPAN*.45));max=min+MAX_SPAN;}
  }else{
    const length=Math.round(Number(zoom)*30.44);
    min=t-Math.round(length*.3);max=min+length;
  }
  const x=o=>(o-min)/(max-min)*100;
  return {min,max,x,ticks:ticksOf(min,max)};
}
function ticksOf(min,max){
  const out=[],start=new Date(R.fromOrdinal(min)+'T00:00:00Z');
  let y=start.getUTCFullYear(),m=start.getUTCMonth()+1;
  for(let i=0;i<40;i++){
    if(m>11){m=0;y++;}
    const o=Math.round(Date.UTC(y,m,1)/86400000);
    if(o>max)break;
    out.push({o,y,m});m++;
  }
  const step=out.length>14?Math.ceil(out.length/12):1;
  return out.filter((_,i)=>i%step===0);
}
const pct=value=>(Math.round(value*100)/100)+'%';
function tickLabel(tick,first){
  const text=new Date(Date.UTC(tick.y,tick.m,1)).toLocaleDateString(locale(),{month:'short',timeZone:'UTC'});
  return tick.m===0||first?text+' '+String(tick.y).slice(-2):text;
}

/* ---------- metin ---------- */
function milestoneLabel(id,entry,short){
  const item=R.BY_ID[id];if(!item)return id;
  if(item.custom&&entry&&clean(entry.label))return clean(entry.label);
  return T(short?item.short:item.label);
}
function statusText(m){
  if(m.source==='system')return m.status==='done'?L('Gerçekleşti','Happened'):L('Planlı','Planned');
  if(m.status==='overdue')return L('Hedef geçti','Past target');
  if(m.status==='unrecorded')return L('Kayıt yok','No record');
  if(m.status==='pending')return L('Bekleniyor','Pending');
  if(m.status==='planned')return L('Planlı','Planned');
  return R.statusLabel(m.id,m.status,lang())||m.status;
}
function nodeTitle(m){
  const parts=[milestoneLabel(m.id,m,false),statusText(m)];
  if(m.date)parts.push(fmt(m.date));
  if(m.target&&m.target.date)parts.push(L('Hedef','Target')+' '+fmt(m.target.date)+(m.delta!=null&&m.delta!==0?` (${signed(m.delta)} ${dayUnit()})`:''));
  if(m.source==='plm')parts.push('PLM');
  if(m.note)parts.push(m.note);
  if(m.byName)parts.push(m.byName);
  return parts.join(' · ');
}
function resultOf(road){
  const s=road.summary,label=id=>milestoneLabel(id,road.milestones.find(m=>m.id===id),true);
  let head,tone;
  if(s.failed.length){tone='late';head=s.failed.map(id=>label(id)+' '+R.statusLabel(id,'failed',lang())).join(', ');}
  else if(s.overdue.length){tone='late';const names=s.overdue.slice(0,2).map(label).join(', ')+(s.overdue.length>2?` +${s.overdue.length-2}`:'');head=L(`${s.overdue.length} gecikmiş`,`${s.overdue.length} overdue`)+': '+names;}
  else if(s.next){tone=s.next.days!=null&&s.next.days<=7?'warn':'muted';head=L('Sıradaki','Next')+': '+label(s.next.id)+' · '+relDays(s.next.days);}
  else if(s.total&&s.done===s.total){tone='ok';head=L('Taşlar tamam','Milestones done');}
  else{tone='muted';head='—';}
  const detail=[];
  if(s.total)detail.push(L(`${s.done}/${s.total} tamam`,`${s.done}/${s.total} done`));
  if(s.exShift)detail.push(`Ex-F. ${signed(s.exShift)} ${dayUnit()}`);
  if(s.late.length)detail.push(L(`${s.late.length} geç onay`,`${s.late.length} late`));
  for(const w of s.warnings)detail.push(T(w));
  return {tone,head,detail:detail.join(' · ')};
}

/* ---------- şerit ---------- */
function phaseSections(road,axis){
  const starts=[];
  for(const phase of PHASES){
    const points=road.milestones.filter(m=>m.phase===phase&&!R.BY_ID[m.id]?.custom).map(m=>R.ordinal(m.date||(m.target&&m.target.date))).filter(v=>v!=null);
    if(points.length)starts.push({phase,a:Math.min(...points),z:Math.max(...points)});
  }
  return starts.map((item,i)=>({phase:item.phase,a:item.a,b:i+1<starts.length?Math.max(item.a,starts[i+1].a):item.z}))
    .map(item=>({...item,a:Math.max(axis.min,item.a),b:Math.min(axis.max,item.b)})).filter(item=>item.b>=item.a);
}
function placeLabels(items){
  // Soldan sağa açgözlü yerleşim; sığmayan etiket düşer (taşın ipucunda ve düzenleyicide kalır).
  const out=[];let end=-Infinity;
  const ordered=[...items].sort((p,q)=>p.pos-q.pos);
  for(const item of ordered){
    const width=(item.text.length*6.2+8)/Math.max(trackWidth,160)*100;
    let left=item.pos-width/2,edge='';
    if(left<0){left=item.pos;edge=' is-start';}
    if(left+width>100){left=item.pos-width;edge=' is-end';}
    if(left<end+0.6)continue;
    end=left+width;out.push({...item,edge});
  }
  return out;
}
function trackHtml(lane,axis,today,options={}){
  const {road}=lane,x=axis.x,t=R.ordinal(today);
  const inside=o=>o!=null&&o>=axis.min&&o<=axis.max;
  let html='';
  for(const tick of axis.ticks)html+=`<span class="cpRoadTick" style="left:${pct(x(tick.o))}"></span>`;
  // Bugün ve Retail çizgileri yolun ve taşların ALTINDA kalır (taş ipucu erişilebilir olsun).
  const retail=R.ordinal(lane.facts.retail);
  if(inside(retail))html+=`<span class="cpRoadMark is-retail" style="left:${pct(x(retail))}" title="${esc('Retail '+fmt(lane.facts.retail))}"></span>`;
  if(inside(t))html+=`<span class="cpRoadMark is-today" style="left:${pct(x(t))}" title="${esc(L('Bugün','Today')+' '+fmt(today))}"></span>`;
  const nodeXs=road.milestones.map(m=>R.ordinal(m.date)??R.ordinal(m.target&&m.target.date)).filter(inside).map(x);
  // Yol: süreç bölümleri; bugünden sonrası açık tonda (henüz yürünmedi). Süreç adı yalnız taş olmayan boş alana yazılır.
  for(const section of phaseSections(road,axis)){
    const label=T(PHASE_LABELS[section.phase]);
    const pieces=[];
    if(section.a<t)pieces.push({a:section.a,b:Math.min(section.b,t),future:false});
    if(section.b>t)pieces.push({a:Math.max(section.a,t),b:section.b,future:true});
    if(!pieces.length)pieces.push({a:section.a,b:section.b,future:section.a>t});
    const widest=pieces.reduce((p,q)=>q.b-q.a>p.b-p.a?q:p);
    for(const piece of pieces){
      const w=x(piece.b)-x(piece.a),labelW=(label.length*6.2+12)/Math.max(trackWidth,160)*100,mid=x(piece.a)+w/2;
      const free=piece===widest&&w>labelW&&!nodeXs.some(p=>p>mid-labelW/2-.8&&p<mid+labelW/2+.8);
      html+=`<span class="cpRoadSeg is-${section.phase}${piece.future?' is-next':''}" style="left:${pct(x(piece.a))};width:${pct(Math.max(w,.4))}" title="${esc(label)}">${free?`<em>${esc(label)}</em>`:''}</span>`;
    }
  }
  // Resmî tatil ve kapanışlar yolun üzerinde "yol çalışması" gibi işlenir: takvim gürültüsü satırı kaplamaz;
  // yalnız bu siparişin yolunun uzandığı aralıkta çizilir (yol öncesi/sonrası tatil o sipariş için ilgisizdir).
  const spanLo=road.span?R.ordinal(road.span.min)-3:null,spanHi=road.span?R.ordinal(road.span.max)+4:null;
  for(const band of spanLo==null?[]:bandsOf(lane.scope,axis)){
    const a=Math.max(spanLo,R.ordinal(band.from)),b=Math.min(spanHi,R.ordinal(band.to)+1);
    if(b<=a)continue;
    const kind=band.level==='closure'?L('Üretim kapanışı','Production closure'):L('Resmî tatil','Public holiday');
    html+=`<span class="cpRoadBand is-${band.level}" style="left:${pct(x(a))};width:${pct(Math.max(x(b)-x(a),.25))}" title="${esc(kind+': '+fmt(band.from)+(band.to!==band.from?' – '+fmt(band.to):'')+(band.labels.length?' · '+band.labels.join(', '):''))}"></span>`;
  }
  for(const period of road.periods){
    const a=Math.max(axis.min,R.ordinal(period.from)),b=Math.min(axis.max,R.ordinal(period.to)+1);
    if(b<=a)continue;
    html+=`<span class="cpRoadBand is-period" style="left:${pct(x(a))};width:${pct(Math.max(x(b)-x(a),.25))}" title="${esc(L('Fabrika kapanışı','Factory closure')+': '+fmt(period.from)+' – '+fmt(period.to)+(period.note?' · '+period.note:''))}"></span>`;
  }
  const top=[],bottom=[];
  for(const m of road.milestones){
    const actual=R.ordinal(m.date),target=R.ordinal(m.target&&m.target.date);
    const at=actual!=null?actual:target;
    if(!inside(at))continue;
    // Kayma çizgisi yalnız gecikmede çizilir; erken çizgi yalnız Ex-F. revizyonunda anlamlıdır
    // (aylarca erken onay ya da Retail öncesi Antrepo tamponu gürültüdür).
    const slip=actual!=null&&target!=null&&(actual>target||(actual<target&&m.id==='exFactory'));
    if(slip){
      const a=Math.max(axis.min,Math.min(actual,target)),b=Math.min(axis.max,Math.max(actual,target));
      html+=`<span class="cpRoadSlip is-${actual>target?'late':'early'}" style="left:${pct(x(a))};width:${pct(Math.max(x(b)-x(a),.2))}"></span>`;
      if(inside(target))html+=`<span class="cpRoadTarget" style="left:${pct(x(target))}" title="${esc(L('Hedef','Target')+' '+fmt(m.target.date))}"></span>`;
    }
    const shape=m.source==='system'?'is-fact':m.type==='event'?'is-event':'is-gate';
    const where=actual==null?' is-target':'';
    html+=`<span class="cpRoadNode ${shape} is-${m.tone} is-${m.status}${where}" style="left:${pct(x(at))}" title="${esc(nodeTitle(m))}"></span>`;
    (m.source==='system'?bottom:top).push({pos:x(at),text:milestoneLabel(m.id,m,true),tone:m.tone});
  }
  for(const item of placeLabels(top))html+=`<span class="cpRoadLabel is-top is-${item.tone}${item.edge}" style="left:${pct(item.pos)}">${esc(item.text)}</span>`;
  for(const item of placeLabels(bottom))html+=`<span class="cpRoadLabel is-bottom${item.edge}" style="left:${pct(item.pos)}">${esc(item.text)}</span>`;
  const aria=road.milestones.filter(m=>m.date||m.target&&m.target.date).map(nodeTitle).join('; ');
  return `<div class="cpRoadTrack${options.large?' is-large':''}" role="img" aria-label="${esc(aria||L('Kilometre taşı yok','No milestones'))}">${html}</div>`;
}
function laneInfo(row){
  const read=key=>clean(row&&row[key]);
  const code=read('Order Code'),model=read('Model Name'),color=[read('C.Code'),read('Colour')].filter(Boolean).join(' ');
  const meta=[color,read('Country'),read('Manufacturer')].filter(Boolean).join(' · ');
  return {title:[code,model].filter(Boolean).join(' · ')||'—',meta};
}
function laneHtml(lane,axis,today){
  const info=laneInfo(lane.row),result=resultOf(lane.road);
  const state=failed.has(lane.ref)?`<small class="cpRoadState is-late">${esc(L('Taşlar okunamadı','Milestones unavailable'))}</small>`:
    loading.has(lane.ref)&&!cache.has(lane.ref)?`<small class="cpRoadState">${esc(L('Taşlar yükleniyor…','Loading milestones…'))}</small>`:'';
  return `<div class="cpRoadLane is-${result.tone}" data-road-ref="${esc(lane.ref)}" role="button" tabindex="0" aria-label="${esc(info.title+' — '+L('kilometre taşlarını aç','open milestones'))}">`+
    `<div class="cpRoadInfo"><strong>${esc(info.title)}</strong><small>${esc(info.meta||'—')}</small>${state}</div>`+
    trackHtml(lane,axis,today)+
    `<div class="cpRoadResult"><b class="is-${result.tone}">${esc(result.head)}</b>${result.detail?`<small>${esc(result.detail)}</small>`:''}</div></div>`;
}
function axisHtml(axis,today){
  const t=R.ordinal(today);
  const ticks=axis.ticks.map((tick,i)=>{const p=axis.x(tick.o);return `<span class="cpRoadTickLabel${p>92?' is-end':''}" style="left:${pct(p)}">${esc(tickLabel(tick,i===0))}</span>`;}).join('');
  const now=t>=axis.min&&t<=axis.max?`<span class="cpRoadNowLabel${axis.x(t)>88?' is-end':''}" style="left:${pct(axis.x(t))}">${esc(L('Bugün','Today'))}</span>`:'';
  return `<span class="cpRoadHead">${esc(L('Sipariş · model','Order · style'))}</span><div class="cpRoadAxis" aria-hidden="true">${ticks}${now}</div><span class="cpRoadHead is-end">${esc(L('Durum','Status'))}</span>`;
}
function legendHtml(){
  const item=(cls,text)=>`<span><i class="cpRoadKey ${cls}"></i>${esc(text)}</span>`;
  return item('is-ok',L('Onaylı / zamanında','Approved / on time'))+item('is-late',L('Geç / fail','Late / failed'))+item('is-warn',L('Yorum / açık','Comment / open'))+
    item('is-muted',L('Hedef','Target'))+item('is-holiday',L('Resmî tatil','Holiday'))+item('is-closure',L('Kapanış','Closure'));
}
function lanesOf(rows){
  const seen=new Set(),lanes=[];
  for(const row of rows||[]){const ref=String(adapter.ref(row)||'');if(!ref||seen.has(ref))continue;seen.add(ref);lanes.push({row,ref});}
  return lanes;
}
function buildLane(lane,today){
  lane.facts=factsOf(lane.row);lane.scope=scopeOf(lane.row);lane.plm=plmOf(lane.row);
  const tpl=template&&template.value?template.value:{items:{},shiftToWorkday:true};
  lane.road=R.buildRoad({facts:lane.facts,entries:cache.get(lane.ref)||{},plm:lane.plm,template:tpl,today,calendar:tpl.shiftToWorkday?lane.scope.calendar:null});
  return lane;
}
function render(){
  if(!adapter)return;
  const el=host(true);if(!el)return;
  const wrap=el.parentElement;
  if(!wrap.classList.contains('cpRoadMode'))wrap.classList.add('cpRoadMode');
  if(el.hidden)el.hidden=false;
  let rows=[];try{rows=adapter.rows()||[];}catch(err){console.warn('[CP Yol] satırlar alınamadı',err);}
  const lanes=lanesOf(rows),today=todayIso();
  void ensureTemplate();
  const shown=lanes.slice(0,limit);
  requestMissing(shown);
  const measured=el.querySelector('.cpRoadLane .cpRoadTrack')?.clientWidth;if(measured)trackWidth=measured;
  shown.forEach(lane=>buildLane(lane,today));
  lanesByRef=new Map(shown.map(lane=>[lane.ref,lane]));
  const axis=axisOf(shown,today);
  el.querySelector('[data-road-title]').textContent=L('Yol görünümü','Road view');
  let total=lanes.length;try{total=Number(adapter.total?.())||lanes.length;}catch(_){}
  el.querySelector('[data-road-count]').textContent=`${num(lanes.length)} / ${num(total)} `+L('satır · geçerli filtre, sıralama ve sayfa','rows · current filters, sorting and page');
  el.querySelector('[data-road-zoom]').setAttribute('aria-label',L('Zaman aralığı','Time range'));
  el.querySelector('[data-road-zoom]').innerHTML=ZOOMS.map(value=>`<button type="button" class="tbtn" data-road-zoom-value="${value}" aria-pressed="${zoom===value}">${esc(value==='fit'?L('Sığdır','Fit'):L(`${value} ay`,`${value} mo`))}</button>`).join('');
  el.querySelector('[data-road-legend]').innerHTML=legendHtml();
  const tplButton=el.querySelector('[data-road-template]');
  tplButton.textContent=L('T&A şablonu','T&A template');
  tplButton.title=L('Kilometre taşı hedeflerini Ex-F. / OPD tarihine göre üreten ekip şablonu','Team template that derives milestone targets from the Ex-F. / OPD date');
  el.querySelector('[data-road-exit]').textContent=L('Tablo görünümüne dön','Back to table view');
  const notice=el.querySelector('[data-road-notice]'),notes=[];
  if(!adapter.serverBacked?.())notes.push(esc(L('Manuel kilometre taşları sunucu bağlantısıyla okunur ve kaydedilir; şu an yalnız sistem tarihleri gösteriliyor.','Manual milestones are read and saved through the server connection; only system dates are shown now.')));
  if(failed.size)notes.push(esc(L('Bazı satırların kilometre taşları okunamadı.','Milestones of some rows could not be read.'))+` <button type="button" class="tbtn" data-road-retry>${esc(L('Yeniden dene','Retry'))}</button>`);
  if(templateFailed)notes.push(esc(L('T&A şablonu okunamadı; hedefler gösterilmiyor.','The T&A template could not be read; targets are not shown.')));
  else if(template&&template.example)notes.push(esc(L('Hedefler örnek T&A şablonundan hesaplanıyor; ekip kuralınıza göre “T&A şablonu”ndan düzenleyin.','Targets come from the example T&A template; adjust them under “T&A template” to match your team rule.')));
  const noticeHtml=notes.join(' · ');
  if(notice._html!==noticeHtml){notice.innerHTML=noticeHtml;notice._html=noticeHtml;}
  notice.hidden=!noticeHtml;
  el.querySelector('[data-road-axis]').innerHTML=axisHtml(axis,today);
  const rest=lanes.length-shown.length;
  el.querySelector('[data-road-lanes]').innerHTML=shown.length?shown.map(lane=>laneHtml(lane,axis,today)).join('')+
    (rest>0?`<div class="cpRoadMore"><button type="button" class="tbtn" data-road-more>${esc(L('Daha fazla göster','Show more'))} · ${num(rest)} ${esc(L('satır kaldı','rows left'))}</button></div>`:''):
    `<div class="cpRoadEmpty">${esc(L('Gösterilecek satır yok.','No rows to display.'))}</div>`;
  if(playEntrance){playEntrance=false;if(root.BLMotionPlus?.enabled?.())root.BLMotionPlus.play('overlay',el.querySelector('[data-road-lanes]'));}
}

/* ---------- düzenleyici ---------- */
const FIELDS=['date','until','target','status','note','label'];
function groupsOf(){
  const groups=[...PHASES.map(phase=>({id:phase,items:R.CATALOG.filter(item=>item.phase===phase&&!item.custom)})),{id:'other',items:R.CATALOG.filter(item=>item.custom)}];
  return groups.filter(group=>group.items.length);
}
/* Taslak yalnız kullanıcının dokunduğu taşları tutar. Dokunulmayan satır her çizimde
   sunucudaki güncel kayıttan gelir; böylece canlı yenilemeden sonra eski değer
   "değişiklik" sayılıp başkasının yeni kaydını ezemez. */
function captureDraft(){
  if(!editor)return;
  editor.overlay.querySelectorAll('[data-road-edit-id]').forEach(row=>{
    const id=row.dataset.roadEditId,raw={};
    if(!editor.touched.has(id))return;
    // Uygulama tarih alanlarını GG.AA.YY metin kopyasıyla zenginleştirir (data-f kopyalanır);
    // değerin kaynağı gizli yerel type=date alanıdır.
    row.querySelectorAll('[data-f]:not(.dateKeyboardInput)').forEach(input=>{raw[input.dataset.f]=input.value;});
    editor.draft[id]=raw;
  });
}
function rawOf(id){
  if(editor.draft[id])return editor.draft[id];
  const base=(cache.get(editor.ref)||{})[id]||{};
  const raw={};FIELDS.forEach(key=>{raw[key]=base[key]||'';});
  return raw;
}
function cleanRaw(raw){
  const out={};
  for(const key of FIELDS){const value=clean(raw&&raw[key]);if(value)out[key]=value;}
  return Object.keys(out).length?out:null;
}
const contentOf=(id,value)=>JSON.stringify(R.validateEntry(id,value||null).value);
function stampText(entry){
  if(!entry||!(entry.byName||entry.at))return '';
  const at=entry.at?new Date(entry.at):null;
  const when=at&&Number.isFinite(at.getTime())?at.toLocaleString(locale(),{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
  return [entry.byName,when].filter(Boolean).join(' · ');
}
function historyText(id,entry){
  const list=Array.isArray(entry&&entry.history)?entry.history:[];
  return list.map(item=>[R.statusLabel(id,item.status,lang())||'',fmt(item.date),item.byName||''].filter(value=>value&&value!=='—').join(' · ')).filter(Boolean).join('\n');
}
const PLM_STATES={approved:{tr:'Onaylı',en:'Approved'},open:{tr:'Açık',en:'Open'},rejected:{tr:'Reddedildi',en:'Rejected'},cancelled:{tr:'İptal',en:'Cancelled'}};
// PLM numune kanıtı: manuel kayıt olsa da bilgi olarak gösterilir (manuel kayıt önceliklidir).
function evidenceText(item,lane){
  const ev=item&&item.plm&&lane.plm?lane.plm[item.plm]:null;
  if(!ev||typeof ev!=='object'||!ev.state)return '';
  return 'PLM: '+[T(PLM_STATES[ev.state])||ev.state,ev.date?fmt(R.isoDate(ev.date)):'',ev.requestCode,ev.statusName].filter(Boolean).join(' · ');
}
function targetHint(m){
  const target=m&&m.target;
  if(!target||!target.date||target.source==='manual')return '';
  if(target.source==='template'){
    const anchor=T(ANCHOR_LABELS[target.anchor])||target.anchor;
    let text=L('Şablon','Template')+': '+fmt(target.date)+` (${anchor} ${signed(target.offset)} ${dayUnit()})`;
    if(target.shiftedFrom)text+=' · '+L(`${fmt(target.shiftedFrom)} çalışılmayan gün`,`${fmt(target.shiftedFrom)} is a non-working day`);
    return text;
  }
  return '';
}
function editRowHtml(item,lane,base,readOnly){
  const m=lane.road.milestones.find(entry=>entry.id===item.id)||null;
  const label=esc(T(item.label));
  if(!item.editable){
    const evidence=evidenceText(item,lane);
    const value=m?(m.date?fmt(m.date):'—'):'—';
    const extra=item.id==='exFactory'&&lane.facts.originalExFactory&&lane.facts.originalExFactory!==lane.facts.exFactory?L('Orijinal','Original')+' '+fmt(lane.facts.originalExFactory)+(m&&m.delta!=null?` (${signed(m.delta)} ${dayUnit()})`:''):
      item.id==='arrival'&&m&&m.delta!=null?L('Retail farkı','Retail gap')+` ${signed(m.delta)} ${dayUnit()}`:'';
    return `<tr class="cpRoadEditRow is-system"><th scope="row">${label}<small>${esc(item.source==='plm'?'PLM':L('Sistem','System'))}</small></th>`+
      `<td>${m&&m.target&&m.target.source!=='original'&&m.target.source!=='retail'?esc(fmt(m.target.date)):'—'}</td><td>${esc(value)}</td><td>${esc(m?statusText(m):'—')}</td><td colspan="2">${esc([extra,evidence].filter(Boolean).join(' · '))}</td></tr>`;
  }
  const raw=rawOf(item.id),entry=base[item.id]||null,dis=readOnly?' disabled':'';
  const errors=editor.errors[item.id]||[],conflict=editor.conflicts.has(item.id);
  const input=(field,type,extra='')=>`<input type="${type}" data-f="${field}" value="${esc(raw[field]||'')}"${extra}${dis}>`;
  const statuses=R.STATUSES[item.type]||[];
  const status=statuses.length?`<select data-f="status"${dis}><option value="">—</option>${statuses.map(value=>`<option value="${value}"${raw.status===value?' selected':''}>${esc(R.statusLabel(item.id,value,lang()))}</option>`).join('')}</select>`:'<input type="hidden" data-f="status" value="">';
  const head=item.custom?`<input type="text" data-f="label" maxlength="${R.LIMITS.label}" value="${esc(raw.label||'')}" placeholder="${esc(T(item.label))}" aria-label="${esc(L('Olay adı','Event name'))}"${dis}>`:label;
  const hints=[evidenceText(item,lane),targetHint(m)].filter(Boolean);
  const dates=item.type==='period'?`${input('date','date',` aria-label="${esc(L('Başlangıç','Start'))}"`)}<span class="cpRoadDash">–</span>${input('until','date',` aria-label="${esc(L('Bitiş','End'))}"`)}`:input('date','date',` aria-label="${esc(L('Gerçekleşen tarih','Actual date'))}"`);
  const target=item.type==='period'?'—':input('target','date',` aria-label="${esc(L('Hedef tarih','Target date'))}"`);
  const history=historyText(item.id,entry);
  const meta=[stampText(entry),history?L(`${entry.history.length} önceki kayıt`,`${entry.history.length} earlier`):''].filter(Boolean).join(' · ');
  const other=conflict&&entry?L('Güncel kayıt','Current record')+': '+[R.statusLabel(item.id,entry.status,lang()),fmt(entry.date),entry.note,entry.byName].filter(value=>value&&value!=='—').join(' · '):'';
  return `<tr class="cpRoadEditRow${errors.length?' is-invalid':''}${conflict?' is-conflict':''}" data-road-edit-id="${item.id}"><th scope="row">${head}${hints.map(text=>`<small>${esc(text)}</small>`).join('')}</th>`+
    `<td>${target}</td><td class="cpRoadEditDates">${dates}</td><td>${status}</td><td>${input('note','text',` maxlength="${R.LIMITS.note}" aria-label="${esc(L('Not / yorum','Note / comment'))}"`)}</td>`+
    `<td class="cpRoadEditMeta"${history?` title="${esc(history)}"`:''}>${esc(meta)}${other?`<small class="is-late">${esc(other)}</small>`:''}${errors.map(error=>`<small class="is-late">${esc(T(error))}</small>`).join('')}</td></tr>`;
}
function renderEditor(){
  if(!editor)return;
  const {overlay}=editor,lane=editor.lane,base=cache.get(editor.ref)||{};
  buildLane(lane,todayIso());
  const info=laneInfo(lane.row),id=identityOf(lane.row);
  const readOnly=!canEditRow(lane.row)||!identityComplete(id)||editor.loading;
  editor.readOnly=readOnly;
  overlay.querySelector('[data-road-edit-title]').textContent=info.title;
  overlay.querySelector('[data-road-edit-sub]').textContent=[info.meta,lane.facts.exFactory?'Ex-F. '+fmt(lane.facts.exFactory):'',lane.facts.retail?'Retail '+fmt(lane.facts.retail):''].filter(Boolean).join(' · ');
  const close=overlay.querySelectorAll('[data-road-edit-close]');
  close[0].setAttribute('aria-label',L('Kapat','Close'));close[0].textContent='×';close[1].textContent=L('Vazgeç','Cancel');
  const save=overlay.querySelector('[data-road-edit-save]');
  save.textContent=editor.saving?L('Kaydediliyor…','Saving…'):L('Kaydet','Save');
  save.disabled=readOnly||editor.saving;save.hidden=!canEditRow(lane.row)||!identityComplete(id);
  const tplButton=overlay.querySelector('[data-road-edit-template]');tplButton.textContent=L('T&A şablonu','T&A template');
  const notes=[];
  if(editor.loading)notes.push(L('Güncel kayıt okunuyor…','Reading the current record…'));
  else if(!adapter.serverBacked?.())notes.push(L('Sunucu bağlantısı olmadan kilometre taşı kaydedilemez.','Milestones cannot be saved without the server connection.'));
  else if(!identityComplete(id))notes.push(L('Model adı ya da renk kodu olmayan satırda kilometre taşı tutulamaz.','Milestones need a style name and a colour code on the row.'));
  else if(!canEditRow(lane.row))notes.push(L('Bu siparişi düzenleme yetkin yok; kayıtlar salt okunur.','You cannot edit this order; records are read-only.'));
  else notes.push(L('Kayıtlar ekiple paylaşılır. Manuel kayıt PLM numune durumunun önüne geçer; hedef boşsa T&A şablonu kullanılır.','Records are shared with the team. A manual record overrides the PLM sample state; an empty target uses the T&A template.'));
  for(const w of lane.road.summary.warnings)notes.push(T(w));
  overlay.querySelector('[data-road-edit-notes]').innerHTML=notes.map(text=>`<p>${esc(text)}</p>`).join('');
  const msg=overlay.querySelector('[data-road-edit-msg]');msg.textContent=editor.message||'';msg.hidden=!editor.message;msg.className='cpRoadEditMsg'+(editor.messageTone?' is-'+editor.messageTone:'');
  const axis=(()=>{const keep=zoom;zoom='fit';const value=axisOf([lane],todayIso());zoom=keep;return value;})();
  overlay.querySelector('[data-road-edit-track]').innerHTML=`<div class="cpRoadAxis is-inline" aria-hidden="true">${axis.ticks.map((tick,i)=>{const p=axis.x(tick.o);return `<span class="cpRoadTickLabel${p>92?' is-end':''}" style="left:${pct(p)}">${esc(tickLabel(tick,i===0))}</span>`;}).join('')}</div>`+trackHtml(lane,axis,todayIso(),{large:true});
  const head=`<thead><tr><th scope="col">${esc(L('Kilometre taşı','Milestone'))}</th><th scope="col">${esc(L('Hedef','Target'))}</th><th scope="col">${esc(L('Gerçekleşen','Actual'))}</th><th scope="col">${esc(L('Durum','Status'))}</th><th scope="col">${esc(L('Not / yorum','Note / comment'))}</th><th scope="col">${esc(L('Son değişiklik','Last change'))}</th></tr></thead>`;
  const body=groupsOf().map(group=>`<tbody><tr class="cpRoadEditPhase"><th colspan="6" scope="rowgroup">${esc(T(PHASE_LABELS[group.id]))}</th></tr>${group.items.filter(item=>item.editable||lane.road.milestones.some(m=>m.id===item.id)).map(item=>editRowHtml(item,lane,base,readOnly)).join('')}</tbody>`).join('');
  overlay.querySelector('[data-road-edit-table]').innerHTML=head+body;
}
async function refreshEditor(){
  if(!editor)return;
  const current=editor;
  try{await readOne(current.lane);if(editor===current){captureDraft();renderEditor();}}
  catch(err){if(editor===current){editor.message=L('Güncel kayıt okunamadı.','The current record could not be read.');editor.messageTone='late';renderEditor();}}
}
function closeEditor(){
  if(!editor)return;
  const current=editor;editor=null;
  current.release();current.overlay.remove();
  doc.removeEventListener('bl:language-changed',current.onLanguage);
  // Şerit yeniden çizilmiş olabilir: odak aynı satırın yeni şeridine döner.
  try{
    const ref=root.CSS&&root.CSS.escape?root.CSS.escape(current.ref):current.ref.replace(/["\\]/g,'\\$&');
    const target=current.trigger?.isConnected?current.trigger:host(false)?.querySelector(`[data-road-ref="${ref}"]`);
    target?.focus?.();
  }catch(_){}
}
async function openEditor(ref,trigger){
  const lane=lanesByRef.get(String(ref));if(!lane)return;
  closeEditor();
  const overlay=doc.createElement('div');
  overlay.className='cpaModalOverlay cpRoadOverlay';overlay.dataset.noI18n='';
  const titleId='cpRoadEditTitle'+Date.now().toString(36);
  overlay.innerHTML=`<div class="cpaModal cpRoadModal" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
    <header><div><b id="${titleId}" data-road-edit-title></b><small data-road-edit-sub></small></div><button type="button" data-road-edit-close></button></header>
    <section class="cpRoadEditBody"><div class="cpRoadEditTrack" data-road-edit-track></div><div class="cpRoadEditNotes" data-road-edit-notes></div>
    <div class="cpRoadEditScroll"><table class="cpRoadEditTable" data-road-edit-table></table></div></section>
    <footer><button type="button" class="cpaBtn ghost" data-road-edit-template></button><p class="cpRoadEditMsg" data-road-edit-msg role="status" hidden></p><button type="button" class="cpaBtn ghost" data-road-edit-close></button><button type="button" class="cpaBtn" data-road-edit-save></button></footer></div>`;
  const state={ref:lane.ref,lane,overlay,trigger,draft:{},touched:new Set(),baseOf:{},errors:{},conflicts:new Set(),message:'',messageTone:'',saving:false,loading:true,readOnly:true,release:()=>{},onLanguage:null};
  editor=state;
  state.onLanguage=()=>{if(editor===state){captureDraft();renderEditor();}};
  overlay.querySelectorAll('[data-road-edit-close]').forEach(button=>{button.onclick=closeEditor;});
  overlay.addEventListener('click',event=>{if(event.target===overlay)closeEditor();});
  overlay.querySelector('[data-road-edit-save]').onclick=()=>{void saveEditor();};
  overlay.querySelector('[data-road-edit-template]').onclick=event=>{void openTemplate(event.currentTarget);};
  /* Karşılaştırma tabanı, kullanıcının taşa İLK dokunduğu andaki kayıttır. Canlı yenileme
     dokunulmamış satırları günceller ama dokunulmuş taşın tabanını değiştirmez: arada
     başkası kaydettiyse sunucu çakışma döndürür, değer sessizce ezilmez. */
  const touch=event=>{
    const row=event.target.closest?.('[data-road-edit-id]');if(!row||state.readOnly)return;
    const id=row.dataset.roadEditId;
    if(!state.touched.has(id)){state.touched.add(id);state.baseOf[id]=(cache.get(state.ref)||{})[id]||null;}
  };
  overlay.addEventListener('input',touch);
  // Onay/ret/geçti/kaldı seçilip tarih boşsa bugünün tarihi önerilir (kullanıcı görür, değiştirebilir).
  overlay.addEventListener('change',event=>{
    touch(event);
    const select=event.target.closest?.('select[data-f="status"]');if(!select)return;
    const row=select.closest('[data-road-edit-id]'),date=row&&row.querySelector('input[type="date"][data-f="date"]');
    if(date&&!date.value&&(select.value==='done'||select.value==='failed')){
      date.value=todayIso();
      try{if(typeof root.syncEnhancedDateDisplay==='function')root.syncEnhancedDateDisplay(date);}catch(_){}
    }
  });
  doc.addEventListener('bl:language-changed',state.onLanguage);
  doc.body.appendChild(overlay);
  state.release=root.BLUI?.bindDialogKeyboard?.(overlay,{onEscape:closeEditor})||(()=>{});
  renderEditor();
  if(root.BLMotionPlus?.enabled?.())root.BLMotionPlus.play('overlay',overlay.querySelector('.cpRoadModal'));
  // Düzenleme her zaman sunucudaki güncel kayıttan başlar (karşılaştırma tabanı).
  try{await readOne(lane);}catch(err){state.message=L('Güncel kayıt okunamadı; tekrar açmayı deneyin.','The current record could not be read; try opening it again.');state.messageTone='late';}
  if(editor!==state)return;
  state.loading=false;state.draft={};state.touched.clear();state.baseOf={};renderEditor();
  overlay.querySelector('[data-road-edit-id] input:not([disabled]),[data-road-edit-id] select:not([disabled])')?.focus?.();
}
async function saveEditor(){
  const state=editor;if(!state||state.readOnly||state.saving)return;
  captureDraft();
  const changes={};
  state.errors={};
  for(const id of R.MANUAL_IDS){
    if(!state.touched.has(id)||!state.draft[id])continue;
    const next=cleanRaw(state.draft[id]),check=R.validateEntry(id,next),base=state.baseOf[id]||null;
    if(!check.ok){state.errors[id]=check.errors;continue;}
    if(JSON.stringify(check.value)!==contentOf(id,base))changes[id]={base,next:check.value};
  }
  if(Object.keys(state.errors).length){state.message=L('Satırlardaki hataları düzeltin.','Fix the errors in the rows.');state.messageTone='late';renderEditor();return;}
  if(!Object.keys(changes).length){closeEditor();return;}
  state.saving=true;state.message='';renderEditor();
  const id=identityOf(state.lane.row);
  try{
    const response=await root.fetch('/api/cp-road/milestones',{method:'POST',headers:headers(),body:JSON.stringify({items:[{...id,changes}]})});
    const data=await response.json().catch(()=>({}));
    if(response.status===400&&Array.isArray(data.details)){state.message=data.details.map(detail=>T(detail)||detail.message||'').filter(Boolean).join(' ')||data.error||L('Kayıt geçersiz.','Invalid record.');state.messageTone='late';return;}
    if(!response.ok&&response.status!==409){state.message=data.error||L('Kilometre taşları kaydedilemedi.','Milestones could not be saved.');state.messageTone='late';return;}
    const applied=(data.applied||[])[0],conflict=(data.conflicts||[])[0];
    if(conflict){
      cache.set(state.ref,R.normalizeEntries(conflict.current));
      state.conflicts=new Set(conflict.ids||[]);
      // Kullanıcı güncel kaydı gördü: ikinci Kaydet bilinçli olarak onun üzerine yazar.
      for(const key of state.conflicts)state.baseOf[key]=cache.get(state.ref)[key]||null;
      const names=[...state.conflicts].map(key=>milestoneLabel(key,cache.get(state.ref)[key],true)).join(', ');
      state.message=L(`Siz düzenlerken başkası değiştirdi: ${names}. Güncel kayıt satırda; kendi değerinizi korumak için yeniden Kaydet’e basın.`,`Someone else changed this while you were editing: ${names}. The current record is shown on the row; press Save again to keep your value.`);
      state.messageTone='warn';
      schedule();return;
    }
    if(applied)cache.set(state.ref,R.normalizeEntries(applied.milestones));
    schedule();
    closeEditor();
    toast(L('Kilometre taşları kaydedildi.','Milestones saved.'));
  }catch(err){
    console.warn('[CP Yol] kayıt başarısız',err);
    if(editor===state){state.message=L('Kilometre taşları kaydedilemedi. Bağlantıyı kontrol edin.','Milestones could not be saved. Check the connection.');state.messageTone='late';}
  }finally{
    if(editor===state){state.saving=false;renderEditor();}
  }
}

/* ---------- T&A şablonu ---------- */
function canManageTemplate(){try{return Boolean(adapter?.serverBacked?.())&&adapter?.canManageTemplate?.()===true;}catch(_){return false;}}
function templateRowsHtml(dialog,readOnly){
  const dis=readOnly?' disabled':'';
  return R.TEMPLATE_IDS.map(id=>{
    const item=R.BY_ID[id],rule=dialog.draft.items[id]||null;
    const anchor=rule?rule.anchor:'exFactory',offset=rule?rule.offset:'';
    return `<tr data-road-tpl-id="${id}"><th scope="row"><label><input type="checkbox" data-t="on"${rule?' checked':''}${dis}> ${esc(T(item.label))}</label></th>`+
      `<td><select data-t="anchor"${dis}>${R.ANCHORS.map(value=>`<option value="${value}"${anchor===value?' selected':''}>${esc(T(ANCHOR_LABELS[value]))}</option>`).join('')}</select></td>`+
      `<td><input type="number" data-t="offset" step="1" min="-${R.LIMITS.offset}" max="${R.LIMITS.offset}" value="${esc(offset)}" aria-label="${esc(L('Gün ofseti','Day offset'))}"${dis}></td></tr>`;
  }).join('');
}
function captureTemplate(){
  const dialog=templateDialog;if(!dialog)return;
  const items={};
  dialog.overlay.querySelectorAll('[data-road-tpl-id]').forEach(row=>{
    const id=row.dataset.roadTplId;
    if(!row.querySelector('[data-t="on"]').checked)return;
    const raw=row.querySelector('[data-t="offset"]').value;
    items[id]={anchor:row.querySelector('[data-t="anchor"]').value,offset:raw===''?NaN:Number(raw)};
  });
  dialog.draft={items,shiftToWorkday:dialog.overlay.querySelector('[data-t="shift"]').checked};
}
function renderTemplate(){
  const dialog=templateDialog;if(!dialog)return;
  const {overlay}=dialog,readOnly=!canManageTemplate()||dialog.saving;
  overlay.querySelector('[data-road-tpl-title]').textContent=L('T&A şablonu','T&A template');
  overlay.querySelector('[data-road-tpl-sub]').textContent=dialog.example?L('Örnek şablon — ekip kuralı henüz kaydedilmedi','Example template — no team rule saved yet'):L(`Ekip kuralı · sürüm ${dialog.revision}`,`Team rule · revision ${dialog.revision}`);
  const close=overlay.querySelectorAll('[data-road-tpl-close]');close[0].setAttribute('aria-label',L('Kapat','Close'));close[0].textContent='×';close[1].textContent=L('Vazgeç','Cancel');
  const save=overlay.querySelector('[data-road-tpl-save]');save.textContent=dialog.saving?L('Kaydediliyor…','Saving…'):L('Kaydet','Save');save.disabled=readOnly;save.hidden=!canManageTemplate();
  const reset=overlay.querySelector('[data-road-tpl-reset]');reset.textContent=L('Örnek değerler','Example values');reset.hidden=!canManageTemplate();reset.disabled=readOnly;
  overlay.querySelector('[data-road-tpl-intro]').innerHTML=`<p>${esc(L('Her taş için hedef tarih, seçilen çapa tarihine (Ex-F. ya da OPD) gün ofseti eklenerek bulunur; −21, çapadan 21 gün önce demektir. Satırda elle girilen hedef şablonun önüne geçer.','Each target is the anchor date (Ex-F. or OPD) plus the day offset; −21 means 21 days before the anchor. A target entered on the row overrides the template.'))}</p>`+
    (canManageTemplate()?'':`<p>${esc(L('Şablonu yalnız iş kuralı yönetim yetkisi olanlar değiştirebilir.','Only users who manage business rules can change the template.'))}</p>`)+
    (dialog.example?`<p>${esc(L('Örnek ofsetler başlangıç önerisidir; ekip takviminize göre doğrulayın.','The example offsets are a starting point; check them against your team calendar.'))}</p>`:'');
  overlay.querySelector('[data-road-tpl-table]').innerHTML=`<thead><tr><th scope="col">${esc(L('Kilometre taşı','Milestone'))}</th><th scope="col">${esc(L('Çapa','Anchor'))}</th><th scope="col">${esc(L('Gün ofseti','Day offset'))}</th></tr></thead><tbody>${templateRowsHtml(dialog,readOnly)}</tbody>`;
  const shift=overlay.querySelector('[data-road-tpl-shift]');
  shift.innerHTML=`<label><input type="checkbox" data-t="shift"${dialog.draft.shiftToWorkday!==false?' checked':''}${readOnly?' disabled':''}> ${esc(L('Resmî tatile, kapanışa ya da hafta tatiline düşen hedefi önceki iş gününe al','Move a target that falls on a public holiday, closure or weekly rest day to the previous working day'))}</label>`;
  const msg=overlay.querySelector('[data-road-tpl-msg]');msg.textContent=dialog.message||'';msg.hidden=!dialog.message;msg.className='cpRoadEditMsg'+(dialog.messageTone?' is-'+dialog.messageTone:'');
}
function closeTemplate(){
  if(!templateDialog)return;
  const dialog=templateDialog;templateDialog=null;
  dialog.release();dialog.overlay.remove();doc.removeEventListener('bl:language-changed',dialog.onLanguage);
  try{dialog.trigger?.isConnected&&dialog.trigger.focus?.();}catch(_){}
}
async function openTemplate(trigger){
  closeTemplate();
  const current=await ensureTemplate(true);
  if(templateFailed){toast(L('T&A şablonu okunamadı.','The T&A template could not be read.'));return;}
  const overlay=doc.createElement('div');
  overlay.className='cpaModalOverlay cpRoadOverlay';overlay.dataset.noI18n='';
  const titleId='cpRoadTplTitle'+Date.now().toString(36);
  overlay.innerHTML=`<div class="cpaModal cpRoadTplModal" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
    <header><div><b id="${titleId}" data-road-tpl-title></b><small data-road-tpl-sub></small></div><button type="button" data-road-tpl-close></button></header>
    <section class="cpRoadEditBody"><div class="cpRoadEditNotes" data-road-tpl-intro></div><div class="cpRoadEditScroll"><table class="cpRoadEditTable cpRoadTplTable" data-road-tpl-table></table></div><div class="cpRoadTplShift" data-road-tpl-shift></div></section>
    <footer><button type="button" class="cpaBtn ghost" data-road-tpl-reset></button><p class="cpRoadEditMsg" data-road-tpl-msg role="status" hidden></p><button type="button" class="cpaBtn ghost" data-road-tpl-close></button><button type="button" class="cpaBtn" data-road-tpl-save></button></footer></div>`;
  const value=R.normalizeTemplate(current.value);
  const dialog={overlay,trigger,draft:{items:{...value.items},shiftToWorkday:value.shiftToWorkday},revision:current.revision,example:current.example,saving:false,message:'',messageTone:'',release:()=>{},onLanguage:null};
  templateDialog=dialog;
  dialog.onLanguage=()=>{if(templateDialog===dialog){captureTemplate();renderTemplate();}};
  overlay.querySelectorAll('[data-road-tpl-close]').forEach(button=>{button.onclick=closeTemplate;});
  overlay.addEventListener('click',event=>{if(event.target===overlay)closeTemplate();});
  overlay.querySelector('[data-road-tpl-reset]').onclick=()=>{dialog.draft={items:{...R.DEFAULT_TEMPLATE.items},shiftToWorkday:true};dialog.message='';renderTemplate();};
  overlay.querySelector('[data-road-tpl-save]').onclick=()=>{void saveTemplate();};
  doc.addEventListener('bl:language-changed',dialog.onLanguage);
  doc.body.appendChild(overlay);
  dialog.release=root.BLUI?.bindDialogKeyboard?.(overlay,{onEscape:closeTemplate})||(()=>{});
  renderTemplate();
  if(root.BLMotionPlus?.enabled?.())root.BLMotionPlus.play('overlay',overlay.querySelector('.cpRoadTplModal'));
}
async function saveTemplate(){
  const dialog=templateDialog;if(!dialog||dialog.saving||!canManageTemplate())return;
  captureTemplate();
  const items={};
  for(const id of R.TEMPLATE_IDS)items[id]=dialog.draft.items[id]||null;
  const value={items,shiftToWorkday:dialog.draft.shiftToWorkday};
  const check=R.validateTemplate(value);
  if(!check.ok){dialog.message=check.errors.map(T).join(' ');dialog.messageTone='late';renderTemplate();return;}
  dialog.saving=true;dialog.message='';renderTemplate();
  try{
    const response=await root.fetch('/api/cp-road/template',{method:'PUT',headers:{...headers(),'If-Match':String(dialog.revision)},body:JSON.stringify({template:value})});
    const data=await response.json().catch(()=>({}));
    if(response.status===409){
      const fresh=await ensureTemplate(true);
      dialog.revision=fresh.revision;dialog.example=fresh.example;
      dialog.message=L('Şablon siz düzenlerken değişti; güncel sürüm yüklendi. Değişikliğinizi kontrol edip yeniden kaydedin.','The template changed while you were editing; the current revision was loaded. Review your change and save again.');
      dialog.messageTone='warn';return;
    }
    if(!response.ok){dialog.message=Array.isArray(data.details)&&data.details.length?data.details.map(T).join(' '):(data.error||L('Şablon kaydedilemedi.','The template could not be saved.'));dialog.messageTone='late';return;}
    template={value:R.normalizeTemplate(data.template),revision:Number(data.revision)||0,example:false};templateFailed=false;
    schedule();
    if(editor){captureDraft();renderEditor();}
    closeTemplate();
    toast(L('T&A şablonu kaydedildi.','T&A template saved.'));
  }catch(err){
    console.warn('[CP Yol] şablon kaydı başarısız',err);
    dialog.message=L('Şablon kaydedilemedi. Bağlantıyı kontrol edin.','The template could not be saved. Check the connection.');dialog.messageTone='late';
  }finally{
    if(templateDialog===dialog){dialog.saving=false;renderTemplate();}
  }
}

/* ---------- canlı değişiklikler ---------- */
// Başka kullanıcının kaydı (değer taşımayan sinyal) ya da ortak senkronla gelen sipariş yenilemesi.
root.addEventListener('bl:cp-milestones-changed',()=>{if(isActive()||editor)invalidate();});
root.addEventListener('bl:cp-road-template-changed',()=>{invalidateTemplate();});
// Tatil yılı geldiğinde ya da takvim ayarı değiştiğinde bantlar ve hedef kaydırma yeniden hesaplanır.
root.addEventListener('bl:production-calendar-change',()=>{scopes.clear();schedule();});
doc.addEventListener('bl:language-changed',()=>schedule());

root.BLCpRoadView=Object.freeze({register,schedule,setMode,toggle,isActive,invalidate,invalidateTemplate,openEditor});
})(typeof window!=='undefined'?window:globalThis);
