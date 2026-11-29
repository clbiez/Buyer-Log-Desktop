'use strict';
// Gerçek Buyer Log (anonim demo veri): Üreticiler → Yenile, kartın ülke ve
// üretim alanını (buyer gruptan) siparişlerden rehbere yazar; seçim gerekmez.
const path = require('node:path'), assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');
const { refreshWithRealBuyerGroups } = require('./lib/demo-real-buyer-groups');
const MAKER = 'DHAKA APPAREL'; // i18n-ignore — demo üretici adı
const MANUAL = 'ELLE TANIMLI ÖRNEK'; // i18n-ignore — demo üretici adı (siparişlerde yok)
(async () => {
  const lang = process.argv.includes('--en') ? 'en' : 'tr';
  const app = await start({ initScript: l => { try { localStorage.setItem('bl.user.moderator.lcw.lang.v1', l); } catch (_) {} }, initArg: lang, deviceScaleFactor: 2 });
  try {
    const { page, api } = app;
    await refreshWithRealBuyerGroups(app);
    const directory = await (await api('/api/email-groups')).json();
    await api('/api/email-groups/records', { record: { manufacturer: MAKER, email: 'orders@dhaka-apparel.example' }, expectedRevision: directory.revision });
    // Siparişlerde olmayan, elle tanımlanmış üretici ve elle girilmiş ülkesi: Yenile ona dokunmamalı.
    const withHeading = await (await api('/api/email-groups/headings/country', { items: [{ name: 'Portekiz' }], expectedRevision: (await (await api('/api/email-groups')).json()).revision }, 'PUT')).json(); // i18n-ignore — demo başlık
    const manualCountryId = withHeading.countries.find(item => item.name === 'Portekiz').id; // i18n-ignore — demo başlık
    await api('/api/email-groups/records', { record: { manufacturer: MANUAL, email: 'sales@manual.example', countryId: manualCountryId }, expectedRevision: withHeading.revision });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !document.getElementById('blBootGuard') || document.querySelector('[data-boot-continue]'), null, { timeout: 180000 });
    if (await page.$('[data-boot-continue]')) await page.click('[data-boot-continue]');
    await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 180000 });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));
    await page.click('button[data-tab="manufacturers"]');
    await page.waitForSelector('.mfpRow', { timeout: 120000 });
    const before = await (await api('/api/email-groups')).json();
    assert.equal(before.records.find(item => item.manufacturer === MAKER).countryId, '', 'kart sınıflandırılmamış başlar');
    await page.click('[data-mfp-refresh]');
    await page.waitForFunction(() => !document.querySelector('[data-mfp-body].isLoading'), null, { timeout: 60000 });
    let saved;
    for (let i = 0; i < 40 && !(saved && saved.countryId); i++) { await page.waitForTimeout(250); saved = (await (await api('/api/email-groups')).json()).records.find(item => item.manufacturer === MAKER); }
    const after = await (await api('/api/email-groups')).json();
    const heading = (list, id) => (list.find(item => item.id === id) || {}).name;
    const country = heading(after.countries, saved.countryId), areas = saved.typeIds.map(id => heading(after.types, id));
    assert.ok(country, 'ülke yazıldı'); assert.ok(areas.length, 'üretim alanı yazıldı'); assert.ok(saved.classifiedAt);
    const manual = after.records.find(item => item.manufacturer === MANUAL);
    assert.ok(manual, 'elle tanımlanmış üretici silinmedi');
    assert.equal(heading(after.countries, manual.countryId), 'Portekiz', 'elle girilmiş ülke korundu'); // i18n-ignore — demo başlık
    assert.equal(manual.classifiedAt, '');
    await page.fill('[data-mfp-search]', MAKER);
    await page.waitForTimeout(400);
    await page.click(`.mfpRow:has-text("${MAKER}")`);
    await page.waitForSelector('.mfpTiles');
    const tiles = await page.$$eval('.mfpTiles .mfpTile', list => list.slice(0, 2).map(el => el.textContent.replace(/\s+/g, ' ').trim()));
    await page.mouse.move(5, 5); await page.waitForTimeout(400);
    const box = await page.$eval('.mfp', el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
    const screenshot = path.join(__dirname, '../public/release-notes/next-assets/manufacturer-auto-classification.png');
    if (!process.argv.includes('--no-shot')) await page.screenshot({ path: screenshot, clip: { x: box.x, y: box.y, width: Math.min(box.width, 1400), height: Math.min(box.height, 620) } });
    // Düzenleyici: otomatik sınıflanan kartta ülke / alan seçimi yok, değer salt okunur.
    await page.click('[data-mfp-edit]');
    await page.waitForSelector('[data-eg-input="manufacturer"]', { timeout: 30000 });
    const editor = await page.evaluate(() => ({ countrySelect: !!document.querySelector('[data-eg-input="countryId"]'), typeSelect: !!document.querySelector('[data-eg-input="typeId"]'), text: document.querySelector('.isEditing')?.textContent.replace(/\s+/g, ' ') || '' }));
    assert.equal(editor.countrySelect, false); assert.equal(editor.typeSelect, false);
    assert.match(editor.text, /Siparişlerden otomatik|Automatic from orders/);
    // Elle tanımlanmış üretici: ülke / alan seçimi açık, elle girilen ülke seçili.
    await page.click('[data-eg-cancel]');
    await page.waitForFunction(() => !document.querySelector('[data-eg-input="manufacturer"]'), null, { timeout: 30000 });
    await page.evaluate(id => window.BLEmailGroups.openRecord(id, { edit: true }), manual.id);
    await page.waitForSelector('[data-eg-input="countryId"]', { timeout: 30000 });
    const manualEditor = await page.evaluate(() => ({ country: document.querySelector('[data-eg-input="countryId"]').selectedOptions[0]?.textContent || '', typeSelect: !!document.querySelector('[data-eg-input="typeId"]') }));
    assert.equal(manualEditor.country, 'Portekiz'); assert.equal(manualEditor.typeSelect, true); // i18n-ignore — demo başlık
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ country, areas, tiles, editor: { countrySelect: editor.countrySelect, typeSelect: editor.typeSelect }, manual: { country: heading(after.countries, manual.countryId), editor: manualEditor }, screenshot }, null, 1));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
