'use strict';

/* PLM Sezon Hunisi route'u ("BL'deki modellerim"). Yalnız okuma; iş mantığı
   server/lib/plm-season-funnel-service.js ve public/plm-season-funnel-engine.js
   içinde. Huni hesabı (aşama sırası, kırılım, filtre) istemcide yapılır;
   burada yalnız yetki, girdi ve beyaz listeli satırlar var. */
module.exports = function registerPlmSeasonFunnelRoutes(app, deps) {
const {
  automationError,
  express,
  userAccess,
} = deps;
const plm = deps.plm || require('../lib/plm');
const service = deps.service || require('../lib/plm-season-funnel-service');

/* { plmCodes: string[] (en çok 2000), fresh } → { ok, rows, notFound,
   ambiguous, unreadable, errors, requested, requests, fetchedAt }.
   Bağlantı kesilirse kalan partiler okunmaz. */
app.post('/api/plm/season-funnel', userAccess.requireArea('koleksiyon'), express.json({ limit: '64kb' }), async (req, res) => {
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableFinished) controller.abort(); });
  try {
    const body = req.body || {};
    const fresh = body.fresh === true;
    const result = await service.loadFunnelRows(plm.forUser(req.currentUser.id), { plmCodes: body.plmCodes }, { fresh, signal: controller.signal });
    if (controller.signal.aborted) return;
    if (fresh) userAccess.appendAudit(req.currentUser, 'PLM_SEASON_FUNNEL_REFRESH', 'corenectum', { requested: result.requested });
    res.set('Cache-Control', 'no-store').json({ ok: true, ...result });
  } catch (err) {
    if (controller.signal.aborted) return;
    automationError(res, err, 'PLM sezon hunisi okunamadı.');
  }
});
};
