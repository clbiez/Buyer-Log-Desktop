'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const ROOT=path.join(__dirname,'..');
const APP=fs.readFileSync(path.join(ROOT,'public','app-main.js'),'utf8');
const FLOW=fs.readFileSync(path.join(ROOT,'public','overview-global-flow.js'),'utf8');
const DRAWER=fs.readFileSync(path.join(ROOT,'public','detail-drawer.js'),'utf8');
const CSS=fs.readFileSync(path.join(ROOT,'public','detail-drawer.css'),'utf8');
// Manifest appearance lives in the shared contract; module CSS retains layout.
const VISUAL=fs.readFileSync(path.join(__dirname,'..','public','ui-components.css'),'utf8').replace(/html\[data-ui-system="manifest"\] /g,'').replace(/\s*\{\s*/g,'{');

test('Global Flow details request the CP table setup',()=>{
  assert.ok(FLOW.includes("tableSetup:'cp'"));
  assert.ok(FLOW.includes("moduleId:'cp'"));
  assert.ok(FLOW.includes("rows:cpDetailRows(rows)"));
  assert.ok(FLOW.includes("columns:detailContextColumns()"));
  assert.ok(FLOW.includes("'STATUS':rec.status"));
  assert.ok(FLOW.includes("'HANDOVER Tarihi':rec.handover"));
  assert.ok(FLOW.includes("'Shipment Quantity':rec.qty"));
});

test('CP exposes one read-only snapshot for detail table views',()=>{
  assert.ok(APP.includes('window.BLTableViewSetup=Object.freeze({snapshot:detailTableViewSnapshot})'));
  assert.ok(APP.includes('normalizedColumnOrder(tableKey,state.order)'));
  // v7.0.229 — çekmece, ana tablonun Alanlar katmanını da (Tümü / Gizli başlıklar) miras alır.
  assert.ok(APP.includes("tableViewEffectiveKeys(tableKey,'focus')"));
  assert.ok(APP.includes("tableViewEffectiveKeys(tableKey,'extended')"));
  assert.ok(APP.includes('widthPx:colWidthPx(tableKey,column)'));
});

test('shared detail drawer keeps the CP catalog but applies its own report layout',()=>{
  assert.ok(DRAWER.includes('data-bl-detail-view-preset'));
  assert.ok(DRAWER.includes("['focus','extended','all']"));
  assert.ok(DRAWER.includes('tableSetupSnapshot(input)'));
  assert.ok(DRAWER.includes('BLDetailReportLayout.focusKeys'));
  assert.ok(DRAWER.includes('const contextKeys=setup?contextColumns.map'));
  assert.ok(DRAWER.includes('.concat(contextKeys)'));
  assert.ok(DRAWER.includes('tableSetup:null,viewPresets'));
  assert.ok(DRAWER.includes("setupPresetKeys(setup,'extended')"));
  assert.ok(DRAWER.includes('...setupColumns,...contextColumns')); 
  // Rapor görünümüyle aynı projeksiyon: başlık grupları varsa onlar, yoksa ortak rol grupları.
  assert.ok(DRAWER.includes('layout.groupProjection(current)'));
  assert.ok(DRAWER.includes('layout.project(current,detailModule()'));
  assert.ok(DRAWER.includes('data-bl-detail-stats'));
  assert.ok(VISUAL.includes('.blDetailViewPreset[aria-pressed="true"]'));
  assert.ok((CSS+VISUAL).includes('.blDetailGroupRow'));
});
