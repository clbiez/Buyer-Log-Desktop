'use strict';

/* Sarfiyat aracının PLM girdileri: tek model için ölçü tablosu + BOM kumaş
   satırları. Kullanıcı tetikler; sonuç SAKLANMAZ (türetilmiş, her açılışta
   PLM'den taze okunur) ve hiçbir ortak depoya yazılmaz — link deposuna da.

   styleId yalnız doğrulanmış eşleşmeden gelir: önce link deposu, yoksa
   GetStyleList (PLM Code → styleId). PLM Code asla styleId diye gönderilmez:
   yanlış styleId PLM'de sessizce başka modelin verisini döndürür. */
const bomApi = require('./corenectum-bom-api');
const measurementApi = require('./corenectum-measurement-api');
const { resolveStyleIds } = require('./plm-sample-request-sync');

function inputError(message, code, statusCode) {
  return Object.assign(new Error(message), { code, statusCode });
}

async function fetchPlmInputs(rawPlmId, deps) {
  const plmId = deps.normalizePlmId(rawPlmId);
  if (!plmId) throw inputError('Geçerli bir PLM ID gerekli.', 'VALIDATION_ERROR', 400);
  const { resolved, failed } = await resolveStyleIds([plmId], { loadLinks: deps.loadLinks, postJson: deps.postJson });
  const styleId = resolved.get(plmId);
  if (!styleId) {
    if (failed.length) throw inputError(failed[0].error || 'PLM Style ID okunamadı.', failed[0].code || 'PLM_STYLE_LOOKUP_FAILED', 502);
    throw inputError('Model PLM listesinde bulunamadı.', 'PLM_NOT_FOUND', 404);
  }
  const options = { timeoutMs: 60000, retries: 2 };
  const [measurementPayload, bomPayload] = await Promise.all([
    deps.postJson(measurementApi.GET_STYLE_MEASUREMENT_DETAIL_URL, measurementApi.measurementRequestBody(styleId), options),
    deps.postJson(bomApi.GET_STYLE_BOM_INFORMATION_URL, bomApi.bomRequestBody(styleId), options),
  ]);
  const bomStyleId = bomApi.coreId(bomApi.bomBucket(bomPayload)?.styleId);
  if (bomStyleId && bomStyleId !== String(styleId)) {
    throw inputError(`BOM styleId uyuşmuyor: beklenen ${styleId}, gelen ${bomStyleId}.`, 'PLM_BOM_STYLE_MISMATCH', 502);
  }
  const measurement = measurementApi.normalizeMeasurement(measurementPayload);
  return {
    plmId,
    styleId: String(styleId),
    chart: measurement.ok ? measurement.chart : null,
    chartError: measurement.ok ? '' : measurement.error,
    fabrics: bomApi.fabricLines(bomPayload),
    fetchedAt: new Date(deps.now ? deps.now() : Date.now()).toISOString(),
  };
}

module.exports = { fetchPlmInputs };
