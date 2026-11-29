'use strict';
// Gerçek Buyer Log (anonim demo veri): kaynak (ör. ASAS yenilemesi) kayıtlı LFL
// referanslarından yeniyken fiyat panelindeki LFL ↗ detayı uyarı göstermeden
// Referansları yenile komutunu bir kez çalıştırıp sipariş detaylarını açar.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');
(async () => {
  const app = await start();
  try {
    const { page } = app;
    await page.setViewportSize({ width: 1600, height: 900 });
    const Engine = require('../public/collection-lfl-engine');
    const order = (season, month, fob, quantity, code) => ({ season, mag: 'DEMO MAG', classification: 'DEMO KLASMAN', inStoreMonth: month, fob, quantity, country: 'CHINA', orderCode: code, modelName: 'DEMO MODEL', colour: 'NAVY', manufacturer: 'DEMO SUPPLIER', buyer: 'DEMO BUYER' });
    const source = [order('W25', '2026-02', 9.8, 3000, 'DEMO-2'), order('W25', '2026-02', 10.1, 2500, 'DEMO-3'), order('W25', '2026-01', 9.6, 4000, 'DEMO-1')];
    const references = Engine.buildReferences(source);
    const calls = { reference: [], detail: [] };
    let version = 'saved-v1';
    await page.route('**/api/collection-lfl-reference**', route => {
      const url = route.request().url(); calls.reference.push(url);
      if (url.includes('rebuild=1')) version = 'asas-v2';
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version, references }) });
    });
    await page.route('**/api/collection-lfl-detail', route => {
      const body = JSON.parse(route.request().postData()); calls.detail.push(body.version);
      if (body.version !== 'asas-v2') return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'LFL_REFERENCE_STALE' }) });
      const reference = references.find(item => item.key === body.key);
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: 'asas-v2', reference, rows: Engine.referenceDetails(source, reference) }) });
    });
    await page.click('button[data-tab="koleksiyon"]');
    await page.waitForFunction(() => typeof renderKol === 'function' && document.querySelector('#view-koleksiyon')?.offsetParent, null, { timeout: 60000 });
    await page.waitForFunction(() => kolWorkspaceCanEdit && kolIsOwnWorkspace(), null, { timeout: 60000 });
    await page.evaluate(async () => {
      const base = { season: 'W26', mag: 'DEMO MAG', urunTipi: 'DEMO KLASMAN', inStoreMonth: '2027-02', country: 'China', confirmedManufacturer: 'DEMO SUPPLIER', durum: 'Order Placed', licensor: 'DTR', lisans: '' };
      kolRows = kolNormalizeModelGroups([{ id: 1, plmId: 'DEMO-100', modelKod: 'DM100', colour: 'NAVY', colourCode: 'N01', quantity: '2000', targetPrice: '9,50', pricing: { 'DEMO SUPPLIER': '9,50' }, ...base }]);
      const keep = new Set(['modelKod', 'quantity', 'fob', '__lfl__']);
      kolHiddenCols = new Set([...kolDescriptorCatalog({ all: true }).keys()].filter(key => !keep.has(key))); kolPictureHidden = true;
      BLCollectionLfl.invalidate(); await BLCollectionLfl.ensure({ rebuild: false }); renderKol();
    });
    await page.dblclick('#kolTable td[data-kol-drawer]');
    await page.waitForSelector('[data-cpd-lfl-details="month"]:not([disabled])', { timeout: 30000 });
    const toasts = [];
    await page.exposeFunction('__captureToast', message => toasts.push(String(message)));
    await page.evaluate(() => { const original = window.showToast; window.showToast = (...args) => { window.__captureToast(args[0]); return original?.(...args); }; });
    await page.click('[data-cpd-lfl-details="month"]');
    await page.waitForFunction(() => { const el = document.getElementById('blSharedDetailDrawer'); return el && /DM100/.test(el.innerText) && el.getBoundingClientRect().width > 0; }, null, { timeout: 30000 });
    assert.ok(calls.reference.some(url => url.includes('rebuild=1')), 'stale detail triggers Refresh references');
    assert.deepEqual(calls.detail, ['saved-v1', 'asas-v2']);
    assert.ok(!toasts.some(text => /use Refresh references|Referansları yenile düğmesini/.test(text)), 'no stale warning: ' + toasts.join(' | '));
    await page.waitForTimeout(600);
    const screenshot = path.join(__dirname, '../public/release-notes/next-assets/collection-lfl-stale-detail-auto-refresh.png');
    fs.mkdirSync(path.dirname(screenshot), { recursive: true });
    await page.screenshot({ path: screenshot });
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ screenshot, calls, toasts }));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
