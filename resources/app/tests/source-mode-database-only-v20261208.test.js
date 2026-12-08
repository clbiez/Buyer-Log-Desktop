'use strict';

/* v20261208 — "Kaynak modu" paneli kaldırıldı.
   Kullanıcı kararı 2026-12-08: veri her zaman Database'den çekilir; Excel /
   Database / Dashboard seçicisi ekrandan kalktı. ASAS kumaş açık/kapalı ayarı
   yenileme ayarlarına taşındı.

   Sunucudaki mod alanı ve Excel okuma yolu BİLEREK korunur: ekip ayarı Shared
   Master ile dağıtılır; demo/test/benchmark altyapısı (veri modeli sorguları
   yalnız Windows'ta çalışır) varsayılan Excel kaynağıyla gerçek sunucuyu
   yeniler. Modu sunucuda koşulsuz sabitlemek bu altyapıyı kırıyordu
   (cp-rowpatch-default-exfactory gerçek sunucu testi). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('istemcide kaynak modu paneli, setter ve Excel yükleme akışı yok', () => {
  const dm = read('public/data-management.js');
  const app = read('public/app-main.js');
  const index = read('public/index.html');
  assert.doesNotMatch(dm, /data-dm-panel="modes"|sourceModePanel|SOURCE_MODES|asasSourceControl|antrepoSourceControl|lflSourceControl/);
  assert.doesNotMatch(app, /function (?:set(?:Asas|Lfl|Antrepo)SourceMode|upload(?:Asas|Antrepo)Excel)\(/);
  assert.doesNotMatch(app, /api\/(?:asas|lfl|antrepo)-source/);
  assert.doesNotMatch(index, /id="fileAntrepo"/);
});

test('kumaş anahtarı Horizon ve yenileme panelindeki yenileme ayarlarında, yalnız yöneticiye', () => {
  const dm = read('public/data-management.js');
  const refresh = dm.slice(dm.indexOf('function refreshSettings()'), dm.indexOf('const LAB_STATUS'));
  assert.match(refresh, /\$\{fabricSetting\(\)\}/);
  const horizon = dm.slice(dm.indexOf('function horizonPanel()'), dm.indexOf('function refreshHorizon('));
  assert.match(horizon, /\$\{refreshSettings\(\)\}/);
  const fabric = dm.slice(dm.indexOf('function fabricSetting()'), dm.indexOf('function syncSourceModes()'));
  assert.match(fabric, /if \(!model\.canManage\) return '';/);
});

test('sunucu mod sözleşmesi ve kumaş ucu korunur (demo/test Excel altyapısı)', () => {
  const db = read('server/db.js');
  assert.match(db, /asasSourceMode: 'excel'/);
  assert.match(db, /function replaceAsasFabricMode\(/);
  assert.match(read('server/routes/asas-source-routes.js'), /app\.put\('\/api\/asas-fabric'/);
});
