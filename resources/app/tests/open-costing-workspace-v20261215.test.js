'use strict';
/*
 * 2026-12-15 — Ön Maliyet çalışma alanı: hedef analizi, birim duyarlı miktar
 * toplamı, Koleksiyon'dan model doldurmanın kullanıcı verisini ezmemesi,
 * karşılaştırmada kalem eşleştirme ve tablonun 1440 px ekrana sığması.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Engine = require('../public/open-costing-engine');
const Business = require('../public/business-rules');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'public', 'open-costing.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'open-costing.css'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');

function fakeElement(id) {
  return {
    id, dataset: {}, style: {}, hidden: true, disabled: false, value: '', innerHTML: '', textContent: '',
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; },
    matches() { return false; }, closest() { return null; }, setAttribute() {},
  };
}

function loadUi() {
  const elements = new Map();
  const get = id => { if (!elements.has(id)) elements.set(id, fakeElement(id)); return elements.get(id); };
  const context = {
    console, queueMicrotask, setTimeout, clearTimeout,
    document: { readyState: 'complete', body: { dataset: { activeTab: 'overview' } }, getElementById: get, querySelectorAll() { return []; }, querySelector() { return null; }, addEventListener() {} },
    fetch: async () => ({ ok: true, json: async () => ({ items: [], _revision: 0 }) }),
  };
  context.window = context;
  context.window.addEventListener = () => {};
  context.window.BLBusinessRules = Business;
  context.window.BLOpenCostingEngine = Engine;
  context.window.BLFX = {
    monthKey: () => '2026-12', store: { base: 'USD', months: {} },
    snapshotForMonth: (month, currency) => ({ base: 'USD', dir: 'per_base', month, exact: true, rates: { TRY: 40, EUR: 0.8 }, currency }),
    convert: (value, from, to, snap) => { const rate = c => c === 'USD' ? 1 : snap.rates[c]; return rate(from) && rate(to) ? value / rate(from) * rate(to) : null; },
    allCurrencies: () => ['USD', 'TRY', 'EUR'], displayCurrencies: () => ['USD', 'TRY', 'EUR'],
  };
  vm.runInNewContext(SRC, context, { filename: 'open-costing.js' });
  return context.window.__openCostingTest;
}

test('hedef analizi: hedefi aşan maliyette izin verilen doğrudan maliyet ve kârla kapanış oranı', () => {
  const record = { meta: { currency: 'USD', targetFob: '11', quantity: '100' }, sections: { fabric: [{ qty: 1, unitPrice: 10 }] }, rates: { overheadPct: '10', profitPct: '10' } };
  const calc = Engine.calculateRecord(record, null);
  assert.equal(calc.finalFob, 12.1);
  const t = Engine.targetAnalysis(calc, record.rates);
  assert.equal(t.hasTarget, true);
  assert.equal(t.status, 'over');
  assert.ok(Math.abs(t.allowedDirect - 10 / 1.1) < 1e-9, 'hedef / (1+genel gider)(1+kâr)');
  assert.ok(Math.abs(t.directChange - (10 / 1.1 - 10)) < 1e-9, 'negatif = doğrudan maliyette gereken düşüş');
  assert.ok(Math.abs(t.directChangePct - (10 / 1.1 - 10) / 10 * 100) < 1e-9);
  assert.ok(Math.abs(t.profitPctForTarget - 0) < 1e-9, 'kâr %0 iken FOB hedefe iner');
  assert.ok(Math.abs(t.gapPct - (1.1 / 11 * 100)) < 1e-9);
});

test('hedef analizi: hedefin altındaki maliyette pay pozitiftir; hedef yoksa analiz yapılmaz', () => {
  const record = { meta: { targetFob: '15' }, sections: { fabric: [{ qty: 1, unitPrice: 10 }] }, rates: {} };
  const t = Engine.targetAnalysis(Engine.calculateRecord(record, null), record.rates);
  assert.equal(t.status, 'ok');
  assert.equal(t.directChange, 5);
  assert.equal(t.profitPctForTarget, 50);
  assert.equal(Engine.targetAnalysis(Engine.calculateRecord({ meta: {}, sections: {}, rates: {} }, null), {}).hasTarget, false);
});

test('hedef analizi: kâr oranı hedefi tutturmak için sıfırın altına inmesi gerekiyorsa negatif döner', () => {
  const record = { meta: { targetFob: '8' }, sections: { fabric: [{ qty: 1, unitPrice: 10 }] }, rates: { profitPct: '5' } };
  const t = Engine.targetAnalysis(Engine.calculateRecord(record, null), record.rates);
  assert.ok(t.profitPctForTarget < 0);
});

test('grup miktar toplamı yalnız aynı birimdeki satırlar için anlamlıdır', () => {
  assert.deepEqual(Engine.sectionQuantity([{ qty: '0,55', unit: 'kg' }, { qty: 0.08, unit: ' KG ' }, { qty: '', unit: 'adet' }]), { total: 0.63, unit: 'kg' });
  assert.equal(Engine.sectionQuantity([{ qty: 22, unit: 'dakika' }, { qty: 2, unit: 'adet' }]), null, 'karışık birim toplanmaz');
  assert.equal(Engine.sectionQuantity([]), null);
  assert.equal(Engine.sectionQuantity([{ qty: '', unit: 'kg' }]), null);
});

test('Koleksiyon modeliyle doldurma boş veya önceki modelden gelmiş alanları değiştirir, kullanıcı değerini ve elle eklenen görseli korur', () => {
  const ui = loadUi();
  const meta = { season: '6W26', targetFob: '9,50', quantity: '', license: 'DISNEY', image: 'data:image/png;base64,manual', plmId: '' };
  const previous = { season: '', targetFob: '', quantity: '', license: 'DISNEY', image: '', plmId: '' };
  const next = { season: '6S27', targetFob: 7.25, quantity: 1200, license: '', image: '', plmId: '1.234.567' };
  const out = ui.mergeCollectionMeta(meta, next, previous);
  assert.equal(out.season, '6W26', 'kullanıcının yazdığı sezon korunur');
  assert.equal(out.targetFob, '9,50', 'kullanıcının yazdığı hedef FOB korunur');
  assert.equal(out.quantity, 1200, 'boş adet doldurulur');
  assert.equal(out.plmId, '1.234.567');
  assert.equal(out.license, '', 'önceki modelden otomatik gelen değer yeni modelde yoksa temizlenir');
  assert.equal(out.image, 'data:image/png;base64,manual', 'elle eklenen görsel boş değerle silinmez');
  const auto = ui.mergeCollectionMeta({ targetFob: 7.25, quantity: '1200' }, { targetFob: 8, quantity: 900 }, { targetFob: '7,25', quantity: 1200 });
  assert.equal(auto.targetFob, 8, 'önceki modelden gelen sayısal değer yeni modelle güncellenir');
  assert.equal(auto.quantity, 900);
});

test('karşılaştırma kalemleri grup + kalem adıyla eşleşir, tekrarlanan ad sırayla ayrılır, eksik kalem boş kalır', () => {
  const ui = loadUi();
  const a = { sections: { fabric: [{ id: 'a1', item: 'Ana kumaş', qty: 1, unitPrice: 5 }, { id: 'a2', item: 'Ribana', qty: 1, unitPrice: 1 }, { id: 'a3', item: 'ana kumaş ', qty: 1, unitPrice: 2 }] } };
  const b = { sections: { fabric: [{ id: 'b1', item: 'ANA KUMAŞ', qty: 1, unitPrice: 4 }, { id: 'b2', item: 'Astar', qty: 1, unitPrice: 3 }] } };
  const rows = JSON.parse(JSON.stringify(ui.compareLineRows([a, b], 'fabric'))); // vm alanından düz veriye
  assert.deepEqual(rows.map(row => row.label), ['Ana kumaş', 'Ribana', 'ana kumaş', 'Astar']);
  assert.deepEqual(rows.map(row => row.cells.map(cell => cell ? cell.id : null)), [['a1', 'b1'], ['a2', null], ['a3', null], [null, 'b2']]);
});

test('maliyet tablosu 1440 px ekrandaki çalışma alanına sığar; satır toplamı ve sil düğmesi kaydırmadan görünür', () => {
  const min = Number((CSS.match(/#view-opencosting \.ocCostTable\{[\s\S]*?min-width:(\d+)px;/) || [])[1]);
  assert.ok(min > 0 && min <= 860, 'asgari tablo genişliği 1440 px ekrandaki ~890 px çalışma alanını aşmamalı: ' + min);
  assert.match(CSS, /\.ocColDetails\{width:auto;\}/, 'açıklama sütunu kalan alanı alır');
});

test('editörde canlı KPI şeridi, hedef analizi ve Ctrl+S kaydı bağlıdır', () => {
  assert.match(HTML, /id="ocKpiStrip"/);
  assert.match(SRC, /function renderTargetAnalysis\(/);
  assert.match(SRC, /\(e\.ctrlKey\|\|e\.metaKey\)&&String\(e\.key\|\|''\)\.toLowerCase\(\)==='s'/);
  assert.match(SRC, /syncModelFromCollection[\s\S]*?mergeCollectionMeta\(/);
});
