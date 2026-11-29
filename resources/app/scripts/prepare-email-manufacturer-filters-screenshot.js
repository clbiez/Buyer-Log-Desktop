'use strict';
// Gerçek Buyer Log (anonim demo veri): Send to Pricing ve Prepare E-Mail
// üretici seçiminde ülke / üretim alanı süzgeci. Kartlar Üreticiler sayfasında
// ASAS'tan oluşturulur (ülke ve alan siparişlerden gelir); seçim penceresi
// değerleri rehberden okur.
const path = require('node:path'), assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');
const { refreshWithRealBuyerGroups } = require('./lib/demo-real-buyer-groups');
const SCRATCH = process.env.BL_SCREENSHOT_SCRATCH || '';
(async () => {
  const lang = process.argv.includes('--en') ? 'en' : 'tr';
  const app = await start({ initScript: l => { try { localStorage.setItem('bl.user.moderator.lcw.lang.v1', l); } catch (_) {} }, initArg: lang, deviceScaleFactor: 2 });
  try {
    const { page } = app;
    await refreshWithRealBuyerGroups(app);
    page.on('dialog', dialog => dialog.accept());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !document.getElementById('blBootGuard') || document.querySelector('[data-boot-continue]'), null, { timeout: 180000 });
    if (await page.$('[data-boot-continue]')) await page.click('[data-boot-continue]');
    await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 180000 });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));
    await page.click('button[data-tab="manufacturers"]');
    await page.waitForSelector('[data-mfp-create-all]', { timeout: 120000 });
    await page.click('[data-mfp-create-all]');
    await page.waitForFunction(() => !document.querySelector('[data-mfp-create-all]'), null, { timeout: 60000 });
    await page.evaluate(() => window.BLEmailDirectory.ensureDirectory(true));

    const open = async v2 => {
      await page.evaluate(v2 => {
        document.getElementById('kolMfrModal')?.remove();
        renderKolMfrModal({ rows: [], count: 0, btnId: 'demoFilterBtn', persist: false, pricingTaskV2: v2, defaultTopicKind: 'pricing', title: v2 ? 'Send to Pricing' : undefined });
      }, v2);
      await page.waitForSelector('#kolMfrCountry');
      await page.waitForFunction(() => document.querySelectorAll('#kolMfrArea option').length > 1, null, { timeout: 30000 });
    };
    const visible = () => page.$$eval('#kolMfrList .mfrNavItem', items => items.filter(el => el.style.display !== 'none').map(el => el.querySelector('.todoNavTitle')?.textContent.trim()));
    const options = id => page.$$eval(`#${id} option`, list => list.map(o => o.value).filter(Boolean));

    await open(true);
    const countries = await options('kolMfrCountry'), areas = await options('kolMfrArea');
    const all = await visible();
    await page.selectOption('#kolMfrCountry', 'Bangladesh');
    const bangladesh = await visible();
    await page.selectOption('#kolMfrArea', 'Denim');
    const denim = await visible();
    assert.ok(countries.includes('Bangladesh') && areas.includes('Denim') && areas.includes('Dokuma'), JSON.stringify({ countries, areas }));
    assert.ok(bangladesh.length >= 1 && bangladesh.length < all.length, JSON.stringify({ all, bangladesh }));
    assert.deepEqual(denim, ['DHAKA APPAREL']);
    // Seçim süzgeçle kaybolmaz.
    await page.click('#kolMfrList .mfrNavItem:not([style*="none"]) [data-mfr-pick]');
    await page.selectOption('#kolMfrArea', '');
    await page.selectOption('#kolMfrCountry', '');
    const picked = await page.$$eval('.sendPricingSelectedMfr strong', list => list.map(el => el.textContent.trim()));
    assert.deepEqual(picked, ['DHAKA APPAREL']);
    await page.selectOption('#kolMfrCountry', 'Bangladesh');
    await page.selectOption('#kolMfrArea', 'Denim');
    await page.mouse.move(5, 5); await page.waitForTimeout(300);
    const card = await page.$('#kolMfrModal .modalCard');
    const screenshot = path.join(__dirname, '../public/release-notes/next-assets/prepare-email-manufacturer-filters.png');
    // Süzgeç satırı, süzülen liste ve seçili üretici: pencerenin üst bölümü.
    const box = await card.boundingBox();
    if (!process.argv.includes('--no-shot')) await page.screenshot({ path: screenshot, clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, Math.round(box.width / 2.9)) } });

    // Prepare E-Mail (klasik) görünümü: aynı süzgeç, aynı davranış.
    await open(false);
    await page.selectOption('#kolMfrArea', 'Denim');
    const classic = await visible();
    assert.deepEqual(classic, ['DHAKA APPAREL']);
    if (SCRATCH) await (await page.$('#kolMfrModal .modalCard')).screenshot({ path: path.join(SCRATCH, 'prepare-email-classic-filters.png') });
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ countries, areas, all: all.length, bangladesh, denim, classic, picked, screenshot }, null, 1));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
