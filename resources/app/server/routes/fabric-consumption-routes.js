'use strict';

/* Sarfiyat Hesaplama › PLM'den doldur. İş mantığı lib/fabric-consumption-plm.js
   içindedir; burada yalnız yetki, girdi ve yanıt vardır. Salt okunur: PLM'e
   yalnız Get… istekleri gider, sonuç saklanmaz. */
module.exports = function registerFabricConsumptionRoutes(app, deps) {
  const {
    automationError,
    coreNectumApiClient,
    express,
    loadPlmStyleLinks,
    normalizePlmId,
    userAccess,
  } = deps;
  const { fetchPlmInputs } = require('../lib/fabric-consumption-plm');

  app.post('/api/fabric-consumption/plm-inputs', userAccess.requireAnyArea('koleksiyon', 'cp', 'orders'), express.json({ limit: '4kb' }), async (req, res) => {
    const userId = req.currentUser && req.currentUser.id;
    try {
      const result = await fetchPlmInputs(req.body && req.body.plmId, {
        normalizePlmId,
        loadLinks: loadPlmStyleLinks,
        postJson: (url, body, options) => coreNectumApiClient.postJson(userId, url, body, options),
      });
      res.set('Cache-Control', 'no-store').json(result);
    } catch (err) {
      automationError(res, err, 'PLM ölçü tablosu alınamadı.');
    }
  });
};
