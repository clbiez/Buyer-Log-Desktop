'use strict';

/* Model Sınıflandırma API'si. Sonuç türetilmiş veridir (server/lib/model-class-store.js);
 * Koleksiyon satırına yazılmaz. Okuma/yazma Koleksiyon alanı yetkisiyle korunur. */
const modelClassStore = require('../lib/model-class-store');
const plmBomStore = require('../lib/plm-bom-store');

module.exports = function registerModelClassRoutes(app, deps) {
  const {
    apiError,
    express,
    userAccess,
  } = deps;
  // Testler kendi depolarını verebilir; üretimde varsayılan modül depoları kullanılır.
  const store = deps.store || modelClassStore.defaultStore;
  const bomStore = deps.bomStore || plmBomStore;
  const guard = userAccess.requireAnyArea('koleksiyon');
  const bomEntryFor = () => {
    let source = null;
    try { source = bomStore.load(); } catch (_) { source = null; }
    return plmId => (source ? bomStore.entry(plmId, source) : null);
  };
  app.get('/api/model-classes', guard, (req, res) => {
    try {
      // Koşullu okuma: istemcinin revizyonu güncelse kayıtlar yeniden hesaplanıp gönderilmez.
      const since = Number(req.query.since);
      if (Number.isFinite(since) && since > 0 && since === store.revision()) return res.set('Cache-Control', 'no-store').json({ unchanged: true, revision: since });
      const ids = String(req.query.ids || '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 5000);
      res.set('Cache-Control', 'no-store').json(store.publicPayload(bomEntryFor(), ids.length ? ids : null));
    } catch (error) { apiError(res, error, 'Model sınıfları okunamadı. / Model classes could not be read.'); }
  });
  app.post('/api/model-classes/results', guard, express.json({ limit: '512kb' }), (req, res) => {
    try {
      res.json({ ok: true, ...modelClassStore.acceptAnswer(store, req.body || {}, { bomEntryFor: bomEntryFor() }) });
    } catch (error) {
      if (error && error.code === 'VISION_NOT_CONFIRMED') return res.status(422).json({ error: error.message, code: error.code, failedSheets: error.failedSheets || [] });
      apiError(res, error, 'Model sınıfları kaydedilemedi. / Model classes could not be saved.');
    }
  });
  // Kumaş metni eşitleme: kayıtlı metin güncel PLM metninden farklıysa (LCW AI'a sorulmaz).
  app.post('/api/model-classes/inputs', guard, express.json({ limit: '2mb' }), (req, res) => {
    try {
      res.json({ ok: true, ...store.syncInputs(req.body && req.body.items, bomEntryFor()) });
    } catch (error) { apiError(res, error, 'Model girdileri eşitlenemedi. / Model inputs could not be synchronised.'); }
  });
  // Elle düzeltme (çift tık): sözlükte doğrulanır, ayrı dosyada saklanır; DELETE LCW AI sonucuna döner.
  const actor = req => String(req.currentUser && (req.currentUser.displayName || req.currentUser.username) || '');
  app.put('/api/model-classes/manual/:id', guard, express.json({ limit: '32kb' }), (req, res) => {
    try {
      res.json({ ok: true, ...store.setManual(req.params.id, req.body || {}, actor(req), bomEntryFor()) });
    } catch (error) {
      if (error && error.code === 'MODEL_CLASS_NOT_FOUND') return res.status(404).json({ error: error.message, code: error.code });
      apiError(res, error, 'Elle düzeltme kaydedilemedi. / The manual correction could not be saved.');
    }
  });
  app.delete('/api/model-classes/manual/:id', guard, (req, res) => {
    try {
      res.json({ ok: true, ...store.setManual(req.params.id, null, actor(req), bomEntryFor()) });
    } catch (error) {
      if (error && error.code === 'MODEL_CLASS_NOT_FOUND') return res.status(404).json({ error: error.message, code: error.code });
      apiError(res, error, 'Elle düzeltme kaldırılamadı. / The manual correction could not be removed.');
    }
  });
};
