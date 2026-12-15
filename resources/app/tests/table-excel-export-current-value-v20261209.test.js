'use strict';

/* 2026-12-09 — CP / Siparişler / Nakliye "Excel'e Aktar" hücre değeri.

   Kusur: hücre metni ekrandaki td.textContent'ten okunuyordu. Salt-okunur
   kilit (🔒 / ⊟), revizyon çiftinin eski değeri ve ayracı ("48·42",
   "06.06.26·12.06.26", "10.11.26→17.11.26") ve aşama kayması notu metne
   karışıyordu; Excel'de sütunlar filtrelenemiyor, tarih/sayı metin kalıyordu.

   Sözleşme: yalnız güncel (son geçerli) değer yazılır; CP/Orders yerleşik
   tarih sütunları kayıttan okunup gerçek Excel tarihi (dd/mm/yy) olur. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');

function declOf(name) {
  const start = APP.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `${name} bulunmalı`);
  const open = APP.indexOf('{', APP.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < APP.length; i++) {
    if (APP[i] === '{') depth++;
    else if (APP[i] === '}' && --depth === 0) return APP.slice(start, i + 1);
  }
  throw new Error(`${name} ayrıştırılamadı`);
}
function constLine(name) {
  const at = APP.indexOf(`const ${name}`);
  assert.ok(at >= 0, `${name} bulunmalı`);
  return APP.slice(at, APP.indexOf('\n', at));
}

/* Yalnız sınıf/etiket seçicisi bilen küçük DOM: _xlsCellFromTd'nin kullandığı
   querySelector(All), closest, matches, firstChild/nextSibling,
   firstElementChild ve textContent yeterlidir. */
const matchesSel = (n, selector) => selector.split(',').map(x => x.trim()).some(x =>
  x.startsWith('.') ? !!(n.classList && n.classList.has(x.slice(1))) : n.tagName === x.toUpperCase());
function link(parent, kids) {
  kids.forEach((kid, i) => { kid.parent = parent; kid.nextSibling = kids[i + 1] || null; });
  parent.firstChild = kids[0] || null;
  parent.firstElementChild = kids.find(k => k.nodeType === 1) || null;
}
function el(tag, classes, children) {
  const node = { nodeType: 1, tagName: tag.toUpperCase(), classList: new Set(classes || []), parent: null, nextSibling: null, dataset: {} };
  node.classList.contains = c => node.classList.has(c);
  const kids = (children || []).map(c => (typeof c === 'object' ? c : { nodeType: 3, nodeValue: String(c), parent: null, nextSibling: null }));
  link(node, kids);
  const walk = (n, out) => { for (let c = n.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) { out.push(c); walk(c, out); } return out; };
  node.matches = selector => matchesSel(node, selector);
  node.querySelectorAll = selector => walk(node, []).filter(n => matchesSel(n, selector));
  node.querySelector = selector => node.querySelectorAll(selector)[0] || null;
  node.closest = selector => { for (let n = node; n; n = n.parent) if (n.nodeType === 1 && matchesSel(n, selector)) return n; return null; };
  Object.defineProperty(node, 'textContent', { get: () => {
    let text = ''; for (let c = node.firstChild; c; c = c.nextSibling) text += c.nodeType === 3 ? c.nodeValue : c.textContent; return text;
  } });
  return node;
}
const span = (cls, ...kids) => el('span', cls ? [cls] : [], kids);
const revPair = (from, sep, to) => span('revPair', span('revOld', from), span('revArrow', sep), span('revNew', to));
const lockCell = value => el('td', ['viewOnlyCell'], [span('viewOnlyValue', span('viewOnlyLock', '🔒'), span('', value))]);

function buildCellFn() {
  const source = [
    constLine('XLS_EXPORT_DECORATION_SELECTOR'), constLine('XLS_TABLE_DATE_FORMAT'),
    declOf('_xlsArgbFromHex'), declOf('_xlsHexColor'), declOf('_xlsTextWithoutDecorations'), declOf('_xlsCurrentCellText'), declOf('_xlsCellFromTd'),
    'return _xlsCellFromTd;',
  ].join('\n');
  const getComputedStyle = n => ({ textAlign: n.classList.has('num') ? 'right' : 'left', color: '', backgroundColor: '', fontWeight: '400' });
  const coerceDateLoose = v => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v)); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  return new Function('getComputedStyle', 'coerceDateLoose', 'EXPORT_LIGHT_BODY_FG', '_XLS_BORDERS', 'BLExcelDates', source)(
    getComputedStyle, coerceDateLoose, '#101828', {}, require('../public/excel-date-utils.js'));
}
const palette = { bg: '', color: '#101828', bold: false };

test('kilit simgesi hücre değerine girmez; kilitli para sayı olarak yazılır', () => {
  const cell = buildCellFn();
  assert.deepEqual([cell(lockCell('ABC'), { palette }).v, cell(lockCell('ABC'), { palette }).t], ['ABC', 's']);
  const money = cell(lockCell('12,50'), { palette, fieldKey: 'Supp. FOB' });
  assert.equal(money.t, 'n');
  assert.equal(money.v, 12.5);
  const ship = cell(el('td', ['viewOnlyCell'], [span('viewOnlyLock', '⊟'), ' ABC']), { palette });
  assert.equal(ship.v, 'ABC');
});

test('revize sayı hücresi yalnız güncel değeri yazar (ayraç ve eski değer yok)', () => {
  const cell = buildCellFn();
  const ltCell = el('td', ['num'], [revPair('99', '·', '105')]);
  assert.deepEqual([cell(ltCell, { palette }).v, cell(ltCell, { palette }).t], [105, 'n']);
  const exr = el('td', ['num'], [revPair('13', '·', '-2'), el('small', ['cpStageShift'], ['3 gün geç'])]);
  assert.deepEqual([cell(exr, { palette }).v, cell(exr, { palette }).t], [-2, 'n']);
  // Ekrandaki DOM değişmez; yalnız dışa aktarılan değer temizlenir.
  assert.equal(exr.textContent, '13·-23 gün geç');
});

test('revize rozet hücresi eski değerin rozetini değil güncel rozeti yazar', () => {
  const cell = buildCellFn();
  const td = el('td', [], [span('revPair', span('revOld', span('badge', 'P1')), span('revArrow', '·'), span('revNew', span('badge', 'P3')))]);
  assert.equal(cell(td, { palette }).v, 'P3');
});

test('tarih sütunu kayıttan gerçek Excel tarihi olarak yazılır (GG/AA/YY)', () => {
  const cell = buildCellFn();
  const approved = el('td', ['viewOnlyCell'], [span('revAutomatic', span('revAutoOriginal', '06.06.26'), span('revAutoSeparator', '·'), el('strong', ['revAutoApproved'], ['12.06.26']))]);
  const spec = cell(approved, { palette, dateValue: '2026-06-12' });
  assert.equal(spec.t, 'd');
  assert.equal(spec.v.getFullYear(), 2026);
  assert.equal(spec.v.getMonth(), 5);
  assert.equal(spec.v.getDate(), 12);
  // GG/AA/YY; "/" tırnaklı sabit: bölgesel ayraca dönüşmez, ExcelJS tur dönüşünde korunur.
  assert.equal(spec.s.numFmt, 'dd"/"mm"/"yy');
  const locked = cell(lockCell('24.07.26'), { palette, dateValue: '2026-07-24' });
  assert.equal(locked.t, 'd');
  // Boş tarih "—" değil boş hücredir (Excel filtresinde "(Boş)").
  assert.deepEqual([cell(el('td', [], ['—']), { palette, dateValue: '' }).v], ['']);
  // Çözümlenemeyen kaynak değer kaybolmaz; metin olarak kalır.
  assert.equal(cell(el('td', [], ['TBD']), { palette, dateValue: 'TBD' }).v, 'TBD');
});

test('CP/Orders dışa aktarımı tarih sütunlarına (yerleşik + değer biçimi Tarih veri tabanı) kayıt değerini verir', () => {
  const block = APP.slice(APP.indexOf('async function exportStyledDomTable'), APP.indexOf('async function exportCpTableWithLightTheme'));
  assert.match(block, /const dateColumnKeys=new Set\(\[\.\.\.columnByKey\.values\(\)\]\.filter\(column=>copyDateColumn\(column\)\)/);
  // Kural tek yerde: yerleşik tarih tipleri + yalnız dataType 'date' veri tabanı sütunu (tarih-saat metin kalır).
  const rule = APP.slice(APP.indexOf('function copyDateColumn('), APP.indexOf('function copyDateColumnFor('));
  assert.match(rule, /if\(isDateColType\(c\.type\)\)return true;/);
  assert.match(rule, /c\.modelCustom&&columnSchemaFor\(c\)\?\.dataType==='date'/);
  assert.match(block, /if\(record&&column&&dateColumnKeys\.has\(column\.k\)\)cellOptions\.dateValue=record\[column\.k\];/);
});
