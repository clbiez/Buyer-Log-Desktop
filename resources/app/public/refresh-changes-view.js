/* Genel Bakış · "Son bakışımdan beri ne değişti? / What changed since I last looked".
   Yalnız widget görünürken /api/refresh-changes okunur (sunucu kullanıcının veri
   kapsamıyla süzer ve sayfalar). Polling yok; yenileme, dil, düzen ve yetki
   olaylarında bayat işaretlenir ve görünürse bir kez yeniden okunur.
   İş kuralı public/refresh-changes-engine.js'tedir; burada yalnız çizim vardır. */
(function(){
 'use strict';
 const API=window.BLRefreshChanges,bridge=window.BLRefreshChangesBridge;if(!API||!bridge)return;
 const PAGE=20;
 let data=null,items=[],selected='',loading=false,error='',request=null,dirty=true,owner='',timer=0,marking=false;
 const root=()=>document.getElementById('ovRefreshChanges'),user=()=>String(window.BL_USER_CONTEXT?.id||'');
 const en=()=>typeof appLang!=='undefined'&&appLang==='en',T=(tr,enText)=>en()?enText:tr;
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const LABELS={
  EX_FACTORY_LATER:['Ex-Factory ileri kaydı','Ex-Factory moved later'],
  EX_FACTORY_EARLIER:['Ex-Factory öne çekildi','Ex-Factory moved earlier'],
  EX_FACTORY_UNDATED:['Ex-Factory eklendi/kaldırıldı','Ex-Factory added/removed'],
  RETAIL:['Retail değişti','Retail changed'],OPD:['OPD değişti','OPD changed'],
  DISAPPEARED:['Artık görünmüyor','No longer visible'],APPEARED:['Yeni sipariş','New order'],
 };
 const label=type=>T(...(LABELS[type]||[type,type]));
 const fmtTime=value=>{const d=new Date(value);return Number.isNaN(d.getTime())?'':d.toLocaleString(en()?'en-GB':'tr-TR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});};
 const dayText=diff=>diff==null?T('gün farkı: kaynak yok','day difference: no source'):`${diff>0?'+':''}${diff} ${T('gün','days')}`;
 function visible(){const el=root();return Boolean(el&&document.body.dataset.activeTab==='overview'&&!el.classList.contains('ovHomeOff'));}
 function modeText(){
  if(!data)return '';
  const n=data.refreshes.length;
  if(data.mode==='no-history')return T('Bu kullanıcı için yenileme geçmişi yok (kaynak yok). Değişiklikler ilk karşılaştırmalı yenilemeden sonra görünür.','No refresh history for this user (no source). Changes appear after the first comparable refresh.');
  if(data.mode==='up-to-date')return T('Son bakışından beri yeni yenileme yok.','No new refresh since you last looked.');
  if(data.mode==='first-use')return T(`Varsayım: ilk kullanımda son ${data.firstUseCount} yenileme gösterilir (${n} yenileme).`,`Assumption: the last ${data.firstUseCount} refreshes are shown on first use (${n} refreshes).`);
  if(data.mode==='marker-expired')return T(`Son görülen yenileme saklanan geçmişte yok; saklanan ${n} yenilemenin tamamı gösteriliyor.`,`Your last seen refresh is no longer retained; all ${n} retained refreshes are shown.`);
  return T(`Son bakışından beri ${n} yenileme.`,`${n} refreshes since you last looked.`);
 }
 function changeText(item){
  if(item.type==='DISAPPEARED')return T('ASAS çıktısında artık yok','No longer in the ASAS export');
  if(item.type==='APPEARED')return T('ASAS çıktısına yeni girdi','Newly in the ASAS export');
  return `${esc(item.before||T('(boş)','(empty)'))} → ${esc(item.after||T('(boş)','(empty)'))} · ${esc(dayText(item.dayDiff))}`;
 }
 function render(){
  const host=root();if(!host)return;
  const allowed=bridge.allowed(),busy=loading||marking;
  const head=`<header class="ovRcHead"><p class="cardTitle ovRcTitle"><svg class="ic" aria-hidden="true"><use href="#i-bl-history"/></svg><span>${T('Son bakışımdan beri','Since I last looked')}</span></p><div class="ovRcActions"><button type="button" class="tbtn" data-rc-refresh${busy||!allowed?' disabled':''}>${loading?T('Okunuyor…','Reading…'):T('Yenile','Reload')}</button><button type="button" class="tbtn" data-rc-seen${busy||!allowed||!data||!data.latestId||data.mode==='up-to-date'?' disabled':''}>${marking?T('Kaydediliyor…','Saving…'):T('Gördüm','Mark as seen')}</button></div></header>`;
  if(!allowed){host.innerHTML=head+`<p class="ovRcStatus" role="status">${T('Genel Bakış erişimi gerekli.','Overview access is required.')}</p>`;return;}
  let body=`<p class="ovRcScope">${T('Yalnız yetkili veri kapsamın · ASAS yenileme geçmişi','Your authorized data scope only · ASAS refresh history')}</p>`;
  if(error)body+=`<p class="ovRcStatus" role="status">${esc(error)}</p>`;
  if(!data){host.innerHTML=head+body+`<p class="ovRcStatus" role="status">${loading?T('Değişiklikler okunuyor…','Reading changes…'):T('Listeyi okumak için Yenile’yi kullanın.','Use Reload to read the list.')}</p>`;return;}
  body+=`<p class="ovRcStatus" role="status">${esc(modeText())}</p>`;
  if(data.baselineRefreshCount)body+=`<p class="ovRcStatus">${T('İlk veri yüklemesindeki siparişler “yeni sipariş” sayılmadı.','Orders from the first data load are not counted as new orders.')}</p>`;
  if(data.possiblyIncomplete)body+=`<p class="ovRcStatus ovRcWarn">${T('Uyarı: bazı yenilemelerin değişiklik kaydı kırpılmış; liste eksik olabilir. Tam liste Veri Yönetimi › Güncelleme geçmişi’ndedir.','Warning: some refresh records were trimmed; the list may be incomplete. The full list is in Data Management › Refresh history.')}</p>`;
  if(data.total){
   body+=`<div class="ovRcTabs" role="group" aria-label="${T('Değişiklik türü','Change type')}">${['',...API.TYPES].filter(type=>!type||data.counts[type]).map(type=>`<button type="button" class="tbtn" data-rc-type="${type}" aria-pressed="${selected===type}">${type?label(type):T('Tümü','All')} <b>${type?data.counts[type]:data.total}</b></button>`).join('')}</div>`;
   body+=`<div class="ovRcList">${items.map((item,index)=>`<button type="button" class="ovRcRow" data-rc-index="${index}" data-type="${esc(item.type)}"><span class="ovRcMain"><b>${esc(item.ocode)}</b> ${esc(item.modelName)} <small>${esc(item.colourCode||item.colour)}</small></span><span class="ovRcChange"><span class="ovRcBadge">${esc(label(item.type))}</span> ${changeText(item)}${item.changeCount>1?` <small>· ${item.changeCount} ${T('yenilemede','refreshes')}</small>`:''}</span></button>`).join('')}</div>`;
  }else if(data.mode!=='no-history'&&data.mode!=='up-to-date'){
   body+=`<p class="ovRcStatus">${T('Bu yenilemelerde kapsamındaki siparişlerde Ex-Factory/Retail/OPD, kaybolan veya yeni sipariş değişikliği yok.','No Ex-Factory/Retail/OPD, missing or new order changes for your scope in these refreshes.')}</p>`;
  }
  const page=data.page||{total:0},other=data.otherChangeCount?` · ${T('Diğer alan değişiklikleri','Other field changes')}: ${data.otherChangeCount}`:'';
  const last=data.refreshes[0]?` · ${T('Son yenileme','Latest refresh')} ${esc(fmtTime(data.refreshes[0].createdAt))}`:'';
  body+=`<footer class="ovRcFoot"><span>${items.length} / ${page.total}${last}${other}</span>${items.length<page.total?`<button type="button" class="tbtn" data-rc-more${busy?' disabled':''}>${T('Daha fazla','Show more')}</button>`:''}</footer>`;
  host.innerHTML=head+body;
 }
 async function read({append=false}={}){
  if(!visible()||!bridge.allowed()){abort();render();return;}
  abort();const controller=new AbortController(),reader=user();request=controller;loading=true;error='';render();
  try{
   const query=new URLSearchParams({type:selected,limit:String(PAGE),offset:String(append?items.length:0)});
   const response=await fetch('/api/refresh-changes?'+query,{cache:'no-store',signal:controller.signal});
   if(!response.ok){const failure=new Error('HTTP '+response.status);failure.status=response.status;throw failure;}
   const next=await response.json();
   if(controller.signal.aborted||user()!==reader)return;
   const fresh=!append||!data;
   data=next;items=append?items.concat(next.page.items):next.page.items;owner=reader;dirty=false;
   if(fresh)requestAnimationFrame(()=>{const list=root()?.querySelector('.ovRcList');if(list)window.BLMotionPlus?.play?.('card',list);});
  }catch(err){
   if(controller.signal.aborted)return;
   dirty=true;if(err.status===401||err.status===403){data=null;items=[];}
   error=T('Değişiklikler okunamadı. Yenile’yi kullanın.','Changes could not be read. Use Reload.');
  }finally{if(request===controller){request=null;loading=false;render();}}
 }
 function abort(){clearTimeout(timer);timer=0;request?.abort();request=null;loading=false;}
 async function markSeen(){
  if(!data||!data.latestId||marking)return;
  marking=true;error='';render();
  try{
   const response=await fetch('/api/refresh-changes/seen',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:data.latestId})});
   if(!response.ok)throw new Error('HTTP '+response.status);
   selected='';
  }catch(_){error=T('Görüldü işareti kaydedilemedi; liste yenileniyor.','Could not save the seen marker; reloading the list.');}
  finally{marking=false;}
  await read();
 }
 function sync({invalidate=false}={}){
  if(owner&&owner!==user()){data=null;items=[];owner='';dirty=true;}
  if(invalidate)dirty=true;
  if(!bridge.allowed()){abort();data=null;items=[];render();return;}
  if(!visible()){abort();return;} // görünmüyorken istek yok
  render();if(dirty&&!request&&!timer)timer=setTimeout(()=>{timer=0;void read();},invalidate?600:120);
 }
 root()?.addEventListener('click',event=>{
  if(event.target.closest('[data-rc-refresh]')){void read();return;}
  if(event.target.closest('[data-rc-seen]')){void markSeen();return;}
  if(event.target.closest('[data-rc-more]')){void read({append:true});return;}
  const tab=event.target.closest('[data-rc-type]');
  if(tab){selected=tab.dataset.rcType||'';void read().then(()=>root()?.querySelector(`[data-rc-type="${selected}"]`)?.focus({preventScroll:true}));return;}
  const row=event.target.closest('[data-rc-index]'),item=row&&items[Number(row.dataset.rcIndex)];
  if(!item)return;
  row.disabled=true;
  Promise.resolve(bridge.open(item)).catch(()=>window.showToast?.(T('Kayıt açılamadı. Listeyi yenileyin.','The record could not be opened. Reload the list.'))).finally(()=>{if(row.isConnected)row.disabled=false;});
 });
 // Yeni yenileme (app-main değişiklikli yenileme sonrası sync çağırır) ve yetki
 // değişimi yalnız bayat işaretler; görünürse tek okuma yapılır (polling yok).
 window.addEventListener('bl:user-access-applied',()=>sync({invalidate:true}));
 document.addEventListener('bl:overview-layout-changed',()=>sync());
 document.addEventListener('bl:language-changed',()=>render());
 window.BLRefreshChangesView={sync,read,render};
 sync();
})();
