'use strict';
// Akış A (açılış) L2 A/B ölçümü — 2026-12-06 uçtan uca hızlandırma çalışması.
// benchmark-e2e-baseline.js ile aynı izole sentetik kurulum (seed 7, gerçek sunucu + headless
// Chromium); farkı: yalnız açılışı ve açılış sonrası ilk niyetleri ölçer, iki kökü AYNI süreçte
// dönüşümlü koşar ve eşdeğerlik hash'i üretir. Ürün kodu değişmez; ölçüt tanımları bu dosyadadır.
//   node scripts/benchmark-e2e-boot.js --variants main=../bl-main/resources/app,cand=. \
//     --rows 30000 --pairs 3 --out /tmp/boot-ab.json [--scenarios settled,early-cp,...] [--window 22000]
// Senaryolar (her biri taze tarayıcı = soğuk HTTP önbelleği):
//   settled          : perde kalkar → sabit gözlem penceresi (uzun görev, istek, tepe heap) → sırayla
//                      CP / Siparişler / Koleksiyon ilk niyeti → eşdeğerlik hash'leri.
//   early-<sekme>    : perde kalkar kalkmaz ilk niyet (cp | orders | koleksiyon) → görünür satır.
//   mid-<sekme>      : perde kalktıktan 3 sn sonra (arka plan hazırlığı sürerken) ilk niyet.
// Ölçütler: readyMs/openMs (gezinme → Devam düğmesi / perde kalkışı), pencere içi uzun görevler,
// istek sayısı/bayt (aktarım), tepe/son renderer heap (CDP), niyet → görünür satır (rowMs).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const rows = Number(arg('--rows', 30000)), pairs = Number(arg('--pairs', 3)), windowMs = Number(arg('--window', 22000));
const out = path.resolve(arg('--out', 'boot-ab.json'));
const profileOut = arg('--profile', ''); // settled senaryosunda açılış penceresinin ham CPU profili (yalnız atıf içindir)
const scenarios = String(arg('--scenarios', 'settled,early-cp,early-orders,early-koleksiyon')).split(',').filter(Boolean);
const variants = String(arg('--variants', 'cand=' + path.join(__dirname, '..'))).split(',').map(item => { const at = item.indexOf('='); return { name: item.slice(0, at), app: path.resolve(item.slice(at + 1)) }; });
const delay = ms => new Promise(r => setTimeout(r, ms));
const report = { rows, pairs, windowMs, scenarios, startedAt: new Date().toISOString(), variants: {}, samples: [], errors: [] };
const save = () => fs.writeFileSync(out, JSON.stringify(report, null, 1));
const ROW_SELECTOR = { cp: '#cpTable tbody tr[data-id]', orders: '#ordersTable tbody tr[data-id]', koleksiyon: '#view-koleksiyon table tbody tr' };

function installPageProbe() {
  const P = window.__boot = { longTasks: [], inflight: 0, lastNetAt: 0, fetches: [], events: {} };
  try { new PerformanceObserver(list => { for (const t of list.getEntries()) P.longTasks.push({ s: Math.round(t.startTime), d: Math.round(t.duration) }); }).observe({ type: 'longtask', buffered: true }); } catch (_) {}
  for (const name of ['bl:primary-screen-ready', 'bl:startup-ready', 'bl:startup-complete', 'bl:background-warmup-done']) window.addEventListener(name, () => { if (P.events[name] == null) P.events[name] = Math.round(performance.now()); });
  // Aşama CPU'su: açılış zincirinin eşzamanlı üst düzey fonksiyonları sarılır (ürün kodu değişmez;
  // üst düzey function bildirimleri global bağlamadır, iç çağrılar da sarmalayıcıdan geçer).
  P.phases = {};
  document.addEventListener('DOMContentLoaded', () => {
    for (const name of ['reviveServerDates', 'applyPricingRulesToLoadedRows', 'applyCpStartupImageRegistry', 'buildCpPriorityIndex', 'buildCPFilters', 'buildOrdersFilters']) {
      const original = window[name]; if (typeof original !== 'function') continue;
      const stat = P.phases[name] = { calls: 0, ms: 0 };
      window[name] = function () { const s = performance.now(); try { return original.apply(this, arguments); } finally { stat.calls++; stat.ms += performance.now() - s; } };
    }
  }, true);
  const nativeFetch = window.fetch;
  window.fetch = function (input) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const rec = { url: String(url).replace(location.origin, '').slice(0, 100), s: Math.round(performance.now()), e: null };
    P.fetches.push(rec); P.inflight++;
    const done = () => { rec.e = Math.round(performance.now()); P.inflight--; P.lastNetAt = performance.now(); };
    return nativeFetch.apply(this, arguments).then(r => { done(); return r; }, e => { done(); throw e; });
  };
  const frame = () => new Promise(r => requestAnimationFrame(r));
  const clickHolds = clicked => { for (const hold of document.querySelectorAll('.blTriviaHold')) { if (hold.hidden || !hold.getClientRects().length) continue; const b = hold.querySelector('[data-hold-continue]'); if (b && b.getClientRects().length && !clicked.has(b)) { clicked.add(b); b.click(); } } };
  // İlk niyet: switchTab → ilk görünür veri satırı (+ çift rAF = boyanmış kare) → yerleşme.
  P.intent = async function (tab, selector, timeoutMs = 90000) {
    const ltStart = P.longTasks.length, fStart = P.fetches.length, clicked = new WeakSet(), t0 = performance.now();
    switchTab(tab);
    const syncMs = performance.now() - t0;
    let rowMs = null;
    while (performance.now() - t0 < timeoutMs) {
      clickHolds(clicked);
      const el = document.querySelector(selector);
      if (el && el.getClientRects().length) { await frame(); await frame(); rowMs = performance.now() - t0; break; }
      await frame();
    }
    let settledAt = null;
    while (performance.now() - t0 < timeoutMs) {
      clickHolds(clicked);
      const tasks = P.longTasks.slice(ltStart), lastLong = tasks.length ? Math.max(...tasks.map(t => t.s + t.d)) : 0;
      const last = Math.max(t0 + (rowMs || 0), P.lastNetAt > t0 ? P.lastNetAt : 0, lastLong), now = performance.now();
      if (P.inflight === 0 && now - last >= 800) { settledAt = last; break; }
      await new Promise(r => setTimeout(r, 50));
    }
    const tasks = P.longTasks.slice(ltStart).filter(t => t.s + t.d >= t0), fetches = P.fetches.slice(fStart);
    return { tab, syncMs: Math.round(syncMs), rowMs: rowMs == null ? null : Math.round(rowMs), settledMs: settledAt == null ? null : Math.round(settledAt - t0),
      longTaskCount: tasks.length, longTaskTotalMs: tasks.reduce((a, t) => a + t.d, 0), longTaskMaxMs: tasks.reduce((a, t) => Math.max(a, t.d), 0),
      fetchCount: fetches.length, fetches: fetches.map(f => f.url.split('?')[0]) };
  };
  // Eşdeğerlik: tam CP/Siparişler satırları, görsel eşlemesi ve ortak öncelik dizini (yükleme
  // zamanı değil İÇERİK). Tembel yükleme adayı da aynı noktaya zorlanır; hash'ler eşit olmalıdır.
  P.equivalence = async function () {
    const sha = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 20);
    const enc = (key, value) => value instanceof Date ? 'D:' + value.getTime() : value instanceof Set ? { $set: [...value] } : value instanceof Map ? { $map: [...value] } : typeof value === 'function' ? undefined : value;
    const dump = value => JSON.stringify(value, function (key, value) { const raw = this[key]; return raw instanceof Date ? 'D:' + (isNaN(raw) ? 'NaN' : raw.getTime()) : enc(key, value); });
    const result = { steps: {} };
    const step = async (name, fn) => { const s = performance.now(); try { result.steps[name] = await fn(); } catch (e) { result.steps[name] = 'ERR ' + (e && e.message || e); } result.steps[name + 'Ms'] = Math.round(performance.now() - s); };
    await step('cpLoad', () => ensureCpLoaded({ deferRender: true }));
    await step('ordersLoad', () => ensureOrdersLoaded({ deferRender: true }));
    await step('feature', async () => { await window.BLPerf.ensureFeature('cpAssistant'); return true; });
    await step('cpPriorities', () => scheduleUnifiedPrioritiesForTable('cp'));
    await step('priorityIndex', () => window.BLCpPriorityIndex.ensure());
    await new Promise(r => setTimeout(r, 1500));
    const cp = state.cp && state.cp.rows || [], orders = state.orders && state.orders.rows || [];
    result.cpRows = cp.length; result.ordersRows = orders.length;
    result.cpRowsHash = await sha(dump(cp));
    result.ordersRowsHash = await sha(dump(orders));
    result.cpKeyOrderHash = await sha(JSON.stringify(cp.slice(0, 500).map(r => Object.keys(r))));
    result.ordersKeyOrderHash = await sha(JSON.stringify(orders.slice(0, 500).map(r => Object.keys(r))));
    result.imagemapHash = await sha(dump(state.overrides && state.overrides.imagemap || null));
    result.overridesHash = await sha(dump(state.overrides || null));
    const probe = [];
    for (const row of orders.slice(0, 4000).concat(cp.slice(0, 4000))) probe.push(window.BLCpPriorityIndex.lookup(row['Order Code'], row['Model Name'], row['C.Code']));
    result.priorityLookupHash = await sha(dump(probe));
    result.priorityReady = window.BLCpPriorityIndex.ready();
    result.cpDateTypes = await sha(dump(cp.slice(0, 2000).map(r => Object.entries(r).filter(([, v]) => v instanceof Date).map(([k]) => k))));
    result.cpFilterHtmlHash = await sha(['cpFilters', 'ordersFilters'].map(id => { const el = document.getElementById(id); return el ? el.textContent : ''; }).join('\u0001'));
    return result;
  };
  P.visibleText = async function (selector) {
    const el = document.querySelector(selector); if (!el) return null;
    const text = el.innerText || '';
    return { length: text.length, hash: [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 20) };
  };
}

async function startVariant(variant) {
  const app = variant.app, { initializeBenchmarkState } = require(path.join(app, 'scripts/lib/startup-benchmark'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-e2e-boot-' + variant.name + '-'));
  const socket = net.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r));
  const port = socket.address().port; await new Promise(r => socket.close(r));
  const base = 'http://127.0.0.1:' + port, source = path.join(root, 'source');
  const generated = spawnSync(process.execPath, [path.join(app, 'scripts/generate-demo-data.js'), source, '--rows', String(rows), '--seed', '7'], { cwd: app, encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr); initializeBenchmarkState(root);
  const env = { ...process.env, BUYER_LOG_CENTRAL_IAM_ENABLED: '0', BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_AUTH_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_DATA_ROOT: path.join(root, 'app'), BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'), BUYER_LOG_LOCAL_DB: path.join(root, 'local/BuyerLogLocal.db'), BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'), BUYER_LOG_TEMP_ROOT: path.join(root, 'tmp') };
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, host: '127.0.0.1', sourceFolder: source, updates: { enabled: false } }));
  const log = fs.openSync(path.join(root, 'server.log'), 'a');
  const server = spawn(process.execPath, ['server/server.js'], { cwd: app, env, stdio: ['ignore', log, log] }); fs.closeSync(log);
  let cookie = '';
  const api = async (url, body) => {
    const response = await fetch(base + url, { method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(120000), headers: { cookie, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(response.ok, url + ': ' + response.status); return response;
  };
  let ready = false;
  for (let i = 0; i < 240; i++) { try { await api('/api/status'); ready = true; break; } catch (_) {} await delay(250); }
  assert.ok(ready, 'server did not start: ' + variant.name);
  const login = await api('/api/user-login', { userId: 'moderator', password: 'synthetic-perf-only-123', newPassword: 'synthetic-perf-only-123' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  const s = Date.now(); await api('/api/refresh', {});
  for (;;) { const status = await (await api('/api/refresh-status')).json(); if (!status.running) { assert.equal(status.error, null); break; } if (Date.now() - s > 900000) throw Error('refresh timeout'); await delay(250); }
  Object.assign(variant, { root, base, cookie, server });
  report.variants[variant.name] = { app, root, refreshColdMs: Date.now() - s, git: spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: app, encoding: 'utf8' }).stdout.trim(), dirty: spawnSync('git', ['status', '--porcelain', '--', 'public'], { cwd: app, encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).length };
  save(); console.log('variant', variant.name, JSON.stringify(report.variants[variant.name]));
}

async function runSample(variant, scenario, pair) {
  const sample = { variant: variant.name, scenario, pair, at: new Date().toISOString(), errors: [] };
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const split = variant.cookie.indexOf('='); await context.addCookies([{ name: variant.cookie.slice(0, split), value: variant.cookie.slice(split + 1), url: variant.base, httpOnly: true }]);
    await context.addInitScript(() => { localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'tr'); localStorage.setItem('bl.user.moderator.lcw_theme', 'light'); for (const key of ['bl.releaseNotes.lastSeenStable.v1', 'bl.user.moderator.bl.releaseNotes.lastSeenStable.v1']) localStorage.setItem(key, '99.0.0'); });
    await context.addInitScript(installPageProbe);
    const page = await context.newPage();
    page.on('pageerror', e => sample.errors.push(String(e.message).slice(0, 300)));
    await page.route('https://**', route => route.abort());
    const netLog = []; page.on('requestfinished', async req => { const at = Date.now(); try { const sz = await req.sizes(); netLog.push({ at, url: req.url().replace(variant.base, ''), type: req.resourceType(), bytes: sz.responseBodySize }); } catch (_) {} });
    const cdp = await context.newCDPSession(page); await cdp.send('Performance.enable');
    const heap = async () => { const { metrics } = await cdp.send('Performance.getMetrics'); return metrics.find(m => m.name === 'JSHeapUsedSize').value / 1048576; };
    let peakHeap = 0, sampling = true;
    const sampler = (async () => { while (sampling) { try { peakHeap = Math.max(peakHeap, await heap()); } catch (_) {} await delay(250); } })();

    const profiling = Boolean(profileOut) && scenario === 'settled';
    if (profiling) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 250 }); await cdp.send('Profiler.start'); }
    const s = Date.now();
    await page.goto(variant.base + '/?module=overview', { waitUntil: 'domcontentloaded', timeout: 180000 });
    sample.dclMs = Date.now() - s;
    await page.waitForSelector('[data-boot-continue]', { timeout: 600000 });
    sample.readyMs = Date.now() - s;
    await page.click('[data-boot-continue]');
    await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 600000 });
    sample.openMs = Date.now() - s;
    const openAt = Date.now();
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));
    const intent = tab => page.evaluate(([tab, selector]) => window.__boot.intent(tab, selector), [tab, ROW_SELECTOR[tab]]);
    const [mode, tab] = scenario.split('-');
    if (mode === 'early') sample.intent = await intent(tab);
    else if (mode === 'mid') { await delay(3000); sample.intent = await intent(tab); }
    // Sabit gözlem penceresi: perde kalkışından itibaren windowMs.
    await delay(Math.max(0, windowMs - (Date.now() - openAt)));
    const windowEnd = Date.now();
    if (profiling) { const { profile } = await cdp.send('Profiler.stop'); fs.writeFileSync(path.resolve(profileOut).replace(/(\.[a-z]+)?$/, '-' + variant.name + '-' + pair + '.cpuprofile'), JSON.stringify(profile)); }
    const snap = await page.evaluate(() => ({ now: Math.round(performance.now()), longTasks: window.__boot.longTasks.slice(), fetches: window.__boot.fetches.slice(), events: { ...window.__boot.events }, phases: Object.fromEntries(Object.entries(window.__boot.phases).map(([k, v]) => [k, Math.round(v.ms)])), perf: Object.fromEntries(Object.entries(window.BLPerf.snapshot()).map(([k, v]) => [k, [v.count, Math.round(v.totalMs), Math.round(v.maxMs)]])), marks: window.BLPerf.timeline().map(m => ({ n: m.name, at: Math.round(m.atMs), d: m.detail && m.detail.module || m.detail && m.detail.reason || undefined })), cp: Boolean(state.cp), orders: Boolean(state.orders), activeTab: document.body.dataset.activeTab }));
    const tasks = snap.longTasks;
    sample.window = { longTaskCount: tasks.length, longTaskTotalMs: tasks.reduce((a, t) => a + t.d, 0), longTaskMaxMs: tasks.reduce((a, t) => Math.max(a, t.d), 0), over200: tasks.filter(t => t.d >= 200).length,
      phases: snap.phases, phaseCpuMs: Object.values(snap.phases).reduce((a, b) => a + b, 0), jsonParseMs: ['cp.jsonParseMs', 'orders.jsonParseMs'].reduce((a, k) => a + (snap.perf[k] ? snap.perf[k][1] : 0), 0),
      fetchCount: snap.fetches.length, stateCp: snap.cp, stateOrders: snap.orders, warmupDoneMs: snap.events['bl:background-warmup-done'] ?? null, events: snap.events };
    const inWindow = netLog.filter(n => n.at <= windowEnd), byType = {};
    for (const n of inWindow) { const k = n.type; byType[k] = byType[k] || { count: 0, kb: 0 }; byType[k].count++; byType[k].kb += Math.round((n.bytes || 0) / 1024); }
    sample.window.requests = inWindow.length; sample.window.requestKb = Math.round(inWindow.reduce((a, n) => a + (n.bytes || 0), 0) / 1024); sample.window.byType = byType;
    sample.window.topFetch = inWindow.filter(n => n.type === 'fetch').sort((a, b) => b.bytes - a.bytes).slice(0, 8).map(n => ({ url: n.url.slice(0, 70), kb: Math.round(n.bytes / 1024) }));
    sample.window.peakHeapMiB = Math.round(peakHeap);
    sample.detail = { perf: snap.perf, longTasks: tasks, marks: snap.marks, fetches: snap.fetches.map(f => [f.s, f.e, f.url.split('?')[0]]) };
    if (mode === 'settled') {
      // Hazırlık bitmeden niyet ölçülmez (en çok 60 sn); pencere uzunluğu bundan bağımsızdır.
      await page.waitForFunction(() => window.__boot.events['bl:background-warmup-done'] != null, null, { timeout: 60000 }).catch(() => sample.errors.push('warmup-done timeout'));
      await delay(1500);
      await cdp.send('HeapProfiler.collectGarbage'); sample.window.heapAfterGcMiB = Math.round(await heap());
      sample.intents = {};
      for (const tab of ['cp', 'orders', 'koleksiyon']) sample.intents[tab] = await intent(tab);
      sample.views = { cp: await page.evaluate(() => window.__boot.visibleText('#cpTable tbody')), orders: await page.evaluate(() => window.__boot.visibleText('#ordersTable tbody')) };
      sample.equivalence = await page.evaluate(() => window.__boot.equivalence());
      await cdp.send('HeapProfiler.collectGarbage'); sample.heapFullyLoadedMiB = Math.round(await heap());
    }
    sample.peakHeapMiB = Math.round(peakHeap);
    sampling = false; await sampler;
  } catch (error) { sample.errors.push(String(error && error.stack || error).slice(0, 600)); }
  finally { await browser.close().catch(() => {}); }
  report.samples.push(sample); save();
  const w = sample.window || {}, i = sample.intent || (sample.intents && sample.intents.cp) || {};
  console.log([pair, variant.name, scenario].join(' '), 'ready', sample.readyMs, 'open', sample.openMs, 'LT', w.longTaskCount, w.longTaskTotalMs, w.longTaskMaxMs, 'req', w.requests, w.requestKb + 'kb', 'peak', w.peakHeapMiB, 'warm', w.warmupDoneMs, 'phase', w.phaseCpuMs, JSON.stringify(w.phases),
    sample.intent ? 'row ' + i.rowMs + ' settle ' + i.settledMs : sample.intents ? 'rows ' + ['cp', 'orders', 'koleksiyon'].map(t => sample.intents[t].rowMs).join('/') : '', sample.errors.length ? 'ERR ' + sample.errors[0] : '');
  return sample;
}

(async () => {
  for (const variant of variants) await startVariant(variant);
  for (let pair = 1; pair <= pairs; pair++) {
    // Dönüşümlü sıra: tek çiftlerde ilk değişken önce, çift çiftlerde sonra (sıra etkisi dengelenir).
    const order = pair % 2 ? variants : [...variants].reverse();
    for (const scenario of scenarios) for (const variant of order) await runSample(variant, scenario, pair);
  }
  report.status = 'passed';
})().catch(e => { report.status = 'failed'; report.error = String(e && e.stack || e); console.error(e); process.exitCode = 1; }).finally(() => {
  report.finishedAt = new Date().toISOString(); save();
  for (const variant of variants) if (variant.server) variant.server.kill('SIGTERM');
  console.log('Report:', out);
});
