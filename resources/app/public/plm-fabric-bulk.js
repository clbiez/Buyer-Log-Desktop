/* ===================================================================
   PLM — KUMAŞ ORTAKLIĞI / TOPLU ALIM FIRSATLARI (saf motor)

   Buyer Log'daki modelleri PLM BOM kumaş satırlarının materialId'sine göre
   gruplar: aynı kumaşı kullanan modeller, sezonları ve BL'deki adetleri.
   Ayrıca PLM "kumaşın kullanıldığı modeller" cevabının görünüm modelini
   (whereUsedView) üretir.

   Kurallar:
   - Kumaş satırı tanıma ve materialId kanonik biçimi tek yerden gelir
     (public/plm-fabric-summary.js).
   - Adetler TOPLANMAZ: Koleksiyon adedi (plan) ve Siparişler adedi (onaylı)
     ayrı alanlardır; ikisi aynı modelin aynı adedini farklı aşamada
     sayabildiği için toplamı çift sayım olur.
   - Okunamayan adet 0 sayılmaz: bilinmeyen satır sayısı ayrıca verilir;
     hiç bilinen adet yoksa toplam null'dır.
   - BOM'u olmayan model gruba katılmaz ama sayısı ayrıca raporlanır;
     böylece eksik kapsam "ortak kumaş yok" gibi görünmez.

   Girdi zaten kanonik alanlara eşlenmiş düz kayıtlardır (eşleme arayüz
   bağlantısında canonical-fields üzerinden yapılır):
     collection: [{ plmId, season, quantity, label }]
     orders:     [{ plmId, season, quantity }]
     boms:       { [plmId]: bomRows[] } | Map | (plmId) => bomRows[]

   Bu dosya DOM'a dokunmaz.
   =================================================================== */
(function (root, factory) {
  'use strict';
  var summary = typeof module === 'object' && module.exports
    ? require('./plm-fabric-summary.js')
    : root && root.BLPlmFabricSummary;
  var api = factory(summary);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BLPlmFabricBulk = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function (summary) {
  'use strict';

  function clean(value) { return String(value == null ? '' : value).replace(/\s+/g, ' ').trim(); }
  function seasonKey(value) { return clean(value).toLocaleUpperCase('tr-TR'); }

  /* PLM ID: kanonik pozitif tam sayı metni ("_123", "123.0", "000123" → "123"). */
  function plmIdOf(value) {
    var id = summary.canonicalId(value);
    return /^\d+$/.test(id) ? id : '';
  }

  /* Adet: tam sayı. "1.200" / "1,200" binlik ayraçlı; "12,0" ondalık.
     Okunamayan, negatif ya da boş değer null (bilinmiyor) döner. */
  function quantityOf(value) {
    if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
    var text = clean(value).replace(/\s+/g, '');
    if (!text) return null;
    if (/^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
    else if (/^\d{1,3}(,\d{3})+$/.test(text)) text = text.replace(/,/g, '');
    else text = text.replace(',', '.');
    if (!/^\d+(\.\d+)?$/.test(text)) return null;
    var number = Number(text);
    return Number.isFinite(number) && number >= 0 ? number : null;
  }

  function bomLookup(boms) {
    if (typeof boms === 'function') return boms;
    if (boms && typeof boms.get === 'function') return function (id) { return boms.get(id); };
    return function (id) { return boms && Object.prototype.hasOwnProperty.call(boms, id) ? boms[id] : undefined; };
  }

  function emptyQty() { return { total: null, rows: 0, unknownRows: 0 }; }
  function addQty(target, value) {
    target.rows += 1;
    if (value == null) { target.unknownRows += 1; return; }
    target.total = (target.total || 0) + value;
  }
  function mergeQty(target, source) {
    target.rows += source.rows;
    target.unknownRows += source.unknownRows;
    if (source.total != null) target.total = (target.total || 0) + source.total;
  }

  /* Koleksiyon + Siparişler kayıtlarını PLM ID başına tek modele indirger. */
  function collectModels(collection, orders) {
    var models = new Map();
    function model(id) {
      if (!models.has(id)) models.set(id, { plmId: id, label: '', seasons: new Map(), collectionQty: emptyQty(), ordersQty: emptyQty() });
      return models.get(id);
    }
    function addSeason(target, value) {
      var key = seasonKey(value);
      if (key && !target.seasons.has(key)) target.seasons.set(key, clean(value));
    }
    (Array.isArray(collection) ? collection : []).forEach(function (row) {
      var id = plmIdOf(row && row.plmId);
      if (!id) return;
      var target = model(id);
      if (!target.label && clean(row.label)) target.label = clean(row.label);
      addSeason(target, row.season);
      addQty(target.collectionQty, quantityOf(row.quantity));
    });
    (Array.isArray(orders) ? orders : []).forEach(function (row) {
      var id = plmIdOf(row && row.plmId);
      if (!id) return;
      var target = model(id);
      addSeason(target, row.season);
      addQty(target.ordersQty, quantityOf(row.quantity));
    });
    return models;
  }

  function seasonMatches(model, filter) {
    if (!filter.size) return true;
    for (var key of model.seasons.keys()) if (filter.has(key)) return true;
    return false;
  }

  /* Gruplar: materialId başına modeller. options:
       season / seasons → yalnız bu sezon(lar)daki modeller
       minModels (varsayılan 2) → fırsat sayılması için en az model */
  function group(input, options) {
    var source = input || {};
    var opts = options || {};
    var seasonList = [].concat(opts.seasons || [], opts.season || []).map(seasonKey).filter(Boolean);
    var filter = new Set(seasonList);
    var minModels = Number.isFinite(Number(opts.minModels)) && Number(opts.minModels) >= 1 ? Math.floor(Number(opts.minModels)) : 2;
    var bomOf = bomLookup(source.boms);
    var models = collectModels(source.collection, source.orders);
    var groups = new Map();
    var stats = { models: 0, modelsWithoutBom: 0, modelsWithoutFabric: 0 };

    models.forEach(function (model) {
      if (!seasonMatches(model, filter)) return;
      stats.models += 1;
      var rows = bomOf(model.plmId);
      if (!Array.isArray(rows)) { stats.modelsWithoutBom += 1; return; }
      var fabrics = summary.summarize(rows).items.filter(function (item) { return item.materialId; });
      if (!fabrics.length) { stats.modelsWithoutFabric += 1; return; }
      fabrics.forEach(function (item) {
        if (!groups.has(item.materialId)) {
          groups.set(item.materialId, {
            materialId: item.materialId,
            code: item.code,
            name: item.name,
            category: item.category,
            gsm: item.gsm,
            composition: item.composition,
            models: [],
          });
        }
        var target = groups.get(item.materialId);
        if (target.gsm == null && item.gsm != null) target.gsm = item.gsm;
        if (!target.composition && item.composition) target.composition = item.composition;
        if (!target.category && item.category) target.category = item.category;
        target.models.push({
          plmId: model.plmId,
          label: model.label,
          role: item.role,
          usages: item.usages.slice(),
          seasons: Array.from(model.seasons.values()),
          collectionQty: model.collectionQty,
          ordersQty: model.ordersQty,
        });
      });
    });

    var list = Array.from(groups.values()).map(function (entry) {
      var collectionQty = emptyQty(), ordersQty = emptyQty(), seasons = new Map();
      entry.models.sort(function (a, b) { return a.plmId.localeCompare(b.plmId, 'en', { numeric: true }); });
      entry.models.forEach(function (model) {
        mergeQty(collectionQty, model.collectionQty);
        mergeQty(ordersQty, model.ordersQty);
        model.seasons.forEach(function (season) {
          var key = seasonKey(season);
          // Sezon filtresinde kırılım yalnız seçili sezonları gösterir.
          if (filter.size && !filter.has(key)) return;
          if (!seasons.has(key)) seasons.set(key, { season: season, modelCount: 0, collectionQty: emptyQty(), ordersQty: emptyQty() });
          var bucket = seasons.get(key);
          bucket.modelCount += 1;
          // Çok sezonlu modelin adedi sezona bölünemez; sezon kırılımında
          // yalnız tek sezonlu modellerin adedi yazılır.
          if (model.seasons.length === 1) {
            mergeQty(bucket.collectionQty, model.collectionQty);
            mergeQty(bucket.ordersQty, model.ordersQty);
          }
        });
      });
      entry.modelCount = entry.models.length;
      entry.collectionQty = collectionQty;
      entry.ordersQty = ordersQty;
      entry.seasons = Array.from(seasons.values()).sort(function (a, b) { return a.season.localeCompare(b.season, 'tr'); });
      entry.opportunity = entry.modelCount >= minModels;
      return entry;
    }).sort(function (a, b) {
      return b.modelCount - a.modelCount
        || (b.collectionQty.total || 0) - (a.collectionQty.total || 0)
        || a.materialId.localeCompare(b.materialId, 'en', { numeric: true });
    });

    return {
      groups: list,
      opportunities: list.filter(function (entry) { return entry.opportunity; }),
      stats: stats,
      seasons: seasonList,
      minModels: minModels,
    };
  }

  /* Filtre seçenekleri için modellerdeki sezonlar (benzersiz, sıralı). */
  function seasonsOf(input) {
    var source = input || {};
    var seen = new Map();
    collectModels(source.collection, source.orders).forEach(function (model) {
      model.seasons.forEach(function (value, key) { if (!seen.has(key)) seen.set(key, value); });
    });
    return Array.from(seen.values()).sort(function (a, b) { return a.localeCompare(b, 'tr'); });
  }

  /* "Bu kumaşı kullanan diğer modeller": PLM fabricWhereUsed cevabının
     (docs/plm/README.md, WhereUsed) görünüm modeli.
     - Açık modelin kendisi listeden çıkarılır (styleId ya da PLM kodu).
     - BL'de olan modeller işaretlenir (PLM kodu = BL PLM ID).
     - Sezon filtresi istemcide, alınan sayfa üzerinde uygulanır; PLM toplamı
       alınan satırlardan büyükse sonuç `partial` işaretlenir.
     - quantity alanının anlamı doğrulanmadı: arayüzde "PLM adedi" diye
       etiketlenir; BL adetleriyle toplanmaz. */
  function whereUsedView(response, options) {
    var source = response || {};
    var opts = options || {};
    var currentStyleId = summary.canonicalId(opts.currentStyleId);
    var currentPlm = plmIdOf(opts.currentPlmCode);
    var inBl = new Set([].concat(opts.blPlmIds instanceof Set ? Array.from(opts.blPlmIds) : opts.blPlmIds || []).map(plmIdOf).filter(Boolean));
    var filter = new Set([].concat(opts.seasons || [], opts.season || []).map(seasonKey).filter(Boolean));
    var all = (Array.isArray(source.rows) ? source.rows : []).filter(function (row) { return row && typeof row === 'object'; });
    var seasons = new Map(), rows = [], excludedCurrent = 0;
    all.forEach(function (row) {
      var styleId = summary.canonicalId(row.styleId);
      var plm = plmIdOf(row.plmCode);
      if ((currentStyleId && styleId === currentStyleId) || (currentPlm && plm === currentPlm)) { excludedCurrent += 1; return; }
      var key = seasonKey(row.seasonName);
      if (key && !seasons.has(key)) seasons.set(key, clean(row.seasonName));
      if (filter.size && !filter.has(key)) return;
      var quantity = typeof row.quantity === 'number' ? (Number.isFinite(row.quantity) ? row.quantity : null) : quantityOf(row.quantity);
      rows.push({
        styleId: styleId,
        plmCode: clean(row.plmCode),
        styleName: clean(row.styleName),
        seasonName: clean(row.seasonName),
        workflowStatusName: clean(row.workflowStatusName),
        buyerGroupName: clean(row.buyerGroupName),
        plmQuantity: quantity,
        inBl: Boolean(plm && inBl.has(plm)),
      });
    });
    var known = rows.filter(function (row) { return row.plmQuantity != null; });
    var totalStyleCount = Number(source.totalStyleCount);
    return {
      rows: rows,
      seasons: Array.from(seasons.values()).sort(function (a, b) { return a.localeCompare(b, 'tr'); }),
      plmQuantity: known.length ? known.reduce(function (sum, row) { return sum + row.plmQuantity; }, 0) : null,
      unknownQuantityRows: rows.length - known.length,
      inBlCount: rows.filter(function (row) { return row.inBl; }).length,
      excludedCurrent: excludedCurrent,
      totalStyleCount: Number.isFinite(totalStyleCount) ? totalStyleCount : null,
      partial: Number.isFinite(totalStyleCount) && totalStyleCount > all.length,
    };
  }

  return Object.freeze({
    plmIdOf: plmIdOf,
    quantityOf: quantityOf,
    group: group,
    seasonsOf: seasonsOf,
    whereUsedView: whereUsedView,
  });
}));
