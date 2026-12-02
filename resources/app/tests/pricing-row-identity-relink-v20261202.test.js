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
