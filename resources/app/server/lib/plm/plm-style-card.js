'use strict';

/* PLM model kartı toplayıcısı.
 *
 * PLM koduyla (ya da bilinen styleId ile) tek modelin kart verisini SIRAYLA
 * çeker: A genel, B model, C diğer, D beden/fit, E FMH, G tarihler, renk
 * seçenekleri. Bir bölüm hata verirse kart diğer bölümlerle döner ve hata
 * bölüm adıyla raporlanır; oturum/iptal hatası tüm işi durdurur (kalan
 * istekler de aynı hatayı alırdı). Hiçbir bölüm okunamazsa ilk hata atılır. */

const { resolveLicense } = require('./plm-license');

const SECTIONS = Object.freeze([
  ['general', 'generalInfo'],
  ['model', 'modelInfo'],
  ['other', 'otherInfo'],
  ['size', 'sizeInfo'],
  ['fmh', 'fmhInfo'],
  ['dates', 'dateInfo'],
  ['options', 'styleOptions'],
]);
const FATAL_CODES = new Set(['CORENECTUM_API_TOKEN_INVALID', 'CORENECTUM_API_TOKEN_REQUIRED', 'PLM_REQUEST_CANCELLED']);

function errorSummary(error) {
  return { code: String(error && error.code || 'PLM_SECTION_FAILED').slice(0, 80), message: String(error && error.message || error || '').slice(0, 300) };
}

async function loadStyleCard(api, input = {}, options = {}) {
  const requestOptions = { fresh: Boolean(options.fresh), signal: options.signal, language: options.language };
  let identity = null;
  let styleId = Number(input.styleId) > 0 ? Number(input.styleId) : null;
  if (!styleId) {
    identity = await api.findStyleByPlmCode(input.plmCode, requestOptions);
    styleId = identity.styleId;
  }
  const card = { styleId, plmCode: '', styleName: '', identity, errors: {} };
  let firstError = null;
  for (const [section, method] of SECTIONS) {
    try {
      card[section] = await api[method](styleId, requestOptions);
    } catch (error) {
      if (error && FATAL_CODES.has(error.code)) throw error;
      firstError = firstError || error;
      card[section] = null;
      card.errors[section] = errorSummary(error);
    }
  }
  if (SECTIONS.every(([section]) => card[section] == null)) throw firstError;
  const general = card.general || {}, model = card.model || {};
  card.plmCode = general.plmCode || model.plmCode || (identity && identity.plmCode) || String(input.plmCode || '');
  card.styleName = general.styleName || model.styleName || (identity && identity.styleName) || '';
  card.license = resolveLicense(card.general);
  card.children = model.isSet === true
    ? (model.childs || []).map(child => ({ styleId: child.styleId, plmCode: child.plmCode, styleName: child.styleName, lcwCode: child.lcwCode }))
      .filter(child => child.plmCode && child.plmCode !== card.plmCode)
    : [];
  card.fetchedAt = new Date().toISOString();
  return card;
}

/* plm-style-links kaydı: PLM kodu ↔ styleId. */
function styleLinkFromCard(card) {
  if (!card || !card.styleId || !card.plmCode) return null;
  const general = card.general || {}, model = card.model || {};
  return {
    plmId: card.plmCode,
    styleId: String(card.styleId),
    styleName: card.styleName,
    specialCode: general.lcwCode || model.lcwCode || (card.identity && card.identity.specialCode) || '',
    season: general.seasonName || (card.identity && card.identity.seasonName) || '',
  };
}

module.exports = { SECTIONS, loadStyleCard, styleLinkFromCard };
