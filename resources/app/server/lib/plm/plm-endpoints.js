'use strict';

/* PLM (CoreNectum) uç nokta kaydı — yeni PLM veri katmanının TEK izin listesi.
 *
 * Kural: Buyer Log PLM'ye yalnız OKUR. Okuma uçlarının eylem adı "Get" ile
 * başlar (genericlookup/get dahil). Adı yazma fiiliyle başlayan iki eski uç
 * bilinçli istisnadır ve listesi sabittir:
 *   - ReportOperations/CreateTechnicalSheetReport: PDF rapor üretir, PLM
 *     verisini değiştirmez (teknik föy indirme).
 *   - StyleMainInformation/SetStyleChildStyleColorAssociation: "Set" burada
 *     takım (Set Style) ürünü demektir; GET ile okunan ilişki listesidir.
 * Yeni bir Create/Update/Delete/Save/Set/Assign/Publish/Bulk/Run… ucu bu
 * listeye EKLENMEZ; assertReadOnlyRegistry açılışta ve testte bunu denetler.
 *
 * Bu modül saftır: ağ, dosya, oturum bilmez. */

const BASE_URL = 'https://mym-api.lcwaikiki.com/lcw/live/corenectum/service/api/';

/* entity: önbellek etiketi. Aynı modelin (styleId) veya kütüphane kaydının
   bütün girdileri tek çağrıyla geçersiz kılınabilsin diye. */
const DEFS = Object.freeze({
  STYLE_LIST: { path: 'StyleList/GetStyleList', method: 'POST', entity: 'list' },
  STYLE_IMAGES: { path: 'StyleMainInformation/GetStyleImages', method: 'POST', entity: 'style' },
  TECHNICAL_SHEET: { path: 'ReportOperations/CreateTechnicalSheetReport', method: 'POST', entity: 'style', binary: true },
  SET_CHILD_COLOR_ASSOCIATION: { path: 'StyleMainInformation/SetStyleChildStyleColorAssociation', method: 'GET', entity: 'style' },
  REQUEST_LIST: { path: 'Request/GetRequestList', method: 'POST', entity: 'style' },
  GENERAL_INFO: { path: 'StyleMainInformation/GetStyleGeneralInformation', method: 'POST', entity: 'style' },
  MODEL_INFO: { path: 'ModelMainInformation/GetStyleGeneralInformation', method: 'POST', entity: 'style' },
  OTHER_INFO: { path: 'StyleMainInformation/GetStyleOtherInformation', method: 'POST', entity: 'style' },
  SIZE_INFO: { path: 'StyleMainInformation/GetStyleSizeInformation', method: 'POST', entity: 'style' },
  FMH_INFO: { path: 'StyleMainInformation/GetStyleFMHInformation', method: 'POST', entity: 'style' },
  DATE_INFO: { path: 'StyleMainInformation/GetStyleDateInformation', method: 'POST', entity: 'style' },
  STYLE_OPTIONS: { path: 'StyleMainInformation/GetStyleOptions', method: 'POST', entity: 'style' },
  GENERIC_LOOKUP: { path: 'genericlookup/get', method: 'GET', entity: 'lookup' },
  LICENSE_CHARACTERS: { path: 'LicenseCharacter/GetLicenseCharacterListByLicenseBrand', method: 'POST', entity: 'lookup' },
  STYLE_BOM_INFORMATION: { path: 'StyleMainInformation/GetStyleBomInformation', method: 'POST', entity: 'style' },
  STYLE_BOM: { path: 'ModelMainInformation/GetStyleBom', method: 'POST', entity: 'style' },
  FABRIC_BY_ID: { path: 'FabricOperation/GetFabricById', method: 'POST', entity: 'material' },
  FABRIC_WHERE_USED: { path: 'FabricOperation/GetFabricWhereUsedList', method: 'POST', entity: 'material' },
  TRIM_BY_ID: { path: 'TrimOperation/GetTrimById', method: 'POST', entity: 'trim' },
  EMBELLISHMENT_BY_ID: { path: 'EmbellishmentOperation/GetEmbellishmentById', method: 'POST', entity: 'trim' },
  MEASUREMENT_INFO: { path: 'StyleMainInformation/GetStyleMeasurementInformation', method: 'POST', entity: 'style' },
  MEASUREMENT_DETAIL: { path: 'StyleMainInformation/GetStyleMeasurementDetail', method: 'POST', entity: 'style' },
  SIZE_LIST: { path: 'StyleMainInformation/GetStyleSizeList', method: 'POST', entity: 'style' },
  PATTERN_BY_ID: { path: 'PatternOperation/GetPatternById', method: 'POST', entity: 'pattern' },
  PATTERN_MEASUREMENT_INFO: { path: 'PatternOperation/GetPatternMeasurementInformation', method: 'POST', entity: 'pattern' },
  PATTERN_MEASUREMENT_DETAIL: { path: 'PatternOperation/GetPatternMeasurementDetail', method: 'POST', entity: 'pattern' },
  PATTERN_WHERE_USED: { path: 'PatternOperation/GetPatternWhereUsedList', method: 'POST', entity: 'pattern' },
});

const LEGACY_WRITE_NAMED_READS = Object.freeze(['CreateTechnicalSheetReport', 'SetStyleChildStyleColorAssociation']);
const WRITE_VERB = /^(create|update|delete|remove|save|set|assign|unassign|publish|bulk|run|insert|add|post|put|patch|send|approve|reject|import|upload|copy|clone|move|change|execute|start|stop|cancel|generate|sync|submit|mark|lock|unlock|archive|restore)/i;

function actionName(path) {
  const parts = String(path || '').split('/');
  return parts[parts.length - 1] || '';
}

function assertReadOnlyRegistry(defs = DEFS) {
  for (const [key, def] of Object.entries(defs)) {
    const action = actionName(def.path);
    if (!['GET', 'POST'].includes(def.method)) throw new Error(`PLM uç noktası ${key}: desteklenmeyen metot ${def.method}.`);
    if (LEGACY_WRITE_NAMED_READS.includes(action)) continue;
    if (WRITE_VERB.test(action) || !/^get/i.test(action)) {
      throw new Error(`PLM uç noktası ${key} (${def.path}) okuma ucu değil; izin listesine eklenemez.`);
    }
  }
  return true;
}
assertReadOnlyRegistry();

const ENDPOINTS = Object.freeze(Object.fromEntries(Object.entries(DEFS).map(([key, def]) => [key, Object.freeze({
  key, ...def, url: BASE_URL + def.path,
})])));
const BY_URL = new Map(Object.values(ENDPOINTS).map(def => [def.url, def]));
const ALLOWED_ENDPOINTS = Object.freeze(new Set(BY_URL.keys()));

function endpoint(keyOrUrl) {
  const value = String(keyOrUrl || '');
  return ENDPOINTS[value] || BY_URL.get(value) || null;
}

module.exports = {
  BASE_URL,
  ENDPOINTS,
  ALLOWED_ENDPOINTS,
  LEGACY_WRITE_NAMED_READS,
  WRITE_VERB,
  actionName,
  assertReadOnlyRegistry,
  endpoint,
};
