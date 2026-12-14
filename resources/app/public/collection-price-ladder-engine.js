(function(root,factory){
  'use strict';
  const node=typeof module==='object'&&module.exports;
  // Çeyrekler Koleksiyon analiz motorundan, aykırı değer kuralı Siparişler FOB Sonrası
  // görünümünden (tukeyBounds) gelir: ikinci bir istatistik/aykırı kuralı yazılmaz.
  const api=factory(node?require('./collection-analytics-engine.js'):root.BLCollectionAnalyticsEngine,node?require('./postfob-orders-view.js'):root.BLPostFobOrders);
  if(node)module.exports=api;
  else root.BLCollectionPriceLadderEngine=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(analytics,postfob){
  'use strict';

  /*
   * KOLEKSİYON · FİYAT MERDİVENİ — saf hesap katmanı (tarayıcı + Node testi)
   * ----------------------------------------------------------------------
   * Girdi, UI'nin canonical alanlardan ürettiği normalleştirilmiş satırlardır:
   *   {id, modelId, role, season, mag, category, label, price, currency}
   * - Model birimi: renk varyantları aynı modelId'yi (Koleksiyon model grubu) taşır ve
   *   tek fiyat noktasıdır. Fiyat model düzeyinde ebeveyn satırdan okunur (model
   *   değerleri ebeveynden miras alınır); ebeveynde fiyat yoksa ilk fiyatlı varyant.
   *   Varyant fiyatları farklıysa aralık ayrıca raporlanır.
   * - Fiyatsız model 0 sayılmaz: "fiyat yok" olarak ayrıca sayılır.
   * - Para birimleri karışmaz: istatistik tek (taban) para biriminde; diğerleri sayılır.
   * - Bant dışı: postfob tukeyBounds (Q1 − 1,5×IQR … Q3 + 1,5×IQR, en az 8 değer).
   * - Belirgin boşluk (VARSAYIM, parametrik): bant içi komşu iki fiyat noktası arası ≥ medyanın
   *   gapPct %'si. Kümeler bu boşluklarla ayrılan ardışık noktalardır.
   * - LY: aynı modelin siparişleri adet ağırlıklı FOB ile tek nokta (LFL ile aynı
   *   ağırlıklandırma ilkesi). Kaynak yoksa durum 'no-source'dur, 0 üretilmez.
   */

  const DIMENSIONS=Object.freeze(['category','mag','magCategory']);
  const DEFAULT_GAP_PCT=15;
  const MIN_OUTLIER_SAMPLE=postfob.MIN_TUKEY_SAMPLE;
  const text=value=>String(value==null?'':value).trim();
  const dim=value=>text(value)||'—';
  const positive=value=>{if(value==null||value==='')return null;const n=Number(value);return Number.isFinite(n)&&n>0?n:null;};
  const compare=(a,b)=>String(a).localeCompare(String(b),'tr',{numeric:true,sensitivity:'base'});

  function modelPoints(rows){
    const byModel=new Map();
    (Array.isArray(rows)?rows:[]).forEach((row,index)=>{
      if(!row)return;
      const id=text(row.modelId)||'row:'+(text(row.id)||index);
      if(!byModel.has(id))byModel.set(id,[]);
      byModel.get(id).push(row);
    });
    const out=[];
    byModel.forEach((members,modelId)=>{
      const parent=members.find(item=>item.role==='parent')||members[0];
      const priced=members.filter(item=>positive(item.price)!=null);
      const source=positive(parent.price)!=null?parent:priced[0]||parent;
      const price=positive(source.price);
      const sameCurrency=priced.filter(item=>dim(item.currency)===dim(source.currency)).map(item=>positive(item.price));
      const min=sameCurrency.length?Math.min(...sameCurrency):null,max=sameCurrency.length?Math.max(...sameCurrency):null;
      out.push({
        modelId,rowId:text(parent.id),rowIds:members.map(item=>text(item.id)),label:text(parent.label)||text(source.label)||modelId,
        season:dim(parent.season),mag:dim(parent.mag),category:dim(parent.category),
        price,currency:price==null?'':dim(source.currency),
        variantSpread:min!=null&&max!=null&&min!==max?{min,max}:null,
      });
    });
    return out;
  }

  function groupKey(model,dimension,withSeason){
    const parts=dimension==='category'?[model.category]:dimension==='mag'?[model.mag]:[model.mag,model.category];
    return withSeason?[model.season,...parts]:parts;
  }

  function priceStats(values){
    const sorted=values.slice().sort((a,b)=>a-b);
    if(!sorted.length)return {count:0,min:null,p25:null,median:null,p75:null,max:null};
    return {count:sorted.length,min:sorted[0],p25:analytics.quantile(sorted,.25),median:analytics.quantile(sorted,.5),p75:analytics.quantile(sorted,.75),max:sorted[sorted.length-1]};
  }

  // Aynı para birimindeki model noktalarından merdiven: istatistik, noktalar, bant, kümeler, boşluklar.
  function ladderOf(models,gapPct){
    const sorted=models.slice().sort((a,b)=>a.price-b.price||compare(a.label,b.label));
    const values=sorted.map(item=>item.price);
    const stats=priceStats(values);
    const tukey=postfob.tukeyBounds(values);
    const bounds=tukey?{lower:tukey.lower,upper:tukey.upper,q1:tukey.q1,q3:tukey.q3}:null;
    const isOutlier=price=>Boolean(bounds&&(price<bounds.lower||price>bounds.upper));
    const points=[];
    sorted.forEach(item=>{
      const last=points[points.length-1];
      if(last&&last.price===item.price)last.models.push(item);
      else points.push({price:item.price,models:[item],outlier:isOutlier(item.price)});
    });
    // Kümeler/boşluklar bant içi noktalardan çıkar: bant dışı model ayrıca listelenir,
    // ikinci kez "boşluk" olarak sayılmaz.
    const inBand=points.filter(p=>!p.outlier);
    const threshold=stats.median!=null?stats.median*gapPct/100:null;
    const gaps=[],clusters=[];
    let start=0;
    for(let i=0;i<inBand.length;i++){
      const next=inBand[i+1];
      const size=next?next.price-inBand[i].price:0;
      const significant=Boolean(next&&threshold!=null&&threshold>0&&size>=threshold-1e-9);
      if(significant)gaps.push({from:inBand[i].price,to:next.price,size,pct:stats.median?size/stats.median*100:null});
      if(!next||significant){
        const members=inBand.slice(start,i+1);
        clusters.push({from:members[0].price,to:members[members.length-1].price,count:members.reduce((sum,p)=>sum+p.models.length,0)});
        start=i+1;
      }
    }
    return {stats,bounds,outliers:sorted.filter(item=>isOutlier(item.price)),points,gaps,clusters,gapPct};
  }

  function buildLadder(models,options={}){
    const dimension=options.dimension||'magCategory';
    if(!DIMENSIONS.includes(dimension))throw new Error('Unknown price ladder dimension: '+dimension);
    const baseCurrency=text(options.baseCurrency)||'USD';
    const gapPct=Number.isFinite(Number(options.gapPct))&&Number(options.gapPct)>0?Number(options.gapPct):DEFAULT_GAP_PCT;
    const list=Array.isArray(models)?models:[];
    const withSeason=new Set(list.map(item=>item.season)).size>1;
    const buckets=new Map();
    list.forEach(item=>{
      const parts=groupKey(item,dimension,withSeason),key=JSON.stringify(parts);
      if(!buckets.has(key))buckets.set(key,{key,parts,models:[]});
      buckets.get(key).models.push(item);
    });
    let otherCurrencyCount=0,missingPrice=0;
    const groups=[...buckets.values()].sort((a,b)=>{for(let i=0;i<a.parts.length;i++){const c=compare(a.parts[i],b.parts[i]);if(c)return c;}return 0;}).map(bucket=>{
      const priced=bucket.models.filter(item=>item.price!=null);
      const base=priced.filter(item=>item.currency===baseCurrency);
      const others=new Map();
      priced.forEach(item=>{if(item.currency!==baseCurrency)others.set(item.currency,(others.get(item.currency)||0)+1);});
      const otherCurrency=[...others].map(([currency,count])=>({currency,count})).sort((a,b)=>b.count-a.count||compare(a.currency,b.currency));
      const missing=bucket.models.length-priced.length;
      otherCurrencyCount+=priced.length-base.length;missingPrice+=missing;
      const lyKeys=[],seen=new Set();
      bucket.models.forEach(item=>{const id=JSON.stringify([item.season,item.mag,item.category]);if(seen.has(id))return;seen.add(id);lyKeys.push({season:item.season,mag:item.mag,category:item.category,rowId:item.rowId});});
      return {key:bucket.key,parts:bucket.parts,label:bucket.parts.join(' · '),modelCount:bucket.models.length,missingPrice:missing,otherCurrency,currency:baseCurrency,lyKeys,...ladderOf(base,gapPct)};
    });
    return {dimension,baseCurrency,gapPct,withSeason,groups,modelCount:list.length,missingPrice,otherCurrencyCount};
  }

  function lyModelPoints(orders){
    const byModel=new Map();
    (Array.isArray(orders)?orders:[]).forEach(order=>{
      const price=positive(order&&order.price),quantity=positive(order&&order.quantity),id=text(order&&order.modelKey);
      if(price==null||quantity==null||!id)return;
      const currency=dim(order.currency);
      const key=JSON.stringify([id,currency]);
      let item=byModel.get(key);
      if(!item){item={modelId:id,label:text(order.label)||id,currency,weighted:0,quantity:0,orderCount:0};byModel.set(key,item);}
      item.weighted+=price*quantity;item.quantity+=quantity;item.orderCount++;
    });
    return [...byModel.values()].map(({weighted,...item})=>({...item,price:weighted/item.quantity})).sort((a,b)=>a.price-b.price||compare(a.label,b.label));
  }

  function delta(current,previous){
    if(current==null||previous==null)return null;
    const abs=current-previous;
    return {abs,pct:previous?abs/previous*100:null};
  }

  // LY merdiveni + kayma. ly: {points: lyModelPoints(), coverage:{found,total}} veya null.
  function compareLy(group,ly,options={}){
    const currency=group&&group.currency||'USD';
    const points=(ly&&Array.isArray(ly.points)?ly.points:[]).filter(item=>item.currency===currency);
    const coverage=ly&&ly.coverage?{found:Number(ly.coverage.found)||0,total:Number(ly.coverage.total)||0}:{found:0,total:0};
    if(!ly||!points.length)return {status:'no-source',ly:null,shift:null,coverage};
    const gapPct=Number(options.gapPct)||group.gapPct||DEFAULT_GAP_PCT;
    const lyLadder=ladderOf(points,gapPct);
    const shift={};
    ['min','p25','median','p75','max'].forEach(key=>{shift[key]=delta(group.stats[key],lyLadder.stats[key]);});
    shift.modelCount=group.stats.count-lyLadder.stats.count;
    return {status:coverage.total&&coverage.found<coverage.total?'partial':'ready',ly:lyLadder,shift,coverage};
  }

  return {DIMENSIONS,DEFAULT_GAP_PCT,MIN_OUTLIER_SAMPLE,modelPoints,buildLadder,lyModelPoints,compareLy};
});
