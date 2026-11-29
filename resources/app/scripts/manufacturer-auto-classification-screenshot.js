'use strict';
// Gerçek Buyer Log (anonim demo veri): Üreticiler → Yenile, kartın ülke ve
// üretim alanını (buyer gruptan) siparişlerden rehbere yazar; seçim gerekmez.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { start } = require('./lib/client-performance-app');
const MAKER = 'DHAKA APPAREL'; // i18n-ignore — demo üretici adı
/* Ortak demo üreteci perf/parity fikstürlerini besler, ona dokunulmaz. Bu
   betik yalnız kendi geçici kaynak klasöründe buyer grupları gerçek gruplara
   çevirir: DHAKA APPAREL iki alanda üretir (DENIM + DOKUMA UST/ALT). */
const REAL_GROUPS = ['ORME', 'ORME ALT', 'ORME BASIC', 'TRIKO', 'LISANS']; // i18n-ignore — buyer grup değerleri
const MAKER_GROUPS = ['DENIM', 'DOKUMA UST', 'DENIM', 'DOKUMA ALT']; // i18n-ignore — buyer grup değerleri
function useRealBuyerGroups(root) {
  const file = path.join(root, 'source', 'ASAS - Demo.xlsx'), book = XLSX.readFile(file), sheet = book.Sheets[book.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
  const head = rows.findIndex(row => row.includes('Buyer Grup (TR)'));
  const group = rows[head].indexOf('Buyer Grup (TR)'), maker = rows[head].indexOf('Üretici'); // i18n-ignore — ASAS başlıkları
  let own = 0, other = 0;
  for (const row of rows.slice(head + 1)) if (row[group]) row[group] = row[maker] === MAKER ? MAKER_GROUPS[own++ % MAKER_GROUPS.length] : REAL_GROUPS[other++ % REAL_GROUPS.length];
  book.Sheets[book.SheetNames[0]] = XLSX.utils.aoa_to_sheet(rows);
  XLSX.writeFile(book, file);
}
(async () => {
  const lang = process.argv.includes('--en') ? 'en' : 'tr';
  const app = await start({ initScript: l => { try { localStorage.setItem('bl.user.moderator.lcw.lang.v1', l); } catch (_) {} }, initArg: lang, deviceScaleFactor: 2 });
  try {
    const { page, api } = app;
    useRealBuyerGroups(app.root);
    await api('/api/refresh', {});
    for (let i = 0; i < 240; i++) { const status = await (await api('/api/refresh-status')).json(); if (!status.running) { assert.equal(status.error, null); break; } await page.waitForTimeout(250); }
    const directory = await (await api('/api/email-groups')).json();
    await api('/api/email-groups/records', { record: { manufacturer: MAKER, email: 'orders@dhaka-apparel.example' }, expectedRevision: directory.revision });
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
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ country, areas, tiles, editor: { countrySelect: editor.countrySelect, typeSelect: editor.typeSelect }, screenshot }, null, 1));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
