'use strict';
/* İşçi dosyasının mesaj kanalı: worker_threads içinde parentPort; ayrı süreç
   işçisinde (lib/process-worker.js, BL_PROCESS_WORKER=1) IPC. Aynı dosya iki
   modda da değişmeden çalışır. Ana iş parçacığında (test, yerel geri dönüş)
   parentPort null'dır. */
const threads = require('node:worker_threads');

function processPort() {
  return {
    on(event, listener) { if (event === 'message') process.on('message', listener); return this; },
    postMessage(message) { if (process.connected) process.send(message); },
  };
}

const inProcessWorker = threads.isMainThread && process.env.BL_PROCESS_WORKER === '1' && typeof process.send === 'function';
const parentPort = threads.parentPort || (inProcessWorker ? processPort() : null);
const threadId = inProcessWorker ? process.pid : threads.threadId;
let workerData = threads.workerData;
if (inProcessWorker) { try { workerData = JSON.parse(process.env.BL_PROCESS_WORKER_DATA || 'null'); } catch (_) { workerData = null; } }

module.exports = { parentPort, threadId, workerData, inProcessWorker };
