'use strict';

/*
 * Kullanıcı talebi: "Send to pricing modülünde üretici seçimi yaparken ülke ve
 * üretim alanı süzebilelim. Bu sadece send to pricingde değil, diğer e-posta
 * oluşturma şekillerinde de çıksın."
 *
 * Send to Pricing, Prepare E-Mail (Koleksiyon / CP / Orders), Teklif
 * Hatırlatması ve Checklist aynı üretici seçim penceresini (renderKolMfrModal)
 * kullanır; süzgeç orada tek yerde durur. Değerler üretici kartından
 * (İletişim rehberi; Üreticiler → Yenile ile siparişlerden yazılır) gelir.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const APP = read('public/app-main.js');
const EG = read('public/email-groups.js');
const modal = APP.slice(APP.indexOf('function renderKolMfrModal(ctx){'), APP.indexOf('function renderKolMfrModal(ctx){') + 60000);

test('every e-mail creation flow opens the one manufacturer picker that carries the filters', () => {
  for (const marker of [/title:'Send to Pricing'\}\);/, /function prepareEmailOpenChecklist[\s\S]{0,80}renderKolMfrModal\(/, /function prepareEmailOpenQuotationReminder[\s\S]{0,2400}renderKolMfrModal\(/]) assert.match(APP, marker);
  assert.match(read('public/quotations.js'), /renderKolMfrModal\(/);
  assert.match(read('public/checklist-supplier-sync.js'), /root\.renderKolMfrModal\(/);
});

test('the e-mail directory answers a manufacturer country and production areas from its card', () => {
  assert.match(EG, /function classificationFor\(name\)/);
  assert.match(EG, /window\.BLEmailDirectory = \{[^}]*classificationFor/);
});

test('manufacturer picker filters by country and production area with TR/EN labels', () => {
  assert.match(modal, /id="kolMfrCountry"/);
  assert.match(modal, /id="kolMfrArea"/);
  assert.match(modal, /'Tüm ülkeler'/);
  assert.match(modal, /'All countries'/);
  assert.match(modal, /'Tüm üretim alanları'/);
  assert.match(modal, /'All production areas'/);
  assert.match(modal, /window\.BLEmailDirectory\?\.classificationFor\?\.\(name\)/);
  // Süzgeç listeyi tazeleyen tek yolda uygulanır; arama ile birlikte çalışır.
  const refresh = modal.slice(modal.indexOf('const refreshAll = ()=>{'), modal.indexOf('const topicHost=document.getElementById'));
  assert.match(refresh, /kolMfrCountry/);
  assert.match(refresh, /kolMfrArea/);
  assert.match(refresh, /mfrMatchesFilters\(/);
  assert.match(modal, /modal\.querySelectorAll\('#kolMfrCountry,#kolMfrArea'\)\.forEach\(select=>select\.addEventListener\('change', refreshAll\)\)/);
  // Seçenekler her tuş vuruşunda değil, rehber (yeniden) yüklenince kurulur —
  // ve YALNIZ bu pencerede (app-main'de aynı tazeleme satırının çok kopyası var).
  assert.doesNotMatch(refresh, /mfrFilterOptionsHtml/);
  assert.equal(APP.split('syncMfrFilterOptions();').length - 1, 1);
  assert.match(modal, /modal\.__refreshCanonicalRecipients=\(\)=>\{prepareEmailFillFromShared\(\);syncMfrFilterOptions\(\);/);
});
