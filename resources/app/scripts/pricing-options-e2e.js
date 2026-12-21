'use strict';

// İzole Buyer Log + Chromium. Çalıştırma: node scripts/pricing-options-e2e.js
const assert = require('node:assert/strict');
const { startServer, createBuyer, launchBrowser, openUser } = require('./lib/multiuser-app');

async function run() {
  const server = await startServer();
  let browser;
  try {
    browser = await launchBrowser();
    const buyer = await createBuyer(server, 'Options demo');
    const cookie = await server.login(buyer.id);
    const { data } = await server.api('/api/quotations', {
      method: 'POST', cookie, expect: 201,
      body: {
        source: 'collection', manufacturers: [{ name: 'Demo' }],
        items: [{ id: 'demo', manufacturer: 'Demo', modelCode: 'DEMO', modelKey: 'kol:1', rowId: 1, price: '2,45' }],
      },
    });
    const read = async () => (await server.api('/api/quotations', { cookie, expect: 200 })).data.requests.find(r => r.id === data.request.id).items[0];
    const { page, errors } = await openUser(browser, server, buyer, { lang: 'en' });
    await page.evaluate(() => switchTab('quotations'));
    const cell = page.locator('[data-pd-input="demo"]');
    const dialog = page.locator('dialog[data-pd-options-panel][open]');
    const price = dialog.locator('[data-pd-opt-price="0"]');
    const saved = async () => {
      await dialog.waitFor({ state: 'hidden' });
      await page.evaluate(() => BL_QUOTATIONS.desk.flush());
      return read();
    };

    // Hücreyi düzenleyip doğrudan rozete basınca blur düğmeyi kaldırmamalı.
    await cell.fill('2,65');
    await page.locator('[data-pd-options="demo"]').click();
    assert.ok(await price.evaluate(input => input === document.activeElement));
    await price.fill('2,35');
    await dialog.locator('[data-pd-opt-note="0"]').fill('230 gsm');
    await page.evaluate(() => BL_QUOTATIONS.desk.hydrate(true));
    await price.press('Enter');
    const line = await saved();
    assert.equal(line.price, '2,65');
    assert.equal(line.options[0].price, '2,35');
    assert.equal(line.options[0].note, '230 gsm');

    // Klavyeyle açılan pencere kapanırken eski hücre fiyatı tekrar gönderilmemeli.
    await cell.press('o');
    await price.fill('abc');
    await dialog.locator('[data-pd-opt-save]').click();
    await dialog.locator('[aria-invalid="true"]').waitFor();
    await price.fill('2.50');
    await dialog.locator('[data-pd-opt-promote]').click();
    const promoted = await saved();
    assert.equal(promoted.price, '2,50');
    assert.equal(promoted.options[0].price, '2,65');
    assert.equal(promoted.priceNote, '230 gsm');

    await page.click('[data-pd-view="list"]');
    await page.click('[data-quote-options="demo"]');
    await price.fill('9.99');
    await price.press('Escape');
    assert.equal((await saved()).options[0].price, '2,65');
    assert.deepEqual(errors, []);
    console.log('PASS pricing options');
  } finally {
    await browser?.close();
    await server.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
