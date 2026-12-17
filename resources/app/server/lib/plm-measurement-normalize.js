'use strict';

/* CoreNectum ölçü tablosu (model + blok kalıp) — saf yanıt normalizasyonu.
 *
 * Bu modül ağ, oturum, dosya ve saat bilmez: ham PLM yanıtını alır, Buyer
 * Log'un ölçü tablosu biçimini döndürür. Aynı biçim public/plm-measurement-diff.js
 * fark modülünün girdisidir.
 *
 * Kaynak uçlar (yalnız okuma; 2026-12-17 tarayıcı keşfi):
 *   StyleMainInformation/GetStyleMeasurementInformation {styleId}
 *   StyleMainInformation/GetStyleMeasurementDetail {styleId, includePassiveSizes:false}
 *   PatternOperation/GetPatternMeasurementInformation {patternId}
 *   PatternOperation/GetPatternMeasurementDetail {patternId}
 *   PatternOperation/GetPatternWhereUsedList {patternId, pageNumber, pageSize}
 *
 * Kurallar:
 * - pomCode sonda boşlukla gelebilir: trim edilir. Aynı kod bir modelde birden
 *   çok kez geçebilir (baskı yerleşimleri); satır anahtarı styleMeasurementPomId.
 * - POM'lar sequence'e göre sıralanır; occurrence aynı kod içindeki 1 tabanlı sıradır.
 * - baseProductSizeCode null gelir: baz beden baseProductSizeId ile bulunur.
 * - Pasif bedenler (passiveProductSizeIds) ve styleMeasurementSizeIsDeleted
 *   hücreleri tabloya girmez.
 * - Tolerans büyüklük olarak (mutlak değer) tutulur; yön fark modülündedir.
 * - Bilgi yanıtından yalnız adı geçen alanlar okunur: oluşturan/değiştiren
 *   kişi adları Buyer Log'a alınmaz.
 * - Boş tablo ile tanınmayan yanıt ayrıdır: warnings 'noPoms' / 'unexpectedShape'.
 *
 * plm-temel kendi normalize katmanında bu yanıtları işliyorsa o katman esastır;
 * bu dosya onun çıktısından tablo biçimine ince bir adaptöre indirilir. */

const MAX_SIZES = 60;
const MAX_POMS = 600;
const NOTE_MAX = 4000;

function clean(value, max = 500) {
  return String(value == null ? '' : value).replace(/\u0000/g, '').trim().slice(0, max);
}
function finiteOrNull(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim().replace(',', '.');
  if (!/^[-+]?\d+(?:\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}
function magnitudeOrNull(value) {
  const number = finiteOrNull(value);
  return number == null ? null : Math.abs(number);
}
function idText(value) {
  let text = clean(value, 80).replace(/^_+/, '');
  if (/^\d+\.0+$/.test(text)) text = text.slice(0, text.indexOf('.'));
  text = text.replace(/^0+(?=\d)/, '');
  return /^\d+$/.test(text) && Number(text) > 0 ? text : '';
}
function namedRef(id, name) {
  const ref = { id: idText(id), name: clean(name, 300) };
  return ref.id || ref.name ? ref : null;
}
function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
/* "d.M.yyyy" (ör. "7.3.2026"); varsa saat kısmı yok sayılır. Geçersiz gün/ay → null. */
function parseDmy(value) {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ T].*)?$/.exec(clean(value, 40));
  if (!match) return null;
  const day = Number(match[1]), month = Number(match[2]), year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
function resultRoot(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (payload.data && typeof payload.data === 'object' && 'coreNectumResultData' in payload.data) return payload.data.coreNectumResultData;
  if ('coreNectumResultData' in payload) return payload.coreNectumResultData;
  return null;
}
function rootObject(payload) {
  const root = resultRoot(payload);
  if (Array.isArray(root)) return root.find(isObject) || null;
  return isObject(root) ? root : null;
}
function isCritical(value) {
  return value === true || value === 1 || clean(value, 10).toLowerCase() === 'true';
}

/* Ölçü yanıtındaki POM listesini tablo biçimine çevirir (model ve kalıp ortak). */
function buildTable(source, root, options) {
  const opts = options || {};
  const warnings = [];
  const table = {
    source,
    id: idText(opts.id),
    measurementId: '',
    baseSizeCode: '',
    sizeCodes: [],
    hasPassiveSizes: false,
    poms: [],
    warnings,
  };
  if (!root) { warnings.push('unexpectedShape'); return table; }
  if (!Array.isArray(root.poms)) { warnings.push(root.poms == null ? 'noPoms' : 'unexpectedShape'); }
  table.measurementId = idText(root.styleMeasurementId ?? root.patternMeasurementId);
  const rawPoms = (Array.isArray(root.poms) ? root.poms : [])
    .map((item, index) => ({ item, index }))
    .filter(entry => isObject(entry.item));

  // 1. geçiş: beden id → kod eşlemesi (pasif id'ler kodla çözülür).
  const idToCode = new Map();
  const rawColumns = Array.isArray(root.sizeColumns) ? root.sizeColumns : [];
  for (const column of rawColumns) {
    if (!isObject(column)) continue;
    const id = idText(column.productSizeId ?? column.sizeId ?? column.id);
    const code = clean(column.productSizeCode ?? column.sizeCode ?? column.code ?? column.name, 40);
    if (id && code && !idToCode.has(id)) idToCode.set(id, code);
  }
  const cellCodes = new Set();
  for (const { item } of rawPoms) {
    for (const cell of Array.isArray(item.sizeValues) ? item.sizeValues : []) {
      if (!isObject(cell)) continue;
      const id = idText(cell.productSizeId), code = clean(cell.productSizeCode, 40);
      if (code) cellCodes.add(code);
      if (id && code && !idToCode.has(id)) idToCode.set(id, code);
    }
  }
  const passiveIds = new Set((Array.isArray(root.passiveProductSizeIds) ? root.passiveProductSizeIds : []).map(idText).filter(Boolean));
  const passiveCodes = new Set([...passiveIds].map(id => idToCode.get(id)).filter(Boolean));
  table.hasPassiveSizes = root.hasPassiveSizes === true || passiveIds.size > 0;
  const isPassive = (id, code) => (id && passiveIds.has(id)) || (code && passiveCodes.has(code));

  // Sütun sırası: sizeColumns. Düz değer koddur; yalnız hücrelerde kod olarak
  // görünmeyen ama bilinen bir productSizeId'ye eşit düz değer id sayılır.
  const columnCodes = [];
  for (const column of rawColumns) {
    let code = '', id = '';
    if (isObject(column)) {
      id = idText(column.productSizeId ?? column.sizeId ?? column.id);
      code = clean(column.productSizeCode ?? column.sizeCode ?? column.code ?? column.name, 40) || idToCode.get(id) || '';
    } else {
      code = clean(column, 40);
      if (code && !cellCodes.has(code) && idToCode.has(idText(code))) { id = idText(code); code = idToCode.get(id); }
    }
    if (code && !isPassive(id, code) && !columnCodes.includes(code)) columnCodes.push(code);
  }

  // 2. geçiş: POM satırları.
  const sorted = rawPoms.slice().sort((a, b) => {
    const sa = finiteOrNull(a.item.sequence), sb = finiteOrNull(b.item.sequence);
    return (sa == null ? Infinity : sa) - (sb == null ? Infinity : sb) || a.index - b.index;
  });
  const liveCodes = [], deletedCodes = new Set(), occurrences = new Map(), keys = new Set();
  let withoutCode = 0;
  for (const { item, index } of sorted) {
    if (table.poms.length >= MAX_POMS) { warnings.push('tooManyPoms'); break; }
    const code = clean(item.pomCode, 60);
    if (!code) { withoutCode += 1; continue; }
    const occurrence = (occurrences.get(code) || 0) + 1;
    occurrences.set(code, occurrence);
    const values = {};
    for (const cell of Array.isArray(item.sizeValues) ? item.sizeValues : []) {
      if (!isObject(cell)) continue;
      const id = idText(cell.productSizeId);
      const sizeCode = clean(cell.productSizeCode, 40) || idToCode.get(id) || '';
      if (!sizeCode || isPassive(id, sizeCode)) continue;
      if (cell.styleMeasurementSizeIsDeleted === true) { deletedCodes.add(sizeCode); continue; }
      if (!liveCodes.includes(sizeCode)) liveCodes.push(sizeCode);
      const value = finiteOrNull(cell.pomSizeValue), grade = finiteOrNull(cell.gradeRuleSizeValue);
      const previous = values[sizeCode];
      if (!previous || (previous.value == null && value != null)) values[sizeCode] = { value, grade };
    }
    const measurementPomId = idText(item.styleMeasurementPomId);
    let key = measurementPomId ? `smp:${measurementPomId}` : `${code}#${occurrence}`;
    if (keys.has(key)) key = `${key}@${index}`;
    keys.add(key);
    table.poms.push({
      key,
      code,
      occurrence,
      sequence: finiteOrNull(item.sequence),
      pomId: idText(item.pomId),
      name: clean(item.pomName, 300),
      description: clean(item.description ?? item.pomDetail, 1000),
      descriptionEn: clean(item.descriptionEn, 1000),
      part: namedRef(item.pomPartId, item.pomPartName),
      gradeRule: namedRef(item.gradeRuleId, item.gradeRuleName),
      tolerance: {
        minus: magnitudeOrNull(item.toleranceMinusMetric ?? item.toleranceMinus),
        plus: magnitudeOrNull(item.tolerancePlusMetric ?? item.tolerancePlus),
      },
      critical: isCritical(item.criticalPom),
      values,
    });
  }
  if (withoutCode) warnings.push('pomWithoutCode');
  if (Array.isArray(root.poms) && !table.poms.length) warnings.push('noPoms');

  // Beden listesi: sizeColumns sırası + hücrelerde görülen ek bedenler. Yalnız
  // silinmiş hücrelerde görünen beden (canlı değeri yok) listeden çıkar.
  const sizeCodes = [];
  for (const code of [...columnCodes, ...liveCodes]) {
    if (sizeCodes.includes(code)) continue;
    if (deletedCodes.has(code) && !liveCodes.includes(code)) continue;
    if (sizeCodes.length >= MAX_SIZES) { warnings.push('tooManySizes'); break; }
    sizeCodes.push(code);
  }
  table.sizeCodes = sizeCodes;

  const baseId = idText(root.baseProductSizeId ?? root.productSizeId);
  table.baseSizeCode = clean(root.baseProductSizeCode, 40) || idToCode.get(baseId) || clean(opts.baseSizeCode, 40) || '';
  if (!table.baseSizeCode) warnings.push('baseSizeUnknown');
  else if (!sizeCodes.includes(table.baseSizeCode)) warnings.push('baseSizeNotInColumns');
  return table;
}

/* GetStyleMeasurementDetail → tablo. options: { styleId, baseSizeCode } —
   baseSizeCode yalnız yedek (bilgi yanıtının productSizeCode değeri). */
function normalizeStyleMeasurementDetail(payload, options = {}) {
  return buildTable('style', rootObject(payload), { id: options.styleId, baseSizeCode: options.baseSizeCode });
}

/* GetPatternMeasurementDetail → tablo. Kalıp detayında baz beden yoktur:
   options.baseSizeCode GetPatternMeasurementInformation'dan gelir. */
function normalizePatternMeasurementDetail(payload, options = {}) {
  return buildTable('pattern', rootObject(payload), { id: options.patternId, baseSizeCode: options.baseSizeCode });
}

/* GetStyleMeasurementInformation → başlık bilgisi. Beyaz liste: kişi adı yok. */
function normalizeStyleMeasurementInformation(payload) {
  const root = rootObject(payload);
  if (!root) return null;
  return {
    styleMeasurementId: idText(root.styleMeasurementId),
    baseSize: { id: idText(root.productSizeId), code: clean(root.productSizeCode, 40) },
    sizeRange: namedRef(root.sizeRangeId, root.sizeRangeName),
    fit3d: clean(root.fitThreeDimensionValueName, 200),
    blockFit: namedRef(root.blockFitId, root.blockFitName),
    technicalMeetingNotes: clean(root.technicalMeetingNotes, NOTE_MAX),
    modelRiskNote: clean(root.modelRiskNote, NOTE_MAX),
    createdDate: parseDmy(root.createdDate),
    modifiedDate: parseDmy(root.modifiedDate),
    latestRevisionNumber: finiteOrNull(root.latestRevisionNumber),
    basedOnRevisionNumber: finiteOrNull(root.basedOnRevisionNumber),
  };
}

/* GetPatternMeasurementInformation → kalıp başlığı (beden aralığı + baz beden). */
function normalizePatternMeasurementInformation(payload) {
  const root = rootObject(payload);
  if (!root) return null;
  const range = isObject(root.sizeRange)
    ? namedRef(root.sizeRange.sizeRangeId ?? root.sizeRange.id, root.sizeRange.sizeRangeName ?? root.sizeRange.name)
    : namedRef(root.sizeRangeId, root.sizeRangeName ?? root.sizeRange);
  return {
    patternId: idText(root.patternId),
    sizeRange: range,
    baseSize: { id: idText(root.productSizeId), code: clean(root.productSizeCode ?? root.baseProductSizeCode, 40) },
  };
}

/* GetPatternWhereUsedList — YANIT ŞEMASI YAKALANMADI. Savunmacı okuma:
   - liste: coreNectumResultData'nın kendisi dizi ise o; değilse WHERE_USED_LIST_KEYS
     sırasıyla ilk dizi alanı. Hiçbiri yoksa recognized:false.
   - model kimliği yalnız açık adlarla: styleId (ya da style.styleId). Genel `id`
     alanı kullanım kaydının kimliği olabileceğinden styleId sayılmaz (yanlış
     modeli açmaktansa listede göstermemek).
   - toplam: WHERE_USED_TOTAL_KEYS'ten ilk sayı; yoksa null. */
const WHERE_USED_LIST_KEYS = Object.freeze(['items', 'list', 'records', 'rows', 'styles', 'styleList', 'whereUsedList', 'patternWhereUsedList', 'data', 'result']);
const WHERE_USED_TOTAL_KEYS = Object.freeze(['totalCount', 'totalRecordCount', 'totalItemCount', 'recordCount', 'total']);
function normalizePatternWhereUsed(payload) {
  const root = resultRoot(payload);
  let list = null, total = null;
  if (Array.isArray(root)) list = root;
  else if (isObject(root)) {
    const key = WHERE_USED_LIST_KEYS.find(name => Array.isArray(root[name]));
    list = key ? root[key] : null;
    for (const name of WHERE_USED_TOTAL_KEYS) {
      const value = finiteOrNull(root[name]);
      if (value != null && value >= 0) { total = value; break; }
    }
  }
  const items = [], seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    if (!isObject(item)) continue;
    const style = isObject(item.style) ? item.style : {};
    const entry = {
      styleId: idText(item.styleId ?? style.styleId),
      plmCode: idText(item.plmCode ?? style.plmCode),
      styleName: clean(item.styleName ?? style.styleName, 300),
      season: clean(item.seasonName ?? item.season ?? style.seasonName, 120),
    };
    if (!entry.styleId) continue;
    if (seen.has(entry.styleId)) continue;
    seen.add(entry.styleId);
    items.push(entry);
  }
  return { recognized: Array.isArray(list), items, total, rawCount: Array.isArray(list) ? list.length : 0 };
}
/* Sayfalama: toplam biliniyorsa ona, bilinmiyorsa dolu sayfaya göre karar. */
function whereUsedHasMore(page, pageNumber, pageSize) {
  const number = Math.max(1, Math.floor(Number(pageNumber) || 1));
  const size = Math.max(1, Math.floor(Number(pageSize) || 1));
  if (!page || !page.recognized) return false;
  if (page.total != null) return number * size < page.total;
  // Tekilleştirme sayfayı kısaltabilir: ham satır sayısına bakılır.
  return Number(page.rawCount) >= size;
}

module.exports = {
  normalizeStyleMeasurementDetail,
  normalizePatternMeasurementDetail,
  normalizeStyleMeasurementInformation,
  normalizePatternMeasurementInformation,
  normalizePatternWhereUsed,
  whereUsedHasMore,
  parseDmy,
  WHERE_USED_LIST_KEYS,
  WHERE_USED_TOTAL_KEYS,
};
