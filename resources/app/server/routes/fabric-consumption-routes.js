'use strict';

/* Sarfiyat Hesaplama › PLM'den doldur. İş mantığı lib/fabric-consumption-plm.js
   içindedir; burada yalnız yetki, girdi ve yanıt vardır. Salt okunur: PLM'e
   yeni veri katmanından (lib/plm) yalnız Get… istekleri gider, sonuç saklanmaz. */
module.exports = function registerFabricConsumptionRoutes(app, deps) {
  const {
    automationError,
    express,
    loadPlmStyleLinks,
    normalizePlmId,
    userAccess,
  } = deps;
  const plm = deps.plm || require('../lib/plm');
  const { fetchPlmInputs, fetchBlockChart } = require('../lib/fabric-consumption-plm');
  const access = userAccess.requireAnyArea('koleksiyon', 'cp', 'orders');
  const depsFor = req => ({
    api: plm.forUser(req.currentUser && req.currentUser.id),
    normalizePlmId,
    loadLinks: loadPlmStyleLinks,
  });

  app.post('/api/fabric-consumption/plm-inputs', access, express.json({ limit: '4kb' }), async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store').json(await fetchPlmInputs(req.body, depsFor(req)));
    } catch (err) {
      automationError(res, err, 'PLM ölçü tablosu alınamadı.');
    }
  });

  app.post('/api/fabric-consumption/block-chart', access, express.json({ limit: '4kb' }), async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store').json(await fetchBlockChart(req.body, depsFor(req)));
    } catch (err) {
      automationError(res, err, 'PLM blok kalıp ölçüsü alınamadı.');
    }
  });
};
