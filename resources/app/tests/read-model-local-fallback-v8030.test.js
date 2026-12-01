'use strict';
/* 8.0.30: okuma modeli işçisinin heap sınırı artık gerçekten uygulanıyor
   (worker-heap-limits). Sınıra sığmayan veri kümesinde işçi ERR_WORKER_OUT_OF_MEMORY
   ile durur; eskiden süreç çökerdi, sınır uygulanınca da CP/Siparişler pencereleri
   boş kalırdı. Havuz aynı görevi sunucu iş parçacığında sürdürür ve yerel kalır. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { withLocalFallback } = require('../server/lib/read-model/read-model-pool');

const roomy = () => 8 * 1024 ** 3;
const oom = () => Object.assign(new Error('İşlem bellek bütçesine sığmıyor.'), { code: 'COMPUTE_JOB_TOO_LARGE', workerOutOfMemory: true });
function fakeInner(behaviour) {
  const calls = [];
  return { calls, run(task, payload, options = {}) {
    calls.push(task);
    // Gerçek havuz gibi: transferList'teki tampon işçiye taşınır (ayrılır).
    if (options.transferList?.length) structuredClone(options.transferList, { transfer: options.transferList });
    return behaviour(task, payload, options);
  }, closed: 0, stats: () => ({ workerCount: 1, pending: 0, activeWorkers: 0 }), setGeneration() {}, async close() { this.closed++; } };
}

test('a worker out-of-memory runs the same task on the server thread with the transferred bytes restored', async () => {
  const inner = fakeInner(() => Promise.reject(oom()));
  const local = [], logs = [];
  const pool = withLocalFallback(inner, { label: 'main', headroom: roomy, log: line => logs.push(line), runLocal: async (task, payload) => {
    local.push([task, Array.from(new Uint8Array(payload.cp.buffer)), payload.datasetKey]);
    return { body: '{"ok":1}' };
  } });
  const bytes = Uint8Array.from([1, 2, 3, 4]);
  const lease = await pool.run('read-model-overview', { datasetKey: 'k', cp: { buffer: bytes.buffer, datasetKey: 'cp' } }, { transferList: [bytes.buffer] });
  assert.equal(bytes.buffer.byteLength, 0, 'original buffer was transferred to the worker');
  assert.deepEqual(local, [['read-model-overview', [1, 2, 3, 4], 'k']]);
  assert.equal(lease.value.body, '{"ok":1}');
  assert.equal(lease.metrics.fallbackReason, 'READ_MODEL_WORKER_OUT_OF_MEMORY');
  assert.equal(logs.length, 1);
  assert.equal(pool.stats().localFallback, true);
});

test('after the first out-of-memory the pool stays local and does not reload the worker', async () => {
  const inner = fakeInner(() => Promise.reject(oom()));
  const pool = withLocalFallback(inner, { headroom: roomy, log() {}, runLocal: async task => ({ task }) });
  await pool.run('read-model-query', {});
  await pool.run('read-model-query', {});
  await pool.run('read-model-cp-query', {});
  assert.deepEqual(inner.calls, ['read-model-query']);
  assert.equal(pool.stats().localRuns, 3);
});

test('other failures are not masked and keep the worker path', async () => {
  const inner = fakeInner(() => Promise.reject(Object.assign(new Error('x'), { code: 'COMPUTE_JOB_TOO_LARGE' })));
  let ran = 0;
  const pool = withLocalFallback(inner, { log() {}, runLocal: async () => { ran++; } });
  await assert.rejects(pool.run('read-model-query', {}), { code: 'COMPUTE_JOB_TOO_LARGE' });
  const timeout = withLocalFallback(fakeInner(() => Promise.reject(Object.assign(new Error('t'), { code: 'COMPUTE_TIMEOUT' }))), { log() {}, runLocal: async () => { ran++; } });
  await assert.rejects(timeout.run('read-model-query', {}), { code: 'COMPUTE_TIMEOUT' });
  assert.equal(ran, 0);
  assert.equal(pool.stats().localFallback, false);
});

test('a cancelled request is not started locally', async () => {
  const pool = withLocalFallback(fakeInner(() => Promise.reject(oom())), { headroom: roomy, log() {}, runLocal: async () => 'ran' });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(pool.run('read-model-query', {}, { signal: controller.signal }), { code: 'COMPUTE_ABORTED' });
});

test('the real worker module runs locally and keeps the missing-dataset protocol', async () => {
  const worker = require('../server/lib/read-model/read-model-worker');
  assert.deepEqual(await worker.runTask('read-model-query', { datasetKey: 'absent-' + Date.now() }), { missing: true });
  assert.deepEqual(await worker.runTask('health', {}), { ok: true });
});

// Bağımsız inceleme (8.0.30): ana süreç ortak ~4 GB alanı işçilerle paylaşır; yer yoksa iş ana sürece
// alınmaz (çökme yerine kontrollü 413), taşan işçi bırakılır, yerel hatalar işçi yoluyla aynı biçimdedir.
test('without main-heap headroom the overflowed job fails cleanly instead of risking the shared heap', async () => {
  let ran = 0;
  const pool = withLocalFallback(fakeInner(() => Promise.reject(oom())), { headroom: () => 900 * 1024 * 1024, log() {}, runLocal: async () => { ran++; } });
  await assert.rejects(pool.run('read-model-cp-computed', {}, { estimatedBytes: 512 * 1024 * 1024 }), { code: 'COMPUTE_JOB_TOO_LARGE', statusCode: 413 });
  assert.equal(ran, 0);
  // Küçük bir iş sığarsa yine yerelde çalışır.
  await pool.run('read-model-query', {}, { estimatedBytes: 16 * 1024 * 1024 });
  assert.equal(ran, 1);
});

test('the overflowed worker pool is closed once its in-flight jobs settle', async () => {
  let release;
  const inner = fakeInner(task => task === 'slow' ? new Promise((_, reject) => { release = () => reject(new Error('later')); }) : Promise.reject(oom()));
  const pool = withLocalFallback(inner, { headroom: roomy, log() {}, runLocal: async () => ({}) });
  const slow = pool.run('slow', {}).catch(() => null);
  await pool.run('read-model-query', {});
  assert.equal(inner.closed, 0, 'a job still runs on the worker');
  release(); await slow; await new Promise(setImmediate);
  assert.equal(inner.closed, 1);
  await pool.close(); assert.equal(inner.closed, 1, 'close is not repeated');
});

test('local task errors keep the worker contract and local work counts as busy', async () => {
  let finish;
  const pool = withLocalFallback(fakeInner(() => Promise.reject(oom())), { headroom: roomy, log() {}, runLocal: async task => {
    if (task === 'boom') throw new Error('internal detail /secret/path');
    await new Promise(resolve => { finish = resolve; }); return {};
  } });
  await assert.rejects(pool.run('boom', {}), error => error.code === 'COMPUTE_WORKER_FAILED' && !/secret/.test(error.message));
  const running = pool.run('wait', {});
  await new Promise(setImmediate);
  assert.equal(pool.stats().activeWorkers, 1);
  finish(); await running;
  assert.equal(pool.stats().activeWorkers, 0);
});
