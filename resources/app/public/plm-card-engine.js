/* Buyer Log — PLM model kartı motoru (saf; DOM ve ağ bilmez).
 *
 * BL ↔ PLM alan eşlemesinin TEK tablosu (PLM_CARD_FIELDS) ve kart senkronu
 * kararları burada. Kural:
 *   - BL alanı boşsa PLM değeri doldurulur (status 'fill').
 *   - BL dolu ve PLM'den farklıysa kullanıcı girişi EZİLMEZ: "BL'de X, PLM'de
 *     Y" uyarısı ve "PLM değerini al" eylemi gösterilir (status 'differs').
 *   - BL'de karşılığı olan sütun yoksa PLM değeri salt okunur gösterilir
 *     (status 'plm-only').
 *   - Çeviri gerektiren alanın (Hat, Ürün Ana Tanım) PLM→ASAS çevirisi
 *     bilinmiyorsa tahmin yapılmaz (status 'untranslated').
 * Tarayıcıda window.BLPlmCardEngine, Node testinde module.exports. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BLPlmCardEngine = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  /* plm.section: style-card yanıtındaki bölüm (general = A, other = C,
     size = D). bl: Koleksiyon alan anahtarı (null = BL'de sütun yok).
     transform: PLM değerinin BL biçimine dönüşümü (içe aktarmayla aynı). */
  const PLM_CARD_FIELDS = Object.freeze([
    { id: 'season', label: { tr: 'Sezon', en: 'Season' }, plm: { section: 'general', key: 'seasonName' }, bl: 'season', transform: 'seasonCode' },
    { id: 'line', label: { tr: 'Hat', en: 'Line' }, plm: { section: 'general', key: 'lineName' }, bl: 'line', transform: 'translate:line' },
    { id: 'productMainGroup', label: { tr: 'Ürün ana grubu', en: 'Product main group' }, plm: { section: 'general', key: 'brandName' }, bl: null },
    { id: 'merchGroup', label: { tr: 'Merch grup', en: 'Merch group' }, plm: { section: 'general', key: 'merchGroupName' }, bl: null },
    { id: 'merchSubGroup', label: { tr: 'Merch alt grup (MAG)', en: 'Merch sub group (MAG)' }, plm: { section: 'general', key: 'merchSubGroupName' }, bl: 'mag', transform: 'codePrefix' },
    { id: 'productMainDefinition', label: { tr: 'Ürün ana tanım', en: 'Product main definition' }, plm: { section: 'general', key: 'productMainDefinitionName' }, bl: 'productMainDefinition', transform: 'translate:productMainDefinition' },
    { id: 'fit', label: { tr: 'Fit', en: 'Fit' }, plm: { section: 'size', key: 'fitThreeDimensionValueName' }, bl: 'fit' },
    { id: 'blockFit', label: { tr: 'Blok kalıp', en: 'Block fit' }, plm: { section: 'size', key: 'blockFitName' }, bl: null },
    { id: 'erpCode', label: { tr: 'ERP kodu', en: 'ERP code' }, plm: { section: 'general', key: 'lcwCode' }, bl: 'specialCode' },
    { id: 'workflowStatus', label: { tr: 'PLM durumu', en: 'PLM status' }, plm: { section: 'general', key: 'workflowStatusName' }, bl: null },
    { id: 'stage', label: { tr: 'Aşama', en: 'Stage' }, plm: { section: 'other', key: 'stageName' }, bl: null },
  ]);

  const STATUS = Object.freeze({
    SAME: 'same', FILL: 'fill', DIFFERS: 'differs', PLM_ONLY: 'plm-only', PLM_EMPTY: 'plm-empty', UNTRANSLATED: 'untranslated',
  });

  function text(value) {
    return value == null ? '' : String(value).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim();
  }
  function comparable(value) {
    return text(value).toLocaleUpperCase('tr-TR');
  }
  /* İçe aktarmanın kullandığı dönüşümler (collection-model-groups.js ile aynı
     kural). transforms.translate verilmezse çeviri bilinmiyor sayılır. */
  function seasonCode(value) {
    const raw = text(value);
    const match = /^([WS]\d+)/i.exec(raw);
    return match ? match[1].toUpperCase() : raw;
  }
  function codePrefix(value) {
    const raw = text(value);
    return raw ? text(raw.split(/\s+-\s+/, 1)[0]) : '';
  }
  function toBlValue(field, plmValue, transforms = {}) {
    const raw = text(plmValue);
    if (!raw || !field.transform) return raw;
    if (field.transform === 'seasonCode') return (transforms.seasonCode || seasonCode)(raw);
    if (field.transform === 'codePrefix') return (transforms.codePrefix || codePrefix)(raw);
    if (field.transform.startsWith('translate:')) {
      const kind = field.transform.slice('translate:'.length);
      return typeof transforms.translate === 'function' ? text(transforms.translate(kind, raw)) : '';
    }
    return raw;
  }
  function plmValueOf(card, field) {
    const section = card && card[field.plm.section];
    return section && typeof section === 'object' ? text(section[field.plm.key]) : '';
  }

  /* blValueOf(blKey) → kullanıcının gördüğü BL değeri. */
  function compareCard(card, blValueOf, transforms = {}) {
    return PLM_CARD_FIELDS.map(field => {
      const plmRaw = plmValueOf(card, field);
      const base = { id: field.id, label: field.label, blKey: field.bl, plmRaw, plmValue: '', blValue: '' };
      if (!field.bl) return { ...base, plmValue: plmRaw, status: STATUS.PLM_ONLY };
      const blValue = text(typeof blValueOf === 'function' ? blValueOf(field.bl) : '');
      if (!plmRaw) return { ...base, blValue, status: STATUS.PLM_EMPTY };
      const plmValue = toBlValue(field, plmRaw, transforms);
      if (!plmValue) return { ...base, blValue, status: STATUS.UNTRANSLATED };
      if (!blValue) return { ...base, blValue, plmValue, status: STATUS.FILL };
      return { ...base, blValue, plmValue, status: comparable(blValue) === comparable(plmValue) ? STATUS.SAME : STATUS.DIFFERS };
    });
  }
  function fillOperations(rows) {
    return (Array.isArray(rows) ? rows : []).filter(row => row.status === STATUS.FILL).map(row => ({ key: row.blKey, value: row.plmValue, id: row.id }));
  }

  /* Renk seçenekleri: hexCode varsa renkli çip, yoksa nötr (gri) çip + kod;
     nötr zemin tasarım tokenından gelir (kolColourDot.isUnknown). colorFamily
     ile gruplanır; boş aile en sona. */
  function swatchOf(option) {
    const detail = option && option.colorDetail || {};
    const hex = text(detail.hexCode || option && option.hexCode);
    const valid = /^#[0-9A-F]{6}$/i.test(hex);
    return {
      key: String(option && (option.styleOptionId || option.code || detail.colorCode) || ''),
      code: text(detail.colorCode || option && option.code),
      name: text(detail.name || option && (option.name || option.color)),
      pantone: text(detail.pantone),
      family: text(option && option.colorFamily),
      hexCode: valid ? hex.toUpperCase() : '',
      hasHex: valid,
    };
  }
  function groupSwatches(options, familyFilter = '') {
    const swatches = (Array.isArray(options) ? options : []).map(swatchOf).filter(item => item.code || item.name);
    const families = [...new Set(swatches.map(item => item.family))].sort((a, b) => {
      if (!a) return 1; if (!b) return -1;
      return a.localeCompare(b, 'tr');
    });
    const wanted = text(familyFilter);
    const groups = families
      .filter(family => !wanted || family === wanted)
      .map(family => ({ family, items: swatches.filter(item => item.family === family).sort((a, b) => a.code.localeCompare(b.code, 'tr')) }));
    return { families, groups, total: swatches.length };
  }

  return { PLM_CARD_FIELDS, STATUS, seasonCode, codePrefix, toBlValue, plmValueOf, compareCard, fillOperations, swatchOf, groupSwatches };
});
