'use strict';
/* CP Yol görünümü kabul testi — gerçek Buyer Log sunucusu, yalıtılmış sentetik hesap ve
 * generate-demo-data.js ile üretilmiş demo veri; üretim verisi okunmaz.
 * Doğrulanan: Tablo/Rapor/Yol geçişi; lojistik akışı biçiminde şerit (kare düğüm, noktalı
 * plan, süreç başına renk); grafik üstü kutu: ekle, taşa tıkla, yolda boş yere tıkla, sürükle;
 * yalnız düzenlenen taşın yazılması, eşzamanlı kayıtta çakışma ve korunma, T&A şablonu, EN dili.
 * 2026-12-19: kaydırmada sabit üst çubuk/eksen; sağ sütunda tablonun STATUS'u; Sütunlar kutusu
 * (özet alanları, tablo başlık filtresi ve sıralaması); PLM numune seçeneği; işaretsiz şablon
 * satırının kapalı ofseti; kişisel checklist'in T&A kuralıyla yolda taş olması ve işaretlenmesi.
 * Kullanım: node scripts/cp-road-view-ui-acceptance.js [ekran-görüntüsü.png]
 */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const app=path.resolve(__dirname,'..'),root=fs.mkdtempSync(path.join(os.tmpdir(),'buyerlog-cp-road-'));
const shot=process.argv[2]||'';
const env={...process.env,BUYER_LOG_CENTRAL_IAM_ENABLED:'0',BUYER_LOG_SERVER_DATA_ROOT:path.join(root,'data'),BUYER_LOG_AUTH_DATA_ROOT:path.join(root,'data'),
  BUYER_LOG_DATA_ROOT:path.join(root,'app'),BUYER_LOG_LOCAL_DATA_ROOT:path.join(root,'local'),BUYER_LOG_LOCAL_DB:path.join(root,'local','BuyerLogLocal.db'),
  BUYER_LOG_CONFIG_PATH:path.join(root,'config.json'),BUYER_LOG_TEMP_ROOT:path.join(root,'tmp')};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let server,browser,base,cookie='',page=null;
async function api(url,body,method){
  const response=await fetch(base+url,{method:method||(body?'POST':'GET'),signal:AbortSignal.timeout(60000),headers:{cookie,'Content-Type':'application/json','X-Client-Id':'acceptance-other-device'},body:body?JSON.stringify(body):undefined});
  return response;
}
async function okJson(url,body,method){const r=await api(url,body,method);assert.ok(r.ok,url+': '+r.status+' '+await r.clone().text());return r.json();}
(async()=>{
  const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));base='http://127.0.0.1:'+port;
  const source=path.join(root,'source'),generated=spawnSync(process.execPath,[path.join(__dirname,'generate-demo-data.js'),source,'--rows','40','--seed','11'],{cwd:app,encoding:'utf8'});
  assert.equal(generated.status,0,generated.stderr);
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH,JSON.stringify({port,host:'127.0.0.1',sourceFolder:source,updates:{enabled:false}}));
  const log=fs.openSync(path.join(root,'server.log'),'a');server=spawn(process.execPath,['server/server.js'],{cwd:app,env,stdio:['ignore',log,log]});fs.closeSync(log);
  let ready=false;for(let i=0;i<160;i++){try{if((await api('/api/status')).status<500){ready=true;break;}}catch(_){}await delay(250);}assert.ok(ready,'server did not start');
  const login=await api('/api/user-login',{userId:'moderator',password:'synthetic-road-only-123',newPassword:'synthetic-road-only-123'});
  assert.ok(login.ok,await login.clone().text());cookie=login.headers.get('set-cookie').split(';')[0];
  await okJson('/api/refresh',{});
  let refreshed=false;for(let i=0;i<240;i++){const status=await okJson('/api/refresh-status');if(!status.running){assert.equal(status.error,null);refreshed=true;break;}await delay(250);}assert.ok(refreshed,'refresh');

  browser=await chromium.launch({headless:true,args:['--no-sandbox']});
  const context=await browser.newContext({viewport:{width:1600,height:960},deviceScaleFactor:shot?2:1,reducedMotion:'reduce'}),split=cookie.indexOf('=');
  await context.addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:base,httpOnly:true}]);
  await context.addInitScript(()=>{for(const key of ['bl.releaseNotes.lastSeenStable.v1','bl.user.moderator.bl.releaseNotes.lastSeenStable.v1'])localStorage.setItem(key,'99.0.0');});
  page=await context.newPage();const errors=[];page.setDefaultTimeout(20000);
  page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.dismiss());
  await page.route('https://**',route=>route.abort());
  await page.goto(base+'/?module=cp',{waitUntil:'domcontentloaded',timeout:120000});
  await page.waitForFunction(()=>window.BLPerf&&typeof switchTab==='function',null,{timeout:120000});
  await page.getByText(/Buyer Log'a devam et|Continue to Buyer Log/).click({timeout:8000}).catch(()=>{});
  await page.waitForFunction(()=>!document.getElementById('blBootGuard'),null,{timeout:60000});
  await page.evaluate(()=>document.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close()));
  await page.evaluate(()=>{applyLanguage('tr');switchTab('cp');});
  await page.waitForFunction(()=>state.cp&&Array.isArray(state.cp.rows)&&state.cp.rows.length>0&&document.querySelector('#cpTable tbody tr'),null,{timeout:60000});
  assert.equal(await page.evaluate(()=>Boolean(window.BLCpRoadView)),false,'Yol görünümü seçilmeden yüklenmez');
  // Demo veride model görseli yok: ilk üç satıra CP tablosunun görsel kaynağından sentetik görsel verilir.
  const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=120;c.height=150;const x=c.getContext('2d');x.fillStyle='#ebeff3';x.fillRect(0,0,120,150);x.fillStyle='#356a96';x.fillRect(22,18,76,114);x.fillStyle='#81523e';x.fillRect(22,18,76,22);return c.toDataURL('image/png');});
  await page.route('**/api/collection-images/road-demo**',route=>route.fulfill({contentType:'image/png',body:Buffer.from(png.split(',')[1],'base64')}));
  await page.evaluate(()=>{const base=window.tableRowImageSource;window.tableRowImageSource=row=>{const r=base(row);return tableRangeVisibleRows('cp').indexOf(row)<3?{...r,has:true,source:'/api/collection-images/road-demo'}:r;};});

  // Arama bir sabitlenen siparişi buluyor, diğeri filtre dışında. Sayfalanan bölüm boş.
  const pin=await page.evaluate(()=>{
    const rows=tableRangeVisibleRows('cp'),row=rows[2];
    rowPinToggleRows('cp',[row,rows[3]]);
    return {key:lineKeyOfRow(row),code:String(lineCodeOfRow(row))};
  });
  await page.fill('#cpSearch',pin.code);
  await page.waitForFunction(key=>{
    const rows=document.getElementById('cpTable')._blRenderedRows;
    return tableRangeVisibleRows('cp').length===0&&rows.length===1&&lineKeyOfRow(rows[0])===key;
  },pin.key);
  await page.evaluate(()=>document.querySelector('[data-cp-road-toggle]').click());
  await page.waitForFunction(()=>document.querySelector('.cpRoadLane,.cpRoadEmpty'));
  assert.deepEqual(await page.locator('.cpRoadLane').evaluateAll(nodes=>nodes.map(n=>n.dataset.roadRef)),[pin.key]);
  assert.match(await page.locator('[data-road-count]').innerText(),/^1 \/ 1 /);
  await page.fill('#cpSearch','');
  await page.waitForFunction(()=>{
    const rows=document.getElementById('cpTable')._blRenderedRows,lanes=document.querySelectorAll('.cpRoadLane');
    return rows.length>2&&lanes.length===rows.length&&rows.every((row,i)=>lineKeyOfRow(row)===lanes[i].dataset.roadRef);
  });
  await page.click('[data-road-exit]');
  await page.evaluate(()=>rowPinStore().unpin('orders',rowPinQueryKeys()));
  await page.waitForFunction(()=>!document.querySelector('#cpTable .blPinBand'));

  // Rapor görünümünü aç, sonra Yol: Rapor kapanmalı.
  await page.evaluate(()=>document.querySelector('[data-table-report="cp"]').click());
  await page.waitForFunction(()=>window.BLTableReportInline?.isActive('cp'));
  await page.evaluate(()=>document.querySelector('[data-cp-road-toggle]').click());
  await page.waitForFunction(()=>window.BLCpRoadView?.isActive()&&document.querySelectorAll('.cpRoadLane').length>0,null,{timeout:30000});
  assert.equal(await page.evaluate(()=>window.BLTableReportInline.isActive('cp')),false,'Yol açılınca Rapor kapanır');
  await page.waitForFunction(()=>!document.querySelector('.cpRoadState'),null,{timeout:20000});
  // Şeritler kare kare yazılır (kare başına en fazla 6): görünen her satırın şeridi tamamlanınca ölç.
  await page.waitForFunction(()=>document.querySelectorAll('.cpRoadLane').length===new Set(tableRangeVisibleRows('cp').map(row=>lineKeyOfRow(row))).size,null,{timeout:20000});
  // Grafik: lojistik akışındaki çizgi + kare düğüm dili, süreç başına ayrı renk.
  const view=await page.evaluate(()=>{
    const segs=[...document.querySelectorAll('.cpRoadLane .cpRoadSeg')];
    const phaseOf=el=>[...el.classList].find(c=>c.startsWith('is-p-'));
    // Sürecin rengi: yürünen kısımda dolgu, plan kısmında noktalı çizginin rengi (ikisi aynı grafik tonu).
    const colors={};for(const el of segs){const p=phaseOf(el);if(p&&!colors[p])colors[p]=el.classList.contains('is-done')?getComputedStyle(el).backgroundColor:getComputedStyle(el).color;}
    // Üretim → Ex-F. sonrası geçişi tam Ex-Factory taşında.
    const boundary=[...document.querySelectorAll('.cpRoadLane')].map(lane=>{const exf=lane.querySelector('[data-road-node="exFactory"]'),post=lane.querySelector('.cpRoadSeg.is-p-logistics');return exf&&post?{exf:parseFloat(exf.style.left),post:parseFloat(post.style.left)}:null;}).filter(Boolean);
    const node=document.querySelector('.cpRoadLane .cpRoadNode'),track=document.querySelector('.cpRoadLane .cpRoadTrack');
    return {
      lanes:document.querySelectorAll('.cpRoadLane').length,rows:tableRangeVisibleRows('cp').length,
      tableHidden:getComputedStyle(document.getElementById('cpTable')).display==='none',
      pressed:document.querySelector('[data-cp-road-toggle]').getAttribute('aria-pressed'),
      ticks:document.querySelectorAll('.cpRoadAxisRow .cpFlowTickLabel').length,
      tickText:document.querySelector('.cpRoadAxisRow .cpFlowTickLabel')?.textContent||'',
      nodes:document.querySelectorAll('.cpRoadLane .cpRoadNode').length,segments:segs.length,
      phases:[...new Set(segs.map(phaseOf))].sort(),colors,boundary,
      legend:[...document.querySelectorAll('.cpRoadLegend [class*="is-p-"]')].map(el=>el.className+':'+el.textContent),
      dotted:segs.filter(s=>s.classList.contains('is-next')).length,
      nodeBox:node?{w:node.getBoundingClientRect().width,h:node.getBoundingClientRect().height,radius:getComputedStyle(node).borderRadius}:null,
      trackH:track?track.getBoundingClientRect().height:0,
      results:document.querySelectorAll('.cpRoadLane .cpRoadResult').length,
      thumbs:document.querySelectorAll('.cpRoadLane .cpRoadThumb img[data-bl-thumb="1"]').length,
      thumbsWithImage:document.querySelectorAll('.cpRoadLane .cpRoadThumb img[data-bl-thumb="1"][data-src]:not([data-src=""])').length,
      bands:document.querySelectorAll('.cpRoadLane .cpRoadBand').length,notice:document.querySelector('[data-road-notice]').textContent,
      title:document.querySelector('[data-road-title]').textContent,hint:document.querySelector('[data-road-hint]').textContent,
    };
  });
  assert.ok(view.lanes>0&&view.lanes<=view.rows,'şerit sayısı görünen satırlardan gelir');
  assert.equal(await page.evaluate(()=>new Set([...document.querySelectorAll('.cpRoadLane')].map(el=>el.dataset.roadRef)).size),view.lanes,'her satır tek şerit (yerinde güncellemede çift şerit kalmaz)');
  assert.ok(view.tableHidden,'tablo gizlenir');
  const hostBox=await page.evaluate(()=>{const host=document.querySelector('[data-cp-road-view]'),wrap=host.parentElement,h=host.getBoundingClientRect(),w=wrap.getBoundingClientRect(),css=getComputedStyle(host);return {contain:css.contain,fill:Math.abs(h.height-wrap.clientHeight)<=1&&h.height>200,scrolls:host.scrollHeight>host.clientHeight,wrapScrolls:wrap.scrollHeight>wrap.clientHeight+1};});
  assert.ok(hostBox.contain.includes('strict')||hostBox.contain.includes('size'),'yol kutusu yerleşim sınırıdır');
  assert.ok(hostBox.fill&&hostBox.scrolls&&!hostBox.wrapScrolls,'yol tablo alanını doldurur ve kendi içinde kayar: '+JSON.stringify(hostBox));assert.equal(view.pressed,'true');assert.equal(view.title,'Yol görünümü');
  assert.ok(view.ticks>=2&&view.nodes>=view.lanes&&view.segments>=view.lanes&&view.results===view.lanes,'eksen, taş, yol ve sonuç sütunu çizilir');
  assert.match(view.tickText,/^\d{2}\.\d{2}\.\d{2}$/,'eksen GG.AA.YY');
  assert.equal(view.thumbs,view.lanes,'her şeritte model görseli (yoksa kimlikli yer tutucu)');
  assert.ok(view.thumbsWithImage>=3,'görseli olan model gerçek kaynağıyla basılır');
  // Veri değişmeden yeniden çizim: şeritlere dokunulmaz (yalnız değişen şerit yazılır).
  const untouched=await page.evaluate(async()=>{
    const before=[...document.querySelectorAll('.cpRoadLane')];
    window.BLCpRoadView.schedule();await new Promise(r=>setTimeout(r,800));
    const after=[...document.querySelectorAll('.cpRoadLane')];
    return before.length===after.length&&before.every((el,i)=>el===after[i]&&el.isConnected);
  });
  assert.ok(untouched,'değişmeyen şerit yeniden yazılmaz');
  const thumb=page.locator('.cpRoadLane .cpRoadThumb img[data-src*="road-demo"]').first();
  await page.waitForFunction(()=>{const img=document.querySelector('.cpRoadLane .cpRoadThumb img[data-src*="road-demo"]');return img&&img.complete&&img.naturalWidth===120&&!/^data:image\/svg/.test(img.currentSrc||img.src);},null,{timeout:15000});
  const thumbBox=await thumb.boundingBox();
  assert.ok(thumbBox.width>=36&&thumbBox.height>=44&&thumbBox.height<=60,'görsel şerit içinde okunur boyda: '+JSON.stringify(thumbBox));
  await thumb.hover();
  await page.waitForSelector('#kolImgPopup',{state:'visible',timeout:8000});
  await page.mouse.move(5,5);
  assert.ok(view.nodeBox&&view.nodeBox.w===10&&view.nodeBox.h===10&&view.nodeBox.radius==='0px','kare düğüm (lojistik akışı)');
  assert.equal(view.trackH,64,'yol yüksekliği lojistik akışıyla aynı');
  // İki süreç rengi (2026-12-19): Ex-F.'ye kadar Üretim, sonrası lojistik + satış tek karşıt renk; Geliştirme yok.
  assert.ok(view.phases.every(p=>['is-p-production','is-p-logistics','is-p-sales'].includes(p)),'yalnız Üretim / Lojistik / Satış bölümleri: '+view.phases);
  const post=[view.colors['is-p-logistics'],view.colors['is-p-sales']].filter(Boolean);
  assert.ok(view.colors['is-p-production']&&post.length,'Üretim ve Ex-F. sonrası çizilir: '+JSON.stringify(view.colors));
  assert.ok(post.every(c=>c===post[0])&&post[0]!==view.colors['is-p-production'],'Ex-F. sonrası tek renk, Üretimden ayrı: '+JSON.stringify(view.colors));
  assert.deepEqual(view.legend,['is-p-production:Üretim','is-p-post:Ex-F. sonrası'],'lejant iki süreç');
  assert.ok(view.boundary.length>0&&view.boundary.every(b=>Math.abs(b.exf-b.post)<0.05||b.post<=0.01),'Ex-F. sonrası Ex-Factory taşında başlar: '+JSON.stringify(view.boundary.slice(0,5)));
  assert.ok(view.dotted>0,'gelecek kısım noktalı');
  assert.match(view.notice,/örnek T&A şablonundan/);assert.match(view.hint,/Taşa tıkla/);

  const laneSel=ref=>`.cpRoadLane[data-road-ref="${ref}"]`;
  const ref=await page.evaluate(()=>document.querySelector('.cpRoadLane [data-road-add]').closest('.cpRoadLane').dataset.roadRef);
  const identity=await page.evaluate(ref=>{const row=tableRangeVisibleRows('cp').find(r=>lineKeyOfRow(r)===ref);return {orderCode:lineCodeOfRow(row),...lineIdentity(row)};},ref);
  const read=async()=>((await okJson('/api/cp-road/milestones/read',{items:[{ref,...identity}]})).items[0]||{}).milestones||{};
  const popSel='.cpRoadPop';
  const popDate=f=>page.locator(`${popSel} input[type="date"][data-f="${f}"]:not(.dateKeyboardInput)`);
  const popText=f=>page.locator(`${popSel} input.dateKeyboardInput[data-f="${f}"]`);
  const closed=()=>page.waitForSelector(popSel,{state:'detached'});

  // Boş sonuçtan çıkış ve klavye: ilk kayıp zaman henüz girilmedi.
  const roadFilter=key=>page.locator(`[data-road-filter="${key}"]`);
  assert.equal(await roadFilter('lost').count(),1);
  await roadFilter('lost').press('Enter');
  await page.locator('.cpRoadEmpty').waitFor();
  assert.equal(await roadFilter('lost').getAttribute('aria-pressed'),'true');
  await page.keyboard.press('Space');
  await page.waitForFunction(n=>document.querySelectorAll('.cpRoadLane').length===n,view.lanes);

  // 1) "+ Taş ekle" → kutuda çipler → Final inspection → Bitiş (tarih bugün önerilir) + not → Enter.
  await page.locator(`${laneSel(ref)} [data-road-add]`).click();
  await page.waitForSelector(`${popSel} [data-pop-add="inspection"]`);
  const addHead=await page.locator(`${popSel} .cpRoadPopHead b`).textContent();
  assert.match(addHead,/Taş ekle · \d{2}\.\d{2}\.\d{2}/);
  await page.click(`${popSel} [data-pop-add="inspection"]`);
  await page.waitForSelector(`${popSel} [data-pop-status="done"]`);
  const productionCountry=await page.evaluate(ref=>BLProductionCalendarRuntime.rowCountry(tableRangeVisibleRows('cp').find(row=>lineKeyOfRow(row)===ref),'cp'),ref);
  for(const field of ['start','date','target']){
    const input=popText(field);
    assert.equal(await input.getAttribute('data-exf-cal-country')||'',productionCountry);
    await input.fill('10.10.26');
    await input.locator('..').locator('.datePickerBtn').click();
    const holiday=page.locator('.dateCalendarPopup [data-cal-date="2026-10-29"][data-cal-tr]');
    await holiday.waitFor();
    assert.match(await holiday.getAttribute('aria-label'),/Resmi tatil/);
    await holiday.click();
    assert.equal(await popDate(field).inputValue(),'2026-10-29');
  }
  assert.deepEqual(await page.locator(popSel+' [data-pop-status]').allTextContents(),['Başlangıç','Devam Etmekte','Bitiş','Reddedildi']);
  await page.click(`${popSel} [data-pop-status="done"]`);
  assert.equal(await page.getAttribute(`${popSel} [data-pop-status="done"]`,'aria-pressed'),'true');
  assert.match(await popDate('date').inputValue(),/^\d{4}-\d{2}-\d{2}$/,'tarih önerilir');
  await page.fill(`${popSel} input[data-f="note"]`,'AQL 2.5 — ölçü');
  await page.press(`${popSel} input[data-f="note"]`,'Enter');
  await closed();
  let saved=await read();
  assert.equal(saved.inspection.status,'done');
  assert.equal(saved.inspection.date,'2026-10-29');
  // Önceki istemciden gelen başarısız sonuç da uyarısını ve geçmişini korur.
  await okJson('/api/cp-road/milestones',{items:[{...identity,changes:{inspection:{base:saved.inspection,next:{date:saved.inspection.date,status:'failed',note:saved.inspection.note}}}}]});
  await page.evaluate(()=>BLCpRoadView.invalidate());
  saved=await read();
  assert.equal(saved.inspection.status,'failed');assert.equal(saved.inspection.note,'AQL 2.5 — ölçü');assert.ok(saved.inspection.byName?.length>0);
  await page.waitForFunction(sel=>document.querySelector(sel+' [data-road-node="inspection"].is-late'),laneSel(ref));
  await page.waitForFunction(sel=>document.querySelector(sel+' .cpRoadResult small.is-late')&&document.querySelector(sel).classList.contains('is-late'),laneSel(ref));

  // 2) Yolda boş yere tıkla → o tarihte ekle → Dummy PO; tarih elle OPD öncesine yazılır.
  const spot=await page.evaluate(sel=>{
    const track=document.querySelector(sel+' .cpRoadTrack'),r=track.getBoundingClientRect();
    const xs=[...track.querySelectorAll('[data-road-node]')].map(n=>{const b=n.getBoundingClientRect();return b.left+b.width/2;});
    for(let f=.06;f<.95;f+=.01){const x=r.left+f*r.width;if(xs.every(v=>Math.abs(v-x)>16))return {x,y:r.top+r.height/2};}
    return null;
  },laneSel(ref));
  assert.ok(spot,'yolda boş yer bulunur');
  await page.mouse.click(spot.x,spot.y);
  await page.waitForSelector(`${popSel} [data-pop-add="dummyPo"]`);
  assert.equal(await page.locator(`${popSel} [data-pop-add="inspection"]`).count(),0,'mevcut kaydın kimliği tekrar kullanılmaz');
  assert.equal(await page.innerText(popSel+' [data-pop-add="inspection_2"]'),'2. Final');
  await page.click(`${popSel} [data-pop-add="dummyPo"]`);
  await page.waitForSelector(`${popSel} [data-pop-save]`);
  assert.match(await popDate('date').inputValue(),/^\d{4}-\d{2}-\d{2}$/,'tıklanan gün tarihe yazılır');
  await popText('date').fill('05.01.26');await popText('date').press('Tab');
  await page.click(`${popSel} [data-pop-save]`);
  await closed();
  saved=await read();
  assert.equal(saved.dummyPo.date,'2026-01-05');assert.equal(saved.inspection.note,'AQL 2.5 — ölçü');

  // 3) Geçersiz: fabrika kapanışının yalnız başlangıcı → kutuda hata, hiçbir şey yazılmaz.
  await page.locator(`${laneSel(ref)} [data-road-add]`).click();
  await page.click(`${popSel} [data-pop-add="closure"]`);
  await page.waitForSelector(`${popSel} input[type="date"][data-f="until"]`);
  await popDate('until').evaluate(input=>{input.value='';input.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.click(`${popSel} [data-pop-save]`);
  await page.waitForSelector(`${popSel} .cpRoadPopMsg.is-late`);
  assert.equal((await read()).closure,undefined,'hatalı kayıt yazılmaz');
  // Yazılmış değer varken dışarı tıklama kutuyu kapatmaz, uyarır; Esc vazgeçer.
  await page.mouse.click(spot.x,spot.y);
  await page.waitForSelector(`${popSel} .cpRoadPopMsg.is-warn`);
  assert.equal(await page.locator(`${popSel} [data-pop-add]`).count(),0,'dışarı tıklama yeni kutu açmaz');
  await page.keyboard.press('Escape');
  await closed();

  // 4) Sürükle: Dummy PO taşını sağa çek → kutu yeni tarihle açılır (kayıt yok) → Kaydet.
  const dummy=page.locator(`${laneSel(ref)} [data-road-node="dummyPo"]`);
  const box=await dummy.boundingBox();assert.ok(box,'Dummy PO yolda');
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
  for(let i=1;i<=6;i++)await page.mouse.move(box.x+box.width/2+i*10,box.y+box.height/2);
  assert.match(await page.locator(`${laneSel(ref)} .cpRoadDragTip`).textContent(),/^\d{2}\.\d{2}\.\d{2} \(\+\d+ g\)$/,'sürüklerken tarih ve fark görünür');
  await page.mouse.up();
  await page.waitForSelector(`${popSel} [data-pop-save]`);
  const dragged=await popDate('date').inputValue();
  assert.ok(dragged>'2026-01-05','sürüklenen tarih ileri');
  assert.equal((await read()).dummyPo.date,'2026-01-05','bırakmak tek başına kaydetmez');
  await page.click(`${popSel} [data-pop-save]`);
  await closed();
  assert.equal((await read()).dummyPo.date,dragged);

  // 5) Başka cihaz kumaşı yazarken bu kullanıcı yalnız LD'yi girer: kumaş korunur.
  await page.locator(`${laneSel(ref)} [data-road-add]`).click();
  await page.click(`${popSel} [data-pop-add="ld"]`);
  await page.waitForSelector(`${popSel} [data-pop-status="done"]`);
  await okJson('/api/cp-road/milestones',{items:[{...identity,changes:{fabric:{base:null,next:{date:'2026-02-01',status:'done',note:'başka cihaz'}}}}]});
  await page.click(`${popSel} [data-pop-status="done"]`);
  await page.fill(`${popSel} input[data-f="note"]`,'Pantone 19-4052 onaylı');
  await page.click(`${popSel} [data-pop-save]`);
  await closed();
  saved=await read();
  assert.equal(saved.fabric.note,'başka cihaz','başkasının kaydı ezilmez');assert.equal(saved.ld.status,'done');

  // 6) Aynı taş eşzamanlı: taşa tıkla, yaz; başka cihaz kaydeder → canlı yenileme yazılanı silmez,
  //    Kaydet çakışmayı gösterir, ikinci Kaydet bilinçli üzerine yazar.
  await page.waitForSelector(`${laneSel(ref)} [data-road-node="inspection"]`);
  await page.locator(`${laneSel(ref)} [data-road-node="inspection"]`).press('Enter');
  await page.waitForSelector(`${popSel} [data-pop-save]`);
  assert.equal(await page.inputValue(`${popSel} input[data-f="note"]`),'AQL 2.5 — ölçü','taşa tıklayınca kendi kaydı açılır');
  await page.fill(`${popSel} input[data-f="note"]`,'AQL 2.5 — tekrar');
  await okJson('/api/cp-road/milestones',{items:[{...identity,changes:{inspection:{base:saved.inspection,next:{date:'2026-03-01',status:'done',note:'re-inspection geçti'}}}}]});
  await page.waitForTimeout(1500);
  assert.equal(await page.inputValue(`${popSel} input[data-f="note"]`),'AQL 2.5 — tekrar','canlı yenileme yazılanı silmez');
  await page.click(`${popSel} [data-pop-save]`);
  await page.waitForSelector(`${popSel} .cpRoadPopMsg.is-warn`);
  assert.match(await page.locator(`${popSel} .cpRoadPopMsg`).textContent(),/başkası değiştirdi/);
  assert.equal((await read()).inspection.note,'re-inspection geçti','çakışmada yazılmaz');
  await page.click(`${popSel} [data-pop-save]`);
  await closed();
  saved=await read();
  assert.equal(saved.inspection.note,'AQL 2.5 — tekrar');assert.ok(saved.inspection.history.length>=1,'önceki durum geçmişte');

  // 6b) Kayıp zaman: LD kutusundan "+ Kayıp zaman" → aralık önerilir, süreç LD; kaydet → yolda kırmızı bant.
  await page.locator(`${laneSel(ref)} [data-road-node="ld"]`).press('Enter');
  await page.waitForSelector(`${popSel} [data-pop-lost]`);
  await page.click(`${popSel} [data-pop-lost]`);
  await page.waitForSelector(`${popSel} select[data-f="process"]`);
  assert.equal(await page.locator(`${popSel} .cpRoadPopHead b`).textContent(),'Kayıp zaman');
  assert.equal(await page.inputValue(`${popSel} select[data-f="process"]`),'ld','süreç açıldığı taş');
  const lostFrom=await popDate('date').inputValue(),lostTo=await popDate('until').inputValue();
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(lostFrom)&&lostTo>=lostFrom,'aralık önerilir: '+lostFrom+' – '+lostTo);
  await page.fill(`${popSel} input[data-f="note"]`,'Lab dip tekrar');
  await page.click(`${popSel} [data-pop-save]`);
  await closed();
  saved=await read();
  assert.deepEqual([saved.lost1.process,saved.lost1.note,saved.lost1.date,saved.lost1.until],['ld','Lab dip tekrar',lostFrom,lostTo]);
  await page.waitForSelector(`${laneSel(ref)} .cpRoadPeriod.is-lost[data-road-node="lost1"]`);
  const lostView=await page.evaluate(sel=>{const lane=document.querySelector(sel),band=lane.querySelector('.cpRoadPeriod.is-lost');
    return {title:band.title,bg:getComputedStyle(band).backgroundColor,danger:getComputedStyle(document.documentElement).getPropertyValue('--ui-danger').trim(),
      labels:[...lane.querySelectorAll('.cpRoadNodeLabel')].map(el=>el.textContent),detail:lane.querySelector('.cpRoadResult').textContent};},laneSel(ref));
  assert.match(lostView.title,/^Kayıp zaman · LD onayı: \d{2}\.\d{2}\.\d{2} – \d{2}\.\d{2}\.\d{2} · \d+ g · Lab dip tekrar$/);
  assert.match(lostView.detail,/kayıp zaman \d+ g/,'şerit özeti toplam kaybı yazar');
  assert.notEqual(lostView.bg,'rgba(0, 0, 0, 0)','kırmızı bant boyanır');
  // "+ Taş ekle" → Kayıp zaman (ikinci aralık) → bitiş ve süreç seçilir.
  await page.locator(`${laneSel(ref)} [data-road-add]`).click();
  await page.waitForSelector(`${popSel} [data-pop-add="lost2"]`);
  assert.equal(await page.locator(`${popSel} [data-pop-add^="lost"]`).count(),1,'tek kayıp zaman çipi (ilk boş kimlik)');
  await page.click(`${popSel} [data-pop-add="lost2"]`);
  await page.waitForSelector(`${popSel} select[data-f="process"]`);
  const start=await popDate('date').inputValue(),[y,mo,d]=start.split('-').map(Number),end=new Date(Date.UTC(y,mo-1,d+6));
  await popText('until').fill(String(end.getUTCDate()).padStart(2,'0')+'.'+String(end.getUTCMonth()+1).padStart(2,'0')+'.'+String(end.getUTCFullYear()).slice(2));
  await popText('until').press('Tab');
  await page.selectOption(`${popSel} select[data-f="process"]`,'fabric');
  await page.click(`${popSel} [data-pop-save]`);
  await closed();
  saved=await read();
  assert.equal(saved.lost2.process,'fabric');assert.equal(saved.lost2.until,end.toISOString().slice(0,10));
  await page.waitForSelector(`${laneSel(ref)} .cpRoadPeriod.is-lost[data-road-node="lost2"]`);
  // Sistem taşının (salt okunur) kutusundan da kayıp zaman açılır.
  await page.locator(`${laneSel(ref)} .cpRoadNode[data-road-node="exFactory"]`).press('Enter');
  await page.waitForSelector(`${popSel} [data-pop-lost]`);
  await page.click(`${popSel} [data-pop-lost]`);
  await page.waitForSelector(`${popSel} select[data-f="process"]`);
  assert.equal(await page.inputValue(`${popSel} select[data-f="process"]`),'exFactory');
  await page.keyboard.press('Escape');await closed();
  assert.equal((await read()).lost3,undefined,'vazgeçilen kayıp zaman yazılmaz');

  // 7) Sistem tarihi (ör. OPD) salt okunur bilgi kutusu açar.
  const fact=page.locator(`${laneSel(ref)} .cpRoadNode.is-fact`).first();
  if(await fact.count()){
    await fact.press('Enter');
    await page.waitForSelector(`${popSel} .cpRoadPopLine`);
    assert.equal(await page.locator(`${popSel} [data-pop-save]`).count(),0,'sistem tarihi düzenlenmez');
    await page.keyboard.press('Escape');await closed();
  }

  // T&A şablonu: PPS ofseti −25, kaydet → ekip kuralı; örnek uyarısı kalkar.
  await page.click('[data-road-template]');
  await page.waitForSelector('.cpRoadTplModal [data-road-tpl-save]:not([disabled])');
  await page.locator('.cpRoadTplModal [data-road-tpl-id="pps"] input[data-t="offset"]').fill('-25');
  await page.click('.cpRoadTplModal [data-road-tpl-save]');
  await page.waitForSelector('.cpRoadTplModal',{state:'detached'});
  const tpl=await okJson('/api/cp-road/template');
  assert.equal(tpl.example,false);assert.deepEqual(tpl.template.items.pps,{anchor:'exFactory',offset:-25});
  await page.waitForFunction(()=>!/örnek T&A/.test(document.querySelector('[data-road-notice]').textContent));

  const settle=()=>page.waitForFunction(()=>document.querySelectorAll('.cpRoadLane').length===new Set(tableRangeVisibleRows('cp').map(row=>lineKeyOfRow(row))).size&&[...document.querySelectorAll('.cpRoadLane')].every((el,i)=>el.dataset.roadRef===lineKeyOfRow(tableRangeVisibleRows('cp').filter((r,j,a)=>a.findIndex(x=>lineKeyOfRow(x)===lineKeyOfRow(r))===j)[i])),null,{timeout:20000});
  // Kaydırmada üst çubuk ve eksen görünür kalır; düğmeler tıklanabilir.
  const sticky=await page.evaluate(async()=>{
    const host=document.querySelector('[data-cp-road-view]'),bar=host.querySelector('.cpRoadBar'),axis=host.querySelector('.cpRoadAxisRow'),cols=host.querySelector('[data-road-columns]');
    host.scrollTop=host.scrollHeight;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const h=host.getBoundingClientRect(),b=bar.getBoundingClientRect(),a=axis.getBoundingClientRect(),c=cols.getBoundingClientRect();
    const out={scrolled:host.scrollTop,barTop:Math.round(b.top-h.top),axisBelowBar:a.top>=b.bottom-1,colsHit:document.elementFromPoint(c.left+c.width/2,c.top+c.height/2)?.closest('[data-road-columns]')===cols};
    host.scrollTop=0;return out;
  });
  assert.ok(sticky.scrolled>0&&Math.abs(sticky.barTop)<=1&&sticky.axisBelowBar&&sticky.colsHit,'üst çubuk ve eksen kaydırmada görünür: '+JSON.stringify(sticky));

  // Sağ sütun: tablonun STATUS hücresi (aynı metin, aynı başlık).
  const statuses=await page.evaluate(()=>{const col=COLS_BY_TABLE.cp.find(c=>c.k==='STATUS');return [...document.querySelectorAll('.cpRoadLane')].map(lane=>{const row=tableRangeVisibleRows('cp').find(r=>lineKeyOfRow(r)===lane.dataset.roadRef);return {key:document.querySelector('.cpRoadHead.is-end').textContent,label:tableColumnLabel('cp',col),road:[...lane.querySelectorAll('.cpRoadStatus .badge')].map(b=>b.textContent.replace(/\s+/g,' ').trim()).join(' | '),table:cellPlainText(col,row,null)};});});
  assert.ok(statuses.length>0&&statuses.every(s=>s.key===s.label&&s.road&&s.road===s.table),'sağ sütun tablodaki Status: '+JSON.stringify(statuses.filter(s=>!(s.key===s.label&&s.road&&s.road===s.table)).slice(0,3)));

  // Sistem taşları satırın aşamasını izler: üretimdeki siparişte Ex-F. gerçekleşmiş görünmez; tarihi geçtiyse
  // gecikmiştir. Orijinal Ex-F. "Hedef" değil "Original Ex-Factory" diye yazılır.
  const exf=await page.evaluate(()=>[...document.querySelectorAll('.cpRoadLane')].map(lane=>{const row=tableRangeVisibleRows('cp').find(r=>lineKeyOfRow(r)===lane.dataset.roadRef);const node=lane.querySelector('.cpRoadNode[data-road-node="exFactory"]');return node&&{stage:cpRoadStage(row),cls:node.className,title:node.title,past:BLCpRoad.isoDate(row['Ex-factory'])<new Date().toISOString().slice(0,10)};}).filter(Boolean));
  const inProduction=exf.filter(item=>item.stage==='PRODUCTION');
  assert.ok(inProduction.length>0,'demo verisinde üretimdeki sipariş var');
  assert.ok(inProduction.every(item=>!/\bis-done\b/.test(item.cls)&&/\bis-(overdue|planned)\b/.test(item.cls)),'üretimdeki siparişte Ex-F. gerçekleşmedi: '+JSON.stringify(inProduction.filter(item=>/\bis-done\b/.test(item.cls)).slice(0,2)));
  assert.ok(inProduction.filter(item=>item.past).every(item=>/\bis-overdue\b/.test(item.cls)&&/\bis-late\b/.test(item.cls)&&/\bis-target\b/.test(item.cls)),'tarihi geçmiş Ex-F. gecikmiş (içi boş, kırmızı)');
  assert.ok(exf.every(item=>!/Hedef|Target/.test(item.title)),'Ex-F. taşında "Hedef/Target" yazmaz: '+JSON.stringify(exf.filter(item=>/Hedef|Target/.test(item.title)).slice(0,2)));
  assert.ok(exf.some(item=>/Original Ex-Factory \d/.test(item.title)),'revize Ex-F. orijinal tarihi "Original Ex-Factory" diye gösterir');

  // Ana tarihler kendi renginde ve büyük: Ex-F. / yükleme onayı aynı renk, MB ve Retail ayrı; geç olanın iç karesi kırmızı.
  const keys=await page.evaluate(()=>{
    const color=(el,pseudo)=>getComputedStyle(el,pseudo||null).backgroundColor;
    const first=id=>document.querySelector(`.cpRoadLane .cpRoadNode[data-road-node="${id}"]`);
    const out={};
    for(const id of ['exFactory','loading','inStore','retail']){const el=first(id);out[id]=el&&{cls:el.className,bg:color(el),w:el.getBoundingClientRect().width};}
    const late=document.querySelector('.cpRoadLane .cpRoadNode.is-key.is-late');
    out.late=late&&{inner:color(late,'::after'),danger:getComputedStyle(document.documentElement).getPropertyValue('--ui-danger').trim()};
    const mark=document.querySelector('.cpRoadLane .cpFlowMark.is-retail');out.mark=mark&&color(mark);
    out.legend=[...document.querySelectorAll('.cpRoadLegend .is-key')].map(el=>({text:el.textContent,bg:color(el.querySelector('i'))}));
    return out;
  });
  for(const id of ['exFactory','loading','inStore','retail'])assert.ok(keys[id]&&/\bis-key\b/.test(keys[id].cls)&&Math.round(keys[id].w)===14,id+' ana tarih işareti 14 px: '+JSON.stringify(keys[id]));
  assert.equal(keys.exFactory.bg,keys.loading.bg,'Ex-F. ve yükleme onayı aynı renk');
  assert.equal(new Set([keys.exFactory.bg,keys.inStore.bg,keys.retail.bg]).size,3,'Ex-F., MB ve Retail ayrı renk: '+JSON.stringify(keys));
  assert.ok(keys.late&&keys.late.inner!=='rgba(0, 0, 0, 0)','geç ana tarihin iç karesi durum rengi: '+JSON.stringify(keys.late));
  assert.ok(keys.mark&&keys.mark!==keys.late.inner,'yoldaki Retail çizgisi geç kırmızısı değil');
  assert.deepEqual(keys.legend.map(item=>item.text),['Ex-F. / Yükleme onayı','MB','Retail']);
  assert.equal(new Set(keys.legend.map(item=>item.bg)).size,3,'lejant üç ana tarih rengini gösterir');

  // Sipariş özeti: varsayılan alanlar; Sütunlar kutusundan alan eklenir / çıkarılır (kullanıcı başına kayıt).
  const fieldsOf=()=>page.evaluate(ref=>document.querySelector(`.cpRoadLane[data-road-ref="${ref}"] .cpRoadFields`).textContent,ref);
  const rowValue=key=>page.evaluate(([ref,key])=>norm(tableRangeVisibleRows('cp').find(r=>lineKeyOfRow(r)===ref)[key]),[ref,key]);
  const country=await rowValue('Country'),season=await rowValue('Season'),maker=await rowValue('Manufacturer');
  assert.ok(country&&season&&maker,'demo satırında ülke, sezon, üretici var');
  const exfLabel=await page.evaluate(()=>tableColumnLabel('cp',COLS_BY_TABLE.cp.find(c=>c.k==='Ex-factory')));
  let fields=await fieldsOf();
  assert.ok(fields.includes(country)&&fields.includes(maker)&&new RegExp(exfLabel+' \\d{2}\\.\\d{2}\\.\\d{2}').test(fields)&&!fields.includes(season),'varsayılan özet: '+fields);
  await page.click('[data-road-columns]');
  await page.waitForSelector('.cpRoadCols [data-cols-key="Season"]');
  assert.equal(await page.getAttribute('[data-road-columns]','aria-expanded'),'true');
  const seasonLabel=await page.evaluate(()=>tableColumnLabel('cp',COLS_BY_TABLE.cp.find(c=>c.k==='Season')));
  await page.fill('.cpRoadCols [data-cols-search]',seasonLabel);
  assert.ok(await page.locator('.cpRoadCols [data-cols-key="Season"]').count()===1&&await page.locator('.cpRoadCols [data-cols-key="Country"]').count()===0,'arama listeyi süzer');
  await page.check('.cpRoadCols [data-cols-key="Season"] input[data-cols-field]');
  await page.fill('.cpRoadCols [data-cols-search]','');
  await page.uncheck('.cpRoadCols [data-cols-key="Manufacturer"] input[data-cols-field]');
  await page.waitForFunction(([ref,season])=>{const t=document.querySelector(`.cpRoadLane[data-road-ref="${ref}"] .cpRoadFields`).textContent;return t.includes(season);},[ref,season]);
  fields=await fieldsOf();
  assert.ok(fields.includes(season)&&!fields.includes(maker),'seçilen alan özete girer, çıkarılan düşer: '+fields);
  const savedFields=JSON.parse(await page.evaluate(()=>BLStorage.getItem('buyerlog.cpRoadFields.v1')));
  assert.ok(savedFields.includes('Season')&&!savedFields.includes('Manufacturer'),'özet kullanıcı başına kaydedilir: '+savedFields);

  // Filtre: Sütunlar kutusundaki "Filtre" tablonun başlık filtresi panelini açar; yol süzülür.
  const lanesBefore=await page.locator('.cpRoadLane').count();
  await page.click('.cpRoadCols [data-cols-key="Country"] [data-cols-filter]');
  await page.waitForSelector('.colFilterPanel .cfpItem');
  await page.click('.colFilterPanel .cfpAll[data-v="none"]');
  await page.locator('.colFilterPanel .cfpItem input').first().check();
  const picked=await page.locator('.colFilterPanel .cfpItem input').first().getAttribute('value');
  await page.click('.colFilterPanel .cfpApplySelection');
  await page.waitForFunction(picked=>tableRangeVisibleRows('cp').every(r=>norm(r.Country)===picked),picked);
  await settle();
  const filtered=await page.evaluate(()=>({lanes:document.querySelectorAll('.cpRoadLane').length,button:document.querySelector('[data-road-columns]').textContent,active:document.querySelector('[data-road-columns]').classList.contains('is-active'),mark:document.querySelector('.cpRoadCols [data-cols-key="Country"] .cpRoadColsMark')?.textContent||'',open:Boolean(document.querySelector('.cpRoadCols'))}));
  assert.ok(filtered.lanes>0&&filtered.lanes<lanesBefore,'yol tablo filtresiyle süzülür: '+JSON.stringify(filtered));
  assert.ok(filtered.button==='Sütunlar · 1 filtre'&&filtered.active&&filtered.mark==='●'&&filtered.open,'etkin filtre çubukta ve listede görünür; kutu açık kalır: '+JSON.stringify(filtered));
  // Sıralama: ↕ başlığa tıklamakla aynı döngü (artan → azalan → kapalı); yol sırası tablonunkiyle aynı.
  await page.click('.cpRoadCols [data-cols-key="Manufacturer"] [data-cols-sort]');
  await page.waitForFunction(()=>state.cpSort.key==='Manufacturer'&&state.cpSort.dir===1);
  await page.waitForFunction(()=>document.querySelector('.cpRoadCols [data-cols-key="Manufacturer"] [data-cols-sort]')?.textContent==='↑');
  await page.click('.cpRoadCols [data-cols-key="Manufacturer"] [data-cols-sort]');
  await page.waitForFunction(()=>state.cpSort.key==='Manufacturer'&&state.cpSort.dir===-1);
  // Tablo yeniden çizimi kareye bağlıdır: önce tablonun kendisi azalan sıraya geçer, sonra yol onu izler.
  await page.waitForFunction(()=>{const m=tableRangeVisibleRows('cp').map(r=>norm(r.Manufacturer));return m.length>1&&m[0]!==m[m.length-1]&&m.every((v,i)=>i===0||m[i-1].localeCompare(v,'tr')>=0);});
  await settle();
  const makers=await page.evaluate(()=>[...document.querySelectorAll('.cpRoadLane')].map(lane=>norm(tableRangeVisibleRows('cp').find(r=>lineKeyOfRow(r)===lane.dataset.roadRef).Manufacturer)));
  assert.ok(makers.length>1&&makers.every((m,i)=>i===0||makers[i-1].localeCompare(m,'tr')>=0),'yol azalan üreticiye göre sıralı: '+makers.join(','));
  await page.waitForFunction(()=>document.querySelector('.cpRoadCols [data-cols-key="Manufacturer"] [data-cols-sort]')?.textContent==='↓');
  await page.click('.cpRoadCols [data-cols-key="Manufacturer"] [data-cols-sort]');
  await page.waitForFunction(()=>state.cpSort.key===null);
  // Filtreyi temizle: yol yeniden tüm satırlar.
  await page.click('.cpRoadCols [data-cols-key="Country"] [data-cols-filter]');
  await page.click('.colFilterPanel .cfpRemoveSelection');
  await page.waitForFunction(n=>document.querySelectorAll('.cpRoadLane').length===n&&!document.querySelector('[data-road-columns]').classList.contains('is-active'),lanesBefore);
  if(shot){
    await page.click('.cpRoadCols [data-cols-key="Country"] [data-cols-filter]');
    await page.waitForSelector('.colFilterPanel .cfpItem');
    await page.screenshot({path:shot.replace(/\.png$/,'-columns.png'),clip:{x:760,y:0,width:840,height:760}});
    await page.mouse.click(40,940);
  }
  await page.keyboard.press('Escape').catch(()=>{});
  if(await page.locator('.cpRoadCols').count())await page.click('.cpRoadCols [data-cols-close]');
  await page.waitForSelector('.cpRoadCols',{state:'detached'});
  await settle();

  // T&A: işaretsiz satırın çapa/ofseti kapalı ve "—"; işaretleyince örnek ofset gelir. PLM seçeneği kaydedilir.
  const revision=(await okJson('/api/cp-road/template')).revision;
  await page.click('[data-road-template]');
  await page.waitForSelector('.cpRoadTplModal [data-t="plm"]');
  const tplRow='.cpRoadTplModal [data-road-tpl-id="pps"]';
  await page.uncheck(`${tplRow} input[data-t="on"]`);
  assert.ok(await page.locator(`${tplRow} input[data-t="offset"]`).isDisabled()&&await page.locator(`${tplRow} select[data-t="anchor"]`).isDisabled(),'işaretsiz satırın ofseti kapalı');
  assert.equal(await page.getAttribute(`${tplRow} input[data-t="offset"]`,'placeholder'),'—');
  await page.check(`${tplRow} input[data-t="on"]`);
  assert.equal(await page.inputValue(`${tplRow} input[data-t="offset"]`),'-25','yeniden işaretleyince değer korunur');
  const offsetBox=await page.locator(`${tplRow} input[data-t="offset"]`).boundingBox();
  assert.ok(offsetBox&&offsetBox.width>=60&&offsetBox.height>=16,'ofset alanı görünür: '+JSON.stringify(offsetBox));
  assert.equal(await page.isChecked('.cpRoadTplModal [data-t="plm"]'),true,'PLM numune durumu varsayılan açık');
  await page.uncheck('.cpRoadTplModal [data-t="plm"]');
  assert.match(await page.locator('.cpRoadTplModal [data-road-tpl-chk]').textContent(),/Henüz checklist yok/);
  await page.click('.cpRoadTplModal [data-road-tpl-save]');
  await page.waitForSelector('.cpRoadTplModal',{state:'detached'});
  const plmOff=await okJson('/api/cp-road/template');
  assert.equal(plmOff.template.showPlm,false);assert.equal(plmOff.revision,revision+1);

  // Kişisel checklist: tanım (checklist penceresinin yazdığı depo) → T&A'de kural → yolda taş → işaretle.
  await page.evaluate(()=>BLStorage.setItem('bl.orderChecklists.v1.defs',JSON.stringify({v:1,items:[
    {id:'chk_fabric01',name:'Kumaş geliş',formula:'=TRUE',steps:[],enabled:true},
    {id:'chk_portal01',name:'Portal upload',formula:'=TRUE',steps:['Foto','Ölçü'],enabled:true}]})));
  await page.evaluate(()=>cpChecklistEnsure());
  await page.waitForFunction(()=>document.querySelector('.cpRoadLane .cpRoadChk')?.textContent.includes('Portal upload'));
  await page.click('[data-road-template]');
  await page.waitForSelector('.cpRoadTplModal [data-road-chk-id="chk_fabric01"]');
  const chkRow='.cpRoadTplModal [data-road-chk-id="chk_fabric01"]';
  assert.ok(await page.locator(`${chkRow} input[data-t="offset"]`).isDisabled(),'kuralı olmayan checklist kapalı');
  await page.check(`${chkRow} input[data-t="on"]`);
  assert.equal(await page.inputValue(`${chkRow} input[data-t="offset"]`),'0');
  await page.fill(`${chkRow} input[data-t="offset"]`,'-30');
  if(shot)await page.locator('.cpRoadTplModal').screenshot({path:shot.replace(/\.png$/,'-template.png')});
  await page.click('.cpRoadTplModal [data-road-tpl-save]');
  await page.waitForSelector('.cpRoadTplModal',{state:'detached'});
  assert.equal((await okJson('/api/cp-road/template')).revision,revision+1,'yalnız kişisel kural değişince ekip şablonu yazılmaz');
  assert.deepEqual(JSON.parse(await page.evaluate(()=>BLStorage.getItem('bl.orderChecklists.v1.defs'))).items[0].ta,{anchor:'exFactory',offset:-30});
  await page.waitForFunction(()=>document.querySelector('.cpRoadLane [data-road-node="chk:chk_fabric01"]'),null,{timeout:10000}).catch(()=>{});
  const chkLane=await page.evaluate(()=>{const node=document.querySelector('.cpRoadLane [data-road-node="chk:chk_fabric01"]');return node?node.closest('.cpRoadLane').dataset.roadRef:'';});
  assert.ok(chkLane,'checklist yolda taş olur: '+JSON.stringify(await page.evaluate(()=>{const row=tableRangeVisibleRows('cp')[0];return {items:window.BLOrderChecklistsUI?.roadItems?.(row),loose:document.querySelector('.cpRoadLane .cpRoadChk')?.textContent,exf:row&&row['Ex-factory']};})));
  const chkNode=`${laneSel(chkLane)} [data-road-node="chk:chk_fabric01"]`;
  const chkInfo=await page.evaluate(sel=>{const n=document.querySelector(sel),lane=n.closest('.cpRoadLane'),exf=lane.querySelector('[data-road-node="exFactory"]');return {cls:n.className,title:n.title,left:parseFloat(n.style.left),exf:exf?parseFloat(exf.style.left):null,legend:[...document.querySelectorAll('.cpRoadLegend .is-chk')].map(e=>e.textContent),loose:lane.querySelector('.cpRoadChk')?.textContent||''};},chkNode);
  assert.ok(/is-chk/.test(chkInfo.cls)&&/Kumaş geliş/.test(chkInfo.title)&&/Checklist/.test(chkInfo.title),'checklist taşı: '+JSON.stringify(chkInfo));
  assert.ok(chkInfo.exf==null||chkInfo.left<chkInfo.exf,'Ex-F. −30 g hedefi Ex-F.\'den önce');
  assert.deepEqual(chkInfo.legend,['Checklist']);assert.match(chkInfo.loose,/Portal upload/);assert.doesNotMatch(chkInfo.loose,/Kumaş geliş/);
  await page.locator(chkNode).press('Enter');
  await page.waitForSelector(`${popSel} [data-pop-chk-step="1"]`);
  assert.match(await page.locator(`${popSel} .cpRoadPopHead b`).textContent(),/Kumaş geliş/);
  await page.click(`${popSel} [data-pop-chk-step="1"]`);
  await page.waitForFunction(sel=>document.querySelector(sel)?.classList.contains('is-done'),chkNode);
  const progress=JSON.parse(await page.evaluate(()=>BLStorage.getItem('bl.orderChecklists.v1.progress')));
  assert.equal(progress.p[chkLane].chk_fabric01.d,1,'işaret kişisel depoya, Checklist sütunuyla aynı kayda yazılır');
  await page.waitForSelector(`${popSel} [data-pop-chk-step="-1"]`);
  await page.keyboard.press('Escape');await closed();

  // Yakınlık ve dil.
  await page.click('[data-road-zoom-value="6"]');
  assert.equal(await page.getAttribute('[data-road-zoom-value="6"]','aria-pressed'),'true');
  await page.evaluate(()=>applyLanguage('en'));
  await page.waitForFunction(()=>document.querySelector('[data-road-title]').textContent==='Road view');
  // Eksen ve şeritler boşta hazırlanıp sonraki karede yazılır (çubuk metni hemen değişir).
  await page.waitForFunction(()=>document.querySelector('.cpRoadHead')?.textContent==='Order · style');
  const en=await page.evaluate(()=>({cols:document.querySelector('[data-road-columns]').textContent,status:document.querySelector('.cpRoadHead.is-end').textContent,exit:document.querySelector('[data-road-exit]').textContent,head:document.querySelector('.cpRoadHead').textContent,hint:document.querySelector('[data-road-hint]').textContent,legend:[...document.querySelectorAll('.cpRoadLegend [class*="is-p-"]')].map(el=>el.textContent)}));
  assert.equal(en.exit,'Back to table view');assert.equal(en.head,'Order · style');assert.match(en.hint,/Click a milestone/);
  assert.deepEqual(en.legend,['Production','After Ex-F.']);
  assert.equal(en.cols,'Columns');assert.equal(en.status,'Status');
  assert.equal(await page.locator('[data-road-ruler]').innerText(),'Ruler');
  await page.click('[data-road-zoom-value="fit"]');
  if(shot){
    await page.evaluate(()=>{applyLanguage('tr');document.querySelector('[data-cp-road-view]')?.scrollTo(0,0);});
    await page.waitForFunction(()=>document.querySelector('[data-road-title]').textContent==='Yol görünümü');
    await page.waitForTimeout(400);
    // Görünüm kaydırma alanının içindedir: öğe değil, görünen alanı çek.
    const wrap=await page.locator('.tablewrap.cpRoadMode').boundingBox();
    await page.screenshot({path:shot,clip:{x:wrap.x,y:wrap.y,width:wrap.width,height:Math.min(wrap.height,960-wrap.y)}});
    await page.locator(`${laneSel(ref)} [data-road-node="inspection"]`).press('Enter');
    await page.waitForSelector(`${popSel} [data-pop-save]`);
    const lane=await page.locator(laneSel(ref)).boundingBox(),pb=await page.locator(popSel).boundingBox();
    const y=Math.max(0,Math.min(lane.y,pb.y)-8),x=Math.max(0,Math.min(lane.x,pb.x)-8);
    await page.screenshot({path:shot.replace(/\.png$/,'-editor.png'),clip:{x,y,width:Math.min(1600-x,Math.max(lane.x+lane.width,pb.x+pb.width)-x+16),height:Math.max(lane.y+lane.height,pb.y+pb.height)-y+16}});
    await page.keyboard.press('Escape');await closed();
  }
  // Saha: Retail altı gün önce, antrepo 17 gün sonra. Yalnız demo satırını bellekte değiştir.
  const sample=await page.evaluate(()=>{
    const row=tableRangeVisibleRows('cp')[0],today=BLCpRoad.isoDate(new Date());
    Object.assign(row,{STATUS:'In Transit',_logisticSegments:[],'Retail Date':BLCpRoad.addDays(today,-6),
      'Ant. Arrival':BLCpRoad.addDays(today,17),'In-Store (Model Budget)':BLCpRoad.addDays(today,8)});
    BLCpRoadView.schedule();
    return lineKeyOfRow(row);
  });
  const sampleLane=page.locator(laneSel(sample)),retail=sampleLane.locator('[data-road-node="retail"]');
  await sampleLane.locator('[data-road-node="arrival"][title*="(+23 d)"].is-planned.is-target').waitFor();
  assert.match(await retail.getAttribute('title'),/^Retail · Past target · /);
  assert.equal(await retail.getAttribute('aria-label'),await retail.getAttribute('title'));
  assert.ok(await sampleLane.locator('[data-road-node="retail"].is-overdue.is-late.is-target').count());
  assert.equal(await sampleLane.locator('.cpRoadSeg.is-p-sales.is-done').count(),0);
  assert.match(await sampleLane.locator('.cpRoadResult').innerText(),/overdue.*Retail/s);
  await retail.press('Enter');
  await page.waitForSelector(popSel+' .cpRoadPopLine');
  assert.match(await page.locator(popSel).innerText(),/Past target.*Warehouse entry does not confirm/s);
  // Açık bilgi kutusu da yenilenir. Antrepo girişi Retail ya da MB gerçekleşmesi sayılmaz.
  await page.evaluate(()=>{
    const row=tableRangeVisibleRows('cp')[0],today=BLCpRoad.isoDate(new Date());
    const entry=BLCpRoad.addDays(today,-9);
    Object.assign(row,{STATUS:'Depoda',_logisticSegments:[{kind:'partial',partialNo:1,status:'Depoda',quantity:10,entry}],
      'In-Store (Model Budget)':BLCpRoad.addDays(today,-1)});
    BLCpRoadView.schedule();
  });
  await page.locator(popSel+' .cpRoadPopLine').filter({hasText:'completion unconfirmed'}).waitFor();
  await page.keyboard.press('Escape');await closed();
  await page.evaluate(()=>applyLanguage('tr'));
  await sampleLane.locator('[data-road-node="retail"].is-unconfirmed[title*="doğrulanmadı"]').waitFor();
  assert.ok(await sampleLane.locator('[data-road-node="arrival"].is-done[title*="−3 g"]').count(),'antrepo için tahmin yerine gerçek giriş tarihi');
  assert.ok(await sampleLane.locator('[data-road-node="inStore"].is-unconfirmed.is-target').count());
  assert.match(await sampleLane.locator('.cpRoadResult').innerText(),/Doğrulanmadı/);
  // Eş tarihli hedefler ve referans tarih, kendi etiketlerini korur.
  const setOriginal=async offset=>{
    const at=await page.evaluate(({sample,offset})=>{
      const row=tableRangeVisibleRows('cp').find(row=>lineKeyOfRow(row)===sample);
      row.Country='India';
      row['Original Ex-factory']=BLCpRoad.addDays(row['Ex-factory'],offset);
      BLCpRoadView.schedule();
      return BLCpRoad.ordinal(row['Original Ex-factory']);
    },{sample,offset});
    assert.ok(at);
    await sampleLane.locator(`[data-road-original][data-road-at="${at}"]`).waitFor();
  };
  await page.locator('[data-road-zoom-value="fit"]').click();
  await setOriginal(0);
  const originalLabel=sampleLane.locator('[data-road-label="originalExFactory"]');
  const currentLabel=sampleLane.locator('[data-road-label="exFactory"]');
  assert.match(await originalLabel.innerText(),/Orijinal Ex-F\./);
  assert.equal(await originalLabel.getAttribute('data-road-at'),await currentLabel.getAttribute('data-road-at'));
  const checkLabels=async()=>{
    await sampleLane.evaluate(el=>el.scrollIntoView({block:'center'}));
    const issues=await sampleLane.evaluate(el=>{
      const area=el.querySelector('.cpRoadTimeline').getBoundingClientRect(),out=[];
      const labels=[...el.querySelectorAll('.cpRoadLabelRows > span')];
      if(el.querySelectorAll('[data-road-node],[data-road-original]').length!==el.querySelectorAll('[data-road-label]').length)out.push('missing label');
      const rects=labels.map(label=>label.getBoundingClientRect());
      rects.forEach((r,i)=>{
        if(!r.width||!r.height||r.left<area.left-1||r.right>area.right+1||labels[i].scrollWidth>labels[i].clientWidth+1)out.push('overflow '+labels[i].innerText);
        rects.slice(0,i).forEach((b,j)=>{
          if(Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top)>1&&Math.min(r.right,b.right)-Math.max(r.left,b.left)>1)out.push(labels[i].innerText+' / '+labels[j].innerText);
        });
      });
      return out;
    });
    assert.deepEqual(issues,[]);
  };
  await checkLabels();
  await originalLabel.click();
  assert.equal(await page.locator(popSel).count(),0);
  await currentLabel.click();
  await page.waitForSelector(popSel);
  await page.keyboard.press('Escape');await closed();
  await setOriginal(-7);
  await page.locator('[data-road-ruler]').click();
  const rangeSummary=page.locator('[data-range-summary]');
  await originalLabel.click();
  assert.match(await rangeSummary.innerText(),/Bitiş/);
  await currentLabel.click();
  assert.match(await rangeSummary.innerText(),/Toplam 7 gün · \d+ tatil günü · \d+ iş günü/);
  await page.locator('[data-range-first]').check();
  assert.match(await rangeSummary.innerText(),/Toplam 8 gün/);
  // Seçim, dar ekrana ve takvim güncellemelerine uyum sağlar.
  const normalSize=page.viewportSize();
  await page.setViewportSize({width:1060,height:790});
  await checkLabels();
  await page.locator('[data-range-tr]').uncheck();
  const oldCalendar=await page.evaluate(sample=>{
    const cal=BLProductionCalendarRuntime,row=tableRangeVisibleRows('cp').find(row=>lineKeyOfRow(row)===sample);
    const saved=cal.settings(),country=cal.rowCountry(row,'cp');
    cal.setSettings({closures:[{country,from:row['Original Ex-factory'],to:BLCpRoad.isoDate(row['Ex-factory'])}]});
    return saved;
  },sample);
  await page.waitForFunction(()=>document.querySelector('[data-range-summary]').textContent.includes('8 tatil günü · 0 iş günü'));
  await checkLabels();
  await page.evaluate(saved=>BLProductionCalendarRuntime.setSettings(saved),oldCalendar);
  await page.setViewportSize(normalSize);
  await page.locator('[data-clear-range]').click();
  assert.equal(await page.locator('.cpRoadRange').count(),0);
  await checkLabels();
  const rulerBox=await sampleLane.locator('[data-road-track]').boundingBox();
  await page.mouse.move(rulerBox.x+rulerBox.width*.7,rulerBox.y+19);
  await page.mouse.down();
  await page.mouse.move(rulerBox.x+rulerBox.width*.4,rulerBox.y+19,{steps:5});
  await page.mouse.up();
  const counts=(await rangeSummary.innerText()).match(/Toplam (\d+) gün · (\d+) tatil günü · (\d+) iş günü/);
  assert.ok(counts);
  const [totalDays,offDays,workingDays]=counts.slice(1).map(Number);
  assert.ok(totalDays>1);
  assert.equal(totalDays,offDays+workingDays);
  assert.equal(await sampleLane.locator('.cpRoadRange').count(),1);
  assert.equal(await page.locator(popSel).count(),0);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-road-measure]').isVisible(),false);
  assert.equal(await page.locator('.cpRoadRange').count(),0);
  // PPS kendi satırında başlar. Ana üretim çizgisini yalnız OPD, bugün ve Ex-F. belirler.
  const processLane=page.locator(laneSel(ref));
  const days=await page.evaluate(ref=>{
    const row=tableRangeVisibleRows('cp').find(row=>lineKeyOfRow(row)===ref);
    const now=BLCpRoad.isoDate(new Date()),day=n=>BLCpRoad.addDays(now,n);
    Object.assign(row,{OPD:day(-30),'Ex-factory':day(30),STATUS:'In Production'});
    BLCpRoadView.schedule();
    return {now,start:day(-10),target:day(5),end:day(-3),tomorrow:day(1),opd:BLCpRoad.ordinal(day(-30))};
  },ref);
  await processLane.locator(`[data-road-node="opd"][data-road-at="${days.opd}"]`).waitFor();
  const checkElapsed=async()=>{
    const positions=await processLane.evaluate(el=>{
      const pos=sel=>parseFloat(el.querySelector(sel).style.left);
      const seg=el.querySelector('.cpRoadSeg.is-p-production.is-done');
      return [pos('[data-road-node="opd"]'),parseFloat(seg.style.left),parseFloat(seg.style.left)+parseFloat(seg.style.width),
        pos('.cpFlowMark.is-today'),pos('.cpRoadSeg.is-p-production.is-next')];
    });
    assert.ok(Math.abs(positions[0]-positions[1])<.03&&Math.abs(positions[2]-positions[3])<.03&&Math.abs(positions[3]-positions[4])<.03,JSON.stringify(positions));
    return positions;
  };
  const beforePps=await checkElapsed();
  const fillDay=async(field,iso)=>{
    await popText(field).fill(iso?iso.slice(8)+'.'+iso.slice(5,7)+'.'+iso.slice(2,4):'');
    await popText(field).press('Tab');
    assert.equal(await popDate(field).inputValue(),iso);
  };
  const saveInterval=async()=>{await page.click(popSel+' [data-pop-save]');await closed();};
  await processLane.locator('[data-road-node="pps"]').press('Enter');
  await page.waitForSelector(popSel+' [data-pop-save]');
  assert.deepEqual(await page.locator(popSel+' .cpRoadPopField>span:first-child').allTextContents(),['Başlangıç','Bitiş','Hedef (elle)']);
  await fillDay('start',days.start);
  await fillDay('target',days.target);
  await saveInterval();
  const ppsTrack=processLane.locator('[data-road-process="pps"]');
  await ppsTrack.locator('.cpRoadPart.is-next').waitFor();
  assert.match(await ppsTrack.innerText(),/10 g · 5 g kaldı/);
  assert.equal((await read()).pps.date,undefined);
  assert.equal((await read()).pps.start,days.start);
  assert.equal(await processLane.locator('.cpRoadTrack [data-road-node="pps"]').count(),0);
  assert.deepEqual(await checkElapsed(),beforePps);
  await page.locator('[data-road-ruler]').click();
  await ppsTrack.locator('[data-road-node]').press('Enter');
  await page.locator('[data-range-first]').uncheck();
  assert.match(await rangeSummary.innerText(),/Toplam 15 gün/);
  await page.keyboard.press('Escape');
  // Diğer olayın tarihini PPS öncesine al. Kayıttan sonra satır ve düğmeler aynı durumu göstermeli.
  await processLane.locator('[data-road-add]').click();
  await page.click(popSel+' [data-pop-add="custom1"]');
  const pressed=()=>page.locator(popSel+' [data-pop-status][aria-pressed="true"]').innerText();
  assert.equal(await pressed(),'Başlangıç');
  await page.fill(popSel+' [data-f="label"]','AOP CAD');
  await fillDay('start',await page.evaluate(start=>BLCpRoad.addDays(start,-2),days.start));
  await page.click(popSel+' [data-pop-status="open"]');
  await saveInterval();
  const custom=processLane.locator('[data-road-process="custom1"]');
  assert.match(await custom.innerText(),/AOP CAD .*Devam Etmekte/);
  assert.ok((await custom.boundingBox()).y<(await ppsTrack.boundingBox()).y);
  await custom.locator('[data-road-node]').press('Enter');
  assert.equal(await pressed(),'Devam Etmekte');
  await fillDay('date',days.end);
  assert.equal(await pressed(),'Bitiş');
  await page.click(popSel+' [data-pop-status="start"]');
  assert.equal(await popDate('date').inputValue(),'');
  await fillDay('start',days.end);
  await saveInterval();
  await custom.locator('[data-road-node][aria-label*="Başlangıç"]').waitFor();
  assert.ok((await custom.boundingBox()).y>(await ppsTrack.boundingBox()).y);
  assert.equal((await read()).custom1.start,days.end);
  // Başlangıç tutamacı yalnız kendi tarihini değiştirir. Esc çizgiyi ve veriyi korur.
  const handle=ppsTrack.locator('[data-road-field="start"]');
  await handle.evaluate(el=>el.scrollIntoView({block:'center'}));
  const initialPosition=await handle.evaluate(el=>el.style.left),handleBox=await handle.boundingBox();
  await page.mouse.move(handleBox.x+4,handleBox.y+4);
  await page.mouse.down();
  await page.mouse.move(handleBox.x-16,handleBox.y+4,{steps:5});
  await page.mouse.up();
  await page.waitForSelector(popSel+' [data-pop-save]');
  assert.ok(await popDate('start').inputValue()<days.start);
  assert.equal(await popDate('target').inputValue(),days.target);
  assert.equal(await popDate('date').inputValue(),'');
  await page.keyboard.press('Escape');await closed();
  assert.equal(await handle.evaluate(el=>el.style.left),initialPosition);
  assert.equal((await read()).pps.start,days.start);
  await ppsTrack.locator('[data-road-label]').click();
  await fillDay('target',days.end);
  await saveInterval();
  await ppsTrack.locator('.cpRoadPart.is-late').waitFor();
  assert.match(await ppsTrack.innerText(),/10 g · 3 g gecikme/);
  await ppsTrack.locator('[data-road-node]').press('Enter');
  await page.click(popSel+' [data-pop-status="done"]');
  await fillDay('date',days.end);
  await saveInterval();
  await ppsTrack.locator('[data-road-field="date"]').waitFor();
  assert.match(await ppsTrack.innerText(),/Bitiş · 7 g/);
  assert.equal(await ppsTrack.locator('.cpRoadPart.is-next').count(),0);
  assert.deepEqual(await checkElapsed(),beforePps);
  await ppsTrack.locator('[data-road-node]').press('Enter');
  await fillDay('start','');
  await saveInterval();
  await processLane.locator('.cpRoadTrack [data-road-node="pps"].is-done').waitFor();
  assert.equal(await ppsTrack.count(),0);
  assert.deepEqual(await checkElapsed(),beforePps,'tek başına onay tarihi ana yolu boyamaz');
  // Aynı PPS tekrar seçilebilir. Yeni kayıt boş açılır, ret ayrı saklanır.
  const addToOrder=async()=>{await processLane.locator('[data-road-add]').click();await page.waitForSelector(popSel+' [data-new-label]');};
  const originalPps=(await read()).pps;
  await addToOrder();
  assert.equal(await page.innerText(popSel+' [data-pop-add="pps_2"]'),'2. PPS');
  await page.click(popSel+' [data-pop-add="pps_2"]');
  assert.equal(await page.innerText(popSel+' .cpRoadPopHead b'),'2. PPS');
  assert.equal(await popDate('date').inputValue(),'');
  assert.equal(await popDate('target').inputValue(),'');
  await page.click(popSel+' [data-pop-status="failed"]');
  await saveInterval();
  const repeat=processLane.locator('[data-road-process="pps_2"]');
  assert.match(await repeat.innerText(),/2\. PPS .*Reddedildi/);
  assert.deepEqual((await read()).pps,originalPps);
  await repeat.locator('[data-road-node]').press('Enter');
  assert.equal(await pressed(),'Reddedildi');
  await page.click(popSel+' [data-pop-status="done"]');
  await saveInterval();
  assert.equal((await read()).pps_2.history.at(-1).status,'failed');
  await addToOrder();
  assert.equal(await page.innerText(popSel+' [data-pop-add="pps_3"]'),'3. PPS');
  await page.fill(popSel+' [data-new-label]','Aksesuar testi');
  await page.press(popSel+' [data-new-label]','Enter');
  await page.click(popSel+' [data-label-name="Aksesuar testi"]');
  assert.equal(await page.inputValue(popSel+' [data-f="label"]'),'Aksesuar testi');
  await saveInterval();
  await addToOrder();
  assert.equal(await page.innerText(popSel+' [data-label-name="Aksesuar testi"]'),'2. Aksesuar testi');
  await page.click(popSel+' [data-label-name="Aksesuar testi"]');
  await page.click(popSel+' [data-pop-status="failed"]');
  await saveInterval();
  assert.equal((await read()).custom2_2.status,'failed');
  await addToOrder();
  await page.click(popSel+' [data-label-remove="Aksesuar testi"]');
  assert.equal(await page.locator(popSel+' [data-label-remove]').count(),0);
  await page.keyboard.press('Escape');await closed();
  assert.equal((await read()).custom2.label,'Aksesuar testi');
  // Uyku sonrası yeni gün. Kayıt veya şablon değişikliği olmadan dolgu ilerler.
  await page.clock.setFixedTime(new Date(days.tomorrow+'T12:00:00Z'));
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(({sel,prev})=>parseFloat(document.querySelector(sel+' .cpFlowMark.is-today').style.left)>prev,{sel:laneSel(ref),prev:beforePps[3]});
  await checkElapsed();
  assert.equal((await read()).pps.date,days.end);
  // İki kayıp zaman aynı siparişte. Başka bir siparişe orijinal tarih vererek birleşimi sına.
  const refs=await page.evaluate(ref=>{
    const rows=tableRangeVisibleRows('cp');
    for(const row of rows)row['Original Ex-factory']='';
    rows.find(row=>lineKeyOfRow(row)!==ref)['Original Ex-factory']=BLCpRoad.isoDate(new Date());
    BLCpRoadView.schedule();
    return [...new Set(rows.map(row=>lineKeyOfRow(row)))];
  },ref);
  const expectRefs=expected=>page.waitForFunction(list=>{
    const lanes=[...document.querySelectorAll('.cpRoadLane')];
    return lanes.length===list.length&&lanes.every((lane,i)=>lane.dataset.roadRef===list[i]);
  },expected);
  await roadFilter('lost').click();
  await expectRefs([ref]);
  await roadFilter('original').click();
  const other=refs.find(key=>key!==ref);
  await expectRefs(refs.filter(key=>key===ref||key===other));
  assert.equal(await page.locator('[data-road-filter][aria-pressed="true"]').count(),2);
  await roadFilter('lost').click();
  await expectRefs([other]);
  await page.locator('[data-road-clear-filters]').click();
  await expectRefs(refs);
  assert.equal((await read()).pps.date,days.end);

  // Rapor açılınca Yol kapanır; tablo geri gelir.
  await page.evaluate(()=>document.querySelector('[data-table-report="cp"]').click());
  await page.waitForFunction(()=>!window.BLCpRoadView.isActive()&&window.BLTableReportInline.isActive('cp'));
  // Kapanan yol kutusu görünmez kalır (hidden özniteliği yerleşim kuralıyla ezilmez).
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('[data-cp-road-view]')).display),'none','kapalı yol kutusu gizli');
  await page.evaluate(()=>document.querySelector('[data-table-report="cp"]').click());
  await page.waitForFunction(()=>getComputedStyle(document.getElementById('cpTable')).display!=='none');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('[data-cp-road-view]')).display),'none','tabloya dönünce yol kutusu gizli');
  // Aynı cetvel salt okunur Siparişler görünümünde de tarihleri değiştirmez.
  await page.evaluate(()=>switchTab('orders'));
  await page.waitForFunction(()=>document.querySelector('#ordersTable tbody tr'));
  await page.evaluate(()=>document.querySelector('[data-orders-road-toggle]').click());
  const ordersRoad=page.locator('[data-cp-road-view="orders"]');
  const orderLabel=ordersRoad.locator('[data-road-label="exFactory"]').first();
  await orderLabel.waitFor();
  await ordersRoad.locator('[data-road-ruler]').click();
  await orderLabel.click();
  await orderLabel.click();
  assert.match(await ordersRoad.locator('[data-range-summary]').innerText(),/Toplam 0 gün · 0 tatil günü · 0 iş günü/);
  assert.equal(await page.locator(popSel).count(),0);
  assert.deepEqual(errors,[],'sayfa hatası yok');
  console.log(JSON.stringify({ok:true,view,saved:Object.keys(saved).sort(),template:tpl.template.items.pps,exFactory:{production:inProduction.length,pastOverdue:inProduction.filter(item=>item.past).length,stages:[...new Set(exf.map(item=>item.stage))]},root},null,1));
})().catch(async error=>{console.error(error);process.exitCode=1;if(process.env.CP_ROAD_DEBUG&&page){try{console.error(await page.evaluate(()=>({filter:document.querySelector('.colFilterPanel')?.outerHTML?.slice(0,1500)||null,cols:document.querySelector('.cpRoadCols')?.outerHTML?.slice(0,600)||null,pop:document.querySelector('.cpRoadPop')?.outerHTML||null,active:document.activeElement?.outerHTML?.slice(0,200)})));await page.screenshot({path:process.env.CP_ROAD_DEBUG});}catch(_){}}}).finally(async()=>{
  try{await browser?.close();}finally{if(server&&server.exitCode===null){const done=new Promise(resolve=>server.once('exit',resolve));server.kill('SIGTERM');await Promise.race([done,delay(10000)]);if(server.exitCode===null){server.kill('SIGKILL');await done;}}}
});
