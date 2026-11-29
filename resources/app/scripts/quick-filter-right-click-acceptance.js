'use strict';
// Gerçek Buyer Log (anonim demo veri) Koleksiyon hızlı filtresinde sağ tık
// "bu hariç tümü" davranışını doğrular ve sürüm notu görselini üretir:
//  1) seçim yokken sağ tık → tıklanan hariç tüm etiketler seçilir, tek çizim;
//  2) sonra sol tık tek tek ekler/çıkarır;
//  3) seçim varken sağ tık hiçbir şeyi değiştirmez.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');
(async () => {
  const app = await start({ initScript: t => { try { localStorage.setItem('bl.user.moderator.lcw_theme', t); localStorage.setItem('bl.user.moderator.lcw.lang.v1', 'en'); } catch (_) {} }, initArg: 'dark', deviceScaleFactor: 2 });
  try {
    const { page } = app;
    await page.click('button[data-tab="koleksiyon"]');
    await page.waitForFunction(() => typeof renderKol === 'function' && document.querySelector('#view-koleksiyon')?.offsetParent, null, { timeout: 60000 });
    await page.waitForFunction(() => kolWorkspaceCanEdit && kolIsOwnWorkspace(), null, { timeout: 60000 });
    await page.evaluate(() => {
      const types = [['SWEAT', 5], ['TAKIM', 4], ['T-SHIRT', 3], ['PANTOLON', 3], ['HIRKA', 2], ['ŞORT', 1]]; // i18n-ignore
      let id = 0; const rows = [];
      types.forEach(([pmd, n]) => { for (let i = 0; i < n; i++) { id++; rows.push({ id, plmId: `DEMO-${id}`, modelKod: `DM${id}`, colour: 'NAVY', colourCode: 'N01', durum: 'Order Placed', productMainDefinition: pmd, inStoreMonth: '2027-07' }); } });
      kolRows = kolNormalizeModelGroups(rows);
      Object.keys(kolColFilters).forEach(k => delete kolColFilters[k]);
      BLStorage.setItem(KOL_QUICK_DIMS_KEY, JSON.stringify(['productMainDefinition']));
      saveKolRows(); renderKol();
    });
    const group = '#kolQuickFilters .kpiGroup';
    await page.waitForSelector(`${group} .kpi[data-kolq-key="productMainDefinition"]`, { state: 'attached', timeout: 30000 });
    const state = () => page.evaluate(() => ({
      selected: [...(kolColFilters.productMainDefinition || [])].sort(),
      active: [...document.querySelectorAll('#kolQuickFilters .kpi.active')].map(el => el.dataset.kolqVal).sort(),
    }));
    // Çizim sayacı: toplu seçim tek render üretmeli.
    // kolRenderSaveFeedback, render kapısından SONRA çağrılır: gerçek çizimi sayar.
    await page.evaluate(() => { const base = window.kolRenderSaveFeedback; window.__kolRenders = 0; window.kolRenderSaveFeedback = function (...a) { window.__kolRenders++; return base.apply(this, a); }; });
    await page.click(`${group} > .kpiGroupLabel`);
    await page.click(`${group} .kpi[data-kolq-val="TAKIM"]`, { button: 'right' });
    let s = await state();
    const all = ['HIRKA', 'PANTOLON', 'SWEAT', 'T-SHIRT', 'TAKIM', 'ŞORT'].sort(); // i18n-ignore
    assert.deepEqual(s.selected, all.filter(v => v !== 'TAKIM'), JSON.stringify(s));
    assert.deepEqual(s.active, s.selected);
    const renders = await page.evaluate(() => window.__kolRenders);
    assert.equal(renders, 1, 'toplu seçim tek çizim üretmeli');
    const shotState = s;

    // Seçim varken sağ tık etkisiz.
    await page.click(`${group} > .kpiGroupLabel`);
    await page.click(`${group} .kpi[data-kolq-val="TAKIM"]`, { button: 'right' });
    s = await state();
    assert.deepEqual(s.selected, shotState.selected, 'seçim varken sağ tık değiştirmemeli');

    // Sol tık tek tek ekler/çıkarır.
    await page.click(`${group} .kpi[data-kolq-val="HIRKA"]`);
    s = await state();
    assert.ok(!s.selected.includes('HIRKA'), JSON.stringify(s));
    await page.click(`${group} > .kpiGroupLabel`).catch(() => {});
    await page.click(`${group} .kpi[data-kolq-val="TAKIM"]`);
    s = await state();
    assert.ok(s.selected.includes('TAKIM'), JSON.stringify(s));

    // Görsel: sağ tık sonrası durum (TAKIM hariç hepsi seçili), menü açık.
    await page.evaluate(() => { kolColFilters.productMainDefinition = new Set(['SWEAT', 'T-SHIRT', 'PANTOLON', 'HIRKA', 'ŞORT']); renderKol(); }); // i18n-ignore
    await page.waitForTimeout(200);
    if (!(await page.$(`${group}.open`))) await page.click(`${group} > .kpiGroupLabel`);
    await page.mouse.move(5, 5); await page.waitForTimeout(300);
    const box = await page.evaluate(() => {
      const strip = document.getElementById('kolQuickFilters').getBoundingClientRect();
      const menu = document.querySelector('#kolQuickFilters .kpiGroup .kpiGroupMenu').getBoundingClientRect();
      return { x: strip.x, y: strip.y, bottom: Math.max(strip.bottom, menu.bottom) };
    });
    const screenshot = path.join(__dirname, '../public/release-notes/next-assets/quick-filter-right-click-all-except.png');
    if (!process.argv.includes('--no-shot')) {
      fs.mkdirSync(path.dirname(screenshot), { recursive: true });
      const width = 960, height = Math.max(360, Math.min(560, box.bottom - box.y + 24));
      await page.screenshot({ path: screenshot, clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width, height } });
    }
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ afterRightClick: shotState, renders, screenshot }, null, 1));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
