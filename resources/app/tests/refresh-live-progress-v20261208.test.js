'use strict';

/*
 * 2026-12-08 — Yenileme penceresi anlık işi göstermiyordu.
 *
 * Saha bulgusu: ASAS ve IAS sorguları sunucuda paralel çalışırken pencere
 * "1/3 adım · IAS Sırada" gösteriyordu; uzun model sorgusu boyunca hangi işin
 * sürdüğü hiç görünmüyordu. Kök neden iki parçalı:
 *  1. Model sorgusu için yalnız sorgu BİTTİKTEN sonra geriye dönük ölçüm
 *     yazılıyordu; sürmekte olan sorgunun "start" olayı yoktu.
 *  2. İstemci üç adımı sıralı tek bir indeksle çiziyordu.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
const REFRESH = fs.readFileSync(path.join(ROOT, 'server', 'lib', 'model-refresh.js'), 'utf8');

const labels = APP.slice(APP.indexOf('const REFRESH_PHASE_LABELS'), APP.indexOf('function refreshSeconds'));
const source = APP.slice(APP.indexOf('function refreshCompactConnectionKind'), APP.indexOf('function refreshCompactStepHtml'));
function load(lang = 'tr') {
  const ctx = { WeakMap, Date, Math, Number, String, Array, window: {}, appLang: lang, fmtDurationSn: ms => `${Math.round(ms / 1000)} s` };
  vm.runInNewContext(`${labels};function refreshSeconds(ms){return fmtDurationSn(ms);}${source};
    this.steps=job=>refreshCompactStepStates(job).map(step=>step.state);
    this.detail=refreshCompactLiveDetail;`, ctx);
  return ctx;
}

const parallelJob = {
  running: true, phase: 'database', elapsedMs: 42000,
  phases: [{ phase: 'source-setup', ms: 100 }, { phase: 'database', ms: 41000, running: true }],
  operations: [
    { type: 'start', connection: 'ASAS (srv / cat)', source: 'asas', operation: 'model-query' },
    { type: 'start', connection: 'IASv2 (srv / ias)', source: 'antrepo', operation: 'model-query' },
  ],
  activeOperations: [
    { connection: 'ASAS (srv / cat)', source: 'asas', operation: 'model-query', elapsedMs: 40000 },
    { connection: 'IASv2 (srv / ias)', source: 'antrepo', operation: 'model-query', elapsedMs: 39000 },
  ],
};

test('paralel ASAS ve IAS sorguları ikisi birden "sürüyor" görünür (IAS sırada değil)', () => {
  const ctx = load();
  assert.deepEqual([...ctx.steps(parallelJob)], ['active', 'active', 'pending']);
});

test('aktif adım o an çalışan işlemi ve sunucu süresini gösterir', () => {
  const tr = load('tr');
  assert.equal(tr.detail(parallelJob, 1, false), 'Sorgu sunucuda çalışıyor · 40 s');
  assert.equal(tr.detail(parallelJob, 2, true), 'Query running on the server · 39 s');
});

test('ASAS bitip IAS sürerken ASAS tamamlandı, IAS sürüyor görünür', () => {
  const ctx = load();
  const job = {
    ...parallelJob,
    operations: [...parallelJob.operations, { type: 'end', connection: 'ASAS (srv / cat)', source: 'asas', operation: 'model-query' }],
    activeOperations: [parallelJob.activeOperations[1]],
  };
  assert.deepEqual([...ctx.steps(job)], ['done', 'active', 'pending']);
});

test('IAS hiç sorgulanmadan kaydetmeye geçilirse IAS "kullanılmadı" olur; kaydetme fazı canlı görünür', () => {
  const ctx = load();
  const job = {
    running: true, phase: 'saving',
    phases: [{ phase: 'database' }, { phase: 'comparing' }, { phase: 'saving', ms: 2000, running: true }],
    operations: [
      { type: 'start', connection: 'ASAS', source: 'asas', operation: 'model-query' },
      { type: 'end', connection: 'ASAS', source: 'asas', operation: 'model-query' },
      { type: 'start', connection: 'Local storage', operation: 'snapshot-save' },
    ],
    activeOperations: [{ connection: 'Local storage', operation: 'snapshot-save', elapsedMs: 1500 }],
  };
  assert.deepEqual([...ctx.steps(job)], ['done', 'skipped', 'active']);
  assert.equal(ctx.detail(job, 3, false), 'Snapshot kaydediliyor · 2 s');
});

test('Excel fazları ilgili kaynağın adımında canlı görünür', () => {
  const ctx = load();
  const job = { running: true, phase: 'asas-excel-refresh', phases: [{ phase: 'asas-excel-refresh', ms: 5000 }], operations: [], activeOperations: [] };
  assert.deepEqual([...ctx.steps(job)], ['active', 'pending', 'pending']);
  assert.equal(ctx.detail(job, 1, false), 'ASAS Excel yenileme · 5 s');
});

test('sunucu model sorgusu için canlı başlangıç/bitiş yayınlar ve açık işlemleri sunucu saatiyle döndürür', () => {
  const query = REFRESH.slice(REFRESH.indexOf('async function queryConnectionRows'), REFRESH.indexOf('function resolveRoleTargets'));
  assert.match(query, /type:'start', category:'query', connection:label, source:normalizedRole\(item\), operation:'model-query'/);
  assert.match(query, /endLiveQuery\(error\);/);
  assert.match(query, /endLiveQuery\(null\);/);
  assert.match(SERVER, /activeOperations: refreshActiveOperations\(job\)/);
  const fn = new Function(`${SERVER.slice(SERVER.indexOf('function refreshActiveOperations'), SERVER.indexOf('function refreshJobState'))}; return refreshActiveOperations;`)();
  const job = { running: true, operations: [
    { type: 'start', connection: 'A', operation: 'mapping-check', timestampMs: 0 },
    { type: 'end', connection: 'A', operation: 'mapping-check', timestampMs: 10 },
    { type: 'start', connection: 'A', source: 'asas', operation: 'model-query', timestampMs: 10 },
  ] };
  const open = fn(job, 5010);
  assert.equal(open.length, 1);
  assert.equal(open[0].operation, 'model-query');
  assert.equal(open[0].elapsedMs, 5000);
  assert.equal(open[0].source, 'asas');
  assert.deepEqual(fn({ ...job, running: false }, 5010), []);
});
