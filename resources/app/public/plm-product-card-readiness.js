/* Buyer Log — PLM ürün kartı hazırlığı (saf; DOM, ağ ve PLM istemcisi bilmez).
 *
 * Model "5-Approved / Create Product Card" aşamasına gelmeden kartta gösterilen
 * eksik alan listesi: hangi alan eksik ve PLM'de hangi bölümde düzeltilir.
 * Yalnız gösterim içindir; PLM'ye yazmaz.
 *
 * - Aşama sırası iş akışı lookup'ının (typeId 34) id'sinden DEĞİL, ad
 *   önekindeki numaradan alınır: id'ler sıralı değil (14 = "5-Approved …").
 * - Zorunlu alan listesi tek yerdedir: DEFAULT_REQUIRED_FIELDS. Çağıran
 *   options.requiredFields ile alt küme (id listesi) ya da kendi tanımlarını
 *   verebilir.
 * - `is…` alanlarında null "girilmemiş"tir (eksik); false geçerli cevaptır.
 * - Takımda liste yalnız ana model için hesaplanır (çağıranın kararı).
 *
 * Girdi: fields = PLM veri katmanının model kartı bölümlerinin (general,
 * other, size, fmh) API alan adlarıyla birleşik düz nesnesi (ör.
 * { ceSignId: 3, isHasSideSeams: false }). Lookup değeri { id, name } nesnesi
 * olarak da gelebilir; id okunur. Her alanın `source`'u kartın bölüm adıdır;
 * options.unreadSources'taki (kartın errors anahtarları) bölümün alanları
 * "eksik" değil "doğrulanamadı" sayılır.
 * Lisans kuralı bu dosyada yoktur: options.licensed (true / false / null =
 * bilinmiyor) çağırandan gelir (PLM veri katmanının lisans çözümü).
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BLPlmProductCardReadiness = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const PRODUCT_CARD_STAGE = 5;
  /* PLM ekranındaki bölüm (sekme) adları; PLM arayüzü İngilizce olduğu için iki dilde aynıdır. */
  const SECTIONS = Object.freeze({
    general: Object.freeze({ tr: 'General', en: 'General' }),
    extra: Object.freeze({ tr: 'Extra Information', en: 'Extra Information' }),
    measurement: Object.freeze({ tr: 'Measurement Information', en: 'Measurement Information' }),
    fmh: Object.freeze({ tr: 'FMH Information', en: 'FMH Information' }),
  });
  const SECTION_ORDER = Object.freeze(['general', 'extra', 'measurement', 'fmh']);
  /* PLM ekran bölümü → veri katmanı model kartı bölümü (GetStyleGeneralInformation = general,
     GetStyleOtherInformation = other, GetStyleSizeInformation = size, GetStyleFMHInformation = fmh). */
  const SECTION_SOURCE = Object.freeze({ general: 'general', extra: 'other', measurement: 'size', fmh: 'fmh' });
  const CHECKS = Object.freeze(['filled', 'answered', 'list', 'approved']);
  const STATUS_TEXT = Object.freeze({
    ok: Object.freeze({ tr: 'Tamam', en: 'OK' }),
    missing: Object.freeze({ tr: 'Eksik', en: 'Missing' }),
    notApproved: Object.freeze({ tr: 'Onaylı değil', en: 'Not approved' }),
    unrecognized: Object.freeze({ tr: 'Tanınmayan değer', en: 'Unrecognized value' }),
    unverified: Object.freeze({ tr: 'Doğrulanamadı', en: 'Could not be verified' }),
    notRequired: Object.freeze({ tr: 'Gerekli değil', en: 'Not required' }),
  });
  const BLOCKING = Object.freeze(['missing', 'notApproved', 'unrecognized']);

  /* Varsayılan zorunlu alanlar. label = PLM ekran etiketi (PLM'deki adıyla
     aranabilsin diye çevrilmez). check:
       filled   — değer girilmiş (lookup id'si dolu; "No CE Marking" geçerli bir değerdir)
       answered — evet/hayır sorusu cevaplanmış (null eksik, false geçerli)
       list     — en az bir seçim
       approved — değer approvedIds içinde; notApprovedIds bilinen onaysız değerlerdir,
                  ikisinde de olmayan değer "tanınmayan"dır
     when: 'licensed' — yalnız lisanslı modelde zorunlu. */
  const DEFAULT_REQUIRED_FIELDS = Object.freeze([
    { id: 'rfIdTypeId', section: 'general', label: 'RFID Type', check: 'filled' },
    { id: 'rfIdTrimId', section: 'general', label: 'RFID Trim Code', check: 'filled' },
    { id: 'productMainDefinitionId', section: 'general', label: 'Product Main Definition', check: 'filled' },
    { id: 'licenseCharacterId', section: 'general', label: 'License Character', check: 'filled', when: 'licensed' },
    { id: 'ceSignId', section: 'extra', label: 'CE Marking', check: 'filled' },
    { id: 'rfIdFeatureIds', section: 'extra', label: 'RFID Features', check: 'list' },
    { id: 'washInformationId', section: 'extra', label: 'Wash Information', check: 'filled' },
    { id: 'labelSilhouetteValueId', section: 'extra', label: 'Label Silhouette', check: 'filled' },
    { id: 'isHasSideSeams', section: 'extra', label: 'Has side seams?', check: 'answered' },
    { id: 'isHasWaistBandOrBelt', section: 'extra', label: 'Has waist band and/or belt?', check: 'answered' },
    { id: 'isMetalDetectorExempt', section: 'extra', label: 'Metal detector exempt product', check: 'answered' },
    // Lookup typeId 95: 1 Numune Gerekiyor, 2 Onaylandı, 3 Kontrol İçin Yetersiz, 4 Liste Üzerinden Onaylandı.
    { id: 'productMainDefinitionStatusId', section: 'extra', label: 'Product Main Definition Status', check: 'approved', approvedIds: [2, 4], notApprovedIds: [1, 3], reasonField: 'productMainDefinitionDescription' },
    { id: 'blockFitId', section: 'measurement', label: 'Block Fit', check: 'filled' },
    { id: 'fitThreeDimensionValueId', section: 'measurement', label: 'Label Fit Name', check: 'filled' },
    // Lookup typeId 24: 4 IP4-Approved; 1–3 bilinen onaysız durumlar.
    { id: 'ipStateId', section: 'fmh', label: 'IP Status', check: 'approved', approvedIds: [4], notApprovedIds: [1, 2, 3] },
  ].map(item => Object.freeze({ ...item, ...(item.approvedIds ? { approvedIds: Object.freeze(item.approvedIds.slice()), notApprovedIds: Object.freeze(item.notApprovedIds.slice()) } : {}) })));

  function clean(value, max = 300) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
  }
  function scalar(value) {
    return value && typeof value === 'object' && !Array.isArray(value) && 'id' in value ? value.id : value;
  }
  function idOf(value) {
    let text = clean(scalar(value), 80);
    if (/^\d+\.0+$/.test(text)) text = text.slice(0, text.indexOf('.'));
    text = text.replace(/^0+(?=\d)/, '');
    return /^\d+$/.test(text) && Number(text) > 0 ? text : '';
  }
  /* Lookup alanında 0 / boş metin "seçilmemiş" sayılır. */
  function isFilled(value) {
    const raw = scalar(value);
    if (raw == null) return false;
    if (typeof raw === 'number') return Number.isFinite(raw) && raw !== 0;
    if (typeof raw === 'boolean') return true;
    const text = clean(raw, 300);
    return Boolean(text) && text !== '0';
  }
  function answerOf(value) {
    if (typeof value === 'boolean') return value;
    const text = clean(value, 10).toLowerCase();
    return text === 'true' ? true : text === 'false' ? false : null;
  }

  /* "5-Approved / Create Product Card" → 5. Numara yoksa null. */
  function stageNumber(name) {
    const match = /^\s*(\d{1,3})\s*[-–.)]/.exec(String(name == null ? '' : name));
    return match ? Number(match[1]) : null;
  }
  /* Lookup kayıtlarını ad önekindeki numaraya göre sıralar (numarasızlar sonda). */
  function sortStages(items) {
    return (Array.isArray(items) ? items.slice() : []).sort((a, b) => {
      const na = stageNumber(a && a.name);
      const nb = stageNumber(b && b.name);
      return (na == null) - (nb == null) || (na || 0) - (nb || 0);
    });
  }

  function normalizeDefinition(item) {
    if (!item || typeof item !== 'object') return null;
    const id = clean(item.id, 80);
    const section = SECTION_ORDER.includes(item.section) ? item.section : '';
    const check = CHECKS.includes(item.check) ? item.check : '';
    if (!id || !section || !check) return null;
    const source = clean(item.source, 40) || SECTION_SOURCE[section];
    const out = { id, section, source, label: clean(item.label, 160) || id, check };
    if (item.when === 'licensed') out.when = 'licensed';
    if (check === 'approved') {
      out.approvedIds = (Array.isArray(item.approvedIds) ? item.approvedIds : []).map(idOf).filter(Boolean);
      out.notApprovedIds = (Array.isArray(item.notApprovedIds) ? item.notApprovedIds : []).map(idOf).filter(Boolean);
      if (item.reasonField) out.reasonField = clean(item.reasonField, 80);
    }
    return out;
  }
  /* requiredFields: verilmezse varsayılan liste; id dizisi verilirse varsayılandan
     o alt küme; tanım nesneleri verilirse onlar (geçersiz tanım atlanır). */
  function resolveFields(requiredFields) {
    if (!Array.isArray(requiredFields)) return DEFAULT_REQUIRED_FIELDS.map(normalizeDefinition);
    const byId = new Map(DEFAULT_REQUIRED_FIELDS.map(item => [item.id, item]));
    return requiredFields
      .map(item => (typeof item === 'string' ? byId.get(item) : item))
      .map(normalizeDefinition)
      .filter(Boolean);
  }

  function checkField(def, fields, licensed, unread) {
    const value = fields[def.id];
    const item = { id: def.id, section: def.section, source: def.source, label: def.label, check: def.check, status: 'ok', value: scalar(value) == null ? null : scalar(value) };
    if (def.when === 'licensed' && licensed === false) { item.status = 'notRequired'; return item; }
    // Bölüm PLM'den okunamadıysa alanın boşluğu "eksik" kanıtı değildir.
    if (unread.has(def.source)) { item.status = 'unverified'; return item; }
    if (def.check === 'answered') {
      if (answerOf(value) == null) item.status = 'missing';
    } else if (def.check === 'list') {
      if (!Array.isArray(value) || !value.some(isFilled)) item.status = 'missing';
    } else if (def.check === 'approved') {
      const id = idOf(value);
      if (!id) item.status = 'missing';
      else if (def.approvedIds.includes(id)) item.status = 'ok';
      else item.status = def.notApprovedIds.includes(id) ? 'notApproved' : 'unrecognized';
      const reason = def.reasonField ? clean(fields[def.reasonField], 500) : '';
      if (reason && item.status !== 'ok' && item.status !== 'missing') item.reason = reason;
    } else if (!isFilled(value)) {
      item.status = 'missing';
    }
    // Lisans durumu bilinmiyorsa lisansa bağlı alan boşken eksik denemez.
    if (def.when === 'licensed' && licensed !== true && item.status === 'missing') item.status = 'unverified';
    return item;
  }

  /* options.stageName: modelin iş akışı aşamasının adı (lookup typeId 34).
     Sonuç: visible (aşama 5'ten önce ya da aşama bilinmiyorsa true), ready
     (engelleyen ve doğrulanamayan alan yok), bölüm sırasına göre gruplar. */
  function evaluate(fields, options = {}) {
    const source = fields && typeof fields === 'object' ? fields : {};
    const number = stageNumber(options.stageName);
    const licensed = options.licensed === true ? true : options.licensed === false ? false : null;
    const unread = new Set((Array.isArray(options.unreadSources) ? options.unreadSources : []).map(item => clean(item, 40)));
    const items = resolveFields(options.requiredFields).map(def => checkField(def, source, licensed, unread));
    const blocking = items.filter(item => BLOCKING.includes(item.status)).length;
    const unverified = items.filter(item => item.status === 'unverified').length;
    const bySection = SECTION_ORDER.map(section => ({
      section,
      label: SECTIONS[section],
      items: items.filter(item => item.section === section && item.status !== 'ok' && item.status !== 'notRequired'),
    })).filter(group => group.items.length);
    return {
      stage: { name: clean(options.stageName, 160), number, known: number != null },
      visible: number == null || number < PRODUCT_CARD_STAGE,
      ready: blocking === 0 && unverified === 0,
      licensed,
      items,
      blocking,
      unverified,
      bySection,
    };
  }

  /* PLM veri katmanının model kartı (loadStyleCard) → hazırlık listesi.
     Her alan kendi bölümünden okunur (card[def.source]); aşama genel bilgideki
     iş akışı adından (yoksa model bilgisinden); lisanslı mı, veri katmanının
     lisans çözümünün durumundan (resolved / needs-character = lisanslı,
     unlicensed = lisanssız, diğerleri bilinmiyor). Okunamayan bölüm = card.errors
     anahtarı ya da null bölüm. */
  const LICENSED_STATUS = Object.freeze({ resolved: true, 'needs-character': true, unlicensed: false });
  function fromCard(card, options = {}) {
    const source = card && typeof card === 'object' ? card : {};
    const defs = resolveFields(options.requiredFields);
    const fields = {};
    const sources = new Set();
    for (const def of defs) {
      sources.add(def.source);
      const section = source[def.source];
      if (!section || typeof section !== 'object') continue;
      fields[def.id] = section[def.id];
      if (def.reasonField) fields[def.reasonField] = section[def.reasonField];
    }
    const errors = source.errors && typeof source.errors === 'object' ? Object.keys(source.errors) : [];
    const unreadSources = [...sources].filter(key => errors.includes(key) || !source[key] || typeof source[key] !== 'object');
    const general = source.general || {}, model = source.model || {};
    const status = source.license && source.license.status;
    return evaluate(fields, {
      stageName: clean(general.workflowStatusName, 160) || clean(model.workFlowStatusName, 160),
      licensed: Object.prototype.hasOwnProperty.call(LICENSED_STATUS, status) ? LICENSED_STATUS[status] : null,
      unreadSources,
      requiredFields: options.requiredFields,
    });
  }

  return Object.freeze({
    PRODUCT_CARD_STAGE, SECTIONS, SECTION_ORDER, SECTION_SOURCE, STATUS_TEXT, DEFAULT_REQUIRED_FIELDS,
    stageNumber, sortStages, resolveFields, evaluate, fromCard,
  });
});
