'use strict';
// İzole demo verisiyle gerçek Buyer Log. Playwright (veya PLAYWRIGHT_MODULE) ve Chromium gerekir.
const assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');

const desktop = { width: 1440, height: 900 };
const pricingWindow = { width: 600, height: 385 };
const tableWindow = { width: 800, height: 530 };
const models = Array.from({ length: 28 }, (_, i) => 'DEMO-' + String(i + 1).padStart(2, '0'));

async function controlsFit(panel) {
  await panel.waitFor();
  const result = await panel.evaluate(async element => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const bounds = element.getBoundingClientRect();
    const controls = [...element.querySelectorAll('button, .cfpSearch, .excelFilterTop select, .excelFilterTop input')]
      .filter(control => control.getClientRects().length && !control.closest('.kolFabricFilterScroll'));
    const clipped = controls.filter(control => {
      const rect = control.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return rect.left < bounds.left - 1 || rect.right > bounds.right + 1 ||
        rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1 || !control.contains(hit);
    });
    return {
      hasControls: controls.length > 0,
      insideViewport: bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight,
      panelOverflow: [element.scrollWidth - element.clientWidth, element.scrollHeight - element.clientHeight],
      clipped: clipped.map(control => control.textContent.trim() || control.placeholder || control.className)
    };
  });
  assert.deepEqual(result, { hasControls: true, insideViewport: true, panelOverflow: [0, 0], clipped: [] });
}

async function main() {
  const app = await start({ demoRows: 100 });
  try {
    const { page, api } = app;
    const manufacturer = 'Demo Supplier';
    const items = models.map((modelCode, i) => ({
      modelCode, modelKey: modelCode, category: 'Demo class ' + (i + 1),
      manufacturer, quantity: 100, price: '2,50'
    }));
    const result = await api('/api/quotations', { name: 'Demo filters', source: 'manual', manufacturers: [{ name: manufacturer }], items });
    const { request } = await result.json();
    await page.evaluate(() => {
      applyLanguage('en');
      document.documentElement.dataset.uiScale = 'xl';
      switchTab('quotations');
    });
    await page.locator('#quotationNav [data-quotation-id="' + request.id + '"]').click();
    const trigger = page.locator('[data-pd-filter^="model|"]');
    const pricing = page.locator('.pdMatrixFilterPanel');
    const search = pricing.locator('.cfpSearch');
    const values = pricing.locator('.cfpList');
    const openPricing = async () => {
      await page.setViewportSize(desktop);
      await trigger.click();
      await pricing.waitFor();
      await page.setViewportSize(pricingWindow);
      await controlsFit(pricing);
    };
    await openPricing();
    await page.setViewportSize({ width: 340, height: 290 });
    await controlsFit(pricing);
    await page.setViewportSize(pricingWindow);
    await values.hover();
    await page.mouse.wheel(0, 450);
    await page.waitForFunction(() => document.querySelector('.pdMatrixFilterPanel .cfpList').scrollTop > 0);
    await controlsFit(pricing);
    await pricing.getByRole('tab', { name: 'Classification' }).click();
    await controlsFit(pricing);
    await pricing.getByRole('tab', { name: 'Models', exact: true }).click();
    await search.fill('DEMO-01');
    await pricing.getByRole('button', { name: 'Clear', exact: true }).click();
    assert.equal(await values.locator('input:visible:checked').count(), 0);
    await pricing.getByRole('button', { name: 'All', exact: true }).click();
    await pricing.getByRole('button', { name: 'Apply', exact: true }).click();
    const matrixRows = page.locator('.pdMatrix tr[data-pd-row]');
    assert.equal(await matrixRows.count(), 1);
    assert.match(await matrixRows.first().innerText(), /DEMO-01/);

    await openPricing();
    await search.fill('DEMO-02');
    await pricing.getByRole('button', { name: 'All', exact: true }).click();
    await pricing.getByRole('button', { name: 'Add to Current', exact: true }).click();
    assert.equal(await matrixRows.count(), 2);
    await openPricing();
    await pricing.getByRole('button', { name: 'Remove Filter', exact: true }).click();
    assert.ok(await matrixRows.count() > 2);

    await page.evaluate(() => applyLanguage('tr'));
    await openPricing();
    await search.fill('NO-SUCH-DEMO-VALUE');
    await controlsFit(pricing);
    await search.press('Escape');
    assert.equal(await pricing.count(), 0);
    assert.ok(await trigger.evaluate(element => element === document.activeElement));
    console.log('PASS Pricing Desk: resize, tabs, list scroll, search, apply, add, remove, TR/EN and Escape');

    await page.evaluate(() => applyLanguage('en'));
    const filter = page.locator('.colFilterPanel');
    async function checkTableFilter(tab, selector, label) {
      await page.setViewportSize(desktop);
      await page.evaluate(key => switchTab(key), tab);
      await page.locator(selector).click();
      await filter.locator('.cfpSearch:visible').waitFor();
      await page.setViewportSize(tableWindow);
      await controlsFit(filter);
      await filter.locator('.cfpRemoveSelection:visible').click();
      await filter.waitFor({ state: 'detached' });
      console.log('PASS ' + label);
    }
    await checkTableFilter('cp', '#cpTable [data-fk="Supp. FOB"]', 'CP numeric filter');
    await checkTableFilter('orders', '#ordersTable [data-fk="Ex-factory"]', 'Orders date filter');
    const rows = models.map((modelKod, i) => ({
      id: i + 1, modelKod, plmId: String(900001 + i), colour: 'NAVY',
      urunTipi: 'KNIT', quantity: 100, fabric: 'Demo fabric ' + i
    }));
    await api('/api/collection-workspaces/moderator', { rows, nextId: rows.length + 1 }, 'PUT');
    await checkTableFilter('koleksiyon', '#kolTable .kolThFilterBtn[data-kcol="modelKod"]', 'Collection text filter');
    await checkTableFilter('koleksiyon', '#kolTable .kolThFilterBtn[data-kcol="fabric"]', 'Collection Fabric facets');
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
