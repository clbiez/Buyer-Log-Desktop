'use strict';
// Okuma modeli işçileri ayrı süreçte (8.0.41): Electron'un ortak ~4 GB heap
// kafesini sunucuyla paylaşmazlar; işçinin taşması sunucuyu düşürmez.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ProcessWorker, outOfMemoryExit } = require('../server/lib/process-worker');
const { createComputePool } = require('../server/lib/compute-pool');
const { readModelPoolOptions, processIsolationEnabled } = require('../server/lib/read-model/read-model-pool');

const PROBE = path.join(__dirname, 'fixtures', 'process-worker-probe.js');
const pool = (extra = {}) => createComputePool({ workerFile: PROBE, WorkerClass: ProcessWorker, maxWorkers: 1, memoryBudgetBytes: 256 * 1024 * 1024, timeoutMs: 60000, ...extra });

test('havuz ayrı süreçte çalışır: aktarılan tampon kopyalanır, workerData ve süreç kimliği gelir', async () => {
  const p = pool();
  try {
    const buffer = new Uint8Array(1024).buffer;
    const lease = await p.run('echo', { buffer }, { ownerKey: 'o', generation: '1', estimatedBytes: 1024 * 1024, transferList: [buffer] });
    assert.notEqual(lease.value.pid, process.pid);
    assert.equal(lease.value.threadId, lease.value.pid);
    assert.equal(lease.value.bytes, 1024);
    assert.deepEqual(lease.value.workerData, { buyerLogComputePool: true });
    lease.release();
    // Aynı süreç sonraki işi de alır (veri kümesi önbelleği korunur).
    const again = await p.run('echo', {}, { ownerKey: 'o', generation: '1', estimatedBytes: 1024 * 1024 });
    assert.equal(again.value.pid, lease.value.pid);
    again.release();
  } finally { await p.close(); }
});

test('işçinin bellek taşması sunucuyu düşürmez: kapasite reddi (workerOutOfMemory) olarak döner', async () => {
  const p = pool({ maxOldGenerationSizeMb: 24 });
  try {
    await assert.rejects(p.run('grow', {}, { ownerKey: 'o', generation: '1', estimatedBytes: 1024 * 1024 }),
      error => error.code === 'COMPUTE_JOB_TOO_LARGE' && error.workerOutOfMemory === true);
    // Havuz yeni süreçle çalışmaya devam eder.
    const lease = await p.run('echo', {}, { ownerKey: 'o', generation: '1', estimatedBytes: 1024 * 1024 });
    assert.ok(lease.value.pid > 0); lease.release();
  } finally { await p.close(); }
});

test('ana süreç bağlantısı koparsa çocuk süreç kendini kapatır (yetim kalmaz); terminate bekler', async () => {
  const worker = new ProcessWorker(PROBE, { workerData: null });
  const exited = new Promise(resolve => worker.once('exit', resolve));
  await new Promise(resolve => worker.child.once('spawn', resolve));
  worker.child.disconnect();
  assert.equal(await exited, 0);
  assert.equal(worker.threadId, -1);
  assert.equal(await worker.terminate(), 0);
  assert.throws(() => worker.postMessage({}), { code: 'ERR_WORKER_NOT_RUNNING' });
});

test('bellek taşması çıkışları: Windows 134, POSIX SIGABRT', () => {
  assert.equal(outOfMemoryExit(134, null), true);
  assert.equal(outOfMemoryExit(null, 'SIGABRT'), true);
  assert.equal(outOfMemoryExit(1, null), false);
  assert.equal(outOfMemoryExit(null, 'SIGTERM'), false);
});

test('okuma modeli havuzu varsayılan ayrı süreç; BL_READ_MODEL_PROCESS=0 iş parçacığına döner', () => {
  assert.equal(processIsolationEnabled({}), true);
  assert.equal(readModelPoolOptions({}).WorkerClass, ProcessWorker);
  assert.equal(processIsolationEnabled({ BL_READ_MODEL_PROCESS: '0' }), false);
  assert.equal(readModelPoolOptions({ BL_READ_MODEL_PROCESS: '0' }).WorkerClass, undefined);
  const source = fs.readFileSync(path.join(__dirname, '../server/lib/read-model/read-model-worker.js'), 'utf8');
  assert.match(source, /require\('\.\.\/worker-port'\)/);
  assert.doesNotMatch(source, /require\('node:worker_threads'\)/);
});
