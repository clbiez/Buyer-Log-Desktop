/* Buyer Log — CP / Siparişler Yol görünümü (2026-12-18).
 * Tablo ve Rapor görünümüne ek üçüncü görünüm: her sipariş satırı ortak zaman
 * ekseninde bir yoldur. Şerit, CP lojistik akışı alt detayının dilini (.cpFlow*:
 * ince yol, kare düğüm, üstte süre, altta tarih, gelecek noktalı) olduğu gibi kullanır;
 * yol iki süreç rengindedir: sipariş başından Ex-F.'ye kadar Üretim, Ex-F. sonrası
 * (Lojistik → Satış) karşıt renk; bölüm adları ve süreleri yolun üstünde kalır,
 * taşın rengi durumunu söyler (gerçekleşti / geç–fail / yorum / hedef).
 * Sistem tarihleri (OPD, Ex-F., Yükleme onayı, Handover, Antrepo, Model Bütçe (MB), Retail)
 * salt okunurdur; manuel taşlar (Dummy PO, LD, Kumaş, Aksesuar, Artwork, Fit / PPS /
 * GS, Üretim, Final inspection, Fabrika kapanışı, Diğer olay) doğrudan grafikte
 * düzenlenir: taşa tıkla (küçük kutu), sürükle (tarih), yolda boş yere tıkla (ekle).
 * Siparişler aynı çizimi salt okunur kullanır; seçimler ve durum tabloya özeldir.
 * Kayıtlar ekiple paylaşılır ve taş bazlı karşılaştırmayla yazılır
 * (/api/cp-road/milestones). Resmî tatil ve kapanışlar Üretim takviminden gelir.
 * Satırlar tablonun o anki filtre, sıralama ve sayfa aralığından gelir; görünmeyen
 * sekmede çizim yapılmaz. Saf kurallar cp-road-engine.js'tedir (BLCpRoad).
 * 2026-12-19: üst çubuk ve eksen kaydırmada sabit; sağ sütun tablonun STATUS hücresidir;
 * soldaki sipariş özeti kullanıcının seçtiği CP sütunlarıdır ("Sütunlar"), filtre ve sıralama
 * tablonun başlık filtresi panelidir; kişisel checklist'ler T&A kuralıyla yolda taş olur;
 * PLM numune durumları ekip şablonunda isteğe bağlıdır.
 */
(function(root){
'use strict';
const doc=root.document;if(!doc)return;
const R=root.BLCpRoad;if(!R)return;
// Yalnız açılan modül kendi görünüm durumunu ve dinleyicilerini kurar.
root.BLCreateRoadView=function createRoadView(tableKey){
const orders=tableKey==='orders';
const MODE_KEY='buyerlog.'+tableKey+'RoadMode.v1',ZOOM_KEY='buyerlog.'+tableKey+'RoadZoom.v1',FIELDS_KEY='buyerlog.'+tableKey+'RoadFields.v1';
const CHUNK=200,READ_BATCH=500,MAX_SPAN=800,DRAG_SLOP=4;
const ZOOMS=['fit','3','6','12'];
const PHASES=['production','logistics','sales'];
const PHASE_LABELS={production:{tr:'Üretim',en:'Production'},logistics:{tr:'Lojistik',en:'Logistics'},sales:{tr:'Satış',en:'Sales'}};
const ANCHOR_LABELS={exFactory:{tr:'Ex-F.',en:'Ex-F.'},opd:{tr:'OPD',en:'OPD'}};
const LABELS_KEY='buyerlog.cpRoadLabels.v1';
const FIELDS=['start','date','until','target','status','note','label','process'];
// Sipariş özeti: kullanıcının seçtiği CP sütunları, tablodaki sırayla. Varsayılan eski sabit özettir.
const DEFAULT_SUMMARY=Object.freeze(['C.Code','Colour','Country','Manufacturer','Ex-factory','Retail Date']),MAX_SUMMARY=8;
const FALLBACK_TEMPLATE=Object.freeze({items:Object.freeze({}),shiftToWorkday:true,showPlm:true});
const BADGE_TONES=new Set(['green','gray','orange','blue','red']);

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
let dayTimer=null,drawnDay='';
function watchDay(today){
  if(dayTimer&&drawnDay===today)return;
  root.clearTimeout(dayTimer);
  drawnDay=today;
  const now=new Date(),next=new Date(now);
  next.setHours(24,0,0,0);
  dayTimer=root.setTimeout(()=>{dayTimer=null;schedule();},next-now+100);
}
doc.addEventListener('visibilitychange',()=>{
  if(!doc.hidden&&isActive()&&drawnDay&&drawnDay!==todayIso())schedule();
});
const cssEsc=value=>root.CSS&&root.CSS.escape?root.CSS.escape(String(value)):String(value).replace(/["\\]/g,'\\$&');

let adapter=null,frame=0,limit=CHUNK,active=null,playEntrance=false;
const roadFilters=new Set();
let zoom=ZOOMS.includes(readStore(ZOOM_KEY))?readStore(ZOOM_KEY):'fit';
const cache=new Map(),loading=new Set(),failed=new Set();
let readGeneration=0;
let template=null,templateRequest=null,templateFailed=false;
const scopes=new Map();
let lanesByRef=new Map(),trackWidth=640,lastAxis=null;
let pop=null,drag=null,renderPending=false,templateDialog=null;
let summary=null,summaryColumns=[],colsPop=null;
/* Sürükleme bırakılınca ya da açık kutu dışarı tıklamayı geri çevirince tarayıcının ardından
   ürettiği tek "click" yutulur. Zaman penceresi değil: bir sonraki basışta kendiliğinden kalkar. */
function swallowNextClick(){
  const off=()=>{doc.removeEventListener('click',onClick,true);doc.removeEventListener('pointerdown',off,true);};
  const onClick=event=>{off();event.preventDefault();event.stopPropagation();};
  doc.addEventListener('click',onClick,true);doc.addEventListener('pointerdown',off,true);
}

/* Cetvel yalnız açık görünümün yerel seçimidir. Takvim, ölçümün yapıldığı
   siparişten gelir. Taş seçimi veya sürükleme asla kayıt açmaz. */
let ruler=null,measuring=null;
function rulerBar(el){
  const button=el.querySelector('[data-road-ruler]'),bar=el.querySelector('[data-road-measure]');
  setText(button,L('Cetvel','Ruler'));
  button.setAttribute('aria-pressed',String(!!ruler));
  el.classList.toggle('is-measuring',!!ruler);
  bar.hidden=!ruler;
  if(!ruler)return;
  setText(bar.querySelector('[data-first-text]'),L('Başlangıç dahil','Include start'));
  setText(bar.querySelector('[data-tr-text]'),L('Türkiye resmî tatilleri','Turkish public holidays'));
  setText(bar.querySelector('[data-clear-range]'),L('Temizle','Clear'));
  setText(bar.querySelector('[data-close-range]'),L('Kapat','Close')+' (Esc)');
  drawRange(el);
}
function toggleRuler(el,on){
  if(on&&pop&&!closePop(false))return;
  measuring=null;
  ruler?.band?.remove();
  ruler=on?{}:null;
  rulerBar(el);
  if(on&&root.BLMotionPlus?.enabled?.())root.BLMotionPlus.play('card',el.querySelector('[data-road-measure]'));
}
function clearRange(el){
  ruler?.band?.remove();measuring=null;
  if(ruler){ruler={};drawRange(el);}
}
function drawRange(el){
  if(!ruler)return;
  const output=el.querySelector('[data-range-summary]');
  const lane=lanesByRef.get(ruler.ref);
  const trOption=el.querySelector('[data-range-tr]');
  trOption.closest('label').hidden=lane?.scope.country==='TR';
  if(!lane){
    setText(output,L('Aynı yolda iki nokta seçin veya sürükleyin.','Pick two points on the same road or drag.'));
    return;
  }
  const slot=el.querySelector(`[data-road-ref="${cssEsc(ruler.ref)}"]`);
  const parallel=ruler.process&&slot?.querySelector(`[data-road-process="${cssEsc(ruler.process)}"] .cpRoadIntervalAxis`);
  const track=parallel||slot?.querySelector('[data-road-track]'),axis=laneAxis(slot);
  if(!track||!axis)return;
  if(ruler.band?.parentNode!==track){
    ruler.band?.remove();
    ruler.band=doc.createElement('span');ruler.band.className='cpRoadRange';
    track.appendChild(ruler.band);
  }
  const a=Math.min(ruler.start,ruler.end),b=Math.max(ruler.start,ruler.end);
  ruler.band.style.left=pct(axis.x(a));ruler.band.style.width=pct(axis.x(b)-axis.x(a));
  const from=R.fromOrdinal(a),to=R.fromOrdinal(b);
  if(ruler.pending){
    setText(output,fmt(from)+' · '+L('Bitiş noktasını seçin.','Pick the end point.'));
    return;
  }
  const scope=lane.scope,runtime=root.BLProductionCalendarRuntime;
  const first=el.querySelector('[data-range-first]').checked;
  const tr=trOption.checked&&scope.country!=='TR';
  // Takvim ya da sipariş değiştiğinde önbellek de değişir. Sürüklerken aynı
  // siparişin daha önce ölçülen günlerini yeniden değerlendirme.
  if(ruler.scope!==scope||ruler.tr!==tr){ruler.scope=scope;ruler.tr=tr;ruler.days=new Map();ruler.years=new Map();}
  const settings=runtime?.settingsStatus?.();
  let incomplete=!runtime||!scope.country||settings==='error',waiting=settings==='loading';
  const isOff=iso=>{
    let day=ruler.days.get(iso);
    if(!day){
      const local=scope.info(iso);
      const turkey=tr&&runtime?.turkeyHoliday(iso);
      const year=iso.slice(0,4);
      if(!ruler.years.has(year)){
        const statuses=[scope.country,tr?'TR':''].filter(Boolean).map(code=>runtime?.assess(code,iso,{request:false}).status);
        ruler.years.set(year,{loading:statuses.includes('loading'),missing:statuses.some(s=>s==='error'||s==='unavailable')});
      }
      day={off:!!(local||turkey),...ruler.years.get(year)};
      ruler.days.set(iso,day);
    }
    waiting||=day.loading;incomplete||=day.missing;
    return day.off;
  };
  const d=R.measureDays(from,to,isOff,lane.road.periods,first);
  const country=scope.country?runtime?.countryName(scope.country):'';
  const counts=L(`Toplam ${d.total} gün · ${d.off} tatil günü · ${d.working} iş günü`,`${d.total} days total · ${d.off} days off · ${d.working} working days`);
  const warn=waiting?L('Takvim yükleniyor','Loading calendar'):incomplete?L('Takvim eksik · sayılar kısmi','Incomplete calendar · partial counts'):'';
  setText(output,[country,fmt(from)+' – '+fmt(to),counts,warn].filter(Boolean).join(' · '));
}
function rangePoint(slot,at,process=''){
  const ref=slot.dataset.roadRef,axis=laneAxis(slot);
  if(!axis)return;
  at=Math.max(axis.min,Math.min(axis.max,at));
  if(ruler.pending&&ruler.ref===ref){ruler.end=at;ruler.pending=false;}
  else{ruler.band?.remove();ruler={ref,process,start:at,end:at,pending:true};}
  drawRange(slot.closest('[data-cp-road-view]'));
}
function rangeDay(state,x){
  const {axis,rect}=state;
  return axis.min+Math.round(Math.max(0,Math.min(1,(x-rect.left)/Math.max(1,rect.width)))*(axis.max-axis.min));
}
function startRange(event){
  const area=event.target.closest('.cpRoadTimeline');
  if(!area||event.button!==0||measuring)return;
  const slot=area.closest('[data-road-ref]'),axis=laneAxis(slot);
  if(!axis)return;
  event.preventDefault();
  const rect=area.getBoundingClientRect();
  measuring={slot,axis,rect,x:event.clientX,id:event.pointerId};
  const point=event.target.closest('[data-road-at]');
  const at=point&&!point.classList.contains('cpRoadPeriod')?Number(point.dataset.roadAt):rangeDay(measuring,event.clientX);
  rangePoint(slot,at,event.target.closest('[data-road-process]')?.dataset.roadProcess);
  event.currentTarget.setPointerCapture(event.pointerId);
}
function moveRange(event){
  if(!measuring||measuring.id!==event.pointerId)return;
  if(!measuring.moved&&Math.abs(event.clientX-measuring.x)<DRAG_SLOP)return;
  measuring.moved=true;
  const at=rangeDay(measuring,event.clientX);
  if(at!==ruler.end){
    ruler.end=at;ruler.pending=false;
    drawRange(event.currentTarget);
  }
}
function finishRange(event){
  if(!measuring||measuring.id!==event.pointerId)return;
  moveRange(event);
  measuring=null;
}
function refreshRange(el){
  if(!ruler?.ref)return;
  if(!lanesByRef.has(ruler.ref)||Math.min(ruler.start,ruler.end)<lastAxis.min||Math.max(ruler.start,ruler.end)>lastAxis.max)clearRange(el);
  else drawRange(el);
}

/* ---------- mod ---------- */
function isActive(){if(active===null)active=readStore(MODE_KEY)==='1';return active;}
function wrapOf(){return adapter?.table?.()?.closest?.('.tablewrap')||null;}
function host(create){
  const wrap=wrapOf();if(!wrap)return null;
  let el=wrap.querySelector(':scope > [data-cp-road-view]');
  if(el||!create)return el;
  el=doc.createElement('div');el.className='cpRoadView';el.dataset.cpRoadView=tableKey;
  // TR/EN metni görünüm kendisi çizer; genel çeviri sözlüğü (Antrepo/Depo eşanlamlıları) içeriğe dokunmaz.
  el.dataset.noI18n='';
  /* Yol kutusunda overlay yok (düzenleme kutusu body'ye eklenir): şerit yazımları tüm belgeyi tarayan
     workspace-blur eşitlemesini tetiklemez (Sunum Stüdyosu / Teklif matrisi ile aynı işaret). Ölçüm:
     30k satırda yol açıkken aramada bu tarama ~75 ms tutuyordu. */
  el.dataset.blurSkip='';
  // Çubuk, uyarı ve eksen tek sabit üst bölümdür: şeritler kaydırılırken düğmeler ve eksen görünür kalır.
  el.innerHTML='<div class="cpRoadTop"><div class="cpRoadBar"><b data-road-title></b><span class="cpRoadCount" data-road-count aria-live="polite"></span>'+
    '<span class="cpRoadZoom" role="group" data-road-zoom></span>'+
    '<span class="cpRoadBarActions"><button type="button" class="tbtn" data-road-ruler aria-pressed="false"></button><button type="button" class="tbtn" data-road-columns aria-haspopup="dialog" aria-expanded="false"></button><button type="button" class="tbtn" data-road-template></button><button type="button" class="tbtn" data-road-exit></button></span>'+
    '<span class="cpFlowLegend cpRoadLegend" data-road-legend role="group"></span><span class="cpRoadHint" data-road-hint></span></div>'+
    '<div class="cpRoadMeasure" data-road-measure hidden><output data-range-summary aria-live="polite"></output>'+
    '<label><input type="checkbox" data-range-first><span data-first-text></span></label>'+
    '<label><input type="checkbox" data-range-tr checked><span data-tr-text></span></label>'+
    '<button type="button" class="tbtn" data-clear-range></button><button type="button" class="tbtn" data-close-range></button></div>'+
    '<div class="cpRoadNotice" data-road-notice hidden></div><div class="cpFlowAxisRow cpRoadAxisRow" data-road-axis></div></div><div class="cpRoadLanes" data-road-lanes></div>';
  wrap.appendChild(el);
  if(root.ResizeObserver){
    new root.ResizeObserver(()=>{
      if(el.hidden||!isActive())return;
      const width=el.querySelector('.cpRoadTrack')?.clientWidth;
      if(width&&width!==trackWidth)schedule();
    }).observe(el);
  }
  el.addEventListener('click',onHostClick);
  el.addEventListener('change',event=>{if(event.target.closest('[data-road-measure]'))drawRange(el);});
  el.addEventListener('keydown',event=>{
    if(ruler&&event.key==='Escape'){event.preventDefault();toggleRuler(el,false);el.querySelector('[data-road-ruler]').focus();return;}
    if(event.key!=='Enter'&&event.key!==' ')return;
    const node=event.target.closest?.('[data-road-node]');
    if(!node||event.target!==node)return;
    event.preventDefault();
    if(ruler){
      const slot=node.closest('[data-road-ref]');
      if(node.hasAttribute('data-from')){
        clearRange(el);
        rangePoint(slot,Number(node.dataset.from),node.dataset.roadNode);
        rangePoint(slot,Number(node.dataset.to));
      }else rangePoint(slot,Number(node.dataset.roadAt));
      return;
    }
    openNode(node);
  });
  el.addEventListener('pointerdown',event=>ruler?startRange(event):onDragStart(event));
  el.addEventListener('pointermove',event=>ruler?moveRange(event):onDragMove(event));
  el.addEventListener('pointerup',event=>ruler?finishRange(event):onDragEnd(event));
  el.addEventListener('lostpointercapture',event=>{if(measuring?.id===event.pointerId)clearRange(el);});
  el.addEventListener('pointercancel',()=>measuring?clearRange(el):cancelDrag());
  return el;
}
function onHostClick(event){
  const target=event.target,el=event.currentTarget;
  if(target.closest('[data-road-ruler]')){toggleRuler(el,!ruler);return;}
  if(target.closest('[data-close-range]')){toggleRuler(el,false);el.querySelector('[data-road-ruler]').focus();return;}
  if(target.closest('[data-clear-range]')){clearRange(el);return;}
  if(ruler&&target.closest('[data-road-ref]'))return;
  if(target.closest('[data-road-exit]')){setMode(false);return;}
  const filter=target.closest('[data-road-filter]');
  if(filter||target.closest('[data-road-clear-filters]')){
    if(!filter)roadFilters.clear();
    else if(!roadFilters.delete(filter.dataset.roadFilter))roadFilters.add(filter.dataset.roadFilter);
    el.scrollTop=0;
    render();
    if(!filter)el.querySelector('[data-road-filter]')?.focus({preventScroll:true});
    return;
  }
  const z=target.closest('[data-road-zoom-value]');
  if(z){zoom=z.dataset.roadZoomValue;writeStore(ZOOM_KEY,zoom==='fit'?null:zoom);render();return;}
  if(target.closest('[data-road-columns]')){toggleCols(target.closest('[data-road-columns]'));return;}
  if(!orders&&target.closest('[data-road-template]')){void openTemplate(target.closest('[data-road-template]'));return;}
  if(target.closest('[data-road-retry]')){invalidate();return;}
  if(target.closest('[data-road-more]')){limit+=CHUNK;render();return;}
  const laneEl=target.closest('[data-road-ref]');if(!laneEl)return;
  if(target.closest('[data-road-original]'))return;
  const label=target.closest('[data-road-label]');
  if(label){
    const linked=laneEl.querySelector(`[data-road-node="${cssEsc(label.dataset.roadLabel)}"]`);
    if(linked)openNode(linked);
    return;
  }
  const node=target.closest('[data-road-node]');
  if(node){openNode(node);return;}
  if(target.closest('[data-road-add]')){openAdd(laneEl.dataset.roadRef,R.ordinal(todayIso()),target.closest('[data-road-add]'));return;}
  const track=target.closest('[data-road-track]');
  const axis=laneAxis(laneEl);
  if(track&&track.classList.contains('is-editable')&&axis){
    const r=track.getBoundingClientRect();
    const o=Math.round(axis.min+Math.max(0,Math.min(1,(event.clientX-r.left)/Math.max(r.width,1)))*(axis.max-axis.min));
    openAdd(laneEl.dataset.roadRef,o,null);
  }
}
function openNode(node){
  const laneEl=node.closest('[data-road-ref]');if(!laneEl)return;
  void openPop(laneEl.dataset.roadRef,node.dataset.roadNode,null,node);
}
function setMode(on){
  on=Boolean(on);active=on;writeStore(MODE_KEY,on?'1':null);limit=CHUNK;
  const el=host(false),wrap=wrapOf();
  if(!on){roadFilters.clear();root.clearTimeout(dayTimer);dayTimer=null;}
  if(!on&&el&&ruler)toggleRuler(el,false);
  if(on){playEntrance=true;readGeneration++;cache.clear();failed.clear();render();}
  else{renderJob++;if(el){el.hidden=true;clearLanes(el);}wrap?.classList.remove('cpRoadMode');cancelDrag();closePop(true);closeCols();}
  try{adapter?.changed?.(on);}catch(_){}
  return true;
}
function toggle(){return setMode(!isActive());}
function register(value){adapter=value;if(isActive())schedule();}
function flush(){
  frame=0;
  if(!adapter||!isActive())return;
  if(doc.body?.dataset?.activeTab!==tableKey)return; // Sekme açılınca tablo yeniden çizilir ve buraya döner.
  // Sürüklenen taşın altındaki şerit yeniden çizilmez; bırakınca çizilir.
  if(drag&&drag.moved){renderPending=true;return;}
  render();
}
function schedule(){
  if(!isActive())return;
  if(!frame)frame=root.requestAnimationFrame?root.requestAnimationFrame(flush):root.setTimeout(flush,0);
}
function invalidate(){readGeneration++;cache.clear();loading.clear();failed.clear();schedule();}
function invalidateTemplate(){template=null;templateFailed=false;schedule();}

/* ---------- veri ---------- */
function dateIso(value){if(value==null||value==='')return '';try{return adapter?.dateIso?adapter.dateIso(value)||'':R.isoDate(value);}catch(_){return '';}}
function canonical(row,id){const F=root.BLCanonicalFields;try{return F?F.value(row,tableKey,id):undefined;}catch(_){return undefined;}}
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
  if(orders)return {};
  const api=root.BLPlmSampleRequests;if(!api)return {};
  try{return api.orderMilestones(api.plmIdOfRow(row,tableKey),api.rowStage(row))||{};}catch(_){return {};}
}
function identityOf(row){const id=adapter.identity(row)||{};return {orderCode:id.orderCode,model:clean(id.model),ccode:clean(id.ccode)};}
const identityComplete=id=>Boolean(id.orderCode&&id.model&&id.ccode);
function canEditRow(row){try{return Boolean(adapter.serverBacked?.())&&adapter.canEdit(row)!==false;}catch(_){return false;}}

function requestMissing(lanes){
  if(!adapter.serverBacked?.()||adapter.canReadMilestones?.()===false)return;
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
    .catch(err=>{templateFailed=true;console.warn('[CP Yol] T&A şablonu okunamadı',err);template=template||{value:FALLBACK_TEMPLATE,revision:0,example:false,failed:true};return template;})
    .finally(()=>{templateRequest=null;schedule();});
  return templateRequest;
}

/* ---------- üretim takvimi: kapsam (ülke + üretici kapanışı) ---------- */
function scopeOf(row){
  const runtime=root.BLProductionCalendarRuntime;
  let country='',makers=[];
  try{country=runtime?runtime.rowCountry(row,tableKey):'';makers=runtime?runtime.rowMakers(row,tableKey):[];}catch(_){}
  const makerKeys=runtime&&country?runtime.makerKeys(makers).join('~'):'';
  const key=country+'|'+makerKeys;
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
  scope={key,country,makerKeys,info,bands,calendar:country?{isOff:iso=>info(iso)}:null};
  scopes.set(key,scope);
  return scope;
}
// Türkiye tatilleri aynı eksendeki bütün siparişler için ortaktır. Yalnız
// gösterim katmanına eklenir, T&A hedef kaydırması üretim takvimini kullanır.
const turkeyBands=new WeakMap();
function bandsOf(scope,axis){
  const id=axis.min+'|'+axis.max;
  if(!turkeyBands.has(axis)){
    const runtime=root.BLProductionCalendarRuntime;
    const info=iso=>{
      const tr=runtime?.turkeyHoliday(iso);
      return tr?{level:'holiday',label:tr.holidays.map(item=>item.name).join(', ')}:null;
    };
    const bands=R.offBands(R.fromOrdinal(axis.min),R.fromOrdinal(axis.max),info,MAX_SPAN+60);
    turkeyBands.set(axis,bands.map(band=>({...band,level:'turkey'})));
  }
  const tr=turkeyBands.get(axis);
  if(!scope.country)return tr;
  if(!scope.bands.has(id)){
    const bands=R.offBands(R.fromOrdinal(axis.min),R.fromOrdinal(axis.max),scope.info,MAX_SPAN+60);
    scope.bands.set(id,scope.country==='TR'?bands.filter(band=>band.level==='closure'):bands);
  }
  return scope.bands.get(id).concat(tr);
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
// Ay başları; etiket sayısı şerit genişliğine göre seyreltilir (GG.AA.YY, lojistik akışıyla aynı).
function ticksOf(min,max){
  const out=[],start=new Date(R.fromOrdinal(min)+'T00:00:00Z');
  let y=start.getUTCFullYear(),m=start.getUTCMonth()+1;
  for(let i=0;i<40;i++){
    if(m>11){m=0;y++;}
    const o=Math.round(Date.UTC(y,m,1)/86400000);
    if(o>max)break;
    out.push(o);m++;
  }
  const most=Math.max(3,Math.floor(trackWidth/88));
  const step=out.length>most?Math.ceil(out.length/most):1;
  return out.filter((_,i)=>i%step===0);
}
const pct=value=>(Math.round(value*100)/100)+'%';

/* ---------- metin ---------- */
/* Kayıp zaman: bağlı olduğu sürecin adı (diğer olayda kullanıcının adı) + gün. */
function processName(lane,id,short){
  if(!id)return '';
  const m=lane&&lane.road?lane.road.milestones.find(item=>item.id===id):null;
  return milestoneLabel(id,m||(cache.get(lane&&lane.ref)||{})[id]||null,short);
}
function lostDaysText(days){return L(`${num(days)} g`,`${num(days)} d`);}
function lostLabel(lane,period){
  const name=processName(lane,period.process,true);
  return (name?name+' · ':'')+L('kayıp','lost')+' '+lostDaysText(period.days);
}
function periodTitle(lane,period){
  if(period.kind!=='lost')return milestoneLabel(period.id,period,false)+': '+fmt(period.from)+' – '+fmt(period.to)+(period.note?' · '+period.note:'');
  const name=processName(lane,period.process,false);
  return L('Kayıp zaman','Lost time')+(name?' · '+name:'')+': '+fmt(period.from)+' – '+fmt(period.to)+' · '+lostDaysText(period.days)+(period.note?' · '+period.note:'');
}
function milestoneLabel(id,entry,short){
  if(id.startsWith('chk:'))return clean(entry?.label)||id;
  return R.entryLabel(id,entry,lang(),short);
}
function statusText(m){
  if(m.statusOnly&&orders)return L('Statüyle doğrulandı · Sipariş tarihi','Confirmed by status · Order date');
  if(m.statusOnly)return L('Statüyle doğrulandı · CP tarihi','Confirmed by status · CP date');
  if(m.status==='unconfirmed')return L('Tarih geçti · gerçekleşme doğrulanmadı','Date passed · completion unconfirmed');
  if(m.source==='system'&&m.phase==='sales'&&m.status==='overdue')return L('Hedef geçti','Past target');
  if(m.source==='system')return m.status==='done'?L('Gerçekleşti','Happened'):m.status==='overdue'?L('Gerçekleşmedi · tarih geçti','Not happened · date passed'):L('Planlı','Planned');
  if(m.source==='checklist'){
    if(m.status==='done')return L('Tamamlandı','Done');
    if(m.status==='open')return m.overdue?L('Sürüyor · hedef geçti','In progress · past target'):L('Sürüyor','In progress');
    return m.status==='overdue'?L('Hedef geçti','Past target'):L('Bekleniyor','Pending');
  }
  if(m.status==='overdue')return L('Hedef geçti','Past target');
  if(m.status==='unrecorded')return L('Kayıt yok','No record');
  if(m.status==='pending')return L('Bekleniyor','Pending');
  if(m.status==='planned')return L('Planlı','Planned');
  return R.statusLabel(m.id,m.processStatus||m.status,lang())||m.status;
}
// Sistem taşının karşılaştırma tarihi hedef değildir: Ex-F. için orijinal Ex-F., antrepo için Retail.
function targetName(m){
  const source=m.target&&m.target.source;
  if(source==='original')return L('Original Ex-Factory','Original Ex-Factory');
  if(source==='retail')return 'Retail';
  return L('Hedef','Target');
}
function nodeTitle(m){
  const parts=[milestoneLabel(m.id,m,false),statusText(m)];
  if(m.date)parts.push(fmt(m.date));
  if(m.target&&m.target.date)parts.push(targetName(m)+' '+fmt(m.target.date)+(m.delta!=null&&m.delta!==0?` (${signed(m.delta)} ${dayUnit()})`:''));
  if(m.source==='plm')parts.push('PLM');
  if(m.source==='checklist')parts.push(L('Checklist','Checklist'));
  if(m.note)parts.push(m.note);
  if(m.byName)parts.push(m.byName);
  return parts.join(' · ');
}
// Düğüm etiketi: ad + tarih; sapma lojistik akışındaki gibi işaretli gün ("+12 g").
function nodeLabel(m,hollow){
  const date=hollow?m.target&&m.target.date:m.date;
  let text=`${milestoneLabel(m.id,m,true)} ${fmt(date)}`;
  if(m.delta&&(m.tone==='late'||m.tone==='early'))text+=` · ${signed(m.delta)} ${dayUnit()}`;
  return text;
}
function resultOf(road){
  const s=road.summary,find=id=>road.milestones.find(m=>m.id===id),label=id=>milestoneLabel(id,find(id),true);
  const overdueText=L(`${s.overdue.length} gecikmiş`,`${s.overdue.length} overdue`);
  let key,main,note='',tone;
  if(s.failed.length){tone='late';key=L('Sorun','Issue');main=s.failed.map(label).join(', ');note=s.failed.map(id=>label(id)+' '+R.statusLabel(id,'failed',lang())).join(', ');}
  else if(s.overdue.length){
    tone='late';key=overdueText;
    main=s.overdue.slice(0,2).map(label).join(', ')+(s.overdue.length>2?` +${s.overdue.length-2}`:'');
    const first=find(s.overdue[0]);
    if(first&&first.source==='system'&&first.overdueDays!=null)note=L('tarih','date')+` ${fmt(first.date)} · ${signed(first.overdueDays)} ${dayUnit()}`;
    else if(first&&first.target&&first.target.date)note=L('hedef','target')+` ${fmt(first.target.date)} · ${signed(first.delta)} ${dayUnit()}`;
  }
  else if(s.unconfirmed.length){tone='warn';key=L('Doğrulanmadı','Unconfirmed');main=s.unconfirmed.map(label).join(', ');}
  else if(s.next){tone=s.next.days!=null&&s.next.days<=7?'warn':'muted';key=L('Sıradaki','Next')+' · '+label(s.next.id);main=fmt(s.next.date);note=relDays(s.next.days);}
  else if(s.total&&s.done===s.total){tone='ok';key=L('Takip edilen adımlar','Tracked steps');main=L('Tamam','Done');}
  else{tone='muted';key=L('Taşlar','Milestones');main='—';}
  const detail=[];
  if(s.failed.length&&s.overdue.length)detail.push(overdueText+' · '+s.overdue.map(label).join(', '));
  if(s.unconfirmed.length&&(s.failed.length||s.overdue.length))detail.push(L('Doğrulanmadı','Unconfirmed')+' · '+s.unconfirmed.map(label).join(', '));
  if(s.total)detail.push(L(`${s.done}/${s.total} tamam`,`${s.done}/${s.total} done`));
  if(s.exShift)detail.push(L(`Ex-F. revize ${signed(s.exShift)} ${dayUnit()}`,`Ex-F. revised ${signed(s.exShift)} ${dayUnit()}`));
  if(s.late.length)detail.push(L(`${s.late.length} geç bitiş`,`${s.late.length} late`));
  if(s.lostDays)detail.push(L(`kayıp zaman ${num(s.lostDays)} g`,`lost time ${num(s.lostDays)} d`));
  for(const w of s.warnings)detail.push(T(w));
  return {tone,key,main,note,detail:detail.join(' · ')};
}

/* ---------- şerit ---------- */
// Ana yolun sınırları yalnız siparişin sistem tarihlerinden gelir. Onaylar ve checklist bağımsızdır.
// Üretim ile Ex-F. sonrası arasındaki renk değişimi tam Ex-Factory taşındadır: yükleme onayı
// Ex-F.'den önce girilmiş olsa bile lojistik bölümü Ex-F.'de başlar.
const when=m=>m?R.ordinal(m.date||(m.target&&m.target.date)):null;
function phaseSections(road){
  const starts=[],exf=when(road.milestones.find(m=>m.id==='exFactory'));
  for(const phase of PHASES){
    const points=[];
    for(const m of road.milestones){
      if(m.phase!==phase||m.source!=='system')continue;
      const day=when(m);if(day==null)continue;
      points.push(day);
    }
    if(!points.length)continue;
    let a=Math.min(...points);
    if(phase==='logistics'&&exf!=null)a=exf;
    starts.push({phase,a,z:Math.max(a,...points)});
  }
  // Erken Retail hedefi, sonraki Antrepo planını çizginin dışında bırakmasın.
  const logistics=starts.find(s=>s.phase==='logistics'),sales=starts.find(s=>s.phase==='sales');
  if(logistics&&sales){
    if(logistics.z>sales.z)starts.pop(); // Tüm satış hedefleri antrepodan önce: hayali satış aralığı çizme.
    else sales.a=Math.max(sales.a,logistics.z);
  }
  return starts.map((item,i)=>({phase:item.phase,a:item.a,b:Math.max(item.a,starts[i+1]?.a??item.z)}));
}
// Dolu çizgi geçen zamanı gösterir. Gerçekleşme durumu yalnız taşın kendisindedir.
function segmentsOf(road,axis,t){
  const out=[];
  for(const section of phaseSections(road)){
    const name=T(PHASE_LABELS[section.phase]),days=section.b-section.a;
    const pieces=[];
    if(section.a<t)pieces.push({a:section.a,b:Math.min(section.b,t),style:'done'});
    if(section.b>t)pieces.push({a:Math.max(section.a,t),b:section.b,style:'next'});
    const shown=pieces.map(piece=>({...piece,a:Math.max(axis.min,piece.a),b:Math.min(axis.max,piece.b)})).filter(piece=>piece.b>piece.a);
    if(!shown.length)continue;
    const widest=shown.reduce((p,q)=>q.b-q.a>p.b-p.a?q:p);
    const title=`${name}: ${fmt(R.fromOrdinal(section.a))} – ${fmt(R.fromOrdinal(section.b))} · ${days} ${dayUnit()}`;
    for(const piece of shown)out.push({...piece,phase:section.phase,title,label:piece===widest?(days>0?`${name} · ${days} ${dayUnit()}`:name):''});
  }
  return out;
}
// Her etiket tarihine en yakın boş satırda kalır. Yüzde kutuları daralmada da
// kesişmez; uzun checklist adlarında satırın yüksekliğini CSS grid belirler.
function labelRows(items,phase=false){
  if(!items.length)return '';
  const rows=[],out=[],width=Math.max(360,trackWidth);
  items.sort((a,b)=>a.rank-b.rank||a.pos-b.pos);
  for(const item of items){
    const w=Math.min(100,(item.text.length*6.4+10)*100/width);
    const left=Math.max(0,Math.min(100-w,item.pos-w/2)),right=left+w;
    let row=rows.findIndex(boxes=>boxes.every(box=>left>=box.right||right<=box.left));
    if(row<0){row=rows.length;rows.push([]);}
    rows[row].push({left,right});
    const attr=item.id?` data-road-label="${esc(item.id)}" data-road-at="${item.at}"`:'';
    const cls=phase?'cpRoadPhaseLabel is-p-'+item.phase:'cpFlowNodeLabel cpRoadNodeLabel is-'+item.tone;
    out.push(`<span class="${cls}"${attr} style="grid-row:${row+1};margin-left:${pct(left)};width:${pct(w)}" title="${esc(item.title)}">${esc(item.text)}</span>`);
  }
  return `<div class="cpRoadLabelRows${phase?' is-phases':''}">${out.join('')}</div>`;
}
function labelRank(m,hollow){
  if(m.tone==='late')return 0;
  if(m.id==='exFactory')return 1;
  if(m.tone==='warn')return 2;
  if(!hollow&&m.source!=='system')return 3;
  if(m.source==='system')return 4;
  return 5;
}
// Her süreç kendi eksen satırında kalır. Görünür aralık dışında kalan
// uçlar kırpılır, etikette her zaman tam tarihler ve toplam süre gösterilir.
function intervalHtml(m,axis,t,editable){
  const {from,to,elapsed,remaining,closed}=m.interval;
  const start=R.ordinal(from),end=R.ordinal(to),target=R.ordinal(m.target?.date);
  const left=Math.max(axis.min,start),right=Math.min(axis.max,end);
  if(left>right)return '';
  const x=axis.x,inside=day=>day>=axis.min&&day<=axis.max;
  const name=milestoneLabel(m.id,m,true);
  const outcome=statusText(m);
  let finish=end===t?L('Bugün','Today'):'…';
  if(closed)finish=fmt(to);
  else if(target===end)finish=L('Hedef','Target')+' '+fmt(to);
  const parts=[name,fmt(from)+' → '+finish,outcome,elapsed+' '+dayUnit()];
  if(remaining)parts.push(L(remaining+' g kaldı',remaining+' d left'));
  if(m.delta>0)parts.push(L(m.delta+' g gecikme',m.delta+' d late'));
  const text=parts.join(' · '),title=text+'\n'+nodeTitle(m);
  const piece=(a,b,style)=>{
    a=Math.max(left,a);b=Math.min(right,b);
    return b>a?`<span class="cpFlowSeg cpRoadPart is-${style}" style="left:${pct(x(a))};width:${pct(x(b)-x(a))}"></span>`:'';
  };
  const point=(at,field,label)=>{
    if(!inside(at))return '';
    return `<span class="cpRoadEnd is-${field}" data-road-at="${at}" data-road-field="${field}"${editable&&field!=='open'?' data-road-drag':''} style="left:${pct(x(at))}" title="${esc(label+' · '+fmt(R.fromOrdinal(at)))}"></span>`;
  };
  const cutoff=target==null?t:Math.min(t,target);
  let bar=piece(start,cutoff,'elapsed')+piece(Math.max(start,cutoff),t,'late')+piece(Math.max(start,t),end,'next');
  bar+=point(start,'start',L('Başlangıç','Start'));
  if(!closed&&target!=null&&target>=start)bar+=point(target,'target',L('Hedef','Target'));
  if(closed)bar+=point(end,'date',L('Bitiş','End'));
  else if(end!==target)bar+=point(end,'open',outcome);
  const label=labelRows([{id:m.id,at:end,pos:(x(left)+x(right))/2,text,title,tone:m.tone,rank:0}]);
  return `<div class="cpRoadInterval" data-road-process="${m.id}"><div class="cpRoadIntervalAxis is-${m.tone}" role="button" tabindex="0" data-road-node="${m.id}" data-from="${start}" data-to="${end}" title="${esc(title)}" aria-label="${esc(text)}">${bar}</div>${label}</div>`;
}
function* laneBands(lane,axis){
  const {road}=lane;
  // Resmî tatil ve kapanış: yalnız bu siparişin yolunun uzandığı aralıkta, yolun altında ince hale.
  const spanLo=road.span?R.ordinal(road.span.min)-3:null,spanHi=road.span?R.ordinal(road.span.max)+4:null;
  for(const band of spanLo==null?[]:bandsOf(lane.scope,axis)){
    const a=Math.max(spanLo,R.ordinal(band.from)),b=Math.min(spanHi,R.ordinal(band.to)+1);
    if(b>a)yield {band,a,b};
  }
}
function trackHtml(lane,axis,today){
  const {road}=lane,x=axis.x,t=R.ordinal(today),editable=laneEditable(lane);
  const inside=o=>o!=null&&o>=axis.min&&o<=axis.max;
  let html='';
  for(const tick of axis.ticks)html+=`<span class="cpFlowTick" style="left:${pct(x(tick))}"></span>`;
  for(const {band,a,b} of laneBands(lane,axis)){
    const country=band.level==='turkey'?'TR':lane.scope.country;
    const region=root.BLProductionCalendarRuntime.countryName(country);
    const kind=band.level==='closure'?L('Üretim kapanışı','Production closure'):L('Resmî tatil','Public holiday');
    html+=`<span class="cpRoadBand is-${band.level}" style="left:${pct(x(a))};width:${pct(Math.max(x(b)-x(a),.25))}" title="${esc(region+' · '+kind+' · '+fmt(band.from)+(band.to!==band.from?' – '+fmt(band.to):'')+(band.labels.length?' · '+band.labels.join(', '):''))}"></span>`;
  }
  const retail=R.ordinal(lane.facts.retail);
  if(inside(retail))html+=`<span class="cpFlowMark is-retail" style="left:${pct(x(retail))}" title="${esc('Retail '+fmt(lane.facts.retail))}"></span>`;
  if(inside(t))html+=`<span class="cpFlowMark is-today" style="left:${pct(x(t))}" title="${esc(L('Bugün','Today')+' '+fmt(today))}"></span>`;
  const phases=[],labels=[],intervals=[];
  for(const seg of segmentsOf(road,axis,t)){
    const a=x(seg.a),b=x(seg.b);
    if(seg.label)phases.push({pos:(a+b)/2,text:seg.label,phase:seg.phase,title:seg.title,rank:0});
    html+=`<span class="cpFlowSeg cpRoadSeg is-${seg.style} is-p-${seg.phase}" style="left:${pct(a)};width:${pct(b-a)}" title="${esc(seg.title)}"></span>`;
  }
  // Referans tarihi bir gerçekleşme veya düzenlenebilir hedef değildir.
  const original=R.ordinal(lane.facts.originalExFactory);
  if(inside(original)){
    const date=fmt(lane.facts.originalExFactory);
    const title=L('Orijinal Ex-Factory tarihi','Original Ex-Factory Date')+' · '+date;
    html+=`<span class="cpRoadOriginal" data-road-original data-road-at="${original}" style="left:${pct(x(original))}" title="${esc(title)}" role="img" aria-label="${esc(title)}"></span>`;
    labels.push({pos:x(original),at:original,id:'originalExFactory',text:L('Orijinal Ex-F.','Original Ex-F.')+' '+date,tone:'original',title,rank:1});
  }
  for(const period of road.periods){
    const from=R.ordinal(period.from),a=Math.max(axis.min,from),b=Math.min(axis.max,R.ordinal(period.to)+1);
    if(b<=a)continue;
    const lost=period.kind==='lost',title=periodTitle(lane,period);
    html+=`<span class="cpRoadPeriod${lost?' is-lost':''}" role="button" tabindex="0" data-road-node="${period.id}" data-road-at="${from}" data-road-field="date"${editable?' data-road-drag':''} style="left:${pct(x(a))};width:${pct(Math.max(x(b)-x(a),.4))}" title="${esc(title)}" aria-label="${esc(title)}"></span>`;
    labels.push({pos:(x(a)+x(b))/2,id:period.id,at:from,title,text:lost?lostLabel(lane,period):milestoneLabel(period.id,period,true)+' '+fmt(period.from)+' – '+fmt(period.to),tone:lost?'late':'warn',rank:1});
  }
  for(const m of road.milestones){
    if(m.interval){intervals.push(m);continue;}
    const actual=R.ordinal(m.date),target=R.ordinal(m.target&&m.target.date),hollow=actual==null;
    const at=hollow?target:actual;
    if(!inside(at))continue;
    const movable=editable&&m.editable;
    // Plan ve doğrulanmamış tarihler, kendi gününde içi boş bir işaretle kalır.
    const ring=hollow||(m.source==='system'&&m.status!=='done');
    const key=KEY_DATES[m.id];
    const cls=`cpFlowNode cpRoadNode is-${m.tone} is-${m.status}${m.source==='system'?' is-fact':''}${m.source==='checklist'?' is-chk':''}${ring?' is-target':''}${key?` is-key is-key-${key}`:''}`;
    const title=nodeTitle(m);
    html+=`<span class="${cls}" role="button" tabindex="0" data-road-node="${m.id}" data-road-at="${at}" data-road-field="${hollow?'target':'date'}"${movable?' data-road-drag':''} style="left:${pct(x(at))}" title="${esc(title)}" aria-label="${esc(title)}"></span>`;
    labels.push({pos:x(at),id:m.id,at,title,text:nodeLabel(m,hollow),tone:m.tone,rank:labelRank(m,hollow)});
  }
  // Gerçek başlangıca göre sırala. Eşit günlerde katalog sırası korunur.
  if(intervals.length>1)intervals.sort((a,b)=>a.interval.from.localeCompare(b.interval.from));
  let rows='';
  for(const m of intervals)rows+=intervalHtml(m,axis,t,editable);
  const name=laneInfo(lane.row).title;
  return `<div class="cpRoadTimeline">${labelRows(phases,true)}<div class="cpFlowTrack cpRoadTrack${editable?' is-editable':''}" data-road-track role="group" aria-label="${esc(name+' — '+L('kilometre taşları','milestones'))}">${html}</div>${labelRows(labels)}${rows}</div>`;
}
function laneInfo(row){
  const read=key=>clean(row&&row[key]);
  return {title:[read('Order Code'),read('Model Name')].filter(Boolean).join(' · ')||'—'};
}
/* Özet alanları tablonun hücre metnidir (adapter.fieldText); tarih ve sayı etiketiyle yazılır. */
function summaryKeys(){
  if(summary)return summary;
  let list=null;try{list=JSON.parse(readStore(FIELDS_KEY)||'null');}catch(_){list=null;}
  summary=Array.isArray(list)?[...new Set(list.filter(key=>typeof key==='string'&&key&&key.length<=120))].slice(0,MAX_SUMMARY):DEFAULT_SUMMARY.slice();
  return summary;
}
function saveSummary(list){
  summary=list.slice(0,MAX_SUMMARY);
  const same=summary.length===DEFAULT_SUMMARY.length&&summary.every((key,i)=>key===DEFAULT_SUMMARY[i]);
  writeStore(FIELDS_KEY,same?null:JSON.stringify(summary));
}
function columnsList(){let list=[];try{list=adapter?.columns?.()||[];}catch(_){list=[];}return Array.isArray(list)?list:[];}
function fieldsHtml(row){
  const parts=[];
  for(const column of summaryColumns){
    let value='';try{value=clean(adapter.fieldText?.(row,column.key));}catch(_){value='';}
    if(!value)continue;
    parts.push(`<span title="${esc(column.label+': '+value)}">${esc(column.labelled?column.label+' '+value:value)}</span>`);
  }
  return parts.join(' · ');
}
// Sağ sütun: CP tablosundaki STATUS hücresinin aynısı (grup, adet, manuel işareti; aynı ton).
function statusHtml(row){
  let list=[];try{list=adapter.status?.(row)||[];}catch(_){list=[];}
  if(!list.length)return '<strong>—</strong>';
  return `<span class="cpRoadStatus">${list.map(item=>`<span class="badge b-${BADGE_TONES.has(item.tone)?item.tone:'gray'}">${esc(item.label)}${item.quantity!=null&&item.quantity!==''?` <b>${esc(num(item.quantity))}</b>`:''}</span>`).join('')}</span>`;
}
function statusPlain(row){
  let list=[];try{list=adapter.status?.(row)||[];}catch(_){list=[];}
  return list.map(item=>item.label+(item.quantity!=null&&item.quantity!==''?' '+num(item.quantity):'')).join(' · ');
}
// T&A kuralı olmayan (tarihsiz) checklist'ler yolda yer tutmaz; şerit bilgisinde adlarıyla listelenir.
function looseChecklists(lane){
  const placed=new Set(lane.road.milestones.filter(m=>m.source==='checklist').map(m=>m.id));
  return (lane.checklists||[]).filter(item=>!placed.has('chk:'+item.id));
}
function checklistOf(lane,id){return (lane&&lane.checklists||[]).find(item=>'chk:'+item.id===id)||null;}
// Model görseli uygulamanın ortak görsel katmanından gelir (CP tablosundaki görselin aynısı).
function thumbOf(row){
  let html='';try{html=adapter.imageHtml?.(row)||'';}catch(_){html='';}
  return `<span class="cpRoadThumb">${html}</span>`;
}
function laneEditable(lane){return canEditRow(lane.row)&&identityComplete(identityOf(lane.row));}
/* Şerit kutusu listede yerinde kalır; sınıfı, satır anahtarı ve içeriği ayrı yazılır (paintLanes). */
/* Sağ sütun başlığı tablonun Status sütun adıdır. Eksen boşta hazırlanır: başlık aynı anda okunur ki
   dil değişiminde iki başlık farklı dilde kalmasın (önceki çizimin etiketi + yeni dilin metni). */
function statusHead(){return (columnsList().find(column=>column.key==='STATUS')||{}).label||L('Durum','Status');}
function laneParts(lane,axis,today){
  const info=laneInfo(lane.row),result=resultOf(lane.road),editable=laneEditable(lane);
  const state=failed.has(lane.ref)?`<small class="cpRoadState is-late">${esc(L('Taşlar okunamadı','Milestones unavailable'))}</small>`:
    loading.has(lane.ref)&&!cache.has(lane.ref)?`<small class="cpRoadState">${esc(L('Taşlar yükleniyor…','Loading milestones…'))}</small>`:'';
  const loose=looseChecklists(lane);
  const chk=loose.length?`<span class="cpRoadChk" title="${esc(L('T&A tarihi olmayan checklist’ler — tarih kuralını “T&A şablonu”ndan verin','Checklists without a T&A date — give them a date rule under “T&A template”'))}">${esc('☐ '+loose.map(item=>(item.state==='done'?'✓ ':'')+item.name+(item.state==='progress'?` ${item.done}/${item.total}`:'')).join(' · '))}</span>`:'';
  const add=editable?`<button type="button" class="cpRoadAdd" data-road-add title="${esc(L('Bu siparişe kilometre taşı ekle','Add a milestone to this order'))}">${esc('+ '+L('Taş ekle','Add'))}</button>`:'';
  const cls=`cpFlowLane cpRoadLane is-${result.tone}`;
  const inner=`<div class="cpFlowLaneInfo cpRoadInfo">${thumbOf(lane.row)}<div class="cpRoadInfoText"><div class="cpFlowLaneTitle"><strong title="${esc(info.title)}">${esc(info.title)}</strong></div>`+
    `<div class="cpRoadFields">${fieldsHtml(lane.row)||'—'}</div>${chk||add?`<small>${chk}${add}</small>`:''}${state}</div></div>`+
    trackHtml(lane,axis,today)+
    // Sütun başlığı eksen satırındadır (tablodaki Status başlığı); şerit yalnız değeri taşır.
    `<div class="cpFlowResult cpRoadResult">${statusHtml(lane.row)}`+
    `<small class="is-${result.tone}">${esc([result.key,result.main,result.note].filter(Boolean).join(' · '))}</small>${result.detail?`<small title="${esc(result.detail)}">${esc(result.detail)}</small>`:''}</div>`;
  return {cls,ref:String(lane.ref),inner,key:cls+'\n'+lane.ref+'\n'+inner};
}
function axisHtml(axis,today){
  const t=R.ordinal(today);
  // GG.AA.YY etiketi tik çizgisinden sağa yazılır; sağ kenara sığmayan son etiket sola alınır,
  // önceki etikete çarpacaksa yazılmaz (çizgi kalır).
  const W=Math.max(trackWidth,1),LABEL=58;let lastEnd=-Infinity;
  const ticks=axis.ticks.map(o=>{
    const px=axis.x(o)/100*W,end=px+LABEL<=W;
    const from=end?px:px-LABEL;
    if(from<lastEnd+6)return '';
    lastEnd=end?px+LABEL:px;
    return `<span class="cpFlowTickLabel${end?'':' is-end'}" style="left:${pct(axis.x(o))}">${esc(fmt(R.fromOrdinal(o)))}</span>`;
  }).join('');
  const now=t>=axis.min&&t<=axis.max?`<span class="cpFlowMarkLabel is-today ${axis.x(t)>88?'is-before':'is-after'}" style="left:${pct(axis.x(t))}">${esc(L('Bugün','Today'))}</span>`:'';
  return `<span class="cpRoadHead">${esc(L('Sipariş · model','Order · style'))}</span><div class="cpFlowAxis" aria-hidden="true">${ticks}${now}</div><span class="cpRoadHead is-end">${esc(statusHead())}</span>`;
}
/* Ana tarihler (Ex-F. / yükleme onayı, MB, Retail) kendi renginde ve daha büyük çizilir; durum yine
   okunur: gerçekleşen dolu, planlı içi boş, geç / tarihi geçmiş olanın çevresinde durum rengi halka. */
const KEY_DATES=Object.freeze({exFactory:'exf',loading:'exf',inStore:'mb',retail:'retail'});
function drawLegend(el){
  const legend=el.querySelector('[data-road-legend]'),checks=hasChecklists();
  if(!checks)roadFilters.delete('checklist');
  legend.setAttribute('aria-label',L('Yol filtreleri · Seçilenlerden herhangi biri','Road filters · Match any selection'));
  const item=(key,cls,text)=>`<button type="button" class="${cls}" data-road-filter="${key}" aria-pressed="false"><i></i>${esc(text)}</button>`;
  setHtml(legend,
    item('production','is-p-production',T(PHASE_LABELS.production))+
    item('post','is-p-post',L('Ex-F. sonrası','After Ex-F.'))+
    item('original','is-node is-original',L('Orijinal Ex-F.','Original Ex-F.'))+
    item('exf','is-node is-key is-key-exf',L('Ex-F. / Yükleme onayı','Ex-F. / Loading approval'))+
    item('mb','is-node is-key is-key-mb',L('MB','MB'))+
    item('retail','is-node is-key is-key-retail',L('Retail','Retail'))+
    item('start','is-node is-node-start',L('Başlangıç','Start'))+
    item('warn','is-node is-node-warn',L('Devam Etmekte','In progress'))+
    item('done','is-node is-node-done',L('Bitiş','End'))+
    item('failed','is-node is-node-late',L('Reddedildi','Rejected'))+
    item('late','is-node is-node-late',L('Gecikme / sorun','Delay / issue'))+
    item('target','is-node is-target',L('Hedef','Target'))+
    item('elapsed','is-elapsed',L('Geçen süre','Elapsed time'))+
    item('next','is-next',L('Plan','Plan'))+
    item('turkey','is-turkey',L('Türkiye tatili','Turkish public holiday'))+
    item('holiday','is-holiday',L('Diğer ülke tatili','Other country holiday'))+
    item('closure','is-closure',L('Kapanış','Closure'))+
    item('lost','is-lost',L('Kayıp zaman','Lost time'))+
    (checks?item('checklist','is-node is-chk',L('Checklist','Checklist')):'')+
    `<button type="button" data-road-clear-filters hidden>${esc(L('Yol filtrelerini temizle','Clear road filters'))}</button>`);
  // Aynı düğmeler odakta kalsın; dil veya checklist değişmedikçe yeniden kurma.
  for(const button of legend.querySelectorAll('[data-road-filter]')){
    const pressed=String(roadFilters.has(button.dataset.roadFilter));
    if(button.getAttribute('aria-pressed')!==pressed)button.setAttribute('aria-pressed',pressed);
  }
  const clear=legend.querySelector('[data-road-clear-filters]'),hideClear=roadFilters.size===0;
  if(clear.hidden!==hideClear)clear.hidden=hideClear;
}
function matchesRoad(lane,axis,t){
  const {road,facts}=lane;
  const has=key=>roadFilters.has(key);
  if(has('original')&&facts.originalExFactory)return true;
  if(has('checklist')&&lane.checklists.length)return true;
  if(road.periods.some(period=>has(period.kind)))return true;
  for(const m of road.milestones){
    // Bir taş birden fazla başlıkla eşleşebilir (ör. geç tamamlanan onay).
    if(has(KEY_DATES[m.id]))return true;
    if(has('done')&&m.status==='done')return true;
    if(has('failed')&&m.status==='failed')return true;
    if(has('late')&&m.tone==='late')return true;
    if(m.processStatus==='start'){
      if(has('start'))return true;
    }else if(has('warn')&&(m.tone==='warn'||m.status==='open'))return true;
    if(m.interval){
      if(has('elapsed')&&m.interval.elapsed>0)return true;
      if(has('next')&&m.interval.remaining>0)return true;
      if(has('target')&&!m.interval.closed&&m.target?.date>=m.interval.from)return true;
    }else if(has('target')&&(m.source==='system'?m.status!=='done':!m.date&&m.target?.date))return true;
  }
  if(has('production')||has('post')||has('elapsed')||has('next')){
    for(const {phase,a,b} of phaseSections(road)){
      if(b<=a)continue;
      if(has(phase==='production'?'production':'post'))return true;
      if((has('elapsed')&&a<t)||(has('next')&&b>t))return true;
    }
  }
  if(has('holiday')||has('turkey')||has('closure')){
    for(const {band} of laneBands(lane,axis))if(has(band.level))return true;
  }
  return false;
}
function hasChecklists(){try{return adapter?.hasChecklists?.()===true;}catch(_){return false;}}
function lanesOf(rows){
  const seen=new Set(),lanes=[];
  for(const row of rows||[]){const ref=String(adapter.ref(row)||'');if(!ref||seen.has(ref))continue;seen.add(ref);lanes.push({row,ref});}
  return lanes;
}
function buildLane(lane,today){
  const tpl=template&&template.value?template.value:FALLBACK_TEMPLATE;
  lane.facts=factsOf(lane.row);lane.scope=scopeOf(lane.row);
  // PLM numune durumu ekip şablonunda kapalıysa okunmaz bile.
  lane.plm=tpl.showPlm===false?{}:plmOf(lane.row);
  let checklists=[];try{checklists=adapter.checklists?.(lane.row)||[];}catch(_){checklists=[];}
  lane.checklists=Array.isArray(checklists)?checklists:[];
  // Operasyon aşaması (tablodaki STATUS): Ex-F. / Handover / Antrepo gerçekleşti mi?
  let stage='';try{stage=adapter.stage?.(lane.row)||'';}catch(_){stage='';}
  lane.stage=stage;
  if(R.stageReached('arrival',stage)){
    const primary=root.BLBusinessRules?.selectPrimaryLogisticSegment?.(lane.row._logisticSegments);
    if(primary?.entry&&!primary.synthetic)lane.facts.entry=dateIso(primary.entry);
  }
  lane.road=R.buildRoad({facts:lane.facts,entries:cache.get(lane.ref)||{},plm:lane.plm,checklists:lane.checklists,template:tpl,today,calendar:tpl.shiftToWorkday?lane.scope.calendar:null,stage});
  return lane;
}
function render(){
  if(!adapter)return;
  const el=host(true);if(!el)return;
  renderPending=false;
  const wrap=el.parentElement;
  /* Şerit genişliği DOM'a yazmadan ÖNCE okunur: tabloyu gizleyip hemen ölçmek büyük belgede
     zorunlu, ikinci bir yerleşim hesabı yaptırır. Görünüm gizliyken önceki ölçü kullanılır. */
  if(!el.hidden&&wrap.classList.contains('cpRoadMode')){const measured=el.querySelector('.cpRoadLane .cpRoadTrack')?.clientWidth;if(measured)trackWidth=measured;}
  if(el.hidden||!el.querySelector('.cpRoadTrack'))trackWidth=Math.max(360,wrap.clientWidth-590);
  if(!wrap.classList.contains('cpRoadMode'))wrap.classList.add('cpRoadMode');
  const justShown=el.hidden;
  if(el.hidden)el.hidden=false;
  let rows=[];try{rows=adapter.rows()||[];}catch(err){console.warn('[CP Yol] satırlar alınamadı',err);}
  // Siparişler pencereli veri kullanır. Yalnız ekrana alınacak bölümün
  // eksik pencerelerini isteriz; boş satırdan sipariş anahtarı üretilmez.
  const pageSize=rows.length;
  if(orders)rows=adapter.loadedRows(rows.slice(0,limit));
  const pendingRows=orders&&rows.length<Math.min(pageSize,limit);
  const lanes=lanesOf(rows),today=todayIso();
  watchDay(today);
  void ensureTemplate();
  const shown=lanes.slice(0,limit);
  requestMissing(shown);
  rulerBar(el);
  setText(el.querySelector('[data-road-title]'),L('Yol görünümü','Road view'));
  let total=lanes.length;try{total=Number(adapter.total?.())||lanes.length;}catch(_){}
  drawLegend(el);
  if(!roadFilters.size)setText(el.querySelector('[data-road-count]'),`${num(orders?pageSize:lanes.length)} / ${num(total)} `+L('satır · geçerli filtre, sıralama ve sayfa','rows · current filters, sorting and page'));
  el.querySelector('[data-road-zoom]').setAttribute('aria-label',L('Zaman aralığı','Time range'));
  setHtml(el.querySelector('[data-road-zoom]'),ZOOMS.map(value=>`<button type="button" class="tbtn" data-road-zoom-value="${value}" aria-pressed="${zoom===value}">${esc(value==='fit'?L('Sığdır','Fit'):L(`${value} ay`,`${value} mo`))}</button>`).join(''));
  setText(el.querySelector('[data-road-hint]'),orders?L('Salt okunur · Ayrıntılar için bir kilometre taşına tıklayın.','Read-only · Click a milestone for details.'):adapter.serverBacked?.()?L('Taşa tıkla: düzenle · Sürükle: tarihi kaydır · Yolda boş yere tıkla: taş ekle','Click a milestone to edit · Drag to move its date · Click an empty spot on the road to add'):'');
  const columns=columnsList(),wanted=new Set(summaryKeys());
  summaryColumns=columns.filter(column=>wanted.has(column.key));
  const colsButton=el.querySelector('[data-road-columns]');
  setText(colsButton,colsButtonText());
  colsButton.title=L('Özette gösterilecek alanlar, sütun filtresi ve sıralama','Fields in the order summary, column filters and sorting');
  colsButton.classList.toggle('is-active',filterCount()>0);
  if(colsPop)renderCols();
  const tplButton=el.querySelector('[data-road-template]');
  tplButton.hidden=orders;
  setText(tplButton,L('T&A şablonu','T&A template'));
  tplButton.title=L('Kilometre taşı hedeflerini Ex-F. / OPD tarihine göre üreten ekip şablonu','Team template that derives milestone targets from the Ex-F. / OPD date');
  setText(el.querySelector('[data-road-exit]'),L('Tablo görünümüne dön','Back to table view'));
  const notice=el.querySelector('[data-road-notice]'),notes=[];
  if(!adapter.serverBacked?.())notes.push(esc(L('Manuel kilometre taşları sunucu bağlantısıyla okunur ve kaydedilir; şu an yalnız sistem tarihleri gösteriliyor.','Manual milestones are read and saved through the server connection; only system dates are shown now.')));
  if(orders&&adapter.serverBacked?.()&&!adapter.canReadMilestones())notes.push(esc(L('Manuel kilometre taşlarını görmek için CP erişimi gerekir.','CP access is required to view manual milestones.')));
  if(pendingRows)notes.push(esc(L('Bazı siparişler henüz yüklenmedi.','Some orders have not loaded yet.'))+` <button type="button" class="tbtn" data-road-retry>${esc(L('Yeniden dene','Retry'))}</button>`);
  if(failed.size)notes.push(esc(L('Bazı satırların kilometre taşları okunamadı.','Milestones of some rows could not be read.'))+` <button type="button" class="tbtn" data-road-retry>${esc(L('Yeniden dene','Retry'))}</button>`);
  if(templateFailed)notes.push(esc(L('T&A şablonu okunamadı; hedefler gösterilmiyor.','The T&A template could not be read; targets are not shown.')));
  else if(template?.example&&orders)notes.push(esc(L('Hedefler örnek T&A şablonundan hesaplanıyor.','Targets use the example T&A template.')));
  else if(template&&template.example)notes.push(esc(L('Hedefler örnek T&A şablonundan hesaplanıyor; ekip kuralınıza göre “T&A şablonu”ndan düzenleyin.','Targets come from the example T&A template; adjust them under “T&A template” to match your team rule.')));
  const noticeHtml=notes.join(' · ');
  setHtml(notice,noticeHtml);
  notice.hidden=!noticeHtml;
  const rest=orders?pageSize-limit:lanes.length-shown.length;
  const tail=rest>0?`<div class="cpRoadMore"><button type="button" class="tbtn" data-road-more>${esc(L('Daha fazla göster','Show more'))} · ${num(rest)} ${esc(L('satır kaldı','rows left'))}</button></div>`:'';
  paintLanes(el,shown,today,tail,++renderJob,justShown,pendingRows);
}
/* Şeritler zaman dilimli partilerle kurulur, sonra YERİNDE güncellenir (ölçüm, 30k satır, 50 şerit):
   - Önce tüm yollar kurulur (Sığdır ekseni hepsine bağlı); kurulum 14 ms'lik dilimlerle yapılır.
   - Şerit kutuları listede konumlarında kalır; yalnız içeriği değişen kutu yeniden yazılır. Listenin
     ortasına şerit eklemek / şeridi değiştirmek, uygulamanın konumsal (:nth-child) kuralları yüzünden
     sonraki TÜM şeritleri yeniden stillendiriyordu: 6 şerit başa eklenince 18 ms, sona eklenince 0,3 ms.
     Bu yüzden liste yalnız sonundan büyür ya da kısalır.
   - Görünür şeridin yerleşimi birkaç ms (ekran dışı şerit content-visibility ile atlanır); bir karede en
     fazla WRITES_PER_FRAME şerit yazılır.
   - Kurulum ana iş parçacığı boşalınca başlar (en fazla IDLE_WAIT_MS bekler): arama/filtre sonrası gizli
     tablonun ertelenmiş işleri (alt toplam, KPI, başlık grupları, yükseklik) ~100 ms sürüyor; yol kareleri
     onlarla aynı karelere düşünce kare 50 ms'yi aşıyordu.
   Yeni çizim başlarsa eski iş bırakılır; yarım kalan liste yeni çizimin karşılaştırmasıyla tamamlanır. */
const SLICE_MS=14,WRITES_PER_FRAME=4,IDLE_WAIT_MS=200;
let renderJob=0;
const clock=()=>root.performance?.now?.()??Date.now();
function later(fn){root.setTimeout(fn,0);}
function idle(fn){if(root.requestIdleCallback)root.requestIdleCallback(()=>fn(),{timeout:IDLE_WAIT_MS});else later(fn);}
function nextFrame(fn){if(root.requestAnimationFrame)root.requestAnimationFrame(fn);else root.setTimeout(fn,16);}
// Şeridin çizildiği eksen: kısmi güncellemede henüz yenilenmemiş şerit eski eksenle çizilmiştir;
// tıklama / sürükleme konumu o şeridin kendi ekseniyle tarihe çevrilir.
const drawnAxis=new WeakMap();
function laneAxis(laneEl){return (laneEl&&drawnAxis.get(laneEl))||lastAxis;}
function setHtml(node,html){if(node&&node._roadHtml!==html){node.innerHTML=html;node._roadHtml=html;}}
function setText(node,text){if(node&&node.textContent!==text)node.textContent=text;}
function writeLane(slot,part){
  if(slot.className!==part.cls)slot.className=part.cls;
  if(slot.dataset.roadRef!==part.ref)slot.dataset.roadRef=part.ref;
  slot.innerHTML=part.inner;slot._roadKey=part.key;
}
function clearLanes(el){const lanesEl=el?.querySelector('[data-road-lanes]');if(lanesEl){lanesEl.textContent='';lanesEl._roadHtml=null;}}
function paintLanes(el,shown,today,tail,job,justShown,pendingRows){
  const lanesEl=el.querySelector('[data-road-lanes]'),axisEl=el.querySelector('[data-road-axis]');
  const scanned=shown.length;
  const reading=roadFilters.size&&shown.some(lane=>loading.has(lane.ref));
  function updateCount(){
    const text=reading?L('Taşlar yükleniyor…','Loading milestones…'):L(`${num(shown.length)} / ${num(scanned)} satır eşleşti`,`${num(shown.length)} / ${num(scanned)} rows matched`);
    setText(el.querySelector('[data-road-count]'),text);
  }
  function empty(){
    if(roadFilters.size)updateCount();
    lanesByRef=new Map();lastAxis=axisOf(shown,today);
    setHtml(axisEl,axisHtml(lastAxis,today));
    const message=roadFilters.size?L('Yüklenen satırlarda eşleşme yok.','No matches in loaded rows.'):L('Gösterilecek satır yok.','No rows to display.');
    setHtml(lanesEl,(pendingRows||reading?'':`<div class="cpRoadEmpty">${esc(message)}</div>`)+tail);
    refreshRange(el);syncPop();
  }
  if(!shown.length)return empty();
  let checked=0,matched=0;
  const t=R.ordinal(today);
  let built=0,prepared=0,painted=0,axis=null,axisMarkup='',parts=null,first=true;
  const build=()=>{
    if(job!==renderJob)return;
    const until=clock()+SLICE_MS;
    if(!axis){
      do{buildLane(shown[built],today);built++;}while(built<shown.length&&clock()<until);
      if(built<shown.length){later(build);return;}
      axis=axisOf(shown,today);
    }
    if(!parts){
      // Aynı eksende takvim bantlarını eşleştir. Sıralamayı koru ve yalnız eşleşen şeritlerin HTML'ini hazırla.
      if(roadFilters.size){
        while(checked<scanned&&clock()<until){
          const lane=shown[checked++];
          if(matchesRoad(lane,axis,t))shown[matched++]=lane;
        }
        if(checked<scanned){later(build);return;}
        shown.length=matched;
        if(!matched)return empty();
        updateCount();
      }
      axisMarkup=axisHtml(axis,today);parts=new Array(shown.length);
    }
    // Şerit HTML'i de boşta hazırlanır: çizim karesi yalnız değişen kutuyu DOM'a yazar
    // (karede üretilince 4 şeritlik karede JS 15 ms'yi buluyordu).
    while(prepared<shown.length&&clock()<until){parts[prepared]=laneParts(shown[prepared],axis,today);prepared++;}
    if(prepared<shown.length){later(build);return;}
    // Görünüm bu çizimde açıldıysa ilk şeritler tablonun gizlendiği karede değil, sonrakinde yazılır.
    nextFrame(justShown?()=>nextFrame(paint):paint);
  };
  const paint=()=>{
    if(job!==renderJob)return;
    // Sürükleme sürerken şerit değiştirilmez; bırakınca yeniden çizilir.
    if(drag&&drag.moved){renderPending=true;return;}
    if(first){
      first=false;
      lanesByRef=new Map(shown.map(lane=>[lane.ref,lane]));lastAxis=axis;
      setHtml(axisEl,axisMarkup);
      // Boş durum yazısı ve "daha fazla" satırı listenin sonundadır; kaldırmak şeritleri kaydırmaz.
      if(lanesEl._roadHtml!=null){lanesEl.textContent='';lanesEl._roadHtml=null;}
      const end=lanesEl.lastElementChild;if(end&&!end.classList.contains('cpRoadLane'))end.remove();
      if(playEntrance){playEntrance=false;if(root.BLMotionPlus?.enabled?.())root.BLMotionPlus.play('overlay',lanesEl);}
    }
    const until=clock()+SLICE_MS;let writes=0;
    while(painted<shown.length&&writes<WRITES_PER_FRAME&&clock()<until){
      const index=painted++,part=parts[index];
      let slot=lanesEl.children[index];
      if(!slot){slot=doc.createElement('div');lanesEl.appendChild(slot);}
      if(slot._roadKey!==part.key){writeLane(slot,part);writes++;}
      drawnAxis.set(slot,axis);
    }
    if(painted<shown.length){nextFrame(paint);return;}
    // Fazla kalan eski şeritler sondan kalkar; "daha fazla" satırı sona eklenir.
    while(lanesEl.children.length>shown.length)lanesEl.lastElementChild.remove();
    if(tail)lanesEl.insertAdjacentHTML('beforeend',tail);
    refreshRange(el);syncPop();
  };
  idle(build);
}

/* ---------- grafik üstü düzenleme: küçük kutu ---------- */
/* Kutu tek taşı düzenler. Karşılaştırma tabanı kutu açıldığı andaki kayıttır ve
   kutu açıkken değişmez: arada başkası kaydettiyse sunucu çakışma döndürür, değer
   sessizce ezilmez. Kullanıcı bir şey yazmadıysa canlı yenileme kutuyu tazeler. */
function rawOf(entry){const raw={};FIELDS.forEach(key=>{raw[key]=entry&&entry[key]||'';});return raw;}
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
  return list.map(item=>[R.statusLabel(id,item.status||R.processStatus(item),lang())||'',item.start?fmt(item.start)+' → '+(item.date?fmt(item.date):'…'):fmt(item.date),item.byName||''].filter(value=>value&&value!=='—').join(' · ')).filter(Boolean).join('\n');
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
    let text=L('Şablon hedefi','Template target')+' '+fmt(target.date)+` (${anchor} ${signed(target.offset)} ${dayUnit()})`;
    if(target.shiftedFrom)text+=' · '+L(`${fmt(target.shiftedFrom)} çalışılmayan gün`,`${fmt(target.shiftedFrom)} is a non-working day`);
    return text;
  }
  return '';
}
function readOnlyReason(lane){
  if(!adapter.serverBacked?.())return L('Sunucu bağlantısı olmadan kilometre taşı kaydedilemez.','Milestones cannot be saved without the server connection.');
  if(!identityComplete(identityOf(lane.row)))return L('Model adı ya da renk kodu olmayan satırda kilometre taşı tutulamaz.','Milestones need a style name and a colour code on the row.');
  if(!canEditRow(lane.row))return L('Bu siparişi düzenleme yetkin yok; kayıt salt okunur.','You cannot edit this order; the record is read-only.');
  return '';
}
function popAnchorRect(){
  const el=host(false);if(!pop||!el)return null;
  const laneEl=el.querySelector(`[data-road-ref="${cssEsc(pop.ref)}"]`);if(!laneEl)return null;
  if(pop.mode!=='add'){const node=laneEl.querySelector(`[data-road-node="${pop.id}"]`);if(node)return node.getBoundingClientRect();}
  const track=laneEl.querySelector('[data-road-track]'),axis=laneAxis(laneEl);if(!track||!axis)return null;
  const r=track.getBoundingClientRect(),o=pop.at!=null?pop.at:R.ordinal(todayIso());
  const px=r.left+Math.max(0,Math.min(100,axis.x(o)))/100*r.width;
  return {left:px-5,right:px+5,top:r.top+22,bottom:r.top+32};
}
function placePop(){
  if(!pop)return;
  const rect=popAnchorRect();
  if(!rect){if(!pop.dirty&&!pop.saving)closePop(true);return;}
  const el=pop.el,w=el.offsetWidth,h=el.offsetHeight,vw=root.innerWidth||1200,vh=root.innerHeight||800,gap=8;
  let left=(rect.left+rect.right)/2-w/2;left=Math.max(gap,Math.min(vw-w-gap,left));
  let top=rect.bottom+gap;if(top+h>vh-gap&&rect.top-gap-h>=gap)top=rect.top-gap-h;
  top=Math.max(gap,Math.min(vh-h-gap,top));
  el.style.left=Math.round(left)+'px';el.style.top=Math.round(top)+'px';
}
// Şerit yeniden çizildi (canlı yenileme, filtre, dil): kutu yeni düğüme yaslanır.
function syncPop(){
  if(!pop)return;
  const lane=lanesByRef.get(pop.ref);if(lane)pop.lane=lane;
  if(pop.mode==='add'&&cache.has(pop.ref)&&pop.entries!==cache.get(pop.ref)){
    pop.entries=cache.get(pop.ref);renderPop();return;
  }
  // Canlı yenilemede sistem taşının açık bilgi kutusu eski gerçekleşme durumunu göstermesin.
  if(lane&&pop.mode==='info'&&R.itemFor(pop.id)?.source==='system'){
    if(!lane.road.milestones.some(m=>m.id===pop.id)){closePop(true);return;}
    const focus=pop.el.contains(doc.activeElement)?(doc.activeElement.hasAttribute('data-pop-lost')?'[data-pop-lost]':'[data-pop-close]'):null;
    renderPop();
    if(focus&&pop)(pop.el.querySelector(focus)||pop.el.querySelector('[data-pop-close]'))?.focus({preventScroll:true});
    return;
  }
  if(pop.mode==='edit'&&!pop.dirty&&!pop.saving&&cache.has(pop.ref)){
    const fresh=(cache.get(pop.ref)||{})[pop.id]||null;
    if(contentOf(pop.id,fresh)!==contentOf(pop.id,pop.base)||stampText(fresh)!==stampText(pop.base)){pop.base=fresh;pop.draft=rawOf(fresh);renderPop();return;}
  }
  placePop();
}
function captureDraft(){
  if(!pop||!pop.draft)return;
  // Uygulama tarih alanlarını GG.AA.YY metin kopyasıyla zenginleştirir (data-f kopyalanır);
  // değerin kaynağı gizli yerel type=date alanıdır.
  pop.el.querySelectorAll('[data-f]:not(.dateKeyboardInput)').forEach(input=>{pop.draft[input.dataset.f]=input.value;});
}
function editHtml(state){
  const item=R.itemFor(state.id),lane=state.lane,d=state.draft,m=lane.road.milestones.find(x=>x.id===state.id)||null;
  const dis=state.saving?' disabled':'';
  const head=item.custom?`${item.number>1?`<span>${item.number}.</span>`:''}<input type="text" data-f="label" maxlength="${R.LIMITS.label}" value="${esc(d.label||'')}" placeholder="${esc(L('Olay adı','Event name'))}" aria-label="${esc(L('Olay adı','Event name'))}"${dis}>`:`<b>${esc(milestoneLabel(state.id,d,false))}</b>`;
  const calendar=lane.scope.country?` data-exf-cal-country="${esc(lane.scope.country)}" data-exf-cal-makers="${esc(lane.scope.makerKeys)}"`:'';
  const field=(f,label)=>`<label class="cpRoadPopField"><span>${esc(label)}</span><input type="date" data-f="${f}"${calendar} value="${esc(d[f]||'')}"${dis}></label>`;
  const dates=item.type==='period'?field('date',L('Başlangıç','Start'))+field('until',L('Bitiş','End')):field('start',L('Başlangıç','Start'))+field('date',L('Bitiş','End'))+field('target',L('Hedef (elle)','Target (manual)'));
  const process=item.lost?`<label class="cpRoadPopField"><span>${esc(L('Süreç','Process'))}</span><select data-f="process"${dis}>${processOptions(lane,d.process)}</select></label>`:'';
  const notePlaceholder=item.lost?L('Gerekçe (ör. numune geç geldi)','Reason (e.g. sample arrived late)'):L('Not / yorum','Note / comment');
  const statuses=item.type==='period'?[]:R.PROCESS_STATUSES,selected=R.processStatus(d);
  const chips=statuses.length?`<div class="cpRoadPopStatus" role="group" aria-label="${esc(L('Durum','Status'))}">${statuses.map(value=>`<button type="button" class="tbtn is-${value}" data-pop-status="${value}" aria-pressed="${selected===value}"${dis}>${esc(R.statusLabel(state.id,value,lang()))}</button>`).join('')}</div>`:'';
  const hints=[targetHint(m),evidenceText(item,lane)].filter(Boolean);
  if(item.type!=='period')hints.push(L('Başlangıç paralel yolu açar. Hedefe tahmini, bitişe gerçekleşen tarihi girin.','Start adds a parallel timeline. Use Target for the estimate and End for the actual finish.'));
  const entry=state.base,history=historyText(state.id,entry);
  const meta=[stampText(entry),history?L(`${entry.history.length} önceki kayıt`,`${entry.history.length} earlier`):''].filter(Boolean).join(' · ');
  return `<div class="cpRoadPopHead">${head}<button type="button" class="cpRoadPopX" data-pop-close aria-label="${esc(L('Kapat','Close'))}">×</button></div>`+
    (hints.length?`<small class="cpRoadPopHint">${hints.map(esc).join('<br>')}</small>`:'')+
    `<div class="cpRoadPopDates${item.type==='period'?'':' is-process'}">${dates}</div>${process}${chips}`+
    `<input type="text" class="cpRoadPopNote" data-f="note" maxlength="${R.LIMITS.note}" value="${esc(d.note||'')}" placeholder="${esc(notePlaceholder)}" aria-label="${esc(notePlaceholder)}"${dis}>`+
    lostButton(state)+
    (meta?`<small class="cpRoadPopMeta"${history?` title="${esc(history)}"`:''}>${esc(meta)}</small>`:'')+
    (state.message?`<p class="cpRoadPopMsg is-${state.tone||'muted'}" role="status">${esc(state.message)}</p>`:'')+
    `<div class="cpRoadPopActions"><button type="button" class="tbtn" data-pop-clear${dis}>${esc(L('Temizle','Clear'))}</button><button type="button" class="cpaBtn" data-pop-save${dis}>${esc(state.saving?L('Kaydediliyor…','Saving…'):L('Kaydet','Save'))}</button></div>`;
}
/* Kişisel checklist taşı: durum, hedef, adımlar; sıradaki adım burada da işaretlenir (Checklist sütunuyla aynı kayıt). */
function checklistInfoHtml(state,m){
  const c=checklistOf(state.lane,state.id),lines=[[m.date?fmt(m.date):'',statusText(m)].filter(Boolean).join(' · ')];
  if(m.target&&m.target.date)lines.push(targetHint(m)||L('Hedef','Target')+' '+fmt(m.target.date));
  if(m.target&&m.target.date&&m.delta&&m.status!=='done')lines.push(m.delta>0?L(`${m.delta} g gecikmiş`,`${m.delta} d overdue`):relDays(-m.delta));
  const steps=c&&c.steps.length?`<ol class="cpRoadPopSteps">${c.steps.map((step,i)=>`<li class="${i<c.done?'is-done':i===c.done?'is-next':''}">${esc((i<c.done?'✓ ':'')+step)}</li>`).join('')}</ol>`:'';
  const next=c&&c.state!=='done'?`<button type="button" class="cpaBtn" data-pop-chk-step="1">${esc(c.nextStep?L(`“${c.nextStep}” yapıldı`,`Mark “${c.nextStep}” done`):L('Yapıldı','Mark done'))}</button>`:'';
  const undo=c&&c.done>0?`<button type="button" class="tbtn" data-pop-chk-step="-1">${esc(L('Son işareti geri al','Undo last tick'))}</button>`:'';
  return `<div class="cpRoadPopHead"><b>${esc(m.label)}</b><button type="button" class="cpRoadPopX" data-pop-close aria-label="${esc(L('Kapat','Close'))}">×</button></div>`+
    lines.filter(Boolean).map(text=>`<span class="cpRoadPopLine">${esc(text)}</span>`).join('')+steps+
    `<small class="cpRoadPopHint">${esc(L('Kişisel checklist: yalnız size görünür; işaretler CP’deki Checklist sütunuyla aynıdır. Tarih kuralı “T&A şablonu”ndadır.','Personal checklist: only you see it; ticks are shared with the Checklist column in CP. Its date rule is under “T&A template”.'))}</small>`+
    (next||undo?`<div class="cpRoadPopActions">${undo||'<span></span>'}${next}</div>`:'');
}
function stepChecklist(state,delta){
  const c=checklistOf(state.lane,state.id);if(!c)return;
  let ok=false;try{ok=adapter.checklistStep?.(state.lane.row,c.id,delta)===true;}catch(_){ok=false;}
  if(!ok){toast(L('İşaret kaydedilemedi.','The tick could not be saved.'));return;}
  buildLane(state.lane,todayIso());
  if(state.lane.road.milestones.some(m=>m.id===state.id))renderPop();else{state.returnFocus=true;closePop(true);}
  schedule();
}
function popLabel(state){
  if(state.mode==='add')return L('Taş ekle','Add milestone');
  const item=R.itemFor(state.id);if(item)return milestoneLabel(state.id,state.draft||cache.get(state.ref)?.[state.id],false);
  return (state.lane.road.milestones.find(m=>m.id===state.id)||{}).label||'';
}
const STAGE_DATES=new Set(['exFactory','loading','handover','arrival','retail','inStore']);
function infoHtml(state){
  const item=R.itemFor(state.id),lane=state.lane,m=lane.road.milestones.find(x=>x.id===state.id)||null;
  if(!item&&m&&m.source==='checklist')return checklistInfoHtml(state,m);
  const period=lane.road.periods.find(p=>p.id===state.id)||null;
  const lines=[];
  if(period){
    lines.push(fmt(period.from)+' – '+fmt(period.to)+(period.kind==='lost'?' · '+lostDaysText(period.days):''));
    const name=period.kind==='lost'?processName(lane,period.process,false):'';if(name)lines.push(L('Süreç','Process')+': '+name);
  }
  else if(m){
    if(m.interval)lines.push(L('Başlangıç','Start')+' '+fmt(m.interval.from)+' · '+m.interval.elapsed+' '+dayUnit());
    lines.push([statusText(m),m.date?fmt(m.date):''].filter(Boolean).join(' · '));
    if(m.id==='retail')lines.push(L('Retail tarihi hedeftir. Antrepo girişi Retail’e aktarımı doğrulamaz.','Retail is a target date. Warehouse entry does not confirm transfer to Retail.'));
    if(m.id==='inStore')lines.push(L('MB, mağaza girişi için bütçelenen tarihtir.','MB is the budgeted date for store entry.'));
    if(STAGE_DATES.has(m.id)){const text=statusPlain(lane.row);if(text)lines.push(L('Statü','Status')+': '+text);}
    if(m.target&&m.target.date&&m.target.source==='original'&&m.delta!=null)lines.push(targetName(m)+' '+fmt(m.target.date)+` (${signed(m.delta)} ${dayUnit()})`);
    else if(m.target&&m.target.date&&m.target.source==='retail'&&m.delta!=null)lines.push(L('Retail farkı','Retail gap')+` ${signed(m.delta)} ${dayUnit()}`);
    else if(m.target&&m.target.date)lines.push(L('Hedef','Target')+' '+fmt(m.target.date));
  }
  const note=(period&&period.note)||(m&&m.note)||'';
  if(note)lines.push(note);
  const evidence=evidenceText(item,lane);if(evidence)lines.push(evidence);
  const stamp=stampText((cache.get(state.ref)||{})[state.id]);if(stamp)lines.push(stamp);
  const reason=orders?L('Siparişler yol görünümü salt okunurdur.','The Orders road view is read-only.'):item&&item.editable?readOnlyReason(lane):L('Sistem tarihi: CP satırından gelir, burada değiştirilmez.','System date: it comes from the CP row and is not changed here.');
  return `<div class="cpRoadPopHead"><b>${esc(milestoneLabel(state.id,m,false))}</b><button type="button" class="cpRoadPopX" data-pop-close aria-label="${esc(L('Kapat','Close'))}">×</button></div>`+
    lines.filter(Boolean).map(text=>`<span class="cpRoadPopLine">${esc(text)}</span>`).join('')+(reason?`<small class="cpRoadPopHint">${esc(reason)}</small>`:'')+lostButton(state);
}
/* Kayıp zaman: süreç seçimi yoldaki taşlardan (diğer olayda kullanıcının adı); kayıtlı süreç yolda yoksa da listede kalır. */
function processOptions(lane,selected){
  const ids=[];
  for(const m of lane.road.milestones){const item=R.itemFor(m.id);if(item&&item.type!=='period'&&!ids.includes(m.id))ids.push(m.id);}
  if(selected&&R.itemFor(selected)&&!ids.includes(selected))ids.push(selected);
  return `<option value="">${esc(L('Genel (sürece bağlı değil)','General (no process)'))}</option>`+
    ids.map(id=>`<option value="${esc(id)}"${id===selected?' selected':''}>${esc(processName(lane,id,false))}</option>`).join('');
}
function freeLost(lane){
  const entries=cache.get(lane.ref)||{};
  let n=1;
  while(entries['lost'+n])n++;
  return 'lost'+n;
}
// Taşın kutusundan bu sürece bağlı kayıp zaman açılır.
function lostButton(state){
  const item=R.itemFor(state.id);
  if(!item||item.type==='period'||!laneEditable(state.lane))return '';
  return `<div class="cpRoadPopChips"><button type="button" class="tbtn" data-pop-lost${state.saving?' disabled':''}>${esc('+ '+L('Kayıp zaman','Lost time'))}</button></div>`;
}
/* Önerilen aralık: hedeften sonra gerçekleştiyse hedefin ertesi günü → gerçekleşen gün (gecikme kadar);
   gerçekleşmeden hedef geçtiyse hedefin ertesi günü → bugün; aksi halde taşın günü. Kullanıcı değiştirir. */
function lostRange(m,today){
  if(m&&m.source==='system'&&m.status!=='done'){
    if(m.overdue)return {from:R.addDays(m.date,1),to:today};
    return {from:m.date,to:m.date};
  }
  const target=m&&m.target&&m.target.date||'',date=m&&m.date||'';
  if(target&&date&&date>target)return {from:R.addDays(target,1),to:date};
  if(target&&!date&&today&&target<today)return {from:R.addDays(target,1),to:today};
  const day=date||target||today;return {from:day,to:day};
}
async function openLost(){
  const state=pop;if(!state)return;
  // Yazılmış değer sorulmadan atılmaz (closePop uyarıyı kutuda gösterir).
  if(state.dirty){closePop(false);return;}
  const lane=state.lane,process=state.id;
  if(!laneEditable(lane))return;
  // Boş kimlik güncel kayıttan seçilir: okunmamış kayıtta dolu bir aralığın üzerine yazılmaz.
  if(!cache.has(lane.ref)){
    try{await readOne(lane);}catch(_){toast(L('Güncel kayıt okunamadı.','The current record could not be read.'));return;}
    if(pop!==state)return;
  }
  const id=freeLost(lane);
  const m=lane.road.milestones.find(x=>x.id===process)||null,range=lostRange(m,todayIso());
  const next=newState(lane,'edit',id,null,state.trigger||null);
  next.added=true;next.draft=rawOf(null);Object.assign(next.draft,{date:range.from,until:range.to,process});next.dirty=true;
  showPop(next);
  next.el.querySelector('input[type="date"][data-f="until"]')?.focus?.();
}
// Kişisel listede yalnız etiket adları saklanır. Siparişteki olay kendi adını taşır.
function savedLabels(){
  let labels;
  try{labels=JSON.parse(readStore(LABELS_KEY));}catch(_){return [];}
  return Array.isArray(labels)?labels.filter(name=>typeof name==='string'&&clean(name)&&name.length<=R.LIMITS.label):[];
}
function changeLabels(state,remove){
  const input=state.el.querySelector('[data-new-label]'),name=clean(input.value);
  let labels=savedLabels();
  if(remove==null){
    if(!name){input.focus();return;}
    const key=R.labelKey(name);
    if(labels.some(value=>R.labelKey(value)===key)||R.CATALOG.some(item=>[item.label,item.short].some(pair=>[pair.tr,pair.en].some(value=>R.labelKey(value)===key)))){
      toast(L('Bu etiket zaten var.','This label already exists.'));input.select();return;
    }
    labels.push(name);
  }else labels=labels.filter(value=>value!==remove);
  try{root.BLStorage.setItem(LABELS_KEY,JSON.stringify(labels));}
  catch(_){toast(L('Etiket listesi kaydedilemedi.','Could not save your labels.'));return;}
  state.newLabel=remove==null?'':input.value;
  renderPop();
  const added=remove==null&&[...state.el.querySelectorAll('[data-label-name]')].find(el=>el.dataset.labelName===name);
  (added||state.el.querySelector('[data-new-label]')).focus();
}
function addHtml(state){
  const entries=state.entries;
  if(!entries)return `<small role="status">${esc(L('Taşlar yükleniyor…','Loading milestones…'))}</small>`;
  const items=R.CATALOG.filter(item=>item.editable&&!item.custom&&!item.lost);
  const choicesFor=R.additions(entries,state.lane.road.milestones);
  const custom=choicesFor.nextCustomId(),lost=freeLost(state.lane);
  const chips=items.map(item=>{
    const id=choicesFor.nextId(item.id);
    return `<button type="button" class="tbtn" data-pop-add="${id}">${esc(milestoneLabel(id,null,true))}</button>`;
  }).join('')+
    `<button type="button" class="tbtn" data-pop-add="${custom}">${esc(L('Diğer olay','Other event'))}</button>`+
    `<button type="button" class="tbtn" data-pop-add="${lost}">${esc(L('Kayıp zaman','Lost time'))}</button>`;
  const labels=new Set(savedLabels()),names=new Map([...labels].map(label=>[R.labelKey(label),label]));
  for(const entry of Object.values(entries)){
    if(entry.label&&!names.has(R.labelKey(entry.label)))names.set(R.labelKey(entry.label),entry.label);
  }
  const choices=[...names.values()].map(label=>{
    const id=choicesFor.nextCustomId(label);
    const title=L('Etiketlerimden kaldır','Remove from my labels')+' · '+label;
    const remove=labels.has(label)?`<button type="button" class="cpRoadPopX" data-label-remove="${esc(label)}" title="${esc(title)}" aria-label="${esc(title)}">×</button>`:'';
    return `<span class="cpRoadNamed"><button type="button" class="tbtn" data-pop-add="${id}" data-label-name="${esc(label)}">${esc(milestoneLabel(id,{label},true))}</button>${remove}</span>`;
  }).join('');
  const placeholder=L('Yeni etiket adı','New label name');
  return `<div class="cpRoadPopHead"><b>${esc(L('Taş ekle','Add milestone'))} · ${esc(fmt(R.fromOrdinal(state.at)))}</b><button type="button" class="cpRoadPopX" data-pop-close aria-label="${esc(L('Kapat','Close'))}">×</button></div>`+
    `<div class="cpRoadPopChips">${chips}</div>`+
    `<b>${esc(L('Özel etiketler','Custom labels'))}</b>`+
    (choices?`<div class="cpRoadPopChips">${choices}</div>`:'')+
    `<div class="cpRoadPopHead"><input type="text" data-new-label maxlength="${R.LIMITS.label}" value="${esc(state.newLabel||'')}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}"><button type="button" class="tbtn" data-label-save>${esc(L('+ Etiket ekle','+ Add label'))}</button></div>`+
    `<small class="cpRoadPopHint">${esc(L('Etiketleriniz diğer siparişlerde de kullanılabilir. Etiketi kaldırmak mevcut adımları silmez.','Use your labels across orders. Removing a label keeps existing steps.'))}</small>`;
}
function renderPop(){
  const state=pop;if(!state)return;
  const el=state.el,focused=doc.activeElement&&el.contains(doc.activeElement)?doc.activeElement:null;
  const focusKey=focused?.matches('[data-new-label]')?'[data-new-label]':focused?(focused.dataset.f&&!focused.classList.contains('dateKeyboardInput')?'[data-f="'+focused.dataset.f+'"]':focused.dataset.popStatus?'[data-pop-status="'+focused.dataset.popStatus+'"]':''):'';
  if(state.mode==='edit')captureDraft();
  el.setAttribute('aria-label',popLabel(state));
  el.innerHTML=state.mode==='add'?addHtml(state):state.mode==='info'?infoHtml(state):editHtml(state);
  placePop();
  if(focusKey)el.querySelector(focusKey)?.focus?.();
}
function closePop(force){
  const state=pop;if(!state)return false;
  if(!force&&state.dirty){state.message=L('Kaydedilmemiş değişiklik var: Kaydet’e ya da vazgeçmek için Esc’e bas.','You have unsaved changes: press Save, or Esc to discard.');state.tone='warn';renderPop();return false;}
  pop=null;
  const hadFocus=doc.activeElement&&state.el.contains(doc.activeElement);
  state.el.remove();state.detach();
  if(hadFocus||state.returnFocus){
    try{
      const laneEl=host(false)?.querySelector(`[data-road-ref="${cssEsc(state.ref)}"]`);
      const target=state.trigger&&state.trigger.isConnected?state.trigger:laneEl?.querySelector(`[data-road-node="${state.id}"]`)||laneEl?.querySelector('[data-road-add]');
      target?.focus?.();
    }catch(_){}
  }
  return true;
}
function showPop(state){
  closePop(true);
  const el=doc.createElement('div');
  el.className='cpRoadPop';el.dataset.noI18n='';el.setAttribute('role','dialog');
  state.el=el;pop=state;
  el.addEventListener('click',onPopClick);
  const onField=event=>{
    if(event.target.matches('[data-new-label]'))state.newLabel=event.target.value;
    if(pop!==state||!event.target.closest?.('[data-f]'))return;
    state.dirty=true;
    const input=event.target;
    if(input.type!=='date'||R.itemFor(state.id).type==='period')return;
    const key=input.dataset.f;
    if(key!=='date'&&key!=='start')return;
    const d=state.draft;
    d[key]=input.value;
    if(key==='date'&&(!d.date||d.status==='open'))d.status=d.date?'done':'';
    syncProcessButtons(state);
  };
  el.addEventListener('input',onField);
  el.addEventListener('change',onField);
  el.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();state.returnFocus=true;closePop(true);return;}
    if(event.key==='Enter'&&event.target.matches('[data-new-label]')){event.preventDefault();changeLabels(state);return;}
    if(event.key==='Enter'&&state.mode==='edit'&&event.target.matches?.('input')){
      // Tarih alanının GG.AA.YY kopyası Enter'da değeri işler; kayıt bir sonraki adımda okunur.
      event.preventDefault();root.setTimeout(()=>{if(pop===state)void savePop();},0);
    }
  });
  const outside=event=>{
    if(pop!==state)return;
    const target=event.target;
    if(el.contains(target)||target.closest?.('.dateCalendarPopup'))return;
    // Başka taşa / yola tıklama yeni kutuyu açar; yazılmış değer sorulmadan atılmaz.
    // Yazılmış değer varsa kutu açık kalır; bu tıklama başka kutu açmaz, sürükleme başlatmaz.
    if(!closePop(false)){event.preventDefault();event.stopPropagation();swallowNextClick();}
  };
  const onKey=event=>{if(event.key==='Escape'&&pop===state&&!templateDialog){state.returnFocus=true;closePop(true);}};
  const onMove=()=>{if(pop===state)placePop();};
  doc.addEventListener('pointerdown',outside,true);
  doc.addEventListener('keydown',onKey);
  root.addEventListener('scroll',onMove,true);
  root.addEventListener('resize',onMove);
  state.detach=()=>{doc.removeEventListener('pointerdown',outside,true);doc.removeEventListener('keydown',onKey);root.removeEventListener('scroll',onMove,true);root.removeEventListener('resize',onMove);};
  doc.body.appendChild(el);
  renderPop();
  if(root.BLMotionPlus?.enabled?.())root.BLMotionPlus.play('overlay',el);
  const first=el.querySelector(state.mode==='add'?'[data-pop-add]':'[data-f]:not([disabled]),[data-pop-status]:not([disabled])')||el.querySelector('[data-pop-close]');
  first?.focus?.();
}
function newState(lane,mode,id,at,trigger){
  return {ref:lane.ref,lane,mode,id,at,trigger,base:null,draft:null,dirty:false,saving:false,message:'',tone:'',el:null,detach:()=>{},returnFocus:false};
}
async function baseFor(state){
  if(cache.has(state.ref))return (cache.get(state.ref)||{})[state.id]||null;
  const entries=await readOne(state.lane);
  return entries[state.id]||null;
}
/* preset: sürüklemeden {field, at} — kutu o tarihle (kaydedilmemiş) açılır. */
async function openPop(ref,id,preset,trigger){
  const lane=lanesByRef.get(String(ref)),item=R.itemFor(id);
  if(!lane)return;
  if(!item){if(lane.road.milestones.some(m=>m.id===id&&m.source==='checklist')){if(colsPop)closeCols(false);showPop(newState(lane,'info',id,null,trigger||null));}return;}
  const editable=item.editable&&laneEditable(lane);
  const state=newState(lane,editable?'edit':'info',id,null,trigger||null);
  if(!editable){showPop(state);return;}
  try{state.base=await baseFor(state);}
  catch(err){state.mode='info';showPop(state);toast(L('Güncel kayıt okunamadı.','The current record could not be read.'));return;}
  state.draft=rawOf(state.base);
  if(preset){
    const iso=R.fromOrdinal(preset.at),delta=preset.at-preset.from;
    if(item.type==='period'&&state.draft.date&&state.draft.until){state.draft.date=R.addDays(state.draft.date,delta);state.draft.until=R.addDays(state.draft.until,delta);}
    else state.draft[preset.field==='start'?'start':preset.field==='target'?'target':'date']=iso;
    state.dirty=true;
  }
  showPop(state);
}
async function openAdd(ref,at,trigger){
  const lane=lanesByRef.get(String(ref));if(!lane||!laneEditable(lane)||at==null)return;
  const state=newState(lane,'add',null,at,trigger);
  state.entries=cache.get(lane.ref);
  showPop(state);
  if(!state.entries){
    try{state.entries=await readOne(lane);}
    catch(_){
      if(pop===state){closePop(true);toast(L('Güncel kayıt okunamadı.','The current record could not be read.'));}
      return;
    }
    if(pop===state&&state.mode==='add'){
      renderPop();
      state.el.querySelector('[data-pop-add]')?.focus();
    }
  }
}
function nextChoice(state,choice,label){
  const entries=cache.get(state.ref)||state.entries;
  if(choice.lost)return freeLost(state.lane);
  const choices=R.additions(entries,state.lane.road.milestones);
  return choice.custom?choices.nextCustomId(label):choices.nextId(choice.baseId||choice.id);
}
async function chooseAdd(id,label){
  const state=pop;if(!state||state.mode!=='add')return;
  const choice=R.itemFor(id);if(!choice?.editable)return;
  if(!cache.has(state.ref)){
    try{await readOne(state.lane);}catch(_){toast(L('Güncel kayıt okunamadı.','The current record could not be read.'));return;}
    if(pop!==state||state.mode!=='add')return;
  }
  // Yenileme menü açıldıktan sonra gelmiş olabilir. Dolu bir kayıtla düzenlemeye başlama.
  state.id=nextChoice(state,choice,label);
  const item=R.itemFor(state.id);
  if(!item){toast(L('Bu etiket için yeni sıra numarası ayrılamadı.','No further number is available for this label.'));return;}
  state.mode='edit';state.draft=rawOf(null);state.added=true;
  if(item.custom)state.draft.label=label||'';
  const process=item.type==='approval'||item.type==='inspection'||item.custom;
  state.draft[process?'start':'date']=R.fromOrdinal(state.at);state.dirty=true;
  renderPop();
  const focus=item.custom?'[data-f="label"]':item.type==='period'?'input[type="date"][data-f="until"]':'[data-pop-status],[data-f="note"]';
  state.el.querySelector(focus)?.focus?.();
}
function syncProcessButtons(state){
  const selected=R.processStatus(state.draft);
  state.el.querySelectorAll('[data-pop-status]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.popStatus===selected)));
}
function onPopClick(event){
  const state=pop;if(!state)return;
  const target=event.target;
  if(target.closest('[data-pop-close]')){state.returnFocus=true;closePop(true);return;}
  if(state.mode==='add'){
    const add=target.closest('[data-pop-add]'),remove=target.closest('[data-label-remove]');
    if(add)void chooseAdd(add.dataset.popAdd,add.dataset.labelName);
    else if(remove||target.closest('[data-label-save]'))changeLabels(state,remove?.dataset.labelRemove);
    return;
  }
  const step=target.closest('[data-pop-chk-step]');if(step){stepChecklist(state,Number(step.dataset.popChkStep));return;}
  if(target.closest('[data-pop-lost]')){if(!state.saving)void openLost();return;}
  if(state.mode!=='edit'||state.saving)return;
  if(target.closest('[data-pop-save]')){void savePop();return;}
  if(target.closest('[data-pop-clear]')){
    captureDraft();FIELDS.forEach(key=>{state.draft[key]='';});state.dirty=true;state.message='';
    state.el.querySelectorAll('[data-f]:not(.dateKeyboardInput)').forEach(input=>{input.value='';try{if(input.type==='date'&&typeof root.syncEnhancedDateDisplay==='function')root.syncEnhancedDateDisplay(input);}catch(_){}});
    state.el.querySelectorAll('[data-pop-status]').forEach(button=>button.setAttribute('aria-pressed','false'));
    return;
  }
  const chip=target.closest('[data-pop-status]');
  if(chip){
    captureDraft();
    const value=chip.dataset.popStatus,d=state.draft;
    const setDate=(key,iso)=>{
      const input=state.el.querySelector('input[type="date"][data-f="'+key+'"]');
      input.value=d[key]=iso;
      root.syncEnhancedDateDisplay?.(input);
    };
    if(value==='done'||value==='failed'){
      if(!d.date)setDate('date',todayIso());
      d.status=value;
    }else{
      if(!d.start)setDate('start',todayIso());
      if(d.date)setDate('date','');
      d.status=value==='open'?'open':'';
    }
    state.dirty=true;
    syncProcessButtons(state);
  }
}
function retryAdd(state){
  state.id=nextChoice(state,R.itemFor(state.id),state.draft.label);
  state.message=L('Bu adım başka bir kullanıcı tarafından eklendi. Yeni adımı kontrol edip kaydedin.','Someone else added this step. Review the new step and save again.');
  state.tone='warn';schedule();
}
async function savePop(){
  const state=pop;if(!state||state.mode!=='edit'||state.saving)return;
  captureDraft();
  if(state.added&&R.itemFor(state.id).custom&&state.draft.label&&cache.has(state.ref)){
    state.id=R.additions(cache.get(state.ref)).nextCustomId(state.draft.label);
  }
  const next=cleanRaw(state.draft),check=R.validateEntry(state.id,next),base=state.base||null;
  if(!check.ok){state.message=check.errors.map(T).join(' ');state.tone='late';renderPop();return;}
  if(JSON.stringify(check.value)===contentOf(state.id,base)){state.dirty=false;state.returnFocus=true;closePop(true);return;}
  state.saving=true;state.message='';renderPop();
  const id=identityOf(state.lane.row),changes={[state.id]:{base,next:check.value}};
  try{
    const response=await root.fetch('/api/cp-road/milestones',{method:'POST',headers:headers(),body:JSON.stringify({items:[{...id,changes}]})});
    const data=await response.json().catch(()=>({}));
    if(response.status===400&&Array.isArray(data.details)){state.message=data.details.map(detail=>T(detail)||detail.message||'').filter(Boolean).join(' ')||data.error||L('Kayıt geçersiz.','Invalid record.');state.tone='late';return;}
    if(!response.ok&&response.status!==409){state.message=data.error||L('Kilometre taşı kaydedilemedi.','The milestone could not be saved.');state.tone='late';return;}
    const applied=(data.applied||[])[0],conflict=(data.conflicts||[])[0];
    if(conflict){
      cache.set(state.ref,R.normalizeEntries(conflict.current));
      if(state.added){retryAdd(state);return;}
      const current=(cache.get(state.ref)||{})[state.id]||null;
      state.base=current;
      const summary=current?[R.statusLabel(state.id,current.status||R.processStatus(current),lang()),current.start&&fmt(current.start),fmt(current.date),current.target&&fmt(current.target),current.note,current.byName].filter(value=>value&&value!=='—').join(' · '):L('kayıt silindi','record removed');
      state.message=L(`Siz düzenlerken başkası değiştirdi (${summary}). Kendi değerinizi yazmak için yeniden Kaydet’e basın.`,`Someone else changed this while you were editing (${summary}). Press Save again to write your value.`);
      state.tone='warn';
      schedule();return;
    }
    if(applied){
      cache.set(state.ref,R.normalizeEntries(applied.milestones));
      root.BLOrdersRoadView?.invalidate();
    }
    state.dirty=false;state.returnFocus=true;
    closePop(true);schedule();
    toast(L('Kilometre taşı kaydedildi.','Milestone saved.'));
  }catch(err){
    console.warn('[CP Yol] kayıt başarısız',err);
    if(pop===state){state.message=L('Kilometre taşı kaydedilemedi. Bağlantıyı kontrol edin.','The milestone could not be saved. Check the connection.');state.tone='late';}
  }finally{
    if(pop===state){state.saving=false;renderPop();}
  }
}

/* ---------- sürükle: tarihi kaydır ---------- */
// Bırakınca kayıt yapılmaz: kutu yeni tarihle açılır, Kaydet (Enter) ile yazılır.
function onDragStart(event){
  if(event.button!==0||drag)return;
  const node=event.target.closest?.('[data-road-drag]');if(!node)return;
  const laneEl=node.closest('[data-road-ref]'),track=node.closest('[data-road-track],.cpRoadIntervalAxis');
  const from=Number(node.dataset.roadAt);
  const axis=laneAxis(laneEl);
  if(!laneEl||!track||!axis||!Number.isFinite(from))return;
  drag={axis,ref:laneEl.dataset.roadRef,id:node.closest('[data-road-node]').dataset.roadNode,field:node.dataset.roadField||'date',node,track,startX:event.clientX,left:node.style.left,from,at:from,moved:false,pointerId:event.pointerId,tip:null};
  try{node.setPointerCapture(event.pointerId);}catch(_){}
}
function onDragMove(event){
  if(!drag||event.pointerId!==drag.pointerId)return;
  const dx=event.clientX-drag.startX;
  if(!drag.moved&&Math.abs(dx)<DRAG_SLOP)return;
  if(!drag.moved){
    if(pop&&pop.dirty){cancelDrag();return;}
    closePop(true);
    drag.moved=true;drag.node.classList.add('is-dragging');
    drag.tip=doc.createElement('span');drag.tip.className='cpRoadDragTip';drag.track.appendChild(drag.tip);
  }
  const axis=drag.axis,r=drag.track.getBoundingClientRect(),span=axis.max-axis.min;
  const at=Math.max(axis.min,Math.min(axis.max,drag.from+Math.round(dx/Math.max(r.width,1)*span)));
  drag.at=at;
  const p=pct(axis.x(at));
  drag.node.style.left=p;drag.tip.style.left=p;
  drag.tip.textContent=fmt(R.fromOrdinal(at))+(at!==drag.from?` (${signed(at-drag.from)} ${dayUnit()})`:'');
}
function onDragEnd(event){
  if(!drag||event.pointerId!==drag.pointerId)return;
  const state=drag;drag=null;
  try{state.node.releasePointerCapture(event.pointerId);}catch(_){}
  if(!state.moved)return; // tıklama: kutuyu "click" açar
  swallowNextClick(); // kutu zaten sürüklenen tarihle açılıyor
  state.tip?.remove();state.node.classList.remove('is-dragging');
  // Taslak yalnız kutudadır. Eski HTML önbellekte kalırsa iptal edilen
  // sürükleme, kalıcı bir tarih değişikliği gibi görünmemeli.
  state.node.style.left=state.left;
  if(state.at===state.from){if(renderPending)schedule();return;}
  if(renderPending)render();
  void openPop(state.ref,state.id,{field:state.field,from:state.from,at:state.at},null);
}
function cancelDrag(){
  if(!drag)return;
  const state=drag;drag=null;
  state.tip?.remove();state.node.classList.remove('is-dragging');state.node.style.left=state.left;
  if(renderPending)schedule();
}

/* ---------- Sütunlar: sipariş özeti, filtre ve sıralama ---------- */
/* Filtre ve sıralama tablonun kendi başlık filtresi panelidir (adapter.openFilter): aynı değer
   listesi, aynı A→Z / Z→A, aynı kayıt. Yol satırları tablonun o anki aralığından geldiği için
   süzme ve sıralama yola kendiliğinden yansır; ayrı bir filtre motoru yoktur. */
function filterCount(){try{return Number(adapter?.filterCount?.())||0;}catch(_){return 0;}}
function colsButtonText(){
  const n=filterCount();
  return L('Sütunlar','Columns')+(n?' · '+L(`${num(n)} filtre`,`${num(n)} ${n===1?'filter':'filters'}`):'');
}
function colsListHtml(){
  const query=clean(colsPop.query).toLocaleLowerCase(locale()),chosen=new Set(summaryKeys()),full=chosen.size>=MAX_SUMMARY;
  const items=colsPop.list.filter(column=>!query||`${column.label} ${column.group||''}`.toLocaleLowerCase(locale()).includes(query));
  if(!items.length)return `<li class="cpRoadColsEmpty">${esc(L('Eşleşen sütun yok.','No matching column.'))}</li>`;
  return items.map(column=>{
    let st={};try{st=adapter.columnState?.(column.key)||{};}catch(_){st={};}
    const on=chosen.has(column.key);
    const mark=st.filtered?`<span class="cpRoadColsMark" title="${esc(L('Filtreli','Filtered'))}">●</span>`:'';
    const sortTitle=st.sort>0?L('Artan sıralı · tıkla: azalan','Sorted ascending · click: descending'):st.sort<0?L('Azalan sıralı · tıkla: sıralamayı kaldır','Sorted descending · click: remove sorting'):L('Sırala (artan)','Sort (ascending)');
    return `<li data-cols-key="${esc(column.key)}"><label title="${esc(column.group||'')}"><input type="checkbox" data-cols-field${on?' checked':''}${!on&&full?' disabled':''}> <span>${esc(column.label)}</span></label>${mark}`+
      `<button type="button" class="tbtn" data-cols-sort="${st.sort||0}" aria-pressed="${Boolean(st.sort)}" title="${esc(sortTitle)}" aria-label="${esc(column.label+' — '+sortTitle)}">${st.sort>0?'↑':st.sort<0?'↓':'↕'}</button>`+
      `<button type="button" class="tbtn" data-cols-filter aria-pressed="${Boolean(st.filtered)}" aria-label="${esc(column.label+' — '+L('filtrele','filter'))}">${esc(L('Filtre','Filter'))}</button></li>`;
  }).join('');
}
function renderCols(){
  if(!colsPop)return;
  const {el}=colsPop;colsPop.list=columnsList();
  setText(el.querySelector('[data-cols-title]'),L('Sütunlar','Columns'));
  setText(el.querySelector('[data-cols-sub]'),L(`Sipariş özetinde gösterilecek alanları seçin (en çok ${MAX_SUMMARY}). ↕ ve “Filtre”, tablodaki sıralama ve sütun filtresidir.`,`Choose the fields shown in the order summary (up to ${MAX_SUMMARY}). ↕ and “Filter” are the table’s sorting and column filter.`));
  const search=el.querySelector('[data-cols-search]');
  search.placeholder=L('Sütun ara…','Search columns…');search.setAttribute('aria-label',L('Sütun ara','Search columns'));
  el.querySelector('[data-cols-close]').setAttribute('aria-label',L('Kapat','Close'));
  el.setAttribute('aria-label',L('Sütunlar','Columns'));
  setText(el.querySelector('[data-cols-reset]'),L('Varsayılan özet','Default summary'));
  const list=el.querySelector('[data-cols-list]'),top=list.scrollTop;
  setHtml(list,colsListHtml());list.scrollTop=top;
  placeCols();
}
function placeCols(){
  if(!colsPop)return;
  const {el,trigger}=colsPop;
  if(!trigger.isConnected){closeCols();return;}
  const r=trigger.getBoundingClientRect(),w=el.offsetWidth,h=el.offsetHeight,vw=root.innerWidth||1200,vh=root.innerHeight||800,gap=8;
  const left=Math.max(gap,Math.min(vw-w-gap,r.right-w));
  let top=r.bottom+6;if(top+h>vh-gap)top=Math.max(gap,vh-h-gap);
  el.style.left=Math.round(left)+'px';el.style.top=Math.round(top)+'px';
}
function closeCols(focus){
  const state=colsPop;if(!state)return;
  colsPop=null;state.detach();state.el.remove();
  state.trigger.setAttribute('aria-expanded','false');
  if(focus&&state.trigger.isConnected)state.trigger.focus?.();
}
function toggleCols(trigger){
  if(colsPop){closeCols(true);return;}
  if(pop&&!closePop(false))return;
  const el=doc.createElement('div');
  el.className='cpRoadCols';el.dataset.noI18n='';el.setAttribute('role','dialog');
  el.innerHTML='<div class="cpRoadPopHead"><b data-cols-title></b><button type="button" class="cpRoadPopX" data-cols-close>×</button></div>'+
    '<small class="cpRoadPopHint" data-cols-sub></small><input type="search" class="cpRoadColsSearch" data-cols-search>'+
    '<ul class="cpRoadColsList" data-cols-list></ul><div class="cpRoadPopActions"><button type="button" class="tbtn" data-cols-reset></button></div>';
  const state={el,trigger,query:'',list:[],detach:()=>{}};colsPop=state;
  el.addEventListener('click',event=>{
    const target=event.target;
    if(target.closest('[data-cols-close]')){closeCols(true);return;}
    if(target.closest('[data-cols-reset]')){saveSummary(DEFAULT_SUMMARY);render();return;}
    // Sıralama döngüsü başlığa tıklamakla aynı: artan → azalan → kapalı.
    const sort=target.closest('[data-cols-sort]');
    if(sort){const now=Number(sort.dataset.colsSort)||0;try{adapter.sort?.(sort.closest('[data-cols-key]').dataset.colsKey,now===0?1:now>0?-1:0);}catch(err){console.warn('[CP Yol] sıralanamadı',err);}return;}
    const filter=target.closest('[data-cols-filter]');
    if(filter){try{adapter.openFilter?.(filter.closest('[data-cols-key]').dataset.colsKey,filter);}catch(err){console.warn('[CP Yol] filtre açılamadı',err);}}
  });
  el.addEventListener('change',event=>{
    const box=event.target.closest?.('[data-cols-field]');if(!box)return;
    const key=box.closest('[data-cols-key]').dataset.colsKey,chosen=new Set(summaryKeys());
    if(box.checked)chosen.add(key);else chosen.delete(key);
    // Kayıt tablo sırasındadır; listede artık olmayan (kaldırılmış) sütun düşer.
    const order=state.list.map(column=>column.key);
    saveSummary(order.filter(k=>chosen.has(k)));
    render();
  });
  el.addEventListener('input',event=>{if(event.target.matches?.('[data-cols-search]')){state.query=event.target.value;setHtml(el.querySelector('[data-cols-list]'),colsListHtml());}});
  el.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeCols(true);}});
  // Tablonun başlık filtresi paneli (body'de) bu kutunun parçası sayılır: orada yapılan seçim kutuyu kapatmaz.
  const outside=event=>{const target=event.target;if(colsPop!==state||el.contains(target)||trigger.contains(target)||target.closest?.('.colFilterPanel'))return;closeCols(false);};
  const onMove=()=>{if(colsPop===state)placeCols();};
  doc.addEventListener('pointerdown',outside,true);root.addEventListener('resize',onMove);root.addEventListener('scroll',onMove,true);
  state.detach=()=>{doc.removeEventListener('pointerdown',outside,true);root.removeEventListener('resize',onMove);root.removeEventListener('scroll',onMove,true);};
  doc.body.appendChild(el);
  trigger.setAttribute('aria-expanded','true');
  renderCols();
  if(root.BLMotionPlus?.enabled?.())root.BLMotionPlus.play('overlay',el);
  el.querySelector('[data-cols-search]')?.focus?.();
}

/* ---------- T&A şablonu ---------- */
function canManageTemplate(){try{return Boolean(adapter?.serverBacked?.())&&adapter?.canManageTemplate?.()===true;}catch(_){return false;}}
/* Kural satırı (ekip taşı ya da kişisel checklist): işaretsiz satırın çapa ve ofseti kapalıdır ve
   "—" gösterir; işaretlenince örnek ofsetle (yoksa 0) dolar. */
function ruleRowHtml(attr,id,label,rule,readOnly){
  const dis=readOnly?' disabled':'',off=readOnly||!rule?' disabled':'';
  const anchor=rule?rule.anchor:'exFactory',offset=rule&&Number.isFinite(rule.offset)?rule.offset:'';
  return `<tr ${attr}="${esc(id)}"><th scope="row"><label><input type="checkbox" data-t="on"${rule?' checked':''}${dis}> ${esc(label)}</label></th>`+
    `<td><select data-t="anchor" aria-label="${esc(L('Çapa','Anchor'))}"${off}>${R.ANCHORS.map(value=>`<option value="${value}"${anchor===value?' selected':''}>${esc(T(ANCHOR_LABELS[value]))}</option>`).join('')}</select></td>`+
    `<td><input type="number" data-t="offset" step="1" min="-${R.LIMITS.offset}" max="${R.LIMITS.offset}" value="${esc(offset)}" placeholder="—" aria-label="${esc(L('Gün ofseti','Day offset'))}"${off}></td></tr>`;
}
const ruleHeadHtml=first=>`<thead><tr><th scope="col">${esc(first)}</th><th scope="col">${esc(L('Çapa','Anchor'))}</th><th scope="col">${esc(L('Gün ofseti','Day offset'))}</th></tr></thead>`;
function captureRules(overlay,attr){
  const out={};
  overlay.querySelectorAll(`[${attr}]`).forEach(row=>{
    if(!row.querySelector('[data-t="on"]').checked)return;
    const raw=row.querySelector('[data-t="offset"]').value;
    out[row.getAttribute(attr)]={anchor:row.querySelector('[data-t="anchor"]').value,offset:raw===''?NaN:Number(raw)};
  });
  return out;
}
function captureTemplate(){
  const dialog=templateDialog;if(!dialog)return;
  const {overlay}=dialog,plm=overlay.querySelector('[data-t="plm"]');
  dialog.draft={items:captureRules(overlay,'data-road-tpl-id'),shiftToWorkday:overlay.querySelector('[data-t="shift"]').checked,showPlm:plm?plm.checked:dialog.draft.showPlm!==false};
  if(dialog.checklists)dialog.chkDraft=captureRules(overlay,'data-road-chk-id');
}
const draftKey=dialog=>JSON.stringify([dialog.draft,dialog.chkDraft]);
/* Kişisel checklist'ler: kural yalnız sahibine aittir ve ekip şablonu yetkisi gerektirmez. */
function checklistSectionHtml(dialog){
  const head=`<div class="cpRoadTplChkHead"><b>${esc(L('Checklist’lerim','My checklists'))}</b><small>${esc(L('Yalnız size görünür: kumaş geliş, portal numune upload gibi kendi süreçleriniz.','Visible only to you: your own processes such as fabric arrival or portal sample upload.'))}</small>`+
    `<button type="button" class="tbtn" data-road-tpl-chk-manage${dialog.saving?' disabled':''}>${esc(L('Checklist ekle / düzenle','Add / edit checklists'))}</button></div>`;
  if(dialog.checklists==null)return head+`<p>${esc(L('Checklist’ler yükleniyor…','Loading checklists…'))}</p>`;
  if(!dialog.checklists.length)return head+`<p>${esc(L('Henüz checklist yok. Eklediğiniz checklist, koşuluna uyan siparişlerin yolunda burada verdiğiniz tarih kuralıyla görünür.','No checklists yet. A checklist you add appears on the road of matching orders with the date rule you give here.'))}</p>`;
  const rows=dialog.checklists.map(def=>ruleRowHtml('data-road-chk-id',def.id,def.name+(def.enabled?'':` (${L('kapalı','off')})`),dialog.chkDraft[def.id]||null,dialog.saving)).join('');
  return head+`<div class="cpRoadEditScroll"><table class="cpRoadEditTable cpRoadTplTable">${ruleHeadHtml(L('Checklist','Checklist'))}<tbody>${rows}</tbody></table></div>`+
    `<p>${esc(L('Kuralı olmayan checklist yolda tarihsiz listelenir; tamamlanan, işaretlendiği gün görünür.','A checklist without a rule is listed without a date on the road; a finished one appears on the day it was ticked.'))}</p>`;
}
function renderTemplate(){
  const dialog=templateDialog;if(!dialog)return;
  const {overlay}=dialog,readOnly=!canManageTemplate()||dialog.saving;
  overlay.querySelector('[data-road-tpl-title]').textContent=L('T&A şablonu','T&A template');
  overlay.querySelector('[data-road-tpl-sub]').textContent=dialog.example?L('Örnek şablon — ekip kuralı henüz kaydedilmedi','Example template — no team rule saved yet'):L(`Ekip kuralı · sürüm ${dialog.revision}`,`Team rule · revision ${dialog.revision}`);
  const close=overlay.querySelectorAll('[data-road-tpl-close]');close[0].setAttribute('aria-label',L('Kapat','Close'));close[0].textContent='×';close[1].textContent=L('Vazgeç','Cancel');
  const canSave=canManageTemplate()||Boolean(dialog.checklists&&dialog.checklists.length);
  const save=overlay.querySelector('[data-road-tpl-save]');save.textContent=dialog.saving?L('Kaydediliyor…','Saving…'):L('Kaydet','Save');save.disabled=dialog.saving||!canSave;save.hidden=!canSave;
  const reset=overlay.querySelector('[data-road-tpl-reset]');reset.textContent=L('Örnek değerler','Example values');reset.hidden=!canManageTemplate();reset.disabled=readOnly;
  overlay.querySelector('[data-road-tpl-intro]').innerHTML=`<p>${esc(L('Her taş için hedef tarih, seçilen çapa tarihine (Ex-F. ya da OPD) gün ofseti eklenerek bulunur; −21, çapadan 21 gün önce demektir. Satırda elle girilen hedef şablonun önüne geçer.','Each target is the anchor date (Ex-F. or OPD) plus the day offset; −21 means 21 days before the anchor. A target entered on the row overrides the template.'))}</p>`+
    (canManageTemplate()?'':`<p>${esc(L('Şablonu yalnız iş kuralı yönetim yetkisi olanlar değiştirebilir.','Only users who manage business rules can change the template.'))}</p>`)+
    (dialog.example?`<p>${esc(L('Örnek ofsetler başlangıç önerisidir; ekip takviminize göre doğrulayın.','The example offsets are a starting point; check them against your team calendar.'))}</p>`:'');
  overlay.querySelector('[data-road-tpl-table]').innerHTML=ruleHeadHtml(L('Kilometre taşı','Milestone'))+`<tbody>${R.TEMPLATE_IDS.map(id=>ruleRowHtml('data-road-tpl-id',id,T(R.BY_ID[id].label),dialog.draft.items[id]||null,readOnly)).join('')}</tbody>`;
  const shift=overlay.querySelector('[data-road-tpl-shift]');
  shift.innerHTML=`<label><input type="checkbox" data-t="shift"${dialog.draft.shiftToWorkday!==false?' checked':''}${readOnly?' disabled':''}> ${esc(L('Resmî tatile, kapanışa ya da hafta tatiline düşen hedefi önceki iş gününe al','Move a target that falls on a public holiday, closure or weekly rest day to the previous working day'))}</label>`+
    `<label><input type="checkbox" data-t="plm"${dialog.draft.showPlm!==false?' checked':''}${readOnly?' disabled':''}> <span>${esc(L('PLM numune durumlarını yolda göster','Show PLM sample statuses on the road'))}<small>${esc(L('Kapalıyken numune taşları yalnız elle girilen kayıtla görünür.','When off, sample milestones show only what is entered by hand.'))}</small></span></label>`;
  setHtml(overlay.querySelector('[data-road-tpl-chk]'),checklistSectionHtml(dialog));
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
    <section class="cpRoadEditBody"><div class="cpRoadEditNotes" data-road-tpl-intro></div><div class="cpRoadEditScroll"><table class="cpRoadEditTable cpRoadTplTable" data-road-tpl-table></table></div><div class="cpRoadTplShift" data-road-tpl-shift></div><div class="cpRoadTplChk" data-road-tpl-chk></div></section>
    <footer><button type="button" class="cpaBtn ghost" data-road-tpl-reset></button><p class="cpRoadEditMsg" data-road-tpl-msg role="status" hidden></p><button type="button" class="cpaBtn ghost" data-road-tpl-close></button><button type="button" class="cpaBtn" data-road-tpl-save></button></footer></div>`;
  const value=R.normalizeTemplate(current.value);
  const dialog={overlay,trigger,draft:{items:{...value.items},shiftToWorkday:value.shiftToWorkday,showPlm:value.showPlm},checklists:null,chkDraft:{},initial:'',baseTeam:JSON.stringify(value),revision:current.revision,example:current.example,saving:false,message:'',messageTone:'',release:()=>{},onLanguage:null};
  dialog.initial=draftKey(dialog);
  templateDialog=dialog;
  // Kişisel checklist'ler ayrı dosyadadır: tanımı olmayan kullanıcıda hiç yüklenmez.
  Promise.resolve().then(()=>adapter.checklistDefs?.()).then(list=>{
    if(templateDialog!==dialog)return;
    captureTemplate();
    dialog.checklists=Array.isArray(list)?list:[];
    dialog.chkDraft=Object.fromEntries(dialog.checklists.filter(def=>def.rule).map(def=>[def.id,def.rule]));
    dialog.initial=JSON.stringify([JSON.parse(dialog.initial)[0],dialog.chkDraft]); // ekip kısmı açılıştaki hâli
    renderTemplate();
  }).catch(err=>{console.warn('[CP Yol] checklist’ler okunamadı',err);if(templateDialog===dialog){dialog.checklists=[];renderTemplate();}});
  overlay.addEventListener('change',event=>{
    const box=event.target.closest?.('[data-t="on"]');if(!box)return;
    const row=box.closest('tr'),offset=row.querySelector('[data-t="offset"]'),anchor=row.querySelector('[data-t="anchor"]');
    anchor.disabled=offset.disabled=!box.checked;
    if(!box.checked)return;
    if(offset.value===''){const example=R.DEFAULT_TEMPLATE.items[row.dataset.roadTplId];if(example){anchor.value=example.anchor;offset.value=String(example.offset);}else offset.value='0';}
    offset.focus();offset.select?.();
  });
  overlay.addEventListener('click',event=>{
    if(!event.target.closest?.('[data-road-tpl-chk-manage]')||dialog.saving)return;
    captureTemplate();
    if(draftKey(dialog)!==dialog.initial&&!root.confirm(L('Kaydedilmemiş T&A değişiklikleri atılacak. Devam edilsin mi?','Unsaved T&A changes will be discarded. Continue?')))return;
    closeTemplate();
    void adapter.openChecklists?.();
  });
  dialog.onLanguage=()=>{if(templateDialog===dialog){captureTemplate();renderTemplate();}};
  overlay.querySelectorAll('[data-road-tpl-close]').forEach(button=>{button.onclick=closeTemplate;});
  overlay.addEventListener('click',event=>{if(event.target===overlay)closeTemplate();});
  overlay.querySelector('[data-road-tpl-reset]').onclick=()=>{captureTemplate();dialog.draft={items:{...R.DEFAULT_TEMPLATE.items},shiftToWorkday:true,showPlm:true};dialog.message='';renderTemplate();};
  overlay.querySelector('[data-road-tpl-save]').onclick=()=>{void saveTemplate();};
  doc.addEventListener('bl:language-changed',dialog.onLanguage);
  doc.body.appendChild(overlay);
  dialog.release=root.BLUI?.bindDialogKeyboard?.(overlay,{onEscape:closeTemplate})||(()=>{});
  renderTemplate();
  if(root.BLMotionPlus?.enabled?.())root.BLMotionPlus.play('overlay',overlay.querySelector('.cpRoadTplModal'));
}
/* Kaydet: önce her şey doğrulanır, sonra kişisel checklist kuralları (yerel, çakışmasız) ve
   gerekiyorsa ekip şablonu (sürüm kontrollü PUT) yazılır. Ekip kısmı değişmediyse PUT yapılmaz;
   örnek şablon ise Kaydet onu ekip kuralı olarak benimser (önceki davranış). */
async function saveTemplate(){
  const dialog=templateDialog;if(!dialog||dialog.saving)return;
  const team=canManageTemplate(),mine=Boolean(dialog.checklists&&dialog.checklists.length);
  if(!team&&!mine)return;
  captureTemplate();
  const rules={},bad=[];
  if(mine)for(const def of dialog.checklists){
    const raw=dialog.chkDraft[def.id]||null,rule=raw?R.checklistRule(raw):null;
    if(raw&&!rule)bad.push(def.name);
    rules[def.id]=rule;
  }
  if(bad.length){dialog.message=L(`Checklist kuralı geçersiz: ${bad.join(', ')}. Gün ofseti −${R.LIMITS.offset} ile ${R.LIMITS.offset} arasında tam sayı olmalı.`,`Invalid checklist rule: ${bad.join(', ')}. The day offset must be a whole number between −${R.LIMITS.offset} and ${R.LIMITS.offset}.`);dialog.messageTone='late';renderTemplate();return;}
  const items={};
  for(const id of R.TEMPLATE_IDS)items[id]=dialog.draft.items[id]||null;
  const value={items,shiftToWorkday:dialog.draft.shiftToWorkday,showPlm:dialog.draft.showPlm!==false};
  if(team){const check=R.validateTemplate(value);if(!check.ok){dialog.message=check.errors.map(T).join(' ');dialog.messageTone='late';renderTemplate();return;}}
  if(mine&&dialog.checklists.some(def=>JSON.stringify(def.rule||null)!==JSON.stringify(rules[def.id]))){
    let ok=false;try{ok=adapter.setChecklistRules?.(rules)===true;}catch(_){ok=false;}
    if(!ok){dialog.message=L('Checklist kuralları kaydedilemedi.','Checklist rules could not be saved.');dialog.messageTone='late';renderTemplate();return;}
    dialog.checklists=dialog.checklists.map(def=>({...def,rule:rules[def.id]}));
    schedule();
  }
  const teamChanged=team&&(dialog.example||JSON.stringify(R.normalizeTemplate(value))!==dialog.baseTeam);
  if(!teamChanged){closeTemplate();toast(L('T&A kuralları kaydedildi.','T&A rules saved.'));return;}
  dialog.saving=true;dialog.message='';renderTemplate();
  try{
    const response=await root.fetch('/api/cp-road/template',{method:'PUT',headers:{...headers(),'If-Match':String(dialog.revision)},body:JSON.stringify({template:value})});
    const data=await response.json().catch(()=>({}));
    if(response.status===409){
      const fresh=await ensureTemplate(true);
      dialog.revision=fresh.revision;dialog.example=fresh.example;
      dialog.baseTeam=JSON.stringify(R.normalizeTemplate(fresh.value));
      dialog.message=L('Şablon siz düzenlerken değişti; güncel sürüm yüklendi. Değişikliğinizi kontrol edip yeniden kaydedin.','The template changed while you were editing; the current revision was loaded. Review your change and save again.');
      dialog.messageTone='warn';return;
    }
    if(!response.ok){dialog.message=Array.isArray(data.details)&&data.details.length?data.details.map(T).join(' '):(data.error||L('Şablon kaydedilemedi.','The template could not be saved.'));dialog.messageTone='late';return;}
    template={value:R.normalizeTemplate(data.template),revision:Number(data.revision)||0,example:false};templateFailed=false;
    root.BLOrdersRoadView?.invalidateTemplate();
    schedule();
    if(pop)renderPop();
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
root.addEventListener('bl:cp-milestones-changed',()=>{if(isActive()||pop)invalidate();});
root.addEventListener('bl:cp-road-template-changed',()=>{invalidateTemplate();});
// Tatil yılı geldiğinde ya da takvim ayarı değiştiğinde bantlar ve hedef kaydırma yeniden hesaplanır.
root.addEventListener('bl:production-calendar-change',()=>{scopes.clear();schedule();});
doc.addEventListener('bl:language-changed',()=>{schedule();if(pop)renderPop();});

return Object.freeze({register,schedule,setMode,toggle,isActive,invalidate,invalidateTemplate,openMilestone:(ref,id)=>openPop(ref,id,null,null)});
};
})(typeof window!=='undefined'?window:globalThis);
