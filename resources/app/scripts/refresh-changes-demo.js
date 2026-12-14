/* "Son bakışımdan beri ne değişti? / What changed since I last looked" — gerçek
   Buyer Log demo'su. Kullanıcının çalışma alanını OKUMAZ; her şey geçici klasördedir.

   Kullanım:
     node scripts/refresh-changes-demo.js              # demo kurulur, sunucu açık kalır (Ctrl+C ile kapanır)
     node scripts/refresh-changes-demo.js --port 6510
     node scripts/refresh-changes-demo.js --screenshots <klasör>   # TR/EN, açık/koyu ekran görüntüsü alır ve çıkar
     node scripts/refresh-changes-demo.js --measure                # L1: /api/refresh-changes süresi ve yanıt boyutu, çıkar

   Akış:
     1) scripts/generate-demo-data.js build() ile ASAS/Antrepo/LFL demo Excel'leri üretilir.
     2) İzole BUYER_LOG_* kökleri ve config ile server/server.js başlatılır. Kullanıcı dizini:
        Moderatör (demo.admin, kapsam: Tümü) + buyer "ece" (kapsam: yalnız Buyer = Ece B.).
        İkisi de aynı demo kaynak klasörünü kullanır.
     3) İki kullanıcı da ilk yenilemeyi yapar.
     4) ASAS'ta bazı siparişlerin Ex-Factory/Retail/OPD tarihleri değiştirilir, birkaçı silinir,
        birkaç yeni sipariş eklenir; iki kullanıcı ikinci yenilemeyi yapar.
     5) Adres ve giriş bilgisi yazılır. Genel Bakış › 1. sayfa › "Son Bakışımdan Beri".
   PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH yerel bir Chromium seçer (yalnız --screenshots). */
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const XLSX=require('xlsx');
const {build}=require('./generate-demo-data');
const {directory,PASSWORD}=require('../tests/helpers/multi-user-access-server');

const app=path.resolve(__dirname,'..');
const arg=(name,fallback)=>{const i=process.argv.indexOf(name);return i>0&&process.argv[i+1]&&!process.argv[i+1].startsWith('--')?process.argv[i+1]:fallback;};
const port=Number(arg('--port',6510)),base='http://127.0.0.1:'+port;
const shotsDir=process.argv.includes('--screenshots')?path.resolve(arg('--screenshots','refresh-changes-shots')):null;
const measure=process.argv.includes('--measure');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'buyerlog-refresh-changes-demo-'));
let child,logs='';

function writeBook(file,sheet,aoa){const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(aoa),sheet);XLSX.writeFile(wb,file,{bookType:'xlsx'});}
function writeSource(dir,data){
  writeBook(path.join(dir,'ASAS - Demo.xlsx'),'ASAS',data.asas);
  writeBook(path.join(dir,'Antrepo - Demo.xlsx'),'Antrepo Raporu',data.antrepo);
  writeBook(path.join(dir,'LFL - Demo.xlsx'),'LFL',data.lfl);
}
const shiftIso=(value,days)=>{const d=new Date(value+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};

/* İkinci ASAS çıktısı: deterministik değişiklikler (Ece B. ve diğer buyer'lar karışık). */
function mutate(data){
  const head=data.asas[2],col=name=>head.indexOf(name);
  const C={code:col('Sipariş Kod'),ex:col('Orijinal Exfactory Merch Tarih'),retail:col('Retail Depo Tarih Yıl Ay Gün'),opd:col('Sipariş Yerleştirme MerchTarih'),buyer:col('Buyer')}; // i18n-ignore
  const rows=data.asas.slice(3),ece=rows.filter(r=>r[C.buyer]==='Ece B.'),others=rows.filter(r=>r[C.buyer]!=='Ece B.'); // i18n-ignore
  const plan=[];
  const exShift=[[ece[0],21],[ece[1],9],[ece[2],-6],[others[0],30],[others[1],12],[others[2],-14],[others[3],4]];
  for(const [row,days] of exShift)if(row){row[C.ex]=shiftIso(row[C.ex],days);plan.push(`${row[C.code]} Ex-Factory ${days>0?'+':''}${days}`);}
  for(const [row,days] of [[ece[3],10],[others[4],-7]])if(row){row[C.retail]=shiftIso(row[C.retail],days);plan.push(`${row[C.code]} Retail ${days}`);}
  for(const [row,days] of [[ece[4],3],[others[5],5]])if(row){row[C.opd]=shiftIso(row[C.opd],days);plan.push(`${row[C.code]} OPD ${days}`);}
  const removed=new Set([ece[5],others[6],others[7]].filter(Boolean));
  for(const row of removed)plan.push(`${row[C.code]} silindi`);
  let next=4900000;const added=[ece[6],others[8],others[9]].filter(Boolean).map(row=>{const copy=row.slice();copy[C.code]=next++;plan.push(`${copy[C.code]} eklendi (${copy[C.buyer]})`);return copy;});
  data.asas=[...data.asas.slice(0,3),...rows.filter(r=>!removed.has(r)),...added];
  return plan;
}

async function waitFor(fn,label,timeout=120000){const end=Date.now()+timeout;for(;;){try{if(await fn())return;}catch(_){ }if(Date.now()>end)throw new Error(label+' zaman aşımı\n'+logs.slice(-3000));await new Promise(r=>setTimeout(r,250));}}
async function session(username){
  const r=await fetch(base+'/api/user-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password:PASSWORD})});
  assert.equal(r.status,200,await r.clone().text());
  const cookie=r.headers.get('set-cookie').split(';')[0];
  const api=async(url,options={})=>{const res=await fetch(base+url,{...options,headers:{cookie,'Content-Type':'application/json'}});const text=await res.text();assert.ok(res.ok,url+' '+res.status+' '+text.slice(0,300));return text?JSON.parse(text):null;};
  return {cookie,api};
}
async function refresh(s){
  await s.api('/api/refresh',{method:'POST',body:'{}'});
  await waitFor(async()=>!(await s.api('/api/refresh-status')).running,'yenileme');
}

(async()=>{
  const source=path.join(root,'source');fs.mkdirSync(source);
  const data=build({rows:160,seed:7});writeSource(source,data);
  const env={...process.env,BUYER_LOG_CONFIG_PATH:path.join(root,'config.json'),BUYER_LOG_CENTRAL_IAM_ENABLED:'0',BL_KEEP_ALIVE:'1'};
  for(const key of ['BUYER_LOG_DATA_ROOT','BUYER_LOG_SERVER_DATA_ROOT','BUYER_LOG_LOCAL_DATA_ROOT','BUYER_LOG_TEMP_ROOT','BUYER_LOG_PORTABLE_DATA_ROOT']){env[key]=path.join(root,key.toLowerCase());fs.mkdirSync(env[key],{recursive:true});}
  delete env.BUYER_LOG_AUTH_DATA_ROOT;delete env.BUYER_LOG_IAM_SHARED_ROOT;delete env.BUYER_LOG_LOCAL_DB;
  // Kullanıcı dizini ve buyer'ın kaynak klasörü (Moderatörünki config.sourceFolder).
  fs.writeFileSync(path.join(env.BUYER_LOG_SERVER_DATA_ROOT,'user-access.json'),JSON.stringify(directory([{id:'ece',dataScope:{mode:'CUSTOM',buyers:['Ece B.'],mags:[],mmygs:[],buyingGroups:[]}}])));
  fs.writeFileSync(path.join(env.BUYER_LOG_SERVER_DATA_ROOT,'settings.json'),JSON.stringify({_revision:1,sourceFolders:{ece:source}}));
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH,JSON.stringify({port,host:'127.0.0.1',sourceFolder:source,centralIamEnabled:false,refreshWithExcel:false,updates:{enabled:false}}));
  child=spawn(process.execPath,['server/server.js'],{cwd:app,env,stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
  await waitFor(async()=>(await fetch(base+'/api/auth/users/suggest?q=demo')).status<500,'sunucu açılışı');
  const mod=await session('demo.admin'),ece=await session('ece');
  await refresh(mod);await refresh(ece);
  const plan=mutate(data);writeSource(source,data);
  await refresh(mod);await refresh(ece);
  const [m,e]=await Promise.all([mod.api('/api/refresh-changes?limit=5'),ece.api('/api/refresh-changes?limit=5')]);
  console.log('ASAS değişiklik planı:\n  '+plan.join('\n  '));
  console.log(`Moderatör: ${m.total} değişiklik (mod=${m.mode}, yenileme=${m.refreshes.length}) · ece: ${e.total} değişiklik`);

  if(measure){
    const sample=async s=>{const t=process.hrtime.bigint();const r=await fetch(base+'/api/refresh-changes?limit=20',{headers:{cookie:s.cookie}});const body=await r.text();return {ms:Number(process.hrtime.bigint()-t)/1e6,bytes:Buffer.byteLength(body)};};
    for(const [name,s] of [['moderator',mod],['ece',ece]]){const runs=[];for(let i=0;i<5;i++)runs.push(await sample(s));console.log(`L1 ${name}: ms=${runs.map(r=>r.ms.toFixed(1)).join(', ')} bytes=${runs[0].bytes}`);}
    const file=path.join(env.BUYER_LOG_SERVER_DATA_ROOT,'source-refresh-history.json');console.log('moderator geçmiş dosyası bayt:',fs.existsSync(file)?fs.statSync(file).size:'yok');
  }
  if(shotsDir){
    fs.mkdirSync(shotsDir,{recursive:true});
    const {chromium}=require('playwright');
    const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
    for(const [who,s,lang,theme] of [['moderator',mod,'tr','light'],['moderator',mod,'en','dark'],['ece',ece,'tr','dark'],['ece',ece,'en','light']]){
      const context=await browser.newContext({viewport:{width:1500,height:1000},deviceScaleFactor:2,colorScheme:theme,reducedMotion:'reduce'});
      const [name,...val]=s.cookie.split('=');await context.addCookies([{name,value:val.join('='),url:base}]);
      await context.addInitScript(([lang,theme])=>{try{localStorage.setItem('bl.releaseNotes.lastSeenStable.v1','99.0.0');localStorage.setItem('appLang',lang);localStorage.setItem('lcw.appLang',lang);localStorage.setItem('lcw.theme',theme);localStorage.setItem('bl.theme',theme);}catch(_){}} ,[lang,theme]);
      const page=await context.newPage(),errors=[];page.on('pageerror',err=>errors.push(err.message));
      await page.goto(base,{waitUntil:'domcontentloaded'});
      await page.getByText(/Buyer Log'a devam et|Continue to Buyer Log/).first().click({timeout:8000}).catch(()=>{});
      await page.waitForFunction(()=>!document.getElementById('blBootGuard'),null,{timeout:90000});
      await page.evaluate(lang=>{if(typeof applyLanguage==='function'&&typeof appLang!=='undefined'&&appLang!==lang)applyLanguage(lang);},lang);
      await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
      await page.locator('nav.tabs button[data-tab="overview"]').click().catch(()=>{});
      await page.waitForSelector('#ovRefreshChanges .ovRcRow',{timeout:60000});
      const widget=page.locator('#ovRefreshChanges');await widget.scrollIntoViewIfNeeded();await page.waitForTimeout(500);
      const file=path.join(shotsDir,`refresh-changes-${who}-${lang}-${theme}.png`);await widget.screenshot({path:file});
      if(who==='moderator'&&lang==='tr'){await page.locator('#ovRefreshChanges .ovRcRow').first().click();await page.waitForTimeout(1500);await page.screenshot({path:path.join(shotsDir,'refresh-changes-drawer-tr.png')});}
      if(errors.length)console.log(`${who}/${lang}: sayfa hataları:`,errors);
      console.log('ekran görüntüsü:',file);
      await context.close();
    }
    await browser.close();
  }
  if(measure||shotsDir){child.kill();fs.rmSync(root,{recursive:true,force:true});return;}
  console.log(`\nBuyer Log demo hazır: ${base}\n  Moderatör: kullanıcı demo.admin · şifre ${PASSWORD} (kapsam: Tümü)\n  Buyer:     kullanıcı ece · şifre ${PASSWORD} (kapsam: Buyer = Ece B.)\n  Genel Bakış › 1. sayfa › "Son Bakışımdan Beri". Kapatmak için Ctrl+C.\n  Geçici klasör: ${root}`);
  const stop=()=>{child.kill();fs.rmSync(root,{recursive:true,force:true});process.exit(0);};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
})().catch(err=>{console.error(err);console.error(logs.slice(-3000));child?.kill();process.exit(1);});
