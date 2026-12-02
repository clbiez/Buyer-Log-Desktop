'use strict';

/* v7.221 — Rules uçtan uca (öncelik kuralları).
   Kullanıcı talebi (özet):
     · Kural oluşturmak basit olsun; formül için AI rehberi.
     · Kural başlıkları başka kuralların koşuluna CANLI aksın; silinenler
       görünmesin; bağlı olanı silerken uyarı verilsin.
     · Kurallar kişiye özel; Ön Ayar Paylaşımı ile paylaşılsın.
   2026-12 — CP Checklist kaldırıldı (ürün sahibi kararı). Eskiden checklist
   soruları üzerinden sınanan bağımlılık davranışı burada yalnız öncelik
   kuralları arasında [@rule:<id>] ile sınanır. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const Rules = require('../public/cp-rules-engine.js');
const { mergeValue, SHARE_ITEMS } = require('../server/lib/preset-share');

function analysis(spec) {
  const o = spec || {};
  return {
    orderKey: o.orderKey || 'O1', orderCode: o.orderKey || 'O1',
    plmId: o.plmId || 'PLM-1', modelName: o.modelName || 'M', colourCode: o.colourCode || 'C1',
    plannedLoadDate: 20000,
    daysToLoad: o.daysToLoad == null ? 10 : o.daysToLoad, orderAgeDays: 40, stage: o.stage || 'PRODUCTION',
    priority: 'ON_TRACK', deliveryOutcome: 'ON_TRACK', qty: o.qty == null ? 100 : o.qty, sourceRow: o.row || { License: 'Minecraft' },
  };
}
const rule = raw => Rules.normalizeRule({ expressionVersion: Rules.EXPRESSION_VERSION, ...raw });

test('öncelik kuralları birbirine koşul olarak bağlanır ve sipariş başına doğru sırayla çözülür', () => {
  const soon = rule({ id: 'soon', kind: 'priority', name: 'Soon', target: 'ACTION_TODAY', conditions: [{ field: '@daysToLoad', operator: 'lte', value: 7 }] });
  const bigSoon = rule({ id: 'bigSoon', kind: 'priority', name: 'Big and soon', target: 'CRITICAL', conditions: [
    { field: '@rule:soon', operator: 'eq', value: 'matched' },
    { field: '@qty', operator: 'gte', value: 100 },
  ] });
  const notSoon = rule({ id: 'notSoon', kind: 'priority', name: 'Not soon', target: 'WATCH', mode: 'formula', formula: '=[@rule:soon]="notMatched"' });
  // Bağımlı kural listede ÖNCE gelir: sabit sıra değil, tembel çözüm.
  const rules = [bigSoon, notSoon, soon];

  let result = Rules.evaluateOrder(analysis({ daysToLoad: 5 }), { rules });
  assert.equal(result.ruleState.soon, 'matched');
  assert.equal(result.ruleState.bigSoon, 'matched');
  assert.equal(result.ruleState.notSoon, 'notMatched');
  assert.equal(result.priority, 'CRITICAL', 'bağlı kural, bağlandığı kural eşleşince tetiklenir');

  result = Rules.evaluateOrder(analysis({ daysToLoad: 5, qty: 10 }), { rules });
  assert.equal(result.ruleState.bigSoon, 'notMatched');
  assert.equal(result.priority, 'ACTION_TODAY');

  const far = Rules.evaluateOrder(analysis({ daysToLoad: 40 }), { rules });
  assert.equal(far.ruleState.soon, 'notMatched');
  assert.equal(far.ruleState.bigSoon, 'notMatched', 'bağlandığı kural eşleşmeyince bağlı kural da eşleşmez');
  assert.equal(far.ruleState.notSoon, 'matched', '"Eşleşmiyor" durumu da koşul olarak okunur');
  assert.equal(far.priority, 'WATCH');

  const off = Rules.evaluateOrder(analysis({ daysToLoad: 5 }), { rules: [bigSoon, { ...soon, enabled: false }] });
  assert.equal(off.ruleState.bigSoon, 'notMatched', 'kapatılan kurala bağlı koşul sağlanmaz');
});

test('döngüsel bağlantı güvenle durur ve editörde gösterilir', () => {
  const a = rule({ id: 'a', kind: 'priority', name: 'A', target: 'CRITICAL', conditions: [{ field: '@rule:b', operator: 'eq', value: 'matched' }] });
  const b = rule({ id: 'b', kind: 'priority', name: 'B', target: 'CRITICAL', conditions: [{ field: '@rule:a', operator: 'eq', value: 'matched' }] });
  const result = Rules.evaluateOrder(analysis(), { rules: [a, b] });
  assert.equal(result.ruleState.a, 'notMatched');
  assert.equal(result.ruleState.b, 'notMatched');
  assert.equal(result.priority, 'ON_TRACK', 'döngüdeki değer bilinmiyor sayılır ve hiçbir koşulu sağlamaz');
  assert.deepEqual(Rules.findCycle(a, [a, b]).map(item => item.id).sort(), ['a', 'b']);
});

test('alan kataloğu canlıdır: yalnız mevcut kural başlıkları, düzenlenen kural hariç', () => {
  const catalog = Rules.fieldCatalog([], {
    priorityRules: [{ id: 'soon', kind: 'priority', name: 'Soon' }, { id: 'late', kind: 'priority', name: 'Late', nameEn: 'Late EN' }],
    excludeId: 'late',
  });
  assert.deepEqual(catalog.rules.map(item => item.id), ['@rule:soon']);
  assert.equal(catalog.rules[0].en, 'Rule: Soon');
  assert.deepEqual(catalog.rules[0].values, ['matched', 'notMatched']);
  // Kaldırılan checklist grubu katalogda yoktur.
  assert.deepEqual(Object.keys(catalog).sort(), ['columns', 'derived', 'rules']);
});

test('bağımlılık: bağlı kural bulunur, silinmiş kurala bağlı koşul raporlanır', () => {
  const soon = rule({ id: 'soon', kind: 'priority', name: 'Soon', conditions: [{ field: '@daysToLoad', operator: 'lte', value: 30 }] });
  const user = rule({ id: 'user', kind: 'priority', name: 'Uses soon', conditions: [{ field: '@rule:soon', operator: 'eq', value: 'matched' }] });
  const formulaUser = rule({ id: 'formulaUser', kind: 'priority', name: 'Formula', mode: 'formula', formula: '=[@rule:soon]="notMatched"' });
  assert.deepEqual(Rules.dependentsOf(soon, [soon, user, formulaUser]).map(item => item.id), ['user', 'formulaUser']);
  assert.deepEqual(Rules.danglingReferences(user, [user]), ['@rule:soon']);
  assert.deepEqual(Rules.danglingReferences(user, [soon, user]), []);
});

test('formül görünen adlarla yazılır, kimlikle saklanır; AI rehberi satır verisi içermez', () => {
  const catalog = Rules.fieldCatalog([{ License: 'GIZLI-LISANS', 'Order Code': 'SECRET-123' }], {
    priorityRules: [{ id: 'soon', kind: 'priority', name: 'Soon' }],
  });
  const stored = '=AND([@daysToLoad]<=14,[@rule:soon]="matched",[License]="[x]")';
  const shown = Rules.formulaToDisplay(stored, catalog, 'en');
  assert.equal(shown, '=AND([Days to load]<=14,[Rule: Soon]="matched",[License]="[x]")');
  assert.equal(Rules.formulaFromDisplay(shown, catalog), stored);
  assert.equal(Rules.formulaFromDisplay('=[Yüklemeye kalan gün]<=3', catalog), '=[@daysToLoad]<=3', 'Türkçe ad da çözülür');

  assert.equal(Rules.extractFormula('Sure:\n```formula\n=AND([Days to load]<=7)\n```\nExplanation'), '=AND([Days to load]<=7)');
  assert.equal(Rules.extractFormula('Use `=[Days to load]<=7` here'), '=[Days to load]<=7');

  const guide = Rules.buildAiGuide({ lang: 'en', kind: 'priority', fields: catalog, request: 'escalate soon orders' });
  assert.match(guide, /^# Buyer Log — Rule Formula Guide for AI/);
  assert.match(guide, /\[Rule: Soon\]/);
  assert.match(guide, /"matched", "notMatched"/);
  assert.match(guide, /escalate soon orders/);
  assert.doesNotMatch(guide, /GIZLI-LISANS|SECRET-123/, 'rehber yalnız alan ADLARINI içerir');
  assert.doesNotMatch(guide, /@checklist:|Check:/, 'kaldırılan checklist alanları rehberde yok');
});

test('kurallar kişiye özel anahtarlarda durur, hesapla taşınır ve Ön Ayar Paylaşımı ile alınır', () => {
  const storage = read('public/user-storage.js');
  assert.equal((storage.match(/'lcw\.cp\.rules\.'/g) || []).length, 2, 'scoped + SYNCED listelerinde');
  assert.match(read('server/lib/user-preferences.js'), /rules: Object\.freeze\(\['lcw\.cp\.rules\.'\]\)/);
  const ids = SHARE_ITEMS.map(item => item.id);
  assert.ok(ids.includes('cpPriorityRules'));
  assert.ok(!ids.includes('cpChecklistQuestions'), 'kaldırılan checklist soruları paylaşılmaz');
  const priority = SHARE_ITEMS.find(item => item.id === 'cpPriorityRules');
  assert.deepEqual(priority.prefixes, ['lcw.cp.rules.priority.']);

  const target = JSON.stringify({ version: 1, rules: [{ id: 'own' }, { id: 'same', name: 'old' }], deletedRuleIds: ['builtin_x', 'builtin_y'] });
  const source = JSON.stringify({ version: 1, rules: [{ id: 'same', name: 'new' }, { id: 'builtin_x' }], deletedRuleIds: [] });
  const merged = JSON.parse(mergeValue('lcw.cp.rules.priority.v1', target, source));
  assert.deepEqual(merged.rules.map(item => item.id), ['same', 'builtin_x', 'own']);
  assert.equal(merged.rules[0].name, 'new');
  assert.deepEqual(merged.deletedRuleIds, ['builtin_y'], 'kaynakta olan yerleşik kural geri gelir; diğer silmeler korunur');
});

test('Studio kısayolu öncelik görünümünü açar; silme bağımlılık uyarır', () => {
  const view = read('public/cp-overview-assistant.js');
  assert.match(view, /function openRules\(\) \{ openStudio\('priority'\); \}/);
  assert.doesNotMatch(view, /function openSettings\(|openRuleManager\('checklist'\)/);
  assert.match(view, /const all = rulesFor\(kind\);/);
  assert.match(view, /function confirmDelete\(rule, forAll = false\)/);
  assert.match(view, /Rules\.dependentsOf\(rule, state\.rules\)/);
  assert.match(view, /if \(!confirmDelete\(rule\)\) return;/);
  // Sade düzenleyici: şablon, aranabilir alan seçici, canlı önizleme, AI rehberi.
  for (const hook of ['data-cpa-template', 'data-cpa-field-picker', 'data-cpa-rule-preview', 'data-cpa-lcwai-host', 'data-cpa-cond-choice']) {
    assert.ok((view.match(new RegExp(hook, 'g')) || []).length >= 2, `${hook} çizilmeli ve bağlanmalı`);
  }
  // AI cevabı çalıştırılmaz; Buyer Log ayrıştırıcısıyla doğrulanır.
  assert.match(view, /AI\.pickField\(result, 'formula', Rules\.extractFormula\)/);
  assert.match(view, /Rules\.validateExpression\(formula, \{ fields: formulaFieldIds\(rule\) \}\)/);
  assert.doesNotMatch(view, /new Function\(|\beval\(/);
});
