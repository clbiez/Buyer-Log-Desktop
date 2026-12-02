'use strict';

/* 2026-11-21 — yerleşik öncelik kuralları üründen kaldırıldı.
   Parite ve read-model testleri dolu (boş olmayan) veride koşmak için eski
   yerleşik öncelik tanımlarına denk kullanıcı kuralları (builtIn:false) kurar.
   2026-12 — CP checklist kaldırıldı: [@checklist:…] koşulları aşama / sipariş
   yaşı koşullarıyla değiştirildi; kurallar arası bağımlılık [@rule:<id>] ile
   sınanır. Ürün kodu bu dosyayı kullanmaz. */

const Rules = require('../../public/cp-rules-engine');

const LOAD_SOON = [
  { field: '@daysToLoad', operator: 'gte', value: 0 },
  { field: '@daysToLoad', operator: 'lte', value: 14 },
];
const PRIORITY = [
  { id: 'fx_critical_late', target: 'CRITICAL', name: 'Late', reasonTr: 'Geç', reasonEn: 'Late', conditions: [
    { field: '@daysToLoad', operator: 'lt', value: 0 },
    { field: '@deliveryOutcome', operator: 'in', value: ['EXPECTED_LATE', 'ALREADY_LATE'] },
  ] },
  { id: 'fx_action_confirmation', target: 'ACTION_THIS_WEEK', name: 'Confirmation', conditions: [...LOAD_SOON,
    { field: '@stage', operator: 'in', value: ['PRODUCTION'] }] },
  { id: 'fx_action_samples', target: 'ACTION_THIS_WEEK', name: 'Samples', conditions: [...LOAD_SOON,
    { field: '@orderAgeDays', operator: 'gte', value: 30 }] },
  { id: 'fx_action_pps_exfactory', target: 'ACTION_THIS_WEEK', name: 'PPS', conditions: [
    { field: '@daysToLoad', operator: 'gte', value: 0 },
    { field: '@daysToLoad', operator: 'lte', value: 21 },
    { field: '@stage', operator: 'in', value: ['PRODUCTION'] }] },
  { id: 'fx_action_tests', target: 'ACTION_TODAY', name: 'Tests', conditions: [
    { field: '@rule:fx_action_confirmation', operator: 'eq', value: 'matched' },
    { field: '@daysToLoad', operator: 'lte', value: 3 }] },
];

function priorityRules() {
  return PRIORITY.map(rule => Rules.normalizeRule({ ...rule, kind: 'priority', match: 'all' }));
}

/* Tercih deposu kayıtları (cp-overview-assistant RULE_KEYS biçimi). */
function storeEntries({ extraPriority = [], priorityCatalog } = {}) {
  return {
    'lcw.cp.rules.priority.v1': JSON.stringify({ version: 2, rules: [...extraPriority, ...priorityRules()], deletedRuleIds: [], ...(priorityCatalog ? { priorityCatalog } : {}) }),
  };
}

module.exports = { priorityRules, storeEntries };
