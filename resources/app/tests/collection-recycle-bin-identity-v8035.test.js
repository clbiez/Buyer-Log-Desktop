'use strict';

// v8.0.35 — Geri dönüşüm kutusunda model adı ve görseli.
//
// Kullanıcı: "Çöp kutusunda silinmişlerin isimlerini ve görsellerini
// görmüyorum." Kök neden: silme anında ad `row.modelName` alanından okunuyordu;
// Koleksiyon satırında ad `modelKod` alanındadır. Görsel kolonu hiç yoktu ve
// silme, satırın görsel dosyasını da kalıcı olarak siliyordu — geri yükleme ve
// Geri Al görselsiz dönüyordu.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
process.env.BUYER_LOG_SERVER_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-bin-id-'));
const bin = require('../server/lib/collection-recycle-bin');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');

test.after(() => fs.rmSync(process.env.BUYER_LOG_SERVER_DATA_ROOT, { recursive: true, force: true }));

test('v8.0.35 model adı Koleksiyon satırının modelKod alanından geliyor', () => {
  const entry = bin.normalizeEntry({ rowId: 3, row: { id: 3, modelKod: 'MINECRAFT TEE', plmId: '' } });
  assert.equal(entry.modelName, 'MINECRAFT TEE');
});

test('v8.0.35 eski (adı boş kaydedilmiş) kayıtlar okunurken adı satırdan kurtarıyor', () => {
  const now = Date.parse('2026-12-02T10:00:00.000Z');
  bin.addEntries('owner-legacy', [{ rowId: 5, modelName: '', row: { id: 5, modelKod: 'HOODIE B' } }], {}, now);
  assert.equal(bin.loadBin('owner-legacy', now).entries[0].modelName, 'HOODIE B');
  // Açıkça verilmiş ad korunur.
  assert.equal(bin.normalizeEntry({ modelName: 'X', row: { modelKod: 'Y' } }).modelName, 'X');
});

test('v8.0.35 kutu listesi model görselini satırın kayıtlı görsel kaynağından gösteriyor', () => {
  const start = APP.indexOf('async function openKolRecycleBin');
  const block = APP.slice(start, APP.indexOf("restoreBtn.addEventListener('click'", start));
  assert.match(block, /kolModelImageSource\(entry\.row\)/);
  assert.match(block, /class="kolBinThumb"/);
  // Görsel yüklenemezse kırık resim yerine boş yer tutucu kalmalı.
  assert.match(block, /addEventListener\('error'/);
});

test('v8.0.35 silme modelin görsel dosyasını silmiyor (geri yükleme / Geri Al görseli korur)', () => {
  const start = APP.indexOf('async function deleteKolSelectedRows');
  const block = APP.slice(start, APP.indexOf("['kolSearch']", start));
  assert.doesNotMatch(block, /kolDeleteUnusedImageRefs/);
  const archive = APP.slice(APP.indexOf('async function kolArchiveDeletedRows'), APP.indexOf('function kolBinDaysLeft'));
  assert.match(archive, /row\.modelKod/);
});
