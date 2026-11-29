'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ROOT=path.join(__dirname,'..');
const read=name=>fs.readFileSync(path.join(ROOT,'public',name),'utf8');

test('PLM/ASAS senkron rehberi tarayıcı ön koşulunu ve kalıcı tercihi içerir',()=>{
  const ui=read('plm-sync-guide.js');
  assert.match(ui,/buyerlog\.syncGuide\.dismissed\.v1/);
  assert.match(ui,/\/api\/browser-debug\/status/);
  assert.match(ui,/connectionState==='READY'/);
  assert.match(ui,/edge:\/\/inspect\/#devices/);
  assert.match(ui,/chrome:\/\/inspect\/#devices/);
  assert.match(ui,/Allow Remote Debugging/);
  assert.match(ui,/data-syncguide-never/);
  assert.match(ui,/data-plm-sync-category/);
  assert.match(ui,/import-asas/);
  assert.match(ui,/import-plm/);
});

test('rehber uygulama kabuğunda yüklenir ve stil dosyası bağlıdır',()=>{
  const index=read('index.html');
  assert.match(index,/plm-sync-guide\.css\?v=__BL_ASSET_VERSION__/);
  assert.match(index,/plm-sync-guide\.js\?v=__BL_ASSET_VERSION__/);
});


test('PLM/ASAS işlem bildirimi Buyer Log standart notification yüzeyini kullanır ve aynı kartı günceller',()=>{
  const ui=read('plm-sync-guide.js');
  const primitives=read('ui-primitives.js');
  const ops=read('plm-operations.js');
  const design=read('design.css');
  const css=read('plm-sync-guide.css');
  assert.match(ui,/window\.showToast\(message,\{kind:'info'/);
  assert.match(ui,/kindLabel:t\('BİLGİLENDİRME','INFORMATION'\)/);
  assert.match(ui,/close\.update\?\./);
  assert.match(ui,/if\(watched\)panel=progressFor\(path,usesBrowser\(path,init\)\)/);
  assert.doesNotMatch(ui,/blSyncGuideProgress/);
  assert.doesNotMatch(css,/\.blSyncGuideProgress/);
  assert.match(primitives,/close\.update=update/);
  assert.match(ops,/window\.BLUI\.feedbackDock\(\)\.appendChild\(host\)/);
  assert.match(design,/\.uiFeedbackDock\{\s*position:fixed;right:0;bottom:var\(--ui-feedback-bottom\);[^}]+flex-direction:column-reverse/);
});

test('PLM doğrudan API kullanır: PLM butonları Edge/Remote Debugging ön koşuluna kilitlenmez',()=>{
  const ui=read('plm-sync-guide.js');
  assert.match(ui,/const guardedCategories=new Set\(\['asas'\]\);/);
  const usesBrowser=ui.slice(ui.indexOf('function usesBrowser'),ui.indexOf('function progressFor'));
  assert.match(usesBrowser,/import-asas/);
  assert.match(usesBrowser,/selectedOnly===true/);
  const progress=ui.slice(ui.indexOf('function progressFor'),ui.indexOf('const originalFetch'));
  assert.match(progress,/const detail=browser\?t\(/);
  assert.match(progress,/Arka planda çalışıyor; tarayıcı açılmaz/);
  assert.match(progress,/Running in the background; no browser opens/);
});
