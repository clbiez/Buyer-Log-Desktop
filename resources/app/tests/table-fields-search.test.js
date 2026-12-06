'use strict';

/* Alanlar çekmecesi — ana başlıkların üstünde tek genel arama kutusu.
   Korunan davranışlar:
   - Arama büyük/küçük harf ve Türkçe karakterden bağımsızdır (İ/ı/ş/ğ/ü/ö/ç).
   - Sütun adı eşleşirse yalnız eşleşen sütunlar görünür ve başlık açılır.
   - Ana başlık adı eşleşirse başlığın tüm sütunları görünür; açık/kapalı durumu
     kullanıcının seçimidir.
   - Eşleşme yoksa başlık gizlenir; boş arama hiçbir şeyi süzmez.
   - Arama DOM'u yeniden çizmeden süzer (yazarken odak kaybolmaz), sorgu yeniden
     çizimde korunur, çekmece her açılışta boş aramayla başlar. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public/app-main.js'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} bulunmalı`);
  const open = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`${name} kapanmıyor`);
}

const ctx = vm.createContext({});
vm.runInContext(`${extractFunction(APP, 'tableFieldsSearchFold')}\n${extractFunction(APP, 'tableFieldsSearchPlan')}`, ctx);

const ENTRIES = [
  { group: 'Model Detayları', label: 'Model Details', columns: [{ key: 'Season', label: 'Season' }, { key: 'C.Code', label: 'Colour Code' }, { key: 'Colour', label: 'Colour' }] },
  { group: 'Fiyatlandırma', label: 'Pricing', columns: [{ key: 'FOB', label: 'FOB ($)' }] },
  { group: 'Lisans Detayları', label: 'Lisans Detayları', columns: [{ key: 'Licensor', label: 'Lisansör' }, { key: 'İşlem', label: 'İŞLEM TÜRÜ' }] },
];

test('arama metni büyük/küçük harf ve Türkçe karakterden bağımsız katlanır', () => {
  assert.equal(ctx.tableFieldsSearchFold('  İŞLEM Türü '), 'islem turu');
  assert.equal(ctx.tableFieldsSearchFold('ılık ĞÇÖ'), 'ilik gco');
  assert.equal(ctx.tableFieldsSearchFold(null), '');
});

test('boş arama süzmez', () => {
  assert.equal(ctx.tableFieldsSearchPlan(ENTRIES, '   '), null);
});

test('sütun adı eşleşirse yalnız eşleşen sütunlar görünür ve başlık açılır', () => {
  const plan = plain(ctx.tableFieldsSearchPlan(ENTRIES, 'colour'));
  assert.deepEqual(plan['Model Detayları'], { visible: true, open: true, keys: ['C.Code', 'Colour'] });
  assert.deepEqual(plan['Fiyatlandırma'], { visible: false, open: false, keys: [] });
  assert.deepEqual(plan['Lisans Detayları'], { visible: false, open: false, keys: [] });
});

test('ana başlık adı eşleşirse tüm sütunları görünür, açık durumu zorlanmaz', () => {
  const plan = plain(ctx.tableFieldsSearchPlan(ENTRIES, 'pric'));
  assert.deepEqual(plan['Fiyatlandırma'], { visible: true, open: false, keys: ['FOB'] });
});

test('Türkçe karakter yazmadan Türkçe sütun bulunur', () => {
  const plan = plain(ctx.tableFieldsSearchPlan(ENTRIES, 'islem'));
  assert.deepEqual(plan['Lisans Detayları'], { visible: true, open: true, keys: ['İşlem'] });
  const byGroup = plain(ctx.tableFieldsSearchPlan(ENTRIES, 'LISANS'));
  assert.deepEqual(byGroup['Lisans Detayları'], { visible: true, open: true, keys: ['Licensor', 'İşlem'] });
});

test('çekmece arama kutusunu ana başlıkların üstünde, TR/EN ve yeniden çizimsiz süzmeyle kurar', () => {
  const render = extractFunction(APP, 'renderTableFieldsMenu');
  const search = render.indexOf('data-table-fields-search');
  assert.ok(search > 0, 'arama kutusu çizilmeli');
  assert.ok(search < render.indexOf('tableFieldsGridHead'), 'arama kutusu başlık listesinin üstünde olmalı');
  assert.match(render, /en\?'Search columns or headings…':'Sütun veya başlık ara…'/);
  assert.match(render, /addEventListener\('input',[^]*?tableFieldsQuery\[tableKey\][^]*?applyTableFieldsSearch\(menu,tableKey\)/);
  assert.match(render, /applyTableFieldsSearch\(menu,tableKey\);/);
  const apply = extractFunction(APP, 'applyTableFieldsSearch');
  assert.match(apply, /if\(!tableFieldsSearchFold\(tableFieldsQuery\[tableKey\]\)&&menu\.dataset\.searchActive!=='1'\)return;/, 'boş aramada DOM geçişi yapılmamalı');
  const open = extractFunction(APP, 'openTableFieldsMenu');
  assert.match(open, /delete tableFieldsQuery\[tableKey\]/);
});
