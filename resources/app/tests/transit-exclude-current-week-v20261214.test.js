'use strict';

// Yol Süreleri: "içinde bulunulan haftayı hariç tut" ayarı.
// Gerekçe: devam eden haftada yalnız erken gelen parsiyeller antrepoya girmiş
// olur; o haftayı katmak süreleri kısa gösterir. Ayar açıkken pencere bu
// haftanın başlangıcından bir gün önce biter ve seçilen ufuk tam haftalardan kurulur.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const TA = require('../public/transit-analysis');
const SM = require('../public/transit-stage-model');

test('windowRange: bu hafta hariç tutulunca pencere önceki haftanın sonunda biter', () => {
  // 2026-10-02 Cuma; ISO hafta 2026-09-28 Pazartesi başlar.
  assert.deepEqual(TA.windowRange('w4', '2026-10-02', { excludeCurrentWeek: true }),
    { key: 'w4', from: '2026-08-31', to: '2026-09-27', granularity: 'week', excludeCurrentWeek: true });
  assert.deepEqual(TA.windowRange('m3', '2026-10-02', { excludeCurrentWeek: true }),
    { key: 'm3', from: '2026-06-28', to: '2026-09-27', granularity: 'month', excludeCurrentWeek: true });
  assert.deepEqual(TA.windowRange('all', '2026-10-02', { excludeCurrentWeek: true }),
    { key: 'all', from: '', to: '2026-09-27', granularity: 'month', excludeCurrentWeek: true });
  // Ayar kapalıyken şekil ve sonuç değişmez.
  assert.deepEqual(TA.windowRange('w4', '2026-10-02'), { key: 'w4', from: '2026-09-05', to: '2026-10-02', granularity: 'week' });
  assert.deepEqual(TA.windowRange('w4', '2026-10-02', { excludeCurrentWeek: false }), TA.windowRange('w4', '2026-10-02'));
  // Haftanın ilk günü de bu haftadır: dün biter.
  assert.equal(TA.windowRange('w1', '2026-09-28', { excludeCurrentWeek: true }).to, '2026-09-27');
});

test('analiz ve aşama modeli bu haftanın parsiyellerini dışarıda bırakır ve ayarı taşır', () => {
  const range = TA.windowRange('w4', '2026-10-02', { excludeCurrentWeek: true });
  const ship = entry => ({ country: 'ÇİN', vehicle: 'Gemi', qty: 100, arrived: true, loadingRequest: '2026-07-01', handover: '2026-07-05', eta: '2026-08-20', ...entry });
  const list = [ship({ warehouseEntry: '2026-09-10' }), ship({ warehouseEntry: '2026-09-29' })];
  const a = TA.buildFromShipments(list, { today: '2026-10-02', fromDate: range.from, toDate: range.to, granularity: range.granularity, window: range.key, excludeCurrentWeek: range.excludeCurrentWeek, scope: 'company' });
  assert.equal(a.stats.used, 1);
  assert.equal(a.stats.outOfWindow, 1);
  assert.deepEqual(a.window, { key: 'w4', from: '2026-08-31', to: '2026-09-27', granularity: 'week', excludeCurrentWeek: true });
  assert.equal(TA.normalizeAnalysis(a).window.excludeCurrentWeek, true);

  const source = require('../server/lib/transit-analysis-source');
  const model = SM.buildModel(list.map(s => ({ ...s, cutOff: '2026-07-08', actualLoading: '2026-07-10' })), {
    today: '2026-10-02', fromDate: range.from, toDate: range.to, window: range.key, excludeCurrentWeek: true,
  });
  assert.equal(model.excludeCurrentWeek, true);
  assert.equal(model.toDate, '2026-09-27');
  assert.equal(model.stats.outOfWindow, 1);
  assert.equal(SM.normalizeModel({ ...model, excludeCurrentWeek: 'yes' }).excludeCurrentWeek, false, 'yalnız gerçek true kabul edilir');
  assert.equal(typeof source.buildStageModel, 'function');
});

test('ayar uçtan uca bağlıdır: arayüz, istemci önbelleği, canlı uç ve model kaydı', () => {
  const root = path.join(__dirname, '..');
  const ui = fs.readFileSync(path.join(root, 'public/transit-analysis-ui.js'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'server/server.js'), 'utf8');
  const src = fs.readFileSync(path.join(root, 'server/lib/transit-analysis-source.js'), 'utf8');
  assert.match(ui, /data-ta-exclude-week/);
  assert.match(ui, /L\('Bu haftayı hariç tut', 'Exclude current week'\)/);
  assert.match(ui, /liveKey=params=>\[[^\]]*excludeCurrentWeek/, 'istemci önbellek anahtarı ayarı ayırır');
  assert.match(ui, /excludeCurrentWeek:\s*!!params\.excludeCurrentWeek/, 'model kaydı ayarı gönderir');
  assert.match(server, /req\.query\.xcw === '1'/);
  assert.match(server, /body\.excludeCurrentWeek === true/);
  assert.match(server, /cacheKey = `\$\{antrepoItem\.id \|\| ''\}\|\$\{window\}\|\$\{range\.from\}\|\$\{range\.to\}`/, 'şirket sorgu önbelleği bitiş tarihini de ayırır');
  assert.match(src, /windowRange\(window \|\| 'y1', todayIso, \{ excludeCurrentWeek \}\)/);
  assert.match(src, /windowRange\(window \|\| 'all', todayIso, \{ excludeCurrentWeek \}\)/);
});
