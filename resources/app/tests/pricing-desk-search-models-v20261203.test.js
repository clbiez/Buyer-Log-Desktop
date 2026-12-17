'use strict';

/* FİYAT MASASI ARAMASI KAYIT İÇİNİ SÜZER (v2026-12-03).
   Kullanıcı: "arama kutusu kayıt içindeki modelleri süzemiyor, sadece quotation kayıtlarını tarıyor".
   Kök neden: giriş olayı yalnız sol listeyi (qRenderNav) çiziyordu; Matris ve Liste tüm modelleri
   gösteriyordu. Eşleşme kuralı tek yerde (qItemSearchText/qSearchMatch); liste, tablo ve sayaç kullanır. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'public');
const QUOTES = fs.readFileSync(path.join(ROOT, 'quotations.js'), 'utf8');
const DESK = fs.readFileSync(path.join(ROOT, 'pricing-desk.js'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'app-main.js'), 'utf8');

function functionSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} bulunmalı`);
  const open = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  for (let j = open; j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}' && --depth === 0) return source.slice(start, j + 1);
  }
  throw new Error(`${name} ayrıştırılamadı`);
}

function matcher() {
  const helpers = ['norm', 'parseTableSearchTerms', 'tableSearchMatches'].map(name => functionSource(APP, name));
  const body = [
    "const qNorm=v=>String(v==null?'':v).trim();",
    'const qItemCategory=(req,item)=>item.category||"";',
    ...helpers,
    functionSource(QUOTES, 'qItemSearchText'),
    functionSource(QUOTES, 'qSearchMatch'),
    'return qSearchMatch;',
  ].join('\n');
  // eslint-disable-next-line no-new-func
  return new Function('document', body)(undefined);
}

const line = (modelCode, manufacturer, extra = {}) => ({ id: `${modelCode}-${manufacturer}`, modelKey: `kol:${modelCode}`, modelCode, manufacturer, ...extra });
const req = { items: [line('ORBIT-1-YD', 'ACME'), line('ORBIT-1-YD', 'Northwind Knitting'), line('NOVA-3-TKM-YI', 'ACME', { category: 'Takım' }), line('COMET-4-YD', 'Northwind Knitting')], models: [{ modelKey: 'kol:ORBIT-9', modelCode: 'ORBIT-9' }] };

test('model araması yalnız eşleşen modelleri (tüm üretici satırlarıyla) bırakır; üreticisiz model de bulunur', () => {
  const match = matcher()(req, 'orbit');
  assert.deepEqual([...match.modelKeys].sort(), ['kol:ORBIT-1-YD', 'kol:ORBIT-9']);
  assert.equal([...match.items].filter(item => item.manufacturer).length, 2, 'Liste: ORBIT-1-YD’nin iki üretici satırı');
});

test('üretici ve klasman da aranır; büyük/küçük harf duyarsız', () => {
  assert.deepEqual([...matcher()(req, 'NORTHWIND').modelKeys].sort(), ['kol:COMET-4-YD', 'kol:ORBIT-1-YD']);
  assert.deepEqual([...matcher()(req, 'takım').modelKeys], ['kol:NOVA-3-TKM-YI']);
});

test('yalnız kayıt düzeyine uyan ya da boş arama tabloyu süzmez (null)', () => {
  assert.equal(matcher()(req, ''), null);
  assert.equal(matcher()(req, 'gökberk'), null, 'sahip adı satırda yok: tablo boşalmaz'); // i18n-ignore
});

test('kaynak sözleşmesi: Matris, Liste, kayıt listesi ve sayaç aynı kuralı kullanır; tablo yazarken gecikmeli çizilir', () => {
  assert.match(DESK, /const search=api\.searchMatch\?\.\(req\);/);
  assert.match(DESK, /search\?allModels\.filter\(model=>search\.modelKeys\.has\(model\.modelKey\)\):allModels/);
  assert.match(functionSource(QUOTES, 'qVisibleTableItems'), /\.filter\(item=>!search\|\|search\.items\.has\(item\)\)/);
  assert.match(functionSource(QUOTES, 'qVisibleRequests'), /qItemSearchText\(req,item\)/);
  assert.match(QUOTES, /searchMatch:req=>qSearchMatch\(req\)/);
  assert.match(QUOTES, /if\(key===searchDetailKey\)return;searchDetailKey=key;qRenderDetail\(\);\},180\);/);
  // Codex (PR #1327): Liste satır bazında süzülür; anahtar eşleşen satır kimliklerini kapsamalı (ACME → NORTHWIND aynı model).
  assert.match(QUOTES, /return match\?\[\.\.\.match\.items\]\.map\(item=>`\$\{qNorm\(item\.modelKey\)\}\\u0001\$\{qNorm\(item\.id\)\}`\)\.sort\(\)\.join\('\\u0000'\):'';/);
  assert.match(QUOTES, /qLang\(`\$\{list\.length\} kayıt · \$\{match\.modelKeys\.size\}\/\$\{total\} model`,`\$\{list\.length\} records · \$\{match\.modelKeys\.size\}\/\$\{total\} models`\)/);
});
