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
 * motorunun ölçü tablosu biçimidir (public/fabric-consumption-engine.js). */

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
function finiteOrNull(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const number = Number(value.trim().replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

/* → { ok:true, chart:{ baseSize, sizes[], poms[{ key, code, name, tolerance, values }] } }
   ya da { ok:false, error:'noMeasurement' }. Silinmiş beden değerleri alınmaz. */
function normalizeMeasurement(payload) {
  const root = payload && payload.data && payload.data.coreNectumResultData;
  const rawPoms = root && Array.isArray(root.poms) ? root.poms : [];
  if (!rawPoms.length) return { ok: false, error: 'noMeasurement' };
  const sizes = [];
  const addSize = code => {
    const size = clean(code, 40);
    if (size && !sizes.includes(size) && sizes.length < MAX_SIZES) sizes.push(size);
  };
  (Array.isArray(root.sizeColumns) ? root.sizeColumns : []).forEach(addSize);
  const baseId = Number(root.baseProductSizeId);
  let baseSize = clean(root.baseProductSizeCode, 40);
  const poms = rawPoms
    .filter(item => item && typeof item === 'object')
    .map((item, index) => ({ item, index, sequence: Number(item.sequence) }))
    .sort((a, b) => (Number.isFinite(a.sequence) ? a.sequence : Infinity) - (Number.isFinite(b.sequence) ? b.sequence : Infinity) || a.index - b.index)
    .slice(0, MAX_POMS)
    .map(({ item, index }) => {
      const values = {};
      for (const cell of Array.isArray(item.sizeValues) ? item.sizeValues : []) {
        if (!cell || cell.styleMeasurementSizeIsDeleted === true) continue;
        const size = clean(cell.productSizeCode, 40);
        if (!size) continue;
        if (!baseSize && Number.isFinite(baseId) && Number(cell.productSizeId) === baseId) baseSize = size;
        if (!sizes.includes(size)) addSize(size);
        if (sizes.includes(size)) values[size] = finiteOrNull(cell.pomSizeValue);
      }
      const code = clean(item.pomCode, 40);
      return {
        key: clean(item.styleMeasurementPomId, 40) || `${code}#${index}`,
        code,
        name: clean(item.pomName, 200),
        tolerance: { minus: finiteOrNull(item.toleranceMinusMetric), plus: finiteOrNull(item.tolerancePlusMetric) },
        values,
      };
    })
    .filter(pom => pom.code);
  if (!poms.length || !sizes.length) return { ok: false, error: 'noMeasurement' };
  return { ok: true, chart: { baseSize, sizes, poms } };
}

module.exports = {
  GET_STYLE_MEASUREMENT_DETAIL_URL,
  measurementRequestBody,
  normalizeMeasurement,
};
