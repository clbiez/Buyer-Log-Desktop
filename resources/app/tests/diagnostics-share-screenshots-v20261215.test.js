'use strict';
/* Sorun Bildir ekran görüntüleri (2026-12-15): doğrulama, yerel saklama,
   ortak klasöre yalnız eksik olanın kopyalanması, budama ve Moderatör paketi. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const {
  createDiagnosticsShare, decodeAttachments, pruneIssueAttachments, compactSummary, MAX_ATTACHMENT_BYTES,
} = require('../server/lib/diagnostics-share');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png-body')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpg-body')]);
const b64 = buffer => ({ type: 'image/png', data: buffer.toString('base64') });

async function tempRoot(t, prefix) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
function unzipStored(buffer) {
  const files = {};
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const size = buffer.readUInt32LE(offset + 18), nameLength = buffer.readUInt16LE(offset + 26);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    files[name] = buffer.subarray(offset + 30 + nameLength, offset + 30 + nameLength + size);
    offset += 30 + nameLength + size;
  }
  return files;
}
async function setupService(t, extra = {}) {
  const root = await tempRoot(t, 'diag-shots-');
  const shared = path.join(root, 'shared'), local = path.join(root, 'local'), logs = path.join(root, 'logs');
  await Promise.all([shared, local, logs].map(dir => fs.mkdir(dir, { recursive: true })));
  await fs.writeFile(path.join(logs, 'backend.log'), '[PERF] APP_BOOT_START +0ms\n');
  let clock = Date.parse('2026-12-15T09:00:00Z');
  const lines = [], errors = [];
  const service = createDiagnosticsShare({
    localDataRoot: local, logRoots: { desktop: logs, server: logs }, appVersion: '9.9.9',
    getDeviceId: () => 'device-1', getSyncRoot: async () => shared, getIdentity: () => ({ userId: 'u1', displayName: 'Ayşe' }),
    log: line => lines.push(line), onError: error => errors.push(error), userName: 'tester', hostName: 'host-x',
    now: () => new Date(clock), ...extra,
  });
  const deviceDir = path.join(shared, 'BUYER_LOG_SYNC', 'diagnostics', 'device-1');
  return { root, shared, local, logs, service, lines, errors, deviceDir, localShots: path.join(local, 'diagnostics-attachments'), tick: (ms = 31000) => { clock += ms; } };
}

test('attachments are accepted only as bounded PNG/JPEG base64 identified by their signature', () => {
  assert.deepEqual(decodeAttachments(undefined), []);
  assert.deepEqual(decodeAttachments(null), []);
  const decoded = decodeAttachments([b64(PNG), { type: 'image/png', data: JPG.toString('base64') }]);
  assert.deepEqual(decoded.map(item => item.ext), ['png', 'jpg'], 'type comes from the file signature, not the declared type');
  assert.ok(decoded[0].bytes.equals(PNG));
  const rejects = (input, code) => assert.throws(() => decodeAttachments(input), error => error.code === code && error.statusCode >= 400, code);
  rejects('x', 'DIAGNOSTICS_ATTACHMENT_INVALID');
  rejects([b64(PNG), b64(PNG), b64(PNG), b64(PNG)], 'DIAGNOSTICS_ATTACHMENT_TOO_MANY');
  rejects([{ data: Buffer.from('GIF89a....').toString('base64') }], 'DIAGNOSTICS_ATTACHMENT_TYPE');
  rejects([{ data: 'not base64!' }], 'DIAGNOSTICS_ATTACHMENT_INVALID');
  rejects([{ data: '' }], 'DIAGNOSTICS_ATTACHMENT_INVALID');
  rejects([{ data: 'A'.repeat(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4) }], 'DIAGNOSTICS_ATTACHMENT_TOO_LARGE');
});

test('budget pruning keeps the newest report and drops older screenshots first', () => {
  const issue = (id, bytes) => ({ id, at: id, attachments: bytes.map((size, index) => ({ file: `${id}-${index + 1}.png`, bytes: size })) });
  const out = pruneIssueAttachments([issue('aaaaaaa1', [6]), { id: 'plain' }, issue('aaaaaaa2', [4]), issue('aaaaaaa3', [5, 5])], 15);
  assert.deepEqual(out.map(item => (item.attachments || []).length), [0, 0, 1, 2]);
  assert.equal(out[0].attachmentsPruned, 1);
  assert.equal(out[1].attachmentsPruned, undefined);
  // En yeni bildirim bütçeden büyük olsa da tutulur.
  assert.equal(pruneIssueAttachments([issue('aaaaaaa4', [20])], 15)[0].attachments.length, 1);
});

test('issue screenshots are stored locally, copied once to the device folder and listed in the summary', async t => {
  const { service, lines, deviceDir, localShots } = await setupService(t);
  const result = await service.reportIssue({ note: 'CP boş geldi', activeModule: 'cp', attachments: [b64(PNG), b64(JPG)] });
  const { issue } = result;
  assert.deepEqual(issue.attachments, [
    { file: `${issue.id}-1.png`, type: 'image/png', bytes: PNG.length },
    { file: `${issue.id}-2.jpg`, type: 'image/jpeg', bytes: JPG.length },
  ]);
  assert.deepEqual((await fs.readdir(localShots)).sort(), [`${issue.id}-1.png`, `${issue.id}-2.jpg`]);
  assert.equal(result.publish.published, true);
  assert.deepEqual(result.publish.attachments, { total: 2, written: 2, missing: 0 });
  const sharedShots = path.join(deviceDir, 'attachments');
  assert.ok((await fs.readFile(path.join(sharedShots, `${issue.id}-1.png`))).equals(PNG));
  assert.ok((await fs.readFile(path.join(sharedShots, `${issue.id}-2.jpg`))).equals(JPG));
  const summary = JSON.parse(await fs.readFile(path.join(deviceDir, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.issues[0].attachments, issue.attachments);
  assert.equal(compactSummary(summary).screenshots, 2);
  assert.ok(lines.some(line => line.startsWith(`[ISSUE] id=${issue.id} `) && line.includes(' shots=2 ')));
  // Sonraki yayın değişmeyen görüntüleri yeniden yazmaz.
  const before = (await fs.stat(path.join(sharedShots, `${issue.id}-1.png`))).mtimeMs;
  await fs.appendFile(path.join(path.dirname(localShots), '..', 'logs', 'backend.log'), 'more\n').catch(() => {});
  const again = await service.publish({ reason: 'periodic', force: true });
  assert.deepEqual(again.attachments, { total: 2, written: 0, missing: 0 });
  assert.equal((await fs.stat(path.join(sharedShots, `${issue.id}-1.png`))).mtimeMs, before);
});

test('an issue sent while a periodic share is running is published after it, with its screenshots', async t => {
  const { service, deviceDir } = await setupService(t);
  const periodic = service.publish({ reason: 'periodic', force: true });
  const { issue, publish } = await service.reportIssue({ note: 'eşzamanlı', attachments: [b64(PNG)] });
  assert.equal((await periodic).published, true);
  assert.equal(publish.published, true);
  // Bildirimin yanıtı kendi yayınıdır (süren periyodik turun sonucu değil).
  assert.equal(publish.attachments.total, 1);
  assert.equal(publish.attachments.error, undefined);
  assert.ok(fsSync.existsSync(path.join(deviceDir, 'attachments', `${issue.id}-1.png`)));
  const summary = JSON.parse(await fs.readFile(path.join(deviceDir, 'summary.json'), 'utf8'));
  assert.equal(summary.reason, 'issue');
  assert.equal(summary.issues.at(-1).id, issue.id);
});

test('reports without screenshots never touch an attachments folder', async t => {
  const { service, deviceDir, localShots } = await setupService(t);
  const result = await service.reportIssue({ note: 'yavaş' });
  assert.equal(result.issue.attachments, undefined, 'issue record shape is unchanged without screenshots');
  assert.deepEqual(result.publish.attachments, { total: 0, written: 0, missing: 0 });
  assert.equal(fsSync.existsSync(path.join(deviceDir, 'attachments')), false);
  assert.equal(fsSync.existsSync(localShots), false);
});

test('an invalid screenshot is rejected before the rate limit and writes nothing', async t => {
  const { service, localShots } = await setupService(t);
  await assert.rejects(service.reportIssue({ note: 'x', attachments: [{ data: Buffer.from('<svg/>').toString('base64') }] }), error => error.code === 'DIAGNOSTICS_ATTACHMENT_TYPE' && error.statusCode === 415);
  assert.equal(fsSync.existsSync(localShots), false);
  assert.equal(service.status().issues.length, 0);
  const ok = await service.reportIssue({ note: 'x', attachments: [b64(PNG)] });
  assert.equal(ok.issue.attachments.length, 1, 'the corrected retry is not rate limited');
});

test('screenshots of reports that fall out of the history are removed locally and from the device folder', async t => {
  const { service, deviceDir, localShots, tick } = await setupService(t);
  const first = (await service.reportIssue({ note: 'ilk', attachments: [b64(PNG)] })).issue;
  assert.ok(fsSync.existsSync(path.join(deviceDir, 'attachments', `${first.id}-1.png`)));
  for (let i = 0; i < 20; i++) { tick(); await service.reportIssue({ note: `n${i}` }); }
  assert.ok(service.status().issues.every(issue => issue.id !== first.id));
  assert.deepEqual(await fs.readdir(localShots), []);
  assert.equal(fsSync.existsSync(path.join(deviceDir, 'attachments', `${first.id}-1.png`)), false);
});

test('with sharing off screenshots stay on this device and are published when sharing is turned on', async t => {
  const { service, deviceDir, localShots } = await setupService(t);
  await service.setEnabled(false);
  const { issue, publish } = await service.reportIssue({ note: 'kapalı', attachments: [b64(PNG)] });
  assert.equal(publish.skipped, 'disabled');
  assert.ok(fsSync.existsSync(path.join(localShots, `${issue.id}-1.png`)));
  assert.equal(fsSync.existsSync(deviceDir), false);
  await service.setEnabled(true);
  await service.publish({ reason: 'enabled', force: true });
  assert.ok(fsSync.existsSync(path.join(deviceDir, 'attachments', `${issue.id}-1.png`)));
  // Kapatınca cihaz klasörüyle birlikte paylaşılmış görüntüler de silinir.
  await service.setEnabled(false);
  assert.equal(fsSync.existsSync(deviceDir), false);
  assert.ok(fsSync.existsSync(path.join(localShots, `${issue.id}-1.png`)));
});

test('a screenshot write failure still publishes logs and retries on the next periodic share', async t => {
  const { service, deviceDir } = await setupService(t);
  await fs.mkdir(deviceDir, { recursive: true });
  await fs.writeFile(path.join(deviceDir, 'attachments'), 'blocking file');
  const { issue, publish } = await service.reportIssue({ note: 'engel', attachments: [b64(PNG)] });
  assert.equal(publish.published, true);
  assert.ok(publish.attachments.error, JSON.stringify(publish));
  assert.ok(fsSync.existsSync(path.join(deviceDir, 'summary.json')));
  await fs.rm(path.join(deviceDir, 'attachments'));
  const retry = await service.publish({ reason: 'periodic' });
  assert.equal(retry.published, true, 'digest is not committed while screenshots are missing');
  assert.ok(fsSync.existsSync(path.join(deviceDir, 'attachments', `${issue.id}-1.png`)));
  assert.equal((await service.publish({ reason: 'periodic' })).skipped, 'unchanged');
});

test('moderator bundle carries screenshots and ignores names outside the attachment pattern', async t => {
  const { shared, service, deviceDir } = await setupService(t);
  const { issue } = await service.reportIssue({ note: 'paket', attachments: [b64(PNG)] });
  // Sahte cihaz: geçerli özet ama yol kaçışı deneyen ek adı.
  const forged = path.join(shared, 'BUYER_LOG_SYNC', 'diagnostics', 'device-2');
  await fs.mkdir(path.join(forged, 'attachments'), { recursive: true });
  await fs.writeFile(path.join(forged, 'summary.json'), JSON.stringify({ schemaVersion: 1, deviceId: 'device-2', displayName: 'Bora', issues: [{ at: '2026-12-15T08:00:00Z', attachments: [{ file: '../summary.json' }, { file: 'deadbeef-1.png' }] }] }));
  await fs.writeFile(path.join(forged, 'attachments', 'deadbeef-1.png'), PNG);
  const bundle = await service.buildBundle();
  const files = unzipStored(bundle.buffer);
  assert.ok(files[`Ayse-device-1/attachments/${issue.id}-1.png`].equals(PNG));
  assert.ok(files['Bora-device-2/attachments/deadbeef-1.png']);
  assert.ok(Object.keys(files).every(name => !name.includes('..')));
  const index = JSON.parse(files['index.json'].toString('utf8'));
  assert.equal(index.attachmentsSkipped, 0);
  const mine = index.devices.find(device => device.deviceId === 'device-1');
  assert.ok(mine.files.includes(`attachments/${issue.id}-1.png`));
  assert.equal(mine.screenshots, 1);
  assert.match(zlib.gunzipSync(files['Ayse-device-1/backend.log.gz']).toString('utf8'), /APP_BOOT_START/);
  assert.ok(fsSync.existsSync(path.join(deviceDir, 'summary.json')));
});

test('dialog, route and moderator list keep the screenshot contract (source contract)', () => {
  const read = file => fsSync.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const server = read('server/server.js');
  assert.match(server, /app\.post\('\/api\/diagnostics\/issues', express\.json\(\{ limit:'13mb' \}\)/);
  assert.match(server, /attachments:req\.body && req\.body\.attachments/);
  const dialog = read('public/diagnostics-share-ui.js');
  // Pencere açıkken yapıştırma window yakalama aşamasında alınır ve arkadaki modüle geçmez.
  assert.match(dialog, /window\.addEventListener\('paste', onPaste, true\)/);
  assert.match(dialog, /window\.removeEventListener\('paste', onPaste, true\)/);
  assert.match(dialog, /event\.stopImmediatePropagation\(\);\n\s+const clipboard = event\.clipboardData;/);
  // Excel hücreleri metin + resim taşır: metin varsa not alanına metin yapıştırılır.
  assert.match(dialog, /if \(text && text\.trim\(\)\) return;\n\s+event\.preventDefault\(\);\n\s+void addShots\(files\);/);
  assert.match(dialog, /<input type="file" accept="image\/\*" multiple hidden data-diag-shot-file>/);
  assert.match(dialog, /URL\.revokeObjectURL/);
  assert.match(dialog, /const MAX_SHOTS = 3, MAX_SHOT_BYTES = 3 \* 1024 \* 1024/);
  assert.match(dialog, /tr\('Ekran görüntüsü ekle', 'Add screenshot'\)/);
  assert.match(dialog, /tr\('Ekran görüntüleri maskelenmez: [^']+', 'Screenshots are not masked: [^']+'\)/);
  assert.match(dialog, /body: JSON\.stringify\(\{ note: text, activeModule: document\.body\.dataset\.activeTab \|\| '', attachments \}\)/);
  const health = read('public/sync-health-ui.js');
  assert.match(health, /device\.screenshots\?` · \$\{num\(device\.screenshots\)\} \$\{tx\('görüntü','screenshots'\)\}`:''/);
});
