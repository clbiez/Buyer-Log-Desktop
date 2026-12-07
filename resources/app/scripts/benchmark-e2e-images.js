'use strict';
// Uçtan uca model görseli ölçümü (2026-12-06 hızlandırma çalışması, akış F). Yalnız sentetik veri.
// Gerçek sunucu + headless Chromium (kalıcı profil: HTTP disk önbelleği + CacheStorage gerçek).
// Fixture: demo kaynak + CP sırasındaki ilk N PLM+renk kimliğine tarayıcıda üretilmiş gerçek boyutlu
// JPEG (1000×1250, ~140 KB) yüklenir ve /api/plm-image-links ile bağlanır; ayrıca M satırlık Koleksiyon
// çalışma alanı (1/3'ü 'collection-shared:' özel sahipli → no-store) kurulur.
//   node scripts/benchmark-e2e-images.js --app-root <kök>/resources/app --rows 30000 --models 800 --out x.json
// Ölçütler (senaryo başına): ilk görünür görsel / tüm görünür görseller / işlenen tüm satır görselleri
// (ms, eylemden itibaren), görsel istekleri (adet, bayt, durum/önbellek dağılımı), uzun görevler,
// JS heap. Eşdeğerlik: görünür hücrelerin (kimlik, kaynak, yüklendi) listesinin sha256'sı.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net'), crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const app = path.resolve(arg('--app-root', path.join(__dirname, '..'))), rows = Number(arg('--rows', 30000)), models = Number(arg('--models', 800)), kolRows = Number(arg('--kol-rows', 600));
const out = path.resolve(arg('--out', 'images.json')), profileLabels = new Set(String(arg('--profile', '')).split(',').filter(Boolean));
const { initializeBenchmarkState } = require(path.join(app, 'scripts/lib/startup-benchmark'));
const delay = ms => new Promise(r => setTimeout(r, ms));
const report = { app, rows, models, kolRows, startedAt: new Date().toISOString(), server: {}, fixture: {}, scenarios: [], errors: [] };
const save = () => fs.writeFileSync(out, JSON.stringify(report, null, 2));
let server, context;

function installImageProbe() {
  const P = window.__img = { longTasks: [] };
  try { new PerformanceObserver(list => { for (const t of list.getEntries()) P.longTasks.push({ s: t.startTime, d: t.duration }); }).observe({ type: 'longtask', buffered: true }); } catch (_) {}
  P.fetches = [];
  const nativeFetch = window.fetch;
  P.apiFetches = [];
  window.fetch = function (input) { const url = String(typeof input === 'string' ? input : (input && input.url) || ''); const rec = { url, s: performance.now(), e: null }; (/\/api\/(cp|collection)-images\//.test(url) ? P.fetches : P.apiFetches).push(rec); return nativeFetch.apply(this, arguments).finally(() => { rec.e = performance.now(); }); };
  const isPlaceholder = img => { const s = img.currentSrc || img.src || ''; return !s || /^data:image\/svg/i.test(s); };
  const scrollerOf = el => { let p = el; while (p && !(p.scrollHeight > p.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement; return p; };
  P.cells = sel => {
    const table = document.querySelector(sel); if (!table) return { table: false, visible: [], rendered: [] };
    const sc = scrollerOf(table), box = sc ? sc.getBoundingClientRect() : { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
    const vb = { top: Math.max(0, box.top), bottom: Math.min(innerHeight, box.bottom) };
    const rendered = [...table.querySelectorAll('tbody img[data-has-image="1"]')].filter(img => img.isConnected);
    const visible = rendered.filter(img => { const r = img.getBoundingClientRect(); return r.height > 0 && r.bottom > vb.top && r.top < vb.bottom; });
    const state = img => ({ id: img.dataset.modelId + '|' + img.dataset.colourCode, src: img.dataset.src, ok: img.complete && img.naturalWidth > 0 && !isPlaceholder(img) });
    return { table: true, visible: visible.map(state), rendered: rendered.map(state), placeholdersWithoutImage: table.querySelectorAll('tbody img[data-has-image="0"]').length };
  };
  // Eylem → ilk görünür görsel, tüm görünür görseller, işlenen tüm görseller hazır (ms).
  P.measure = async function (label, sel, action, { timeoutMs = 30000, settleMs = 1500 } = {}) {
    const lt0 = P.longTasks.length, t0 = performance.now();
    let actionError = null; try { await action(); } catch (e) { actionError = String(e && e.message || e); }
    const syncMs = performance.now() - t0;
    let rowsMs = null, firstVisibleMs = null, allVisibleMs = null, allRenderedMs = null, lastVisible = 0, snap = null;
    for (;;) {
      await new Promise(r => setTimeout(r, 16));
      const now = performance.now() - t0; snap = P.cells(sel);
      if (rowsMs === null && snap.rendered.length) rowsMs = now;
      const v = snap.visible, okV = v.filter(c => c.ok).length;
      if (v.length && okV && firstVisibleMs === null) firstVisibleMs = now;
      if (v.length && okV === v.length && allVisibleMs === null) allVisibleMs = now;
      if (v.length && allVisibleMs !== null && okV < v.length) { allVisibleMs = null; }
      lastVisible = v.length;
      if (snap.rendered.length && snap.rendered.every(c => c.ok) && allRenderedMs === null) allRenderedMs = now;
      // Tembel yüklenen ekran dışı satırlar beklenmez: görünürler tamam + sakinlik yeterli.
      if (allVisibleMs !== null && now - Math.max(allRenderedMs || 0, allVisibleMs) > settleMs && (allRenderedMs !== null || now - allVisibleMs > 3000)) break;
      if (now > timeoutMs) break;
    }
    const tasks = P.longTasks.slice(lt0).filter(t => t.s + t.d >= t0);
    // Görünür hücrelerin isteklerinin kuyruk sırası: kaçıncı istekte başladılar (görünür önce mi?).
    const fx = P.fetches.filter(f => f.s >= t0), visSrc = new Set(snap.visible.map(c => c.src));
    const visRanks = fx.map((f, i) => visSrc.has(f.url.replace(location.origin, '')) ? i : -1).filter(i => i >= 0);
    const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); };
    const api = P.apiFetches.filter(f => f.s >= t0).map(f => ({ url: f.url.replace(location.origin, '').slice(0, 70), s: Math.round(f.s - t0), e: f.e && Math.round(f.e - t0) }));
    return { label, syncMs: Math.round(syncMs), actionError, rowsMs: rowsMs && Math.round(rowsMs), apiFetches: api.slice(0, 25), firstVisibleMs: firstVisibleMs && Math.round(firstVisibleMs), allVisibleMs: allVisibleMs && Math.round(allVisibleMs), allRenderedMs: allRenderedMs && Math.round(allRenderedMs),
      visible: lastVisible, visibleOk: snap.visible.filter(c => c.ok).length, rendered: snap.rendered.length, renderedOk: snap.rendered.filter(c => c.ok).length,
      visibleSet: snap.visible.map(c => c.id + '>' + c.src).join('\n'), visibleHash: hash(snap.visible.map(c => c.id + '>' + c.src + '>' + c.ok).join('\n')),
      fetchCount: fx.length, visibleFetchRanks: visRanks.slice(0, 40), firstFetchStartMs: fx.length ? Math.round(fx[0].s - t0) : null,
      longTaskCount: tasks.length, longTaskTotalMs: Math.round(tasks.reduce((a, t) => a + t.d, 0)), longTaskMaxMs: Math.round(tasks.reduce((a, t) => Math.max(a, t.d), 0)) };
  };
  P.scrollBy = (sel, px) => { const sc = scrollerOf(document.querySelector(sel)); if (!sc) throw Error('no scroller ' + sel); sc.scrollTop += px; };
  P.scrollTop = sel => { const sc = scrollerOf(document.querySelector(sel)); if (sc) sc.scrollTop = 0; };
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-e2e-images-'));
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
    if (!response.ok) throw Error(url + ': ' + response.status + ' ' + (await response.text()).slice(0, 300)); return response;
  };
  let ready = false;
  for (let i = 0; i < 240; i++) { try { await api('/api/status'); ready = true; break; } catch (_) {} await delay(250); }
  assert.ok(ready, 'server did not start');
  const login = await api('/api/user-login', { userId: 'moderator', password: 'synthetic-perf-only-123', newPassword: 'synthetic-perf-only-123' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  const refresh = async () => {
    await api('/api/refresh', {});
    for (const s = Date.now(); ;) { const st = await (await api('/api/refresh-status')).json(); if (!st.running) { assert.equal(st.error, null); break; } if (Date.now() - s > 900000) throw Error('refresh timeout'); await delay(250); }
  };
  await refresh();

  const profileDir = path.join(root, 'chromium-profile');
  context = await chromium.launchPersistentContext(profileDir, { headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'], viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const split = cookie.indexOf('='); await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: base, httpOnly: true }]);
  await context.addInitScript(() => { localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'tr'); localStorage.setItem('bl.user.moderator.lcw_theme', 'light'); for (const key of ['bl.releaseNotes.lastSeenStable.v1', 'bl.user.moderator.bl.releaseNotes.lastSeenStable.v1']) localStorage.setItem(key, '99.0.0'); });
  await context.addInitScript(installImageProbe);
  let page = context.pages()[0] || await context.newPage();
  await context.route('https://**', route => route.abort());
  const attach = async p => {
    p.on('pageerror', e => report.errors.push(e.message));
    const cdp = await context.newCDPSession(p); await cdp.send('Network.enable'); await cdp.send('Performance.enable');
    const reqs = new Map(); const net = { log: [] };
    cdp.on('Network.requestWillBeSent', e => { if (/\/api\/(cp|collection)-images\/|\/api\/model-images\/import-plm/.test(e.request.url)) reqs.set(e.requestId, { url: e.request.url.replace(base, ''), type: e.type, t: e.timestamp }); });
    cdp.on('Network.requestServedFromCache', e => { const r = reqs.get(e.requestId); if (r) r.memoryCache = true; });
    cdp.on('Network.responseReceived', e => { const r = reqs.get(e.requestId); if (r) { r.status = e.response.status; r.disk = Boolean(e.response.fromDiskCache); r.cc = e.response.headers['Cache-Control'] || e.response.headers['cache-control'] || ''; } });
    cdp.on('Network.loadingFinished', e => { const r = reqs.get(e.requestId); if (r) { r.bytes = e.encodedDataLength; r.ms = Math.round((e.timestamp - r.t) * 1000); net.log.push(r); reqs.delete(e.requestId); } });
    cdp.on('Network.loadingFailed', e => { const r = reqs.get(e.requestId); if (r) { r.failed = e.errorText; net.log.push(r); reqs.delete(e.requestId); } });
    return { cdp, net };
  };
  let { cdp, net: netState } = await attach(page);
  const boot = async (reload) => {
    const s = Date.now();
    if (reload) await page.reload({ waitUntil: 'domcontentloaded', timeout: 180000 });
    else await page.goto(base + '/?module=overview', { waitUntil: 'domcontentloaded', timeout: 180000 });
    await page.waitForSelector('[data-boot-continue]', { timeout: 600000 });
    await page.click('[data-boot-continue]');
    await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 600000 });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));
    await delay(1500);
    return Date.now() - s;
  };

  // ---- Fixture (görseller tarayıcıda üretilir: ImageMagick bağımlılığı yok) ----
  await boot(false);
  await page.evaluate(() => switchTab('cp'));
  await page.waitForFunction(() => document.querySelectorAll('#cpTable tbody tr').length > 10, null, { timeout: 120000 });
  // Önce CP'nin görünen satırları (ilk açılış), sonra kalan CP satırları (arama/filtre).
  const identities = await page.evaluate(want => {
    const out = [], seen = new Set(), add = (plmId, colourCode) => { const key = plmId + '|' + colourCode; if (plmId && colourCode && !seen.has(key)) { seen.add(key); out.push({ plmId: String(plmId), colourCode: String(colourCode) }); } };
    for (const img of document.querySelectorAll('#cpTable tbody img.cpThumb')) add(img.dataset.modelId, img.dataset.colourCode);
    for (const row of state.cp.rows || []) { if (out.length >= want) break; add(row['PLM ID'], row['C.Code']); }
    return out.slice(0, want);
  }, models);
  const images = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 24; i++) {
      const c = new OffscreenCanvas(1000, 1250), g = c.getContext('2d'); let s = (i + 1) * 2654435761 >>> 0;
      const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
      const grad = g.createLinearGradient(0, 0, 1000, 1250); grad.addColorStop(0, `hsl(${i * 15},60%,70%)`); grad.addColorStop(1, `hsl(${i * 15 + 120},50%,35%)`);
      g.fillStyle = grad; g.fillRect(0, 0, 1000, 1250);
      const d = g.getImageData(0, 0, 1000, 1250); for (let p = 0; p < d.data.length; p += 4) { const n = (rnd() - .5) * 40; d.data[p] += n; d.data[p + 1] += n; d.data[p + 2] += n; } g.putImageData(d, 0, 0);
      for (let k = 0; k < 30; k++) { g.fillStyle = `hsla(${rnd() * 360},70%,50%,.5)`; g.beginPath(); g.arc(rnd() * 1000, rnd() * 1250, 40 + rnd() * 160, 0, 7); g.fill(); }
      const blob = await c.convertToBlob({ type: 'image/jpeg', quality: .82 });
      const b64 = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
      out.push(b64);
    }
    return out;
  });
  report.fixture.imageBytes = images.map(b => Math.floor(b.length * 3 / 4));
  const links = [];
  for (let i = 0; i < identities.length; i++) {
    const { plmId, colourCode } = identities[i];
    const r = await (await api('/api/cp-images', { rowId: `plm:${plmId}|colour:${colourCode}`, filename: `m${i}.jpg`, mimeType: 'image/jpeg', base64: images[i % images.length] })).json();
    links.push({ plmId, colourCode, imageRef: r.image.id });
  }
  for (let i = 0; i < links.length; i += 200) await api('/api/plm-image-links', { items: links.slice(i, i + 200) });
  const kol = [];
  for (let i = 0; i < kolRows; i++) {
    const priv = i % 3 === 0;
    const r = await (await api('/api/collection-images', { rowId: priv ? `collection-shared:moderator:k${i}` : `kol-${i}`, filename: `k${i}.jpg`, mimeType: 'image/jpeg', base64: images[(i * 7) % images.length] })).json();
    kol.push({ id: i + 1, plmId: `9${String(700000 + i)}`, colourCode: `K${i % 9}`, modelKod: `KM-${i}`, img: r.image.url, imgRef: r.image.id });
  }
  await api('/api/collection-workspaces/moderator', { rows: kol, nextId: kolRows + 1 }, 'PUT');
  report.fixture.cpIdentities = identities.length; report.fixture.kolRows = kol.length; report.fixture.kolPrivate = kol.filter((_, i) => i % 3 === 0).length;
  save(); console.log('fixture', JSON.stringify({ cp: identities.length, kol: kol.length }));

  // Temiz başlangıç: yeni profil (soğuk disk önbelleği, boş CacheStorage / bilinenler listesi).
  await context.close();
  fs.rmSync(profileDir, { recursive: true, force: true });
  context = await chromium.launchPersistentContext(profileDir, { headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'], viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: base, httpOnly: true }]);
  await context.addInitScript(() => { localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'tr'); localStorage.setItem('bl.user.moderator.lcw_theme', 'light'); for (const key of ['bl.releaseNotes.lastSeenStable.v1', 'bl.user.moderator.bl.releaseNotes.lastSeenStable.v1']) localStorage.setItem(key, '99.0.0'); });
  await context.addInitScript(installImageProbe);
  await context.route('https://**', route => route.abort());
  page = context.pages()[0] || await context.newPage();
  ({ cdp, net: netState } = await attach(page));

  const heapMiB = async () => { const { metrics } = await cdp.send('Performance.getMetrics'); return Math.round(metrics.find(m => m.name === 'JSHeapUsedSize').value / 1048576); };
  const summarizeNet = list => {
    const img = list.filter(r => /\/api\/(cp|collection)-images\//.test(r.url));
    const by = {}; for (const r of img) { const k = r.failed ? 'failed' : (r.memoryCache ? 'memory' : r.disk ? 'disk' : String(r.status)) + ':' + r.type; by[k] = (by[k] || 0) + 1; }
    return { imageRequests: img.length, imageNetworkRequests: img.filter(r => !r.memoryCache && !r.disk && !r.failed).length, imageBytes: img.reduce((a, r) => a + (r.bytes || 0), 0), dist: by,
      byUrlType: (() => { const o = {}; for (const r of img) { const k = (/collection-images/.test(r.url) ? 'col' : 'cp') + ':' + r.type + ':' + (r.cc.includes('no-store') ? 'nostore' : 'immutable'); o[k] = (o[k] || 0) + 1; } return o; })(),
      importPlm: list.filter(r => /import-plm/.test(r.url)).length, slowestImageMs: img.reduce((a, r) => Math.max(a, r.ms || 0), 0) };
  };
  const scenario = async (label, sel, fn, opts = {}) => {
    netState.log.length = 0; await delay(opts.preDelay || 0);
    const profiling = profileLabels.has(label); if (profiling) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); }
    const r = await page.evaluate(([label, sel, src, fnArg, o]) => window.__img.measure(label, sel, () => (0, eval)('(' + src + ')')(fnArg), o), [label, sel, fn.toString(), opts.arg, { timeoutMs: opts.timeoutMs || 30000 }]).catch(e => ({ label, crash: e.message }));
    await delay(300);
    if (profiling) {
      const { profile } = await cdp.send('Profiler.stop');
      const byId = new Map(profile.nodes.map(n => [n.id, n])), self = new Map(), dt = profile.timeDeltas; const counts = new Map();
      profile.samples.forEach((id, i) => counts.set(id, (counts.get(id) || 0) + (dt[i] || 0)));
      for (const [id, us] of counts) { const n = byId.get(id), f = n.callFrame, k = `${f.functionName || '(anon)'} ${String(f.url).replace(base, '').split('?')[0]}:${f.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + us); }
      r.profileTopSelfMs = [...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, us]) => [k, Math.round(us / 1000)]);
      fs.writeFileSync(out.replace(/\.json$/, '') + '.' + label.replace(/[^a-z0-9]+/gi, '_') + '.cpuprofile', JSON.stringify(profile));
    }
    Object.assign(r, summarizeNet(netState.log), { heapMiB: await heapMiB() });
    r.visibleSetSha = crypto.createHash('sha256').update(r.visibleSet || '').digest('hex').slice(0, 16); delete r.visibleSet;
    report.scenarios.push(r); save();
    console.log(label, 'first', r.firstVisibleMs, 'allVis', r.allVisibleMs, 'allRend', r.allRenderedMs, `vis ${r.visibleOk}/${r.visible}`, `rend ${r.renderedOk}/${r.rendered}`, 'req', r.imageRequests, 'net', r.imageNetworkRequests, 'KB', Math.round(r.imageBytes / 1024), 'LT', r.longTaskTotalMs, '/', r.longTaskMaxMs, JSON.stringify(r.dist), r.crash || r.actionError || '');
    return r;
  };
  const tab = t => switchTab(t);
  const typeSearch = ([id, value]) => { const el = document.getElementById(id); el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
  const scrollFast = async ([sel, steps, px]) => { for (let i = 0; i < steps; i++) { window.__img.scrollBy(sel, px); await new Promise(r => setTimeout(r, 30)); } };
  const hover = async nth => {
    const img = [...document.querySelectorAll('#cpTable tbody img[data-has-image="1"]')].filter(i => { const r = i.getBoundingClientRect(); return r.top > 200 && r.bottom < innerHeight - 100; })[nth || 0];
    if (!img) throw Error('no hover target');
    const r = img.getBoundingClientRect(), ev = new MouseEvent('mouseenter', { clientX: r.left + 5, clientY: r.top + 5 });
    const t0 = performance.now(); img.dispatchEvent(ev);
    for (;;) { await new Promise(r => setTimeout(r, 10)); const p = document.getElementById('kolImgPopupImg'); if (p && p.complete && p.naturalWidth > 0 && document.getElementById('kolImgPopup').style.display !== 'none') break; if (performance.now() - t0 > 10000) throw Error('hover timeout'); }
    window.__img.hoverMs = performance.now() - t0;
    img.dispatchEvent(new MouseEvent('mouseleave'));
  };

  await boot(false);
  report.fixture.knownAtColdBoot = await page.evaluate(() => window.BLImageRuntime.stats());
  await scenario('cp:first-open', '#cpTable', tab, { arg: 'cp' });
  report.cpView = await page.evaluate(() => { const t = document.getElementById('cpTable'), src = t && t._blRenderedRowsSource; const wrap = document.getElementById('cpTableWrap');
    return { renderedRowsSource: src ? src.length : null, tbodyRows: t ? t.querySelectorAll('tbody tr:not(.virtualSpacerRow)').length : null, scrollHeight: wrap && wrap.scrollHeight, clientHeight: wrap && wrap.clientHeight, stateRows: state.cp && state.cp.rows && state.cp.rows.length, runtime: window.BLImageRuntime.stats() }; });
  console.log('cpView', JSON.stringify(report.cpView));
  await scenario('cp:hover-1', '#cpTable', hover);
  report.scenarios.at(-1).hoverMs = Math.round(await page.evaluate(() => window.__img.hoverMs));
  await scenario('cp:hover-2', '#cpTable', hover, { arg: 3 });
  report.scenarios.at(-1).hoverMs = Math.round(await page.evaluate(() => window.__img.hoverMs));
  await scenario('cp:hover-1-again', '#cpTable', hover, { arg: 0 });
  report.scenarios.at(-1).hoverMs = Math.round(await page.evaluate(() => window.__img.hoverMs));
  await scenario('cp:search-new-rows', '#cpTable', typeSearch, { arg: ['cpSearch', '88'] });
  await scenario('cp:search-clear', '#cpTable', typeSearch, { arg: ['cpSearch', ''] });
  await scenario('orders:first-open', '#ordersTable', tab, { arg: 'orders' });
  await scenario('koleksiyon:first-open', '#view-koleksiyon table', tab, { arg: 'koleksiyon' });
  await scenario('koleksiyon:scroll-fast-300rows', '#view-koleksiyon table', scrollFast, { arg: ['#view-koleksiyon table', 12, 1200] });
  await scenario('koleksiyon:scroll-back-top', '#view-koleksiyon table', ([sel]) => window.__img.scrollTop(sel), { arg: ['#view-koleksiyon table'] });
  await scenario('cp:repeat-open', '#cpTable', tab, { arg: 'cp' });
  await scenario('koleksiyon:repeat-open', '#view-koleksiyon table', tab, { arg: 'koleksiyon' });
  report.runtimeStats = await page.evaluate(() => ({ runtime: window.BLImageRuntime.stats(), cache: window.BLModelImageCache?.stats?.() }));
  await page.evaluate(() => switchTab('overview')); await delay(3000);
  netState.log.length = 0;
  report.reloadBootMs = await boot(true);
  report.reloadBootNet = summarizeNet(netState.log); report.reloadBootNet.urls = netState.log.map(r => [r.url, r.type, r.status, r.cc, r.disk, r.memoryCache]);
  report.fixture.knownAtReload = await page.evaluate(() => window.BLImageRuntime.stats());
  await scenario('cp:after-reload-open', '#cpTable', tab, { arg: 'cp' });
  await scenario('koleksiyon:after-reload-open', '#view-koleksiyon table', tab, { arg: 'koleksiyon' });
  await scenario('orders:after-reload-open', '#ordersTable', tab, { arg: 'orders' });
  report.server.rssMiB = Math.round(Number(spawnSync('ps', ['-o', 'rss=', '-p', String(server.pid)], { encoding: 'utf8' }).stdout) / 1024);
  report.status = 'passed';
})().catch(e => { report.status = 'failed'; report.error = String(e && e.stack || e); console.error(e); process.exitCode = 1; }).finally(async () => {
  report.finishedAt = new Date().toISOString(); save();
  try { await context?.close(); } catch (_) {}
  if (server) server.kill('SIGTERM');
  if (!process.env.BL_KEEP_ROOT && report.root) try { fs.rmSync(report.root, { recursive: true, force: true }); } catch (_) {}
  console.log('Report:', out);
});
