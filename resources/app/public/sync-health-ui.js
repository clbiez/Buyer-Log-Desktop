(function(global){
  'use strict';
  const mounted=new WeakMap();
  async function mount(details,{tx,escapeHtml,fetchJSON,syncStatusTime}){
    if(mounted.has(details))return mounted.get(details);
    const host=details.querySelector('[data-sync-health-content]');
    const labels={same:()=>tx('Aynı','In sync'),diverged:()=>tx('Farklı','Diverged'),syncing:()=>tx('Eşitleniyor','Syncing'),
      stale:()=>tx('Kayıp','Stale'),'old-version':()=>tx('Eski sürüm','Old version'),indeterminate:()=>tx('Doğrulanamadı','Unverified')};
    const diff=async deviceId=>{
      const target=host.querySelector('[data-health-diff]');
      target.hidden=false;target.textContent=tx('Ayrışan kayıtlar yükleniyor…','Loading diverged records…');
      try{
        const value=await fetchJSON(`/api/sync-health/diff?deviceId=${encodeURIComponent(deviceId)}`);
        if(!details.isConnected)return;
        if(!value.detailsAvailable){target.textContent=tx('Bu cihaz için kayıt ayrıntısı yok.','Record details are unavailable for this device.');return;}
        const groups=[[tx('Farklı','Different'),value.different],[tx('Yalnız o cihazda','Only on that device'),value.onlyThere],[tx('Yalnız bu cihazda','Only on this device'),value.onlyHere]];
        target.innerHTML=groups.map(([label,ids])=>`<div><b>${escapeHtml(label)} · ${(ids||[]).length}</b><pre>${escapeHtml((ids||[]).join('\n')||'—')}</pre></div>`).join('')+
          (value.truncated?`<p>${tx('İlk 200 kayıt gösteriliyor.','Showing the first 200 records.')}</p>`:'');
      }catch(error){target.textContent=tx('Ayrışan kayıtlar okunamadı.','Diverged records could not be read.')+' '+String(error.message||error);}
    };
    // OneDrive çakışma kopyaları: Buyer Log bu yan dosyaları okumaz; Moderatör karşılaştırıp karar verir.
    const conflictCopies=value=>{
      const items=value&&Array.isArray(value.items)?value.items:[];
      if(!items.length)return '';
      return `<div class="syncConflictPanel blMotionEnter" data-health-conflict-copies><div class="syncConflictHead"><b>${tx('Olası OneDrive çakışma kopyaları','Possible OneDrive conflict copies')} · ${items.length}${value.truncated?'+':''}</b><span>${tx('İki cihaz aynı ortak dosyayı eşitleme bitmeden değiştirdiğinde OneDrive bir sürümü bilgisayar adıyla yan dosyaya ayırır. Buyer Log bu yan dosyaları okumaz; içerikteki değişiklik görünmez kalır. Dosyayı asıl dosyayla karşılaştırın, gerekli değişikliği Buyer Log içinde yeniden yapın, sonra yan dosyayı kaldırın.','When two devices change the same shared file before syncing completes, OneDrive moves one version to a side file named after the computer. Buyer Log does not read these side files, so their changes stay invisible. Compare each file with the original, redo any needed change in Buyer Log, then remove the side file.')}</span></div><ol class="syncConflictList">${items.map(item=>`<li class="syncConflictItem"><div class="syncConflictHead"><b>${escapeHtml(item.path)}</b><span>${tx('Asıl dosya','Original file')}: ${escapeHtml(item.original)}</span></div></li>`).join('')}</ol></div>`;
    };
    /* Tanı logları (server/lib/diagnostics-share.js): her cihazın paylaştığı özet ve tek ZIP indirme. */
    const diagnostics=async()=>{
      const target=host.querySelector('[data-health-diagnostics]');if(!target)return;
      target.textContent=tx('Tanı logları yükleniyor…','Loading diagnostic logs…');
      try{
        const value=await fetchJSON('/api/diagnostics/devices');
        if(!details.isConnected||!target.isConnected)return;
        const devices=value.devices||[],num=n=>Number(n||0).toLocaleString(tx('tr-TR','en-US'));
        const sec=ms=>ms?`${(Number(ms)/1000).toFixed(1)} ${tx('sn','s')}`:'—';
        target.innerHTML=`<div class="syncConflictHead"><b>${tx('Tanı logları','Diagnostic logs')} · ${devices.length}</b><button class="tbtn" type="button" data-diagnostics-bundle ${devices.length?'':'disabled'}>${tx('Tanı paketini indir','Download diagnostics bundle')}</button></div><p class="syncConflictEmpty">${tx('Her cihaz maskelenmiş performans ve hata loglarını ortak klasöre yazar; paket tüm cihazları, Sorun Bildir ekran görüntüleriyle birlikte tek ZIP dosyasında toplar.','Each device writes masked performance and error logs to the shared folder; the bundle collects every device, with Report a Problem screenshots, in one ZIP file.')}</p>`+
          (devices.length?`<ol class="syncConflictList">${devices.map(device=>`<li class="syncConflictItem"><div class="syncConflictHead"><b>${escapeHtml(device.displayName||device.userId||device.deviceId)}</b><span class="syncConflictType">${escapeHtml(device.appVersion||'—')}</span></div><div class="syncAdvancedGrid"><div><span>${tx('Son paylaşım','Last shared')}</span><b>${syncStatusTime(device.publishedAt)}</b></div><div><span>${tx('Bellek çökmesi · Başlatma','Out-of-memory · Starts')}</span><b>${num(device.oom)} · ${num(device.serverStarts)}</b></div><div><span>${tx('Donma · En uzun','Stalls · Longest')}</span><b>${num(device.stalls)} · ${sec(device.maxStallMs)}</b></div><div><span>${tx('Sorun bildirimi','Problem reports')}</span><b>${num(device.issues)}${device.lastIssueAt?' · ':''}${device.lastIssueAt?syncStatusTime(device.lastIssueAt):''}${device.screenshots?` · ${num(device.screenshots)} ${tx('görüntü','screenshots')}`:''}</b></div><div><span>${tx('RAM · Heap sınırı','RAM · Heap limit')}</span><b>${num(device.totalMemMb)} MB · ${num(device.heapLimitMb)} MB</b></div></div></li>`).join('')}</ol>`:`<p class="syncConflictEmpty">${tx('Henüz paylaşılmış tanı logu yok.','No diagnostic logs shared yet.')}</p>`);
        const button=target.querySelector('[data-diagnostics-bundle]');
        if(button)button.onclick=async()=>{
          button.disabled=true;const label=button.textContent;button.textContent=tx('Hazırlanıyor…','Preparing…');
          try{
            const response=await fetch('/api/diagnostics/bundle',{credentials:'same-origin',cache:'no-store'});
            if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.error||response.statusText);}
            const name=(/filename="([^"]+)"/.exec(response.headers.get('Content-Disposition')||'')||[])[1]||'BuyerLog-Diagnostics.zip';
            const url=URL.createObjectURL(await response.blob()),a=document.createElement('a');
            a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
          }catch(error){if(target.isConnected)target.querySelector('.syncConflictEmpty').textContent=tx('Tanı paketi indirilemedi.','The diagnostics bundle could not be downloaded.')+' '+String(error.message||error);}
          finally{if(button.isConnected){button.disabled=false;button.textContent=label;}}
        };
      }catch(error){if(target.isConnected)target.textContent=tx('Tanı logları okunamadı.','Diagnostic logs could not be read.')+' '+String(error.message||error);}
    };
    const refresh=async()=>{
      host.textContent=tx('Cihazlar yükleniyor…','Loading devices…');
      try{
        const result=await fetchJSON('/api/sync-health');
        if(!details.isConnected)return;
        const devices=result.devices||[];
        host.innerHTML=`<div class="syncConflictHead"><b>${tx('Cihazların ortak veri durumu','Shared data status across devices')}</b><button class="tbtn" type="button" data-health-refresh>${tx('Yenile','Refresh')}</button></div>`+conflictCopies(result.conflictCopies)+
          (devices.length?`<ol class="syncConflictList">${devices.map(device=>`<li class="syncConflictItem"><div class="syncConflictHead"><b>${escapeHtml(device.displayName||device.userId||device.deviceId)}</b><span class="syncConflictType">${escapeHtml((labels[device.status]||labels.indeterminate)())}</span></div><div class="syncAdvancedGrid"><div><span>${tx('Cihaz · Sürüm','Device · Version')}</span><b title="${escapeHtml(device.deviceId)}">${escapeHtml(String(device.deviceId||'').slice(0,12))} · ${escapeHtml(device.appVersion||'—')}</b></div><div><span>${tx('Son sync','Last sync')}</span><b>${syncStatusTime(device.lastSyncAt||device.updatedAt)}</b></div><div><span>${tx('Bekleyen · Çakışma','Pending · Conflicts')}</span><b>${Number(device.pendingUpload)||0} · ${Number(device.openConflicts)||0}</b></div><div><span>${tx('Kurallar','Rules')}</span><b>v${Number(device.masterRevisionApplied)||0}</b></div></div>${device.status==='diverged'?`<button type="button" class="tbtn" data-health-device="${escapeHtml(device.deviceId)}">${tx('Ayrışan kayıtlar','Diverged records')}</button>`:''}</li>`).join('')}</ol>`:`<p class="syncConflictEmpty">${tx('Henüz cihaz raporu yok.','No device reports yet.')}</p>`)+
          (result.indeterminate?`<p>${tx('Eşitlenmiş cihazlar arasında çoğunluk belirlenemedi.','No majority could be determined among settled devices.')}</p>`:'')+
          '<div class="syncConflictPanel" data-health-diff hidden></div><div class="syncConflictPanel" data-health-diagnostics></div>';
        host.querySelector('[data-health-refresh]').onclick=()=>void refresh();
        host.querySelectorAll('[data-health-device]').forEach(button=>{button.onclick=()=>void diff(button.dataset.healthDevice);});
        void diagnostics();
      }catch(error){if(details.isConnected)host.textContent=tx('Cihazlar okunamadı.','Devices could not be read.')+' '+String(error.message||error);}
    };
    const operation=refresh().finally(()=>mounted.delete(details));mounted.set(details,operation);return operation;
  }
  global.BLSyncHealthUI={mount};
})(window);
