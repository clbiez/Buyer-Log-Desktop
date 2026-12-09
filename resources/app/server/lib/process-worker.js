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
   (process-worker-entry.js).

   Büyük tamponlar (≥ HANDOFF_MIN_BYTES; okuma modeli projeksiyonu, FOB sonrası
   paketi) IPC borusundan değil geçici dosyadan gider: worker_threads'te
   transferList sıfır kopyaydı; boruda tampon serileştirilip parça parça okunur.
   Windows kapısında (2026-12-08) süreç modu Siparişler soak'ında +%33 yavaştı.
   Mesajdaki tampon {__blIpcFile} işaretçisine çevrilir; çocuk dosyayı okuyup
   siler (worker-port.js). Çocuk okumadan ölürse ebeveyn sonuçta/çıkışta siler. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { EventEmitter } = require('node:events');

const ENTRY = path.join(__dirname, '..', 'workers', 'process-worker-entry.js');
const HANDOFF_MIN_BYTES = 1024 * 1024;
const HANDOFF_DIR = path.join(os.tmpdir(), 'buyerlog-ipc');
const HANDOFF_KEY = '__blIpcFile';
let handoffSeq = 0;

/* Mesajdaki (en çok 4 düzey iç içe düz nesne/dizi) aktarım listesi tamponlarını
   dosya işaretçisine çevirir; asıl mesaj değiştirilmez (kopyalanan yol). */
function replaceLarge(value, large, depth) {
  if (value instanceof ArrayBuffer) return large.has(value) ? large.get(value) : value;
  if (depth >= 4 || !value || typeof value !== 'object' || ArrayBuffer.isView(value)) return value;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map(item => { const next = replaceLarge(item, large, depth + 1); if (next !== item) changed = true; return next; });
    return changed ? out : value;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype) return value;
  let out = null;
  for (const key of Object.keys(value)) {
    const next = replaceLarge(value[key], large, depth + 1);
    if (next !== value[key]) { if (!out) out = { ...value }; out[key] = next; }
  }
  return out || value;
}
function unlinkQuiet(file) { try { fs.unlinkSync(file); } catch (_) { /* çocuk zaten sildi */ } }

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
    this.fileHandoffs = 0;
    this.handoffFiles = new Map(); // mesaj kimliği → bu mesajla yazılan geçici dosyalar
    this.child.on('message', message => {
      if (message && message.id != null && this.handoffFiles.has(message.id)) { this.handoffFiles.get(message.id).forEach(unlinkQuiet); this.handoffFiles.delete(message.id); }
      this.emit('message', message);
    });
    this.child.on('error', error => { if (!this.exited) this.emit('error', error); });
    this.child.once('exit', (code, signal) => {
      this.exited = true;
      this.threadId = -1;
      for (const files of this.handoffFiles.values()) files.forEach(unlinkQuiet);
      this.handoffFiles.clear();
      if (outOfMemoryExit(code, signal)) {
        this.emit('error', Object.assign(new Error('Ayrı süreç işçisi belleği aştı. / Process worker ran out of memory.'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }));
      }
      this.emit('exit', code == null ? 1 : code);
    });
  }
  postMessage(message, transferList) {
    if (this.exited || !this.child.connected) throw Object.assign(new Error('Process worker is not running.'), { code: 'ERR_WORKER_NOT_RUNNING' });
    const large = new Map(), files = [];
    for (const buffer of Array.isArray(transferList) ? transferList : []) {
      if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < HANDOFF_MIN_BYTES || large.has(buffer)) continue;
      if (!files.length) fs.mkdirSync(HANDOFF_DIR, { recursive: true });
      const file = path.join(HANDOFF_DIR, `${process.pid}-${this.child.pid}-${++handoffSeq}.bin`);
      try { fs.writeFileSync(file, Buffer.from(buffer)); } catch (_) { unlinkQuiet(file); continue; } // yazılamazsa boruya düşer
      files.push(file);
      large.set(buffer, { [HANDOFF_KEY]: file, byteLength: buffer.byteLength });
    }
    if (!files.length) { this.child.send(message); return; }
    this.fileHandoffs += files.length;
    const key = message && message.id != null ? message.id : Symbol('handoff');
    this.handoffFiles.set(key, files);
    try { this.child.send(replaceLarge(message, large, 0)); } catch (error) { files.forEach(unlinkQuiet); this.handoffFiles.delete(key); throw error; }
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

module.exports = { ProcessWorker, outOfMemoryExit, ENTRY, HANDOFF_MIN_BYTES, HANDOFF_DIR, HANDOFF_KEY };
