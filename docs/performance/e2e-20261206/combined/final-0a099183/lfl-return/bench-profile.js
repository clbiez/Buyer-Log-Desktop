'use strict';
// Uçtan uca temel ölçüm (2026-12-06 hızlandırma çalışması). Yalnız sentetik veri, izole kök.
// Gerçek sunucu + headless Chromium: açılış, modül geçişleri (ilk/tekrar), arama, kaydırma,
// sayfa yenileme ve veri yenileme. Ürün kodu değişmez. A/B için aynı betik iki kökte koşar:
//   node scripts/benchmark-e2e-baseline.js --app-root <main>/resources/app --rows 30000 --out /tmp/a.json
//   node scripts/benchmark-e2e-baseline.js --app-root .                     --rows 30000 --out /tmp/b.json
// Ölçütler: firstFrameMs (eylem → çift rAF), settledMs (son uzun görev/DOM değişimi/fetch bitişi,
// 600 ms sakinlik), longTask toplam/en uzun, fetch sayısı ve en yavaş istekler. settledMs
// sezgiseldir; sürekli hareketli ekranlarda (Genel Bakış) zaman aşımına düşer (busy alanına bakın).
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

  const boot = async label => {
    netLog.length = 0;
    const s = Date.now();
    if (label === 'cold') await page.goto(base + '/?module=overview', { waitUntil: 'domcontentloaded', timeout: 180000 });
    else await page.reload({ waitUntil: 'domcontentloaded', timeout: 180000 });
    const dcl = Date.now() - s;
    await page.waitForSelector('[data-boot-continue]', { timeout: 600000 });
    const readyMs = Date.now() - s;
    await page.click('[data-boot-continue]');
    await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 600000 });
    const openMs = Date.now() - s;
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));
    const settle = await page.evaluate(() => window.__e2e.measure('post-boot-settle', () => {}, { timeoutMs: 20000, quietMs: 1000 }));
    const lt = await page.evaluate(() => ({ count: window.__e2e.longTasks.length, total: Math.round(window.__e2e.longTasks.reduce((a, t) => a + t.d, 0)), max: Math.round(Math.max(0, ...window.__e2e.longTasks.map(t => t.d))) }));
    const byType = {}; for (const n of netLog) { const k = n.type; byType[k] = byType[k] || { count: 0, kb: 0 }; byType[k].count++; byType[k].kb += Math.round((n.bytes || 0) / 1024); }
    report.boot[label] = { dclMs: dcl, readyMs, openMs, postOpenSettleMs: settle.settledMs, longTasks: lt, requests: netLog.length, byType,
      topRequests: [...netLog].sort((a, b) => b.bytes - a.bytes).slice(0, 12).map(n => ({ url: n.url.slice(0, 90), kb: Math.round(n.bytes / 1024) })) };
    save(); console.log('boot', label, JSON.stringify({ dcl, readyMs, openMs, settle: settle.settledMs, lt, requests: netLog.length }));
  };
  await boot('cold');

  const tabs = ['cp', 'orders', 'koleksiyon', 'backlog', 'lfl', 'quotations', 'priceanalysis', 'manufacturers', 'licensecards', 'shipping', 'opencosting', 'automations', 'source', 'overview'];
  const sw = async (tab, pass) => {
    const r = await page.evaluate(([tab, pass]) => window.__e2e.measure(pass + ':' + tab, () => { switchTab(tab); }, { rootSelector: '#view-' + tab, timeoutMs: 90000 }), [tab, pass]).catch(e => ({ label: pass + ':' + tab, crash: e.message }));
    report.transitions.push(r); save();
    console.log(r.label, 'first', r.firstFrameMs, 'settled', r.settledMs, 'LT', r.longTaskTotalMs, '/', r.longTaskMaxMs, 'fetch', r.fetchCount, r.timedOut ? 'TIMEOUT' : '', r.actionError || r.crash || '');
  };
  const onlyFirst = arg('--only-first', '');
  if (onlyFirst) { for (const tab of onlyFirst.split(',')) await sw(tab, 'first'); report.status = 'passed'; return; }
  for (const tab of tabs) await sw(tab, 'first');
  const profTab = arg('--profile-tab', '');
  if (profTab) {
    for (let i = 0; i < 3; i++) { await sw('shipping', 'warm' + i); await sw(profTab, 'warm' + i); }
    const cdp = await context.newCDPSession(page);
    await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
    const n = Number(arg('--focus-n', 20)); const sync = [];
    for (let i = 0; i < n; i++) {
      await page.evaluate(() => { switchTab('shipping'); return new Promise(r => setTimeout(r, 700)); });
      await cdp.send('Profiler.start');
      sync.push(await page.evaluate(tab => { const t = performance.now(); switchTab(tab); const a = performance.now() - t; return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r([a, performance.now() - t]), 500)))); }, profTab));
      const { profile } = await cdp.send('Profiler.stop');
      const self = report.profileSelf = report.profileSelf || {};
      const dt = profile.timeDeltas, byId = new Map(profile.nodes.map(nd => [nd.id, nd]));
      profile.samples.forEach((id, k) => { const nd = byId.get(id), cf = nd.callFrame; const key = (cf.functionName || '(anon)') + ' ' + String(cf.url).replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '') + ':' + cf.lineNumber; self[key] = (self[key] || 0) + (dt[k] || 0) / 1000; });
    }
    report.profileSync = sync; report.profileN = n; report.status = 'passed'; return;
  }
  const focus = arg('--focus-tab', '');
  if (focus) { for (let i = 0; i < Number(arg('--focus-n', 12)); i++) { await sw('shipping', 'pre' + i); await sw(focus, 'focus' + i); } report.status = 'passed'; return; }
  for (const tab of tabs) await sw(tab, 'repeat');
  for (const tab of ['cp', 'orders', 'koleksiyon', 'overview']) await sw(tab, 'repeat2');

  const interact = async (tab, label, fn, fnArg) => {
    const r = await page.evaluate(([label, src, fnArg]) => window.__e2e.measure(label, () => (0, eval)('(' + src + ')')(fnArg), { rootSelector: 'main' }), [tab + ':' + label, fn.toString(), fnArg]).catch(e => ({ label: tab + ':' + label, crash: e.message }));
    report.interactions.push(r); save();
    console.log(r.label, 'first', r.firstFrameMs, 'settled', r.settledMs, 'LT', r.longTaskTotalMs, '/', r.longTaskMaxMs, 'fetch', r.fetchCount, r.timedOut ? 'TIMEOUT' : '', r.actionError || r.crash || '');
  };
  const typeSearch = ([id, value]) => { const el = document.getElementById(id); el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
  const scrollTable = ([sel, px]) => { const table = document.querySelector(sel); let el = table; while (el && !(el.scrollHeight > el.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement; if (!el) throw Error('no scroller'); el.scrollTop += px; };
  const clickHeader = ([sel]) => { const th = document.querySelector(sel); if (!th) throw Error('no header ' + sel); th.click(); };
  for (const [tab, searchId, tableSel] of [['cp', 'cpSearch', '#cpTable'], ['orders', 'ordersSearch', '#ordersTable'], ['koleksiyon', 'kolSearch', '#view-koleksiyon table']]) {
    await sw(tab, 'interact-open');
    await interact(tab, 'search-1char', typeSearch, [searchId, 'a']);
    await interact(tab, 'search-3char', typeSearch, [searchId, 'tri']);
    await interact(tab, 'search-clear', typeSearch, [searchId, '']);
    await interact(tab, 'scroll-5000px', scrollTable, [tableSel, 5000]);
    await interact(tab, 'scroll-50000px', scrollTable, [tableSel, 50000]);
    await interact(tab, 'scroll-top', scrollTable, [tableSel, -10000000]);
    await interact(tab, 'sort-header', clickHeader, [tableSel + ' thead th[data-col]:nth-of-type(4), ' + tableSel + ' thead th:nth-of-type(4)']);
    report.interactions.push({ label: tab + ':dom', rows: await page.evaluate(sel => ({ tr: document.querySelectorAll(sel + ' tbody tr').length, nodes: document.getElementsByTagName('*').length, img: document.querySelectorAll('img').length }), tableSel) });
  }
  const mem = await (async () => { const cdp = await context.newCDPSession(page); await cdp.send('Performance.enable'); const { metrics } = await cdp.send('Performance.getMetrics'); return Math.round(metrics.find(m => m.name === 'JSHeapUsedSize').value / 1048576); })();
  report.rendererHeapMiB = mem;

  await boot('reload');
  await sw('cp', 'after-reload');
  await sw('orders', 'after-reload');
  // Veri yenileme: sunucu süresi + açık CP sayfasının yeniden yerleşmesi.
  const refreshPage = page.evaluate(() => window.__e2e.measure('data-refresh:page-settle', () => new Promise(r => setTimeout(r, 1500)), { timeoutMs: 300000, quietMs: 4000 }));
  await refresh('refreshWarmMs');
  report.interactions.push(await refreshPage);
  console.log('refresh warm', report.server.refreshWarmMs, JSON.stringify(report.interactions.at(-1)));
  report.server.rssMiB = Math.round(Number(spawnSync('ps', ['-o', 'rss=', '-p', String(server.pid)], { encoding: 'utf8' }).stdout) / 1024);
  report.status = 'passed';
})().catch(e => { report.status = 'failed'; report.error = String(e && e.stack || e); console.error(e); process.exitCode = 1; }).finally(async () => {
  report.finishedAt = new Date().toISOString(); save();
  try { await browser?.close(); } catch (_) {}
  if (server) server.kill('SIGTERM');
  console.log('Report:', out);
});
