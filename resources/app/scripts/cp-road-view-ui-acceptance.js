'use strict';
/* CP Yol görünümü kabul testi — gerçek Buyer Log sunucusu, yalıtılmış sentetik hesap ve
 * generate-demo-data.js ile üretilmiş demo veri; üretim verisi okunmaz.
 * Doğrulanan: Tablo/Rapor/Yol geçişi, şerit çizimi, düzenleyici kaydı (yalnız dokunulan
 * taş), başka kullanıcının eşzamanlı kaydıyla çakışma ve korunması, T&A şablonu, EN dili.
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
let server,browser,base,cookie='';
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
  const page=await context.newPage(),errors=[];page.setDefaultTimeout(20000);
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

  // Rapor görünümünü aç, sonra Yol: Rapor kapanmalı.
  await page.evaluate(()=>document.querySelector('[data-table-report="cp"]').click());
  await page.waitForFunction(()=>window.BLTableReportInline?.isActive('cp'));
  await page.evaluate(()=>document.querySelector('[data-cp-road-toggle]').click());
  await page.waitForFunction(()=>window.BLCpRoadView?.isActive()&&document.querySelectorAll('.cpRoadLane').length>0,null,{timeout:30000});
  assert.equal(await page.evaluate(()=>window.BLTableReportInline.isActive('cp')),false,'Yol açılınca Rapor kapanır');
  await page.waitForFunction(()=>!document.querySelector('.cpRoadState'),null,{timeout:20000});
  const view=await page.evaluate(()=>({
    lanes:document.querySelectorAll('.cpRoadLane').length,rows:tableRangeVisibleRows('cp').length,
    tableHidden:getComputedStyle(document.getElementById('cpTable')).display==='none',
    pressed:document.querySelector('[data-cp-road-toggle]').getAttribute('aria-pressed'),
    ticks:document.querySelectorAll('.cpRoadAxis .cpRoadTickLabel').length,
    nodes:document.querySelectorAll('.cpRoadLane .cpRoadNode').length,segments:document.querySelectorAll('.cpRoadLane .cpRoadSeg').length,
    bands:document.querySelectorAll('.cpRoadLane .cpRoadBand').length,notice:document.querySelector('[data-road-notice]').textContent,
    title:document.querySelector('[data-road-title]').textContent,
  }));
  assert.ok(view.lanes>0&&view.lanes<=view.rows,'şerit sayısı görünen satırlardan gelir');
  assert.ok(view.tableHidden,'tablo gizlenir');assert.equal(view.pressed,'true');assert.equal(view.title,'Yol görünümü');
  assert.ok(view.ticks>=2&&view.nodes>=view.lanes&&view.segments>=view.lanes,'eksen, taş ve yol çizilir');
  assert.match(view.notice,/örnek T&A şablonundan/);

  // Düzenleyici: Final inspection kaldı (tarih otomatik), Dummy PO tarihi, LD notu.
  const ref=await page.evaluate(()=>document.querySelector('.cpRoadLane').dataset.roadRef);
  const identity=await page.evaluate(ref=>{const row=tableRangeVisibleRows('cp').find(r=>lineKeyOfRow(r)===ref);return {orderCode:lineCodeOfRow(row),...lineIdentity(row)};},ref);
  const read=async()=>((await okJson('/api/cp-road/milestones/read',{items:[{ref,...identity}]})).items[0]||{}).milestones||{};
  const read0=read;
  await page.locator('.cpRoadLane').first().click();
  await page.waitForSelector('.cpRoadModal [data-road-edit-save]:not([disabled])');
  const editRow=id=>page.locator(`.cpRoadModal [data-road-edit-id="${id}"]`);
  await editRow('inspection').locator('select[data-f="status"]').selectOption('failed');
  const autoDate=await editRow('inspection').locator('input[type="date"][data-f="date"]').inputValue();
  assert.match(autoDate,/^\d{4}-\d{2}-\d{2}$/,'kaldı seçilince tarih önerilir');
  assert.match(await editRow('inspection').locator('input.dateKeyboardInput[data-f="date"]').inputValue(),/^\d{2}\.\d{2}\.\d{2}$/,'görünen tarih eşitlenir');
  await editRow('inspection').locator('input[data-f="note"]').fill('AQL 2.5 — ölçü');
  // Kullanıcı gibi: GG.AA.YY metin alanına yazar, alandan çıkınca yerel alan güncellenir.
  await editRow('dummyPo').locator('input.dateKeyboardInput[data-f="date"]').fill('05.01.26');
  await editRow('dummyPo').locator('input.dateKeyboardInput[data-f="date"]').press('Tab');
  // Geçersiz giriş: kapanışın yalnız başlangıcı → satırda hata, kayıt gitmez.
  const closureStart=editRow('closure').locator('input.dateKeyboardInput[data-f="date"]');
  await closureStart.fill('10.02.26');await closureStart.press('Tab');
  await page.click('.cpRoadModal [data-road-edit-save]');
  await page.waitForSelector('.cpRoadModal [data-road-edit-id="closure"].is-invalid');
  assert.equal((await read0()).inspection,undefined,'hatalı formda hiçbir taş yazılmaz');
  await closureStart.fill('');await closureStart.press('Tab');
  await page.click('.cpRoadModal [data-road-edit-save]');
  await page.waitForSelector('.cpRoadModal',{state:'detached'});
  let saved=await read();
  assert.equal(saved.inspection.status,'failed');assert.equal(saved.inspection.note,'AQL 2.5 — ölçü');assert.equal(saved.inspection.byName?.length>0,true);
  assert.equal(saved.dummyPo.date,'2026-01-05');assert.equal(saved.closure,undefined,'boşaltılan kapanış yazılmaz');
  await page.waitForFunction(ref=>document.querySelector(`.cpRoadLane[data-road-ref="${CSS.escape(ref)}"] .cpRoadResult b.is-late`),ref);

  // Başka cihaz kumaşı yazarken bu kullanıcı yalnız LD'yi değiştirir: kumaş korunur (dokunulmayan taş gönderilmez).
  await page.locator(`.cpRoadLane[data-road-ref="${ref}"]`).click();
  await page.waitForSelector('.cpRoadModal [data-road-edit-save]:not([disabled])');
  await okJson('/api/cp-road/milestones',{items:[{...identity,changes:{fabric:{base:null,next:{date:'2026-02-01',status:'done',note:'başka cihaz'}}}}]});
  await editRow('ld').locator('input[data-f="note"]').fill('Pantone 19-4052 onaylı');
  await editRow('ld').locator('select[data-f="status"]').selectOption('done');
  await page.click('.cpRoadModal [data-road-edit-save]');
  await page.waitForSelector('.cpRoadModal',{state:'detached'});
  saved=await read();
  assert.equal(saved.fabric.note,'başka cihaz','başkasının kaydı ezilmez');assert.equal(saved.ld.status,'done');

  // Aynı taş eşzamanlı: çakışma gösterilir, ikinci Kaydet bilinçli üzerine yazar.
  await page.locator(`.cpRoadLane[data-road-ref="${ref}"]`).click();
  await page.waitForSelector('.cpRoadModal [data-road-edit-save]:not([disabled])');
  // Kullanıcı taşı düzenlemeye başlar; bu sırada başka cihaz aynı taşı kaydeder ve canlı sinyal gelir.
  await editRow('inspection').locator('input[data-f="note"]').fill('AQL 2.5 — tekrar');
  await okJson('/api/cp-road/milestones',{items:[{...identity,changes:{inspection:{base:saved.inspection,next:{date:'2026-03-01',status:'done',note:'re-inspection geçti'}}}}]});
  await page.waitForTimeout(1500);
  assert.equal(await editRow('inspection').locator('input[data-f="note"]').inputValue(),'AQL 2.5 — tekrar','canlı yenileme kullanıcının yazdığını silmez');
  await page.click('.cpRoadModal [data-road-edit-save]');
  await page.waitForSelector('.cpRoadModal [data-road-edit-id="inspection"].is-conflict');
  const conflictText=await page.locator('.cpRoadModal [data-road-edit-msg]').textContent();
  assert.match(conflictText,/başkası değiştirdi/);
  assert.equal((await read()).inspection.note,'re-inspection geçti','çakışmada kayıt yazılmaz');
  await page.click('.cpRoadModal [data-road-edit-save]');
  await page.waitForSelector('.cpRoadModal',{state:'detached'});
  saved=await read();
  assert.equal(saved.inspection.note,'AQL 2.5 — tekrar');assert.ok(saved.inspection.history.length>=1,'önceki durum geçmişte');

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
  const en=await page.evaluate(()=>({exit:document.querySelector('[data-road-exit]').textContent,head:document.querySelector('.cpRoadHead').textContent}));
  assert.equal(en.exit,'Back to table view');assert.equal(en.head,'Order · style');
  await page.click('[data-road-zoom-value="fit"]');
  if(shot){
    await page.evaluate(()=>{applyLanguage('tr');document.querySelector('.tablewrap.cpRoadMode')?.scrollTo(0,0);});
    await page.waitForFunction(()=>document.querySelector('[data-road-title]').textContent==='Yol görünümü');
    await page.waitForTimeout(400);
    await page.locator('[data-cp-road-view]').screenshot({path:shot});
    await page.locator(`.cpRoadLane[data-road-ref="${ref}"]`).click();
    await page.waitForSelector('.cpRoadModal [data-road-edit-save]:not([disabled])');
    await page.locator('.cpRoadModal').screenshot({path:shot.replace(/\.png$/,'-editor.png')});
    await page.click('.cpRoadModal [data-road-edit-close]');
  }
  // Rapor açılınca Yol kapanır; tablo geri gelir.
  await page.evaluate(()=>document.querySelector('[data-table-report="cp"]').click());
  await page.waitForFunction(()=>!window.BLCpRoadView.isActive()&&window.BLTableReportInline.isActive('cp'));
  await page.evaluate(()=>document.querySelector('[data-table-report="cp"]').click());
  await page.waitForFunction(()=>getComputedStyle(document.getElementById('cpTable')).display!=='none');
  assert.deepEqual(errors,[],'sayfa hatası yok');
  console.log(JSON.stringify({ok:true,view,saved:Object.keys(saved).sort(),template:tpl.template.items.pps,root},null,1));
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
  try{await browser?.close();}finally{if(server&&server.exitCode===null){const done=new Promise(resolve=>server.once('exit',resolve));server.kill('SIGTERM');await Promise.race([done,delay(10000)]);if(server.exitCode===null){server.kill('SIGKILL');await done;}}}
});
