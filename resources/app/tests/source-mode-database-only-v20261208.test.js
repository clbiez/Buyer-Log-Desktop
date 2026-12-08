'use strict';

/* v20261208 — "Kaynak modu" paneli kaldırıldı.
   Kullanıcı kararı 2026-12-08: ASAS, LFL ve Antrepo verisi her zaman
   Database'den çekilir. Seçici ekrandan kalktığı için kayıtta 'excel' ya da
   'dashboard' kalmış bir kurulum (yerel kayıt veya eski sürümün ortak klasöre
   yayımladığı değer) kullanıcıyı geri dönüşsüz kilitlerdi. Bu yüzden mod
   sunucu deposunda Database'e sabitlenir ve modu değiştiren tüm yazma uçları
   kaldırılır. ASAS kumaş açık/kapalı ayarı korunur. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-source-mode-db-only-'));
Object.assign(process.env, {
  BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'data'),
  BUYER_LOG_DATA_ROOT: path.join(root, 'app'),
  BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'),
  BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'),
});
const db = require('../server/db');
const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const MODES = ['asasSourceMode', 'lflSourceMode', 'antrepoSourceMode'];

test('yeni kurulumda üç kaynak modu da Database', () => {
  const defaults = db.defaultOverrides();
  const loaded = db.loadOverrides();
  const stamp = db.loadOverridesStamp();
  for (const key of MODES) {
    assert.equal(defaults[key], 'database', `default ${key}`);
    assert.equal(loaded[key], 'database', `loadOverrides ${key}`);
    assert.equal(stamp[key], 'database', `loadOverridesStamp ${key}`);
  }
});

test('kayıtta kalmış excel / dashboard okumada Database olur; kumaş ayarı korunur', () => {
  const current = db.loadOverrides();
  db.saveOverrides({ ...current, asasSourceMode: 'excel', lflSourceMode: 'EXCEL', antrepoSourceMode: 'dashboard', asasFabricMode: 'separate' });
  const loaded = db.loadOverrides();
  const stamp = db.loadOverridesStamp();
  for (const key of MODES) {
    assert.equal(loaded[key], 'database', `loadOverrides ${key}`);
    assert.equal(stamp[key], 'database', `loadOverridesStamp ${key}`);
  }
  assert.equal(loaded.asasFabricMode, 'separate', 'kumaş ayarı kaynak modundan bağımsız korunur');
});

test('modu değiştiren yazma uçları ve Excel yükleme route\'ları kaldırıldı', () => {
  for (const fn of ['replaceAsasSourceMode', 'replaceLflSourceMode', 'replaceAntrepoSourceMode']) {
    assert.equal(typeof db[fn], 'undefined', `${fn} dışa açılmamalı`);
  }
  assert.equal(typeof db.replaceAsasFabricMode, 'function');
  const server = read('server/server.js') + read('server/routes/asas-source-routes.js');
  for (const route of ['/api/asas-source', '/api/lfl-source', '/api/antrepo-source', '/api/asas-source/upload', '/api/antrepo-source/upload']) {
    assert.doesNotMatch(server, new RegExp(`app\\.(?:get|put|post)\\('${route.replace(/\//g, '\\/')}'`), `${route} kaldırılmış olmalı`);
  }
  assert.match(server, /app\.put\('\/api\/asas-fabric'/);
});

test('istemcide kaynak modu paneli ve Excel yükleme akışı yok; kumaş anahtarı yenileme ayarlarında', () => {
  const dm = read('public/data-management.js');
  const app = read('public/app-main.js');
  const index = read('public/index.html');
  assert.doesNotMatch(dm, /data-dm-panel="modes"|sourceModePanel|SOURCE_MODES/);
  assert.doesNotMatch(app, /function (?:set(?:Asas|Lfl|Antrepo)SourceMode|upload(?:Asas|Antrepo)Excel)\(/);
  assert.doesNotMatch(app, /api\/(?:asas|lfl|antrepo)-source/);
  assert.doesNotMatch(index, /id="fileAntrepo"/);
  const refresh = dm.slice(dm.indexOf('function refreshSettings()'), dm.indexOf('const LAB_STATUS'));
  assert.match(refresh, /\$\{fabricSetting\(\)\}/);
});
