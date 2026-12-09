'use strict';
// lib/process-worker.js testi için küçük işçi: 'grow' görevi heap'i taşana kadar büyütür.
const { parentPort, threadId, workerData } = require('../../server/lib/worker-port');
parentPort.on('message', message => {
  if (!message || message.type !== 'run') return;
  if (message.task === 'grow') { const keep = []; for (;;) keep.push(new Array(1e5).fill(keep.length)); }
  const bytes = message.payload && message.payload.buffer ? message.payload.buffer.byteLength : 0;
  parentPort.postMessage({ type: 'result', id: message.id, ok: true, value: { pid: process.pid, threadId, workerData, bytes }, metrics: { threadId, executionMs: 0, retainedBytes: 0, outputBytes: 64 } });
});
