'use strict';

/* PLM model kartında BOM kontrolü (tek model, salt okuma). Ayrıntı:
   server/lib/plm-bom-check.js. detail:false (varsayılan) PLM'e istek
   göndermez: yerel BOM deposu + kartın genel bilgisi. detail:true yalnız bu
   modeli PLM'den okur (kullanıcı "Ayrıntılı kontrol"ü açınca). */
module.exports = function registerPlmBomCheckRoutes(app, deps) {
const { automationError, express, normalizePlmId, userAccess } = deps;
const plm = deps.plm || require('../lib/plm');
const bomCheck = deps.bomCheck || require('../lib/plm-bom-check');
const store = deps.store || require('../lib/plm-bom-store');

function languageOf(value) { return String(value || '').toLowerCase() === 'en' ? 'en' : 'tr'; }

app.post('/api/plm/bom-check', userAccess.requireArea('koleksiyon'), express.json({ limit: '32kb' }), async (req, res) => {
  try {
    const body = req.body || {};
    const plmCode = normalizePlmId(body.plmCode);
    if (!plmCode) return res.status(400).json({ error: 'PLM kodu gerekli.', code: 'PLM_CODE_REQUIRED' });
    if (body.detail !== true) {
      const out = bomCheck.localCheck({ plmCode, general: body.general }, { store, licence: plm.license });
      return res.set('Cache-Control', 'no-store').json({ ok: true, ...out });
    }
    // Kart kapanırsa kalan PLM okumaları iptal edilir.
    const controller = new AbortController();
    if (typeof res.on === 'function') res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    const out = await bomCheck.detailCheck({ plmCode, styleId: body.styleId }, {
      api: plm.forUser(req.currentUser.id), licence: plm.license, language: languageOf(body.language), signal: controller.signal,
    });
    res.set('Cache-Control', 'no-store').json({ ok: true, ...out });
  } catch (err) { automationError(res, err, 'PLM BOM kontrolü yapılamadı.'); }
});
};
