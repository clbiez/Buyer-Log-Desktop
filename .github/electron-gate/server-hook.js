'use strict';
// Windows/Electron kapısı ölçüm kancası (CI-only; ürün paketine girmez).
// Kapı, backend ortamına NODE_OPTIONS="--require <bu dosya>" ekler. Yalnız server.js ana
// iş parçacığında etkindir: 1 sn bellek (RSS, tepe RSS = process.resourceUsage().maxRSS,
// V8 heap ve heap sınırı), read-model işçi (iş parçacığı veya ayrı süreç) oluşturma/çıkış,
// iş sonucu retainedBytes ve aktarım yükü (gidiş-dönüş − yürütme, giriş/çıkış bayt),
// 5 sn havuz/şerit stats() anlık görüntüsü. Date, zamanlayıcı veya ürün mantığı yaması yok.
const fs = require('fs');
const v8 = require('v8');
const wt = require('worker_threads');
const Module = require('module');

const LOG = process.env.BUYER_LOG_GATE_HOOK_LOG || '';
const write = record => { try { fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...record }) + '\n'); } catch (_) { /* ölçüm sunucuyu durduramaz */ } };

if (wt.isMainThread && LOG && /server\.js$/i.test(process.argv[1] || '')) {
  write({ ev: 'hook', pid: process.pid, node: process.versions.node, electron: process.versions.electron || null, heapLimitMb: Math.round(v8.getHeapStatistics().heap_size_limit / 1048576), execArgv: process.execArgv });
  const { performance } = require('perf_hooks');
  // Mesajdaki ikili yük (ArrayBuffer/typed array) ve uzun metin boyu; 4 düzey derinlik.
  const bytesOf = (value, depth = 0) => {
    if (value == null || depth > 4) return 0;
    if (value instanceof ArrayBuffer) return value.byteLength;
    if (ArrayBuffer.isView(value)) return value.byteLength;
    if (typeof value === 'string') return value.length;
    if (typeof value !== 'object') return 0;
    let sum = 0;
    for (const item of Array.isArray(value) ? value.slice(0, 64) : Object.values(value).slice(0, 64)) sum += bytesOf(item, depth + 1);
    return sum;
  };
  let seq = 0;
  // İş parçacığı ve ayrı süreç işçisi aynı kayıtları yazar: iş başına gönderim süresi (post),
  // gidiş-dönüş (rtt), işçinin bildirdiği yürütme (ms) ve giriş/çıkış bayt; rtt-ms aktarım yüküdür.
  const instrument = (worker, file, options, mode) => {
    if (!/read-model-worker/.test(String(file))) return;
    const wid = ++seq;
    const sent = new Map();
    write({ ev: 'spawn', wid, mode, limit: options && options.resourceLimits || null });
    worker.once('exit', code => write({ ev: 'exit', wid, mode, code }));
    worker.on('error', error => write({ ev: 'error', wid, mode, code: error && error.code, message: String(error && error.message || '').slice(0, 200) }));
    const post = worker.postMessage;
    worker.postMessage = function gatePost(message, transferList) {
      const at = performance.now();
      const inBytes = (Array.isArray(transferList) ? transferList : []).reduce((n, b) => n + (Number(b && b.byteLength) || 0), 0) || bytesOf(message && message.payload);
      const out = post.call(this, message, transferList);
      if (message && message.type === 'run' && message.id != null) sent.set(message.id, { at, post: performance.now() - at, inBytes });
      return out;
    };
    worker.on('message', message => {
      if (!message || message.type !== 'result') return;
      const m = message.metrics || {};
      const s = message.id != null ? sent.get(message.id) : null;
      if (s) sent.delete(message.id);
      write({ ev: 'result', wid, mode, ok: message.ok, code: message.error && message.error.code, retained: m.retainedBytes, ms: Math.round(m.executionMs || 0),
        rtt: s ? Math.round(performance.now() - s.at) : null, post: s ? Math.round(s.post) : null, inBytes: s ? s.inBytes : null, outBytes: bytesOf(message) });
    });
  };
  const RealWorker = wt.Worker;
  wt.Worker = class GateWorker extends RealWorker {
    constructor(file, options) { super(file, options); instrument(this, file, options, 'thread'); }
  };
  const pools = {};
  const originalLoad = Module._load;
  Module._load = function gateLoad(request) {
    const out = originalLoad.apply(this, arguments);
    if (/read-model-pool$/.test(request) && out && !out.__gateHooked && typeof out.getReadModelPool === 'function') {
      out.__gateHooked = true;
      for (const [key, name] of [['getReadModelPool', 'main'], ['getReadModelQueryLanePool', 'lane']]) {
        const get = out[key];
        if (typeof get !== 'function') continue;
        out[key] = (...args) => { const pool = get(...args); pools[name] = pool; return pool; };
      }
    }
    if (/process-worker$/.test(request) && out && !out.__gateHooked && typeof out.ProcessWorker === 'function') {
      out.__gateHooked = true;
      const RealProcessWorker = out.ProcessWorker;
      out.ProcessWorker = class GateProcessWorker extends RealProcessWorker {
        constructor(file, options) { super(file, options); instrument(this, file, options, 'process'); }
      };
    }
    return out;
  };
  setInterval(() => {
    const m = process.memoryUsage();
    const h = v8.getHeapStatistics();
    write({ ev: 'mem', rss: m.rss, maxRss: process.resourceUsage().maxRSS * 1024, heapUsed: m.heapUsed, heapTotal: m.heapTotal, heapLimit: h.heap_size_limit, ext: m.external, ab: m.arrayBuffers });
  }, 1000).unref();
  setInterval(() => {
    const record = { ev: 'pool' };
    for (const [name, pool] of Object.entries(pools)) {
      try {
        const s = pool.stats();
        record[name] = { workers: s.workerCount, active: s.activeWorkers, pending: s.pending, retained: s.retainedWorkerBytes, reserved: s.reservedBytes, budget: s.memoryBudgetBytes, completed: s.completed, failed: s.failed, rejected: s.rejected };
      } catch (_) { /* stats yoksa atlanır */ }
    }
    write(record);
  }, 5000).unref();
}
