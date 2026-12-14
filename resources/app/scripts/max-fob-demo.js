/* Fiyat Masası — "Hedef markup'a göre azami FOB" demo ve kabul betiği (v2026-12-14 prototip).

   Kullanım (resources/app içinden):
     node scripts/max-fob-demo.js            → demo veriyi tohumlar, ekran görüntülerini alır, sunucuyu AÇIK tutar
     node scripts/max-fob-demo.js --exit     → aynı akış, sonunda sunucuyu kapatır (CI / tekrar koşu)
     MAX_FOB_DEMO_PORT=6520 node scripts/max-fob-demo.js   → başka port
     MAX_FOB_DEMO_SHOTS=/klasör              → ekran görüntüsü klasörü (varsayılan: geçici kökte shots/)
   PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH yerel bir Chromium seçer.

   Kullanıcının çalışma alanını OKUMAZ: geçici klasörde generate-demo-data.js ile ASAS/Antrepo/LFL
   demo Excel'leri üretilir, izole BUYER_LOG_* kökleri ve config ile server/server.js başlatılır.
   Tohumlanan demo: 6 Koleksiyon modeli (2'si lisanslı: DEMO LICENSOR, royalty %12 + hologram $0,05),
   demo USD/TRY kuru (42,50; gerçek kur DEĞİL), License Royalty kuralı, 3 üreticili fiyat talebi.
   Teklifler motorun kendi sınırına göre altında / tam sınırda / üstünde girilir. Konsola sunucu
   adresi ve moderator parolası yazılır; tarayıcıda Fiyat Masası → talep ile bakılabilir. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict'),{spawn,spawnSync}=require('node:child_process');
const M=require('../public/max-fob-engine');
const app=path.resolve(__dirname,'..'),root=fs.mkdtempSync(path.join(os.tmpdir(),'buyerlog-max-fob-demo-'));
const port=Number(process.env.MAX_FOB_DEMO_PORT)||6517,base='http://127.0.0.1:'+port,exitAtEnd=process.argv.includes('--exit');
const shots=process.env.MAX_FOB_DEMO_SHOTS||path.join(root,'shots');fs.mkdirSync(shots,{recursive:true});
const FX=42.5,PSF=1099.9,MARKUP=2.5,MFRS=['DEMO MILL A','DEMO MILL B','DEMO MILL C'];
let child,logs='';
const stop=()=>{try{child&&child.kill();}catch{}};
process.on('exit',stop);process.on('SIGINT',()=>{stop();process.exit(130);});

(async()=>{
  const source=path.join(root,'source');fs.mkdirSync(source);
  const generated=spawnSync(process.execPath,[path.join(app,'scripts/generate-demo-data.js'),source,'--rows','80'],{cwd:app,encoding:'utf8'});assert.equal(generated.status,0,generated.stderr);
  const env={...process.env,BUYER_LOG_CONFIG_PATH:path.join(root,'config.json'),BL_KEEP_ALIVE:'1'};
  for(const key of ['BUYER_LOG_DATA_ROOT','BUYER_LOG_SERVER_DATA_ROOT','BUYER_LOG_LOCAL_DATA_ROOT','BUYER_LOG_TEMP_ROOT']){env[key]=path.join(root,key.toLowerCase());fs.mkdirSync(env[key],{recursive:true});}
  env.BUYER_LOG_AUTH_DATA_ROOT=path.join(env.BUYER_LOG_SERVER_DATA_ROOT,'auth');fs.mkdirSync(env.BUYER_LOG_AUTH_DATA_ROOT,{recursive:true});
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH,JSON.stringify({port,host:'127.0.0.1',sourceFolder:source,refreshWithExcel:false,updates:{enabled:false}}));
  child=spawn(process.execPath,['server/server.js'],{cwd:app,env,stdio:['ignore','pipe','pipe']});child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
  for(let i=0;i<160;i++){try{if((await fetch(base+'/api/user-profiles')).ok)break;}catch{}await new Promise(r=>setTimeout(r,250));}
  const password=crypto.randomBytes(12).toString('hex');
  const login=await fetch(base+'/api/user-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:'moderator',newPassword:password,password})});assert.equal(login.status,200,await login.clone().text());
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const api=async(url,options={})=>{const r=await fetch(base+url,{...options,headers:{cookie,'Content-Type':'application/json',...(options.headers||{})}});assert.ok(r.ok,`${url}: ${await r.clone().text()}`);return r.json();};
  await api('/api/refresh',{method:'POST',body:'{}'});for(let i=0;i<240;i++){if(!(await api('/api/refresh-status')).running)break;await new Promise(r=>setTimeout(r,250));}

  // Demo kuru (gerçek kur değildir) ve demo lisans royalty kuralı.
  const months={};for(const m of ['2026-11','2026-12','2027-01','2027-02','2027-03','2027-04','2027-05','2027-06'])months[m]={TRY:FX};
  const fx=await api('/api/fx');
  await api('/api/fx',{method:'PUT',headers:{'If-Match':String(fx._revision||0)},body:JSON.stringify({base:'USD',currencies:['TRY'],months,sourceFile:'DEMO-FX (not real)',sourceType:'manual',updatedAt:new Date().toISOString()})});
  const rules=await api('/api/pricing-rules');
  await api('/api/pricing-rules',{method:'PUT',headers:{'If-Match':String(rules.revision||0)},body:JSON.stringify({rules:[{id:'demo-max-fob-rule',licensor:'DEMO LICENSOR',license:'DEMO LICENSE',opdStart:'2026-01-01',opdEnd:'2028-12-31',royalty:12,hologramCost:0.05}]})});
  const landed=await api('/api/landed-multipliers');
  const overseas=Number(landed.multipliers&&landed.multipliers.overseas)||1.11;

  const licensed=i=>i===1||i===4;
  const rows=Array.from({length:6},(_,i)=>({id:i+1,plmId:String(910000+i*41),modelKod:`DEMO KNIT ${i+1}`,season:'S7',inStoreMonth:'MARCH 2027',urunTipi:i%2?'Sweatshirt':'T-Shirt',buyer:'DEMO BUYER',mag:'DEMO',quantity:String(1500+i*250),colour:['NAVY','BLACK','ECRU'][i%3],country:'China',opd:'2027-01-15',exFactory:'2027-02-15',
    ...(licensed(i)?{lisans:'DEMO LICENSE',licensor:'DEMO LICENSOR',royalty:'12',hologramCost:'0,05'}:{lisans:'',licensor:''}),targetPrice:''}));
  await api('/api/collection-workspaces/moderator',{method:'PUT',body:JSON.stringify({rows,nextId:7,manufacturers:MFRS.map(name=>({name})),customColumns:[],statusCatalog:[]})});

  // Model 3 kendi markup ezmesini alır (×2,2); diğerleri talep varsayılanını kullanır.
  const markupOf=i=>i===2?2.2:MARKUP;
  const limitOf=i=>M.compute({psf:PSF,markup:markupOf(i),vatPct:10,psfIncludesVat:true,markupBasis:'landed',fx:FX,landedMultiplier:overseas,licensed:licensed(i),royaltyPct:licensed(i)?12:0,hologram:licensed(i)?0.05:0}).value;
  const money=v=>v.toFixed(2).replace('.',',');
  // Her modelde: A altında (−6%), B tam sınırda, C üstünde (+5%); model 6'da C teklifi yok (bekliyor).
  const items=rows.flatMap((row,i)=>MFRS.map((m,mi)=>{const limit=limitOf(i),price=mi===0?limit*0.94:mi===1?limit:limit*1.05;
    return {id:`line-${row.id}-${mi}`,modelKey:'kol:'+row.id,rowId:row.id,plmId:row.plmId,modelCode:row.modelKod,colour:row.colour,license:row.lisans,category:row.urunTipi,season:row.season,quantity:Number(row.quantity),manufacturer:m,price:i===5&&mi===2?'':money(price),approved:false,dropped:false};}));
  const created=await api('/api/quotations',{method:'POST',body:JSON.stringify({source:'collection',status:'active',name:'DEMO · Azami FOB',manufacturers:MFRS.map(name=>({name,email:''})),items})});
  const requestId=created.request.id;
  await api(`/api/quotations/${encodeURIComponent(requestId)}/max-fob`,{method:'PATCH',body:JSON.stringify({psf:String(PSF),markup:String(MARKUP)})});
  await api(`/api/quotations/${encodeURIComponent(requestId)}/max-fob`,{method:'PATCH',body:JSON.stringify({modelKey:'kol:3',markup:'2,2'})});
  console.log('Demo limits (Supp. FOB):',rows.map((r,i)=>`${r.modelKod}${licensed(i)?' (lisanslı)':''}: $${limitOf(i)}`).join(' · '));

  const {chromium}=require('playwright');
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,headless:true,args:['--no-sandbox']});
  const results=[];
  for(const [lang,theme] of [['tr','light'],['en','dark'],['tr','dark'],['en','light']]){
    const context=await browser.newContext({viewport:{width:2000,height:900},deviceScaleFactor:2,reducedMotion:'reduce',colorScheme:theme});
    const [name,...val]=cookie.split('=');await context.addCookies([{name,value:val.join('='),url:base}]);
    await context.addInitScript(({lang,theme})=>{localStorage.setItem('bl.releaseNotes.lastSeenStable.v1','99.0.0');localStorage.setItem('appLang',lang);localStorage.setItem('theme',theme);},{lang,theme});
    const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base,{waitUntil:'domcontentloaded'});await page.waitForSelector('nav.tabs button[data-tab="cp"]',{timeout:60000});
    await page.getByText(/Buyer Log'a devam et|Continue to Buyer Log/).first().click({timeout:6000}).catch(()=>{});
    await page.waitForFunction(()=>!document.getElementById('blBootGuard'),null,{timeout:60000});
    await page.evaluate(({lang,theme})=>{try{if(typeof applyLanguage==='function')applyLanguage(lang);}catch(_){}try{if(typeof applyTheme==='function')applyTheme(theme);else document.documentElement.dataset.theme=theme;}catch(_){}},{lang,theme});
    // Koleksiyon satırları (royalty/hologram, Ex-Factory) Masa'nın satır kaynağıdır.
    await page.evaluate(()=>switchTab('koleksiyon'));
    await page.waitForFunction(()=>typeof kolRows!=='undefined'&&kolRows.length>=6,null,{timeout:90000});
    await page.evaluate(()=>switchTab('quotations'));
    await page.waitForFunction(()=>window.BLPricingDesk&&document.querySelector('#quotationNav'),null,{timeout:90000});
    await page.evaluate(()=>window.BLPricingDesk.setScope({all:true}));
    await page.click(`#quotationNav [data-quotation-id="${requestId}"]`);
    await page.waitForSelector('.pdMatrix td[data-pd-maxfob]',{timeout:60000});
    // Ekran görüntüsünde üretici sütunları da görünsün: PS/LFL/SE sütunu bu oturumda gizlenir.
    await page.evaluate(()=>{const btn=document.querySelector('.pdMatrix [data-pd-hide="refs"]');btn&&btn.click();});
    await page.waitForTimeout(800);
    const read=await page.evaluate(()=>({
      cells:[...document.querySelectorAll('.pdMatrix td[data-pd-maxfob]')].map(td=>td.innerText.replace(/\s+/g,' ').trim()),
      over:document.querySelectorAll('.pdMatrix td.pdCell.isOverMax').length,at:document.querySelectorAll('.pdMatrix td.pdCell.isAtMax').length,
      outlierAndOver:document.querySelectorAll('.pdMatrix td.pdCell.isOverMax.isOutlier').length}));
    assert.equal(read.cells.length,6,'6 model satırı');
    assert.equal(read.over,5,'C teklifleri sınırın üstünde (model 6 teklifsiz)');
    assert.equal(read.at,6,'B teklifleri tam sınırda');
    assert.ok(read.cells.every(text=>/\$\d/.test(text)),'her modelde sınır hesaplandı: '+JSON.stringify(read.cells));
    // İpucu (formül adımları) üzerine gelince üretilir.
    await page.hover('.pdMatrix td[data-pd-maxfob="kol:2"]');
    const tip=await page.getAttribute('.pdMatrix td[data-pd-maxfob="kol:2"]','title');
    assert.match(tip,/Royalty/);
    const file=path.join(shots,`max-fob-${lang}-${theme}.png`);
    await page.locator('.pdMatrixScroll').screenshot({path:file});
    if(lang==='tr'&&theme==='light'){
      await page.click('[data-pd-maxfob-open]');await page.waitForSelector('[data-pd-maxfob-panel]:not([hidden])');
      await page.locator('[data-pd-maxfob-panel]').screenshot({path:path.join(shots,'max-fob-panel-tr-light.png')});
      await page.keyboard.press('Escape');
    }
    if(lang==='en'&&theme==='light'){
      await page.hover('.pdMatrix td[data-pd-maxfob="kol:2"]');
      fs.writeFileSync(path.join(shots,'max-fob-tooltip-en.txt'),tip);
    }
    results.push({lang,theme,file,errors,tip:tip.split('\n').length});
    await context.close();
  }
  await browser.close();
  console.log(JSON.stringify(results,null,1));
  console.log(`Screenshots: ${shots}`);
  if(exitAtEnd){stop();process.exit(0);}
  console.log(`\nBuyer Log demo is running: ${base}\n  user: moderator  password: ${password}\n  Pricing Desk → "DEMO · Azami FOB" (Ctrl+C to stop)`);
})().catch(error=>{console.error(error);console.error(logs.slice(-4000));stop();process.exit(1);});
