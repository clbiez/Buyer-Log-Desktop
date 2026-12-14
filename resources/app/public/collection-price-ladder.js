(function(global){
  'use strict';

  /*
   * KOLEKSİYON · FİYAT MERDİVENİ — görünüm katmanı
   * ---------------------------------------------
   * Yalnız Araçlar › Fiyat Merdiveni ile (perf-runtime 'priceLadder') yüklenir ve
   * açılınca hesaplar. renderKol, hücre süslemesi ve tablo çizim yoluna hiçbir şey
   * eklemez. İş kuralı BLCollectionPriceLadderEngine'dedir; burada yalnız canonical
   * alan okuma, LY kaynağı (mevcut LFL detayı) ve çizim vardır.
   */

  const PREF_KEY='lcw.kol.priceLadder.v1';
  const GAP_OPTIONS=[10,15,20,25,35];
  const MAX_LY_KEYS=8;
  // Koleksiyon Final FOB'u USD'dir (Fiyat & Üretici Analizi 'fob' gözlemi ve LFL ile aynı).
  const BASE_CURRENCY='USD';
  const isEn=()=>typeof appLang!=='undefined'&&appLang==='en';
  const L=(tr,en)=>isEn()?en:tr;
  const esc=value=>String(value==null?'':value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const engine=()=>global.BLCollectionPriceLadderEngine;
  const canonical=()=>global.BLCanonicalFields;
  const storage=()=>{try{return global.BLStorage||global.localStorage;}catch(_){return null;}};
  const locale=()=>isEn()?'en-GB':'tr-TR';
  const money=value=>value==null||!Number.isFinite(value)?'—':'$'+value.toLocaleString(locale(),{minimumFractionDigits:2,maximumFractionDigits:2});
  const signed=(value,suffix='')=>value==null||!Number.isFinite(value)?'—':`${value>0?'+':value<0?'−':'±'}${Math.abs(value).toLocaleString(locale(),{maximumFractionDigits:value&&Math.abs(value)<10?2:1})}${suffix}`;
  const count=value=>Number(value||0).toLocaleString(locale());
  let active=null;

  function loadPrefs(){
    let raw=null;try{raw=JSON.parse(storage()?.getItem(PREF_KEY)||'null');}catch(_){raw=null;}
    const src=raw&&typeof raw==='object'?raw:{};
    return {dimension:engine().DIMENSIONS.includes(src.dimension)?src.dimension:'magCategory',gapPct:GAP_OPTIONS.includes(Number(src.gapPct))?Number(src.gapPct):engine().DEFAULT_GAP_PCT};
  }
  function savePrefs(prefs){try{storage()?.setItem(PREF_KEY,JSON.stringify(prefs));}catch(_){/* tercih kaydı opsiyoneldir */}}

  /* Girdi eşlemesi: ortak alanlar canonical ID + 'collection' bağlamasıyla okunur.
     Değer, kullanıcının gördüğü model düzeyi değerdir (deps.value = kolEffectiveValue). */
  const FIELD_KEYS={season:'season',mag:'mag',category:'urunTipi',modelName:'modelKod',plmId:'plmId'};
  function normalizedRow(row,deps){
    const view={};Object.values(FIELD_KEYS).forEach(key=>{view[key]=deps.value(row,key);});
    const read=id=>String(canonical().value(view,'collection',id)??'').trim();
    const price=deps.money(row&&row.fob);
    const plm=read('plmId'),name=read('modelName');
    return {id:String(row.id),modelId:String(row.modelGroupId||'row:'+row.id),role:row.modelGroupRole||'single',season:read('season'),mag:read('mag'),category:read('category'),
      label:[name,plm&&`PLM ${plm}`].filter(Boolean).join(' · '),price:Number.isFinite(price)&&price>0?price:null,currency:BASE_CURRENCY};
  }

  function prepare(rows,deps){
    const byId=new Map(rows.map(row=>[String(row.id),row]));
    const models=engine().modelPoints(rows.map(row=>normalizedRow(row,deps)));
    // Final FOB eksik modellerde neden: Supp. FOB var ama royalty/hologram kuralı çözülemedi mi?
    let ruleMissing=0;
    models.forEach(model=>{if(model.price!=null)return;const row=byId.get(model.rowId);if(row&&deps.suppFob(deps.project(row)))ruleMissing++;});
    return {byId,models,ruleMissing};
  }

  /* LY: grup içindeki her sezon · MAG · klasman için temsilci satırın mevcut LFL
     "Previous Season" referansı ve sipariş detayı (BLCollectionLfl). Yeni kaynak yok. */
  async function loadLy(view,group){
    const lfl=global.BLCollectionLfl;
    if(!lfl?.seasonDetail)return {state:'no-source',reason:L('LFL modülü yüklenmedi.','The LFL module is not loaded.')};
    if(group.lyKeys.length>MAX_LY_KEYS)return {state:'no-source',reason:L(`Grup ${group.lyKeys.length} farklı MAG · klasman içeriyor (sınır ${MAX_LY_KEYS}). LY için MAG · Klasman kırılımını seçin.`,`The group spans ${group.lyKeys.length} MAG · classification combinations (limit ${MAX_LY_KEYS}). Choose the MAG · Classification breakdown for LY.`)};
    await lfl.ensure();
    const orders=[],reasons=new Set(),periods=new Set();let found=0;
    for(const key of group.lyKeys){
      const row=view.byId.get(key.rowId);if(!row)continue;
      const m=lfl.model(row,'season');
      if(m.season)periods.add(m.season);
      if(!m.reference){reasons.add(m.message||L('Kaynak yok','No source'));continue;}
      try{
        const data=await lfl.seasonDetail(row);
        const fields=canonical();
        (data.rows||[]).forEach(order=>{
          const name=String(fields.value(order,'lfl','modelName')??'').trim(),plm=String(fields.value(order,'lfl','plmId')??'').trim();
          orders.push({modelKey:plm?`plm:${plm}`:`model:${name.toLocaleUpperCase('tr-TR')}`,label:[name,plm&&`PLM ${plm}`].filter(Boolean).join(' · ')||String(fields.value(order,'lfl','orderCode')??''),price:Number(order._referenceFob),quantity:Number(order._referenceQuantity),currency:BASE_CURRENCY});
        });
        found++;
      }catch(error){reasons.add(error&&error.message||L('LY detayı yüklenemedi.','Could not load LY details.'));}
    }
    const points=engine().lyModelPoints(orders);
    return {state:'done',points,coverage:{found,total:group.lyKeys.length},reasons:[...reasons],periods:[...periods]};
  }

  function chartSvg(group,cmp,selection){
    const W=880,H=cmp&&cmp.ly?168:104,left=72,right=24,rows=[{key:'cy',y:46,label:L('Bu sezon','This season'),ladder:group,tone:'cy'}];
    if(cmp&&cmp.ly)rows.push({key:'ly',y:116,label:'LY',ladder:cmp.ly,tone:'ly'});
    const values=rows.flatMap(row=>row.ladder.points.map(p=>p.price));
    if(!values.length)return '';
    let lo=Math.min(...values),hi=Math.max(...values);
    if(lo===hi){lo*=0.9;hi*=1.1;}
    const pad=(hi-lo)*0.04;lo=Math.max(0,lo-pad);hi+=pad;
    const x=value=>left+(value-lo)/(hi-lo)*(W-left-right);
    const ticks=[];const step=niceStep((hi-lo)/6);for(let t=Math.ceil(lo/step)*step;t<=hi+1e-9;t+=step)ticks.push(t);
    let svg=`<svg class="plChart" viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(L('Fiyat merdiveni grafiği','Price ladder chart'))}">`;
    ticks.forEach(t=>{svg+=`<line class="plGrid" x1="${x(t)}" x2="${x(t)}" y1="14" y2="${H-22}"/><text class="plTick" x="${x(t)}" y="${H-6}" text-anchor="middle">${esc(money(t))}</text>`;});
    rows.forEach(row=>{
      const s=row.ladder.stats,y=row.y;
      svg+=`<text class="plRowLabel" x="4" y="${y+4}">${esc(row.label)}</text><line class="plAxis" x1="${left}" x2="${W-right}" y1="${y}" y2="${y}"/>`;
      row.ladder.gaps.forEach(gap=>{svg+=`<rect class="plGap" x="${x(gap.from)}" y="${y-20}" width="${Math.max(1,x(gap.to)-x(gap.from))}" height="40"><title>${esc(L('Boşluk','Gap')+`: ${money(gap.from)} – ${money(gap.to)}`)}</title></rect>`;});
      if(s.p25!=null)svg+=`<rect class="plBand plBand--${row.tone}" x="${x(s.p25)}" y="${y-9}" width="${Math.max(1,x(s.p75)-x(s.p25))}" height="18"><title>P25–P75: ${esc(money(s.p25))} – ${esc(money(s.p75))}</title></rect><line class="plMedian" x1="${x(s.median)}" x2="${x(s.median)}" y1="${y-14}" y2="${y+14}"/>`;
      row.ladder.points.forEach((p,index)=>{
        const size=7+Math.min(p.models.length,6)*1.6,on=selection&&selection.row===row.key&&selection.index===index;
        const name=`${money(p.price)} · ${p.models.length} ${L('model','model(s)')}${p.outlier?' · '+L('bant dışı','outside band'):''}`;
        svg+=`<g class="plPoint plPoint--${row.tone}${p.outlier?' is-outlier':''}${on?' is-on':''}" data-pl-point="${row.key}:${index}" tabindex="0" role="button" aria-pressed="${on}" aria-label="${esc(name)}"><rect x="${x(p.price)-size/2}" y="${y-size/2}" width="${size}" height="${size}"/>${p.models.length>1?`<text x="${x(p.price)}" y="${y-size/2-3}" text-anchor="middle">${p.models.length}</text>`:''}<title>${esc(name)}</title></g>`;
      });
    });
    return svg+'</svg>';
  }
  function niceStep(raw){const mag=Math.pow(10,Math.floor(Math.log10(raw||1)));const n=raw/mag;return (n<=1?1:n<=2?2:n<=2.5?2.5:n<=5?5:10)*mag;}

  function kpis(group){
    const s=group.stats,items=[
      [L('Model','Models'),count(s.count),group.missingPrice?L(`+${group.missingPrice} fiyatsız`,`+${group.missingPrice} unpriced`):''],
      ['Min',money(s.min),''],['P25',money(s.p25),''],[L('Medyan','Median'),money(s.median),''],['P75',money(s.p75),''],['Max',money(s.max),''],
      [L('Bant dışı','Outside band'),group.bounds?count(group.outliers.length):'—',group.bounds?`${money(group.bounds.lower)} – ${money(group.bounds.upper)}`:L(`< ${engine().MIN_OUTLIER_SAMPLE} model: hesaplanmadı`,`< ${engine().MIN_OUTLIER_SAMPLE} models: not computed`)],
      [L('Belirgin boşluk','Notable gaps'),count(group.gaps.length),L(`${group.clusters.length} küme`,`${group.clusters.length} cluster(s)`)],
    ];
    return `<div class="cpaChips plKpis">${items.map(([l,n,q])=>`<div class="cpaChip plKpi"><span class="l">${esc(l)}</span><span class="n">${esc(n)}</span>${q?`<span class="q">${esc(q)}</span>`:''}</div>`).join('')}</div>`;
  }

  function lyBlock(view,group){
    const entry=view.ly.get(group.key);
    if(!entry||entry.state==='loading')return `<p class="cpaEmpty plLyState" role="status">${esc(L('LY merdiveni yükleniyor…','Loading LY ladder…'))}</p>`;
    const cmp=entry.state==='done'?engine().compareLy(group,{points:entry.points,coverage:entry.coverage}):{status:'no-source'};
    const reasons=(entry.reasons||[entry.reason]).filter(Boolean);
    if(cmp.status==='no-source')return `<div class="plNoSource" role="status"><b>${esc(L('LY: kaynak yok','LY: no source'))}</b><small>${esc(reasons.join(' · ')||L('Önceki sezonda bu MAG · klasman için USD siparişi bulunamadı.','No USD orders were found for this MAG · classification last season.'))}</small></div>`;
    const rows=[['min','Min'],['p25','P25'],['median',L('Medyan','Median')],['p75','P75'],['max','Max']];
    const coverage=cmp.status==='partial'?`<p class="plNote">${esc(L(`LY kapsamı kısmi: ${cmp.coverage.found}/${cmp.coverage.total} MAG · klasman bulundu.`,`Partial LY coverage: ${cmp.coverage.found}/${cmp.coverage.total} MAG · classification found.`))}${reasons.length?' '+esc(reasons.join(' · ')):''}</p>`:'';
    return `<table class="cpaTable plShift"><thead><tr><th></th><th>${esc(L('Bu sezon','This season'))}</th><th>LY ${esc((entry.periods||[]).join(', '))}</th><th>Δ</th><th>Δ %</th></tr></thead><tbody>${rows.map(([key,label])=>{const d=cmp.shift[key];return `<tr><th scope="row">${esc(label)}</th><td>${esc(money(group.stats[key]))}</td><td>${esc(money(cmp.ly.stats[key]))}</td><td class="${toneOf(d&&d.abs)}">${esc(d?signed(d.abs):'—')}</td><td class="${toneOf(d&&d.abs)}">${esc(d&&d.pct!=null?signed(d.pct,'%'):'—')}</td></tr>`;}).join('')}<tr><th scope="row">${esc(L('Model','Models'))}</th><td>${count(group.stats.count)}</td><td>${count(cmp.ly.stats.count)}</td><td>${esc(signed(cmp.shift.modelCount))}</td><td></td></tr></tbody></table>${coverage}`;
  }
  // Maliyet artışı kötü, düşüşü iyi yönde okunur (FOB alıcı maliyetidir).
  const toneOf=value=>value==null||!value?'':value>0?'plTone-bad':'plTone-good';

  function selectionModels(view,group,cmp){
    const sel=view.selection;
    if(!sel)return null;
    if(sel.kind==='outliers')return {title:L('Bant dışı modeller','Models outside the band'),models:group.outliers,current:true};
    if(sel.kind==='cluster'){const c=group.clusters[sel.index];if(!c)return null;return {title:L(`Küme ${money(c.from)} – ${money(c.to)}`,`Cluster ${money(c.from)} – ${money(c.to)}`),models:group.points.filter(p=>p.price>=c.from&&p.price<=c.to).flatMap(p=>p.models),current:true};}
    const ladder=sel.row==='ly'?cmp&&cmp.ly:group,point=ladder&&ladder.points[sel.index];
    if(!point)return null;
    return {title:`${sel.row==='ly'?'LY · ':''}${money(point.price)}`,models:point.models,current:sel.row!=='ly'};
  }

  function modelList(view,group,cmp){
    const picked=selectionModels(view,group,cmp);
    if(!picked)return `<p class="cpaEmpty">${esc(L('Bir fiyat noktasına, kümeye veya bant dışı sayısına tıklayın; o fiyattaki modeller burada listelenir.','Click a price point, a cluster or the outside-band count to list the models at that price here.'))}</p>`;
    const body=picked.models.map(m=>`<tr><td>${esc(m.label)}</td><td class="plNum">${esc(money(m.price))}</td><td>${m.variantSpread?esc(L(`Renk fiyatları ${money(m.variantSpread.min)} – ${money(m.variantSpread.max)}`,`Colour prices ${money(m.variantSpread.min)} – ${money(m.variantSpread.max)}`)):m.orderCount?esc(L(`${m.orderCount} sipariş · adet ağırlıklı`,`${m.orderCount} order(s) · quantity-weighted`)):''}</td><td>${picked.current?`<button type="button" class="cpaBtn ghost" data-pl-goto="${esc(m.rowId)}">${esc(L('Satıra git','Go to row'))}</button>`:''}</td></tr>`).join('');
    return `<h4 class="plListTitle">${esc(picked.title)} · ${count(picked.models.length)} ${esc(L('model','model(s)'))}</h4><table class="cpaTable plModels"><thead><tr><th>${esc(L('Model','Model'))}</th><th>FOB</th><th>${esc(L('Not','Note'))}</th><th></th></tr></thead><tbody>${body}</tbody></table>`;
  }

  function clusterList(group){
    if(!group.clusters.length)return '';
    return `<div class="plClusters" role="group" aria-label="${esc(L('Kümeler','Clusters'))}">${group.clusters.map((c,i)=>`<button type="button" class="cpaPlm plCluster" data-pl-cluster="${i}">${esc(`${money(c.from)}${c.to!==c.from?' – '+money(c.to):''}`)} · ${count(c.count)}</button>`).join('')}${group.gaps.map(g=>`<span class="cpaPlm tone-wait plGapTag">${esc(L('Boşluk','Gap'))} ${esc(money(g.from))} → ${esc(money(g.to))} (${esc(signed(g.pct,'%'))} ${esc(L('medyana göre','of median'))})</span>`).join('')}${group.outliers.length?`<button type="button" class="cpaPlm tone-bad plCluster" data-pl-outliers>${esc(L('Bant dışı','Outside band'))} · ${count(group.outliers.length)}</button>`:''}</div>`;
  }

  function assumptions(view){
    const items=[
      [L('Fiyat esası','Price basis'),L('Final FOB (Koleksiyon FOB sütunu) = Supp. FOB (Confirmed → Best → Target) ÷ (1 − Royalty%) + Hologram · USD. LFL ile aynı esas.','Final FOB (Collection FOB column) = Supp. FOB (Confirmed → Best → Target) ÷ (1 − Royalty%) + Hologram · USD. Same basis as LFL.')],
      [L('Model birimi','Model unit'),L('Renk varyantları tek nokta: model grubunun ebeveyn fiyatı; farklı renk fiyatları ayrıca gösterilir.','Colour variants are one point: the model group parent price; differing colour prices are shown separately.')],
      [L('Bant dışı','Outside band'),L(`Tukey: Q1 − 1,5×IQR … Q3 + 1,5×IQR (Siparişler FOB Sonrası kuralı), en az ${engine().MIN_OUTLIER_SAMPLE} model.`,`Tukey: Q1 − 1.5×IQR … Q3 + 1.5×IQR (Orders post-FOB rule), at least ${engine().MIN_OUTLIER_SAMPLE} models.`)],
      [L('Varsayım · boşluk','Assumption · gap'),L(`Komşu iki fiyat noktası arası medyanın %${view.prefs.gapPct}'i veya fazlası.`,`Adjacent price points at least ${view.prefs.gapPct}% of the median apart.`)],
      [L('Varsayım · LY','Assumption · LY'),L('Önceki sezon, aynı MAG + Klasman, yalnız USD siparişleri (LFL kuralı; buyer ülke hariç tutması uygulanır); model başına adet ağırlıklı FOB.','Previous season, same MAG + Classification, USD orders only (LFL rule; buyer country exclusions apply); quantity-weighted FOB per model.')],
    ];
    return `<details class="plAssumptions"><summary>${esc(L('Kurallar ve varsayımlar','Rules and assumptions'))}</summary><dl>${items.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></details>`;
  }

  function render(view){
    const $=sel=>view.overlay.querySelector(sel);
    const ladder=view.ladder,groups=ladder.groups;
    if(!groups.some(g=>g.key===view.groupKey))view.groupKey=(groups.find(g=>g.stats.count)||groups[0]||{}).key||'';
    const group=groups.find(g=>g.key===view.groupKey);
    $('[data-pl-sub]').textContent=L(`${count(ladder.modelCount)} model · filtrelenmiş Koleksiyon · ${groups.length} grup`,`${count(ladder.modelCount)} models · filtered Collection · ${groups.length} groups`);
    const dims=[['category',L('Klasman','Classification')],['mag','MAG'],['magCategory',L('MAG · Klasman','MAG · Classification')]];
    $('[data-pl-toolbar]').innerHTML=`<span class="plCap">${esc(L('Kırılım','Breakdown'))}</span><div class="cpaSeg" role="group" aria-label="${esc(L('Kırılım','Breakdown'))}">${dims.map(([k,l])=>`<button type="button" data-pl-dim="${k}" class="${view.prefs.dimension===k?'is-on':''}" aria-pressed="${view.prefs.dimension===k}">${esc(l)}</button>`).join('')}</div>
      <label class="plField"><span class="plCap">${esc(L('Boşluk eşiği','Gap threshold'))}</span><select data-pl-gap>${GAP_OPTIONS.map(v=>`<option value="${v}"${v===view.prefs.gapPct?' selected':''}>${esc(L(`Medyanın %${v}'i`,`${v}% of median`))}</option>`).join('')}</select></label>
      <span class="cpaPlm tone-wait" title="${esc(L('Parametreli varsayım; ürün kararı bekliyor.','Parametrised assumption; awaiting product decision.'))}">${esc(L('Varsayım','Assumption'))}</span>
      ${ladder.otherCurrencyCount?`<span class="cpaPlm">${esc(L(`${ladder.otherCurrencyCount} model başka para biriminde (ayrı sayıldı)`,`${ladder.otherCurrencyCount} models in another currency (counted separately)`))}</span>`:''}
      ${ladder.missingPrice?`<span class="cpaPlm tone-off" title="${esc(view.ruleMissing?L(`${view.ruleMissing} modelde Supp. FOB var ama royalty/hologram kuralı çözülemedi.`,`${view.ruleMissing} models have a Supp. FOB but no resolvable royalty/hologram rule.`):'')}">${esc(L(`${ladder.missingPrice} model Final FOB yok`,`${ladder.missingPrice} models without Final FOB`))}</span>`:''}`;
    $('[data-pl-groups]').innerHTML=groups.length?groups.map(g=>`<button type="button" class="plGroup${g.key===view.groupKey?' is-on':''}" data-pl-group="${esc(g.key)}" aria-pressed="${g.key===view.groupKey}"><span class="plGroupName">${esc(g.label)}</span><span class="plGroupMeta"><small>${count(g.stats.count)}${g.missingPrice?`+${count(g.missingPrice)}`:''}</small><small>${esc(money(g.stats.median))}</small>${g.outliers.length?`<small class="plTone-bad">${count(g.outliers.length)}▲</small>`:''}${g.gaps.length?`<small class="plTone-warn">${count(g.gaps.length)}↔</small>`:''}</span></button>`).join(''):`<p class="cpaEmpty">${esc(L('Model yok.','No models.'))}</p>`;
    const detail=$('[data-pl-detail]');
    if(!group){detail.innerHTML=`<p class="cpaEmpty">${esc(L('Filtrelenmiş Koleksiyon’da model yok.','There are no models in the filtered Collection.'))}</p>`;return;}
    const entry=view.ly.get(group.key),cmp=entry&&entry.state==='done'?engine().compareLy(group,{points:entry.points,coverage:entry.coverage}):null;
    const body=group.stats.count?`${kpis(group)}<div class="plChartWrap">${chartSvg(group,cmp&&cmp.ly?cmp:null,view.selection)}<p class="plLegend"><span class="plKey plKey--cy"></span>${esc(L('Bu sezon','This season'))} <span class="plKey plKey--ly"></span>LY <span class="plKey plKey--band"></span>P25–P75 <span class="plKey plKey--gap"></span>${esc(L('Boşluk','Gap'))} <span class="plKey plKey--out"></span>${esc(L('Bant dışı','Outside band'))}</p></div>${clusterList(group)}`:`<div class="plNoSource"><b>${esc(L(`${BASE_CURRENCY} Final FOB yok`,`No ${BASE_CURRENCY} Final FOB`))}</b><small>${esc(L('Bu gruptaki modellerin kıyaslanabilir fiyatı yok; 0 olarak sayılmadı.','Models in this group have no comparable price; they were not counted as 0.'))}</small></div>`;
    detail.innerHTML=`<h3 class="plTitle">${esc(group.label)}</h3>${body}${group.otherCurrency.length?`<p class="plNote">${esc(L('Diğer para birimleri (merdivene katılmadı): ','Other currencies (not in the ladder): ')+group.otherCurrency.map(o=>`${o.currency} ${o.count}`).join(', '))}</p>`:''}<div class="plLy"><h4 class="plListTitle">${esc(L('Geçen sezon kıyası','Last-season comparison'))}</h4>${lyBlock(view,group)}</div><div class="plList" data-pl-list>${group.stats.count?modelList(view,group,cmp):''}</div>${assumptions(view)}`;
    if(!entry&&group.stats.count)requestLy(view,group);
  }

  function requestLy(view,group){
    view.ly.set(group.key,{state:'loading'});
    loadLy(view,group).then(result=>{view.ly.set(group.key,result);},error=>{view.ly.set(group.key,{state:'no-source',reason:error&&error.message||L('LY yüklenemedi.','Could not load LY.')});})
      .finally(()=>{if(active===view&&view.groupKey===group.key)render(view);});
  }

  function rebuild(view){
    view.ladder=engine().buildLadder(view.models,{dimension:view.prefs.dimension,gapPct:view.prefs.gapPct,baseCurrency:BASE_CURRENCY});
    view.ly=new Map();view.selection=null;
  }

  /* Satıra git: panel kapanır, satırın sayfası açılır ve satır görünür kılınır.
     Sabitlenmiş (pinned) satırlar her sayfadadır; hesaplanan sayfada bulunamazsa
     komşu sayfa bir kez denenir, yine yoksa satırın fiyat çekmecesi açılır. */
  function revealRow(id,deps){
    const findRow=()=>{const el=document.querySelector(`#kolTable [data-id="${CSS.escape(id)}"], #kolTable [data-kol-drawer="${CSS.escape(id)}"]`);return el&&el.closest('tr');};
    const flash=tr=>{tr.scrollIntoView({block:'center',inline:'nearest'});tr.classList.add('plLocated');setTimeout(()=>tr.classList.remove('plLocated'),2400);};
    let tr=findRow();if(tr){flash(tr);return;}
    const list=deps.presentationRows(),index=list.findIndex(row=>String(row.id)===id);
    const bar=document.querySelector('#kolTableToolbar .tableRangeBar')||document.querySelector('.tableRangeBar');
    const size=bar?.querySelector('[data-range-size]')?.value,input=bar?.querySelector('[data-range-page]');
    if(index>=0&&input&&size&&size!=='all'){
      const page=Math.floor(index/Number(size));
      for(const candidate of [page,page-1,page+1]){
        if(candidate<0||candidate+1>Number(input.max||1))continue;
        input.value=String(candidate+1);input.dispatchEvent(new Event('change',{bubbles:true}));
        tr=findRow();if(tr){flash(tr);return;}
      }
    }
    const row=deps.rowById(id);
    if(row&&global.BLCollectionPriceDrawer?.open)global.BLCollectionPriceDrawer.open(row);
    else global.showToast?.(L('Satır mevcut filtrede bulunamadı.','The row was not found in the current filter.'));
  }

  function open(options={}){
    if(!engine())throw new Error('BLCollectionPriceLadderEngine');
    active?.close?.();
    const deps=options.deps||{};
    const rows=Array.isArray(options.rows)?options.rows:[];
    const started=performance.now();
    const prep=prepare(rows,deps);
    const view={...prep,prefs:loadPrefs(),ly:new Map(),selection:null,groupKey:'',overlay:null,close:null};
    rebuild(view);
    const overlay=document.createElement('div');
    overlay.className='cpaModalOverlay plOverlay';
    const titleId='plTitle'+Date.now().toString(36);
    overlay.innerHTML=`<div class="cpaModal plModal" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
      <header><div><b id="${titleId}">${esc(L('Fiyat Merdiveni','Price Ladder'))}</b><small data-pl-sub></small></div><button type="button" data-pl-close aria-label="${esc(L('Kapat','Close'))}">×</button></header>
      <div class="plToolbar" data-pl-toolbar></div>
      <div class="plBody"><nav class="plGroups" data-pl-groups aria-label="${esc(L('Gruplar','Groups'))}"></nav><section class="plDetail" data-pl-detail aria-live="polite"></section></div>
      <footer><button type="button" class="cpaBtn ghost" data-pl-close>${esc(L('Kapat','Close'))}</button></footer></div>`;
    view.overlay=overlay;
    let releaseKeyboard=()=>{};
    view.close=()=>{releaseKeyboard();overlay.remove();if(active===view)active=null;try{options.trigger?.focus?.();}catch(_){/* tetikleyici kaybolmuş olabilir */}};
    overlay.addEventListener('click',event=>{
      const t=event.target;
      if(t===overlay||t.closest('[data-pl-close]')){view.close();return;}
      const dimBtn=t.closest('[data-pl-dim]');if(dimBtn){view.prefs.dimension=dimBtn.dataset.plDim;savePrefs(view.prefs);rebuild(view);render(view);return;}
      const groupBtn=t.closest('[data-pl-group]');if(groupBtn){view.groupKey=groupBtn.dataset.plGroup;view.selection=null;render(view);if(global.BLMotionPlus?.enabled?.())global.BLMotionPlus.play('card',overlay.querySelector('[data-pl-detail]'));return;}
      const point=t.closest('[data-pl-point]');if(point){const [row,index]=point.dataset.plPoint.split(':');view.selection={kind:'point',row,index:Number(index)};render(view);overlay.querySelector('[data-pl-list]')?.scrollIntoView({block:'nearest'});return;}
      const cluster=t.closest('[data-pl-cluster]');if(cluster){view.selection={kind:'cluster',index:Number(cluster.dataset.plCluster)};render(view);return;}
      if(t.closest('[data-pl-outliers]')){view.selection={kind:'outliers'};render(view);return;}
      const go=t.closest('[data-pl-goto]');if(go){const id=go.dataset.plGoto;view.close();revealRow(id,deps);}
    });
    overlay.addEventListener('keydown',event=>{
      if((event.key==='Enter'||event.key===' ')&&event.target.closest?.('[data-pl-point]')){event.preventDefault();event.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));}
    });
    overlay.addEventListener('change',event=>{
      if(event.target.matches('[data-pl-gap]')){view.prefs.gapPct=Number(event.target.value);savePrefs(view.prefs);const key=view.groupKey,ly=view.ly;rebuild(view);view.ly=ly;view.groupKey=key;render(view);}
    });
    document.body.appendChild(overlay);
    releaseKeyboard=global.BLUI?.bindDialogKeyboard?.(overlay,{onEscape:view.close})||(()=>{});
    active=view;
    render(view);
    view.openMs=performance.now()-started;
    overlay.dataset.openMs=view.openMs.toFixed(1);
    if(global.BLMotionPlus?.enabled?.())global.BLMotionPlus.play('overlay',overlay.querySelector('.plModal'));
    overlay.querySelector('[data-pl-close]')?.focus();
    return view;
  }

  global.BLCollectionPriceLadder={open,isOpen:()=>Boolean(active)};
})(window);
