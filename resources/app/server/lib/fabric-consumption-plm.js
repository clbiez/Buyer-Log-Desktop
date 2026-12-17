'use strict';

/* Sarfiyat aracının PLM girdileri — yeni PLM veri katmanı (server/lib/plm)
   üstünden. Ham PLM yanıtı burada OKUNMAZ: zarf, kırpma, kimlik, kişi alanı
   süzme temel katmanın işidir; bu dosya yalnız sarfiyata özgü kuralları taşır:
   ölçü tablosunu motorun biçimine çevirmek, kumaş satırına rol önermek, takım
   kodunu parçalarına açmak ve blok kalıp ölçüsünü yedek olarak vermek.

   Kullanıcı tetikler; sonuç SAKLANMAZ ve hiçbir depoya yazılmaz (link deposu
   dahil). PLM'e yalnız Get… okuması gider (plm-endpoints izin listesi).

   styleId yalnız doğrulanmış kaynaktan gelir: istemcinin verdiği (takım
   yanıtındaki parça), link deposu ya da PLM Code ile Style List araması. Her
   durumda model bilgisi (B) okunur ve PLM Code'u istenen PLM ID ile
   karşılaştırılır: PLM Code asla styleId diye gönderilmez, eskimiş bağlantı
   başka modelin ölçüsünü getiremez. */

const MAX_SIZES = 40;
const MAX_POMS = 400;
const WIDTH_UOM_CM = 2; // [Muhtemel] 2026-12-17 canlı keşif: GetFabricById widthUOMId 2 = cm
const WIDTH_ROLES = Object.freeze(['main', 'rib', 'bag']);

/* Kumaş satırı tanıma, kumaş kimliği ve ana kumaş kuralı tek yerdedir: PLM
   kumaş özeti (public/plm-fabric-summary.js isMaterialRow / materialIdOf /
   isMain). componentType "Material" kumaştır; mainCategoryName (Knit/Woven)
   kumaşın TÜRÜdür, kumaş işareti değildir. Burada yalnız sarfiyata özgü rol
   önerisi (ribana, cep torbası) kalır. */
const fabricSummary = require('../../public/plm-fabric-summary.js');
const RIB_FABRIC = /\brib\b|\d\s*[*x]\s*\d\s*rib|ribana|kaşkorse|kaskorse/i; // i18n-ignore: PLM kumaş adı
const POCKET_USE = /\bcep\b|torba|pocket/i; // i18n-ignore: PLM kullanım yeri metni

function inputError(message, code, statusCode) {
  return Object.assign(new Error(message), { code, statusCode });
}
function text(value, max = 300) {
  return value != null && typeof value !== 'object' ? String(value).replace(/\u0000/g, '').trim().slice(0, max) : '';
}
function fold(value) {
  return text(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').toUpperCase(); // i18n-ignore: harf katlama
}
function positiveId(value) {
  const number = typeof value === 'number' ? value : (/^\d+$/.test(text(value, 40)) ? Number(text(value, 40)) : NaN);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}
function list(value) {
  return Array.isArray(value) ? value : [];
}
function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function linkedStyleId(plmId, loadLinks) {
  try {
    const link = loadLinks && loadLinks().links[plmId];
    return positiveId(link && link.styleId);
  } catch (_) { return null; }
}

/* styleId → model bilgisi; PLM Code istenen PLM ID ile aynı olmalı. İstemcinin
   verdiği styleId için eşleşme ZORUNLU; link/liste kaynağında PLM Code boş
   gelirse kaynak zaten doğrulanmış sayılır. */
async function resolveModel(api, plmId, requestedStyleId, deps) {
  const sameCode = model => deps.normalizePlmId(model && model.plmCode) === plmId;
  if (requestedStyleId) {
    const model = await api.modelInfo(requestedStyleId);
    if (!sameCode(model)) throw inputError(`styleId ${requestedStyleId} PLM ${plmId} modeline ait değil.`, 'PLM_STYLE_MISMATCH', 409);
    return { styleId: requestedStyleId, model };
  }
  const linked = linkedStyleId(plmId, deps.loadLinks);
  if (linked) {
    const model = await api.modelInfo(linked);
    if (sameCode(model) || !text(model.plmCode)) return { styleId: linked, model };
    // Eskimiş bağlantı: PLM koduyla yeniden çözülür (bağlantı deposuna yazılmaz).
  }
  const row = await api.findStyleByPlmCode(plmId);
  const styleId = positiveId(row && row.styleId);
  if (!styleId) throw inputError('Model PLM listesinde bulunamadı.', 'PLM_NOT_FOUND', 404);
  const model = await api.modelInfo(styleId);
  if (text(model.plmCode) && !sameCode(model)) throw inputError(`PLM ${plmId} için bulunan model başka bir PLM koduna ait.`, 'PLM_STYLE_MISMATCH', 502);
  return { styleId, model };
}

/* Temel katmanın measurementDetail / patternMeasurementDetail çıktısı →
   motorun ölçü tablosu { baseSize, sizes[], poms[{ key, code, name, values }] }.
   POM'lar sequence sırasında; silinmiş ve pasif beden hücreleri alınmaz; boş
   hücre null kalır (sıfır sayılmaz). Ölçü yoksa null.
   plm-measurement-table styleTable/patternTable üstüne bilerek ALINMADI
   (2026-12-17 ölçüm): çağrı başına 2–2,5× yavaş ve satır anahtarı/beden
   listesi farklı (smp: öneki, kalıpta kod#sıra, yalnız silinmiş hücreli beden
   düşer); motor girdisi değişeceği için uyum katmanı gerekirdi. */
function chartFromDetail(detail, { baseSizeCode = '' } = {}) {
  if (!detail || !Array.isArray(detail.poms) || !detail.poms.length) return null;
  const passive = new Set(list(detail.passiveProductSizeIds).map(String));
  const isPassive = (id, flag) => flag === true || (id != null && passive.has(String(id)));
  const sizes = [];
  const addSize = code => { if (code && !sizes.includes(code) && sizes.length < MAX_SIZES) sizes.push(code); };
  for (const column of list(detail.sizeColumns)) {
    if (column && !isPassive(column.productSizeId, column.isPassive)) addSize(text(column.productSizeCode, 40));
  }
  const poms = detail.poms
    .map((pom, index) => ({ pom, index, sequence: finiteOrNull(pom && pom.sequence) }))
    .filter(entry => entry.pom && typeof entry.pom === 'object')
    .sort((a, b) => (a.sequence == null ? Infinity : a.sequence) - (b.sequence == null ? Infinity : b.sequence) || a.index - b.index)
    .slice(0, MAX_POMS)
    .map(({ pom, index }) => {
      const values = {};
      for (const cell of list(pom.sizeValues)) {
        if (!cell || cell.isDeleted === true || isPassive(cell.productSizeId)) continue;
        const size = text(cell.productSizeCode, 40);
        if (!size) continue;
        addSize(size);
        if (sizes.includes(size) && values[size] == null) values[size] = finiteOrNull(cell.pomSizeValue);
      }
      const code = text(pom.pomCode, 40);
      const pomId = positiveId(pom.styleMeasurementPomId);
      return { key: pomId ? String(pomId) : `${code}#${index}`, code, name: text(pom.pomName, 200), values };
    })
    .filter(pom => pom.code);
  if (!poms.length || !sizes.length) return null;
  return { baseSize: text(detail.baseProductSizeCode, 40) || text(baseSizeCode, 40), sizes, poms };
}

/* BOM bileşenleri (temel katman normalizeBomComponent) → kumaş satırları.
   Her Material satırı listelenir; türü Knit/Woven değilse construction boş
   kalır ve istemci "tür tanınmadı" uyarısı gösterir (sessizce düşmez).
   Rol yalnız öneridir:
     main → PLM kumaş özetinin isMain kuralı (bayrak ya da "Main Fabric / Ana Kumaş" yerleşimi)
     rib  → kategori/ad ribana, kaşkorse ya da "rib" (kol ucu, etek ucu, yaka)
     bag  → kullanım yeri cep/torba
     other→ diğerleri (ense biyesi, farklı renk kol …) */
function fabricLines(components) {
  const lines = [];
  for (const item of list(components)) {
    if (!fabricSummary.isMaterialRow(item)) continue;
    const category = fold(item.mainCategoryName);
    const construction = category === 'KNIT' ? 'knit' : category === 'WOVEN' ? 'woven' : '';
    const categoryName = text(item.categoryName, 160);
    const name = text(item.componentName, 300);
    const usage = text(item.description, 300);
    const isMain = fabricSummary.isMain(item);
    const role = isMain ? 'main'
      : RIB_FABRIC.test(`${categoryName} ${name}`) ? 'rib'
        : POCKET_USE.test(usage) ? 'bag'
          : 'other';
    // Kütüphane okuması (GetFabricById) yalnız pozitif sayısal kimlikle yapılır.
    const materialId = positiveId(fabricSummary.materialIdOf(item));
    lines.push({
      materialId: materialId ? String(materialId) : '',
      componentCode: text(item.componentCode, 120),
      name,
      construction,
      typeName: text(item.mainCategoryName, 80),
      categoryGroupName: text(item.categoryGroupName, 160),
      categoryName,
      gsm: finiteOrNull(item.weight) && item.weight > 0 ? item.weight : null,
      widthM: null,
      composition: list(item.compositionTypeNames).map(value => text(value, 80)).filter(Boolean).join(', ').slice(0, 300),
      placement: text(item.labelPlacementName, 80),
      isMain,
      usage,
      role,
    });
  }
  // Ana kumaş önce; sonra BOM sırası korunur.
  return lines.map((line, index) => ({ line, index }))
    .sort((a, b) => Number(b.line.isMain) - Number(a.line.isMain) || a.index - b.index)
    .map(entry => entry.line);
}

/* Kumaş eni kütüphaneden (GetFabricById): yalnız hesapta kullanılan rollerin
   ilk satırı için, cm birimiyle ve motorun kabul aralığında. Okunamazsa en
   boş kalır (istemci varsayılanı gösterir); hata tüm isteği düşürmez. */
async function withWidths(api, lines) {
  for (const role of WIDTH_ROLES) {
    const line = lines.find(item => item.role === role);
    if (!line || !line.materialId) continue;
    try {
      const fabric = await api.fabricById(line.materialId);
      const width = finiteOrNull(fabric && fabric.width);
      if (width && fabric.widthUOMId === WIDTH_UOM_CM) {
        const widthM = Math.round(width) / 100;
        if (widthM > 0.5 && widthM <= 3.5) line.widthM = widthM;
      }
    } catch (error) {
      if (error && (error.code === 'CORENECTUM_API_TOKEN_INVALID' || error.code === 'CORENECTUM_API_TOKEN_REQUIRED')) throw error;
    }
  }
  return lines;
}

function requestFrom(body, deps) {
  const plmId = deps.normalizePlmId(body && body.plmId);
  if (!plmId) throw inputError('Geçerli bir PLM ID gerekli.', 'VALIDATION_ERROR', 400);
  return { plmId, requestedStyleId: positiveId(body && body.styleId) };
}

/* → takım: { kind:'set', plmId, styleId, styleName, children[{ plmId, styleId, styleName }] }
   → parça: { kind:'piece', plmId, styleId, styleName, chart|null, fabrics[], fetchedAt } */
async function fetchPlmInputs(body, deps) {
  const { plmId, requestedStyleId } = requestFrom(body, deps);
  const { api } = deps;
  const { styleId, model } = await resolveModel(api, plmId, requestedStyleId, deps);
  const base = {
    plmId,
    styleId: String(styleId),
    styleName: text(model.styleName, 300),
    fetchedAt: new Date(deps.now ? deps.now() : Date.now()).toISOString(),
  };
  // Takım kodunda ölçü tablosu ve BOM parçalardadır (2026-12-17 canlı keşif).
  if (model.isSet === true) {
    const seen = new Set();
    const children = list(model.childs).map(child => ({
      plmId: deps.normalizePlmId(child && child.plmCode),
      styleId: positiveId(child && child.styleId) ? String(child.styleId) : '',
      styleName: text(child && child.styleName, 300),
    })).filter(child => child.plmId && child.plmId !== plmId && !seen.has(child.plmId) && seen.add(child.plmId));
    if (children.length) return { ...base, kind: 'set', children };
  }
  const [detail, bom] = await Promise.all([api.measurementDetail(styleId), api.styleBomInformation(styleId)]);
  if (bom && bom.styleId && String(bom.styleId) !== String(styleId)) {
    throw inputError(`BOM styleId uyuşmuyor: beklenen ${styleId}, gelen ${bom.styleId}.`, 'PLM_BOM_STYLE_MISMATCH', 502);
  }
  const fabrics = await withWidths(api, fabricLines(bom && bom.components));
  return { ...base, kind: 'piece', chart: chartFromDetail(detail), fabrics };
}

/* Blok kalıp ölçüsü (yedek): Size bilgisi (D) blockFitId = kalıp
   kütüphanesindeki patternId. Yalnız model ölçüsü yoksa ya da hesapta eksik
   kaldığında istemci ister. → { plmId, styleId, block:{ id, name }|null, chart|null } */
async function fetchBlockChart(body, deps) {
  const { plmId, requestedStyleId } = requestFrom(body, deps);
  const { api } = deps;
  const { styleId } = await resolveModel(api, plmId, requestedStyleId, deps);
  const size = await api.sizeInfo(styleId);
  const patternId = positiveId(size && (size.patternId || size.blockFitId));
  if (!patternId) return { plmId, styleId: String(styleId), block: null, chart: null };
  const detail = await api.patternMeasurementDetail(patternId);
  return {
    plmId,
    styleId: String(styleId),
    block: { id: String(patternId), name: text(size.blockFitName, 200) },
    chart: chartFromDetail(detail),
  };
}

module.exports = { fetchPlmInputs, fetchBlockChart, chartFromDetail, fabricLines };
