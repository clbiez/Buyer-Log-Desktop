'use strict';
// Akış B (tablo çizimi) ölçümü — 2026-12-06 uçtan uca hızlandırma çalışması. Yalnız sentetik veri, izole kök.
// benchmark-e2e-baseline.js ile aynı kurulum ve aynı ölçüt tanımı (firstFrame/settled/longTask); kapsam yalnız
// CP ve Siparişler: ilk açılış, N tekrar dönüş, arama, kaydırma, sıralama, seçim. Her adımdan sonra tablo
// DOM'unun SHA-256 özeti alınır (Main/aday eşdeğerliği). --trace ile adım başına ana iş parçacığı dökümü
// (betik / stil / layout / paint / GC) yazılır; iz açıkken süreler şişer, kabul ölçümünde KULLANILMAZ.
//   node scripts/benchmark-e2e-table-render.js --app-root <kök>/resources/app --rows 30000 --repeats 5 --out /tmp/a.json
// --mode first : yalnız ilk CP/Siparişler açılışı + sütun şeması çözümleme süresi (kısa koşu; çok örnek için).
// --mode all   : sayfa boyutu "Tümü" (sanal pencere): dönüş, pencere değiştiren kaydırma, sıralama.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net'), crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const flag = name => process.argv.includes(name);
const app = path.resolve(arg('--app-root', path.join(__dirname, '..'))), rows = Number(arg('--rows', 30000)), out = path.resolve(arg('--out', 'table-render.json'));
const repeats = Number(arg('--repeats', 5)), traceOn = flag('--trace'), dumpDir = arg('--dump-html', ''), mode = arg('--mode', 'default');
const { initializeBenchmarkState } = require(path.join(app, 'scripts/lib/startup-benchmark'));
const delay = ms => new Promise(r => setTimeout(r, ms));
const report = { app, rows, repeats, mode, trace: traceOn, startedAt: new Date().toISOString(), server: {}, steps: [], errors: [] };
const save = () => fs.writeFileSync(out, JSON.stringify(report, null, 2));
let server, browser;

function installPageProbe() {
  const P = window.__e2e = { longTasks: [], inflight: 0, lastNetAt: 0, fetches: [] };
  try { new PerformanceObserver(list => { for (const t of list.getEntries()) P.longTasks.push({ s: t.startTime, d: t.duration }); }).observe({ type: 'longtask', buffered: true }); } catch (_) {}
  const nativeFetch = window.fetch;
  window.fetch = function (input) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const rec = { url: String(url).replace(location.origin, '').slice(0, 120), s: performance.now(), e: null };
    try { const body = arguments[1] && arguments[1].body; if (typeof body === 'string' && body.length < 100000) { const b = JSON.parse(body), o = b.offset !== undefined ? b.offset : b.query && b.query.offset; if (o !== undefined) rec.off = o; } } catch (_) {}
    P.fetches.push(rec); P.inflight++;
    const done = () => { rec.e = performance.now(); P.inflight--; P.lastNetAt = rec.e; };
    return nativeFetch.apply(this, arguments).then(r => { done(); return r; }, e => { done(); throw e; });
  };
  // benchmark-e2e-baseline.js P.measure ile aynı tanım (ilk kare, 600 ms sakinlik, uzun görevler).
  P.measure = async function (label, action, { rootSelector = 'main', quietMs = 600, timeoutMs = 20000 } = {}) {
    const ltStart = P.longTasks.length, fStart = P.fetches.length;
    let lastMutation = 0, mutations = 0;
    const root = document.querySelector(rootSelector) || document.body;
    const mo = new MutationObserver(list => { lastMutation = performance.now(); mutations += list.length; });
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    const clicked = new WeakSet();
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
        if (button && button.getClientRects().length && !clicked.has(button)) { clicked.add(button); button.click(); }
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
    return { label, t0: performance.timeOrigin + t0, syncMs: Math.round(syncMs), firstFrameMs: Math.round(firstFrameMs), settledMs: Math.round(settledAt - t0), timedOut, actionError,
      longTaskCount: tasks.length, longTaskTotalMs: Math.round(tasks.reduce((a, t) => a + t.d, 0)), longTaskMaxMs: Math.round(tasks.reduce((a, t) => Math.max(a, t.d), 0)),
      longTasks: tasks.map(t => [Math.round(t.s - t0), Math.round(t.d)]), mutations, fetchCount: fetches.length, fetches: fetches.map(f => f.url.replace(/\?.*$/, '')),
      domNodes: document.getElementsByTagName('*').length, activeTab: document.body.dataset.activeTab };
  };
  // Akış J: sanal gövde boyama sayacı (yalnız --mode all kaydırma adımları). Gövdeye satır ekleyen her mutasyon
  // geri çağrısı bir boyamadır; görünür alandaki bekleyen (aria-busy) satır sayısı yerleşim okumadan, boyamanın kendi
  // yazdığı kaydırma konumu (_blScrollTop) ve satır yüksekliğiyle hesaplanır (ölçüm ürün koduna yerleşim yükü eklemez).
  P.watchPaints = function (sel) {
    const table = document.querySelector(sel), host = table.closest('.tablewrap') || table.parentElement, viewportH = host.clientHeight;
    const log = P.paintLog = [];
    if (P.paintObserver) P.paintObserver.disconnect();
    P.paintObserver = new MutationObserver(records => {
      if (!records.some(r => r.target.tagName === 'TBODY' && r.addedNodes.length)) return;
      const tb = table.tBodies[0], vs = tb && tb._virtualState, rowH = (vs && vs.rowHeight) || 26, top = host._blScrollTop || 0;
      const first = Math.floor(top / rowH), last = Math.ceil((top + viewportH) / rowH);
      let idx = vs ? vs.renderedStart : 0, rows = 0, busyAny = 0, busyVisible = 0;
      for (const tr of tb.rows) { if (tr.classList.contains('virtualSpacerRow')) continue; rows++; if (tr.querySelector('td[aria-busy]')) { busyAny++; if (idx >= first && idx < last) busyVisible++; } idx++; }
      log.push({ t: performance.now(), rows, busyAny, busyVisible, start: vs ? vs.renderedStart : -1 });
    });
    P.paintObserver.observe(table, { childList: true, subtree: true });
  };
  P.stopPaints = function (t0) {
    if (P.paintObserver) P.paintObserver.disconnect(); P.paintObserver = null;
    const log = P.paintLog || [];
    const clearAt = key => { if (!log.length || !log[0][key]) return 0; const hit = log.find(e => !e[key]); return hit ? Math.round(hit.t - t0) : null; };
    return { count: log.length, busyPaints: log.filter(e => e.busyAny).length, blankVisibleMs: clearAt('busyVisible'), blankAnyMs: clearAt('busyAny'),
      log: log.map(e => [Math.round(e.t - t0), e.rows, e.busyAny, e.busyVisible, e.start]),
      // Okuma modeli pencere istekleri: [offset, başlangıç, bitiş] (t0'a göre ms).
      windows: P.fetches.filter(f => f.s >= t0 && f.off !== undefined).map(f => [f.off, Math.round(f.s - t0), f.e == null ? null : Math.round(f.e - t0)]) };
  };
  // Tablo durumunun eşdeğerlik görüntüsü: tablo HTML'i + kaydırma konumu + sayaç satırı + işaretli kutular.
  P.snapshot = function (tableId) {
    const table = document.getElementById(tableId);
    if (!table) return null;
    let scroller = table; while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    const section = table.closest('section');
    const live = [...table.querySelectorAll('input[type=checkbox]')].map(c => (c.checked ? '1' : '0') + (c.indeterminate ? 'i' : '')).join('');
    return { html: table.outerHTML, checks: live, scrollTop: scroller ? Math.round(scroller.scrollTop) : null, scrollLeft: scroller ? Math.round(scroller.scrollLeft) : null,
      tr: table.querySelectorAll('tbody tr').length, th: table.querySelectorAll('thead tr.colRow th').length,
      countLine: (section && section.querySelector('.countLine, [id$=CountLine], [id$=Count]') || {}).textContent || '',
      frozen: table.querySelectorAll('.frozenCol, .freezeLeft, [data-frozen]').length,
      headerTop: Math.round(table.tHead ? table.tHead.getBoundingClientRect().top : -1), firstRowText: (table.tBodies[0] && table.tBodies[0].rows[0] || {}).textContent || '' };
  };
}

// Ana iş parçacığı olaylarını öz süreye göre sınıflandırır (iç içe olaylarda süre en içteki sınıfa yazılır).
const TRACE_CLASS = {
  UpdateLayoutTree: 'style', RecalculateStyles: 'style', ParseAuthorStyleSheet: 'style', ScheduleStyleRecalculation: 'style',
  Layout: 'layout', UpdateLayerTree: 'paint', PrePaint: 'paint', Paint: 'paint', PaintImage: 'paint', Layerize: 'paint', Commit: 'paint', CompositeLayers: 'paint', UpdateLayer: 'paint',
  MajorGC: 'gc', MinorGC: 'gc', 'V8.GC_MARK_COMPACTOR': 'gc', 'V8.GC_SCAVENGER': 'gc', 'BlinkGC.AtomicPhase': 'gc', 'V8.GCFinalizeMC': 'gc', 'V8.GCScavenger': 'gc', 'V8.GCCompactor': 'gc', 'V8.GCIncrementalMarking': 'gc',
  FunctionCall: 'script', EvaluateScript: 'script', EventDispatch: 'script', TimerFire: 'script', FireAnimationFrame: 'script', RunMicrotasks: 'script', 'v8.callFunction': 'script', FireIdleCallback: 'script', XHRReadyStateChange: 'script',
  ParseHTML: 'parse', HitTest: 'layout', IntersectionObserverController: 'script',
};
function summarizeTrace(events, startTs, endTs) {
  const renderer = events.find(e => e.name === 'thread_name' && e.args && e.args.name === 'CrRendererMain' && events.some(x => x.pid === e.pid && x.name === 'FunctionCall'));
  if (!renderer) return null;
  const main = events.filter(e => e.pid === renderer.pid && e.tid === renderer.tid && e.ph === 'X' && e.ts + (e.dur || 0) >= startTs && e.ts <= endTs).sort((a, b) => a.ts - b.ts || (b.dur || 0) - (a.dur || 0));
  const totals = {}, stack = [];
  const add = (cls, us) => { totals[cls] = (totals[cls] || 0) + us; };
  const close = until => { while (stack.length && stack[stack.length - 1].end <= until) { const top = stack.pop(); if (top.cls) add(top.cls, top.self); } };
  for (const e of main) {
    const s = Math.max(e.ts, startTs), end = Math.min(e.ts + (e.dur || 0), endTs); if (end <= s) continue;
    close(s);
    const cls = TRACE_CLASS[e.name] || null, parent = stack[stack.length - 1];
    const effective = cls || (parent && parent.cls) || null;
    if (parent) parent.self -= Math.min(end, parent.end) - s;
    stack.push({ end, cls: effective, self: end - s });
  }
  close(Infinity);
  const outMs = {}; for (const [k, v] of Object.entries(totals)) outMs[k] = Math.round(v / 100) / 10;
  outMs.forcedLayoutInScript = Math.round(main.filter(e => (e.name === 'Layout' || e.name === 'UpdateLayoutTree') && main.some(p => p !== e && (p.name === 'FunctionCall' || p.name === 'EvaluateScript' || p.name === 'TimerFire' || p.name === 'FireAnimationFrame' || p.name === 'RunMicrotasks') && p.ts <= e.ts && p.ts + p.dur >= e.ts + e.dur)).reduce((a, e) => a + e.dur, 0) / 100) / 10;
  return outMs;
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-e2e-table-'));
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
  const api = async (url, body) => {
    const response = await fetch(base + url, { method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(120000), headers: { cookie, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(response.ok, url + ': ' + response.status); return response;
  };
  let ready = false;
  for (let i = 0; i < 240; i++) { try { await api('/api/status'); ready = true; break; } catch (_) {} await delay(250); }
  assert.ok(ready, 'server did not start');
  const login = await api('/api/user-login', { userId: 'moderator', password: 'synthetic-perf-only-123', newPassword: 'synthetic-perf-only-123' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  let t = Date.now(); await api('/api/refresh', {});
  for (;;) { const status = await (await api('/api/refresh-status')).json(); if (!status.running) { assert.equal(status.error, null); break; } if (Date.now() - t > 900000) throw Error('refresh timeout'); await delay(250); }
  report.server.refreshColdMs = Date.now() - t; save();

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const split = cookie.indexOf('='); await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: base, httpOnly: true }]);
  await context.addInitScript(() => { localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'tr'); localStorage.setItem('bl.user.moderator.lcw_theme', 'light'); for (const key of ['bl.releaseNotes.lastSeenStable.v1', 'bl.user.moderator.bl.releaseNotes.lastSeenStable.v1']) localStorage.setItem(key, '99.0.0'); });
  await context.addInitScript(installPageProbe);
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push(e.message));
  await page.route('https://**', route => route.abort());
  const cdp = await context.newCDPSession(page);

  await page.goto(base + '/?module=overview', { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForSelector('[data-boot-continue]', { timeout: 600000 });
  await page.click('[data-boot-continue]');
  await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 600000 });
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));
  await page.evaluate(() => window.__e2e.measure('post-boot-settle', () => {}, { timeoutMs: 30000, quietMs: 1500 }));

  const traced = async fn => {
    if (!traceOn) return { result: await fn(), trace: null };
    const events = [];
    const onData = e => events.push(...e.value);
    cdp.on('Tracing.dataCollected', onData);
    await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8', 'blink.user_timing', '__metadata'] } });
    const result = await fn();
    const done = new Promise(r => cdp.once('Tracing.tracingComplete', r));
    await cdp.send('Tracing.end'); await done; cdp.off('Tracing.dataCollected', onData);
    return { result, events };
  };
  const tableOf = { cp: 'cpTable', orders: 'ordersTable' };
  // --gc-between (akış J tanısı): her adımdan önce, ölçüm penceresi DIŞINDA çöp toplama zorlanır; önceki adımdan
  // taşınan yığın durumunun sonraki adımlara etkisini ayırmak için. Kabul ölçümünde kullanılmaz.
  const gcBetween = flag('--gc-between'); if (gcBetween) await cdp.send('HeapProfiler.enable');
  const record = async (label, tab, run) => {
    if (gcBetween) { for (let i = 0; i < 2; i++) await cdp.send('HeapProfiler.collectGarbage'); await delay(200); }
    const { result, events } = await traced(run);
    const r = result || { label, crash: true };
    // İz, adımın tamamını (eylem + yerleşme beklemesi) kapsar; öz süreler sınıf bazında toplanır.
    if (events) r.trace = summarizeTrace(events, 0, Infinity);
    delete r.t0;
    const snap = tab ? await page.evaluate(id => window.__e2e.snapshot(id), tableOf[tab]) : null;
    if (snap) {
      r.hash = crypto.createHash('sha256').update(snap.html).digest('hex').slice(0, 16);
      // Görünür eşdeğerlik: görünmeyen (visibility:hidden) grup etiketinin artık konum stili özetten çıkarılır.
      // Main bu stili yalnız yeniden çizimde sıfırlar; etiket görünür olunca başlık takibi yeniden yazar.
      r.visibleHash = crypto.createHash('sha256').update(snap.html.replace(/(<span class="blGroupFollowLabel" style=")[^"]*visibility: hidden;"/g, '$1visibility: hidden;"')).digest('hex').slice(0, 16);
      // Sütun başlığının sticky üst sınırı (grup satırı yüksekliği) Main'de de 30/31 px arasında oynar: ölçüm karesi
      // grup etiketinin sarılmasından önce ya da sonra çalışabilir. Değer ayrıca kaydedilir, yapısal özet onsuz alınır.
      r.colTop = [...new Set((snap.html.match(/<th [^>]*style="top: [^"]*"/g) || []).map(m => /top: ([^;"]*)/.exec(m)[1]))].join(',');
      r.structHash = crypto.createHash('sha256').update(snap.html.replace(/(<span class="blGroupFollowLabel" style=")[^"]*visibility: hidden;"/g, '$1visibility: hidden;"').replace(/(<th [^>]*style="top: )[^;"]*/g, '$1*')).digest('hex').slice(0, 16);
      r.stateHash = crypto.createHash('sha256').update(JSON.stringify([snap.checks, snap.scrollTop, snap.scrollLeft, snap.countLine, snap.headerTop])).digest('hex').slice(0, 16);
      r.snap = { tr: snap.tr, th: snap.th, htmlBytes: snap.html.length, scrollTop: snap.scrollTop, scrollLeft: snap.scrollLeft, headerTop: snap.headerTop, countLine: snap.countLine.slice(0, 80), firstRow: snap.firstRowText.slice(0, 60) };
      if (dumpDir) { fs.mkdirSync(dumpDir, { recursive: true }); fs.writeFileSync(path.join(dumpDir, label.replace(/[^\w.-]+/g, '_') + '.html', ), snap.html); }
    }
    report.steps.push(r); save();
    console.log(label, 'sync', r.syncMs, 'first', r.firstFrameMs, 'settled', r.settledMs, 'LT', r.longTaskTotalMs, '/', r.longTaskMaxMs, JSON.stringify(r.longTasks), 'fetch', r.fetchCount, r.hash || '', r.visibleHash || '', r.stateHash || '', r.trace ? JSON.stringify(r.trace) : '', r.paint ? 'paint ' + JSON.stringify({ n: r.paint.count, busy: r.paint.busyPaints, blankVis: r.paint.blankVisibleMs, blankAny: r.paint.blankAnyMs, log: r.paint.log }) : '', r.timedOut ? 'TIMEOUT' : '', r.actionError || '');
    return r;
  };
  const sw = (tab, label) => record(label + ':' + tab, tableOf[tab] ? tab : null, () => page.evaluate(([tab, label]) => window.__e2e.measure(label + ':' + tab, () => { switchTab(tab); }, { rootSelector: '#view-' + tab, timeoutMs: 90000 }), [tab, label]));
  const interact = (tab, label, fn, fnArg) => record(tab + ':' + label, tab, () => page.evaluate(([label, src, fnArg]) => window.__e2e.measure(label, () => (0, eval)('(' + src + ')')(fnArg), { rootSelector: 'main' }), [tab + ':' + label, fn.toString(), fnArg]));
  // interact ile aynı ölçüm; ek olarak gövde boyama sayısı ve bekleyen satır (boş kalma) süresi (akış J).
  const interactPaint = (tab, label, fn, fnArg, tableSel) => record(tab + ':' + label, tab, () => page.evaluate(([label, src, fnArg, sel]) => { const P = window.__e2e; P.watchPaints(sel); const t0 = performance.now(); return P.measure(label, () => (0, eval)('(' + src + ')')(fnArg), { rootSelector: 'main' }).then(r => { r.paint = P.stopPaints(t0); return r; }); }, [tab + ':' + label, fn.toString(), fnArg, tableSel]));
  const typeSearch = ([id, value]) => { const el = document.getElementById(id); el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
  const scrollTable = ([sel, px]) => { const table = document.querySelector(sel); let el = table; while (el && !(el.scrollHeight > el.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement; if (!el) throw Error('no scroller'); el.scrollTop += px; };
  const scrollTableX = ([sel, px]) => { const table = document.querySelector(sel); let el = table; while (el && !(el.scrollWidth > el.clientWidth + 50 && /auto|scroll/.test(getComputedStyle(el).overflowX))) el = el.parentElement; if (!el) throw Error('no x scroller'); el.scrollLeft += px; };
  const clickHeader = ([sel]) => { const th = document.querySelector(sel); if (!th) throw Error('no header ' + sel); (th.querySelector('.thLabel') || th).click(); };
  const clickRowCheck = ([sel, n]) => { const boxes = document.querySelectorAll(sel + ' tbody input.rowChk'); if (!boxes[n]) throw Error('no row checkbox'); boxes[n].click(); };
  const clickCell = ([sel, r, c]) => { const td = document.querySelector(sel + ' tbody td[data-r="' + r + '"][data-c="' + c + '"]'); if (!td) throw Error('no cell'); td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); td.click(); };

  // Sütun şeması çözümleme süresi (yalnız --mode first): küresel işlev sarılır, ürün kodu değişmez.
  if (mode === 'first') await page.evaluate(() => { window.__schemaMs = {}; const original = window.resolveTableColumnSchemas; window.resolveTableColumnSchemas = function (tableKey) { const t = performance.now(); try { return original.apply(this, arguments); } finally { window.__schemaMs[tableKey] = Math.round(((window.__schemaMs[tableKey] || 0) + performance.now() - t) * 10) / 10; } }; });
  // 1) İlk açılışlar
  await sw('cp', 'first'); await sw('orders', 'first'); await sw('overview', 'nav');
  if (mode === 'first') { report.schemaResolveMs = await page.evaluate(() => window.__schemaMs); report.status = 'passed'; return; }
  if (mode === 'all') {
    const setSize = ([sel, value]) => { const table = document.querySelector(sel), bar = document.getElementById(table.id.replace('Table', 'TableToolbar')), select = bar && bar.querySelector('[data-range-size]'); if (!select) throw Error('no range select'); select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); };
    for (const [tab, tableSel] of [['cp', '#cpTable'], ['orders', '#ordersTable']]) {
      await sw(tab, 'all-open');
      await interact(tab, 'all-size-all', setSize, [tableSel, 'all']);
      report.steps.push({ label: tab + ':all-dom', virtual: await page.evaluate(sel => { const t = document.querySelector(sel), b = t.tBodies[0]; return { tr: b.rows.length, spacers: b.querySelectorAll('tr.virtualSpacerRow').length, virtualState: Boolean(b._virtualState) }; }, tableSel) });
      for (let i = 1; i <= repeats; i++) { await sw('overview', 'nav'); await sw(tab, 'all-repeat' + i); }
      await interactPaint(tab, 'all-scroll-5000px', scrollTable, [tableSel, 5000], tableSel);
      await interactPaint(tab, 'all-scroll-50000px', scrollTable, [tableSel, 50000], tableSel);
      await interactPaint(tab, 'all-scroll-200000px', scrollTable, [tableSel, 200000], tableSel);
      await sw('overview', 'nav'); await sw(tab, 'all-return-after-scroll');
      // --return-twice (akış J tanısı): aynı kaydırma konumuna, arada kaydırma olmadan ikinci dönüş.
      if (flag('--return-twice')) { await sw('overview', 'nav'); await sw(tab, 'all-return-after-scroll2'); }
      await interactPaint(tab, 'all-scroll-top', scrollTable, [tableSel, -100000000], tableSel);
      await interact(tab, 'all-sort-header', clickHeader, [tableSel + ' thead tr.colRow th[data-k]:nth-of-type(4)']);
      await interact(tab, 'all-search-3char', typeSearch, [tab === 'cp' ? 'cpSearch' : 'ordersSearch', 'tri']);
      await interact(tab, 'all-search-clear', typeSearch, [tab === 'cp' ? 'cpSearch' : 'ordersSearch', '']);
      await interact(tab, 'all-size-50', setSize, [tableSel, '50']);
      await sw('overview', 'nav');
    }
    // Akış J: bellek (çöp toplama zorlandıktan sonra), varsayılan kiple aynı tanım.
    await cdp.send('HeapProfiler.enable'); for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage'); await delay(300);
    await cdp.send('Performance.enable'); const { metrics } = await cdp.send('Performance.getMetrics');
    report.rendererHeapMiB = Math.round(metrics.find(m => m.name === 'JSHeapUsedSize').value / 1048576);
    report.domNodes = Math.round(metrics.find(m => m.name === 'Nodes').value);
    report.jsListeners = Math.round(metrics.find(m => m.name === 'JSEventListeners').value);
    report.status = 'passed'; return;
  }
  // 2) Tekrar dönüşler: Genel Bakış → CP → Siparişler → Genel Bakış (taban betikteki sıra: cp, ardından orders)
  for (let i = 1; i <= repeats; i++) { await sw('cp', 'repeat' + i); await sw('orders', 'repeat' + i); await sw('overview', 'nav'); }
  // 3) Etkileşimler + eşdeğerlik
  for (const [tab, searchId, tableSel] of [['cp', 'cpSearch', '#cpTable'], ['orders', 'ordersSearch', '#ordersTable']]) {
    await sw(tab, 'interact-open');
    await interact(tab, 'search-1char', typeSearch, [searchId, 'a']);
    await interact(tab, 'search-3char', typeSearch, [searchId, 'tri']);
    await sw('overview', 'nav'); await sw(tab, 'return-after-search');
    await interact(tab, 'search-clear', typeSearch, [searchId, '']);
    await interact(tab, 'scroll-5000px', scrollTable, [tableSel, 5000]);
    await interact(tab, 'scroll-x-600px', scrollTableX, [tableSel, 600]);
    await sw('overview', 'nav'); await sw(tab, 'return-after-scroll');
    await interact(tab, 'scroll-top', scrollTable, [tableSel, -10000000]);
    await interact(tab, 'scroll-x-back', scrollTableX, [tableSel, -10000000]);
    await interact(tab, 'sort-header', clickHeader, [tableSel + ' thead tr.colRow th[data-k]:nth-of-type(4)']);
    await sw('overview', 'nav'); await sw(tab, 'return-after-sort');
    await interact(tab, 'sort-header-again', clickHeader, [tableSel + ' thead tr.colRow th[data-k]:nth-of-type(4)']);
    await interact(tab, 'sort-header-third', clickHeader, [tableSel + ' thead tr.colRow th[data-k]:nth-of-type(4)']);
    await interact(tab, 'select-row', clickRowCheck, [tableSel, 2]);
    await interact(tab, 'click-cell', clickCell, [tableSel, 4, 3]);
    await sw('overview', 'nav'); await sw(tab, 'return-after-select');
    await interact(tab, 'unselect-row', clickRowCheck, [tableSel, 2]);
    await sw('overview', 'nav');
  }
  // 4) Gizliyken değişen durum: sekme görünmezken çizim girdisi değişir, HİÇBİR çizim istenmez; dönüşte tablo
  // güncel durumu göstermelidir (Main her dönüşte yeniden çizer). Her senaryo geri alınır ve yeniden özetlenir.
  const mutate = (label, src) => page.evaluate(src => { (0, eval)(src); }, src).catch(e => { report.errors.push(label + ': ' + e.message); });
  if (!flag('--no-invalidation')) for (const [tab, rm, sel, sortVar] of [['cp', 'cpRM', 'state.cpSelected', 'state.cpSort'], ['orders', 'ordersRM', 'state.ordersSelected', 'state.ordersSort']]) {
    const scenarios = [
      ['lang', "applyLanguage('en')", "applyLanguage('tr')"],
      ['hide-column', `colmgr.${tab}.hidden.add('Buyer')`, `colmgr.${tab}.hidden.delete('Buyer')`],
      ['column-width', `window.__w=colmgr.${tab}.widthPx['Buyer'];colmgr.${tab}.widthPx['Buyer']=222`, `if(window.__w===undefined)delete colmgr.${tab}.widthPx['Buyer'];else colmgr.${tab}.widthPx['Buyer']=window.__w`],
      ['selection', `${sel}.add(${rm}.rows[3]._id)`, `${sel}.delete(${rm}.rows[3]._id)`],
      ['selection-other-page', `${sel}.add(${rm}.rows[120]?${rm}.rows[120]._id:'__none__')`, `${sel}.clear()`],
      ['row-value', `window.__v=${rm}.rows[2]['Buyer'];${rm}.rows[2]['Buyer']='ZZZ-TEST'`, `${rm}.rows[2]['Buyer']=window.__v`],
      ['freeze', `setFreeze('${tab}',3)`, `setFreeze('${tab}',0)`],
      ['sort', `window.__s=${sortVar};${sortVar}={key:'Buyer',dir:1}`, `${sortVar}=window.__s`],
      ...(tab === 'cp' ? [['dirty-row', `state.cpDirty.add(cpRM.rows[4]._id)`, `state.cpDirty.delete(cpRM.rows[4]._id)`]] : []),
    ];
    await sw(tab, 'inval-open'); await sw('overview', 'nav');
    for (const [name, apply, undo] of scenarios) {
      await mutate(name, apply); await sw(tab, 'inval-' + name); await sw('overview', 'nav');
      await mutate(name + '-undo', undo); await sw(tab, 'inval-' + name + '-undo'); await sw('overview', 'nav');
    }
  }
  // Bellek: çöp toplama zorlandıktan sonra ölçülür (ayrılmış eski başlık/gövde düğümleri sayıya girmesin).
  await cdp.send('HeapProfiler.enable'); for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage'); await delay(300);
  const { metrics } = await (async () => { await cdp.send('Performance.enable'); return cdp.send('Performance.getMetrics'); })();
  report.rendererHeapMiB = Math.round(metrics.find(m => m.name === 'JSHeapUsedSize').value / 1048576);
  report.domNodes = Math.round(metrics.find(m => m.name === 'Nodes').value);
  report.jsListeners = Math.round(metrics.find(m => m.name === 'JSEventListeners').value);
  report.status = 'passed';
})().catch(e => { report.status = 'failed'; report.error = String(e && e.stack || e); console.error(e); process.exitCode = 1; }).finally(async () => {
  report.finishedAt = new Date().toISOString(); save();
  try { await browser?.close(); } catch (_) {}
  if (server) server.kill('SIGTERM');
  console.log('Report:', out);
});
