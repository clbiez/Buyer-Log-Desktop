'use strict';

/* PLM ölçü tablosu route'ları: model ölçüsü, kopyalanan modelle fark, blok kalıp
   ve aynı bloğu kullanan modeller. Yalnız okuma: PLM'ye temel katmanın
   (server/lib/plm) Get… fetcher'larıyla gidilir; sıralı şerit ve normalize
   edilmiş sonuç önbelleği temelindir. Farkı istemci saf modülle hesaplar
   (public/plm-measurement-diff.js): eşik değişince PLM'ye yeniden gidilmez. */
module.exports = function registerPlmMeasurementRoutes(app, deps) {
const {
  automationError,
  express,
  loadPlmStyleLinks,
  normalizePlmId,
  upsertPlmStyleLinks,
  userAccess,
} = deps;
const plm = deps.plm || require('../lib/plm');
const measurementTable = deps.measurementTable || require('../lib/plm-measurement-table');

const AREAS = ['koleksiyon', 'cp', 'orders'];
const COMPARE_MAX_STYLES = 12;
const WHERE_USED_PAGE_SIZE = 50;
const FATAL_CODES = new Set(['CORENECTUM_API_TOKEN_INVALID', 'CORENECTUM_API_TOKEN_REQUIRED', 'PLM_REQUEST_CANCELLED']);

function languageOf(value) { return String(value || '').toLowerCase() === 'en' ? 'en' : 'tr'; }
function positiveId(value) { const number = Number(value); return Number.isSafeInteger(number) && number > 0 ? number : null; }
function linkedStyleId(plmCode) {
  if (!plmCode) return null;
  try { return positiveId(loadPlmStyleLinks().links[plmCode]?.styleId); } catch (_) { return null; }
}
function changedLinksPayload(result) {
  if (!result || !(result.added || result.updated)) return null;
  return { links: result.links, count: result.count, revision: result.revision, updatedAt: result.updatedAt };
}
function sectionError(error) {
  if (error && FATAL_CODES.has(error.code)) throw error;
  return { code: String(error && error.code || 'PLM_SECTION_FAILED'), message: String(error && error.message || '').slice(0, 300) };
}
function linkFromRow(row) {
  return { plmId: String(row.plmCode || ''), styleId: String(row.styleId), styleName: row.styleName || '', specialCode: row.specialCode || '', season: row.seasonName || '' };
}
/* styleId önceliği: istekteki styleId > kayıtlı PLM bağlantısı > PLM kodu araması. */
async function resolveStyle(api, { plmCode, styleId }, options, newLinks) {
  const explicit = positiveId(styleId);
  if (explicit) return { styleId: explicit, fromLink: false };
  const linked = linkedStyleId(plmCode);
  if (linked) return { styleId: linked, fromLink: true };
  const row = await api.findStyleByPlmCode(plmCode, options);
  newLinks.push(linkFromRow(row));
  return { styleId: row.styleId, fromLink: false };
}
const guard = () => userAccess.requireAnyArea(...AREAS);

/* Tek model: başlık (ölçü bilgisi), ölçü tablosu, kopya kaynağı ve blok kalıp.
   Bölüm hatası pencereyi düşürmez (errors[bölüm]); oturum/iptal hatası durdurur. */
app.post('/api/plm/measurement/style', guard(), express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const body = req.body || {};
    const plmCode = normalizePlmId(body.plmCode);
    if (!plmCode && !positiveId(body.styleId)) return res.status(400).json({ error: 'PLM kodu gerekli.', code: 'PLM_CODE_REQUIRED' });
    const api = plm.forUser(req.currentUser.id);
    const options = { fresh: body.fresh === true, language: languageOf(body.language) };
    const newLinks = [];
    let { styleId, fromLink } = await resolveStyle(api, { plmCode, styleId: body.styleId }, options, newLinks);
    const errors = {};
    let model = null;
    try { model = await api.modelInfo(styleId, options); } catch (error) { errors.model = sectionError(error); }
    // Kayıtlı bağlantı eskimişse (model başka PLM kodu döndürdü) PLM koduyla yeniden çözülür.
    if (fromLink && plmCode && model && model.plmCode && model.plmCode !== plmCode) {
      const row = await api.findStyleByPlmCode(plmCode, options);
      newLinks.push(linkFromRow(row));
      styleId = row.styleId;
      try { model = await api.modelInfo(styleId, options); delete errors.model; } catch (error) { model = null; errors.model = sectionError(error); }
    }
    let info = null, detail = null;
    try { info = await api.measurementInfo(styleId, options); } catch (error) { errors.info = sectionError(error); }
    try { detail = await api.measurementDetail(styleId, { ...options, includePassiveSizes: false }); } catch (error) { errors.detail = sectionError(error); }
    if (!model && !info && !detail) {
      const first = errors.detail || errors.info || errors.model;
      return res.status(502).json({ error: first.message || 'PLM ölçü bilgisi okunamadı.', code: first.code });
    }
    const header = measurementTable.measurementHeader(info);
    const blockFit = header && header.blockFit;
    const styleLinks = newLinks.length ? changedLinksPayload(upsertPlmStyleLinks(newLinks, req.currentUser)) : null;
    if (options.fresh) userAccess.appendAudit(req.currentUser, 'PLM_MEASUREMENT_REFRESH', 'corenectum', { plmId: (model && model.plmCode) || plmCode });
    res.set('Cache-Control', 'no-store').json({
      ok: true,
      style: { styleId: String(styleId), plmCode: (model && model.plmCode) || plmCode || '', styleName: (model && model.styleName) || '' },
      header,
      table: detail ? measurementTable.styleTable(detail, { styleId, baseSizeCode: header && header.baseSize.code }) : null,
      copiedFrom: model && model.copiedFrom ? {
        styleId: model.copiedFrom.styleId ? String(model.copiedFrom.styleId) : '',
        plmCode: model.copiedFrom.plmCode || '',
        styleName: model.copiedFrom.styleName || '',
      } : null,
      pattern: blockFit && blockFit.id ? { patternId: blockFit.id, name: blockFit.name } : null,
      errors,
      styleLinks,
    });
  } catch (err) { automationError(res, err, 'PLM ölçü tablosu okunamadı.'); }
});

/* Yan yana karşılaştırma için birden çok modelin ölçü tablosu. Sıralı (temel
   şeridi eşzamanlılık 1) ve önbellekli; öğe hatası listeyi düşürmez. */
app.post('/api/plm/measurement/styles', guard(), express.json({ limit: '32kb' }), async (req, res) => {
  try {
    const raw = Array.isArray(req.body && req.body.items) ? req.body.items : null;
    if (!raw) return res.status(400).json({ error: 'items (dizi) zorunlu.', code: 'VALIDATION_ERROR' });
    if (raw.length > COMPARE_MAX_STYLES) return res.status(413).json({ error: `En fazla ${COMPARE_MAX_STYLES} model karşılaştırılır.`, code: 'PLM_MEASUREMENT_COMPARE_TOO_LARGE' });
    const api = plm.forUser(req.currentUser.id);
    const options = { fresh: req.body.fresh === true, language: languageOf(req.body.language) };
    const results = [], newLinks = [], seen = new Set();
    for (const item of raw) {
      const plmCode = normalizePlmId(item && item.plmCode);
      const requested = positiveId(item && item.styleId);
      const key = requested ? `s:${requested}` : plmCode ? `p:${plmCode}` : '';
      if (!key || seen.has(key)) continue;
      seen.add(key);
      try {
        const { styleId } = await resolveStyle(api, { plmCode, styleId: requested }, options, newLinks);
        const detail = await api.measurementDetail(styleId, { ...options, includePassiveSizes: false });
        results.push({ styleId: String(styleId), plmCode, table: measurementTable.styleTable(detail, { styleId }) });
      } catch (error) {
        results.push({ styleId: requested ? String(requested) : '', plmCode, table: null, error: sectionError(error) });
      }
    }
    const styleLinks = newLinks.length ? changedLinksPayload(upsertPlmStyleLinks(newLinks, req.currentUser)) : null;
    res.set('Cache-Control', 'no-store').json({ ok: true, results, styleLinks });
  } catch (err) { automationError(res, err, 'PLM ölçü tabloları okunamadı.'); }
});

/* Blok kalıbın ölçü tablosu (kritik POM işaretli) ve başlığı. */
app.post('/api/plm/measurement/pattern', guard(), express.json({ limit: '8kb' }), async (req, res) => {
  try {
    const patternId = positiveId(req.body && req.body.patternId);
    if (!patternId) return res.status(400).json({ error: 'Geçerli bir kalıp kimliği gerekli.', code: 'PLM_PATTERN_ID_REQUIRED' });
    const api = plm.forUser(req.currentUser.id);
    const options = { fresh: req.body.fresh === true, language: languageOf(req.body.language) };
    const errors = {};
    let info = null;
    try { info = await api.patternMeasurementInfo(patternId, options); } catch (error) { errors.info = sectionError(error); }
    const header = measurementTable.patternHeader(info, patternId);
    const detail = await api.patternMeasurementDetail(patternId, options);
    res.set('Cache-Control', 'no-store').json({
      ok: true,
      pattern: header || { patternId: String(patternId), sizeRange: null, baseSize: { id: '', code: '' } },
      table: measurementTable.patternTable(detail, { patternId, baseSizeCode: header && header.baseSize.code }),
      errors,
    });
  } catch (err) { automationError(res, err, 'PLM kalıp ölçüsü okunamadı.'); }
});

/* Aynı blok kalıbı kullanan modeller (sayfalı). Yanıt şeması [Bilinmiyor]:
   satırlar temel katmanın savunmacı okuyucusundan gelir. */
app.post('/api/plm/measurement/pattern/where-used', guard(), express.json({ limit: '8kb' }), async (req, res) => {
  try {
    const patternId = positiveId(req.body && req.body.patternId);
    if (!patternId) return res.status(400).json({ error: 'Geçerli bir kalıp kimliği gerekli.', code: 'PLM_PATTERN_ID_REQUIRED' });
    const pageNumber = Math.max(1, Math.trunc(Number(req.body.pageNumber)) || 1);
    const pageSize = Math.max(1, Math.min(200, Math.trunc(Number(req.body.pageSize)) || WHERE_USED_PAGE_SIZE));
    const api = plm.forUser(req.currentUser.id);
    const options = { fresh: req.body.fresh === true, language: languageOf(req.body.language) };
    const result = await api.patternWhereUsed(patternId, { pageNumber, pageSize }, options);
    res.set('Cache-Control', 'no-store').json({ ok: true, ...measurementTable.whereUsedPage(result, pageNumber, pageSize) });
  } catch (err) { automationError(res, err, 'Kalıbı kullanan modeller okunamadı.'); }
});

return { COMPARE_MAX_STYLES, WHERE_USED_PAGE_SIZE };
};
