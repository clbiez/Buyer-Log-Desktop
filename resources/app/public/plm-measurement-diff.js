/* Buyer Log — PLM ölçü tablosu fark modülü (saf, yeniden kullanılabilir).

   Girdi iki normalize ölçü tablosudur (server/lib/plm-measurement-normalize.js
   biçimi); ağ, DOM, saat ve dil bilmez. Aynı dosya tarayıcıda
   window.BLPlmMeasurementDiff, Node'da require() ile kullanılır: model ↔ kopya
   kaynağı, model ↔ blok kalıp ve plm-pano carry-over analizi aynı kuralı okur.

   Kabul edilen tablo biçimi (fazla alanlar yok sayılır):
     { baseSizeCode | baseSize, sizeCodes | sizes,
       poms: [{ code, name?, critical?, tolerance?: { minus, plus },
                values: { [beden]: { value, grade } | number } }] }

   diffMeasurementTables(reference, target, options) → fark = target − reference
     options.threshold        |fark| ≥ eşik vurgulanır (varsayılan 0.5; 0 → her değişim)
     options.toleranceSource  'reference' (varsayılan) | 'target': hangi tarafın
                              toleransı esas; o tarafta yoksa diğerine düşülür
     options.criticalFirst    true → kritik POM satırları öne (kararlı sıralama)
   → { threshold, toleranceSource,
       baseSize: { reference, target, changed, known },
       sizes: { order, common, added, removed },
       rows: [{ key, code, occurrence, status:'matched'|'added'|'removed', ambiguous,
                critical, reference, target, tolerance:{ minus, plus, from },
                cells: { [beden]: { reference, target, delta, status, overThreshold, overTolerance } },
                maxAbsDelta, overThresholdCount, overToleranceCount }],
       summary: { matched, added, removed, ambiguousRows, ambiguousCodes,
                  cellsCompared, changedCells, overThresholdCells, overToleranceCells,
                  rowsOverThreshold, rowsOverTolerance } }

   alignMany(tables, options) → çok tabloyu tek bedende yan yana dizer
     options.reference  referans tablo sırası (varsayılan 0)
     options.size       karşılaştırılan beden (varsayılan referansın baz bedeni)
     threshold / toleranceSource / criticalFirst: diffMeasurementTables ile aynı
   → { size, referenceIndex, threshold, toleranceSource,
       columns: [{ index, source, id, baseSizeCode, hasSize, reference }],
       rows: [{ key, code, occurrence, name, critical, ambiguous,
                present[], values[], deltas[], overThreshold[], overTolerance[] }] }

   Eşleme kuralları:
   - POM: trim edilmiş pomCode (büyük/küçük harf duyarlı) + aynı kod içindeki
     sıra. Tablo poms dizisi sequence sırasında gelmelidir (normalizer sıralar).
   - Bir kod iki tarafta da var ama tekrar sayısı farklıysa sırayla eşleme
     yanlış olabilir (ortaya eklenen baskı yeri sonrakileri kaydırır): o kodun
     bütün satırları ambiguous:true işaretlenir; fark yine hesaplanır.
   - Beden: productSizeCode. Baz bedenin değişmesi baseSize.changed ile bildirilir;
     hücreler yine aynı beden koduyla karşılaştırılır.
   - Fark yalnız ölçü değerinden (pomSizeValue) hesaplanır; grade adımı farka girmez.
   - Fark 0,01'e yuvarlanır (0,5 adımlı değerlerde kayan nokta gürültüsü yok).
   - Tolerans yönlüdür: artış artı, azalış eksi toleransla; eşitlik aşım değildir. */
(function attachPlmMeasurementDiff(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BLPlmMeasurementDiff = api;
})(typeof window !== 'undefined' ? window : null, function buildPlmMeasurementDiff() {
  'use strict';

  const DEFAULT_THRESHOLD = 0.5;
  const EPSILON = 1e-9;

  function finite(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
  function magnitude(value) { const number = finite(value); return number == null ? null : Math.abs(number); }
  function round2(value) { const rounded = Math.round(value * 100) / 100; return rounded === 0 ? 0 : rounded; }
  function text(value) { return String(value == null ? '' : value).trim(); }
  function isObject(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }

  function resolveOptions(options) {
    const opts = isObject(options) ? options : {};
    const threshold = Number(opts.threshold);
    return {
      threshold: opts.threshold != null && opts.threshold !== '' && Number.isFinite(threshold) && threshold >= 0 ? threshold : DEFAULT_THRESHOLD,
      toleranceSource: opts.toleranceSource === 'target' ? 'target' : 'reference',
      criticalFirst: opts.criticalFirst === true,
    };
  }
  function baseOf(table) { return isObject(table) ? text(table.baseSizeCode != null ? table.baseSizeCode : table.baseSize) : ''; }
  function sizesOf(table) {
    const list = isObject(table) ? (Array.isArray(table.sizeCodes) ? table.sizeCodes : Array.isArray(table.sizes) ? table.sizes : []) : [];
    const out = [];
    for (const item of list) { const code = text(item); if (code && !out.includes(code)) out.push(code); }
    return out;
  }
  function pomsOf(table) {
    return (isObject(table) && Array.isArray(table.poms) ? table.poms : []).filter(pom => isObject(pom) && text(pom.code));
  }
  function groupByCode(poms) {
    const groups = new Map();
    for (const pom of poms) {
      const code = text(pom.code);
      if (!groups.has(code)) groups.set(code, []);
      groups.get(code).push(pom);
    }
    return groups;
  }
  function withOccurrence(poms) {
    const counts = new Map();
    return poms.map(pom => {
      const code = text(pom.code);
      const occurrence = (counts.get(code) || 0) + 1;
      counts.set(code, occurrence);
      return { code, occurrence, pom };
    });
  }
  function valueOf(pom, size) {
    const cell = pom && isObject(pom.values) ? pom.values[size] : null;
    return isObject(cell) ? finite(cell.value) : finite(cell);
  }
  function toleranceOf(pom) {
    const tolerance = pom && isObject(pom.tolerance) ? pom.tolerance : {};
    return { minus: magnitude(tolerance.minus), plus: magnitude(tolerance.plus) };
  }
  function pickTolerance(referencePom, targetPom, source) {
    const primarySide = source === 'target' ? 'target' : 'reference';
    const secondarySide = primarySide === 'target' ? 'reference' : 'target';
    const primary = toleranceOf(primarySide === 'target' ? targetPom : referencePom);
    const secondary = toleranceOf(secondarySide === 'target' ? targetPom : referencePom);
    const minus = primary.minus != null ? primary.minus : secondary.minus;
    const plus = primary.plus != null ? primary.plus : secondary.plus;
    const sides = new Set();
    if (minus != null) sides.add(primary.minus != null ? primarySide : secondarySide);
    if (plus != null) sides.add(primary.plus != null ? primarySide : secondarySide);
    return { minus, plus, from: sides.size === 0 ? null : sides.size === 1 ? [...sides][0] : 'mixed' };
  }
  function compareCell(referenceValue, targetValue, tolerance, threshold) {
    const cell = { reference: referenceValue, target: targetValue, delta: null, status: 'empty', overThreshold: false, overTolerance: false };
    if (referenceValue == null && targetValue == null) return cell;
    if (referenceValue == null) { cell.status = 'missingReference'; return cell; }
    if (targetValue == null) { cell.status = 'missingTarget'; return cell; }
    const delta = round2(targetValue - referenceValue);
    cell.delta = delta;
    cell.status = delta === 0 ? 'same' : 'changed';
    const size = Math.abs(delta);
    cell.overThreshold = delta !== 0 && size + EPSILON >= threshold;
    const limit = delta > 0 ? tolerance.plus : delta < 0 ? tolerance.minus : null;
    cell.overTolerance = limit != null && size > limit + EPSILON;
    return cell;
  }
  /* Hedef sırasını korur; yalnız referansta olan bedenleri referanstaki
     öncüllerinin arkasına yerleştirir. */
  function mergeSizeOrder(referenceSizes, targetSizes) {
    const order = targetSizes.slice();
    referenceSizes.forEach((size, index) => {
      if (order.includes(size)) return;
      let anchor = -1;
      for (let i = index - 1; i >= 0; i -= 1) { anchor = order.indexOf(referenceSizes[i]); if (anchor >= 0) break; }
      order.splice(anchor + 1, 0, size);
    });
    return order;
  }
  function stableCriticalFirst(rows) {
    return rows.map((row, index) => ({ row, index }))
      .sort((a, b) => (Number(b.row.critical) - Number(a.row.critical)) || a.index - b.index)
      .map(entry => entry.row);
  }

  function diffMeasurementTables(reference, target, options) {
    const opts = resolveOptions(options);
    const referenceSizes = sizesOf(reference), targetSizes = sizesOf(target);
    const sizes = {
      order: mergeSizeOrder(referenceSizes, targetSizes),
      common: targetSizes.filter(size => referenceSizes.includes(size)),
      added: targetSizes.filter(size => !referenceSizes.includes(size)),
      removed: referenceSizes.filter(size => !targetSizes.includes(size)),
    };
    const referenceBase = baseOf(reference), targetBase = baseOf(target);
    const referenceGroups = groupByCode(pomsOf(reference));
    const targetGroups = groupByCode(pomsOf(target));
    const ambiguousCodes = [];
    for (const [code, list] of targetGroups) {
      const other = referenceGroups.get(code);
      if (other && other.length !== list.length) ambiguousCodes.push(code);
    }
    const ambiguous = new Set(ambiguousCodes);

    function buildRow(code, occurrence, referencePom, targetPom) {
      const status = referencePom && targetPom ? 'matched' : targetPom ? 'added' : 'removed';
      const tolerance = pickTolerance(referencePom, targetPom, opts.toleranceSource);
      const cells = {};
      let maxAbsDelta = null, overThresholdCount = 0, overToleranceCount = 0;
      for (const size of sizes.order) {
        const cell = compareCell(valueOf(referencePom, size), valueOf(targetPom, size), tolerance, opts.threshold);
        cells[size] = cell;
        if (cell.delta != null) maxAbsDelta = Math.max(maxAbsDelta == null ? 0 : maxAbsDelta, Math.abs(cell.delta));
        if (cell.overThreshold) overThresholdCount += 1;
        if (cell.overTolerance) overToleranceCount += 1;
      }
      return {
        key: `${code}#${occurrence}`,
        code,
        occurrence,
        status,
        ambiguous: ambiguous.has(code),
        critical: Boolean((referencePom && referencePom.critical === true) || (targetPom && targetPom.critical === true)),
        reference: referencePom || null,
        target: targetPom || null,
        tolerance,
        cells,
        maxAbsDelta,
        overThresholdCount,
        overToleranceCount,
      };
    }

    // Satır sırası hedefin POM sırasıdır (kodlar iç içe geçebilir); yalnız
    // referansta kalan POM'lar sonda, referans sırasıyla.
    let rows = [];
    for (const { code, occurrence, pom } of withOccurrence(pomsOf(target))) {
      const others = referenceGroups.get(code) || [];
      rows.push(buildRow(code, occurrence, others[occurrence - 1] || null, pom));
    }
    for (const { code, occurrence, pom } of withOccurrence(pomsOf(reference))) {
      const targets = targetGroups.get(code) || [];
      if (occurrence > targets.length) rows.push(buildRow(code, occurrence, pom, null));
    }
    if (opts.criticalFirst) rows = stableCriticalFirst(rows);

    const summary = {
      matched: 0, added: 0, removed: 0, ambiguousRows: 0, ambiguousCodes,
      cellsCompared: 0, changedCells: 0, overThresholdCells: 0, overToleranceCells: 0,
      rowsOverThreshold: 0, rowsOverTolerance: 0,
    };
    for (const row of rows) {
      summary[row.status] += 1;
      if (row.ambiguous) summary.ambiguousRows += 1;
      if (row.overThresholdCount) summary.rowsOverThreshold += 1;
      if (row.overToleranceCount) summary.rowsOverTolerance += 1;
      for (const size of sizes.order) {
        const cell = row.cells[size];
        if (cell.delta == null) continue;
        summary.cellsCompared += 1;
        if (cell.status === 'changed') summary.changedCells += 1;
        if (cell.overThreshold) summary.overThresholdCells += 1;
        if (cell.overTolerance) summary.overToleranceCells += 1;
      }
    }
    return {
      threshold: opts.threshold,
      toleranceSource: opts.toleranceSource,
      baseSize: {
        reference: referenceBase,
        target: targetBase,
        changed: Boolean(referenceBase && targetBase && referenceBase !== targetBase),
        known: Boolean(referenceBase && targetBase),
      },
      sizes,
      rows,
      summary,
    };
  }

  function alignMany(tables, options) {
    const opts = resolveOptions(options);
    const list = (Array.isArray(tables) ? tables : []).filter(isObject);
    const requested = isObject(options) ? Number(options.reference) : 0;
    const referenceIndex = Number.isInteger(requested) && requested >= 0 && requested < list.length ? requested : 0;
    const empty = { size: '', referenceIndex, threshold: opts.threshold, toleranceSource: opts.toleranceSource, columns: [], rows: [] };
    if (!list.length) return empty;
    const reference = list[referenceIndex];
    const size = (isObject(options) && text(options.size)) || baseOf(reference) || sizesOf(reference)[0] || '';
    const count = list.length;
    const rows = new Map();
    const rowFor = (code, occurrence, pom) => {
      const key = `${code}#${occurrence}`;
      let row = rows.get(key);
      if (!row) {
        row = {
          key, code, occurrence, name: '', critical: false, ambiguous: false,
          present: new Array(count).fill(false), values: new Array(count).fill(null),
          deltas: new Array(count).fill(null), overThreshold: new Array(count).fill(false), overTolerance: new Array(count).fill(false),
        };
        rows.set(key, row);
      }
      if (pom) {
        if (!row.name && text(pom.name)) row.name = text(pom.name);
        if (pom.critical === true) row.critical = true;
      }
      return row;
    };
    for (const { code, occurrence, pom } of withOccurrence(pomsOf(reference))) {
      const row = rowFor(code, occurrence, pom);
      row.present[referenceIndex] = true;
      row.values[referenceIndex] = valueOf(pom, size);
    }
    list.forEach((table, column) => {
      if (column === referenceIndex) return;
      const diff = diffMeasurementTables(reference, table, opts);
      for (const entry of diff.rows) {
        if (entry.status === 'removed') { if (entry.ambiguous) rowFor(entry.code, entry.occurrence, null).ambiguous = true; continue; }
        const row = rowFor(entry.code, entry.occurrence, entry.target);
        if (entry.ambiguous) row.ambiguous = true;
        const cell = entry.cells[size];
        row.present[column] = true;
        row.values[column] = cell ? cell.target : valueOf(entry.target, size);
        if (cell) {
          row.deltas[column] = cell.delta;
          row.overThreshold[column] = cell.overThreshold;
          row.overTolerance[column] = cell.overTolerance;
        }
      }
    });
    let ordered = [...rows.values()];
    if (opts.criticalFirst) ordered = stableCriticalFirst(ordered);
    return {
      size,
      referenceIndex,
      threshold: opts.threshold,
      toleranceSource: opts.toleranceSource,
      columns: list.map((table, index) => ({
        index,
        source: text(table.source),
        id: text(table.id),
        baseSizeCode: baseOf(table),
        hasSize: Boolean(size) && sizesOf(table).includes(size),
        reference: index === referenceIndex,
      })),
      rows: ordered,
    };
  }

  return Object.freeze({ DEFAULT_THRESHOLD, diffMeasurementTables, alignMany });
});
