'use strict';

/* PLM Sezon Hunisi — satır okuma servisi ("BL'deki modellerim").
 *
 * BL'deki modellerin PLM kodları PLM veri katmanının styleList fetcher'ıyla
 * (server/lib/plm) 100'lük partiler hâlinde, SIRAYLA okunur. Yalnız okuma;
 * yeni uç nokta, yeni HTTP istemcisi ya da ayrı önbellek yoktur: tamamlanmış
 * yanıtı veri katmanının kendi önbelleği tutar (list varlığı), `fresh: true`
 * onu atlar ("PLM'den yenile").
 *
 * Her istenen PLM kodu sonuçta tam olarak bir yerdedir; hiçbiri sessizce
 * kaybolmaz:
 *   rows       — huniye giren model satırları (beyaz listeli alanlar),
 *   notFound   — PLM'de bu kodla satır yok,
 *   ambiguous  — kod birden çok styleId'ye eşleşti; otomatik seçim yapılmadı
 *                (findStyleByPlmCode ile aynı kural),
 *   unreadable — partisi okunamadı ya da sayfa sınırında tamamlanamadı.
 * Oturum hatası ve iptal işi durdurur (fırlatılır); diğer parti hataları
 * yalnız o partiyi "okunamadı" yapar.
 */

const engine = require('../../public/plm-season-funnel-engine');

const BATCH_SIZE = 100;
// styleList sayfa üst sınırı (plm-fetchers STYLE_LIST_MAX_PAGE_SIZE).
const PAGE_SIZE = 200;
/* 100 kodluk partide 200'lük sayfa normalde tek istektir; set parçaları
   (includeSetChildParts) satır sayısını artırabilir. Sınır dolarsa partinin
   bulunamayan kodları "okunamadı" sayılır, "PLM'de yok" denmez. */
const MAX_PAGES_PER_BATCH = 5;
// 10 = "virgülle ayrılmış listede var" (plm-fetchers FILTER_OPERATORS.IN_LIST).
const IN_LIST = 10;
const MAX_ERRORS = 5;
const FATAL_CODES = new Set(['CORENECTUM_API_TOKEN_INVALID', 'CORENECTUM_API_TOKEN_REQUIRED', 'PLM_REQUEST_CANCELLED']);

function chunks(values, size) {
  const out = [];
  for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
  return out;
}

function cancelled() {
  return Object.assign(new Error('PLM isteği iptal edildi.'), { code: 'PLM_REQUEST_CANCELLED', statusCode: 499 });
}

function safeError(error) {
  return {
    code: String(error && error.code || 'PLM_FUNNEL_BATCH_FAILED').slice(0, 80),
    message: String(error && error.message || '').replace(/\s+/g, ' ').trim().slice(0, 240),
  };
}

/* api: plm.forUser(userId) (ya da testte aynı arayüzlü sahte).
   input: { plmCodes } — engine.validateFunnelScope kuralı. */
async function loadFunnelRows(api, input, options = {}) {
  if (!api || typeof api.styleList !== 'function') throw new TypeError('PLM API gerekli.');
  const scope = engine.validateFunnelScope({ plmCodes: input && input.plmCodes });
  const signal = options.signal || null;
  const requested = new Set(scope.plmCodes);
  const stylesByCode = new Map();
  const unreadable = new Set();
  const errors = [];
  let requests = 0;

  for (const batch of chunks(scope.plmCodes, BATCH_SIZE)) {
    if (signal && signal.aborted) throw cancelled();
    let complete = false;
    try {
      for (let pageNumber = 1; pageNumber <= MAX_PAGES_PER_BATCH; pageNumber += 1) {
        const result = await api.styleList({
          pageNumber,
          pageSize: PAGE_SIZE,
          filters: [{ column: 'plmCode', operator: IN_LIST, value: batch }],
          includeSetChildParts: true,
        }, { fresh: options.fresh === true, signal: signal || undefined });
        requests += 1;
        const records = result && Array.isArray(result.rows) ? result.rows : [];
        for (const raw of records) {
          const row = engine.normalizeFunnelRow(raw);
          // Set parçaları gibi istenmeyen satırlar huniye girmez.
          if (!row || !requested.has(row.plmCode)) continue;
          const styles = stylesByCode.get(row.plmCode) || new Map();
          if (!styles.has(row.key)) styles.set(row.key, row);
          stylesByCode.set(row.plmCode, styles);
        }
        const total = result && Number.isFinite(result.totalCount) ? result.totalCount : null;
        if (records.length < PAGE_SIZE || (total != null && pageNumber * PAGE_SIZE >= total)) { complete = true; break; }
      }
    } catch (error) {
      if ((signal && signal.aborted) || (error && FATAL_CODES.has(error.code))) throw error;
      if (errors.length < MAX_ERRORS) errors.push(safeError(error));
    }
    if (!complete) for (const code of batch) if (!stylesByCode.has(code)) unreadable.add(code);
  }

  const rows = [];
  const notFound = [];
  const ambiguous = [];
  for (const code of scope.plmCodes) {
    const styles = stylesByCode.get(code);
    if (!styles) { if (!unreadable.has(code)) notFound.push(code); continue; }
    if (styles.size > 1) { ambiguous.push(code); continue; }
    rows.push(...styles.values());
  }
  return {
    requested: scope.plmCodes.length,
    rows,
    notFound,
    ambiguous,
    unreadable: scope.plmCodes.filter(code => unreadable.has(code)),
    errors,
    requests,
    fetchedAt: new Date(typeof options.now === 'function' ? options.now() : Date.now()).toISOString(),
  };
}

module.exports = { BATCH_SIZE, PAGE_SIZE, MAX_PAGES_PER_BATCH, loadFunnelRows };
