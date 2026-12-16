'use strict';

/* Otomasyon veri kataloğu: kaynak başına alanlar (kanonik alan kaydı + ASAS/IAS
   model alanları + INTAKE rapor alanları). LCW AI otomasyon bilgisi
   (lcwai-knowledge) ve INTAKE alan uç noktası buradan okur. Eski "Automation
   Code" diline ait eylem/fonksiyon/hash bilgisi 2026-12'de kaldırıldı: planlar
   artık sunucuda automation-plan.js ile deterministik denetlenir. */
const canonicalFields = require('../../public/canonical-fields');
const modelFields = require('./model-fields');
const intakeReport = require('./intake-report');

const DATASET_IDS = Object.freeze(['cp', 'orders', 'backlog', 'lfl', 'collection', 'asas', 'ias', 'intake']);

function clean(value) { return String(value == null ? '' : value).trim(); }
function key(value) { return clean(value).replace(/[ıİşŞğĞüÜöÖçÇ]/g, ch => ({ ı: 'i', İ: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ü: 'u', Ü: 'u', ö: 'o', Ö: 'o', ç: 'c', Ç: 'c' }[ch] || ch)).toLocaleLowerCase('en-US').replace(/[^a-z0-9]+/g, ' ').trim(); }

function canonicalFieldEntries() {
  const fields = canonicalFields && canonicalFields.fields || {};
  return Object.entries(fields).map(([id, field]) => ({
    id,
    label: field.label || { tr: id, en: id },
    type: field.type || 'text',
    role: field.role || 'attribute',
    aliases: Array.isArray(field.aliases) ? field.aliases.slice() : [],
    sources: Object.keys(field.modules || {}).filter(source => DATASET_IDS.includes(source)),
  })).filter(field => field.sources.length);
}

function sourceSpecificFields(source) {
  const wanted = clean(source).toLowerCase();
  if (wanted === 'intake') {
    return intakeReport.defaultFields().map(field => ({
      id: field.id,
      label: { tr: field.defaultLabel, en: field.defaultLabel },
      type: field.fieldType === 'measure' ? 'number' : (field.dataType || 'text'),
      role: field.fieldType === 'measure' ? 'measure' : 'dimension',
      aliases: [field.defaultLabel, field.sourceLabel, field.sourceUniqueName].filter(Boolean),
      sources: ['intake'],
      sourceUniqueName: field.sourceUniqueName,
    }));
  }
  if (wanted === 'asas' || wanted === 'ias') {
    const role = wanted === 'ias' ? 'antrepo' : 'asas';
    return modelFields.fieldsForRole(role).map(field => ({
      id: `${wanted}.${key(field.header).replace(/ /g, '_')}`,
      label: { tr: field.header, en: field.header },
      type: /tarih|date/i.test(field.header) ? 'date' : 'text',
      role: 'attribute', aliases: [field.header, ...(field.aliases || [])], sources: [wanted],
    }));
  }
  return canonicalFieldEntries().filter(field => field.sources.includes(wanted));
}

module.exports = {
  DATASET_IDS,
  sourceSpecificFields,
};
