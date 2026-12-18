'use strict';
// CP BOM Kontrol penceresi L2 ölçümü: pencereyi aç → ilk sonuç tablosu süresi,
// en uzun ve toplam main-thread uzun görevi, /api/plm-sync/bom/control istekleri.
// Kullanım (dönüşümlü çiftler, /tmp/buyerlog-performance-measurement.lock altında):
//   node scripts/benchmark-bom-control-open.js <uygulama kökü: main çalışma ağacı ya da bu ağaç> <etiket> [model sayısı]
// Uygulama kökü verilen ağacın sunucusu ve arayüzü ölçülür; eski pencere (main)
// sütun listesiyle açılır, yeni pencere ortak alan sözlüğüyle. Bütün veri sentetiktir.
const path = require('node:path');
const APP = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const LABEL = process.argv[3] || 'cand';
const N = Number(process.argv[4] || 1500);
const RUNS = 4;
const { start } = require(path.join(APP, 'scripts/lib/client-performance-app'));
const { createStore } = require(path.join(APP, 'server/lib/plm-bom-store'));
const KLASMAN = ['TRIKO', 'SWEAT', 'TSHIRT', 'PANT', 'DRESS', 'JACKET', 'SHORT', 'SKIRT'];
const ATTACHMENT = 'https://mym-api.lcwaikiki.com/lcw/live/corenectum/service/api/Attachment/GetAttachment/';
const part = (type, code, main, group, category, image) => ({ componentType: type, componentCode: code, componentName: code + ' name', mainCategoryName: main, categoryGroupName: group, categoryName: category, quantity: 1, imageUrl: image ? ATTACHMENT + image : '' });
// Model başına 3 kumaş/baskı + 24 kalem (görselli); her 17. modelde bir eski kod.
function entry(i) {
  const k = KLASMAN[i % KLASMAN.length];
  const list = [part('Material', 'FAB' + (i % 40), 'Fabric', 'Knit', 'Main Fabric'), part('Material', 'RIB' + (i % 20), 'Fabric', 'Knit', 'Rib'), part('Embellishment', 'PR' + i, 'Embellishment', 'Artwork', 'Print')];
  for (let t = 0; t < 24; t++) list.push(part('Trim', `T${t}-${k}${(i % 17 === 0 && t === 3) ? '-OLD' : ''}`, 'Trims', 'G' + (t % 6), 'C' + t, 'img' + t + k));
  return { plmId: String(100000 + i), styleId: String(500000 + i), fetchedAt: new Date().toISOString(), components: [], placements: [], fullComponents: list, fullComponentCount: list.length, fullCoverage: 'all-normalized' };
}

(async () => {
  const app = await start({ beforeNavigate: page => page.route(ATTACHMENT + '**', route => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>' })) });
  try {
    const { page, root } = app;
    createStore(path.join(root, 'data', 'plm-bom.json')).saveResults(Array.from({ length: N }, (_, i) => entry(i)));
    await page.evaluate(() => window.switchTab ? window.switchTab('cp') : document.querySelector('[data-tab="cp"]')?.click());
    await page.waitForFunction(() => typeof state !== 'undefined' && state.cp && state.cp.rows && state.cp.rows.length > 0, null, { timeout: 60000 });
    const samples = [];
    for (let run = 0; run < RUNS; run++) {
      samples.push(await page.evaluate(async ({ n, klasman }) => {
        await window.BLPerf.ensureFeature('bomControl');
        const legacy = !window.BLBomControl.DIMENSIONS;
        // Eşdeğer iş: eski pencerede klasman kırılımı, yenide klasmana göre gruplama.
        BLStorage.setItem('lcw.cp.bomControl.v1', JSON.stringify(legacy ? { levels: ['Category'], slotLevel: 'category' } : { groupBy: 'category' }));
        const rows = Array.from({ length: n }, (_, i) => ({ 'PLM ID': String(100000 + i), 'Model Name': 'M' + i, Category: klasman[i % klasman.length], License: i % 3 ? 'L' + (i % 5) : '', Season: i % 2 ? 'S7' : 'W7' }));
        const tasks = [];
        const observer = new PerformanceObserver(list => list.getEntries().forEach(entry => tasks.push(entry.duration)));
        observer.observe({ type: 'longtask', buffered: false });
        const net = [];
        const originalFetch = window.fetch;
        let t0 = 0;
        window.fetch = async (...args) => {
          const s0 = performance.now();
          const response = await originalFetch(...args);
          if (String(args[0]).includes('/bom/control')) net.push([Math.round(s0 - t0), Math.round(performance.now() - s0), Math.round((await response.clone().text()).length / 1024)]);
          return response;
        };
        t0 = performance.now();
        const options = { rows, scope: 'filtered', trigger: null };
        if (legacy) Object.assign(options, { columns: [{ key: 'Category', label: 'Category' }, { key: 'License', label: 'License' }, { key: 'Season', label: 'Season' }], getValue: (row, key) => row[key] });
        window.BLBomControl.open(options);
        await new Promise((resolve, reject) => {
          const deadline = Date.now() + 60000;
          (function poll() {
            const modal = document.querySelector('.bomcModal');
            if (modal && !/BOM kalemleri yükleniyor/.test(modal.textContent) && modal.querySelector('table')) return resolve(); // i18n-ignore
            if (Date.now() > deadline) return reject(new Error('timeout'));
            requestAnimationFrame(poll);
          })();
        });
        await new Promise(resolve => setTimeout(resolve, 50));
        const t1 = performance.now();
        observer.disconnect();
        window.fetch = originalFetch;
        const cells = document.querySelectorAll('.bomcModal td, .bomcModal th').length;
        document.querySelector('[data-bomc-close]')?.click();
        await new Promise(resolve => setTimeout(resolve, 300));
        return { openToTableMs: Math.round(t1 - t0 - 50), longestTaskMs: Math.round(Math.max(0, ...tasks)), totalLongMs: Math.round(tasks.reduce((a, b) => a + b, 0)), cells, net };
      }, { n: N, klasman: KLASMAN }));
    }
    console.log(JSON.stringify({ label: LABEL, n: N, first: samples[0], repeat: samples.slice(1) }));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exit(1); });
