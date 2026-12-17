'use strict';

/* Yeni PLM veri katmanı route'ları (server/lib/plm). Yalnız okuma: PLM'ye
   hiçbir yazma isteği gitmez. İş mantığı lib/plm altında; burada yetki,
   girdi ve yanıt var. */
module.exports = function registerPlmDataRoutes(app, deps) {
const {
  automationError,
  express,
  loadPlmStyleLinks,
  normalizePlmId,
  upsertPlmStyleLinks,
  userAccess,
} = deps;
const plm = deps.plm || require('../lib/plm');

const LICENSE_RESOLVE_MAX_ITEMS = 100;
const FATAL_CODES = new Set(['CORENECTUM_API_TOKEN_INVALID', 'CORENECTUM_API_TOKEN_REQUIRED', 'PLM_REQUEST_CANCELLED']);

function languageOf(value) { return String(value || '').toLowerCase() === 'en' ? 'en' : 'tr'; }
function linkedStyleId(plmId) {
  if (!plmId) return null;
  try {
    const link = loadPlmStyleLinks().links[plmId];
    const styleId = Number(link && link.styleId);
    return Number.isSafeInteger(styleId) && styleId > 0 ? styleId : null;
  } catch (_) { return null; }
}
function changedLinksPayload(result) {
  if (!result || !(result.added || result.updated)) return null;
  return { links: result.links, count: result.count, revision: result.revision, updatedAt: result.updatedAt };
}

/* Model kartı: PLM kodu ya da styleId → A, B, C, D, E, G, renk seçenekleri.
   fresh:true = "PLM'den yenile" (önbellek atlanır ve yenilenir). */
app.post('/api/plm/style-card', userAccess.requireArea('koleksiyon'), express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const body = req.body || {};
    const plmCode = normalizePlmId(body.plmCode);
    const requestedStyleId = Number(body.styleId) > 0 ? Number(body.styleId) : null;
    if (!plmCode && !requestedStyleId) return res.status(400).json({ error: 'PLM kodu gerekli.', code: 'PLM_CODE_REQUIRED' });
    const api = plm.forUser(req.currentUser.id);
    const options = { fresh: body.fresh === true, language: languageOf(body.language) };
    const storedStyleId = requestedStyleId || linkedStyleId(plmCode);
    let card = await plm.styleCard.loadStyleCard(api, { styleId: storedStyleId, plmCode }, options);
    // Kayıtlı styleId eskimişse (kart başka PLM kodu döndürdü) PLM koduyla yeniden çözülür.
    if (plmCode && storedStyleId && card.plmCode && card.plmCode !== plmCode) {
      card = await plm.styleCard.loadStyleCard(api, { plmCode }, options);
    }
    const link = plm.styleCard.styleLinkFromCard(card);
    const styleLinks = link ? changedLinksPayload(upsertPlmStyleLinks([link], req.currentUser)) : null;
    if (options.fresh) userAccess.appendAudit(req.currentUser, 'PLM_STYLE_CARD_REFRESH', 'corenectum', { plmId: card.plmCode });
    res.set('Cache-Control', 'no-store').json({ ok: true, card, styleLinks });
  } catch (err) { automationError(res, err, 'PLM model kartı okunamadı.'); }
});

/* Lisans markasının karakter listesi (yalnız lisanslı ve karakteri boş
   modellerde kullanıcıya sorulan seçenekler). */
app.get('/api/plm/license-characters', userAccess.requireArea('koleksiyon'), async (req, res) => {
  try {
    const brandId = Number(req.query && req.query.licenseBrandId);
    if (!(Number.isSafeInteger(brandId) && brandId > 0)) return res.status(400).json({ error: 'Geçerli bir lisans markası gerekli.', code: 'PLM_LICENSE_BRAND_REQUIRED' });
    const items = await plm.forUser(req.currentUser.id).licenseCharacters(brandId);
    res.set('Cache-Control', 'no-store').json({ ok: true, items: plm.license.characterOptions(items, req.query && req.query.brandName) });
  } catch (err) { automationError(res, err, 'PLM lisans karakter listesi okunamadı.'); }
});

/* İçe aktarmada lisans: model adından tahmin yerine PLM genel bilgisi (A).
   İstekler sıralıdır (PLM'yi boğmaz); istemci büyük listeyi parçalar. Oturum
   hatası tüm isteği durdurur; istemci mevcut soru akışına düşer. */
app.post('/api/plm/license/resolve', userAccess.requireArea('koleksiyon'), express.json({ limit: '256kb' }), async (req, res) => {
  try {
    const raw = Array.isArray(req.body && req.body.items) ? req.body.items : null;
    if (!raw) return res.status(400).json({ error: 'items (dizi) zorunlu.', code: 'VALIDATION_ERROR' });
    if (raw.length > LICENSE_RESOLVE_MAX_ITEMS) return res.status(413).json({ error: `En fazla ${LICENSE_RESOLVE_MAX_ITEMS} model tek istekte çözülür.`, code: 'PLM_LICENSE_BATCH_TOO_LARGE' });
    const api = plm.forUser(req.currentUser.id);
    // Arka plan işi iptal edilince (istemci isteği keser) kalan modeller
    // PLM'den okunmaz; sıradaki çağrı kuyruğa girmeden durur.
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableFinished) controller.abort(); });
    const signal = controller.signal;
    const results = [];
    const newLinks = [];
    const seen = new Set();
    for (const item of raw) {
      if (signal.aborted) break;
      const plmId = normalizePlmId(item && item.plmId);
      if (!plmId || seen.has(plmId)) continue;
      seen.add(plmId);
      try {
        let styleId = Number(item && item.styleId) > 0 ? Number(item.styleId) : linkedStyleId(plmId);
        if (!styleId) {
          const row = await api.findStyleByPlmCode(plmId, { signal });
          styleId = row.styleId;
          newLinks.push({ plmId, styleId: String(styleId), styleName: row.styleName, specialCode: row.specialCode, season: row.seasonName || '' });
        }
        const general = await api.generalInfo(styleId, { signal });
        const license = plm.license.resolveLicense(general);
        results.push({ plmId, styleId, ...license });
      } catch (error) {
        if (error && FATAL_CODES.has(error.code)) throw error;
        results.push({ plmId, styleId: null, status: plm.license.STATUS.UNAVAILABLE, brand: null, character: null, token: null, error: { code: String(error && error.code || 'PLM_LICENSE_FAILED'), message: String(error && error.message || '').slice(0, 300) } });
      }
    }
    const styleLinks = newLinks.length ? changedLinksPayload(upsertPlmStyleLinks(newLinks, req.currentUser)) : null;
    if (signal.aborted) return;
    res.set('Cache-Control', 'no-store').json({ ok: true, results, styleLinks });
  } catch (err) {
    if (res.writableEnded || res.destroyed) return;
    automationError(res, err, 'PLM lisans bilgisi okunamadı.');
  }
});

return { LICENSE_RESOLVE_MAX_ITEMS };
};
