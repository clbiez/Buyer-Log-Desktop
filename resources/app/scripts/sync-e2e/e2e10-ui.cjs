'use strict';
/* 10 cihaz × 10 kullanıcı — Koleksiyon + Fiyat Masası gerçek tarayıcı uçtan uca kabulü
   (manuel; npm test dışı).

   Topoloji: 10 ayrı Buyer Log sunucu süreci (her biri kendi veri/yerel DB/temp kökü =
   ayrı bilgisayar), tek ortak ağ klasörü (shared hub). Her kullanıcı KENDİ cihazının
   sunucusuna bağlı ayrı bir Playwright BrowserContext kullanır. Her kullanıcı kendi
   Koleksiyonunun sahibidir ve diğer 9 kullanıcıya "edit" verir (Koleksiyon edit izni
   collection kaynaklı Fiyat Masası taleplerinde de düzenleme yetkisidir).

   Sahte yanıt, motor veya zamanlayıcı yok; ürün kodu değiştirilmez. Çıktı:
   <root>/e2e10-report.json, cihaz günlükleri <root>/device-N/server.log.

   Kullanım (resources/app içinden):
     node scripts/sync-e2e/e2e10-ui.cjs /tmp/bl-e2e10-NEW [--port 7420] [--phases C1,C2,C3,C4,P1,P2,F1,Z] */
const R = require('./runtime.cjs');
const { chromium } = require(process.env.BUYER_LOG_PLAYWRIGHT_MODULE || 'playwright');
const fs = R.fs, path = R.path;

const args = process.argv.slice(2);
const root = path.resolve(args.find(a => !a.startsWith('--')) || path.join(require('os').tmpdir(), 'bl-e2e10-' + Date.now()));
const arg = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const N = Number(arg('--devices', 10)), PORT = Number(arg('--port', 7420));
const PHASES = new Set(String(arg('--phases', 'C1,C2,C3,C4,P1,P2,F1,Z')).split(','));
const CONVERGE_MS = Number(arg('--converge-ms', 120000));
const MFRS = ['E2E MFR A', 'E2E MFR B', 'E2E MFR C'];

const report = { root, startedAt: new Date().toISOString(), devices: N, checks: [], findings: [], timings: {}, phases: {}, errors: [] };
const t0 = Date.now(), now = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
function log(...a) { console.log(`[${now()}]`, ...a); }
function check(name, ok, detail) { report.checks.push({ name, ok: Boolean(ok), detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(detail).slice(0, 700))); return ok; }
function finding(id, severity, note, evidence) { report.findings.push({ id, severity, note, evidence }); console.log('FINDING', severity, id, note); }
function save() { fs.writeFileSync(path.join(root, 'e2e10-report.json'), JSON.stringify(report, null, 2)); }

let servers = [], accounts = [], cookies = [], sessions = [], browser = null, manifest = null;
const ownerOf = i => accounts[i].id;

/* ---------------- HTTP yardımcıları ---------------- */
async function api(i, url, opts = {}) { return R.api(servers[i], url, { cookie: cookies[i], ...opts }); }
async function relogin(i) { cookies[i] = await R.login(servers[i], accounts[i].id); return cookies[i]; }
async function workspaceOn(i, ownerIndex) {
  const r = await api(i, '/api/collection-workspaces/' + encodeURIComponent(ownerOf(ownerIndex)));
  if (r.status !== 200) return { status: r.status, error: r.data };
  const ws = r.data.workspace || {};
  return { status: 200, revision: ws.revision, rows: (ws.rows || []).map(row => ({ id: row.id, modelKod: row.modelKod || '', not: row.not || '', pricing: row.pricing || {}, confirmedManufacturer: row.confirmedManufacturer || '', qty: row.qty || row.quantity || '' })), deleted: ws.deletedRows || ws.deletedRowIds || null, canEdit: r.data.access && r.data.access.canEdit };
}
const rowsDigest = ws => JSON.stringify((ws.rows || []).map(r => [r.id, r.modelKod, r.not, r.confirmedManufacturer, Object.keys(r.pricing).sort().map(k => k + '=' + r.pricing[k])]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

// Bütün cihazlar bir sahibin Koleksiyonunu aynı içerikte görene dek bekler (yalnız okuma).
async function convergeWorkspace(ownerIndex, label, predicate) {
  const started = Date.now(); let last = null, rounds = 0;
  while (Date.now() - started < CONVERGE_MS) {
    rounds++;
    const views = await Promise.all(servers.map((_, i) => workspaceOn(i, ownerIndex).catch(e => ({ status: 0, error: String(e.message) }))));
    const digests = views.map(v => v.status === 200 ? rowsDigest(v) : 'ERR' + v.status);
    const same = digests.every(d => d === digests[0]) && !digests[0].startsWith('ERR');
    last = { views, digests };
    if (same && (!predicate || predicate(views[0]))) return { ok: true, ms: Date.now() - started, rounds, view: views[0], views };
    await R.delay(2000);
  }
  const distinct = [...new Set(last.digests)].length;
  return { ok: false, ms: Date.now() - started, rounds, distinct, view: last.views[0], views: last.views };
}

/* ---------------- Tarayıcı ---------------- */
async function openUser(i) {
  const s = servers[i], account = accounts[i];
  const context = await browser.newContext({ viewport: { width: 1500, height: 880 }, reducedMotion: 'reduce' });
  const split = cookies[i].indexOf('=');
  await context.addCookies([{ name: cookies[i].slice(0, split), value: cookies[i].slice(split + 1), url: s.base, httpOnly: true }]);
  await context.addInitScript(() => {
    // Tanı: canlı akış olaylarının (Koleksiyon/Fiyat Masası) son 200'ü; uygulama davranışı değişmez.
    window.__e2eSse = [];
    const ES = window.EventSource;
    if (ES) {
      const Wrapped = function (url, options) {
        const source = new ES(url, options);
        source.addEventListener('message', event => { try { const d = String(event.data || ''); if (/collection|quotation/.test(d)) { window.__e2eSse.push({ at: Date.now(), d: d.replace(/"row":\{[^}]*\}/g, '"row":{…}').slice(0, 400) }); if (window.__e2eSse.length > 200) window.__e2eSse.shift(); } } catch (_) {} });
        return source;
      };
      Wrapped.prototype = ES.prototype; Object.assign(Wrapped, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
      window.EventSource = Wrapped;
    }
  });
  await context.addInitScript(({ id }) => {
    try {
      localStorage.setItem(`bl.user.${id}.lcw.lang.v1`, 'tr'); localStorage.setItem(`bl.user.${id}.lcw_theme`, 'light');
      for (const key of ['bl.releaseNotes.lastSeenStable.v1', `bl.user.${id}.bl.releaseNotes.lastSeenStable.v1`]) localStorage.setItem(key, '99.0.0');
    } catch (_) {}
  }, { id: account.id });
  const page = await context.newPage(), session = { i, account, context, page, errors: [], consoleErrors: [], http5xx: [] };
  page.on('pageerror', e => session.errors.push(String(e && e.message || e).slice(0, 400)));
  page.on('console', m => { if (m.type() === 'error') session.consoleErrors.push(m.text().slice(0, 300)); });
  page.on('response', r => { if (r.status() >= 500 && r.url().includes('/api/')) session.http5xx.push({ url: r.url().replace(s.base, ''), status: r.status(), at: now() }); });
  // Tanı: Koleksiyon kayıt istekleri (gövde özeti) ve yanıtları (durum, çakışmalar) — kabul edilen yazımın kanıtı.
  session.puts = [];
  page.on('requestfinished', async req => {
    if (!['PUT', 'PATCH'].includes(req.method()) || !/\/api\/collection-workspaces\//.test(req.url())) return;
    const method = req.method();
    const entry = { at: now(), method, owner: decodeURIComponent(req.url().split('/').pop()).slice(0, 8) };
    try { const body = JSON.parse(req.postData() || '{}'); const ups = body.upserts || body.rows || []; entry.upserts = ups.map(r => [r.id, r.modelKod, r.not, r._rev]); entry.deletes = body.deletes || body.deletedIds; entry.base = body.baseRevision ?? body.expectedRevision; } catch (_) { entry.body = 'unparsed'; }
    try { const res = await req.response(); entry.status = res && res.status(); const data = res ? await res.json().catch(() => null) : null; if (data) { entry.revision = data.revision ?? (data.workspace && data.workspace._revision); entry.conflicts = (data.conflicts || []).map(c => [c.id, c.reason, c.field]); entry.replication = data.replication && (data.replication.status || data.replication.state || data.replication.code); } } catch (_) {}
    session.puts.push(entry);
  });
  await page.route('https://**', route => route.abort());
  page.setDefaultTimeout(90000);
  await bootPage(session);
  return session;
}
async function bootPage(session) {
  const { page } = session;
  await page.goto(servers[session.i].base + '/?module=overview', { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => !document.getElementById('blBootGuard') || document.querySelector('[data-boot-continue]'), null, { timeout: 240000 });
  if (await page.locator('[data-boot-continue]').count()) await page.click('[data-boot-continue]');
  await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 240000 });
  await page.evaluate(() => {
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    if (!window.__e2eToasts) {
      window.__e2eToasts = [];
      const original = window.showToast;
      if (typeof original === 'function') window.showToast = function (msg, opts) { try { window.__e2eToasts.push({ at: Date.now(), msg: String(msg && msg.textContent || msg).slice(0, 300) }); } catch (_) {} return original.apply(this, arguments); };
    }
  });
}
async function toasts(session) { return session.page.evaluate(() => (window.__e2eToasts || []).splice(0)).catch(() => []); }

async function loadOwner(session, ownerIndex) {
  const ownerId = ownerOf(ownerIndex);
  await session.page.evaluate(() => { if (typeof switchTab === 'function') switchTab('koleksiyon'); });
  await session.page.waitForFunction(() => typeof kolRows !== 'undefined' && typeof kolLoadWorkspaceBatch === 'function' && typeof kolWorkspaceList !== 'undefined' && kolWorkspaceList.length > 0, null, { timeout: 120000 });
  await session.page.evaluate(async id => { await kolLoadWorkspaceBatch([id]); }, ownerId);
  await session.page.waitForFunction(id => kolWorkspaceOwnerId === id && kolWorkspaceCanEdit && !kolWorkspaceSaving, ownerId, { timeout: 90000 });
}
// Kullanıcının UI'daki "Yeni satır" eylemi: satır eklenir, açılan model hücresine GERÇEK klavye ile
// yazılır ve Enter ile onaylanır; diğer alanlar hücre değişikliği API'siyle, sonra gerçek kaydetme.
async function addRowsAndEdit(session, { models = [], edits = [], deletes = [] }) {
  const { page } = session, out = { added: [], edited: [], deleted: [] };
  for (const model of models) {
    // Satır, kimliği yeniden anahtarlansa da bulunabilsin diye önce benzersiz bir işaretle (not alanı) etiketlenir.
    const token = 'added-' + model;
    await page.evaluate(token => { addBlankKolRow(); kolApplyCollectionCellChange({ rowId: kolRows[0].id, key: 'not', value: token }); }, token);
    const currentId = () => page.evaluate(token => { const r = kolRows.find(x => x.not === token); return r ? r.id : null; }, token);
    let typed = false;
    try {
      await page.waitForFunction(token => { const r = kolRows.find(x => x.not === token); return r && document.activeElement && document.activeElement.matches(`#kolTable .editCell[data-id="${r.id}"][data-k="modelKod"]`); }, token, { timeout: 10000 });
      await page.keyboard.type(model, { delay: 5 }); await page.keyboard.press('Enter'); typed = true;
    } catch (_) {
      out.typingFallback = (out.typingFallback || 0) + 1;
      const id = await currentId();
      if (id != null) await page.evaluate(({ id, model }) => kolApplyCollectionCellChange({ rowId: id, key: 'modelKod', value: model }), { id, model });
    }
    await page.evaluate(() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); });
    const id = await currentId();
    const stored = await page.evaluate(token => (kolRows.find(r => r.not === token) || {}).modelKod, token);
    out.added.push({ id, model, stored, typed });
  }
  const tail = await page.evaluate(async ({ edits, deletes }) => {
    const out = { edited: [], deleted: [] };
    for (const e of edits) {
      const row = kolRows.find(r => (e.model ? r.modelKod === e.model : String(r.id) === String(e.rowId)));
      if (!row) { out.edited.push({ ...e, missing: true }); continue; }
      kolApplyCollectionCellChange({ rowId: row.id, key: e.key, value: e.value });
      out.edited.push({ ...e, rowId: row.id });
    }
    if (deletes.length) {
      const ids = new Set(kolRows.filter(r => deletes.includes(r.modelKod)).map(r => r.id));
      if (ids.size) { kolPushUndo(); kolRows = kolRows.filter(r => !ids.has(r.id)); saveKolRows(); }
      out.deleted = [...ids];
    }
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    const started = Date.now();
    try { await kolSaveWorkspaceNow(); } catch (error) { out.saveError = String(error && error.message || error); }
    out.saveMs = Date.now() - started;
    out.state = { saving: kolWorkspaceSaving, dirty: typeof kolHasDirtyWorkspace === 'function' ? kolHasDirtyWorkspace() : null, revision: kolWorkspaceRevision, activeEditor: typeof kolHasActiveWorkspaceEditor === 'function' ? kolHasActiveWorkspaceEditor() : null };
    return out;
  }, { edits, deletes });
  return { ...out, ...tail, added: out.added };
}
async function clientState(session) {
  return session.page.evaluate(() => ({ owner: kolWorkspaceOwnerId, revision: kolWorkspaceRevision, saving: kolWorkspaceSaving, dirty: typeof kolHasDirtyWorkspace === 'function' ? kolHasDirtyWorkspace() : null, rows: kolRows.map(r => ({ id: r.id, modelKod: r.modelKod || '', not: r.not || '' })) })).catch(e => ({ error: String(e.message) }));
}
// Kaydetmeden sonra istemcinin sunucuyla uyumlu (kirli olmayan) duruma gelmesini bekler.
async function settleClient(session, ms = 90000) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    const s = await clientState(session);
    if (!s.error && !s.saving && s.dirty === false) return { ok: true, ms: Date.now() - started, state: s };
    try { await session.page.evaluate(async () => { if (!kolWorkspaceSaving && typeof kolHasDirtyWorkspace === 'function' && kolHasDirtyWorkspace()) await kolSaveWorkspaceNow(); }); } catch (_) {}
    await R.delay(1500);
  }
  return { ok: false, ms: Date.now() - started, state: await clientState(session) };
}

/* ---------------- Fiyat Masası ---------------- */
async function openDesk(session) {
  await session.page.evaluate(() => switchTab('quotations'));
  await session.page.waitForFunction(() => window.BLPricingDesk && document.querySelector('#quotationNav'), null, { timeout: 120000 });
  await session.page.evaluate(() => window.BLPricingDesk.setScope({ all: true }));
}
async function quotationsOn(i) {
  const r = await api(i, '/api/quotations');
  if (r.status !== 200) return { status: r.status };
  const list = r.data.requests || r.data.quotations || r.data.items || [];
  return { status: 200, list };
}
function requestDigest(req) {
  if (!req) return 'MISSING';
  const lines = (req.items || req.lines || []).filter(l => !l.removed && !l.deleted).map(l => [l.id, l.manufacturer, String(l.price == null ? '' : l.price), Boolean(l.approved), Boolean(l.dropped)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return JSON.stringify({ status: req.status, archived: Boolean(req.archived), lines });
}
async function convergeRequest(requestId, label, predicate) {
  const started = Date.now(); let last;
  while (Date.now() - started < CONVERGE_MS) {
    const views = await Promise.all(servers.map((_, i) => quotationsOn(i).then(v => v.status === 200 ? v.list.find(r => r.id === requestId) : null).catch(() => null)));
    const digests = views.map(requestDigest);
    last = { digests, views };
    if (digests.every(d => d === digests[0]) && digests[0] !== 'MISSING' && (!predicate || predicate(views[0]))) return { ok: true, ms: Date.now() - started, view: views[0] };
    await R.delay(2000);
  }
  return { ok: false, ms: Date.now() - started, distinct: [...new Set(last.digests)].length, missingOn: last.digests.map((d, i) => d === 'MISSING' ? i : null).filter(x => x !== null), view: last.views.find(Boolean), digests: last.digests };
}
// Fiyat Masası listesi sahibe göre gruplanır ve başka sahiplerin grupları kapalı gelir (#1328).
// Kullanıcı gibi: sahip grubu görünene dek bekle, kapalıysa başlığına tıkla, sonra kaydı bekle.
async function revealRequest(session, requestId, ms = 120000) {
  const owner = (Object.values(requests).find(r => r.id === requestId) || {}).owner;
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (await session.page.locator(`#quotationNav [data-quotation-id="${requestId}"]`).count().catch(() => 0)) return Date.now() - started;
    if (owner) {
      const head = session.page.locator(`#quotationNav [data-q-nav-group="${owner}"]`);
      if (await head.count().catch(() => 0) && (await head.getAttribute('aria-expanded').catch(() => null)) === 'false') await head.click().catch(() => {});
    }
    await R.delay(1000);
  }
  return -1;
}
const waitDeskRequest = revealRequest;

/* ---------------- Senaryolar ---------------- */
const intents = {}; // ownerIndex -> { mustHave: Map(model -> {not}), mustNotHave: Set(model) }
function intent(ownerIndex) { return intents[ownerIndex] || (intents[ownerIndex] = { mustHave: new Map(), mustNotHave: new Set() }); }
function verifyIntents(ownerIndex, view, label) {
  const it = intent(ownerIndex), byModel = new Map();
  for (const r of view.rows) { if (!byModel.has(r.modelKod)) byModel.set(r.modelKod, []); byModel.get(r.modelKod).push(r); }
  const missing = [], wrong = [], resurrected = [], dupIds = [];
  for (const [model, expect] of it.mustHave) {
    const rows = byModel.get(model);
    if (!rows) { missing.push(model); continue; }
    if (expect.not !== undefined && rows[0].not !== expect.not) wrong.push({ model, got: rows[0].not, expected: expect.not });
  }
  for (const model of it.mustNotHave) if (byModel.has(model)) resurrected.push(model);
  const ids = view.rows.map(r => String(r.id)); const seen = new Set();
  for (const id of ids) { if (seen.has(id)) dupIds.push(id); seen.add(id); }
  const dupModels = [...byModel.entries()].filter(([m, rows]) => m && rows.length > 1).map(([m]) => m);
  check(`${label}: owner${ownerIndex} kabul edilen eklemeler mevcut`, !missing.length, { missing });
  check(`${label}: owner${ownerIndex} kabul edilen alan değerleri doğru`, !wrong.length, { wrong });
  check(`${label}: owner${ownerIndex} silinen satır dirilmedi`, !resurrected.length, { resurrected });
  check(`${label}: owner${ownerIndex} satır kimlikleri benzersiz`, !dupIds.length, { dupIds });
  check(`${label}: owner${ownerIndex} çift model satırı yok`, !dupModels.length, { dupModels });
  return { missing, wrong, resurrected, dupIds, dupModels };
}
async function uiShows(ownerIndex, label, sessionsToCheck) {
  // Canlı güncelleme: sahibin sayfası açık kullanıcı ekranları, yeniden yüklemeden son içeriği gösterir mi?
  const it = intent(ownerIndex), started = Date.now(), pending = new Set(sessionsToCheck.map(s => s.i));
  const result = {};
  const nudged = new Set();
  while (pending.size && Date.now() - started < 60000) {
    if (Date.now() - started > 15000) for (const i of pending) if (!nudged.has(i)) {
      // Kullanıcı etkileşimi (arama kutusuna odaklanıp çıkma): ertelenen uzak değişiklik bununla devam eder mi?
      nudged.add(i);
      const pendingOwner = await sessions[i].page.evaluate(() => typeof kolRemoteReloadPendingOwner !== 'undefined' ? kolRemoteReloadPendingOwner : null).catch(() => null);
      result[i] = { ...(result[i] || {}), nudgedAtMs: Date.now() - started, pendingOwnerBeforeNudge: pendingOwner };
      await sessions[i].page.focus('#kolSearch').catch(() => {});
      await sessions[i].page.evaluate(() => document.activeElement && document.activeElement.blur()).catch(() => {});
    }
    for (const i of [...pending]) {
      const s = sessions[i], state = await clientState(s);
      if (state.error || state.owner !== ownerOf(ownerIndex)) { result[i] = { otherOwner: state.owner }; pending.delete(i); continue; }
      const models = new Set(state.rows.map(r => r.modelKod));
      const missing = [...it.mustHave.keys()].filter(m => !models.has(m)), extra = [...it.mustNotHave].filter(m => models.has(m));
      result[i] = { ...(result[i] || {}), missing: missing.length, extra: extra.length, ms: Date.now() - started };
      if (!missing.length && !extra.length) pending.delete(i);
    }
    if (pending.size) await R.delay(2000);
  }
  if (pending.size) {
    const server = await workspaceOn(0, ownerIndex);
    for (const i of pending) {
      const st = await clientState(sessions[i]);
      result[i].diag = { clientRevision: st.revision, serverRevision: server.revision, dirty: st.dirty, saving: st.saving, missingModels: [...it.mustHave.keys()].filter(m => !(st.rows || []).some(r => r.modelKod === m)),
        sse: await sessions[i].page.evaluate(() => (window.__e2eSse || []).slice(-25)).catch(() => []), pendingOwner: await sessions[i].page.evaluate(() => typeof kolRemoteReloadPendingOwner !== 'undefined' ? kolRemoteReloadPendingOwner : null).catch(() => null) };
    }
  }
  check(`${label}: owner${ownerIndex} sayfası açık ekranlar yenilemeden güncel`, !pending.size, { pending: [...pending], result });
  const neededNudge = Object.entries(result).filter(([, v]) => v.nudgedAtMs).map(([i, v]) => ({ i: Number(i), pendingOwnerBeforeNudge: v.pendingOwnerBeforeNudge, resolved: !pending.has(Number(i)) }));
  (report.liveNudges = report.liveNudges || []).push({ label, ownerIndex, neededNudge });
  check(`${label}: owner${ownerIndex} canlı güncelleme etkileşim gerektirmeden 15 sn içinde geldi`, !neededNudge.length, neededNudge);
  return result;
}

async function phaseC1() {
  // Sıcak nokta: 10 kullanıcı 10 cihazdan aynı anda owner0 Koleksiyonuna satır ekler ve farklı satırların "not" alanını düzenler.
  log('C1: 10 cihaz aynı anda owner0 Koleksiyonuna yazıyor');
  await Promise.all(sessions.map(s => loadOwner(s, 0)));
  const seeded = (await workspaceOn(0, 0)).rows;
  const results = await Promise.all(sessions.map(async s => {
    const models = [`C1-U${s.i}-A`, `C1-U${s.i}-B`];
    const target = seeded[s.i % seeded.length];
    const r = await addRowsAndEdit(s, { models, edits: [{ rowId: target.id, key: 'not', value: `C1-note-U${s.i}` }] });
    return { i: s.i, r, models, target: target.modelKod };
  }));
  for (const { i, r, models, target } of results) {
    for (const m of models) intent(0).mustHave.set(m, { not: 'added-' + m });
    intent(0).mustHave.set(target, { not: `C1-note-U${i}` });
  }
  report.phases.C1 = { save: results.map(x => ({ i: x.i, saveMs: x.r.saveMs, saveError: x.r.saveError, state: x.r.state, added: x.r.added, typingFallback: x.r.typingFallback || 0 })) };
  const settle = await Promise.all(sessions.map(s => settleClient(s)));
  report.phases.C1.settle = settle.map((x, i) => ({ i, ok: x.ok, ms: x.ms }));
  check('C1: tüm istemciler kaydı tamamladı (kirli taslak kalmadı)', settle.every(x => x.ok), settle.map((x, i) => ({ i, ok: x.ok, dirty: x.state.dirty, saving: x.state.saving })));
  report.phases.C1.toasts = {}; for (const s of sessions) report.phases.C1.toasts[s.i] = await toasts(s);
  const conv = await convergeWorkspace(0, 'C1');
  report.timings.C1_converge_ms = conv.ms;
  check('C1: 10 cihazda owner0 aynı içeriğe yakınsadı', conv.ok, { distinct: conv.distinct, ms: conv.ms });
  verifyIntents(0, conv.view, 'C1');
  report.phases.C1.ui = await uiShows(0, 'C1', sessions);
  report.phases.C1.puts = Object.fromEntries(sessions.map(s => [s.i, s.puts.slice()]));
  save();
}

async function phaseC2() {
  // Dağıtık: kullanıcı i, owner (i+1)%N Koleksiyonunu düzenler (her Koleksiyonun 1 uzak editörü),
  // aynı anda owner kendi sayfası değil başka bir sahibin sayfasında çalışır.
  log('C2: her kullanıcı bir sonraki sahibin Koleksiyonuna yazıyor');
  await Promise.all(sessions.map(s => loadOwner(s, (s.i + 1) % N)));
  const results = await Promise.all(sessions.map(async s => {
    const owner = (s.i + 1) % N, models = [1, 2, 3, 4].map(k => `C2-O${owner}-U${s.i}-${k}`);
    return { owner, r: await addRowsAndEdit(s, { models }), models };
  }));
  for (const { owner, models } of results) for (const m of models) intent(owner).mustHave.set(m, { not: 'added-' + m });
  const settle = await Promise.all(sessions.map(s => settleClient(s)));
  check('C2: tüm istemciler kaydı tamamladı', settle.every(x => x.ok), settle.map((x, i) => ({ i, ok: x.ok })));
  report.phases.C2 = { save: results.map(x => ({ owner: x.owner, saveMs: x.r.saveMs, saveError: x.r.saveError })), converge: {} };
  for (let o = 0; o < N; o++) {
    const conv = await convergeWorkspace(o, 'C2');
    report.phases.C2.converge[o] = { ok: conv.ok, ms: conv.ms, distinct: conv.distinct };
    check(`C2: owner${o} 10 cihazda yakınsadı`, conv.ok, { distinct: conv.distinct, ms: conv.ms });
    verifyIntents(o, conv.view, 'C2');
  }
  save();
}

async function phaseC3() {
  // Aynı alan eşzamanlı: 10 kullanıcı owner0'ın aynı satırının "not" alanına farklı değer yazar.
  // Beklenen: tüm cihazlarda TEK değere yakınsama; kaybedenlere çakışma bildirimi (sessiz ayrışma değil).
  log('C3: aynı satır/aynı alan eşzamanlı düzenleme (owner0)');
  await Promise.all(sessions.map(s => loadOwner(s, 0)));
  const target = 'C1-U0-A';
  const results = await Promise.all(sessions.map(s => addRowsAndEdit(s, { edits: [{ model: target, key: 'not', value: `C3-U${s.i}` }] })));
  const settle = await Promise.all(sessions.map(s => settleClient(s, 60000)));
  report.phases.C3 = { save: results.map((r, i) => ({ i, saveMs: r.saveMs, saveError: r.saveError, edited: r.edited })), settle: settle.map((x, i) => ({ i, ok: x.ok, dirty: x.state.dirty })) };
  report.phases.C3.toasts = {}; for (const s of sessions) report.phases.C3.toasts[s.i] = await toasts(s);
  const conv = await convergeWorkspace(0, 'C3');
  check('C3: aynı alan çakışmasında 10 cihaz tek değere yakınsadı', conv.ok, { distinct: conv.distinct, ms: conv.ms });
  const final = conv.view && conv.view.rows.find(r => r.modelKod === target);
  report.phases.C3.winner = final && final.not;
  check('C3: kazanan değer yazılanlardan biri', final && /^C3-U\d$/.test(final.not), { final });
  if (final) intent(0).mustHave.set(target, { not: final.not });
  // İstemci ekranları da sunucudaki kazananı göstermeli (kalıcı yerel ayrışma yok).
  const shown = [];
  for (const s of sessions) { const st = await clientState(s); const row = st.rows && st.rows.find(r => r.modelKod === target); shown.push({ i: s.i, not: row && row.not, dirty: st.dirty }); }
  report.phases.C3.shown = shown;
  const diverged = shown.filter(x => x.not !== (final && final.not));
  check('C3: istemci ekranları kazanan değeri gösteriyor ya da çakışma bildirimi aldı', diverged.every(x => (report.phases.C3.toasts[x.i] || []).length > 0) , { diverged, toasts: report.phases.C3.toasts });
  const notified = Object.values(report.phases.C3.toasts).filter(list => list.length).length;
  report.phases.C3.notifiedUsers = notified;
  save();
}

async function phaseC4() {
  // Silme ↔ düzenleme yarışı: U3, U5'in eklediği satırı silerken U5 aynı satırı düzenler; U7 farklı satır ekler.
  log('C4: silme ve düzenleme yarışı (owner0)');
  await Promise.all([3, 5, 7].map(i => loadOwner(sessions[i], 0)));
  const victim = 'C1-U5-A', survivor = 'C1-U5-B';
  const [del, edit, add] = await Promise.all([
    addRowsAndEdit(sessions[3], { deletes: [victim] }),
    addRowsAndEdit(sessions[5], { edits: [{ model: victim, key: 'not', value: 'C4-edit-after-delete' }, { model: survivor, key: 'not', value: 'C4-survivor' }] }),
    addRowsAndEdit(sessions[7], { models: ['C4-U7-NEW'] }),
  ]);
  report.phases.C4 = { del, edit, add };
  await Promise.all([3, 5, 7].map(i => settleClient(sessions[i], 60000)));
  intent(0).mustHave.set('C4-U7-NEW', { not: 'added-C4-U7-NEW' });
  intent(0).mustHave.set(survivor, { not: 'C4-survivor' });
  intent(0).mustHave.delete(victim);
  const conv = await convergeWorkspace(0, 'C4');
  check('C4: silme/düzenleme yarışından sonra 10 cihaz yakınsadı', conv.ok, { distinct: conv.distinct, ms: conv.ms });
  const victimRow = conv.view && conv.view.rows.find(r => r.modelKod === victim);
  report.phases.C4.victimOutcome = victimRow ? { kept: true, not: victimRow.not } : { kept: false };
  report.phases.C4.toasts = { 3: await toasts(sessions[3]), 5: await toasts(sessions[5]) };
  verifyIntents(0, conv.view, 'C4');
  save();
}

const requests = {}; // ownerIndex -> { id, lines: [{id,rowId,model,manufacturer}] }
async function phaseP1() {
  // Her sahip kendi Koleksiyonundaki C2 satırlarından Fiyat Masası talebi oluşturur (Send to Pricing biçimi).
  log('P1: 10 sahip kendi cihazında Fiyat Masası talebi oluşturuyor');
  await Promise.all(sessions.map(s => loadOwner(s, s.i)));
  const created = await Promise.all(sessions.map(s => s.page.evaluate(async ({ mfrs }) => {
    const rows = kolRows.filter(r => /^C2-/.test(r.modelKod || '')).slice(0, 4);
    const items = rows.flatMap(row => mfrs.map((m, mi) => ({ id: `line-${row.id}-${mi}`, modelKey: 'kol:' + row.id, rowId: row.id, plmId: row.plmId || '', modelCode: row.modelKod, colour: row.colour || '', license: row.lisans || '', season: row.season || '', quantity: 100, targetPrice: '4,50', manufacturer: m, price: '', approved: false, dropped: false })));
    const r = await fetch('/api/quotations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: 'collection', status: 'active', manufacturers: mfrs.map(name => ({ name, email: '' })), items }) });
    const data = await r.json().catch(() => ({})); if (!r.ok) return { error: r.status + ' ' + JSON.stringify(data).slice(0, 300) };
    return { id: data.request.id, lines: items.map(l => ({ id: l.id, rowId: l.rowId, model: l.modelCode, manufacturer: l.manufacturer })) };
  }, { mfrs: MFRS })));
  created.forEach((c, i) => { if (!c.error) requests[i] = { ...c, owner: ownerOf(i) }; });
  check('P1: 10 talep oluşturuldu', created.every(c => !c.error && c.lines.length === 4 * MFRS.length), created.map(c => c.error || c.lines.length));
  // Talepler ortak klasörden diğer 9 cihaza ulaşmalı.
  report.phases.P1 = { visibility: {} };
  for (let o = 0; o < N; o++) {
    if (!requests[o]) continue;
    const conv = await convergeRequest(requests[o].id, 'P1');
    report.phases.P1.visibility[o] = { ok: conv.ok, ms: conv.ms, missingOn: conv.missingOn };
    check(`P1: owner${o} talebi 10 cihaza ulaştı`, conv.ok, { ms: conv.ms, missingOn: conv.missingOn, distinct: conv.distinct });
  }
  // Masa listesi: her kullanıcı kendi cihazında bir sonraki sahibin talebini listede görüyor mu?
  await Promise.all(sessions.map(s => openDesk(s)));
  const seen = await Promise.all(sessions.map(s => requests[(s.i + 1) % N] ? waitDeskRequest(s, requests[(s.i + 1) % N].id, 90000) : -2));
  report.phases.P1.deskListMs = seen;
  check('P1: Fiyat Masası listesi uzak talebi gösteriyor', seen.every(ms => ms >= 0), seen);
  save();
}

async function enterPrice(session, requestId, lineId, value) {
  const { page } = session;
  if (await revealRequest(session, requestId, 90000) < 0) return { error: 'request not visible in desk list' };
  await page.click(`#quotationNav [data-quotation-id="${requestId}"]`);
  await page.waitForSelector(`.pdCellInput[data-pd-input="${lineId}"]`, { timeout: 60000 });
  const input = page.locator(`.pdCellInput[data-pd-input="${lineId}"]`);
  const disabled = await input.isDisabled();
  if (disabled) return { disabled: true };
  await input.fill(value); await input.press('Enter');
  return { ok: true };
}
async function phaseP2() {
  // Eşzamanlı fiyat girişi: kullanıcı i, (i+1) sahibinin talebinde kendi üretici sütununa (i%3) tüm modellere fiyat girer;
  // ayrıca owner0 talebinin (sıcak nokta) farklı hücrelerine 10 kullanıcı aynı anda yazar. Sonra onay.
  log('P2: 10 cihazdan eşzamanlı fiyat girişi + onay');
  const expected = {}; // requestId -> lineId -> price
  const put = (rid, lid, v) => { (expected[rid] = expected[rid] || {})[lid] = v; };
  const hot = requests[0];
  const results = await Promise.all(sessions.map(async s => {
    const out = [];
    const target = requests[(s.i + 1) % N];
    if (target) {
      const m = s.i % MFRS.length;
      for (const line of target.lines.filter(l => l.manufacturer === MFRS[m])) {
        const value = (5 + s.i * 0.1 + line.rowId * 0.01).toFixed(2).replace('.', ',');
        const r = await enterPrice(s, target.id, line.id, value).catch(e => ({ error: String(e.message).slice(0, 200) }));
        out.push({ request: target.id, line: line.id, value, r });
        if (r.ok) put(target.id, line.id, value);
      }
    }
    if (hot && s.i !== 1) { // owner0 talebi: hücre (satır s.i%4, üretici (s.i+1)%3) — çakışmasız dağıtım
      const rowIds = [...new Set(hot.lines.map(l => l.rowId))];
      const rowId = rowIds[s.i % rowIds.length], m = (s.i + 1 + Math.floor(s.i / rowIds.length)) % MFRS.length;
      const line = hot.lines.find(l => l.rowId === rowId && l.manufacturer === MFRS[m]);
      if (line && !(expected[hot.id] && expected[hot.id][line.id])) {
        const value = (7 + s.i * 0.1).toFixed(2).replace('.', ',');
        const r = await enterPrice(s, hot.id, line.id, value).catch(e => ({ error: String(e.message).slice(0, 200) }));
        out.push({ request: hot.id, line: line.id, value, r, hot: true });
        if (r.ok) put(hot.id, line.id, value);
      }
    }
    await s.page.waitForTimeout(1500);
    return out;
  }));
  report.phases.P2 = { entries: results, toasts: {} };
  const failedEntries = results.flat().filter(e => !e.r.ok);
  check('P2: tüm fiyat girişleri UI tarafından kabul edildi', !failedEntries.length, failedEntries);
  // Onay: kullanıcı i, (i+1) talebinin ilk satırında kendi girdiği üreticiyi onaylar.
  const approvals = await Promise.all(sessions.map(async s => {
    const target = requests[(s.i + 1) % N]; if (!target) return null;
    const line = target.lines.find(l => l.manufacturer === MFRS[s.i % MFRS.length]);
    try {
      if (await revealRequest(s, target.id, 60000) < 0) throw new Error('request not visible in desk list');
      await s.page.click(`#quotationNav [data-quotation-id="${target.id}"]`);
      await s.page.waitForSelector(`[data-pd-approve="${line.id}"]`, { timeout: 60000 });
      await s.page.locator(`[data-pd-approve="${line.id}"]`).dispatchEvent('click');
      await s.page.waitForFunction(id => document.querySelector(`[data-pd-approve="${id}"]`)?.getAttribute('aria-pressed') === 'true', line.id, { timeout: 30000 });
      return { request: target.id, line: line.id, rowId: line.rowId, manufacturer: line.manufacturer, ok: true };
    } catch (e) { return { request: target.id, line: line.id, ok: false, error: String(e.message).slice(0, 200) }; }
  }));
  report.phases.P2.approvals = approvals;
  check('P2: onaylar UI tarafından kabul edildi', approvals.every(a => !a || a.ok), approvals.filter(a => a && !a.ok));
  for (const s of sessions) report.phases.P2.toasts[s.i] = await toasts(s);
  // Yakınsama: her talep 10 cihazda aynı; beklenen tüm fiyatlar ve onay mevcut.
  report.phases.P2.converge = {};
  for (let o = 0; o < N; o++) {
    const req = requests[o]; if (!req) continue;
    const want = expected[req.id] || {}, approved = approvals.find(a => a && a.request === req.id && a.ok);
    const conv = await convergeRequest(req.id, 'P2', view => {
      const lines = view.items || view.lines || [];
      return Object.entries(want).every(([lid, v]) => String((lines.find(l => l.id === lid) || {}).price || '').replace('.', ',').replace(/0+$/, '').replace(/,$/, '') === v.replace(/0+$/, '').replace(/,$/, '') || String((lines.find(l => l.id === lid) || {}).price) === v);
    });
    report.phases.P2.converge[o] = { ok: conv.ok, ms: conv.ms, distinct: conv.distinct };
    check(`P2: owner${o} talebi 10 cihazda yakınsadı ve tüm fiyatlar mevcut`, conv.ok, { ms: conv.ms, distinct: conv.distinct, want, got: conv.view && (conv.view.items || conv.view.lines || []).filter(l => l.price !== '' && l.price != null).map(l => [l.id, l.price, l.approved]) });
    if (approved && conv.view) {
      const lines = conv.view.items || conv.view.lines || [];
      const ap = lines.filter(l => l.approved && String(l.rowId || '') === String(approved.rowId));
      check(`P2: owner${o} onay tekil ve doğru üreticide`, ap.length === 1 && ap[0].id === approved.line, ap.map(l => l.id));
    }
  }
  // Koleksiyon projeksiyonu: onaylı üretici + fiyatlar sahibin Koleksiyonunda, 10 cihazda.
  report.phases.P2.projection = {};
  for (let o = 0; o < N; o++) {
    const req = requests[o], approved = approvals.find(a => a && req && a.request === req.id && a.ok); if (!req) continue;
    const want = expected[req.id] || {};
    const conv = await convergeWorkspace(o, 'P2-proj', view => {
      for (const [lid, v] of Object.entries(want)) {
        const line = req.lines.find(l => l.id === lid), row = view.rows.find(r => String(r.id) === String(line.rowId));
        if (!row || !row.pricing || !(line.manufacturer in row.pricing)) return false;
      }
      if (approved) { const row = view.rows.find(r => String(r.id) === String(approved.rowId)); if (!row || row.confirmedManufacturer !== approved.manufacturer) return false; }
      return true;
    });
    report.phases.P2.projection[o] = { ok: conv.ok, ms: conv.ms };
    check(`P2: owner${o} fiyat/onay Koleksiyona yansıdı ve 10 cihazda aynı`, conv.ok, { ms: conv.ms, distinct: conv.distinct, sample: conv.view && conv.view.rows.filter(r => Object.keys(r.pricing).length || r.confirmedManufacturer).map(r => [r.id, r.modelKod, r.pricing, r.confirmedManufacturer]) });
    if (conv.ok) verifyIntents(o, conv.view, 'P2');
  }
  // Canlı: owner0 talebi açık olan ekranlar diğer cihazlardan gelen fiyatları yenilemeden gösteriyor mu?
  const live = {};
  for (const s of sessions.slice(0, 4)) {
    await revealRequest(s, hot.id, 30000); await s.page.click(`#quotationNav [data-quotation-id="${hot.id}"]`).catch(() => {});
    await s.page.waitForTimeout(1000);
    live[s.i] = await s.page.evaluate(want => Object.entries(want).filter(([lid, v]) => (document.querySelector(`.pdCellInput[data-pd-input="${lid}"]`) || {}).value !== v).map(([lid, v]) => ({ lid, want: v, shown: (document.querySelector(`.pdCellInput[data-pd-input="${lid}"]`) || {}).value })), expected[hot.id] || {});
  }
  report.phases.P2.liveHot = live;
  check('P2: owner0 talebi diğer kullanıcı ekranlarında tüm fiyatları gösteriyor', Object.values(live).every(x => !x.length), live);
  report.phases.P2.expected = expected;
  save();
}

async function phaseF1() {
  // Hata enjeksiyonu: U4 owner0'a satır ekleyip kaydı başlatırken cihaz 4 sunucusu SIGKILL; sonra yeniden başlar.
  log('F1: kayıt sırasında cihaz 4 çöküyor');
  const s = sessions[4];
  await loadOwner(s, 0);
  const pending = s.page.evaluate(async () => {
    addBlankKolRow(); const row = kolRows[0];
    kolApplyCollectionCellChange({ rowId: row.id, key: 'modelKod', value: 'F1-U4-CRASH' });
    kolApplyCollectionCellChange({ rowId: row.id, key: 'not', value: 'added-F1-U4-CRASH' });
    try { await kolSaveWorkspaceNow(); return { ok: true }; } catch (e) { return { error: String(e.message) }; }
  }).catch(e => ({ error: String(e.message) }));
  await R.delay(150);
  servers[4].child.kill('SIGKILL');
  const res = await pending;
  report.phases.F1 = { saveDuringCrash: res };
  intent(0).mustHave.set('F1-U4-CRASH', { not: 'added-F1-U4-CRASH' });
  // Diğer 9 cihaz çalışmaya devam eder: U6 owner0'a yazar.
  await loadOwner(sessions[6], 0);
  const other = await addRowsAndEdit(sessions[6], { models: ['F1-U6-WHILE-DOWN'] });
  intent(0).mustHave.set('F1-U6-WHILE-DOWN', { not: 'added-F1-U6-WHILE-DOWN' });
  report.phases.F1.otherWrite = { saveError: other.saveError, state: other.state };
  await R.delay(5000);
  servers[4] = await R.startServer(path.join(root, 'device-4'), PORT + 4, manifest.hub);
  await relogin(4);
  // Kullanıcı sayfayı yeniler (ya da uygulama yeniden bağlanır): yerel taslak sunucuya ulaşmalı.
  const ctxCookie = cookies[4], split = ctxCookie.indexOf('=');
  await s.context.addCookies([{ name: ctxCookie.slice(0, split), value: ctxCookie.slice(split + 1), url: servers[4].base, httpOnly: true }]);
  await bootPage(s).catch(e => report.errors.push('F1 reboot ' + e.message));
  await loadOwner(s, 0).catch(e => report.errors.push('F1 load ' + e.message));
  const settled = await settleClient(s, 90000);
  report.phases.F1.afterRestart = { ok: settled.ok, dirty: settled.state.dirty, hasRow: (settled.state.rows || []).some(r => r.modelKod === 'F1-U4-CRASH') };
  report.phases.F1.toasts = await toasts(s);
  const conv = await convergeWorkspace(0, 'F1');
  check('F1: çökme sonrası 10 cihaz yakınsadı', conv.ok, { distinct: conv.distinct, ms: conv.ms });
  verifyIntents(0, conv.view, 'F1');
  save();
}

async function phaseZ() {
  // Son: sessiz bekleme sonrası tüm sahipler için tam doğrulama + iki cihazın soğuk yeniden başlatılması.
  log('Z: son doğrulama, cihaz 2 ve 7 soğuk yeniden başlatma');
  for (const i of [2, 7]) { await R.stopServer(servers[i]); servers[i] = await R.startServer(path.join(root, 'device-' + i), PORT + i, manifest.hub); await relogin(i); }
  report.phases.Z = { converge: {} };
  for (let o = 0; o < N; o++) {
    const conv = await convergeWorkspace(o, 'Z');
    report.phases.Z.converge[o] = { ok: conv.ok, ms: conv.ms, rows: conv.view && conv.view.rows.length };
    check(`Z: owner${o} soğuk açılış sonrası 10 cihazda aynı`, conv.ok, { distinct: conv.distinct });
    if (conv.view) verifyIntents(o, conv.view, 'Z');
    fs.writeFileSync(path.join(root, `final-owner${o}.json`), JSON.stringify(conv.views.map(v => ({ status: v.status, revision: v.revision, rows: v.rows })), null, 1));
  }
  for (let o = 0; o < N; o++) if (requests[o]) {
    const conv = await convergeRequest(requests[o].id, 'Z');
    check(`Z: owner${o} talebi soğuk açılış sonrası 10 cihazda aynı`, conv.ok, { distinct: conv.distinct, missingOn: conv.missingOn });
  }
  // Ortak klasör: OneDrive/çakışma yan dosyası, yetim .tmp veya kilit kalmamalı.
  const leftovers = [];
  (function walk(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (/\.write-lock$/.test(e.name)) leftovers.push(path.relative(manifest.hub, p)); walk(p); } else if (/\.tmp$/.test(e.name)) leftovers.push(path.relative(manifest.hub, p)); } })(manifest.hub);
  check('Z: ortak klasörde yetim .tmp / kilit yok', !leftovers.length, leftovers);
  save();
}

/* ---------------- Ana akış ---------------- */
(async () => {
  try {
    log('Kurulum:', N, 'cihaz, kök', root);
    const setup = await R.setup(root, { users: N, backends: N, port: PORT });
    servers = setup.servers; manifest = setup.manifest; accounts = manifest.accounts;
    report.timings.setup_s = (Date.now() - t0) / 1000;
    for (let i = 0; i < N; i++) await relogin(i);
    // Her sahip kendi cihazından diğer 9 kullanıcıya edit verir — 10 sahip EŞZAMANLI (çok yazarlı izin belgesi).
    log('İzinler: 10 sahip eşzamanlı olarak 9 kullanıcıya edit veriyor');
    const grantErrors = [];
    await Promise.all(accounts.map(async (owner, i) => {
      for (const grantee of accounts) {
        if (grantee.id === owner.id) continue;
        const r = await api(i, '/api/collection-permissions/' + encodeURIComponent(grantee.id), { method: 'PUT', body: { ownerId: owner.id, level: 'edit' } });
        if (r.status !== 200) grantErrors.push({ owner: i, grantee: grantee.id, status: r.status, data: r.data });
      }
    }));
    check('İzin: 90 edit izni hatasız yazıldı', !grantErrors.length, grantErrors.slice(0, 5));
    // İzin yakınsaması: her kullanıcı kendi cihazında 10 Koleksiyonu edit düzeyinde görmeli.
    const permStarted = Date.now(); let permView;
    while (Date.now() - permStarted < CONVERGE_MS) {
      permView = await Promise.all(servers.map((_, i) => api(i, '/api/collection-workspaces').then(r => (r.data.workspaces || []).filter(w => w.level === 'edit').length)));
      if (permView.every(n => n === N)) break;
      await R.delay(2000);
    }
    report.timings.permissions_converge_ms = Date.now() - permStarted;
    check('İzin: her cihazda kullanıcı 10 Koleksiyonu edit düzeyinde görüyor', permView.every(n => n === N), permView);
    // Ortak izin belgesindeki kayıt sayısı (çok yazarlı dosyada kayıp güncelleme var mı?)
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(manifest.hub, 'BUYER_LOG_SYNC/collection-permissions/v1.json'), 'utf8'));
      const grants = doc.grants || doc.permissions || doc.entries || [];
      const count = Array.isArray(grants) ? grants.filter(g => (g.level || g.access) === 'edit').length : Object.values(grants).reduce((n, v) => n + (typeof v === 'object' ? Object.keys(v).length : 0), 0);
      report.phases.permissionsDoc = { count };
    } catch (e) { report.phases.permissionsDoc = { error: e.message }; }
    save();

    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    log('Tarayıcılar açılıyor');
    for (let i = 0; i < N; i++) { sessions[i] = await openUser(i); log(' kullanıcı', i, 'hazır'); }
    report.timings.browsers_ready_s = (Date.now() - t0) / 1000;

    const run = async (name, fn) => {
      if (!PHASES.has(name)) return;
      const started = Date.now();
      try { await fn(); } catch (e) { report.errors.push(`${name}: ${e.stack || e.message}`); check(`${name}: senaryo tamamlandı`, false, String(e.message).slice(0, 500)); await Promise.all(sessions.map(s => s && s.page.screenshot({ path: path.join(root, `fail-${name}-u${s.i}.png`) }).catch(() => {}))); }
      report.timings[name + '_s'] = (Date.now() - started) / 1000; save();
    };
    await run('C1', phaseC1); await run('C2', phaseC2); await run('C3', phaseC3); await run('C4', phaseC4);
    await run('P1', phaseP1); await run('P2', phaseP2); await run('F1', phaseF1); await run('Z', phaseZ);

    report.pageErrors = Object.fromEntries(sessions.map(s => [s.i, s.errors]));
    report.collectionPuts = Object.fromEntries(sessions.map(s => [s.i, s.puts]));
    report.consoleErrors = Object.fromEntries(sessions.map(s => [s.i, s.consoleErrors.slice(0, 15)]));
    report.http5xx = Object.fromEntries(sessions.map(s => [s.i, s.http5xx]));
    check('Hiçbir sayfada pageerror yok', sessions.every(s => !s.errors.length), report.pageErrors);
    check('Hiçbir API çağrısı 5xx dönmedi', sessions.every(s => !s.http5xx.length), report.http5xx);
  } catch (e) {
    report.errors.push(e.stack || String(e)); console.error(e);
  } finally {
    report.finishedAt = new Date().toISOString();
    report.summary = { pass: report.checks.filter(c => c.ok).length, fail: report.checks.filter(c => !c.ok).length };
    save();
    console.log('SUMMARY', JSON.stringify(report.summary), 'report:', path.join(root, 'e2e10-report.json'));
    if (browser) await browser.close().catch(() => {});
    for (const s of servers) await R.stopServer(s).catch(() => {});
    process.exit(report.summary.fail || report.errors.length ? 1 : 0);
  }
})();
