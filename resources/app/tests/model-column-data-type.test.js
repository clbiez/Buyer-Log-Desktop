'use strict';

/* 2026-12-15 — Veri tabanı sütununun değer biçimi.
 *
 * Korunan kusurlar:
 *
 * 1) MB Month gibi dönem değerleri (202502) tip tahmininde tam sayıya düşüp
 *    "202.502" yazılıyordu. Kişi sütunu eklerken biçimi seçer; Ay biçimi
 *    ekranda ve Excel'de etiket ("ŞUBAT 2025") gösterir, takvim sırasıyla dizer.
 *
 * 2) Tip tahmini sütunun rastgele iç anahtarını (__CPX_<kimlik>) ipucu olarak
 *    okuyordu: kimlikte "no"/"id" geçen sütun kod, geçmeyen sayı oluyordu.
 *    Aynı başlık ve değer her zaman aynı tipi vermeli.
 *
 * 3) Ay etiketi görünen dildedir; sütun filtresi etikete bakarsa dil değişince
 *    kayıtlı filtre satır kaçırır. Filtre YYYYAA koduyla eşleşir.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const Schema = require('../public/column-schema.js');
const modelFields = require('../server/lib/model-fields');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
const DM_COLUMNS = fs.readFileSync(path.join(ROOT, 'public', 'data-management-cpcolumns.js'), 'utf8');
const READ_MODEL = fs.readFileSync(path.join(ROOT, 'server', 'lib', 'data-domain', 'read-model.js'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');

function fnBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} bulunamadı`);
  let depth = 0;
  for (let index = source.indexOf('{', start); index < source.length; index++) {
    if (source[index] === '{') depth++;
    else if (source[index] === '}' && --depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`${name} kapanmıyor`);
}

const KEY = '__CPX_cpx_ab12cd34';
const column = extra => ({ k: KEY, label: 'MB Month', type: 'ro', modelCustom: true, ...extra });
const rows = values => values.map(value => ({ [KEY]: value }));

function withLang(lang, run) {
  const previous = globalThis.appLang;
  globalThis.appLang = lang;
  try { return run(); } finally { globalThis.appLang = previous; }
}

test('Ay biçimi 202502’yi etiket olarak gösterir, takvim sırasıyla dizer, Excel’e etiket yazar', () => {
  const schema = Schema.resolveColumnSchema(column({ dataType: 'month' }), rows([202502, '2025-03']));
  assert.equal(schema.dataType, 'month');
  withLang('tr', () => {
    assert.equal(schema.format(202502), 'ŞUBAT 2025');
    assert.equal(schema.format('202502'), 'ŞUBAT 2025');
    assert.equal(schema.format('2025-03'), 'MART 2025');
    assert.equal(schema.excelValue(202502), 'ŞUBAT 2025', 'Excel’e kod değil ay etiketi gider');
    assert.equal(schema.exportValue(202502), 'ŞUBAT 2025');
  });
  withLang('en', () => assert.equal(schema.format(202502), 'FEBRUARY 2025'));
  assert.equal(schema.excelNumberFormat(), '@', 'Excel etiketi tarihe çevirmesin');
  assert.equal(schema.sortType, 'date');
  assert.equal(schema.filterType, 'text');
  assert.equal(schema.sortValue(202502), 202502);
  assert.ok(schema.sortValue('ARALIK 2024') < schema.sortValue(202502), 'takvim sırası');
  // Çözülemeyen değer kaybolmaz; boş boş kalır.
  assert.equal(schema.format('N/A'), 'N/A');
  assert.equal(schema.sortValue('N/A'), null);
  assert.equal(schema.format(''), '');
  assert.equal(schema.format(202513), '202513', 'geçersiz ay (13) etiketlenmez');
});

test('Ay ayrıştırması ortak ayrıştırıcıdan gelir: TR/EN etiket ve kod aynı dönemi verir', () => {
  for (const value of [202502, '202502', '2025-02', '02/2025', 'Şubat 2025', 'ŞUBAT 2025', 'FEBRUARY 2025']) {
    assert.equal(Schema.parseMonth(value), 202502, String(value));
  }
  assert.equal(Schema.parseMonth(''), null);
  assert.equal(Schema.parseMonth('202.502'), null);
});

test('Metin/Kod biçimi değeri olduğu gibi gösterir; Sayı ve Tarih kişinin seçimini izler', () => {
  const code = Schema.resolveColumnSchema(column({ dataType: 'code' }), rows([202502, 202503]));
  assert.equal(code.dataType, 'code/id');
  assert.equal(code.format(202502), '202502');
  assert.equal(code.excelNumberFormat(), '@');
  const number = Schema.resolveColumnSchema(column({ dataType: 'number' }), rows(['202502.5']));
  assert.equal(number.dataType, 'decimal');
  assert.equal(number.format('202502.5'), '202.502,50');
  const date = Schema.resolveColumnSchema(column({ dataType: 'date' }), rows(['2025-02-15']));
  assert.equal(date.dataType, 'date');
});

test('tip tahmini sütunun rastgele iç anahtarına bakmaz: aynı başlık ve değer aynı tipi verir', () => {
  const types = ['cpx_ab12cd34', 'cpx_noab12cd', 'cpx_ab1id2cd', 'cpx_kodplm12'].map(id => {
    const key = `__CPX_${id}`;
    return Schema.resolveColumnSchema({ k: key, label: 'MB Month', type: 'ro' }, [{ [key]: 202502 }, { [key]: 202503 }]).dataType;
  });
  assert.deepEqual(new Set(types), new Set(['integer']), types.join(','));
  // Anlamlı başlık ipucu korunur: baştaki sıfır kod sütununu kod yapar.
  const key = '__CPX_cpx_ab12cd34';
  assert.equal(Schema.resolveColumnSchema({ k: key, label: 'Style Code', type: 'ro' }, [{ [key]: '00123' }, { [key]: '00124' }]).dataType, 'code/id');
});

test('seçenek listesi tek yerde; sunucu kabul listesiyle birebir aynı ve her değer çözülür', () => {
  const choices = Schema.MODEL_COLUMN_DATA_TYPES;
  assert.equal(choices[0].value, '', 'ilk seçenek Otomatik');
  assert.deepEqual(choices.filter(choice => choice.value).map(choice => choice.value), [...modelFields.CP_COLUMN_DATA_TYPES]);
  for (const choice of choices) assert.ok(choice.tr && choice.en, `${choice.value} TR/EN etiketi`);
  const expected = { code: 'code/id', number: 'decimal', date: 'date', month: 'month' };
  for (const [value, dataType] of Object.entries(expected)) {
    assert.equal(Schema.resolveColumnSchema(column({ dataType: value }), []).dataType, dataType, value);
    assert.equal(modelFields.normalizeCpColumnDataType(value.toUpperCase()), value);
  }
  assert.equal(modelFields.normalizeCpColumnDataType('integer'), '');
});

test('iki ekleme yolu da değer biçimini sorar ve gönderir', () => {
  const modal = fnBody(APP, 'openCpModelColumnModal');
  assert.match(modal, /id="_cpModelDataType"/);
  assert.match(modal, /BLColumnSchema\?\.MODEL_COLUMN_DATA_TYPES/);
  assert.match(modal, /existing&&existing\.dataType/);
  assert.match(modal, /op:'update',id:editId,label,labelEn,labelTr,group,dataType,entry/);
  assert.match(modal, /'#_cpModelGroup','#_cpModelDataType'\]/, 'FOB sonrası kaynağında biçim gizlenir');
  assert.match(DM_COLUMNS, /<select id="_dmcDataType">\$\{dataTypeOptions\(draft\.dataType\)\}<\/select>/);
  assert.match(DM_COLUMNS, /dataType: draft\.dataType \|\| ''/);
  assert.match(READ_MODEL, /dataType: column\.dataType \|\| ''/);
  assert.match(SERVER, /dataType: body\.cpColumn\.dataType,/);
});

test('Ay ve Metin/Kod sütunu kopyalama ve Excel’e METİN gider', () => {
  assert.match(fnBody(APP, 'isTableModelTextColumn'), /type==='month'\|\|type==='code\/id'/);
  assert.match(fnBody(APP, 'dateTextColumnIndexes'), /\(tableKey==='cp'\|\|tableKey==='orders'\)&&isTableModelTextColumn\(column\)/);
  assert.match(fnBody(APP, 'exportStyledDomTable'), /\(tableDateColumnHasCustomFormat\(opts\.tableKey,column\)\|\|isTableModelTextColumn\(column\)\)\)cellOptions\.displayText=tableCellDisplayText/);
});

test('Ay filtresi etikete değil YYYYAA koduna bakar: dil değişince kayıtlı filtre satır kaçırmaz', () => {
  const norm = value => String(value == null ? '' : value).trim();
  const window = { BLColumnSchema: Schema };
  // eslint-disable-next-line no-new-func
  const modelMonthFilterKey = new Function('norm', 'window', `${fnBody(APP, 'modelMonthFilterKey')}; return modelMonthFilterKey;`)(norm, window);
  assert.equal(modelMonthFilterKey('ŞUBAT 2025'), '202502');
  assert.equal(modelMonthFilterKey('FEBRUARY 2025'), '202502');
  assert.equal(modelMonthFilterKey('N/A'), 'N/A', 'çözülemeyen değer kendi metniyle eşleşir');
  assert.equal(modelMonthFilterKey(''), '');
  assert.match(fnBody(APP, 'buildPreparedColFilter'), /if\(isTableModelMonthColumn\(col\)\)return \{kind:'model-month',col,set:new Set\(\[\.\.\.entry\.values\]\.map\(modelMonthFilterKey\)\)\};/);
  assert.match(fnBody(APP, 'preparedColFilterPasses'), /if\(prepared\.kind==='model-month'\)return prepared\.set\.has\(modelMonthFilterKey\(cellPlainText\(prepared\.col,row\)\)\);/);
  assert.match(APP, /monthKeys \? monthKeys\.has\(modelMonthFilterKey\(v\)\) : current\.has\(v\)/);
});
