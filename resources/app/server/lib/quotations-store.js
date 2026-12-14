'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { SERVER_DATA_ROOT, atomicWriteJson } = require('../user-data');
const {guardedDocumentMutation,HELD_DOCUMENT_LEASE}=require('./guarded-document-mutation');
const { withFileLeaseSync, withFileLeaseAsync, replaceFileWithRetry } = require('./shared-file-transaction');
const { readJsonWithValidatedBackup } = require('./safe-json-read');
const ledger = require('./quotation-ledger');
const workspaceEngine = require('../../public/pricing-workspace-engine');
const maxFobEngine = require('../../public/max-fob-engine');

const FILE = path.join(SERVER_DATA_ROOT, 'quotations.json');
/* Delta motoruna taşınmış belge; kimlik veri köküne göreli yol. */
const DOCUMENT_ID = 'quotations.json';
const { createDocumentApi } = require('./delta-store');
let documents = createDocumentApi(null);
/* ÇÖKME PENCERESİ (v2026-12-06, 10 cihaz E2E F1): saveStore legacy dosyayı eşzamanlı (dayanıklı)
   yazar, delta journal'ına yansıtma ateşle-unuttur; HTTP 200 journal kalıcı olmadan döner. Süreç bu
   pencerede ölürse yeniden açılışta yetkili delta eski kaydı döndürüyor, kabul edilmiş son fiyatlar
   her cihazdan kayboluyordu. Delta yetkiliyken ilk okumada legacy dosyanın revizyonu daha büyükse
   (yalnız çökmede olur: bu belge eşler arası kanaldan gelmez, delta ancak aynı saveStore'dan ilerler)
   legacy kazanır ve deltaya yeniden yansıtılır. Süreç başına bir kez; sıcak okuma yoluna maliyet yok. */
let legacyReconciled = false;
function attachDeltaStore(store) { documents = createDocumentApi(store); legacyReconciled = false; return documents; }
function readLegacyForReconcile() {
  try { return fs.existsSync(FILE) ? normalizeStore(JSON.parse(fs.readFileSync(FILE, 'utf8'))) : null; }
  catch (_) { return null; }
}
const VISIBILITY_DIR = path.join(SERVER_DATA_ROOT, 'quotation-visibility');
/* FİYAT MASASI EKİBİ (Moderatör yönetir, v2026-11-29).
   Üye kişiler ekipteki her sahibin fiyat taleplerini görür; "edit" seviyesindeki
   üyeler fiyat da girer. Yetki kayıtlara yazılmaz; canEdit/teamCanView burada
   dinamik hesaplar: üyelikten çıkarma anında geri alır, yeni talepler kendiliğinden
   kapsanır, quotations.json'a toplu yazım olmaz. Kayıt yetkilerini yönetme
   (canManageAccess) ve sahiplik değişmez. Dosya ortak veri kökündedir; süreç başına
   kısa önbellek, başka kurulumun değişikliğini en geç TEAM_CACHE_MS içinde görür. */
const TEAM_FILE = path.join(SERVER_DATA_ROOT, 'quotation-team.json');
const TEAM_LEVELS = new Set(['view', 'edit']);
const TEAM_CACHE_MS = 1000;
// Asıl dosya okunamazsa son geçerli ekip en fazla bu kadar kullanılır, sonra ekip
// boş sayılır (yetki vermeyen taraf). Okuma yolu .bak'a DÜŞMEZ: yedek eski ekiptir
// ve çıkarılmış üyeye yetkiyi geri verebilirdi; onarım yalnız setTeam kirası içinde.
const TEAM_STALE_MS = 30000;
const MAX_TEAM_MEMBERS = 500;
let teamCache = null, teamLastGood = null;
const emptyTeam = () => normalizeTeam({});
const teamLevelOf = (members, userId) => (Object.prototype.hasOwnProperty.call(members, userId) ? members[userId] : '');
function normalizeTeam(raw) {
  const src = cleanObject(raw), members = {};
  Object.entries(cleanObject(src.members)).slice(0, MAX_TEAM_MEMBERS).forEach(([id, level]) => {
    const userId = cleanId(id);
    if (userId && TEAM_LEVELS.has(level)) members[userId] = level;
  });
  // hubBound: yerel ekip Shared Hub kopyasıyla en az bir kez eşitlendi (yalnız yerel önbellekte anlamlı).
  return { schemaVersion: 1, members, _revision: Math.max(0, Number(src._revision) || 0), updatedAt: clean(src.updatedAt, 80), updatedBy: cleanId(src.updatedBy), ...(src.hubBound === true ? { hubBound: true } : {}) };
}
function readTeamPrimary() {
  if (!fs.existsSync(TEAM_FILE)) {
    // Asıl dosya yok ama yedek var: yazım/geri alma anı olabilir; eski yedeğe güvenme.
    if (fs.existsSync(`${TEAM_FILE}.bak`)) throw Object.assign(new Error('Quotation team file is being replaced.'), { code: 'TEAM_TRANSIENT' });
    return emptyTeam();
  }
  return normalizeTeam(JSON.parse(fs.readFileSync(TEAM_FILE, 'utf8')));
}
function loadTeam() {
  const at = Date.now();
  if (teamCache && at - teamCache.at < TEAM_CACHE_MS) return teamCache.value;
  let value;
  try { value = readTeamPrimary(); teamLastGood = { at, value }; }
  catch (_) { value = teamLastGood && at - teamLastGood.at < TEAM_STALE_MS ? teamLastGood.value : emptyTeam(); }
  teamCache = { at, value };
  return value;
}
/* EKİP SHARED HUB ÜZERİNDEN (v2026-12-06, 10 cihaz E2E B5). Ekip dosyası kurulumun kendi veri
   kökündeydi ve paylaşım politikasında LOCAL_ONLY'ydi: Moderatörün kurduğu ekip yalnız kendi
   cihazında geçerliydi, diğer 9 kurulumda ekip boştu. Koleksiyon izin deposuyla aynı desen:
   ortak klasör ayarlıysa yetkili kopya <hub>/BUYER_LOG_SYNC/quotations/team.json'dur; Moderatör
   onu kira altında revizyon denetimiyle (CAS) yazar, her cihaz yoklamada yerel önbelleğine alır
   (syncTeamFromHub). Revizyon yalnız artar; büyük revizyon kazanır. */
function teamHubFile(sharedRoot) { return path.join(path.resolve(sharedRoot), 'BUYER_LOG_SYNC', 'quotations', 'team.json'); }
/* Ortak klasör yerel veri alanı değildir (atomicWriteJson onu bilinçli olarak reddeder): hub kopyası
   kira altında geçici dosya + yeniden adlandırmayla yazılır (Windows'ta geçici kilitlere kısa yeniden deneme). */
function writeHubJsonSync(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${require('crypto').randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value, null, 2), 'utf8'); try { fs.fsyncSync(fd); } catch (error) { if (!['EPERM', 'EINVAL', 'ENOTSUP', 'EISDIR', 'EBADF'].includes(error && error.code)) throw error; } }
    finally { fs.closeSync(fd); }
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temporary, file); break; }
      catch (error) { if (!['EACCES', 'EPERM', 'EBUSY'].includes(error && error.code) || attempt >= 5) throw error; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(120, 15 * (2 ** attempt))); }
    }
  } finally { try { fs.unlinkSync(temporary); } catch (_) {} }
}
function readTeamFile(file) { return fs.existsSync(file) ? normalizeTeam(JSON.parse(fs.readFileSync(file, 'utf8'))) : null; }
const hubTeamContent = team => { const { hubBound, ...rest } = team; return rest; };
function teamHubError(message, code, statusCode = 503) { return Object.assign(new Error(message), { code, statusCode }); }
// Bozuk hub ekip dosyası silinmez: kira altında yeniden adlandırılır (Fiyat talebi replikasıyla aynı kural).
function quarantineTeamSync(file) { const target = `${file}.corrupt-${now().replace(/[:.]/g, '-')}-${process.pid}`; fs.renameSync(file, target); return target; }
async function quarantineTeam(file) { const target = `${file}.corrupt-${now().replace(/[:.]/g, '-')}-${process.pid}`; await fsp.rename(file, target); return target; }
function readLocalTeamForWrite() {
  fs.mkdirSync(path.dirname(TEAM_FILE), { recursive: true });
  // Kira içinde onarımlı okuma: bozuk asıl dosya doğrulanmış yedekle düzeltilir.
  return readJsonWithValidatedBackup(TEAM_FILE, { fallback: emptyTeam, normalize: normalizeTeam, restore: value => atomicWriteJson(TEAM_FILE, value) });
}
function writeLocalTeam(value) {
  withFileLeaseSync(TEAM_FILE, () => { fs.mkdirSync(path.dirname(TEAM_FILE), { recursive: true }); atomicWriteJson(TEAM_FILE, value); });
  teamCache = { at: Date.now(), value }; teamLastGood = teamCache;
  return value;
}
function setTeam(profile, members, validUserIds, expectedRevision, { sharedRoot = '' } = {}) {
  if (!profile || profile.role !== 'moderator') {
    throw Object.assign(new Error('Fiyat Masası ekibini yalnız Moderatör değiştirebilir. / Only a Moderator can change the Pricing Desk team.'), { code: 'QUOTATION_TEAM_DENIED', statusCode: 403 });
  }
  const valid = new Set(validUserIds || []);
  const requested = normalizeTeam({ members }).members;
  const next = Object.fromEntries(Object.entries(requested).filter(([id]) => valid.has(id)).sort(([a], [b]) => a.localeCompare(b)));
  const write = (readCurrent, persist) => {
    const current = readCurrent();
    // Eşzamanlı iki kayıt birbirini sessizce ezmez: istemci gördüğü revizyonu gönderir.
    if (expectedRevision == null || Number(expectedRevision) !== current._revision) {
      throw Object.assign(new Error('Fiyat Masası ekibi bu arada değişti; pencereyi yeniden açın. / The Pricing Desk team changed meanwhile; reopen the window.'), { code: 'QUOTATION_TEAM_CONFLICT', statusCode: 409, currentRevision: current._revision });
    }
    const saved = { schemaVersion: 1, members: next, _revision: current._revision + 1, updatedAt: now(), updatedBy: cleanId(profile.id) };
    persist(saved);
    return saved;
  };
  if (!clean(sharedRoot, 4000)) {
    return withFileLeaseSync(TEAM_FILE, () => write(readLocalTeamForWrite, saved => { atomicWriteJson(TEAM_FILE, saved); teamCache = { at: Date.now(), value: saved }; teamLastGood = teamCache; }));
  }
  const hubFile = teamHubFile(sharedRoot);
  let saved;
  try {
    saved = withFileLeaseSync(hubFile, () => write(() => {
      fs.mkdirSync(path.dirname(hubFile), { recursive: true });
      let hub = null;
      try { hub = readTeamFile(hubFile); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; quarantineTeamSync(hubFile); hub = null; }
      const local = readLocalTeamForWrite();
      // Hub belgesi ilk kez oluşurken (ya da karantinadan sonra) yerel ekipten tohumlanır.
      return hub && hub._revision >= local._revision ? hub : local;
    }, value => writeHubJsonSync(hubFile, value)));
  } catch (error) {
    if (error && error.code === 'QUOTATION_TEAM_CONFLICT') throw error;
    throw teamHubError(`Fiyat Masası ekibi ortak klasöre yazılamadı. / The Pricing Desk team could not be written to the shared folder. (${error && (error.code || error.message)})`, 'QUOTATION_TEAM_HUB_UNAVAILABLE');
  }
  lastTeamStamp = null;
  return writeLocalTeam({ ...saved, hubBound: true });
}
/* Yoklamada (≈5 sn) çağrılır: ortak klasör asenkron okunur, dosya damgası (mtime:boyut) ve yerel
   revizyon değişmediyse hiç okunmaz (yavaş SMB'de olay döngüsü bloklanmaz).
   · Hub ile bağlı yerel ekip: hub yetkilidir (büyük ya da eşit revizyon kazanır).
   · Hub ile hiç eşitlenmemiş yerel ekip (bağımsız kurulumun sayacı) ilk karşılaşmada hub ekibiyle
     BİRLEŞİR (üye birleşimi; aynı üyede edit > view): bağımsız revizyonlar karşılaştırılamaz, büyük
     revizyonlu ekip diğerini iz bırakmadan ezmez.
   · Bozuk hub dosyası karantinaya alınır ve yerel ekipten yeniden tohumlanır. */
let lastTeamStamp = null;
async function writeHubJson(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${require('crypto').randomUUID()}.tmp`;
  try { await fsp.writeFile(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 }); await replaceFileWithRetry(temporary, file, { attempts: 8, baseDelayMs: 20 }); }
  finally { try { await fsp.unlink(temporary); } catch (_) {} }
}
async function readHubTeam(file) {
  try { return { team: normalizeTeam(JSON.parse(await fsp.readFile(file, 'utf8'))) }; }
  catch (error) { if (error && error.code === 'ENOENT') return { team: null }; if (error instanceof SyntaxError) return { corrupt: true }; throw error; }
}
async function hubTeamStamp(file) { try { const stat = await fsp.stat(file); return `${stat.mtimeMs}:${stat.size}`; } catch (error) { if (error && error.code === 'ENOENT') return 'missing'; throw error; } }
const LEVEL_RANK = { view: 1, edit: 2 };
function unionMembers(a, b) {
  const out = { ...a };
  for (const [id, level] of Object.entries(b)) if (!out[id] || LEVEL_RANK[level] > LEVEL_RANK[out[id]]) out[id] = level;
  return Object.fromEntries(Object.entries(out).sort(([x], [y]) => x.localeCompare(y)));
}
async function syncTeamFromHub(sharedRoot) {
  if (!clean(sharedRoot, 4000)) return { changed: false, reason: 'not-configured' };
  const hubFile = teamHubFile(sharedRoot);
  let local;
  try { local = readTeamPrimary(); } catch (_) { return { changed: false, reason: 'local-transient' }; }
  let stamp;
  try { stamp = await hubTeamStamp(hubFile); } catch (error) { return { changed: false, reason: 'unreachable', error: error && error.code }; }
  const key = `${stamp}\u0000${local._revision}\u0000${local.hubBound ? 1 : 0}`;
  if (lastTeamStamp === key) return { changed: false, skipped: true };
  const result = await withFileLeaseAsync(hubFile, async () => {
    let read = await readHubTeam(hubFile), quarantined = null;
    if (read.corrupt) { quarantined = path.basename(await quarantineTeam(hubFile)); read = { team: null }; }
    const hub = read.team;
    const same = (a, b) => a._revision === b._revision && JSON.stringify(a.members) === JSON.stringify(b.members);
    if (!hub) {
      if (local._revision > 0 || Object.keys(local.members).length) { await writeHubJson(hubFile, hubTeamContent(local)); return { adopt: { ...local, hubBound: true }, published: true, quarantined }; }
      return { quarantined };
    }
    if (!local.hubBound && (local._revision > 0 || Object.keys(local.members).length)) {
      const members = unionMembers(hub.members, local.members);
      if (JSON.stringify(members) === JSON.stringify(hub.members)) return { adopt: { ...hub, hubBound: true }, quarantined };
      const merged = { schemaVersion: 1, members, _revision: Math.max(hub._revision, local._revision) + 1, updatedAt: now(), updatedBy: 'team-merge' };
      await writeHubJson(hubFile, merged);
      return { adopt: { ...merged, hubBound: true }, published: true, merged: true, quarantined };
    }
    if (hub._revision >= local._revision) return same(hub, local) && local.hubBound ? { quarantined } : { adopt: { ...hub, hubBound: true }, quarantined };
    // Bağlı yerel ekip hub'dan yeni: hub eski bir yedekten dönmüş; yerel yayımlanır.
    await writeHubJson(hubFile, hubTeamContent(local));
    return { published: true, quarantined };
  });
  if (result.adopt) writeLocalTeam(result.adopt);
  try { lastTeamStamp = `${await hubTeamStamp(hubFile)}\u0000${loadTeam()._revision}\u0000${loadTeam().hubBound ? 1 : 0}`; } catch (_) { lastTeamStamp = null; }
  return { changed: Boolean(result.adopt && (!local.hubBound || result.adopt._revision !== local._revision || JSON.stringify(result.adopt.members) !== JSON.stringify(local.members))), ...(result.published ? { published: true } : {}), ...(result.merged ? { merged: true } : {}), ...(result.quarantined ? { quarantined: result.quarantined } : {}) };
}
const RETENTION_YEARS = 2;
const MAX_IMPORT_REQUESTS = 10000;
const MAX_ITEMS = 50000;
const MAX_MANUFACTURERS = 1000;

function clean(value, max = 500) { return String(value == null ? '' : value).trim().slice(0, max); }
function cleanId(value) { return clean(value, 160).replace(/[^A-Za-z0-9_.:-]/g, '_'); }
function cleanObject(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
function uniqueIds(values) {
  return [...new Set((Array.isArray(values) ? values : []).map(cleanId).filter(Boolean))].slice(0, 500);
}
function now() { return new Date().toISOString(); }
function defaultStore() { return { schemaVersion: 1, requests: [], deletedRequests: {}, _revision: 0, _updatedAt: null }; }
/* Silme izi: saklama süresi dolan kayıt kaldırılınca kimliği zamanıyla tutulur.
   Cihazlar arası liste birleşimi kimlikle yapıldığından, izi olmayan silme eski
   bir uzak kopyadan geri gelirdi. */
const MAX_DELETED_REQUESTS = 2000;
function normalizeDeletedRequests(value) {
  const src = cleanObject(value);
  return Object.fromEntries(Object.entries(src)
    .map(([id, at]) => [cleanId(id), clean(at, 80)]).filter(([id, at]) => id && at)
    .sort((a, b) => String(b[1]).localeCompare(String(a[1]))).slice(0, MAX_DELETED_REQUESTS));
}
function withoutDeletedRequests(requests, deleted) {
  return requests.filter(request => !(deleted[request.id] && String(deleted[request.id]) >= String(request.updatedAt || '')));
}

function normalizeManufacturer(value) {
  const src = cleanObject(value);
  return { name: clean(src.name, 240), email: clean(src.email, 320) };
}
/* Alternatif fiyatlar: üretici aynı model için farklı koşullarla (ör. kumaş
   gramajı / işçilik değişirse) ayrı fiyat verebilir. Ana fiyat (price) en iyi
   teklif, onay ve Koleksiyon'a yansıyan değerdir; alternatifler satırda bilgi
   olarak taşınır ve kullanıcı seçerse ana fiyatla yer değiştirir. */
const MAX_LINE_OPTIONS = 10;
function normalizeOptions(value) {
  return (Array.isArray(value) ? value : []).slice(0, MAX_LINE_OPTIONS).map(raw => {
    const src = cleanObject(raw);
    return { id: cleanId(src.id) || `opt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, label: clean(src.label, 120), price: clean(src.price, 120), note: clean(src.note, 500) };
  }).filter(option => option.label || option.price || option.note);
}
function normalizeItem(value) {
  const src = cleanObject(value);
  const rowId = src.rowId !== null && src.rowId !== '' && Number.isFinite(Number(src.rowId)) ? Number(src.rowId) : null;
  const quantity = src.quantity !== null && src.quantity !== '' && Number.isFinite(Number(src.quantity)) ? Number(src.quantity) : null;
  return {
    id: cleanId(src.id) || `quote-line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    modelKey: clean(src.modelKey, 300), rowId,
    orderCode: clean(src.orderCode, 160), plmId: clean(src.plmId, 160), modelCode: clean(src.modelCode, 240), license: clean(src.license, 240),
    category: clean(src.category, 240), colour: clean(src.colour, 240), fabric: clean(src.fabric, 1000), season: clean(src.season, 120),
    picture: clean(src.picture, 5000000), inStoreMonth: clean(src.inStoreMonth, 120), quantity, targetPrice: clean(src.targetPrice, 120),
    manufacturer: clean(src.manufacturer, 240), manufacturerEmail: clean(src.manufacturerEmail, 320), price: clean(src.price, 120),
    approved: Boolean(src.approved), dropped: Boolean(src.dropped),
    // v2026-12-02: model fiyat talebinden silindi (geri alınabilir satır durumu; yalnız setLinesRemoved değiştirir).
    removed: Boolean(src.removed),
    // v2026-12-02: yeni kayda taşınan önceki teklif (kaynak kayıt/satır, fiyat, tarih); yalnız gösterim işareti.
    carriedFrom: normalizeCarried(src.carriedFrom),
    priceLabel: clean(src.priceLabel, 120), priceNote: clean(src.priceNote, 500), options: normalizeOptions(src.options),
    // Fiyat Defteri: satır revizyonu, son değişiklik ve değişmez olay kaydı.
    rev: Number.isFinite(Number(src.rev)) && Number(src.rev) > 0 ? Math.floor(Number(src.rev)) : 0,
    updatedAt: clean(src.updatedAt, 80), updatedBy: cleanId(src.updatedBy),
    history: ledger.normalizeHistory(src.history),
  };
}
/* Üreticisi henüz seçilmemiş modeller: Send to Pricing üretici seçmeden talep
   açabildiği için model kimliği satırdan (model × üretici) ayrı taşınır. Bir
   modele ilk üretici satırı eklendiğinde bekleyen kayıt düşer (pruneModels). */
const MODEL_FIELDS = ['modelKey','rowId','orderCode','plmId','modelCode','license','category','colour','fabric','season','picture','inStoreMonth','quantity','targetPrice'];
function normalizeCarried(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const price = clean(value.price, 120);if (!price) return null;
  return { requestId: cleanId(value.requestId), lineId: cleanId(value.lineId), price, at: clean(value.at, 80), source: value.source === 'collection' ? 'collection' : 'quotation' };
}
function normalizeModels(value) {
  const seen = new Set(), out = [];
  for (const raw of (Array.isArray(value) ? value : []).slice(0, MAX_ITEMS)) {
    const item = normalizeItem(raw);
    if (!item.modelKey || seen.has(item.modelKey)) continue;
    seen.add(item.modelKey);
    out.push(Object.fromEntries(MODEL_FIELDS.map(key => [key, item[key]])));
  }
  return out;
}
function pruneModels(request) {
  const lined = new Set((request.items || []).map(item => item.modelKey));
  request.models = (request.models || []).filter(model => !lined.has(model.modelKey));
  return request;
}
function normalizeRequest(value, defaults = {}) {
  const src = cleanObject(value);
  const createdAt = clean(src.createdAt, 80) || now();
  const status = src.status === 'closed' ? 'closed' : 'active';
  const ownerId = cleanId(src.ownerId || defaults.ownerId);
  const ownerName = clean(src.ownerName || defaults.ownerName, 240);
  return {
    id: cleanId(src.id) || `quotation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    source: src.source === 'cp' ? 'cp' : 'collection',
    origin: src.origin === 'manual-collection' ? 'manual-collection' : '',
    createdAt,
    updatedAt: clean(src.updatedAt, 80) || createdAt,
    status,
    closedAt: status === 'closed' ? (clean(src.closedAt, 80) || clean(src.updatedAt, 80) || now()) : '',
    ownerId,
    ownerName,
    editorIds: uniqueIds(src.editorIds).filter(id => id !== ownerId),
    // Gizli kayıt: yalnız sahip, kayda özel düzenleyiciler ve Moderatör görür;
    // Koleksiyon izni, Fiyat Masası ekibi ve sipariş kapsamı bu kaydı açmaz.
    private: src.private === true,
    // Alan grubu damgaları (bkz. quotation-ledger REQUEST_FIELD_GROUPS): cihazlar arası birleşimde
    // eski kopyanın gizlilik/düzenleyici ya da durum/not değerini geri almasını engeller.
    accessUpdatedAt: clean(src.accessUpdatedAt, 80),
    metaUpdatedAt: clean(src.metaUpdatedAt, 80),
    // Açık durum değişikliği damgası (yalnız setStatus); bkz. quotation-ledger statusStamp.
    statusUpdatedAt: ledger.isoStamp(src.statusUpdatedAt),
    note: clean(src.note, 10000),
    capacityConfirmed: Boolean(src.capacityConfirmed),
    // Elle verilen ad ve dikkat rengi (yalnız setLabel yazar; bkz. pricing-workspace-engine).
    name: workspaceEngine.requestName(src.name),
    color: workspaceEngine.requestColor(src.color),
    nameUpdatedAt: clean(src.nameUpdatedAt, 80),
    colorUpdatedAt: clean(src.colorUpdatedAt, 80),
    manufacturers: (Array.isArray(src.manufacturers) ? src.manufacturers : []).slice(0, MAX_MANUFACTURERS).map(normalizeManufacturer).filter(item => item.name),
    items: (Array.isArray(src.items) ? src.items : []).slice(0, MAX_ITEMS).map(normalizeItem).filter(item => item.modelKey && item.manufacturer),
    models: normalizeModels(src.models),
    // Koleksiyon'da silinen modelin üreticisiz bekleyen kaydı (Koleksiyon kutusundan geri yüklenince geri döner).
    collectionRemovedModels: normalizeModels(src.collectionRemovedModels),
    sortOrder: Number.isFinite(Number(src.sortOrder)) ? Number(src.sortOrder) : 0,
    archived: Boolean(src.archived),
    archiveReason: clean(src.archiveReason, 120),
    mergedIntoId: cleanId(src.mergedIntoId),
    mergedAt: clean(src.mergedAt, 80),
    // Pazarlık turu: 1'den başlar; "Yeni tur" her seferinde bir artırır.
    round: Number.isFinite(Number(src.round)) && Number(src.round) >= 1 ? Math.floor(Number(src.round)) : 1,
    rounds: ledger.normalizeRounds(src.rounds),
    // Hedef PSF/markup'a göre azami FOB planı (v2026-12-14 prototip). Yalnız setMaxFob yazar; yoksa null (kaynak yok).
    maxFob: src.maxFob && typeof src.maxFob === 'object' && !Array.isArray(src.maxFob) ? maxFobEngine.normalizePlan(src.maxFob) : null,
    maxFobUpdatedAt: clean(src.maxFobUpdatedAt, 80),
  };
}
function normalizeStore(raw) {
  const base = defaultStore();
  return {
    ...base,
    ...cleanObject(raw),
    schemaVersion: 1,
    deletedRequests: normalizeDeletedRequests(raw && raw.deletedRequests),
    requests: withoutDeletedRequests((Array.isArray(raw && raw.requests) ? raw.requests : []).map(item => normalizeRequest(item)), normalizeDeletedRequests(raw && raw.deletedRequests)),
    _revision: Math.max(0, Number(raw && raw._revision) || 0),
  };
}
function loadStore() {
  // Delta yetkiliyse kayıt oradan, değilse eski dosyadan; ikisi de aynı
  // normalizasyondan geçer, yani biçim özdeştir.
  const fromDelta = documents.read(DOCUMENT_ID);
  if (fromDelta) {
    const delta = normalizeStore(fromDelta);
    if (!legacyReconciled) {
      legacyReconciled = true;
      const legacy = documents.writesLegacy ? readLegacyForReconcile() : null;
      if (legacy && legacy._revision > delta._revision) {
        console.warn(`[QUOTATIONS] Delta kaydı legacy dosyadan eski (delta ${delta._revision} < legacy ${legacy._revision}); çökmede kaybolan journal legacy dosyadan onarıldı.`); // i18n-ignore
        void documents.mirror(DOCUMENT_ID, legacy);
        return legacy;
      }
    }
    return delta;
  }
  return readJsonWithValidatedBackup(FILE, {
    fallback: () => defaultStore(),
    normalize: normalizeStore,
    restore: value => atomicWriteJson(FILE, value),
  });
}
function saveStore(store,options={}) {
  const write=()=>{
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const current = loadStore();options.assertAuthority?.();if(options.expectedRevision!=null&&current._revision!==options.expectedRevision)throw Object.assign(new Error('Quotation preview changed.'),{code:'REVISION_CONFLICT',statusCode:409});
  const expected=Math.max(0,Number(store&&store._revision)||0);
  if(current._revision!==expected){const error=new Error('Quotation records changed in another Buyer Log instance. Reload and retry.');error.code='REVISION_CONFLICT';error.statusCode=409;error.expectedRevision=expected;error.currentRevision=current._revision;throw error;}
  const persist=()=>{
  const saved = {
    schemaVersion: 1,
    requests: (Array.isArray(store && store.requests) ? store.requests : []).map(item => normalizeRequest(item)),
    deletedRequests: normalizeDeletedRequests(store && store.deletedRequests !== undefined ? store.deletedRequests : current.deletedRequests),
    _revision: current._revision + 1,
    _updatedAt: now(),
  };
  if (documents.writesLegacy){if(options.legacyWrites)options.legacyWrites.push(()=>{if(!documents.attached)options.assertAuthority?.();atomicWriteJson(FILE,saved);});else atomicWriteJson(FILE,saved);}
  const mirrored=documents.mirror(DOCUMENT_ID,saved,{guardSource:!!options.mirrorResults,assertAuthority:options.assertAuthority});options.mirrorResults?.push(mirrored);
  return saved;
  };return options.withDependencies?options.withDependencies(persist):persist();
  };const saved=options[HELD_DOCUMENT_LEASE]?write():withFileLeaseSync(FILE,write);
  notifySaved(saved);
  return saved;
}
/* Kayıt dinleyicileri: Shared Hub paylaşımı (quotation-replication.js) yerel
   yazımdan sonra sahip kopyasını yayımlamak için dinler. Dinleyici hatası
   kaydı asla geri almaz. */
const saveListeners = new Set();
function onSaved(listener) { if (typeof listener === 'function') saveListeners.add(listener); return () => saveListeners.delete(listener); }
function notifySaved(saved) { for (const listener of saveListeners) { try { listener(saved); } catch (_) {} } }
/* SHARED HUB SAHİP KOPYASI (v2026-11-30). Bir sahibin talepleri ve onlara ait
   mezar taşları. Kopyalar ledger.mergeRequestCopies ile birleşir (değişmeli,
   eşgüçlü), bu yüzden herhangi bir cihaz yayımlayabilir ya da içe alabilir;
   sahiplik dosya kimliğinden gelir ve başka sahibe ait talep asla karışmaz. */
function ownerReplica(ownerId, loaded = null) {
  const owner = cleanId(ownerId), store = loaded || loadStore();
  const requests = store.requests.filter(request => request.ownerId === owner);
  return { requests, deletedRequests: normalizeDeletedRequests(store.deletedRequests) };
}
function mergeReplicaCopies(ownerId, remote = {}, local = {}) {
  const owner = cleanId(ownerId), byId = new Map();
  for (const raw of [...(Array.isArray(remote.requests) ? remote.requests : []), ...(Array.isArray(local.requests) ? local.requests : [])]) {
    const request = normalizeRequest(raw);
    if (request.ownerId !== owner) continue;
    byId.set(request.id, byId.has(request.id) ? normalizeRequest(ledger.mergeRequestCopies(byId.get(request.id), request)) : request);
  }
  // Uzak mezar taşları korunur; yerel mezar taşı yalnız bu sahibin talebine aitse taşınır.
  const remoteDeleted = normalizeDeletedRequests(remote.deletedRequests), deletedRequests = { ...remoteDeleted };
  for (const [id, stamp] of Object.entries(normalizeDeletedRequests(local.deletedRequests))) {
    if (!byId.has(id) && !remoteDeleted[id]) continue;
    if (!deletedRequests[id] || String(deletedRequests[id]) < String(stamp)) deletedRequests[id] = stamp;
  }
  const forwarded = ledger.forwardArchivedLines([...byId.values()]).map(request => normalizeRequest(request));
  const requests = withoutDeletedRequests(forwarded, deletedRequests).sort((a, b) => a.id.localeCompare(b.id));
  return { requests, deletedRequests: Object.fromEntries(Object.entries(deletedRequests).sort(([a], [b]) => a.localeCompare(b))) };
}
/* Uzak sahip kopyalarını yerel depoya TEK okuma/yazımla katar (yoklama birçok
   sahibi birlikte uygular). Yerelde olmayan talep yalnız accept(talep)
   onaylarsa eklenir (görünürlük çağırandan); yerel kopyası olan talep her
   zaman birleşir ki gizlilik/izin değişikliği de ulaşsın. */
function mergeReplicas(list = [], { accept = () => true } = {}) {
  const store = loadStore();
  const deleted = normalizeDeletedRequests(store.deletedRequests);
  const index = new Map(store.requests.map((request, at) => [request.id, at]));
  const results = new Map();
  let changed = false;
  for (const { ownerId, remote = {} } of Array.isArray(list) ? list : []) {
    const owner = cleanId(ownerId), result = { ownerId: owner, changed: false, added: 0, merged: 0 };
    results.set(owner, result);
    // Mezar taşı yalnız bu sahibin yerelde bulunan talebine uygulanır: başka sahibin
    // dosyası (bozuk ya da kasıtlı) henüz gelmemiş bir talebi kalıcı olarak engelleyemez.
    for (const [id, stamp] of Object.entries(normalizeDeletedRequests(remote.deletedRequests))) {
      const local = index.has(id) ? store.requests[index.get(id)] : null;
      if (!local || local.ownerId !== owner) continue;
      if (!deleted[id] || String(deleted[id]) < String(stamp)) { deleted[id] = stamp; changed = result.changed = true; }
    }
    for (const raw of Array.isArray(remote.requests) ? remote.requests : []) {
      if (!raw || cleanId(raw.ownerId) !== owner) continue;
      const known = index.has(cleanId(raw.id));
      const incoming = normalizeRequest(raw);
      if (deleted[incoming.id] && String(deleted[incoming.id]) >= String(incoming.updatedAt || '') && (!known || store.requests[index.get(incoming.id)].ownerId === owner)) continue;
      if (!known) {
        if (!accept(incoming)) continue;
        store.requests.push(incoming); index.set(incoming.id, store.requests.length - 1); changed = result.changed = true; result.added++;
        continue;
      }
      const at = index.get(incoming.id), local = store.requests[at];
      if (local.ownerId !== owner) continue;
      const next = normalizeRequest(ledger.mergeRequestCopies(local, incoming));
      if (JSON.stringify(next) !== JSON.stringify(local)) { store.requests[at] = next; changed = result.changed = true; result.merged++; }
    }
  }
  // Birleştirilmiş (arşiv) kaynağa gelen satır olayları hedefe iletilir (ledger.forwardArchivedLines).
  const forwarded = ledger.forwardArchivedLines(store.requests);
  if (forwarded !== store.requests) {
    forwarded.forEach((request, at) => {
      if (request === store.requests[at]) return;
      const next = normalizeRequest(request);
      if (JSON.stringify(next) === JSON.stringify(store.requests[at])) return;
      store.requests[at] = next; changed = true;
      const result = results.get(next.ownerId); if (result) { result.changed = true; result.merged++; }
    });
  }
  if (!changed) return { changed: false, results: [...results.values()], store };
  store.deletedRequests = deleted;
  store.requests = withoutDeletedRequests(store.requests, deleted);
  const saved = saveStore(store);
  return { changed: true, results: [...results.values()], store: saved, revision: saved._revision };
}
function mergeReplica(ownerId, remote = {}, options = {}) {
  const outcome = mergeReplicas([{ ownerId, remote }], options), result = outcome.results[0];
  return { changed: result.changed, added: result.added, merged: result.merged, revision: outcome.store._revision, store: outcome.store };
}

function retentionTimestamp(request) {
  return Math.max(...['createdAt','updatedAt','closedAt','mergedAt'].map(key => {
    const value = Date.parse(request && request[key] || '');
    return Number.isFinite(value) ? value : 0;
  }));
}
function isRetentionExpired(request, at = Date.now()) {
  const stamp = retentionTimestamp(request);
  if (!(stamp > 0)) return false;
  // '2 sene'yi sabit 730 gün olarak yorumlamak artık yıl içeren dönemlerde bir
  // günü erken purge edebilir. Takvim yılı esas alınır: bugün 25.08.2026 ise
  // ancak 25.08.2024 ve öncesindeki son iş zamanı retention dışındadır.
  const cutoff = new Date(at);
  cutoff.setFullYear(cutoff.getFullYear() - RETENTION_YEARS);
  return stamp <= cutoff.getTime();
}
function visibilityFile(profileOrId) {
  const id = cleanId(typeof profileOrId === 'string' ? profileOrId : profileOrId && profileOrId.id);
  return id ? path.join(VISIBILITY_DIR, `${id}.json`) : '';
}
function loadVisibility(profileOrId) {
  const file = visibilityFile(profileOrId);
  if (!file || !fs.existsSync(file)) return { schemaVersion: 1, hidden: {}, closedOnHide: {} };
  try {
    const raw = cleanObject(JSON.parse(fs.readFileSync(file, 'utf8')));
    const hidden = {};
    for (const [id, stamp] of Object.entries(cleanObject(raw.hidden))) {
      const key = cleanId(id), value = clean(stamp, 80);
      if (key && value) hidden[key] = value;
    }
    // closedOnHide: sahibin silerken kapattığı talepler (id → kapanış damgası); geri yükleme yalnız bunları yeniden açar.
    const closedOnHide = {};
    for (const [id, stamp] of Object.entries(cleanObject(raw.closedOnHide))) {
      const key = cleanId(id), value = clean(stamp, 80);
      if (key && value) closedOnHide[key] = value;
    }
    return { schemaVersion: 1, hidden, closedOnHide };
  } catch (_) { return { schemaVersion: 1, hidden: {}, closedOnHide: {} }; }
}
function saveVisibility(profileOrId, value) {
  const file = visibilityFile(profileOrId);
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWriteJson(file, { schemaVersion: 1, hidden: cleanObject(value && value.hidden), closedOnHide: cleanObject(value && value.closedOnHide), _updatedAt: now() });
}
function requestsForUser(profile, options = {}) {
  const store = loadStore();
  const hidden = loadVisibility(profile).hidden;
  const includeHidden = Boolean(options.includeHidden);
  // Görünürlük yetkisi çağırandan gelir (bkz. quotation-visibility.js);
  // düzenleme hakkı olan her zaman görür.
  const canView = typeof options.canView === 'function' ? options.canView : null;
  return {
    ...store,
    requests: store.requests.filter(request => !request.archived && (includeHidden || !hidden[request.id])
      && (!canView || canEdit(profile, request) || teamCanView(profile, request) || canView(request))),
    hiddenIds: includeHidden ? Object.keys(hidden) : [],
  };
}
/* ÇÖP KUTUSU (v2026-12-06). "Sil" fiyat talebini yalnız silen kullanıcının
   görünümünden kaldırır (diğer kullanıcılar etkilenmez); kayıt depoda BÜTÜN kalır
   ve başka cihaz/kullanıcı değişiklikleri ona işlemeye devam eder. Çöp Kutusu bu
   gizleme damgasından türetilir: ayrı bir kopya tutulmaz, bu yüzden geri yükleme
   yapısı gereği eksiksizdir (kopya ile asıl kayıt ayrışamaz, alan seçimi yoktur).
   TRASH_RETENTION_DAYS dolunca kayıt kutudan düşer ve gizleme kalıcı olur; asıl
   kayıt yine silinmez (diğer kullanıcıların verisidir, ömrünü RETENTION_YEARS belirler). */
const TRASH_RETENTION_DAYS = 90;
const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
function trashExpiresAt(deletedAt) {
  const time = Date.parse(deletedAt || '');
  return Number.isFinite(time) ? new Date(time + TRASH_RETENTION_MS).toISOString() : '';
}
// Okunamayan damga süresi dolmuş sayılmaz: bilinmeyen tarih, kaydı geri yüklenemez yapmaz.
function isTrashExpired(deletedAt, at = Date.now()) {
  const time = Date.parse(deletedAt || '');
  return Number.isFinite(time) && at - time > TRASH_RETENTION_MS;
}
function trashEntry(request, deletedAt) {
  const models = new Map();
  for (const item of [...(request.items || []).filter(line => !line.removed), ...(request.models || [])]) {
    if (item.modelKey && !models.has(item.modelKey)) models.set(item.modelKey, item.modelCode || item.modelKey);
  }
  const manufacturers = new Set((request.items || []).filter(line => !line.removed).map(line => line.manufacturer.toLocaleUpperCase('tr-TR')));
  return {
    id: request.id, source: request.source, status: request.status, private: request.private,
    ownerId: request.ownerId, ownerName: request.ownerName,
    createdAt: request.createdAt, updatedAt: request.updatedAt,
    deletedAt, expiresAt: trashExpiresAt(deletedAt),
    modelCount: models.size, manufacturerCount: manufacturers.size,
    modelLabels: [...models.values()].slice(0, 3),
  };
}
function trashForUser(profile, options = {}) {
  const at = Number.isFinite(options.at) ? options.at : Date.now();
  const store = loadStore();
  const hidden = loadVisibility(profile).hidden;
  const canView = typeof options.canView === 'function' ? options.canView : null;
  const entries = store.requests
    .filter(request => hidden[request.id] && !request.archived && !isTrashExpired(hidden[request.id], at)
      && (!canView || canEdit(profile, request) || teamCanView(profile, request) || canView(request)))
    .map(request => trashEntry(request, hidden[request.id]))
    .sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)) || a.id.localeCompare(b.id));
  return { retentionDays: TRASH_RETENTION_DAYS, entries };
}
/* SAHİBİN SİLMESİ = HERKES İÇİN KAPANIŞ (v2026-12-07, ürün sahibi kararı: "Aktiflerde arkadaşlarım
   sadece ben ne görüyorsam onu görmeli; kapanmışlarda geçmişi görebilirler").
   Gizleme kişiseldir; sahip kendi talebini sildiğinde talep diğer kullanıcılarda "Devam Eden" kalıyordu
   (sahipte 1, ekip arkadaşlarında 40 açık talep). Sahip kendi açık talebini sildiğinde talep artık
   kapatılır (setStatus ile aynı nedensel damga; Shared Hub üzerinden yayılır): ekip onu yalnız
   "Kapanmış" altında görür. Başkasının talebini silmek (Moderatör) kişisel gizleme olarak kalır.
   Kapanış damgası görünürlük dosyasına yazılır; geri yükleme yalnız o kapanış hâlâ geçerliyse
   talebi yeniden açar (arada biri yeniden açıp kapattıysa dokunmaz). */
function closeStamp(request, at = now()) {
  const previous = ledger.statusStamp(request), previousMs = Date.parse(previous);
  return Number.isFinite(previousMs) && at <= previous ? new Date(previousMs + 1).toISOString() : at;
}
function applyStatus(request, status, stamp) {
  request.status = status === 'closed' ? 'closed' : 'active';
  request.closedAt = request.status === 'closed' ? stamp : '';
  request.statusUpdatedAt = stamp;
  request.updatedAt = stamp;
  return request;
}
const ownerClosesOnHide = (profile, request) => Boolean(profile && request && !request.archived && request.ownerId === cleanId(profile.id) && request.status !== 'closed');
function hideRequest(profile, id, options = {}) {
  const store = loadStore();
  const request = findRequest(store, id);
  if (!request || request.archived) return null;
  const visibility = loadVisibility(profile);
  if (ownerClosesOnHide(profile, request)) {
    const stamp = closeStamp(request);
    applyStatus(request, 'closed', stamp);
    saveStore(store, options);
    visibility.closedOnHide[request.id] = stamp;
  }
  visibility.hidden[request.id] = now();
  saveVisibility(profile, visibility);
  return request;
}
/* Tek seferlik onarım (8.0.28–8.0.38 arası silinen kayıtlar): sahibin kendi görünümünden sildiği ama
   hâlâ açık olan talepleri kapatır. closedOnHide'a yazılan kayıt bir daha ele alınmaz; böylece
   biri sonradan bilerek yeniden açarsa her açılışta tekrar kapatılmaz. */
function closeOwnerHiddenRequests() {
  if (!fs.existsSync(VISIBILITY_DIR)) return { closed: 0 };
  const store = loadStore();
  const byId = new Map(store.requests.map(request => [request.id, request]));
  const pending = [];
  for (const name of fs.readdirSync(VISIBILITY_DIR)) {
    if (!name.endsWith('.json')) continue;
    const profileId = cleanId(name.slice(0, -5)), visibility = loadVisibility(profileId);
    const ids = Object.keys(visibility.hidden).filter(id => !visibility.closedOnHide[id] && ownerClosesOnHide({ id: profileId }, byId.get(id)));
    if (ids.length) pending.push({ profileId, visibility, ids });
  }
  if (!pending.length) return { closed: 0 };
  let closed = 0;
  for (const entry of pending) {
    entry.stamps = {};
    for (const id of entry.ids) { const request = byId.get(id), stamp = closeStamp(request); applyStatus(request, 'closed', stamp); entry.stamps[id] = stamp; closed++; }
  }
  saveStore(store);
  for (const { profileId, visibility, stamps } of pending) { Object.assign(visibility.closedOnHide, stamps); saveVisibility(profileId, visibility); }
  return { closed };
}
function restoreRequest(profile, id, options = {}) {
  const at = Number.isFinite(options.at) ? options.at : Date.now();
  const store = loadStore();
  const request = findRequest(store, id);
  if (!request || request.archived) return null;
  const visibility = loadVisibility(profile);
  const deletedAt = visibility.hidden[request.id];
  if (!deletedAt) return request;
  if (isTrashExpired(deletedAt, at)) {
    throw Object.assign(new Error(`Bu fiyat talebi ${TRASH_RETENTION_DAYS} günlük Çöp Kutusu süresini doldurdu. / This quotation request is past the ${TRASH_RETENTION_DAYS}-day Trash period.`), { code: 'QUOTATION_TRASH_EXPIRED', statusCode: 410 });
  }
  const closedStamp = visibility.closedOnHide[request.id];
  if (closedStamp && request.ownerId === cleanId(profile && profile.id) && request.status === 'closed' && request.closedAt === closedStamp) {
    applyStatus(request, 'active', closeStamp(request));
    saveStore(store);
  }
  delete visibility.hidden[request.id];
  delete visibility.closedOnHide[request.id];
  saveVisibility(profile, visibility);
  return request;
}
function cleanupExpired(at = Date.now()) {
  const store = loadStore();
  const expired = new Set(store.requests.filter(request => isRetentionExpired(request, at)).map(request => request.id));
  if (!expired.size) return { removed: 0 };
  store.requests = store.requests.filter(request => !expired.has(request.id));
  const stamp = now();
  store.deletedRequests = normalizeDeletedRequests(store.deletedRequests);
  for (const id of expired) store.deletedRequests[id] = stamp;
  saveStore(store);
  if (fs.existsSync(VISIBILITY_DIR)) {
    for (const name of fs.readdirSync(VISIBILITY_DIR)) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(VISIBILITY_DIR, name);
      try {
        const raw = cleanObject(JSON.parse(fs.readFileSync(file, 'utf8')));
        const hidden = cleanObject(raw.hidden), closedOnHide = cleanObject(raw.closedOnHide);
        let changed = false;
        for (const id of expired) for (const map of [hidden, closedOnHide]) if (Object.prototype.hasOwnProperty.call(map, id)) { delete map[id]; changed = true; }
        if (changed) atomicWriteJson(file, { ...raw, hidden, closedOnHide, _updatedAt: now() });
      } catch (_) {}
    }
  }
  return { removed: expired.size };
}

function findRequest(store, id) { return (store.requests || []).find(item => item.id === cleanId(id)) || null; }
/* Koleksiyon izni (sahip -> kullanıcı) fiyat talebine de uygulanır (kullanıcı
   kararı 2026-11-30): sahibin Koleksiyonunda "edit" izni olan kişi o sahibin
   Koleksiyon kaynaklı taleplerini düzenler; "view" izni görüntüler (bkz.
   quotation-visibility.js). Çözümleyiciyi sunucu bağlar; bağlı değilse izin
   genişlemez (yetki vermeyen taraf). */
let collectionAccessResolver = null;
function setCollectionAccessResolver(resolver) { collectionAccessResolver = typeof resolver === 'function' ? resolver : null; }
function collectionLevelFor(profile, request) {
  if (!collectionAccessResolver || request.source !== 'collection' || !request.ownerId) return null;
  try { return collectionAccessResolver(profile, request.ownerId) || null; } catch (_) { return null; }
}
function canEdit(profile, request) {
  if (!profile || !request) return false;
  if (profile.role === 'moderator' || request.ownerId === profile.id || (request.editorIds || []).includes(profile.id)) return true;
  if (request.private) return false;
  if (collectionLevelFor(profile, request) === 'edit') return true;
  const members = loadTeam().members;
  return teamLevelOf(members, profile.id) === 'edit' && Boolean(teamLevelOf(members, request.ownerId));
}
// Ekip görüntüleme: üye (görüntüleme ya da düzenleme), ekipteki bir sahibin kaydını görür.
function teamCanView(profile, request) {
  if (!profile || !request || request.private) return false;
  const members = loadTeam().members;
  return Boolean(teamLevelOf(members, profile.id) && teamLevelOf(members, request.ownerId));
}
function canManageAccess(profile, request) {
  return Boolean(profile && request && (profile.role === 'moderator' || request.ownerId === profile.id));
}
function createRequest(profile, payload,options={}) {
  const store = loadStore();
  const request = normalizeRequest(payload, { ownerId: profile.id, ownerName: profile.displayName });
  request.ownerId = profile.id;
  request.ownerName = clean(profile.displayName || profile.username || profile.id, 240);
  request.editorIds = [];
  request.private = false;
  request.status = 'active';
  request.closedAt = '';
  request.statusUpdatedAt = '';
  request.createdAt = clean(payload && payload.createdAt, 80) || now();
  request.updatedAt = request.createdAt;
  request.accessUpdatedAt = request.createdAt;
  request.metaUpdatedAt = request.createdAt;
  request.sortOrder = Date.now();
  request.round = 1; request.rounds = [];
  // İlk fiyatlar (ör. Koleksiyon'dan elle girilen fiyat) deftere ilk olay olarak yazılır.
  request.items = request.items.map(item => seedLine({ ...item, history: [], rev: 0, updatedAt: '', updatedBy: '' }, profile, request));
  pruneModels(request);
  // İlk ad: sezon + gün; kullanıcı sonra düzeltir. Elle girilen fiyat kaydı sistem kaydıdır, adı sabit etikettir.
  if (!request.name && request.origin !== 'manual-collection') request.name = workspaceEngine.defaultRequestName(request);
  request.nameUpdatedAt = request.name ? request.createdAt : '';
  request.colorUpdatedAt = request.color ? request.createdAt : '';
  store.requests.unshift(request);
  saveStore(store,options);
  return request;
}
function updateRequest(profile, id, payload,options={}) {
  const store = loadStore();
  const current = findRequest(store, id);
  if (!current) return null;
  if (!canEdit(profile, current)) {
    const error = new Error('Bu quotation kaydını düzenleme yetkiniz bulunmuyor.');
    error.statusCode = 403; error.code = 'QUOTATION_EDIT_DENIED'; throw error;
  }
  // v6.51 — Kapalı quotation içeriğinin düzenlenmesini engelleyen kısıtlama
  // kaldırıldı (kullanıcı kararı: "kapalı quotation'lara edit yasağı koyma").
  // Sahiplik/erişim kontrolü (yukarıdaki canEdit) hâlâ geçerli; yalnız statü
  // temelli kilit kaldırıldı.
  const incoming = normalizeRequest({ ...payload, id: current.id }, { ownerId: current.ownerId, ownerName: current.ownerName });
  incoming.ownerId = current.ownerId;
  incoming.ownerName = current.ownerName;
  incoming.source = current.source;
  incoming.origin = current.origin;
  incoming.editorIds = current.editorIds;
  incoming.private = Boolean(current.private);
  incoming.accessUpdatedAt = current.accessUpdatedAt;
  incoming.createdAt = current.createdAt;
  incoming.status = current.status;
  incoming.closedAt = current.closedAt;
  incoming.statusUpdatedAt = current.statusUpdatedAt;
  // Ad ve renk yalnız setLabel ile değişir: tam kayıt kaydı (eski istemci dahil) onları ezmez.
  for (const field of ['name', 'color', 'nameUpdatedAt', 'colorUpdatedAt', 'collectionRemovedModels', 'maxFob', 'maxFobUpdatedAt']) incoming[field] = current[field];
  incoming.updatedAt = now();
  incoming.metaUpdatedAt = incoming.note !== current.note || incoming.capacityConfirmed !== current.capacityConfirmed ? incoming.updatedAt : current.metaUpdatedAt;
  incoming.sortOrder = Number.isFinite(Number(payload && payload.sortOrder)) ? Number(payload.sortOrder) : current.sortOrder;
  incoming.round = current.round || 1;
  incoming.rounds = current.rounds || [];
  incoming.items = keepConcurrentLines(current, reconcileLines(current, incoming.items, rawItems(payload), profile));
  incoming.manufacturers = keepUsedManufacturers(current, incoming);
  // models alanını tanımayan eski istemcinin tam kaydı bekleyen modelleri silmez.
  if (!Array.isArray(payload && payload.models)) incoming.models = normalizeModels(current.models);
  pruneModels(incoming);
  const index = store.requests.findIndex(item => item.id === current.id);
  store.requests[index] = incoming;
  saveStore(store,options);
  return incoming;
}
/* ESKİ GÖRÜNÜMLÜ TAM KAYIT SATIR SİLMEZ. İstemcide satır silen akış yoktur
   (drop bir işarettir; birleştirme kendi yolundan geçer). Kayıtta olmayan
   mevcut satır, gönderenin henüz görmediği başka bir kullanıcının eşzamanlı
   eklemesidir: fiyatı, onayı ve defteriyle korunur. Gönderenin aynı model ×
   üretici hücresi için açtığı durumsuz yeni satır fazlalıktır ve atlanır. */
const qCellKey = item => `${clean(item && item.modelKey, 300)}\u0000${clean(item && item.manufacturer, 240).toLocaleUpperCase('tr-TR').replace(/\s+/g, ' ')}`;
function keepConcurrentLines(current, items) {
  const sent = new Set(items.map(item => item.id));
  const kept = (current.items || []).filter(item => !sent.has(item.id));
  if (!kept.length) return items;
  const before = new Set((current.items || []).map(item => item.id));
  // Silinmiş satır hücreyi "dolu" tutmaz: aynı model × üretici yeniden eklendiğinde yeni satır düşmez.
  const occupied = new Set(kept.filter(item => !item.removed).map(qCellKey));
  const fresh = items.filter(item => before.has(item.id) || !occupied.has(qCellKey(item)) || item.price || item.approved || item.dropped || (item.history || []).length || (item.options || []).length || item.priceLabel || item.priceNote);
  return [...fresh, ...kept];
}
// Kayıtta olmayan üretici, korunan bir satır onu hâlâ kullanıyorsa listede kalır (yeniden adlandırılan eski ad geri gelmez).
function keepUsedManufacturers(current, incoming) {
  const key = name => clean(name, 240).toLocaleUpperCase('tr-TR').replace(/\s+/g, ' ');
  const listed = new Set(incoming.manufacturers.map(item => key(item.name)));
  const missing = (current.manufacturers || []).filter(item => { const k = key(item.name); return k && !listed.has(k); });
  if (!missing.length) return incoming.manufacturers;
  // Silinmiş satır bir üreticiyi "kullanmaz": yeniden adlandırılan/çıkarılan üretici, yalnız silinmiş satırlarda kaldı diye hayalet sütun olarak geri gelmez.
  const used = new Set([...new Set(incoming.items.filter(item => !item.removed).map(item => item.manufacturer))].map(key));
  const kept = missing.filter(item => { const k = key(item.name); if (listed.has(k) || !used.has(k)) return false; listed.add(k); return true; });
  return kept.length ? [...incoming.manufacturers, ...kept] : incoming.manufacturers;
}
function rawItems(payload) {
  const map = new Map();
  for (const raw of Array.isArray(payload && payload.items) ? payload.items : []) {
    const id = cleanId(raw && raw.id);
    if (id) map.set(id, raw);
  }
  return map;
}
// Yeni bir satırın ilk durumu deftere yazılır (fiyat ve/veya onay).
function seedLine(line, profile, request) {
  line = { ...line, removed: false };
  const empty = { price: '', approved: false, dropped: false, history: [], rev: 0 };
  const result = ledger.applyLineChange(empty, { price: line.price, dropped: line.dropped, approved: line.approved }, profile, { round: request.round || 1, source: 'manual' });
  return result.changed ? { ...line, price: result.line.price, approved: result.line.approved, dropped: result.line.dropped, history: result.line.history, rev: result.line.rev, updatedAt: result.line.updatedAt, updatedBy: result.line.updatedBy } : { ...line, history: [], rev: 0 };
}
function sameLineOptions(a, b) {
  if ((a.priceLabel || '') !== (b.priceLabel || '') || (a.priceNote || '') !== (b.priceNote || '')) return false;
  const x = a.options || [], y = b.options || [];
  return x.length === y.length && (!x.length || JSON.stringify(x) === JSON.stringify(y));
}
// Alternatif fiyat alanlarını tanımayan eski bir istemcinin tam kaydı mevcut alternatifleri silmez.
function keepLineOptions(item, prev, raw) {
  if (raw && Object.prototype.hasOwnProperty.call(raw, 'options')) return item;
  return { ...item, priceLabel: prev.priceLabel || '', priceNote: prev.priceNote || '', options: prev.options || [] };
}
/* Tam talep (PUT) kaydında satır durumu sunucu defteriyle uzlaştırılır:
   · İstemcinin gönderdiği history yok sayılır; mevcut defter korunur.
   · İstemci satırın daha eski bir revizyonuna dayanıyorsa (rev < mevcut) o
     satırın fiyat/onay/drop alanları EZİLMEZ: başka bir kullanıcının girdiği
     fiyat, not/kapasite gibi ilgisiz bir kayıtla kaybolmaz (ana fiyat etiketi
     ve alternatifler de).
   · rev göndermeyen eski istemci eski davranışla yazar; değişiklik yine
     deftere olay olarak eklenir. */
function reconcileLines(current, items, raws, profile) {
  const before = new Map((current.items || []).map(item => [item.id, item]));
  return (items || []).map(entry => {
    const prev = before.get(entry.id);
    if (!prev) return seedLine(entry, profile, current);
    const raw = raws.get(entry.id);
    const item = keepLineOptions(entry, prev, raw);
    const baseRev = raw && raw.rev != null && raw.rev !== '' && Number.isFinite(Number(raw.rev)) ? Number(raw.rev) : null;
    // Silme işaretini tam kayıt değiştiremez (yalnız setLinesRemoved): alanı bilmeyen eski sürüm istemcinin
    // kaydı silinmiş satırı geri getirmez, yeni istemci zaten silinmiş satırı göndermez.
    const keep = { history: prev.history, rev: prev.rev, updatedAt: prev.updatedAt, updatedBy: prev.updatedBy, removed: Boolean(prev.removed) };
    // Ana fiyat ile alternatifler yer değiştirebildiği için eski revizyon fiyatla birlikte bunları da ezemez.
    if (baseRev != null && baseRev < (prev.rev || 0)) return { ...item, price: prev.price, approved: prev.approved, dropped: prev.dropped, priceLabel: prev.priceLabel || '', priceNote: prev.priceNote || '', options: prev.options || [], ...keep };
    const result = ledger.applyLineChange(prev, { price: item.price, dropped: item.dropped, approved: item.approved }, profile, { round: current.round || 1, source: 'manual' });
    // Alternatif fiyat / ana fiyat etiketi değişikliği de satır revizyonunu ilerletir (defter olayı yazmaz):
    // bunları görmemiş eski revizyonlu bir tam kayıt yukarıdaki kuralla onları ezemez.
    if (!result.changed && !sameLineOptions(item, prev)) return { ...item, price: prev.price, approved: prev.approved, dropped: prev.dropped, ...keep, rev: (prev.rev || 0) + 1 };
    if (!result.changed) return { ...item, price: prev.price, approved: prev.approved, dropped: prev.dropped, ...keep };
    return { ...item, price: result.line.price, approved: result.line.approved, dropped: result.line.dropped, history: result.line.history, rev: result.line.rev, updatedAt: result.line.updatedAt, updatedBy: result.line.updatedBy, removed: Boolean(prev.removed) };
  });
}
function editDenied(message) {
  return Object.assign(new Error(message), { statusCode: 403, code: 'QUOTATION_EDIT_DENIED' });
}
/* TEK SATIR OLAYI (PATCH /api/quotations/:id/lines/:lineId).
   Fiyat girişi, onay ve drop artık bütün talebi yeniden göndermez; yalnız bu
   satırın değişikliği deftere bir olay olarak yazılır. Onay, aynı sahibin aynı
   modeldeki diğer onaylarını kaldırır (model başına tek onay) ve o satırlara
   da "exclusive" kaynaklı unapprove olayı eklenir.
   baseRev farklıysa yazma yine yapılır (önceki değer defterde kalır) ve yanıt
   conflict:true döner; istemci kullanıcıya bilgi verir. */
function patchLine(profile, id, lineId, patch = {}, options = {}) {
  const store = options.batchStore || loadStore();
  const request = findRequest(store, id);
  if (!request) return null;
  const index = request.items.findIndex(item => item.id === cleanId(lineId));
  if (index < 0) return null;
  if (!canEdit(profile, request)) throw editDenied('Bu quotation kaydını düzenleme yetkiniz bulunmuyor.');
  const line = request.items[index];
  const changes = {};
  for (const key of ['price', 'approved', 'dropped']) if (Object.prototype.hasOwnProperty.call(patch, key)) changes[key] = patch[key];
  if (changes.approved === true && ledger.priceNumber(Object.prototype.hasOwnProperty.call(changes, 'price') ? changes.price : line.price) == null) {
    throw Object.assign(new Error('Onay için geçerli bir teklif fiyatı gerekir.'), { code: 'QUOTATION_PRICE_REQUIRED', statusCode: 422 });
  }
  const baseRev = patch.baseRev != null && patch.baseRev !== '' && Number.isFinite(Number(patch.baseRev)) ? Number(patch.baseRev) : null;
  const conflict = baseRev != null && baseRev !== (line.rev || 0);
  const source = ['manual', 'matrix', 'paste', 'import', 'bulk', 'ai', 'collection', 'undo'].includes(patch.source) ? patch.source : 'manual';
  const at = now();
  const result = ledger.applyLineChange(line, changes, profile, { round: request.round || 1, source, at });
  const affected = new Map();
  if (result.changed) {
    request.items[index] = { ...line, ...result.line };
    affected.set(request.id, request);
  }
  if (result.line.approved && !line.approved) {
    // Model başına tek onay YALNIZ AYNI KAYIT İÇİNDE (v2026-12-02): eski fiyat talebi kayıtları geçmiştir ve aynen
    // kalır; Koleksiyon'daki güncel onay en yeni kayıttan gelir (istemci qIsCurrentLine).
    for (const other of store.requests) {
      if (other.id !== request.id || other.archived || !canEdit(profile, other)) continue;
      if (options.visibleRequestIds && !options.visibleRequestIds.includes(other.id)) continue;
      other.items = other.items.map(item => {
        if (item.id === line.id && other.id === request.id) return item;
        if (item.modelKey !== line.modelKey || !item.approved) return item;
        const off = ledger.applyLineChange(item, { approved: false }, profile, { round: other.round || 1, source: 'exclusive', at });
        if (off.changed) affected.set(other.id, other);
        return off.changed ? { ...item, ...off.line } : item;
      });
    }
  }
  if (!affected.size) return { request, affected: [], changed: false, conflict, line: request.items[index] };
  for (const changed of affected.values()) changed.updatedAt = at;
  if(!options.batchStore)saveStore(store, options);
  return { request, affected: [...affected.values()].filter(item => item.id !== request.id), changed: true, conflict, line: request.items[index] };
}
// Supplier imports are stricter than a single live edit: the entire preview
// must still match. Every price uses the same native ledger above, saved once.
function patchLines(profile,id,changes,options={}){
  const store=loadStore(),request=findRequest(store,id);
  if(!request)return null;
  if(!canEdit(profile,request))throw editDenied('Bu quotation kaydını düzenleme yetkiniz bulunmuyor.');
  const invalid=()=>Object.assign(new Error('Toplu fiyat girdisi geçersiz. / Invalid bulk price input.'),{code:'QUOTATION_BATCH_INVALID',statusCode:400});
  if(!Array.isArray(changes)||!changes.length||changes.length>MAX_ITEMS)throw invalid();
  const seen=new Set();
  for(const change of changes){
    const line=request.items.find(item=>item.id===change?.lineId);
    if(!line||seen.has(line.id)||!Number.isSafeInteger(change.baseRev)||change.baseRev<0||typeof change.price!=='string'||change.price.length>120||(change.price.trim()&&ledger.priceNumber(change.price)==null))throw invalid();
    seen.add(line.id);
    if(change.baseRev!==(line.rev||0))throw Object.assign(new Error('Fiyat önizlemesi değişti. / Price preview changed.'),{code:'QUOTATION_BATCH_STALE',statusCode:409});
    if(!change.identity||['modelKey','rowId','manufacturer','plmId','modelCode','orderCode'].some(key=>change.identity[key]!==line[key]))throw Object.assign(new Error('Fiyat satırı eşleşmesi değişti. / Price line identity changed.'),{code:'QUOTATION_BATCH_STALE',statusCode:409});
  }
  options.assertAuthority?.();
  const results=changes.map(change=>patchLine(profile,id,change.lineId,{price:change.price,baseRev:change.baseRev,source:options.source==='undo'?'undo':'import'},{...options,batchStore:store}));
  const changed=results.some(result=>result.changed);
  const saved=changed?saveStore(store,options):store;
  return {ok:true,request,affected:[],changed,revision:saved._revision,outcomes:changes.map(change=>({key:change.lineId,status:'accepted'}))};
}
/* MODEL SİLME / GERİ ALMA (POST /api/quotations/:id/lines/removed). Modelin satırları silinmez;
   defter olayıyla `removed` durumuna geçer (drop gibi): cihazlar ve Shared Hub kopyaları arasında
   yakınsar, fiyat ve geçmiş korunur, geri alınabilir. İstemci silinmiş satırları göstermez.
   Geri alınan onaylı satır, bu arada aynı modelde onaylanmış etkin bir satır varsa onaysız döner
   (model başına tek onay). Tek kayıtla yazılır. */
function setLinesRemoved(profile, id, lineIds, removed, options = {}) {
  const store = options.batchStore || loadStore(), request = findRequest(store, id);
  if (!request) return null;
  if (!canEdit(profile, request)) throw editDenied('Bu quotation kaydını düzenleme yetkiniz bulunmuyor.');
  const invalid = () => Object.assign(new Error('Silinecek satır listesi geçersiz. / Invalid line list.'), { code: 'QUOTATION_REMOVE_INVALID', statusCode: 400 });
  const ids = [...new Set((Array.isArray(lineIds) ? lineIds : []).map(cleanId).filter(Boolean))];
  if (!ids.length || ids.length > MAX_ITEMS) throw invalid();
  const targets = new Set(ids);
  if (ids.some(lineId => !request.items.some(item => item.id === lineId))) throw invalid();
  options.assertAuthority?.();
  const at = now(), flag = Boolean(removed), skipped = [];
  const cellKey = item => `${item.modelKey}\u0000${clean(item.manufacturer, 240).toLocaleUpperCase('tr-TR')}`;
  // Geri almada: model bu arada aynı üreticiyle yeniden eklendiyse hücre doludur → eski satır silinmiş kalır
  // (hücrede iki etkin satır olmaz). Model başına tek onay: aynı sahip + kaynakta (bu ya da diğer talepler)
  // etkin onaylı satır varsa geri gelen satır onaysız döner (patchLine'daki kuralla aynı kapsam).
  const occupied = new Set(request.items.filter(item => !targets.has(item.id) && !item.removed).map(cellKey));
  const approvedModels = new Set();
  if (!flag) for (const other of store.requests) {
    if (other.id !== request.id || other.archived) continue;
    for (const item of other.items || []) if (!item.removed && item.approved && !(other.id === request.id && targets.has(item.id))) approvedModels.add(item.modelKey);
  }
  let changed = false;
  request.items = request.items.map(item => {
    if (!targets.has(item.id)) return item;
    if (!flag && item.removed && occupied.has(cellKey(item))) { skipped.push(item.id); return item; }
    const patch = { removed: flag };
    if (!flag && item.approved && approvedModels.has(item.modelKey)) patch.approved = false;
    const result = ledger.applyLineChange(item, patch, profile, { round: request.round || 1, source: ['undo', 'collection'].includes(options.source) ? options.source : 'manual', at });
    if (!result.changed) return item;
    changed = true;
    return { ...item, ...result.line };
  });
  // Geri gelen satırın üreticisi listede yoksa (ör. bu arada listeden çıkmışsa) sütunu yeniden açılır.
  if (!flag && changed) {
    const listed = new Set((request.manufacturers || []).map(item => clean(item.name, 240).toLocaleUpperCase('tr-TR')));
    for (const item of request.items) if (targets.has(item.id) && !item.removed) { const name = clean(item.manufacturer, 240), k = name.toLocaleUpperCase('tr-TR'); if (name && !listed.has(k)) { listed.add(k); request.manufacturers = [...(request.manufacturers || []), normalizeManufacturer({ name, email: item.manufacturerEmail || '' })]; } }
  }
  if (!changed) return { request, changed: false, skipped };
  request.updatedAt = at;
  if (!options.batchStore) saveStore(store, options);
  return { request, changed: true, skipped };
}
/* KOLEKSİYON SİLME ↔ FİYAT MASASI (v2026-12-07, ürün sahibi kararı: "Koleksiyonda sildiğim model Fiyat
   Masası'nda da silinsin; çöp kutusundan geri taşıdığımda orada da geri gelsin").
   Koleksiyon satırı silinince o satıra bağlı teklif satırları defter olayıyla `removed` olur (kaynak:
   'collection'); üreticisiz bekleyen model collectionRemovedModels'e alınır. Geri yüklemede YALNIZ son
   silme olayı 'collection' olan satırlar geri gelir: Fiyat Masası'nda elle silinen satır Koleksiyon
   geri yüklemesiyle dirilmez. Eşleme: satırın rowId'si (talep sahibinin Koleksiyonu; çelişen PLM+model
   bağı kullanılmaz); rowId taşımayan eski satırda sipariş kodu / PLM+model (pricing-workspace-engine).
   Aynı modelin kopya satırı silinirse, diğer kopyaya rowId ile bağlı teklif etkilenmez. */
const identityPart = value => clean(value, 300).toLocaleUpperCase('tr-TR').replace(/\s+/g, '');
function rowContradicts(row, item) {
  const rowPlm = identityPart(row.plmId || row['PLM ID']), linePlm = identityPart(item.plmId);
  const rowModel = identityPart(row.modelKod || row.modelCode || row['Model Name']), lineModel = identityPart(item.modelCode);
  return Boolean(rowPlm && linePlm && rowPlm !== linePlm && rowModel && lineModel && rowModel !== lineModel);
}
function collectionRowMatcher(rows) {
  const byId = new Map();
  for (const row of rows) { const id = Number(row.id); if (row.id != null && row.id !== '' && Number.isFinite(id)) byId.set(id, row); }
  return item => {
    if (!item) return false;
    if (item.rowId != null && item.rowId !== '' && Number.isFinite(Number(item.rowId))) {
      const row = byId.get(Number(item.rowId));
      return Boolean(row) && !rowContradicts(row, item);
    }
    return rows.some(row => workspaceEngine.lineMatchesRow({ ...item, rowId: undefined }, row));
  };
}
function lastRemovalSource(item) {
  const history = Array.isArray(item && item.history) ? item.history : [];
  for (let at = history.length - 1; at >= 0; at--) {
    const event = history[at];
    if (event && (event.type === 'remove' || event.type === 'restore')) return event.type === 'remove' ? clean(event.source, 20) : '';
  }
  return '';
}
const MAX_COLLECTION_ROWS = 5000;
function setCollectionRowsRemoved(profile, groups, removed, options = {}) {
  const invalid = () => Object.assign(new Error('Koleksiyon satır listesi geçersiz. / Invalid Collection row list.'), { code: 'QUOTATION_COLLECTION_ROWS_INVALID', statusCode: 400 });
  const list = (Array.isArray(groups) ? groups : []).map(group => ({
    ownerId: cleanId(group && group.ownerId), anyOwner: Boolean(group && group.anyOwner),
    rows: (Array.isArray(group && group.rows) ? group.rows : []).filter(row => row && typeof row === 'object'),
  })).filter(group => (group.ownerId || group.anyOwner) && group.rows.length);
  const total = list.reduce((sum, group) => sum + group.rows.length, 0);
  if (!list.length || total > MAX_COLLECTION_ROWS) throw invalid();
  options.assertAuthority?.();
  const flag = Boolean(removed), store = loadStore(), changed = new Map();
  let lines = 0, models = 0, denied = 0, skipped = 0;
  for (const group of list) {
    const matches = collectionRowMatcher(group.rows);
    for (const request of store.requests) {
      if (request.archived || request.source !== 'collection' || (!group.anyOwner && request.ownerId !== group.ownerId)) continue;
      const lineIds = request.items.filter(item => (flag ? !item.removed : item.removed && lastRemovalSource(item) === 'collection') && matches(item)).map(item => item.id);
      const pending = flag ? (request.models || []).filter(matches) : (request.collectionRemovedModels || []).filter(matches);
      if (!lineIds.length && !pending.length) continue;
      if (!canEdit(profile, request)) { denied++; continue; }
      if (lineIds.length) {
        const result = setLinesRemoved(profile, request.id, lineIds, flag, { batchStore: store, source: 'collection' });
        if (result && result.changed) { lines += lineIds.length - result.skipped.length; skipped += result.skipped.length; changed.set(request.id, request); }
      }
      if (pending.length) {
        const keys = new Set(pending.map(model => model.modelKey));
        if (flag) {
          request.models = (request.models || []).filter(model => !keys.has(model.modelKey));
          const kept = (request.collectionRemovedModels || []).filter(model => !keys.has(model.modelKey));
          request.collectionRemovedModels = [...kept, ...pending];
        } else {
          // Model bu arada yeniden eklendiyse (satır ya da bekleyen model) ikinci kopya açılmaz.
          const live = new Set([...request.items.filter(item => !item.removed).map(item => item.modelKey), ...(request.models || []).map(model => model.modelKey)]);
          request.collectionRemovedModels = (request.collectionRemovedModels || []).filter(model => !keys.has(model.modelKey));
          request.models = [...(request.models || []), ...pending.filter(model => !live.has(model.modelKey))];
        }
        models += pending.length;
        request.updatedAt = now();
        changed.set(request.id, request);
      }
    }
  }
  if (changed.size) saveStore(store, options);
  return { changed: changed.size, requests: [...changed.values()], lines, models, denied, skipped };
}
/* Yeni pazarlık turu: sonraki teklif olayları bu tur numarasını taşır. */
function startRound(profile, id, note = '', options = {}) {
  const store = loadStore();
  const request = findRequest(store, id);
  if (!request) return null;
  if (!canEdit(profile, request)) throw editDenied('Bu quotation kaydını düzenleme yetkiniz bulunmuyor.');
  const at = now(), next = (request.round || 1) + 1;
  request.round = next;
  request.rounds = ledger.normalizeRounds([...(request.rounds || []), { n: next, at, by: profile.id, byName: profile.displayName || profile.username || profile.id, note: clean(note, 1000) }]);
  request.updatedAt = at;
  saveStore(store, options);
  return request;
}
function setStatus(profile, id, status,options={}) {
  const store = loadStore();
  const request = findRequest(store, id);
  if (!request) return null;
  if (!canEdit(profile, request)) {
    const error = new Error('Bu quotation kaydının durumunu değiştirme yetkiniz bulunmuyor.');
    error.statusCode = 403; error.code = 'QUOTATION_EDIT_DENIED'; throw error;
  }
  // Nedensel damga: bu cihazın saati geride olsa da değişiklik, gördüğü son durumdan sonra sayılır.
  applyStatus(request, status, closeStamp(request));
  // metaUpdatedAt (not/kapasite) ilerletilmez: eski kopyada kapatmak/açmak, başka cihazda o arada yazılmış notu ezmesin.
  saveStore(store,options);
  return request;
}
/* Ad / renk değişikliği: satırlara dokunmayan dar yazım. Her alan kendi nedensel damgasını ilerletir
   (bkz. quotation-ledger REQUEST_FIELD_GROUPS); boş ad kaydı varsayılan (sezon + gün) gösterime döndürür. */
function setLabel(profile, id, patch = {}, options = {}) {
  const store = loadStore();
  const request = findRequest(store, id);
  if (!request) return null;
  if (!canEdit(profile, request)) {
    throw Object.assign(new Error('Bu fiyat talebini düzenleme yetkiniz bulunmuyor. / You do not have permission to edit this quotation request.'), { statusCode: 403, code: 'QUOTATION_EDIT_DENIED' });
  }
  const src = cleanObject(patch), at = now();
  const causal = previous => { const ms = Date.parse(previous || ''); return Number.isFinite(ms) && at <= previous ? new Date(ms + 1).toISOString() : at; };
  let changed = false;
  if (Object.prototype.hasOwnProperty.call(src, 'name')) {
    const name = workspaceEngine.requestName(src.name);
    if (name !== request.name) { request.name = name; request.nameUpdatedAt = causal(request.nameUpdatedAt); changed = true; }
  }
  if (Object.prototype.hasOwnProperty.call(src, 'color')) {
    const color = workspaceEngine.requestColor(src.color);
    if (clean(src.color, 40) && !color) throw Object.assign(new Error('Geçersiz renk. / Invalid color.'), { statusCode: 400, code: 'QUOTATION_COLOR_INVALID' });
    if (color !== request.color) { request.color = color; request.colorUpdatedAt = causal(request.colorUpdatedAt); changed = true; }
  }
  if (!changed) return request;
  request.updatedAt = [request.updatedAt, request.nameUpdatedAt, request.colorUpdatedAt].reduce((a, b) => (String(b || '') > String(a || '') ? b : a), at);
  saveStore(store, options);
  return request;
}
/* Azami FOB planı (hedef PSF / markup + varsayımlar): satırlara dokunmayan dar yazım.
   Yama motorda uygulanır (BLMaxFobEngine.applyPatch); damga nedenseldir (setLabel ile aynı). */
function setMaxFob(profile, id, patch = {}, options = {}) {
  const store = loadStore();
  const request = findRequest(store, id);
  if (!request) return null;
  if (!canEdit(profile, request)) {
    throw Object.assign(new Error('Bu fiyat talebini düzenleme yetkiniz bulunmuyor. / You do not have permission to edit this quotation request.'), { statusCode: 403, code: 'QUOTATION_EDIT_DENIED' });
  }
  const next = maxFobEngine.applyPatch(request.maxFob, cleanObject(patch));
  if (request.maxFob && JSON.stringify(next) === JSON.stringify(request.maxFob)) return request;
  const at = now(), previous = request.maxFobUpdatedAt, ms = Date.parse(previous || '');
  request.maxFob = next;
  request.maxFobUpdatedAt = Number.isFinite(ms) && at <= previous ? new Date(ms + 1).toISOString() : at;
  if (String(request.maxFobUpdatedAt) > String(request.updatedAt || '')) request.updatedAt = request.maxFobUpdatedAt;
  saveStore(store, options);
  return request;
}
function setEditors(profile, id, editorIds, validUserIds) {
  const store = loadStore();
  const request = findRequest(store, id);
  if (!request) return null;
  if (!canManageAccess(profile, request)) {
    const error = new Error('Bu quotation kaydının düzenleme yetkilerini değiştiremezsiniz.');
    error.statusCode = 403; error.code = 'QUOTATION_ACCESS_DENIED'; throw error;
  }
  const valid = new Set(validUserIds || []);
  request.editorIds = uniqueIds(editorIds).filter(userId => userId !== request.ownerId && valid.has(userId));
  request.updatedAt = now();
  request.accessUpdatedAt = request.updatedAt;
  saveStore(store);
  return request;
}
/* Gizlilik yalnız kayıt sahibi (ya da Moderatör) tarafından değiştirilir. */
function setPrivate(profile, id, value) {
  const store = loadStore();
  const request = findRequest(store, id);
  if (!request || request.archived) return null;
  if (!canManageAccess(profile, request)) {
    const error = new Error('Bu quotation kaydının gizliliğini yalnız kayıt sahibi değiştirebilir. / Only the owner can change this quotation\'s privacy.');
    error.statusCode = 403; error.code = 'QUOTATION_ACCESS_DENIED'; throw error;
  }
  request.private = value === true;
  request.updatedAt = now();
  request.accessUpdatedAt = request.updatedAt;
  saveStore(store);
  return request;
}
function deleteRequest(profile, id) { return hideRequest(profile, id); }
function mergeRequests(profile, sourceId, targetId) {
  const store = loadStore();
  const source = findRequest(store, sourceId);
  const target = findRequest(store, targetId);
  if (!source || !target) return null;
  if (source.id === target.id || source.source !== target.source) {
    const error = new Error('Yalnız aynı ekrandaki iki farklı quotation kaydı birleştirilebilir.');
    error.statusCode = 400; error.code = 'QUOTATION_MERGE_INVALID'; throw error;
  }
  if (!canManageAccess(profile, source) || !canManageAccess(profile, target)) {
    const error = new Error('Quotation birleştirme işlemi için iki kaydın da sahibi olmanız gerekir.');
    error.statusCode = 403; error.code = 'QUOTATION_MERGE_DENIED'; throw error;
  }
  // v6.47 — Kapalı kayıtları birleştirme yasağı KALDIRILDI (kullanıcı kararı:
  // "kapalı kayıt hem kaynak hem hedef olabilsin, tam serbest"). Kapalı bir
  // kayıt artık hem kaynak (silinir) hem hedef (korunur, içeriği zenginleşir)
  // olabilir. Hedef kapalıysa birleşme sonrası da KAPALI kalır — birleştirme
  // statüyü değiştirmez, yalnız iki kaydın içeriğini tek kayıtta toplar.

  // Bırakma hedefi ana kayıttır. Aynı model + üretici satırı iki kayıtta da
  // varsa hedefteki dolu değerler korunur; yalnız hedefte boş olan alanlar
  // kaynak satırdan tamamlanır. Böylece fiyat/onay kaybı veya çift satır oluşmaz.
  const manufacturers = new Map();
  [...target.manufacturers, ...source.manufacturers].forEach(item => {
    const normalized = normalizeManufacturer(item); if (!normalized.name) return;
    const key = normalized.name.toLocaleUpperCase('tr-TR');
    const current = manufacturers.get(key);
    manufacturers.set(key, current ? { ...current, email: current.email || normalized.email } : normalized);
  });
  const items = new Map(), mergeAt = now();
  const itemKey = item => `${clean(item.modelKey, 300).toLocaleUpperCase('tr-TR')}\u0000${clean(item.manufacturer, 240).toLocaleUpperCase('tr-TR')}`;
  [...target.items, ...source.items].forEach(raw => {
    const item = normalizeItem(raw), key = itemKey(item), current = items.get(key);
    if (!current) { items.set(key, item); return; }
    // Silinmiş satır (removed) etkin satırla birleşmez: etkin satırın fiyatı/onayı silinmiş satıra gömülmez,
    // silinmiş satırın onayı/fiyatı etkin satıra taşınmaz. Silinmiş satır geçmişi için ayrı anahtarla kalır.
    if (item.removed && !current.removed) { items.set(`${key}\u0000removed:${item.id}`, item); return; }
    if (current.removed && !item.removed) { items.set(`${key}\u0000removed:${current.id}`, current); items.set(key, item); return; }
    const merged = { ...current };
    for (const field of ['orderCode','plmId','modelCode','license','category','colour','fabric','season','picture','inStoreMonth','targetPrice','manufacturerEmail','price']) {
      if (!clean(merged[field], field === 'picture' ? 5000000 : 1000) && clean(item[field], field === 'picture' ? 5000000 : 1000)) merged[field] = item[field];
    }
    if (merged.rowId == null && item.rowId != null) merged.rowId = item.rowId;
    if (merged.quantity == null && item.quantity != null) merged.quantity = item.quantity;
    if (!clean(current.price, 120) && clean(item.price, 120)) { merged.priceLabel = item.priceLabel; merged.priceNote = item.priceNote; }
    if (!(merged.options || []).length && (item.options || []).length) merged.options = item.options;
    merged.approved = Boolean(merged.approved || item.approved);
    merged.dropped = Boolean(merged.dropped && item.dropped);
    merged.history = ledger.unionHistory(current.history, item.history);
    merged.rev = Math.max(current.rev || 0, item.rev || 0);
    // Birleştirmenin seçimi (hedefteki dolu değer, onaylardan biri) defterde bir 'merge' olayıyla durur:
    // satır durumu cihazlar arasında defterden türetildiği için (quotation-ledger mergeLinePair) olaysız
    // seçim, başka cihazdaki kopyayla birleşince kaynağın daha geç teklifine dönebilirdi.
    const derived = ledger.applyEventState({ ...merged }, ledger.realHistory(merged.history));
    const choice = ledger.applyLineChange({ ...merged, price: derived.price, approved: derived.approved, dropped: derived.dropped }, { price: merged.price, approved: merged.approved, dropped: merged.dropped }, profile, { round: Math.max(target.round || 1, source.round || 1), source: 'merge', at: mergeAt });
    items.set(key, choice.changed ? { ...merged, ...choice.line } : merged);
  });
  const notes = [clean(target.note, 10000), clean(source.note, 10000)].filter(Boolean);
  target.note = [...new Set(notes)].join('\n\n').slice(0, 10000);
  target.capacityConfirmed = Boolean(target.capacityConfirmed || source.capacityConfirmed);
  target.metaUpdatedAt = now();
  // Gizli kaynağın içeriği birleşmeyle başkalarına açılmaz.
  if (source.private && !target.private) { target.private = true; target.accessUpdatedAt = now(); }
  target.manufacturers = [...manufacturers.values()];
  target.items = [...items.values()];
  target.models = normalizeModels([...(target.models || []), ...(source.models || [])]);
  pruneModels(target);
  target.round = Math.max(target.round || 1, source.round || 1);
  target.rounds = ledger.normalizeRounds([...(target.rounds || []), ...(source.rounds || [])]);
  target.updatedAt = now();
  source.archived = true;
  source.archiveReason = 'merged';
  source.mergedIntoId = target.id;
  source.mergedAt = now();
  source.updatedAt = source.mergedAt;
  const sourceIndex = store.requests.findIndex(item => item.id === source.id);
  if (sourceIndex >= 0) store.requests[sourceIndex] = normalizeRequest(source);
  const targetIndex = store.requests.findIndex(item => item.id === target.id);
  store.requests[targetIndex] = normalizeRequest(target);
  saveStore(store);
  return { request: store.requests[targetIndex], removedId: source.id };
}
function importLegacy(profile, requests) {
  const store = loadStore();
  const existing = new Set(store.requests.map(item => item.id));
  let imported = 0;
  for (const raw of (Array.isArray(requests) ? requests : []).slice(0, MAX_IMPORT_REQUESTS)) {
    const request = normalizeRequest(raw, { ownerId: profile.id, ownerName: profile.displayName });
    if (existing.has(request.id)) continue;
    request.ownerId = profile.id;
    request.ownerName = clean(profile.displayName || profile.username || profile.id, 240);
    request.editorIds = [];
    request.status = raw && raw.status === 'closed' ? 'closed' : 'active';
    request.closedAt = request.status === 'closed' ? (clean(raw.closedAt, 80) || now()) : '';
    // İstemcinin getirdiği durum damgası kabul edilmez (kapanışı kalıcı kilitleyebilirdi).
    request.statusUpdatedAt = '';
    // Defter sunucu tarafından yazılır: istemcinin getirdiği geçmiş/tur kabul edilmez.
    // Eski kayıt defterle gelmez; okuyan taraf talep tarihinde "legacy" teklif türetir.
    request.round = 1; request.rounds = [];
    request.items = request.items.map(item => ({ ...item, history: [], rev: 0, updatedAt: '', updatedBy: '' }));
    store.requests.push(request); existing.add(request.id); imported += 1;
  }
  if (imported) saveStore(store);
  return { imported, requests: requestsForUser(profile).requests };
}

function approveLine(profile,id,lineId,approved,options={}){
 const store=loadStore(),request=findRequest(store,id),line=request?.items.find(item=>item.id===lineId);if(!request||!line)return null;if(!canEdit(profile,request))throw Object.assign(new Error('Quotation denied.'),{code:'QUOTATION_EDIT_DENIED',statusCode:403});
 const engine=require('../../public/pricing-workspace-engine');if(approved&&!engine.price(line.price))throw Object.assign(new Error('A valid price is required.'),{code:'QUOTATION_PRICE_REQUIRED',statusCode:422});const before=new Map(store.requests.map(r=>[r.id,new Map(r.items.map(item=>[item.id,!!item.approved]))]));const affected=engine.approveQuotationLine(store.requests.filter(r=>!options.visibleRequestIds||options.visibleRequestIds.includes(r.id)),request,line,approved,other=>canEdit(profile,other));const at=now();
 // Defter: onay değişen her satıra olay eklenir (LCW AI / Office yolu da aynı kaydı bırakır).
 affected.forEach(item=>{item.updatedAt=at;item.items=item.items.map(entry=>{const was=before.get(item.id)?.get(entry.id);if(was===undefined||was===!!entry.approved)return entry;const result=ledger.applyLineChange({...entry,approved:was},{approved:!!entry.approved},profile,{round:item.round||1,source:entry.id===line.id?'ai':'exclusive',at});return result.changed?{...entry,...result.line}:entry;});});saveStore(store,options);return {request,affectedIds:affected.map(item=>item.id)};
}
function restoreRequests(profile,receipt,options={}){const store=loadStore();for(const [id,prior]of Object.entries(receipt.before)){const current=findRequest(store,id);if(current&&!canEdit(profile,current)||prior&&!canEdit(profile,prior))throw Object.assign(new Error('Quotation denied.'),{code:'QUOTATION_EDIT_DENIED',statusCode:403});const index=store.requests.findIndex(item=>item.id===id);if(prior){if(index>=0)store.requests[index]=prior;else store.requests.push(prior);}else if(index>=0)store.requests.splice(index,1);}const saved=saveStore(store,{...options,expectedRevision:receipt.expectedRevision});return {verified:true,revision:saved._revision};}
module.exports = {
  FILE,attachDeltaStore,approveLine,restoreRequests,patchLine,patchLines,setLinesRemoved,startRound,mutateAgent:work=>guardedDocumentMutation(documents,FILE,work),
  loadStore, requestsForUser, createRequest, updateRequest, setStatus, setLabel, setMaxFob, setCollectionRowsRemoved, setEditors, setPrivate, setCollectionAccessResolver, onSaved, ownerReplica, mergeReplicaCopies, mergeReplica, mergeReplicas, loadTeam, setTeam, syncTeamFromHub, teamHubFile, teamCanView, deleteRequest, hideRequest, restoreRequest, closeOwnerHiddenRequests, trashForUser, isTrashExpired, TRASH_RETENTION_DAYS, mergeRequests, importLegacy, cleanupExpired,
  canEdit, canManageAccess, normalizeRequest, isRetentionExpired, RETENTION_YEARS,
};
