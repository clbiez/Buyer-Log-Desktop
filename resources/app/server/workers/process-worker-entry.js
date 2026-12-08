'use strict';
/* lib/process-worker.js çocuk süreç girişi. Hedef işçi dosyası
   lib/worker-port.js üzerinden mesajlaşır (iş parçacığında parentPort,
   burada IPC). Ana süreç kapanır/ölürse IPC kopar: çocuk yetim kalmaz. */
if (typeof process.send !== 'function') throw new Error('process-worker-entry requires an IPC channel.');
process.on('disconnect', () => process.exit(0));
require(require('node:path').resolve(process.argv[2]));
