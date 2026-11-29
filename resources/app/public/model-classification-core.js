'use strict';
/* ===================================================================
   MODEL SINIFLANDIRMA — saf çekirdek (DOM/ağ yok; sunucu ve tarayıcı ortak)

   Amaç: aynı ürün tanımı altındaki modelleri yapı (görselden), kumaş
   (PLM metni / kumaş kartı) ve baskı (PLM BOM) özellikleriyle otomatik
   ayırmak; tek bir özet ve sınıf anahtarı üretmek.

   Kaynak düzeni (her özelliğin tek kaynağı vardır — mimari ilke 06):
   - Kumaş tipi, şardon, gramaj, karışım → kural (plm-fabric-info / kumaş
     kartı). Gramaj ve karışım AI'dan ASLA alınmaz; kumaş tipi yalnız kural
     bulamadığında AI'dan, sabit listeden alınır ve "ai" kaynağıyla işaretlenir.
   - Baskı yeri / tekniği → kural (PLM BOM yerleşimleri).
   - Ürün ailesi → kural (ürün tanımı sözlüğü); bulunamazsa AI.
   - Yaka, kapama, kol, etek ucu, gövde kurgusu, detaylar… → LCW AI görsel
     okuması, yalnız bu dosyadaki sabit sözlükten. Kanıt yoksa "?".

   Görsel makbuzu: her paftaya rastgele bir kontrol kodu basılır. Kod
   bağlamda GÖNDERİLMEZ; LCW AI ancak görseli gerçekten görürse geri
   yazabilir. Kod tutmazsa paketin hiçbir sonucu kaydedilmez — görseli
   görmeden metinden yapılmış sınıflandırma sessizce kabul edilmez.

   Saklanan değer kodlardır; etiketler çizim anında aktif dilde üretilir.
   =================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BLModelClassCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const TAXONOMY_VERSION = 1;
  const SOURCE = 'model-classification';
  const UNSURE = '?';
  const NA = '-';

  const FAMILIES = Object.freeze([
    ['top', { tr: 'Üst giyim', en: 'Top' }], ['bottom', { tr: 'Alt giyim', en: 'Bottom' }], ['dress', { tr: 'Elbise', en: 'Dress' }],
    ['skirt', { tr: 'Etek', en: 'Skirt' }], ['outerwear', { tr: 'Dış giyim', en: 'Outerwear' }], ['onepiece', { tr: 'Tulum / tek parça', en: 'One-piece' }],
    ['set', { tr: 'Takım', en: 'Set' }], ['other', { tr: 'Diğer', en: 'Other' }],
  ]);
  const FAMILY_KEYS = FAMILIES.map(f => f[0]);
  const familyText = (f, en) => { const r = FAMILIES.find(x => x[0] === f); return r ? r[1][en ? 'en' : 'tr'] : f; };

  /* Ürün tanımı → aile. En uzun ifade önce denenir ("ESOFMAN ALTI" > "ESOFMAN"). */
  const FAMILY_HINTS = Object.freeze([
    ['top', ['SWEAT', 'SWEATSHIRT', 'HOODIE', 'T-SHIRT', 'TSHIRT', 'TISORT', 'POLO', 'GOMLEK', 'SHIRT', 'BLUZ', 'BLOUSE', 'KAZAK', 'SWEATER', 'HIRKA', 'CARDIGAN', 'ATLET', 'TANK TOP', 'CROP TOP', 'TOP', 'BADI', 'ESOFMAN UST', 'TUNIK', 'TUNIC']], // i18n-ignore
    ['bottom', ['PANTOLON', 'PANTS', 'TROUSERS', 'JEAN', 'JEANS', 'ESOFMAN ALTI', 'JOGGER', 'TAYT', 'LEGGING', 'LEGGINGS', 'SORT', 'SHORTS', 'SHORT', 'BERMUDA', 'KAPRI', 'CAPRI']], // i18n-ignore
    ['dress', ['ELBISE', 'DRESS']], // i18n-ignore
    ['skirt', ['ETEK', 'SKIRT']], // i18n-ignore
    ['outerwear', ['MONT', 'CEKET', 'JACKET', 'KABAN', 'COAT', 'YELEK', 'VEST', 'GILET', 'YAGMURLUK', 'PARKA', 'SISME', 'PUFFER', 'TRENCKOT', 'BOMBER']], // i18n-ignore
    ['onepiece', ['TULUM', 'JUMPSUIT', 'SALOPET', 'ROMPER', 'ZIBIN', 'BODYSUIT']], // i18n-ignore
    ['set', ['TAKIM', 'SET', 'PIJAMA TAKIMI', 'ESOFMAN TAKIMI', 'ALT UST TAKIM']], // i18n-ignore
  ]);

  const UPPER = ['top', 'dress', 'outerwear', 'onepiece', 'set'];
  const LOWER = ['bottom', 'onepiece', 'set'];
  const ALL = FAMILY_KEYS;
  /* Özellikler. code: cevap satırındaki kısa ad. key: sınıf anahtarına girer mi
     (false = yalnız özette görünür; görselden güvenilir okunamayanlar için). */
  const v = (code, text) => Object.freeze([code, text.tr, text.en]);
  const ATTRIBUTES = Object.freeze([
    { id: 'neckline', code: 'neck', families: UPPER, key: true, tr: 'Yaka', en: 'Neckline', values: [
      v('crew', { tr: 'Bisiklet yaka', en: 'Crew neck' }), v('v_neck', { tr: 'V yaka', en: 'V-neck' }), v('polo', { tr: 'Polo yaka', en: 'Polo collar' }),
      v('shirt_collar', { tr: 'Gömlek yaka', en: 'Shirt collar' }), v('stand', { tr: 'Dik yaka', en: 'Stand / mock neck' }), v('turtle', { tr: 'Balıkçı yaka', en: 'Turtleneck' }),
      v('hood', { tr: 'Kapüşonlu', en: 'Hooded' }), v('boat', { tr: 'Kayık yaka', en: 'Boat neck' }), v('square', { tr: 'Kare yaka', en: 'Square neck' }),
      v('henley', { tr: 'Patlı yaka', en: 'Henley' }), v('lapel', { tr: 'Klasik/ceket yaka', en: 'Lapel collar' }), v('none', { tr: 'Yakasız', en: 'Collarless' })] },
    { id: 'closure', code: 'clo', families: ALL, key: true, tr: 'Kapama', en: 'Closure', values: [
      v('none', { tr: 'Kapamasız', en: 'No closure' }), v('half_zip', { tr: 'Yarım fermuar', en: 'Half zip' }), v('full_zip', { tr: 'Boydan fermuar', en: 'Full zip' }),
      v('buttons_full', { tr: 'Boydan düğme', en: 'Full button-through' }), v('placket', { tr: 'Düğmeli pat', en: 'Button placket' }), v('snaps', { tr: 'Çıtçıt', en: 'Snaps' }),
      v('fly', { tr: 'Ön fermuar/düğme (alt)', en: 'Fly' }), v('tie', { tr: 'Bağlamalı', en: 'Tie' })] },
    /* Kol tipi (takma/düşük omuz/reglan) sınıflandırılmaz: teknik çizimden tutarlı okunmuyor ve
       kullanıcı kararıyla ayırıcı değil. Kol BOYU sınıfta kalır. */
    { id: 'sleeveLength', code: 'sll', families: UPPER, key: true, tr: 'Kol boyu', en: 'Sleeve length', values: [
      v('long', { tr: 'Uzun kol', en: 'Long sleeve' }), v('three_quarter', { tr: 'Truvakar kol', en: '3/4 sleeve' }), v('short', { tr: 'Kısa kol', en: 'Short sleeve' }), v('none', { tr: 'Kolsuz', en: 'No sleeve' })] },
    { id: 'cuff', code: 'cuf', families: UPPER, key: false, tr: 'Kol ucu', en: 'Cuff', values: [
      v('rib', { tr: 'Ribanalı', en: 'Rib cuff' }), v('plain', { tr: 'Düz', en: 'Plain' }), v('elastic', { tr: 'Lastikli', en: 'Elastic' }), v('button', { tr: 'Düğmeli manşet', en: 'Button cuff' })] },
    { id: 'hem', code: 'hem', families: ['top', 'dress', 'outerwear', 'set'], key: false, tr: 'Etek ucu', en: 'Hem', values: [
      v('rib', { tr: 'Ribanalı', en: 'Rib hem' }), v('straight', { tr: 'Düz', en: 'Straight' }), v('curved', { tr: 'Oval', en: 'Curved' }), v('drawcord', { tr: 'Büzgülü', en: 'Drawcord' }), v('split', { tr: 'Yırtmaçlı', en: 'Split' })] },
    { id: 'waist', code: 'wst', families: LOWER.concat(['skirt']), key: true, tr: 'Bel', en: 'Waist', values: [
      v('elastic', { tr: 'Lastikli', en: 'Elastic' }), v('elastic_drawcord', { tr: 'Lastikli + bağcıklı', en: 'Elastic + drawcord' }), v('waistband', { tr: 'Kemerli (düğmeli)', en: 'Waistband' }),
      v('rib', { tr: 'Ribanalı', en: 'Rib' }), v('paperbag', { tr: 'Paperbag', en: 'Paperbag' })] },
    { id: 'legShape', code: 'leg', families: LOWER, key: true, tr: 'Paça', en: 'Leg shape', values: [
      v('jogger', { tr: 'Jogger (lastikli paça)', en: 'Jogger' }), v('straight', { tr: 'Düz paça', en: 'Straight' }), v('wide', { tr: 'Bol paça', en: 'Wide' }),
      v('slim', { tr: 'Dar paça', en: 'Slim' }), v('flare', { tr: 'İspanyol paça', en: 'Flare' })] },
    { id: 'legLength', code: 'lgl', families: LOWER, key: true, tr: 'Boy', en: 'Length', values: [
      v('shorts', { tr: 'Şort', en: 'Shorts' }), v('bermuda', { tr: 'Bermuda', en: 'Bermuda' }), v('capri', { tr: 'Kapri', en: 'Capri' }), v('seven_eighths', { tr: '7/8', en: '7/8' }), v('full', { tr: 'Tam boy', en: 'Full length' })] },
    { id: 'dressLength', code: 'dln', families: ['dress', 'skirt'], key: true, tr: 'Boy', en: 'Length', values: [
      v('mini', { tr: 'Mini', en: 'Mini' }), v('midi', { tr: 'Midi', en: 'Midi' }), v('maxi', { tr: 'Maksi', en: 'Maxi' })] },
    { id: 'silhouette', code: 'sil', families: ['dress', 'skirt'], key: true, tr: 'Kesim', en: 'Silhouette', values: [
      v('a_line', { tr: 'A kesim', en: 'A-line' }), v('straight', { tr: 'Düz', en: 'Straight' }), v('bodycon', { tr: 'Vücuda oturan', en: 'Bodycon' }),
      v('tiered', { tr: 'Kat kat', en: 'Tiered' }), v('wrap', { tr: 'Kruvaze', en: 'Wrap' }), v('pleated', { tr: 'Pliseli', en: 'Pleated' })] },
    { id: 'filling', code: 'fil', families: ['outerwear'], key: true, tr: 'Dolgu', en: 'Filling', values: [
      v('none', { tr: 'Dolgusuz', en: 'Unpadded' }), v('puffer', { tr: 'Şişme', en: 'Puffer' }), v('quilted', { tr: 'Kapitone', en: 'Quilted' })] },
    { id: 'construction', code: 'con', families: ALL, key: true, tr: 'Gövde kurgusu', en: 'Construction', values: [
      v('plain', { tr: 'Düz gövde', en: 'Plain body' }), v('panelled', { tr: 'Ara panelli', en: 'Panelled' }), v('colour_block', { tr: 'Renk bloklu', en: 'Colour-blocked' }),
      v('layered', { tr: 'Katmanlı (2\'si 1 arada)', en: 'Layered (2-in-1)' })] },
    { id: 'fit', code: 'fit', families: ALL, key: false, tr: 'Kalıp', en: 'Fit', values: [
      v('regular', { tr: 'Regular', en: 'Regular' }), v('oversize', { tr: 'Oversize', en: 'Oversize' }), v('relaxed', { tr: 'Rahat', en: 'Relaxed' }), v('slim', { tr: 'Slim', en: 'Slim' }), v('crop', { tr: 'Crop', en: 'Crop' })] },
    /* Detay: yalnız çizimde biçimiyle görünen yapı detayları. Renk/kumaş farkına dayanan trimler (kontrast
       astar, ribana, şerit, biye, kontrast kol), süsleme (nakış, aplike, arma, pul; baskı/artwork BOM'dan)
       ve yıkama efektleri sınıflandırılmaz: görselden güvenilir okunmuyordu (ürün sahibi, 2026-11-29). */
    { id: 'details', code: 'det', families: ALL, key: true, multi: true, tr: 'Detaylar', en: 'Details', values: [
      v('kangaroo_pocket', { tr: 'Kanguru cep', en: 'Kangaroo pocket' }), v('patch_pocket', { tr: 'Aplike cep', en: 'Patch pocket' }), v('side_pockets', { tr: 'Yan cep', en: 'Side pockets' }),
      v('zip_pocket', { tr: 'Fermuarlı cep', en: 'Zip pocket' }), v('cargo_pocket', { tr: 'Kargo cep', en: 'Cargo pocket' }), v('chest_pocket', { tr: 'Göğüs cebi', en: 'Chest pocket' }),
      v('drawcord', { tr: 'Bağcık', en: 'Drawcord' }),
      v('layered_sleeve', { tr: 'Çıkma kol', en: 'Layered sleeve' }),
      v('thumbhole', { tr: 'Başparmak deliği', en: 'Thumbhole' }), v('side_slit', { tr: 'Yan yırtmaç', en: 'Side slit' }), v('ruffle', { tr: 'Fırfır', en: 'Ruffle' }),
      v('pleats', { tr: 'Pile', en: 'Pleats' }), v('belt', { tr: 'Kemer', en: 'Belt' }), v('deco_buttons', { tr: 'Süs düğme', en: 'Decorative buttons' })] },
    { id: 'printPlacement', code: 'prt', families: ALL, key: false, multi: true, printFallback: true, tr: 'Baskı yeri', en: 'Print placement', values: [
      v('front', { tr: 'Ön', en: 'Front' }), v('back', { tr: 'Arka', en: 'Back' }), v('sleeves', { tr: 'Kollar', en: 'Sleeves' }),
      v('hood', { tr: 'Kapüşon', en: 'Hood' }), v('legs', { tr: 'Bacaklar', en: 'Legs' }), v('all_over', { tr: 'All over', en: 'All over' })] },
    { id: 'fabricType', code: 'fab', families: ALL, key: true, aiFallback: true, tr: 'Kumaş tipi', en: 'Fabric type', values: [
      v('THREE_THREAD', { tr: '3 İplik', en: '3-thread' }), v('TWO_THREAD', { tr: '2 İplik', en: '2-thread' }), v('SINGLE_JERSEY', { tr: 'Süprem', en: 'Single jersey' }),
      v('RIB', { tr: 'Ribana', en: 'Rib' }), v('INTERLOCK', { tr: 'İnterlok', en: 'Interlock' }), v('PIQUE', { tr: 'Pike', en: 'Piqué' }), v('FLEECE', { tr: 'Polar', en: 'Fleece' }),
      v('FRENCH_TERRY', { tr: 'Havlu', en: 'French terry' }), v('WAFFLE', { tr: 'Petek', en: 'Waffle' }), v('SCUBA', { tr: 'Dalgıç', en: 'Scuba' }), v('MESH', { tr: 'File', en: 'Mesh' }),
      v('VELVET', { tr: 'Kadife', en: 'Velvet' }), v('DENIM', { tr: 'Denim', en: 'Denim' }), v('WOVEN', { tr: 'Dokuma', en: 'Woven' }), v('SWEATER_KNIT', { tr: 'Triko', en: 'Sweater knit' })] },
  ].map(a => Object.freeze({ ...a, values: Object.freeze(a.values) })));
  const ATTR = new Map(ATTRIBUTES.map(a => [a.id, a]));
  const BY_CODE = new Map(ATTRIBUTES.map(a => [a.code, a]));
  /* Görselden okunanlar (kumaş tipi yalnız kural boşsa AI'dan gelir). */
  const AI_ATTRS = ATTRIBUTES.filter(a => a.id !== 'fabricType' && a.id !== 'printPlacement').map(a => a.id);
  /* Sınıf kodu kısaltmaları (dilden bağımsız, sabit). Her anahtar özelliği koda girer; aynı özellikler
     her zaman aynı kodu verir. */
  const CODE = Object.freeze({
    family: { bottom: 'BTM', dress: 'DRS', skirt: 'SKT', outerwear: 'OUT', onepiece: 'ONE', set: 'SET', other: 'OTH' },
    neckline: { crew: 'CRW', v_neck: 'VNK', polo: 'POL', shirt_collar: 'SHC', stand: 'STD', turtle: 'TRT', hood: 'HOD', boat: 'BOT', square: 'SQR', henley: 'HNL', lapel: 'LPL', none: 'NCL' },
    closure: { half_zip: 'HZ', full_zip: 'FZ', buttons_full: 'BT', placket: 'PL', snaps: 'SN', fly: 'FLY', tie: 'TIE' },
    sleeveLength: { short: 'SS', three_quarter: '3Q', none: 'SL' },
    waist: { elastic: 'ELW', elastic_drawcord: 'EDW', waistband: 'WB', rib: 'RBW', paperbag: 'PBW' },
    legShape: { jogger: 'JOG', straight: 'STR', wide: 'WID', slim: 'SLM', flare: 'FLR' },
    legLength: { shorts: 'SHO', bermuda: 'BRM', capri: 'CAP', seven_eighths: '78', full: 'FUL' },
    dressLength: { mini: 'MIN', midi: 'MID', maxi: 'MAX' },
    silhouette: { a_line: 'AL', straight: 'STS', bodycon: 'BC', tiered: 'TRD', wrap: 'WRP', pleated: 'PLT' },
    filling: { puffer: 'PUF', quilted: 'QLT' },
    construction: { panelled: 'PNL', colour_block: 'CBL', layered: 'LYR' },
    details: { kangaroo_pocket: 'KP', patch_pocket: 'PP', side_pockets: 'SP', zip_pocket: 'ZP', cargo_pocket: 'CGP', chest_pocket: 'CHP', drawcord: 'DC', layered_sleeve: 'LSL', thumbhole: 'THB', side_slit: 'SSL', ruffle: 'RUF', pleats: 'PLS', belt: 'BLT', deco_buttons: 'DBT' },
    fabricType: { THREE_THREAD: '3T', TWO_THREAD: '2T', SINGLE_JERSEY: 'SJ', RIB: 'RB', INTERLOCK: 'IL', PIQUE: 'PQ', FLEECE: 'FL', FRENCH_TERRY: 'FT', WAFFLE: 'WF', SCUBA: 'SC', MESH: 'MS', VELVET: 'VL', DENIM: 'DN', WOVEN: 'WV', SWEATER_KNIT: 'KN' },
    brushing: { BRUSHED: 'B', UNBRUSHED: 'U' },
    material: { COTTON: 'C', POLYESTER: 'P', ELASTANE: 'E', VISCOSE: 'V', MODAL: 'M', LYOCELL: 'L', POLYAMIDE: 'A', WOOL: 'W', ACRYLIC: 'R', LINEN: 'N', CASHMERE: 'K', SILK: 'S', OTHER: 'O' },
    print: { front: 'F', back: 'B', sleeves: 'S', hood: 'H', legs: 'L', all_over: 'AO' },
  });
  // BOM yerleşimi → kaba baskı yeri (sınıf ve özet bu düzeyde). "other" (belirsiz) bilinmiyor sayılır.
  const COARSE_PLACEMENT = Object.freeze({ front_body: 'front', chest: 'front', pocket: 'front', back_body: 'back', left_sleeve: 'sleeves', right_sleeve: 'sleeves', both_sleeves: 'sleeves', sleeve: 'sleeves', hood: 'hood', left_leg: 'legs', right_leg: 'legs', both_legs: 'legs', leg: 'legs', all_over: 'all_over' });
  const PRINT_ORDER = ['front', 'back', 'sleeves', 'hood', 'legs', 'all_over'];

  const BRUSHING = Object.freeze({ BRUSHED: { tr: 'Şardonlu', en: 'brushed' }, UNBRUSHED: { tr: 'Şardonsuz', en: 'unbrushed' } });
  const PLACEMENT_LABELS = Object.freeze({ front_body: { tr: 'Ön', en: 'Front' }, back_body: { tr: 'Arka', en: 'Back' }, left_sleeve: { tr: 'Sol kol', en: 'Left sleeve' }, right_sleeve: { tr: 'Sağ kol', en: 'Right sleeve' }, both_sleeves: { tr: 'Kollar', en: 'Sleeves' }, sleeve: { tr: 'Kol', en: 'Sleeve' }, chest: { tr: 'Göğüs', en: 'Chest' }, pocket: { tr: 'Cep', en: 'Pocket' }, hood: { tr: 'Kapüşon', en: 'Hood' }, left_leg: { tr: 'Sol bacak', en: 'Left leg' }, right_leg: { tr: 'Sağ bacak', en: 'Right leg' }, both_legs: { tr: 'Bacaklar', en: 'Legs' }, leg: { tr: 'Bacak', en: 'Leg' }, all_over: { tr: 'All over', en: 'All over' }, other: { tr: 'Diğer', en: 'Other' } });
  const PLACEMENT_ORDER = Object.keys(PLACEMENT_LABELS);

  const clean = x => String(x == null ? '' : x).replace(/\s+/g, ' ').trim();
  const TR_FOLD = { 'ı': 'I', 'İ': 'I', 'ş': 'S', 'Ş': 'S', 'ğ': 'G', 'Ğ': 'G', 'ü': 'U', 'Ü': 'U', 'ö': 'O', 'Ö': 'O', 'ç': 'C', 'Ç': 'C' };
  const fold = x => clean(x).replace(/[ıİşŞğĞüÜöÖçÇ]/g, c => TR_FOLD[c]).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  const isEn = lang => String(lang || '').toLowerCase() === 'en';

  /* ---------- Ürün ailesi (kural) ---------- */
  const HINTS = FAMILY_HINTS.flatMap(([family, words]) => words.map(w => [fold(w), family])).sort((a, b) => b[0].length - a[0].length);
  /* Çok anlamlı ürün adları kesin aile vermez: LCW'de "BODY" hem üst giyim (badi) hem bebek body'si
     olabilir. Aileyi görselden LCW AI (fam) belirler; o da yoksa buradaki yedek kullanılır. */
  const AMBIGUOUS_HINTS = Object.freeze([['BODY', 'top']]); // i18n-ignore
  const words = text => ' ' + fold(text).replace(/[^A-Z0-9]+/g, ' ') + ' ';
  function familyFromProduct(text) {
    const t = words(text);
    if (!t.trim()) return '';
    for (const [w, family] of HINTS) if (t.includes(' ' + w.replace(/[^A-Z0-9]+/g, ' ') + ' ')) return family;
    return '';
  }
  function familyFallback(text) {
    const t = words(text);
    for (const [w, family] of AMBIGUOUS_HINTS) if (t.includes(' ' + w + ' ')) return family;
    return '';
  }
  /* Aynı görünümü birden çok değerle anlatan okumaları tek değere indirir (sınıf kodu, kart ve filtre
     aynı sonucu verir): çıkma kol zaten katmanlı görünümdür. */
  function canonicalValues(values) {
    const v = { ...values }, det = Array.isArray(v.details) ? v.details : null;
    if (det && det.includes('layered_sleeve')) {
      if (v.construction === 'layered') v.construction = 'plain';
    }
    // "Lastikli + bağcıklı" bel bağcığı zaten söyler.
    if (Array.isArray(v.details) && v.waist === 'elastic_drawcord') v.details = v.details.filter(x => x !== 'drawcord');
    return v;
  }
  const applies = (attr, family) => !family || family === 'other' || attr.families.includes(family);
  const attributesFor = family => ATTRIBUTES.filter(a => applies(a, family));

  /* ---------- Etiketler ---------- */
  function label(attrId, value, lang) {
    if (value === UNSURE) return isEn(lang) ? 'unknown' : 'bilinmiyor';
    const a = ATTR.get(attrId); if (!a) return String(value);
    const r = a.values.find(x => x[0] === value);
    return r ? (isEn(lang) ? r[2] : r[1]) : String(value);
  }
  const familyLabel = (f, lang) => familyText(f, isEn(lang));
  const attrName = (attrId, lang) => { const a = ATTR.get(attrId); return a ? (isEn(lang) ? a.en : a.tr) : attrId; };

  /* ---------- LCW AI istem sözlüğü ---------- */
  function promptVocabulary(lang) {
    const en = isEn(lang);
    const lines = [(en ? 'family (product family): ' : 'family (ürün ailesi): ') + FAMILY_KEYS.join(', ')];
    for (const a of ATTRIBUTES) {
      const scope = a.families.length === FAMILY_KEYS.length ? (en ? 'all' : 'hepsi') : a.families.join('/');
      const vals = a.values.map(x => `${x[0]} (${en ? x[2] : x[1]})`).join(', ');
      const extra = a.multi ? (en ? '; several allowed, joined with +' : '; birden çok olabilir, + ile birleştir') : '';
      const fb = a.aiFallback ? (en ? '; read from the fabric field text only, never from the image; Buyer Log\'s own fabric parser wins when it knows the type' : '; yalnız kumaş alanı metninden oku, görselden değil; Buyer Log kumaş tipini kendisi okuyabildiyse onunki geçerlidir') : '';
      lines.push(`${a.code} — ${en ? a.en : a.tr} [${scope}${extra}${fb}]: ${vals}`);
    }
    return lines.join('\n');
  }

  /* ---------- Görsel makbuzu ---------- */
  const CODE_CHARS = 'ACDEFHJKLMNPRTUVWXY3479';
  function sheetCode(rand = Math.random) {
    let s = '';
    for (let i = 0; i < 4; i++) s += CODE_CHARS[Math.floor(rand() * CODE_CHARS.length) % CODE_CHARS.length];
    return s;
  }
  /* sheets: [{ name, code }]; reported: cevaptaki "ad=kod" satırları. Tüm paftalar birebir
     doğrulanmalı; eksik/yanlış tek pafta paketin tamamını geçersiz kılar. */
  function verifyReceipt(sheets, reported) {
    const got = new Map();
    for (const line of Array.isArray(reported) ? reported : []) {
      const m = /^\s*([^=\s]+)\s*=\s*([A-Z0-9]{4})\s*$/i.exec(String(line));
      if (m) got.set(m[1].trim(), m[2].toUpperCase());
    }
    const failed = (sheets || []).filter(sh => got.get(sh.name) !== String(sh.code).toUpperCase()).map(sh => sh.name);
    return { ok: failed.length === 0, failed };
  }

  /* ---------- Cevap satırı ---------- */
  function parseLine(line) {
    const out = {};
    for (const part of String(line == null ? '' : line).split('|')) {
      const i = part.indexOf('='); if (i < 0) continue;
      const k = clean(part.slice(0, i)).toLowerCase(), val = clean(part.slice(i + 1));
      if (k && !(k in out)) out[k] = val;
    }
    return out;
  }
  /* Tek modelin AI değerlerini sözlüğe göre doğrular. Bilinmeyen/izinsiz değer "?" olur ve
     notes'a yazılır (uydurma kod saklanmaz). Ailesi uygun olmayan özellik atlanır. */
  function normalizeAi(raw, { family: ruleFamily = '', fabricKnown = true } = {}) {
    const notes = [];
    let family = ruleFamily;
    const aiFamily = clean(raw.fam || raw.family).toLowerCase();
    if (!family) family = FAMILY_KEYS.includes(aiFamily) ? aiFamily : '';
    const values = {};
    for (const a of ATTRIBUTES) {
      if (a.id === 'fabricType' && fabricKnown) continue;
      if (family && !applies(a, family)) continue;
      const rawVal = clean(raw[a.code]);
      if (!rawVal || rawVal === UNSURE) { values[a.id] = a.multi ? [] : UNSURE; if (!rawVal) notes.push('missing:' + a.code); continue; }
      if (rawVal === NA) { values[a.id] = a.multi ? [] : UNSURE; continue; }
      const allowed = new Set(a.values.map(x => x[0]));
      if (a.multi) {
        const list = [...new Set(rawVal.split(/[+,;]/).map(x => clean(x)).filter(Boolean))];
        const ok = list.filter(x => allowed.has(x)).sort();
        for (const bad of list.filter(x => !allowed.has(x) && x !== 'none')) notes.push('invalid:' + a.code + ':' + bad.slice(0, 40));
        values[a.id] = ok;
      } else if (allowed.has(rawVal)) values[a.id] = rawVal;
      else { values[a.id] = UNSURE; notes.push('invalid:' + a.code + ':' + rawVal.slice(0, 40)); }
    }
    const suggestions = clean(raw.new).split(/[+;]/).map(clean).filter(Boolean).slice(0, 3).map(x => x.slice(0, 60));
    return { family: family || UNSURE, values, reason: clean(raw.r).slice(0, 200), suggestions, notes };
  }
  /* Paket cevabı: her anahtar tam bir kez. Döner: byKey (anahtar → ham satır), missing, duplicate, unknown. */
  function parseAnswer(lines, keys) {
    const want = new Set(keys), seen = new Map(), dup = new Set(), unknown = [];
    for (const line of Array.isArray(lines) ? lines : []) {
      const p = parseLine(line); const k = p.k || p.key;
      if (!k) continue;
      if (!want.has(k)) { unknown.push(k); continue; }
      if (seen.has(k)) { dup.add(k); continue; }
      seen.set(k, p);
    }
    for (const k of dup) seen.delete(k);
    return { byKey: seen, missing: keys.filter(k => !seen.has(k)), duplicate: [...dup], unknown };
  }

  /* ---------- Kumaş (kural) ---------- */
  /* parsed: plm-fabric-info.parseMainFabricInfo çıktısı (ya da kumaş kartından aynı biçim). */
  function fabricFacets(parsed) {
    const p = parsed || {};
    const gsm = (() => { const m = /(\d{2,4}(?:\.\d+)?)/.exec(String(p.fabricWeight && p.fabricWeight.value || '')); return m ? Number(m[1]) : null; })();
    const type = p.kumasTipi && p.kumasTipi.canonical || '';
    const category = p.fabricCategory && p.fabricCategory.canonical || '';
    const typeOrCategory = type || (['DENIM', 'WOVEN'].includes(category) ? category : category === 'SWEATER' ? 'SWEATER_KNIT' : '');
    return {
      type: typeOrCategory,
      typeSource: typeOrCategory ? 'rule' : '',
      brushing: p.brushing && p.brushing.canonical || '',
      gsm,
      gsmExact: Boolean(p.fabricWeight && p.fabricWeight.confidence === 'EXACT'),
      compositionKey: dedupeComposition(p.karisim && p.karisim.key || ''),
      composition: p.karisim && p.karisim.value || '',
    };
  }
  /* Takım/çift kumaş metninde aynı karışım tekrar edebilir ("65% CO 65% CO …"): parçalar tekilleşir. */
  function dedupeComposition(key) { return [...new Set(String(key || '').split('|').filter(Boolean))].sort().join('|'); }
  const MAT_SHORT = { COTTON: 'CO', POLYESTER: 'PES', ELASTANE: 'EL', VISCOSE: 'CV', MODAL: 'MD', LYOCELL: 'CLY', POLYAMIDE: 'PA', WOOL: 'WO', ACRYLIC: 'PAN', LINEN: 'LI', CASHMERE: 'WS', SILK: 'SE', OTHER: 'OT' };
  const compositionShort = key => dedupeComposition(key).split('|').filter(Boolean).map(x => { const [m, p] = x.split(':'); return `${p}% ${MAT_SHORT[m] || m}`; }).sort((a, b) => parseFloat(b) - parseFloat(a)).join(' ');

  /* ---------- Baskı (kural) ---------- */
  /* Baskı yeri (kaba): önce PLM BOM; BOM yoksa ya da yalnız belirsiz ("other") yerleşim varsa LCW AI'ın
     görselden okuduğu yer (aiPlaces). Teknik sınıfa/özete girmez (Artwork sütununda). */
  function printFacets(bomEntry, aiPlaces) {
    const list = bomEntry && Array.isArray(bomEntry.placements) ? bomEntry.placements : [];
    const sortP = arr => [...new Set(arr)].sort((a, b) => PRINT_ORDER.indexOf(a) - PRINT_ORDER.indexOf(b));
    const coarse = sortP(list.map(x => COARSE_PLACEMENT[x.placement]).filter(Boolean));
    const onlyOther = list.length > 0 && coarse.length === 0;
    if (bomEntry && !onlyOther) return { known: true, source: 'rule', places: coarse };
    if (Array.isArray(aiPlaces)) return { known: true, source: 'ai', places: sortP(aiPlaces.filter(p => PRINT_ORDER.includes(p))) };
    return { known: false, source: '', places: [] };
  }

  /* ---------- Çapraz kontrol (kural ↔ AI) ---------- */
  /* AI değeri kural kanıtıyla çelişirse değer "?" yapılır ve çelişki kaydedilir: yanlış ama
     emin bir cevap sınıfa girmez. */
  function crossCheck(rec) {
    const conflicts = [];
    const val = rec.values || {}, places = rec.print && rec.print.source === 'rule' ? rec.print.places : [];
    const flag = (attr, rule) => { conflicts.push({ attr, ai: val[attr], rule }); val[attr] = UNSURE; };
    if (places.includes('hood') && val.neckline && val.neckline !== UNSURE && val.neckline !== 'hood') flag('neckline', 'bom-hood-print');
    if (places.includes('sleeves') && val.sleeveLength === 'none') flag('sleeveLength', 'bom-sleeve-print');
    if (rec.family === 'top' && places.includes('legs')) conflicts.push({ attr: 'family', ai: rec.family, rule: 'bom-leg-print' });
    return conflicts;
  }

  /* ---------- Sınıf anahtarı ve özet ---------- */
  /* Kayıt: { family, productType, values, fabric, print, parts? }. Set (takım) modelinde parts her parçayı
     (A, B…) kendi ailesi, özellikleri ve kumaşıyla taşır; diğer modeller tek parçadır. Kod, anahtar, özet,
     kart ve filtre aynı parça listesinden üretilir. Anahtar yalnız key=true özelliklerden; "?" kendi
     başına bir değerdir (bilinmeyen başka sınıfla birleşmez). */
  const isSet = rec => Array.isArray(rec && rec.parts) && rec.parts.length > 0;
  const pieces = rec => (isSet(rec) ? rec.parts : [{ label: '', family: rec.family, values: rec.values || {}, fabric: rec.fabric || {} }]);
  function pieceKey(p, prefix) {
    const out = [], val = p.values || {};
    out.push([prefix + 'family', p.family || UNSURE]);
    for (const a of ATTRIBUTES) {
      if (!a.key || a.id === 'fabricType' || !applies(a, p.family)) continue;
      const x = val[a.id];
      if (a.multi) out.push([prefix + a.id, (Array.isArray(x) ? x : []).join('+') || 'none']);
      else out.push([prefix + a.id, x || UNSURE]);
    }
    const f = p.fabric || {};
    out.push([prefix + 'fabricType', f.type || UNSURE], [prefix + 'brushing', f.brushing || '-'], [prefix + 'gsm', f.gsm == null ? UNSURE : String(f.gsm)], [prefix + 'composition', (f.compositionKey || UNSURE).replace(/\|/g, ',')]);
    return out;
  }
  function classParts(rec) {
    const parts = isSet(rec) ? [['family', 'set'], ...rec.parts.flatMap(p => pieceKey(p, p.label + '.'))] : pieceKey(pieces(rec)[0], '');
    const pr = rec.print || {};
    parts.push(['print', pr.known ? (pr.places || []).join('+') || 'none' : UNSURE]);
    return parts;
  }
  const classKey = rec => classParts(rec).map(([k, x]) => k + '=' + x).join('|');
  function hash(s) { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  /* Okunur sınıf kodu: anahtarın her parçası sabit kısaltmayla, gruplar "-" ile:
     [aile]-[yaka+kapama|bel/paça/boy|boy/kesim]-[kol boyu]-[gövde.detaylar]-[kumaş]-[karışım]-[baskı]
     Örn. HOD-KP-3TB260-C65P35-F. Set: SET/A:CRW-SL-SJ150-C100/B:EDW-STR-SHO-SJ200-C100/F (parça
     kodları "/" ile). Bilinmeyen parça "?" taşır; aynı anahtar her zaman aynı kodu verir. */
  const codeOf = (table, value, fallback = '') => (value === UNSURE || value == null ? '?' : CODE[table][value] || fallback);
  function pieceCode(p, { familyCode = true, composition = true } = {}) {
    const val = p.values || {}, groups = [], fam = p.family;
    if (familyCode) { if (fam === UNSURE) groups.push('?'); else if (CODE.family[fam]) groups.push(CODE.family[fam]); }
    // Kapama ve gövde kurgusu bilinmiyorsa kodda "?" taşımaz (kartta da yazılmaz); anahtar yine ayırır.
    const closure = val.closure && val.closure !== 'none' && val.closure !== UNSURE ? codeOf('closure', val.closure) : '';
    if (applies(ATTR.get('neckline'), fam)) groups.push(codeOf('neckline', val.neckline) + (closure ? '+' + closure : ''));
    else if (closure && applies(ATTR.get('closure'), fam)) groups.push(closure);
    for (const id of ['waist', 'legShape', 'legLength', 'dressLength', 'silhouette', 'filling']) if (applies(ATTR.get(id), fam) && val[id] !== 'none') { const x = codeOf(id, val[id]); if (x) groups.push(x); }
    if (applies(ATTR.get('sleeveLength'), fam) && val.sleeveLength !== 'long') { const x = codeOf('sleeveLength', val.sleeveLength); if (x) groups.push(x); }
    const body = [];
    if (val.construction && val.construction !== 'plain' && val.construction !== UNSURE) body.push(codeOf('construction', val.construction));
    for (const d of Array.isArray(val.details) ? val.details : []) body.push(CODE.details[d] || d.toUpperCase());
    if (body.length) groups.push(body.join('.'));
    const f = p.fabric || {};
    groups.push(f.type ? (CODE.fabricType[f.type] || f.type) + (CODE.brushing[f.brushing] || '') + (f.gsm != null ? String(f.gsm) : '') : 'FAB?');
    const mats = dedupeComposition(f.compositionKey).split('|').filter(Boolean).map(x => { const [m, q] = x.split(':'); return { m: CODE.material[m] || 'O', p: Number(q) }; }).sort((a, b) => b.p - a.p || a.m.localeCompare(b.m));
    if (composition && mats.length) groups.push(mats.map(x => x.m + x.p).join(''));
    return groups.filter(Boolean).join('-');
  }
  const printCode = rec => { const pr = rec.print || {}; return pr.known ? (pr.places.length ? pr.places.map(p => CODE.print[p]).join('') : 'NP') : 'P?'; };
  // Set parçasında üst/alt giyim kodu yazılmaz (özelliklerinden belli); elbise, etek vb. yazılır.
  const partCode = p => pieceCode(p, { familyCode: p.family !== 'bottom' });
  function classId(rec) {
    if (isSet(rec)) return ['SET', ...rec.parts.map(p => p.label + ':' + partCode(p)), printCode(rec)].join('/');
    return [pieceCode(pieces(rec)[0]), printCode(rec)].join('-');
  }
  /* Görünen kısa kod: yapı + kumaş tipi/şardon/gramaj + baskı. Karışım yanındaki kartta yazdığı için
     koda girmez (HOD-KP-3TB260-F). Set: parça kumaşları + baskı (SET-SJ150/SJ200-F); parçaların yapısı
     A/B satırlarında. Ayırt edici tam kod (classId, karışım ve set parçaları dahil) filtre değeri olarak
     kalır: kısa kodu paylaşan farklı sınıflar birbirine karışmaz. */
  const fabricToken = f => (f && f.type ? (CODE.fabricType[f.type] || f.type) + (CODE.brushing[f.brushing] || '') + (f.gsm != null ? String(f.gsm) : '') : 'FAB?');
  function shortCode(rec) {
    if (isSet(rec)) return `SET-${[...new Set(rec.parts.map(p => fabricToken(p.fabric)))].join('/')}-${printCode(rec)}`;
    return [pieceCode(pieces(rec)[0], { composition: false }), printCode(rec)].join('-');
  }

  /* Parça başına görünen değerler: özellikler (görselden) ve kumaş (kuraldan). Varsayılan/boş değerler
     (kapamasız, düz gövde, uzun kol) ve bilinmeyenler yazılmaz; eksikler ipucunda listelenir. */
  const KIND_TONE = Object.freeze({ structure: '5', shape: '1', body: '2', fabric: '3', print: '4' });
  function pieceChips(p, lang, { inSet = false } = {}) {
    const en = isEn(lang), val = p.values || {}, attrs = [], fab = [];
    const add = (arr, kind, text) => arr.push({ kind, text: String(text) });
    const attr = (kind, id, skip = []) => {
      const x = val[id];
      if (x == null || x === UNSURE || skip.includes(x) || !applies(ATTR.get(id), p.family)) return;
      add(attrs, kind, label(id, x, lang));
    };
    // Set parçasında üst/alt giyim yazılmaz (parça harfi ve özelliklerinden belli).
    if (p.family && p.family !== 'top' && !(inSet && p.family === 'bottom')) add(attrs, p.family === UNSURE ? 'unknown' : 'shape', p.family === UNSURE ? `${en ? 'Family' : 'Aile'} ?` : familyLabel(p.family, lang));
    attr('structure', 'neckline'); attr('structure', 'closure', ['none']);
    attr('shape', 'sleeveLength', ['long']);
    for (const id of ['waist', 'legShape', 'legLength', 'dressLength', 'silhouette', 'filling']) attr('shape', id, ['none']);
    attr('body', 'construction', ['plain']);
    for (const d of Array.isArray(val.details) ? val.details : []) add(attrs, 'body', label('details', d, lang));
    const f = p.fabric || {};
    if (f.type) add(fab, 'fabric', [label('fabricType', f.type, lang) + (f.typeSource === 'ai' ? '*' : ''), f.brushing && BRUSHING[f.brushing] ? BRUSHING[f.brushing][en ? 'en' : 'tr'] : '', f.gsm != null ? f.gsm + ' gsm' : ''].filter(Boolean).join(' '));
    else add(fab, 'unknown', en ? 'Fabric ?' : 'Kumaş ?');
    if (f.compositionKey) add(fab, 'fabric', compositionShort(f.compositionKey));
    return { attrs, fab };
  }
  function printChip(rec, lang) {
    const en = isEn(lang), pr = rec.print || {};
    if (!pr.known) return { kind: 'unknown', text: en ? 'Print ?' : 'Baskı ?' };
    return { kind: 'print', text: pr.places.length ? pr.places.map(p => label('printPlacement', p, lang)).join('+') : (en ? 'No print' : 'Baskısız') };
  }
  /* Kullanıcıya görünen tek satır (Excel, filtre etiketi, ipucu). */
  function summary(rec, lang) { const p = summaryParts(rec, lang); return [p.construction, p.material].filter(Boolean).join(' · '); }
  /* İki bölüm: yapı (görselden) ve malzeme/baskı (kuraldan). Set: her parça "A: …" olarak. */
  function summaryParts(rec, lang) {
    const text = list => list.map(c => c.text).join(' · ');
    if (isSet(rec)) {
      // Parça başına "A: yapı · kumaş"; baskı tüm takım için sonda.
      return {
        construction: rec.parts.map(p => { const c = pieceChips(p, lang, { inSet: true }); return `${p.label}: ${text([...c.attrs, ...c.fab])}`; }).join(' | '),
        material: printChip(rec, lang).text,
      };
    }
    const c = pieceChips(pieces(rec)[0], lang);
    return { construction: text(c.attrs), material: text([...c.fab, printChip(rec, lang)]) };
  }

  /* ---------- Kartlar (Koleksiyon hücresi ve Sunum Stüdyosu ortak) ----------
     Ortak hücre kartı sistemi (ui-components .blCellLine/.blCellPart/.blCellTag[data-tone]/.blCellNone):
     yeni renk yok. Ton = özellik türü: yapı (yaka/kapama) 5, kalıp (kol boyu, bel, paça, boy, kesim,
     dolgu) 1, gövde ve detaylar 2, kumaş 3, baskı 4. Sınıf kodu kendi koduna göre sabit ton (1–5).
     Tek parça: üst satır kod + yapı, alt satır kumaş + baskı. Set: parça başına bir satır (parça harfi,
     özellikleri, kumaşı); ilk satırda "SET" kod kartı, baskı son satırda; tam set kodu ipucunda ve filtrede. */
  const codeTone = id => String((parseInt(hash(id), 36) % 5) + 1);
  function cards(rec, lang) {
    const code = rec.code || shortCode(rec), print = printChip(rec, lang);
    if (isSet(rec)) {
      const last = rec.parts.length - 1;
      // Satıra sığsın diye kod kartı kısa "SET" yazar; rengi tam set kodundan gelir (aynı set aynı renk).
      return { code, codeTone: codeTone(code), lines: rec.parts.map((p, i) => {
        const c = pieceChips(p, lang, { inSet: true });
        return { label: p.label, items: [...(i ? [] : [{ kind: 'code', text: 'SET', tone: codeTone(rec.classId || code) }]), ...c.attrs, ...c.fab, ...(i === last ? [print] : [])] };
      }) };
    }
    const c = pieceChips(pieces(rec)[0], lang);
    return { code, codeTone: codeTone(code), lines: [{ label: '', items: [{ kind: 'code', text: code, tone: codeTone(code) }, ...c.attrs] }, { label: '', items: [...c.fab, print] }] };
  }
  const escHtml = x => String(x == null ? '' : x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const chipHtml = c => (c.kind === 'unknown' ? `<span class="blCellNone">${escHtml(c.text)}</span>` : `<span class="blCellTag" data-tone="${c.kind === 'code' ? c.tone : KIND_TONE[c.kind]}">${escHtml(c.text)}</span>`);
  /* Sunum Stüdyosu / PPTX çip modeli (BLCellChips biçimi): tablodaki kartlarla aynı veri ve tonlar. */
  function chipLines(rec, lang) {
    // code: true → Sunum Stüdyosu "Sınıf kodu" kapalıyken bu çip çıkarılır.
    const item = x => (x.kind === 'unknown' ? { kind: 'none', t: x.text } : { kind: 'tag', t: x.text, tone: x.kind === 'code' ? x.tone : KIND_TONE[x.kind], ...(x.kind === 'code' ? { code: true } : {}) });
    return cards(rec, lang).lines.filter(l => l.items.length).map(l => ({ label: l.label, items: l.items.map(item) }));
  }
  function cardsHtml(rec, lang) {
    return cards(rec, lang).lines.map(l => {
      const chips = l.items.map(chipHtml).join('');
      return `<div class="blCellLine">${l.label ? `<span class="blCellPart">${escHtml(l.label)}</span><span class="blCellBody">${chips}</span>` : chips}</div>`;
    }).join('');
  }

  /* ---------- Parmak izi: girdi değişmedikçe yeniden sorulmaz ---------- */
  function fingerprint(input) {
    const i = input || {};
    return 'v' + TAXONOMY_VERSION + '-' + hash([clean(i.imageRef), clean(i.productType), clean(i.fabricText), clean(i.modelName), clean(i.extra)].join('\u0001'));
  }

  /* Yeniden sorma kararı için içerik parmak izi: görselin adresi değil, yalnız varlığı girer. Aynı görsel
     oturuma, sıralamaya veya görsel kaydının yüklenme anına göre farklı adresle gelebilir (renk satırı,
     paylaşılan depo / kayıt adresi); adres girdiğinde tüm modeller boşuna yeniden sorulur. Görseli
     değişen model "Seçili satırları yeniden sınıfla" ile yenilenir. */
  /* Kumaş metni de girmez: kumaş sunucuda kuralla (güncel PLM metninden) okunur, LCW AI'a yeniden
     sorulması gerekmez; metin değişince yalnız kayıtlı girdi eşitlenir (fabricKey). */
  function contentFingerprint(input) {
    const i = input || {};
    return fingerprint({ ...i, fabricText: '', imageRef: clean(i.imageRef) || i.hasImage === true ? 'image' : '' });
  }
  // Depo metni 2000 karakterde keser (model-class-store MAX_TEXT); anahtar aynı kesimle hesaplanır.
  const fabricKey = text => { const t = clean(text).slice(0, 2000).trim(); return t ? hash(t) : ''; };

  /* ---------- Set (takım) parçaları ----------
     LCW AI set modelinde her parçayı harf önekiyle yazar: "a.fam=top|a.neck=crew|b.fam=bottom|b.wst=…".
     Önekli cevap yoksa (eski okuma) düz değerler aileye göre bölünür: üst giyim özellikleri A'ya, alt
     giyim özellikleri B'ye; ortak özellikler (kapama, gövde, kalıp) A'ya, alt giyime özgü detaylar B'ye. */
  const PIECE_RX = /^([a-z])\.([a-z]{1,8})$/;
  const BOTTOM_DETAILS = new Set(['cargo_pocket', 'side_pockets']);
  function aiPieces(ai) {
    const out = new Map();
    for (const [k, val] of Object.entries(ai || {})) {
      const m = PIECE_RX.exec(k); if (!m) continue;
      const key = m[1].toUpperCase(); if (!out.has(key)) out.set(key, {});
      out.get(key)[m[2]] = val;
    }
    return [...out].sort((a, b) => a[0].localeCompare(b[0]));
  }
  function pieceFamily(raw) {
    const f = clean(raw.fam).toLowerCase();
    if (FAMILY_KEYS.includes(f) && f !== 'set') return f;
    if (raw.wst || raw.leg || raw.lgl) return 'bottom';
    if (raw.neck || raw.sll) return 'top';
    return UNSURE;
  }
  function splitSetValues(values) {
    const top = {}, bottom = {};
    for (const [id, x] of Object.entries(values || {})) {
      const a = ATTR.get(id); if (!a || id === 'details') continue;
      const onTop = a.families.includes('top'), onBottom = a.families.includes('bottom');
      if (onBottom && !onTop) bottom[id] = x; else top[id] = x;
    }
    const det = Array.isArray(values && values.details) ? values.details : [];
    top.details = det.filter(d => !BOTTOM_DETAILS.has(d) && !(d === 'drawcord' && bottom.waist));
    bottom.details = det.filter(d => BOTTOM_DETAILS.has(d) || (d === 'drawcord' && bottom.waist));
    for (const v of [top, bottom]) for (const [id, x] of Object.entries(v)) if (!applies(ATTR.get(id), v === top ? 'top' : 'bottom')) delete v[id];
    return [{ family: 'top', values: top }, { family: 'bottom', values: bottom }];
  }
  /* Filtre ve çapraz kontrol için birleşik görünüm: tekil özellikte ilk bilinen değer, detaylarda birleşim. */
  function mergedValues(parts) {
    const out = {};
    for (const p of parts) for (const [id, x] of Object.entries(p.values || {})) {
      if (Array.isArray(x)) out[id] = [...new Set([...(out[id] || []), ...x])].sort();
      else if (out[id] == null || out[id] === UNSURE) out[id] = x;
    }
    return out;
  }
  function setParts(ai, flatValues, fabrics) {
    const labels = fabrics.length > 1 ? fabrics.map(f => f.label).filter(Boolean) : [];
    const fabricFor = (lab, i) => { const f = fabrics.find(x => x.label === lab) || (fabrics.length > 1 ? fabrics[i] : null) || fabrics[0] || {}; const { label: _l, ...rest } = f; return rest; };
    const raw = aiPieces(ai);
    const list = raw.length
      ? raw.map(([lab, r]) => { const family = pieceFamily(r); const n = normalizeAi(r, { family: family === UNSURE ? '' : family, fabricKnown: true }); delete n.values.printPlacement; delete n.values.fabricType; return { label: lab, family, values: canonicalValues(n.values) }; })
      : splitSetValues(flatValues).map((p, i) => ({ label: labels[i] || String.fromCharCode(65 + i), ...p, values: canonicalValues(p.values) }));
    return list.map((p, i) => ({ ...p, fabric: fabricFor(p.label, i) }));
  }

  /* ---------- Elle düzeltme ----------
     Kullanıcı AI okumasını özellik bazında düzeltir. Düzeltme ayrı saklanır (türetilmiş depoya değil) ve her
     hesaplamada AI + kural sonucunun üzerine uygulanır; AI yeniden sınıflasa da düzeltilen özellik kalır.
     Yalnız sözlükteki değerler kabul edilir; aileye uymayan özellik uygulanmaz. Kumaş ve baskı kuraldan gelir. */
  const EDITABLE = Object.freeze(['neckline', 'closure', 'sleeveLength', 'waist', 'legShape', 'legLength', 'dressLength', 'silhouette', 'filling', 'construction', 'details']);
  function cleanManualValues(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    for (const id of EDITABLE) {
      if (!Object.prototype.hasOwnProperty.call(raw, id)) continue;
      const a = ATTR.get(id), allowed = new Set(a.values.map(x => x[0])), x = raw[id];
      if (a.multi) { if (Array.isArray(x)) out[id] = [...new Set(x.map(clean).filter(v => allowed.has(v)))].sort(); }
      else if (allowed.has(clean(x))) out[id] = clean(x);
    }
    return Object.keys(out).length ? out : null;
  }
  function sanitizeManual(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    const fam = clean(raw.family).toLowerCase();
    if (fam && fam !== 'set' && FAMILY_KEYS.includes(fam)) out.family = fam;
    const values = cleanManualValues(raw.values);
    if (values) out.values = values;
    if (raw.parts && typeof raw.parts === 'object') {
      const parts = {};
      for (const [k, p] of Object.entries(raw.parts).slice(0, 8)) {
        const label = clean(k).toUpperCase();
        const v = /^[A-Z]$/.test(label) ? cleanManualValues(p && p.values) : null;
        if (v) parts[label] = { values: v };
      }
      if (Object.keys(parts).length) out.parts = parts;
    }
    return Object.keys(out).length ? out : null;
  }
  function applyManual(rec, manual) {
    const used = [];
    const put = (target, family, values, prefix) => {
      for (const [id, x] of Object.entries(values || {})) {
        if (!EDITABLE.includes(id) || !applies(ATTR.get(id), family)) continue;
        target[id] = Array.isArray(x) ? [...x] : x; used.push(prefix + id);
      }
    };
    if (isSet(rec)) {
      rec.parts = rec.parts.map(p => {
        const m = manual.parts && manual.parts[p.label];
        if (!m) return p;
        const values = { ...p.values }; put(values, p.family, m.values, p.label + '.');
        return { ...p, values };
      });
      rec.values = mergedValues(rec.parts);
    } else {
      if (manual.family && manual.family !== rec.family) {
        rec.family = manual.family; used.push('family');
        rec.values = Object.fromEntries(Object.entries(rec.values || {}).filter(([id]) => applies(ATTR.get(id), rec.family)));
      }
      rec.values = { ...rec.values }; put(rec.values, rec.family, manual.values, '');
    }
    rec.conflicts = (rec.conflicts || []).filter(c => !used.includes(c.attr));
    if (used.length) rec.manual = { attrs: used, by: clean(manual.by).slice(0, 80), at: clean(manual.at).slice(0, 40) };
  }

  /* ---------- Bir modelin tam kaydı (sunucu çağırır) ---------- */
  /* fabricPieces: çok kumaşlı metinde parça başına [{ label, parsedFabric, override }] (A, B…); yoksa tek kumaş. */
  function buildRecord({ id, input = {}, ai = null, parsedFabric = null, fabricOverride = null, fabricPieces = null, bomEntry = null, manual = null, model = '', at = '' }) {
    const ruleFamily = familyFromProduct(input.productType) || familyFromProduct(input.extra);
    const fallbackFamily = ruleFamily ? '' : familyFallback(input.productType) || familyFallback(input.extra);
    // fabricOverride: aynı kumaş kodlu modellerin ortak (en eksiksiz) kumaş fasetleri — yazım farkı sınıfı bölmez.
    const fabric = fabricOverride ? { ...fabricOverride } : fabricFacets(parsedFabric);
    const aiFamily = ai ? clean(ai.fam || ai.family).toLowerCase() : '';
    const family = ruleFamily || (FAMILY_KEYS.includes(aiFamily) ? aiFamily : fallbackFamily);
    const norm = ai ? normalizeAi(ai, { family, fabricKnown: Boolean(fabric.type) }) : { family: family || UNSURE, values: {}, reason: '', suggestions: [], notes: ['no-ai'] };
    norm.values = canonicalValues(norm.values);
    if (!fabric.type && norm.values.fabricType && norm.values.fabricType !== UNSURE && !(Array.isArray(fabricPieces) && fabricPieces.length > 1)) { fabric.type = norm.values.fabricType; fabric.typeSource = 'ai'; }
    delete norm.values.fabricType;
    // Yalnız LCW AI "prt" yazdıysa görsel okuması vardır (boş = baskısız); hiç yazmadıysa bilinmiyor.
    const aiSaid = ai && Object.prototype.hasOwnProperty.call(ai, 'prt') && clean(ai.prt) !== UNSURE;
    const aiPrint = aiSaid ? (Array.isArray(norm.values.printPlacement) ? norm.values.printPlacement : []) : null;
    delete norm.values.printPlacement;
    const fabrics = Array.isArray(fabricPieces) && fabricPieces.length > 1
      ? fabricPieces.map(p => ({ label: clean(p.label).toUpperCase().slice(0, 1), ...(p.override ? { ...p.override } : fabricFacets(p.parsedFabric)) }))
      : [{ label: '', ...fabric }];
    let parts = null;
    if (norm.family === 'set' && ai) {
      parts = setParts(ai, norm.values, fabrics);
      norm.values = mergedValues(parts);
    }
    const rec = {
      id: clean(id), fp: fingerprint(input), cfp: contentFingerprint(input), taxonomy: TAXONOMY_VERSION,
      productType: clean(input.productType).slice(0, 80), fabricText: clean(input.fabricText),
      family: norm.family, familySource: ruleFamily ? 'rule' : FAMILY_KEYS.includes(aiFamily) ? 'ai' : fallbackFamily ? 'fallback' : 'ai',
      // Çok kumaşlı set dışı model (ör. gövde A + garni B): sınıfı ana kumaş (A) belirler; metnin tamamı tek kumaş gibi okunmaz.
      values: norm.values, fabric: parts ? { ...parts[0].fabric } : fabrics.length > 1 ? (({ label: _l, ...rest }) => rest)(fabrics[0]) : fabric, print: printFacets(bomEntry, aiPrint),
      image: Boolean(input.hasImage), reason: norm.reason, suggestions: norm.suggestions, notes: norm.notes,
      model: clean(model).slice(0, 60), at: clean(at).slice(0, 40),
    };
    if (parts) rec.parts = parts;
    rec.conflicts = crossCheck(rec);
    // Düzeltmeden önceki otomatik sonuç: düzenleyici "LCW AI" değerini gösterebilsin.
    if (manual) {
      rec.auto = { family: rec.family, values: { ...rec.values }, parts: isSet(rec) ? rec.parts.map(p => ({ label: p.label, family: p.family, values: { ...p.values } })) : undefined };
      applyManual(rec, manual);
    }
    const unknown = [...new Set(pieces(rec).flatMap(p => AI_ATTRS.filter(id => applies(ATTR.get(id), p.family) && ATTR.get(id).key && (p.values || {})[id] === UNSURE)))];
    rec.unknown = unknown;
    const fabricKnown = pieces(rec).every(p => p.fabric && p.fabric.type);
    rec.status = rec.family === UNSURE || pieces(rec).some(p => p.family === UNSURE) ? 'partial' : unknown.length || !fabricKnown ? 'partial' : 'complete';
    // Eski (baskı yerini içermeyen) okuma: baskı BOM'dan da bilinmiyorsa ya da set parçaları ayrı
    // okunmamışsa model yeniden sorulur (yalnız o modeller; yeni okumalar "prt" içerir, döngü olmaz).
    const oldAnswer = Boolean(input.hasImage) && !(ai && Object.prototype.hasOwnProperty.call(ai, 'prt'));
    rec.stale = oldAnswer && (!rec.print.known || Boolean(parts));
    rec.classKey = classKey(rec);
    rec.classId = classId(rec);
    rec.code = shortCode(rec);
    return rec;
  }

  return Object.freeze({
    TAXONOMY_VERSION, SOURCE, UNSURE, NA, FAMILIES, FAMILY_KEYS, ATTRIBUTES, AI_ATTRS, BRUSHING, PLACEMENT_LABELS,
    familyFromProduct, familyFallback, canonicalValues, EDITABLE, sanitizeManual, aiPieces, splitSetValues, attributesFor, label, familyLabel, attrName, promptVocabulary,
    sheetCode, verifyReceipt, parseLine, parseAnswer, normalizeAi,
    CODE, KIND_TONE, cards, cardsHtml, chipLines, dedupeComposition, fabricFacets, compositionShort, printFacets, crossCheck, classParts, classKey, classId, shortCode, summary, summaryParts, fingerprint, contentFingerprint, fabricKey, buildRecord, fold,
  });
});
