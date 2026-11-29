(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./date-dimension'), require('./business-rules'));
  } else {
    root.BLMBExFactoryEngine = factory(root.BLDateDimension, root.BLBusinessRules);
  }
})(globalThis, function (calendar, transit) {
  'use strict';

  /* Yol Süresi Hesaplama: CP'deki Country / Ex-Factory / Ex→Retail / Retail
     ilişkisi (Ex→Retail = Retail − Ex-Factory, takvim günü) ve yol süresi
     kurallarından ülke × vasıta ortalama gün sayıları. Kural eşleştirmesi
     business-rules.js'teki ortak politikayı kullanır; ikinci bir eşleme yok. */
  const DAY_MS = 86400000;
  const ordinal = transit.defaultDateOrdinal;
  const iso = day => new Date(day * DAY_MS).toISOString().slice(0, 10);
  const dayOf = value => ordinal(calendar.toISO(value));

  function exToRetailDays(exFactory, retail) {
    const start = dayOf(exFactory);
    const end = dayOf(retail);
    return start == null || end == null ? null : end - start;
  }

  function shiftDate(value, days) {
    const day = dayOf(value);
    return day == null || !Number.isInteger(days) ? '' : iso(day + days);
  }

  /* Ülkeye özel kurallar varsa yalnız onların, yoksa genel (ülkesiz)
     kuralların ortalaması; ikisi de yoksa vasıtanın varsayılan günü.
     Sezon ve Ex-Factory tarih aralıkları ayrı kurallar olarak ortalamaya girer. */
  function averageTransitDays({ country, delType, rules }) {
    const type = transit.transitDelTypeKey(delType);
    if (!type) return null;
    const matching = (rules || []).filter(rule => transit.transitDelTypeKey(rule && rule.delType) === type
      && Number.isFinite(Number(rule.days)));
    const countryKey = transit.transitCountryKey(country);
    const specific = countryKey ? matching.filter(rule => (rule.countries || []).length
      && transit.transitRuleCountryMatches(rule, country)) : [];
    const general = matching.filter(rule => !(rule.countries || []).length);
    const used = specific.length ? specific : general;
    if (used.length) {
      const total = used.reduce((sum, rule) => sum + Number(rule.days), 0);
      return {
        days: Math.round((total / used.length) * 10) / 10,
        count: used.length,
        source: specific.length ? 'country' : 'general',
      };
    }
    const fallback = transit.defaultTransitDays(delType);
    return fallback == null ? null : { days: fallback, count: 0, source: 'default' };
  }

  return { exToRetailDays, shiftDate, averageTransitDays };
});
