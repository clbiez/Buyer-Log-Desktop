'use strict';
/* e2e-20261206 · akış E — sayfa önbelleği bağlam özeti çalışma telemetrisi taşımaz.

   Ölçülen kök neden (Data Model yolu, 60k sentetik): kaynak DEĞİŞMEDEN ikinci yenileme soğukla aynı
   sürüyordu (54–56 sn / 57 sn). Her yenileme recordModelConnectionRun ile bağlantının lastRun kaydını
   (zaman, süre, satır sayısı) yazar; pageProjectionContext bu kaydı effectiveConnections içinde özetlediği
   için bağlam özeti her yenilemede değişiyor, modül girdi anahtarları eşleşmiyor ve bayt bayt aynı
   CP/Siparişler/Genel Bakış projeksiyonları baştan üretiliyordu (~27 sn). lastRun yapılandırma değildir
   (aynı kural: data-domain/legacy-adapter configRevision). */
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),zlib=require('node:zlib'),crypto=require('node:crypto');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'buyerlog-context-telemetry-'));process.env.BUYER_LOG_LOCAL_DATA_ROOT=root;
const cache=require('../server/lib/page-projection-cache');
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const SERVER=fs.readFileSync(path.join(__dirname,'..','server','server.js'),'utf8');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const entry=value=>({buffer:zlib.gzipSync(JSON.stringify(value)),uncompressedBytes:Buffer.byteLength(JSON.stringify(value))});
const connection=(extra={})=>({id:'asas',_configVersion:1,role:'asas',server:'s',catalog:'ASAS',refreshEnabled:true,
  horizon:{table:'Model Özellikleri',seasons:['6W26']},scopes:[{id:'sc1',targets:['cp','orders'],enabled:true,horizon:{seasons:['6W26']}}], // i18n-ignore
  mapping:{'Sipariş Kod':{table:'Model Özellikleri',name:'Sipariş Kod',kind:'column'}},cpColumns:[],lastRun:null,...extra}); // i18n-ignore
const run=(at,elapsedMs)=>({at,ok:true,rowCount:60000,elapsedMs,provider:'msolap',outFile:'',error:''});

test('bağlam bağlantıları: lastRun telemetrisi özeti değiştirmez, yapılandırma değiştirir', () => {
  const first=[connection({lastRun:run('2026-12-06T03:34:20.000Z',7100)})],second=[connection({lastRun:run('2026-12-06T03:36:17.000Z',8300)})];
  assert.equal(hash(cache.contextConnections(first)),hash(cache.contextConnections(second)));
  // Hiç çalışmamış bağlantıda (lastRun:null) kayıt aynen kalır: bu kurulumların özeti formül değişikliğinden etkilenmez.
  assert.deepEqual(cache.contextConnections([connection()]),[connection()]);
  assert.equal(hash(cache.contextConnections(first)),hash([connection()]));
  // Girdi nesnesi değiştirilmez (Veri Yönetimi ekranı lastRun'ı göstermeye devam eder).
  assert.equal(first[0].lastRun.elapsedMs,7100);
  // Satırları gerçekten etkileyen her yapılandırma alanı özeti değiştirmeye devam eder (bayat veri koruması).
  const base=hash(cache.contextConnections(first));
  for(const changed of [
    connection({lastRun:first[0].lastRun,horizon:{table:'Model Özellikleri',seasons:['6S27']}}), // i18n-ignore
    connection({lastRun:first[0].lastRun,scopes:[{id:'sc1',targets:['cp'],enabled:true,horizon:{seasons:['6W26']}}]}),
    connection({lastRun:first[0].lastRun,mapping:{'Sipariş Kod':{table:'Siparişler',name:'Sipariş Kod',kind:'column'}}}), // i18n-ignore
    connection({lastRun:first[0].lastRun,cpColumns:[{id:'c1',header:'X'}]}),
    connection({lastRun:first[0].lastRun,refreshEnabled:false}),
    connection({lastRun:first[0].lastRun,_configVersion:2}),
    connection({lastRun:first[0].lastRun,catalog:'ASAS2'}),
  ]) assert.notEqual(hash(cache.contextConnections([changed])),base,JSON.stringify(Object.keys(changed)));
  assert.deepEqual(cache.contextConnections(null),[]);
});

test('eski özetle damgalı manifest yeni özete taşınır; modül baytları ve girdi anahtarları aynen kalır', async () => {
  const written=await cache.writeCompressedGeneration('u1',{contextHash:'legacy-ctx',sourceLoadedAt:'r1',projections:{cp:entry({rows:[1]}),overview:entry({rows:[2]})},
    extra:{moduleInputKeys:{cp:'k-cp',overview:'k-cp'},sourceRevisionKey:'rev-1'}});
  assert.equal(await cache.readProjectionCompressed('u1','cp','current-ctx'),null);
  assert.equal(cache.adoptContextHash('u1','legacy-ctx','current-ctx'),1);
  const adopted=cache.loadManifest('u1');
  assert.equal(adopted.contextHash,'current-ctx');
  assert.deepEqual({...adopted,contextHash:null},{...written,contextHash:null});
  const hit=await cache.readProjectionCompressed('u1','cp','current-ctx');
  assert.equal(hit.manifest.activeGeneration,written.activeGeneration);
  assert.deepEqual(JSON.parse(zlib.gunzipSync(hit.buffer).toString('utf8')),{rows:[1]});
  assert.equal(await cache.readProjectionCompressed('u1','cp','legacy-ctx'),null);
  // İkinci çağrı ve ilgisiz özet: dokunulmaz.
  assert.equal(cache.adoptContextHash('u1','legacy-ctx','current-ctx'),0);
  assert.equal(cache.adoptContextHash('u1','other-ctx','current-ctx-2'),0);
  assert.equal(cache.loadManifest('u1').contextHash,'current-ctx');
  assert.equal(cache.adoptContextHash('missing-user','legacy-ctx','current-ctx'),0);
});

test('yedek manifest de taşınır; farklı bağlamdaki (gerçekten bayat) manifest taşınmaz', async () => {
  await cache.writeCompressedGeneration('u2',{contextHash:'legacy-ctx',sourceLoadedAt:'r1',projections:{cp:entry({rows:[1]})}});
  await cache.writeCompressedGeneration('u2',{contextHash:'legacy-ctx',sourceLoadedAt:'r2',projections:{cp:entry({rows:[2]})}});
  assert.ok(fs.existsSync(cache.manifestPath('u2')+'.bak'));
  assert.equal(cache.adoptContextHash('u2','legacy-ctx','current-ctx'),2);
  assert.equal(JSON.parse(fs.readFileSync(cache.manifestPath('u2')+'.bak','utf8')).contextHash,'current-ctx');
  await cache.writeCompressedGeneration('u3',{contextHash:'config-changed-ctx',sourceLoadedAt:'r1',projections:{cp:entry({rows:[1]})}});
  assert.equal(cache.adoptContextHash('u3','legacy-ctx','current-ctx'),0);
  assert.equal(await cache.readProjectionCompressed('u3','cp','current-ctx'),null);
});

test('sunucu: bağlam özeti telemetrisiz bağlantıları kullanır ve eski damgayı kullanıcı başına bir kez taşır', () => {
  const body=SERVER.slice(SERVER.indexOf('function pageProjectionContext(currentUser = null) {'),SERVER.indexOf('function projectionSourceRevision(runtime){'));
  assert.match(body,/const contextHash = fingerprint\(pageProjectionCache\.contextConnections\(effectiveConnections\)\);/);
  // Taşıma yalnız gerçek profil bağlamında denenir ve eski formülle (ham bağlantılar) karşılaştırır.
  assert.match(body,/if \(currentUser\) pageProjectionCache\.adoptLegacyContextHash\(id, \(\) => fingerprint\(effectiveConnections\), contextHash\);/);
  assert.doesNotMatch(body,/\n\s*effectiveConnections,\n/);
  // İşlev, kaynak dilimiyle çalıştırılan testlerde de (vm) kendi kendine yeter: modül düzeyi durum taşımaz.
  assert.doesNotMatch(body,/legacyContextAdoptionTried/);
});

test('eski damga taşıması kullanıcı başına bir kez denenir; eski özet yalnız o denemede hesaplanır', async () => {
  await cache.writeCompressedGeneration('once-user',{contextHash:'legacy-ctx',sourceLoadedAt:'r1',projections:{cp:entry({rows:[1]})}});
  let computed=0;const legacy=()=>{computed++;return 'legacy-ctx';};
  assert.equal(cache.adoptLegacyContextHash('once-user',legacy,'current-ctx'),1);
  assert.equal(cache.loadManifest('once-user').contextHash,'current-ctx');
  // Sonraki çağrılar (istek başına bağlam hesabı) dosyaya da eski özete de dokunmaz.
  await cache.writeCompressedGeneration('once-user',{contextHash:'legacy-ctx',sourceLoadedAt:'r2',projections:{cp:entry({rows:[2]})}});
  assert.equal(cache.adoptLegacyContextHash('once-user',legacy,'current-ctx'),0);
  assert.equal(computed,1);
  assert.equal(cache.loadManifest('once-user').contextHash,'legacy-ctx');
  // Eski özet hesabı hata verirse taşıma atlanır, çağıran etkilenmez.
  await cache.writeCompressedGeneration('throw-user',{contextHash:'legacy-ctx',sourceLoadedAt:'r1',projections:{cp:entry({rows:[1]})}});
  assert.equal(cache.adoptLegacyContextHash('throw-user',()=>{throw new Error('synthetic');},'current-ctx'),0);
  assert.equal(cache.loadManifest('throw-user').contextHash,'legacy-ctx');
});

/* Aynı kök nedenin ikinci kolu: "onarıldı" işaretli bir run kalıcı bağlantı kaydını değiştirmiyorsa
   (ör. şemada karşılığı bulunmayan eski "Ürün Tanım" eşlemesi her yenilemede yeniden denenir) boş yazım
   bağlantı revizyonunu artırıyor, bağlam özeti yine her yenilemede değişiyordu. */
test('onarım kalıcı kaydı değiştirmiyorsa bağlantı ayarı yeniden yazılmaz', () => {
  const modelRefresh=require('../server/lib/model-refresh');
  const stored=()=>[{id:'asas',role:'asas',mapping:{A:{table:'T',name:'A',kind:'column'}},mappingEnhancementScanVersion:5,iasMilestoneHeaders:[]},{id:'ias',role:'antrepo',mapping:{B:{table:'I',name:'B',kind:'column'}},mappingEnhancementScanVersion:5,iasMilestoneHeaders:[]}];
  const same={id:'asas',mapping:{A:{table:'T',name:'A',kind:'column'}},mappingEnhancementScanVersion:5};
  const items=stored();
  // İşaretli ama içerik aynı: değişiklik yok; denetim kalıcı kaydı değiştirmez.
  assert.equal(modelRefresh.runMappingRepairsChangeStore(items,[{item:same,mappingRepaired:true}]),false);
  assert.deepEqual(items,stored());
  // Gerçek onarımlar: eşleme, tarama sürümü, kilometre taşı başlıkları — her biri yazımı gerektirir.
  assert.equal(modelRefresh.runMappingRepairsChangeStore(stored(),[{item:{...same,mapping:{A:{table:'T',name:'A2',kind:'column'}}},mappingRepaired:true}]),true);
  assert.equal(modelRefresh.runMappingRepairsChangeStore(stored(),[{item:{...same,mapping:{...same.mapping,C:{table:'T',name:'C',kind:'column'}}},mappingRepaired:true}]),true);
  assert.equal(modelRefresh.runMappingRepairsChangeStore(stored(),[{item:{...same,mappingEnhancementScanVersion:6},mappingRepaired:true}]),true);
  assert.equal(modelRefresh.runMappingRepairsChangeStore(stored(),[{item:{id:'ias',mapping:{B:{table:'I',name:'B',kind:'column'}},iasMilestoneHeaders:['X']},mappingRepaired:true}]),true);
  assert.equal(modelRefresh.runMappingRepairsChangeStore(stored(),[{item:{id:'ias',mapping:{B:{table:'I',name:'B',kind:'column'}},iasMilestonesDisabled:true},mappingRepaired:true}]),true);
  // Onarım işareti olmayan ya da kayıtta bulunmayan run yazım gerektirmez.
  assert.equal(modelRefresh.runMappingRepairsChangeStore(stored(),[{item:{...same,mappingEnhancementScanVersion:9},mappingRepaired:false},{item:{id:'other',mapping:{}},mappingRepaired:true}]),false);
  assert.match(SERVER,/if \(result\.mappingRepairs > 0 && runMappingRepairsChangeStore\(store\.items, result\.runs \|\| \[\]\)\) \{/);
  // Değişen onarım eskisi gibi kalıcı kayda yazılır.
  assert.match(SERVER,/applyRunMappingRepairs\(store\.items, result\.runs \|\| \[\]\);\n    try \{ replaceModelConnections\(store\.items, store\.revision\); \}/);
});

/* Yeniden kullanım anahtarının kapsamı. Sayfa önbelleği modülleri (cp, overview, orders, order-summary,
   collection-catalog) şu girdilerle üretilir ve hepsi bağlam özetinde ya da modül girdi anahtarındadır:
   kaynak satırları + antrepo eşlemesi (içerik özeti), effective override'lar (içerik özeti), yetki/profil,
   bağlantı yapılandırması, uygulanan ufuk, yerel gün, uygulama sürümü. Merch takvimi anahtarda YOKTUR; bu
   yalnız takvime duyarlı tarih boyutu bu modüllerin üreticilerine ulaşmadığı sürece güvenlidir. Bu test o
   varsayımı sabitler: üreticilerden biri takvime bağlanırsa takvim parmak izi anahtara eklenmelidir. */
test('sayfa önbelleği modül üreticileri takvime duyarlı tarih boyutunu kullanmaz', () => {
  const lines=fs.readFileSync(path.join(__dirname,'..','server','lib','parse.js'),'utf8').split('\n'),starts=[];
  lines.forEach((line,index)=>{const match=/^(?:async )?function\*? ([A-Za-z0-9_$]+)\(/.exec(line);if(match)starts.push([index,match[1]]);});
  const bodies=new Map(starts.map(([index,name],position)=>[name,lines.slice(index+1,(starts[position+1]||[lines.length])[0]).join('\n')]));
  const calls=(body,name)=>new RegExp('\\b'+name.replace(/\$/g,'\\$')+'\\(').test(body);
  // Takvime duyarlı: BLDateDimension'ı doğrudan kullananlar ve onları (dolaylı) çağıranlar.
  const sensitive=new Set([...bodies].filter(([,body])=>/BLDateDimension\./.test(body)).map(([name])=>name));
  for(let grew=true;grew;){grew=false;for(const [name,body] of bodies)if(!sensitive.has(name)&&[...sensitive].some(user=>calls(body,user))){sensitive.add(name);grew=true;}}
  assert.ok(sensitive.has('buildBacklogTemplateRows'),'analiz Backlog üreticisini takvime duyarlı bulmalı (kendi kendini doğrulama)');
  const tasks=fs.readFileSync(path.join(__dirname,'..','server','lib','compute-tasks.js'),'utf8');
  const builders=[...new Set((tasks.slice(tasks.indexOf('function buildProjections('),tasks.indexOf('function buildBacklog(')).match(/parse\.[A-Za-z0-9_$]+/g)||[]).map(name=>name.slice(6)))];
  assert.ok(builders.includes('buildCPRowsFromASAS')&&builders.includes('buildOrdersRowsFromASAS'),'buildProjections üreticileri bulunamadı: '+builders.join(','));
  for(const name of builders)assert.equal(sensitive.has(name),false,`${name} takvime duyarlı hale gelmiş: takvim parmak izi modül girdi anahtarına eklenmeli`);
  // Projeksiyon görevinin diğer yardımcıları da tarih boyutunu yüklemez.
  assert.doesNotMatch(tasks,/date-dimension|BLDateDimension/);
});

test('modül girdi anahtarı: kaynak, antrepo, override, yerel gün, sürüm, bağlam ve uygulanan ufuk değişince değişir', () => {
  const {keys}=require('../server/lib/derived-input-keys');
  const runtime=(extra={})=>({asasOrders:[{ocode:1,qty:10}],antrepoMap:{1:[{statu:'Depoda'}]},cpupdateOverrides:{submap:{}},modelRefresh:{appliedHorizons:{cp:{seasons:['6W26']}}},...extra});
  const opts={version:'8.0.37',day:new Date(2026,11,6)},overrides={notes:{1:'a'},pricingRules:[{id:1}],fx:{USD:40}};
  const base=keys(runtime(),'ctx',overrides,opts);
  // Saat/zaman damgası kimlik değildir: aynı girdi → aynı anahtar (loadedAt ve lastRefreshResult dahil değil).
  assert.deepEqual(keys(runtime({loadedAt:'2026-12-06T10:00:00Z',lastRefreshResult:{at:'x'}}),'ctx',JSON.parse(JSON.stringify(overrides)),{...opts,day:new Date(2026,11,6,23,59)}),base);
  const changed={
    kaynak:keys(runtime({asasOrders:[{ocode:1,qty:11}]}),'ctx',overrides,opts),
    antrepo:keys(runtime({antrepoMap:{1:[{statu:'Yolda'}]}}),'ctx',overrides,opts),
    not:keys(runtime(),'ctx',{...overrides,notes:{1:'b'}},opts),
    kural:keys(runtime(),'ctx',{...overrides,pricingRules:[{id:2}]},opts),
    kur:keys(runtime(),'ctx',{...overrides,fx:{USD:41}},opts),
    cpupdate:keys(runtime({cpupdateOverrides:{submap:{1:'X'}}}),'ctx',overrides,opts),
    gun:keys(runtime(),'ctx',overrides,{...opts,day:new Date(2026,11,7)}),
    surum:keys(runtime(),'ctx',overrides,{...opts,version:'8.0.38'}),
    baglam:keys(runtime(),'ctx-2',overrides,opts),
    ufuk:keys(runtime({modelRefresh:{appliedHorizons:{cp:{seasons:['6S27']}}}}),'ctx',overrides,opts),
  };
  for(const [name,value] of Object.entries(changed))assert.notEqual(value.cp,base.cp,name);
});
