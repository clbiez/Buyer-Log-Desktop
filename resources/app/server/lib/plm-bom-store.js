'use strict';

/* PLM BOM deposu.
 *
 * Ham CoreNectum cevabı veya kimlik bilgisi saklanmaz. Single Style için
 * normalize BOM; Set Style için parent PLM altında child A/B/C kanıtları
 * tutulur. Takım parçaları Buyer Log'da bağımsız model satırı değildir.
 */
const fs = require('fs');
const path = require('path');
const { SERVER_DATA_ROOT, atomicWriteBuffer } = require('../user-data');
const { readJsonWithValidatedBackup } = require('./safe-json-read');
const bomApi = require('./corenectum-bom-api');
const { attachmentUrl } = require('./corenectum-style-api');
const fabricSummary = require('../../public/plm-fabric-summary.js');

const DEFAULT_FILE = path.join(SERVER_DATA_ROOT, 'plm-bom.json');
const MAX_MODELS = 100000;
const MAX_COMPONENTS_PER_MODEL = 200;
const MAX_PLACEMENTS_PER_MODEL = 100;
const MAX_SET_COMPONENTS = 20;

function emptyStore() { return { schemaVersion: 2, models: {}, _revision: 0, _updatedAt: null }; }
function text(value, max = 500) { return String(value == null ? '' : value).trim().slice(0, max); }

function normalizeAi(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const status = ['not-needed', 'resolved', 'partial', 'failed', 'deferred'].includes(text(source.status, 30)) ? text(source.status, 30) : 'not-needed';
  return {
    status,
    model: text(source.model, 80),
    consultedAt: text(source.consultedAt, 80) || null,
    confidence: ['high', 'medium', 'low'].includes(text(source.confidence, 20).toLowerCase()) ? text(source.confidence, 20).toLowerCase() : '',
    notes: (Array.isArray(source.notes) ? source.notes : []).slice(0, 10).map(item => text(item, 500)).filter(Boolean),
    error: text(source.error, 500),
  };
}

function normalizeComponent(raw) {
  const base = bomApi.normalizeComponent(raw);
  if (!base) return null;
  return {
    ...base,
    setPart: text(raw && raw.setPart, 20),
    childStyleId: bomApi.coreId(raw && raw.childStyleId),
    childPlmId: bomApi.coreId(raw && raw.childPlmId),
    childStyleName: text(raw && raw.childStyleName, 300),
  };
}

function normalizePlacement(item) {
  if (!item || typeof item !== 'object') return null;
  const placement = text(item.placement, 40);
  const meta = bomApi.PLACEMENTS[placement] || bomApi.PLACEMENTS.other;
  return {
    componentCode: text(item.componentCode, 120),
    styleBomComponentId: text(item.styleBomComponentId, 80),
    placement: meta.key,
    placementTr: text(item.placementTr, 80) || meta.tr,
    placementEn: text(item.placementEn, 80) || meta.en,
    count: Math.max(1, Math.min(20, Number(item.count) || meta.count || 1)),
    printType: text(item.printType, 160),
    categoryName: text(item.categoryName, 160),
    description: text(item.description, 500),
    quantity: Number.isFinite(Number(item.quantity)) ? Number(item.quantity) : null,
    imageUrl: text(item.imageUrl, 2000),
    graphicApprovalStatusName: text(item.graphicApprovalStatusName, 160),
    aiResolved: item.aiResolved === true,
    aiConfidence: text(item.aiConfidence, 20),
    aiReason: text(item.aiReason, 500),
    setPart: text(item.setPart, 20),
    childStyleId: bomApi.coreId(item.childStyleId),
    childPlmId: bomApi.coreId(item.childPlmId),
    childStyleName: text(item.childStyleName, 300),
  };
}

function normalizeSetComponent(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const childStyleId = bomApi.coreId(raw.childStyleId);
  const childPlmId = bomApi.coreId(raw.childPlmId);
  if (!childStyleId || !childPlmId) return null;
  const fallbackLabel = index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
  const label = text(raw.label, 20) || fallbackLabel;
  const components = (Array.isArray(raw.components) ? raw.components : [])
    .slice(0, MAX_COMPONENTS_PER_MODEL).map(item => normalizeComponent({ ...item, setPart: item && item.setPart || label, childStyleId, childPlmId, childStyleName: raw.childStyleName })).filter(Boolean);
  const placements = (Array.isArray(raw.placements) ? raw.placements : [])
    .slice(0, MAX_PLACEMENTS_PER_MODEL).map(item => normalizePlacement({ ...item, setPart: item && item.setPart || label, childStyleId, childPlmId, childStyleName: raw.childStyleName })).filter(Boolean);
  const summary = bomApi.summaryForPlacements(placements);
  return {
    label,
    childStyleId,
    childPlmId,
    childStyleName: text(raw.childStyleName, 300),
    specialCode: text(raw.specialCode, 160),
    fabric: text(raw.fabric, 2000),
    productMainDefinition: text(raw.productMainDefinition, 300),
    perAssemblyCount: Number.isFinite(Number(raw.perAssemblyCount)) ? Number(raw.perAssemblyCount) : null,
    styleBomId: bomApi.coreId(raw.styleBomId),
    hasPrint: summary.totalPrintCount > 0,
    totalPrintCount: summary.totalPrintCount,
    bomSummary: text(raw.bomSummary, 3000) || summary.summary,
    needsAi: placements.some(item => item.placement === 'other'),
    components,
    fullComponents: (Array.isArray(raw && raw.fullComponents) ? raw.fullComponents : []).slice(0, MAX_COMPONENTS_PER_MODEL).map(normalizeComponent).filter(Boolean),
    fullFingerprint: text(raw && raw.fullFingerprint, 128),
    fullComponentCount: Math.max(0, Number(raw && raw.fullComponentCount) || 0),
    fullCoverage: raw && raw.fullCoverage === 'all-normalized' ? 'all-normalized' : 'decoration-only',
    placements,
    ai: normalizeAi(raw.ai),
  };
}

function linesFor(parts, field, emptyValue = '') {
  return (Array.isArray(parts) ? parts : []).map((part, index) => {
    const label = text(part && part.label, 20) || (index < 26 ? String.fromCharCode(65 + index) : String(index + 1));
    const value = text(part && part[field], 3000) || emptyValue;
    return value ? `${label} - ${value}` : '';
  }).filter(Boolean).join('\n');
}

function normalizeEntry(raw, fallbackPlmId) {
  const plmId = bomApi.coreId(raw && raw.plmId) || bomApi.coreId(fallbackPlmId);
  const styleId = bomApi.coreId(raw && raw.styleId);
  if (!plmId || !styleId) return null;

  const setComponents = (Array.isArray(raw && raw.setComponents) ? raw.setComponents : [])
    .slice(0, MAX_SET_COMPONENTS).map(normalizeSetComponent).filter(Boolean);
  const isSetStyle = Boolean(raw && raw.isSetStyle) || setComponents.length > 0;

  const components = (Array.isArray(raw && raw.components) ? raw.components : [])
    .slice(0, MAX_COMPONENTS_PER_MODEL).map(normalizeComponent).filter(Boolean);
  const placements = (Array.isArray(raw && raw.placements) ? raw.placements : [])
    .slice(0, MAX_PLACEMENTS_PER_MODEL).map(normalizePlacement).filter(Boolean);
  const summary = bomApi.summaryForPlacements(placements);
  const fabricSummary = isSetStyle
    ? (text(raw && raw.fabricSummary, 10000) || linesFor(setComponents, 'fabric', 'Kumaş bilgisi yok'))
    : '';
  const artworkSummary = isSetStyle
    ? (text(raw && raw.artworkSummary, 10000) || linesFor(setComponents, 'bomSummary', 'Baskı yok'))
    : '';

  return {
    plmId,
    styleId,
    styleBomId: bomApi.coreId(raw && raw.styleBomId),
    isSetStyle,
    fetchedAt: text(raw && raw.fetchedAt, 80) || null,
    // PLM okumasının başladığı an (ms). Eski kayıtlarda 0: sıralama koruması devre dışı.
    bomReadAt: Math.max(0, Math.trunc(Number(raw && raw.bomReadAt)) || 0),
    sourceCreatedDate: text(raw && raw.sourceCreatedDate, 80) || null,
    sourceModifiedDate: text(raw && raw.sourceModifiedDate, 80) || null,
    fingerprint: text(raw && raw.fingerprint, 128),
    fabric: text(raw && raw.fabric, 10000),
    fabricSummary,
    artworkSummary,
    setComponents,
    components,
    fullComponents: (Array.isArray(raw && raw.fullComponents) ? raw.fullComponents : []).slice(0, MAX_COMPONENTS_PER_MODEL).map(normalizeComponent).filter(Boolean),
    fullFingerprint: text(raw && raw.fullFingerprint, 128),
    fullComponentCount: Math.max(0, Number(raw && raw.fullComponentCount) || 0),
    fullCoverage: raw && raw.fullCoverage === 'all-normalized' ? 'all-normalized' : 'decoration-only',
    placements,
    hasPrint: summary.totalPrintCount > 0,
    totalPrintCount: summary.totalPrintCount,
    placementSummary: summary.placementSummary,
    techniqueSummary: summary.techniqueSummary,
    summary: isSetStyle ? (artworkSummary || summary.summary) : summary.summary,
    needsAi: placements.some(item => item.placement === 'other'),
    ambiguousComponentCodes: placements.filter(item => item.placement === 'other').map(item => {
      const code = item.componentCode || item.styleBomComponentId;
      return item.setPart && code ? `${item.setPart}:${code}` : code;
    }).filter(Boolean),
    ai: normalizeAi(raw && raw.ai),
  };
}

function normalizeStore(raw) {
  const out = emptyStore();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  out._revision = Math.max(0, Number(raw._revision) || 0);
  out._updatedAt = raw._updatedAt ? String(raw._updatedAt) : null;
  const entries = raw.models && typeof raw.models === 'object' && !Array.isArray(raw.models)
    ? Object.entries(raw.models).slice(0, MAX_MODELS) : [];
  for (const [plmId, value] of entries) {
    const entry = normalizeEntry(value, plmId);
    if (entry) out.models[entry.plmId] = entry;
  }
  return out;
}

/* Artwork sütunu ve CP PLM detayları yalnız bu alanları okur. Tam bileşen
   listeleri (components/fullComponents) yalnız BOM detay penceresinde
   /api/plm-sync/bom/:plmId ile istenir; toplu projeksiyona taşınmaz. */
function summaryEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  return {
    plmId: entry.plmId,
    styleId: entry.styleId,
    isSetStyle: Boolean(entry.isSetStyle),
    hasPrint: Boolean(entry.hasPrint),
    totalPrintCount: Number(entry.totalPrintCount) || 0,
    summary: entry.summary || '',
    artworkSummary: entry.artworkSummary || '',
    fabric: entry.fabric || '',
    fabricSummary: entry.fabricSummary || '',
    needsAi: Boolean(entry.needsAi),
    fetchedAt: entry.fetchedAt || null,
    ai: { status: entry.ai && entry.ai.status || 'not-needed' },
    placements: (Array.isArray(entry.placements) ? entry.placements : []).map(item => ({
      placement: item.placement,
      placementTr: item.placementTr,
      placementEn: item.placementEn,
      count: item.count,
      printType: item.printType,
    })),
    /* Set Style parçalarının yapısal placement'ları: istemci Artwork kartlarını
       ve dile göre özeti bunlardan kurar (sunucu artworkSummary yalnız TR). */
    setParts: entry.isSetStyle && Array.isArray(entry.setComponents)
      ? entry.setComponents.map(part => ({
        label: part && part.label || '',
        placements: (Array.isArray(part && part.placements) ? part.placements : []).map(item => ({
          placement: item.placement,
          placementTr: item.placementTr,
          placementEn: item.placementEn,
          count: item.count,
          printType: item.printType,
        })),
      }))
      : [],
  };
}

/* CP BOM Kontrol için model başına kayıtlı BOM, PLM BOM Kontrol motorunun
   (public/plm-bom-control-engine.js) girdi biçiminde: { plmId, bom: { status,
   components } }. Tamlık kayıtlı kapsam bilgisinden okunur: PLM SYNC'in
   başarıyla okuduğu boş BOM (all-normalized, 0 kalem) 'full'dur ve
   karşılaştırmaya girer. Tam kapsamı olmayan eski kayıtta (alan eklenmeden önce
   yazılmış) yalnız baskı/süsleme bileşenleri vardır: 'partial' döner, kalem
   gönderilmez ve arayüz modelin PLM SYNC ile yenilenmesini önerir. Takımda
   parça kalemleri tek listede, parça etiketi (setPart) ile gelir. */
/* Kayıtlı BOM tam mı: bütün satırlar normalize edildi (boş BOM da tamdır) ya
   da tam satır listesi var. Eski kayıtlar yalnız süsleme satırlarını tutar. */
function isFullBom(entry) {
  if (!entry || typeof entry !== 'object') return false;
  return entry.fullCoverage === 'all-normalized' || (Array.isArray(entry.fullComponents) && entry.fullComponents.length > 0);
}

/* options.include(component): yalnız istenen satırlar (CP BOM Kontrol kumaş
   ve süsleme dışı kalemleri ister; kural motordadır: isCheckedItem). Kalem
   görseli yalnız doğrulanmış PLM ek adresiyse verilir (başka adres arayüzde
   <img> olarak açılmaz); görseli olmayan satırda alan hiç yazılmaz.
   options.image(item) adresi değiştirebilir ('' = taşınmaz). */
function bomControlModel(entry, options = {}) {
  if (!entry || typeof entry !== 'object') return null;
  const include = typeof options.include === 'function' ? options.include : () => true;
  const image = typeof options.image === 'function' ? options.image : item => attachmentUrl(item.imageUrl);
  const fullList = Array.isArray(entry.fullComponents) ? entry.fullComponents : [];
  const full = isFullBom(entry);
  return {
    plmId: entry.plmId,
    isSetStyle: Boolean(entry.isSetStyle),
    fetchedAt: entry.fetchedAt || null,
    bom: {
      status: full ? 'full' : 'partial',
      components: full ? fullList.filter(item => item && include(item)).map(item => {
        const out = {
          componentType: item.componentType || '',
          componentCode: item.componentCode || '',
          componentName: item.componentName || '',
          description: item.description || '',
          mainCategoryName: item.mainCategoryName || '',
          categoryGroupName: item.categoryGroupName || '',
          categoryName: item.categoryName || '',
          quantity: Number.isFinite(Number(item.quantity)) && item.quantity != null ? Number(item.quantity) : null,
          setPart: item.setPart || '',
        };
        const imageUrl = image(item);
        if (imageUrl) out.imageUrl = imageUrl;
        return out;
      }) : [],
    },
  };
}

/* CP BOM Kontrol yanıtı: istenen kimliklerin kayıtlı BOM'ları (kaydı olmayan
   atlanır). Aynı kalemin görseli yanıtta yalnız ilk satırda kalır: pencere
   görseli kalem başına gösterir, her modelde tekrar eden uzun ek adresi
   taşınmaz. Anahtar ham kod/ad/kategori alanları + adrestir: ham alanlar
   eşitse motorun kalem kimliği de eşittir, ayrı bir kalemin görseli düşmez. */
function bomControlModels(storeModels, plmIds, options = {}) {
  const models = {};
  if (!storeModels || typeof storeModels !== 'object') return models;
  const seenImages = new Set();
  const image = item => {
    if (!item.imageUrl) return '';
    const key = `${item.imageUrl}\u0001${item.componentCode}\u0001${item.componentName}\u0001${item.description}\u0001${item.mainCategoryName}\u0001${item.categoryGroupName}\u0001${item.categoryName}`;
    if (seenImages.has(key)) return '';
    seenImages.add(key);
    return attachmentUrl(item.imageUrl);
  };
  for (const plmId of Array.isArray(plmIds) ? plmIds : []) {
    const entry = Object.prototype.hasOwnProperty.call(storeModels, plmId) ? storeModels[plmId] : null;
    const model = entry ? bomControlModel(entry, { include: options.include, image }) : null;
    if (model) models[plmId] = model;
  }
  return models;
}

/* Toplu alım fırsatları için model başına yalnız kumaş (Material) satırları:
   kimlik, ad, kategori ve kullanım yeri. Kumaş satırı tanıma tek yerdedir
   (public/plm-fabric-summary.js). Tam kapsamı olmayan eski kayıtta kumaş
   satırı yoktur; coverage 'decorations-only' döner, "kumaş yok" sayılmaz. */
function fabricEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const fullList = Array.isArray(entry.fullComponents) ? entry.fullComponents : [];
  const full = entry.fullCoverage === 'all-normalized' || fullList.length > 0;
  return {
    plmId: entry.plmId,
    coverage: full ? 'full' : 'decorations-only',
    fetchedAt: entry.fetchedAt || null,
    fabrics: full ? fullList.filter(fabricSummary.isMaterialRow).map(item => ({
      componentType: item.componentType || '',
      componentId: item.componentId || '',
      componentCode: item.componentCode || '',
      componentName: item.componentName || '',
      categoryGroupName: item.categoryGroupName || '',
      categoryName: item.categoryName || '',
      description: item.description || '',
      setPart: item.setPart || '',
    })) : [],
  };
}

/* Depo tek JSON dosyasıdır ve binlerce modelde onlarca MB olabilir. Eskiden
   her okuma (görünen satır başına /bom/batch) dosyayı senkron okuyup bütün
   modelleri yeniden normalize ediyordu: 2.000 modelde ~0,8 sn olay döngüsü
   blokajı. Normalize edilmiş depo dosya kimliğiyle (mtime+boyut+inode)
   bellekte tutulur; dosya başka bir yoldan değişirse (yedekten dönüş, bakım)
   kimlik değişir ve yeniden okunur. Dönen nesne PAYLAŞILIR: çağıran onu
   değiştirmez; yazma yolu (saveResults) kopya üzerinde çalışır. */
function fileIdentity(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
  } catch (_) { return ''; }
}
function writeCompact(file, value) {
  // Girintisiz JSON: aynı veri ~%30 daha küçük, kayıt ve okuma daha hızlı.
  atomicWriteBuffer(file, Buffer.from(JSON.stringify(value), 'utf8'));
}

function createStore(file = DEFAULT_FILE) {
  let cached = null;
  let cachedIdentity = '';
  function remember(value) {
    cachedIdentity = fileIdentity(file);
    cached = cachedIdentity ? value : null;
    return value;
  }
  function load() {
    const identity = fileIdentity(file);
    if (cached && identity && identity === cachedIdentity) return cached;
    const value = readJsonWithValidatedBackup(file, {
      fallback: emptyStore,
      normalize: normalizeStore,
      restore: restored => writeCompact(file, restored),
    });
    return remember(value);
  }
  function entry(plmId, source = load()) {
    const id = bomApi.coreId(plmId);
    return id ? source.models[id] || null : null;
  }
  function saveResults(results, now = new Date().toISOString()) {
    const current = load();
    // Önbellekteki paylaşılan nesne yazma başarısız olursa bozulmasın.
    const store = { ...current, models: { ...current.models } };
    let written = 0, stale = 0;
    const writtenIds = [];
    for (const raw of Array.isArray(results) ? results : []) {
      const normalized = normalizeEntry({ ...raw, fetchedAt: raw && raw.fetchedAt || now });
      if (!normalized) continue;
      /* Daha önce başlamış bir okuma (ör. kullanıcı işine yol verip iptal
         edilen sessiz iş) geç kaydedilirse, o arada yazılmış daha taze okumayı
         ezmez. Okuma zamanı taşımayan çağrı eski davranışla yazar. */
      const existing = store.models[normalized.plmId];
      if (normalized.bomReadAt && existing && Number(existing.bomReadAt) > normalized.bomReadAt) { stale += 1; continue; }
      store.models[normalized.plmId] = normalized;
      written += 1;
      writtenIds.push(normalized.plmId);
    }
    if (Object.keys(store.models).length > MAX_MODELS) {
      throw Object.assign(new Error(`PLM BOM model sınırı aşıldı (${MAX_MODELS}).`), { statusCode: 413, code: 'PLM_BOM_LIMIT' });
    }
    if (written) {
      store._revision += 1;
      store._updatedAt = now;
      writeCompact(file, store);
      remember(store);
    }
    return { written, writtenIds, stale, revision: store._revision, updatedAt: store._updatedAt };
  }
  function publicPayload(store = load()) {
    return { models: store.models, count: Object.keys(store.models).length, revision: store._revision, updatedAt: store._updatedAt };
  }
  return { file, load, entry, saveResults, publicPayload };
}

const defaultStore = createStore();

module.exports = {
  DEFAULT_FILE,
  MAX_MODELS,
  emptyStore,
  normalizeEntry,
  normalizeStore,
  summaryEntry,
  isFullBom,
  bomControlModel,
  bomControlModels,
  fabricEntry,
  createStore,
  load: defaultStore.load,
  entry: defaultStore.entry,
  saveResults: defaultStore.saveResults,
  publicPayload: defaultStore.publicPayload,
};
