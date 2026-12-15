'use strict';

const BLProductionCalendar = require('../../public/production-calendar');

// Bir istekte en çok bu kadar ülke/yıl: CP'de görünen satırların ülkeleri ve
// Ex-F. yılları için yeterli; sınırsız fan-out dış sağlayıcıyı zorlamasın.
const MAX_HOLIDAY_COUNTRIES = 20;
const MAX_HOLIDAY_YEARS = 4;

function listParam(value, pick, max) {
  const out = [];
  for (const part of String(value || '').split(',')) {
    const item = pick(part);
    if (item && !out.includes(item)) out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

module.exports = function registerHolidayRoutes(app, deps) {
  const {
    apiError,
    express,
    holidayService,
    loadOverrides,
    publishSharedMasterChange,
    replaceProductionCalendar,
    requestRevision,
    userAccess,
  } = deps;

app.get('/api/world-clock-holidays', userAccess.requireAnyArea('overview'), async (req, res) => {
    try {
      const countryCode = String(req.query.country || '').trim().toUpperCase();
      const year = Number(req.query.year);
      const result = await holidayService.getYear({ countryCode, year });
      res.set('Cache-Control', 'no-store').json(result);
    } catch (error) {
      const invalid = error && error.code === 'HOLIDAY_INPUT_INVALID';
      res.status(invalid ? 400 : 502).set('Cache-Control', 'no-store').json({
        ok:false,
        error:invalid ? 'Geçersiz ülke/yıl.' : 'Resmi tatil verisi alınamadı.',
        code:error && error.code ? error.code : 'HOLIDAY_PROVIDER_FAILED',
      });
    }
  });

// ---- Üretim takvimi: CP/Orders Ex-F. uyarısı için ülke tatilleri ----
// Dünya Saatleri ile aynı servis (önbellek, sağlayıcı zinciri); yalnız erişim
// CP/Orders kullanıcısına da açık. Tek ülke/yıl hatası diğerlerini düşürmez.
app.get('/api/production-calendar/holidays', userAccess.requireAnyArea('cp', 'orders', 'overview'), async (req, res) => {
    const countries = listParam(req.query.countries, BLProductionCalendar.countryCode, MAX_HOLIDAY_COUNTRIES);
    const years = listParam(req.query.years, value => {
      const year = Number(String(value).trim());
      return Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : 0;
    }, MAX_HOLIDAY_YEARS);
    if (!countries.length || !years.length) {
      return res.status(400).set('Cache-Control', 'no-store').json({ ok:false, error:'Geçersiz ülke/yıl.', code:'HOLIDAY_INPUT_INVALID' });
    }
    const pairs = [];
    for (const countryCode of countries) for (const year of years) pairs.push({ countryCode, year });
    const items = await Promise.all(pairs.map(async ({ countryCode, year }) => {
      try {
        const result = await holidayService.getYear({ countryCode, year });
        return {
          countryCode, year, ok:true,
          rows:Array.isArray(result.rows) ? result.rows : [],
          source:String(result.source || ''),
          stale:result.stale === true,
          fetchedAt:result.fetchedAt || null,
        };
      } catch (_) {
        return { countryCode, year, ok:false, rows:[], source:'unavailable', stale:true, fetchedAt:null };
      }
    }));
    res.set('Cache-Control', 'no-store').json({ ok:true, items });
  });

// ---- Üretim takvimi ayarı: haftalık tatil + fabrika kapanış dönemleri ----
// Ortak iş kuralıdır (Yol Süreleri gibi): değiştirmek iş kuralı yetkisi ister,
// Moderatör yayımıyla ekibe dağılır.
app.get('/api/production-calendar', userAccess.requireAnyArea('cp', 'orders', 'overview'), (req, res) => {
    const ov = loadOverrides();
    const revision = Number(ov._revisions && ov._revisions.productionCalendar) || 0;
    res.set('ETag', `"${revision}"`).set('Cache-Control', 'no-store');
    res.json({ settings:BLProductionCalendar.normalizeSettings(ov.productionCalendar), revision });
  });
app.put('/api/production-calendar', userAccess.requireAnyArea('cp', 'orders'), userAccess.requirePermission('manageBusinessRules'), express.json({ limit:'128kb' }), (req, res) => {
    try {
      const saved = replaceProductionCalendar((req.body || {}).settings, requestRevision(req));
      userAccess.appendAudit(req.currentUser, 'PRODUCTION_CALENDAR_UPDATE', 'cp', {
        closures:saved.settings.closures.length,
        weeklyRestCountries:Object.keys(saved.settings.weeklyRest).length,
        revision:saved.revision,
      });
      publishSharedMasterChange('productionCalendar', req);
      res.set('ETag', `"${saved.revision}"`);
      res.json({ ok:true, ...saved });
    } catch (err) {
      if (err && err.code === 'VALIDATION_ERROR') {
        return res.status(400).json({ error:err.message, code:err.code, details:err.details || [] });
      }
      apiError(res, err, 'Üretim takvimi kaydedilemedi.');
    }
  });
};
