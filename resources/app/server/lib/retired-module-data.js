'use strict';
/* Kaldırılan modüllerin yerel veri dosyaları (8.0.36, ürün sahibi kararı: arşivsiz kalıcı silme).
   Checklist, Test Raporu ve Layout Kontrol modülleri uygulamadan çıkarıldı; verileri artık hiçbir
   kod yolu tarafından okunmaz. Bu dosyalar yalnız bu bilgisayarın sunucu veri klasöründedir.

   Güvenlik:
   - Yalnız aşağıdaki sabit adlar silinir; hepsi sunucu veri kökünün DOĞRUDAN altındadır.
   - Çözülmüş yol kökün dışına çıkarsa (ör. bağlantı) dokunulmaz.
   - Güncelleme denemesi onaylanmadan çağrılmaz (çağıran bakım akışı bekler): geri dönülen eski
     sürüm verisini bulabilsin diye silme yalnız onaylı sürümde yapılır.
   - Her açılışta çalışabilir: olmayan yol için iş yapılmaz (tekrar güvenli). */
const fs = require('node:fs');
const path = require('node:path');

const RETIRED_ENTRIES = Object.freeze([
  // Test Raporu
  'test-reports.json',
  'test-reports.last-good.json',
  'agent-test-report-staging',
  // Layout Kontrol
  'layout-control-history',
  // Checklist (tedarikçi senkronu, ekler)
  'checklist-supplier-sync.json',
  'checklist-supplier-sync.last-good.json',
  'checklist-attachments',
]);

function sizeOf(target) {
  let total = 0;
  const stat = fs.lstatSync(target);
  if (!stat.isDirectory()) return stat.size;
  for (const name of fs.readdirSync(target)) total += sizeOf(path.join(target, name));
  return total;
}

function purgeRetiredModuleData({ root, entries = RETIRED_ENTRIES } = {}) {
  const base = path.resolve(String(root || ''));
  if (!root || !fs.existsSync(base)) return { removed: [], bytes: 0 };
  const removed = [];
  let bytes = 0;
  for (const name of entries) {
    if (!name || name !== path.basename(name)) continue;
    const target = path.join(base, name);
    let stat;
    try { stat = fs.lstatSync(target); } catch (error) { if (error && error.code === 'ENOENT') continue; throw error; }
    if (stat.isSymbolicLink()) { fs.unlinkSync(target); removed.push(name); continue; }
    if (path.dirname(fs.realpathSync(target)) !== fs.realpathSync(base)) continue;
    try { bytes += sizeOf(target); } catch (_) {}
    fs.rmSync(target, { recursive: true, force: true });
    removed.push(name);
  }
  return { removed, bytes };
}

module.exports = { RETIRED_ENTRIES, purgeRetiredModuleData };
