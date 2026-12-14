/* Koleksiyon › Fiyat Merdiveni — gerçek Buyer Log üzerinde demo (izole sahte veri).
   Kullanıcının çalışma alanını/yapılandırmasını hiç okumaz; geçici klasörde çalışır.

   Kullanım (resources/app içinden):
     node scripts/price-ladder-demo.js                 → sunucuyu açık tutar, adresi ve moderator şifresini yazar
     node scripts/price-ladder-demo.js --port 6520     → farklı port
     node scripts/price-ladder-demo.js --check <dir>   → Playwright ile TR/EN, açık/koyu ekran görüntüsü + L1 ölçümü, sonra kapanır
   Tarayıcıda: adresi açın, "moderator" ile yazdırılan şifreyle girin, Koleksiyon › Araçlar › Fiyat Merdiveni.
   PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH yerel Chromium seçer. Durdurmak için Ctrl+C. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict'),{spawn}=require('node:child_process');
const XLSX=require('xlsx');
const arg=(name,fallback)=>{const i=process.argv.indexOf(name);return i>0&&process.argv[i+1]?process.argv[i+1]:fallback;};
const app=path.resolve(__dirname,'..'),root=fs.mkdtempSync(path.join(os.tmpdir(),'buyerlog-price-ladder-')),port=Number(arg('--port',6517)),base='http://127.0.0.1:'+port;
const checkDir=arg('--check',''),measureOnly=process.argv.includes('--measure');
let child,browser,logs='';

// Deterministik PRNG: aynı demo her koşuda aynı merdiveni üretir.
function rng(seed){let a=seed>>>0;return ()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};}
const rand=rng(20261214),round=v=>Math.round(v*100)/100;
const between=(lo,hi)=>round(lo+rand()*(hi-lo));
const COLOURS=[['SIYAH','S01'],['LACIVERT','L02'],['GRI MELANJ','G05'],['EKRU','E03']]; // i18n-ignore
const MOTIFS=['Orbit','Comet','River','Maple','Pixel','Harbor','Cedar','Nova','Atlas','Echo','Drift','Summit'];
/* Gruplar: kasıtlı kümeler, boşluklar ve bant dışı modeller. MN · T-SHIRT için LFL
   kaynağı bilerek yok ("kaynak yok" durumu). */
const GROUPS=[
  {mag:'KB',category:'KAZAK',models:44,bands:[[7.4,9.4,26],[11.6,13.1,15]],outliers:[19.9,3.4],ly:{models:34,bands:[[6.9,8.8,22],[10.2,11.4,12]]}}, // i18n-ignore
  {mag:'KB',category:'T-SHIRT',models:40,bands:[[3.1,4.5,30],[5.8,6.6,8]],outliers:[9.8],ly:{models:36,bands:[[3.0,4.2,28],[5.0,5.6,8]]}},
  {mag:'KG',category:'SWEATSHIRT',models:36,bands:[[5.9,7.1,18],[8.6,9.9,15]],outliers:[14.5],ly:{models:30,bands:[[6.2,7.6,20],[8.0,8.9,10]]}},
  {mag:'MN',category:'T-SHIRT',models:31,bands:[[4.2,5.6,24],[6.9,7.6,6]],outliers:[11.2],ly:null},
];

function buildCollection(){
  const rows=[];let id=0,plm=910000;
  GROUPS.forEach((g,gi)=>{
    const prices=[];g.bands.forEach(([lo,hi,n])=>{for(let i=0;i<n;i++)prices.push(between(lo,hi));});prices.push(...g.outliers);
    prices.slice(0,g.models).forEach((price,mi)=>{
      plm+=7;
      const name=`${MOTIFS[(mi+gi*3)%MOTIFS.length]} ${g.category.charAt(0)}${g.category.slice(1).toLowerCase()} ${mi+1}`;
      // Her 5. model 2–3 renk varyantlı (aynı PLM + model + MB ayı → Koleksiyon model grubu).
      const colours=mi%5===0?COLOURS.slice(0,2+(mi%10===0?1:0)):[COLOURS[mi%COLOURS.length]];
      // Birkaç modelde lisans var ama royalty kuralı yok → Final FOB hesaplanamaz (0 sayılmaz).
      const licensed=mi===3&&gi<2;
      colours.forEach(([colour,colourCode])=>{
        id++;
        rows.push({id,plmId:String(plm),modelKod:name,season:'S27',inStoreMonth:'MARCH 2027',urunTipi:g.category,mag:g.mag,buyer:'DEMO BUYER',mmyg:g.mag,
          quantity:String(1200+((id*137)%40)*100),durum:'Fiyatlandı',colour,colourCode,targetPrice:String(price),... (licensed?{lisans:'DEMO LICENCE',licensor:'DEMO LICENSOR'}:{})}); // i18n-ignore
      });
    });
  });
  return rows;
}

/* LY siparişleri: Koleksiyon LFL/Previous Season referansı ASAS siparişlerinden üretilir
   (compute-collection-lfl-reference). Demo ASAS'a gerçek başlıklarla S26 siparişleri eklenir. */
function appendLyOrders(asas){
  const header=asas[2],at=name=>header.indexOf(name);let code=7100000;
  GROUPS.forEach((g,gi)=>{
    if(!g.ly)return;
    let n=0;
    g.ly.bands.forEach(([lo,hi,count])=>{for(let i=0;i<count&&n<g.ly.models;i++,n++){
      const name=`LY ${MOTIFS[(n+gi)%MOTIFS.length]} ${g.category.charAt(0)}${g.category.slice(1).toLowerCase()} ${n+1}`,fob=between(lo,hi),plm=String(700000+gi*1000+n);
      // Aynı modelin 1–2 siparişi (adet ağırlıklı tek nokta); her 9. sipariş Türkiye (TRY, LFL kuralıyla USD kıyasına girmez).
      const orders=n%4===0?2:1;
      for(let o=0;o<orders;o++){
        const row=new Array(header.length).fill('');code++;
        const set=(key,value)=>{if(at(key)>=0)row[at(key)]=value;};
        const qty=(8+((code*31)%30))*100;
        set('Sipariş Kod',code);set('Renk','SIYAH');set('Renk Kod','S01');set('Net Alım Sipariş Miktarı',qty);set('Kalan Alım Sipariş Miktarı',0);set('Antrepoya Giren Miktar',qty); // i18n-ignore
        set('FOB Fiyatı',round(fob*(o?1.04:1)));set('Plm Kod',plm);set('Üretici','DEMO KNIT');set('Sezon','S26');set('Ürün Klasman',g.category);set('Merch Alt Grup Kod',g.mag);set('Merch Marka Yaş Grup Kod',g.mag); // i18n-ignore
        set('Buyer Grup (TR)','DEMO GROUP');set('Siparişin Üretildiği Ülke',code%9===0?'TURKIYE':'MISIR');set('Model Adı',name);set('Buyer','DEMO BUYER'); // i18n-ignore
        set('Orijinal Exfactory Merch Tarih','2026-01-20');set('Retail Depo Tarih Yıl Ay Gün','2026-02-20');set('Model Bütçe Tarih Yıl Ay Gün','2026-03-15');set('Sipariş Yerleştirme MerchTarih','2025-10-01'); // i18n-ignore
        asas.push(row);
      }
    }});
  });
}

async function main(){
  const source=path.join(root,'source');fs.mkdirSync(source);
  const data=require('./generate-demo-data.js').build({rows:80,seed:7});appendLyOrders(data.asas);
  const book=(file,sheet,aoa)=>{const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(aoa),sheet);XLSX.writeFile(wb,path.join(source,file),{bookType:'xlsx'});};
  book('ASAS - Demo.xlsx','ASAS',data.asas);book('Antrepo - Demo.xlsx','Antrepo Raporu',data.antrepo);book('LFL - Demo.xlsx','LFL',data.lfl);
  const env={...process.env,BUYER_LOG_CONFIG_PATH:path.join(root,'config.json'),BL_KEEP_ALIVE:'1'};
  for(const key of ['BUYER_LOG_DATA_ROOT','BUYER_LOG_SERVER_DATA_ROOT','BUYER_LOG_LOCAL_DATA_ROOT','BUYER_LOG_TEMP_ROOT']){env[key]=path.join(root,key.toLowerCase());fs.mkdirSync(env[key],{recursive:true});}
  env.BUYER_LOG_AUTH_DATA_ROOT=path.join(env.BUYER_LOG_SERVER_DATA_ROOT,'auth');fs.mkdirSync(env.BUYER_LOG_AUTH_DATA_ROOT,{recursive:true});
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH,JSON.stringify({port,host:'127.0.0.1',sourceFolder:source,refreshWithExcel:false,updates:{enabled:false}}));
  child=spawn(process.execPath,['server/server.js'],{cwd:app,env,stdio:['ignore','pipe','pipe']});child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
  for(let i=0;i<160;i++){try{if((await fetch(base+'/api/user-profiles')).ok)break;}catch{}await new Promise(r=>setTimeout(r,250));}
  const password=crypto.randomBytes(12).toString('hex');
  const login=await fetch(base+'/api/user-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:'moderator',newPassword:password,password})});assert.equal(login.status,200,await login.clone().text());
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const api=async(url,options={})=>{const r=await fetch(base+url,{...options,headers:{cookie,'Content-Type':'application/json'}});assert.ok(r.ok,url+' '+await r.clone().text());return r.json();};
  await api('/api/refresh',{method:'POST',body:'{}'});for(let i=0;i<240;i++){if(!(await api('/api/refresh-status')).running)break;await new Promise(r=>setTimeout(r,250));}
  const rows=buildCollection();
  await api('/api/collection-workspaces/moderator',{method:'PUT',body:JSON.stringify({rows,nextId:rows.length+1,manufacturers:[],customColumns:[],statusCatalog:[]})});
  const reference=await api('/api/collection-lfl-reference?rebuild=1');
  const lyKeys=(reference.references||[]).filter(r=>r.season==='S26'&&!r.month&&!r.throughMonth).map(r=>`${r.mag}·${r.category}·${r.currency}:${r.count}`);
  console.log(`Demo Koleksiyon: ${rows.length} satır · LFL LY referansları: ${lyKeys.join(', ')||'yok'}`);
  if(checkDir||measureOnly)return check(cookie,checkDir||path.join(root,'shots'));
  console.log(`\nBuyer Log (demo) hazır: ${base}\n  Kullanıcı: moderator  Şifre: ${password}\n  Koleksiyon › Araçlar › Fiyat Merdiveni\n  Veri klasörü: ${root}\n  Durdurmak için Ctrl+C.`);
}

async function check(cookie,dir){
  const {chromium}=require('playwright');
  fs.mkdirSync(dir,{recursive:true});
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,headless:true,args:['--no-sandbox']});
  const results={};
  for(const [lang,theme] of [['tr','light'],['en','dark'],['tr','dark'],['en','light']]){
    const context=await browser.newContext({viewport:{width:1500,height:940},deviceScaleFactor:2,reducedMotion:'reduce'});
    const [name,...val]=cookie.split('=');await context.addCookies([{name,value:val.join('='),url:base}]);
    await context.addInitScript(({lang,theme})=>{localStorage.setItem('bl.releaseNotes.lastSeenStable.v1','99.0.0');},{lang,theme});
    const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base,{waitUntil:'domcontentloaded'});await page.waitForSelector('nav.tabs button[data-tab="koleksiyon"]',{timeout:60000});
    await page.getByText(/Buyer Log'a devam et|Continue to Buyer Log/).first().click({timeout:6000}).catch(()=>{});
    await page.waitForFunction(()=>!document.getElementById('blBootGuard'),null,{timeout:60000});
    await page.evaluate(({lang,theme})=>{applyLanguage(lang);applyTheme(theme);},{lang,theme});
    await page.locator('nav.tabs button[data-tab="koleksiyon"]').click();
    await page.waitForFunction(()=>document.querySelectorAll('#kolTable tbody tr').length>=5,null,{timeout:60000});await page.waitForTimeout(800);
    const tag=`${lang}-${theme}`;
    if(lang==='tr'&&theme==='light'){
      // L1: panel kapalıyken sayfa değiştirme ve sıralama (renderKol) süresi; panel açılış süresi.
      results.closed=await page.evaluate(async()=>{const t=[];for(let i=0;i<7;i++){const s=performance.now();renderKol();t.push(performance.now()-s);}return t;});
      results.featureLoadedBefore=await page.evaluate(()=>Boolean(window.BLCollectionPriceLadderEngine||window.BLCollectionPriceLadder));
      // Sayfa değiştirme (tablo aralığı ›) ve sıralama gerçek kontrollerle: her biri tam renderKol tetikler.
      results.pageSort=await page.evaluate(async()=>{const t=[];const bar=document.querySelector('#view-koleksiyon .tableRangeBar');const size=bar.querySelector('[data-range-size]');size.value='50';size.dispatchEvent(new Event('change'));
        for(let i=0;i<6;i++){const s=performance.now();bar.querySelector(i%2?'[data-range-prev]':'[data-range-next]').click();t.push(performance.now()-s);}
        // Sıralama: başlık tıklama işleyicisinin yaptığı (kolSort + renderKol).
        for(let i=0;i<4;i++){const s=performance.now();kolSort={key:'targetPrice',dir:i%2?-1:1};renderKol();t.push(performance.now()-s);}
        return t.map(v=>Math.round(v));});
      if(measureOnly){console.log(JSON.stringify(results));return;}
    }
    await page.locator('#kolToolsBtn').click();await page.locator('#kolPriceLadderBtn').click();
    await page.waitForSelector('.plModal [data-pl-group]',{timeout:30000});
    await page.locator('.plModal [data-pl-group]').first().click();
    await page.waitForFunction(()=>!document.querySelector('.plLyState'),null,{timeout:30000});
    if(lang==='tr'&&theme==='light'){
      results.openMs=await page.evaluate(()=>Number(document.querySelector('.plOverlay').dataset.openMs));
      results.groups=await page.evaluate(()=>[...document.querySelectorAll('[data-pl-group]')].map(b=>b.textContent.trim()));
    }
    await page.locator('.plModal [data-pl-point^="cy:"].is-outlier, .plModal [data-pl-point^="cy:"]').first().click();
    await page.waitForTimeout(300);
    await page.screenshot({path:path.join(dir,`price-ladder-${tag}.png`)});
    if(tag==='tr-light'){
      // "Kaynak yok" grubu (MN · T-SHIRT) ve satıra git.
      await page.locator('.plModal [data-pl-group]').last().click();await page.waitForFunction(()=>!document.querySelector('.plLyState'),null,{timeout:30000});
      await page.screenshot({path:path.join(dir,'price-ladder-tr-light-no-source.png')});
      await page.locator('.plModal [data-pl-point^="cy:"]').last().click();
      await page.locator('[data-pl-goto]').first().click();await page.waitForTimeout(600);
      results.located=await page.evaluate(()=>Boolean(document.querySelector('#kolTable tr.plLocated')));
      await page.screenshot({path:path.join(dir,'price-ladder-tr-light-goto.png')});
      results.closedAfter=await page.evaluate(async()=>{const t=[];for(let i=0;i<7;i++){const s=performance.now();renderKol();t.push(performance.now()-s);}return t;});
    }
    results[tag+'Errors']=errors;
    await context.close();
  }
  console.log(JSON.stringify(results,null,1));
}

const stop=()=>{try{browser?.close();}catch{}try{child?.kill();}catch{}try{fs.rmSync(root,{recursive:true,force:true});}catch{}};
process.on('SIGINT',()=>{stop();process.exit(0);});
main().then(()=>{if(checkDir||measureOnly){stop();process.exit(0);}}).catch(error=>{console.error(error);console.error(logs.slice(-4000));stop();process.exit(1);});
