'use strict';
/* CP Yol görünümü kabul testi — gerçek Buyer Log sunucusu, yalıtılmış sentetik hesap ve
 * generate-demo-data.js ile üretilmiş demo veri; üretim verisi okunmaz.
 * Doğrulanan: Tablo/Rapor/Yol geçişi; lojistik akışı biçiminde şerit (kare düğüm, noktalı
 * plan, süreç başına renk); grafik üstü kutu: ekle, taşa tıkla, yolda boş yere tıkla, sürükle;
 * yalnız düzenlenen taşın yazılması, eşzamanlı kayıtta çakışma ve korunma, T&A şablonu, EN dili.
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

  // 1) "+ Taş ekle" → kutuda çipler → Final inspection → Kaldı (tarih bugün önerilir) + not → Enter.
  await page.locator(`${laneSel(ref)} [data-road-add]`).click();
  await page.waitForSelector(`${popSel} [data-pop-add="inspection"]`);
  const addHead=await page.locator(`${popSel} .cpRoadPopHead b`).textContent();
  assert.match(addHead,/Taş ekle · \d{2}\.\d{2}\.\d{2}/);
  await page.click(`${popSel} [data-pop-add="inspection"]`);
  await page.waitForSelector(`${popSel} [data-pop-status="failed"]`);
  await page.click(`${popSel} [data-pop-status="failed"]`);
  assert.equal(await page.getAttribute(`${popSel} [data-pop-status="failed"]`,'aria-pressed'),'true');
  assert.match(await popDate('date').inputValue(),/^\d{4}-\d{2}-\d{2}$/,'tarih önerilir');
  await page.fill(`${popSel} input[data-f="note"]`,'AQL 2.5 — ölçü');
  await page.press(`${popSel} input[data-f="note"]`,'Enter');
  await closed();
  let saved=await read();
  assert.equal(saved.inspection.status,'failed');assert.equal(saved.inspection.note,'AQL 2.5 — ölçü');assert.ok(saved.inspection.byName?.length>0);
  await page.waitForFunction(sel=>document.querySelector(sel+' [data-road-node="inspection"].is-late'),laneSel(ref));
  await page.waitForFunction(sel=>document.querySelector(sel+' .cpRoadResult strong.is-late'),laneSel(ref));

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
  assert.equal(await page.locator(`${popSel} [data-pop-add="inspection"]`).count(),0,'girilmiş taş çiplerde tekrar çıkmaz');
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

  // Yakınlık ve dil.
  await page.click('[data-road-zoom-value="6"]');
  assert.equal(await page.getAttribute('[data-road-zoom-value="6"]','aria-pressed'),'true');
  await page.evaluate(()=>applyLanguage('en'));
  await page.waitForFunction(()=>document.querySelector('[data-road-title]').textContent==='Road view');
  // Eksen ve şeritler boşta hazırlanıp sonraki karede yazılır (çubuk metni hemen değişir).
  await page.waitForFunction(()=>document.querySelector('.cpRoadHead')?.textContent==='Order · style');
  const en=await page.evaluate(()=>({exit:document.querySelector('[data-road-exit]').textContent,head:document.querySelector('.cpRoadHead').textContent,hint:document.querySelector('[data-road-hint]').textContent,legend:[...document.querySelectorAll('.cpRoadLegend [class*="is-p-"]')].map(el=>el.textContent)}));
  assert.equal(en.exit,'Back to table view');assert.equal(en.head,'Order · style');assert.match(en.hint,/Click a milestone/);
  assert.deepEqual(en.legend,['Production','After Ex-F.']);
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
  // Rapor açılınca Yol kapanır; tablo geri gelir.
  await page.evaluate(()=>document.querySelector('[data-table-report="cp"]').click());
  await page.waitForFunction(()=>!window.BLCpRoadView.isActive()&&window.BLTableReportInline.isActive('cp'));
  // Kapanan yol kutusu görünmez kalır (hidden özniteliği yerleşim kuralıyla ezilmez).
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('[data-cp-road-view]')).display),'none','kapalı yol kutusu gizli');
  await page.evaluate(()=>document.querySelector('[data-table-report="cp"]').click());
  await page.waitForFunction(()=>getComputedStyle(document.getElementById('cpTable')).display!=='none');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('[data-cp-road-view]')).display),'none','tabloya dönünce yol kutusu gizli');
  assert.deepEqual(errors,[],'sayfa hatası yok');
  console.log(JSON.stringify({ok:true,view,saved:Object.keys(saved).sort(),template:tpl.template.items.pps,root},null,1));
})().catch(async error=>{console.error(error);process.exitCode=1;if(process.env.CP_ROAD_DEBUG&&page){try{console.error(await page.evaluate(()=>({pop:document.querySelector('.cpRoadPop')?.outerHTML||null,active:document.activeElement?.outerHTML?.slice(0,200)})));await page.screenshot({path:process.env.CP_ROAD_DEBUG});}catch(_){}}}).finally(async()=>{
  try{await browser?.close();}finally{if(server&&server.exitCode===null){const done=new Promise(resolve=>server.once('exit',resolve));server.kill('SIGTERM');await Promise.race([done,delay(10000)]);if(server.exitCode===null){server.kill('SIGKILL');await done;}}}
});
