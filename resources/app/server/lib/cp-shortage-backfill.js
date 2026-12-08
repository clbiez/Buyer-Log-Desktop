'use strict';

/* EKSİK ADET İŞARETİ — PAYLAŞIM ÖNCESİ KAYITLARIN TEK SEFERLİK YAYIMI (2026-12-08)

   'shortage' alanı eşler arası kanala alınmadan önce konan işaretler hiç taşınmadı: giden paket alanı
   silmişti. Yeni sürüm bu cihazın kendi koyduğu işaretleri BİR KEZ yeniden yayımlar; kullanıcının yeniden
   işaretlemesi gerekmez.

   Kapı: eski sürüm eş gelen pakette alanı siler ve paketi uygulanmış sayar; o eşe işaret bir daha gelmez.
   Bu yüzden yayım, alanı ilan etmeyen (sync-settings cpFieldUnsupportedPeers) eşlerin hiçbiri etkin
   değilken yapılır. Etkinlik eşin sağlık raporundan okunur (her başarılı sync'te yazılır; eski sürüm head'i
   yalnız yükleme yapınca yazdığı için head yaşı yeterli değildir). Kapı kapalıyken hiçbir şey yazılmaz,
   sonraki sync yeniden dener.

   Seçim: yalnız bu cihazın yazdığı (alan yazar izi bu cihaz ya da izsiz) dolu işaretler. Başka cihazdan
   gelmiş değer o cihazın işidir; yerel kayıt sync'ten SONRA okunur, bu yüzden eşin daha yeni kaldırması
   (null) zaten uygulanmışsa yazar o eştir ve eski işaret geri getirilmez. Yazma sahibe bağlıdır: sahibi
   olmayanın işareti atlanır (yerelde kalır). İşaret değeri değişmez; yeni olay aynı değeri taşır. */

const MIGRATION_KEY = 'shortagePeerShare';
const FIELD = 'shortage';

function isCpOrderId(id) { return /^cp-order:/.test(String(id || '')); }

function migrated(state) {
  return Boolean(state && state.migrations && state.migrations[MIGRATION_KEY]);
}

/* Alanı ilan etmeyen eşler (eski sürüm head'i); null = bilinmiyor (v1 eş / eski sync durumu). */
function unsupportedPeers(status) {
  if (!status || status.online !== true || status.cpPeerCapabilityKnown !== true) return null;
  const gaps = Array.isArray(status.cpFieldUnsupportedPeers) ? status.cpFieldUnsupportedPeers : null;
  if (!gaps) return null;
  return gaps.filter(item => item && item.deviceId && Array.isArray(item.missing) && item.missing.includes(FIELD)).map(item => String(item.deviceId));
}
/* Kapı: alanı ilan etmeyen eşlerin hiçbiri etkin değil mi? isActive(deviceId) → Promise<boolean>
   (son sağlık raporu). Etkinlik bilinmiyorsa (isActive yok) eski eş varken kapı kapalıdır. */
async function peersReady(status, { isActive = null } = {}) {
  const gaps = unsupportedPeers(status);
  if (gaps === null) return false;
  if (!gaps.length) return true;
  if (typeof isActive !== 'function') return false;
  for (const deviceId of gaps) if (await isActive(deviceId)) return false;
  return true;
}

/* Yeniden yayımlanacak işaretler (saf). */
function candidates(state, deviceId) {
  const out = [];
  const device = String(deviceId || state && state.deviceId || '');
  for (const [id, record] of Object.entries(state && state.records && typeof state.records === 'object' ? state.records : {})) {
    if (!isCpOrderId(id) || !record || typeof record !== 'object' || record._deleted) continue;
    const value = record[FIELD];
    if (!value || typeof value !== 'object') continue;
    const writer = record._fieldWriters && record._fieldWriters[FIELD];
    if (writer && writer.d && String(writer.d) !== device) continue;
    out.push({ id, value, userId: value.by != null && String(value.by).trim() ? String(value.by) : null });
  }
  return out;
}

function sameValue(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// Tamamlanan geçiş her sync'te yerel DB'yi yeniden okutmaz (süreç ömrü boyunca bellekte).
const finished = new WeakSet();
// Eski eş varken etkinlik denetimi (sağlık raporu stat'ı) en çok bu aralıkta bir yapılır.
const LIVENESS_INTERVAL_MS = 30 * 60 * 1000;
const livenessCheckedAt = new WeakMap();
/* ownerOf(id, userId) → { known, allowed } (userAccess.sharedOwnerOf); isActive(deviceId) → Promise<boolean>. */
async function runShortageBackfill({ localDb, status, ownerOf = null, isActive = null, now = () => new Date().toISOString(), clock = Date.now }) {
  if (!localDb) return { ran: false, reason: 'no-db' };
  if (finished.has(localDb)) return { ran: false, reason: 'done' };
  // Kapı okumadan önce: eşler hazır değilken sync başına ek DB okuması yapılmaz.
  const gaps = unsupportedPeers(status);
  if (gaps === null) return { ran: false, reason: 'peers-not-ready' };
  if (gaps.length) {
    const last = livenessCheckedAt.get(localDb);
    if (last != null && clock() - last < LIVENESS_INTERVAL_MS) return { ran: false, reason: 'peers-not-ready' };
    livenessCheckedAt.set(localDb, clock());
    if (!(await peersReady(status, { isActive }))) return { ran: false, reason: 'peers-not-ready' };
  }
  const before = await localDb.read();
  if (migrated(before)) { finished.add(localDb); return { ran: false, reason: 'done' }; }
  const deviceId = typeof localDb.getDeviceId === 'function' ? localDb.getDeviceId() : before.deviceId;
  const items = [];
  let ownerSkipped = 0;
  for (const item of candidates(before, deviceId)) {
    const decision = typeof ownerOf === 'function' ? ownerOf(item.id, item.userId) : null;
    if (decision && decision.known && !decision.allowed) { ownerSkipped++; continue; }
    items.push({ id: item.id, patch: { [FIELD]: item.value }, userId: item.userId, entityType: 'cp-order', origin: 'shortage-backfill' });
  }
  if (items.length) {
    // Okuma ile yazım arasında kullanıcı işareti değiştirdiyse eski değer yazılmaz: tüm parti reddedilir,
    // bir sonraki sync güncel durumla yeniden seçer.
    const expected = new Map(items.map(item => [item.id, item.patch[FIELD]]));
    await localDb.queuePatches(items, { assertCurrent: state => {
      for (const [id, value] of expected) {
        const record = state.records && state.records[id];
        const writer = record && record._fieldWriters && record._fieldWriters[FIELD];
        if (!record || !sameValue(record[FIELD], value) || (writer && writer.d && String(writer.d) !== String(deviceId))) {
          throw Object.assign(new Error('Shortage backfill source changed.'), { code: 'SHORTAGE_BACKFILL_STALE' });
        }
      }
    } });
  }
  await localDb.transaction(async state => {
    state.migrations = { ...(state.migrations || {}), [MIGRATION_KEY]: { version: 1, at: now(), republished: items.length, ownerSkipped } };
    return null;
  });
  finished.add(localDb);
  return { ran: true, republished: items.length, ownerSkipped };
}

module.exports = { MIGRATION_KEY, LIVENESS_INTERVAL_MS, unsupportedPeers, peersReady, candidates, runShortageBackfill };
