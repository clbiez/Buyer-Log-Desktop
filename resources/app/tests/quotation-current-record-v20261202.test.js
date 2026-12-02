'use strict';

/* GÜNCEL KAYIT KURALI + ÖNCEKİ TEKLİFİN TAŞINMASI (v2026-12-02).

   Turlar kaldırıldı. Bir modelin GÜNCEL kaydı, o modeli içeren en son AÇILAN
   (createdAt|id) Koleksiyon fiyat talebidir (model bazında; onay da kayıt içinde
   tek olduğundan bir model için Koleksiyon'a yalnız tek kayıt fiyat+onay yazar).
   Koleksiyon'dan elle giriş kovası (origin=manual-collection) karara katılmaz.
   - Yeni kayıt açılırken hücrenin güncel fiyatı yeni kayda taşınır (carriedFrom).
   - Yeni kayıttaki revizyon eski kaydı değiştirmez; eski kayıt fiyat geçmişidir.
   - Eski kayıttaki düzenleme Koleksiyon'u değiştirmez (qWritePriceToCollection).
   - Analiz yalnız güncel satırları sayar; masada eski satır "GEÇMİŞ", taşınan
     ve revize edilmemiş fiyat "ÖNCEKİ" etiketi taşır. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'public');
const QUOTES = fs.readFileSync(path.join(ROOT, 'quotations.js'), 'utf8');
const DESK = fs.readFileSync(path.join(ROOT, 'pricing-desk.js'), 'utf8');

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

function harness(requests) {
  const body = [
    "const qNorm=v=>String(v==null?'':v).trim();",
    'const qValidPrice=v=>Number.isFinite(Number(String(v).replace(",",".")))&&String(v).trim()!=="";',
    'const qState={requests};const qLoad=()=>qState;',
    'let qStateVersion=0,qCurrentIndexCache={version:-1,rows:null,rowCount:-1,map:null,keys:null};',
    // Koleksiyon yüklü değil: model kimliği ham rowId (x:) ad alanında kalır.
    'const qFindCollectionRow=()=>null;const qRowsForOwner=()=>null;const qWithCollectionRead=read=>read();',
    ...['qResolveCurrentKey', 'qCurrentKey', 'qRequestStamp', 'qCurrentLineIndex', 'qCurrentIndexShape', 'qSameIndexShape', 'qIsCurrentLine', 'qNewerRequestFor', 'qPreviousOffer', 'qNormalizeCarried'].map(name => functionSource(QUOTES, name)),
    'return {qIsCurrentLine,qNewerRequestFor,qPreviousOffer,qNormalizeCarried,bump:()=>{qStateVersion++;}};',
  ].join('\n');
  // eslint-disable-next-line no-new-func
  return new Function('requests', body)(requests);
}
const line = (id, rowId, manufacturer, price, extra = {}) => ({ id, modelKey: `kol:${rowId}`, rowId, manufacturer, price, approved: false, dropped: false, ...extra });
const request = (id, createdAt, items, extra = {}) => ({ id, ownerId: 'u1', source: 'collection', createdAt, items, ...extra });

test('güncel kayıt: modeli içeren en son açılan kayıt; eski kayıt yalnız geçmiş', () => {
  const oldReq = request('r1', '2026-11-01T10:00:00Z', [line('a', 1, 'ACME', '10'), line('b', 2, 'ACME', '7')]);
  const newReq = request('r2', '2026-12-01T10:00:00Z', [line('c', 1, 'acme', '9')]);
  const q = harness([oldReq, newReq]);
  assert.equal(q.qIsCurrentLine(oldReq, oldReq.items[0]), false, 'r1/ACME/1 artık geçmiş');
  assert.equal(q.qIsCurrentLine(newReq, newReq.items[0]), true, 'yeni kayıt güncel');
  assert.equal(q.qIsCurrentLine(oldReq, oldReq.items[1]), true, 'yeni kayıtta olmayan model eski kayıtta güncel kalır');
  assert.equal(q.qNewerRequestFor(oldReq, oldReq.items[0]).id, 'r2');
  assert.equal(q.qNewerRequestFor(newReq, newReq.items[0]), null);
  // Fiyat talebi dışı (CP) kayıtlar kurala girmez.
  const cp = { id: 'cp', source: 'cp', items: [line('x', 1, 'ACME', '1')] };
  assert.equal(q.qIsCurrentLine(cp, cp.items[0]), true);
});

test('model bazında karar: yeni kayıt modeli yalnız BETA ile içerse de eski kaydın ACME onayı Koleksiyon onayını geri almaz', () => {
  const r1 = request('r1', '2026-11-01T10:00:00Z', [line('a', 5, 'ACME', '10', { approved: true })]);
  const r2 = request('r2', '2026-12-01T10:00:00Z', [line('b', 5, 'BETA', '9', { approved: true })]);
  const q = harness([r1, r2]);
  assert.equal(q.qIsCurrentLine(r1, r1.items[0]), false, 'r1 bu model için geçmiş: tek model iki güncel onay taşıyamaz');
  assert.equal(q.qIsCurrentLine(r2, r2.items[0]), true);
  assert.equal(q.qPreviousOffer('u1', { rowId: 5 }, 'ACME'), null, 'güncel kayıtta ACME yok: Koleksiyon değerine düşülür');
  assert.equal(q.qPreviousOffer('u1', { rowId: 5 }, 'beta').line.id, 'b', 'üretici adı büyük/küçük harf duyarsız eşleşir');
});

test('Koleksiyon elle giriş kovası güncel kayıt kararına katılmaz', () => {
  const r1 = request('r1', '2026-11-01T10:00:00Z', [line('a', 1, 'ACME', '10')]);
  const manual = request('m', '2026-12-01T10:00:00Z', [line('mm', 1, 'BETA', '12')], { origin: 'manual-collection' });
  const q = harness([r1, manual]);
  assert.equal(q.qIsCurrentLine(r1, r1.items[0]), true, 'elle giriş, quotation kaydını geçmişe düşürmez');
  assert.equal(q.qIsCurrentLine(manual, manual.items[0]), false, 'kova satırı gerçek kayıt varken Koleksiyon yazmaz (Koleksiyon zaten doğrudan yazıldı)');
  const only = request('m2', '2026-12-01T10:00:00Z', [line('x', 9, 'ACME', '3')], { origin: 'manual-collection' });
  assert.equal(harness([only]).qIsCurrentLine(only, only.items[0]), true, 'modeli içeren gerçek kayıt yoksa kova satırı serbest');
});

test('aynı createdAt: id kararlı ikinci anahtardır; sonuç girdi sırasına bağlı değil', () => {
  const a = request('r-a', '2026-12-01T10:00:00Z', [line('a', 1, 'ACME', '10')]);
  const b = request('r-b', '2026-12-01T10:00:00Z', [line('b', 1, 'ACME', '11')]);
  for (const order of [[a, b], [b, a]]) {
    const q = harness(order);
    assert.equal(q.qIsCurrentLine(b, b.items[0]), true);
    assert.equal(q.qIsCurrentLine(a, a.items[0]), false);
  }
});

test('önceki teklif: hücrenin güncel ve geçerli fiyatı taşınır; drop/boş fiyat taşınmaz', () => {
  const r1 = request('r1', '2026-11-01T10:00:00Z', [line('a', 1, 'ACME', '10'), line('b', 2, 'ACME', '8', { dropped: true }), line('c', 3, 'ACME', '')]);
  const r2 = request('r2', '2026-11-15T10:00:00Z', [line('d', 1, 'ACME', '9.5')]);
  const q = harness([r1, r2]);
  const prev = q.qPreviousOffer('u1', { rowId: 1 }, 'ACME');
  assert.equal(prev.req.id, 'r2', 'en son kayıttaki revize fiyat taşınır, ilk fiyat değil');
  assert.equal(prev.line.price, '9.5');
  assert.equal(q.qPreviousOffer('u1', { rowId: 2 }, 'ACME'), null, 'drop edilmiş teklif taşınmaz');
  assert.equal(q.qPreviousOffer('u1', { rowId: 3 }, 'ACME'), null, 'boş fiyat taşınmaz');
  assert.equal(q.qPreviousOffer('u2', { rowId: 1 }, 'ACME'), null, 'başka sahibin kaydı taşınmaz');
});

test('yeni kayıttaki revizyon eski kaydın fiyatını değiştirmez; önbellek sürüm artışıyla yenilenir', () => {
  const r1 = request('r1', '2026-11-01T10:00:00Z', [line('a', 1, 'ACME', '10')]);
  const requests = [r1];
  const q = harness(requests);
  assert.equal(q.qIsCurrentLine(r1, r1.items[0]), true);
  const prev = q.qPreviousOffer('u1', { rowId: 1 }, 'ACME');
  const r2 = request('r2', '2026-12-01T10:00:00Z', [line('n', 1, 'ACME', prev.line.price, { carriedFrom: { requestId: prev.req.id, lineId: prev.line.id, price: prev.line.price, source: 'quotation' } })]);
  requests.push(r2); q.bump();
  r2.items[0].price = '8.75';
  assert.equal(r1.items[0].price, '10', 'eski kayıt aynen kalır');
  assert.equal(q.qIsCurrentLine(r1, r1.items[0]), false);
  assert.equal(q.qIsCurrentLine(r2, r2.items[0]), true);
  assert.equal(q.qPreviousOffer('u1', { rowId: 1 }, 'ACME').line.price, '8.75', 'sonraki kayıt revize fiyatı devralır');
});

test('carriedFrom normalize: fiyatsız/geçersiz kayıt düşer, kaynak yalnız quotation|collection', () => {
  const q = harness([]);
  assert.equal(q.qNormalizeCarried(null), null);
  assert.equal(q.qNormalizeCarried({ price: '' }), null);
  const kept = q.qNormalizeCarried({ requestId: 'r1', lineId: 'a', price: '10', at: '2026-11-01', source: 'weird' });
  assert.equal(kept.price, '10');
  assert.ok(['quotation', 'collection'].includes(kept.source));
});

test('kaynak sözleşmesi: Koleksiyon yazımı, yansıtma, Koleksiyon indeksi ve yeni kayıt tohumlaması güncel kayıt kuralını kullanır', () => {
  assert.match(functionSource(QUOTES, 'qWritePriceToCollection'), /if\(!qIsCurrentLine\(req,line\)\)return false;/);
  assert.match(functionSource(QUOTES, 'qProjectForeignLineEdits'), /qIsCurrentLine\(req,item\)/);
  assert.match(functionSource(QUOTES, 'collectionQuoteIndex'), /qIsCurrentLine\(req,line\)/);
  // Bağımsız inceleme bulguları: onay, Koleksiyon'dan elle giriş, silme uzlaştırması ve yeni üretici satırı.
  assert.match(functionSource(QUOTES, 'qToggleApproval'), /qCanProjectToCollection\(req\)&&qIsCurrentLine\(req,line\)/);
  assert.match(functionSource(QUOTES, 'findCollectionLine'), /if\(!qIsCurrentLine\(req,line\)\) return;/);
  assert.match(functionSource(QUOTES, 'qLatestApprovedCollectionLine'), /!qIsCurrentLine\(request,item\)/);
  assert.match(functionSource(QUOTES, 'qLatestCollectionLine'), /const stamp=qRequestStamp\(request\);/);
  assert.match(functionSource(QUOTES, 'qAddManufacturerLines'), /delete line\.carriedFrom;/);
  const at = QUOTES.indexOf('qPreviousOffer(req.ownerId,base,m.name)'); assert.ok(at > 0);
  const record = QUOTES.slice(at - 120, at + 1200);
  assert.match(record, /src==='collection'&&qCanProjectToCollection\(req\)\?qPreviousOffer/);
  assert.match(record, /carriedFrom/);
  // Açılış sırası = güncellik sırası: aynı milisaniyede açılan kayıtlar rastgele id'ye kalmaz.
  assert.match(functionSource(QUOTES, 'recordRequest'), /const created=qNextCreatedAt\(\)/);
  assert.match(QUOTES, /isCurrentLine:\(req,line\)=>qIsCurrentLine\(req,line\)/);
  assert.match(QUOTES, /newerRequestFor:\(req,line\)=>qNewerRequestFor\(req,line\)/);
});

test('masa: GEÇMİŞ / ÖNCEKİ etiketleri TR+EN; analiz yalnız güncel satırları sayar', () => {
  const cell = functionSource(DESK, 'cellHtml');
  assert.match(cell, /class="pdHistoryTag"/);
  assert.match(cell, /L\('GEÇMİŞ','HISTORY'\)/);
  assert.match(cell, /class="pdCarriedTag"/);
  assert.match(cell, /L\('ÖNCEKİ','PREVIOUS'\)/);
  assert.match(cell, /Q\(\)\?\.isCurrentLine\?\.\(req,line\)===false/);
  assert.match(functionSource(DESK, 'analysisObservations'), /Q\(\)\?\.isCurrentLine\?\.\(req,line\)===false\)return;/);
  // Etiketler hover'a bağlı üst alanda değil, kalıcı işaret olarak hücrede; yerinde yamada da yenilenir
  // (revize edilen fiyatın ÖNCEKİ etiketi tam çizim beklemeden kalkar).
  assert.doesNotMatch(cell, /<div class="pdCellTop">\$\{historyTag\}/);
  assert.match(cell, /\$\{historyTag\}\$\{carriedTag\}/);
  assert.match(DESK, /next\.querySelectorAll\(':scope>\.pdApprovedMark,:scope>\.pdHistoryTag,:scope>\.pdCarriedTag'\)\.forEach\(node=>td\.appendChild\(node\)\)/);
});
