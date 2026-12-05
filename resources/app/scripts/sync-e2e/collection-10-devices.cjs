"use strict";
/* Koleksiyon 10 cihaz / 10 kullanıcı / tek ortak hub uçtan uca sürücüsü.

   Gerçek üretim sunucusu süreçleri (server/server.js), gerçek HTTP/IAM/kira/
   replikasyon; sahte yanıt yok. Her cihaz kendi veri kökünde ayrı bir backend
   (farklı bilgisayar modeli); cihazlar yalnız ortak hub klasöründe buluşur.
   Her cihaz hub'a kendi sembolik bağlantısıyla bağlanır (root/links/dev-N); bağlantıyı
   olmayan bir hedefe çevirmek o cihazı "ağ klasörü erişilemez" durumuna sokar.

   Kullanım (resources/app içinden; root YENİ ve boş olmalı):
     node scripts/sync-e2e/collection-10-devices.cjs --root=/tmp/bl-c10-a --seed=20261205
   Seçenekler: --epochs=4 --ops=12 --port=7400 --phases=normal,faults,downgrade,restart
   Kanıtlar: root/operations.jsonl, root/epoch-*.json, root/final-*.json, root/result.json */
const R = require("./runtime.cjs");
const crypto = require("node:crypto");
const { fs, path } = R;

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = a.match(/^--([^=]+)=?(.*)$/); return m ? [m[1], m[2] === "" ? true : m[2]] : [a, true]; }));
const ROOT = path.resolve(args.root || "/tmp/bl-c10");
const SEED = Number(args.seed || 20261205);
const EPOCHS = Number(args.epochs || 4);
const OPS = Number(args.ops || 12);
const PORT = Number(args.port || 7400);
const N = Number(args.devices || 10);
const PHASES = String(args.phases || "normal,faults,downgrade,restart,targeted,corrupt").split(",");
const CONVERGE_MS = Number(args.convergeMs || 90000);

/* ---------- deterministik rastgelelik ---------- */
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rng = mulberry32(SEED);
const pick = (list) => list[Math.floor(rng() * list.length)];
const chance = (p) => rng() < p;

/* ---------- kanıt günlüğü ---------- */
fs.mkdirSync(ROOT, { recursive: true });
const opsLog = path.join(ROOT, "operations.jsonl");
const t0 = Date.now();
function log(entry) { fs.appendFileSync(opsLog, JSON.stringify({ t: Date.now() - t0, ...entry }) + "\n"); }
function save(name, value) { fs.writeFileSync(path.join(ROOT, name), JSON.stringify(value, null, 2)); }
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  return JSON.stringify(value === undefined ? null : value);
}
const sha = (v) => crypto.createHash("sha256").update(typeof v === "string" ? v : stable(v)).digest("hex").slice(0, 16);

/* ---------- topoloji ---------- */
const devices = []; // { i, server, cookie, user, link }
let manifest;
const hub = () => manifest.hub;
const linkPath = (i) => path.join(ROOT, "links", "dev-" + i);
function pointLink(i, target) {
  const l = linkPath(i);
  fs.mkdirSync(path.dirname(l), { recursive: true });
  try { fs.unlinkSync(l); } catch (_) {}
  fs.symlinkSync(target, l);
}
async function startDevice(i) {
  const d = devices[i];
  d.server = await R.startServer(path.join(ROOT, "device-" + i), PORT + i, linkPath(i));
  d.cookie = await R.login(d.server, d.user.id);
  await R.api(d.server, "/api/startup/ready", { method: "POST", cookie: d.cookie, body: { marks: [{ name: "UI_READY", atMs: 1 }] } });
  return d;
}
async function stopDevice(i, signal = "SIGTERM") {
  const d = devices[i];
  if (!d.server?.child || d.server.child.exitCode !== null) return;
  if (signal === "SIGKILL") {
    const done = new Promise((r) => d.server.child.once("exit", r));
    d.server.child.kill("SIGKILL");
    await done;
  } else await R.stopServer(d.server);
}
const owners = () => devices.map((d) => d.user.id);

/* ---------- HTTP yardımcıları ---------- */
async function apiAs(i, url, opts = {}) {
  const d = devices[i];
  try { return await R.api(d.server, url, { ...opts, cookie: d.cookie }); }
  catch (e) { return { status: 0, data: { error: String(e && e.message) } }; }
}
async function getWs(i, owner) {
  const r = await apiAs(i, "/api/collection-workspaces/" + owner);
  if (r.status !== 200) return { status: r.status, error: r.data };
  return { status: 200, ws: r.data.workspace, access: r.data.access, replication: r.data.replication };
}

/* ---------- beklenti modeli ----------
   Satırlar plmId ile izlenir (kimlik çakışmasında id değişebilir; plmId hiç
   düzenlenmez). Her epoch içinde (sahip, satır, alan) ve fiyat haritasında
   (sahip, satır, alan, üretici) tek yazar vardır; "çekişme" işlemleri bilinçli
   olarak aynı anahtara birden çok yazar gönderir. */
const expect = {
  fields: new Map(), // key -> { owner, plm, field, mfr?, value, writer, epoch, opId, contended }
  contended: new Map(), // key -> [{ value, writer, opId }]
  added: new Map(), // plm -> { owner, writer, opId, epoch, modelKod }
  deleted: new Map(), // plm -> { owner, writer, opId, epoch }
  deleteVsEdit: [], // { owner, plm, deleter, editor, field, value }
  manufacturers: new Map(), // owner|name -> { owner, name, writer }
  contendedBase: new Set(), // çekişmeye girmiş (sahip, satır, alan[, üretici]) anahtarları
  mfrRemoved: new Map(), // owner|name -> { owner, name, writer, opId, epoch }
  columns: new Map(), // owner|k -> { owner, k, writer }
  unknown: [], // yanıtı alınamayan niyetler (SIGKILL)
  denied: [], // izin düşürüldükten SONRA başlayan yazımlar
};
const fieldKey = (owner, plm, field, mfr) => [owner, plm, field, mfr || ""].join("|");

let opSeq = 0;
const PLAIN_FIELDS = ["not", "qty", "season", "country", "trPrice", "exFactory", "specialCode"];
const valueFor = (field, u, e, n) => field === "qty" ? 1000 + u * 100 + e * 10 + n : field === "exFactory" ? `2027-0${1 + (n % 9)}-1${u % 10}` : `U${u}-E${e}-N${n}-${field}`;

function rowByPlm(ws, plm) { return (ws.rows || []).find((r) => r && r.plmId === plm); }
function allocId(ws) { const maxId = (ws.rows || []).reduce((m, r) => Math.max(m, Number(r && r.id) || 0), 0); return Math.max(Number(ws.nextId) || 1, maxId + 1); }

/* PATCH yardımcı: istemci (kolBuildRowChange) ile aynı gövde biçimi. */
async function patch(i, owner, change) {
  const r = await apiAs(i, "/api/collection-workspaces/" + owner, { method: "PATCH", body: change });
  return r;
}

/* ---------- işlem uygulayıcı ----------
   op: { kind, owner, plm?, field?, mfr?, value?, name? } — kullanıcı u, cihaz u. */
async function runOp(u, epoch, op) {
  const opId = `e${epoch}-u${u}-${++opSeq}`;
  const owner = op.owner;
  let attempt = 0, last = null;
  while (attempt < 4) {
    attempt++;
    const fresh = await getWs(u, owner);
    if (fresh.status !== 200) { last = { status: fresh.status, error: fresh.error }; log({ type: "read-fail", opId, u, owner, ...last }); await R.delay(300); continue; }
    const ws = fresh.ws;
    let change = null;
    if (op.kind === "edit" || op.kind === "price" || op.kind === "sent") {
      const row = rowByPlm(ws, op.plm);
      if (!row) { last = { status: 200, skipped: "row-absent" }; break; }
      const next = { ...row };
      if (op.kind === "edit") next[op.field] = op.value;
      else { const f = op.kind === "price" ? "pricing" : "pricingSent"; next[f] = { ...(row[f] && typeof row[f] === "object" ? row[f] : {}), [op.mfr]: op.value }; }
      change = { upserts: [next], deletes: [], nextId: ws.nextId, expectedExistingIds: [String(row.id)], expectedNewIds: [] };
    } else if (op.kind === "add") {
      const id = allocId(ws);
      const row = { id, plmId: op.plm, modelKod: op.value, season: "W27", country: "China", lisans: "E2E LICENSE", licensor: "E2E LICENSOR", qty: 10, not: "added", pricing: {} };
      change = { upserts: [row], deletes: [], nextId: id + 1, expectedExistingIds: [], expectedNewIds: [String(id)] };
      op.allocated = id;
    } else if (op.kind === "delete") {
      const row = rowByPlm(ws, op.plm);
      if (!row) { last = { status: 200, skipped: "row-absent" }; break; }
      change = { upserts: [], deletes: [{ id: row.id, _rev: row._rev }], nextId: ws.nextId, expectedExistingIds: [], expectedNewIds: [] };
    } else if (op.kind === "mfr") {
      const list = [...(ws.manufacturers || [])];
      if (!list.some((m) => m && m.name === op.name)) list.push({ name: op.name, email: "" });
      change = { upserts: [], deletes: [], nextId: ws.nextId, baseRevision: ws._revision, structure: { manufacturers: list } };
    } else if (op.kind === "mfr-remove") {
      const list = (ws.manufacturers || []).filter((m) => m && m.name !== op.name);
      change = { upserts: [], deletes: [], nextId: ws.nextId, baseRevision: ws._revision, structure: { manufacturers: list } };
    } else if (op.kind === "col") {
      const list = [...(ws.customColumns || [])];
      if (!list.some((c) => c && c.k === op.name)) list.push({ k: op.name, label: op.name, type: "text" });
      change = { upserts: [], deletes: [], nextId: ws.nextId, baseRevision: ws._revision, structure: { customColumns: list } };
    }
    const started = Date.now();
    if (op.barrier) await op.barrier();
    const r = await patch(u, owner, change);
    const conflicts = r.data && Array.isArray(r.data.conflicts) ? r.data.conflicts : [];
    last = { status: r.status, code: r.data && r.data.code, applied: r.data && r.data.applied, conflicts: conflicts.map((c) => ({ id: c.id, reason: c.reason })), replication: r.data && r.data.replication && { ok: r.data.replication.ok, state: r.data.replication.state, code: r.data.replication.code, merged: r.data.replication.merged, conflicts: r.data.replication.conflicts, mergeConflicts: r.data.replication.mergeConflicts, published: r.data.replication.published } };
    log({ type: "op", opId, u, epoch, attempt, op: { ...op, barrier: undefined }, ms: Date.now() - started, ...last });
    const accepted = r.status === 200 && !conflicts.length && (op.kind.startsWith("mfr") || op.kind === "col" || (r.data.applied || []).length > 0);
    if (accepted) return { opId, accepted: true, attempt, result: last, at: Date.now() - t0 };
    if (r.status === 0) return { opId, accepted: null, attempt, result: last }; // yanıt yok: sonucu bilinmiyor
    const retriable = (r.status === 200 && conflicts.length) || (r.status === 409);
    if (!retriable || op.noRetry) break;
    log({ type: "app-retry", opId, u, attempt, reason: conflicts.map((c) => c.reason).join(",") || r.data.code });
    await R.delay(100 + Math.floor(rng() * 200));
  }
  return { opId, accepted: false, attempt, result: last };
}

/* ---------- salt okunur gözlem (sunucu yolu tetiklemez) ---------- */
const safeId = (v) => String(v == null ? "" : v).trim().replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100);
function hubFile(owner) { return path.join(hub(), "BUYER_LOG_SYNC", "collection-workspaces", "v1", safeId(owner) + ".json"); }
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return { __error: e.code || e.message }; } }
function hubEnvelope(owner) { return readJson(hubFile(owner)); }
function deviceLocal(i, owner) { return readJson(path.join(ROOT, "device-" + i, "server", "collection-workspaces", safeId(owner) + ".json")); }
function deviceState(i) { return readJson(path.join(ROOT, "device-" + i, "local", "collection-replication-state.json")); }
const content = (ws) => ws && !ws.__error ? sha({ rows: ws.rows, manufacturers: ws.manufacturers, customColumns: ws.customColumns, _revision: ws._revision }) : "ERR:" + (ws && ws.__error);

/* Yakınsama: her sahip için 10 cihazın yerel kopyası hub kopyasıyla aynı mı.
   Yalnız dosya okur; GET/senkron tetiklemez → ölçülen süre canlı yoklamanındır. */
function snapshot(deviceSet = devices.map((d) => d.i)) {
  const out = {};
  for (const owner of owners()) {
    const env = hubEnvelope(owner);
    const h = content(env.workspace || env);
    out[owner] = { hub: h, hubRevision: env.workspace && env.workspace._revision, devices: {} };
    for (const i of deviceSet) out[owner].devices[i] = content(deviceLocal(i, owner));
  }
  return out;
}
function divergent(snap) {
  const bad = [];
  for (const [owner, s] of Object.entries(snap)) for (const [i, h] of Object.entries(s.devices)) if (h !== s.hub) bad.push({ owner, device: Number(i), local: h, hub: s.hub });
  return bad;
}
async function waitConverged(label, { ms = CONVERGE_MS, deviceSet } = {}) {
  const start = Date.now();
  let snap, bad;
  while (true) {
    snap = snapshot(deviceSet);
    bad = divergent(snap);
    if (!bad.length) {
      // Sessizlik: iki yoklama turu boyunca hub revizyonu değişmemeli.
      const before = JSON.stringify(Object.values(snap).map((s) => s.hub));
      await R.delay(11000);
      const again = snapshot(deviceSet);
      const quiet = JSON.stringify(Object.values(again).map((s) => s.hub)) === before && !divergent(again).length;
      const result = { label, converged: true, ms: Date.now() - start - 11000, pollRounds: Math.ceil((Date.now() - start - 11000) / 5000), quietAfter: quiet };
      log({ type: "converged", ...result });
      return { ...result, snap: again };
    }
    if (Date.now() - start > ms) break;
    await R.delay(1000);
  }
  const result = { label, converged: false, ms: Date.now() - start, divergent: bad };
  log({ type: "not-converged", ...result });
  return { ...result, snap };
}

/* ---------- planlama ---------- */
const live = new Map(); // owner -> Set(plm) (beklenen canlı satırlar)
let plmSeq = 0;
function planEpoch(epoch, { users = devices.map((d) => d.i), contention = true } = {}) {
  const claimed = new Set(), rowClaimed = new Set();
  const perUser = new Map(users.map((u) => [u, []]));
  const freeRow = (owner) => { const c = [...live.get(owner)].filter((p) => !rowClaimed.has(owner + "|" + p)); return c.length ? pick(c) : null; };
  for (const u of users) {
    for (let n = 0; n < OPS; n++) {
      const owner = pick(owners());
      const roll = rng();
      let op = null;
      if (roll < 0.42) {
        const plm = freeRow(owner); if (!plm) continue;
        const field = pick(PLAIN_FIELDS); const key = fieldKey(owner, plm, field);
        if (claimed.has(key) && !perUser.get(u).some((o) => o.key === key)) continue; // başka yazarın anahtarı
        claimed.add(key); op = { kind: "edit", owner, plm, field, value: valueFor(field, u, epoch, n), key };
      } else if (roll < 0.62) {
        const plm = freeRow(owner); if (!plm) continue;
        const kind = roll < 0.56 ? "price" : "sent", mfr = "M" + (1 + Math.floor(rng() * 4));
        const key = fieldKey(owner, plm, kind === "price" ? "pricing" : "pricingSent", mfr);
        if (claimed.has(key) && !perUser.get(u).some((o) => o.key === key)) continue;
        claimed.add(key); op = { kind, owner, plm, mfr, value: kind === "price" ? String(1 + u + epoch / 10 + n / 100) : true, key };
      } else if (roll < 0.78) {
        const plm = `A-${owner.slice(-6)}-u${u}-e${epoch}-${++plmSeq}`;
        op = { kind: "add", owner, plm, value: "MK-" + plm };
      } else if (roll < 0.86) {
        const plm = freeRow(owner); if (!plm) continue;
        if ([...claimed].some((k) => k.startsWith(owner + "|" + plm + "|"))) continue;
        rowClaimed.add(owner + "|" + plm); op = { kind: "delete", owner, plm };
      } else if (roll < 0.95) op = { kind: "mfr", owner, name: `MF-u${u}-e${epoch}-${n}` };
      else op = { kind: "col", owner, name: `cc_u${u}_e${epoch}_${n}` };
      // Silinecek satırın alanları bu epokta başka yazara verilmez.
      if (op.plm && op.kind !== "delete" && op.kind !== "add") rowClaimed.add(owner + "|" + op.plm + "|edit");
      perUser.get(u).push(op);
    }
  }
  // rowClaimed'de "|edit" işaretli satırlar silinmemeli: silmeleri planlamadan sonra ayıkla.
  for (const [u, list] of perUser) perUser.set(u, list.filter((op) => !(op.kind === "delete" && rowClaimed.has(op.owner + "|" + op.plm + "|edit"))));
  const groups = [];
  if (contention && users.length >= 3) {
    const grab = (owner) => { const c = [...live.get(owner)].filter((p) => !rowClaimed.has(owner + "|" + p) && !rowClaimed.has(owner + "|" + p + "|edit")); const plm = c.length ? pick(c) : null; if (plm) rowClaimed.add(owner + "|" + plm); return plm; };
    for (let g = 0; g < 3; g++) { // aynı alan, 2-3 yazar
      const owner = pick(owners()), plm = grab(owner); if (!plm) continue;
      const writers = shuffle(users).slice(0, 2 + (g % 2));
      groups.push({ type: "same-field", ops: writers.map((u, k) => ({ u, op: { kind: "edit", owner, plm, field: "not", value: `RACE-e${epoch}-g${g}-u${u}`, key: fieldKey(owner, plm, "not"), contended: true, noRetry: true } })) });
    }
    { // aynı üretici fiyatı, 2 yazar
      const owner = pick(owners()), plm = grab(owner);
      if (plm) { const writers = shuffle(users).slice(0, 2); groups.push({ type: "same-price", ops: writers.map((u) => ({ u, op: { kind: "price", owner, plm, mfr: "M1", value: `9${u}.${epoch}`, key: fieldKey(owner, plm, "pricing", "M1"), contended: true, noRetry: true } })) }); }
    }
    { // farklı üreticiler aynı satır, 3 yazar (çakışma OLMAMALI)
      const owner = pick(owners()), plm = grab(owner);
      if (plm) { const writers = shuffle(users).slice(0, 3); groups.push({ type: "diff-price", ops: writers.map((u, k) => ({ u, op: { kind: "price", owner, plm, mfr: "M" + (k + 2), value: `7${u}.${epoch}`, key: fieldKey(owner, plm, "pricing", "M" + (k + 2)) } })) }); }
    }
    { // aynı satır farklı alanlar, 3 yazar (çakışma OLMAMALI)
      const owner = pick(owners()), plm = grab(owner);
      if (plm) { const writers = shuffle(users).slice(0, 3); const fields = ["season", "country", "specialCode"]; groups.push({ type: "diff-field", ops: writers.map((u, k) => ({ u, op: { kind: "edit", owner, plm, field: fields[k], value: `DF-e${epoch}-u${u}`, key: fieldKey(owner, plm, fields[k]) } })) }); }
    }
    for (let g = 0; g < 2; g++) { // aynı sahibe eşzamanlı yeni satır, 3 yazar (aynı yeni id)
      const owner = pick(owners()), writers = shuffle(users).slice(0, 3);
      groups.push({ type: "same-new-id", ops: writers.map((u) => { const plm = `C-${owner.slice(-6)}-u${u}-e${epoch}-${++plmSeq}`; return { u, op: { kind: "add", owner, plm, value: "MK-" + plm, noRetry: true } }; }) });
    }
    { // silme × düzenleme
      const owner = pick(owners()), plm = grab(owner);
      if (plm) { const [a, b] = shuffle(users); groups.push({ type: "delete-vs-edit", ops: [{ u: a, op: { kind: "delete", owner, plm, contended: true, noRetry: true } }, { u: b, op: { kind: "edit", owner, plm, field: "not", value: `DVE-e${epoch}-u${b}`, key: fieldKey(owner, plm, "not"), contended: true, noRetry: true } }] }); }
    }
    { // üretici listesi: eşzamanlı ekleme ve silme (aynı sahip)
      const owner = pick(owners()), [a, b, c] = shuffle(users);
      groups.push({ type: "mfr-add-remove", ops: [{ u: a, op: { kind: "mfr", owner, name: `MFX-e${epoch}-u${a}`, noRetry: true } }, { u: b, op: { kind: "mfr", owner, name: `MFX-e${epoch}-u${b}`, noRetry: true } }, { u: c, op: { kind: "mfr-remove", owner, name: "M4", noRetry: true } }] });
    }
  }
  return { perUser, groups };
}
function shuffle(list) { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
// Bariyer asla kilitlenmez: bir üye düşerse (SIGKILL/okuma hatası) 15 sn sonra diğerleri devam eder.
function barrierFor(n) { let count = 0, release; const p = new Promise((r) => (release = r)); const timer = setTimeout(() => release("timeout"), 15000); timer.unref(); return () => { if (++count >= n) { clearTimeout(timer); release("all"); } return p; }; }

/* ---------- sonuçları beklentiye işleme ---------- */
const results = [];
function record(u, epoch, op, res, group) {
  results.push({ u, epoch, op: { ...op, barrier: undefined }, group: group && group.type, ...res });
  if (res.accepted === null) { expect.unknown.push({ u, epoch, op: { ...op, barrier: undefined }, opId: res.opId }); return; }
  if (!res.accepted) return;
  if (op.kind === "edit" || op.kind === "price" || op.kind === "sent") {
    const field = op.kind === "edit" ? op.field : op.kind === "price" ? "pricing" : "pricingSent";
    const entry = { owner: op.owner, plm: op.plm, field, mfr: op.mfr, value: op.value, writer: u, epoch, opId: res.opId, contended: Boolean(op.contended), group: group && group.type };
    // Çekişme kümesi epoch'a özgüdür: önceki epoch'un kazananı yeni kümede "kaybeden" sayılmaz.
    if (op.contended) { const ck = op.key + "#e" + epoch; const list = expect.contended.get(ck) || []; list.push(entry); expect.contended.set(ck, list); expect.contendedBase.add(op.key); for (const [k] of expect.contended) if (k.startsWith(op.key + "#e") && k !== ck) expect.contended.delete(k); expect.fields.delete(op.key); }
    else expect.fields.set(op.key, entry);
  } else if (op.kind === "add") expect.added.set(op.plm, { owner: op.owner, writer: u, opId: res.opId, epoch, modelKod: op.value, group: group && group.type });
  else if (op.kind === "delete") { if (op.contended) return; expect.deleted.set(op.plm, { owner: op.owner, writer: u, opId: res.opId, epoch }); }
  else if (op.kind === "mfr-remove") expect.mfrRemoved.set(op.owner + "|" + op.name, { owner: op.owner, name: op.name, writer: u, opId: res.opId, epoch, group: group && group.type });
  else if (op.kind === "mfr") expect.manufacturers.set(op.owner + "|" + op.name, { owner: op.owner, name: op.name, writer: u, group: group && group.type });
  else if (op.kind === "col") expect.columns.set(op.owner + "|" + op.name, { owner: op.owner, k: op.name, writer: u });
}
async function runEpoch(epoch, plan, { hooks = {} } = {}) {
  const started = Date.now();
  // Dalga 1: bağımsız işlemler, 10 kullanıcı eşzamanlı (her kullanıcı kendi sırasıyla).
  await Promise.all([...plan.perUser].map(async ([u, list]) => {
    for (const op of list) {
      if (hooks.beforeOp) await hooks.beforeOp(u, op);
      if (devices[u].down) { results.push({ u, epoch, op, skipped: "device-down" }); continue; }
      const res = await runOp(u, epoch, op);
      record(u, epoch, op, res);
      await R.delay(Math.floor(rng() * 250));
    }
  }));
  // Dalga 2: çekişme grupları (her grubun üyeleri GET'ten sonra aynı anda PATCH eder).
  await Promise.all(plan.groups.map(async (group) => {
    const gate = barrierFor(group.ops.length);
    await Promise.all(group.ops.map(async ({ u, op }) => {
      if (devices[u].down) { gate(); results.push({ u, epoch, op: { ...op }, skipped: "device-down", group: group.type }); return; }
      op.barrier = gate;
      const res = await runOp(u, epoch, op);
      record(u, epoch, op, res, group);
      group.outcome = group.outcome || []; group.outcome.push({ u, opId: res.opId, accepted: res.accepted, result: res.result, op: { ...op, barrier: undefined } });
    }));
  }));
  log({ type: "epoch-writes-done", epoch, ms: Date.now() - started });
  return plan.groups.map((g) => ({ type: g.type, outcome: g.outcome }));
}

/* ---------- doğrulama ---------- */
function allConflicts() {
  const out = [];
  for (const d of devices) {
    const st = deviceState(d.i);
    for (const [owner, v] of Object.entries((st && st.owners) || {})) {
      for (const c of Array.isArray(v.mergeConflicts) ? v.mergeConflicts : []) out.push({ device: d.i, ownerKey: owner, ...c });
      if (v.state && v.state !== "up-to-date") out.push({ device: d.i, ownerKey: owner, replicaState: v.state, code: v.code, message: v.message });
    }
  }
  return out;
}
function verify(label, { hubOnly = false } = {}) {
  const issues = [];
  const final = {};
  for (const owner of owners()) {
    const env = hubEnvelope(owner);
    final[owner] = env.workspace || { rows: [], __error: env.__error };
    const ws = final[owner];
    const ids = new Map(), plms = new Map();
    for (const r of ws.rows || []) {
      const id = String(r.id); ids.set(id, (ids.get(id) || 0) + 1);
      if (r.plmId) plms.set(r.plmId, (plms.get(r.plmId) || 0) + 1);
    }
    for (const [id, c] of ids) if (c > 1) issues.push({ kind: "duplicate-id", owner, id, count: c });
    for (const [p, c] of plms) if (c > 1) issues.push({ kind: "duplicate-row", owner, plm: p, count: c });
  }
  const conflicts = allConflicts();
  const rowOf = (owner, plm) => (final[owner].rows || []).find((r) => r.plmId === plm);
  const conflictFor = (owner, plm, field, value, mfr) => {
    const row = rowOf(owner, plm);
    return conflicts.filter((c) => c.ownerId === owner && field && c.field === field && (!row || String(c.rowId) === String(row.id)) && (mfr ? (c.mapEntries && stable(c.mapEntries[mfr]) === stable(value)) || stable(c.incoming && c.incoming[mfr]) === stable(value) : stable(c.incoming) === stable(value)));
  };
  // Silinen satır dirilmesi
  for (const [plm, d] of expect.deleted) if (rowOf(d.owner, plm)) issues.push({ kind: "deleted-row-resurrected", owner: d.owner, plm, deletedBy: d.writer, opId: d.opId, epoch: d.epoch, conflictsOnRow: conflicts.filter((c) => c.ownerId === d.owner && c.field === "_deleted").length });
  // Eklenen satır kaybı
  for (const [plm, a] of expect.added) if (!expect.deleted.has(plm) && !rowOf(a.owner, plm)) issues.push({ kind: "added-row-lost", owner: a.owner, plm, writer: a.writer, opId: a.opId, epoch: a.epoch, group: a.group });
  // Tek yazarlı alanlar
  for (const [key, e] of expect.fields) {
    if (expect.deleted.has(e.plm)) continue;
    const row = rowOf(e.owner, e.plm);
    if (!row) { issues.push({ kind: "edited-row-missing", ...e }); continue; }
    const actual = e.mfr ? (row[e.field] || {})[e.mfr] : row[e.field];
    if (stable(actual) !== stable(e.value)) issues.push({ kind: "accepted-field-lost", ...e, actual, conflictRecorded: conflictFor(e.owner, e.plm, e.field, e.value, e.mfr).length > 0 });
  }
  // Çekişmeli alanlar: son değer kabul edilenlerden biri; kaybeden her değer bir çakışma kaydında
  for (const [key, list] of expect.contended) {
    const e0 = list[0];
    if (e0.group === "delete-vs-edit" || expect.deleted.has(e0.plm)) continue;
    const row = rowOf(e0.owner, e0.plm);
    if (!row) { issues.push({ kind: "contended-row-missing", key, list }); continue; }
    const actual = e0.mfr ? (row[e0.field] || {})[e0.mfr] : row[e0.field];
    const winner = list.find((e) => stable(e.value) === stable(actual));
    if (!winner) issues.push({ kind: "contended-no-accepted-value-won", key, actual, accepted: list.map((e) => ({ writer: e.writer, value: e.value })) });
    for (const e of list) if (e !== winner) {
      const rec = conflictFor(e.owner, e.plm, e.field, e.value, e.mfr);
      if (!rec.length) issues.push({ kind: "contended-loser-silent", key, writer: e.writer, value: e.value, actual, opId: e.opId });
    }
  }
  // Silme × düzenleme
  for (const g of expect.deleteVsEdit) {
    const row = rowOf(g.owner, g.plm);
    const dc = conflicts.filter((c) => c.ownerId === g.owner && c.field === "_deleted");
    g.final = row ? { present: true, not: row.not } : { present: false };
    if (g.editAccepted && !row && !dc.length) issues.push({ kind: "delete-vs-edit-silent-edit-loss", ...g });
    if (g.deleteAccepted && row && !dc.length && !g.editAccepted) issues.push({ kind: "delete-vs-edit-silent-resurrection", ...g });
  }
  for (const [k, m] of expect.manufacturers) {
    const ws = final[m.owner]; if (!(ws.manufacturers || []).some((x) => x && x.name === m.name)) issues.push({ kind: "manufacturer-lost", ...m });
  }
  for (const [k, m] of expect.mfrRemoved) {
    const ws = final[m.owner]; if ((ws.manufacturers || []).some((x) => x && x.name === m.name)) issues.push({ kind: "manufacturer-removal-reverted", ...m });
  }
  for (const [k, c] of expect.columns) {
    const ws = final[c.owner]; if (!(ws.customColumns || []).some((x) => x && x.k === c.k)) issues.push({ kind: "column-lost", ...c });
  }
  // Yanlış çakışma: tek yazarlı bir anahtarda çakışma kaydı
  const contendedKeys = expect.contendedBase;
  const staleConflicts = [];
  for (const c of conflicts) {
    if (!c.field || c.resolved) continue;
    const ws = final[c.ownerId]; const row = ws && (ws.rows || []).find((r) => String(r.id) === String(c.rowId));
    const plm = row && row.plmId;
    if (!row) { staleConflicts.push({ device: c.device, ownerId: c.ownerId, rowId: c.rowId, field: c.field }); continue; } // satır sonradan silindi: açık kalan bayat çakışma
    const keys = c.mapEntries || (c.mapDeletes && c.mapDeletes.length) ? [...Object.keys(c.mapEntries || {}), ...(c.mapDeletes || [])].map((m) => fieldKey(c.ownerId, plm, c.field, m)) : [fieldKey(c.ownerId, plm, c.field)];
    if (c.field === "_deleted") { if (!expect.deleteVsEdit.some((g) => g.owner === c.ownerId)) issues.push({ kind: "unexpected-delete-conflict", device: c.device, conflict: c }); continue; }
    if (!keys.some((k) => contendedKeys.has(k)) && !expect.deleteVsEdit.some((g) => g.owner === c.ownerId && g.plm === plm)) issues.push({ kind: "false-conflict", device: c.device, conflict: { ownerId: c.ownerId, rowId: c.rowId, plm, field: c.field, current: c.current, incoming: c.incoming, mapEntries: c.mapEntries } });
  }
  for (const c of conflicts) if (c.replicaState) issues.push({ kind: "replica-state-not-up-to-date", device: c.device, owner: c.ownerKey, state: c.replicaState, code: c.code, message: c.message });
  const summary = {};
  for (const i of issues) summary[i.kind] = (summary[i.kind] || 0) + 1;
  const report = { label, summary, issues, openConflicts: conflicts.filter((c) => c.field && !c.resolved).length, staleConflictsOnDeletedRows: staleConflicts.length, staleConflicts };
  save(`verify-${label}.json`, report);
  save(`final-${label}.json`, Object.fromEntries(Object.entries(final).map(([o, ws]) => [o, { revision: ws._revision, rows: (ws.rows || []).map((r) => ({ id: r.id, _rev: r._rev, plmId: r.plmId, modelKod: r.modelKod, not: r.not, pricing: r.pricing })), manufacturers: (ws.manufacturers || []).map((m) => m.name), customColumns: (ws.customColumns || []).map((c) => c.k) }])));
  log({ type: "verify", label, summary, openConflicts: report.openConflicts, staleConflicts: staleConflicts.length });
  return report;
}
function refreshLive() {
  for (const owner of owners()) {
    const env = hubEnvelope(owner);
    live.set(owner, new Set(((env.workspace && env.workspace.rows) || []).map((r) => r.plmId).filter(Boolean)));
  }
}
function noteDeleteVsEdit(groups) {
  for (const g of groups) if (g.type === "delete-vs-edit" && g.outcome && g.outcome.length === 2) {
    const del = g.outcome.find((o) => o.op.kind === "delete"), ed = g.outcome.find((o) => o.op.kind === "edit");
    expect.deleteVsEdit.push({ owner: del.op.owner, plm: del.op.plm, deleter: del.u, editor: ed.u, deleteAccepted: del.accepted, editAccepted: ed.accepted, value: ed.op.value });
  }
}

/* ---------- kurulum ---------- */
async function setupPhase() {
  const rt = await R.setup(ROOT, { users: N, backends: N, port: PORT });
  manifest = rt.manifest;
  manifest.seed = SEED; manifest.driver = "collection-10-devices.cjs"; manifest.args = args;
  save("manifest-c10.json", manifest);
  for (let i = 0; i < N; i++) devices[i] = { i, user: manifest.accounts[i], server: rt.servers[i] };
  // Her cihazı kendi hub bağlantısına taşı (ağ kesintisi enjeksiyonu için).
  for (let i = 0; i < N; i++) { await R.stopServer(rt.servers[i]); pointLink(i, hub()); }
  await Promise.all(devices.map((d) => startDevice(d.i)));
  // Sahip 1..9 kendi Koleksiyonunu kendi cihazında oluşturur.
  for (let i = 1; i < N; i++) {
    const owner = devices[i].user.id;
    const rows = Array.from({ length: 12 }, (_, k) => ({ id: k + 1, plmId: `S-${i}-${k + 1}`, modelKod: `SEED-${i}-${k + 1}`, season: "W26", country: "China", lisans: "E2E LICENSE", licensor: "E2E LICENSOR", qty: 100, not: "initial", pricing: { M1: "4" }, pricingSent: {} }));
    const r = await apiAs(i, "/api/collection-workspaces/" + owner, { method: "PUT", body: { rows, manufacturers: ["M1", "M2", "M3", "M4"].map((name) => ({ name, email: "" })), customColumns: [], nextId: 13, expectedRevision: 0 } });
    R.check(r);
  }
  // Sahip 0'ın satırlarına izlenebilir plmId zaten var (SYN-k); üreticileri ekle.
  {
    const owner = devices[0].user.id; const g = await getWs(0, owner);
    if (g.status !== 200) throw Error("owner0 read " + JSON.stringify(g));
    const list = [...g.ws.manufacturers, ...["M1", "M2", "M3", "M4"].map((name) => ({ name, email: "" }))];
    R.check(await patch(0, owner, { upserts: [], deletes: [], nextId: g.ws.nextId, baseRevision: g.ws._revision, structure: { manufacturers: list } }));
  }
  // Herkes herkese düzenleme yetkisi (sahibin kendi çereziyle).
  for (let i = 1; i < N; i++) for (let j = 0; j < N; j++) if (j !== i) {
    R.check(await apiAs(i, "/api/collection-permissions/" + devices[j].user.id, { method: "PUT", body: { ownerId: devices[i].user.id, level: "edit" } }));
  }
  // Her kullanıcı kendi cihazından 10 Koleksiyonu açar (canlı yoklamaya kaydolur).
  for (const d of devices) for (const owner of owners()) {
    const g = await R.until(async () => { const x = await getWs(d.i, owner); return x.status === 200 && x.access && x.access.canEdit ? x : null; }, { ms: 60000, label: `open ${d.i}->${owner}` });
  }
  const conv = await waitConverged("setup");
  if (!conv.converged) throw Error("setup did not converge: " + JSON.stringify(conv.divergent).slice(0, 2000));
  refreshLive();
  log({ type: "setup-done", rows: Object.fromEntries([...live].map(([o, s]) => [o, s.size])) });
  return conv;
}

/* ---------- senaryolar ---------- */
const scenarioResults = [];
async function scenario(name, fn) {
  const started = Date.now();
  try {
    const data = await fn();
    scenarioResults.push({ name, ms: Date.now() - started, ...data });
    log({ type: "scenario", name, ...data });
    console.log("SCENARIO", name, JSON.stringify(data.summary || data.status || ""));
  } catch (e) {
    scenarioResults.push({ name, status: "driver-error", error: e.stack });
    log({ type: "scenario-error", name, error: e.stack });
    console.error("SCENARIO-ERROR", name, e.stack);
  }
  save("result.json", { seed: SEED, scenarios: scenarioResults });
}

async function normalEpoch(epoch, label = "normal") {
  refreshLive();
  const plan = planEpoch(epoch);
  const groups = await runEpoch(epoch, plan);
  noteDeleteVsEdit(groups);
  const conv = await waitConverged(`epoch-${epoch}`);
  const v = verify(`epoch-${epoch}`);
  save(`epoch-${epoch}-groups.json`, groups);
  const accepted = results.filter((r) => r.epoch === epoch && r.accepted).length, total = results.filter((r) => r.epoch === epoch).length;
  return { status: conv.converged && !Object.keys(v.summary).length ? "PASS" : "FAIL", converged: conv.converged, convergeMs: conv.ms, pollRounds: conv.pollRounds, quietAfter: conv.quietAfter, divergent: conv.divergent && conv.divergent.slice(0, 20), accepted, total, summary: v.summary, openConflicts: v.openConflicts };
}

async function faultEpoch(epoch) {
  refreshLive();
  const offline = 3, killed = 6;
  // Cihaz 3 ağ klasörüne erişemez (bağlantı olmayan hedefe döner).
  pointLink(offline, path.join(ROOT, "unreachable-share"));
  log({ type: "fault", kind: "offline", device: offline });
  // Hub'da yarım .tmp ve OneDrive -PC yan dosyası.
  const o2 = devices[2].user.id, o4 = devices[4].user.id;
  fs.writeFileSync(hubFile(o2) + ".99999.deadbeef.tmp", '{"version":1,"ownerId":"' + o2 + '","workspace":{"rows":[{"id":1,"pl');
  const env4 = hubEnvelope(o4);
  if (env4.workspace) { const side = JSON.parse(JSON.stringify(env4)); side.workspace.rows = side.workspace.rows.slice(0, 2); fs.writeFileSync(hubFile(o4).replace(/\.json$/, "-PC1.json"), JSON.stringify(side)); }
  log({ type: "fault", kind: "hub-tmp-and-side-file", owners: [o2, o4] });
  const plan = planEpoch(epoch);
  let killDone = false, killAt = null;
  const kill = (async () => {
    await R.delay(2500);
    killAt = Date.now() - t0;
    await stopDevice(killed, "SIGKILL");
    devices[killed].down = true;
    log({ type: "fault", kind: "sigkill", device: killed });
    await R.delay(3000);
    await startDevice(killed);
    for (const owner of owners()) await getWs(killed, owner);
    devices[killed].down = false; killDone = true;
    log({ type: "fault", kind: "restarted", device: killed });
  })();
  const groups = await runEpoch(epoch, plan);
  await kill;
  noteDeleteVsEdit(groups);
  // Çevrimdışı cihaz hariç yakınsama (cihaz 3 yerel düzenlemeleri biriktirdi).
  const others = devices.map((d) => d.i).filter((i) => i !== offline);
  const convWithout = await waitConverged(`epoch-${epoch}-without-offline`, { deviceSet: others });
  const offlineLocalOnly = owners().map((owner) => ({ owner, local: content(deviceLocal(offline, owner)), hub: content(hubEnvelope(owner).workspace) })).filter((x) => x.local !== x.hub).length;
  // Ağ geri gelir.
  pointLink(offline, hub());
  log({ type: "fault", kind: "online", device: offline });
  const conv = await waitConverged(`epoch-${epoch}`);
  // Yanıtı kaybolan (SIGKILL) niyetler gerçek kalıcı veriye karşı çözülür.
  const unknown = expect.unknown.filter((x) => x.epoch === epoch);
  for (const x of unknown) {
    const ws = hubEnvelope(x.op.owner).workspace || { rows: [] };
    const row = x.op.plm && rowByPlm(ws, x.op.plm);
    if (x.op.kind === "delete") x.landed = !row;
    else if (x.op.kind === "add") x.landed = Boolean(row);
    else if (x.op.kind === "edit") x.landed = Boolean(row) && stable(row[x.op.field]) === stable(x.op.value);
    else if (x.op.kind === "price" || x.op.kind === "sent") x.landed = Boolean(row) && stable((row[x.op.kind === "price" ? "pricing" : "pricingSent"] || {})[x.op.mfr]) === stable(x.op.value);
    else x.landed = null;
    if (x.landed) record(x.u, epoch, x.op, { opId: x.opId, accepted: true, resolvedFromDurable: true });
    log({ type: "unknown-resolved", opId: x.opId, kind: x.op.kind, landed: x.landed });
  }
  const v = verify(`epoch-${epoch}`);
  save(`epoch-${epoch}-groups.json`, groups);
  const accepted = results.filter((r) => r.epoch === epoch && r.accepted).length, total = results.filter((r) => r.epoch === epoch).length;
  return { status: conv.converged && !Object.keys(v.summary).length ? "PASS" : "FAIL", killAt, offlineOwnersDivergedWhileOffline: offlineLocalOnly, convergedWithoutOffline: convWithout.converged, convergeWithoutOfflineMs: convWithout.ms, converged: conv.converged, convergeMs: conv.ms, pollRounds: conv.pollRounds, quietAfter: conv.quietAfter, divergent: conv.divergent && conv.divergent.slice(0, 20), accepted, total, unknownOutcome: unknown.map((x) => ({ opId: x.opId, kind: x.op.kind, landed: x.landed })), summary: v.summary, openConflicts: v.openConflicts };
}

async function downgradeScenario(epoch) {
  refreshLive();
  const ownerIdx = 1, editor = 2, owner = devices[ownerIdx].user.id, editorId = devices[editor].user.id;
  const plm = [...live.get(owner)][0];
  const writes = [];
  let downgradedAt = null, downgradeStarted = null;
  let stop = false, n = 0;
  const writer = (async () => {
    while (!stop) {
      const value = `DG-${++n}`, started = Date.now() - t0;
      const g = await getWs(editor, owner);
      let status = g.status, accepted = false, body = null;
      if (g.status === 200) {
        const row = rowByPlm(g.ws, plm);
        const r = await patch(editor, owner, { upserts: [{ ...row, not: value }], deletes: [], nextId: g.ws.nextId, expectedExistingIds: [String(row.id)], expectedNewIds: [] });
        status = r.status; body = r.data;
        accepted = r.status === 200 && !(r.data.conflicts || []).length && (r.data.applied || []).length > 0;
      }
      writes.push({ value, started, ended: Date.now() - t0, status, accepted, code: body && body.code, replication: body && body.replication && { ok: body.replication.ok, code: body.replication.code, state: body.replication.state, published: body.replication.published } });
      await R.delay(150);
    }
  })();
  await R.delay(2000);
  downgradeStarted = Date.now() - t0;
  const dg = await apiAs(ownerIdx, "/api/collection-permissions/" + editorId, { method: "PUT", body: { ownerId: owner, level: "view" } });
  downgradedAt = Date.now() - t0;
  log({ type: "downgrade", owner, editor: editorId, status: dg.status, downgradeStarted, downgradedAt });
  await R.delay(4000);
  stop = true; await writer;
  // Sahip ayrıca bir değişiklik yapar ki editörün cihazı uzak kopyayı benimsesin.
  const g = await getWs(ownerIdx, owner); const row = rowByPlm(g.ws, plm);
  const ownerWrite = await patch(ownerIdx, owner, { upserts: [{ ...row, season: "OWNER-AFTER-DG" }], deletes: [], nextId: g.ws.nextId, expectedExistingIds: [String(row.id)], expectedNewIds: [] });
  const conv = await waitConverged(`downgrade`);
  const final = hubEnvelope(owner).workspace; const frow = rowByPlm(final, plm);
  const afterDowngradeAccepted = writes.filter((w) => w.accepted && w.started > downgradedAt);
  const leaked = afterDowngradeAccepted.filter((w) => frow && frow.not === w.value);
  // Hiçbir cihazın kopyasında downgrade sonrası değer olmamalı.
  const leakedAnywhere = [];
  for (const d of devices) { const ws = deviceLocal(d.i, owner); const r = ws.rows && rowByPlm(ws, plm); if (r && afterDowngradeAccepted.some((w) => w.value === r.not)) leakedAnywhere.push({ device: d.i, not: r.not }); }
  const preserved = path.join(ROOT, "device-" + editor, "local", "collection-replication-state.json.readonly-preserved");
  const preservedFiles = fs.existsSync(preserved) ? fs.readdirSync(preserved) : [];
  const editorGet = await getWs(editor, owner);
  // Yetkiyi geri ver.
  R.check(await apiAs(ownerIdx, "/api/collection-permissions/" + editorId, { method: "PUT", body: { ownerId: owner, level: "edit" } }));
  await R.until(async () => { const x = await getWs(editor, owner); return x.status === 200 && x.access.canEdit; }, { ms: 30000, label: "regrant" });
  save("downgrade.json", { writes, downgradeStarted, downgradedAt, finalNot: frow && frow.not, ownerWrite: ownerWrite.status, leaked, leakedAnywhere, preservedFiles, editorAccess: editorGet.access });
  const lastBefore = [...writes].reverse().find((w) => w.accepted && w.ended < downgradeStarted);
  // Senaryonun kendi meşru yazımları beklenti modeline işlenir (izlenen anahtarların üzerine yazdı).
  const lastAccepted = [...writes].reverse().find((w) => w.accepted);
  if (lastAccepted) expect.fields.set(fieldKey(owner, plm, "not"), { owner, plm, field: "not", value: lastAccepted.value, writer: editor, epoch, opId: "downgrade-writer" });
  if (ownerWrite.status === 200 && !(ownerWrite.data.conflicts || []).length) expect.fields.set(fieldKey(owner, plm, "season"), { owner, plm, field: "season", value: "OWNER-AFTER-DG", writer: ownerIdx, epoch, opId: "downgrade-owner" });
  return { status: !leaked.length && !leakedAnywhere.filter((x) => x.device !== editor).length && conv.converged ? "PASS" : "FAIL", writes: writes.length, acceptedBeforeDowngrade: writes.filter((w) => w.accepted && w.ended < downgradeStarted).length, acceptedAfterDowngrade: afterDowngradeAccepted.length, rejectedAfter: writes.filter((w) => w.started > downgradedAt && !w.accepted).map((w) => w.status + ":" + w.code).slice(0, 5), finalNot: frow && frow.not, lastAcceptedBefore: lastBefore && lastBefore.value, leakedToHub: leaked.length, leakedToOtherDevices: leakedAnywhere.filter((x) => x.device !== editor), preservedFiles: preservedFiles.length, converged: conv.converged, convergeMs: conv.ms, editorAccessAfter: editorGet.access };
}

/* Çevrimdışı editör: yerelde kabul edilen düzenleme, çevrimdışıyken yetkisi view'e
   düşürülürse geri geldiğinde YAYIMLANMAMALI ve yerel kopya korunmalı. */
async function offlineDowngradeScenario(epoch) {
  refreshLive();
  const ownerIdx = 4, editor = 7, owner = devices[ownerIdx].user.id, editorId = devices[editor].user.id;
  const plms = [...live.get(owner)].slice(1, 4);
  pointLink(editor, path.join(ROOT, "unreachable-share"));
  log({ type: "fault", kind: "offline", device: editor, scenario: "offline-downgrade" });
  const writes = [];
  for (const [k, plm] of plms.entries()) {
    const g = await getWs(editor, owner); const row = rowByPlm(g.ws, plm);
    const value = `OFFLINE-DG-${k}`;
    const r = await patch(editor, owner, { upserts: [{ ...row, specialCode: value }], deletes: [], nextId: g.ws.nextId, expectedExistingIds: [String(row.id)], expectedNewIds: [] });
    writes.push({ plm, value, status: r.status, accepted: r.status === 200 && !(r.data.conflicts || []).length && (r.data.applied || []).length > 0, replication: r.data.replication && { ok: r.data.replication.ok, code: r.data.replication.code } });
  }
  const dg = await apiAs(ownerIdx, "/api/collection-permissions/" + editorId, { method: "PUT", body: { ownerId: owner, level: "view" } });
  // Sahip de çevrimiçi bir değişiklik yayımlar (hub damgası değişsin).
  const g = await getWs(ownerIdx, owner); const orow = rowByPlm(g.ws, plms[0]);
  const ow = await patch(ownerIdx, owner, { upserts: [{ ...orow, country: "OWNER-WHILE-EDITOR-OFFLINE" }], deletes: [], nextId: g.ws.nextId, expectedExistingIds: [String(orow.id)], expectedNewIds: [] });
  pointLink(editor, hub());
  log({ type: "fault", kind: "online", device: editor, scenario: "offline-downgrade" });
  const conv = await waitConverged("offline-downgrade");
  const final = hubEnvelope(owner).workspace;
  const leaked = writes.filter((w) => w.accepted && (rowByPlm(final, w.plm) || {}).specialCode === w.value);
  const leakedDevices = [];
  for (const d of devices) { const ws = deviceLocal(d.i, owner); for (const w of writes) { const r = ws.rows && rowByPlm(ws, w.plm); if (r && r.specialCode === w.value) leakedDevices.push({ device: d.i, plm: w.plm }); } }
  const preservedDir = path.join(ROOT, "device-" + editor, "local", "collection-replication-state.json.readonly-preserved");
  const preservedFiles = fs.existsSync(preservedDir) ? fs.readdirSync(preservedDir) : [];
  let preservedHasValues = false;
  for (const f of preservedFiles) { const txt = fs.readFileSync(path.join(preservedDir, f), "utf8"); if (writes.filter((w) => w.accepted).every((w) => txt.includes(w.value))) preservedHasValues = true; }
  const st = deviceState(editor); const ost = st.owners && st.owners[safeId(owner)];
  if (ow.status === 200 && !(ow.data.conflicts || []).length) expect.fields.set(fieldKey(owner, plms[0], "country"), { owner, plm: plms[0], field: "country", value: "OWNER-WHILE-EDITOR-OFFLINE", writer: ownerIdx, epoch, opId: "offline-dg-owner" });
  R.check(await apiAs(ownerIdx, "/api/collection-permissions/" + editorId, { method: "PUT", body: { ownerId: owner, level: "edit" } }));
  await R.until(async () => { const x = await getWs(editor, owner); return x.status === 200 && x.access.canEdit; }, { ms: 30000, label: "regrant-offline" });
  const after = await waitConverged("offline-downgrade-regrant");
  // Yeniden yetki verildikten sonra korunan yerel değerler sessizce yayımlanmamalı.
  const finalAfter = hubEnvelope(owner).workspace;
  const leakedAfterRegrant = writes.filter((w) => w.accepted && (rowByPlm(finalAfter, w.plm) || {}).specialCode === w.value);
  save("offline-downgrade.json", { writes, downgrade: dg.status, ownerWrite: ow.status, leaked, leakedDevices, preservedFiles, preservedHasValues, editorReplicaState: ost && { state: ost.state, code: ost.code }, leakedAfterRegrant });
  return { status: !leaked.length && !leakedDevices.filter((x) => x.device !== editor).length && preservedHasValues && conv.converged ? "PASS" : "FAIL", acceptedOffline: writes.filter((w) => w.accepted).length, leakedToHub: leaked.length, leakedToOtherDevices: leakedDevices.filter((x) => x.device !== editor).length, editorLocalStillHasValues: leakedDevices.filter((x) => x.device === editor).length, preservedFiles: preservedFiles.length, preservedHasValues, converged: conv.converged, convergeMs: conv.ms, leakedAfterRegrant: leakedAfterRegrant.length, convergedAfterRegrant: after.converged };
}

async function restartScenario() {
  const before = snapshot();
  const apiBefore = {};
  for (const d of devices) for (const owner of owners()) { const g = await getWs(d.i, owner); apiBefore[d.i + "|" + owner] = g.status === 200 ? content(g.ws) : "HTTP" + g.status; }
  for (const d of devices) await stopDevice(d.i);
  await Promise.all(devices.map((d) => startDevice(d.i)));
  const coldDiff = [];
  for (const d of devices) for (const owner of owners()) {
    const g = await getWs(d.i, owner); const h = g.status === 200 ? content(g.ws) : "HTTP" + g.status;
    if (h !== apiBefore[d.i + "|" + owner]) coldDiff.push({ device: d.i, owner, before: apiBefore[d.i + "|" + owner], after: h });
  }
  const conv = await waitConverged("restart");
  const after = snapshot();
  const hubChanged = owners().filter((o) => before[o].hub !== after[o].hub);
  const v = verify("restart");
  return { status: !coldDiff.length && !hubChanged.length && conv.converged && !Object.keys(v.summary).length ? "PASS" : "FAIL", coldDiff, hubChanged, converged: conv.converged, summary: v.summary };
}

/* Hub baş kopyası bozuk JSON: hedefli, en sonda (diğer sonuçları kirletmesin). */
async function corruptHeadScenario(epoch) {
  const ownerIdx = 5, owner = devices[ownerIdx].user.id, file = hubFile(owner);
  refreshLive(); // bozmadan ÖNCE
  const original = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, original.slice(0, Math.floor(original.length / 2)));
  log({ type: "fault", kind: "corrupt-head", owner });
  const writes = [];
  for (const [u, field] of [[5, "specialCode"], [7, "season"]]) {
    const g = await getWs(u, owner);
    const plm = [...live.get(owner)].find((p) => rowByPlm(g.ws, p));
    const row = rowByPlm(g.ws, plm);
    const value = `CORRUPT-u${u}`;
    const r = await patch(u, owner, { upserts: [{ ...row, [field]: value }], deletes: [], nextId: g.ws.nextId, expectedExistingIds: [String(row.id)], expectedNewIds: [] });
    const accepted = r.status === 200 && !(r.data.conflicts || []).length && (r.data.applied || []).length > 0;
    if (accepted) expect.fields.set(fieldKey(owner, plm, field), { owner, plm, field, value, writer: u, epoch, opId: "corrupt-" + u });
    writes.push({ u, plm, field, status: r.status, accepted, replication: r.data.replication && { ok: r.data.replication.ok, code: r.data.replication.code, message: r.data.replication.message } });
    await R.delay(500);
  }
  await R.delay(20000);
  const headAfter = readJson(file);
  const headValid = !headAfter.__error;
  const readers = [];
  for (const d of devices) { const g = await getWs(d.i, owner); readers.push({ device: d.i, status: g.status, replication: g.replication && { ok: g.replication.ok, code: g.replication.code, state: g.replication.state } }); }
  const stuck = await waitConverged("corrupt-head", { ms: 15000 });
  // Elle geri yükleme (mevcut sözleşme: bozuk kopya benimsenmez, geri yüklenince yakınsar).
  fs.writeFileSync(file, original);
  log({ type: "fault", kind: "corrupt-head-restored", owner });
  const conv = await waitConverged("corrupt-head-restored");
  const v = verify("corrupt-head-restored");
  const lost = v.issues.filter((i) => i.opId && String(i.opId).startsWith("corrupt-"));
  return { status: conv.converged && !lost.length ? "PASS" : "FAIL", note: "self-heal yok: baş kopya elle geri yüklenene kadar sahip için replikasyon durur", writes, headValidAfter20s: headValid, headError: headAfter.__error || null, readersReplicationError: readers.filter((r) => r.replication && r.replication.ok === false).length, convergedWhileCorrupt: stuck.converged, convergedAfterRestore: conv.converged, convergeMs: conv.ms, writesLostAfterRestore: lost, summary: v.summary };
}

/* Hedefli: üretici listesinde eşzamanlı silme + ekleme (yalnız iki yazar, iki sıra). */
async function mfrRemoveVsAddScenario(epoch) {
  const out = [];
  for (const [remover, adder, name] of [[8, 9, "M3"], [9, 8, "M2"]]) {
    const owner = devices[8].user.id;
    const gate = barrierFor(2);
    const [rm, ad] = await Promise.all([
      runOp(remover, epoch, { kind: "mfr-remove", owner, name, noRetry: true, barrier: gate }),
      runOp(adder, epoch, { kind: "mfr", owner, name: `TGT-${name}-u${adder}`, noRetry: true, barrier: gate }),
    ]);
    const conv = await waitConverged(`mfr-remove-vs-add-${name}`);
    const finalList = (hubEnvelope(owner).workspace.manufacturers || []).map((m) => m.name);
    const conflicts = allConflicts().filter((c) => c.ownerId === owner && c.field && !String(c.field).startsWith("pricing") && c.field !== "not");
    out.push({ removed: name, removeAccepted: rm.accepted, removeResult: rm.result, addAccepted: ad.accepted, addResult: ad.result, finalList, removalSurvived: !finalList.includes(name), addSurvived: finalList.includes(`TGT-${name}-u${adder}`), structureConflictsRecorded: conflicts.length, converged: conv.converged });
  }
  save("targeted-mfr-remove-vs-add.json", out);
  return { status: out.every((x) => !x.removeAccepted || x.removalSurvived) ? "PASS" : "FAIL", runs: out.map((x) => ({ removed: x.removed, removeAccepted: x.removeAccepted, addAccepted: x.addAccepted, removalSurvived: x.removalSurvived, addSurvived: x.addSurvived, finalList: x.finalList, structureConflictsRecorded: x.structureConflictsRecorded })) };
}

/* C1 (ana oturum bulgusu): 10 kullanıcı aynı anda AYNI sahibe 2'şer yeni satır (istemci
   tahsisi → hepsi aynı id'leri alır) + her biri farklı bir tohum satırının `not` alanı.
   "fresh": istemci yalnız bu tek PATCH'i yapar.
   "stale": istemci (tarayıcı gibi) kendi yeni satırlarını yanıttaki id/_rev ile tutar ve
   birkaç saniye sonra kendi yeni satırını düzenler; sunucu bu arada birleşimde satırı
   yeniden anahtarlamış olabilir. */
async function c1Scenario(epoch, ownerIdx, mode, followDelayMs = 3000) {
  const owner = devices[ownerIdx].user.id;
  refreshLive();
  const seeds = [...live.get(owner)].sort();
  const tag = `C1${mode === "stale" ? "S" : "F"}-o${ownerIdx}`;
  const gate = barrierFor(N);
  const adds = await Promise.all(devices.map(async (d) => {
    const u = d.i;
    const g = await getWs(u, owner);
    const id = allocId(g.ws);
    const seed = rowByPlm(g.ws, seeds[u % seeds.length]);
    const mk = (k) => ({ id: id + k, plmId: `${tag}-U${u}-${k ? "B" : "A"}`, modelKod: `${tag}-U${u}-${k ? "B" : "A"}`, season: "W27", not: `new-U${u}`, pricing: {} });
    const change = { upserts: [mk(0), mk(1), { ...seed, not: `${tag}-U${u}-not` }], deletes: [], nextId: id + 2, expectedExistingIds: [String(seed.id)], expectedNewIds: [String(id), String(id + 1)] };
    await gate();
    const r = await patch(u, owner, change);
    const applied = (r.data && r.data.applied) || [];
    log({ type: "c1-add", tag, u, id, status: r.status, applied, conflicts: (r.data.conflicts || []).map((c) => ({ id: c.id, reason: c.reason })), replication: r.data.replication && { merged: r.data.replication.merged, conflicts: r.data.replication.conflicts, code: r.data.replication.code } });
    return { u, id, seedPlm: seed.plmId, seedId: seed.id, rows: [mk(0), mk(1)], applied, conflicts: r.data.conflicts || [], status: r.status };
  }));
  const follow = [];
  if (mode === "stale") {
    await R.delay(followDelayMs);
    await Promise.all(adds.map(async (a) => {
      const mine = a.applied.find((x) => String(x.id) === String(a.id));
      if (!mine) { follow.push({ u: a.u, skipped: "own-row-not-applied" }); return; }
      // Tarayıcının tuttuğu kendi satırı: yanıttaki id ve rev; GET yapılmaz.
      const row = { ...a.rows[0], _rev: mine.rev, not: `${a.rows[0].plmId}-edit` };
      const r = await patch(a.u, owner, { upserts: [row], deletes: [], nextId: a.id + 2, expectedExistingIds: [String(a.id)], expectedNewIds: [] });
      const rec = { u: a.u, id: a.id, sentRev: mine.rev, status: r.status, applied: r.data.applied, conflicts: (r.data.conflicts || []).map((c) => ({ id: c.id, reason: c.reason, currentPlm: c.current && c.current.plmId, currentRev: c.current && c.current._rev })) };
      follow.push(rec); log({ type: "c1-follow", tag, ...rec });
    }));
  }
  const conv = await waitConverged(`c1-${tag}`);
  const ws = hubEnvelope(owner).workspace;
  const lost = [], dup = [], seedLost = [], overwritten = [];
  for (const a of adds) {
    for (const row of a.rows) {
      const hits = ws.rows.filter((r) => r.plmId === row.plmId);
      if (!hits.length) lost.push({ u: a.u, plm: row.plmId, accepted: a.applied.some((x) => String(x.id) === String(row.id)) });
      if (hits.length > 1) dup.push({ plm: row.plmId, ids: hits.map((h) => h.id) });
    }
    const sr = rowByPlm(ws, a.seedPlm);
    if (!sr || sr.not !== `${tag}-U${a.u}-not`) seedLost.push({ u: a.u, plm: a.seedPlm, actual: sr && sr.not, accepted: a.applied.some((x) => String(x.id) === String(a.seedId)) });
  }
  for (const f of follow.filter((x) => x.applied && x.applied.length)) {
    const holder = ws.rows.find((r) => String(r.id) === String(f.id));
    if (holder && !String(holder.plmId).includes(`-U${f.u}-`)) overwritten.push({ u: f.u, id: f.id, nowPlm: holder.plmId });
  }
  const conflicts = allConflicts().filter((c) => c.ownerId === owner && c.field && !c.resolved).map((c) => ({ device: c.device, rowId: c.rowId, field: c.field, current: c.current, incoming: c.incoming }));
  const ids = new Map(); for (const r of ws.rows) ids.set(String(r.id), (ids.get(String(r.id)) || 0) + 1);
  const dupIds = [...ids].filter(([, c]) => c > 1);
  const res = { tag, mode, adds: adds.map((a) => ({ u: a.u, id: a.id, status: a.status, applied: a.applied.map((x) => x.id + ":" + x.kind + ":r" + x.rev), conflicts: a.conflicts.map((c) => c.id + ":" + c.reason) })), follow, converged: conv.converged, convergeMs: conv.ms, modelsExpected: adds.length * 2, modelsLost: lost, duplicateModels: dup, duplicateIds: dupIds, seedEditsLost: seedLost, followEditOverwroteOtherModel: overwritten, openConflicts: conflicts };
  save(`c1-${tag}.json`, res);
  return { status: conv.converged && !lost.length && !dup.length && !seedLost.length && !overwritten.length && !dupIds.length ? "PASS" : "FAIL", tag, modelsLost: lost.length, duplicateModels: dup.length, seedEditsLost: seedLost.length, followOverwrites: overwritten.length, followAccepted: follow.filter((x) => x.applied && x.applied.length).length, followConflicts: follow.filter((x) => x.conflicts && x.conflicts.length).length, openConflicts: conflicts.length, converged: conv.converged, convergeMs: conv.ms };
}

(async () => {
  const summary = {};
  try {
    const setupConv = await setupPhase();
    summary.setupConvergeMs = setupConv.ms;
    let epoch = 0;
    if (PHASES.includes("normal")) for (let e = 1; e <= EPOCHS; e++) await scenario(`normal-epoch-${++epoch}`, () => normalEpoch(epoch));
    if (PHASES.includes("faults")) await scenario(`fault-epoch-${++epoch}`, () => faultEpoch(epoch));
    if (PHASES.includes("downgrade")) await scenario("permission-downgrade-during-write", () => downgradeScenario(++epoch));
    if (PHASES.includes("downgrade")) await scenario("permission-downgrade-while-offline", () => offlineDowngradeScenario(++epoch));
    if (PHASES.includes("restart")) await scenario("restart-cold-open", () => restartScenario());
    if (PHASES.includes("targeted")) await scenario("targeted-mfr-remove-vs-add", () => mfrRemoveVsAddScenario(++epoch));
    if (PHASES.includes("c1")) {
      await scenario("c1-fresh-owner0", () => c1Scenario(++epoch, 0, "fresh"));
      await scenario("c1-stale-owner1", () => c1Scenario(++epoch, 1, "stale"));
      await scenario("c1-stale-owner2-repeat", () => c1Scenario(++epoch, 2, "stale"));
    }
    if (PHASES.includes("corrupt")) await scenario("hub-corrupt-head", () => corruptHeadScenario(++epoch));
  } catch (e) {
    console.error("DRIVER-FAILURE", e.stack);
    save("failure.json", { error: e.stack });
  } finally {
    save("results-ops.json", results);
    save("result.json", { seed: SEED, summary, scenarios: scenarioResults, expectSizes: { fields: expect.fields.size, contended: expect.contended.size, added: expect.added.size, deleted: expect.deleted.size, manufacturers: expect.manufacturers.size, columns: expect.columns.size, unknown: expect.unknown.length } });
    for (const d of devices) await stopDevice(d.i).catch(() => {});
    console.log("DONE", ROOT);
    process.exit(0);
  }
})();
