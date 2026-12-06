'use strict';
// C1 (2026-12-06 uçtan uca hızlandırma): CP / Siparişler okuma modeli sorgu + yüzey sondası.
// Yalnız sentetik veri, izole kök. Gerçek sunucu + headless Chromium; benchmark-e2e-baseline.js ile
// aynı kurulum (fikstür, giriş, soğuk yenileme, açılış). Ölçüt tanımı o betikten bağımsızdır.
//   node scripts/benchmark-e2e-c1-readmodel.js --app-root <kök>/resources/app --rows 30000 --out /tmp/c1.json
// Ölçer:
//  1) Arama etkileşimleri (arama kutusuna yazma → son okuma modeli isteğinin bitişi): 'a' (soğuk), 'tri',
//     temizle, 'a' (sıcak), temizle. Her istek: süre, bayt, sunucu timing dökümü (işçi queryMs/computeMs…).
//  2) Eşdeğerlik: canlı istemci spec'inden türetilen filtre/sıralama/arama kombinasyonlarında
//     /cp/query, /cp/facets, /orders/query, /orders/facets sonuç gövdelerinin sha256'sı (timing hariç).
//  3) Sunucu süreci tepe RSS (VmHWM) ve son RSS.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const app = path.resolve(arg('--app-root', path.join(__dirname, '..'))), rows = Number(arg('--rows', 30000)), out = path.resolve(arg('--out', 'c1.json'));
const skipEquivalence = process.argv.includes('--no-equivalence');
const { initializeBenchmarkState } = require(path.join(app, 'scripts/lib/startup-benchmark'));
const delay = ms => new Promise(r => setTimeout(r, ms));
const report = { app, rows, startedAt: new Date().toISOString(), server: {}, interactions: [], equivalence: {}, errors: [] };
const save = () => fs.writeFileSync(out, JSON.stringify(report, null, 2));
let server, browser;
const memOf = pid => { try { const s = fs.readFileSync(`/proc/${pid}/status`, 'utf8'); const kb = k => Number((new RegExp(k + ':\\s+(\\d+)').exec(s) || [])[1]) || 0; return { rssMiB: Math.round(kb('VmRSS') / 1024), hwmMiB: Math.round(kb('VmHWM') / 1024) }; } catch (_) { return null; } };

function installPageProbe() {
  const P = window.__c1 = { reqs: [], inflight: 0, longTasks: [] };
  try { new PerformanceObserver(list => { for (const t of list.getEntries()) P.longTasks.push({ s: t.startTime, d: t.duration }); }).observe({ type: 'longtask', buffered: true }); } catch (_) {}
  try { performance.setResourceTimingBufferSize(100000); } catch (_) {}
  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = String(typeof input === 'string' ? input : (input && input.url) || '').replace(location.origin, '');
    if (!/^\/api\/read-model\/(cp|orders)\/(query|facets)/.test(url)) return nativeFetch.apply(this, arguments);
    let body = null; try { body = JSON.parse(init && init.body); } catch (_) {}
    const rec = { url, s: performance.now(), e: null, bytes: null, status: null, timing: null, body };
    P.reqs.push(rec); P.inflight++;
    return nativeFetch.apply(this, arguments).then(async r => {
      rec.e = performance.now(); P.inflight--;
      rec.status = r.status; rec.bytes = Number(r.headers.get('content-length')) || null;
      r.clone().text().then(text => { rec.bytes = rec.bytes || text.length; try { rec.timing = JSON.parse(text).timing || null; } catch (_) {} }).catch(() => {});
      return r;
    }, e => { rec.e = performance.now(); P.inflight--; rec.error = String(e && e.name); throw e; });
  };
  // Arama kutusuna yaz → okuma modeli istekleri başlayıp hepsi bitene ve 800 ms sakin kalana kadar bekle.
  // module: yalnız o modülün okuma modeli istekleri yerleşmeye sayılır (diğer modülün arka plan ısıtması ayrı raporlanır).
  P.search = async function (inputId, value, { module = '', quietMs = 800, timeoutMs = 60000 } = {}) {
    const start = P.reqs.length, t0 = performance.now();
    const own = r => !module || r.url.startsWith('/api/read-model/' + module + '/');
    const el = document.getElementById(inputId); el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true }));
    for (;;) {
      await new Promise(r => setTimeout(r, 25));
      const mine = P.reqs.slice(start).filter(own), now = performance.now();
      const lastEnd = mine.reduce((a, r) => Math.max(a, r.e || 0), 0);
      if (mine.length && mine.every(r => r.e) && now - lastEnd >= quietMs) break;
      if (now - t0 > timeoutMs) break;
    }
    await new Promise(r => setTimeout(r, 50));
    const all = P.reqs.slice(start), mine = all.filter(own);
    const other = all.filter(r => !own(r)).map(r => ({ url: r.url, ms: r.e ? Math.round(r.e - r.s) : null }));
    // Resource Timing: ağ tarafı (istek başı → yanıt sonu), ana iş parçacığı bloklarından bağımsız.
    const entries = performance.getEntriesByType('resource');
    const netOf = r => { let best = null; for (const e of entries) if (e.name.endsWith(r.url) && e.startTime >= r.s - 2 && (!best || e.startTime < best.startTime)) best = e; return best; };
    const lt = P.longTasks.filter(t => t.s + t.d >= t0);
    return { otherModule: other, settledMs: Math.round(Math.max(0, ...mine.map(r => (r.e || 0) - t0))), longTaskMs: Math.round(lt.reduce((a, t) => a + t.d, 0)), longTaskMaxMs: Math.round(lt.reduce((a, t) => Math.max(a, t.d), 0)),
      netSettledMs: Math.round(Math.max(0, ...mine.map(r => { const e = netOf(r); return e ? e.responseEnd - t0 : 0; }))),
      requests: mine.map(r => { const e = netOf(r); return { url: r.url, startMs: Math.round(r.s - t0), ms: r.e ? Math.round(r.e - r.s) : null, netMs: e ? Math.round(e.responseEnd - e.startTime) : null, ttfbMs: e ? Math.round(e.responseStart - e.startTime) : null, kb: r.bytes ? Math.round(r.bytes / 1024) : null, status: r.status, error: r.error || null,
      search: r.body && (r.body.query || r.body.facets || r.body).search || null, offset: r.body && (r.body.query || r.body).offset, timing: r.timing }; }) };
  };
}

// Sayfa içinde çalışır: canlı spec'ten kombinasyonlar, gövde hash'leri.
async function pageEquivalence() {
  const hash = async text => { const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)); return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16); };
  const post = async (url, body) => { const r = await fetch(url, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const p = await r.json(); return p.ok ? p.result : { error: p.code, status: r.status }; };
  const out = {};
  const record = async (name, result) => { out[name] = { hash: await hash(JSON.stringify(result)), total: result && result.total, rows: result && result.rows && result.rows.length }; };
  // --- CP ---
  await prepareCpComputedContext();
  const cp = cpReadModelSpec();
  if (!cp.ok) out.cpSpecError = cp.reason;
  else {
    const today = cpRMToday(), lang = cpRMLang();
    const country = 'TURKIYE';
    const variants = {
      plain: {}, 'search-a': { search: { text: 'a', plainMode: 'contains' } }, 'search-tri': { search: { text: 'tri', plainMode: 'contains' } },
      'search-multi': { search: { text: 'tri, a', plainMode: 'contains' } }, 'search-not': { search: { text: '!a', plainMode: 'contains' } },
      'search-exact-word': { search: { text: 'S5', plainMode: 'contains' } },
      'sort-qty': { sort: { key: 'Order Quantity', dir: -1 } }, 'sort-priority': { sort: { key: 'Priority', dir: 1 } },
      'search-a-sort-season': { search: { text: 'a', plainMode: 'contains' }, sort: { key: 'Season', dir: 1 } },
      'country+search': { base: [{ key: 'Country', op: 'eq', value: country }], search: { text: 'e', plainMode: 'contains' } },
      'status-group': { groups: { ...cp.groups, status: [{ op: 'cp-status-eq', value: 'PRODUCTION' }] } },
      'exf-group+search': { groups: { ...cp.groups, exf: [{ op: 'cp-exf', periods: ['thisMonth'] }] }, search: { text: 'a', plainMode: 'contains' } },
    };
    for (const [name, v] of Object.entries(variants)) {
      const spec = { ...cp, ...v, base: v.base || cp.base, groups: v.groups || cp.groups, search: v.search || null, sort: v.sort || null };
      for (const offset of [0, 200]) await record(`cp:${name}:query@${offset}`, await post('/api/read-model/cp/query', { version: 1, lang, query: cpRMQueryBody(spec, offset, 200) }));
      await record(`cp:${name}:ids`, await post('/api/read-model/cp/query', { version: 1, lang, query: cpRMQueryBody(spec, 0, 1000, { fields: ['_id', 'Order Code'] }) }));
      const facets = { version: 1, columns: spec.columns, base: spec.base, groups: spec.groups, today, ...(spec.search ? { search: spec.search } : {}), kpi: true, sums: ['Order Quantity'], footer: cpRMFooterSpec(), distinct: CP_RM_OPTION_SELECTS.map(([, k]) => k) };
      await record(`cp:${name}:facets`, await post('/api/read-model/cp/facets', { version: 1, lang, facets }));
    }
  }
  // --- Siparişler ---
  const od = ordersReadModelSpec();
  if (!od.ok) out.ordersSpecError = od.reason;
  else {
    const variants = {
      plain: {}, 'search-a': { search: { text: 'a', plainMode: 'contains' } }, 'search-tri': { search: { text: 'tri', plainMode: 'contains' } },
      'search-multi': { search: { text: 'tri, a', plainMode: 'contains' } }, 'search-not': { search: { text: '!a', plainMode: 'contains' } },
      'sort-qty+search': { search: { text: 'e', plainMode: 'contains' }, sort: { key: 'Order Quantity', dir: -1 } },
      'country+search': { base: [{ key: 'Country', op: 'eq', value: 'TURKIYE' }], search: { text: 'a', plainMode: 'contains' } },
    };
    for (const [name, v] of Object.entries(variants)) {
      const base = v.base || od.base;
      const spec = { ...od, ...v, base, search: v.search || null, sort: v.sort || null, filters: [...base, ...od.active, ...od.groups.status, ...od.groups.del, ...od.groups.season, ...od.groups.exf] };
      for (const offset of [0, 200]) await record(`orders:${name}:query@${offset}`, await post('/api/read-model/orders/query', ordersRMQueryBody(spec, offset, 200)));
      await record(`orders:${name}:facets`, await post('/api/read-model/orders/facets', ordersRMFacetsBody(spec, { kpi: true, sums: ['Order Quantity'], footer: ordersRMFooterSpec(), distinct: ORDERS_RM_OPTION_SELECTS.map(([, k]) => k) })));
    }
  }
  return out;
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-e2e-c1-'));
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
  const s = Date.now(); await api('/api/refresh', {});
  for (;;) { const status = await (await api('/api/refresh-status')).json(); if (!status.running) { assert.equal(status.error, null); break; } if (Date.now() - s > 900000) throw Error('refresh timeout'); await delay(250); }
  report.server.refreshMs = Date.now() - s;
  report.server.afterRefresh = memOf(server.pid);

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const split = cookie.indexOf('='); await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: base, httpOnly: true }]);
  await context.addInitScript(() => { localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'tr'); localStorage.setItem('bl.user.moderator.lcw_theme', 'light'); for (const key of ['bl.releaseNotes.lastSeenStable.v1', 'bl.user.moderator.bl.releaseNotes.lastSeenStable.v1']) localStorage.setItem(key, '99.0.0'); });
  await context.addInitScript(installPageProbe);
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push(e.message));
  await page.route('https://**', route => route.abort());
  await page.goto(base + '/?module=overview', { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForSelector('[data-boot-continue]', { timeout: 600000 });
  await page.click('[data-boot-continue]');
  await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 600000 });
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));

  // --tour: benchmark-e2e-baseline.js ile aynı sekme turu (ilk + tekrar + tekrar2) aramadan önce; tabandaki işçi durumunu üretir.
  if (process.argv.includes('--tour')) {
    const t = Date.now();
    const tabs = ['cp', 'orders', 'koleksiyon', 'backlog', 'lfl', 'quotations', 'priceanalysis', 'manufacturers', 'licensecards', 'shipping', 'opencosting', 'automations', 'source', 'overview'];
    for (const tab of [...tabs, ...tabs, 'cp', 'orders', 'koleksiyon', 'overview']) { await page.evaluate(tab => switchTab(tab), tab).catch(() => {}); await delay(tab === 'overview' ? 4000 : 2500); }
    report.server.tourMs = Date.now() - t; report.server.afterTour = memOf(server.pid);
  }
  for (const [tab, inputId, ready] of [['cp', 'cpSearch', () => cpComputed.readyOnce && cpRM.rows && !cpRM.legacyReason], ['orders', 'ordersSearch', () => ordersRM.rows && !ordersRM.legacyReason]]) {
    const t = Date.now();
    await page.evaluate(tab => switchTab(tab), tab);
    await page.waitForFunction(ready, null, { timeout: 300000, polling: 100 });
    await delay(1500);
    report.interactions.push({ label: tab + ':open-ready', ms: Date.now() - t });
    for (const [label, value] of [['search-1char-cold', 'a'], ['search-3char', 'tri'], ['search-clear', ''], ['search-1char-warm', 'a'], ['search-clear-2', '']]) {
      const r = await page.evaluate(([id, v, module]) => window.__c1.search(id, v, { module }), [inputId, value, tab]);
      report.interactions.push({ label: tab + ':' + label, ...r }); save();
      console.log(tab + ':' + label, 'settled', r.settledMs, 'net', r.netSettledMs, 'LT', r.longTaskMs, r.requests.map(q => `${q.url.split('/').slice(-1)[0]}@${q.offset ?? ''} ${q.ms}/${q.netMs}ms ${q.kb}kB w=${q.timing && Math.round(q.timing.queryMs ?? -1)}`).join(' | '));
    }
  }
  report.server.afterInteractions = memOf(server.pid);
  if (!skipEquivalence) {
    const t = Date.now();
    report.equivalence = await page.evaluate(`(${pageEquivalence.toString()})()`);
    report.equivalenceMs = Date.now() - t;
  }
  report.server.final = memOf(server.pid);
  report.errors.push(...[]);
  report.finishedAt = new Date().toISOString();
  save();
  console.log('server', JSON.stringify(report.server), 'equivalence cases', Object.keys(report.equivalence).length);
})().catch(e => { report.fatal = String(e && e.stack || e); save(); console.error(e); process.exitCode = 1; })
  .finally(async () => { try { await browser?.close(); } catch (_) {} try { server?.kill('SIGTERM'); } catch (_) {} });
