'use strict';
/* 8.0.39 — Açılış kurtarması yalnız ana iş parçacığında çalışır.
   E2E (10 cihaz): Koleksiyon kayıt worker'ı server/user-data.js'i yükleyince aynı kurtarma
   klasöründe ana iş parçacığının o an süren yazımını "yarım kalmış" sanıp tamamlıyor ve
   yükünü siliyordu; ana yazım "Kurtarma yükü okunamadı" (503) ile düşüyordu. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-durable-worker-'));
const env = {
  BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'server'),
  BUYER_LOG_DATA_ROOT: path.join(root, 'app'),
  BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'),
  BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'),
};
Object.assign(process.env, env);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('worker thread, ana iş parçacığının süren yazımını kurtarma sanıp yükünü silmez', async () => {
  const { createDurableFileRecovery } = require('../server/lib/durable-file-recovery');
  const recoveryRoot = path.join(env.BUYER_LOG_LOCAL_DATA_ROOT, 'write-recovery');
  const target = path.join(env.BUYER_LOG_LOCAL_DATA_ROOT, 'prefs', 'user.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '{"v":1}');
  const writer = createDurableFileRecovery({ recoveryRoot, allowedRoots: [env.BUYER_LOG_LOCAL_DATA_ROOT] });
  const intent = writer.prepareSync(target, Buffer.from('{"v":2}'));
  // Yazım hazırlandı, henüz işlenmedi: bu sırada bir worker user-data.js'i yükler.
  await new Promise((resolve, reject) => {
    const worker = new Worker(`require(${JSON.stringify(path.join(__dirname, '../server/user-data.js'))});`, { eval: true, env: { ...process.env, ...env } });
    worker.once('error', reject);
    worker.once('exit', code => (code === 0 ? resolve() : reject(new Error(`worker exit ${code}`))));
  });
  assert.equal(fs.readdirSync(recoveryRoot).filter(name => name.endsWith('.payload')).length, 1, 'süren yazımın yükü yerinde kalır');
  writer.commitPreparedSync(intent);
  assert.equal(fs.readFileSync(target, 'utf8'), '{"v":2}');
});
