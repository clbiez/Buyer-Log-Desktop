'use strict';

/* FİYAT TALEBİ SHARED HUB PAYLAŞIMI — SAHİP BAZLI (v2026-11-30).

   SORUN. quotations.json her kurulumun kendi veri klasöründedir ve eşler arası
   delta kanalı (shared-sync-policy) fiyat taleplerini bilinçli olarak taşımaz
   (LOCAL_ONLY). Sonuç: yetkiler doğru olsa da başka kullanıcının talepleri ve
   teklif fiyatları hiçbir cihaza ulaşmıyordu.

   MODEL. Koleksiyon gibi sahip bazlıdır:
     <sharedSyncRoot>/BUYER_LOG_SYNC/quotations/v1/<sahip>.json
   Dosya bir sahibin taleplerini ve mezar taşlarını taşır. Kopyalar
   quotation-ledger.mergeRequestCopies ile birleşir (değişmeli, eşgüçlü,
   birleşmeli; bkz. pricing-delta-merge-convergence testi), bu yüzden sahip
   ya da düzenleme yetkili herhangi bir cihaz, dosya kirası altında
   "oku → birleştir → yaz" ile yayımlar; kayıp güncelleme olmaz.

   GÖRÜNÜRLÜK. Cihaz, bu cihazda Fiyat Masası kullanan kullanıcıların
   görebildiği talepleri (quotation-visibility kuralı: sahip, editör,
   Koleksiyon izni, sipariş kapsamı, Moderatör; gizli kayıt yalnız
   sahip/editör/Moderatör) içe alır. Yerel kopyası olan talep her zaman
   birleşir ki gizlilik ve izin değişikliği de ulaşsın; API her okumada
   görünürlüğü yeniden uygular. Ortak klasörün kendisine dosya erişimi olan
   biri dosyaları okuyabilir — bu, Koleksiyon kopyalarıyla aynı sınırdır.

   MALİYET. Yayım yalnız sahip kopyasının özeti son eşitlenen özetten farklıysa
   yapılır. Yoklama önce klasörün değişim zamanına bakar; dosyalar yalnız
   (mtime, boyut) değiştiyse ya da yerel kullanıcıların erişimi değiştiyse
   yeniden okunur. Güncelleme denemesi (trial) doğrulanmadan ortak klasöre
   yazılmaz ve okunmaz. */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { withFileLeaseAsync, replaceFileWithRetry } = require('./shared-file-transaction');

const REPLICATION_VERSION = 1;
const STATE_VERSION = 1;
const FULL_SCAN_MS = 120000;
// Sipariş kapsamı gibi imzaya girmeyen erişim değişiklikleri için bütün dosyalar arada bir yeniden okunur.
const REFRESH_ALL_MS = 30 * 60 * 1000;
const OPTIONAL_SYNC_ERROR_CODES = new Set(['EPERM', 'EINVAL', 'ENOTSUP', 'EISDIR', 'EBADF']);

function clean(value) { return String(value == null ? '' : value).trim(); }
function safeId(value) { return clean(value).replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 160); }
function fileName(ownerId) { return `${safeId(ownerId).replace(/[.:]/g, '_')}.json`; }
function sha(value) { return crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value), 'utf8').digest('hex'); }
function replicaDir(root) { return path.join(path.resolve(root), 'BUYER_LOG_SYNC', 'quotations', 'v1'); }
function replicaFile(root, ownerId) { return path.join(replicaDir(root), fileName(ownerId)); }
function contentOf(ownerId, copy) { return { version: REPLICATION_VERSION, ownerId: clean(ownerId), requests: copy.requests || [], deletedRequests: copy.deletedRequests || {} }; }
function envelopeChecksum(envelope) { return sha(contentOf(envelope.ownerId, envelope)); }
// Özet yalnız talepleri kapsar: yerel mezar taşı sahibe atfedilemez ve her sahibi
// bekleyen yapardı. Saklama temizliği talebi sildiği için o sahibin özeti zaten değişir.
function digest(copy) { return sha(copy.requests || []); }
function replicaError(code, message) { return Object.assign(new Error(message), { code }); }

/* Bozuk (yarım yazılmış, ayrıştırılamayan, sağlama toplamı tutmayan) dosya `corrupt` işaretlidir ve
   yayım kirası altında karantinaya alınabilir. Daha yeni bir sürümün yazdığı dosya (bilinmeyen
   version) bozuk sayılmaz: üzerine yazılmaz, karantinaya alınmaz (ileri uyumluluk). */
async function readEnvelope(file, ownerId) {
  let raw;
  try { raw = JSON.parse(await fsp.readFile(file, 'utf8')); }
  catch (error) {
    if (error && error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) throw Object.assign(replicaError('QUOTATION_REPLICA_INVALID', 'Fiyat talebi paylaşım dosyası okunamadı. / The quotation share file could not be read.'), { corrupt: true });
    throw error;
  }
  if (raw && Number.isFinite(Number(raw.version)) && Number(raw.version) > REPLICATION_VERSION) {
    throw replicaError('QUOTATION_REPLICA_UNSUPPORTED', 'Fiyat talebi paylaşım dosyası daha yeni bir sürümle yazılmış. / The quotation share file was written by a newer version.');
  }
  if (!raw || raw.version !== REPLICATION_VERSION || clean(raw.ownerId) !== clean(ownerId) || !Array.isArray(raw.requests) || !raw.deletedRequests || typeof raw.deletedRequests !== 'object') {
    throw Object.assign(replicaError('QUOTATION_REPLICA_INVALID', 'Fiyat talebi paylaşım dosyası geçersiz. / The quotation share file is invalid.'), { corrupt: true });
  }
  if (raw.sha256 !== envelopeChecksum(raw)) throw Object.assign(replicaError('QUOTATION_REPLICA_CHECKSUM', 'Fiyat talebi paylaşım dosyası doğrulanamadı. / The quotation share file failed verification.'), { corrupt: true });
  return raw;
}
/* Dosya damgası = mtime:boyut:zarf sağlaması (dosya sonundaki sha256). Ağ paylaşımlarında kaba mtime
   çözünürlüğünde aynı boyutlu iki farklı yayım da ayrılır. Baş (sahip kimliği) ve son (sağlama) tek
   açılışta okunur; tam ayrıştırma yalnız damga değiştiyse yapılır. */
const HEAD_BYTES = 512, TAIL_BYTES = 200;
async function fileStamp(file) {
  const handle = await fsp.open(file, 'r');
  try {
    const stat = await handle.stat();
    const head = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    const tailStart = Math.max(0, stat.size - TAIL_BYTES);
    const tail = await handle.read(Buffer.alloc(TAIL_BYTES), 0, TAIL_BYTES, tailStart);
    const headText = head.buffer.slice(0, head.bytesRead).toString('utf8'), tailText = tail.buffer.slice(0, tail.bytesRead).toString('utf8');
    const owner = /"ownerId"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(headText), sha = /"sha256"\s*:\s*"([0-9a-f]{64})"/.exec(tailText);
    let ownerId = '';
    try { ownerId = owner ? clean(JSON.parse(owner[1])) : ''; } catch (_) { ownerId = ''; }
    return { stamp: `${stat.mtimeMs}:${stat.size}:${sha ? sha[1] : ''}`, ownerId };
  } finally { await handle.close(); }
}
async function writeEnvelope(file, envelope) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let handle = null;
  try {
    handle = await fsp.open(temporary, 'wx', 0o600);
    await handle.writeFile(JSON.stringify(envelope), 'utf8');
    try { await handle.sync(); } catch (error) { if (!OPTIONAL_SYNC_ERROR_CODES.has(error && error.code)) throw error; }
    await handle.close(); handle = null;
    await replaceFileWithRetry(temporary, file, { attempts: 8, baseDelayMs: 20 });
  } finally {
    if (handle) { try { await handle.close(); } catch (_) {} }
    try { await fsp.unlink(temporary); } catch (_) {}
  }
}

/* store: quotations-store (ownerReplica, mergeReplicaCopies, mergeReplica, loadStore)
   accept(request): bu cihazdaki kullanıcılardan biri talebi görebilir mi
   accessSignature(): yerel kullanıcıların erişim özeti (değişince yeniden okuma) */
function createQuotationReplication({ store, getSharedSyncRoot = async () => '', stateFile = '', accept = () => false, accessSignature = () => '', authorize = null, trialPolicy = { isConfirmed: () => true }, onTrace = null, onApplied = null, now = () => Date.now() } = {}) {
  if (!store) throw new Error('quotation-replication: store gerekli.');
  let state = null;
  const remoteStamps = new Map();
  let lastDirStamp = '', lastSignature = null, lastFullScanAt = 0, lastRefreshAllAt = now();
  function trace(event, detail) { try { if (typeof onTrace === 'function') onTrace(event, detail); } catch (_) {} }

  function loadState() {
    if (state) return state;
    state = { version: STATE_VERSION, owners: {} };
    if (stateFile) {
      try {
        const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (raw && raw.version === STATE_VERSION && raw.owners && typeof raw.owners === 'object') { state.owners = raw.owners; state.root = clean(raw.root); }
      } catch (_) { /* yoksa ya da bozuksa: ilk açılışta yerel kopyalar bir kez yayımlanır (birleşim eşgüçlü) */ }
    }
    return state;
  }
  async function saveState() {
    if (!stateFile) return;
    await fsp.mkdir(path.dirname(stateFile), { recursive: true });
    const temporary = `${stateFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(temporary, JSON.stringify(loadState()), 'utf8');
    try { await replaceFileWithRetry(temporary, stateFile, { attempts: 8, baseDelayMs: 20 }); }
    finally { try { await fsp.unlink(temporary); } catch (_) {} }
  }
  /* Eşitleme durumu ortak klasöre bağlıdır: klasör değişince her sahip yeniden yayımlanır. */
  function bindRoot(sharedRoot) {
    const current = loadState();
    if (current.root === sharedRoot) return;
    current.root = sharedRoot; current.owners = {};
  }
  function clearSynced(ownerId) { delete loadState().owners[safeId(ownerId)]; }
  /* Yerel sahip kopyası uzak kopyanın alt kümesiyse (birleşim uzakta değişiklik
     üretmiyorsa) eşitlenmiştir; değilse bekleyen sayılır ve yayımlanır. */
  function reconcileSynced(ownerId, remote, loaded) {
    const local = store.ownerReplica(ownerId, loaded);
    if (!local.requests.length) return;
    const combined = store.mergeReplicaCopies(ownerId, remote, local);
    if (digest(combined) === digest(store.mergeReplicaCopies(ownerId, remote, { requests: [], deletedRequests: {} }))) markSynced(ownerId, digest(local));
    else clearSynced(ownerId);
  }
  function syncedDigest(ownerId) { return clean(loadState().owners[safeId(ownerId)] && loadState().owners[safeId(ownerId)].digest); }
  function markSynced(ownerId, value) { loadState().owners[safeId(ownerId)] = { digest: value, at: new Date(now()).toISOString() }; }
  async function root() { return clean(await getSharedSyncRoot()); }
  /* Bütün yayım/içe alma işleri tek sırada çalışır: yerel depo tek okuma ve
     tek yazımla değişir, aynı sahip için iki işlem iç içe geçmez. */
  let queue = Promise.resolve();
  function serialize(operation) {
    const next = queue.catch(() => {}).then(operation);
    queue = next.catch(() => {});
    return next;
  }
  function ownersOf(loaded) { return new Set(loaded.requests.map(request => clean(request.ownerId)).filter(Boolean)); }
  /* Yerel kopyası son eşitlemeden beri değişen sahipler (tek okuma). */
  function pendingOwners(loaded = store.loadStore()) {
    return [...ownersOf(loaded)].filter(ownerId => digest(store.ownerReplica(ownerId, loaded)) !== syncedDigest(ownerId));
  }

  /* Kira altında: uzak kopyayı oku → yerel sahip kopyasıyla birleştir → değiştiyse
     yaz → birleşik sonucu yerele kat.
     · Damga kira İÇİNDE alınır (v2026-12-06, B3): kira bırakıldıktan sonra alınan damga, arada
       başka cihazın yaptığı yayımı okunmadan "görüldü" işaretliyor; o yayım dosya yeniden
       değişene (ya da 30 dk'lık tam yenilemeye) kadar hiç içe alınmıyordu.
     · Bozuk dosya (B4) kısa bir yeniden okumadan sonra `<ad>.corrupt-<zaman>-<pid>` adıyla
       karantinaya alınır (içerik korunur) ve yerel birleşik kopya yazılır; diğer cihazlar kendi
       yerel üst kümelerini birleştirerek tamamlar. Eskiden sahip dosyası süresiz bozuk kalıyor,
       o sahibin hiçbir değişikliği hiçbir cihaza ulaşmıyordu.
     · Yetkisi düşen yerel değişiklik yayımlanmaz (B7, Koleksiyon readonly-preserved emsali): uzak
       kopyada olmayan satır olaylarını yazan kullanıcı, birleşik erişime göre (gizlilik/düzenleyici
       listesi uzak kopyadan daha yeniyse onunla) talebi düzenleyemiyorsa yerel talep yerel kurtarma
       dosyasına alınır, yerine uzak kopya benimsenir. Sessiz kayıp yok: dosya + iz. */
  async function quarantine(file, ownerId) {
    const target = `${file}.corrupt-${new Date(now()).toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
    await fsp.rename(file, target);
    trace('QUOTATION_REPLICA_QUARANTINED', { ownerId, file: path.basename(target) });
    return target;
  }
  function localAuthors(remoteRequest, localRequest) {
    const known = new Set();
    for (const item of remoteRequest.items || []) for (const event of item.history || []) known.add(event.id);
    const authors = new Set();
    for (const item of localRequest.items || []) for (const event of item.history || []) {
      if (!known.has(event.id) && !String(event.id || '').startsWith('qez-') && clean(event.by)) authors.add(clean(event.by));
    }
    return authors;
  }
  async function preserveRejected(ownerId, requests) {
    if (!stateFile || !requests.length) return null;
    const dir = `${stateFile}.readonly-preserved`;
    const file = path.join(dir, `${safeId(ownerId).replace(/[.:]/g, '_')}-${now()}-${crypto.randomUUID().slice(0, 8)}.json`);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(file, JSON.stringify({ version: 1, ownerId: clean(ownerId), preservedAt: new Date(now()).toISOString(), reason: 'EDIT_ACCESS_REVOKED', requests }), 'utf8');
    trace('QUOTATION_REPLICA_LOCAL_PRESERVED', { ownerId, requests: requests.map(item => item.id), file: path.basename(file) });
    return file;
  }
  async function publishOwnerInternal(sharedRoot, owner) {
    const file = replicaFile(sharedRoot, owner);
    const outcome = await withFileLeaseAsync(file, async () => {
      let remote, quarantined = null;
      try { remote = await readEnvelope(file, owner); }
      catch (error) {
        if (!error || !error.corrupt) throw error;
        await new Promise(resolve => setTimeout(resolve, 150));
        try { remote = await readEnvelope(file, owner); }
        catch (again) { if (!again || !again.corrupt) throw again; quarantined = await quarantine(file, owner); remote = null; }
      }
      const local = store.ownerReplica(owner), rejected = [];
      let publishable = local;
      if (remote && typeof authorize === 'function') {
        const remoteById = new Map(remote.requests.map(request => [request.id, request]));
        const keep = [];
        for (const request of local.requests) {
          const remoteRequest = remoteById.get(request.id);
          const authors = remoteRequest ? localAuthors(remoteRequest, request) : new Set();
          if (!authors.size) { keep.push(request); continue; }
          const combinedRequest = store.mergeReplicaCopies(owner, { requests: [remoteRequest], deletedRequests: {} }, { requests: [request], deletedRequests: {} }).requests[0];
          if (!combinedRequest || [...authors].every(userId => authorize(userId, combinedRequest))) keep.push(request);
          else rejected.push({ local: request, remote: remoteRequest });
        }
        if (rejected.length) publishable = { ...local, requests: keep };
      }
      const combined = store.mergeReplicaCopies(owner, remote || { requests: [], deletedRequests: {} }, publishable);
      let written = false;
      if (!remote || digest(combined) !== digest(remote)) {
        const envelope = { ...contentOf(owner, combined), updatedAt: new Date(now()).toISOString() };
        envelope.sha256 = envelopeChecksum(envelope);
        await writeEnvelope(file, envelope);
        written = true;
      }
      let stamp = null;
      try { stamp = (await fileStamp(file)).stamp; } catch (_) { stamp = null; }
      return { combined, written, stamp, quarantined, rejected };
    });
    if (outcome.rejected.length) {
      await preserveRejected(owner, outcome.rejected.map(item => item.local));
      store.adoptReplicaRequests(owner, outcome.rejected.map(item => item.remote));
    }
    // Başka cihazların bu arada yazdığı birleşik sonuç yerele katılır. Yayım sürerken
    // kaydedilen yerel düzenleme hub'da yoksa sahip bekleyen kalır (eşitlendi sayılmaz).
    const applied = store.mergeReplica(owner, outcome.combined, { accept });
    reconcileSynced(owner, outcome.combined, applied.store);
    if (outcome.stamp) remoteStamps.set(owner, outcome.stamp); else remoteStamps.delete(owner);
    if (outcome.written) trace('QUOTATION_REPLICA_PUBLISHED', { ownerId: owner, requests: outcome.combined.requests.length });
    return { ownerId: owner, published: outcome.written, merged: applied.changed || outcome.rejected.length > 0, revision: applied.revision, ...(outcome.quarantined ? { quarantined: path.basename(outcome.quarantined) } : {}), ...(outcome.rejected.length ? { rejected: outcome.rejected.map(item => item.local.id) } : {}) };
  }
  function publishPending() {
    return serialize(async () => {
      if (!trialPolicy.isConfirmed()) return [];
      const sharedRoot = await root();
      if (!sharedRoot) return [];
      bindRoot(sharedRoot);
      const results = [];
      for (const ownerId of pendingOwners()) {
        try { results.push(await publishOwnerInternal(sharedRoot, ownerId)); }
        catch (error) { trace('QUOTATION_REPLICA_PUBLISH_FAILED', { ownerId, error: error && (error.code || error.message) }); results.push({ ownerId, published: false, error: error && (error.code || error.message) }); }
      }
      if (results.length) await saveState();
      if (results.some(item => item.merged) && typeof onApplied === 'function') await onApplied({ results });
      return results;
    });
  }

  /* Değişen uzak dosyalar kira olmadan okunur (atomik değiştirmeyle yazılır) ve
     hepsi tek yerel yazımla katılır. Yoklamadan önce bekleyen yerel değişiklik
     yoktuysa yerel kopya uzak kopyanın alt kümesidir: eşitlenmiş sayılır. */
  function poll({ force = false } = {}) {
    return serialize(async () => {
      if (!trialPolicy.isConfirmed()) return { paused: true, changed: [] };
      const sharedRoot = await root();
      if (!sharedRoot) return { configured: false, changed: [] };
      bindRoot(sharedRoot);
      const dir = replicaDir(sharedRoot);
      const signature = clean(accessSignature());
      if (signature !== lastSignature) { remoteStamps.clear(); lastSignature = signature; force = true; }
      const at = now();
      if (at - lastRefreshAllAt >= REFRESH_ALL_MS) { remoteStamps.clear(); lastRefreshAllAt = at; force = true; }
      if (at - lastFullScanAt >= FULL_SCAN_MS) force = true;
      let dirStat;
      try { dirStat = await fsp.stat(dir); }
      catch (error) {
        if (!error || error.code !== 'ENOENT') throw error;
        // Ortak klasör boşaltılmış: yerel kopyalar yeniden yayımlanmak üzere bekleyen olur.
        if (Object.keys(loadState().owners).length) { loadState().owners = {}; await saveState(); }
        return { configured: true, changed: [] };
      }
      const dirStamp = `${dirStat.mtimeMs}:${dirStat.size}`;
      if (!force && dirStamp === lastDirStamp) return { configured: true, changed: [] };
      const names = (await fsp.readdir(dir)).filter(name => name.endsWith('.json'));
      if (force) {
        // Dosyası kaybolan sahip, eşitlenmiş görünse de yeniden yayımlanır.
        const present = new Set(names);
        let cleared = false;
        for (const ownerId of ownersOf(store.loadStore())) if (!present.has(fileName(ownerId)) && syncedDigest(ownerId)) { clearSynced(ownerId); cleared = true; }
        if (cleared) await saveState();
      }
      const batch = [];
      let failed = false, repair = false;
      const localOwners = new Map([...ownersOf(store.loadStore())].map(ownerId => [fileName(ownerId), ownerId]));
      for (const name of names) {
        const file = path.join(dir, name);
        let stamp, ownerId;
        try { ({ stamp, ownerId } = await fileStamp(file)); } catch (_) { continue; }
        // Başı okunamayan (yarım) dosya da yerelde sahibi bilinen adla eşleşir; onarım için.
        if (!ownerId || fileName(ownerId) !== name) ownerId = localOwners.get(name) || '';
        if (!ownerId || fileName(ownerId) !== name || remoteStamps.get(ownerId) === stamp) continue;
        try {
          const remote = await readEnvelope(file, ownerId);
          if (remote) batch.push({ ownerId, remote, stamp });
        } catch (error) {
          failed = true; trace('QUOTATION_REPLICA_PULL_FAILED', { ownerId, error: error && (error.code || error.message) });
          // Bozuk sahip dosyası: yerel kopyası olan cihaz yeniden yayımlayıp onarır (yayım kirası altında karantina).
          if (error && error.corrupt && localOwners.has(name)) { clearSynced(ownerId); repair = true; }
        }
      }
      if (repair) await saveState();
      const changed = [];
      if (batch.length) {
        const outcome = store.mergeReplicas(batch.map(({ ownerId, remote }) => ({ ownerId, remote })), { accept });
        for (const item of batch) {
          remoteStamps.set(item.ownerId, item.stamp);
          // Uzak dosya başka cihazın kısmi görünümüyle yeniden oluşturulmuş olabilir:
          // yerelde uzakta olmayan kayıt kaldıysa sahip yeniden yayımlanır.
          reconcileSynced(item.ownerId, item.remote, outcome.store);
        }
        await saveState();
        for (const result of outcome.results) if (result.changed) changed.push(result);
        if (changed.length && typeof onApplied === 'function') await onApplied({ results: changed });
      }
      if (!failed) lastDirStamp = dirStamp;
      if (force) lastFullScanAt = at;
      return { configured: true, changed, repair };
    });
  }
  return { publishPending, pendingOwners: () => pendingOwners(), poll, replicaFile, replicaDir };
}

module.exports = { REPLICATION_VERSION, createQuotationReplication, replicaFile, replicaDir, fileName, envelopeChecksum, readEnvelope, fileStamp };
