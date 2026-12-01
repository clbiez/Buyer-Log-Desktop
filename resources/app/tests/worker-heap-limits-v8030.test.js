'use strict';
/* Saha regresyonu (8.0.29, 16 GB RAM): gözetmen sunucuya `--max-old-space-size`
   veriyordu. Bu V8 bayrağı süreç geneldir ve bütün worker_threads isolate'larının
   resourceLimits.maxOldGenerationSizeMb sınırını ezer: işçiler kendi sınırları yerine
   4 GB'a büyüyor, Electron'un ana süreç + işçiler için ORTAK ~4 GB heap alanını
   dolduruyor ve sunucu "JavaScript heap out of memory" (çıkış 134) ile çöküyordu.
   Ana isolate kurulduktan sonra bayrak sıfırlanır: ana süreç sınırını korur, sonra
   açılan işçiler kendi sınırlarını yeniden uygular. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { releaseProcessHeapFlag } = require('../server/lib/worker-heap-limits');

const LIB = path.join(__dirname, '..', 'server', 'lib', 'worker-heap-limits.js');
const probe = release => `
  ${release ? `require(${JSON.stringify(LIB)}).releaseProcessHeapFlag();` : ''}
  const v8 = require('v8'), { Worker } = require('worker_threads');
  const worker = new Worker("const v8=require('v8');require('worker_threads').parentPort.postMessage(v8.getHeapStatistics().heap_size_limit)", { eval: true, resourceLimits: { maxOldGenerationSizeMb: 64 } });
  worker.on('message', limit => { console.log(JSON.stringify({ main: v8.getHeapStatistics().heap_size_limit, worker: limit })); worker.terminate(); });
`;
function run(release, { flag = true, nodeOptions = '' } = {}) {
  const env = { ...process.env, NODE_OPTIONS: nodeOptions };
  const out = spawnSync(process.execPath, [...(flag ? ['--max-old-space-size=512'] : []), '-e', probe(release)], { env, encoding: 'utf8', timeout: 60000 });
  assert.equal(out.status, 0, out.stderr);
  const MB = 1048576, value = JSON.parse(out.stdout.trim().split('\n').pop());
  return { main: Math.round(value.main / MB), worker: Math.round(value.worker / MB) };
}

test('without the release the process-wide heap flag overrides worker resourceLimits (the field defect)', () => {
  const { worker } = run(false);
  assert.ok(worker > 400, `worker limit ${worker} MB should follow the 512 MB process flag`);
});

test('releasing the flag keeps the main isolate limit and restores worker resourceLimits', () => {
  const { main, worker } = run(true);
  assert.ok(main >= 512, `main limit ${main} MB must keep the policy budget`);
  assert.ok(worker < 200, `worker limit ${worker} MB must follow its 64 MB resourceLimits`);
});

test('a heap flag inherited through NODE_OPTIONS is released the same way', () => {
  const { main, worker } = run(true, { flag: false, nodeOptions: '--max-old-space-size=512' });
  assert.ok(main >= 512 && worker < 200, JSON.stringify({ main, worker }));
});

// Zincir kanıtı (ayırt edici kanıt yukarıdaki sınır testleridir): gerçek havuz işçisi kendi
// sınırını aşınca ERR_WORKER_OUT_OF_MEMORY → COMPUTE_JOB_TOO_LARGE + workerOutOfMemory döner,
// okuma modeli/compute geri dönüşleri bunu bekler; süreç ayakta kalır.
test('end to end: a real pool worker over its own limit is contained and reported as workerOutOfMemory', t => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-worker-oom-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const workerFile = path.join(dir, 'grow.js');
  fs.writeFileSync(workerFile, "require('worker_threads').parentPort.on('message',()=>{const keep=[];for(;;)keep.push(new Array(1e5).fill({a:1}));});");
  const pool = path.join(__dirname, '..', 'server', 'lib', 'compute-pool.js');
  const script = `
    require(${JSON.stringify(LIB)}).releaseProcessHeapFlag();
    const { createComputePool } = require(${JSON.stringify(pool)});
    const p = createComputePool({ workerFile: ${JSON.stringify(workerFile)}, maxWorkers: 1, maxOldGenerationSizeMb: 48, memoryBudgetBytes: 256 * 1048576 });
    p.run('grow', {}, { ownerKey: 'x', generation: '1', estimatedBytes: 1048576 })
      .then(() => console.log('resolved'), error => console.log(JSON.stringify({ code: error.code, oom: error.workerOutOfMemory === true })))
      .finally(() => p.close());`;
  const out = spawnSync(process.execPath, ['--max-old-space-size=1024', '-e', script], { env: { ...process.env, NODE_OPTIONS: '' }, encoding: 'utf8', timeout: 120000 });
  assert.equal(out.status, 0, out.stderr.slice(-800));
  assert.deepEqual(JSON.parse(out.stdout.trim().split('\n').pop()), { code: 'COMPUTE_JOB_TOO_LARGE', oom: true });
});

test('no flag means nothing to release', () => {
  const calls = [];
  assert.equal(releaseProcessHeapFlag({ execArgv: [], nodeOptions: '', setFlags: flag => calls.push(flag) }), false);
  assert.equal(releaseProcessHeapFlag({ execArgv: ['--max-old-space-size=4096'], nodeOptions: '', setFlags: flag => calls.push(flag) }), true);
  assert.deepEqual(calls, ['--max-old-space-size=0']);
});

test('server.js releases the flag right after the update-trial fence, before any module can start a worker', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf8');
  const code = source.split('\n').filter(line => line.trim() && !line.trim().startsWith('//'));
  // Güncelleme denemesi çiti ilk satırdır (update-trial-backend.test.js); işçi açmaz.
  assert.equal(code[0], "require('./lib/update-trial-backend').waitForTrialBackend();");
  assert.equal(code[1], "require('./lib/worker-heap-limits').releaseProcessHeapFlag();");
});
