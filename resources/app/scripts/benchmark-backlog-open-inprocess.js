'use strict';
// I akışı (2026-12-06): Backlog ilk açılışının hesap işçisi payı — süreç içi, sabit saatle.
// Girdi: gerçek sunucudan yakalanmış işçi girdileri (source-*.v8 + task-*-backlog-<tür>.v8; yakalama yaması
// docs/performance/e2e-20261206/I/README.md içinde). Her çağrı YENİ süreçte koşulur (ilk açılış = soğuk JIT).
//   node scripts/benchmark-backlog-open-inprocess.js --app-root <kök>/resources/app --cap <dizin> [--task v3-items]
//     [--calls 1] [--then delivery-items] [--fixed-now <ISO>] [--prof <dosya.cpuprofile>] [--dump <json>]
// --delivery-model: Teslimat Riski okuma modelini (okuma modeli işçisi payı) varsayılan ayarlarla iki adımda koşar
//   (tarih anahtarları → analiz) ve yanıt gövdesinin SHA-256'sını verir; gövdede generatedAt vardır, eşdeğerlik için --fixed-now gerekir.
// --then: ilk görevden sonra aynı süreçte (satır belleği isabetiyle, üretimdeki sıra) ikinci görevi koşar.
// Çıktı (tek satır JSON): faz süreleri (ms), satır sayısı, serileştirilmiş çıktının SHA-256'sı, heap/RSS.
// Saat açık girdidir: --fixed-now ile `new Date()` ve Date.now() sabitlenir (eşdeğerlik karşılaştırması için).
const fs = require('node:fs'), path = require('node:path'), v8 = require('node:v8'), crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const app = path.resolve(arg('--app-root', path.join(__dirname, '..'))), cap = path.resolve(arg('--cap', '.'));
const taskKind = arg('--task', 'v3-items'), calls = Number(arg('--calls', 1)), fixedNow = arg('--fixed-now', null), prof = arg('--prof', null), dump = arg('--dump', null), thenKind = arg('--then', null), deliveryModel = process.argv.includes('--delivery-model');

if (fixedNow) {
  const Native = Date, fixed = new Native(fixedNow).getTime();
  if (!Number.isFinite(fixed)) throw Error('--fixed-now geçersiz');
  Native.now = () => fixed;
  globalThis.Date = new Proxy(Native, {
    construct(target, args, newTarget) { return Reflect.construct(target, args.length ? args : [fixed], newTarget === globalThis.Date ? target : newTarget); },
    apply(target) { return new target(fixed).toString(); },
  });
}
const files = fs.readdirSync(cap);
const sourceFile = files.find(name => /^source-.*\.v8$/.test(name));
const taskFile = files.filter(name => name.endsWith('-backlog-' + taskKind + '.v8')).sort()[Number(arg('--index', 0))];
if (!sourceFile || !taskFile) throw Error('Yakalama dosyası yok: ' + cap + ' / ' + taskKind);
const source = v8.deserialize(fs.readFileSync(path.join(cap, sourceFile)));
const { params } = v8.deserialize(fs.readFileSync(path.join(cap, taskFile)));

globalThis.BLCanonicalFields = require(path.join(app, 'server/lib/canonical-fields'));
const dates = require(path.join(app, 'public/date-dimension'));
if (params?.calendar?.configured) dates.setMerchCalendar(params.calendar.calendar); else dates.clearMerchCalendar();
const parse = require(path.join(app, 'server/lib/parse')), tasks = require(path.join(app, 'server/lib/compute-tasks'));
const items = require(path.join(app, 'server/lib/read-model/backlog-v3-items'));

const phases = {};
const wrap = (object, name, label) => { const original = object[name]; if (typeof original !== 'function') return; object[name] = function () { const s = performance.now(); try { return original.apply(this, arguments); } finally { phases[label] = (phases[label] || 0) + performance.now() - s; } }; };
wrap(parse, 'applyDateOverrides', 'scope.applyDateOverrides');
wrap(parse, 'backlogCustomDimensionContext', 'customContext');
wrap(parse, 'prepareBacklogQuery', 'prepareQuery');
wrap(parse, 'buildBacklogTemplateRows', 'templateRows');
wrap(items, 'build', 'v3Build');
wrap(items, 'buildDelivery', 'deliveryBuild');

(async () => {
  let session = null;
  if (prof) { session = new (require('node:inspector').Session)(); session.connect(); await new Promise(r => session.post('Profiler.enable', r)); await new Promise(r => session.post('Profiler.start', r)); }
  const out = { app, task: taskKind, taskFile, calls: [] };
  for (let i = 0; i < calls; i++) {
    for (const key of Object.keys(phases)) delete phases[key];
    tasks._clearRowsMemo();
    const s = performance.now(), result = tasks.buildBacklog(taskKind, source, params), buildMs = performance.now() - s;
    const s2 = performance.now(), json = tasks.serialize(result, 'api'), serializeMs = performance.now() - s2;
    const hash = crypto.createHash('sha256').update(json).digest('hex');
    if (dump && i === 0) fs.writeFileSync(dump, json);
    const round = Object.fromEntries(Object.entries(phases).map(([key, value]) => [key, Math.round(value)]));
    out.calls.push({ buildMs: Math.round(buildMs), serializeMs: Math.round(serializeMs), phases: round, count: result.count ?? result.rows?.length ?? null, bytes: Buffer.byteLength(json), hash });
  }
  if (thenKind) {
    const file = files.filter(name => name.endsWith('-backlog-' + thenKind + '.v8')).sort()[0];
    if (!file) throw Error('Yakalama dosyası yok: ' + thenKind);
    const next = v8.deserialize(fs.readFileSync(path.join(cap, file))).params;
    for (const key of Object.keys(phases)) delete phases[key];
    const s = performance.now(), result = tasks.buildBacklog(thenKind, source, next), buildMs = performance.now() - s;
    const s2 = performance.now(), json = tasks.serialize(result, 'api'), serializeMs = performance.now() - s2;
    out.then = { task: thenKind, buildMs: Math.round(buildMs), serializeMs: Math.round(serializeMs), phases: Object.fromEntries(Object.entries(phases).map(([key, value]) => [key, Math.round(value)])), count: result.count ?? null, bytes: Buffer.byteLength(json), hash: crypto.createHash('sha256').update(json).digest('hex') };
  }
  if (deliveryModel) {
    const zlib = require('node:zlib'), model = require(path.join(app, 'server/lib/read-model/backlog-v3-model'));
    const Engine = require(path.join(app, 'public/backlog-delivery-engine.js')), Insights = require(path.join(app, 'public/backlog-delivery-insights.js'));
    const file = files.filter(name => name.endsWith('-backlog-delivery-items.v8')).sort()[0];
    const buffer = zlib.gzipSync(Buffer.from(tasks.serialize(tasks.buildBacklog('delivery-items', source, v8.deserialize(fs.readFileSync(path.join(cap, file))).params), 'api')), { level: 4 });
    const run = (payload, request) => { const result = model.execute({ datasetKey: 'bench', buffer: payload, request }); return { body: JSON.parse(zlib.gunzipSync(Buffer.from(result.buffer)).toString('utf8')), timing: result.timing }; };
    const request = { panel: 'delivery', delivery: { settings: { ...Engine.DEFAULT_SETTINGS }, bounds: null, today: Engine.defaultOrdinal(new Date()), lang: 'tr', preferences: Insights.defaultPreferences(), customRules: [], catalog: null, ordinals: null } };
    const first = run(buffer, request);
    request.delivery.ordinals = { token: 'bench', values: first.body.dateKeys.map(key => { const value = Engine.defaultOrdinal(Engine.valueOfDateKey(key)); return Number.isFinite(value) ? value : null; }) };
    const second = run(null, request);
    out.deliveryModel = { decodeMs: Math.round(first.timing.decodeMs), datesMs: Math.round(first.timing.computeMs), analysisMs: Math.round(second.timing.computeMs), orders: second.body.model?.orderCount ?? null,
      hash: crypto.createHash('sha256').update(JSON.stringify(second.body)).digest('hex') };
    model._releaseAll();
  }
  if (session) { const profile = await new Promise((resolve, reject) => session.post('Profiler.stop', (error, value) => error ? reject(error) : resolve(value.profile))); fs.writeFileSync(prof, JSON.stringify(profile)); }
  const memory = process.memoryUsage();
  out.heapUsedMiB = Math.round(memory.heapUsed / 1048576); out.rssMiB = Math.round(memory.rss / 1048576);
  out.peakRssMiB = Math.round(process.resourceUsage().maxRSS / 1024);
  console.log(JSON.stringify(out));
  tasks._clearRowsMemo();
})().catch(error => { console.error(error); process.exit(1); });
