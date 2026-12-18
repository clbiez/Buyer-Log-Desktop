'use strict';
// Gerçek Buyer Log (izole demo veri) içinde CP → Araçlar → BOM Kontrol penceresini
// açar ve yeni pencereyi uçtan uca doğrular: kumaş/baskı hariç kalem matrisi
// (klasman bazlı sapma), PLM görseli, kalem kuralı ekleme ve ihlaller, Modeller
// görünümü, işaret ve tercihlerin eski alanları koruyarak saklanması, EN metinler.
// Bütün model, kod ve görseller sentetiktir. Ekran görüntüsü yalnız doğrulama
// içindir: argüman olarak verilen klasöre yazılır (sürüm notu görseli üretmez).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');
const { createStore } = require('../server/lib/plm-bom-store');

const ATTACHMENT = 'https://mym-api.lcwaikiki.com/lcw/live/corenectum/service/api/Attachment/GetAttachment/';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#d9e4e4"/><rect x="20" y="30" width="80" height="60" fill="#0e6165"/><text x="60" y="68" font-size="18" text-anchor="middle" fill="#fff">DEMO</text></svg>';
const part = (type, code, name, main, group, category, image = '') => ({ componentType: type, componentCode: code, componentName: name, mainCategoryName: main, categoryGroupName: group, categoryName: category, quantity: 1, imageUrl: image ? ATTACHMENT + image : '' });
const klasmanOf = i => (i < 12 ? 'DEMO-TRIKO' : 'DEMO-SWEAT');
const licenseOf = i => (i % 4 === 0 ? 'DEMO-LIC-A' : i % 4 === 1 ? 'DEMO-LIC-B' : '');
const seasonOf = i => (i < 10 ? 'S7' : 'W7');
function demoBom(plmId, i) {
  const care = klasmanOf(i) === 'DEMO-TRIKO' ? (i === 2 ? 'CARE-OLD' : 'CARE-TR-1') : 'CARE-SW-1';
  const licensed = Boolean(licenseOf(i));
  const components = [
    part('Material', 'FAB-DEMO-01', 'Single Jersey', 'Fabric', 'Knit', 'Main Fabric'),
    part('Embellishment', 'PR-DEMO-' + (100 + i), 'Front Print', 'Embellishment', 'Artwork', 'Print'),
    part('Trim', care, 'Care Label', 'Trims', 'Label', 'Care Label', care.toLowerCase()),
    part('Trim', 'LBL-DEMO-26', 'Brand Woven Label', 'Trims', 'Label', 'Woven Label', 'lbl'),
  ];
  // Lisans askısı: lisanslı modellerde (biri eksik), lisanssız bir modelde yanlışlıkla var.
  if ((licensed && i !== 4) || i === 6) components.push(part('Trim', 'LIC-TAG', 'License Hangtag', 'Trims', 'Packaging', 'Hangtag', 'lic'));
  // Sezon etiketi: S7 modellerinde; bir W7 modelinde eski S7 etiketi kalmış.
  if (seasonOf(i) === 'S7' || i === 12) components.push(part('Trim', 'SZN-S7', 'Season Label', 'Trims', 'Label', 'Season Label'));
  return { plmId, styleId: String(900000 + i), fetchedAt: new Date().toISOString(), components: [], placements: [], fullComponents: components, fullComponentCount: components.length, fullCoverage: 'all-normalized' };
}

(async () => {
  const outDir = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'bl-bom-control-')));
  fs.mkdirSync(outDir, { recursive: true });
  const imageRequests = [];
  const app = await start({
    deviceScaleFactor: 1,
    beforeNavigate: page => page.route(ATTACHMENT + '**', route => { imageRequests.push(route.request().url()); return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG }); }),
  });
  try {
    const { page, root } = app;
    await page.evaluate(() => window.switchTab ? window.switchTab('cp') : document.querySelector('[data-tab="cp"]')?.click());
    await page.waitForFunction(() => typeof state !== 'undefined' && state.cp && state.cp.rows && state.cp.rows.length >= 16, null, { timeout: 60000 });
    const ids = await page.evaluate(({ count }) => {
      const out = [];
      const klasman = i => (i < 12 ? 'DEMO-TRIKO' : 'DEMO-SWEAT');
      const license = i => (i % 4 === 0 ? 'DEMO-LIC-A' : i % 4 === 1 ? 'DEMO-LIC-B' : '');
      const season = i => (i < 10 ? 'S7' : 'W7');
      state.cp.rows.slice(0, count).forEach((row, i) => {
        const id = String(700100 + i);
        Object.assign(row, { 'PLM ID': id, 'Model Name': 'DEMO MODEL ' + (i + 1), Category: klasman(i), License: license(i), Season: season(i) });
        out.push(id);
      });
      // Eski sürümün tercih alanları korunmalı.
      BLStorage.setItem('lcw.cp.bomControl.v1', JSON.stringify({ levels: ['Legacy'], slotLevel: 'group', marks: { 'group:trims>label': 'common' } }));
      return out;
    }, { count: 16 });
    createStore(path.join(root, 'data', 'plm-bom.json')).saveResults(ids.map(demoBom));
    await page.evaluate(ids => { state.cpSelected.clear(); state.cp.rows.forEach(row => { if (ids.includes(row['PLM ID'])) state.cpSelected.add(row._id); }); renderCP(); }, ids);
    await page.click('#cpToolsBtn');
    await page.click('#cpBomControlBtn');
    await page.locator('.bomcModal .bomcMatrix').waitFor({ timeout: 30000 });

    // 1) Klasman sütunları; kumaş ve baskı yok; sapma TRIKO içinde.
    const heads = await page.locator('.bomcMatrix thead th').allInnerTexts();
    assert.ok(heads.some(text => /DEMO-TRIKO/.test(text)) && heads.some(text => /DEMO-SWEAT/.test(text)), heads.join('|'));
    const matrixText = await page.locator('.bomcMatrix').innerText();
    assert.doesNotMatch(matrixText, /FAB-DEMO|PR-DEMO/);
    const oldRow = page.locator('.bomcItemRow', { hasText: 'CARE-OLD' });
    assert.match(await oldRow.innerText(), /farklı/);
    assert.match(await page.locator('.bomcItemRow', { hasText: 'CARE-TR-1' }).innerText(), /1 eksik/);
    // SWEAT'in kendi etiketi orada tutarlı; TRIKO sütununda yok.
    assert.match(await page.locator('.bomcItemRow', { hasText: 'CARE-SW-1' }).innerText(), /4\/4/);

    // 2) PLM görseli yüklenir (sentetik ek adresi).
    await page.waitForFunction(() => [...document.querySelectorAll('.bomcMatrix img.bomcThumb')].some(img => img.complete && img.naturalWidth > 0), null, { timeout: 15000 });
    assert.ok(imageRequests.length > 0);

    // 3) Farklı hücre → ayrıntıda sapan model. Seçim tabloyu yeniden çizmez,
    //    yalnız seçili satır ve hücre işaretlenir.
    await page.evaluate(() => { document.querySelector('.bomcMatrix').dataset.acceptanceKeep = '1'; });
    await oldRow.locator('.bomcCell').first().click();
    assert.equal(await page.locator('.bomcMatrix[data-acceptance-keep="1"]').count(), 1);
    assert.equal(await page.locator('.bomcMatrix .bomcCell.is-on[aria-pressed="true"]').count(), 1);
    assert.equal(await page.locator('.bomcMatrix tr.is-on').count(), 1);
    assert.match(await page.locator('.bomcMatrix tr.is-on').innerText(), /CARE-OLD/);
    const detail = page.locator('[data-bomc-detail]');
    assert.match(await detail.innerText(), /DEMO MODEL 3/);
    assert.match(await detail.innerText(), /CARE-TR-1/);
    await page.waitForFunction(() => document.querySelector('[data-bomc-detail] img.bomcHero')?.naturalWidth > 0, null, { timeout: 15000 });
    await page.locator('.bomcModal').screenshot({ path: path.join(outDir, 'bom-control-items.png') });

    // 4) Kural: lisans askısı yalnız lisanslı ürünlerde (Lisans: (Boş) hariç hepsinde).
    await page.locator('.bomcItemRow', { hasText: 'LIC-TAG' }).locator('.bomcItemBtn').click();
    assert.equal(await page.locator('.bomcMatrix .bomcCell.is-on').count(), 0);
    assert.match(await page.locator('.bomcMatrix tr.is-on').innerText(), /LIC-TAG/);
    await page.locator('[data-bomc-detail] [data-rule-new]').click();
    await page.locator('[data-rule-field]').selectOption('license');
    await page.locator('[data-rule-values] .cpaCheck', { hasText: '(Boş)' }).locator('input').check();
    await page.locator('input[name="bomcRuleType"][value="except"]').check();
    assert.match(await page.locator('[data-rule-preview]').innerText(), /2 ihlal/);
    await page.locator('[data-rule-form] button[type="submit"]').click();
    await page.locator('[data-bomc-detail]', { hasText: 'İhlal eden modeller (2)' }).waitFor();
    const violators = await page.locator('[data-bomc-detail] .bomcModelChip').allInnerTexts();
    assert.deepEqual(violators.map(text => text.split('\n')[0]).sort(), ['DEMO MODEL 5', 'DEMO MODEL 7']);

    // 5) Kural: S7 sezon etiketi W7'de olmamalı (kapsamda olmayan değer elle eklenebilir).
    await page.click('[data-view="rules"]');
    await page.locator('[data-bomc-main] [data-rule-new]').click();
    await page.locator('[data-rule-code]').fill('SZN-S7');
    await page.locator('[data-rule-field]').selectOption('season');
    await page.locator('[data-rule-extra]').fill('W8');
    await page.locator('[data-add-value]').click();
    await page.locator('[data-rule-values] .cpaCheck', { hasText: 'W7' }).locator('input').check();
    await page.locator('input[name="bomcRuleType"][value="forbid"]').check();
    await page.locator('[data-rule-form] button[type="submit"]').click();
    await page.locator('[data-bomc-detail]', { hasText: 'İhlal eden modeller (1)' }).waitFor();
    assert.match(await page.locator('[data-bomc-detail]').innerText(), /DEMO MODEL 13/);
    assert.equal(await page.locator('.bomcRuleRow').count(), 2);
    assert.match(await page.locator('[data-kpi="rules"]').innerText(), /3/);
    await page.locator('.bomcModal').screenshot({ path: path.join(outDir, 'bom-control-rules.png') });

    // 6) Modeller: yalnız sorunlular; nedenleriyle.
    await page.click('[data-kpi="models-issues"]');
    const modelText = await page.locator('.bomcModels').innerText();
    for (const name of ['DEMO MODEL 3', 'DEMO MODEL 5', 'DEMO MODEL 7', 'DEMO MODEL 13']) assert.match(modelText, new RegExp(name));
    assert.match(modelText, /Kural: LIC-TAG olmalı/);
    await page.locator('.bomcModelRow', { hasText: 'DEMO MODEL 3' }).locator('.bomcItemBtn').click();
    assert.match(await page.locator('[data-bomc-detail]').innerText(), /CARE-OLD/);
    assert.equal(await page.locator('.bomcModelRow.is-on').count(), 1);
    assert.match(await page.locator('.bomcModelRow.is-on').innerText(), /DEMO MODEL 3/);
    await page.locator('.bomcModal').screenshot({ path: path.join(outDir, 'bom-control-models.png') });

    // 7) İşaret: Care Label yeri "Ortak olmalı" → kırmızı; tercih eski alanları korur.
    await page.click('[data-view="items"]');
    await page.locator('[data-only-issues]').uncheck();
    await page.locator('.bomcItemRow', { hasText: 'CARE-OLD' }).locator('.bomcItemBtn').click();
    await page.locator('[data-bomc-detail] [data-mark-value="common"]').click();
    assert.ok(await page.locator('.bomcItemRow', { hasText: 'CARE-OLD' }).locator('.bomcCell.tone-bad').count() > 0);
    const stored = await page.evaluate(() => JSON.parse(BLStorage.getItem('lcw.cp.bomControl.v1') || '{}'));
    assert.deepEqual(stored.levels, ['Legacy']);
    assert.equal(stored.slotLevel, 'group');
    assert.equal(stored.marks['group:trims>label'], 'common');
    assert.equal(stored.marks['category:trims>label>care label'], 'common');
    assert.equal(stored.groupBy, 'category');
    assert.deepEqual(stored.rules.map(rule => [rule.code, rule.field, rule.type, rule.values]), [['LIC-TAG', 'license', 'except', ['']], ['SZN-S7', 'season', 'forbid', ['W8', 'W7']]]);

    // 8) Gruplama değişimi: Lisans sütunları.
    await page.locator('[data-group-by]').selectOption('license');
    const licenseHeads = await page.locator('.bomcMatrix thead th').allInnerTexts();
    assert.ok(licenseHeads.some(text => /DEMO-LIC-A/.test(text)) && licenseHeads.some(text => /\(Boş\)/i.test(text)), licenseHeads.join('|'));

    // 9) Yeniden açılış hatırlar; EN metinler.
    await page.locator('.bomcModal [data-bomc-close]').first().click();
    await page.evaluate(() => applyLanguage('en'));
    await page.click('#cpToolsBtn');
    await page.click('#cpBomControlBtn');
    await page.locator('.bomcModal .bomcMatrix').waitFor({ timeout: 30000 });
    assert.equal(await page.locator('[data-group-by]').inputValue(), 'license');
    const header = await page.locator('.bomcModal').innerText();
    for (const text of ['BOM Check', 'Items', 'Styles', 'Rules (2)', 'Items with issues', 'Rule violations', 'excluding fabric and print/embroidery', 'Group by', '1 rule violation', '2 rule violations']) assert.ok(header.toLowerCase().includes(text.toLowerCase()), text);
    assert.doesNotMatch(header, /kalem|grupla|satır|kapat\b/i);
    await page.locator('.bomcModal').screenshot({ path: path.join(outDir, 'bom-control-en.png') });
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ outDir, models: ids.length, imageRequests: imageRequests.length, uniqueImages: new Set(imageRequests).size }));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
