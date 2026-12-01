'use strict';

// Excel dışa aktarım boyutu: "Orijinal boyut" / "E-posta için sıkıştırılmış".
//
// Görselli Excel çıktıları (Koleksiyon, CP, fiyatlama, checklist…) model
// görsellerini orijinal çözünürlükte gömdüğü için 10 MB e-posta ekini
// aşabiliyordu. E-posta seçeneği aynı XLSX'i son halinden alır: yalnız
// xl/media görselleri yeniden kodlanır, ilişki/içerik türü kayıtları yeni
// adlara taşınır ve paket DEFLATE ile yeniden yazılır. Hücre verisi, stil ve
// görsel yerleşimi (EMU ölçüleri) değişmez.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('../public/vendor/jszip.min.js');
const size = require('../public/excel-export-size');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const SHEET_XML = '<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Model</t></is></c></row></sheetData><drawing r:id="rId1"/></worksheet>';
const DRAWING_RELS = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image0.png"/>'
  + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.jpeg"/>'
  + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image2.png"/>'
  + '</Relationships>';
const CONTENT_TYPES = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  + '<Default Extension="png" ContentType="image/png"/><Default Extension="xml" ContentType="application/xml"/>'
  + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
  + '</Types>';

function bytes(n, seed) {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; out[i] = x & 0xff; }
  return out;
}

async function fixture({ store = false } = {}) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('xl/worksheets/sheet1.xml', SHEET_XML + ' '.repeat(20000));
  zip.file('xl/drawings/_rels/drawing1.xml.rels', DRAWING_RELS);
  zip.file('xl/media/image0.png', bytes(40000, 1));
  zip.file('xl/media/image1.jpeg', bytes(30000, 2));
  zip.file('xl/media/image2.png', bytes(20000, 3));
  return zip.generateAsync({ type: 'uint8array', compression: store ? 'STORE' : 'DEFLATE' });
}

test('e-posta sıkıştırması görselleri küçültür, ilişki ve içerik türlerini yeni adlara taşır', async () => {
  const original = await fixture();
  const calls = [];
  const result = await size.compressWorkbook(original, {
    JSZip,
    async recodeImage(input, mime) {
      calls.push(mime);
      if (mime === 'image/png' && input.length === 20000) return { bytes: bytes(500, 9), mime: 'image/png' }; // saydam PNG, PNG kalır
      return { bytes: bytes(1000, 7), mime: 'image/jpeg' };
    },
  });
  assert.deepEqual(calls.sort(), ['image/jpeg', 'image/png', 'image/png']);
  assert.equal(result.imagesRecoded, 3);
  assert.ok(result.bytes.byteLength < original.byteLength / 3, `${result.bytes.byteLength} < ${original.byteLength}/3`);
  assert.equal(result.originalBytes, original.byteLength);
  assert.equal(result.compressedBytes, result.bytes.byteLength);

  const zip = await JSZip.loadAsync(result.bytes);
  assert.equal(zip.file('xl/media/image0.png'), null, 'PNG kaynak JPEG olunca eski parça kalmaz');
  assert.ok(zip.file('xl/media/image0.jpeg'));
  assert.equal((await zip.file('xl/media/image1.jpeg').async('uint8array')).length, 1000);
  assert.equal((await zip.file('xl/media/image2.png').async('uint8array')).length, 500);
  const rels = await zip.file('xl/drawings/_rels/drawing1.xml.rels').async('string');
  assert.match(rels, /Target="\.\.\/media\/image0\.jpeg"/);
  assert.match(rels, /Target="\.\.\/media\/image1\.jpeg"/);
  assert.match(rels, /Target="\.\.\/media\/image2\.png"/);
  assert.doesNotMatch(rels, /image0\.png/);
  const types = await zip.file('[Content_Types].xml').async('string');
  assert.match(types, /<Default Extension="jpeg" ContentType="image\/jpeg"\/>/);
  assert.match(types, /<Default Extension="png" ContentType="image\/png"\/>/);
  assert.equal(await zip.file('xl/worksheets/sheet1.xml').async('string'), SHEET_XML + ' '.repeat(20000), 'hücre verisi aynen korunur');
});

test('küçülmeyen görsel orijinal kalır; sıkıştırılmamış paket yalnız DEFLATE ile küçülür', async () => {
  const original = await fixture({ store: true });
  const result = await size.compressWorkbook(original, {
    JSZip,
    async recodeImage(input) { return { bytes: new Uint8Array(input.length + 10), mime: 'image/jpeg' }; },
  });
  assert.equal(result.imagesRecoded, 0);
  assert.ok(result.bytes.byteLength < original.byteLength, 'STORE paketi DEFLATE ile küçülür');
  const zip = await JSZip.loadAsync(result.bytes);
  assert.ok(zip.file('xl/media/image0.png'));
  const rels = await zip.file('xl/drawings/_rels/drawing1.xml.rels').async('string');
  assert.equal(rels, DRAWING_RELS);
});

test('yeniden kodlama hatası dışa aktarımı bozmaz; sonuç orijinalden büyükse orijinal döner', async () => {
  const original = await fixture();
  const result = await size.compressWorkbook(original, {
    JSZip,
    async recodeImage() { throw new Error('decode failed'); },
  });
  assert.equal(result.imagesRecoded, 0);
  assert.ok(result.bytes.byteLength <= original.byteLength);
});

test('karar kuralı: yalnız büyük .xlsx için seçim sorulur', () => {
  const MB = 1024 * 1024;
  assert.equal(size.shouldOfferChoice('Rapor.xlsx', 4 * MB), false);
  assert.equal(size.shouldOfferChoice('Rapor.xlsx', size.PROMPT_MIN_BYTES), true);
  assert.equal(size.shouldOfferChoice('Rapor.XLSX', 12 * MB), true);
  assert.equal(size.shouldOfferChoice('Rapor.csv', 12 * MB), false);
  assert.equal(size.shouldOfferChoice('Sunum.pptx', 12 * MB), false);
  assert.equal(size.EMAIL_LIMIT_BYTES, Math.floor(9.5 * MB));
  assert.equal(size.formatBytes(14.24 * MB, 'tr'), '14,2 MB');
  assert.equal(size.formatBytes(14.24 * MB, 'en'), '14.2 MB');
});

test('Excel indirme yolları ortak boyut seçimine bağlıdır', () => {
  const index = read('public/index.html');
  assert.ok(index.indexOf('excel-export-size.js') > index.indexOf('excel-date-utils.js'), 'modül tarih kancasından sonra yüklenir');
  assert.ok(index.indexOf('excel-export-size.js') < index.indexOf('app-main.js'), 'modül app-main öncesinde hazırdır');
  const perf = read('public/perf-runtime.js');
  assert.match(perf, /BLExcelExportSize\.installSheetJsHook\(global\.XLSX\)/);
  const app = read('public/app-main.js');
  assert.match(app, /function kolDownloadBuffer\(buffer,name,mime='application\/octet-stream'\)\{\n\s*if\(window\.BLExcelExportSize&&window\.BLExcelExportSize\.isWorkbookName\(name\)\)return window\.BLExcelExportSize\.deliver\(buffer,name\);/);
  for (const [rel, pattern] of [
    ['public/quotations.js', /BLExcelExportSize/],
    ['public/backlog-plan-actual.js', /BLExcelExportSize/],
    ['public/intake.js', /BLExcelExportSize/],
  ]) assert.match(read(rel), pattern, rel);
  // Koleksiyon Excel'i ve kuralları/grafikli SheetJS çıktısı ortak teslim yolundan geçer.
  assert.doesNotMatch(app, /url=URL\.createObjectURL\(blob\),a=document\.createElement\('a'\);\n\s*a\.href=url;a\.download=name;/);
  assert.match(app, /BLExcelExportSize\.deliver\(blob,filename\)/);
});

test('e-posta taslağı kuralı: Excel yalnız ekler sınırı aşınca sıkıştırılır', () => {
  const MB = 1024 * 1024;
  assert.equal(typeof size.compressForEmail, 'function');
  assert.equal(size.needsEmailCompression(0, 20 * MB), false, 'Excel eki yoksa sıkıştırılacak Excel yok');
  assert.equal(size.needsEmailCompression(3 * MB, 4 * MB), false, 'toplam sığıyorsa Excel orijinal kalır');
  assert.equal(size.needsEmailCompression(3 * MB, 7 * MB), true, 'model dosyalarıyla birlikte sınır aşılıyor');
  assert.equal(size.needsEmailCompression(12 * MB, 0), true, 'Excel tek başına sınırı aşıyor');
  assert.equal(size.needsEmailCompression(size.EMAIL_LIMIT_BYTES, 0), true, 'sınıra eşit dosya da sığmaz');
});

test('fiyatlama ve genel e-posta taslakları Excel ekini e-posta sürümüne sığdırır', () => {
  const app = read('public/app-main.js');
  // Taslak planlayıcısı ile Excel sıkıştırma kuralı aynı 9,5 MB sınırını kullanır.
  assert.match(app, /const PRICING_ATTACHMENT_LIMIT_BYTES = Math\.floor\(9\.5 \* 1024 \* 1024\)/);
  assert.equal(size.EMAIL_LIMIT_BYTES, Math.floor(9.5 * 1024 * 1024));
  const start = app.indexOf('async function pricingPrepareAttachmentPlans(');
  const body = app.slice(start, app.indexOf('\n}\n', start));
  assert.match(body, /const size=window\.BLExcelExportSize,/);
  assert.match(body, /size\.needsEmailCompression\(excelBytes,otherBytes\)/);
  // Ham boyut aşıyorsa önce ORİJİNAL Excel yalnız kayıpsız yollarla (GZIP/ZIP) denenir;
  // sığarsa Excel'e dokunulmaz. Kayıplı küçültme/bölme gerekiyorsa Excel sıkıştırılır.
  assert.match(body, /return \[await pricingPrepareAttachmentPlan\(workbook,fileEntries,rows,\{losslessOnly:true,losslessCache\}\)\];/);
  assert.match(body, /if\(!pricingIsAttachmentFitError\(err\)\)throw err;/);
  assert.match(body, /emailWorkbook=await pricingFitWorkbookForEmail\(workbook\);/);
  assert.ok(body.indexOf('losslessOnly:true') < body.indexOf('pricingFitWorkbookForEmail('), 'kayıpsız deneme sıkıştırmadan önce');
  assert.match(body, /pricingPrepareMultipartAttachmentPlans\(emailWorkbook,fileEntries,rows\)/);
  const fit = app.slice(app.indexOf('async function pricingFitWorkbookForEmail('));
  assert.match(fit.slice(0, 1200), /BLExcelExportSize\.compressForEmail\(workbook\.buffer\)/);
  // Kayıpsız kipte planlayıcı model görsel/PDF'lerini kayıplı küçültmeye başlamadan durur.
  const planner = app.slice(app.indexOf('async function pricingPrepareAttachmentPlan('), app.indexOf('async function pricingPrepareMultipartAttachmentPlans('));
  assert.match(planner, /async function pricingPrepareAttachmentPlan\(workbook,fileEntries,rows,options=\{\}\)/);
  const lossyGuard = planner.indexOf("err.code='PRICING_LOSSY_REQUIRED'");
  assert.ok(lossyGuard > 0 && lossyGuard < planner.indexOf('pricingBuildCompressor(item)'), 'kayıplı kontrol kompresör kurulmadan önce');
  assert.match(app, /function pricingIsAttachmentFitError\(err\)\{[^\n]*PRICING_LOSSY_REQUIRED/);
  // Kayıpsız deneme ile asıl planlama aynı GZIP/ZIP sonucunu paylaşır (iş tekrarlanmaz).
  assert.match(planner, /await pricingLosslessOnce\(options\.losslessCache,fixed\[i\]\.source,\(\)=>pricingGzipFile\(fixed\[i\]\.source\)\)/);
  assert.match(planner, /await pricingLosslessOnce\(options\.losslessCache,'zip:'\+/);
  assert.match(body, /const losslessCache=new Map\(\);/);
  // Sıkışmayan dosyalarda boşuna tam GZIP denemesi yapılmaz: örnek tabanlı ön tahmin.
  assert.match(body, /const estimated=await pricingEstimateLosslessBytes\(fileEntries\);/);
  assert.match(body, /if\(excelBytes<PRICING_ATTACHMENT_LIMIT_BYTES&&!size\.needsEmailCompression\(excelBytes,estimated\)\)/);
  const estimate = app.slice(app.indexOf('async function pricingEstimateLosslessBytes('));
  assert.match(estimate.slice(0, 1400), /PRICING_LOSSLESS_SAMPLE_BYTES/);
  assert.match(estimate.slice(0, 1400), /directAttachment/);
  assert.match(body, /\{losslessOnly:true,losslessCache\}/);
  assert.match(body, /pricingPrepareAttachmentPlan\(emailWorkbook,fileEntries,rows,\{losslessCache\}\)/);
  // Sonuç penceresi sıkıştırmayı TR/EN bildirir; ayrı Excel bağlantısı orijinal kitabı verir.
  assert.match(app, /excelEmailCompression\?`[^`]*e-posta için sıkıştırıldı/);
  assert.match(app, /data\.excelDownloadUrl=URL\.createObjectURL\(new Blob\(\[workbook\.buffer\]/);
  assert.match(read('public/user-management.js'), /BLExcelExportSize/);
});
