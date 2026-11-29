'use strict';
// Gerçek Buyer Log (anonim demo veri) Koleksiyonunda "PLM ID Listesinden Ekle"
// penceresini doğrular ve sürüm notu görselini üretir: Buyer serbest metin
// değildir; ASAS Buyer kataloğundan seçilir ve varsayılan olarak kullanıcının
// adı (ASAS yazımıyla) seçili gelir. Ex-Factory ve MB dönemi (Tarih/Hafta/Ay;
// biri girilince diğerleri LCW Merch Calendar'dan türer) eklenen tüm yeni
// modellere yazılır.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');
(async () => {
  const app = await start({ initScript: t => { try { localStorage.setItem('bl.user.moderator.lcw_theme', t); } catch (_) {} }, initArg: 'light', deviceScaleFactor: 2 });
  try {
    const { page } = app;
    await page.click('button[data-tab="koleksiyon"]');
    await page.waitForFunction(() => typeof renderKol === 'function' && document.querySelector('#view-koleksiyon')?.offsetParent, null, { timeout: 60000 });
    await page.waitForFunction(() => kolWorkspaceCanEdit && kolIsOwnWorkspace(), null, { timeout: 60000 });
    await page.evaluate(() => {
      state.currentUser = { ...(state.currentUser || {}), displayName: 'Demo Buyer' };
      state.collectionCatalogs = { ...(state.collectionCatalogs || {}), buyer: ['DEMO BUYER', 'SAMPLE BUYER A', 'SAMPLE BUYER B'] };
      _kolMergedCatalogCache.clear();
      window.__demoDialog = showKolPlmListImportDialog({ initialIds: ['1234567', '7654321'] });
    });
    const modal = page.locator('#_kolPlmListModal .plmListCard');
    await modal.waitFor({ timeout: 15000 });
    const picker = await page.evaluate(() => {
      const el = document.querySelector('[data-plmlist-def="buyer"]');
      return { tag: el.tagName, value: el.value, options: [...el.options].map(o => o.value) };
    });
    assert.equal(picker.tag, 'SELECT', 'Buyer serbest metin kutusu değil');
    assert.equal(picker.value, 'DEMO BUYER', 'varsayılan kullanıcının ASAS yazımlı adı');
    assert.deepEqual(picker.options, ['DEMO BUYER', 'SAMPLE BUYER A', 'SAMPLE BUYER B']);
    // MB haftası girilir: tarih ve ay aynı LCW Merch Calendar kuralıyla dolar.
    await page.fill('input[data-plmlist-mb="week"]', '2027-07');
    await page.locator('input[data-plmlist-mb="week"]').blur();
    const exDisplay = page.locator('#_kolPlmListExFactory').locator('xpath=..').locator('input.dateKeyboardInput');
    await exDisplay.fill('15.01.27'); await exDisplay.press('Enter');
    const mb = await page.evaluate(() => ({
      date: document.querySelector('#_kolPlmListMbDate').value,
      week: document.querySelector('input[data-plmlist-mb="week"]').value,
      month: document.querySelector('input[data-plmlist-mb="month"]').value,
      exFactory: document.querySelector('#_kolPlmListExFactory').value,
      summary: document.querySelector('[data-plmlist-mb-summary]').textContent,
      expected: kolScheduleFromWeekCode('2027-07'),
      runDisabled: document.querySelector('[data-plmlist="run"]').disabled,
    }));
    assert.equal(mb.week, '2027-07');
    assert.equal(mb.date, mb.expected.inStore);
    assert.equal(mb.month, 'ŞUBAT 2027', 'MB Ay uygulama dilinde, tablo hücresiyle aynı biçimde');
    assert.equal(mb.exFactory, '2027-01-15');
    assert.match(mb.summary, /hafta/);
    assert.equal(mb.runDisabled, false);
    // Geçersiz dönem çalıştırmayı durdurur; ay girişi de tarih ve haftayı türetir.
    await page.fill('input[data-plmlist-mb="week"]', '2027-77');
    await page.locator('input[data-plmlist-mb="week"]').blur();
    assert.equal(await page.evaluate(() => document.querySelector('[data-plmlist="run"]').disabled), true);
    await page.fill('input[data-plmlist-mb="month"]', '202703');
    await page.locator('input[data-plmlist-mb="month"]').blur();
    const fromMonth = await page.evaluate(() => ({ date: document.querySelector('#_kolPlmListMbDate').value, week: document.querySelector('input[data-plmlist-mb="week"]').value, month: document.querySelector('input[data-plmlist-mb="month"]').value, expected: kolScheduleFromMonthCode('202703'), run: document.querySelector('[data-plmlist="run"]').disabled }));
    assert.equal(fromMonth.date, fromMonth.expected.inStore);
    assert.equal(fromMonth.week, fromMonth.expected.inStoreWeek);
    assert.equal(fromMonth.month, 'MART 2027');
    assert.equal(fromMonth.run, false);
    await page.fill('input[data-plmlist-mb="week"]', '2027-07');
    await page.locator('input[data-plmlist-mb="week"]').blur();
    await page.evaluate(() => document.querySelectorAll('[data-ui-feedback]').forEach(el => el.remove()));
    await page.mouse.move(5, 5); await page.waitForTimeout(300);
    const screenshot = path.join(__dirname, '../public/release-notes/next-assets/plm-list-defaults.png');
    if (!process.argv.includes('--no-shot')) {
      fs.mkdirSync(path.dirname(screenshot), { recursive: true });
      // Yeni modeller için varsayılanlar + alt çubuk (en-boy kuralı); gövde sona kaydırılır.
      await page.evaluate(() => { const body = document.querySelector('#_kolPlmListModal .plmImportBody'); body.scrollTop = body.scrollHeight; });
      await page.waitForTimeout(150);
      const box = await modal.boundingBox();
      const top = await page.evaluate(() => [...document.querySelectorAll('#_kolPlmListModal h4')].at(-1).getBoundingClientRect().top - 12);
      await page.screenshot({ path: screenshot, clip: { x: box.x, y: top, width: box.width, height: box.y + box.height - top } });
    }
    await page.click('[data-plmlist="run"]');
    const config = await page.evaluate(() => window.__demoDialog);
    assert.equal(config.defaults.buyer, 'DEMO BUYER');
    assert.equal(config.defaults.exFactory, '2027-01-15');
    const rows = await page.evaluate(cfg => ['NAVY', 'ECRU'].map(colour => kolPlmListApplyNewRowValues(kolApplyNewModelDefaults(migrateKolRow({ id: 0, plmId: '1234567', modelKod: 'DM1', colour })), cfg.defaults, {})), config);
    for (const row of rows) {
      assert.equal(row.buyer, 'DEMO BUYER');
      assert.equal(row.exFactory, '2027-01-15');
      assert.equal(row.inStore, mb.expected.inStore);
      assert.equal(row.inStoreWeek, '2027-07');
      assert.ok(row.inStoreMonth && row.retail, 'MB Month ve Retail dolmalı');
    }
    const saved = await page.evaluate(() => kolPlmListLoadOptions().defaults);
    assert.equal(saved.exFactory, undefined);
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ picker, mb, rows: rows.map(r => ({ exFactory: r.exFactory, inStore: r.inStore, inStoreWeek: r.inStoreWeek, inStoreMonth: r.inStoreMonth, retail: r.retail })), screenshot }, null, 1));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
