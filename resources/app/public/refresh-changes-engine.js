/* "Son bakışımdan beri ne değişti? / What changed since I last looked" — saf motor.

   Girdi: kullanıcının yenileme geçmişi kayıtları (yeni → eski; sunucuda yetki
   kapsamıyla ÖNCEDEN süzülmüş). Bu dosya yalnız seçer, net farka indirger ve
   sıralar; DOM, ağ, saat ve dil okumaz (aynı girdi → aynı sonuç). Tarayıcıda
   window.BLRefreshChanges, Node'da module.exports. Sunucu (/api/refresh-changes)
   ve testler aynı motoru kullanır. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BLRefreshChanges=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const TYPES=Object.freeze(['EX_FACTORY_LATER','EX_FACTORY_EARLIER','EX_FACTORY_UNDATED','RETAIL','OPD','DISAPPEARED','APPEARED']);
  const TYPE_RANK=Object.freeze(Object.fromEntries(TYPES.map((type,index)=>[type,index])));
  /* Varsayım (ürün kararı bekliyor): işaret yokken son 3 yenileme gösterilir. */
  const DEFAULT_FIRST_USE_COUNT=3;
  const PAGE_DEFAULT=50,PAGE_MAX=200;
  // Geçmiş kayıtlarındaki alan adları server.js computeRefreshSummary ile aynı (veri anahtarı).
  const FIELD_EX='Ex-Factory',FIELD_RETAIL='Retail',FIELD_OPD='OPD'; // i18n-ignore
  const CHANGE_GONE='Artık görünmüyor',CHANGE_NEW='Yeni görünen'; // i18n-ignore

  const text=value=>value==null?'':String(value).trim();
  /* 'gg.aa.yyyy' → UTC gün sayısı; çözülemeyen değer null (0 değil). */
  function dayNumber(value){
    const match=/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text(value));
    if(!match)return null;
    const day=Number(match[1]),month=Number(match[2]),year=Number(match[3]);
    const time=Date.UTC(year,month-1,day),check=new Date(time);
    if(check.getUTCFullYear()!==year||check.getUTCMonth()!==month-1||check.getUTCDate()!==day)return null;
    return Math.round(time/86400000);
  }
  function dayDiff(before,after){const a=dayNumber(before),b=dayNumber(after);return a==null||b==null?null:b-a;}

  function classify(detail){
    if(!detail||text(detail.source)!=='ASAS')return null;
    const change=text(detail.changeType),field=text(detail.field);
    if(change===CHANGE_GONE)return {type:'DISAPPEARED',dayDiff:null};
    if(change===CHANGE_NEW)return {type:'APPEARED',dayDiff:null};
    if(field===FIELD_EX){
      const diff=dayDiff(detail.before,detail.after);
      if(diff==null)return {type:'EX_FACTORY_UNDATED',dayDiff:null};
      if(diff===0)return null;
      return {type:diff>0?'EX_FACTORY_LATER':'EX_FACTORY_EARLIER',dayDiff:diff};
    }
    if(field===FIELD_RETAIL)return {type:'RETAIL',dayDiff:dayDiff(detail.before,detail.after)};
    if(field===FIELD_OPD)return {type:'OPD',dayDiff:dayDiff(detail.before,detail.after)};
    return null;
  }

  function selectWindow(items,{lastSeenId=null,firstUseCount=DEFAULT_FIRST_USE_COUNT}={}){
    const list=Array.isArray(items)?items:[];
    if(!list.length)return {mode:'no-history',items:[]};
    const seen=text(lastSeenId);
    if(!seen){const count=Math.max(1,Math.min(list.length,Math.round(Number(firstUseCount))||DEFAULT_FIRST_USE_COUNT));return {mode:'first-use',items:list.slice(0,count)};}
    const index=list.findIndex(item=>text(item&&item.id)===seen);
    if(index===0)return {mode:'up-to-date',items:[]};
    if(index>0)return {mode:'since-seen',items:list.slice(0,index)};
    return {mode:'marker-expired',items:list.slice()};
  }

  const lineKey=detail=>[text(detail.ocode),text(detail.colourCode)||text(detail.colour)].join('|').toUpperCase();
  const sameText=(a,b)=>text(a)===text(b);

  /* Seçilen kayıtları eskiden yeniye işler; aynı satır+alan için ilk "önce" ve
     son "sonra" tutulur. Varlık olayları (yeni/kaybolan) net duruma indirgenir. */
  function collapse(windowItems){
    const chronological=windowItems.slice().reverse(),dates=new Map(),presence=new Map();
    let other=0;
    for(const refresh of chronological){
      const at=text(refresh&&refresh.createdAt),refreshId=text(refresh&&refresh.id),baseline=refresh&&refresh.baseline===true;
      for(const detail of Array.isArray(refresh&&refresh.details)?refresh.details:[]){
        const kind=classify(detail);
        if(!kind){if(detail&&text(detail.source)==='ASAS')other++;continue;}
        // Temel yükleme (önceki sipariş yok): her satır "yeni görünen" yazılır; bunlar yeni sipariş değildir.
        if(baseline&&kind.type==='APPEARED')continue;
        const key=lineKey(detail);
        if(kind.type==='DISAPPEARED'||kind.type==='APPEARED'){
          const prev=presence.get(key);
          presence.set(key,{first:prev?prev.first:kind.type,last:kind.type,detail,firstAt:prev?prev.firstAt:at,lastAt:at,refreshId,changeCount:(prev?prev.changeCount:0)+1});
          continue;
        }
        const field=text(detail.field),fieldKey=key+'\u0000'+field,prev=dates.get(fieldKey);
        dates.set(fieldKey,{key,field,before:prev?prev.before:text(detail.before),after:text(detail.after),detail,firstAt:prev?prev.firstAt:at,lastAt:at,refreshId,changeCount:(prev?prev.changeCount:0)+1});
      }
    }
    const goneKeys=new Set(),entries=[];
    for(const [key,state] of presence){
      if(state.first!==state.last)continue; // kaybolup geri geldi / gelip kayboldu: net yok
      if(state.last==='DISAPPEARED')goneKeys.add(key);
      entries.push(entry(state.detail,{type:state.last,dayDiff:null},'','',state));
    }
    for(const state of dates.values()){
      if(goneKeys.has(state.key)||sameText(state.before,state.after))continue;
      const kind=classify({...state.detail,before:state.before,after:state.after});
      if(kind)entries.push(entry(state.detail,kind,state.before,state.after,state));
    }
    return {entries,other};
  }
  function entry(detail,kind,before,after,state){
    return {
      id:[kind.type,lineKey(detail),text(detail.field)].join('\u0000'),
      type:kind.type,dayDiff:kind.dayDiff,
      ocode:text(detail.ocode),colourCode:text(detail.colourCode),colour:text(detail.colour),modelName:text(detail.modelName),
      buyer:text(detail.buyer),season:text(detail.season),manufacturer:text(detail.manufacturer),
      field:text(detail.field),before,after,
      firstAt:state.firstAt,lastAt:state.lastAt,refreshId:state.refreshId,changeCount:state.changeCount,
    };
  }
  function compareEntries(a,b){
    const rank=TYPE_RANK[a.type]-TYPE_RANK[b.type];if(rank)return rank;
    const aAbs=a.dayDiff==null?-1:Math.abs(a.dayDiff),bAbs=b.dayDiff==null?-1:Math.abs(b.dayDiff);
    if(aAbs!==bAbs)return bAbs-aAbs;
    return a.ocode.localeCompare(b.ocode,'tr-TR',{numeric:true})||a.colourCode.localeCompare(b.colourCode,'tr-TR');
  }

  function build(items,options={}){
    const list=Array.isArray(items)?items:[];
    const selected=selectWindow(list,options);
    const {entries,other}=collapse(selected.items);
    entries.sort(compareEntries);
    const counts=Object.fromEntries(TYPES.map(type=>[type,0]));
    for(const item of entries)counts[item.type]++;
    return {
      mode:selected.mode,
      latestId:list.length?text(list[0].id):null,
      refreshes:selected.items.map(item=>({id:text(item.id),createdAt:text(item.createdAt)})),
      // Kırpılmış kayıt (sunucu kayıt başına satır sınırı): bu kullanıcının bazı
      // değişiklikleri saklanmamış olabilir. Ham toplam sayı dışarı verilmez.
      // Sunucu kapsam süzmesinden ÖNCE hesapladığı truncated bayrağını verir;
      // süzülmüş listeyi detailsTotal ile kıyaslamak her buyer'da yanlış uyarı olurdu.
      possiblyIncomplete:selected.items.some(item=>item&&(item.truncated===true||(item.truncated==null&&Number(item.detailsTotal)>(Array.isArray(item.details)?item.details.length:0)))),
      baselineRefreshCount:selected.items.filter(item=>item&&item.baseline===true).length,
      counts,total:entries.length,otherChangeCount:other,entries,
    };
  }

  function page(result,{type='',offset=0,limit=PAGE_DEFAULT}={}){
    const wanted=TYPES.includes(type)?type:'';
    const source=(result&&Array.isArray(result.entries)?result.entries:[]).filter(item=>!wanted||item.type===wanted);
    const size=Math.max(1,Math.min(PAGE_MAX,Math.floor(Number(limit))||PAGE_DEFAULT));
    const start=Math.max(0,Math.floor(Number(offset))||0);
    return {type:wanted,offset:start,limit:size,total:source.length,items:source.slice(start,start+size)};
  }

  return {TYPES,DEFAULT_FIRST_USE_COUNT,PAGE_DEFAULT,PAGE_MAX,dayNumber,classify,selectWindow,build,page};
});
