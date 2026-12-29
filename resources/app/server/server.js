require('./lib/update-trial-backend').waitForTrialBackend();
// Hiçbir işçi açılmadan: süreç geneli heap bayrağı işçi sınırlarını ezmesin (lib/worker-heap-limits).
require('./lib/worker-heap-limits').releaseProcessHeapFlag();
// Derleme önbelleği diğer modüllerden ÖNCE açılır (lib/compile-cache).
const backendCompileCache = require('./lib/compile-cache');
const backendCompileCacheState = backendCompileCache.enableBackendCompileCache();
const path = require('path');
const fs = require('fs');
const express = require('express');
const crypto = require('crypto');
// v7.0.340 — Her sunucu süreci kendi kimliğini taşır. İstemci izlediği
// yenilemenin, gözetmenin yeniden başlattığı yeni bir süreçte kaybolduğunu
// buradan ayırt eder (aksi halde sayaç donup 25 dakika bekliyordu).
const SERVER_INSTANCE_ID = crypto.randomBytes(8).toString('hex');
const { redactSecrets } = require('../shared/secret-redaction');
const zlib = require('zlib');
const os = require('os');
const { APP_VERSION, DISPLAY_VERSION } = require('./lib/app-version');
const { DEFAULT_CONFIG, loadRuntimeConfig } = require('./lib/runtime-config');
const { createStaticGzip } = require('./lib/static-gzip');
const { spawnSync } = require('child_process');
const { once } = require('events');
const BLBusinessRules = require('../public/business-rules');
const BLFreight = require('../public/freight-calc');
const BLTransitAnalysis = require('../public/transit-analysis');
const BLOrderImportance = require('../public/order-importance');
const transitAnalysisSource = require('./lib/transit-analysis-source');
const canonicalFields = require('./lib/canonical-fields');
// Excel tarih kancaları süreç açılışında kurulur: tembel getXLSX() çağrılarını
// beklemeden, xlsx modülünü hangi yol kullanırsa kullansın okuma ve yazma aynı
// takvim gününü versin (v5.81).
try { require('../public/excel-date-utils').installSheetJsHooks(require('xlsx')); }
catch (err) { console.warn('Excel tarih kancaları kurulamadı:', err && err.message); }
const { runExcelTask, getExcelWorkerStats } = require('./excel-worker-client');
const {
  CONFIG_PATH, MODEL_FILES_ROOT, LOGS_ROOT, TEMP_ROOT, EMAIL_DRAFT_ROOT, LOCAL_DATA_ROOT, LOCAL_DB_FILE, SERVER_DATA_ROOT, APP_DATA_ROOT,
  getUserDataInventory, exportBackupToFile,
  saveCollectionImage, collectionImageOptimizationStatus, completeCollectionImageOptimization,
  getModelImageSettings, saveModelImageSettings,
  getCollectionImage, deleteCollectionImage, deleteAllCollectionImages, purgeExpiredModelFiles, resolveStoredFile, atomicWriteJson, atomicWriteBuffer, atomicWriteBufferAsync,
  saveCollectionImageDeferred, deleteCollectionImageDeferred, flushCollectionImageIndex,
} = require('./user-data');
const holidayService = require('./lib/holiday-service').createHolidayService({
  cacheFile: path.join(LOCAL_DATA_ROOT, 'holidays', 'world-clock.json'),
});
const { createLocalDb, offloadLegacyAssets, sweepWriteDebris, summarizeConflict, bumpRemoteApplyRevision } = require('./lib/local-db');
const { createSyncSettings, writeValidatedJson, withTimeout: syncNetworkTimeout } = require('./lib/sync-settings');
const syncHealth = require('./lib/sync-health');
const hubDirent = require('./lib/hub-dirent');
const oneDriveConflictCopies = require('./lib/onedrive-conflict-copies');
const { createDiagnosticsShare } = require('./lib/diagnostics-share');
const { createSyncTransportGuard } = require('./lib/sync-transport-guard');
const { createOneDriveControl } = require('./lib/onedrive-control');
const { createSharedHub } = require('./lib/shared-hub');
const masterReleases = require('./lib/master-releases');
const { createYielder } = require('./lib/stable-digest');
const { createRefreshPerformance } = require('./lib/refresh-performance');
const sharedSyncPolicy = require('./lib/shared-sync-policy');
const { filterCollectionWorkspaceDeltas, quarantineLegacyCollectionDeltas, createCollectionReplication, applyConflictIncoming: applyCollectionConflictIncoming } = require('./lib/collection-replication');
const { createCollectionPermissionsStore } = require('./lib/collection-permissions-store');
const { resolveBuyerLogDataRoots } = require('./lib/data-roots');
const { createDataMaintenance } = require('./lib/data-maintenance');
const { createDataCleanup, resolveInstallRoot } = require('./lib/data-cleanup');
const { createBackupService } = require('./lib/backup-service');
const { runBackupRestore } = require('./lib/backup-restore-worker-client');
const { inspectBackupArchive, extractBackupArchive } = require('./lib/backup-archive');
const prewipeMasterRecovery = require('./lib/prewipe-master-recovery');
const { createSharedPersonalBackupService } = require('./lib/shared-personal-backup');
const { createUserRestoreService } = require('./lib/user-restore-service');
const { createFullRestoreService, recoverInterruptedRestoresSync } = require('./lib/full-restore-service');
const { isClientRequestAborted } = require('./lib/http-errors');
const { stringifyWithDates } = require('./lib/json-dates');
const { stampAssetHashes, warmAssetHashes, immutableForRequest, lazyScriptFiles, warmFileHashes, cachedHashMap, hashMapJson } = require('./lib/static-asset-hash');
// v7.81: normalizeHorizonGroups artık kullanılmıyor — Horizon grupları kaldırıldı.

const SERVER_BOOT_STARTED_AT = Date.now();
const startupPerformanceLog = [];
function markStartup(name, detail = null) {
  const entry = { name: String(name), at: new Date().toISOString(), elapsedMs: Date.now() - SERVER_BOOT_STARTED_AT, detail };
  startupPerformanceLog.push(entry); while (startupPerformanceLog.length > 80) startupPerformanceLog.shift();
  if (process.env.NODE_ENV !== 'test') {
    const clientReported=detail&&Number.isFinite(Number(detail.clientElapsedMs));
    const timing=clientReported
      ?` · server received +${entry.elapsedMs}ms · client +${Math.round(Number(detail.clientElapsedMs))}ms`
      :` +${entry.elapsedMs}ms`;
    const durationMs=detail&&Number.isFinite(Number(detail.durationMs))?` · duration ${Math.round(Number(detail.durationMs))}ms`:'';
    console.log(`[PERF] ${entry.name}${timing}${durationMs}`);
  }
  return entry;
}
markStartup('APP_BOOT_START');
if (backendCompileCacheState.status !== 'disabled') markStartup('COMPILE_CACHE_' + String(backendCompileCacheState.status).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40));

// Local-first bootstrap. The retired whole-folder legacy import is deliberately
// not part of startup; business data remains in the local DB + delta registry.
const localDb = createLocalDb(LOCAL_DB_FILE, { trace:markStartup, cooperativeLoad:true, encodeSnapshot:(state,options)=>require('./lib/compute-runtime').getComputeService().encodeLocalDbSnapshot(state,options) });
let rejectedOwnerDeltas = 0;
function sharedHubDeltaFilter(direction) {
  return deltas => { const stripped = new Map(); return sharedSyncPolicy.filterDeltas(filterCollectionWorkspaceDeltas(deltas), direction).filter(delta => {
    if(String(delta.id||'').startsWith('license-card:')){
      const profile=userAccess.profileById(delta.userId);
      if(profile&&userAccess.hasPermission(profile,'manageBusinessRules'))return true;
      // The first automatic import contains only names and empty profile fields.
      const patch=delta.patch||{},card=patch.profile;
      const derived=delta.id==='license-card:state'||(card&&!patch.contracts&&Object.keys(require('./lib/license-cards').PROFILE_LIMITS).every(key=>!card[key])&&!card.symbolDataUrl);
      return Boolean(profile&&derived);
    }
    if (!String(delta.id || '').startsWith('cp-order:')) return true;
    const decision = userAccess.sharedOwnerOf(delta.id, delta.userId);
    if (!decision.known || decision.allowed) return true;
    // Sahip olmayanın paketinde sahibe bağlı alanlar düşer; ortak alan (not) taşınır.
    const shared = sharedSyncPolicy.withoutOwnerCpFields(delta);
    const payload = delta.patch || delta.value || {};
    const ownerFieldDropped = Object.keys(payload).some(key => sharedSyncPolicy.OWNER_CP_FIELDS.has(key));
    if (direction === 'incoming' && ownerFieldDropped) { rejectedOwnerDeltas++; markStartup('SYNC_OWNER_PATCH_REJECTED', { deviceId:delta.deviceId, userId:delta.userId, orderCode:decision.orderCode }); }
    if (shared) { stripped.set(delta, shared); return true; }
    return false;
  }).map(delta => stripped.get(delta) || delta); };
}
// Ortak klasöre hiç gitmeyecek yerel yazım "bekleyen değişiklik" sayılmaz;
// yazıldığı anda yerel olarak kapanır (bkz. shared-sync-policy izin listesi).
localDb.setTransportFilter(item => sharedHubDeltaFilter('outgoing')([item]).length === 1);
const trialWritePolicy=require('./lib/update-trial-backend').createTrialWritePolicy();
const syncSettings = createSyncSettings({
  localDataRoot: LOCAL_DATA_ROOT,
  localDb,
  allowSync:trialWritePolicy.isConfirmed,
  trace: markStartup,
  filterIncomingDeltas: sharedHubDeltaFilter('incoming'),
  filterOutgoingDeltas: sharedHubDeltaFilter('outgoing'),
  onSyncCompleted: publishSyncHealth,
});
const sharedHub = createSharedHub({ localDataRoot: LOCAL_DATA_ROOT, appVersion: APP_VERSION, networkTimeoutMs: 15000 });
const refreshPerformance = createRefreshPerformance({
  syncSettings, sharedHub, localDb, localDataRoot:LOCAL_DATA_ROOT, appVersion:APP_VERSION,
  onError:(stage,error)=>logRuntimeFailure(`refreshPerformance:${stage}`, error),
});
// Ortak SYNC performans özetini açılış kritik yoluna sokmadan ısıt.
setTimeout(() => { void refreshPerformance.refreshSharedCache(); }, 6500).unref?.();
/* Tanı paylaşımı (lib/diagnostics-share.js): maskelenmiş log kuyruğu ve sayısal özet
   cihazın kendi BUYER_LOG_SYNC/diagnostics/<cihaz>/ klasörüne yayımlanır. Varsayılan açık,
   kullanıcı kapatabilir. Masaüstü logları Electron'un logs klasöründedir (BUYER_LOG_DESKTOP_LOGS_ROOT). */
const diagnosticsShare = createDiagnosticsShare({
  localDataRoot: LOCAL_DATA_ROOT, appVersion: APP_VERSION,
  logRoots: { desktop: process.env.BUYER_LOG_DESKTOP_LOGS_ROOT || (process.env.BUYER_LOG_PORTABLE_DATA_ROOT ? path.join(process.env.BUYER_LOG_PORTABLE_DATA_ROOT, 'logs') : LOGS_ROOT), server: LOGS_ROOT },
  getDeviceId: () => localDb.getDeviceId(),
  getSyncRoot: async () => (await syncSettings.read()).sharedSyncRoot || '',
  getIdentity: () => ({ userId: syncHealthActor && syncHealthActor.id || '', displayName: syncHealthActor && syncHealthActor.displayName || '' }),
  getStartupMarks: () => startupPerformanceLog,
  getLocalDbBytes: async () => (await fs.promises.stat(localDb.getFile())).size,
  allowWrite: () => trialWritePolicy.isConfirmed(),
  onError: error => { if (!error || !['ENOENT', 'SYNC_NETWORK_TIMEOUT'].includes(error.code)) logRuntimeFailure('diagnosticsShare', error); },
});
const dataRoots = resolveBuyerLogDataRoots({ projectRoot: path.join(__dirname, '..'), serverDataRoot: SERVER_DATA_ROOT, appDataRoot: APP_DATA_ROOT, localDataRoot: LOCAL_DATA_ROOT, localDbPath: LOCAL_DB_FILE });
const dataMaintenance = createDataMaintenance({ roots: dataRoots, localDb, syncSettings });
const dataCleanup = createDataCleanup({ roots: dataRoots, installRoot: resolveInstallRoot({ projectRoot: dataRoots.projectRoot }), portableDataRoot: process.env.BUYER_LOG_PORTABLE_DATA_ROOT || '', tempRoot: process.env.BUYER_LOG_TEMP_ROOT || '', appVersion: APP_VERSION, syncSettings, sharedHub, dataMaintenance, extraProtected: [process.env.BUYER_LOG_AUTH_DATA_ROOT, process.env.BUYER_LOG_CONFIG_PATH].filter(Boolean) });
/* Ortak iş verisinin delta motoruna taşınması. Faz config.json'daki
   deltaStoreMode ya da BL_DELTA_STORE_MODE ile ilerletilir; varsayılan
   "shadow" üretimde hiçbir davranışı değiştirmez. Faz sözleşmesi ve neden
   tek adımda geçilmediği: server/lib/delta-store.js. */
const { createDeltaStore } = require('./lib/delta-store');
const deltaStore = createDeltaStore({
  localDb,
  mode: process.env.BL_DELTA_STORE_MODE || (loadRuntimeConfig(CONFIG_PATH).config || {}).deltaStoreMode,
  onError: (stage, error) => logRuntimeFailure(`deltaStore:${stage}`, error),
});
const LOCAL_DB_MAINTENANCE_DELAY_MS = 4000;
async function runLocalDbMaintenance() {
  const dbFolder = path.dirname(localDb.getFile());
  try {
    const offloaded = await offloadLegacyAssets(localDb);
    if (offloaded.moved) markStartup('LOCAL_DB_ASSETS_OFFLOADED', { count: offloaded.moved });
  } catch (error) { logRuntimeFailure('localDbAssetOffload', error); }
  try {
    // Mevcut ortak veriyi bir kez delta motoruna tohumla. Shadow fazında bu
    // yalnız bir ayna kopyadır; eski JSON yetkili kalmaya devam eder.
    const seeded = await deltaStore.seedOnce(plmStyleLinks.COLLECTION, loadPlmStyleLinks().links);
    if (seeded.seeded) markStartup('DELTA_STORE_SEEDED', { collection: plmStyleLinks.COLLECTION, count: seeded.seeded });
    // saveRevisioned üzerinden yazan ortak store'lar tek koleksiyonda, veri
    // köküne göreli yol kimliğiyle tutulur.
    const db = require('./db');
    // Kayıt bazlı: sonradan taşınan bir store, koleksiyona konmuş eski bir
    // işaret yüzünden tohumsuz kalmaz; hâlihazırda taşınmış olanlar da
    // yeniden yazılmaz.
    const { toDocumentRecord } = require('./lib/delta-store');
    const payload = db.deltaSeedPayload();
    // Kendi yazma yolu olan store'lar da aynı koleksiyonda, aynı yol
    // kimliğiyle tohumlanır. Collection çalışma alanları BİLEREK burada
    // değildir: sahibine göre yetkili replikasyon yolundan taşınırlar.
    const emailGroups = require('./lib/email-groups-store');
    const quotations = require('./lib/quotations-store');
    const endeksmatik = require('./lib/endeksmatik');
    // İşlev değerleri yalnız delta'da eksik kayıt için çağrılır (seedMissing).
    if (fs.existsSync(emailGroups.FILE)) payload['email-groups.json'] = () => toDocumentRecord(emailGroups.loadStore());
    if (fs.existsSync(path.join(SERVER_DATA_ROOT, 'quotations.json'))) payload['quotations.json'] = () => toDocumentRecord(quotations.loadStore());
    const seededStores = await deltaStore.seedMissing(db.DELTA_STORE_COLLECTION, payload);
    if (seededStores.seeded) markStartup('DELTA_STORE_SEEDED', { collection: db.DELTA_STORE_COLLECTION, count: seededStores.seeded, ids: seededStores.ids });
    const seededEndeksmatik = await endeksmatik.seedMissing(deltaStore);
    if (seededEndeksmatik.seeded) markStartup('DELTA_STORE_SEEDED', { collection: endeksmatik.COLLECTION, count: seededEndeksmatik.seeded, ids: seededEndeksmatik.ids });
    const merchCalendar = require('./lib/merch-calendar-store');
    const seededMerchCalendar = await merchCalendar.seedMissing(deltaStore);
    if (seededMerchCalendar.seeded) markStartup('DELTA_STORE_SEEDED', { collection: merchCalendar.COLLECTION, count: seededMerchCalendar.seeded });
    const workspaces = require('./lib/collection-workspaces');
    const quarantine = await quarantineLegacyCollectionDeltas({
      localDb,
      workspaceFileForOwner: workspaces.workspaceFile,
      onTrace: markStartup,
    });
    if (quarantine.inspected) markStartup('COLLECTION_LEGACY_DELTA_TRANSITION', quarantine);
    // Çalışan kümeyi belleğe al: delta yetkili fazlarda okumalar buradan gelir.
    const loaded = await deltaStore.hydrate();
    // Açılıştaki durum taban alınır; yalnız bundan sonraki uzak değişiklik duyurulur.
    if (loaded.ok) { try { announceRemoteCpChanges(); } catch (error) { logRuntimeFailure('remoteCpBaseline', error); } }
    await licenseCardSync.flushOutbox();
    if (loaded.ok) markStartup('DELTA_STORE_HYDRATED', { collections: loaded.collections, records: loaded.records });
  } catch (error) { logRuntimeFailure('deltaStoreSeed', error); }
  try {
    // Yüklenmiş+onaylanmış eski journal payload'ları eşik aşıldıysa TEK bir
    // anlık görüntü yazımıyla düşer; sonraki açılışlar daha küçük DB okur.
    const retained = await localDb.pruneJournal();
    if (retained.pruned) markStartup('LOCAL_DB_JOURNAL_RETAINED', retained);
  } catch (error) { logRuntimeFailure('localDbJournalRetention', error); }
  try {
    // 8.0.36: kaldırılan Checklist / Test Raporu / Layout Kontrol modüllerinin yerel verisi kalıcı silinir
    // (ürün sahibi kararı). Bakım deneme onayından sonra çalıştığı için geri dönülen sürüm veriyi bulur.
    const retired = require('./lib/retired-module-data').purgeRetiredModuleData({ root: SERVER_DATA_ROOT });
    if (retired.removed.length) markStartup('RETIRED_MODULE_DATA_REMOVED', retired);
  } catch (error) { logRuntimeFailure('retiredModuleData', error); }
  for (const folder of new Set([dbFolder, LOCAL_DATA_ROOT, path.join(dbFolder, '.buyerlog-db-recovery')])) {
    try {
      const swept = await sweepWriteDebris(folder);
      if (swept.removed) markStartup('LOCAL_DB_DEBRIS_SWEPT', { folder, files: swept.removed, bytes: swept.bytes });
    } catch (error) { logRuntimeFailure('localDbDebrisSweep', error); }
  }
}
let localDbMaintenancePromise = null;
function ensureLocalDbMaintenanceReady() {
  if (!localDbMaintenancePromise) {
    localDbMaintenancePromise = localDbReadyPromise
      .then(()=>new Promise(resolve=>trialWritePolicy.whenConfirmed(resolve)))
      .then(() => runLocalDbMaintenance())
      .catch(error => {
        localDbMaintenancePromise = null;
        throw error;
      });
  }
  return localDbMaintenancePromise;
}

/* AÇILIŞ SIRASI: DB konumu → yarım kalmış tam geri yükleme kurtarması → DB
   yükleme. İlk ekran (/api/data) yalnız ilk ikisini bekler (startupDataGate),
   yerel DB'nin tamamının çözülmesini beklemez: o iş veriyle büyür (328 MB'ta
   ~4,5 sn ana iş parçacığı kilidi ölçüldü) ve ilk ekran ondan okumaz. DB
   arka planda kooperatif olarak (olay döngüsünü ~8 ms dilimlerle bırakarak)
   yüklenir; ona ihtiyaç duyan her yazım/okuma aynı yüklemeyi bekler
   (local-db loadState tek uçuş). Konum yazımlardan ÖNCE çözülür: aksi hâlde
   erken bir yazım varsayılan yoldaki yanlış DB dosyasına gidebilirdi.
   Kurtarma artık DB belleğe alınmadan önce çalışır; geri alınan dosyanın
   eski hâli hiç yüklenmez. */
const localDbLocationPromise = (async () => {
  try {
    const configuredSync = await syncSettings.read();
    const configuredLocalDbPath = path.resolve(configuredSync.localDbPath || localDb.getFile());
    markStartup('LOCAL_DB_CONFIG_PATH', { path: configuredLocalDbPath });
    markStartup('SHARED_SYNC_ROOT', { path: configuredSync.sharedSyncRoot || '' });
    if (configuredLocalDbPath !== path.resolve(localDb.getFile())) localDb.setFolder(path.dirname(configuredLocalDbPath));
    return configuredLocalDbPath;
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    markStartup('LOCAL_DB_READY_FAILED', { error: message });
    console.error('BuyerLogLocal.db local setup failed:', message);
    return null;
  }
})();
const localDbReadyPromise = (async () => {
  const configuredLocalDbPath = await localDbLocationPromise;
  if (!configuredLocalDbPath) return;
  try {
    // Modül değerlendirmesi ilk await'ten önce bitmiş olur; aşağıda tanımlı
    // kurtarma sözü burada güvenle beklenir.
    await startupDataGate;
    await localDb.ensure();
    const activeLocalDbPath = path.resolve(localDb.getFile());
    if (configuredLocalDbPath !== activeLocalDbPath) throw new Error(`Local DB config/active connection mismatch: ${configuredLocalDbPath} != ${activeLocalDbPath}`);
    markStartup('LOCAL_DB_ACTIVE_CONNECTION', { path: activeLocalDbPath });
    markStartup('LOCAL_DB_READY');
    markStartup('LOCAL_STATE_READY');
    // Saha tanısı (8.0.30): yerel DB boyutu ve bölüm sayıları; yalnız sayılar loglanır.
    void Promise.all([localDb.read(),fs.promises.stat(activeLocalDbPath).then(stat=>stat.size,()=>0)]).then(([state,bytes])=>{
      const counts=require('./lib/local-db').localDbSectionCounts(state);
      // 8.0.35: okuma anında düşen yerleşmiş olayların koleksiyon dağılımı (yalnız ad ve sayı).
      const pruned=Number(state.__retentionPending)||0,byCollection=Object.entries(state.__retentionCollections||{}).sort((a,b)=>b[1]-a[1]).slice(0,8).map(([name,count])=>`${name}:${count}`).join(',');
      console.log(`[LOCAL_DB] sections fileMiB=${Math.round(bytes/1048576)} ${Object.entries(counts).map(([key,value])=>`${key}=${value}`).join(' ')} prunedOnLoad=${pruned}${byCollection?` prunedCollections=${byCollection}`:''}`);
    }).catch(error=>logRuntimeFailure('localDbSections',error));
    // Bakım işleri açılış kritik yolunun DIŞINDA kalır: yalnız bir kez çalışan
    // asset boşaltımı ve yetim temp süpürmesi UI'ı bekletmez, hata verirse de
    // yalnız kendi sınırında kalır.
    setTimeout(() => { void ensureLocalDbMaintenanceReady().catch(error => logRuntimeFailure('localDbMaintenance', error)); }, LOCAL_DB_MAINTENANCE_DELAY_MS).unref?.();
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    markStartup('LOCAL_DB_READY_FAILED', { error: message });
    console.error('BuyerLogLocal.db local setup failed:', message);
  }
})();
// Runtime failures are persisted before the watchdog restarts the process.
const RUNTIME_LOG_ROOT = LOGS_ROOT;
const RUNTIME_ERROR_LOG = path.join(RUNTIME_LOG_ROOT, 'server-error.log');
let fatalExitScheduled = false;
function logRuntimeFailure(kind, error) {
  const detail = redactSecrets(error && error.stack ? error.stack : String(error));
  const line = `[${new Date().toISOString()}] ${kind}: ${detail}`;
  console.error(line);
  try {
    fs.mkdirSync(RUNTIME_LOG_ROOT, { recursive: true });
    fs.appendFileSync(RUNTIME_ERROR_LOG, line + os.EOL, 'utf8');
  } catch (_) { /* crash logging must not create another crash */ }
}
/* Gözetmenle paylaşılan çıkış kodu: "bu kopyanın çalışmasına gerek yok,
   yeniden başlatma". Kod server/watchdog.js içinde de aynı değerle tanımlıdır. */
const EXIT_ALREADY_RUNNING = 3;
function scheduleFatalRestart(kind, error) {
  logRuntimeFailure(kind, error);
  if (fatalExitScheduled) return;
  fatalExitScheduled = true;
  // Exit deliberately so server/watchdog.js can create a clean process.
  // .unref() KULLANILMAZ: bağlanma başarısız olduğunda geriye kalan bütün
  // handle'lar unref'li olduğu için Node bu zamanlayıcı ateşlenmeden kendi
  // kendine ve KOD 0 ile çıkıyordu. Gözetmen de temiz bir kapanış görüp
  // yeniden başlatıyordu; loglarda 229 EADDRINUSE ve 26 restart/dakika
  // bunun izidir. Zamanlayıcı artık olay döngüsünü ayakta tutar.
  setTimeout(() => process.exit(1), 150);
}
process.on('uncaughtException', error => scheduleFatalRestart('uncaughtException', error));
/* v7.85 — ARKA PLAN HATASI UYGULAMAYI ÇÖKERTMEZ.
   Yakalanmamış bir reddedilme, kimsenin beklemediği bir promise'in hata
   vermesidir; senkron durum bozulmamıştır ve HTTP sunucusu isteklere yanıt
   vermeye devam edebilir. Bunu process.exit(1) ile karşılamak, arka plan
   sync'inde sync-settings.json'ın geçici bir Windows rename kilidine takılması
   yüzünden BÜTÜN sunucunun düşmesine yol açıyordu (log: EPERM rename →
   unhandledRejection → exit code=1). Hata artık tam yığın izleyle kalıcı
   olarak kaydedilir; süreç yaşamaya devam eder. Beklenen operasyonel hatalar
   yine de kendi async sınırlarında yakalanmalıdır — bu yalnız son savunmadır. */
process.on('unhandledRejection', error => logRuntimeFailure('unhandledRejection', error));

const { findLatestSourceFiles } = require('./lib/findFiles');
const { refreshExcelFile } = require('./lib/refreshExcel');
const { refreshSourceWorkbooks, computeParseTimeoutMs, computeRefreshTimeoutMs } = require('./lib/source-refresh');
const { chooseFolderDialog } = require('./lib/chooseFolder');
const modelQuery = require('./lib/modelQuery');
const postfobReport = require('./lib/postfob-report');
const postfobOrders = require('./lib/postfob-orders');
const postfobOrdersStore = require('./lib/postfob-orders-store');
const collectionMasterCatalogLib = require('./lib/collection-master-catalog');
const modelHorizon = require('./lib/modelHorizon');
const { inspectSourceFilterReadiness, readinessMessage: sourceFilterReadinessMessage } = require('./lib/source-filter-readiness');
// Veri Yönetimi ekranının okuduğu projeksiyon. Saf ve salt-okunur: modelConnections
// kaydını okur, veritabanına hiç bağlanmaz. Bu yüzden kaynak erişilemezken de açılır.
const dataManagementReadModel = require('./lib/data-domain/read-model');
const dataManagementBindingWriter = require('./lib/data-domain/binding-writer');
const refreshGroupRules = require('./lib/data-domain/refresh-groups');
// v20260930 — Yenileme filtre bağını izler: bağlı gruptaki bir sayfa grubu
// (tek sorgu) birlikte yeniler, gruptan ayrı sayfa (ör. CP) yalnız kendini.
// Kısmi yenileme hedefleri refreshTargetsFor ile genişletilir.
const { withRefreshTargets, linkedTargetsOf, LINKED_TARGETS, skipUnreadyChain } = require('./lib/model-scopes');
/** Bağlı grubun GERÇEK üyeleri ASAS bağlantı kaydından okunur (düzenlenebilir). */
function configuredRefreshMembers() {
  // Kaydedilmiş ASAS bağlantısı tek doğruluk kaynağıdır. Son refresh snapshot'ı
  // farklı kullanıcılarda eski / eksik olabileceği için menü üyeliği üretmez.
  const asasItem = (loadModelConnections().items || [])
    .find(item => item && String(item.role || '') === 'asas' && item.refreshEnabled !== false);
  return asasItem ? linkedTargetsOf(asasItem) : LINKED_TARGETS.slice();
}
function refreshTargetsFor(targets) {
  return withRefreshTargets(targets, configuredRefreshMembers());
}
/* v2026-10-30 — CP EKSİKSE DİĞERLERİ YENİLENİR (kullanıcı kararı).
   "Diğer modüller" yenilemesi CP'yi de kapsar; ama CP'nin filtresi eksik
   (sınırsız) ya da CP hiç beslenmiyorsa bu, öteki modüllerin yenilenmesini
   engellemez: CP uyarıyla atlanır, kalanlar yenilenir. Yalnız CP istenirse
   eski davranış korunur (SOURCE_FILTER_REQUIRED). Sunucudaki bütün yenileme
   yolları (HTTP, iş kuyruğu, otomasyon, loadFromModels) bu planı kullanır.
   targets null/boş = "hepsi"; plan atlama yoksa null'ı korur. */
function refreshTargetPlan(targets, value = null) {
  const explicit = Array.isArray(targets) && targets.length > 0;
  const expanded = explicit ? refreshTargetsFor(targets) : ['cp', 'orders', 'backlog', 'lfl', 'priceanalysis'];
  const plan = value == null ? { targets: expanded, skipped: [] }
    : skipUnreadyChain(expanded, () => sourceFilterReadiness(['cp'], value).ready);
  if (!plan.skipped.length) return { targets: explicit ? expanded : null, requestedTargets: expanded, skippedTargets: [] };
  return { targets: plan.targets, requestedTargets: plan.targets, skippedTargets: plan.skipped };
}
const cpCoverage = require('./lib/cp-coverage');
/* v20260930 — Kaynak değişiklik sinyali: ASAS modelinin son işlenme zamanı
   okunur; yeni veri varsa istemci mevcut yenileme akışını arka planda başlatır
   (ikinci bir yenileme motoru yok). Ayrıntı: server/lib/source-change-watch.js */
const { createSourceChangeWatch } = require('./lib/source-change-watch');
const sourceChangeWatch = createSourceChangeWatch({
  runModelRows: input => modelQuery.runModelRows(input),
  stateFile: path.join(LOCAL_DATA_ROOT, 'source-watch', 'baseline.json'),
});
/** Değişiklik sinyali yalnız ASAS Database modunda anlamlıdır (Excel modunda model sorgulanmaz). */
function sourceWatchConnection(asasMode) {
  if (asasMode !== 'database') return null;
  try { return sourceChangeWatch.selectAsasConnection(loadModelConnections().items); }
  catch (_) { return null; }
}
// Kaynak başına yapılandırma sürümü: eşzamanlılık kontrolü bunu kullanır.
const dataManagementAdapter = require('./lib/data-domain/legacy-adapter');
const dataManagementFilterWriter = require('./lib/data-domain/filter-writer');
const dataManagementSourceWriter = require('./lib/data-domain/source-writer');
const dataManagementSourceProfiles = require('./lib/data-domain/source-profiles');
const excelConnectionDiscovery = require('./lib/excel-connection-discovery');
const databaseConnector = require('./lib/database-connector');
const databaseCredentialStore = require('./lib/database-credential-store');
const corporateIntegrationLab = require('./lib/corporate-integration-lab');
const modelFields = require('./lib/model-fields');
const merchHierarchy = require('./lib/merch-hierarchy');
const merchMaster = require('./lib/merch-master');
const plmFabricInfo = require('./lib/plm-fabric-info');
const filterValueTypes = require('./lib/filter-value-types');
const { loadFromModelConnections, ensureConnectionMapping, alignHorizonWithMapping, validateAntrepoIntegrity, resolveColumnTypes, effectiveScopes, buildConnectionQuery, isRelatedLookupError, applyRunMappingRepairs } = require('./lib/model-refresh');
const refreshErrorDiagnostics = require('./lib/refresh-error-diagnostics');
const {
  POWER_BI_IMPORT_DASHBOARD_URL, PowerBiImportDashboardConnector,
  dashboardAntrepoMatchRule, normalizeDashboardRows, uniqueOrderCodes, createDashboardCheckpointStore,
} = require('./lib/power-bi-import-dashboard');
const { saveModelSnapshotAsync, loadModelSnapshot, loadModelSnapshotAsync, SNAPSHOT_ROOT } = require('./lib/model-snapshot');
const pageProjectionCache = require('./lib/page-projection-cache');
const derivedInputKeys = require('./lib/derived-input-keys');
const { runProjectionWorker } = require('./lib/projection-worker-client');
const cpRowStoredLib = require('./lib/cp-row-stored');
const { getComputeService:serverCompute, closeComputeService, retireComputeSource } = require('./lib/compute-runtime');
const { createComputeReadGuard } = require('./lib/compute-read-guard');
const { createComputeReadService } = require('./lib/compute-read-service');
const { collectionLflSourceVersion } = require('./lib/collection-lfl-source-version');
const { sendComputedResponse } = require('./lib/compute-response');
const { projectionRuntimeMeta } = require('./lib/projection-runtime-meta');
const publishedComputeSources = new Map();
const coldComputeSourcesInFlight = new Map();
// Thread kurulumu HTTP açılış penceresinde tekrarlanmaz; yalnız kod hazırlanır,
// kullanıcı kaynağı veya görünmeyen modül verisi sorgulanmaz.
void serverCompute().warm().catch(error=>logRuntimeFailure('computePoolWarmup',error));
const { SharedRevisionStore } = require('./lib/shared-revision-store');
const platform = require('./lib/platform');
const { buildCPRowsFromASAS, buildOrdersRowsFromASAS, buildSharedOrderProjectionRowsFromASAS, buildOverviewSummaryRowsFromASAS, buildOrderSummaryRowsFromASAS, buildBacklogGrouped, buildBacklogDetailRows, buildBacklogTemplateRows, deriveOperationalStatus, findAntrepoHit, applyDateOverrides } = require('./lib/parse');
const { withFabricDimensions, attachModelImageIdentities } = require('./lib/lfl');
const parseLib = require('./lib/parse');
const modelImageIdentityResolver = require('./lib/model-image-identity-resolver');
const { resolveUsablePlmImage } = require('./lib/plm-image-availability');
/* KANONİK PLM GÖRSEL BORUSU — canlı CoreNectum senkronu ve hazır
   BUYERLOG_IMPORT paketi AYNI alım yolundan geçer (bkz. plm-image-ingest.js). */
const coreNectumStyleApi = require('./lib/corenectum-style-api');
const coreNectumApiClient = require('./lib/plm/plm-client'); // yeni PLM veri katmanı (eski istemci yalnız BOM kontrolünde)
const coreNectumApiSettings = require('./lib/corenectum-api-settings');
const coreNectumAttachmentIndex = require('./lib/corenectum-attachment-index');
const plmImageIngestLib = require('./lib/plm-image-ingest');
const plmImageOwnership = require('./lib/plm-image-ownership');
const plmImagePackage = require('./lib/plm-image-package');
const plmImageJobStore = require('./lib/plm-image-job-store');
const plmImageSyncService = require('./lib/plm-image-sync-service');
const plmMainColour = require('./lib/plm-main-colour');
/* YEREL-ÖNCELİKLİ DAĞITIM — görsel baytları artık kullanıcılar arasında
   taşınır. Sıra LOCAL → SHARED → ASAS/PLM'dir; ağ yalnız taşıma bandıdır,
   tablo hiçbir zaman ağdan okumaz. */
const sharedImageStoreLib = require('./lib/shared-image-store');
const modelImageDistributionLib = require('./lib/model-image-distribution');
const plmImageSilentResponse = require('./lib/plm-image-silent-response');
const collectionImageSyncPolicy = require('./lib/collection-image-sync-policy');
const modelImageRefreshLeases = require('./lib/model-image-refresh-leases');
const refreshHistoryDiff = require('./lib/refresh-history-diff');
const backlogPlanActual = require('./lib/backlog-plan-actual');
const planActualCapture = require('./lib/backlog-plan-actual-capture');
const modelImageRegistry = require('./lib/model-image-registry');
const { scopedCpImageRegistry } = require('./lib/cp-image-startup-registry');
const {
  loadOverrides, loadOverridesStamp, saveOverrides, replacePricingRules, replaceTransitRules, replaceNonDtrManufacturers, replaceLandedMultipliers, replaceFreightRates, replaceTransitAnalysis, replaceAntrepoMatchRule, replaceAntrepoSourceMode, replaceAsasSourceMode, replaceAsasFabricMode, replaceLflSourceMode, replaceNoteColumnDefs, replaceImportanceSettings, replaceProductionCalendar, replaceCpRoadTemplate, patchCpMilestones, patchOrderOverride, patchOrderOverrides, patchPlmImageLinks, clearAllModelImageLinks, patchSuppFobOverrides, clearDeliveryOverrides, clearDeliveryOverridesForOrders, getUserSourceFolder, setUserSourceFolder,
  loadViews, addView, updateView, deleteView, setFavoriteView, markUsedView,
  loadFilterProfiles, addFilterProfile, updateFilterProfile, deleteFilterProfile, setFavoriteFilterProfile, markUsedFilterProfile,
  loadShipping, addShippingRows, patchShippingRow, deleteShippingRows,
  loadOpenCostings, createOpenCosting, updateOpenCosting, deleteOpenCosting,
  loadFx, saveFx, fxMonthResolved,
  loadRefreshHistory, addRefreshHistory, deleteRefreshHistory, clearRefreshHistory,
  loadModelConnections, replaceModelConnections, recordModelConnectionRun,
  loadRefreshGroups, replaceRefreshGroups,
  loadHorizonTemplates, addHorizonTemplate, deleteHorizonTemplate,
  loadAiOutputTemplates, addAiOutputTemplate, updateAiOutputTemplate, deleteAiOutputTemplate,
} = require('./db');

const loadedConfig = loadRuntimeConfig(CONFIG_PATH);
let config = loadedConfig.config;
markStartup('LOCAL_CONFIG_READY');
if (!loadedConfig.found) {
  console.warn('config.json bulunamadı, varsayılan ayarlarla başlatılıyor. config.example.json\'u kopyalayıp düzenleyebilirsin (opsiyonel).');
} else if (loadedConfig.warning) {
  logRuntimeFailure('configLoad', loadedConfig.error || loadedConfig.warning);
  console.warn(loadedConfig.warning);
}
// Kaldırılan AI asistan katmanının ayar/anahtar kalıntıları (bkz. lib/retired-ai-cleanup).
try {
  const retired = require('./lib/retired-ai-cleanup').removeRetiredAiArtifacts({
    serverDataRoot: SERVER_DATA_ROOT, configPath: CONFIG_PATH,
    log: message => logRuntimeFailure('retiredAiCleanup', message),
  });
  for (const key of retired.strippedKeys) delete config[key];
  if (retired.removed.length || retired.strippedKeys.length) markStartup('RETIRED_AI_CLEANUP', retired);
} catch (error) { logRuntimeFailure('retiredAiCleanup', error); }
const SHARED_DATA_ROOT = path.resolve(config.sharedDataRoot || path.join(LOCAL_DATA_ROOT, 'shared-data'));
const sharedRevisionStore = new SharedRevisionStore(SHARED_DATA_ROOT);
// Sync Hub yalnız delta dosyaları taşır; BuyerLogLocal.db daima yerel diskte kalır.
const BACKGROUND_SYNC_DELAY_MS = 2500;
let uiReadySignaled = false, backgroundServicesTimer = null;
function scheduleBackgroundServices() {
  if (!uiReadySignaled || backgroundServicesTimer) return;
  backgroundServicesTimer = setTimeout(() => {
    backgroundServicesTimer = null;
    markStartup('BACKGROUND_SYNC_START');
    void hydrateBusinessCheckpointIfNeeded()
      .catch(error=>{logRuntimeFailure('businessCheckpointHydrate',error);return null;})
      .then(()=>syncSettings.read())
      .then(state => state.syncPeriodMinutes === 'manual' ? null : syncSettings.syncOnce())
      // Uzak delta uygulandıysa bellekteki çalışan küme bayatlamıştır.
      .then(() => deltaStore.hydrate())
      .catch(error => logRuntimeFailure('backgroundSync', error));
    void syncFxFromKurWorkbook('moderator').catch(error => logRuntimeFailure('backgroundFxSync', error));
  }, BACKGROUND_SYNC_DELAY_MS);
  backgroundServicesTimer.unref?.();
}
setInterval(() => { void syncSettings.read().then(state => {
  if (!uiReadySignaled) return;
  if (state.syncPeriodMinutes === 'manual') return;
  const last = Date.parse(state.lastSync || state.lastAttempt || 0);
  if (!last || Date.now() - last >= Number(state.syncPeriodMinutes || 5) * 60000) return syncSettings.syncOnce().then(() => deltaStore.hydrate());
}).catch(error => logRuntimeFailure('scheduledSync', error)); }, 30000).unref();
/* PAYLAŞILAN MODEL GÖRSELİ DAĞITIMI — arka plan turu.
   Açılışı BLOKE ETMEZ: uygulama kullanılabilir olduktan sonra çalışır, her
   turda yalnız delta okur ve yalnız değişen nesneleri indirir. Ağ yoksa tur
   sessizce boş döner; tablolar zaten yerel depodan çizilir. */
setInterval(() => {
  if (!uiReadySignaled) return;
  // LOCAL-CACHE-FIRST: background turu yalnız yerelde başarıyla üretilmiş
  // görselleri Shared Hub'a yayımlar. Shared Hub'daki bütün yeni görselleri
  // körlemesine indirmek, uzun yaşayan bir istemcide zamanla tüm arşivi local
  // diske çekiyordu. Byte hydration artık yalnız görünür/istenen model
  // kimlikleri için on-demand endpoint üzerinden yapılır.
  void syncSharedModelImagesOnce({ hydrate: false }).catch(error => logRuntimeFailure('sharedModelImageSync', error));
}, 120000).unref();
// TPs/model dosyaları yüklenme tarihinden itibaren 1 yıl saklanır.
// Koleksiyon/CP görselleri bu temizliğin kapsamı dışındadır ve kalıcıdır.
try {
  const result = purgeExpiredModelFiles();
  if (result.deletedFiles) console.log(`TP saklama süresi dolan ${result.deletedFiles} dosya temizlendi.`);
} catch (err) { logRuntimeFailure('modelFilesRetention', err); }
setInterval(() => {
  try {
    const result = purgeExpiredModelFiles();
    if (result.deletedFiles) console.log(`TP saklama süresi dolan ${result.deletedFiles} dosya temizlendi.`);
  } catch (err) { logRuntimeFailure('modelFilesRetention', err); }
}, 24 * 60 * 60 * 1000).unref();

// v2.92: Kaynak klasör kullanıcı bazında settings.json/sourceFolders altında tutulur.
// config.sourceFolder yalnız ilk Moderatör kurulumu ve eski yedekler için geri dönüş değeridir.

const app = express();
app.use((_req,_res,next)=>require('./lib/shared-file-transaction').runWithNonblockingFileLeases(next));
app.disable('x-powered-by');
app.use(trialWritePolicy.middleware);
app.use((_req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});

// ---- Kimlik doğrulama (varsayılan KAPALI; bir parola yapılandırılınca açılır) ----
// bkz. lib/auth. Kapalıyken requireAuth bir geçiştir → yerel/localhost kullanımı etkilenmez.
const { buildAuth } = require('./lib/auth');
const auth = buildAuth(config);
if (auth.enabled) {
  console.log('Kimlik doğrulama etkin (oturum tabanlı).');
  if (auth.ephemeralSecret) {
    console.warn('UYARI: Oturum imza anahtarı yapılandırılmamış; geçici bir anahtar üretildi. '
      + 'Yeniden başlatınca tüm oturumlar geçersizleşir. config.auth.sessionSecret veya BL_SESSION_SECRET ayarlayın.');
  }
}
app.get('/login', auth.loginPageHandler);
app.post('/api/login', express.json({ limit: '64kb' }), auth.loginHandler);
app.post('/api/logout', auth.logoutHandler);
app.get('/api/auth-status', auth.statusHandler);
// Giriş ekranının ortak stili, dış parola veya kullanıcı oturumu kurulmadan önce de
// erişilebilir olmalıdır. Statik dosya katmanı güvenlik geçitlerinden sonra yer aldığı
// için yalnız belirli UI dosyalarını açık rotalar üzerinden sunuyoruz.
// Fixed UI-only allowlist. No wildcard and no user data is exposed here.
// İçerik özeti eşleşen istek kalıcı önbelleğe alınabilir (lib/static-asset-hash).
const publicAssetCacheControl = (req, file) => immutableForRequest(file, req.originalUrl || req.url) ? 'public, max-age=31536000, immutable' : 'no-cache';
for (const file of ['giris.css', 'ui-tokens.css', 'ui-components.css', 'ui-appearance.js', 'motion-plus-theme.js', 'motion-plus.js']) {
  app.get('/' + file, (req, res) => {
    const full = path.join(__dirname, '..', 'public', file);
    res.set('Cache-Control', publicAssetCacheControl(req, full));
    res.type(file.endsWith('.css') ? 'text/css' : 'application/javascript').sendFile(full);
  });
}
// Giriş ekranı yalnız gövde (Sofia Sans) ve başlık (Sofia Sans Extra Condensed) ailesini çizer;
// Plex, yeni ailelerde olmayan glifler (₺, →) için yığındaki yedektir.
for (const file of ['sofia-sans-latin.woff2', 'sofia-sans-latin-ext.woff2', 'sofia-sans-extra-condensed-latin.woff2', 'sofia-sans-extra-condensed-latin-ext.woff2', 'IBMPlexSans.woff2', 'IBMPlexMono.woff2']) {
  app.get('/vendor/fonts/' + file, (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.type('font/woff2').sendFile(path.join(__dirname, '..', 'public', 'vendor', 'fonts', file));
  });
}
// Kullanıcı seçimi ekranı da TR/EN dil bütünlüğü katmanını kullanır (sunucudan gelen
// Shared Sync / giriş mesajları seçili dilde gösterilir). Yalnız arayüz sözlüğü ve
// çeviri motorudur; iş verisi taşımaz.
for (const file of ['i18n-dictionary.js', 'i18n-runtime.js']) {
  app.get('/' + file, (req, res) => {
    const full = path.join(__dirname, '..', 'public', file);
    res.set('Cache-Control', publicAssetCacheControl(req, full));
    res.type('application/javascript').sendFile(full);
  });
}
// Uygulama simgesi giriş/kullanıcı seçimi ekranında ve favicon'da oturumdan önce
// görünür; iş verisi taşımayan bu iki sabit görsel aynı gerekçeyle açıktır.
app.get(['/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-mark.png'], (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('image/png').sendFile(path.join(__dirname, '..', 'public', 'icons', path.basename(req.path)));
});

/* Desktop-only CoreNectum credential bridge.
 * Electron main captures the Bearer from its dedicated, sandboxed corporate
 * sign-in session and sends it over loopback. The random bridge secret exists
 * only in the Electron main process + backend environment for this app run;
 * it is never exposed to the renderer or written to disk. These routes sit
 * before the ordinary Buyer Log auth gate because Electron main is not a web
 * user session. */
const DESKTOP_BRIDGE_SECRET = String(process.env.BUYER_LOG_DESKTOP_BRIDGE_SECRET || '');
function desktopBridgeAuthorized(req) {
  if (!DESKTOP_BRIDGE_SECRET) return false;
  const supplied = String(req.headers['x-buyerlog-desktop-bridge'] || '');
  const a = crypto.createHash('sha256').update(supplied).digest();
  const b = crypto.createHash('sha256').update(DESKTOP_BRIDGE_SECRET).digest();
  return supplied.length > 0 && crypto.timingSafeEqual(a, b);
}
app.post('/api/internal/desktop/corenectum-token', express.json({ limit:'32kb' }), (req, res) => {
  if (!desktopBridgeAuthorized(req)) return res.status(403).json({ ok:false, code:'DESKTOP_BRIDGE_FORBIDDEN' });
  try {
    const status = coreNectumApiSettings.setDesktopToken(req.body && req.body.token);
    return res.set('Cache-Control','no-store').json({ ok:true, status });
  } catch (err) {
    return res.status(Number(err.statusCode)||400).set('Cache-Control','no-store').json({ ok:false, code:err.code||'CORENECTUM_API_TOKEN_INVALID_FORMAT', error:err.message||'Token alınamadı.' });
  }
});
app.delete('/api/internal/desktop/corenectum-token', (req, res) => {
  if (!desktopBridgeAuthorized(req)) return res.status(403).json({ ok:false, code:'DESKTOP_BRIDGE_FORBIDDEN' });
  const status = coreNectumApiSettings.clearDesktopToken();
  return res.set('Cache-Control','no-store').json({ ok:true, status });
});
/* LCW AI arka plan oturumu (Electron gizli oturum → yalnız süreç belleği). */
app.post('/api/internal/desktop/lcwai-token', express.json({ limit:'32kb' }), (req, res) => {
  if (!desktopBridgeAuthorized(req)) return res.status(403).json({ ok:false, code:'DESKTOP_BRIDGE_FORBIDDEN' });
  try {
    const status = require('./lib/lcwai').getDesktopTokenHolder().set(req.body && req.body.token);
    return res.set('Cache-Control','no-store').json({ ok:true, status });
  } catch (err) {
    return res.status(400).set('Cache-Control','no-store').json({ ok:false, code:err.code||'LCWAI_AUTH_REQUIRED' });
  }
});
app.delete('/api/internal/desktop/lcwai-token', (req, res) => {
  if (!desktopBridgeAuthorized(req)) return res.status(403).json({ ok:false, code:'DESKTOP_BRIDGE_FORBIDDEN' });
  return res.set('Cache-Control','no-store').json({ ok:true, status: require('./lib/lcwai').getDesktopTokenHolder().clear() });
});
app.post('/api/internal/desktop/corenectum-style-template', express.json({ limit:'320kb' }), (req, res) => {
  if (!desktopBridgeAuthorized(req)) return res.status(403).json({ ok:false, code:'DESKTOP_BRIDGE_FORBIDDEN' });
  try {
    const template = coreNectumApiSettings.setDesktopStyleListTemplate(req.body && req.body.template);
    return res.set('Cache-Control','no-store').json({ ok:true, template });
  } catch (err) {
    return res.status(Number(err && err.statusCode) || 400).set('Cache-Control','no-store').json({
      ok:false,
      code:err && err.code || 'CORENECTUM_STYLE_TEMPLATE_INVALID',
      error:err && err.message || 'CoreNectum Style List istek şablonu alınamadı.'
    });
  }
});
// Desktop-only OAB credential bridge. Authorization exists only in process memory.
// The renderer can neither submit nor read the raw value; Electron main owns capture.
app.post('/api/internal/desktop/oab-authorization', express.json({ limit:'16kb' }), async (req, res) => {
  if (!desktopBridgeAuthorized(req)) return res.status(403).json({ ok:false, code:'DESKTOP_BRIDGE_FORBIDDEN' });
  try {
    oabAuthState.setAuthorization(req.body && req.body.authorization);
    await oabApiClient.validateAuthorization();
    return res.set('Cache-Control','no-store').json({ ok:true, status:oabAuthState.status() });
  } catch (err) {
    oabAuthState.clear();
    return res.status(Number(err && err.statusCode) || 400).set('Cache-Control','no-store').json({
      ok:false, code:err && err.code || 'OAB_AUTH_INVALID', error:'OAB yetkilendirmesi başarısız oldu.'
    });
  }
});
app.delete('/api/internal/desktop/oab-authorization', (req, res) => {
  if (!desktopBridgeAuthorized(req)) return res.status(403).json({ ok:false, code:'DESKTOP_BRIDGE_FORBIDDEN' });
  const status = oabAuthState.clear();
  return res.set('Cache-Control','no-store').json({ ok:true, status });
});
// The desktop forwards the sender session cookie, never a renderer-selected role.
// The canonical live session also rejects disabled/revoked credentials.
app.post('/api/internal/desktop/update-authority', express.json({ limit:'8kb' }), (req, res) => {
  if (!desktopBridgeAuthorized(req)) return res.status(403).json({ ok:false, code:'DESKTOP_BRIDGE_FORBIDDEN' });
  try {
    const userId = String(req.body && req.body.userId || '').trim();
    const profile = userAccess.sessionProfile(req);
    if (!profile || String(profile.id) !== userId) return res.status(403).set('Cache-Control','no-store').json({ ok:false, moderator:false, code:'UPDATE_AUTHORITY_SESSION_REQUIRED' });
    const moderator = Boolean(profile && (String(profile.systemRole || '').toLowerCase() === 'moderator' || String(profile.role || '').toLowerCase() === 'moderator'));
    return res.set('Cache-Control','no-store').json({ ok:true, userId, moderator });
  } catch (error) {
    return res.status(500).set('Cache-Control','no-store').json({ ok:false, code:'UPDATE_AUTHORITY_FAILED' });
  }
});
// Geçit: bu noktadan sonra tanımlanan her rota (backup/restore, tüm /api, statik dosyalar)
// auth etkinse geçerli oturum ister. Login/logout/auth-status/login sayfası muaftır.
app.use(auth.requireAuth);

// ---- Manuel kullanıcı hesabı, hiyerarşi ve satır yetkilendirmesi ----
// Dış parola geçidi (varsa) aşıldıktan sonra kullanıcı adı ve şifreyle giriş yapılır.
// Kullanıcı hesapları kaynak dosyadan türetilmez; yetkili yöneticiler tarafından oluşturulur.
const { buildUserAccess, ACCESS_FILE } = require('./lib/user-access');
const { initials: userInitials } = require('../public/user-initials.js');
const collectionWorkspaces = require('./lib/collection-workspaces');
const cpSharedStore = require('./lib/cp-shared-store');
const cpShortageBackfill = require('./lib/cp-shortage-backfill');
const { loadWorkspace, saveWorkspace, saveWorkspaceAsync } = collectionWorkspaces;
const collectionSaveWorker = require('./lib/collection-save-worker-client');
const collectionRecycleBin = require('./lib/collection-recycle-bin');
const userPreferences = require('./lib/user-preferences');
const { loadPlmTranslations, publicRules: publicPlmTranslations, upsertPlmTranslations } = require('./lib/plm-translations');
const fabricCards = require('./lib/fabric-cards');
const plmStyleLinks = require('./lib/plm-style-links');
const { loadPlmStyleLinks, publicLinks: publicPlmStyleLinks, upsertPlmStyleLinks } = plmStyleLinks;
/* Ortak iş verisini tutan her store delta motoruna bağlanır. Bağlama tek
   yerde toplanır ki yeni bir store taşındığında atlanması mümkün olmasın. */
for (const store of [plmStyleLinks, fabricCards, require('./db'), require('./lib/email-groups-store'),
  require('./lib/quotations-store')]) {
  store.attachDeltaStore(deltaStore);
}
// Collection joins the generic delta channel only for the canonical
// shared-collection document. Legacy owner workspaces remain compatibility
// evidence and are filtered by collection-replication.js.
collectionWorkspaces.attachDeltaStore(deltaStore);
markStartup('DELTA_STORE_MODE', { mode: deltaStore.mode });
const quotationStore = require('./lib/quotations-store');
// Fiyat talebi yazımlarında geçici dosya kirası çekişmesi (beklemesiz HTTP kirası) taze durumla yeniden denenir.
const { withQuotationWriteRetry } = require('./lib/quotation-write-retry');
const overrideScope = require('./lib/override-scope');
/* Koleksiyon izni fiyat talebine uygulanır: sahibin Koleksiyonunda "edit" izni
   olan kişi o sahibin Koleksiyon kaynaklı taleplerini düzenler, "view" izni
   görüntüler. Liste okumasında her talep için yeniden çözülmesin diye kullanıcı
   başına izin haritası 1 sn tutulur (Fiyat Masası ekibi önbelleğiyle aynı süre). */
const QUOTATION_COLLECTION_ACCESS_MS = 1000;
const quotationCollectionAccessMemo = new WeakMap();
function quotationCollectionAccessMap(profile) {
  if (!profile || typeof profile !== 'object') return new Map();
  const at = Date.now(), cached = quotationCollectionAccessMemo.get(profile);
  if (cached && at - cached.at < QUOTATION_COLLECTION_ACCESS_MS) return cached.levels;
  const levels = new Map(userAccess.effectiveCollectionAccess(profile).map(item => [item.ownerId, item.level]));
  quotationCollectionAccessMemo.set(profile, { at, levels });
  return levels;
}
function quotationCollectionAccessLevel(profile, ownerId) { return quotationCollectionAccessMap(profile).get(String(ownerId || '')) || null; }
quotationStore.setCollectionAccessResolver(quotationCollectionAccessLevel);
const quotationVisibility = require('./lib/quotation-visibility').createQuotationVisibility({
  canEdit: quotationStore.canEdit,
  collectionAccessLevel: quotationCollectionAccessLevel,
  hasPermission: (profile, key) => userAccess.hasPermission(profile, key),
  authoritativeOrderRows: code => userAccess.authoritativeOrderRows(code),
  canEditOrder: (profile, order) => userAccess.canEditOrder(profile, order),
});
function quotationsVisibleTo(profile, options = {}) {
  return quotationStore.requestsForUser(profile, { ...options, canView: request => quotationVisibility.visibleTo(profile, request) });
}
function quotationVisibleById(profile, id) {
  return quotationsVisibleTo(profile, { includeHidden: true }).requests.some(request => request.id === String(id || ''));
}
const emailGroupsStore = require('./lib/email-groups-store');

const automationRecipeStore = require('./lib/automation-recipe-store');
const aiCapabilityRegistry = require('./lib/ai-capability-registry');
const manufacturerCards = require('../public/manufacturer-cards-engine.js');
const automationPlan = require('./lib/automation-plan');
const backlogAutomation = require('./lib/backlog-automation');
const cpAutomation = require('./lib/cp-automation');
const automationEmail = require('./lib/automation-email');

const { filterRows } = require('./lib/dataset-filters');
const automationFieldCheck = require('./lib/automation-field-check');

const agentBrowserSettings = require('./lib/agent-browser-settings');
const agentBrowserConnector = require('./lib/agent-browser-connector');
const browserDebugService = require('./lib/browser-debug-service');
const { createBrowserIntegrationManager } = require('./lib/browser-integration-manager');
const browserIntegrationManager = createBrowserIntegrationManager({ connector:agentBrowserConnector });
const { normalizePlmId } = require('./lib/plm-id');
const { createJobRegistry } = require('./lib/job-registry');
/* PLM iş kaydı: her işin kendi kimliği ve KAPSAMI var. Eskiden ilerleme
   kullanıcı başına tek slotta tutulduğu için bir sayfanın işi diğerinde
   görünüyordu (bkz. job-registry.js başındaki not). */
const plmJobs = createJobRegistry();
const { createPlmPriority } = require('./lib/plm-priority');
// Önce kullanıcı: sessiz PLM işleri kullanıcının başlattığı PLM işine yol verir.
const plmPriority = createPlmPriority({ jobs: plmJobs });
const asasTechnicalImages = require('./lib/asas-technical-images');
const webScriptStore = require('./lib/web-script-store');
const webScriptRegistry = require('./lib/web-script-registry');
const liveEvents = require('./lib/live-events');
syncSettings.onStateChange(status => liveEvents.notifySyncStatus({ ...status, transport:syncTransportAssessment }, canSeeSyncStatus));
const qtxStore = require('./lib/qtx-store');
const oabStore = require('./lib/oab-store');
const oabSessionStore = require('./lib/oab-session-store');
const horizonFields = require('./lib/horizon-fields');
const horizonFilterMapping = require('./lib/horizon-filter-mapping');
const { resolveHorizonValueSource, resolveDynamicHorizonValueSource, selectConnection } = require('./lib/horizon-value-source');
const oabStaticMetadata = require('./lib/oab-static-metadata');
const oabBatch = require('./lib/oab-batch');
const oabAuthState = require('./lib/oab-auth-state');
const oabApiClient = require('./lib/oab-api-client');
const oabDesktopRelay = require('./lib/oab-desktop-relay');
const intakeReport = require('./lib/intake-report');
const intakeExcel = require('./lib/intake-excel');
const intakeStore = require('./lib/intake-store');
const intakeConnectionSelector = require('./lib/intake-connection');
const technicalSheetOwnership = require('./lib/plm-technical-sheet-ownership');
// v6.44 — istemci hangi sekmenin yazdığını bu başlıkla bildirir; SSE broadcast'i
// bu sekmenin kendi event'ini ayırt edebilsin diye (kendi optimistic update'i
// zaten var, kendine yenileme tetiklemesine gerek yok).
function requestClientId(req){ return String((req.headers && req.headers['x-client-id']) || '').slice(0,80); }
// Ortak master veriler aynı olayla aktif istemcileri ve ayrı süreçlerdeki
// shared-revision fallback'ini günceller. Metadata yalnız kimlik/cihaz izi taşır.
function publishSharedMasterChange(entity, req, detail = null) {
  const actor = req && req.currentUser || {};
  const clientId = requestClientId(req || {});
  void sharedRevisionStore.update(entity, { actorId: String(actor.id || ''), deviceId: clientId })
    .catch(error => logRuntimeFailure('sharedRevision', error));
  liveEvents.notifyChange(entity, clientId, detail);
  // Çalışma kurallarını ortak klasöre yalnız Moderatör yayımlar. Diğer
  // kullanıcının düzenlemesi bu bilgisayarda kalır; Moderatörün bir sonraki
  // yayımı onu ortak kuralla değiştirir.
  if (isModeratorProfile(actor)) {
    noteModeratorSession(actor);
    scheduleMasterCheckpointPublish(String(actor.id || ''));
  }
}
/* MODERATÖR OTORİTESİ (v20261009).
   Eskiden her cihaz 5 dakikada bir kendi ayar görüntüsünü Master checkpoint
   olarak yayımlamaya çalışıyordu: 200 cihazda "son yazan kazanır" yarışı ve
   rastgele bir kullanıcının ayarlarının herkese dağılması demekti. Artık
   yalnız bu bilgisayarda yakın zamanda oturumu görülen Moderatör yayımlar. */
const MODERATOR_SESSION_WINDOW_MS = 15 * 60000;
let moderatorSessionSeenAt = 0, moderatorSessionActor = '';
function isModeratorProfile(profile) { return Boolean(profile && profile.systemRole === 'moderator'); }
function noteModeratorSession(profile) {
  if (!isModeratorProfile(profile)) return;
  moderatorSessionSeenAt = Date.now();
  moderatorSessionActor = String(profile.id || '').slice(0, 160);
}
function moderatorActiveOnThisDevice() { return Date.now() - moderatorSessionSeenAt < MODERATOR_SESSION_WINDOW_MS; }
const endeksmatik = require('./lib/endeksmatik');
endeksmatik.attachDeltaStore(deltaStore);
const merchCalendarStore = require('./lib/merch-calendar-store');
merchCalendarStore.attachDeltaStore(deltaStore);
const userAccess = buildUserAccess({
  onIamApplied: () => liveEvents.notifyChange('iam', null),
  ensureDataLoaded: userId => ensureDataLoaded(userId || 'moderator'),
  getOrders: userId => { const runtime = cacheForUser(userId || 'moderator'); return Array.isArray(runtime.asasOrders) ? runtime.asasOrders : []; },
});
localDb.setSharedOwnerResolver((id, userId) => userAccess.sharedOwnerOf(id, userId));
const collectionPermissions = createCollectionPermissionsStore({
  trialPolicy:trialWritePolicy,
  file: path.join(LOCAL_DATA_ROOT, 'collection-permissions.json'),
  getProfiles: () => userAccess.collectionAccessMigrationProfiles(),
  getSharedSyncRoot: async () => (await syncSettings.read()).sharedSyncRoot,
});
// İzin önbelleği geçişini tamamlayana kadar eski açık inbound grantler yalnız
// geçici kaynak olarak kullanılır. Hazır olduğunda hesap yalnız owner→grantee
// deposundan yapılır; rol/hiyerarşi hiçbir kayıt açmaz.
userAccess.setCollectionAccessResolver(profile => collectionPermissions.isReady() ? collectionPermissions.effectiveOwners(profile.id) : null);
const collectionReplication = createCollectionReplication({
  trialPolicy:trialWritePolicy,
  workspaces: require('./lib/collection-workspaces'),
  permissions: collectionPermissions,
  getSharedSyncRoot: async () => (await syncSettings.read()).sharedSyncRoot,
  stateFile: path.join(LOCAL_DATA_ROOT, 'collection-replication-state.json'),
  onTrace: markStartup,
  onApplied: item => liveEvents.notifyChange('collection', null, { ownerId:item.ownerId, revision:item.revision, source:item.published&&!item.synced&&!item.merged?'shared-hub-publish':'shared-hub-import' }),
});
/* FİYAT TALEBİ SHARED HUB PAYLAŞIMI (v2026-11-30, bkz. quotation-replication.js).
   Bu cihazda Fiyat Masası kullanan kullanıcıların (son 12 saat) görebildiği
   talepler içe alınır; yerel yazım sahibin ortak kopyasına birleşerek yayımlanır. */
const QUOTATION_LIVE_USER_MS = 12 * 3600 * 1000;
const quotationLiveUsers = new Map();
let quotationLiveProfilesMemo = { at: 0, value: [] };
function quotationLiveProfiles() {
  // İçe almada her talep için çağrılır; profil çözümü 1 sn tutulur.
  if (Date.now() - quotationLiveProfilesMemo.at < 1000) return quotationLiveProfilesMemo.value;
  const out = [];
  for (const [userId, seenAt] of [...quotationLiveUsers]) {
    if (Date.now() - seenAt > QUOTATION_LIVE_USER_MS) { quotationLiveUsers.delete(userId); continue; }
    const profile = userAccess.profileById(userId);
    if (profile && profile.enabled !== false && userAccess.hasCapability(profile, 'QUOTATIONS.VIEW')) out.push(profile);
  }
  quotationLiveProfilesMemo = { at: Date.now(), value: out };
  return out;
}
function quotationRequestVisibleTo(profile, request) {
  return quotationStore.canEdit(profile, request) || quotationStore.teamCanView(profile, request) || quotationVisibility.visibleTo(profile, request);
}
const quotationReplication = require('./lib/quotation-replication').createQuotationReplication({
  store: quotationStore,
  trialPolicy: trialWritePolicy,
  getSharedSyncRoot: async () => (await syncSettings.read()).sharedSyncRoot,
  stateFile: path.join(LOCAL_DATA_ROOT, 'quotation-replication-state.json'),
  // İçe alma kapsamı ekrandaki görünürlükle aynı: sahip, düzenleyici, Koleksiyon izni, ekip, sipariş kapsamı, Moderatör.
  accept: request => quotationLiveProfiles().some(profile => quotationRequestVisibleTo(profile, request)),
  // Yerel kullanıcıların Koleksiyon izni, rolü ya da tüm sipariş yetkisi değişince uzak kopyalar yeniden okunur.
  // Fiyat Masası ekibi değişince de (hub'dan gelen yeni revizyon) uzak kopyalar yeniden okunur.
  accessSignature: () => JSON.stringify([quotationStore.loadTeam()._revision, ...quotationLiveProfiles().map(profile => [profile.id, profile.role, userAccess.hasPermission(profile, 'manageAllOrders'), userAccess.effectiveCollectionAccess(profile)]).sort()]),
  onTrace: markStartup,
  onApplied: () => { void sharedRevisionStore.update('quotation', { actorId: 'shared-hub' }).catch(error => logRuntimeFailure('sharedRevision', error)); },
});
let quotationPublishTimer = null, quotationPollBusy = false, quotationLastPollAt = 0;
function scheduleQuotationPublish(delayMs = 1500) {
  if (quotationPublishTimer) return;
  quotationPublishTimer = setTimeout(() => {
    quotationPublishTimer = null;
    void quotationReplication.publishPending().catch(error => logRuntimeFailure('quotationReplicaPublish', error));
  }, delayMs);
  quotationPublishTimer.unref?.();
}
quotationStore.onSaved(() => scheduleQuotationPublish());
async function pollQuotationReplicas() {
  if (quotationPollBusy) return null;
  quotationPollBusy = true; quotationLastPollAt = Date.now();
  try {
    await syncQuotationTeam();
    await quotationReplication.publishPending();
    if (!quotationLiveProfiles().length) return null;
    const result = await quotationReplication.poll();
    // Bozuk sahip dosyası görüldü: yerel kopyadan hemen onarılır (yayım kirası altında karantina).
    if (result && result.repair) await quotationReplication.publishPending();
    return result;
  } finally { quotationPollBusy = false; }
}
// Fiyat Masası ekibi hub'daki yetkili kopyadan alınır (quotations-store.syncTeamFromHub).
async function syncQuotationTeam() {
  if (!trialWritePolicy.isConfirmed()) return null;
  try {
    const root = (await syncSettings.read()).sharedSyncRoot;
    const result = await quotationStore.syncTeamFromHub(root);
    if (result.changed) void sharedRevisionStore.update('quotation', { actorId: 'shared-hub' }).catch(error => logRuntimeFailure('sharedRevision', error));
    return result;
  } catch (error) { logRuntimeFailure('quotationTeamSync', error); return null; }
}
function touchQuotationLiveUser(userId) {
  if (!userId) return;
  const isNew = !quotationLiveUsers.has(String(userId));
  quotationLiveUsers.set(String(userId), Date.now());
  if (isNew) quotationLiveProfilesMemo = { at: 0, value: [] };
  // Yeni kullanıcı ya da 5 sn'den eski yoklama: arka planda eşitle; yanıtı bekletme.
  if (isNew || Date.now() - quotationLastPollAt > 5000) void pollQuotationReplicas().catch(error => logRuntimeFailure('quotationReplicaPoll', error));
}
setInterval(() => {
  if (!uiReadySignaled) return;
  void pollQuotationReplicas().catch(error => logRuntimeFailure('quotationReplicaPoll', error));
}, 15000).unref();
const collectionPermissionsReady = new Promise(resolve=>trialWritePolicy.whenConfirmed(resolve)).then(async () => {
  await collectionPermissions.ensure();
  try { await collectionPermissions.sync(); } catch (error) { markStartup('COLLECTION_PERMISSION_SYNC_DEFERRED', { error: error && error.code || error && error.message || String(error) }); }
  const migrated = await collectionPermissions.migrateLegacyInboundAccess(userAccess.collectionAccessMigrationProfiles());
  markStartup('COLLECTION_PERMISSION_MIGRATION', migrated);
  return migrated;
}).catch(error => { logRuntimeFailure('collectionPermissionMigration', error); return null; });

const SHARED_COLLECTION_OWNER = collectionWorkspaces.SHARED_COLLECTION_OWNER;
let sharedHubBootstrapInFlight = null;
let sharedHubStartupSettled = false;
let lastFullBootstrapReadyAt = 0;
const userBootstrapReady = new Set();
let sharedHubBootstrapProgress = {
  configured:false, validated:false, loginAllowed:userAccess.canLoginLocally(), moderatorLoginAllowed:userAccess.canLoginLocally(), bootstrapRequired:!userAccess.hasLocalLoginSnapshot(),
  setupRecommended:false, status:'starting', offline:false, phase:'starting',
  message:'Buyer Log hazırlanıyor…',
  steps:{
    hub:{ status:'pending', label:'Shared Hub' },
    users:{ status:'pending', label:'Kullanıcılar ve yetkiler' },
    master:{ status:'pending', label:'Sistem ayarları' },
    business:{ status:'pending', label:'Ortak iş verileri' },
    collections:{ status:'pending', label:'Koleksiyonlar' },
  },
};
function setBootstrapStep(id, patch = {}) {
  sharedHubBootstrapProgress = {
    ...sharedHubBootstrapProgress,
    steps:{
      ...sharedHubBootstrapProgress.steps,
      [id]:{ ...(sharedHubBootstrapProgress.steps[id] || {}), ...patch },
    },
  };
}
function setBootstrapProgress(patch = {}) {
  sharedHubBootstrapProgress = { ...sharedHubBootstrapProgress, ...patch };
  return sharedHubBootstrapProgress;
}
function bootstrapStatusSnapshot(extra = {}) {
  return JSON.parse(JSON.stringify({
    ...sharedHubBootstrapProgress,
    moderatorLoginAllowed:userAccess.canLoginLocally(),
    ...extra,
  }));
}
function plainRecordPatch(record) {
  const out = {};
  for (const [key, value] of Object.entries(record && typeof record === 'object' ? record : {})) if (!key.startsWith('_')) out[key] = value;
  return out;
}
function checkpointRecords(snapshot) {
  return snapshot && snapshot.envelope && snapshot.envelope.payload
    && snapshot.envelope.payload.records && typeof snapshot.envelope.payload.records === 'object'
    ? snapshot.envelope.payload.records : {};
}
function checkpointUnaccountedIds(remoteRecords, localRecords, tombstones) {
  const local = localRecords && typeof localRecords === 'object' ? localRecords : {};
  const deleted = tombstones && typeof tombstones === 'object' ? tombstones : {};
  return Object.keys(remoteRecords && typeof remoteRecords === 'object' ? remoteRecords : {})
    .filter(id => !Object.hasOwn(local, id) && !Object.hasOwn(deleted, id));
}
function checkpointDocumentRevision(record) {
  const value = Number(record && record.storeRevisionMeta && record.storeRevisionMeta.revision);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
function checkpointRecordClock(id, record) {
  const documentRevision = checkpointDocumentRevision(record);
  if (documentRevision != null) return { kind:'document', value:documentRevision };
  if (/^endeksmatik:/.test(String(id || ''))) {
    const snapshot = record && record.snapshot && typeof record.snapshot === 'object' ? record.snapshot : record;
    const stamp = Date.parse(snapshot && (snapshot.generatedAt || snapshot.sourceUpdatedAt || snapshot.updatedAt) || '');
    if (Number.isFinite(stamp) && stamp > 0) return { kind:'time', value:stamp };
  }
  return { kind:'engine', value:Math.max(0, Number(record && record._revision) || 0) };
}
function checkpointRemoteAheadIds(remoteRecords, localRecords, tombstones) {
  const remote = remoteRecords && typeof remoteRecords === 'object' ? remoteRecords : {};
  const local = localRecords && typeof localRecords === 'object' ? localRecords : {};
  const deleted = tombstones && typeof tombstones === 'object' ? tombstones : {};
  const out = [];
  for (const [id, remoteRecord] of Object.entries(remote)) {
    if (Object.hasOwn(deleted, id) || !Object.hasOwn(local, id)) continue;
    const remoteClock = checkpointRecordClock(id, remoteRecord);
    const localClock = checkpointRecordClock(id, local[id]);
    if (remoteClock.kind === localClock.kind && remoteClock.value > localClock.value) out.push(id);
    else if (remoteClock.kind === 'document' && localClock.kind !== 'document' && remoteClock.value > 0) out.push(id);
    else if (remoteClock.kind === 'time' && localClock.kind !== 'time' && remoteClock.value > 0) out.push(id);
  }
  return out;
}
function checkpointRecoverableIds(remoteRecords, localRecords, tombstones) {
  return [...new Set([
    ...checkpointUnaccountedIds(remoteRecords, localRecords, tombstones),
    ...checkpointRemoteAheadIds(remoteRecords, localRecords, tombstones),
  ])];
}
async function guardCheckpointPublish(area, root, state, localRecords) {
  const read = area === 'master' ? sharedHub.readMaster : sharedHub.readBusiness;
  const remote = await read(root, null);
  if (!remote || remote.unchanged) return { safe:true, missing:[], stale:[], remoteRecords:0, remote:remote || null };
  const remoteRecords = sharedSyncPolicy.scopeCheckpointRecords(area, checkpointRecords(remote));
  const missing = checkpointUnaccountedIds(remoteRecords, localRecords, state && state.tombstones);
  const stale = checkpointRemoteAheadIds(remoteRecords, localRecords, state && state.tombstones);
  // `remote` is returned so the publisher reuses this exact read instead of
  // downloading and parsing the same checkpoint a second time.
  return { safe:missing.length === 0 && stale.length === 0, missing, stale, remoteRecords:Object.keys(remoteRecords).length, head:remote.head, moderatorAuthority:masterCheckpointHasModeratorAuthority(remote), remote };
}
/* Moderatörün yayımladığı Master checkpoint bunu açıkça taşır. Eski sürümlerin
   ya da açılış onarımının yazdığı checkpoint otorite sayılmaz. */
function masterCheckpointHasModeratorAuthority(snapshot) {
  const payload = snapshot && snapshot.envelope && snapshot.envelope.payload;
  return Boolean(payload && payload.authority === 'moderator');
}
/* Varlık başına karşılaştırma büyük Master kümesinde tek blokta saniyeler
   sürüyordu; kayıtlar arasında zaman bütçeli olarak olay döngüsüne dönülür.
   Yalnız okur; girdiler checkpoint ayrıştırması / masterRecordsFromState çıktısıdır. */
async function changedMasterEntities(remoteRecords, localRecords, ids) {
  const remote = remoteRecords && typeof remoteRecords === 'object' ? remoteRecords : {};
  const local = localRecords && typeof localRecords === 'object' ? localRecords : {};
  const changed = new Set();
  const different = (a, b) => JSON.stringify(a == null ? null : a) !== JSON.stringify(b == null ? null : b);
  const tick = createYielder();
  for (const id of Array.isArray(ids) ? ids : []) {
    await tick();
    const before = local[id], after = remote[id];
    if (!different(before, after)) continue;
    if (id === 'store:overrides.json') {
      for (const field of ['pricingRules','licenseCards','transitRules','transitAnalysis','nonDtrManufacturers','landedMultipliers','freightRates','antrepoSourceMode','asasSourceMode','asasFabricMode','lflSourceMode','noteColumnDefs','importanceSettings','productionCalendar','cpRoadTemplate','cpManagedRules','tableReportLayouts']) {
        if (different(before && before[field], after && after[field])) changed.add(field);
      }
      // Vasıta standartları ayrı anahtarda saklanır; istemci için landedMultipliers alanıdır.
      if (different(before && before.landedVehicleStandards, after && after.landedVehicleStandards)) changed.add('landedMultipliers');
      if (
        different(before && before.antrepoMatchRule, after && after.antrepoMatchRule) ||
        different(before && before.antrepoMatchConfig, after && after.antrepoMatchConfig) ||
        different(before && before.antrepoMatchConfigVersion, after && after.antrepoMatchConfigVersion)
      ) changed.add('antrepoMatchRule');
    } else if (id === 'store:fx-rates.json') changed.add('fx');
    else if (id === 'store:email-groups.json') changed.add('emailGroups');
    else if (id === 'store:settings.json') {
      changed.add('systemSettings');
      if (different(before && before.modelConnections, after && after.modelConnections)) changed.add('modelConnections');
    } else if (/^endeksmatik:/.test(String(id || ''))) changed.add('endeksmatik');
    else if (id === 'merch-calendar:current') changed.add('merchCalendar');
  }
  return [...changed];
}
/* Merch Calendar yerel dosyadan okunur (route, worker'lar, parmak izi).
   Moderatör kopyası yerel kayda geldiğinde dosyaya uygulanmadan önce hiçbir
   ekran yeni takvimi göremez; bildirimden ÖNCE uygulanır. */
function applySharedMerchCalendar() {
  try {
    const result = merchCalendarStore.syncFromShared();
    if (result.applied) markStartup('MERCH_CALENDAR_SHARED_APPLIED', { removed:Boolean(result.removed) });
    return result;
  } catch (error) {
    logRuntimeFailure('merchCalendarShared', error);
    return { applied:false, error };
  }
}
function announceRecoveredMasterEntities(entities) {
  if ((Array.isArray(entities) ? entities : []).includes('merchCalendar')) applySharedMerchCalendar();
  for (const entity of Array.isArray(entities) ? entities : []) {
    void sharedRevisionStore.update(entity, { actorId:'shared-hub-sync', deviceId:'sync' })
      .catch(error => logRuntimeFailure('sharedRevisionRecoveredMaster', error));
    liveEvents.notifyChange(entity, null, { source:'shared-hub-sync' });
  }
}

async function applyMissingCheckpointRecords(area, root, hub, state, remote) {
  if (!remote || remote.unchanged) return { applied:0, missing:0, stale:0, head:remote && remote.head || null, remoteRecords:0 };
  const remoteRecords = sharedSyncPolicy.scopeCheckpointRecords(area, checkpointRecords(remote));
  const localRecords = area === 'master'
    ? sharedSyncPolicy.masterRecordsFromState(state)
    : sharedSyncPolicy.businessRecordsFromState(state);
  const missingIds = checkpointUnaccountedIds(remoteRecords, localRecords, state && state.tombstones);
  const staleIds = checkpointRemoteAheadIds(remoteRecords, localRecords, state && state.tombstones);
  const recoverIds = [...new Set([...missingIds, ...staleIds])];
  if (!recoverIds.length) return { applied:0, missing:0, stale:0, head:remote.head, remoteRecords:Object.keys(remoteRecords).length };
  const recoveredMasterEntities = area === 'master' ? await changedMasterEntities(remoteRecords, localRecords, recoverIds) : [];
  // Recovery is a cache repair, not a new local edit. Copy the authoritative
  // checkpoint record directly so it does not create an outgoing journal item
  // that would simply echo the same recovery data back to Shared Hub.
  await localDb.transaction(async next => {
    localDb.mergeCheckpointClockState(next, Object.fromEntries(recoverIds.map(id => [id, remoteRecords[id]])));
    next.records = next.records && typeof next.records === 'object' ? next.records : {};
    next.tombstones = next.tombstones && typeof next.tombstones === 'object' ? next.tombstones : {};
    for (const id of recoverIds) {
      // Ortak ayar kopyası yalnız ortak alanları taşır: yerel kayda birleşir
      // (cihaz/iş alanları korunur). CP satırı da yalnız paylaşılan alanlarını
      // taşır. Diğer iş kaydı checkpoint'in tam kopyasıdır.
      const notesHold = area !== 'master' && /^cp-order:/.test(id) ? sharedSyncPolicy.preShareNotesHold(next.records[id], remoteRecords[id]) : null;
      next.records[id] = area === 'master' || /^cp-order:/.test(id)
        ? sharedSyncPolicy.mergeCheckpointRecord(next.records[id], remoteRecords[id])
        : JSON.parse(JSON.stringify(remoteRecords[id]));
      if (notesHold) {
        // Paylaşım öncesi yerel not checkpoint'teki farklı notla sessizce ezilmez: yerel değer kalır,
        // kullanıcı alan çakışmasından hangisinin kalacağını seçer.
        next.records[id].notes = notesHold.current;
        next.records[id]._fieldWriters = { ...(next.records[id]._fieldWriters || {}), notes:notesHold.writer };
        next.conflicts = Array.isArray(next.conflicts) ? next.conflicts : [];
        if (!next.conflicts.some(item => !item.resolved && item.id === id && item.field === 'notes')) {
          next.conflicts.push({ conflictId:crypto.randomUUID(), eventId:`checkpoint:${id}`, id, type:'field', field:'notes', current:notesHold.current, incoming:notesHold.incoming,
            currentRevision:Number(next.records[id]._fieldRevisions && next.records[id]._fieldRevisions.notes) || 0, baseRevision:0, at:new Date().toISOString(), resolved:false });
        }
      }
      next.revision = Math.max(Number(next.revision) || 0, sharedSyncPolicy.checkpointRecordRevision(remoteRecords[id]));
      delete next.tombstones[id];
      // Checkpoint'ten geri gelen CP satırı da sayfa projeksiyonu anahtarını değiştirir.
      bumpRemoteApplyRevision(next, id);
    }
    next.causalKnowledge = sharedSyncPolicy.mergeKnowledge(next.causalKnowledge, sharedSyncPolicy.checkpointWriterKnowledge(Object.fromEntries(recoverIds.map(id => [id, remoteRecords[id]]))));
    return { recovered:recoverIds.length };
  });
  await deltaStore.hydrate();
  const after = await localDb.read();
  const afterRecords = area === 'master'
    ? sharedSyncPolicy.masterRecordsFromState(after)
    : sharedSyncPolicy.businessRecordsFromState(after);
  const remaining = checkpointRecoverableIds(remoteRecords, afterRecords, after.tombstones);
  if (remaining.length) {
    throw Object.assign(new Error(`Shared Hub ${area} checkpoint verisi yerel önbelleğe geri yüklenemedi.`), {
      code:'SHARED_HUB_DATA_INCOMPLETE', statusCode:503,
      details:{ area, remaining:remaining.slice(0,50) },
    });
  }
  if (area === 'master' && recoveredMasterEntities.length) announceRecoveredMasterEntities(recoveredMasterEntities);
  markStartup('SHARED_CHECKPOINT_REPAIRED', {
    area,
    records:recoverIds.length,
    missing:missingIds.length,
    stale:staleIds.length,
    revision:remote.head && remote.head.revision || 0,
  });
  return {
    applied:recoverIds.length,
    missing:missingIds.length,
    stale:staleIds.length,
    head:remote.head,
    remoteRecords:Object.keys(remoteRecords).length,
  };
}
async function reconcileSharedCheckpointCoverage(root, hub) {
  const state = await localDb.read();
  const [masterRemote, businessRemote] = await Promise.all([
    sharedHub.readMaster(root, null),
    sharedHub.readBusiness(root, null),
  ]);
  const master = await applyMissingCheckpointRecords('master', root, hub, state, masterRemote);
  const stateAfterMaster = master.applied ? await localDb.read() : state;
  const business = await applyMissingCheckpointRecords('business', root, hub, stateAfterMaster, businessRemote);
  return { master, business };
}
async function readJsonIfPresent(file) {
  try { return JSON.parse(await fs.promises.readFile(file, 'utf8')); }
  catch (_) { return null; }
}
async function findVerifiedPrewipeRecovery(root, hub) {
  const prewipeRoot = path.join(root, 'system-backups', 'prewipe');
  let entries = [];
  try { entries = await fs.promises.readdir(prewipeRoot, { withFileTypes:true }); } catch (_) { return null; }
  const folders = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort().reverse();
  for (const folder of folders) {
    const recoveryRoot = path.join(prewipeRoot, folder);
    const [report, ready] = await Promise.all([
      readJsonIfPresent(path.join(recoveryRoot, 'critical-state.json')),
      readJsonIfPresent(path.join(recoveryRoot, 'DELETE-READY.json')),
    ]);
    if (!report || report.status !== 'DELETE_READY' || !ready || ready.status !== 'DELETE_READY') continue;
    if (report.sharedHub && report.sharedHub.hubId && String(report.sharedHub.hubId) !== String(hub.hubId)) continue;
    const expectedMaster = Math.max(0, Number(report.master && report.master.records) || 0);
    const expectedBusiness = Math.max(0, Number(report.business && report.business.records) || 0);
    if (!expectedMaster) continue;
    const filename = String(report.fullSystemBackup && report.fullSystemBackup.filename || '');
    if (!filename || path.basename(filename) !== filename) continue;
    const backupFile = path.join(recoveryRoot, filename);
    if (!fs.existsSync(backupFile)) continue;
    return { recoveryRoot, backupFile, report, expectedMaster, expectedBusiness };
  }
  return null;
}
async function loadPrewipeRecoveryRecords(candidate) {
  const info = await inspectBackupArchive(candidate.backupFile, { requireType:'full', validateData:true });
  const expectedSha = String(candidate.report.fullSystemBackup && candidate.report.fullSystemBackup.sha256 || '').toLowerCase();
  if (expectedSha && String(info.archiveSha256 || '').toLowerCase() !== expectedSha) {
    throw Object.assign(new Error('Pre-wipe Full System Backup SHA256 doğrulaması başarısız.'), { code:'PREWIPE_BACKUP_SHA_MISMATCH', statusCode:503 });
  }
  const tempRoot = await fs.promises.mkdtemp(path.join(TEMP_ROOT, 'buyerlog-prewipe-recovery-'));
  try {
    await extractBackupArchive(candidate.backupFile, tempRoot, { requireType:'full', preflight:info });
    const dbCandidates = [
      path.join(tempRoot, 'system', 'local-data', 'BuyerLogLocal.db'),
      path.join(tempRoot, 'system', 'local', 'BuyerLogLocal.db'),
    ];
    const dbFile = dbCandidates.find(file => fs.existsSync(file));
    const recoveredState = dbFile ? await createLocalDb(dbFile).read() : {};
    // Full backup sadece delta DB'yi değil, aynı anın legacy server-data
    // dosyalarını da taşır. Eski kurulumlarda Master kayıtlarının bir kısmı
    // yalnız settings/overrides/fx/email/endeksmatik dosyalarında olabilir.
    // İki kaynağı birleştirerek verified pre-wipe snapshot'ı yeniden kur.
    const masterRecords = prewipeMasterRecovery.loadMasterRecordsFromExtractedBackup(tempRoot, recoveredState);
    const businessRecords = prewipeMasterRecovery.loadBusinessRecordsFromExtractedBackup(tempRoot, recoveredState);
    return {
      masterRecords,
      businessRecords,
      syncHeads:recoveredState.syncCheckpoints || {},
      masterCoverage:prewipeMasterRecovery.masterCoverage(masterRecords),
      businessCoverage:prewipeMasterRecovery.businessCoverage(businessRecords),
      localDbFound:Boolean(dbFile),
    };
  } finally {
    await fs.promises.rm(tempRoot, { recursive:true, force:true }).catch(()=>{});
  }
}
function masterCheckpointInventory(snapshot) {
  const payload = snapshot && snapshot.envelope && snapshot.envelope.payload;
  return payload && payload.inventory && typeof payload.inventory === 'object' ? payload.inventory : null;
}
function masterCheckpointRecovery(snapshot) {
  const payload = snapshot && snapshot.envelope && snapshot.envelope.payload;
  return payload && payload.recovery && typeof payload.recovery === 'object' ? payload.recovery : null;
}
function prewipeRecoveryAlreadyDeepScanned(snapshot, candidate) {
  const recovery = masterCheckpointRecovery(snapshot);
  const expectedSha = String(candidate && candidate.report && candidate.report.fullSystemBackup && candidate.report.fullSystemBackup.sha256 || '').toLowerCase();
  return Boolean(
    recovery &&
    Number(recovery.schemaVersion || 0) >= 3 &&
    recovery.businessCoverage && typeof recovery.businessCoverage === 'object' &&
    expectedSha &&
    String(recovery.backupSha256 || '').toLowerCase() === expectedSha
  );
}
function masterCoverageMissing(expected, actual) {
  if (!expected || typeof expected !== 'object') return [];
  const current = actual && typeof actual === 'object' ? actual : {};
  const fields = [
    'records','modelConnections','royaltyRules','transitRules','nonDtrManufacturers',
    'landedMultipliers','freightRates','emailGroups','emailCountries','fxKeys','endeksmatikRecords',
  ];
  return fields.filter(field => Number(expected[field] || 0) > Number(current[field] || 0));
}
async function verifySharedMasterBootstrap(root) {
  const remote = await sharedHub.readMaster(root, null);
  const remoteRecords = sharedSyncPolicy.scopeCheckpointRecords('master', checkpointRecords(remote));
  const state = await localDb.read();
  const localRecords = sharedSyncPolicy.masterRecordsFromState(state);
  const missing = checkpointRecoverableIds(remoteRecords, localRecords, state.tombstones);
  const expectedInventory = masterCheckpointInventory(remote);
  const localInventory = prewipeMasterRecovery.masterCoverage(localRecords);
  const coverageMissing = masterCoverageMissing(expectedInventory, localInventory);
  if (missing.length || coverageMissing.length) {
    throw Object.assign(new Error('Shared Hub sistem ayarları yerel önbelleğe eksiksiz alınamadı.'), {
      code:'SHARED_HUB_MASTER_INCOMPLETE',
      statusCode:503,
      details:{
        missingRecords:missing.slice(0,50),
        coverageMissing,
        remoteRecords:Object.keys(remoteRecords).length,
        localRecords:Object.keys(localRecords).length,
        expectedInventory,
        localInventory,
      },
    });
  }
  return {
    remoteRecords:Object.keys(remoteRecords).length,
    localRecords:Object.keys(localRecords).length,
    inventory:localInventory,
    head:remote && remote.head || null,
  };
}
const SHARED_BOOTSTRAP_INTEGRITY_ERRORS = new Set([
  'PREWIPE_BACKUP_SHA_MISMATCH',
  'PREWIPE_MASTER_INCOMPLETE',
  'SHARED_HUB_DATA_INCOMPLETE',
  'SHARED_HUB_MASTER_INCOMPLETE',
  'SHARED_HUB_PENDING_CHANGES',
]);

async function recoverEmptySharedHubFromPrewipe(root, hub) {
  const [masterRemote, businessRemote] = await Promise.all([
    sharedHub.readMaster(root, null),
    sharedHub.readBusiness(root, null),
  ]);
  const currentMaster = checkpointRecords(masterRemote);
  const currentBusiness = checkpointRecords(businessRemote);
  const currentMasterCount = Object.keys(currentMaster).length;
  const currentBusinessCount = Object.keys(currentBusiness).length;
  const candidate = await findVerifiedPrewipeRecovery(root, hub);
  if (!candidate) return { recovered:false, reason:'verified-prewipe-not-found', currentMasterCount, currentBusinessCount };
  const expectedMaster = Math.max(0, Number(candidate.expectedMaster) || 0);
  const publishedInventory = masterCheckpointInventory(masterRemote);
  if (prewipeRecoveryAlreadyDeepScanned(masterRemote, candidate)) {
    return { recovered:false, reason:'verified-prewipe-deep-scan-complete', currentMasterCount, currentBusinessCount, masterCoverage:publishedInventory };
  }

  // Record count alone is NOT enough. The real incident had three Master
  // records but overrides had already been emptied and Endeksmatik was absent.
  // The verified Full System Backup must be deeply inspected once against the
  // current Hub before we can declare recovery complete.
  const recovered = await loadPrewipeRecoveryRecords(candidate);
  const masterRecoverIds = prewipeMasterRecovery.masterRecoveryIds(recovered.masterRecords, currentMaster);
  // Collection kişisel restore ile ayrıca yönetilir. Pre-wipe recovery mevcut
  // Shared Collection'ı ASLA geri sarmaz. CP/Sipariş business kayıtlarında ise
  // sadece mevcut Shared Hub kaydında eksik/boş kalan alanlar tamamlanır:
  // yeni not/alt üretici/tarih değerleri backup tarafından ezilemez.
  const localRecoveryState = await localDb.read();
  const recoveredBusinessNoCollection = Object.fromEntries(
    Object.entries(recovered.businessRecords || {})
      .filter(([id]) => !/shared-collection/.test(String(id)))
  );
  const businessRecovery = prewipeMasterRecovery.mergeRecoveredBusinessRecords(
    currentBusiness,
    recoveredBusinessNoCollection,
    localRecoveryState.tombstones || {}
  );
  const businessRecoverIds = businessRecovery.ids;

  // Verified DELETE_READY raporu, wipe öncesinde Shared Master'ın kaç kayıt
  // taşıdığını söyler. Hub o sayının altındaysa veya legacy/full-backup içinde
  // daha zengin bir Master kaydı varsa bu normal bir "boş kurulum" değildir;
  // otomatik kurtarma gerekir.
  const masterShort = expectedMaster > 0 && currentMasterCount < expectedMaster;
  const recoveryScanNeedsPublish = !prewipeRecoveryAlreadyDeepScanned(masterRemote, candidate);
  if (!masterShort && !masterRecoverIds.length && !businessRecoverIds.length && !recoveryScanNeedsPublish) {
    return {
      recovered:false,
      reason:'checkpoint-complete',
      currentMasterCount,
      currentBusinessCount,
      recoveredCoverage:recovered.masterCoverage,
    };
  }

  await localDb.transaction(async next => {
    next.records = next.records && typeof next.records === 'object' ? next.records : {};
    next.tombstones = next.tombstones && typeof next.tombstones === 'object' ? next.tombstones : {};
    for (const id of masterRecoverIds) {
      next.records[id] = JSON.parse(JSON.stringify(recovered.masterRecords[id]));
      delete next.tombstones[id];
    }
    for (const id of businessRecoverIds) {
      next.records[id] = JSON.parse(JSON.stringify(businessRecovery.changed[id]));
    }
    return { master:masterRecoverIds.length, business:businessRecoverIds.length, businessFields:businessRecovery.fieldsAdded };
  });
  await deltaStore.hydrate();

  const state = await localDb.read();
  const masterRecords = sharedSyncPolicy.masterRecordsFromState(state);
  const businessRecords = sharedSyncPolicy.businessRecordsFromState(state);
  const finalCoverage = prewipeMasterRecovery.masterCoverage(masterRecords);
  const finalBusinessCoverage = prewipeMasterRecovery.businessCoverage(businessRecords);
  if (expectedMaster > 0 && Object.keys(masterRecords).length < expectedMaster) {
    throw Object.assign(new Error('Verified pre-wipe Master Data tam olarak geri yüklenemedi.'), {
      code:'PREWIPE_MASTER_INCOMPLETE',
      statusCode:503,
      details:{
        expected:expectedMaster,
        actual:Object.keys(masterRecords).length,
        recovered:Object.keys(recovered.masterRecords).length,
        coverage:finalCoverage,
      },
    });
  }

  const masterHead = await sharedHub.readMasterHead(root);
  const savedMaster = await sharedHub.publishMaster(root, {
    records:masterRecords,
    inventory:finalCoverage,
    recovery:{
      schemaVersion:3,
      source:path.basename(candidate.recoveryRoot),
      verifiedAt:candidate.report && candidate.report.verifiedAt || null,
      backupSha256:String(candidate.report && candidate.report.fullSystemBackup && candidate.report.fullSystemBackup.sha256 || '').toLowerCase(),
      coverage:finalCoverage,
      businessCoverage:finalBusinessCoverage,
      recoveredBusinessRecords:businessRecoverIds.length,
      recoveredBusinessFields:businessRecovery.fieldsAdded,
    },
  }, {
    actorId:'prewipe-auto-recovery',
    previousRevision:masterHead && masterHead.revision || 0,
  });

  let savedBusiness = null;
  if (businessRecoverIds.length) {
    const businessHead = await sharedHub.readBusinessHead(root);
    savedBusiness = await sharedHub.publishBusiness(root, { records:businessRecords, syncHeads:recovered.syncHeads }, {
      actorId:'prewipe-auto-recovery',
      previousRevision:businessHead && businessHead.revision || 0,
    });
  }

  markStartup('SHARED_PREWIPE_RECOVERED', {
    source:path.basename(candidate.recoveryRoot),
    master:masterRecoverIds.length,
    business:businessRecoverIds.length,
    businessFields:businessRecovery.fieldsAdded,
    masterCoverage:finalCoverage,
    businessCoverage:finalBusinessCoverage,
  });
  return {
    recovered:true,
    source:path.basename(candidate.recoveryRoot),
    masterRecords:masterRecoverIds.length,
    businessRecords:businessRecoverIds.length,
    businessFields:businessRecovery.fieldsAdded,
    masterCoverage:finalCoverage,
    businessCoverage:finalBusinessCoverage,
    masterHead:savedMaster && (savedMaster.head || savedMaster),
    businessHead:savedBusiness && (savedBusiness.head || savedBusiness),
  };
}
function portableDataRootForRecovery() {
  const explicit = String(process.env.BUYER_LOG_PORTABLE_DATA_ROOT || '').trim();
  if (explicit) return path.resolve(explicit);
  const serverRoot = path.resolve(SERVER_DATA_ROOT);
  return path.basename(serverRoot).toLowerCase() === 'server' ? path.dirname(serverRoot) : null;
}
async function localLegacyDataBackupCandidates() {
  const dataRoot = portableDataRootForRecovery();
  if (!dataRoot) return [];
  const parent = path.dirname(dataRoot);
  let entries = [];
  try { entries = await fs.promises.readdir(parent, { withFileTypes:true }); } catch (_) { return []; }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!/^data[-_ ]?backup(?:[-_ ].*)?$/i.test(entry.name)) continue;
    const root = path.join(parent, entry.name);
    if (path.resolve(root) === path.resolve(dataRoot)) continue;
    const serverRoot = path.join(root, 'server');
    const localDbFile = path.join(root, 'local', 'BuyerLogLocal.db');
    if (!fs.existsSync(serverRoot) && !fs.existsSync(localDbFile)) continue;
    let mtimeMs = 0;
    try { mtimeMs = Number((await fs.promises.stat(root)).mtimeMs) || 0; } catch (_) {}
    out.push({ root, name:entry.name, serverRoot, localDbFile, mtimeMs });
  }
  return out.sort((a,b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name, 'en'));
}
async function readLegacyDataBackupState(candidate) {
  if (!candidate || !candidate.localDbFile || !fs.existsSync(candidate.localDbFile)) return {};
  const tempRoot = await fs.promises.mkdtemp(path.join(TEMP_ROOT, 'buyerlog-legacy-data-recovery-'));
  try {
    const targetDb = path.join(tempRoot, 'BuyerLogLocal.db');
    await fs.promises.copyFile(candidate.localDbFile, targetDb);
    for (const suffix of ['-wal','-shm']) {
      const source = candidate.localDbFile + suffix;
      if (fs.existsSync(source)) await fs.promises.copyFile(source, targetDb + suffix);
    }
    return await createLocalDb(targetDb).read();
  } catch (error) {
    markStartup('LOCAL_DATA_BACKUP_DB_READ_FAILED', { source:candidate.name, error:String(error && error.message || error) });
    return {};
  } finally {
    await fs.promises.rm(tempRoot, { recursive:true, force:true }).catch(()=>{});
  }
}
function masterCoverageValue(coverage) {
  const c = coverage && typeof coverage === 'object' ? coverage : {};
  return (
    Number(c.modelConnections||0) * 5 +
    Number(c.royaltyRules||0) * 20 +
    Number(c.transitRules||0) * 5 +
    Number(c.nonDtrManufacturers||0) * 3 +
    Number(c.emailGroups||0) * 20 +
    Number(c.emailCountries||0) * 3 +
    Number(c.fxKeys||0) * 10 +
    Math.min(1000, Number(c.endeksmatikRecords||0)) +
    Number(c.records||0)
  );
}
async function loadLocalLegacyMasterCandidate(candidate) {
  const recoveredState = await readLegacyDataBackupState(candidate);
  const records = prewipeMasterRecovery.loadMasterRecordsFromLegacyDataRoot(candidate.root, recoveredState);
  return {
    ...candidate,
    records,
    coverage:prewipeMasterRecovery.masterCoverage(records),
  };
}
function masterCoverageIsCatastrophicallySparse(coverage) {
  const c = coverage && typeof coverage === 'object' ? coverage : {};
  const critical = [
    Number(c.modelConnections||0),
    Number(c.royaltyRules||0),
    Number(c.emailGroups||0),
    Number(c.fxKeys||0),
    Number(c.endeksmatikRecords||0),
  ];
  return critical.filter(value => value <= 0).length >= 4;
}
async function recoverSharedMasterFromLocalDataBackup(root) {
  const remote = await sharedHub.readMaster(root, null);
  const currentMaster = checkpointRecords(remote);
  const currentCoverage = prewipeMasterRecovery.masterCoverage(currentMaster);
  const catastrophicMaster = masterCoverageIsCatastrophicallySparse(currentCoverage);
  const emailId = 'store:email-groups.json';
  const currentEmail = currentMaster[emailId] || null;

  /* data-BACKUP-* normalde yalnız katastrofik boş Master için otomatik
     kaynaktır. E-posta rehberi tek başına kaybolduğunda ise diğer sağlıklı
     Master aileleri bu kapıyı kapatıyordu. Bu nedenle ikinci, dar bir yol var:
     sadece e-posta belgesi kendi revizyonu ve kapsamıyla açıkça daha zenginse
     geri alınır. Başka hiçbir Master ailesi bu dar yoldan değiştirilemez. */
  const candidates = await localLegacyDataBackupCandidates();
  if (!candidates.length) return { recovered:false, reason:'local-data-backup-not-found', currentCoverage };

  let selected = null;
  for (const candidate of candidates.slice(0, 12)) {
    const loaded = await loadLocalLegacyMasterCandidate(candidate);
    let ids = [];
    let recoveredEmail = null;
    if (catastrophicMaster) {
      ids = prewipeMasterRecovery.masterRecoveryIds(loaded.records, currentMaster);
    } else {
      const candidateEmail = loaded.records && loaded.records[emailId];
      if (prewipeMasterRecovery.safeFocusedEmailRecovery(candidateEmail, currentEmail)) {
        ids = [emailId];
        recoveredEmail = prewipeMasterRecovery.mergeEmailDirectoryRecovery(currentEmail, candidateEmail);
      }
    }
    if (!ids.length) continue;
    const emailStats = prewipeMasterRecovery.emailDirectoryStats(recoveredEmail || loaded.records[emailId]);
    const score = catastrophicMaster
      ? masterCoverageValue(loaded.coverage)
      : emailStats.records * 20 + emailStats.recipients * 10 + emailStats.countries * 3 + emailStats.types * 3;
    if (!selected || score > selected.score || (score === selected.score && loaded.mtimeMs > selected.mtimeMs)) {
      selected = { ...loaded, ids, score, recoveredEmail };
    }
  }
  if (!selected) {
    return {
      recovered:false,
      reason:catastrophicMaster ? 'local-data-backup-has-no-richer-master' : 'local-data-backup-has-no-richer-email-directory',
      currentCoverage,
      candidates:candidates.length,
    };
  }

  await localDb.transaction(async next => {
    next.records = next.records && typeof next.records === 'object' ? next.records : {};
    next.tombstones = next.tombstones && typeof next.tombstones === 'object' ? next.tombstones : {};
    for (const id of selected.ids) {
      const value = id === emailId && selected.recoveredEmail ? selected.recoveredEmail : selected.records[id];
      next.records[id] = JSON.parse(JSON.stringify(value));
      delete next.tombstones[id];
    }
    return { recovered:selected.ids.length };
  });
  await deltaStore.hydrate();

  const state = await localDb.read();
  const masterRecords = sharedSyncPolicy.masterRecordsFromState(state);
  const finalCoverage = prewipeMasterRecovery.masterCoverage(masterRecords);
  const head = await sharedHub.readMasterHead(root);
  const saved = await sharedHub.publishMaster(root, {
    records:masterRecords,
    inventory:finalCoverage,
    recovery:{
      source:'local-data-backup:' + selected.name,
      recoveredAt:new Date().toISOString(),
      coverage:finalCoverage,
    },
  }, {
    actorId:'local-data-backup-auto-recovery',
    previousRevision:head && head.revision || 0,
  });
  markStartup('SHARED_LOCAL_DATA_BACKUP_RECOVERED', {
    source:selected.name,
    records:selected.ids.length,
    ids:selected.ids,
    coverage:finalCoverage,
  });
  return {
    recovered:true,
    source:selected.name,
    masterRecords:selected.ids.length,
    masterCoverage:finalCoverage,
    ids:selected.ids,
    head:saved && (saved.head || saved),
  };
}

function masterReleaseNote(value) {
  if (value != null && (typeof value !== 'string' || value.length > 2000)) throw Object.assign(new Error('Yayım notu en fazla 2000 karakter olmalıdır.'), {
    code:'MASTER_RELEASE_NOTE_INVALID', statusCode:400, errorEn:'The release note must be a string of at most 2000 characters.',
  });
  return String(value || '').trim();
}
let masterRulePublicationTail = Promise.resolve();
async function publishMasterCheckpoint(actorId = '', { note = '', restoredSnapshot = null } = {}) {
  const publish = async () => {
    if (!moderatorActiveOnThisDevice()) return { published:false, reason:'moderator-only' };
    const actor = userAccess.profileById(actorId || moderatorSessionActor);
    if (!isModeratorProfile(actor) || actor.enabled === false) return { published:false, reason:'moderator-only' };
    const releaseNote = masterReleaseNote(note);
    if (restoredSnapshot && restoredSnapshot.authority !== 'moderator') throw Object.assign(new Error('Yalnız Moderatör kural sürümü geri alınabilir.'), {
      code:'MASTER_RELEASE_AUTHORITY_INVALID', statusCode:403, errorEn:'Only a Moderator rule release can be restored.',
    });
    const settings = await syncSettings.read();
    if (!settings.sharedSyncRoot) return { published:false, reason:'not-configured' };
    const checked = await sharedHub.validate(settings.sharedSyncRoot, { requireWrite:true });
    if (typeof deltaStore.flush === 'function') await deltaStore.flush();
    const state = await localDb.read();
    const scopedRestore = restoredSnapshot && sharedSyncPolicy.scopeCheckpointRecords('master', restoredSnapshot.records || {});
    // Keep current peer documents and monotonic metadata. Merge only rule
    // values from the selected release, using the ordinary local apply policy.
    // Canonical sanitization prevents private connection state entering a release.
    const restoredRecords = scopedRestore && { ...state.records };
    if (scopedRestore) for (const [id, record] of Object.entries(scopedRestore)) {
      if (!sharedSyncPolicy.peerChannelAllows(id)) restoredRecords[id] = sharedSyncPolicy.mergeCheckpointRecord(state.records[id], record);
    }
    const records = sharedSyncPolicy.masterRecordsFromState(scopedRestore ? { records:restoredRecords } : state);
    const head = await sharedHub.readMasterHead(checked.root);
    const guard = restoredSnapshot ? { safe:true, missing:[] } : head ? await guardCheckpointPublish('master', checked.root, state, records) : { safe:true, missing:[] };
    if (!guard.safe && !guard.missing.length && !guard.moderatorAuthority) guard.safe = true;
    if (!guard.safe) {
      markStartup('SHARED_CHECKPOINT_PUBLISH_PROTECTED', { area:'master', missing:guard.missing.length, stale:guard.stale.length, localRecords:Object.keys(records).length, remoteRecords:guard.remoteRecords });
      return { published:false, protected:true, reason:'local-master-incomplete', head, hub:checked.manifest, records:Object.keys(records).length, missingRecords:guard.missing.slice(0,50), staleRecords:guard.stale.slice(0,50) };
    }
    // The guard already read the current checkpoint; reuse it (same call, same head).
    const previous = !head ? null : Object.hasOwn(guard, 'remote') ? guard.remote : await sharedHub.readMaster(checked.root, null);
    const beforeRecords = previous ? sharedSyncPolicy.scopeCheckpointRecords('master', checkpointRecords(previous)) : {};
    // Release metadata only. Evaluated by publishMaster solely when a new
    // revision is created; an unchanged publish no longer diffs every entity.
    const changedEntities = () => changedMasterEntities(records, beforeRecords, [...new Set([...Object.keys(records), ...Object.keys(beforeRecords)])]);
    const saved = await sharedHub.publishMaster(checked.root, {
      ...(restoredSnapshot || {}), records, inventory:prewipeMasterRecovery.masterCoverage(records), authority:'moderator',
    }, { actorId:actor.id, previousRevision:head && head.revision || 0, note:releaseNote, forceRevision:Boolean(restoredSnapshot) || Boolean(releaseNote), changedEntities });
    let applied = null;
    if (restoredSnapshot) {
      // Publish first. Then apply the exact newly archived checkpoint through the
      // ordinary merge/hydrate pipeline, even if another head appears meanwhile.
      const archived = await masterReleases.readRelease(checked.root, saved.revision);
      applied = await applyModeratorMasterCheckpoint({ head:saved, envelope:archived.checkpoint }, checked.manifest.hubId, { notify:false });
    } else if (saved && saved.revision) {
      await rememberModeratorMasterRevision(checked.manifest.hubId, saved.revision, saved.release).catch(()=>{});
    }
    return { published:true, unchanged:saved && saved.unchanged === true, head:saved, release:saved.release || null,
      hub:checked.manifest, records:Object.keys(records).length, ...(applied ? { applied } : {}) };
  };
  const next = masterRulePublicationTail.then(publish, publish);
  masterRulePublicationTail = next.catch(()=>{});
  return next;
}
/* MODERATÖR KURALLARININ ALINMASI (v20261009).
   Çalışma kuralları (bağlantılar, kur, endeksmatik, yol süreleri, DTR/Non-DTR,
   fiyat kuralları) eşler arası delta kanalından geçmez. Moderatör yayımlar →
   ortak klasöre Master checkpoint olarak gider → her Buyer Log yeni yayımı
   yerel kopyasına birleştirir ve yerelden çalışmaya devam eder. Moderatör
   kuralı yereldeki değeri koşulsuz değiştirir: "hangisini tutayım" sorusu
   (çakışma) üretilmez. Cihaza özel alanlar (kaynak klasörleri, son çalıştırma,
   gizli alanlar) mergeCheckpointRecord ile korunur. Hangi yayımın uygulandığı
   bootstrap işaretinden AYRI tutulur: bootstrap işareti uygulamadan da ilerler. */
const MODERATOR_MASTER_STATE_FILE = path.join(LOCAL_DATA_ROOT, 'moderator-master-state.json');
/* Yayım bildirimi/geçmişi için okuma anı özeti: görünen ad + TR/EN alan etiketi.
   İmzalı arşiv metadatası değişmez (bkz. lib/master-release-summary.js). */
function describeMasterRelease(release) {
  return require('./lib/master-release-summary').describeRelease(release || null, id => {
    const profile = id ? userAccess.profileById(id) : null;
    return profile && profile.displayName || '';
  });
}
function readModeratorMasterState() {
  try { const value = JSON.parse(fs.readFileSync(MODERATOR_MASTER_STATE_FILE, 'utf8')); return value && typeof value === 'object' ? value : {}; }
  catch (_) { return {}; }
}
let syncHealthActor = null;
async function currentSyncHealth(status) {
  const state = await localDb.read();
  return syncHealth.buildHealthReport({ state, status: { ...status, rejectedOwnerDeltas,
    pendingUpload:(state.journal || []).filter(item => !item.uploaded && !item.localOnly && sharedHubDeltaFilter('outgoing')([item]).length).length,
    openConflicts: (state.conflicts || []).filter(item => !item.resolved).length },
    deviceId: localDb.getDeviceId(), userId: syncHealthActor && syncHealthActor.id || '',
    displayName: syncHealthActor && syncHealthActor.displayName || '', appVersion: APP_VERSION,
    masterRevisionApplied: Number(readModeratorMasterState().revision) || 0 });
}
/* OneDrive aktarım bekçisi (sync-transport-guard.js): her başarılı sync
   sonunda küçük bir aktarım işareti yazar ve eşlerin işaretlerinden "yayınım
   ulaşmadı / eşin yayını bana ulaşmadı" kanıtı üretir. Yalnız ölçer; sonuç
   sync durumuyla canlı yayılır. Hatası sync'i veya sağlık raporunu etkilemez. */
let syncTransportGuard = null, syncTransportAssessment = null;
const oneDriveControl = createOneDriveControl();
const canSeeSyncStatus = entry => {
  try {
    const profile = entry && entry.req ? userAccess.sessionProfile(entry.req) : null;
    return Boolean(profile && userAccess.hasArea(profile, 'source'));
  } catch (_) { return false; }
};
async function updateSyncTransport(status, head) {
  syncTransportGuard = syncTransportGuard || createSyncTransportGuard({ localDataRoot:LOCAL_DATA_ROOT, withTimeout:syncNetworkTimeout, writeJson:writeValidatedJson });
  const previousKey = syncTransportAssessment ? syncTransportAssessment.key : '';
  syncTransportAssessment = await syncTransportGuard.afterSync({ syncRoot:path.join(status.sharedSyncRoot, 'BUYER_LOG_SYNC'),
    deviceId:localDb.getDeviceId(), state:await localDb.read(), head, lastSyncAt:status.lastSync || status.lastSyncAt || null });
  if (syncTransportAssessment && (syncTransportAssessment.alert || previousKey)) {
    markStartup('SYNC_TRANSPORT_ASSESSED', { alert:syncTransportAssessment.alert, outbound:syncTransportAssessment.outbound.status, inbound:syncTransportAssessment.inbound.status, peers:syncTransportAssessment.peerCount });
  }
  liveEvents.notifySyncStatus(await currentSyncStatus(), canSeeSyncStatus);
}
/* Eş son 30 günde başarılı sync yaptı mı (sağlık raporu, her sync'te yazılır)? Okunamayan rapor etkin
   sayılır (temkinli: geri doldurma bekler); rapor yoksa eş hiç sağlık yazmamış eski/emekli kurulumdur. */
const SHARED_PEER_ACTIVE_MS = 30 * 24 * 60 * 60 * 1000;
function sharedPeerRecentlyActive(status) {
  return async deviceId => {
    const file = path.join(status.sharedSyncRoot, 'BUYER_LOG_SYNC', 'health', `${encodeURIComponent(deviceId)}.json`);
    try { const stat = await syncNetworkTimeout(() => fs.promises.stat(file), 15000, 'Peer health'); return Date.now() - stat.mtimeMs < SHARED_PEER_ACTIVE_MS; }
    catch (error) { return !(error && error.code === 'ENOENT'); }
  };
}
async function publishSyncHealth(status) {
  if (!status.sharedSyncRoot) return;
  // The existing completion listener starts this same single-flight task.
  // Hash after master application and conflict retirement have completed.
  await afterSharedSyncCompleted();
  // Paylaşım öncesi eksik adet işaretleri: tüm etkin eşler alanı ilan edince bir kez yeniden yayımlanır
  // (cp-shortage-backfill.js); olaylar bir sonraki sync'te yüklenir. Hatası sağlık raporunu düşürmez.
  try {
    const backfill = await cpShortageBackfill.runShortageBackfill({ localDb, status, ownerOf:(id, userId) => userAccess.sharedOwnerOf(id, userId), isActive:sharedPeerRecentlyActive(status) });
    if (backfill.ran) markStartup('CP_SHORTAGE_BACKFILL', { republished:backfill.republished, ownerSkipped:backfill.ownerSkipped });
  } catch (error) { if (error && error.code !== 'SHORTAGE_BACKFILL_STALE') logRuntimeFailure('cpShortageBackfill', error); }
  const headFile = path.join(status.sharedSyncRoot, 'BUYER_LOG_SYNC', 'changes', encodeURIComponent(localDb.getDeviceId()), '_head.json');
  const head = await fs.promises.readFile(headFile, 'utf8').then(JSON.parse).catch(() => null);
  if (head) status = { ...status, latestPublishedSeq:Number(head.latestSequence) || 0 };
  try { await updateSyncTransport(status, head); } catch (error) { logRuntimeFailure('syncTransport', error); }
  const report = await currentSyncHealth(status);
  const file = path.join(status.sharedSyncRoot, 'BUYER_LOG_SYNC', 'health', `${encodeURIComponent(report.deviceId)}.json`);
  await writeValidatedJson(file, report);
}
async function readSyncHealthReports() {
  const settings = await syncSettings.read(), reports = [];
  if (!settings.sharedSyncRoot) return reports;
  const root = path.join(settings.sharedSyncRoot, 'BUYER_LOG_SYNC');
  const readBounded = async file => {
    // OneDrive reparse point bağlantı görünebilir; yalnız normal dosyaya çözülürse okunur.
    let st = await fs.promises.lstat(file);
    if (st.isSymbolicLink()) st = await fs.promises.stat(file);
    if (!st.isFile() || st.size > 1024 * 1024) throw new Error('SYNC_HEALTH_FILE_INVALID');
    const raw = await fs.promises.readFile(file, 'utf8');
    if (Buffer.byteLength(raw) > 1024 * 1024) throw new Error('SYNC_HEALTH_FILE_TOO_LARGE');
    return JSON.parse(raw);
  };
  const healthRoot = path.join(root, 'health');
  const files = await fs.promises.readdir(healthRoot, { withFileTypes:true }).catch(error => {
    if (error.code === 'ENOENT') return []; throw error;
  });
  for (const entry of await hubDirent.hubFiles(healthRoot, files.filter(item => item.name.endsWith('.json')))) {
    try {
      const report = await readBounded(path.join(healthRoot, entry.name));
      if (report.schemaVersion === 1 && typeof report.deviceId === 'string' &&
          entry.name === `${encodeURIComponent(report.deviceId)}.json`) reports.push(report);
    } catch (error) { logRuntimeFailure('syncHealth:read', error); }
  }
  const seen = new Set(reports.map(report => report.deviceId));
  const changes = path.join(root, 'changes');
  const devices = await fs.promises.readdir(changes, { withFileTypes:true }).catch(error => {
    if (error.code === 'ENOENT') return []; throw error;
  });
  for (const entry of await hubDirent.hubDirectories(changes, devices)) {
    let deviceId; try { deviceId = decodeURIComponent(entry.name); } catch (_) { continue; }
    if (seen.has(deviceId)) continue;
    const head = await readBounded(path.join(changes, entry.name, '_head.json')).catch(() => ({}));
    reports.push({ deviceId, installation:head.installation || '', updatedAt:head.updatedAt || null, oldVersion:true });
  }
  return reports;
}
async function rememberModeratorMasterRevision(hubId, revision, release = null) {
  const current = readModeratorMasterState(), sameHub = String(current.hubId || '') === String(hubId || '');
  const incoming = Math.max(0, Number(revision) || 0);
  const next = sameHub ? Math.max(Number(current.revision) || 0, incoming) : incoming;
  const previous = Number(current.revision) || 0;
  const nextRelease = incoming === next && release && Number(release.version) === next ? release
    : sameHub && previous === next ? current.release || null : null;
  atomicWriteJson(MODERATOR_MASTER_STATE_FILE, { hubId:String(hubId || ''), revision:next, release:nextRelease, updatedAt:new Date().toISOString() });
  return next;
}
async function pullModeratorMasterIfNewer() {
  // Hold the same queue through read, apply and marker persistence. A delayed
  // ordinary pull cannot overwrite a later explicit restore/publication.
  const pull = async () => {
    // Bu cihazda yayımlanmayı bekleyen Moderatör düzenlemesi varken uzak kural
    // uygulanmaz; aksi hâlde yayımdan hemen önce yerel düzenleme ezilirdi.
    if (masterCheckpointPending || masterCheckpointTimer || masterCheckpointInFlight) return { applied:0, reason:'local-publish-pending' };
    const settings = await syncSettings.read();
    if (!settings.sharedSyncRoot) return { applied:0, reason:'not-configured' };
    const localState = sharedHub.readLocalState();
    if (!localState || localState.completed !== true || !localState.hubId) return { applied:0, reason:'hub-not-bootstrapped' };
    const head = await sharedHub.readMasterHead(settings.sharedSyncRoot);
    const marker = readModeratorMasterState();
    const appliedRevision = String(marker.hubId || '') === String(localState.hubId) ? Number(marker.revision) || 0 : 0;
    if (!head || Number(head.revision) <= appliedRevision) return { applied:0, unchanged:true };
    const remote = await sharedHub.readMaster(settings.sharedSyncRoot, null);
    if (!remote || remote.unchanged || !remote.head) return { applied:0, unchanged:true };
    // Otoritesiz checkpoint (eski sürüm ya da açılış onarımı) kural dağıtmaz.
    // İşlenmiş sayılır: aynı revizyon her sync'te yeniden indirilmez.
    if (!masterCheckpointHasModeratorAuthority(remote)) {
      await rememberModeratorMasterRevision(localState.hubId, remote.head.revision);
      return { applied:0, reason:'not-moderator-checkpoint', revision:remote.head.revision };
    }
    return applyModeratorMasterCheckpoint(remote, localState.hubId);
  };
  const next = masterRulePublicationTail.then(pull, pull);
  masterRulePublicationTail = next.catch(()=>{});
  return next;
}
async function applyModeratorMasterCheckpoint(remote, hubId, { notify = true } = {}) {
  const marker = readModeratorMasterState();
  if (String(marker.hubId || '') === String(hubId || '') && Number(remote && remote.head && remote.head.revision) <= Number(marker.revision || 0)) return { applied:0, unchanged:true };
  if (!masterCheckpointHasModeratorAuthority(remote)) throw Object.assign(new Error('Moderatör kural otoritesi doğrulanamadı.'), { code:'MASTER_RELEASE_AUTHORITY_INVALID', statusCode:403 });
  const remoteRecords = sharedSyncPolicy.scopeCheckpointRecords('master', checkpointRecords(remote));
  // E-posta rehberi kullanıcılar arası paylaşılır ve kimlikle birleşir; bütün
  // olarak Moderatör kopyasıyla değiştirilmez.
  const ids = Object.keys(remoteRecords).filter(id => !sharedSyncPolicy.peerChannelAllows(id));
  const before = await localDb.read();
  const changedEntities = await changedMasterEntities(remoteRecords, sharedSyncPolicy.masterRecordsFromState(before), ids);
  const at = new Date().toISOString();
  const result = await localDb.transaction(async next => {
    localDb.mergeCheckpointClockState(next, Object.fromEntries(ids.map(id => [id, remoteRecords[id]])));
    next.records = next.records && typeof next.records === 'object' ? next.records : {};
    next.tombstones = next.tombstones && typeof next.tombstones === 'object' ? next.tombstones : {};
    const touched = new Set(ids);
    for (const id of ids) {
      next.records[id] = { ...sharedSyncPolicy.mergeCheckpointRecord(next.records[id], remoteRecords[id]), _deleted:false };
      next.revision = Math.max(Number(next.revision) || 0, sharedSyncPolicy.checkpointRecordRevision(remoteRecords[id]));
      delete next.tombstones[id];
    }
    next.causalKnowledge = sharedSyncPolicy.mergeKnowledge(next.causalKnowledge, sharedSyncPolicy.checkpointWriterKnowledge(Object.fromEntries(ids.map(id => [id, remoteRecords[id]]))));
    let closed = 0;
    for (const conflict of Array.isArray(next.conflicts) ? next.conflicts : []) {
      if (!conflict || conflict.resolved || !touched.has(String(conflict.id || ''))) continue;
      conflict.resolved = true; conflict.resolvedAt = at; conflict.resolution = 'moderator-master';
      delete conflict.current; delete conflict.incoming; conflict.valuesPruned = true;
      closed += 1;
    }
    return { applied:ids.length, closedConflicts:closed };
  });
  await deltaStore.hydrate();
  await rememberModeratorMasterRevision(hubId, remote.head.revision, remote.envelope && remote.envelope.payload && remote.envelope.payload.release);
  if (changedEntities.length) announceRecoveredMasterEntities(changedEntities);
  if (notify) liveEvents.notifyChange('master-rules', null, { revision:remote.head.revision, hubId });
  markStartup('MODERATOR_MASTER_APPLIED', { revision:remote.head.revision, records:result.applied, closedConflicts:result.closedConflicts, entities:changedEntities });
  return { ...result, revision:remote.head.revision, entities:changedEntities };
}
/* Kapsam dışına alınan kayıt/alan için açık kalmış eski çakışmalar kapatılır.
   Yerel değer olduğu gibi kalır (Moderatör kuralları ayrıca yukarıdaki yayım
   yoluyla gelir); kullanıcıya artık anlamı olmayan bir seçim sorulmaz. */
async function retireOutOfScopeSyncConflicts() {
  const state = await localDb.read();
  const stale = (Array.isArray(state.conflicts) ? state.conflicts : []).filter(item => item && !item.resolved && !sharedSyncPolicy.conflictInPeerScope(item));
  if (!stale.length) return 0;
  const at = new Date().toISOString();
  const closed = await localDb.transaction(async next => {
    let count = 0;
    for (const conflict of Array.isArray(next.conflicts) ? next.conflicts : []) {
      if (!conflict || conflict.resolved || sharedSyncPolicy.conflictInPeerScope(conflict)) continue;
      conflict.resolved = true; conflict.resolvedAt = at; conflict.resolution = 'scope-retired';
      delete conflict.current; delete conflict.incoming; conflict.valuesPruned = true;
      count += 1;
    }
    return count;
  });
  if (closed) markStartup('SYNC_CONFLICTS_SCOPE_RETIRED', { closed });
  return closed;
}
let afterSharedSyncInFlight = null;
/* Senkron sonrası: uzaktan cp-order değişikliği uygulandıysa açık ekranlara
   HAFİF yeniden yükleme sinyali (kaynak sorgusu/kilit yok) ve SSE kopuksa
   devreye giren revizyon yoklamasına bildirim. Projeksiyon anahtarı sayaçla
   zaten değişmiştir; yeniden yükleme güncel overlay ile çizilir. */
let announcedRemoteCpRevision = null;
function announceRemoteCpChanges() {
  const revision = cpSharedStore.remoteRevision();
  if (announcedRemoteCpRevision == null) { announcedRemoteCpRevision = revision; return false; }
  if (revision <= announcedRemoteCpRevision) return false;
  announcedRemoteCpRevision = revision;
  liveEvents.notifyChange('orders', null, { source:'shared-hub-sync' });
  void sharedRevisionStore.update('cpOverrides', { actorId:'shared-hub-sync' }).catch(error => logRuntimeFailure('sharedRevision', error));
  return true;
}
function afterSharedSyncCompleted() {
  if (afterSharedSyncInFlight) return afterSharedSyncInFlight;
  afterSharedSyncInFlight = (async () => {
    await localDb.retireOwnerConflicts().catch(error => logRuntimeFailure('retireOwnerConflicts', error));
    await retireOutOfScopeSyncConflicts().catch(error => logRuntimeFailure('retireSyncConflicts', error));
    const master=await pullModeratorMasterIfNewer();
    const previousFabricState=fabricCards.sharedFingerprint();
    await deltaStore.hydrate();
    announceRemoteCpChanges();
    const fabricSeed=await fabricCards.seedSharedCards();
    const fabricOutbox=await fabricCards.flushOutbox();
    // mirror()/seedMissing() update deltaStore memory; a second full hydrate would
    // reread every record and add avoidable cost to each shared-sync completion.
    if(previousFabricState!==fabricCards.sharedFingerprint() || fabricSeed.seeded || fabricOutbox.published)
      liveEvents.notifyChange('fabric-cards',null,{source:'shared-hub-sync'});
    await licenseCardSync.flushOutbox();
    const licenseChanges=await licenseCardSync.reconcile();
    if(licenseChanges.profilesChanged||licenseChanges.rulesChanged)announceRecoveredMasterEntities(['licenseCards',...(licenseChanges.rulesChanged?['pricingRules']:[])]);
    return master;
  })().finally(() => { afterSharedSyncInFlight = null; });
  return afterSharedSyncInFlight;
}
let masterCheckpointTimer = null;
let masterCheckpointPending = false;
let masterCheckpointActor = '';
let masterCheckpointInFlight = false;
function scheduleMasterCheckpointPublish(actorId = '', delayMs = 1500) {
  masterCheckpointPending = true;
  if (actorId) masterCheckpointActor = String(actorId).slice(0,160);
  if (masterCheckpointTimer) return;
  masterCheckpointTimer = setTimeout(async () => {
    masterCheckpointTimer = null;
    if (!masterCheckpointPending) return;
    masterCheckpointPending = false;
    const actor = masterCheckpointActor; masterCheckpointActor = '';
    masterCheckpointInFlight = true;
    try {
      if (typeof deltaStore.flush === 'function') await deltaStore.flush();
      await syncSettings.syncOnce().catch(()=>null);
      await deltaStore.hydrate();
      await publishMasterCheckpoint(actor);
    } catch (error) {
      if (error && error.code === 'MASTER_REVISION_CONFLICT') {
        try {
          if (typeof deltaStore.flush === 'function') await deltaStore.flush();
          await syncSettings.syncOnce().catch(()=>null);
          await deltaStore.hydrate();
          await publishMasterCheckpoint(actor);
          return;
        } catch (retryError) { error = retryError; }
      }
      masterCheckpointPending = true;
      logRuntimeFailure('masterCheckpointBackground', error);
      if (!masterCheckpointTimer) {
        masterCheckpointTimer = setTimeout(() => { masterCheckpointTimer = null; scheduleMasterCheckpointPublish('', 250); }, 30000);
        masterCheckpointTimer.unref?.();
      }
    } finally { masterCheckpointInFlight = false; }
  }, Math.max(250, Number(delayMs)||1500));
  masterCheckpointTimer.unref?.();
}
async function readSharedSyncHeads(root) {
  const changesRoot=path.join(root,'BUYER_LOG_SYNC','changes'),out={};
  let entries=[];try{entries=await fs.promises.readdir(changesRoot,{withFileTypes:true});}catch(_){return out;}
  for(const entry of await hubDirent.hubDirectories(changesRoot,entries.slice(0,500))){
    let deviceId='';try{deviceId=decodeURIComponent(entry.name);}catch(_){deviceId=entry.name;}
    try{
      const head=JSON.parse(await fs.promises.readFile(path.join(changesRoot,entry.name,'_head.json'),'utf8'));
      const seq=Math.max(0,Number(head&&head.latestSequence)||0);if(deviceId&&seq)out[deviceId]=seq;
    }catch(_){}
  }
  return out;
}
async function publishBusinessCheckpoint(actorId='') {
  if (!moderatorActiveOnThisDevice()) return { published:false, reason:'moderator-only' };
  const settings=await syncSettings.read();
  if(!settings.sharedSyncRoot)return {published:false,reason:'not-configured'};
  const checked=await sharedHub.validate(settings.sharedSyncRoot,{requireWrite:true});
  const state=await localDb.read(),records=sharedSyncPolicy.businessRecordsFromState(state),syncHeads=await readSharedSyncHeads(checked.root);
  const head=await sharedHub.readBusinessHead(checked.root);
  const guard=head?await guardCheckpointPublish('business',checked.root,state,records):{safe:true,missing:[]};
  if(!guard.safe){
    markStartup('SHARED_CHECKPOINT_PUBLISH_PROTECTED',{area:'business',missing:guard.missing.length,stale:guard.stale.length,localRecords:Object.keys(records).length,remoteRecords:guard.remoteRecords});
    return {published:false,protected:true,reason:'local-business-incomplete',head,hub:checked.manifest,records:Object.keys(records).length,syncHeads:Object.keys(syncHeads).length,missingRecords:guard.missing.slice(0,50),staleRecords:guard.stale.slice(0,50)};
  }
  const saved=await sharedHub.publishBusiness(checked.root,{records,syncHeads},{actorId,previousRevision:head&&head.revision||0});
  return {published:true,unchanged:saved&&saved.unchanged===true,head:saved,hub:checked.manifest,records:Object.keys(records).length,syncHeads:Object.keys(syncHeads).length};
}
/* İş checkpoint'i yeni kurulumlar için bir hızlandırıcıdır. Her cihaz her
   sync'ten sonra yayımlarsa 200 yazar aynı current.json için yarışır. Moderatör
   oturumu olan cihaz yayımlar. Moderatör yoksa checkpoint eskir;
   deltalar yapılandırılmış saklama süresi boyunca korunur. */
let businessCheckpointTimer=null;
function scheduleBusinessCheckpointPublish(actorId='',delayMs=5000){
  if(!moderatorActiveOnThisDevice() || businessCheckpointTimer)return;
  businessCheckpointTimer=setTimeout(async()=>{
    businessCheckpointTimer=null;
    try{await publishBusinessCheckpoint(actorId);}catch(error){logRuntimeFailure('businessCheckpointBackground',error);}
  },Math.max(1000,Number(delayMs)||5000));
  businessCheckpointTimer.unref?.();
}
async function hydrateBusinessCheckpointIfNeeded(){
  const settings=await syncSettings.read();if(!settings.sharedSyncRoot)return {applied:0,reason:'not-configured'};
  const checked=await sharedHub.validate(settings.sharedSyncRoot,{requireWrite:false});
  const localState=sharedHub.readLocalState();if(!localState||localState.hubId!==checked.manifest.hubId)return {applied:0,reason:'hub-not-bootstrapped'};
  const head=await sharedHub.readBusinessHead(checked.root);if(!head)return {applied:0,reason:'not-initialized'};
  if((Number(localState.businessRevision)||0)===head.revision)return {applied:0,unchanged:true,head};
  if((await localDb.pendingCount())>0)return {applied:0,deferred:true,reason:'pending-local-changes'};
  const snapshot=await sharedHub.readBusiness(checked.root,Number(localState.businessRevision)||0);
  if(!snapshot||snapshot.unchanged)return {applied:0,unchanged:true,head:snapshot&&snapshot.head||head};
  const payload=snapshot.envelope&&snapshot.envelope.payload||{},syncHeads=payload.syncHeads&&typeof payload.syncHeads==='object'?payload.syncHeads:{};

  // A checkpoint is a recovery accelerator, not permission to roll local
  // business state backwards. syncOnce() has already applied field deltas
  // before this point, so a freshly deleted note can legitimately be newer
  // than the last published checkpoint. Recover only records that are absent
  // locally or whose checkpoint clock is actually newer. Never delete local
  // business records merely because an older snapshot does not contain them.
  const before=await localDb.read();
  const repair=await applyMissingCheckpointRecords('business',checked.root,checked.manifest,before,snapshot);
  // Checkpoint'ler yalnız ileri gider; hiçbiri ilerlemiyorsa tam anlık görüntü
  // yazan transaction açılmaz (büyük DB'de saniyeler süren boş yazım).
  const latest=await localDb.read(),known=latest.syncCheckpoints||{};
  const headsAdvance=Object.entries(syncHeads).some(([deviceId,seq])=>(Number(seq)||0)>(Number(known[deviceId])||0));
  if(headsAdvance)await localDb.transaction(async next=>{
    next.syncCheckpoints=next.syncCheckpoints&&typeof next.syncCheckpoints==='object'?next.syncCheckpoints:{};
    for(const [deviceId,seq] of Object.entries(syncHeads))next.syncCheckpoints[deviceId]=Math.max(Number(next.syncCheckpoints[deviceId])||0,Number(seq)||0);
    return {syncHeads:Object.keys(syncHeads).length};
  });
  await sharedHub.markBootstrap({root:checked.root,hubId:checked.manifest.hubId,masterRevision:localState.masterRevision||0,businessRevision:snapshot.head.revision,iamRevision:localState.iamRevision||0,completed:true});
  if(repair.applied){try{liveEvents.notifyChange('collection-workspaces',null);liveEvents.notifyChange('orders',null);liveEvents.notifyChange('overrides',null);}catch(_){}}
  return {applied:repair.applied||0,removed:0,head:snapshot.head,recoveredFrom:snapshot.recoveredFrom||null};
}
async function applyMasterCheckpoint(root, hub, localState) {
  const currentRevision = localState && localState.hubId === hub.hubId ? Number(localState.masterRevision) || 0 : 0;
  const result = await sharedHub.readMaster(root, currentRevision);
  if (!result) throw Object.assign(new Error('Shared Hub Master Data checkpoint bulunamadı.'), { code:'MASTER_NOT_INITIALIZED', statusCode:409 });
  if (result.unchanged) return { applied:0, head:result.head };
  const records = result.envelope && result.envelope.payload && result.envelope.payload.records || {};
  const sourceDeviceId = `shared-hub-master-${hub.hubId}`;
  const events = Object.entries(records).map(([id, record], index) => ({
    id, entityType:String(id).split(':')[0] || 'store', patch:plainRecordPatch(record),
    revision:Math.max(1, Number(result.head.revision) || 1), baseRevision:0,
    deviceId:sourceDeviceId, localSequence:index + 1,
    eventId:`master:${hub.hubId}:${result.head.revision}:${crypto.createHash('sha256').update(id).digest('hex').slice(0,20)}`,
    origin:'shared-master-bootstrap',
  }));
  const applied = await localDb.applyDeltas(events);
  await deltaStore.hydrate();
  if (Object.prototype.hasOwnProperty.call(records, 'merch-calendar:current')) applySharedMerchCalendar();
  return { applied:applied.applied, conflicts:applied.conflicts.length, head:result.head };
}
// Paylaşım öncesi notların toplu yayım durumu (bkz. schedulePreShareNotesPublish).
// Kullanıcı → sonraki tarama zamanı. Yetkisiz kalan satır varsa (ASAS yetki görüntüsü henüz yüklenmemiş
// olabilir) seyrek yeniden taranır; hepsi yayımlandıysa yeniden tohumlamaya kadar taranmaz.
const preShareNotesPublished = new Map();
const PRE_SHARE_NOTES_RETRY_MS = 15 * 60 * 1000;
let preShareNotesRun = null, cpSeedSettled = false;
async function activateSharedHubRuntime({ migrateCollection = true, actorId = '' } = {}) {
  cpSeedSettled = false;
  deltaStore.setMode('delta');
  await deltaStore.hydrate();
  // Existing CP maps are split once into row-level shared records. The legacy
  // overrides projection remains in place for renderer/business compatibility.
  const cpSeed = await cpSharedStore.seedFromOverrides(loadOverrides(), { actor: { id: actorId } });
  if (cpSeed && cpSeed.seeded) markStartup('CP_SHARED_SEEDED', { rows: cpSeed.seeded });
  // Tohumlanan eski notlar da toplu yayıma girsin: yayım bu noktadan sonra (yeniden) taranır.
  cpSeedSettled = true; preShareNotesPublished.clear();
  if (migrateCollection) {
    // Shared Hub is a TRANSPORT for Collection owner workspaces, not a new
    // owner. Permissions/replication remain owner-scoped; the historical
    // shared-collection file is retained only as recovery evidence.
    markStartup('COLLECTION_OWNER_REPLICATION_READY', { mode:'owner-scoped', actorId:String(actorId || '') });
  }
}
async function bootstrapSharedHub({ force = false } = {}) {
  if (sharedHubBootstrapInFlight && !force) return sharedHubBootstrapInFlight;
  const gateThisRun = force || !sharedHubStartupSettled;
  if (gateThisRun) {
    sharedHubStartupSettled = false;
    sharedHubBootstrapProgress = {
      configured:false, validated:false, loginAllowed:userAccess.canLoginLocally(), moderatorLoginAllowed:userAccess.canLoginLocally(), bootstrapRequired:!userAccess.hasLocalLoginSnapshot(),
      setupRecommended:false, status:'syncing', offline:false, phase:'hub',
      message:'Buyer Log hazırlanıyor…',
      steps:{
        hub:{ status:'active', label:'Shared Hub' },
        users:{ status:'pending', label:'Kullanıcılar ve yetkiler' },
        master:{ status:'pending', label:'Sistem ayarları' },
        business:{ status:'pending', label:'Ortak iş verileri' },
        collections:{ status:'pending', label:'Koleksiyonlar' },
      },
    };
  }
  sharedHubBootstrapInFlight = (async () => {
    const settings = await syncSettings.read();
    const hadLocalLoginSnapshot = userAccess.hasLocalLoginSnapshot();
    let localLoginAllowed = userAccess.canLoginLocally();
    const localState = sharedHub.readLocalState();

    if (!settings.sharedSyncRoot) {
      const result = {
        configured:false,
        loginAllowed:localLoginAllowed,
        moderatorLoginAllowed:localLoginAllowed,
        bootstrapRequired:!hadLocalLoginSnapshot,
        setupRecommended:true,
        status:'not-configured',
        offline:false,
        phase:'hub',
        message:localLoginAllowed
          ? 'Shared Hub henüz ayarlanmadı. Mevcut yerel hesapla giriş yapılabilir.'
          : 'İlk kullanım için Buyer Log Shared Hub klasörünü seçin.',
      };
      sharedHubStartupSettled = true;
      setBootstrapProgress(result);
      setBootstrapStep('hub', { status:'waiting', detail:'Klasör seçimi bekleniyor' });
      return bootstrapStatusSnapshot();
    }

    // Only a configured Shared Hub needs the legacy→delta seed pass as a
    // bootstrap prerequisite. Local-only/test sessions keep the existing fast
    // login path and let maintenance remain background work.
    await ensureLocalDbMaintenanceReady();

    try {
      setBootstrapProgress({ configured:true, status:'syncing', phase:'hub', loginAllowed:localLoginAllowed, moderatorLoginAllowed:localLoginAllowed, bootstrapRequired:!hadLocalLoginSnapshot, message:'Shared Hub doğrulanıyor… · Girişe engel değil' });
      const checked = await sharedHub.validate(settings.sharedSyncRoot, { requireWrite:false });
      setBootstrapProgress({ validated:true, hub:{ hubId:checked.manifest.hubId, schemaVersion:checked.manifest.schemaVersion } });
      setBootstrapStep('hub', { status:'done', detail:'Bağlandı' });

      setBootstrapProgress({ phase:'users', message:'Kullanıcılar ve yetkiler eşitleniyor…' });
      setBootstrapStep('users', { status:'active' });
      userAccess.enableCentralIam();
      const sameCompletedHub = localState && localState.completed === true && localState.hubId === checked.manifest.hubId;
      // Older bootstraps could mark this Hub completed while still using only
      // the local Moderator. Completion metadata is not an IAM cache: retry the
      // guarded placeholder replacement on every bootstrap. Central IAM itself
      // still protects real multi-user directories and verified revision floors.
      const iam = await userAccess.refreshIam({ allowBootstrapPlaceholderReplace:true, timeoutMs:30000 });
      const iamHealth = userAccess.centralIamHealth();
      localLoginAllowed = userAccess.canLoginLocally();
      // Local sign-in availability is independent of directory synchronization.
      // A cached or personal account may still log in, but must never turn a
      // failed IAM download into "users synchronized" / a completed bootstrap.
      if (!iam) {
        const code = iamHealth.lastError || 'IAM_BOOTSTRAP_FAILED';
        if (userAccess.usingPersonalLoginFallback()) {
          markStartup('IAM_PERSONAL_LOGIN_FALLBACK', { code, profiles:userAccess.allPublicProfiles().length });
          setBootstrapStep('users', { status:'error', personalFallback:true, code, detail:['Kişisel yerel giriş', iamHealth.lastError || 'IAM_OFFLINE', iamHealth.lastErrorDetail].filter(Boolean).join(' · ') });
        } else {
          setBootstrapStep('users', { status:'error', code, detail:[code, iamHealth.lastErrorDetail].filter(Boolean).join(' · ') });
        }
        throw Object.assign(new Error('Kullanıcı verileri Shared Hub’dan alınamadı.'), { code, statusCode:503 });
      }
      const profiles = userAccess.allPublicProfiles();
      const activeProfiles = profiles.filter(profile => profile && profile.enabled !== false);
      if (!profiles.length || !activeProfiles.length) {
        setBootstrapStep('users', { status:'error', code:'IAM_DIRECTORY_EMPTY', detail:'IAM_DIRECTORY_EMPTY' });
        throw Object.assign(new Error('Kullanıcı dizini boş görünüyor; giriş için geçerli kullanıcı verisi kurtarılamadı.'), { code:'IAM_DIRECTORY_EMPTY', statusCode:503 });
      }
      // 'stale': the newest IAM revision is still unreadable here (e.g. OneDrive
      // has not finished downloading it); the newest valid one is in use.
      const staleIam = iamHealth.status === 'stale' ? ` · rev ${iamHealth.localRevision}/${iamHealth.remoteRevision} · ${[iamHealth.lastError, iamHealth.lastErrorDetail].filter(Boolean).join(' ')}` : '';
      setBootstrapStep('users', { status:'done', current:profiles.length, total:profiles.length, detail:`${profiles.length} kullanıcı · ${activeProfiles.length} aktif${staleIam}` });

      setBootstrapProgress({ phase:'master', message:'Sistem ayarları eşitleniyor…' });
      setBootstrapStep('master', { status:'active' });
      let master = { applied:0, head:null };
      const firstHubBootstrap = !sameCompletedHub;
      if (firstHubBootstrap) {
        const pendingBeforeBootstrap = await localDb.pendingCount();
        if (pendingBeforeBootstrap > 0) {
          // A verified same-Hub pre-wipe recovery is a special clean-install
          // case: local pending events must be PRESERVED and synced, not used to
          // lock the user out forever before the recovery code can even run.
          // Without recovery evidence the original fail-closed guard remains.
          const recoveryCandidate = await findVerifiedPrewipeRecovery(checked.root, checked.manifest);
          if (!recoveryCandidate) {
            throw Object.assign(new Error('İlk Shared Hub eşitlemesinden önce bekleyen yerel değişiklikler var.'), { code:'SHARED_HUB_PENDING_CHANGES', statusCode:409 });
          }
          markStartup('SHARED_HUB_PENDING_CHANGES_RECOVERY_CONTINUE', {
            pending:pendingBeforeBootstrap,
            source:path.basename(recoveryCandidate.recoveryRoot),
          });
          setBootstrapStep('master', {
            status:'active',
            detail:`${pendingBeforeBootstrap} yerel değişiklik korunuyor · doğrulanmış recovery ile devam`,
          });
        }
        master = await applyMasterCheckpoint(checked.root, checked.manifest, localState);
      }
      let masterHead = master.head || await sharedHub.readMasterHead(checked.root);
      setBootstrapStep('master', { status:'done', current:masterHead && masterHead.revision || 0, total:masterHead && masterHead.revision || 0, detail:masterHead ? `rev ${masterHead.revision}` : 'Yerel veri kullanılıyor' });

      const businessHead = await sharedHub.readBusinessHead(checked.root);
      await activateSharedHubRuntime({ migrateCollection:!businessHead, actorId:'bootstrap' });

      const provisionalIam = userAccess.centralIamHealth();
      await sharedHub.markBootstrap({
        root:checked.root,
        hubId:checked.manifest.hubId,
        masterRevision:masterHead && masterHead.revision || localState && localState.masterRevision || 0,
        businessRevision:localState && localState.businessRevision || 0,
        iamRevision:provisionalIam.localRevision || userAccess.localIamRevision(),
        completed:false,
      });

      setBootstrapProgress({ phase:'business', message:'Ortak iş verileri eşitleniyor…' });
      setBootstrapStep('business', { status:'active' });
      const syncResult = await syncSettings.syncOnce();
      if (!syncResult || syncResult.online !== true || (await localDb.pendingCount()) !== 0) {
        throw Object.assign(new Error('Shared Hub iş verisi senkronizasyonu tamamlanmadı.'), { code:'SHARED_HUB_SYNC_INCOMPLETE', statusCode:503 });
      }
      await deltaStore.hydrate();
      // If the current Hub checkpoint was accidentally reduced to an empty
      // Master snapshot during clean-install bootstrap, recover the exact
      // verified DELETE_READY pre-wipe snapshot before business hydration can
      // replace richer recovery data with the sparse remote checkpoint.
      const prewipeRecovery = await recoverEmptySharedHubFromPrewipe(checked.root, checked.manifest);
      if (prewipeRecovery.recovered) masterHead = await sharedHub.readMasterHead(checked.root);
      // Eski temiz kurulum akışında yerel veri klasörü data-BACKUP-* adıyla
      // korunmuş olabilir. Verified pre-wipe paketi yoksa veya eksikse bu
      // klasör yalnız Master Data için güvenli ikinci kaynak olur. Collection
      // bu yola hiç dahil edilmez.
      const localDataRecovery = await recoverSharedMasterFromLocalDataBackup(checked.root);
      if (localDataRecovery.recovered) masterHead = await sharedHub.readMasterHead(checked.root);
      const business = await hydrateBusinessCheckpointIfNeeded();
      // Revision metadata alone is not proof that the local cache actually
      // contains the checkpoint payload. Repair any remote records that are
      // absent locally (unless a local tombstone proves an intentional delete).
      const checkpointRepair = await reconcileSharedCheckpointCoverage(checked.root, checked.manifest);
      const masterVerification = await verifySharedMasterBootstrap(checked.root);
      const verifiedState = await localDb.read();
      const verifiedMasterRecords = sharedSyncPolicy.masterRecordsFromState(verifiedState);
      const verifiedBusinessRecords = sharedSyncPolicy.businessRecordsFromState(verifiedState);
      setBootstrapStep('master', {
        status:'done',
        current:masterVerification.localRecords,
        total:masterVerification.remoteRecords,
        detail:`rev ${masterHead && masterHead.revision || 0} · ${masterVerification.localRecords}/${masterVerification.remoteRecords} kayıt · Royalty ${masterVerification.inventory.royaltyRules} · E-mail ${masterVerification.inventory.emailGroups} · FX ${masterVerification.inventory.fxKeys} · Endeksmatik ${masterVerification.inventory.endeksmatikRecords}`,
      });
      const businessAfter = sharedHub.readLocalState();
      setBootstrapStep('business', {
        status:'done',
        current:businessAfter && businessAfter.businessRevision || business && business.head && business.head.revision || 0,
        total:businessAfter && businessAfter.businessRevision || business && business.head && business.head.revision || 0,
        detail:businessAfter && businessAfter.businessRevision
          ? `rev ${businessAfter.businessRevision} · geri yüklenen ${Number(checkpointRepair.master.applied||0)+Number(checkpointRepair.business.applied||0)+Number(prewipeRecovery.masterRecords||0)+Number(prewipeRecovery.businessRecords||0)+Number(localDataRecovery.masterRecords||0)} kayıt · local M/B ${Object.keys(verifiedMasterRecords).length}/${Object.keys(verifiedBusinessRecords).length}`
          : 'Güncel',
      });

      setBootstrapProgress({ phase:'collections', message:'Koleksiyon izinleri eşitleniyor…' });
      setBootstrapStep('collections', { status:'active' });
      await collectionPermissionsReady;
      const permissionSync = await collectionPermissions.sync();
      const permissionState = permissionSync && permissionSync.state || await collectionPermissions.read();
      setBootstrapStep('collections', {
        status:'done',
        current:Array.isArray(permissionState && permissionState.grants) ? permissionState.grants.length : 0,
        total:Array.isArray(permissionState && permissionState.grants) ? permissionState.grants.length : 0,
        detail:`${Array.isArray(permissionState && permissionState.grants) ? permissionState.grants.length : 0} paylaşım yetkisi`,
      });

      const finalIam = userAccess.centralIamHealth();
      const currentBootstrap = sharedHub.readLocalState();
      const marked = await sharedHub.markBootstrap({
        root:checked.root,
        hubId:checked.manifest.hubId,
        masterRevision:masterHead && masterHead.revision || currentBootstrap && currentBootstrap.masterRevision || 0,
        businessRevision:currentBootstrap && currentBootstrap.businessRevision || businessHead && businessHead.revision || 0,
        iamRevision:finalIam.localRevision || userAccess.localIamRevision(),
        completed:true,
      });
      const result = {
        configured:true,
        validated:true,
        loginAllowed:userAccess.canLoginLocally(),
        bootstrapRequired:false,
        setupRecommended:false,
        status:'ready',
        phase:'ready',
        message:'Senkronizasyon tamamlandı · Buyer Log hazır',
        hub:{ hubId:checked.manifest.hubId, schemaVersion:checked.manifest.schemaVersion },
        masterRevision:marked.masterRevision,
        businessRevision:marked.businessRevision,
        iamRevision:marked.iamRevision,
        dataInventory:{
          localMasterRecords:Object.keys(verifiedMasterRecords).length,
          localBusinessRecords:Object.keys(verifiedBusinessRecords).length,
          remoteMasterRecords:Number(checkpointRepair.master.remoteRecords)||0,
          remoteBusinessRecords:Number(checkpointRepair.business.remoteRecords)||0,
          repairedMasterRecords:Number(checkpointRepair.master.applied)||0,
          repairedBusinessRecords:Number(checkpointRepair.business.applied)||0,
          staleMasterRecords:Number(checkpointRepair.master.stale)||0,
          staleBusinessRecords:Number(checkpointRepair.business.stale)||0,
          prewipeRecovered:Boolean(prewipeRecovery.recovered),
          prewipeRecoverySource:prewipeRecovery.source || null,
          prewipeRecoveredMasterRecords:Number(prewipeRecovery.masterRecords)||0,
          prewipeRecoveredBusinessRecords:Number(prewipeRecovery.businessRecords)||0,
          localDataBackupRecovered:Boolean(localDataRecovery.recovered),
          localDataBackupRecoverySource:localDataRecovery.source || null,
          localDataBackupRecoveredMasterRecords:Number(localDataRecovery.masterRecords)||0,
          masterCoverage:masterVerification.inventory,
        },
        offline:false,
      };
      sharedHubStartupSettled = true;
      lastFullBootstrapReadyAt = Date.now();
      setBootstrapProgress(result);
      return bootstrapStatusSnapshot();
    } catch (error) {
      const completed = localState && localState.completed === true && hadLocalLoginSnapshot;
      const integrityFailure = SHARED_BOOTSTRAP_INTEGRITY_ERRORS.has(String(error && error.code || ''));
      if (completed && localLoginAllowed && !integrityFailure) {
        await activateSharedHubRuntime({ migrateCollection:false }).catch(()=>{});
        const result = {
          configured:true, validated:false, loginAllowed:true, bootstrapRequired:false,
          setupRecommended:true, status:'offline', phase:'offline', offline:true,
          errorCode:error && error.code || 'SHARED_HUB_UNAVAILABLE',
          message:'Shared Hub’a ulaşılamıyor. Son doğrulanmış yerel verilerle çevrimdışı çalışabilirsiniz.',
          lastBootstrap:localState && localState.completedAt || null,
        };
        sharedHubStartupSettled = true;
        setBootstrapProgress(result);
        return bootstrapStatusSnapshot();
      }
      const result = {
        configured:true, validated:false, loginAllowed:localLoginAllowed, moderatorLoginAllowed:localLoginAllowed, bootstrapRequired:!hadLocalLoginSnapshot,
        status:'error', phase:'error', offline:false,
        errorCode:error && error.code || 'SHARED_HUB_BOOTSTRAP_FAILED',
        message:(error && error.message || 'Shared Hub bootstrap tamamlanamadı.') + (localLoginAllowed ? ' · Yerel hesapla giriş yapılabilir; eşitleme daha sonra devam eder.' : ''),
      };
      sharedHubStartupSettled = true;
      setBootstrapProgress(result);
      return bootstrapStatusSnapshot();
    }
  })().finally(() => { sharedHubBootstrapInFlight = null; });
  return sharedHubBootstrapInFlight;
}

// Local auth starts first. Shared-folder I/O is asynchronous and never sits on
// the ordinary authorization path. A configured Hub is reconciled in the
// background; a first-run device is gated by the pre-login bootstrap endpoint.
setImmediate(() => { void bootstrapSharedHub().then(result => markStartup('SHARED_HUB_BOOTSTRAP', { status:result.status, loginAllowed:result.loginAllowed })).catch(error => logRuntimeFailure('sharedHubBootstrap', error)); });
/* Periyodik Shared Hub bakımı (v20261009). Tam bootstrap (tam sync, Master
   ve iş checkpoint'lerinin tamamını okuma, kurtarma taramaları) eskiden her
   45 sn'de ve her sync sonrasında her cihazda çalışıyordu; kullanıcının
   "15 dk" sync ayarı fiilen 45 sn oluyordu. Hazır bir cihazda 45 sn'lik tur
   yalnız kullanıcı/yetki dizinini tazeler; tam doğrulama 30 dakikada bir. */
const FULL_BOOTSTRAP_INTERVAL_MS = 30 * 60000;
async function periodicSharedHubMaintenance() {
  const local = sharedHub.readLocalState();
  const settled = sharedHubStartupSettled && local && local.completed === true && lastFullBootstrapReadyAt > 0;
  if (!settled || Date.now() - lastFullBootstrapReadyAt >= FULL_BOOTSTRAP_INTERVAL_MS) return bootstrapSharedHub();
  return userAccess.refreshIam({ timeoutMs:30000 });
}
const iamPollTimer = setInterval(() => { void periodicSharedHubMaintenance().catch(()=>{}); }, 45000);
iamPollTimer.unref();
// Generic Master Data stores are written through several existing routes. This
// low-frequency safety net keeps the bootstrap checkpoint fresh without turning
// normal sync into network polling; unchanged payloads are content-deduplicated.
// Yalnız Moderatör oturumu görülen cihazda çalışır (bkz. MODERATÖR OTORİTESİ).
const masterCheckpointReconcileTimer = setInterval(() => {
  if (moderatorActiveOnThisDevice()) scheduleMasterCheckpointPublish(moderatorSessionActor, 750);
}, 300000);
masterCheckpointReconcileTimer.unref();
syncSettings.onStateChange(state => {
  if (state && state.lastSync && !state.progress) {
    void afterSharedSyncCompleted().catch(error => logRuntimeFailure('afterSharedSync', error));
    scheduleBusinessCheckpointPublish('',5000);
  }
});
const backupService = createBackupService({ appVersion: APP_VERSION, userAccess, syncSettings, localDb });
const sharedPersonalBackupService = createSharedPersonalBackupService({ backupService, syncSettings, sharedHub, retentionCount: 30 });
const userRestoreService = createUserRestoreService();
const userRestoreUploads = new Map(), userRestoreJobs = new Map();
// Full System Restore state is intentionally separate from ordinary backup jobs:
// upload/inspect can run without a write lock, while the apply phase gates all
// restore-aware writes and Central IAM refreshes.
const systemRestoreState = { writeLocked: false, fullRestoreLocked:false, legacyRestoreLocked:false, commitStarted: false, restoreId: null };
function refreshSystemRestoreWriteLock() {
  systemRestoreState.writeLocked = Boolean(systemRestoreState.fullRestoreLocked || systemRestoreState.legacyRestoreLocked);
  return systemRestoreState.writeLocked;
}
const fullRestoreUploads = new Map(), fullRestoreJobs = new Map();
const fullRestoreRoots = {
  ...dataRoots,
  localDbFile: LOCAL_DB_FILE,
  configPath: CONFIG_PATH,
  qtxFilesRoot: path.join(LOCAL_DATA_ROOT, 'qtx-files'),
};
const fullRestoreService = createFullRestoreService({
  appVersion: APP_VERSION, roots: fullRestoreRoots, localDb, syncSettings, userAccess, backupService, securityFile: ACCESS_FILE,
  onWriteLockState: (locked, restoreId) => {
    systemRestoreState.fullRestoreLocked = Boolean(locked); refreshSystemRestoreWriteLock(); systemRestoreState.restoreId = locked ? restoreId : null;
    const job = fullRestoreJobs.get(restoreId); if (job) job.writeLocked = Boolean(locked);
  },
  onCommitState: (committing, restoreId) => {
    systemRestoreState.commitStarted = Boolean(committing);
    const job = fullRestoreJobs.get(restoreId); if (job) job.commitStarted = Boolean(committing);
  },
});
const restoreRecoveryPromise = localDbLocationPromise.then(() => {
  try {
    const recovered = recoverInterruptedRestoresSync({ roots: fullRestoreRoots, onEvent: (name, detail) => markStartup(name, detail) });
    if (recovered.recovered || recovered.failures.length) markStartup('RESTORE_RECOVERY', recovered);
    return recovered;
  } catch (error) { logRuntimeFailure('restoreRecovery', error); return { recovered: 0, cleaned: 0, failures: [{ error: error.message }] }; }
});
// İlk ekran kapısı: konum + kurtarma. Yerel DB'nin tam yüklenmesini beklemez.
const startupDataGate = restoreRecoveryPromise.then(() => undefined, () => undefined);
// Full restore owns the write boundary. Read-only pages and restore progress
// remain available, but unrelated mutations cannot race the commit/rollback.
app.use((req, res, next) => {
  if (!systemRestoreState.writeLocked || req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || String(req.path || '').startsWith('/api/backups/restore/')) return next();
  return res.status(409).json({ error: 'Full System Restore uygulanıyor; yazma işlemleri geçici olarak kilitlendi.', code: 'SYSTEM_RESTORE_IN_PROGRESS' });
});
function sendUserSelectionPage(_req, res) {
  res.set('Cache-Control', 'no-store');
  return res.sendFile(path.join(__dirname, '..', 'public', 'select-user.html'));
}
// Keep the extensionless route for old shortcuts and add an explicit HTML route
// so user switching cannot fall through to Express' "Cannot GET" response.
app.get('/select-user', sendUserSelectionPage);
app.get(['/select-user/', '/select-user.html'], sendUserSelectionPage);
app.get('/api/shared-hub/bootstrap-status', async (_req, res) => {
  // sync-settings.json yerel ve kalici source-of-truth'tur. Bootstrap daha yeni
  // basliyor olsa bile kayitli klasoru once okuyup "configured" bilgisini seed
  // ederiz; aksi halde login ekraninin ilk status istegi gecici configured:false
  // gorup her acilista klasor seciciyi yeniden aciyordu.
  const savedSettings = await syncSettings.read();
  const savedRoot = String(savedSettings && savedSettings.sharedSyncRoot || '').trim();
  if (!sharedHubStartupSettled && !sharedHubBootstrapInFlight) {
    void bootstrapSharedHub().catch(error => logRuntimeFailure('sharedHubBootstrapStatus', error));
  }
  // bootstrapSharedHub() senkron baslangic adiminda progress'i gecici olarak
  // configured:false'a cekebilir. HTTP cevabinda kalici ayar daha guclu kanittir;
  // boylece her poll kayitli klasoru deterministik olarak "configured" gorur.
  const snapshot = bootstrapStatusSnapshot();
  res.set('Cache-Control','no-store').json({
    ...snapshot,
    configured:Boolean(savedRoot) || snapshot.configured === true,
    root:savedRoot || null,
  });
});
app.post('/api/shared-hub/configure', express.json({ limit:'32kb' }), async (req, res) => {
  try {
    const root = String(req.body && req.body.root || '').trim();
    // Pre-login setup may select only an already initialized Buyer Log Hub.
    // Creating a new authoritative company Hub remains an authenticated
    // moderator action below.
    const checked = await sharedHub.validate(root, { requireWrite:true });
    const before = await syncSettings.read();
    const localState = sharedHub.readLocalState();
    if (before.sharedSyncRoot && localState && localState.completed && localState.hubId && localState.hubId !== checked.manifest.hubId) {
      if ((await localDb.pendingCount()) > 0) return res.status(409).json({ error:'Bekleyen local değişiklikler varken farklı Shared Hub seçilemez.', code:'SHARED_HUB_PENDING_CHANGES' });
      // A path move/mapped-drive change is safe only when the Hub identity is
      // the same. Silently switching to a different authoritative workspace
      // would mix old Collection/CP records into another company Hub.
      return res.status(409).json({ error:'Seçilen klasör farklı bir Buyer Log Shared Hub’a ait. Veri karışmasını önlemek için Hub kimliği değiştirilemez.', code:'SHARED_HUB_IDENTITY_MISMATCH', currentHubId:localState.hubId, selectedHubId:checked.manifest.hubId });
    }
    await syncSettings.save(checked.root);
    sharedHubStartupSettled = false;
    setBootstrapProgress({ configured:true, validated:true, loginAllowed:userAccess.canLoginLocally(), moderatorLoginAllowed:userAccess.canLoginLocally(), bootstrapRequired:!userAccess.hasLocalLoginSnapshot(), status:'syncing', phase:'hub', message:'Buyer Log eşitleniyor… · Girişe engel değil' });
    void bootstrapSharedHub({ force:true }).catch(error => logRuntimeFailure('sharedHubConfigureBootstrap', error));
    res.status(202).set('Cache-Control','no-store').json({ ok:true, ...bootstrapStatusSnapshot(), root:checked.root });
  } catch (err) { res.status(err.statusCode || 503).json({ error:err.message, code:err.code || 'SHARED_HUB_CONFIGURE_FAILED' }); }
});
app.post('/api/shared-hub/bootstrap-retry', express.json({ limit:'8kb' }), (_req, res) => {
  sharedHubStartupSettled = false;
  setBootstrapProgress({ loginAllowed:userAccess.canLoginLocally(), moderatorLoginAllowed:userAccess.canLoginLocally(), bootstrapRequired:!userAccess.hasLocalLoginSnapshot(), status:'syncing', phase:'hub', message:'Senkronizasyon yeniden başlatılıyor… · Girişe engel değil' });
  void bootstrapSharedHub({ force:true }).catch(error => logRuntimeFailure('sharedHubBootstrapRetry', error));
  res.status(202).set('Cache-Control','no-store').json(bootstrapStatusSnapshot());
});
app.get('/api/user-profiles', userAccess.listHandler);
app.get('/api/user-suggestions', userAccess.suggestHandler); // legacy alias
app.get('/api/auth/users/suggest', userAccess.suggestHandler);
app.post('/api/user-login', express.json({ limit: '64kb' }), (req, res, next) => {
  const loginName = String(req.body && req.body.username || '').trim().toLocaleLowerCase('tr-TR');
  const loginProfile = userAccess.allPublicProfiles().find(profile =>
    [profile && profile.username, profile && profile.displayName]
      .some(value => String(value || '').trim().toLocaleLowerCase('tr-TR') === loginName)
  );
  if (loginProfile && loginProfile.id) userBootstrapReady.delete(String(loginProfile.id));

  // Authentication and Shared Sync are intentionally independent. A valid
  // locally cached account may enter Buyer Log while Shared Hub is starting,
  // offline, retrying or carrying pending local changes. Sync state must never
  // turn a valid password into a login failure; userAccess remains the sole
  // authentication/authorization authority for this request.
  return userAccess.loginHandler(req, res, next);
});
app.post('/api/user-logout', userAccess.logoutHandler);
app.get('/api/current-user', userAccess.currentHandler);
app.use(userAccess.requireSelection);
app.use(require('./lib/compute-access-middleware').createComputeAccessMiddleware({
  prepare:()=>userAccess.prepareComputeAccessContext(),profileFor:req=>userAccess.sessionProfile(req),
}));
// Master yayım yetkisi: bu bilgisayarda Moderatör oturumu görüldü mü?
app.use((req, res, next) => {
  noteModeratorSession(req.currentUser);
  if (req.currentUser) syncHealthActor = { id:req.currentUser.id, displayName:req.currentUser.displayName };
  next();
});
// Sipariş bazlı düzenlemeler yalnız kullanıcının veri kapsamındaki siparişler
// için döner (bkz. override-scope.js). Güvenlik ağı: override belgesi taşıyan
// HER yanıt burada kırpılır; yeni bir uç eklendiğinde atlanması mümkün olmaz.
app.use((req, res, next) => {
  const json = res.json.bind(res);
  res.json = body => {
    if (body && typeof body === 'object' && !Array.isArray(body) && body.overrides && typeof body.overrides === 'object' && req.currentUser) {
      body = { ...body, overrides: overridesForViewer(req.currentUser, body.overrides) };
    }
    return json(body);
  };
  next();
});
/* Paylaşım öncesi notların toplu yayımı: oturumdaki kullanıcının DÜZENLEYEBİLDİĞİ siparişlerin eski notları
   ilk istekten sonra arka planda bir kez yayımlanır (yetki: Moderatör ASAS sahiplik anlık görüntüsü).
   Shared Hub çalışma zamanı hazır değilse ya da iş yarıda kalırsa sonraki istekte yeniden denenir. */
function schedulePreShareNotesPublish(profile) {
  const userId = profile && profile.id != null ? String(profile.id) : '';
  if (!userId || !cpSeedSettled || preShareNotesRun || !cpSharedStore.authoritative()) return;
  if (preShareNotesPublished.has(userId) && Date.now() < preShareNotesPublished.get(userId)) return;
  preShareNotesRun = (async () => {
    const manageAll = Boolean(userAccess.hasPermission(profile, 'manageAllOrders'));
    const allow = id => {
      const code = overrideScope.orderCodeOfKey(String(id).slice('cp-order:'.length));
      return code != null && canUserEditOrderCode(profile, code, { manageAll });
    };
    const result = await localDb.publishPreShareNotes({ userId, allow });
    // Yarışta atlanan parti bir sonraki istekte, yetkisiz satırlar seyrek aralıkla yeniden denenir.
    if (!result.skipped) preShareNotesPublished.set(userId, result.denied ? Date.now() + PRE_SHARE_NOTES_RETRY_MS : Infinity);
    // Değer aynen yeniden yazılır: bu cihazın ekranı/önbelleği değişmez, yenileme gerekmez.
    if (result.published || result.skipped) markStartup('CP_PRE_SHARE_NOTES_PUBLISHED', { userId, candidates:result.candidates, published:result.published, skipped:result.skipped });
  })().catch(error => logRuntimeFailure('preShareNotesPublish', error)).finally(() => { preShareNotesRun = null; });
}
app.use((req, res, next) => { if (req.currentUser) setImmediate(() => schedulePreShareNotesPublish(req.currentUser)); next(); });
app.post('/api/shared-hub/user-bootstrap', express.json({ limit:'8kb' }), async (req, res) => {
  const userId = String(req.currentUser.id);
  // Credentials have already been verified by requireSelection. From this point
  // on every synchronization operation is best-effort and non-blocking.
  userBootstrapReady.add(userId);
  try {
    const gate = bootstrapStatusSnapshot();
    if (gate.status === 'offline') {
      return res.set('Cache-Control','no-store').json({ ok:true, ready:true, offline:true, syncDeferred:true, message:'Çevrimdışı · son doğrulanmış yerel veri kullanılıyor', collectionImages:{ status:'offline', blocking:false, requested:0, installed:0, reused:0, missing:0 } });
    }
    if (gate.status !== 'ready') {
      markStartup('USER_SYNC_DEFERRED', { userId, status:gate.status, phase:gate.phase, errorCode:gate.errorCode || null });
      return res.set('Cache-Control','no-store').json({
        ok:true, ready:true, offline:false, syncDeferred:true, bootstrap:gate,
        message:'Oturum açıldı · Shared Sync arka planda devam ediyor.',
        collectionImages:{ status:'deferred', blocking:false, requested:0, installed:0, reused:0, missing:0 },
      });
    }

    // Koleksiyon görselleri de giriş için kritik değildir; kullanıcı ana ekrana
    // hemen geçer, görseller LOCAL → SHARED akışında arka planda tamamlanır.
    void syncAuthorizedCollectionImages(userId).then(collectionImages => {
      const failedOwners = (collectionImages.results || []).filter(item => item && item.error);
      const missingImages = Number(collectionImages.missing) || 0;
      markStartup(
        failedOwners.length || missingImages > 0 ? 'COLLECTION_IMAGE_SYNC_DEFERRED' : 'COLLECTION_IMAGE_SYNC_READY',
        {
          userId,
          requested:Number(collectionImages.requested)||0,
          installed:Number(collectionImages.installed)||0,
          reused:Number(collectionImages.reused)||0,
          missing:missingImages,
          failedOwners:failedOwners.length,
        }
      );
    }).catch(error => {
      markStartup('COLLECTION_IMAGE_SYNC_DEFERRED', {
        userId,
        error:error && error.code || error && error.message || String(error),
      });
    });

    return res.set('Cache-Control','no-store').json({
      ok:true, ready:true, offline:false, syncDeferred:false,
      message:'Oturum hazır · Koleksiyon görselleri arka planda eşitleniyor.',
      collectionImages:{ status:'deferred', blocking:false, requested:0, installed:0, reused:0, missing:0 },
    });
  } catch (error) {
    markStartup('USER_SYNC_DEFERRED', { userId, error:error && error.code || error && error.message || String(error) });
    return res.set('Cache-Control','no-store').json({
      ok:true, ready:true, offline:false, syncDeferred:true,
      warning:error.message || 'Kullanıcı senkronizasyonu arka plana ertelendi.',
      collectionImages:{ status:'deferred', blocking:false, requested:0, installed:0, reused:0, missing:0 },
    });
  }
});
app.post('/api/shared-hub/initialize', userAccess.requireModerator, express.json({ limit:'32kb' }), async (req, res) => {
  try {
    if (!req.body || req.body.confirmCritical !== true) return res.status(400).json({ error:'Shared Hub oluşturmak için açık onay gerekir.', code:'CRITICAL_CONFIRMATION_REQUIRED' });
    const root = String(req.body.root || '').trim();
    const created = await sharedHub.initialize(root, { createdBy:req.currentUser.id, allowNonEmpty:false });
    await syncSettings.save(created.root);
    userAccess.enableCentralIam();
    let iam;
    try { iam = await userAccess.initializeCentralIam(req.currentUser); }
    catch (err) {
      // Existing central IAM is valid; a second init should refresh rather than
      // rebuild the authority directory.
      if (err && err.code === 'IAM_ALREADY_INITIALIZED') iam = await userAccess.refreshIam(); else throw err;
    }
    await activateSharedHubRuntime({ migrateCollection:true, actorId:req.currentUser.id });
    const master = await publishMasterCheckpoint(req.currentUser.id);
    await syncSettings.syncOnce();
    const business=await publishBusinessCheckpoint(req.currentUser.id);
    const state = await sharedHub.markBootstrap({ root:created.root, hubId:created.manifest.hubId, masterRevision:master.head && master.head.revision || 0, businessRevision:business.head&&business.head.revision||0, iamRevision:userAccess.centralIamHealth().localRevision || iam && iam._revision || 0, completed:true });
    res.json({ ok:true, hub:created.manifest, bootstrap:state, master:master.head, business:business.head, iam:userAccess.centralIamHealth() });
  } catch (err) { res.status(err.statusCode || 503).json({ error:err.message, code:err.code || 'SHARED_HUB_INITIALIZE_FAILED' }); }
});
app.post('/api/shared-hub/publish-master', userAccess.requireModerator, express.json({ limit:'8kb' }), async (req, res) => {
  try {
    const result = await publishMasterCheckpoint(req.currentUser.id, { note:masterReleaseNote(req.body && req.body.note) });
    if (result.published) {
      const settings = await syncSettings.read();
      const current = sharedHub.readLocalState();
      await sharedHub.markBootstrap({ root:settings.sharedSyncRoot, hubId:result.hub.hubId, masterRevision:result.head.revision, iamRevision:userAccess.centralIamHealth().localRevision || userAccess.localIamRevision(), completed:true });
    }
    res.json({ ok:true, ...result });
  } catch (err) { res.status(err.statusCode || 503).json({ error:err.message, errorEn:err.errorEn || 'The rule release could not be published.', code:err.code || 'MASTER_PUBLISH_FAILED' }); }
});
app.get('/api/shared-hub/master-releases', userAccess.requireModerator, async (_req, res) => {
  try {
    const settings = await syncSettings.read();
    if (!settings.sharedSyncRoot) return res.json({ ok:true, releases:[] });
    const checked = await sharedHub.validate(settings.sharedSyncRoot);
    const releases = await syncNetworkTimeout(() => masterReleases.listReleases(checked.root), 15000, 'Kural sürüm geçmişi');
    res.set('Cache-Control','no-store').json({ ok:true, releases:releases.map(describeMasterRelease), hubId:checked.manifest.hubId });
  } catch (err) { res.status(err.statusCode || 503).json({ error:err.message, errorEn:'The rule release history could not be read.', code:err.code || 'MASTER_RELEASE_LIST_FAILED' }); }
});
app.post('/api/shared-hub/master-releases/restore', userAccess.requireModerator, express.json({ limit:'8kb' }), async (req, res) => {
  try {
    const note = masterReleaseNote(req.body && req.body.note), settings = await syncSettings.read();
    if (!settings.sharedSyncRoot) throw Object.assign(new Error('Ortak senkron klasörü ayarlanmadı.'), { code:'SHARED_HUB_REQUIRED', statusCode:409 });
    const checked = await sharedHub.validate(settings.sharedSyncRoot, { requireWrite:true });
    const selected = await syncNetworkTimeout(() => masterReleases.readRelease(checked.root, req.body && req.body.version), 15000, 'Kural sürümü okuma');
    // Explicit restore supersedes queued old-rule publications. An already
    // running publish finishes before this queued operation; later jobs observe
    // the restored local records because application is inside the same queue.
    if (masterCheckpointTimer) clearTimeout(masterCheckpointTimer);
    masterCheckpointTimer = null; masterCheckpointPending = false; masterCheckpointActor = '';
    const result = await publishMasterCheckpoint(req.currentUser.id, { note, restoredSnapshot:selected.checkpoint.payload });
    if (result.published) await sharedHub.markBootstrap({ root:checked.root, hubId:checked.manifest.hubId,
      masterRevision:result.head.revision, iamRevision:userAccess.localIamRevision(), completed:true });
    res.json({ ok:true, restoredFrom:selected.version, ...result });
  } catch (err) { res.status(err.statusCode || 503).json({ error:err.message, errorEn:err.errorEn || 'The selected rule release could not be restored.', code:err.code || 'MASTER_RELEASE_RESTORE_FAILED' }); }
});
app.get('/user-context.js', (req, res) => {
  const profile = userAccess.publicProfile(req.currentUser);
  const initials = userInitials(profile.displayName);
  res.type('application/javascript').set('Cache-Control','no-store').send(`window.BL_USER_CONTEXT=${JSON.stringify({ ...profile, initials })};`);
});
app.get('/api/users/admin', userAccess.requireUserAdmin, userAccess.adminListHandler);
app.get('/api/iam/health', userAccess.iamHealthHandler);
app.post('/api/iam/refresh', userAccess.requireUserAdmin, userAccess.iamRefreshHandler);
app.get('/api/iam/migration/dry-run', userAccess.requireModerator, userAccess.iamDryRunHandler);
app.post('/api/iam/adopt-central', userAccess.requireModerator, express.json({ limit: '16kb' }), userAccess.iamAdoptHandler);
app.post('/api/iam/initialize', userAccess.requireModerator, express.json({ limit: '16kb' }), userAccess.iamInitializeHandler);
app.post('/api/iam/users/bulk', userAccess.requireUserAdmin, express.json({ limit: '2mb' }), userAccess.adminBulkHandler);
app.post('/api/users', userAccess.requireUserAdmin, express.json({ limit: '2mb' }), userAccess.adminCreateHandler);
app.put('/api/users/:id', userAccess.requireUserAdmin, express.json({ limit: '2mb' }), userAccess.adminUpdateHandler);
app.put('/api/iam/roles', userAccess.requireCapability('ROLE.MANAGE'), express.json({ limit: '2mb' }), userAccess.roleMatrixUpdateHandler);
app.put('/api/iam/workspace-templates/:roleId', userAccess.requireCapability('ROLE.MANAGE'), express.json({ limit: '2mb' }), userAccess.workspaceTemplateUpdateHandler);
app.delete('/api/iam/workspace-templates/:roleId', userAccess.requireCapability('ROLE.MANAGE'), express.json({ limit: '256kb' }), userAccess.workspaceTemplateResetHandler);
app.post('/api/iam/permissions/copy', userAccess.requireCapability('USER.GRANT'), express.json({ limit: '2mb' }), userAccess.permissionCopyHandler);
app.post('/api/iam/profile-copy/preview', userAccess.requireCapability('USER.PROFILE_COPY'), express.json({ limit: '2mb' }), userAccess.profileCopyPreviewHandler);
app.post('/api/iam/profile-copy', userAccess.requireCapability('USER.PROFILE_COPY'), express.json({ limit: '2mb' }), userAccess.profileCopyHandler);
app.post('/api/iam/horizon-defaults', userAccess.requireUserAdmin, express.json({ limit: '2mb' }), userAccess.horizonDefaultsHandler);
app.post('/api/iam/role-horizon-defaults', userAccess.requireCapability('ROLE.MANAGE'), express.json({ limit: '2mb' }), userAccess.roleHorizonDefaultsHandler);
app.post('/api/iam/role-bundles', userAccess.requireCapability('ROLE.MANAGE'), express.json({ limit: '2mb' }), userAccess.roleBundleHandler);
app.get('/api/iam/export.xlsx', userAccess.requireUserAdmin, userAccess.iamExportHandler);
app.post('/api/iam/import/preview', userAccess.requireUserAdmin, express.json({ limit: '8mb' }), userAccess.iamImportPreviewHandler);
app.post('/api/iam/import', userAccess.requireUserAdmin, express.json({ limit: '8mb' }), userAccess.iamImportHandler);
app.post('/api/iam/users/:id/temporary-grants', userAccess.requireCapability('USER.GRANT'), express.json({ limit: '256kb' }), userAccess.temporaryGrantHandler);
app.delete('/api/iam/users/:id/temporary-grants/:grantId', userAccess.requireCapability('USER.GRANT'), express.json({ limit: '64kb' }), userAccess.temporaryGrantRevokeHandler);
app.get('/api/iam/audit', userAccess.requireCapability('AUDIT.VIEW'), userAccess.auditListHandler);

// ---- Shared operational data for native modules and automations ----


function agentPlatformError(res, err, fallback) {
  res.status(Number(err && err.statusCode) || 500).json({ error: err && err.message || fallback, code: err && err.code || 'AGENT_PLATFORM_ERROR', details: err && err.details || undefined });
}
function agentDatasetArea(source) {
  return ({ cp:'cp', orders:'orders', backlog:'backlog', lfl:'lfl', collection:'koleksiyon', asas:'cp', ias:'cp' })[String(source || '').toLowerCase()] || '';
}
function agentRowOrderCode(row) {
  return row && (row['Order Code'] ?? row.orderCode ?? row['Sipariş Kod'] ?? row['Sipariş Kodu']);
}
function agentVisibleRows(profile, rows) {
  return (Array.isArray(rows) ? rows : []).filter(row => {
    const orderCode = agentRowOrderCode(row);
    return orderCode == null || orderCode === '' || canUserEditOrderCode(profile, orderCode);
  });
}
async function agentPlatformDataset(ownerId, profile, source) {
  const normalized = String(source || '').trim().toLowerCase(), area = agentDatasetArea(normalized);
  if (!area) throw Object.assign(new Error('Desteklenmeyen Agent dataset kaynağı.'), { code:'DATASET_INVALID', statusCode:400 });
  if (!userAccess.hasArea(profile, area)) throw Object.assign(new Error(`${area} veri alanına erişim yetkisi bulunmuyor.`), { code:'AREA_FORBIDDEN', statusCode:403 });
  if (normalized === 'collection') return agentVisibleRows(profile, loadWorkspace(ownerId).rows || []);
  await ensureDataLoaded(ownerId);
  const active = cacheForUser(ownerId), overrides = effectiveOverridesForUser(ownerId);
  if (normalized === 'lfl') return agentVisibleRows(profile, active.lflRows || []);
  if (normalized === 'asas') {
    const rows=ordersForTarget(active,'cp',overrides);
    return rows.filter(order=>{
      const code=order&&(order.ocode??order._matchOcode);
      return code==null||code===''||canUserEditOrderCode(profile,code);
    }).map(order=>{
      const raw=order&&order._sourceFields&&typeof order._sourceFields==='object'?order._sourceFields:{};
      return Object.fromEntries(Object.entries(raw).filter(([name])=>name&&!String(name).startsWith('__')));
    });
  }
  if (normalized === 'ias') {
    const map=antrepoForTarget(active,'cp'),entries=[];
    if(map&&typeof map.values==='function')for(const value of map.values())(Array.isArray(value)?value:[value]).forEach(row=>entries.push(row));
    else if(map&&typeof map==='object')Object.keys(map).filter(key=>key!=='__antrepoMeta').forEach(key=>(Array.isArray(map[key])?map[key]:[map[key]]).forEach(row=>entries.push(row)));
    return entries.filter(row=>{
      const code=row&&(row.ocode??row._matchOcode??(row._sourceFields&&row._sourceFields['Sipariş Kod']));
      return code==null||code===''||canUserEditOrderCode(profile,code);
    }).map(row=>{
      const raw=row&&row._sourceFields&&typeof row._sourceFields==='object'?row._sourceFields:{};
      return Object.fromEntries(Object.entries(raw).filter(([name])=>name&&!String(name).startsWith('__')));
    });
  }
  if (normalized === 'orders') return agentVisibleRows(profile, buildOrdersRowsFromASAS(ordersForTarget(active, 'orders', overrides), antrepoForTarget(active, 'orders'), overrides));
  if (normalized === 'backlog') return agentVisibleRows(profile, buildBacklogTemplateRows(ordersForTarget(active, 'backlog', overrides), antrepoForTarget(active, 'backlog'), overrides, {}));
  return agentVisibleRows(profile, buildCPRowsFromASAS(ordersForTarget(active, 'cp', overrides), antrepoForTarget(active, 'cp'), overrides));
}

function cpManagedRulesState(){try{return loadOverrides().cpManagedRules||null;}catch(_){return null;}}
const cpAgentPreferences=require('./lib/cp-rule-preferences').createCpRulePreferences(userPreferences,userAccess,cpManagedRulesState);
function cpAgentRevision(profile,{ignoreRefresh=false}={}){
  const stamp=file=>{try{const stat=fs.statSync(file);return [stat.mtimeMs,stat.size,stat.ino];}catch(err){if(err.code==='ENOENT')return null;throw err;}};
  const preferences=userPreferences.load(profile.id);
  return crypto.createHash('sha256').update(JSON.stringify({loadedAt:ignoreRefresh?null:cacheForUser(profile.id).loadedAt,overrides:effectiveOverridesForUser(profile.id),preferences,roleEntries:userAccess.roleWorkspaceEntries(profile),calendar:require('./lib/merch-calendar-store').publicProjection(),managedRules:cpManagedRulesState(),actor:userAccess.profileById(profile.id),plmSamples:stamp(require('./lib/plm-sample-requests-store').DEFAULT_FILE)})).digest('hex');
}

// Order override adapter shared by app.order.update (legacy Runtime) and the
// Office cp.order.update capability; one native service, one rule set.
/* Model image of a CP row for the Office supplier workbook: the same
   colour-then-model key order as the screen, read from the local image store.
   An empty colour entry is a deletion tombstone and hides the model image. */

// "Remote debugging açık ama bağlanmıyor" durumunda nerede takıldığını adım adım
// raporlar (v5.88): Edge bulundu mu, hangi profil klasörlerine bakıldı,
// DevToolsActivePort var mı, portta CDP cevap veriyor mu.

app.get('/api/automations/browser/diagnose', userAccess.requireArea('automations'), async (req,res) => {
  try { res.set('Cache-Control','no-store').json({ ok:true, report: await agentBrowserConnector.diagnose() }); }
  catch (err) { automationError(res,err,'Edge bağlantı tanılaması yapılamadı.'); }
});


// Browser & Remote Debugging is device-local configuration. It uses the same
// authenticated Buyer Log session/IAM boundary as the existing browser
// automation routes, but is intentionally separate from the shared Agent
// allowlist settings above.
const browserDebugAccess = userAccess.requireArea('automations');
app.get('/api/browser-debug/status', browserDebugAccess, async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ ok:true, status:await browserDebugService.getRuntimeStatus() }); }
  catch (err) { agentPlatformError(res, err, 'Browser ve Remote Debugging durumu okunamadı.'); }
});
app.get('/api/browser-debug/browsers', browserDebugAccess, (req, res) => {
  res.set('Cache-Control', 'no-store').json({ ok:true, browsers:browserDebugService.detectInstalledBrowsers() });
});
app.get('/api/browser-debug/profiles', browserDebugAccess, (req, res) => {
  const browser = String(req.query.browser || '').toLowerCase();
  if (!browserDebugService.BROWSERS.includes(browser)) return res.status(400).json({ ok:false, error:'Desteklenmeyen tarayıcı.', code:'BROWSER_INVALID' });
  res.set('Cache-Control', 'no-store').json({ ok:true, browser, profiles:browserDebugService.listBrowserProfiles(browser) });
});
app.post('/api/browser-debug/configuration', browserDebugAccess, express.json({limit:'16kb'}), (req, res) => {
  try {
    const saved = browserDebugService.saveConfiguration(req.body || {});
    userAccess.appendAudit(req.currentUser, 'BROWSER_DEBUG_CONFIGURATION_UPDATE', 'browser', { preferredBrowser:saved.preferredBrowser, selectedEdgeProfileDirectory:saved.selectedEdgeProfileDirectory, preferredPort:saved.preferredPort, enabled:saved.enabled });
    res.json({ ok:true, configuration:saved });
  } catch (err) { agentPlatformError(res, err, 'Browser ayarları kaydedilemedi.'); }
});
app.post('/api/browser-debug/enable', browserDebugAccess, express.json({limit:'16kb'}), async (req, res) => {
  try {
    const result = await browserDebugService.enableAndLaunch(req.body || {}, { announceReady:true });
    if (!result.ok) return res.status(result.status === 'Blocked by organization' ? 403 : 409).json({ ok:false, result });
    userAccess.appendAudit(req.currentUser, 'BROWSER_DEBUG_ENABLE_LAUNCH', result.resolved.resolvedBrowser, { profileMode:result.endpoint.profileMode, port:result.endpoint.port });
    res.json({ ok:true, result });
  } catch (err) { agentPlatformError(res, err, 'Browser Remote Debugging başlatılamadı.'); }
});
app.post('/api/browser-debug/restart', browserDebugAccess, express.json({limit:'16kb'}), async (req, res) => {
  try {
    const result = await browserDebugService.restartWithRemoteDebugging(req.body || {}, { announceReady:true });
    if (!result.ok) return res.status(result.status === 'Blocked by organization' ? 403 : 409).json({ ok:false, result });
    userAccess.appendAudit(req.currentUser, 'BROWSER_DEBUG_RESTART', result.resolved.resolvedBrowser, { profileMode:result.endpoint.profileMode, port:result.endpoint.port });
    res.json({ ok:true, result });
  } catch (err) { agentPlatformError(res, err, 'Browser Remote Debugging yeniden başlatılamadı.'); }
});
app.post('/api/browser-debug/test', browserDebugAccess, async (req, res) => {
  try { res.set('Cache-Control','no-store').json({ ok:true, result:await browserDebugService.testConnection() }); }
  catch (err) { agentPlatformError(res, err, 'CDP bağlantısı test edilemedi.'); }
});
app.post('/api/browser-debug/disable', browserDebugAccess, async (req, res) => {
  try { userAccess.appendAudit(req.currentUser, 'BROWSER_DEBUG_DISABLE', 'browser'); res.json(await browserDebugService.disable()); }
  catch (err) { agentPlatformError(res, err, 'Browser Remote Debugging devre dışı bırakılamadı.'); }
});

// ---- Buyer Log Automations --------------------------------------------------
// v5.57: Automation Recipes is a general, no-code deterministic automation layer.
// Browser recording is one supported job type, not the whole product. Users choose
// the job goal first (web, e-mail/report, analysis, Buyer Log actions or mixed).
function automationError(res, err, fallback) {
  const message = redactSecrets(err && err.message || fallback);
  let details;
  if (err && err.details && typeof err.details === 'object') {
    try { details = JSON.parse(redactSecrets(JSON.stringify(err.details))); } catch (_) { details = undefined; }
  }
  res.status(Number(err && err.statusCode) || 500).json({ error: message, code: err && err.code || 'AUTOMATION_ERROR', details });
}

const automationDefinition=require('./lib/automation-definition-service').createAutomationDefinition({automationRecipeStore,agentBrowserConnector});
function automationNormalizePayload(value,ownerId=''){return automationDefinition.normalize(value,ownerId);}
function automationPublicFieldName(name){
  const text=String(name==null?'':name).trim();
  return text&&!text.startsWith('_')&&!text.startsWith('__')?text:'';
}
function automationFieldValue(row,field){
  const key=String(field||'').trim();if(!key||!row)return undefined;
  if(Object.prototype.hasOwnProperty.call(row,key))return row[key];
  const wanted=key.toLocaleLowerCase('tr-TR');const found=Object.keys(row).find(name=>String(name).toLocaleLowerCase('tr-TR')===wanted);
  return found?row[found]:undefined;
}
function automationComparableValue(value){
  if(value instanceof Date)return Number.isNaN(value.getTime())?'':value.toISOString();
  if(value==null)return'';
  if(typeof value==='object')return JSON.stringify(value);
  return String(value);
}
function automationRowIdentity(row,index=0){
  const pick=(...names)=>{for(const name of names){const value=automationFieldValue(row,name);if(value!=null&&String(value).trim()!=='')return String(value).trim();}return'';};
  const parts=[
    pick('Order Code','Sipariş Kod','Sipariş Kodu','orderCode','ocode'),
    pick('PLM ID','Plm Kod','plmId','plm'),
    pick('Model Name','Model Adı','Ürün Adı','modelName','modelKod','model'),
    pick('C.Code','Renk Kod','Colour Code','ccode'),
    pick('İthalat Dosya No','Import File','importFile'),
    pick('Konteyner No','Container No','containerNo'),
  ].filter(Boolean);
  const explicit=pick('id','_id');if(explicit)parts.unshift(`id:${explicit}`);
  if(parts.length)return crypto.createHash('sha1').update(parts.join('\u001f')).digest('hex');
  const stable=Object.keys(row||{}).filter(name=>automationPublicFieldName(name)).sort().slice(0,30).map(name=>`${name}:${automationComparableValue(row[name])}`).join('\u001f');
  return crypto.createHash('sha1').update(stable||`row:${index}`).digest('hex');
}
function automationChangedRules(recipe){return(recipe&&Array.isArray(recipe.filters)?recipe.filters:[]).filter(rule=>String(rule&&rule.operator||'').toLowerCase()==='changed'&&String(rule&&rule.field||'').trim());}
function automationBuildChangeBaseline(rows,recipe){
  const rules=automationChangedRules(recipe),fields={};if(!rules.length)return null;
  for(const rule of rules){const field=String(rule.field).trim(),values={};(Array.isArray(rows)?rows:[]).forEach((row,index)=>{values[automationRowIdentity(row,index)]=automationComparableValue(automationFieldValue(row,field));});fields[field]=values;}
  return{schemaVersion:1,fields,capturedAt:new Date().toISOString()};
}
function automationNextChangeBaseline(rows,recipe,baseline,processedRows,baselineReady){
  const current=automationBuildChangeBaseline(rows,recipe);if(!current||!baselineReady)return current;
  const processed=new Set((Array.isArray(processedRows)?processedRows:[]).map((row,index)=>automationRowIdentity(row,index))),previous=baseline&&baseline.fields&&typeof baseline.fields==='object'?baseline.fields:{},fields={};
  for(const [field,currentValues] of Object.entries(current.fields||{})){
    const old=previous[field]&&typeof previous[field]==='object'?{...previous[field]}:{};
    for(const [key,value] of Object.entries(currentValues||{})){if(!Object.prototype.hasOwnProperty.call(old,key)||processed.has(key))old[key]=value;}
    fields[field]=old;
  }
  return{schemaVersion:1,fields,capturedAt:new Date().toISOString()};
}
/* ===================================================================
   GÖRELİ TARİH BELİRTEÇLERİ

   Otomasyon filtreleri statik metin tutuyor. "Teslim tarihi geçmiş siparişler"
   gibi bir kural kurulurken bugünün tarihi değere GÖMÜLÜYORDU.

   Sonuç sessiz bir yanlıştı: haftalık çalışan bir otomasyon, kurulduğu günden
   sonra geciken siparişleri hiç görmez. Rapor her hafta biraz daha eksilir ve
   bunu kimse fark etmez.

   Çözüm, değeri ÇALIŞMA ANINDA çözülen bir belirteç olarak saklamak. Statik
   tarihler aynen çalışmaya devam eder; yalnız @today ile başlayanlar çözülür. */
const AUTOMATION_DATE_TOKEN=/^@today(?:\s*([+-])\s*(\d{1,4})d)?$/i;
function automationResolveFilterValue(value){
  const match=AUTOMATION_DATE_TOKEN.exec(String(value==null?'':value).trim());
  if(!match)return value;
  const days=match[1]?(match[1]==='-'?-1:1)*Number(match[2]||0):0;
  const at=new Date();
  at.setDate(at.getDate()+days);
  const pad=n=>String(n).padStart(2,'0');
  // Yerel takvim günü: toISOString UTC'ye çevirip UTC+3'te günü geri kaydırırdı.
  return `${at.getFullYear()}-${pad(at.getMonth()+1)}-${pad(at.getDate())}`;
}
function automationResolveFilters(rules){
  return (Array.isArray(rules)?rules:[]).map(rule=>{
    const resolved=automationResolveFilterValue(rule&&rule.value);
    return resolved===(rule&&rule.value)?rule:{...rule,value:resolved};
  });
}

function automationApplyFilters(rows,recipe,baseline){
  const rules=Array.isArray(recipe&&recipe.filters)?recipe.filters:[],changed=rules.filter(rule=>String(rule&&rule.operator||'').toLowerCase()==='changed'),normal=rules.filter(rule=>String(rule&&rule.operator||'').toLowerCase()!=='changed');
  let matched=filterRows(Array.isArray(rows)?rows:[],automationResolveFilters(normal));
  const fieldMaps=baseline&&baseline.fields&&typeof baseline.fields==='object'?baseline.fields:{};
  const ready=changed.length>0&&changed.every(rule=>fieldMaps[String(rule.field||'').trim()]&&typeof fieldMaps[String(rule.field||'').trim()]==='object');
  if(changed.length){
    matched=ready?matched.filter((row,index)=>changed.every(rule=>{const field=String(rule.field||'').trim(),map=fieldMaps[field]||{},key=automationRowIdentity(row,index);return Object.prototype.hasOwnProperty.call(map,key)&&String(map[key])!==automationComparableValue(automationFieldValue(row,field));})):[];
  }
  return{matched,change:{configured:Boolean(changed.length),baselineReady:ready,fields:changed.map(rule=>String(rule.field||'').trim()).filter(Boolean)}};
}
/* v6.39 — İKİ KAYNAĞI SİPARİŞ KODUNDAN ZİNCİRLEME.
   Eşleşme anahtarı orderCodeKey'den geçirilir. Bu şart: model CSV metin
   döndürüyor ve "1.234.569" gibi bir kod Number() ile NaN oluyor (v4.09
   Antrepo eşleşme sagasının kök nedeni buydu). İki taraf da aynı
   normalleştirmeden geçmezse eşleşme sessizce tutmaz.
   Bir sipariş kodunun ikinci kaynakta birden çok satırı olabilir (parsiyeller);
   bu durumda İLK satır bağlanır ve kaç satırın çoklandığı raporlanır — sessizce
   ilkini seçip susmak bu zincirdeki klasik hatadır. */
const AUTOMATION_JOIN_ORDER_HEADERS=['Sipariş Kod','Siparis Kod','Order Code','ocode'];
function automationJoinKeyOf(row){
  if(!row||typeof row!=='object')return '';
  for(const header of AUTOMATION_JOIN_ORDER_HEADERS){
    if(Object.prototype.hasOwnProperty.call(row,header)){
      const key=parseLib.orderCodeKey(row[header]);
      if(key)return key;
    }
  }
  return '';
}
function automationJoinPrefix(recipe){
  const join=(recipe&&recipe.join)||{};
  const explicit=String(join.prefix||'').trim();
  if(explicit)return explicit;
  return `${String(join.source||'').toUpperCase()} · `;
}
// Birincil satırlara ikinci kaynağın alanlarını ÖNEKLİ olarak ekler.
// Önek şart: iki tabloda aynı adlı başlıklar var (ör. "Sipariş Kod") ve
// öneksiz birleştirme birini sessizce ezerdi.
function automationJoinRows(primaryRows,joinRows,recipe){
  const join=(recipe&&recipe.join)||{};
  if(!join.source)return {rows:primaryRows,meta:null};
  const prefix=automationJoinPrefix(recipe);
  const index=new Map();
  let duplicates=0;
  for(const row of (Array.isArray(joinRows)?joinRows:[])){
    const key=automationJoinKeyOf(row);
    if(!key)continue;
    if(index.has(key)){duplicates+=1;continue;}
    index.set(key,row);
  }
  const out=[];
  let matchedCount=0,unmatchedCount=0,keylessCount=0;
  for(const row of (Array.isArray(primaryRows)?primaryRows:[])){
    const key=automationJoinKeyOf(row);
    if(!key)keylessCount+=1;
    const hit=key?index.get(key):null;
    if(hit)matchedCount+=1;else unmatchedCount+=1;
    if(join.mode==='match'&&!hit)continue;
    if(join.mode==='missing'){ if(hit)continue; out.push({...row}); continue; }
    const merged={...row};
    if(hit)for(const [name,value] of Object.entries(hit)){
      if(!name||String(name).startsWith('__'))continue;
      merged[`${prefix}${name}`]=value;
    }
    out.push(merged);
  }
  return {rows:out,meta:{source:join.source,mode:join.mode,prefix,matched:matchedCount,unmatched:unmatchedCount,keyless:keylessCount,duplicates,joinRows:(joinRows||[]).length}};
}
/* v9.47 — OTOMASYONUN GÖRDÜĞÜ SATIRLAR.
   Backlog otomasyonu teslimat riskini KENDİ hesaplamaz: Backlog Intelligence
   motorunun (public/backlog-delivery-engine.js) çıktısı satırlara düz alan
   olarak eklenir; filtre, gruplama, alan seçici ve e-posta raporu hep bu
   alanlar üzerinden çalışır. Böylece ekranda görünen risk ile mailde giden
   risk aynı motordan gelir.
   Alan seçici (`/dataset-fields`) ile çalıştırma AYNI fonksiyondan geçmeli;
   ayrışırlarsa kullanıcı filtre kurabildiği ama çalışmada var olmayan bir
   alan görürdü. */
async function automationIntakeRows(ownerId, assertAuthority=()=>{}) {
  assertAuthority();
  const snapshot = intakeStore.loadSnapshot(ownerId);
  try {
    const found = await intakeLiveFields();
    assertAuthority();
    const saved = intakeStoredView(ownerId);
    const viewConfig = intakeReport.reconcileViewConfig(saved || (snapshot && snapshot.viewConfig) || null, found.fields);
    const horizon = intakeHorizon();
    const built = intakeReport.buildIntakeQuery({ fields: found.fields, viewConfig, horizon });
    const queryKey = intakeQueryKey(built.viewConfig, found.connection, horizon);
    const cached = intakeStore.get(queryKey);
    if (cached && cached.fresh) return cached.rows;
    const result = await modelQuery.runModelRows({
      server: found.connection.server, catalog: found.connection.catalog,
      query: built.query, headerMap: built.headerMap, generated: true,
      maxRows: built.maxRows, timeoutMs: 180000,
    });
    assertAuthority();
    const rows = intakeReport.normalizeRows(result.rows, built.viewConfig);
    const fetchedAt = new Date().toISOString();
    intakeStore.set(queryKey, { rows, fields: found.fields, viewConfig: built.viewConfig, fetchedAt });
    intakeSaveView(ownerId, built.viewConfig);
    intakeStore.saveSnapshot(ownerId, { queryKey, rows, fields: found.fields, viewConfig: built.viewConfig, fetchedAt });
    return rows;
  } catch (error) {
    assertAuthority();
    if (snapshot && Array.isArray(snapshot.rows)) return snapshot.rows;
    throw Object.assign(new Error(intakeSafeSourceMessage()), { code: 'INTAKE_SOURCE_UNAVAILABLE', statusCode: 503, cause: error });
  }
}

async function automationSourceRows(ownerId, profile, source, recipe, assertAuthority=null) {
  assertAuthority ||= createAutomationAuthority(ownerId,profile,recipe,{allowDisabled:true});
  profile=assertAuthority()||profile;
  const normalized = String(source || '').trim().toLowerCase();
  if (normalized === 'intake') {
    if (!userAccess.hasArea(profile, 'overview') || !userAccess.hasCapability(profile, 'OAB.VIEW')) {
      throw Object.assign(new Error('INTAKE verisine erişim yetkiniz bulunmuyor.'), { code: 'AREA_FORBIDDEN', statusCode: 403 });
    }
    return automationIntakeRows(ownerId,assertAuthority);
  }
  const rows = await agentPlatformDataset(ownerId, profile, source);
  profile=assertAuthority()||profile;
  const list = Array.isArray(rows) ? rows : [];
  /* v9.50 — CP otomasyonu da ekrandaki analizi görür. Aynı ilke: hesap
     public/cp-readiness-engine.js'te, burada yalnız düz alana çevriliyor
     (bkz. server/lib/cp-automation.js). */
  if (source === 'cp') {
    const settings = (recipe && recipe.backlog) || {};
    const overrides = effectiveOverridesForUser(ownerId);
    // v7.0.290 — Aksiyon Önceliği yalnız kurallardan gelir; sahibin çalışan
    // öncelik kurallarıyla ekrandaki önceliğin aynısı üretilir.
    let ruleContext = null;
    try {
      const owner = userAccess.profileById(ownerId) || profile;
      const priority = cpAgentPreferences.ruleSnapshot(owner);
      ruleContext = {
        rules: priority.rules,
        priorityCatalog: priority.priorityCatalog || [],
      };
    } catch (_) { ruleContext = null; }
    return cpAutomation.enrichRows(list, {
      transitRules: (overrides && overrides.transitRules) || [],
      settings: { targetType: settings.targetType || 'retail', requireTransitRule: settings.requireTransitRule !== false, etaStat: settings.etaStat === 'p80' ? 'p80' : 'mean' },
      ...(ruleContext || {}),
    });
  }
  if (source !== 'backlog') return list;
  const settings = (recipe && recipe.backlog) || {};
  const routing = settings.routing && Object.keys(settings.routing).length
    ? { ...backlogAutomation.DEFAULT_OWNER_ROUTING, ...settings.routing } : null;
  return backlogAutomation.enrichRows(list, {
    settings: { targetType: settings.targetType || 'retail', requireTransitRule: settings.requireTransitRule !== false, etaStat: settings.etaStat === 'p80' ? 'p80' : 'mean' },
    routing,
  });
}
async function automationDataset(ownerId, profile, recipe, assertAuthority=null) {
  assertAuthority ||= createAutomationAuthority(ownerId,profile,recipe,{allowDisabled:true});
  profile=assertAuthority()||profile;
  /* Eski AI kod koşulları filtreye çevrilen her kayıt (automation-legacy-ai)
     kapatılmıştı: çeviri anlamı birebir korumaz. Kullanıcı yeniden açsa bile
     koşulları gözden geçirip onaylamadan çalışmaz: fazla satır = yanlış alıcı. */
  if (recipe && recipe.ai && recipe.ai.status === 'needs_review') throw Object.assign(new Error('Bu otomasyon eski AI kod biçimiyle kurulmuştu; koşulları gözden geçirilmeden çalışmaz. Düzenle ekranında koşulları kontrol edip onaylayın.'), { code:'AUTOMATION_LEGACY_REVIEW_REQUIRED', statusCode:409 });
  if (!recipe || recipe.source === 'manual') return { total:1, matched:1, items:null, sample:[], change:{configured:false,baselineReady:false,fields:[]}, changeBaseline:null };
  let rows = await automationSourceRows(ownerId, profile, recipe.source, recipe, assertAuthority);
  let joinMeta = null;
  const joinSource = recipe.join && recipe.join.source;
  if (joinSource) {
    // Zincirlenen kaynak da aynı yetki kontrolünden geçer; birleştirme,
    // kullanıcının göremediği bir alana arka kapı olmamalı.
    const joinRows = await automationSourceRows(ownerId, profile, joinSource, recipe, assertAuthority);
    const joined = automationJoinRows(rows, joinRows, recipe);
    rows = joined.rows;
    joinMeta = joined.meta;
  }
  /* v7.175 — koşuldaki alan veride yoksa sessizce "eşleşme yok" (ya da "Boş"
     koşulunda TÜM satırlar) üretilmez: kanonik kayıttan onarılır, onarılamazsa
     çalıştırma durur ve sebep söylenir (server/lib/automation-field-check.js). */
  const fieldCheck=automationFieldCheck.inspect(rows,recipe,{source:recipe.source});
  const fieldError=automationFieldCheck.blockingError(fieldCheck);
  if(fieldError)throw fieldError;
  const checkedRecipe=fieldCheck.filters===recipe.filters?recipe:{...recipe,filters:fieldCheck.filters};
  const baseline=automationRecipeStore.changeBaselineForRecipe(ownerId,recipe.id),filtered=automationApplyFilters(rows,checkedRecipe,baseline);
  const items = filtered.matched.slice(0, Math.max(1, Math.min(200, Number(recipe.limit) || 50)));
  return { total:rows.length, matched:filtered.matched.length, items, sample:items.slice(0,5), join:joinMeta, change:filtered.change, changeBaseline:automationNextChangeBaseline(rows,checkedRecipe,baseline,items,filtered.change.baselineReady), fieldCheck:{remapped:fieldCheck.remapped,missing:fieldCheck.missing} };
}
const AUTOMATION_EMAIL_RE=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function automationEmailGroupId(name,email){
  return `prepare_${crypto.createHash('sha1').update(`${String(name).toLocaleLowerCase('tr-TR')}|${email}`).digest('hex').slice(0,16)}`;
}
/* v6.36 — ADRES DEFTERİ İKİ KAYNAĞIN BİRLEŞİMİ.
   "Prepaire E-Mail" penceresindeki liste tek bir yerde durmuyor: üretici
   adresleri çalışma alanındaki kolManufacturers'ta, kullanıcının elle eklediği
   diğer adresler (ör. ihracat ekipleri) ise lcw.prodstatus.mails.* tercihinde.
   Bu fonksiyon eskiden YALNIZ birincisini okuyordu; ikinci listedeki bir adrese
   kurulan planlı otomasyon, Pazartesi 09:00'da alıcıyı bulamayıp SESSİZCE boş
   alıcıyla kalıyordu — kullanıcı bunu ancak e-posta gelmeyince fark ederdi.
   Artık ikisi birleştiriliyor; aynı ad iki kaynakta varsa çalışma alanı kazanır
   ve kaydın hangi kaynaktan geldiği origin alanında taşınıyor. */
function automationAddressBookEntries(ownerId){
  const out=new Map();
  const add=(name,email,origin)=>{
    const cleanName=String(name||'').trim();
    const cleanEmail=String(email||'').trim().toLowerCase();
    if(!cleanName||!AUTOMATION_EMAIL_RE.test(cleanEmail))return;
    const key=cleanName.toLocaleLowerCase('tr-TR');
    if(out.has(key))return; // ilk kaynak (çalışma alanı) kazanır
    out.set(key,{id:automationEmailGroupId(cleanName,cleanEmail),name:cleanName,to:[cleanEmail],cc:[],bcc:[],source:'prepare_email',origin,readOnly:true});
  };
  try{
    const workspace=loadWorkspace(ownerId);
    const manufacturers=Array.isArray(workspace&&workspace.manufacturers)?workspace.manufacturers:[];
    for(const item of manufacturers)add(item&&item.name,item&&item.email,'workspace');
  }catch(_){}
  try{
    const store=userPreferences.load(ownerId),entries=(store&&store.entries)||{};
    for(const [key,value] of Object.entries(entries)){
      if(String(key).indexOf('lcw.prodstatus.mails.')!==0)continue;
      let parsed=value;
      if(typeof parsed==='string'){try{parsed=JSON.parse(parsed);}catch(_){continue;}}
      if(!parsed||typeof parsed!=='object')continue;
      for(const [name,email] of Object.entries(parsed))add(name,email,'preferences');
    }
  }catch(_){}
  return [...out.values()];
}
function automationPrepareEmailGroups(ownerId){
  return automationAddressBookEntries(ownerId);
}
/* ÜRETİCİ KARTLARI ADRES DEFTERİNDE (v7.0.229).
   v7.35'ten beri üretici adresleri yalnız ortak Üreticiler (eski E-Mail
   Grupları) rehberinde tutuluyor; Prepare E-Mail listesi adresleri artık
   boş saklıyor. Otomasyon adres defteri ise hâlâ yalnız eski kişisel
   kaynakları okuyordu: rehbere eklenen bir üretici otomasyonda HİÇ
   bulunamıyor, "Üretici" alanına göre bölme sessizce çözülemiyordu. Kartlar
   artık deftere ilk sırada, alternatif adlarıyla birlikte girer. */
function automationManufacturerCardGroups(){
  let records=[];
  try{records=emailGroupsStore.loadStore().records||[];}catch(_){records=[];}
  return records.map(record=>{
    const recipients=manufacturerCards.parseRecipients(record.email).map(item=>item.email);
    return {id:`card_${record.id}`,name:String(record.manufacturer||'').trim(),aliases:Array.isArray(record.aliases)?record.aliases.slice():[],to:recipients,cc:[],bcc:[],source:'manufacturer_card',origin:'manufacturers',readOnly:true};
  }).filter(group=>group.name&&group.to.length);
}
function automationEmailGroupsForOwner(ownerId){
  const persisted=automationRecipeStore.stateForOwner(ownerId).emailGroups.map(group=>({...group,source:'automation',readOnly:false})),prepare=automationManufacturerCardGroups().concat(automationPrepareEmailGroups(ownerId)),seen=new Set(persisted.map(group=>`${String(group.name).toLocaleLowerCase('tr-TR')}|${(group.to||[]).join(';').toLowerCase()}`));
  for(const group of prepare){const key=`${String(group.name).toLocaleLowerCase('tr-TR')}|${(group.to||[]).join(';').toLowerCase()}`;if(!seen.has(key)){seen.add(key);persisted.push(group);}}
  return persisted;
}
const automationPreviewCache=new Map();
function automationAuthorityStamp(profile){
  if(!profile)return '';
  const user=userAccess.publicProfile(profile);
  return JSON.stringify([user.id,user.enabled,user.status,user.role,user.systemRole,user.orgLevel,user.supervisorId,user.dataScope,user.scopes,user.permissions,user.accessAreas,user.collectionAccess,[...(user.capabilities||[])].sort(),[...(user.delegatedUserIds||[])].sort()]);
}
function createAutomationAuthority(ownerId,profile,recipe,{request=null,allowDisabled=false}={}){
  const stamp=automationAuthorityStamp(profile),orderAuthority=userAccess.orderAuthorityToken?.(),storedAtStart=recipe?.id?automationRecipeStore.recipeForOwner(ownerId,recipe.id):null;
  const assertAuthority=()=>{
    const live=request?userAccess.sessionProfile(request):userAccess.profileById(ownerId);
    const current=storedAtStart?automationRecipeStore.recipeForOwner(ownerId,recipe.id):null;
    if(!live||live.id!==ownerId||live.enabled===false||live.status!=='ACTIVE'||!userAccess.hasArea(live,'automations')||automationAuthorityStamp(live)!==stamp||userAccess.orderAuthorityToken?.()!==orderAuthority||(storedAtStart&&(!current||!allowDisabled&&current.enabled===false))){
      throw Object.assign(new Error('Yetki veya çalışma kapsamı değişti. Yeniden deneyin. / Access or source scope changed. Please retry.'),{code:'AUTOMATION_AUTHORITY_CHANGED',statusCode:403});
    }
    if(request)request.currentUser=live;
    return live;
  };
  assertAuthority.stamp=stamp;return assertAuthority;
}
function automationScheduleOptions(profile,recipe){
  const assertAuthority=createAutomationAuthority(profile.id,profile,recipe);
  assertAuthority();return {assertAuthority};
}
function automationPreviewCachePut(ownerId,recipe,data,authorityStamp=automationAuthorityStamp(userAccess.profileById(ownerId))){
  const now=Date.now();for(const [token,item] of automationPreviewCache){if(!item||item.expiresAt<=now)automationPreviewCache.delete(token);}
  while(automationPreviewCache.size>=60)automationPreviewCache.delete(automationPreviewCache.keys().next().value);
  const token=crypto.randomBytes(16).toString('hex');automationPreviewCache.set(token,{ownerId:String(ownerId||''),recipeId:String(recipe&&recipe.id||''),revision:Number(recipe&&recipe.revision)||0,recipeStamp:crypto.createHash('sha256').update(JSON.stringify(recipe)).digest('hex'),authorityStamp,orderAuthority:userAccess.orderAuthorityToken?.(),data,expiresAt:now+120000});return token;
}
function automationPreviewCacheTake(token,ownerId,recipe){
  const key=String(token||'').trim(),item=automationPreviewCache.get(key);if(!key||!item||item.ownerId!==String(ownerId||''))return null;automationPreviewCache.delete(key);
  if(item.expiresAt<=Date.now()||item.recipeId!==String(recipe&&recipe.id||'')||item.revision!==(Number(recipe&&recipe.revision)||0)||item.recipeStamp!==crypto.createHash('sha256').update(JSON.stringify(recipe)).digest('hex')||item.authorityStamp!==automationAuthorityStamp(userAccess.profileById(ownerId))||item.orderAuthority!==userAccess.orderAuthorityToken?.())return null;
  return item.data;
}
function automationSelfEmail(ownerId){
  const email=String(userAccess.profileById(ownerId)?.email||'').trim().toLowerCase();
  return AUTOMATION_EMAIL_RE.test(email)?email:'';
}
function automationState(ownerId, profile=null) {
  const state = automationRecipeStore.stateForOwner(ownerId), browser = agentBrowserSettings.publicSettings();
  state.emailGroups=automationEmailGroupsForOwner(ownerId);
  return { ...state, canEmailSelf:Boolean(automationSelfEmail(ownerId)), canConfigure:Boolean(profile && String(profile.role || '').trim().toLowerCase() === 'moderator'), browser:{ ...browser, canConfigure:Boolean(profile && String(profile.role || '').trim().toLowerCase() === 'moderator'), managedPort:agentBrowserConnector.managedCdpPort() } };
}
function automationSteps(recipe) {
  const steps=(recipe.steps||[]).map((step,index)=>{
    const copy={...step};
    if(step&&step.binding&&step.binding.mode==='field'&&step.binding.field) copy.value=`{{item.${step.binding.field}}}`;
    return agentBrowserConnector.normalizeStep(copy,index);
  });
  if (String(recipe.terminalCode||'').trim()) steps.push(agentBrowserConnector.normalizeStep({ id:'terminal_code', action:'script', value:recipe.terminalCode, description:'Düzenlenebilir terminal kodunu çalıştır' }, steps.length));
  if (recipe.successText) steps.push(agentBrowserConnector.normalizeStep({ id:'verify_text', action:'assert_text', value:recipe.successText, description:'Başarı metnini doğrula' }, steps.length));
  return steps;
}
function automationEmailGroup(recipe,ownerId){
  const id=String(recipe&&recipe.email&&recipe.email.groupId||'').trim();
  const group=automationEmailGroupsForOwner(ownerId).find(item=>item.id===id);
  if(!group)throw Object.assign(new Error('E-posta grubu seçin.'),{code:'AUTOMATION_EMAIL_GROUP_REQUIRED',statusCode:400});
  if(!(group.to||[]).length)throw Object.assign(new Error('Seçili e-posta grubunda To alıcısı bulunmuyor.'),{code:'AUTOMATION_EMAIL_GROUP_EMPTY',statusCode:400});
  return group;
}
/* v6.36 — ALANA GÖRE BÖLÜNMÜŞ ALICILAR.
   Satırlar recipientField değerine göre gruplanır ve her değer adres defterinde
   AYNI ADLA aranır ("Üretici" değeri = adres defterindeki üretici adı, "Ülke"
   değeri = ihracat ekibi kaydının adı). Her grup kendi satırlarıyla ayrı bir
   e-posta olur.
   Karşılığı bulunamayan değerler ATILMAZ, unresolved olarak döner: sessizce
   eksik göndermek, bu zincirdeki en pahalı hata türüdür (v4.09 dersi). */
function automationSplitRecipients(rows,recipe,ownerId){
  const field=String(recipe&&recipe.email&&recipe.email.recipientField||'').trim();
  if(!field)throw Object.assign(new Error('Alıcıyı belirleyen alanı seçin.'),{code:'AUTOMATION_RECIPIENT_FIELD_REQUIRED',statusCode:400});
  const book=automationEmailGroupsForOwner(ownerId);
  /* ÜRETİCİYE GÖRE BÖLME SİPARİŞ BAZINDA ÜRETİCİ KARTINA GÖRE YAPILIR.
     Lisanslı Non-DTR siparişte Manufacturer lisansörün adıdır; e-posta
     Sub-Manufacturer'ın kartına gider. Alt Üreticisi boş Non-DTR sipariş
     lisansöre DÜŞMEZ, çözülemeyen olarak raporlanır. Kart (rehber) kayıtları
     deftere önce girer; aynı adlı eski kişisel kayıt kartı gölgeleyemez. */
  if(manufacturerCards.isManufacturerField(field)){
    const ordered=book.filter(group=>group.source==='manufacturer_card').concat(book.filter(group=>group.source!=='manufacturer_card'));
    const split=manufacturerCards.splitRowsByResponsibleManufacturer(rows,ordered);
    return {field,responsible:true,resolved:split.resolved,unresolved:split.unresolved.map(item=>({...item,value:item.value||'(boş)'}))}; // i18n-ignore
  }
  const byName=new Map(book.map(group=>[String(group.name||'').trim().toLocaleLowerCase('tr-TR'),group]));
  const buckets=new Map();
  for(const row of (Array.isArray(rows)?rows:[])){
    const value=automationComparableValue(automationFieldValue(row,field)).trim();
    const key=value.toLocaleLowerCase('tr-TR');
    if(!buckets.has(key))buckets.set(key,{value,rows:[]});
    buckets.get(key).rows.push(row);
  }
  const resolved=[],unresolved=[];
  for(const bucket of buckets.values()){
    const group=bucket.value?byName.get(bucket.value.toLocaleLowerCase('tr-TR')):null;
    if(group&&(group.to||[]).length)resolved.push({value:bucket.value,group,rows:bucket.rows});
    else unresolved.push({value:bucket.value||'(boş)',rows:bucket.rows.length});
  }
  resolved.sort((a,b)=>a.value.localeCompare(b.value,'tr-TR',{sensitivity:'base'}));
  return {field,resolved,unresolved};
}
function automationAnalyze(rows,config={}){return require('./lib/automation-execution-service').automationAnalyze(rows,config);}
async function automationRunAppActions(ownerId,profile,recipe,dryRun,assertAuthority=()=>{},onSourceRefresh=()=>{}){
  const uiActions=[],results=[];
  for(const action of recipe.appActions||[]){
    profile=await assertAuthority()||profile;
    if(action.action==='open_page'){uiActions.push({action:'open_page',page:action.page});results.push({action:'open_page',page:action.page,dryRun});continue;}
    if(action.action==='refresh_source'){
      if(dryRun){results.push({action:'refresh_source',source:action.source,dryRun:true});continue;}
      const target=action.source||recipe.source;if(!['cp','orders','backlog','lfl','priceanalysis'].includes(target))throw Object.assign(new Error('Yenileme için CP / Orders / Backlog / LFL / Price & Supplier Analysis seçin.'),{code:'AUTOMATION_REFRESH_SOURCE_INVALID',statusCode:400});
      await performRefresh(ownerId,profile,[target]);await onSourceRefresh(target);results.push({action:'refresh_source',source:target,ok:true});continue;
    }
    results.push({action:'show_report',ok:true});
  }
  return {results,uiActions};
}
/* Bildirimde gösterilen kısa kayıt etiketi: sipariş kodu · model · üretici.
   Kanonik kayıttan okunur (ham başlık eşlemesi yok); bağlanmamış kaynakta ilk
   iki dolu alan kullanılır. */
function automationNoticeRow(row,source){
  if(!row||typeof row!=='object')return null;
  const read=id=>{try{const value=canonicalFields.value(row,source,id);return value==null?'':String(value).trim();}catch(_){return '';}};
  let parts=[read('orderCode'),read('modelName'),read('manufacturer')].filter(Boolean);
  if(!parts.length)parts=Object.entries(row).filter(([key,value])=>automationPublicFieldName(key)&&value!=null&&String(value).trim()&&typeof value!=='object').slice(0,2).map(([,value])=>String(value).trim());
  return parts.join(' · ').slice(0,160)||null;
}
function automationSignalNotice(ownerId,result){
  if(!result||!result.notice)return;
  try{liveEvents.notifyChange('automation-notices',null,{ownerId:String(ownerId||'')});}catch(err){logRuntimeFailure('automationNoticeSignal',err);}
}
const automationExecutor=require('./lib/automation-execution-service').createAutomationExecutor({automationDataset,automationAnalyze,automationRunAppActions,automationSteps,agentBrowserConnector,automationSplitRecipients,automationEmailGroup,automationEmail,backlogAutomation,createAuthorityGuard:createAutomationAuthority,automationSelfEmail,automationNoticeRow});
async function automationExecute(ownerId,profile,recipe,options={}) { return automationExecutor(ownerId,profile,recipe,options); }
function automationPlanSourceRows(ownerId, profile, source) {
  const timeoutMs = String(source || '').toLowerCase() === 'intake' ? 180000 : 30000;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('Kaynak verisi ön izleme için zamanında yanıt vermedi. Bağlantıyı veya mevcut önbelleği kontrol edin.'), { code: 'AUTOMATION_PLAN_PREVIEW_TIMEOUT', statusCode: 504 })), timeoutMs);
  });
  return Promise.race([automationSourceRows(ownerId, profile, source, null), timeout]).finally(() => clearTimeout(timer));
}
app.get('/api/automations', userAccess.requireArea('automations'), (req,res) => res.set('Cache-Control','no-store').json(automationState(req.currentUser.id, req.currentUser)));
/* ===================================================================
   "NE OLSUN?" — KONUŞARAK OTOMASYON
   Kullanıcı isteğini doğal dille yazar; LCW AI (istemcide, şirket içi tek AI
   yolu) bunu küçük bir JSON planına çevirir. Sunucu planı ÇALIŞTIRMAZ:
   server/lib/automation-plan.js ile gerçek veriye karşı denetler, eksik/yanlış
   olanı seçenekli soru olarak döndürür ve ancak kullanıcı "Kur" dediğinde
   normal bir otomasyon kaydı olarak saklar. AI önerisi deterministik
   doğrulama + kullanıcı onayı olmadan uygulanmaz.
   =================================================================== */
const AUTOMATION_PLAN_DISTINCT_LIMIT=120;
function automationPlanInput(req){
  const body=req.body&&typeof req.body==='object'?req.body:{};
  let plan=body.plan;
  if(typeof plan==='string'){try{plan=JSON.parse(plan);}catch(_){plan=null;}}
  if(JSON.stringify(plan==null?null:plan).length>20000)throw Object.assign(new Error('Plan çok büyük.'),{code:'AUTOMATION_PLAN_TOO_LARGE',statusCode:413});
  return {plan,request:String(body.request||'').trim().slice(0,2000),lang:body.lang==='en'?'en':'tr'};
}
function automationPlanKnownValues(rows){
  const cache=new Map(),extra=cpAutomation.VALUE_LABELS||{};
  return key=>{
    if(cache.has(key))return cache.get(key);
    const seen=new Map();let numeric=0,dates=0,overflow=false;
    for(const row of rows){
      const value=automationComparableValue(automationFieldValue(row,key)).trim();if(!value)continue;
      const lower=value.toLocaleLowerCase('tr-TR');if(seen.has(lower))continue;
      seen.set(lower,value);if(Number.isFinite(Number(value.replace(',','.'))))numeric++;else if(/^\d{4}-\d{2}-\d{2}|^\d{1,2}[./]\d{1,2}[./]\d{4}/.test(value))dates++;
      if(seen.size>AUTOMATION_PLAN_DISTINCT_LIMIT){overflow=true;break;}
    }
    /* Sayı/tarih alanında ya da çok değerli alanda değer denetimi yapılmaz:
       "kalan gün = 3" bugün hiçbir satırda olmasa da yarın olabilir. Denetim
       durum/üretici/öncelik gibi sınırlı değer kümelerinde anlamlıdır. */
    let out=null;
    if(!overflow&&seen.size&&numeric+dates<seen.size/2)out=[...new Set([...seen.values(),...(Array.isArray(extra[key])?extra[key]:[])])];
    cache.set(key,out);return out;
  };
}
async function automationPlanCompile(ownerId,profile,input){
  const source=String(input.plan&&input.plan.source||'').trim().toLowerCase();
  let rows=[];
  if(automationPlan.SOURCES.includes(source)&&source!=='intake')rows=await automationPlanSourceRows(ownerId,profile,source);
  const keys=automationFieldCheck.presentKeys(rows).filter(automationPublicFieldName);
  const groups=automationEmailGroupsForOwner(ownerId).map(group=>({id:group.id,name:group.name}));
  const compiled=automationPlan.compile(input.plan,{
    keys,source,request:input.request,emailGroups:groups,selfEmail:automationSelfEmail(ownerId),
    resolveKey:(field,list,src)=>automationFieldCheck.resolveKey(field,list,src),
    distinct:automationPlanKnownValues(rows),
    recipientKey:list=>{for(const name of ['Manufacturer','Üretici','Sorumlu Üretici']){const hit=automationFieldCheck.resolveKey(name,list,source);if(hit&&manufacturerCards.isManufacturerField(name))return hit.key;}return '';}, // i18n-ignore — kanonik üretici başlıkları
  });
  if(compiled.recipe&&compiled.recipe.purpose==='notify')compiled.recipe.email.languageMode=input.lang;
  return {compiled,rows,keys};
}
function automationPlanPreview(ownerId,compiled,rows){
  const recipe=compiled.recipe;if(!recipe)return null;
  const filtered=automationApplyFilters(rows,recipe,null),matched=filtered.matched;
  let columns=(recipe.email&&recipe.email.reportFields||[]).slice(0,6);
  if(!columns.length){
    const keys=Object.keys(rows[0]||{}).filter(automationPublicFieldName);
    for(const id of ['orderCode','modelName','manufacturer']){const hit=keys.find(key=>canonicalFields.canonicalId(recipe.source,key)===id);if(hit&&!columns.includes(hit))columns.push(hit);}
    for(const rule of recipe.filters)if(rule.field&&!columns.includes(rule.field)&&columns.length<6)columns.push(rule.field);
  }
  const sample=matched.slice(0,5).map(row=>Object.fromEntries(columns.map(key=>[key,automationComparableValue(automationFieldValue(row,key))])));
  const preview={total:rows.length,matched:matched.length,limit:recipe.limit,columns,sample,change:filtered.change};
  if(recipe.purpose==='email'){
    const email=recipe.email||{};
    if(email.recipientMode==='field'&&matched.length){
      try{const split=automationSplitRecipients(matched,recipe,ownerId);preview.recipients={mode:'field',groups:split.resolved.map(part=>({name:part.value,rows:part.rows.length})).slice(0,30),unresolved:split.unresolved.slice(0,30)};}
      catch(err){preview.recipients={mode:'field',error:err.message};}
    }else if(email.groupId){
      const group=automationEmailGroupsForOwner(ownerId).find(item=>item.id===email.groupId);
      preview.recipients={mode:'group',groups:group?[{name:group.name,addresses:(group.to||[]).length}]:[]};
    }
  }
  return preview;
}
app.post('/api/automations/plan/check', userAccess.requireArea('automations'), express.json({limit:'64kb'}), async (req,res) => {
  try{
    const input=automationPlanInput(req),{compiled,rows}=await automationPlanCompile(req.currentUser.id,req.currentUser,input);
    const preview=compiled.ok?automationPlanPreview(req.currentUser.id,compiled,rows):null;
    res.set('Cache-Control','no-store').json({ok:compiled.ok,issues:compiled.issues,notes:compiled.notes,recipe:compiled.recipe,preview,canEmailSelf:Boolean(automationSelfEmail(req.currentUser.id))});
  }catch(err){automationError(res,err,'Plan denetlenemedi.');}
});
app.post('/api/automations/plan/create', userAccess.requireArea('automations'), express.json({limit:'64kb'}), async (req,res) => {
  try{
    const input=automationPlanInput(req),{compiled}=await automationPlanCompile(req.currentUser.id,req.currentUser,input);
    if(!compiled.ok)throw Object.assign(new Error('Plan eksik ya da veride karşılığı olmayan bilgi içeriyor; önce soruları yanıtlayın.'),{code:'AUTOMATION_PLAN_INCOMPLETE',statusCode:422,details:{issues:compiled.issues}});
    const recipe={...compiled.recipe,ai:{origin:'ai_plan',status:'active',request:input.request,plan:input.plan}};
    /* "Kur ve başlat" bir sonraki zamanda çalışır: kuruluş anından önceki bir
       tetik (bugün 09:00, saat 10:00'da kurulunca) ne hemen çalıştırılır ne de
       "kaçırıldı" diye sorulur. Aralık kipinde ilk çalışma N saat sonradır;
       hemen sonuç isteyen "Şimdi çalıştır"ı kullanır. */
    if(recipe.schedule.enabled){
      const now=new Date(),due=automationScheduleService.automationDueOccurrence(recipe,now,null);
      if(due)recipe.schedule.lastKey=due.key;
      if(recipe.schedule.mode==='interval')recipe.schedule.lastRunAt=now.toISOString();
    }
    const normalized=automationNormalizePayload(recipe,req.currentUser.id),saved=automationRecipeStore.createRecipe(req.currentUser.id,normalized);
    userAccess.appendAudit(req.currentUser,'AUTOMATION_AI_CREATE',saved.result.id,{name:saved.result.name,purpose:saved.result.purpose,source:saved.result.source,filters:saved.result.filters.length,schedule:saved.result.schedule.mode});
    res.status(201).json({ok:true,recipe:saved.result,state:automationState(req.currentUser.id,req.currentUser)});
  }catch(err){automationError(res,err,'Otomasyon kurulamadı.');}
});
/* Bildirim akışı: "bana haber ver" çalışmalarının sonucu (run.result.notice).
   Ayrı bir depo tutulmaz; zil ve İstisna Kutusu aynı listeyi okur. */
app.get('/api/automations/notices', userAccess.requireArea('automations'), (req,res) => {
  try{
    const since=Date.now()-30*86400000,ownerId=req.currentUser.id,store=automationRecipeStore.loadStore();
    const notices=store.runs.filter(run=>run.ownerId===ownerId&&run.result&&run.result.notice&&!run.dryRun&&Date.parse(run.finishedAt||run.updatedAt||run.createdAt)>=since).slice(0,50).map(run=>({
      runId:run.id,recipeId:run.recipeId,recipeName:run.recipeName,at:run.finishedAt||run.updatedAt||run.createdAt,trigger:run.trigger,status:run.status,
      message:String(run.result.notice.message||''),matched:Number(run.result.notice.matched)||0,channels:Array.isArray(run.result.notice.channels)?run.result.notice.channels:[],
      sample:Array.isArray(run.result.notice.sample)?run.result.notice.sample.slice(0,5):[],summary:Array.isArray(run.result.notice.summary)?run.result.notice.summary.slice(0,5):[],
      emailDraft:run.result.notice.emailDraft||'',emailSkipped:run.result.notice.emailSkipped||'',
    }));
    res.set('Cache-Control','no-store').json({ok:true,notices});
  }catch(err){automationError(res,err,'Bildirimler okunamadı.');}
});
app.get('/api/automations/dataset-fields', userAccess.requireArea('automations'), async (req,res) => {
  try {
    const source=String(req.query&&req.query.source||'').trim().toLowerCase();
    const supported=['cp','orders','backlog','lfl','collection','asas','ias','intake'];
    if(!supported.includes(source))return res.json({source,rows:0,fields:[]});
    if(source==='intake'){
      const fields=aiCapabilityRegistry.sourceSpecificFields('intake').filter(field=>field.role==='dimension').map(field=>field.id);
      const snapshot=intakeStore.loadSnapshot(req.currentUser.id);
      return res.set('Cache-Control','no-store').json({source,rows:Array.isArray(snapshot&&snapshot.rows)?snapshot.rows.length:0,fields,metadata:aiCapabilityRegistry.sourceSpecificFields('intake')});
    }
    const joinSource=String(req.query&&req.query.join||'').trim().toLowerCase();const joinPrefixRaw=String(req.query&&req.query.joinPrefix||'').trim();let rows=await automationSourceRows(req.currentUser.id,req.currentUser,source,null);if(supported.includes(joinSource)&&joinSource!=='intake'){const joinRows=await automationSourceRows(req.currentUser.id,req.currentUser,joinSource,null);rows=automationJoinRows(rows,joinRows,{join:{source:joinSource,mode:'optional',prefix:joinPrefixRaw}}).rows;}const sample=rows.slice(0,400);const fields=[...new Set(sample.flatMap(row=>Object.keys(row||{}).map(automationPublicFieldName).filter(Boolean)))].sort((a,b)=>a.localeCompare(b,'tr-TR',{numeric:true,sensitivity:'base'}));res.set('Cache-Control','no-store').json({source,rows:rows.length,fields});
  }catch(err){automationError(res,err,'Dataset alanları okunamadı.');}
});
app.get('/api/automations/dataset-values', userAccess.requireArea('automations'), async (req,res) => {
  try{const source=String(req.query&&req.query.source||'').trim().toLowerCase(),field=String(req.query&&req.query.field||'').trim();if(!['cp','orders','backlog','lfl','collection','asas','ias','intake'].includes(source)||!automationPublicFieldName(field))return res.json({source,field,values:[]});const rows=await automationSourceRows(req.currentUser.id,req.currentUser,source,null),seen=new Set(),values=[];for(const row of rows){const raw=automationFieldValue(row,field),value=automationComparableValue(raw).trim();if(!value||seen.has(value))continue;seen.add(value);values.push(value);if(values.length>=300)break;}values.sort(BLBusinessRules.compareChronologicalValues);res.set('Cache-Control','no-store').json({source,field,values,truncated:seen.size>=300});}catch(err){automationError(res,err,'Alan değerleri okunamadı.');}
});
app.post('/api/automations/recipes', userAccess.requireArea('automations'), express.json({limit:'2mb'}), (req,res) => {try{const value=automationNormalizePayload(req.body||{},req.currentUser.id),saved=automationRecipeStore.createRecipe(req.currentUser.id,value);userAccess.appendAudit(req.currentUser,'AUTOMATION_CREATE',saved.result.id,{name:saved.result.name,purpose:saved.result.purpose,source:saved.result.source,steps:saved.result.steps.length});res.status(201).json({ok:true,recipe:saved.result,state:automationState(req.currentUser.id,req.currentUser)});}catch(err){automationError(res,err,'Otomasyon oluşturulamadı.');}});
app.put('/api/automations/recipes/:id', userAccess.requireArea('automations'), express.json({limit:'2mb'}), (req,res) => {try{const value=automationNormalizePayload(req.body||{},req.currentUser.id),saved=automationRecipeStore.updateRecipe(req.currentUser.id,req.params.id,value);userAccess.appendAudit(req.currentUser,'AUTOMATION_UPDATE',saved.result.id,{name:saved.result.name,purpose:saved.result.purpose,source:saved.result.source,steps:saved.result.steps.length});res.json({ok:true,recipe:saved.result,state:automationState(req.currentUser.id,req.currentUser)});}catch(err){automationError(res,err,'Otomasyon güncellenemedi.');}});
app.delete('/api/automations/recipes/:id', userAccess.requireArea('automations'), (req,res) => {try{const saved=automationRecipeStore.deleteRecipe(req.currentUser.id,req.params.id);userAccess.appendAudit(req.currentUser,'AUTOMATION_DELETE',saved.result.id,{name:saved.result.name});res.json({ok:true,state:automationState(req.currentUser.id,req.currentUser)});}catch(err){automationError(res,err,'Otomasyon silinemedi.');}});
app.post('/api/automations/email-groups', userAccess.requireArea('automations'), userAccess.requireModerator, express.json({limit:'512kb'}), (req,res) => {try{const saved=automationRecipeStore.replaceEmailGroups(req.body&&req.body.groups,req.currentUser);userAccess.appendAudit(req.currentUser,'AUTOMATION_EMAIL_GROUPS_UPDATE','email-groups',{groups:saved.result.length});res.json({ok:true,state:automationState(req.currentUser.id,req.currentUser)});}catch(err){automationError(res,err,'E-posta grupları kaydedilemedi.');}});

app.get('/api/automations/mail-drafts/:filename', userAccess.requireArea('automations'), (req,res) => {const full=automationEmail.draftPath(req.params.filename,req.currentUser.id,'automation');if(!full)return res.status(404).json({error:'E-posta taslağı bulunamadı.',code:'AUTOMATION_DRAFT_NOT_FOUND'});res.download(full,path.basename(full));});
app.get('/api/automations/browser/status', userAccess.requireArea('automations'), async (req,res) => {try{res.set('Cache-Control','no-store').json({ok:true,status:await agentBrowserConnector.status(req.currentUser.id)});}catch(err){automationError(res,err,'Edge bağlantı durumu okunamadı.');}});
app.post('/api/automations/browser/prepare-existing-edge', userAccess.requireArea('automations'), async (req,res) => {try{const result=agentBrowserConnector.openExistingEdgeDebugSetup();userAccess.appendAudit(req.currentUser,'AUTOMATION_BROWSER_EXISTING_EDGE_SETUP','edge',{userDataDir:result.userDataDir});res.json({ok:true,result,status:await agentBrowserConnector.status(req.currentUser.id)});}catch(err){automationError(res,err,'Mevcut Edge profili bağlantı ekranı açılamadı.');}});
app.post('/api/automations/browser/open', userAccess.requireArea('automations'), express.json({limit:'32kb'}), async (req,res) => {try{const result=await agentBrowserConnector.openConnection(req.currentUser.id,String(req.body&&req.body.url||''));userAccess.appendAudit(req.currentUser,'AUTOMATION_BROWSER_OPEN',result.url,{openMode:result.openMode});res.json({ok:true,result});}catch(err){automationError(res,err,'Web sekmesi açılamadı.');}});
app.post('/api/automations/browser/record/start', userAccess.requireArea('automations'), express.json({limit:'32kb'}), async (req,res) => {try{const recording=await agentBrowserConnector.startRecording(req.currentUser.id,String(req.body&&req.body.url||''));userAccess.appendAudit(req.currentUser,'AUTOMATION_RECORD_START',recording.id,{url:recording.url});res.json({ok:true,recording});}catch(err){automationError(res,err,'Otomasyon kaydı başlatılamadı.');}});
app.get('/api/automations/browser/record/:id', userAccess.requireArea('automations'), async (req,res) => {try{res.set('Cache-Control','no-store').json({ok:true,recording:await agentBrowserConnector.recordingState(req.currentUser.id,req.params.id)});}catch(err){automationError(res,err,'Otomasyon kaydı okunamadı.');}});
app.post('/api/automations/browser/record/:id/stop', userAccess.requireArea('automations'), async (req,res) => {try{const recording=await agentBrowserConnector.stopRecording(req.currentUser.id,req.params.id);userAccess.appendAudit(req.currentUser,'AUTOMATION_RECORD_STOP',recording.id,{url:recording.url,steps:recording.steps.length});res.json({ok:true,recording});}catch(err){automationError(res,err,'Otomasyon kaydı durdurulamadı.');}});
app.post('/api/automations/browser/settings', userAccess.requireArea('automations'), userAccess.requireModerator, express.json({limit:'32kb'}), (req,res) => {try{const saved=agentBrowserSettings.saveSettings(req.body||{},req.currentUser);userAccess.appendAudit(req.currentUser,'AUTOMATION_BROWSER_SETTINGS_UPDATE','browser',{allowedHosts:saved.allowedHosts});res.json({ok:true,browser:{...saved,canConfigure:true,managedPort:agentBrowserConnector.managedCdpPort()},state:automationState(req.currentUser.id,req.currentUser)});}catch(err){automationError(res,err,'Browser ayarları kaydedilemedi.');}});
app.post('/api/automations/recipes/:id/preview', userAccess.requireArea('automations'), async (req,res) => {
  try{const recipe=automationRecipeStore.recipeForOwner(req.currentUser.id,req.params.id);if(!recipe)return res.status(404).json({error:'Otomasyon bulunamadı.',code:'AUTOMATION_NOT_FOUND'});const assertAuthority=createAutomationAuthority(req.currentUser.id,req.currentUser,recipe,{request:req,allowDisabled:true});assertAuthority();const data=await automationDataset(req.currentUser.id,req.currentUser,recipe,assertAuthority);assertAuthority();if(recipe.source!=='manual'&&!data.matched&&!(data.change&&data.change.configured))throw Object.assign(new Error('Filtrelere uyan kayıt bulunamadı.'),{code:'AUTOMATION_NO_MATCH',statusCode:409});const run=automationRecipeStore.createRun(req.currentUser.id,recipe,{dryRun:true,source:recipe.source,matched:data.matched}).result;const result=await automationExecute(req.currentUser.id,req.currentUser,recipe,{dryRun:true,trigger:'manual',dataset:data,assertAuthority});if(data.fieldCheck)result.fieldCheck=data.fieldCheck;automationRecipeStore.updateRun(req.currentUser.id,run.id,{status:'dry_run',processed:result.willProcess||0,failed:0,result,message:'Dry Run başarılı.',finishedAt:new Date().toISOString()});userAccess.appendAudit(req.currentUser,'AUTOMATION_DRY_RUN',recipe.id,{name:recipe.name,purpose:recipe.purpose,source:recipe.source,matched:data.matched});const previewToken=automationPreviewCachePut(req.currentUser.id,recipe,data,assertAuthority.stamp);res.json({ok:true,preview:result,previewToken,state:automationState(req.currentUser.id,req.currentUser)});}catch(err){automationError(res,err,'Otomasyon ön izlemesi oluşturulamadı.');}
});
app.post('/api/automations/recipes/:id/run', userAccess.requireArea('automations'), express.json({limit:'16kb'}), async (req,res) => {
  let run=null,recipe=null;try{recipe=automationRecipeStore.recipeForOwner(req.currentUser.id,req.params.id);if(!recipe)return res.status(404).json({error:'Otomasyon bulunamadı.',code:'AUTOMATION_NOT_FOUND'});if(recipe.enabled===false)throw Object.assign(new Error('Otomasyon devre dışı.'),{code:'AUTOMATION_DISABLED',statusCode:409});const assertAuthority=createAutomationAuthority(req.currentUser.id,req.currentUser,recipe,{request:req});assertAuthority();const cached=automationPreviewCacheTake(req.body&&req.body.previewToken,req.currentUser.id,recipe),data=cached||await automationDataset(req.currentUser.id,req.currentUser,recipe,assertAuthority);assertAuthority();if(recipe.source!=='manual'&&!data.matched&&!(data.change&&data.change.configured))throw Object.assign(new Error('Filtrelere uyan kayıt bulunamadı.'),{code:'AUTOMATION_NO_MATCH',statusCode:409});run=automationRecipeStore.createRun(req.currentUser.id,recipe,{dryRun:false,source:recipe.source,matched:data.matched,trigger:'manual'}).result;userAccess.appendAudit(req.currentUser,'AUTOMATION_RUN_START',recipe.id,{name:recipe.name,purpose:recipe.purpose,source:recipe.source,matched:data.matched});const result=await automationExecute(req.currentUser.id,req.currentUser,recipe,{dryRun:false,trigger:'manual',dataset:data,assertAuthority});if(result.changeBaseline&&!result.failed&&result.outcome!=='partial')automationRecipeStore.setChangeBaseline(req.currentUser.id,recipe.id,result.changeBaseline);const finished=automationRecipeStore.updateRun(req.currentUser.id,run.id,{status:result.outcome==='partial'?'partial':result.failed?'failed':'completed',processed:Number(result.processed)||0,failed:Number(result.failed)||0,result,message:result.failed?`${result.failed} kayıt başarısız.`:'Otomasyon tamamlandı.',finishedAt:new Date().toISOString()}).result;userAccess.appendAudit(req.currentUser,'AUTOMATION_RUN_FINISH',recipe.id,{runId:run.id,processed:finished.processed,failed:finished.failed,status:finished.status});automationSignalNotice(req.currentUser.id,result);res.json({ok:!result.failed,result,run:finished,state:automationState(req.currentUser.id,req.currentUser)});}catch(err){if(run){try{automationRecipeStore.updateRun(req.currentUser.id,run.id,{status:'failed',message:err.message,failed:1,finishedAt:new Date().toISOString(),result:err.details||null});}catch(err2){logRuntimeFailure('automationUpdateRunFailed',err2);}userAccess.appendAudit(req.currentUser,'AUTOMATION_RUN_FAIL',recipe&&recipe.id||'',{runId:run.id,error:err.message,code:err.code||'AUTOMATION_FAILED'});}automationError(res,err,'Otomasyon çalıştırılamadı.');}
});

/* v6.36 — Kaçırılan tetik uçları. Açılışta istemci pending-triggers'ı sorar;
   kullanıcı çalıştır ya da atla der. Sessiz geç gönderim yok. */
/* v6.41 — YERLEŞİK WEB BETİKLERİ.
   Dış sitelerle konuşan gömülü akışlar (PLM görsel indirme/küçültme, QTX
   indirme) artık Terminal'den düzenlenebiliyor. Yetki MODERATÖR: bu kod dış
   sitelerde oturum açmış tarayıcıda çalışır, Terminal'in kendisiyle aynı
   sınırda olmalı. */
app.get('/api/web-scripts', userAccess.requireModerator, (req,res) => {
  try{
    res.set('Cache-Control','no-store').json({
      ok:true,
      scripts:webScriptRegistry.publicList(),
      maxBytes:webScriptStore.MAX_CODE_BYTES,
    });
  }catch(err){ automationError(res,err,'Web betikleri okunamadı.'); }
});
app.post('/api/web-scripts/:id', userAccess.requireModerator, express.json({limit:'1mb'}), (req,res) => {
  try{
    const entry=webScriptRegistry.byId(req.params.id);
    if(!entry)return res.status(404).json({error:'Web betiği bulunamadı.',code:'WEB_SCRIPT_NOT_FOUND'});
    const saved=webScriptStore.saveOverride(entry.id,req.body&&req.body.code,req.currentUser);
    userAccess.appendAudit(req.currentUser,'WEB_SCRIPT_SAVE',entry.id,{revision:saved&&saved.revision});
    res.json({ok:true,scripts:webScriptRegistry.publicList()});
  }catch(err){ automationError(res,err,'Web betiği kaydedilemedi.'); }
});
// Fabrika koduna dönüş. Kullanıcının yazdığı sürüm silinir; koddaki fabrika
// hâli hiç değişmediği için bu her zaman çalışır.
app.post('/api/web-scripts/:id/reset', userAccess.requireModerator, (req,res) => {
  try{
    const entry=webScriptRegistry.byId(req.params.id);
    if(!entry)return res.status(404).json({error:'Web betiği bulunamadı.',code:'WEB_SCRIPT_NOT_FOUND'});
    const cleared=webScriptStore.clearOverride(entry.id);
    userAccess.appendAudit(req.currentUser,'WEB_SCRIPT_RESET',entry.id,{cleared});
    res.json({ok:true,cleared,scripts:webScriptRegistry.publicList()});
  }catch(err){ automationError(res,err,'Web betiği sıfırlanamadı.'); }
});
// Kaydetmeden önce sözdizimi denetimi. Bozuk betik kaydedilirse hata ancak dış
// siteye gidildiğinde ortaya çıkar ve akış sessizce bozulur.
app.post('/api/web-scripts/:id/validate', userAccess.requireModerator, express.json({limit:'1mb'}), (req,res) => {
  try{
    const check=webScriptStore.validateCode(req.body&&req.body.code);
    res.json({ok:true,valid:check.ok,error:check.ok?'':check.error});
  }catch(err){ automationError(res,err,'Web betiği doğrulanamadı.'); }
});

app.get('/api/automations/pending-triggers', userAccess.requireArea('automations'), (req,res) => {
  try{ res.set('Cache-Control','no-store').json({ok:true,pending:automationMissedTriggers(req.currentUser.id)}); }
  catch(err){ automationError(res,err,'Bekleyen otomasyon tetikleri okunamadı.'); }
});
app.post('/api/automations/pending-triggers/skip', userAccess.requireArea('automations'), express.json({limit:'32kb'}), (req,res) => {
  try{
    const wanted=new Set((Array.isArray(req.body&&req.body.recipeIds)?req.body.recipeIds:[]).map(v=>String(v)));
    const skipped=[];
    for(const item of automationMissedTriggers(req.currentUser.id)){
      if(wanted.size&&!wanted.has(item.recipeId))continue;
      // Atlamak = o tetiği çalışmış saymak; böylece bir daha sorulmaz.
      const recipe=automationRecipeStore.recipeForOwner(req.currentUser.id,item.recipeId);
      if(recipe&&automationRecipeStore.markSchedule(req.currentUser.id,item.recipeId,item.key,{expectedRecipeRevision:recipe.revision,strict:true,allowMissed:true,skip:true}).result)skipped.push(item.recipeId);
    }
    userAccess.appendAudit(req.currentUser,'AUTOMATION_MISSED_SKIP','pending',{recipes:skipped});
    res.json({ok:true,skipped,pending:automationMissedTriggers(req.currentUser.id)});
  }catch(err){ automationError(res,err,'Bekleyen tetikler atlanamadı.'); }
});
app.post('/api/automations/pending-triggers/run', userAccess.requireArea('automations'), express.json({limit:'32kb'}), async (req,res) => {
  try{
    const wanted=new Set((Array.isArray(req.body&&req.body.recipeIds)?req.body.recipeIds:[]).map(v=>String(v)));
    const results=[];
    for(const item of automationMissedTriggers(req.currentUser.id)){
      if(wanted.size&&!wanted.has(item.recipeId))continue;
      const recipe=automationRecipeStore.recipeForOwner(req.currentUser.id,item.recipeId);
      if(!recipe)continue;
      try{const result=await automationScheduledRunner(req.currentUser,recipe,item.key,{allowMissed:true});results.push({recipeId:recipe.id,name:recipe.name,...result});}
      catch(err){results.push({recipeId:recipe.id,name:recipe.name,status:err.details?.automationReceipt?'partial':'failed',code:err.code||'AUTOMATION_FAILED'});}
    }
    userAccess.appendAudit(req.currentUser,'AUTOMATION_MISSED_RUN','pending',{results:results.map(r=>({id:r.recipeId,status:r.status}))});
    res.json({ok:true,results,pending:automationMissedTriggers(req.currentUser.id),state:automationState(req.currentUser.id,req.currentUser)});
  }catch(err){ automationError(res,err,'Kaçırılan tetikler çalıştırılamadı.'); }
});

const automationScheduleService=require('./lib/automation-schedule-service');
function automationScheduleKey(recipe,now=new Date(),grant=null){return automationScheduleService.automationScheduleKey(recipe,now,grant);}
/* ===================================================================
   v6.36 — KAÇIRILAN TETİKLER (zamanlama kararı "B+C")
   Sunucu son pencere kapanınca kendini kapattığı için (AUTO_EXIT), planlı bir
   otomasyonun saatinde uygulama açık olmayabilir. Eski davranış TUTARSIZDI:
   aynı gün geç açılırsa tetik SESSİZCE geç çalışıyor (Pazartesi 23:50'de
   09:00'ın e-postası gidiyordu), farklı gün açılırsa SESSİZCE kayboluyordu.
   İkisi de kötü: geç gönderim kullanıcıyı habersiz yakalar, kayıp gönderim ise
   hiç fark edilmez.
   Yeni davranış: kısa bir tolerans penceresi içinde kalan tetik normal çalışır;
   penceresi geçmiş tetik ÇALIŞTIRILMAZ, "kaçırıldı" olarak işaretlenir ve
   kullanıcıya açılışta sorulur (çalıştır / atla).
   =================================================================== */
const AUTOMATION_GRACE_MINUTES = 90;
const AUTOMATION_MISSED_LOOKBACK_DAYS = 14;
// Bir tarifin ŞU ANA KADAR gerçekleşmiş olması gereken EN SON tetiğini bulur.
// Geriye doğru gün gün bakar; interval kipi kendi son çalışmasına göre işlediği
// için burada kapsam dışıdır (kaçırma kavramı orada anlamsız).
function automationDueOccurrence(recipe,now=new Date(),grant=null){return automationScheduleService.automationDueOccurrence(recipe,now,grant);}
function automationIsWithinGrace(occurrence){return automationScheduleService.automationIsWithinGrace(occurrence);}
// Sahibi için bekleyen (kaçırılmış) tetikleri listeler.
function automationMissedTriggers(ownerId, now = new Date()) {
  const out = [];
  const state=automationRecipeStore.loadStore();
  for (const recipe of state.recipes) {
    if (String(recipe.ownerId || '') !== String(ownerId || '')) continue;
    const occurrence = automationDueOccurrence(recipe, now,null);
    if (!occurrence) continue;
    if (recipe.schedule && recipe.schedule.lastKey === occurrence.key) continue;
    if (automationIsWithinGrace(occurrence)) continue; // birazdan normal akışta çalışacak
    out.push({
      recipeId: recipe.id,
      name: recipe.name,
      key: occurrence.key,
      dueAt: occurrence.dueAt.toISOString(),
      lateMinutes: occurrence.lateMinutes,
    });
  }
  return out.sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));
}
let automationSchedulerBusy=false;
async function runScheduledAutomations(){
 if(automationSchedulerBusy)return;automationSchedulerBusy=true;
 try{automationRecipeStore.reconcileScheduleReservations();const now=new Date(),profiles=userAccess.allPublicProfiles(),state=automationRecipeStore.loadStore();
  for(const recipe of state.recipes){const grant=null,key=automationScheduleKey(recipe,now,grant);if(!key||recipe.schedule.lastKey===key)continue;
   const occurrence=automationDueOccurrence(recipe,now,grant);if(occurrence?.key===key&&!automationIsWithinGrace(occurrence))continue;
   const profile=profiles.find(p=>p.id===recipe.ownerId&&p.enabled!==false);if(!profile)continue;
   try{const result=await automationScheduledRunner(profile,recipe,key,{now});userAccess.appendAudit(profile,'AUTOMATION_SCHEDULE_RUN',recipe.id,{key,...result});}
   catch(err){userAccess.appendAudit(profile,'AUTOMATION_SCHEDULE_FAIL',recipe.id,{key,code:err.code||'AUTOMATION_FAILED'});}
  }
 }finally{automationSchedulerBusy=false;}
}

// ---- Shared quotation records ----
// Every signed-in user can view every quotation. Editing is limited to the
// owner, explicitly assigned editors, and the Moderator. The server is the
// authority; browser localStorage is used only as a migration/fallback cache.
/* ===================================================================
   ÜRETİCİ E-POSTA GRUPLARI (v7.32) — ORTAK ALAN

   Veri tüm kullanıcılara açıktır (talep: "herkesin girdiği veri ortak alanda
   görünür durumda olsun"). Değiştirme yalnız Moderatörün verdiği ortak ayar
   yetkisiyle (manageBusinessRules) yapılır. Yazma işlemleri KAYIT BAZLI KİLİTLE korunur ve
   kilit SUNUCUDA doğrulanır (§32): istemcinin kendini kilit sahibi ilan
   etmesi yeterli değildir.
   =================================================================== */
function emailGroupsActor(req) {
  const profile = req.currentUser || {};
  return { id: String(profile.id || ''), name: String(profile.displayName || profile.username || '') };
}
function emailGroupsRespond(res, payload) {
  loadOverrides(); // legacy exceptions reach cards before the response
  res.set('Cache-Control', 'no-store').json({ ok: true, ...payload, ...emailGroupsStore.publicStore() });
}
app.get('/api/email-groups', (req, res) => {
  try { loadOverrides(); res.set('Cache-Control', 'no-store').json({ ok: true, currentUserId: emailGroupsActor(req).id, ...emailGroupsStore.publicStore() }); }
  catch (err) { apiError(res, err, 'E-posta grupları okunamadı.'); }
});
app.put('/api/email-groups/headings/:kind', userAccess.requirePermission('manageBusinessRules'), express.json({ limit: '1mb' }), (req, res) => {
  try {
    const body = req.body || {};
    emailGroupsStore.replaceHeadings(req.params.kind, body.items, body.expectedRevision);
    userAccess.appendAudit(req.currentUser, 'EMAIL_GROUP_HEADINGS_UPDATED', String(req.params.kind), { count: (body.items || []).length });
    publishSharedMasterChange('emailGroups', req);
    emailGroupsRespond(res, {});
  } catch (err) { apiError(res, err, 'Başlıklar kaydedilemedi.'); }
});
app.post('/api/email-groups/records', userAccess.requirePermission('manageBusinessRules'), express.json({ limit: '1mb' }), (req, res) => {
  try {
    const body = req.body || {};
    const result = emailGroupsStore.createRecord(body.record, emailGroupsActor(req), body.expectedRevision);
    userAccess.appendAudit(req.currentUser, 'EMAIL_GROUP_RECORD_CREATED', result.record.id, { manufacturer: result.record.manufacturer });
    publishSharedMasterChange('emailGroups', req);
    emailGroupsRespond(res, { record: result.record });
  } catch (err) { apiError(res, err, 'E-posta kaydı eklenemedi.'); }
});
/* v7.35 — Prepare E-Mail kayıtlarının ortak alana taşınması. Aday listesi
   istemciden gelir (kullanıcının kendi çalışma alanında durur, sunucu okuyamaz);
   birleştirme kararını SUNUCU verir ve tek yazma işleminde uygular. */
app.post('/api/email-groups/import', userAccess.requirePermission('manageBusinessRules'), express.json({ limit: '4mb' }), (req, res) => {
  try {
    const body = req.body || {};
    const result = emailGroupsStore.importRecords(body.records, emailGroupsActor(req), body.expectedRevision);
    userAccess.appendAudit(req.currentUser, 'EMAIL_GROUP_RECORDS_IMPORTED', 'prepare-email', {
      added: result.summary.added.length, filled: result.summary.filled.length,
      conflicts: result.summary.conflicts.length, locked: result.summary.locked.length,
      unchanged: result.summary.unchanged.length,
    });
    if (result.summary.added.length || result.summary.filled.length) publishSharedMasterChange('emailGroups', req);
    emailGroupsRespond(res, { summary: result.summary });
  } catch (err) { apiError(res, err, 'Prepare E-Mail kayıtları taşınamadı.'); }
});
/* v7.0.229 — Üreticiler: kartı olmayan ASAS üreticileri için TAM ASAS adıyla
   kart açma ve ASAS'ta karşılığı olmayan kartı bir ASAS adına bağlama. Aday
   ASAS adları istemcinin yüklü Orders verisinden gelir; birleştirme kararını
   sunucu verir ve mevcut kartın üzerine yazmaz. */
app.post('/api/email-groups/asas-cards', userAccess.requirePermission('manageBusinessRules'), express.json({ limit: '4mb' }), (req, res) => {
  try {
    const result = emailGroupsStore.createFromAsas((req.body || {}).records, emailGroupsActor(req));
    userAccess.appendAudit(req.currentUser, 'MANUFACTURER_CARDS_CREATED', 'asas', { added: result.summary.added.length, unchanged: result.summary.unchanged.length });
    if (result.summary.added.length) publishSharedMasterChange('emailGroups', req);
    emailGroupsRespond(res, { summary: result.summary });
  } catch (err) { apiError(res, err, 'Üretici kartları oluşturulamadı.'); }
});
/* Üretici kartlarının ülke / üretim alanı, Üreticiler sayfasındaki Yenile ile
   database'den (siparişlerden) eşlenir; elle tanımlanmış üreticiye dokunulmaz.
   Adaylar istemcinin yüklü Orders verisinden gelir; kurallar classifyRecords'tadır. */
app.post('/api/email-groups/classify', userAccess.requirePermission('manageBusinessRules'), express.json({ limit: '4mb' }), (req, res) => {
  try {
    const result = emailGroupsStore.classifyRecords((req.body || {}).records, emailGroupsActor(req));
    if (result.changed) {
      userAccess.appendAudit(req.currentUser, 'MANUFACTURER_CARDS_CLASSIFIED', 'asas', { updated: result.summary.updated.length, locked: result.summary.locked.length });
      publishSharedMasterChange('emailGroups', req);
    }
    emailGroupsRespond(res, { summary: result.summary });
  } catch (err) { apiError(res, err, 'Üretici kartlarının ülke ve üretim alanı güncellenemedi.'); }
});
app.post('/api/email-groups/records/:id/link', userAccess.requirePermission('manageBusinessRules'), express.json({ limit: '256kb' }), (req, res) => {
  try {
    const result = emailGroupsStore.linkRecord(req.params.id, (req.body || {}).name, emailGroupsActor(req));
    userAccess.appendAudit(req.currentUser, 'MANUFACTURER_CARD_LINKED', req.params.id, { manufacturer: result.record && result.record.manufacturer });
    publishSharedMasterChange('emailGroups', req);
    emailGroupsRespond(res, { record: result.record });
  } catch (err) { apiError(res, err, 'Üretici kartı ASAS adına bağlanamadı.'); }
});
app.put('/api/email-groups/records/:id', userAccess.requirePermission('manageBusinessRules'), express.json({ limit: '1mb' }), (req, res) => {
  try {
    const body = req.body || {};
    const result = emailGroupsStore.updateRecord(req.params.id, body.record, emailGroupsActor(req), body.expectedRevision);
    userAccess.appendAudit(req.currentUser, 'EMAIL_GROUP_RECORD_UPDATED', req.params.id, { manufacturer: result.record.manufacturer });
    publishSharedMasterChange('emailGroups', req);
    emailGroupsRespond(res, { record: result.record });
  } catch (err) { apiError(res, err, 'E-posta kaydı kaydedilemedi.'); }
});
app.delete('/api/email-groups/records/:id', userAccess.requirePermission('manageBusinessRules'), express.json({ limit: '256kb' }), (req, res) => {
  try {
    emailGroupsStore.deleteRecord(req.params.id, emailGroupsActor(req), (req.body || {}).expectedRevision);
    userAccess.appendAudit(req.currentUser, 'EMAIL_GROUP_RECORD_DELETED', req.params.id, {});
    publishSharedMasterChange('emailGroups', req);
    emailGroupsRespond(res, { deleted: true });
  } catch (err) { apiError(res, err, 'E-posta kaydı silinemedi.'); }
});
/* Kilit al / tazele. Aynı uç kalp atışı olarak da kullanılır: düzenleme
   penceresi açık kaldıkça kilit tazelenir, kapanınca kendiliğinden düşer. */
app.post('/api/email-groups/records/:id/lock', userAccess.requirePermission('manageBusinessRules'), express.json({ limit: '256kb' }), (req, res) => {
  try {
    const result = emailGroupsStore.acquireLock(req.params.id, emailGroupsActor(req));
    liveEvents.notifyChange('emailGroups', requestClientId(req), null);
    emailGroupsRespond(res, { record: result.record });
  } catch (err) { apiError(res, err, 'Kayıt düzenlemeye alınamadı.'); }
});
/* Tarayıcı kapanırken navigator.sendBeacon YALNIZ POST gönderebilir; kilidi
   bırakmanın son şansı budur. Ulaşmazsa sunucudaki kilit süresi zaten düşürür. */
app.post('/api/email-groups/records/:id/lock-release', (req, res) => {
  try { emailGroupsStore.releaseLock(req.params.id, emailGroupsActor(req)); res.json({ ok: true }); }
  catch (_) { res.json({ ok: false }); }
});
app.delete('/api/email-groups/records/:id/lock', express.json({ limit: '256kb' }), (req, res) => {
  try {
    const result = emailGroupsStore.releaseLock(req.params.id, emailGroupsActor(req));
    liveEvents.notifyChange('emailGroups', requestClientId(req), null);
    emailGroupsRespond(res, { record: result.record });
  } catch (err) { apiError(res, err, 'Kilit bırakılamadı.'); }
});

// Ekip: istemciye yalnız üyeler ve revizyon gider (salt okunur görünüm + çakışma denetimi).
function publicQuotationTeam() { const team = quotationStore.loadTeam(); return { members: team.members, _revision: team._revision }; }
app.get('/api/quotations', userAccess.requireCapability('QUOTATIONS.VIEW'), (req, res) => {
  touchQuotationLiveUser(req.currentUser.id);
  const store = quotationsVisibleTo(req.currentUser);
  const profiles = userAccess.allPublicProfiles().filter(profile => profile.enabled !== false).map(profile => ({
    id: profile.id, displayName: profile.displayName, username: profile.username, role: profile.role,
  }));
  // İstemci düzenleme hakkını sunucuyla aynı kuralla hesaplasın diye kullanıcının Koleksiyon izinleri gider.
  const collectionAccess = Object.fromEntries(quotationCollectionAccessMap(req.currentUser));
  res.json({ requests: store.requests, revision: store._revision, profiles, currentUserId: req.currentUser.id, team: publicQuotationTeam(), collectionAccess });
});
app.post('/api/quotations/import', userAccess.requireCapability('QUOTATIONS.CREATE'), express.json({ limit: '100mb' }), (req, res) => {
  try {
    // Her kullanıcının eski tarayıcı önbelleği yalnız o kullanıcıya ait kayıtlar
    // içerir. Ortak depoya geçişte bunları mevcut kayıtlara güvenli biçimde ekle;
    // importLegacy sahipliği oturumdaki kullanıcıya sabitler ve aynı ID'yi atlar.
    const result = quotationStore.importLegacy(req.currentUser, req.body && req.body.requests);
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_IMPORT', 'quotations', { imported: result.imported });
    res.json({ ok: true, imported: result.imported, requests: quotationsVisibleTo(req.currentUser).requests });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_IMPORT_FAILED' });
  }
});
app.post('/api/quotations', userAccess.requireCapability('QUOTATIONS.CREATE'), express.json({ limit: '100mb' }), async (req, res) => {
  try {
    const source = req.body && req.body.source === 'cp' ? 'cp' : 'collection';
    if (!userAccess.hasArea(req.currentUser, source === 'cp' ? 'cp' : 'koleksiyon')) return res.status(403).json({ error: 'Bu quotation kaynağına erişim yetkiniz bulunmuyor.', code: 'ACCESS_AREA_REQUIRED' });
    const request = await withQuotationWriteRetry(() => quotationStore.createRequest(req.currentUser, req.body || {}), { attempts: 6 });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_CREATE', request.id, { source: request.source, items: request.items.length });
    res.status(201).json({ ok: true, request });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_CREATE_FAILED' });
  }
});
/* Fiyat Masası ekibi: yalnız Moderatör değiştirir (quotations-store.setTeam).
   Yetki dinamik hesaplanır; kayıtlara toplu yazım yoktur. İstemciler paylaşılan
   'quotation' revizyonuyla listeyi ve ekibi yeniden okur. Bu rota '/api/quotations/:id'
   PUT rotasından ÖNCE kayıtlı olmalıdır; aksi hâlde 'team' kayıt kimliği sayılır. */
app.put('/api/quotations/team', userAccess.requireCapability('QUOTATIONS.VIEW'), express.json({ limit: '64kb' }), async (req, res) => {
  try {
    const validUserIds = userAccess.allPublicProfiles().filter(profile => profile.enabled !== false).map(profile => profile.id);
    // Ortak klasör ayarlıysa ekip hub'daki yetkili kopyaya yazılır; diğer kurulumlar yoklamada alır.
    const sharedRoot = trialWritePolicy.isConfirmed() ? (await syncSettings.read()).sharedSyncRoot : '';
    const team = quotationStore.setTeam(req.currentUser, req.body && req.body.members, validUserIds, req.body && req.body.revision, { sharedRoot });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_TEAM', 'quotations', { members: team.members, revision: team._revision });
    res.json({ ok: true, team: { members: team.members, _revision: team._revision } });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_TEAM_FAILED' });
  }
});
app.put('/api/quotations/:id', userAccess.requireCapability('QUOTATIONS.EDIT'), express.json({ limit: '100mb' }), async (req, res) => {
  try {
    const request = await withQuotationWriteRetry(() => quotationStore.updateRequest(req.currentUser, req.params.id, req.body || {}), { attempts: 6 });
    if (!request) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_UPDATE', request.id, { items: request.items.length });
    res.json({ ok: true, request });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_UPDATE_FAILED' });
  }
});
app.patch('/api/quotations/:id/status', userAccess.requireCapability('QUOTATIONS.EDIT'), express.json({ limit: '64kb' }), async (req, res) => {
  try {
    const request = await withQuotationWriteRetry(() => quotationStore.setStatus(req.currentUser, req.params.id, req.body && req.body.status));
    if (!request) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_STATUS', request.id, { status: request.status });
    res.json({ ok: true, request });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_STATUS_FAILED' });
  }
});
app.patch('/api/quotations/:id/label', userAccess.requireCapability('QUOTATIONS.EDIT'), express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const patch = {};
    if (Object.prototype.hasOwnProperty.call(body, 'name')) patch.name = body.name;
    if (Object.prototype.hasOwnProperty.call(body, 'color')) patch.color = body.color;
    const request = await withQuotationWriteRetry(() => quotationStore.setLabel(req.currentUser, req.params.id, patch));
    if (!request) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_LABEL', request.id, { name: request.name, color: request.color });
    res.json({ ok: true, request });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_LABEL_FAILED' });
  }
});
/* Fiyat Defteri — tek satır olayı. Fiyat/onay/drop bütün talebi yeniden
   göndermez; yalnız bu satırın değişikliği deftere yazılır (bkz.
   quotation-ledger.js). Onayın kaldırdığı diğer satırlar `affected` ile döner. */
app.post('/api/quotations/:id/lines/batch',userAccess.requireCapability('QUOTATIONS.EDIT'),express.json({limit:'8mb'}),async(req,res)=>{
  try{
    const assertAuthority=()=>{
      const profile=userAccess.sessionProfile(req);
      if(!profile||!userAccess.hasCapability(profile,'QUOTATIONS.EDIT'))throw Object.assign(new Error('Güncel fiyat düzenleme yetkisi gerekli. / Current price edit permission is required.'),{code:'QUOTATION_EDIT_DENIED',statusCode:403});
      const current=quotationStore.loadStore().requests.find(item=>item.id===req.params.id);
      if(current&&!quotationStore.canEdit(profile,current))throw Object.assign(new Error('Güncel fiyat düzenleme yetkisi gerekli. / Current price edit permission is required.'),{code:'QUOTATION_EDIT_DENIED',statusCode:403});
      req.currentUser=profile;
    };
    const result=await quotationStore.mutateAgent(options=>{
      assertAuthority();return quotationStore.patchLines(req.currentUser,req.params.id,req.body?.changes,{...options,assertAuthority,source:req.body?.source});
    });
    if(!result)return res.status(404).json({error:'Quotation satırı bulunamadı. / Quotation line not found.',code:'QUOTATION_LINE_NOT_FOUND'});
    if(result.changed){void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));userAccess.appendAudit(req.currentUser,'QUOTATION_PRICE_BATCH',result.request.id,{lines:result.outcomes.length,revision:result.revision});}
    res.json(result);
  }catch(error){res.status(error.statusCode||500).json({error:error.message,code:error.code||'QUOTATION_BATCH_FAILED'});}
});
app.patch('/api/quotations/:id/lines/:lineId', userAccess.requireCapability('QUOTATIONS.EDIT'), express.json({ limit: '64kb' }), async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await withQuotationWriteRetry(() => quotationStore.patchLine(req.currentUser, req.params.id, req.params.lineId, body));
    if (!result) return res.status(404).json({ error: 'Quotation satırı bulunamadı.', code: 'QUOTATION_LINE_NOT_FOUND' });
    if (result.changed) {
      void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
      userAccess.appendAudit(req.currentUser, 'QUOTATION_LINE', result.request.id, { lineId: result.line && result.line.id, fields: Object.keys(body).filter(key => ['price', 'approved', 'dropped'].includes(key)), affected: result.affected.map(item => item.id) });
    }
    res.json({ ok: true, request: result.request, affected: result.affected, changed: result.changed, conflict: result.conflict });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_LINE_FAILED' });
  }
});
// Koleksiyon'da silinen / kutudan geri yüklenen modeller Fiyat Masası'na yansır (quotations-store setCollectionRowsRemoved).
app.post('/api/quotations/collection-rows', userAccess.requireCapability('QUOTATIONS.EDIT'), express.json({ limit: '4mb' }), async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const result = await withQuotationWriteRetry(() => quotationStore.setCollectionRowsRemoved(req.currentUser, body.groups, body.removed === true));
    const visible = result.requests.filter(request => quotationVisibility.visibleTo(req.currentUser, request));
    if (result.changed) {
      void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
      userAccess.appendAudit(req.currentUser, body.removed === true ? 'QUOTATION_COLLECTION_ROWS_REMOVED' : 'QUOTATION_COLLECTION_ROWS_RESTORED', 'quotations', { requests: result.changed, lines: result.lines, models: result.models });
    }
    res.json({ ok: true, requests: visible, changed: result.changed, lines: result.lines, models: result.models, denied: result.denied, skipped: result.skipped });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_COLLECTION_ROWS_FAILED' });
  }
});
// Modeli fiyat talebinden silme / geri alma: satırlar defter olayıyla `removed` olur (quotations-store setLinesRemoved).
app.post('/api/quotations/:id/lines/removed', userAccess.requireCapability('QUOTATIONS.EDIT'), express.json({ limit: '1mb' }), async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (typeof body.removed !== 'boolean') return res.status(400).json({ error: 'removed alanı gerekli. / The removed field is required.', code: 'QUOTATION_REMOVE_INVALID' });
    const result = await withQuotationWriteRetry(() => quotationStore.setLinesRemoved(req.currentUser, req.params.id, body.lineIds, body.removed, { source: body.source }));
    if (!result) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    if (result.changed) {
      void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
      userAccess.appendAudit(req.currentUser, body.removed ? 'QUOTATION_MODELS_REMOVED' : 'QUOTATION_MODELS_RESTORED', result.request.id, { lines: Array.isArray(body.lineIds) ? body.lineIds.length : 0 });
    }
    res.json({ ok: true, request: result.request, changed: result.changed, skipped: result.skipped || [] });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_REMOVE_FAILED' });
  }
});
app.post('/api/quotations/:id/rounds', userAccess.requireCapability('QUOTATIONS.EDIT'), express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const request = await withQuotationWriteRetry(() => quotationStore.startRound(req.currentUser, req.params.id, req.body && req.body.note));
    if (!request) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_ROUND', request.id, { round: request.round });
    res.json({ ok: true, request });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_ROUND_FAILED' });
  }
});
app.patch('/api/quotations/:id/editors', userAccess.requireCapability('QUOTATIONS.EDIT'), express.json({ limit: '256kb' }), (req, res) => {
  try {
    const validUserIds = userAccess.allPublicProfiles().filter(profile => profile.enabled !== false).map(profile => profile.id);
    const request = quotationStore.setEditors(req.currentUser, req.params.id, req.body && req.body.editorIds, validUserIds);
    if (!request) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_EDITORS', request.id, { editorIds: request.editorIds });
    res.json({ ok: true, request });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_EDITORS_FAILED' });
  }
});
app.patch('/api/quotations/:id/privacy', userAccess.requireCapability('QUOTATIONS.EDIT'), express.json({ limit: '16kb' }), (req, res) => {
  try {
    if (!quotationVisibleById(req.currentUser, req.params.id)) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    const request = quotationStore.setPrivate(req.currentUser, req.params.id, req.body && req.body.private === true);
    if (!request) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_PRIVACY', request.id, { private: request.private });
    res.json({ ok: true, request });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_PRIVACY_FAILED' });
  }
});
app.post('/api/quotations/merge', userAccess.requireCapability('QUOTATIONS.EDIT'), express.json({ limit: '64kb' }), (req, res) => {
  try {
    const result = quotationStore.mergeRequests(req.currentUser, req.body && req.body.sourceId, req.body && req.body.targetId);
    if (!result) return res.status(404).json({ error: 'Birleştirilecek quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_MERGE', result.request.id, { removedId: result.removedId, items: result.request.items.length });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_MERGE_FAILED' });
  }
});
// Çöp Kutusu: kullanıcının son TRASH_RETENTION_DAYS gün içinde sildiği (görünümünden kaldırdığı) talepler.
app.get('/api/quotations/trash', userAccess.requireCapability('QUOTATIONS.DELETE'), (req, res) => {
  try {
    const trash = quotationStore.trashForUser(req.currentUser, { canView: request => quotationVisibility.visibleTo(req.currentUser, request) });
    res.set('Cache-Control', 'no-store').json(trash);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_TRASH_FAILED' });
  }
});
app.delete('/api/quotations/:id', userAccess.requireCapability('QUOTATIONS.DELETE'), async (req, res) => {
  try {
    if (!quotationVisibleById(req.currentUser, req.params.id)) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    // Sahibin kendi açık talebini silmesi onu herkes için kapatır (depoya yazar); bu yüzden yazma yeniden denemesiyle.
    const request = await withQuotationWriteRetry(() => quotationStore.hideRequest(req.currentUser, req.params.id));
    if (!request) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_HIDE', request.id, { source: request.source, status: request.status });
    res.json({ ok: true, status: request.status });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_HIDE_FAILED' });
  }
});
app.post('/api/quotations/:id/restore', userAccess.requireCapability('QUOTATIONS.DELETE'), async (req, res) => {
  try {
    if (!quotationVisibleById(req.currentUser, req.params.id)) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    const request = await withQuotationWriteRetry(() => quotationStore.restoreRequest(req.currentUser, req.params.id));
    if (!request) return res.status(404).json({ error: 'Quotation kaydı bulunamadı.', code: 'QUOTATION_NOT_FOUND' });
    void sharedRevisionStore.update('quotation',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'QUOTATION_RESTORE_VISIBILITY', request.id, { source: request.source });
    res.json({ ok: true, request });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'QUOTATION_RESTORE_FAILED' });
  }
});

async function refreshCollectionPermissionScope() {
  await collectionPermissionsReady;
  try { await collectionPermissions.sync(); } catch (_) { /* doğrulanmış yerel izin önbelleği çevrimdışında geçerlidir */ }
}
function sharedCollectionModeEnabled() {
  // Kept as a compatibility probe for old diagnostics. Collection ownership is
  // NEVER collapsed merely because Shared Hub is configured.
  return false;
}
function canonicalCollectionOwner(ownerId) {
  return String(ownerId || '');
}
function collectionWorkspaceEditAllowed(profile, ownerId) {
  const level = userAccess.collectionAccessLevel(profile, ownerId);
  if (level !== 'edit') return false;
  // Sahip kendi alanını düzenler; başkasının alanında EDIT grantine ek olarak
  // global Collection EDIT yetkisi de gerekir.
  return String(profile && profile.id || '') === String(ownerId || '') || userAccess.hasCapability(profile, 'COLLECTIONS.EDIT');
}
/* Görsel deposu modüller arası ortaktır; bir Koleksiyon satırında kullanılan
   görseli ise yalnız o sayfayı düzenleyebilen (sahip ya da edit izinli) silebilir.
   Önceden view izinli ya da hiç izni olmayan kullanıcı, kimliğini bildiği
   sahibin satır görselini /api/collection-images veya /api/cp-images üzerinden
   silebiliyordu. Hiçbir Koleksiyon satırında kullanılmayan görselin davranışı
   değişmez. */
function assertCollectionImageDeleteAllowed(profile, found) {
  const id = found && found.item && found.item.id;
  if (!id) return;
  const blocked = collectionWorkspaces.ownersReferencingImage(id, { actorId: profile && profile.id, skipOwner: ownerId => collectionWorkspaceEditAllowed(profile, ownerId) });
  if (blocked.length) throw Object.assign(new Error('Bu görsel düzenleme yetkiniz olmayan bir Koleksiyon sayfasında kullanılıyor. / This image is used on a Collection page you cannot edit.'), { code: 'COLLECTION_EDIT_DENIED', statusCode: 403 });
}
async function afterSharedCollectionSave() {
  // Legacy call sites remain harmless. Owner workspaces publish through
  // collectionReplication below; Shared Hub itself never owns Collection rows.
  return false;
}
function collectionReplicationError(error) {
  return {
    ok:false, state:Number(error && error.statusCode) === 409 ? 'conflict' : 'error',
    code:String(error && error.code || 'COLLECTION_REPLICA_FAILED'),
    message:String(error && error.message || 'Koleksiyon ağ paylaşımına gönderilemedi.'),
    localRevision:Number(error && error.localRevision) || 0,
    remoteRevision:Number(error && error.remoteRevision) || 0,
  };
}
async function publishCollectionReplica(ownerId, traceName = 'collectionReplicaPublish') {
  try {
    const result = await collectionReplication.publishOwner(ownerId);
    // Başka cihazın eşzamanlı değişikliği birleştirildi: kaydeden istemci dahil
    // açık ekranlar birleşik sayfayı yeniden yükler.
    if (result && result.merged) liveEvents.notifyChange('collection', null, { ownerId, revision:result.revision, source:'shared-hub-merge' });
    return { ok:true, ...result, ...(result && result.conflicts ? await collectionReplication.status(ownerId) : {}) };
  }
  catch (error) { logRuntimeFailure(traceName, error); return collectionReplicationError(error); }
}
/* KOLEKSİYON CANLI EŞİTLEME. Başka bir cihazdaki düzenleyicinin kaydı, açık
   Koleksiyon ekranına sayfa yeniden açılmadan ulaşır: uzak kopya dosyası
   değiştiyse (mtime+boyut) eşitlenir/birleştirilir ve canlı olay yayılır.
   Yalnız bu cihazda Koleksiyon kullanan (son 12 saat) kullanıcılar için. */
const collectionLiveUsers = new Map();
function touchCollectionLiveUser(userId) { if (userId) collectionLiveUsers.set(String(userId), Date.now()); }
let collectionLivePollBusy = false;
async function pollCollectionReplicas() {
  if (collectionLivePollBusy) return [];
  collectionLivePollBusy = true;
  try {
    await collectionPermissionsReady;
    const changed = [];
    for (const [userId, seenAt] of [...collectionLiveUsers]) {
      if (Date.now() - seenAt > 12 * 3600 * 1000) { collectionLiveUsers.delete(userId); continue; }
      const ownerIds = collectionPermissions.effectiveOwners(userId).map(item => item.ownerId);
      for (const item of await collectionReplication.pollOwners(userId, ownerIds)) {
        changed.push(item);
        if (String(item.ownerId) !== String(userId)) void syncCollectionWorkspaceImagesForUser(userId, item.ownerId).catch(error => logRuntimeFailure('collectionLiveImageSync', error));
        // The replication service already notified clients at the import boundary.
      }
    }
    return changed;
  } finally { collectionLivePollBusy = false; }
}
setInterval(() => {
  if (!uiReadySignaled) return;
  void pollCollectionReplicas().catch(error => logRuntimeFailure('collectionLivePoll', error));
}, 5000).unref();
async function collectionMergeConflictsFor(profile) {
  if (!profile || !profile.id) return [];
  await collectionPermissionsReady;
  return collectionReplication.listMergeConflicts(collectionPermissions.effectiveOwners(profile.id).map(item => item.ownerId));
}
/* 8.0.39 — Çözüm sonucu doğru kaydedilir:
   · Satır bu arada silindiyse "benim değerim" yazılamaz; çakışma 'row-deleted'
     olarak kapanır (eskiden yazmadan 'incoming' kapanıyor, kullanıcı uygulandı sanıyordu).
   · 'current' ("Benimkini koru") hiçbir şey yazmaz; korunan satır kalır. */
async function applyCollectionConflictChoice(profile, conflict, choice = 'incoming') {
  const ownerId = String(conflict.ownerId || '');
  if (!collectionWorkspaceEditAllowed(profile, ownerId)) throw Object.assign(new Error('Bu Koleksiyon sayfasını düzenleme yetkiniz bulunmuyor.'), { code:'COLLECTION_EDIT_DENIED', statusCode:403 });
  const current = (collectionWorkspaces.loadWorkspace(ownerId).rows || []).find(row => String(row && row.id) === String(conflict.rowId));
  let change = null;
  if (conflict.field === '_deleted') {
    if (current && choice === 'incoming' && conflict.incoming === 'yerelde silindi') change = { deletes:[{ id:current.id, _rev:current._rev }] };
  } else if (!current) {
    return 'row-deleted';
  } else if (choice === 'incoming') {
    // Fiyat haritası çakışması yalnız kaybeden üretici anahtarlarını güncel satıra uygular.
    change = { upserts:[applyCollectionConflictIncoming(current, conflict)] };
  }
  if (!change) return;
  const result = await collectionWorkspaces.applyRowChangesAsync(ownerId, change);
  if (result.conflicts && result.conflicts.length) throw Object.assign(new Error('Satır bu arada değişti; çakışmayı yeniden deneyin.'), { code:'COLLECTION_ROW_CHANGED', statusCode:409 });
  if (result.changed) {
    await publishCollectionReplica(ownerId, 'collectionConflictPublish');
    liveEvents.notifyChange('collection', null, { ownerId, rowPatches:result.rowPatches, revision:result.saved && result.saved._revision });
  }
}
async function collectionReplicaStatus(ownerId, syncError = null) {
  if (syncError) return collectionReplicationError(syncError);
  try { return await collectionReplication.status(ownerId); }
  catch (error) { logRuntimeFailure('collectionReplicaStatus', error); return collectionReplicationError(error); }
}
function collectionIdentityName(value) {
  return String(value == null ? '' : value)
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
function collectionProfileNames(profile) {
  return [...new Set([profile && profile.displayName, profile && profile.username]
    .map(collectionIdentityName)
    .filter(value => value && value !== 'moderator' && value !== 'moderator user'))];
}
function collectionRecoveryAliasProfiles(profile) {
  if (!profile) return [];
  const profiles = userAccess.allPublicProfiles().filter(item => item && item.enabled !== false);
  const isModerator = profile.systemRole === 'moderator' || String(profile.role || '').toLowerCase() === 'moderator';
  if (!isModerator) return profiles.filter(item => item.id === profile.id);
  const anchorNames = collectionProfileNames(profile);
  return profiles.filter(item => {
    if (item.id === profile.id) return true;
    if (item.systemRole === 'moderator' || String(item.role || '').toLowerCase() === 'moderator') return true;
    const candidateNames = collectionProfileNames(item);
    return anchorNames.some(left => candidateNames.some(right =>
      left === right || left.startsWith(right + ' ') || right.startsWith(left + ' ')
    ));
  });
}
async function ensureLegacyCollectionOwnerRecovery(profile) {
  const isModerator = profile && (profile.systemRole === 'moderator' || String(profile.role || '').toLowerCase() === 'moderator');
  if (!isModerator || !profile.id) return { recovered:false, reason:'not-moderator' };

  const aliases = collectionRecoveryAliasProfiles(profile);
  const aliasIds = new Set(aliases.map(item => String(item.id || '')).filter(Boolean));
  aliasIds.add(String(profile.id));
  const foreignOwnersWithData = userAccess.allPublicProfiles()
    .filter(item => item && item.enabled !== false && !aliasIds.has(String(item.id || '')))
    .filter(item => {
      const workspace = loadWorkspace(item.id);
      return Boolean(workspace && workspace.initialized && Array.isArray(workspace.rows) && workspace.rows.length);
    });

  // If another real user's owner workspace already contains data, only import
  // shared rows whose migration provenance points to one of this moderator's
  // aliases. With no foreign data (the current recovery case), every legacy
  // shared row can safely be claimed by the moderator.
  const result = collectionWorkspaces.recoverSharedWorkspaceIntoOwner(String(profile.id), {
    sourceOwnerIds:[...aliasIds].filter(id => id !== String(profile.id)),
    sharedSourceOwnerIds:foreignOwnersWithData.length ? [...aliasIds] : null,
  });
  if (result && (result.changed || result.markerWritten)) {
    markStartup('COLLECTION_OWNER_RECOVERED', {
      ownerId:String(profile.id), aliases:[...aliasIds], rows:result.totalRows,
      added:result.added, duplicatesMerged:result.duplicatesMerged,
      foreignOwnersSkipped:foreignOwnersWithData.map(item => item.id),
    });
    try { await collectionReplication.publishOwner(String(profile.id)); }
    catch (error) { logRuntimeFailure('collectionOwnerRecoveryPublish', error); }
    void publishCollectionWorkspaceImages(String(profile.id)).catch(error => logRuntimeFailure('collectionOwnerRecoveryImages', error));
  }
  return result;
}
app.get('/api/collection-workspaces', userAccess.requireArea('koleksiyon'), async (req, res) => {
  await refreshCollectionPermissionScope();
  // Legacy Collection recovery is forensic/manual-only. A read/list request must
  // never merge historical owner/shared workspaces into the live Collection.
  // This prevents a restart or stale delta snapshot from resurrecting old rows,
  // duplicating models, or changing image ownership merely by opening the page.
  const profiles = userAccess.allPublicProfiles();
  const access = new Map(userAccess.effectiveCollectionAccess(req.currentUser).map(item => [item.ownerId, item.level]));
  const samePersonOwnerIds = new Set(collectionRecoveryAliasProfiles(req.currentUser).map(profile => String(profile.id || '')));
  samePersonOwnerIds.delete(String(req.currentUser.id || ''));
  const byId = new Map(profiles.map(profile => [profile.id, profile]));
  const workspaces = profiles.filter(profile => access.has(profile.id) && !samePersonOwnerIds.has(String(profile.id || ''))).map(profile => {
    const workspace = loadWorkspace(profile.id);
    const supervisor = profile.supervisorId ? byId.get(profile.supervisorId) : null;
    return { ownerId: profile.id, ownerName: profile.displayName, ownerRole: profile.role, supervisorName: supervisor ? (supervisor.displayName || supervisor.username || '') : '', level: access.get(profile.id), initialized: workspace.initialized, revision: workspace._revision, updatedAt: workspace._updatedAt };
  });
  res.json({ workspaces, currentOwnerId: req.currentUser.id, shared:false });
});
app.get('/api/collection-permissions', userAccess.requireArea('koleksiyon'), async (req, res) => {
  try {
    await refreshCollectionPermissionScope();
    const profiles = new Map(userAccess.allPublicProfiles().map(profile => [profile.id, profile]));
    const samePersonIds = new Set(collectionRecoveryAliasProfiles(req.currentUser).map(profile => String(profile.id || '')));
    const currentOwnerId = String(req.currentUser.id || '');
    const view = collectionPermissions.effectiveOwners(req.currentUser.id)
      .filter(item => String(item.ownerId || '') === currentOwnerId || !samePersonIds.has(String(item.ownerId || '')))
      .map(item => ({
        ...item,
        ownerName: profiles.get(item.ownerId)?.displayName || item.ownerId,
      }));
    const outgoing = collectionPermissions.outgoing(req.currentUser.id)
      .filter(item => !samePersonIds.has(String(item.granteeId || '')))
      .map(item => ({
        ...item,
        granteeName: profiles.get(item.granteeId)?.displayName || item.granteeId,
      }));
    const users = [...profiles.values()].filter(profile => profile.id !== req.currentUser.id && !samePersonIds.has(String(profile.id || ''))).map(profile => ({ id: profile.id, displayName: profile.displayName, username: profile.username, enabled: profile.enabled !== false }));
    res.set('Cache-Control', 'no-store').json({ revision: (await collectionPermissions.read()).revision, view, outgoing, users });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message || 'Koleksiyon izinleri okunamadı.', code: err.code || 'COLLECTION_PERMISSION_READ_FAILED' }); }
});
async function updateCollectionPermission(req, res, revoke = false) {
  try {
    await refreshCollectionPermissionScope();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const ownerId = String(body.ownerId || req.currentUser.id || '');
    const granteeId = String(req.params.granteeId || '');
    const ownsWorkspace = ownerId === String(req.currentUser.id || '');
    /* Başkası adına izin yönetimi yalnız Moderatördedir. Varsayılan Yönetici /
       Kıdemli Yönetici rolleri de COLLECTIONS.MANAGE taşır; tek başına bu yetki
       kişinin kendine veya ekibine herhangi bir buyer'ın Koleksiyonunu (satır,
       fiyat, görsel ve bağlı fiyat talepleri) açmasına izin veriyordu. Rol ve
       hiyerarşi Koleksiyon erişimini genişletmez. Koleksiyon paneli yalnız kendi
       izinlerini yönetir (ownerId göndermez); sahip adına yönetim Moderatörün
       Ekip Yetkisi penceresindedir (/api/collection-permissions-admin). */
    if (!ownsWorkspace && !(isModeratorProfile(req.currentUser) && userAccess.hasCapability(req.currentUser, 'COLLECTIONS.MANAGE'))) return res.status(403).json({ error: 'Başka bir kullanıcının Koleksiyon izinlerini değiştirme yetkiniz bulunmuyor. / You do not have permission to change another user\'s Collection permissions.', code: 'COLLECTION_GRANT_DENIED' });
    const result = revoke
      ? await collectionPermissions.removeGrant({ ownerId, granteeId, actorId: req.currentUser.id })
      : await collectionPermissions.setGrant({ ownerId, granteeId, level: body.level, actorId: req.currentUser.id });
    userAccess.appendAudit(req.currentUser, revoke ? 'COLLECTION_PERMISSION_REVOKED' : 'COLLECTION_PERMISSION_SET', ownerId, { granteeId, level: revoke ? null : body.level, revision: result.revision });
    liveEvents.notifyChange('collection-permissions', requestClientId(req), { ownerId, granteeId, level: revoke ? null : body.level });
    if (!revoke) {
      // Grant only becomes useful when the owner's canonical workspace is also
      // available in the owner-scoped replication area. Publish data + images
      // best-effort without turning a slow SMB share into a permission UI lock.
      void collectionReplication.publishOwner(ownerId).catch(error => logRuntimeFailure('collectionWorkspacePublishOnGrant', error));
      void publishCollectionWorkspaceImages(ownerId).catch(error => logRuntimeFailure('collectionImagePublishOnGrant', error));
    }
    res.json({ ok: true, ...result });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message || 'Koleksiyon izni güncellenemedi.', code: err.code || 'COLLECTION_PERMISSION_WRITE_FAILED', currentRevision: err.currentRevision }); }
}
/* Moderatör yetki yönetimi (v2026-11-29): bütün sahip → kullanıcı Koleksiyon
   izinlerini listeler. Yazım ayrı bir yol açmaz; sahip adına izin, yukarıdaki
   updateCollectionPermission ile aynı Moderatör + COLLECTIONS.MANAGE kuralından geçer. */
app.get('/api/collection-permissions-admin', userAccess.requireArea('koleksiyon'), async (req, res) => {
  try {
    if (!(isModeratorProfile(req.currentUser) && userAccess.hasCapability(req.currentUser, 'COLLECTIONS.MANAGE'))) return res.status(403).json({ error: 'Koleksiyon izinlerini yalnız Moderatör yönetebilir. / Only a Moderator can manage Collection permissions.', code: 'COLLECTION_PERMISSION_ADMIN_DENIED' });
    await refreshCollectionPermissionScope();
    const state = await collectionPermissions.read();
    // Rol Koleksiyon erişimini genişletmez: Moderatörler de sahip/alıcı olarak listelenir.
    const users = userAccess.allPublicProfiles().filter(profile => profile.enabled !== false)
      .map(profile => ({ id: profile.id, displayName: profile.displayName, username: profile.username }));
    const known = new Set(users.map(user => user.id));
    const grants = (state.grants || []).filter(grant => known.has(grant.ownerId) && known.has(grant.granteeId))
      .map(grant => ({ ownerId: grant.ownerId, granteeId: grant.granteeId, level: grant.level }));
    res.set('Cache-Control', 'no-store').json({ revision: state.revision, grants, users });
  } catch (err) { res.status(err.statusCode || 500).json({ error: err.message || 'Koleksiyon izinleri okunamadı.', code: err.code || 'COLLECTION_PERMISSION_READ_FAILED' }); }
});
app.put('/api/collection-permissions/:granteeId', userAccess.requireArea('koleksiyon'), express.json({ limit: '16kb' }), (req, res) => updateCollectionPermission(req, res, false));
app.delete('/api/collection-permissions/:granteeId', userAccess.requireArea('koleksiyon'), express.json({ limit: '16kb' }), (req, res) => updateCollectionPermission(req, res, true));
// Multi-Buyer Collection is a read-only projection.  The server intersects the
// requested owners with the caller's existing Collection permissions; it never
// grants access and it deliberately has no matching write endpoint.
app.get('/api/collection-workspaces-batch', userAccess.requireArea('koleksiyon'), async (req, res) => {
  await refreshCollectionPermissionScope();
  const requested = String(req.query.ownerIds || '').split(',').map(value => value.trim()).filter(Boolean);
  const unique = [...new Set(requested)].slice(0, 100);
  if (!unique.length) return res.status(400).json({ error: 'En az bir Koleksiyon sahibi seçilmelidir.', code: 'COLLECTION_OWNER_REQUIRED' });
  const profiles = new Map(userAccess.allPublicProfiles().map(profile => [profile.id, profile]));
  const denied = unique.filter(ownerId => !userAccess.collectionAccessLevel(req.currentUser, ownerId));
  if (denied.length) return res.status(403).json({ error: 'Seçilen Koleksiyon sayfalarından en az birine erişim yetkiniz bulunmuyor.', code: 'COLLECTION_ACCESS_DENIED' });
  const workspaces = [];
  for (const ownerId of unique) {
    const profile = profiles.get(ownerId); if (!profile) continue;
    const level = userAccess.collectionAccessLevel(req.currentUser, ownerId);
    let syncError = null;
    await collectionReplication.syncOwner(req.currentUser.id, ownerId).catch(error => { syncError=error; logRuntimeFailure('collectionReplicaDownload', error); });
    await syncCollectionWorkspaceImagesForUser(req.currentUser.id, ownerId).catch(error => logRuntimeFailure('collectionImageReplicaDownload', error));
    workspaces.push({ owner:{ id:profile.id, displayName:profile.displayName, role:profile.role }, access:{ level, canEdit:collectionWorkspaceEditAllowed(req.currentUser, ownerId) }, workspace:collectionWorkspaceWithLocalImages(ownerId), replication:await collectionReplicaStatus(ownerId, syncError) });
  }
  res.json({ workspaces, readOnly:true, shared:false });
});
app.get('/api/collection-workspaces/:ownerId', userAccess.requireArea('koleksiyon'), async (req, res) => {
  await refreshCollectionPermissionScope();
  const requestedOwnerId = String(req.params.ownerId || '');
  const ownerId = canonicalCollectionOwner(requestedOwnerId);
  const level = userAccess.collectionAccessLevel(req.currentUser, ownerId);
  if (!level) return res.status(403).json({ error:'Bu Koleksiyon sayfasına erişim yetkiniz bulunmuyor.', code:'COLLECTION_ACCESS_DENIED' });
  const profile = userAccess.allPublicProfiles().find(item => item.id === ownerId);
  if (!profile) return res.status(404).json({ error:'Koleksiyon sahibi bulunamadı.', code:'USER_NOT_FOUND' });
  touchCollectionLiveUser(req.currentUser.id);
  let syncError = null;
  await collectionReplication.syncOwner(req.currentUser.id, ownerId).catch(error => { syncError=error; logRuntimeFailure('collectionReplicaDownload', error); });
  await syncCollectionWorkspaceImagesForUser(req.currentUser.id, ownerId).catch(error => logRuntimeFailure('collectionImageReplicaDownload', error));
  res.json({ workspace:collectionWorkspaceWithLocalImages(ownerId), access:{ level, canEdit:collectionWorkspaceEditAllowed(req.currentUser, ownerId) }, owner:{ id:profile.id, displayName:profile.displayName, role:profile.role }, replication:await collectionReplicaStatus(ownerId, syncError), shared:false });
});
/* v7.21 — Koleksiyon kaydetme artık ASENKRON.

   Ölçüldü: eşzamanlı yol 50.000 satırlık bir sayfada olay döngüsünü 237 ms
   boyunca bloke ediyordu; o süre boyunca sunucu CP dahil hiçbir isteğe yanıt
   vermiyordu. Bir kullanıcının kaydı bütün ekibi durduruyordu.

   Kaydetme ayrıca DEĞİŞEN SATIRLARI döndürür; canlı olay artık "bu sayfa
   değişti" değil, "şu satırlar şöyle oldu" der. Karşı ekran sayfayı yeniden
   yüklemek zorunda kalmaz. */
/* v7.21 — Koleksiyon kaydetme AYRI BİR İŞ PARÇACIĞINDA yürür.

   Ölçüldü (50.000 satır): mevcut dosyayı okuyup ayrıştırmak 255 ms, yazma
   için JSON.stringify 84 ms, gelen gövdeyi ayrıştırmak 46 ms — hepsi CPU ve
   hepsi ana iş parçacığında. O süre boyunca sunucu CP dahil hiçbir isteğe
   yanıt veremiyordu; tek kullanıcının kaydı bütün ekibi durduruyordu.

   Gövde BURADA AYRIŞTIRILMAZ. express.raw ile ham buffer alınır ve worker'a
   verilir; ayrıştırma, okuma, doğrulama, satır farkı ve yazma orada olur.
   Ana iş parçacığına yalnız revizyon ve en fazla 500 satırlık yama döner. */
app.put('/api/collection-workspaces/:ownerId', userAccess.requireArea('koleksiyon'), express.raw({ type: () => true, limit: '100mb' }), async (req, res) => {
  try {
    await refreshCollectionPermissionScope();
    const ownerId = canonicalCollectionOwner(String(req.params.ownerId || ''));
    if (!collectionWorkspaceEditAllowed(req.currentUser, ownerId)) return res.status(403).json({ error: 'Bu Koleksiyon sayfasını düzenleme yetkiniz bulunmuyor.', code: 'COLLECTION_EDIT_DENIED' });
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body == null ? '' : req.body), 'utf8');
    if (!body.length) return res.status(400).json({ error: 'Koleksiyon sayfası gövdesi boş.', code: 'COLLECTION_BODY_EMPTY' });
    const result = await collectionSaveWorker.runCollectionSave({
      ownerId, body, expectedRevision: null,
      actorGuard: { actorId:req.currentUser.id, credentialRevision:req.currentUser.credentialRevision || 1, centralIamEnabled:userAccess.centralIamHealth().enabled },
      env: {
        BUYER_LOG_SERVER_DATA_ROOT: process.env.BUYER_LOG_SERVER_DATA_ROOT,
        BUYER_LOG_DATA_ROOT: process.env.BUYER_LOG_DATA_ROOT,
        BUYER_LOG_LOCAL_DATA_ROOT: process.env.BUYER_LOG_LOCAL_DATA_ROOT,
        BUYER_LOG_CONFIG_PATH: process.env.BUYER_LOG_CONFIG_PATH,
        BUYER_LOG_TEMP_ROOT: process.env.BUYER_LOG_TEMP_ROOT,
        BL_DATA_DIR: process.env.BL_DATA_DIR,
      },
    });
    const replication = !(await afterSharedCollectionSave(ownerId))
      ? await publishCollectionReplica(ownerId)
      : { ok:true, published:false, reason:'shared-save' };
    void publishCollectionWorkspaceImages(ownerId).catch(error => logRuntimeFailure('collectionImagePublishOnSave', error));
    void sharedRevisionStore.update('collection',{actorId:req.currentUser.id,ownerId}).catch(error=>logRuntimeFailure('sharedRevision',error));
    userAccess.appendAudit(req.currentUser, 'COLLECTION_SAVE', ownerId, { rows: result.rowCount, revision: result.revision });
    // rowPatches null ise (sıralama/sütun değişikliği) olay yamasız gider ve
    // karşı ekran SESSİZ hafif yeniden yükleme yapar — kilit ve bildirim yok.
    liveEvents.notifyChange('collection', requestClientId(req), { ownerId, rowPatches: result.rowPatches, revision: result.revision });
    // Yanıt kasıtlı olarak KÜÇÜK: istemci zaten veriye sahip, yalnız yeni
    // revizyonu kullanıyor. 18 MB'ı geri serileştirmek kazancı geri verirdi.
    res.json({ ok: true, workspace: { _revision: result.revision, _updatedAt: result.updatedAt, rowCount: result.rowCount }, replication });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message, code: err.code || 'COLLECTION_SAVE_FAILED', currentRevision: err.currentRevision });
  }
});


// ---- Shared PLM → ASAS translation dictionary -----------------------------
// New/unseen PLM values are reviewed against the live ASAS vocabulary in the
// browser. Only explicit user approvals are persisted here and reused later.
/* ---- Kişisel veriler / Not Defteri (v5.98) ----
   Bu veriler tarayıcının localStorage'ında duruyordu; localStorage TARAYICIYA
   özel olduğu için Edge'de yazılan not Chrome'da görünmüyordu. Artık kullanıcı
   kimliğine bağlı olarak sunucuda da tutulur ve her açılışta birleştirilir.
   Kimlik doğrulaması dışında ek alan yetkisi aranmaz: veri kullanıcının kendi
   verisidir ve yalnız kendi kaydına erişir. */
app.get('/api/user-preferences', async (req, res) => {
  try {
  const ownerId=req.currentUser.id;
  const roleDefaults = await userAccess.roleWorkspaceEntriesAsync(req.currentUser,{assertAuthority:()=>assertPreferenceOwner(req,ownerId)});
  const store = await userPreferences.loadAsync(ownerId);
  assertPreferenceOwner(req,ownerId);
  /* deletions: AÇIKÇA SİLİNMİŞ anahtarlar ve silinme zamanı. Tarayıcı bunu
     görmeden, kendi yerel kopyasını "sunucuda eksik" sanıp geri gönderiyor ve
     silinen kişisel Horizon diriliyordu. */
  res.set('Cache-Control', 'no-store').json({ ok: true, ownerId, entries: store.entries, deletions: store.deletions || {}, roleDefaults, roleDefaultRole: req.currentUser.systemRole, updatedAt: store._updatedAt, syncedPrefixes: userPreferences.SYNCED_PREFIXES });
  } catch (err) { apiError(res, err, 'Kişisel veriler okunamadı.'); }
});
function assertPreferenceOwner(req, ownerId) {
  const profile = userAccess.sessionProfile(req);
  if (!profile || profile.id !== ownerId) throw Object.assign(new Error('Kişisel veri oturumu değişti. / The personal-data session changed.'), {code:'USER_PREFS_FORBIDDEN',statusCode:403});
  req.currentUser=profile;
  return profile;
}
// Başka sekmede oturum değişmişse eski düzenleyicinin yazmasını engelle.
// Hedef her zaman sunucudaki oturumdur.
function checkPreferenceSession(req, ownerId) {
  if (req.body?.expectedOwner !== undefined && req.body.expectedOwner !== ownerId) {
    throw Object.assign(new Error('USER_PREFS_FORBIDDEN'), { code:'USER_PREFS_FORBIDDEN', statusCode:403 });
  }
}
app.put('/api/user-preferences', express.json({ limit: '12mb' }), async (req, res) => {
  try {
    const ownerId=req.currentUser.id;
    checkPreferenceSession(req, ownerId);
    const saved = await userPreferences.mergeAsync(ownerId, req.body && req.body.entries,{assertAuthority:()=>assertPreferenceOwner(req,ownerId)});
    res.json({ ok: true, entries: req.body?.confirmOnly === true ? undefined : saved.entries, updatedAt: saved._updatedAt, rejected: saved.rejected });
  } catch (err) { apiError(res, err, 'Kişisel veriler kaydedilemedi.'); }
});
app.post('/api/user-preferences/delete', express.json({ limit: '256kb' }), async (req, res) => {
  try {
    const ownerId=req.currentUser.id;
    checkPreferenceSession(req, ownerId);
    const saved = await userPreferences.removeKeysAsync(ownerId, req.body && req.body.keys,{assertAuthority:()=>assertPreferenceOwner(req,ownerId)});
    res.json({ ok: true, entries: req.body?.confirmOnly === true ? undefined : saved.entries, updatedAt: saved._updatedAt });
  } catch (err) { apiError(res, err, 'Kişisel veriler silinemedi.'); }
});
const USER_WORKSPACE_MODULES = new Set(['default','overview','cp','orders','backlog','lfl','priceanalysis','collections','oab','intake','quotations','reports','dashboard']);
function workspaceModule(req){const module=String(req.params&&req.params.module||'').toLowerCase();if(!USER_WORKSPACE_MODULES.has(module)){const error=new Error('Geçersiz çalışma alanı modülü.');error.statusCode=400;error.code='WORKSPACE_MODULE_INVALID';throw error;}return module;}
app.get('/api/user-workspace/:module',async(req,res)=>{try{const module=workspaceModule(req),ownerId=req.currentUser.id,roleDefaults=await userAccess.roleWorkspaceEntriesAsync(req.currentUser,{assertAuthority:()=>assertPreferenceOwner(req,ownerId)}),store=await userPreferences.loadAsync(ownerId);assertPreferenceOwner(req,ownerId);res.set('Cache-Control','no-store').json({ok:true,module,userId:ownerId,role:req.currentUser.systemRole,...userPreferences.workspaceSnapshot(store,module,roleDefaults)});}catch(err){apiError(res,err,'Kişisel çalışma alanı okunamadı.');}});
/* v7.81: linkedGroupId ARTIK TAŞINMAZ (Horizon grupları kaldırıldı). Gelen
   istekteki alan yok sayılır ve kayda yazılmaz; eski bir istemci gönderse
   bile hiçbir şey bağlamaz. */
app.put('/api/user-workspace/:module/horizon',express.json({limit:'2mb'}),async(req,res)=>{try{const module=workspaceModule(req),ownerId=req.currentUser.id,connectionId=String(req.body&&req.body.connectionId||''),role=String(req.body&&req.body.role||''),assertAuthority=()=>assertPreferenceOwner(req,ownerId);const horizon=req.body&&req.body.horizon&&typeof req.body.horizon==='object'?{...req.body.horizon}:{};delete horizon.linkedGroupId;const roleDefaults=await userAccess.roleWorkspaceEntriesAsync(req.currentUser,{assertAuthority}),saved=await userPreferences.saveHorizonAsync(ownerId,module,horizon,{connectionId,role},{assertAuthority});userAccess.appendAudit(req.currentUser,'USER_WORKSPACE_HORIZON_UPDATE',ownerId,{module,connectionId,role});const snapshot=userPreferences.workspaceSnapshot(saved,module,roleDefaults);res.json({ok:true,module,savedHorizon:snapshot.savedHorizon,appliedHorizon:snapshot.appliedHorizon,horizon:snapshot.horizon,updatedAt:saved._updatedAt});}catch(err){apiError(res,err,'Kişisel Horizon kaydedilemedi.');}});
/* v7.81 — /api/horizon-groups KALDIRILDI (kullanıcı kararı).
   Adlandırılmış Horizon grupları, kullanıcının görmediği bir katman olarak
   Veri Yönetimi'ndeki ortak filtreyi eziyordu. Uç kaldırıldı; eski istemci
   çağrısı 404 alır ve sessizce boş liste sanmaz. Diskteki eski kayıt durur. */
app.post('/api/user-workspace/:module/reset',express.json({limit:'256kb'}),async(req,res)=>{try{const module=workspaceModule(req),ownerId=req.currentUser.id,categories=req.body&&req.body.categories||userPreferences.WORKSPACE_CATEGORIES;const saved=await userPreferences.resetWorkspaceAsync(ownerId,module,categories,{assertAuthority:()=>assertPreferenceOwner(req,ownerId)});userAccess.appendAudit(req.currentUser,'USER_WORKSPACE_RESET',ownerId,{module,categories:userPreferences.normalizeCategories(categories)});res.json({ok:true,module,updatedAt:saved._updatedAt,removedKeys:saved.removedKeys||[]});}catch(err){apiError(res,err,'Kişisel görünüm sıfırlanamadı.');}});
// ---- Ön Ayar Paylaşımı: başka kullanıcının kişisel görünüm ayarlarını kendi çalışma alanına alma → server/routes/preset-share-routes.js ----
const presetShare = require('./lib/preset-share').createPresetShare({
  loadProfiles: id => ({ views: loadViews(id), filters: loadFilterProfiles(id) }),
  restoreProfiles: (id, stores) => require('./db').restoreUserBackupStores(id, stores),
});
require('./routes/preset-share-routes')(app, {
  apiError,
  express,
  presetShare,
  userAccess,
});

/* ===================================================================
   v7.26 — SAYFA UFKU EKRANININ UÇLARI

   Kullanıcı talebi: "Horizon ayarlamak excel tablosuna filtre koymak kadar
   basit bir işlem olsun. Kullanıcı istediği tablo başlıklarını ekleyip
   istediği filtrelemeyi yapabilsin." + "Horizon ayarları ekranında
   kullanıcıdan kopyala seçeneği de olsun."

   Ekran üç şeye ihtiyaç duyar: alan listesi, bir alanın GERÇEK değerleri
   (Excel'deki filtre listesi gibi) ve başka bir kullanıcının ufku.
   =================================================================== */
// ---- Sayfa Horizon'u route'ları (alanlar, değerler, önizleme, kullanıcıdan kopyalama) → server/routes/horizon-routes.js ----
require('./routes/horizon-routes')(app, {
  BLBusinessRules,
  USER_WORKSPACE_MODULES,
  apiError,
  cacheForUser,
  db: require('./db'),
  express,
  horizonFields,
  horizonFilterMapping,
  intakeHorizonFields,
  intakeLiveFields,
  intakeReport,
  intakeStore,
  loadModelConnections,
  logRuntimeFailure,
  modelQuery,
  queryModelDistinctValues,
  resolveDynamicHorizonValueSource,
  resolveHorizonValueSource,
  selectConnection,
  userAccess,
  userPreferences,
  publishSharedMasterChange,
  sourceUserId,
});
// ---- Koleksiyon geri dönüşüm kutusu route'ları → server/routes/collection-recycle-bin-routes.js ----
require('./routes/collection-recycle-bin-routes')(app, {
  apiError,
  collectionRecycleBin,
  collectionWorkspaceEditAllowed,
  express,
  userAccess,

});
// ---- PLM → ASAS çeviri sözlüğü route'ları → server/routes/plm-translation-routes.js ----
require('./routes/plm-translation-routes')(app, {
  apiError,
  express,
  loadPlmTranslations,
  publicPlmTranslations,
  requestRevision,
  upsertPlmTranslations,
  userAccess,

});
// ---- Koleksiyon kumaş kartları (kumaş kodu → özet) → server/routes/fabric-card-routes.js ----
require('./routes/fabric-card-routes')(app, {
  apiError,
  express,
  fabricCards,
  requestRevision,
  userAccess,
  onChanged: req=>liveEvents.notifyChange('fabric-cards',requestClientId(req)),
  getPendingCount:()=>localDb.pendingCount(),
});
// ---- Model Sınıflandırma (türetilmiş; LCW AI görsel okuması + PLM kuralları) → server/routes/model-class-routes.js ----
require('./routes/model-class-routes')(app, {
  apiError,
  express,
  userAccess,
});
// ---- CoreNectum PLM Code -> styleId deep-link dictionary ------------------
// CoreNectum oturum bilgileri Buyer Log'a alınmaz. Eşleşmeler CSV/Excel ile
// içe aktarılabilir veya kullanıcının giriş yaptığı mevcut Edge profilinde
// Style List sayfaları topluca taranarak bulunabilir; bütün kullanıcılar aynı doğrulanmış sözlüğü
// kullanır.
app.get('/api/plm-style-links', userAccess.requireAnyArea('source', 'koleksiyon', 'cp', 'orders', 'overview'), (_req, res) => {
  res.set('Cache-Control', 'no-store').json(publicPlmStyleLinks(loadPlmStyleLinks()));
});
// PLM ana renk (elle düzeltme). Ön+arka model görseli yalnız ana renge
// yazılır; kural ve öncelik plm-main-colour.js içindedir.
// Model geneli merch eşlemesi (Ufuk'tan bağımsız; bkz. lib/merch-master.js). Dosya bir kez
// okunur ve bellekte tutulur; veri yanıtındaki sürüm hesabı disk okuması yapmaz.
const MERCH_MASTER_FILE = path.join(SERVER_DATA_ROOT, 'merch-master.json');
let merchMasterCache;
const merchMasterRefresher = merchMaster.createMasterRefresher({
  loadConnections: () => (loadModelConnections().items || []),
  runModelRows: input => modelQuery.runModelRows(input),
  readFile: () => {
    if (merchMasterCache === undefined) {
      try { merchMasterCache = fs.existsSync(MERCH_MASTER_FILE) ? JSON.parse(fs.readFileSync(MERCH_MASTER_FILE, 'utf8')) : null; }
      catch (err) { logRuntimeFailure('merchMasterRead', err); merchMasterCache = null; }
    }
    return merchMasterCache;
  },
  writeFile: value => { atomicWriteJson(MERCH_MASTER_FILE, value); merchMasterCache = value; },
});
function kickMerchMasterRefresh(reason) {
  merchMasterRefresher.ensure({ reason }).catch(err => logRuntimeFailure('merchMasterRefresh', err));
}
// Merch hiyerarşisi (Marka Müdürlüğü › MMYG › MAG). Filtre listeleri kodun yanında ad ve
// müdürlüğü göstermek için ister; veri kullanıcının kendi ASAS yenilemesinden gelir,
// elle bakım yoktur. Eski snapshot'ta hiyerarşi yoksa yüklü satırlardan bir kez kurulur.
app.get('/api/merch-hierarchy', async (req, res) => {
  try {
    const id = req.currentUser && req.currentUser.id;
    await ensureDataLoaded(id);
    const runtime = cacheForUser(id);
    if (!merchHierarchy.isHierarchy(runtime.merchHierarchy) && (Array.isArray(runtime.asasOrders) && runtime.asasOrders.length || Array.isArray(runtime.lflRows) && runtime.lflRows.length)) {
      runtime.merchHierarchy = merchHierarchy.fromRuntimeRows(runtime.asasOrders, runtime.lflRows, { at: runtime.loadedAt || undefined });
    }
    const master = merchMasterRefresher.read();
    const status = merchMasterRefresher.status();
    if (!status.builtAt) kickMerchMasterRefresh('missing'); // yalnız ilk kez; arka planda, yanıt beklemez
    const view = merchHierarchy.publicView(merchMaster.overlay(runtime.merchHierarchy, master && master.hierarchy));
    view.master = { builtAt: status.builtAt, pending: merchMasterRefresher.status().pending, error: status.error };
    res.set('Cache-Control', 'no-store').json(view);
  } catch (err) {
    logRuntimeFailure('merchHierarchy', err);
    res.status(500).json({ error: String(err && err.message || err) });
  }
});
app.get('/api/plm-main-colours', userAccess.requireAnyArea('koleksiyon', 'cp', 'orders'), (_req, res) => {
  const store = plmMainColour.loadStore(), models = {};
  for (const [plmId, entry] of Object.entries(store.models)) models[plmId] = { mainColourCode: entry.mainColourCode || '', colourCodes: entry.colourCodes || null };
  res.set('Cache-Control', 'no-store').json({ models });
});
/* ASAS ↔ PLM ana kumaş karşılaştırması (salt okunur ölçüm). Son Refresh'in
   ASAS siparişleri ile kullanıcının Koleksiyon satırlarındaki PLM
   mainFabricInfo değeri "Plm Kod" üzerinden eşlenir; alan bazında
   eşleşti/farklı/PLM'de yok sayıları ve ASAS satır çoğalması döner. Hiçbir
   sipariş, LFL veya Koleksiyon verisi değiştirilmez. */
app.get('/api/diagnostics/fabric-source-comparison', userAccess.requireAnyArea('cp', 'orders'), (req, res) => {
  try {
    const runtime = cacheForUser(req.currentUser.id);
    const orders = modelImageIdentityOrders(runtime);
    let collectionRows = [];
    try { collectionRows = loadWorkspace(String(req.currentUser.id || '')).rows || []; } catch (_) { collectionRows = []; }
    const report = plmFabricInfo.compareFabricSources(orders, collectionRows, { sampleLimit: 100 });
    const fabricHeaderInfo = runtime && runtime.fabricHeaderInfo || null;
    res.set('Cache-Control', 'no-store').json({
      ok: true,
      generatedAt: new Date().toISOString(),
      refreshRowExpansion: fabricHeaderInfo ? {
        sourceRowCount: fabricHeaderInfo.sourceRowCount ?? null,
        orderIdentityCount: fabricHeaderInfo.orderIdentityCount ?? null,
        rowsPerOrderIdentity: fabricHeaderInfo.rowsPerOrderIdentity ?? null,
        mainRowCount: fabricHeaderInfo.mainRowCount ?? null,
        ignoredNonMainRows: fabricHeaderInfo.ignoredNonMainRows ?? null,
      } : null,
      ...report,
    });
  } catch (err) {
    res.status(500).json({ error: err.message, code: 'FABRIC_SOURCE_COMPARISON_FAILED' });
  }
});
app.post('/api/plm-main-colours', userAccess.requireAnyArea('koleksiyon'), express.json({ limit: '32kb' }), (req, res) => {
  try {
    const store = plmMainColour.loadStore();
    const actor = req.currentUser && (req.currentUser.displayName || req.currentUser.username || req.currentUser.id);
    const result = plmMainColour.setManualMainColour(store, req.body && req.body.plmId, req.body && req.body.colourCode, actor);
    plmMainColour.saveStore(store);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, code: err.code || 'PLM_MAIN_COLOUR_FAILED' });
  }
});
app.post('/api/plm-style-links/import', userAccess.requireAnyArea('source', 'koleksiyon'), express.json({ limit: '20mb' }), (req, res) => {
  try {
    const items = req.body && req.body.items;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'items (dizi) zorunlu.', code: 'VALIDATION_ERROR' });
    const saved = upsertPlmStyleLinks(items, req.currentUser);
    userAccess.appendAudit(req.currentUser, 'PLM_STYLE_LINKS_IMPORT', 'corenectum', {
      received: items.length,
      added: saved.added,
      updated: saved.updated,
      invalid: saved.invalid,
      total: saved.count,
    });
    res.json({ ok: true, ...saved });
  } catch (err) { apiError(res, err, 'PLM bağlantıları içe aktarılamadı.'); }
});
// PLM Sync and Browser & Remote Debugging MUST use the same canonical CDP
// service. The legacy PLM path opened edge://inspect in the system Edge while
// the real automation path could also launch Buyer Log's persistent Edge
// profile. One action therefore created multiple windows/tabs and still failed
// its own readiness check. These routes now expose the same state and launcher
// used by every other browser automation feature.
async function plmBrowserRuntimeStatus() {
  const status = await browserDebugService.getRuntimeStatus();
  const ready = Boolean(status && status.connectionState === 'READY' && status.endpoint);
  return {
    ...status,
    existingProfileReady: ready,
    sameWindowReady: ready,
    browserFound: Boolean(status && status.resolved && status.resolved.installed),
    browser: status && status.resolved ? status.resolved.resolvedBrowser : '',
    profileMode: status && status.strategy ? status.strategy.mode : '',
    openMode: ready ? 'canonical-cdp-ready' : 'canonical-cdp-setup-required',
  };
}
/* CoreNectum PLM direct API — no Edge/CDP/browser session required.
   The Bearer token is held only in backend process memory and disappears on
   Buyer Log restart. It is never returned to the renderer after being set.

   Contextual PLM SYNC model görseli gösteren modüllerde de çalışır. Bu
   nedenle yalnız CP/Orders/Collection kapısı yeterli değildir; erişim yine
   kullanıcının GERÇEKTEN sahip olduğu Buyer Log alanlarından biriyle
   sınırlandırılır. Browser/Remote Debugging yetkileri bu listeye eklenmez. */
const PLM_CONTEXT_IMAGE_ACCESS_AREAS = ['cp','orders','koleksiyon','priceanalysis','lfl','opencosting','backlog','shipping'];
const requirePlmContextAccess = (req,res,next) => {
  const profile=req.currentUser;
  if(profile&&PLM_CONTEXT_IMAGE_ACCESS_AREAS.some(area=>userAccess.hasArea(profile,area)))return next();
  // OAB contextual görsel sync yalnız Overview + OAB.VIEW birleşimiyle açılır;
  // sırf Overview erişimi CoreNectum/PLM API kapısını genişletmez.
  if(profile&&userAccess.hasArea(profile,'overview')&&userAccess.hasCapability(profile,'OAB.VIEW'))return next();
  return res.status(403).json({error:'Bu işlem için gerekli PLM görsel erişim alanı bulunmuyor.',code:'ACCESS_AREA_REQUIRED'});
};
const PLM_CONTEXT_SCOPE_AREA = Object.freeze({
  cp:'cp', orders:'orders', koleksiyon:'koleksiyon',
  'backlog-detail':'backlog', 'lfl-detail':'lfl', 'price-supplier-detail':'priceanalysis',
  'shipping-comparison':'shipping', 'quotations-detail':'koleksiyon',
  'pricing-history':'koleksiyon', 'pricing-history-modal':'koleksiyon',
  'open-costing':'opencosting', 'oab-drilldown':'overview',
});
function plmContextScopeAllowed(req, res){
  const scope=String(req.body&&req.body.scope||'').trim();
  const area=PLM_CONTEXT_SCOPE_AREA[scope];
  // Eski/ana akışlar yalnız kendi üç ana PLM alanında çalışmaya devam eder.
  if(!area){
    if(['cp','orders','koleksiyon'].some(key=>userAccess.hasArea(req.currentUser,key)))return true;
    res.status(403).json({error:'Bu PLM görsel kapsamına erişim yetkiniz bulunmuyor.',code:'ACCESS_AREA_REQUIRED'});
    return false;
  }
  if(!userAccess.hasArea(req.currentUser,area)){
    res.status(403).json({error:'Bu PLM görsel kapsamına erişim yetkiniz bulunmuyor.',code:'ACCESS_AREA_REQUIRED',area});
    return false;
  }
  if(scope==='oab-drilldown'&&!userAccess.hasCapability(req.currentUser,'OAB.VIEW')){
    res.status(403).json({error:'OAB verilerine erişim yetkiniz bulunmuyor.',code:'PERMISSION_REQUIRED',permission:'OAB.VIEW'});
    return false;
  }
  return true;
}
app.get('/api/corenectum-api/status', requirePlmContextAccess, (req, res) => {
  res.set('Cache-Control', 'no-store').json({ ok:true, status:coreNectumApiSettings.publicSettings(req.currentUser.id) });
});
app.post('/api/corenectum-api/token', requirePlmContextAccess, express.json({ limit:'32kb' }), (req, res) => {
  try {
    const status = coreNectumApiSettings.saveToken(req.currentUser.id, req.body && req.body.token);
    userAccess.appendAudit(req.currentUser, 'CORENECTUM_API_TOKEN_SET', 'corenectum', { mode:'direct-bearer', persistence:status.persistence });
    res.set('Cache-Control', 'no-store').json({ ok:true, status });
  } catch (err) { automationError(res, err, 'CoreNectum API kimlik bilgisi kaydedilemedi.'); }
});
app.delete('/api/corenectum-api/token', requirePlmContextAccess, (req, res) => {
  try {
    const status = coreNectumApiSettings.clearToken(req.currentUser.id);
    userAccess.appendAudit(req.currentUser, 'CORENECTUM_API_TOKEN_CLEAR', 'corenectum', { mode:'direct-bearer' });
    res.set('Cache-Control', 'no-store').json({ ok:true, status });
  } catch (err) { automationError(res, err, 'CoreNectum API kimlik bilgisi temizlenemedi.'); }
});
app.post('/api/corenectum-api/test', requirePlmContextAccess, express.json({ limit:'32kb' }), async (req, res) => {
  try {
    const result = await coreNectumApiClient.testConnection(req.currentUser.id, req.body && req.body.token);
    userAccess.appendAudit(req.currentUser, 'CORENECTUM_API_TEST', 'corenectum', { ok:true, mode:'direct-bearer' });
    res.set('Cache-Control', 'no-store').json({ ok:true, result, status:coreNectumApiSettings.publicSettings(req.currentUser.id) });
  } catch (err) { automationError(res, err, 'CoreNectum API bağlantısı doğrulanamadı.'); }
});
/* Collection-only drag/drop identity resolver. The browser drag payload exposes
   the CoreNectum Attachment URL but not the PLM Code. Resolve it through the
   direct authenticated GetStyleList API; never drive Edge/CDP for this path. */
app.post('/api/corenectum-api/resolve-attachment', userAccess.requireArea('koleksiyon'), express.json({ limit:'16kb' }), async (req, res) => {
  try {
    const result = await coreNectumAttachmentIndex.resolve(req.currentUser.id, req.body && req.body.attachmentUrl, {
      language:String(req.body && req.body.language || '').toLowerCase()==='en'?'en':'tr',
    });
    userAccess.appendAudit(req.currentUser, 'PLM_DRAG_ATTACHMENT_RESOLVE', 'corenectum', {
      plmId:result.plmId, cached:Boolean(result.cached), scannedPages:result.scannedPages, scannedRows:result.scannedRows,
    });
    res.set('Cache-Control','no-store').json({ ok:true, ...result });
  } catch (err) { automationError(res, err, 'Sürüklenen PLM görseli modele bağlanamadı.'); }
});

app.get('/api/plm-style-links/browser/status', userAccess.requireAnyArea('cp', 'orders', 'koleksiyon'), async (_req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ ok:true, status:await plmBrowserRuntimeStatus() }); }
  catch (err) { automationError(res, err, 'Edge bağlantı durumu okunamadı.'); }
});
app.get('/api/plm-style-links/browser/diagnose', userAccess.requireAnyArea('cp', 'orders', 'koleksiyon'), async (_req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ ok:true, report:await browserDebugService.testConnection() }); }
  catch (err) { automationError(res, err, 'Edge bağlantı tanılaması yapılamadı.'); }
});
app.post('/api/plm-style-links/browser/prepare', userAccess.requireAnyArea('cp', 'orders', 'koleksiyon'), async (req, res) => {
  try {
    const result = await browserDebugService.enableAndLaunch({});
    const status = await plmBrowserRuntimeStatus();
    if (result && result.ok) userAccess.appendAudit(req.currentUser, 'PLM_BROWSER_DEBUG_READY', 'edge', {
      browser: status.browser || '', profileMode: status.profileMode || '', port: Number(status.endpoint && status.endpoint.port) || 0,
    });
    res.set('Cache-Control', 'no-store').json({ ok:Boolean(result && result.ok), result, status });
  } catch (err) { automationError(res, err, 'Edge bağlantısı hazırlanamadı.'); }
});

// userId -> { background }: kilidi sessiz bir iş mi tutuyor (bkz. lib/plm-priority).
const modelImageImportLocks = new Map();
const modelOperationProgress = new Map();
function setModelOperationProgress(userId, value, options){ if(options&&options.background)return; modelOperationProgress.set(String(userId||'moderator'), { ...(value||{}), updatedAt:Date.now() }); }
function clearModelOperationProgress(userId, options){ if(options&&options.background)return; modelOperationProgress.delete(String(userId||'moderator')); }
function modelImageMode(value){ return value === 'all' ? 'all' : 'missing'; }
function modelImageItemKey(item){ return parseLib.plmImageKey(item && item.plmId); }
function plmImageRefreshLog(event,payload={}){
  try{ console.info(`[${event}]`,JSON.stringify(payload)); }catch(_){ console.info(`[${event}]`); }
}
function plmImageHash(buffer){ return crypto.createHash('sha256').update(buffer).digest('hex'); }
/* v10.90 — SIFIRLAMA İLE GÖRSEL YAZMASININ YARIŞMASI.
   Tam sıfırlama birden fazla sahiplik katmanını sırayla temizler. Bu sırada
   bir PLM senkronu ya da manuel yükleme araya girerse, yeni görsel dosyası
   silinmiş depoya yazılır ama az sonra temizlenen imagemap onu unutur; ya da
   tersi olur. İkisi de sessiz tutarsızlık üretir. Sıfırlama boyunca bütün
   görsel YAZMA yolları 409 ile reddedilir; işlem biter bitmez (hata durumunda
   da) yeniden açılır — kalıcı kilit bırakılmaz. */
let modelImageResetInProgress = false;
function assertModelImageMutable(){
  if(!modelImageResetInProgress)return;
  const error=new Error('Model görselleri sıfırlanırken görsel kaydedilemez. İşlem bitince yeniden deneyin.');
  error.statusCode=409;error.code='MODEL_IMAGE_RESET_BUSY';throw error;
}
/* Görsel içe aktarma kullanıcı başına tektir. Kilidi SESSİZ bir iş tutuyorsa
   kullanıcının başlattığı iş 409 almaz: sessiz iş durdurulur ve kilit sınırlı
   süre beklenir (lib/plm-priority). İki kullanıcı işi için eski kural aynen. */
async function withModelImageImportLock(userId, fn, options = {}){
  assertModelImageMutable();
  return plmPriority.withLock(modelImageImportLocks, String(userId||'moderator'), {
    background: options.background === true,
    busyMessage: 'Başka bir model görseli içe aktarma işlemi devam ediyor.',
    busyCode: 'MODEL_IMAGE_IMPORT_BUSY',
    onWait: options.onWait,
  }, fn);
}
app.post('/api/plm-style-links/sync-links', userAccess.requireAnyArea('cp', 'orders', 'koleksiyon'), express.json({ limit: '16mb' }), async (req, res) => {
  try {
    const raw=Array.isArray(req.body&&req.body.items)?req.body.items:null;
    if(!raw)return res.status(400).json({error:'items (dizi) zorunlu.',code:'VALIDATION_ERROR'});
    setModelOperationProgress(req.currentUser.id,{kind:'links',phase:'PLM linki aranıyor',current:0,total:raw.length,model:''});
    const items=raw.map(item=>({...item,needImage:false}));
    // Kapsam istemciden gelir (koleksiyon/cp/orders): iş yalnız kendi
    // ekranında görünsün diye.
    const linkRun=await withPlmJob(req,{
      kind:'plm-links', scope:plmJobScope(req), total:items.length,
      label:`Model linki · ${items.length} model`, phase:'PLM linki aranıyor',
    }, async job => agentBrowserConnector.collectCoreNectumStyleLinks(req.currentUser.id,items,{
      ...getModelImageSettings(),
      onProgress:progress=>{
        setModelOperationProgress(req.currentUser.id,{kind:'links',...progress});
        job.report({phase:progress&&progress.phase,processed:progress&&progress.current,total:(progress&&progress.total)||items.length,activeModel:progress&&progress.model});
      },
    }));
    const collected=linkRun.result;
    for(const item of collected.failed||[]) plmJobs.addFailure(req.currentUser.id,linkRun.job.id,{plmId:item&&item.plmId,model:item&&item.styleName,error:(item&&item.error)||'Model linki bulunamadı.',code:(item&&item.code)||'PLM_LINK_NOT_FOUND'});
    plmJobs.update(req.currentUser.id,linkRun.job.id,{processed:items.length,succeeded:collected.links.length});
    setModelOperationProgress(req.currentUser.id,{kind:'links',phase:'Eşleştirme / kayıt',current:collected.links.length,total:raw.length,model:collected.links.at(-1)?.plmId||''});
    const saved=upsertPlmStyleLinks(collected.links,req.currentUser);
    userAccess.appendAudit(req.currentUser,'PLM_LINK_SYNC','corenectum',{requested:collected.requested,found:collected.links.length,failed:collected.failed.length,scannedPages:collected.scannedPages,scannedRows:collected.scannedRows,added:saved.added,updated:saved.updated});
    res.json({ok:true,...saved,requested:collected.requested,found:collected.links.length,scannedPages:collected.scannedPages,scannedRows:collected.scannedRows,failedItems:collected.failed,images:[],imagesSaved:0,jobId:linkRun.job.id});
  } catch(err){automationError(res,err,'CoreNectum PLM bağlantıları otomatik alınamadı.');}
  finally { clearModelOperationProgress(req.currentUser&&req.currentUser.id); }
});
/* ===================================================================
   KANONİK MODEL GÖRSELİ ALIM YOLU — sunucu bağlantıları.

   Canlı CoreNectum senkronu ve hazır BUYERLOG_IMPORT paketi buradan AYNI
   plm-image-ingest örneğine bağlanır. İkinci bir depo/kayıt yolu yoktur:
   kimlik parse.js anahtarları, depo saveCollectionImage, kayıt
   patchPlmImageLinks, sahiplik plm-image-ownership.
   =================================================================== */
/* KANONİK GÖRSEL KAYDI DEĞİŞTİ (overrides.imagemap). Bu sunucuya bağlı açık
   ekranlar kendi kayıt kopyasını yenilemeden tazelemelidir; aksi hâlde başka
   bir kullanıcının değiştirdiği görsel, kanonik kaydı satır görselinden önce
   okuyan CP/Siparişler/Koleksiyon hücrelerinde sayfa yenilenene kadar eski
   kalıyordu. Olay DEĞER TAŞIMAZ (PLM kimliği/ref yok): her istemci kendi
   yetkili kapsamını mevcut kapsamlı uçlardan okur. Canlı akış kopuksa
   shared-revision yoklaması yedektir. Ateşle-unut; görsel yazmasını bozmaz. */
let modelImageRevisionTimer = null, modelImageRevisionActor = '';
function notifyModelImageRegistryChanged(originClientId = null, actorId = '') {
  try { liveEvents.notifyChange('model-images', originClientId, null); }
  catch (error) { logRuntimeFailure('modelImageRegistryLive', error); }
  // Toplu PLM/dağıtım partileri tek shared-revision yazımında birleşir (kira + dosya yazımı).
  modelImageRevisionActor = String(actorId || modelImageRevisionActor || '');
  if (modelImageRevisionTimer) return;
  modelImageRevisionTimer = setTimeout(() => {
    const actor = modelImageRevisionActor; modelImageRevisionTimer = null; modelImageRevisionActor = '';
    void sharedRevisionStore.update('modelImages', { actorId: actor }).catch(error => logRuntimeFailure('sharedRevision', error));
  }, 1000);
  if (typeof modelImageRevisionTimer.unref === 'function') modelImageRevisionTimer.unref();
}
// Senkron/PLM içe aktarma ve paylaşılan dağıtım (cihazlar arası) yolu.
function patchPlmImageLinksAndNotify(links) {
  const saved = patchPlmImageLinks(links);
  if (saved && Number(saved.updated) > 0) notifyModelImageRegistryChanged(null);
  return saved;
}
function canonicalPlmImageIngest(owner) {
  return plmImageIngestLib.createPlmImageIngest({
    owner,
    ownership: plmImageOwnership,
    getImage: ref => getCollectionImage(ref),
    // Toplu yol: dosya asenkron yazılır, indeks bağlantıdan önce TEK kez
    // kalıcılaşır (flushImages). Görsel başına indeks yazması yok.
    saveImage: payload => saveCollectionImageDeferred(payload),
    deleteImage: ref => deleteCollectionImageDeferred(ref),
    flushImages: () => flushCollectionImageIndex(),
    patchLinks: links => patchPlmImageLinksAndNotify(links),
    readImageBytes: found => fs.readFileSync(found.full),
  });
}
/* ===================================================================
   PAYLAŞILAN MODEL GÖRSELİ DAĞITIMI — sunucu bağlantıları.

   HARD RULE: tablo/hover/drilldown görselleri HER ZAMAN yerel
   collection-images deposundan gelir. Aşağıdaki depo yalnız bir DAĞITIM
   katmanıdır; ağ yavaş ya da kopuksa senkron gecikir, çizim gecikmez.

   Çakışma sırası dosya zaman damgasına değil, paylaşılan ve monoton bir
   sayaca dayanır. Sayaç deponun KENDİ revision.json'udur; SharedRevisionStore
   bilerek kullanılmaz çünkü o depo uygulamanın her yerinde ateşle-unut
   çağrılır ve await edilmesi o sözleşmeyi bozardı. */
const MODEL_IMAGE_SYNC_STATE_FILE = path.join(LOCAL_DATA_ROOT, 'model-image-sync-state.json');
const sharedModelImageStore = sharedImageStoreLib.createSharedImageStore({
  getSharedSyncRoot: async () => (await syncSettings.read()).sharedSyncRoot,
  getDeviceId: () => localDb.getDeviceId(),
});
const modelImageDistribution = modelImageDistributionLib.createModelImageDistribution({
  sharedStore: sharedModelImageStore,
  ownership: plmImageOwnership,
  readState: () => { try { return JSON.parse(fs.readFileSync(MODEL_IMAGE_SYNC_STATE_FILE, 'utf8')); } catch (_) { return modelImageDistributionLib.emptyState(); } },
  writeState: value => { atomicWriteJson(MODEL_IMAGE_SYNC_STATE_FILE, value); return value; },
  getImage: ref => getCollectionImage(ref),
  readImageBytes: found => fs.readFileSync(found.full),
  saveImage: payload => saveCollectionImageDeferred(payload),
  deleteImage: ref => deleteCollectionImageDeferred(ref),
  flushImages: () => flushCollectionImageIndex(),
  patchLinks: links => patchPlmImageLinksAndNotify(links),
  onTrace: (event, detail) => plmImageRefreshLog(event, detail),
});

const LEGACY_SHARED_GLOBAL_IMAGE_MIGRATION_FILE = path.join(LOCAL_DATA_ROOT, 'collection-image-scope-migration-v1.json');
function retireLegacySharedGlobalImageRefs() {
  try {
    if (fs.existsSync(LEGACY_SHARED_GLOBAL_IMAGE_MIGRATION_FILE)) return { migrated:false, reason:'already-done' };
    const store = plmImageOwnership.loadOwnership();
    const overrides = loadOverrides();
    overrides.imagemap = overrides.imagemap && typeof overrides.imagemap === 'object' ? overrides.imagemap : {};
    const retired = [];
    for (const [key, record] of Object.entries(store.owners || {})) {
      if (!(Number(record && record.sharedRevision) > 0)) continue;
      const current = String(overrides.imagemap[key] || '').trim();
      if (!current || current !== String(record.imageRef || '').trim()) continue;
      // Empty tombstone intentionally blocks fallback to an older PLM-only
      // key until this user's own PLM flow refreshes the identity.
      overrides.imagemap[key] = '';
      retired.push(key);
    }
    if (retired.length) {
      overrides._revisions = overrides._revisions || {};
      overrides._revisions.orders = (Number(overrides._revisions.orders) || 0) + 1;
      saveOverrides(overrides, overrides._revision);
      plmImageOwnership.forget(retired);
    }
    atomicWriteJson(LEGACY_SHARED_GLOBAL_IMAGE_MIGRATION_FILE, {
      schemaVersion:1, migratedAt:new Date().toISOString(), retired:retired.length,
    });
    return { migrated:true, retired:retired.length };
  } catch (error) {
    logRuntimeFailure('legacySharedImageScopeMigration', error);
    return { migrated:false, error:error && error.code || error && error.message || String(error) };
  }
}
const legacySharedImageScopeMigration = retireLegacySharedGlobalImageRefs();
markStartup('COLLECTION_IMAGE_SCOPE_MIGRATION', legacySharedImageScopeMigration);

const COLLECTION_SHARED_IMAGE_CACHE_FILE = path.join(LOCAL_DATA_ROOT, 'collection-shared-image-cache.json');
function readCollectionSharedImageCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(COLLECTION_SHARED_IMAGE_CACHE_FILE, 'utf8'));
    return raw && raw.schemaVersion === 1 && raw.entries && typeof raw.entries === 'object'
      ? raw : { schemaVersion:1, entries:{} };
  } catch (_) { return { schemaVersion:1, entries:{} }; }
}
function writeCollectionSharedImageCache(cache) {
  const next = cache && typeof cache === 'object' ? cache : { schemaVersion:1, entries:{} };
  next.schemaVersion = 1;
  next.entries = next.entries && typeof next.entries === 'object' ? next.entries : {};
  atomicWriteJson(COLLECTION_SHARED_IMAGE_CACHE_FILE, next);
  return next;
}
function collectionImageCacheKey(ownerId, item) {
  const owner = String(ownerId || '').trim();
  const record = String(item && item.recordId || '').trim();
  const normalized = plmImageIngestLib.normalizeRequest(item || {});
  return owner + '|' + (record || normalized.key || String(item && item.imageRef || '').trim());
}
function collectionSharedFilename(item, record) {
  const mime = String(record && record.mimeType || '').toLowerCase();
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg';
  const recordId = String(item && item.recordId || 'model').replace(/[^A-Za-z0-9_-]/g, '_').slice(0,80) || 'model';
  return 'collection-shared-' + recordId + '-' + String(record && record.contentHash || '').slice(0,12) + '.' + ext;
}
async function publishCollectionWorkspaceImages(ownerId) {
  const owner = String(ownerId || '').trim();
  if (!owner) return { queued:0, published:0, reason:'owner-required' };
  const grants = collectionPermissions.outgoing(owner);
  if (!collectionImageSyncPolicy.shouldPublishOwnerImages(grants, owner)) {
    return { queued:0, published:0, reason:'not-shared' };
  }
  const workspace = loadWorkspace(owner);
  const items = collectionImageSyncPolicy.workspaceSharedImageItems(workspace);
  const entries = [];
  for (const item of items) {
    const key = collectionImageSyncPolicy.sharedImageKey(item, plmImageIngestLib.normalizeRequest(item).key);
    const found = item.imageRef ? getCollectionImage(item.imageRef) : null;
    if (!key || !found) continue;
    entries.push({
      canonicalKey: 'collection:' + owner + ':' + key,
      source: sharedImageStoreLib.SOURCE_PLM,
      plmId: item.plmId,
      colourCode: item.colourCode || '',
      colour: item.colour || '',
      imageRef: item.imageRef,
      mimeType: (found.item && found.item.mimeType) || '',
      ownership: sharedImageStoreLib.OWNERSHIP_AUTOMATIC,
      status: sharedImageStoreLib.STATUS_AVAILABLE,
      sourceIdentity: 'collection:' + owner + ':' + String(item.recordId || key),
      sourceFetchedAt: new Date().toISOString(),
    });
  }
  const queued = modelImageDistribution.queuePublish(entries);
  let published = 0, pending = Number(queued && queued.pending) || 0;
  let guard = 0;
  while (pending > 0 && guard < 100) {
    const flushed = await modelImageDistribution.flushPublish({ limit:200, sourceIdentityPrefix:'collection:', dropNonMatching:true });
    published += Number(flushed && flushed.published) || 0;
    pending = Number(flushed && flushed.pending) || 0;
    if (flushed && flushed.available === false) break;
    if (flushed && flushed.error) break;
    guard += 1;
  }
  return { queued:Number(queued && queued.queued) || 0, published, pending, ownerId:owner, images:items.length };
}
async function syncCollectionWorkspaceImagesForUser(userId, ownerId) {
  const user = String(userId || '').trim();
  const owner = String(ownerId || '').trim();
  if (!user || !owner || !collectionPermissions.accessLevel(user, owner)) {
    throw Object.assign(new Error('Bu Koleksiyon görsellerine erişim yetkiniz bulunmuyor.'), { code:'COLLECTION_ACCESS_DENIED', statusCode:403 });
  }
  const workspace = loadWorkspace(owner);
  const items = collectionImageSyncPolicy.workspaceSharedImageItems(workspace);
  if (!items.length) return { ownerId:owner, requested:0, available:0, installed:0, reused:0, missing:0, workspaceUpdated:false };

  if (!(await sharedModelImageStore.available())) {
    return { ownerId:owner, requested:items.length, available:0, installed:0, reused:0, missing:items.length, workspaceUpdated:false, offline:true };
  }

  const normalizedItems = items.map(item => ({ item, normalized:{ key:collectionImageSyncPolicy.sharedImageKey(item, plmImageIngestLib.normalizeRequest(item).key) } })).filter(entry => entry.normalized.key);
  const sharedKeys = [...new Set(normalizedItems.flatMap(entry => [
    'collection:' + owner + ':' + entry.normalized.key,
    ...(entry.item.plmId ? ['collection:' + owner + ':' + parseLib.plmImageKey(entry.item.plmId)] : []),
  ]))];
  // Owner-scoped Collection assets may originate from PLM, ASAS or manual uploads.
  const records = await sharedModelImageStore.lookupMany(sharedKeys);
  const cache = readCollectionSharedImageCache();
  const replacements = new Map();
  let installed = 0, reused = 0, missing = 0, available = 0;

  for (const entry of normalizedItems) {
    const item = entry.item;
    const record = records.get('collection:' + owner + ':' + entry.normalized.key)
      || (item.plmId ? records.get('collection:' + owner + ':' + parseLib.plmImageKey(item.plmId)) : null)
      || null;
    if (!record || record.status !== sharedImageStoreLib.STATUS_AVAILABLE) {
      // An implicit PLM candidate with no local imgRef is not a missing
      // published asset. Do not show false missing-image warnings.
      if (item.imageRef) missing += 1;
      continue;
    }
    available += 1;
    const cacheKey = collectionImageCacheKey(owner, item);
    const cached = cache.entries[cacheKey];
    let imageRef = '';
    if (cached && cached.contentHash === record.contentHash && cached.imageRef && getCollectionImage(cached.imageRef)) {
      imageRef = cached.imageRef;
      reused += 1;
    } else {
      const buffer = await sharedModelImageStore.readObject(record);
      if (!buffer) { missing += 1; continue; }
      const stored = await saveCollectionImageDeferred({
        rowId:'collection-shared:' + owner + ':' + String(item.recordId || entry.normalized.key),
        filename:collectionSharedFilename(item, record),
        mimeType:record.mimeType,
        buffer,
      });
      imageRef = stored.id;
      cache.entries[cacheKey] = {
        ownerId:owner,
        recordId:String(item.recordId || ''),
        canonicalKey:entry.normalized.key,
        contentHash:record.contentHash,
        imageRef:stored.id,
        updatedAt:new Date().toISOString(),
      };
      installed += 1;
    }
    replacements.set(cacheKey, imageRef);
  }

  // Önbellek kaydı yeni görsellere işaret eder: önce indeks kalıcılaşır.
  if (installed) await flushCollectionImageIndex();
  writeCollectionSharedImageCache(cache);
  return { ownerId:owner, requested:items.length, available, installed, reused, missing, workspaceUpdated:false };
}
function collectionWorkspaceWithLocalImages(ownerId, workspace = null) {
  const owner = String(ownerId || '').trim();
  const source = workspace || loadWorkspace(owner);
  const cache = readCollectionSharedImageCache();
  // Startup /api/data excludes imagemap. Hydrate ONLY models in this authorised
  // Collection workspace, not the full cross-user registry. No PLM network call.
  const imagemap = loadOverrides().imagemap || {};
  const imageNamedIndex = parseLib.plmImageLazyNamedIndex(imagemap);
  const availability = new Map();
  const localImageExists = ref => {
    if (!ref) return false;
    if (!availability.has(ref)) availability.set(ref, Boolean(getCollectionImage(ref)));
    return availability.get(ref);
  };
  let changed = false;
  const rows = (Array.isArray(source && source.rows) ? source.rows : []).map(row => {
    if (!row || typeof row !== 'object') return row;
    const item = collectionImageSyncPolicy.rowSharedImageIdentity(row);
    const cached = item && cache.entries[collectionImageCacheKey(owner, item)];
    const sharedRef = String(cached && cached.imageRef || '').trim();
    const plmRef = String(parseLib.plmImageRef(imagemap, {
      plm: row.plmId, ccode: row.colourCode, colour: row.colour,
    }, imageNamedIndex) || '').trim();
    const sharedUrl = localImageExists(sharedRef) ? '/api/collection-images/' + encodeURIComponent(sharedRef) : '';
    const plmUrl = localImageExists(plmRef) ? '/api/collection-images/' + encodeURIComponent(plmRef) : '';
    if (!sharedUrl && !plmUrl) return row;
    changed = true;
    return { ...row,
      ...(sharedUrl ? { _sharedCollectionImageUrl: sharedUrl } : {}),
      ...(plmUrl ? { _serverPlmImageUrl: plmUrl } : {}),
    };
  });
  return changed ? { ...source, rows } : source;
}

async function syncAuthorizedCollectionImages(userId) {
  touchCollectionLiveUser(userId);
  await collectionPermissionsReady;
  await collectionPermissions.sync().catch(error => markStartup('COLLECTION_PERMISSION_SYNC_DEFERRED', { error:error && error.code || error && error.message || String(error) }));
  await publishCollectionWorkspaceImages(userId).catch(error => markStartup('COLLECTION_IMAGE_PUBLISH_DEFERRED', { userId, error:error && error.code || error && error.message || String(error) }));
  const owners = collectionPermissions.effectiveOwners(userId);
  const ownerIds = owners.map(item => item.ownerId);
  const replicaResults = [];
  for (const ownerId of ownerIds) {
    if (String(ownerId) === String(userId)) {
      replicaResults.push({ ownerId, synced:false, reason:'own-workspace-local-authority' });
      continue;
    }
    try { replicaResults.push(await collectionReplication.syncOwner(userId, ownerId)); }
    catch (error) { replicaResults.push({ ownerId, synced:false, error:error.code || error.message }); }
  }
  const replication = { ownerIds, results:replicaResults };
  const results = [];
  for (const ownerId of ownerIds) {
    if (String(ownerId) === String(userId)) {
      results.push({ ownerId, requested:0, available:0, installed:0, reused:0, missing:0, ownWorkspace:true });
      continue;
    }
    try { results.push(await syncCollectionWorkspaceImagesForUser(userId, ownerId)); }
    catch (error) { results.push({ ownerId, requested:0, installed:0, reused:0, missing:0, error:error.code || error.message }); }
  }

  const allowed = new Set(ownerIds);
  const cache = readCollectionSharedImageCache();
  let cacheChanged = false;
  for (const [key, value] of Object.entries(cache.entries)) {
    if (allowed.has(String(value && value.ownerId || ''))) continue;
    delete cache.entries[key];
    cacheChanged = true;
    const ref = String(value && value.imageRef || '');
    if (ref && !Object.values(cache.entries).some(entry => String(entry && entry.imageRef || '') === ref)) {
      try { deleteCollectionImage(ref); } catch (_) {}
    }
  }
  if (cacheChanged) writeCollectionSharedImageCache(cache);

  return {
    ownerIds,
    replication,
    results,
    requested:results.reduce((sum, item) => sum + (Number(item.requested) || 0), 0),
    available:results.reduce((sum, item) => sum + (Number(item.available) || 0), 0),
    installed:results.reduce((sum, item) => sum + (Number(item.installed) || 0), 0),
    reused:results.reduce((sum, item) => sum + (Number(item.reused) || 0), 0),
    missing:results.reduce((sum, item) => sum + (Number(item.missing) || 0), 0),
  };
}

/* Kanonik yazma sonuçlarını yayım kuyruğuna çevirir. Yayım ASENKRONDUR:
   kullanıcı görseli çoktan görür, ağ sonra yetişir; ağ yoksa kuyrukta bekler
   ve yerel başarı ASLA geri alınmaz. */
function collectionShareableImageKeys(userId, scope) {
  const owner = String(userId || '').trim();
  if (!owner || !collectionImageSyncPolicy.scopeUsesSharedImages(scope)) return new Set();
  if (!collectionImageSyncPolicy.shouldPublishOwnerImages(collectionPermissions.outgoing(owner), owner)) return new Set();
  try {
    const keys = collectionImageSyncPolicy.workspaceModelImageKeys(loadWorkspace(owner),
      item => plmImageIngestLib.normalizeRequest(item).key);
    // ASAS technical images use PLM-only keys; recipient may use that image
    // as a fallback for any colour of the same authorized Collection model.
    for (const key of [...keys]) keys.add(key.split('|')[0]);
    return keys;
  } catch (error) {
    logRuntimeFailure('collectionSharedImageEligibility', error);
    return new Set();
  }
}
function queueModelImagePublish(outcomes, source, {
  ownership = sharedImageStoreLib.OWNERSHIP_AUTOMATIC,
  collectionOwnerId = '',
} = {}) {
  const owner = String(collectionOwnerId || '').trim();
  const eligible = collectionShareableImageKeys(owner, 'koleksiyon');
  if (!eligible.size) return { queued:0, pending:0 };
  const entries = (Array.isArray(outcomes) ? outcomes : [])
    .filter(item => item && item.imageRef && item.key && eligible.has(item.key)
      && item.status !== plmImageIngestLib.COMMIT_FAILED && item.status !== plmImageIngestLib.COMMIT_MANUAL)
    .map(item => ({
      canonicalKey: 'collection:' + owner + ':' + item.key, source,
      plmId: item.plmId, colourCode: item.colourCode || '', colour: item.colour || '',
      imageRef: item.imageRef, contentHash: item.contentHash || '',
      mimeType: item.mimeType || '', ownership,
      status: sharedImageStoreLib.STATUS_AVAILABLE,
      sourceIdentity: 'collection:' + owner + ':' + (item.sourceIdentity || item.key),
      sourceFetchedAt: new Date().toISOString(),
    }));
  if (!entries.length) return { queued:0, pending:0 };
  const queued = modelImageDistribution.queuePublish(entries);
  // Eski sürümden kalmış genel CP/Orders kuyruğu bu sınırda temizlenir.
  void modelImageDistribution.flushPublish({
    limit:200, sourceIdentityPrefix:'collection:', dropNonMatching:true,
  }).catch(error => plmImageRefreshLog('SHARED_PUBLISH_DEFERRED', { error: (error && error.message) || String(error) }));
  return queued;
}

/* LOCAL → SHARED ön geçişi. Üst kaynağa çıkmadan ÖNCE çalışır ve yalnız
   gerçekten çözülemeyen kimlikleri geriye bırakır. Böylece bir kullanıcının
   indirdiği görsel için ekipteki kimse ASAS/PLM'i ikinci kez dövmez. */
/* MODEL ADI → PLM ID, SUNUCU TARAFINDA.
 *
 * Alt detay/rapor ekranlarının çoğunda PLM ID sütunu YOKTUR: OAB yalnız
 * "Option Adı"nı, LFL yalnız "MODEL ADI"nı bilir ve bu adlar PLM style
 * adlarıyla eşleşmez. İstemci uydurma bir kimlik üretmez; eşleşmenin doğru
 * kaynağı model ile PLM Kod'u AYNI satırda tutan ASAS sipariş kaydıdır (PLM
 * bağlantı listesi ikinci kaynak olarak kalır).
 *
 * Çözülemeyen kimlik SESSİZCE ATILMAZ: açık bir hata kalemi olarak döner,
 * böylece kullanıcı "hiçbir şey olmadı" sonucuyla karşılaşmaz. */
function resolveModelImageItemIdentities(rawItems, context = {}) {
  return modelImageIdentityResolver.resolveItems(rawItems, context);
}
function modelImageIdentityOrders(runtime) {
  return modelImageIdentityResolver.ordersFromRuntime(runtime);
}
/* Kullanıcının kendi Koleksiyon satırları: sipariş geçilmemiş (ASAS'ta
   olmayan) opsiyonlar için model kodu → PLM ID köprüsü. Yalnız PLM ID
   taşımayan kalem varsa okunur. */
function modelImageIdentityCollectionRows(userId, rawItems) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  if (!list.some(item => !parseLib.normalizePlmImageId(item && (item.plmId ?? item.plm ?? item['PLM ID'])))) return [];
  try { return loadWorkspace(String(userId || '')).rows || []; } catch (_) { return []; }
}

/* ANA RENK: ön+arka model görseli yalnız ana renge, Options görseli alt
   renklere. Elle seçim > PLM tek renk > Koleksiyon grup başı (CP /
   Siparişler / Backlog da aynı PLM için kullanır). Kural plm-main-colour.js
   içindedir; burada istekler işaretlenir ve senkron kancaları kurulur. */
function plmMainColourRoles(userId, requests) {
  const store = plmMainColour.loadStore();
  let collectionMain = new Map();
  try { collectionMain = plmMainColour.collectionMainColours(loadWorkspace(String(userId || '')).rows || []); } catch (_) { collectionMain = new Map(); }
  const resolve = (request, colourCodes) => {
    const entry = { ...plmMainColour.entryFor(store, request.plmId) };
    if (Array.isArray(colourCodes) && colourCodes.length) entry.colourCodes = colourCodes;
    return plmMainColour.resolveImageRole(request, { entry, collectionMainColour: collectionMain.get(plmMainColour.plmKey(request.plmId)) || '' });
  };
  for (const request of Array.isArray(requests) ? requests : []) {
    const role = resolve(request);
    request.imageRole = role.imageRole; request.roleProbe = role.roleProbe; request.roleDemote = role.roleDemote;
  }
  return {
    onStyleRows: rows => { if (plmMainColour.rememberStyleColours(store, rows)) plmMainColour.saveStore(store); },
    resolveImageRole: (item, row) => resolve(item, (Array.isArray(row && row.colors) ? row.colors : []).map(colour => colour && colour.colourCode).filter(Boolean)).imageRole,
  };
}

async function resolveModelImagesLocalFirst(requests, options = {}) {
  const source = options.source === sharedImageStoreLib.SOURCE_ASAS ? sharedImageStoreLib.SOURCE_ASAS : sharedImageStoreLib.SOURCE_PLM;
  const overrides = options.overrides || loadOverrides();
  const imagemap = overrides.imagemap || {};
  let store = options.store || plmImageOwnership.loadOwnership();
  /* ASAS görselinin kanonik kimliği MODEL düzeyindedir (PLM-only anahtar):
     ASAS Teknik Görsel alanı renk taşımaz ve depo da renksiz anahtarla yazar
     (bkz. asas-technical-images.js patchLinks colourCode:''). Renk taşıyan bir
     kimlikle planlamak, var olan görseli "yok" sayıp her renk için ASAS'a
     yeniden gitmek demekti. PLM tarafında kimlik renk düzeyindedir ve
     olduğu gibi kalır. */
  const planned = source === sharedImageStoreLib.SOURCE_ASAS
    ? (Array.isArray(requests) ? requests : []).map(item => ({ ...item, colourCode: '', colour: '' }))
    : requests;
  const plan = await modelImageDistribution.plan(planned, {
    source, mode: options.mode, overwriteManual: options.overwriteManual === true,
    force: options.force === true, imagemap, store,
    allowShared: options.allowShared === true,
  });
  let installed = { outcomes: [], overrides: { imagemap }, store, installed: 0 };
  if (plan.fromShared.length) {
    installed = await modelImageDistribution.installFromShared(plan.fromShared, { imagemap, store });
    store = installed.store || store;
  }
  return { plan, installed, store, overrides: installed.overrides || overrides, source };
}

/* Üst kaynağa çıkacak kimlikler için dağıtık kira. Kirası başka bir Buyer Log
   örneğinde olan kimlik bu turda ATLANIR: o örnek bitirince sonucu paylaşılan
   depodan gelir. Kira süreli olduğu için çöken bir örnek modeli kilitlemez. */
async function leaseUpstreamImageIdentities(items, source, { concurrency = 8, eligibleKeys = new Set(), ownerId = '' } = {}) {
  // CP, Orders and unshared Collection require ZERO shared-folder calls.
  // A shared Collection lease is scoped by the owner, never a global PLM key.
  return modelImageRefreshLeases.acquireCollectionRefreshLeases(items, {
    eligibleKeys, ownerId, concurrency,
    available: () => sharedModelImageStore.available(),
    acquire: canonicalKey => sharedModelImageStore.acquireRefreshLease(canonicalKey, source, { timeoutMs: 250 }),
  });
}

/* Tek bir dağıtım turu: önce bekleyen yayımlar, sonra delta çekme.
   Tek-uçuşludur — arka plan zamanlayıcısı ile elle tetikleme birbirinin
   üstüne binmez ve paylaşılan klasöre iki kat yük binmez. */
let sharedModelImageSyncInFlight = null;
async function syncSharedModelImagesOnce({ limit = 500 } = {}) {
  if (sharedModelImageSyncInFlight) return sharedModelImageSyncInFlight;
  // Nothing queued: do not even touch the SMB/OneDrive directory.
  if (!modelImageDistribution.status().pendingPublish) return { available:true, published:0, pendingPublish:0, lazy:true, collectionOnly:true };
  sharedModelImageSyncInFlight = (async () => {
    if (!(await sharedModelImageStore.available())) return { available:false, published:0, installed:0, collectionOnly:true };
    const published = await modelImageDistribution.flushPublish({
      limit:Math.min(500, Math.max(1, Number(limit) || 200)),
      sourceIdentityPrefix:'collection:',
      dropNonMatching:true,
    });
    return {
      available:true,
      published:published.published || 0,
      pendingPublish:published.pending || 0,
      installed:0, tombstones:0, scanned:0, remaining:0,
      lazy:true, collectionOnly:true,
    };
  })().finally(() => { sharedModelImageSyncInFlight = null; });
  return sharedModelImageSyncInFlight;
}

/* MANUEL SAHİPLİĞİN DAĞITIMI.
   Kullanıcı elle bir görsel bağladığında karar yalnız yerel çıkarımda değil,
   AÇIK bir kayıtta durur ve MANUAL sahiplikle paylaşılan depoya yayımlanır.
   Böylece başka bir kullanıcının "PLM'den Tümünü Yenile" işlemi bu görseli
   ezemez. Referans boşsa yayımlanan şey bir MEZAR TAŞIDIR. */
function recordManualImageOwnership(items, collectionOwnerId = '', scope = '') {
  const owner = String(collectionOwnerId || '').trim();
  const eligible = collectionShareableImageKeys(owner, scope);
  const manual = [];
  const publishEntries = [];
  const tombstoneKeys = [];
  for (const item of Array.isArray(items) ? items : []) {
    const key = plmImageIngestLib.canonicalKeyFor(item);
    if (!key) continue;
    const canShare = eligible.has(key);
    const imageRef = String((item && item.imageRef) || '').trim();
    const identity = { plmId: item.plmId, colourCode: item.colourCode || '', colour: item.colour || item.color || '' };
    if (!imageRef) {
      tombstoneKeys.push(key);
      if (canShare) publishEntries.push({
        canonicalKey:'collection:' + owner + ':' + key, ...identity, source:sharedImageStoreLib.SOURCE_MANUAL,
        ownership:sharedImageStoreLib.OWNERSHIP_MANUAL, status:sharedImageStoreLib.STATUS_DELETED,
        sourceIdentity:'collection:' + owner + ':' + key,
      });
      continue;
    }
    const found = getCollectionImage(imageRef);
    if (!found) continue;
    let buffer = null;
    try { buffer = fs.readFileSync(found.full); } catch (_) { continue; }
    const contentHash = plmImageHash(buffer);
    const mimeType = (found.item && found.item.mimeType) || '';
    manual.push({ key, imageRef, hash: contentHash, mimeType, bytes: buffer.length, deviceId: localDb.getDeviceId() });
    if (canShare) publishEntries.push({
      canonicalKey: 'collection:' + owner + ':' + key, ...identity, source: sharedImageStoreLib.SOURCE_MANUAL,
      ownership: sharedImageStoreLib.OWNERSHIP_MANUAL, status: sharedImageStoreLib.STATUS_AVAILABLE,
      imageRef, contentHash, mimeType,
      sourceIdentity:'collection:' + owner + ':' + key,
      sourceFetchedAt:new Date().toISOString(),
    });
  }
  if (manual.length) plmImageOwnership.rememberManual(manual);
  if (tombstoneKeys.length) plmImageOwnership.forgetManual(tombstoneKeys);
  if (publishEntries.length) {
    modelImageDistribution.queuePublish(publishEntries);
    void modelImageDistribution.flushPublish({
      limit:200, sourceIdentityPrefix:'collection:', dropNonMatching:true,
    }).catch(error => plmImageRefreshLog('SHARED_PUBLISH_DEFERRED', { error:(error && error.message) || String(error) }));
  }
  return { manual: manual.length, tombstones: tombstoneKeys.length };
}

/* ASAS yazımlarının KÖKENİNİ kalıcı kılar.
   asas-technical-images.js kendi durum dosyasını tutar ama sahiplik kaydına
   hiç dokunmazdı: sonuç olarak her ASAS görseli sahiplik çıkarımında MANUEL
   görünüyordu ve hangi üst kaynaktan geldiği hiçbir yerde yazmıyordu. Dağıtım
   katmanı bu bilgiyi zorunlu kılar. */
function recordAsasImageProvenance(links) {
  const entries = [];
  const outcomes = [];
  for (const link of Array.isArray(links) ? links : []) {
    const key = parseLib.plmImageKey(link && link.plmId);
    const imageRef = String((link && link.imageRef) || '').trim();
    if (!key || !imageRef) continue;
    const found = getCollectionImage(imageRef);
    if (!found) continue;
    let buffer = null;
    try { buffer = fs.readFileSync(found.full); } catch (_) { continue; }
    const contentHash = plmImageHash(buffer);
    entries.push({
      key, owner: plmImageOwnership.OWNER_ASAS, imageRef,
      sourceType: sharedImageStoreLib.SOURCE_ASAS, sourceIdentity: contentHash,
      hash: contentHash, mimeType: (found.item && found.item.mimeType) || '', bytes: buffer.length,
      sourceFetchedAt: new Date().toISOString(),
    });
    outcomes.push({
      key, plmId: link.plmId, colourCode: link.colourCode || '', colour: link.colour || '',
      imageRef, contentHash, mimeType: (found.item && found.item.mimeType) || '',
      sourceIdentity: contentHash, status: plmImageIngestLib.COMMIT_WRITTEN,
    });
  }
  if (entries.length) plmImageOwnership.rememberAutomatic(entries);
  return outcomes;
}

/* Paylaşılandan kurulan görselleri istemcinin beklediği images[] biçimine
   çevirir; kaynak/köken bilgisi korunur. */
function sharedInstallPayload(outcomes) {
  return (Array.isArray(outcomes) ? outcomes : [])
    .filter(item => item && item.imageRef && item.status !== 'failed')
    .map(item => ({
      plmId: item.plmId, colourCode: item.colourCode || '', colour: item.colour || '',
      imageRef: item.imageRef, url: item.url || '', mimeType: item.mimeType || '', size: item.size || 0,
      sourceType: item.source || '', imageVersion: item.imageVersion || '',
      existing: item.status !== 'installed', unchanged: item.status === 'unchanged',
      oldRef: item.currentRef || '', origin: modelImageDistributionLib.ORIGIN_SHARED,
    }));
}

/* İstemcinin beklediği images[] gövdesi. Kanonik sonuçlar (outcomes) tek
   yerde çevrilir ki iki uç (canlı senkron / paket) aynı biçimi döndürsün. */
function plmImagePayload(outcomes) {
  return (Array.isArray(outcomes) ? outcomes : [])
    .filter(item => item && item.imageRef && item.status !== plmImageIngestLib.COMMIT_FAILED && item.status !== plmImageIngestLib.COMMIT_MANUAL)
    .map(item => ({
      plmId: item.plmId, colourCode: item.colourCode || '', colour: item.colour || '',
      imageRef: item.imageRef, url: item.url || '', mimeType: item.mimeType || '', size: item.size || 0,
      sourceType: item.sourceType || '', imageVersion: item.imageVersion || '',
      existing: item.status !== plmImageIngestLib.COMMIT_WRITTEN,
      unchanged: item.status === plmImageIngestLib.COMMIT_UNCHANGED,
      oldRef: item.currentRef || '',
    }));
}
/* İlerleme sayıları UYDURULMAZ: her biri gerçekten sayılan bir iştir.
   (paket sözleşmesi E maddesi) */
function plmImageJobCounts(counts) {
  const value = counts || {};
  return {
    requested: value.requested || 0, resolved: value.resolved || 0, unresolved: value.unresolved || 0,
    stylesProcessed: value.stylesProcessed || 0, optionImagesFound: value.optionImagesFound || 0,
    downloadsCompleted: value.downloadsCompleted || 0, cacheHits: value.cacheHits || 0,
    fallbacksUsed: value.fallbacksUsed || 0, manualPreserved: value.manualPreserved || 0,
    missing: value.missing || 0, failed: value.failed || 0, bytesDownloaded: value.bytesDownloaded || 0,
  };
}
app.post('/api/model-images/import-plm', requirePlmContextAccess, express.json({ limit: '16mb' }), (req,res)=>runPlmImageImport(req,res));
/* Shared by the route above and the Office image import capability, which
   calls it in-process with the owner's own profile (req.onPlmJob receives the
   job id; req.assertAuthority is rechecked before PLM is contacted). */
async function runPlmImageImport(req,res){
  if(!plmContextScopeAllowed(req,res))return;
  const imageJobRef = { id: null };
  let apiSession = null;
  let checkpoint = null;
  let beforeImagemap = {};
  let requestedPlmIds = [];
  try {
    const raw=Array.isArray(req.body&&req.body.items)?req.body.items:null,mode=modelImageMode(req.body&&req.body.mode);
    // "Tümünü Yenile" otomatik görselleri tazeler; kullanıcının ELLE koyduğu
    // görseli yine EZMEZ. Üzerine yazma AÇIK bir kullanıcı kararıdır.
    const overwriteManual=Boolean(req.body&&req.body.overwriteManual);
    if(!raw)return res.status(400).json({error:'items (dizi) zorunlu.',code:'VALIDATION_ERROR'});
    plmImageRefreshLog('PLM_IMAGE_REFRESH_START',{mode,requested:raw.length,overwriteManual});
    const background=plmJobBackground(req);
    // Önce kullanıcı: kullanıcı işi sessiz işleri durdurur; kullanıcı işi sürerken sessiz başlamaz.
    plmPriority.admit(req.currentUser.id, { background });
    setModelOperationProgress(req.currentUser.id,{kind:'images',phase:'Download',current:0,total:raw.length,model:''},{background});
    imageJobRef.id = plmJobs.create(req.currentUser.id, {
      kind: 'plm-images', scope: plmJobScope(req), total: raw.length,
      label: 'Model gorseli · ' + raw.length + ' model (PLM)',
      phase: 'PLM cozumleniyor',
      background,
    }).id;
    if(typeof req.onPlmJob==='function')req.onPlmJob(imageJobRef.id);

    const reportStage = stage => reportImageProgress(req, imageJobRef, { stage, model: '' });
    reportStage('waiting-lock');

    /* Phase timing (field report: 129-model job ~9 min with 124 cache hits).
       Names and durations only — no PLM data — so backend.log shows which
       step waits (local plan, shared OneDrive store, lease, PLM API). */
    const phaseStartedAt=Date.now();let phaseMark=phaseStartedAt;
    const phaseLog=(phase,extra={})=>{const now=Date.now();plmImageRefreshLog('PLM_IMAGE_PHASE',{phase,ms:now-phaseMark,totalMs:now-phaseStartedAt,...extra});phaseMark=now;};
    const result=await withModelImageImportLock(req.currentUser.id,async()=>{
      phaseLog('lock');
      reportStage('preparing');
      const before=loadOverrides(),imagemap=before.imagemap||{},styleLinks=loadPlmStyleLinks().links||{};
      beforeImagemap={...imagemap};
      // İstekler TEKİLLEŞTİRİLİR: aynı PLM+Renk iki kez API'ye gitmez.
      /* PLM ID taşımayan alt detay kalemleri önce model adı üzerinden çözülür;
         çözülemeyenler SESSİZCE ATILMAZ, hata kalemi olarak raporlanır. */
      let cachedOrders=[];try{cachedOrders=modelImageIdentityOrders(cacheForUser(req.currentUser.id));}catch(_){cachedOrders=[];}
      const identity=resolveModelImageItemIdentities(raw,{orders:cachedOrders,styleLinks,collectionRows:modelImageIdentityCollectionRows(req.currentUser.id,raw)});
      const seen=new Set(),requests=[];
      for(const item of identity.resolved){
        const plmId=String(item&&item.plmId||'').trim();
        if(!parseLib.plmImageKey(plmId))continue;
        const colourCode=String(item&&item.colourCode||'').trim(),colour=String(item&&item.colour||item&&item.color||'').trim();
        const key=`${coreNectumStyleApi.coreId(plmId)}|${coreNectumStyleApi.normalizeColourCode(colourCode)}|${colour.toUpperCase()}`;
        if(seen.has(key))continue;seen.add(key);
        // Style ID istemciden DEĞİL kalıcı PLM link deposundan gelir; yoksa
        // GetStyleList zaten çözer.
        const styleLink=styleLinks[plmStyleLinks.normalizeNumericId(plmId)];
        requests.push({plmId,colourCode,colour,imageRole:coreNectumStyleApi.normalizeImageRole(item&&item.imageRole),groupRole:item&&item.groupRole,styleName:String(item&&item.styleName||'').trim(),styleId:String(styleLink&&styleLink.styleId||'')});
      }
      requestedPlmIds=requests.map(item=>item.plmId);
      phaseLog('identity',{requests:requests.length,unresolved:identity.unresolved.length});
      const mainColourRoles=plmMainColourRoles(req.currentUser.id,requests);
      if(!requests.length)return {overrides:before,requested:0,images:[],imagesSaved:0,failedItems:identity.unresolved,imageFailedItems:identity.unresolved,mode,counts:plmImageJobCounts({}),status:plmImageJobStore.STATUS_COMPLETED};

      /* LOCAL → SHARED → PLM. Üst kaynağa yalnız hiçbir yerde bulunamayan
         kimlikler gider. Kaynak SIKIDIR: ASAS kökenli paylaşılan bir nesne
         bir PLM isteğini karşılayamaz. */
      const sharedForCollection = collectionImageSyncPolicy.scopeUsesSharedImages(plmJobScope(req));
      reportStage('local-cache');
      const first = await resolveModelImagesLocalFirst(requests, {
        source: sharedImageStoreLib.SOURCE_PLM, mode, overwriteManual,
        force: Boolean(req.body && req.body.force), overrides: before,
        allowShared: false,
      });
      phaseLog('local-first-plan',{upstream:first.plan.upstream.length});
      const sharedImages = sharedInstallPayload(first.installed.outcomes);
      const eligibleSharedKeys = collectionShareableImageKeys(req.currentUser.id, plmJobScope(req));
      reportStage('shared-lease');
      const upstreamLease = await leaseUpstreamImageIdentities(first.plan.upstream, sharedImageStoreLib.SOURCE_PLM, {
        ownerId: req.currentUser.id, eligibleKeys: eligibleSharedKeys,
      });
      phaseLog('shared-lease',{held:upstreamLease.held.length,busy:upstreamLease.busy.length,protected:upstreamLease.protectedCount});
      /* Üst kaynağa giden istek HER ZAMAN yukarıda kurulan asıl istektir.
         Plan kalemi yeniden istek gövdesine ÇEVRİLMEZ: Style ID yalnız
         kalıcı PLM link deposundan gelmelidir ve plan kaleminden yeniden
         türetmek o kuralı sessizce gevşetirdi. */
      const byKey = new Map(requests.map(request => [plmImageIngestLib.normalizeRequest(request).key, request]));
      const upstreamRequests = upstreamLease.held.map(planned => byKey.get(planned.key)).filter(Boolean);
      const distributionCounts = {
        ...first.plan.counts,
        sharedInstalled: first.installed.installed || 0,
        waitingOtherInstance: upstreamLease.busy.length,
      };
      if(!upstreamRequests.length){
        reportStage('releasing');
        await upstreamLease.release();
        const overridesNow = first.overrides || before;
        return {
          overrides: overridesNow, requested: requests.length, images: sharedImages,
          imagesSaved: first.installed.linksUpdated || 0, failedItems: identity.unresolved, imageFailedItems: identity.unresolved, mode,
          status: plmImageJobStore.STATUS_COMPLETED, counts: plmImageJobCounts({ requested: requests.length, cacheHits: first.plan.counts.localAvailable, manualPreserved: first.plan.counts.manualProtected }),
          distribution: distributionCounts,
        };
      }

      checkpoint = plmImageJobStore.createCheckpoint({
        jobId: imageJobRef.id, userId: String(req.currentUser.id), kind: 'plm-images',
        scope: plmJobScope(req), source: 'live', mode, overwriteManual, items: upstreamRequests,
      });
      try {
      if(typeof req.assertAuthority==='function')req.assertAuthority();
      reportStage('connecting');
      apiSession = await agentBrowserConnector.openCoreNectumStyleApiSession(req.currentUser.id, {
        isCancelled: () => plmJobs.isCancelled(req.currentUser.id, imageJobRef.id),
      });
      const run = await plmImageSyncService.runPlmImageSync({
        requests: upstreamRequests, mode, overwriteManual, checkpoint,
        // Revize görsel doğrulaması yalnız DAR açık yenilemede (Seçili / tek
        // model) istenir; "Tümünü Yenile" kimlik önbelleğiyle hızlı kalır.
        revalidate: mode==='all' && Boolean(req.body && req.body.revalidate===true),
        imagemap: (first.overrides && first.overrides.imagemap) || imagemap, store: first.store,
        ingest: canonicalPlmImageIngest(plmImageOwnership.OWNER_PLM),
        styleListLookup: codes => apiSession.styleListLookup(codes),
        styleImagesLookup: styleId => apiSession.styleImagesLookup(styleId),
        ...mainColourRoles,
        downloadImage: (url, options) => agentBrowserConnector.downloadCoreNectumAttachment(url, options),
        styleImagesConcurrency: coreNectumStyleApi.STYLE_IMAGES_CONCURRENCY,
        downloadConcurrency: coreNectumStyleApi.IMAGE_DOWNLOAD_CONCURRENCY,
        // Eski dosya yalnız AÇIK bir tam yenilemede silinir; kısmi işlerde
        // eski bayt yerinde kalır (başka bir kimlik onu kullanıyor olabilir).
        dropOldFiles: mode==='all',
        isCancelled: () => plmJobs.isCancelled(req.currentUser.id, imageJobRef.id),
        onProgress: progress => reportImageProgress(req, imageJobRef, progress),
      });
      phaseLog('plm-sync',{resolved:run.counts&&run.counts.resolved||0,downloads:run.counts&&run.counts.downloadsCompleted||0});
      /* YAYIM. Yerel yazma bitti, kullanıcı görseli görebiliyor; paylaşılan
         depoya taşıma buradan sonra ve asenkron olur. Ağ yoksa kuyrukta
         bekler, yerel başarı geri ALINMAZ. */
      reportStage('finalizing');
      if (sharedForCollection && eligibleSharedKeys.size) queueModelImagePublish(run.outcomes, sharedImageStoreLib.SOURCE_PLM, { collectionOwnerId:req.currentUser.id });
      /* Kaynak duyarlı "bulunamadı" belleği: PLM'in yok demesi ASAS için
         hiçbir şey söylemez. Açık bir yenileme yine deneyebilir. */
      modelImageDistribution.rememberNotFound((run.skipped || [])
        .filter(item => item && item.decision === 'missing' && item.key)
        .map(item => ({ canonicalKey: item.key, source: sharedImageStoreLib.SOURCE_PLM, code: 'PLM_IMAGE_MISSING' })));
      modelImageDistribution.clearNotFound((run.outcomes || [])
        .filter(item => item && item.imageRef && item.key)
        .map(item => ({ canonicalKey: item.key, source: sharedImageStoreLib.SOURCE_PLM })));

      const images=[...sharedImages, ...plmImagePayload(run.outcomes)];
      const failedItems=[...(run.failures||[]),...identity.unresolved];
      return {
        overrides: run.overrides||first.overrides||before,
        requested: requests.length,
        found: run.counts.resolved||0,
        images,
        imagesSaved: (run.linksUpdated||0)+(first.installed.linksUpdated||0),
        failedItems,
        imageFailedItems: failedItems,
        mode,
        status: run.status,
        counts: plmImageJobCounts({ ...run.counts, requested: requests.length, cacheHits: (run.counts.cacheHits||0)+first.plan.counts.localAvailable, manualPreserved: (run.counts.manualPreserved||0)+first.plan.counts.manualProtected }),
        distribution: distributionCounts,
        imagesDownloaded: run.counts.downloadsCompleted||0,
        imagesReplaced: images.filter(item=>!item.existing&&item.oldRef).length,
        imagesUnchanged: run.counts.cacheHits||0,
        imagesMissing: run.counts.missing||0,
        imagesFailed: failedItems.length,
        manualPreserved: run.counts.manualPreserved||0,
        batchLog: (run.resolution&&run.resolution.batchLog)||[],
        diagnostics: (apiSession&&typeof apiSession.diagnostics==='function'&&apiSession.diagnostics())||[],
        metadataCalls: run.metadataCalls||0,
        uniqueDownloads: run.uniqueDownloads||0,
      };
      } catch (upstreamError) {
        /* SESSİZ İŞ: üst kaynak (PLM) yoksa/iptal edildiyse yerel ve paylaşılan
           sonuç KAYBOLMAZ. Kullanıcı işi eski davranışı korur (hata fırlatır);
           arka plan işi, istemcinin "bulunamadı" sanmaması için açık bir
           `upstreamDeferred` koduyla yerel sonucu döndürür. Giriş istenmez. */
        if(!background)throw upstreamError;
        try{checkpoint.finish(plmImageJobStore.STATUS_PARTIAL,{error:upstreamError&&upstreamError.message});}catch(_){}
        checkpoint=null;
        plmImageRefreshLog('PLM_IMAGE_BACKGROUND_UPSTREAM_DEFERRED',{code:(upstreamError&&upstreamError.code)||'PLM_UPSTREAM_FAILED'});
        return {
          overrides: first.overrides || before, requested: requests.length, images: sharedImages,
          imagesSaved: first.installed.linksUpdated || 0, failedItems: identity.unresolved, imageFailedItems: identity.unresolved, mode,
          status: plmImageJobStore.STATUS_PARTIAL,
          counts: plmImageJobCounts({ requested: requests.length, cacheHits: first.plan.counts.localAvailable, manualPreserved: first.plan.counts.manualProtected }),
          distribution: distributionCounts,
          upstreamDeferred: { code: String((upstreamError&&upstreamError.code)||'PLM_UPSTREAM_FAILED').slice(0,60) },
        };
      } finally {
        reportStage('releasing');
        const releaseStarted = Date.now();
        const released = await upstreamLease.release();
        plmImageRefreshLog('PLM_IMAGE_LEASE_RELEASE', { ms:Date.now()-releaseStarted, protected:upstreamLease.protectedCount, ...released });
      }
    }, { background, onWait: () => reportStage('waiting-lock') });

    reportStage('finalizing');
    phaseLog('done');
    for(const item of result.imageFailedItems||[])plmJobs.addFailure(req.currentUser.id,imageJobRef.id,{plmId:item&&item.plmId,model:item&&item.styleName,error:(item&&item.error)||'PLM gorseli alinamadi.',code:(item&&item.code)||'PLM_IMAGE_MISSING'});
    plmJobs.update(req.currentUser.id,imageJobRef.id,{processed:result.requested,total:result.requested,succeeded:Math.max(0,result.requested-(result.imagesFailed||0))});
    plmImageRefreshLog('PLM_IMAGE_CACHE_INVALIDATED',{mode:result.mode,changed:result.imagesReplaced||0});
    plmImageRefreshLog('PLM_IMAGE_REFRESH_COMPLETE',{mode:result.mode,...result.counts});
    userAccess.appendAudit(req.currentUser,'PLM_IMAGE_IMPORT','corenectum',{mode:result.mode,...result.counts});
    // Sessiz iş tam overrides yerine yalnız değişen imagemap anahtarlarını alır.
    res.json({ok:true,...(background?plmImageSilentResponse.compactBackgroundImageResult(result,beforeImagemap,{relevantKeys:map=>requestedPlmIds.flatMap(plmId=>parseLib.plmImageKeysFor(map,plmId))}):result)});
    finishImageJob(req, imageJobRef, result.status===plmImageJobStore.STATUS_FAILED ? new Error('PLM gorsel isi basarisiz.') : null);
  } catch(err){ if(checkpoint)try{checkpoint.finish(plmImageJobStore.STATUS_FAILED,{error:err&&err.message});}catch(_){} finishImageJob(req, imageJobRef, err); automationError(res,err,'PLM model görselleri içe aktarılamadı.');}
  finally { if(apiSession)await apiSession.close().catch(()=>{}); clearModelOperationProgress(req.currentUser&&req.currentUser.id,{background:plmJobBackground(req)}); }
}
app.post('/api/model-images/import-asas', userAccess.requireAnyArea('cp', 'orders', 'koleksiyon'), express.json({ limit: '16mb' }), async (req,res)=>{
  const imageJobRef = { id: null };
  try {
    const raw=Array.isArray(req.body&&req.body.items)?req.body.items:null,mode=modelImageMode(req.body&&req.body.mode);
    if(!raw)return res.status(400).json({error:'items (dizi) zorunlu.',code:'VALIDATION_ERROR'});
    setModelOperationProgress(req.currentUser.id,{kind:'images',phase:'Download',current:0,total:raw.length,model:''});
    // Is kaydi: kapsam istemciden gelir; gorsel isi yalniz kendi ekraninda
    // gorunur ama sayfa degisince durmaz.
    imageJobRef.id = plmJobs.create(req.currentUser.id, {
      kind: 'plm-images', scope: plmJobScope(req), total: raw.length,
      label: 'Model gorseli · ' + raw.length + ' model (ASAS)',
      phase: 'Indiriliyor',
    }).id;
    const result=await withModelImageImportLock(req.currentUser.id,async()=>{
      await ensureDataLoaded(req.currentUser.id);const runtime=cacheForUser(req.currentUser.id),overrides=loadOverrides();
      /* Kimlik önce ÇÖZÜLÜR: PLM ID taşımayan alt detay kalemleri model adı
         üzerinden ASAS kaydına bağlanır. Çözülemeyenler sessizce düşmez. */
      const identity = resolveModelImageItemIdentities(raw, { orders: modelImageIdentityOrders(runtime), styleLinks: loadPlmStyleLinks().links || {}, collectionRows: modelImageIdentityCollectionRows(req.currentUser.id, raw) });
      const items = identity.resolved;
      if (!items.length) {
        return { mode, candidates: [], requested: raw.length, saved: 0,
          failed: identity.unresolved.length, failedItems: identity.unresolved, images: [], overrides,
          distribution: { identities: 0, localAvailable: 0, sharedPullable: 0, remoteRequired: 0, manualProtected: 0, unavailable: 0, sharedInstalled: 0, waitingOtherInstance: 0 } };
      }
      /* LOCAL → SHARED → ASAS. Paylaşılan depoda ASAS KÖKENLİ geçerli bir
         nesne varsa ASAS'a ikinci kez gidilmez; PLM kökenli bir nesne ise bu
         işlemi KARŞILAYAMAZ (kaynak sıkılığı). */
      const sharedForCollection = collectionImageSyncPolicy.scopeUsesSharedImages(plmJobScope(req));
      const first = await resolveModelImagesLocalFirst(items, {
        source: sharedImageStoreLib.SOURCE_ASAS, mode,
        overwriteManual: Boolean(req.body && req.body.overwriteManual),
        force: Boolean(req.body && req.body.force), overrides,
        allowShared: false,
      });
      const sharedImages = sharedInstallPayload(first.installed.outcomes);
      const eligibleSharedKeys = collectionShareableImageKeys(req.currentUser.id, plmJobScope(req));
      const upstreamLease = await leaseUpstreamImageIdentities(first.plan.upstream, sharedImageStoreLib.SOURCE_ASAS, {
        ownerId: req.currentUser.id, eligibleKeys: eligibleSharedKeys,
      });
      const keys=new Set(upstreamLease.held.map(item=>parseLib.plmImageKey(item.plmId)).filter(Boolean));
      const distributionCounts = {
        ...first.plan.counts,
        sharedInstalled: first.installed.installed || 0,
        waitingOtherInstance: upstreamLease.busy.length,
      };
      if(!keys.size){
        await upstreamLease.release();
        return { mode, candidates: first.plan.identities, requested: raw.length, saved: first.installed.linksUpdated || 0,
          failed: identity.unresolved.length, failedItems: identity.unresolved, images: sharedImages, overrides: first.overrides || overrides, distribution: distributionCounts };
      }
      try {
        // Eşleşme yalnız ASAS kaydındaki gerçek PLM Kod + Teknik Görsel alanından
        // yapılır. PLM Kodunu PIM Style ID sanarak tahmini URL üretilmez.
        const run = await asasTechnicalImages.syncAsasTechnicalImages({orders:runtime.asasOrders||[],overrides:first.overrides||overrides,mode,forceRetry:true,keys,
          getImage:ref=>getCollectionImage(ref),saveImage:payload=>saveCollectionImageDeferred(payload),deleteImage:ref=>deleteCollectionImageDeferred(ref),flushImages:()=>flushCollectionImageIndex(),
          collect:items=>agentBrowserConnector.collectAsasTechnicalImages(req.currentUser.id,items,{...getModelImageSettings(),onProgress:progress=>reportImageProgress(req,imageJobRef,progress)}),patchLinks:links=>patchPlmImageLinks(links)});
        /* KÖKEN KAYDI. ASAS görselleri eskiden hiçbir sahiplik izi
           bırakmıyordu; hangi kaynaktan geldikleri hiçbir yerde yazmıyordu ve
           dağıtımda bir ASAS isteğini karşılayıp karşılayamayacakları
           bilinemezdi. Artık OTOMATİK/ASAS olarak kaydedilir ve yayımlanır. */
        const asasOutcomes = recordAsasImageProvenance(run.images || []);
        if (sharedForCollection && eligibleSharedKeys.size) queueModelImagePublish(asasOutcomes, sharedImageStoreLib.SOURCE_ASAS, { collectionOwnerId:req.currentUser.id });
        modelImageDistribution.rememberNotFound((run.failedItems || [])
          .map(item => ({ canonicalKey: parseLib.plmImageKey(item && item.plmId), source: sharedImageStoreLib.SOURCE_ASAS, code: (item && item.code) || 'ASAS_TECHNICAL_IMAGE_MISSING' }))
          .filter(item => item.canonicalKey));
        modelImageDistribution.clearNotFound(asasOutcomes.map(item => ({ canonicalKey: item.key, source: sharedImageStoreLib.SOURCE_ASAS })));
        const failedItems = [...(run.failedItems || []), ...identity.unresolved];
        return { ...run, images: [...sharedImages, ...(run.images || [])], failedItems, failed: failedItems.length,
          saved: (run.saved || 0) + (first.installed.linksUpdated || 0), distribution: distributionCounts };
      } finally { await upstreamLease.release(); }
    });
    userAccess.appendAudit(req.currentUser,'ASAS_IMAGE_IMPORT','pim',{mode,requested:result.requested,saved:result.saved,failed:result.failed});res.json({ok:true,...result,images:result.images||[],imagesSaved:result.saved||0,imageFailedItems:result.failedItems||[]});
    finishImageJob(req, imageJobRef, null);
  } catch(err){ finishImageJob(req, imageJobRef, err); automationError(res,err,'ASAS model görselleri içe aktarılamadı.');}
  finally { clearModelOperationProgress(req.currentUser&&req.currentUser.id); }
});

// ---- Hazır PLM görsel paketi ve görsel iş durumu route'ları → server/routes/plm-image-package-routes.js ----
require('./routes/plm-image-package-routes')(app, {
  apiError,
  assertModelImageMutable,
  canonicalPlmImageIngest,
  express,
  finishImageJob,
  fs,
  getCollectionImage,
  loadOverrides,
  modelOperationProgress,
  path,
  plmImageJobCounts,
  plmImageJobStore,
  plmImageOwnership,
  plmImagePackage,
  plmImagePayload,
  plmImageRefreshLog,
  plmImageSyncService,
  plmJobScope,
  plmJobs,
  reportImageProgress,
  requirePlmContextAccess,
  userAccess,
  withModelImageImportLock,

});
/* ===================================================================
   PLM OPERASYON MERKEZİ — jobId bazlı iş uçları

   Kapsam (scope) süzgeci sayfalar arası karışmayı bitiren yerdir: her ekran
   yalnız kendi işlerini ister, kapsamsız istek ise operasyon merkezinin
   gördüğü tam listeyi döndürür. İşler arka planda sürdüğü için sayfa
   değişmesi bir işi durdurmaz.
   =================================================================== */
const PLM_JOB_SCOPES = ['koleksiyon', 'cp', 'orders', 'source'];

app.get('/api/plm-jobs', requirePlmContextAccess, (req, res) => {
  const scope = PLM_JOB_SCOPES.includes(String(req.query.scope || '')) ? String(req.query.scope) : '';
  const filter = { scope };
  if (req.query.running === '1') filter.running = true;
  if (req.query.running === '0') filter.running = false;
  res.set('Cache-Control', 'no-store').json({ ok: true, jobs: plmJobs.list(req.currentUser.id, filter) });
});

app.get('/api/plm-jobs/:id', requirePlmContextAccess, (req, res) => {
  const job = plmJobs.describe(req.currentUser.id, req.params.id);
  if (!job) return res.status(404).json({ error: 'İş bulunamadı.', code: 'PLM_JOB_NOT_FOUND' });
  res.set('Cache-Control', 'no-store').json({ ok: true, job, failures: plmJobs.failures(req.currentUser.id, req.params.id) });
});

/* İptal ANINDA sonlandırmaz; yalnız bayrak koyar. Çalışan iş bunu kendi
   güvenli noktasında görüp durur, böylece yarım yazılmış veri kalmaz. */
app.post('/api/plm-jobs/:id/cancel', requirePlmContextAccess, (req, res) => {
  const job = plmJobs.requestCancel(req.currentUser.id, req.params.id);
  if (!job) return res.status(404).json({ error: 'Çalışan bir iş bulunamadı.', code: 'PLM_JOB_NOT_FOUND' });
  res.json({ ok: true, job: plmJobs.describe(req.currentUser.id, req.params.id) });
});

// "Yalnız başarısızları yeniden dene" için gereken kimlikleri döndürür;
// yeniden çalıştırmayı istemci kendi akışıyla başlatır.
app.get('/api/plm-jobs/:id/failed-ids', requirePlmContextAccess, (req, res) => {
  const job = plmJobs.describe(req.currentUser.id, req.params.id);
  if (!job) return res.status(404).json({ error: 'İş bulunamadı.', code: 'PLM_JOB_NOT_FOUND' });
  res.json({ ok: true, scope: job.scope, kind: job.kind, plmIds: plmJobs.failedIds(req.currentUser.id, req.params.id) });
});

app.post('/api/plm-jobs/clear-finished', requirePlmContextAccess, (req, res) => {
  res.json({ ok: true, removed: plmJobs.clearFinished(req.currentUser.id) });
});

// Görsel işini sonlandırır. Hata varsa iş 'failed' olarak kapanır; böylece
// operasyon merkezinde neden bittiği görünür.
function finishImageJob(req, jobRef, error) {
  if (!jobRef || !jobRef.id) return;
  plmJobs.finish(req.currentUser.id, jobRef.id, error
    ? { status: 'failed', error: (error && error.message) || String(error) }
    : { status: 'succeeded' });
  jobRef.id = null;
}

/* Görsel rotalarında ilerleme hem eski tek slota hem de işin kendi kaydına
   yazılır. Eski uç korunuyor ki ona bakan mevcut istemci kodu bozulmasın. */
function reportImageProgress(req, jobRef, progress) {
  const value = progress || {};
  setModelOperationProgress(req.currentUser.id, { kind: 'images', ...value }, { background: plmPriority.isBackgroundRequest(req) });
  if (!jobRef || !jobRef.id) return;
  // Image stages count different units (models, styles, attachments). Keep
  // those counters separate from the requested records and final outcomes.
  const counters = value.stage
    ? { stage: value.stage, stageCurrent: value.current || 0, stageTotal: value.total || 0 }
    : { processed: value.current, total: value.total };
  plmJobs.update(req.currentUser.id, jobRef.id, {
    ...counters,
    phase: value.phase || (value.stage ? '' : undefined),
    activeModel: value.model == null && value.stage ? '' : value.model,
  });
}

// İstek gövdesinden/sorgusundan kapsam. Bilinmeyen değer 'genel'e düşer ki
// bir sayfa yanlışlıkla başka sayfanın kapsamını üstlenmesin.
function plmJobScope(req) {
  const raw = String((req.body && req.body.scope) || req.query.scope || '').trim();
  return PLM_JOB_SCOPES.includes(raw) ? raw : 'genel';
}

/* Bir PLM işini iş kaydıyla sarmalar. Eski setModelOperationProgress çağrıları
   KORUNUR: hâlen o uca bakan istemci kodu bozulmasın diye ikisi bir arada
   yürür; yeni arayüz jobId üzerinden okur. */
/* İstemcinin sessiz (arka plan) PLM isteği: public/plm-auth-recovery.js ile
   aynı başlık sözleşmesi. Böyle bir istekten doğan iş "background" işaretlenir;
   Operasyon Merkezi/sayfa şeridi onu kendiliğinden göstermez. */
function plmJobBackground(req) {
  return plmPriority.isBackgroundRequest(req);
}
async function withPlmJob(req, meta, fn) {
  const userId = req.currentUser.id;
  const background = meta.background === true || plmJobBackground(req);
  // Önce kullanıcı: kullanıcı işi sessizleri durdurur; kullanıcı işi sürerken sessiz başlamaz.
  plmPriority.admit(userId, { background });
  const job = plmJobs.create(userId, {
    kind: meta.kind, scope: meta.scope, label: meta.label, total: meta.total, phase: meta.phase,
    background,
  });
  const report = patch => plmJobs.update(userId, job.id, patch || {});
  const fail = failure => plmJobs.addFailure(userId, job.id, failure || {});
  const cancelled = () => plmJobs.isCancelled(userId, job.id);
  try {
    const result = await fn({ id: job.id, report, fail, cancelled });
    plmJobs.finish(userId, job.id, { status: cancelled() ? 'cancelled' : 'succeeded' });
    return { job: plmJobs.describe(userId, job.id), result };
  } catch (error) {
    plmJobs.finish(userId, job.id, { status: cancelled() ? 'cancelled' : 'failed', error: (error && error.message) || String(error) });
    error.plmJobId = job.id;
    throw error;
  }
}

app.post('/api/plm-style-links/sync', userAccess.requireAnyArea('cp', 'orders', 'koleksiyon'), express.json({ limit: '16mb' }), async (req, res) => {
  try {
    const items = req.body && req.body.items;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'items (dizi) zorunlu.', code: 'VALIDATION_ERROR' });
    // Incremental image lifecycle: existing usable PLM images are not fetched
    // again during a normal sync. Rebuild is an explicit advanced action.
    const beforeImages = loadOverrides();
    const existingImageMap = (beforeImages && beforeImages.imagemap) || {};
    const forceImages = Boolean(req.body && (req.body.forceImages || req.body.rebuildImageCache));
    const incrementalItems = items.map(item => {
      const plmId = String(item && item.plmId || '').trim();
      const requested = item && item.needImage !== false;
      const colourCode = String(item && item.colourCode || '').trim();
      const colourKey = colourCode ? parseLib.plmColourImageKey(plmId, colourCode) : '';
      const hasImage = colourCode ? String(existingImageMap[colourKey] || '').trim() !== '' : parseLib.plmImageUsable(existingImageMap, plmId);
      const needImage = requested && (forceImages || !hasImage);
      return { ...item, needImage };
    });
    const collected = await agentBrowserConnector.collectCoreNectumStyleLinks(req.currentUser.id, incrementalItems, {...getModelImageSettings(),forceRefreshImages:forceImages,onProgress:progress=>setModelOperationProgress(req.currentUser.id,{kind:'links',...progress})});
    const saved = upsertPlmStyleLinks(collected.links, req.currentUser);
    const storedImages = [];
    const imageLinks = [];
    const imageStorageFailed = [];
    let imageSaved = { overrides: beforeImages, updated: 0 };
    for (const link of collected.links) {
      const colourCode = String(link && link.colourCode || '').trim();
      const key = colourCode ? parseLib.plmColourImageKey(link && link.plmId, colourCode) : parseLib.plmImageKey(link && link.plmId);
      if (!key) continue;
      /* v6.38 — "zaten var mı" kontrolü artık GÖSTERİMLE aynı çözümlemeyi
         kullanıyor. Eskiden yalnız eski PLM-only anahtara bakılıyordu; silme
         mezar taşı renk anahtarında durduğu için kontrol "var" diyor, görsel
         çekilmiyordu — ya da çekilip eski anahtara yazılıyor ve mezar taşı
         tarafından gölgeleniyordu. Kullanıcı kararı: silinmiş görsel EKSİK
         sayılır ve yeniden yüklenir. */
      const map = (beforeImages && beforeImages.imagemap) || {};
      const hasImage = colourCode ? String(map[key] || '').trim() !== '' : parseLib.plmImageUsable(map, link && link.plmId);
      if (hasImage) {
        storedImages.push({ plmId: link.plmId, colourCode, imageRef: colourCode ? String(map[key] || '').trim() : parseLib.plmImageRef(map, { plm: link.plmId, ccode: '' }) || String(map[key] || '').trim(), existing: true });
        continue;
      }
      const image = link && link.image;
      if (!image || !image.base64) continue;
      try {
        const stored = await saveCollectionImageDeferred({ rowId: key, filename: image.filename, mimeType: image.mimeType, base64: image.base64 });
        storedImages.push({ plmId: link.plmId, colourCode, imageRef: stored.id, url: stored.url, mimeType: stored.mimeType, size: stored.size, imageVersion: stored.updatedAt, existing: false });
        imageLinks.push({ plmId: link.plmId, colourCode, imageRef: stored.id });
      } catch (imageError) { imageStorageFailed.push({ plmId: link.plmId, colourCode, error: imageError.message, code: 'PLM_IMAGE_STORAGE_FAILED' }); }
    }
    try {
      if (imageLinks.length) await flushCollectionImageIndex();
      imageSaved = imageLinks.length ? patchPlmImageLinks(imageLinks) : imageSaved;
    } catch (imageError) {
      for (const item of storedImages.filter(entry => !entry.existing)) { try { await deleteCollectionImageDeferred(item.imageRef); } catch (_) {} }
      storedImages.splice(0, storedImages.length, ...storedImages.filter(item => item.existing));
      imageStorageFailed.push({ plmId: '', error: imageError.message, code: imageError.code || 'PLM_IMAGE_LINK_FAILED' });
      imageSaved = { overrides: beforeImages, updated: 0 };
    }
    const imageFailedItems = [...(collected.imageFailed || []), ...imageStorageFailed].filter(failure => !storedImages.some(item => String(item.plmId) === String(failure.plmId)));
    userAccess.appendAudit(req.currentUser, 'PLM_STYLE_LINKS_SYNC', 'corenectum', {
      requested: collected.requested,
      found: collected.links.length,
      failed: collected.failed.length,
      imagesFound: collected.links.filter(item => item && item.image).length,
      imagesSaved: imageSaved.updated,
      scannedPages: collected.scannedPages,
      scannedRows: collected.scannedRows,
      added: saved.added,
      updated: saved.updated,
    });
    res.json({ ok: true, ...saved, overrides: imageSaved.overrides, requested: collected.requested, found: collected.links.length, scannedPages: collected.scannedPages, scannedRows: collected.scannedRows, failedItems: collected.failed, imageFailedItems, images: storedImages, imagesSaved: imageSaved.updated });
  } catch (err) { automationError(res, err, 'CoreNectum PLM bağlantıları otomatik alınamadı.'); }
});

// ---- Koleksiyon doğrudan PLM senkronu ve QTX route'ları → server/routes/plm-sync-routes.js ----
const agentPlmSyncService=require('./routes/plm-sync-routes')(app, {

  MODEL_FILES_ROOT,
  agentBrowserConnector,
  apiError,
  automationError,
  clearModelOperationProgress,
  crypto,
  ensureModelFilesRoot,
  express,
  fs,
  loadPlmStyleLinks,
  modelStoredFileExists,
  normalizePlmId,
  plmJobs,
  publicModelFileMeta,
  qtxStore,
  readModelFilesIndex,
  resolveStoredFile,
  safeMailFilename,
  setModelOperationProgress,
  technicalSheetOwnership,
  upsertPlmStyleLinks,
  userAccess,
  withPlmJob,
  writeModelFilesIndex,
  getModelImageSettings,
  plmPriority,
});
/* Sarfiyat Hesaplama: PLM ölçü tablosu, blok kalıp ölçüsü ve BOM kumaş
   satırları — yeni PLM veri katmanından (salt okunur). */
require('./routes/fabric-consumption-routes')(app, {
  automationError,
  express,
  loadPlmStyleLinks,
  normalizePlmId,
  userAccess,
});
/* PLM numune talepleri (CoreNectum Requests sekmesi) → CP kontrol listesi. */
const sampleRequestStore = require('./lib/plm-sample-requests-store');
const sampleRequestSync = require('./lib/plm-sample-request-sync');
const plmRequestService=require('./routes/plm-request-routes')(app, {
  automationError,
  clearModelOperationProgress,
  coreNectumApiClient,
  express,
  loadPlmStyleLinks,
  normalizePlmId,
  sampleRequestStore,
  sampleRequestSync,
  setModelOperationProgress,
  upsertPlmStyleLinks,
  userAccess,
  withPlmJob,
});
/* Yeni PLM veri katmanı: model kartı (set alt modeli ekleme dahil), lisans çözümü. */
require('./routes/plm-data-routes')(app, {
  automationError,
  express,
  loadPlmStyleLinks,
  normalizePlmId,
  upsertPlmStyleLinks,
  userAccess,
});
/* PLM ölçü tablosu: model ölçüsü, kopya kaynağıyla fark, blok kalıp karşılaştırması (yalnız okuma). */
require('./routes/plm-measurement-routes')(app, {
  automationError,
  express,
  loadPlmStyleLinks,
  normalizePlmId,
  upsertPlmStyleLinks,
  userAccess,
});
/* PLM kumaş: model kartı kumaş özeti, kumaşı kullanan modeller, toplu alım. */
require('./routes/plm-fabric-routes')(app, {
  automationError,
  express,
  normalizePlmId,
  userAccess,
});
/* PLM model kartında BOM kontrolü: açılışta yerel BOM deposu, ayrıntıda yalnız o model. */
require('./routes/plm-bom-check-routes')(app, {
  automationError,
  express,
  normalizePlmId,
  userAccess,
});
/* PLM Sezon Hunisi (Koleksiyon › Araçlar): BL modellerinin PLM iş akışı durumu. */
require('./routes/plm-season-funnel-routes')(app, {
  automationError,
  express,
  userAccess,
});
/* ===================================================================
   OAB (Order-Assortment-Budget) — Overview modülü.
   PASS'e (LC Waikiki intranet raporlama sistemi) bağlanıp
   OrderBudget_List_Report verisini yalnız kullanıcının seçtiği
   Season/MAG/Buyer Group kombinasyonu için çeker. Toplu/tüm-kombinasyon
   tarama mevcut OAB plan/batch katmanının kurallarına göre yürütülür.

   v6.60 — AKIŞ DEĞİŞTİ (kullanıcı talimatı): filtre metadata'sı (Season/MAG/
   Buyer Group seçenekleri) artık RAPOR verisinden AYRI bir cache'te
   (oabMetadataStore) tutulur ve OAB authentication olmadan gösterilir. OAB
   session/Authorization yalnız kullanıcı "Get OAB"/"Refresh OAB" dediğinde
   doğrulanır; Overview > OAB açılışında login penceresi açılmaz.
   =================================================================== */
// OAB transport — two paths, chosen per request.
// 1) Desktop (X-BuyerLog-OAB-Transport: desktop): Electron main signs in inside
//    the hidden persist:oab session, reads PASS's own access_token and hands it
//    to this process over the loopback desktop bridge. The token lives only in
//    oabAuthState RAM and report data comes straight from the PASS API
//    (oabApiClient). No external browser, CDP or Remote Debugging is involved.
// 2) Browser mode: the proven v7.0.80 existing-browser model. Buyer Log attaches
//    to the user's already-open Edge/Chrome CDP session; capturePassAuthorization()
//    reuses an existing PASS/OAB tab and opens ONE viewer tab only if none exists.
const OAB_DESKTOP_TRANSPORT = 'desktop';
function oabRequestTransport(req) {
  return String(req && req.get && req.get('X-BuyerLog-OAB-Transport') || '').trim().toLowerCase() === OAB_DESKTOP_TRANSPORT
    ? OAB_DESKTOP_TRANSPORT : 'browser';
}
function oabDesktopAuthRequired() {
  const error = new Error('OAB oturumu gerekli.');
  error.code = 'OAB_AUTH_REQUIRED'; error.statusCode = 401;
  return error;
}
function assertOabCurrentAccess(userId) {
  const current = userAccess.profileById(userId);
  if (!current || current.enabled === false || !userAccess.hasArea(current,'overview') || !userAccess.hasCapability(current,'OAB.VIEW')) {
    throw Object.assign(new Error('OAB_ACCESS_REVOKED'),{code:'OAB_ACCESS_REVOKED',statusCode:403});
  }
}
async function ensurePassConnected(userId, params, transport, assertAuthority = () => assertOabCurrentAccess(userId)) {
  assertOabCurrentAccess(userId); await assertAuthority();
  if (transport === OAB_DESKTOP_TRANSPORT) {
    const ready = await oabDesktopSessionReady();
    assertOabCurrentAccess(userId); await assertAuthority();
    if (ready) return { connected:true, authenticated:true, transport:'desktop-session' };
    throw oabDesktopAuthRequired();
  }
  const status = agentBrowserConnector.passAuthStatus(userId);
  if (status.connected) return status;
  const storage = await agentBrowserConnector.passStorageAuthStatus(userId).catch(() => null);
  assertOabCurrentAccess(userId); await assertAuthority();
  if (storage && storage.connected) return storage;
  const connected = await agentBrowserConnector.capturePassAuthorization(userId, params || {});
  assertOabCurrentAccess(userId); await assertAuthority();
  return connected;
}
// Corporate SSO may expire while the in-memory request template still exists.
// Browser mode: on the first 401/403, recapture in the SAME browser context and
// retry once. Desktop mode: oabApiClient clears the RAM token and returns
// OAB_AUTH_EXPIRED; the renderer renews it through the hidden session and retries.
async function fetchOabReportWithLoginRecovery(userId, params, transport, assertAuthority = () => assertOabCurrentAccess(userId)) {
  assertOabCurrentAccess(userId); await assertAuthority('before-request');
  if (transport === OAB_DESKTOP_TRANSPORT) {
    // The desktop relay runs the call inside the hidden signed-in PASS page.
    const rows = await (oabDesktopRelay.configured() ? oabDesktopRelay.fetchReportData(params || {}) : oabApiClient.fetchReportData(params || {}));
    assertOabCurrentAccess(userId); await assertAuthority('after-response');
    return rows;
  }
  try {
    const rows = await agentBrowserConnector.fetchPassReportData(userId, params);
    assertOabCurrentAccess(userId); await assertAuthority('after-response');
    return rows;
  } catch (err) {
    if (!err || err.code !== 'PASS_SESSION_EXPIRED') throw err;
    assertOabCurrentAccess(userId); await assertAuthority('before-request');
    await agentBrowserConnector.capturePassAuthorization(userId, params || {});
    assertOabCurrentAccess(userId); await assertAuthority('before-request');
    const rows = await agentBrowserConnector.fetchPassReportData(userId, params);
    assertOabCurrentAccess(userId); await assertAuthority('after-response');
    return rows;
  }
}
async function oabDesktopSessionReady() {
  if (oabDesktopRelay.configured()) return oabDesktopRelay.status();
  return Boolean(oabAuthState.status().authenticated);
}
async function oabBrowserAuthStatus(userId, transport) {
  if (transport === OAB_DESKTOP_TRANSPORT) {
    const authenticated = Boolean(await oabDesktopSessionReady());
    return { connected:authenticated, authenticated, transport:'desktop-session' };
  }
  const current = agentBrowserConnector.passAuthStatus(userId);
  return {
    ...current,
    authenticated: Boolean(current && current.connected),
    transport: 'existing-browser-cdp',
  };
}
app.get('/api/oab/auth/status', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), async (req, res) => {
  try { res.set('Cache-Control','no-store').json({ ok:true, status:await oabBrowserAuthStatus(req.currentUser.id, oabRequestTransport(req)) }); }
  catch (err) { automationError(res, err, 'PASS bağlantı durumu okunamadı.'); }
});
// Manual sign-in / reconnect uses the exact same path as Get OAB. Desktop
// clients sign in through Electron (buyerLogDesktop.ensureOabAuth) first; here
// they only learn whether the RAM session is ready. Browser mode reuses the open
// PASS tab, otherwise opens a single PASS viewer tab in the connected browser.
app.post('/api/oab/auth/connect', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), express.json({ limit: '8kb' }), async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const params = {
      seasonRef: body.seasonRef,
      merchSubGroupRef: body.merchSubGroupRef,
      buyerGroupRef: body.buyerGroupRef,
    };
    const transport = oabRequestTransport(req);
    const status = await ensurePassConnected(req.currentUser.id, params, transport);
    res.set('Cache-Control','no-store').json({ ok:true, status:{ ...status, authenticated:Boolean(status && status.connected), transport:transport === OAB_DESKTOP_TRANSPORT ? 'desktop-session' : 'existing-browser-cdp' } });
  } catch (err) { automationError(res, err, 'PASS bağlantısı kurulamadı.'); }
});
async function oabMetadataSnapshotForRequest(req) {
  const id = req.currentUser.id;
  const snapshot = await oabStaticMetadata.getSnapshotAsync();
  const live = userAccess.sessionProfile(req);
  if (!live || live.id !== id || live.enabled === false || live.status !== 'ACTIVE') {
    throw Object.assign(new Error('Oturumunuz artık geçerli değil. / Your session is no longer valid.'), {
      statusCode: 401, code: 'USER_LOGIN_REQUIRED', errorEn: 'Your session is no longer valid.',
    });
  }
  if (!userAccess.hasArea(live, 'overview') || !userAccess.hasCapability(live, 'OAB.VIEW')) {
    throw Object.assign(new Error('Güncel OAB görüntüleme yetkisi gerekli. / Current OAB view permission is required.'), {
      statusCode: 403, code: 'OAB_VIEW_DENIED', errorEn: 'Current OAB view permission is required.',
    });
  }
  return snapshot;
}
app.get('/api/oab/seasons', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), async (req, res) => {
  try {
    // Bundled metadata: filtre seçenekleri uygulamayla birlikte gelen JSON'dan
    // okunur; normal filtre kullanımı PASS bağlantısı kurmaz.
    const snapshot = await oabMetadataSnapshotForRequest(req);
    const seasons = oabStaticMetadata.getSeasons(snapshot);
    const metadata = oabStaticMetadata.getInfo(snapshot);
    res.set('Cache-Control','no-store').json({
      ok:true,
      seasons,
      fromCache:true,
      source:'bundled-json',
      fetchedAt:metadata.generatedAt,
      metadata,
    });
  } catch (err) { automationError(res, err, 'OAB filtre metadata yüklenemedi.'); }
});
app.post('/api/oab/mag', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), express.json({ limit: '4kb' }), async (req, res) => {
  try {
    const seasonRef = req.body && req.body.seasonRef;
    if (seasonRef == null || seasonRef === '') return res.status(400).json({ error:'seasonRef zorunlu.', code:'OAB_SEASON_REQUIRED' });
    const snapshot = await oabMetadataSnapshotForRequest(req);
    const mag = oabStaticMetadata.getMag(seasonRef, snapshot);
    const metadata = oabStaticMetadata.getInfo(snapshot);
    res.set('Cache-Control','no-store').json({
      ok:true,
      mag,
      fromCache:true,
      source:'bundled-json',
      fetchedAt:metadata.generatedAt,
      metadata,
    });
  } catch (err) { automationError(res, err, 'OAB MAG metadata yüklenemedi.'); }
});
app.post('/api/oab/buyer-groups', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), express.json({ limit: '4kb' }), async (req, res) => {
  try {
    const merchSubGroupRef = req.body && req.body.merchSubGroupRef;
    if (merchSubGroupRef == null || merchSubGroupRef === '') return res.status(400).json({ error:'merchSubGroupRef zorunlu.', code:'OAB_MAG_REQUIRED' });
    const snapshot = await oabMetadataSnapshotForRequest(req);
    const buyerGroups = oabStaticMetadata.getBuyerGroups(merchSubGroupRef, snapshot);
    const metadata = oabStaticMetadata.getInfo(snapshot);
    res.set('Cache-Control','no-store').json({
      ok:true,
      buyerGroups,
      fromCache:true,
      source:'bundled-json',
      fetchedAt:metadata.generatedAt,
      metadata,
    });
  } catch (err) { automationError(res, err, 'OAB Buyer Group metadata yüklenemedi.'); }
});
// OAB verisi: rapor cache'i (oabStore, metadata cache'inden AYRI) burada
// kontrol edilir. forceRefresh=true ("Refresh OAB") cache'i bypass eder ve
// PASS'ten taze veri alıp cache'i günceller. PASS bağlantısı (kurulu değilse)
// TAM OLARAK burada, seçilen üç filtreyle birlikte kurulur.
app.post('/api/oab/report', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), express.json({ limit: '4kb' }), async (req, res) => {
  try {
    const body = req.body || {};
    const seasonRef = body.seasonRef, merchSubGroupRef = body.merchSubGroupRef, buyerGroupRef = body.buyerGroupRef;
    if (seasonRef == null || seasonRef === '' || merchSubGroupRef == null || merchSubGroupRef === '' || buyerGroupRef == null || buyerGroupRef === '') {
      return res.status(400).json({ error:'seasonRef, merchSubGroupRef ve buyerGroupRef zorunlu.', code:'OAB_PARAMS_REQUIRED' });
    }
    const metadataSelection = oabStaticMetadata.validateSelectedRefs({ seasonRef, merchSubGroupRef, buyerGroupRef });
    if (!metadataSelection.ok) {
      return res.status(400).json({
        error:'Seçilen OAB filtre kombinasyonu paketlenmiş metadata ile eşleşmiyor. Filtreleri yeniden seçin veya metadata dosyasını güncelleyin.',
        code:'OAB_METADATA_SELECTION_INVALID',
        details:{ field:metadataSelection.field },
      });
    }
    assertOabCurrentAccess(req.currentUser.id);
    const snapshotFingerprint = oabSessionStore.fingerprint(req.currentUser.id);
    const snapshotOptions = {expectedFingerprint:snapshotFingerprint,assertAuthority:()=>assertOabCurrentAccess(req.currentUser.id)};
    const key = oabStore.cacheKeyOf(seasonRef, merchSubGroupRef, buyerGroupRef);
    if (!body.forceRefresh) {
      const cached = oabStore.get(key);
      if (cached && cached.fresh) {
        oabSessionStore.save(req.currentUser.id, {
          selection:{ seasonRef, merchSubGroupRef, buyerGroupRef },
          rows:cached.rows,
          fields:cached.fields,
          fetchedAt:cached.fetchedAt,
          fromCache:true,
        }, snapshotOptions);
        return res.json({ ok:true, rows:cached.rows, fields:cached.fields, fromCache:true, fetchedAt:cached.fetchedAt, ttlMinutes:cached.ttlMinutes });
      }
    }
    const transport = oabRequestTransport(req);
    await ensurePassConnected(req.currentUser.id, { seasonRef, merchSubGroupRef, buyerGroupRef }, transport);
    const rows = await fetchOabReportWithLoginRecovery(req.currentUser.id, { seasonRef, merchSubGroupRef, buyerGroupRef }, transport);
    // Alan listesi HARD-CODE EDİLMEZ: response'taki satırların birleşik anahtar
    // kümesinden dinamik üretilir (81 civarındaki alanın hepsi, hangi satırda
    // olursa olsun kaybolmadan taşınır).
    const fields = [...new Set(rows.flatMap(row => Object.keys(row || {})))];
    const saved = oabStore.set(key, { rows, fields, params: { seasonRef, merchSubGroupRef, buyerGroupRef } });
    oabSessionStore.save(req.currentUser.id, {
      selection:{ seasonRef, merchSubGroupRef, buyerGroupRef },
      rows:saved.rows,
      fields:saved.fields,
      fetchedAt:saved.fetchedAt,
      fromCache:false,
    }, snapshotOptions);
    userAccess.appendAudit(req.currentUser, 'OAB_REPORT_FETCH', key, { rows: rows.length, fields: fields.length, forceRefresh: Boolean(body.forceRefresh) });
    res.json({ ok:true, rows:saved.rows, fields:saved.fields, fromCache:false, fetchedAt:saved.fetchedAt, ttlMinutes:oabStore.loadCacheSettings().ttlMinutes });
  } catch (err) { automationError(res, err, 'OAB raporu alınamadı.'); }
});

// ---- OAB çoklu seçim toplu çekme ve OAB durum route'ları → server/routes/oab-batch-routes.js ----
/* LCW AI — Buyer Log'un tek merkezi AI motoru (server/lib/lcwai). Kimlik
   mevcut kurumsal Edge oturumundan (agent-browser-connector +
   browser-debug-service) okunur, yalnız bellekte tutulur; AI istekleri
   doğrudan LCW AI HTTP API'sine gider. */
require('./routes/lcwai-routes')(app, { express, userAccess, outputTemplates: { load: loadAiOutputTemplates, add: addAiOutputTemplate, update: updateAiOutputTemplate, remove: deleteAiOutputTemplate } });

const automationScheduledRunner=require('./lib/automation-scheduled-runner').createScheduledRunner({store:automationRecipeStore,scheduleOptions:automationScheduleOptions,dataset:automationDataset,execute:automationExecute,onFinished:automationSignalNotice,executor:{pid:process.pid,host:os.hostname(),instanceId:crypto.randomUUID()}});

const nativeOabBatchService = require('./lib/oab-batch-service').createOabBatchService({ensurePassConnected,fetchOabReportWithLoginRecovery,logRuntimeFailure,oabBatch,oabSessionStore,oabStaticMetadata,oabStore,redactSecrets,userAccess});
require('./routes/oab-batch-routes')(app, {
  oabBatchService: nativeOabBatchService,
  afterSharedCollectionSave,
  automationError,
  canonicalCollectionOwner,
  recordCollectionMergeConflicts: (ownerId, conflicts) => collectionReplication.recordLocalMergeConflicts(ownerId, conflicts),
  collectionReplicaStatus,
  collectionSaveWorker,
  collectionWorkspaceEditAllowed,
  express,
  ensurePassConnected,
  fetchOabReportWithLoginRecovery,
  oabRequestTransport,
  liveEvents,
  logRuntimeFailure,
  oabBatch,
  oabSessionStore,
  oabStaticMetadata,
  oabStore,
  publishCollectionReplica,
  publishCollectionWorkspaceImages,
  redactSecrets,
  refreshCollectionPermissionScope,
  requestClientId,
  sharedRevisionStore,
  userAccess,
});
/* ===================================================================
   INTAKE — WSSI_Intake_Raporu4 / Model.

   OAB ile aynı Overview yetki sınırını ve mevcut ModelQuery/MSOLAP yolunu
   kullanır. Raporun veri cache'i intake-store'da, kullanıcı görünümü ise
   mevcut user-preferences deposunda ayrı tutulur. Özellikle display label'lar
   sorgu kimliğine hiç girmez.
   =================================================================== */
const INTAKE_VIEW_PREF_KEY = 'lcw.intake.view.v1';
const INTAKE_RECOVERABLE_ERRORS = new Set([
  'MODEL_QUERY_FAILED', 'MODEL_QUERY_TIMEOUT', 'MODEL_QUERY_UNSUPPORTED',
  'MODEL_QUERY_NO_RESULT', 'MODEL_SCHEMA_UNAVAILABLE', 'MODEL_QUERY_OUT_OF_MEMORY',
]);
function intakeStoredView(userId) {
  const entry = userPreferences.load(userId).entries[INTAKE_VIEW_PREF_KEY];
  if (!entry || !entry.value) return null;
  try { const parsed = JSON.parse(entry.value); return parsed && typeof parsed === 'object' ? parsed : null; }
  catch (_) { return null; }
}
function intakeSaveView(userId, viewConfig) {
  const saved = userPreferences.merge(userId, {
    [INTAKE_VIEW_PREF_KEY]: { value: JSON.stringify(viewConfig), updatedAt: new Date().toISOString() },
  });
  return saved.entries[INTAKE_VIEW_PREF_KEY] || null;
}
/* Rapor isteği görünümün SORGU kısmını kaydeder; görünüm (sıralama, etiket,
   genişlik) ayrıca /api/intake/settings ile kaydedilir. Uzun süren bir rapor
   yanıtı, o arada kaydedilmiş daha yeni görünüm ayarlarını ezmemelidir. */
/* Pivot varsayılanına dönüş düzeni sıfırlar; kullanıcının kişisel hesaplanan
   değer tanımları (display.calculated) silinmez — OAB (Küp) ve FOB Sonrası
   ile aynı davranış. */
function intakeResetKeepingCalculated(userId) {
  const base = intakeReport.resetView();
  const stored = intakeStoredView(userId);
  const calculated = stored && stored.display && Array.isArray(stored.display.calculated) ? stored.display.calculated : [];
  return calculated.length ? intakeReport.reconcileViewConfig({ ...base, display: { ...base.display, calculated } }, []) : base;
}
function intakeSaveReportView(userId, viewConfig, fields) {
  const stored = intakeStoredView(userId);
  const next = stored && stored.display && typeof stored.display === 'object'
    ? intakeReport.reconcileViewConfig({ ...viewConfig, display: stored.display }, fields)
    : viewConfig;
  intakeSaveView(userId, next);
  return next;
}
function intakeSafeSourceMessage() {
  return 'INTAKE verisine şu anda ulaşılamıyor. Şirket ağı veya VPN bağlantısını kontrol edin.';
}
function intakeErrorResponse(err) {
  const code = String(err && err.code || 'INTAKE_SOURCE_UNAVAILABLE');
  if (code.startsWith('INTAKE_')) {
    return { status: Number(err && err.statusCode) || 400, code, message: String(err && err.message || 'INTAKE isteği geçersiz.') };
  }
  return { status: Number(err && err.statusCode) >= 500 ? Number(err.statusCode) : 502, code: 'INTAKE_SOURCE_UNAVAILABLE', message: intakeSafeSourceMessage() };
}
/* Canlı kaynak hatası snapshot'a düşerken gerçek neden yutulmasın: DNS/VPN,
   katalog adı ve DAX hatası ancak bu kayıtla birbirinden ayrılabilir. */
function intakeSourceFailure(route, err) {
  const code = String(err && err.code || 'UNKNOWN');
  const detail = redactSecrets(String(err && err.message || err || '')).replace(/\s+/g, ' ').trim().slice(0, 500);
  let connection = null;
  try { connection = intakeConnection(); } catch (_) { connection = null; }
  const source = connection ? ` source=${connection.server} / ${connection.catalog}` : '';
  console.error(`[${new Date().toISOString()}] [INTAKE] ${route} failed code=${code}${source} error=${detail}`);
  return { code, detail };
}
function intakeFieldToken(field) {
  // WAVG ağırlığı sorguya ek measure olarak girer; anahtarda olmazsa eski
  // önbellek ağırlık sütunu olmadan dönerdi.
  return { id: field.id, sourceUniqueName: field.sourceUniqueName, fieldType: field.fieldType, ...(field.agg === 'WAVG' && field.weightSource ? { weightSource: field.weightSource } : {}) };
}
function intakeConnection() {
  // refreshEnabled controls scheduled/global refresh participation, not the
  // health of a configured source. Manual Overview refresh must work either way.
  const configured = intakeConnectionSelector.selectIntakeConnection(loadModelConnections().items);
  if (configured) {
    return {
      id: configured.id,
      name: configured.name || 'INTAKE',
      server: configured.server,
      catalog: configured.catalog,
      model: 'Model',
    };
  }
  const error = new Error('INTAKE veritabanı bağlantısı Bağlantı Ayarları ekranında tanımlanmalıdır.');
  error.code = 'INTAKE_CONNECTION_MISSING';
  error.statusCode = 409;
  throw error;
}
/* v7.81 — INTAKE'in Data Management'ta tanımlı ufku (ortak filtre).
   intake-budget profili 'filters' yeteneğini taşır: bu ekrandan filtre
   tanımlanabiliyordu ama rapor onu hiç okumuyordu. Tek gerçek kaynak
   kaynağın scope.horizon alanıdır; kişisel bir katman YOKTUR. */
function intakeHorizon() {
  const item = loadModelConnections().items.find(entry => entry && entry.role === 'intake');
  if (!item || !Array.isArray(item.scopes)) return null;
  const scope = item.scopes.find(entry => entry && Array.isArray(entry.targets) && entry.targets.includes('intake'));
  const horizon = scope && scope.horizon;
  return horizon && typeof horizon === 'object' && Object.keys(horizon).length ? horizon : null;
}
function intakeQueryKey(viewConfig, connection = intakeConnection(), horizon = intakeHorizon()) {
  const query = viewConfig && viewConfig.query || {};
  return intakeStore.queryKey({
    connection,
    /* Ufuk anahtarın PARÇASIDIR: değişince önbellek de değişmeli, yoksa
       filtre uygulanmamış eski satırlar geri döner. */
    horizon: horizon || null,
    rows: (query.rows || []).map(intakeFieldToken),
    columns: (query.columns || []).map(intakeFieldToken),
    measures: (query.measures || []).map(intakeFieldToken),
    /* Yalnız DEĞERİ seçilmiş filtreler DAX'a girer; değersiz filtre alanı
       eklemek/çıkarmak aynı sorgudur. Değer sırası (tıklama sırası) sonucu
       değiştirmez, anahtar da değiştirmemeli. */
    filters: (() => {
      const values = {};
      const fields = [];
      for (const field of query.filters || []) {
        const list = Array.isArray(query.filterValues && query.filterValues[field.id]) ? query.filterValues[field.id] : [];
        if (!list.length) continue;
        fields.push(intakeFieldToken(field));
        values[field.id] = [...new Set(list.map(value => String(value)))].sort();
      }
      return { fields, values };
    })(),
    /* Sıfır Güncel Alım Bütçe gizleme DAX'a FILTER olarak girer; anahtarda
       olmazsa seçeneği değiştirmek 30 dk boyunca eski sonucu döndürürdü. */
    options: { hideZeroCurrentBudget: !(viewConfig && viewConfig.display && viewConfig.display.hideZeroCurrentBudget === false) },
  });
}
function intakeStateResponse(req, snapshot = null, fields = null, offline = false, error = '', connection = intakeConnection()) {
  const saved = intakeStoredView(req.currentUser.id);
  const savedFields = saved && saved.query && typeof saved.query === 'object'
    ? [...(saved.query.rows || []), ...(saved.query.columns || []), ...(saved.query.measures || []), ...(saved.query.filters || [])]
    : [];
  const sourceFields = Array.isArray(fields) && fields.length
    ? fields
    : (snapshot && Array.isArray(snapshot.fields) && snapshot.fields.length
      ? snapshot.fields
      : (savedFields.length ? savedFields : intakeReport.defaultFields()));
  const viewConfig = intakeReport.reconcileViewConfig(saved || (snapshot && snapshot.viewConfig) || null, sourceFields);
  return {
    ok: true,
    connection,
    viewConfig,
    fields: sourceFields,
    snapshot: snapshot ? {
      rows: intakeReport.remapRows(snapshot.rows, snapshot.viewConfig, viewConfig),
      fields: snapshot.fields,
      fetchedAt: snapshot.fetchedAt,
      queryKey: snapshot.queryKey,
    } : null,
    offline: Boolean(offline),
    error: error || '',
  };
}
async function intakeLiveFields(connection = intakeConnection()) {
  const schema = await modelQuery.discoverSchema({
    server: connection.server,
    catalog: connection.catalog,
  });
  return { schema, fields: intakeReport.allowedSchema(schema), connection };
}
function intakeHorizonFields(fields) {
  return (Array.isArray(fields) ? fields : []).filter(field => field && field.fieldType === 'dimension').map(field => {
    /* Tip ve GÜVEN seviyesi birlikte taşınır: şemadan gelen tip predicate
       üretiminde otoritedir, addan tahmin edilen yalnız arayüz önerisidir. */
    const resolved = horizonFields.schemaFieldTypeInfo({ dataType: field.dataType, name: field.name });
    return {
      header: field.id, key: field.id, name: field.name, table: field.table, sourceUniqueName: field.sourceUniqueName,
      ...(field.folder ? { folder: field.folder } : {}),
      dynamic: true, tr: field.defaultLabel || field.name, en: field.defaultLabel || field.name,
      type: resolved.type, typeSource: resolved.confidence,
    };
  });
}
function intakeDistinctValue(value) { return value == null ? '' : String(value).trim(); }

app.get('/api/intake/state', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), (req, res) => {
  try {
    const connection = intakeConnection();
    const snapshot = intakeStore.loadSnapshot(req.currentUser.id);
    res.set('Cache-Control', 'no-store').json(intakeStateResponse(req, snapshot, null, false, '', connection));
  } catch (err) { automationError(res, err, 'INTAKE son snapshot durumu okunamadı.'); }
});
app.get('/api/intake/settings', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), (req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ ok: true, viewConfig: intakeReport.reconcileViewConfig(intakeStoredView(req.currentUser.id), []) }); }
  catch (err) { automationError(res, err, 'INTAKE görünüm ayarları okunamadı.'); }
});
app.put('/api/intake/settings', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), express.json({ limit: '256kb' }), (req, res) => {
  try {
    const reset = Boolean(req.body && req.body.reset);
    const viewConfig = reset
      ? intakeResetKeepingCalculated(req.currentUser.id)
      : intakeReport.reconcileViewConfig(req.body && (req.body.viewConfig || req.body.config), []);
    // Reset is intentionally scoped to the caller’s local Overview state. It
    // must not change model-connections or invalidate another user’s cache.
    const snapshot = reset ? intakeStore.clearSnapshot(req.currentUser.id) : { cleared: false };
    intakeSaveView(req.currentUser.id, viewConfig);
    userAccess.appendAudit(req.currentUser, 'INTAKE_VIEW_UPDATE', 'intake', { reset, snapshotCleared: snapshot.cleared });
    res.json({ ok: true, viewConfig, reset, snapshotCleared: snapshot.cleared });
  } catch (err) { automationError(res, err, 'INTAKE görünüm ayarı kaydedilemedi.'); }
});
app.get('/api/intake/metadata', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), async (req, res) => {
  try {
    const found = await intakeLiveFields();
    const saved = intakeStoredView(req.currentUser.id);
    res.set('Cache-Control', 'no-store').json({
      ok: true, connection: found.connection, fields: found.fields,
      viewConfig: intakeReport.reconcileViewConfig(saved, found.fields),
      provider: found.schema.provider || '', schemaErrors: found.schema.errors || [], offline: false,
    });
  } catch (err) {
    const sourceError = intakeSourceFailure('metadata', err);
    const snapshot = intakeStore.loadSnapshot(req.currentUser.id);
    if (snapshot && snapshot.fields.length) {
      return res.json({ ...intakeStateResponse(req, snapshot, snapshot.fields, true, intakeSafeSourceMessage()), source: 'snapshot', sourceError });
    }
    const failure = intakeErrorResponse(err);
    res.status(failure.status).json({ error: failure.message, code: failure.code, offline: true, sourceError });
  }
});
app.post('/api/intake/distinct', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), express.json({ limit: '64kb' }), async (req, res) => {
  try {
    const found = await intakeLiveFields();
    const wantedId = String(req.body && req.body.fieldId || '').trim();
    const wantedSource = String(req.body && req.body.sourceUniqueName || '').trim();
    // Kayıtlı görünüm alanı varsayılan (üç parçalı) kimlik taşıyabilir; canlı
    // sütun kaynak anahtarıyla bulunur, aksi hâlde filtre değerleri hiç gelmez.
    const field = found.fields.find(item => item.id === wantedId)
      || [wantedSource, wantedId].filter(Boolean).map(intakeReport.sourceKey)
        .map(key => found.fields.find(item => intakeReport.sourceKey(item.sourceUniqueName) === key)).find(Boolean);
    if (!field || field.fieldType !== 'dimension') {
      const error = new Error('INTAKE filtresi için geçerli bir dimension seçilmedi.'); error.code = 'INTAKE_FIELD_INVALID'; error.statusCode = 400; throw error;
    }
    const search = String(req.body && req.body.search || '').trim().slice(0, 120);
    const limit = Math.min(5000, Math.max(1, Number(req.body && req.body.limit) || 500));
    const column = intakeReport.daxRef(field);
    const text = search.replace(/"/g, '""');
    const valueType = intakeReport.intakeFieldValueType(field);
    /* CONTAINSSTRING metin işlevidir. Sayısal/tarih bir boyutta sorguyu tip
       hatasıyla düşürürdü; o alanlarda arama gelen listeye uygulanır. */
    const searchInDax = Boolean(search) && filterValueTypes.supportsTextOperators(valueType);
    const distinct = searchInDax ? `FILTER(DISTINCT(${column}), CONTAINSSTRING(${column}, "${text}"))` : `DISTINCT(${column})`;
    const result = await modelQuery.runModelRows({
      server: found.connection.server, catalog: found.connection.catalog,
      query: `EVALUATE TOPN(${limit}, ${distinct}, ${column}, ASC)`, generated: true,
      maxRows: limit, timeoutMs: 120000,
    });
    const searchKey = search.toLocaleLowerCase('tr-TR');
    const values = [...new Set((result.rows || []).map(row => intakeDistinctValue(Object.values(row || {})[0])).filter(Boolean))]
      .filter(value => searchInDax || !searchKey || value.toLocaleLowerCase('tr-TR').includes(searchKey))
      .sort(BLBusinessRules.compareChronologicalValues);
    res.json({ ok: true, fieldId: field.id, values, valueType, truncated: (result.rows || []).length >= limit, limit, provider: result.provider || '', fromCache: false });
  } catch (err) {
    const sourceError = intakeSourceFailure('distinct', err);
    const failure = intakeErrorResponse(err);
    res.status(failure.status).json({ error: failure.message, code: failure.code, offline: failure.code === 'INTAKE_SOURCE_UNAVAILABLE', sourceError });
  }
});
/* 8 MB: istemcinin gönderdiği "Hesaplanan değerler" sayfası en fazla 5.000 satır
   × 80 sütundur (intake-excel normalizeCalculatedSheet). Sayısal sütunlarla bu
   ~5 MB eder; tipik 5.000 × 13 sayfa ~0,85 MB'tır ve 512 KB'ta 413 alıyordu.
   Metin ağırlıklı yük istemcide 7 MB'ta kırpılır (INTAKE_CALC_SHEET_MAX_BYTES) ve
   sayfa kırpıldığını yazar; görünüm (viewConfig) için ~1 MB pay kalır. */
app.post('/api/intake/export', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), express.json({ limit: '8mb' }), async (req, res) => {
  try {
    const found = await intakeLiveFields();
    const plan = intakeExcel.prepare({ fields: found.fields, viewConfig: req.body?.viewConfig || intakeStoredView(req.currentUser.id), horizon: intakeHorizon() });
    const result = await modelQuery.runModelRows({ server: found.connection.server, catalog: found.connection.catalog,
      query: plan.built.query, headerMap: plan.built.headerMap, generated: true, maxRows: plan.built.maxRows, timeoutMs: 180000 });
    const rows = intakeReport.normalizeRows(result.rows, plan.config);
    // Hesaplanan değerler istemcide hesaplanır; yalnız sınırlandırılmış DEĞER sayfası olarak eklenir.
    const calculated = intakeExcel.normalizeCalculatedSheet(req.body?.calculated);
    const buffer = intakeExcel.createWorkbook({ connection: found.connection, plan, rows, language: req.body?.language, calculatedSheet: calculated });
    userAccess.appendAudit(req.currentUser, 'INTAKE_EXCEL_EXPORT', '', { rows: rows.length });
    res.set('Cache-Control', 'no-store').set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .attachment('INTAKE-Live-Pivot.xlsx').send(buffer);
  } catch (err) {
    const failure = intakeErrorResponse(err);
    res.status(failure.status).json({ error: failure.message, code: failure.code });
  }
});

app.post('/api/intake/report', userAccess.requireAnyArea('overview'), userAccess.requireCapability('OAB.VIEW'), express.json({ limit: '512kb' }), async (req, res) => {
  const userId = req.currentUser.id;
  const previous = intakeStore.loadSnapshot(userId);
  try {
    const found = await intakeLiveFields();
    const requested = req.body && (req.body.viewConfig || req.body.config);
    const saved = requested || intakeStoredView(userId);
    const viewConfig = intakeReport.reconcileViewConfig(saved, found.fields);
    const horizon = intakeHorizon();
    const built = intakeReport.buildIntakeQuery({ fields: found.fields, viewConfig, horizon });
    const queryKey = intakeQueryKey(built.viewConfig, found.connection, horizon);
    if (!(req.body && req.body.forceRefresh)) {
      const cached = intakeStore.get(queryKey);
      if (cached && cached.fresh) {
        intakeSaveReportView(userId, built.viewConfig, found.fields);
        intakeStore.saveSnapshot(userId, { queryKey, rows: cached.rows, fields: cached.fields || found.fields, viewConfig: built.viewConfig, fetchedAt: cached.fetchedAt });
        return res.json({ ok: true, rows: cached.rows, fields: cached.fields || found.fields, viewConfig: built.viewConfig, queryKey, fromCache: true, offline: false, fetchedAt: cached.fetchedAt });
      }
    }
    const result = await modelQuery.runModelRows({
      server: found.connection.server, catalog: found.connection.catalog,
      query: built.query, headerMap: built.headerMap, generated: true,
      maxRows: built.maxRows, timeoutMs: 180000,
    });
    const rows = intakeReport.normalizeRows(result.rows, built.viewConfig);
    const record = intakeStore.set(queryKey, { rows, fields: found.fields, viewConfig: built.viewConfig, fetchedAt: new Date().toISOString() });
    intakeSaveReportView(userId, built.viewConfig, found.fields);
    intakeStore.saveSnapshot(userId, { queryKey, rows, fields: found.fields, viewConfig: built.viewConfig, fetchedAt: record.fetchedAt });
    userAccess.appendAudit(req.currentUser, 'INTAKE_REPORT_FETCH', queryKey, { rows: rows.length, fields: found.fields.length, forceRefresh: Boolean(req.body && req.body.forceRefresh) });
    res.json({ ok: true, rows, fields: found.fields, viewConfig: built.viewConfig, queryKey, fromCache: false, offline: false, fetchedAt: record.fetchedAt, provider: result.provider || '', rowLimit: built.maxRows, truncated: rows.length >= built.maxRows });
  } catch (err) {
    const code = String(err && err.code || '');
    const sourceError = intakeSourceFailure('report', err);
    if (previous && Array.isArray(previous.rows) && INTAKE_RECOVERABLE_ERRORS.has(code)) {
      const fallback = intakeStateResponse(req, previous, previous.fields, true, intakeSafeSourceMessage());
      // İstemci tabloyu `rows` ile çizer; snapshot satırları üst düzeyde de verilir,
      // yoksa bağlantı kesintisinde tablo boşalıyordu.
      return res.json({ ...fallback, rows: fallback.snapshot.rows, fetchedAt: previous.fetchedAt, source: 'snapshot', fromCache: true, sourceError });
    }
    const failure = intakeErrorResponse(err);
    res.status(failure.status).json({ error: failure.message, code: failure.code, offline: failure.code === 'INTAKE_SOURCE_UNAVAILABLE', sourceError });
  }
});

// ---- FOB Sonrası Maliyet (Genel Bakış widget'ı) → server/routes/postfob-routes.js ----
const postFobRoutes = require('./routes/postfob-routes')(app, {
  BLBusinessRules,
  cacheForUser,
  express,
  loadModelConnections,
  modelQuery,
  userAccess,
  userPreferences,
});

// ---- OAB (Küp) (Genel Bakış widget'ı, OAB_Cube SSAS modeli) → server/routes/oab-cube-routes.js ----
const oabCubeRoutes = require('./routes/oab-cube-routes')(app, {
  BLBusinessRules,
  express,
  loadModelConnections,
  modelQuery,
  userAccess,
  userPreferences,
});


function currentUserIsModerator(req) { return Boolean(req.currentUser && userAccess.hasPermission(req.currentUser, 'manageAllOrders')); }
/* Not yazarı damgası (v7.29). Kimlik SUNUCUDAKİ oturumdan alınır; istemcinin
   gönderdiği hiçbir alan yazar olarak kabul edilmez (§32). */
function noteActorOf(profile) {
  if (!profile) return null;
  const id = profile.id == null ? '' : String(profile.id).trim();
  const name = String(profile.displayName || profile.username || '').trim();
  return id || name ? { id, name } : null;
}
function orderRowsForCode(profile, orderCode) {
  const code = Number(orderCode);
  if (!Number.isFinite(code)) return [];
  // Buyer folders are user-managed and therefore cannot be trusted as an
  // authorisation source. Order ownership is taken only from the last successful
  // Moderator ASAS snapshot persisted by user-access.js.
  return profile && !userAccess.hasPermission(profile, 'manageAllOrders') ? userAccess.authoritativeOrderRows(code) : [];
}

function overridesForViewer(profile, overrides) {
  if (!profile || userAccess.hasPermission(profile, 'manageAllOrders')) return overrides;
  return overrideScope.scopeOverridesForViewer(overrides, code => userAccess.authoritativeOrderRows(code).some(order => userAccess.canEditOrder(profile, order)));
}
function canUserEditOrderCode(profile, orderCode, precomputed = null) {
  // v7.16: manageAllOrders kontrolü KULLANICIYA bağlıdır, satıra değil. Satır
  // başına çağrıldığında her seferinde alt kullanıcı ağacı yürünüp izin kümesi
  // yeniden kuruluyordu. Çağıran bu kararı bir kez hesaplayıp geçirebilir.
  const manageAll = precomputed && typeof precomputed.manageAll === 'boolean'
    ? precomputed.manageAll
    : Boolean(profile && userAccess.hasPermission(profile, 'manageAllOrders'));
  if (manageAll) return true;
  const rows = orderRowsForCode(profile, orderCode);
  // Overrides are stored per order code, not per colour line. Therefore every ASAS
  // line sharing that code must belong to the selected user's scope before editing.
  return rows.length > 0 && rows.every(order => userAccess.canEditOrder(profile, order));
}
function canCurrentUserEditOrderCode(req, orderCode) {
  return canUserEditOrderCode(req.currentUser, orderCode);
}
function rejectUnauthorizedOrders(req, res, orderCodes) {
  const denied = [...new Set((orderCodes || []).map(Number).filter(Number.isFinite))].filter(code => !canCurrentUserEditOrderCode(req, code));
  if (!denied.length) return false;
  userAccess.appendAudit(req.currentUser, 'WRITE_DENIED', 'orders', { orderCodes: denied.slice(0,50), deniedCount: denied.length });
  res.status(403).json({ error: 'Kapsamınız dışındaki siparişlerde değişiklik yapamazsınız.', code: 'ORDER_VIEW_ONLY', deniedOrderCodes: denied.slice(0,50) });
  return true;
}

function rejectSharedOwnerWrites(req, res, items) {
  // Yalnız sahibe bağlı paylaşılan alanlar; ortak not (notes) sahip kuralına girmez.
  const fields = sharedSyncPolicy.OWNER_CP_FIELDS;
  const denied = (items || []).filter(item => {
    const patch = item.patch || item;
    if (![...fields].some(field => Object.hasOwn(patch, field))) return false;
    const code = item.orderCode;
    // Same key rule as db.overrideWriteKey: a line needs model AND colour.
    const recordId = `cp-order:${patch.model && patch.ccode ? parseLib.orderLineKey(code, patch.model, patch.ccode) : code}`;
    const decision = userAccess.sharedOwnerOf(recordId, req.currentUser && req.currentUser.id);
    if (!decision.known || decision.allowed) return false;
    const rows = userAccess.authoritativeOrderRows(Number(code));
    return !rows.length || !rows.every(row => userAccess.canEditOrder(req.currentUser, row, { sharedOnly:true, recordId }));
  }).map(item => Number(item.orderCode));
  if (!denied.length) return false;
  userAccess.appendAudit(req.currentUser, 'SHARED_OWNER_WRITE_DENIED', 'orders', { orderCodes:denied.slice(0,50) });
  res.status(403).json({ code:'ORDER_SHARED_OWNER_ONLY', error:'Paylaşılan alanları yalnız sipariş sahibi değiştirebilir.', errorEn:'Only the order owner can edit shared fields.', deniedOrderCodes:denied.slice(0,50) });
  return true;
}
function sharedAccessRows(rows, profile) {
  const byCode = new Map();
  return (rows || []).map(row => {
    const code = row['Order Code'];
    if (!byCode.has(code)) byCode.set(code, userAccess.sharedOwnerOf(`cp-order:${parseLib.rowLineKey(row)}`, profile && profile.id).allowed);
    return { ...row, _canEditShared:byCode.get(code) };
  });
}
function recordOrderCode(record) {
  const raw = record && (record.orderCode ?? record['Order Code'] ?? record.ocode ?? record.siparisKod ?? record._sourceOrderCode);
  if (raw == null || String(raw).trim() === '') return null;
  const code = Number(String(raw == null ? '' : raw).replace(/\./g, '').trim());
  return Number.isFinite(code) ? code : null;
}
function withOrderAccess(req, record) {
  const code = recordOrderCode(record);
  // Collection-originated Shipping Comparison rows are already scoped to the
  // current user's shipping store; they do not have an ASAS order code to
  // authorize against. Keep the existing order-scope check for order rows.
  return { ...record, _canEdit: code == null ? ((record && record._sourceModule === 'collection') || currentUserIsModerator(req)) : canCurrentUserEditOrderCode(req, code) };
}
function requestRevision(req) {
  const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {};
  const raw = req.headers['if-match'] != null ? req.headers['if-match'] : body.expectedRevision;
  if (raw == null || raw === '') return null;
  const n = Number(String(raw).replace(/^W\//, '').replace(/^"|"$/g, ''));
  return Number.isInteger(n) && n >= 0 ? n : null;
}
function requestSuppFobRevision(req) {
  const body=req.body&&typeof req.body==='object'&&!Buffer.isBuffer(req.body)?req.body:{};
  const raw=req.headers['x-supp-fob-revision']!=null?req.headers['x-supp-fob-revision']:body.expectedSuppFobRevision;
  if(raw==null||raw==='')return null;
  const n=Number(String(raw).replace(/^W\//,'').replace(/^"|"$/g,''));
  return Number.isInteger(n)&&n>=0?n:null;
}
function apiError(res, err, fallbackMessage = 'İşlem tamamlanamadı.') {
  if (err && err.code === 'REVISION_CONFLICT') {
    return res.status(409).json({ error: err.message, code: err.code, currentRevision: err.currentRevision, expectedRevision: err.expectedRevision, revisionKey: err.revisionKey || null });
  }
  const status=err && err.statusCode || 500;
  if(status>=500)logRuntimeFailure('apiError', err);
  return res.status(status).json({ error: fallbackMessage, code: err && err.code || (status<500?'REQUEST_ERROR':'INTERNAL_ERROR') });
}
async function receiveRequestToTempFile(req, maxBytes) {
  const root = fs.mkdtempSync(path.join(TEMP_ROOT, 'buyerlog-upload-'));
  const file = path.join(root, 'upload.blgbackup');
  const output = fs.createWriteStream(file, { flags: 'wx' });
  let bytes = 0;
  try {
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        const error = new Error('Yedek dosyası 550 MB güvenli yükleme sınırını aşıyor.');
        error.statusCode = 413; error.code = 'BACKUP_TOO_LARGE'; throw error;
      }
      if (!output.write(chunk)) await once(output, 'drain');
    }
    output.end(); await once(output, 'finish');
    if (!bytes) { const error = new Error('Yedek dosyası boş.'); error.statusCode = 400; error.code = 'EMPTY_BACKUP'; throw error; }
    return { root, file, bytes };
  } catch (err) {
    output.destroy(); fs.rmSync(root, { recursive: true, force: true }); throw err;
  }
}
app.post('/api/backup/restore', userAccess.requireArea('source'), userAccess.requirePermission('manageBackup'), userAccess.requireModerator, async (req, res) => {
  let upload = null;
  let ownsWriteLock = false;
  try {
    upload = await receiveRequestToTempFile(req, 550 * 1024 * 1024);
    if (systemRestoreState.writeLocked || [...fullRestoreJobs.values()].some(job => !job.done)) throw Object.assign(new Error('Başka bir geri yükleme işlemi devam ediyor.'), { code:'SYSTEM_RESTORE_IN_PROGRESS', statusCode:409 });
    // Set synchronously before starting the worker: all subsequent mutations
    // are rejected while the worker performs its commit/rollback transaction.
    systemRestoreState.legacyRestoreLocked = true; refreshSystemRestoreWriteLock(); ownsWriteLock = true;
    const result = await runBackupRestore(upload.file, { env:{
      BUYER_LOG_SERVER_DATA_ROOT:process.env.BUYER_LOG_SERVER_DATA_ROOT,
      BUYER_LOG_DATA_ROOT:process.env.BUYER_LOG_DATA_ROOT,
      BUYER_LOG_LOCAL_DATA_ROOT:process.env.BUYER_LOG_LOCAL_DATA_ROOT,
      BUYER_LOG_CONFIG_PATH:process.env.BUYER_LOG_CONFIG_PATH,
      BUYER_LOG_TEMP_ROOT:process.env.BUYER_LOG_TEMP_ROOT,
      BL_DATA_DIR:process.env.BL_DATA_DIR,
    } });
    const restored = loadRuntimeConfig(CONFIG_PATH, { defaults: DEFAULT_CONFIG });
    if (restored.warning) logRuntimeFailure('restoredConfigRead', restored.error || restored.warning);
    config = restored.config;
    sourceCaches.clear(); initialDataLoadPromises.clear();
    res.json({ ...result, restartRecommended: true });
  } catch (err) { apiError(res, err, 'Yedek geri yüklenemedi. Dosyanın geçerli ve bozulmamış olduğunu kontrol edin.'); }
  finally {
    if (ownsWriteLock) { systemRestoreState.legacyRestoreLocked = false; refreshSystemRestoreWriteLock(); }
    if (upload) await fs.promises.rm(upload.root, { recursive:true, force:true }).catch(error => logRuntimeFailure('backupRestoreTempCleanup', error));
  }
});
const FULL_RESTORE_MAX_ARCHIVE_BYTES = 4 * 1024 * 1024 * 1024;
function fullRestoreApiError(res, error, fallback = 'Full System Restore tamamlanamadı.') {
  const status = Number(error && error.statusCode) || 500;
  return res.status(status).json({ error: error && error.message || fallback, code: error && error.code || 'FULL_RESTORE_FAILED', details: error && error.details || null });
}
function fullRestoreUploadFor(req, uploadId) {
  const upload = fullRestoreUploads.get(String(uploadId || ''));
  if (!upload || (upload.ownerId !== req.currentUser.id && req.currentUser.systemRole !== 'moderator')) return null;
  return upload;
}
function fullRestoreJobStatus(job) {
  return {
    id: job.id, phase: job.phase, current: job.current || 0, total: job.total || 0, item: job.item || '',
    bytesDone: Number(job.bytesDone) || 0, bytesTotal: Number(job.bytesTotal) || 0,
    ready: job.phase === 'Tamamlandı', done: ['Tamamlandı', 'Hata', 'İptal'].includes(job.phase), error: job.error || null, errorCode: job.errorCode || null,
    commitStarted: Boolean(job.commitStarted), writeLocked: Boolean(job.writeLocked), restartRecommended: Boolean(job.restartRecommended),
    result: job.result ? { ok: true, restoreId: job.result.restoreId, warnings: job.result.warnings || [], verification: job.result.verification || null } : null,
  };
}
const USER_RESTORE_MAX_ARCHIVE_BYTES = 1024 * 1024 * 1024;
function userRestoreUploadFor(req, uploadId) {
  const upload = userRestoreUploads.get(String(uploadId || ''));
  if (!upload || upload.ownerId !== req.currentUser.id) return null;
  return upload;
}
function userRestoreJobStatus(job) {
  return {
    id: job.id, phase: job.phase, current: job.current || 0, total: job.total || 0, item: job.item || '',
    bytesDone: Number(job.bytesDone) || 0, bytesTotal: Number(job.bytesTotal) || 0,
    done: Boolean(job.done), error: job.error || null, result: job.result || null,
  };
}
// Kişisel restore de stream upload kullanır; backup belleğe bütünüyle alınmaz.
app.post('/api/backups/user-restore/inspect', async (req, res) => {
  let upload = null;
  try {
    if (systemRestoreState.writeLocked) return res.status(409).json({ error: 'Full System Restore devam ederken kişisel restore başlatılamaz.', code: 'SYSTEM_RESTORE_IN_PROGRESS' });
    upload = await receiveRequestToTempFile(req, USER_RESTORE_MAX_ARCHIVE_BYTES);
    const inspected = await userRestoreService.inspect(upload.file, req.currentUser);
    const uploadId = crypto.randomUUID();
    userRestoreUploads.set(uploadId, { ...upload, id: uploadId, ownerId: req.currentUser.id, inspectedAt: Date.now(), inspected });
    upload = null;
    return res.status(200).json({ ok: true, uploadId, preflight: inspected.public });
  } catch (error) {
    const status = Number(error && error.statusCode) || 400;
    return res.status(status).json({ error: error && error.message || 'Kişisel backup incelenemedi.', code: error && error.code || 'USER_RESTORE_INSPECT_FAILED', details: error && error.details || null });
  } finally {
    if (upload) fs.rmSync(upload.root, { recursive: true, force: true });
  }
});

// Upload is deliberately a raw request stream. No Buffer/body parser is used,
// so a multi-GB Full System Backup never has to exist in process memory.
app.post('/api/backups/restore/inspect', userAccess.requireArea('source'), userAccess.requirePermission('manageBackup'), async (req, res) => {
  let upload = null;
  try {
    if (systemRestoreState.writeLocked) return res.status(409).json({ error: 'Başka bir Full System Restore uygulanıyor.', code: 'SYSTEM_RESTORE_IN_PROGRESS' });
    upload = await receiveRequestToTempFile(req, FULL_RESTORE_MAX_ARCHIVE_BYTES);
    const createSafetyBackup = !['0', 'false', 'no'].includes(String(req.query && req.query.createSafetyBackup || '').toLowerCase());
    const info = await fullRestoreService.inspect(upload.file, { createSafetyBackup });
    const uploadId = crypto.randomUUID();
    fullRestoreUploads.set(uploadId, { ...upload, id: uploadId, ownerId: req.currentUser.id, inspectedAt: Date.now(), info, createSafetyBackup });
    upload = null;
    return res.status(200).json({ ok: true, uploadId, preflight: info });
  } catch (error) { return fullRestoreApiError(res, error, 'Full System Backup incelenemedi.'); }
  finally { if (upload) fs.rmSync(upload.root, { recursive: true, force: true }); }
});
// Okuma modeli ön ısıtması (#1077): çalışma alanı açılınca (GET / ya da ilk
// /api/data?mode=initial) yerel arka uç Genel Bakış modelini ve modül projeksiyonlarını
// kendi işçisinde boşta ısıtır. Diğer API çağrıları ön ısıtma başlatmaz (yan etkisiz).
// Bağımlılıklar ilk kullanımda okunur (rota kayıtları aşağıdadır).
// CP hesaplanmış sütun servisi (rota kaydı aşağıda); ön ısıtma ilk kullanımda okur.
let cpComputedServiceGetter = null;
const readModelPrewarm = require('./lib/read-model/prewarm-scheduler').createReadModelPrewarm({
  getCpComputedService: () => cpComputedServiceGetter ? cpComputedServiceGetter() : null,
  getPool: () => require('./lib/read-model/read-model-pool').getReadModelPool(),
  userAccess,
  preferenceValue: (profile, key) => {
    const personal = (userPreferences.load(profile.id) || {}).entries || {}, roles = userAccess.roleWorkspaceEntries(profile) || {};
    const entry = personal[key] || roles[key];
    return entry && entry.value != null ? String(entry.value) : null;
  },
  loadProjection: (req, module) => ensureComputedProjection(req, module),
  getOverviewService: () => overviewModelServiceForPrewarm(),
  guard: { capture: (req, area) => computeReadGuard.capture(req, area) },
  onFailure: (stage, error) => logRuntimeFailure('readModelPrewarm:' + stage, error),
});
function noteWorkspaceOpened(req, profile = req.currentUser) {
  try { readModelPrewarm.noteSession({ headers: req.headers, currentUser: profile, socket: req.socket }); }
  catch (error) { logRuntimeFailure('readModelPrewarm:trigger', error); }
}
// Genel Bakış okuma modeli (#1074): POST /api/read-model/overview/model. Kişisel karar
// bağlamı istemciyle aynı sunucu kayıtlarından okunur; revizyonu CP ajan revizyonudur.
// CP kişisel karar bağlamının sunucu kaynakları: Genel Bakış modeli (#1074) ve CP
// hesaplanmış sütunları (#1078) aynı kaynakları ve revizyonu kullanır.
const cpDecisionContextSources = {
  preferences: userPreferences, roleEntries: profile => userAccess.roleWorkspaceEntries(profile),
  managedRules: () => { const ov = loadOverrides(); return { ...require('./db').normalizeCpManagedRules(ov.cpManagedRules), revision: Number(ov._revisions && ov._revisions.cpManagedRules) || 0 }; },
  transitRules: profile => effectiveOverridesForUser(profile.id).transitRules || [],
  // Karar girdileri anahtara içerikleriyle girer (createContextLoader); burada yalnız girdide
  // olmayan bağımlılıklar: iş takvimi ve yerel gün (#1077).
  revision: () => { const d = new Date(); return [require('./lib/merch-calendar-store').fingerprint(), d.getFullYear(), d.getMonth(), d.getDate()]; },
};
// Ön ısıtma (#1077) ile rota aynı servis örneğini paylaşır: ön ısıtmanın sonucu rotanın
// önbelleğine girer; aynı gövdeyi isteyen istemci süren ön ısıtmaya katılır.
let overviewModelServiceInstance = null;
function overviewModelServiceForPrewarm() {
  if (overviewModelServiceInstance) return overviewModelServiceInstance;
  const { createOverviewModelService, createContextLoader } = require('./lib/read-model/overview-model-service');
  overviewModelServiceInstance = createOverviewModelService({
    guard: { capture: (req, area) => computeReadGuard.capture(req, area) },
    loadProjection: (req, module) => ensureComputedProjection(req, module),
    runCompute: readModelPrewarm.runCompute,
    loadContext: createContextLoader(cpDecisionContextSources),
    canAccessCp: req => userAccess.hasArea(req.currentUser, 'cp'),
  });
  return overviewModelServiceInstance;
}
require('./lib/read-model/overview-model-routes')(app, {
  userAccess, apiError, ensureComputedProjection, getComputeReadGuard: () => computeReadGuard,
  contextSources: cpDecisionContextSources,
  overviewModelService: readModelPrewarm.overviewServiceProxy(),
  runReadModelCompute: readModelPrewarm.runCompute,
});
// CP hesaplanmış sütunlar (#1078): POST /api/read-model/cp/computed.
cpComputedServiceGetter = require('./lib/read-model/cp-computed-routes')(app, {
  userAccess, apiError, ensureComputedProjection, getComputeReadGuard: () => computeReadGuard,
  contextSources: cpDecisionContextSources,
  // #1077: CP isteği kullanıcı işidir; spekülatif ön ısıtmayı keser (ölçüm: açılışta CP −10,7 sn).
  runReadModelCompute: readModelPrewarm.runCompute,
  // Erken pencere (akış G): pencere satırlarıyla sınırlı görsel kaydı; /api/model-images/registry/cp ile aynı kaynak.
  loadCpImagemap: () => loadOverrides().imagemap || {},
  rowPatchLog: { chain: (...args) => cpRowPatchLog().chain(...args) },
  onRowPatchMismatch: info => logRuntimeFailure('cpRowPatchMismatch', Object.assign(new Error('CP satır yaması gerçek nesille uyuşmadı / CP row patch did not match the real generation'), { detail: info })),
});
// ERP okuma modeli (#1073): POST /api/read-model/:module/query. Global 100 MB JSON
// ayrıştırıcısından ÖNCE kaydolur: yetki gövdeden önce, rota kendi 2 MB sınırını uygular.
require('./routes/read-model-routes')(app, {
  userAccess,
  apiError,
  ensureComputedProjection,
  // Siparişler: FOB sonrası paketi işçiye ayrı gider; satırlar yalnız sorgu dokununca eklenir.
  loadSidecar: (req, module) => module === 'orders' ? postfobOrdersPackFor(req.currentUser) : null,
  getComputeReadGuard: () => computeReadGuard,
  runReadModelCompute: readModelPrewarm.runCompute,
});
// Küresel Akış Haritası okuma modeli (#1075): POST /api/read-model/global-flow/model.
require('./lib/read-model/global-flow-routes')(app, {
  userAccess, assertSourceFilters, prepareComputeBacklog, backlogReadConsumer, apiError, sendComputedResponse,
  getComputeReads: () => computeReads,
  getComputeReadGuard: () => computeReadGuard,
  runReadModelCompute: readModelPrewarm.runCompute,
});
// Backlog Genel Bakış (V3) okuma modeli (#1079 WS6c): POST /api/read-model/backlog/v3.
require('./lib/read-model/backlog-v3-routes')(app, {
  userAccess, assertSourceFilters, prepareComputeBacklog, backlogReadConsumer, apiError, sendComputedResponse,
  getComputeReads: () => computeReads,
  runReadModelCompute: readModelPrewarm.runCompute,
});
app.use(express.json({ limit: '100mb' }));
app.use((err, req, res, next) => {
  if (!err) return next();
  /* Browser refresh/navigation can close a request while express/raw-body is
     still reading it. The client is already gone, so there is no useful
     response to send and this must not be logged as a server failure. */
  if (isClientRequestAborted(err)) {
    if (!res.headersSent) return res.status(499).end();
    return;
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Gönderilen veri izin verilen boyutu aşıyor.', code: 'PAYLOAD_TOO_LARGE' });
  }
  if (err instanceof SyntaxError && Object.prototype.hasOwnProperty.call(err, 'body')) {
    return res.status(400).json({ error: 'Gönderilen JSON verisi geçerli değil.', code: 'INVALID_JSON' });
  }
  return next(err);
});
// Buyer Log verileri kullanıcı düzenlemeleriyle sık değişir. Tarayıcı veya ara ağ
// katmanlarının eski API yanıtlarını tekrar kullanmasını engelle.
app.use('/api', (_req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});
app.post('/api/backups/user-restore/start', (req, res) => {
  try {
    if (systemRestoreState.writeLocked) return res.status(409).json({ error: 'Full System Restore devam ederken kişisel restore başlatılamaz.', code: 'SYSTEM_RESTORE_IN_PROGRESS' });
    if ([...userRestoreJobs.values()].some(job => job.ownerId === req.currentUser.id && !job.done)) return res.status(409).json({ error: 'Bu kullanıcı için bir restore zaten çalışıyor.', code: 'USER_RESTORE_IN_PROGRESS' });
    const upload = userRestoreUploadFor(req, req.body && req.body.uploadId);
    if (!upload) return res.status(404).json({ error: 'Restore için yüklenmiş kişisel backup bulunamadı.', code: 'USER_RESTORE_UPLOAD_NOT_FOUND' });
    const id = crypto.randomUUID();
    const job = { id, ownerId: req.currentUser.id, phase: 'Hazırlanıyor', current: 0, total: upload.inspected.info.fileCount || 0, item: '', bytesDone: 0, bytesTotal: upload.inspected.info.totalBytes || 0, error: null, result: null, done: false, createdAt: Date.now() };
    userRestoreJobs.set(id, job);
    setImmediate(async () => {
      try {
        const restored = await userRestoreService.restore(upload.file, {
          user: req.currentUser,
          preflight: upload.inspected,
          components: req.body && req.body.components,
          onProgress: progress => Object.assign(job, progress),
        });
        sourceCaches.clear(); initialDataLoadPromises.clear();
        job.result = restored;
        job.phase = 'Tamamlandı';
      } catch (error) {
        logRuntimeFailure('userRestore', error);
        job.phase = 'Hata';
        job.error = error && error.message || 'Kişisel restore başarısız.';
      } finally {
        job.done = true;
        try { fs.rmSync(upload.root, { recursive: true, force: true }); } catch (_) {}
        userRestoreUploads.delete(upload.id);
      }
    });
    return res.status(202).json(userRestoreJobStatus(job));
  } catch (error) {
    return res.status(Number(error && error.statusCode) || 500).json({ error: error && error.message || 'Kişisel restore başlatılamadı.', code: error && error.code || 'USER_RESTORE_FAILED' });
  }
});
app.get('/api/backups/user-restore/:id/status', (req, res) => {
  const job = userRestoreJobs.get(String(req.params.id || ''));
  if (!job || job.ownerId !== req.currentUser.id) return res.status(404).json({ error: 'Kişisel restore işi bulunamadı.', code: 'USER_RESTORE_JOB_NOT_FOUND' });
  return res.json(userRestoreJobStatus(job));
});

app.post('/api/backups/restore/start', userAccess.requireArea('source'), userAccess.requirePermission('manageBackup'), (req, res) => {
  try {
    if (systemRestoreState.writeLocked || [...fullRestoreJobs.values()].some(job => !job.done)) return res.status(409).json({ error: 'Başka bir Full System Restore çalışıyor.', code: 'SYSTEM_RESTORE_IN_PROGRESS' });
    const upload = fullRestoreUploadFor(req, req.body && req.body.uploadId);
    if (!upload) return res.status(404).json({ error: 'Restore için yüklenmiş backup bulunamadı.', code: 'RESTORE_UPLOAD_NOT_FOUND' });
    const createSafetyBackup = !(req.body && req.body.createSafetyBackup === false);
    if (createSafetyBackup !== upload.createSafetyBackup) return res.status(409).json({ error: 'Güvenlik yedeği tercihi ön kontrolden sonra değişti. Ön kontrolü yeniden çalıştırın.', code: 'RESTORE_PREFLIGHT_STALE' });
    const id = crypto.randomUUID();
    const job = { id, ownerId: req.currentUser.id, phase: 'Hazırlanıyor', current: 0, total: upload.info.fileCount, item: '', error: null, commitStarted: false, writeLocked: false, cancelRequested: false, done: false, restartRecommended: false, createdAt: Date.now() };
    fullRestoreJobs.set(id, job);
    setImmediate(async () => {
      try {
        job.result = await fullRestoreService.restore(upload.file, {
          actor: req.currentUser,
          preflight: upload.info,
          createSafetyBackup,
          shouldCancel: () => job.cancelRequested && !job.commitStarted,
          onProgress: progress => Object.assign(job, progress),
        });
        job.phase = 'Tamamlandı'; job.restartRecommended = true;
      } catch (error) {
        logRuntimeFailure('fullSystemRestore', error);
        job.phase = error && error.code === 'RESTORE_CANCELLED' ? 'İptal' : 'Hata';
        job.error = error && error.message || 'Full System Restore başarısız.';
        job.errorCode = error && error.code || 'FULL_RESTORE_FAILED';
        job.rollback = error && error.rollback || null;
      } finally {
        job.done = true;
        try { fs.rmSync(upload.root, { recursive: true, force: true }); } catch (_) {}
        fullRestoreUploads.delete(upload.id);
      }
    });
    return res.status(202).json(fullRestoreJobStatus(job));
  } catch (error) { return fullRestoreApiError(res, error); }
});
app.get('/api/backups/restore/:id/status', userAccess.requireArea('source'), userAccess.requirePermission('manageBackup'), (req, res) => {
  const job = fullRestoreJobs.get(String(req.params.id || ''));
  if (!job || (job.ownerId !== req.currentUser.id && req.currentUser.systemRole !== 'moderator')) return res.status(404).json({ error: 'Restore işi bulunamadı.', code: 'RESTORE_JOB_NOT_FOUND' });
  return res.json(fullRestoreJobStatus(job));
});
app.post('/api/backups/restore/:id/cancel', userAccess.requireArea('source'), userAccess.requirePermission('manageBackup'), (req, res) => {
  const job = fullRestoreJobs.get(String(req.params.id || ''));
  if (!job || (job.ownerId !== req.currentUser.id && req.currentUser.systemRole !== 'moderator')) return res.status(404).json({ error: 'Restore işi bulunamadı.', code: 'RESTORE_JOB_NOT_FOUND' });
  if (job.done) return res.json({ ok: true, cancelAccepted: false, job: fullRestoreJobStatus(job) });
  if (job.commitStarted || systemRestoreState.commitStarted) return res.status(409).json({ ok: false, cancelAccepted: false, code: 'RESTORE_COMMIT_STARTED', job: fullRestoreJobStatus(job) });
  job.cancelRequested = true;
  return res.json({ ok: true, cancelAccepted: true, job: fullRestoreJobStatus(job) });
});
app.post('/api/backups/restore/:id/restart', userAccess.requireArea('source'), userAccess.requirePermission('manageBackup'), (req, res) => {
  const job = fullRestoreJobs.get(String(req.params.id || ''));
  if (!job || (job.ownerId !== req.currentUser.id && req.currentUser.systemRole !== 'moderator')) return res.status(404).json({ error: 'Restore işi bulunamadı.', code: 'RESTORE_JOB_NOT_FOUND' });
  if (!job.done || job.phase !== 'Tamamlandı') return res.status(409).json({ error: 'Sunucu yeniden başlatma için restore tamamlanmış olmalı.', code: 'RESTORE_NOT_READY' });
  // The watchdog owns process restarts. This endpoint only confirms the
  // restart hand-off so an active browser session is not killed unexpectedly.
  return res.json({ ok: true, restartRecommended: true, restartRequired: true, job: fullRestoreJobStatus(job) });
});
// ---- Endeksmatik ------------------------------------------------------------
// Shared benchmark engine used by Collection and Orders. The browser sends only
// the selected model dimensions + manual/reference months/prices; the large
// workbook snapshot stays on the server.
function endeksmatikApiError(res, err, fallback) {
  const status = Number(err && err.statusCode) || 500;
  if (status >= 500) return apiError(res, err, fallback);
  return res.status(status).json({ error: err && err.message || fallback, code: err && err.code || 'REQUEST_ERROR', details: err && err.details || null });
}
async function endeksmatikStatusForRequest(req){
  const id=req.currentUser.id;
  const status=await endeksmatik.publicStatusAsync(async descriptor=>{
    const lease=await serverCompute().runEndeksmatikStatus(id,descriptor);
    try{return lease.value.status;}finally{lease.release();}
  });
  const live=userAccess.sessionProfile(req);
  if(!live||live.id!==id||live.enabled===false||live.status!=='ACTIVE')throw Object.assign(new Error('Oturumunuz artık geçerli değil. / Your session is no longer valid.'),{code:'USER_LOGIN_REQUIRED',statusCode:401});
  return status;
}
app.get('/api/endeksmatik/status', async (req, res) => {
  try { res.json(await endeksmatikStatusForRequest(req)); }
  catch (err) { apiError(res, err, 'Endeksmatik veri durumu okunamadı.'); }
});
app.post('/api/endeksmatik/calculate', (req, res) => {
  try { res.json(endeksmatik.calculate(req.body || {})); }
  catch (err) { endeksmatikApiError(res, err, 'Endeksmatik hesabı yapılamadı.'); }
});
app.post('/api/endeksmatik/upload', userAccess.requirePermission('manageModelConnections'), async (req, res) => {
  try {
    const dataBase64 = String(req.body && req.body.dataBase64 || '');
    if (!dataBase64) return res.status(400).json({ error: 'dataBase64 alanı zorunlu.', code: 'VALIDATION_ERROR' });
    const buffer = Buffer.from(dataBase64, 'base64');
    if (!buffer.length || buffer.length > 80 * 1024 * 1024) return res.status(400).json({ error: 'Endeksmatik Excel dosyası boş veya 80 MB sınırını aşıyor.', code: 'VALIDATION_ERROR' });
    const filename = path.basename(String(req.body && req.body.name || 'ENDEKSMATİK.xlsx')).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 180) || 'ENDEKSMATİK.xlsx';
    const actor = req.currentUser && (req.currentUser.displayName || req.currentUser.name || req.currentUser.id) || '';
    const label = String(req.body && req.body.label || '').slice(0, 80);
    const status = await endeksmatik.importWorkbookBuffer(buffer, filename, { label, actor });
    publishSharedMasterChange('endeksmatik', req);
    userAccess.appendAudit(req.currentUser, 'ENDEKSMATIK_EXCEL_UPLOAD', filename, { recordCount: status.recordCount, sourceUpdatedAt: status.sourceUpdatedAt, season: status.season, model: status.model || '', setId: status.uploaded && status.uploaded.id || status.setId || '', region: status.region || '' });
    res.json(status);
  } catch (err) { endeksmatikApiError(res, err, 'Endeksmatik Excel dosyası yüklenemedi.'); }
});
/* Yapı raporu (v7.0.257): reddedilen büyük ülke dosyası için paylaşılabilir,
   maskeli bir yapı özeti üretir. Hiçbir şey kaydedilmez; rapor yalnız
   isteyene döner. Yetki yükleme ile aynıdır. */
app.post('/api/endeksmatik/structure-report', userAccess.requirePermission('manageModelConnections'), (req, res) => {
  try {
    const dataBase64 = String(req.body && req.body.dataBase64 || '');
    if (!dataBase64) return res.status(400).json({ error: 'dataBase64 alanı zorunlu.', code: 'VALIDATION_ERROR' });
    const buffer = Buffer.from(dataBase64, 'base64');
    if (!buffer.length || buffer.length > 80 * 1024 * 1024) return res.status(400).json({ error: 'Endeksmatik Excel dosyası boş veya 80 MB sınırını aşıyor.', code: 'VALIDATION_ERROR' });
    const filename = path.basename(String(req.body && req.body.name || 'ENDEKSMATİK.xlsx')).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 180) || 'ENDEKSMATİK.xlsx';
    res.json({ ok: true, filename, report: require('./lib/endeksmatik-report').structureReport(buffer, filename) });
  } catch (err) { endeksmatikApiError(res, err, 'Endeksmatik yapı raporu üretilemedi.'); }
});
// Çoklu set yönetimi (v7.0.172). Listeleme/hesap herkese açık; varsayılan
// seçimi, ad ve silme Endeksmatik yükleme yetkisiyle aynı izne bağlıdır.
app.get('/api/endeksmatik/sets', async (req, res) => {
  try { const status = await endeksmatikStatusForRequest(req); res.json({ ok: true, activeSetId: status.activeSetId, sets: status.sets }); }
  catch (err) { apiError(res, err, 'Endeksmatik setleri okunamadı.'); }
});
app.post('/api/endeksmatik/lookup', (req, res) => {
  try { res.json(endeksmatik.lookup(req.body || {})); }
  catch (err) { endeksmatikApiError(res, err, 'Endeksmatik seçenekleri okunamadı.'); }
});
app.post('/api/endeksmatik/sets/active', userAccess.requirePermission('manageModelConnections'), async (req, res) => {
  try {
    const setId = String(req.body && req.body.setId || '');
    const status = await endeksmatik.setActiveSet(setId, req.currentUser && req.currentUser.id || '');
    publishSharedMasterChange('endeksmatik', req);
    userAccess.appendAudit(req.currentUser, 'ENDEKSMATIK_SET_ACTIVATE', setId, {});
    res.json(status);
  } catch (err) { endeksmatikApiError(res, err, 'Endeksmatik seti seçilemedi.'); }
});
app.patch('/api/endeksmatik/sets/:id', userAccess.requirePermission('manageModelConnections'), async (req, res) => {
  try {
    const meta = await endeksmatik.renameSet(req.params.id, req.body && req.body.label);
    publishSharedMasterChange('endeksmatik', req);
    res.json({ ok: true, set: meta });
  } catch (err) { endeksmatikApiError(res, err, 'Endeksmatik seti güncellenemedi.'); }
});
app.delete('/api/endeksmatik/sets/:id', userAccess.requirePermission('manageModelConnections'), async (req, res) => {
  try {
    const status = await endeksmatik.deleteSet(req.params.id);
    publishSharedMasterChange('endeksmatik', req);
    userAccess.appendAudit(req.currentUser, 'ENDEKSMATIK_SET_DELETE', req.params.id, {});
    res.json(status);
  } catch (err) { endeksmatikApiError(res, err, 'Endeksmatik seti silinemedi.'); }
});

app.get('/api/user-data/inventory', userAccess.requireArea('source'), userAccess.requirePermission('manageBackup'), (_req, res) => {
  try { res.json(getUserDataInventory()); }
  catch (err) { apiError(res, err, 'Kullanıcı veri envanteri okunamadı.'); }
});
// Eski tam-sistem .blgbackup dışa aktarımı. UI artık /api/backups (ZIP) kullanır; bu uç
// geriye uyumluluk için kalır, ancak tam sistem kapsamı nedeniyle yalnız moderatör
// çağırabilir ve kimlik/sır materyali paket dışında tutulur (bkz. user-data.js).
app.post('/api/backup/export', userAccess.requireArea('source'), userAccess.requirePermission('manageBackup'), userAccess.requireModerator, async (req, res) => {
  let backup = null;
  try {
    const payload = req.body || {};
    backup = await exportBackupToFile({ appVersion: payload.appVersion || '', browserStorage: payload.browserStorage || {} });
    const d = new Date(), pad = n => String(n).padStart(2, '0');
    const filename = `BuyerLog_Backup_${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.blgbackup`;
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(backup.size));
    res.setHeader('X-Backup-File-Count', String(backup.fileCount));
    res.setHeader('X-Backup-Source-Bytes', String(backup.sourceBytes));
    let cleaned = false;
    const cleanup = () => { if (!cleaned) { cleaned = true; backup.cleanup(); } };
    const stream = fs.createReadStream(backup.path);
    stream.on('error', err => { cleanup(); if (!res.headersSent) apiError(res, err, 'Yedek paketi okunamadı.'); else res.destroy(err); });
    stream.on('close', cleanup); res.on('close', cleanup); stream.pipe(res);
  } catch (err) { if (backup) backup.cleanup(); apiError(res, err, 'Yedek paketi oluşturulamadı.'); }
});

// v7.57 — Kullanıcıya özel ve moderatör tam sistem yedekleri arka planda,
// tutarlı dosya snapshot'ları üzerinden hazırlanır; büyük ZIP yanıtları belleğe alınmaz.
const backupJobs = new Map();
function backupJobFor(req) {
  const job = backupJobs.get(String(req.params.id || ''));
  if (!job || (job.ownerId !== req.currentUser.id && req.currentUser.systemRole !== 'moderator')) return null;
  return job;
}
function backupJobStatus(job) {
  return {
    id: job.id, mode: job.mode, phase: job.phase, current: job.current, total: job.total,
    item: job.item || '', ready: Boolean(job.archive), error: job.error || null,
    filename: job.archive ? job.archive.filename : null,
  };
}
app.get('/api/backups/shared-personal/status', async (req, res) => {
  try {
    const result = await sharedPersonalBackupService.status(req.currentUser);
    res.set('Cache-Control', 'no-store').json({ ok: true, ...result });
  } catch (error) {
    res.status(Number(error && error.statusCode) || 503).json({ error: error && error.message || 'Ortak kişisel yedek durumu okunamadı.', code: error && error.code || 'SHARED_PERSONAL_BACKUP_STATUS_FAILED' });
  }
});
app.post('/api/backups/shared-personal', express.json({ limit: '12mb' }), async (req, res) => {
  try {
    if (systemRestoreState.writeLocked) return res.status(409).json({ error: 'Full System Restore devam ederken ortak kişisel yedek oluşturulamaz.', code: 'SYSTEM_RESTORE_IN_PROGRESS' });
    const result = await sharedPersonalBackupService.create(req.currentUser, req.body && req.body.browserStorage || {});
    res.status(result && result.configured === false ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    logRuntimeFailure('sharedPersonalBackup', error);
    res.status(Number(error && error.statusCode) || 503).json({ error: error && error.message || 'Ortak kişisel yedek oluşturulamadı.', code: error && error.code || 'SHARED_PERSONAL_BACKUP_FAILED' });
  }
});
app.get('/api/backups/shared-personal/latest', async (req, res) => {
  try {
    const latest = await sharedPersonalBackupService.latestFile(req.currentUser);
    if (!latest) return res.status(404).json({ error: 'Ortak klasörde bu kullanıcıya ait kişisel yedek bulunamadı.', code: 'SHARED_PERSONAL_BACKUP_NOT_FOUND' });
    const stat = await fs.promises.stat(latest.file);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(latest.file)}"`);
    res.setHeader('Content-Length', String(stat.size));
    const stream = fs.createReadStream(latest.file);
    stream.on('error', error => { if (!res.headersSent) apiError(res, error, 'Ortak kişisel yedek okunamadı.'); else res.destroy(error); });
    stream.pipe(res);
  } catch (error) {
    res.status(Number(error && error.statusCode) || 503).json({ error: error && error.message || 'Ortak kişisel yedek okunamadı.', code: error && error.code || 'SHARED_PERSONAL_BACKUP_READ_FAILED' });
  }
});

app.post('/api/backups', express.json({ limit: '12mb' }), (req, res) => {
  const mode = req.body && req.body.mode === 'full' ? 'full' : 'user';
  if (mode === 'full' && req.currentUser.systemRole !== 'moderator') return res.status(403).json({ error: 'Tam Sistem Yedeği yalnız moderatör tarafından oluşturulabilir.' });
  const running = [...backupJobs.values()].find(job => job.ownerId === req.currentUser.id && !job.archive && !job.error);
  if (running) return res.status(409).json({ error: 'Bu kullanıcı için bir yedekleme zaten çalışıyor.', job: backupJobStatus(running) });
  const id = crypto.randomUUID();
  const job = { id, mode, ownerId: req.currentUser.id, phase: 'Hazırlanıyor', current: 0, total: 0, item: '', error: null, archive: null, createdAt: Date.now() };
  backupJobs.set(id, job);
  setImmediate(async () => {
    try {
      job.archive = await backupService.create({
        mode,
        user: req.currentUser,
        browserStorage: req.body && req.body.browserStorage || {},
        components: mode === 'user' ? (req.body && req.body.components) : null,
        onProgress: progress => Object.assign(job, progress),
      });
    } catch (error) {
      job.phase = 'Hata'; job.error = error && error.message || 'Yedek oluşturulamadı.';
    }
  });
  res.status(202).json(backupJobStatus(job));
});
app.get('/api/backups/:id/status', (req, res) => {
  const job = backupJobFor(req);
  if (!job) return res.status(404).json({ error: 'Yedekleme işi bulunamadı.' });
  res.json(backupJobStatus(job));
});
app.get('/api/backups/:id/download', (req, res) => {
  const job = backupJobFor(req);
  if (!job || !job.archive) return res.status(404).json({ error: 'İndirilebilir yedek bulunamadı.' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${job.archive.filename}"`);
  res.setHeader('Content-Length', String(job.archive.size));
  const stream = fs.createReadStream(job.archive.path);
  stream.on('error', error => { if (!res.headersSent) apiError(res, error, 'Yedek dosyası okunamadı.'); else res.destroy(error); });
  stream.pipe(res);
});
const backupJobCleanupTimer = setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, job] of backupJobs) if (job.createdAt < cutoff) {
    backupJobs.delete(id);
    if (job.archive && typeof job.archive.cleanup === 'function') void job.archive.cleanup();
  }
  const restoreCutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, upload] of fullRestoreUploads) if (upload.inspectedAt < restoreCutoff) {
    fullRestoreUploads.delete(id); try { fs.rmSync(upload.root, { recursive: true, force: true }); } catch (_) {}
  }
  for (const [id, upload] of userRestoreUploads) if (upload.inspectedAt < restoreCutoff) {
    userRestoreUploads.delete(id); try { fs.rmSync(upload.root, { recursive: true, force: true }); } catch (_) {}
  }
  for (const [id, job] of userRestoreJobs) if (job.createdAt < restoreCutoff && job.done) userRestoreJobs.delete(id);
  for (const [id, job] of fullRestoreJobs) if (job.createdAt < restoreCutoff && job.done) fullRestoreJobs.delete(id);
}, 5 * 60 * 1000);
if (typeof backupJobCleanupTimer.unref === 'function') backupJobCleanupTimer.unref();

app.get('/index.html', (_req, res) => res.set('Cache-Control', 'no-store').redirect(302, '/'));
const INDEX_TEMPLATE_FILE = path.join(__dirname, '..', 'public', 'index.html');
let INDEX_TEMPLATE_CACHE = null;
const PUBLIC_ROOT_FOR_HASHES = path.join(__dirname, '..', 'public');
// Tembel yüklenen betik listesi perf-runtime.js'ten bir kez okunur (lib/static-asset-hash).
let LAZY_SCRIPT_FILES = null;
function lazyScriptFileList() {
  if (LAZY_SCRIPT_FILES == null) {
    try { LAZY_SCRIPT_FILES = lazyScriptFiles(fs.readFileSync(path.join(PUBLIC_ROOT_FOR_HASHES, 'perf-runtime.js'), 'utf8')); }
    catch (_) { LAZY_SCRIPT_FILES = []; }
  }
  return LAZY_SCRIPT_FILES;
}
function renderIndexTemplate() {
  if (INDEX_TEMPLATE_CACHE == null) INDEX_TEMPLATE_CACHE = fs.readFileSync(INDEX_TEMPLATE_FILE, 'utf8');
  // Yerel betik/stil adreslerine içerik özeti eklenir (kalıcı tarayıcı önbelleği; lib/static-asset-hash).
  return stampAssetHashes(INDEX_TEMPLATE_CACHE, path.join(__dirname, '..', 'public'), '__BL_ASSET_VERSION__')
    // Tembel betik özetleri: yalnız ısınmış ve güncel olanlar; eksikler eski no-cache yolunda kalır.
    .replace('__BL_ASSET_HASH_MAP__', () => hashMapJson(cachedHashMap(PUBLIC_ROOT_FOR_HASHES, lazyScriptFileList())))
    .replace(/__BL_CANONICAL_VERSION__/g, APP_VERSION)
    .replace(/__BL_ASSET_VERSION__/g, APP_VERSION)
    .replace(/__BL_DISPLAY_VERSION__/g, DISPLAY_VERSION);
}
// ---- Sikistirma: yeni bagimlilik YOK, Node'un kendi zlib'i kullanilir ----
// index.html ~1.3 MB, vendor betikleri ve /api/data yaniti cok MB olabiliyor. Bunlar
// sikistirilmadan gidiyordu; yerel makinede bile aktarim + ayristirma olculur zaman
// aliyor. Yalniz metin govdeleri ve belli bir esigin ustu sikistirilir; zaten sikistirilmis
// (zip/xlsx/png) indirmeler ve stream edilen yedekler ellenmez.
const COMPRESSIBLE = /^(?:text\/|application\/(?:json|javascript|xml|manifest\+json)|image\/svg\+xml)/i;
const COMPRESS_MIN_BYTES = 1024;
app.use((req, res, next) => {
  const accepts = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(accepts)) return next();
  const originalSend = res.send.bind(res);
  let compressionPending = false;
  res.send = body => {
    if (compressionPending || res.headersSent || res.getHeader('Content-Encoding')) return originalSend(body);
    const isText = typeof body === 'string';
    const isBuffer = Buffer.isBuffer(body);
    if (!isText && !isBuffer) return originalSend(body);
    const type = String(res.getHeader('Content-Type') || (isText ? 'text/html' : ''));
    if (!COMPRESSIBLE.test(type)) return originalSend(body);
    const raw = isBuffer ? body : Buffer.from(body, 'utf8');
    if (raw.length < COMPRESS_MIN_BYTES) return originalSend(body);

    // Asenkron zlib libuv iş havuzunu kullanır; büyük JSON yanıtları hazırlanırken
    // Node event loop'u senkron sıkıştırmayla bloke edilmez.
    compressionPending = true;
    zlib.gzip(raw, { level: zlib.constants.Z_DEFAULT_COMPRESSION }, (err, gz) => {
      compressionPending = false;
      if (res.headersSent || res.writableEnded) return;
      if (err) {
        try { res.removeHeader('Content-Encoding'); } catch (_) {}
        return originalSend(body);
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      return originalSend(gz);
    });
    return res;
  };
  next();
});

// Dynamic index is registered after the compression wrapper so the generated
// runtime version HTML is still gzip-compressed. It remains before static files.
app.get('/', (req, res) => {
  let profile = null;
  try { profile = userAccess.sessionProfile(req); } catch (_) {}
  if (!profile) {
    return res.set('Cache-Control','no-store').redirect(302, '/select-user');
  }
  // Shared Sync readiness is deliberately not part of the workspace gate.
  // Once credentials/session are valid, synchronization continues in background.
  res.set('Cache-Control', 'no-store');
  res.type('html').send(renderIndexTemplate());
  noteWorkspaceOpened(req, profile);
});

// express.static gövdeyi akışla yazdığı için yukarıdaki res.send sarmalayıcısı ona
// erişemez; statik dosyaların sıkıştırması bu ayrı katmanda yapılır.
app.use(createStaticGzip(path.join(__dirname, '..', 'public')));
// Sabit adlı vendor dosyaları yalnız sürüm parametresiyle immutable olabilir.
// Aksi durumda yeni sürümde değişen kütüphane bazı istemcilerde bir yıl eski kalır.
app.use((req, res, next) => {
  if (/^\/vendor\//.test(req.path || '')) {
    const versioned = /^\d+\.\d+(?:\.\d+)?$/.test(String(req.query?.v || ''));
    res.setHeader('Cache-Control', versioned ? 'public, max-age=31536000, immutable' : 'no-cache');
  }
  next();
});
app.use(express.static(path.join(__dirname, '..', 'public'), {
  index: 'index.html',
  setHeaders(res, filePath, stat) {
    if (res.getHeader('Cache-Control')) return;
    const html = path.extname(filePath).toLowerCase() === '.html';
    const immutable = !html && immutableForRequest(filePath, res.req && (res.req.originalUrl || res.req.url), stat);
    res.setHeader('Cache-Control', html ? 'no-store' : immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
  },
}));

// Her kullanıcının kaynak klasörü ve parse edilmiş ASAS / ANTREPO / Fabric / LFL
// önbelleği birbirinden ayrıdır. Bir Buyer klasör değiştirdiğinde başka bir kullanıcının
// açık oturumu ve verileri etkilenmez.
function emptySourceCache() {
  return {
    loadedAt: null, sources: null, asasOrders: null, asasOrdersByTarget: null,
    antrepoMap: {}, antrepoMapByTarget: null, antrepoHeaderInfo: null,
    lflRows: null, lflMeta: null, lflLoadedAt: null, fabricHeaderInfo: null, merchHierarchy: null,
    refreshWarnings: [], refreshWarningDetails: [],
    cpupdateOverrides: { submap: {}, suppfobmap: {}, suppfobmetamap: {} },
  };
}

const ANTREPO_WARNING_DETAIL_COLUMNS = [
  { key: 'sourceRow', label: 'Excel Satırı' },
  { key: 'orderCode', label: 'Sipariş Kod' },
  { key: 'model', label: 'Ürün Adı / Model Adı' },
  { key: 'colourCode', label: 'Renk Kod' },
  { key: 'colour', label: 'Renk' },
  { key: 'status', label: 'Supplier Portal Statü' },
  { key: 'importFile', label: 'İthalat Dosya No' },
  { key: 'containerNo', label: 'Konteyner No' },
  { key: 'vehicle', label: 'Vasıta Tipi' },
  { key: 'estimatedArrival', label: 'Tahmini Antrepo Giriş Tarihi' },
  { key: 'loadedQty', label: 'Yükleme Toplam Adet' },
  { key: 'iasOrderQty', label: 'Net Alım Sipariş Miktarı' },
];
function antrepoQuantityWarningInfo(file, meta) {
  const counts = meta && typeof meta === 'object' ? meta : {};
  const detailRows = counts.warningDetailRows && typeof counts.warningDetailRows === 'object'
    ? counts.warningDetailRows : {};
  const warnings = [], details = [];
  const add = (kind, count, message, title) => {
    if (!(Number(count) > 0)) return;
    warnings.push(message);
    const rows = Array.isArray(detailRows[kind]) ? detailRows[kind] : [];
    if (!rows.length) return;
    details.push({
      id: `antrepo-${kind}`,
      message,
      title,
      source: file || 'Antrepo',
      columns: ANTREPO_WARNING_DETAIL_COLUMNS,
      rows,
      totalRows: Number(count) || rows.length,
      truncated: Number(count) > rows.length,
    });
  };
  add(
    'blankLoadedQty',
    counts.blankLoadedQty,
    `${file}: ${Number(counts.blankLoadedQty).toLocaleString('tr-TR')} IAS satırında Yükleme Toplam Adet boş veya geçersiz.`,
    'Geçersiz Yükleme Toplam Adet Kayıtları',
  );
  if (counts.iasOrderQtyColumnPresent) {
    add(
      'blankIasOrderQty',
      counts.blankIasOrderQty,
      `${file}: ${Number(counts.blankIasOrderQty).toLocaleString('tr-TR')} IAS satırında Net Alım Sipariş Miktarı boş veya geçersiz.`,
      'Geçersiz Net Alım Sipariş Miktarı Kayıtları',
    );
  }
  return { warnings, details };
}
const sourceCaches = new Map();
const initialDataLoadPromises = new Map();
// sourceCaches hiçbir zaman kullanıcı bazında temizlenmiyordu; silinen/yeniden
// adlandırılan bir kullanıcının önbellek girdisi kalıcı olarak bellekte kalırdı.
// Bu küçük, tek amaçlı temizleyici uzun süre erişilmeyen girdileri düşürür.
const sourceCacheLastAccess = new Map();
const SOURCE_CACHE_IDLE_EVICT_MS = 24 * 60 * 60 * 1000;
function retireUserComputeSource(id) {
  publishedComputeSources.delete(id);
  coldComputeSourcesInFlight.delete(id);
  retireComputeSource(id);
}
function evictIdleSourceCaches() {
  const cutoff = Date.now() - SOURCE_CACHE_IDLE_EVICT_MS;
  for (const [id, last] of sourceCacheLastAccess) {
    if (last < cutoff) {
      sourceCaches.delete(id);
      sourceCacheLastAccess.delete(id);
      initialDataLoadPromises.delete(id);
      retireUserComputeSource(id);
    }
  }
}
setInterval(evictIdleSourceCaches, 60 * 60 * 1000).unref();
function sourceUserId(value) {
  if (typeof value === 'string') return value || 'moderator';
  if (value && value.currentUser) return String(value.currentUser.id || 'moderator');
  if (value && value.id) return String(value.id || 'moderator');
  return 'moderator';
}
function cacheForUser(value) {
  const id = sourceUserId(value);
  if (!sourceCaches.has(id)) sourceCaches.set(id, emptySourceCache());
  sourceCacheLastAccess.set(id, Date.now());
  return sourceCaches.get(id);
}
function replaceUserCache(value, next) {
  const id = sourceUserId(value); sourceCaches.set(id, next); return next;
}
/* Yalnız test/sonda içindir: sunucu içi kullanıcı önbelleğine ASAS satırı
   yerleştirir. Üretimde çağıran yoktur; BL_TEST_SEED açık değilse tanımlanmaz. */
if (process.env.BL_TEST_SEED === '1') {
  global.__blSeedAsas = (orders, userId = 'moderator', targets = []) => {
    const cache = cacheForUser(userId);
    cache.asasOrders = Array.isArray(orders) ? orders : [];
    // Diagnostic opt-in: modern projections may have their own target arrays.
    // Keep the legacy default unchanged; fixtures must name targets explicitly.
    for(const target of Array.isArray(targets)?targets:[])if(['cp','orders','backlog','lfl','priceanalysis'].includes(target)){
      cache.asasOrdersByTarget=cache.asasOrdersByTarget||{};
      cache.asasOrdersByTarget[target]=cache.asasOrders;
    }
    cache.loadedAt = new Date().toISOString();
    // Explicit target fixtures are complete snapshots, including empty LFL.
    if(Array.isArray(targets)&&targets.length){cache.lflRows=[];cache.lflLoadedAt=cache.loadedAt;}
    return cache.asasOrders.length;
  };
}
function resetUserCache(value) {
  const id = sourceUserId(value); initialDataLoadPromises.delete(id); retireUserComputeSource(id); return replaceUserCache(id, emptySourceCache());
}
function sourceFolderForUser(value) {
  const id = sourceUserId(value);
  return getUserSourceFolder(id, id === 'moderator' ? config.sourceFolder || null : null);
}
function refreshPerformanceProfile(value, requestedTargets, sourcePolicy = {}) {
  const id=sourceUserId(value);
  const targets=[...new Set((Array.isArray(requestedTargets)&&requestedTargets.length?requestedTargets:['cp','orders','backlog','lfl','priceanalysis'])
    .map(item=>String(item||'').toLowerCase()).filter(Boolean))].sort();
  let items=[];
  try{items=userPreferences.applyHorizonOverrides(loadModelConnections().items,id,targets,userAccess.roleWorkspaceEntries(value));}
  catch(error){logRuntimeFailure('refreshPerformanceProfile:horizon',error);}
  const horizons=[];
  for(const item of Array.isArray(items)?items:[]){
    const scopes=Array.isArray(item&&item.scopes)&&item.scopes.length?item.scopes:[{targets:item&&item.targets||[],horizon:item&&item.horizon||{}}];
    for(const scope of scopes){
      if(scope&&scope.enabled===false)continue;
      const scopeTargets=(Array.isArray(scope&&scope.targets)?scope.targets:[]).map(target=>String(target||'').toLowerCase())
        .filter(target=>targets.includes(target)).sort();
      if(scopeTargets.length)horizons.push({targets:scopeTargets,horizon:scope&&scope.horizon&&typeof scope.horizon==='object'?scope.horizon:{}});
    }
  }
  const runtime=cacheForUser(id),rowCounts={};
  for(const target of targets){
    if(target==='lfl')rowCounts[target]=Array.isArray(runtime.lflRows)?runtime.lflRows.length:0;
    else if(runtime.asasOrdersByTarget&&Array.isArray(runtime.asasOrdersByTarget[target]))rowCounts[target]=runtime.asasOrdersByTarget[target].length;
    else rowCounts[target]=Array.isArray(runtime.asasOrders)?runtime.asasOrders.length:0;
  }
  return refreshPerformance.buildProfile({targets,horizons,rowCounts,sourceModes:{
    asas:sourcePolicy.asasMode||'',antrepo:sourcePolicy.antrepoMode||'',lfl:sourcePolicy.lflMode||'',
  }});
}
function sourceFilterReadiness(targets = null,value='moderator') {
  const overrides = loadOverrides();
  if(overrides.asasSourceMode!=='database')return inspectSourceFilterReadiness([],targets,{asasSourceMode:'excel'});
  const items=userPreferences.applyHorizonOverrides(loadModelConnections().items,sourceUserId(value),targets,userAccess.roleWorkspaceEntries(value));
  return inspectSourceFilterReadiness(items, targets, {
    asasSourceMode: overrides.asasSourceMode === 'database' ? 'database' : 'excel',
  });
}
function sourceFilterRequiredError(targets = null,value='moderator') {
  const status = sourceFilterReadiness(targets,value);
  if (status.ready) return null;
  const error = new Error(sourceFilterReadinessMessage(status, 'tr'));
  error.code = 'SOURCE_FILTER_REQUIRED';
  error.statusCode = 400;
  error.filterStatus = status;
  return error;
}
function assertSourceFilters(targets = null,value='moderator') {
  const error = sourceFilterRequiredError(targets,value);
  if (error) throw error;
  return sourceFilterReadiness(targets,value);
}
function effectiveOverridesForUser(value, sharedOverrides = null, sourceModeOverride = '') {
  const runtime = cacheForUser(value), shared = sharedOverrides || loadOverrides();
  const source = runtime.cpupdateOverrides && typeof runtime.cpupdateOverrides === 'object'
    ? runtime.cpupdateOverrides : { submap: {}, suppfobmap: {}, suppfobmetamap: {} };
  const sourceMode = String(sourceModeOverride || shared.antrepoSourceMode || '').trim().toLowerCase();
  const antrepoMatchConfig = sourceMode === 'dashboard'
    ? dashboardAntrepoMatchRule()
    : shared.antrepoMatchConfig;
  // Source CP-update values belong to the selected user's workspace. Shared/manual
  // edits remain authoritative when both stores contain the same order code.
  return {
    ...shared,
    antrepoMatchConfig,
    submap: { ...(source.submap || {}), ...(shared.submap || {}) },
    suppfobmap: { ...(source.suppfobmap || {}), ...(shared.suppfobmap || {}) },
    suppfobmetamap: { ...(source.suppfobmetamap || {}), ...(shared.suppfobmetamap || {}) },
  };
}
function hydrateSnapshotPayload(value, snapshot, options = {}) {
  const id = sourceUserId(value);
  if (!snapshot) return null;
  const current = cacheForUser(id);
  const shared = options.shared === true;
  const hydratedLflRows = Array.isArray(snapshot.lflRows) ? snapshot.lflRows : [];
  const hydratedLflMeta = withFabricDimensions(snapshot.lflMeta || { rowCount: 0, warnings: [], dimensions: {} }, hydratedLflRows);
  const hydratedOrdersByTarget = snapshot.asasOrdersByTarget && typeof snapshot.asasOrdersByTarget === 'object'
    ? Object.fromEntries(Object.entries(snapshot.asasOrdersByTarget).map(([target, rows]) => [target, Array.isArray(rows) ? rows : []]))
    : null;
  const snapshotSources = { ...(snapshot.sources || {}) };
  delete snapshotSources.fabric;
  const next = replaceUserCache(id, {
    loadedAt: snapshot.loadedAt || snapshot.savedAt || new Date().toISOString(),
    sources: snapshotSources,
    asasOrders: Array.isArray(snapshot.asasOrders) ? snapshot.asasOrders : [],
    asasOrdersByTarget: hydratedOrdersByTarget,
    antrepoMap: snapshot.antrepoMap || {},
    antrepoMapByTarget: snapshot.antrepoMapByTarget || null,
    antrepoHeaderInfo: snapshot.antrepoHeaderInfo || null,
    fabricHeaderInfo: snapshot.fabricHeaderInfo || null,
    // Doğrulama okuma ucunda (isHierarchy) yapılır; hidrasyon modül bağımlılığı taşımaz.
    merchHierarchy: snapshot.merchHierarchy && typeof snapshot.merchHierarchy === 'object' ? snapshot.merchHierarchy : null,
    lflRows: hydratedLflRows,
    lflMeta: hydratedLflMeta,
    lflLoadedAt: collectionLflSourceVersion(snapshot) || new Date().toISOString(),
    // Buyer açılışında Moderatör model snapshot'ı yalnız ham kaynak verisi için
    // kullanılabilir. Kullanıcıya özel CP-update override'ları başka profilden
    // kopyalanmaz.
    cpupdateInfo: shared ? null : (snapshot.cpupdateInfo || null),
    cpupdateOverrides: shared
      ? (current.cpupdateOverrides || { submap: {}, suppfobmap: {}, suppfobmetamap: {} })
      : (snapshot.cpupdateOverrides || { submap: {}, suppfobmap: {}, suppfobmetamap: {} }),
    refreshWarnings: Array.isArray(snapshot.refreshWarnings) ? snapshot.refreshWarnings : [],
    refreshWarningDetails: Array.isArray(snapshot.refreshWarningDetails) ? snapshot.refreshWarningDetails : [],
    excelRefresh: null,
    modelRefresh: snapshot.modelRefresh || null,
    lastRefreshResult: snapshot.lastRefreshResult || null,
  });
  userAccess.syncProfiles(next.asasOrders, { authoritative: id === 'moderator' });
  return next;
}

function hydrateModelSnapshot(value) {
  const id = sourceUserId(value);
  return hydrateSnapshotPayload(id, loadModelSnapshot(id));
}
/* Açılış/ilk veri yüklemesi snapshot'ı KOOPERATİF okur: JSON parse, v3 çözme,
   checksum ve tarih dönüşümü ~8 ms dilimlerle setImmediate'e döner (hesap
   servisiyle aynı yardımcı). Sahada 321 MiB'lık snapshot tek blokta çözülürken
   olay döngüsü 7-22 sn duruyor, /api/status ve giriş istekleri bekliyordu.
   Yükleme süresince araya giren reset/yenileme/başka hydrate önbelleği
   değiştirdiyse eski yükleme sonucu YAZILMAZ: güncel önbellek döner. */
const yieldSnapshotLoad = () => new Promise(resolve => setImmediate(resolve));
async function hydrateModelSnapshotAsync(value) {
  const id = sourceUserId(value), generation = sourceCaches.get(id);
  const snapshot = await loadModelSnapshotAsync(id, { yieldControl:yieldSnapshotLoad });
  if (sourceCaches.get(id) !== generation) return cacheForUser(id);
  return hydrateSnapshotPayload(id, snapshot);
}


async function saveRuntimeModelSnapshot(id, runtime) {
  if (!runtime || !runtime.loadedAt) return null;
  const payload = {
    loadedAt: runtime.loadedAt,
    sources: runtime.sources || null,
    asasOrders: runtime.asasOrders || [],
    asasOrdersByTarget: runtime.asasOrdersByTarget || null,
    antrepoMap: runtime.antrepoMap || {},
    antrepoMapByTarget: runtime.antrepoMapByTarget || null,
    antrepoHeaderInfo: runtime.antrepoHeaderInfo || null,
    fabricHeaderInfo: runtime.fabricHeaderInfo || null,
    merchHierarchy: runtime.merchHierarchy || null,
    lflRows: runtime.lflRows || [],
    lflMeta: runtime.lflMeta || null,
    lflLoadedAt: runtime.lflLoadedAt || null,
    cpupdateInfo: runtime.cpupdateInfo || null,
    cpupdateOverrides: runtime.cpupdateOverrides || null,
    refreshWarnings: runtime.refreshWarnings || [],
    refreshWarningDetails: runtime.refreshWarningDetails || [],
    modelRefresh: runtime.modelRefresh || null,
    lastRefreshResult: runtime.lastRefreshResult || null,
  };
  const operation = (async () => {
    const metrics = await saveModelSnapshotAsync(id, payload);
    const descriptor = await serverCompute().seedSource({ownerId:id,generation:crypto.randomBytes(24).toString('hex'),source:payload,
      uncompressedBytes:await computeSnapshotByteEstimate(id,metrics),publish:false});
    Object.defineProperty(runtime,'_computeSourceDescriptor',{value:descriptor,enumerable:false,configurable:true});
    if(cacheForUser(id)===runtime){await serverCompute().publishSource(descriptor);rememberComputeSource(id,runtime,descriptor);}
    return metrics;
  })();
  Object.defineProperty(runtime,'_computeSourcePreparing',{value:operation,enumerable:false,configurable:true});
  try{return await operation;}
  finally{if(runtime._computeSourcePreparing===operation)delete runtime._computeSourcePreparing;}
}

async function loadInitialDataAndLfl(value){
  const id = sourceUserId(value);
  // Model snapshot'ı kişiselleştirilmiş sorgu sonucudur: Horizon ve veri kapsamı
  // içerebilir. Bu nedenle başka kullanıcının (eski fallback'te Moderatörün)
  // snapshot'ı başlangıç verisi olarak kullanılamaz. Ortak ham metadata cache'i
  // ayrı kalır; sonuç dataset'i daima gerçek user ID ile izole edilir.
  const snapshot = await hydrateModelSnapshotAsync(id);
  if(snapshot)return snapshot;
  // Uygulama açılışı hiçbir zaman ASAS veri modelini otomatik sorgulamaz. Snapshot
  // yoksa boş ama kullanılabilir ekran hemen açılır; Antrepo Excel ise ilk ASAS
  // yenilemesinde aynı üçlü anahtarla bağlanır.
  return replaceUserCache(id, {
    ...emptySourceCache(),
    loadedAt: null,
    sources: { asas: null, antrepo: null, lfl: null },
    asasOrders: [],
    lflRows: [],
    lflMeta: { rowCount: 0, warnings: [], dimensions: {} },
    refreshWarnings: [],
    refreshWarningDetails: [],
  });
}
async function ensureDataLoaded(value){
  const id = sourceUserId(value), runtime = cacheForUser(id);
  if(runtime.loadedAt && Array.isArray(runtime.asasOrders) && runtime.lflLoadedAt) return runtime;
  if(!initialDataLoadPromises.has(id)) {
    // Yalnız kendi kaydını siler: reset sonrası başlayan yeni yüklemenin sözü
    // eski yüklemenin finally'siyle düşerse üçüncü çağıran ikinci kez yükler.
    const pending = loadInitialDataAndLfl(id).finally(()=>{ if(initialDataLoadPromises.get(id)===pending) initialDataLoadPromises.delete(id); });
    initialDataLoadPromises.set(id, pending);
  }
  return initialDataLoadPromises.get(id);
}

/* Backlog uçları soğuk açılışta veriyi doğrudan Excel'den yeniden ayrıştırıyordu.
   Bu, aynı içeriği yeni bir loadedAt ile yüklüyor; model anlık görüntüsüyle ve
   hazır sayfa önbelleğiyle eşleşme bozuluyor, sonraki her açılışta CP/Siparişler/
   Genel Bakış önbelleği ıskalayıp sunucuda yeniden üretiliyordu. Önce diğer
   uçlarla aynı anlık görüntü yolu kullanılır; anlık görüntü yoksa eski Excel
   okuması aynen korunur. */
async function ensureBacklogRuntime(id){
  const runtime=await ensureDataLoaded(id);
  if(runtime&&runtime.loadedAt&&Array.isArray(runtime.asasOrders))return runtime;
  return loadFromDisk(id,false);
}

// KUR.xlsx seçili kaynak klasöründen içe alınır; normalleştirilmiş sonuç ortak
// FX store'a yazılır. Diğer cihazların fiziksel Excel dosyasına erişmesi gerekmez.
let folderFxSyncStatus = null;
async function syncFxFromKurWorkbook(value, force = false, explicit = null) {
  const { decideFolderKurApply, mergeFolderKur } = require('./lib/fxWorkbook');
  const id = sourceUserId(value), appRoot = path.join(__dirname, '..');
  const sourceFolder = sourceFolderForUser(id);
  let current = loadFx();
  const remember = (candidate, reason) => {
    folderFxSyncStatus = { file: candidate.file || 'KUR.xlsx', modifiedAt: candidate.modifiedAt || null,
      reportMonth: candidate.reportMonth || null, fingerprint: candidate.fingerprint || null, reason };
  };
  try {
    // FX ayrı Excel worker'da kalır: ortak compute havuzu 5 sn'den uzun
    // projeksiyonlarla doluyken 5000 ms bütçe kuyrukta doluyor, geçerli KUR eski
    // revizyonda kalıyordu (Faz 5 B1 FX tanısı, clbiez/Buyer-Log-Desktop#893).
    const parsed = await runExcelTask('loadFxWorkbookFromDirectories', {
      directories: [sourceFolder, ...(id === 'moderator' ? [appRoot] : [])].filter(Boolean),
      current, force,
    }, { timeoutMs: 5000, serializationKey: 'shared-fx' });
    if (explicit && (!parsed.found || !parsed.fingerprint || parsed.fingerprint !== explicit.fingerprint)) {
      throw Object.assign(new Error('SOURCE_KUR_CHANGED'), { statusCode: 409, code: 'SOURCE_KUR_CHANGED' });
    }
    if (!parsed.found) { folderFxSyncStatus = null; return parsed; }
    if (!parsed.updated && parsed.reason !== 'parse-failed') { folderFxSyncStatus = null; return parsed; }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let decision = decideFolderKurApply(current, parsed);
      const reason = decision.reason || 'apply';
      if (explicit && ['older-report', 'current-newer'].includes(reason)) decision = { apply: true };
      if (!decision.apply) { remember(parsed, reason); return { ...parsed, updated: false, reason }; }
      try {
        const saved = saveFx(mergeFolderKur(current, parsed), explicit ? explicit.expectedRevision : current._revision);
        folderFxSyncStatus = null;
        publishSharedMasterChange('fx', typeof value === 'object' ? value : null);
        return { found: true, updated: true, file: parsed.file, stats: parsed.stats, reason, data: saved };
      } catch (err) {
        if (err.code !== 'REVISION_CONFLICT' || attempt || explicit) throw err;
        current = loadFx();
      }
    }
  } catch (err) {
    // Ayrıştırma hatasını worker sonuç olarak döndürür. Kuyruğa kabul edilmeyen
    // veya tamamlanamayan iş dosyanın bozuk olduğunu göstermez; kimlik kaydetme.
    const reason = err.code === 'EXCEL_WORKER_BUSY' ? 'worker-busy' : 'sync-failed';
    if (err.code !== 'REVISION_CONFLICT') remember({}, reason);
    if (explicit || err.code === 'REVISION_CONFLICT') throw err;
    if (reason !== 'worker-busy') logRuntimeFailure('fxWorkbookRead', err);
    return { found: false, updated: false, reason };
  }
}

// Date nesneleri JSON.stringify sırasında UTC'ye çevrildiğinde Türkiye gibi UTC+ saat
// dilimlerinde 19.10.2026 yerel gece yarısı 18.10.2026T21:00:00Z olarak gider. Arayüz
// bu değerin başındaki günü okuyunca tarih bir gün geri görünür. API'de tarih-saat değil,
// yalnızca takvim tarihi taşıdığımız alanları YYYY-MM-DD olarak seri hale getiriyoruz.
function dateOnlyISO(d) {
  if (!(d instanceof Date) || isNaN(d)) return null;
  const localMidnight = d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0;
  const utcMidnight = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0;
  const y = utcMidnight && !localMidnight ? d.getUTCFullYear() : d.getFullYear();
  const m = (utcMidnight && !localMidnight ? d.getUTCMonth() : d.getMonth()) + 1;
  const day = utcMidnight && !localMidnight ? d.getUTCDate() : d.getDate();
  const p = n => String(n).padStart(2, '0');
  return `${y}-${p(m)}-${p(day)}`;
}
// Yanit govdesi eskiden IKI kez dolasiliyordu: once jsonDateSafe tum agaci klonluyor
// (10.000 satir x ~45 alan icin satir basina yeni nesne), sonra res.json ayni agaci
// JSON.stringify ile bir kez daha geziyordu. Asagidaki yol tek gecistir ve ara klon
// olusturmaz; Date alanlari yerel YYYY-MM-DD yazilir. Anahtar basina replacer
// cagrisi da yoktur (lib/json-dates, ~2,2x hizli; cikti birebir ayni).
function sendDateSafeJson(res, value) {
  const body = stringifyWithDates(value, dateOnlyISO);
  res.type('application/json');
  return res.send(body === undefined ? 'null' : body);
}

function assertAntrepoMatchDidNotCollapse(orders, antrepoMap, matchRule, label='Antrepo') {
  const rows = Array.isArray(orders) ? orders : [];
  const meta = parseLib.antrepoParseMeta(antrepoMap) || {};
  if (!rows.length || !(Number(meta.matchableRows) > 0)) return null;
  const audit = parseLib.auditAntrepoMatching(rows, antrepoMap, matchRule);
  if (Number(audit?.totals?.matched) > 0) return audit;
  const first = audit && audit.conditions && audit.conditions[0];
  const firstStats = first && audit.fields ? audit.fields[first.id] : null;
  // Aynı Sipariş Kodları iki tarafta mevcut olmasına rağmen tam üçlü eşleşme sıfıra
  // düştüyse yeni veriyi sessizce CP/Orders'a uygulamak tüm siparişleri yanlışlıkla
  // üretimde/boş gösterebilir. Fail-closed: mevcut başarılı snapshot korunur.
  if (firstStats && Number(firstStats.shared) > 0) {
    const mismatch = (audit.samples || []).slice(0, 3).map(sample => `${sample.anchor}: ${sample.mismatch.join(', ')}`).join(' | ');
    const error = new Error(`${label} yenilemesinde ASAS–ANTREPO tam eşleşmesi 0'a düştü. Aynı Sipariş Kodları mevcut ancak Model Adı/Ürün Adı + Renk Kod koşulları eşleşmiyor.${mismatch ? ` Örnek: ${mismatch}` : ''}`);
    error.statusCode = 422;
    error.code = 'ANTREPO_MATCH_COLLAPSED';
    error.details = audit;
    throw error;
  }
  return audit;
}
function jsonDateSafe(value) {
  if (value instanceof Date) return dateOnlyISO(value);
  if (Array.isArray(value)) return value.map(jsonDateSafe);
  if (value && typeof value === 'object') {
    const out = {};
    Object.entries(value).forEach(([k, v]) => { out[k] = jsonDateSafe(v); });
    return out;
  }
  return value;
}

// Ana yükleme mantığı: klasörden en güncel ASAS/Antrepo/Sub-Mfr dosyalarını bulur,
// istenirse önce GERÇEK Excel ile açıp pivot tabloları/veri bağlantılarını yeniler
// (withExcelRefresh=true -> "Yenile" butonu bunu tetikler), sonra hepsini parse eder.
// Sub-Mfr dosyasındaki submap/suppfobmap bilgisi kalıcı overrides'a yazılır.
async function loadFromDisk(value, withExcelRefresh) {
  const id = sourceUserId(value), runtime = cacheForUser(id), sourceFolder = sourceFolderForUser(id);
  if (!sourceFolder) {
    const error = new Error('Henüz bir kaynak klasör seçilmedi. Üstteki "📁 Kaynak Klasörü Seç" butonuna bas.');
    error.statusCode = 400; error.code = 'SOURCE_FOLDER_MISSING'; throw error;
  }
  const found = findLatestSourceFiles(sourceFolder);
  if (!found.asas) {
    const error = new Error(`Klasörde "asas*.xlsx" adlandırmasına uyan bir dosya bulunamadı: ${sourceFolder}`);
    error.statusCode = 404; error.code = 'ASAS_SOURCE_NOT_FOUND'; throw error;
  }

  // Excel COM / Power Query yenilemesi kaynak dosyayı güncelleyen yardımcı aşamadır.
  // Bir kullanıcının işlemi yalnız kendi seçili klasöründeki dosyalara uygulanır.
  const excelRefresh = await refreshSourceWorkbooks(found, {
    enabled: Boolean(withExcelRefresh && config.refreshWithExcel && platform.canRefreshExcel()),
    configuredTimeoutMs: config.excelRefreshTimeoutMs,
  });
  if (withExcelRefresh && found.antrepo) {
    const antrepoRefresh = (excelRefresh.files || []).find(item => item && item.source === 'ANTREPO');
    if (!excelRefresh.enabled || !antrepoRefresh || antrepoRefresh.ok !== true) {
      const reason = antrepoRefresh && antrepoRefresh.error ? ` ${antrepoRefresh.error}` : '';
      const error = new Error(`Antrepo Excel pivot tabloları yenilenemedi. Güncel pivot verisi doğrulanmadan dosya okunmadı.${reason}`);
      error.statusCode = 500; error.code = 'ANTREPO_EXCEL_REFRESH_REQUIRED'; throw error;
    }
  }

  let parsedSources;
  try {
    parsedSources = await runExcelTask('loadSources', {
      asasPath: found.asas.full,
      antrepoPath: found.antrepo ? found.antrepo.full : null,
      cpupdatePath: found.cpupdate ? found.cpupdate.full : null,
      matchRule: effectiveOverridesForUser(id).antrepoMatchConfig,
    }, { timeoutMs: computeParseTimeoutMs(found, config.excelRefreshTimeoutMs), serializationKey: `source:${id}` });
  } catch (err) {
    err.code = err.code || 'SOURCE_PARSE_FAILED';
    err.publicMessage = 'ASAS veya Antrepo Excel dosyası okunamadı. Dosyanın bozuk olmadığını, başka bir program tarafından kilitlenmediğini ve beklenen sütunları içerdiğini kontrol edin.';
    throw err;
  }
  const parsedAsas = parsedSources.parsedAsas;
  if (!parsedAsas) throw new Error('ASAS dosyasında "Sipariş Kod" sütunu bulunamadı.');
  const antrepoMap = parsedSources.antrepoMap || {};
  const antrepoHeaderInfo = parseLib.antrepoParseMeta(antrepoMap);
  if (found.antrepo) assertAntrepoMatchDidNotCollapse(parsedAsas.orders, antrepoMap, effectiveOverridesForUser(id).antrepoMatchConfig, 'Antrepo Excel');

  // Excel fallback akışında da LFL, ayrı kumaş/LFL kaynağından değil aynı ana
  // ASAS çalışma kitabından üretilir. ASAS LFL alanlarını içermiyorsa son başarılı
  // LFL snapshot'ı korunur ve kullanıcıya açık uyarı verilir.
  const parsedLfl = parsedSources.parsedLfl && Array.isArray(parsedSources.parsedLfl.rows)
    ? parsedSources.parsedLfl
    : null;
  const preservedLfl = {
    rows: parsedLfl ? parsedLfl.rows : runtime.lflRows,
    meta: parsedLfl ? withFabricDimensions(parsedLfl.meta, parsedLfl.rows) : runtime.lflMeta,
    loadedAt: parsedLfl ? new Date().toISOString() : runtime.lflLoadedAt,
    source: parsedLfl ? found.asas.name : (runtime.sources && runtime.sources.lfl || null),
  };

  let cpupdateInfo = null;
  let cpupdateOverrides = { submap: {}, suppfobmap: {}, suppfobmetamap: {} };
  if (found.cpupdate && parsedSources.cpupdate) {
    const result = parsedSources.cpupdate;
    cpupdateOverrides = {
      submap: { ...(result.submap || {}) },
      suppfobmap: { ...(result.suppfobmap || {}) },
      suppfobmetamap: Object.fromEntries(Object.keys(result.suppfobmap || {}).map(key => [key, { source: 'manual', origin: 'cpupdate' }])),
    };
    cpupdateInfo = { file: found.cpupdate.name, subCount: result.sub, fobCount: result.fob };
  }

  const excelQuantityInfo = found.antrepo
    ? antrepoQuantityWarningInfo(found.antrepo.name, antrepoHeaderInfo || {})
    : { warnings: [], details: [] };
  const next = replaceUserCache(id, {
    loadedAt: new Date().toISOString(),
    sources: {
      asas: found.asas.name,
      antrepo: found.antrepo ? found.antrepo.name : null,
      cpupdate: found.cpupdate ? found.cpupdate.name : null,
      lfl: preservedLfl.source,
    },
    asasOrders: parsedAsas.orders,
    asasOrdersByTarget: { cp: parsedAsas.orders, orders: parsedAsas.orders, backlog: parsedAsas.orders, priceanalysis: parsedAsas.orders },
    antrepoMap,
    antrepoMapByTarget: { cp: antrepoMap, orders: antrepoMap, backlog: antrepoMap },
    antrepoHeaderInfo,
    lflRows: preservedLfl.rows,
    lflMeta: preservedLfl.meta,
    lflLoadedAt: preservedLfl.loadedAt,
    cpupdateInfo,
    cpupdateOverrides,
    fabricHeaderInfo: parsedAsas.fabricHeaderInfo || null,
    merchHierarchy: merchHierarchy.merge(runtime.merchHierarchy, parsedAsas.merchHierarchy),
    refreshWarnings: [
      ...(excelRefresh.warnings || []),
      ...excelQuantityInfo.warnings,
      ...(!parsedLfl && parsedSources.lflError
        ? [`LFL aynı ASAS kaynağından üretilemedi; son başarılı LFL verisi korundu: ${parsedSources.lflError}`]
        : []),
    ],
    refreshWarningDetails: [
      ...excelQuantityInfo.details,
      ...(parsedAsas.fabricHeaderInfo && Array.isArray(parsedAsas.fabricHeaderInfo.warningDetails)
        ? parsedAsas.fabricHeaderInfo.warningDetails : []),
    ],
    excelRefresh,
  });
  // Yalnız Moderatörün ASAS kaynağı kullanıcı profilleri, otomatik kapsamlar ve
  // sipariş sahipliği için yetkili kaynaktır. Buyer klasörleri bu güvenlik verisini değiştiremez.
  userAccess.syncProfiles(next.asasOrders, { authoritative: id === 'moderator' });
  return next;
}

// Antrepo Excel yalnız gerçek Excel içinde pivot/veri bağlantıları yenilendikten
// sonra okunabilir. Stale pivot verisini sessizce kullanmak backlog/CP sonuçlarını
// yanlışlaştırdığı için refresh hatasında fail-closed davranırız.
async function refreshAntrepoExcelBeforeRead(file) {
  if (!file || !file.full) {
    const error = new Error('Antrepo Excel dosyası bulunamadı.');
    error.statusCode = 404; error.code = 'ANTREPO_SOURCE_NOT_FOUND'; throw error;
  }
  if (!platform.canRefreshExcel()) {
    const error = new Error('Antrepo Excel pivot tabloları yenilenmeden veri okunamaz. Bu işlem Windows ve Microsoft Excel gerektirir.');
    error.statusCode = 501; error.code = 'ANTREPO_EXCEL_REFRESH_UNSUPPORTED'; throw error;
  }
  const timeoutMs = computeRefreshTimeoutMs(file.full, config.excelRefreshTimeoutMs);
  try {
    const output = await refreshExcelFile(file.full, timeoutMs);
    return { ok: true, source: 'ANTREPO', name: file.name, timeoutMs, output: String(output || '') };
  } catch (err) {
    const error = new Error(`Antrepo Excel pivot tabloları yenilenemedi (${file.name}). Güncel pivot verisi doğrulanmadan dosya okunmadı. ${err && err.message ? err.message : ''}`.trim());
    error.statusCode = Number(err && err.statusCode) || 500;
    error.code = (err && err.code) || 'ANTREPO_EXCEL_REFRESH_FAILED';
    error.cause = err;
    throw error;
  }
}

// Excel worker parse görevleri için zaman aşımı: küçük dosyalarda en az 5 dk,
// büyük dosyalarda dosya boyutuna göre uzar, en çok 20 dk'da sınırlanır.
const EXCEL_PARSE_TIMEOUT_MIN_MS = 300000;
const EXCEL_PARSE_TIMEOUT_MAX_MS = 20 * 60 * 1000;
const EXCEL_PARSE_TIMEOUT_MS_PER_MB = 3500;
function excelParseTimeoutMs(fileSizeBytes) {
  const perSize = EXCEL_PARSE_TIMEOUT_MIN_MS + Math.ceil(fileSizeBytes / (1024 * 1024)) * EXCEL_PARSE_TIMEOUT_MS_PER_MB;
  return Math.max(EXCEL_PARSE_TIMEOUT_MIN_MS, Math.min(EXCEL_PARSE_TIMEOUT_MAX_MS, perSize));
}

// Antrepo ana kaynağı varsayılan olarak kullanıcının kaynak klasöründeki en
// güncel Antrepo Excel dosyasıdır. Database seçeneği yalnız kullanıcı özellikle
// etkinleştirdiğinde Data Model Connection içindeki IAS bağlantısını çalıştırır.
async function loadAntrepoFromExcel(value, matchRule = null, options = {}) {
  const id = sourceUserId(value), sourceFolder = sourceFolderForUser(id);
  if (!sourceFolder) {
    const error = new Error('Antrepo kaynağı Excel olarak seçili ancak henüz bir kaynak klasör seçilmedi. Kaynak Veri alanından klasör seçin veya Antrepo Excel yükleyin.');
    error.statusCode = 400; error.code = 'ANTREPO_SOURCE_FOLDER_MISSING'; throw error;
  }
  const found = findLatestSourceFiles(sourceFolder);
  if (!found.antrepo) {
    const error = new Error(`Antrepo kaynağı Excel olarak seçili ancak klasörde "antrepo*.xlsx" dosyası bulunamadı: ${sourceFolder}`);
    error.statusCode = 404; error.code = 'ANTREPO_SOURCE_NOT_FOUND'; throw error;
  }
  // Pivot yenileme (gerçek Excel/COM) başarısız olursa Refresh'i tamamen
  // engellemek yerine dosyanın son kaydedilmiş haliyle devam ederiz; kullanıcı
  // "sunucudan güncellenmedi" uyarısıyla açıkça bilgilendirilir.
  let refreshResult = null;
  let refreshFailureWarning = null;
  if (options && options.refreshBeforeRead === true) {
    if (typeof options.onRefreshStart === 'function') options.onRefreshStart();
    try {
      refreshResult = await runRefreshTelemetry(options.telemetry, 'ANTREPO Excel', 'pivot-refresh', 'wait', () => refreshAntrepoExcelBeforeRead(found.antrepo));
    } catch (err) {
      refreshResult = { ok: false, source: 'ANTREPO', name: found.antrepo.name, error: (err && (err.publicMessage || err.message)) || String(err) };
      refreshFailureWarning = `Antrepo Excel pivot tabloları yenilenemedi; veri sunucudan güncellenmedi, "${found.antrepo.name}" dosyasının son kaydedilmiş hali kullanıldı. ${refreshResult.error}`;
    }
  }
  const stat = fs.statSync(found.antrepo.full);
  let parsed;
  if (typeof options.onParseStart === 'function') options.onParseStart();
  try {
    parsed = await runRefreshTelemetry(options.telemetry, 'ANTREPO Excel', 'file-parse', 'wait', () => runExcelTask('parseAntrepoFile', {
      fullPath: found.antrepo.full,
      matchRule: matchRule || loadOverrides().antrepoMatchConfig,
    }, { timeoutMs: excelParseTimeoutMs(stat.size), serializationKey: `source:${id}`, signal: options.signal,
      onMetrics: metrics => recordRefreshExcelMetrics(id, 'antrepo', metrics) }));
  } catch (err) {
    err.code = err.code || 'ANTREPO_EXCEL_PARSE_FAILED';
    err.publicMessage = `Antrepo Excel dosyası okunamadı: ${found.antrepo.name}. Dosyanın açık/kilitli olmadığını ve Sipariş Kod, Ürün Ad, Renk Kod sütunlarını içerdiğini kontrol edin.`;
    throw err;
  }
  const map = parsed && parsed.map && typeof parsed.map === 'object' ? parsed.map : {};
  const meta = parsed && parsed.meta ? parsed.meta : parseLib.antrepoParseMeta(map);
  // Worker structured-clone işlemi non-enumerable parser meta alanını taşımaz.
  // Doğrulama aynı satır sayılarını kullanabilsin diye meta bilgisini haritaya
  // yeniden iliştiririz; bu alan API/Excel verisine enumerable olarak sızmaz.
  if (meta && map && typeof map === 'object') {
    Object.defineProperty(map, '__antrepoMeta', { value: meta, enumerable: false, configurable: true });
  }
  if (meta && meta.ok === false) {
    const error = new Error(meta.reason || 'Antrepo Excel eşleştirme alanları çözülemedi.');
    error.statusCode = 422; error.code = 'ANTREPO_EXCEL_MAPPING_INVALID'; error.details = meta; throw error;
  }
  const integrityWarnings = [
    ...validateAntrepoIntegrity('EXCEL', map, [], matchRule || loadOverrides().antrepoMatchConfig),
    ...(refreshFailureWarning ? [refreshFailureWarning] : []),
  ];
  return { map, meta: meta || null, file: found.antrepo.name, fullPath: found.antrepo.full, integrityWarnings, excelRefresh: refreshResult };
}

/* Eşleşme ölçümünü sunucu günlüğüne yazar. Sayıların yanına HER İKİ TARAFTAN
   birer örnek anahtar da konur: sıfır eşleşmede sorunun "ASAS anahtarı hiç
   üretilemiyor" mu yoksa "iki tarafın anahtar biçimi farklı" mı olduğunu
   ayırt etmenin tek hızlı yolu bu. Anahtarlar sipariş kodu/model/renk
   içerdiği için yalnız iki tanesi ve kırpılmış olarak yazılır. */
function powerBiMatchDiagnostic(stats, samples = {}) {
  const trim = list => (Array.isArray(list) ? list : []).slice(0, 2).map(item => String(item).slice(0, 160));
  try {
    console.info('[POWERBI] POWERBI_MATCH_RATE', {
      ...stats,
      ...(samples.upstream ? { upstream: samples.upstream } : {}),
      iasSampleKeys: trim(samples.ias),
      asasSampleKeys: trim(samples.asas),
    });
  } catch (_) { /* günlük yazımı ana akışı düşürmemeli */ }
}

async function loadAntrepoFromDashboard(value, asasOrders, matchRule = null, options = {}) {
  const id = sourceUserId(value);
  if (typeof options.markPhase === 'function') options.markPhase('dashboard-import');
  const orderCodes = uniqueOrderCodes((Array.isArray(asasOrders) ? asasOrders : []).map(order => order && order.ocode));
  if (!orderCodes.length) return { map: {}, meta: { ok: true, dataRows: 0, columns: [], resolved: {}, missing: [] }, manifest: null, rows: [] };
  const checkpointStore = createDashboardCheckpointStore({ root: path.join(LOCAL_DATA_ROOT, 'dashboard-refresh'), userId: id });
  const savedCheckpoint = checkpointStore.load();
  const savedCodes = savedCheckpoint && Array.isArray(savedCheckpoint.allOrderCodes) ? uniqueOrderCodes(savedCheckpoint.allOrderCodes) : [];
  const dashboardOrderIdentity = code => String(code == null ? '' : code).trim().toLocaleUpperCase('tr-TR').replace(/[.,\s]/g, '');
  const canResume = savedCheckpoint && savedCheckpoint.source === 'dashboard'
    && savedCodes.length === orderCodes.length
    && savedCodes.every(code => orderCodes.some(current => dashboardOrderIdentity(current) === dashboardOrderIdentity(code)));
  const session = await browserIntegrationManager.ensureDashboardSession(id, { session:options.dashboardSession });
  try {
    const connector = new PowerBiImportDashboardConnector({
      batchSize: Number(config.powerBiDashboardBatchSize) || 250,
      maxRetries: Number(config.powerBiDashboardMaxRetries) || 2,
      backoffMs: Number(config.powerBiDashboardBackoffMs) || 500,
      transport: {
        getSchema: () => session.getSchema(),
        queryBatch: (codes, queryOptions) => session.queryBatch(codes, queryOptions),
      },
    });
    const progress = event => {
      if (typeof options.onProgress === 'function') options.onProgress(event);
      if (typeof options.telemetry === 'function' && event && event.lastBatch) {
        options.telemetry({ type: 'measure', category: 'query', connection: 'Power BI İthalat Dashboard', operation: 'dashboard-batch', timestampMs: Date.now(), durationMs: 0 });
      }
    };
    const result = await connector.refresh({
      orderCodes,
      manifest: canResume ? savedCheckpoint : null,
      refreshId: options.refreshId,
      signal: options.signal,
      onProgress: progress,
      checkpoint: valueToSave => checkpointStore.save(valueToSave),
    });
    if (result.stopped) return { map: {}, meta: { ok: false, stopped: true }, manifest: result.manifest, rows: [] };
    const dashboardRule = dashboardAntrepoMatchRule();
    const normalizedRows = normalizeDashboardRows(result.rows || []);
    const parsed = parseLib.parseAntrepoRows(normalizedRows.map(row => { const { _sourceFields, ...cleanRow } = row; return cleanRow; }), dashboardRule);
    // Dashboard'da bulunamayan veya batch'i kalıcı olarak başarısız olan
    // siparişlerin mevcut IAS bilgisi silinmez; yalnızca SUCCESS gelen
    // siparişler yeni Dashboard satırlarıyla değiştirilir.
    const previousMap = options.previousMap && typeof options.previousMap === 'object' ? options.previousMap : null;
    if (previousMap && result.manifest) {
      let preservedIndex = 0;
      for (const order of Array.isArray(asasOrders) ? asasOrders : []) {
        const rawCode = order && order.ocode != null ? order.ocode : '';
        const identity = String(rawCode).trim().toLocaleUpperCase('tr-TR').replace(/[.,\s]/g, '');
        if (!identity || result.manifest.orderStates[identity] === 'SUCCESS') continue;
        for (const hit of parseLib.findAntrepoHits(previousMap, order, { rule: dashboardRule })) {
          parsed[`__dashboard_preserved_${preservedIndex++}`] = hit;
        }
      }
    }
    const failedCount = Number(result.manifest && result.manifest.failedOrders) || 0;
    const notFoundCount = Number(result.manifest && result.manifest.notFoundOrders) || 0;
    if (failedCount || notFoundCount) {
      result.integrityWarnings = [
        ...(result.integrityWarnings || []),
        `Power BI İthalat Dashboard: ${notFoundCount} sipariş bulunamadı, ${failedCount} sipariş kalıcı olarak başarısız oldu; mevcut IAS verileri korundu.`,
      ];
    }
    const integrityWarnings = [...(result.integrityWarnings || []), ...validateAntrepoIntegrity('DASHBOARD', parsed, asasOrders, dashboardRule)];

    /* EŞLEŞME ORANI ÖLÇÜMÜ.
       Bütünlük kontrolü yalnız IAS tarafının YAPISINI doğrular (sütunlar var mı,
       satır tanesi korundu mu). "Sütunlar yerinde ama hiçbir ASAS siparişi
       eşleşmedi" durumu oradan SESSİZCE geçiyordu: tarama başarılı görünüyor,
       Backlog üretiliyor, ama CP'nin Lojistik alanları (STATUS / Ant. Arrival /
       Del. Type) boş kalıyordu. findAntrepoHits'in zaten var olan diag sayacı
       burada kullanılarak bu sessiz başarısızlık görünür hâle getirilir. */
    const matchDiag = {};
    const orderList = Array.isArray(asasOrders) ? asasOrders : [];
    let matchedOrders = 0;
    for (const order of orderList) {
      if (parseLib.findAntrepoHits(parsed, order, { rule: dashboardRule, diag: matchDiag }).length) matchedOrders += 1;
    }
    if (orderList.length) {
      const percent = Math.round((matchedOrders / orderList.length) * 100);
      powerBiMatchDiagnostic({
        orders: orderList.length, matched: matchedOrders, percent,
        keyMissing: matchDiag.targetIncomplete || 0, noCounterpart: matchDiag.unmatched || 0,
        ambiguous: matchDiag.ambiguous || 0, iasKeys: Object.keys(parsed).length,
      }, {
        ias: Object.values(parsed).map(hit => parseLib.dynamicAntrepoMatchKey(hit, 'ias', dashboardRule)).filter(Boolean),
        asas: orderList.map(order => parseLib.dynamicAntrepoMatchKey(order, 'asas', dashboardRule)).filter(Boolean),
        /* iasKeys=0 iken sorunun NEREDE olduğunu ayırt etmek için akışın
           yukarısındaki sayılar: dashboard hiç satır mı döndürmedi, yoksa
           satırlar geldi de başlık mı çözülemedi? İkisi de bugün sessizce
           geçebiliyor (validateAntrepoIntegrity, satır gelmediyse bilinçli
           olarak uyarı üretmiyor). */
        upstream: {
          manifestSuccess: Number(result.manifest && result.manifest.successfulOrders) || 0,
          manifestNotFound: Number(result.manifest && result.manifest.notFoundOrders) || 0,
          manifestFailed: Number(result.manifest && result.manifest.failedOrders) || 0,
          rawRows: (result.rows || []).length,
          normalizedRows: normalizedRows.length,
          parseOk: parsed.__antrepoMeta ? parsed.__antrepoMeta.ok : null,
          parseDataRows: parsed.__antrepoMeta ? parsed.__antrepoMeta.dataRows : null,
          parseMissing: parsed.__antrepoMeta ? parsed.__antrepoMeta.missing : null,
          firstRowKeys: Object.keys(normalizedRows[0] || {}).filter(name => name !== '_sourceFields').slice(0, 12),
        },
      });
      if (!matchedOrders) integrityWarnings.push(
        `Antrepo (DASHBOARD): ${orderList.length} ASAS siparişinin hiçbiri IAS satırlarıyla eşleşmedi `
        + `(anahtar üretilemeyen: ${matchDiag.targetIncomplete || 0}, karşılığı bulunamayan: ${matchDiag.unmatched || 0}). `
        + 'Lojistik alanları (STATUS, Ant. Arrival, Del. Type) boş kalacak.');
      /* DÜŞÜK EŞLEŞME ORANI UYARI DEĞİLDİR (iş kuralı):
         Dashboard'da görünmeyen siparişler doğaldır — onlar ÜRETİMDEDİR.
         Ayrıca bir siparişin birden çok parsiyeli olabilir; ör. 5000 adedin
         2000'i depoda, 2000'i yolda, kalan 1000 üretimde veya eksik yükleme.
         Bu yüzden "eşleşmeyen" (unmatched) ve "birden fazla eşleşen"
         (ambiguous) sayaçları beklenen durumlardır ve kullanıcıya uyarı
         olarak gösterilmez; yalnız tanılama günlüğünde tutulur.
         SIFIR eşleşme ise hâlâ gerçek bir arıza işaretidir (yukarıda). */
    }
    checkpointStore.clear();
    return { map: parsed, meta: parsed.__antrepoMeta || null, manifest: result.manifest, rows: normalizedRows, integrityWarnings, source: POWER_BI_IMPORT_DASHBOARD_URL };
  } finally {
    await (typeof session.release === 'function' ? session.release() : session.close());
  }
}

// ASAS Excel yalnız gerçek Excel içinde pivot/veri bağlantıları yenilendikten
// sonra okunabilir. Antrepo Excel akışıyla aynı fail-closed mantığı geçerlidir.
async function refreshAsasExcelBeforeRead(file) {
  if (!file || !file.full) {
    const error = new Error('ASAS Excel dosyası bulunamadı.');
    error.statusCode = 404; error.code = 'ASAS_SOURCE_NOT_FOUND'; throw error;
  }
  if (!platform.canRefreshExcel()) {
    const error = new Error('ASAS Excel pivot tabloları yenilenmeden veri okunamaz. Bu işlem Windows ve Microsoft Excel gerektirir.');
    error.statusCode = 501; error.code = 'ASAS_EXCEL_REFRESH_UNSUPPORTED'; throw error;
  }
  const timeoutMs = computeRefreshTimeoutMs(file.full, config.excelRefreshTimeoutMs);
  try {
    const output = await refreshExcelFile(file.full, timeoutMs);
    return { ok: true, source: 'ASAS', name: file.name, timeoutMs, output: String(output || '') };
  } catch (err) {
    const error = new Error(`ASAS Excel pivot tabloları yenilenemedi (${file.name}). Güncel pivot verisi doğrulanmadan dosya okunmadı. ${err && err.message ? err.message : ''}`.trim());
    error.statusCode = Number(err && err.statusCode) || 500;
    error.code = (err && err.code) || 'ASAS_EXCEL_REFRESH_FAILED';
    error.cause = err;
    throw error;
  }
}

// ASAS ana kaynağı varsayılan olarak kullanıcının kaynak klasöründeki en güncel
// ASAS Excel dosyasıdır (Antrepo Excel akışıyla birebir aynı mantık). Aynı
// çalışma kitabındaki LFL sayfası da bu tek okumadan üretilir. Database seçeneği
// yalnız kullanıcı özellikle etkinleştirdiğinde Data Model Connection çalışır.
async function loadAsasFromExcel(value, matchRule = null, options = {}) {
  const id = sourceUserId(value), sourceFolder = sourceFolderForUser(id);
  if (!sourceFolder) {
    const error = new Error('ASAS kaynağı Excel olarak seçili ancak henüz bir kaynak klasör seçilmedi. Kaynak Veri alanından klasör seçin veya ASAS Excel yükleyin.');
    error.statusCode = 400; error.code = 'ASAS_SOURCE_FOLDER_MISSING'; throw error;
  }
  const found = findLatestSourceFiles(sourceFolder);
  if (!found.asas) {
    const error = new Error(`ASAS kaynağı Excel olarak seçili ancak klasörde "asas*.xlsx" dosyası bulunamadı: ${sourceFolder}`);
    error.statusCode = 404; error.code = 'ASAS_SOURCE_NOT_FOUND'; throw error;
  }
  // Pivot yenileme (gerçek Excel/COM) başarısız olursa Refresh'i tamamen
  // engellemek yerine dosyanın son kaydedilmiş haliyle devam ederiz; kullanıcı
  // "sunucudan güncellenmedi" uyarısıyla açıkça bilgilendirilir.
  let refreshResult = null;
  let refreshFailureWarning = null;
  if (options && options.refreshBeforeRead === true) {
    if (typeof options.onRefreshStart === 'function') options.onRefreshStart();
    try {
      refreshResult = await runRefreshTelemetry(options.telemetry, 'ASAS Excel', 'pivot-refresh', 'wait', () => refreshAsasExcelBeforeRead(found.asas));
    } catch (err) {
      refreshResult = { ok: false, source: 'ASAS', name: found.asas.name, error: (err && (err.publicMessage || err.message)) || String(err) };
      refreshFailureWarning = `ASAS Excel pivot tabloları yenilenemedi; veri sunucudan güncellenmedi, "${found.asas.name}" dosyasının son kaydedilmiş hali kullanıldı. ${refreshResult.error}`;
    }
  }
  const stat = fs.statSync(found.asas.full);
  let parsed;
  if (typeof options.onParseStart === 'function') options.onParseStart();
  try {
    parsed = await runRefreshTelemetry(options.telemetry, 'ASAS Excel', 'file-parse', 'wait', () => runExcelTask('parseAsasFile', {
      fullPath: found.asas.full,
      matchRule: matchRule || loadOverrides().antrepoMatchConfig,
    }, { timeoutMs: excelParseTimeoutMs(stat.size), serializationKey: `source:${id}`, signal: options.signal,
      onMetrics: metrics => recordRefreshExcelMetrics(id, 'asas', metrics) }));
  } catch (err) {
    err.code = err.code || 'ASAS_EXCEL_PARSE_FAILED';
    err.publicMessage = `ASAS Excel dosyası okunamadı: ${found.asas.name}. Dosyanın açık/kilitli olmadığını ve Sipariş Kod sütununu içerdiğini kontrol edin.`;
    throw err;
  }
  const parsedAsas = parsed && parsed.parsedAsas;
  if (!parsedAsas || !Array.isArray(parsedAsas.orders)) {
    const error = new Error(`ASAS Excel dosyasında "Sipariş Kod" sütunu bulunamadı: ${found.asas.name}.`);
    error.statusCode = 422; error.code = 'ASAS_EXCEL_MAPPING_INVALID'; throw error;
  }
  const parsedLfl = parsed && parsed.parsedLfl && Array.isArray(parsed.parsedLfl.rows) ? parsed.parsedLfl : null;
  return {
    orders: parsedAsas.orders,
    fabricHeaderInfo: parsedAsas.fabricHeaderInfo || null,
    merchHierarchy: parsedAsas.merchHierarchy || null,
    lflRows: parsedLfl ? parsedLfl.rows : null,
    lflMeta: parsedLfl ? withFabricDimensions(parsedLfl.meta, parsedLfl.rows) : null,
    lflError: (parsed && parsed.lflError) || '',
    file: found.asas.name,
    fullPath: found.asas.full,
    excelRefresh: refreshResult,
    refreshFailureWarning,
  };
}

// Ana Refresh veri kaynağı: ASAS ve LFL Data Model Connection üzerinden gelir.
// Antrepo ise varsayılan Excel / isteğe bağlı Database kaynağından alınır.
function throwIfRefreshSignalAborted(signal) {
  if (!signal || !signal.aborted) return;
  const error = new Error('Yenileme kullanıcı tarafından durduruldu.');
  error.code = 'REFRESH_CANCELLED'; error.statusCode = 409;
  throw error;
}

// Kaydedilmiş bir runtime kopyasını aktif runtime'a uygular. saveRuntimeModelSnapshot
// compute kaynağını yalnız aktif runtime için yayımlar; kopyanın hazırladığı
// (sayılamaz) descriptor burada aktif runtime'a bağlanıp yayımlanır. Aksi halde
// replika bütçede kalır ve worker eski kaynak neslini okur.
async function adoptSavedRuntime(id, runtime, next) {
  Object.assign(runtime, next);
  const descriptor = next && next._computeSourceDescriptor;
  if (descriptor && cacheForUser(id) === runtime) {
    Object.defineProperty(runtime, '_computeSourceDescriptor', { value:descriptor, enumerable:false, configurable:true });
    await serverCompute().publishSource(descriptor);
    rememberComputeSource(id, runtime, descriptor);
  }
  return runtime;
}

/* FOB SONRASI GERÇEKLEŞEN — Buyer Log yenilemesinin üçüncü kaynağı (ASAS, IAS,
   FOB sonrası). Kullanıcının yüklü sipariş kodları için FiyatMaliyetKontrolRapor
   küpü kendi Windows kimliğiyle sorgulanır; sonuç sipariş+renk düzeyinde ayrı
   bir pakete yazılır (lib/postfob-orders-store.js). Paket model snapshot'ına ve
   ekran önbelleğindeki Siparişler satırlarına girmez; okuma anında yalnız FOB
   sonrası sütunu görünürken eklenir (public/postfob-orders-view.js attach).
   Erişim Genel Bakış FOB Sonrası widget'ıyla aynıdır: Genel Bakış alanı +
   OAB.VIEW.
   Küp sorgusu sahada ~90 sn sürüyor (86k sipariş, 58 sorgu): yenileme bunu
   BEKLEMEZ. planPostFobOrders yenileme içinde anlık karar verir; sorgu ASAS/IAS
   yayınlandıktan sonra arka planda çalışır (startPostFobOrdersBackground).
   Küpe ulaşılamazsa önceki başarılı paket korunur; sonuç durum özetine yazılır. */
function postfobOrdersAllowed(profile) {
  return Boolean(profile && typeof profile === 'object' && userAccess.hasArea(profile, 'overview') && userAccess.hasCapability(profile, 'OAB.VIEW'));
}
/* Yenileme içinde, ağ beklemeden: { result, write } (hemen uygulanacak
   paket değişikliği: {action:'remove'} | null) ya da { orderCodes } (arka
   plan sorgusu gerekiyor). */
function planPostFobOrders(staged, { currentUser, requestedTargets } = {}) {
  if (!requestedTargets.includes('orders')) return { result: { state: 'skipped', reason: 'target' }, write: null };
  // Otomasyon/sistem yenilemesinde profil yoksa kişisel küp sorgusu atılmaz; önceki veri kalır.
  if (!currentUser || typeof currentUser !== 'object') return { result: { state: 'skipped', reason: 'profile' }, write: null };
  if (!postfobOrdersAllowed(currentUser)) return { result: { state: 'skipped', reason: 'access' }, write: { action: 'remove' } };
  const orders = staged.asasOrdersByTarget && Array.isArray(staged.asasOrdersByTarget.orders) ? staged.asasOrdersByTarget.orders : (staged.asasOrders || []);
  const orderCodes = [...new Set(orders.map(order => order && order.ocode).filter(code => code != null && String(code).trim()))];
  if (!orderCodes.length) return { result: { state: 'done', lines: 0, orderCount: 0 }, write: { action: 'remove' } };
  return { orderCodes };
}
/* Küp sorgusu + paket. Dönen { status, pack|null }: status durum özetidir
   (postfob-orders-store cleanStatus). İptal (yerine yenisi geçti) fırlatır. */
async function fetchPostFobOrders(id, orderCodes, { signal } = {}) {
  const started = Date.now();
  try {
    const items = loadModelConnections().items;
    const target = postfobReport.resolveConnection(items);
    const schema = await modelQuery.discoverSchema({ server: target.server, catalog: target.catalog });
    const plan = postfobOrders.buildQueries({ liveFields: intakeReport.allowedSchema(schema), orderCodes, horizon: postfobReport.resolveHorizon(items) });
    const fetched = await postfobOrders.fetchLines({
      plan, signal, concurrency: 2,
      runRows: query => modelQuery.runModelRows({ server: target.server, catalog: target.catalog, query: query.query, headerMap: query.headerMap, generated: true, maxRows: query.maxRows, timeoutMs: 180000 }, { signal }),
    });
    const lines = postfobOrders.summarizeLines(fetched.rows);
    const pack = postfobOrders.pack(lines, { orderCount: plan.orderCount, cubeRows: fetched.rows.length, truncated: fetched.truncated, skippedOrders: plan.skippedOrders, missing: plan.missing });
    console.log(`[${new Date().toISOString()}] [POSTFOB] orders refresh lines=${lines.size} cubeRows=${fetched.rows.length} orders=${plan.orderCount} queries=${fetched.queryCount} truncated=${fetched.truncated} ms=${Date.now() - started}`);
    return { status: { state: 'done', lines: lines.size, orderCount: plan.orderCount, truncated: fetched.truncated, fetchedAt: pack.fetchedAt }, pack };
  } catch (error) {
    if ((error && error.code === 'REFRESH_CANCELLED') || (signal && signal.aborted)) { const cancelled = new Error('FOB sonrası arka plan sorgusu yerini yenisine bıraktı.'); cancelled.code = 'REFRESH_CANCELLED'; throw cancelled; }
    // Önceki paket korunur; ekran ne zamanki veriyi gösterdiğini söyler (özet dosyasından, paketi ayrıştırmadan).
    const [prior, priorStatus] = await Promise.all([
      postfobOrdersStore.readCompressed(id).catch(() => null),
      postfobOrdersStore.readStatus(id),
    ]);
    const keptAt = prior ? (priorStatus && (priorStatus.fetchedAt || priorStatus.keptAt)) || null : null;
    const kept = { kept: Boolean(prior), keptAt };
    // Windows dışı (SSPI/PowerShell yok): küp bu makineden sorgulanamaz; uyarı değil, atlama.
    if (error && error.code === 'MODEL_QUERY_UNSUPPORTED') return { status: { state: 'skipped', reason: 'unsupported', ...kept }, pack: null };
    logRuntimeFailure('postfobOrdersRefresh', error);
    return { status: { state: 'error', code: String(error && error.code || 'POSTFOB_ORDERS_FAILED'), ...kept }, pack: null };
  }
}
/* Kullanıcı başına tek arka plan işi. Yeni yenileme bir öncekini iptal eder
   (eski sipariş listesinin paketi yenisinin üzerine yazılmaz). Durum
   bellekte; bitince özet dosyaya yazılır (yeniden başlatmadan sonra okunur). */
const postfobJobs = new Map();
function cancelPostFobOrdersBackground(id) {
  const job = postfobJobs.get(id);
  if (job && job.running) { job.running = false; job.controller.abort(); }
}
function startPostFobOrdersBackground(id, orderCodes) {
  cancelPostFobOrdersBackground(id);
  const job = { jobId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, running: true, startedAt: new Date().toISOString(), controller: new AbortController(), status: null };
  postfobJobs.set(id, job);
  console.log(`[${job.startedAt}] [Post-FOB] [postfob-orders] BACKGROUND START orders=${orderCodes.length}`);
  const started = Date.now();
  job.promise = (async () => {
    let outcome;
    try { outcome = await fetchPostFobOrders(id, orderCodes, { signal: job.controller.signal }); }
    catch (error) { if (error && error.code === 'REFRESH_CANCELLED') return; throw error; }
    if (postfobJobs.get(id) !== job || !job.running) return; // yerine yenisi geçti
    const status = { ...outcome.status, finishedAt: new Date().toISOString() };
    if (outcome.pack) await postfobOrdersStore.write(id, outcome.pack);
    job.status = await postfobOrdersStore.writeStatus(id, status);
    console.log(`[${status.finishedAt}] [Post-FOB] [postfob-orders] BACKGROUND END state=${status.state} duration=${Date.now() - started}ms`);
  })().catch(error => {
    // Paket türetilebilir veridir: yazım hatası ASAS/IAS verisini etkilemez; önceki paket yerinde kalır.
    logRuntimeFailure('postfobOrdersBackground', error);
    if (postfobJobs.get(id) === job) job.status = { state: 'error', code: String(error && error.code || 'POSTFOB_ORDERS_FAILED'), reason: '', lines: 0, orderCount: 0, truncated: false, kept: false, keptAt: null, fetchedAt: null, finishedAt: new Date().toISOString() };
  }).finally(() => { if (postfobJobs.get(id) === job) job.running = false; });
  return job;
}
/* Yenileme yayınlandıktan SONRA: anlık karar uygulanır ya da arka plan işi
   başlar. Önceki arka plan işi her durumda iptal edilir. */
async function applyPostFobOrdersPlan(id, plan) {
  if (!plan) return;
  if (Array.isArray(plan.orderCodes)) { startPostFobOrdersBackground(id, plan.orderCodes); return; }
  if (!plan.write) return;
  cancelPostFobOrdersBackground(id);
  try { if (plan.write.action === 'remove') await postfobOrdersStore.remove(id); }
  catch (error) { logRuntimeFailure('postfobOrdersWrite', error); }
}
/* Ekran durumu: çalışan iş → running; değilse son özet (bellek ya da dosya). */
async function postfobOrdersStatusFor(currentUser) {
  if (!postfobOrdersAllowed(currentUser)) return { state: 'none' };
  const id = sourceUserId(currentUser), job = postfobJobs.get(id);
  if (job && job.running) return { state: 'running', jobId: job.jobId, startedAt: job.startedAt };
  const status = (job && job.status) || await postfobOrdersStore.readStatus(id);
  return status ? { ...status, jobId: job ? job.jobId : '' } : { state: 'none' };
}
/* Okuma yolu: yetkili kullanıcıya YALNIZ kendi paketi (sıkıştırılmış baytlar,
   ayrıştırılmaz). Paket o kullanıcının kendi Windows kimliğiyle küpten alınmıştır;
   içeriği Genel Bakış FOB Sonrası widget'ında aynı yetkiyle zaten görebildiğidir.
   Yetkisiz veya paketi olmayan → null. */
async function postfobOrdersPackFor(currentUser) {
  if (!postfobOrdersAllowed(currentUser)) return null;
  return postfobOrdersStore.readCompressed(sourceUserId(currentUser));
}
async function publishRefreshedRuntime(id, next) {
  const snapshotMetrics = await saveRuntimeModelSnapshot(id, next);
  replaceUserCache(id, next);
  userAccess.syncProfiles(next.asasOrders, { authoritative: id === 'moderator' });
  if(next._computeSourceDescriptor){await serverCompute().publishSource(next._computeSourceDescriptor);rememberComputeSource(id,next,next._computeSourceDescriptor);}
  Object.defineProperty(next, '_refreshPersistenceMetrics', { value:snapshotMetrics || null, enumerable:false, configurable:true });
  return next;
}

async function loadFromModels(value, targets = null, options = {}) {
  const id = sourceUserId(value), runtime = cacheForUser(id);
  /* Bağlı grubun bir üyesi istenirse grubun tamamı yenilenir (tek sorgu);
     gruptan ayrı modüller yalnız istendiğinde. /api/lfl/refresh de buradan geçer. */
  targets = refreshTargetPlan(targets, value).targets;
  const markSourcePhase = typeof options.markPhase === 'function' ? options.markPhase : () => {};
  markSourcePhase('source-setup');
  throwIfRefreshSignalAborted(options.signal);
  const requestedTargets = Array.isArray(targets) && targets.length ? targets : ['cp','orders','backlog','lfl','priceanalysis'];
  assertSourceFilters(requestedTargets,value);
  const store = loadModelConnections();
  const connectionItems=userPreferences.applyHorizonOverrides(store.items,id,requestedTargets,userAccess.roleWorkspaceEntries(value));
  const sourcePolicy=options&&options.sourcePolicy&&typeof options.sourcePolicy==='object'?options.sourcePolicy:{};
  const overrides = loadOverrides();
  const antrepoMode = sourcePolicy.antrepoMode || (['database', 'dashboard'].includes(overrides.antrepoSourceMode) ? overrides.antrepoSourceMode : 'excel');
  const matchRule = antrepoMode === 'dashboard' ? dashboardAntrepoMatchRule() : overrides.antrepoMatchConfig;
  const asasMode = sourcePolicy.asasMode|| (overrides.asasSourceMode === 'database' ? 'database' : 'excel');
  const lflMode = sourcePolicy.lflMode|| (overrides.lflSourceMode === 'database' ? 'database' : 'excel');
  const needsAntrepo = requestedTargets.some(target => target === 'cp' || target === 'orders' || target === 'backlog');
  const needsLfl = requestedTargets.includes('lfl');

  // ASAS Kaynağı Excel seçiliyse Data Model bağlantısı hiç sorgulanmaz; sipariş ve
  // LFL satırları aynı ASAS çalışma kitabından okunup Data Model sonucu gibi
  // hedeflere dağıtılır (Antrepo Excel akışıyla birebir aynı desen). Antrepo
  // eşleştirme denetimi doğru ASAS satırlarını görsün diye bu adım Data Model
  // sorgusundan ÖNCE çalışır.
  // ASAS çalışma kitabı, siparişler VEYA LFL Excel'den besleniyorsa okunur; aynı
  // kitaptan hem sipariş hem LFL satırları çıkar (tek okuma, iki çıktı).
  const needsAsasExcel = asasMode === 'excel' || (lflMode === 'excel' && needsLfl);
  const asasExcel = needsAsasExcel ? await loadAsasFromExcel(id, matchRule, {
    refreshBeforeRead: true,
    telemetry: options.telemetry,
    signal: options.signal,
    onRefreshStart: () => markSourcePhase('asas-excel-refresh'),
    onParseStart: () => markSourcePhase('asas-excel-parse'),
  }) : null;
  const presetAsasOrdersByTarget = {};
  if (asasExcel && asasMode === 'excel') {
    for (const target of requestedTargets) {
      if (target === 'cp' || target === 'orders' || target === 'backlog' || target === 'priceanalysis') presetAsasOrdersByTarget[target] = asasExcel.orders;
    }
  }
  markSourcePhase('database');
  const result = await loadFromModelConnections(connectionItems, {
    targets,
    matchRule,
    includeAntrepo: antrepoMode === 'database' && needsAntrepo,
    includeAsas: asasMode === 'database',
    includeLfl: lflMode === 'database',
    // Kaynak Veri › ASAS Kumaş Bilgileri: kumaş ayrı sorgudan (separate) ya da hiç (off).
    asasFabricMode: overrides.asasFabricMode === 'separate' ? 'separate' : 'off',
    // IASv2'nin kendisi işlenmemiş bir calculated column yüzünden geçici olarak
    // sorgulanamazsa bütün Buyer Log yenilemesini bloke etme. Yalnız daha önce
    // başarıyla yayınlanmış IAS snapshot'ı varsa onu koru; yeni/eksik veri üretme.
    allowStaleAntrepoFallback: antrepoMode === 'database' && needsAntrepo,
    // Başka bir kaynak modundan (Excel/Dashboard) kalmış antrepo verisini
    // "son başarılı IAS" diye yeniden kullanmayız. Fallback yalnız önceki
    // yayın da gerçekten IAS Database kaynağından geldiyse açılır.
    previousAntrepoMapByTarget: runtime.modelRefresh && runtime.modelRefresh.antrepoSourceMode === 'database'
      ? (runtime.antrepoMapByTarget || null) : null,
    previousAntrepoMap: runtime.modelRefresh && runtime.modelRefresh.antrepoSourceMode === 'database'
      ? (runtime.antrepoMap || null) : null,
    previousAntrepoLoadedAt: runtime.modelRefresh && runtime.modelRefresh.antrepoSourceMode === 'database'
      ? (runtime.modelRefresh.antrepoLiveAt || runtime.modelRefresh.at || runtime.loadedAt || null)
      : null,
    presetAsasOrdersByTarget,
    presetLfl: asasExcel && needsLfl && lflMode === 'excel' ? { rows: asasExcel.lflRows, meta: asasExcel.lflMeta } : null,
    signal: options.signal,
    telemetry: options.telemetry,
  });
  throwIfRefreshSignalAborted(options.signal);
  // Database scopes already report the exact Horizon used by their query.
  // Excel-backed targets do not create model runs, so preserve the resolved
  // scope Horizon in the same runtime metadata for restart and page badges.
  const appliedHorizons = result.appliedHorizons && typeof result.appliedHorizons === 'object'
    ? { ...result.appliedHorizons } : {};
  for (const target of requestedTargets) {
    if (Object.prototype.hasOwnProperty.call(appliedHorizons, target)) continue;
    let resolved = null;
    for (const connection of connectionItems) {
      const scopes = Array.isArray(connection.scopes) && connection.scopes.length
        ? connection.scopes : [{ targets: ['cp', 'orders', 'backlog', 'lfl', 'priceanalysis'], horizon: connection.horizon || {} }];
      const scope = scopes.find(item => item && item.enabled !== false
        && Array.isArray(item.targets) && item.targets.includes(target));
      if (scope) { resolved = scope.horizon || {}; break; }
    }
    /* v7.81 — Kişisel ufka geri düşüş KALDIRILDI. Ufuk yalnız Veri
       Yönetimi'ndeki kaynak filtresinden gelir; kaynakta yoksa yoktur. */
    if (resolved != null) appliedHorizons[target] = resolved;
  }
  result.appliedHorizons = appliedHorizons;
  let antrepoHeaderInfo = runtime.antrepoHeaderInfo || null;

  if (asasExcel) {
    result.sources = { ...(result.sources || {}) };
    // Kaynak etiketleri artık her iki mod ayrı ayrı yazılır: ASAS Database + LFL
    // Excel (veya tersi) seçilebildiği için tek bir etiket yanıltıcı olurdu.
    if (asasMode === 'excel') result.sources.asas = `Excel: ${asasExcel.file}`;
    if (needsLfl && lflMode === 'excel') result.sources.lfl = `Excel: ${asasExcel.file}`;
    if (asasMode === 'excel' && asasExcel.fabricHeaderInfo) result.fabricHeaderInfo = asasExcel.fabricHeaderInfo;
    if (asasMode === 'excel' && asasExcel.merchHierarchy) result.merchHierarchy = asasExcel.merchHierarchy;
    result._asasExcelRefresh = asasExcel.excelRefresh || null;
    if (asasExcel.refreshFailureWarning) {
      result.warnings = [...(result.warnings || []), asasExcel.refreshFailureWarning];
    }
    if (needsLfl && lflMode === 'excel' && asasExcel.lflError) {
      result.warnings = [
        ...(result.warnings || []),
        `LFL aynı ASAS Excel kaynağından üretilemedi; son başarılı LFL verisi korundu: ${asasExcel.lflError}`,
      ];
    }
  }

  // Dashboard kaynağı ASAS siparişlerini DOM'dan değil, aynı yenilemede elde
  // edilen tam veri kümesinden alır. Dashboard sonucu daha sonra Excel ve
  // Database ile aynı parse/eşleştirme hattına girer; böylece çoklu IAS
  // parsiyelleri korunur. Dashboard adapter'ı renk için Renk Tanım ↔ ASAS Renk
  // koşulunu kullanır; Excel/Database'in Renk Kod kuralı değişmez.
  if (antrepoMode === 'dashboard' && needsAntrepo) {
    const dashboardOrders = result.asasOrdersByTarget && typeof result.asasOrdersByTarget === 'object'
      ? Object.values(result.asasOrdersByTarget).flat().filter(Boolean)
      : (result.asasOrders || []);
    const dashboard = await loadAntrepoFromDashboard(id, dashboardOrders, matchRule, {
      signal: options.signal,
      dashboardSession: options.dashboardSession,
      previousMap: runtime.antrepoMap,
      refreshId: options.refreshId,
      markPhase: markSourcePhase,
      onProgress: options.onDashboardProgress,
      telemetry: options.telemetry,
    });
    antrepoHeaderInfo = dashboard.meta || antrepoHeaderInfo;
    result.antrepoMapByTarget = { ...(result.antrepoMapByTarget || {}) };
    for (const target of requestedTargets) {
      if (target === 'cp' || target === 'orders' || target === 'backlog') result.antrepoMapByTarget[target] = dashboard.map;
    }
    result.antrepoMap = result.antrepoMapByTarget.cp || result.antrepoMapByTarget.orders || result.antrepoMapByTarget.backlog || dashboard.map;
    result.sources = { ...(result.sources || {}), antrepo: 'Dashboard: Power BI İthalat Dashboard' };
    result._antrepoDashboardRefresh = dashboard.manifest || null;
    result.warnings = [...(result.warnings || []), ...(dashboard.integrityWarnings || [])];
  }

  // Excel kaynağında tek Antrepo dosyası CP, Orders ve Backlog'a aynı
  // parsiyel satırlarıyla verilir. Data Model bağlantısı bu modda hiç sorgulanmaz.
  if (antrepoMode === 'excel' && needsAntrepo) {
    const excel = await loadAntrepoFromExcel(id, matchRule, {
      refreshBeforeRead: true,
      telemetry: options.telemetry,
      signal: options.signal,
      onRefreshStart: () => markSourcePhase('antrepo-excel-refresh'),
      onParseStart: () => markSourcePhase('antrepo-excel-parse'),
    });
    antrepoHeaderInfo = excel.meta;
    result.antrepoMapByTarget = { ...(result.antrepoMapByTarget || {}) };
    for (const target of requestedTargets) {
      if (target === 'cp' || target === 'orders' || target === 'backlog') result.antrepoMapByTarget[target] = excel.map;
    }
    result.antrepoMap = result.antrepoMapByTarget.cp || result.antrepoMapByTarget.orders || result.antrepoMapByTarget.backlog || excel.map;
    const auditOrders = (result.asasOrdersByTarget && (result.asasOrdersByTarget.cp || result.asasOrdersByTarget.orders || result.asasOrdersByTarget.backlog))
      || result.asasOrders || [];
    const excelMatchAudit = assertAntrepoMatchDidNotCollapse(auditOrders, excel.map, matchRule, `Antrepo Excel (${excel.file})`);
    if (excelMatchAudit && Number(excelMatchAudit.totals && excelMatchAudit.totals.matched) > 0) {
      result.warnings = [
        ...(result.warnings || []),
        `Antrepo Excel (${excel.file}): ${Number(excelMatchAudit.totals.matched).toLocaleString('tr-TR')} ASAS satırı Sipariş Kod + Model Adı/Ürün Ad + Renk Kod ile birebir eşleşti.`,
      ];
    }
    result.sources = { ...(result.sources || {}), antrepo: `Excel: ${excel.file}` };
    result._antrepoExcelRefresh = excel.excelRefresh || null;
    const quantityInfo = antrepoQuantityWarningInfo(excel.file, excel.meta || {});
    result.warnings = [...(result.warnings || []), ...(excel.integrityWarnings || []), ...quantityInfo.warnings];
    result.warningDetails = [...(result.warningDetails || []), ...quantityInfo.details];
  }

  markSourcePhase('source-processing');

  // Refresh sırasında eski/bozuk eşlemeler model şemasından otomatik onarıldıysa
  // aynı düzeltmeyi kalıcı bağlantı ayarına da yaz.
  if (result.mappingRepairs > 0) {
    /* Yenileme bağlantıların KLONLARIYLA çalışır (kişisel ufuk uygulanmış kopya,
       kapsam başına sığ kopya). Onarılan eşleme ve tarama işaretleri kalıcı
       kayda kimlikle geri yazılır; aksi halde kaydedilen store.items değişmemiş
       olur ve tarama her yenilemede tekrarlanır. */
    applyRunMappingRepairs(store.items, result.runs || []);
    try { replaceModelConnections(store.items, store.revision); }
    catch (err) { result.warnings = [...(result.warnings || []), `Otomatik eşleme onarımı çalıştı ancak ayarlara kaydedilemedi: ${err.message}`]; }
  }
  for (const run of result.runs || []) {
    try { recordModelConnectionRun(run.item.id, run.summary); } catch (_) { /* refresh sonucunu gölgeleme */ }
  }
  const previousCpupdate = runtime.cpupdateOverrides && typeof runtime.cpupdateOverrides === 'object'
    ? runtime.cpupdateOverrides : { submap: {}, suppfobmap: {}, suppfobmetamap: {} };

  // Hedef bazlı birleştirme: kısmi yenilemede dokunulmayan hedeflerin önceki
  // verisi korunur, yalnız yenilenenler değişir.
  const mergedOrders = (() => {
    if (!result.partialTargets) {
      return {
        asasOrders: result.asasOrders,
        antrepoMap: result.antrepoMap,
        asasOrdersByTarget: result.asasOrdersByTarget || null,
        antrepoMapByTarget: result.antrepoMapByTarget || null,
      };
    }
    const orders = { ...(runtime.asasOrdersByTarget || {}) };
    const antrepo = { ...(runtime.antrepoMapByTarget || {}) };
    for (const target of result.partialTargets) {
      if (result.asasOrdersByTarget && result.asasOrdersByTarget[target]) orders[target] = result.asasOrdersByTarget[target];
      if (result.antrepoMapByTarget && result.antrepoMapByTarget[target]) antrepo[target] = result.antrepoMapByTarget[target];
    }
    return {
      asasOrders: orders.cp || orders.orders || orders.backlog || runtime.asasOrders || [],
      antrepoMap: antrepo.cp || antrepo.orders || antrepo.backlog || runtime.antrepoMap || {},
      asasOrdersByTarget: orders,
      antrepoMapByTarget: antrepo,
    };
  })();
  /* v20260929 — CP KAPSAM DENETİMİ. CP bağlı gruptan ayrı (daha dar) bir
     filtreyle çalışıyorsa, CP'nin her satırı genel filtrenin verisinde de
     olmalı. Olmayan satır varsa genel filtre CP'yi kapsamıyor demektir;
     yenileme başarısız sayılmaz ama kullanıcı açıkça uyarılır. */
  let cpCoverageResult = null;
  try {
    const asasItem = (store.items || []).find(item => item && String(item.role || '') === 'asas' && item.refreshEnabled !== false
      && (item.scopes || []).some(scope => (scope.targets || []).includes('cp')));
    cpCoverageResult = asasItem ? cpCoverage.assessRefresh(mergedOrders.asasOrdersByTarget, linkedTargetsOf(asasItem)) : null;
    const coverageWarning = cpCoverage.warningText(cpCoverageResult);
    if (coverageWarning) result.warnings = [...(result.warnings || []), coverageWarning];
  } catch (coverageError) { logRuntimeFailure('cpCoverageCheck', coverageError); }
  const next = {
    cpCoverage: cpCoverageResult,
    loadedAt: result.loadedAt,
    sources: {
      ...result.sources,
      cpupdate: null,
    },
    asasOrders: mergedOrders.asasOrders,
    antrepoMap: mergedOrders.antrepoMap,
    asasOrdersByTarget: mergedOrders.asasOrdersByTarget,
    antrepoMapByTarget: mergedOrders.antrepoMapByTarget,
    antrepoHeaderInfo,
    lflRows: result.lflRows == null ? runtime.lflRows : result.lflRows,
    lflMeta: result.lflMeta == null ? runtime.lflMeta : result.lflMeta,
    lflLoadedAt: result.lflRows == null ? runtime.lflLoadedAt : result.lflLoadedAt,
    cpupdateInfo: null,
    cpupdateOverrides: previousCpupdate,
    fabricHeaderInfo: result.fabricHeaderInfo || runtime.fabricHeaderInfo || null,
    // Merch hiyerarşisi her ASAS ayrıştırmasında kendiliğinden yenilenir; bu tur ASAS
    // ayrıştırmadıysa (ör. yalnız LFL) önceki hiyerarşi aynen korunur.
    merchHierarchy: merchHierarchy.merge(runtime.merchHierarchy, result.merchHierarchy),
    refreshWarnings: result.warnings || [],
    refreshWarningDetails: result.warningDetails || [],
    excelRefresh: (() => {
      const entries = [
        antrepoMode === 'excel' && needsAntrepo ? (result._antrepoExcelRefresh || null) : null,
        asasExcel ? (result._asasExcelRefresh || null) : null,
      ].filter(Boolean);
      if (!entries.length) return null;
      return entries.length === 1 ? entries[0] : entries;
    })(),
    modelRefresh: {
      at: result.loadedAt,
      antrepoSourceMode: antrepoMode,
      // Canlı IAS başarıyla geldiyse bu tur; stale-model fallback devredeyse
      // önceki başarılı IAS zamanı korunur. Böylece bir sonraki hata halinde
      // gerçek last-known-good snapshot yaşı kaybolmaz.
      antrepoLiveAt: result.antrepoFallback
        ? (runtime.modelRefresh && runtime.modelRefresh.antrepoLiveAt || runtime.modelRefresh && runtime.modelRefresh.at || runtime.loadedAt || null)
        : (antrepoMode === 'database' && needsAntrepo ? result.loadedAt : (runtime.modelRefresh && runtime.modelRefresh.antrepoLiveAt || null)),
      antrepoFallback: result.antrepoFallback || null,
      dashboard: result._antrepoDashboardRefresh || null,
      asasSourceMode: asasMode,
      lflSourceMode: lflMode,
      // v20260930 — Kısmi yenilemede (ör. yalnız CP) dokunulmayan sayfaların
      // kapsam/ufuk bilgisi korunur; aksi hâlde rozetleri boşalırdı.
      scopes: (() => {
        const fresh = Array.isArray(result.scopes) ? result.scopes : [];
        const previous = result.partialTargets && runtime.modelRefresh && Array.isArray(runtime.modelRefresh.scopes) ? runtime.modelRefresh.scopes : [];
        const kept = previous.filter(entry => entry && entry.target && !requestedTargets.includes(entry.target));
        return [...fresh, ...kept];
      })(),
      appliedHorizons: {
        ...(result.partialTargets && runtime.modelRefresh && runtime.modelRefresh.appliedHorizons && typeof runtime.modelRefresh.appliedHorizons === 'object' ? runtime.modelRefresh.appliedHorizons : {}),
        ...(result.appliedHorizons && typeof result.appliedHorizons === 'object' ? result.appliedHorizons : {}),
      },
      connections: (result.runs || []).map(run => ({
        id: run.item.id, role: run.item.role, name: run.item.name || run.item.catalog,
        server: run.item.server, catalog: run.item.catalog,
        rowCount: run.summary.rowCount, elapsedMs: run.summary.elapsedMs, provider: run.summary.provider,
        timings: run.timings || null,
        queryFingerprint: run.queryFingerprint || '',
      })),
      queryMetrics: result.queryMetrics || null,
      sourceGenerationId: result.loadedAt,
      moduleProjectionTargets: Array.isArray(requestedTargets) ? requestedTargets.slice() : [],
    },
  };
  throwIfRefreshSignalAborted(options.signal);
  // Model geneli merch eşlemesi her yenilemede OKUNMAZ: yalnız kayıt yoksa, 7 günden eskiyse ya da bu
  // yenilemede kayıtlı eşlemede olmayan yeni kod göründüyse (en sık 6 saatte bir) arka planda okunur.
  if (asasMode === 'database') setImmediate(() => { const reason = merchMasterRefresher.needsRefresh(next.merchHierarchy); if (reason) kickMerchMasterRefresh(reason); });
  if (options.deferPublish) return next;
  return publishRefreshedRuntime(id, next);
}

// Büyük senkron döngüleri (onbinlerce sipariş) tek karede işlemek olay
// döngüsünü tıkayıp Refresh sırasında diğer kullanıcıların isteklerini
// bekletir. Her N kayıtta bir kısa bir mikro-bekleme ile döngü kontrolü
// geri verilir; toplam hesaplama süresi değişmez, yalnız bölünür.
async function yieldToEventLoopEvery(index, everyN = 500) {
  if (index > 0 && index % everyN === 0) await new Promise(resolve => setImmediate(resolve));
}

// "Yenile" sonrası kullanıcıya "neler değişti" özetini verebilmek için eski/yeni
// siparişleri (ocode|colour bazında) karşılaştırır.
async function computeRefreshSummary(oldOrders, oldAntrepoMap, newOrders, newAntrepoMap, overrides) {
  await new Promise(resolve=>setImmediate(resolve));
  const unchanged = require('./lib/refresh-content-equality').unchangedRefreshSummary(oldOrders||[],oldAntrepoMap||{},newOrders||[],newAntrepoMap||{});
  if(unchanged)return unchanged;
  const matchRule = (overrides && overrides.antrepoMatchConfig) || undefined;
  const statusOf = (o, map) => {
    const hit = findAntrepoHit(map, o, { rule: matchRule });
    return deriveOperationalStatus(hit ? (hit.statu || '') : (o.kalan > 0 ? BLBusinessRules.loadingApprovalBalanceStatus('Üretimde', o.shipConf, false) : 'Depoda'), o);
  };
  const oldMap = new Map((oldOrders || []).map(o => [`${o.ocode}|${o.colour}`.toUpperCase(), o]));
  const newMap = new Map((newOrders || []).map(o => [`${o.ocode}|${o.colour}`.toUpperCase(), o]));
  const metaOf = o => ({
    subMfr: (overrides && overrides.submap && overrides.submap[o.ocode]) || '',
    specialCode: o.ozel || '', modelName: o.model || '',
    mag: o.merch || '', mmyg: o.ageGroup || '', buyer: o.buyer || '', buyingGroup: o.buyerGrup || '',
    season: o.season || '', manufacturer: o.manufacturer || ''
  });
  const dateValue = v => {
    if (!v) return '';
    const d = v instanceof Date ? v : new Date(v);
    if (isNaN(d)) return String(v || '');
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
  };
  const clean = v => v == null ? '' : String(v).trim();
  /* v6.45 — SESSİZ EŞLEŞME KAYBI DÜZELTİLDİ.
     ASAS tarafında sipariş kodu SAYI olarak tutuluyor (temiz: "1314997").
     Antrepo/IAS tarafındaki _matchOcode ise yalnız trim+normalize ediliyor
     (exactOrderCodeKey — CP/Backlog üretim eşleştirmesi için BİLİNÇLİ olarak
     katı, v4.32 kararı); kaynak veri noktalı geldiyse ("1.314.997") bu iki
     temsil STRING olarak asla eşleşmiyordu. Sonuç: yenileme özetindeki
     Antrepo satırları kendi ASAS siparişini bulamıyor, metaOf({}) çağrılıp
     MAG/MMYG/Buyer/Buying Group/Season/Manufacturer/Sub-Mfr/Special Code
     hep boş geliyordu — CP'deki gerçek eşleştirme etkilenmiyordu, yalnız bu
     rapordaki GÖRÜNTÜLEME zenginleştirmesi bozuktu.
     Burada amaç veri BAĞLAMAK değil, rapor satırını meta bilgiyle
     ZENGİNLEŞTİRMEK olduğu için katı eşleşmeye gerek yok; orderCodeKey'in
     biçim-toleranslı normalleştirmesi kullanılır. */
  const orderLineKey = o => [parseLib.orderCodeKey(o && (o._matchOcode || o.ocode)), clean(o && o.model), clean(o && o.ccode)].join('|').toLocaleUpperCase('tr-TR');
  const orderLineIndex = new Map();
  for (const o of [...(oldOrders || []), ...(newOrders || [])]) { const key = orderLineKey(o); if (key && !orderLineIndex.has(key)) orderLineIndex.set(key, o); }
  const antrepoDetailBase = hit => {
    const row = hit || {}, lineOrder = orderLineIndex.get(orderLineKey(row));
    const orderColourKey = `${parseLib.orderCodeKey(row.ocode)}|${clean(row.colour)}`.toUpperCase();
    const o = lineOrder || newMap.get(orderColourKey) || oldMap.get(orderColourKey) || {};
    return {
      ocode: row.ocode != null && row.ocode !== '' ? row.ocode : o.ocode,
      colourCode: row.ccode || o.ccode || '', colour: row.colour || o.colour || '',
      importFile: row.importFile || '', containerNo: row.containerNo || '',
      loadedQty: row.loadedQty == null ? '' : row.loadedQty, iasOrderQty: row.iasOrderQty == null ? '' : row.iasOrderQty,
      sourceRow: Number.isFinite(Number(row._sourceRow)) ? Number(row._sourceRow) + 1 : '',
      ...metaOf(o), modelName: row.model || o.model || '',
    };
  };

  let newlyAppeared = 0, disappeared = 0, statusChanged = 0, qtyChangedOrders = 0, kalanDelta = 0;
  const details = [];
  const asasChangedKeys = new Set();
  let newMapIndex = 0;
  for (const [key, o] of newMap) {
    await yieldToEventLoopEvery(newMapIndex++);
    if (!oldMap.has(key)) {
      newlyAppeared++; asasChangedKeys.add(key);
      details.push({ source: 'ASAS', ocode: o.ocode, colourCode:o.ccode||'', colour: o.colour, ...metaOf(o), changeType: 'Yeni görünen', field:'Sipariş kaydı', before:'', after:'Yeni kayıt', detail: `Kalan: ${o.kalan}` });
      continue;
    }
    const old = oldMap.get(key);
    const oldStatus = statusOf(old, oldAntrepoMap), newStatus = statusOf(o, newAntrepoMap);
    if (oldStatus !== newStatus) {
      statusChanged++;
      const hasAntrepo = !!(findAntrepoHit(oldAntrepoMap, old, { rule: matchRule }) || findAntrepoHit(newAntrepoMap, o, { rule: matchRule }));
      details.push({ source: hasAntrepo ? 'Antrepo' : 'ASAS', ocode: o.ocode, colourCode:o.ccode||'', colour: o.colour, ...metaOf(o), changeType: 'Durum değişti', field:'Operasyonel durum', before:oldStatus||'', after:newStatus||'', detail: `${oldStatus || '(boş)'} → ${newStatus || '(boş)'}` });
    }
    if (old.kalan !== o.kalan) {
      qtyChangedOrders++; kalanDelta += (o.kalan - old.kalan); asasChangedKeys.add(key);
      details.push({ source: 'ASAS', ocode: o.ocode, colourCode:o.ccode||'', colour: o.colour, ...metaOf(o), changeType: 'Kalan adet değişti', field:'Kalan adet', before:String(old.kalan??''), after:String(o.kalan??''), detail: `${old.kalan} → ${o.kalan} (${o.kalan - old.kalan > 0 ? '+' : ''}${o.kalan - old.kalan})` });
    }
    const numberText = v => Number.isFinite(Number(v)) ? Number(v).toLocaleString('tr-TR') : '';
    const moneyText = v => Number.isFinite(Number(v)) ? Number(v).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
    const asasFields = [
      ['Net sipariş miktarı', 'qty', numberText],
      ['Merkez sevke hazır kalan', 'merkezSevkeHazirKalan', numberText],
      ['FOB fiyatı', 'fob', moneyText],
      ['Üretici', 'manufacturer', clean], ['Sezon', 'season', clean], ['Ürün klasmanı', 'category', clean],
      ['MAG', 'merch', clean], ['MMYG', 'ageGroup', clean], ['Buyer', 'buyer', clean], ['Buying Group', 'buyerGrup', clean],
      ['Üretim ülkesi', 'countryRaw', clean], ['Lisans', 'license', clean], ['Model adı', 'model', clean], ['Line', 'line', clean],
      ['OPD', 'opd', dateValue], ['Ex-Factory', 'ex', dateValue], ['Retail', 'retail', dateValue], ['Model bütçe tarihi', 'mb', dateValue], ['Buying son onay tarihi', 'shipConf', dateValue],
    ];
    asasFields.forEach(([label, field, fmt]) => {
      const a = fmt(old[field]), b = fmt(o[field]);
      if (a === b) return;
      asasChangedKeys.add(key);
      details.push({ source: 'ASAS', ocode: o.ocode, colourCode:o.ccode||'', colour: o.colour, ...metaOf(o), changeType: `${label} değişti`, field:label, before:a||'', after:b||'', detail: `${a || '(boş)'} → ${b || '(boş)'}` });
    });
  }
  for (const [key, o] of oldMap) {
    if (!newMap.has(key)) {
      disappeared++; asasChangedKeys.add(key);
      details.push({ source: 'ASAS', ocode: o.ocode, colourCode:o.ccode||'', colour: o.colour, ...metaOf(o), changeType: 'Artık görünmüyor', field:'Sipariş kaydı', before:'Mevcut kayıt', after:'', detail: `Önceki kalan: ${o.kalan}` });
    }
  }

  // Antrepo haritasının __ias_row_N anahtarı sorgu sırasıdır; yenilemeler arası
  // kimlik değildir. İş alanlarıyla multiset eşleştir, sonra kaynaktaki TÜM
  // gerçek sütunları karşılaştır. Böylece sıra değişikliği binlerce sahte fark
  // üretmez ve yalnız önceden seçilmiş dört alanla sınırlı kalınmaz.
  const antrepoChangedKeys = new Set();
  const antrepoPairs = refreshHistoryDiff.pairAntrepoRows(oldAntrepoMap, newAntrepoMap);
  let antPairIndex = 0;
  for (const pair of antrepoPairs) {
    await yieldToEventLoopEvery(antPairIndex++);
    const oldHit = pair.oldRow, newHit = pair.newRow, preferred = newHit || oldHit || {};
    // v7.15: değişmemiş çiftler bir satır sonra atlanıyor; identity/base ise
    // onlar için de hesaplanıyordu. Gerçek veride çiftlerin neredeyse tamamı
    // "same" olduğu için bu, her yenilemede binlerce gereksiz nesne kurulumuydu.
    if (pair.kind === 'same') continue;
    const identity = refreshHistoryDiff.identity(preferred), base = antrepoDetailBase(preferred);
    if (!oldHit && newHit) {
      antrepoChangedKeys.add(identity);
      details.push({ source:'Antrepo', ...base, changeType:'Antrepo kaydı eklendi', field:'Antrepo kaydı', before:'', after:'Yeni kayıt', detail:clean(newHit.statu)||'Yeni kayıt' });
      continue;
    }
    if (oldHit && !newHit) {
      antrepoChangedKeys.add(identity);
      details.push({ source:'Antrepo', ...base, changeType:'Antrepo kaydı kaldırıldı', field:'Antrepo kaydı', before:'Mevcut kayıt', after:'', detail:clean(oldHit.statu)||'Önceki kayıt kaldırıldı' });
      continue;
    }
    for (const change of refreshHistoryDiff.fieldChanges(oldHit, newHit)) {
      antrepoChangedKeys.add(identity);
      details.push({ source:'Antrepo', ...base, changeType:`${change.field} değişti`, field:change.field, before:change.before, after:change.after, detail:`${change.before||'(boş)'} → ${change.after||'(boş)'}` });
    }
  }

  let asasChangeCount = 0;
  const affectedOrders = new Set(), normalizedCodes = new Map();
  for (const detail of details) {
    if (detail.source === 'ASAS') asasChangeCount++;
    const raw = detail.ocode;
    if (!normalizedCodes.has(raw)) normalizedCodes.set(raw, parseLib.orderCodeKey(raw));
    const code = normalizedCodes.get(raw);
    if (code) affectedOrders.add(code);
  }
  const antrepoChangeCount = details.length - asasChangeCount;
  return {
    oldOrderCount: oldMap.size,
    newOrderCount: newMap.size,
    newlyAppeared, disappeared, statusChanged, qtyChangedOrders, kalanDelta,
    asasChangedOrders: asasChangedKeys.size, antrepoChangedOrders: antrepoChangedKeys.size,
    asasChangeCount, antrepoChangeCount, affectedOrderCount: affectedOrders.size,
    hasChanges: details.length > 0,
    details,
  };
}

const collectionCatalog = require('./lib/collection-catalog');
const COLLECTION_CATALOG_FIELDS = collectionCatalog.COLLECTION_CATALOG_FIELDS;
const COLLECTION_CATALOG_CANONICAL_FIELDS = collectionCatalog.COLLECTION_CATALOG_CANONICAL_FIELDS;
const COLLECTION_CATALOG_SCHEMA_VERSION = collectionCatalog.COLLECTION_CATALOG_SCHEMA_VERSION;
function collectionCatalogsComplete(catalogs) { return collectionCatalog.collectionCatalogsComplete(catalogs); }
function collectionCatalogProjectionComplete(data) { return collectionCatalog.collectionCatalogProjectionComplete(data); }


function stableHashValue(value) {
  const seen = new WeakSet();
  const normalize = input => {
    if (input == null || typeof input !== 'object') return input;
    if (seen.has(input)) return '[Circular]';
    seen.add(input);
    if (Array.isArray(input)) return input.map(normalize);
    const out = {};
    Object.keys(input).sort().forEach(key => { out[key] = normalize(input[key]); });
    return out;
  };
  return crypto.createHash('sha256').update(JSON.stringify(normalize(value))).digest('hex');
}
function pageProjectionContext(currentUser = null) {
  // Bağlam yalnız revizyonları/kaynak modlarını okur: her damgada overrides'ın
  // derin kopyası alınmaz (compute-read guard bunu istek başına birkaç kez çağırır).
  const id = sourceUserId(currentUser), shared = loadOverridesStamp(), connections = loadModelConnections();
  const roleEntries = userAccess.roleWorkspaceEntries(currentUser || id);
  const effectiveConnections = userPreferences.applyHorizonOverrides(connections.items, id, null, roleEntries);
  const profile = currentUser ? userAccess.publicProfile(currentUser) : null;
  const filterStatus = sourceFilterReadiness(['cp','orders','backlog'], currentUser || id);
  const contextHash = stableHashValue({
    schema: pageProjectionCache.CACHE_SCHEMA_VERSION,
    exFactoryApprovalVersion: 2,
    // CP satırları satır kaydı base'i için kayıtlı değerleri (`_cpStored`) taşır; eski önbellek taşımaz.
    cpRowStoredVersion: 1,
    // Eski CP önbelleğinde IAS ek alanları yalnız sipariş düzeyinde bulunuyordu.
    ...(effectiveConnections.some(item => item.role === 'antrepo' && item.cpColumns?.length)
      ? { iasPartialColumns: 1 } : {}),
    userId: id,
    resolvedAccessHash: currentUser ? userAccess.computeAccessContext(currentUser).accessHash : null,
    profile: profile ? {
      id: profile.id, role: profile.role, systemRole: profile.systemRole, status: profile.status,
      scopes: profile.scopes, permissions: profile.permissions, accessAreas: profile.accessAreas,
      capabilities: profile.capabilities, mags: profile.mags, mmygs: profile.mmygs, buyingGroups: profile.buyingGroups,
    } : null,
    modelConnectionRevision: Number(connections.revision) || 0,
    effectiveConnections,
    // Görsel/link metadata değişikliği büyük CP/Orders projection'ını geçersiz
    // kılmamalı. Yalnız projection satırlarını gerçekten etkileyen alt
    // revizyonlar context'e girer; güvenlik ve horizon hash'leri ayrı korunur.
    projectionOverrideRevisions: {
      orders:Number(shared._revisions && shared._revisions.orders) || 0,
      suppFob:Number(shared._revisions && shared._revisions.suppFob) || 0,
      pricingRules:Number(shared._revisions && shared._revisions.pricingRules) || 0,
      transitRules:Number(shared._revisions && shared._revisions.transitRules) || 0,
      // Aşama süre modeli Backlog Teslimat Riski ETA'sını belirler.
      transitAnalysis:Number(shared._revisions && shared._revisions.transitAnalysis) || 0,
      nonDtrManufacturers:stableHashValue(shared.nonDtrManufacturers || []),
      landedMultipliers:Number(shared._revisions && shared._revisions.landedMultipliers) || 0,
      freightRates:Number(shared._revisions && shared._revisions.freightRates) || 0,
      antrepoMatchRule:Number(shared._revisions && shared._revisions.antrepoMatchRule) || 0,
      // Önem etiketi kataloğu / Line kuralı değişince CP/Orders etiketleri yeniden çözülür.
      importanceSettings:Number(shared._revisions && shared._revisions.importanceSettings) || 0,
      // Ekip arkadaşından senkronla gelen cp-order değişikliği (önem etiketi,
      // tarih, Sub-Man., Supp. FOB) yerel revizyonları artırmaz; kalıcı uzak
      // uygulama sayacı olmadan önbellek bayat satırları sunuyordu.
      cpRemote: cpSharedStore.remoteRevision(),
    },
    sourceModes: { asas: shared.asasSourceMode || 'excel', antrepo: shared.antrepoSourceMode || 'excel', lfl: shared.lflSourceMode || 'excel' },
    sourceFolder: sourceFolderForUser(id) || '',
    filterStatus,
  });
  return { id, contextHash, filterStatus };
}
function projectionSourceRevision(runtime){
  const source=runtime&&typeof runtime==='object'?runtime:{};
  // LFL sayfa önbelleği modülü değildir ve kendi dosyasını sayfa açılınca
  // yükler; kaynak adını anahtara katmak LFL'ye girildiği an CP/Siparişler/
  // Genel Bakış önbelleklerini boşuna geçersiz kılıyordu.
  const sources=source.sources&&typeof source.sources==='object'?{...source.sources}:null;
  if(sources)delete sources.lfl;
  // Excel telemetry can still acquire timings after publication. It is not
  // source identity and must not invalidate a generation built by this refresh.
  return stableHashValue({loadedAt:source.loadedAt||null,sources:sources&&Object.keys(sources).length?sources:null});
}
function pageProjectionMatchesRuntime(manifest,runtime,module=null){
  const expected=String(runtime&&runtime.loadedAt||'');
  // Cold startup'ta runtime henüz disk snapshot'ından açılmamış olabilir; bu
  // durumda doğrulanmış manifest hızlı başlangıç kaynağıdır. Runtime yüklüyse
  // sourceLoadedAt birebir eşleşmeden eski projection kabul edilmez.
  if(!expected)return true;
  const keys=runtime?._computeSourceDescriptor?.projectionKeys;
  if(keys){
    if(!manifest?.sourceProjectionKeys)return false;
    const modules=module?[module]:Object.keys(manifest.modules||{});
    if(modules.some(name=>String(keys[name]||'')!==String(manifest.sourceProjectionKeys[name]||'')))return false;
  }
  if(manifest&&manifest.sourceRevisionKey)return String(manifest.sourceRevisionKey)===projectionSourceRevision(runtime);
  return String(manifest&&manifest.sourceLoadedAt||'')===expected;
}
function effectiveHorizonForTarget(currentUser,target){
  if(!currentUser)return null;
  const id=sourceUserId(currentUser),runtime=cacheForUser(id);
  const appliedMap=runtime.modelRefresh&&runtime.modelRefresh.appliedHorizons&&typeof runtime.modelRefresh.appliedHorizons==='object'
    ? runtime.modelRefresh.appliedHorizons : null;
  let horizon=null,hasApplied=false;
  if(appliedMap&&Object.prototype.hasOwnProperty.call(appliedMap,target)){
    horizon=appliedMap[target]||{};hasApplied=true;
  }else{
    const persisted=userPreferences.getAppliedHorizon(id,target);
    if(persisted&&typeof persisted==='object'){
      horizon=persisted.byConnection&&typeof persisted.byConnection==='object'
        ? Object.values(persisted.byConnection).find(item=>item&&typeof item==='object')||{} : persisted;
      hasApplied=true;
    }
  }
  if(hasApplied)return horizon;
  const connections=loadModelConnections(),roleEntries=userAccess.roleWorkspaceEntries(currentUser||id),effective=userPreferences.applyHorizonOverrides(connections.items,id,[target],roleEntries);
  for(const connection of effective){
    const scopes=Array.isArray(connection.scopes)&&connection.scopes.length?connection.scopes:[{targets:['cp','orders','backlog','lfl','priceanalysis'],horizon:connection.horizon||{}}];
    const scope=scopes.find(item=>item&&item.enabled!==false&&Array.isArray(item.targets)&&item.targets.includes(target));if(scope){horizon=scope.horizon||{};break;}
  }
  /* v7.26 — MODEL BAĞLANTISI OLMAYAN KURULUM.

     Ufuk yalnız bağlantı kapsamlarından okunuyordu. ASAS Excel modunda hiç
     model bağlantısı tanımlı olmayabilir; o durumda kullanıcının kendi
     kaydettiği ufuk hiç uygulanmıyor, ekran her şeyi gösteriyordu. Kişisel
     (ve ön ayardan gelen) ufuk artık bağlantıdan bağımsız da çözülür. */
  /* v7.81 — Kişisel/ön ayar ufkuna geri düşüş KALDIRILDI (kullanıcı
     kararı). Kaynakta filtre yoksa satırlar süzülmez. */
  if(!horizon)return null;
  /* v7.26 — KOŞUL GRUPLARI DA UYGULANIR.

     Bu süzgeç yalnız SEZON ve TARİH biliyordu. "MAG = CK1E" gibi bir ufuk
     Excel modunda hiçbir şeyi süzmüyordu: kullanıcı ufkunu kurup kaydediyor,
     ekranda hiçbir şey değişmiyordu. Artık DAX tarafıyla AYNI modeli
     (gruplar arası VEYA, grup içi VE) satır satır işleten ortak modül
     kullanılıyor; iki yolun sonucu ayrışamaz. */
  // Ufuk bir kez derlenir; satır başına yalnız karşılaştırma kalır
  // (gerçek ASAS'ta 29.923 satır için 191 ms → 96 ms).
  return horizon;
}
function filterRowsByEffectiveHorizon(currentUser,target,rows){
  const source=Array.isArray(rows)?rows:[],horizon=effectiveHorizonForTarget(currentUser,target);
  return horizon?horizonFields.filterRows(source,horizon):source;
}
function pageCacheRuntimeMeta(runtime) { return projectionRuntimeMeta(runtime); }

function cachedRuntimeFromManifest(manifest) {
  return { ...emptySourceCache(), ...((manifest && manifest.runtimeMeta) || {}) };
}
// UI edit hints only: reuse the existing per-invocation permission context.
// Mutation endpoints continue to resolve live authority at their commit guard.
function pageProjectionEditResolver(currentUser){
  const context={manageAll:Boolean(currentUser&&userAccess.hasPermission(currentUser,'manageAllOrders'))},byCode=new Map();
  return row=>{
    if(!currentUser)return false;if(context.manageAll)return true;
    const code=row&&row['Order Code'],key=String(code??'');
    if(!byCode.has(key))byCode.set(key,Boolean(canUserEditOrderCode(currentUser,code,context)));
    return byCode.get(key);
  };
}
function sameProjectionSourceRows(left, right) {
  if (left === right) return true;
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
}
function buildCpAndOrdersProjectionRows(cpSource, ordersSource, cpAntrepo, ordersAntrepo, overrides, allowed) {
  if (!allowed) return { cpRows:[], ordersRows:[], shared:false };
  if (cpAntrepo === ordersAntrepo && sameProjectionSourceRows(cpSource, ordersSource)) {
    const shared = buildSharedOrderProjectionRowsFromASAS(ordersSource, ordersAntrepo, overrides);
    return { cpRows:shared.cp, ordersRows:shared.orders, shared:true };
  }
  return {
    cpRows:buildCPRowsFromASAS(cpSource, cpAntrepo, overrides),
    ordersRows:buildOrdersRowsFromASAS(ordersSource, ordersAntrepo, overrides),
    shared:false,
  };
}
async function buildAndWritePageProjectionCache(currentUser, runtime = null) {
  await userAccess.prepareComputeAccessContext?.();
  const ctx = pageProjectionContext(currentUser), id = ctx.id;
  if (!ctx.filterStatus.ready) return null;
  const active = runtime || cacheForUser(id);
  if (!Array.isArray(active.asasOrders)) return null;
  const expectedSourceToken=computeSourceToken(id);
  const assertCurrent=()=>{
    const latest=currentUser?userAccess.profileById(id):null;
    if((currentUser&&(!latest||latest.enabled===false||latest.status!=='ACTIVE'))
      ||pageProjectionContext(latest).contextHash!==ctx.contextHash||computeSourceToken(id)!==expectedSourceToken){
      throw Object.assign(new Error('Veri veya yetki sürümü değişti. / The data or permission generation changed.'),{code:'COMPUTE_STALE_GENERATION',statusCode:409});
    }
  };
  const overrides = effectiveOverridesForUser(id);
  /* Tam kaynak hash'i 60k satırda ana iş parçacığında 1,5–2,3 sn'lik tek blok
     tutuyordu. keysAsync keys() ile aynı anahtarı parça parça üretir ve olay
     döngüsüne döner; ayrı bir işçi adımı (kaynağın yeniden çözülmesi) eklemez. */
  const {backlog:backlogInputKey,...moduleInputKeys}=await derivedInputKeys.keysAsync(active,ctx.contextHash,overrides,{version:APP_VERSION});
  assertCurrent();
  const reused=await pageProjectionCache.readReusableProjections(id,ctx.contextHash,moduleInputKeys);
  assertCurrent();
  const wanted=new Set(Object.keys(moduleInputKeys).filter(module=>!reused.projections[module]));
  const extra={runtimeMeta:pageCacheRuntimeMeta(active),sourceRevisionKey:projectionSourceRevision(active),moduleInputKeys,backlogInputKey,performance:{reusedModules:Object.keys(reused.projections)}};
  if(!wanted.size){
    const hit=await pageProjectionCache.reuseGeneration(id,{contextHash:ctx.contextHash,generation:reused.manifest.activeGeneration,moduleInputKeys,sourceLoadedAt:active.loadedAt||null,extra,assertCurrent});
    if(hit)return hit;
    Object.keys(moduleInputKeys).forEach(module=>wanted.add(module));reused.projections={};
  }
  return buildAndWriteComputedPageProjectionCache(currentUser,active,ctx,wanted,reused,extra,assertCurrent);
}
async function buildAndWriteComputedPageProjectionCache(currentUser,active,ctx,wanted,reused,extra,assertCurrent){
  const id=ctx.id;
  const descriptor=await computeSourceFor(currentUser||id);assertCurrent();
  const params=computeParamsFor(currentUser,descriptor,'projections',{modules:[...wanted],catalogOrdersBuffer:wanted.has('collection-catalog')?reused.projections.orders?.buffer:null});
  const lease=await serverCompute().run('projections',descriptor,params,{priority:'background'});
  try{
    assertCurrent();
    if(lease.value.sourceMeta)acceptComputedMetadata(currentUser||id,lease.value.sourceMeta,lease.value.sourceProjectionKeys);
    const compressed={...reused.projections,...Object.fromEntries(Object.entries(lease.value.compressed||{}).map(([module,entry])=>[module,{buffer:Buffer.from(entry.buffer),uncompressedBytes:entry.uncompressedBytes}]))};
    return await pageProjectionCache.writeCompressedGeneration(id,{contextHash:ctx.contextHash,sourceLoadedAt:active.loadedAt||null,projections:compressed,assertCurrent,
      extra:{...extra,sourceProjectionKeys:lease.value.sourceProjectionKeys||descriptor.projectionKeys,performance:{...extra.performance,projectionWorker:true,computePool:true,...lease.metrics}}});
  }finally{lease.release();}
}

async function warmPageProjectionCachesFromSnapshots() {
  const profiles = userAccess.allPublicProfiles().filter(profile => profile && profile.enabled !== false);
  const bySnapshotId = new Map();
  for (const profile of profiles) {
    const key = pageProjectionCache.safeUserId(profile.id);
    if (!bySnapshotId.has(key)) bySnapshotId.set(key, profile);
  }
  const snapshotIds = pageProjectionCache.listSnapshotUserIds(SNAPSHOT_ROOT);
  for (const snapshotId of snapshotIds) {
    const profile = bySnapshotId.get(pageProjectionCache.safeUserId(snapshotId));
    if (!profile) continue;
    try {
      const ctx = pageProjectionContext(profile);
      if (!ctx.filterStatus.ready) continue;
      const manifest = pageProjectionCache.loadManifest(profile.id);
      const complete = Boolean(
        manifest
        && String(manifest.contextHash || '') === String(ctx.contextHash || '')
        && ['cp','overview','orders','collection-catalog'].every(module => manifest.modules && manifest.modules[module])
      );
      if (complete) continue;
      await ensureDataLoaded(profile.id);
      await buildAndWritePageProjectionCache(profile, cacheForUser(profile.id));
    } catch (error) {
      logRuntimeFailure('pageCacheWarmup', error, { userId: profile.id });
    } finally {
      // Moderator verisi planlı otomasyonlar tarafından kullanılabildiği için
      // mevcut davranış korunur; diğer kullanıcıların ham snapshot'ları RAM'de
      // tutulmaz. Hazır projection dosyaları ilk girişte doğrudan okunur.
      if (profile.id !== 'moderator') resetUserCache(profile.id);
    }
  }
}

// Sipariş özeti ayrı 'order-summary' modülündedir; eski generation'larda orders
// içine gömülüdür. İkisi de yoksa null: önbellek isabet sayılmaz.
function orderSummaryFromCache(byModule) {
  const split = byModule['order-summary'];
  if (split && split.data && Array.isArray(split.data.rows)) return split.data.rows;
  const legacy = byModule.orders && byModule.orders.data && byModule.orders.data.orderSummary;
  return Array.isArray(legacy) ? legacy : null;
}
async function loadCachedPageProjectionSet(currentUser, startup) {
  const ctx = pageProjectionContext(currentUser);
  if (!ctx.filterStatus.ready) return { ctx, hit: false };
  const runtime=cacheForUser(ctx.id),manifest=pageProjectionCache.loadManifest(ctx.id);
  if(manifest&&!pageProjectionMatchesRuntime(manifest,runtime))return {ctx,hit:false,stale:true,manifest};
  // Startup yalnız manifest/runtime metadatasını okur. Büyük Overview gzip
  // projeksiyonunu burada açmak ve JSON.parse etmek, ilk UI çizimini gereksiz
  // şekilde geciktirir; aktif ekran hazır olduktan sonra sıkıştırılmış endpoint
  // üzerinden lazy olarak alınır.
  if (startup) return { ctx, hit: false, manifest };
  // İlk ekran Overview'dur. CP ve Collection kataloglarını burada açmak,
  // görünmeyen iki büyük payload'u gunzip/parse edip tekrar JSON'a dönüştürüyordu.
  // Bunlar ilgili sekme ilk kez açıldığında hazır gzip projection olarak alınır.
  const wanted = ['cp','overview','orders','collection-catalog'];
  const [loaded, summary] = await Promise.all([
    Promise.all(wanted.map(module => pageProjectionCache.readProjection(ctx.id, module, ctx.contextHash))),
    pageProjectionCache.readProjection(ctx.id, 'order-summary', ctx.contextHash),
  ]);
  if (loaded.some(item => !item)) return { ctx, hit: false, manifest };
  const byModule = Object.fromEntries(loaded.map(item => [item.module, item]));
  if (summary) byModule['order-summary'] = summary;
  if (orderSummaryFromCache(byModule) === null) return { ctx, hit: false, manifest };
  const loadedManifest = loaded[0].manifest;
  if(!pageProjectionMatchesRuntime(loadedManifest,runtime))return {ctx,hit:false,stale:true};
  return { ctx, hit: true, byModule, manifest:loadedManifest, readMs: loaded.reduce((sum,item)=>sum+(Number(item.ms)||0),0) };
}
function backlogCacheKey(params) { const day=new Date();return stableHashValue([params,day.getFullYear(),day.getMonth(),day.getDate()]).slice(0, 48); }

function buildCollectionCatalogs(orderRows) { return collectionCatalog.buildCollectionCatalogs(orderRows); }

async function buildResponse(currentUser = null, options = {}) {
  const id = sourceUserId(currentUser), startup = options.startup === true;
  const cached = await loadCachedPageProjectionSet(currentUser, startup);
  const filterStatus = cached.ctx ? cached.ctx.filterStatus : sourceFilterReadiness(startup ? ['cp'] : ['cp','orders'], currentUser || id);
  const sourceFilterRequired = !filterStatus.ready;
  let active = cacheForUser(id), cp = startup ? null : [], orders = startup ? null : [], orderSummary = startup ? null : [], overviewSummary = null, collectionCatalogs = startup ? null : {}, cpModelColumns = startup ? null : [];
  let pageCacheHit = false, pageCacheReadMs = 0, pageCacheGeneration = null;

  if (cached.hit) {
    pageCacheHit = true;
    pageCacheReadMs = Number(cached.readMs) || 0;
    pageCacheGeneration = cached.manifest && cached.manifest.activeGeneration || null;
    active = cachedRuntimeFromManifest(cached.manifest);
    if (!startup) {
      cp = cached.byModule.cp.data.rows || [];
      cpModelColumns = cached.byModule.cp.data.cpModelColumns || [];
    }
    overviewSummary = startup ? (cached.byModule.overview.data.rows || []) : null;
    if (!startup) {
      orders = cached.byModule.orders.data.rows || [];
      orderSummary = orderSummaryFromCache(cached.byModule);
      const cachedCatalogData = cached.byModule['collection-catalog'].data || {};
      if (collectionCatalogProjectionComplete(cachedCatalogData)) {
        collectionCatalogs = cachedCatalogData.catalogs;
      } else {
        // Do not invalidate/rebuild every page projection for an old catalog
        // schema. Orders is already available in this cache hit, so rebuild
        // only the lightweight collection-catalog projection.
        collectionCatalogs = buildCollectionCatalogs(orders.length ? orders : (cached.byModule.overview.data.rows || []));
        try {
          await storeOnDemandProjection(currentUser, cached.ctx, 'collection-catalog', {
            catalogs: collectionCatalogs,
            catalogSchemaVersion: COLLECTION_CATALOG_SCHEMA_VERSION,
          }, active);
        } catch (cacheError) { logRuntimeFailure('collectionCatalogSchemaRepair', cacheError); }
      }
    }
  } else if (startup) {
    // Cold cache miss must not deserialize the complete raw snapshot on the UI
    // critical path.  Safe runtime metadata can still be read from the manifest;
    // the active Overview projection is rebuilt on demand after UI_READY.
    if (cached.manifest) active = cachedRuntimeFromManifest(cached.manifest);
  } else if (!sourceFilterRequired) {
    if (!active.asasOrders) await ensureDataLoaded(id);
    active = cacheForUser(id);
    const sharedForBuild = loadOverrides(), overridesForBuild = effectiveOverridesForUser(id, sharedForBuild);
    const cpDataAllowed = !currentUser || ['overview','cp','orders','koleksiyon','shipping','source'].some(area => userAccess.hasArea(currentUser, area));
    const orderSummaryDataAllowed = !currentUser || ['overview','backlog','source'].some(area => userAccess.hasArea(currentUser, area));
    const scoped = (target,rows) => currentUser ? userAccess.filterRowsByScope(currentUser, filterRowsByEffectiveHorizon(currentUser,target,rows)) : rows;
    const scopedCpSource = scoped('cp',ordersForTarget(active, 'cp', overridesForBuild));
    const scopedOrdersSource = scoped('orders',ordersForTarget(active, 'orders', overridesForBuild));
    const cpAntrepo=antrepoForTarget(active,'cp'),ordersAntrepo=antrepoForTarget(active,'orders');
    const projected=startup?null:buildCpAndOrdersProjectionRows(scopedCpSource,scopedOrdersSource,cpAntrepo,ordersAntrepo,overridesForBuild,cpDataAllowed);
    // CP satır kaydı base'i: paylaşılan belgedeki kayıtlı değerler (compute-tasks buildProjections ile aynı).
    cp = startup ? null : cpRowStoredLib.attachCpRowStored(projected.cpRows, sharedForBuild);
    orders = startup ? null : projected.ordersRows;
    orderSummary = startup ? null : (orderSummaryDataAllowed ? buildOrderSummaryRowsFromASAS(scopedCpSource, cpAntrepo, overridesForBuild, { logisticRows: cpAntrepo === ordersAntrepo ? [...projected.ordersRows, ...projected.cpRows] : projected.cpRows }) : []);
    overviewSummary = startup && orderSummaryDataAllowed ? buildOverviewSummaryRowsFromASAS(scopedCpSource, overridesForBuild) : null;
    const accessForBuiltRow = pageProjectionEditResolver(currentUser);
    (cp || []).forEach(row => { row._canEdit = Boolean(accessForBuiltRow(row)); });
    (orders || []).forEach(row => { row._canEdit = false; });
    (orderSummary || []).forEach(row => { row._canEdit = Boolean(accessForBuiltRow(row)); });
    collectionCatalogs = startup ? null : (cpDataAllowed ? buildCollectionCatalogs(orders) : {});
    cpModelColumns = startup ? null : (cpDataAllowed ? loadModelConnections().items.flatMap(item => (item.cpColumns || []).map(col => ({...col, role:item.role, connectionId:item.id, connectionName:item.name || item.catalog || item.server}))) : []);
    // Eski sürümden gelen kullanıcı snapshot'ı ilk kez açıldıysa hazır başlangıç
    // projeksiyonunu aynı istek içinde üret. Bir sonraki giriş raw snapshot'ı açmaz.
    const ctx = pageProjectionContext(currentUser);
    const projections = {};
    if (startup) projections.overview = { rows: overviewSummary || [] };
    else {
      projections.cp = { rows: cp, cpModelColumns };
      projections['collection-catalog'] = { catalogs: collectionCatalogs, catalogSchemaVersion: COLLECTION_CATALOG_SCHEMA_VERSION };
      projections.overview = { rows: buildOverviewSummaryRowsFromASAS(scopedCpSource, overridesForBuild) };
      projections.orders = { rows: orders || [] };
      projections['order-summary'] = { rows: orderSummary || [] };
    }
    try {
      await pageProjectionCache.writeGeneration(id, { contextHash: ctx.contextHash, sourceLoadedAt: active.loadedAt || null, projections, extra: { runtimeMeta: pageCacheRuntimeMeta(active),sourceRevisionKey:projectionSourceRevision(active) } });
    } catch (cacheError) { logRuntimeFailure('pageProjectionCacheWrite', cacheError); }
  }

  const sharedOverrides = loadOverrides();
  const sourceOverrides = active.cpupdateOverrides && typeof active.cpupdateOverrides === 'object'
    ? active.cpupdateOverrides : { submap: {}, suppfobmap: {}, suppfobmetamap: {} };
  const overrides = {
    ...sharedOverrides,
    submap: { ...(sourceOverrides.submap || {}), ...(sharedOverrides.submap || {}) },
    suppfobmap: { ...(sourceOverrides.suppfobmap || {}), ...(sharedOverrides.suppfobmap || {}) },
    suppfobmetamap: { ...(sourceOverrides.suppfobmetamap || {}), ...(sharedOverrides.suppfobmetamap || {}) },
  };
  const cpDataAllowed = !currentUser || ['overview','cp','orders','koleksiyon','shipping','source'].some(area => userAccess.hasArea(currentUser, area));
  const orderSummaryDataAllowed = !currentUser || ['overview','backlog','source'].some(area => userAccess.hasArea(currentUser, area));
  return {
    loadedAt: sourceFilterRequired ? null : active.loadedAt,
    hasCachedData: !sourceFilterRequired && Boolean(active.loadedAt),
    sourceFilterRequired,
    sourceFilterStatus: filterStatus,
    sourceFilterMessage: sourceFilterRequired ? sourceFilterReadinessMessage(filterStatus, 'tr') : '',
    sources: (() => { const value = { ...(active.sources || { asas: null, antrepo: null, lfl: null }) }; delete value.fabric; return value; })(),
    sourceFolder: sourceFolderForUser(id),
    cpupdateInfo: active.cpupdateInfo,
    fabricHeaderInfo: active.fabricHeaderInfo || null,
    merchHierarchyVersion: [active.merchHierarchy && active.merchHierarchy.builtAt || '', merchMasterRefresher.status().builtAt || ''].join('|'),
    antrepoHeaderInfo: active.antrepoHeaderInfo || null,
    antrepoSourceMode: ['database', 'dashboard'].includes(overrides.antrepoSourceMode) ? overrides.antrepoSourceMode : 'excel',
    asasSourceMode: overrides.asasSourceMode === 'database' ? 'database' : 'excel',
    asasFabricMode: overrides.asasFabricMode === 'separate' ? 'separate' : 'off',
    lflSourceMode: overrides.lflSourceMode === 'database' ? 'database' : 'excel',
    warnings: Array.isArray(active.refreshWarnings) ? active.refreshWarnings : [],
    warningDetails: [...new Map([
      ...(Array.isArray(active.refreshWarningDetails) ? active.refreshWarningDetails : []),
      ...(active.fabricHeaderInfo && Array.isArray(active.fabricHeaderInfo.warningDetails) ? active.fabricHeaderInfo.warningDetails : []),
    ].map(detail => [`${String(detail && detail.id || '')}\u0000${String(detail && detail.message || '')}`, detail])).values()],
    excelRefresh: active.excelRefresh || null,
    modelRefresh: sourceFilterRequired ? null : (active.modelRefresh || null),
    lastRefreshResult: active.lastRefreshResult || null,
    pricingRules: Array.isArray(overrides.pricingRules) ? overrides.pricingRules : [],
    licensorMerges: (({ split, entries }) => ({ split, entries }))(require('./lib/license-cards').licensorMergesOf(overrides)),
    transitRules: Array.isArray(overrides.transitRules) ? overrides.transitRules : [],
    nonDtrManufacturers: BLBusinessRules.normalizeManufacturerList(overrides.nonDtrManufacturers),
    landedMultipliers: overrides.landedMultipliers || { tr: 1.05, overseas: 1.11 },
    freightRates: BLFreight.normalizeSettings(overrides.freightRates),
    noteColumns: Array.isArray(overrides.noteColumnDefs) ? overrides.noteColumnDefs : [],
    importanceSettings: BLOrderImportance.normalizeSettings(overrides.importanceSettings),
    antrepoMatchRule: parseLib.normalizeAntrepoMatchRule(overrides.antrepoMatchRule),
    antrepoMatchConfig: parseLib.normalizeAntrepoMatchConfig(overrides.antrepoMatchConfig),
    storeRevisions: { overrides: Number(overrides._revision)||0, orders: Number(overrides._revisions&&overrides._revisions.orders)||0, suppFob: Number(overrides._revisions&&overrides._revisions.suppFob)||0, pricingRules: Number(overrides._revisions&&overrides._revisions.pricingRules)||0, transitRules: Number(overrides._revisions&&overrides._revisions.transitRules)||0, nonDtrManufacturers: Number(overrides._revisions&&overrides._revisions.nonDtrManufacturers)||0, landedMultipliers: Number(overrides._revisions&&overrides._revisions.landedMultipliers)||0, freightRates: Number(overrides._revisions&&overrides._revisions.freightRates)||0, antrepoMatchRule: Number(overrides._revisions&&overrides._revisions.antrepoMatchRule)||0, antrepoSourceMode: Number(overrides._revisions&&overrides._revisions.antrepoSourceMode)||0, asasSourceMode: Number(overrides._revisions&&overrides._revisions.asasSourceMode)||0, asasFabricMode: Number(overrides._revisions&&overrides._revisions.asasFabricMode)||0, lflSourceMode: Number(overrides._revisions&&overrides._revisions.lflSourceMode)||0, noteColumnDefs: Number(overrides._revisions&&overrides._revisions.noteColumnDefs)||0, importanceSettings: Number(overrides._revisions&&overrides._revisions.importanceSettings)||0, refreshHistory: Number(loadRefreshHistory(id)._revision)||0 },
    lflMeta: active.lflMeta || null,
    currentUser: currentUser ? userAccess.publicProfile(currentUser) : null,
    cp: startup ? null : (cpDataAllowed ? sharedAccessRows(cp, currentUser) : []),
    orders: startup ? null : (cpDataAllowed ? (orders || []) : []),
    orderSummary: startup ? null : (orderSummaryDataAllowed ? (orderSummary || []) : []),
    overviewSummary: startup ? (orderSummaryDataAllowed ? (overviewSummary || []) : []) : null,
    ordersDeferred: startup && cpDataAllowed,
    orderSummaryDeferred: startup && orderSummaryDataAllowed,
    cpDeferred: startup && cpDataAllowed,
    collectionCatalogs: startup ? null : (cpDataAllowed ? collectionCatalogs : {}),
    collectionCatalogsDeferred: startup && cpDataAllowed,
    cpModelColumns: startup ? null : (cpDataAllowed ? cpModelColumns : []),
    overviewDeferred: startup && !cached.hit && !sourceFilterRequired,
    pageCache: { hit: pageCacheHit, readMs: pageCacheReadMs, generation: pageCacheGeneration },
  };
}

// Ortak compute okuma bağlantısı (Faz 5). Koleksiyon kataloğu ve sayfa
// projeksiyonu bölümlerinin dışında tutulur; yalnız istek anında kullanılır.
function computeSourceBase(id){
  const active=cacheForUser(id),manifest=active.loadedAt?null:pageProjectionCache.loadManifest(id);
  return {active,manifest,key:manifest?.sourceRevisionKey||projectionSourceRevision(active.loadedAt?active:manifest?.runtimeMeta||active)};
}
function computeSourceToken(id){
  const base=computeSourceBase(id),known=publishedComputeSources.get(id);
  const sameCold=known&&!known.descriptor.replicaFile&&!known.descriptor.inlineSource&&!base.active?.loadedAt
    &&(!base.manifest?.sourceLoadedAt||!known.descriptor.loadedAt||String(base.manifest.sourceLoadedAt)===String(known.descriptor.loadedAt));
  if(known&&(known.key===base.key||sameCold))return known.descriptor.replicaFile||known.descriptor.inlineSource?known.descriptor.capability:known.guardToken||'disk:'+base.key;
  return 'disk:'+base.key;
}
function rememberComputeSource(id,runtime,descriptor){publishedComputeSources.set(id,{key:projectionSourceRevision(runtime),descriptor});}
function acceptComputedMetadata(profile,metadata,projectionKeys){
  if(!metadata?.loadedAt)return;
  const id=sourceUserId(profile),known=publishedComputeSources.get(id);if(!known||known.descriptor.replicaFile||known.descriptor.inlineSource)return;
  const descriptor=serverCompute().bindColdSource(known.descriptor,metadata.loadedAt,projectionKeys),active=cacheForUser(id);
  if(!active.loadedAt)Object.assign(active,metadata);
  Object.defineProperty(active,'_computeSourceDescriptor',{value:descriptor,enumerable:false,configurable:true});
  publishedComputeSources.set(id,{...known,key:projectionSourceRevision(metadata),descriptor});
}
async function computeSnapshotByteEstimate(id,metrics=null){
  if(Number.isSafeInteger(metrics?.uncompressedBytes)&&metrics.uncompressedBytes>0)return metrics.uncompressedBytes;
  // v2: gzip açık boyutu; v3: başlıktaki çözülmüş (v2 eşdeğeri) boyut. v3 açık
  // dosyası sözlük yüzünden ~%40 küçüktür, ISIZE işçi belleğini eksik tahmin ederdi.
  const {snapshotPath,snapshotByteEstimate}=require('./lib/model-snapshot'),file=snapshotPath(id);
  for(const candidate of [file,file+'.bak']){
    const bytes=await snapshotByteEstimate(candidate);
    if(bytes!=null)return Math.max(1024*1024,bytes);
  }
  return 1024*1024;
}
const sourceInfoCache=require('./lib/source-info-cache');
async function computeSourceFor(profile){
  const id=sourceUserId(profile),initial=cacheForUser(id);
  if(initial._computeSourcePreparing)await initial._computeSourcePreparing;
  if(coldComputeSourcesInFlight.has(id))return coldComputeSourcesInFlight.get(id);
  const base=computeSourceBase(id),known=publishedComputeSources.get(id);
  const sameCold=known&&!known.descriptor.replicaFile&&!known.descriptor.inlineSource&&!base.active.loadedAt
    &&(!base.manifest?.sourceLoadedAt||!known.descriptor.loadedAt||String(base.manifest.sourceLoadedAt)===String(known.descriptor.loadedAt));
  if(known&&(known.key===base.key||sameCold))return known.descriptor;
  const expected=computeSourceToken(id);
  const stale=()=>Object.assign(new Error('Kaynak sürümü değişti. / Source generation changed.'),{code:'COMPUTE_STALE_GENERATION',statusCode:409});
  const operation=(async()=>{
    const bytes=await computeSnapshotByteEstimate(id);if(computeSourceToken(id)!==expected)throw stale();
    // A projection manifest is not proof of the disk snapshot's identity after
    // a crash between snapshot save and projection publication. The worker
    // verifies the actual snapshot before its first descriptor is exposed.
    const descriptor=await serverCompute().coldSource({ownerId:id,generation:'disk:'+base.key,loadedAt:base.active.loadedAt||null,uncompressedBytes:bytes,replace:true});
    if(computeSourceToken(id)!==expected)throw stale();
    publishedComputeSources.set(id,{key:base.key,guardToken:expected,descriptor});let lease;
    try{
      // 8.0.36: aynı anlık görüntü dosyası (kimlik birebir aynı) için doğrulama sonucu yeniden
      // kullanılır; 569 MiB kaynak her projeksiyon anahtarı değişiminde ana iş parçacığında açılmaz.
      const infoCache=sourceInfoCache,fileIdentity=await infoCache.identity(id);
      let info=await infoCache.get(id,fileIdentity);
      if(!info){
        lease=await serverCompute().run('source-info',descriptor,{});
        info=lease.value;
        // Okuma sırasında dosya değiştiyse sonuç önbelleğe yazılmaz.
        if(fileIdentity&&await infoCache.identity(id)===fileIdentity)await infoCache.put(id,fileIdentity,info);
      }
      if(computeSourceToken(id)!==expected||cacheForUser(id)!==base.active)throw stale();
      acceptComputedMetadata(profile,info.runtimeMeta,info.sourceProjectionKeys);
      const verified=publishedComputeSources.get(id);if(verified?.descriptor.capability!==descriptor.capability)throw stale();
      // Already captured callers reject once on a recovered identity. Later
      // reads use its bound loadedAt and retain all normal generation checks.
      if(info.loadedAt&&base.manifest?.sourceLoadedAt&&String(info.loadedAt)!==String(base.manifest.sourceLoadedAt))verified.guardToken='disk:'+verified.key;
      return verified.descriptor;
    }catch(error){if(publishedComputeSources.get(id)?.descriptor.capability===descriptor.capability)publishedComputeSources.delete(id);throw error;}
    finally{lease?.release();}
  })();
  coldComputeSourcesInFlight.set(id,operation);
  try{return await operation;}finally{if(coldComputeSourcesInFlight.get(id)===operation)coldComputeSourcesInFlight.delete(id);}
}
// context: önceden hesaplanmış pageProjectionContext (satır kaydı aynı anın bağlamını iki kez hesaplamaz).
function computeReadContext(profile,context=pageProjectionContext(profile)){
  const shared=loadOverridesStamp(),day=new Date();
  return {...context,contextHash:stableHashValue([context.contextHash,shared._revision||0,shared._revisions||null,require('./lib/merch-calendar-store').fingerprint(),day.getFullYear(),day.getMonth(),day.getDate()])};
}
const computeReadGuard=createComputeReadGuard({sessionProfile:req=>userAccess.sessionProfile(req),profileById:id=>userAccess.profileById(id),
  hasArea:(profile,area)=>userAccess.hasArea(profile,area),contextFor:computeReadContext,accessFor:profile=>userAccess.computeAccessContext(profile),sourceTokenFor:computeSourceToken});
function computeParamsFor(profile,descriptor,task,parts={}){
  if(task==='source-info')return {};
  if(task==='cp-shared-edit-codes')return {codes:parts.codes,field:parts.field,access:userAccess.computeAccessContext(profile)};
  if(task==='cp-image-registry')return {...parts,access:userAccess.computeAccessContext(profile),overrides:{imagemap:loadOverrides().imagemap||{}}};
  const shared=loadOverrides();
  const data={...parts,access:profile?userAccess.computeAccessContext(profile):null,overrides:{...shared,antrepoMatchConfig:shared.antrepoSourceMode==='dashboard'?dashboardAntrepoMatchRule():shared.antrepoMatchConfig},
    mergeSourceOverrides:true,preferSourceAppliedHorizons:true,horizons:Object.fromEntries(['cp','orders','backlog'].map(target=>[target,effectiveHorizonForTarget(profile,target)])),
    cpAllowed:!profile||['overview','cp','orders','koleksiyon','shipping','source'].some(area=>userAccess.hasArea(profile,area)),summaryAllowed:!profile||['overview','backlog','source'].some(area=>userAccess.hasArea(profile,area)),
    cpModelColumns:loadModelConnections().items.flatMap(item=>(item.cpColumns||[]).map(col=>({...col,role:item.role,connectionId:item.id,connectionName:item.name||item.catalog||item.server}))),
    calendar:require('./lib/merch-calendar-store').publicProjection()};
  if(task.startsWith('backlog-')){
    data.headers=BACKLOG_TEMPLATE_HEADERS;
    data.sourceRevision=stableHashValue([descriptor.generation,computeReadContext(profile).contextHash]);
    data.rowsRevision=stableHashValue([data.sourceRevision,parts]);
  }
  return data;
}
const computeReads=createComputeReadService({compute:{run:(...args)=>serverCompute().run(...args)},guard:computeReadGuard,sourceFor:computeSourceFor,paramsFor:computeParamsFor});
async function prepareComputeBacklog(req){
  const lease=await computeReads.run(req,'backlog','source-info',{});let info;
  try{lease.assertBuild();info=lease.value;acceptComputedMetadata(req.currentUser,info.runtimeMeta,info.sourceProjectionKeys);lease.assertResponse();}finally{lease.release();}
  const shared=loadOverrides();
  if(!info.loadedAt){
    const id=sourceUserId(req),runtime=await ensureBacklogRuntime(id);
    if(runtime?.loadedAt)await saveRuntimeModelSnapshot(id,runtime);
  }
  if((shared.asasSourceMode!=='database'&&!info.asasSourceFields)
    ||(!['database','dashboard'].includes(shared.antrepoSourceMode)&&!info.antrepoSourceFields)){
    const id=sourceUserId(req);if(!cacheForUser(id).asasOrders)await ensureDataLoaded(id);await ensureBacklogSourceFields(id);
  }
}

// Mevcut (bellekteki) veriyi döner; hiç yüklenmemişse diskten okur (Excel'i YENİLEMEDEN,
// sadece dosyadaki mevcut değerleri okur — hızlıdır, sayfa açılışında kullanılır).
app.get('/api/data', async (req, res) => {
  const started = process.hrtime.bigint();
  try {
    await startupDataGate;
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (String(req.query.mode || '') === 'initial') noteWorkspaceOpened(req);
    const response = await buildResponse(req.currentUser, { startup: String(req.query.mode || '') === 'initial' });
    if (process.env.NODE_ENV !== 'production') {
      const totalMs = Number(process.hrtime.bigint() - started) / 1e6;
      res.set('Server-Timing', `total;dur=${totalMs.toFixed(1)}, page-cache;dur=${Number(response.pageCache && response.pageCache.readMs || 0).toFixed(1)}`);
    }
    sendDateSafeJson(res, response);
  } catch (err) { apiError(res, err, 'Ana veri yüklenemedi. Kaynak dosyaları ve klasör erişimini kontrol edin.'); }
});

// Hazır projection'ı disk/RAM'deki gzip buffer olarak doğrudan yollar. Bu yol
// cache hit'te sunucuda gunzip -> JSON.parse -> stringify -> gzip zincirini
// tamamen kaldırır; tarayıcı standart Content-Encoding desteğiyle yalnız bir kez
// ayrıştırır. Context hash kontrolü kullanıcı/yetki/horizon izolasyonunu korur.
const PAGE_PROJECTION_AREAS = Object.freeze({ cp:'cp', overview:'overview', orders:'orders', 'collection-catalog':'koleksiyon' });
const PAGE_PROJECTION_STALE_ATTEMPTS = 3;
const PAGE_PROJECTION_TARGETS = Object.freeze({ cp:['cp'], overview:['cp'], orders:['orders'], 'collection-catalog':['cp'] });
async function ensureComputedProjection(req,module,{legacy=false}={}){
  const area=PAGE_PROJECTION_AREAS[module];assertSourceFilters(PAGE_PROJECTION_TARGETS[module],req);
  const captured=computeReadGuard.capture(req,area),ctx=pageProjectionContext(captured.profile);
  const cached=await pageProjectionCache.readProjectionCompressed(ctx.id,module,ctx.contextHash);captured.assertResponse();
  if(cached&&pageProjectionMatchesRuntime(cached.manifest,cacheForUser(ctx.id),module)){
    if(!legacy)return {value:{buffer:cached.buffer,uncompressedBytes:cached.meta?.uncompressedBytes},metrics:{},manifest:cached.manifest,
      cacheState:cached.fallback?'fallback':'hit',assertResponse:captured.assertResponse,release(){}};
    const cachedModules={[module]:cached.buffer};let readMs=Number(cached.ms)||0;
    if(module==='orders'){
      const catalog=await pageProjectionCache.readProjectionCompressed(ctx.id,'collection-catalog',ctx.contextHash);
      if(catalog&&pageProjectionMatchesRuntime(catalog.manifest,cacheForUser(ctx.id),'collection-catalog')){cachedModules['collection-catalog']=catalog.buffer;readMs+=Number(catalog.ms)||0;}
    }
    captured.assertResponse();
    const envelope=await computeReads.run(req,area,'projection-envelope',{legacyModule:module,cachedGeneration:cached.manifest.activeGeneration},
      {payload:{cachedModules,metadata:cached.manifest.runtimeMeta||{},pageCache:{hit:true,readMs,generation:cached.manifest.activeGeneration}}});
    if(!envelope.value.needsRebuild)return {...envelope,manifest:cached.manifest,cacheState:'hit'};
    envelope.release();
  }
  const plan=await computeReads.run(req,area,'projection-plan',{projectionContextHash:ctx.contextHash,appVersion:APP_VERSION});
  let inputKeys;
  try{plan.assertBuild();acceptComputedMetadata(captured.profile,plan.value.sourceMeta,plan.value.sourceProjectionKeys);inputKeys=plan.value.inputKeys;plan.assertResponse();}
  finally{plan.release();}
  const modules=legacy&&module==='orders'?['orders','order-summary','collection-catalog']:[module];
  const lease=await computeReads.run(req,area,'projections',{modules,...(legacy?{legacyModule:module}:{}),...(module==='collection-catalog'?{catalogSource:'cp-overview'}:{})});
  try{
    lease.assertBuild();acceptComputedMetadata(captured.profile,lease.value.sourceMeta,lease.value.sourceProjectionKeys);
    const active=cacheForUser(ctx.id),{backlog:backlogInputKey,...moduleInputKeys}=inputKeys;
    const projections=Object.fromEntries(Object.entries(lease.value.compressed).map(([name,entry])=>[name,{buffer:Buffer.from(entry.buffer),uncompressedBytes:entry.uncompressedBytes}]));
    const manifest=await pageProjectionCache.writeCompressedGeneration(ctx.id,{contextHash:ctx.contextHash,sourceLoadedAt:active.loadedAt||null,projections,mergePrevious:true,assertCurrent:lease.assertBuild,
      extra:{runtimeMeta:pageCacheRuntimeMeta(active),sourceRevisionKey:projectionSourceRevision(active),sourceProjectionKeys:lease.value.sourceProjectionKeys,moduleInputKeys,backlogInputKey}});
    lease.assertResponse();
    return {...lease,value:legacy?lease.value.response:lease.value.compressed[module],manifest,cacheState:'miss'};
  }catch(error){lease.release();throw error;}
}
function sendCompressedPageProjection(res, cached) {
  res.status(200);
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('Content-Encoding', 'gzip');
  res.set('Vary', 'Accept-Encoding');
  res.set('Content-Length', String(cached.buffer.length));
  res.set('X-Page-Cache', cached.fallback ? 'fallback' : 'hit');
  res.set('X-Page-Cache-Generation', String(cached.manifest && cached.manifest.activeGeneration || ''));
  if (process.env.NODE_ENV !== 'production') {
    res.set('Server-Timing', `page-cache-read;dur=${Number(cached.ms || 0).toFixed(1)}, disk;dur=${Number(cached.diskReadMs || 0).toFixed(1)}`);
  }
  return res.end(cached.buffer);
}
/* FOB sonrası gerçekleşen paketi (Siparişler). Tarayıcı yalnız bir FOB sonrası
   sütunu görünürken ister ve satırlarına public/postfob-orders-view.js attach ile
   ekler. 204: yetki yok ya da henüz veri yok (ikisi de "boş" demektir; yetkisiz
   kullanıcı veri olup olmadığını öğrenmez). */
app.get('/api/orders-postfob', userAccess.requireArea('orders'), async (req, res) => {
  try {
    const packed = await postfobOrdersPackFor(req.currentUser);
    res.set('Cache-Control', 'no-store');
    if (!packed) return res.status(204).end();
    res.status(200);
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Encoding', 'gzip');
    res.set('Vary', 'Accept-Encoding');
    res.set('Content-Length', String(packed.buffer.length));
    res.set('X-Postfob-Revision', packed.revision);
    return res.end(packed.buffer);
  } catch (err) { apiError(res, err, 'FOB sonrası verisi okunamadı. / Post-FOB data could not be read.'); }
});
/* FOB sonrası arka plan yenilemesinin durumu (küçük; veri içermez). Ekran
   yenileme bittikten sonra 'running' bitene kadar seyrek sorar, bitince
   Siparişler'i yeniden okur. */
app.get('/api/orders-postfob/status', userAccess.requireArea('orders'), async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json(await postfobOrdersStatusFor(req.currentUser)); }
  catch (err) { apiError(res, err, 'FOB sonrası durumu okunamadı. / Post-FOB status could not be read.'); }
});
app.get('/api/page-projection/:module', async (req, res) => {
  try {
    const module = String(req.params.module || ''), area = PAGE_PROJECTION_AREAS[module];
    if (!area) return res.status(404).json({ error:'Bilinmeyen page projection.', code:'PAGE_PROJECTION_UNKNOWN' });
    if (!userAccess.hasArea(req.currentUser, area)) return res.status(403).json({ error:'Bu alana erişim yetkiniz yok.', code:'AREA_FORBIDDEN' });
    const filterStatus = sourceFilterReadiness(PAGE_PROJECTION_TARGETS[module], req);
    if (!filterStatus.ready) return res.status(409).json({ error:sourceFilterReadinessMessage(filterStatus, 'tr'), code:'SOURCE_FILTER_REQUIRED', sourceFilterStatus:filterStatus });
    // Okuma sürerken kayıt/senkron yazımı veri sürümünü değiştirirse guard
    // COMPUTE_STALE_GENERATION fırlatır. Bu kalıcı bir hata değildir: yanıt
    // henüz yazılmadığı için güncel sürümle sınırlı sayıda yeniden okunur.
    for (let attempt = 1; ; attempt += 1) {
      try {
        const lease=await ensureComputedProjection(req,module);
        return sendComputedResponse(req,res,lease,{headers:{'X-Page-Cache':lease.cacheState,'X-Page-Cache-Generation':lease.manifest?.activeGeneration||''}});
      } catch (err) {
        if (err?.code !== 'COMPUTE_STALE_GENERATION' || attempt >= PAGE_PROJECTION_STALE_ATTEMPTS || res.headersSent || req.aborted) throw err;
      }
    }
  } catch (err) {
    if (err?.code === 'COMPUTE_STALE_GENERATION') return apiError(res, err, 'Veri okunurken güncellendi; ekranı yeniden deneyin.');
    apiError(res, err, 'Hazır ekran önbelleği okunamadı.');
  }
});

// Hazır CP önbelleğiyle gelen satırlar için paylaşılan alan düzenleme yetkisi
// (/api/data/cp'deki sharedAccessRows ile aynı karar). Yazma uçları yetkiyi
// ayrıca denetler; bu yalnız arayüzün doğru kilitlenmesi içindir.
// İstemci yalnız elindeki CP satırlarının sipariş kodlarını gönderir; yanıt onların
// kilitli alt kümesidir (kapsam dışı kod açığa çıkmaz).
const CP_SHARED_EDIT_MAX_CODES = 200000;
// Orders salt okunur projeksiyonunda önem etiketi için alan bazlı izin. Aynı
// korumalı worker görevini kullanır; yazma ucu yetkiyi ayrıca canlı denetler.
app.post('/api/orders-importance-edit', userAccess.requireArea('orders'), express.json({ limit: '8mb' }), async (req, res) => {
  try {
    const codes = Array.isArray(req.body && req.body.codes) ? req.body.codes : [];
    if (codes.length > CP_SHARED_EDIT_MAX_CODES) return res.status(413).json({ ok:false, code:'ORDERS_IMPORTANCE_EDIT_TOO_MANY', error:'Çok fazla sipariş kodu.', errorEn:'Too many order codes.' });
    const lease=await computeReads.run(req,'orders','cp-shared-edit-codes',{codes,field:'importance'},{cache:false});
    return sendComputedResponse(req,res,lease);
  } catch (err) { apiError(res, err, 'Sipariş önem etiketi yetkisi okunamadı. / Order importance edit access could not be read.'); }
});
app.post('/api/cp-shared-edit', userAccess.requireArea('cp'), express.json({ limit: '8mb' }), async (req, res) => {
  try {
    const codes = Array.isArray(req.body && req.body.codes) ? req.body.codes : [];
    if (codes.length > CP_SHARED_EDIT_MAX_CODES) return res.status(413).json({ ok:false, code:'CP_SHARED_EDIT_TOO_MANY', error:'Çok fazla sipariş kodu.', errorEn:'Too many order codes.' });
    const lease=await computeReads.run(req,'cp','cp-shared-edit-codes',{codes},{cache:false});
    return sendComputedResponse(req,res,lease);
  } catch (err) { apiError(res, err, 'Paylaşılan alan yetkisi okunamadı.'); }
});

const pageProjectionBuildInFlight = new Map();
async function storeOnDemandProjection(currentUser, ctx, module, value, runtime) {
  const manifest=pageProjectionCache.loadManifest(ctx.id);
  let saved=manifest&&pageProjectionMatchesRuntime(manifest,runtime)
    ?await pageProjectionCache.writeProjection(ctx.id,module,ctx.contextHash,value):null;
  if (!saved) {
    await pageProjectionCache.writeGeneration(ctx.id, {
      contextHash:ctx.contextHash, sourceLoadedAt:runtime.loadedAt || null,
      projections:{ [module]:value }, extra:{ runtimeMeta:pageCacheRuntimeMeta(runtime),sourceRevisionKey:projectionSourceRevision(runtime) },
    });
  }
  return value;
}
app.get('/api/data/overview', userAccess.requireArea('overview'), async (req, res) => {
  try {
    const lease=await ensureComputedProjection(req,'overview',{legacy:true});
    return sendComputedResponse(req,res,lease);
  } catch (err) { apiError(res, err, 'Genel Bakış verisi yüklenemedi.'); }
});
app.get('/api/data/cp', userAccess.requireArea('cp'), async (req, res) => {
  try {
    const lease=await ensureComputedProjection(req,'cp',{legacy:true});
    return sendComputedResponse(req,res,lease);
  } catch (err) { apiError(res, err, 'CP verisi yüklenemedi.'); }
});

/* CP'nin hazır gzip projection'ı görsel linklerini eski bir snapshot'tan
   taşıyabilir. Burada yalnız o kullanıcının CP projection'ındaki PLM+renk
   anahtarları döner; tüm imagemap veya görsel dosyaları sızdırılmaz.
   PLM/ASAS erişimi yoktur. */
app.get('/api/model-images/registry/cp', userAccess.requireArea('cp'), async (req, res) => {
  let cp;
  try {
    cp=await ensureComputedProjection(req,'cp');cp.assertResponse();
    const lease=await computeReads.run(req,'cp','cp-image-registry',{cachedGeneration:cp.manifest.activeGeneration},
      {payload:{cachedCp:cp.value.buffer}});
    return sendComputedResponse(req,res,lease);
  } catch (err) { apiError(res, err, 'CP model image registry could not be loaded.'); }
  finally{cp?.release();}
});

/* Koleksiyon karşılığı: CP kapsamlı kaydıyla aynı sözleşme ({imagemap, scopeKeys}).
   Yalnız erişilebilen sahibin Koleksiyon satırlarındaki PLM+renk anahtarları
   döner; tüm imagemap veya görsel baytı taşınmaz. Canlı `model-images`
   sinyalinden sonra açık Koleksiyon görünümü kanonik kaydını buradan tazeler. */
app.get('/api/model-images/registry/collection/:ownerId', userAccess.requireArea('koleksiyon'), async (req, res) => {
  try {
    await refreshCollectionPermissionScope();
    const ownerId = canonicalCollectionOwner(String(req.params.ownerId || ''));
    if (!userAccess.collectionAccessLevel(req.currentUser, ownerId)) return res.status(403).json({ error:'Bu Koleksiyon sayfasına erişim yetkiniz bulunmuyor.', code:'COLLECTION_ACCESS_DENIED' });
    const rows = (loadWorkspace(ownerId).rows || []).map(row => ({ 'PLM ID': row && row.plmId, 'C.Code': row && row.colourCode }));
    const scoped = scopedCpImageRegistry(rows, loadOverrides().imagemap || {});
    // Kaydı olan kapsam anahtarları yanıttaki anahtarların tabanından türetilir;
    // yalnız kaydı olmayanlar gönderilir (30k satırda yanıt yarıya iner, anlam aynı).
    const filled = new Set(Object.keys(scoped.imagemap).map(key => { const at = key.indexOf('|name:'); return at >= 0 ? key.slice(0, at) : key; }));
    res.set('Cache-Control', 'no-store').json({ ok:true, ownerId, imagemap: scoped.imagemap, emptyScopeKeys: scoped.scopeKeys.filter(key => !filled.has(key)) });
  } catch (err) { apiError(res, err, 'Koleksiyon görsel kaydı okunamadı.'); }
});

app.get('/api/data/collection-catalog', userAccess.requireArea('koleksiyon'), async (req, res) => {
  try {
    const lease=await ensureComputedProjection(req,'collection-catalog',{legacy:true});
    return sendComputedResponse(req,res,lease);
  } catch (err) { apiError(res, err, 'Koleksiyon filtre kataloğu yüklenemedi.'); }
});

/* Koleksiyon ana veri kataloğu: License/Category/Country/Season/Line/
   Manufacturer/Product Main Definition seçenekleri ASAS veri modelinden
   ufuk/kaynak filtresi uygulanmadan okunur (bkz. lib/collection-master-catalog).
   GET yerel anlık görüntüyü hemen döner ve eskimişse arka planda tazeler;
   POST beklenerek tazeler ve alan başına sonucu bildirir. */
const collectionMasterCatalog = collectionMasterCatalogLib.createMasterCatalogStore({
  file: path.join(SERVER_DATA_ROOT, 'collection-master-catalog.json'),
  runModelRows: options => modelQuery.runModelRows(options),
  loadConnections: () => loadModelConnections().items,
  transforms: { country: parseLib.countryEN },
  writeJson: atomicWriteJson,
  logFailure: logRuntimeFailure,
});
app.get('/api/collection-master-catalog', userAccess.requireArea('koleksiyon'), (req, res) => {
  try {
    const snapshot = collectionMasterCatalog.load();
    const refreshing = collectionMasterCatalog.refreshInBackgroundIfStale(snapshot) || collectionMasterCatalog.isRefreshing();
    res.set('Cache-Control', 'no-store').json({ ok: true, ...snapshot, refreshing });
  } catch (err) { apiError(res, err, 'Koleksiyon ana veri kataloğu okunamadı.'); }
});
app.post('/api/collection-master-catalog/refresh', userAccess.requireArea('koleksiyon'), express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const snapshot = await collectionMasterCatalog.refresh();
    userAccess.appendAudit(req.currentUser, 'COLLECTION_MASTER_CATALOG_REFRESH', 'asas', Object.fromEntries(snapshot.fields.map(field => [field.key, field.count])));
    res.set('Cache-Control', 'no-store').json({ ok: true, ...snapshot, refreshing: false });
  } catch (err) { apiError(res, err, 'Koleksiyon ana veri kataloğu ASAS’tan tazelenemedi.'); }
});

// Historical Orders is the largest projection. It is not needed on Overview or CP,
// so build and transfer it only when the user opens the Orders page.
app.get('/api/data/orders', userAccess.requireArea('orders'), async (req, res) => {
  try {
    const id = sourceUserId(req), filterStatus = sourceFilterReadiness(['orders'], req);
    if (!filterStatus.ready) {
      return sendDateSafeJson(res, {
        orders: [], collectionCatalogs: {}, sourceFilterRequired: true,
        sourceFilterStatus: filterStatus,
        sourceFilterMessage: sourceFilterReadinessMessage(filterStatus, 'tr'),
      });
    }
    const lease=await ensureComputedProjection(req,'orders',{legacy:true});
    return sendComputedResponse(req,res,lease);
  } catch (err) { apiError(res, err, 'Siparişler verisi yüklenemedi.'); }
});

// Backlog raporunu farklı retail tarih aralığı / buyer grup / gruplama boyutlarıyla
// yeniden hesaplar (dosyaları tekrar okumaz, bellekteki son veriyi kullanır — hızlıdır).
const backlogSourceFieldsInFlight = new Map();
const backlogQueryCache=require('./lib/backlog-query-cache').createBacklogQueryCache();
function rowsHaveSourceFields(rows) {
  return Array.isArray(rows) && rows.some(row => row && row._sourceFields && Object.keys(row._sourceFields).length);
}
function antrepoHasSourceFields(map) {
  if (!map || typeof map !== 'object') return false;
  return Object.keys(map).some(key => {
    const value = map[key], rows = Array.isArray(value) ? value : [value];
    return rowsHaveSourceFields(rows);
  });
}
async function ensureBacklogSourceFields(value) {
  const id = sourceUserId(value);
  if (backlogSourceFieldsInFlight.has(id)) return backlogSourceFieldsInFlight.get(id);
  const job = (async () => {
    const runtime = cacheForUser(id), overrides = effectiveOverridesForUser(id);
    const asasRows = ordersForTarget(runtime, 'backlog', overrides);
    const antrepoMap = antrepoForTarget(runtime, 'backlog');
    const asasMode = overrides.asasSourceMode === 'database' ? 'database' : 'excel';
    const antrepoMode = ['database', 'dashboard'].includes(overrides.antrepoSourceMode) ? overrides.antrepoSourceMode : 'excel';
    let changed = false;
    if (asasMode === 'excel' && !rowsHaveSourceFields(asasRows)) {
      try {
        const parsed = await loadAsasFromExcel(id, overrides.antrepoMatchConfig, { refreshBeforeRead: false });
        runtime.asasOrdersByTarget = { ...(runtime.asasOrdersByTarget || {}), backlog: parsed.orders };
        changed = true;
      } catch (err) { console.warn(`[backlog] ASAS ham başlıkları hazırlanamadı (${id}):`, err.message); }
    }
    if (antrepoMode === 'excel' && !antrepoHasSourceFields(antrepoMap)) {
      try {
        const parsed = await loadAntrepoFromExcel(id, overrides.antrepoMatchConfig, { refreshBeforeRead: false });
        runtime.antrepoMapByTarget = { ...(runtime.antrepoMapByTarget || {}), backlog: parsed.map };
        runtime.antrepoHeaderInfo = parsed.meta || runtime.antrepoHeaderInfo;
        changed = true;
      } catch (err) { console.warn(`[backlog] Antrepo ham başlıkları hazırlanamadı (${id}):`, err.message); }
    }
    if (changed) await saveRuntimeModelSnapshot(id, runtime);
  })().finally(() => backlogSourceFieldsInFlight.delete(id));
  backlogSourceFieldsInFlight.set(id, job);
  return job;
}

app.get('/api/backlog', userAccess.requireArea('backlog'), async (req, res) => {
  try {
    const filterStatus=sourceFilterReadiness(['backlog'],req),q=req.query;
    let dimFilters={};try{dimFilters=JSON.parse(q.dimFilters||'{}');}catch{}
    const options={retailFrom:q.retailFrom||'',retailTo:q.retailTo||'',inStoreFrom:q.inStoreFrom||'',inStoreTo:q.inStoreTo||'',exFactoryFrom:q.exFactoryFrom||'',exFactoryTo:q.exFactoryTo||'',buyerGrup:q.buyerGrup||'',groupBy:String(q.groupBy||'').split(',').filter(Boolean),dimFilters,analysisFilters:q.analysisFilters,antrepoFrom:q.antrepoFrom||'',antrepoTo:q.antrepoTo||'',antrepoDateLevels:String(q.antrepoDateLevels||'').split(',').filter(Boolean),lazyDimensions:q.lazyDimensions==='1',valueDimensions:String(q.valueDimensions||'').split(',').filter(Boolean)};
    if(!filterStatus.ready){
      const emptyReport=buildBacklogGrouped([],{},loadOverrides(),options);
      return sendDateSafeJson(res,{...emptyReport,sourceFilterRequired:true,sourceFilterStatus:filterStatus,sourceFilterMessage:sourceFilterReadinessMessage(filterStatus,'tr')});
    }
    await prepareComputeBacklog(req);
    const lease=await computeReads.run(req,'backlog','backlog-grouped',{options,pageCache:{hit:false}});
    return sendComputedResponse(req,res,lease);
  }catch(err){apiError(res,err,'Backlog raporu hesaplanamadı.');}
});


const BACKLOG_TEMPLATE_HEADERS = [
  'Sezon','Sipariş Yerleştirme MerchTarih','Siparişin Üretildiği Ülke','Buyer','Buyer Grup (TR)','Lisans','Üretici','Alt Üretici','Line','Ürün Klasman','Sipariş Kod','Özel Kod 1','Model Adı','Renk Kod','Renk','Orijinal Exfactory Merch Ay','Orijinal Exfactory Merch Tarih','Retail Depo Merch Yil Ay','Retail Depo Tarih Yıl Ay Gün','Model Bütçe Merch Yil Ay','Model Bütçe Tarih Yıl Ay Gün','Model Bütçe Yil Hafta','Retail Depo Merch Yil Hafta','Net Alım Sipariş Miktarı','Adet','Gelen Alım Sipariş Miktarı Merkez Sevke Hazır Depo','Kalan Alım Sipariş Miktarı','FOB Fiyatı','Net Gelen Alım Sipariş Miktarı','Kalan Alım Sipariş Miktarı_Merkez Sevke Hazır Depo','GÜNCEL DURUM\n(STATUS)','REVİZE YÜKLEME TARİHİ\n(EX-FACTORY)','ANTREPO GİRİŞ TARİHİ','YÜKLEME TİPİ','ANTREPO-RETAIL','ÖNEM ETİKETİ\n(IMPORTANCE)','RİSK\n(PRIORITY)','buying note'
];

// Backlog Excel Ayarları'ndaki "Sütun Ekle" kataloğu. Kaynak of truth AKTİF ASAS /
// Antrepo kaynağının GERÇEK sütun başlıklarıdır: katalog burada her istekte ham
// _sourceFields başlıklarından yeniden üretilir, bu yüzden veritabanı şemasına yeni
// bir sütun geldiğinde uygulama koduna hiçbir isim eklemek gerekmez.
// /api/backlog yanıtındaki customDimensions'a güvenilmez; o yanıt sayfa cache'inden
// (ham başlıklar hazırlanmadan önce yazılmış olabilir) veya kaynak filtresi hazır
// değilken boş raporla dönebilir.
app.get('/api/backlog-source-columns', userAccess.requireArea('backlog'), async (req,res)=>{
  try{
    assertSourceFilters(['backlog'],req);await prepareComputeBacklog(req);
    const lease=await computeReads.run(req,'backlog','backlog-source-columns',{});
    return sendComputedResponse(req,res,lease);
  }catch(err){apiError(res,err,'Backlog kaynak sütunları listelenemedi.');}
});

/* Backlog detay satırları kısa süreli bellek önbelleği.
   Genel Bakış açılışta aynı Backlog sorgusunu üç ayrı widget'tan (akış haritası,
   Backlog özeti, teslim analizi) istiyor; her biri tüm Backlog'u baştan
   hesaplayıp olay döngüsünü saniyelerce kilitliyordu. Anahtar; kaynak satır
   ve antrepo nesnelerinin kimliği (yenilemede değişir), override revizyonu,
   kullanıcı kapsamı/IAM revizyonu, gün ve sorgunun tamamıdır. Herhangi bir
   girdi değişince anahtar da değişir; TTL yalnız bellek tavanıdır. */
const BACKLOG_ROWS_CACHE_MS=60*1000,BACKLOG_ROWS_CACHE_MAX=12;
const backlogRowsCache=new Map(),backlogObjectIds=new WeakMap();let backlogObjectSeq=0;
const backlogCatalogCache=new Map();
// Nesne kimlik sayaçları süreç başına sıfırlanır; revizyon süreçler arası çakışmasın.
const BACKLOG_ROWS_PROCESS_NONCE=crypto.randomBytes(8).toString('hex');
function backlogObjectIdentity(value){
  if(!value||typeof value!=='object')return '0';
  let id=backlogObjectIds.get(value);if(!id){id=String(++backlogObjectSeq);backlogObjectIds.set(value,id);}return id;
}
function backlogRowsCacheKey(id,active,overrides,profile,parts){
  const day=new Date();
  return JSON.stringify([id,backlogObjectIdentity(active&&active.asasOrdersByTarget&&Array.isArray(active.asasOrdersByTarget.backlog)?active.asasOrdersByTarget.backlog:active&&active.asasOrders),
    backlogObjectIdentity(antrepoForTarget(active,'backlog')),backlogObjectIdentity(active&&active.cpupdateOverrides),
    overrides&&overrides._revision,overrides&&overrides._revisions||null,overrides&&overrides.antrepoSourceMode||'',
    profile&&profile.id||'',profile&&profile.accessRevision||0,userAccess.localIamRevision(),
    require('./lib/merch-calendar-store').fingerprint(),
    `${day.getFullYear()}-${day.getMonth()+1}-${day.getDate()}`,parts]);
}
function cachedBacklogTemplateRows(key,compute){
  const now=Date.now();
  for(const [entryKey,entry] of backlogRowsCache)if(now-entry.at>BACKLOG_ROWS_CACHE_MS)backlogRowsCache.delete(entryKey);
  const hit=backlogRowsCache.get(key);if(hit)return hit.rows;
  const rows=compute();
  backlogRowsCache.set(key,{at:now,rows});
  while(backlogRowsCache.size>BACKLOG_ROWS_CACHE_MAX)backlogRowsCache.delete(backlogRowsCache.keys().next().value);
  return rows;
}


// Only these Backlog reads opt into consumer cancellation. IncomingMessage
// 'close' also fires for a normally received GET; use response completion instead.
function backlogReadConsumer(req,res){
  const controller=new AbortController();
  const dispose=()=>{req.removeListener('aborted',abort);res.removeListener('close',closed);res.removeListener('finish',dispose);};
  const abort=()=>{controller.abort();dispose();};
  const closed=()=>{if(!res.writableFinished)abort();else dispose();};
  req.once('aborted',abort);res.once('close',closed);res.once('finish',dispose);
  if(req.aborted||res.destroyed)abort();
  return {signal:controller.signal,dispose};
}

app.get('/api/backlog-export', userAccess.requireArea('backlog'), async (req,res)=>{
  const consumer=backlogReadConsumer(req,res);
  try{
    assertSourceFilters(['backlog'],req);await prepareComputeBacklog(req);
    if(consumer.signal.aborted)return;
    const q=req.query;let dimFilters={};try{dimFilters=JSON.parse(q.dimFilters||'{}');}catch{}
    const options={retailFrom:q.retailFrom,retailTo:q.retailTo,inStoreFrom:q.inStoreFrom,inStoreTo:q.inStoreTo,exFactoryFrom:q.exFactoryFrom,exFactoryTo:q.exFactoryTo,buyerGrup:q.buyerGrup,groupBy:String(q.groupBy||'').split(',').filter(Boolean),dimFilters,analysisFilters:q.analysisFilters,antrepoFrom:q.antrepoFrom,antrepoTo:q.antrepoTo,antrepoDateLevels:q.antrepoDateLevels?String(q.antrepoDateLevels).split(',').filter(Boolean):undefined};
    const json=q.format==='json',task=json?'backlog-export':'backlog-workbook';
    const lease=await computeReads.run(req,'backlog',task,{options,sourceColumns:String(q.sourceColumns||'').split(',').map(value=>value.trim()).filter(Boolean),previewLimit:Math.min(500,Math.max(0,Number(q.previewLimit)||0)),includeSourceDetails:q.includeSourceDetails==='1',mapProjection:q.projection==='global-flow'},{cache:json,signal:consumer.signal});
    if(json)return sendComputedResponse(req,res,lease);
    const d=new Date(),pad=value=>String(value).padStart(2,'0'),filename=`Backlog_Report_${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.xlsx`;
    return sendComputedResponse(req,res,lease,{contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',filename,gzip:false});
  }catch(err){if(!consumer.signal.aborted)apiError(res,err,'Backlog Excel raporu oluşturulamadı.');}finally{consumer.dispose();}
});

app.get('/api/backlog-filter-values',userAccess.requireArea('backlog'),async(req,res)=>{
  const consumer=backlogReadConsumer(req,res);
  try{
    assertSourceFilters(['backlog'],req);await prepareComputeBacklog(req);
    if(consumer.signal.aborted)return;
    let dimFilters={};try{dimFilters=JSON.parse(req.query.dimFilters||'{}');}catch{}
    const options={...req.query,dimFilters,analysisFilters:undefined};
    const lease=await computeReads.run(req,'backlog','backlog-filter-values',{options,field:String(req.query.field||'')},{signal:consumer.signal});
    return sendComputedResponse(req,res,lease);
  }catch(err){if(!consumer.signal.aborted)apiError(res,err,'Backlog filtre değerleri hazırlanamadı.');}finally{consumer.dispose();}
});

// Backlog pivot'unda bir düğüme tıklanınca veya CP/Siparişler sayfasında seçili
// siparişler için rapor istendiğinde aynı operasyon satırı detayını döner.
app.post('/api/backlog-map-details', userAccess.requireArea('backlog'), async (req,res)=>{
  try{
    const body=req.body||{},items=body.identities;
    if(!Array.isArray(items)||!items.length||items.length>5000||typeof body.sourceRevision!=='string'||body.sourceRevision.length>256)
      return res.status(400).json({code:'BACKLOG_SELECTION_INVALID',error:'Geçersiz harita detay seçimi.',errorEn:'Invalid map detail selection.'});
    const identities=items.map(item=>({orderCode:item?.orderCode,modelName:item?.modelName,colourCode:item?.colourCode}));
    if(identities.some(item=>Object.values(item).some(value=>!['string','number'].includes(typeof value)||!String(value).trim()||String(value).length>512)))
      return res.status(400).json({code:'BACKLOG_SELECTION_INVALID',error:'Geçersiz sipariş kimliği.',errorEn:'Invalid order identity.'});
    assertSourceFilters(['backlog'],req);await prepareComputeBacklog(req);
    const lease=await computeReads.run(req,'backlog','backlog-map-details',{target:'backlog',selector:{identities},expectedSourceRevision:body.sourceRevision,includeSourceDetails:true});
    return sendComputedResponse(req,res,lease);
  }catch(err){apiError(res,err,'Harita detayları alınamadı.');}
});
app.post('/api/backlog-detail', userAccess.requireAnyArea('backlog','cp','orders'), async (req, res) => {
  try {
    const body = req.body || {};
    const selectionRequest = Array.isArray(body.identities) && body.identities.length > 0;
    const sourceTarget = selectionRequest && body.sourceTarget === 'orders' ? 'orders' : (selectionRequest ? 'cp' : 'backlog');
    if (!req.currentUser || !userAccess.hasArea(req.currentUser, sourceTarget)) {
      return res.status(403).json({ error: 'Bu Backlog detay kaynağına erişim yetkiniz bulunmuyor.', code: 'ACCESS_AREA_REQUIRED' });
    }
    assertSourceFilters([sourceTarget], req);
    const id=sourceUserId(req),runtime=cacheForUser(id);
    if (!runtime.asasOrders) await ensureDataLoaded(id);
    if (sourceTarget === 'backlog') await ensureBacklogSourceFields(id);
    const active=cacheForUser(id),overrides = effectiveOverridesForUser(id);
    // v4.32: düğüm YOLU + pivotun filtre seçenekleri gönderilir; sunucu aynı ağacı
    // kurup o düğümün satırlarını döner. CP/Siparişler seçimi tam
    // Sipariş Kod + Model Adı + Renk Kod kimlikleriyle çözülür.
    let selector;
    if (selectionRequest) {
      const identities=body.identities.slice(0,5000).map(item=>({
        orderCode:item && item.orderCode,
        modelName:item && item.modelName,
        colourCode:item && item.colourCode,
      }));
      selector={identities};
    } else if (body.path != null) {
      let dimFilters = body.dimFilters;
      if (typeof dimFilters === 'string') { try { dimFilters = JSON.parse(dimFilters); } catch (e) { dimFilters = {}; } }
      const list = value => (Array.isArray(value) ? value : (value ? String(value).split(',') : [])).filter(Boolean);
      selector = {
        path: String(body.path),
        analysisFilters: body.analysisFilters,
        retailFrom: body.retailFrom || '', retailTo: body.retailTo || '',
        inStoreFrom: body.inStoreFrom || '', inStoreTo: body.inStoreTo || '',
        exFactoryFrom: body.exFactoryFrom || '', exFactoryTo: body.exFactoryTo || '',
        antrepoFrom: body.antrepoFrom || '', antrepoTo: body.antrepoTo || '',
        buyerGrup: list(body.buyerGrup),
        groupBy: list(body.groupBy),
        antrepoDateLevels: list(body.antrepoDateLevels),
        dimFilters: dimFilters && typeof dimFilters === 'object' ? dimFilters : {},
      };
    } else if (Array.isArray(body.ocodes) && body.ocodes.length) {
      selector = body.ocodes;
    } else {
      return res.status(400).json({ error: 'path, identities veya ocodes zorunlu.' });
    }
    sendDateSafeJson(res, {
      headers: BACKLOG_TEMPLATE_HEADERS,
      rows: buildBacklogDetailRows(
        ordersForTarget(active, sourceTarget, overrides),
        antrepoForTarget(active, sourceTarget),
        overrides,
        selector,
        {includeInternalMeta:true}
      )
    });
  } catch (err) { apiError(res, err, 'Backlog detayları alınamadı.'); }
});

app.get('/api/refresh-history', userAccess.requireArea('source'), (req, res) => {
  try { sendDateSafeJson(res, loadRefreshHistory(sourceUserId(req))); }
  catch (err) { apiError(res, err, 'ASAS & ANTREPO geçmişi okunamadı.'); }
});
app.delete('/api/refresh-history', userAccess.requireArea('source'), (req, res) => {
  try { sendDateSafeJson(res, clearRefreshHistory(requestRevision(req), sourceUserId(req))); }
  catch (err) { apiError(res, err, 'ASAS & ANTREPO geçmişi tamamen silinemedi.'); }
});
app.delete('/api/refresh-history/:id', userAccess.requireArea('source'), (req, res) => {
  try { sendDateSafeJson(res, deleteRefreshHistory(req.params.id, requestRevision(req), sourceUserId(req))); }
  catch (err) { apiError(res, err, 'ASAS & ANTREPO geçmişi kaydı silinemedi.'); }
});


// Hedefe göre veri kümesi. Bir bağlantı CP, Siparişler ve Backlog için ayrı kapsamlar
// tanımladıysa her sayfa kendi sorgusunun sonucunu görür; aynı kapsam paylaşılıyorsa
// ilgili sayfalar aynı veri kümesini kullanır.
// Elle revize edilen tarihler (overrides.datemap) burada uygulanır: böylece CP,
// Sipariş Özeti ve Backlog aynı tarihleri görür ve model yenilemesi revizyonu ezmez.
function rawOrdersForTarget(active, target) {
  const byTarget = active && active.asasOrdersByTarget;
  const rows = byTarget && Array.isArray(byTarget[target]) ? byTarget[target] : null;
  return rows || (active && active.asasOrders) || [];
}
function ordersForTarget(active, target, overrides) {
  return applyDateOverrides(rawOrdersForTarget(active, target), overrides);
}
function antrepoForTarget(active, target) {
  const byTarget = active && active.antrepoMapByTarget;
  const map = byTarget && byTarget[target] && typeof byTarget[target] === 'object' ? byTarget[target] : null;
  return map || active.antrepoMap || {};
}

/* Planlanan & Gerçekleşen Analizi snapshot'ı.
   Backlog'un KENDİ hedef veri kümesi ve effective override'ları kullanılır;
   analiz için ikinci bir veri modeli kurulmaz. Snapshot sipariş/model/renk
   düzeyinde kompaktlaştırılır ve store yalnız delta yazar. */
async function captureBacklogPlanActualSnapshot(id, runtime, overrides, options = {}) {
  const active = runtime || cacheForUser(id);
  if (!active || !active.loadedAt || !Array.isArray(active.asasOrders)) return null;
  const effective = overrides || effectiveOverridesForUser(id);
  const capturedAt=options.capturedAt||new Date().toISOString(),sourceGenerationId=active.modelRefresh&&active.modelRefresh.sourceGenerationId||active.loadedAt||'';
  const archiveFile=backlogPlanActual.archivePath(id);
  const params={archiveFile,contextHash:id,appVersion:APP_VERSION,overrides:effective,capturedAt,sourceGenerationId};
  /* Girdi anahtarı, arşiv okuma, Backlog satırları, delta ve gzip compute
     işçisinde koşar (60k satırda ana iş parçacığında 10+ sn kilit). Ana iş
     parçacığı yalnız kullanıcı kilidi altında sonucu atomik yazar. İşçi kaynağı
     bu runtime'a ait değilse (araya yeni yenileme girdi) ya da işçi yolu
     kullanılamazsa aynı hesap yerel yoldan yapılır; her yenileme yine bir işaret üretir. */
  return backlogPlanActual.withArchiveLock(id, async () => {
    let prepared=null;
    if (cacheForUser(id) === active) {
      try {
        const descriptor=await computeSourceFor(id);
        if (cacheForUser(id) === active) {
          const lease=await serverCompute().run('plan-actual-capture',descriptor,params,{priority:'background'});
          try { prepared={...lease.value,compressed:Buffer.from(lease.value.buffer)}; } finally { lease.release(); }
        }
      } catch (error) {
        if (error && error.code !== 'COMPUTE_STALE_GENERATION') logRuntimeFailure('backlogPlanActualWorker', error);
        prepared=null;
      }
    }
    if (!prepared) prepared=await planActualCapture.captureFromSource(active, params);
    await atomicWriteBufferAsync(archiveFile, prepared.compressed);
    return { bytes:prepared.bytes, uncompressedBytes:prepared.uncompressedBytes, snapshots:prepared.snapshots, capturedAt:prepared.capturedAt, reused:prepared.reused };
  });
}

/* Planlanan & Gerçekleşen zaman işareti yenilemenin bitmesini BEKLETMEZ.
   33 bin siparişte bu hesap (Backlog satırları + delta) ~7 sn sürüyor ve
   kullanıcı yenilemenin sonunu bunun için bekliyordu. İşaret, yenilemenin
   tamamlandığı anın zamanıyla, ekran yeniden yüklemeleri bittikten sonra
   kullanıcı başına sırayla yazılır. Analizi açan istek bekleyen kaydı bekler. */
const BACKLOG_PLAN_ACTUAL_CAPTURE_DELAY_MS = Math.max(0, Number(process.env.BL_PLAN_ACTUAL_CAPTURE_DELAY_MS) || 15000);
const backlogPlanActualCaptureTails = new Map();
function scheduleBacklogPlanActualCapture(id, capture) {
  const key = String(id || 'moderator'), previous = backlogPlanActualCaptureTails.get(key) || Promise.resolve();
  const next = previous.catch(() => {})
    .then(() => new Promise(resolve => setTimeout(resolve, BACKLOG_PLAN_ACTUAL_CAPTURE_DELAY_MS)))
    .then(capture)
    // Analiz geçmişi türetilebilir bir katmandır; kaydedilememesi başarılı veri
    // yenilemesini geri almamalı, fakat teşhis kaydı bırakmalıdır.
    .catch(snapshotError => { logRuntimeFailure('backlogPlanActualSnapshot', snapshotError); return null; });
  backlogPlanActualCaptureTails.set(key, next);
  next.finally(() => { if (backlogPlanActualCaptureTails.get(key) === next) backlogPlanActualCaptureTails.delete(key); });
  return next;
}
async function pendingBacklogPlanActualCapture(id) {
  const pending = backlogPlanActualCaptureTails.get(String(id || 'moderator'));
  if (pending) await pending;
}

async function ensureBacklogPlanActualArchive(id) {
  await pendingBacklogPlanActualCapture(id);
  let archive = await backlogPlanActual.readArchive(id);
  if (archive && archive.base) return archive;
  const runtime = cacheForUser(id);
  if (!runtime.loadedAt) await ensureDataLoaded(id);
  const hydrated = cacheForUser(id);
  if (hydrated.loadedAt) await captureBacklogPlanActualSnapshot(id, hydrated, effectiveOverridesForUser(id));
  archive = await backlogPlanActual.readArchive(id);
  return archive;
}

app.get('/api/backlog-plan-actual', userAccess.requireArea('backlog'), async (req, res) => {
  try {
    assertSourceFilters(['backlog'], req);
    const id = sourceUserId(req);
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    const fromMs = Date.parse(from), toMs = Date.parse(to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
      return res.status(400).json({ error:'Geçerli bir başlangıç ve bitiş zamanı seçin.' });
    }

    const archive = await ensureBacklogPlanActualArchive(id);
    const resolved = backlogPlanActual.resolveRange(archive, from, to);
    if (!resolved.start || !resolved.end) {
      return sendDateSafeJson(res, {
        requested:{ from, to }, coverage:resolved.coverage || null, resolved:{ start:null, end:null },
        summary:null, changes:[], plan:null, activity:[], catalogs:{}, message:'Henüz karşılaştırılabilir Backlog snapshotı yok.'
      });
    }

    let analysisLineIds = null;
    if (req.query.analysisFilters) {
      await ensureBacklogRuntime(id);
      await ensureBacklogSourceFields(id);
      const active = cacheForUser(id), overrides = effectiveOverridesForUser(id);
      const orders = userAccess.filterRowsByScope(req.currentUser, ordersForTarget(active, 'backlog', overrides));
      let dimFilters = {}; try { dimFilters = JSON.parse(req.query.dimFilters || '{}'); } catch (_) {}
      const rows = buildBacklogTemplateRows(orders, antrepoForTarget(active, 'backlog'), overrides, {...req.query, dimFilters});
      analysisLineIds = new Set(rows.map(row => backlogPlanActual.lineId(row['Sipariş Kod'], row['Model Adı'], row['Renk Kod'])));
    }
    const inAnalysisScope = row => !analysisLineIds || analysisLineIds.has(backlogPlanActual.lineId(row.orderCode || row.ocode, row.modelName, row.colourCode));

    // Yetki filtresi snapshot farkından ÖNCE uygulanır. Böylece kullanıcı
    // geçmişte bugün erişemediği Buyer/MAG/MMYG/Buying Group satırlarını da göremez.
    const startRows = userAccess.filterRowsByScope(req.currentUser, resolved.start.rows).filter(inAnalysisScope);
    const endRows = userAccess.filterRowsByScope(req.currentUser, resolved.end.rows).filter(inAnalysisScope);

    // Refresh History Kaynak Veri alanına ait ayrı bir UI olabilir; bu API onu
    // doğrudan açmaz. Yalnız analiz aralığındaki detaylar alınır ve aynı Backlog
    // veri yetkisiyle süzülür.
    const historyStore = loadRefreshHistory(id);
    const scopedHistory = {
      items:(Array.isArray(historyStore && historyStore.items) ? historyStore.items : []).map(item => ({
        ...item,
        details:userAccess.filterRowsByScope(req.currentUser, Array.isArray(item && item.details) ? item.details : []).filter(inAnalysisScope),
      })),
    };
    const activityResult = backlogPlanActual.collapseHistory(
      scopedHistory.items,
      resolved.start.capturedAt,
      resolved.end.capturedAt
    );
    // Plan penceresi ve "tarihi geçmiş" referans günü istemcinin yerel takvim
    // günleri olarak gelir; yoksa analiz dönemi kullanılır.
    const dayParam = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : '';
    const comparison = backlogPlanActual.compareSnapshots(startRows, endRows, {
      from, to, activity:activityResult.activity,
      planFrom:dayParam(req.query.planFrom), planTo:dayParam(req.query.planTo), asOf:dayParam(req.query.asOf),
    });
    const catalogRows = [
      ...comparison.changes,
      ...comparison.plan.rows,
      ...activityResult.activity,
    ];
    return sendDateSafeJson(res, {
      requested:{ from, to },
      coverage:resolved.coverage,
      resolved:{
        start:{ capturedAt:resolved.start.capturedAt, sourceGenerationId:resolved.start.sourceGenerationId || '', dateRepair:resolved.start.dateRepair || 0 },
        end:{ capturedAt:resolved.end.capturedAt, sourceGenerationId:resolved.end.sourceGenerationId || '', dateRepair:resolved.end.dateRepair || 0 },
        repairedMarkers:resolved.repairedMarkers || 0,
      },
      summary:comparison.summary,
      changes:comparison.changes,
      plan:comparison.plan,
      activity:activityResult.activity,
      catalogs:backlogPlanActual.catalogsFromRows(catalogRows),
    });
  } catch (err) {
    apiError(res, err, 'Planlanan & Gerçekleşen Analizi oluşturulamadı.');
  }
});

const refreshInFlight = new Set();
// "Yenile" Data Model Connection ekranındaki aktif ASAS / Antrepo bağlantılarını
// doğrudan sorgular. Kaynak klasördeki Excel dosyaları bu akışta kullanılmaz.
/* --- Arka planda yenileme ---------------------------------------------------
 * Model sorgusu uzun sürebiliyor ve kullanıcı bu süre boyunca uygulamayı hiç
 * kullanamıyordu. Artık Yenile işi arka planda başlar ve istek hemen döner:
 * ekrandaki veriler (son anlık görüntü) kullanılmaya devam eder, iş bittiğinde
 * yeni veri sessizce yerine geçer.
 *
 * Bu, sorguyu hızlandırmaz — BEKLEMEYİ ortadan kaldırır. Sorgunun kendisi
 * yavaşsa süre dökümü (sunucu / yazma / ayrıştırma) hâlâ onu gösterir.
 */
const refreshJobs = new Map();

function recordRefreshTelemetry(id, event = {}) {
  const type = event.type === 'end' ? 'end' : 'start';
  const timestampMs = Number(event.timestampMs) || Date.now();
  const timestamp = new Date(timestampMs).toISOString();
  const connection = String(event.connection || 'Refresh');
  const operation = String(event.operation || 'operation');
  const category = String(event.category || 'wait');
  const durationMs = Math.max(0, Number(event.durationMs) || 0);
  const error = event.error ? String(event.error).replace(/\s+/g, ' ').slice(0, 500) : '';
  const source = ['asas', 'antrepo'].includes(event.source) ? event.source : null;
  if (type === 'start') console.log(`[${timestamp}] [${connection}] [${operation}] START category=${category}`);
  else console.log(`[${timestamp}] [${connection}] [${operation}] END duration=${durationMs}ms category=${category}${error ? ` error=${error}` : ''}`);

  const job = refreshJobs.get(id);
  if (!job) return;
  if (!Array.isArray(job.operations)) job.operations = [];
  job.operations.push({ type, timestamp, timestampMs, connection, operation, category, ...(source ? { source } : {}), durationMs:type === 'end' ? durationMs : null, error:error || null });
  if (job.operations.length > 400) job.operations.splice(0, job.operations.length - 400);
}

function recordRefreshExcelMetrics(id, source, metrics) {
  const job = refreshJobs.get(id);
  if (!job || !job.running) return;
  job.excelWorkers = { ...(job.excelWorkers || {}), [source]: { ...metrics } };
}

function createRefreshTelemetry(id) {
  return event => {
    if (!event || event.type !== 'measure') return recordRefreshTelemetry(id, event);
    const startedMs = Number(event.timestampMs) || Date.now();
    const durationMs = Math.max(0, Number(event.durationMs) || 0);
    recordRefreshTelemetry(id, { ...event, type:'start', timestampMs:startedMs });
    recordRefreshTelemetry(id, { ...event, type:'end', timestampMs:startedMs + durationMs, durationMs });
  };
}

async function runRefreshTelemetry(telemetry, connection, operation, category, task) {
  const startedMs = Date.now();
  if (typeof telemetry === 'function') telemetry({ type:'start', connection, operation, category, timestampMs:startedMs });
  try {
    const result = await task();
    if (typeof telemetry === 'function') telemetry({ type:'end', connection, operation, category, timestampMs:Date.now(), durationMs:Date.now() - startedMs });
    return result;
  } catch (error) {
    if (typeof telemetry === 'function') telemetry({ type:'end', connection, operation, category, timestampMs:Date.now(), durationMs:Date.now() - startedMs, error:String(error && error.message || error) });
    throw error;
  }
}

// Hâlâ açık (start'ı gelmiş, end'i gelmemiş) işlemler. Süre sunucu saatiyle
// hesaplanır; istemci saati farklı olsa bile panel doğru süreyi gösterir.
function refreshActiveOperations(job, nowMs = Date.now()) {
  if (!job || !job.running || !Array.isArray(job.operations)) return [];
  const open = new Map();
  for (const item of job.operations) {
    if (!item) continue;
    const key = `${item.connection}\u0000${item.operation}`;
    if (item.type === 'start') open.set(key, item);
    else if (item.type === 'end') open.delete(key);
  }
  return Array.from(open.values()).map(item => ({
    connection: item.connection,
    operation: item.operation,
    category: item.category,
    source: item.source || null,
    startedAt: item.timestamp,
    elapsedMs: Math.max(0, nowMs - (Number(item.timestampMs) || nowMs)),
  }));
}

function refreshJobState(id) {
  const job = refreshJobs.get(id);
  if (!job) return { running: false, phase: 'idle', jobId: null, serverInstanceId: SERVER_INSTANCE_ID };
  const elapsedMs=job.running?Date.now()-job.startedMs:(job.elapsedMs||0);
  const eta=job.eta?{...job.eta,
    remainingMs:job.running&&job.eta.available?Math.max(0,Number(job.eta.estimateMs||0)-elapsedMs):null,
    exceeded:Boolean(job.running&&job.eta.available&&Number(job.eta.highMs||0)>0&&elapsedMs>Number(job.eta.highMs)),
  }:null;
  return {
    jobId: job.jobId || null,
    serverInstanceId: SERVER_INSTANCE_ID,
    running: Boolean(job.running),
    phase: job.phase || 'idle',
    startedAt: job.startedAt || null,
    finishedAt: job.finishedAt || null,
    elapsedMs,
    error: job.error || null,
    errorCode: job.errorCode || null,
    repairAction: job.repairAction || null,
    diagnosis: job.diagnosis || null,
    summary: job.summary || null,
    sourceRequest:job.sourceRequest||null,
    connections: job.connections || null,
    operations: Array.isArray(job.operations) ? job.operations.slice(-400) : [],
    activeOperations: refreshActiveOperations(job),
    excelWorkers: job.excelWorkers || null,
    // Aşama dökümü: sayaç panelinde adım adım gösterilir.
    phases: Array.isArray(job.phases) ? job.phases.map(item => ({
      phase: item.phase,
      startedAt: item.startedAt,
      ms: item.ms != null ? item.ms : (job.running ? Date.now() - item.startedMs : 0),
      running: item.endedMs == null && Boolean(job.running),
    })) : [],
    loadedAt: job.loadedAt || null,
    requestedTargets: Array.isArray(job.requestedTargets) ? job.requestedTargets : null,
    cancelable: Boolean(job.running && !job.commitStarted),
    cancelRequested: Boolean(job.cancelRequested),
    dashboard: job.dashboard || null,
    metrics: job.metrics || null,
    eta,
  };
}

function markRefreshJobPhase(id,phase){
  const job=refreshJobs.get(id);if(!job||!job.running)return;
  const now=Date.now();if(!Array.isArray(job.phases))job.phases=[];
  const previous=job.phases[job.phases.length-1];
  if(previous&&previous.phase===phase&&!previous.endedMs)return;
  if(previous&&!previous.endedMs){previous.endedMs=now;previous.ms=now-previous.startedMs;}
  job.phase=phase;job.phases.push({phase,startedMs:now,startedAt:new Date(now).toISOString(),endedMs:null,ms:null});
}

async function performRefresh(id, currentUser, targets = null, options = {}) {
  // Otomasyon yolu da buradan geçer: bağlı grup birlikte yenilenir.
  // CP'nin filtresi eksikse CP atlanır, kalanlar yenilenir (refreshTargetPlan).
  const targetPlan = refreshTargetPlan(targets, currentUser || id);
  targets = targetPlan.targets;
  // Aşama işaretleri (v5.89): sayaca tıklandığında yenilemenin hangi adımda
  // olduğu ve her adımın kaç saniye sürdüğü gösterilebilsin diye her geçiş
  // zaman damgasıyla kaydedilir. Bağlantı bazlı süre dökümü (sunucu / yazma /
  // ayrıştırma) yalnız sorgular bittikten sonra oluşur; bu işaretler aradaki
  // süreyi de görünür kılar.
  const markPhase=phase=>markRefreshJobPhase(id,phase);
  const job = refreshJobs.get(id);
  const telemetry = createRefreshTelemetry(id);
  const signal = options.signal || (job && job.controller && job.controller.signal) || null;
  const throwIfRefreshCancelled=()=>{const current=refreshJobs.get(id);if((current&&current.cancelRequested)||(signal&&signal.aborted)){const error=new Error('Yenileme kullanıcı tarafından durduruldu.');error.code='REFRESH_CANCELLED';throw error;}};
  const totalStarted = Date.now();
  // v7.205 — Kısmi yenileme dokunulmayan hedefleri (ör. Orders/LFL yenilenirken CP)
  // RAM'deki runtime'dan korur. Moderatör dışı kullanıcıların ham verisi açılışta
  // RAM'e alınmaz (yalnız page-projection okunur); soğuk runtime ile birleştirme CP'yi
  // boş yayınlıyor ve snapshot'a yazıyordu. Önce snapshot'tan hydrate edilir; sıcak
  // runtime (snapshot'a henüz yazılmamış bellek içi durum) ezilmez.
  { const warm = cacheForUser(id); if (!warm.loadedAt || !Array.isArray(warm.asasOrders)) { try { await ensureDataLoaded(id); } catch (hydrateError) { logRuntimeFailure('refreshRuntimeHydrate', hydrateError); } } }
  let active = cacheForUser(id);
  const oldOrders = Array.isArray(active.asasOrders) ? active.asasOrders : [];
  const oldAntrepoMap = active.antrepoMap || {};
  const oldSources = active.sources ? { ...active.sources } : {};
  throwIfRefreshCancelled();
  const requestedTargets = Array.isArray(targets) && targets.length ? targets : ['cp','orders','backlog','lfl','priceanalysis'];
  const sourcePolicy = options && options.sourcePolicy && typeof options.sourcePolicy === 'object' ? options.sourcePolicy : {};
  const refreshOverrides = loadOverrides();
  const antrepoMode = sourcePolicy.antrepoMode || (['database', 'dashboard'].includes(refreshOverrides.antrepoSourceMode) ? refreshOverrides.antrepoSourceMode : 'excel');
  /* v20260930 — Modelin son işlenme damgası yenilemenin BAŞINDA okunur (ağır
     sorguyla paralel, milisaniyelik). Yenileme başarıyla biterse bu damga
     yenilenen sayfaların temel çizgisi olur; sorgu sırasında model işlenirse
     bir sonraki kontrol farkı görür. Damga okunamazsa yenileme etkilenmez. */
  const watchItem = sourceWatchConnection(sourcePolicy.asasMode || (refreshOverrides.asasSourceMode === 'database' ? 'database' : 'excel'));
  const watchProbe = watchItem ? sourceChangeWatch.probe(watchItem, { force: true }).catch(() => null) : null;
  const needsDashboard = antrepoMode === 'dashboard' && requestedTargets.some(target => target === 'cp' || target === 'orders' || target === 'backlog');
  let dashboardSession = null;
  if (needsDashboard) {
    markPhase('dashboard-preflight');
    dashboardSession = await browserIntegrationManager.ensureDashboardSession(id, {
      onState: state => { if (state === 'WAITING_FOR_USER') markPhase('dashboard-browser-waiting'); },
    });
    throwIfRefreshCancelled();
  }
  const staged = await loadFromModels(id, targets, {
    ...options, signal, deferPublish:true, markPhase, telemetry, dashboardSession,
    onDashboardProgress: progress => {
      const current = refreshJobs.get(id);
      if (current) current.dashboard = progress;
    },
  });
  // FOB sonrası gerçekleşen: yenileme küp sorgusunu beklemez; yayından sonra arka planda (applyPostFobOrdersPlan).
  const postfobPlan = planPostFobOrders(staged, { currentUser, requestedTargets });
  const postfobResult = postfobPlan.orderCodes ? { state: 'pending' } : postfobPlan.result;
  // Model görselleri normal veri yenilemesinden tamamen ayrıdır. ASAS/PLM
  // görsel aktarımı yalnız Tools > Model Görsellerini Güncelle komutlarıyla çalışır.
  markPhase('comparing');
  throwIfRefreshCancelled();
  const ov = effectiveOverridesForUser(id, loadOverrides(), antrepoMode);
  const summary = await runRefreshTelemetry(telemetry, 'Refresh', 'comparison', 'wait', () => computeRefreshSummary(oldOrders, oldAntrepoMap, staged.asasOrders, staged.antrepoMap, ov));
  let historyItem = null;
  const refreshedAt = new Date().toISOString();
  staged.lastRefreshResult = {
    at: refreshedAt,
    // Hangi sayfaların bu yenilemeyle güncellendiği: ekran "son yenileme"
    // saatini sayfa yeniden açıldığında da doğru gösterebilsin.
    targets: requestedTargets.slice(),
    // CP'nin filtresi eksik olduğu için atlanan hedefler (refreshTargetPlan).
    skippedTargets: targetPlan.skippedTargets.slice(),
    // Genel filtre CP'yi kapsamıyorsa ekran yenileme bitince bunu ayrıca söyler.
    cpCoverage: staged.cpCoverage && staged.cpCoverage.outsideCount ? {
      outsideCount: staged.cpCoverage.outsideCount,
      outsideOrderCount: staged.cpCoverage.outsideOrderCount,
      sampleOrderCodes: (staged.cpCoverage.sampleOrderCodes || []).slice(0, 8),
      generalTarget: staged.cpCoverage.generalTarget || '',
    } : null,
    // FOB sonrası gerçekleşen sonucu: ekran hata/korunan veri uyarısını buradan okur.
    postfob: postfobResult ? {
      state: String(postfobResult.state || ''), reason: String(postfobResult.reason || ''), code: String(postfobResult.code || ''),
      lines: Number(postfobResult.lines) || 0, orderCount: Number(postfobResult.orderCount) || 0, truncated: Boolean(postfobResult.truncated),
      kept: Boolean(postfobResult.kept), keptAt: postfobResult.keptAt || null,
      fetchedAt: postfobResult.fetchedAt || null,
    } : null,
    hasChanges: Boolean(summary.hasChanges),
    totalChanges: Number(summary.details && summary.details.length) || 0,
    asasChangeCount: Number(summary.asasChangeCount) || 0,
    antrepoChangeCount: Number(summary.antrepoChangeCount) || 0,
    newlyAppeared: Number(summary.newlyAppeared) || 0,
    disappeared: Number(summary.disappeared) || 0,
    statusChanged: Number(summary.statusChanged) || 0,
    qtyChangedOrders: Number(summary.qtyChangedOrders) || 0,
    historyItemId: null,
    notes: (summary.details || []).slice(0, 8).map(detail => ({
      source: String(detail.source || ''), ocode: detail.ocode == null ? '' : String(detail.ocode),
      modelName: String(detail.modelName || ''), colour: String(detail.colour || ''),
      changeType: String(detail.changeType || ''), detail: String(detail.detail || ''),
    })),
  };
  throwIfRefreshCancelled();
  markPhase('saving');
  if (job) job.commitStarted = true;
  await runRefreshTelemetry(telemetry, 'Local storage', 'snapshot-save', 'save', () => publishRefreshedRuntime(id, staged));
  await applyPostFobOrdersPlan(id, postfobPlan);
  // Veri yayınlandı: başta okunan damga bu sayfaların temel çizgisi olur (beklemeden).
  if (watchProbe) {
    watchProbe.then(probed => {
      if (probed && probed.ok) sourceChangeWatch.recordRefresh(id, watchItem, probed.stamp, requestedTargets);
    }).catch(() => {});
  }
  // Applied Horizon only advances after the new runtime snapshot is safely
  // published. A failed/cancelled refresh therefore cannot move this state.
  try {
    for (const [target, horizon] of Object.entries(staged.modelRefresh && staged.modelRefresh.appliedHorizons || {})) {
      await userPreferences.saveAppliedHorizonAsync(id, target, horizon);
    }
  } catch (error) {
    // The data snapshot remains authoritative; a preference write failure must
    // not turn a successful refresh into a data refresh failure.
    logRuntimeFailure('appliedHorizonPersistence', error);
  }
  active = staged;
  // Projection cache türetilebilir veridir. Kaynak snapshot atomik olarak
  // yayınlandıktan sonra hazırlanır; cache hatası başarılı yerel veriyi geri
  // almaz ve sonraki ekran açılışında güvenle yeniden üretilebilir.
  markPhase('page-cache');
  try { await runRefreshTelemetry(telemetry, 'Local storage', 'page-cache-write', 'cache', () => buildAndWritePageProjectionCache(currentUser, active)); }
  catch (cacheError) { logRuntimeFailure('refreshPageCacheWrite', cacheError); }
  markPhase('finalizing');
  clearDeliveryOverridesForOrders((active.asasOrders || []).map(order => order.ocode));
  // Her başarılı yenileme bir zaman işareti üretir. İçerik değişmemişse store
  // yalnız boş delta marker'ı yazar; Pzt 10:00 → Pzt 10:00 gibi sınırlar yine
  // doğru snapshot'a çözülebilir.
  {
    const activeSnapshot = active, planActualOverrides = effectiveOverridesForUser(id), planActualCapturedAt = new Date().toISOString();
    scheduleBacklogPlanActualCapture(id, () =>
      captureBacklogPlanActualSnapshot(id, activeSnapshot, planActualOverrides, { capturedAt: planActualCapturedAt })
    );
  }
  if (summary.hasChanges) {
    historyItem = addRefreshHistory({
      createdAt: new Date().toISOString(),
      sources: { previous: oldSources, current: active.sources || {} },
      scope: {
        requestedTargets: Array.isArray(targets) && targets.length ? targets.slice() : ['cp','orders','backlog','lfl','priceanalysis'],
        sourceScopes: Array.isArray(active.modelRefresh && active.modelRefresh.scopes) ? active.modelRefresh.scopes : [],
      },
      summary: {
        oldOrderCount: summary.oldOrderCount, newOrderCount: summary.newOrderCount,
        newlyAppeared: summary.newlyAppeared, disappeared: summary.disappeared,
        statusChanged: summary.statusChanged, qtyChangedOrders: summary.qtyChangedOrders,
        kalanDelta: summary.kalanDelta, asasChangedOrders: summary.asasChangedOrders, antrepoChangedOrders: summary.antrepoChangedOrders,
        asasChangeCount: summary.asasChangeCount, antrepoChangeCount: summary.antrepoChangeCount,
        totalChanges: summary.details.length,
      },
      details: summary.details,
    }, id);
  }
  if (historyItem) active.lastRefreshResult.historyItemId = historyItem.id;
  const connections = active.modelRefresh && Array.isArray(active.modelRefresh.connections) ? active.modelRefresh.connections : [];
  const metrics = {
    dbQueryMs: Math.max(0, ...connections.map(item => Number(item.timings && item.timings.executeMs) || 0)),
    connectionWaitMs: Math.max(0, ...connections.map(item => Number(item.timings && item.timings.connectionOpenMs) || 0)),
    retryMs: Math.max(0, ...connections.map(item => Number(item.timings && item.timings.retryMs) || 0)),
    dbResultWriteMs: Math.max(0, ...connections.map(item => Number(item.timings && item.timings.writeMs) || 0)),
    parseMs: Math.max(0, ...connections.map(item => Number(item.timings && item.timings.parseMs) || 0)),
    uiBlockingMs: Math.max(0, ...connections.map(item => Number(item.timings && item.timings.uiBlockingMs) || 0)),
    // Kaynak refresh BuyerLogLocal.db delta günlüğüne yazmaz; iş verisi atomik
    // model snapshot'ında tutulur. İki süreyi birbirine karıştırmadan raporla.
    localDbWriteMs: 0,
    localSnapshotWriteMs: Number(active._refreshPersistenceMetrics && active._refreshPersistenceMetrics.totalMs) || 0,
    dashboard: active.modelRefresh && active.modelRefresh.dashboard || null,
    totalMs: Date.now() - totalStarted,
  };
  userAccess.appendAudit(currentUser, 'MODEL_REFRESH', 'Data Model Connection', { hasChanges: summary.hasChanges, totalChanges: summary.details.length });
  return { summary, historyItem, modelRefresh: active.modelRefresh || null, lastRefreshResult: active.lastRefreshResult, metrics };
}

/* v20260930 — "Yeni veri var mı?" İstemci birkaç dakikada bir sorar; model
   metadata'sı en fazla MIN_PROBE_INTERVAL_MS'de bir gerçekten sorgulanır.
   changedTargets boş değilse istemci yalnız o sayfaları arka planda yeniler. */
app.get('/api/source-watch', userAccess.requireArea('source'), async (req, res) => {
  const id = sourceUserId(req);
  const overrides = loadOverrides();
  const asasMode = overrides.asasSourceMode === 'database' ? 'database' : 'excel';
  if (asasMode !== 'database') {
    return res.json({ ok: true, supported: false, changed: false, changedTargets: [], reason: 'asas-excel' });
  }
  try {
    const status = await sourceChangeWatch.status(id, loadModelConnections().items);
    return res.json({ ok: true, refreshRunning: refreshInFlight.has(id), ...status });
  } catch (error) {
    return res.json({ ok: true, supported: false, changed: false, changedTargets: [], reason: 'probe-failed', error: String(error && error.message || error).slice(0, 300) });
  }
});

app.get('/api/refresh-status', userAccess.requireArea('source'), (req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json(refreshJobState(sourceUserId(req)));
});

app.get('/api/shared-revisions',async(_req,res)=>{
  try{res.set('Cache-Control','no-store').json(await sharedRevisionStore.read());}catch(err){apiError(res,err,'Paylaşılan veri revizyonları okunamadı.');}
});

// Price & Supplier Analysis için Horizon kaynağı: ASAS satırlarının yalnızca
// bu modüle ait kapsamı transfer edilir. Büyük ham küme başlangıçta /api/data
// içine eklenmez; analiz ekranı açıldığında mevcut runtime snapshot'tan okunur.
// Price & Supplier Analysis source rows; shared by the screen route and the
// Office priceanalysis.insights.read capability (same scope and Horizon).
async function priceAnalysisRowsFor(currentUser) {
  const id = sourceUserId(currentUser), filterStatus = sourceFilterReadiness(['priceanalysis'], currentUser);
  if (!filterStatus.ready) return { rows: [], loadedAt: null, sources: {}, sourceFilterRequired: true, filterStatus };
  const runtime = cacheForUser(id);
  if (!runtime.asasOrders) await ensureDataLoaded(id);
  const active = cacheForUser(id), overrides = effectiveOverridesForUser(id);
  const sourceRows = active.asasOrdersByTarget && Array.isArray(active.asasOrdersByTarget.priceanalysis)
    ? active.asasOrdersByTarget.priceanalysis : (Array.isArray(active.asasOrders) ? active.asasOrders : []);
  const rows = userAccess.filterRowsByScope(currentUser,
    filterRowsByEffectiveHorizon(currentUser, 'priceanalysis', applyDateOverrides(sourceRows, overrides)));
  return { rows, loadedAt: active.loadedAt, sources: active.sources || {}, modelRefresh: active.modelRefresh || null };
}
app.get('/api/data/price-analysis', userAccess.requireArea('priceanalysis'), async (req, res) => {
  try {
    const data = await priceAnalysisRowsFor(req.currentUser);
    if (data.sourceFilterRequired) {
      return sendDateSafeJson(res, { rows: [], loadedAt: null, sources: {}, sourceFilterRequired: true,
        sourceFilterStatus: data.filterStatus, sourceFilterMessage: sourceFilterReadinessMessage(data.filterStatus, 'tr') });
    }
    const { rows } = data;
    sendDateSafeJson(res, { rows, rawCount: rows.length, loadedAt: data.loadedAt, sources: data.sources, modelRefresh: data.modelRefresh });
  } catch (err) { apiError(res, err, 'Price & Supplier Analysis Horizon verisi yüklenemedi.'); }
});
async function currentSyncStatus() {
  const status = await syncSettings.read();
  try { status.localSnapshotDate = (await fs.promises.stat(localDb.getFile())).mtime.toISOString(); }
  catch (_) { status.localSnapshotDate = null; }
  const master = readModeratorMasterState();
  return { ...status, localDbPath:localDb.getFile(), sharedSyncRoot:status.sharedSyncRoot || '', masterRelease:describeMasterRelease(master.release), masterHubId:master.hubId || '', transport:syncTransportAssessment };
}
/* OneDrive yardımcı işlemleri yalnız bu bilgisayardaki oturumdan çağrılır:
   uzak bir tarayıcı istemcisi sunucu makinesinin OneDrive'ını yönetemez. */
const isLoopbackRequest = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(String(req.socket && req.socket.remoteAddress || ''));
function requireLoopback(req, res, next) {
  if (isLoopbackRequest(req)) return next();
  res.status(403).json({ error:'Bu işlem yalnız Buyer Log\'un çalıştığı bilgisayardan yapılabilir.', code:'ONEDRIVE_LOCAL_ONLY' });
}
const oneDriveControlError = (res, error, fallback) => res.status(error.statusCode || 500).json({ error:error.message || String(error), code:error.code || fallback });
app.get('/api/sync-transport/onedrive', userAccess.requireArea('source'), requireLoopback, async (_req, res) => {
  try { const settings = await syncSettings.read(); res.set('Cache-Control', 'no-store').json({ ok:true, onedrive:await oneDriveControl.detect(settings.sharedSyncRoot || '') }); }
  catch (error) { oneDriveControlError(res, error, 'ONEDRIVE_DETECT_FAILED'); }
});
app.post('/api/sync-transport/onedrive/keep-local', userAccess.requireArea('source'), requireLoopback, express.json({ limit:'4kb' }), async (req, res) => {
  try {
    const settings = await syncSettings.read();
    const checked = await sharedHub.validate(settings.sharedSyncRoot || '', { requireWrite:false });
    const result = await oneDriveControl.keepOnDevice(checked.root, checked.manifest && checked.manifest.layout || {});
    userAccess.appendAudit(req.currentUser, 'ONEDRIVE_KEEP_ON_DEVICE', 'sync', { pinned:result.pinned, failed:result.failed.length });
    res.json({ ok:true, result });
  } catch (error) { oneDriveControlError(res, error, 'ONEDRIVE_PIN_FAILED'); }
});
app.post('/api/sync-transport/onedrive/restart', userAccess.requireArea('source'), requireLoopback, express.json({ limit:'4kb' }), async (req, res) => {
  try {
    if (!(req.body && req.body.confirm === true)) return res.status(400).json({ error:'Onay gerekli.', code:'ONEDRIVE_CONFIRM_REQUIRED' });
    const status = await currentSyncStatus();
    if (status.progress) return res.status(409).json({ error:'Sync sürerken OneDrive yeniden başlatılmaz.', code:'SYNC_IN_PROGRESS' });
    const result = await oneDriveControl.restart(status.sharedSyncRoot || '');
    userAccess.appendAudit(req.currentUser, 'ONEDRIVE_RESTART', 'sync', { restarted:result.restarted });
    res.json({ ok:true, result });
  } catch (error) { oneDriveControlError(res, error, 'ONEDRIVE_RESTART_FAILED'); }
});
/* Data Maintenance is deliberately lazy/read-only until invoked. No storage
   scan or legacy hashing is allowed on the startup critical path. */
app.get('/api/data-maintenance/analyze', userAccess.requireArea('source'), async (_req, res) => {
  try { res.json({ ok:true, ...(await dataMaintenance.analyze()) }); } catch (error) { res.status(error.statusCode||500).json({ error:error.message||String(error), code:error.code||'DATA_MAINTENANCE_ANALYZE_FAILED' }); }
});
app.get('/api/data-maintenance/verify', userAccess.requireArea('source'), async (_req, res) => {
  try { res.json({ ok:true, result:await dataMaintenance.verify() }); } catch (error) { res.status(error.statusCode||500).json({ error:error.message||String(error), code:error.code||'DATA_MAINTENANCE_VERIFY_FAILED' }); }
});
app.get('/api/data-maintenance/plm-health', userAccess.requireArea('source'), async (_req, res) => {
  try { res.json({ ok:true, result:await dataMaintenance.plmHealth() }); } catch (error) { res.status(error.statusCode||500).json({ error:error.message||String(error), code:error.code||'PLM_HEALTH_FAILED' }); }
});
app.get('/api/data-maintenance/sync-health', userAccess.requireArea('source'), async (_req, res) => {
  try { res.json({ ok:true, result:await dataMaintenance.syncHealth() }); } catch (error) { res.status(error.statusCode||500).json({ error:error.message||String(error), code:error.code||'SYNC_HEALTH_FAILED' }); }
});
app.post('/api/data-maintenance/clean', userAccess.requireArea('source'), userAccess.requirePermission('manageBackup'), express.json({ limit:'16kb' }), async (req, res) => {
  try { const rawScope=String(req.body&&req.body.scope||'all'); const scope=['browser','legacy'].includes(rawScope)?rawScope:'all'; const result=await dataMaintenance.safeClean({ apply:Boolean(req.body&&req.body.apply), scope }); userAccess.appendAudit(req.currentUser,'DATA_MAINTENANCE_SAFE_CLEAN','source',{apply:Boolean(req.body&&req.body.apply),scope,removed:result.removed||0,freed:result.freed||0}); res.json({ok:true,result}); } catch(error){res.status(error.statusCode||500).json({error:error.message||String(error),code:error.code||'DATA_MAINTENANCE_CLEAN_FAILED'});}
});
/* Data Temizliği: local kapsam her kullanıcıya, sync kapsamı yalnız Moderatöre açıktır.
   Silme listesi sunucuda yeniden üretilir; istemci yalnız kimlik gönderir. */
const dataCleanupScope = req => String(req.method === 'GET' ? req.query.scope || 'local' : req.body && req.body.scope || 'local');
const dataCleanupIsModerator = req => Boolean(req.currentUser && req.currentUser.systemRole === 'moderator');
app.get('/api/data-cleanup/scan', userAccess.requireArea('source'), async (req, res) => {
  try { const scope = dataCleanupScope(req); res.json({ ok:true, moderator:dataCleanupIsModerator(req), result:await dataCleanup.scan(scope, { moderator:dataCleanupIsModerator(req) }) }); } catch (error) { res.status(error.statusCode||500).json({ error:error.message||String(error), code:error.code||'DATA_CLEANUP_SCAN_FAILED' }); }
});
app.get('/api/data-cleanup/reminder', userAccess.requireArea('source'), async (req, res) => {
  try { res.set('Cache-Control', 'no-store'); res.json({ ok:true, result:await dataCleanup.reminder({ moderator:dataCleanupIsModerator(req) }) }); } catch (error) { res.status(error.statusCode||500).json({ error:error.message||String(error), code:error.code||'DATA_CLEANUP_REMINDER_FAILED' }); }
});
app.post('/api/data-cleanup/reminder/dismiss', userAccess.requireArea('source'), async (req, res) => {
  try { res.json({ ok:true, result:await dataCleanup.dismissReminder({ moderator:dataCleanupIsModerator(req) }) }); } catch (error) { res.status(error.statusCode||500).json({ error:error.message||String(error), code:error.code||'DATA_CLEANUP_REMINDER_FAILED' }); }
});
/* Haftalık Data Temizliği kontrolü: açılış kritik yolunun dışında başlar,
   6 saatte bir yoklar; asıl iş son kontrolden 7 gün geçtiyse yapılır. */
const runDataCleanupWeeklyCheck = () => dataCleanup.weeklyCheck().catch(error => logRuntimeFailure('dataCleanupWeekly', error));
setTimeout(runDataCleanupWeeklyCheck, 120000).unref?.();
setInterval(runDataCleanupWeeklyCheck, 6 * 60 * 60 * 1000).unref?.();
app.post('/api/data-cleanup/apply', userAccess.requireArea('source'), express.json({ limit:'256kb' }), async (req, res) => {
  try { const scope = dataCleanupScope(req); const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.slice(0, 20000) : []; const result = await dataCleanup.apply(scope, ids, { moderator:dataCleanupIsModerator(req) }); userAccess.appendAudit(req.currentUser, 'DATA_CLEANUP_APPLY', 'source', { scope, removed:result.removed, failed:result.failed, freed:result.freed }); res.json({ ok:true, result }); } catch (error) { res.status(error.statusCode||500).json({ error:error.message||String(error), code:error.code||'DATA_CLEANUP_APPLY_FAILED' }); }
});
app.post('/api/data-maintenance/compact-local-db', userAccess.requireArea('source'), userAccess.requirePermission('manageBackup'), express.json({ limit:'16kb' }), async (req, res) => {
  try { const result=await dataMaintenance.compactLocalData({ keepUploadedTail:Number(req.body&&req.body.keepUploadedTail)||1000 }); userAccess.appendAudit(req.currentUser,'LOCAL_DB_COMPACT','source',{compacted:result.compacted,bytesFreed:result.bytesFreed}); res.json({ok:true,result}); } catch(error){res.status(error.statusCode||500).json({error:error.message||String(error),code:error.code||'LOCAL_DB_COMPACTION_FAILED'});}
});

app.get('/api/sync-settings', userAccess.requireArea('source'), async (_req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ ok: true, settings: await currentSyncStatus(), localDbPath: localDb.getFile() }); }
  catch (err) { apiError(res, err, 'Yerel senkron ayarları okunamadı.'); }
});
app.get('/api/sync-health', userAccess.requireModerator, async (_req, res) => {
  try {
    const reports = await syncNetworkTimeout(readSyncHealthReports, 15000, 'Sync health');
    const classified = syncHealth.classifyReports(reports);
    // Yalnız okuyan tarama; hatası cihaz sağlığı yanıtını düşürmez.
    const conflictCopies = await syncNetworkTimeout(async () => oneDriveConflictCopies.scanConflictCopies((await syncSettings.read()).sharedSyncRoot), 15000, 'OneDrive conflict copies')
      .catch(error => { logRuntimeFailure('syncHealth:conflictCopies', error); return { items:[], truncated:false, error:error.code || 'SCAN_FAILED' }; });
    res.json({ ...classified, devices:classified.devices.map(({ recordHashes, ...summary }) => summary), conflictCopies });
  } catch (error) { apiError(res, error, 'SYNC_HEALTH_UNAVAILABLE'); }
});
/* Tanı paylaşımı: ayar ve "Sorun bildir" her oturumlu kullanıcıya açıktır (kendi cihazı);
   cihaz listesi ve tüm cihazların ZIP paketi yalnız Moderatöre. */
app.get('/api/diagnostics/share', (_req, res) => { res.set('Cache-Control', 'no-store').json({ ok:true, status:diagnosticsShare.status() }); });
app.put('/api/diagnostics/share', express.json({ limit:'4kb' }), async (req, res) => {
  try {
    if (typeof (req.body && req.body.enabled) !== 'boolean') return res.status(400).json({ error:'enabled must be boolean', code:'DIAGNOSTICS_ENABLED_REQUIRED' });
    const result = await diagnosticsShare.setEnabled(req.body.enabled);
    userAccess.appendAudit(req.currentUser, 'DIAGNOSTICS_SHARE_SET', 'diagnostics', { enabled:result.enabled, removed:Boolean(result.removed) });
    res.json({ ok:true, result, status:diagnosticsShare.status() });
  } catch (error) { apiError(res, error, 'DIAGNOSTICS_SHARE_SAVE_FAILED'); }
});
app.post('/api/diagnostics/client-perf', express.json({ limit:'64kb' }), (req, res) => {
  try { diagnosticsShare.recordClientPerf(req.body); res.status(204).end(); }
  catch (error) { apiError(res, error, 'DIAGNOSTICS_CLIENT_PERF_FAILED'); }
});
// Sınır: en çok 3 ekran görüntüsü × 3 MB (base64 ile ~4 MB) + not; doğrulama lib/diagnostics-share.js'te.
app.post('/api/diagnostics/issues', express.json({ limit:'13mb' }), async (req, res) => {
  try {
    const profile = req.currentUser || {};
    const result = await diagnosticsShare.reportIssue({ note:req.body && req.body.note, activeModule:req.body && req.body.activeModule, attachments:req.body && req.body.attachments, userId:profile.id, displayName:profile.displayName });
    res.json({ ok:true, issue:result.issue, publish:result.publish, status:diagnosticsShare.status() });
  } catch (error) {
    if (error && error.statusCode) return res.status(error.statusCode).json({ error:error.message, code:error.code });
    apiError(res, error, 'DIAGNOSTICS_ISSUE_FAILED');
  }
});
app.get('/api/diagnostics/devices', userAccess.requireModerator, async (_req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ ok:true, ...(await diagnosticsShare.readDevices()) }); }
  catch (error) { apiError(res, error, 'DIAGNOSTICS_DEVICES_UNAVAILABLE'); }
});
app.get('/api/diagnostics/bundle', userAccess.requireModerator, async (req, res) => {
  try {
    const bundle = await diagnosticsShare.buildBundle();
    userAccess.appendAudit(req.currentUser, 'DIAGNOSTICS_BUNDLE_DOWNLOAD', 'diagnostics', { devices:bundle.devices, bytes:bundle.buffer.length });
    const stamp = bundle.createdAt.replace(/[:.]/g, '-');
    res.set('Cache-Control', 'no-store').type('application/zip').setHeader('Content-Disposition', `attachment; filename="BuyerLog-Diagnostics-${stamp}.zip"`);
    res.send(bundle.buffer);
  } catch (error) {
    if (error && error.statusCode) return res.status(error.statusCode).json({ error:error.message, code:error.code });
    apiError(res, error, 'DIAGNOSTICS_BUNDLE_FAILED');
  }
});
app.get('/api/sync-health/diff', userAccess.requireModerator, async (req, res) => {
  try {
    const reports = await syncNetworkTimeout(readSyncHealthReports, 15000, 'Sync health');
    const remote = reports.find(report => report.deviceId === String(req.query.deviceId || ''));
    if (!remote) return res.status(404).json({ error:'SYNC_HEALTH_DEVICE_NOT_FOUND' });
    const local = await currentSyncHealth(await syncSettings.read());
    res.json(syncHealth.compareReports(local, remote, { limit:200 }));
  } catch (error) { apiError(res, error, 'SYNC_HEALTH_UNAVAILABLE'); }
});
app.get('/api/sync-status', userAccess.requireArea('source'), async (_req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ ok: true, status: { ...(await currentSyncStatus()), startupPerformanceLog: startupPerformanceLog.slice() } }); }
  catch (err) { apiError(res, err, 'Sync durumu okunamadı.'); }
});
const STARTUP_CLIENT_MARKS = new Set([
  'APP_BOOT_START','FRONTEND_BOOT_START','FRONTEND_BOOTSTRAP_START','FRONTEND_BOOTSTRAP_READY','DOM_CREATION_READY',
  'CACHE_LOAD_START','CACHE_LOAD_READY','AUTH_USER_LOAD_START','AUTH_USER_LOAD_READY','AUTH_READY',
  'DATASOURCE_PREPARATION_START','DATASOURCE_PREPARATION_READY','FILTER_PIVOT_INIT_START','FILTER_PIVOT_INIT_READY',
  'IMAGE_THUMBNAIL_INIT_START','IMAGE_THUMBNAIL_INIT_READY','ACTIVE_MODULE_INIT_START','ACTIVE_MODULE_INIT_READY',
  'TABLE_RENDER_START','TABLE_RENDER_READY','UI_FIRST_RENDER','UI_READY',
  'PRE_FRONTEND_STEP_LOCAL_CONTEXT_START','PRE_FRONTEND_STEP_LOCAL_CONTEXT_READY','PRE_FRONTEND_STEP_XLSX_DEFERRED',
  'PRE_FRONTEND_STEP_CORE_RESOURCES_READY','PRE_FRONTEND_STEP_APP_SCRIPTS_START','PRE_FRONTEND_STEP_APP_SCRIPTS_READY',
  'PRE_FRONTEND_STEP_APP_MAIN_START','PRE_FRONTEND_STEP_APP_MAIN_READY','PRE_FRONTEND_STEP_UI_SHELL_READY',
]);
app.post('/api/startup/ready', express.json({ limit: '32kb' }), (req, res) => {
  const marks = Array.isArray(req.body && req.body.marks) ? req.body.marks : [];
  const emitted = new Set();
  for (const clientMark of marks) {
    const name=String(clientMark&&clientMark.name||'');
    if(!STARTUP_CLIENT_MARKS.has(name)||emitted.has(name))continue;
    emitted.add(name);
    const sourceDetail=clientMark&&clientMark.detail&&typeof clientMark.detail==='object'?clientMark.detail:{};
    markStartup(name, { ...sourceDetail, source: 'client', clientElapsedMs: Number(clientMark.atMs) || 0, durationMs: Number(sourceDetail.durationMs) || 0 });
  }
  markStartup('STARTUP_CLIENT_REPORT_RECEIVED', { source: 'server', clientMarkCount: emitted.size });
  trialWritePolicy.whenConfirmed(()=>{uiReadySignaled=true;scheduleBackgroundServices();});
  res.status(202).json({ ok: true, backgroundSyncDelayMs: BACKGROUND_SYNC_DELAY_MS });
});
// Koleksiyon birleşim çakışmaları (collection:*) aynı listede, yalnız erişilebilir sahipler için.
/* Arayüze yalnız özet gider (sınırlı önizleme): tam değerler büyük belge
   alanlarında tek JSON yanıtını V8 string sınırının ötesine taşıyordu. */
async function allSyncConflicts(profile) {
  const local = typeof localDb.listConflictSummaries === 'function' ? await localDb.listConflictSummaries() : (await localDb.listConflicts()).map(item => summarizeConflict(item));
  return [...local, ...(await collectionMergeConflictsFor(profile)).map(item => summarizeConflict(item))];
}
app.get('/api/sync-conflicts', userAccess.requireArea('source'), async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ ok: true, conflicts: await allSyncConflicts(req.currentUser) }); }
  catch (err) { apiError(res, err, 'Sync çakışmaları okunamadı.'); }
});
app.post('/api/sync-conflicts/:id/resolve', userAccess.requireArea('source'), express.json({ limit: '32kb' }), async (req, res) => {
  try {
    const choice = String(req.body && req.body.choice || 'current');
    let conflict;
    if (String(req.params.id).startsWith('collection:')) {
      await refreshCollectionPermissionScope(); // çözüm yazar: izin önce tazelenir
      const visible = (await collectionMergeConflictsFor(req.currentUser)).some(item => item.conflictId === req.params.id);
      if (!visible) return res.status(404).json({ error:'Koleksiyon çakışması bulunamadı.', code:'COLLECTION_CONFLICT_NOT_FOUND' });
      conflict = await collectionReplication.resolveMergeConflict(req.params.id, choice, (item, picked) => applyCollectionConflictChoice(req.currentUser, item, picked));
    } else conflict = await localDb.resolveConflict(req.params.id, choice, req.body && req.body.value);
    res.json({ ok: true, conflict: summarizeConflict(conflict), conflicts: await allSyncConflicts(req.currentUser) });
  } catch (err) {
    if (err && err.statusCode) return res.status(err.statusCode).json({ error: err.message, code: err.code });
    apiError(res, err, 'Sync çakışması çözülemedi.');
  }
});
app.put('/api/sync-settings', userAccess.requireArea('source'), express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const folder = String(req.body && (req.body.sharedSyncRoot ?? req.body.sharedSyncFolder) || '').trim();
    const requestedDbPath = String(req.body && (req.body.localDbPath ?? req.body.localDbFolder) || '').trim();
    if (!folder && !requestedDbPath) return res.status(400).json({ ok: false, error: 'Shared Sync Folder veya Local DB gerekli.' });
    const currentSync = await syncSettings.read(), syncFolder = folder || currentSync.sharedSyncRoot;
    let checkedHub = null;
    if (syncFolder) {
      checkedHub = await sharedHub.validate(syncFolder, { requireWrite:true });
      const localState = sharedHub.readLocalState();
      if (localState && localState.completed && localState.hubId && localState.hubId !== checkedHub.manifest.hubId) {
        if ((await localDb.pendingCount()) > 0) return res.status(409).json({ ok:false, error:'Bekleyen local değişiklikler varken farklı Shared Hub seçilemez.', code:'SHARED_HUB_PENDING_CHANGES' });
        return res.status(409).json({ ok:false, error:'Seçilen klasör farklı bir Buyer Log Shared Hub’a ait. Aynı Hub’ın yeni ağ yolunu seçin.', code:'SHARED_HUB_IDENTITY_MISMATCH' });
      }
    }
    if (requestedDbPath) {
      const dbFolder = path.extname(requestedDbPath).toLowerCase() === '.db' ? path.dirname(requestedDbPath) : requestedDbPath;
      if (path.resolve(dbFolder) !== path.resolve(path.dirname(localDb.getFile()))) await localDb.moveTo(dbFolder);
    }
    const settings = await syncSettings.save(checkedHub ? checkedHub.root : syncFolder, localDb.getFile());
    if (req.body && req.body.syncPeriodMinutes != null) await syncSettings.savePeriod(req.body.syncPeriodMinutes);
    if (req.body && req.body.packageRetentionDays != null) await syncSettings.saveRetentionDays(req.body.packageRetentionDays);
    const hubStatus = checkedHub ? await bootstrapSharedHub({ force:true }) : null;
    res.json({ ok: true, settings:await currentSyncStatus(), localDbPath: localDb.getFile(), hub:hubStatus });
  } catch (err) { apiError(res, err, 'Sync klasörü kaydedilemedi.'); }
});
app.put('/api/sync-period', userAccess.requireArea('source'), express.json({ limit: '4kb' }), async (req, res) => {
  try { res.json({ ok: true, status: await syncSettings.savePeriod(req.body && req.body.syncPeriodMinutes) }); }
  catch (err) { apiError(res, err, 'Sync periyodu kaydedilemedi.'); }
});
app.put('/api/sync-package-retention', userAccess.requireArea('source'), express.json({ limit: '4kb' }), async (req, res) => {
  try { res.json({ ok: true, status: await syncSettings.saveRetentionDays(req.body && req.body.packageRetentionDays) }); }
  catch (err) { apiError(res, err, 'Paket saklama süresi kaydedilemedi.'); }
});
app.post('/api/sync-settings/browse', userAccess.requireArea('source'), express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const settings = await syncSettings.read();
    const requested = String(req.body && req.body.initialFolder || '').trim();
    const isLocalDbBrowse = String(req.body && req.body.purpose || '') === 'local-db';
    const initialPath = requested || (isLocalDbBrowse ? path.dirname(localDb.getFile()) : settings.sharedSyncRoot) || '';
    const folder = await chooseFolderDialog({ mode:isLocalDbBrowse ? 'source' : 'network', initialPath });
    res.json(folder ? { ok: true, folder } : { ok: true, cancelled: true });
  }
  catch (err) { apiError(res, err, 'Sync klasörü seçilemedi.'); }
});
app.post('/api/sync-settings/test', userAccess.requireArea('source'), express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const settings=await syncSettings.read();
    const root=String(req.body && (req.body.sharedSyncRoot ?? req.body.sharedSyncFolder) || settings.sharedSyncRoot);
    const checked=await sharedHub.validate(root,{requireWrite:true});
    res.json({ok:true,folder:checked.root,hubId:checked.manifest.hubId,schemaVersion:checked.manifest.schemaVersion});
  } catch (err) { res.status(err.statusCode||400).json({ ok:false, error:err.message||String(err), code:err.code||'SHARED_HUB_TEST_FAILED' }); }
});
app.post('/api/sync-settings/sync-now', userAccess.requireArea('source'), async (req, res) => {
  try {
    const settings = await syncSettings.syncOnce();
    touchCollectionLiveUser(req.currentUser && req.currentUser.id);
    await pollCollectionReplicas().catch(error => logRuntimeFailure('collectionLivePoll', error));
    res.json({ ok: true, settings, localDbPath: localDb.getFile() });
  }
  catch (err) { apiError(res, err, 'Senkron başlatılamadı.'); }
});
// Üst Yenile menüsü, /api/refresh ile AYNI güncel grup üyelerini okur.
// Stale snapshot / sharedFilter bilgisine bakılmaz. Kaynak yetkisi korunur.
app.get('/api/refresh-targets', userAccess.requireArea('source'), (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({ linkedTargets: configuredRefreshMembers() });
  } catch (error) {
    apiError(res, error, 'Yenileme kapsamı okunamadı.');
  }
});

/* Asenkron model yenilemesini başlatan tek native yol. HTTP /api/refresh ve
   Paylaşılan yenileme servisi aynı fonksiyonu kullanır. */
function nativeRefreshTargets(rawTargets, value = null) {
  rawTargets = Array.isArray(rawTargets) ? rawTargets : null;
  const wanted = rawTargets ? rawTargets.filter(t => ['cp', 'orders', 'backlog', 'lfl', 'priceanalysis'].includes(String(t))) : null;
  return refreshTargetPlan(wanted, value);
}
function startNativeRefresh(currentUser, rawTargets, options = {}) {
  const id = sourceUserId(currentUser), commandKey = String(options.commandKey || '').slice(0, 220);
  // Aynı istek yeniden oynatılırsa ikinci bir yenileme başlatılmaz.
  const previous = refreshJobs.get(id);
  if (commandKey && previous && previous.commandKey === commandKey) return { started: false, replayed: true, job: refreshJobState(id) };
  if (refreshInFlight.has(id)) throw Object.assign(new Error('Bu kullanıcı için bir veri yenileme işlemi zaten devam ediyor.'), { code: 'OPERATION_IN_PROGRESS', statusCode: 409, job: refreshJobState(id) });
  const { targets, requestedTargets } = nativeRefreshTargets(rawTargets, currentUser);
  const filterError = sourceFilterRequiredError(requestedTargets, currentUser);
  if (filterError) throw filterError;
    const startedAt=new Date().toISOString();
    // Kaynak modu sözleşmesi dashboard/Excel/Database davranışı için mevcut
    // isimleri korur; ETA aynı politikayı yalnız profil anahtarı olarak okur.
    const refreshOverrides = loadOverrides();
    const selectedAsasMode = refreshOverrides.asasSourceMode === 'database' ? 'database' : 'excel';
    const selectedLflMode = refreshOverrides.lflSourceMode === 'database' ? 'database' : 'excel';
    const selectedAntrepoMode = ['database', 'dashboard'].includes(refreshOverrides.antrepoSourceMode) ? refreshOverrides.antrepoSourceMode : 'excel';
    const sourcePolicy={asasMode:selectedAsasMode,antrepoMode:selectedAntrepoMode,lflMode:selectedLflMode};
    const performanceProfile=refreshPerformanceProfile(currentUser,requestedTargets,sourcePolicy);
    const job={jobId:`${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`,running:true,phase:'source-setup',startedAt,startedMs:Date.now(),error:null,
      requestedTargets:requestedTargets.slice(),loadedAt:null,controller:new AbortController(),cancelRequested:false,commitStarted:false,
      operations:[],performanceProfile,eta:refreshPerformance.estimate(performanceProfile),diagnosis:null,commandKey};
    refreshJobs.set(id,job);refreshInFlight.add(id);
    void refreshPerformance.refreshSharedCache().then(()=>{if(job.running)job.eta=refreshPerformance.estimate(job.performanceProfile);});
    performRefresh(id,currentUser,targets&&targets.length?targets:null,{signal:job.controller.signal,sourcePolicy:{asasMode:selectedAsasMode,antrepoMode:selectedAntrepoMode,lflMode:selectedLflMode},refreshId:job.jobId}).then(result=>{
      job.summary={...result.summary,historyItemId:result.historyItem?result.historyItem.id:null};
      job.connections=result.modelRefresh&&result.modelRefresh.connections||null;job.loadedAt=cacheForUser(id).loadedAt||null;job.metrics=result.metrics||null;
      const last=Array.isArray(job.phases)?job.phases[job.phases.length-1]:null;
      if (last && !last.endedMs) { last.endedMs = Date.now(); last.ms = last.endedMs - last.startedMs; }
      job.phase='done';
    }).catch(err=>{
      logRuntimeFailure('modelRefresh',err);job.phase='error';
      job.error=String(err&&(err.publicMessage||err.message)||'Yenileme başarısız oldu.');
      job.errorCode=(err&&err.code)||'MODEL_REFRESH_FAILED';job.repairAction=err&&err.repairAction||null;
      job.diagnosis=refreshErrorDiagnostics.diagnoseRefreshError(err,{
        operations:job.operations,
        sourcePolicy,
        requestedTargets:requestedTargets.slice(),
      });
    }).finally(()=>{
      job.running=false;job.finishedAt=new Date().toISOString();job.elapsedMs=Date.now()-job.startedMs;
      const status=job.phase==='done'?'done':(job.errorCode==='REFRESH_CANCELLED'?'cancelled':'error');
      let finalProfile=job.performanceProfile;
      if(status==='done'){try{finalProfile=refreshPerformanceProfile(currentUser,requestedTargets,sourcePolicy);}catch(error){logRuntimeFailure('refreshPerformanceProfile:final',error);}}
      void refreshPerformance.record({eventId:job.jobId,startedAt:job.startedAt,finishedAt:job.finishedAt,durationMs:job.elapsedMs,status,profile:finalProfile});
      refreshInFlight.delete(id);
    });
    return {started:true,job:refreshJobState(id)};
}
app.post('/api/refresh', userAccess.requireArea('source'), async (req, res) => {
  const id = sourceUserId(req);
  if (refreshInFlight.has(id)) {
    return res.status(409).json({ error: 'Bu kullanıcı için bir veri yenileme işlemi zaten devam ediyor.', code: 'OPERATION_IN_PROGRESS', job: refreshJobState(id) });
  }

  // Eski davranış (isteği yanıt dönene kadar bekletmek) korunuyor; testler ve
  // otomasyon bunu { sync: true } ile isteyebilir.
  const wantSync = Boolean(req.body && req.body.sync);
  // Yalnız belirli sayfaları yenile: ['cp'], ['orders'], ['backlog'], ['lfl'] veya birkaçı.
  const rawTargets = req.body && Array.isArray(req.body.targets) ? req.body.targets : null;
  const { targets, requestedTargets } = nativeRefreshTargets(rawTargets, req.currentUser);
  const filterError = sourceFilterRequiredError(requestedTargets,req.currentUser);
  if (filterError) {
    return res.status(filterError.statusCode).json({ error: filterError.message, code: filterError.code, sourceFilterRequired: true, sourceFilterStatus: filterError.filterStatus });
  }

  if (!wantSync) {
    try { return res.status(202).json(startNativeRefresh(req.currentUser, rawTargets)); }
    catch (err) { if (err && err.code === 'OPERATION_IN_PROGRESS') return res.status(409).json({ error: err.message, code: err.code, job: err.job }); return apiError(res, err, 'Yenileme başlatılamadı.'); }
  }
  const syncStartedAt=new Date().toISOString(),syncStartedMs=Date.now();
  const syncEventId=`sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`;
  const syncOverrides=loadOverrides(),syncSourcePolicy={
    asasMode:syncOverrides.asasSourceMode==='database'?'database':'excel',
    antrepoMode:['database','dashboard'].includes(syncOverrides.antrepoSourceMode)?syncOverrides.antrepoSourceMode:'excel',
    lflMode:syncOverrides.lflSourceMode==='database'?'database':'excel',
  };
  const syncPerformanceProfile=refreshPerformanceProfile(req.currentUser,requestedTargets,syncSourcePolicy);
  refreshInFlight.add(id);
  try {
    const result=await performRefresh(id,req.currentUser,targets&&targets.length?targets:null,{sourcePolicy:syncSourcePolicy,refreshId:syncEventId});
    const response = await buildResponse(req.currentUser);
    response.refreshSummary = { ...result.summary, historyItemId: result.historyItem ? result.historyItem.id : null };
    const refreshHistoryStore = loadRefreshHistory(id);
    response.refreshHistory = refreshHistoryStore.items;
    response.refreshHistoryRevision = refreshHistoryStore._revision;
    sendDateSafeJson(res,response);
    let finalSyncProfile=syncPerformanceProfile;
    try{finalSyncProfile=refreshPerformanceProfile(req.currentUser,requestedTargets,syncSourcePolicy);}catch(_){}
    void refreshPerformance.record({eventId:syncEventId,startedAt:syncStartedAt,finishedAt:new Date().toISOString(),
      durationMs:Date.now()-syncStartedMs,status:'done',profile:finalSyncProfile});
  } catch (err) {
    void refreshPerformance.record({eventId:syncEventId,startedAt:syncStartedAt,finishedAt:new Date().toISOString(),
      durationMs:Date.now()-syncStartedMs,status:err&&err.code==='REFRESH_CANCELLED'?'cancelled':'error',profile:syncPerformanceProfile});
    logRuntimeFailure('modelRefresh', err);
    const message = err && (err.publicMessage || err.message) ? (err.publicMessage || err.message) : 'Yenileme başarısız oldu.';
    const diagnosis = refreshErrorDiagnostics.diagnoseRefreshError(err, {
      sourcePolicy: syncSourcePolicy,
      requestedTargets: requestedTargets.slice(),
    });
    res.status(Number(err && err.statusCode) || 500).json({
      error: message,
      code: (err && err.code) || 'MODEL_REFRESH_FAILED',
      repairAction: err && err.repairAction || null,
      diagnosis,
    });
  } finally { refreshInFlight.delete(id); }
});
app.post('/api/refresh-cancel', userAccess.requireArea('source'), (req,res) => {
  const job=refreshJobs.get(sourceUserId(req));
  if(!job||!job.running)return res.json({ok:true,running:false});
  if(job.commitStarted)return res.status(409).json({ok:false,running:true,cancelAccepted:false,error:'Yenileme güvenli yayın aşamasına geçti; veri bütünlüğü için bu kısa aşama tamamlanıyor.',job:refreshJobState(sourceUserId(req))});
  job.cancelRequested=true;
  if(job.controller&&!job.controller.signal.aborted)job.controller.abort();
  res.json({ok:true,running:true,cancelAccepted:true,job:refreshJobState(sourceUserId(req))});
});

/* v6.44 — CANLI SENKRONİZASYON AKIŞI.
   Sekme açılışında bağlanır, sunucu kapanana veya sekme kapanana kadar açık
   kalır. Ayrı bir keep-alive gerekmez; heartbeat/goodbye pencere ömrünü zaten
   yönetiyor, bu bağlantı yalnız değişiklik sinyali taşır. */
app.get('/api/live-events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
  });
  res.flushHeaders?.();
  res.write(': connected\n\n');
  // v7.19: abonenin isteği saklanır ki yayın anında oturum profili TAZE olarak
  // çözülebilsin. Profil nesnesini kopyalayıp saklasaydık, oturum sürerken
  // yetkisi daraltılan bir kullanıcı eski kapsamıyla veri almaya devam ederdi.
  const entry = liveEvents.addClient(res, String(req.query.clientId || ''), { req });
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 25000);
  req.on('close', () => { clearInterval(ping); liveEvents.removeClient(entry); });
});

/* v7.19 — CANLI YAMANIN ABONE BAZINDA YETKİ SÜZGECİ.

   SSE tek bir yayın akışıdır; aboneler farklı veri kapsamlarına sahiptir. Bir
   satırın alan değerleri (Supp. FOB fiyatı, notlar, revize tarihler) o siparişi
   göremeyen bir aboneye ASLA gönderilmemelidir (§32).

   Görünürlük kararı, yazma yetkisiyle AYNI otoriteden alınır: son başarılı
   Moderatör ASAS anlık görüntüsündeki sipariş satırları (authoritativeOrderRows
   — kod bazında indeksli, O(1)) ve kullanıcının veri kapsamı. Kullanıcının
   klasörleri veya istemciden gelen hiçbir değer otorite değildir.

   Fark: yazma "siparişin BÜTÜN satırları kapsamımda mı" diye sorar; görünürlük
   "EN AZ BİR satırı kapsamımda mı" diye sorar — projeksiyonun satır süzgeciyle
   aynı semantik.

   Horizon (sezon/tarih penceresi) bilerek süzgece girmez: o bir görünüm
   penceresidir, yetki sınırı değil. Kapsam içinde ama horizon dışında bir satır
   zaten istemcinin elinde yoktur, gelen yama sessizce eşleşmez.

   Küme kurulmaz, sipariş başına tekil kontrol yapılır: bir olayda yalnız birkaç
   sipariş değişir. Onbinlerce satırı taramak, her yazmada her aboneye bir
   tarama maliyeti bindirirdi. */
function liveEventCanSeeOrder(profile, orderCode, precomputed = null) {
  const manageAll = precomputed && typeof precomputed.manageAll === 'boolean'
    ? precomputed.manageAll
    : Boolean(profile && userAccess.hasPermission(profile, 'manageAllOrders'));
  if (manageAll) return true;
  const rows = userAccess.authoritativeOrderRows(Number(orderCode));
  if (!rows.length) return false; // otorite bilmiyorsa gönderme
  return userAccess.filterRowsByScope(profile, rows).length > 0;
}
liveEvents.setReloadAuthorizer((entry, event, meta) => {
  const profile = entry && entry.req ? userAccess.sessionProfile(entry.req) : null;
  if (!profile) return false;
  if (event.area === 'collection' || event.area === 'collection-permissions') {
    const ownerId = String(event.ownerId || '');
    if (!ownerId) return false;
    // A revoked recipient must still refresh its workspace list to drop access.
    if (event.area === 'collection-permissions' && String(profile.id) === String(meta && meta.granteeId || '')) return true;
    return Boolean(userAccess.collectionAccessLevel(profile, ownerId));
  }
  // Otomasyon bildirimi kişiseldir: yalnız otomasyonun sahibine gider.
  if (event.area === 'automation-notices') return Boolean(event.ownerId) && String(profile.id) === String(event.ownerId);
  // CP Yol kilometre taşı sinyali (değer taşımaz) yalnız CP alanına gider.
  if (event.area === 'cpMilestones') return userAccess.hasArea(profile, 'cp');
  // Değersiz görsel kaydı sinyali yalnız model görseli gösteren alanlara gider.
  if (event.area === 'model-images') return ['koleksiyon', 'cp', 'orders'].some(area => userAccess.hasArea(profile, area));
  return true;
});
liveEvents.setPatchAuthorizer((entry, rowPatches, event) => {
  if (!Array.isArray(rowPatches) || !rowPatches.length) return [];
  let profile = null;
  try { profile = entry && entry.req ? userAccess.sessionProfile(entry.req) : null; }
  catch (_) { return []; }
  if (!profile) return []; // oturumu düşmüş abone veri almaz
  try {
    /* v7.21 — Koleksiyon farklı bir yetki kuralına tabidir.

       Sipariş kapsamı satır satır sorulur; Koleksiyon ise SAYFA bazında
       yetkilendirilir: kullanıcının o workspace'e erişimi ya vardır ya yoktur.
       Erişimi yoksa hiçbir satır gönderilmez — kısmi süzme diye bir şey yok. */
    if (event && event.area === 'collection') {
      const ownerId = String(event.ownerId || '');
      if (!ownerId) return [];
      return userAccess.collectionAccessLevel(profile, ownerId) ? rowPatches : [];
    }
    const precomputed = { manageAll: Boolean(userAccess.hasPermission(profile, 'manageAllOrders')) };
    if (precomputed.manageAll) return rowPatches;
    const seen = new Map();
    return rowPatches.filter(item => {
      const code = Number(item && item.orderCode);
      if (!Number.isFinite(code)) return false;
      if (!seen.has(code)) seen.set(code, liveEventCanSeeOrder(profile, code, precomputed));
      return seen.get(code);
    });
  } catch (error) { logRuntimeFailure('liveEventPatchScope', error); return []; }
});

const ROW_PATCH_IDENTITY_KEYS = new Set(['model','modelName','ccode','colourCode','colorCode','plmId','imagePlmId','imageColourCode']);
const ROW_PATCH_INCREMENTAL_KEYS = new Set([...ROW_PATCH_IDENTITY_KEYS,'notes','suppFob','suppFobMeta','delType','dates','importance','imageRef','noteColumns']);
function rowPatchIncrementalSafe(patch) {
  if (!patch || typeof patch !== 'object') return false;
  if (Object.keys(patch).some(key => !ROW_PATCH_INCREMENTAL_KEYS.has(key))) return false;
  if (patch.dates && Object.values(patch.dates).some(value => value == null || value === '')) return false;
  // Lojistik segment girdisi (Del. Type, Ex-factory; null "Kaynağa dön" dahil) artık artımlıdır: satırın segmentleri
  // tam kurulumla aynı kuralla yeniden kurulur (projection-row-patch.js → parse.refreshCpLogisticRow). Kurulamayan
  // satır yazım anında güvenli tam kuruluma düşer (rowPatchRequiresFullBuild → kira + tam kurulum).
  return true;
}
/* v7.19 — Canlı olayın yama olarak gidip gidemeyeceğine karar verir.

   Kural kasıtlı olarak katı: TEK bir öğe bile artımlı uygulanamıyorsa tur
   yeniden yüklemeye düşer. Yarım yama uygulamak, karşı ekranda sessiz veri
   sapması demektir — açık ara en pahalı hata türü (§142). */
function liveRowPatchesFor(items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return null;
  const clean = list
    .filter(item => item && Number.isFinite(Number(item.orderCode)) && rowPatchIncrementalSafe(item.patch))
    .map(item => ({ orderCode: Number(item.orderCode), patch: item.patch }));
  return clean.length === list.length ? clean : null;
}
// Satır yaması tek tanımı: lib/projection-row-patch.js (okuma modeli işçisi de kullanır).
const { applyIncrementalProjectionPatch, projectionPatchMatches } = require('./lib/projection-row-patch');
// cpRows (isteğe bağlı): CP modülünde yamalanan satırlar yazımdan sonra buraya (okuma modeli doğrulaması, cp-row-patch-log).
async function rewriteProjectionCacheForRowPatches(currentUser, beforeContext, items, cpRows=null) {
  const clean=(Array.isArray(items)?items:[]).filter(item=>item&&Number.isFinite(Number(item.orderCode))&&rowPatchIncrementalSafe(item.patch));
  if (!beforeContext || !clean.length || clean.length !== (Array.isArray(items)?items.length:0)) return false;
  const afterContext=pageProjectionContext(currentUser);
  if (String(beforeContext.contextHash)===String(afterContext.contextHash)) return false;
  const shared=loadOverrides(),overrides=effectiveOverridesForUser(afterContext.id,shared);
  // Sipariş özeti STATUS / Ant. Arrival / Del. Type: yamalanan siparişler için tam kurulumla aynı kurucudan (yalnız bellekteki
  // kaynakla; yoksa özet satırı güvenli tam kuruluma düşer — projection-row-patch).
  let orderSummaryLogistic=null;
  try{const active=cacheForUser(afterContext.id);if(active&&active.asasOrders)orderSummaryLogistic=require('./lib/projection-rewrite').orderSummaryLogisticContext(clean,rawOrdersForTarget(active,'cp'),antrepoForTarget(active,'cp'),overrides);}
  catch(error){logRuntimeFailure('orderSummaryLogisticContext',error);}
  /* #1078 takip (WS7b): ağır JSON işi projection-rewrite işçisinde, yalnız değişen modül yazılır,
     kuyrukta ardışık bekleyen yeniden yazımlar birleşir; sonuç aşağıdaki eski yolla birebir aynıdır
     (parite: tests/projection-rewrite-incremental.test.js, scripts/parity-projection-rewrite.js).
     Override bağlamı kayıt anında alınır (eski yoldaki gibi). Geri dönüş: BL_PROJECTION_REWRITE_INCREMENTAL=0. */
  if (String(process.env.BL_PROJECTION_REWRITE_INCREMENTAL ?? '') !== '0') {
    const result=await pageProjectionCache.rewriteRowPatches(afterContext.id,{
      fromContextHash:beforeContext.contextHash,toContextHash:afterContext.contextHash,
      items:clean,context:require('./lib/projection-rewrite').rowPatchContext({...overrides,orderSummaryLogistic},clean,shared),collectCpRows:Boolean(cpRows),
    });
    if (result && cpRows) { cpRows.push(...(result.cpRows||[])); cpRows.json=require('./lib/compute-tasks').serialize(cpRows,'projection'); }
    return Boolean(result && result.manifest);
  }
  const legacyContext={...overrides,cpRowStored:shared,orderSummaryLogistic};
  const manifest=await pageProjectionCache.rewriteGeneration(afterContext.id,{
    fromContextHash:beforeContext.contextHash,toContextHash:afterContext.contextHash,
    transform:(_module,payload)=>{
      if (!payload || typeof payload!=='object') return payload;
      const lists=[];
      if (Array.isArray(payload.rows)) lists.push(payload.rows);
      if (Array.isArray(payload.orderSummary)) lists.push(payload.orderSummary);
      for (const rows of lists) for (const row of rows) for (const item of clean) {
        if (projectionPatchMatches(row,item)) {
          applyIncrementalProjectionPatch(row,item.patch,legacyContext,_module!=='orders',{cpStored:_module==='cp'&&rows===payload.rows,orderSummary:rows===payload.orderSummary||_module==='order-summary'});
          if (cpRows && _module==='cp' && rows===payload.rows && !cpRows.includes(row)) cpRows.push(row);
        }
      }
      if (cpRows && _module==='cp') cpRows.json=require('./lib/compute-tasks').serialize(cpRows,'projection');
      return payload;
    },
  });
  return Boolean(manifest);
}

/* #1071: Kayıt rotaları yazımdan önceki projeksiyon bağlamını yalnız önbellek yamalamak için alır.
   Bağlam yetki özetini (computeAccessContext) okur; özet compute havuzunda hazırlanırken
   (kuyruk/işçi hatası) COMPUTE_ACCESS_NOT_READY atar. Bu, kullanıcı kaydını reddettirmez:
   bağlam yoksa önbellek yaması atlanır, sonraki okuma yeni bağlamla yeniden kurar. */
function writeProjectionContext(currentUser){
  try{return pageProjectionContext(currentUser);}
  catch(error){logRuntimeFailure('writeProjectionContext',error);return null;}
}
// The override write is already durable; rewriting every cached module
// (gunzip → patch → gzip) took seconds on large data and delayed the save
// acknowledgement. It starts now, serialized per user, and cache reads wait
// for it (page-projection-cache pendingRewrites).
function queueProjectionCacheRowPatches(currentUser,beforeContext,items,label,rowPatch=null){
  const cpRows=rowPatch?[]:null;
  rewriteProjectionCacheForRowPatches(currentUser,beforeContext,items,cpRows)
    .then(ok=>{if(rowPatch)cpRowPatchLog().settle(rowPatch,{ok:Boolean(ok)&&typeof cpRows.json==='string',rowsJson:cpRows.json});})
    .catch(cacheError=>{if(rowPatch)cpRowPatchLog().settle(rowPatch,{ok:false});logRuntimeFailure(label,cacheError);});
  return true;
}
/* CP satır yaması günlüğü (#1078 WS5): okuma modeli yeni projeksiyon neslini beklemeden bu yamaları uygular.
   Bağlam damgaları okuma kapısınınkiyle (computeReadContext) aynıdır; yama bağlamı yeniden yazımla aynı kaynaktan. */
let cpRowPatchLogInstance=null;
function cpRowPatchLog(){return cpRowPatchLogInstance||(cpRowPatchLogInstance=require('./lib/read-model/cp-row-patch-log').createCpRowPatchLog());}
function recordCpRowPatches({user,before,items}){
  try{
    const read=computeReadContext(user),shared=loadOverrides(),overrides=effectiveOverridesForUser(read.id,shared),notes=overrides.notesmap||{},notesmap={};
    for(const item of items){
      const patch=item.patch||{};
      for(const key of [parseLib.orderLineKey(item.orderCode,patch.model,patch.ccode),parseLib.orderCodeKey(item.orderCode)])if(notes[key])notesmap[key]=notes[key];
    }
    return cpRowPatchLog().record({userId:String(user.id),before,after:read.contextHash,items,safe:rowPatchIncrementalSafe,
      context:{notesmap,noteColumnDefs:overrides.noteColumnDefs||[],transitRules:overrides.transitRules||[],
        // Del. Type yamasında satırın etkin override'ı (satır | sipariş anahtarı): projeksiyon yeniden yazımıyla aynı seçim.
        delmap:require('./lib/projection-rewrite').rowPatchContext(overrides,items).delmap||{},
        cpRowStored:cpRowStoredLib.pickCpRowStoredMaps(shared,items)}});
  }catch(error){logRuntimeFailure('cpRowPatchLog',error);return null;}
}
/* ADR-0003 §6F (#1236 pilotu; 2026-11-27 varsayılan, bayrak kaldırıldı): eski kayıt yolları (PATCH /api/overrides/:kod,
   /batch, /batch-suppfob) da artımlı uygulanabilir yamalarını aynı günlüğe yazar. Yeni mekanizma değildir: alan kuralı
   (rowPatchIncrementalSafe), uygulama (applyIncrementalProjectionPatch), zincir ve gerçek nesille doğrulama
   (settle → verifyRows) satır kaydıyla (cp-row-save) aynıdır. Tek öğe bile güvenli değilse kayıt yapılmaz (record null)
   ve okuma bugünkü yola (kira) düşer.
   Sıra satır kaydıyla aynıdır: okuma bağlamı damgası (computeReadContext; paylaşılan revizyonu içerir) YAZIMDAN ÖNCE
   alınır (legacyCpReadBefore), kayıt yazımın hemen ardından yapılır (recordLegacyCpRowPatches).
   'importance' yaması kaydedilmez: applyImportanceToRow overrides.importancemap + önem ayarlarını okur, günlüğün kayıtlı
   bağlamı (notesmap, not sütunları, transit kuralları, cpRowStored) bunları taşımaz; sanal satır doğrulamaya kadar gerçek
   nesilden farklı olurdu. Satır kaydı (POST /rows) bu alanı yazmadığından bugüne kadar görünmeyen bir boşluktur.
   Çalışma zamanı anahtarı yoktur: zincir yok / doğrulama uyuşmazlığı (verifyRows) her zaman kira + tam hesaba döner. */
function legacyCpReadBefore(beforeContext){
  if(!beforeContext)return null;
  try{return computeReadContext(null,beforeContext).contextHash;}
  catch(error){logRuntimeFailure('cpRowPatchLegacy',error);return null;}
}
function recordLegacyCpRowPatches(currentUser,readBefore,items){
  if(readBefore==null||!currentUser)return null;
  if(!Array.isArray(items)||items.some(item=>item&&item.patch&&Object.prototype.hasOwnProperty.call(item.patch,'importance')))return null;
  return recordCpRowPatches({user:currentUser,before:readBefore,items});
}

function assertAutomaticDatesReadOnly(currentUser,items){
  const sourceFields=['shipConfirmationDate','shippingApproval','loadingApprovalDate','Buying Son Onay Tarihi','_exFactoryRevision'];
  if(items.some(item=>sourceFields.some(key=>Object.prototype.hasOwnProperty.call(item?.patch||{},key)||Object.prototype.hasOwnProperty.call(item?.patch?.dates||{},key)))){
    throw Object.assign(new Error('ASAS yükleme onay tarihi elle değiştirilemez. / The loading approval date from ASAS cannot be edited manually.'),{code:'AUTOMATIC_DATE_READ_ONLY',statusCode:409});
  }
  const relevant=items.filter(item=>item?.patch?.dates&&Object.prototype.hasOwnProperty.call(item.patch.dates,'exFactory'));
  if(!relevant.length)return;
  const active=cacheForUser(sourceUserId(currentUser)),overrides=effectiveOverridesForUser(sourceUserId(currentUser));
  const codes=new Set(relevant.map(item=>parseLib.orderCodeKey(item.orderCode)));
  const sources=[...new Set(['cp','orders','backlog'].flatMap(target=>active.asasOrdersByTarget?.[target]||active.asasOrders||[]))];
  const rows=applyDateOverrides(sources.filter(row=>codes.has(parseLib.orderCodeKey(row.ocode))),overrides);
  for(const item of relevant){
    // Match db.overrideWriteKey exactly: partial selectors are order-wide;
    // canonical line keys normalize case, accents and repeated whitespace.
    const patch=item.patch,line=patch.model&&patch.ccode?parseLib.orderLineKey(item.orderCode,patch.model,patch.ccode):null;
    if(rows.some(row=>parseLib.orderCodeKey(row.ocode)===parseLib.orderCodeKey(item.orderCode)&&(!line||parseLib.orderLineKeyOf(row)===line)&&row._exFactoryRevision?.source==='loading-approval')){
      throw Object.assign(new Error('Yükleme onayından gelen otomatik Ex-Factory değiştirilemez. / Automatic Ex-Factory from loading approval cannot be edited.'),{code:'AUTOMATIC_DATE_READ_ONLY',statusCode:409});
    }
  }
}
app.post('/api/overrides/batch', async (req, res) => {
  try {
    const items = modelImageRegistry.normalizeItems((req.body || {}).items);
    if (!Array.isArray(items)) return res.status(400).json({ error: 'items (dizi) zorunlu.', code: 'VALIDATION_ERROR' });
    if (rejectUnauthorizedOrders(req, res, items.map(item => item && item.orderCode))) return;
    if (rejectSharedOwnerWrites(req, res, items)) return;
    if(items.some(item=>Object.prototype.hasOwnProperty.call(item?.patch?.dates||{},'exFactory'))&&!Array.isArray(cacheForUser(req.currentUser).asasOrders))await ensureDataLoaded(req.currentUser);
    assertAutomaticDatesReadOnly(req.currentUser,items);
    const beforeContext=writeProjectionContext(req.currentUser);
    const readBefore=legacyCpReadBefore(beforeContext);
    const saved = patchOrderOverrides(items, requestRevision(req), requestSuppFobRevision(req), { actor: noteActorOf(req.currentUser) });
    const rowPatch=recordLegacyCpRowPatches(req.currentUser,readBefore,items);
    void sharedRevisionStore.update('cpOverrides',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    const pageCachePatchQueued=queueProjectionCacheRowPatches(req.currentUser,beforeContext,items,'rowProjectionCachePatch',rowPatch);
    userAccess.appendAudit(req.currentUser, 'ORDER_BATCH_UPDATE', 'orders', { orderCodes: items.map(item=>Number(item&&item.orderCode)).filter(Number.isFinite), count: items.length });
    liveEvents.notifyChange('orders', requestClientId(req), { rowPatches: liveRowPatchesFor(items) });
    res.set('ETag', `"${saved.revision}"`);
    res.json({ ok: true, updated: saved.updated, overrides: saved.overrides, revision: saved.revision, revisions: saved.revisions, skipped: saved.skipped || [], pageCachePatchQueued });
  } catch (err) { apiError(res, err, 'Toplu sipariş düzenlemeleri kaydedilemedi.'); }
});

// Kullanıcı düzenlemesi (sub-manufacturer, not, teslimat tipi) kalıcı kaydedilir.
// body: { orderCode, notes?: {Notes?,EkNot?}, subManufacturer?, licensor?, suppFob?, delType? }
app.patch('/api/overrides/:orderCode', async (req, res) => {
  try {
    const orderCode = Number(req.params.orderCode);
    if (!Number.isFinite(orderCode)) return res.status(400).json({ error: 'Geçerli sipariş kodu zorunlu.', code: 'VALIDATION_ERROR' });
    if (rejectUnauthorizedOrders(req, res, [orderCode])) return;
    if (rejectSharedOwnerWrites(req, res, [{ orderCode, patch:req.body || {} }])) return;
    if(Object.prototype.hasOwnProperty.call(req.body?.dates||{},'exFactory')&&!Array.isArray(cacheForUser(req.currentUser).asasOrders))await ensureDataLoaded(req.currentUser);
    assertAutomaticDatesReadOnly(req.currentUser,[{orderCode,patch:req.body||{}}]);
    const beforeContext=writeProjectionContext(req.currentUser);
    const readBefore=legacyCpReadBefore(beforeContext);
    /* İstemci kaynaklı "origin" alanı veri değildir; yama gövdesinden ayıklanır —
       yoksa sipariş kaydına anlamsız bir alan sızar ve canlı yayınla bütün
       cihazlara dağılırdı. */
    const { origin: _ignoredOrigin, ...patchBody } = req.body && typeof req.body === 'object' ? req.body : {};
    const saved = patchOrderOverride(orderCode, patchBody, requestRevision(req), requestSuppFobRevision(req), { actor: noteActorOf(req.currentUser) });
    const rowPatch=recordLegacyCpRowPatches(req.currentUser,readBefore,[{orderCode,patch:patchBody}]);
    void sharedRevisionStore.update('cpOverrides',{actorId:req.currentUser.id}).catch(error=>logRuntimeFailure('sharedRevision',error));
    const pageCachePatchQueued=queueProjectionCacheRowPatches(req.currentUser,beforeContext,[{orderCode,patch:patchBody}],'rowProjectionCachePatch',rowPatch);
    userAccess.appendAudit(req.currentUser, 'ORDER_UPDATE', String(orderCode), {
      fields: Object.keys(patchBody).filter(key => !/^expected/.test(key)),
    });
    liveEvents.notifyChange('orders', requestClientId(req), { rowPatches: liveRowPatchesFor([{ orderCode, patch: patchBody }]) });
    // CP görsel bağlama/kaldırma kanonik kaydı da değiştirir (Koleksiyon hücreleri aynı kaydı okur).
    if (Object.prototype.hasOwnProperty.call(patchBody, 'imageRef')) notifyModelImageRegistryChanged(requestClientId(req), req.currentUser.id);
    res.set('ETag', `"${saved.revision}"`);
    res.json({ ok: true, overrides: saved.overrides, revision: saved.revision, revisions: saved.revisions, pageCachePatchQueued });
  } catch (err) { apiError(res, err, 'Sipariş düzenlemesi kaydedilemedi.'); }
});

// CP satır kaydı (#1078 WS5 alt PR 3): alan bazlı karşılaştırmalı yazma; yetki ve yan etkiler yukarıdaki rotalarla aynı.
require('./lib/read-model/cp-row-save').registerCpRowSaveRoute(app,{
  patchRows:(items,options)=>require('./db').patchOrderOverrideRows(items,options),
  rejectUnauthorizedOrders,rejectSharedOwnerWrites,assertAutomaticDatesReadOnly,pageProjectionContext:writeProjectionContext,queueProjectionCacheRowPatches,liveRowPatchesFor,noteActorOf,apiError,
  readContextHashOf:context=>computeReadContext(null,context).contextHash,recordRowPatches:recordCpRowPatches,
  ensureAutomaticDateSource:async(req,items)=>{if(items.some(item=>Object.prototype.hasOwnProperty.call(item.patch.dates||{},'exFactory'))&&!Array.isArray(cacheForUser(req.currentUser).asasOrders))await ensureDataLoaded(req.currentUser);},
  notifyShared:user=>{void sharedRevisionStore.update('cpOverrides',{actorId:user.id}).catch(error=>logRuntimeFailure('sharedRevision',error));},
  appendAudit:(user,action,target,detail)=>userAccess.appendAudit(user,action,target,detail),
  notifyLive:(req,patches)=>liveEvents.notifyChange('orders',requestClientId(req),{rowPatches:patches}),
});

async function rewriteProjectionCacheForImageItems(currentUser,beforeContext,items){
  const exact=new Map(),byPlm=new Map();
  for(const item of Array.isArray(items)?items:[]){
    const plm=parseLib.normalizePlmImageId(item&&item.plmId),colour=parseLib.normalizeCpImageColourCode(item&&item.colourCode),ref=item&&item.imageRef!=null?String(item.imageRef).trim():'';
    if(!plm)continue;if(colour)exact.set(`${plm}\u0000${colour}`,ref);else byPlm.set(plm,ref);
  }
  if(!beforeContext||(!exact.size&&!byPlm.size))return false;
  const afterContext=pageProjectionContext(currentUser);
  if(String(beforeContext.contextHash)===String(afterContext.contextHash))return false;
  const manifest=await pageProjectionCache.rewriteGeneration(afterContext.id,{
    fromContextHash:beforeContext.contextHash,toContextHash:afterContext.contextHash,
    transform:(_module,payload)=>{
      if(!Array.isArray(payload&&payload.rows))return payload;
      for(const row of payload.rows){
        const plm=parseLib.normalizePlmImageId(row&&row['PLM ID']),colour=parseLib.normalizeCpImageColourCode(row&&row['C.Code']);
        if(!plm)continue;const key=`${plm}\u0000${colour}`,hasExact=exact.has(key),ref=hasExact?exact.get(key):byPlm.get(plm);
        if(!hasExact&&!byPlm.has(plm))continue;
        row._imageRef=ref||'';row._imageUrl=ref?`/api/cp-images/${encodeURIComponent(ref)}`:'';
      }
      return payload;
    },
  });
  return Boolean(manifest);
}

app.post('/api/plm-image-links', userAccess.requireArea('koleksiyon'), async (req, res) => {
  try {
    assertModelImageMutable();
    const items = (req.body || {}).items;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'items (dizi) zorunlu.', code: 'VALIDATION_ERROR' });
    const beforeContext=writeProjectionContext(req.currentUser);
    const saved = patchPlmImageLinks(items, requestRevision(req));
    /* MANUEL SAHİPLİK. Bu uç kullanıcının ELLE yaptığı görsel bağlama/
       kaldırma işidir. Otomatik sahiplik kaydı burada DÜŞER; aksi hâlde
       kullanıcının koyduğu görsel eski PLM kaydı yüzünden "otomatik"
       sayılır ve bir sonraki senkron onu sessizce ezerdi. */
    try {
      const forgotten = items.map(item => plmImageIngestLib.canonicalKeyFor(item)).filter(Boolean);
      if (forgotten.length) plmImageOwnership.forget(forgotten);
      /* MANUEL KARAR ARTIK TAŞINIR. Yerel çıkarım ("kayıt yoksa manuel") tek
         makinede güvenliydi ama ağdan geçmiyordu: başka bir kullanıcının
         otomatik senkronu bu görseli ezebilirdi. Karar açık bir kayda yazılır
         ve MANUAL sahiplikle paylaşılan depoya yayımlanır. Boş referans bir
         MEZAR TAŞIDIR: eski bir istemcinin yerel kopyası onu diriltemesin. */
      recordManualImageOwnership(items, req.currentUser.id, plmJobScope(req));
    } catch (ownershipError) { logRuntimeFailure('plmImageOwnershipForget', ownershipError); }
    let pageCachePatched=false;
    try{pageCachePatched=await rewriteProjectionCacheForImageItems(req.currentUser,beforeContext,items);}
    catch(cacheError){logRuntimeFailure('imageProjectionCachePatch',cacheError);}
    userAccess.appendAudit(req.currentUser, 'PLM_IMAGE_LINKS', 'collection', { count: saved.updated });
    if (saved.updated) notifyModelImageRegistryChanged(requestClientId(req), req.currentUser.id);
    res.json({ ok: true, updated: saved.updated, overrides: saved.overrides, revision: saved.revision, skipped: saved.skipped || [], pageCachePatched });
  } catch (err) { apiError(res, err, 'PLM görsel bağlantıları kaydedilemedi.'); }
});

function collectionRowSelectedForImageDelete(row, identities, rowPlmIds, rowRecordIds) {
  if (identities.has(parseLib.plmColourImageKey(row && row.plmId, row && row.colourCode))) return true;
  const plmId = parseLib.normalizePlmImageId(row && row.plmId);
  if (plmId) return rowPlmIds.has(plmId) && !parseLib.normalizeCpImageColourCode(row && row.colourCode);
  const recordId = String(row && (row.recordId || row._sharedRecordId || row.id) || '').trim();
  return Boolean(recordId) && rowRecordIds.has(recordId);
}
/* SEÇİLİ MODEL GÖRSELLERİNİ GERÇEKTEN SİL (CP/Siparişler/Koleksiyon çoklu seçim).
   Tekil "Kaldır" yalnız bağlantıyı düşürüyordu: yerel dosya başka bir
   adlı kayıt tuttuğu için çoğu zaman kalıyor, paylaşılan ağ klasöründeki
   kopya ise hiç silinmiyordu. Bu uç sırayla:
     1) PLM ID + Colour Code kimliğine (ve |name: varyantlarına) mezar taşı yazar,
     2) sahiplik kaydını düşürür ve sayfa önbelleğini yamar,
     3) paylaşılan klasörde MANUEL mezar taşı yayımlar ve kullanılmayan baytları siler,
     4) artık hiçbir kayıt/satırın kullanmadığı yerel dosyaları siler.
   Aynı dosyayı başka bir model hâlâ kullanıyorsa o dosya korunur.
   `rowItems`: Colour Code taşımayan Koleksiyon satırları. Bunların kanonik
   renk anahtarı yoktur; paylaşılan kayıtları PLM-only (renksiz) ya da PLM'siz
   satır kimliğiyle (row:<recordId>) eşlenir. Genel imagemap'e dokunulmaz. */
app.post('/api/model-images/delete-selected', userAccess.requireAnyArea('cp','orders','koleksiyon'), express.json({ limit:'512kb' }), async (req, res) => {
  try {
    assertModelImageMutable();
    const body = req.body || {};
    if (!Array.isArray(body.items)) return res.status(400).json({ error:'items (dizi) zorunlu.', code:'VALIDATION_ERROR' });
    const identities = new Map();
    for (const item of body.items.slice(0, 5000)) {
      const plmId = parseLib.normalizePlmImageId(item && item.plmId);
      const colourCode = parseLib.normalizeCpImageColourCode(item && item.colourCode);
      const key = parseLib.plmColourImageKey(plmId, colourCode);
      if (!key) continue;
      if (!identities.has(key)) identities.set(key, { key, plmId, colourCode, hints:new Set() });
      const hint = String(item && item.imageRef || '').trim();
      if (hint) identities.get(key).hints.add(hint);
    }
    const rowPlmIds = new Set(), rowRecordIds = new Set(), rowRefs = new Set();
    for (const item of (Array.isArray(body.rowItems) ? body.rowItems : []).slice(0, 5000)) {
      const plmId = parseLib.normalizePlmImageId(item && item.plmId);
      const recordId = String(item && item.recordId || '').trim().slice(0, 160);
      const ref = String(item && item.imageRef || '').trim();
      if (!plmId && !recordId) continue;
      if (plmId) rowPlmIds.add(plmId); else rowRecordIds.add(recordId);
      if (ref) rowRefs.add(ref);
    }
    if (!identities.size && !rowPlmIds.size && !rowRecordIds.size) return res.status(400).json({ error:'Seçili satırlarda silinecek model görseli kimliği bulunamadı.', code:'MODEL_IMAGE_IDENTITY_REQUIRED' });

    const beforeContext = writeProjectionContext(req.currentUser);
    const imagemap = loadOverrides().imagemap || {};
    const candidates = new Set(rowRefs);
    const linkItems = [];
    for (const identity of identities.values()) {
      identity.hints.forEach(ref => candidates.add(ref));
      linkItems.push({ plmId:identity.plmId, colourCode:identity.colourCode, imageRef:'' });
      const namedPrefix = identity.key + '|name:';
      for (const [mapKey, ref] of Object.entries(imagemap)) {
        if (mapKey !== identity.key && !mapKey.startsWith(namedPrefix)) continue;
        if (String(ref == null ? '' : ref).trim()) candidates.add(String(ref).trim());
        if (mapKey !== identity.key) linkItems.push({ plmId:identity.plmId, colourCode:identity.colourCode, colour:mapKey.slice(namedPrefix.length), imageRef:'' });
      }
    }
    const saved = linkItems.length
      ? patchPlmImageLinks(linkItems, requestRevision(req))
      : { overrides:loadOverrides(), revision:Number(loadOverrides()._revisions && loadOverrides()._revisions.orders) || 0, updated:0 };
    try {
      const keys = linkItems.map(item => plmImageIngestLib.canonicalKeyFor(item)).filter(Boolean);
      if (keys.length) { plmImageOwnership.forget(keys); plmImageOwnership.forgetManual(keys); }
    } catch (ownershipError) { logRuntimeFailure('plmImageOwnershipForget', ownershipError); }
    let pageCachePatched = false;
    try { pageCachePatched = await rewriteProjectionCacheForImageItems(req.currentUser, beforeContext, linkItems); }
    catch (cacheError) { logRuntimeFailure('imageProjectionCachePatch', cacheError); }

    const owner = String(req.currentUser.id || '').trim();
    const rowKeyPrefix = 'collection:' + owner + ':row:';
    const matches = record => {
      if (identities.has(parseLib.plmColourImageKey(record && record.plmId, record && record.colourCode))) return true;
      const plmId = parseLib.normalizePlmImageId(record && record.plmId);
      if (plmId && rowPlmIds.has(plmId) && !parseLib.normalizeCpImageColourCode(record && record.colourCode)) return true;
      const key = String(record && record.canonicalKey || '');
      return key.startsWith(rowKeyPrefix) && rowRecordIds.has(key.slice(rowKeyPrefix.length));
    };
    let shared = { available:false, tombstoned:0, erased:0, keys:[] };
    try {
      shared = await sharedModelImageStore.purge({ prefix:'collection:' + owner + ':', match:matches });
    } catch (sharedError) {
      logRuntimeFailure('sharedModelImagePurge', sharedError);
      shared = { available:true, error:(sharedError && sharedError.message) || String(sharedError), tombstoned:0, erased:0, keys:[] };
    }
    if (!shared.available || shared.error) {
      // Ağ klasörü yoksa mezar taşı kuyruğa girer; bağlantı gelince yayımlanır.
      const tombstone = (key, plmId, colourCode) => ({
        canonicalKey:'collection:' + owner + ':' + key, plmId, colourCode,
        source:sharedImageStoreLib.SOURCE_MANUAL, ownership:sharedImageStoreLib.OWNERSHIP_MANUAL,
        status:sharedImageStoreLib.STATUS_DELETED, sourceIdentity:'collection:' + owner + ':' + key,
      });
      modelImageDistribution.queuePublish([
        ...[...identities.values()].map(identity => tombstone(identity.key, identity.plmId, identity.colourCode)),
        ...[...rowPlmIds].map(plmId => tombstone(parseLib.plmImageKey(plmId), plmId, '')),
        ...[...rowRecordIds].map(recordId => tombstone('row:' + recordId, '', '')),
      ]);
    }

    // Yerel dosya yalnız artık HİÇBİR yerde kullanılmıyorsa silinir.
    const inUse = new Set(Object.values(saved.overrides && saved.overrides.imagemap || {}).map(ref => String(ref == null ? '' : ref).trim()).filter(Boolean));
    const ownRowsCleared = body.collectionRowsCleared === true && String(body.collectionOwnerId || '') === owner;
    for (const ownerId of collectionWorkspaces.listOwnerIds()) {
      for (const row of loadWorkspace(ownerId).rows || []) {
        const ref = String(row && row.imgRef || '').trim();
        if (!ref) continue;
        if (ownRowsCleared && String(ownerId) === owner && collectionRowSelectedForImageDelete(row, identities, rowPlmIds, rowRecordIds)) continue;
        inUse.add(ref);
      }
    }
    for (const entry of Object.values(readCollectionSharedImageCache().entries || {})) {
      const ref = String(entry && entry.imageRef || '').trim();
      if (ref) inUse.add(ref);
    }
    const deletedLocal = [];
    for (const ref of candidates) {
      if (inUse.has(ref)) continue;
      try { if (deleteCollectionImage(ref)) deletedLocal.push(ref); }
      catch (deleteError) { logRuntimeFailure('modelImageDeleteLocal', deleteError); }
    }

    const result = {
      identities:identities.size + rowPlmIds.size + rowRecordIds.size, registryUpdated:saved.updated, deletedLocal:deletedLocal.length,
      keptLocal:[...candidates].filter(ref => !deletedLocal.includes(ref)).length,
      sharedAvailable:Boolean(shared.available), sharedTombstoned:shared.tombstoned || 0, sharedErased:shared.erased || 0,
      sharedQueued:!shared.available || Boolean(shared.error),
    };
    userAccess.appendAudit(req.currentUser, 'MODEL_IMAGES_DELETE_SELECTED', 'model-images', result);
    if (saved.updated) notifyModelImageRegistryChanged(requestClientId(req), req.currentUser.id);
    res.json({ ok:true, ...result, deletedRefs:deletedLocal, overrides:saved.overrides, revision:saved.revision, pageCachePatched });
  } catch (err) { apiError(res, err, 'Seçili model görselleri silinemedi.'); }
});

app.post('/api/overrides/batch-suppfob', async (req, res) => {
  try {
    const items = (req.body || {}).items;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'items (dizi) zorunlu.' });
    if (rejectUnauthorizedOrders(req, res, items.map(item => item && item.orderCode))) return;
    if (rejectSharedOwnerWrites(req, res, items)) return;
    const beforeContext=writeProjectionContext(req.currentUser);
    const readBefore=legacyCpReadBefore(beforeContext);
    const clean = items.map(item => ({
      orderCode: Number(item && item.orderCode),
      // Satır kimliği: sipariş + model + renk kodu. Gelmezse eski sipariş bazlı anahtar.
      model: item && item.model == null ? '' : String(item.model),
      ccode: item && item.ccode == null ? '' : String(item.ccode),
      suppFob: Number(item && item.suppFob),
      suppFobMeta: item && item.suppFobMeta && typeof item.suppFobMeta === 'object' ? {
        source: item.suppFobMeta.source === 'rule' ? 'rule' : 'manual',
        ruleId: item.suppFobMeta.ruleId == null ? '' : String(item.suppFobMeta.ruleId),
        opdStart: item.suppFobMeta.opdStart == null ? '' : String(item.suppFobMeta.opdStart),
        opdEnd: item.suppFobMeta.opdEnd == null ? '' : String(item.suppFobMeta.opdEnd),
        seasons: normalizePricingRuleSeasons(item.suppFobMeta.seasons != null ? item.suppFobMeta.seasons : item.suppFobMeta.season),
        licensor: item.suppFobMeta.licensor == null
          ? (item.suppFobMeta.manufacturer == null ? '' : String(item.suppFobMeta.manufacturer))
          : String(item.suppFobMeta.licensor),
        license: item.suppFobMeta.license == null ? '' : String(item.suppFobMeta.license),
        royalty: Number(item.suppFobMeta.royalty),
        trCommission: item.suppFobMeta.trCommission == null || item.suppFobMeta.trCommission === '' ? null : Number(item.suppFobMeta.trCommission),
        ydCommission: item.suppFobMeta.ydCommission == null || item.suppFobMeta.ydCommission === '' ? null : Number(item.suppFobMeta.ydCommission),
        commissionGroup: item.suppFobMeta.commissionGroup == null ? '' : String(item.suppFobMeta.commissionGroup),
        commission: item.suppFobMeta.commission == null || item.suppFobMeta.commission === '' ? null : Number(item.suppFobMeta.commission),
        effectiveRoyalty: item.suppFobMeta.effectiveRoyalty == null || item.suppFobMeta.effectiveRoyalty === '' ? null : Number(item.suppFobMeta.effectiveRoyalty),
        hologramCost: Number(item.suppFobMeta.hologramCost),
        applied: item.suppFobMeta.applied === true,
      } : { source: 'manual' },
    }));
    const preFilterSkipped = clean
      .filter(item => !(Number.isFinite(item.orderCode) && Number.isFinite(item.suppFob)))
      .map(item => ({ orderCode: item.orderCode, reason: 'invalid-order-code-or-value' }));
    const validItems = clean.filter(item => Number.isFinite(item.orderCode) && Number.isFinite(item.suppFob));
    const saved = patchSuppFobOverrides(validItems, requestRevision(req), { actor: noteActorOf(req.currentUser) });
    const rowPatches=validItems.map(item=>({orderCode:item.orderCode,patch:{model:item.model,ccode:item.ccode,suppFob:item.suppFob,suppFobMeta:item.suppFobMeta}}));
    const rowPatch=recordLegacyCpRowPatches(req.currentUser,readBefore,rowPatches);
    const pageCachePatchQueued=queueProjectionCacheRowPatches(req.currentUser,beforeContext,rowPatches,'suppFobProjectionCachePatch',rowPatch);
    userAccess.appendAudit(req.currentUser, 'SUPP_FOB_BATCH_UPDATE', 'orders', { orderCodes: validItems.map(item=>item.orderCode), count: validItems.length });
    liveEvents.notifyChange('orders', requestClientId(req), { rowPatches: liveRowPatchesFor(rowPatches) });
    res.set('ETag', `"${saved.revision}"`);
    res.json({ ok: true, updated: saved.updated, overrides: saved.overrides, revision: saved.revision, skipped: [...preFilterSkipped, ...(saved.skipped || [])], pageCachePatchQueued });
  } catch (err) { apiError(res, err, 'Supp. FOB düzenlemeleri kaydedilemedi.'); }
});

// ---- ASAS / LFL veri kaynağı modu ve yükleme route'ları → server/routes/asas-source-routes.js ----
require('./routes/asas-source-routes')(app, {
  apiError,
  cacheForUser,
  excelParseTimeoutMs,
  findLatestSourceFiles,
  fs,
  loadOverrides,
  path,
  publishSharedMasterChange,
  refreshAsasExcelBeforeRead,
  replaceAsasSourceMode,
  replaceAsasFabricMode,
  replaceLflSourceMode,
  requestRevision,
  runExcelTask,
  saveRuntimeModelSnapshot,
  sourceFolderForUser,
  sourceUserId,
  userAccess,
  withFabricDimensions,

});
// ---- Antrepo veri kaynağı: Excel (varsayılan) / Database (isteğe bağlı) ----
function currentAntrepoExcelFile(value) {
  const folder = sourceFolderForUser(value);
  if (!folder) return null;
  try { return findLatestSourceFiles(folder).antrepo || null; } catch (_) { return null; }
}
function safeAntrepoUploadName(value) {
  const original = path.basename(String(value || 'Antrepo.xlsx')).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
  const stem = original.replace(/\.xlsx$/i, '') || 'Antrepo';
  const prefixed = /^antrepo/i.test(stem) ? stem : `Antrepo - ${stem}`;
  return `${prefixed.slice(0, 160)}.xlsx`;
}
app.get('/api/antrepo-source', userAccess.requireArea('source'), (req, res) => {
  const ov = loadOverrides();
  const file = currentAntrepoExcelFile(req);
  const revision = Number(ov._revisions && ov._revisions.antrepoSourceMode) || 0;
  res.set('ETag', `"${revision}"`);
  res.json({
    mode: ['database', 'dashboard'].includes(ov.antrepoSourceMode) ? ov.antrepoSourceMode : 'excel',
    revision,
    sourceFolder: sourceFolderForUser(req),
    sourceFile: file ? file.name : null,
  });
});
app.put('/api/antrepo-source', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), (req, res) => {
  try {
    const mode = String(req.body && req.body.mode || '').toLowerCase();
    if (!['excel', 'database', 'dashboard'].includes(mode)) return res.status(400).json({ error: 'mode yalnız excel, database veya dashboard olabilir.', code: 'VALIDATION_ERROR' });
    const saved = replaceAntrepoSourceMode(mode, requestRevision(req));
    userAccess.appendAudit(req.currentUser, 'ANTREPO_SOURCE_CHANGE', 'settings', { mode: saved.mode });
    publishSharedMasterChange('antrepoSourceMode', req);
    const file = currentAntrepoExcelFile(req);
    res.set('ETag', `"${saved.revision}"`);
    res.json({ ...saved, sourceFolder: sourceFolderForUser(req), sourceFile: file ? file.name : null });
  } catch (err) { apiError(res, err, 'Antrepo veri kaynağı değiştirilemedi.'); }
});
app.post('/api/antrepo-source/upload', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), async (req, res) => {
  let temp = '';
  try {
    const id = sourceUserId(req);
    const folder = sourceFolderForUser(id);
    if (!folder) {
      const error = new Error('Antrepo Excel yüklemek için önce Kaynak Klasör seçin.');
      error.statusCode = 400; error.code = 'SOURCE_FOLDER_MISSING'; throw error;
    }
    const dataBase64 = String(req.body && req.body.dataBase64 || '');
    if (!dataBase64) return res.status(400).json({ error: 'dataBase64 alanı zorunlu.', code: 'VALIDATION_ERROR' });
    const buffer = Buffer.from(dataBase64, 'base64');
    if (!buffer.length || buffer.length > 100 * 1024 * 1024) return res.status(400).json({ error: 'Antrepo Excel dosyası boş veya çok büyük.', code: 'VALIDATION_ERROR' });
    fs.mkdirSync(folder, { recursive: true });
    const filename = safeAntrepoUploadName(req.body && req.body.name);
    const target = path.join(folder, filename);
    temp = target.replace(/\.xlsx$/i, `.upload-${process.pid}-${Date.now()}.xlsx`);
    await fs.promises.writeFile(temp, buffer);

    // Yüklenen çalışma kitabı önce gerçek Excel'de açılıp pivot/veri bağlantıları
    // yenilenmeye çalışılır. Bu adım başarısız olursa (ör. Excel/COM erişilemiyor)
    // yüklemeyi tamamen reddetmek yerine dosyanın kendi son kaydedilmiş (yenilenmemiş)
    // hâliyle devam edilir; kullanıcı açık bir uyarıyla bilgilendirilir.
    let excelRefresh = null;
    let refreshFailureWarning = null;
    try {
      excelRefresh = await refreshAntrepoExcelBeforeRead({ name: filename, full: temp });
    } catch (err) {
      excelRefresh = { ok: false, source: 'ANTREPO', name: filename, error: (err && (err.publicMessage || err.message)) || String(err) };
      refreshFailureWarning = `Antrepo Excel pivot tabloları yenilenemedi; veri sunucudan güncellenmedi, "${filename}" dosyasının yüklenen son kaydedilmiş hali kullanıldı. ${excelRefresh.error}`;
    }
    const stat = fs.statSync(temp);
    const parsedResult = await runExcelTask('parseAntrepoFile', {
      fullPath: temp,
      matchRule: loadOverrides().antrepoMatchConfig,
    }, { timeoutMs: excelParseTimeoutMs(stat.size), serializationKey: `source:${id}` });
    const parsedMap = parsedResult && parsedResult.map && typeof parsedResult.map === 'object' ? parsedResult.map : {};
    const parsedMeta = parsedResult && parsedResult.meta ? parsedResult.meta : parseLib.antrepoParseMeta(parsedMap);
    if (parsedMeta && parsedMap && typeof parsedMap === 'object') {
      Object.defineProperty(parsedMap, '__antrepoMeta', { value: parsedMeta, enumerable: false, configurable: true });
    }
    if (parsedMeta && parsedMeta.ok === false) {
      const error = new Error(parsedMeta.reason || 'Antrepo Excel eşleştirme alanları çözülemedi.');
      error.statusCode = 422; error.code = 'ANTREPO_EXCEL_MAPPING_INVALID'; error.details = parsedMeta; throw error;
    }
    validateAntrepoIntegrity('EXCEL', parsedMap, [], loadOverrides().antrepoMatchConfig);

    try { if (fs.existsSync(target)) fs.unlinkSync(target); } catch (_) { /* rename gerçek hatayı versin */ }
    fs.renameSync(temp, target);
    temp = '';

    const modeSaved = replaceAntrepoSourceMode('excel');
    const parsed = { map: parsedMap, meta: parsedMeta, file: filename };
    const runtime = cacheForUser(id);
    runtime.antrepoMap = parsed.map;
    runtime.antrepoMapByTarget = { ...(runtime.antrepoMapByTarget || {}), cp: parsed.map, orders: parsed.map, backlog: parsed.map };
    runtime.antrepoHeaderInfo = parsed.meta;
    runtime.sources = { ...(runtime.sources || {}), antrepo: `Excel: ${parsed.file}` };
    const quantityInfo = antrepoQuantityWarningInfo(parsed.file, parsed.meta || {});
    runtime.refreshWarnings = [
      ...(refreshFailureWarning ? [refreshFailureWarning] : []),
      ...quantityInfo.warnings,
    ];
    runtime.refreshWarningDetails = [...quantityInfo.details];
    await saveRuntimeModelSnapshot(id, runtime);
    userAccess.appendAudit(req.currentUser, 'ANTREPO_EXCEL_UPLOAD', filename, { rows: Number(parsed.meta && parsed.meta.dataRows) || Object.keys(parsed.map).length });
    publishSharedMasterChange('antrepoSourceMode', req);
    res.json({
      ok: true, mode: 'excel', revision: modeSaved.revision,
      sourceFolder: folder, sourceFile: parsed.file,
      rowCount: Number(parsed.meta && parsed.meta.dataRows) || Object.keys(parsed.map).length,
      matchableRows: Number(parsed.meta && parsed.meta.matchableRows) || 0,
      meta: parsed.meta || null,
      pivotRefreshed: !refreshFailureWarning,
      excelRefresh,
      warning: refreshFailureWarning || null,
    });
  } catch (err) {
    if (temp) { try { fs.unlinkSync(temp); } catch (_) {} }
    apiError(res, err, 'Antrepo Excel dosyası yüklenemedi.');
  }
});

// ---- OPD + sezon + Licensor + License bazlı Royalty ve TR/YD komisyon hesapları ----
function normalizePricingRuleDate(value){return require('./lib/resource-rule-service').normalizePricingRuleDate(value);}
function normalizePricingCountryGroup(value){return require('./lib/resource-rule-service').normalizePricingCountryGroup(value);}
function normalizePricingRuleSeasons(value){return require('./lib/resource-rule-service').normalizePricingRuleSeasons(value);}
function pricingRuleSeasonSetsOverlap(a, b){return require('./lib/resource-rule-service').pricingRuleSeasonSetsOverlap(a, b);}
function pricingRuleDateRangesOverlap(a, b){return require('./lib/resource-rule-service').pricingRuleDateRangesOverlap(a, b);}
const landedMultiplierService=require('./lib/landed-multiplier-service').createLandedMultiplierService({db:require('./db')});
app.get('/api/landed-multipliers', (req, res) => {
  const ov = loadOverrides();
  const revision = Number(ov._revisions && ov._revisions.landedMultipliers) || 0;
  res.set('ETag', `"${revision}"`);
  // knownVehicles: kullanıcının yüklü IAS verisinde görülen vasıtalar (vasıtaya göre standart alanları).
  let knownVehicles = [];
  try { knownVehicles = require('./lib/tryd-vehicle-index').knownVehicles(cacheForUser(req)); } catch (_) { knownVehicles = []; }
  res.json({ multipliers: require('./db').landedMultipliersOf(ov), revision, knownVehicles });
});
app.put('/api/landed-multipliers', userAccess.requireArea('source'), userAccess.requirePermission('manageBusinessRules'), express.json({limit:'32kb'}), async (req, res) => {
  try {
    const raw = req.body && req.body.multipliers;
    let multipliers;
    try { multipliers=require('./lib/landed-multiplier-service').validateMultipliers(raw); }
    catch(error){if(error.code!=='LANDED_MULTIPLIERS_INVALID')throw error;return res.status(400).json({ error:'TR, Overseas ve vasıta Landed çarpanları 0 ile 10 arasında pozitif sayı olmalıdır.', errorEn:'TR, Overseas and shipment-mode landed multipliers must be positive numbers between 0 and 10.', code:'LANDED_MULTIPLIERS_INVALID' });}
    const receipt = await landedMultiplierService.replace(multipliers, {revision:requestRevision(req)}, {assertAuthority:()=>{
      const current=userAccess.profileById(req.currentUser.id);
      if(!current||current.enabled===false||!userAccess.hasArea(current,'source')||!userAccess.hasPermission(current,'manageBusinessRules'))throw Object.assign(new Error('OFFICE_TOOL_FORBIDDEN'),{code:'OFFICE_TOOL_FORBIDDEN',statusCode:403});
    }});
    const saved={multipliers:receipt.multipliers,revision:receipt.revision};
    userAccess.appendAudit(req.currentUser, 'LANDED_MULTIPLIERS_UPDATE', 'collection', { tr:saved.multipliers.tr, overseas:saved.multipliers.overseas, byVehicle:saved.multipliers.byVehicle||{}, revision:saved.revision });
    publishSharedMasterChange('landedMultipliers', req);
    res.json(saved);
  } catch (err) { apiError(res, err, 'Landed çarpanları kaydedilemedi.'); }
});

// ---- Kullanıcı tanımlı not sütunları ve Excel içe aktarma denetimi route'ları → server/routes/note-column-routes.js ----
require('./routes/note-column-routes')(app, {
  apiError,
  express,
  loadOverrides,
  publishSharedMasterChange,
  replaceNoteColumnDefs,
  replaceImportanceSettings,
  requestRevision,
  userAccess,

});
// ---- Navlun Ücretleri (Nakliye Kıyaslama > Navlun Hesaplama) ----
// Ücretler kaynak Excel'de tablonun başında duruyordu ve elle güncelleniyordu.
// Burada tek merkezde tutulur: bir kez güncellenince tüm kullanıcıların
// hesabı yeni ücretle çalışır.
const freightRateService=require('./lib/freight-rate-service').createFreightRateService({db:require('./db')});
require('./routes/freight-rates-routes')(app, {
  service:freightRateService, userAccess, express, requestRevision, publishSharedMasterChange, apiError,
});

const licenseCardSync=require('./lib/license-card-sync').createLicenseCardSync({
  deltaStore,loadOverrides,saveOverrides,normalizePricingRuleDate,normalizePricingRuleSeasons,pricingRuleSeasonSetsOverlap,pricingRuleDateRangesOverlap,
  onRecovered:()=>publishSharedMasterChange('licenseCards',null),
});
async function getLicenseDiscoveryRows(req){
  const id=req.currentUser.id;
  await ensureDataLoaded(id);
  const runtime=cacheForUser(id),overrides=loadOverrides();
  const sources=runtime.asasOrdersByTarget?Object.values(runtime.asasOrdersByTarget).filter(Array.isArray):[];
  if(Array.isArray(runtime.asasOrders))sources.push(runtime.asasOrders);
  if(!runtime.loadedAt&&!sources.some(rows=>rows.length))throw Object.assign(new Error('ASAS verilerini önce yenileyin. / Refresh ASAS data first.'),{code:'LICENSE_SOURCE_UNAVAILABLE',statusCode:503});
  return {module:'cp',rows:require('./lib/license-cards').discoveryRowsFromOrders(sources,overrides,parseLib),sourceStamp:String(runtime.loadedAt||'')};
}
// License card images live in a content-addressed file store, not in overrides.json.
require('./lib/license-card-assets').configure({dir:path.join(require('./user-data').SERVER_DATA_ROOT,'license-card-assets'),getSharedSyncRoot:async()=>(await syncSettings.read()).sharedSyncRoot});
const licenseCardService=require('./lib/license-card-service').createLicenseCardService({
  loadOverrides,saveOverrides,mutate:require('./db').mutateSharedResource,pricing:require('./lib/resource-rule-service'),
  // Non-DTR manufacturer cards (licensors' TR accounts) are valid merge partners.
  manufacturers:ov=>require('./lib/email-groups-store').nonDtrManufacturers(ov&&ov.nonDtrManufacturers),
  getDiscoveryRows:profile=>getLicenseDiscoveryRows({currentUser:profile}),discoveryStamp:profile=>String(cacheForUser(profile.id).loadedAt||''),
  publish:(profile,change)=>licenseCardSync.publish({currentUser:profile},change),
  changed:(profile,section,detail,context)=>publishSharedMasterChange(section,{currentUser:profile,headers:{'x-client-id':context?.originClientId||''}},detail),
});
// Existing inline images move out once, after startup, without blocking the first request.
setTimeout(()=>{licenseCardService.migrateAssets({id:'system'}).then(r=>{if(r.migrated)markStartup('LICENSE_CARD_ASSETS_MIGRATED',{cards:r.migrated});}).catch(error=>markStartup('LICENSE_CARD_ASSETS_MIGRATION_FAILED',{code:error?.code||'',message:String(error?.message||error).slice(0,200)}));},4000).unref?.();
require('./routes/license-card-routes')(app, {
  service:licenseCardService,
  loadOverrides,saveOverrides,userAccess,getLicenseDiscoveryRows,publishSharedMasterChange,
  publishLicenseCardChange:licenseCardSync.publish,apiError,
  normalizePricingRuleDate,normalizePricingRuleSeasons,pricingRuleSeasonSetsOverlap,pricingRuleDateRangesOverlap,
});

app.get('/api/pricing-rules', (req, res) => {
  const ov = loadOverrides();
  const revision = Number(ov._revisions && ov._revisions.pricingRules) || 0;
  res.set('ETag', `"${revision}"`);
  res.json({ rules: Array.isArray(ov.pricingRules) ? ov.pricingRules : [], revision, licensorMerges: (({ split, entries }) => ({ split, entries }))(require('./lib/license-cards').licensorMergesOf(ov)) });
});
app.put('/api/pricing-rules', userAccess.requireArea('source'), userAccess.requirePermission('manageBusinessRules'), async (req, res) => {
  try {
    const incoming = (req.body || {}).rules;
    if (!Array.isArray(incoming)) return res.status(400).json({ error: 'rules (dizi) zorunlu.' });
    const before = loadOverrides();
    const rules = require('./lib/resource-rule-service').normalizePricingRules(incoming,{existing:before.pricingRules||[],categorySchemaVersion:req.body?.categorySchemaVersion});
    const previousRules = Array.isArray(before.pricingRules) ? before.pricingRules : [];
    const previousById = new Map(previousRules.map(rule => [String(rule && rule.id || ''), rule]));
    const nextById = new Map(rules.map(rule => [String(rule && rule.id || ''), rule]));
    const createdRuleIds = rules.filter(rule => !previousById.has(String(rule.id))).map(rule => String(rule.id));
    const deletedRuleIds = previousRules.filter(rule => !nextById.has(String(rule && rule.id || ''))).map(rule => String(rule.id));
    const updatedRuleIds = rules.filter(rule => previousById.has(String(rule.id)) && JSON.stringify(previousById.get(String(rule.id))) !== JSON.stringify(rule)).map(rule => String(rule.id));
    const changedLicenseMap = new Map();
    const markChangedLicense = rule => {
      const value = String(rule && rule.license || '').trim(), key = value.toLocaleUpperCase('tr-TR');
      if (key && value) changedLicenseMap.set(key, value);
    };
    new Set([...previousById.keys(), ...nextById.keys()]).forEach(id => {
      const previousRule = previousById.get(id), nextRule = nextById.get(id);
      if (JSON.stringify(previousRule) !== JSON.stringify(nextRule)) { markChangedLicense(previousRule); markChangedLicense(nextRule); }
    });
    const changedLicenses = [...changedLicenseMap.values()];
    const saved = replacePricingRules(rules, requestRevision(req));
    // Keep edits from the existing calculator and the cards on the same peer path.
    const cardEngine=require('./lib/license-cards');
    const affectedCards=new Map([...cardEngine.catalogue(before),...cardEngine.catalogue(loadOverrides())].map(card=>[cardEngine.pairKey(card.license,card.licensor),card]));
    for(const card of affectedCards.values()){
      if(changedLicenses.some(license=>cardEngine.pairKey(license,'')===cardEngine.pairKey(card.license,'')))await licenseCardSync.publish(req,{card,contracts:saved.rules.filter(rule=>cardEngine.pairKey(rule.license,rule.licensor)===cardEngine.pairKey(card.license,card.licensor))});
    }
    userAccess.appendAudit(req.currentUser, 'PRICING_RULES_UPDATE', 'settings', {
      revision: saved.revision, count: saved.rules.length, changedLicenses,
      createdRuleIds, updatedRuleIds, deletedRuleIds,
    });
    publishSharedMasterChange('pricingRules', req, { revision: saved.revision, changedLicenses });
    res.set('ETag', `"${saved.revision}"`);
    res.json({ ok: true, rules: saved.rules, revision: saved.revision });
  } catch (err) { apiError(res, err, 'License Royalty Calculations kaydedilemedi.'); }
});


const normalizeTransitDelType = BLBusinessRules.normalizeTransitDelType;
function normalizeTransitList(value){return require('./lib/resource-rule-service').normalizeTransitList(value);}
/* VERİ EŞLEŞTİRME KURALLARI (v7.82).

   Kural artık "ASAS tarafı / IAS tarafı" diye iki sabit kutuya yazılmaz.
   Kullanıcı koşul başına 2+ OPERAND tanımlar; her operand BİR KAYNAĞA bağlıdır.
   Kaynak listesi burada sabit değil, kayıtlı model bağlantıları + kaynak
   PROFİLLERİ (source-profiles.js) üzerinden üretilir. Üçüncü bir veritabanı
   bağlandığında bu uçta kod değişikliği gerekmez: bağlantı listeye girer ve
   koşullarda seçilebilir hâle gelir.

   ÇÖZÜLEMEYEN ALAN SESSİZ GEÇİLMEZ. Yapılandırılmış sütun kaybolduysa operand
   `unresolved` işaretiyle döner, kayıt reddedilir ve kullanıcı düzeltir. "Benzer
   bir alan bul" davranışı yok: yanlış bir alan üzerinden kurulan eşleşme sessiz
   ve pahalıdır. */
function modelRole(item) {
  if (item && item.role === 'fabric') return 'legacy-fabric';
  return item && item.role === 'antrepo' ? 'antrepo' : 'asas';
}
function primaryMatchConnection(items, role) {
  return (Array.isArray(items) ? items : []).find(item =>
    item && modelRole(item) === role && item.refreshEnabled !== false && item.server && item.catalog)
    || (Array.isArray(items) ? items : []).find(item => item && modelRole(item) === role && item.server && item.catalog)
    || null;
}
function matchSideFromCanonical(item, canonicalHeader) {
  const mapping = item && item.mapping && typeof item.mapping === 'object' ? item.mapping : {};
  const candidates = canonicalHeader === 'Ürün Ad'
    ? ['Ürün Ad', 'Ürün Adı', 'Model Adı']
    : [canonicalHeader];
  let entry = null;
  for (const candidate of candidates) {
    entry = modelFields.normalizeMappingEntry(mapping[candidate], item && item.horizon && item.horizon.table);
    if (entry && entry.name) break;
  }
  return entry && entry.name ? {
    header: canonicalHeader,
    canonicalHeader,
    table: entry.table || '',
    name: entry.name,
    kind: 'column',
  } : null;
}
function canonicalHeaderForMatchSide(item, side) {
  if (!item || !side) return '';
  const mapping = item.mapping && typeof item.mapping === 'object' ? item.mapping : {};
  for (const [header, value] of Object.entries(mapping)) {
    const entry = modelFields.normalizeMappingEntry(value, item && item.horizon && item.horizon.table);
    if (!entry || entry.kind === 'measure') continue;
    if (String(entry.table || '') === String(side.table || '') && String(entry.name || '') === String(side.name || '')) return header;
  }
  return '';
}
function mappedMatchColumns(item) {
  if (!item) return [];
  const out = [];
  const seen = new Set();
  for (const [header, value] of Object.entries(item.mapping || {})) {
    const entry = modelFields.normalizeMappingEntry(value, item.horizon && item.horizon.table);
    if (!entry || !entry.name || entry.kind === 'measure') continue;
    const key = `${entry.table || ''}\u0000${entry.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ table: entry.table || '', name: entry.name, kind: 'column', canonicalHeader: header, header });
  }
  return out;
}
async function matchSchemaForConnection(item, options = {}) {
  if (!item) return { columns: [], error: 'Bağlantı bulunamadı.', authoritative: false, loaded: false };
  const fallback = mappedMatchColumns(item);
  // Pencereyi açarken bütün modeli taramak dakikalar sürebiliyordu. Normal açılış
  // yalnız kayıtlı Field Mapping alanlarını kullanır. Kullanıcı özellikle tam
  // şemayı istediğinde ?full=1 ile metadata taraması yapılır ve sunucu cache'lenir.
  if (!options.full) return { columns: fallback, error: '', authoritative: false, loaded: false };
  try {
    const schema = await modelQuery.discoverSchema({ server: item.server, catalog: item.catalog });
    const all = (schema.columns || []).filter(entry => entry && entry.kind === 'column');
    const canonicalByKey = new Map(fallback.map(entry => [`${entry.table || ''}\u0000${entry.name}`, entry.canonicalHeader || '']));
    const errors = (schema.errors || []).map(entry => entry.error).filter(Boolean).join(' · ');
    return {
      columns: all.map(entry => ({ ...entry, canonicalHeader: canonicalByKey.get(`${entry.table || ''}\u0000${entry.name}`) || '' })),
      error: errors,
      // Tam şema OKUNDUYSA liste otoriterdir: içinde olmayan sütun gerçekten yok.
      authoritative: !errors && all.length > 0,
      loaded: true,
    };
  } catch (err) {
    return { columns: fallback, error: String(err && err.message || err), authoritative: false, loaded: true };
  }
}
function excelAntrepoMatchSchema(runtime) {
  const meta = runtime && runtime.antrepoHeaderInfo;
  const columns = Array.isArray(meta && meta.columns) ? meta.columns : [];
  const defaults = ['Sipariş Kod', 'Ürün Ad', 'Ürün Adı', 'Renk Kod', 'Renk Tanım', 'Renk'];
  const list = [...new Set([...columns, ...defaults].map(value => String(value || '').trim()).filter(Boolean))];
  return {
    columns: list.map(name => ({ table: 'Antrepo Excel', name, kind: 'column', canonicalHeader: name, header: name })),
    error: columns.length ? '' : 'Antrepo Excel henüz okunmadı; standart alanlar gösteriliyor.',
    // Gerçek başlıklar okunduysa liste otoriterdir; okunmadıysa yalnız öneridir.
    authoritative: columns.length > 0,
  };
}
function catalogueMatchSchema(role) {
  let fields = [];
  try { fields = modelFields.fieldsForRole(role) || []; } catch (_) { fields = []; }
  return {
    columns: fields.map(field => ({ table: '', name: field.header, kind: 'column', canonicalHeader: field.header, header: field.header })),
    error: '',
    /* Excel kaynağının sütunları katalogla SINIRLI DEĞİLDİR (ek sütunlar var);
       bu liste yalnız öneridir, "bu sütun yok" demeye yetkisi yoktur. */
    authoritative: false,
  };
}

/* KAYNAK KATALOĞU. Eşleştirmede yer alabilecek bütün veri kaynakları — bugün
   iki tane, yarın daha fazla. Her giriş kendi şemasını taşır; koşul düzenleyici
   bu listeden okur, kaynak adı/rol bilgisi kod içinde geçmez. */
async function matchRuleSourceCatalog(runtime, { full = false, fullSourceId = '' } = {}) {
  const ov = loadOverrides();
  const antrepoMode = ['database', 'dashboard'].includes(ov.antrepoSourceMode) ? ov.antrepoSourceMode : 'excel';
  const asasMode = ov.asasSourceMode === 'database' ? 'database' : 'excel';
  const items = (loadModelConnections().items || []).filter(item => item && modelRole(item) !== 'legacy-fabric');
  const out = [];
  const pending = [];

  const push = (entry, schemaPromise) => {
    out.push(entry);
    pending.push(schemaPromise.then(schema => {
      entry.columns = schema.columns || [];
      entry.error = schema.error || '';
      entry.authoritative = Boolean(schema.authoritative);
      entry.schemaLoaded = Boolean(schema.loaded);
    }));
  };

  for (const item of items) {
    const role = modelRole(item);
    const profile = dataManagementSourceProfiles.fromLegacyRole(role);
    if (!profile) continue;
    // Rolün veri kaynağı veritabanı değilse bağlantı sorgulanmıyor demektir;
    // eşleştirmede de yer alamaz. Bunun yerine aşağıda gerçek kaynak eklenir.
    if (role === 'antrepo' && antrepoMode !== 'database') continue;
    if (role === 'asas' && asasMode !== 'database') continue;
    const primary = primaryMatchConnection(items, role);
    push({
      id: String(item.id),
      role,
      profileId: profile.id,
      label: item.name || item.catalog || item.server || profile.label.tr,
      kind: 'database',
      connection: { server: item.server || '', catalog: item.catalog || '' },
      // Eski kayıtlar kaynak kimliği taşımaz; mantıksal kimlik takma ad olarak tanınır.
      aliases: primary && primary.id === item.id ? [parseLib.defaultMatchSourceId(role)] : [],
      item,
      columns: [], error: '', authoritative: false,
    }, matchSchemaForConnection(item, { full: full || String(item.id) === String(fullSourceId || '') }));
  }

  if (asasMode !== 'database') {
    const profile = dataManagementSourceProfiles.fromLegacyRole('asas');
    push({
      id: 'asas-excel',
      role: 'asas',
      profileId: profile ? profile.id : '',
      label: 'ASAS Excel',
      kind: 'excel',
      connection: { server: '', catalog: '' },
      aliases: [parseLib.defaultMatchSourceId('asas')],
      item: null,
      columns: [], error: '', authoritative: false,
    }, Promise.resolve(catalogueMatchSchema('asas')));
  }
  if (antrepoMode !== 'database') {
    const profile = dataManagementSourceProfiles.fromLegacyRole('antrepo');
    push({
      id: antrepoMode === 'dashboard' ? 'antrepo-dashboard' : 'antrepo-excel',
      role: 'antrepo',
      profileId: profile ? profile.id : '',
      label: antrepoMode === 'dashboard' ? 'Power BI Dashboard' : 'Antrepo Excel',
      kind: antrepoMode,
      connection: { server: '', catalog: '' },
      aliases: [parseLib.defaultMatchSourceId('antrepo')],
      item: null,
      columns: [], error: '', authoritative: false,
    }, Promise.resolve(excelAntrepoMatchSchema(runtime)));
  }

  await Promise.all(pending);
  return out;
}
/* Operandın kaynağı: önce kimlik, sonra takma ad, en son AYNI ROLDEKİ birincil
   kaynak. Son adım eski kayıtları ve Excel↔Veritabanı geçişlerini ayakta tutar;
   sütun tahmini DEĞİLDİR — yalnız hangi kaynağın o rolü taşıdığını söyler. */
function resolveMatchSource(sources, operand) {
  const wantedId = String(operand && operand.sourceId || '').trim();
  if (wantedId) {
    const exact = sources.find(source => source.id === wantedId);
    if (exact) return exact;
    const alias = sources.find(source => (source.aliases || []).includes(wantedId));
    if (alias) return alias;
  }
  const role = parseLib.matchRoleKey(operand && operand.role);
  return sources.find(source => source.role === role) || null;
}
function enrichMatchOperand(operand, sources) {
  const source = resolveMatchSource(sources, operand);
  if (!source) {
    // Rolü taşıyan hiçbir kaynak bağlı değil. Kural düzenlenebilir kalır ama
    // kaydedilemez; hangi tarafın eksik olduğu ekranda söylenir.
    return { ...operand, unresolved: 'source' };
  }
  const item = source.item;
  const canonical = operand.canonicalHeader || operand.header
    || (item ? canonicalHeaderForMatchSide(item, operand) : '');
  const mapped = canonical && item ? matchSideFromCanonical(item, canonical) : null;
  const table = operand.table || (mapped && mapped.table) || (source.kind === 'database' ? '' : (source.columns[0] || {}).table || '');
  const name = operand.name || (mapped && mapped.name) || (source.kind === 'database' ? '' : canonical);

  let unresolved = '';
  if (!name && !canonical) {
    unresolved = 'column';
  } else if (source.kind === 'database' && !name) {
    // Kanonik başlık bu bağlantının alan eşlemesinde artık yok: hangi sütunun
    // kastedildiği bilinmiyor. Benzerine kaymak yerine kullanıcıya sorulur.
    unresolved = 'column';
  } else if (source.authoritative && name) {
    const key = `${table || ''}\u0000${name}`;
    const known = source.columns.some(column => `${column.table || ''}\u0000${column.name}` === key)
      || source.columns.some(column => column.name === name);
    if (!known) unresolved = 'column';
  }

  return {
    sourceId: source.id,
    role: source.role,
    header: canonical || operand.header || name,
    canonicalHeader: canonical,
    table,
    name,
    kind: 'column',
    unresolved,
  };
}
function enrichMatchConfigForSources(value, sources) {
  const config = parseLib.normalizeAntrepoMatchConfig(value);
  const conditions = config.conditions.map((condition, index) => ({
    id: String(condition.id || `condition-${index + 1}`),
    normalization: condition.normalization || '',
    operands: condition.operands.map(operand => enrichMatchOperand(operand, sources)),
  }));
  return parseLib.normalizeAntrepoMatchConfig({
    version: 2,
    sources: sources.map(source => ({
      id: source.id, role: source.role, profileId: source.profileId, label: source.label, kind: source.kind,
      connectionId: source.item ? source.item.id : '',
    })),
    conditions,
  });
}
function validateMatchConfig(config) {
  if (!config.conditions.length) {
    const error = new Error('En az bir eşleştirme koşulu gerekli.');
    error.statusCode = 400; error.code = 'MATCH_CONDITION_REQUIRED'; throw error;
  }
  const seenConditions = new Set();
  config.conditions.forEach((condition, index) => {
    if (condition.operands.length < 2) {
      const error = new Error(`Koşul ${index + 1} en az iki kaynağı karşılaştırmalı.`);
      error.statusCode = 400; error.code = 'MATCH_OPERAND_REQUIRED'; throw error;
    }
    const seenSources = new Set();
    for (const operand of condition.operands) {
      if (!operand.name && !operand.canonicalHeader && !operand.header) {
        const error = new Error(`Koşul ${index + 1} için ${operand.sourceId || operand.role || 'kaynak'} sütunu seçilmedi.`);
        error.statusCode = 400; error.code = 'MATCH_COLUMN_REQUIRED'; throw error;
      }
      if (operand.unresolved) {
        const label = operand.canonicalHeader || operand.header || operand.name;
        const error = new Error(operand.unresolved === 'source'
          ? `Koşul ${index + 1}: "${label}" alanının kaynağı bağlı değil. Kaynağı seçin.`
          : `Koşul ${index + 1}: "${label}" sütunu kaynakta bulunamadı. Doğru sütunu seçin.`);
        error.statusCode = 400; error.code = 'MATCH_COLUMN_UNRESOLVED'; throw error;
      }
      if (seenSources.has(operand.sourceId)) {
        const error = new Error(`Koşul ${index + 1}: aynı kaynak bir koşulda iki kez kullanılamaz.`);
        error.statusCode = 400; error.code = 'MATCH_SOURCE_DUPLICATE'; throw error;
      }
      seenSources.add(operand.sourceId);
    }
    /* Birebir AYNI koşulu iki kez kaydetmek kuralı değiştirmez, yalnız her
       yenilemede ikinci kez hesaplanır ve ekranı karıştırır. */
    const key = JSON.stringify(condition.operands
      .map(operand => [operand.sourceId, operand.table || '', operand.name || operand.canonicalHeader || operand.header])
      .sort());
    if (seenConditions.has(key)) {
      const error = new Error(`Koşul ${index + 1} daha önce eklenmiş bir koşulun aynısı.`);
      error.statusCode = 400; error.code = 'MATCH_CONDITION_DUPLICATE'; throw error;
    }
    seenConditions.add(key);
  });
  return config;
}
function canonicalMatchSide(header, mapped = null) {
  return mapped || { header, canonicalHeader: header, table: '', name: '', kind: 'column' };
}
/* Alan eşlemesinden türetilen öneri. Rol başına birincil kaynak üzerinden kurulur;
   kaynak adı değil ROL sabittir, çünkü öneri "sipariş satırı ile antrepo satırını
   nasıl bağlarız" sorusunun bilinen cevabıdır. */
function suggestedMatchConfig(sources) {
  const pairs = [
    ['Sipariş Kod', 'Sipariş Kod'],
    ['Model Adı', 'Ürün Ad'],
    ['Renk Kod', 'Renk Kod'],
  ];
  const left = sources.find(source => source.role === 'asas') || null;
  const right = sources.find(source => source.role === 'antrepo') || null;
  if (!left || !right) return null;
  const sideFor = (source, header) => {
    const mapped = source.item ? matchSideFromCanonical(source.item, header) : null;
    return { sourceId: source.id, role: source.role, ...canonicalMatchSide(header, mapped) };
  };
  return {
    version: 2,
    conditions: pairs.map(([asasHeader, iasHeader], index) => ({
      id: ['ocode', 'model', 'ccode'][index],
      operands: [sideFor(left, asasHeader), sideFor(right, iasHeader)],
    })),
  };
}

app.get('/api/match-rule', userAccess.requireArea('source'), async (req, res) => {
  try {
    const id = sourceUserId(req), runtime = cacheForUser(id);
    const ov = loadOverrides();
    const sourceMode = ['database', 'dashboard'].includes(ov.antrepoSourceMode) ? ov.antrepoSourceMode : 'excel';
    const full = String(req.query.full || '') === '1';
    const fullSourceId = String(req.query.fullSource || '').trim();
    const catalog = await matchRuleSourceCatalog(runtime, { full, fullSourceId });
    const config = enrichMatchConfigForSources(ov.antrepoMatchConfig, catalog);
    res.json({
      config,
      revision: Number(ov._revisions && ov._revisions.antrepoMatchRule) || 0,
      suggested: suggestedMatchConfig(catalog),
      sources: catalog.map(source => ({
        id: source.id, role: source.role, profileId: source.profileId, label: source.label,
        kind: source.kind, connection: source.connection, columns: source.columns,
        error: source.error, authoritative: source.authoritative, schemaLoaded: source.schemaLoaded,
      })),
      unresolved: parseLib.unresolvedMatchOperands(config),
      sourceMode,
      fullSchema: full,
      fullSourceId,
      exactOnly: true,
    });
  } catch (err) { apiError(res, err, 'Eşleştirme kuralı okunamadı.'); }
});
app.put('/api/match-rule', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), async (req, res) => {
  try {
    const id = sourceUserId(req), runtime = cacheForUser(id);
    const ov = loadOverrides();
    const sourceMode = ['database', 'dashboard'].includes(ov.antrepoSourceMode) ? ov.antrepoSourceMode : 'excel';
    const catalog = await matchRuleSourceCatalog(runtime, { full: false });
    const incoming = (req.body || {}).config || (req.body || {}).rule;
    const config = validateMatchConfig(enrichMatchConfigForSources(incoming, catalog));
    const saved = replaceAntrepoMatchRule(config, requestRevision(req));
    userAccess.appendAudit(req.currentUser, 'DATA_MATCH_RULE_UPDATE', 'settings', {
      conditions: config.conditions.length,
      sources: config.sources.map(source => source.id),
      sourceMode,
    });
    publishSharedMasterChange('antrepoMatchRule', req);
    res.json(saved);
  } catch (err) { apiError(res, err, 'Eşleştirme kuralı kaydedilemedi.'); }
});
app.get('/api/match-audit', userAccess.requireArea('source'), async (req, res) => {
  try {
    const target = String(req.query.target || 'backlog') === 'cp' ? 'cp' : 'backlog';
    assertSourceFilters([target], req);
    const id = sourceUserId(req), runtime = cacheForUser(id);
    if (!runtime.asasOrders) await ensureDataLoaded(id);
    const active = cacheForUser(id), overrides = effectiveOverridesForUser(id);
    const audit = parseLib.auditAntrepoMatching(
      ordersForTarget(active, target, overrides),
      antrepoForTarget(active, target),
      overrides.antrepoMatchConfig);
    sendDateSafeJson(res, { target, ...audit });
  } catch (err) { apiError(res, err, 'Eşleştirme denetimi çalıştırılamadı.'); }
});
app.get('/api/transit-rules', (req, res) => {
  const ov = loadOverrides();
  const revision = Number(ov._revisions && ov._revisions.transitRules) || 0;
  res.set('ETag', `"${revision}"`);
  res.json({ rules: Array.isArray(ov.transitRules) ? ov.transitRules : [], revision });
});
app.put('/api/transit-rules', userAccess.requireArea('source'), userAccess.requirePermission('manageBusinessRules'), (req, res) => {
  try {
    const incoming = (req.body || {}).rules;
    if (!Array.isArray(incoming)) return res.status(400).json({ error: 'rules (dizi) zorunlu.' });
    const rules = require('./lib/resource-rule-service').normalizeTransitRules(incoming);
    const baseRules = Array.isArray(req.body && req.body.baseRules) ? req.body.baseRules : null;
    const saved = replaceTransitRules(rules, requestRevision(req), baseRules);
    publishSharedMasterChange('transitRules', req);
    res.set('ETag', `"${saved.revision}"`);
    res.json({ ok: true, rules: saved.rules, revision: saved.revision });
  } catch (err) { apiError(res, err, 'Transit kuralları kaydedilemedi.'); }
});

// Yol Süresi Analizi: kayıtlı aşama süre modeli (Backlog Teslimat Riski okur).

const nativeRefreshGroupService=require('./lib/refresh-group-service').createRefreshGroupService({db:require('./db')});

const sourceWorkflowService=require('./lib/source-workflow-service').createSourceWorkflowService({db:require('./db')});
const personalHorizonService=require('./lib/personal-horizon-service').createPersonalHorizonService({db:require('./db'),preferences:userPreferences});
const horizonTemplateService=require('./lib/horizon-template-service').createHorizonTemplateService({db:require('./db'),userAccess});
const tableProfileService=require('./lib/table-profile-service').createTableProfileService({db:require('./db'),userAccess});


const openCostingService=require('./lib/open-costing-service').createOpenCostingService({db:require('./db')});
const shippingWorkflowService=require('./lib/shipping-workflow-service').createShippingWorkflowService({
  db:require('./db'),orderCode:recordOrderCode,
  canReadFx:async ctx=>{ctx.assertAuthority?.();const current=userAccess.profileById(ctx.profile.id);return Boolean(current&&current.enabled!==false&&['source','opencosting','koleksiyon'].some(area=>userAccess.hasArea(current,area)));},
  canEditRow:(ctx,row)=>{const current=userAccess.profileById(ctx.profile.id);return !!current&&(recordOrderCode(row)==null?(row._sourceModule==='collection'||userAccess.hasPermission(current,'manageAllOrders')):canUserEditOrderCode(current,recordOrderCode(row)));},
  authorizeRows:(ctx,rows)=>{const current=userAccess.profileById(ctx.profile.id);if(!current||current.enabled===false||!userAccess.hasArea(current,'shipping'))throw Object.assign(new Error('AREA_FORBIDDEN'),{code:'AREA_FORBIDDEN',statusCode:403});for(const row of rows){const code=recordOrderCode(row);if(code==null?row._sourceModule!=='collection'&&!userAccess.hasPermission(current,'manageAllOrders'):!canUserEditOrderCode(current,code))throw Object.assign(new Error('ORDER_VIEW_ONLY'),{code:'ORDER_VIEW_ONLY',statusCode:403});}},
  dataset:(ctx,source)=>agentPlatformDataset(ctx.ownerId,userAccess.profileById(ctx.profile.id),source),
  sourceStamp:(ctx,source)=>source==='collection'?require('./lib/operation-utils').hash(JSON.stringify(loadWorkspace(ctx.ownerId))):cpAgentRevision(userAccess.profileById(ctx.profile.id)),
  sourceDocuments:(ctx,source)=>source==='collection'?[collectionWorkspaces.documentId(ctx.ownerId)]:[],
});

app.get('/api/transit-analysis', (req, res) => {
  const ov = loadOverrides();
  const revision = Number(ov._revisions && ov._revisions.transitAnalysis) || 0;
  res.set('ETag', `"${revision}"`);
  res.json({ analysis: ov.transitAnalysis || null, revision });
});
// Excel'siz yol: Backlog'un kanonik ASAS + IAS veri kümesinden canlı hesap.
// Kullanıcının kaynak ufku ve yetki kapsamı Backlog ile aynı uygulanır.
// Yol Süresi Analizi canlı hesabı. İki kapsam:
//   scope=company (varsayılan) → modülün KENDİ IAS database ufku: IAS bağlantısı
//     kullanıcı/Backlog ufku olmadan, yalnız seçilen tarih penceresiyle ayrıca
//     sorgulanır. Backlog runtime'ına bağlı değildir; tüm ülke/taşıtlar gelir.
//     Kapsam dışı veriyi toplu gösterdiği için iş kuralı yönetme yetkisi gerekir.
//   scope=filtered → Backlog'un kanonik ASAS + IAS kümesi (ufuk + yetki kapsamı).
// window=w1..w12|m1..m12|m18|y1..y3|all · xcw=1 bu haftayı hariç tutar · refresh=1 sunucu önbelleğini atlar.
// Uyarılar {tr,en} çiftidir; istemci aktif dili seçer.
const transitCompanyCache = new Map();
const TRANSIT_COMPANY_CACHE_MS = 15 * 60 * 1000;
/* Yol Süresi Analizi veri kaynağı: canlı analiz ve kaydedilen aşama modeli AYNI
   parsiyel kümesini kullanır. Erken yanıt gerekiyorsa { response } döner. */
/* Canlı analiz, şirket sorgusu ve aşama modeli AYNI günü kullanır (yerel gün);
   "bu haftayı hariç tut" açıkken gün farkı bir haftalık kaymaya dönüşebilirdi. */
function transitTodayIso() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
async function resolveTransitAnalysisSource(req, { scope, window, force, today, excludeCurrentWeek = false }) {
    const id = sourceUserId(req);
    const overrides = effectiveOverridesForUser(id);
    const mode = ['database', 'dashboard'].includes(overrides.antrepoSourceMode) ? overrides.antrepoSourceMode : 'excel';
    const label = { database: 'Database', dashboard: 'Power BI Dashboard', excel: 'Excel' }[mode];
    const warnings = [];
    const diag = { queriedAt: new Date().toISOString(), cacheHit: false, rowsFetched: null, addedFields: [] };
    // Backlog runtime'ı yalnız ülke yedeği / filtreli kapsam için okunur; IAS
    // database kapsamında yüklenememesi hesabı durdurmaz.
    let active = null;
    try {
      if (!cacheForUser(id).asasOrders) await ensureDataLoaded(id);
      if (scope === 'filtered') await ensureBacklogSourceFields(id);
      active = cacheForUser(id);
    } catch (err) {
      if (scope === 'filtered') throw err;
      warnings.push({ tr: `Buyer Log sipariş verisi okunamadı; ülke yalnız IAS sütunundan alınır: ${err.message}`, en: `Buyer Log order data could not be read; country comes only from the IAS column: ${err.message}` });
    }
    let orders = [], antrepoMap = {}, sourceLabel;
    if (scope === 'filtered') {
      const filterStatus = sourceFilterReadiness(['backlog'], req);
      if (!filterStatus.ready) {
        return { response: { status: 200, body: { analysis: null, scope, window, sourceFilterRequired: true, message: sourceFilterReadinessMessage(filterStatus, 'tr'), messageEn: sourceFilterReadinessMessage(filterStatus, 'en') } } };
      }
      orders = userAccess.filterRowsByScope(req.currentUser, filterRowsByEffectiveHorizon(req.currentUser, 'backlog', ordersForTarget(active, 'backlog', overrides)));
      antrepoMap = antrepoForTarget(active, 'backlog');
      sourceLabel = `Buyer Log IAS (Antrepo · ${label}) · Backlog`;
      diag.rowsFetched = Object.keys(antrepoMap || {}).length;
    } else {
      // Ülke yedeği için kapsam süzmesi uygulanmamış sipariş kümesi; yalnız
      // toplu ülke etiketi olarak kullanılır, satır düzeyinde dışarı verilmez.
      orders = active ? ordersForTarget(active, 'backlog', overrides) : [];
      const modelRefresh = require('./lib/model-refresh');
      const antrepoItem = modelRefresh.selectRefreshConnections(loadModelConnections().items, { includeAsas: false, includeAntrepo: true }).antrepo;
      if (antrepoItem) {
        const range = BLTransitAnalysis.windowRange(window, today || transitTodayIso(), { excludeCurrentWeek });
        const cacheKey = `${antrepoItem.id || ''}|${window}|${range.from}|${range.to}`;
        let cached = transitCompanyCache.get(cacheKey);
        let queryError = null;
        if (force || !cached || Date.now() - cached.at > TRANSIT_COMPANY_CACHE_MS) {
          try {
            const company = await transitAnalysisSource.queryCompanyIasRows({
              item: JSON.parse(JSON.stringify(antrepoItem)), matchRule: overrides.antrepoMatchConfig,
              fromDate: range.from, toDate: range.to,
              deps: { discoverSchema: modelQuery.discoverSchema, queryConnectionRows: modelRefresh.queryConnectionRows, normalizeMappingEntry: modelFields.normalizeMappingEntry, antrepoGrainTable: modelRefresh.antrepoGrainTable },
            });
            cached = { at: Date.now(), map: parseLib.parseAntrepoRows(company.rows, overrides.antrepoMatchConfig), rows: company.rows.length, addedFields: company.addedFields, warnings: company.warnings };
            transitCompanyCache.set(cacheKey, cached);
          } catch (err) {
            queryError = err;
            logRuntimeFailure('transitAnalysisCompanyQuery', err);
          }
        } else diag.cacheHit = true;
        if (queryError) {
          // Sorgu başarısızsa gerçek hata kullanıcıya iletilir; Buyer Log'un zaten
          // okuduğu IAS satırları varsa analiz onlarla sürer.
          const detail = String(queryError.detail || queryError.message || queryError);
          const fallbackMap = active ? antrepoForTarget(active, 'backlog') : {};
          if (!Object.keys(fallbackMap || {}).length) {
            return { response: { status: queryError.statusCode && queryError.statusCode < 500 ? queryError.statusCode : 502, body: {
              error: `IAS database sorgusu başarısız: ${detail}`, errorEn: `IAS database query failed: ${detail}`,
              code: queryError.code || 'TRANSIT_COMPANY_QUERY_FAILED', scope, window,
            } } };
          }
          warnings.push({ tr: `IAS database sorgusu başarısız (${detail}); Buyer Log'un okuduğu IAS satırları kullanıldı.`, en: `IAS database query failed (${detail}); the IAS rows Buyer Log already read were used.` });
          antrepoMap = fallbackMap;
          diag.rowsFetched = Object.keys(fallbackMap).length;
          diag.queryError = detail;
          sourceLabel = `Buyer Log IAS (Antrepo · ${label})`;
        } else {
        antrepoMap = cached.map;
        diag.rowsFetched = cached.rows;
        diag.queriedAt = new Date(cached.at).toISOString();
        diag.addedFields = cached.addedFields;
        cached.warnings.forEach(text => warnings.push({ tr: text, en: text }));
        const mapped = Object.keys(antrepoItem.mapping || {}).includes('Ürün Menşei'); // i18n-ignore
        if (!mapped && !cached.addedFields.includes('Ürün Menşei')) { // i18n-ignore
          warnings.push({ tr: 'IAS modelinde "Ürün Menşei" sütunu bulunamadı; ülke yalnız Buyer Log\'daki ASAS siparişleriyle eşleşen parsiyellerde biliniyor.', en: 'No "Ürün Menşei" column was found in the IAS model; the country is only known for partials that match Buyer Log ASAS orders.' });
        }
        sourceLabel = `IAS Database (${antrepoItem.name || antrepoItem.catalog || 'Antrepo'})`;
        }
      } else {
        // Veri modeli bağlantısı yoksa ayrı sorgu kurulamaz: Buyer Log'un okuduğu IAS satırları.
        antrepoMap = active ? antrepoForTarget(active, 'backlog') : {};
        diag.rowsFetched = Object.keys(antrepoMap || {}).length;
        warnings.push({ tr: `Aktif IAS veri modeli bağlantısı yok; Buyer Log'un ${label} kaynağından okuduğu IAS satırları kullanıldı.`, en: `No active IAS data model connection; the IAS rows Buyer Log read from its ${label} source were used.` });
        sourceLabel = `Buyer Log IAS (Antrepo · ${label})`;
      }
    }
    return { orders, antrepoMap, sourceLabel, warnings, diag, mode };
}
app.get('/api/transit-analysis/live', userAccess.requireAnyArea('source', 'backlog'), async (req, res) => {
  try {
    const scope = req.query.scope === 'filtered' ? 'filtered' : 'company';
    const window = BLTransitAnalysis.WINDOW_KEYS.includes(String(req.query.window || '')) ? String(req.query.window) : 'y1';
    const force = req.query.refresh === '1';
    // Ortalama tipi: sevkiyat (rapor/Excel ile aynı, varsayılan) veya adet ağırlıklı.
    const weighting = req.query.weight === 'qty' ? 'qty' : 'shipment';
    // xcw=1: içinde bulunulan (eksik) hafta hesaba girmez.
    const excludeCurrentWeek = req.query.xcw === '1';
    const today = transitTodayIso();
    if (scope === 'company' && !userAccess.hasPermission(req.currentUser, 'manageBusinessRules')) {
      return res.status(403).json({ error: 'IAS database kapsamı için iş kuralı yönetme yetkisi gerekir.', errorEn: 'Managing business rules permission is required for the IAS database scope.', code: 'PERMISSION_REQUIRED', permission: 'manageBusinessRules' });
    }
    const source = await resolveTransitAnalysisSource(req, { scope, window, force, today, excludeCurrentWeek });
    if (source.response) return res.status(source.response.status).json(source.response.body);
    const { orders, antrepoMap, sourceLabel, warnings, diag, mode } = source;
    const overrides = effectiveOverridesForUser(sourceUserId(req));
    const analysis = transitAnalysisSource.buildLiveAnalysis({ orders, antrepoMap, overrides, sourceLabel, window, scope, weighting, today, excludeCurrentWeek });
    // Aynı parsiyellerden kurulacak aşama modeli önizlemesi: kaydedilirse risk
    // hesabı bu aşama sürelerini kullanır (POST /api/transit-analysis/stage-model).
    const stageModel = transitAnalysisSource.buildStageModel({ orders, antrepoMap, overrides, sourceLabel, window, scope, today, excludeCurrentWeek });
    res.json({ analysis, stageModel, scope, window, weighting, excludeCurrentWeek, antrepoSourceMode: mode, orderCount: Array.isArray(orders) ? orders.length : 0, warnings, diag });
  } catch (err) {
    // Genel apiError yedek metni gerçek nedeni gizliyordu; kullanıcı ne olduğunu görmeli.
    if (err && err.code === 'REVISION_CONFLICT') return apiError(res, err, 'Yol süresi analizi hesaplanamadı.');
    const status = err && err.statusCode || 500;
    if (status >= 500) logRuntimeFailure('transitAnalysisLive', err);
    const detail = String(err && (err.publicMessage || err.message) || err || '');
    res.status(status).json({ error: `Yol süresi analizi hesaplanamadı: ${detail}`, errorEn: `Lead time analysis could not be calculated: ${detail}`, code: err && err.code || 'TRANSIT_ANALYSIS_FAILED' });
  }
});
/* Risk hesabının aşama süre modeli. Model istemciden ALINMAZ: sunucu canlı
   analizle aynı IAS parsiyellerinden kendisi kurar ve tek merkezde saklar.
   Backlog Teslimat Riski her satırın ETA'sını bu modelle son gerçekleşen
   kilometre taşından yeniden hesaplar. */
app.post('/api/transit-analysis/stage-model', userAccess.requireArea('source'), userAccess.requirePermission('manageBusinessRules'), async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    // Paylaşılan model herkesin riskini belirler: kaydedenin kişisel Backlog
    // filtresinden değil, şirket geneli IAS kapsamından kurulur.
    const scope = 'company';
    const window = BLTransitAnalysis.WINDOW_KEYS.includes(String(body.window || '')) ? String(body.window) : 'y1';
    const excludeCurrentWeek = body.excludeCurrentWeek === true;
    const today = transitTodayIso();
    const source = await resolveTransitAnalysisSource(req, { scope, window, force: false, today, excludeCurrentWeek });
    if (source.response) return res.status(source.response.status).json(source.response.body);
    const actor = req.currentUser && (req.currentUser.displayName || req.currentUser.name || req.currentUser.id) || '';
    const model = transitAnalysisSource.buildStageModel({
      orders: source.orders, antrepoMap: source.antrepoMap, overrides: effectiveOverridesForUser(sourceUserId(req)),
      sourceLabel: source.sourceLabel, window, scope, generatedBy: String(actor).slice(0, 120), today, excludeCurrentWeek,
    });
    if (!model) return res.status(422).json({ error: 'Antrepoya girmiş ve kilometre taşı tarihi olan parsiyel bulunamadı; aşama modeli kurulamadı.', errorEn: 'No partials with a warehouse entry and milestone dates were found; the stage model could not be built.', code: 'STAGE_MODEL_EMPTY' });
    if (JSON.stringify(model).length > 4 * 1024 * 1024) return res.status(413).json({ error: 'Aşama modeli çok büyük (en fazla 4 MB).', errorEn: 'The stage model is too large (max 4 MB).' });
    const saved = replaceTransitAnalysis(model, requestRevision(req));
    userAccess.appendAudit(req.currentUser, 'TRANSIT_STAGE_MODEL_UPDATE', 'source', {
      groups: saved.analysis ? saved.analysis.groups.length : 0, used: saved.analysis ? saved.analysis.stats.used : 0, scope, window, excludeCurrentWeek, revision: saved.revision,
    });
    publishSharedMasterChange('transitAnalysis', req);
    res.set('ETag', `"${saved.revision}"`);
    res.json(saved);
  } catch (err) { apiError(res, err, 'Aşama modeli kaydedilemedi.'); }
});
// Yalnız kaldırma: model kaldırılınca risk hesabı tek kural gününe döner.
app.put('/api/transit-analysis', userAccess.requireArea('source'), userAccess.requirePermission('manageBusinessRules'), (req, res) => {
  try {
    const raw = req.body && Object.prototype.hasOwnProperty.call(req.body, 'analysis') ? req.body.analysis : undefined;
    if (raw !== null) return res.status(400).json({ error: 'Aşama modeli istemciden yazılamaz; kaldırmak için analysis: null gönderin.', errorEn: 'The stage model cannot be written by the client; send analysis: null to remove it.' });
    const saved = replaceTransitAnalysis(null, requestRevision(req));
    userAccess.appendAudit(req.currentUser, 'TRANSIT_STAGE_MODEL_UPDATE', 'source', { groups: 0, revision: saved.revision });
    publishSharedMasterChange('transitAnalysis', req);
    res.set('ETag', `"${saved.revision}"`);
    res.json(saved);
  } catch (err) { apiError(res, err, 'Aşama modeli kaldırılamadı.'); }
});

/* v7.0.290 — Moderatörün tüm kullanıcılara uyguladığı CP öncelik kuralı
   yayını. Okuma herkese açıktır (her kullanıcı kendi ekranında uygular);
   yazma yalnız Moderatör. Değişiklik Master kural yayınıyla diğer cihazlara
   gider; kullanıcıların kendi kurallarına dokunulmaz. */
// Shared report defaults use the existing revisioned master transport.
app.get('/api/table-report-layouts', (_req,res)=>{
  try{res.set('Cache-Control','no-store').json(require('./lib/table-report-layouts').normalize(loadOverrides().tableReportLayouts));}
  catch(error){apiError(res,error,'Rapor düzenleri okunamadı. / Report layouts could not be read.');}
});
app.put('/api/table-report-layouts', userAccess.requireModerator, express.json({limit:'256kb'}), (req,res)=>{
  try{
    const body=req.body||{},saved=require('./db').replaceTableReportLayout(body,req.currentUser);
    userAccess.appendAudit(req.currentUser,'TABLE_REPORT_LAYOUT_UPDATE',body.table+'.'+body.view,{publicationId:saved.slots[body.table+'.'+body.view]?.id});
    publishSharedMasterChange('tableReportLayouts',req);
    res.set('Cache-Control','no-store').json(saved);
  }catch(error){apiError(res,error,'Rapor düzeni kaydedilemedi. / Report layout could not be saved.');}
});
app.get('/api/cp-managed-rules', (_req, res) => {
  try {
    const ov = loadOverrides();
    const revision = Number(ov._revisions && ov._revisions.cpManagedRules) || 0;
    res.set('ETag', `"${revision}"`);
    res.json({ ...require('./db').normalizeCpManagedRules(ov.cpManagedRules), revision });
  } catch (err) { apiError(res, err, 'Moderatör kuralları okunamadı.'); }
});
app.put('/api/cp-managed-rules', userAccess.requireModerator, express.json({ limit: '2mb' }), (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const saved = require('./db').replaceCpManagedRules({
      rules: body.rules,
      deletedRuleIds: body.deletedRuleIds,
      priorityCatalog: body.priorityCatalog,
    }, requestRevision(req), req.currentUser);
    userAccess.appendAudit(req.currentUser, 'CP_MANAGED_RULES_UPDATE', 'rules', { rules: saved.rules.length, deleted: saved.deletedRuleIds.length, revision: saved.revision });
    publishSharedMasterChange('cpManagedRules', req);
    res.set('ETag', `"${saved.revision}"`);
    res.json(saved);
  } catch (err) { apiError(res, err, 'Moderatör kuralları kaydedilemedi.'); }
});

app.get('/api/non-dtr-manufacturers', (_req, res) => {
  const ov = loadOverrides();
  const revision = Number(ov._revisions && ov._revisions.nonDtrManufacturers) || 0;
  res.set('ETag', `"${revision}"`);
  res.json({ manufacturers: BLBusinessRules.normalizeManufacturerList(ov.nonDtrManufacturers), revision });
});
app.put('/api/non-dtr-manufacturers', userAccess.requireArea('source'), userAccess.requirePermission('manageBusinessRules'), (req, res) => {
  res.status(410).json({ code: 'MANUFACTURER_CARD_REQUIRED', error: 'DTR / Non-DTR ayarını üretici kartından değiştirin / Edit DTR / Non-DTR on the manufacturer card.' });
});

/* --- Veri modeli bağlantıları ---------------------------------------------
 * Kaynak Excel dosyalarındaki pivotlar SSAS Tabular modellerine bağlıdır. Buradaki
 * uçlar aynı modelleri Excel'i hiç açmadan sorgulayıp sonucu diske yazar.
 *
 * ÖNEMLİ: "Kaynak Veriden Güncelle" akışı DEĞİŞMEDİ. Uygulama verisini hâlâ Excel
 * dosyalarından okur; bu uçlar yalnız ölçüm ve dışa aktarma içindir.
 */
const MODEL_EXPORT_ROOT = path.join(LOCAL_DATA_ROOT, 'model-exports');
const modelRunInFlight = new Set();

function modelExportPath(name, format) {
  const base = String(name || '').replace(/[\\/:*?"<>|]/g, '').trim() || 'model-export';
  const withExt = /\.(csv|json)$/i.test(base) ? base : `${base}.${format === 'json' ? 'json' : 'csv'}`;
  return path.join(MODEL_EXPORT_ROOT, withExt);
}
function modelSupportInfo() {
  return { supported: platform.IS_WINDOWS, platformLabel: platform.platformLabel(), exportFolder: MODEL_EXPORT_ROOT };
}
function modelApiError(res, err, fallback) {
  const status = Number(err && err.statusCode) || 500;
  res.status(status).json({
    error: String(err && err.message ? err.message : fallback),
    code: (err && err.code) || 'MODEL_QUERY_FAILED',
  });
}

// Ufuk/filter seçim listeleri aynı alan için tekrar tekrar pahalı DISTINCT DAX
// çalıştırmasın. Beş dakikalık sonuç cache'i ve aynı anda gelen istek birleştirmesi
// Source ile Data Model Connection ekranlarını belirgin biçimde hızlandırır.
const MODEL_DISTINCT_CACHE_TTL_MS = 5 * 60 * 1000;
const modelDistinctCache = new Map();
const modelDistinctPending = new Map();
function modelDistinctCacheKey(body, limit) {
  return [
    String(body.server || '').trim().toLowerCase(),
    String(body.catalog || '').trim().toLowerCase(),
    String(body.table || '').trim().toLowerCase(),
    String(body.field || '').trim().toLowerCase(),
    String(body.search || '').trim().toLocaleLowerCase('tr-TR'),
    String(limit),
  ].join('|');
}
async function cachedModelDistinct(body, limit, loader) {
  const key = modelDistinctCacheKey(body, limit);
  const hit = modelDistinctCache.get(key);
  if (hit && Date.now() - hit.at < MODEL_DISTINCT_CACHE_TTL_MS) {
    return { ...hit.value, values: [...hit.value.values], cached: true };
  }
  if (modelDistinctPending.has(key)) {
    const value = await modelDistinctPending.get(key);
    return { ...value, values: [...value.values], cached: true };
  }
  const pending = Promise.resolve().then(loader).then(value => {
    const stored = { ...value, values: [...value.values] };
    modelDistinctCache.set(key, { at: Date.now(), value: stored });
    return stored;
  }).finally(() => modelDistinctPending.delete(key));
  modelDistinctPending.set(key, pending);
  const value = await pending;
  return { ...value, values: [...value.values], cached: false };
}

/* v7.83 — DISTINCT DEĞER KENDİ TİPİYLE BİRLİKTE DÖNER.

   Listeden seçilen bir değer, AYNI ŞEMAYA karşı doğrudan filtre olarak
   kullanılabilmeli. Eskiden buradan yalnız `String(value)` dönüyordu: tip
   bilgisi kayboluyor, arayüz metin saklıyor ve predicate üreticisi sayısal bir
   sütuna metin literali yazıyordu.

   GÖSTERİM METİN KALIR — bilinçli. "00123" sayıya çevrilseydi baştaki sıfırlar
   yok olur ve değer artık hiçbir satırı tutmazdı. Taşınan şey değerin biçimi
   değil, ALANIN TİPİDİR (`valueType`); kanonik dönüşümü predicate üreticisi
   yapar (filter-value-types.js). */
async function resolveDistinctValueType(body) {
  try {
    const schema = await modelQuery.discoverSchema({ server: body.server, catalog: body.catalog });
    return filterValueTypes.columnTypeIndex(schema)(body.table, body.field) || '';
  } catch (_) {
    // Şema okunamadı: tip bildirilmez ve çağıran taraf bugünkü davranışına düşer.
    return '';
  }
}
async function queryModelDistinctValues(body, limit = 5000) {
  const valueType = await resolveDistinctValueType(body);
  return cachedModelDistinct({ ...body, valueType }, limit, async () => {
    const table = String(body.table || '').trim();
    const field = String(body.field || '').trim();
    const column = `'${table.replace(/'/g, "''")}'[${field.replace(/]/g, ']]')}]`;
    const search = String(body.search || '').trim().slice(0, 120);
    const offset = Math.min(100000, Math.max(0, Number(body.offset) || 0));
    const escapedSearch = search.replace(/"/g, '""');
    /* CONTAINSSTRING metin işlevidir; sayısal veya tarih bir sütunda sorguyu tip
       hatasıyla düşürür. Bu sütunlarda arama sorguya değil, gelen listeye
       uygulanır — kullanıcı yine arayabilir, sorgu yine çalışır. */
    const searchInDax = Boolean(search) && filterValueTypes.supportsTextOperators(valueType);
    const source = searchInDax
      ? `FILTER(DISTINCT(${column}), CONTAINSSTRING(${column}, "${escapedSearch}"))`
      : `DISTINCT(${column})`;
    const take = Math.min(100000, offset + limit);
    const result = await modelQuery.runModelRows({
      server: body.server, catalog: body.catalog,
      query: `EVALUATE TOPN(${take}, ${source}, ${column}, ASC)`,
      generated: true, maxRows: take, timeoutMs: 120000,
    });
    const searchKey = search.toLocaleLowerCase('tr-TR');
    const allValues = [...new Set((result.rows || []).map(row => {
      const first = Object.values(row)[0];
      return first == null ? '' : String(first).trim();
    }))]
      .filter(value => searchInDax || !searchKey || value.toLocaleLowerCase('tr-TR').includes(searchKey))
      .sort(BLBusinessRules.compareChronologicalValues);
    const values = allValues.slice(offset, offset + limit);
    return {
      ok: true, table, field, values, valueType,
      offset, limit, hasMore: allValues.length > offset + values.length,
      truncated: allValues.length >= take,
      elapsedMs: result.elapsedMs, provider: result.provider,
    };
  });
}

/* VERİ YÖNETİMİ ÖZETİ (P2).

   Yeni ekran ham modelConnections'ı OKUMAZ. Okusaydı rol adları, kapsam
   dizileri ve ufuk nesneleri istemciye yeniden sızar ve eski karmaşa yeni
   ekranda tekrar kurulurdu. Bu uç yalnız görüntülenecek olanı döndürür:
   kaynaklar, modüller, filtre özetleri ve matris hücre durumları.

   Salt-okunur ve sorgusuz: bir kaynak erişilemez olsa bile 200 döner. */
app.get('/api/data-management/overview', userAccess.requireArea('source'), (req, res) => {
  try {
    const store = loadModelConnections();
    const language = String(req.query && req.query.language || 'tr') === 'en' ? 'en' : 'tr';

    /* Ekran, GERÇEKTE çalışacak filtreyi göstermeli. Bu yüzden katman
       çözümlemesi yenileme akışının kullandığı AYNI girdilerle yapılır:
       aynı rol şablonları, aynı ön ayar çözümleyicisi. Farklı girdi vermek,
       ekranın yenilemenin çalıştırmayacağı bir filtre göstermesi demekti. */
    const userId = sourceUserId(req);
    const roleEntries = userAccess.roleWorkspaceEntries(req.currentUser || userId);
    const resolveLayer = ({ moduleId, sourceId, role, definition }) => {
      try {
        return userPreferences.resolveHorizonProvenance(
          userId, moduleId, definition, { connectionId: sourceId, role }, roleEntries);
      } catch (error) {
        // Tercih okunamıyorsa ekran kapanmaz; yalnız ortak katman gösterilir.
        logRuntimeFailure('dataManagementLayer', error);
        return null;
      }
    };

    const model = dataManagementReadModel.build(store.items, { language, resolveLayer });
    res.set('Cache-Control', 'no-store').json({
      ok: true,
      revision: store.revision,
      ...model,
      support: modelSupportInfo(),
      /* v7.81 — Araçlar bölümü için ortam bilgisi. "Kaynak Klasör" eskiden
         düğmenin ETİKETİNDE seçili yolu gösteriyordu; araç satırına taşınınca
         o bilgi kaybolmasın diye burada döner. Ayrı bir /api/status isteği
         atmak, ekran zaten bu özeti alırken ikinci bir gidiş-dönüş olurdu. */
      environment: { sourceFolder: sourceFolderForUser(req) },
      // Yazma yetkisi olmayan kullanıcı ekranı görebilir ama düzenleyemez;
      // arayüz düğmeleri buna göre kapatır (tahmin etmez).
      canManage: Boolean(req.currentUser && userAccess.hasPermission(req.currentUser, 'manageModelConnections')),
    });
  } catch (err) { apiError(res, err, 'Veri Yönetimi özeti okunamadı.'); }
});

// ---- LCW Merch Calendar: Data Management uploads the authoritative business calendar. ----
require('./routes/merch-calendar-routes')(app, { express, userAccess, publishSharedMasterChange });

/* CORPORATE INTEGRATION LAB.

   This projection deliberately reuses Data Management, the per-user runtime
   cache and Automation recipes. It is diagnostic only: it owns no connection,
   mapping, refresh or automation configuration and cannot execute a destructive browser
   action. A live source probe is performed only by the explicit inspect POST.

   v10.91 — Live probe evidence is retained in-memory for a short diagnostic
   window. Previously the POST returned the probe to the browser but the later
   AI export rebuilt the snapshot with an empty probe list, so a genuinely
   corporate test was exported as LOCAL_SIMULATION. */
const INTEGRATION_LAB_PROBE_TTL_MS = 30 * 60 * 1000;
const integrationLabProbeCache = new Map();

function integrationLabProbeOwner(req) {
  return String(req && req.currentUser && req.currentUser.id || sourceUserId(req) || 'anonymous');
}
function integrationLabProbeKey(req, sourceId) {
  return `${integrationLabProbeOwner(req)}|${String(sourceId || '')}`;
}
function integrationLabPruneProbes() {
  const now = Date.now();
  for (const [key, probe] of integrationLabProbeCache) {
    const at = Date.parse(probe && probe.at || 0);
    if (!at || now - at > INTEGRATION_LAB_PROBE_TTL_MS) integrationLabProbeCache.delete(key);
  }
}
function integrationLabRememberProbe(req, probe) {
  if (!probe || !probe.sourceId) return;
  integrationLabPruneProbes();
  integrationLabProbeCache.set(integrationLabProbeKey(req, probe.sourceId), corporateIntegrationLab.redact(probe));
}
function integrationLabRememberedProbes(req) {
  integrationLabPruneProbes();
  const prefix = `${integrationLabProbeOwner(req)}|`;
  return [...integrationLabProbeCache.entries()]
    .filter(([key]) => key.startsWith(prefix))
    .map(([, probe]) => probe);
}
function integrationLabEffectiveProbes(req, probes = []) {
  const merged = new Map();
  for (const probe of integrationLabRememberedProbes(req)) {
    if (probe && probe.sourceId) merged.set(String(probe.sourceId), probe);
  }
  for (const probe of Array.isArray(probes) ? probes : []) {
    if (probe && probe.sourceId) merged.set(String(probe.sourceId), corporateIntegrationLab.redact(probe));
  }
  return [...merged.values()];
}

function integrationLabRowsForSource(source, runtime, userId) {
  if (!source) return [];
  if (source.profileId === 'intake-budget') {
    const snapshot = intakeStore.loadSnapshot(userId);
    return snapshot && Array.isArray(snapshot.rows) ? snapshot.rows : [];
  }
  if (source.profileId === 'postfob-cost') return postFobRoutes.snapshotRows(userId);
  if (source.profileId === 'oab-cube') return oabCubeRoutes.snapshotRows(userId);
  if (!runtime) return [];
  if (source.profileId === 'asas-orders') return Array.isArray(runtime.asasOrders) ? runtime.asasOrders : [];
  if (source.profileId === 'ias-warehouse') {
    const values = Object.values(runtime.antrepoMap && typeof runtime.antrepoMap === 'object' ? runtime.antrepoMap : {});
    const rows = [];
    for (const value of values) {
      if (Array.isArray(value)) rows.push(...value.filter(item => item && typeof item === 'object'));
      else if (value && typeof value === 'object') rows.push(value);
    }
    return rows;
  }
  return [];
}

function integrationLabSourceAudits(overview, runtime, userId) {
  const ias = Array.isArray(overview && overview.sources)
    ? overview.sources.find(source => source.profileId === 'ias-warehouse')
    : null;
  if (!ias || !runtime) return {};
  try {
    const overrides = effectiveOverridesForUser(userId);
    return {
      [ias.id]: parseLib.auditAntrepoMatching(
        Array.isArray(runtime.asasOrders) ? runtime.asasOrders : [],
        runtime.antrepoMap && typeof runtime.antrepoMap === 'object' ? runtime.antrepoMap : {},
        overrides.antrepoMatchConfig),
    };
  } catch (error) {
    logRuntimeFailure('integrationLabMatchAudit', error);
    return {};
  }
}

function integrationLabSnapshot(req, probes = []) {
  const store = loadModelConnections();
  const language = String(req.query && req.query.language || req.body && req.body.language || 'tr') === 'en' ? 'en' : 'tr';
  const overview = dataManagementReadModel.build(store.items, { language });
  const userId = sourceUserId(req);
  const runtime = cacheForUser(userId);
  const sourceRows = {};
  for (const source of overview.sources) sourceRows[source.id] = integrationLabRowsForSource(source, runtime, userId);
  const sourceAudits = integrationLabSourceAudits(overview, runtime, userId);
  return corporateIntegrationLab.buildSnapshot({
    overview,
    support: modelSupportInfo(),
    probes: integrationLabEffectiveProbes(req, probes),
    sourceRows,
    sourceAudits,
    automations: automationState(req.currentUser.id, req.currentUser),
  });
}

function integrationLabProbeError(error) {
  return {
    error: String(error && error.message || error || 'Unknown error'),
    code: String(error && error.code || ''),
    statusCode: Number(error && error.statusCode) || 0,
  };
}

function integrationLabScopeDescriptor(scope) {
  return {
    id: String(scope && scope.id || ''),
    name: String(scope && scope.name || ''),
    targets: Array.isArray(scope && scope.targets) ? scope.targets.slice(0, 20) : [],
  };
}

/* Execute the same generated/manual DAX shape as the real source, but keep the
   returned row sample bounded. The query itself is preserved in the diagnostic
   package so an AI can identify stale mappings/columns instead of seeing only
   "connection successful". */
async function integrationLabProbeTabularSource(req, source, storedItem, probe) {
  const schema = await modelQuery.discoverSchema({
    server: source.connection.server,
    catalog: source.connection.catalog,
  });
  probe.schema = {
    columnCount: Array.isArray(schema.columns) ? schema.columns.length : 0,
    measureCount: Array.isArray(schema.measures) ? schema.measures.length : 0,
    errors: Array.isArray(schema.errors) ? schema.errors.slice(0, 20) : [],
    provider: String(schema.provider || probe.provider || ''),
  };
  const columnType = filterValueTypes.columnTypeIndex(schema);
  const scopes = effectiveScopes(storedItem).filter(scope => scope && scope.enabled !== false);
  if (!scopes.length) {
    const error = new Error('Bu kaynak için çalıştırılabilir kapsam bulunamadı.');
    error.code = 'MODEL_REFRESH_NO_SCOPE';
    error.statusCode = 400;
    throw error;
  }
  const uniqueScopes = [...new Map(scopes.map(scope => [String(scope.id || ''), scope])).values()];
  const limitedScopes = uniqueScopes.slice(0, 12);
  const overrides = effectiveOverridesForUser(sourceUserId(req));
  const matchRule = overrides && overrides.antrepoMatchConfig;
  const queryRuns = [];
  let sample = [];
  let sampledRows = 0;

  for (const scope of limitedScopes) {
    const descriptor = integrationLabScopeDescriptor(scope);
    try {
      const scoped = { ...storedItem, horizon: scope.horizon || {}, _scopeTargets: scope.targets || [] };
      let built = buildConnectionQuery(scoped, { columnType, matchRule });
      const runLab = current => modelQuery.runModelRows({
        server: storedItem.server,
        catalog: storedItem.catalog,
        query: current.query,
        headerMap: current.headerMap,
        generated: Boolean(current.generated),
        maxRows: 250,
        timeoutMs: 120000,
      });
      let result;
      // Yenilemeyle aynı kural: IAS ilişkisi çoka-bir değilse RELATED yerine
      // eski ifadeyle bir kez yeniden denenir (model-refresh.isRelatedLookupError).
      try { result = await runLab(built); }
      catch (error) {
        if (!(built.generated && built.role === 'antrepo' && isRelatedLookupError(error, built.query))) throw error;
        built = buildConnectionQuery(scoped, { columnType, matchRule, iasLookup: 'selectedvalue' });
        result = await runLab(built);
      }
      const rows = Array.isArray(result.rows) ? result.rows : [];
      if (!sample.length && rows.length) sample = rows.slice(0, 5);
      sampledRows += rows.length;
      queryRuns.push({
        ...descriptor,
        ok: true,
        mode: built.mode,
        generated: Boolean(built.generated),
        query: built.query,
        rowCount: Number(result.rowCount) || rows.length,
        sampledRows: rows.length,
        truncated: Boolean(result.truncated),
        elapsedMs: Number(result.elapsedMs) || 0,
        provider: String(result.provider || ''),
        warnings: (built.warnings || []).slice(0, 20),
      });
    } catch (error) {
      queryRuns.push({ ...descriptor, ok: false, ...integrationLabProbeError(error) });
    }
  }
  probe.queryRuns = queryRuns;
  probe.queryOk = queryRuns.length > 0 && queryRuns.every(run => run.ok === true);
  probe.queryRowCount = sampledRows;
  probe.queryError = probe.queryOk ? '' : String((queryRuns.find(run => !run.ok) || {}).error || 'Live query failed.');
  probe.queryCode = probe.queryOk ? '' : String((queryRuns.find(run => !run.ok) || {}).code || '');
  probe.scopeCount = uniqueScopes.length;
  probe.scopeProbeTruncated = Math.max(0, uniqueScopes.length - limitedScopes.length);
  probe.sample = sample;
  return sample;
}

async function integrationLabProbeIntake(req, source, storedItem, probe) {
  const connection = {
    id: storedItem && storedItem.id || source.id,
    name: storedItem && storedItem.name || source.name || 'INTAKE',
    server: storedItem && storedItem.server || source.connection.server,
    catalog: storedItem && storedItem.catalog || source.connection.catalog,
    model: 'Model',
  };
  const found = await intakeLiveFields(connection);
  probe.schema = {
    columnCount: Array.isArray(found.schema && found.schema.columns) ? found.schema.columns.length : 0,
    measureCount: Array.isArray(found.schema && found.schema.measures) ? found.schema.measures.length : 0,
    errors: Array.isArray(found.schema && found.schema.errors) ? found.schema.errors.slice(0, 20) : [],
    provider: String(found.schema && found.schema.provider || probe.provider || ''),
  };
  const snapshot = intakeStore.loadSnapshot(req.currentUser.id);
  const saved = intakeStoredView(req.currentUser.id);
  const viewConfig = intakeReport.reconcileViewConfig(saved || (snapshot && snapshot.viewConfig) || null, found.fields);
  const scopes = storedItem ? effectiveScopes(storedItem).filter(scope => scope && scope.enabled !== false) : [];
  const intakeScope = scopes.find(scope => Array.isArray(scope.targets) && scope.targets.includes('intake')) || scopes[0] || null;
  const horizon = intakeScope && intakeScope.horizon || intakeHorizon();
  const built = intakeReport.buildIntakeQuery({ fields: found.fields, viewConfig, horizon, maxRows: 250 });
  const started = Date.now();
  const result = await modelQuery.runModelRows({
    server: connection.server,
    catalog: connection.catalog,
    query: built.query,
    headerMap: built.headerMap,
    generated: true,
    maxRows: built.maxRows,
    timeoutMs: 180000,
  });
  const rows = intakeReport.normalizeRows(result.rows, built.viewConfig);
  probe.queryOk = true;
  probe.queryRowCount = rows.length;
  probe.queryError = '';
  probe.queryCode = '';
  probe.queryRuns = [{
    id: intakeScope && intakeScope.id || 'intake',
    name: intakeScope && intakeScope.name || 'INTAKE',
    targets: intakeScope && Array.isArray(intakeScope.targets) ? intakeScope.targets : ['intake'],
    ok: true,
    mode: 'generated',
    generated: true,
    query: built.query,
    rowCount: Number(result.rowCount) || rows.length,
    sampledRows: rows.length,
    truncated: Boolean(result.truncated) || rows.length >= built.maxRows,
    elapsedMs: Number(result.elapsedMs) || (Date.now() - started),
    provider: String(result.provider || ''),
    queryFields: built.queryFields,
  }];
  probe.sample = rows.slice(0, 5);
  return rows;
}

async function integrationLabRunLiveProbe(req, source, storedItem) {
  let probe = {
    kind: 'live-connectivity',
    sourceId: source.id,
    sourceName: source.name,
    profileId: source.profileId,
    ok: false,
    queryOk: null,
    simulated: false,
    at: new Date().toISOString(),
    error: '',
    code: '',
  };
  let liveRows = [];
  try {
    const discovered = await modelQuery.discoverTables({
      server: source.connection.server,
      catalog: source.connection.catalog,
    });
    probe = {
      ...probe,
      ok: true,
      provider: discovered.provider || '',
      method: discovered.method || '',
      tableCount: Array.isArray(discovered.tables) ? discovered.tables.length : 0,
      elapsedMs: Number(discovered.elapsedMs) || 0,
      attempts: Array.isArray(discovered.attempts) ? discovered.attempts.slice(0, 10) : [],
    };
  } catch (error) {
    Object.assign(probe, integrationLabProbeError(error));
    logRuntimeFailure('integrationLabConnectivityProbe', error);
    return { probe, liveRows };
  }

  try {
    liveRows = source.profileId === 'intake-budget'
      ? await integrationLabProbeIntake(req, source, storedItem, probe)
      : source.profileId === 'postfob-cost'
        ? await postFobRoutes.probe(req, storedItem || { server: source.connection.server, catalog: source.connection.catalog }, probe)
        : source.profileId === 'oab-cube'
          ? await oabCubeRoutes.probe(req, storedItem || { server: source.connection.server, catalog: source.connection.catalog }, probe)
          : await integrationLabProbeTabularSource(req, source, storedItem, probe);
  } catch (error) {
    const failure = integrationLabProbeError(error);
    probe.queryOk = false;
    probe.queryError = failure.error;
    probe.queryCode = failure.code;
    probe.queryRuns = Array.isArray(probe.queryRuns) && probe.queryRuns.length
      ? probe.queryRuns
      : [{ id: 'query', name: source.name, targets: [], ok: false, ...failure }];
    logRuntimeFailure('integrationLabQueryProbe', error);
  }
  return { probe, liveRows };
}

app.get('/api/data-management/integration-lab', userAccess.requireArea('source'), (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json({ ok: true, ...integrationLabSnapshot(req) });
  } catch (err) { apiError(res, err, 'Corporate Integration Lab okunamadı.'); }
});

app.post('/api/data-management/integration-lab/inspect', userAccess.requireArea('source'), express.json({ limit: '32kb' }), async (req, res) => {
  try {
    const body = req.body || {};
    const store = loadModelConnections();
    const base = integrationLabSnapshot(req);
    const overviewSource = base.inventory.find(item => item.id === String(body.sourceId || '') && item.kind === 'database');
    const stored = dataManagementReadModel.build(store.items, { language: body.language === 'en' ? 'en' : 'tr' });
    const source = stored.sources.find(item => item.id === String(body.sourceId || ''));
    if (!source || !overviewSource) return res.status(404).json({ error: 'Kaynak bulunamadı.', code: 'INTEGRATION_SOURCE_NOT_FOUND' });

    const rawSource = store.items.find(item => item && item.id === source.id) || {
      id: source.id,
      name: source.name,
      role: source.profileId === 'intake-budget' ? 'intake' : (source.profileId === 'postfob-cost' ? 'postfob' : (source.profileId === 'oab-cube' ? 'oabcube' : (source.profileId === 'ias-warehouse' ? 'antrepo' : 'asas'))),
      server: source.connection.server,
      catalog: source.connection.catalog,
      mode: source.queryMode === 'manual' ? 'manual' : 'auto',
      query: '',
      mapping: {},
      scopes: [],
    };

    let probe;
    let liveRows = [];
    if (body.liveProbe !== false) {
      const result = await integrationLabRunLiveProbe(req, source, rawSource);
      probe = result.probe;
      liveRows = result.liveRows;
    } else {
      probe = {
        kind: 'live-connectivity', sourceId: source.id, sourceName: source.name,
        profileId: source.profileId, ok: false, queryOk: null, simulated: true,
        at: new Date().toISOString(), error: 'Live probe was not requested.', code: '',
      };
    }
    integrationLabRememberProbe(req, probe);

    const snapshot = integrationLabSnapshot(req, [probe]);
    const userId = sourceUserId(req);
    const runtime = cacheForUser(userId);
    const cachedRows = integrationLabRowsForSource(source, runtime, userId);
    const rows = source.profileId === 'intake-budget' && liveRows.length ? liveRows : cachedRows;
    const sourceAudits = integrationLabSourceAudits(stored, runtime, userId);
    const inspector = corporateIntegrationLab.inspectSource({
      source,
      rawRows: rows,
      normalizedRows: rows,
      modelRows: rows,
      traceValue: body.traceValue,
      joinAudit: sourceAudits[source.id],
      liveProbe: probe,
    });
    res.set('Cache-Control', 'no-store').json({
      ok: true,
      environment: snapshot.environment,
      probe: corporateIntegrationLab.redact(probe),
      inspector,
    });
  } catch (err) { apiError(res, err, 'Entegrasyon tanısı tamamlanamadı.'); }
});

app.get('/api/data-management/integration-lab/diagnostic', userAccess.requireArea('source'), (req, res) => {
  try {
    const report = corporateIntegrationLab.buildDiagnosticPackage(integrationLabSnapshot(req));
    if (String(req.query && req.query.format || '').toLowerCase() === 'text') {
      res.type('text/plain').set('Content-Disposition', 'attachment; filename="buyer-log-integration-diagnostic.txt"').send(report.text);
      return;
    }
    res.set('Cache-Control', 'no-store').json({ ok: true, diagnostic: report.json });
  } catch (err) { apiError(res, err, 'AI tanı paketi oluşturulamadı.'); }
});

/* YENİLEME GRUPLARI (P6).

   Tanım ORTAK, çalıştırma kişisel. Grubun kendisi yenileme yapmaz: istemci
   grubun modül listesini mevcut /api/refresh akışına verir. İkinci bir
   yenileme motoru YAZILMADI — aşama paneli, iptal ve iş kuyruğu zaten var
   ve çalışıyor (CLAUDE.md §9). */
app.get('/api/data-management/refresh-groups', userAccess.requireArea('source'), (_req, res) => {
  try {
    const store = loadRefreshGroups();
    res.set('ETag', `"${store.revision}"`).set('Cache-Control', 'no-store')
      .json({ ok: true, items: store.items, revision: store.revision, refreshableModules: refreshGroupRules.refreshableModules() });
  } catch (err) { apiError(res, err, 'Yenileme grupları okunamadı.'); }
});

app.put('/api/data-management/refresh-groups', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), express.json({ limit: '64kb' }), async (req, res) => {
  try {
    const items = (req.body || {}).items;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'items (dizi) zorunlu.', code: 'VALIDATION_ERROR' });
    /* Sessizce düşürmek yerine NEDENİNİ söyle: normalizeGroups geçersiz grubu
       eler, kullanıcı da kaydettiğini sanıp grubu bulamaz. */
    const check = refreshGroupRules.validateGroups(items);
    if (!check.ok) return res.status(400).json({ error: check.problems.join(' '), code: 'REFRESH_GROUP_INVALID', problems: check.problems });

    const saved = await nativeRefreshGroupService.replaceAll(items, requestRevision(req), {assertAuthority:()=>{
      const current=userAccess.profileById(req.currentUser.id);
      if(!current||current.enabled===false||!userAccess.hasArea(current,'source')||!userAccess.hasPermission(current,'manageModelConnections'))throw Object.assign(new Error('OFFICE_TOOL_FORBIDDEN'),{code:'OFFICE_TOOL_FORBIDDEN',statusCode:403});
    }});
    userAccess.appendAudit(req.currentUser, 'REFRESH_GROUPS_UPDATE', 'settings', { count: saved.items.length });
    res.set('ETag', `"${saved.revision}"`).json({ ok: true, items: saved.items, revision: saved.revision });
  } catch (err) { apiError(res, err, 'Yenileme grupları kaydedilemedi.'); }
});

/* KAYNAK EKLE / DÜZENLE / AÇ-KAPAT (§7, §8).

   Sihirbazın seçenekleri PROFİL kaydından üretilir; burada sabit bir tür
   listesi yoktur. Yeni bir kaynak türü eklemek source-profiles.js'e bir kayıt
   eklemektir — bu uçta kod değişikliği gerekmez.

   Bağlantı SINAMASI ayrı uçtadır (/api/model-connections/inspect) ve zaten
   çalışıyor; sihirbaz kaydetmeden önce onu çağırır. Burada ikinci bir sınama
   yazılmadı. */
app.get('/api/data-management/source-options', userAccess.requireArea('source'), (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json({ ok: true, profiles: dataManagementSourceWriter.createOptions() });
  } catch (err) { apiError(res, err, 'Kaynak türleri okunamadı.'); }
});

/* EXCEL WORKBOOK CONNECTION DISCOVERY --------------------------------------
   Excel yalnız connection metadata keşfi içindir. Worksheet/Pivot sonucu
   okunmaz; workbook path canonical source'a yazılmaz. Seçilen dosya yolu
   Electron picker'ın HMAC proof'u olmadan backend tarafından okunmaz. */
const DATABASE_DISCOVERY_TTL_MS = 15 * 60 * 1000;
const databaseDiscoverySessions = new Map();
function pruneDatabaseDiscoverySessions() {
  const now = Date.now();
  for (const [id, entry] of databaseDiscoverySessions) if (!entry || now - entry.createdAt > DATABASE_DISCOVERY_TTL_MS) databaseDiscoverySessions.delete(id);
}
function workbookPathProof(filePath) {
  if (!DESKTOP_BRIDGE_SECRET) return '';
  const value = path.resolve(String(filePath || '')).toLowerCase();
  return crypto.createHmac('sha256', DESKTOP_BRIDGE_SECRET).update(value, 'utf8').digest('hex');
}
function validWorkbookPathProof(filePath, supplied) {
  const expected = workbookPathProof(filePath), got = String(supplied || '');
  if (!expected || !got || expected.length !== got.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(got, 'hex')); } catch (_) { return false; }
}
function discoverySession(id) {
  pruneDatabaseDiscoverySessions();
  const entry = databaseDiscoverySessions.get(String(id || ''));
  if (!entry) throw Object.assign(new Error('Excel bağlantı keşfi süresi doldu. Dosyayı yeniden seçin.'), { code:'DISCOVERY_EXPIRED', statusCode:410 });
  return entry;
}
function discoveryCandidate(entry, candidateId) {
  const item = (entry.result.connections || []).find(candidate => candidate && candidate.id === String(candidateId || ''));
  if (!item) throw Object.assign(new Error('Seçilen database bağlantısı bulunamadı.'), { code:'DISCOVERY_CONNECTION_NOT_FOUND', statusCode:404 });
  return item;
}
function incomingDbCredential(candidate, body = {}) {
  const auth = candidate && candidate.connector && candidate.connector.auth || {};
  return {
    username: String(body.username != null ? body.username : auth.username || '').trim().slice(0, 300),
    password: String(body.password == null ? '' : body.password),
  };
}
async function testDiscoveredDatabase(candidate, credential = {}) {
  if (!candidate || !candidate.supported) throw Object.assign(new Error('Bu Excel bağlantısı Buyer Log database connector tarafından desteklenmiyor.'), { code:'UNSUPPORTED_PROVIDER', statusCode:400 });
  const connector = candidate.connector || {};
  const auth = connector.auth || {};
  if ((auth.type === 'username-password' || auth.type === 'office-managed') && !credential.password) {
    throw Object.assign(new Error('Bu bağlantı için Buyer Log kimlik bilgisi gerekiyor.'), { code:'AUTH_REQUIRED', statusCode:401 });
  }
  if (connector.kind === 'analysis-services') {
    if (auth.type !== 'windows' && auth.type !== 'unknown') throw Object.assign(new Error('Bu Analysis Services bağlantısının Excel/Office kimlik bilgisi Buyer Log tarafından çıkarılamaz. Windows Authentication kullanın veya bağlantıyı manuel tanımlayın.'), { code:'AUTH_REQUIRED', statusCode:401 });
    const found = await modelQuery.discoverTables({ server:connector.server, catalog:connector.database });
    return { ok:true, provider:found.provider || 'MSOLAP', elapsedMs:Number(found.elapsedMs)||0, tableCount:(found.tables || []).length };
  }
  const tested = await databaseConnector.testConnection(connector, { credentials:credential, timeoutSeconds:30 });
  return { ok:true, provider:tested.provider || connector.provider || connector.driver || connector.kind, elapsedMs:tested.elapsedMs || 0, tableCount:0 };
}

app.post('/api/data-management/database-discovery/excel', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), express.json({ limit:'32kb' }), async (req, res) => {
  try {
    const filePath = String(req.body && req.body.path || '');
    const proof = String(req.body && req.body.proof || '');
    if (!validWorkbookPathProof(filePath, proof)) return res.status(403).json({ ok:false, code:'WORKBOOK_SELECTION_NOT_VERIFIED', error:'Excel dosyası yalnız Buyer Log dosya seçicisinden seçilebilir.' });
    const parser=require('./lib/parser-process-client'),buffer=await parser.readFileBounded(filePath);
    const result = await parser.run('connection-discovery',{buffer,name:path.basename(filePath)});
    const current=userAccess.sessionProfile(req);
    if(!current||current.id!==req.currentUser.id||!userAccess.hasArea(current,'source')||!userAccess.hasPermission(current,'manageModelConnections'))throw Object.assign(new Error('Bağlantı keşfi yetkisi değişti. / Connection discovery permission changed.'),{code:'OFFICE_TOOL_FORBIDDEN',statusCode:403});
    req.currentUser=current;
    const id = `xdd_${crypto.randomBytes(16).toString('hex')}`;
    databaseDiscoverySessions.set(id, { createdAt:Date.now(), result });
    const candidates = (result.connections || []).map(excelConnectionDiscovery.publicCandidate);
    return res.set('Cache-Control','no-store').json({
      ok:true, discoveryId:id, workbookName:result.workbookName,
      count:candidates.length, supportedCount:candidates.filter(item => item.supported).length,
      connections:candidates, warnings:result.warnings || [], expiresInMs:DATABASE_DISCOVERY_TTL_MS,
    });
  } catch (err) { apiError(res, err, 'Excel database bağlantı metadata’sı okunamadı.'); }
});

app.post('/api/data-management/database-discovery/:id/test', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), express.json({ limit:'32kb' }), async (req, res) => {
  try {
    const entry = discoverySession(req.params.id), candidate = discoveryCandidate(entry, req.body && req.body.candidateId);
    const probe = await testDiscoveredDatabase(candidate, incomingDbCredential(candidate, req.body || {}));
    return res.set('Cache-Control','no-store').json({ ok:true, probe });
  } catch (err) {
    const status = Number(err && err.statusCode) || 502;
    return res.status(status).set('Cache-Control','no-store').json({ ok:false, code:err && err.code || 'DATABASE_TEST_FAILED', error:String(err && err.message || 'Database bağlantısı sınanamadı.') });
  }
});

app.post('/api/data-management/database-discovery/:id/add', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), express.json({ limit:'64kb' }), async (req, res) => {
  try {
    const entry = discoverySession(req.params.id), candidate = discoveryCandidate(entry, req.body && req.body.candidateId);
    const credential = incomingDbCredential(candidate, req.body || {});
    const probe = await testDiscoveredDatabase(candidate, credential); // direct DB test; Excel is not used here
    const store = loadModelConnections();
    const plan = dataManagementSourceWriter.planDiscoveredSourceCreate(store.items, {
      name:req.body && req.body.name || candidate.name,
      connector:candidate.connector,
      query:candidate.query && candidate.query.safe ? candidate.query.text : '',
      discovery:{ origin:'excel-workbook', workbookName:entry.result.workbookName, connectionName:candidate.name, importedAt:new Date().toISOString() },
    });
    if (!plan.ok) return res.status(plan.code === 'SOURCE_LIMIT' ? 409 : 400).json({ ok:false, code:plan.code, error:plan.message });
    const saved = replaceModelConnections(plan.items, null);
    try {
      if (credential.password) databaseCredentialStore.set(plan.sourceId, credential);
      else databaseCredentialStore.remove(plan.sourceId);
    } catch (credentialError) {
      // A password-based source without its local secret is not a valid completed
      // import. Roll back the just-created shared config rather than leave a
      // connection that can never run on this PC.
      if (credential.password) {
        try { replaceModelConnections(store.items, null); } catch (_) {}
        throw Object.assign(new Error('Database kimlik bilgisi bu bilgisayarda güvenli biçimde saklanamadı.'), { code:'CREDENTIAL_SAVE_FAILED', statusCode:500 });
      }
    }
    databaseDiscoverySessions.delete(req.params.id);
    userAccess.appendAudit(req.currentUser, 'DATABASE_SOURCE_IMPORT_EXCEL', plan.sourceId, {
      sourceName:req.body && req.body.name || candidate.name, workbookName:entry.result.workbookName,
      connectionName:candidate.name, connectorKind:candidate.connector && candidate.connector.kind || '',
    });
    publishSharedMasterChange('modelConnections', req);
    return res.status(201).set('Cache-Control','no-store').json({ ok:true, sourceId:plan.sourceId, revision:saved.revision, probe, warnings:plan.warnings || [] });
  } catch (err) {
    const status = Number(err && err.statusCode) || 500;
    return res.status(status).set('Cache-Control','no-store').json({ ok:false, code:err && err.code || 'DATABASE_SOURCE_IMPORT_FAILED', error:String(err && err.message || 'Database kaynağı eklenemedi.') });
  }
});

function savedDatabaseSource(sourceId) {
  const item = loadModelConnections().items.find(value => value && value.id === String(sourceId || ''));
  if (!item || item.role !== 'custom' || !item.connector) throw Object.assign(new Error('Database kaynağı bulunamadı.'), { code:'DATABASE_SOURCE_NOT_FOUND', statusCode:404 });
  return item;
}
function localDatabaseCredential(item, body = {}) {
  const stored = databaseCredentialStore.get(item.id);
  return {
    username:String(body.username != null ? body.username : stored.username || item.connector && item.connector.auth && item.connector.auth.username || '').trim().slice(0,300),
    password:String(body.password != null ? body.password : stored.password || ''),
  };
}
app.post('/api/database-sources/:id/test', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), express.json({ limit:'32kb' }), async (req, res) => {
  try {
    const item = savedDatabaseSource(req.params.id), credential = localDatabaseCredential(item, req.body || {});
    let probe;
    if (item.connector.kind === 'analysis-services') {
      const found = await modelQuery.discoverTables({ server:item.connector.server, catalog:item.connector.database });
      probe = { provider:found.provider || 'MSOLAP', elapsedMs:Number(found.elapsedMs)||0, tableCount:(found.tables || []).length };
    } else probe = await databaseConnector.testConnection(item.connector, { credentials:credential, timeoutSeconds:30 });
    return res.set('Cache-Control','no-store').json({ ok:true, probe, credential:databaseCredentialStore.publicStatus(item.id) });
  } catch (err) { return res.status(Number(err && err.statusCode)||502).set('Cache-Control','no-store').json({ ok:false, code:err && err.code || 'DATABASE_TEST_FAILED', error:String(err && err.message || 'Database bağlantısı sınanamadı.') }); }
});
app.post('/api/database-sources/:id/query', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), express.json({ limit:'256kb' }), async (req, res) => {
  try {
    const item = savedDatabaseSource(req.params.id), credential = localDatabaseCredential(item, req.body || {});
    const query = String(req.body && req.body.query != null ? req.body.query : item.query || '');
    let result;
    if (item.connector.kind === 'analysis-services') {
      result = await modelQuery.runModelRows({ server:item.connector.server, catalog:item.connector.database, query, generated:false, maxRows:Math.min(1000, Math.max(1, Number(req.body && req.body.maxRows)||20)), timeoutMs:120000 });
    } else result = await databaseConnector.runRows(item.connector, query, { credentials:credential, maxRows:Math.min(1000, Math.max(1, Number(req.body && req.body.maxRows)||20)), timeoutSeconds:120 });
    return res.set('Cache-Control','no-store').json({ ok:true, rows:result.rows || [], rowCount:Number(result.rowCount)||0, elapsedMs:Number(result.elapsedMs)||0, provider:result.provider || '', truncated:Boolean(result.truncated) });
  } catch (err) { return res.status(Number(err && err.statusCode)||502).set('Cache-Control','no-store').json({ ok:false, code:err && err.code || 'DATABASE_QUERY_FAILED', error:String(err && err.message || 'Database sorgusu çalıştırılamadı.') }); }
});

app.post('/api/data-management/source', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), express.json({ limit: '256kb' }), (req, res) => {
  try {
    const body = req.body || {};
    const store = loadModelConnections();
    const plan = dataManagementSourceWriter.planSourceCreate(store.items, {
      name: body.name, profileId: body.profileId,
      server: body.server, catalog: body.catalog,
      moduleIds: body.moduleIds,
    });
    if (!plan.ok) {
      const status = plan.code === 'SOURCE_LIMIT' ? 409 : 400;
      return res.status(status).json({ error: plan.message, code: plan.code });
    }
    const saved = replaceModelConnections(plan.items, null);
    userAccess.appendAudit(req.currentUser, 'DATA_MANAGEMENT_SOURCE_CREATE', plan.sourceId, { profileId: body.profileId, name: body.name });
    publishSharedMasterChange('modelConnections', req);
    res.status(201).json({ ok: true, sourceId: plan.sourceId, revision: saved.revision, warnings: plan.warnings });
  } catch (err) { apiError(res, err, 'Kaynak eklenemedi.'); }
});

app.patch('/api/data-management/source/:id', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), express.json({ limit: '512kb' }), (req, res) => {
  try {
    const body = req.body || {};
    const sourceId = String(req.params.id || '').trim();
    const store = loadModelConnections();

    // Eşzamanlılık kontrolü kaynak başınadır (P9 sözleşmesi).
    const expected = String(body.expectedSourceRevision || '').trim();
    if (expected) {
      const current = store.items.find(item => item && String(item.id) === sourceId);
      const actual = current ? dataManagementAdapter.configRevision(current) : '';
      if (actual && actual !== expected) {
        return res.status(409).json({ error: 'Bu kaynak siz bakarken başka bir pencerede değiştirildi.', code: 'SOURCE_CHANGED' });
      }
    }

    /* Tek uç, üç işlem — ama her biri AYRI plan fonksiyonu. Tek bir devasa
       "kaynağı güncelle" yazıcısı, hangi alanın neyi etkilediğini belirsizleştirir. */
    let plan = null;
    if (typeof body.enabled === 'boolean') {
      plan = dataManagementSourceWriter.planSourceEnabled(store.items, { sourceId, enabled: body.enabled });
    } else if (body.mappingEntry && typeof body.mappingEntry === 'object') {
      /* TEK alan. Bütün eşlemeyi geri göndermek, bayat bir görünümde başka
         bir alanın sessizce düşmesi demekti. */
      plan = dataManagementSourceWriter.planMappingEntry(store.items, {
        sourceId, header: body.mappingEntry.header, entry: body.mappingEntry.entry,
      });
    } else if (Array.isArray(body.mappingChanges)) {
      // Editörde hazırlanan değişiklikleri tek revizyon kontrolüyle atomik kaydet.
      // Tam eşleme gönderilmez; dokunulmayan alanlar silinmez.
      plan = dataManagementSourceWriter.planMappingChanges(store.items, {
        sourceId, changes: body.mappingChanges,
      });
    } else if (body.mapping && typeof body.mapping === 'object') {
      plan = dataManagementSourceWriter.planMappingWrite(store.items, { sourceId, mapping: body.mapping });
    } else if (typeof body.queryMode === 'string') {
      /* Sorgu modu AYRI bir plan fonksiyonuyla yazılır: "elle yazılan DAX'a
         geç" kararı, ad değiştirmekle aynı yolda gitmemeli — filtrelerin
         devre dışı kalması gibi bir sonucu var ve kendi uyarılarını taşır. */
      plan = dataManagementSourceWriter.planSourceQuery(store.items, {
        sourceId, mode: body.queryMode, query: body.query,
      });
    } else if (body.cpColumn && typeof body.cpColumn === 'object') {
      /* CP sütunları da TEK TEK yazılır. Tam listeyi göndermek, bayat bir
         görünümde başka bir pencerede eklenmiş sütunun sessizce düşmesi
         demekti — eşleme yazmasıyla aynı gerekçe. */
      plan = dataManagementSourceWriter.planCpColumn(store.items, {
        sourceId,
        op: body.cpColumn.op,
        id: body.cpColumn.id,
        label: body.cpColumn.label,
        labelEn: body.cpColumn.labelEn,
        labelTr: body.cpColumn.labelTr,
        group: body.cpColumn.group,
        dataType: body.cpColumn.dataType,
        entry: body.cpColumn.entry,
      });
    } else {
      plan = dataManagementSourceWriter.planSourceUpdate(store.items, {
        sourceId, name: body.name, server: body.server, catalog: body.catalog,
      });
    }
    if (!plan.ok) {
      const conflict = plan.code === 'ROLE_ALREADY_ACTIVE' || plan.code === 'CP_COLUMN_LABEL_TAKEN';
      const status = plan.code === 'SOURCE_NOT_FOUND' || plan.code === 'CP_COLUMN_NOT_FOUND' ? 404 : (conflict ? 409 : 400);
      return res.status(status).json({ error: plan.message, code: plan.code });
    }
    if (plan.code === 'NO_CHANGE') return res.json({ ok: true, changed: false, revision: store.revision, warnings: plan.warnings });

    const saved = replaceModelConnections(plan.items, null);
    userAccess.appendAudit(req.currentUser, 'DATA_MANAGEMENT_SOURCE_UPDATE', sourceId, {
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      mapping: body.mapping ? Object.keys(body.mapping).length : undefined,
      mappingChanges: Array.isArray(body.mappingChanges) ? body.mappingChanges.length : undefined,
    });
    publishSharedMasterChange('modelConnections', req);
    res.json({ ok: true, changed: true, revision: saved.revision, warnings: plan.warnings });
  } catch (err) { apiError(res, err, 'Kaynak güncellenemedi.'); }
});

/* KAYNAĞI SİL (§7).

   AYRI BİR UÇ. PATCH'e bir `deleted:true` alanı eklemek, "adı güncelle" ile
   "her şeyi yok et" isteklerini aynı yola sokardı; yanlış gövdeyle atılan bir
   PATCH geri alınamaz bir silme yapabilirdi. Fiil ayrı, yetki ayrı, denetim
   kaydı ayrı.

   Ne silindiği YANITLA DÖNER: arayüz "3 modül, 38 alan eşlemesi, 2 CP sütunu
   gitti" diyebilmeli. Sessiz bir 200, kullanıcının kaybını ancak bir sonraki
   yenilemede fark etmesi demekti. */
app.delete('/api/data-management/source/:id', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), express.json({ limit: '16kb' }), (req, res) => {
  try {
    const body = req.body || {};
    const sourceId = String(req.params.id || '').trim();
    const store = loadModelConnections();

    const expected = String(body.expectedSourceRevision || '').trim();
    if (expected) {
      const current = store.items.find(item => item && String(item.id) === sourceId);
      const actual = current ? dataManagementAdapter.configRevision(current) : '';
      if (actual && actual !== expected) {
        return res.status(409).json({
          error: 'Bu kaynak siz bakarken başka bir pencerede değiştirildi. Ekranı tazeleyip tekrar deneyin.',
          code: 'SOURCE_CHANGED',
        });
      }
    }

    const plan = dataManagementSourceWriter.planSourceDelete(store.items, {
      sourceId,
      // Ad teyidi istemciden gelir; gönderilmezse zorlanmaz (bkz. planSourceDelete).
      expectedName: Object.prototype.hasOwnProperty.call(body, 'expectedName') ? body.expectedName : null,
    });
    if (!plan.ok) {
      const status = plan.code === 'SOURCE_NOT_FOUND' ? 404 : (plan.code === 'SOURCE_REQUIRED' ? 409 : 400);
      return res.status(status).json({ error: plan.message, code: plan.code });
    }

    const saved = replaceModelConnections(plan.items, null);
    try { databaseCredentialStore.remove(sourceId); } catch (_) {}
    userAccess.appendAudit(req.currentUser, 'DATA_MANAGEMENT_SOURCE_DELETE', sourceId, plan.removed);
    publishSharedMasterChange('modelConnections', req);
    res.json({ ok: true, revision: saved.revision, removed: plan.removed, warnings: plan.warnings });
  } catch (err) { apiError(res, err, 'Kaynak silinemedi.'); }
});

/* ORTAK MODÜL FİLTRESİNİ KAYDET (P3 — yazma).

   YALNIZ ortak katmanı yazar. Kişisel Horizon user-preferences'ta yaşamaya ve
   sayfa rozetindeki düzenleyiciyle yönetilmeye devam eder; ikisini tek yazma
   yoluna sıkıştırmak "hangi katmanı düzenliyorum?" belirsizliğini yeni ekranda
   yeniden üretirdi.

   Paylaşım kararı (güncelle / ayır) İSTEMCİDEN AÇIKÇA gelir; sunucu varsayılan
   uydurmaz. Uyarılar yanıtla birlikte döner — sessizce kaydetmek, kullanıcının
   başka bir sayfanın verisi değişince durumu keşfetmesi demekti. */
// ---- Horizon şablonları ve Veri Yönetimi katman route'ları → server/routes/horizon-template-routes.js ----
require('./routes/horizon-template-routes')(app, {
  sourceWorkflowService,
  personalHorizonService,
  horizonTemplateService,
  addHorizonTemplate,
  apiError,
  dataManagementAdapter,
  dataManagementBindingWriter,
  dataManagementFilterWriter,
  deleteHorizonTemplate,
  express,
  loadHorizonTemplates,
  loadModelConnections,
  modelHorizon,
  modelSupportInfo,
  publishSharedMasterChange,
  replaceModelConnections,
  requestRevision,
  sourceUserId,
  userAccess,
  userPreferences,

});
// ---- Veri modeli bağlantıları route'ları (şema, sorgu, çalıştırma) → server/routes/model-connection-routes.js ----
require('./routes/model-connection-routes')(app, {
  MODEL_EXPORT_ROOT,
  refreshMerchMaster: () => kickMerchMasterRefresh('manual'),
  alignHorizonWithMapping,
  apiError,
  ensureConnectionMapping,
  express,
  fs,
  intakeLiveFields,
  intakeSafeSourceMessage,
  intakeStore,
  loadModelConnections,
  logRuntimeFailure,
  modelApiError,
  modelExportPath,
  modelFields,
  modelHorizon,
  modelQuery,
  modelRunInFlight,
  queryModelDistinctValues,
  recordModelConnectionRun,
  replaceModelConnections,
  resolveColumnTypes,
  userAccess,

});
// ---- LFL verisi route'ları → server/routes/lfl-routes.js ----
require('./routes/lfl-routes')(app, {
  adoptSavedRuntime,
  collectionLflCache: require('./lib/collection-lfl-reference').createReferenceCache({directory:path.join(LOCAL_DATA_ROOT,'collection-lfl-reference')}),
  computedCollectionReferenceSource:require('./lib/compute-collection-lfl-reference').createComputedCollectionReferenceSource({
    compute:serverCompute,guard:computeReadGuard,userAccess,calendar:()=>require('./lib/merch-calendar-store').publicProjection()}),
  apiError,
  attachModelImageIdentities,
  cacheForUser,
  effectiveOverridesForUser,
  ensureDataLoaded,
  initialDataLoadPromises,
  loadFromModels,
  modelImageIdentityOrders,
  runExcelTask,
  saveRuntimeModelSnapshot,
  sendDateSafeJson,
  sourceFilterReadiness,
  sourceFilterReadinessMessage,
  sourceUserId,
  userAccess,
  withFabricDimensions,

});
app.get('/api/health', (_req,res) => {
  res.set('Cache-Control','no-store').json({ok:true,app:'Buyer Log',appVersion:APP_VERSION});
});
app.get('/api/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  // The desktop launcher needs a version marker before either authentication layer.
  // When the optional outer password gate is enabled, do not expose local paths or
  // source metadata until that gate has been passed.
  if (auth.enabled && !auth.isAuthenticated(req)) {
    return res.json({ app: 'Buyer Log', appVersion: APP_VERSION, displayVersion: DISPLAY_VERSION, authRequired: true });
  }
  const id=sourceUserId(req),runtime=cacheForUser(id);
  res.json({ app: 'Buyer Log', appVersion: APP_VERSION, displayVersion: DISPLAY_VERSION, loadedAt: runtime.loadedAt, sources: runtime.sources, sourceFolder: sourceFolderForUser(id), userId:id, excelWorker: getExcelWorkerStats() });
});
// ---- Global Flow · Earth 3D sağlayıcı ayarları → server/routes/global-flow-earth-routes.js ----
require('./routes/global-flow-earth-routes')(app, { express, userAccess });
// ---- Görünüm ve filtre profilleri + kaynak klasör seçimi route'ları → server/routes/view-profile-routes.js ----
require('./routes/view-profile-routes')(app, {
  tableProfileService,
  addFilterProfile,
  addView,
  apiError,
  chooseFolderDialog,
  deleteFilterProfile,
  deleteView,
  loadFilterProfiles,
  loadViews,
  markUsedFilterProfile,
  markUsedView,
  requestRevision,
  resetUserCache,
  setFavoriteFilterProfile,
  setFavoriteView,
  setUserSourceFolder,
  sourceFolderForUser,
  sourceUserId,
  syncFxFromKurWorkbook,
  updateFilterProfile,
  updateView,
  userAccess,

});
// ---- Koleksiyon model dosyaları / TPs ----
const MODEL_FILES_INDEX = path.join(MODEL_FILES_ROOT, 'index.json');
function ensureModelFilesRoot(){ fs.mkdirSync(MODEL_FILES_ROOT,{recursive:true}); }
// 5 ayrı route her istekte bunu çağırıyor; boyut+mtime imzalı önbellek gereksiz
// diskten yeniden okuma/ayrıştırmayı önler. Çağıranlardan biri (yükleme rotası)
// döndürülen diziyi push() ile mutasyona uğratıp geri yazıyor, bu yüzden önbellek
// isabetinde KLON döndürülür — aksi halde push, henüz yazılmamışken önbelleği
// bozardı.
let modelFilesIndexCache = null;
function readModelFilesIndex(){
  ensureModelFilesRoot();
  let tag = null;
  try { const stat = fs.statSync(MODEL_FILES_INDEX); tag = `${stat.size}-${stat.mtimeMs}`; } catch (_) { tag = null; }
  if (tag && modelFilesIndexCache && modelFilesIndexCache.tag === tag) return JSON.parse(JSON.stringify(modelFilesIndexCache.value));
  for(const file of [MODEL_FILES_INDEX, MODEL_FILES_INDEX+'.bak']){
    if(!fs.existsSync(file)) continue;
    try{
      const data=JSON.parse(fs.readFileSync(file,'utf8'));
      if(Array.isArray(data)){ if(tag && file===MODEL_FILES_INDEX) modelFilesIndexCache={tag,value:data}; return data; }
    }
    catch(err){ logRuntimeFailure('modelFilesIndexRead', err); }
  }
  return [];
}
function writeModelFilesIndex(items){
  ensureModelFilesRoot();
  atomicWriteJson(MODEL_FILES_INDEX,items);
}
function safeModelFileKey(value){ return String(value||'').trim().replace(/[^A-Za-z0-9._-]/g,'_').slice(0,160); }
function publicModelFileMeta(item){
  return {id:item.id,modelKey:item.modelKey,modelLabel:item.modelLabel||'',filename:item.filename,mimeType:item.mimeType||'application/octet-stream',size:item.size||0,createdAt:item.createdAt,plmSource:item.plmSource||'',plmLanguage:item.plmLanguage||'',plmId:item.plmId||'',downloadUrl:`/api/model-files/${encodeURIComponent(item.id)}`};
}
function modelStoredFileExists(item){
  try { return Boolean(item && item.storedName && fs.existsSync(resolveStoredFile(MODEL_FILES_ROOT,item.storedName))); }
  catch (_) { return false; }
}
function purgeModelFilesByKeys(rawKeys){
  const keys=new Set((Array.isArray(rawKeys)?rawKeys:[]).map(safeModelFileKey).filter(Boolean));
  if(!keys.size) return {deletedFiles:0,deletedBytes:0,modelKeys:[]};
  const index=readModelFilesIndex();
  const targets=index.filter(item=>keys.has(item.modelKey));
  let deletedBytes=0;
  const failures=[];
  for(const item of targets){
    try{
      const full=resolveStoredFile(MODEL_FILES_ROOT,item.storedName);
      if(fs.existsSync(full)) fs.unlinkSync(full);
      if(fs.existsSync(full)) throw new Error('Dosya fiziksel depodan kaldırılamadı.');
      deletedBytes+=Number(item.size)||0;
    }catch(err){ failures.push(`${item.filename||item.id}: ${err.message}`); }
  }
  if(failures.length){
    const err=new Error(`Bazı model dosyaları bilgisayardan silinemedi: ${failures.join(' · ')}`);
    err.statusCode=500; throw err;
  }
  writeModelFilesIndex(index.filter(item=>!keys.has(item.modelKey)));
  return {deletedFiles:targets.length,deletedBytes,modelKeys:[...keys]};
}
app.get('/api/model-files',userAccess.requireAnyArea('source', 'koleksiyon'),(req,res)=>{
  try{
    const raw=req.query.modelKey;
    const keys=new Set((Array.isArray(raw)?raw:[raw]).filter(Boolean).map(safeModelFileKey));
    const plmIds=[...keys].map(technicalSheetOwnership.plmIdFromCanonicalTechnicalSheetKey).filter(Boolean);
    const index=readModelFilesIndex();
    const ownership=technicalSheetOwnership.resolveTechnicalSheetOwnership(index,plmIds,{fileExists:modelStoredFileExists});
    if(ownership.migrated.length)writeModelFilesIndex(index);
    const files=index.filter(item=>{
      if(keys.size&&!keys.has(item.modelKey))return false;
      if(item.plmSource!=='technical-sheet')return true;
      const plmId=normalizePlmId(item.plmId),status=ownership.statusByPlmId[plmId];
      return Boolean(status&&status.status==='ready'&&item.modelKey===technicalSheetOwnership.canonicalTechnicalSheetKey(plmId)&&modelStoredFileExists(item));
    }).sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt))).map(publicModelFileMeta);
    res.json({files});
  }catch(err){apiError(res,err,'Model dosyaları okunamadı.');}
});
app.post('/api/model-files/purge',userAccess.requireArea('source'),(req,res)=>{
  try{
    const result=purgeModelFilesByKeys(req.body&&req.body.modelKeys);
    res.json({ok:true,...result,deletedFromStorage:true});
  }catch(err){apiError(res,err,'Model dosyaları kalıcı depodan temizlenemedi.');}
});
app.post('/api/model-files',userAccess.requireArea('source'),(req,res)=>{
  try{
    const body=req.body||{}, file=body.file||{};
    const modelKey=safeModelFileKey(body.modelKey), modelLabel=String(body.modelLabel||'').trim().slice(0,300);
    if(!modelKey) return res.status(400).json({error:'Model anahtarı zorunlu.'});
    if(!file.filename||!file.base64) return res.status(400).json({error:'Dosya adı ve içeriği zorunlu.'});
    const buffer=Buffer.from(String(file.base64),'base64');
    if(!buffer.length) return res.status(400).json({error:'Dosya içeriği boş.'});
    if(buffer.length>50*1024*1024) return res.status(413).json({error:'Tek bir model dosyası 50 MB’ı aşamaz.'});
    ensureModelFilesRoot();
    const id=`mf_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const filename=safeMailFilename(file.filename,'model-file');
    const storedName=`${id}_${filename}`;
    fs.writeFileSync(resolveStoredFile(MODEL_FILES_ROOT,storedName),buffer);
    const index=readModelFilesIndex();
    const item={id,modelKey,modelLabel,filename,storedName,mimeType:String(file.mimeType||'application/octet-stream').replace(/[\r\n]/g,''),size:buffer.length,lastModified:Number(file.lastModified)||null,createdAt:new Date().toISOString()};
    index.push(item); writeModelFilesIndex(index);
    res.json({ok:true,file:publicModelFileMeta(item)});
  }catch(err){apiError(res,err,'Model dosyası yüklenemedi.');}
});
app.get('/api/model-files/:id',userAccess.requireAnyArea('source', 'koleksiyon'),(req,res)=>{
  try{
    const id=String(req.params.id||'').replace(/[^A-Za-z0-9_-]/g,'');
    const item=readModelFilesIndex().find(x=>x.id===id);
    if(!item) return res.status(404).json({error:'Model dosyası bulunamadı.'});
    const full=resolveStoredFile(MODEL_FILES_ROOT,item.storedName);
    if(!fs.existsSync(full)) return res.status(404).json({error:'Model dosyasının içeriği bulunamadı.'});
    res.download(full,item.filename);
  }catch(err){apiError(res,err,'Model dosyası indirilemedi.');}
});
app.delete('/api/model-files/:id',userAccess.requireArea('source'),(req,res)=>{
  try{
    const id=String(req.params.id||'').replace(/[^A-Za-z0-9_-]/g,'');
    const index=readModelFilesIndex(), item=index.find(x=>x.id===id);
    if(!item) return res.status(404).json({error:'Model dosyası bulunamadı.'});
    const full=resolveStoredFile(MODEL_FILES_ROOT,item.storedName);
    try{ fs.unlinkSync(full); }
    catch(err){ if(err && err.code!=='ENOENT') throw err; }
    // Fiziksel dosya silinmeden indeks kaydını kaldırma. Böylece kullanıcının
    // "sil" işlemi hem listeden hem kalıcı Buyer Log belleğinden kesin olarak siler.
    if(fs.existsSync(full)) throw new Error('Dosya kalıcı bellekten kaldırılamadı.');
    writeModelFilesIndex(index.filter(x=>x.id!==id));
    res.json({ok:true,deletedFromStorage:true});
  }catch(err){apiError(res,err,'Model dosyası silinemedi.');}
});

// ---- Koleksiyon görselleri ve görsel kayıt ayarları route'ları → server/routes/collection-image-routes.js ----
require('./routes/collection-image-routes')(app, {
  apiError,
  assertModelImageMutable,
  collectionImageOptimizationStatus,
  express,
  getModelImageSettings,
  loadOverrides,
  modelImageRegistry,
  saveCollectionImage,
  flushCollectionImageIndex,
  userAccess,

});
/* ===================================================================
   PAYLAŞILAN GÖRSEL DAĞITIMI — durum ve elle tetikleme.

   Çekme/yayma normalde arka planda ve BLOKE ETMEDEN çalışır; bu uçlar
   yalnız durumu göstermek ve kullanıcı istediğinde bir turu öne çekmek
   içindir. Görsellerin ÇİZİMİ hiçbir zaman bu uçlara bağlı değildir. */
app.get('/api/model-images/shared/status', userAccess.requireArea('koleksiyon'), async (_req, res) => {
  try {
    const status = modelImageDistribution.status();
    res.set('Cache-Control', 'no-store').json({ ok: true, available: await sharedModelImageStore.available(), ...status });
  } catch (err) { apiError(res, err, 'Paylaşılan görsel durumu okunamadı.'); }
});
app.post('/api/model-images/shared/sync', userAccess.requireArea('koleksiyon'), express.json({ limit: '32kb' }), async (req, res) => {
  try {
    assertModelImageMutable();
    const result = await syncAuthorizedCollectionImages(req.currentUser.id);
    res.set('Cache-Control','no-store').json({ ok:true, scope:'koleksiyon', ...result });
  } catch (err) { apiError(res, err, 'Koleksiyon görselleri eşitlenemedi.'); }
});

/* ON-DEMAND SHARED IMAGE HYDRATION. No PLM/ASAS call is allowed here.
   Visible/current-view identities are deduped, resolved, looked up in the
   shared index and only matching pack slices are copied into the local image
   cache. Shared miss is a normal result, not an authentication trigger. */
app.post('/api/model-images/shared/hydrate', userAccess.requireArea('koleksiyon'), express.json({ limit: '64kb' }), async (req, res) => {
  try {
    assertModelImageMutable();
    await refreshCollectionPermissionScope();
    const ownerId = String(req.body && req.body.ownerId || '').trim();
    if (!ownerId) return res.status(400).json({ error:'Koleksiyon sahibi zorunludur.', code:'COLLECTION_OWNER_REQUIRED' });
    if (!userAccess.collectionAccessLevel(req.currentUser, ownerId)) {
      return res.status(403).json({ error:'Bu Koleksiyon görsellerine erişim yetkiniz bulunmuyor.', code:'COLLECTION_ACCESS_DENIED' });
    }
    await collectionReplication.syncOwner(req.currentUser.id, ownerId).catch(error => logRuntimeFailure('collectionReplicaDownload', error));
    const result = await syncCollectionWorkspaceImagesForUser(req.currentUser.id, ownerId);
    res.set('Cache-Control','no-store').json({ ok:true, scope:'koleksiyon', ...result });
  } catch (err) { apiError(res, err, 'Koleksiyon görselleri yerel önbelleğe alınamadı.'); }
});
app.put('/api/model-images/settings', userAccess.requireArea('source'), express.json({ limit:'32kb' }), (req, res) => {
  try {
    const raw=req.body&&req.body.maxKb;
    if(!Number.isFinite(Number(raw))||Number(raw)<1||Number(raw)>1024)return res.status(400).json({error:'Görsel boyut limiti 1-1024 KB arasında olmalıdır.',code:'VALIDATION_ERROR'});
    const settings=saveModelImageSettings({maxKb:raw});
    userAccess.appendAudit(req.currentUser,'MODEL_IMAGE_LIMIT_UPDATE','model-images',{maxKb:settings.maxKb});
    res.json({ok:true,...settings,...collectionImageOptimizationStatus(50)});
  } catch (err) { apiError(res, err, 'Görsel boyut limiti kaydedilemedi.'); }
});
/* YERİNDE DEĞİŞTİRME EMEKLİ. Görsel yanıtları "immutable" önbelleklenir ve
   tek görsel = tek URL (/api/collection-images/<ref>) kuralıyla adres ref'ten
   türetilir. Aynı ref altında baytları değiştirmek, görseli daha önce açmış
   her tarayıcıda eski kopyanın süresiz görünmesine yol açardı. İstemci
   tarafı optimizasyon zaten kaldırıldı; bu uç artık içerik yazmaz. Yeni
   içerik her zaman yeni ref'le (POST /api/collection-images, /api/cp-images
   veya PLM alımı) kaydedilir. */
app.put('/api/model-images/:id/optimize', userAccess.requireAnyArea('source','koleksiyon','cp','orders'), (_req, res) => {
  res.status(410).json({
    error: 'Model görseli yerinde değiştirilemez; yeni görsel yeni kayıt olarak yüklenmelidir.',
    code: 'MODEL_IMAGE_IN_PLACE_REPLACE_RETIRED',
  });
});
app.post('/api/model-images/optimization/complete', userAccess.requireAnyArea('source','koleksiyon','cp','orders'), (_req, res) => {
  try { res.json({ok:true,...completeCollectionImageOptimization()}); }
  catch (err) { apiError(res, err, 'Model görseli optimizasyonu tamamlanamadı.'); }
});
app.get('/api/collection-images/:id', userAccess.requireAnyArea('source','koleksiyon','cp','orders','backlog','lfl','overview','priceanalysis','opencosting','shipping'), (req, res) => {
  try {
    const found = getCollectionImage(req.params.id);
    if (!found) return res.status(404).json({ error: 'Koleksiyon görseli bulunamadı.' });
    // A recipient's locally cached Collection image must not be accessible to
    // other accounts just because they can read generic CP/Orders images.
    const sharedOwner = require('./lib/collection-image-authority').assertAccess(userAccess,req.currentUser,found);
    res.setHeader('Content-Type', found.item.mimeType || 'application/octet-stream');
    res.setHeader('Content-Length', String(fs.statSync(found.full).size));
    res.setHeader('Cache-Control', sharedOwner ? 'private, no-store' : 'private, max-age=31536000, immutable');
    /* /api katmanı her yanıta Pragma: no-cache + Expires: 0 ekler. Chromium
       yanıttaki Pragma: no-cache'i Cache-Control: no-cache gibi yorumlar:
       immutable YOK SAYILIR ve her görsel her render'da sunucuya yeniden
       doğrulatılır. Görseller bu yüzden geç geliyor, sayfa değişince
       kaybolup bir süre sonra geri geliyordu. Görsel kimliği değişmez. */
    res.removeHeader('Pragma');
    res.removeHeader('Expires');
    res.sendFile(found.full);
  } catch (err) { apiError(res, err, 'Koleksiyon görseli okunamadı.'); }
});
/* v10.90 — TÜM GÖRSELLERİ SİL ARTIK TAM SIFIRLAMADIR.
   Eskiden bu uç yalnız BİRİNCİ katmanı (fiziksel dosyalar + index) siliyordu.
   Görsel sahipliği ise üç yerde yaşıyor:
     1) kalıcı varlık deposu (collection-images)
     2) genel model görseli kaydı (overrides.imagemap)  ← CP/Orders/Koleksiyon
        hepsi görseli buradan çözer
     3) Koleksiyon satırlarının kendi img/imgRef alanları
   2 ve 3 kalınca "kayıt görsel var diyor → dosya yok → 404 → kırık <img>"
   durumu oluşuyordu. Aşamalar sırayla yürür, her aşama adıyla raporlanır ve
   sonunda sayımla DOĞRULANIR; doğrulama geçmezse başarı DÖNMEZ. Yeniden
   çalıştırmak güvenlidir (idempotent). maxKb gibi görsel AYARLARI ayrı
   dosyadadır ve korunur. */
app.delete('/api/model-images/all', userAccess.requireArea('source'), userAccess.requirePermission('manageModelConnections'), async (req, res) => {
  if (modelImageResetInProgress) {
    return res.status(409).json({ error:'Model görseli sıfırlama işlemi zaten sürüyor.', code:'MODEL_IMAGE_RESET_BUSY', stage:'lock' });
  }
  if (modelImageImportLocks.size) {
    return res.status(409).json({ error:'Model görseli içe aktarma işlemi sürerken sıfırlama yapılamaz.', code:'MODEL_IMAGE_IMPORT_BUSY', stage:'lock' });
  }
  modelImageResetInProgress = true;
  let stage = 'assets';
  try {
    // Ertelenmiş görsel indeksi önce kalıcılaşır; uçuşta yazma varken
    // sıfırlama .bak'ı eski içerikle yeniden oluşturabilirdi.
    await flushCollectionImageIndex();
    const assets = deleteAllCollectionImages();
    stage = 'registry';
    const registry = clearAllModelImageLinks();
    // Sahiplik kaydı silinen depoya aitti; kalırsa sıfırlamadan sonra
    // hiçbir dosyaya karşılık gelmeyen "otomatik" kayıtlar kalırdı.
    plmImageOwnership.saveOwnership(plmImageOwnership.emptyStore());
    stage = 'collection-rows';
    const collection = collectionWorkspaces.clearAllRowImages();
    // Sayfa projeksiyonu önbelleği CP/Orders satırlarını _imageRef/_imageUrl
    // GÖMÜLÜ hâlde diskte tutar. Düşürülmezse yeniden başlatmadan sonra
    // silinmiş referanslar önbellekten geri gelir ve kırık görsel yeniden çıkar.
    stage = 'page-cache';
    const pageCacheUsers = pageProjectionCache.invalidateAll();
    stage = 'verify';
    const remainingRows = collectionWorkspaces.countRowImages();
    const verify = {
      storedImages: assets.remainingIndexed,
      storedFiles: assets.remainingFiles,
      registryRefs: Object.keys(loadOverrides().imagemap || {}).length,
      collectionImageRefs: remainingRows.refs,
    };
    if (verify.storedImages || verify.storedFiles || verify.registryRefs || verify.collectionImageRefs) {
      const error = new Error('Model görseli sıfırlaması doğrulanamadı; bazı görsel kayıtları hâlâ duruyor.');
      error.statusCode = 500; error.code = 'MODEL_IMAGE_RESET_INCOMPLETE'; error.stage = 'verify'; error.verify = verify;
      throw error;
    }
    const result = {
      deleted: assets.deleted, requested: assets.requested, orphansRemoved: assets.orphansRemoved,
      registryCleared: registry.cleared, ordersRevision: registry.revision,
      collectionWorkspacesCleared: collection.workspaces, collectionRowsCleared: collection.rows, collectionRefsCleared: collection.refs,
      pageCacheUsersInvalidated: pageCacheUsers,
      verify,
    };
    userAccess.appendAudit(req.currentUser,'MODEL_IMAGES_DELETE_ALL','model-images',result);
    res.json({ ok:true, ...result });
  } catch (err) {
    const failedStage = err && err.stage || stage;
    try { userAccess.appendAudit(req.currentUser,'MODEL_IMAGES_DELETE_ALL_FAILED','model-images',{ stage: failedStage, error: err && err.message }); } catch (_) {}
    const status = (err && err.statusCode) || 500;
    if (status >= 500) logRuntimeFailure('modelImageReset', err);
    // Başarı ASLA taklit edilmez: hangi aşamada durulduğu istemciye söylenir,
    // sistem kurtarılabilir kalır ve komut yeniden çalıştırılabilir.
    res.status(status).json({ error: (err && err.message) || 'Tüm model görselleri silinemedi.', code: (err && err.code) || 'MODEL_IMAGE_RESET_FAILED', stage: failedStage, verify: (err && err.verify) || null });
  } finally {
    modelImageResetInProgress = false;
  }
});
app.delete('/api/collection-images/:id', userAccess.requireArea('koleksiyon'), (req, res) => {
  try { const found=getCollectionImage(req.params.id);require('./lib/collection-image-authority').assertAccess(userAccess,req.currentUser,found,{write:true});assertCollectionImageDeleteAllowed(req.currentUser,found);res.json({ ok: true, deleted: deleteCollectionImage(req.params.id) }); }
  catch (err) { apiError(res, err, 'Koleksiyon görseli silinemedi.'); }
});

// ---- CP görselleri route'ları → server/routes/cp-image-routes.js ----
require('./routes/cp-image-routes')(app, {
  apiError,
  assertCollectionImageDeleteAllowed,
  assertModelImageMutable,
  deleteCollectionImage,
  fs,
  getCollectionImage,
  saveCollectionImage,
  flushCollectionImageIndex,
  userAccess,

});
// ---- Fiyatlama e-posta taslakları (.eml) ----
// Model dosyaları kalıcı MODEL_FILES_ROOT altında saklanır. E-posta taslakları ise
// kalıcı veri değildir: varsayılan e-posta istemcisi açılışında hata olursa kullanıcı
// aynı taslağı yeniden açabilsin diye yalnız sınırlı bir retry penceresi boyunca
// işletim sisteminin geçici klasöründe tutulur; süre bitince otomatik temizlenir.
const EMAIL_DRAFT_DIR = EMAIL_DRAFT_ROOT;
const LEGACY_EMAIL_DRAFT_DIR = path.join(__dirname, 'data', 'email-drafts');
function removeDirectoryContents(dir){
  try{
    if(!fs.existsSync(dir)) return;
    fs.readdirSync(dir).forEach(name=>{
      const full=path.join(dir,name);
      try{ fs.rmSync(full,{recursive:true,force:true}); }catch(_){}
    });
    try{ fs.rmdirSync(dir); }catch(_){}
  }catch(_){}
}
// Önceki sürümlerin diskte bırakmış olabileceği taslak ve ayrı ek kopyalarını
// sunucu başlarken temizle.
removeDirectoryContents(EMAIL_DRAFT_DIR);
removeDirectoryContents(LEGACY_EMAIL_DRAFT_DIR);
function ensureEmailDraftDir(){ fs.mkdirSync(EMAIL_DRAFT_DIR,{recursive:true}); }
function deleteTransientDraft(fullPath, attempt=0){
  try{ fs.unlinkSync(fullPath); return; }
  catch(err){
    if(err && err.code==='ENOENT') return;
    // E-posta istemcisi dosyayı birkaç saniye kilitli tutabilir. Kalıcı saklama yapmadan,
    // kilit kalkana kadar kısa süreli yeniden dene.
    if(attempt<15) setTimeout(()=>deleteTransientDraft(fullPath,attempt+1),2000).unref();
    else logRuntimeFailure('emailDraftCleanup',err);
  }
}
const EMAIL_DRAFT_REOPEN_TTL_MS = 30 * 60 * 1000;
const EMAIL_DRAFT_REOPEN_MAX = 80;
const emailDraftReopenRegistry = new Map();
function expireTransientDraft(draftId){
  const id=String(draftId||'');const item=emailDraftReopenRegistry.get(id);
  if(!item)return false;
  emailDraftReopenRegistry.delete(id);
  if(item.timer)clearTimeout(item.timer);
  deleteTransientDraft(item.fullPath);
  return true;
}
function scheduleTransientDraftCleanup(draftId){
  const id=String(draftId||'');const item=emailDraftReopenRegistry.get(id);if(!item)return;
  if(item.timer)clearTimeout(item.timer);
  const wait=Math.max(1000,Number(item.expiresAt||0)-Date.now()+250);
  item.timer=setTimeout(()=>expireTransientDraft(id),wait);
  item.timer.unref?.();
}
function pruneTransientDrafts(){
  const now=Date.now();
  for(const [id,item] of emailDraftReopenRegistry){
    if(Number(item?.expiresAt||0)<=now||!item?.fullPath||!fs.existsSync(item.fullPath))expireTransientDraft(id);
  }
  if(emailDraftReopenRegistry.size<EMAIL_DRAFT_REOPEN_MAX)return;
  const excess=emailDraftReopenRegistry.size-EMAIL_DRAFT_REOPEN_MAX+1;
  [...emailDraftReopenRegistry.entries()].sort((a,b)=>Number(a[1]?.createdAt||0)-Number(b[1]?.createdAt||0)).slice(0,excess).forEach(([id])=>expireTransientDraft(id));
}
function registerTransientDraft(fullPath,filename,ownerId){
  const owner=String(ownerId||'').trim();
  if(!owner)throw Object.assign(new Error('Taslak sahibi gerekli. / Draft owner required.'),{code:'USER_LOGIN_REQUIRED',statusCode:401});
  pruneTransientDrafts();
  const draftId=crypto.randomBytes(16).toString('hex'),createdAt=Date.now(),expiresAt=createdAt+EMAIL_DRAFT_REOPEN_TTL_MS;
  emailDraftReopenRegistry.set(draftId,{draftId,ownerId:owner,fullPath,filename:String(filename||''),createdAt,expiresAt,timer:null});
  scheduleTransientDraftCleanup(draftId);
  return {draftId,reopenUntil:new Date(expiresAt).toISOString()};
}
function touchTransientDraft(draftId){
  const item=emailDraftReopenRegistry.get(String(draftId||''));if(!item)return null;
  item.expiresAt=Date.now()+EMAIL_DRAFT_REOPEN_TTL_MS;
  scheduleTransientDraftCleanup(item.draftId);
  return {draftId:item.draftId,reopenUntil:new Date(item.expiresAt).toISOString()};
}
function mimeBase64(value) {
  const raw = Buffer.isBuffer(value) ? value.toString('base64') : Buffer.from(String(value || ''), 'utf8').toString('base64');
  return raw.replace(/.{1,76}/g, '$&\r\n').trim();
}
function mimeHeader(value) { return `=?UTF-8?B?${Buffer.from(String(value || ''), 'utf8').toString('base64')}?=`; }
function safeMailFilename(value, fallback) {
  const name = path.basename(String(value || fallback || 'file')).replace(/[\r\n"\\/:*?<>|]/g, '_').trim();
  return name || fallback || 'file';
}
const PRICING_ATTACHMENT_LIMIT_BYTES = Math.floor(9.5 * 1024 * 1024);
function pricingMailAttachments(payload) {
  const list = [];
  if (payload && payload.attachment && payload.attachment.base64) list.push(payload.attachment);
  if (Array.isArray(payload && payload.attachments)) {
    payload.attachments.forEach(item => { if (item && item.base64) list.push(item); });
  }
  return list;
}
function base64DecodedSize(value) {
  const text = String(value || '').replace(/\s+/g, '');
  if (!text) return 0;
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(text.length * 3 / 4) - pad);
}
function buildPricingEml(payload) {
  const mixed = `mixed_${crypto.randomBytes(12).toString('hex')}`;
  const related = `related_${crypto.randomBytes(12).toString('hex')}`;
  const alt = `alt_${crypto.randomBytes(12).toString('hex')}`;
  const to = String(payload.to || '').replace(/[\r\n]/g, '').trim();
  // Agent taslakları CC de taşır (ör. üretim ülkesine göre merchandiser ekibi).
  const cc = String(payload.cc || '').replace(/[\r\n]/g, '').trim();
  const subject = String(payload.subject || 'Quotation Request').replace(/[\r\n]/g, ' ').trim();
  const text = String(payload.text || '');
  const html = String(payload.html || '');
  const attachments = pricingMailAttachments(payload);
  const inlineImages = Array.isArray(payload.inlineImages) ? payload.inlineImages : [];
  const lines = [
    'X-Unsent: 1',
    // Alıcısız taslak (ör. e-posta grubu tanımsız üretici): boş To başlığı yazılmaz.
    ...(to ? [`To: ${to}`] : []),
    ...(cc ? [`Cc: ${cc}`] : []),
    `Subject: ${mimeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    '',
    `--${mixed}`,
    `Content-Type: multipart/related; boundary="${related}"`,
    '',
    `--${related}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    '',
    `--${alt}`,
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    mimeBase64(text),
    `--${alt}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    mimeBase64(html),
    `--${alt}--`,
  ];
  inlineImages.forEach((img, i) => {
    const filename = safeMailFilename(img.filename, `Pricing_Preview_${i + 1}.jpg`);
    const mimeType = /^image\//i.test(String(img.mimeType || '')) ? img.mimeType : 'image/jpeg';
    const cid = String(img.cid || `pricing-preview-${i + 1}@buyerlog`).replace(/[<>\r\n]/g, '');
    lines.push(
      `--${related}`,
      `Content-Type: ${mimeType}; name="${filename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-ID: <${cid}>`,
      `Content-Disposition: inline; filename="${filename}"`,
      '',
      mimeBase64(Buffer.from(String(img.base64 || ''), 'base64'))
    );
  });
  lines.push(`--${related}--`);
  attachments.forEach((attachment, i) => {
    const filename = safeMailFilename(attachment.filename, i === 0 ? 'Quotation_Request.xlsx' : `Model_File_${i}`);
    const mimeType = String(attachment.mimeType || 'application/octet-stream').replace(/[\r\n]/g, '');
    lines.push(
      `--${mixed}`,
      `Content-Type: ${mimeType}; name="${filename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${filename}"`,
      '',
      mimeBase64(Buffer.from(String(attachment.base64), 'base64'))
    );
  });
  lines.push(`--${mixed}--`, '');
  return lines.join('\r\n');
}
// .eml taslağını işletim sisteminin varsayılan e-posta uygulamasında açar (Windows:
// platformun varsayılan e-posta uygulaması). Açılamazsa false
// döner; UI bu durumda .eml dosyasını indirme bağlantısı olarak sunar.
function openEmailDraft(fullPath) {
  return platform.openPathExternally(fullPath);
}
app.post('/api/email-drafts/pricing', (req, res) => {
  let fullPath='',draftId='';
  try {
    const body = req.body || {};
    if (!body.subject) return res.status(400).json({ error: 'E-posta konusu zorunlu.' });
    const attachments = pricingMailAttachments(body);
    const attachmentBytes = attachments.reduce((sum, item) => sum + base64DecodedSize(item.base64), 0);
    if (attachmentBytes > PRICING_ATTACHMENT_LIMIT_BYTES) {
      return res.status(413).json({ error: 'E-posta eklerinin toplamı 9,5 MB’ı aşmamalıdır.' });
    }
    const id = `${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
    const prefix = String(body.kind || 'Pricing').replace(/[^A-Za-z0-9_-]/g, '') || 'Pricing';
    const filename = `${prefix}_Draft_${id}.eml`;
    const emlText=buildPricingEml(body);
    ensureEmailDraftDir();
    fullPath = path.join(EMAIL_DRAFT_DIR, filename);
    fs.writeFileSync(fullPath, emlText, 'utf8');
    const draftRef=registerTransientDraft(fullPath,filename,req.currentUser&&req.currentUser.id);draftId=draftRef.draftId;
    const opened = openEmailDraft(fullPath);
    if(opened){
      return res.json({ok:true,filename,opened:true,transient:true,attachmentBytes,...draftRef});
    }
    // Varsayılan istemci açılamadıysa kullanıcı yine .eml dosyasını indirebilir.
    // Aynı geçici dosya retry penceresi boyunca korunur; böylece e-posta istemcisi hazır
    // olduğunda sonuç ekranından veya Quotations'tan yeniden açma denenebilir.
    return res.json({ok:true,filename,opened:false,transient:true,emlBase64:Buffer.from(emlText,'utf8').toString('base64'),attachmentBytes,...draftRef});
  } catch (err) {
    if(draftId)expireTransientDraft(draftId);else if(fullPath)deleteTransientDraft(fullPath);
    apiError(res, err, 'E-posta taslağı oluşturulamadı.');
  }
});
// E-posta istemcisi ilk açılışta hata verirse aynı, henüz süresi dolmamış .eml taslağını
// tekrar işletim sistemi e-posta istemcisine gönder. Taslak kimliği rastgele ve
// yalnız bu çalışan Buyer Log sürecinin RAM'indeki kayıtla eşleşir.
app.post('/api/email-drafts/pricing/reopen', (req, res) => {
  try{
    const draftId=String(req.body&&req.body.draftId||'').trim();
    if(!/^[a-f0-9]{32}$/.test(draftId))return res.status(400).json({error:'Geçersiz taslak referansı.'});
    const item=emailDraftReopenRegistry.get(draftId);
    const unavailable=()=>res.status(410).json({error:'Taslak yeniden açma süresi doldu. Send to Pricing ile yeni bir taslak hazırlayın.',errorEn:'Draft reopening is unavailable. Use Send to Pricing to prepare a new draft.'});
    // A random reference is not authority. Check its selected owner before any
    // file read, OS opening, expiry extension or cleanup caused by this request.
    if(!item||!item.ownerId||item.ownerId!==String(req.currentUser&&req.currentUser.id||''))return unavailable();
    pruneTransientDrafts();
    if(!emailDraftReopenRegistry.has(draftId)||!item.fullPath||!fs.existsSync(item.fullPath)){expireTransientDraft(draftId);return unavailable();}
    const opened=openEmailDraft(item.fullPath);
    const refreshed=touchTransientDraft(draftId)||{draftId,reopenUntil:new Date(item.expiresAt).toISOString()};
    const payload={ok:true,opened:Boolean(opened),filename:item.filename,transient:true,...refreshed};
    if(!opened)payload.emlBase64=fs.readFileSync(item.fullPath).toString('base64');
    return res.json(payload);
  }catch(err){apiError(res,err,'Taslak e-posta yeniden açılamadı.');}
});

// Eski sürüm bağlantılarının kalıcı taslak deposuna dönüşmesini engelle.
app.get('/api/email-drafts/:filename', (_req, res) => {
  res.status(410).json({ error: 'Taslaklar kalıcı olarak saklanmaz. Yeni bir taslak oluşturun.' });
});

// ---- Dünya saatleri resmi tatil sağlayıcıları ----
require('./routes/holiday-routes')(app, {
  apiError,
  express,
  holidayService,
  loadOverrides,
  publishSharedMasterChange,
  replaceProductionCalendar,
  requestRevision,
  userAccess,
});

// ---- CP Yol görünümü: T&A şablonu + ekip ortak kilometre taşları ----
require('./routes/cp-road-routes')(app, {
  apiError,
  canViewOrderCode: (profile, code) => !profile ? false : userAccess.hasPermission(profile, 'manageAllOrders') || userAccess.authoritativeOrderRows(code).some(order => userAccess.canEditOrder(profile, order)),
  express,
  lineKeyOf: parseLib.orderLineKey,
  liveEvents,
  loadOverrides,
  noteActorOf,
  patchCpMilestones,
  publishSharedMasterChange,
  rejectUnauthorizedOrders,
  replaceCpRoadTemplate,
  requestClientId,
  requestRevision,
  userAccess,
});

// ---- Ön Maliyet, Aylık Döviz Kurları ve Nakliye Kıyaslaması route'ları → server/routes/costing-fx-shipping-routes.js ----
require('./routes/costing-fx-shipping-routes')(app, {
  getFolderFxSyncStatus: () => folderFxSyncStatus,
  getSourceKurPreview: value => {
    const id=sourceUserId(value);
    return runExcelTask('previewFxWorkbookFromDirectories',{directories:[sourceFolderForUser(id),...(id==='moderator'?[path.join(__dirname,'..')]:[])].filter(Boolean)},{timeoutMs:5000,serializationKey:'shared-fx'});
  },
  syncFxFromKurWorkbook,
  openCostingService,
  shippingWorkflowService,
  addShippingRows,
  apiError,
  createOpenCosting,
  currentUserIsModerator,
  deleteOpenCosting,
  deleteShippingRows,
  fxMonthResolved,
  loadFx,
  loadOpenCostings,
  loadShipping,
  patchShippingRow,
  publishSharedMasterChange,
  recordOrderCode,
  rejectUnauthorizedOrders,
  requestRevision,
  saveFx,
  sourceUserId,
  updateOpenCosting,
  userAccess,
  withOrderAccess,

});
/* ===================================================================
   YAŞAM DÖNGÜSÜ — yalnız BL_AUTOEXIT=1 açıkça verilirse kullanılabilen
   eski geliştirme modu. Normal Windows başlatıcıları BL_KEEP_ALIVE=1 kullanır;
   bu nedenle tarayıcı sekmeleri kapansa bile sunucu kapanmaz.
   Her açık sekme kendine bir istemci kimliği üretir ve düzenli aralıklarla
   /api/heartbeat'e bildirir; sekme kapanırken /api/goodbye gönderir.
   - Sekme yenileme: goodbye sonrası kısa bekleme penceresinde yeni heartbeat
     gelir, sunucu kapanmaz.
   - Son sekme kapanınca: bekleme penceresi dolar, sunucu kendini kapatır.
   - Sekme çökerse: 90 sn heartbeat gelmeyen istemci düşmüş sayılır.
   Üretim başlatıcılarında bu otomatik kapanma modu devre dışıdır.
   =================================================================== */
const AUTO_EXIT = process.env.BL_AUTOEXIT === '1' && process.env.BL_KEEP_ALIVE !== '1';
const clients = new Map(); // clientId -> lastBeat (ms)
let sawAnyClient = false;
let shutdownTimer = null;

function scheduleShutdownCheck(delayMs) {
  if (!AUTO_EXIT) return;
  // Zaten bekleyen bir kapanma sayacı varsa onu SIFIRLAMA. Süpürme döngüsü
  // 10 sn'de bir çalıştığı için, her turda yeniden zamanlamak sayacı sürekli
  // ileri iter ve sunucu hiç kapanmazdı.
  if (shutdownTimer) return;
  shutdownTimer = setTimeout(() => {
    shutdownTimer = null;
    if (clients.size === 0 && sawAnyClient) {
      console.log('Tüm Buyer Log sekmeleri kapandı — sunucu kapatılıyor.');
      cleanupOrphanExcel();
      process.exit(0);
    }
  }, delayMs);
}
// Yeni kalp atışı gelince bekleyen kapanma iptal edilir (sekme yenileme durumu).
function cancelShutdownCheck() {
  if (shutdownTimer) { clearTimeout(shutdownTimer); shutdownTimer = null; }
}

app.post('/api/heartbeat', (req, res) => {
  const id = String((req.body || {}).id || req.query.id || '');
  if (id) { clients.set(id, Date.now()); sawAnyClient = true; cancelShutdownCheck(); }
  res.json({ ok: true, autoExit: AUTO_EXIT });
});
app.post('/api/goodbye', (req, res) => {
  const id = String((req.body || {}).id || req.query.id || '');
  if (id) clients.delete(id);
  res.json({ ok: true });
  if (AUTO_EXIT && clients.size === 0) scheduleShutdownCheck(10000); // yenileme için 10 sn tolerans
});
if (AUTO_EXIT) {
  // Süpürme: veda sinyali hiç ulaşmadıysa (tarayıcı çökmesi, tüm pencerenin
  // aniden kapatılması, uyku) istemci "düşmüş" sayılır. İstemci 20 sn'de bir
  // kalp atışı gönderdiği için 55 sn sessizlik güvenli bir eşiktir; süpürme
  // 10 sn'de bir çalışır. Böylece pencere en geç ~1 dakikada kendini kapatır.
  setInterval(() => {
    const now = Date.now();
    for (const [id, t] of clients) if (now - t > 55000) clients.delete(id);
    if (clients.size === 0 && sawAnyClient) scheduleShutdownCheck(5000);
  }, 10000).unref();
}

const PORT = config.port || 6194;
const REQUESTED_HOST = String(config.host || '127.0.0.1').trim() || '127.0.0.1';

// --- Ağ maruziyeti güvenlik kilidi (fail-closed) ---
// Sunucu TLS sonlandırmaz; loopback DIŞI bir adrese düz HTTP ile bağlanmak giriş
// parolasını, oturum çerezini ve tüm iş verisini ağda açık metin taşır. Parola
// (dış geçit veya kullanıcı şifreleri) bunu güvenli YAPMAZ. Bu yüzden loopback dışı
// her istek çökmeden 127.0.0.1'e düşürülür (bkz. lib/net-guard) — watchdog altında
// sonsuz yeniden başlatma oluşmaz, normal masaüstü kullanımı etkilenmez.
const { resolveBindHost } = require('./lib/net-guard');
const bind = resolveBindHost(REQUESTED_HOST, { hasAuth: auth.enabled, tls: false });
if (bind.downgraded) {
  markStartup('NETWORK_BIND_DOWNGRADED', { requested: bind.requested, reason: bind.reason });
  console.warn(`GÜVENLİK: ${bind.requested} adresine TLS olmadan bağlanılamaz; yalnız 127.0.0.1'e bağlanıldı. `
    + `Buyer Log ağ/telefon erişimi için düz HTTP sunmaz. / SECURITY: Refusing to listen on ${bind.requested} without TLS; `
    + `bound to 127.0.0.1 only. Buyer Log does not serve plain HTTP on the network.`);
}
const HOST = bind.host;

if (process.env.NODE_ENV !== 'test') {
  console.log(`Buyer Log runtime config: ${CONFIG_PATH} · port=${PORT} · host=${REQUESTED_HOST}`);
}

let runtimePressureMonitor=null;
const httpServer = app.listen(PORT, HOST, () => {
  markStartup('SERVER_READY', { host: HOST, port: PORT });
  if (backendCompileCacheState.status !== 'disabled') backendCompileCache.scheduleCompileCacheFlush();
  // İlk yayın gecikmeli ve tekil; çökme döngüsünde bile önceki oturumun kuyruğu paylaşılır.
  if (process.env.NODE_ENV !== 'test') diagnosticsShare.start();
  // İçerik özetleri ilk GET / beklemesin diye arka planda hesaplanır (lib/static-asset-hash).
  setImmediate(() => {
    try {
      const html = fs.readFileSync(INDEX_TEMPLATE_FILE, 'utf8');
      void warmAssetHashes(html, PUBLIC_ROOT_FOR_HASHES, '__BL_ASSET_VERSION__')
        .then(() => warmFileHashes(PUBLIC_ROOT_FOR_HASHES, lazyScriptFileList()))
        .catch(() => {});
    }
    catch (_) {}
  });
  const displayHost = HOST === '127.0.0.1' ? 'localhost' : HOST;
  console.log(`Buyer Log sunucusu çalışıyor: http://${displayHost}:${PORT}`);
  console.log(`Dinleme adresi: ${HOST} (yerel kullanım için varsayılan 127.0.0.1)`);
  console.log(`Moderatör kaynak klasörü: ${sourceFolderForUser('moderator') || '(seçilmedi)'}`);
  // Bellek baskısı / olay döngüsü kilitlenmesi yalnız sayısal olarak loglanır.
  if (process.env.BL_AUTOMATION_RUN !== '1') runtimePressureMonitor=require('./lib/runtime-pressure-monitor').startRuntimePressureMonitor();
  // Açılışta kimlik doğrulama yolu MUTLAKA hafif kalır. Büyük model snapshot'ı
  // burada hydrate edilmez ve tüm kullanıcı page-cache warm-up'ı ana HTTP
  // sürecinde başlatılmaz. gzip/JSON parse ile CP/Orders/Overview projection
  // üreticileri büyük datasetlerde Node.js event loop'unu saniyelerce bloke edip
  // /api/user-login isteğini "Giriş yapılıyor…" durumunda bırakabiliyordu.
  //
  // Hazır page-cache varsa /api/data onu doğrudan kullanır. Cache eksikse yalnız
  // ilgili kullanıcının ilk veri isteğinde oluşturulur; explicit Refresh de yeni
  // generation'ı üretir. Scheduled automation veya başka ham-veri tüketicileri
  // kendi çalışma anında ensureDataLoaded(ownerId) çağırır.
  try { quotationStore.cleanupExpired(); } catch (err) { logRuntimeFailure('quotationRetentionCleanup', err); }
  // 8.0.28–8.0.38 arasında sahibinin silip ekipte açık kalan talepleri bir kez kapatır (Shared Hub ile yayılır).
  try { const repaired = quotationStore.closeOwnerHiddenRequests(); if (repaired.closed) console.log(`[quotations] sahibinin sildiği ${repaired.closed} açık talep kapatıldı`); } catch (err) { logRuntimeFailure('quotationOwnerHiddenClose', err); }
  setInterval(()=>{ try { quotationStore.cleanupExpired(); } catch (err) { logRuntimeFailure('quotationRetentionCleanup', err); } },24*60*60*1000).unref?.();
  // v5.57 — deterministic scheduled automations. The timer is lightweight and
  // only evaluates stored e-mail/mixed recipes while Buyer Log server is running.
  /* v6.36 — TEK TUR KİPİ (Windows Görev Zamanlayıcı için).
     BL_AUTOMATION_RUN=1 ile başlatıldığında sunucu normal dinleme yapmaz gibi
     davranmaz — açılır, planlı otomasyonların TEK turunu çalıştırır ve KENDİ
     kapanır. Böylece zamanlayıcı betiğinin süre tahmin edip süreci dışarıdan
     öldürmesi gerekmez: iş bitince süreç zaten biter. */
  if (process.env.BL_AUTOMATION_RUN === '1') {
    console.log('Otomasyon tek tur kipi: planlı otomasyonlar çalıştırılıyor…');
    ensureDataLoaded('moderator')
      .catch(err=>logRuntimeFailure('automationRunModeLoad',err))
      .then(()=>runScheduledAutomations())
      .catch(err=>logRuntimeFailure('automationRunMode',err))
      .finally(()=>{
        console.log('Otomasyon tek tur kipi tamamlandı; sunucu kapanıyor.');
        try{ cleanupOrphanExcel(); }catch(_){ }
        process.exit(0);
      });
    return;
  }
  setTimeout(()=>runScheduledAutomations().catch(err=>logRuntimeFailure('automationScheduler',err)),5000).unref?.();
  setInterval(()=>runScheduledAutomations().catch(err=>logRuntimeFailure('automationScheduler',err)),60000).unref();
});
httpServer.on('error', error => {
  /* EADDRINUSE bir çökme DEĞİLDİR: portu başka bir Buyer Log kopyası tutuyor,
     yani uygulama zaten çalışıyor ve hizmet veriyor. Bunu ölümcül hata sayıp
     yeniden başlatmak, her denemede aynı duvara çarpan sonsuz bir döngü
     üretiyordu — üretim logunda 229 kez, dakikada 26 yeniden başlatma.
     Doğru davranış: durumu açıkça söyle, bu fazlalık kopyayı kapat ve
     gözetmene yeniden başlatmamasını bildir. */
  if (error && error.code === 'EADDRINUSE') {
    const where = `${bind.host}:${PORT}`;
    console.log(`Buyer Log ${where} adresinde zaten çalışıyor; bu ikinci kopya kapanıyor.`);
    logRuntimeFailure('portAlreadyInUse', new Error(`${where} kullanımda; ikinci kopya kapatıldı.`));
    try { cleanupOrphanExcel(); } catch (_) {}
    process.exit(EXIT_ALREADY_RUNNING);
    return;
  }
  scheduleFatalRestart('HTTP server error', error);
});

// Sunucu kapanırken (Ctrl+C veya konsol penceresi kapatılırken), varsa RefreshExcel.ps1'in
// başlattığı ama kapanamamış bir Excel sürecini temizlemeye çalışır (best-effort — Windows'ta
// konsol kapatma sinyalleri her zaman güvenilir yakalanamayabilir; asıl güvence
// RefreshExcel.ps1'in bir SONRAKİ çalıştırmada aynı PID'yi kontrol edip temizlemesidir).
function cleanupOrphanExcel() {
  try {
    // Artık Excel süreçleri yalnız Windows'taki RefreshExcel.ps1 tarafından üretilir;
    // diğer platformlarda temizlenecek bir şey yoktur.
    if (!platform.IS_WINDOWS) return;
    const pidFile = process.env.BUYER_LOG_EXCEL_PID_FILE || path.join(__dirname, 'data', 'excel.pid');
    if (!fs.existsSync(pidFile)) return;
    const pid = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
    if (!pid) return;
    require('child_process').execSync(
      `powershell -NoProfile -Command "if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { Stop-Process -Id ${pid} -Force }"`,
      { timeout: 5000, windowsHide: true }
    );
    fs.unlinkSync(pidFile);
  } catch (e) { /* best-effort, sessiz geç */ }
}
process.on('exit', cleanupOrphanExcel);
let computeShutdownPromise;
function shutdownComputeRuntime(){
  if(computeShutdownPromise)return computeShutdownPromise;
  const deadline=setTimeout(()=>process.exit(1),10000);deadline.unref();
  httpServer.close();computeReads.clear();
  computeShutdownPromise=Promise.resolve().then(async()=>{
    const results=await Promise.allSettled([closeComputeService(),runtimePressureMonitor?.stop(),flushCollectionImageIndex().catch(error=>logRuntimeFailure('collectionImageIndexFlush',error))]);
    const failure=results.find(result=>result.status==='rejected');if(failure)throw failure.reason;
  }).catch(error=>{
    process.exitCode=1;logRuntimeFailure('computePoolShutdown',error);
  }).finally(()=>{clearTimeout(deadline);cleanupOrphanExcel();process.exit(process.exitCode||0);});
  return computeShutdownPromise;
}
process.on('SIGINT', shutdownComputeRuntime);
process.on('SIGTERM', shutdownComputeRuntime);
