'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');

const APP = read('public/app-main.js');
const LFL = read('public/lfl.js');
const QUOTATIONS = read('public/quotations.js');
const INDEX = read('public/index.html');
const GUIDE = read('public/buyerlog-guide-data.js');

test('Collection Model Bütçe Ayı/Hafta terminology is canonical in both languages', () => {
  assert.match(APP, /\{k:'inStoreWeek', label:'Model Budget Week'/);
  assert.match(APP, /\{k:'inStoreMonth', label:'Model Budget Month'/);
  assert.match(APP, /Select Model Budget Week/);
  assert.match(APP, /Select Model Budget Month/);
  assert.match(APP, /Model Bütçe Hafta Seç/);
  assert.match(APP, /Model Bütçe Ayı Seç/);
  assert.match(APP, /'Model Budget Week':'Model Bütçe Hafta'/);
  assert.match(APP, /'Model Budget Month':'Model Bütçe Ayı'/);
  assert.match(INDEX, />Model Budget Month<\/span>/);
});

test('LFL and Quotations expose Model Budget period labels', () => {
  // 2026-12-10 ürün sahibi kararı: LFL'de In-Store yerine MB Date / MB Month / MB Week.
  assert.match(LFL, /inStore:\{tr:'MB Date',en:'MB Date'/);
  assert.match(LFL, /inStoreMonth:\{tr:'MB Month',en:'MB Month'/);
  assert.match(LFL, /inStoreWeek:\{tr:'MB Week',en:'MB Week'/);
  assert.match(QUOTATIONS, /Model Budget Month/);
  assert.match(QUOTATIONS, /Model Bütçe Ayı/);
  assert.match(APP, /MB MONTH \(Model Budget Month\)/);
});

test('old source headers remain readable only as compatibility aliases', () => {
  assert.match(QUOTATIONS, /row\['In Store Month'\]/);
  assert.match(QUOTATIONS, /row\['In-Store \(Model Budget\)'\]/);
  assert.doesNotMatch(LFL, /tr:'In-Store Ayı'|tr:'In-Store Haftası'/);
  assert.doesNotMatch(LFL, /en:'In-Store Month'|en:'In-Store Week'/);
  assert.doesNotMatch(GUIDE, /In Store month|In Store ayı/);
});

test('LFL shows no In-Store label; period, filters, columns and trial use MB terms', () => {
  const COLLECTION_LFL = read('public/collection-lfl.js');
  // Yorum satırları dışındaki kod: görünen etiketlerde In-Store kalmamalı.
  const code = LFL.split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n');
  assert.doesNotMatch(code, /'In-Store'|In-Store (Tarihi|Date|ayı|month)|Güncel In-Store|Kıyas In-Store/);
  assert.match(LFL, /inStore:\{label:'MB Month',dateKey:'inStore'/);
  assert.match(LFL, /currentMonth:\{label:'Güncel MB Month'/);
  assert.match(LFL, /\{key:'inStore',label:'MB Date'/);
  const lflToolbar = INDEX.slice(INDEX.indexOf('id="lflCurrentDateField"'), INDEX.indexOf('id="lflCustomCompareScope"') + 200);
  assert.doesNotMatch(lflToolbar, /In-Store/);
  assert.match(lflToolbar, /<option value="inStore">MB Month<\/option>/);
  assert.match(COLLECTION_LFL, /\{\.\.\.field\('inStore'\),label:'MB Date'\}/);
  assert.match(COLLECTION_LFL, /\{key:'_referenceMonth',label:'MB Month'\}/);
});
