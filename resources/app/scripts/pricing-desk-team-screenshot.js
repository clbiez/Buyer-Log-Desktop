'use strict';
// Gerçek Buyer Log (izole demo veri) içinde Fiyat Masası ekip görünümünü doğrular:
// sol listede talebi açan kişi renkli rozetle başta, Ekip Yetkisi ile başka
// kullanıcılar sahibin kayıtlarına fiyat girebilir ve matris hücresi fiyatı kimin
// girdiğini gösterir. Sürüm notu görselini üretir. Veriler tamamen demo/anonimdir.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');

const PASSWORD = 'Demo-pass-123456';
const MFRS = ['ALPHA SOURCING', 'BETA KNIT', 'GAMMA TEXTILE', 'DELTA APPAREL'];
const PEOPLE = [['Ayşe Demo', 'ayse.demo'], ['Mehmet Örnek', 'mehmet.ornek'], ['Zeynep Test', 'zeynep.test']];
const request = (title, models) => ({
  source: 'collection', note: title, manufacturers: MFRS.map(name => ({ name, email: '' })),
  items: models.flatMap((model, j) => MFRS.map(name => ({ id: `${title}-${j}-${name}`.replace(/\s+/g, '-'), modelKey: model, modelCode: model, category: 'Sweat', colour: 'NAVY', quantity: 2400, targetPrice: '3.40', manufacturer: name, price: '' }))),
});

(async () => {
  const app = await start({});
  try {
    const { page, api } = app;
    const base = new URL(page.url()).origin;
    const as = async (cookie, url, body, method = 'POST') => {
      const response = await fetch(base + url, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await response.json().catch(() => ({}));
      assert.ok(response.ok, `${url}: ${response.status} ${JSON.stringify(json)}`); return { json, response };
    };
    const users = [];
    for (const [displayName, username] of PEOPLE) {
      const created = await (await api('/api/users', { username, displayName, title: 'Buyer', password: PASSWORD, systemRole: 'buyer', managerId: 'moderator' })).json();
      const id = created.user?.id || created.id;
      await api(`/api/users/${encodeURIComponent(id)}`, { accessAreas: { koleksiyon: true, quotations: true } }, 'PUT').catch(() => {});
      const login = await fetch(base + '/api/user-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: id, password: PASSWORD, newPassword: PASSWORD }) });
      assert.ok(login.ok, 'login ' + username + ' ' + login.status + ' ' + await login.text());
      users.push({ id, displayName, cookie: login.headers.get('set-cookie').split(';')[0] });
    }
    const [ayse, mehmet, zeynep] = users;
    const reqA = (await as(ayse.cookie, '/api/quotations', request('Triko Kapsül', ['DEMO-KNIT-01', 'DEMO-KNIT-02', 'DEMO-KNIT-03']))).json.request;
    const reqB = (await as(mehmet.cookie, '/api/quotations', request('Sweat Ana Grup', ['DEMO-SWEAT-11', 'DEMO-SWEAT-12']))).json.request;
    await as(zeynep.cookie, '/api/quotations', request('Basic Tişört', ['DEMO-TEE-21']));
    // Ayşe ekibini tek seferde yetkilendirir; Mehmet ve Zeynep onun kaydına farklı üreticilere fiyat girer.
    const team = (await as(ayse.cookie, '/api/quotations/team-editors', { editorIds: [mehmet.id, zeynep.id, 'moderator'] })).json;
    assert.equal(team.updated, 1);
    const line = (model, mfr) => reqA.items.find(item => item.modelKey === model && item.manufacturer === mfr);
    const put = async (who, model, mfr, price) => as(who.cookie, `/api/quotations/${encodeURIComponent(reqA.id)}/lines/${encodeURIComponent(line(model, mfr).id)}`, { price, source: 'matrix' }, 'PATCH');
    await Promise.all([
      put(ayse, 'DEMO-KNIT-01', 'ALPHA SOURCING', '3,55'), put(mehmet, 'DEMO-KNIT-01', 'BETA KNIT', '3,38'), put(zeynep, 'DEMO-KNIT-01', 'GAMMA TEXTILE', '3,61'),
      put(ayse, 'DEMO-KNIT-02', 'ALPHA SOURCING', '4,10'), put(mehmet, 'DEMO-KNIT-02', 'BETA KNIT', '4,02'), put(zeynep, 'DEMO-KNIT-02', 'DELTA APPAREL', '3,95'),
      put(mehmet, 'DEMO-KNIT-03', 'BETA KNIT', '2,88'), put(zeynep, 'DEMO-KNIT-03', 'GAMMA TEXTILE', '2,97'),
    ]);
    // Ekip yetkisi olmayan kullanıcı başkasının kaydına yazamaz (yetki kuralı değişmedi).
    const denied = await fetch(base + `/api/quotations/${encodeURIComponent(reqB.id)}/lines/${encodeURIComponent(reqB.items[0].id)}`, { method: 'PATCH', headers: { cookie: zeynep.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ price: '1' }) });
    assert.equal(denied.status, 403);

    await page.setViewportSize({ width: 1600, height: 900 });
    await page.evaluate(() => { try { BLStorage.setItem('lcw.pricingDesk.scope.v1', JSON.stringify({ all: true, ownerIds: [] })); } catch (_) {} switchTab('quotations'); });
    await page.waitForSelector('#quotationNav .quotationNavItem', { timeout: 60000 });
    await page.evaluate(id => document.querySelector(`#quotationNav [data-quotation-id="${id}"]`)?.click(), reqA.id);
    await page.waitForSelector('[data-pd-matrix] td.pdCell[data-team-color]', { timeout: 60000 });
    await page.waitForTimeout(600);
    const view = await page.evaluate(() => ({
      chips: [...document.querySelectorAll('#quotationNav .quotationOwnerChip')].map(chip => ({ name: chip.textContent.trim(), color: chip.closest('.quotationNavItem').dataset.teamColor, firstChild: chip === chip.closest('.quotationNavItem').children[0] || chip.previousElementSibling?.classList.contains('verHistNavTop') })),
      marks: [...document.querySelectorAll('[data-pd-matrix] .pdCellOpt[data-who]')].map(mark => ({ text: mark.dataset.who, color: mark.closest('td').dataset.teamColor, stripe: getComputedStyle(mark.closest('td').querySelector('.pdCellInput')).textDecorationLine, title: mark.closest('td').title })),
      overflow: document.getElementById('quotationNav').scrollWidth - document.getElementById('quotationNav').clientWidth,
    }));
    assert.equal(view.chips.length, 3);
    assert.equal(new Set(view.chips.map(chip => chip.color)).size, 3, 'her sahip farklı renk');
    assert.ok(view.chips.every(chip => chip.firstChild));
    assert.equal(view.marks.length, 8);
    assert.ok(view.marks.some(mark => mark.text === 'MÖ'), JSON.stringify(view.marks));
    assert.ok(view.marks.every(mark => /underline/.test(mark.stripe)), 'fiyat altı çizgisi ekip renginde');
    assert.equal(view.overflow, 0, 'liste yatay taşmamalı');
    await page.evaluate(() => document.querySelectorAll('[data-ui-feedback],.toast,.blToast').forEach(el => el.remove()));
    await page.hover('[data-pd-matrix] td.pdCell[data-team-color]');
    assert.match(await page.evaluate(() => document.querySelector('[data-pd-matrix] td.pdCell:hover').title), /^Fiyatı giren: Mehmet Örnek · /, 'ad ve saat üzerine gelince');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-pd-matrix] td.pdCell:hover .pdCellOpt'), '::after').content), '"MÖ"', 'baş harf üzerine gelince görünür');
    await page.waitForTimeout(300);
    const screenshot = path.join(__dirname, '../public/release-notes/next-assets/pricing-desk-team.png');
    fs.mkdirSync(path.dirname(screenshot), { recursive: true });
    await page.screenshot({ path: screenshot, clip: { x: 236, y: 60, width: 1364, height: 560 } });
    // Ekip Yetkisi penceresi açılır, kullanıcıları listeler ve kapanır.
    await page.click('[data-q-team-editors]');
    await page.waitForSelector('#quotationTeamModal [data-team-save]', { timeout: 10000 });
    const modal = await page.evaluate(() => ({ rows: document.querySelectorAll('#quotationTeamModal [data-access-user-row]').length, title: document.getElementById('quotationTeamTitle').textContent }));
    assert.ok(modal.rows >= 3, JSON.stringify(modal));
    assert.equal(modal.title, 'Ekip Yetkisi');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#quotationTeamModal').count(), 0);
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ screenshot, modal, chips: view.chips, marks: view.marks.length }, null, 1));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
