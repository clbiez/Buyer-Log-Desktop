'use strict';
/* e2e-20261206 · akış E — Data Model yolunda kaynak değişmeden yenileme sayfa önbelleğini yeniden kullanır.

   Gerçek sunucu süreci, gerçek /api/refresh ve gerçek model-refresh.js; yalnız DAX yürütücüsü sentetik
   satırları döndürür (benchmark-post-refresh-window.js ile aynı kaynak). Ölçülen hata: her yenileme
   bağlantının lastRun telemetrisini yazdığı için sayfa önbelleği bağlam özeti değişiyor, kaynak aynı
   kalsa bile bütün projeksiyonlar baştan üretiliyordu (60k'da ~27 sn; çıktı bayt bayt aynı).
   Bayat veri koruması: kaynak satırı ya da not (override) değişince projeksiyon yeniden üretilir. */
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');

const APP=path.join(__dirname,'..');
const PASSWORD='unchanged-refresh-test-123';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const sha=buffer=>crypto.createHash('sha256').update(buffer).digest('hex');
async function freePort(){
  const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));
  const {port}=socket.address();await new Promise(resolve=>socket.close(resolve));return port;
}

test('Data Model: kaynak değişmeden yenileme aynı önbellek neslini yeniden kullanır; kaynak/override değişince yeniden üretir',{timeout:240000},async t=>{
  const {buildFixture}=require('../scripts/benchmark-post-refresh-window');
  const source=buildFixture(APP,400);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'buyerlog-unchanged-refresh-'));
  const preload=path.join(root,'model-rows-preload.js');
  fs.writeFileSync(preload,`'use strict';
const fs=require('node:fs'),path=require('node:path');
const mq=require(${JSON.stringify(path.join(APP,'server','lib','modelQuery'))});
mq.discoverSchema=async()=>({columns:[],measures:[]});
mq.runModelRows=async plan=>{const rows=JSON.parse(fs.readFileSync(path.join(${JSON.stringify(source.dir)},/'Ithalat'/.test(plan.query)?'ias.json':'asas.json'),'utf8'));return {rows,rowCount:rows.length};};
`);
  fs.mkdirSync(path.join(root,'local'),{recursive:true});fs.mkdirSync(path.join(root,'data'),{recursive:true});
  fs.writeFileSync(path.join(root,'local','data-cleanup-state.json'),JSON.stringify({schemaVersion:1,lastCheckAt:new Date().toISOString()})+'\n');
  fs.writeFileSync(path.join(root,'data','overrides.json'),JSON.stringify({asasSourceMode:'database',antrepoSourceMode:'database',lflSourceMode:'database',_revision:1}));
  fs.writeFileSync(path.join(root,'data','settings.json'),JSON.stringify({modelConnections:JSON.parse(fs.readFileSync(path.join(source.dir,'connections.json'),'utf8')),_revision:1}));
  const env={...process.env,BUYER_LOG_CENTRAL_IAM_ENABLED:'0',BUYER_LOG_SERVER_DATA_ROOT:path.join(root,'data'),BUYER_LOG_AUTH_DATA_ROOT:path.join(root,'data'),
    BUYER_LOG_DATA_ROOT:path.join(root,'app'),BUYER_LOG_LOCAL_DATA_ROOT:path.join(root,'local'),BUYER_LOG_LOCAL_DB:path.join(root,'local','BuyerLogLocal.db'),
    BUYER_LOG_CONFIG_PATH:path.join(root,'config.json'),BUYER_LOG_TEMP_ROOT:path.join(root,'tmp'),BL_PLAN_ACTUAL_CAPTURE_DELAY_MS:'1'};
  const port=await freePort(),base=`http://127.0.0.1:${port}`;
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH,JSON.stringify({port,host:'127.0.0.1'}));
  let log='';
  const server=spawn(process.execPath,['--require',preload,path.join(APP,'server','server.js')],{cwd:APP,env,stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',chunk=>{log+=chunk;});server.stderr.on('data',chunk=>{log+=chunk;});
  t.after(async()=>{
    if(server.exitCode===null){const done=new Promise(resolve=>server.once('exit',resolve));server.kill('SIGTERM');await Promise.race([done,delay(10000)]);if(server.exitCode===null)server.kill('SIGKILL');}
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});fs.rmSync(source.holder,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  let ready=false;
  for(let i=0;i<240&&!ready;i++){
    if(server.exitCode!==null)break;
    try{ready=(await fetch(base+'/api/status')).status<500;}catch(_){await delay(250);}
  }
  assert.ok(ready,'server did not start\n'+log.slice(-3000));
  const login=await fetch(base+'/api/user-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:'moderator',password:PASSWORD,newPassword:PASSWORD})});
  assert.equal(login.status,200);
  const cookie=String(login.headers.get('set-cookie')||'').split(';')[0];
  const manifestFile=path.join(root,'local','page-cache','moderator','manifest.json');
  const manifest=()=>JSON.parse(fs.readFileSync(manifestFile,'utf8'));
  const lastRunAt=()=>JSON.parse(fs.readFileSync(path.join(root,'data','settings.json'),'utf8')).modelConnections.find(item=>item.id==='asas').lastRun.at;
  async function refresh(){
    const accepted=await fetch(base+'/api/refresh',{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:'{}'});
    assert.equal(accepted.status,202,await accepted.text());
    for(let i=0;i<600;i++){
      await delay(100);
      const status=await (await fetch(base+'/api/refresh-status',{headers:{cookie}})).json();
      if(!status.running){assert.equal(status.error,null,JSON.stringify(status.error)+'\n'+log.slice(-3000));return status;}
    }
    assert.fail('refresh timed out\n'+log.slice(-3000));
  }
  async function projection(module){
    const response=await fetch(base+'/api/page-projection/'+module,{headers:{cookie}});
    assert.equal(response.status,200);
    const body=Buffer.from(await response.arrayBuffer());
    return {cache:response.headers.get('x-page-cache'),generation:response.headers.get('x-page-cache-generation'),sha:sha(body),rows:JSON.parse(body.toString('utf8')).rows};
  }
  const MODULES=['collection-catalog','cp','order-summary','orders','overview'];

  await refresh();
  const first=manifest(),firstRun=lastRunAt(),cpFirst=await projection('cp'),ordersFirst=await projection('orders');
  assert.deepEqual(Object.keys(first.modules).sort(),MODULES);
  assert.ok(cpFirst.rows.length>100);

  // 1) Kaynak ve bütün girdiler aynı: nesil, bağlam ve modül baytları değişmez; son yenileme zamanı ilerler.
  await delay(1100);
  const unchangedStatus=await refresh();
  const second=manifest();
  assert.notEqual(lastRunAt(),firstRun,'lastRun telemetrisi yine yazılmalı (Veri Yönetimi ekranı)');
  assert.equal(second.contextHash,first.contextHash,'bağlam özeti lastRun ile değişmemeli');
  assert.equal(second.activeGeneration,first.activeGeneration,'kaynak değişmediyse önbellek nesli yeniden kullanılır');
  assert.deepEqual([...second.performance.reusedModules].sort(),MODULES);
  assert.deepEqual(second.modules,first.modules);
  assert.deepEqual(second.moduleInputKeys,first.moduleInputKeys);
  assert.notEqual(second.sourceLoadedAt,first.sourceLoadedAt,'manifest yeni yenilemenin zamanını taşır');
  assert.equal(second.runtimeMeta.loadedAt,second.sourceLoadedAt);
  assert.equal(unchangedStatus.summary.hasChanges,false);
  const cpSecond=await projection('cp'),ordersSecond=await projection('orders');
  assert.equal(cpSecond.cache,'hit');assert.equal(cpSecond.sha,cpFirst.sha);assert.equal(ordersSecond.sha,ordersFirst.sha);
  assert.equal(cpSecond.generation,first.activeGeneration);

  // 2) Bayat veri koruması — kaynak satırı değişti: yeni nesil, yeni CP baytları, değişen değer görünür.
  const asasFile=path.join(source.dir,'asas.json'),asas=JSON.parse(fs.readFileSync(asasFile,'utf8'));
  const code=cpFirst.rows[0]['Order Code'];
  let touched=0;
  for(const row of asas)if(String(row['Sipariş Kod'])===String(code)){row['Model Adı']='E2E CHANGED MODEL';touched++;} // i18n-ignore
  assert.ok(touched>0,'fixture row for the first CP order was not found');
  fs.writeFileSync(asasFile,JSON.stringify(asas));
  const changedStatus=await refresh();
  const third=manifest(),cpThird=await projection('cp');
  assert.equal(third.contextHash,first.contextHash);
  assert.notEqual(third.activeGeneration,first.activeGeneration,'kaynak değişince yeni nesil yazılır');
  assert.notEqual(third.moduleInputKeys.cp,first.moduleInputKeys.cp);
  assert.notEqual(cpThird.sha,cpFirst.sha);
  assert.equal(changedStatus.summary.hasChanges,true);
  assert.ok(cpThird.rows.some(row=>String(row['Order Code'])===String(code)&&row['Model Name']==='E2E CHANGED MODEL'),'değişen kaynak değeri projeksiyonda görünmeli');

  // 3) Bayat veri koruması — override (not) değişti, kaynak aynı: bağlam değişir, sonraki yenileme eski nesli yeniden kullanmaz.
  const target=cpThird.rows.find(row=>Number.isSafeInteger(Number(row['Order Code']))&&row['Model Name']&&row['C.Code']);
  const saved=await fetch(base+'/api/overrides/rows',{method:'POST',headers:{cookie,'Content-Type':'application/json','X-Client-Id':'test'},
    body:JSON.stringify({items:[{orderCode:Number(target['Order Code']),patch:{model:String(target['Model Name']),ccode:String(target['C.Code']),notes:{Notes:'e2e override note'}},base:{notes:{Notes:''}}}]})});
  assert.equal(saved.status,200,await saved.text());
  await refresh();
  const fourth=manifest(),cpFourth=await projection('cp');
  assert.notEqual(fourth.contextHash,third.contextHash,'override revizyonu bağlam özetinde kalır');
  assert.notEqual(fourth.moduleInputKeys.cp,third.moduleInputKeys.cp);
  assert.ok(cpFourth.rows.some(row=>String(row['Order Code'])===String(target['Order Code'])&&JSON.stringify(row).includes('e2e override note')),'not projeksiyonda görünmeli');

  // 4) Girdiler yine aynı: yeni durumun nesli yeniden kullanılır (tek seferlik değil, kalıcı davranış).
  await refresh();
  const fifth=manifest();
  assert.equal(fifth.activeGeneration,fourth.activeGeneration);
  assert.equal((await projection('cp')).sha,cpFourth.sha);
});
