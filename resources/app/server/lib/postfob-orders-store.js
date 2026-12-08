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

async function remove(userId) {
  memo.delete(filePath(userId));
  try { await fs.promises.unlink(filePath(userId)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

module.exports = { ROOT, filePath, readCompressed, read, write, remove };
