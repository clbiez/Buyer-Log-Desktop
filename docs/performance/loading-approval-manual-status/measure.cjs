'use strict';
// L2 A/B: yenileme (parse), CP page projection, backlog JSON export ve istemci hesap motorları.
// Kullanım (repo kökünden): [BL_PERF_APP=<main worktree>/resources/app] BL_PERF_ORDERS=15000 node docs/performance/loading-approval-manual-status/measure.cjs
// Sentetik veri; gerçek iş verisi yok. Her koşu taze süreç ve taze veri klasörüdür.
const fs=require('fs'),path=require('path'),os=require('os'),assert=require('assert/strict'),crypto=require('crypto'),{spawn,execFileSync}=require('child_process');
const app=path.resolve(process.env.BL_PERF_APP||'resources/app'),XLSX=require(app+'/node_modules/xlsx');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'bl-approval-perf-')),port=Number(process.env.BL_PERF_PORT||6497),base=`http://127.0.0.1:${port}`;
const env={...process.env};for(const [key,dir] of Object.entries({BUYER_LOG_DATA_ROOT:'app',BUYER_LOG_SERVER_DATA_ROOT:'server',BUYER_LOG_LOCAL_DATA_ROOT:'local',BUYER_LOG_TEMP_ROOT:'temp'})){env[key]=path.join(root,dir);fs.mkdirSync(env[key],{recursive:true});}
env.BL_DATA_DIR=env.BUYER_LOG_SERVER_DATA_ROOT;env.BUYER_LOG_CONFIG_PATH=path.join(root,'config.json');const source=path.join(root,'source');fs.mkdirSync(source);fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH,JSON.stringify({port,sourceFolder:source}));
// Fixture her iki tarafta aynı (candidate) üreticiden kurulur; baytlar hash ile kaydedilir.
const generator=require(path.resolve('resources/app/scripts/generate-demo-data'));
const demo=generator.build({rows:1,seed:7});
const h=demo.asas[2],tpl=demo.asas[3];
for(const [k,v] of Object.entries({'Net Alım Sipariş Miktarı':1000,'Kalan Alım Sipariş Miktarı':400,'Antrepoya Giren Miktar':600,'Orijinal Exfactory Merch Tarih':'2090-01-01','Retail Depo Tarih Yıl Ay Gün':'2090-03-12','Model Bütçe Tarih Yıl Ay Gün':'2090-04-12','Buying Son Onay Tarihi':'2020-01-01'}))tpl[h.indexOf(k)]=v; // i18n-ignore
const ah=demo.antrepo[0],sample=demo.antrepo[1];
const partials=[1,2].map(n=>{const a=[...sample];for(const [k,v] of Object.entries({'Yükleme Toplam Adet':300,'Net Alım Sipariş Miktarı':1000,'Supplier Portal Statü':'Depoda','HANDOVER Tarihi':`2020-01-0${n+1}`,'Tahmini Antrepo Giriş Tarihi':'2020-03-12','Vasita Tanim':'Gemi'}))a[ah.indexOf(k)]=v;return a;}); // i18n-ignore
const orders=Number(process.env.BL_PERF_ORDERS||1000);
const asas=demo.asas.slice(0,3),antrepo=[ah];
for(let i=0;i<orders;i++){
  const row=[...tpl];row[0]+=i;
  // Tek sıradakiler: onay var, IAS kaydı yok (aday: Yükleme Onayı Verildi). Çift: iki eski parsiyel (Üretimde kalır).
  if(i%2===1){row[h.indexOf('Antrepoya Giren Miktar')]=0;row[h.indexOf('Kalan Alım Sipariş Miktarı')]=1000;row[h.indexOf('Buying Son Onay Tarihi')]='2026-11-20';} // i18n-ignore
  asas.push(row);
  if(i%2===0)for(const x of partials){const p=[...x];p[0]+=i;antrepo.push(p);}
}
const hashes={};
for(const [name,rows] of [['ASAS',asas],['Antrepo',antrepo]]){const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),name);const file=path.join(source,name+'.xlsx');XLSX.writeFile(wb,file);hashes[name]=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
const started=performance.now();const log=fs.openSync(path.join(root,'server.log'),'a'),server=spawn(process.execPath,['--max-old-space-size=8192','server/server.js'],{cwd:app,env,stdio:['ignore',log,log]});let cookie;
async function api(url,body){const res=await fetch(base+url,{method:body?'POST':'GET',headers:{cookie,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});assert.ok(res.ok,url+' '+res.status+' '+(await res.clone().text()).slice(0,300));return res;}
const rss=()=>Number(fs.readFileSync(`/proc/${server.pid}/status`,'utf8').match(/VmRSS:\s+(\d+)/)[1]);
const readCpu=()=>{const a=fs.readFileSync(`/proc/${server.pid}/stat`,'utf8').split(' ');return Number(a[13])+Number(a[14]);};
const median=a=>{const s=[...a].sort((x,y)=>x-y);return s[Math.floor(s.length/2)];};
async function timed(url,n){const first=performance.now();const body=await(await api(url)).text();const firstMs=performance.now()-first;const repeat=[],mem=[];for(let i=0;i<n;i++){const t=performance.now();await(await api(url)).arrayBuffer();repeat.push(performance.now()-t);mem.push(rss());}return {firstMs,repeat,repeatMedian:median(repeat),rssKiB:mem,bytes:body.length,body};}
(async()=>{
  for(let i=0;i<400;i++){try{if((await fetch(base+'/api/health')).status<500)break;}catch{}await new Promise(r=>setTimeout(r,250));}
  const login=await fetch(base+'/api/user-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:'moderator',password:'demo-approval-123',newPassword:'demo-approval-123'})});assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];
  await api('/api/refresh',{});
  for(let i=0;i<2400;i++){if(!(await(await api('/api/refresh-status')).json()).running)break;await new Promise(r=>setTimeout(r,250));}
  const readyMs=performance.now()-started,cpuBefore=readCpu();
  const cp=await timed('/api/page-projection/cp',5);
  const backlog=await timed('/api/backlog-export?format=json',5);
  const cpuTicks=readCpu()-cpuBefore;
  const cpRows=(()=>{const j=JSON.parse(cp.body);return j.rows||j.payload?.rows||j.data?.rows||[];})();
  const backlogRows=JSON.parse(backlog.body).rows;
  assert.equal(cpRows.length,orders,'cp rows');
  const statusCounts={};for(const r of cpRows){const s=r.STATUS;statusCounts[s]=(statusCounts[s]||0)+1;}
  fs.writeFileSync(path.join(root,'cp.json'),JSON.stringify(cpRows));fs.writeFileSync(path.join(root,'backlog.json'),JSON.stringify(backlogRows));
  const client=JSON.parse(execFileSync(process.execPath,[path.join(__dirname,'client-compute.cjs'),app,path.join(root,'cp.json'),path.join(root,'backlog.json')],{encoding:'utf8',maxBuffer:1<<26}));
  if(process.env.BL_PERF_KEEP){fs.mkdirSync(process.env.BL_PERF_KEEP,{recursive:true});for(const f of ['cp.json','backlog.json'])fs.copyFileSync(path.join(root,f),path.join(process.env.BL_PERF_KEEP,f));}
  delete cp.body;delete backlog.body;
  console.log(JSON.stringify({kind:process.env.BL_PERF_APP?'main':'candidate',orders,asasRows:asas.length-3,antrepoRows:antrepo.length-1,hashes,readyMs,cp,backlog:{...backlog,rows:backlogRows.length},cpuTicks,statusCounts,client}));
})().catch(e=>{console.error(e);console.error(root);process.exitCode=1;}).finally(()=>{server.kill('SIGTERM');setTimeout(()=>{try{fs.rmSync(root,{recursive:true,force:true});}catch{}},1500);});
