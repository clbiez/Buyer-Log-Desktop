/* Overview presentation. All priorities/dates come from the existing CP decision
   model; charts never infer history, capacity or a second risk score. */
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BLOverviewPremium=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const DAY=86400000;
  const PRIORITIES=['CRITICAL','ACTION_TODAY','ACTION_THIS_WEEK','WATCH','ON_TRACK'];
  const BUILTIN_PULSE_KEYS={CRITICAL:'critical',ACTION_TODAY:'today',ACTION_THIS_WEEK:'week'};
  const CATEGORIES=['var(--ui-chart-1)','var(--ui-chart-2)','var(--ui-chart-3)','var(--ui-chart-4)','var(--ui-chart-5)','var(--ui-chart-6)','var(--ui-chart-7)','var(--ui-chart-8)'];
  const RISK=new Set(PRIORITIES.slice(0,3));
  /* Üretimi bitmiş (yükleme/yol/gümrük/depo) siparişin Ex-F tarihinin geçmiş
     olması gecikme değildir; "tarihi geçmiş" yalnız üretimi süren satırları sayar. */
  const PRODUCTION_DONE_STAGES=new Set(['LOADING','IN_TRANSIT','CUSTOMS','IN_WAREHOUSE','AWAITING_RETAIL_TRANSFER']);
  const finite=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value));
  const number=value=>finite(value)?Number(value):0;
  const decisionEngine=()=>{
    if(root&&root.BLOrderDecisionEngine)return root.BLOrderDecisionEngine;
    if(typeof require==='function'){try{return require('./order-decision-engine.js');}catch(_){}}
    return null;
  };
  function activePriorityCatalog(explicit){
    const OD=decisionEngine();
    if(Array.isArray(explicit)&&explicit.length)return OD?.normalizePriorityCatalog?OD.normalizePriorityCatalog(explicit):explicit;
    return OD?.getPriorityCatalog?OD.getPriorityCatalog():PRIORITIES.map((id,rank)=>({id,rank,tr:id,en:id,tone:'gray',isRisk:RISK.has(id)}));
  }
  function isRiskCode(code,catalog){
    const OD=decisionEngine();
    if(OD?.isRiskPriority)return OD.isRiskPriority(code,catalog);
    return RISK.has(code);
  }
  function priorityBand(priorityCode,catalog){
    const OD=decisionEngine();
    const tone=OD?.priorityTone?OD.priorityTone(priorityCode,catalog):({CRITICAL:'red',ACTION_TODAY:'orange',ACTION_THIS_WEEK:'yellow',WATCH:'blue',ON_TRACK:'green'}[priorityCode]||'gray');
    if(tone==='red')return 'danger';
    if(tone==='copper'||tone==='orange'||tone==='yellow')return 'warning';
    if(tone==='green')return 'ok';
    return 'info';
  }
  function today(){const d=new Date();return Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/DAY;}
  function buildHorizon(orders,options={}){
    const start=finite(options.start)?Math.floor(Number(options.start)):today(),count=options.days===14?14:7;
    const catalog=options.priorityCatalog;
    const days=Array.from({length:count},(_,i)=>({date:start+i,qty:0,riskQty:0,unknownRows:0,rows:[]}));
    const result={start,days,qty:0,missing:[],overdue:[],completed:[],outside:[]};
    for(const item of Array.isArray(orders)?orders:[]){
      if(!finite(item.plannedLoadDate)){result.missing.push(item);continue;}
      const index=Math.floor(Number(item.plannedLoadDate))-start;
      if(index<0){(PRODUCTION_DONE_STAGES.has(item.stage)?result.completed:result.overdue).push(item);continue;}
      if(index>=count){result.outside.push(item);continue;}
      const slot=days[index],qty=Math.max(0,number(item.qty));
      slot.rows.push(item);slot.qty+=qty;result.qty+=qty;
      if(isRiskCode(item.priority,catalog))slot.riskQty+=qty;
      if(item.calculationStatus==='UNKNOWN')slot.unknownRows++;
    }
    return result;
  }
  function buildCoverage(orders){
    const list=Array.isArray(orders)?orders:[];
    const complete=list.filter(item=>finite(item.plannedLoadDate)&&finite(item.targetDate)).length;
    return {total:list.length,complete,percent:list.length?Math.round(complete/list.length*100):null,
      missingLoad:list.filter(item=>!finite(item.plannedLoadDate)).length,
      missingTarget:list.filter(item=>!finite(item.targetDate)).length,
      unknown:list.filter(item=>item.calculationStatus==='UNKNOWN').length};
  }
  function metricSeries(rows){
    const list=(Array.isArray(rows)?rows:[]).filter(row=>finite(row.value)).map(row=>({...row,value:Number(row.value)}));
    return {rows:list.sort((a,b)=>Math.abs(b.value)-Math.abs(a.value)),max:Math.max(0,...list.map(row=>Math.abs(row.value)))};
  }
  function pulseScopes(model,options={}){
    const orders=Array.isArray(model?.orders)?model.orders:[];
    const catalog=activePriorityCatalog(options.priorityCatalog);
    const loading=buildHorizon(orders,options).days.flatMap(day=>day.rows);
    const riskScopes=[];
    for(const meta of catalog){
      if(!meta||meta.id==='ON_TRACK'||!meta.isRisk)continue;
      const key=BUILTIN_PULSE_KEYS[meta.id]||meta.id;
      riskScopes.push({key,priority:meta.id,meta,orders:orders.filter(item=>item.priority===meta.id)});
    }
    return [
      {key:'scope',orders},
      ...riskScopes,
      {key:'loading',orders:loading},
    ].filter(entry=>entry.orders.length);
  }
  /* Okuma modeli (#1074): Nabız ve Termin Ufku'nun çizdiği sayılar düz bir
     özet olarak. Eski yol aynı özeti kendi modelinden kurar; anahtar açıkken
     özet yerel arka uçtan gelir. Çizim yalnız bu özetten yapılır. */
  function horizonSummary(h){
    return {start:h.start,days:h.days.map(d=>({date:d.date,qty:d.qty,riskQty:d.riskQty,unknownRows:d.unknownRows,count:d.rows.length})),overdue:h.overdue.length,missing:h.missing.length};
  }
  function summarize(model){
    const orders=Array.isArray(model?.orders)?model.orders:[];
    return {
      priorities:(Array.isArray(model?.priorities)?model.priorities:[]).map(item=>({name:item.name,rows:number(item.rows)})),
      pulse:pulseScopes(model).map(entry=>({key:entry.key,tone:entry.meta?entry.meta.tone||null:null,tr:entry.meta?entry.meta.tr||'':'',en:entry.meta?entry.meta.en||'':'',
        count:entry.orders.length,qty:entry.orders.reduce((sum,item)=>sum+number(item.qty),0)})),
      horizon:{7:horizonSummary(buildHorizon(orders,{days:7})),14:horizonSummary(buildHorizon(orders,{days:14}))},
    };
  }
  const api={buildHorizon,buildCoverage,metricSeries,pulseScopes,priorityBand,summarize};
  if(!root.document)return api;
  const doc=root.document;
  const L=(tr,en)=>String(doc.documentElement.lang||'tr').startsWith('en')?en:tr;
  const locale=()=>L('tr-TR','en-GB');
  const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const fmt=value=>number(value).toLocaleString(locale(),{maximumFractionDigits:1});
  const icon=name=>`<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const visible=node=>node&&!node.classList.contains('ovHomeOff')&&doc.body.dataset.activeTab==='overview';
  let model=null,collection=null,context={},horizonDays=7,selectedMonth='',frame=0;
  const metricViews=new Map(),metricPrefs=new Map();
  const dateLabel=ordinal=>new Date(ordinal*DAY).toLocaleDateString(locale(),{day:'numeric',month:'short',timeZone:'UTC'});
  function head(title,actions=''){return `<header class="ovPremiumHead"><b>${esc(title)}</b><div>${actions}</div></header>`;}
  function empty(message){return `<div class="ovPremiumEmpty">${icon('chart-bar')}<span>${esc(message)}</span></div>`;}
  /* Vitrin önizlemeleri tablo hücreleriyle AYNI küçük resim hattından geçer (BLImageRuntime → BLModelImageCache);
     kendi önbelleği/yetki varsayımı yok. Yer tutucu + data-src basılır, görünür olunca observe() yükler.
     Çalışma zamanı yoksa özgün adres doğrudan kullanılır. */
  const THUMB_PLACEHOLDER='data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  function thumbRuntime(){const rt=root.BLImageRuntime;return rt&&typeof rt.observe==='function'?rt:null;}
  function thumbSrcAttrs(src){
    const rt=thumbRuntime(),source=String(src||'').trim();
    if(!rt||!source||/^data:/i.test(source))return `src="${esc(source)}"`;
    let preview='';try{preview=rt.loadState&&rt.loadState(source)==='loaded'&&rt.previewSource?String(rt.previewSource(source)||'').trim():'';}catch(_){preview='';}
    return `src="${esc(preview||THUMB_PLACEHOLDER)}" data-src="${esc(source)}" data-bl-thumb="1"${preview?' data-bl-image-loaded="1"':''}`;
  }
  function observeThumbs(node){const rt=thumbRuntime();if(!rt||!node)return;node.querySelectorAll('img[data-src][data-bl-thumb]').forEach(img=>rt.observe(img));}
  function draw(node,html){
    if(!node||node._ovMarkup===html)return;
    const focused=node.contains(doc.activeElement)?doc.activeElement:null;
    const focusKey=focused?.dataset.ovFocus;
    node.innerHTML=html;node._ovMarkup=html;observeThumbs(node);
    if(focusKey)node.querySelector(`[data-ov-focus="${CSS.escape(focusKey)}"]`)?.focus({preventScroll:true});
    return true;
  }
  function renderPriorityBand(){
    const catalog=activePriorityCatalog();
    const toneClass=meta=>{
      if(meta.id==='CRITICAL'||meta.tone==='red')return 'critical';
      if(meta.id==='ACTION_TODAY'||meta.tone==='copper'||meta.tone==='orange')return 'today';
      if(meta.id==='ACTION_THIS_WEEK'||meta.tone==='yellow')return 'week';
      if(meta.id==='ON_TRACK'||meta.tone==='green')return 'ok';
      return 'watch';
    };
    const values=catalog.map(meta=>({meta,count:number(view()?.priorities?.find(item=>item.name===meta.id)?.rows)}));
    return `<div class="ovPulseBand" aria-hidden="true">${values.filter(x=>x.count).map(x=>`<i class="ovBdTone--${toneClass(x.meta)}" style="flex:${x.count}"></i>`).join('')}</div>`;
  }
  function animatePulse(node){
    if(doc.hidden||doc.documentElement.dataset.overviewMotion==='paused'||root.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const localeValue=locale(),group=new Intl.NumberFormat(localeValue).formatToParts(1000).find(p=>p.type==='group')?.value||'',decimal=new Intl.NumberFormat(localeValue).formatToParts(1.1).find(p=>p.type==='decimal')?.value||'.';
    node.querySelectorAll('[data-ov-count]').forEach(el=>{
      const original=el.textContent,suffix=original.endsWith('%')?'%':'',raw=original.replace('%','').split(group).join('').replace(decimal,'.'),target=Number(raw);if(!Number.isFinite(target)||!target)return;
      const places=raw.includes('.')?raw.split('.')[1].length:0,start=performance.now();
      const step=now=>{if(!el.isConnected)return;if(doc.hidden||doc.body.dataset.activeTab!=='overview'||doc.documentElement.dataset.overviewMotion==='paused'){el.textContent=original;return;}const t=Math.min(1,(now-start)/650);el.textContent=t===1?original:(target*(1-Math.pow(1-t,3))).toLocaleString(localeValue,{minimumFractionDigits:places,maximumFractionDigits:places})+suffix;if(t<1)requestAnimationFrame(step);};
      requestAnimationFrame(step);
    });
  }
  function renderPulse(){
    const node=doc.getElementById('ovPulse');if(!visible(node))return;
    const summary=view();
    if(!summary){draw(node,empty(context.message||L('CP özeti hazırlanıyor…','Preparing CP summary…')));return;}
    const horizon=summary.horizon[7];
    const labels={scope:L('Aktif CP kapsamı','Active CP scope'),critical:L('Kritik aksiyon','Critical action'),today:L('Bugün Aksiyon','Action Today'),week:L('Bu Hafta Aksiyon','Action This Week'),loading:L('Yakın yükleme · 7 gün','Upcoming loading · 7 days')};
    const records=summary.pulse.map(entry=>{
      const qty=entry.qty,loading=entry.key==='loading',meta=entry.tone||entry.tr||entry.en?{tone:entry.tone,tr:entry.tr,en:entry.en}:null;
      const label=labels[entry.key]||(meta?L(meta.tr,meta.en):entry.key);
      return {...entry,meta,label,value:fmt(loading?qty:entry.count),unit:loading?L('adet','units'):L('satır','rows'),sub:loading?`${fmt(entry.count)} ${L('planlı satır','planned rows')}`:`${fmt(qty)} ${L('adet','units')}`,
        visual:loading?`<div class="ovPulseMini" aria-hidden="true">${horizon.days.map(d=>`<i style="--ov-level:${Math.max(4,100*d.qty/Math.max(1,...horizon.days.map(x=>x.qty)))}%"></i>`).join('')}</div>`:renderPriorityBand()};
    });
    // v7.0.290 — Öncelik yalnız kullanıcının kurallarından gelir: kural yoksa
    // Kritik/Bugün/Bu Hafta kartları gizli kalmaz, nedenini ve çözümünü söyler.
    const noRules=context.priorityRules===0&&records.length;
    const rulesHint=noRules?`<button type="button" class="ovPulseKpi ovPulseHint" data-ov-rules data-ov-focus="pulse-rules"><span>${esc(L('Öncelik kuralı yok','No priority rules'))}</span><strong><b>0</b><small>${esc(L('kural','rules'))}</small></strong><em>${esc(L('Kritik / Bugün / Bu Hafta yalnız kurallarınızla hesaplanır · Kural ekle','Critical / Today / This Week come only from your rules · Add a rule'))}</em></button>`:'';
    const count=records.length+(noRules?1:0);
    const changed=draw(node,records.length?`<div class="ovPulseGrid" style="--ov-pulse-count:${count}">${records.map(r=>`<button type="button" class="ovPulseKpi${(r.key==='critical'||r.meta?.tone==='red')?' isRisk':''}" data-ov-pulse="${esc(r.key)}" data-ov-focus="pulse-${esc(r.key)}"><span>${esc(r.label)}</span><strong><b data-ov-count>${esc(r.value)}</b><small>${esc(r.unit)}</small></strong><em>${esc(r.sub)}</em>${r.visual}</button>`).join('')}${rulesHint}</div>`:empty(L('Bu kapsamda aktif sipariş yok.','No active orders in this scope.')));
    if(changed)animatePulse(node);
  }
  function renderHorizon(){
    const node=doc.getElementById('ovDeadline');if(!visible(node))return;
    const tools=`<div class="ovPremiumSegment">${[7,14].map(n=>`<button type="button" data-ov-days="${n}" data-ov-focus="days-${n}" aria-pressed="${n===horizonDays}">${n} ${L('gün','days')}</button>`).join('')}</div>`;
    const summary=view();
    if(!summary){draw(node,head(L('Termin Ufku','Delivery Horizon'),tools)+empty(context.message||L('CP tarihleri hazırlanıyor…','Preparing CP dates…')));return;}
    const h=summary.horizon[horizonDays===14?14:7],max=Math.max(1,...h.days.map(d=>d.qty));
    const chart=`<div class="ovHorizonChart">${h.days.map((d,i)=>`<button type="button" class="ovHorizonDay" data-ov-day="${i}" data-ov-focus="day-${i}" ${d.count?'':'disabled'} aria-label="${esc(`${dateLabel(d.date)} · ${fmt(d.qty)} ${L('adet','units')} · ${d.count} ${L('satır','rows')} · ${d.unknownRows} ${L('hesaplanamıyor','uncalculable')}`)}" title="${esc(`${dateLabel(d.date)} · ${fmt(d.qty)} ${L('adet','units')} · ${d.count} ${L('satır','rows')}`)}"><b>${fmt(d.count)}</b><span class="ovHorizonTrack"><i style="--ov-level:${Math.max(d.qty>0?3:0,100*d.qty/max)}%;--ov-risk:${d.qty?100*d.riskQty/d.qty:0}%;--ov-delay:${i*25}ms"></i></span><small>${esc(new Date(d.date*DAY).toLocaleDateString(locale(),{day:'numeric',timeZone:'UTC'}))}</small></button>`).join('')}</div>`;
    draw(node,head(L('Termin Ufku','Delivery Horizon'),tools)+chart+`<div class="ovHorizonFoot"><span>${esc(dateLabel(h.start))} – ${esc(dateLabel(h.start+horizonDays-1))}</span><span><i></i>${L('Riskli adet','At-risk units')}</span><button type="button" data-ov-horizon="overdue" data-ov-focus="overdue">${fmt(h.overdue)} ${L('tarihi geçmiş','past date')}</button><button type="button" data-ov-horizon="missing" data-ov-focus="missing">${fmt(h.missing)} ${L('tarihsiz','undated')}</button></div>`);
  }
  function collectionBuckets(){
    const c=collection;if(!c)return [];
    const saved=c.saved||{},filters={};
    if(saved.scopeColumn&&saved.scopeValues?.length)filters[saved.scopeColumn]=saved.scopeValues;
    return c.summary.monthBuckets(c.rows,{columnFilters:filters,columnValue:c.columnValue,isConfirmed:c.isConfirmed,quantityFor:c.quantityFor,imageFor:c.imageFor,fields:{month:'inStoreMonth',status:'durum',model:'modelKod'}});
  }
  function renderCollection(){
    const node=doc.getElementById('ovCollectionPreview');if(!visible(node))return;
    const buckets=collectionBuckets();
    if(!buckets.length){draw(node,head(L('Koleksiyon Vitrini','Collection Showcase'))+empty(L('Bu kapsamda koleksiyon modeli yok.','No collection models in this scope.')));return;}
    let bucket=buckets.find(b=>b.month===selectedMonth);
    if(!bucket){
      // ISO kodları ile Türkçe/İngilizce ay adlarını metin olarak kıyaslama.
      // monthBuckets burada kronolojik artan sırada: en yakın gelecek ayı seç.
      const now=new Date(),current=now.getFullYear()*12+now.getMonth()+1;
      const dated=buckets.filter(b=>b.year&&b.monthNumber);
      bucket=dated.find(b=>b.year*12+b.monthNumber>=current)||dated[dated.length-1]||buckets[0];
      selectedMonth=bucket.month;
    }
    const monthLabel=b=>b.year&&b.monthNumber
      ?new Date(b.year,b.monthNumber-1,1).toLocaleDateString(locale(),{month:'long',year:'numeric'})
      :(b.month||L('Ay yok','No month'));
    const options=buckets.map(b=>`<option value="${esc(b.month)}"${b.month===selectedMonth?' selected':''}>${esc(monthLabel(b))}</option>`).join('');
    const total=bucket.optionCount||1;
    draw(node,head(L('Koleksiyon Vitrini','Collection Showcase'),`<select data-ov-month data-ov-focus="collection-month" aria-label="${esc(L('Koleksiyon ayı','Collection month'))}">${options}</select>`)+
      `<div class="ovShowcaseProducts">${bucket.models.slice(0,6).map((m,i)=>`<button type="button" data-ov-model="${i}" data-ov-focus="model-${i}" title="${esc(m.label)}" aria-label="${esc(m.label)}">${m.image?`<img ${thumbSrcAttrs(m.image)} alt="${esc(m.label)}" loading="lazy" decoding="async">`:icon('hanger')}<span>${esc(m.label)}</span></button>`).join('')}</div>`+
      `<button type="button" class="ovShowcaseTotal" data-ov-collection data-ov-focus="collection-total"><b>${fmt(bucket.modelCount)}</b><span>${L('model','models')}</span><strong>${fmt(bucket.quantity)}</strong><span>${L('adet','units')}</span>${icon('chevron-right')}</button>`+
      `<div class="ovShowcaseStatus">${bucket.statuses.map((s,i)=>`<button type="button" data-ov-status="${i}" data-ov-focus="status-${i}" style="flex:${s.optionCount};--ui-series-color:${CATEGORIES[i%8]}" title="${esc(`${collection.statusLabel(s.status)} · ${Math.round(s.optionCount/total*100)}%`)}" aria-label="${esc(`${collection.statusLabel(s.status)} · ${s.optionCount} ${L('opsiyon','options')}`)}"></button>`).join('')}</div>`);
  }
  function openRows(items,title){if(!model)return;const rows=(items||[]).map(item=>item.sourceRow).filter(Boolean);root.BLCpAssistant?.openOverviewRows?.(rows,title);}
  function render(){if(doc.body.dataset.activeTab!=='overview')return;renderPulse();renderHorizon();renderCollection();for(const [id,input] of metricViews)renderMetricChart(id,input);}
  function schedule(){if(frame)return;frame=requestAnimationFrame(()=>{frame=0;render();});}
  function update(input={}){model=input.model||null;context={...context,summary:null,materialize:null,...input,message:input.message||''};schedule();}
  // Çizilecek özet: model varsa ondan, yoksa okuma modelinden gelen özet.
  function view(){return model?summarize(model):(context.summary||null);}
  function updateCollection(input){collection=input;schedule();}
  function revealWidget(key){
    const home=root.BLOverviewHome,layout=root.BLOverviewLayout,place=home&&layout?.locate(home.state(),key);
    if(place)home.goToPage(place.page);
    const el=doc.querySelector(`[data-overview-widget="${key}"]`);el?.scrollIntoView({block:'nearest',behavior:root.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  }
  /* Charts consume pre-aggregated source models. No subtotal or percentage
     aggregation is performed in this presentation layer. */
  function renderMetricChart(id,input){
    metricViews.set(id,input);
    const section=doc.getElementById(id==='oab'?'oabSection':'intakeSection');
    if(!section||!visible(section))return;
    const table=section.querySelector(id==='oab'?'#oabTable':'#intakeTable'),wrap=table?.parentElement;
    if(!wrap)return;
    let host=section.querySelector('.ovMetricSummary');
    if(!host){host=doc.createElement('div');host.className='ovMetricSummary';wrap.before(host);}
    if(input.raw||!input.fields?.length||!input.rows?.length){host.hidden=true;section.classList.remove('hasOverviewChart','ovMetricTableOpen');return;}
    host.hidden=false;section.classList.add('hasOverviewChart');
    const prefs=metricPrefs.get(id)||{field:input.fields[0].key,table:true};
    if(!input.fields.some(f=>f.key===prefs.field))prefs.field=input.fields[0].key;
    metricPrefs.set(id,prefs);section.classList.toggle('ovMetricTableOpen',prefs.table);
    if(typeof input.buildChart==='function'&&root.BLPivotChart){renderPivotChart(id,input,host,prefs);return;}
    const field=input.fields.find(f=>f.key===prefs.field),series=metricSeries(input.rows.map((row,index)=>({label:input.labelFor(row,index),value:input.valueFor(row,field),row})));
    const format=input.format||fmt;
    const markup=`<div class="ovMetricTools"><select data-ov-metric="${id}" data-ov-focus="metric-${id}" aria-label="${esc(L('Grafik ölçüsü','Chart measure'))}">${input.fields.map(f=>`<option value="${esc(f.key)}"${f.key===prefs.field?' selected':''}>${esc(f.label)}</option>`).join('')}</select><button type="button" class="cpaBtn sm" data-ov-metric-table="${id}" data-ov-focus="metric-table-${id}" aria-pressed="${prefs.table}">${prefs.table?L('Grafik','Chart'):L('Pivot / Tablo','Pivot / Table')}</button></div>`+
      `<div class="ovMetricBars"${prefs.table?' hidden':''}>${series.rows.slice(0,5).map((row,index)=>`<button type="button" data-ov-metric-row="${id}:${index}" title="${esc(row.label+' · '+format(row.value,field))}" class="ovMetricRow${row.value<0?' isNegative':''}"><span>${esc(row.label)}</span><b>${esc(format(row.value,field))}</b><i><em style="--ov-share:${series.max?Math.abs(row.value)/series.max*100:0}%"></em></i></button>`).join('')||empty(L('Sayısal veri yok.','No numeric data.'))}</div>`+
      `<small class="ovMetricCaption">${esc(input.scope||'')}${series.rows.length>5?` · ${L('İlk 5 /','Top 5 /')} ${fmt(series.rows.length)}`:''}</small>`;
    draw(host,markup);input.series=series;
  }
  /* v2026-11-15 — Pivot ayarına göre Backlog stilinde grafik. Model kaynak
     modülde (INTAKE/OAB motoru) toplanır; burada yalnız çizilir. */
  const PIVOT_CHART_TYPES=[['stacked','Yığılmış','Stacked'],['grouped','Gruplu','Grouped'],['line','Çizgi','Line']];
  function renderPivotChart(id,input,host,prefs){
    if(!prefs.type)prefs.type='stacked';
    if(!(prefs.hidden instanceof Set))prefs.hidden=new Set();
    const field=input.fields.find(f=>f.key===prefs.field),format=value=>(input.format||fmt)(value,field);
    // Tablo açıkken grafik görünmez; model yalnız grafik görünümünde hesaplanır.
    const chart=(!prefs.table&&input.buildChart(field))||{categories:[],series:[],totals:[]};
    if(prefs.hiddenFor!==field.key+'|'+chart.series.map(s=>s.key).join('|')){prefs.hidden=new Set();prefs.hiddenFor=field.key+'|'+chart.series.map(s=>s.key).join('|');}
    input.chartModel=chart;
    const axis=[chart.categoryLabel&&L('Eksen: ','Axis: ')+chart.categoryLabel,chart.seriesLabel&&L('Seri: ','Series: ')+chart.seriesLabel].filter(Boolean).join(' · ');
    const limited=chart.totalSeries>chart.series.filter(s=>!s.other).length&&!chart.series.some(s=>s.other)?` · ${L('İlk','Top')} ${chart.series.length} / ${fmt(chart.totalSeries)} ${L('seri','series')}`:'';
    const typeButtons=PIVOT_CHART_TYPES.map(([key,tr,en])=>`<button type="button" class="cpaBtn sm pivotChartTypeBtn" data-ov-chart-type="${id}:${key}" data-ov-focus="chart-type-${id}-${key}" aria-pressed="${prefs.type===key}">${esc(L(tr,en))}</button>`).join('');
    const body=prefs.table?'':chart.categories.length
      ?root.BLPivotChart.svg(chart,{type:prefs.type,hidden:prefs.hidden,format,axisFormat:value=>compactNumber(value),title:field.label})+root.BLPivotChart.legendHtml(chart,prefs.hidden,{legendHint:L('Tıkla: gizle / göster','Click: hide / show')})
      :empty(L('Sayısal veri yok.','No numeric data.'));
    const markup=`<div class="ovMetricTools"><select data-ov-metric="${id}" data-ov-focus="metric-${id}" aria-label="${esc(L('Grafik ölçüsü','Chart measure'))}">${input.fields.map(f=>`<option value="${esc(f.key)}"${f.key===prefs.field?' selected':''}>${esc(f.label)}</option>`).join('')}</select>${prefs.table?'':`<div class="pivotChartTypes" role="group" aria-label="${esc(L('Grafik türü','Chart type'))}">${typeButtons}</div>`}<button type="button" class="cpaBtn sm" data-ov-metric-table="${id}" data-ov-focus="metric-table-${id}" aria-pressed="${prefs.table}">${prefs.table?L('Grafik','Chart'):L('Pivot / Tablo','Pivot / Table')}</button></div>`+
      `<div class="pivotChartPanel" data-pivot-chart-host="${id}"${prefs.table?' hidden':''}>${body}</div>`+
      `<small class="ovMetricCaption">${esc([input.scope||'',prefs.table?'':axis].filter(Boolean).join(' · '))}${prefs.table?'':esc(limited)}</small>`;
    draw(host,markup);
  }
  function compactNumber(value){
    const n=Number(value)||0,abs=Math.abs(n);
    if(abs>=1e6)return (n/1e6).toLocaleString(locale(),{maximumFractionDigits:1})+L(' Mn',' M');
    if(abs>=1e3)return (n/1e3).toLocaleString(locale(),{maximumFractionDigits:1})+L(' B',' K');
    return n.toLocaleString(locale(),{maximumFractionDigits:1});
  }
  function bind(){
    doc.getElementById('ovMotionBtn')?.addEventListener('click',event=>{
      const paused=doc.documentElement.dataset.overviewMotion!=='paused';
      doc.documentElement.dataset.overviewMotion=paused?'paused':'full';event.currentTarget.setAttribute('aria-pressed',String(!paused));
      root.dispatchEvent(new CustomEvent('bl:overview-motion-changed'));
    });
    doc.addEventListener('click' ,event=>{
      if(event.target.closest('[data-ov-rules]')){root.BLCpAssistant?.openRules?.();return;}
      const chartTarget=event.target.closest('[data-ov-chart-type],[data-pivot-chart-legend],[data-pivot-chart-cat]');
      if(chartTarget){
        if(chartTarget.dataset.ovChartType){const [id,type]=chartTarget.dataset.ovChartType.split(':');const prefs=metricPrefs.get(id);if(prefs){prefs.type=type;renderMetricChart(id,metricViews.get(id));}return;}
        const host=chartTarget.closest('[data-pivot-chart-host]'),id=host?.dataset.pivotChartHost,prefs=id&&metricPrefs.get(id),input=id&&metricViews.get(id);
        if(!prefs||!input)return;
        if(chartTarget.dataset.pivotChartLegend!=null){const key=chartTarget.dataset.pivotChartLegend;prefs.hidden.has(key)?prefs.hidden.delete(key):prefs.hidden.add(key);renderMetricChart(id,input);return;}
        const category=input.chartModel?.categories[Number(chartTarget.dataset.pivotChartCat)];
        const serie=input.chartModel?.series.find(s=>s.key===chartTarget.dataset.pivotChartSeries);
        if(category)input.drillCategory?.(category,input.fields.find(f=>f.key===prefs.field),serie);
        return;
      }
      const button=event.target.closest('[data-ov-pulse],[data-ov-days],[data-ov-day],[data-ov-horizon],[data-ov-model],[data-ov-status],[data-ov-collection],[data-ov-metric-table],[data-ov-metric-row]');if(!button)return;
      if(!model&&(button.hasAttribute('data-ov-pulse')||button.hasAttribute('data-ov-day')||button.hasAttribute('data-ov-horizon'))){
        // Özet modunda satır listesi yoktur: eski yol hazırlanır, aynı düğme yeniden tıklanır.
        const focus=button.dataset.ovFocus,materialize=context.materialize;
        if(typeof materialize==='function'&&focus){button.disabled=true;Promise.resolve(materialize()).then(ready=>{if(ready&&model)doc.querySelector(`[data-ov-focus="${CSS.escape(focus)}"]`)?.click();}).catch(()=>{}).finally(()=>{if(button.isConnected)button.disabled=false;});}
        return;
      }
      if(button.dataset.ovPulse){const entry=pulseScopes(model).find(item=>item.key===button.dataset.ovPulse);if(entry)openRows(entry.orders,button.querySelector('span').textContent);}
      else if(button.dataset.ovDays){horizonDays=Number(button.dataset.ovDays);renderHorizon();}
      else if(button.dataset.ovDay!=null){const slot=buildHorizon(model?.orders,{days:horizonDays}).days[Number(button.dataset.ovDay)];openRows(slot.rows,`${L('Planlı yükleme','Planned loading')} · ${dateLabel(slot.date)}`);}
      else if(button.dataset.ovHorizon){const h=buildHorizon(model?.orders,{days:horizonDays});openRows(h[button.dataset.ovHorizon],button.dataset.ovHorizon==='missing'?L('Yükleme tarihi eksik','Missing loading date'):L('Planlı yükleme tarihi geçmiş','Planned loading date passed'));}
      else if(button.dataset.ovMetricTable){const id=button.dataset.ovMetricTable,prefs=metricPrefs.get(id);prefs.table=!prefs.table;renderMetricChart(id,metricViews.get(id));}
      else if(button.dataset.ovMetricRow){const [id,index]=button.dataset.ovMetricRow.split(':'),input=metricViews.get(id),prefs=metricPrefs.get(id);input.drill?.(input.series.rows[Number(index)].row,input.fields.find(f=>f.key===prefs.field));}
      else if(collection){const bucket=collectionBuckets().find(b=>b.month===selectedMonth);if(!bucket)return;const extra={month:bucket.month,scopeColumn:collection.saved?.scopeColumn,scopeValues:collection.saved?.scopeValues};if(button.dataset.ovModel!=null)extra.model=bucket.models[Number(button.dataset.ovModel)]?.label;if(button.dataset.ovStatus!=null)extra.status=bucket.statuses[Number(button.dataset.ovStatus)]?.status;collection.drill(extra);}
    });
    doc.addEventListener('change',event=>{
      if(event.target.matches('[data-ov-month]')){selectedMonth=event.target.value;renderCollection();}
      if(event.target.matches('[data-ov-metric]')){const id=event.target.dataset.ovMetric;metricPrefs.get(id).field=event.target.value;renderMetricChart(id,metricViews.get(id));}
    });
    doc.addEventListener('error',event=>{const img=event.target;if(img.tagName==='IMG'&&img.closest('.ovShowcaseProducts,.cpaVisualThumb')){img.hidden=true;img.parentElement.classList.add('isImageMissing');}},true);
    doc.addEventListener('bl:language-changed',schedule);
    doc.addEventListener('visibilitychange',()=>{if(!doc.hidden)schedule();});
    new MutationObserver(schedule).observe(doc.body,{attributes:true,attributeFilter:['data-active-tab']});
    new MutationObserver(schedule).observe(doc.documentElement,{attributes:true,attributeFilter:['lang']});
  }
  if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',bind,{once:true});else bind();
  return Object.assign(api,{update,updateCollection,renderMetricChart,onViewChanged:schedule});
});
