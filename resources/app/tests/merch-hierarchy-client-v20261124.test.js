'use strict';

/* İstemci: BLMerchHierarchy filtre listelerinde kodun altına MMYG adı ve Marka
   Müdürlüğünü yazar; filtre değeri ham kod kalır. Bütün filtre yüzeyleri aynı
   modülü kullanır (paralel kopya yok). DOM'a bağlı süsleme gerçek uygulamada
   doğrulanır; burada saf fonksiyonlar ve yüzey bağlantıları sabitlenir. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

global.BLCanonicalFields = require('../public/canonical-fields.js');
const M = require('../public/merch-hierarchy.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');

const DATA = {
  version: 1, builtAt: '2026-11-24T00:00:00.000Z', columns: { name: true, directorate: true }, conflicts: [],
  mag: { CU4E: { mmyg: 'CUW4', directorate: '', rows: 3 }, CU4C: { mmyg: 'CUW4', directorate: '', rows: 1 }, OLD1: { mmyg: 'ST9', directorate: 'JOY MARKA DİREKTÖRLÜĞÜ', rows: 1, stale: true } },
  mmyg: { CUW4: { name: 'ERKEK ÇOCUK', directorate: 'ERKEK ÇOCUK (8-14 YAŞ) MARKA DİREKTÖRLÜĞÜ', rows: 4 }, ST9: { name: 'STANDART DIŞI AKSESUAR', directorate: 'JOY MARKA DİREKTÖRLÜĞÜ', rows: 1 } },
};

test('sütun anahtarları ve başlıklar kanonik alana çözülür', () => {
  for (const key of ['MAG', 'Merch Alt Grup Kod', 'mag', 'merch']) assert.equal(M.fieldOf(key), 'mag', key);
  for (const key of ['MMYG', 'Merch Marka Yaş Grup Kod', 'mmyg', 'ageGroup', 'Yaş Grup']) assert.equal(M.fieldOf(key), 'mmyg', key);
  for (const key of ['Marka Müdürlükleri', 'brandDirectorate']) assert.equal(M.fieldOf(key), 'brandDirectorate', key);
  for (const key of ['Sezon', 'Üretici', '', null]) assert.equal(M.fieldOf(key), '', String(key));
});

test('MAG bağlamı MMYG adını ve (MAG düzeyinde boşsa) MMYG müdürlüğünü gösterir; arama adla eşleşir', () => {
  M.setData(DATA);
  const d = M.describe('mag', 'cu4e');
  assert.equal(d.line1, 'CUW4 · ERKEK ÇOCUK');
  assert.equal(d.line2, 'ERKEK ÇOCUK (8-14 YAŞ) MARKA DİREKTÖRLÜĞÜ');
  assert.equal(M.optionText('mag', 'CU4E'), 'CU4E — CUW4 · ERKEK ÇOCUK · ERKEK ÇOCUK (8-14 YAŞ) Md.');
  assert.match(M.searchText('mag', 'CU4E'), /erkek çocuk/);
  assert.equal(M.describe('mag', 'ZZ9').missing, true);
  assert.equal(M.optionText('mag', 'ZZ9'), 'ZZ9', 'eşlemesiz kod olduğu gibi kalır');
  assert.equal(M.describe('mag', 'OLD1').stale, true);
});

test('MMYG ve Marka Müdürlüğü bağlamı', () => {
  M.setData(DATA);
  const mmyg = M.describe('mmyg', 'CUW4');
  assert.equal(mmyg.line1, 'ERKEK ÇOCUK');
  assert.match(mmyg.line2, /2 MAG$/);
  const dir = M.describe('brandDirectorate', 'JOY MARKA DİREKTÖRLÜĞÜ');
  assert.equal(dir.line1, 'MMYG: ST9');
  assert.match(dir.search, /STANDART DIŞI/);
});

test('bağlam HTML kaçışlı ve TR/EN', () => {
  M.setData({ ...DATA, mmyg: { ...DATA.mmyg, CUW4: { name: '<b>X</b>', directorate: '' } } });
  assert.doesNotMatch(M.ctxHtml('mag', 'CU4E'), /<b>X/);
  assert.match(M.ctxHtml('mag', 'NOPE'), /Eşleme yok/);
  global.document = { documentElement: { lang: 'en' } };
  try { assert.match(M.ctxHtml('mag', 'NOPE'), /No mapping/); } finally { delete global.document; }
});

test('açılışta indirme yok: veri yalnız ihtiyaçta ve sürüm değişince istenir', async () => {
  const src = read('merch-hierarchy.js');
  assert.doesNotMatch(src.replace(/function ensure\(\)[\s\S]*?\n  \}/, ''), /fetch\(/, 'fetch yalnız ensure() içinde');
  let calls = 0;
  global.fetch = async () => { calls += 1; return { ok: true, json: async () => DATA }; };
  try {
    M.setData(null);
    await M.ensure(); await M.ensure();
    assert.equal(calls, 1);
    M.noteVersion('v2'); await M.ensure();
    assert.equal(calls, 2, 'yeni yenileme sonrası tekrar istenir');
  } finally { delete global.fetch; }
});

test('bütün filtre yüzeyleri aynı modülü kullanır', () => {
  const surfaces = {
    'app-main.js': [/merchField = isDate \|\| !window\.BLMerchHierarchy/, /window\.BLMerchHierarchy\?\.decorate\?\.\(bodyEl, key\)/, /kolMerchField=window\.BLMerchHierarchy/, /BLMerchHierarchy\?\.noteVersion/, /columnKey: dim,/],
    'oab.js': [/columnKey: descriptor\.key/],
    'detail-drawer.js': [/columnKey:col\.key\|\|key/],
    'quotations.js': [/BLMerchHierarchy\?\.decorate/],
    'lfl.js': [/item:'\.lflDimOption'/, /item:'\.lflCustomCompareOption'/, /item:'\.lflScenarioValueOption'/],
    'pricing-desk.js': [/item:'\.cfpItem'/],
    'price-supplier-analysis.js': [/item:'\.psaMultiOption'/, /BLMerchHierarchy\.searchText/],
    'backlog-plan-actual.js': [/decorateSelect\(select,select\.dataset\.bpaFilter\)/],
    'overview-global-flow.js': [/\['mag','mmyg'\]\.forEach\(key=>window\.BLMerchHierarchy/],
    'data-management-filter.js': [/BLMerchHierarchy\.optionText\(merchField, value\)/, /data-merch-item="\.blvFilterValue"/, /BLMerchHierarchy\?\.decorateAll\?\.\(host\)/, /BLMerchHierarchy\.searchText\(merchField, value\)/],
    'user-management.js': [/function decorateMerch\(/, /decorateMerch\(main\)/],
    'quick-filter-groups.js': [/BLMerchHierarchy\.optionText\(merchField/],
    // Widget filtreleri CP'nin ortak panelini (cfpItem + merch decorate) kullanır; seçili değer düğmesinde hover ipucu.
    'tryd-advantage.js': [/openRemoteValueFilterPanel\(\{/, /columnKey: /, /data-merch-field=/],
    'postfob.js': [/openRemoteValueFilterPanel\(\{/, /columnKey: /, /data-merch-field=/],
    'oab-cube.js': [/openRemoteValueFilterPanel\(\{/, /columnKey: /, /data-merch-field=/],
    'intake.js': [/openRemoteValueFilterPanel\(\{/, /columnKey: /, /data-merch-field=/],
    // Ufuk (Veri Yönetimi) değer listesi ve Backlog genel bakış filtresi.
    'backlog-overview.js': [/merchHay\(entry\)/, /BLMerchHierarchy\?\.decorateAll\?\.\(mount\)/],
  };
  for (const [file, patterns] of Object.entries(surfaces)) {
    const src = read(file);
    for (const pattern of patterns) assert.match(src, pattern, `${file}: ${pattern}`);
  }
  assert.match(read('index.html'), /<script src="merch-hierarchy\.js\?v=__BL_ASSET_VERSION__/);
  assert.match(read('ui-components.css'), /\.blMerchCtx \{[^}]*var\(--ui-text-muted\)/, 'görünüm ortak bileşen dosyasında, renk token üzerinden');
});

test('hover ipucu: tam zincir, tablo çizimine dokunmaz, tek belge dinleyicisi', () => {
  M.setData(DATA);
  const mag = M.tipLines('mag', 'cu4e');
  assert.equal(mag.head, 'CU4E · MAG');
  assert.deepEqual(mag.lines, ['MMYG: CUW4 · ERKEK ÇOCUK', 'Marka Müdürlüğü: ERKEK ÇOCUK (8-14 YAŞ) MARKA DİREKTÖRLÜĞÜ'], 'müdürlük kısaltılmadan');
  const mmyg = M.tipLines('mmyg', 'CUW4');
  assert.equal(mmyg.head, 'CUW4 · ERKEK ÇOCUK');
  assert.match(mmyg.lines.join('|'), /MAG: CU4C, CU4E/);
  assert.deepEqual(M.tipLines('brandDirectorate', 'JOY MARKA DİREKTÖRLÜĞÜ').lines, ['ST9 · STANDART DIŞI AKSESUAR']);
  assert.equal(M.tipLines('mag', 'NOPE'), null, 'eşlemesiz kodda ipucu yok, yerel title kalır');
  assert.equal(M.tipLines('mag', 'OLD1').stale, true);
  const src = read('merch-hierarchy.js'), app = read('app-main.js');
  assert.match(src, /doc\.addEventListener\('pointerover',onOver,\{passive:true\}\)/);
  assert.match(src, /headerCache/, 'başlık çözümü tablo başına önbellekli');
  assert.doesNotMatch(app.slice(app.indexOf('function cellHtml('), app.indexOf('function cellPlainText(')), /BLMerchHierarchy/, 'hücre çizimi değişmedi');
});

test('Ufuk / model alan adları tanınır; Kod\'suz ad sütunları koda eşlenmez', () => {
  for (const key of ['Model Özellikleri · Merch Sub-Group Code', 'Siparis Bilgileri::Merch Sub-Group Code', "'Urun'[Merch Alt Grup Kod]", 'Merch Sub-Group'])
    assert.equal(M.fieldOf(key), 'mag', key);
  for (const key of ['Merch Brand Age Group Code', 'Siparis Bilgileri · Merch Marka Yaş Grup Kod']) assert.equal(M.fieldOf(key), 'mmyg', key);
  assert.equal(M.fieldOf('Siparis Bilgileri · Marka Müdürlükleri'), 'brandDirectorate');
  for (const key of ['Merch Brand Age Group', 'Merch Marka Yaş Grup', 'Model Özellikleri · Season']) assert.equal(M.fieldOf(key), '', key);
  const filter = read('data-management-filter.js'), picker = read('data-management-picker.js');
  assert.match(filter, /function merchFieldOf\(condition, sourceId = context\.sourceId\)/);
  assert.match(filter, /return hint && hint !== String\(value\) \? \{ value, label: value, hint \}/, 'seçicide bağlam ikinci satırda');
  assert.equal((filter.match(/data-merch-value="\$\{esc\(value\)\}"/g) || []).length, 2, 'Basit ve eşli düzenleyici çiplerinde ipucu');
  assert.match(picker, /\$\{entry\.hint \|\| ''\} \$\{entry\.label\}/, 'seçici araması ikinci satırı da tarar');
});

test('"Eşleme yok" nedenini söyler: model listesinde yok ya da model eşlemesi henüz okunmadı', () => {
  M.setData({ ...DATA, master: { builtAt: '2026-11-26T00:00:00Z' } });
  assert.match(M.ctxHtml('mag', 'ZZ9'), /title="Bu kod ASAS modelindeki/);
  M.setData({ ...DATA, master: { builtAt: null } });
  assert.match(M.ctxHtml('mag', 'ZZ9'), /title="Model geneli eşleme henüz okunmadı/);
});
