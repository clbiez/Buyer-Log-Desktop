'use strict';
// Gerçek Buyer Log (anonim demo veri) kabulü — 2026-12-15:
//  1) Koleksiyon / CP / Siparişler hızlı filtre seçimi Alanlar çekmecesiyle aynı ağaçtır
//     (başlık → sütun, arama, tek "Hızlı filtre" tiki) ve tik şeridi anında değiştirir;
//  2) Koleksiyon'da Conf. Manufacturer ve fiyat onayı hızlı filtre olur;
//  3) fiyat sütunu başlık filtresinde "Yalnız onaylılar / Yalnız onaysızlar" çalışır;
//  4) Kompakt fiyat görünümünde birleşik hücreler filtrelenebilir.
// Kullanım: node scripts/quick-filter-fields-acceptance.js [--shots <klasör>]
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');
const shotsAt = process.argv.indexOf('--shots');
const shotDir = shotsAt > 0 ? process.argv[shotsAt + 1] : '';
(async () => {
  const app = await start({ deviceScaleFactor: 1 });
  const shot = async (name, clip) => { if (!shotDir) return; fs.mkdirSync(shotDir, { recursive: true }); await app.page.waitForTimeout(400); await app.page.screenshot({ path: path.join(shotDir, name), clip }); };
  try {
    const { page } = app;
    const report = {};
    // ---------------- Koleksiyon ----------------
    await page.click('button[data-tab="koleksiyon"]');
    await page.waitForFunction(() => typeof renderKol === 'function' && document.querySelector('#view-koleksiyon')?.offsetParent, null, { timeout: 60000 });
    await page.waitForFunction(() => kolWorkspaceCanEdit && kolIsOwnWorkspace(), null, { timeout: 60000 });
    await page.evaluate(() => {
      const rows = []; let id = 0;
      const add = (n, extra) => { for (let i = 0; i < n; i++) { id++; rows.push({ id, plmId: `DEMO-${id}`, modelKod: `DM${id}`, colour: 'NAVY', colourCode: 'N01', durum: 'Order Placed', productMainDefinition: 'SWEAT', urunTipi: 'TOP', inStoreMonth: '2027-07', ...extra }); } };
      add(3, { pricing: { 'ALFA TEKSTIL': '4.10', BETA: '4.50' }, confirmedManufacturer: 'ALFA TEKSTIL' }); // onaylı
      add(2, { pricing: { BETA: '5.00' } }); // yalnız teklif — onaysız (Best Price referansı)
      add(1, {}); // teklifsiz — onaysız
      kolRows = kolNormalizeModelGroups(rows);
      Object.keys(kolColFilters).forEach(k => delete kolColFilters[k]);
      BLStorage.removeItem(KOL_QUICK_DIMS_KEY);
      kolPriceView = null; BLStorage.setItem(KOL_PRICE_VIEW_KEY, 'compact');
      saveKolRows(); renderKol();
    });
    await page.click('#kolQuickFiltersEdit');
    await page.waitForSelector('#_quickFilterFieldsMenu .tableFieldsGroup');
    report.collectionDrawer = await page.evaluate(() => {
      const menu = document.getElementById('_quickFilterFieldsMenu');
      return {
        heads: [...menu.querySelectorAll('.tableFieldsPresetHead')].map(el => el.textContent),
        groups: [...menu.querySelectorAll('.tableFieldsGroup')].map(el => `${el.dataset.label} ${el.querySelector('.tableFieldsItemCount').textContent}`),
        keys: [...menu.querySelectorAll('[data-qf-fields-key]')].map(el => el.dataset.qfFieldsKey),
        expanded: document.getElementById('kolQuickFiltersEdit').getAttribute('aria-expanded'),
      };
    });
    assert.deepEqual(report.collectionDrawer.heads, ['Hızlı filtre'], 'tek tik sütunu');
    for (const key of ['__confirmedName__', '__confirmation__', '__bestPrice__', '__confirmedPrice__', 'fob', 'inStoreMonth']) assert.ok(report.collectionDrawer.keys.includes(key), key);
    for (const key of ['__picture__', 'endeksmatik', '__lfl__']) assert.ok(!report.collectionDrawer.keys.includes(key), key);
    assert.equal(report.collectionDrawer.expanded, 'true');
    await shot('collection-drawer.png', { x: 760, y: 56, width: 680, height: 700 });
    // Arama: sütun adı eşleşince yalnız o sütun görünür.
    // TR arayüzde Conf. Manufacturer "Nihai Üretici" olarak yazar.
    await page.fill('[data-qf-fields-search]', 'nihai');
    const searchHits = await page.evaluate(() => [...document.querySelectorAll('#_quickFilterFieldsMenu .tableFieldsColumn')].filter(row => !row.hidden && row.offsetParent).map(row => row.dataset.tableFieldsCol));
    assert.deepEqual(searchHits, ['__confirmedName__']);
    await page.check('[data-qf-fields-key="__confirmedName__"]');
    await page.fill('[data-qf-fields-search]', '');
    await page.check('[data-qf-fields-key="__confirmation__"]');
    await page.uncheck('[data-qf-fields-key="urunTipi"]');
    report.collectionStrip = await page.evaluate(() => [...document.querySelectorAll('#kolQuickFilters .kpi[data-kolq-key]')].map(el => `${el.dataset.kolqKey}=${el.querySelector('.l').textContent}:${el.querySelector('.n').textContent}`));
    assert.ok(report.collectionStrip.includes('__confirmedName__=ALFA TEKSTIL:3'), JSON.stringify(report.collectionStrip));
    assert.ok(report.collectionStrip.includes('__confirmation__=Onaylı:3'), JSON.stringify(report.collectionStrip));
    assert.ok(report.collectionStrip.includes('__confirmation__=Onaysız:3'), JSON.stringify(report.collectionStrip));
    assert.ok(!report.collectionStrip.some(item => item.startsWith('urunTipi=')), 'tik kaldırılan başlık şeritten çıkar');
    await page.keyboard.press('Escape');
    assert.equal(await page.$('#_quickFilterFieldsMenu'), null, 'Escape çekmeceyi kapatır');
    // Hızlı filtre çipi: yalnız onaylılar.
    await page.evaluate(() => document.querySelector('#kolQuickFilters .kpi[data-kolq-key="__confirmation__"][data-kolq-val="confirmed"]').click());
    report.afterApprovedChip = await page.evaluate(() => filteredKol().length);
    assert.equal(report.afterApprovedChip, 3);
    await page.evaluate(() => { Object.keys(kolColFilters).forEach(k => delete kolColFilters[k]); renderKol(); });
    // Kompakt görünüm: Teklif & Onay hücresi filtrelenebilir.
    const compactBtn = '#kolTable th[data-kcol="__priceStrip__"] .kolCompactFilterBtn';
    await page.waitForSelector(compactBtn, { state: 'attached' });
    await page.evaluate(sel => document.querySelector(sel).scrollIntoView({ block: 'nearest', inline: 'center' }), compactBtn);
    await page.click(compactBtn);
    await page.waitForSelector('.kolCompactFilterPanel');
    report.compactPlacement = await page.evaluate(sel => { const p = document.querySelector('.kolCompactFilterPanel').getBoundingClientRect(), b = document.querySelector(sel).getBoundingClientRect(); return { panelLeft: Math.round(p.left), panelRight: Math.round(p.right), panelTop: Math.round(p.top), buttonLeft: Math.round(b.left), buttonBottom: Math.round(b.bottom), viewport: innerWidth }; }, compactBtn);
    assert.ok(report.compactPlacement.panelLeft >= 0 && report.compactPlacement.panelRight <= report.compactPlacement.viewport, JSON.stringify(report.compactPlacement));
    report.compactPanel = await page.evaluate(() => ({
      approval: [...document.querySelectorAll('.kolCompactFilterPanel [data-kol-approval]')].map(el => el.textContent),
      fields: [...document.querySelectorAll('.kolCompactFilterPanel [data-kol-compact-field]')].map(el => el.dataset.kolCompactField),
    }));
    assert.deepEqual(report.compactPanel.approval, ['Tümü', 'Yalnız onaylılar3', 'Yalnız onaysızlar3']);
    assert.ok(report.compactPanel.fields.includes('fob') && report.compactPanel.fields.includes('__confirmedName__'), JSON.stringify(report.compactPanel));
    await shot('compact-filter.png', await page.evaluate(() => { const r = document.querySelector('.kolCompactFilterPanel').getBoundingClientRect(); return { x: Math.max(0, r.x - 10), y: Math.max(0, r.y - 40), width: Math.min(500, r.width + 20), height: r.height + 50 }; }));
    await page.click('.kolCompactFilterPanel [data-kol-approval="notConfirmed"]');
    report.afterNotApproved = await page.evaluate(() => ({ rows: filteredKol().length, token: [...document.querySelectorAll('#kolActiveFilterContext .activeFilterToken, [data-filter-key="__confirmation__"]')].map(el => el.textContent.trim()), headerActive: document.querySelector('#kolTable th[data-kcol="__priceStrip__"]').classList.contains('columnFilterActive') }));
    assert.equal(report.afterNotApproved.rows, 3);
    assert.ok(report.afterNotApproved.token.some(text => /Fiyat onayı: Onaysız/.test(text)), JSON.stringify(report.afterNotApproved));
    assert.equal(report.afterNotApproved.headerActive, true);
    // Kompakt hücreden FOB alanının değer filtresi açılır.
    await page.evaluate(sel => document.querySelector(sel).click(), compactBtn);
    await page.click('.kolCompactFilterPanel [data-kol-compact-field="fob"]');
    await page.waitForSelector('.kolColFilterPanel .cfpList');
    report.fobPanel = await page.evaluate(() => ({ approval: !!document.querySelector('.kolColFilterPanel .kolApprovalFilter'), values: [...document.querySelectorAll('.kolColFilterPanel .cfpList input')].length }));
    assert.equal(report.fobPanel.approval, true);
    await page.mouse.click(5, 5);
    // Detay görünümü: Approved Mfr. Price başlık filtresi (onay + değerler).
    await page.evaluate(() => { Object.keys(kolColFilters).forEach(k => delete kolColFilters[k]); setKolPriceView('detail'); });
    const priceBtn = '#kolTable th[data-kcol="__confirmedPrice__"] .kolSyntheticFilterBtn';
    await page.waitForSelector(priceBtn, { state: 'attached' });
    await page.evaluate(sel => document.querySelector(sel).click(), priceBtn);
    await page.waitForSelector('.kolColFilterPanel .kolApprovalFilter');
    report.detailPricePanel = await page.evaluate(() => [...document.querySelectorAll('.kolColFilterPanel .cfpList label')].map(el => el.textContent.trim()));
    assert.ok(report.detailPricePanel.includes('$4,10') && report.detailPricePanel.includes('$5,00'), JSON.stringify(report.detailPricePanel));
    await shot('price-filter.png', await page.evaluate(() => { const r = document.querySelector('.kolColFilterPanel').getBoundingClientRect(); return { x: Math.max(0, r.x - 10), y: Math.max(0, r.y - 40), width: Math.min(520, r.width + 20), height: r.height + 50 }; }));
    await page.click('.kolColFilterPanel [data-kol-approval="confirmed"]');
    assert.equal(await page.evaluate(() => filteredKol().length), 3);
    await page.evaluate(() => { Object.keys(kolColFilters).forEach(k => delete kolColFilters[k]); BLStorage.removeItem(KOL_QUICK_DIMS_KEY); kolPriceView = null; BLStorage.setItem(KOL_PRICE_VIEW_KEY, 'compact'); renderKol(); });

    // ---------------- CP ve Siparişler ----------------
    for (const [tab, host, builtInKey, builtInLabel] of [['cp', 'cpKpi', 'Season', 'Season'], ['orders', 'ordersKpi', 'Active/Inactive', 'Sipariş Durumu']]) {
      await page.click(`button[data-tab="${tab}"]`);
      await page.waitForSelector(`#${host} [data-qfg-open]`, { timeout: 60000 });
      await page.click(`#${host} [data-qfg-open]`);
      await page.waitForSelector('#_quickFilterFieldsMenu .tableFieldsGroup');
      const drawer = await page.evaluate(key => {
        const menu = document.getElementById('_quickFilterFieldsMenu');
        const builtIn = menu.querySelector(`[data-qf-fields-key="${CSS.escape(key)}"]`);
        const free = [...menu.querySelectorAll('[data-qf-fields-key]')].find(input => !input.checked && !input.disabled);
        return { heads: [...menu.querySelectorAll('.tableFieldsPresetHead')].map(el => el.textContent), builtInChecked: builtIn?.checked, builtInLabel: builtIn?.closest('.tableFieldsColumn')?.dataset.label, free: free?.dataset.qfFieldsKey, freeLabel: free?.closest('.tableFieldsColumn')?.dataset.label, foot: menu.querySelector('.tableFieldsFootNote').textContent, groups: menu.querySelectorAll('.tableFieldsGroup').length };
      }, builtInKey);
      assert.deepEqual(drawer.heads, ['Hızlı filtre'], tab);
      assert.equal(drawer.builtInChecked, true, `${tab}: hazır başlık kendi sütununda işaretli`);
      assert.equal(drawer.builtInLabel, builtInLabel, `${tab}: hazır başlık şeritteki adıyla`);
      assert.ok(drawer.free, `${tab}: eklenebilir sütun var`);
      assert.match(drawer.foot, /Eklenen başlık: 0\/6/);
      if (tab === 'cp') await shot('cp-drawer.png', { x: 760, y: 56, width: 680, height: 700 });
      await page.evaluate(key => { const input = document.querySelector(`#_quickFilterFieldsMenu [data-qf-fields-key="${CSS.escape(key)}"]`); input.closest('.tableFieldsColumns').hidden = false; input.click(); }, drawer.free);
      await page.evaluate(key => { const input = document.querySelector(`#_quickFilterFieldsMenu [data-qf-fields-key="${CSS.escape(key)}"]`); input.closest('.tableFieldsColumns').hidden = false; input.click(); }, builtInKey);
      const strip = await page.evaluate(({ host, label }) => ({ labels: [...document.querySelectorAll(`#${host} .kpiGroupLabel`)].map(el => el.textContent.trim()), extra: document.querySelectorAll(`#${host} [data-qfg-col]`).length, foot: document.querySelector('#_quickFilterFieldsMenu .tableFieldsFootNote')?.textContent, config: window.BLQuickFilterGroups.config(host === 'cpKpi' ? 'cp' : 'orders') }), { host, label: drawer.freeLabel });
      assert.match(strip.foot, /Eklenen başlık: 1\/6/);
      assert.deepEqual(strip.config.extra, [drawer.free]);
      assert.equal(strip.config.hidden.length, 1, `${tab}: hazır başlık tiki gizler`);
      report[tab] = { drawer, strip };
      await page.click('#_quickFilterFieldsMenu [data-qf-fields-reset]');
      const after = await page.evaluate(host => window.BLQuickFilterGroups.config(host === 'cpKpi' ? 'cp' : 'orders'), host);
      assert.deepEqual(after, { hidden: [], extra: [] });
      await page.click('#_quickFilterFieldsMenu [data-qf-fields-close]');
    }
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify(report, null, 1));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
