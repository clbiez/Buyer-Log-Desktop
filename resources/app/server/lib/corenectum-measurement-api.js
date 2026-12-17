'use strict';

/* CoreNectum Style ölçü tablosu — saf istek/yanıt sözleşmesi.
 *
 * Canlı CoreNectum trafiğinde (2026-12-17, iç tarayıcı) doğrulanan uç:
 *   POST .../StyleMainInformation/GetStyleMeasurementDetail
 *   body: { styleId: <number>, includePassiveSizes: false }
 * Salt okunur: PLM arayüzü ölçü sekmesini bu istekle açar; kaydın
 * modifiedDate değeri görüntülemeyle değişmez.
 *
 * Yanıtta styleId/PLM Code yoktur; doğru model, styleId'nin PLM Code'dan
 * yalnız doğrulanmış eşleşmeyle (link deposu veya GetStyleList) bulunmasına
 * dayanır. PLM Code hiçbir zaman styleId yerine gönderilmez.
 *
 * Bu modül ağ/oturum bilmez. Kişi adı ve not alanlarını okumaz; çıktı sarfiyat
 * motorunun ölçü tablosu biçimidir (public/fabric-consumption-engine.js).
 * Yanıt tek yerde çözülür: temel normalize (plm/plm-fetchers measurementDetail)
 * + ortak ölçü tablosu adaptörü (plm-measurement-table, PLM Ölçü Tablosu da
 * kullanır). Burada yalnız sarfiyat motorunun biçimine çevrilir. */

const { normalizers } = require('./plm/plm-fetchers');
const measurementTable = require('./plm-measurement-table');

const GET_STYLE_MEASUREMENT_DETAIL_URL = 'https://mym-api.lcwaikiki.com/lcw/live/corenectum/service/api/StyleMainInformation/GetStyleMeasurementDetail';
const MAX_SIZES = 40;
const MAX_POMS = 400;

function clean(value, max = 200) {
  return String(value == null ? '' : value).replace(/\u0000/g, '').trim().slice(0, max);
}
function styleIdNumber(styleId) {
  const text = clean(styleId, 40);
  const number = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(number) || number <= 0) {
    throw Object.assign(new Error('Geçerli bir Style ID gerekli.'), { code: 'CORENECTUM_STYLE_ID_REQUIRED' });
  }
  return number;
}
function measurementRequestBody(styleId) {
  return { styleId: styleIdNumber(styleId), includePassiveSizes: false };
}

/* → { ok:true, chart:{ baseSize, sizes[], poms[{ key, code, name, tolerance, values }] } }
   ya da { ok:false, error:'noMeasurement' }. Silinmiş ve pasif beden değerleri
   alınmaz; boş PLM hücresi null kalır (sıfır değil). */
function normalizeMeasurement(payload) {
  const core = payload && payload.data && payload.data.coreNectumResultData;
  if (!core || typeof core !== 'object') return { ok: false, error: 'noMeasurement' };
  const table = measurementTable.styleTable(normalizers.measurementDetail(core));
  const sizes = table.sizeCodes.slice(0, MAX_SIZES);
  const poms = table.poms.slice(0, MAX_POMS).map(pom => ({
    key: pom.key.startsWith('smp:') ? pom.key.slice(4) : pom.key,
    code: pom.code,
    name: pom.name,
    tolerance: { minus: pom.tolerance.minus, plus: pom.tolerance.plus },
    values: Object.fromEntries(sizes.filter(size => pom.values[size]).map(size => [size, pom.values[size].value])),
  }));
  if (!poms.length || !sizes.length) return { ok: false, error: 'noMeasurement' };
  return { ok: true, chart: { baseSize: table.baseSizeCode, sizes, poms } };
}

module.exports = {
  GET_STYLE_MEASUREMENT_DETAIL_URL,
  measurementRequestBody,
  normalizeMeasurement,
};
