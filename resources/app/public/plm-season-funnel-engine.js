/* PLM Sezon Hunisi — SAF motor ("BL'deki modellerim").
 *
 * Ağ, DOM, dosya sistemi bilmez. Tarayıcıda window.BLPlmSeasonFunnel (kırılım
 * ve filtre değişimi PLM'ye yeniden gitmeden burada hesaplanır), sunucuda
 * module.exports (satır beyaz listesi ve kapsam doğrulaması aynı kural).
 *
 * Satırlar kullanıcının BL'deki modellerinin PLM kodlarıyla PLM veri
 * katmanının styleList fetcher'ından 100'lük partilerle okunur
 * (server/lib/plm-season-funnel-service.js). "PLM'de tüm sezon" modu
 * kullanıcı kararıyla yoktur (yük).
 *
 * Aşama sırası: CoreNectum iş akışı durumu id'leri sıralı DEĞİLDİR
 * (önek 1 olan durumun id'si önek 5 olanınkinden büyük olabilir).
 * Sıra yalnız ad önekindeki numaradan alınır; id'ye asla bakılmaz.
 *
 * Satır alanları PLM veri katmanının StyleListRow adlarıdır (docs/plm/README
 * §3: season*, workflowStatus*, orderStatus*, merchSubGroup*, buyerGroup*
 * aileleri …Id / …Name).
 *
 * Kimlik kuralı corenectum-style-api coreId ile aynıdır: 123, 123.0 ve 000123
 * aynı kimliktir.
 *
 * Gizlilik: satırdan yalnız ROW_FIELDS kopyalanır. Kişi adı taşıyabilecek
 * alanlar (tasarımcı, alıcı, oluşturan…) hiçbir koşulda dışarı çıkmaz.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BLPlmSeasonFunnel = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  function coreId(value) {
    let text = String(value == null ? '' : value).replace(/\u0000/g, '').trim().slice(0, 80).replace(/^_+/, '');
    if (/^\d+\.0+$/.test(text)) text = text.slice(0, text.indexOf('.'));
    text = text.replace(/^0+(?=\d)/, '');
    return /^\d+$/.test(text) && Number(text) > 0 ? text : '';
  }


  const MAX_BL_MODELS = 2000;
  const MAX_FILTER_IDS = 200;
  const UNKNOWN_KEY = '__unknown__';
  const BREAKDOWNS = Object.freeze(['merchSubGroup', 'orderStatus']);
  // Huni filtreleri BL satırlarına yerel uygulanır; PLM'ye ek sorgu gitmez.
  const FILTER_FIELDS = Object.freeze([
    ['seasonIds', 'seasonId'],
    ['merchSubGroupIds', 'merchSubGroupId'],
    ['buyerGroupIds', 'buyerGroupId'],
  ]);
  const ROW_FIELDS = Object.freeze([
    'key', 'styleId', 'plmCode', 'styleName',
    'seasonId', 'seasonName',
    'merchSubGroupId', 'merchSubGroupName',
    'buyerGroupId', 'buyerGroupName',
    'workflowStatusId', 'workflowStatusName',
    'orderStatusName',
  ]);
  const STAGE_PREFIX = /^\s*(\d{1,3})\s*[-–—.)]/;

  function clean(value, max = 300) {
    return String(value == null ? '' : value).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
  }
  function compareText(a, b) {
    return String(a || '').localeCompare(String(b || ''), 'tr', { numeric: true, sensitivity: 'base' });
  }
  function funnelError(code, message, messageEn, details) {
    const error = new Error(message);
    error.code = code;
    error.statusCode = 400;
    error.messageEn = messageEn;
    if (details) error.details = details;
    return error;
  }

  /* Ham GetStyleList kaydı ya da zaten normalize edilmiş satır → yalnız
     ROW_FIELDS. İdempotenttir. Kimliksiz kayıt (styleId ve plmCode yok) null. */
  function normalizeFunnelRow(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const styleId = coreId(raw.styleId);
    const plmCode = coreId(raw.plmCode);
    if (!styleId && !plmCode) return null;
    return {
      key: styleId ? `s:${styleId}` : `p:${plmCode}`,
      styleId,
      plmCode,
      styleName: clean(raw.styleName),
      seasonId: coreId(raw.seasonId),
      seasonName: clean(raw.seasonName, 120),
      merchSubGroupId: coreId(raw.merchSubGroupId),
      merchSubGroupName: clean(raw.merchSubGroupName, 160),
      buyerGroupId: coreId(raw.buyerGroupId),
      buyerGroupName: clean(raw.buyerGroupName, 160),
      workflowStatusId: coreId(raw.workflowStatusId),
      workflowStatusName: clean(raw.workflowStatusName, 160),
      orderStatusName: clean(raw.orderStatusName, 160),
    };
  }

  /* "1- Tasarım" → 1, "5-Onay / …" → 5, "12. X" → 12.
     Ayraçsız ("2024 Season") ya da numarasız ad → null. */
  function stageOrderNumber(name) {
    const match = STAGE_PREFIX.exec(String(name == null ? '' : name));
    return match ? Number(match[1]) : null;
  }

  /* Numaralılar numara sırasıyla, sonra numarasızlar ada göre, en sonda
     "Bilinmiyor". Eşitlikte ad, sonra anahtar: sıra girdiye bağlı değildir. */
  function compareStages(a, b) {
    if (a.unknown !== b.unknown) return a.unknown ? 1 : -1;
    const an = a.order, bn = b.order;
    if ((an == null) !== (bn == null)) return an == null ? 1 : -1;
    if (an != null && an !== bn) return an - bn;
    return compareText(a.name, b.name) || compareText(a.key, b.key);
  }

  function stageIdentity(row) {
    if (row.workflowStatusId) return { key: `w:${row.workflowStatusId}`, id: row.workflowStatusId, name: row.workflowStatusName, unknown: false };
    if (row.workflowStatusName) return { key: `n:${row.workflowStatusName.toLocaleLowerCase('tr-TR')}`, id: '', name: row.workflowStatusName, unknown: false };
    return { key: UNKNOWN_KEY, id: '', name: '', unknown: true };
  }

  function segmentIdentity(row, breakdown) {
    if (breakdown === 'merchSubGroup') {
      if (row.merchSubGroupId) return { key: `g:${row.merchSubGroupId}`, id: row.merchSubGroupId, name: row.merchSubGroupName, unknown: false };
      if (row.merchSubGroupName) return { key: `n:${row.merchSubGroupName.toLocaleLowerCase('tr-TR')}`, id: '', name: row.merchSubGroupName, unknown: false };
    } else if (row.orderStatusName) {
      return { key: `n:${row.orderStatusName.toLocaleLowerCase('tr-TR')}`, id: '', name: row.orderStatusName, unknown: false };
    }
    return { key: UNKNOWN_KEY, id: '', name: '', unknown: true };
  }

  function compareSegments(a, b) {
    if (a.unknown !== b.unknown) return a.unknown ? 1 : -1;
    return (b.count - a.count) || compareText(a.name, b.name) || compareText(a.key, b.key);
  }

  function compareModels(a, b) {
    return compareText(a.plmCode, b.plmCode) || compareText(a.styleId, b.styleId);
  }

  function idSet(values) {
    const out = new Set();
    for (const value of Array.isArray(values) ? values : []) {
      const id = coreId(value);
      if (id) out.add(id);
    }
    return out;
  }

  /* Huni: aşama (iş akışı durumu) × kırılım (alt grup ya da sipariş aşaması).
     Filtreler (seasonIds, merchSubGroupIds, buyerGroupIds) BL satırlarına
     yerel uygulanır; dışarıda kalanlar `excluded` sayısında görünür. PLM'de
     bulunamayan / okunamayan modeller satır servisinin listeleridir. */
  function buildFunnel(rows, options = {}) {
    const breakdown = options.breakdown == null ? 'merchSubGroup' : options.breakdown;
    if (!BREAKDOWNS.includes(breakdown)) throw funnelError('PLM_FUNNEL_INVALID_BREAKDOWN', 'Geçersiz huni kırılımı.', 'Invalid funnel breakdown.');
    const filters = FILTER_FIELDS.map(([option, field]) => [field, idSet(options[option])]).filter(([, ids]) => ids.size);
    const seen = new Set();
    const models = [];
    let duplicates = 0, skipped = 0, excluded = 0;
    for (const raw of Array.isArray(rows) ? rows : []) {
      const row = normalizeFunnelRow(raw);
      if (!row) { skipped += 1; continue; }
      if (seen.has(row.key)) { duplicates += 1; continue; }
      seen.add(row.key);
      if (filters.some(([field, ids]) => !ids.has(row[field]))) { excluded += 1; continue; }
      models.push(row);
    }
    models.sort(compareModels);

    const stageMap = new Map();
    const segmentTotals = new Map();
    for (const row of models) {
      const stageId = stageIdentity(row);
      let stage = stageMap.get(stageId.key);
      if (!stage) {
        stage = { ...stageId, order: stageId.unknown ? null : stageOrderNumber(stageId.name), count: 0, modelKeys: [], segments: new Map() };
        stageMap.set(stageId.key, stage);
      }
      const segmentId = segmentIdentity(row, breakdown);
      let segment = stage.segments.get(segmentId.key);
      if (!segment) { segment = { ...segmentId, count: 0, modelKeys: [] }; stage.segments.set(segmentId.key, segment); }
      let total = segmentTotals.get(segmentId.key);
      if (!total) { total = { ...segmentId, count: 0 }; segmentTotals.set(segmentId.key, total); }
      stage.count += 1; stage.modelKeys.push(row.key);
      segment.count += 1; segment.modelKeys.push(row.key);
      total.count += 1;
    }

    // Lejant sırası tüm huni için tek: her aşamada aynı kırılım aynı yerde.
    const segments = [...segmentTotals.values()].sort(compareSegments);
    const segmentRank = new Map(segments.map((segment, index) => [segment.key, index]));
    const stages = [...stageMap.values()].sort(compareStages).map(stage => ({
      key: stage.key,
      id: stage.id,
      name: stage.name,
      order: stage.order,
      unknown: stage.unknown,
      count: stage.count,
      modelKeys: stage.modelKeys,
      segments: [...stage.segments.values()].sort((a, b) => segmentRank.get(a.key) - segmentRank.get(b.key)),
    }));
    return { breakdown, total: models.length, duplicates, skipped, excluded, stages, segments, models };
  }

  /* Huni parçasına tıklama → model listesi. segmentKey yoksa aşamanın tümü. */
  function modelsFor(funnel, stageKey, segmentKey) {
    const stage = funnel && Array.isArray(funnel.stages) ? funnel.stages.find(item => item.key === stageKey) : null;
    if (!stage) return [];
    let keys = stage.modelKeys;
    if (segmentKey != null) {
      const segment = stage.segments.find(item => item.key === segmentKey);
      keys = segment ? segment.modelKeys : [];
    }
    const byKey = new Map(funnel.models.map(row => [row.key, row]));
    return keys.map(key => byKey.get(key)).filter(Boolean);
  }

  /* Filtre seçenekleri kullanıcının kendi model satırlarından türetilir; ayrı
     lookup çağrısı yoktur. Filtre id ister: id'siz değerler seçenek olamaz,
     bu satırların sayısı `withoutId` içinde görünür. */
  function filterOptions(rows) {
    const groups = { seasons: ['seasonId', 'seasonName'], merchSubGroups: ['merchSubGroupId', 'merchSubGroupName'], buyerGroups: ['buyerGroupId', 'buyerGroupName'] };
    const out = { withoutId: {} };
    const seen = new Set();
    const unique = [];
    for (const raw of Array.isArray(rows) ? rows : []) {
      const row = normalizeFunnelRow(raw);
      if (!row || seen.has(row.key)) continue;
      seen.add(row.key);
      unique.push(row);
    }
    for (const [name, [idField, nameField]] of Object.entries(groups)) {
      const map = new Map();
      let withoutId = 0;
      for (const row of unique) {
        const id = row[idField];
        if (!id) { if (row[nameField]) withoutId += 1; continue; }
        const entry = map.get(id) || { id, name: row[nameField], count: 0 };
        if (!entry.name && row[nameField]) entry.name = row[nameField];
        entry.count += 1;
        map.set(id, entry);
      }
      out[name] = [...map.values()].sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id));
      out.withoutId[name] = withoutId;
    }
    return out;
  }

  function normalizeIdList(values, field) {
    const list = Array.isArray(values) ? values : (values == null || values === '' ? [] : [values]);
    const ids = new Set();
    for (const value of list) {
      const id = coreId(value);
      if (!id) throw funnelError('PLM_FUNNEL_INVALID_ID', `Geçersiz kimlik (${field}).`, `Invalid id (${field}).`, { field });
      ids.add(id);
    }
    if (ids.size > MAX_FILTER_IDS) throw funnelError('PLM_FUNNEL_FILTER_TOO_LARGE', 'Filtrede çok fazla değer var.', 'The filter has too many values.', { field, max: MAX_FILTER_IDS });
    return [...ids].sort((a, b) => compareText(a, b));
  }

  /* İstek kapsamı: BL modellerinin PLM kodları (zorunlu, en çok
     MAX_BL_MODELS) ve isteğe bağlı yerel filtreler. Sıralı, tekil id'ler:
     aynı kapsam → aynı sonuç ve aynı önbellek anahtarı. */
  function validateFunnelScope(input = {}) {
    const source = input && typeof input === 'object' ? input : {};
    const scope = {};
    const list = Array.isArray(source.plmCodes) ? source.plmCodes : [];
    const codes = new Set();
    for (const value of list) {
      const code = coreId(value);
      if (!code) throw funnelError('PLM_FUNNEL_INVALID_ID', 'Geçersiz PLM kodu.', 'Invalid PLM code.', { field: 'plmCodes' });
      codes.add(code);
    }
    if (!codes.size) throw funnelError('PLM_FUNNEL_MODELS_REQUIRED', 'Hunide gösterilecek PLM kodlu model yok.', 'There are no models with a PLM code to show in the funnel.');
    if (codes.size > MAX_BL_MODELS) throw funnelError('PLM_FUNNEL_TOO_MANY_MODELS', 'Huni için çok fazla model seçildi.', 'Too many models were selected for the funnel.', { max: MAX_BL_MODELS });
    scope.plmCodes = [...codes].sort((a, b) => compareText(a, b));
    for (const [option] of FILTER_FIELDS) scope[option] = normalizeIdList(source[option], option);
    return scope;
  }

  return Object.freeze({
    MAX_BL_MODELS,
    MAX_FILTER_IDS,
    UNKNOWN_KEY,
    BREAKDOWNS,
    ROW_FIELDS,
    coreId,
    normalizeFunnelRow,
    stageOrderNumber,
    buildFunnel,
    modelsFor,
    filterOptions,
    validateFunnelScope,
  });
});
