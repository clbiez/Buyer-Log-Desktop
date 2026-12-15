'use strict';

// LFL kırılım kıyas tablosu (sol panel) seçili dönem adedinin yanında kıyaslanan
// dönem adedini de gösterir; iki sütun dönem başlığıyla ayrışır ve Toplam satırı
// iki dönemi ayrı toplar.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'lfl.js'), 'utf8');
// Sütunlar groupTableColumns'ta tanımlıdır (tablo, kopyalama ve Excel aynı tanımı kullanır).
const groupTable = () => {
  const start = JS.indexOf('function groupTableColumns(a)');
  assert.ok(start > 0, 'groupTableColumns bulunmalı');
  return JS.slice(start, JS.indexOf('\n  }\n', start));
};

test('kırılım grupları kıyas dönemi adedini taşır', () => {
  assert.match(JS, /qty:c\.qty,previousQty:p\.qty,orders:c\.orders/);
});

test('kırılım kıyas tablosu seçili ve kıyaslanan dönem adetlerini dönem başlığıyla gösterir', () => {
  const src = groupTable();
  assert.match(src, /\{key:'qty',label:\(\)=>comparisonColumnHeader\(a\.currentPeriod,isEn\(\)\?'Units':'Adet'\)/);
  assert.match(src, /\{key:'previousQty',label:\(\)=>comparisonColumnHeader\(a\.comparePeriod,isEn\(\)\?'Units':'Adet'\),value:g=>g\.previousQty/);
  assert.ok(src.indexOf("key:'qty'") < src.indexOf("key:'previousQty'"), 'kıyas adedi seçili adedin hemen yanında');
  // Toplam satırı iki dönemi ayrı toplar: tek tanım col.total==='sum' (ekran, pano ve Excel SUBTOTAL).
  assert.match(src, /\{key:'qty',[^\n]*total:'sum'/);
  assert.match(src, /\{key:'previousQty',[^\n]*total:'sum'/);
  assert.match(JS, /const footerFn=typeof footer==='function'\?footer:totalsFooter\(columns\)/);
});
