'use strict';
// Gerçek Buyer Log (izole demo veri) içinde Fiyat Masası ekip görünümünü doğrular:
// sol listede talebi açan kişi renkli rozetle başta; Moderatörün kurduğu Fiyat
// Masası ekibinde Düzenleme üyeleri birbirinin talebine fiyat girer, Görüntüleme
// üyesi görür ama yazamaz; matris fiyatı kimin girdiğini gösterir. Sürüm notu görselini üretir. Veriler tamamen demo/anonimdir.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');

const PASSWORD = 'Demo-pass-123456';
const MFRS = ['ALPHA SOURCING', 'BETA KNIT', 'GAMMA TEXTILE', 'DELTA APPAREL'];
const PEOPLE = [['Ayşe Demo', 'ayse.demo'], ['Mehmet Örnek', 'mehmet.ornek'], ['Zeynep Test', 'zeynep.test'], ['Can Deneme', 'can.deneme']];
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
    const [ayse, mehmet, zeynep, can] = users;
    const reqA = (await as(ayse.cookie, '/api/quotations', request('Triko Kapsül', ['DEMO-KNIT-01', 'DEMO-KNIT-02', 'DEMO-KNIT-03']))).json.request;
    const reqB = (await as(mehmet.cookie, '/api/quotations', request('Sweat Ana Grup', ['DEMO-SWEAT-11', 'DEMO-SWEAT-12']))).json.request;
    await as(zeynep.cookie, '/api/quotations', request('Basic Tişört', ['DEMO-TEE-21']));
    const line = (model, mfr) => reqA.items.find(item => item.modelKey === model && item.manufacturer === mfr);
    const patchAs = (who, req, item, price) => fetch(base + `/api/quotations/${encodeURIComponent(req.id)}/lines/${encodeURIComponent(item.id)}`, { method: 'PATCH', headers: { cookie: who.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ price }) });
    const visible = async who => (await (await fetch(base + '/api/quotations', { headers: { cookie: who.cookie } })).json()).requests.map(item => item.id);
    // Ekip kurulmadan Mehmet Ayşe'nin talebine yazamaz.
    assert.equal((await patchAs(mehmet, reqA, line('DEMO-KNIT-01', 'BETA KNIT'), '9')).status, 403);
    // Moderatör ekibi tek yerden kurar: üçü Düzenleme, Can Görüntüleme.
    const team = (await (await api('/api/quotations/team', { members: { [ayse.id]: 'edit', [mehmet.id]: 'edit', [zeynep.id]: 'edit', [can.id]: 'view' }, revision: 0 }, 'PUT')).json()).team;
    assert.equal(Object.keys(team.members).length, 4);
    // Moderatör olmayan ekibi değiştiremez.
    assert.equal((await fetch(base + '/api/quotations/team', { method: 'PUT', headers: { cookie: ayse.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ members: {}, revision: team._revision }) })).status, 403);
    const put = async (who, model, mfr, price) => as(who.cookie, `/api/quotations/${encodeURIComponent(reqA.id)}/lines/${encodeURIComponent(line(model, mfr).id)}`, { price, source: 'matrix' }, 'PATCH');
    await Promise.all([
      put(ayse, 'DEMO-KNIT-01', 'ALPHA SOURCING', '3,55'), put(mehmet, 'DEMO-KNIT-01', 'BETA KNIT', '3,38'), put(zeynep, 'DEMO-KNIT-01', 'GAMMA TEXTILE', '3,61'),
      put(ayse, 'DEMO-KNIT-02', 'ALPHA SOURCING', '4,10'), put(mehmet, 'DEMO-KNIT-02', 'BETA KNIT', '4,02'), put(zeynep, 'DEMO-KNIT-02', 'DELTA APPAREL', '3,95'),
      put(mehmet, 'DEMO-KNIT-03', 'BETA KNIT', '2,88'), put(zeynep, 'DEMO-KNIT-03', 'GAMMA TEXTILE', '2,97'),
    ]);
    // Görüntüleme üyesi ekibin tüm taleplerini görür ama yazamaz.
    const canSees = await visible(can);
    assert.ok(canSees.includes(reqA.id) && canSees.includes(reqB.id), 'görüntüleme üyesi ekibin taleplerini görür');
    assert.equal((await patchAs(can, reqB, reqB.items[0], '1')).status, 403);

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
    // CANLI HÜCRE: Moderatör bir hücreye yazarken (kaydetmeden) Mehmet başka hücreye fiyat girer.
    const cellInput = id => `[data-pd-matrix] td[data-pd-line="${id}"] .pdCellInput`;
    const typing = line('DEMO-KNIT-03', 'ALPHA SOURCING'), remote = line('DEMO-KNIT-03', 'DELTA APPAREL');
    await page.evaluate(() => { document.querySelector('[data-pd-matrix] table').dataset.liveMark = '1'; });
    await page.click(cellInput(typing.id));
    await page.fill(cellInput(typing.id), '7,77');
    await as(mehmet.cookie, `/api/quotations/${encodeURIComponent(reqA.id)}/lines/${encodeURIComponent(remote.id)}`, { price: '2,55', source: 'matrix' }, 'PATCH');
    await page.evaluate(() => window.BL_QUOTATIONS.refresh());
    const live = await page.evaluate(([typingSel, remoteSel]) => ({
      sameTable: document.querySelector('[data-pd-matrix] table')?.dataset.liveMark === '1',
      focused: document.activeElement === document.querySelector(typingSel),
      typed: document.querySelector(typingSel).value,
      remote: document.querySelector(remoteSel).value,
    }), [cellInput(typing.id), cellInput(remote.id)]);
    assert.deepEqual(live, { sameTable: true, focused: true, typed: '7,77', remote: '2,55' }, 'yazarken başkasının fiyatı görünür, tablo yeniden çizilmez');
    await page.keyboard.press('Escape');
    // YENİDEN DENEME: ilk iki kayıt isteği ağda düşer; fiyat kırmızı kalır, sonra kaydedilir.
    let dropped = 0;
    await page.route('**/api/quotations/*/lines/*', route => (route.request().method() === 'PATCH' && dropped < 2 ? (dropped++, route.abort('failed')) : route.continue()));
    const retryLine = line('DEMO-KNIT-03', 'DELTA APPAREL');
    await page.fill(cellInput(retryLine.id), '2,49');
    await page.press(cellInput(retryLine.id), 'Enter');
    await page.waitForFunction(id => document.querySelector(`[data-pd-matrix] td[data-pd-line="${id}"]`)?.classList.contains('isUnsaved'), retryLine.id, { timeout: 15000 });
    const failing = await page.evaluate(() => ({ state: document.querySelector('[data-pd-sync]').dataset.state, text: document.querySelector('[data-pd-sync]').textContent }));
    assert.equal(failing.state, 'error', JSON.stringify(failing));
    assert.match(failing.text, /kaydedilemedi · yeniden deneniyor/);
    await page.evaluate(() => document.querySelectorAll('[data-ui-feedback],.toast,.blToast').forEach(el => el.remove()));
    await page.mouse.move(5, 5);
    await page.screenshot({ path: path.join(__dirname, '../public/release-notes/next-assets/pricing-desk-sync.png'), clip: { x: 236, y: 60, width: 1364, height: 560 } });
    await page.waitForFunction(id => !document.querySelector(`[data-pd-matrix] td[data-pd-line="${id}"]`)?.classList.contains('isUnsaved') && document.querySelector('[data-pd-sync]').dataset.state === 'ok', retryLine.id, { timeout: 30000 });
    const saved = (await (await api('/api/quotations')).json()).requests.find(item => item.id === reqA.id).items.find(item => item.id === retryLine.id).price;
    assert.equal(saved, '2,49', 'yeniden deneme fiyatı sunucuya yazdı');
    assert.equal(dropped, 2);
    await page.unroute('**/api/quotations/*/lines/*');
    // Ekip Yetkisi penceresi açılır, kullanıcıları listeler ve kapanır.
    await page.click('[data-q-team]');
    await page.waitForSelector('#quotationTeamModal [data-team-save]', { timeout: 10000 });
    const modal = await page.evaluate(id => ({ rows: document.querySelectorAll('#quotationTeamModal [data-access-user-row]').length, title: document.getElementById('quotationTeamTitle').textContent, canLevel: document.querySelector(`#quotationTeamModal select[data-team-level="${id}"]`).value }), can.id);
    assert.ok(modal.rows >= 4, JSON.stringify(modal));
    assert.equal(modal.title, 'Ekip Yetkisi');
    assert.equal(modal.canLevel, 'view');
    if (process.env.TEAM_MODAL_SHOT) await page.locator('#quotationTeamModal .quotationAccessCard').screenshot({ path: process.env.TEAM_MODAL_SHOT });
    // Moderatör arayüzden Can'ı Düzenleme'ye yükseltir; Can artık fiyat girebilir.
    await page.selectOption(`#quotationTeamModal select[data-team-level="${can.id}"]`, 'edit');
    await page.click('#quotationTeamModal [data-team-save]');
    await page.waitForSelector('#quotationTeamModal', { state: 'detached', timeout: 15000 });
    assert.equal((await patchAs(can, reqB, reqB.items[0], '5,10')).status, 200, 'arayüzden verilen düzenleme yetkisi sunucuda geçerli');
    // Koleksiyon sekmesi (Moderatör): Ayşe'nin Koleksiyonuna Can'a görüntüleme, sonra herkese görüntüleme.
    await page.click('[data-q-team]');
    await page.click('#quotationTeamModal [data-team-tab="collection"]');
    await page.waitForSelector('#quotationTeamModal [data-kperm-list] select[data-kperm-grantee]', { timeout: 15000 });
    await page.selectOption('#quotationTeamModal [data-kperm-owner]', ayse.id);
    const grantsOf = async () => (await (await api('/api/collection-permissions-admin')).json()).grants.filter(grant => grant.ownerId === ayse.id);
    await page.selectOption(`#quotationTeamModal select[data-kperm-grantee="${can.id}"]`, 'view');
    await page.waitForFunction(id => !document.querySelector(`#quotationTeamModal select[data-kperm-grantee="${id}"]`).disabled, can.id);
    assert.deepEqual((await grantsOf()).map(grant => [grant.granteeId, grant.level]), [[can.id, 'view']]);
    await page.click('#quotationTeamModal [data-kperm-all-view]');
    await page.waitForFunction(() => !document.querySelector('#quotationTeamModal [data-kperm-all-view]').disabled, null, { timeout: 30000 });
    const after = await grantsOf();
    assert.ok(after.length >= 4 && after.every(grant => grant.level === 'view'), JSON.stringify(after));
    if (process.env.TEAM_MODAL_SHOT) await page.locator('#quotationTeamModal .quotationAccessCard').screenshot({ path: process.env.TEAM_MODAL_SHOT.replace(/\.png$/, '-collection.png') });
    await page.keyboard.press('Escape');
    // Koleksiyon ekranındaki Moderatör kısayolu aynı pencereyi Koleksiyon sekmesinde açar.
    await page.evaluate(() => switchTab('koleksiyon'));
    await page.waitForSelector('#kolScopeBar details.kolScopeWorkspace summary', { timeout: 60000 });
    await page.click('#kolScopeBar details.kolScopeWorkspace summary');
    await page.click('#kolScopeBar [data-kol-perm-admin]');
    await page.waitForSelector('#quotationTeamModal [data-team-pane="collection"]:not([hidden])', { timeout: 15000 });
    await page.keyboard.press('Escape');
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ screenshot, modal, chips: view.chips, marks: view.marks.length }, null, 1));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
