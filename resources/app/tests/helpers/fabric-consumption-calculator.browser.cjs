// Gerçek Buyer Log arayüzünde sarfiyat aracı; yalnız sentetik ölçü/kumaş verisi, dış istek yok.
// Çalıştırma: node tests/helpers/fabric-consumption-calculator.browser.cjs
// (PLAYWRIGHT_MODULE ve CHROMIUM_PATH isteğe bağlı; sonuçta "fabric consumption UI ok" yazar.)
'use strict';
const assert = require('node:assert/strict'), path = require('node:path'), os = require('node:os'), fs = require('node:fs');
const APP = path.resolve(__dirname, '../..');
const express = require(path.join(APP, 'node_modules/express')), XLSX = require(path.join(APP, 'node_modules/xlsx'));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const LABELS = ['7-8Y', '8-9Y', '9-10Y', '10-11Y', '11-12Y', '12-13Y', '13-14Y', '14-15Y'];
const BASE = { W170: [40, 2], L04: [50, 3], A476: [6, 0], S65: [44, 3], S87: [16, 0.5], S22: [9, 0.5], S26: [6, 0], C13: [17, 0.5], C11: [7, 0.25], C12: [2, 0], W01: [34, 1], S01: [18, 1], H01: [24, 1], H02: [33, 1], P81: [16, 1], P80: [20, 1], C22: [2, 0] };
const value = (code, i) => +(BASE[code][0] + BASE[code][1] * (i - 2)).toFixed(2);
const chart = { baseSize: '9-10Y', sizes: LABELS, poms: Object.keys(BASE).map((code, n) => ({ key: `k${n}`, code, name: `Demo ${code}`, values: Object.fromEntries(LABELS.map((label, i) => [label, value(code, i)])) })) };
// Reglan kısa kol (S95) ve eski "YAS" beden adları: kol sıfır sayılmaz, hesap durur.
const YAS = ['8/9 YAS', '9/10 YAS', '10/11 YAS', '11/12 YAS', '12/13 YAS', '13/14 YAS']; // i18n-ignore: sentetik PLM beden adı
const RAGLAN = { ...BASE, S95: [30, 1] };
delete RAGLAN.S65;
const raglanChart = { baseSize: '9/10 YAS', sizes: YAS, poms: Object.keys(RAGLAN).map((code, n) => ({ key: `r${n}`, code, name: code === 'S95' ? 'ARM LENGTH-SHORT SLEEVE-RAGLANE' : `Demo ${code}`, values: Object.fromEntries(YAS.map((label, i) => [label, +(RAGLAN[code][0] + RAGLAN[code][1] * (i - 1)).toFixed(2)])) })) };
const fabric = (role, categoryName, gsm, extra = {}) => ({ materialId: String(gsm), componentCode: `F${gsm}`, name: `Demo ${categoryName}`, categoryName, gsm, widthM: null, role, isMain: role === 'main', usage: role === 'main' ? 'Ana' : 'Yaka', construction: 'knit', typeName: 'Knit', ...extra }); // i18n-ignore: sentetik PLM verisi
const PLM = {
  777001: { styleId: '55', chart, fabrics: [fabric('main', 'Süprem', 180), fabric('rib', 'Ribana', 280)] }, // i18n-ignore: sentetik PLM verisi
  888001: { styleId: '56', chart, fabrics: [fabric('main', 'İnterlok', 220)] }, // i18n-ignore: sentetik PLM verisi
  // Takım kodu: ölçü ve BOM parçalarda; ikinci parçanın model ölçüsü yok (blok kalıp yedeği).
  999000: { styleId: '90', kind: 'set', styleName: 'DEMO SET', children: [{ plmId: '999001', styleId: '91', styleName: 'DEMO SET TOP' }, { plmId: '999002', styleId: '92', styleName: 'DEMO SET TOP 2' }] },
  999001: { styleId: '91', styleName: 'DEMO SET TOP', chart, fabrics: [fabric('main', 'Süprem', 180), fabric('rib', 'Ribana', 280, { widthM: 1.25 }), fabric('other', 'Tulle', 40, { construction: '', typeName: 'Lace', usage: 'Etek' })] }, // i18n-ignore: sentetik PLM verisi
  999002: { styleId: '92', styleName: 'DEMO SET TOP 2', chart: null, fabrics: [fabric('main', 'Süprem', 180)] }, // i18n-ignore: sentetik PLM verisi
  666001: { styleId: '66', styleName: 'DEMO RAGLAN', chart: raglanChart, fabrics: [fabric('main', 'Süprem', 150)] }, // i18n-ignore: sentetik PLM verisi
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-fcc-'));
const xlsxPath = path.join(tmp, 'measurement-777001.xlsx');
const aoa = [['PLM Code', '777001'], ['Style Name', 'DEMO TEE'], ['Base Size', '9-10Y'], [], ['Sequence', 'POM Code', 'POM Name', 'Tol +', 'Tol -', ...LABELS]];
Object.keys(BASE).forEach((code, n) => aoa.push([n + 1, code, `Demo ${code}`, 1, 1, ...LABELS.map((_, i) => value(code, i))]));
const book = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(aoa), 'Measurement');
XLSX.writeFile(book, xlsxPath);

const app = express();
const plmCalls = [], blockCalls = [], styleIds = {};
app.post('/api/fabric-consumption/plm-inputs', express.json(), (req, res) => {
  plmCalls.push(req.body.plmId);
  styleIds[req.body.plmId] = req.body.styleId || '';
  const item = PLM[req.body.plmId];
  if (!item) return res.status(404).json({ code: 'PLM_NOT_FOUND', error: 'not found' });
  if (item.kind === 'set') return res.json({ kind: 'set', plmId: req.body.plmId, styleId: item.styleId, styleName: item.styleName, children: item.children, fetchedAt: '2026-12-17T10:00:00Z' });
  res.json({ kind: 'piece', plmId: req.body.plmId, styleId: item.styleId, styleName: item.styleName || '', chart: item.chart, fabrics: item.fabrics, fetchedAt: '2026-12-17T10:00:00Z' });
});
app.post('/api/fabric-consumption/block-chart', express.json(), (req, res) => {
  blockCalls.push(`${req.body.plmId}:${req.body.styleId}`);
  res.json({ plmId: req.body.plmId, styleId: req.body.styleId, block: { id: '4400', name: 'DEMO BLOCK' }, chart });
});
app.use(express.static(path.join(APP, 'public')));
app.use('/api', (_req, res) => res.json({ ok: true, rows: [], rules: [], items: [], revision: 0, answers: {}, templates: [], tombstones: {} }));

(async () => {
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => (['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort()));
    await page.addInitScript(() => { window.BL_USER_CONTEXT = { id: 'demo', displayName: 'Demo Buyer', role: 'moderator', systemRole: 'moderator', permissions: {}, accessAreas: { cp: true, orders: true, overview: true, source: true, koleksiyon: true } }; });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.getByRole('button', { name: "Buyer Log'a devam et" }).click({ timeout: 60000 });
    await page.waitForFunction(() => !blOverlayOpen());
    assert.deepEqual(await page.evaluate(() => [!!window.BLFabricConsumptionEngine, !!window.BLFabricConsumptionCalculator]), [false, false], 'lazy: nothing loads before use');

    // Koleksiyon seçiminden açılış: seçili her model kendi penceresinde, PLM'den otomatik.
    await page.evaluate(() => {
      state.currentUser = window.BL_USER_CONTEXT;
      kolRows = [{ id: 1, modelKod: 'DEMO-1', plmId: '777001', modelName: 'DEMO TEE', _collectionOwnerId: 'demo' }, { id: 2, modelKod: 'DEMO-2', plmId: '404404', modelName: 'DEMO MISSING', _collectionOwnerId: 'demo' }];
      kolWorkspaceOwnerId = 'demo'; kolWorkspaceMode = 'single'; switchTab('koleksiyon'); kolSelected.add(1); kolSelected.add(2);
    });
    await page.locator('#kolToolsBtn').click();
    await page.locator('#kolToolsMenu [data-fabric-consumption]').click();
    const [a, b] = [page.locator('.fccCalc').nth(0), page.locator('.fccCalc').nth(1)];
    await page.waitForFunction(() => document.querySelectorAll('.fccCalc .fccStatus[data-kind="ok"], .fccCalc .fccStatus[data-kind="error"]').length === 2);
    const boxes = await page.locator('.fccCalc').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).map(r => [r.left, r.right]));
    assert.ok(boxes[1][1] <= boxes[0][0], 'two windows open side by side when they fit');
    assert.match(await a.locator('.fccStatus').innerText(), /PLM’den alındı · 17 ölçü, 8 beden/);
    assert.match(await b.locator('.fccStatus').innerText(), /bulunamadı/);
    assert.match(await a.innerText(), /302 g\/adet/);
    assert.equal(await a.locator('.fccGrip').innerText(), 'DEMO-1');

    // Başka PLM ID yüklenince eski model adı ve eski modelin PLM kumaşı taşınmaz.
    await b.locator('input').first().fill('888001');
    assert.equal(await b.locator('.fccGrip').innerText(), 'DEMO-2', 'typing alone does not relabel the result');
    await b.locator('button', { hasText: 'PLM’den al' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.fccCalc')[1].querySelector('.fccGrip').textContent === 'PLM 888001');
    const rib = b.locator('label', { hasText: 'Ribana ayrı kumaş' }).locator('input');
    assert.equal(await rib.isChecked(), false);
    await rib.check();
    assert.doesNotMatch((await b.locator('.fccSection', { hasText: 'Kumaşlar' }).innerText()).replace(/\s+/g, ' '), /280/, 'no rib GSM carried over from another model');

    // Excel yedeği: başka modelin dosyası reddedilir; aynı modelinki kabul edilir.
    await b.locator('input[type=file]').setInputFiles(xlsxPath);
    await page.waitForFunction(() => /başka bir modele ait/.test(document.querySelectorAll('.fccCalc')[1].querySelector('.fccStatus').textContent));
    await a.locator('input[type=file]').setInputFiles(xlsxPath);
    await page.waitForFunction(() => /Excel’den alındı/.test(document.querySelector('.fccCalc .fccStatus').textContent));

    // Kıyas: işaretli hesap yokken açık hesapların tümü.
    await page.locator('.fccDock button', { hasText: 'Kıyasla (0)' }).click();
    const compareText = await page.locator('.fccCompare').innerText();
    assert.match(compareText, /DEMO-1/);
    assert.match(compareText, /PLM 888001/);
    assert.doesNotMatch(compareText, /DEMO-2/);

    // Takım kodu: pencere ilk parçayı açar, diğer parça yeni pencerede; kıyasta takım toplamı.
    await page.locator('.fccDock button', { hasText: 'Yeni hesap' }).click();
    const c = page.locator('.fccCalc:not(.fccCompare)').nth(2);
    await c.locator('input').first().fill('999000');
    await c.locator('button', { hasText: 'PLM’den al' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.fccCalc:not(.fccCompare)').length === 4);
    const d = page.locator('.fccCalc:not(.fccCompare)').nth(3);
    await page.waitForFunction(() => /PLM’den alındı/.test(document.querySelectorAll('.fccCalc:not(.fccCompare)')[2].querySelector('.fccStatus').textContent));
    await page.waitForFunction(() => /blok kalıp ölçüsü kullanılıyor/.test(document.querySelectorAll('.fccCalc:not(.fccCompare)')[3].querySelector('.fccStatus').textContent));
    assert.equal(await c.locator('.fccGrip').innerText(), 'DEMO SET TOP');
    assert.equal(await d.locator('.fccGrip').innerText(), 'DEMO SET TOP 2');
    assert.deepEqual([styleIds['999001'], styleIds['999002']], ['91', '92'], 'pieces are asked with the verified styleId from the set answer');
    assert.match((await d.innerText()).replace(/\s+/g, ' '), /blok kalıp ölçüsü kullanıldı \(DEMO BLOCK\).*±%15/);
    assert.match((await c.locator('.fccSection', { hasText: 'Kumaşlar' }).innerText()).replace(/\s+/g, ' '), /türü tanınmayan kumaş.*Demo Tulle \(Lace\)/);
    assert.equal(await c.locator('.fccLines tbody tr').nth(1).locator('input').nth(1).inputValue(), '1,25', 'rib width from the PLM fabric library');
    const setText = (await page.locator('.fccCompare').innerText()).replace(/\s+/g, ' ');
    assert.match(setText, /Takım toplamı · DEMO SET/);
    assert.match(setText, /2\/2 parça/);
    const totals = await page.evaluate(() => {
      const table = document.querySelector('.fccCompare table');
      const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent);
      const row = [...table.querySelectorAll('tbody tr')].find(tr => tr.querySelector('th').textContent === 'Toplam g/adet');
      const cells = [...row.querySelectorAll('td')].map(td => Number(td.textContent.replace(/\./g, '').replace(',', '.')));
      return { heads, cells };
    });
    const sigma = totals.heads.indexOf('Σ') - 1;
    assert.ok(sigma >= 0, 'the set total column is shown');
    assert.equal(totals.cells[sigma], totals.cells[2] + totals.cells[3], 'set total = sum of its pieces');
    assert.deepEqual(blockCalls, ['999002:92'], 'the block is asked only for the piece without a chart');

    // Dil değişimi durum satırını ve kıyası etkin dilde yeniden yazar.
    await page.evaluate(() => applyLanguage('en'));
    await page.waitForFunction(() => /Taken from Excel/.test(document.querySelector('.fccCalc .fccStatus').textContent));
    assert.match(await b.locator('.fccStatus').innerText(), /belongs to another model/);
    assert.match(await page.locator('.fccCompare').innerText(), /Consumption comparison/);
    assert.match(await page.locator('.fccCompare').innerText(), /Set total · DEMO SET/);
    assert.match(await d.locator('.fccStatus').innerText(), /using the block pattern measurements/);

    // Esc pencere içindeki herhangi bir tıklamadan sonra küçültür; şeritten geri gelir.
    await a.locator('.fccTag').click();
    await page.keyboard.press('Escape');
    assert.equal(await a.isHidden(), true);
    await page.locator('.fccDock .fccChip').first().click();
    assert.equal(await a.isVisible(), true);

    assert.deepEqual(plmCalls.slice(0, 4), ['777001', '404404', '888001', '999000']);
    assert.deepEqual(plmCalls.slice(4).sort(), ['999001', '999002']);

    // Desteklenmeyen kol boyu: kolsuz sonuç yerine ölçü adıyla açık uyarı; eski "YAS" bedenleri okunur.
    // Bu noktada arayüz İngilizcedir: EN metni de burada denetlenir.
    const r = b;
    await r.locator('input').first().fill('666001');
    await r.locator('button', { hasText: 'Get from PLM' }).click();
    await page.waitForFunction(() => /Taken from PLM/.test(document.querySelectorAll('.fccCalc:not(.fccCompare)')[1].querySelector('.fccStatus').textContent));
    assert.match(await r.locator('.fccStatus').innerText(), /17 measurements, 6 sizes/);
    const raglanText = await r.innerText();
    assert.match(raglanText, /This sleeve-length measurement is not supported yet: S95\. The sleeve is not counted as zero, so no result is shown\./);
    assert.doesNotMatch(raglanText, /g\/garment/, 'no number is shown for an unsupported sleeve');
    assert.match(raglanText, /9y-10y/, 'YAS sizes are read as kids size codes');
    assert.doesNotMatch(raglanText, /\bYAS\b/);
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(key => /fabric|sarfiyat|fcc/i.test(key))), [], 'nothing is persisted');
    assert.deepEqual(errors, []);
    console.log('fabric consumption UI ok');
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
