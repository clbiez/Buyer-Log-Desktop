'use strict';
/*
 * Güncelleme sonrası ilk açılış denetimi (akış E · sayfa önbelleği bağlam özeti formülü değişti).
 * Yalnız sentetik veri. Main sunucusu Data Model yolunda bir kez yeniler ve kapanır; AYNI veri kökünde
 * aday sunucu açılır. Beklenen: aday, Main'in yazdığı önbelleği yeniden üretmeden sunar (X-Page-Cache: hit,
 * aynı nesil, aynı baytlar) — manifest yeni özete bir kez taşınır. Kontrol: Main aynı kökte yeniden açılır.
 *
 *   node docs/performance/e2e-20261206/E/upgrade-check.js --main-root ../bl-main/resources/app --candidate-root resources/app --rows 3000
 */
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net'), crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const mainRoot = path.resolve(arg('--main-root')), candidateRoot = path.resolve(arg('--candidate-root')), rows = Number(arg('--rows', 3000));
const { buildFixture } = require(path.join(candidateRoot, 'scripts', 'benchmark-post-refresh-window'));
const PASSWORD = 'synthetic-upgrade-check-123';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
async function freePort() { const s = net.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const { port } = s.address(); await new Promise(r => s.close(r)); return port; }

async function session(appRoot, root, source, work) {
  const preload = path.join(root, 'model-rows-preload.js');
  fs.writeFileSync(preload, `'use strict';const fs=require('node:fs'),path=require('node:path');const mq=require(${JSON.stringify(path.join(appRoot, 'server', 'lib', 'modelQuery'))});
mq.discoverSchema=async()=>({columns:[],measures:[]});
mq.runModelRows=async plan=>{const rows=JSON.parse(fs.readFileSync(path.join(${JSON.stringify(source.dir)},/'Ithalat'/.test(plan.query)?'ias.json':'asas.json'),'utf8'));return {rows,rowCount:rows.length};};`);
  const env = { ...process.env, BUYER_LOG_CENTRAL_IAM_ENABLED: '0', BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_AUTH_DATA_ROOT: path.join(root, 'data'),
    BUYER_LOG_DATA_ROOT: path.join(root, 'app'), BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'), BUYER_LOG_LOCAL_DB: path.join(root, 'local', 'BuyerLogLocal.db'),
    BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'), BUYER_LOG_TEMP_ROOT: path.join(root, 'tmp'), BL_PLAN_ACTUAL_CAPTURE_DELAY_MS: '1' };
  const port = await freePort(), base = 'http://127.0.0.1:' + port;
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, host: '127.0.0.1' }));
  const fd = fs.openSync(path.join(root, 'server.log'), 'a');
  const server = spawn(process.execPath, ['--require', preload, path.join(appRoot, 'server', 'server.js')], { cwd: appRoot, env, stdio: ['ignore', fd, fd] }); fs.closeSync(fd);
  try {
    let ready = false;
    for (let i = 0; i < 480 && !ready; i++) { try { ready = (await fetch(base + '/api/status')).status < 500; } catch (_) { await delay(250); } }
    if (!ready) throw Error('server did not start');
    const login = await fetch(base + '/api/user-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: 'moderator', password: PASSWORD, newPassword: PASSWORD }) });
    if (!login.ok) throw Error('login ' + login.status);
    const cookie = String(login.headers.get('set-cookie') || '').split(';')[0];
    const manifest = () => { try { const m = JSON.parse(fs.readFileSync(path.join(root, 'local', 'page-cache', 'moderator', 'manifest.json'), 'utf8')); return { contextHash: m.contextHash.slice(0, 16), generation: m.activeGeneration }; } catch (_) { return null; } };
    return await work({
      manifest,
      async refresh() {
        await fetch(base + '/api/refresh', { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: '{}' });
        for (;;) { await delay(200); const s = await (await fetch(base + '/api/refresh-status', { headers: { cookie } })).json(); if (!s.running) { if (s.error) throw Error(JSON.stringify(s.error)); return; } }
      },
      async open() {
        const before = manifest(), out = { manifestBefore: before };
        let t = Date.now(); const initial = await fetch(base + '/api/data?mode=initial', { headers: { cookie } }); await initial.arrayBuffer(); out.initialDataMs = Date.now() - t;
        for (const module of ['overview', 'cp', 'orders']) {
          t = Date.now(); const response = await fetch(base + '/api/page-projection/' + module, { headers: { cookie } }); const body = Buffer.from(await response.arrayBuffer());
          out[module] = { status: response.status, cache: response.headers.get('x-page-cache'), generation: response.headers.get('x-page-cache-generation'), ms: Date.now() - t, sha: sha(body) };
        }
        out.manifestAfter = manifest(); return out;
      },
    });
  } finally {
    const done = new Promise(resolve => server.once('exit', resolve)); server.kill('SIGTERM'); await Promise.race([done, delay(15000)]); if (server.exitCode === null) server.kill('SIGKILL');
  }
}

(async () => {
  const source = buildFixture(candidateRoot, rows), root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-upgrade-check-'));
  try {
    fs.mkdirSync(path.join(root, 'local'), { recursive: true }); fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'local', 'data-cleanup-state.json'), JSON.stringify({ schemaVersion: 1, lastCheckAt: new Date().toISOString() }) + '\n');
    fs.writeFileSync(path.join(root, 'data', 'overrides.json'), JSON.stringify({ asasSourceMode: 'database', antrepoSourceMode: 'database', lflSourceMode: 'database', _revision: 1 }));
    fs.writeFileSync(path.join(root, 'data', 'settings.json'), JSON.stringify({ modelConnections: JSON.parse(fs.readFileSync(path.join(source.dir, 'connections.json'), 'utf8')), _revision: 1 }));
    const report = { synthetic: true, rows };
    report.mainWrites = await session(mainRoot, root, source, async s => { await s.refresh(); await s.refresh(); return s.open(); });
    const copy = root + '-control'; fs.cpSync(root, copy, { recursive: true });
    report.mainReopens = await session(mainRoot, copy, source, s => s.open());
    report.candidateOpensMainData = await session(candidateRoot, root, source, s => s.open());
    fs.rmSync(copy, { recursive: true, force: true });
    const c = report.candidateOpensMainData, m = report.mainWrites;
    report.verdict = ['overview', 'cp', 'orders'].every(k => c[k].cache === 'hit' && c[k].generation === m.manifestAfter.generation && c[k].sha === m[k].sha) ? 'PASS' : 'FAIL';
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (report.verdict !== 'PASS') process.exitCode = 1;
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(source.holder, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
