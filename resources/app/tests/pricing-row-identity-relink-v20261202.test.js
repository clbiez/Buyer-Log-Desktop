'use strict';

/* FİYAT MASASI — KOPUK SATIR KİMLİĞİ (v2026-12-02).

   Kullanıcı: "Silip sonradan geri aldığım modellerin görselleri ve bazı detayları
   Fiyat Masası'nda gelmiyor." Kök neden: Koleksiyon geri dönüşüm kutusundan geri
   yükleme satıra her zaman YENİ kimlik veriyordu; teklif satırı eski rowId'yi
   tuttuğu için Koleksiyon satırı bulunamıyor, görsel / ürün tanımı (yalnız
   Koleksiyon'dan okunur) boş kalıyor ve Koleksiyon'a fiyat yansıtma kopuyordu.

   Düzeltme: (1) kutudan geri yükleme eski kimliği boştaysa korur; (2) kimlik
   tutmazsa teklif satırı Koleksiyon satırını TEKİL model kimliğiyle bulur
   (sipariş kodu → PLM ID + renk kodu → model kodu + renk). Belirsizlikte ve
   kimliğin başka modele verildiği çelişkide bağ kurulmaz. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const QUOTES = fs.readFileSync(path.join(__dirname, '..', 'public', 'quotations.js'), 'utf8');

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

function finder(rows, { cached = false } = {}) {
  const body = [
    "const qNorm=v=>String(v==null?'':v).trim();",
    'const qRowCollections=new WeakMap();',
    'const qLineOwnerId=()=>"u1";',
    'const qRowsForOwner=()=>scope;',
    `const qCollectionRead=${cached ? '{owners:new Map()}' : 'null'};`,
    ...['qIdentityPart', 'qIdentityKeys', 'qRowIdentityKeys', 'qLineIdentityKeys', 'qIdentityIndex', 'qMatchByIdentity', 'qRowContradicts', 'qFindCollectionRow'].map(name => functionSource(QUOTES, name)),
    'return qFindCollectionRow;',
  ].join('\n');
  const scope = { rows, idOf: row => row.id };
  // eslint-disable-next-line no-new-func
  return new Function('scope', body)(scope);
}

const line = extra => ({ id: 'l1', rowId: 7, orderCode: '', plmId: 'PLM-7', modelCode: 'BRAWLS-1-YD', colourCode: '001', colour: 'Black', ...extra });

for (const cached of [false, true]) {
  const mode = cached ? 'okuma önbelleği' : 'doğrudan';
  test(`${mode}: kimlik tutarsa doğrudan bağ; kutudan yeni kimlikle dönen satır PLM ID + renk koduyla bulunur`, () => {
    const restored = { id: 99, plmId: 'PLM-7', modelKod: 'BRAWLS-1-YD', colourCode: '001', colour: 'Black' };
    const other = { id: 8, plmId: 'PLM-8', modelKod: 'FORMULA-1-YI', colourCode: '001' };
    assert.equal(finder([other, restored], { cached })(line()), restored, 'rowId 7 yok: model kimliğiyle bulunur');
    const exact = { id: 7, plmId: 'PLM-7', modelKod: 'BRAWLS-1-YD', colourCode: '001' };
    assert.equal(finder([restored, exact], { cached })(line()), exact, 'kimlik tutuyorsa her zaman o satır');
    // Sunucu teklif satırında renk kodunu saklamaz (yalnız renk adı): Koleksiyon satırı kod + ad taşısa da bulunur.
    const serverShape = line({ colourCode: undefined, colour: 'Black' });
    assert.equal(finder([other, restored], { cached })(serverShape), restored);
  });

  test(`${mode}: PLM ID yoksa model kodu + renkle; belirsiz eşleşmede bağ kurulmaz`, () => {
    const a = { id: 50, plmId: '', modelKod: 'FORMULA-1-YI', colour: 'Navy' };
    const ln = line({ plmId: '', modelCode: 'formula-1-yi', colourCode: '', colour: 'NAVY' });
    assert.equal(finder([a], { cached })(ln), a, 'büyük/küçük harf duyarsız tekil eşleşme');
    const twin = { id: 51, plmId: '', modelKod: 'FORMULA-1-YI', colour: 'Navy' };
    assert.equal(finder([a, twin], { cached })(ln), null, 'aynı model+renk iki satırda: yanlış satıra bağlanmaz');
    assert.equal(finder([a], { cached })(line({ plmId: '', modelCode: 'FORMULA-1-YI', colourCode: '', colour: '' })), null, 'renk bilgisi yoksa model koduyla tahmin yapılmaz');
  });

  test(`${mode}: kimlik başka modele verilmişse (PLM ID ve model kodu birlikte çelişir) o satır kullanılmaz`, () => {
    const stranger = { id: 7, plmId: 'PLM-X', modelKod: 'OTHER-MODEL', colourCode: '001' };
    const restored = { id: 99, plmId: 'PLM-7', modelKod: 'BRAWLS-1-YD', colourCode: '001' };
    assert.equal(finder([stranger, restored], { cached })(line()), restored);
    assert.equal(finder([stranger], { cached })(line()), null, 'eşleşen satır yoksa yanlış satıra düşmez');
    // Yalnız biri çelişiyorsa (ör. PLM ID sonradan girilmiş) kimlik bağı korunur.
    const renamed = { id: 7, plmId: 'PLM-NEW', modelKod: 'BRAWLS-1-YD', colourCode: '001' };
    assert.equal(finder([renamed], { cached })(line()), renamed);
  });
}

test('Koleksiyon teklif göstergesi de aynı kuralı kullanır (kutudan dönen modelde teklif sayısı kaybolmaz)', () => {
  const index = functionSource(QUOTES, 'collectionQuoteIndex');
  assert.match(index, /if\(row&&qRowContradicts\(row,line\)\)row=null;/);
  assert.match(index, /row=qMatchByIdentity\(entryScope\.identity,line\)/);
});

/* Codex incelemesi (PR #1325): güncel kayıt kararı da çözümlenmiş Koleksiyon satırını kullanmalı. Eski kayıt
   rowId 7 (kutudan yeni kimlikle dönmeden önceki), yeni kayıt rowId 99 tutuyorsa ikisi AYNI modeldir; yoksa
   eski kayıt da "güncel" sayılıp Koleksiyon fiyatını/onayını ezer ve analiz iki kez sayar. Üreticisiz açılan
   en yeni kayıt (req.models) da modeli içerir. */
function currentHarness(rows, requests) {
  const body = [
    "const qNorm=v=>String(v==null?'':v).trim();",
    'const qValidPrice=v=>String(v).trim()!==""&&Number.isFinite(Number(String(v).replace(",",".")));',
    'const qRowCollections=new WeakMap();const qLineOwnerId=()=>"u1";',
    'const scope={rows,idOf:row=>row.id};const qRowsForOwner=owner=>owner==="u1"?scope:null;',
    'let qCollectionRead=null;',
    'const qState={requests};const qLoad=()=>qState;',
    'let qStateVersion=0,qCurrentIndexCache={version:-1,rows:null,rowCount:-1,map:null,keys:null};',
    ...['qWithCollectionRead', 'qIdentityPart', 'qIdentityKeys', 'qRowIdentityKeys', 'qLineIdentityKeys', 'qIdentityIndex', 'qMatchByIdentity', 'qRowContradicts', 'qFindCollectionRow',
      'qResolveCurrentKey', 'qCurrentKey', 'qRequestStamp', 'qCurrentLineIndex', 'qCurrentIndexShape', 'qSameIndexShape', 'qIsCurrentLine', 'qPreviousOffer'].map(name => functionSource(QUOTES, name)),
    'return {qIsCurrentLine,qPreviousOffer,bump:()=>{qStateVersion++;}};',
  ].join('\n');
  // eslint-disable-next-line no-new-func
  return new Function('rows', 'requests', body)(rows, requests);
}
const offer = (id, rowId, extra = {}) => ({ id, modelKey: `kol:${rowId}`, rowId, plmId: 'PLM-7', modelCode: 'BRAWLS-1-YD', colour: 'Black', manufacturer: 'ACME', price: '10', approved: false, dropped: false, ...extra });
const quotation = (id, createdAt, items, extra = {}) => ({ id, ownerId: 'u1', source: 'collection', createdAt, items, models: [], ...extra });

test('yeniden bağlanan model: eski kayıt (rowId 7) ile yeni kayıt (rowId 99) aynı modeldir; yalnız yeni kayıt güncel', () => {
  const rows = [{ id: 99, plmId: 'PLM-7', modelKod: 'BRAWLS-1-YD', colourCode: '001', colour: 'Black' }];
  const r1 = quotation('r1', '2026-11-01T10:00:00Z', [offer('a', 7, { price: '10', approved: true })]);
  const r2 = quotation('r2', '2026-12-01T10:00:00Z', [offer('b', 99, { price: '8' })]);
  const q = currentHarness(rows, [r1, r2]);
  assert.equal(q.qIsCurrentLine(r1, r1.items[0]), false, 'eski kayıt Koleksiyon\'u ezemez');
  assert.equal(q.qIsCurrentLine(r2, r2.items[0]), true);
  assert.equal(q.qPreviousOffer('u1', { rowId: 99, plmId: 'PLM-7', modelCode: 'BRAWLS-1-YD', colour: 'Black' }, 'acme').line.id, 'b');
});

test('silinmiş modelin numarası başka canlı modelle karışmaz (x: ve r: ad alanları ayrı)', () => {
  const rows = [{ id: 7, plmId: 'PLM-X', modelKod: 'OTHER', colourCode: '009', colour: 'Red' }];
  const gone = quotation('r1', '2026-12-01T10:00:00Z', [offer('a', 7)]);
  const live = quotation('r0', '2026-11-01T10:00:00Z', [offer('b', 7, { plmId: 'PLM-X', modelCode: 'OTHER', colour: 'Red' })]);
  const q = currentHarness(rows, [live, gone]);
  assert.equal(q.qIsCurrentLine(live, live.items[0]), true, 'canlı model, silinmiş başka modelin daha yeni kaydıyla geçmişe düşmez');
  assert.equal(q.qIsCurrentLine(gone, gone.items[0]), true);
});

test('üreticisiz açılan en yeni kayıt (req.models) modeli içerir: eski kayıt geçmiş olur', () => {
  const rows = [{ id: 99, plmId: 'PLM-7', modelKod: 'BRAWLS-1-YD', colourCode: '001', colour: 'Black' }];
  const r1 = quotation('r1', '2026-11-01T10:00:00Z', [offer('a', 99, { approved: true })]);
  const requests = [r1];
  const q = currentHarness(rows, requests);
  assert.equal(q.qIsCurrentLine(r1, r1.items[0]), true);
  requests.push(quotation('r2', '2026-12-01T10:00:00Z', [], { models: [{ modelKey: 'kol:99', rowId: 99, plmId: 'PLM-7', modelCode: 'BRAWLS-1-YD', colour: 'Black' }] }));
  q.bump();
  assert.equal(q.qIsCurrentLine(r1, r1.items[0]), false);
  assert.equal(q.qPreviousOffer('u1', { rowId: 99 }, 'ACME'), null, 'güncel kayıtta teklif yok: Koleksiyon değerine düşülür');
});

test('Koleksiyon satırları değişince (ör. kutudan geri yükleme) güncel kayıt indeksi yeniden kurulur', () => {
  const src = functionSource(QUOTES, 'qCurrentLineIndex');
  assert.match(src, /cache\.rows===rows&&cache\.rowCount===rowCount/);
  assert.match(src, /\[\.\.\.\(req\.items\|\|\[\]\),\.\.\.\(req\.models\|\|\[\]\)\]/);
  assert.match(src, /qWithCollectionRead\(build\)/);
});

test('fiyat girişi (sürüm artışı) güncel kayıt indeksini yeniden kurmaz; yeni kayıt/satır kurar', () => {
  const rows = [{ id: 99, plmId: 'PLM-7', modelKod: 'BRAWLS-1-YD', colourCode: '001', colour: 'Black' }];
  const r1 = quotation('r1', '2026-11-01T10:00:00Z', [offer('a', 99)]);
  const requests = [r1];
  const q = currentHarness(rows, requests);
  assert.equal(q.qIsCurrentLine(r1, r1.items[0]), true);
  r1.items[0].price = '9'; q.bump();
  assert.equal(q.qIsCurrentLine(r1, r1.items[0]), true);
  requests.push(quotation('r2', '2026-12-01T10:00:00Z', [offer('b', 99)])); q.bump();
  assert.equal(q.qIsCurrentLine(r1, r1.items[0]), false, 'yeni kayıt indeksi yeniden kurdu');
  // Yapı aynıysa (talep, satır dizisi/sayısı, açılış zamanı, sahip) yeniden kurulum atlanır.
  const src = functionSource(QUOTES, 'qCurrentLineIndex');
  assert.match(src, /qSameIndexShape\(cache\.shape,shape\)\)\{cache\.version=qStateVersion;return cache\.map;\}/);
  assert.match(functionSource(QUOTES, 'qCurrentIndexShape'), /out\.push\(req,req\.items,\(req\.items\|\|\[\]\)\.length,req\.models,\(req\.models\|\|\[\]\)\.length,req\.createdAt,req\.ownerId,req\.origin\)/);
});
