'use strict';
// Planlanan & Gerçekleşen değişiklik alanları sunucuda Türkçe veri anahtarı olarak
// üretilir (EXF_LABEL karşılaştırması buna dayanır). EN arayüz ve EN Excel bu
// anahtarları ve "Plan N adet" gibi kalıpları İngilizce göstermelidir.
const test=require('node:test'),assert=require('node:assert/strict');
const R=require('../public/backlog-plan-actual-report.js');

test('P&A field labels are shown in English and kept as data keys in Turkish',()=>{
  assert.equal(R.fieldLabel('Planlanan yükleme gerçekleşmesi','en'),'Planned loading realisation');
  assert.equal(R.fieldLabel('Planlanan Ex-Factory','en'),'Planned Ex-Factory');
  assert.equal(R.fieldLabel('Operasyonel durum','en'),'Operational status');
  assert.equal(R.fieldLabel('Planlanan yükleme gerçekleşmesi','tr'),'Planlanan yükleme gerçekleşmesi');
  assert.equal(R.fieldLabel('Bilinmeyen alan','en'),'Bilinmeyen alan','unknown keys pass through');
});

test('P&A field values translate the server phrases and group thousands',()=>{
  assert.equal(R.formatFieldText('Plan 5500 adet','en'),'Plan 5,500 pcs');
  assert.equal(R.formatFieldText('Gerçekleşen 0 adet · Açık 1160 adet','en'),'Realised 0 pcs · Open 1,160 pcs');
  assert.equal(R.formatFieldText('Gerçekleşen 0 adet · Açık 1160 adet','tr'),'Gerçekleşen 0 adet · Açık 1.160 adet');
  assert.equal(R.formatFieldText('Sipariş 1200 · Kalan 300 · Yüklenen 900','en'),'Order 1,200 · Remaining 300 · Loaded 900');
  assert.equal(R.formatFieldText('Artık görünmüyor','en'),'No longer listed');
  assert.equal(R.formatFieldText('Yeni kayıt','en'),'New record');
  // Mevcut davranış korunur: tarih ve "statü · adet" kovaları.
  assert.equal(R.formatFieldText('2026-03-14 · 39641','tr'),'14.03.2026 · 39.641 adet');
});
