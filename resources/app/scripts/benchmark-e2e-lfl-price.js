'use strict';
// Akış D (2026-12-06 hızlandırma): LFL · Fiyat & Üretici Analizi · Üreticiler ilk/tekrar açılış ölçümü
// ve çıktı eşdeğerlik hash'leri. benchmark-e2e-baseline.js ile aynı izole sentetik kurulum ve aynı
// P.measure ölçütü (firstFrame / settled / uzun görev). A/B için aynı betik iki kökte dönüşümlü koşar:
//   node scripts/benchmark-e2e-lfl-price.js --app-root <main>/resources/app --rows 30000 --out a.json [--profile]
// Eşdeğerlik: LFL Excel çalışma kitabı (özet/KPI, kırılım tablosu, senaryolar, güncel/kıyas detay
// satırları) ve görünen metin; TR/EN, Fisher/Ağırlıklı yöntem, ülke filtresi varyantları. Fiyat &
// Üretici Analizi modeli (JSON) + görünen metin (TR/EN, para birimi). Üreticiler görünen metni.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const app = path.resolve(arg('--app-root', path.join(__dirname, '..'))), rows = Number(arg('--rows', 30000)), out = path.resolve(arg('--out', 'lfl-price.json'));
const withProfile = process.argv.includes('--profile'), skipHashes = process.argv.includes('--no-hash');
const { initializeBenchmarkState } = require(path.join(app, 'scripts/lib/startup-benchmark'));
const delay = ms => new Promise(r => setTimeout(r, ms));
const report = { app, rows, startedAt: new Date().toISOString(), server: {}, transitions: [], hashes: {}, errors: [] };
const save = () => fs.writeFileSync(out, JSON.stringify(report, null, 2));
let server, browser;
const sha = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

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
  // benchmark-e2e-baseline.js P.measure ile aynı tanım.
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
    let settledAt = null, timedOut = false;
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
      if (now - t0 > timeoutMs) { timedOut = true; settledAt = last; break; }
      await new Promise(r => setTimeout(r, 50));
    }
    mo.disconnect();
    const tasks = P.longTasks.slice(ltStart).filter(t => t.s + t.d >= t0);
    const fetches = P.fetches.slice(fStart);
    return { label, syncMs: Math.round(syncMs), firstFrameMs: Math.round(firstFrameMs), settledMs: Math.round(settledAt - t0), timedOut, holds, actionError,
      longTaskCount: tasks.length, longTaskTotalMs: Math.round(tasks.reduce((a, t) => a + t.d, 0)), longTaskMaxMs: Math.round(tasks.reduce((a, t) => Math.max(a, t.d), 0)),
      longTasks: tasks.map(t => Math.round(t.d)), mutations, fetchCount: fetches.length, fetchBytes: fetches.reduce((a, f) => a + (f.bytes || 0), 0),
      fetchTop: fetches.map(f => ({ url: f.url, ms: f.e ? Math.round(f.e - f.s) : null, kb: f.bytes ? Math.round(f.bytes / 1024) : null })).sort((a, b) => (b.ms || 0) - (a.ms || 0)).slice(0, 4),
      domNodes: document.getElementsByTagName('*').length, activeTab: document.body.dataset.activeTab };
  };
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-e2e-lfl-'));
  report.root = root;
  const socket = net.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r));
  const port = socket.address().port; await new Promise(r => socket.close(r));
  const base = 'http://127.0.0.1:' + port, source = path.join(root, 'source');
  const generated = spawnSync(process.execPath, [path.join(app, 'scripts/generate-demo-data.js'), source, '--rows', String(rows), '--seed', '7'], { cwd: app, encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr); initializeBenchmarkState(root);
  const env = { ...process.env, BUYER_LOG_CENTRAL_IAM_ENABLED: '0', BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_AUTH_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_DATA_ROOT: path.join(root, 'app'), BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'), BUYER_LOG_LOCAL_DB: path.join(root, 'local/BuyerLogLocal.db'), BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'), BUYER_LOG_TEMP_ROOT: path.join(root, 'tmp') };
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, host: '127.0.0.1', sourceFolder: source, updates: { enabled: false } }));
  const log = fs.openSync(path.join(root, 'server.log'), 'a');
  server = spawn(process.execPath, ['server/server.js'], { cwd: app, env, stdio: ['ignore', log, log] }); fs.closeSync(log);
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
  const s = Date.now(); await api('/api/refresh', {});
  for (;;) { const status = await (await api('/api/refresh-status')).json(); if (!status.running) { assert.equal(status.error, null); break; } if (Date.now() - s > 900000) throw Error('refresh timeout'); await delay(250); }
  report.server.refreshColdMs = Date.now() - s;
  console.log('server', JSON.stringify(report.server));

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const split = cookie.indexOf('='); await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: base, httpOnly: true }]);
  await context.addInitScript(() => { localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'tr'); localStorage.setItem('bl.user.moderator.lcw_theme', 'light'); for (const key of ['bl.releaseNotes.lastSeenStable.v1', 'bl.user.moderator.bl.releaseNotes.lastSeenStable.v1']) localStorage.setItem(key, '99.0.0'); });
  await context.addInitScript(installPageProbe);
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push(e.message));
  await page.route('https://**', route => route.abort());
  const cdp = await context.newCDPSession(page);
  const profiles = report.profiles = {};
  const summarize = (profile, label) => {
    const self = new Map(), nodes = new Map(profile.nodes.map(n => [n.id, n])), parent = new Map(), incl = new Map();
    for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
    const key = f => (f.functionName || '(anon)') + ' ' + (f.url || '').replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '') + ':' + (f.lineNumber + 1);
    let total = 0;
    profile.samples.forEach((id, i) => {
      const dt = (profile.timeDeltas[i] || 0) / 1000, cf = nodes.get(id).callFrame;
      if (['(idle)', '(program)'].includes(cf.functionName)) return;
      total += dt; self.set(key(cf), (self.get(key(cf)) || 0) + dt);
      const seen = new Set();
      for (let cur = id; cur !== undefined; cur = parent.get(cur)) { const k = key(nodes.get(cur).callFrame); if (seen.has(k)) continue; seen.add(k); incl.set(k, (incl.get(k) || 0) + dt); }
    });
    const top = (m, n) => [...m].sort((x, y) => y[1] - x[1]).slice(0, n).map(([k, v]) => Math.round(v) + 'ms ' + k);
    profiles[label] = { totalMs: Math.round(total), selfTop: top(self, 30), inclusiveTop: top(incl, 60) };
  };
  const prof = async (label, fn) => {
    if (!withProfile) return fn();
    await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 250 }); await cdp.send('Profiler.start');
    const r = await fn(); const { profile } = await cdp.send('Profiler.stop'); summarize(profile, label); if (process.env.BL_DUMP_DIR) { fs.mkdirSync(process.env.BL_DUMP_DIR, { recursive: true }); fs.writeFileSync(path.join(process.env.BL_DUMP_DIR, label.replace(/[^a-z0-9]+/gi, '-') + '.cpuprofile'), JSON.stringify(profile)); } return r;
  };
  await page.goto(base + '/?module=overview', { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForSelector('[data-boot-continue]', { timeout: 600000 }); await page.click('[data-boot-continue]');
  await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 600000 });
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));
  await delay(20000);
  const sw = (label, tab) => page.evaluate(([label, tab]) => window.__e2e.measure(label, () => { switchTab(tab); }, { rootSelector: '#view-' + tab, timeoutMs: 60000 }), [label, tab]);
  for (const [label, tab] of [['first:lfl', 'lfl'], ['first:priceanalysis', 'priceanalysis'], ['first:manufacturers', 'manufacturers'], ['repeat:lfl', 'lfl'], ['repeat:priceanalysis', 'priceanalysis']]) {
    const r = await prof(label, () => sw(label, tab)); report.transitions.push(r); save();
    console.log(label, r.settledMs, 'ff', r.firstFrameMs, 'lt', r.longTaskTotalMs, 'max', r.longTaskMaxMs, JSON.stringify(r.longTasks));
    await delay(1500);
  }
  // /api/lfl sunucu süresi: tarayıcının ilk isteğinden SONRA (ilk açılış soğuk kalır); sıcak tekrarlar.
  for (const label of ['apiLflWarm1Ms', 'apiLflWarm2Ms', 'apiLflWarm3Ms']) { const t = Date.now(); const r = await api('/api/lfl'); const buf = Buffer.from(await r.arrayBuffer()); report.server[label] = Date.now() - t; report.server.apiLflBytes = buf.length; report.hashes.apiLfl = sha(buf.toString('utf8').replace(/"loadedAt":"[^"]*"/g, '').replace(/"version":"[0-9a-f]{24}"/g, '').split(root).join('<root>')); }
  console.log('server', JSON.stringify(report.server));
  report.rendererHeapMiB = await page.evaluate(() => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null);

  if (!skipHashes) {
    // ---------- Eşdeğerlik ----------
    await page.evaluate(async () => { await window.BLPerf.ensureLibrary('xlsx'); });
    const scrub = text => String(text).split(root).join('<root>').replace(/\d{2}\.\d{2}\.\d{2,4}[ ,]+\d{2}:\d{2}(:\d{2})?/g, '<ts>').replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g, '<iso>');
    const lflSnap = async label => {
      await delay(400);
      const data = await page.evaluate(() => {
        let captured = null; const original = XLSX.writeFile; XLSX.writeFile = wb => { captured = wb; };
        try { document.getElementById('lflExportBtn').click(); } finally { XLSX.writeFile = original; }
        const sheets = captured ? captured.SheetNames.map(name => [name, XLSX.utils.sheet_to_json(captured.Sheets[name], { header: 1, raw: true, defval: null })]) : null;
        const view = document.getElementById('view-lfl');
        return { workbook: JSON.stringify(sheets), text: view ? view.innerText : '' };
      });
      report.hashes['lfl:' + label] = { workbook: sha(scrub(data.workbook)), text: sha(scrub(data.text)), workbookBytes: data.workbook.length, textBytes: data.text.length };
      if (process.env.BL_DUMP_DIR) { fs.mkdirSync(process.env.BL_DUMP_DIR, { recursive: true }); fs.writeFileSync(path.join(process.env.BL_DUMP_DIR, `lfl-${label}.json`), scrub(data.workbook)); fs.writeFileSync(path.join(process.env.BL_DUMP_DIR, `lfl-${label}.txt`), scrub(data.text)); }
    };
    const psaSnap = async label => {
      await delay(400);
      const data = await page.evaluate(() => {
        const seen = new WeakSet();
        const json = JSON.stringify(window.BLPriceSupplierAnalysis.model, (k, v) => { if (k === 'row' || k === 'raw') return undefined; if (v instanceof Set) return [...v]; if (v instanceof Map) return [...v]; if (v && typeof v === 'object') { if (seen.has(v)) return '[ref]'; seen.add(v); } return v; });
        const root = document.getElementById('view-priceanalysis');
        return { model: json || '', text: root ? root.innerText : '' };
      });
      report.hashes['psa:' + label] = { model: sha(scrub(data.model)), text: sha(scrub(data.text)), modelBytes: data.model.length };
      if (process.env.BL_DUMP_DIR) fs.writeFileSync(path.join(process.env.BL_DUMP_DIR, `psa-${label}.txt`), scrub(data.text));
    };
    await page.evaluate(() => switchTab('lfl')); await delay(1500);
    await lflSnap('tr-fisher');
    await page.evaluate(() => document.querySelector('[data-lfl-method="weighted"]').click()); await lflSnap('tr-weighted');
    await page.evaluate(() => document.querySelector('[data-lfl-method="fisher"]').click());
    // Ülke filtresi: ilk iki seçenek.
    await page.evaluate(() => { document.getElementById('lflDimBtn_country').click(); });
    await delay(300);
    await page.evaluate(() => { const boxes = [...document.querySelectorAll('#lflDimPanel_country .lflDimCheck')]; boxes.slice(0, 2).forEach(b => { b.checked = true; b.dispatchEvent(new Event('change')); }); document.body.click(); });
    await lflSnap('tr-country2');
    await page.evaluate(() => { document.getElementById('lflDimBtn_classification').click(); });
    await delay(300);
    await page.evaluate(() => { const boxes = [...document.querySelectorAll('#lflDimPanel_classification .lflDimCheck')]; boxes.slice(0, 3).forEach(b => { b.checked = true; b.dispatchEvent(new Event('change')); }); document.body.click(); });
    await lflSnap('tr-country2-class3');
    await page.evaluate(() => applyLanguage('en')); await delay(800); await lflSnap('en-country2-class3');
    await page.evaluate(() => document.querySelector('[data-lfl-method="weighted"]').click()); await lflSnap('en-weighted-country2-class3');
    await page.evaluate(() => { document.querySelector('[data-lfl-method="fisher"]').click(); document.getElementById('lflResetBtn').click(); }); await lflSnap('en-reset');
    await page.evaluate(() => applyLanguage('tr')); await delay(800); await lflSnap('tr-reset');
    // Fiyat & Üretici Analizi
    await page.evaluate(() => switchTab('priceanalysis')); await delay(1500);
    await psaSnap('tr');
    const tabs = await page.evaluate(() => [...document.querySelectorAll('[data-ps-tab]')].map(b => b.dataset.psTab));
    for (const tab of tabs) { await page.evaluate(tab => document.querySelector(`[data-ps-tab="${tab}"]`).click(), tab); await psaSnap('tr-tab-' + tab); }
    const currencies = await page.evaluate(() => { const sel = document.querySelector('[data-ps="currency"]'); return sel ? [...sel.options].map(o => o.value) : []; });
    for (const code of currencies) { await page.evaluate(code => { const sel = document.querySelector('[data-ps="currency"]'); sel.value = code; sel.dispatchEvent(new Event('change', { bubbles: true })); }, code); await psaSnap('tr-cur-' + code); }
    await page.evaluate(() => applyLanguage('en')); await delay(800); await psaSnap('en');
    await page.evaluate(() => applyLanguage('tr')); await delay(800);
    await page.evaluate(() => switchTab('manufacturers')); await delay(1500);
    const mtext = await page.evaluate(() => document.getElementById('view-manufacturers')?.innerText || '');
    report.hashes['manufacturers:tr'] = { text: sha(scrub(mtext)), textBytes: mtext.length };
  }
  report.status = 'passed';
})().catch(e => { report.status = 'failed'; report.error = String(e && e.stack || e); console.error(e); process.exitCode = 1; }).finally(async () => {
  report.finishedAt = new Date().toISOString(); save();
  try { await browser?.close(); } catch (_) {}
  if (server) server.kill('SIGTERM');
  try { if (report.root) fs.rmSync(report.root, { recursive: true, force: true }); } catch (_) {}
  console.log('Report:', out);
});
