'use strict';

/* FOB SONRASI GERÇEKLEŞEN — kullanıcı başına kalıcı paket.
 *
 * Paket (postfob-orders.js pack) model snapshot'ına ve ekran önbelleğindeki
 * Siparişler satırlarına YAZILMAZ: 30k satırda satıra gömmek yenileme
 * kaydını/ekran önbelleğini ~1,8 sn uzatıyordu ve sütunu hiç açmayan
 * kullanıcı da bu bedeli ödüyordu. Tek kopya burada, sıkıştırılmış JSON
 * olarak durur; yenileme yayınlandıktan sonra yazılır.
 *
 * Okuyanlar:
 *  - okuma modeli işçisi (filtre/sıralama/alt ortalama): sıkıştırılmış baytlar
 *    olduğu gibi aktarılır; işçi yalnız sorgu FOB sonrası alanına dokununca açar;
 *  - tarayıcı (GET /api/orders-postfob): yalnız bir FOB sonrası sütunu
 *    görünürken ister.
 * Ana süreç paketi ayrıştırmaz; içerik kimliği sıkıştırılmış baytların
 * özetidir (aynı paket → aynı bayt → aynı kimlik).
 *
 * Paket yenilemeyi beklemeden arka planda alınır (server.js
 * startPostFobOrdersBackground). Son arka plan sonucunun küçük özeti
 * (<id>.status.json) ayrı durur: sunucu yeniden başlasa da ekran verinin ne
 * zaman alındığını / son denemenin başarısız olup olmadığını söyleyebilir ve
 * hata yolunda önceki paketi ayrıştırmak gerekmez.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');
const { LOCAL_DATA_ROOT, atomicWriteBufferAsync } = require('../user-data');
const { isPacked } = require('./postfob-orders');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const ROOT = path.join(LOCAL_DATA_ROOT, 'postfob-orders');
// Okuma özeti: dosya boyutu+mtime değişmedikçe baytlar yeniden okunmaz.
const memo = new Map();

function safeUserId(value) {
  return String(value || 'moderator').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) || 'moderator';
}
function filePath(userId) { return path.join(ROOT, `${safeUserId(userId)}.json.gz`); }
function statusPath(userId) { return path.join(ROOT, `${safeUserId(userId)}.status.json`); }
function revisionOf(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 24); }

/* { buffer, revision, bytes } | null. Dosya yoksa null (veri hiç gelmedi). */
async function readCompressed(userId) {
  const file = filePath(userId);
  let stat;
  try { stat = await fs.promises.stat(file); } catch (error) { if (error.code === 'ENOENT') { memo.delete(file); return null; } throw error; }
  const tag = `${stat.size}:${stat.mtimeMs}`, cached = memo.get(file);
  if (cached && cached.tag === tag) return cached.value;
  const buffer = await fs.promises.readFile(file);
  const value = { buffer, revision: revisionOf(buffer), bytes: buffer.length };
  memo.set(file, { tag, value });
  return value;
}

/* Ayrıştırılmış paket (yenilemede "önceki başarılı veri"). Bozuk veya eski
   sürüm paket yok sayılır; sonraki başarılı yenileme üzerine yazar. */
async function read(userId) {
  const compressed = await readCompressed(userId);
  if (!compressed) return null;
  try {
    const value = JSON.parse((await gunzip(compressed.buffer)).toString('utf8'));
    return isPacked(value) ? value : null;
  } catch (_) { return null; }
}

async function write(userId, pack) {
  if (!isPacked(pack)) throw new TypeError('Geçersiz FOB sonrası paketi.');
  await fs.promises.mkdir(ROOT, { recursive: true });
  const buffer = await gzip(Buffer.from(JSON.stringify(pack)), { level: 6 });
  await atomicWriteBufferAsync(filePath(userId), buffer);
  memo.delete(filePath(userId));
  return { revision: revisionOf(buffer), bytes: buffer.length };
}

async function unlinkIfPresent(file) {
  try { await fs.promises.unlink(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
async function remove(userId) {
  memo.delete(filePath(userId));
  await unlinkIfPresent(filePath(userId));
  await unlinkIfPresent(statusPath(userId));
}

const STATUS_STATES = new Set(['done', 'error', 'skipped']);
/* Son arka plan sonucunun özeti. Yalnız bilinen alanlar yazılır/okunur;
   bozuk/eksik dosya → null (durum bilinmiyor, paket varsa yine okunur). */
function cleanStatus(value) {
  if (!value || typeof value !== 'object' || !STATUS_STATES.has(value.state)) return null;
  const text = item => (typeof item === 'string' ? item.slice(0, 80) : '');
  const at = item => (typeof item === 'string' && !Number.isNaN(Date.parse(item)) ? item : null);
  return {
    state: value.state, reason: text(value.reason), code: text(value.code),
    lines: Math.max(0, Number(value.lines) || 0), orderCount: Math.max(0, Number(value.orderCount) || 0),
    truncated: Boolean(value.truncated), kept: Boolean(value.kept), keptAt: at(value.keptAt),
    fetchedAt: at(value.fetchedAt), finishedAt: at(value.finishedAt),
  };
}
async function readStatus(userId) {
  try { return cleanStatus(JSON.parse(await fs.promises.readFile(statusPath(userId), 'utf8'))); }
  catch (_) { return null; }
}
async function writeStatus(userId, status) {
  const clean = cleanStatus(status);
  if (!clean) throw new TypeError('Geçersiz FOB sonrası durum özeti.');
  await fs.promises.mkdir(ROOT, { recursive: true });
  await atomicWriteBufferAsync(statusPath(userId), Buffer.from(JSON.stringify(clean)));
  return clean;
}

module.exports = { ROOT, filePath, statusPath, readCompressed, read, write, remove, readStatus, writeStatus, cleanStatus };
