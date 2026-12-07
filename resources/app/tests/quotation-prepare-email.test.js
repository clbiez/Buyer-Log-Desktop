'use strict';
// Quotation "Prepare E-Mail": mevcut kayıt için sıfırdan fiyat talebi e-postası.
// Alıcı kitlesi (mevcut üreticiler / yeni üretici) sorulur, Send to Pricing bu
// talebe bağlı açılır ve onayda yeni quotation kaydı OLUŞTURULMAZ.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,'../public',name),'utf8');
const quotes=read('quotations.js'),app=read('app-main.js');
const slice=(src,from,to)=>{const a=src.indexOf(from);assert.ok(a>=0,from);return src.slice(a,src.indexOf(to,a+from.length));};

test('More menu offers TR/EN Prepare E-Mail for Collection quotations, gated by status and permission',()=>{
  assert.match(quotes,/const moreItems=`\$\{prepareEmailAction\}\$\{reopenDraftAction\}/,'Prepare E-Mail sits above Re-open Draft E-Mail');
  assert.match(quotes,/data-q-prepare-email \$\{prepareEmailState\.ok\?'':'disabled'\}/);
  assert.match(quotes,/qLang\('E-Posta Hazırla','Prepare E-Mail'\)/);
  const state=slice(quotes,'function qPrepareEmailState(','function qOpenPrepareEmail(');
  assert.match(state,/req\.source!=='collection'/);assert.match(state,/req\.status==='closed'/);assert.match(state,/qCanEditRequest\(req\)/);
});

test('audience choice preselects active manufacturers or none, then opens Send to Pricing bound to the request',()=>{
  const open=slice(quotes,'function qOpenPrepareEmail(','async function qAttachManufacturersToRequest(');
  assert.match(open,/qLang\('Mevcut üreticilere','To existing manufacturers'\)/);
  assert.match(open,/qLang\('Yeni üreticiye','To a new manufacturer'\)/);
  assert.match(open,/openSendToPricing\(\{rows,existingRequestId:req\.id,[^}]*preselect:audience==='existing'\?existing:\[\]/);
  assert.match(open,/rows\.some\(row=>!workspaceRows\.has\(row\)\)/,'never writes Collection status into another owner’s rows');
  assert.match(slice(quotes,'function qPrepareEmailManufacturers(','function qPrepareEmailState('),/!qItemDropped\(req,item\)/,'dropped manufacturers are not preselected');
});

test('confirm attaches manufacturers to the existing request instead of creating a duplicate quotation',()=>{
  const modal=slice(app,'function renderKolMfrModal(','function prepareEmailOpenQuotationReminder(');
  assert.match(modal,/const existingRequestId=pricingTaskV2\?String\(SRC\.existingRequestId\|\|''\):'';/);
  // v2026-12-07: yeni kayıt yalnız "Fiyat Masası'nda kayıt oluştur" işaretliyse açılır; mevcut kayda ekleme aynı kalır.
  assert.match(modal,/const quotationRequest=existingRequestId\?attachedRequest:\(createDeskRecord&&window\.BL_QUOTATIONS\?\.recordRequest\?/);
  const attach=modal.indexOf('BL_QUOTATIONS.attachManufacturers(existingRequestId,checked)'),close=modal.indexOf('close(); if(SRC.persist) renderKol();');
  assert.ok(attach>0&&attach<close,'request is updated before the dialog closes; failure keeps it open and prepares no draft');
  assert.match(modal,/if\(!attachedRequest\)\{showToast\([^)]*\);return;\}/);
  assert.match(modal,/'E-Posta Hazırla'/);assert.match(modal,/'Prepare E-Mail'/);
  const attachFn=slice(quotes,'async function qAttachManufacturersToRequest(','async function openSendToPricing(');
  assert.match(attachFn,/qCanEditRequest\(req\)/);assert.match(attachFn,/qAddManufacturerLines\(req,\{name:m\.name,email:m\.email\}\)/);
  assert.doesNotMatch(attachFn,/recordRequest/);
  assert.match(quotes,/openPrepareEmail:qOpenPrepareEmail,attachManufacturers:qAttachManufacturersToRequest,/);
});
