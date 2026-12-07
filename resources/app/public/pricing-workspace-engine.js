(function(root,factory){
  const api=factory(typeof module==='object'&&module.exports?require('./model-option-stats.js'):root.BLModelOptionStats);
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.BLPricingWorkspaceEngine=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(modelOptionStats){
  'use strict';

  const clean=value=>String(value==null?'':value).trim();
  function price(value){
    if(value==null||value==='')return null;
    if(typeof value==='number')return Number.isFinite(value)&&value>0?value:null;
    let text=clean(value).replace(/\s+/g,'').replace(/[$€£₺]/g,'');
    if(!text)return null;
    if(text.includes(',')&&text.includes('.')){
      if(text.lastIndexOf(',')>text.lastIndexOf('.')) text=text.replace(/\./g,'').replace(',','.');
      else text=text.replace(/,/g,'');
    }else if(text.includes(',')){
      const parts=text.split(',');
      text=parts.length===2&&parts[1].length<=3?`${parts[0].replace(/\./g,'')}.${parts[1]}`:text.replace(/,/g,'');
    }else if(/^\d{1,3}(?:\.\d{3})+$/.test(text)) text=text.replace(/\./g,'');
    const n=Number(text);
    return Number.isFinite(n)&&n>0?n:null;
  }
  function itemModelKey(item,index){return modelOptionStats?.modelKey?modelOptionStats.modelKey({plmId:item?.plmId,modelKod:item?.modelCode,styleId:item?.styleId,id:item?.modelKey||item?.rowId||item?.id},index):clean(item?.modelKey);}
  function modelCount(req){return new Set((req?.items||[]).map(itemModelKey).filter(Boolean)).size;}
  function manufacturerCount(req){return new Set((req?.items||[]).map(item=>clean(item?.manufacturer)).filter(Boolean)).size;}
  function requestStats(req){
    const items=(req?.items||[]).filter(Boolean);
    const live=items.filter(item=>!item.dropped);
    const valid=live.filter(item=>price(item.price)!=null);
    const approved=valid.filter(item=>item.approved===true);
    const models=new Set(live.map(itemModelKey).filter(Boolean));
    const pricedModels=new Set(valid.map(itemModelKey).filter(Boolean));
    const approvedModels=new Set(approved.map(itemModelKey).filter(Boolean));
    let workflow='in_progress';
    if(req?.status==='closed')workflow='closed';
    else if(approvedModels.size)workflow='approved';
    else if(valid.length)workflow='waiting_approval';
    else workflow='waiting_quote';
    return {
      workflow,
      lineCount:items.length,
      liveLineCount:live.length,
      validPriceCount:valid.length,
      waitingPriceCount:Math.max(0,live.length-valid.length),
      approvedPriceCount:approved.length,
      modelCount:models.size||modelCount(req),
      pricedModelCount:pricedModels.size,
      approvedModelCount:approvedModels.size,
      manufacturerCount:manufacturerCount(req),
    };
  }
  function requestMatchesFilter(req,filter,stats){
    if(filter==='all')return true;
    if(filter!=='closed'&&filter!=='approved'&&filter!=='waiting-approval'&&filter!=='waiting-quote')return req?.status!=='closed';
    stats=stats||requestStats(req);
    if(filter==='closed')return stats.workflow==='closed';
    if(filter==='approved')return req?.status!=='closed'&&stats.approvedPriceCount>0;
    if(filter==='waiting-approval')return req?.status!=='closed'&&stats.validPriceCount>0&&stats.approvedPriceCount===0;
    if(filter==='waiting-quote')return req?.status!=='closed'&&stats.validPriceCount===0;
    return req?.status!=='closed';
  }
  function workspaceKpis(requests,source='collection'){
    const rows=(Array.isArray(requests)?requests:[]).filter(req=>!source||req?.source===source);
    const active=rows.filter(req=>req.status!=='closed');
    const manufacturers=new Set();
    active.forEach(req=>(req.manufacturers||[]).forEach(m=>{const name=clean(m?.name);if(name)manufacturers.add(name);}));
    return {
      requests:active.length,
      allRequests:rows.length,
      manufacturers:manufacturers.size,
      waitingApproval:active.filter(req=>requestMatchesFilter(req,'waiting-approval')).length,
      approved:active.filter(req=>requestMatchesFilter(req,'approved')).length,
      waitingQuote:active.filter(req=>requestMatchesFilter(req,'waiting-quote')).length,
      closed:rows.filter(req=>req.status==='closed').length,
    };
  }
  function rowStableKeys(row){
    const keys=[];
    const id=Number(row?.id);
    if(Number.isFinite(id))keys.push(`row:${id}`);
    const code=clean(row?._sourceOrderCode||row?.orderCode||row?.['Order Code']);
    if(code)keys.push(`order:${code.toLocaleLowerCase('tr-TR')}`);
    return keys;
  }
  function lineStableKeys(item){
    const keys=[];
    const id=Number(item?.rowId);
    if(Number.isFinite(id))keys.push(`row:${id}`);
    const code=clean(item?.orderCode);
    if(code)keys.push(`order:${code.toLocaleLowerCase('tr-TR')}`);
    return keys;
  }
  function legacyRowKey(row){return `${clean(row?.plmId||row?.['PLM ID']).toLocaleLowerCase('tr-TR')}\u0000${clean(row?.modelKod||row?.modelCode||row?.['Model Name']).toLocaleLowerCase('tr-TR')}`;}
  function legacyLineKey(item){return `${clean(item?.plmId).toLocaleLowerCase('tr-TR')}\u0000${clean(item?.modelCode).toLocaleLowerCase('tr-TR')}`;}
  function lineMatchesRow(item,row){
    const rowKeys=new Set(rowStableKeys(row));
    const lineKeys=lineStableKeys(item);
    if(lineKeys.length)return lineKeys.some(key=>rowKeys.has(key));
    const legacy=legacyRowKey(row);
    return legacy!=='\u0000'&&legacy===legacyLineKey(item);
  }
  function selectionSummary(rows,requests,source='collection'){
    const selected=Array.isArray(rows)?rows.filter(Boolean):[];
    const allReq=(Array.isArray(requests)?requests:[]).filter(req=>!source||req?.source===source);
    let targetCoverage=0,waiting=0,partial=0,ready=0,approved=0,bestOpportunity=null;
    selected.forEach(row=>{
      const target=price(row?.targetPrice);
      if(target!=null)targetCoverage++;
      const lines=[];
      allReq.forEach(req=>(req.items||[]).forEach(item=>{if(!item?.dropped&&lineMatchesRow(item,row))lines.push({req,item});}));
      const valid=lines.filter(x=>price(x.item.price)!=null),hasApproved=valid.some(x=>x.item.approved===true);
      if(hasApproved)approved++;
      else if(lines.length&&!valid.length)waiting++;
      else if(valid.length){
        const manufacturers=new Set(lines.map(x=>clean(x.item.manufacturer)).filter(Boolean));
        const pricedManufacturers=new Set(valid.map(x=>clean(x.item.manufacturer)).filter(Boolean));
        if(manufacturers.size&&pricedManufacturers.size<manufacturers.size)partial++;
        else ready++;
      }
      if(target!=null&&valid.length){
        const best=Math.min(...valid.map(x=>price(x.item.price)).filter(Number.isFinite));
        const advantage=target-best;
        if(advantage>0&&(bestOpportunity==null||advantage>bestOpportunity.amount))bestOpportunity={amount:advantage,target,best,percent:(advantage/target)*100};
      }
    });
    return {selected:selected.length,targetCoverage,waiting,partial,ready,approved,bestOpportunity};
  }
  function historySummary(records){
    const valid=(Array.isArray(records)?records:[]).map(record=>({...record,_price:price(record?.price)})).filter(record=>record._price!=null);
    if(!valid.length)return {count:0,modelCount:0,optionCount:0,best:null,average:null,max:null,spreadPct:null,suppliers:0};
    const values=valid.map(record=>record._price),best=Math.min(...values),max=Math.max(...values),average=values.reduce((a,b)=>a+b,0)/values.length;
    const bestRecord=valid.find(record=>record._price===best);
    const counts=modelOptionStats?.getModelOptionStats?.(valid,{modelKey:(record,index)=>modelOptionStats.modelKey({plmId:record?.plmId,modelKod:record?.modelCode||record?.model},index),optionMode:'unique',optionKey:record=>record?.identityKey||record?.id||record?.itemId});
    return {count:valid.length,modelCount:counts?.modelCount||new Set(valid.map(record=>clean(record?.modelKey||record?.model)).filter(Boolean)).size,optionCount:counts?.optionCount||valid.length,best,bestManufacturer:clean(bestRecord?.manufacturer),average,max,spreadPct:best>0?((max-best)/best)*100:null,suppliers:new Set(valid.map(record=>clean(record?.manufacturer)).filter(Boolean)).size};
  }
  function applyApprovedPrice(row,line,formatPrice=String,normalize=clean){if(line.approved){if(!row.pricing)row.pricing={};row.pricing[line.manufacturer]=formatPrice(line.price);row.confirmedManufacturer=line.manufacturer;}else if(normalize(row.confirmedManufacturer)===line.manufacturer)row.confirmedManufacturer='';return row;}
  function approveQuotationLine(requests,request,line,approved,canEdit){
    const affected=new Set();(requests||[]).forEach(otherRequest=>{/* v2026-12-02: model başına tek onay yalnız aynı kayıt içinde; eski kayıtlar geçmiş olarak kalır. */if(otherRequest!==request&&otherRequest.id!==request.id||!canEdit(otherRequest))return;otherRequest.items.forEach(other=>{if(other.modelKey===line.modelKey&&other.approved){other.approved=false;affected.add(otherRequest);}});});line.approved=approved===true;affected.add(request);return [...affected];
  }
  /* FİYAT TALEBİ ADI VE RENGİ (v2026-12-07, ürün sahibi kararı). Ad elle düzeltilir; ilk değer
     sezon + oluşturma günüdür ("SS27 · 07.12.2026"). Gün, kaydı açan cihazın yerel saatine göre bir
     kez yazılır (sunucu createRequest); adı olmayan eski kayıtlarda aynı kural yalnız gösterim için
     uygulanır. Renk serbest değil, tasarım tokenına bağlı sabit bir anahtardır. */
  const REQUEST_COLORS=Object.freeze(['red','amber','green','blue','brown','slate']);
  const REQUEST_NAME_MAX=120;
  function requestColor(value){const key=clean(value).toLowerCase();return REQUEST_COLORS.includes(key)?key:'';}
  function requestName(value){return clean(value).replace(/\s+/g,' ').slice(0,REQUEST_NAME_MAX);}
  function requestDay(value){
    const d=new Date(value||'');if(!Number.isFinite(d.getTime()))return '';
    const pad=n=>String(n).padStart(2,'0');
    return `${pad(d.getDate())}.${pad(d.getMonth()+1)}.${d.getFullYear()}`;
  }
  function defaultRequestName(req){
    const counts=new Map();
    [...(req?.items||[]).filter(item=>item&&!item.removed),...(req?.models||[])].forEach(item=>{const season=clean(item?.season);if(season)counts.set(season,(counts.get(season)||0)+1);});
    const seasons=[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([season])=>season);
    const seasonText=seasons.length>2?`${seasons.slice(0,2).join(', ')} +${seasons.length-2}`:seasons.join(', ');
    return requestName([seasonText,requestDay(req?.createdAt)].filter(Boolean).join(' · '));
  }
  return {REQUEST_COLORS,REQUEST_NAME_MAX,requestColor,requestName,defaultRequestName,applyApprovedPrice,approveQuotationLine,price,modelCount,manufacturerCount,requestStats,requestMatchesFilter,workspaceKpis,lineMatchesRow,selectionSummary,historySummary};
});
