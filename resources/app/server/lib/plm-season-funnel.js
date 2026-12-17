'use strict';

/* PLM Sezon Hunisi — SAF motor.
 *
 * Ağ, oturum, dosya sistemi bilmez. Sayfa okuması dışarıdan verilen
 * `fetchPage({ pageNumber, pageSize, signal })` ile yapılır; ağ tarafı ve
 * GetStyleList gövdesinin geri kalanı PLM veri katmanındadır. Böylece aşama
 * sırası, gruplama ve sayfa döngüsünün durma koşulları belirlenimci olarak
 * sınanır.
 *
 * Aşama sırası: CoreNectum iş akışı durumu id'leri sıralı DEĞİLDİR
 * ("1- In Design Process" id 13, "5-Approved / Create Product Card" id 14).
 * Sıra yalnız ad önekindeki numaradan alınır; id'ye asla bakılmaz.
 *
 * Satır alanları: workflowStatusName, orderStatusName, merchSubGroupName ve
 * buyerGroupName adları GetStyleList kaydında kaynakta doğrulanmış adlardır
 * (agent-browser-connector CORENECTUM_EXTRA_FIELDS). Id alanları (seasonId,
 * merchSubGroupId, buyerGroupId, workflowStatusId) liste filtre kolonu
 * adlarından çıkarıldı; PLM veri katmanının fixture'ıyla doğrulanmalıdır.
 *
 * Gizlilik: satırdan yalnız ROW_FIELDS kopyalanır. Kişi adı taşıyabilecek
 * alanlar (tasarımcı, alıcı, oluşturan…) hiçbir koşulda dışarı çıkmaz.
 */

const { coreId, styleListRecords } = require('./corenectum-style-api');

// 10 = "virgülle ayrılmış listede var" (canlı trafikte görüldü).
const FILTER_OPERATOR_IN = 10;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
/* 60 × 50 = 3000 satır. Sınır aşılırsa sonuç sessizce kesilmez, "kısmi"
   olarak işaretlenir. */
const DEFAULT_MAX_PAGES = 60;
const MAX_PAGES_LIMIT = 500;
const MAX_BL_MODELS = 2000;
const MAX_FILTER_IDS = 200;
const UNKNOWN_KEY = '__unknown__';
const MODES = Object.freeze(['bl', 'season']);
const BREAKDOWNS = Object.freeze(['merchSubGroup', 'orderStatus']);
const STOP_REASONS = Object.freeze(['short-page', 'total-reached', 'repeated-page', 'max-pages', 'error']);
// Sorgu gövdesindeki kolon sırası sabittir: aynı kapsam → aynı gövde.
const SEASON_FILTER_COLUMNS = Object.freeze([
  ['seasonIds', 'seasonId'],
  ['merchSubGroupIds', 'merchSubGroupId'],
  ['buyerGroupIds', 'buyerGroupId'],
  ['workflowStatusIds', 'workflowStatusId'],
  ['productTypeIds', 'productTypeId'],
]);
const ROW_FIELDS = Object.freeze([
  'key', 'styleId', 'plmCode', 'styleName',
  'seasonId', 'seasonName',
  'merchSubGroupId', 'merchSubGroupName',
  'buyerGroupId', 'buyerGroupName',
  'workflowStatusId', 'workflowStatusName',
  'orderStatusName',
]);
const STAGE_PREFIX = /^\s*(\d{1,3})\s*[-–—.)]/;

function clean(value, max = 300) {
  return String(value == null ? '' : value).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function compareText(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'tr', { numeric: true, sensitivity: 'base' });
}
function funnelError(code, message, messageEn, details) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = 400;
  error.messageEn = messageEn;
  if (details) error.details = details;
  return error;
}

/* Ham GetStyleList kaydı ya da zaten normalize edilmiş satır → yalnız
   ROW_FIELDS. İdempotenttir. Kimliksiz kayıt (styleId ve plmCode yok) null. */
function normalizeFunnelRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const styleId = coreId(raw.styleId);
  const plmCode = coreId(raw.plmCode);
  if (!styleId && !plmCode) return null;
  return {
    key: styleId ? `s:${styleId}` : `p:${plmCode}`,
    styleId,
    plmCode,
    styleName: clean(raw.styleName),
    seasonId: coreId(raw.seasonId),
    seasonName: clean(raw.seasonName, 120),
    merchSubGroupId: coreId(raw.merchSubGroupId),
    merchSubGroupName: clean(raw.merchSubGroupName, 160),
    buyerGroupId: coreId(raw.buyerGroupId),
    buyerGroupName: clean(raw.buyerGroupName, 160),
    workflowStatusId: coreId(raw.workflowStatusId),
    workflowStatusName: clean(raw.workflowStatusName, 160),
    orderStatusName: clean(raw.orderStatusName, 160),
  };
}

/* "1- In Design Process" → 1, "5-Approved / …" → 5, "12. X" → 12.
   Ayraçsız ("2024 Season") ya da numarasız ad → null. */
function stageOrderNumber(name) {
  const match = STAGE_PREFIX.exec(String(name == null ? '' : name));
  return match ? Number(match[1]) : null;
}

/* Numaralılar numara sırasıyla, sonra numarasızlar ada göre, en sonda
   "Bilinmiyor". Eşitlikte ad, sonra anahtar: sıra girdiye bağlı değildir. */
function compareStages(a, b) {
  if (a.unknown !== b.unknown) return a.unknown ? 1 : -1;
  const an = a.order, bn = b.order;
  if ((an == null) !== (bn == null)) return an == null ? 1 : -1;
  if (an != null && an !== bn) return an - bn;
  return compareText(a.name, b.name) || compareText(a.key, b.key);
}

function stageIdentity(row) {
  if (row.workflowStatusId) return { key: `w:${row.workflowStatusId}`, id: row.workflowStatusId, name: row.workflowStatusName, unknown: false };
  if (row.workflowStatusName) return { key: `n:${row.workflowStatusName.toLocaleLowerCase('tr-TR')}`, id: '', name: row.workflowStatusName, unknown: false };
  return { key: UNKNOWN_KEY, id: '', name: '', unknown: true };
}

function segmentIdentity(row, breakdown) {
  if (breakdown === 'merchSubGroup') {
    if (row.merchSubGroupId) return { key: `g:${row.merchSubGroupId}`, id: row.merchSubGroupId, name: row.merchSubGroupName, unknown: false };
    if (row.merchSubGroupName) return { key: `n:${row.merchSubGroupName.toLocaleLowerCase('tr-TR')}`, id: '', name: row.merchSubGroupName, unknown: false };
  } else if (row.orderStatusName) {
    return { key: `n:${row.orderStatusName.toLocaleLowerCase('tr-TR')}`, id: '', name: row.orderStatusName, unknown: false };
  }
  return { key: UNKNOWN_KEY, id: '', name: '', unknown: true };
}

function compareSegments(a, b) {
  if (a.unknown !== b.unknown) return a.unknown ? 1 : -1;
  return (b.count - a.count) || compareText(a.name, b.name) || compareText(a.key, b.key);
}

function compareModels(a, b) {
  return compareText(a.plmCode, b.plmCode) || compareText(a.styleId, b.styleId);
}

function idSet(values) {
  const out = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const id = coreId(value);
    if (id) out.add(id);
  }
  return out;
}

/* Huni: aşama (iş akışı durumu) × kırılım (alt grup ya da sipariş aşaması).
   options.seasonIds verilirse yalnız o sezonlar; sezonsuz/dış sezon satırlar
   `excluded` sayısında görünür, sessizce kaybolmaz. */
function buildFunnel(rows, options = {}) {
  const breakdown = options.breakdown == null ? 'merchSubGroup' : options.breakdown;
  if (!BREAKDOWNS.includes(breakdown)) throw funnelError('PLM_FUNNEL_INVALID_BREAKDOWN', 'Geçersiz huni kırılımı.', 'Invalid funnel breakdown.');
  const seasons = idSet(options.seasonIds);
  const seen = new Set();
  const models = [];
  let duplicates = 0, skipped = 0, excluded = 0;
  for (const raw of Array.isArray(rows) ? rows : []) {
    const row = normalizeFunnelRow(raw);
    if (!row) { skipped += 1; continue; }
    if (seen.has(row.key)) { duplicates += 1; continue; }
    seen.add(row.key);
    if (seasons.size && !seasons.has(row.seasonId)) { excluded += 1; continue; }
    models.push(row);
  }
  models.sort(compareModels);

  const stageMap = new Map();
  const segmentTotals = new Map();
  for (const row of models) {
    const stageId = stageIdentity(row);
    let stage = stageMap.get(stageId.key);
    if (!stage) {
      stage = { ...stageId, order: stageId.unknown ? null : stageOrderNumber(stageId.name), count: 0, modelKeys: [], segments: new Map() };
      stageMap.set(stageId.key, stage);
    }
    const segmentId = segmentIdentity(row, breakdown);
    let segment = stage.segments.get(segmentId.key);
    if (!segment) { segment = { ...segmentId, count: 0, modelKeys: [] }; stage.segments.set(segmentId.key, segment); }
    let total = segmentTotals.get(segmentId.key);
    if (!total) { total = { ...segmentId, count: 0 }; segmentTotals.set(segmentId.key, total); }
    stage.count += 1; stage.modelKeys.push(row.key);
    segment.count += 1; segment.modelKeys.push(row.key);
    total.count += 1;
  }

  // Lejant sırası tüm huni için tek: her aşamada aynı kırılım aynı yerde.
  const segments = [...segmentTotals.values()].sort(compareSegments);
  const segmentRank = new Map(segments.map((segment, index) => [segment.key, index]));
  const stages = [...stageMap.values()].sort(compareStages).map(stage => ({
    key: stage.key,
    id: stage.id,
    name: stage.name,
    order: stage.order,
    unknown: stage.unknown,
    count: stage.count,
    modelKeys: stage.modelKeys,
    segments: [...stage.segments.values()].sort((a, b) => segmentRank.get(a.key) - segmentRank.get(b.key)),
  }));
  return { breakdown, total: models.length, duplicates, skipped, excluded, stages, segments, models };
}

/* Huni parçasına tıklama → model listesi. segmentKey yoksa aşamanın tümü. */
function modelsFor(funnel, stageKey, segmentKey) {
  const stage = funnel && Array.isArray(funnel.stages) ? funnel.stages.find(item => item.key === stageKey) : null;
  if (!stage) return [];
  let keys = stage.modelKeys;
  if (segmentKey != null) {
    const segment = stage.segments.find(item => item.key === segmentKey);
    keys = segment ? segment.modelKeys : [];
  }
  const byKey = new Map(funnel.models.map(row => [row.key, row]));
  return keys.map(key => byKey.get(key)).filter(Boolean);
}

/* Filtre seçenekleri kullanıcının kendi model satırlarından türetilir; ayrı
   lookup çağrısı yoktur. Filtre id ister: id'siz değerler seçenek olamaz,
   bu satırların sayısı `withoutId` içinde görünür. */
function filterOptions(rows) {
  const groups = { seasons: ['seasonId', 'seasonName'], merchSubGroups: ['merchSubGroupId', 'merchSubGroupName'], buyerGroups: ['buyerGroupId', 'buyerGroupName'] };
  const out = { withoutId: {} };
  const seen = new Set();
  const unique = [];
  for (const raw of Array.isArray(rows) ? rows : []) {
    const row = normalizeFunnelRow(raw);
    if (!row || seen.has(row.key)) continue;
    seen.add(row.key);
    unique.push(row);
  }
  for (const [name, [idField, nameField]] of Object.entries(groups)) {
    const map = new Map();
    let withoutId = 0;
    for (const row of unique) {
      const id = row[idField];
      if (!id) { if (row[nameField]) withoutId += 1; continue; }
      const entry = map.get(id) || { id, name: row[nameField], count: 0 };
      if (!entry.name && row[nameField]) entry.name = row[nameField];
      entry.count += 1;
      map.set(id, entry);
    }
    out[name] = [...map.values()].sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id));
    out.withoutId[name] = withoutId;
  }
  return out;
}

function normalizeIdList(values, field) {
  const list = Array.isArray(values) ? values : (values == null || values === '' ? [] : [values]);
  const ids = new Set();
  for (const value of list) {
    const id = coreId(value);
    if (!id) throw funnelError('PLM_FUNNEL_INVALID_ID', `Geçersiz kimlik (${field}).`, `Invalid id (${field}).`, { field });
    ids.add(id);
  }
  if (ids.size > MAX_FILTER_IDS) throw funnelError('PLM_FUNNEL_FILTER_TOO_LARGE', 'Filtrede çok fazla değer var.', 'The filter has too many values.', { field, max: MAX_FILTER_IDS });
  return [...ids].sort((a, b) => compareText(a, b));
}

/* İstek kapsamını doğrular ve normalize eder (sıralı, tekil id'ler).
   "season" (PLM'de tüm sezon): sezon + en az bir alt grup ya da buyer grup
   ZORUNLU (PLM yükü). "bl" (BL'deki modellerim): PLM kodu listesi zorunlu. */
function validateFunnelScope(input = {}) {
  const mode = input && input.mode;
  if (!MODES.includes(mode)) throw funnelError('PLM_FUNNEL_INVALID_MODE', 'Geçersiz huni modu.', 'Invalid funnel mode.');
  const scope = { mode };
  for (const [field] of SEASON_FILTER_COLUMNS) scope[field] = normalizeIdList(input[field], field);
  if (mode === 'bl') {
    const list = Array.isArray(input.plmCodes) ? input.plmCodes : [];
    const codes = new Set();
    for (const value of list) {
      const code = coreId(value);
      if (!code) throw funnelError('PLM_FUNNEL_INVALID_ID', 'Geçersiz PLM kodu.', 'Invalid PLM code.', { field: 'plmCodes' });
      codes.add(code);
    }
    if (!codes.size) throw funnelError('PLM_FUNNEL_MODELS_REQUIRED', 'Hunide gösterilecek PLM kodlu model yok.', 'There are no models with a PLM code to show in the funnel.');
    if (codes.size > MAX_BL_MODELS) throw funnelError('PLM_FUNNEL_TOO_MANY_MODELS', 'Huni için çok fazla model seçildi.', 'Too many models were selected for the funnel.', { max: MAX_BL_MODELS });
    scope.plmCodes = [...codes].sort((a, b) => compareText(a, b));
  } else {
    if (!scope.seasonIds.length) throw funnelError('PLM_FUNNEL_SEASON_REQUIRED', 'Sezon seçin.', 'Select a season.');
    if (!scope.merchSubGroupIds.length && !scope.buyerGroupIds.length) {
      throw funnelError('PLM_FUNNEL_FILTER_REQUIRED', 'Tüm sezon için en az bir alt grup ya da buyer grup seçin.', 'For the whole season, select at least one subgroup or buyer group.');
    }
  }
  return scope;
}

/* "season" kapsamı → GetStyleList filterCriterias. Gövdenin geri kalanı
   (sayfa, searchCriteria…) PLM veri katmanındadır. */
function seasonFilterCriterias(scopeInput) {
  const scope = validateFunnelScope(scopeInput);
  if (scope.mode !== 'season') throw funnelError('PLM_FUNNEL_INVALID_MODE', 'Bu filtre yalnız tüm sezon modu içindir.', 'This filter is only for the whole-season mode.');
  return SEASON_FILTER_COLUMNS
    .filter(([field]) => scope[field].length)
    .map(([field, column]) => ({ filterColumnName: column, filterOperator: FILTER_OPERATOR_IN, filterValue: scope[field].join(',') }));
}

function clampInt(value, min, max, fallback) {
  const number = Math.trunc(Number(value));
  if (!Number.isFinite(number) || number < min) return fallback;
  return Math.min(max, number);
}

function isAbortError(error) {
  return Boolean(error && (error.name === 'AbortError' || error.code === 'ABORT_ERR'));
}

function abortReason(signal) {
  if (signal && signal.reason !== undefined) return signal.reason;
  const error = new Error('İşlem iptal edildi.');
  error.name = 'AbortError';
  return error;
}

/* fetchPage dönüşü: kayıt dizisi, { records, totalCount } ya da ham
   GetStyleList yanıtı. Ham yanıtta toplam alanı bilinmediği için null. */
function pageRecords(page) {
  if (Array.isArray(page)) return { records: page, totalCount: null };
  if (page && Array.isArray(page.records)) {
    const total = Number(page.totalCount);
    return { records: page.records, totalCount: Number.isSafeInteger(total) && total >= 0 ? total : null };
  }
  return { records: styleListRecords(page), totalCount: null };
}

/* Sayfaları SIRAYLA okur (eşzamanlı istek yok). Durma koşulları:
   - short-page: sayfa pageSize'dan kısa → liste bitti;
   - total-reached: bildirilen toplam kadar kayıt alındı;
   - repeated-page: sayfa hiç yeni model getirmedi (sunucu sayfa numarasını
     yok sayıyor olabilir) → sonsuz döngü yerine KISMİ;
   - max-pages: üst sınır doldu ve son sayfa doluydu → KISMİ;
   - error: 2. ve sonraki sayfada hata → alınanlar korunur, KISMİ.
   İlk sayfadaki hata ve iptal fırlatılır. */
async function collectPages(fetchPage, options = {}) {
  if (typeof fetchPage !== 'function') throw new TypeError('fetchPage gerekli.');
  const pageSize = clampInt(options.pageSize, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE);
  const maxPages = clampInt(options.maxPages, 1, MAX_PAGES_LIMIT, DEFAULT_MAX_PAGES);
  const signal = options.signal || null;
  const rows = [];
  const seen = new Set();
  let pages = 0, received = 0, duplicates = 0, skipped = 0, totalCount = null;
  const finish = (stopReason, partial, error) => ({
    rows, pages, received, duplicates, skipped, totalCount, partial, stopReason,
    error: error ? { code: String(error.code || 'PLM_FUNNEL_PAGE_FAILED'), message: clean(error.message, 240) } : null,
  });
  for (let pageNumber = 1; ; pageNumber += 1) {
    if (signal && signal.aborted) throw abortReason(signal);
    if (pageNumber > maxPages) return finish('max-pages', true);
    let page;
    try {
      page = await fetchPage({ pageNumber, pageSize, signal });
    } catch (error) {
      if ((signal && signal.aborted) || isAbortError(error) || pageNumber === 1) throw error;
      return finish('error', true, error);
    }
    if (signal && signal.aborted) throw abortReason(signal);
    pages += 1;
    const { records, totalCount: total } = pageRecords(page);
    if (total != null) totalCount = total;
    received += records.length;
    let added = 0;
    for (const raw of records) {
      const row = normalizeFunnelRow(raw);
      if (!row) { skipped += 1; continue; }
      if (seen.has(row.key)) { duplicates += 1; continue; }
      seen.add(row.key);
      rows.push(row);
      added += 1;
    }
    if (records.length < pageSize) return finish('short-page', totalCount != null && received < totalCount);
    if (totalCount != null && received >= totalCount) return finish('total-reached', false);
    if (!added) return finish('repeated-page', true);
  }
}

module.exports = {
  FILTER_OPERATOR_IN,
  DEFAULT_PAGE_SIZE,
  DEFAULT_MAX_PAGES,
  MAX_BL_MODELS,
  MAX_FILTER_IDS,
  UNKNOWN_KEY,
  MODES,
  BREAKDOWNS,
  STOP_REASONS,
  ROW_FIELDS,
  normalizeFunnelRow,
  stageOrderNumber,
  buildFunnel,
  modelsFor,
  filterOptions,
  validateFunnelScope,
  seasonFilterCriterias,
  collectPages,
};
