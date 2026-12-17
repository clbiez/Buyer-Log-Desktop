/* ===================================================================
   PLM — STANDART KUMAŞ ÖZETİ (saf motor)

   Bir modelin PLM BOM'undaki kumaş (Material/Fabric) satırlarından tek
   satırlık, kopyalanabilir TR/EN özet üretir:
     "Ana: Three Thread 260 gsm 65% Pamuk 35% Polyester (GÖVDE) · Ribana: …"

   Kurallar:
   - Değer UYDURULMAZ. Gramaj BOM satırının `weight` alanından, yoksa
     `prefix` / kumaş adındaki birimli gramajdan okunur; hiçbiri yoksa boş
     kalır (0 gsm yazılmaz). Karışım `compositionTypeNames` dizisinden
     (["65,00% Cotton", "35,00% Polyester"]), yoksa aynı metinlerden okunur.
   - Karışım biçimi ve TR/EN terimleri Koleksiyon kumaş kartlarıyla aynı
     kuraldan gelir (public/fabric-cards-engine.js); ikinci sözlük yok.
   - Kullanım yeri (`description`) PLM verisidir; dile göre çevrilmez.
   - Aynı materialId birden çok satırda geçerse (ör. yaka ve kol ucu ayrı
     satır) tek kalemde birleşir, kullanım yerleri " + " ile eklenir.
   - Bu modül kumaş satırı tanıma ve materialId kanonik biçimi için tek
     yerdir; toplu alım gruplaması (plm-fabric-bulk.js) ve PLM pano
     carry-over analizi bunu kullanır.

   Girdi satırı, CoreNectum GetStyleBomInformation styleBomComponents[]
   alanlarını taşıyan düz nesnedir: componentType ("Material" = kumaş;
   "Trim" ve "Embellishment" değil), componentId (= materialId),
   componentCode, componentName, prefix, categoryName, categoryGroupName,
   labelPlacementName, isMain, weight, description, compositionTypeNames.
   mainCategoryName kumaşın türüdür (ör. "Knit"), kumaş işareti değildir.
   Ham PLM cevabı saklanmaz.

   Bu dosya DOM'a dokunmaz.
   =================================================================== */
(function (root, factory) {
  'use strict';
  var cards = typeof module === 'object' && module.exports
    ? require('./fabric-cards-engine.js')
    : root && root.BLFabricCards;
  var api = factory(cards);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BLPlmFabricSummary = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function (cards) {
  'use strict';

  var SEPARATOR = ' · ';
  var ROLE_LABELS = Object.freeze({
    main: Object.freeze({ tr: 'Ana', en: 'Main' }),
    rib: Object.freeze({ tr: 'Ribana', en: 'Rib' }),
    jersey: Object.freeze({ tr: 'Süprem', en: 'Single Jersey' }),
    interlock: Object.freeze({ tr: 'Interlok', en: 'Interlock' }),
    fabric: Object.freeze({ tr: 'Kumaş', en: 'Fabric' }),
  });
  // BOM'da kumaş satırının bileşen tipi (canlı PLM cevabında doğrulandı, 2026-12-17).
  var MATERIAL_TYPE = 'MATERIAL';

  var TR_FOLD = { 'ı': 'I', 'İ': 'I', 'ş': 'S', 'Ş': 'S', 'ğ': 'G', 'Ğ': 'G', 'ü': 'U', 'Ü': 'U', 'ö': 'O', 'Ö': 'O', 'ç': 'C', 'Ç': 'C' };
  function clean(value) { return String(value == null ? '' : value).replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function fold(value) {
    return clean(value).replace(/[ıİşŞğĞüÜöÖçÇ]/g, function (ch) { return TR_FOLD[ch]; })
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  }
  function lang(value) { return value === 'en' ? 'en' : 'tr'; }

  /* CoreNectum kimlikleri "_123", "123.0", "000123" gibi gelebilir. */
  function canonicalId(value) {
    var text = clean(value).replace(/^_+/, '');
    if (/^\d+\.0+$/.test(text)) text = text.slice(0, text.indexOf('.'));
    if (/^\d+$/.test(text)) {
      text = text.replace(/^0+(?=\d)/, '');
      return Number(text) > 0 ? text : '';
    }
    return text.slice(0, 80);
  }
  function materialIdOf(row) {
    if (!row || typeof row !== 'object') return '';
    return canonicalId(row.materialId != null && clean(row.materialId) ? row.materialId : row.componentId);
  }

  function isMaterialRow(row) {
    return Boolean(row && typeof row === 'object' && fold(row.componentType) === MATERIAL_TYPE);
  }

  function typeOf(row) {
    var text = fold([row.categoryName, row.categoryGroupName].join(' '));
    if (/(^|[^A-Z])(RIB|RIBANA|KASKORSE)([^A-Z]|$)/.test(text)) return 'rib'; // i18n-ignore — PLM kategori adları
    if (/(^|[^A-Z])(SUPREM|SINGLE JERSEY|JERSEY)([^A-Z]|$)/.test(text)) return 'jersey'; // i18n-ignore — PLM kategori adları
    if (/(^|[^A-Z])(INTERLOCK|INTERLOK)([^A-Z]|$)/.test(text)) return 'interlock'; // i18n-ignore — PLM kategori adları
    return '';
  }
  function isMain(row) {
    if (row.isMain === true || row.isMain === 1 || clean(row.isMain).toLowerCase() === 'true') return true;
    return /(^|[^A-Z])(MAIN FABRIC|ANA KUMAS)([^A-Z]|$)/.test(fold(row.labelPlacementName)); // i18n-ignore — PLM yerleşim adları
  }
  // "2.Fabric", "3. Fabric", "2.Kumaş" → 2, 3
  function placementNumber(row) {
    var match = /^(\d{1,2})\s*\.?\s*(FABRIC|KUMAS)/.exec(fold(row.labelPlacementName)); // i18n-ignore — PLM yerleşim adları
    return match ? Number(match[1]) : null;
  }

  function formatGsm(value, language) {
    if (!(value > 0)) return '';
    var text = Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '');
    return (language === 'tr' ? text.replace('.', ',') : text) + ' gsm';
  }
  function gsmOf(row, parsed) {
    var weight = Number(typeof row.weight === 'string' ? row.weight.replace(',', '.') : row.weight);
    if (Number.isFinite(weight) && weight > 0) return { value: Math.round(weight * 10) / 10, source: 'bom' };
    var fromText = parsed && /^(\d+(?:\.\d+)?) gsm$/.exec(parsed.weight);
    if (fromText && Number(fromText[1]) > 0) return { value: Number(fromText[1]), source: 'name' };
    return { value: null, source: '' };
  }
  /* "65,00% Cotton" / "%65 Cotton" / "65 % Cotton" → "65% Cotton".
     Yüzde sayısının gereksiz ondalık sıfırları atılır (32,50 → 32.5). */
  function percentPart(value) {
    var text = clean(value);
    var match = /^(?:%\s*(\d{1,3}(?:[.,]\d+)?)|(\d{1,3}(?:[.,]\d+)?)\s*%)\s*(.+)$/.exec(text);
    if (!match) return '';
    var number = Number(String(match[1] || match[2]).replace(',', '.'));
    if (!Number.isFinite(number) || number <= 0 || number > 100) return '';
    return String(Math.round(number * 100) / 100) + '% ' + clean(match[3]);
  }
  function compositionOf(row, parsed) {
    var list = Array.isArray(row.compositionTypeNames) ? row.compositionTypeNames.map(percentPart).filter(Boolean) : [];
    if (list.length) {
      var joined = list.join(' ');
      return { value: cards ? cards.normalizeComposition(joined) : joined, source: 'bom' };
    }
    var fromText = clean(parsed && parsed.composition);
    return fromText ? { value: fromText, source: 'name' } : { value: '', source: '' };
  }

  /* Tek kumaş satırını özet kalemine çevirir; kumaş satırı değilse null. */
  function normalizeRow(row, index) {
    if (!isMaterialRow(row)) return null;
    var name = clean(row.componentName);
    // prefix iplik/gramaj metnini taşır; yedek ayrıştırma ikisini birlikte okur.
    var text = [clean(row.prefix), name].filter(Boolean).join(', ');
    var parsed = cards && text ? cards.ruleCard(text).details : null;
    var gsm = gsmOf(row, parsed);
    var composition = compositionOf(row, parsed);
    return {
      materialId: materialIdOf(row),
      code: clean(row.componentCode),
      name: name,
      category: clean(row.categoryName) || clean(row.categoryGroupName),
      isMain: isMain(row),
      type: typeOf(row),
      placement: clean(row.labelPlacementName),
      placementNumber: placementNumber(row),
      gsm: gsm.value,
      gsmSource: gsm.source,
      composition: composition.value,
      compositionSource: composition.source,
      usages: clean(row.description) ? [clean(row.description)] : [],
      index: Number.isFinite(index) ? index : 0,
    };
  }

  function mergeInto(target, item) {
    item.usages.forEach(function (usage) { if (target.usages.indexOf(usage) < 0) target.usages.push(usage); });
    target.isMain = target.isMain || item.isMain;
    if (target.gsm == null && item.gsm != null) { target.gsm = item.gsm; target.gsmSource = item.gsmSource; }
    if (!target.composition && item.composition) { target.composition = item.composition; target.compositionSource = item.compositionSource; }
    if (target.placementNumber == null && item.placementNumber != null) { target.placementNumber = item.placementNumber; target.placement = item.placement; }
    if (!target.type && item.type) target.type = item.type;
  }

  function rank(item) { return item.isMain ? 0 : item.placementNumber != null ? 1 : 2; }

  /* BOM satırları → sıralı kumaş kalemleri.
     Sıra: ana kumaş, sonra "2.Fabric", "3.Fabric"…, sonra kalanlar BOM sırasıyla. */
  function summarize(rows) {
    var list = Array.isArray(rows) ? rows : [];
    var byKey = Object.create(null), items = [];
    list.forEach(function (row, index) {
      var item = normalizeRow(row, index);
      if (!item) return;
      var key = item.materialId ? 'id:' + item.materialId : 'tx:' + fold([item.code, item.name, item.category].join('|'));
      if (byKey[key]) mergeInto(byKey[key], item);
      else { byKey[key] = item; items.push(item); }
    });
    items.sort(function (a, b) {
      return rank(a) - rank(b)
        || (a.placementNumber || 0) - (b.placementNumber || 0)
        || a.index - b.index;
    });
    var seen = Object.create(null);
    items.forEach(function (item) {
      item.role = item.isMain ? 'main' : item.type || (item.placementNumber != null ? 'fabric-' + item.placementNumber : 'fabric');
      seen[item.role] = (seen[item.role] || 0) + 1;
      item.roleIndex = seen[item.role];
    });
    return {
      items: items,
      missingWeight: items.filter(function (item) { return item.gsm == null; }).length,
      missingComposition: items.filter(function (item) { return !item.composition; }).length,
    };
  }

  function roleLabel(item, language) {
    var l = lang(language), role = item && item.role || 'fabric';
    var number = /^fabric-(\d+)$/.exec(role);
    var base = number
      ? (l === 'en' ? 'Fabric ' + number[1] : number[1] + '. Kumaş')
      : (ROLE_LABELS[role] || ROLE_LABELS.fabric)[l];
    return item && item.roleIndex > 1 ? base + ' ' + item.roleIndex : base;
  }

  /* Kumaş kartlarıyla aynı terim kuralı: TR'de kumaş tipi PLM'de yazıldığı
     gibi kalır, EN'de Türkçe terimler çevrilir; lif adları iki dilde çevrilir. */
  function translate(value, language) {
    if (!value) return '';
    return cards ? cards.translateTerms(value, lang(language)) : value;
  }

  function formatItem(item, language) {
    var l = lang(language);
    var body = [
      translate(item.category || item.name, l) || '—',
      formatGsm(item.gsm, l),
      translate(item.composition, l),
      item.usages.length ? '(' + item.usages.join(' + ') + ')' : '',
    ].filter(Boolean).join(' ');
    return roleLabel(item, l) + ': ' + body;
  }

  /* Tek satırlık kopyalanabilir özet. Girdi BOM satırları ya da summarize() sonucu. */
  function format(input, language) {
    var summary = Array.isArray(input) ? summarize(input) : input;
    var items = summary && Array.isArray(summary.items) ? summary.items : [];
    return items.map(function (item) { return formatItem(item, language); }).join(SEPARATOR);
  }

  /* Dilden bağımsız kumaş seti imzası (carry-over karşılaştırması için).
     materialId varsa kimlik + gramaj, yoksa kategori + gramaj + karışım. */
  function signature(input) {
    var summary = Array.isArray(input) ? summarize(input) : input;
    var items = summary && Array.isArray(summary.items) ? summary.items : [];
    return items.map(function (item) {
      var gsm = item.gsm == null ? '' : String(item.gsm);
      return item.materialId ? item.materialId + '@' + gsm : fold(item.category) + '@' + gsm + '@' + fold(item.composition);
    }).sort().join('|');
  }

  return Object.freeze({
    ROLE_LABELS: ROLE_LABELS,
    canonicalId: canonicalId,
    materialIdOf: materialIdOf,
    isMaterialRow: isMaterialRow,
    isMain: isMain,
    normalizeRow: normalizeRow,
    summarize: summarize,
    roleLabel: roleLabel,
    formatItem: formatItem,
    format: format,
    signature: signature,
  });
}));
