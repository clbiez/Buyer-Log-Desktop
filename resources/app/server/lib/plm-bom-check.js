'use strict';

/* PLM model kartında BOM kontrolü — TEK model, salt okuma.
 *
 * Kullanıcı kararı: BOM kontrolü canlı TOPLU PLM okuması yapmaz. Bu yüzden
 * iki aşama vardır:
 *   local  — kart açılınca: yerel BOM deposu (plm-bom.json) + kartın zaten
 *            okuduğu genel bilgi (A, istemciden). PLM'e istek gitmez. Depo
 *            satırında isMain / weight / compositionTypeNames tutulmadığından
 *            Y1–Y3 "doğrulanamadı" döner; Y8 (RFID trimi) ve genel bilgide
 *            ana kumaşın boş olması karar verir.
 *   detail — kullanıcı "Ayrıntılı kontrol"ü açınca YALNIZ bu model için:
 *            A ve B (kartın önbelleğinden), BOM (takımsa her parçanın genel
 *            bilgisi ve BOM'u) ve bir kurala yarayan kütüphane kayıtları
 *            (engine.libraryRequests) SIRAYLA okunur.
 * Kural mantığı public/plm-bom-control-engine.js'te (CP BOM Kontrol ile aynı
 * motor); lisanssız marka kuralı veri katmanının lisans modülünde. */

const engine = require('../../public/plm-bom-control-engine');

/* Kütüphane iş akışı ve grafik onayının "onaylı" değerleri PLM'de henüz
   doğrulanmadı: tahmin yasak. Dizi verilmedikçe Y5/Y6 doğrulanamadı döner.
   Doğrulanınca { libraryWorkflowIds: [..], graphicApprovalIds: [..] }. */
const APPROVAL = Object.freeze({});
/* Tek modelde okunacak kütüphane kaydı üst sınırı (olağandışı büyük BOM'da
   bekleme sınırlı kalır; sınırı aşan kayıt doğrulanamadı görünür). */
const MAX_LIBRARY_READS = 60;
const FATAL_CODES = new Set(['CORENECTUM_API_TOKEN_INVALID', 'CORENECTUM_API_TOKEN_REQUIRED', 'PLM_REQUEST_CANCELLED']);
const LIBRARY_FETCHERS = Object.freeze({ material: 'fabricById', trim: 'trimById', embellishment: 'embellishmentById' });
/* Kuralların genel bilgiden kullandığı alanlar; istemciden gelen kart
   verisinin yalnız bunları alınır. */
const GENERAL_FIELDS = Object.freeze([
  'styleId', 'plmCode', 'mainMaterialId', 'mainMaterialName', 'rfIdTrimId', 'rfIdTrimName', 'isSet',
  'licenseBrandId', 'licenseBrandCode', 'licenseBrandName', 'licenseCharacterId', 'licenseCharacterName',
]);

function text(value, max = 300) { return String(value == null ? '' : value).trim().slice(0, max); }
function pickGeneral(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const key of GENERAL_FIELDS) {
    const value = raw[key];
    if (value == null || typeof value === 'object') continue;
    out[key] = typeof value === 'string' ? text(value, 300) : value;
  }
  return out;
}
function styleIdOf(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('Geçerli bir Style ID gerekli.'), { code: 'PLM_STYLE_ID_REQUIRED', statusCode: 400 });
  return id;
}
function storedComponent(item) {
  return {
    componentType: text(item.componentType, 60), componentId: text(item.componentId, 80), componentCode: text(item.componentCode, 120),
    componentName: text(item.componentName, 500), mainCategoryName: text(item.mainCategoryName, 160),
    categoryGroupName: text(item.categoryGroupName, 160), categoryName: text(item.categoryName, 160),
    description: text(item.description, 500), quantity: Number.isFinite(Number(item.quantity)) && item.quantity != null ? Number(item.quantity) : null,
    setPart: text(item.setPart, 20),
  };
}

/* Yerel depo kaydı → motor girdisi. Satırlarda kumaş alanları yok
   (fabricFields verilmez). Takımda parça etiketi alt modelin PLM kodudur. */
function localModel(entry, plmId, general, isFullBom = defaultIsFullBom) {
  const model = { plmId, general };
  if (!entry || typeof entry !== 'object') {
    model.bom = { status: 'missing', components: [] };
    return model;
  }
  const status = isFullBom(entry) ? 'full' : 'partial';
  const rows = status === 'full' && Array.isArray(entry.fullComponents) ? entry.fullComponents.map(storedComponent) : [];
  const parts = Array.isArray(entry.setComponents) ? entry.setComponents.filter(part => part && part.childPlmId) : [];
  if (entry.isSetStyle && parts.length) {
    model.children = parts.map(part => ({
      part: text(part.childPlmId, 20), plmId: text(part.childPlmId, 40), general: null,
      bom: { status, components: rows.filter(item => item.setPart === text(part.label, 20)) },
    }));
  } else {
    model.bom = { status, components: rows };
  }
  return model;
}
function defaultIsFullBom(entry) { return require('./plm-bom-store').isFullBom(entry); }

function evaluate(model, library, licence) {
  const result = engine.integrityOf(model, { library, approval: APPROVAL, licence });
  return { findings: result.findings, errors: result.errors, warnings: result.warnings, unverified: result.unverified };
}
function approvalState() {
  return {
    libraryWorkflow: Array.isArray(APPROVAL.libraryWorkflowIds) ? 'configured' : 'unknown',
    graphic: Array.isArray(APPROVAL.graphicApprovalIds) ? 'configured' : 'unknown',
  };
}

function localCheck(input = {}, deps = {}) {
  const plmId = text(input.plmCode, 40);
  const general = pickGeneral(input.general);
  const store = deps.store || require('./plm-bom-store');
  const entry = plmId ? store.entry(plmId) : null;
  const model = localModel(entry, plmId, general, store.isFullBom || defaultIsFullBom);
  return {
    phase: 'local',
    plmCode: plmId,
    storedAt: entry && entry.fetchedAt || null,
    result: evaluate(model, null, deps.licence),
    approval: approvalState(),
  };
}

/* Fatal (oturum/iptal) hata işi durdurur; diğer okuma hataları o parçayı
   "okunamadı" bırakır (motor doğrulanamadı der, kusur demez). */
async function readOrNull(task) {
  try { return await task(); } catch (error) {
    if (error && FATAL_CODES.has(error.code)) throw error;
    return null;
  }
}
function liveBom(bom) {
  return bom && Array.isArray(bom.components)
    ? { status: 'full', components: bom.components, fabricFields: true }
    : { status: 'missing', components: [] };
}

async function detailCheck(input = {}, deps = {}) {
  const api = deps.api;
  const plmId = text(input.plmCode, 40);
  const styleId = styleIdOf(input.styleId);
  const opts = { language: deps.language, signal: deps.signal };
  const general = await readOrNull(() => api.generalInfo(styleId, opts));
  const info = await readOrNull(() => api.modelInfo(styleId, opts));
  const model = { plmId, general };
  const childs = info && info.isSet === true && Array.isArray(info.childs)
    ? info.childs.filter(child => child && Number(child.styleId) > 0 && text(child.plmCode, 40) !== plmId && Number(child.styleId) !== styleId)
    : [];
  if (childs.length) {
    model.general = general ? { ...general, isSet: true } : null;
    model.children = [];
    for (const child of childs) {
      const childGeneral = await readOrNull(() => api.generalInfo(Number(child.styleId), opts));
      const childBom = await readOrNull(() => api.styleBomInformation(Number(child.styleId), opts));
      const code = text(child.plmCode, 40) || String(child.styleId);
      model.children.push({ part: code.slice(0, 20), plmId: code, general: childGeneral, bom: liveBom(childBom) });
    }
  } else {
    model.bom = liveBom(await readOrNull(() => api.styleBomInformation(styleId, opts)));
  }

  const requests = engine.libraryRequests(model, { approval: APPROVAL });
  const library = { material: {}, trim: {}, embellishment: {} };
  let read = 0;
  for (const { type, id } of requests.slice(0, MAX_LIBRARY_READS)) {
    const record = await readOrNull(() => api[LIBRARY_FETCHERS[type]](id, opts));
    if (record && typeof record === 'object') { library[type][id] = record; read += 1; }
  }
  return {
    phase: 'detail',
    plmCode: plmId,
    styleId,
    readAt: new Date().toISOString(),
    library: { requested: requests.length, read },
    result: evaluate(model, library, deps.licence),
    approval: approvalState(),
  };
}

module.exports = { APPROVAL, MAX_LIBRARY_READS, GENERAL_FIELDS, pickGeneral, localModel, localCheck, detailCheck };
