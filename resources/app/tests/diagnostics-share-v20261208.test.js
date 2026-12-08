'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const {
  createDiagnosticsShare, createRedactor, readLogWithRotation, analyzeLog, sanitizeClientPerf, buildStoredZip,
} = require('../server/lib/diagnostics-share');

async function tempRoot(t, prefix) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
function unzipStored(buffer) {
  // Minimal okuyucu: yalnız bu modülün ürettiği sıkıştırmasız (method 0) girdiler.
  const files = {};
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(buffer.readUInt16LE(offset + 8), 0);
    const size = buffer.readUInt32LE(offset + 18), nameLength = buffer.readUInt16LE(offset + 26);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    const data = buffer.subarray(offset + 30 + nameLength, offset + 30 + nameLength + size);
    assert.equal(zlib.crc32(data) >>> 0, buffer.readUInt32LE(offset + 14), name);
    files[name] = data;
    offset += 30 + nameLength + size;
  }
  assert.equal(buffer.readUInt32LE(buffer.length - 22), 0x06054b50);
  assert.equal(buffer.readUInt16LE(buffer.length - 12), Object.keys(files).length);
  return files;
}

test('redactor masks profile paths, configured roots, host/user names, e-mails, private IPs and secrets', () => {
  const redact = createRedactor({ userName: 'gokberk', hostName: 'LCW-PC-042', paths: [
    { value: '\\\\fileserver\\Ortak\\BuyerLog', token: '<sync>' },
    { value: 'C:\\BuyerLog\\data\\local', token: '<data>' },
  ] });
  const input = [
    'open C:\\Users\\gokberk\\AppData\\Local\\BuyerLog\\x.json failed',
    'sync \\\\fileserver\\Ortak\\BuyerLog\\BUYER_LOG_SYNC\\changes and //fileserver/Ortak/BuyerLog/health',
    'db C:/BuyerLog/data/local/BuyerLogLocal.db',
    'other share \\\\nas01\\x\\y',
    'host LCW-PC-042 user gokberk mail a.b@lcwaikiki.com ip 10.20.30.40 loop 127.0.0.1:3000',
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123',
    'url https://x.test/a?token=SECRET123&ok=1',
    '/home/someone/.config and /Users/other/Library',
    'gokberkX stays',
  ].join('\n');
  const out = redact(input);
  for (const leaked of ['gokberk\\', 'fileserver', 'Ortak', 'C:/BuyerLog/data/local', 'nas01', 'LCW-PC-042', 'a.b@lcwaikiki.com', '10.20.30.40', 'abcdefghijklmnopqrstuvwxyz0123', 'SECRET123', 'someone', '/Users/other']) {
    assert.ok(!out.includes(leaked), `${leaked} leaked:\n${out}`);
  }
  assert.match(out, /C:\\Users\\<user>\\AppData/);
  assert.match(out, /<sync>\\BUYER_LOG_SYNC\\changes/);
  assert.match(out, /<sync>\/health/);
  assert.match(out, /<data>\/BuyerLogLocal\.db/);
  assert.match(out, /host <host> user <user>/);
  assert.match(out, /127\.0\.0\.1:3000/);
  assert.match(out, /gokberkX stays/, 'literal names are masked only on word boundaries');
});

test('rotated log tail includes the previous generation when the current session is short', async t => {
  const root = await tempRoot(t, 'diag-tail-');
  const file = path.join(root, 'backend.log');
  await fs.writeFile(file + '.1', 'old-1\nold-2\nFATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n');
  await fs.writeFile(file, 'new-1\nnew-2\n');
  const both = await readLogWithRotation(file, 64 * 1024);
  assert.equal(both.files, 2);
  assert.ok(both.text.indexOf('JavaScript heap out of memory') < both.text.indexOf('new-1'));
  // Uzun güncel dosyada yalnız güncel kuyruk; kesilen ilk satır atılır.
  await fs.writeFile(file, 'x'.repeat(10000) + '\nkeep-1\nkeep-2\n');
  const tail = await readLogWithRotation(file, 8192);
  assert.equal(tail.truncated, true);
  assert.equal(tail.files, 1);
  assert.equal(tail.text, 'keep-1\nkeep-2\n');
  const missing = await readLogWithRotation(path.join(root, 'nope.log'), 1024);
  assert.equal(missing.missing, true);
  assert.equal(missing.text, '');
});

test('log analysis counts crashes, exits, stalls, runtime errors and per-start milestones', () => {
  const log = [
    '===== 2026-12-01T10:00:00.000Z — Buyer Log masaüstü oturumu =====',
    '[2026-12-01T10:00:01.000Z] Buyer Log sunucusu başlatılıyor.',
    '[PERF] APP_BOOT_START +0ms',
    '[RUNTIME] heap-limit heapUsedMb=20 heapLimitMb=4096 rssMb=90',
    '[PERF] SERVER_READY +812ms',
    '[PERF] LOCAL_DB_READY +24000ms',
    '[PERF] SERVER_READY +900ms',
    '[RUNTIME] event-loop-stall blockedMs=18000 cpuMs=17000 heapUsedMb=2500 heapLimitMb=4096 rssMb=6000',
    '[RUNTIME] event-loop-stall blockedMs=1200 cpuMs=1100 heapUsedMb=2600 heapLimitMb=4096 rssMb=6100',
    '[RUNTIME] heap-pressure heapUsedMb=3700 heapLimitMb=4096 rssMb=6900',
    '[LOCAL_DB] sections fileMiB=183 records=26907 events=25',
    '[2026-12-01T10:01:00.000Z] unhandledRejection: Error: boom',
    '[2026-12-01T10:01:01.000Z] syncHealth:read: Error: x',
    '[2026-12-01T10:01:02.000Z] unhandledRejection: Error: again',
    'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
    '[2026-12-01T10:01:30.000Z] Sunucu beklenmedik şekilde kapandı (çıkış kodu=134). Sunucu 3 saniye içinde yeniden başlatılacak.',
    '[2026-12-01T10:01:33.000Z] Buyer Log sunucusu başlatılıyor.',
    '[PERF] APP_BOOT_START +0ms',
    '[PERF] SERVER_READY +700ms',
    '[ISSUE] id=abcd1234 at=2026-12-01T10:02:00.000Z module=cp note="donma"',
    'Backend kapandı (kod=0 sinyal=null).',
  ].join('\r\n');
  const out = analyzeLog(log);
  assert.equal(out.desktopSessions, 1);
  assert.equal(out.serverStarts, 2);
  assert.equal(out.oom, 1);
  assert.deepEqual(out.serverExitCodes, { 134: 1 });
  assert.deepEqual(out.backendExitCodes, { 0: 1 });
  assert.deepEqual(out.stalls, { count: 2, maxBlockedMs: 18000, totalBlockedMs: 19200, over10s: 1 });
  assert.equal(out.heapPressure, 1);
  assert.equal(out.maxHeapUsedMb, 3700);
  assert.equal(out.maxRssMb, 6900);
  assert.equal(out.heapLimitMb, 4096);
  assert.deepEqual(out.runtimeErrors, { unhandledRejection: 2, 'syncHealth:read': 1 });
  assert.equal(out.issueMarkers, 1);
  assert.match(out.lastLocalDbSections, /fileMiB=183/);
  assert.equal(out.firstAt, '2026-12-01T10:00:00.000Z');
  assert.equal(out.lastAt, '2026-12-01T10:02:00.000Z', 'issue marker time counts as the latest stamp');
  assert.equal(out.startups.length, 2);
  assert.deepEqual({ ...out.startups[0], at: undefined }, { at: undefined, SERVER_READY: 812, LOCAL_DB_READY: 24000 });
  assert.equal(out.startups[1].SERVER_READY, 700);
});

test('client performance payload keeps only bounded numbers and fixed identifiers', () => {
  const out = sanitizeClientPerf({
    metrics: { primaryScreenReadyMs: { count: 2, avgMs: 1234.56, maxMs: 2000, lastMs: 1500, totalMs: 2469.12 }, 'bad key<script>': { count: 1 } },
    timeline: [{ name: 'UI_READY', atMs: 4200.44, detail: { rows: 300, ok: true, module: 'cp', note: 'Müşteri ABC model 123 ' } }, { name: 'lower', atMs: 1 }],
    memory: { usedMb: 300.123, totalMb: 500, limitMb: 4096 }, activeModule: 'koleksiyon', uptimeMs: 1000,
  }, new Date('2026-12-08T00:00:00Z'));
  assert.deepEqual(Object.keys(out.metrics), ['primaryScreenReadyMs']);
  assert.equal(out.metrics.primaryScreenReadyMs.avgMs, 1234.6);
  assert.deepEqual(out.timeline, [{ name: 'UI_READY', atMs: 4200.4, detail: { rows: 300, ok: true, module: 'cp' } }]);
  assert.deepEqual(out.memory, { usedMb: 300.1, totalMb: 500, limitMb: 4096 });
  assert.equal(out.activeModule, 'koleksiyon');
  assert.equal(sanitizeClientPerf({ activeModule: '../x' }).activeModule, '');
});

async function setupService(t, extra = {}) {
  const root = await tempRoot(t, 'diag-service-');
  const shared = path.join(root, 'shared'), local = path.join(root, 'local'), logs = path.join(root, 'logs'), serverLogs = path.join(local, 'logs');
  await Promise.all([shared, local, logs, serverLogs].map(dir => fs.mkdir(dir, { recursive: true })));
  await fs.writeFile(path.join(logs, 'backend.log'), `[PERF] APP_BOOT_START +0ms\n[PERF] SERVER_READY +500ms\nopen ${local}${path.sep}BuyerLogLocal.db as gokberk\nFATAL ERROR: x - JavaScript heap out of memory\n`);
  await fs.writeFile(path.join(logs, 'desktop.log'), 'desktop ready\n');
  await fs.writeFile(path.join(serverLogs, 'server-error.log'), `[2026-12-08T00:00:00.000Z] unhandledRejection: Error at ${shared}${path.sep}BUYER_LOG_SYNC\n`);
  const lines = [];
  let syncRoot = shared;
  const service = createDiagnosticsShare({
    localDataRoot: local, logRoots: { desktop: logs, server: serverLogs }, appVersion: '9.9.9',
    getDeviceId: () => 'device/1', getSyncRoot: async () => syncRoot, getIdentity: () => ({ userId: 'u1', displayName: 'Ayşe' }),
    getStartupMarks: () => [{ name: 'SERVER_READY', elapsedMs: 500 }, { name: 'OTHER', elapsedMs: 1 }],
    log: line => lines.push(line), onError: () => {}, userName: 'gokberk', hostName: 'host-x', ...extra,
  });
  return { root, shared, local, logs, service, lines, setSyncRoot: value => { syncRoot = value; } };
}

test('publish writes a single-writer device folder with masked gzip logs and a summary; unchanged content is skipped', async t => {
  const { shared, local, service, lines } = await setupService(t);
  const first = await service.publish({ reason: 'startup' });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.published, true);
  const dir = path.join(shared, 'BUYER_LOG_SYNC', 'diagnostics', encodeURIComponent('device/1'));
  assert.deepEqual((await fs.readdir(dir)).sort(), ['backend.log.gz', 'desktop.log.gz', 'server-error.log.gz', 'summary.json']);
  const backend = zlib.gunzipSync(await fs.readFile(path.join(dir, 'backend.log.gz'))).toString('utf8');
  assert.ok(!backend.includes(local), 'local data root masked');
  assert.ok(!backend.includes('gokberk'), 'user name masked');
  assert.match(backend, /<data>.BuyerLogLocal\.db as <user>/);
  const serverError = zlib.gunzipSync(await fs.readFile(path.join(dir, 'server-error.log.gz'))).toString('utf8');
  assert.match(serverError, /<sync>.BUYER_LOG_SYNC/);
  const summary = JSON.parse(await fs.readFile(path.join(dir, 'summary.json'), 'utf8'));
  assert.equal(summary.deviceId, 'device/1');
  assert.equal(summary.displayName, 'Ayşe');
  assert.equal(summary.appVersion, '9.9.9');
  assert.equal(summary.reason, 'startup');
  assert.equal(summary.logs.backend.oom, 1);
  assert.deepEqual(summary.startup, [{ name: 'SERVER_READY', elapsedMs: 500 }]);
  assert.ok(summary.machine.totalMemMb > 0);
  assert.ok(lines.some(line => /^\[DIAGNOSTICS\] published reason=startup bytes=\d+/.test(line)));
  // Temp dosyası ortak klasörde kalmaz.
  assert.ok((await fs.readdir(dir)).every(name => !name.endsWith('.tmp')));
  const second = await service.publish({ reason: 'periodic' });
  assert.equal(second.skipped, 'unchanged');
  assert.equal(service.status().lastResult, 'unchanged');
  // Local state is persisted for the next session.
  const saved = JSON.parse(await fs.readFile(path.join(local, 'diagnostics-share.json'), 'utf8'));
  assert.equal(saved.enabled, true);
  assert.ok(saved.lastPublishedAt);
});

test('disabling removes only this device folder and stops publishing; not configured and trial writes are skipped', async t => {
  const { shared, service, setSyncRoot } = await setupService(t);
  const otherDir = path.join(shared, 'BUYER_LOG_SYNC', 'diagnostics', 'other-device');
  await fs.mkdir(otherDir, { recursive: true });
  await fs.writeFile(path.join(otherDir, 'summary.json'), '{}');
  assert.equal((await service.publish()).published, true);
  const off = await service.setEnabled(false);
  assert.deepEqual(off, { enabled: false, removed: true });
  assert.equal(fsSync.existsSync(path.join(shared, 'BUYER_LOG_SYNC', 'diagnostics', encodeURIComponent('device/1'))), false);
  assert.equal(fsSync.existsSync(path.join(otherDir, 'summary.json')), true);
  assert.equal((await service.publish({ force: true })).skipped, 'disabled');
  const issue = await service.reportIssue({ note: 'Koleksiyon donuyor' });
  assert.equal(issue.publish.skipped, 'disabled');
  setSyncRoot('');
  await service.setEnabled(true);
  assert.equal((await service.publish({ force: true })).skipped, 'not-configured');
  const trial = await setupService(t, { allowWrite: () => false });
  assert.equal((await trial.service.publish()).skipped, 'write-not-allowed');
});

test('issue report is masked, logged as a marker, rate limited and published immediately', async t => {
  let clock = Date.parse('2026-12-08T09:00:00Z');
  const { shared, service, lines } = await setupService(t, { now: () => new Date(clock) });
  const result = await service.reportIssue({ note: 'CP\nkaydetmedi, mail gokberk@lcw.com', userId: 'u1', displayName: 'Ayşe', activeModule: 'cp' });
  assert.equal(result.publish.published, true);
  assert.equal(result.issue.note, 'CP kaydetmedi, mail <email>');
  assert.ok(lines.some(line => line.startsWith(`[ISSUE] id=${result.issue.id} `) && line.includes('module=cp')));
  const summary = JSON.parse(await fs.readFile(path.join(shared, 'BUYER_LOG_SYNC', 'diagnostics', encodeURIComponent('device/1'), 'summary.json'), 'utf8'));
  assert.equal(summary.issues.length, 1);
  assert.equal(summary.reason, 'issue');
  await assert.rejects(service.reportIssue({ note: 'again' }), error => error.code === 'DIAGNOSTICS_ISSUE_RATE_LIMITED' && error.statusCode === 429);
  clock += 31000;
  assert.equal((await service.reportIssue({ note: 'again' })).issue.note, 'again');
  assert.equal(service.status().issues[0].note, 'again');
});

test('client performance snapshot is included in the next summary', async t => {
  const { shared, service } = await setupService(t);
  service.recordClientPerf({ metrics: { 'cp.rowsVisible.warmMs': { count: 1, avgMs: 900, maxMs: 900, lastMs: 900, totalMs: 900 } }, activeModule: 'cp' });
  await service.publish();
  const summary = JSON.parse(await fs.readFile(path.join(shared, 'BUYER_LOG_SYNC', 'diagnostics', encodeURIComponent('device/1'), 'summary.json'), 'utf8'));
  assert.equal(summary.client.metrics['cp.rowsVisible.warmMs'].lastMs, 900);
  assert.equal(summary.client.activeModule, 'cp');
});

test('moderator bundle zips every valid device folder with an index and rejects mismatched summaries', async t => {
  const { shared, service } = await setupService(t);
  await service.publish();
  const forged = path.join(shared, 'BUYER_LOG_SYNC', 'diagnostics', 'forged');
  await fs.mkdir(forged, { recursive: true });
  await fs.writeFile(path.join(forged, 'summary.json'), JSON.stringify({ schemaVersion: 1, deviceId: 'someone-else' }));
  const devices = await service.readDevices();
  assert.equal(devices.configured, true);
  assert.equal(devices.devices.length, 1);
  assert.equal(devices.devices[0].oom, 1);
  assert.equal(devices.devices[0].displayName, 'Ayşe');
  const bundle = await service.buildBundle();
  assert.equal(bundle.devices, 1);
  const files = unzipStored(bundle.buffer);
  const names = Object.keys(files).sort();
  assert.deepEqual(names, ['Ayse-device_1/backend.log.gz', 'Ayse-device_1/desktop.log.gz', 'Ayse-device_1/server-error.log.gz', 'Ayse-device_1/summary.json', 'index.json']);
  const index = JSON.parse(files['index.json'].toString('utf8'));
  assert.equal(index.devices[0].folder, 'Ayse-device_1');
  assert.match(zlib.gunzipSync(files['Ayse-device_1/backend.log.gz']).toString('utf8'), /SERVER_READY/);
});

test('stored zip writer produces a valid archive for UTF-8 names', () => {
  const files = unzipStored(buildStoredZip([{ name: 'ş/a.txt', data: 'merhaba' }, { name: 'b.bin', data: Buffer.from([0, 1, 2]) }]));
  assert.equal(files['ş/a.txt'].toString(), 'merhaba');
  assert.deepEqual([...files['b.bin']], [0, 1, 2]);
});

test('server, UI and launcher wiring keep the diagnostics contract (source contract)', () => {
  const read = file => fsSync.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const server = read('server/server.js');
  // Cihaz listesi ve tüm cihazların paketi yalnız Moderatöre; ayar/bildirim kişinin kendi cihazı için.
  assert.match(server, /app\.get\('\/api\/diagnostics\/devices', userAccess\.requireModerator,/);
  assert.match(server, /app\.get\('\/api\/diagnostics\/bundle', userAccess\.requireModerator,/);
  assert.match(server, /app\.put\('\/api\/diagnostics\/share', express\.json\(\{ limit:'4kb' \}\)/);
  assert.match(server, /app\.post\('\/api\/diagnostics\/client-perf', express\.json\(\{ limit:'64kb' \}\)/);
  assert.match(server, /allowWrite: \(\) => trialWritePolicy\.isConfirmed\(\)/, 'update trial does not write to the shared folder');
  assert.match(server, /if \(process\.env\.NODE_ENV !== 'test'\) diagnosticsShare\.start\(\);/);
  assert.match(read('electron/portable-paths.js'), /env\.BUYER_LOG_DESKTOP_LOGS_ROOT = paths\.logsRoot;/);
  const perf = read('public/perf-runtime.js');
  assert.match(perf, /diagnosticsShare:\['diagnostics-share-ui\.js\?rev=1'\]/, 'dialog is lazy loaded');
  assert.match(perf, /setTimeout\(\(\)=>\{sendDiagnostics\(false\);setInterval\(\(\)=>sendDiagnostics\(false\),10\*60000\);\},3\*60000\);/, 'client perf leaves the startup path');
  const menu = read('public/user-access-ui.js');
  assert.match(menu, /data-report-problem/);
  assert.match(menu, /ensureFeature\('diagnosticsShare'\)/);
  const dialog = read('public/diagnostics-share-ui.js');
  assert.match(dialog, /bindDialogKeyboard\?\.\(current, \{ onEscape: close \}\)/);
  assert.match(dialog, /'\/api\/diagnostics\/issues'/);
  assert.match(dialog, /role="dialog" aria-modal="true" aria-labelledby="diagShareTitle"/);
  const health = read('public/sync-health-ui.js');
  assert.match(health, /fetchJSON\('\/api\/diagnostics\/devices'\)/);
  assert.match(health, /fetch\('\/api\/diagnostics\/bundle'/);
});
