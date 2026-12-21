(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.BLLflCalculationEngine=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const DEFAULT_BREAKDOWN=Object.freeze(['mag','mmyg','classification']);
  const normalizeCountry=value=>String(value==null?'':value).trim().toLocaleUpperCase('tr-TR').replace(/İ/g,'I').replace(/Ş/g,'S').replace(/Ç/g,'C').replace(/Ö/g,'O').replace(/Ü/g,'U').replace(/Ğ/g,'G').replace(/\s+/g,' ');
  // Saf fonksiyon: aynı az sayıdaki ülke metni her satırda yeniden normalleştiriliyordu
  // (currencyForRow; 30k satırda ~50 ms). Yalnız kısa metinler, sınırlı sayıda tutulur.
  const COUNTRY_KEY_CACHE=new Map();
  const countryKey=value=>{
    if(typeof value!=='string'||value.length>160)return normalizeCountry(value);
    let hit=COUNTRY_KEY_CACHE.get(value);
    if(hit===undefined){if(COUNTRY_KEY_CACHE.size>=2048)COUNTRY_KEY_CACHE.clear();hit=normalizeCountry(value);COUNTRY_KEY_CACHE.set(value,hit);}
    return hit;
  };
  const isTurkeyCountry=value=>['TURKIYE','TURKEY','TR'].includes(countryKey(value));
  const currencyForRow=row=>isTurkeyCountry(row&&row.country)?'TRY':'USD';
  /* KIYAS ALANI KATALOĞU — LFL'in hangi birim değeri kıyasladığı tek yerde tanımlanır.
     source:'row'  → LFL (ASAS) satırının kendi alanı; para birimi satırın ülkesinden gelir.
     source:'cost' → Fiyat Maliyet Kontrol (FOB Sonrası) verisinden sipariş × renk ile eşlenir;
                     değerler USD'dir, satırın ülkesinden bağımsız USD kovasına girer.
     mode:'ratio'      → değişim % = (güncel/kıyas − 1)×100; geçerli değer > 0.
     mode:'difference' → oran alanları (gümrük/navlun/ek maliyet): değişim = güncel − kıyas
                     (aynı birimde fark); oranın yüzdesel değişimi yanıltıcı olurdu. Geçerli değer ≥ 0. */
  const METRICS=Object.freeze([
    {key:'fob',group:'standard',source:'row',mode:'ratio',tr:'FOB',en:'FOB'},
    {key:'supplierFob',group:'custom',source:'row',mode:'ratio',tr:'Supp FOB',en:'Supp FOB'},
    {key:'landedActual',group:'custom',source:'cost',mode:'ratio',currency:'USD',tr:'Landed USD',en:'Landed USD'},
    {key:'landedForecast',group:'custom',source:'cost',mode:'ratio',currency:'USD',tr:'Landed öngörü USD',en:'Forecast landed USD'},
    {key:'postFob',group:'custom',source:'cost',mode:'ratio',currency:'USD',tr:'FOB sonrası USD (Landed − FOB)',en:'Post-FOB USD (Landed − FOB)'},
    {key:'integralLast',group:'custom',source:'cost',mode:'ratio',currency:'USD',tr:'Integral son USD',en:'Integral final USD'},
    {key:'customsRate',group:'custom',source:'cost',mode:'difference',currency:'USD',tr:'Gümrük oranı',en:'Customs rate'},
    {key:'freightRate',group:'custom',source:'cost',mode:'difference',currency:'USD',tr:'Navlun oranı',en:'Freight rate'},
    {key:'extraRate',group:'custom',source:'cost',mode:'difference',currency:'USD',tr:'Ek maliyet oranı',en:'Extra cost rate'},
  ].map(Object.freeze));
  const DEFAULT_METRIC='fob';
  const METRIC_BY_KEY=new Map(METRICS.map(item=>[item.key,item]));
  const metricDef=key=>METRIC_BY_KEY.get(key)||METRICS[0];
  const normalizeMetric=key=>metricDef(key).key;
  const finite=value=>{if(value==null||value==='')return null;const n=Number(value);return Number.isFinite(n)?n:null;};
  const COST_KEYS=Object.freeze(['landedActual','landedForecast','integralLast','customsRate','freightRate','extraRate']);
  // Sipariş kodu yalnız rakamlarıyla eşlenir (FOB Sonrası ↔ ASAS zenginleştirmesiyle aynı kural).
  const orderMatchKey=value=>String(value==null?'':value).replace(/\D+/g,'');
  const colourMatchKey=value=>{const text=String(value==null?'':value).toUpperCase().replace(/[^A-Z0-9]+/g,'');return /^\d+$/.test(text)?text.replace(/^0+(?=\d)/,''):text;};
  /* FOB Sonrası satırlarından (sipariş × renk [× satış ülkesi]) sipariş × renk düzeyinde adet
     ağırlıklı birim değer dizini. Satırlara dokunmaz; aynı girdi aynı dizini üretir. */
  function buildCostIndex(rows){
    const byKey=new Map(),byOrder=new Map();
    const blank=()=>{const out={colours:new Set()};COST_KEYS.concat('postFob').forEach(key=>{out[key]={sum:0,weight:0};});return out;};
    const add=(agg,row,q)=>{
      COST_KEYS.forEach(key=>{const v=finite(row[key]);if(v==null)return;agg[key].sum+=q*v;agg[key].weight+=q;});
      const landed=finite(row.landedActual),fob=finite(row.fob);if(landed!=null&&fob!=null&&fob>0){agg.postFob.sum+=q*(landed-fob);agg.postFob.weight+=q;}
    };
    for(const row of Array.isArray(rows)?rows:[]){
      if(!row||typeof row!=='object')continue;const order=orderMatchKey(row.order);if(!order)continue;
      const q=finite(row.qty),weight=q!=null&&q>0?q:0;if(!weight)continue;
      const colour=colourMatchKey(row.colour),key=`${order}|${colour}`;
      let item=byKey.get(key);if(!item)byKey.set(key,item=blank());add(item,row,weight);
      let orderItem=byOrder.get(order);if(!orderItem)byOrder.set(order,orderItem=blank());add(orderItem,row,weight);orderItem.colours.add(colour);
    }
    const finalize=agg=>{const out={};COST_KEYS.concat('postFob').forEach(key=>{out[key]=agg[key].weight?agg[key].sum/agg[key].weight:null;});return out;};
    const values=new Map(),orderValues=new Map();
    byKey.forEach((agg,key)=>values.set(key,finalize(agg)));
    // Renk kodu eşleşmezse yalnız tek renkli siparişte sipariş düzeyine düşülür;
    // çok renkli siparişte başka rengin maliyeti asla ödünç alınmaz.
    byOrder.forEach((agg,order)=>{if(agg.colours.size===1)orderValues.set(order,finalize(agg));});
    return {size:values.size,lookup(row){
      const order=orderMatchKey(row&&row.orderCode);if(!order)return null;
      return values.get(`${order}|${colourMatchKey(row&&row.colourCode)}`)||orderValues.get(order)||null;
    }};
  }
  /* Siparişler paketi zaten sipariş × renk düzeyinde ağırlıklandırılmıştır.
     Özellikle postFob yalnız iki fiyatı da olan satırlardan hesaplanır.
     LFL için gereken sütunları al, paketin geri kalanını bellekte tutma. */
  function buildOrdersCostIndex(pack,view){
    if(!view.isPack(pack)||pack.values.length!==pack.keys.length*pack.fields.length)return null;
    const width=pack.fields.length,qty=pack.fields.indexOf('qty');
    const columns=METRICS.filter(m=>m.source==='cost').map(m=>[m.key,pack.fields.indexOf(m.key)]);
    if(qty<0||columns.some(([,offset])=>offset<0))return null;
    const values=new Map();
    pack.keys.forEach((key,i)=>{
      const base=i*width;
      if(!(pack.values[base+qty]>0))return;
      const item={};
      for(const [name,offset] of columns)item[name]=pack.values[base+offset];
      values.set(key,item);
    });
    return {size:values.size,lookup:row=>values.get(view.lineKey(row.orderCode,row.colourCode))||null};
  }
  /* Seçili kıyas alanının satırdaki birim değeri (null = bu satırda değer yok). */
  function metricValue(row,key,costIndex){
    const metric=metricDef(key);if(!row||typeof row!=='object')return null;
    if(metric.key==='fob')return finite(row.fob);
    // İş kuralı Supp FOB'u (CP/Backlog ile aynı: override > kural > DTR'de FOB; /api/lfl/supplier-fob)
    // önce gelir; yoksa kaynakta Supp FOB sütunu varsa o değer kullanılır.
    if(metric.key==='supplierFob'){const system=finite(row.systemSupplierFob);if(system!=null&&system>0)return system;return row.fobIsSupplier?finite(row.fob):finite(row.supplierFob);}
    if(metric.source==='cost'&&!row.isTrial){const found=costIndex&&typeof costIndex.lookup==='function'?costIndex.lookup(row):null;return found?finite(found[metric.key]):null;}
    return null;
  }
  /* Excel ROUND / hücre gösterimiyle aynı yuvarlama: Excel değeri 15 anlamlı haneyle tutar ve
     yarım değeri sıfırdan uzağa yuvarlar. Intl biçimlendiricisi ikili değerin kendisine baktığı için
     hesapla üretilmiş 1,0049999… değerini 1,00 gösterir; Excel aynı hücrede 1,01 gösterir.
     Yalnız gösterim içindir; hesap tam değerle yapılır (ürün sahibi kararı 2026-12-15). */
  function excelRound(value,decimals=2){
    if(value==null||value==='')return null;const n=Number(value);if(!Number.isFinite(n))return null;
    const d=Math.max(0,Math.min(12,Math.trunc(Number(decimals))||0)),stored=Number(n.toPrecision(15));
    if(stored===0)return 0;
    // Ondalık kaydırma metin üzerinde yapılır; ×10^d çarpımı yeni ikili hata üretirdi.
    const [mantissa,exponent]=Math.abs(stored).toExponential().split('e');
    const rounded=Number(`${Math.round(Number(`${mantissa}e${Number(exponent)+d}`))}e-${d}`);
    return stored<0&&rounded!==0?-rounded:rounded;
  }
  const metricValueValid=(key,value)=>value!=null&&(metricDef(key).mode==='difference'?value>=0:value>0);
  const metricCurrency=(key,row)=>metricDef(key).currency||currencyForRow(row);
  const changeBetween=(c,r,mode)=>mode==='difference'?c-r:(c-r)/r*100;
  const pairUsable=(c,r,mode)=>mode==='difference'?c!=null&&r!=null:c>0&&r>0;
  function summary(rows,helpers){
    const {rowMeta,dtrTypeForRow}=helpers;
    const byCurrency={},orders=new Set(),models=new Set(),orderTypes=new Map();let validRows=0,totalQty=0;
    for(const row of rows||[]){
      const meta=rowMeta(row);if(!meta.valid)continue;validRows++;totalQty+=meta.quantity;
      let bucket=byCurrency[meta.currency];if(!bucket)bucket=byCurrency[meta.currency]={currency:meta.currency,avg:null,qty:0,weighted:0,orders:0,_orders:new Set()};
      bucket.qty+=meta.quantity;bucket.weighted+=meta.quantity*meta.fob;if(meta.order)bucket._orders.add(meta.order);
      if(meta.order){orders.add(meta.order);const type=dtrTypeForRow(row),previous=orderTypes.get(meta.order);orderTypes.set(meta.order,previous==='NON-DTR'||type==='NON-DTR'?'NON-DTR':'DTR');}
      if(meta.model)models.add(meta.model);
    }
    Object.values(byCurrency).forEach(bucket=>{bucket.avg=bucket.qty>0?bucket.weighted/bucket.qty:null;bucket.orders=bucket._orders.size;delete bucket._orders;});
    const currencies=Object.keys(byCurrency);let dtr=0,nonDtr=0;orderTypes.forEach(type=>{if(type==='NON-DTR')nonDtr++;else dtr++;});
    return {avg:currencies.length===1?byCurrency[currencies[0]].avg:null,qty:totalQty,orders:orders.size,models:models.size,rows:validRows,byCurrency,currencies,dtrOrders:{dtr,nonDtr,unknown:0},hasDtrBreakdown:orders.size>0};
  }
  function metricBetween(current,reference,type='change',mode='ratio'){
    if(!current||!reference)return null;let weighted=0,totalQty=0;
    for(const currency of ['TRY','USD']){
      const c=current.byCurrency[currency],r=reference.byCurrency[currency];if(!c||!r||!pairUsable(c.avg,r.avg,mode)||!(c.qty>0))continue;
      const change=changeBetween(c.avg,r.avg,mode),value=type==='improvement'?-change:change;weighted+=value*c.qty;totalQty+=c.qty;
    }
    return totalQty?weighted/totalQty:null;
  }
  function comparablePeriodRows(currentRows,referenceRows,groupBy=[],helpers){
    const {rowMeta,groupValue}=helpers;
    const dims=Array.isArray(groupBy)?groupBy.filter(Boolean):[],cells=new Map();
    // Anahtar satır başına bir kez hesaplanır; aynı geçişte kırılım/para birimi toplamları
    // (ağırlıklı ortalama ve Fisher için) biriktirilir, ek satır taraması gerekmez.
    const keyed=(rows,side)=>(rows||[]).map(row=>{
      const meta=rowMeta(row);if(!meta.valid)return '';
      const group=dims.length?groupValue(row,dims):'__all__';if(!group)return '';
      const key=`${group}\u0001${meta.currency}`;let cell=cells.get(key);
      if(!cell)cells.set(key,cell={currency:meta.currency,cq:0,cw:0,rq:0,rw:0});
      if(side==='current'){cell.cq+=meta.quantity;cell.cw+=meta.quantity*meta.fob;}else{cell.rq+=meta.quantity;cell.rw+=meta.quantity*meta.fob;}
      return key;
    });
    const currentKeys=keyed(currentRows,'current'),referenceKeys=keyed(referenceRows,'reference');
    const referenceSet=new Set(referenceKeys.filter(Boolean)),sharedKeys=new Set(currentKeys.filter(key=>key&&referenceSet.has(key)));
    return {
      currentRows:(currentRows||[]).filter((row,index)=>sharedKeys.has(currentKeys[index])),
      referenceRows:(referenceRows||[]).filter((row,index)=>sharedKeys.has(referenceKeys[index])),
      sharedKeys,
      cells:[...sharedKeys].map(key=>cells.get(key)),
    };
  }
  /* Ortak çiftlerin toplamlarından iki LFL yöntemini birlikte üretir.
     weighted: metricBetween(summary(ortak güncel), summary(ortak kıyas)) ile aynı sonuç.
     fisher: fisherDetail ile aynı sonuç. */
  function comparableChanges(comparable,mode='ratio'){
    const buckets=new Map(),totals={};
    for(const cell of (comparable&&comparable.cells)||[]){
      let list=buckets.get(cell.currency);if(!list)buckets.set(cell.currency,list=[]);list.push(cell);
      const t=totals[cell.currency]||(totals[cell.currency]={cq:0,cw:0,rq:0,rw:0});t.cq+=cell.cq;t.cw+=cell.cw;t.rq+=cell.rq;t.rw+=cell.rw;
    }
    let weightedSum=0,weightedQty=0;
    for(const currency of ['TRY','USD']){
      const t=totals[currency];if(!t||!(t.cq>0)||!(t.rq>0))continue;const c=t.cw/t.cq,r=t.rw/t.rq;if(!pairUsable(c,r,mode))continue;
      weightedSum+=changeBetween(c,r,mode)*t.cq;weightedQty+=t.cq;
    }
    return {weighted:weightedQty?weightedSum/weightedQty:null,fisher:fisherFinalize(buckets,mode).change};
  }
  /* Fisher LFL: ortak kırılım/para birimi çiftlerinde karma etkisinden arındırılmış
     fiyat değişimi. Paasche (güncel adet karması) ve Laspeyres (kıyas adet karması)
     endekslerinin geometrik ortalamasıdır. Para birimleri, ağırlıklı yöntemdeki gibi
     güncel karşılaştırılabilir adetle birleştirilir.
     mode:'difference' (oran alanları): endeks yerine fark kullanılır; güncel karmalı
     Σq1(p1−p0)/Σq1 ile kıyas karmalı Σq0(p1−p0)/Σq0 farklarının aritmetik ortalaması
     (Bennet göstergesi) — Fisher'in fark ölçeğindeki karma-nötr karşılığı. */
  function fisherFinalize(buckets,mode='ratio'){
    const byCurrency={};let weighted=0,totalQty=0;
    for(const currency of ['TRY','USD']){
      const cells=buckets.get(currency);if(!cells)continue;
      let p1q1=0,p0q1=0,p1q0=0,p0q0=0,qty=0,refQty=0;
      cells.forEach(cell=>{
        if(!(cell.cq>0)||!(cell.rq>0))return;const p1=cell.cw/cell.cq,p0=cell.rw/cell.rq;if(!pairUsable(p1,p0,mode))return;
        p1q1+=p1*cell.cq;p0q1+=p0*cell.cq;p1q0+=p1*cell.rq;p0q0+=p0*cell.rq;qty+=cell.cq;refQty+=cell.rq;
      });
      if(mode==='difference'){
        if(!(qty>0)||!(refQty>0))continue;
        const paasche=(p1q1-p0q1)/qty,laspeyres=(p1q0-p0q0)/refQty;
        byCurrency[currency]={paasche,laspeyres,change:(paasche+laspeyres)/2,qty};
        weighted+=byCurrency[currency].change*qty;totalQty+=qty;continue;
      }
      if(!(qty>0)||!(p0q1>0)||!(p0q0>0))continue;
      const paasche=p1q1/p0q1,laspeyres=p1q0/p0q0,fisher=Math.sqrt(paasche*laspeyres);
      byCurrency[currency]={paasche:(paasche-1)*100,laspeyres:(laspeyres-1)*100,change:(fisher-1)*100,qty};
      weighted+=byCurrency[currency].change*qty;totalQty+=qty;
    }
    return {change:totalQty?weighted/totalQty:null,byCurrency};
  }
  function fisherDetail(currentRows,referenceRows,groupBy=[],helpers,mode='ratio'){
    const {rowMeta,groupValue}=helpers;
    const dims=Array.isArray(groupBy)?groupBy.filter(Boolean):[],buckets=new Map();
    const collect=(rows,side)=>{for(const row of rows||[]){
      const meta=rowMeta(row);if(!meta.valid)continue;
      const group=dims.length?groupValue(row,dims):'__all__';if(!group)continue;
      let byGroup=buckets.get(meta.currency);if(!byGroup)buckets.set(meta.currency,byGroup=new Map());
      let cell=byGroup.get(group);if(!cell)byGroup.set(group,cell={cq:0,cw:0,rq:0,rw:0});
      if(side==='current'){cell.cq+=meta.quantity;cell.cw+=meta.quantity*meta.fob;}else{cell.rq+=meta.quantity;cell.rw+=meta.quantity*meta.fob;}
    }};
    collect(currentRows,'current');collect(referenceRows,'reference');
    return fisherFinalize(buckets,mode);
  }
  /* Satırlara yeniden dokunmadan, kırılım başına hazır summary() çiftlerinden
     (ör. LFL grup tablosu) aynı Fisher sonucunu üretir. */
  function fisherDetailFromSummaries(pairs,mode='ratio'){
    const buckets=new Map();
    for(const pair of pairs||[]){
      const current=pair&&pair.current,reference=pair&&pair.reference;if(!current||!reference)continue;
      for(const currency of ['TRY','USD']){
        const c=current.byCurrency&&current.byCurrency[currency],r=reference.byCurrency&&reference.byCurrency[currency];if(!c||!r)continue;
        let cells=buckets.get(currency);if(!cells)buckets.set(currency,cells=[]);
        cells.push({cq:c.qty,cw:c.weighted,rq:r.qty,rw:r.weighted});
      }
    }
    return fisherFinalize(buckets,mode);
  }
  function fisherChange(currentRows,referenceRows,groupBy=[],helpers,type='change',mode='ratio'){
    const change=fisherDetail(currentRows,referenceRows,groupBy,helpers,mode).change;
    return change==null?null:type==='improvement'?-change:change;
  }
  function aiKnowledge(lang){
    return [lang==='en'
      ? 'LFL = Like-for-Like. Buyer Log compares quantity-weighted FOB between a current and reference period, only for breakdown/currency pairs present in both periods. This is a price comparison, not retail sales growth. Use the deterministic LFL query; do not ask the user to define LFL.'
      : 'LFL = Like-for-Like. Buyer Log güncel ve kıyas dönemlerinin adet ağırlıklı FOB fiyatını, yalnız her iki dönemde de bulunan kırılım/para birimi çiftlerinde karşılaştırır. Satış büyümesi analizi değildir. Deterministik LFL sorgusunu kullan; kullanıcıdan LFL tanımı isteme.',
      'Default breakdown: '+DEFAULT_BREAKDOWN.join(' + '),
      lang==='en'?'Valid rows: FOB > 0 and quantity > 0. Turkey uses TRY, other countries USD; currencies are never averaged together. Change = (current/reference - 1)*100; improvement has the opposite sign. The overall change is Fisher LFL by default (geometric mean of current-mix and reference-mix price indices over shared pairs, so product-mix shifts do not flip the sign); the weighted average (each period with its own quantity mix) is reported as well. Currency changes are combined by current comparable quantity. Default periods: latest season versus previous season with the same prefix, using Buyer Log season rules. Missing comparison season requires clarification; never compare the same season to itself.'
        :'Geçerli kayıt: FOB > 0 ve adet > 0. Türkiye TRY, diğer ülkeler USD; para birimleri birlikte ortalanmaz. Değişim = (güncel/kıyas - 1)*100; iyileşme ters işaretlidir. Genel değişim varsayılan olarak Fisher LFL ile hesaplanır (ortak çiftlerde güncel ve kıyas adet karmalı fiyat endekslerinin geometrik ortalaması; ürün karması kayması işareti çeviremez); her dönemin kendi adet karmasıyla ağırlıklı ortalama da raporlanır. Para birimi değişimleri güncel karşılaştırılabilir adetle birleştirilir. Varsayılan dönem: Buyer Log sezon kurallarına göre son sezon ve aynı önekli önceki sezon. Kıyas sezonu yoksa dönem sorulur; aynı sezon kendisiyle karşılaştırılmaz.'
    ].join('\n');
  }
  return {DEFAULT_BREAKDOWN,METRICS,DEFAULT_METRIC,metricDef,normalizeMetric,buildCostIndex,buildOrdersCostIndex,metricValue,metricValueValid,excelRound,metricCurrency,countryKey,isTurkeyCountry,currencyForRow,summary,metricBetween,comparablePeriodRows,comparableChanges,fisherDetail,fisherDetailFromSummaries,fisherChange,aiKnowledge};
});
