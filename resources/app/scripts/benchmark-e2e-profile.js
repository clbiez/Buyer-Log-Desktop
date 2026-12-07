'use strict';
// Uçtan uca CPU profili (2026-12-06 hızlandırma çalışması). benchmark-e2e-baseline.js ile aynı
// izole sentetik kurulum; her senaryo için CDP Profiler (500 µs) self/inclusive/dosya dökümü yazar.
//   node scripts/benchmark-e2e-profile.js --app-root . --rows 30000 --out /tmp/profile.json
// Profil, darboğazı ATFETMEK içindir; hız kabulü benchmark-e2e-baseline.js A/B çiftleriyle yapılır.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const app = path.resolve(arg('--app-root', path.join(__dirname, '..'))), rows = Number(arg('--rows', 30000)), out = path.resolve(arg('--out', 'baseline.json'));
const { initializeBenchmarkState } = require(path.join(app, 'scripts/lib/startup-benchmark'));
const delay = ms => new Promise(r => setTimeout(r, ms));
const report = { app, rows, startedAt: new Date().toISOString(), server: {}, boot: {}, transitions: [], interactions: [], errors: [] };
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-e2e-baseline-'));
  report.root = root;
  const socket = net.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r));
  const port = socket.address().port; await new Promise(r => socket.close(r));
  const base = 'http://127.0.0.1:' + port, source = path.join(root, 'source');
  let t = Date.now();
  const generated = spawnSync(process.execPath, [path.join(app, 'scripts/generate-demo-data.js'), source, '--rows', String(rows), '--seed', '7'], { cwd: app, encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr); initializeBenchmarkState(root);
  report.server.fixtureMs = Date.now() - t;
  report.server.sourceBytes = fs.readdirSync(source).reduce((a, f) => a + fs.statSync(path.join(source, f)).size, 0);
  const env = { ...process.env, BUYER_LOG_CENTRAL_IAM_ENABLED: '0', BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_AUTH_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_DATA_ROOT: path.join(root, 'app'), BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'), BUYER_LOG_LOCAL_DB: path.join(root, 'local/BuyerLogLocal.db'), BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'), BUYER_LOG_TEMP_ROOT: path.join(root, 'tmp') };
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, host: '127.0.0.1', sourceFolder: source, updates: { enabled: false } }));
  const log = fs.openSync(path.join(root, 'server.log'), 'a');
  t = Date.now();
  server = spawn(process.execPath, ['server/server.js'], { cwd: app, env, stdio: ['ignore', log, log] }); fs.closeSync(log);
  let cookie = '';
  const api = async (url, body, method = 'POST') => {
    const response = await fetch(base + url, { method: body === undefined ? 'GET' : method, signal: AbortSignal.timeout(120000), headers: { cookie, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(response.ok, url + ': ' + response.status); return response;
  };
  let ready = false;
  for (let i = 0; i < 240; i++) { try { await api('/api/status'); ready = true; break; } catch (_) {} await delay(250); }
  assert.ok(ready, 'server did not start');
  report.server.startMs = Date.now() - t;
  const login = await api('/api/user-login', { userId: 'moderator', password: 'synthetic-perf-only-123', newPassword: 'synthetic-perf-only-123' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  const refresh = async label => {
    const s = Date.now(); await api('/api/refresh', {});
    for (;;) { const status = await (await api('/api/refresh-status')).json(); if (!status.running) { assert.equal(status.error, null); break; } if (Date.now() - s > 900000) throw Error('refresh timeout'); await delay(250); }
    report.server[label] = Date.now() - s; save();
  };
  await refresh('refreshColdMs');
  console.log('server', JSON.stringify(report.server));

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const split = cookie.indexOf('='); await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: base, httpOnly: true }]);
  await context.addInitScript(() => { localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'tr'); localStorage.setItem('bl.user.moderator.lcw_theme', 'light'); for (const key of ['bl.releaseNotes.lastSeenStable.v1', 'bl.user.moderator.bl.releaseNotes.lastSeenStable.v1']) localStorage.setItem(key, '99.0.0'); });
  await context.addInitScript(installPageProbe);
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push(e.message));
  await page.route('https://**', route => route.abort());
  const netLog = []; page.on('requestfinished', async req => { try { const sz = await req.sizes(); netLog.push({ url: req.url().replace(base, ''), type: req.resourceType(), bytes: sz.responseBodySize }); } catch (_) {} });


  const cdp = await context.newCDPSession(page);
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  const summarize = (profile, label) => {
    const self = new Map(), byUrl = new Map(), nodes = new Map(profile.nodes.map(n => [n.id, n]));
    const parent = new Map(); for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
    const incl = new Map();
    let total = 0;
    profile.samples.forEach((id, i) => {
      const dt = (profile.timeDeltas[i] || 0) / 1000, n = nodes.get(id), cf = n.callFrame;
      if (['(idle)', '(program)'].includes(cf.functionName)) return;
      total += dt;
      const file = (cf.url || '').replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '');
      const key = (cf.functionName || '(anon)') + ' ' + file + ':' + (cf.lineNumber + 1);
      self.set(key, (self.get(key) || 0) + dt); byUrl.set(file || '(native)', (byUrl.get(file || '(native)') || 0) + dt);
      const seen = new Set();
      for (let cur = id; cur !== undefined; cur = parent.get(cur)) { const f = nodes.get(cur).callFrame; const k = (f.functionName || '(anon)') + ' ' + (f.url || '').replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '') + ':' + (f.lineNumber + 1); if (seen.has(k)) continue; seen.add(k); incl.set(k, (incl.get(k) || 0) + dt); }
    });
    const top = (m, n) => [...m].sort((x, y) => y[1] - x[1]).slice(0, n).map(([k, v]) => Math.round(v) + 'ms ' + k);
    report.profiles = report.profiles || {};
    report.profiles[label] = { totalMs: Math.round(total), selfTop: top(self, 22), inclusiveTop: top(incl, 45), byFile: top(byUrl, 12) };
    save(); console.log('profile', label, Math.round(total));
  };
  const prof = async (label, fn) => { await cdp.send('Profiler.start'); await fn(); const { profile } = await cdp.send('Profiler.stop'); summarize(profile, label); };
  // Açılış
  await prof('boot', async () => {
    await page.goto(base + '/?module=overview', { waitUntil: 'domcontentloaded', timeout: 180000 });
    await page.waitForSelector('[data-boot-continue]', { timeout: 600000 }); await page.click('[data-boot-continue]');
    await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 600000 });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));
    await delay(15000);
  });
  const sw = (tab, opt) => page.evaluate(([tab]) => window.__e2e.measure('p:' + tab, () => { switchTab(tab); }, { rootSelector: '#view-' + tab, timeoutMs: 60000 }), [tab]);
  const typeSearch = ([id, value]) => page.evaluate(([id, value]) => window.__e2e.measure('s', () => { const el = document.getElementById(id); el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); }), [id, value]);
  await prof('first-cp', () => sw('cp'));
  await prof('first-orders', () => sw('orders'));
  await prof('first-lfl', () => sw('lfl'));
  await prof('first-priceanalysis', () => sw('priceanalysis'));
  await prof('first-manufacturers', () => sw('manufacturers'));
  await prof('first-backlog', () => sw('backlog'));
  await prof('first-koleksiyon', () => sw('koleksiyon'));
  await prof('first-overview-return', () => sw('overview'));
  await prof('repeat-cp', () => sw('cp'));
  await sw('overview');
  await prof('repeat-cp-2', () => sw('cp'));
  await prof('cp-search-3char', () => typeSearch(['cpSearch', 'tri']));
  await prof('cp-search-clear', () => typeSearch(['cpSearch', '']));
  await prof('repeat-orders', () => sw('orders'));
  await prof('orders-search-3char', () => typeSearch(['ordersSearch', 'tri']));
  report.status = 'passed';
})().catch(e => { report.status = 'failed'; report.error = String(e && e.stack || e); console.error(e); process.exitCode = 1; }).finally(async () => {
  report.finishedAt = new Date().toISOString(); save();
  try { await browser?.close(); } catch (_) {}
  if (server) server.kill('SIGTERM');
  console.log('Report:', out);
});
