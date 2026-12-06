'use strict';
// Akış K · Genel Bakış Koleksiyon vitrini görsel ölçümü (L1/L2). Yalnız sentetik veri.
// node bench-showcase.js --app-root <kök>/resources/app --out x.json [--dpr 1|2] [--shots dir] [--rows 2000]
// F akışının benchmark-e2e-images.js kurulumuyla aynı sunucu/fixture düzeni (kısaltılmış): görselli Koleksiyon
// satırları (1/3 özel `collection-shared:` → no-store) + ay alanı. Ölçüm: temiz profil → Genel Bakış ilk açılış, yeniden yükleme.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn, spawnSync } = require('node:child_process'); const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const arg = (n, f) => { const i = process.argv.indexOf(n); return i < 0 ? f : process.argv[i + 1]; };
const app = path.resolve(arg('--app-root')), out = path.resolve(arg('--out', 'showcase.json')), dpr = Number(arg('--dpr', 1)), rows = Number(arg('--rows', 2000)), shots = arg('--shots', ''), shown = arg('--shown', '0') === '1', force = arg('--force', '0') === '1';
const { initializeBenchmarkState } = require(path.join(app, 'scripts/lib/startup-benchmark'));
const delay = ms => new Promise(r => setTimeout(r, ms)); const report = { app, dpr, shown, force, scenarios: [], errors: [] };
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-k-')); const sock = net.createServer(); await new Promise(r => sock.listen(0, '127.0.0.1', r)); const port = sock.address().port; await new Promise(r => sock.close(r));
  const base = 'http://127.0.0.1:' + port, source = path.join(root, 'source');
  const g = spawnSync(process.execPath, [path.join(app, 'scripts/generate-demo-data.js'), source, '--rows', String(rows), '--seed', '7'], { cwd: app, encoding: 'utf8' }); assert.equal(g.status, 0, g.stderr); initializeBenchmarkState(root);
  const envSrc = fs.readFileSync(path.join(__dirname, '../../../../resources/app/scripts/benchmark-e2e-images.js'), 'utf8').match(/const env = (\{.*\});/)[1];
  const env = eval('(' + envSrc.replace(/process\.env/, 'process.env') + ')'.replace('', ''));
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, host: '127.0.0.1', sourceFolder: source, updates: { enabled: false } }));
  const log = fs.openSync(path.join(root, 'server.log'), 'a'); const server = spawn(process.execPath, ['server/server.js'], { cwd: app, env, stdio: ['ignore', log, log] });
  let cookie = ''; const api = async (u, b, m = 'POST') => { const r = await fetch(base + u, { method: b === undefined ? 'GET' : m, headers: { cookie, 'Content-Type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); if (!r.ok) throw Error(u + ' ' + r.status); return r; };
  for (let i = 0; i < 240; i++) { try { await api('/api/status'); break; } catch (_) { await delay(250); } }
  const login = await api('/api/user-login', { userId: 'moderator', password: 'synthetic-perf-only-123', newPassword: 'synthetic-perf-only-123' }); cookie = login.headers.get('set-cookie').split(';')[0];
  await api('/api/refresh', {}); for (;;) { const s = await (await api('/api/refresh-status')).json(); if (!s.running) break; await delay(250); }
  const launch = async dir => { const c = await chromium.launchPersistentContext(dir, { headless: true, args: ['--no-sandbox'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr, reducedMotion: 'reduce' }); const k = cookie.indexOf('='); await c.addCookies([{ name: cookie.slice(0, k), value: cookie.slice(k + 1), url: base, httpOnly: true }]); await c.addInitScript(() => { localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'tr'); localStorage.setItem('bl.user.moderator.lcw_theme', 'light'); for (const k of ['bl.releaseNotes.lastSeenStable.v1', 'bl.user.moderator.bl.releaseNotes.lastSeenStable.v1']) localStorage.setItem(k, '99.0.0'); }); await c.route('https://**', r => r.abort()); if (force) await c.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = '.ovHome>[data-overview-widget="collectionPreview"].ovHomeOff,.ovHome>[data-overview-widget="collectionSummary"].ovHomeOff{display:block!important;position:relative!important;grid-column:1/-1!important;width:760px!important;height:auto!important;min-height:200px;order:99}'; document.head.appendChild(st); }); }); return c; };
  const boot = async (page, reload) => { if (reload) await page.reload({ waitUntil: 'domcontentloaded' }); else await page.goto(base + '/?module=overview', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('[data-boot-continue]', { timeout: 300000 }); await page.click('[data-boot-continue]'); await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 300000 }); await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close())); };
  // fixture
  const c0 = await launch(path.join(root, 'p0')); const p0 = await c0.newPage(); await boot(p0, false);
  const images = await p0.evaluate(async () => { const out = []; for (let i = 0; i < 12; i++) { const c = new OffscreenCanvas(1000, 1250), x = c.getContext('2d'); let s = (i + 1) * 2654435761 >>> 0; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; const gr = x.createLinearGradient(0, 0, 1000, 1250); gr.addColorStop(0, `hsl(${i * 30},60%,70%)`); gr.addColorStop(1, `hsl(${i * 30 + 120},50%,35%)`); x.fillStyle = gr; x.fillRect(0, 0, 1000, 1250); const d = x.getImageData(0, 0, 1000, 1250); for (let p = 0; p < d.data.length; p += 4) { const n = (rnd() - .5) * 40; d.data[p] += n; d.data[p + 1] += n; d.data[p + 2] += n; } x.putImageData(d, 0, 0); x.strokeStyle = '#000'; x.lineWidth = 3; for (let k = 0; k < 40; k++) { x.beginPath(); x.moveTo(rnd() * 1000, rnd() * 1250); x.lineTo(rnd() * 1000, rnd() * 1250); x.stroke(); } x.fillStyle = '#fff'; x.font = 'bold 160px sans-serif'; x.fillText('M' + i, 300, 650); const b = await c.convertToBlob({ type: 'image/jpeg', quality: .82 }); out.push(await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(b); })); } return out; });
  await c0.close();
  const kol = []; const N = 36;
  for (let i = 0; i < N; i++) { const priv = i % 3 === 0; const r = await (await api('/api/collection-images', { rowId: priv ? `collection-shared:moderator:k${i}` : `kol-${i}`, filename: `k${i}.jpg`, mimeType: 'image/jpeg', base64: images[i % images.length] })).json();
    kol.push({ id: i + 1, plmId: `9${700000 + i}`, colourCode: `K${i % 9}`, modelKod: `KM-${i}`, inStoreMonth: i < 18 ? '2027-01' : '2027-02', durum: 'Onaylandı', img: r.image.url, imgRef: r.image.id, adet: 100 + i }); }
  await api('/api/collection-workspaces/moderator', { rows: kol, nextId: N + 1 }, 'PUT');
  report.fixture = { kol: N, imageBytes: images.map(b => Math.floor(b.length * 3 / 4)) };
  // ölçüm: temiz profil
  const ctx = await launch(path.join(root, 'p1')); const page = await ctx.newPage(); page.on('pageerror', e => report.errors.push(e.message));
  const cdp = await ctx.newCDPSession(page); await cdp.send('Network.enable'); let reqs = new Map(), logr = [];
  cdp.on('Network.requestWillBeSent', e => { if (/\/api\/(cp|collection)-images\//.test(e.request.url)) reqs.set(e.requestId, { url: e.request.url.replace(base, ''), t: e.timestamp, type: e.type }); });
  cdp.on('Network.responseReceived', e => { const r = reqs.get(e.requestId); if (r) { r.status = e.response.status; r.disk = !!e.response.fromDiskCache; r.cc = e.response.headers['Cache-Control'] || e.response.headers['cache-control'] || ''; } });
  cdp.on('Network.requestServedFromCache', e => { const r = reqs.get(e.requestId); if (r) r.mem = true; });
  cdp.on('Network.loadingFinished', e => { const r = reqs.get(e.requestId); if (r) { r.bytes = e.encodedDataLength; logr.push(r); reqs.delete(e.requestId); } });
  const probe = () => page.evaluate(() => { const q = sel => [...document.querySelectorAll(sel)].map(i => { const r = i.getBoundingClientRect(); return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, nw: i.naturalWidth, nh: i.naturalHeight, ok: i.complete && i.naturalWidth > 0 && !/^data:image\/svg/.test(i.currentSrc), src: (i.currentSrc || '').slice(0, 24), shown: r.width > 0 }; }); return { showcase: q('.ovShowcaseProducts img'), strip: q('.ovCollectionMonthThumb img'), dpr: devicePixelRatio, tab: document.body.dataset.activeTab }; });
  const run = async (label, reload) => {
    logr = []; reqs.clear(); const t0 = Date.now(); const bootMs = await boot(page, reload).then(() => Date.now() - t0);
    const t1 = Date.now(); let first = null, all = null, snap;
    for (;;) { await delay(30); snap = await probe(); const sh = snap.showcase, vis = sh.filter(x => x.shown); if (vis.some(x => x.ok) && first === null) first = Date.now() - t1; if (vis.length && vis.every(x => x.ok)) { all = Date.now() - t1; break; } if (Date.now() - t1 > 20000) break; }
    await delay(2500); snap = await probe();
    const img = logr.filter(r => /\/api\/(cp|collection)-images\//.test(r.url)), net = img.filter(r => !r.disk && !r.mem);
    report.scenarios.push({ label, bootMs, firstShowcaseMs: first, allShowcaseMs: all, imageRequests: img.length, networkRequests: net.length, bytes: img.reduce((a, r) => a + (r.bytes || 0), 0), noStore: img.filter(r => /no-store/.test(r.cc)).length, boxes: snap.showcase.concat(snap.strip.filter(s => s.shown).slice(0, 4)).map(s => `${s.w}x${s.h}/nat${s.nw}x${s.nh}`), showcaseOk: snap.showcase.filter(s => s.ok).length, showcaseTotal: snap.showcase.length, stripShown: snap.strip.filter(s => s.shown).length, stripOk: snap.strip.filter(s => s.shown && s.ok).length, dpr: snap.dpr, urls: img.map(r => r.url.slice(0, 40) + (r.mem ? ' mem' : r.disk ? ' disk' : '')) });
    report.scenarios.at(-1).diag = await page.evaluate(() => { const w = document.querySelector('[data-overview-widget]'); const sc = document.querySelector('.ovShowcaseProducts'); const wd = sc && sc.closest('[data-overview-widget]'); const r = e => { if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; }; return { layout: (window.BLOverviewHome ? window.BLOverviewHome.state().pages.map(p => p.items.map(i => i.key + '@' + i.x + ',' + i.y + ',' + i.w + 'x' + i.h)) : null), widgetKeys: [...document.querySelectorAll('[data-overview-widget]')].map(e => e.dataset.overviewWidget + ':' + (r(e) || []).join(',')), showcaseWidget: wd && wd.dataset.overviewWidget, sc: r(sc), btn: r(sc && sc.firstElementChild), kolRows: (window.state && window.state.kol && window.state.kol.rows || window.kolRows || []).length }; });
    {
      const rec = report.scenarios.at(-1); rec.imageRequestsBeforeVisit = rec.imageRequests; rec.bytesBeforeVisit = rec.bytes;
      const nreq0 = logr.length;
      const moved = shown ? 0 : await page.evaluate(() => { const H = window.BLOverviewHome, L = window.BLOverviewLayout; const where = H && L && L.locate(H.state(), 'collectionPreview'); if (where) { H.goToPage(where.page); return where.page; } return -1; });
      const tv = Date.now(); let vAll = null, vs;
      for (;;) { await delay(30); vs = await probe(); const sh = vs.showcase.filter(x => x.shown); if (sh.length && sh.every(x => x.ok)) { vAll = Date.now() - tv; break; } if (Date.now() - tv > 15000) break; }
      await delay(1500); vs = await probe();
      const img2 = logr.slice(nreq0);
      Object.assign(rec, { visitPage: moved, visitAllShowcaseMs: vAll, visitRequests: img2.length, visitBytes: img2.reduce((a, r) => a + (r.bytes || 0), 0), visitBoxes: vs.showcase.map(x => `${x.w}x${x.h}/nat${x.nw}x${x.nh}/${x.src}`), visitOk: vs.showcase.filter(x => x.ok).length, visitTotal: vs.showcase.length });
      rec.totalRequests = logr.length; rec.totalBytes = logr.reduce((a, r) => a + (r.bytes || 0), 0);
    }
    if (shots) { fs.mkdirSync(shots, { recursive: true }); const el = await page.$('.ovShowcaseProducts'); if (el) await el.screenshot({ path: path.join(shots, `${label}-showcase.png`) }); const st = await page.$('#ovCollectionSummary'); if (st) await st.screenshot({ path: path.join(shots, `${label}-strip.png`) }); }
    fs.writeFileSync(out, JSON.stringify(report, null, 2)); console.log(label, 'ok');
  };
  const seed = async () => { await page.evaluate(() => { const H = window.BLOverviewHome, L = window.BLOverviewLayout; let st = H.state(); st = L.addWidget(st, 'collectionPreview', 0); st = L.addWidget(st, 'collectionSummary', 0); (window.BLStorage || localStorage).setItem(H.STORAGE_KEY, JSON.stringify(st)); H.reload(); }); };
  if (shown) { await page.goto(base + '/?module=overview', { waitUntil: 'domcontentloaded' }); await page.waitForSelector('[data-boot-continue]', { timeout: 300000 }); await page.click('[data-boot-continue]'); await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 300000 }); await seed(); await delay(500); }
  await run('load-1', false); await run('load-2', true); if (process.argv.includes('--loads3')) await run('load-3', true);
  report.server = { port }; fs.writeFileSync(out, JSON.stringify(report, null, 2)); await ctx.close(); server.kill(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
