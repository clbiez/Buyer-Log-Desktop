'use strict';
// C2 akışı (2026-12-06): modül açılış modelleri — Backlog, Genel Bakış (Global Flow), Koleksiyon LFL referansı.
// benchmark-e2e-baseline.js ile AYNI izole sentetik kurulum ve ölçüt tanımı (installPageProbe birebir kopya);
// ek olarak /api/read-model/* ve LFL referansı yanıtlarının X-Read-Model-Timing başlığı, gövde hash'i
// (sürüme bağlı alanlar çıkarılmış) ve sunucu süreci RSS tepe örneklemesi (250 ms) kaydedilir.
//   node scripts/benchmark-e2e-c2.js --app-root <kök>/resources/app --rows 30000 --out /tmp/c2.json
// Sıra: soğuk açılış (?module=overview) → baseline ile aynı "first" geçişi, Lisans Kartları HARİÇ (ilk açılışı
// ortak override'a yazar ve compute okuma bağlamını geçersiz kılar; ayrı bulgudur) → son Genel Bakış model
// yanıtından ≥70 sn sonra (compute okuma önbelleği TTL'i 60 sn) "first:overview" → "repeat" backlog/overview.
// Her yanıtın ETag'i kaydedilir (içerik özeti/kimlik değişimi tanısı).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net'), crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const app = path.resolve(arg('--app-root', path.join(__dirname, '..'))), rows = Number(arg('--rows', 30000)), out = path.resolve(arg('--out', 'c2.json'));
const { initializeBenchmarkState } = require(path.join(app, 'scripts/lib/startup-benchmark'));
const delay = ms => new Promise(r => setTimeout(r, ms));
const report = { app, rows, startedAt: new Date().toISOString(), server: {}, boot: {}, transitions: [], responses: [], rss: {}, errors: [] };
const save = () => fs.writeFileSync(out, JSON.stringify(report, null, 2));
let server, browser;

function installPageProbe() {
  const P = window.__e2e = { longTasks: [], inflight: 0, lastNetAt: 0, fetches: [] };
  try { new PerformanceObserver(list => { for (const t of list.getEntries()) P.longTasks.push({ s: t.startTime, d: t.duration }); }).observe({ type: 'longtask', buffered: true }); } catch (_) {}
  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const rec = { url: String(url).replace(location.origin, '').slice(0, 120), s: performance.now(), e: null, bytes: null };
    P.fetches.push(rec); P.inflight++;
    const done = response => { rec.e = performance.now(); P.inflight--; P.lastNetAt = rec.e; try { rec.bytes = Number(response?.headers?.get('content-length')) || null; rec.status = response?.status; } catch (_) {} };
    return nativeFetch.apply(this, arguments).then(r => { done(r); return r; }, e => { done(null); throw e; });
  };
  // Bir eylemi çalıştırır; ilk kare, yerleşme (kuyruk sakinliği) ve ana iş parçacığı bloklarını ölçer.
  P.measure = async function (label, action, { rootSelector = 'main', quietMs = 600, timeoutMs = 20000 } = {}) {
    const ltStart = P.longTasks.length, fStart = P.fetches.length;
    let lastMutation = 0, mutations = 0;
    const root = document.querySelector(rootSelector) || document.body;
    const mo = new MutationObserver(list => { lastMutation = performance.now(); mutations += list.length; });
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    let holds = 0; const clicked = new WeakSet();
    const t0 = performance.now();
    let actionError = null;
    try { await action(); } catch (e) { actionError = String(e && e.message || e); }
    const syncMs = performance.now() - t0;
    const firstFrameMs = await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - t0))));
    let settledAt = null, timedOut = false, busy = null;
    while (true) {
      const now = performance.now();
      for (const hold of document.querySelectorAll('.blTriviaHold')) {
        if (hold.hidden || !hold.getClientRects().length) continue;
        const button = hold.querySelector('[data-hold-continue]');
        if (button && button.getClientRects().length && !clicked.has(button)) { clicked.add(button); holds++; button.click(); }
      }
      const lastLong = P.longTasks.length > ltStart ? Math.max(...P.longTasks.slice(ltStart).map(t => t.s + t.d)) : 0;
      const last = Math.max(t0 + firstFrameMs, lastMutation, P.lastNetAt > t0 ? P.lastNetAt : 0, lastLong);
      const visibleHold = [...document.querySelectorAll('.blTriviaHold')].some(h => !h.hidden && h.getClientRects().length);
      if (!visibleHold && P.inflight === 0 && now - last >= quietMs) { settledAt = last; break; }
      if (now - t0 > timeoutMs) { timedOut = true; settledAt = last; busy = { inflight: P.fetches.filter(f => f.e === null).map(f => f.url).slice(0, 5), msSinceMutation: Math.round(now - lastMutation), msSinceLong: Math.round(now - lastLong), msSinceNet: Math.round(now - P.lastNetAt) }; break; }
      await new Promise(r => setTimeout(r, 50));
    }
    mo.disconnect();
    const tasks = P.longTasks.slice(ltStart).filter(t => t.s + t.d >= t0);
    const fetches = P.fetches.slice(fStart);
    return { label, syncMs: Math.round(syncMs), firstFrameMs: Math.round(firstFrameMs), settledMs: Math.round(settledAt - t0), timedOut, busy, holds, actionError,
      longTaskCount: tasks.length, longTaskTotalMs: Math.round(tasks.reduce((a, t) => a + t.d, 0)), longTaskMaxMs: Math.round(tasks.reduce((a, t) => Math.max(a, t.d), 0)),
      mutations, fetchCount: fetches.length, fetchBytes: fetches.reduce((a, f) => a + (f.bytes || 0), 0),
      fetchTop: fetches.map(f => ({ url: f.url, ms: f.e ? Math.round(f.e - f.s) : null, kb: f.bytes ? Math.round(f.bytes / 1024) : null })).sort((a, b) => (b.ms || 0) - (a.ms || 0)).slice(0, 6),
      domNodes: document.getElementsByTagName('*').length, activeTab: document.body.dataset.activeTab };
  };
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-e2e-c2-'));
  report.root = root;
  const socket = net.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r));
  const port = socket.address().port; await new Promise(r => socket.close(r));
  const base = 'http://127.0.0.1:' + port, source = path.join(root, 'source');
  let t = Date.now();
  const generated = spawnSync(process.execPath, [path.join(app, 'scripts/generate-demo-data.js'), source, '--rows', String(rows), '--seed', '7'], { cwd: app, encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr); initializeBenchmarkState(root);
  report.server.fixtureMs = Date.now() - t;
  const env = { ...process.env, BUYER_LOG_CENTRAL_IAM_ENABLED: '0', BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_AUTH_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_DATA_ROOT: path.join(root, 'app'), BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'), BUYER_LOG_LOCAL_DB: path.join(root, 'local/BuyerLogLocal.db'), BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'), BUYER_LOG_TEMP_ROOT: path.join(root, 'tmp') };
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, host: '127.0.0.1', sourceFolder: source, updates: { enabled: false } }));
  const log = fs.openSync(path.join(root, 'server.log'), 'a');
  server = spawn(process.execPath, ['server/server.js'], { cwd: app, env, stdio: ['ignore', log, log] }); fs.closeSync(log);
  // RSS örnekleme: faz başına tepe (MiB).
  let phase = 'start';
  const rssOf = () => Math.round(Number(spawnSync('ps', ['-o', 'rss=', '-p', String(server.pid)], { encoding: 'utf8' }).stdout) / 1024) || 0;
  const sampler = setInterval(() => { const v = rssOf(); report.rss[phase] = Math.max(report.rss[phase] || 0, v); report.rss.peak = Math.max(report.rss.peak || 0, v); }, 250);
  let cookie = '';
  const api = async (url, body, method = 'POST') => {
    const response = await fetch(base + url, { method: body === undefined ? 'GET' : method, signal: AbortSignal.timeout(120000), headers: { cookie, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(response.ok, url + ': ' + response.status); return response;
  };
  let ready = false;
  for (let i = 0; i < 240; i++) { try { await api('/api/status'); ready = true; break; } catch (_) {} await delay(250); }
  assert.ok(ready, 'server did not start');
  const login = await api('/api/user-login', { userId: 'moderator', password: 'synthetic-perf-only-123', newPassword: 'synthetic-perf-only-123' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  phase = 'refresh';
  { const s = Date.now(); await api('/api/refresh', {});
    for (;;) { const status = await (await api('/api/refresh-status')).json(); if (!status.running) { assert.equal(status.error, null); break; } await delay(250); }
    report.server.refreshColdMs = Date.now() - s; }

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const split = cookie.indexOf('='); await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: base, httpOnly: true }]);
  await context.addInitScript(() => { localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'tr'); localStorage.setItem('bl.user.moderator.lcw_theme', 'light'); for (const key of ['bl.releaseNotes.lastSeenStable.v1', 'bl.user.moderator.bl.releaseNotes.lastSeenStable.v1']) localStorage.setItem(key, '99.0.0'); });
  await context.addInitScript(installPageProbe);
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push(e.message));
  await page.route('https://**', route => route.abort());
  // Model yanıtları: süre başlığı + sürüme bağlı alanlar çıkarılmış gövde hash'i.
  const VOLATILE = new Set(['sourceRevision', 'dataset', 'calculatedAt', 'version', 'etag']);
  const canon = value => Array.isArray(value) ? value.map(canon) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().filter(k => !VOLATILE.has(k)).map(k => [k, canon(value[k])])) : value;
  page.on('response', async response => {
    const url = response.url().replace(base, '');
    if (!/^\/api\/(read-model\/(backlog|global-flow)|collection-lfl-reference)/.test(url)) return;
    const rec = { phase, url: url.slice(0, 60), status: response.status(), timing: null, kb: null, hash: null, etag: response.headers()['etag'] || null, at: Date.now() };
    report.responses.push(rec);
    try { const h = response.headers()['x-read-model-timing']; rec.timing = h ? JSON.parse(h) : null; } catch (_) {}
    try { if (response.status() === 200) { const buf = await response.body(); rec.kb = Math.round(buf.length / 1024); rec.hash = crypto.createHash('sha256').update(JSON.stringify(canon(JSON.parse(buf.toString('utf8'))))).digest('hex').slice(0, 16); } } catch (_) {}
  });

  phase = 'boot';
  { const s = Date.now();
    await page.goto(base + '/?module=overview', { waitUntil: 'domcontentloaded', timeout: 180000 });
    await page.waitForSelector('[data-boot-continue]', { timeout: 600000 });
    await page.click('[data-boot-continue]');
    await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 600000 });
    const openMs = Date.now() - s;
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));
    const settle = await page.evaluate(() => window.__e2e.measure('post-boot-settle', () => {}, { timeoutMs: 20000, quietMs: 1000 }));
    report.boot = { openMs, postOpenSettleMs: settle.settledMs, fetchTop: settle.fetchTop }; save();
    console.log('boot', openMs, settle.settledMs); }

  const tabs = ['cp', 'orders', 'koleksiyon', 'backlog', 'lfl', 'quotations', 'priceanalysis', 'manufacturers', 'licensecards', 'shipping', 'opencosting', 'automations', 'source', 'overview'];
  const sw = async (tab, pass) => {
    phase = pass + ':' + tab;
    const r = await page.evaluate(([tab, pass]) => window.__e2e.measure(pass + ':' + tab, () => { switchTab(tab); }, { rootSelector: '#view-' + tab, timeoutMs: 90000 }), [tab, pass]).catch(e => ({ label: pass + ':' + tab, crash: e.message }));
    report.transitions.push(r); save();
    console.log(r.label, 'first', r.firstFrameMs, 'settled', r.settledMs, 'LT', r.longTaskTotalMs, 'fetch', r.fetchCount, JSON.stringify((r.fetchTop || []).slice(0, 3)), r.timedOut ? 'TIMEOUT' : '', r.actionError || r.crash || '');
  };
  for (const tab of tabs.filter(tab => tab !== 'overview' && tab !== 'licensecards')) await sw(tab, 'first');
  const lastOverview = Math.max(0, ...report.responses.filter(r => /global-flow/.test(r.url)).map(r => r.at));
  phase = 'idle'; await delay(Math.max(0, lastOverview + 70000 - Date.now()));
  await sw('overview', 'first');
  for (const tab of ['backlog', 'overview', 'koleksiyon']) await sw(tab, 'repeat');
  phase = 'end';
  await delay(500);
  report.status = 'passed';
  clearInterval(sampler);
})().catch(e => { report.status = 'failed'; report.error = String(e && e.stack || e); console.error(e); process.exitCode = 1; }).finally(async () => {
  report.finishedAt = new Date().toISOString(); save();
  try { await browser?.close(); } catch (_) {}
  if (server) server.kill('SIGTERM');
  console.log('Report:', out);
  setTimeout(() => process.exit(), 1000).unref();
});
