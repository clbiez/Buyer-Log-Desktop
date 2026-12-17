'use strict';

/* PLM ölçü tablosu — temel katmanın (server/lib/plm) normalize ettiği ölçü
 * yanıtlarını fark modülünün (public/plm-measurement-diff.js) tablo biçimine
 * çeviren ince, saf adaptör.
 *
 * Ham PLM yanıtını bu dosya OKUMAZ: zarf açma, kırpma, kimlik, tarih, kişi
 * alanı süzme ve WhereUsed dizisini bulma temel katmanın işidir (çakışmada
 * temel esastır). Burada yalnız tablo kuralları var:
 * - POM'lar sequence'e göre sıralanır; occurrence aynı pomCode içindeki 1 tabanlı
 *   sıradır (kod bir modelde birden çok kez geçebilir). Satır anahtarı
 *   styleMeasurementPomId; kalıpta `kod#sıra`.
 * - Pasif bedenler (passiveProductSizeIds, sütunda isPassive) ve isDeleted
 *   hücreleri tabloya girmez; yalnız silinmiş hücrelerde görünen beden listeden çıkar.
 * - Tolerans büyüklük olarak tutulur (PLM eksi toleransı negatif yazabilir);
 *   yön fark modülündedir.
 * - Boş ölçü ile tanınmayan yanıt ayrıdır: warnings 'noPoms' / 'unexpectedShape'.
 * Ağ, dosya, saat yok. */

const MAX_SIZES = 60;
const MAX_POMS = 600;

function text(value, max = 500) {
  return value != null && typeof value !== 'object' ? String(value).replace(/\u0000/g, '').trim().slice(0, max) : '';
}
function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function magnitude(value) {
  const number = finite(value);
  return number == null ? null : Math.abs(number);
}
function idText(value) {
  const number = typeof value === 'number' ? value : (/^\d+$/.test(text(value, 40)) ? Number(text(value, 40)) : NaN);
  return Number.isSafeInteger(number) && number > 0 ? String(number) : '';
}
function ref(id, name) {
  const out = { id: idText(id), name: text(name, 300) };
  return out.id || out.name ? out : null;
}
function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/* kind: 'style' | 'pattern'. detail: temel `measurementDetail` / `patternMeasurementDetail` çıktısı. */
function buildTable(kind, detail, options) {
  const opts = options || {};
  const warnings = [];
  const table = {
    source: kind,
    id: idText(opts.id),
    measurementId: '',
    baseSizeCode: '',
    sizeCodes: [],
    hasPassiveSizes: false,
    unit: '',
    poms: [],
    warnings,
  };
  if (!isObject(detail) || !Array.isArray(detail.poms)) { warnings.push('unexpectedShape'); return table; }
  table.measurementId = idText(detail.styleMeasurementId);
  table.unit = text(detail.unit, 20);
  const rawPoms = detail.poms.map((item, index) => ({ item, index })).filter(entry => isObject(entry.item));
  const columns = (Array.isArray(detail.sizeColumns) ? detail.sizeColumns : []).filter(isObject);

  // Beden id → kod (pasif id'ler kodla çözülür).
  const idToCode = new Map(), cellCodes = new Set();
  const remember = (id, code) => { if (id && code && !idToCode.has(id)) idToCode.set(id, code); };
  for (const column of columns) remember(idText(column.productSizeId), text(column.productSizeCode, 40));
  for (const { item } of rawPoms) {
    for (const cell of Array.isArray(item.sizeValues) ? item.sizeValues : []) {
      if (!isObject(cell)) continue;
      const code = text(cell.productSizeCode, 40);
      if (code) cellCodes.add(code);
      remember(idText(cell.productSizeId), code);
    }
  }
  const passiveIds = new Set((Array.isArray(detail.passiveProductSizeIds) ? detail.passiveProductSizeIds : []).map(idText).filter(Boolean));
  const passiveCodes = new Set([...passiveIds].map(id => idToCode.get(id)).filter(Boolean));
  for (const column of columns) if (column.isPassive === true && text(column.productSizeCode, 40)) passiveCodes.add(text(column.productSizeCode, 40));
  table.hasPassiveSizes = detail.hasPassiveSizes === true || passiveCodes.size > 0 || passiveIds.size > 0;
  const isPassive = (id, code) => Boolean((id && passiveIds.has(id)) || (code && passiveCodes.has(code)));

  // Sütun sırası. Kimliksiz sütun kodu, hücrelerde kod olarak hiç görünmüyor ama
  // bilinen bir productSizeId'ye eşitse id sayılır (sizeColumns şekli [Bilinmiyor]).
  const columnCodes = [];
  for (const column of columns) {
    let id = idText(column.productSizeId);
    let code = text(column.productSizeCode, 40) || idToCode.get(id) || '';
    if (!id && code && !cellCodes.has(code) && idToCode.has(code)) { id = code; code = idToCode.get(id); }
    if (code && !isPassive(id, code) && !columnCodes.includes(code)) columnCodes.push(code);
  }

  const sorted = rawPoms.slice().sort((a, b) => {
    const sa = finite(a.item.sequence), sb = finite(b.item.sequence);
    return (sa == null ? Infinity : sa) - (sb == null ? Infinity : sb) || a.index - b.index;
  });
  const liveCodes = [], deletedCodes = new Set(), occurrences = new Map(), keys = new Set();
  let withoutCode = 0;
  for (const { item, index } of sorted) {
    if (table.poms.length >= MAX_POMS) { warnings.push('tooManyPoms'); break; }
    const code = text(item.pomCode, 60);
    if (!code) { withoutCode += 1; continue; }
    const occurrence = (occurrences.get(code) || 0) + 1;
    occurrences.set(code, occurrence);
    const values = {};
    for (const cell of Array.isArray(item.sizeValues) ? item.sizeValues : []) {
      if (!isObject(cell)) continue;
      const id = idText(cell.productSizeId);
      const sizeCode = text(cell.productSizeCode, 40) || idToCode.get(id) || '';
      if (!sizeCode || isPassive(id, sizeCode)) continue;
      if (cell.isDeleted === true) { deletedCodes.add(sizeCode); continue; }
      if (!liveCodes.includes(sizeCode)) liveCodes.push(sizeCode);
      const value = finite(cell.pomSizeValue), grade = finite(cell.gradeRuleSizeValue);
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
      sequence: finite(item.sequence),
      pomId: idText(item.pomId),
      name: text(item.pomName, 300),
      description: text(item.description != null ? item.description : item.pomDetail, 1000),
      descriptionEn: text(item.descriptionEn, 1000),
      part: ref(item.pomPartId, item.pomPartName),
      gradeRule: ref(item.gradeRuleId, item.gradeRuleName),
      tolerance: {
        minus: magnitude(item.toleranceMinusMetric != null ? item.toleranceMinusMetric : item.toleranceMinus),
        plus: magnitude(item.tolerancePlusMetric != null ? item.tolerancePlusMetric : item.tolerancePlus),
      },
      critical: item.criticalPom === true,
      values,
    });
  }
  if (withoutCode) warnings.push('pomWithoutCode');
  if (!table.poms.length) warnings.push('noPoms');

  const sizeCodes = [];
  for (const code of [...columnCodes, ...liveCodes]) {
    if (sizeCodes.includes(code)) continue;
    if (deletedCodes.has(code) && !liveCodes.includes(code)) continue;
    if (sizeCodes.length >= MAX_SIZES) { warnings.push('tooManySizes'); break; }
    sizeCodes.push(code);
  }
  table.sizeCodes = sizeCodes;
  table.baseSizeCode = text(detail.baseProductSizeCode, 40) || idToCode.get(idText(detail.baseProductSizeId)) || text(opts.baseSizeCode, 40);
  if (!table.baseSizeCode) warnings.push('baseSizeUnknown');
  else if (!sizeCodes.includes(table.baseSizeCode)) warnings.push('baseSizeNotInColumns');
  return table;
}

/* temel `measurementDetail(styleId)` → tablo. baseSizeCode yalnız yedek
   (`measurementInfo` productSizeCode). */
function styleTable(detail, options = {}) {
  return buildTable('style', detail, { id: options.styleId, baseSizeCode: options.baseSizeCode });
}
/* temel `patternMeasurementDetail(patternId)` → tablo. Kalıp detayında baz beden
   yoktur: baseSizeCode `patternMeasurementInfo` productSizeCode'dur. */
function patternTable(detail, options = {}) {
  return buildTable('pattern', detail, { id: options.patternId, baseSizeCode: options.baseSizeCode });
}

/* temel `measurementInfo(styleId)` → pencere başlığı. Beyaz liste. */
function measurementHeader(info) {
  if (!isObject(info)) return null;
  return {
    styleMeasurementId: idText(info.styleMeasurementId),
    baseSize: { id: idText(info.productSizeId), code: text(info.productSizeCode, 40) },
    sizeRange: ref(info.sizeRangeId, info.sizeRangeName),
    fit3d: text(info.fitThreeDimensionValueName, 200),
    // blockFitId = kalıp kütüphanesindeki patternId.
    blockFit: ref(info.blockFitId, info.blockFitName),
    technicalMeetingNotes: text(info.technicalMeetingNotes, 4000),
    modelRiskNote: text(info.modelRiskNote, 4000),
    createdDate: text(info.createdDateIso, 10) || null,
    modifiedDate: text(info.modifiedDateIso, 10) || null,
    latestRevisionNumber: finite(info.latestRevisionNumber),
    basedOnRevisionNumber: finite(info.basedOnRevisionNumber),
  };
}

/* temel `patternMeasurementInfo(patternId)` → kalıp başlığı. */
function patternHeader(info, patternId) {
  if (!isObject(info)) return null;
  return {
    patternId: idText(info.patternId) || idText(patternId),
    sizeRange: ref(info.sizeRangeId, info.sizeRangeName),
    baseSize: { id: idText(info.productSizeId), code: text(info.productSizeCode, 40) },
  };
}

/* temel `patternWhereUsed(patternId, { pageNumber, pageSize })` → sayfa.
   Yanıt şeması yakalanmadı [Bilinmiyor]; temel styleId/plmCode taşıyan ilk diziyi
   okur. Burada yalnız açık alanlar alınır ve tekilleştirilir. Sayfalama: toplam
   biliniyorsa ona, bilinmiyorsa ham satırla dolu sayfaya göre. */
function whereUsedPage(result, pageNumber, pageSize) {
  const page = Math.max(1, Math.floor(Number(pageNumber) || 1));
  const size = Math.max(1, Math.floor(Number(pageSize) || 1));
  const rows = isObject(result) && Array.isArray(result.rows) ? result.rows : [];
  const total = isObject(result) ? finite(result.totalCount) : null;
  const items = [], seen = new Set();
  for (const row of rows) {
    if (!isObject(row)) continue;
    const item = {
      styleId: idText(row.styleId),
      plmCode: idText(row.plmCode),
      styleName: text(row.styleName, 300),
      season: text(row.seasonName, 120),
      workflowStatus: text(row.workflowStatusName, 160),
    };
    const key = item.styleId ? `s:${item.styleId}` : item.plmCode ? `p:${item.plmCode}` : '';
    if (!key || seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  const hasMore = total != null ? page * size < total : rows.length >= size;
  return { items, total, pageNumber: page, pageSize: size, hasMore };
}

module.exports = {
  styleTable,
  patternTable,
  measurementHeader,
  patternHeader,
  whereUsedPage,
};
