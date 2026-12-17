'use strict';

/* PLM kumaş route'ları: model kartının standart kumaş özeti, "bu kumaşı
   kullanan diğer modeller" ve toplu alım fırsatları.
   - PLM'ye yalnız temel katmanın (server/lib/plm) Get… fetcher'larıyla gidilir;
     sıralı şerit ve normalize edilmiş sonuç önbelleği temelindir.
   - Toplu alım route'u PLM'ye HİÇ gitmez: PLM SYNC'in yerel BOM deposundan
     (plm-bom-store) yalnız kumaş satırlarını okur.
   - Özet ve gruplama istemcide saf modüllerle yapılır (public/plm-fabric-
     summary.js, public/plm-fabric-bulk.js); dil değişince PLM'ye gidilmez. */
module.exports = function registerPlmFabricRoutes(app, deps) {
const {
  automationError,
  express,
  normalizePlmId,
  userAccess,
} = deps;
const plm = deps.plm || require('../lib/plm');
const bomStore = deps.bomStore || require('../lib/plm-bom-store');
const fabricSummary = require('../../public/plm-fabric-summary.js');

// PLM fetcher'ının izin verdiği en büyük sayfa: sezon filtresi istemcide tek sayfada çalışır.
const WHERE_USED_PAGE_SIZE = 200;
const BOM_FABRICS_MAX_IDS = 1000;
const FABRIC_FIELDS = Object.freeze([
  'styleBomComponentId', 'componentType', 'componentId', 'componentCode', 'componentName',
  'mainCategoryName', 'categoryGroupName', 'categoryName', 'weight', 'compositionTypeNames',
  'labelPlacementName', 'isMain', 'description', 'prefix',
]);

function positiveId(value) { const number = Number(value); return Number.isSafeInteger(number) && number > 0 ? number : null; }
function fabricRow(component) {
  const out = {};
  for (const key of FABRIC_FIELDS) if (component[key] !== undefined) out[key] = component[key];
  return out;
}
const guard = () => userAccess.requireArea('koleksiyon');

/* Model kartı: modelin BOM kumaş satırları (GetStyleBomInformation).
   styleId kartın kendisinden gelir (kart PLM koduyla çözülmüştür). */
app.post('/api/plm/style-fabrics', guard(), express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const body = req.body || {};
    const styleId = positiveId(body.styleId);
    if (!styleId) return res.status(400).json({ error: 'PLM styleId gerekli.', code: 'PLM_STYLE_ID_REQUIRED' });
    const bom = await plm.forUser(req.currentUser.id).styleBomInformation(styleId, { fresh: body.fresh === true });
    // Yanlış styleId PLM'de sessizce başka modelin BOM'unu döndürebilir.
    if (bom && bom.styleId && bom.styleId !== styleId) {
      return res.status(502).json({ error: 'PLM BOM cevabı başka bir modele ait.', code: 'PLM_BOM_STYLE_MISMATCH' });
    }
    const components = Array.isArray(bom && bom.components) ? bom.components : [];
    const fabrics = components.filter(fabricSummary.isMaterialRow).map(fabricRow);
    res.set('Cache-Control', 'no-store').json({ ok: true, styleId, fabrics });
  } catch (err) { automationError(res, err, 'PLM kumaş bilgisi okunamadı.'); }
});

/* "Bu kumaşı kullanan diğer modeller" (GetFabricWhereUsedList). Tek sayfa,
   en çok 200 model; PLM toplamı daha büyükse istemci sonucu kısmi gösterir.
   quantity'nin anlamı doğrulanmadı: arayüzde "PLM adedi" olarak etiketlenir. */
app.post('/api/plm/fabric-where-used', guard(), express.json({ limit: '16kb' }), async (req, res) => {
  try {
    const body = req.body || {};
    const materialId = positiveId(body.materialId);
    if (!materialId) return res.status(400).json({ error: 'PLM kumaş kimliği gerekli.', code: 'PLM_MATERIAL_ID_REQUIRED' });
    const result = await plm.forUser(req.currentUser.id).fabricWhereUsed(materialId, { pageNumber: 1, pageSize: WHERE_USED_PAGE_SIZE }, { fresh: body.fresh === true });
    res.set('Cache-Control', 'no-store').json({
      ok: true,
      materialId,
      pageSize: WHERE_USED_PAGE_SIZE,
      totalStyleCount: result && result.totalStyleCount != null ? result.totalStyleCount : null,
      totalQuantity: result && result.totalQuantity != null ? result.totalQuantity : null,
      rows: Array.isArray(result && result.rows) ? result.rows : [],
    });
  } catch (err) { automationError(res, err, 'PLM kumaş kullanım listesi okunamadı.'); }
});

/* Toplu alım fırsatları: BL modellerinin kumaş satırları yerel BOM deposundan.
   PLM'ye istek yoktur; BOM'u olmayan model yanıtta yer almaz (istemci sayar). */
app.post('/api/plm-sync/bom/fabrics', guard(), express.json({ limit: '128kb' }), (req, res) => {
  try {
    const raw = Array.isArray(req.body && req.body.plmIds) ? req.body.plmIds : null;
    if (!raw) return res.status(400).json({ error: 'plmIds (dizi) zorunlu.', code: 'VALIDATION_ERROR' });
    if (raw.length > BOM_FABRICS_MAX_IDS) return res.status(413).json({ error: `En fazla ${BOM_FABRICS_MAX_IDS} model tek istekte okunur.`, code: 'PLM_BOM_BATCH_TOO_LARGE' });
    const plmIds = [...new Set(raw.map(normalizePlmId).filter(Boolean))];
    const store = bomStore.load();
    const entries = {};
    for (const plmId of plmIds) {
      const entry = store.models && store.models[plmId];
      if (entry) entries[plmId] = bomStore.fabricEntry(entry);
    }
    res.set('Cache-Control', 'no-store').json({
      ok: true,
      entries,
      requested: plmIds.length,
      found: Object.keys(entries).length,
      revision: Number(store._revision) || 0,
      updatedAt: store._updatedAt || null,
    });
  } catch (err) { automationError(res, err, 'PLM BOM kumaş satırları okunamadı.'); }
});
};
