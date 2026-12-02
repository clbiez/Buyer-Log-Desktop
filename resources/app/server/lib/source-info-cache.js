'use strict';
/* Soğuk kaynak doğrulaması (source-info) önbelleği (8.0.36).

   SORUN (saha, 8.0.34–8.0.35 logları): kaynak anlık görüntüsü işçi bütçesini aştığında
   (569 MiB kaynak) `source-info` görevi tüm anlık görüntüyü sunucu iş parçacığında açar;
   yalnız yükleme zamanı, çalışma meta verisi ve kaynak parmak izi için. Projeksiyon anahtarı
   her değiştiğinde (ör. senkron sonrası) aynı dosya baştan açılıyor; her seferinde 10–50 sn
   yükleme, 3–12 sn olay döngüsü takılması ("Failed to fetch") ve ~1,5 GB geçici heap.

   ÇÖZÜM. Sonuç, anlık görüntü dosyalarının kimliğine (ana dosya, yedeği ve meta yan
   dosyaları: inode, boyut, mtime, ctime — compute-service yerel kaynak yeniden kullanımıyla
   aynı kural) bağlı tutulur. Kimlik birebir aynıysa dosya baytları aynıdır; doğrulama
   sonucu yeniden kullanılır. Kimlik okunamazsa (null) önbellek kullanılmaz.

   Türetilmiş önbellektir: silinebilir, iş verisi değildir. Bellekte ve anlık görüntünün
   yanında küçük bir yan dosyada tutulur (yeniden başlatmadan sonra da geçerli). Yan dosya
   bozuk/eski biçimdeyse yok sayılır. */
const fs = require('node:fs');
const SCHEMA = 1;
const memory = new Map();

function snapshotFile(owner) { return require('./model-snapshot').snapshotPath(owner); }
function sidecarFile(owner) { return snapshotFile(owner) + '.source-info.json'; }

async function identity(owner) {
  const file = snapshotFile(owner);
  const parts = await Promise.all([file, file + '.bak', file + '.meta.json', file + '.meta.json.bak'].map(candidate => fs.promises.stat(candidate)
    .then(stat => `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`, error => (error && error.code === 'ENOENT' ? '-' : null))));
  if (parts.includes(null) || parts[0] === '-') return null;
  return parts.join('|');
}

function valid(entry, id) {
  return Boolean(entry && entry.schema === SCHEMA && typeof entry.identity === 'string' && entry.identity === id
    && entry.info && typeof entry.info === 'object' && entry.info.runtimeMeta && typeof entry.info.runtimeMeta === 'object');
}

async function get(owner, id) {
  if (!id) return null;
  const key = String(owner);
  const cached = memory.get(key);
  if (valid(cached, id)) return cached.info;
  try {
    const entry = JSON.parse(await fs.promises.readFile(sidecarFile(owner), 'utf8'));
    if (!valid(entry, id)) return null;
    memory.set(key, entry);
    return entry.info;
  } catch (_) { return null; }
}

async function put(owner, id, info) {
  if (!id || !info || typeof info !== 'object') return false;
  const entry = { schema: SCHEMA, identity: id, savedAt: new Date().toISOString(), info: {
    loadedAt: info.loadedAt || null, runtimeMeta: info.runtimeMeta || null, sourceProjectionKeys: info.sourceProjectionKeys || null,
    rows: Number(info.rows) || 0, asasSourceFields: info.asasSourceFields === true, antrepoSourceFields: info.antrepoSourceFields === true,
  } };
  memory.set(String(owner), entry);
  try {
    const { atomicWriteJsonAsync } = require('../user-data');
    await atomicWriteJsonAsync(sidecarFile(owner), entry);
  } catch (_) { /* yalnız bellek önbelleği kalır; doğruluk etkilenmez */ }
  return true;
}

function clear(owner) { if (owner == null) memory.clear(); else memory.delete(String(owner)); }

module.exports = { identity, get, put, clear, sidecarFile, SCHEMA };
