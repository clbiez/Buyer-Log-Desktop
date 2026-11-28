'use strict';
// Gerçek Buyer Log (anonim demo veri): kumaş kartında Ayrıntılar ↔ özet parçaları
// tek değer; kaydedilen çeviri diğer kartlara önizlemeyle uygulanır; yarn'sız eski
// özet artık boş gelmez. `--shot=learn|card` ile sürüm notu görüntüsü alınır.
const path = require('node:path'), assert = require('node:assert/strict');
const { start } = require('./lib/client-performance-app');
const RAW_A = '900577-Örme,İki İplik,220 gsm,%60 Pamuk, %40 Poliester,Reaktif, Dispers,Enzim,30,24'; // i18n-ignore
const RAW_B = '900992-Örme,İki İplik,26/1 Compact Karde Poliester Pamuk,20/1 Pamuk,240 gsm,%60 Pamuk, %40 Poliester,Silikon,Enzim'; // i18n-ignore
(async () => {
  const shot = (process.argv.find(a => a.startsWith('--shot=')) || '').slice(7);
  const app = await start({ initScript: l => { try { localStorage.setItem('bl.user.moderator.lcw.lang.v1', l); } catch (_) {} }, initArg: 'en', deviceScaleFactor: 2 });
  try {
    const { page } = app;
    await page.click('button[data-tab="koleksiyon"]');
    await page.waitForFunction(() => typeof renderKol === 'function' && document.querySelector('#view-koleksiyon')?.offsetParent, null, { timeout: 60000 });
    await page.waitForFunction(() => kolWorkspaceCanEdit && kolIsOwnWorkspace(), null, { timeout: 60000 });
    await page.evaluate(async ({ RAW_A, RAW_B }) => {
      kolRows = kolNormalizeModelGroups([
        { id: 1, plmId: 'DEMO-577', modelKod: 'DM577', colour: 'ECRU', colourCode: 'E01', fabric: RAW_A, inStoreMonth: '2026-10', durum: 'Order Placed', quantity: '800' },
        { id: 2, plmId: 'DEMO-992', modelKod: 'DM992', colour: 'NAVY', colourCode: 'N01', fabric: RAW_B, inStoreMonth: '2026-10', durum: 'Order Placed', quantity: '600' }]);
      saveKolRows();
      // An older AI card whose summary has no yarn piece (previously opened with empty pieces).
      await kolFabricCardsSave([{ code: '900992', summary: 'İki İplik Şardonsuz · 240 gsm · 60% Pamuk 40% Polyester', summaryEn: 'Two Thread Terry · 240 gsm · 60% Cotton 40% Poliester', summarySource: 'ai', raw: RAW_B.slice(0), details: { category: 'Örme', type: 'İki İplik', weight: '240 gsm', composition: '60% Pamuk 40% Polyester', finish: 'Silikon, Enzim' } }], { onlyMissing: true });
      renderKol();
    }, { RAW_A, RAW_B });
    const modal = '#_kolFabricCardModal';
    const type = async (sel, value) => { await page.fill(sel, value); await page.dispatchEvent(sel, 'input'); };
    const read = () => page.evaluate(m => { const b = document.querySelector(m); return {
      tr: [0, 1, 2, 3].map(i => b.querySelector(`[data-part="tr:${i}"]`).value), en: [0, 1, 2, 3].map(i => b.querySelector(`[data-part="en:${i}"]`).value),
      details: Object.fromEntries(['type', 'yarn', 'weight', 'composition'].map(k => [k, b.querySelector(`[data-fabric-detail="${k}"]`).value])) }; }, modal);

    // 1) Older card: the 3-piece summary is split by slot, nothing is empty.
    await page.dblclick('#kolTable td.kolFabricTd[data-fabric-id="2"]');
    await page.waitForSelector(modal + ' [data-part="tr:0"]');
    let s = await read();
    assert.deepEqual(s.tr, ['İki İplik Şardonsuz', '', '240 gsm', '60% Pamuk 40% Polyester']);
    assert.deepEqual(s.en, ['Two Thread Terry', '', '240 gsm', '60% Cotton 40% Poliester']);
    assert.equal(await page.$eval(modal + ' [data-segment-warning]', el => el.hidden), true);
    assert.equal(s.details.type, 'Two Thread Terry', 'detail shows the summary piece in the UI language');
    await page.click(modal + ' [data-fabric="cancel"]');
    await page.waitForSelector(modal, { state: 'detached' });

    // 2) New card: Details and summary are one value in both directions.
    await page.dblclick('#kolTable td.kolFabricTd[data-fabric-id="1"]');
    await page.waitForSelector(modal + ' [data-part="tr:0"]');
    await type(modal + ' [data-fabric-detail="weight"]', '220');
    await page.click(modal + ' [data-fabric-detail="category"]'); await page.waitForTimeout(100);
    await type(modal + ' [data-part="en:1"]', '30/24');
    await type(modal + ' [data-fabric-detail="composition"]', '60% Cotton 40% Poliester');
    await type(modal + ' [data-fabric-detail="type"]', 'Two Thread Terry Unbrushed');
    await page.click(modal + ' [data-segment-action="edit:0"]');
    await type(modal + ' [data-part="tr:0"]', 'İki İplik Şardonsuz');
    await page.click(modal + ' [data-fabric-detail="category"]'); await page.waitForTimeout(300);
    s = await read();
    assert.deepEqual(s.en, ['Two Thread Terry Unbrushed', '30/24', '220 gsm', '60% Cotton 40% Poliester']);
    assert.deepEqual(s.tr, ['İki İplik Şardonsuz', '30/24', '220 gsm', '60% Pamuk 40% Polyester']);
    assert.deepEqual(s.details, { type: 'Two Thread Terry Unbrushed', yarn: '30/24', weight: '220 gsm', composition: '60% Cotton 40% Poliester' });
    await page.click(modal + ' [data-fabric="save"]');
    await page.waitForSelector(modal, { state: 'detached', timeout: 15000 });
    const savedA = await page.evaluate(() => kolFabricCards.get('900577'));
    assert.equal(savedA.details.type, 'İki İplik Şardonsuz', 'detail stored in the canonical Turkish piece');
    assert.equal(savedA.details.yarn, '30/24');

    // 3) Learned translation is offered for the other card, applied only after approval.
    const learn = '#_kolFabricLearnModal';
    await page.waitForSelector(learn + ' [data-learn="apply"]', { timeout: 5000 });
    const offer = await page.$eval(learn, el => el.textContent.replace(/\s+/g, ' '));
    assert.match(offer, /900992/); assert.match(offer, /Two Thread Terry Unbrushed/);
    if (shot === 'learn') await capture(page, learn + ' [role="dialog"]', 'fabric-card-learned-translations.png');
    await page.click(learn + ' [data-learn="apply"]');
    await page.waitForSelector(learn, { state: 'detached', timeout: 15000 });
    const savedB = await page.evaluate(() => kolFabricCards.get('900992'));
    assert.deepEqual(savedB.summarySegments.en, ['Two Thread Terry Unbrushed', '', '240 gsm', '60% Cotton 40% Poliester']);
    assert.equal(savedB.raw.startsWith('900992-'), true, 'PLM text unchanged');

    // 4) A brand-new card for the same fabric family starts from the learned translation.
    const learned = await page.evaluate(() => { const ui = document.createElement('div'); document.body.appendChild(ui);
      const ed = BLFabricSegmentUI.mount(ui, { card: { summary: 'İki İplik Şardonsuz · 260 gsm · 70% Pamuk 30% Polyester', summarySource: 'rule' }, sourceLanguage: 'en', uiLanguage: 'en', memory: kolFabricTranslationMemory(), adoptLearned: true });
      const v = ed.values(); ed.dispose(); ui.remove(); return v; });
    assert.deepEqual(learned.en, ['Two Thread Terry Unbrushed', '', '260 gsm', '70% Cotton 30% Poliester']);
    if (shot === 'card') {
      await page.dblclick('#kolTable td.kolFabricTd[data-fabric-id="2"]');
      await page.waitForSelector(modal + ' [data-part="tr:0"]');
      await capture(page, modal + ' [role="dialog"]', 'fabric-card-learned-translations.png');
    }
    assert.deepEqual(app.errors, []);
    console.log(JSON.stringify({ savedA: savedA.summarySegments, savedB: savedB.summarySegments, learned }, null, 1));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
async function capture(page, selector, name) {
  const box = await page.$eval(selector, el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
  const pad = 16, file = path.join(__dirname, '../public/release-notes/next-assets', name);
  await page.screenshot({ path: file, clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: Math.min(box.height, 620) + pad * 2 } });
  console.log('screenshot', file);
}
