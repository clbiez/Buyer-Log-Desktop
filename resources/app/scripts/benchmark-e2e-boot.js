'use strict';
// Akış A (açılış) L2 A/B ölçümü — 2026-12-06 uçtan uca hızlandırma çalışması.
// benchmark-e2e-baseline.js ile aynı izole sentetik kurulum (seed 7, gerçek sunucu + headless
// Chromium); farkı: yalnız açılışı ve açılış sonrası ilk niyetleri ölçer, iki kökü AYNI süreçte
// dönüşümlü koşar ve eşdeğerlik hash'i üretir. Ürün kodu değişmez; ölçüt tanımları bu dosyadadır.
//   node scripts/benchmark-e2e-boot.js --variants main=../bl-main/resources/app,cand=. \
//     --rows 30000 --pairs 3 --out /tmp/boot-ab.json [--scenarios settled,early-cp,...] [--window 22000]
// Senaryolar (her biri taze tarayıcı = soğuk HTTP önbelleği):
//   settled          : perde kalkar → sabit gözlem penceresi (uzun görev, istek, tepe heap) → sırayla
//                      CP / Siparişler / Koleksiyon ilk niyeti → eşdeğerlik hash'leri.
//   early-<sekme>    : perde kalkar kalkmaz ilk niyet (cp | orders | koleksiyon) → görünür satır.
//   mid-<sekme>      : perde kalktıktan 3 sn sonra (arka plan hazırlığı sürerken) ilk niyet.
// Ölçütler: readyMs/openMs (gezinme → Devam düğmesi / perde kalkışı), pencere içi uzun görevler,
// istek sayısı/bayt (aktarım), tepe/son renderer heap (CDP), niyet → görünür satır (rowMs).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : process.argv[i + 1]; };
const rows = Number(arg('--rows', 30000)), pairs = Number(arg('--pairs', 3)), windowMs = Number(arg('--window', 22000));
const out = path.resolve(arg('--out', 'boot-ab.json'));
// Sunucu hesap okuma önbelleği 60 sn TTL'lidir (server/lib/compute-read-service.js): aynı değişkenin
// art arda iki açılışı arasında bu süre geçmezse görsel registry yanıtı önbellekten döner ve CP
// yükleme süresi iki modlu olur. Her örnek, değişkenin önceki örneği bittikten en az bu kadar sonra başlar.
const minGapMs = Number(arg('--min-gap', 65000));
// Akış G eki (ölçüt tanımları değişmez; yalnız ek alanlar): early-/mid- senaryolarında ilk boyamanın ve hazırlık
// bittikten sonraki son durumun görünür tablo hash'i + tam eşdeğerlik hash'leri. Sunucu RSS'i her örnekte yazılır.
const postEquivalence = process.argv.includes('--post-equivalence');
const profileOut = arg('--profile', ''); // settled senaryosunda açılış penceresinin ham CPU profili (yalnız atıf içindir)
const scenarios = String(arg('--scenarios', 'settled,early-cp,early-orders,early-koleksiyon')).split(',').filter(Boolean);
const variants = String(arg('--variants', 'cand=' + path.join(__dirname, '..'))).split(',').map(item => { const at = item.indexOf('='); return { name: item.slice(0, at), app: path.resolve(item.slice(at + 1)) }; });
const delay = ms => new Promise(r => setTimeout(r, ms));
const report = { rows, pairs, windowMs, minGapMs, scenarios, startedAt: new Date().toISOString(), variants: {}, samples: [], errors: [] };
const save = () => fs.writeFileSync(out, JSON.stringify(report, null, 1));
const ROW_SELECTOR = { cp: '#cpTable tbody tr[data-id]', orders: '#ordersTable tbody tr[data-id]', koleksiyon: '#kolTable tbody tr, #kolTable thead th, #kolEmptyState' };
// Not: sentetik fixture'da Koleksiyon çalışma alanı boştur; Koleksiyon niyeti "tablo başlığı veya boş durum görünür" olarak ölçülür.

function installPageProbe() {
  const P = window.__boot = { longTasks: [], inflight: 0, lastNetAt: 0, fetches: [], events: {} };
  try { new PerformanceObserver(list => { for (const t of list.getEntries()) P.longTasks.push({ s: Math.round(t.startTime), d: Math.round(t.duration) }); }).observe({ type: 'longtask', buffered: true }); } catch (_) {}
  for (const name of ['bl:primary-screen-ready', 'bl:startup-ready', 'bl:startup-complete', 'bl:background-warmup-done']) window.addEventListener(name, () => { if (P.events[name] == null) P.events[name] = Math.round(performance.now()); });
  // Aşama CPU'su: açılış zincirinin eşzamanlı üst düzey fonksiyonları sarılır (ürün kodu değişmez;
  // üst düzey function bildirimleri global bağlamadır, iç çağrılar da sarmalayıcıdan geçer).
  P.phases = {};
  document.addEventListener('DOMContentLoaded', () => {
    for (const name of ['reviveServerDates', 'applyPricingRulesToLoadedRows', 'applyCpStartupImageRegistry', 'buildCpPriorityIndex', 'buildCPFilters', 'buildOrdersFilters']) {
      const original = window[name]; if (typeof original !== 'function') continue;
      const stat = P.phases[name] = { calls: 0, ms: 0 };
      window[name] = function () { const s = performance.now(); try { return original.apply(this, arguments); } finally { stat.calls++; stat.ms += performance.now() - s; } };
    }
  }, true);
  const nativeFetch = window.fetch;
  window.fetch = function (input) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const rec = { url: String(url).replace(location.origin, '').slice(0, 100), s: Math.round(performance.now()), e: null };
    P.fetches.push(rec); P.inflight++;
    const done = () => { rec.e = Math.round(performance.now()); P.inflight--; P.lastNetAt = performance.now(); };
    return nativeFetch.apply(this, arguments).then(r => { done(); return r; }, e => { done(); throw e; });
  };
  const frame = () => new Promise(r => requestAnimationFrame(r));
  const clickHolds = clicked => { for (const hold of document.querySelectorAll('.blTriviaHold')) { if (hold.hidden || !hold.getClientRects().length) continue; const b = hold.querySelector('[data-hold-continue]'); if (b && b.getClientRects().length && !clicked.has(b)) { clicked.add(b); b.click(); } } };
  // İlk niyet: switchTab → ilk görünür veri satırı (+ çift rAF = boyanmış kare) → yerleşme.
  P.intent = async function (tab, selector, timeoutMs = 90000) {
    const ltStart = P.longTasks.length, fStart = P.fetches.length, clicked = new WeakSet(), t0 = performance.now();
    switchTab(tab);
    const syncMs = performance.now() - t0;
    let rowMs = null;
    while (performance.now() - t0 < timeoutMs) {
      clickHolds(clicked);
      const el = document.querySelector(selector);
      if (el && el.getClientRects().length) { await frame(); await frame(); rowMs = performance.now() - t0; if (window.__bootFirstPaint && P.firstPaint == null) P.firstPaint = await P.visibleDetail('#' + tab + 'Table tbody'); break; }
      await frame();
    }
    let settledAt = null, editableMs = null, priorityMs = null; const lockTrace = [];
    // Akış G eki: ilk satırdan sonra önceliklerin gerçek değerle ("Hesaplanıyor…" hücresi yok) göründüğü ilk an ve ilk
    // veri satırındaki salt-okunur (kilitli) hücre sayısının son değerine indiği an (= satırlar düzenlenebilir); 50 ms
    // yoklama. rowMs/settledMs tanımı değişmez.
    const probeBody = tab === 'cp' ? () => document.querySelector('#cpTable tbody') : null;
    while (performance.now() - t0 < timeoutMs) {
      clickHolds(clicked);
      if (probeBody && rowMs != null) { const body = probeBody(); if (body && body.querySelector('tr[data-id]')) { const locks = body.querySelector('tr[data-id]').querySelectorAll('td.viewOnlyCell').length; if (!lockTrace.length || lockTrace[lockTrace.length - 1][1] !== locks) lockTrace.push([Math.round(performance.now() - t0), locks]); if (priorityMs == null && !body.querySelector('td.cpComputedPending')) priorityMs = performance.now() - t0; } }
      const tasks = P.longTasks.slice(ltStart), lastLong = tasks.length ? Math.max(...tasks.map(t => t.s + t.d)) : 0;
      const last = Math.max(t0 + (rowMs || 0), P.lastNetAt > t0 ? P.lastNetAt : 0, lastLong), now = performance.now();
      if (P.inflight === 0 && now - last >= 800) { settledAt = last; break; }
      await new Promise(r => setTimeout(r, 50));
    }
    if (lockTrace.length) editableMs = lockTrace[lockTrace.length - 1][0];
    const tasks = P.longTasks.slice(ltStart).filter(t => t.s + t.d >= t0), fetches = P.fetches.slice(fStart);
    return { tab, syncMs: Math.round(syncMs), rowMs: rowMs == null ? null : Math.round(rowMs), settledMs: settledAt == null ? null : Math.round(settledAt - t0), editableMs: editableMs == null ? null : Math.round(editableMs), priorityMs: priorityMs == null ? null : Math.round(priorityMs), lockTrace,
      longTaskCount: tasks.length, longTaskTotalMs: tasks.reduce((a, t) => a + t.d, 0), longTaskMaxMs: tasks.reduce((a, t) => Math.max(a, t.d), 0),
      fetchCount: fetches.length, fetches: fetches.map(f => f.url.split('?')[0]) };
  };
  // Eşdeğerlik: tam CP/Siparişler satırları, görsel eşlemesi ve ortak öncelik dizini (yükleme
  // zamanı değil İÇERİK). Tembel yükleme adayı da aynı noktaya zorlanır; hash'ler eşit olmalıdır.
  P.equivalence = async function () {
    const sha = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 20);
    const enc = (key, value) => value instanceof Date ? 'D:' + value.getTime() : value instanceof Set ? { $set: [...value] } : value instanceof Map ? { $map: [...value] } : typeof value === 'function' ? undefined : value;
    const dump = value => JSON.stringify(value, function (key, value) { const raw = this[key]; return raw instanceof Date ? 'D:' + (isNaN(raw) ? 'NaN' : raw.getTime()) : enc(key, value); });
    const result = { steps: {} };
    const step = async (name, fn) => { const s = performance.now(); try { result.steps[name] = await fn(); } catch (e) { result.steps[name] = 'ERR ' + (e && e.message || e); } result.steps[name + 'Ms'] = Math.round(performance.now() - s); };
    await step('cpLoad', () => ensureCpLoaded({ deferRender: true }));
    await step('ordersLoad', () => ensureOrdersLoaded({ deferRender: true }));
    await step('feature', async () => { await window.BLPerf.ensureFeature('cpAssistant'); return true; });
    await step('cpPriorities', () => scheduleUnifiedPrioritiesForTable('cp'));
    await step('priorityIndex', () => window.BLCpPriorityIndex.ensure());
    await new Promise(r => setTimeout(r, 1500));
    const cp = state.cp && state.cp.rows || [], orders = state.orders && state.orders.rows || [];
    result.cpRows = cp.length; result.ordersRows = orders.length;
    result.cpRowsHash = await sha(dump(cp));
    result.ordersRowsHash = await sha(dump(orders));
    result.cpKeyOrderHash = await sha(JSON.stringify(cp.slice(0, 500).map(r => Object.keys(r))));
    result.ordersKeyOrderHash = await sha(JSON.stringify(orders.slice(0, 500).map(r => Object.keys(r))));
    result.imagemapHash = await sha(dump(state.overrides && state.overrides.imagemap || null));
    result.overridesHash = await sha(dump(state.overrides || null));
    const probe = [];
    for (const row of orders.slice(0, 4000).concat(cp.slice(0, 4000))) probe.push(window.BLCpPriorityIndex.lookup(row['Order Code'], row['Model Name'], row['C.Code']));
    result.priorityLookupHash = await sha(dump(probe));
    result.priorityReady = window.BLCpPriorityIndex.ready();
    result.cpDateTypes = await sha(dump(cp.slice(0, 2000).map(r => Object.entries(r).filter(([, v]) => v instanceof Date).map(([k]) => k))));
    result.cpFilterHtmlHash = await sha(['cpFilters', 'ordersFilters'].map(id => { const el = document.getElementById(id); return el ? el.textContent : ''; }).join('\u0001'));
    return result;
  };
  // Aşama mikro ölçümü (senaryo 'micro'): gerçek projeksiyon satırları üzerinde açılış adımlarının
  // profilleyici yanlılığı olmadan duvar saati maliyeti. Satırlar bu ölçüme özel taze kopyalardır.
  P.micro = async function (reps = 3) {
    const cpText = await (await fetch('/api/page-projection/cp', { cache: 'no-store' })).text(), ordersText = await (await fetch('/api/page-projection/orders', { cache: 'no-store' })).text();
    const registry = await (await fetch('/api/model-images/registry/cp', { cache: 'no-store' })).json();
    const out = { cpJsonMb: Math.round(cpText.length / 1048576), ordersJsonMb: Math.round(ordersText.length / 1048576) }, ms = {};
    const time = (name, fn) => { const s = performance.now(); fn(); (ms[name] = ms[name] || []).push(Math.round(performance.now() - s)); };
    for (let rep = 0; rep < reps; rep++) {
      let cp, orders;
      time('jsonParseCp', () => { cp = JSON.parse(cpText).rows; });
      time('jsonParseOrders', () => { orders = JSON.parse(ordersText).rows; });
      const all = cp.concat(orders);
      time('dateFieldsOnly', () => { for (const r of all) for (const k of CP_DATE_KEYS) if (k in r) coerceDateLoose(r[k]); });
      time('lineKeyOfRow', () => { for (const r of all) lineKeyOfRow(r); });
      time('sharedEditCodes', typeof lineCodeOfRow === 'function'
        ? () => { const codes = new Set(cp.map(row => row ? lineCodeOfRow(row) : '').filter(Boolean)); for (const row of cp) codes.has(lineCodeOfRow(row)); }
        : () => { const codes = new Set(cp.map(row => row ? lineKeyOfRow(row).split('|')[0] : '').filter(Boolean)); for (const row of cp) codes.has(lineKeyOfRow(row).split('|')[0]); });
      time('reviveServerDates', () => { reviveServerDates(cp); reviveServerDates(orders); });
      time('logisticCachesOnly', () => { for (const r of all) if (cpLogisticHasDetails(r)) rebuildCpLogisticCaches(r); });
      time('imageRegistry', () => { applyCpStartupImageRegistry(registry, cp); });
      time('priorityIndexFromRows', () => { priorityIndexFromRows(state.cp.rows); });
      time('licensorRules', () => { applyLicensorRulesToLoadedRows([cp, orders]); });
      time('recalcSuppFob', () => { for (const r of all) recalcSuppFobForRow(r); });
      time('ordersRowCopy', () => { orders.map(row => ({ ...row, _canEdit: false })); });
      time('ordersRowInPlace', () => { for (const row of orders) row._canEdit = false; });
      await new Promise(r => setTimeout(r, 300));
    }
    out.ms = ms; out.min = Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, Math.min(...v)]));
    return out;
  };
  // Görünür tablo ayrıntısı: metin + görsel kimlikleri (yükleme durumundan bağımsız nitelikler) + öncelik hücresi durumu.
  P.visibleDetail = async function (selector) {
    const el = document.querySelector(selector); if (!el) return null;
    const sha = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 20);
    const text = el.innerText || '', imgs = [...el.querySelectorAll('img,[data-img],[data-image-ref],[data-src]')].map(n => [n.getAttribute('data-image-ref'), n.getAttribute('data-img'), n.getAttribute('data-src'), n.tagName === 'IMG' ? (n.getAttribute('src') || '').replace(/[?&](v|t|rev)=[^&]*/g, '') : ''].join('|'));
    return { rows: el.querySelectorAll('tr[data-id]').length, length: text.length, hash: await sha(text), images: imgs.length, imageHash: await sha(imgs.join('\n')), pendingCells: el.querySelectorAll('td.cpComputedPending').length, ids: await sha([...el.querySelectorAll('tr[data-id]')].map(r => r.dataset.id).join(',')), sampleImage: (el.querySelector('img') || { outerHTML: '' }).outerHTML.slice(0, 260) };
  };
  P.visibleText = async function (selector) {
    const el = document.querySelector(selector); if (!el) return null;
    const text = el.innerText || '';
    return { length: text.length, hash: [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 20) };
  };
}

// Medyan + ham örnek özeti (L2 kabulü): değişken × senaryo × ölçüt.
function summarize(data) {
  const median = list => { const v = list.filter(x => typeof x === 'number').sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : Math.round((v[v.length / 2 - 1] + v[v.length / 2]) / 2)) : null; };
  // Arka plan hazırlık adımının duvar saati süresi (BLPerf işaretlerinden).
  const span = (s, from, fromModule, to, toModule) => { const marks = s.detail && s.detail.marks || [], a = marks.find(m => m.n === from && m.d === fromModule), b = marks.find(m => m.n === to && m.d === toModule); return a && b ? b.at - a.at : null; };
  const metrics = {
    readyMs: s => s.readyMs, openMs: s => s.openMs, longTaskTotalMs: s => s.window && s.window.longTaskTotalMs, longTaskMaxMs: s => s.window && s.window.longTaskMaxMs, longTaskCount: s => s.window && s.window.longTaskCount,
    longTasksOver200: s => s.window && s.window.over200, phaseCpuMs: s => s.window && s.window.phaseCpuMs, reviveServerDatesMs: s => s.window && s.window.phases && s.window.phases.reviveServerDates,
    pricingRulesMs: s => s.window && s.window.phases && s.window.phases.applyPricingRulesToLoadedRows, imageRegistryMs: s => s.window && s.window.phases && s.window.phases.applyCpStartupImageRegistry,
    priorityIndexMs: s => s.window && s.window.phases && s.window.phases.buildCpPriorityIndex, jsonParseMs: s => s.window && s.window.jsonParseMs, warmupDoneMs: s => s.window && s.window.warmupDoneMs,
    scriptMs: s => s.window && s.window.scriptMs, taskMs: s => s.window && s.window.taskMs, globalFlowBodies: s => s.window && s.window.globalFlowBodies,
    cpLoadMs: s => span(s, 'BACKGROUND_WARMUP_START', 'cp', 'BACKGROUND_WARMUP_READY', 'cp'), ordersLoadMs: s => span(s, 'BACKGROUND_WARMUP_START', 'orders', 'BACKGROUND_WARMUP_READY', 'orders'),
    requests: s => s.window && s.window.requests, requestKb: s => s.window && s.window.requestKb, peakHeapMiB: s => s.window && s.window.peakHeapMiB, heapAfterGcMiB: s => s.window && s.window.heapAfterGcMiB, heapFullyLoadedMiB: s => s.heapFullyLoadedMiB,
    intentRowMs: s => s.intent && s.intent.rowMs, intentEditableMs: s => s.intent && s.intent.editableMs, intentPriorityMs: s => s.intent && s.intent.priorityMs, intentSettledMs: s => s.intent && s.intent.settledMs, intentLongTaskMaxMs: s => s.intent && s.intent.longTaskMaxMs,
    serverRssMiB: s => s.serverRssMiB, serverHwmMiB: s => s.serverHwmMiB, postWarmupDoneMs: s => s.post && s.post.warmupDoneMs,
    overviewModelReadyAt: s => { const m = s.detail && s.detail.marks.find(m => m.n === 'OVERVIEW_MODEL_READY'); return m ? m.at : null; },
    overviewModelFetchMs: s => { const f = s.detail && s.detail.fetches.find(f => /read-model\/overview\/model/.test(f[2]) && f[1] != null); return f ? f[1] - f[0] : null; },
    globalFlowFetchMs: s => { const f = s.detail && s.detail.fetches.find(f => /read-model\/global-flow\/model/.test(f[2]) && f[1] != null); return f ? f[1] - f[0] : null; },
    globalFlowEndAt: s => { const f = s.detail && s.detail.fetches.find(f => /read-model\/global-flow\/model/.test(f[2]) && f[1] != null); return f ? f[1] : null; },
    cpLoadReadyAt: s => { const m = s.detail && s.detail.marks.find(m => m.n === 'CP_LOAD_READY'); return m ? m.at : null; },
    cpRowMs: s => s.intents && s.intents.cp.rowMs, ordersRowMs: s => s.intents && s.intents.orders.rowMs, koleksiyonRowMs: s => s.intents && s.intents.koleksiyon.rowMs,
  };
  const names = [...new Set(data.samples.map(s => s.variant))], out = { medians: {}, samples: {}, equivalence: {}, errors: data.samples.reduce((a, s) => a + s.errors.length, 0) };
  for (const scenario of [...new Set(data.samples.map(s => s.scenario))]) for (const [metric, read] of Object.entries(metrics)) {
    const row = {}, raw = {};
    for (const name of names) { const values = data.samples.filter(s => s.scenario === scenario && s.variant === name).map(read).filter(v => typeof v === 'number'); if (values.length) { row[name] = median(values); raw[name] = values; } }
    if (Object.keys(row).length) { out.medians[scenario + '.' + metric] = row; out.samples[scenario + '.' + metric] = raw; }
  }
  for (const name of names) out.equivalence[name] = [...new Set(data.samples.filter(s => s.variant === name && s.equivalence).map(s => JSON.stringify({ ...s.equivalence, steps: undefined, views: s.views })))];
  out.equivalent = names.every(name => out.equivalence[name].length === 1 && out.equivalence[name][0] === out.equivalence[names[0]][0]);
  return out;
}
function printSummary(summary) {
  for (const [key, row] of Object.entries(summary.medians)) console.log(key.padEnd(34), Object.entries(row).map(([name, value]) => name + ' ' + String(value).padStart(6)).join('  '), ' ham:', Object.entries(summary.samples[key]).map(([name, values]) => name + '=' + values.join('/')).join('  '));
  console.log('eşdeğerlik (tüm örnekler, tüm değişkenler aynı hash):', summary.equivalent, ' hata sayısı:', summary.errors);
}
// --compact <rapor> --out <dosya>: zaman çizelgesi ayrıntısı olmadan kanıt dosyası (özet + ham örnekler + hash'ler).
if (arg('--compact', '')) {
  const data = JSON.parse(fs.readFileSync(path.resolve(arg('--compact')), 'utf8'));
  // Kanıt dosyası depo dışı geçici yolları taşımaz.
  const variantInfo = Object.fromEntries(Object.entries(data.variants || {}).map(([name, v]) => [name, { git: v.git, dirtyPublicFiles: v.dirty, refreshColdMs: v.refreshColdMs }]));
  const compact = { rows: data.rows, pairs: data.pairs, windowMs: data.windowMs, minGapMs: data.minGapMs, scenarios: data.scenarios, startedAt: data.startedAt, finishedAt: data.finishedAt, status: data.status, variants: variantInfo, summary: summarize(data),
    samples: data.samples.map(s => ({ variant: s.variant, scenario: s.scenario, pair: s.pair, readyMs: s.readyMs, openMs: s.openMs, window: s.window && { ...s.window, events: undefined, byType: undefined }, intent: s.intent && { ...s.intent, fetches: undefined }, intents: s.intents && Object.fromEntries(Object.entries(s.intents).map(([k, v]) => [k, { ...v, fetches: undefined }])),
      equivalence: s.equivalence && { ...s.equivalence, steps: undefined }, views: s.views, micro: s.micro, errors: s.errors,
      // Akış G ekleri: sunucu RSS'i, ilk boyama ↔ son durum hash'leri, pencere sorgu/sayaç istek sayıları.
      serverRssMiB: s.serverRssMiB, serverHwmMiB: s.serverHwmMiB, post: s.post && { ...s.post, equivalence: s.post.equivalence && { ...s.post.equivalence, steps: undefined } },
      cpQueries: s.detail && s.detail.fetches.filter(f => /read-model\/cp\/query/.test(f[2])).length, cpFacets: s.detail && s.detail.fetches.filter(f => /read-model\/cp\/facets/.test(f[2])).length })) };
  fs.writeFileSync(out, JSON.stringify(compact, null, 1)); console.log('Compact:', out); process.exit(0);
}
if (arg('--summarize', '')) { printSummary(summarize(JSON.parse(fs.readFileSync(path.resolve(arg('--summarize')), 'utf8')))); process.exit(0); }

async function startVariant(variant) {
  const app = variant.app, { initializeBenchmarkState } = require(path.join(app, 'scripts/lib/startup-benchmark'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-e2e-boot-' + variant.name + '-'));
  const socket = net.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r));
  const port = socket.address().port; await new Promise(r => socket.close(r));
  const base = 'http://127.0.0.1:' + port, source = path.join(root, 'source');
  const generated = spawnSync(process.execPath, [path.join(app, 'scripts/generate-demo-data.js'), source, '--rows', String(rows), '--seed', '7'], { cwd: app, encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr); initializeBenchmarkState(root);
  const env = { ...process.env, BUYER_LOG_CENTRAL_IAM_ENABLED: '0', BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_AUTH_DATA_ROOT: path.join(root, 'data'), BUYER_LOG_DATA_ROOT: path.join(root, 'app'), BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'), BUYER_LOG_LOCAL_DB: path.join(root, 'local/BuyerLogLocal.db'), BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'), BUYER_LOG_TEMP_ROOT: path.join(root, 'tmp') };
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, host: '127.0.0.1', sourceFolder: source, updates: { enabled: false } }));
  const log = fs.openSync(path.join(root, 'server.log'), 'a');
  const server = spawn(process.execPath, ['server/server.js'], { cwd: app, env, stdio: ['ignore', log, log] }); fs.closeSync(log);
  let cookie = '';
  const api = async (url, body) => {
    const response = await fetch(base + url, { method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(120000), headers: { cookie, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(response.ok, url + ': ' + response.status); return response;
  };
  let ready = false;
  for (let i = 0; i < 240; i++) { try { await api('/api/status'); ready = true; break; } catch (_) {} await delay(250); }
  assert.ok(ready, 'server did not start: ' + variant.name);
  const login = await api('/api/user-login', { userId: 'moderator', password: 'synthetic-perf-only-123', newPassword: 'synthetic-perf-only-123' });
  cookie = login.headers.get('set-cookie').split(';')[0];
  const s = Date.now(); await api('/api/refresh', {});
  for (;;) { const status = await (await api('/api/refresh-status')).json(); if (!status.running) { assert.equal(status.error, null); break; } if (Date.now() - s > 900000) throw Error('refresh timeout'); await delay(250); }
  Object.assign(variant, { root, base, cookie, server });
  report.variants[variant.name] = { app, root, refreshColdMs: Date.now() - s, git: spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: app, encoding: 'utf8' }).stdout.trim(), dirty: spawnSync('git', ['status', '--porcelain', '--', 'public'], { cwd: app, encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).length };
  save(); console.log('variant', variant.name, JSON.stringify(report.variants[variant.name]));
}

async function runSample(variant, scenario, pair) {
  if (variant.lastEndAt) await delay(Math.max(0, minGapMs - (Date.now() - variant.lastEndAt)));
  const sample = { variant: variant.name, scenario, pair, at: new Date().toISOString(), errors: [] };
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const split = variant.cookie.indexOf('='); await context.addCookies([{ name: variant.cookie.slice(0, split), value: variant.cookie.slice(split + 1), url: variant.base, httpOnly: true }]);
    await context.addInitScript(() => { localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'tr'); localStorage.setItem('bl.user.moderator.lcw_theme', 'light'); for (const key of ['bl.releaseNotes.lastSeenStable.v1', 'bl.user.moderator.bl.releaseNotes.lastSeenStable.v1']) localStorage.setItem(key, '99.0.0'); });
    await context.addInitScript(installPageProbe);
    if (postEquivalence) await context.addInitScript(() => { window.__bootFirstPaint = true; });
    const page = await context.newPage();
    page.on('pageerror', e => sample.errors.push(String(e.message).slice(0, 300)));
    await page.route('https://**', route => route.abort());
    const netLog = []; page.on('requestfinished', async req => { const at = Date.now(); try { const sz = await req.sizes(); netLog.push({ at, url: req.url().replace(variant.base, ''), type: req.resourceType(), bytes: sz.responseBodySize }); } catch (_) {} });
    const cdp = await context.newCDPSession(page); await cdp.send('Performance.enable');
    const heap = async () => { const { metrics } = await cdp.send('Performance.getMetrics'); return metrics.find(m => m.name === 'JSHeapUsedSize').value / 1048576; };
    // Ana iş parçacığı birikimli süreleri (CDP): uzun görev eşiğinden bağımsız, daha az gürültülü toplam.
    const threadTimes = async () => { const { metrics } = await cdp.send('Performance.getMetrics'), read = name => Math.round(((metrics.find(m => m.name === name) || {}).value || 0) * 1000); return { scriptMs: read('ScriptDuration'), taskMs: read('TaskDuration'), layoutMs: read('LayoutDuration'), styleMs: read('RecalcStyleDuration') }; };
    let peakHeap = 0, sampling = true;
    const sampler = (async () => { while (sampling) { try { peakHeap = Math.max(peakHeap, await heap()); } catch (_) {} await delay(250); } })();

    const profiling = Boolean(profileOut) && scenario === 'settled';
    if (profiling) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 250 }); await cdp.send('Profiler.start'); }
    const s = Date.now();
    await page.goto(variant.base + '/?module=overview', { waitUntil: 'domcontentloaded', timeout: 180000 });
    sample.dclMs = Date.now() - s;
    await page.waitForSelector('[data-boot-continue]', { timeout: 600000 });
    sample.readyMs = Date.now() - s;
    await page.click('[data-boot-continue]');
    await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 600000 });
    sample.openMs = Date.now() - s;
    const openAt = Date.now();
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close()));
    const intent = tab => page.evaluate(([tab, selector]) => window.__boot.intent(tab, selector), [tab, ROW_SELECTOR[tab]]);
    const [mode, tab] = scenario.split('-');
    if (mode === 'early') sample.intent = await intent(tab);
    else if (mode === 'mid') { await delay(3000); sample.intent = await intent(tab); }
    // Sabit gözlem penceresi: perde kalkışından itibaren windowMs.
    await delay(Math.max(0, windowMs - (Date.now() - openAt)));
    const windowEnd = Date.now(), thread = await threadTimes();
    if (profiling) { const { profile } = await cdp.send('Profiler.stop'); fs.writeFileSync(path.resolve(profileOut).replace(/(\.[a-z]+)?$/, '-' + variant.name + '-' + pair + '.cpuprofile'), JSON.stringify(profile)); }
    const snap = await page.evaluate(() => ({ now: Math.round(performance.now()), longTasks: window.__boot.longTasks.slice(), fetches: window.__boot.fetches.slice(), events: { ...window.__boot.events }, phases: Object.fromEntries(Object.entries(window.__boot.phases).map(([k, v]) => [k, Math.round(v.ms)])), perf: Object.fromEntries(Object.entries(window.BLPerf.snapshot()).map(([k, v]) => [k, [v.count, Math.round(v.totalMs), Math.round(v.maxMs)]])), marks: window.BLPerf.timeline().map(m => ({ n: m.name, at: Math.round(m.atMs), d: m.detail && m.detail.module || m.detail && m.detail.reason || undefined })), cp: Boolean(state.cp), orders: Boolean(state.orders), activeTab: document.body.dataset.activeTab }));
    const tasks = snap.longTasks;
    sample.window = { longTaskCount: tasks.length, longTaskTotalMs: tasks.reduce((a, t) => a + t.d, 0), longTaskMaxMs: tasks.reduce((a, t) => Math.max(a, t.d), 0), over200: tasks.filter(t => t.d >= 200).length,
      phases: snap.phases, phaseCpuMs: Object.values(snap.phases).reduce((a, b) => a + b, 0), jsonParseMs: ['cp.jsonParseMs', 'orders.jsonParseMs'].reduce((a, k) => a + (snap.perf[k] ? snap.perf[k][1] : 0), 0),
      fetchCount: snap.fetches.length, stateCp: snap.cp, stateOrders: snap.orders, warmupDoneMs: snap.events['bl:background-warmup-done'] ?? null, events: snap.events };
    const inWindow = netLog.filter(n => n.at <= windowEnd), byType = {};
    for (const n of inWindow) { const k = n.type; byType[k] = byType[k] || { count: 0, kb: 0 }; byType[k].count++; byType[k].kb += Math.round((n.bytes || 0) / 1024); }
    sample.window.requests = inWindow.length; sample.window.requestKb = Math.round(inWindow.reduce((a, n) => a + (n.bytes || 0), 0) / 1024); sample.window.byType = byType;
    sample.window.topFetch = inWindow.filter(n => n.type === 'fetch').sort((a, b) => b.bytes - a.bytes).slice(0, 8).map(n => ({ url: n.url.slice(0, 70), kb: Math.round(n.bytes / 1024) }));
    sample.window.peakHeapMiB = Math.round(peakHeap); Object.assign(sample.window, thread);
    // Genel Bakış haritası modelinin pencere içinde tam gövdeyle kaç kez indiği (C2 alanındaki yarışın göstergesi).
    sample.window.globalFlowBodies = inWindow.filter(n => /read-model\/global-flow\/model/.test(n.url) && n.bytes > 100000).length;
    sample.detail = { perf: snap.perf, longTasks: tasks, marks: snap.marks, fetches: snap.fetches.map(f => [f.s, f.e, f.url.split('?')[0]]) };
    if (mode === 'settled') {
      // Hazırlık bitmeden niyet ölçülmez (en çok 60 sn); pencere uzunluğu bundan bağımsızdır.
      await page.waitForFunction(() => window.__boot.events['bl:background-warmup-done'] != null, null, { timeout: 60000 }).catch(() => sample.errors.push('warmup-done timeout'));
      await delay(1500);
      await cdp.send('HeapProfiler.collectGarbage'); sample.window.heapAfterGcMiB = Math.round(await heap());
      sample.intents = {};
      for (const tab of ['cp', 'orders', 'koleksiyon']) sample.intents[tab] = await intent(tab);
      sample.equivalence = await page.evaluate(() => window.__boot.equivalence());
      // Görünür tablo metni, öncelikler hazır olduktan (equivalence bunu bekler) ve tablo yeniden
      // görünür olup yerleştikten sonra alınır; aksi halde "Hesaplanıyor…" anı rastgele yakalanır.
      sample.views = {};
      for (const tab of ['cp', 'orders']) { await intent(tab); await delay(1500); sample.views[tab] = await page.evaluate(id => window.__boot.visibleText('#' + id + 'Table tbody'), tab); }
      await cdp.send('HeapProfiler.collectGarbage'); sample.heapFullyLoadedMiB = Math.round(await heap());
    }
    if (postEquivalence && (mode === 'early' || mode === 'mid')) {
      // İlk boyama (niyet anında yakalandı) ↔ hazırlık bittikten sonraki son durum; ikisi de değişkenler arasında karşılaştırılır.
      await page.waitForFunction(() => window.__boot.events['bl:background-warmup-done'] != null, null, { timeout: 60000 }).catch(() => sample.errors.push('warmup-done timeout'));
      await delay(1500);
      sample.post = { warmupDoneMs: await page.evaluate(() => window.__boot.events['bl:background-warmup-done'] ?? null), firstPaint: await page.evaluate(() => window.__boot.firstPaint || null) };
      sample.post.equivalence = await page.evaluate(() => window.__boot.equivalence());
      await intent(tab); await delay(1500);
      sample.post.finalView = await page.evaluate(id => window.__boot.visibleDetail('#' + id + 'Table tbody'), tab);
      sample.post.cpStatus = await page.evaluate(() => window.BLCpReadModel && window.BLCpReadModel.status ? window.BLCpReadModel.status() : null).catch(() => null);
    }
    if (mode === 'micro') {
      await page.waitForFunction(() => window.__boot.events['bl:background-warmup-done'] != null, null, { timeout: 60000 });
      await page.evaluate(() => Promise.all([ensureCpLoaded({ deferRender: true }), ensureOrdersLoaded({ deferRender: true })]));
      sample.micro = await page.evaluate(() => window.__boot.micro());
      console.log('micro', variant.name, JSON.stringify(sample.micro.min));
    }
    sample.peakHeapMiB = Math.round(peakHeap);
    sampling = false; await sampler;
  } catch (error) { sample.errors.push(String(error && error.stack || error).slice(0, 600)); }
  finally { await browser.close().catch(() => {}); variant.lastEndAt = Date.now(); }
  // Sunucu süreci RSS'i (işçi iş parçacıkları aynı süreçtedir): anlık + süreç ömrü tepe değeri (VmHWM).
  try { const status = fs.readFileSync('/proc/' + variant.server.pid + '/status', 'utf8'), read = key => Math.round(Number((status.match(new RegExp(key + ':\\s+(\\d+) kB')) || [])[1] || 0) / 1024); sample.serverRssMiB = read('VmRSS'); sample.serverHwmMiB = read('VmHWM'); } catch (_) {}
  report.samples.push(sample); save();
  const w = sample.window || {}, i = sample.intent || (sample.intents && sample.intents.cp) || {};
  console.log([pair, variant.name, scenario].join(' '), 'ready', sample.readyMs, 'open', sample.openMs, 'LT', w.longTaskCount, w.longTaskTotalMs, w.longTaskMaxMs, 'req', w.requests, w.requestKb + 'kb', 'peak', w.peakHeapMiB, 'warm', w.warmupDoneMs, 'phase', w.phaseCpuMs, JSON.stringify(w.phases),
    sample.intent ? 'row ' + i.rowMs + ' settle ' + i.settledMs : sample.intents ? 'rows ' + ['cp', 'orders', 'koleksiyon'].map(t => sample.intents[t].rowMs).join('/') : '', sample.errors.length ? 'ERR ' + sample.errors[0] : '');
  return sample;
}

(async () => {
  for (const variant of variants) await startVariant(variant);
  for (let pair = 1; pair <= pairs; pair++) {
    // Dönüşümlü sıra: tek çiftlerde ilk değişken önce, çift çiftlerde sonra (sıra etkisi dengelenir).
    const order = pair % 2 ? variants : [...variants].reverse();
    for (const scenario of scenarios) for (const variant of order) await runSample(variant, scenario, pair);
  }
  report.summary = summarize(report); printSummary(report.summary);
  report.status = 'passed';
})().catch(e => { report.status = 'failed'; report.error = String(e && e.stack || e); console.error(e); process.exitCode = 1; }).finally(() => {
  report.finishedAt = new Date().toISOString(); save();
  for (const variant of variants) if (variant.server) variant.server.kill('SIGTERM');
  console.log('Report:', out);
});
