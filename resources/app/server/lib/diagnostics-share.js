'use strict';

/* Tanı paylaşımı: her cihaz kendi performans/hata loglarının sınırlı ve
   maskelenmiş kuyruğunu ortak sync klasörüne yayımlar; Moderatör tüm
   cihazlarınkini tek ZIP olarak indirir.

   Yazım düzeni (docs/ai/SHARED_FOLDER_WRITERS.md):
     <hub>/BUYER_LOG_SYNC/diagnostics/<enc(deviceId)>/
       backend.log.gz, desktop.log.gz, server-error.log.gz  — maskelenmiş kuyruk
       attachments/<issueId>-<n>.png|jpg                     — "Sorun Bildir" ekran görüntüleri
       summary.json                                          — makine-okunur özet (en son yazılır)
   Klasörün tek yazarı o deviceId'ye sahip kurulumdur (sağlık raporu deseni).
   Kira gerekmez; her dosya geçici ad + doğrulama + rename ile yayımlanır.

   Sınırlar: iş verisi taşımaz, sync'e katılmaz, hatası sync'i başarısız
   saymaz. Cihaz başına en fazla ~2 MB ham log okunur; çıktı gzip'lidir.
   Kullanıcı paylaşımı kapatınca kendi klasörü silinir.

   Ekran görüntüleri: kullanıcının bildirime kendi eklediği PNG/JPEG'lerdir;
   maskelenemez, bu yüzden pencere bunu açıkça yazar. Önce yerelde
   (<localData>/diagnostics-attachments) bildirimle birlikte saklanır, paylaşım
   açıkken cihaz klasörüne yalnız eksik olanlar kopyalanır (dosyalar değişmez).
   Cihaz başına bayt bütçesi aşılınca en eski bildirimin görüntüleri düşer. */

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { promisify } = require('util');
const { redactSecrets } = require('../../shared/secret-redaction');
const { replaceFileWithRetry } = require('./shared-file-transaction');
const hubDirent = require('./hub-dirent');

const gzip = promisify(zlib.gzip);
const SCHEMA_VERSION = 1;
const DIAGNOSTICS_DIR = 'diagnostics';
const LOG_LIMITS = Object.freeze({ backend: 1536 * 1024, desktop: 256 * 1024, serverError: 256 * 1024 });
const LOG_FILES = Object.freeze({ backend: 'backend.log.gz', desktop: 'desktop.log.gz', serverError: 'server-error.log.gz' });
const SUMMARY_FILE = 'summary.json';
const BUNDLE_FILES = Object.freeze([SUMMARY_FILE, LOG_FILES.backend, LOG_FILES.desktop, LOG_FILES.serverError]);
const MAX_SHARED_FILE_BYTES = 8 * 1024 * 1024;
const MAX_SUMMARY_BYTES = 1024 * 1024;
const MAX_BUNDLE_BYTES = 192 * 1024 * 1024;
const MAX_BUNDLE_DEVICES = 500;
const MAX_ISSUES = 20;
const MAX_NOTE_CHARS = 1000;
const DEFAULT_PERIOD_MS = 60 * 60 * 1000;
const DEFAULT_START_DELAY_MS = 15000;
const DEFAULT_STARTUP_MIN_INTERVAL_MS = 10 * 60 * 1000;
const ISSUE_MIN_INTERVAL_MS = 30000;
const NETWORK_TIMEOUT_MS = 30000;
const ATTACHMENTS_DIR = 'attachments';
const LOCAL_ATTACHMENTS_DIR = 'diagnostics-attachments';
const MAX_ISSUE_ATTACHMENTS = 3;
const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const MAX_DEVICE_ATTACHMENT_BYTES = 16 * 1024 * 1024;
const MAX_BUNDLE_ATTACHMENT_BYTES = 64 * 1024 * 1024;
// Yavaş ortak klasörde ek süre: en az ~256 KB/sn varsayılır.
const ATTACHMENT_MIN_BYTES_PER_SEC = 256 * 1024;
const ATTACHMENT_NAME_RE = /^[a-f0-9]{8}-[1-9]\.(?:png|jpg)$/;
const ATTACHMENT_TYPES = Object.freeze({ png: 'image/png', jpg: 'image/jpeg' });
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/* ---------- Maskeleme ---------- */

function escapeRegExp(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
// Bir klasör yolu log içinde hem "\" hem "/" ile geçebilir; ikisi de aynı belirteçle değişir.
function pathPattern(value) {
  const parts = String(value || '').replace(/[\\/]+$/, '').split(/[\\/]+/).filter(Boolean).map(escapeRegExp);
  if (!parts.length) return null;
  const lead = /^[\\/]{2}/.test(String(value)) ? '[\\\\/]{2}' : /^[\\/]/.test(String(value)) ? '[\\\\/]' : '';
  return lead + parts.join('[\\\\/]+');
}
function createRedactor({ userName = '', hostName = '', paths = [] } = {}) {
  const pathRules = paths
    .filter(item => item && item.value && String(item.value).length >= 4)
    .sort((a, b) => String(b.value).length - String(a.value).length)
    .map(item => ({ re: new RegExp(pathPattern(item.value), 'gi'), token: item.token }))
    .filter(rule => rule.re.source !== '(?:)');
  const literal = (value, token) => {
    const text = String(value || '').trim();
    // Kısa adlar ("pc", "ali") sıradan kelimeleri bozmasın diye yalnız sözcük sınırında ve 3+ karakterde.
    if (text.length < 3) return null;
    return { re: new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(text)}(?=$|[^\\p{L}\\p{N}_])`, 'giu'), token };
  };
  const literals = [literal(userName, '<user>'), literal(hostName, '<host>')].filter(Boolean);
  return function redact(input) {
    let text = String(input == null ? '' : input);
    for (const rule of pathRules) text = text.replace(rule.re, rule.token);
    text = text
      // Windows kullanıcı profili ve Unix ev klasörü: kullanıcı adı yol içinde kalmaz.
      .replace(/([A-Za-z]:[\\/]+(?:Users|Documents and Settings)[\\/]+)[^\\/\s"'<>|?*:]+/gi, '$1<user>')
      .replace(/(\/(?:home|Users)\/)[^/\s"'<>]+/g, '$1<user>')
      // UNC sunucu adı (\\sunucu\paylaşım) iç ağ bilgisidir.
      .replace(/\\\\[A-Za-z0-9._-]+(?=\\)/g, '\\\\<server>')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
      // Loopback dışındaki IPv4 adresleri.
      .replace(/\b(?!127\.)(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>');
    for (const rule of literals) text = text.replace(rule.re, (_, lead) => `${lead}${rule.token}`);
    return redactSecrets(text);
  };
}

/* ---------- Log kuyruğu ---------- */

async function readTail(file, maxBytes) {
  let handle;
  try { handle = await fsp.open(file, 'r'); }
  catch (error) { if (error && error.code === 'ENOENT') return { text: '', bytes: 0, size: 0, truncated: false, missing: true }; throw error; }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { text: '', bytes: 0, size: 0, truncated: false, missing: true };
    const length = Math.min(stat.size, Math.max(0, maxBytes));
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const { bytesRead } = await handle.read(buffer, read, length - read, stat.size - length + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    let text = buffer.subarray(0, read).toString('utf8');
    const truncated = stat.size > length;
    // Kesilen ilk satır (ve olası yarım UTF-8 karakteri) atılır.
    if (truncated) { const newline = text.indexOf('\n'); text = newline >= 0 ? text.slice(newline + 1) : ''; }
    return { text, bytes: Buffer.byteLength(text), size: stat.size, truncated, missing: false };
  } finally { await handle.close(); }
}
// Döndürülmüş log (.1) da okunur: yeni oturum dosyası kısaysa önceki çökmenin izi .1'dedir.
async function readLogWithRotation(file, maxBytes) {
  const current = await readTail(file, maxBytes);
  const remaining = maxBytes - current.bytes;
  if (remaining < 4096 || (current.truncated && !current.missing)) return { ...current, files: current.missing ? 0 : 1 };
  const previous = await readTail(file + '.1', remaining).catch(() => ({ text: '', bytes: 0, missing: true }));
  if (previous.missing || !previous.text) return { ...current, files: current.missing ? 0 : 1 };
  const separator = previous.text.endsWith('\n') ? '' : '\n';
  const text = previous.text + separator + current.text;
  return { text, bytes: Buffer.byteLength(text), size: (current.size || 0) + (previous.size || 0), truncated: Boolean(previous.truncated), missing: current.missing && previous.missing, files: (current.missing ? 0 : 1) + 1 };
}

/* ---------- Log analizi (yalnız sayılar) ---------- */

const ISO_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/;
const STARTUP_MARKS = new Set(['SERVER_READY', 'LOCAL_DB_READY', 'UI_FIRST_RENDER', 'UI_READY', 'STARTUP_CLIENT_REPORT_RECEIVED']);
function bump(map, key) { map[key] = (map[key] || 0) + 1; }
function topEntries(map, limit) {
  return Object.fromEntries(Object.entries(map).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit));
}
function createLogAnalyzer() {
  const out = {
    lines: 0, firstAt: null, lastAt: null, desktopSessions: 0, serverStarts: 0,
    oom: 0, serverExitCodes: {}, backendExitCodes: {}, watchdogGaveUp: 0,
    stalls: { count: 0, maxBlockedMs: 0, totalBlockedMs: 0, over10s: 0 },
    heapPressure: 0, maxHeapUsedMb: 0, heapLimitMb: null, maxRssMb: 0,
    runtimeErrors: {}, issueMarkers: 0, lastLocalDbSections: null, startups: [],
  };
  let startup = null;
  function addLine(line) {
    if (!line) return;
    out.lines++;
    const stampMatch = line.charCodeAt(0) === 91 /* [ */ || line.startsWith('=====') ? ISO_RE.exec(line.slice(0, 80)) : null;
    if (stampMatch) { if (!out.firstAt) out.firstAt = stampMatch[0]; out.lastAt = stampMatch[0]; }
    if (line.startsWith('=====') && line.includes('masaüstü oturumu')) { out.desktopSessions++; return; } // i18n-ignore
    if (line.startsWith('[PERF] ')) {
      const perf = /^\[PERF\] ([A-Z][A-Z0-9_]{1,63}) \+(\d+)ms/.exec(line);
      if (!perf) return;
      if (perf[1] === 'APP_BOOT_START') { startup = { at: out.lastAt }; out.startups.push(startup); if (out.startups.length > 10) out.startups.shift(); return; }
      if (startup && STARTUP_MARKS.has(perf[1]) && startup[perf[1]] == null) startup[perf[1]] = Number(perf[2]);
      return;
    }
    if (line.startsWith('[RUNTIME] ')) {
      const kind = /^\[RUNTIME\] ([a-z-]+)/.exec(line);
      const num = key => { const m = new RegExp(`\\b${key}=(\\d+)`).exec(line); return m ? Number(m[1]) : null; };
      const used = num('heapUsedMb'), rss = num('rssMb');
      if (used != null) out.maxHeapUsedMb = Math.max(out.maxHeapUsedMb, used);
      if (rss != null) out.maxRssMb = Math.max(out.maxRssMb, rss);
      if (kind && kind[1] === 'event-loop-stall') {
        const blocked = num('blockedMs') || 0;
        out.stalls.count++; out.stalls.totalBlockedMs += blocked; out.stalls.maxBlockedMs = Math.max(out.stalls.maxBlockedMs, blocked);
        if (blocked >= 10000) out.stalls.over10s++;
      } else if (kind && kind[1] === 'heap-pressure') out.heapPressure++;
      else if (kind && kind[1] === 'heap-limit') out.heapLimitMb = num('heapLimitMb');
      return;
    }
    if (line.startsWith('[LOCAL_DB] sections ')) { out.lastLocalDbSections = line.slice(0, 600); return; }
    if (line.startsWith('[ISSUE] ')) { out.issueMarkers++; return; }
    if (line.includes('JavaScript heap out of memory')) { out.oom++; return; }
    if (line.includes('Buyer Log sunucusu başlatılıyor.')) { out.serverStarts++; return; } // i18n-ignore
    if (line.includes('Gözetmen duruyor')) { out.watchdogGaveUp++; return; } // i18n-ignore
    let exit = /beklenmedik şekilde kapandı \((?:çıkış kodu=(-?\d+)|sinyal=([A-Z0-9]+))\)/.exec(line); // i18n-ignore
    if (exit) { bump(out.serverExitCodes, exit[1] != null ? exit[1] : exit[2]); return; }
    exit = /Backend kapandı \(kod=(-?\w+) sinyal=(\w+)\)/.exec(line); // i18n-ignore
    if (exit) { bump(out.backendExitCodes, exit[1] !== 'null' ? exit[1] : exit[2]); return; }
    const failure = /^\[\d{4}-\d{2}-\d{2}T[\d:.]+Z\] ([A-Za-z][\w:.-]{1,60}): /.exec(line);
    if (failure) bump(out.runtimeErrors, failure[1]);
  }
  return {
    add(text) { for (const line of String(text || '').split(/\r?\n/)) addLine(line); },
    result() { return { ...out, runtimeErrors: topEntries(out.runtimeErrors, 12) }; },
  };
}
function analyzeLog(text) { const analyzer = createLogAnalyzer(); analyzer.add(text); return analyzer.result(); }

/* Büyük kuyruk satır sınırında parçalanır; her parçadan sonra olay döngüsüne yol verilir
   (tek yayında kesintisiz bloklama < 50 ms; docs/PERFORMANCE_ACCEPTANCE.md). */
const CHUNK_CHARS = 128 * 1024;
const yieldLoop = () => new Promise(resolve => setImmediate(resolve));
function lineChunks(text, size = CHUNK_CHARS) {
  const chunks = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) { const newline = text.indexOf('\n', end); end = newline < 0 ? text.length : newline + 1; }
    chunks.push(text.slice(start, end)); start = end;
  }
  return chunks;
}
async function redactAndAnalyze(text, redact, analyzer = null) {
  const source = String(text || '');
  // Satır aşan PEM bloğu parçalara bölünmez (nadir); bütün metin tek seferde maskelenir.
  const chunks = source.includes('-----BEGIN') ? [source] : lineChunks(source);
  const out = [];
  for (const chunk of chunks) {
    const masked = redact(chunk);
    out.push(masked);
    if (analyzer) { await yieldLoop(); analyzer.add(masked); }
    await yieldLoop();
  }
  return out.join('');
}

/* ---------- İstemci performansı (yalnız sayılar ve sabit adlar) ---------- */

const METRIC_KEY_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const MARK_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const SHORT_VALUE_RE = /^[\w.:/-]{0,40}$/;
const round = value => { const n = Number(value); return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0; };
function sanitizeDetail(detail) {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return undefined;
  const out = {};
  for (const [key, value] of Object.entries(detail).slice(0, 12)) {
    if (!METRIC_KEY_RE.test(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = round(value);
    else if (typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string' && SHORT_VALUE_RE.test(value)) out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}
function sanitizeClientPerf(input, now = new Date()) {
  const body = input && typeof input === 'object' ? input : {};
  const metrics = {};
  for (const [key, value] of Object.entries(body.metrics && typeof body.metrics === 'object' ? body.metrics : {}).slice(0, 80)) {
    if (!METRIC_KEY_RE.test(key) || !value || typeof value !== 'object') continue;
    metrics[key] = { count: Math.max(0, Math.round(Number(value.count) || 0)), avgMs: round(value.avgMs), maxMs: round(value.maxMs), lastMs: round(value.lastMs), totalMs: round(value.totalMs) };
  }
  const timeline = (Array.isArray(body.timeline) ? body.timeline : []).slice(-80)
    .filter(entry => entry && MARK_RE.test(String(entry.name || '')))
    .map(entry => { const detail = sanitizeDetail(entry.detail); return detail ? { name: entry.name, atMs: round(entry.atMs), detail } : { name: entry.name, atMs: round(entry.atMs) }; });
  const memory = body.memory && typeof body.memory === 'object' ? {
    usedMb: round(body.memory.usedMb), totalMb: round(body.memory.totalMb), limitMb: round(body.memory.limitMb),
  } : null;
  const activeModule = typeof body.activeModule === 'string' && /^[\w-]{1,40}$/.test(body.activeModule) ? body.activeModule : '';
  return { receivedAt: now.toISOString(), uptimeMs: round(body.uptimeMs), activeModule, metrics, timeline, memory };
}

/* ---------- Sıkıştırmasız ZIP (Moderatör paketi) ---------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); table[n] = c >>> 0; }
  return table;
})();
function crc32(buffer) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buffer) >>> 0;
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function buildStoredZip(entries, date = new Date()) {
  const time = ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((Math.floor(date.getSeconds() / 2)) & 31);
  const day = (((Math.max(1980, date.getFullYear()) - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31);
  const locals = [], centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(String(entry.name).replace(/\\/g, '/'), 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data || ''), 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(day, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10); central.writeUInt16LE(time, 12); central.writeUInt16LE(day, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data); centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralSize = centrals.reduce((sum, item) => sum + item.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

/* ---------- Ortak klasör G/Ç ---------- */

async function writeSharedFile(file, data) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    const handle = await fsp.open(tmp, 'w');
    try { await handle.writeFile(data); try { await handle.sync(); } catch (_) {} } finally { await handle.close(); }
    const stat = await fsp.stat(tmp);
    if (stat.size !== data.length) throw Object.assign(new Error('Diagnostics file verification failed.'), { code: 'DIAGNOSTICS_WRITE_UNVERIFIED' });
    await replaceFileWithRetry(tmp, file);
  } finally { try { await fsp.unlink(tmp); } catch (_) {} }
}
// OneDrive bağlantı girdisi normal dosyaya çözülürse okunur; boyut sınırı aşılırsa reddedilir.
async function readSharedFile(file, limit) {
  let stat = await fsp.lstat(file);
  if (stat.isSymbolicLink()) stat = await fsp.stat(file);
  if (!stat.isFile()) throw Object.assign(new Error('Not a file.'), { code: 'DIAGNOSTICS_NOT_FILE' });
  if (stat.size > limit) throw Object.assign(new Error('File too large.'), { code: 'DIAGNOSTICS_FILE_TOO_LARGE' });
  const data = await fsp.readFile(file);
  if (data.length > limit) throw Object.assign(new Error('File too large.'), { code: 'DIAGNOSTICS_FILE_TOO_LARGE' });
  return data;
}
function withTimeoutDefault(operation, timeoutMs, label) {
  let timer = null;
  return Promise.race([
    Promise.resolve().then(operation),
    new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`${label}: Network Unavailable`), { code: 'SYNC_NETWORK_TIMEOUT' })), timeoutMs); timer.unref?.(); }),
  ]).finally(() => clearTimeout(timer));
}
function safeSegment(value) {
  return String(value || '').replace(/ı/g, 'i').replace(/İ/g, 'I').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'device';
}
function compactSummary(summary) {
  const logs = summary && summary.logs || {}, backend = logs.backend || {};
  const issues = Array.isArray(summary.issues) ? summary.issues : [];
  return {
    deviceId: String(summary.deviceId || ''), userId: String(summary.userId || ''), displayName: String(summary.displayName || ''),
    appVersion: String(summary.appVersion || ''), publishedAt: summary.publishedAt || null, reason: String(summary.reason || ''),
    totalMemMb: Number(summary.machine && summary.machine.totalMemMb) || 0,
    heapLimitMb: Number(backend.heapLimitMb || summary.process && summary.process.heapLimitMb) || 0,
    oom: Number(backend.oom) || 0, serverStarts: Number(backend.serverStarts) || 0,
    stalls: Number(backend.stalls && backend.stalls.count) || 0, maxStallMs: Number(backend.stalls && backend.stalls.maxBlockedMs) || 0,
    windowFrom: backend.firstAt || null, windowTo: backend.lastAt || null,
    issues: issues.length, lastIssueAt: issues.length ? issues[issues.length - 1].at : null,
    screenshots: issueAttachments(issues).length,
    primaryScreenReadyMs: Number(summary.client && summary.client.metrics && summary.client.metrics.primaryScreenReadyMs && summary.client.metrics.primaryScreenReadyMs.lastMs) || 0,
  };
}

/* ---------- Ekran görüntüleri ---------- */

function attachmentError(message, code, statusCode) { return Object.assign(new Error(message), { code, statusCode }); }
// Tür istemcinin söylediğinden değil, dosyanın imzasından belirlenir.
function sniffImage(buffer) {
  if (buffer.length >= PNG_MAGIC.length && buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) return 'png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  return '';
}
function decodeAttachments(input) {
  if (input == null) return [];
  if (!Array.isArray(input)) throw attachmentError('Attachments must be a list.', 'DIAGNOSTICS_ATTACHMENT_INVALID', 400);
  if (input.length > MAX_ISSUE_ATTACHMENTS) throw attachmentError(`At most ${MAX_ISSUE_ATTACHMENTS} screenshots can be attached.`, 'DIAGNOSTICS_ATTACHMENT_TOO_MANY', 400);
  return input.map(item => {
    const data = item && typeof item.data === 'string' ? item.data : '';
    if (data.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) throw attachmentError('Screenshot is too large.', 'DIAGNOSTICS_ATTACHMENT_TOO_LARGE', 413);
    if (!data || data.length % 4 !== 0 || !BASE64_RE.test(data)) throw attachmentError('Screenshot data is invalid.', 'DIAGNOSTICS_ATTACHMENT_INVALID', 400);
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw attachmentError('Screenshot is too large.', 'DIAGNOSTICS_ATTACHMENT_TOO_LARGE', 413);
    const ext = sniffImage(bytes);
    if (!ext) throw attachmentError('Only PNG or JPEG screenshots can be attached.', 'DIAGNOSTICS_ATTACHMENT_TYPE', 415);
    return { bytes, ext };
  });
}
// Bildirim kayıtlarındaki geçerli ek adları (summary.json ortak klasörden gelir: ad deseni zorunlu).
function issueAttachments(issues) {
  const out = [];
  for (const issue of Array.isArray(issues) ? issues : []) {
    for (const item of Array.isArray(issue && issue.attachments) ? issue.attachments : []) {
      if (item && ATTACHMENT_NAME_RE.test(String(item.file || ''))) out.push({ file: String(item.file), bytes: Number(item.bytes) || 0, at: String(issue.at || '') });
    }
  }
  return out;
}
// Cihaz bütçesi: en yeni bildirim her zaman tutulur, eskilerin görüntüleri bütçe dolunca düşer.
function pruneIssueAttachments(issues, budget = MAX_DEVICE_ATTACHMENT_BYTES) {
  let used = 0;
  return issues.map((issue, index) => ({ issue, index })).reverse().map(({ issue, index }) => {
    const list = Array.isArray(issue.attachments) ? issue.attachments : [];
    if (!list.length) return issue;
    const bytes = list.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0);
    if (index !== issues.length - 1 && used + bytes > budget) {
      const { attachments, ...rest } = issue;
      return { ...rest, attachmentsPruned: list.length };
    }
    used += bytes;
    return issue;
  }).reverse();
}

/* ---------- Servis ---------- */

function createDiagnosticsShare(options = {}) {
  const {
    localDataRoot, logRoots = {}, appVersion = '', getDeviceId, getSyncRoot, getIdentity = () => ({}),
    getStartupMarks = () => [], getLocalDbBytes = async () => null, allowWrite = () => true,
    withTimeout = withTimeoutDefault, log = line => console.log(line), onError = () => {},
    now = () => new Date(), periodMs = DEFAULT_PERIOD_MS, startDelayMs = DEFAULT_START_DELAY_MS,
    startupMinIntervalMs = DEFAULT_STARTUP_MIN_INTERVAL_MS, hostName = os.hostname(),
    userName = (() => { try { return os.userInfo().username; } catch (_) { return ''; } })(),
  } = options;
  const stateFile = path.join(localDataRoot, 'diagnostics-share.json');
  const attachmentRoot = path.join(localDataRoot, LOCAL_ATTACHMENTS_DIR);
  let state = null, inFlight = null, clientPerf = null, timers = [], lastIssueAtMs = 0;

  function defaultState() { return { schemaVersion: 1, enabled: true, lastPublishedAt: null, lastAttemptAt: null, lastResult: null, lastError: null, lastDigest: '', issues: [], sharedAttachments: [] }; }
  function loadState() {
    if (state) return state;
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      state = { ...defaultState(), ...raw, enabled: raw.enabled !== false, issues: Array.isArray(raw.issues) ? raw.issues.slice(-MAX_ISSUES) : [],
        sharedAttachments: Array.isArray(raw.sharedAttachments) ? raw.sharedAttachments.filter(name => ATTACHMENT_NAME_RE.test(String(name))) : [] };
    } catch (_) { state = defaultState(); }
    return state;
  }
  async function saveState() {
    const tmp = `${stateFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fsp.mkdir(path.dirname(stateFile), { recursive: true });
    try { await fsp.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8'); await replaceFileWithRetry(tmp, stateFile); }
    finally { try { await fsp.unlink(tmp); } catch (_) {} }
  }
  async function deviceDir(syncRoot) {
    const deviceId = String(await getDeviceId() || '');
    if (!deviceId) throw Object.assign(new Error('Device id unavailable.'), { code: 'DIAGNOSTICS_DEVICE_UNAVAILABLE' });
    return { deviceId, dir: path.join(syncRoot, 'BUYER_LOG_SYNC', DIAGNOSTICS_DIR, encodeURIComponent(deviceId)) };
  }
  async function makeRedactor(syncRoot) {
    return createRedactor({ userName, hostName, paths: [
      { value: syncRoot, token: '<sync>' }, { value: localDataRoot, token: '<data>' },
      { value: logRoots.desktop, token: '<logs>' }, { value: logRoots.server, token: '<logs>' },
    ] });
  }
  function status() {
    const current = loadState();
    return { enabled: current.enabled, lastPublishedAt: current.lastPublishedAt, lastAttemptAt: current.lastAttemptAt,
      lastResult: current.lastResult, lastError: current.lastError, issues: current.issues.slice(-5).reverse(), publishing: Boolean(inFlight) };
  }

  async function collect(syncRoot) {
    const redact = await makeRedactor(syncRoot);
    const sources = {
      backend: logRoots.desktop ? readLogWithRotation(path.join(logRoots.desktop, 'backend.log'), LOG_LIMITS.backend) : null,
      desktop: logRoots.desktop ? readLogWithRotation(path.join(logRoots.desktop, 'desktop.log'), LOG_LIMITS.desktop) : null,
      serverError: logRoots.server ? readTail(path.join(logRoots.server, 'server-error.log'), LOG_LIMITS.serverError) : null,
    };
    const logs = {}, analyzer = createLogAnalyzer();
    for (const [key, promise] of Object.entries(sources)) {
      const value = promise ? await promise.catch(error => ({ text: '', bytes: 0, missing: true, error: error && error.code || 'READ_FAILED' })) : { text: '', bytes: 0, missing: true };
      logs[key] = { ...value, text: value.text ? await redactAndAnalyze(value.text, redact, key === 'backend' ? analyzer : null) : '' };
    }
    return { logs, redact, backend: analyzer.result() };
  }

  /* Ortak klasördeki attachments/ yalnız bildirim kayıtlarındaki görüntüleri tutar:
     eksik olan yazılır, kaydı düşen silinir. Hiç görüntü yoksa klasöre dokunulmaz. */
  async function syncSharedAttachments(dir, current) {
    const wanted = issueAttachments(current.issues);
    if (!wanted.length && !current.sharedAttachments.length) return { total: 0, written: 0, missing: 0 };
    const sharedDir = path.join(dir, ATTACHMENTS_DIR);
    const budgetMs = NETWORK_TIMEOUT_MS + Math.ceil(wanted.reduce((sum, item) => sum + item.bytes, 0) / ATTACHMENT_MIN_BYTES_PER_SEC) * 1000;
    return withTimeout(async () => {
      const existing = new Set(await fsp.readdir(sharedDir).catch(error => { if (error && error.code === 'ENOENT') return []; throw error; }));
      const present = [];
      let written = 0, missing = 0;
      for (const item of wanted) {
        if (existing.has(item.file)) { present.push(item.file); continue; }
        let data;
        try { data = await fsp.readFile(path.join(attachmentRoot, item.file)); }
        catch (error) { if (error && error.code === 'ENOENT') { missing++; continue; } throw error; }
        if (!written) await fsp.mkdir(sharedDir, { recursive: true });
        await writeSharedFile(path.join(sharedDir, item.file), data);
        present.push(item.file); written++;
      }
      const keep = new Set(present);
      for (const name of existing) {
        if (ATTACHMENT_NAME_RE.test(name) && !keep.has(name)) await fsp.unlink(path.join(sharedDir, name)).catch(error => { if (!error || error.code !== 'ENOENT') throw error; });
      }
      current.sharedAttachments = present;
      return { total: wanted.length, written, missing };
    }, budgetMs, 'Diagnostics attachments');
  }

  async function runPublish(reason, force) {
    const current = loadState();
    if (!current.enabled) return { ok: false, skipped: 'disabled' };
    if (!allowWrite()) return { ok: false, skipped: 'write-not-allowed' };
    const syncRoot = String(await getSyncRoot() || '').trim();
    if (!syncRoot) return { ok: false, skipped: 'not-configured' };
    const startedAt = Date.now(), at = now();
    current.lastAttemptAt = at.toISOString();
    try {
      const { deviceId, dir } = await deviceDir(syncRoot);
      const { logs, backend } = await collect(syncRoot);
      const digest = crypto.createHash('sha256')
        .update(logs.backend.text).update('\0').update(logs.desktop.text).update('\0').update(logs.serverError.text)
        .update('\0').update(JSON.stringify(current.issues)).update('\0').update(JSON.stringify(clientPerf && clientPerf.metrics || null)).digest('hex');
      if (!force && digest === current.lastDigest) {
        current.lastResult = 'unchanged'; await saveState().catch(onError);
        return { ok: true, skipped: 'unchanged' };
      }
      const heap = require('v8').getHeapStatistics(), identity = getIdentity() || {};
      const files = {};
      const payloads = {};
      for (const [key, name] of Object.entries(LOG_FILES)) {
        const raw = Buffer.from(logs[key].text, 'utf8');
        payloads[name] = await gzip(raw, { level: 6 });
        files[key] = { file: name, rawBytes: raw.length, gzBytes: payloads[name].length, truncated: Boolean(logs[key].truncated), missing: Boolean(logs[key].missing), sourceFiles: logs[key].files || (logs[key].missing ? 0 : 1) };
      }
      const summary = {
        schemaVersion: SCHEMA_VERSION, deviceId, userId: String(identity.userId || ''), displayName: String(identity.displayName || ''),
        appVersion, publishedAt: at.toISOString(), reason,
        machine: { platform: process.platform, release: os.release(), arch: process.arch, cpuCount: (os.cpus() || []).length,
          cpuModel: String((os.cpus() || [])[0] && os.cpus()[0].model || '').slice(0, 80),
          totalMemMb: Math.round(os.totalmem() / 1048576), freeMemMb: Math.round(os.freemem() / 1048576) },
        process: { uptimeSec: Math.round(process.uptime()), heapUsedMb: Math.round(heap.used_heap_size / 1048576),
          heapLimitMb: Math.round(heap.heap_size_limit / 1048576), rssMb: Math.round(process.memoryUsage.rss() / 1048576),
          localDbMiB: await Promise.resolve().then(getLocalDbBytes).then(bytes => bytes == null ? null : Math.round(bytes / 1048576)).catch(() => null) },
        startup: (getStartupMarks() || []).filter(mark => mark && STARTUP_MARKS.has(mark.name)).map(mark => ({ name: mark.name, elapsedMs: mark.elapsedMs })),
        logs: { backend, files },
        client: clientPerf,
        issues: current.issues.slice(-MAX_ISSUES),
      };
      const summaryBuffer = Buffer.from(JSON.stringify(summary, null, 2), 'utf8');
      await withTimeout(async () => {
        await fsp.mkdir(dir, { recursive: true });
        for (const name of Object.values(LOG_FILES)) await writeSharedFile(path.join(dir, name), payloads[name]);
      }, NETWORK_TIMEOUT_MS, 'Diagnostics publish');
      // Görüntü yazılamazsa loglar yine yayımlanır; özet eşleşmediği için sonraki tur yeniden dener.
      let attachments;
      try { attachments = await syncSharedAttachments(dir, current); }
      catch (error) {
        onError(error);
        attachments = { total: issueAttachments(current.issues).length, written: 0, missing: 0, error: redactSecrets(String(error && (error.code || error.message) || error)).slice(0, 200) };
      }
      await withTimeout(() => writeSharedFile(path.join(dir, SUMMARY_FILE), summaryBuffer), NETWORK_TIMEOUT_MS, 'Diagnostics publish');
      Object.assign(current, { lastPublishedAt: at.toISOString(), lastResult: 'published', lastError: null, lastDigest: attachments.error ? '' : digest });
      await saveState().catch(onError);
      const bytes = Object.values(payloads).reduce((sum, item) => sum + item.length, 0) + summaryBuffer.length;
      log(`[DIAGNOSTICS] published reason=${reason} bytes=${bytes} attachments=${attachments.written}/${attachments.total} durationMs=${Date.now() - startedAt}`);
      return { ok: true, published: true, bytes, attachments, durationMs: Date.now() - startedAt };
    } catch (error) {
      current.lastResult = 'failed';
      current.lastError = redactSecrets(String(error && (error.code || error.message) || error)).slice(0, 200);
      await saveState().catch(onError);
      onError(error);
      return { ok: false, error: current.lastError };
    }
  }
  function publish({ reason = 'periodic', force = false } = {}) {
    if (inFlight) return inFlight;
    inFlight = runPublish(String(reason).slice(0, 20), Boolean(force)).finally(() => { inFlight = null; });
    return inFlight;
  }

  async function setEnabled(enabled) {
    const current = loadState();
    current.enabled = Boolean(enabled);
    if (current.enabled) current.lastDigest = '';
    await saveState();
    if (current.enabled) { void publish({ reason: 'enabled', force: true }); return { enabled: true }; }
    // Paylaşım kapanınca bu cihazın ortak klasördeki tanı dosyaları kaldırılır (yalnız kendi klasörü).
    let removed = false;
    try {
      const syncRoot = String(await getSyncRoot() || '').trim();
      if (syncRoot && allowWrite()) {
        if (inFlight) await inFlight.catch(() => {});
        const { dir } = await deviceDir(syncRoot);
        await withTimeout(() => fsp.rm(dir, { recursive: true, force: true }), NETWORK_TIMEOUT_MS, 'Diagnostics remove');
        removed = true;
      }
    } catch (error) { onError(error); }
    return { enabled: false, removed };
  }

  function recordClientPerf(payload) { clientPerf = sanitizeClientPerf(payload, now()); return clientPerf; }

  // Yerel görüntü klasöründe yalnız bildirim kayıtlarının işaret ettiği dosyalar kalır.
  async function sweepLocalAttachments() {
    const keep = new Set(issueAttachments(loadState().issues).map(item => item.file));
    const names = await fsp.readdir(attachmentRoot).catch(error => { if (error && error.code === 'ENOENT') return []; throw error; });
    for (const name of names) if (!keep.has(name)) await fsp.rm(path.join(attachmentRoot, name), { force: true });
  }

  async function reportIssue({ note = '', userId = '', displayName = '', activeModule = '', attachments = null } = {}) {
    // Geçersiz görüntü hız sınırını harcamaz: önce doğrulanır.
    const images = decodeAttachments(attachments);
    const nowMs = now().getTime();
    if (nowMs - lastIssueAtMs < ISSUE_MIN_INTERVAL_MS) throw Object.assign(new Error('Issue reports are rate limited.'), { code: 'DIAGNOSTICS_ISSUE_RATE_LIMITED', statusCode: 429 });
    const previousIssueAtMs = lastIssueAtMs;
    lastIssueAtMs = nowMs;
    const current = loadState();
    const redact = await makeRedactor(String(await Promise.resolve().then(getSyncRoot).catch(() => '') || ''));
    const issue = {
      id: crypto.randomBytes(4).toString('hex'), at: new Date(nowMs).toISOString(),
      note: redact(String(note || '').replace(/\s+/g, ' ').trim()).slice(0, MAX_NOTE_CHARS),
      userId: String(userId || '').slice(0, 80), displayName: String(displayName || '').slice(0, 80),
      activeModule: /^[\w-]{1,40}$/.test(String(activeModule || '')) ? String(activeModule) : '', appVersion,
    };
    const previousIssues = current.issues;
    try {
      if (images.length) {
        await fsp.mkdir(attachmentRoot, { recursive: true });
        issue.attachments = [];
        for (const [index, image] of images.entries()) {
          const file = `${issue.id}-${index + 1}.${image.ext}`;
          const tmp = path.join(attachmentRoot, `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
          try { await fsp.writeFile(tmp, image.bytes); await replaceFileWithRetry(tmp, path.join(attachmentRoot, file)); }
          finally { await fsp.rm(tmp, { force: true }); }
          issue.attachments.push({ file, type: ATTACHMENT_TYPES[image.ext], bytes: image.bytes.length });
        }
      }
      current.issues = pruneIssueAttachments([...current.issues, issue].slice(-MAX_ISSUES));
      await saveState();
    } catch (error) {
      current.issues = previousIssues;
      lastIssueAtMs = previousIssueAtMs;
      await sweepLocalAttachments().catch(onError);
      throw error;
    }
    await sweepLocalAttachments().catch(onError);
    // Log işareti: paylaşılan kuyrukta sorunun anı bulunabilsin.
    log(`[ISSUE] id=${issue.id} at=${issue.at} module=${issue.activeModule || '-'} shots=${images.length} note=${JSON.stringify(issue.note.slice(0, 300))}`);
    // Süren periyodik yayın bu bildirimi (ve görüntülerini) içermez: bitmesi beklenir, sonra yeniden yayımlanır.
    if (current.enabled && inFlight) await inFlight.catch(() => {});
    const result = current.enabled ? await publish({ reason: 'issue', force: true }) : { ok: false, skipped: 'disabled' };
    return { issue, publish: result };
  }

  async function listDeviceDirs(syncRoot) {
    const root = path.join(syncRoot, 'BUYER_LOG_SYNC', DIAGNOSTICS_DIR);
    const entries = await fsp.readdir(root, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    return { root, dirs: (await hubDirent.hubDirectories(root, entries)).slice(0, MAX_BUNDLE_DEVICES) };
  }
  async function readSummary(dir) {
    const summary = JSON.parse((await readSharedFile(path.join(dir, SUMMARY_FILE), MAX_SUMMARY_BYTES)).toString('utf8'));
    if (!summary || summary.schemaVersion !== SCHEMA_VERSION || typeof summary.deviceId !== 'string') throw Object.assign(new Error('Invalid summary.'), { code: 'DIAGNOSTICS_SUMMARY_INVALID' });
    if (path.basename(dir) !== encodeURIComponent(summary.deviceId)) throw Object.assign(new Error('Summary device mismatch.'), { code: 'DIAGNOSTICS_SUMMARY_MISMATCH' });
    return summary;
  }
  async function readDevices() {
    const syncRoot = String(await getSyncRoot() || '').trim();
    if (!syncRoot) return { configured: false, devices: [] };
    return withTimeout(async () => {
      const { root, dirs } = await listDeviceDirs(syncRoot);
      const devices = [];
      for (const entry of dirs) {
        try { devices.push(compactSummary(await readSummary(path.join(root, entry.name)))); }
        catch (error) { onError(error); }
      }
      devices.sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')));
      return { configured: true, devices };
    }, NETWORK_TIMEOUT_MS, 'Diagnostics devices');
  }
  async function buildBundle() {
    const syncRoot = String(await getSyncRoot() || '').trim();
    if (!syncRoot) throw Object.assign(new Error('Shared sync folder is not configured.'), { code: 'DIAGNOSTICS_NOT_CONFIGURED', statusCode: 409 });
    return withTimeout(async () => {
      const { root, dirs } = await listDeviceDirs(syncRoot);
      const entries = [], index = [], used = new Set(), shots = [];
      let total = 0;
      for (const entry of dirs) {
        const dir = path.join(root, entry.name);
        let summary;
        try { summary = await readSummary(dir); } catch (error) { onError(error); continue; }
        const compact = compactSummary(summary);
        let folder = `${safeSegment(compact.displayName || compact.userId)}-${safeSegment(compact.deviceId).slice(0, 12)}`;
        while (used.has(folder)) folder += '_';
        used.add(folder);
        const files = [];
        for (const name of BUNDLE_FILES) {
          try {
            const data = await readSharedFile(path.join(dir, name), MAX_SHARED_FILE_BYTES);
            if (total + data.length > MAX_BUNDLE_BYTES) throw Object.assign(new Error('Bundle too large.'), { code: 'DIAGNOSTICS_BUNDLE_TOO_LARGE', statusCode: 413 });
            total += data.length; entries.push({ name: `${folder}/${name}`, data }); files.push(name);
          } catch (error) { if (error && error.code === 'DIAGNOSTICS_BUNDLE_TOO_LARGE') throw error; if (!error || error.code !== 'ENOENT') onError(error); }
        }
        index.push({ folder, ...compact, files });
        const seen = new Set();
        for (const item of issueAttachments(summary.issues)) if (!seen.has(item.file)) { seen.add(item.file); shots.push({ ...item, dir, folder, files }); }
      }
      // Görüntüler loglardan sonra, en yeni bildirimden başlayarak ayrı bir bütçeyle eklenir;
      // bütçe dolarsa paket yine iner, atlanan sayı index.json'da görünür.
      let shotBytes = 0, attachmentsSkipped = 0;
      shots.sort((a, b) => b.at.localeCompare(a.at));
      for (const item of shots) {
        let data;
        try { data = await readSharedFile(path.join(item.dir, ATTACHMENTS_DIR, item.file), MAX_ATTACHMENT_BYTES); }
        catch (error) { if (!error || error.code !== 'ENOENT') { onError(error); attachmentsSkipped++; } continue; }
        if (shotBytes + data.length > MAX_BUNDLE_ATTACHMENT_BYTES || total + data.length > MAX_BUNDLE_BYTES) { attachmentsSkipped++; continue; }
        shotBytes += data.length; total += data.length;
        entries.push({ name: `${item.folder}/${ATTACHMENTS_DIR}/${item.file}`, data }); item.files.push(`${ATTACHMENTS_DIR}/${item.file}`);
      }
      const createdAt = now().toISOString();
      entries.unshift({ name: 'index.json', data: Buffer.from(JSON.stringify({ schemaVersion: 1, createdAt, devices: index, attachmentsSkipped }, null, 2), 'utf8') });
      return { buffer: buildStoredZip(entries, now()), devices: index.length, createdAt };
    }, 120000, 'Diagnostics bundle');
  }

  function start() {
    stop();
    const startup = setTimeout(() => {
      const last = Date.parse(loadState().lastPublishedAt || '') || 0;
      if (now().getTime() - last >= startupMinIntervalMs) void publish({ reason: 'startup' });
    }, startDelayMs);
    const periodic = setInterval(() => { void publish({ reason: 'periodic' }); }, periodMs);
    startup.unref?.(); periodic.unref?.();
    timers = [startup, periodic];
  }
  function stop() { for (const timer of timers) { clearTimeout(timer); clearInterval(timer); } timers = []; }

  return { status, publish, setEnabled, recordClientPerf, reportIssue, readDevices, buildBundle, start, stop, get stateFile() { return stateFile; } };
}

module.exports = {
  createDiagnosticsShare, createRedactor, readTail, readLogWithRotation, analyzeLog, createLogAnalyzer, redactAndAnalyze, lineChunks, sanitizeClientPerf, buildStoredZip, compactSummary,
  decodeAttachments, pruneIssueAttachments,
  LOG_LIMITS, LOG_FILES, SUMMARY_FILE, DIAGNOSTICS_DIR, ATTACHMENTS_DIR, MAX_ISSUE_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MAX_DEVICE_ATTACHMENT_BYTES,
};
