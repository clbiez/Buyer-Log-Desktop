'use strict';
/* Saha 2026-12-07: sütun filtresi aramasında "HİL" yazınca "HİLAL SERİN SÜLÜ"
 * bulunmuyordu ("Hİ" buluyordu). Filtre listesi değeri data-txt'e
 * String#toLowerCase() ile ön-küçültülmüş yazılıyor; "İ".toLowerCase() →
 * "i" + U+0307 (birleşik üst nokta). Ortak normalizatör bu işareti
 * silmediği için "hi̇lal" metni "hil" sorgusunu içermiyordu.
 * Hem istemci (app-main.js) hem pencereli okuma modeli (read-model-query.js)
 * aynı katlama kuralını uygulamalıdır.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadAppMainFunctions, extractFunction } = require('./helpers/app-main-functions');

const norm = value => String(value == null ? '' : value).trim();
const app = loadAppMainFunctions(['parseTableSearchTerms', 'tableSearchMatches'], { norm });

// Fonksiyonlar IIFE içinde girintili: yalnız satır başı girintisi kaldırılarak çıkarılır.
const RMQ = fs.readFileSync(path.join(__dirname, '..', 'public', 'read-model-query.js'), 'utf8').replace(/\n[ \t]+function /g, '\nfunction ');
const rmqCtx = vm.createContext({ norm });
vm.runInContext(`${extractFunction(RMQ, 'baseParseTerms')}\n${extractFunction(RMQ, 'baseMatches')}\nthis.parse=baseParseTerms;this.matches=baseMatches;`, rmqCtx);

const IMPLS = [
  ['app-main', app.parseTableSearchTerms, app.tableSearchMatches],
  ['read-model-query', rmqCtx.parse, rmqCtx.matches],
];
const contains = { plainMode: 'contains' };

for (const [name, parse, matches] of IMPLS) {
  test(`${name}: ön-küçültülmüş "İ" (i + U+0307) içeren değer Türkçe/ASCII sorgularla bulunur`, () => {
    const preLowered = 'HİLAL SERİN SÜLÜ'.toLowerCase();
    assert.ok(preLowered.includes('̇'), 'ön koşul: toLowerCase birleşik nokta üretir');
    for (const q of ['Hİ', 'HİL', 'HİLAL', 'HIL', 'hil', 'Hİlal serin', 'SERİN', 'serin', 'sülü', 'SULU']) {
      assert.equal(matches(preLowered, parse(q), contains), true, `"${q}" ön-küçültülmüş değeri bulmalı`);
      assert.equal(matches('HİLAL SERİN SÜLÜ', parse(q), contains), true, `"${q}" ham değeri bulmalı`);
    }
    assert.equal(matches(preLowered, parse('HİLMİ'), contains), false);
  });

  test(`${name}: ayrıştırılmış (NFD) Türkçe harfler ve birleşik nokta içeren sorgu eşleşir`, () => {
    const nfd = 'ŞEN ÇİÇEK GÜL'.normalize('NFD');
    for (const q of ['şen', 'SEN', 'çiçek', 'CICEK', 'gül', 'GUL']) {
      assert.equal(matches(nfd, parse(q), contains), true, `"${q}" NFD değeri bulmalı`);
    }
    // Ön-küçültülmüş metinden kopyalanıp yapıştırılan sorgu da eşleşir.
    assert.equal(matches('HİLAL SERİN', parse('hi̇lal'), contains), true);
    // Tam kelime (exact) modu da birleşik noktadan etkilenmez.
    assert.equal(matches('HİLAL SERİN SÜLÜ'.toLowerCase(), parse('hilal')), true);
  });
}
