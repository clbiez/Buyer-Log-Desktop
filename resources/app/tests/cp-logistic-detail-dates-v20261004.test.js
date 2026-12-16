'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'app.css'), 'utf8');

function functionSource(name) {
  const start = APP.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} bulunmalı`);
  const next = APP.indexOf('\nfunction ', start + 10);
  return APP.slice(start, next < 0 ? APP.length : next);
}

test('CP lojistik alt detayında sipariş tarihleri bir kez, parsiyel tarihleri şeritte, antrepo tarihi en sağda gösterilir', () => {
  const card = functionSource('cpLogisticDetailCardHtml');
  assert.match(card, /const exFactory=coerceDateLoose\(row&&row\['Ex-factory'\]\);/);
  assert.match(card, /const loadingApproval=coerceDateLoose\(row&&row\['Buying Son Onay Tarihi'\]\);/);

  // Sipariş seviyesindeki tarihler tek satırda ve parsiyel şeritlerinden önce.
  const cardOrder = [
    'Ex-Factory <b>',
    'fmtDate(exFactory)',
    "'Loading approval':'Yükleme onayı'",
    'fmtDate(loadingApproval)',
    "Retail <b>${fmtDate(coerceDateLoose(row&&row['Retail Date']))",
    '${lanes}',
  ].map(token => card.indexOf(token));
  assert.ok(cardOrder.every(i => i >= 0), 'sipariş satırı değerleri çizilmeli');
  assert.deepEqual([...cardOrder].sort((a, b) => a - b), cardOrder, 'Ex-Factory → Yükleme onayı → Retail → parsiyeller sırası korunmalı');

  // Parsiyel: Vasıta ve Handover sol bilgide, şerit ortada, antrepo tarihi en sağda.
  const info = functionSource('cpFlowLaneInfoHtml');
  const infoOrder = ['transitDelTypeDisplay(segment.delType)', '<small>Handover ${fmtDate(coerceDateLoose(segment.handover))}</small>']
    .map(token => info.indexOf(token));
  assert.ok(infoOrder.every(i => i >= 0), 'Vasıta ve Handover parsiyel bilgisinde bulunmalı');
  assert.deepEqual([...infoOrder].sort((a, b) => a - b), infoOrder);
  assert.match(functionSource('cpFlowLaneHtml'), /\$\{cpFlowLaneInfoHtml\(row,segment,segments\)\}\$\{cpFlowTrackHtml\(axis,today,row,spec\)\}\$\{cpFlowResultHtml\(row,segment,done,focus\)\}/);
  const result = functionSource('cpFlowResultHtml');
  assert.match(result, /'Warehouse ETA':'Antrepo tarihi'/);
  assert.match(result, /fmtDate\(coerceDateLoose\(segment\.arrival\)\)/);
});

test('CP lojistik alt detay şeridi üç sütun için yeterli yatay alan ayırır', () => {
  const marker = '.cpFlowLane,.cpFlowAxisRow{display:grid;grid-template-columns:';
  const start = CSS.indexOf(marker);
  assert.ok(start >= 0, 'lojistik şerit grid kuralı bulunmalı');
  const rule = CSS.slice(start, CSS.indexOf('}', start) + 1);
  assert.equal((rule.match(/minmax\(/g) || []).length, 3);
  assert.match(CSS, /\.cpLogisticDetailHead,\.cpFlowSummary,\.cpFlowBody,\.cpFlowWhy\{min-width:940px;\}/);
});
