'use strict';
// lib/process-worker.js testi için küçük işçi: 'grow' görevi heap'i taşana kadar büyütür.
const { parentPort, threadId, workerData } = require('../../server/lib/worker-port');
parentPort.on('message', message => {
  if (!message || message.type !== 'run') return;
  if (message.task === 'grow') { const keep = []; for (;;) keep.push(new Array(1e5).fill(keep.length)); }
  const buffer = message.payload && message.payload.buffer;
  const bytes = buffer ? buffer.byteLength : 0;
  // İçerik denetimi: her 4096. bayt toplanır (dosya ile aktarımda içerik bozulmamalı).
  let sum = 0; if (buffer instanceof ArrayBuffer) { const view = new Uint8Array(buffer); for (let i = 0; i < view.length; i += 4096) sum += view[i]; }
  const isArrayBuffer = buffer instanceof ArrayBuffer, nested = message.payload && message.payload.nested && message.payload.nested.side;
  parentPort.postMessage({ type: 'result', id: message.id, ok: true, value: { pid: process.pid, threadId, workerData, bytes, sum, isArrayBuffer, nestedBytes: nested ? nested.byteLength : 0 }, metrics: { threadId, executionMs: 0, retainedBytes: 0, outputBytes: 64 } });
});
