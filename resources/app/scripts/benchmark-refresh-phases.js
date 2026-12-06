'use strict';

/*
 * Veri yenileme faz dökümü (e2e-20261206 · akış E). Yalnız sentetik yerel veri, tarayıcı yok.
 * Gerçek sunucu süreci, gerçek POST /api/refresh; ürün kodu değişmez.
 *
 *   node scripts/benchmark-refresh-phases.js --app-root ../main --candidate-root . --pairs 3 --rows 30000 --source xlsx
 *   node scripts/benchmark-refresh-phases.js --app-root . --rows 60000 --source model
 *
 * --source xlsx   generate-demo-data çıktısı (ASAS/Antrepo xlsx) gerçek Excel işçisinden okunur.
 * --source model  sahadaki Data Model (database) yolu: benchmark-post-refresh-window.js ile aynı
 *                 sentetik satırlar gerçek model-refresh.js'ten geçer; yalnız DAX yürütücüsü preload'da.
 * Her koşu (taze izole kök, tek sunucu süreci):
 *   cold      ilk yenileme
 *   warm1..N  kaynak ve tüm girdiler DEĞİŞMEDEN art arda yenileme (--warm N, varsayılan 2)
 *   changed   bir satıra not yazıldıktan sonra yenileme (--changed; girdi anahtarı değişir)
 * Her yenilemeden sonra Planlanan & Gerçekleşen işareti beklenir (kuyruk boşalır), sonra ölçüm:
 *   refreshMs        POST → /api/refresh-status running=false
 *   phases           sunucunun kendi faz işaretleri (ms)
 *   operations       [Excel]/[Local storage]/... telemetri uçları (en uzun 12)
 *   captureMs        yenileme bitişi → arşivde yeni işaret (15 sn erteleme dahil)
 *   longestBlockMs / blocksOver200 / blockedOver200Ms   ana iş parçacığı olay döngüsü (5 ms tik)
 *   post*            aynı ölçüler, yalnız page-cache fazının başından pencere sonuna
 *   heapPeakMiB / rssPeakMiB   pencere boyunca sunucu süreci tepe değerleri (250 ms örnek)
 *   projectionMs / projectionBytes   yenileme sonrası istemcinin tam CP projeksiyonunu indirmesi
 *   outputs          eşdeğerlik özetleri (--hash): anlık görüntü, sayfa önbelleği modülleri (gzip açılmış),
 *                    HTTP projeksiyonları ve arşiv; zaman damgası/nesil alanları normalize edilir.
 *   cagePeak*MiB     (yalnız --source model) ana + canlı bütün işçilerin JS heap toplamının tepe değeri (used / committed)
 *   idleRssMiB       son yenilemeden --idle-ms (30 sn) sonra boştaki RSS (kalıcı düzey; tepe değil)
 * Çiftler dönüşümlüdür (M,A / A,M / M,A). Seçenekler: --out FILE --keep-fixture --hash --cpu-profile DIR (yalnız teşhis)
 */

const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net'), zlib = require('node:zlib'), crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { removeTemp, tempDir } = require('./lib/erp-readmodel-run');
const { requestJson, initializeBenchmarkState, compactRefreshStatus } = require('./lib/startup-benchmark');
const { buildFixture: buildModelFixture, PRELOAD: MODEL_PRELOAD } = require('./benchmark-post-refresh-window');

const PASSWORD = 'synthetic-startup-only-123';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const median = values => { const s = values.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const sha = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 16);

function parseArgs(argv) {
  const value = (name, fallback) => { const i = argv.indexOf(name); return i < 0 ? fallback : argv[i + 1]; };
  const int = (name, fallback, min) => { const n = Number(value(name, fallback)); if (!Number.isSafeInteger(n) || n < min) throw Error(`Invalid ${name}`); return n; };
  const candidate = value('--candidate-root', '');
  const opts = { rows: int('--rows', 30000, 100), pairs: int('--pairs', 3, 1), warm: int('--warm', 2, 0), source: value('--source', 'xlsx'), idleMs: int('--idle-ms', 30000, 0),
    appRoot: path.resolve(value('--app-root', path.resolve(__dirname, '..'))), candidateRoot: candidate ? path.resolve(candidate) : null,
    out: value('--out', ''), cpuProfile: value('--cpu-profile', ''), keepFixture: argv.includes('--keep-fixture'), hash: argv.includes('--hash'), changed: argv.includes('--changed') };
  if (!['xlsx', 'model'].includes(opts.source)) throw Error('Invalid --source');
  for (const dir of [opts.appRoot, opts.candidateRoot].filter(Boolean)) if (!fs.existsSync(path.join(dir, 'server', 'server.js'))) throw Error('Not a Buyer Log app root: ' + dir);
  return opts;
}
async function freePort() {
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

// xlsx modunda DAX vekili yok: yalnız olay döngüsü + bellek örnekleyici (ana iş parçacığı).
const LOOP_PRELOAD = `'use strict';
const fs=require('node:fs');const {performance}=require('node:perf_hooks');const wt=require('node:worker_threads');
if(wt.isMainThread){
const out=process.env.BL_BENCH_LOOP_FILE,TICK=5;let prev=performance.now();const blocks=[];let samples=[];
const t=setInterval(()=>{const now=performance.now(),gap=now-prev-TICK;prev=now;if(gap>=50)blocks.push([Date.now()-Math.round(gap),Math.round(gap)]);},TICK);t.unref();
const m=setInterval(()=>{const u=process.memoryUsage();samples.push([Date.now(),Math.round(u.heapUsed/1048576),Math.round(u.rss/1048576)]);if(samples.length>40000)samples.shift();},250);m.unref();
const flush=()=>{try{fs.writeFileSync(out,JSON.stringify({blocks,samples}));}catch(_){}};
const f=setInterval(flush,1000);f.unref();process.on('exit',flush);
}
`;

// --cpu-profile DIR: iş parçacığı başına (ana + işçiler) V8 CPU profili; DIR/ACTIVE dosyası yenileme adını
// taşıdığı sürece örnekler. Ölçüm koşularında KULLANILMAZ (örnekleme süreyi şişirir); yalnız teşhis.
const PROFILE_PRELOAD = `'use strict';
const fs=require('node:fs'),path=require('node:path'),inspector=require('node:inspector'),wt=require('node:worker_threads');
const dir=process.env.BL_BENCH_PROFILE_DIR;if(dir){
  const label=(wt.isMainThread?'main':'worker-'+wt.threadId).replace(/[^\\w.-]/g,'_');
  let session=null,active=null;
  const write=(name,profile)=>{try{fs.writeFileSync(path.join(dir,name+'__'+label+'__'+process.pid+'.cpuprofile'),JSON.stringify(profile));}catch(_){}};
  const start=name=>{session=new inspector.Session();session.connect();session.post('Profiler.enable');session.post('Profiler.setSamplingInterval',{interval:500});session.post('Profiler.start');active=name;};
  const stop=()=>{const s=session,name=active;session=null;active=null;s.post('Profiler.stop',(error,result)=>{if(!error)write(name,result.profile);s.disconnect();});};
  const check=()=>{let name=null;try{name=fs.readFileSync(path.join(dir,'ACTIVE'),'utf8').trim()||null;}catch(_){}
    if(name&&!session)start(name);else if(session&&name!==active)stop();};
  check();setInterval(check,40).unref();process.on('exit',()=>{if(session)stop();});
}
`;

function buildSource(opts) {
  if (opts.source === 'model') return buildModelFixture(opts.appRoot, opts.rows);
  const holder = tempDir('refresh-phases-src'), dir = path.join(holder, 'source');
  const generated = spawnSync(process.execPath, [path.join(opts.appRoot, 'scripts', 'generate-demo-data.js'), dir, '--rows', String(opts.rows), '--seed', '7'], { cwd: opts.appRoot, encoding: 'utf8' });
  if (generated.status !== 0) throw Error('Fixture generation failed: ' + generated.stderr);
  return { holder, dir };
}

function readMarkers(file) {
  try { const a = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')); return a.base ? 1 + (a.deltas || []).length : 0; } catch (_) { return 0; }
}

// Eşdeğerlik: saat/nesil/kimlik alanları koşudan koşuya değişir; iş içeriği değişmez. _notesAt ve arşiv inputKey'i
// yalnız --changed senaryosunda ölçüm betiğinin not yazdığı anın saatini taşır (kollar farklı saatte yazar).
const VOLATILE = /^(at|loadedAt|lflLoadedAt|savedAt|createdAt|updatedAt|capturedAt|refreshedAt|generatedAt|builtAt|startedAt|finishedAt|timestamp|durationMs|elapsedMs|queueWaitMs|performance|timings|excelRefresh|generation|sourceGeneration|sourceGenerationId|contextHash|sourceRevision|rowsRevision|revision|_revision|id|jobId|historyItemId|serverInstanceId|mtimeMs|mtime|modifiedAt|fullPath|path|file|dir|antrepoLiveAt|ms|_notesAt|inputKey)$/;
function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') { const out = {}; for (const key of Object.keys(value).sort()) if (!VOLATILE.test(key)) out[key] = normalize(value[key]); return out; }
  return value;
}
function walk(dir, base = dir, out = []) {
  let entries = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
  for (const entry of entries) { const full = path.join(dir, entry.name); if (entry.isDirectory()) walk(full, base, out); else out.push(path.relative(base, full)); }
  return out.sort();
}
function contentDigest(file) {
  let buffer = fs.readFileSync(file);
  if (buffer[0] === 0x1f && buffer[1] === 0x8b) { try { buffer = zlib.gunzipSync(buffer); } catch (_) {} }
  try { return { bytes: buffer.length, sha: sha(buffer), normalized: sha(JSON.stringify(normalize(JSON.parse(buffer.toString('utf8'))))) }; }
  catch (_) { return { bytes: buffer.length, sha: sha(buffer), normalized: null }; }
}
function digestTree(dir) { return Object.fromEntries(walk(dir).map(rel => [rel.replace(/\\/g, '/'), contentDigest(path.join(dir, rel))])); }

async function runOnce({ appRoot, label, source, opts, log }) {
  const root = tempDir('refresh-phases');
  const preload = path.join(root, 'loop-preload.js'), loopFile = path.join(root, 'loop.json');
  fs.writeFileSync(preload, opts.source === 'model' ? MODEL_PRELOAD : LOOP_PRELOAD);
  const profileDir = opts.cpuProfile ? path.resolve(opts.cpuProfile, label) : '', profilePreload = path.join(root, 'profile-preload.js');
  if (profileDir) { fs.mkdirSync(profileDir, { recursive: true }); fs.rmSync(path.join(profileDir, 'ACTIVE'), { force: true }); fs.writeFileSync(profilePreload, PROFILE_PRELOAD); }
  const env = { ...process.env, BUYER_LOG_CENTRAL_IAM_ENABLED: '0', BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_AUTH_DATA_ROOT: path.join(root, 'data'),
    BUYER_LOG_DATA_ROOT: path.join(root, 'app'), BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'), BUYER_LOG_LOCAL_DB: path.join(root, 'local', 'BuyerLogLocal.db'),
    BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'), BUYER_LOG_TEMP_ROOT: path.join(root, 'tmp'), BL_BENCH_LOOP_FILE: loopFile,
    BL_BENCH_APP_ROOT: appRoot, BL_BENCH_SOURCE_DIR: source.dir,
    BL_BENCH_PROFILE_DIR: profileDir,
    NODE_OPTIONS: [process.env.NODE_OPTIONS || '', `--require ${JSON.stringify(preload).slice(1, -1)}`, profileDir ? `--require ${JSON.stringify(profilePreload).slice(1, -1)}` : ''].join(' ').trim() };
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: appRoot, encoding: 'utf8' }).stdout.trim() || null;
  const result = { label, appRoot, revision, root, status: 'running', refreshes: [] };
  const archive = path.join(root, 'local', 'backlog-plan-actual', 'moderator.json.gz');
  let server = null, base = '', cookie = '';
  const api = (url, init = {}) => requestJson(base + url, { ...init, headers: { cookie, 'Content-Type': 'application/json', ...init.headers } });
  const logFile = path.join(root, 'server.log');
  async function start() {
    const fd = fs.openSync(logFile, 'a');
    server = spawn(process.execPath, [path.join(appRoot, 'server', 'server.js')], { cwd: appRoot, env, stdio: ['ignore', fd, fd] });
    fs.closeSync(fd);
    server.once('exit', (code, signal) => { result.serverExit = { code, signal, at: new Date().toISOString() }; });
    for (let i = 0; i < 480; i++) {
      if (server.exitCode !== null) throw Error('Server exited: ' + server.exitCode);
      try { await api('/api/status'); return; } catch (_) { await delay(250); }
    }
    throw Error('Server startup timed out');
  }
  async function stop() {
    if (!server || server.exitCode !== null) return;
    const done = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM'); await Promise.race([done, delay(15000)]);
    if (server.exitCode === null) { server.kill('SIGKILL'); await done; }
  }
  async function login() {
    const response = await fetch(base + '/api/user-login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'moderator', password: PASSWORD, newPassword: PASSWORD }) });
    if (!response.ok) throw Error('Synthetic login failed: ' + response.status);
    cookie = String(response.headers.get('set-cookie') || '').split(';')[0];
  }
  async function waitMarker(count, timeoutMs = 600000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) { if (readMarkers(archive) >= count) return Date.now(); await delay(100); }
    throw Error('Plan-actual marker timed out');
  }
  async function projection(module) {
    // Boşta kapanmış keep-alive soketi yüzünden düşen GET yeniden denenir (eşgüçlü okuma); süre başarılı denemenindir.
    let started, response, text;
    for (let attempt = 1; ; attempt++) {
      try { started = Date.now(); response = await fetch(base + '/api/page-projection/' + module, { headers: { cookie, 'Accept-Encoding': 'gzip' } }); text = await response.text(); break; }
      catch (error) { if (attempt >= 3) throw error; await delay(200); }
    }
    return { status: response.status, ms: Date.now() - started, wireBytes: Number(response.headers.get('content-length')) || null, bytes: Buffer.byteLength(text), text };
  }
  async function refresh(name) {
    const markersBefore = readMarkers(archive), logOffset = fs.statSync(logFile).size;
    // Boşta kapanmış keep-alive soketi POST'u düşürmesin: yeniden denenebilir GET bağlantıyı tazeler.
    await api('/api/refresh-status');
    if (profileDir) { fs.writeFileSync(path.join(profileDir, 'ACTIVE'), name); await delay(200); }
    const started = Date.now();
    const accepted = await api('/api/refresh', { method: 'POST', body: '{}' });
    if (accepted && accepted.error) throw Error('Refresh rejected: ' + JSON.stringify(accepted));
    let status = null;
    for (let i = 0; i < 4800; i++) {
      await delay(100);
      status = await api('/api/refresh-status');
      if (!status.running) { if (status.error) throw Error(JSON.stringify(status.error)); break; }
    }
    if (!status || status.running) throw Error('Refresh timed out');
    const ended = Date.now();
    // Yenileme sonrası pencere: istemcinin tam CP projeksiyonunu yeniden indirmesi.
    const cp = await projection('cp');
    const markerAt = await waitMarker(markersBefore + 1);
    await delay(2000);
    const windowEnd = Date.now();
    if (profileDir) { fs.rmSync(path.join(profileDir, 'ACTIVE'), { force: true }); await delay(1500); }
    const compact = compactRefreshStatus(status);
    const phases = Object.fromEntries((compact.phases || []).map(item => [item.phase, item.ms]));
    const ops = (compact.operations || []).filter(item => item && item.type === 'end').map(item => ({ op: `${item.connection}/${item.operation}`, ms: Math.round(Number(item.durationMs) || 0) }))
      .sort((a, b) => b.ms - a.ms).slice(0, 12);
    const text = fs.readFileSync(logFile, 'utf8').slice(logOffset);
    const postStart = (compact.phases || []).find(item => item.phase === 'page-cache');
    const entry = { name, started, ended, windowEnd, postStart: postStart ? Date.parse(postStart.startedAt) : ended, refreshMs: ended - started, statusElapsedMs: compact.elapsedMs, phases, operations: ops,
      captureMs: markerAt - ended, windowMs: windowEnd - started, projectionMs: cp.ms, projectionBytes: cp.bytes, projectionWireBytes: cp.wireBytes,
      hasChanges: compact.summary && compact.summary.hasChanges, reusedComparison: compact.summary && compact.summary.reusedComparison || false, metrics: compact.metrics || null, excelWorkers: compact.excelWorkers || null,
      stalls: (text.match(/event-loop-stall blockedMs=\d+/g) || []).slice(0, 10), perfLines: (text.match(/^.*\[PERF\].*$/gm) || []).slice(0, 40) };
    // Sayfa önbelleği kimliği: bağlam özeti ve modül girdi anahtarları değişmediyse modüller yeniden kullanılır.
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(root, 'local', 'page-cache', 'moderator', 'manifest.json'), 'utf8'));
      entry.pageCache = { contextHash: String(manifest.contextHash || '').slice(0, 16), generation: manifest.activeGeneration, reusedModules: manifest.performance && manifest.performance.reusedModules || [],
        moduleInputKeys: Object.fromEntries(Object.entries(manifest.moduleInputKeys || {}).map(([k, v]) => [k, String(v).slice(0, 12)])),
        moduleChecksums: Object.fromEntries(Object.entries(manifest.modules || {}).map(([k, v]) => [k, String(v.checksum).slice(0, 16)])),
        workerMs: manifest.performance && Math.round(manifest.performance.durationMs) || null, queueWaitMs: manifest.performance && Math.round(manifest.performance.queueWaitMs) || null };
    } catch (_) { entry.pageCache = null; }
    if (opts.hash) {
      const modules = {};
      for (const module of ['cp', 'orders', 'backlog', 'lfl']) { try { const p = module === 'cp' ? cp : await projection(module); modules[module] = { status: p.status, bytes: p.bytes, sha: sha(p.text), normalized: p.status === 200 ? sha(JSON.stringify(normalize(JSON.parse(p.text)))) : null }; } catch (error) { modules[module] = { error: String(error.message || error) }; } }
      entry.outputs = { projections: modules, files: digestTree(path.join(root, 'local')) };
      // Anlık görüntü içerik anahtarı (dosya başlığı): metadata/saat içermez, yalnız iş içeriğinin özeti.
      try { const head = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'local', 'model-snapshots', 'moderator.json.gz'))).toString('utf8')); entry.outputs.snapshot = { contentKey: head.contentKey || null, decodedBytes: head.decodedBytes || null }; }
      catch (_) { entry.outputs.snapshot = null; }
      for (const key of Object.keys(entry.outputs.files)) if (/BuyerLogLocal\.db|\.log$|write-recovery|data-cleanup-state|loop/.test(key)) delete entry.outputs.files[key];
    }
    result.refreshes.push(entry);
    log(`${label}: ${name} ${entry.refreshMs} ms ${JSON.stringify(phases)}`);
    return entry;
  }
  try {
    initializeBenchmarkState(root);
    fs.mkdirSync(env.BUYER_LOG_SERVER_DATA_ROOT, { recursive: true });
    const port = await freePort();
    base = 'http://127.0.0.1:' + port;
    if (opts.source === 'model') {
      fs.writeFileSync(path.join(env.BUYER_LOG_SERVER_DATA_ROOT, 'overrides.json'), JSON.stringify({ asasSourceMode: 'database', antrepoSourceMode: 'database', lflSourceMode: 'database', _revision: 1 }));
      fs.writeFileSync(path.join(env.BUYER_LOG_SERVER_DATA_ROOT, 'settings.json'), JSON.stringify({ modelConnections: JSON.parse(fs.readFileSync(path.join(source.dir, 'connections.json'), 'utf8')), _revision: 1 }));
      fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, host: '127.0.0.1' }));
    } else fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, host: '127.0.0.1', sourceFolder: source.dir, updates: { enabled: false } }));
    await start(); await login();
    await refresh('cold');
    for (let i = 1; i <= opts.warm; i++) await refresh('warm' + i);
    if (opts.changed) {
      const rows = JSON.parse((await projection('cp')).text).rows || [];
      const row = rows.find(r => Number.isSafeInteger(Number(r['Order Code'])) && r['Model Name'] && r['C.Code']);
      const response = await fetch(base + '/api/overrides/rows', { method: 'POST', headers: { cookie, 'Content-Type': 'application/json', 'X-Client-Id': 'bench' },
        body: JSON.stringify({ items: [{ orderCode: Number(row['Order Code']), patch: { model: String(row['Model Name']), ccode: String(row['C.Code']), notes: { Notes: 'bench changed input' } }, base: { notes: { Notes: '' } } }] }) });
      if (!response.ok) throw Error('Note save failed: ' + response.status);
      await delay(3000);
      await refresh('changed');
    }
    // Son yenilemeden sonra boşta bekleme: kalıcı (tepe olmayan) bellek düzeyi.
    const idleFrom = Date.now(); await delay(opts.idleMs); const idleTo = Date.now();
    await stop();
    const loop = JSON.parse(fs.readFileSync(loopFile, 'utf8'));
    { const idle = loop.samples.filter(([at]) => at >= idleTo - 5000 && at <= idleTo); result.idleRssMiB = idle.length ? Math.min(...idle.map(s => s[2])) : null; result.idleHeapMiB = idle.length ? Math.min(...idle.map(s => s[1])) : null; result.idleMs = idleTo - idleFrom; }
    for (const entry of result.refreshes) {
      const within = (from, to) => loop.blocks.filter(([at]) => at >= from && at <= to).map(([, ms]) => ms);
      const stat = list => ({ longestBlockMs: list.length ? Math.max(...list) : 0, blocksOver200: list.filter(ms => ms > 200).length, blockedOver200Ms: list.filter(ms => ms > 200).reduce((a, b) => a + b, 0), blockedOver50Ms: list.reduce((a, b) => a + b, 0) });
      Object.assign(entry, stat(within(entry.started, entry.windowEnd)));
      const post = stat(within(entry.postStart, entry.windowEnd));
      Object.assign(entry, { postLongestBlockMs: post.longestBlockMs, postBlocksOver200: post.blocksOver200, postBlockedOver200Ms: post.blockedOver200Ms });
      const samples = loop.samples.filter(([at]) => at >= entry.started && at <= entry.windowEnd);
      entry.heapPeakMiB = samples.length ? Math.max(...samples.map(s => s[1])) : null; entry.rssPeakMiB = samples.length ? Math.max(...samples.map(s => s[2])) : null;
      entry.rssEndMiB = samples.length ? samples[samples.length - 1][2] : null;
      entry.rssStartMiB = samples.length ? samples[0][2] : null;
      // Data Model preload'u ana + işçi JS heap'lerini 100 ms'de bir örnekler (Electron işaretçi kafesi vekili,
      // benchmark-post-refresh-window.js ile aynı tanım): aynı anda ana + canlı bütün işçilerin heap toplamı.
      const cage = (loop.heap || []).filter(([at]) => at >= entry.started && at <= entry.windowEnd);
      if (cage.length) {
        const total = (sample, index) => sample[index] + sample[3].reduce((sum, worker) => sum + worker[index], 0);
        entry.cagePeakUsedMiB = Math.max(...cage.map(sample => total(sample, 1))); entry.cagePeakCommittedMiB = Math.max(...cage.map(sample => total(sample, 2)));
        entry.maxLiveWorkers = Math.max(...cage.map(sample => sample[3].length)); entry.workerPeakCommittedMiB = Math.max(0, ...cage.flatMap(sample => sample[3].map(worker => worker[2])));
        entry.cageEndCommittedMiB = total(cage[cage.length - 1], 2);
      }
      // 2 sn'lik dilimlerde en yüksek RSS (pencere boyunca seyir; tepe ve kalıcı düzey ayrımı için).
      entry.rssTimelineMiB = []; for (let i = 0; i < samples.length; i += 8) entry.rssTimelineMiB.push(Math.max(...samples.slice(i, i + 8).map(s => s[2])));
    }
    result.status = 'ok';
  } catch (error) {
    result.status = 'error'; result.error = String(error && error.stack || error);
    try { result.logTail = fs.readFileSync(logFile, 'utf8').slice(-4000); } catch (_) {}
    await stop();
  } finally {
    if (!opts.keepFixture) try { removeTemp(root); } catch (_) {}
  }
  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const log = message => process.stderr.write(`[refresh-phases] ${message}\n`);
  const source = buildSource(opts);
  const arms = opts.candidateRoot ? [['main', opts.appRoot], ['candidate', opts.candidateRoot]] : [['main', opts.appRoot]];
  const runs = [];
  try {
    for (let pair = 0; pair < (opts.candidateRoot ? opts.pairs : 1); pair++) {
      const order = pair % 2 ? [...arms].reverse() : arms;
      for (const [label, appRoot] of order) { const r = await runOnce({ appRoot, label, source, opts, log }); r.pair = pair; runs.push(r); if (r.status !== 'ok') log(r.error); }
    }
  } finally { if (!opts.keepFixture) removeTemp(source.holder); }
  const metrics = ['refreshMs', 'captureMs', 'windowMs', 'projectionMs', 'projectionBytes', 'longestBlockMs', 'blocksOver200', 'blockedOver200Ms', 'blockedOver50Ms', 'postLongestBlockMs', 'postBlocksOver200', 'postBlockedOver200Ms', 'heapPeakMiB', 'rssPeakMiB', 'rssEndMiB', 'cagePeakCommittedMiB', 'cagePeakUsedMiB', 'workerPeakCommittedMiB', 'maxLiveWorkers', 'cageEndCommittedMiB'];
  const names = [...new Set(runs.flatMap(r => r.refreshes.map(e => e.name)))];
  const pick = (label, name, metric) => runs.filter(r => r.label === label && r.status === 'ok').map(r => (r.refreshes.find(e => e.name === name) || {})[metric]);
  const phaseNames = [...new Set(runs.flatMap(r => r.refreshes.flatMap(e => Object.keys(e.phases || {}))))];
  const summary = Object.fromEntries(arms.map(([label]) => [label, Object.fromEntries(names.map(name => [name, {
    ...Object.fromEntries(metrics.map(m => [m, { median: median(pick(label, name, m)), samples: pick(label, name, m) }])),
    phases: Object.fromEntries(phaseNames.map(p => { const samples = runs.filter(r => r.label === label && r.status === 'ok').map(r => ((r.refreshes.find(e => e.name === name) || {}).phases || {})[p]); return [p, { median: median(samples), samples }]; })),
  }]))]));
  // Eşdeğerlik (--hash): aynı çiftte aday çıktıları Main ile karşılaştırılır. Modül dosyaları nesil klasöründen
  // bağımsız, ad bazında ve ham bayt özetiyle; arşiv saat alanları normalize edilerek; anlık görüntü içerik anahtarıyla.
  const equivalence = [];
  if (opts.hash && opts.candidateRoot) for (const pairIndex of [...new Set(runs.map(r => r.pair))]) {
    const main = runs.find(r => r.pair === pairIndex && r.label === 'main'), candidate = runs.find(r => r.pair === pairIndex && r.label === 'candidate');
    if (!main || !candidate) continue;
    const moduleDigests = (entry, field) => { const out = {}; const active = entry.pageCache && entry.pageCache.generation; for (const [file, digest] of Object.entries(entry.outputs.files)) { const m = /^page-cache\/moderator\/([^/]+)\/([^/]+)\.json\.gz$/.exec(file); if (m && m[1] === active) out[m[2]] = digest[field]; } return out; };
    for (const name of names) {
      const a = main.refreshes.find(e => e.name === name), b = candidate.refreshes.find(e => e.name === name);
      if (!a || !b || !a.outputs || !b.outputs) continue;
      const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
      const archive = entry => (entry.outputs.files['backlog-plan-actual/moderator.json.gz'] || {}).normalized || null;
      const projections = (entry, field) => Object.fromEntries(Object.entries(entry.outputs.projections).map(([k, v]) => [k, v.status + ':' + (v.status === 200 ? v[field] : v.sha)]));
      // rawBytesEqual: ham baytlar da aynı (saat taşıyan girdi yoksa beklenen). equal kararı normalize özetle verilir.
      const row = { pair: pairIndex, refresh: name, projections: same(projections(a, 'normalized'), projections(b, 'normalized')),
        pageCacheModules: same(moduleDigests(a, 'normalized'), moduleDigests(b, 'normalized')) && Object.keys(moduleDigests(a, 'normalized')).length > 0,
        rawBytesEqual: same(projections(a, 'sha'), projections(b, 'sha')) && same(moduleDigests(a, 'sha'), moduleDigests(b, 'sha')),
        snapshotContent: Boolean(a.outputs.snapshot && b.outputs.snapshot && a.outputs.snapshot.contentKey && a.outputs.snapshot.contentKey === b.outputs.snapshot.contentKey), planActualArchive: Boolean(archive(a)) && archive(a) === archive(b),
        hasChanges: a.hasChanges === b.hasChanges, details: { cpProjection: a.outputs.projections.cp && a.outputs.projections.cp.sha, snapshotContentKey: a.outputs.snapshot && String(a.outputs.snapshot.contentKey).slice(0, 16), archive: archive(a), modules: moduleDigests(a, 'sha') } };
      row.equal = row.projections && row.pageCacheModules && row.snapshotContent && row.planActualArchive && row.hasChanges; equivalence.push(row);
    }
  }
  const report = { schemaVersion: 1, synthetic: true, equivalence, source: opts.source, rows: opts.rows, pairs: opts.pairs, warm: opts.warm, machine: { cpus: os.cpus().length, totalMemMiB: Math.round(os.totalmem() / 1048576), node: process.version, platform: process.platform }, summary, runs };
  if (opts.out) fs.writeFileSync(opts.out, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  if (equivalence.length) log('equivalence ' + (equivalence.every(row => row.equal) ? 'EQUAL' : 'DIFFERENT') + ' ' + JSON.stringify(equivalence.map(({ details, ...row }) => row)));
  if (runs.some(r => r.status !== 'ok') || equivalence.some(row => !row.equal)) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
