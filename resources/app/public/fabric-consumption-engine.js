(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BLFabricConsumptionEngine = factory();
})(globalThis, function () {
  'use strict';

  /* Örme kumaş sarfiyat TAHMİNİ (pastal yokken): PLM ölçü tablosundan parça
     alanı → LCW "Örme Birim Gramaj Hesap Formu" (BOY × EN × GRAMAJ × FİRE /
     ASORTİ) eşdeğeri.

     Model v2.2 + alt düzeltmesi. 20 modelin 24 pastal satırıyla (çocuk örme,
     5y–16y) sınandı: ortalama mutlak hata %4,6 (altlarda %3,5, üstlerde %5,6);
     son kör testte %3,8. Dokuma ve yetişkin beden SINANMADI.

     Sabitler formdan ve kör testlerden gelir; değiştirmek kalibrasyonu bozar:
       verim 0,87 (desen eşleştirmede 0,74), kenar 5 cm, pastal başı 10 cm,
       altlarda ana kumaş ×0,925.
     Ölçü değerleri cm; alanlar cm² hesaplanır, m²'ye çevrilir. Eksik ölçü
     sıfır sayılmaz: hesap durur ve hangi ölçünün eksik olduğu döner. */
  const CONSTANTS = Object.freeze({
    efficiency: 0.87,
    patternEfficiency: 0.74,
    selvageM: 0.05,
    markerEndsM: 0.10,
    bottomFactor: 0.925,
    defaultFire: 1.03,
    band: Object.freeze({ top: 0.10, bottom: 0.06, weak: 0.15 }),
  });
  const SLEEVE_LENGTH = Object.freeze(['S65', 'S53', 'S09', 'S82', 'S100']); // uzun kol öncelikli
  const SLEEVE_BICEP = Object.freeze(['S87', 'S11']);
  const SLEEVE_HEM = Object.freeze(['S22', 'S16', 'S15', 'S19']);
  /* Kol boyu olduğu bilinen ama hesabı sınanmamış ölçüler: kol sıfır sayılıp
     "kolsuz" sonuç verilmez, hesap durur. S95 reglan kısa kol (yakadan); tek
     kör örnekte kolsuz sayılınca −%21,6 saptı (2026-12-18). Adı kol boyu olan
     tanınmayan kod da aynı kuralla durur. */
  const UNSUPPORTED_SLEEVE_LENGTH = Object.freeze(['S95']);
  const SLEEVE_LENGTH_NAME = /^(SLEEVE|ARM) LENGTH\b/i; // i18n-ignore: PLM ölçü adı
  // Eski PLM beden adı "9/10 YAS" (yaş). Ay bedenleri ("6/9 AY") dokunulmaz.
  const AGE_SUFFIXES = Object.freeze(['YAS', 'YAŞ']); // i18n-ignore: PLM beden adı
  // Bu oturumun pastal verisinde en sık beden aralığı 9y-10y … 14y-15y. Yalnız
  // baz bedenle hesap ~%15 eksik çıkar; varsayılan asla tek beden değildir.
  const DEFAULT_AGE_RANGE = Object.freeze([9, 14]);
  const MAX_BLOCK_FILL_ROUNDS = 200;

  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const toNumber = value => {
    if (finite(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return null;
    const number = Number(value.trim().replace(',', '.'));
    return Number.isFinite(number) ? number : null;
  };
  const cleanCode = value => String(value == null ? '' : value).trim();

  /* "9", "9-10", "9/10", "9y-10y", "9/10 YAS" → "9y-10y". Tanınmayan etiket olduğu gibi döner. */
  function normalizeSizeCode(label) {
    const raw = String(label == null ? '' : label).trim();
    // Her hücre etiketi buradan geçer: önce son harf (s/S/ş/Ş), yalnız o zaman son üç harf.
    const last = raw.charCodeAt(raw.length - 1);
    const aged = (last === 115 || last === 83 || last === 351 || last === 350)
      && raw.length >= 3 && AGE_SUFFIXES.includes(raw.slice(-3).toUpperCase());
    const text = aged ? raw.slice(0, -3).trim() : raw;
    const match = /^(\d{1,2})\s*y?\s*(?:[-/]\s*(\d{1,2})\s*y?)?$/i.exec(text);
    if (!match) return raw;
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from + 1;
    // 'y' ya da "YAS" yazılmamış 16 üstü sayı çocuk yaşı değil (ör. 28/34 yetişkin bedeni).
    if (!aged && !/y/i.test(text) && from > 16) return raw;
    return to === from + 1 ? `${from}y-${to}y` : raw;
  }
  function sizeAge(code) {
    const match = /^(\d{1,2})y-(\d{1,2})y$/.exec(String(code || ''));
    return match && Number(match[2]) === Number(match[1]) + 1 ? Number(match[1]) : null;
  }

  /* Ölçü tablosunun tek iç biçimi: { plmCode, baseSize, sizes[], poms[{ key,
     code, name, values{ beden: sayı|null } }] }. Aynı POM kodu birden çok kez
     gelebilir (baskı yerleşimleri); ilk satır kullanılır, kod `duplicates`ta
     raporlanır ve hesapta kullanıldıysa uyarı olur. */
  function indexChart(chart) {
    const map = new Map();
    const duplicates = new Set();
    for (const pom of (chart && Array.isArray(chart.poms) ? chart.poms : [])) {
      const code = cleanCode(pom && pom.code);
      if (!code) continue;
      if (map.has(code)) { duplicates.add(code); continue; }
      map.set(code, pom.values && typeof pom.values === 'object' ? pom.values : {});
    }
    return { map, duplicates };
  }

  /* PLM "Measurement Information" Excel dışa aktarımı (yedek yol). rows: satır
     dizileri (ilk sayfa). Başlık satırı "Sequence" ile başlar; beden sütunları
     "Tol -" sütunundan sonra gelir. */
  function chartFromSheetRows(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const info = {};
    let headerAt = -1;
    for (let i = 0; i < list.length; i++) {
      const row = Array.isArray(list[i]) ? list[i] : [];
      const first = cleanCode(row[0]);
      if (first === 'Sequence') { headerAt = i; break; } // i18n-ignore: PLM Excel başlığı
      if (first) info[first] = cleanCode(row[1]);
    }
    if (headerAt < 0) return { ok: false, error: 'noMeasurementHeader' };
    const header = list[headerAt].map(cleanCode);
    const codeAt = header.indexOf('POM Code'); // i18n-ignore: PLM Excel başlığı
    const nameAt = header.indexOf('POM Name'); // i18n-ignore: PLM Excel başlığı
    const tolAt = header.indexOf('Tol -'); // i18n-ignore: PLM Excel başlığı
    if (codeAt < 0) return { ok: false, error: 'noPomCodeColumn' };
    const sizeColumns = [];
    header.forEach((label, index) => {
      if (index <= Math.max(codeAt, tolAt) || !label) return;
      sizeColumns.push({ index, size: normalizeSizeCode(label) });
    });
    if (!sizeColumns.length) return { ok: false, error: 'noSizeColumns' };
    const poms = [];
    for (const row of list.slice(headerAt + 1)) {
      if (!Array.isArray(row)) continue;
      const code = cleanCode(row[codeAt]);
      if (!code) continue;
      const values = {};
      for (const column of sizeColumns) values[column.size] = toNumber(row[column.index]);
      poms.push({ key: `${code}#${poms.length}`, code, name: nameAt >= 0 ? cleanCode(row[nameAt]) : '', values });
    }
    return {
      ok: true,
      chart: {
        plmCode: info['PLM Code'] || '', // i18n-ignore: PLM Excel başlığı
        styleName: info['Style Name'] || '', // i18n-ignore: PLM Excel başlığı
        baseSize: normalizeSizeCode(info['Base Size'] || ''), // i18n-ignore: PLM Excel başlığı
        sizes: sizeColumns.map(column => column.size),
        poms,
      },
    };
  }

  /* Desteklenen kol boyu yokken tablodaki kol boyu ölçüleri (kod ya da ad). */
  function unsupportedSleeveCodes(chart) {
    const codes = [];
    for (const pom of chart.poms) {
      const code = cleanCode(pom && pom.code);
      if (!code || SLEEVE_LENGTH.includes(code) || codes.includes(code)) continue;
      if (UNSUPPORTED_SLEEVE_LENGTH.includes(code) || SLEEVE_LENGTH_NAME.test(cleanCode(pom.name))) codes.push(code);
    }
    return codes;
  }

  function sleeveKeys(map) {
    return {
      length: SLEEVE_LENGTH.find(code => map.has(code)) || null,
      bicep: SLEEVE_BICEP.find(code => map.has(code)) || null,
      hem: SLEEVE_HEM.find(code => map.has(code)) || null,
    };
  }

  /* Üst: göğüs eni + boy; alt: W20 uyluk (bacak) eni + ağ ve iç bacak. İkisi de varsa
     karar kullanıcınındır (null). */
  function detectFamily(chart) {
    const { map } = indexChart(chart);
    const top = map.has('W170') && map.has('L04');
    const bottom = map.has('W20') && (map.has('L23') || map.has('L128')) && (map.has('L19') || map.has('L21'));
    if (top === bottom) return null;
    return top ? 'top' : 'bottom';
  }

  function defaultAssortment(chart) {
    const sizes = Array.isArray(chart && chart.sizes) ? chart.sizes : [];
    const preferred = sizes.filter(size => {
      const age = sizeAge(size);
      return age != null && age >= DEFAULT_AGE_RANGE[0] && age <= DEFAULT_AGE_RANGE[1];
    });
    const used = preferred.length >= 3 ? preferred : sizes;
    return Object.fromEntries(used.map(size => [size, 1]));
  }

  /* Ribsiz paçada paça eni W38 ile verilir (W40/W39g yok). */
  function withHemFix(map) {
    if (map.has('W40') || map.has('W39g') || !map.has('W38')) return map;
    const values = Object.values(map.get('W38'));
    if (!values.length || !values.every(value => finite(toNumber(value)) && toNumber(value) > 5)) return map;
    const next = new Map(map);
    next.set('W40', map.get('W38'));
    return next;
  }

  class MissingMeasurement extends Error {
    constructor(code, size) { super(`${code} @ ${size}`); this.code = code; this.size = size; }
  }

  function reader(map, size, used) {
    const get = code => {
      if (!code) return null;
      if (!map.has(code)) return null;
      used.add(code);
      return toNumber(map.get(code)[size]);
    };
    // Python `or` ile aynı: 0 ve eksik değer sonraki seçeneğe düşer.
    const need = (...codes) => {
      for (const code of codes) { const value = get(code); if (value) return value; }
      throw new MissingMeasurement(codes.join('|'), size);
    };
    return { get, need };
  }

  function bagArea(family, r) {
    if (family === 'top') {
      const p86 = r.get('P86');
      return p86 ? 2 * (p86 + 4) * 16 : 0; // kanguru/yan cep torbası, cep başına tek kat
    }
    const p100 = r.get('P100');
    return p100 ? 2 * (p100 + 2) * (r.need('P101') + 2) : 0;
  }

  /* Ana kumaş net alanı (cm²), tek beden. */
  function mainArea(map, family, size, structure, used) {
    const r = reader(map, size, used);
    const { get, need } = r;
    let area = 0;
    if (family === 'top') {
      const chest = need('W170');
      const rib = get('A476') || 0;
      const cuff = get('S26') || 0;
      area += 2 * (chest + 2) * (need('L04') - rib + 3);
      const sleeve = sleeveKeys(map);
      if (sleeve.length) {
        const bicep = need(...SLEEVE_BICEP);
        const length = need(sleeve.length) - (sleeve.length === 'S53' ? need('W01') / 2 : 0) - cuff + 3;
        area += 2 * (bicep + (get(sleeve.hem) || bicep) + 2) * length;
      }
      if (!structure.ribSeparate) {
        if (rib) area += (2 * rib + 1) * (2 * (get('W35') || get('W32') || chest) + 2);
        if (cuff) area += 2 * (2 * cuff + 1) * (2 * (get(sleeve.hem) || 9) + 2);
      }
      if (get('H01')) area += 2 * (get('H01') + 2) * (need('H02') + 2);
      if (get('P81')) area += ((need('P87', 'P80') + need('P88', 'P80')) / 2 + 2) * (get('P81') + 2);
      const neck = get('C13');
      if (neck) area -= Math.PI / 4 * neck * ((get('C11') || 0) + (get('C12') || 0));
      const shoulder = get('W01');
      const setIn = shoulder !== null && sleeve.length !== 'S53' && get('W138') === null;
      if (setIn) {
        const dx = Math.max(0, (chest - shoulder) / 2);
        const armhole = get('S01') || 17;
        area -= 2 * (2 * 0.55 * dx * 0.85 * armhole + 2 * 0.5 * 10 * 3); // kol evi + omuz eğimi
        if (sleeve.length) area -= 2 * 0.3 * (2 * need(...SLEEVE_BICEP)) * (0.45 * armhole); // kol kapağı fazlası
      }
      if (!structure.bagSeparate) area += bagArea(family, r);
      if (structure.layered && get('S100') && get('S65')) {
        area += 2 * (2 * need(...SLEEVE_BICEP) + 2) * (get('S100') + 3); // katmanlı kol üst katı
      }
      return area;
    }
    // W20 PLM'de THIGH WIDTH: paçanın ağ hizasındaki eni (v2.2 referansıyla aynı kullanım).
    const thigh = need('W20');
    const inseam = need('L23', 'L128');
    const hemRib = get('L34') || 0;
    const waistband = get('B04') || 0;
    let leg;
    if (get('L23') && get('W51') && get('W22')) {
      const knee = get('W51');
      const kneeWidth = get('W22');
      leg = knee * (thigh + kneeWidth) / 2 + (inseam - hemRib - knee) * (kneeWidth + need('W39g', 'W40')) / 2 + 2 * inseam;
    } else {
      leg = inseam * (thigh + (get('W117') || thigh)) / 2 + 2 * inseam;
    }
    for (const rise of [need('L19'), need('L21')]) area += 2 * ((rise - waistband + 1) * (thigh + 2) + leg);
    area += (2 * waistband + 1) * (2 * need('W11g') + 2);
    if (hemRib && !structure.ribSeparate) area += 2 * (2 * hemRib + 1) * (2 * need('W40') + 2);
    if (!structure.bagSeparate) area += bagArea(family, r);
    const cargo = get('P111');
    if (cargo) {
      area += 2 * (cargo + 2) * ((get('P113') || 15) + 3)
        + 2 * 2 * ((get('P114') || cargo) + 2) * ((get('P116') || 5) + 2); // kargo cep + çift kat kapak
    }
    return area;
  }

  /* Ribana satırı net alanı (cm²): etek ribanası, kol manşeti, yaka. */
  function ribArea(map, family, size, used) {
    const { get, need } = reader(map, size, used);
    let area = 0;
    if (family === 'top') {
      const hem = sleeveKeys(map).hem;
      const waistRib = get('A476');
      if (waistRib) area += (2 * waistRib + 1) * (2 * (get('W35') || get('W32') || need('W170')) + 2);
      const cuff = get('S26');
      if (cuff) area += 2 * (2 * cuff + 1) * (2 * (get(hem) || 9) + 2);
      if (get('C05')) area += (2 * get('C05') + 1) * (need('C01') + 2);
      else if (get('C22')) area += (2 * get('C22') + 1) * (2 * need('C13', 'C14') + 6);
      return area;
    }
    const hemRib = get('L34');
    if (hemRib) area += 2 * (2 * hemRib + 1) * (2 * need('W40') + 2);
    return area;
  }

  function bagLineArea(map, family, size, used) {
    return bagArea(family, reader(map, size, used));
  }

  /* LCW formu: birim gramaj = BOY × EN × GRAMAJ × FİRE / ASORTİ; BOY, net
     alanın verime bölünmesiyle bulunan pastal boyu + pastal başı. */
  function unitGrams(netM2, line, markerCount, options = {}) {
    if (!(netM2 > 0)) return 0;
    const efficiency = options.pattern ? CONSTANTS.patternEfficiency : CONSTANTS.efficiency;
    const usable = line.widthM - CONSTANTS.selvageM;
    const area = netM2 / efficiency;
    const markerLength = markerCount * area / usable;
    const grams = area * line.widthM / usable * (1 + CONSTANTS.markerEndsM / markerLength) * line.gsm * line.fire;
    return grams * (options.bottomFactor ? CONSTANTS.bottomFactor : 1);
  }

  function lineProblem(line) {
    if (!line) return 'missingLine';
    if (!(finite(line.gsm) && line.gsm >= 40 && line.gsm <= 1000)) return 'gsm';
    if (!(finite(line.widthM) && line.widthM > 0.5 && line.widthM <= 3.5)) return 'width';
    if (!(finite(line.fire) && line.fire >= 1 && line.fire <= 1.5)) return 'fire';
    return '';
  }

  /* input = {
       chart, family: 'top'|'bottom',
       assortment: { beden: adet }, assortmentIsDefault: boolean,
       structure: { ribSeparate, bagSeparate, layered, patternMatching },
       lines: { main: { gsm, widthM, fire, extraGrams }, rib?, bag? },
       chartSource?: 'block'   — tablo modelin değil blok kalıbın ölçüsü,
       blockChart?: ölçü tablosu — modelde eksik kalan hücrelerin yedeği,
     }
     Blok kalıp ölçüsü kalibrasyonda kullanılmadı: kullanılırsa uyarı ve zayıf
     aralık (±%15) gelir. Yedek yalnız hesabın gerçekten eksik bulduğu hücreyi
     doldurur; modelde olan ölçü ve seçim kuralları (kol boyu, paça) değişmez. */
  function estimate(input) {
    let result = estimateOnce(input, input && input.chart, []);
    const block = input && input.blockChart;
    if (!block || input.chartSource === 'block' || result.ok || result.error !== 'missingMeasurements') return result;
    const blockMap = indexChart(block).map;
    let chart = input.chart;
    const filled = [];
    for (let round = 0; round < MAX_BLOCK_FILL_ROUNDS && !result.ok && result.error === 'missingMeasurements'; round += 1) {
      const next = fillFromBlock(chart, blockMap, result.missing, filled);
      if (!next) break;
      chart = next;
      result = estimateOnce(input, chart, filled);
    }
    if (!result.ok && filled.length) result.blockFilled = filled.slice();
    return result;
  }

  /* Eksik hücreyi ({ code: 'W39g|W40', size }) blok kalıptan doldurur: ilk
     seçenekten değeri olan alınır. Satır modelde varsa yalnız o beden hücresi,
     yoksa yalnız o hücreyi taşıyan yeni satır eklenir. Dolduracak bir şey
     yoksa null. */
  function fillFromBlock(chart, blockMap, missing, filled) {
    const poms = chart.poms.map(pom => ({ ...pom, values: { ...(pom.values || {}) } }));
    let changed = false;
    for (const item of missing) {
      const code = String(item.code).split('|').find(option => {
        const values = blockMap.get(option);
        return values && toNumber(values[item.size]);
      });
      if (!code) continue;
      const value = toNumber(blockMap.get(code)[item.size]);
      const row = poms.find(pom => cleanCode(pom.code) === code);
      if (row) row.values[item.size] = value;
      else poms.push({ key: `block:${code}`, code, name: '', values: { [item.size]: value } });
      if (!filled.some(entry => entry.code === code && entry.size === item.size)) filled.push({ code, size: item.size });
      changed = true;
    }
    return changed ? { ...chart, poms } : null;
  }

  function estimateOnce(input, chart, blockFilled) {
    const family = input && input.family;
    if (!chart || !Array.isArray(chart.poms) || !chart.poms.length) return { ok: false, error: 'noChart' };
    if (family !== 'top' && family !== 'bottom') return { ok: false, error: 'family' };
    const structure = {
      ribSeparate: Boolean(input.structure && input.structure.ribSeparate),
      bagSeparate: Boolean(input.structure && input.structure.bagSeparate),
      layered: Boolean(input.structure && input.structure.layered),
      patternMatching: Boolean(input.structure && input.structure.patternMatching),
    };
    const sizes = Array.isArray(chart.sizes) ? chart.sizes : [];
    const entries = Object.entries(input.assortment || {}).map(([size, count]) => [size, Number(count)]);
    if (entries.some(([, count]) => !Number.isInteger(count) || count < 0)) return { ok: false, error: 'assortment' };
    const unknownSizes = entries.filter(([size, count]) => count > 0 && !sizes.includes(size)).map(([size]) => size);
    if (unknownSizes.length) return { ok: false, error: 'assortmentSize', unknownSizes };
    const mix = entries.filter(([, count]) => count > 0);
    const markerCount = mix.reduce((sum, [, count]) => sum + count, 0);
    if (!markerCount) return { ok: false, error: 'assortment' };

    const indexed = indexChart(chart);
    const map = family === 'bottom' ? withHemFix(indexed.map) : indexed.map;
    if (family === 'top' && !sleeveKeys(map).length) {
      const codes = unsupportedSleeveCodes(chart);
      if (codes.length) return { ok: false, error: 'unsupportedSleeve', codes };
    }
    const used = new Set();
    const wanted = [['main', true], ['rib', structure.ribSeparate], ['bag', structure.bagSeparate]];
    const areaOf = {
      main: (sheet, kind, size, seen) => mainArea(sheet, kind, size, structure, seen),
      rib: ribArea,
      bag: bagLineArea,
    };
    const perSizeArea = { main: {}, rib: {}, bag: {} };
    const missing = [];
    for (const size of sizes) {
      for (const [id, on] of wanted) {
        if (!on) continue;
        try {
          perSizeArea[id][size] = areaOf[id](map, family, size, used);
        } catch (error) {
          if (!(error instanceof MissingMeasurement)) throw error;
          perSizeArea[id][size] = null;
          if (mix.some(([mixSize]) => mixSize === size)) missing.push({ line: id, code: error.code, size });
        }
      }
    }
    if (missing.length) return { ok: false, error: 'missingMeasurements', missing };

    const warnings = [];
    const sleeve = sleeveKeys(map);
    const lengths = SLEEVE_LENGTH.filter(code => map.has(code));
    if (family === 'top' && lengths.length > 1) warnings.push({ code: 'multipleSleeveLengths', detail: lengths.join(', '), used: lengths[0] });
    if (family === 'top' && !sleeve.length) warnings.push({ code: 'sleeveless' });
    if (structure.layered) warnings.push({ code: 'layered' });
    if (structure.patternMatching) warnings.push({ code: 'patternMatching' });
    if (input.assortmentIsDefault) warnings.push({ code: 'defaultAssortment' });
    if (input.chartSource === 'block') warnings.push({ code: 'blockChart' });
    const blockUsed = blockFilled.filter(entry => used.has(entry.code));
    if (blockUsed.length) warnings.push({ code: 'blockFill', detail: blockUsed.map(entry => `${entry.code} (${entry.size})`).join(', '), cells: blockUsed.slice() });
    if (!sizes.every(size => sizeAge(size) != null)) warnings.push({ code: 'outsideCalibration' });
    const duplicateUsed = [...indexed.duplicates].filter(code => used.has(code));
    if (duplicateUsed.length) warnings.push({ code: 'duplicatePom', detail: duplicateUsed.join(', ') });
    const weak = warnings.some(item => ['sleeveless', 'layered', 'patternMatching', 'defaultAssortment', 'outsideCalibration', 'duplicatePom', 'blockChart', 'blockFill'].includes(item.code));
    const band = weak ? CONSTANTS.band.weak : CONSTANTS.band[family];

    const lines = [];
    for (const [id, on] of wanted) {
      if (!on) continue;
      const params = input.lines && input.lines[id];
      const problem = lineProblem(params);
      const netCm2 = mix.reduce((sum, [size, count]) => sum + count * perSizeArea[id][size], 0) / markerCount;
      const netM2 = netCm2 / 1e4;
      const options = { pattern: id === 'main' && structure.patternMatching, bottomFactor: id === 'main' && family === 'bottom' };
      if (problem) { lines.push({ id, netM2, status: 'needsInput', problem }); continue; }
      const extra = finite(params.extraGrams) && params.extraGrams > 0 ? params.extraGrams : 0;
      const grams = unitGrams(netM2, params, markerCount, options) + extra;
      const perSize = {};
      for (const size of sizes) {
        const value = perSizeArea[id][size];
        perSize[size] = value == null ? null : unitGrams(value / 1e4, params, markerCount, options) + extra;
      }
      lines.push({ id, netM2, status: 'ok', grams, low: grams * (1 - band), high: grams * (1 + band), extraGrams: extra, perSize });
    }
    const ready = lines.filter(line => line.status === 'ok');
    const total = ready.length === lines.length ? ready.reduce((sum, line) => sum + line.grams, 0) : null;
    return {
      ok: true,
      family,
      markerCount,
      band,
      warnings,
      usedPoms: [...used].sort(),
      lines,
      total,
      totalLow: total == null ? null : total * (1 - band),
      totalHigh: total == null ? null : total * (1 + band),
    };
  }

  /* PLM API ve Excel aynı bedeni farklı yazabilir (9-10Y, 9Y-10Y, 9y-10y).
     Hesap ve varsayılan asorti tek biçime bağlıdır; tablo buradan geçer.
     Aynı bedene düşen ikinci sütun yok sayılır (ilk değer korunur). */
  function normalizeChart(chart) {
    if (!chart || typeof chart !== 'object') return chart;
    const sizes = [];
    for (const label of Array.isArray(chart.sizes) ? chart.sizes : []) {
      const size = normalizeSizeCode(label);
      if (size && !sizes.includes(size)) sizes.push(size);
    }
    const poms = (Array.isArray(chart.poms) ? chart.poms : []).map(pom => {
      const values = {};
      for (const [label, value] of Object.entries((pom && pom.values) || {})) {
        const size = normalizeSizeCode(label);
        if (size && !Object.prototype.hasOwnProperty.call(values, size)) values[size] = value;
      }
      return { ...pom, values };
    });
    return { ...chart, baseSize: normalizeSizeCode(chart.baseSize || ''), sizes, poms };
  }

  return {
    CONSTANTS,
    normalizeSizeCode,
    sizeAge,
    normalizeChart,
    chartFromSheetRows,
    detectFamily,
    defaultAssortment,
    unitGrams,
    estimate,
  };
});
