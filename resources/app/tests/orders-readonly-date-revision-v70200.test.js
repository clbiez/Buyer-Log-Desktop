'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');

function sliceBetween(startNeedle, endNeedle) {
  const start = APP.indexOf(startNeedle);
  assert.notStrictEqual(start, -1, startNeedle + ' bulunamadı');
  const end = APP.indexOf(endNeedle, start + startNeedle.length);
  assert.notStrictEqual(end, -1, endNeedle + ' bulunamadı');
  return APP.slice(start, end);
}

test('v7.0.200 Orders salt-okunur Ex-Factory revizyonunda orijinal → revize tarih görünür', () => {
  const cell = sliceBetween('function cellHtml(', 'function cellPlainText(');
  // extraAttrs: üretim takvimi işareti için td niteliği (data-exf-cal); gövde aynı kalır.
  assert.match(cell, /const viewOnly = \(value, renderedHtml, hover=\x27\x27, extraAttrs=\x27\x27\) =>/);
  assert.match(cell, /const body = renderedHtml == null \? escapeHtml\(text\) : String\(renderedHtml\)/);

  const ex = sliceBetween("case 'exfactory': {", "case 'retailEdit':");
  // Tarih metni sütunun tarih görünümüyle (GG.AA.YY / Ay / Hafta) hazırlanır.
  assert.match(ex, /const dateText = columnDateText\(tableKey,c\.k,v\);/);
  assert.match(ex, /const body = rev \? revisionHtml\(c\.k, rev, undefined, tableKey\) : \(escapeHtml\(dateText\)\|\|'—'\);/);
  // Salt-okunur hücre revizyon gövdesini aynen taşır; yalnız tatil işareti eklenir.
  assert.match(ex, /if\(!canEdit\) return viewOnly\(dateText, body\+cal\.mark, '', cal\.attr\);/);
  assert.ok(
    ex.indexOf('const body = rev ? revisionHtml') < ex.indexOf('if(!canEdit)'),
    'revizyon içeriği salt-okunur erken dönüşten önce hazırlanmalı'
  );
});

test('v7.0.200 diğer doğrudan tarih revizyonları da salt-okunur satırda geçmişi korur', () => {
  const targets = sliceBetween("case 'retailEdit':", "case 'money': {");
  assert.match(targets, /case 'retailEdit':\s*case 'instoreEdit': \{/);
  assert.match(targets, /const body = rev \? revisionHtml\(c\.k, rev, undefined, tableKey\)/);
  assert.match(targets, /cellParts\('',toISODate\(v\)\)/);
  assert.match(targets, /viewOnly\(dateText, body\+holiday\.mark, '', holiday\.attr\)/);
});
