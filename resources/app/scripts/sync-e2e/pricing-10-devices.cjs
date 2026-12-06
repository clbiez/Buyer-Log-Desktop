"use strict";
/* FİYAT MASASI — 10 CİHAZ / 10 KULLANICI / TEK ORTAK HUB (HTTP seviyesi E2E).
   Manuel kabul sürücüsü; `npm test` parçası DEĞİLDİR. Her cihaz ayrı veri köklü
   gerçek bir backend sürecidir (runtime.cjs). Sahte yanıt yok; sürücü yalnız
   tarayıcı istemcisinin (public/quotations.js) istek sırasını taklit eder:
   yapı değişikliği → tam PUT (satır rev = bilinen sunucu rev), fiyat/onay →
   PATCH satır olayı (baseRev), model silme → POST lines/removed.

   Kullanım (resources/app içinden; --root YENİ ve boş olmalı):
     node scripts/sync-e2e/pricing-10-devices.cjs --root=/tmp/bl-pricing10-a --seed=20261205
   Seçenekler: --port=7420 --epochs=3 --ops=6 --only=load,targeted,faults,auth,projection

   Kanıt dosyaları (root altında): operations.jsonl (kabul edilen/başarısız her
   istek), findings.json (senaryo sonuçları + ihlaller), final-device-*.json
   (cihaz başına son durum), diff-*.json (uyuşmazlık), convergence.json. */
const R = require("./runtime.cjs");
const fs = R.fs, path = R.path;
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)=(.*)$/.exec(a); return m ? [m[1], m[2]] : [a.replace(/^--/, ""), "1"]; }));
const ROOT = path.resolve(args.root || "/tmp/bl-pricing10-" + Date.now());
const SEED = Number(args.seed || 20261205), PORT = Number(args.port || 7420), N = Number(args.devices || 10);
const EPOCHS = Number(args.epochs || 3), OPS = Number(args.ops || 6);
const ONLY = new Set(String(args.only || "load,targeted,faults,auth,projection").split(","));
const MFRS = ["Alpha Knit", "Beta Tekstil", "Gamma Örme", "Delta Yarn", "Epsilon Mills", "Zeta Triko"];

// ---- deterministik PRNG ----
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rnd = mulberry32(SEED);
const pick = (list) => list[Math.floor(rnd() * list.length)];
const chance = (p) => rnd() < p;
let idSeq = 0;
const qId = (prefix) => `${prefix}-${Date.now()}-${(++idSeq).toString(36)}${Math.floor(rnd() * 1e6).toString(36)}`;
const price = () => (3 + Math.floor(rnd() * 900) / 100).toFixed(2).replace(".", ",");

// ---- kanıt günlüğü ----
fs.mkdirSync(ROOT, { recursive: true });
const opLog = fs.createWriteStream(path.join(ROOT, "operations.jsonl"), { flags: "a" });
const log = (entry) => opLog.write(JSON.stringify({ t: new Date().toISOString(), ...entry }) + "\n");
const results = []; // senaryo sonuçları
function record(name, status, detail = {}) { results.push({ name, status, ...detail }); console.log(`[${status}] ${name}` + (detail.summary ? " — " + detail.summary : "")); fs.writeFileSync(path.join(ROOT, "findings.json"), JSON.stringify({ seed: SEED, root: ROOT, results }, null, 2)); }

let servers = [], manifest, cookies = [], modCookie;
const accountOf = (i) => manifest.accounts[i];
async function call(i, url, opts = {}, meta = {}) {
  const started = Date.now();
  let r;
  try { r = await R.api(servers[i], url, { ...opts, cookie: opts.cookie || cookies[i] }); }
  catch (error) { log({ device: i, url, method: opts.method || "GET", error: String(error && error.message), ms: Date.now() - started, ...meta }); throw error; }
  if (r.status === 401 && !opts.cookie && !meta.relogin) { log({ device: i, url, relogin: true }); cookies[i] = await R.login(servers[i], accountOf(i).id); return call(i, url, opts, { ...meta, relogin: true }); }
  if ((opts.method || "GET") !== "GET" || r.status >= 400) log({ device: i, user: meta.user ?? i, url, method: opts.method || "GET", status: r.status, code: r.data && r.data.code, ms: Date.now() - started, ...meta });
  return r;
}
async function quotations(i, cookie) { const r = await call(i, "/api/quotations", { cookie }); if (r.status !== 200) throw Error("GET quotations " + r.status + " " + JSON.stringify(r.data).slice(0, 200)); return r.data; }
async function relogin(i) { cookies[i] = await R.login(servers[i], i === 0 && false ? "moderator" : accountOf(i).id); }
async function uiReady(i) { await call(i, "/api/startup/ready", { method: "POST", body: { marks: [{ name: "UI_READY", atMs: 1 }] } }); }

// ---- durum kanonikleştirme ----
function canonicalRequest(r) {
  const items = (r.items || []).map((it) => ({ id: it.id, modelKey: it.modelKey, manufacturer: it.manufacturer, price: it.price, approved: !!it.approved, dropped: !!it.dropped, removed: !!it.removed, rev: it.rev, updatedAt: it.updatedAt, updatedBy: it.updatedBy, history: (it.history || []).map((e) => e.id).sort() })).sort((a, b) => a.id.localeCompare(b.id));
  return { id: r.id, ownerId: r.ownerId, status: r.status, closedAt: r.closedAt, statusUpdatedAt: r.statusUpdatedAt, private: !!r.private, editorIds: [...(r.editorIds || [])].sort(), note: r.note, archived: !!r.archived, mergedIntoId: r.mergedIntoId || "", manufacturers: (r.manufacturers || []).map((m) => m.name).sort(), models: (r.models || []).map((m) => m.modelKey).sort(), round: r.round, items };
}
const stable = (v) => JSON.stringify(v);
async function snapshotAll(ids = null) {
  const out = [];
  for (let i = 0; i < servers.length; i++) {
    const data = await quotations(i);
    const map = new Map(data.requests.map((r) => [r.id, r]));
    out.push(map);
  }
  return out;
}
// İçerik bazlı karşılaştırma: aynı talebi gören cihazlar arasında fark.
function divergence(snaps, expectVisible) {
  const diffs = [];
  const all = new Set(); snaps.forEach((m) => m.forEach((_, id) => all.add(id)));
  for (const id of all) {
    const copies = snaps.map((m, i) => [i, m.get(id)]).filter(([, r]) => r);
    const shouldSee = expectVisible ? expectVisible(id) : null;
    if (shouldSee) {
      const missing = shouldSee.filter((i) => !snaps[i].has(id));
      if (missing.length) diffs.push({ id, kind: "missing", devices: missing });
    }
    const ref = stable(canonicalRequest(copies[0][1]));
    for (const [i, r] of copies.slice(1)) { const c = stable(canonicalRequest(r)); if (c !== ref) diffs.push({ id, kind: "content", devices: [copies[0][0], i] }); }
  }
  return diffs;
}
async function converge(label, expectVisible, { ms = 120000 } = {}) {
  const start = Date.now(); let diffs, snaps, rounds = 0;
  while (true) {
    rounds++;
    snaps = await snapshotAll();
    diffs = divergence(snaps, expectVisible);
    if (!diffs.length) break;
    if (Date.now() - start > ms) break;
    await R.delay(1000);
  }
  const elapsed = Date.now() - start;
  const entry = { label, converged: !diffs.length, elapsedMs: elapsed, rounds, diffCount: diffs.length };
  convergenceLog.push(entry); fs.writeFileSync(path.join(ROOT, "convergence.json"), JSON.stringify(convergenceLog, null, 2));
  if (diffs.length) {
    const detail = diffs.slice(0, 20).map((d) => ({ ...d, copies: d.kind === "content" ? d.devices.map((i) => canonicalRequest(snaps[i].get(d.id))) : undefined }));
    fs.writeFileSync(path.join(ROOT, `diff-${label}.json`), JSON.stringify(detail, null, 2));
  }
  console.log(`  convergence ${label}: ${diffs.length ? "NOT converged (" + diffs.length + " diffs)" : "ok"} in ${elapsed} ms`);
  return { snaps, diffs, elapsed };
}
const convergenceLog = [];

// ---- istemci taklidi ----
// Tam kayıt gövdesi: istemci qSendStructural ile aynı (bilinen satırlar sunucu rev'iyle).
function structuralBody(req) { return { ...req, items: (req.items || []).map((it) => ({ ...it })) }; }
async function putStructural(i, req, meta) {
  const r = await call(i, `/api/quotations/${encodeURIComponent(req.id)}`, { method: "PUT", body: structuralBody(req) }, meta);
  return r;
}
const accepted = []; // kabul edilen niyetler
function ack(entry) { accepted.push({ ...entry, ackAt: new Date().toISOString() }); }

function lineFrom(req, lineId) { return (req.items || []).find((it) => it.id === lineId); }
function newLine(req, modelKey, mfr, priceText = "") {
  const model = (req.items || []).find((it) => it.modelKey === modelKey) || (req.models || []).find((m) => m.modelKey === modelKey) || {};
  return { id: qId("quote-x"), modelKey, rowId: model.rowId ?? Number(String(modelKey).split(":")[1]), orderCode: "", plmId: model.plmId || "", modelCode: model.modelCode || "", license: "E2E LICENSE", category: "", colour: "", fabric: "", season: "W26", picture: "", inStoreMonth: "", quantity: 100, targetPrice: "", manufacturer: mfr, manufacturerEmail: "", price: priceText, approved: false, dropped: false, rev: 0 }; // istemci (quotations.js qNormalize/2500) yeni satıra rev:0 koyar
}

// İşlem kümesi — her biri kullanıcı u'nun kendi cihazındaki (u) son GET görünümüyle çalışır.
async function opAddManufacturer(u, req) {
  const used = new Set((req.manufacturers || []).map((m) => m.name));
  const mfr = pick(MFRS.filter((m) => !used.has(m)).concat(MFRS)); // bazen aynı üretici (eşzamanlı ekleme)
  const models = [...new Set((req.items || []).filter((it) => !it.removed).map((it) => it.modelKey))];
  if (!models.length) return null;
  const body = structuralBody(req);
  if (!used.has(mfr)) body.manufacturers = [...(body.manufacturers || []), { name: mfr, email: "" }];
  const fresh = models.filter((mk) => !(req.items || []).some((it) => it.modelKey === mk && it.manufacturer === mfr && !it.removed)).map((mk) => newLine(req, mk, mfr));
  if (!fresh.length) return null;
  body.items = body.items.concat(fresh);
  const r = await putStructural(u, body, { user: u, op: "addManufacturer", requestId: req.id, mfr, lines: fresh.map((l) => l.id) });
  if (r.status !== 200) return { ok: false, status: r.status };
  const saved = r.data.request;
  const kept = fresh.filter((l) => lineFrom(saved, l.id));
  kept.forEach((l) => ack({ kind: "line-created", user: u, requestId: req.id, lineId: l.id, modelKey: l.modelKey, mfr }));
  // İstemci: yapı kaydından sonra yeni satıra fiyat PATCH'i (gerçek sıra).
  const target = kept[0];
  if (target) await opPrice(u, saved, target.id, price());
  return { ok: true };
}
async function opPrice(u, req, lineId, value, meta = {}) {
  const line = lineFrom(req, lineId); if (!line) return null;
  const r = await call(u, `/api/quotations/${encodeURIComponent(req.id)}/lines/${encodeURIComponent(lineId)}`, { method: "PATCH", body: { price: value, baseRev: line.rev ?? null, source: "matrix" } }, { user: u, op: "price", requestId: req.id, lineId, value, ...meta });
  if (r.status === 200 && r.data.changed) { const saved = lineFrom(r.data.request, lineId); ack({ kind: "price", user: u, requestId: req.id, lineId, price: saved.price, updatedAt: saved.updatedAt, conflict: r.data.conflict }); }
  return r;
}
async function opApprove(u, req, lineId, approved) {
  const line = lineFrom(req, lineId); if (!line) return null;
  const r = await call(u, `/api/quotations/${encodeURIComponent(req.id)}/lines/${encodeURIComponent(lineId)}`, { method: "PATCH", body: { approved, baseRev: line.rev ?? null, source: "manual" } }, { user: u, op: approved ? "approve" : "unapprove", requestId: req.id, lineId });
  if (r.status === 200 && r.data.changed) { const saved = lineFrom(r.data.request, lineId); ack({ kind: approved ? "approve" : "unapprove", user: u, requestId: req.id, lineId, modelKey: line.modelKey, updatedAt: saved.updatedAt }); }
  return r;
}
async function opRemoveModel(u, req, removed) {
  const candidates = (req.items || []).filter((it) => !!it.removed === !removed);
  if (!candidates.length) return null;
  const mk = pick(candidates).modelKey;
  const lineIds = (req.items || []).filter((it) => it.modelKey === mk && !!it.removed === !removed).map((it) => it.id);
  const r = await call(u, `/api/quotations/${encodeURIComponent(req.id)}/lines/removed`, { method: "POST", body: { lineIds, removed, source: removed ? "manual" : "undo" } }, { user: u, op: removed ? "removeModel" : "restoreModel", requestId: req.id, modelKey: mk });
  if (r.status === 200 && r.data.changed) ack({ kind: removed ? "remove" : "restore", user: u, requestId: req.id, lineIds, modelKey: mk });
  return r;
}
async function opNote(u, req) {
  const body = structuralBody(req); body.note = `note by u${u} ${Date.now()}`;
  const r = await putStructural(u, body, { user: u, op: "note", requestId: req.id });
  if (r.status === 200) ack({ kind: "note", user: u, requestId: req.id, note: body.note, metaUpdatedAt: r.data.request.metaUpdatedAt });
  return r;
}
async function opStatus(u, req) {
  const status = req.status === "closed" ? "active" : "closed";
  const r = await call(u, `/api/quotations/${encodeURIComponent(req.id)}/status`, { method: "PATCH", body: { status } }, { user: u, op: "status", requestId: req.id, toStatus: status });
  if (r.status === 200) ack({ kind: "status", user: u, requestId: req.id, status, statusUpdatedAt: r.data.request.statusUpdatedAt });
  return r;
}
async function opAddModel(u, req, ownerRows) {
  const present = new Set([...(req.items || []).map((it) => it.modelKey)]);
  const free = ownerRows.filter((row) => !present.has("kol:" + row.id));
  const mfrs = (req.manufacturers || []).map((m) => m.name);
  if (!free.length || !mfrs.length) return null;
  const row = pick(free), mk = "kol:" + row.id;
  const body = structuralBody(req);
  const fresh = mfrs.map((m) => ({ ...newLine(req, mk, m), rowId: row.id, plmId: row.plmId, modelCode: row.modelKod }));
  body.items = body.items.concat(fresh);
  const r = await putStructural(u, body, { user: u, op: "addModel", requestId: req.id, modelKey: mk, lines: fresh.map((l) => l.id) });
  if (r.status === 200) fresh.filter((l) => lineFrom(r.data.request, l.id)).forEach((l) => ack({ kind: "line-created", user: u, requestId: req.id, lineId: l.id, modelKey: mk, mfr: l.manufacturer }));
  return r;
}

// ---- kurulum ----
async function boot() {
  const setup = await R.setup(ROOT, { users: N, backends: N, port: PORT });
  servers = setup.servers; manifest = setup.manifest;
  // Çevrimdışı simülasyonu: her cihaz (1..N-1) hub'a kendi symlink yolundan bağlanır; symlink bir
  // dosyaya çevrilince yalnız o cihaz ortak klasöre erişemez (ENOTDIR), diğerleri etkilenmez.
  fs.mkdirSync(path.join(ROOT, "links"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "links", "offline-target"), "not a directory");
  for (let i = 1; i < N; i++) {
    const link = linkOf(i); fs.symlinkSync(manifest.hub, link);
    await R.stopServer(servers[i]);
    servers[i] = await R.startServer(path.join(ROOT, "device-" + i), PORT + i, link);
  }
  modCookie = await R.login(servers[0], "moderator");
  // Her sahip için Koleksiyon (6 model) ve diğer 9 kullanıcıya edit izni (moderatör, device-0).
  const rowsByOwner = {};
  for (let o = 0; o < N; o++) {
    const owner = accountOf(o).id;
    if (o !== 0) R.check(await R.api(servers[0], "/api/collection-permissions/moderator", { method: "PUT", cookie: modCookie, body: { ownerId: owner, level: "edit" } }));
    const current = R.check(await R.api(servers[0], "/api/collection-workspaces/" + owner, { cookie: modCookie })).workspace;
    let rows = current.rows || [];
    if (o !== 0) {
      rows = Array.from({ length: 6 }, (_, k) => ({ id: k + 1, modelKod: `O${o}-M${k + 1}`, plmId: `PLM-${o}-${k + 1}`, season: "W26", country: "China", lisans: "E2E LICENSE", licensor: "E2E LICENSOR", qty: 100, pricing: {}, confirmedManufacturer: "", trPrice: "400", trFx: "", exFactory: "2026-10-25" }));
      R.check(await R.api(servers[0], "/api/collection-workspaces/" + owner, { method: "PUT", cookie: modCookie, body: { rows, manufacturers: MFRS.map((name) => ({ name, email: "" })), customColumns: [], nextId: 1000, expectedRevision: current._revision || 0 } }));
    }
    rowsByOwner[owner] = rows.slice(0, 6).map((r) => ({ id: r.id, modelKod: r.modelKod, plmId: r.plmId }));
    for (let u = 0; u < N; u++) if (u !== o) R.check(await R.api(servers[0], "/api/collection-permissions/" + accountOf(u).id, { method: "PUT", cookie: modCookie, body: { ownerId: owner, level: "edit" } }));
  }
  // Kullanıcı i kendi cihazında (device-i) çalışır. İzin değişikliği oturumu yeniler; giriş izinlerden sonra.
  for (let i = 0; i < N; i++) cookies[i] = await R.login(servers[i], accountOf(i).id);
  // Her cihaz izinleri hub'dan alana kadar bekle (GET quotations.collectionAccess).
  const t0 = Date.now();
  for (let i = 0; i < N; i++) {
    await uiReady(i);
    await R.until(async () => {
      for (let o = 0; o < N; o++) if (o !== i) await R.api(servers[i], "/api/collection-workspaces/" + accountOf(o).id, { cookie: cookies[i] });
      const data = await quotations(i);
      const ok = manifest.accounts.filter((a, k) => k !== i).every((a) => data.collectionAccess[a.id] === "edit");
      return ok;
    }, { ms: 180000, interval: 1500, label: "collection permissions on device " + i });
  }
  console.log("permissions propagated in", Date.now() - t0, "ms");
  fs.writeFileSync(path.join(ROOT, "rows-by-owner.json"), JSON.stringify(rowsByOwner, null, 2));
  return rowsByOwner;
}

async function createRequests(rowsByOwner, perUser = 2) {
  const created = [];
  await Promise.all(Array.from({ length: N }, async (_, u) => {
    const owner = accountOf(u);
    for (let k = 0; k < perUser; k++) {
      const rows = rowsByOwner[owner.id].slice(k * 3, k * 3 + 3);
      const mfrs = MFRS.slice(k, k + 2);
      const createdAt = new Date().toISOString();
      const req = { id: qId("quotation"), source: "collection", createdAt, updatedAt: createdAt, status: "active", closedAt: "", ownerId: owner.id, ownerName: owner.username, editorIds: [], note: "", capacityConfirmed: false, manufacturers: mfrs.map((name) => ({ name, email: "" })), items: [], models: [], sortOrder: Date.now() };
      rows.forEach((row, ri) => mfrs.forEach((m, mi) => req.items.push({ id: qId(`quote-${ri}-${mi}`), modelKey: "kol:" + row.id, rowId: row.id, orderCode: "", plmId: row.plmId, modelCode: row.modelKod, license: "E2E LICENSE", category: "", colour: "", fabric: "", season: "W26", picture: "", inStoreMonth: "", quantity: 100, targetPrice: "", manufacturer: m, manufacturerEmail: "", price: "", approved: false, dropped: false })));
      const r = await call(u, "/api/quotations", { method: "POST", body: req }, { user: u, op: "create", requestId: req.id });
      if (r.status !== 201) throw Error("create failed " + r.status + JSON.stringify(r.data));
      r.data.request.items.forEach((it) => ack({ kind: "line-created", user: u, requestId: req.id, lineId: it.id, modelKey: it.modelKey, mfr: it.manufacturer }));
      created.push({ id: req.id, owner: u });
    }
  }));
  return created;
}

// ---- değişmezler ----
function invariants(snaps, label) {
  const violations = [], info = {};
  const acceptedLines = accepted.filter((a) => a.kind === "line-created");
  const removedAcked = new Set(accepted.filter((a) => a.kind === "remove").flatMap((a) => a.lineIds));
  snaps.forEach((map, dev) => {
    for (const req of map.values()) {
      const active = (req.items || []).filter((it) => !it.removed);
      // Onay tekliği: talep içinde model başına en fazla bir onaylı etkin satır.
      const approvedByModel = new Map();
      active.filter((it) => it.approved).forEach((it) => approvedByModel.set(it.modelKey, [...(approvedByModel.get(it.modelKey) || []), it.id]));
      for (const [mk, ids] of approvedByModel) if (ids.length > 1) violations.push({ type: "APPROVAL_UNIQUENESS", device: dev, requestId: req.id, modelKey: mk, lineIds: ids });
      // Aynı model × üretici hücresinde iki etkin satır.
      const cells = new Map();
      active.forEach((it) => { const k = it.modelKey + "|" + it.manufacturer.toLocaleUpperCase("tr-TR"); cells.set(k, [...(cells.get(k) || []), it.id]); });
      for (const [k, ids] of cells) if (ids.length > 1) violations.push({ type: "DUPLICATE_CELL", device: dev, requestId: req.id, cell: k, lineIds: ids, states: ids.map((id) => { const it = lineFrom(req, id); return { id, price: it.price, approved: it.approved, rev: it.rev }; }) });
      // Defter tutarlılığı: son fiyat = defterdeki son teklif olayı.
      for (const it of req.items || []) {
        const offers = (it.history || []).filter((e) => e.type === "offer");
        if (offers.length && String(offers[offers.length - 1].price) !== String(it.price)) violations.push({ type: "LEDGER_PRICE_MISMATCH", device: dev, requestId: req.id, lineId: it.id, price: it.price, lastOffer: offers[offers.length - 1] });
        const appr = (it.history || []).filter((e) => e.type === "approve" || e.type === "unapprove");
        if (appr.length && (appr[appr.length - 1].type === "approve") !== !!it.approved) violations.push({ type: "LEDGER_APPROVAL_MISMATCH", device: dev, requestId: req.id, lineId: it.id, approved: it.approved, lastEvent: appr[appr.length - 1] });
      }
      // Kullanılan üretici listede.
      const listed = new Set((req.manufacturers || []).map((m) => m.name.toLocaleUpperCase("tr-TR")));
      for (const it of active) if (!listed.has(it.manufacturer.toLocaleUpperCase("tr-TR"))) violations.push({ type: "MANUFACTURER_COLUMN_MISSING", device: dev, requestId: req.id, lineId: it.id, mfr: it.manufacturer });
    }
  });
  // Kabul edilen satır kaybolmamalı (hiçbir cihazda): talebi gören her cihazda satır var.
  const byReq = new Map(); acceptedLines.forEach((a) => byReq.set(a.requestId, [...(byReq.get(a.requestId) || []), a]));
  snaps.forEach((map, dev) => {
    for (const [rid, lines] of byReq) {
      const req = map.get(rid); if (!req) continue;
      const host = req.archived ? null : req;
      for (const a of lines) if (!lineFrom(req, a.lineId)) {
        // Tasarım: aynı hücrede başka etkin satır varken durumsuz eşzamanlı kopya fazlalıktır (withoutRedundantLines).
        const twin = (req.items || []).some((it) => !it.removed && it.modelKey === a.modelKey && String(it.manufacturer).toLocaleUpperCase("tr-TR") === String(a.mfr).toLocaleUpperCase("tr-TR"));
        if (twin) { info.redundantStatelessDropped = (info.redundantStatelessDropped || 0) + 1; continue; }
        violations.push({ type: "ACKED_LINE_LOST", device: dev, requestId: rid, lineId: a.lineId, by: a.user, modelKey: a.modelKey, mfr: a.mfr });
      } else if (lineFrom(req, a.lineId).removed && !removedAcked.has(a.lineId)) violations.push({ type: "LINE_REMOVED_WITHOUT_REMOVE", device: dev, requestId: rid, lineId: a.lineId });
    }
  });
  // Kabul edilen her fiyat, defterde (yazanı ve zamanıyla) bulunmalı.
  for (const a of accepted.filter((x) => x.kind === "price" && !x.expectedRejected)) {
    snaps.forEach((map, dev) => {
      const req = map.get(a.requestId); if (!req) return;
      const it = lineFrom(req, a.lineId); if (!it) return;
      if (!(it.history || []).some((e) => e.type === "offer" && e.by === accountOf(a.user).id && e.at === a.updatedAt && String(e.price) === String(a.price))) violations.push({ type: "ACKED_PRICE_EVENT_LOST", device: dev, requestId: a.requestId, lineId: a.lineId, user: a.user, price: a.price, at: a.updatedAt });
    });
  }
  // Son fiyat = aynı satırdaki en geç kabul edilen fiyat (tüm yazımlar aynı makine saatinde).
  const lastPrice = new Map();
  for (const a of accepted.filter((x) => x.kind === "price" && !x.expectedRejected)) { const k = a.requestId + "|" + a.lineId; if (!lastPrice.has(k) || lastPrice.get(k).updatedAt < a.updatedAt) lastPrice.set(k, a); }
  for (const [k, a] of lastPrice) snaps.forEach((map, dev) => {
    const req = map.get(a.requestId); if (!req) return; const it = lineFrom(req, a.lineId); if (!it) return;
    const later = (it.history || []).some((e) => e.type === "offer" && e.at > a.updatedAt);
    if (!later && String(it.price) !== String(a.price)) violations.push({ type: "LAST_ACKED_PRICE_NOT_FINAL", device: dev, requestId: a.requestId, lineId: a.lineId, expected: a.price, actual: it.price, at: a.updatedAt, lineUpdatedAt: it.updatedAt });
  });
  // Son not / durum = en geç kabul edilen.
  const lastOf = (kind, stampKey) => { const m = new Map(); accepted.filter((x) => x.kind === kind).forEach((a) => { if (!m.has(a.requestId) || String(m.get(a.requestId)[stampKey]) < String(a[stampKey])) m.set(a.requestId, a); }); return m; };
  for (const [rid, a] of lastOf("note", "metaUpdatedAt")) snaps.forEach((map, dev) => { const r = map.get(rid); if (r && !r.archived && String(r.metaUpdatedAt) <= String(a.metaUpdatedAt) && r.note !== a.note) violations.push({ type: "NOTE_LOST", device: dev, requestId: rid, expected: a.note, actual: r.note }); });
  for (const [rid, a] of lastOf("status", "statusUpdatedAt")) snaps.forEach((map, dev) => { const r = map.get(rid); if (r && r.status !== a.status && String(r.statusUpdatedAt || "") <= String(a.statusUpdatedAt)) violations.push({ type: "STATUS_NOT_FINAL", device: dev, requestId: rid, expected: a.status, actual: r.status }); });
  const summary = violations.reduce((acc, v) => { acc[v.type] = (acc[v.type] || 0) + 1; return acc; }, {});
  fs.writeFileSync(path.join(ROOT, `violations-${label}.json`), JSON.stringify({ info, violations: violations.slice(0, 400) }, null, 2));
  return { violations, summary: { ...summary, ...(Object.keys(info).length ? { _info: info } : {}) } };
}
function saveFinal(snaps, label) { snaps.forEach((map, i) => fs.writeFileSync(path.join(ROOT, `final-${label}-device-${i}.json`), JSON.stringify([...map.values()], null, 1))); }

// ---- senaryolar ----
async function scenarioLoad(rowsByOwner) {
  await createRequests(rowsByOwner, 2);
  const visibleAll = () => [...Array(N).keys()];
  let c = await converge("initial", visibleAll);
  record("S1.0 başlangıç 20 talep 10 cihaza yayılır", c.diffs.length ? "FAIL" : "PASS", { summary: `${c.elapsed} ms` });
  for (let e = 1; e <= EPOCHS; e++) {
    const stats = { ok: 0, fail: 0, byStatus: {} };
    await Promise.all(Array.from({ length: N }, async (_, u) => {
      for (let k = 0; k < OPS; k++) {
        const view = await quotations(u);
        const others = view.requests.filter((r) => r.ownerId !== accountOf(u).id && !r.archived);
        if (!others.length) break;
        const req = pick(others);
        const ownerRows = rowsByOwner[req.ownerId] || [];
        const active = (req.items || []).filter((it) => !it.removed);
        const roll = rnd();
        let r = null;
        try {
          if (roll < 0.35 && active.length) r = await opPrice(u, req, pick(active).id, price());
          else if (roll < 0.5 && active.some((it) => it.price)) r = await opApprove(u, req, pick(active.filter((it) => it.price)).id, true);
          else if (roll < 0.56 && active.some((it) => it.approved)) r = await opApprove(u, req, pick(active.filter((it) => it.approved)).id, false);
          else if (roll < 0.68) r = await opAddManufacturer(u, req);
          else if (roll < 0.75) r = await opAddModel(u, req, ownerRows);
          else if (roll < 0.81) r = await opRemoveModel(u, req, true);
          else if (roll < 0.85) r = await opRemoveModel(u, req, false);
          else if (roll < 0.92) r = await opNote(u, req);
          else r = await opStatus(u, req);
        } catch (error) { log({ user: u, op: "exception", error: String(error && error.stack) }); stats.fail++; continue; }
        const status = r && (r.status ?? (r.ok ? 200 : 0));
        if (status) stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
        await R.delay(Math.floor(rnd() * 150));
      }
    }));
    c = await converge("epoch-" + e, visibleAll);
    const inv = invariants(c.snaps, "epoch-" + e);
    saveFinal(c.snaps, "epoch-" + e);
    record(`S1.${e} epoch ${e}: ${N} kullanıcı eşzamanlı başkalarının taleplerine yazar`, c.diffs.length || inv.violations.length ? "FAIL" : "PASS", { summary: `yakınsama ${c.diffs.length ? "YOK" : c.elapsed + " ms"}; HTTP ${JSON.stringify(stats.byStatus)}; ihlal ${JSON.stringify(inv.summary)}`, convergenceMs: c.elapsed, httpStatus: stats.byStatus, violations: inv.summary });
  }
}

// Hedefli: iki cihazda aynı talep × model için eşzamanlı farklı üretici onayı.
async function scenarioApprovalUniqueness() {
  const owner = 3, a = 4, b = 5;
  const view = await quotations(owner);
  const req = view.requests.find((r) => r.ownerId === accountOf(owner).id && !r.archived);
  const byModel = new Map(); (req.items || []).filter((it) => !it.removed).forEach((it) => byModel.set(it.modelKey, [...(byModel.get(it.modelKey) || []), it]));
  const [mk, lines] = [...byModel].find(([, l]) => l.length >= 2);
  // Ön koşul: iki satıra fiyat (sahip cihazında) ve onaysız başlangıç; her iki cihaz bunu görsün.
  for (const it of lines.slice(0, 2)) { let fresh = (await quotations(owner)).requests.find((r) => r.id === req.id); await opPrice(owner, fresh, it.id, price()); if (lineFrom(fresh, it.id).approved) await opApprove(owner, (await quotations(owner)).requests.find((r) => r.id === req.id), it.id, false); }
  for (const it of lines) { const fresh = (await quotations(owner)).requests.find((r) => r.id === req.id); if (lineFrom(fresh, it.id).approved) await opApprove(owner, fresh, it.id, false); }
  await converge("approval-pre", () => [...Array(N).keys()]);
  const va = (await quotations(a)).requests.find((r) => r.id === req.id), vb = (await quotations(b)).requests.find((r) => r.id === req.id);
  const [ra, rb] = await Promise.all([opApprove(a, va, lines[0].id, true), opApprove(b, vb, lines[1].id, true)]);
  const c = await converge("approval-post", () => [...Array(N).keys()]);
  const finals = c.snaps.map((m) => (m.get(req.id).items || []).filter((it) => it.modelKey === mk && !it.removed && it.approved).map((it) => it.manufacturer));
  const bad = finals.filter((x) => x.length > 1).length;
  record("S2 eşzamanlı onay iki cihazda (aynı talep, aynı model, farklı üretici)", bad ? "FAIL" : "PASS", { summary: `cihaz${a}:${ra.status} cihaz${b}:${rb.status}; son durumda ${bad}/${N} cihazda model başına >1 onay: ${JSON.stringify(finals[0])}`, requestId: req.id, modelKey: mk, finals });
}

// Hedefli: bayat kopyada yapılan onay / model silme, başka cihazda daha yeni girilen fiyatı ezer mi?
async function scenarioStaleEventOverwritesPrice() {
  const owner = 0, a = 2, b = 3;
  const req = (await quotations(owner)).requests.find((r) => r.ownerId === accountOf(owner).id && !r.archived && (r.items || []).filter((it) => !it.removed).length >= 2);
  const [l1, l2] = req.items.filter((it) => !it.removed);
  // Ön koşul: iki satırda bilinen fiyat (sahip), onaysız; 10 cihaz görsün.
  for (const [line, value] of [[l1, "4,00"], [l2, "4,50"]]) { const v = (await quotations(owner)).requests.find((r) => r.id === req.id); if (lineFrom(v, line.id).approved) await opApprove(owner, v, line.id, false); await opPrice(owner, (await quotations(owner)).requests.find((r) => r.id === req.id), line.id, value, { scenario: "stale-pre" }); }
  await converge("stale-pre", () => [...Array(N).keys()]);
  // S6: A yeni fiyat girer; B (henüz görmeden) aynı satırı onaylar.
  const va = (await quotations(a)).requests.find((r) => r.id === req.id), vb = (await quotations(b)).requests.find((r) => r.id === req.id);
  const pa = await opPrice(a, va, l1.id, "5,55", { scenario: "S6" });
  await R.delay(30);
  const pb = await opApprove(b, vb, l1.id, true);
  // S7: A yeni fiyat girer; B (henüz görmeden) modeli talepten siler; sonra B geri alır.
  const pa2 = await opPrice(a, (await quotations(a)).requests.find((r) => r.id === req.id), l2.id, "6,10", { scenario: "S7" });
  await R.delay(30);
  const rb = await call(b, `/api/quotations/${req.id}/lines/removed`, { method: "POST", body: { lineIds: [l2.id], removed: true, source: "manual" } }, { user: b, op: "removeLine", scenario: "S7" });
  let c = await converge("stale-mid", () => [...Array(N).keys()]);
  const restore = await call(b, `/api/quotations/${req.id}/lines/removed`, { method: "POST", body: { lineIds: [l2.id], removed: false, source: "undo" } }, { user: b, op: "restoreLine", scenario: "S7" });
  c = await converge("stale-post", () => [...Array(N).keys()]);
  const f1 = lineFrom(c.snaps[0].get(req.id), l1.id), f2 = lineFrom(c.snaps[0].get(req.id), l2.id);
  record("S6 bayat kopyadaki onay, başka cihazda daha sonra girilen fiyatı ezmez", f1.price === "5,55" ? "PASS" : "FAIL", { summary: `A fiyat 5,55 (${pa.status}, ${lineFrom(pa.data.request, l1.id).updatedAt}); B onay (${pb.status}); son: fiyat=${f1.price} onay=${f1.approved}; defter=${f1.history.map((e) => e.type + (e.price ? ":" + e.price : "") + "@" + e.at.slice(17, 23)).join(",")}`, requestId: req.id, lineId: l1.id });
  record("S7 bayat kopyada model silme + geri alma, araya girilen fiyatı silmez", f2.price === "6,10" && !f2.removed ? "PASS" : "FAIL", { summary: `A fiyat 6,10 (${pa2.status}); B sil (${rb.status}) → geri al (${restore.status}); son: fiyat='${f2.price}' removed=${f2.removed}; defter=${f2.history.map((e) => e.type + (e.price ? ":" + e.price : "")).join(",")}`, requestId: req.id, lineId: l2.id });
}

// Hedefli: aynı talebe iki cihazda aynı üreticinin eşzamanlı eklenmesi + ikisinin de fiyat girmesi.
async function scenarioConcurrentSameManufacturer() {
  const owner = 6, a = 7, b = 8;
  const req = (await quotations(owner)).requests.find((r) => r.ownerId === accountOf(owner).id && !r.archived);
  await converge("samemfr-pre", () => [...Array(N).keys()]);
  const mfr = "Omega Twin Knit";
  const go = async (u) => {
    const v = (await quotations(u)).requests.find((r) => r.id === req.id);
    const body = structuralBody(v); body.manufacturers = [...body.manufacturers, { name: mfr, email: "" }];
    const mk = (v.items || []).find((it) => !it.removed).modelKey;
    const line = newLine(v, mk, mfr); body.items = body.items.concat([line]);
    const r = await putStructural(u, body, { user: u, op: "addManufacturer-same", requestId: req.id, lines: [line.id] });
    if (r.status === 200) { ack({ kind: "line-created", user: u, requestId: req.id, lineId: line.id, modelKey: mk, mfr }); await opPrice(u, r.data.request, line.id, u === a ? "7,77" : "8,88"); }
    return { u, status: r.status, lineId: line.id };
  };
  const out = await Promise.all([go(a), go(b)]);
  const c = await converge("samemfr-post", () => [...Array(N).keys()]);
  const finalReq = c.snaps[0].get(req.id);
  const cell = (finalReq.items || []).filter((it) => it.manufacturer === mfr && !it.removed);
  record("S3 aynı üretici iki cihazda eşzamanlı eklenir, ikisi de fiyat girer (tek satırda birleşir, iki teklif defterde)", c.diffs.length || cell.length !== 1 || (cell[0].history || []).filter((e) => e.type === "offer" && ["7,77", "8,88"].includes(e.price)).length !== 2 ? "FAIL" : "PASS", { summary: `${out.map((o) => "u" + o.u + ":" + o.status).join(" ")}; hücrede ${cell.length} etkin satır: ${cell.map((it) => it.price).join(" / ")}`, cell: cell.map((it) => ({ id: it.id, price: it.price, rev: it.rev, offers: (it.history || []).filter((e) => e.type === "offer").map((e) => e.price) })) });
}

// Hedefli: sahibin birleştirmesi sırasında başka cihazda kaynak talebe fiyat girilmesi.
async function scenarioMergeRace() {
  const owner = 2, other = 9;
  const mine = (await quotations(owner)).requests.filter((r) => r.ownerId === accountOf(owner).id && !r.archived);
  if (mine.length < 2) return record("S4 birleştirme yarışı", "SKIP", { summary: "iki talep yok" });
  const [target, source] = mine;
  await converge("merge-pre", () => [...Array(N).keys()]);
  const vsrc = (await quotations(other)).requests.find((r) => r.id === source.id);
  const line = (vsrc.items || []).find((it) => !it.removed);
  const [m, p] = await Promise.all([
    call(owner, "/api/quotations/merge", { method: "POST", body: { sourceId: source.id, targetId: target.id } }, { user: owner, op: "merge" }),
    opPrice(other, vsrc, line.id, "6,66", { scenario: "merge-race" }),
  ]);
  const c = await converge("merge-post", () => [...Array(N).keys()]);
  const finalTarget = c.snaps[owner].get(target.id), finalSource = c.snaps[owner].get(source.id);
  const inTarget = (finalTarget.items || []).find((it) => it.modelKey === line.modelKey && it.manufacturer === line.manufacturer && !it.removed);
  const resurrected = c.snaps.filter((mp) => mp.has(source.id)).length; // arşivli kaynak listelerde görünmemeli
  record("S4 birleştirme ile eşzamanlı kaynak-talep fiyatı", inTarget && inTarget.price === "6,66" && !resurrected ? "PASS" : "FAIL", { summary: `merge:${m.status} price:${p && p.status}; hedefteki hücre fiyatı=${inTarget && inTarget.price}; arşivli kaynağı listeleyen cihaz=${resurrected}`, targetId: target.id, sourceId: source.id, lineId: line.id });
}

// #1310: yapısal PUT yanıtı kaybolur (sunucu kaydetti), başka kullanıcı yeni satıra fiyat girer, istemci aynı gövdeyle PUT'u yeniden dener.
async function scenarioLostResponseRetry() {
  const owner = 1, a = 1, b = 0;
  const req = (await quotations(a)).requests.find((r) => r.ownerId === accountOf(owner).id && !r.archived);
  const mfr = "Lost Response Knit";
  const body = structuralBody(req); body.manufacturers = [...body.manufacturers, { name: mfr, email: "" }];
  const mk = (req.items || []).find((it) => !it.removed).modelKey;
  const line = newLine(req, mk, mfr, "5,00"); body.items = body.items.concat([line]);
  // 1) PUT sunucuya ulaşır; istemci yanıtı alamaz (ağ kesildi) — gövde saklanır.
  const first = await putStructural(a, body, { user: a, op: "put-response-lost", requestId: req.id });
  // 1b) #1310 tam sıra: istemci, sunucunun bilmediği satıra PATCH göndermez; aynı cihazda yeni satırın bilinmediği hâli (PATCH 404) sınanır.
  const ghost = await call(a, `/api/quotations/${encodeURIComponent(req.id)}/lines/does-not-exist`, { method: "PATCH", body: { price: "1,00", baseRev: null } }, { user: a, op: "patch-unknown-line" });
  // 2) Başka cihazdaki kullanıcı yeni satırı görür ve fiyat girer.
  await R.until(async () => (await quotations(b)).requests.find((r) => r.id === req.id)?.items.some((it) => it.id === line.id), { ms: 60000, interval: 500, label: "new line visible on device " + b });
  const vb = (await quotations(b)).requests.find((r) => r.id === req.id);
  const pb = await opPrice(b, vb, line.id, "4,20", { scenario: "lost-response" });
  await converge("lostresp-mid", () => [...Array(N).keys()]);
  // 3) İstemci (qSendStructural) geçici hata sonrası aynı gövdeyle yeniden dener: satır sunucu hâlinde bilinmediği için yerel rev (0) ile gider.
  const retry = await putStructural(a, body, { user: a, op: "put-retry-same-body", requestId: req.id });
  const c = await converge("lostresp-post", () => [...Array(N).keys()]);
  const finalLine = lineFrom(c.snaps[b].get(req.id), line.id);
  record("S5 (#1310) yanıtı kaybolan yapısal PUT'un yeniden denenmesi, araya giren başka kullanıcı fiyatını ezmez", finalLine && finalLine.price === "4,20" ? "PASS" : "FAIL", { summary: `PUT1:${first.status} PATCH(bilinmeyen satır):${ghost.status} B fiyat:${pb.status}=4,20; retry PUT:${retry.status}; son fiyat=${finalLine && finalLine.price}; defter=${finalLine && finalLine.history.filter((e) => e.type === "offer").map((e) => e.price + "@" + e.by).join(",")}`, requestId: req.id, lineId: line.id });
}

// Hata: cihaz SIGKILL (yazım sırasında) + yeniden başlatma; çevrimdışı birikim; bozuk hub dosyası.
async function scenarioFaults() {
  // F1 — SIGKILL: kullanıcı 4 kendi cihazında 15 fiyatı ardışık yazarken cihaz öldürülür.
  const k = 4;
  const target = (await quotations(k)).requests.find((r) => r.ownerId !== accountOf(k).id && !r.archived);
  const acked = [];
  const writer = (async () => {
    for (let n = 0; n < 15; n++) {
      const v = (await quotations(k).catch(() => null))?.requests.find((r) => r.id === target.id); if (!v) break;
      const line = pick((v.items || []).filter((it) => !it.removed));
      const r = await opPrice(k, v, line.id, `${10 + n},00`, { scenario: "sigkill" }).catch(() => null);
      if (r && r.status === 200 && r.data.changed) acked.push({ lineId: line.id, price: lineFrom(r.data.request, line.id).price, at: lineFrom(r.data.request, line.id).updatedAt });
    }
  })();
  await R.delay(400);
  servers[k].child.kill("SIGKILL");
  await writer;
  await R.delay(300);
  servers[k] = await R.startServer(path.join(ROOT, "device-" + k), PORT + k, k ? linkOf(k) : manifest.hub);
  cookies[k] = await R.login(servers[k], accountOf(k).id); await uiReady(k);
  let c = await converge("sigkill-post", () => [...Array(N).keys()]);
  const lost = acked.filter((a) => !(lineFrom(c.snaps[0].get(target.id), a.lineId)?.history || []).some((e) => e.type === "offer" && e.at === a.at && e.price === a.price));
  record("F1 yazım sırasında cihaz SIGKILL + yeniden başlatma (soğuk açılış)", c.diffs.length || lost.length ? "FAIL" : "PASS", { summary: `kabul edilen ${acked.length} fiyat; kaybolan ${lost.length}; yakınsama ${c.diffs.length ? "YOK" : c.elapsed + " ms"}`, lost });

  // F2 — çevrimdışı birikim: cihaz 6 hub'a erişemez (sync kökü yoksa), 8 fiyat girer, geri gelir.
  const off = 6;
  setOffline(off, true);
  const offTarget = (await quotations(off)).requests.find((r) => r.ownerId !== accountOf(off).id && !r.archived && r.ownerId !== accountOf(4).id);
  const offAcked = [];
  for (let n = 0; n < 8; n++) { const v = (await quotations(off)).requests.find((r) => r.id === offTarget.id); const line = (v.items || []).filter((it) => !it.removed)[n % 3]; const r = await opPrice(off, v, line.id, `${20 + n},50`, { scenario: "offline" }); if (r.status === 200) offAcked.push({ lineId: line.id, at: lineFrom(r.data.request, line.id).updatedAt, price: lineFrom(r.data.request, line.id).price }); }
  // Bu arada çevrimiçi başka kullanıcı aynı talebin farklı satırına fiyat girer.
  const onl = 7; const vo = (await quotations(onl)).requests.find((r) => r.id === offTarget.id); const otherLine = (vo.items || []).filter((it) => !it.removed)[3] || (vo.items || []).filter((it) => !it.removed)[0];
  const po = await opPrice(onl, vo, otherLine.id, "31,31", { scenario: "offline-peer" });
  await R.delay(2000);
  setOffline(off, false);
  c = await converge("offline-post", () => [...Array(N).keys()]);
  const fr = c.snaps[0].get(offTarget.id);
  const offLost = offAcked.filter((a) => !(lineFrom(fr, a.lineId)?.history || []).some((e) => e.at === a.at && e.price === a.price));
  record("F2 çevrimdışı düzenleme birikir, hub'a dönünce yayılır", c.diffs.length || offLost.length || lineFrom(fr, otherLine.id).price !== (po.status === 200 ? "31,31" : lineFrom(fr, otherLine.id).price) ? "FAIL" : "PASS", { summary: `çevrimdışı kabul ${offAcked.length}, kayıp ${offLost.length}; eş fiyatı=${lineFrom(fr, otherLine.id).price}; yakınsama ${c.diffs.length ? "YOK" : c.elapsed + " ms"}` });

  // F3 — hub'daki bir sahip dosyası bozulur (yarım yazım). Sonra o sahibin talebine fiyat girilir.
  const victim = 8, file = path.join(manifest.hub, "BUYER_LOG_SYNC", "quotations", "v1", fileNameOf(accountOf(victim).id));
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, original.subarray(0, Math.floor(original.length / 2)));
  const vr = (await quotations(1)).requests.find((r) => r.ownerId === accountOf(victim).id && !r.archived);
  const vl = (vr.items || []).find((it) => !it.removed);
  const pv = await opPrice(1, vr, vl.id, "77,70", { scenario: "corrupt-hub" });
  c = await converge("corrupt-post", () => [...Array(N).keys()], { ms: 60000 });
  const seen = c.snaps.filter((m) => lineFrom(m.get(vr.id), vl.id)?.price === "77,70").length;
  const stillCorrupt = (() => { try { JSON.parse(fs.readFileSync(file, "utf8")); return false; } catch { return true; } })();
  record("F3 hub'da yarım/bozuk sahip replikası", seen === N ? "PASS" : "FAIL", { summary: `fiyat(${pv.status}) 60 sn içinde ${seen}/${N} cihazda; hub dosyası hâlâ bozuk=${stillCorrupt}; otomatik onarım ${stillCorrupt ? "YOK" : "var"}`, file, stillCorrupt });
  // Sonraki senaryolar için hub dosyasını elle onar (bozuk dosyayı silmek: cihazlar yerelden yeniden yayımlar).
  fs.unlinkSync(file);
  c = await converge("corrupt-repaired", () => [...Array(N).keys()]);
  record("F3b bozuk dosya elle silinince yeniden yayım", c.diffs.length ? "FAIL" : "PASS", { summary: `yakınsama ${c.diffs.length ? "YOK" : c.elapsed + " ms"}` });
}
function linkOf(i) { return path.join(ROOT, "links", "hub-device-" + i); }
function setOffline(i, offline) { const link = linkOf(i); fs.unlinkSync(link); fs.symlinkSync(offline ? path.join(ROOT, "links", "offline-target") : manifest.hub, link); log({ device: i, op: offline ? "OFFLINE" : "ONLINE" }); }
function fileNameOf(ownerId) { return `${String(ownerId).trim().replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 160).replace(/[.:]/g, "_")}.json`; }

// Yetki/gizlilik.
async function scenarioAuth() {
  const owner = 5, editor = 2, outsider = 3;
  const req = (await quotations(owner)).requests.find((r) => r.ownerId === accountOf(owner).id && !r.archived);
  // Gizli + yalnız bir editör.
  R.check(await call(owner, `/api/quotations/${req.id}/editors`, { method: "PATCH", body: { editorIds: [accountOf(editor).id] } }, { user: owner, op: "editors" }));
  R.check(await call(owner, `/api/quotations/${req.id}/privacy`, { method: "PATCH", body: { private: true } }, { user: owner, op: "privacy" }));
  const visibleTo = [owner, editor]; // cihaz 0 kullanıcı 0 ile sorgulanır (Moderatör değil)
  let c = await converge("private-post", (id) => (id === req.id ? visibleTo : [...Array(N).keys()]));
  const leaks = c.snaps.map((m, i) => [i, m.has(req.id)]).filter(([i, has]) => has && !visibleTo.includes(i)).map(([i]) => i);
  const diskLeaks = [...Array(N).keys()].filter((i) => !visibleTo.includes(i)).filter((i) => { try { return fs.readFileSync(path.join(ROOT, "device-" + i, "server", "quotations.json"), "utf8").includes(req.id); } catch { return false; } });
  record("A1 gizli talep yetkisiz cihazın API'sinde görünmez", leaks.length ? "FAIL" : "PASS", { summary: `API sızıntısı: ${JSON.stringify(leaks)}; yetkisiz cihaz diskinde önceden alınmış kopya: ${JSON.stringify(diskLeaks)} (gizlilikten önce paylaşılmıştı)`, diskLeaks });
  // Yetkisiz kullanıcı gizli talebe yazamaz (kendi cihazındaki yerel kopya üzerinden).
  const local = JSON.parse(fs.readFileSync(path.join(ROOT, "device-" + outsider, "server", "quotations.json"), "utf8")).requests?.find?.((r) => r.id === req.id);
  if (local) {
    const w = await call(outsider, `/api/quotations/${req.id}/lines/${local.items[0].id}`, { method: "PATCH", body: { price: "1,11", baseRev: null } }, { user: outsider, op: "outsider-write" });
    record("A2 yetkisiz kullanıcı gizli talebe yazamaz", w.status === 403 || w.status === 404 ? "PASS" : "FAIL", { summary: `HTTP ${w.status}` });
  }
  // Editör çevrimdışı; sahip editörü çıkarır; editör (yerel kopyası hâlâ yetki veriyor) yazar; sonra geri gelir.
  setOffline(editor, true);
  R.check(await call(owner, `/api/quotations/${req.id}/editors`, { method: "PATCH", body: { editorIds: [] } }, { user: owner, op: "editors-revoke" }));
  await R.delay(1500);
  const ve = (await quotations(editor)).requests.find((r) => r.id === req.id);
  const line = (ve.items || []).find((it) => !it.removed);
  const we = await opPrice(editor, ve, line.id, "13,13", { scenario: "revoked-offline" });
  // Beklenen: yetkisiz yerel değişiklik yayımlanmaz, editör cihazında kurtarma dosyasına alınır (B7).
  accepted.filter((a) => a.kind === "price" && a.lineId === line.id && a.price === "13,13").forEach((a) => { a.expectedRejected = true; });
  setOffline(editor, false);
  c = await converge("revoke-post", (id) => (id === req.id ? [owner] : [...Array(N).keys()]), { ms: 60000 });
  const ownerLine = lineFrom(c.snaps[owner].get(req.id), line.id);
  const published = ownerLine && ownerLine.price === "13,13";
  const editorStill = c.snaps[editor].has(req.id);
  const preservedDir = path.join(ROOT, "device-" + editor, "local", "quotation-replication-state.json.readonly-preserved");
  const preserved = fs.existsSync(preservedDir) ? fs.readdirSync(preservedDir).map((name) => JSON.parse(fs.readFileSync(path.join(preservedDir, name), "utf8"))) : [];
  const kept = preserved.some((entry) => (entry.requests || []).some((r) => r.id === req.id && (r.items || []).some((it) => it.id === line.id && it.price === "13,13")));
  record("A3 editörlükten çıkarılan kullanıcının çevrimdışı yazımı yayımlanmaz; yerelde kurtarma dosyasında korunur", published || !kept ? "FAIL" : "PASS", { summary: `editör yerel yazım HTTP ${we && we.status}; sahibin cihazında fiyat=${ownerLine && ownerLine.price} (yayımlandı=${published}); editör cihazında kurtarma dosyası=${kept}; eski editör hâlâ listeliyor=${editorStill}` });
  // Fiyat Masası ekibi (Moderatör, cihaz 0) — diğer cihazlara ulaşıyor mu?
  const team = R.check(await R.api(servers[0], "/api/quotations", { cookie: modCookie })).team;
  const t = R.check(await R.api(servers[0], "/api/quotations/team", { method: "PUT", cookie: modCookie, body: { members: { [accountOf(1).id]: "edit", [accountOf(7).id]: "view" }, revision: team._revision } }));
  await R.delay(20000);
  const seenTeam = [];
  for (let i = 0; i < N; i++) seenTeam.push(Object.keys((await quotations(i)).team.members || {}).length);
  record("A4 Moderatörün Fiyat Masası ekibi diğer kurulumlara ulaşır", seenTeam.every((n) => n === 2) ? "PASS" : "FAIL", { summary: `cihaz başına ekip üye sayısı (20 sn sonra): ${JSON.stringify(seenTeam)}` });
}

// Koleksiyon projeksiyonu: sahibin istemcisindeki gerçek qProjectForeignLineEdits ile.
const QUOTES = fs.readFileSync(path.join(R.app, "public", "quotations.js"), "utf8");
function functionSource(source, name) { const start = source.indexOf(`function ${name}(`); const open = source.indexOf("{", source.indexOf(")", start)); let depth = 0; for (let j = open; j < source.length; j++) { if (source[j] === "{") depth++; else if (source[j] === "}" && --depth === 0) return source.slice(start, j + 1); } throw Error(name); }
function makeProjector(me) {
  const storage = new Map([["lcw.quotations.projectedLineEdits.v1", "{}"]]);
  const ctx = { requests: [], writes: [] };
  const body = ["const qNorm=v=>String(v==null?'':v).trim();", "const qLoad=()=>({requests:ctx.requests});",
    "const qState={get requests(){return ctx.requests;}};let qStateVersion=0,qCurrentIndexCache={version:-1,rows:null,rowCount:-1,map:null,keys:null};const qFindCollectionRow=()=>null;const qRowsForOwner=()=>null;const qWithCollectionRead=read=>read();",
    ...["qResolveCurrentKey", "qCurrentKey", "qRequestStamp", "qCurrentLineIndex", "qCurrentIndexShape", "qSameIndexShape", "qIsCurrentLine"].map((n) => functionSource(QUOTES, n)),
    "const qCurrentUserId=()=>me;const qCanProjectToCollection=req=>req.ownerId===me;",
    "const qWritePriceToCollection=(req,item)=>{ctx.writes.push({requestId:req.id,lineId:item.id,rowId:item.rowId,manufacturer:item.manufacturer,price:item.price,approved:item.approved,dropped:item.dropped,at:item.updatedAt});return true;};",
    "const saveKolRows=()=>{};const qRefreshCollection=()=>{};const PROJECTED_KEY='lcw.quotations.projectedLineEdits.v1';", functionSource(QUOTES, "qProjectForeignLineEdits"),
    "return ()=>{qStateVersion++;return qProjectForeignLineEdits();};"].join("\n");
  const run = new Function("ctx", "me", "kolRows", "BLStorage", body)(ctx, me, [{ id: 1 }], { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)) });
  return { ctx, run };
}
async function scenarioProjection() {
  const owner = 7, editors = [1, 3, 9];
  const ownerId = accountOf(owner).id;
  const proj = makeProjector(ownerId);
  proj.ctx.requests = (await quotations(owner)).requests; proj.run(); proj.ctx.writes.length = 0; // ilk çalışma: işaretle
  const req = (await quotations(owner)).requests.find((r) => r.ownerId === ownerId && !r.archived && r.status !== "closed") || (await quotations(owner)).requests.find((r) => r.ownerId === ownerId && !r.archived);
  const models = [...new Set(req.items.filter((it) => !it.removed).map((it) => it.modelKey))].slice(0, 3);
  // Her editör kendi cihazında farklı modelde fiyat + onay verir (eşzamanlı).
  const expected = {};
  await Promise.all(editors.map(async (u, idx) => {
    const mk = models[idx % models.length];
    let v = (await quotations(u)).requests.find((r) => r.id === req.id);
    const line = v.items.find((it) => it.modelKey === mk && !it.removed);
    const r1 = await opPrice(u, v, line.id, `${40 + idx},25`, { scenario: "projection" });
    v = r1.data.request; const r2 = await opApprove(u, v, line.id, true);
    if (r2.status === 200) expected[mk] = { mfr: line.manufacturer, price: lineFrom(r2.data.request, line.id).price, rowId: line.rowId };
  }));
  await converge("projection-pre", () => [...Array(N).keys()]);
  proj.ctx.requests = (await quotations(owner)).requests; proj.run();
  const writes = proj.ctx.writes.slice();
  // Sahibin istemcisi (saveKolRows) yazımları Koleksiyon'a kaydeder: satır CAS'lı PATCH (sahip cihazında).
  const ws = R.check(await call(owner, "/api/collection-workspaces/" + ownerId)).workspace;
  const upserts = [];
  for (const w of writes) {
    const row = { ...(upserts.find((x) => x.id === w.rowId) || ws.rows.find((x) => x.id === w.rowId)) };
    row.pricing = { ...(row.pricing || {}) }; if (w.dropped) delete row.pricing[w.manufacturer]; else row.pricing[w.manufacturer] = w.price;
    if (w.approved) row.confirmedManufacturer = w.manufacturer; else if (row.confirmedManufacturer === w.manufacturer) row.confirmedManufacturer = "";
    const at = upserts.findIndex((x) => x.id === row.id); if (at >= 0) upserts[at] = row; else upserts.push(row);
  }
  const save = upserts.length ? await call(owner, "/api/collection-workspaces/" + ownerId, { method: "PATCH", body: { upserts } }, { user: owner, op: "collection-projection" }) : { status: 0 };
  // Diğer 9 cihazda Koleksiyon görünümü.
  const t0 = Date.now(); let mismatches = [];
  await R.until(async () => {
    mismatches = [];
    for (let i = 0; i < N; i++) {
      const w = (await call(i, "/api/collection-workspaces/" + ownerId)).data.workspace;
      for (const [mk, e] of Object.entries(expected)) { const row = w.rows.find((x) => x.id === e.rowId); if (!row || row.confirmedManufacturer !== e.mfr || String(row.pricing?.[e.mfr]) !== String(e.price)) mismatches.push({ device: i, mk, expected: e, got: row && { confirmed: row.confirmedManufacturer, pricing: row.pricing } }); }
    }
    return !mismatches.length;
  }, { ms: 60000, interval: 1500, label: "collection projection" }).catch(() => null);
  fs.writeFileSync(path.join(ROOT, "projection.json"), JSON.stringify({ expected, writes, save: save.status, mismatches }, null, 2));
  record("P1 onaylı fiyat/üretici sahibin Koleksiyon'una yansır ve 10 cihazda görünür", Object.keys(expected).length === writes.filter((w) => w.approved).length && !mismatches.length ? "PASS" : "FAIL", { summary: `beklenen ${Object.keys(expected).length} hücre, projeksiyon yazımı ${writes.length} (save HTTP ${save.status}); 10 cihazda uyuşmazlık ${mismatches.length}; süre ${Date.now() - t0} ms` });
  // Geri gitmeme: daha eski bir talepte sonradan yapılan düzenleme güncel onayı değiştirmemeli.
}

(async () => {
  const t0 = Date.now();
  try {
    console.log("root", ROOT, "seed", SEED);
    const rows = await boot();
    if (ONLY.has("load")) await scenarioLoad(rows);
    else { await createRequests(rows, 2); await converge("initial", () => [...Array(N).keys()]); }
    if (ONLY.has("targeted")) { await scenarioStaleEventOverwritesPrice(); await scenarioApprovalUniqueness(); await scenarioConcurrentSameManufacturer(); await scenarioMergeRace(); await scenarioLostResponseRetry(); }
    if (ONLY.has("projection")) await scenarioProjection();
    if (ONLY.has("faults")) await scenarioFaults();
    if (ONLY.has("auth")) await scenarioAuth();
    const c = await converge("final", null, { ms: 60000 });
    const inv = invariants(c.snaps, "final");
    saveFinal(c.snaps, "final");
    record("Z son yakınsama + değişmezler (tüm cihazlar)", c.diffs.length || inv.violations.length ? "FAIL" : "PASS", { summary: `fark ${c.diffs.length}; ihlal ${JSON.stringify(inv.summary)}` });
  } catch (error) {
    console.error(error); record("DRIVER_ERROR", "ERROR", { summary: String(error && error.stack).slice(0, 2000) });
  } finally {
    for (const s of servers) await R.stopServer(s).catch(() => {});
    fs.writeFileSync(path.join(ROOT, "accepted.json"), JSON.stringify(accepted, null, 1));
    console.log("done in", Math.round((Date.now() - t0) / 1000), "s; evidence:", ROOT);
    opLog.end();
  }
})();
