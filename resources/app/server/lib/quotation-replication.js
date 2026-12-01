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
/* Fiyat Masası ekibi (Moderatör yönetir) tek ortak belgedir; sahip dosyalarından ayrı klasörde. */
function teamFile(root) { return path.join(path.resolve(root), 'BUYER_LOG_SYNC', 'quotation-team', 'v1', 'team.json'); }
function teamEnvelopeChecksum(envelope) { return sha({ version: REPLICATION_VERSION, kind: 'quotation-team', stamps: envelope.stamps || {} }); }
function teamDigest(team) { return sha((team && team.stamps) || {}); }
async function readTeamEnvelope(file) {
  let raw;
  try { raw = JSON.parse(await fsp.readFile(file, 'utf8')); }
  catch (error) {
    if (error && error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) throw replicaError('QUOTATION_TEAM_REPLICA_INVALID', 'Fiyat Masası ekip paylaşım dosyası okunamadı. / The Pricing Desk team share file could not be read.');
    throw error;
  }
  if (!raw || raw.version !== REPLICATION_VERSION || raw.kind !== 'quotation-team' || !raw.stamps || typeof raw.stamps !== 'object' || Array.isArray(raw.stamps)) {
    throw replicaError('QUOTATION_TEAM_REPLICA_INVALID', 'Fiyat Masası ekip paylaşım dosyası geçersiz. / The Pricing Desk team share file is invalid.');
  }
  if (raw.sha256 !== teamEnvelopeChecksum(raw)) throw replicaError('QUOTATION_TEAM_REPLICA_CHECKSUM', 'Fiyat Masası ekip paylaşım dosyası doğrulanamadı. / The Pricing Desk team share file failed verification.');
  return raw;
}
function contentOf(ownerId, copy) { return { version: REPLICATION_VERSION, ownerId: clean(ownerId), requests: copy.requests || [], deletedRequests: copy.deletedRequests || {} }; }
function envelopeChecksum(envelope) { return sha(contentOf(envelope.ownerId, envelope)); }
// Özet yalnız talepleri kapsar: yerel mezar taşı sahibe atfedilemez ve her sahibi
// bekleyen yapardı. Saklama temizliği talebi sildiği için o sahibin özeti zaten değişir.
function digest(copy) { return sha(copy.requests || []); }
function replicaError(code, message) { return Object.assign(new Error(message), { code }); }

async function readEnvelope(file, ownerId) {
  let raw;
  try { raw = JSON.parse(await fsp.readFile(file, 'utf8')); }
  catch (error) {
    if (error && error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) throw replicaError('QUOTATION_REPLICA_INVALID', 'Fiyat talebi paylaşım dosyası okunamadı. / The quotation share file could not be read.');
    throw error;
  }
  if (!raw || raw.version !== REPLICATION_VERSION || clean(raw.ownerId) !== clean(ownerId) || !Array.isArray(raw.requests) || !raw.deletedRequests || typeof raw.deletedRequests !== 'object') {
    throw replicaError('QUOTATION_REPLICA_INVALID', 'Fiyat talebi paylaşım dosyası geçersiz. / The quotation share file is invalid.');
  }
  if (raw.sha256 !== envelopeChecksum(raw)) throw replicaError('QUOTATION_REPLICA_CHECKSUM', 'Fiyat talebi paylaşım dosyası doğrulanamadı. / The quotation share file failed verification.');
  return raw;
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
function createQuotationReplication({ store, getSharedSyncRoot = async () => '', stateFile = '', accept = () => false, accessSignature = () => '', trialPolicy = { isConfirmed: () => true }, onTrace = null, onApplied = null, now = () => Date.now() } = {}) {
  if (!store) throw new Error('quotation-replication: store gerekli.');
  let state = null;
  const remoteStamps = new Map();
  let lastDirStamp = '', lastSignature = null, lastFullScanAt = 0, lastRefreshAllAt = now(), remoteTeamStamp = '';
  function trace(event, detail) { try { if (typeof onTrace === 'function') onTrace(event, detail); } catch (_) {} }

  function loadState() {
    if (state) return state;
    state = { version: STATE_VERSION, owners: {} };
    if (stateFile) {
      try {
        const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (raw && raw.version === STATE_VERSION && raw.owners && typeof raw.owners === 'object') { state.owners = raw.owners; state.root = clean(raw.root); state.team = clean(raw.team); }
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
    current.root = sharedRoot; current.owners = {}; current.team = '';
    remoteTeamStamp = '';
  }
  /* EKİP: yerel ekip uzak kopyanın alt kümesiyse eşitlenmiştir; değilse yayımlanır. */
  function reconcileTeam(remote, local) {
    if (teamDigest(store.mergeTeamCopies(remote, local)) === teamDigest(store.normalizeTeam(remote))) loadState().team = teamDigest(local);
    else loadState().team = '';
  }
  function localTeam() {
    try { return store.teamReplica(); }
    catch (error) { trace('QUOTATION_TEAM_READ_DEFERRED', { error: error && (error.code || error.message) }); return null; }
  }
  function teamPending(team) { return Boolean(team && Object.keys(team.stamps || {}).length && teamDigest(team) !== clean(loadState().team)); }
  async function publishTeamInternal(sharedRoot) {
    const team = localTeam();
    if (!teamPending(team)) return null;
    const file = teamFile(sharedRoot);
    const combined = await withFileLeaseAsync(file, async () => {
      const remote = await readTeamEnvelope(file);
      const merged = store.mergeTeamCopies(remote || {}, store.teamReplica());
      if (!remote || teamDigest(merged) !== teamDigest(store.normalizeTeam(remote))) {
        const envelope = { version: REPLICATION_VERSION, kind: 'quotation-team', stamps: merged.stamps, updatedAt: new Date(now()).toISOString() };
        envelope.sha256 = teamEnvelopeChecksum(envelope);
        await writeEnvelope(file, envelope);
      }
      return merged;
    });
    const applied = store.applyRemoteTeam(combined);
    reconcileTeam(combined, applied.team);
    try { const stat = await fsp.stat(file); remoteTeamStamp = `${stat.mtimeMs}:${stat.size}`; } catch (_) {}
    trace('QUOTATION_TEAM_PUBLISHED', { members: Object.keys(combined.members).length });
    return { team: true, published: true, merged: applied.changed };
  }
  async function pullTeamInternal(sharedRoot, force) {
    const file = teamFile(sharedRoot);
    let stat;
    try { stat = await fsp.stat(file); }
    catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
      // Ekip dosyası kaybolmuş: yerel ekip yeniden yayımlanır.
      if (clean(loadState().team)) { loadState().team = ''; await saveState(); }
      return null;
    }
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    if (!force && stamp === remoteTeamStamp) return null;
    const remote = await readTeamEnvelope(file);
    remoteTeamStamp = stamp;
    if (!remote) return null;
    const applied = store.applyRemoteTeam(remote);
    reconcileTeam(remote, applied.team);
    await saveState();
    return applied.changed ? { team: true, changed: true } : null;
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
     yaz → birleşik sonucu yerele kat. Bozuk uzak dosyanın üzerine yazılmaz. */
  async function publishOwnerInternal(sharedRoot, owner) {
    const file = replicaFile(sharedRoot, owner);
    const outcome = await withFileLeaseAsync(file, async () => {
      const remote = await readEnvelope(file, owner);
      const combined = store.mergeReplicaCopies(owner, remote || { requests: [], deletedRequests: {} }, store.ownerReplica(owner));
      let written = false;
      if (!remote || digest(combined) !== digest(remote)) {
        const envelope = { ...contentOf(owner, combined), updatedAt: new Date(now()).toISOString() };
        envelope.sha256 = envelopeChecksum(envelope);
        await writeEnvelope(file, envelope);
        written = true;
      }
      return { combined, written };
    });
    // Başka cihazların bu arada yazdığı birleşik sonuç yerele katılır. Yayım sürerken
    // kaydedilen yerel düzenleme hub'da yoksa sahip bekleyen kalır (eşitlendi sayılmaz).
    const applied = store.mergeReplica(owner, outcome.combined, { accept });
    reconcileSynced(owner, outcome.combined, applied.store);
    try { const stat = await fsp.stat(file); remoteStamps.set(owner, `${stat.mtimeMs}:${stat.size}`); } catch (_) {}
    if (outcome.written) trace('QUOTATION_REPLICA_PUBLISHED', { ownerId: owner, requests: outcome.combined.requests.length });
    return { ownerId: owner, published: outcome.written, merged: applied.changed, revision: applied.revision };
  }
  function publishPending() {
    return serialize(async () => {
      if (!trialPolicy.isConfirmed()) return [];
      const sharedRoot = await root();
      if (!sharedRoot) return [];
      bindRoot(sharedRoot);
      const results = [];
      try { const team = await publishTeamInternal(sharedRoot); if (team) results.push(team); }
      catch (error) { trace('QUOTATION_TEAM_PUBLISH_FAILED', { error: error && (error.code || error.message) }); results.push({ team: true, published: false, error: error && (error.code || error.message) }); }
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
      // Ekip önce eşitlenir: üyelik değişirse aşağıdaki erişim imzası da değişir ve
      // ekip sahiplerinin talepleri aynı yoklamada yeniden okunur.
      let teamChange = null;
      try { teamChange = await pullTeamInternal(sharedRoot, force); }
      catch (error) { trace('QUOTATION_TEAM_PULL_FAILED', { error: error && (error.code || error.message) }); }
      if (teamChange && typeof onApplied === 'function') await onApplied({ results: [teamChange] });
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
      let failed = false;
      for (const name of names) {
        const file = path.join(dir, name);
        let stat;
        try { stat = await fsp.stat(file); } catch (_) { continue; }
        const stamp = `${stat.mtimeMs}:${stat.size}`;
        let ownerId;
        try { ownerId = await readOwner(file); } catch (_) { ownerId = ''; }
        if (!ownerId || fileName(ownerId) !== name || remoteStamps.get(ownerId) === stamp) continue;
        try {
          const remote = await readEnvelope(file, ownerId);
          if (remote) batch.push({ ownerId, remote, stamp });
        } catch (error) { failed = true; trace('QUOTATION_REPLICA_PULL_FAILED', { ownerId, error: error && (error.code || error.message) }); }
      }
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
      return { configured: true, changed };
    });
  }
  /* Sahip kimliği dosya başındaki alandan okunur; tam ayrıştırma readEnvelope'ta. */
  async function readOwner(file) {
    const handle = await fsp.open(file, 'r');
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(512), 0, 512, 0);
      const text = buffer.slice(0, bytesRead).toString('utf8');
      const match = /"ownerId"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text);
      if (!match) throw new Error('owner');
      return clean(JSON.parse(match[1]));
    } finally { await handle.close(); }
  }
  return { publishPending, pendingOwners: () => pendingOwners(), teamPending: () => teamPending(localTeam()), poll, replicaFile, replicaDir, teamFile };
}

module.exports = { REPLICATION_VERSION, createQuotationReplication, replicaFile, replicaDir, teamFile, fileName, envelopeChecksum, readEnvelope, teamEnvelopeChecksum, readTeamEnvelope };
