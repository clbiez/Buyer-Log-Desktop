'use strict';
// L2 A/B (2026-12-17): boş License hücresine PLM lisans işareti (kolPlmLicenceHint)
// Koleksiyon render'ında (sıcak yol) değerlendirilir. Aynı sentetik satırlar — License
// boş, yarısı 'needs-character', yarısı 'untranslated' izli (en kötü durum: her boş
// License hücresinde işaret hesaplanır ve ⚠ çizilir) — ile tam renderKol süresi ölçülür.
// Main ve aday aynı betikle, dönüşümlü koşturulur; çıktı ham örnek + medyan (ms).
// Kullanım: node scripts/benchmark-collection-licence-hint.js [--rows 5000]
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
      const cats = ['TOP', 'BOTTOM', 'DRESS', 'KNIT', 'SWEAT', 'TEE', 'SET', 'JACKET'];
      const rows = [];
      for (let id = 1; id <= count; id++) {
        rows.push({ id, plmId: `BM-${id}`, modelKod: `BM${id}`, colour: 'NAVY', colourCode: 'N01', urunTipi: cats[id % 8], lisans: '',
          _plmSource: { licenseStatus: id % 2 ? 'needs-character' : 'untranslated', licenseBrand: 'Brand X', licenseToken: 'Hero' } });
      }
      kolRows = kolNormalizeModelGroups(rows);
      Object.keys(kolColFilters).forEach(k => delete kolColFilters[k]);
      for (let i = 0; i < 3; i++) renderKol();
      const sample = (fn, n) => { const out = []; for (let i = 0; i < n; i++) { const t = performance.now(); fn(); out.push(+(performance.now() - t).toFixed(2)); } return out; };
      const median = list => { const s = [...list].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
      const full = sample(() => renderKol(), 15);
      const licenceCells = document.querySelectorAll('#kolTable td input[data-k="lisans"]').length;
      const marked = [...document.querySelectorAll('#kolTable td.kolCatalogUnknown input[data-k="lisans"]')].length;
      return { rows: count, licenceCells, marked, fullMedian: median(full), full };
    }, ROWS);
    if (app.errors.length) throw new Error(app.errors.join('\n'));
    console.log(JSON.stringify(result));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
