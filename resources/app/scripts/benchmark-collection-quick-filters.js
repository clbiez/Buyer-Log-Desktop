'use strict';
// L2 A/B (2026-12-15): Koleksiyon hızlı filtre şeridi her renderKol'da çizilir (sıcak yol).
// Aynı sentetik 5.000 satır, varsayılan hızlı filtre başlıkları (Model Budget Month, Durum,
// Category) ve Kompakt fiyat görünümüyle renderKolQuickFilters ve tam renderKol süresi ölçülür.
// Main ve aday aynı betikle, dönüşümlü koşturulur; çıktı ham örnek + medyan (ms).
// Kullanım: node scripts/benchmark-collection-quick-filters.js [--rows 5000]
const { start } = require('./lib/client-performance-app');
const rowsAt = process.argv.indexOf('--rows');
const ROWS = rowsAt > 0 ? Number(process.argv[rowsAt + 1]) || 5000 : 5000;
(async () => {
  const app = await start({ deviceScaleFactor: 1 });
  try {
    const { page } = app;
    await page.click('button[data-tab="koleksiyon"]');
    await page.waitForFunction(() => typeof renderKol === 'function' && document.querySelector('#view-koleksiyon')?.offsetParent, null, { timeout: 60000 });
    await page.waitForFunction(() => kolWorkspaceCanEdit && kolIsOwnWorkspace(), null, { timeout: 60000 });
    const result = await page.evaluate(count => {
      const statuses = ['Order Placed', 'Pricing', 'Sampling', 'Cancelled'], cats = ['TOP', 'BOTTOM', 'DRESS', 'KNIT', 'SWEAT', 'TEE', 'SET', 'JACKET'];
      const months = ['2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06'];
      const rows = [];
      for (let id = 1; id <= count; id++) {
        rows.push({ id, plmId: `BM-${id}`, modelKod: `BM${id}`, colour: 'NAVY', colourCode: 'N01', durum: statuses[id % 4], urunTipi: cats[id % 8], productMainDefinition: cats[(id * 3) % 8], inStoreMonth: months[id % 6], pricing: id % 3 ? { ALFA: String(4 + (id % 7) / 10), BETA: '5.00' } : {}, confirmedManufacturer: id % 5 === 0 ? 'ALFA' : '' });
      }
      kolRows = kolNormalizeModelGroups(rows);
      Object.keys(kolColFilters).forEach(k => delete kolColFilters[k]);
      BLStorage.removeItem(KOL_QUICK_DIMS_KEY);
      kolPriceView = null; BLStorage.setItem(KOL_PRICE_VIEW_KEY, 'compact');
      for (let i = 0; i < 3; i++) { renderKol(); renderKolQuickFilters(); }
      const sample = (fn, n) => { const out = []; for (let i = 0; i < n; i++) { const t = performance.now(); fn(); out.push(+(performance.now() - t).toFixed(2)); } return out; };
      const median = list => { const s = [...list].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
      const strip = sample(() => renderKolQuickFilters(), 21), full = sample(() => renderKol(), 11);
      return { rows: count, chips: document.querySelectorAll('#kolQuickFilters .kpi[data-kolq-key]').length, stripMedian: median(strip), fullMedian: median(full), strip, full };
    }, ROWS);
    if (app.errors.length) throw new Error(app.errors.join('\n'));
    console.log(JSON.stringify(result));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
