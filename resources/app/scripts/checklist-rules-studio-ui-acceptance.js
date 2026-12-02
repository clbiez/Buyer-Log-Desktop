'use strict';
// Real Buyer Log runtime acceptance on isolated, generated demo data only.
// Requires Playwright + Chromium. No TEST/STABLE workflow or remote publication.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { chromium } = require('playwright');
const app = path.resolve(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-studio-ui-'));
const captureRoot = process.env.BUYER_LOG_STUDIO_CAPTURE_ROOT || root;
const port = Number(process.env.BUYER_LOG_STUDIO_TEST_PORT || 6478);
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, BUYER_LOG_DATA_ROOT: path.join(root, 'app'), BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'server'), BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'), BUYER_LOG_TEMP_ROOT: path.join(root, 'temp'), BUYER_LOG_AUTH_DATA_ROOT: path.join(root, 'server'), BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json') };
for (const folder of ['app', 'server', 'local', 'temp']) fs.mkdirSync(path.join(root, folder));
fs.mkdirSync(captureRoot, { recursive: true });
const generated = spawnSync(process.execPath, ['scripts/generate-demo-data.js', path.join(root, 'source'), '--rows', '40'], { cwd: app, encoding: 'utf8' });
assert.equal(generated.status, 0, generated.stderr);
fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, sourceFolder: path.join(root, 'source') }));
const log = fs.openSync(path.join(root, 'server.log'), 'a');
const server = spawn(process.execPath, ['server/server.js'], { cwd: app, env, stdio: ['ignore', log, log] });
let browser;
(async () => {
  for (let i = 0; i < 160; i++) {
    try { if ((await fetch(base + '/api/health')).status < 500) break; } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  console.log('Demo server ready');
  const login = await fetch(base + '/api/user-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: 'moderator', password: 'studio-demo-2026', newPassword: 'studio-demo-2026' }) });
  assert.equal(login.status, 200, await login.text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const refresh = await fetch(base + '/api/refresh', { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.ok(refresh.ok, `Demo refresh: ${refresh.status}`);
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  const separator = cookie.indexOf('=');
  await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), domain: '127.0.0.1', path: '/', httpOnly: true }]);
  await context.addInitScript(() => { localStorage.setItem('bl.releaseNotes.lastSeenStable.v1', '99.0.0'); });
  console.log('Demo login and refresh accepted');
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.BLPerf && typeof window.switchTab === 'function', null, { timeout: 60000 });
  await page.getByText(/Buyer Log'a devam et|Continue to Buyer Log/).click({ timeout: 60000 });
  await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 60000 });
  await page.evaluate(async () => { document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()); await BLPerf.ensureFeature('cpAssistant'); });
  console.log('App booted');
  await page.waitForFunction(() => state.cp?.rows?.length > 0);
  await page.evaluate(() => BLCpAssistant.onOverviewRendered(state.cp.rows, { dataRevision: 1 }));
  console.log('Demo CP loaded');
  const openManual = async locator => {
    if (!await locator.locator('[data-cpa-manual-editor]').evaluate(el => el.open)) await locator.locator('[data-cpa-manual-editor] > summary').click();
  };
  const selectRule = async id => {
    await page.locator(`[data-cpa-rule-select="${id}"]`).click();
  };
  await page.evaluate(() => switchTab('overview'));
  await page.locator('#cpAssistant [data-cpa-rules]').first().click();
  await page.locator('.cpaStudioModal').waitFor();
  assert.equal(await page.locator('[data-cpa-studio-tab="priority"]').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#cpAssistant .cpaOverviewMetric').count(), 3);
  assert.equal(await page.locator('#cpAssistant .cpaOverviewDetails').evaluate(el => el.open), false);
  assert.equal(await page.locator('.cpaRuleDetail [data-cpa-rule]').count(), 1, 'only the selected rule has an editor');
  assert.equal(await page.locator('[data-cpa-manual-editor]').evaluate(el => el.open), false);
  await page.locator('[data-lcwai-request]').waitFor({ state: 'visible' });
  const originalId = await page.locator('.cpaRuleDetail [data-cpa-rule]').getAttribute('data-cpa-rule');
  await page.evaluate(() => document.querySelectorAll('.toast,.blToast,.uiFeedback').forEach(el => el.remove()));
  await page.locator('.cpaStudioModal').screenshot({ path: path.join(captureRoot, 'rules-studio-workspace.png') });
  if (process.env.BUYER_LOG_STUDIO_CAPTURE_ONLY === '1') {
    assert.deepEqual(errors, []);
    console.log('PASS Studio capture: selected rule, visible LCW AI, closed manual editor, no browser errors');
    return;
  }
  const requestText = 'Yüklemeye 7 gün kala üretici teyidini kontrol et.';
  await page.locator('[data-lcwai-request]').fill(requestText);
  await page.locator('[data-cpa-rule-search]').fill('no-such-rule');
  assert.equal(await page.locator('[data-cpa-rule-select]').count(), 0);
  assert.equal(await page.locator('[data-lcwai-request]').inputValue(), requestText, 'library search keeps the assistant mounted');
  await page.locator('[data-cpa-rule-search]').fill('');
  const otherId = await page.locator('[data-cpa-rule-select]').nth(1).getAttribute('data-cpa-rule-select');
  await selectRule(otherId); await selectRule(originalId);
  assert.equal(await page.locator('[data-lcwai-request]').inputValue(), requestText, 'request text survives changing the selected rule');
  await page.locator('[data-cpa-rule-filter="disabled"]').click();
  assert.equal(await page.locator('[data-lcwai-request]').inputValue(), requestText);
  await page.locator('[data-cpa-rule-filter="all"]').click();
  console.log('Workspace selection, filters and AI request retention verified');

  await page.locator('.cpaCatalogDisclosure > summary').click();
  await page.locator('[data-cpa-priority-add]:visible').first().click();
  await page.locator('[data-cpa-priority-tr]').fill('Tedarikçi Teyidi');
  await page.locator('[data-cpa-priority-en]').fill('Supplier Confirmation');
  await page.locator('[data-cpa-priority-tone="copper"]').click();
  await page.locator('[data-cpa-priority-save]').click();
  console.log('Custom priority created');
  const customId = await page.evaluate(() => BLCpAssistant._state.priorityCatalog.find(item => item.tr === 'Tedarikçi Teyidi').id);
  assert.match(customId, /^prio:/);
  if (!await page.locator('.cpaCatalogDisclosure').evaluate(el => el.open)) await page.locator('.cpaCatalogDisclosure > summary').click();
  for (let i = 0; i < 5; i++) {
    const up = page.locator(`[data-cpa-priority-move="${customId}:up"]`);
    if (await up.isDisabled()) break;
    await up.click();
  }
  assert.equal(await page.evaluate(() => BLCpAssistant._state.priorityCatalog[0].id), customId, 'custom prio:* rank buttons preserve the colon in its ID');
  console.log('Priority rank verified');
  await page.locator('[data-cpa-new-rule]').click();
  const ruleId = await page.locator('.cpaRule.is-open').getAttribute('data-cpa-rule');
  const rule = () => page.locator(`[data-cpa-rule="${ruleId}"]`);
  assert.equal(await rule().locator('[data-cpa-manual-editor]').evaluate(el => el.open), false);
  let aiRequests = 0;
  await page.route('**/api/lcwai/ask', route => {
    aiRequests++;
    assert.equal(route.request().postDataJSON().source, 'rules');
    return route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'result', result: { data: { formula: '=[@qty]>0', priority: customId, explanation: 'Demo suggestion' } } }) + '\n' });
  });
  await rule().locator('[data-lcwai-request]').fill('Miktarı sıfırdan büyük olan siparişleri takip et.');
  await rule().locator('[data-lcwai-ask]').click();
  await rule().locator('[data-lcwai-suggestion]').waitFor({ state: 'visible' });
  assert.equal(aiRequests, 1);
  assert.match(await rule().locator('[data-lcwai-result]').innerText(), /Miktar|qty|Adet/i);
  assert.equal(await page.evaluate(id => BLCpAssistant._state.rules.some(item => item.id === id), ruleId), false);
  await rule().locator('[data-lcwai-apply]').click();
  assert.equal(await page.evaluate(id => BLCpAssistant._state.rules.some(item => item.id === id), ruleId), false, 'AI apply stages the suggestion without saving it');
  await page.unroute('**/api/lcwai/ask');
  await openManual(rule());
  await rule().locator('[data-cpa-rule-name]').fill('Demo tedarikçi takibi');
  await rule().locator('[data-cpa-rule-target]').selectOption(customId);
  await openManual(rule());
  await rule().locator('[data-cpa-rule-mode="formula"]').click();
  await rule().locator('[data-cpa-rule-formula]').fill('=[@qty]>0');
  await rule().locator('[data-cpa-formula-test]').click();
  assert.equal(await page.evaluate(id => BLCpAssistant._state.rules.some(item => item.id === id), ruleId), false, 'a new rule stays out of live decisions until Apply');
  await page.locator('[data-cpa-apply-drafts]').click();
  await page.waitForFunction(({ ruleId, customId }) => { const r = BLCpAssistant._state.rules.find(item => item.id === ruleId); return r.mode === 'formula' && r.formula === '=[@qty]>0' && BLCpAssistant._state.model.priorityCounts[customId] === BLCpAssistant._state.model.orders.filter(item => item.priority !== 'UNKNOWN' && item.qty > 0).length; }, { ruleId, customId }, { timeout: 10000 });
  assert.equal(await page.evaluate(id => BLCpAssistant._state.priorityCatalog.find(item => item.id === id).tone, customId), 'copper');
  await rule().locator('[data-cpa-rule-formula]').fill('=BAD_FN([@qty])');
  await rule().locator('[data-cpa-formula-test]').click();
  assert.ok(await rule().locator('[data-cpa-formula-error]').innerText());
  await rule().locator('[data-cpa-rule-name]').fill('Invalid draft name');
  await page.locator('[data-cpa-apply-drafts]').click();
  assert.equal(await page.evaluate(id => BLCpAssistant._state.rules.find(item => item.id === id).name, ruleId), 'Demo tedarikçi takibi', 'an invalid formula blocks applying other draft edits');
  await page.locator('[data-cpa-discard-drafts]').click();
  assert.equal(await page.evaluate(id => BLCpAssistant._state.rules.find(item => item.id === id).formula, ruleId), '=[@qty]>0');
  await rule().locator('[data-cpa-rule-mode="basic"]').click();
  await rule().locator('[data-cpa-field-toggle]').first().click();
  const menu = page.locator('body > .cpaValueMenu:not([hidden])');
  await menu.waitFor();
  const placement = await menu.evaluate(el => { const r = el.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight }; });
  assert.ok(placement.top >= 0 && placement.left >= 0 && placement.right <= placement.width && placement.bottom <= placement.height);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('body > .cpaValueMenu:not([hidden])').count(), 0);
  assert.equal(await page.locator('.cpaStudioModal').count(), 1, 'Escape closes the picker before the Studio');
  const inputRect = await rule().locator('[data-cpa-rule-name]').boundingBox();
  await page.mouse.move(inputRect.x + 10, inputRect.y + inputRect.height / 2);
  await page.mouse.down(); await page.mouse.move(5, 5); await page.mouse.up();
  assert.equal(await page.locator('.cpaStudioModal').count(), 1, 'dragging a text selection onto the backdrop must keep the Studio open');
  await rule().locator('[data-cpa-rule-name]').fill('Demo teyit takibi');
  await page.locator('[data-cpa-apply-drafts]').click();
  await page.locator('[data-cpa-undo-rules]').click();
  assert.equal(await page.evaluate(id => BLCpAssistant._state.rules.find(item => item.id === id).name, ruleId), 'Demo tedarikçi takibi');
  await rule().locator('[data-cpa-rule-name]').fill('Demo teyit takibi');
  await page.locator('[data-cpa-apply-drafts]').click();
  await rule().locator('[data-cpa-rule-name]').fill('Local draft conflicts');
  await page.evaluate(id => { BLCpAssistant._state.rules.find(item => item.id === id).name = 'Newer external change'; }, ruleId);
  await page.locator('[data-cpa-apply-drafts]').click();
  assert.equal(await page.evaluate(id => BLCpAssistant._state.rules.find(item => item.id === id).name, ruleId), 'Newer external change', 'a stale draft cannot replace a newer rule');
  await page.evaluate(id => { BLCpAssistant._state.rules.find(item => item.id === id).name = 'Demo teyit takibi'; }, ruleId);
  await page.locator('[data-cpa-discard-drafts]').click();
  // Published edits must remain drafts until the revision-checked server write succeeds.
  await rule().locator('.cpaRuleMenu > summary').click();
  await rule().locator('[data-cpa-rule-publish]').click();
  await page.waitForFunction(id => BLCpAssistant._state.managed.rules.some(item => item.id === id), ruleId);
  await rule().locator('[data-cpa-rule-name]').fill('Demo ekip kuralı');
  let saveMode = 'fail', releaseSave;
  const saveGate = new Promise(resolve => { releaseSave = resolve; });
  const saveRoute = async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    if (saveMode === 'fail') return route.abort('failed');
    if (saveMode === 'hold') { saveMode = 'pass'; await saveGate; }
    return route.continue();
  };
  await page.route('**/api/cp-managed-rules', saveRoute);
  await page.locator('[data-cpa-apply-drafts]').click();
  await page.waitForFunction(() => !document.querySelector('[data-cpa-apply-drafts]').disabled);
  assert.equal(await page.evaluate(id => BLCpAssistant._state.managed.rules.find(item => item.id === id).name, ruleId), 'Demo teyit takibi');
  assert.equal(await rule().locator('[data-cpa-rule-name]').inputValue(), 'Demo ekip kuralı', 'failed published save preserves the draft');
  assert.equal(await page.locator('[data-cpa-rules-status]').getAttribute('data-tone'), 'warn');
  saveMode = 'hold';
  await page.locator('[data-cpa-apply-drafts]').click();
  await page.waitForFunction(() => document.querySelector('[data-cpa-apply-drafts]').textContent.includes('Kaydediliyor'));
  assert.equal(await page.locator('[data-cpa-apply-drafts]').isDisabled(), true);
  assert.equal(await page.evaluate(id => BLCpAssistant._state.rules.find(item => item.id === id).name, ruleId), 'Demo teyit takibi', 'live rules wait for the server response');
  releaseSave();
  await page.waitForFunction(id => BLCpAssistant._state.managed.rules.find(item => item.id === id)?.name === 'Demo ekip kuralı' && document.querySelector('[data-cpa-undo-rules]') && !document.querySelector('[data-cpa-undo-rules]').disabled, ruleId);
  assert.ok((await page.evaluate(async () => (await fetch('/api/cp-managed-rules')).json())).rules.some(item => item.id === ruleId && item.name === 'Demo ekip kuralı'));
  await page.locator('[data-cpa-undo-rules]').click();
  await page.waitForFunction(id => BLCpAssistant._state.managed.rules.find(item => item.id === id)?.name === 'Demo teyit takibi' && !document.querySelector('[data-cpa-undo-rules]'), ruleId);
  assert.ok((await page.evaluate(async () => (await fetch('/api/cp-managed-rules')).json())).rules.some(item => item.id === ruleId && item.name === 'Demo teyit takibi'));
  await page.unroute('**/api/cp-managed-rules', saveRoute);
  await rule().locator('.cpaRuleMenu > summary').click();
  await rule().locator('[data-cpa-rule-unpublish]').click();
  await page.waitForFunction(id => !BLCpAssistant._state.managed.rules.some(item => item.id === id), ruleId);
  await page.locator('[data-cpa-studio-close]').last().click();
  assert.ok(await page.evaluate(() => JSON.parse(BLStorage.getItem('lcw.cp.rules.priority.v1')).rules.some(item => item.name === 'Demo teyit takibi')), 'Apply must save the final draft edit');
  assert.ok(await page.locator(`#cpAssistant [data-cpa-priority="${customId}"]`).count());
  await page.evaluate(() => switchTab('cp'));
  await page.locator('#cpTable .badge.b-copper').filter({ hasText: 'Tedarikçi Teyidi' }).first().waitFor({ state: 'attached' });
  await page.locator('#cpChecklistRulesBtn').click();
  await page.locator('.cpaStudioModal').waitFor();
  await page.locator('[data-cpa-studio-tab="priority"]').click();
  if (!await page.locator('.cpaCatalogDisclosure').evaluate(el => el.open)) await page.locator('.cpaCatalogDisclosure > summary').click();
  await page.locator(`[data-cpa-priority-publish="${customId}"]`).click();
  await page.waitForFunction(id => BLCpAssistant._state.managed.priorityCatalog.some(item => item.id === id), customId);
  await page.locator(`[data-cpa-priority-edit="${customId}"]`).click();
  await page.locator('[data-cpa-priority-tr]').fill('Demo <b>Literal</b>');
  await page.locator('[data-cpa-priority-save]').click();
  await page.waitForFunction(() => [...document.querySelectorAll('#cpTable .badge.b-copper')].some(el => el.textContent === 'Demo <b>Literal</b>'));
  assert.equal(await page.locator('#cpTable .badge.b-copper b').count(), 0, 'custom tag labels render as text, never markup');
  await page.locator(`[data-cpa-priority-edit="${customId}"]`).click();
  await page.locator('[data-cpa-priority-tr]').fill('Demo Tedarikçi Teyidi');
  await page.locator('[data-cpa-priority-save]').click();
  await page.waitForFunction(id => BLCpAssistant._state.managed.priorityCatalog.find(item => item.id === id)?.tr === 'Demo Tedarikçi Teyidi', customId);
  const published = await page.evaluate(async () => (await fetch('/api/cp-managed-rules')).json());
  assert.ok(published.priorityCatalog.some(item => item.id === customId && item.tr === 'Demo Tedarikçi Teyidi'));
  await page.locator(`[data-cpa-priority-unpublish="${customId}"]`).click();
  await page.waitForFunction(id => !BLCpAssistant._state.managed.priorityCatalog.some(item => item.id === id), customId);
  await page.locator('[data-cpa-priority-add]:visible').first().click();
  await page.locator('[data-cpa-priority-tr]').fill('Demo Evrak Bekliyor');
  await page.locator('[data-cpa-priority-en]').fill('Demo Awaiting Documents');
  await page.locator('[data-cpa-priority-usage]').selectOption('tracking');
  await page.locator('[data-cpa-priority-tone="teal"]').click();
  assert.equal(await page.locator('[data-cpa-priority-risk]').isDisabled(), true);
  await page.locator('[data-cpa-priority-save]').click();
  const trackingId = await page.evaluate(() => BLCpAssistant._state.priorityCatalog.find(item => item.tr === 'Demo Evrak Bekliyor').id);
  await page.locator('[data-cpa-new-rule]').click();
  const trackingRuleId = await page.locator('.cpaRule.is-open').getAttribute('data-cpa-rule');
  const trackingRule = () => page.locator(`[data-cpa-rule="${trackingRuleId}"]`);
  await openManual(trackingRule());
  await trackingRule().locator('[data-cpa-rule-name]').fill('Demo evrak takibi');
  await trackingRule().locator('[data-cpa-rule-target]').selectOption(trackingId);
  await page.locator('[data-cpa-apply-drafts]').click();
  const tracked = await page.evaluate(id => BLCpAssistant._state.model.orders.filter(order => order.trackingTags?.includes(id)).map(order => ({ priority: order.priority, trackingTags: order.trackingTags })), trackingId);
  assert.ok(tracked.length > 0);
  assert.ok(tracked.every(order => order.priority === customId), 'tracking labels cannot replace urgency');
  await page.locator('#cpTable .cpTrackingTag').filter({ hasText: 'Demo Evrak Bekliyor' }).first().waitFor({ state: 'attached' });
  await page.locator('.cpaStudioModal').screenshot({ path: path.join(captureRoot, 'rules-tracking-tags.png') });
  await page.locator('[data-cpa-undo-rules]').click();
  assert.equal(await page.evaluate(id => BLCpAssistant._state.rules.some(rule => rule.id === id), trackingRuleId), false, 'Undo removes a newly applied rule');
  // CP Checklist (queue/checklist tabs) was removed; the Studio keeps a single tab stop.
  assert.equal(await page.locator('.cpaStudioTabs [tabindex="0"]').count() <= 1, true);
  console.log('Rule drafts, undo and catalog publication verified');
  const summary = [];
  for (const language of ['tr', 'en']) {
    await page.evaluate(value => applyLanguage(value), language);
    for (const theme of ['light', 'dark']) {
      for (const scale of ['standard', 'large', 'xl', 'compact']) {
        await page.evaluate(({ theme, scale }) => { document.documentElement.dataset.theme = theme; applyUiFontStep(['standard', 'large', 'xl', 'compact'].indexOf(scale), { persist: false }); }, { theme, scale });
        await page.locator('[data-cpa-studio-tab="priority"]').click();
        const geometry = await page.locator('.cpaStudioModal').evaluate(el => { const rect = el.getBoundingClientRect(); return { width: rect.width, right: rect.right, bottom: rect.bottom, viewport: innerWidth, height: innerHeight }; });
        assert.ok(geometry.right <= geometry.viewport && geometry.bottom <= geometry.height, JSON.stringify(geometry));
        if (scale === 'standard') {
          await selectRule(ruleId); await openManual(rule());
          if (language === 'en') assert.match(await rule().locator('[data-cpa-rule-preview]').innerText(), /orders match/);
          const noBoundary = await page.locator('.cpaStudioModal').evaluate(root => [...root.querySelectorAll('.cpaBtn,.cpaIconBtn,input:not([type=checkbox]),select,textarea,.cpaFieldPickerBtn')].filter(el => el.checkVisibility() && !el.disabled).filter(el => { const c = getComputedStyle(el); return c.borderTopStyle === 'none' || parseFloat(c.borderTopWidth) < 1; }).map(el => el.outerHTML.slice(0, 120)));
          assert.deepEqual(noBoundary, [], `${language}/${theme} visible control boundaries`);
          const weak = await page.locator('.cpaStudioModal').evaluate(root => {
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            const rgba = color => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data].map((v, i) => i === 3 ? v / 255 : v); };
            const blend = (a, b) => [0, 1, 2].map(i => a[i] * a[3] + b[i] * (1 - a[3]));
            const luminance = color => color.map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
            const weak = [];
            for (const el of root.querySelectorAll('.cpaCatalogTagMain b,.cpaCatalogTagMain small,.cpaCatalogTagBadges .cpaBuiltIn,.cpaCatalogTagBadges .cpaPill')) {
              const layers = [];
              for (let node = el; node; node = node.parentElement) { const c = rgba(getComputedStyle(node).backgroundColor); layers.push(c); if (c[3] === 1) break; }
              let background = [255, 255, 255];
              for (const layer of layers.reverse()) background = blend(layer, background);
              const foreground = blend(rgba(getComputedStyle(el).color), background);
              const a = luminance(background), b = luminance(foreground), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
              if (ratio < 4.5) weak.push({ text: el.textContent.trim(), ratio: +ratio.toFixed(2) });
            }
            for (const el of root.querySelectorAll('input:not([type=checkbox]):not([type=radio]),select,textarea,.cpaFieldPickerBtn')) {
              if (!el.checkVisibility() || el.disabled || el.readOnly) continue;
              const layers = []; for (let node = el.parentElement; node; node = node.parentElement) { const c = rgba(getComputedStyle(node).backgroundColor); layers.push(c); if (c[3] === 1) break; }
              let background = [255,255,255]; for (const layer of layers.reverse()) background = blend(layer, background);
              const border = blend(rgba(getComputedStyle(el).borderTopColor), background);
              const a = luminance(background), b = luminance(border), ratio = (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
              if (ratio < 3) weak.push({ field: el.getAttribute('data-cpa-rule-name') ?? el.tagName, ratio: +ratio.toFixed(2) });
            }
            return weak;
          });
          assert.deepEqual(weak, [], `${language}/${theme} text and field boundary contrast`);
        }
        summary.push(`${language}/${theme}/${scale}`);
      }
    }
  }
  await page.evaluate(() => { applyLanguage('tr'); document.documentElement.dataset.theme = 'light'; applyUiFontStep(0, { persist: false }); document.querySelectorAll('.toast,.blToast').forEach(el => el.remove()); });
  await page.locator('[data-cpa-studio-tab="priority"]').click();
  if (await page.locator('.cpaCatalogDisclosure').evaluate(el => el.open)) await page.locator('.cpaCatalogDisclosure > summary').click();
  await selectRule(ruleId); await openManual(rule());
  if (await rule().locator('.cpaAdvancedModes').evaluate(el => el.open)) await rule().locator('[data-cpa-rule-mode="basic"]').click();
  await rule().locator('[data-cpa-field-toggle]').first().click();
  await page.locator('body > .cpaValueMenu [data-cpa-field-option="@daysToLoad"]').click();
  await rule().locator('[data-cpa-cond-op]').first().selectOption('lte');
  await rule().locator('[data-cpa-cond-value]').first().fill('14');
  await rule().locator('[data-cpa-cond-value]').first().press('Tab');
  assert.match(await rule().locator('[data-cpa-rule-preview]').innerText(), /siparişin sonucu değişecek/);
  await rule().scrollIntoViewIfNeeded();
  await page.locator('.cpaStudioModal').screenshot({ path: path.join(captureRoot, 'rules-studio.png') });
  await page.locator('[data-cpa-discard-drafts]').click();
  await rule().locator('[data-cpa-manual-editor] > summary').click();
  await page.locator('.cpaRuleDetail').evaluate(el => { el.scrollTop = 0; });
  await page.locator('.cpaLibraryList').evaluate(el => { el.scrollTop = 0; });
  await page.locator('.cpaStudioModal').screenshot({ path: path.join(captureRoot, 'rules-studio-edited.png') });
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({width, height:900});
    const geometry = await page.locator('.cpaStudioModal').evaluate(el => ({width:el.getBoundingClientRect().width, viewport:innerWidth, detail:el.querySelector('.cpaRuleDetail').clientHeight, footer:el.querySelector('footer').getBoundingClientRect().bottom}));
    assert.ok(geometry.width <= width && geometry.detail > 50 && geometry.footer <= 900, JSON.stringify(geometry));
  }
  await page.setViewportSize({width:1440, height:1000});
  await page.locator('[data-cpa-studio-close]').last().click();
  await page.evaluate(() => switchTab('overview'));
  await page.locator('#ovChecklistRules').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(captureRoot, 'rules-overview.png') });
  await page.locator('#cpAssistant [data-cpa-rules]').first().click();
  await page.locator('.cpaStudioModal').waitFor();
  await page.evaluate(() => applyLanguage('en'));
  assert.doesNotMatch(await page.locator('#cpaStudioTitle').innerText(), /Checklist/);
  await page.locator('.cpaStudioModal').screenshot({ path: path.join(root, 'studio-en.png') });
  assert.deepEqual(errors, []);
  console.log(`PASS Studio: compact widget, control boundaries, draft/Apply/Undo, tracking tags, saved filters, both entry points, custom priority/tone/rank/rule, CP badge, final-edit persistence, picker/backdrop guards, Moderator catalog publish/edit/unpublish, TR/EN, ${summary.length} theme/scale combinations. Artifacts: ${captureRoot}`);
})().catch(async error => {
  console.error(error);
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) await page.screenshot({ path: path.join(captureRoot, 'failure.png') }).catch(() => {});
  process.exitCode = 1;
}).finally(async () => { await browser?.close(); server.kill(); fs.closeSync(log); });
