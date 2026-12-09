'use strict';
/* 8.0.42: Siparişler "İşlem bellek bütçesine sığmıyor" (saha, 16 GB RAM, ASAS kaynağı 630 MiB).
   Okuma modeli bütçesi 1 GiB idi; o sınır işçilerin sunucuyla ortak ~4 GB Electron heap
   kafesini paylaştığı döneme aitti. 8.0.41'den beri işçiler ayrı süreçte: kendi heap'leri var.
   - Ayrı süreç kipinde varsayılan bütçe min(3 GiB, RAM/4) (en az 256 MiB); iş parçacığı kipi 1 GiB kalır.
   - Ayrı süreç belleği aşarsa iş sunucu iş parçacığına ALINMAZ (orada sunucuyu düşürebilir);
     kontrollü 413 döner ve havuz yerel kipe kilitlenmez.
   - Bütçe reddi ve işçi taşması tahmin/bütçe ile loglanır (saha boyutu görünür olsun). */
const test = require('node:test');
const assert = require('node:assert/strict');
const lanes = require('../server/lib/read-model/read-model-pool');
const { ProcessWorker } = require('../server/lib/process-worker');

const MiB = 1024 * 1024, GiB = 1024 * MiB;
const oom = () => Object.assign(new Error('İşlem bellek bütçesine sığmıyor.'), { code: 'COMPUTE_JOB_TOO_LARGE', statusCode: 413, workerOutOfMemory: true });
const preflight = () => Object.assign(new Error('İşlem bellek bütçesine sığmıyor.'), { code: 'COMPUTE_JOB_TOO_LARGE', statusCode: 413 });
function fakeInner(behaviour, budget = 3072 * MiB) {
  const calls = [];
  return { calls, run(task, payload, options = {}) { calls.push(task); return behaviour(task, payload, options); },
    stats: () => ({ workerCount: 1, pending: 0, activeWorkers: 0, memoryBudgetBytes: budget }), setGeneration() {}, async close() {} };
}

test('process isolation raises the default read-model budget to min(3 GiB, RAM/4)', () => {
  const p16 = lanes.readModelPoolOptions({}, { totalMem: 16 * GiB });
  assert.equal(p16.WorkerClass, ProcessWorker);
  assert.equal(p16.memoryBudgetBytes, 3072 * MiB);
  assert.equal(lanes.readModelPoolOptions({}, { totalMem: 8 * GiB }).memoryBudgetBytes, 2048 * MiB);
  assert.equal(lanes.readModelPoolOptions({}, { totalMem: 512 * MiB }).memoryBudgetBytes, 256 * MiB);
  // İş parçacığı kipi ortak kafesi paylaşır: eski 1 GiB sınırı korunur.
  assert.equal(lanes.readModelPoolOptions({ BL_READ_MODEL_PROCESS: '0' }, { totalMem: 16 * GiB }).memoryBudgetBytes, 1024 * MiB);
  assert.equal(lanes.readModelPoolOptions({ BL_READ_MODEL_PROCESS: '0' }, { totalMem: 2 * GiB }).memoryBudgetBytes, 512 * MiB);
  // Açık ayar her iki kipte de kazanır.
  assert.equal(lanes.readModelPoolOptions({ BL_READ_MODEL_MEMORY_MB: '1024' }, { totalMem: 16 * GiB }).memoryBudgetBytes, 1024 * MiB);
});

test('a process worker overflow is not moved onto the server thread', async () => {
  const inner = fakeInner(() => Promise.reject(oom()));
  let ran = 0; const logs = [];
  const pool = lanes.withLocalFallback(inner, { label: 'lane', localFallback: false, headroom: () => 8 * GiB, log: line => logs.push(line), runLocal: async () => { ran++; } });
  await assert.rejects(pool.run('read-model-query', {}, { estimatedBytes: 2500 * MiB }), { code: 'COMPUTE_JOB_TOO_LARGE', statusCode: 413 });
  // Havuz yerel kipe kilitlenmez: sonraki istek yine ayrı sürece gider (ör. kullanıcı "Tekrar dene").
  await assert.rejects(pool.run('read-model-query', {}, { estimatedBytes: 2500 * MiB }), { code: 'COMPUTE_JOB_TOO_LARGE' });
  assert.equal(ran, 0);
  assert.deepEqual(inner.calls, ['read-model-query', 'read-model-query']);
  assert.equal(pool.stats().localFallback, false);
  assert.match(logs[0], /worker-out-of-memory pool=lane task=read-model-query estimatedMiB=2500 budgetMiB=3072/);
});

test('a budget rejection is logged with the estimate and the budget', async () => {
  const logs = [];
  const pool = lanes.withLocalFallback(fakeInner(() => Promise.reject(preflight()), 1024 * MiB), { label: 'lane', log: line => logs.push(line), runLocal: async () => {} });
  await assert.rejects(pool.run('read-model-query', {}, { estimatedBytes: 2600 * MiB }), { code: 'COMPUTE_JOB_TOO_LARGE' });
  assert.deepEqual(logs, ['[READ_MODEL] job-too-large pool=lane task=read-model-query estimatedMiB=2600 budgetMiB=1024']);
});

test('the Orders query lane follows the pool isolation mode', async () => {
  const run = async poolOptions => {
    let ran = 0;
    const lane = lanes.createQueryLanePool({ poolOptions, idleMs: 60000, createPool: () => fakeInner(() => Promise.reject(oom())), runLocal: async () => { ran++; return {}; }, headroom: () => 8 * GiB, log() {} });
    try { await lane.run('read-model-query', {}, { estimatedBytes: 64 * MiB, ownerKey: 'read-model' }); } catch (_) {}
    await lane.close();
    return ran;
  };
  assert.equal(await run({ WorkerClass: ProcessWorker, memoryBudgetBytes: 3072 * MiB }), 0, 'process lane never runs on the server thread');
  assert.equal(await run({ memoryBudgetBytes: 1024 * MiB }), 1, 'thread lane keeps the 8.0.30 local fallback');
});
