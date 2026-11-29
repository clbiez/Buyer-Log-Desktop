'use strict';
// Gerçek Buyer Log (anonim demo veri) Koleksiyonunda "PLM ID Listesinden Ekle"
// penceresini doğrular ve sürüm notu görselini üretir: Buyer serbest metin
// değildir; ASAS Buyer kataloğundan seçilir ve varsayılan olarak kullanıcının
// adı (ASAS yazımıyla) seçili gelir. Ex-Factory · Retail Date · MB Date
// zinciri (Retail = MB − X hafta, X ▲▼ ile seçilir) eklenen tüm yeni modellere
// yazılır.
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
    assert.equal(await page.evaluate(() => document.querySelector('[data-plmlist-def="buyer"]').options.length), 1, 'açılışta yalnız seçili buyer');
    await page.focus('[data-plmlist-def="buyer"]');
    const picker = await page.evaluate(() => {
      const el = document.querySelector('[data-plmlist-def="buyer"]');
      return { tag: el.tagName, value: el.value, options: [...el.options].map(o => o.value) };
    });
    assert.equal(picker.tag, 'SELECT', 'Buyer serbest metin kutusu değil');
    assert.equal(picker.value, 'DEMO BUYER', 'varsayılan kullanıcının ASAS yazımlı adı');
    assert.deepEqual(picker.options, ['DEMO BUYER', 'SAMPLE BUYER A', 'SAMPLE BUYER B']);
    const typeDate = async (id, text) => { const display = page.locator(`#${id}`).locator('xpath=..').locator('input.dateKeyboardInput'); await display.fill(text); await display.press('Enter'); };
    const dates = () => page.evaluate(() => ({
      exFactory: document.querySelector('#_kolPlmListExFactory').value,
      retail: document.querySelector('#_kolPlmListRetail').value,
      mb: document.querySelector('#_kolPlmListMbDate').value,
      weeks: document.querySelector('[data-plmlist-weeks]').value,
      exr: document.querySelector('[data-plmlist-exr] strong').textContent,
      run: document.querySelector('[data-plmlist="run"]').disabled,
      warning: document.querySelector('[data-plmlist-date-warning]').hidden ? '' : document.querySelector('[data-plmlist-date-warning]').textContent,
    }));
    await typeDate('_kolPlmListExFactory', '01.01.27');
    await typeDate('_kolPlmListMbDate', '15.02.27');
    let d = await dates();
    assert.deepEqual([d.weeks, d.retail, d.mb, d.exr], ['-2W', '2027-02-01', '2027-02-15', '31 gün'], 'varsayılan -2W: Retail = MB − 2 hafta');
    // ▲ iki kez: -4W; Retail MB'den yeniden hesaplanır.
    await page.click('[data-plmlist-weeks-step="1"]'); await page.click('[data-plmlist-weeks-step="1"]');
    d = await dates();
    assert.deepEqual([d.weeks, d.retail, d.mb, d.exr], ['-4W', '2027-01-18', '2027-02-15', '17 gün']);
    // Klavye: ▼ ile -3W, sonra ▲ ile -4W.
    await page.focus('[data-plmlist-weeks]'); await page.keyboard.press('ArrowDown');
    assert.equal((await dates()).retail, '2027-01-25');
    await page.keyboard.press('ArrowUp');
    // Elle yazım: "6" → -6W, geçersiz "-99W" son değere döner; sonra -4W'ye dönülür.
    await page.fill('[data-plmlist-weeks]', '6'); await page.locator('[data-plmlist-weeks]').blur();
    assert.deepEqual([(await dates()).weeks, (await dates()).retail], ['-6W', '2027-01-04']);
    await page.fill('[data-plmlist-weeks]', '-99W'); await page.locator('[data-plmlist-weeks]').blur();
    assert.equal((await dates()).weeks, '-6W');
    await page.fill('[data-plmlist-weeks]', '-4W'); await page.locator('[data-plmlist-weeks]').blur();
    assert.equal((await dates()).retail, '2027-01-18');
    // Retail elle girilirse MB = Retail + X hafta.
    await typeDate('_kolPlmListRetail', '11.01.27');
    d = await dates();
    assert.deepEqual([d.retail, d.mb], ['2027-01-11', '2027-02-08']);
    // Retail Ex-Factory'den önceyse uyarı; geçersiz tarih çalıştırmayı durdurur.
    await typeDate('_kolPlmListExFactory', '20.01.27');
    d = await dates();
    assert.match(d.exr, /^-9/); assert.match(d.warning, /Sevk Tarihi’nden önce/); assert.equal(d.run, false);
    await typeDate('_kolPlmListExFactory', '99.99.99');
    await page.waitForTimeout(50);
    d = await dates(); assert.equal(d.run, true); assert.match(d.warning, /Geçerli tarih/);
    await typeDate('_kolPlmListExFactory', '01.01.27');
    await typeDate('_kolPlmListMbDate', '15.02.27');
    d = await dates();
    assert.deepEqual([d.weeks, d.retail, d.mb, d.exr, d.run, d.warning], ['-4W', '2027-01-18', '2027-02-15', '17 gün', false, '']);
    const expected = await page.evaluate(() => kolScheduleFromInStoreDate('2027-02-15'));
    const labels = await page.evaluate(() => [...document.querySelectorAll('.plmListDates label>span:first-child, .plmListDateGap small')].map(el => el.textContent.trim()));
    assert.deepEqual(labels, ['Sevk Tarihi', 'Sevk→Retail', 'Retail Tarihi', 'MB Tarihi'], 'Koleksiyon başlıklarıyla aynı adlar; sözlük yeniden yazmaz');
    const arrows = await page.evaluate(() => { const wrap = document.querySelector('[data-plmlist-weeks]').getBoundingClientRect(); return [...document.querySelectorAll('[data-plmlist-weeks-step]')].every(b => { const r = b.getBoundingClientRect(); return r.top >= wrap.top - 0.5 && r.bottom <= wrap.bottom + 0.5; }); });
    assert.ok(arrows, '▲▼ okları kutunun içinde');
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
    assert.equal(config.defaults.exFactory, '2027-01-01');
    assert.equal(config.defaults.retail, '2027-01-18');
    assert.equal(config.retailWeeks, 4);
    const rows = await page.evaluate(cfg => ['NAVY', 'ECRU'].map(colour => kolPlmListApplyNewRowValues(kolApplyNewModelDefaults(migrateKolRow({ id: 0, plmId: '1234567', modelKod: 'DM1', colour })), cfg.defaults, {})), config);
    for (const row of rows) {
      assert.equal(row.buyer, 'DEMO BUYER');
      assert.equal(row.exFactory, '2027-01-01');
      assert.equal(row.retail, '2027-01-18');
      assert.equal(row.inStore, '2027-02-15');
      assert.equal(row.inStoreWeek, expected.inStoreWeek);
      assert.ok(row.inStoreMonth, 'MB Month MB Date’ten türer');
    }
    const saved = await page.evaluate(() => kolPlmListLoadOptions());
    assert.equal(saved.defaults.exFactory, undefined);
    assert.equal(saved.retailWeeks, 4, 'hafta farkı bir sonraki açılışta hatırlanır');
    const enLabels = await page.evaluate(() => { appLang = 'en'; void showKolPlmListImportDialog({}); const out = [...document.querySelectorAll('.plmListDates label>span:first-child, .plmListDateGap small')].map(el => el.textContent.trim()); document.querySelector('[data-plmlist="cancel"]').click(); appLang = 'tr'; return out; });
    assert.deepEqual(enLabels, ['Ex-Factory', 'Ex→Retail', 'Retail Date', 'MB Date']);
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ picker, d, rows: rows.map(r => ({ exFactory: r.exFactory, inStore: r.inStore, inStoreWeek: r.inStoreWeek, inStoreMonth: r.inStoreMonth, retail: r.retail })), screenshot }, null, 1));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
