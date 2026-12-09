'use strict';
/* İşçi dosyasının mesaj kanalı: worker_threads içinde parentPort; ayrı süreç
   işçisinde (lib/process-worker.js, BL_PROCESS_WORKER=1) IPC. Aynı dosya iki
   modda da değişmeden çalışır. Ana iş parçacığında (test, yerel geri dönüş)
   parentPort null'dır. */
const threads = require('node:worker_threads');

/* Ebeveyn (lib/process-worker.js) büyük tamponları geçici dosyaya yazıp
   {__blIpcFile, byteLength} işaretçisi gönderir: burada okunur, dosya silinir. */
const HANDOFF_KEY = '__blIpcFile';
function restoreLarge(value, depth) {
  if (!value || typeof value !== 'object' || depth > 4 || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value;
  if (typeof value[HANDOFF_KEY] === 'string') {
    const fs = require('node:fs');
    const file = value[HANDOFF_KEY], data = fs.readFileSync(file);
    try { fs.unlinkSync(file); } catch (_) { /* ebeveyn de silebilir */ }
    return data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data.buffer : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  }
  if (Array.isArray(value)) { for (let i = 0; i < value.length; i++) value[i] = restoreLarge(value[i], depth + 1); return value; }
  for (const key of Object.keys(value)) value[key] = restoreLarge(value[key], depth + 1);
  return value;
}

function processPort() {
  return {
    on(event, listener) { if (event === 'message') process.on('message', message => listener(restoreLarge(message, 0))); return this; },
    postMessage(message) { if (process.connected) process.send(message); },
  };
}

const inProcessWorker = threads.isMainThread && process.env.BL_PROCESS_WORKER === '1' && typeof process.send === 'function';
const parentPort = threads.parentPort || (inProcessWorker ? processPort() : null);
const threadId = inProcessWorker ? process.pid : threads.threadId;
let workerData = threads.workerData;
if (inProcessWorker) { try { workerData = JSON.parse(process.env.BL_PROCESS_WORKER_DATA || 'null'); } catch (_) { workerData = null; } }

module.exports = { parentPort, threadId, workerData, inProcessWorker };
