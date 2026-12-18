'use strict';

/* CP Yol görünümü uçları (2026-12-18).
 *  - T&A şablonu: ekip kuralı (Üretim takvimi gibi). Okuma CP/Siparişler alanı,
 *    yazma iş kuralı yetkisi ister; Moderatör yayımıyla ekibe dağılır.
 *  - Kilometre taşları: ekip ortak sipariş alanı (cp-order 'milestones').
 *    Okuma yalnız kullanıcının görebildiği siparişler; yazma siparişi düzenleme
 *    kapsamı ister (sahip kuralı yok: notlar gibi ortak alan). Taş bazlı
 *    karşılaştırmalı kayıt: başka bir siparişin ya da aynı siparişin başka
 *    taşının yazımı bu kaydı reddettirmez ve bu kayıt onları ezmez. */

const BLCpRoad = require('../../public/cp-road-engine');

const MAX_READ_ITEMS = 1000;
const MAX_WRITE_ITEMS = 200;

module.exports = function registerCpRoadRoutes(app, deps) {
  const {
    apiError,
    canViewOrderCode,
    express,
    lineKeyOf,
    liveEvents,
    loadOverrides,
    noteActorOf,
    patchCpMilestones,
    publishSharedMasterChange,
    rejectUnauthorizedOrders,
    replaceCpRoadTemplate,
    requestClientId,
    requestRevision,
    userAccess,
  } = deps;

  app.get('/api/cp-road/template', userAccess.requireAnyArea('cp', 'orders'), (req, res) => {
    const ov = loadOverrides();
    const revision = Number(ov._revisions && ov._revisions.cpRoadTemplate) || 0;
    res.set('ETag', `"${revision}"`).set('Cache-Control', 'no-store');
    res.json({ template: BLCpRoad.normalizeTemplate(ov.cpRoadTemplate), revision, example: ov.cpRoadTemplate == null });
  });

  app.put('/api/cp-road/template', userAccess.requireArea('cp'), userAccess.requirePermission('manageBusinessRules'), express.json({ limit: '64kb' }), (req, res) => {
    try {
      const saved = replaceCpRoadTemplate((req.body || {}).template, requestRevision(req));
      userAccess.appendAudit(req.currentUser, 'CP_ROAD_TEMPLATE_UPDATE', 'cp', { milestones: Object.keys(saved.template.items).length, revision: saved.revision });
      publishSharedMasterChange('cpRoadTemplate', req);
      res.set('ETag', `"${saved.revision}"`);
      res.json({ ok: true, ...saved, example: false });
    } catch (err) {
      if (err && err.code === 'VALIDATION_ERROR') return res.status(400).json({ error: err.message, code: err.code, details: err.details || [] });
      apiError(res, err, 'T&A şablonu kaydedilemedi.');
    }
  });

  /* body: {items:[{ref, orderCode, model, ccode}]} → {items:[{ref, key, milestones}]}
     Görülemeyen siparişin kaydı dönmez (ref yanıtta yoktur). */
  app.post('/api/cp-road/milestones/read', userAccess.requireArea('cp'), express.json({ limit: '512kb' }), (req, res) => {
    try {
      const items = Array.isArray(req.body && req.body.items) ? req.body.items.slice(0, MAX_READ_ITEMS) : null;
      if (!items) return res.status(400).json({ error: 'items (dizi) zorunlu.', code: 'VALIDATION_ERROR' });
      const ov = loadOverrides(), map = ov.milestonemap && typeof ov.milestonemap === 'object' ? ov.milestonemap : {};
      const visible = new Map(), out = [];
      for (const item of items) {
        const code = Number(item && item.orderCode), model = String(item && item.model || '').trim(), ccode = String(item && item.ccode || '').trim();
        if (!Number.isFinite(code) || !model || !ccode) continue;
        if (!visible.has(code)) visible.set(code, Boolean(canViewOrderCode(req.currentUser, code)));
        if (!visible.get(code)) continue;
        const key = String(lineKeyOf(code, model, ccode));
        out.push({ ref: String(item.ref == null ? '' : item.ref).slice(0, 200), key, milestones: BLCpRoad.normalizeEntries(map[key]) });
      }
      res.set('Cache-Control', 'no-store').json({ ok: true, items: out, revision: Number(ov._revisions && ov._revisions.cpMilestones) || 0 });
    } catch (err) { apiError(res, err, 'Kilometre taşları okunamadı.'); }
  });

  /* body: {items:[{orderCode, model, ccode, changes:{[taş]:{base, next}}}]}
     → {applied:[{orderCode, model, ccode, key, milestones}], conflicts:[{…, ids, current}]} */
  app.post('/api/cp-road/milestones', userAccess.requireArea('cp'), express.json({ limit: '512kb' }), (req, res) => {
    try {
      const items = Array.isArray(req.body && req.body.items) ? req.body.items : null;
      if (!items || !items.length || items.length > MAX_WRITE_ITEMS) return res.status(400).json({ error: `items (1–${MAX_WRITE_ITEMS}) zorunlu.`, code: 'VALIDATION_ERROR' });
      if (rejectUnauthorizedOrders(req, res, items.map(item => item && item.orderCode))) return;
      const saved = patchCpMilestones(items, { actor: noteActorOf(req.currentUser) });
      if (saved.updated) {
        userAccess.appendAudit(req.currentUser, 'CP_MILESTONE_UPDATE', 'orders', { orderCodes: saved.applied.map(item => item.orderCode).slice(0, 50), count: saved.updated });
        // Değer taşımayan sinyal: açık Yol görünümleri görünen satırların taşlarını yeniden okur.
        liveEvents.notifyChange('cpMilestones', requestClientId(req));
      }
      res.status(saved.conflicts.length && !saved.updated && !saved.applied.length ? 409 : 200).json({ ok: !saved.conflicts.length, ...saved });
    } catch (err) {
      if (err && err.code === 'VALIDATION_ERROR') return res.status(400).json({ error: err.message, code: err.code, details: err.details || [] });
      apiError(res, err, 'Kilometre taşları kaydedilemedi.');
    }
  });
};
