(function(root,factory){
  'use strict';
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BLPostFobOrders=api;
})(typeof window!=='undefined'?window:globalThis,function(){
  'use strict';

  /*
   * SİPARİŞLER · FOB SONRASI GERÇEKLEŞEN — görünüm katmanı
   * ------------------------------------------------------
   * Veri Buyer Log yenilemesiyle (ASAS → IAS → FOB sonrası küp) gelir ve
   * kullanıcı başına ayrı, sütunsal bir pakette durur
   * (server/lib/postfob-orders-store.js). Ekran önbelleğindeki Siparişler
   * satırlarına GÖMÜLMEZ: paket yalnız bir FOB sonrası sütunu görünürken
   * okunur ve `attach` ile satıra `PF <metrik>` alanları olarak eklenir —
   * okuma modeli işçisinde (filtre/sıralama/alt ortalama) ve tarayıcıda (tam
   * satırlar) AYNI fonksiyonla. Hesap kuralı tek yerdedir:
   * public/postfob-analysis.js summarize.
   *
   *  · Değerler küpte daima USD'dir; Türkiye satırında da ₺ gösterilmez.
   *  · Öngörü sapması yüzde puan olarak saklanır (+3,2 = %3,2).
   *  · Alt satır ağırlıklı ortalaması Genel Bakış widget'ıyla aynı oranı verir:
   *    her sütun kendi ağırlık alanıyla (ör. Σ adet×öngörü) ağırlıklanır.
   */

  const GROUP='FOB Sonrası · Gerçekleşen'; // i18n-ignore — sütun grubu kimliği; TR/EN adı GROUP_LABEL
  const GROUP_LABEL=Object.freeze({tr:'FOB Sonrası · Gerçekleşen',en:'Post-FOB · Actual'});
  const PREFIX='PF ';
  const CATALOG='FiyatMaliyetKontrolRapor'; // i18n-ignore — küp adı
  const MEASURE=Object.freeze({
    qty:'[NetSipariş Miktarı]', // i18n-ignore — küp ölçü adı
    fob:'[FOB_USD_]',
    landedActual:'[TR Antrepo Landed Gerceklesen USD]', // i18n-ignore — küp ölçü adı
    landedForecast:'[TR Antrepo Landed Ongoru USD]', // i18n-ignore — küp ölçü adı
    integralFirst:'[Integral Ilk Maliyet USD]', // i18n-ignore — küp ölçü adı
    integralLast:'[Integral Son Maliyet USD]', // i18n-ignore — küp ölçü adı
    financeCost:'[Finans Maliyeti USD]', // i18n-ignore — küp ölçü adı
    advanceCost:'[Avans Maliyeti USD]', // i18n-ignore — küp ölçü adı
    customsRate:'[Gümrük Oran]', // i18n-ignore — küp ölçü adı
    freightRate:'[Navlun Oran]', // i18n-ignore — küp ölçü adı
    extraRate:'[EkMaliyet Oran]', // i18n-ignore — küp ölçü adı
    tpMultiplier:'[TP-Carpan]', // i18n-ignore — küp ölçü adı
  });

  /* kind: usd | ratio | pct | rate | qty. weight: alt satır ağırlıklı ortalamasının
     satırdaki ağırlık alanı. core: Siparişler'in yerleşik üç sütunu (ürün sahibi
     kararı 2026-12-09; Odak/Genişletilmiş'e girmez). Diğer metrikler yerleşik
     sütun DEĞİLDİR: kullanıcı Sütun Ekle → Veri Tabanından Sütun Ekle penceresinde
     "FOB Sonrası · Gerçekleşen" kaynağından ekler (extras); değerleri aynı paketten
     gelir. Sıra Alanlar listesindeki sıradır. */
  const METRICS=Object.freeze([
    {metric:'landedActual',tr:'Landed Gerçekleşen',en:'Landed Actual',kind:'usd',weight:'PF qty',core:true},
    {metric:'postFob',tr:'FOB Sonrası Maliyet',en:'Post-FOB Cost',kind:'usd',weight:'_pfWPostFob',signed:true},
    {metric:'landedToFob',tr:'Landed / FOB',en:'Landed / FOB',kind:'ratio',weight:'_pfWFob',core:true},
    {metric:'forecastGap',tr:'Öngörü Sapması',en:'Forecast Variance',kind:'pct',weight:'_pfWForecast',signed:true,core:true},
    {metric:'landedForecast',tr:'Landed Öngörü',en:'Landed Forecast',kind:'usd',weight:'PF qty'},
    {metric:'fob',tr:'FOB (Küp)',en:'FOB (Cube)',kind:'usd',weight:'PF qty'},
    {metric:'qty',tr:'Küp Adedi',en:'Cube Quantity',kind:'qty'},
    {metric:'integralFirst',tr:'Integral İlk Maliyet',en:'Integral Initial Cost',kind:'usd',weight:'PF qty'},
    {metric:'integralLast',tr:'Integral Son Maliyet',en:'Integral Final Cost',kind:'usd',weight:'PF qty'},
    {metric:'integralToFob',tr:'Integral / FOB',en:'Integral / FOB',kind:'ratio',weight:'_pfWIntegral'},
    {metric:'financeCost',tr:'Finans Maliyeti',en:'Finance Cost',kind:'usd',weight:'PF qty',signed:true},
    {metric:'advanceCost',tr:'Avans Maliyeti',en:'Advance Cost',kind:'usd',weight:'PF qty',signed:true},
    {metric:'customsRate',tr:'Gümrük Oranı',en:'Customs Rate',kind:'rate',weight:'PF qty',signed:true},
    {metric:'freightRate',tr:'Navlun Oranı',en:'Freight Rate',kind:'rate',weight:'PF qty',signed:true},
    {metric:'extraRate',tr:'Ek Maliyet Oranı',en:'Extra Cost Rate',kind:'rate',weight:'PF qty',signed:true},
    {metric:'tpMultiplier',tr:'TP Çarpanı',en:'TP Multiplier',kind:'rate',weight:'PF qty'},
  ].map(item=>Object.freeze({...item,k:PREFIX+item.metric})));
  const BY_KEY=new Map(METRICS.map(item=>[item.k,item]));
  const BY_METRIC=new Map(METRICS.map(item=>[item.metric,item]));
  /* Yüzde metriklerinin (Öngörü Sapması) aykırı sınırı satıra tek paylaşılan
     metin olarak yazılır: "alt|üst|Q1|Q3|n" (yüzde puanı). Sınır paketteki TÜM
     satırlardan hesaplanır (filtreden bağımsız; sunucu ve tarayıcıda aynı). */
  function bandField(item){return '_pfBand_'+item.metric;}
  function bandOf(item,row){
    const text=row&&row[bandField(item)];
    if(typeof text!=='string')return null;
    const [lower,upper,q1,q3,sample]=text.split('|').map(Number);
    return [lower,upper,q1,q3,sample].every(Number.isFinite)?{lower,upper,q1,q3,sample}:null;
  }
  function isAnomaly(item,row){
    const value=row?row[item.k]:null,band=item&&item.kind==='pct'?bandOf(item,row):null;
    return Boolean(band&&finite(value)&&(value<band.lower||value>band.upper));
  }
  const WIDTH={usd:9,ratio:8,pct:9,rate:8,qty:8};

  let refreshMeta=null,packFetchedAt=null;

  const isEn=lang=>lang==='en';
  const T=(lang,tr,en)=>isEn(lang)?en:tr;
  const escapeHtml=value=>String(value==null?'':value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  const formatters=new Map();
  function number(value,digits,lang){
    const key=(isEn(lang)?'en':'tr')+digits;
    let format=formatters.get(key);
    if(!format){format=new Intl.NumberFormat(isEn(lang)?'en-GB':'tr-TR',{minimumFractionDigits:digits,maximumFractionDigits:digits});formatters.set(key,format);}
    return format.format(value);
  }
  const finite=value=>typeof value==='number'&&Number.isFinite(value);
  /* Aykırı değer (anomali) kuralı — Tukey sınırı: Q1 − 1,5×IQR … Q3 + 1,5×IQR
     (doğrusal ara değerli çeyrekler). Eşik veriden gelir; elle seçilmiş sabit
     yanlış alarm üretmez. Küçük örnekte (< 8 değer) üretilmez. Genel Bakış
     FOB Sonrası widget'ı (postfob-analysis.js outlierBounds) aynı fonksiyonu
     kullanır: kural tek yerde. */
  const MIN_TUKEY_SAMPLE=8;
  function quantile(sorted,p){
    const index=(sorted.length-1)*p,low=Math.floor(index),high=Math.ceil(index);
    return sorted[low]+(sorted[high]-sorted[low])*(index-low);
  }
  function tukeyBounds(values){
    const sorted=(Array.isArray(values)?values:[]).filter(finite).sort((a,b)=>a-b);
    if(sorted.length<MIN_TUKEY_SAMPLE)return null;
    const q1=quantile(sorted,0.25),q3=quantile(sorted,0.75),iqr=q3-q1;
    return {q1,q3,median:quantile(sorted,0.5),upper:q3+1.5*iqr,lower:q1-1.5*iqr,sample:sorted.length};
  }

  function def(key){return BY_KEY.get(String(key||''))||null;}
  function isColumn(key){return BY_KEY.has(String(key||''));}
  function label(item,lang){return item?T(lang,item.tr,item.en):'';}

  /* Sunucu projeksiyonu bu alanları yalnız Genel Bakış + OAB.VIEW yetkisi olan
     kullanıcıya yazar (server.js postfobOrdersAllowed); sütunlar da yalnız ona
     görünür. OAB.VIEW yetkisi Genel Bakış alanını da açar (user-access.js). */
  function allowed(profile){
    const user=profile||(typeof window!=='undefined'?window.BL_USER_CONTEXT:null);
    return Boolean(user&&Array.isArray(user.capabilities)&&user.capabilities.includes('OAB.VIEW'));
  }

  // ORDERS_COLS girdileri: üç temel sütun + kullanıcının eklediği metrikler (extra: sütun
  // anahtarları). type 'num': sıralama/filtre okuma modelinde de desteklenir.
  function columns(extra){
    const chosen=new Set(Array.isArray(extra)?extra:[]);
    return METRICS.filter(item=>item.core||chosen.has(item.k)).map(item=>({k:item.k,label:item.tr,labelTr:item.tr,labelEn:item.en,type:'num',weight:WIDTH[item.kind]||8,
      group:GROUP,postfob:true,...(item.kind==='qty'?{qty:true}:{}),...(item.core?{}:{postfobExtra:true})}));
  }
  // Sütun Ekle penceresinde seçilebilen (yerleşik olmayan) metrikler.
  function extras(){return METRICS.filter(item=>!item.core);}

  function format(item,value,lang){
    if(!item||!finite(value))return '';
    if(item.kind==='usd')return (value<0?'−$':'$')+number(Math.abs(value),2,lang);
    if(item.kind==='ratio')return number(value,3,lang)+'×';
    if(item.kind==='pct'){const rounded=Math.abs(value)<0.05?0:value;return (rounded>0?'+':rounded<0?'−':'')+number(Math.abs(rounded),1,lang)+'%';}
    if(item.kind==='rate')return number(value,3,lang);
    if(item.kind==='qty')return number(value,0,lang);
    return String(value);
  }
  // Excel/kopya: görünen hassasiyet sayı biçimi olarak (değer ham sayı kalır).
  function excelFormat(item){
    if(!item)return '';
    if(item.kind==='usd')return '"$"#,##0.00';
    if(item.kind==='ratio'||item.kind==='rate')return '0.000';
    if(item.kind==='pct')return '+0.0;-0.0;0.0';
    return '#,##0';
  }

  // Satır durumu sunucuda yalnız "küpte yok" için yazılır; diğerleri alanlardan türetilir.
  function lineState(row){
    if(!row)return '';
    if(row._pfState==='missing')return 'missing';
    if(!finite(row[PREFIX+'qty']))return '';
    return finite(row[PREFIX+'landedActual'])?'matched':'pending';
  }
  function emptyReason(row,lang){
    const stateValue=lineState(row);
    if(stateValue==='missing')return T(lang,'Küpte bu sipariş + renk için satır yok.','The cube has no line for this order + colour.');
    if(stateValue==='pending')return T(lang,'Landed gerçekleşen henüz oluşmadı (ithalat maliyeti kesinleşmedi).','Actual landed is not available yet (import cost not finalised).');
    if(!stateValue)return T(lang,'FOB sonrası verisi yok: Buyer Log yenilemesinden sonra gelir.','No post-FOB data: it arrives with the Buyer Log refresh.');
    return T(lang,'Bu sipariş satırında hesaplanacak değer yok.','No value can be calculated for this order line.');
  }

  /* Hücre. Uzun açıklama hücreye yazılmaz (100k satır); ipucu üzerine
     gelince tablo._blPriceHoverFor → hoverLines ile o an üretilir. */
  function cellHtml(column,row,lang){
    const item=def(column&&column.k);
    if(!item)return '<td></td>';
    const value=row?row[item.k]:null;
    const text=format(item,value,lang);
    // Yalnız aykırı (Tukey sınırı dışı) yüzde değerleri kırmızı; diğerleri nötr (ürün sahibi, 2026-12-08).
    const tone=isAnomaly(item,row)?' pfAnomaly':'';
    const empty=text?'':' pfEmpty';
    return `<td class="num pfCell${tone}${empty}" data-bl-price-field="${escapeHtml(item.k)}">${text?escapeHtml(text):'<span class="pfDash" aria-hidden="true">—</span>'}</td>`;
  }

  /* ── Eşleme (sunucu + tarayıcı tek kopya) ──────────────────────────────
     Anahtar: sipariş kodu (yalnız rakamlar, baştaki sıfırsız) + renk kodu. */
  const clean=value=>String(value==null?'':value).trim();
  function orderKey(value){return clean(value).replace(/\D+/g,'').replace(/^0+(?=\d)/,'');}
  function colourKey(value){
    // ASAS renk kodlarının yaygın biçimi zaten büyük harfli ve boşluksuz.
    const code=clean(value);
    return /^[A-Z0-9]+$/.test(code)?code:code.toLocaleUpperCase('tr-TR').replace(/\s+/g,'');
  }
  function lineKey(order,colour){const o=orderKey(order),c=colourKey(colour);return o&&c?`${o}|${c}`:'';}
  // Öngörü sapması pakette kesirdir (0,14); satıra yüzde puanı yazılır (14), 3 ondalık.
  const PERCENT_DIGITS=Object.freeze({forecastGap:3});
  const ROW_WEIGHT_FIELDS=Object.freeze({wFob:'_pfWFob',wForecast:'_pfWForecast',wIntegral:'_pfWIntegral',wPostFob:'_pfWPostFob'});
  const round=(value,digits)=>{const f=10**digits;return Math.round(value*f)/f;};
  function isPack(pack){return Boolean(pack&&Array.isArray(pack.keys)&&Array.isArray(pack.values)&&Array.isArray(pack.fields));}
  /* Satırları yerinde zenginleştirir. Boş değer ve sıfır ağırlık yazılmaz;
     eşleşmeyen satıra yalnız `_pfState:'missing'` yazılır. Böylece "küpte yok",
     "küpte var ama gerçekleşen yok" (`PF landedActual` yok) ve "paket hiç yok"
     (hiçbir alan yok) ayrı kalır (lineState). Aynı satırlara ikinci kez
     uygulanırsa sonuç değişmez (aynı paket). */
  function attach(rows,pack){
    if(!Array.isArray(rows)||!rows.length||!isPack(pack))return {matched:0,total:Array.isArray(rows)?rows.length:0};
    const index=new Map();pack.keys.forEach((key,i)=>index.set(key,i));
    const width=pack.fields.length,models=Array.isArray(pack.models)?pack.models:[];
    const metrics=[],weights=[];
    pack.fields.forEach((name,j)=>{
      if(BY_METRIC.has(name))metrics.push([j,PREFIX+name,Object.hasOwn(PERCENT_DIGITS,name)?PERCENT_DIGITS[name]:null]);
      else if(Object.hasOwn(ROW_WEIGHT_FIELDS,name))weights.push([j,ROW_WEIGHT_FIELDS[name]]);
    });
    // Yüzde metriklerinin aykırı sınırı: paketteki tüm satırlar, satıra yazılan (yuvarlanmış) birimde.
    const bands=[];
    pack.fields.forEach((name,j)=>{
      const item=BY_METRIC.get(name);if(!item||item.kind!=='pct')return;
      const percent=Object.hasOwn(PERCENT_DIGITS,name)?PERCENT_DIGITS[name]:3,values=[];
      for(let i=0;i<pack.keys.length;i++){const value=pack.values[i*width+j];if(value!=null&&Number.isFinite(value))values.push(round(value*100,percent));}
      const bounds=tukeyBounds(values);
      if(bounds)bands.push([j,bandField(item),[bounds.lower,bounds.upper,bounds.q1,bounds.q3].map(value=>round(value,3)).concat(bounds.sample).join('|')]);
    });
    let matched=0;
    for(const row of rows){
      if(!row)continue;
      const key=lineKey(row['Order Code'],row['C.Code']);
      const i=key?index.get(key):undefined;
      if(i===undefined){row._pfState='missing';continue;}
      matched+=1;
      const base=i*width;
      for(const [j,field,percent] of metrics){const value=pack.values[base+j];if(value!=null)row[field]=percent==null?value:round(value*100,percent);}
      for(const [j,field,text] of bands)if(pack.values[base+j]!=null)row[field]=text;
      for(const [j,field] of weights){const value=pack.values[base+j];if(value>0)row[field]=value;}
      if(models[i])row._pfModels=models[i];
    }
    return {matched,total:rows.length};
  }
  /* Okuma modeli sorgusu (read-model-query.js / orders-facets.js şeması) FOB
     sonrası alanına dokunuyor mu: görünen sütun, dönen alan, filtre, sıralama,
     toplam/gruplama, değer listesi, alt toplam ve alt ortalama (ağırlık dahil)?
     Dokunmuyorsa paket hiç açılmaz. Yalnız anahtarlar okunur; filtre DEĞERİ
     "PF …" olsa da sayılmaz. */
  const ownKey=key=>typeof key==='string'&&(key.startsWith(PREFIX)||key.startsWith('_pf'));
  function queryNeeds(query){
    if(!query||typeof query!=='object')return false;
    const list=value=>Array.isArray(value)?value:[];
    const keys=[
      ...list(query.columns).map(item=>item&&item.k),
      ...list(query.fields),
      ...[query.filters,query.base,query.active,...Object.values(query.groups&&typeof query.groups==='object'?query.groups:{})]
        .flatMap(filters=>list(filters).map(item=>item&&item.key)),
      query.sort&&query.sort.key,
      ...list(query.aggregates&&query.aggregates.sums),
      ...list(query.aggregates&&query.aggregates.groupBy).flatMap(item=>item?[item.key,...list(item.sums)]:[]),
      ...list(query.sums),
      query.column&&query.column.key,
      ...list(query.distinct),
      ...list(query.footer&&query.footer.sums),
      ...list(query.footer&&query.footer.averages).flatMap(item=>item?[item.key,item.qtyKey]:[]),
    ];
    return keys.some(ownKey);
  }

  /* attach'ın yazdığı tüm alanlar. detach bunları siler (yerine undefined
     yazar: işçideki 100k satırın nesne şekli bozulmaz, JSON'a girmez). */
  const ROW_FIELDS=Object.freeze([...METRICS.map(item=>item.k),...Object.values(ROW_WEIGHT_FIELDS),...METRICS.filter(item=>item.kind==='pct').map(bandField),'_pfModels','_pfState']);
  function detach(rows){
    if(!Array.isArray(rows))return;
    for(const row of rows){if(!row)continue;for(const field of ROW_FIELDS)if(row[field]!==undefined)row[field]=undefined;}
  }
  function setRefreshMeta(meta){refreshMeta=meta&&typeof meta==='object'?{...meta}:null;}
  // Tam satır yolunda eklenen paketin alınma zamanı: ipucu gösterilen verinin tarihini söyler.
  function notePack(pack){packFetchedAt=pack&&typeof pack.fetchedAt==='string'?pack.fetchedAt:null;}
  /* Okuma modeli penceresi satırı, bellekteki tam satırın yerine geçtiğinde
     (app-main ordersRMDecorate) sunucunun eklediği FOB sonrası alanları taşır. */
  const ownField=key=>key.startsWith(PREFIX)||key.startsWith('_pf');
  function copyFields(from,to){
    if(!from||!to)return;
    const keys=Object.keys(from).filter(ownField);
    if(!keys.length)return; // sorgu FOB sonrası alanına dokunmadı: bellekteki satır olduğu gibi kalır
    for(const key of Object.keys(to))if(ownField(key))delete to[key];
    for(const key of keys)to[key]=from[key];
  }
  function sourceLine(lang){
    const at=packFetchedAt||refreshMeta&&(refreshMeta.fetchedAt||refreshMeta.keptAt);
    const when=at&&!Number.isNaN(Date.parse(at))?new Date(at).toLocaleString(isEn(lang)?'en-GB':'tr-TR',{dateStyle:'short',timeStyle:'short'}):'';
    const kept=refreshMeta&&refreshMeta.kept?T(lang,' · son yenilemede küpe ulaşılamadı, önceki veri gösteriliyor',' · the cube was unreachable on the last refresh; previous data is shown'):'';
    const pending=refreshMeta&&refreshMeta.state==='pending'?T(lang,' · arka planda güncelleniyor',' · updating in the background'):'';
    return T(lang,'Kaynak: ','Source: ')+CATALOG+(when?T(lang,' · alındı ',' · fetched ')+when:'')+kept+pending;
  }
  function keyLine(row,lang){
    const order=String(row&&row['Order Code']||'').trim(),colour=String(row&&row['C.Code']||'').trim();
    const models=String(row&&row._pfModels||''),lines=models?models.split(', ').length:0;
    const base=T(lang,`Eşleşme: sipariş ${order} + renk ${colour}`,`Match: order ${order} + colour ${colour}`);
    if(!lines)return base;
    return base+T(lang,` · ${lines} model satırı`,` · ${lines} model line${lines===1?'':'s'}`)+(models?` (${models})`:'');
  }
  function weightLine(row,lang){
    const qty=row?row[PREFIX+'qty']:null;
    if(!finite(qty))return '';
    return T(lang,`Ağırlık: ${MEASURE.qty} ${number(qty,0,lang)} adet; birden çok model satırı adet ağırlıklı birleşir`,
      `Weight: ${MEASURE.qty} ${number(qty,0,lang)} units; several model lines are combined quantity-weighted`);
  }
  function measureLine(metric,row,lang){
    const item=BY_METRIC.get(metric);
    const value=row?row[PREFIX+metric]:null;
    return `${label(item,lang)}: ${finite(value)?format(item,value,lang):'—'} · ${MEASURE[metric]||''}`;
  }

  /* İpucu satırları: [kalın başlık, …açıklama]. Hangi küp ölçüsünün hangi
     formülle ve hangi ağırlıkla kullanıldığını gösterir. */
  function hoverLines(key,row,lang){
    const item=def(key);
    if(!item||!row)return null;
    const value=row[item.k];
    const head=`${label(item,lang)} · ${finite(value)?format(item,value,lang):'—'}`;
    const lines=[head];
    const actual=row[PREFIX+'landedActual'],forecast=row[PREFIX+'landedForecast'],fob=row[PREFIX+'fob'],integral=row[PREFIX+'integralLast'];
    const usd=metric=>format(BY_METRIC.get(metric),row[PREFIX+metric],lang);
    let footer='';
    if(item.metric==='forecastGap'){
      lines.push(T(lang,'Formül: (Landed gerçekleşen − Landed öngörü) ÷ Landed öngörü','Formula: (Actual landed − Forecast landed) ÷ Forecast landed'));
      lines.push(measureLine('landedActual',row,lang),measureLine('landedForecast',row,lang));
      if(finite(actual)&&finite(forecast)&&forecast>0){
        const check=(actual-forecast)/forecast*100;
        lines.push(`= (${usd('landedActual')} − ${usd('landedForecast')}) ÷ ${usd('landedForecast')} = ${format(item,check,lang)}`);
        if(finite(value)&&Math.abs(check-value)>=0.05)lines.push(T(lang,'Not: bazı model satırlarında öngörü veya gerçekleşen yok; sapma yalnız ikisi de olan adetten hesaplandı.','Note: some model lines lack a forecast or actual; the variance uses only the quantity that has both.'));
      }
      const band=bandOf(item,row);
      if(band){
        const pct=v=>format(item,v,lang),range=`${pct(band.lower)} … ${pct(band.upper)}`,n=number(band.sample,0,lang);
        lines.push(isAnomaly(item,row)
          ?T(lang,`Anomali: normal aralık ${range} dışında (Tukey: Q1 ${pct(band.q1)}, Q3 ${pct(band.q3)} ± 1,5×IQR; ${n} sipariş+renk satırı)`,`Anomaly: outside the normal range ${range} (Tukey: Q1 ${pct(band.q1)}, Q3 ${pct(band.q3)} ± 1.5×IQR; ${n} order+colour lines)`)
          :T(lang,`Normal aralık: ${range} (Tukey: Q1 ${pct(band.q1)}, Q3 ${pct(band.q3)} ± 1,5×IQR; ${n} sipariş+renk satırı)`,`Normal range: ${range} (Tukey: Q1 ${pct(band.q1)}, Q3 ${pct(band.q3)} ± 1.5×IQR; ${n} order+colour lines)`));
      }
      footer=T(lang,'Alt ortalama: Σ adet×(gerçekleşen − öngörü) ÷ Σ adet×öngörü','Footer average: Σ qty×(actual − forecast) ÷ Σ qty×forecast');
    }else if(item.metric==='landedToFob'||item.metric==='integralToFob'){
      const top=item.metric==='landedToFob'?'landedActual':'integralLast';
      lines.push(item.metric==='landedToFob'
        ?T(lang,'Formül: Landed gerçekleşen ÷ FOB','Formula: Actual landed ÷ FOB')
        :T(lang,'Formül: Integral son maliyet ÷ FOB','Formula: Integral final cost ÷ FOB'));
      lines.push(measureLine(top,row,lang),measureLine('fob',row,lang));
      const numerator=item.metric==='landedToFob'?actual:integral;
      if(finite(numerator)&&finite(fob)&&fob>0)lines.push(`= ${usd(top)} ÷ ${usd('fob')} = ${format(item,numerator/fob,lang)}`);
      footer=(T(lang,`Alt ortalama: Σ adet×${item.metric==='landedToFob'?'landed':'integral'} ÷ Σ adet×FOB`,`Footer average: Σ qty×${item.metric==='landedToFob'?'landed':'integral'} ÷ Σ qty×FOB`));
    }else if(item.metric==='postFob'){
      lines.push(T(lang,'Formül: Landed gerçekleşen − FOB (birim, USD)','Formula: Actual landed − FOB (per unit, USD)'));
      lines.push(measureLine('landedActual',row,lang),measureLine('fob',row,lang));
      if(finite(actual)&&finite(fob)&&fob>0)lines.push(`= ${usd('landedActual')} − ${usd('fob')} = ${format(item,actual-fob,lang)}`);
      footer=T(lang,'Alt ortalama: Σ adet×(landed − FOB) ÷ Σ adet','Footer average: Σ qty×(landed − FOB) ÷ Σ qty');
    }else if(item.metric==='qty'){
      lines.push(`${T(lang,'Küp ölçüsü','Cube measure')}: ${MEASURE.qty}`);
      lines.push(T(lang,'Sipariş adedinden (ASAS) farklıysa iptal/net düşümü küpte uygulanmıştır.','If it differs from the order quantity (ASAS), the cube applies cancellations/net deductions.'));
    }else{
      lines.push(`${T(lang,'Küp ölçüsü','Cube measure')}: ${MEASURE[item.metric]||''}`);
      lines.push(T(lang,'Birim değer; model satırları adet ağırlıklı ortalanır.','Unit value; model lines are quantity-weighted.'));
      footer=T(lang,'Alt ortalama: Σ adet×değer ÷ Σ adet','Footer average: Σ qty×value ÷ Σ qty');
    }
    if(item.metric!=='qty'){const weight=weightLine(row,lang);if(weight)lines.push(weight);}
    if(footer)lines.push(footer);
    if(!finite(value))lines.push(emptyReason(row,lang));
    lines.push(keyLine(row,lang),sourceLine(lang));
    return lines;
  }

  /* Alt satır ortalamaları: Map<sütun,{label,getQty,signed,format,qtyKey}>.
     getQty sütunun kendi ağırlık alanıdır; böylece görünen satırların ağırlıklı
     ortalaması Genel Bakış widget'ındaki toplam oranla aynıdır. */
  function footerEntries(lang){
    return METRICS.filter(item=>item.weight).map(item=>[item.k,{
      label:label(item,lang),qtyKey:item.weight,getQty:row=>row&&row[item.weight],signed:item.signed===true||item.kind==='pct',
      format:value=>format(item,value,lang),weightTitle:weightTitle(item,lang),
    }]);
  }
  function weightTitle(item,lang){
    if(item.metric==='forecastGap')return T(lang,'Σ adet×öngörü ağırlıklı (gerçekleşeni ve öngörüsü olan adet)','weighted by Σ qty×forecast (quantity with both actual and forecast)');
    if(item.metric==='landedToFob')return T(lang,'Σ adet×FOB ağırlıklı (landed gerçekleşeni olan adet)','weighted by Σ qty×FOB (quantity with actual landed)');
    if(item.metric==='integralToFob')return T(lang,'Σ adet×FOB ağırlıklı (integral maliyeti olan adet)','weighted by Σ qty×FOB (quantity with integral cost)');
    if(item.metric==='postFob')return T(lang,'adet ağırlıklı (landed gerçekleşeni ve FOB\'u olan adet)','quantity-weighted (quantity with actual landed and FOB)');
    return T(lang,'küp adedi ağırlıklı','weighted by cube quantity');
  }

  return Object.freeze({GROUP,GROUP_LABEL,PREFIX,METRICS,ROW_WEIGHT_FIELDS,def,isColumn,label,allowed,columns,extras,format,excelFormat,cellHtml,hoverLines,footerEntries,setRefreshMeta,notePack,copyFields,lineState,
    orderKey,colourKey,lineKey,isPack,attach,detach,queryNeeds,tukeyBounds,isAnomaly,MIN_TUKEY_SAMPLE});
});
