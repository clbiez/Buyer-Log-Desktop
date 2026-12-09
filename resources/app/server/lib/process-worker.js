'use strict';
/* Ayrı süreçte çalışan, worker_threads.Worker ile aynı küçük arayüzü sunan işçi
   (compute-pool `WorkerClass`).

   Neden: Electron'da (ELECTRON_RUN_AS_NODE) ana isolate ve TÜM worker_threads
   tek ~4 GB işaretçi kafesini (pointer-compression cage) paylaşır. İşçinin kendi
   resourceLimits'i yalnız kendisini sınırlar; toplam kafes dolarsa hangi isolate
   ayırırsa ayırsın süreç "JavaScript heap out of memory" (çıkış 134) ile düşer.
   Saha logu (8.0.40, 2026-12-08): okuma modeli işçileri kendi sınırını hiç aşmadığı
   hâlde ölen isolate kimi zaman 234–301 MB'lık bir işçi, kimi zaman 1,2–1,5 GB'lık
   ana iş parçacığıydı — toplam dolmuştu. Ayrı süreç kendi kafesine sahiptir:
   işçinin büyümesi sunucuyu düşüremez (dosya okuyucu aynı yolu kullanır:
   parser-process-client.js).

   Arayüz: on/once('message'|'error'|'exit'), postMessage(msg,transferList),
   terminate()→Promise, ref(), unref(), threadId (bitince -1). Aktarım listesi
   kopyalanır (advanced serileştirme: ArrayBuffer/TypedArray desteklenir).
   Bellek taşması (çocuk V8 abort: Windows 134, POSIX SIGABRT) worker_threads gibi
   ERR_WORKER_OUT_OF_MEMORY hatası olarak bildirilir; havuz bunu mevcut kapasite
   yoluna çevirir. Ana süreç ölürse IPC kopar ve çocuk kendini kapatır
   (process-worker-entry.js). */
const path = require('node:path');
const { fork } = require('node:child_process');
const { EventEmitter } = require('node:events');

const ENTRY = path.join(__dirname, '..', 'workers', 'process-worker-entry.js');

function outOfMemoryExit(code, signal) {
  return code === 134 || signal === 'SIGABRT';
}

class ProcessWorker extends EventEmitter {
  constructor(file, { workerData = null, resourceLimits = null, forkImpl = fork } = {}) {
    super();
    const mb = Number(resourceLimits && resourceLimits.maxOldGenerationSizeMb);
    this.exited = false;
    this.threadId = undefined; // lease kaydı yalnız gerçek iş parçacıklarını izler
    this.child = forkImpl(ENTRY, [path.resolve(file)], {
      serialization: 'advanced',
      execArgv: Number.isFinite(mb) && mb > 0 ? [`--max-old-space-size=${Math.floor(mb)}`] : [],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', BL_PROCESS_WORKER: '1', BL_PROCESS_WORKER_DATA: JSON.stringify(workerData == null ? null : workerData) },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      windowsHide: true,
    });
    this.child.on('message', message => this.emit('message', message));
    this.child.on('error', error => { if (!this.exited) this.emit('error', error); });
    this.child.once('exit', (code, signal) => {
      this.exited = true;
      this.threadId = -1;
      if (outOfMemoryExit(code, signal)) {
        this.emit('error', Object.assign(new Error('Ayrı süreç işçisi belleği aştı. / Process worker ran out of memory.'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }));
      }
      this.emit('exit', code == null ? 1 : code);
    });
  }
  postMessage(message) {
    if (this.exited || !this.child.connected) throw Object.assign(new Error('Process worker is not running.'), { code: 'ERR_WORKER_NOT_RUNNING' });
    this.child.send(message);
  }
  terminate() {
    if (this.exited) return Promise.resolve(0);
    return new Promise(resolve => {
      this.child.once('exit', code => resolve(code == null ? 1 : code));
      try { this.child.kill(); } catch (_) { resolve(1); }
    });
  }
  ref() { this.child.ref(); this.child.channel?.ref?.(); }
  unref() { this.child.unref(); this.child.channel?.unref?.(); }
}

module.exports = { ProcessWorker, outOfMemoryExit, ENTRY };
