'use strict';

/* PLM fetcher'ları — yeni veri katmanının okuma yüzeyi.
 *
 * Her fetcher: ham PLM yanıtını değil, plm-normalize kurallarıyla temizlenmiş
 * nesneyi döndürür. İstekler plm-client sıralı şeridinden geçer ve varlık
 * başına önbelleğe girer. Ortak seçenekler: { fresh, signal, language }.
 *   fresh:true  → önbellek okunmaz, sonuç önbelleği yeniler ("PLM'den yenile").
 *
 * Alan adları PLM'deki adlarla aynıdır (docs/plm/README.md). Kişi adı alanları
 * (createdBy, designer, sorumlular) hiçbir fetcher'ın çıktısında yoktur;
 * GetStyleResponsibleInformation bilinçli olarak eklenmedi. */

const n = require('./plm-normalize');
const { ENDPOINTS } = require('./plm-endpoints');
const defaultClient = require('./plm-client');
const styleApi = require('../corenectum-style-api');
const requestApi = require('../corenectum-request-api');
const setStyleApi = require('../corenectum-set-style-api');

const STYLE_LIST_PAGE_SIZE = 50;
const STYLE_LIST_MAX_PAGE_SIZE = 200;
const FILTER_OPERATORS = Object.freeze({ EQUALS: 0, IN_LIST: 10 });
const LOOKUP_PAGE_MASTER = 'StyleMain_GeneralInformation';
/* typeId 43 (hat) ~124 bin kayıt döndürür: bu katmandan çekilmez. */
const BLOCKED_LOOKUP_TYPES = Object.freeze(new Set([43]));
const LOOKUP_TYPES = Object.freeze({
  IP_STATE: 24, WORKFLOW_STATUS: 34, PRODUCT_MAIN_GROUP: 36, GENDER: 37, EXTERNAL_BRAND: 38,
  INTERNAL_BRAND: 39, PHASE: 44, DESIGN_SOURCE: 50, PRODUCT_FEATURES: 52, FIT: 53, PRODUCT_TYPE: 64,
  LICENSE_BRAND: 66, SPECIAL_PERIOD: 67, STAGE: 90, PRODUCT_MAIN_DEFINITION_STATUS: 95,
  LABEL_SILHOUETTE: 96, YES_NO: 113, YES_NO_ALT: 122, RFID_FEATURE: 114, CE: 124, CE_DETAIL: 125,
});
const MEASUREMENT_UNIT = 'cm'; // [Hipotez] PLM ekranında birim gösterilmiyor; değerler cm ölçeğinde.

function inputError(message, code) {
  return Object.assign(new Error(message), { code, statusCode: 400 });
}
function requireId(value, label, code) {
  const out = n.id(value);
  if (out == null) throw inputError(`Geçerli bir ${label} gerekli.`, code);
  return out;
}
function plmCodeText(value) {
  return styleApi.coreId(value);
}

/* Bir dizinin yerini bilmediğimiz yanıtlar için: önce bilinen anahtar, sonra
   öğesi işaret alanı taşıyan ilk dizi (derinlik sınırlı). */
function arrayFrom(core, keys, markers = []) {
  if (Array.isArray(core)) return core;
  if (!core || typeof core !== 'object') return [];
  for (const key of keys) if (Array.isArray(core[key])) return core[key];
  if (!markers.length) return [];
  let found = null;
  const visit = (value, depth) => {
    if (found || depth > 4 || value == null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      if (value.some(item => item && typeof item === 'object' && markers.some(marker => marker in item))) { found = value; return; }
      value.forEach(item => visit(item, depth + 1));
      return;
    }
    Object.values(value).forEach(item => visit(item, depth + 1));
  };
  visit(core, 0);
  return found || [];
}
function objectFrom(core, keys = []) {
  if (!core || typeof core !== 'object' || Array.isArray(core)) return {};
  for (const key of keys) if (core[key] && typeof core[key] === 'object' && !Array.isArray(core[key])) return core[key];
  return core;
}
function nameOf(value) {
  if (value && typeof value === 'object') return n.text(value.name ?? value.Name, 300);
  return n.text(value, 300);
}

/* ---------------- Kimlik: GetStyleList ---------------- */
const STYLE_LIST_FAMILIES = ['season', 'workflowStatus', 'orderStatus', 'merchSubGroup', 'merchGroup', 'merchBrandAgeGroup', 'buyerGroup', 'productType', 'productMainDefinition', 'productCategory', 'line', 'brand', 'gender', 'ageGroup', 'stage'];
function normalizeColorRef(item) {
  if (!item || typeof item !== 'object') return null;
  const out = {
    name: n.text(item.name ?? item.colorName, 160),
    colorCode: n.text(item.colorCode ?? item.code, 80),
    hexCode: n.hex(item.hexCode ?? item.hex),
    pantone: n.text(item.pantone, 60),
  };
  return out.name || out.colorCode ? out : null;
}
function normalizeStyleListRow(record) {
  if (!record || typeof record !== 'object') return null;
  const out = {
    styleId: n.id(record.styleId),
    plmCode: plmCodeText(record.plmCode),
    specialCode: n.text(record.specialCode, 160),
    styleName: n.text(record.styleName, 300),
    mainFabricInfo: n.text(record.mainFabricInfo, 1500),
    isSetChildPart: n.bool3(record.isSetChildPart),
    setParentStyleId: n.id(record.setParentStyleId),
    suggestedLicenseBrandId: n.id(record.suggestedLicenseBrandId),
    suggestedLicenseBrandName: n.text(record.suggestedLicenseBrandName, 200),
    isLicenseCompatible: n.bool3(record.isLicenseCompatible),
    colors: n.list(record.colors || record.colours).map(normalizeColorRef).filter(Boolean),
  };
  for (const [key, value] of Object.entries(record)) {
    if (key in out || n.isPersonKey(key)) continue;
    const family = STYLE_LIST_FAMILIES.find(prefix => key.startsWith(prefix));
    if (!family) continue;
    if (/Id$/.test(key)) out[key] = n.id(value);
    else if (/(Name|Code)$/.test(key) || key === family) out[key] = n.text(value, 300);
  }
  return out.plmCode || out.styleId ? out : null;
}
function styleListBody({ pageNumber = 1, pageSize = STYLE_LIST_PAGE_SIZE, filters = [], searchText = '', includeSetChildParts = false } = {}) {
  const filterCriterias = (Array.isArray(filters) ? filters : []).map(filter => {
    const column = n.text(filter && (filter.column ?? filter.filterColumnName), 60);
    const operator = Number(filter && (filter.operator ?? filter.filterOperator));
    if (!/^[A-Za-z][A-Za-z0-9]{0,59}$/.test(column)) throw inputError('Geçersiz PLM filtre kolonu.', 'PLM_FILTER_INVALID');
    if (!Object.values(FILTER_OPERATORS).includes(operator)) throw inputError('Desteklenmeyen PLM filtre operatörü.', 'PLM_FILTER_INVALID');
    const raw = filter && (filter.value ?? filter.filterValue);
    const value = Array.isArray(raw) ? raw.map(item => n.text(item, 80)).filter(Boolean).join(',') : n.text(raw, 4000);
    return { filterColumnName: column, filterOperator: operator, filterValue: value };
  });
  return {
    pageNumber: Math.max(1, Math.trunc(Number(pageNumber)) || 1),
    pageSize: Math.max(1, Math.min(STYLE_LIST_MAX_PAGE_SIZE, Math.trunc(Number(pageSize)) || STYLE_LIST_PAGE_SIZE)),
    filterCriterias,
    searchCriteria: { columnNames: ['plmCode', 'styleName'], searchText: n.text(searchText, 200) },
    favoriteGroupId: null,
    includeSetChildParts: Boolean(includeSetChildParts),
  };
}
function normalizeStyleList(core) {
  const rows = arrayFrom(core, ['styleListResult'], ['styleId', 'plmCode']).map(normalizeStyleListRow).filter(Boolean);
  const totals = core && typeof core === 'object' && !Array.isArray(core) ? core : {};
  const total = n.num(totals.totalCount ?? totals.totalRecordCount ?? totals.recordCount);
  return { rows, totalCount: total == null ? null : total };
}

/* ---------------- Genel bilgi A ---------------- */
const GENERAL_SPEC = {
  styleId: 'id', lcwCode: 'text', styleName: 'text',
  brandId: 'id', brandName: 'text', merchGroupId: 'id', merchGroupName: 'text',
  merchBrandAgeGroupId: 'id', merchBrandAgeGroupName: 'text', merchSubGroupId: 'id', merchSubGroupName: 'text',
  buyerGroupId: 'id', buyerGroupName: 'text', productCategoryId: 'id', productCategoryName: 'text',
  productMainDefinitionId: 'id', productMainDefinitionName: 'text', internalBrandId: 'id', internalBrandName: 'text',
  externalBrandId: 'id', externalBrandName: 'text', ageGroupId: 'id', ageGroupName: 'text', genderId: 'id', genderName: 'text',
  workflowStatusId: 'id', workflowStatusName: 'text', styleTypeId: 'id', styleTypeName: 'text', numberOfComponent: 'num',
  seasonId: 'id', seasonName: 'text', lineId: 'id', lineName: 'text',
  licenseBrandId: 'id', licenseBrandCode: 'text', licenseBrandName: 'text', licenseCharacterId: 'id', licenseCharacterName: 'text',
  isLicenseCompatible: 'bool', suggestedLicenseBrandId: 'id', suggestedLicenseBrandName: 'text',
  rfIdTypeId: 'id', rfIdTypeName: 'text', rfIdTrimId: 'id', rfIdTrimName: 'text',
  isPack: 'bool', quantity: 'num', mainMaterialId: 'id', mainMaterialName: 'text', mainMaterialCategoryId: 'id',
  isExcludedStyleForMeasurement: 'bool', isExcludedStyleForRfIdType: 'bool',
};
function normalizeGeneral(core) {
  const source = objectFrom(core, ['styleGeneralInformation', 'generalInformation']);
  const out = n.pick(source, GENERAL_SPEC);
  out.plmCode = plmCodeText(source.plmCode);
  out.rfIdTypes = n.list(source.rfIdTypes).map(item => (item && typeof item === 'object') ? n.safeFields(item) : n.text(item)).filter(Boolean);
  out.rfIdTrims = n.list(source.rfIdTrims).map(item => (item && typeof item === 'object') ? n.safeFields(item) : n.text(item)).filter(Boolean);
  out.shoppingCodeDetails = n.list(source.shoppingCodeDetails).map(item => (item && typeof item === 'object') ? n.safeFields(item) : n.text(item)).filter(Boolean);
  return out;
}

/* ---------------- Model bilgisi B ---------------- */
const MODEL_SPEC = {
  styleId: 'id', lcwCode: 'text', styleName: 'text', productName: 'text', orderInfo: 'text', createdDate: 'date',
  styleTypeId: 'id', styleTypeName: 'text', materialId: 'id', materialName: 'text', materialMainCategoryId: 'id',
  fitThreeDimensionsValue: 'text', blockFit: 'text', workFlowStatusId: 'id', workFlowStatusName: 'text',
  isSet: 'bool', childCount: 'num', componentCount: 'num',
};
function styleRef(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'object') {
    const code = plmCodeText(value);
    return code ? { styleId: null, styleName: '', plmCode: code } : null;
  }
  const out = { styleId: n.id(value.styleId), styleName: n.text(value.styleName, 300), plmCode: plmCodeText(value.plmCode) };
  return out.styleId || out.plmCode ? out : null;
}
function normalizeStyleOptionRef(item) {
  if (!item || typeof item !== 'object') return null;
  return { id: n.id(item.id), name: n.text(item.name, 160), hexCode: n.hex(item.hexCode), pantone: n.text(item.pantone, 60), colorCode: n.text(item.colorCode, 80) };
}
function normalizeStyleImageRef(item) {
  if (!item || typeof item !== 'object') return null;
  const imageUrl = styleApi.attachmentUrl(item.imageUrl);
  if (!imageUrl) return null;
  return { imageUrl, isDefault: n.bool3(item.isDefault), imageType: n.text(item.imageType, 120), imageName: n.text(item.imageName, 300) };
}
function normalizeModelStyle(style, depth = 0) {
  const out = n.pick(style, MODEL_SPEC);
  out.plmCode = plmCodeText(style && style.plmCode);
  out.copiedFrom = styleRef(style && style.copiedFrom);
  out.parentStyle = styleRef(style && style.parentStyle);
  out.styleImages = n.list(style && style.styleImages).map(normalizeStyleImageRef).filter(Boolean);
  out.styleOptions = n.list(style && style.styleOptions).map(normalizeStyleOptionRef).filter(Boolean);
  out.childs = depth > 0 ? [] : n.list(style && style.childs).map(child => normalizeModelStyle(child, depth + 1)).filter(child => child.styleId || child.plmCode);
  return out;
}
function normalizeModel(core) {
  const style = core && typeof core === 'object' && core.style && typeof core.style === 'object' ? core.style : objectFrom(core);
  return normalizeModelStyle(style, 0);
}

/* ---------------- Diğer bilgi C ---------------- */
const OTHER_SPEC = {
  stageId: 'id', stageName: 'text',
  criticalFeatureIds: 'ids', criticalFeatureNames: 'texts', specificationIds: 'ids', specificationNames: 'texts',
  phaseIds: 'ids', phaseNames: 'texts', specialPeriodIds: 'ids', specialPeriodNames: 'texts',
  productMainDefinitionStatusId: 'id', productMainDefinitionStatusName: 'text', productMainDefinitionDescription: 'longText',
  labelSilhouetteValueId: 'id', labelSilhouetteValueName: 'text', stylePatternStatuId: 'id', stylePatternStatuName: 'text',
  isSensetiveFabric: 'bool', mixAssortmentId: 'id', mixAssortmentName: 'text', isHasSideSeams: 'bool',
  isHasWaistBandOrBelt: 'bool', isMetalDetectorExempt: 'bool', materialTechnologistControlId: 'id', materialTechnologistControlName: 'text',
  rfIdFeatureIds: 'ids', rfIdFeatureNames: 'texts', washInformationId: 'id', washInformationName: 'text',
  ceSignId: 'id', ceSignName: 'text', ceSignDetailId: 'id', ceSignDetailName: 'text',
  fileDeliveryMeetStatusId: 'id', fileDeliveryMeetStatusName: 'text',
  isFastTrack: 'bool', isRFPO: 'bool', isProductMainDefinitionCompatible: 'bool', productMainDefinitionAnalysisScore: 'num', showCeSignAiWarning: 'bool',
};
function normalizeOther(core) {
  const source = objectFrom(core, ['styleOtherInformation', 'otherInformation']);
  const out = n.pick(source, OTHER_SPEC);
  out.copiedFrom = plmCodeText(source.copiedFrom) || n.text(source.copiedFrom, 80);
  return out;
}

/* ---------------- Beden/fit bilgisi D ---------------- */
const SIZE_SPEC = {
  blockFitId: 'id', blockFitName: 'text', fitThreeDimensionValueId: 'id', fitThreeDimensionValueName: 'text',
  technicalMeetNotes: 'longText', modelFitReference: 'text', styleRiskStatus: 'text', modelRiskNote: 'longText',
};
function normalizeSize(core) {
  const out = n.pick(objectFrom(core, ['styleSizeInformation', 'sizeInformation']), SIZE_SPEC);
  out.patternId = out.blockFitId; // blockFitId = kalıp kütüphanesindeki patternId
  return out;
}

/* ---------------- FMH bilgisi E ---------------- */
const FMH_SPEC = {
  designSourceId: 'id', designSourceName: 'text', designSourceDescription: 'longText', aiPrompt: 'longText',
  ipStateId: 'id', ipStateName: 'text', ipStateDescription: 'longText', ipStateDescriptionLookupId: 'id', ipStateDescriptionLookupName: 'text',
  resendFMHApproval: 'bool', inspirationSourceInternetId: 'id', inspirationSourceInternetName: 'text',
  supplierCollectionDetailId: 'id', supplierCollectionDetailName: 'text', shoppingCodeIds: 'ids', shoppingCodeNames: 'texts',
  shoppingCodeReason: 'longText', shoppingSelectionReasonId: 'id', shoppingSelectionReasonName: 'text',
};
function normalizeFmh(core) {
  return n.pick(objectFrom(core, ['styleFMHInformation', 'fmhInformation']), FMH_SPEC);
}

/* ---------------- Tarihler G ---------------- */
const DATE_SPEC = {
  createdDate: 'date', modifiedDate: 'date', ipStateApprovalDate: 'date',
  productMainDefinitionApprovalDate: 'date', materialTechnologistDate: 'date', deliveryDate: 'date',
};
function normalizeDates(core) {
  return n.pick(objectFrom(core, ['styleDateInformation', 'dateInformation']), DATE_SPEC);
}

/* ---------------- Renk seçenekleri ---------------- */
function normalizeOption(item) {
  if (!item || typeof item !== 'object') return null;
  const detail = item.colorDetail && typeof item.colorDetail === 'object' ? item.colorDetail : {};
  const out = {
    styleOptionId: n.id(item.styleOptionId), optionId: n.id(item.optionId),
    code: n.text(item.code, 80), name: n.text(item.name, 200),
    colorId: n.id(item.colorId), color: nameOf(item.color),
    colorDetail: { name: n.text(detail.name, 160), hexCode: n.hex(detail.hexCode), colorCode: n.text(detail.colorCode, 80), pantone: n.text(detail.pantone, 60) },
    colorFamily: nameOf(item.colorFamily), colorSubType: nameOf(item.colorSubType), colorProperty: nameOf(item.colorProperty),
    line: nameOf(item.line), operationalStatu: nameOf(item.operationalStatu), optionStatu: nameOf(item.optionStatu),
    orderCode: n.text(item.orderCode, 80), imageUrl: styleApi.attachmentUrl(item.imageUrl),
  };
  return out.styleOptionId || out.code || out.colorDetail.colorCode || out.name ? out : null;
}
function normalizeOptions(core) {
  return arrayFrom(core, ['styleOptions', 'styleOptionList', 'options'], ['styleOptionId', 'colorDetail']).map(normalizeOption).filter(Boolean);
}

/* ---------------- Lookup ---------------- */
function normalizeLookup(core) {
  return arrayFrom(core, ['result', 'items', 'data'], ['id', 'name'])
    .map(item => item && typeof item === 'object' ? { id: n.id(item.id), name: n.text(item.name, 300), code: n.text(item.code, 120) } : null)
    .filter(item => item && item.id != null);
}
function normalizeLicenseCharacters(core) {
  return arrayFrom(core, ['result', 'items', 'licenseCharacterList'], ['id', 'name'])
    .map(item => item && typeof item === 'object' ? { id: n.id(item.id), name: n.text(item.name, 300) } : null)
    .filter(item => item && item.id != null && item.name);
}

/* ---------------- BOM ---------------- */
const BOM_KIND = Object.freeze({ material: 'material', trim: 'trim', embellishment: 'embellishment' });
function libraryRef(componentType, componentId) {
  const type = n.text(componentType, 60).toLowerCase();
  if (componentId == null) return null;
  if (type === 'material') return { kind: BOM_KIND.material, materialId: componentId };
  if (type === 'trim') return { kind: BOM_KIND.trim, trimId: componentId };
  if (type === 'embellishment') return { kind: BOM_KIND.embellishment, trimId: componentId };
  return null;
}
function normalizeBomComponent(item) {
  if (!item || typeof item !== 'object') return null;
  const componentId = n.id(item.componentId);
  return {
    styleBomComponentId: n.id(item.styleBomComponentId),
    componentType: n.text(item.componentType, 60), componentId, componentCode: n.text(item.componentCode, 120),
    componentName: n.text(item.componentName, 500), mainCategoryName: n.text(item.mainCategoryName, 160),
    categoryGroupName: n.text(item.categoryGroupName, 160), categoryName: n.text(item.categoryName, 160),
    weight: n.positiveNum(item.weight), compositionTypeNames: n.textList(item.compositionTypeNames),
    labelPlacementName: n.text(item.labelPlacementName, 200), isMain: n.bool3(item.isMain),
    description: n.text(item.description, 1000), prefix: n.text(item.prefix, 80), gauge: n.text(item.gauge, 40),
    quantity: n.num(item.quantity), // =1 sabit; sarfiyat DEĞİL
    library: libraryRef(item.componentType, componentId),
  };
}
function normalizeBomInformation(core) {
  const bom = core && typeof core === 'object' && core.styleBom && typeof core.styleBom === 'object' ? core.styleBom : objectFrom(core);
  return {
    styleId: n.id(bom.styleId), styleBomId: n.id(bom.styleBomId),
    components: n.list(bom.styleBomComponents).map(normalizeBomComponent).filter(Boolean),
  };
}
function normalizeStyleBom(core) {
  return arrayFrom(core, ['styleBomResult'], ['componentCode', 'componentType']).map(item => item && typeof item === 'object' ? {
    versionName: n.text(item.versionName, 120), componentType: n.text(item.componentType, 60), componentCode: n.text(item.componentCode, 120),
    componentName: n.text(item.componentName, 500), componentPlacement: n.text(item.componentPlacement, 300), quantity: n.num(item.quantity),
  } : null).filter(Boolean);
}

/* ---------------- Kütüphaneler ---------------- */
function normalizeFabric(core) {
  const source = objectFrom(core, ['fabric', 'material']);
  return {
    materialId: n.id(source.materialId ?? source.id), code: n.text(source.code ?? source.materialCode, 120), name: n.text(source.name ?? source.materialName, 300),
    weight: n.positiveNum(source.weight), weightUOMId: n.id(source.weightUOMId),
    width: n.positiveNum(source.width), widthUOMId: n.id(source.widthUOMId), // 0 = girilmemiş → null
    pus: n.num(source.pus), fine: n.num(source.fine), loopLength: n.num(source.loopLength),
    warpCount: n.num(source.warpCount), weftCount: n.num(source.weftCount),
    materialCompositionList: n.list(source.materialCompositionList).map(item => item && typeof item === 'object' ? {
      compositionTypeId: n.id(item.compositionTypeId), compositionTypeName: n.text(item.compositionTypeName, 120), rate: n.num(item.rate),
    } : null).filter(Boolean),
    materialYarnList: n.list(source.materialYarnList).map(item => (item && typeof item === 'object') ? n.safeFields(item) : null).filter(Boolean),
    finishTypeName: nameOf(source.finishTypeName), sustainableContentName: nameOf(source.sustainableContentName),
    categoryGroup: nameOf(source.categoryGroup ?? source.categoryGroupName), category: nameOf(source.category ?? source.categoryName),
  };
}
function normalizeWhereUsedRow(item) {
  if (!item || typeof item !== 'object') return null;
  const out = {
    styleId: n.id(item.styleId), plmCode: plmCodeText(item.plmCode), styleName: n.text(item.styleName, 300),
    seasonName: n.text(item.seasonName, 120), quantity: n.num(item.quantity),
    workflowStatusName: n.text(item.workflowStatusName, 160), buyerGroupName: n.text(item.buyerGroupName, 160),
  };
  return out.styleId || out.plmCode ? out : null;
}
function normalizeFabricWhereUsed(core) {
  const source = objectFrom(core);
  return {
    totalStyleCount: n.num(source.totalStyleCount), totalQuantity: n.num(source.totalQuantity),
    rows: arrayFrom(source, ['fabricWhereUsedListResult'], ['styleId', 'plmCode']).map(normalizeWhereUsedRow).filter(Boolean),
  };
}
/* Trim/Embellishment şeması tam yakalanmadı: kişi alanları atılarak güvenli
   alanlar taşınır, bilinen alanlar normalize edilir. */
function normalizeTrimLike(core) {
  const source = objectFrom(core, ['trim', 'embellishment']);
  const safe = n.safeFields(source);
  return {
    ...safe,
    trimId: n.id(source.trimId ?? source.id),
    categoryName: nameOf(source.categoryName ?? source.category), categoryGroupName: nameOf(source.categoryGroupName ?? source.categoryGroup),
    mainCategoryName: nameOf(source.mainCategoryName ?? source.mainCategory),
    graphicApprovalStatusId: n.id(source.graphicApprovalStatusId), graphicApprovalStatusName: nameOf(source.graphicApprovalStatusName ?? source.graphicApprovalStatus),
    licenseBrandId: n.id(source.licenseBrandId), licenseBrandName: nameOf(source.licenseBrandName ?? source.licenseBrand),
    licenseCharacterId: n.id(source.licenseCharacterId), licenseCharacterName: nameOf(source.licenseCharacterName ?? source.licenseCharacter),
    workflowStatusId: n.id(source.workflowStatusId), workflowStatusName: nameOf(source.workflowStatusName ?? source.workflowStatus),
  };
}

/* ---------------- Ölçü ---------------- */
const MEASUREMENT_INFO_SPEC = {
  styleMeasurementId: 'id', productSizeId: 'id', productSizeCode: 'text', sizeRangeId: 'id', sizeRangeName: 'text',
  fitThreeDimensionValueName: 'text', blockFitId: 'id', blockFitName: 'text', technicalMeetingNotes: 'longText', modelRiskNote: 'longText',
  createdDate: 'text', modifiedDate: 'text', latestRevisionNumber: 'num', basedOnRevisionNumber: 'num',
};
function normalizeMeasurementInfo(core) {
  const out = n.pick(objectFrom(core, ['styleMeasurement', 'styleMeasurementInformation']), MEASUREMENT_INFO_SPEC);
  out.createdDateIso = n.dmyToIso(out.createdDate);
  out.modifiedDateIso = n.dmyToIso(out.modifiedDate);
  return out;
}
function normalizeSizeValue(item) {
  if (!item || typeof item !== 'object') return null;
  return {
    productSizeId: n.id(item.productSizeId), productSizeCode: n.text(item.productSizeCode, 40),
    pomSizeValue: n.num(item.pomSizeValue), gradeRuleSizeValue: n.num(item.gradeRuleSizeValue),
    isDeleted: n.bool3(item.styleMeasurementSizeIsDeleted),
  };
}
function normalizeStylePom(item) {
  if (!item || typeof item !== 'object') return null;
  const out = {
    key: n.id(item.styleMeasurementPomId), // satır anahtarı: pomCode tekrar edebilir
    sequence: n.num(item.sequence), pomId: n.id(item.pomId), styleMeasurementPomId: n.id(item.styleMeasurementPomId),
    pomCode: n.text(item.pomCode, 60), pomName: n.text(item.pomName, 300), description: n.text(item.description, 1000), descriptionEn: n.text(item.descriptionEn, 1000),
    pomPartId: n.id(item.pomPartId), pomPartName: n.text(item.pomPartName, 160), gradeRuleId: n.id(item.gradeRuleId), gradeRuleName: n.text(item.gradeRuleName, 160),
    toleranceMinusMetric: n.num(item.toleranceMinusMetric), tolerancePlusMetric: n.num(item.tolerancePlusMetric),
    sizeValues: n.list(item.sizeValues).map(normalizeSizeValue).filter(Boolean),
  };
  return out;
}
function normalizeSizeColumn(item) {
  if (item && typeof item === 'object') {
    return { productSizeId: n.id(item.productSizeId ?? item.id), productSizeCode: n.text(item.productSizeCode ?? item.code ?? item.name, 40), isPassive: n.bool3(item.isPassive) };
  }
  const code = n.text(item, 40);
  return code ? { productSizeId: null, productSizeCode: code, isPassive: null } : null;
}
function normalizeMeasurementDetail(core) {
  const source = objectFrom(core);
  const sizeColumns = n.list(source.sizeColumns).map(normalizeSizeColumn).filter(Boolean);
  const poms = n.list(source.poms).map(normalizeStylePom).filter(Boolean);
  const baseProductSizeId = n.id(source.baseProductSizeId);
  let baseProductSizeCode = n.text(source.baseProductSizeCode, 40);
  if (!baseProductSizeCode && baseProductSizeId != null) {
    const fromColumn = sizeColumns.find(column => column.productSizeId === baseProductSizeId);
    const fromValue = !fromColumn && poms.flatMap(pom => pom.sizeValues).find(value => value.productSizeId === baseProductSizeId);
    baseProductSizeCode = (fromColumn && fromColumn.productSizeCode) || (fromValue && fromValue.productSizeCode) || '';
  }
  return {
    styleMeasurementId: n.id(source.styleMeasurementId), baseProductSizeId, baseProductSizeCode,
    sizeColumns, hasPassiveSizes: n.bool3(source.hasPassiveSizes), passiveProductSizeIds: n.idList(source.passiveProductSizeIds),
    unit: MEASUREMENT_UNIT, poms,
  };
}
function normalizeSizeList(core) {
  return arrayFrom(core, ['styleSizeResult'], ['sizeId', 'sizeName']).map(item => item && typeof item === 'object' ? {
    sizeId: n.id(item.sizeId), sizeName: n.text(item.sizeName, 40), isMainSize: n.bool3(item.isMainSize), isPassive: n.bool3(item.isPassive),
  } : null).filter(item => item && (item.sizeId != null || item.sizeName));
}
function normalizePattern(core) {
  const source = objectFrom(core, ['pattern']);
  return { ...n.safeFields(source), patternId: n.id(source.patternId ?? source.id) };
}
function normalizePatternMeasurementInfo(core) {
  const source = objectFrom(core);
  const safe = n.safeFields(source);
  return {
    ...safe,
    sizeRangeId: n.id(source.sizeRangeId), sizeRangeName: nameOf(source.sizeRangeName ?? source.sizeRange),
    productSizeId: n.id(source.productSizeId), productSizeCode: n.text(source.productSizeCode, 40),
  };
}
function normalizePatternPom(item) {
  if (!item || typeof item !== 'object') return null;
  return {
    sequence: n.num(item.sequence), pomCode: n.text(item.pomCode, 60), pomName: n.text(item.pomName, 300), pomDetail: n.text(item.pomDetail, 1000),
    criticalPom: n.bool3(item.criticalPom), tolerancePlus: n.num(item.tolerancePlus), toleranceMinus: n.num(item.toleranceMinus),
    gradeRuleId: n.id(item.gradeRuleId), gradeRuleName: n.text(item.gradeRuleName, 160),
    sizeValues: n.list(item.sizeValues).map(value => value && typeof value === 'object' ? {
      productSizeCode: n.text(value.productSizeCode, 40), pomSizeValue: n.num(value.pomSizeValue), gradeRuleSizeValue: n.num(value.gradeRuleSizeValue),
    } : null).filter(Boolean),
  };
}
function normalizePatternMeasurementDetail(core) {
  const source = objectFrom(core);
  return { unit: MEASUREMENT_UNIT, poms: n.list(source.poms).map(normalizePatternPom).filter(Boolean) };
}
/* Yanıt şeması yakalanmadı: styleId/plmCode taşıyan ilk dizi okunur. */
function normalizePatternWhereUsed(core) {
  const source = objectFrom(core);
  const rows = arrayFrom(source, ['patternWhereUsedListResult', 'whereUsedListResult', 'result'], ['styleId', 'plmCode'])
    .map(item => item && typeof item === 'object' ? { ...n.safeFields(item), ...normalizeWhereUsedRow(item) } : null)
    .filter(item => item && (item.styleId || item.plmCode));
  const total = n.num(source.totalStyleCount ?? source.totalCount ?? source.totalRecordCount);
  return { totalCount: total, rows };
}

/* ---------------- Taşınan eski özellikler ---------------- */
function normalizeStyleImages(core) {
  return styleApi.parseStyleImages({ data: { coreNectumResultData: core } });
}

function createPlmApi({ client = defaultClient } = {}) {
  function forUser(userId) {
    const uid = String(userId || '');
    const styleCall = async (key, styleId, normalize, options = {}, extraBody = {}) => {
      const id = requireId(styleId, 'Style ID', 'PLM_STYLE_ID_REQUIRED');
      return client.call(uid, key, { body: { styleId: id, ...extraBody }, entity: { type: 'style', id }, normalize, fresh: options.fresh, signal: options.signal, language: options.language });
    };
    const entityCall = async (key, type, bodyKey, value, label, normalize, options = {}, extraBody = {}) => {
      const id = requireId(value, label, `PLM_${type.toUpperCase()}_ID_REQUIRED`);
      return client.call(uid, key, { body: { [bodyKey]: id, ...extraBody }, entity: { type, id }, normalize, fresh: options.fresh, signal: options.signal, language: options.language });
    };
    const api = {
      /* Kimlik */
      async styleList(params = {}, options = {}) {
        return client.call(uid, ENDPOINTS.STYLE_LIST.key, { body: styleListBody(params), entity: { type: 'list', id: '' }, normalize: normalizeStyleList, fresh: options.fresh, signal: options.signal, language: options.language });
      },
      /* PLM koduyla TEK model: plmCode birebir eşleşen tek satır. */
      async findStyleByPlmCode(plmCode, options = {}) {
        const code = plmCodeText(plmCode);
        if (!code) throw inputError('Geçerli bir PLM kodu gerekli.', 'PLM_CODE_REQUIRED');
        const result = await api.styleList({ searchText: code, pageSize: STYLE_LIST_PAGE_SIZE, includeSetChildParts: true }, options);
        const matches = result.rows.filter(row => row.plmCode === code);
        const styleIds = [...new Set(matches.map(row => row.styleId).filter(Boolean))];
        if (!styleIds.length) throw Object.assign(new Error(`PLM kodu ${code} PLM'de bulunamadı.`), { code: 'PLM_STYLE_NOT_FOUND', statusCode: 404, plmCode: code });
        if (styleIds.length > 1) throw Object.assign(new Error(`PLM kodu ${code} birden çok modele eşleşti; otomatik seçim yapılmadı.`), { code: 'PLM_STYLE_AMBIGUOUS', statusCode: 409, plmCode: code });
        return matches.find(row => row.styleId === styleIds[0]);
      },
      /* Genel bilgi */
      generalInfo: (styleId, options) => styleCall(ENDPOINTS.GENERAL_INFO.key, styleId, normalizeGeneral, options),
      modelInfo: (styleId, options) => styleCall(ENDPOINTS.MODEL_INFO.key, styleId, normalizeModel, options),
      otherInfo: (styleId, options) => styleCall(ENDPOINTS.OTHER_INFO.key, styleId, normalizeOther, options),
      sizeInfo: (styleId, options) => styleCall(ENDPOINTS.SIZE_INFO.key, styleId, normalizeSize, options),
      fmhInfo: (styleId, options) => styleCall(ENDPOINTS.FMH_INFO.key, styleId, normalizeFmh, options),
      dateInfo: (styleId, options) => styleCall(ENDPOINTS.DATE_INFO.key, styleId, normalizeDates, options),
      /* Renk */
      styleOptions: (styleId, options) => styleCall(ENDPOINTS.STYLE_OPTIONS.key, styleId, normalizeOptions, options),
      /* Lookup */
      async lookup(typeId, options = {}) {
        const type = requireId(typeId, 'lookup typeId', 'PLM_LOOKUP_TYPE_REQUIRED');
        if (BLOCKED_LOOKUP_TYPES.has(type)) throw Object.assign(new Error(`Lookup typeId ${type} çok büyük; bu katmandan çekilmez.`), { code: 'PLM_LOOKUP_TOO_LARGE', statusCode: 400 });
        return client.call(uid, ENDPOINTS.GENERIC_LOOKUP.key, { query: { typeId: type, pageMasterName: LOOKUP_PAGE_MASTER }, entity: { type: 'lookup', id: `type:${type}` }, normalize: normalizeLookup, fresh: options.fresh, signal: options.signal, language: options.language });
      },
      licenseCharacters: (licenseBrandId, options) => entityCall(ENDPOINTS.LICENSE_CHARACTERS.key, 'lookup', 'licenseBrandId', licenseBrandId, 'lisans markası', normalizeLicenseCharacters, options),
      /* BOM */
      styleBomInformation: (styleId, options) => styleCall(ENDPOINTS.STYLE_BOM_INFORMATION.key, styleId, normalizeBomInformation, options),
      styleBom: (styleId, options) => styleCall(ENDPOINTS.STYLE_BOM.key, styleId, normalizeStyleBom, options),
      /* Kütüphaneler */
      fabricById: (materialId, options) => entityCall(ENDPOINTS.FABRIC_BY_ID.key, 'material', 'materialId', materialId, 'materialId', normalizeFabric, options),
      fabricWhereUsed(materialId, params = {}, options = {}) {
        return entityCall(ENDPOINTS.FABRIC_WHERE_USED.key, 'material', 'materialId', materialId, 'materialId', normalizeFabricWhereUsed, options, {
          pageNumber: Math.max(1, Math.trunc(Number(params.pageNumber)) || 1),
          pageSize: Math.max(1, Math.min(200, Math.trunc(Number(params.pageSize)) || 50)),
          searchCriteria: { columnNames: [], searchText: n.text(params.searchText, 200) },
        });
      },
      trimById: (trimId, options) => entityCall(ENDPOINTS.TRIM_BY_ID.key, 'trim', 'trimId', trimId, 'trimId', normalizeTrimLike, options),
      embellishmentById: (trimId, options) => entityCall(ENDPOINTS.EMBELLISHMENT_BY_ID.key, 'trim', 'trimId', trimId, 'trimId', normalizeTrimLike, options),
      /* Ölçü */
      measurementInfo: (styleId, options) => styleCall(ENDPOINTS.MEASUREMENT_INFO.key, styleId, normalizeMeasurementInfo, options),
      measurementDetail: (styleId, options = {}) => styleCall(ENDPOINTS.MEASUREMENT_DETAIL.key, styleId, normalizeMeasurementDetail, options, { includePassiveSizes: Boolean(options.includePassiveSizes) }),
      styleSizeList: (styleId, options) => styleCall(ENDPOINTS.SIZE_LIST.key, styleId, normalizeSizeList, options),
      patternById: (patternId, options) => entityCall(ENDPOINTS.PATTERN_BY_ID.key, 'pattern', 'patternId', patternId, 'patternId', normalizePattern, options),
      patternMeasurementInfo: (patternId, options) => entityCall(ENDPOINTS.PATTERN_MEASUREMENT_INFO.key, 'pattern', 'patternId', patternId, 'patternId', normalizePatternMeasurementInfo, options),
      patternMeasurementDetail: (patternId, options) => entityCall(ENDPOINTS.PATTERN_MEASUREMENT_DETAIL.key, 'pattern', 'patternId', patternId, 'patternId', normalizePatternMeasurementDetail, options),
      patternWhereUsed(patternId, params = {}, options = {}) {
        return entityCall(ENDPOINTS.PATTERN_WHERE_USED.key, 'pattern', 'patternId', patternId, 'patternId', normalizePatternWhereUsed, options, {
          pageNumber: Math.max(1, Math.trunc(Number(params.pageNumber)) || 1),
          pageSize: Math.max(1, Math.min(200, Math.trunc(Number(params.pageSize)) || 50)),
        });
      },
      /* Eski özelliklerin tekil fetcher'ları (toplu hatlar plm-client toplu
         şeridini kullanmaya devam eder). */
      styleImages: (styleId, options) => styleCall(ENDPOINTS.STYLE_IMAGES.key, styleId, normalizeStyleImages, options),
      async requestList(styleId, options = {}) {
        const id = requireId(styleId, 'Style ID', 'PLM_STYLE_ID_REQUIRED');
        // Numune talebi ayrıştırıcısı sorumlu/onaylayan adını da taşır; bu
        // katmanın çıktısına ve önbelleğine kişi alanı girmez.
        const normalize = core => requestApi.parseRequestList({ data: { coreNectumResultData: core } }, id)
          .map(request => Object.fromEntries(Object.entries(request).filter(([key]) => !n.isPersonKey(key))));
        return client.call(uid, ENDPOINTS.REQUEST_LIST.key, { body: requestApi.requestListBody(id), entity: { type: 'style', id }, normalize, fresh: options.fresh, signal: options.signal });
      },
      async setChildColorAssociation(styleId, options = {}) {
        const id = requireId(styleId, 'Set Style ID', 'PLM_STYLE_ID_REQUIRED');
        return client.call(uid, ENDPOINTS.SET_CHILD_COLOR_ASSOCIATION.key, { query: setStyleApi.associationQuery(id), entity: { type: 'style', id }, normalize: core => setStyleApi.childStyleAssociations({ data: { coreNectumResultData: core } }), fresh: options.fresh, signal: options.signal });
      },
      async technicalSheet(styleId, language = 'en', options = {}) {
        const id = requireId(styleId, 'Style ID', 'PLM_STYLE_ID_REQUIRED');
        const languageId = String(language).toLowerCase() === 'tr' ? 1 : 2;
        return client.postBuffer(uid, ENDPOINTS.TECHNICAL_SHEET.url, { styleId: id, languageId }, { timeoutMs: options.timeoutMs || 90000, retries: options.retries || 3, signal: options.signal });
      },
      invalidateStyle: styleId => client.invalidate(uid, { styleId: n.id(styleId) }),
    };
    return api;
  }
  return { forUser };
}

const shared = createPlmApi();
module.exports = {
  forUser: shared.forUser,
  createPlmApi,
  FILTER_OPERATORS,
  LOOKUP_TYPES,
  BLOCKED_LOOKUP_TYPES,
  LOOKUP_PAGE_MASTER,
  STYLE_LIST_PAGE_SIZE,
  MEASUREMENT_UNIT,
  styleListBody,
  normalizers: {
    styleList: normalizeStyleList, styleListRow: normalizeStyleListRow, general: normalizeGeneral, model: normalizeModel,
    other: normalizeOther, size: normalizeSize, fmh: normalizeFmh, dates: normalizeDates, options: normalizeOptions,
    lookup: normalizeLookup, licenseCharacters: normalizeLicenseCharacters, bomInformation: normalizeBomInformation,
    styleBom: normalizeStyleBom, fabric: normalizeFabric, fabricWhereUsed: normalizeFabricWhereUsed, trimLike: normalizeTrimLike,
    measurementInfo: normalizeMeasurementInfo, measurementDetail: normalizeMeasurementDetail, sizeList: normalizeSizeList,
    pattern: normalizePattern, patternMeasurementInfo: normalizePatternMeasurementInfo,
    patternMeasurementDetail: normalizePatternMeasurementDetail, patternWhereUsed: normalizePatternWhereUsed,
    styleImages: normalizeStyleImages,
  },
};
