/* Buyer Log — PLM BOM Kontrol motoru (saf: DOM, ağ ve PLM istemcisi bilmez).
 *
 * İki katman, tek kural yeri:
 *
 * 1) Tutarlılık (modeller arası). Eski BOM Kontrol'ün kuralları aynen:
 *    Karşılaştırma birimi "slot"tur: BOM satırının kategori yolu (Ana Kategori
 *    › Kategori Grubu › Kategori). Bir slotta grubun çoğunluğunun kullandığı
 *    kod "baskın" koddur; baskın kodu taşımayan veya azınlık kodu taşıyan model
 *    sapmadır (ör. önceki sezondan kopyalanıp eski etiket koduyla kalmış
 *    model). Kullanıcı slotu "Ortak" ya da "Model bazlı" işaretler; işaret kod
 *    değil kategori yoluna bağlıdır. İşaretsiz slot otomatik yorumlanır: baskın
 *    kod grubun en az AUTO_COMMON_RATIO'sunda varsa olası sapma (uyarı), yoksa
 *    model bazlı sayılır.
 *
 * 2) Bütünlük (model içi, Y1–Y9): ana kumaş eşleşmesi, gsm/kompozisyon,
 *    kütüphane onayı, lisanslı baskı onayı ve markası, RFID trimi; takımda her
 *    parça ayrı denetlenir. Onay değerleri bilinmiyorsa kural "doğrulanamadı"
 *    döner; tahminle hata üretilmez.
 *
 * 3) Kalem görünümü ve kalem kuralları (CP BOM Kontrol penceresi). Yalnız
 *    kumaş (Material) ve süsleme (baskı/nakış: Embellishment) dışındaki
 *    kalemler (etiket, askılık, düğme, ambalaj…) değerlendirilir
 *    (isCheckedItem — tek yer). itemMatrix() 1. katmanın kurallarını her grup
 *    (ör. klasman) içinde ayrı çalıştırır: bir klasmanda baskın olan koddan
 *    sapan model, tüm kapsamda çoğunluk oluşmasa da yakalanır. Kalem kuralları
 *    (evaluateRules) kullanıcının yazdığı açık beklentilerdir: "X yalnız şu
 *    lisanslarda", "Y şu sezonda olmamalı" gibi.
 *
 * Girdi sözleşmesi (normalize; ham PLM yanıtı buraya gelmez, adaptör üretir):
 *   model = {
 *     plmId, label, dims,                  // CP satırlarından (modelsFromRows)
 *     bom: { status: 'full'|'partial'|'missing', components: [BomComponent],
 *            fabricFields: true },         // yalnız canlı BOM okumasında
 *     general: { mainMaterialId, licenseBrandId, licenseCharacterId, rfIdTrimId, isSet },
 *     children: [{ part: 'A', plmId, label, general, bom }],   // yalnız takım
 *   }
 *   'full' = BOM PLM'den eksiksiz okundu (boş olabilir); 'partial' = bir kısmı
 *   okunamadı; 'missing' = hiç okunamadı. Takımda ana modelin kendi `bom`'u
 *   verilmemişse (PLM'de o düzeyde BOM yok) yalnız parçalar değerlendirilir.
 *   BomComponent = GetStyleBomInformation styleBomComponents[] satırı (ad
 *   alanları trim'li): componentType (Material/Trim/Embellishment), componentId,
 *   componentCode, componentName, mainCategoryName, categoryGroupName,
 *   categoryName, weight (gsm), compositionTypeNames[], labelPlacementName,
 *   isMain, description, prefix, gauge, quantity (=1, sarfiyat değildir).
 *   fabricFields: true yalnız satırlar isMain/weight/compositionTypeNames ile
 *   canlı okunduysa verilir. Yerel BOM deposu bu alanları tutmaz; o veriyle
 *   Y1–Y3 "doğrulanamadı" döner, Y8 (RFID trimi) yine çalışır.
 *   library = { material: {[materialId]: Fabric}, trim: {[trimId]: TrimLike},
 *               embellishment: {[trimId]: TrimLike} } — PLM veri katmanının
 *     fabricById / trimById / embellishmentById çıktısı olduğu gibi:
 *     Fabric.materialCompositionList[{ compositionTypeName, rate }];
 *     TrimLike.workflowStatusId/Name, graphicApprovalStatusId/Name,
 *     licenseBrandId/Name. Okunamayan kayıt sözlükte yer almaz.
 *   `is…` alanlarında null "girilmemiş"tir, false geçerli cevaptır.
 *
 * Lisans kuralı (lisanssız marka tanımı) bu dosyada YOKTUR: options.licence,
 * PLM veri katmanının lisans modülünün (resolveLicense, isNoLicenseBrand,
 * STATUS) kendisidir. Verilmezse lisans kuralları (Y6, Y7) doğrulanamadı döner.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BLPlmBomControlEngine = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const SLOT_LEVELS = Object.freeze(['main', 'group', 'category']);
  const MARKS = Object.freeze(['common', 'model']);
  const AUTO_COMMON_RATIO = 0.6;
  const MIN_AUTO_GROUP = 3;
  const MAX_MARKS = 2000;
  const BOM_STATUSES = Object.freeze(['full', 'partial', 'missing']);
  const RULES = Object.freeze(['Y1', 'Y2', 'Y3', 'Y4', 'Y5', 'Y6', 'Y7', 'Y8', 'Y9']);
  const COMPOSITION_TOLERANCE = 0.01;
  const collator = new Intl.Collator('tr', { numeric: true });
  const compare = (a, b) => collator.compare(String(a), String(b));

  function clean(value, max = 300) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
  }
  /* tr-TR küçük harf ICU üzerinden çağrı başına ~3 µs sürer ve aynı kategori/
     kod metinleri binlerce satırda tekrar eder (1500 model × 24 kalemde soğuk
     hesabın yarısı). Saf dönüşüm olduğu için kısa metinlerin sonucu sınırlı bir
     tabloda tutulur; tablo dolunca boşaltılır (çıktı değişmez). */
  const NORM_CACHE_LIMIT = 10000;
  const NORM_CACHE_MAX_LENGTH = 160;
  const normCache = new Map();
  function norm(value) {
    const text = clean(value, 500);
    if (text.length > NORM_CACHE_MAX_LENGTH) return text.toLocaleLowerCase('tr-TR');
    let out = normCache.get(text);
    if (out === undefined) {
      out = text.toLocaleLowerCase('tr-TR');
      if (normCache.size >= NORM_CACHE_LIMIT) normCache.clear();
      normCache.set(text, out);
    }
    return out;
  }
  function slotLevel(value) {
    return SLOT_LEVELS.includes(value) ? value : 'category';
  }
  /* PLM kimlikleri sayı ya da sayı metni gelebilir; pozitif tam sayı değilse boş. */
  function idOf(value) {
    let text = clean(value, 80).replace(/^_+/, '');
    if (/^\d+\.0+$/.test(text)) text = text.slice(0, text.indexOf('.'));
    text = text.replace(/^0+(?=\d)/, '');
    return /^\d+$/.test(text) && Number(text) > 0 ? text : '';
  }
  function bomStatusOf(bom) {
    const status = bom && bom.status;
    return BOM_STATUSES.includes(status) ? status : 'missing';
  }
  function componentsOf(bom) {
    return bom && Array.isArray(bom.components) ? bom.components : [];
  }
  function childrenOf(model) {
    return model && Array.isArray(model.children) ? model.children.filter(child => child && typeof child === 'object') : [];
  }

  /* ---------------- 1) Tutarlılık (eski kurallar) ---------------- */

  /* Slot yolu: seçilen düzeye kadar dolu kategori adları. Takım (Set Style)
     parçası analiz anahtarına girer (A:Kumaş ile B:Kumaş ayrı karşılaştırılır)
     ama işaret anahtarına girmez: "Kumaş ortak" işareti tüm parçalara uyar.
     Aynı bileşen her kırılım düğümünde yeniden analiz edilir; yerel ayarlı
     küçük harf dönüşümü pahalıdır. Sonuç bileşen nesnesi + düzey başına
     önbelleğe alınır (nesne değişmez kabul edilir). */
  const slotCache = new WeakMap();
  const codeCache = new WeakMap();
  function slotOf(component, level) {
    const lvl = slotLevel(level);
    const cacheable = component && typeof component === 'object';
    const cached = cacheable && slotCache.get(component);
    if (cached && cached[lvl]) return cached[lvl];
    const value = computeSlot(component, lvl);
    if (cacheable) slotCache.set(component, { ...(cached || {}), [lvl]: value });
    return value;
  }
  function computeSlot(component, lvl) {
    const raw = [component && component.mainCategoryName];
    if (lvl !== 'main') raw.push(component && component.categoryGroupName);
    if (lvl === 'category') raw.push(component && component.categoryName);
    const parts = raw.map(item => clean(item, 160)).filter(Boolean);
    const label = parts.length ? parts.join(' › ') : '—';
    const markKey = lvl + ':' + (parts.length ? parts.map(norm).join('>') : '-');
    const part = clean(component && component.setPart, 20);
    return { markKey, key: (part ? part + '|' : '') + markKey, label, part };
  }
  /* Kalem kimliği: kod, yoksa ad, yoksa kullanım yeri (eski kural aynen). */
  function codeOf(component) {
    if (!component || typeof component !== 'object') return null;
    if (codeCache.has(component)) return codeCache.get(component);
    const value = computeCode(component);
    codeCache.set(component, value);
    return value;
  }
  function computeCode(component) {
    const code = clean(component && component.componentCode, 120);
    const name = clean(component && component.componentName, 300);
    const description = clean(component && component.description, 300);
    const identity = code || name || description;
    return identity ? { key: norm(identity), code: code || identity, name, description } : null;
  }

  function normalizeMarks(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [key, value] of Object.entries(raw).slice(0, MAX_MARKS)) {
      const k = clean(key, 600);
      if (k && MARKS.includes(value)) out[k] = value;
    }
    return out;
  }

  /* Modelin karşılaştırmaya giren BOM durumu. Takımda bütün parçaların (ve
     verilmişse ana modelin) BOM'u tam okunmuş olmalı; hiçbiri okunamadıysa
     'missing', bir kısmı okunamadıysa 'partial'. */
  function bomStatus(model) {
    const children = childrenOf(model);
    if (!children.length) return bomStatusOf(model && model.bom);
    const statuses = children.map(child => bomStatusOf(child.bom));
    if (model.bom) statuses.push(bomStatusOf(model.bom));
    if (statuses.every(status => status === 'full')) return 'full';
    if (statuses.every(status => status === 'missing')) return 'missing';
    return 'partial';
  }
  /* Karşılaştırma listesi: ana modelin kalemleri + parça etiketiyle parçaların
     kalemleri. Parça kalemleri parça nesnesi başına bir kez kopyalanır ki
     slot/kod önbelleği yeniden çizimlerde de tutsun. */
  const partComponentCache = new WeakMap();
  function partComponents(child) {
    const part = clean(child.part, 20);
    const cached = partComponentCache.get(child);
    if (cached && cached.part === part) return cached.list;
    const list = componentsOf(child.bom).filter(Boolean).map(component => ({ ...component, setPart: part }));
    partComponentCache.set(child, { part, list });
    return list;
  }
  function consistencyComponents(model) {
    const own = componentsOf(model && model.bom);
    const children = childrenOf(model);
    if (!children.length) return own;
    return own.concat(...children.map(partComponents));
  }

  /* models: [{ plmId, label, bom, children }]
     İki aşama: aggregate() modelleri slot/kod dağılımına toplar (pahalı; yalnız
     kapsam veya kalem düzeyi değişince); evaluate() işaretlere göre durum ve
     sapmaları çıkarır (ucuz; her işaret tıklamasında). analyze() ikisini
     birlikte çağırır. Sonuç yalnız verilen model kümesine aittir. */
  function aggregate(models, slotLevelValue) {
    const level = slotLevel(slotLevelValue);
    const list = Array.isArray(models) ? models.filter(model => model && typeof model === 'object') : [];
    // Tam okunmuş boş BOM da karşılaştırmaya girer (ortak kalemleri 'absent' olur).
    const withBom = list.filter(model => bomStatus(model) === 'full');
    const withSet = new Set(withBom);
    const excluded = list.filter(model => !withSet.has(model));
    const noBom = excluded.map(model => model.plmId).filter(Boolean);
    const partial = excluded.filter(model => bomStatus(model) === 'partial').map(model => model.plmId).filter(Boolean);
    const n = withBom.length;
    const slots = new Map();

    for (const model of withBom) {
      for (const component of consistencyComponents(model)) {
        const code = codeOf(component);
        if (!code) continue;
        const slot = slotOf(component, level);
        let entry = slots.get(slot.key);
        if (!entry) {
          entry = { key: slot.key, markKey: slot.markKey, label: slot.label, part: slot.part, models: new Set(), codes: new Map() };
          slots.set(slot.key, entry);
        }
        entry.models.add(model.plmId);
        let item = entry.codes.get(code.key);
        if (!item) {
          item = { key: code.key, code: code.code, name: code.name, description: code.description, models: new Set(), qty: new Map() };
          entry.codes.set(code.key, item);
        }
        item.models.add(model.plmId);
        if (!item.name && code.name) item.name = code.name;
        if (!item.description && code.description) item.description = code.description;
        const quantity = Number(component.quantity);
        if (component.quantity != null && Number.isFinite(quantity)) {
          // Aynı modelde aynı kod birden çok satırda geçebilir: toplanır.
          item.qty.set(model.plmId, (item.qty.get(model.plmId) || 0) + quantity);
        }
      }
    }

    const out = [];
    for (const entry of slots.values()) {
      const codes = [...entry.codes.values()].map(item => {
        const counts = new Map();
        for (const value of item.qty.values()) {
          const rounded = Math.round(value * 10000) / 10000;
          counts.set(rounded, (counts.get(rounded) || 0) + 1);
        }
        return {
          key: item.key,
          code: item.code,
          name: item.name,
          description: item.description,
          count: item.models.size,
          ratio: n ? item.models.size / n : 0,
          plmIds: [...item.models],
          majority: n > 0 && item.models.size / n > 0.5,
          quantities: [...counts.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value - b.value),
        };
      }).sort((a, b) => b.count - a.count || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
      out.push({ key: entry.key, markKey: entry.markKey, label: entry.label, part: entry.part, models: entry.models, codeModels: entry.codes, codes });
    }
    out.sort((a, b) => compare(a.part, b.part) || compare(a.label, b.label));
    return { slotLevel: level, modelCount: list.length, bomPlmIds: withBom.map(model => model.plmId), noBom, partial, slots: out };
  }

  function evaluate(agg, options = {}) {
    const marks = normalizeMarks(options.marks);
    const autoRatio = Number.isFinite(Number(options.autoRatio)) ? Number(options.autoRatio) : AUTO_COMMON_RATIO;
    const bomPlmIds = agg.bomPlmIds;
    const n = bomPlmIds.length;
    const flagged = new Map();
    const out = [];
    for (const entry of agg.slots) {
      const codes = entry.codes;
      const mark = marks[entry.markKey] || '';
      const top = codes[0] || null;
      const majorities = codes.filter(item => item.majority);
      let mode;
      if (mark === 'model') mode = 'model';
      else if (mark === 'common') mode = majorities.length ? 'common' : 'scattered';
      else mode = n >= MIN_AUTO_GROUP && top && top.ratio >= autoRatio ? 'auto-common' : 'auto-model';

      const findings = [];
      if (mode === 'common' || mode === 'auto-common') {
        const severity = mode === 'common' ? 'error' : 'warning';
        const has = (item, plmId) => entry.codeModels.get(item.key).models.has(plmId);
        const minorities = codes.filter(item => !item.majority);
        for (const plmId of bomPlmIds) {
          if (!entry.models.has(plmId)) {
            // Ortak olması beklenen kalem bu modelin BOM'unda hiç yok.
            findings.push({ plmId, kind: 'absent', missing: majorities.map(item => item.code), extra: [], severity });
            continue;
          }
          const missing = majorities.filter(item => !has(item, plmId)).map(item => item.code);
          const extra = minorities.filter(item => has(item, plmId)).map(item => item.code);
          if (missing.length || extra.length) findings.push({ plmId, kind: 'different', missing, extra, severity });
        }
      }
      for (const finding of findings) {
        const prev = flagged.get(finding.plmId) || { errors: 0, warnings: 0 };
        if (finding.severity === 'error') prev.errors += 1; else prev.warnings += 1;
        flagged.set(finding.plmId, prev);
      }
      out.push({
        key: entry.key,
        markKey: entry.markKey,
        label: entry.label,
        part: entry.part,
        mark,
        mode,
        presence: { count: entry.models.size, ratio: n ? entry.models.size / n : 0 },
        codes,
        findings,
      });
    }

    // aggregate() parça/etiket sırasını verir; sıralama kararlıdır.
    const rank = { common: 0, scattered: 1, 'auto-common': 2, 'auto-model': 3, model: 4 };
    out.sort((a, b) => (b.findings.length > 0) - (a.findings.length > 0) || rank[a.mode] - rank[b.mode]);

    let errors = 0, warnings = 0;
    for (const slot of out) for (const finding of slot.findings) {
      if (finding.severity === 'error') errors += 1; else warnings += 1;
    }
    return {
      slotLevel: agg.slotLevel,
      modelCount: agg.modelCount,
      bomModelCount: n,
      noBom: agg.noBom,
      partial: agg.partial,
      slots: out,
      flagged,
      summary: {
        commonSlots: out.filter(slot => slot.mode === 'common' || slot.mode === 'auto-common').length,
        modelSlots: out.filter(slot => slot.mode === 'model' || slot.mode === 'auto-model').length,
        scatteredSlots: out.filter(slot => slot.mode === 'scattered').length,
        errors,
        warnings,
        flaggedModels: flagged.size,
      },
    };
  }

  function analyze(models, options = {}) {
    return evaluate(aggregate(models, options.slotLevel), options);
  }

  /* CP satırları model/renk bazlıdır; BOM model (PLM ID) bazlıdır. Aynı PLM
     ID'nin satırları tek modelde birleşir; bir alanda farklı değerler varsa
     görüntü için sıralı birleşik değer (dims), kural eşleşmesi için değer
     listesi (dimValues) verilir. Boş değer ikisine de girmez. */
  function modelsFromRows(rows, options = {}) {
    const plmIdOf = typeof options.plmIdOf === 'function' ? options.plmIdOf : row => clean(row && row['PLM ID'], 40);
    const labelOf = typeof options.labelOf === 'function' ? options.labelOf : row => clean(row && row['Model Name'], 200);
    const fields = (Array.isArray(options.fields) ? options.fields : []).map(item => clean(item, 120)).filter(Boolean);
    const getValue = typeof options.getValue === 'function' ? options.getValue : (row, field) => row && row[field];
    const byId = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      const plmId = plmIdOf(row);
      if (!plmId) continue;
      let model = byId.get(plmId);
      if (!model) {
        model = { plmId, label: '', rowCount: 0, values: new Map() };
        byId.set(plmId, model);
      }
      model.rowCount += 1;
      if (!model.label) model.label = labelOf(row);
      for (const field of fields) {
        const value = clean(getValue(row, field), 300);
        if (!value) continue;
        if (!model.values.has(field)) model.values.set(field, new Set());
        model.values.get(field).add(value);
      }
    }
    return [...byId.values()].map(model => {
      const dims = {};
      const dimValues = {};
      for (const [field, values] of model.values) {
        dimValues[field] = [...values].sort((a, b) => compare(a, b));
        dims[field] = dimValues[field].join(' / ');
      }
      return { plmId: model.plmId, label: model.label, rowCount: model.rowCount, dims, dimValues };
    });
  }

  /* ---------------- 2) Bütünlük (model içi, Y1–Y9) ---------------- */

  const LIBRARY_TYPES = Object.freeze({ material: 'material', trim: 'trim', embellishment: 'embellishment' });
  function libraryTypeOf(component) {
    return LIBRARY_TYPES[norm(component && component.componentType)] || '';
  }
  /* Onaylı değer kümesi: dizi verilmemişse "bilinmiyor" (null) — kural
     doğrulanamadı döner. Boş dizi bilinçli "hiçbir değer onaylı değil"dir. */
  function approvalSet(list) {
    return Array.isArray(list) ? new Set(list.map(idOf).filter(Boolean)) : null;
  }
  /* Kütüphane ayrıntısı hangi kayıtta bir kurala yarar: kumaş (Y4), baskı
     (Y6/Y7); trim yalnız Y5 içindir ve onaylı iş akışı değerleri bilinmeden
     okunması sonucu değiştirmez. Okuma listesi de buradan çıkar (libraryRequests). */
  function needsDetail(type, ctx) {
    return type === 'material' || type === 'embellishment' || (type === 'trim' && Boolean(ctx && ctx.workflowApproved));
  }
  function libraryDetail(library, type, componentId) {
    const bucket = library && type && library[type];
    if (!bucket || !componentId) return null;
    const detail = bucket instanceof Map ? bucket.get(componentId) : bucket[componentId];
    return detail && typeof detail === 'object' ? detail : null;
  }
  function hasCompositionNames(value) {
    return Array.isArray(value) && value.some(item => clean(item, 200));
  }
  function positiveNumber(value) {
    if (value == null || value === '') return false;
    const number = Number(value);
    return Number.isFinite(number) && number > 0;
  }
  function componentRef(component) {
    return {
      componentType: clean(component && component.componentType, 40),
      componentId: idOf(component && component.componentId),
      componentName: clean(component && component.componentName, 300),
    };
  }
  function finding(rule, kind, severity, part, extra) {
    return { rule, kind, severity, part, ...extra };
  }
  /* Lisans durumu PLM veri katmanının lisans modülünden okunur:
     'licensed' | 'unlicensed' | 'unknown'. Modül verilmemişse 'unavailable'. */
  function licenceKind(general, licenceApi) {
    if (!licenceApi || typeof licenceApi.resolveLicense !== 'function') return 'unavailable';
    const status = licenceApi.resolveLicense(general && typeof general === 'object' ? general : null).status;
    const S = licenceApi.STATUS || {};
    if (status === S.UNLICENSED) return 'unlicensed';
    if (status === S.RESOLVED || status === S.NEEDS_CHARACTER) return 'licensed';
    return 'unknown';
  }

  /* Tek değerlendirme birimi: tekil model ya da takım parçası (veya takımın
     ana modeli). trimPool: Y8'de RFID triminin aranacağı Trim satırları. */
  function checkUnit(unit, ctx) {
    const out = [];
    const part = unit.part;
    const general = unit.general && typeof unit.general === 'object' ? unit.general : null;
    const hasBom = unit.bom !== undefined;
    const status = bomStatusOf(unit.bom);
    const components = status === 'full' ? componentsOf(unit.bom).filter(Boolean) : [];
    const typed = components.map(component => ({ component, type: libraryTypeOf(component) }));
    const materials = typed.filter(item => item.type === 'material').map(item => item.component);
    const trims = typed.filter(item => item.type === 'trim').map(item => item.component);
    const embellishments = typed.filter(item => item.type === 'embellishment').map(item => item.component);

    if (hasBom && status !== 'full') out.push(finding('bom', 'unread', 'unverified', part, { status }));
    if (!general && unit.requireGeneral) out.push(finding('general', 'unread', 'unverified', part, {}));
    const bomReady = hasBom && status === 'full';

    /* Y1–Y3 BOM satırının kumaş alanlarını (isMain, weight,
       compositionTypeNames) ister. Bu alanlar yalnız canlı BOM okumasında
       vardır (bom.fabricFields === true); yerel BOM deposu tutmaz. Okunmamış
       alan "girilmemiş" sayılmaz: kural tek bir "doğrulanamadı" bulgusu verir. */
    const fabricFieldsRead = bomReady && unit.bom.fabricFields === true;

    // Y1 — genel bilgideki ana kumaş = BOM'daki tek isMain Material satırı.
    const y1Applies = Boolean(general && bomReady && !(unit.setParent && !idOf(general.mainMaterialId)));
    const mainId = y1Applies ? idOf(general.mainMaterialId) : '';
    if (y1Applies && !mainId) out.push(finding('Y1', 'general-missing', 'error', part, { fixIn: ['general'] }));
    else if (y1Applies && fabricFieldsRead) {
      const mains = materials.filter(component => component.isMain === true);
      if (!mains.length) out.push(finding('Y1', 'bom-main-missing', 'error', part, { expected: mainId, fixIn: ['bom'] }));
      else if (mains.length > 1) out.push(finding('Y1', 'bom-main-multiple', 'error', part, { expected: mainId, actual: mains.map(item => idOf(item.componentId)), fixIn: ['bom'] }));
      else if (idOf(mains[0].componentId) !== mainId) out.push(finding('Y1', 'mismatch', 'error', part, { ...componentRef(mains[0]), expected: mainId, actual: idOf(mains[0].componentId), fixIn: ['general', 'bom'] }));
    }
    if (bomReady && !fabricFieldsRead && (materials.length || mainId)) out.push(finding('bom', 'fabric-fields-unread', 'unverified', part, {}));

    // Y2 / Y3 — BOM'daki her kumaş satırında gsm ve kompozisyon girilmiş olmalı.
    for (const component of fabricFieldsRead ? materials : []) {
      if (!positiveNumber(component.weight)) out.push(finding('Y2', 'gsm-missing', 'warning', part, { ...componentRef(component), fixIn: ['bom'] }));
      if (!hasCompositionNames(component.compositionTypeNames)) out.push(finding('Y3', 'composition-missing', 'warning', part, { ...componentRef(component), fixIn: ['bom'] }));
    }

    // Kütüphane detayı her kayıt için bir kez değerlendirilir (aynı kumaş iki satırda olabilir).
    const seen = new Set();
    const library = [];
    for (const { component, type } of typed) {
      const ref = componentRef(component);
      if (!type || !ref.componentId) continue;
      const key = type + ':' + ref.componentId;
      if (seen.has(key)) continue;
      seen.add(key);
      const detail = libraryDetail(ctx.library, type, ref.componentId);
      if (!detail && needsDetail(type, ctx)) out.push(finding('library', 'detail-unread', 'unverified', part, { ...ref }));
      library.push({ type, ref, detail });
    }

    // Y4 — kumaş detayındaki kompozisyon yüzdeleri toplamı %100.
    for (const { type, ref, detail } of library) {
      if (type !== 'material' || !detail) continue;
      const list = detail.materialCompositionList;
      if (!Array.isArray(list)) { out.push(finding('Y4', 'composition-unread', 'unverified', part, { ...ref })); continue; }
      const total = list.reduce((sum, item) => {
        const value = Number(item && item.rate);
        return Number.isFinite(value) ? sum + value : sum;
      }, 0);
      if (Math.abs(total - 100) > COMPOSITION_TOLERANCE) {
        out.push(finding('Y4', 'composition-total', 'error', part, { ...ref, expected: 100, actual: Math.round(total * 100) / 100, fixIn: ['fabric'] }));
      }
    }

    // Y5 — kütüphane kaydı (kumaş/trim/baskı) iş akışında onaylı. Detayda iş
    // akışı durumu yoksa (ör. kumaş detayı bu alanı taşımıyor) doğrulanamaz.
    // Onaylı değerler bilinmiyorsa kayıt okunmadan da sonuç aynıdır: doğrulanamadı.
    if (!ctx.workflowApproved) {
      if (library.length) out.push(finding('Y5', 'approval-values-unknown', 'unverified', part, { componentIds: library.map(item => item.ref.componentId) }));
    } else {
      const withDetail = library.filter(item => item.detail);
      const withStatus = withDetail.filter(item => idOf(item.detail.workflowStatusId));
      const withoutStatus = withDetail.filter(item => !idOf(item.detail.workflowStatusId));
      if (withoutStatus.length) out.push(finding('Y5', 'workflow-unread', 'unverified', part, { componentIds: withoutStatus.map(item => item.ref.componentId) }));
      for (const { type, ref, detail } of withStatus) {
        const statusId = idOf(detail.workflowStatusId);
        if (!ctx.workflowApproved.has(statusId)) {
          out.push(finding('Y5', 'library-not-approved', 'warning', part, { ...ref, actual: statusId, actualName: clean(detail.workflowStatusName, 160), fixIn: [type === 'material' ? 'fabric' : type] }));
        }
      }
    }

    // Y6 / Y7 — baskının grafik onayı ve lisans markası modelin lisansına uygun.
    const prints = library.filter(item => item.type === 'embellishment');
    const printsWithDetail = prints.filter(item => item.detail);
    const printIds = list => list.map(item => item.ref.componentId);
    const kind = unit.licenceUnread ? 'unread' : licenceKind(unit.licenceGeneral, ctx.licence);
    const modelBrand = idOf(unit.licenceGeneral && unit.licenceGeneral.licenseBrandId);
    if (!prints.length || kind === 'unread') {
      // Baskı yok ya da lisansı belirleyecek genel bilgi okunamadı ('general' bulgusu yukarıda).
    } else if (kind === 'unavailable' || kind === 'unknown' || (kind === 'licensed' && !modelBrand)) {
      const reason = kind === 'unavailable' ? 'licence-rule-unavailable' : 'model-licence-unknown';
      out.push(finding('Y6', reason, 'unverified', part, { componentIds: printIds(prints), fixIn: ['general'] }));
      out.push(finding('Y7', reason, 'unverified', part, { componentIds: printIds(prints), fixIn: ['general'] }));
    } else if (printsWithDetail.length) {
      if (kind === 'licensed') {
        if (!ctx.graphicApproved) {
          out.push(finding('Y6', 'approval-values-unknown', 'unverified', part, { componentIds: printIds(printsWithDetail) }));
        } else {
          for (const { ref, detail } of printsWithDetail) {
            const statusId = idOf(detail.graphicApprovalStatusId);
            if (!ctx.graphicApproved.has(statusId)) {
              out.push(finding('Y6', 'graphic-not-approved', 'error', part, { ...ref, actual: statusId, actualName: clean(detail.graphicApprovalStatusName, 160), fixIn: ['embellishment'] }));
            }
          }
        }
      }
      for (const { ref, detail } of printsWithDetail) {
        const printBrand = idOf(detail.licenseBrandId);
        // Markasız ya da lisanssız markalı baskı uyuşmazlık değildir (lisanssız kuralı veri katmanında).
        if (!printBrand || ctx.licence.isNoLicenseBrand(detail.licenseBrandId, detail.licenseBrandName, detail.licenseBrandCode)) continue;
        if (kind === 'unlicensed' || printBrand !== modelBrand) {
          out.push(finding('Y7', 'licence-brand-mismatch', 'error', part, { ...ref, expected: kind === 'unlicensed' ? '' : modelBrand, actual: printBrand, actualName: clean(detail.licenseBrandName, 200), fixIn: ['embellishment', 'general'] }));
        }
      }
    }

    // Y8 — genel bilgideki RFID trimi BOM'un Trim satırlarında.
    const rfIdTrimId = general ? idOf(general.rfIdTrimId) : '';
    // Takımın ana modelinde arama havuzu bütün takımdır; bir parça okunamadıysa (null) kural atlanır.
    const pool = unit.setParent ? unit.trimPool : (bomReady ? trims : null);
    if (rfIdTrimId && pool && !pool.some(component => idOf(component.componentId) === rfIdTrimId)) {
      out.push(finding('Y8', 'rfid-trim-missing', 'error', part, { expected: rfIdTrimId, fixIn: ['bom', 'general'] }));
    }
    return out;
  }

  /* Tek model için okunması gereken kütüphane kayıtları (tekil, BOM sırasıyla).
     Yalnız tam okunmuş BOM'lar ve bir kurala yarayan kayıtlar listelenir. */
  function libraryRequests(model, options = {}) {
    const ctx = { workflowApproved: approvalSet(options.approval && options.approval.libraryWorkflowIds) };
    const boms = [model && model.bom, ...childrenOf(model).map(child => child.bom)];
    const seen = new Set();
    const out = [];
    for (const bom of boms) {
      if (bomStatusOf(bom) !== 'full') continue;
      for (const component of componentsOf(bom)) {
        const type = libraryTypeOf(component);
        const id = idOf(component && component.componentId);
        if (!type || !id || !needsDetail(type, ctx) || seen.has(type + ':' + id)) continue;
        seen.add(type + ':' + id);
        out.push({ type, id });
      }
    }
    return out;
  }

  function integrityOf(model, options = {}) {
    const ctx = {
      library: options.library || null,
      licence: options.licence && typeof options.licence.resolveLicense === 'function' && typeof options.licence.isNoLicenseBrand === 'function' ? options.licence : null,
      workflowApproved: approvalSet(options.approval && options.approval.libraryWorkflowIds),
      graphicApproved: approvalSet(options.approval && options.approval.graphicApprovalIds),
    };
    const general = model && model.general && typeof model.general === 'object' ? model.general : null;
    const children = childrenOf(model);
    const findings = [];
    const isSet = children.length > 0 || (general && general.isSet === true);
    if (!isSet) {
      findings.push(...checkUnit({ part: '', general, bom: model && model.bom, licenceGeneral: general, licenceUnread: !general, requireGeneral: true }, ctx));
    } else {
      // Y9 — takımda her parça ayrı denetlenir; parça lisansı boşsa ana modelinki geçerlidir.
      if (!children.length) findings.push(finding('Y9', 'set-children-missing', 'unverified', '', {}));
      const allTrims = [];
      for (const child of children) {
        if (bomStatusOf(child.bom) === 'full') allTrims.push(...componentsOf(child.bom).filter(item => libraryTypeOf(item) === 'trim'));
      }
      if (model.bom && bomStatusOf(model.bom) === 'full') allTrims.push(...componentsOf(model.bom).filter(item => libraryTypeOf(item) === 'trim'));
      const everyBomRead = children.length > 0 && children.every(child => bomStatusOf(child.bom) === 'full') && (!model.bom || bomStatusOf(model.bom) === 'full');
      // Ana model: kendi BOM'u verilmişse onu, RFID trimini bütün takımın Trim satırlarında arar.
      findings.push(...checkUnit({
        part: '', general, bom: model.bom, licenceGeneral: general, licenceUnread: !general,
        requireGeneral: true, setParent: true, trimPool: everyBomRead ? allTrims : null,
      }, ctx));
      for (const child of children) {
        const childGeneral = child.general && typeof child.general === 'object' ? child.general : null;
        // Parçanın lisansı PLM'de girilmemişse ana modelinki geçerlidir.
        const own = childGeneral && ['licensed', 'unlicensed'].includes(licenceKind(childGeneral, ctx.licence));
        findings.push(...checkUnit({
          part: clean(child.part, 20), general: childGeneral, bom: child.bom === undefined ? { status: 'missing' } : child.bom,
          licenceGeneral: own ? childGeneral : (general || childGeneral), licenceUnread: !childGeneral && !general, requireGeneral: true,
        }, ctx));
      }
    }
    const count = severity => findings.filter(item => item.severity === severity).length;
    return { plmId: model && model.plmId, findings, errors: count('error'), warnings: count('warning'), unverified: count('unverified') };
  }

  function analyzeIntegrity(models, options = {}) {
    const byModel = new Map();
    const summary = { checkedModels: 0, flaggedModels: 0, errors: 0, warnings: 0, unverified: 0, byRule: {} };
    for (const model of Array.isArray(models) ? models : []) {
      if (!model || typeof model !== 'object') continue;
      const result = integrityOf(model, options);
      byModel.set(model.plmId, result);
      summary.checkedModels += 1;
      if (result.errors || result.warnings) summary.flaggedModels += 1;
      summary.errors += result.errors;
      summary.warnings += result.warnings;
      summary.unverified += result.unverified;
      for (const item of result.findings) {
        const bucket = summary.byRule[item.rule] || (summary.byRule[item.rule] = { error: 0, warning: 0, unverified: 0 });
        bucket[item.severity] += 1;
      }
    }
    const approval = options.approval || {};
    return {
      models: byModel,
      summary,
      approval: {
        libraryWorkflow: Array.isArray(approval.libraryWorkflowIds) ? 'configured' : 'unknown',
        graphic: Array.isArray(approval.graphicApprovalIds) ? 'configured' : 'unknown',
      },
    };
  }


  /* ---------------- 3) Kalem görünümü ve kalem kuralları ---------------- */

  /* BOM Kontrol'ün değerlendirdiği kalem: kumaş (Material) ve süsleme (baskı,
     nakış, aplike: Embellishment) dışındaki her satır. Tür yoksa (eski kayıt)
     ana kategoriye bakılır. Tanınmayan tür (ör. ambalaj) değerlendirilir. */
  const EXCLUDED_ITEM_TYPES = Object.freeze(['material', 'embellishment']);
  const EXCLUDED_ITEM_MAIN_CATEGORIES = Object.freeze(['embellishment', 'fabric']);
  function asciiKey(value) {
    return clean(value, 160).toLowerCase();
  }
  function isCheckedItem(component) {
    if (!component || typeof component !== 'object') return false;
    const type = asciiKey(component.componentType);
    if (type) return !EXCLUDED_ITEM_TYPES.includes(type);
    return !EXCLUDED_ITEM_MAIN_CATEGORIES.includes(asciiKey(component.mainCategoryName));
  }
  /* Modelin değerlendirilen kalemleri. Takım parçaları tek listede ve parça
     etiketi olmadan: "ürün bu kalemi taşıyor mu" sorusu model düzeyindedir;
     parçada eski kod kalmışsa model iki kodu birden taşır ve yine yakalanır.
     Liste BOM nesnesi başına bir kez üretilir (slot/kod önbelleği tutsun). */
  const checkedCache = new WeakMap();
  function checkedComponents(model) {
    if (!model || typeof model !== 'object') return [];
    const cacheKey = model.bom && typeof model.bom === 'object' ? model.bom : model;
    const cached = checkedCache.get(cacheKey);
    if (cached) return cached;
    const all = componentsOf(model.bom).concat(...childrenOf(model).map(child => componentsOf(child.bom)));
    const list = all.filter(isCheckedItem).map(component => (clean(component.setPart, 20) ? { ...component, setPart: '' } : component));
    checkedCache.set(cacheKey, list);
    return list;
  }
  const ITEM_SEP = '\u0001';
  /* Kalem kimliği: kategori yolu (kategori düzeyi) + kod. Matris satırı ve
     model ayrıntısındaki kalem bağlantısı aynı kimliği kullanır. */
  function itemIdOf(component) {
    const code = codeOf(component);
    return code ? slotOf(component, 'category').markKey + ITEM_SEP + code.key : '';
  }
  const STATE_RANK = Object.freeze({ odd: 3, gap: 2, mixed: 1, ok: 0, free: 0 });

  /* Kalem × grup matrisi. options.groupOf(model) → grup değeri ('' = boş);
     verilmezse tek grup. Her grupta aggregate/evaluate (1. katman) ayrı
     çalışır; hücre durumu:
       ok    — grupta baskın kod, eksik model yok
       gap   — grupta baskın kod; taşımayan model(ler) var (flagged)
       odd   — baskın başka bir kodken bu kodu taşıyan model(ler) (flagged)
       mixed — "Ortak" işaretli ama baskın kod yok
       free  — kalem bu grupta modele göre değişiyor (karşılaştırılmaz)
     Önem: kullanıcı "Ortak" işaretlediyse error, otomatik ise warning. */
  function itemMatrix(models, options = {}) {
    const list = (Array.isArray(models) ? models : []).filter(model => model && typeof model === 'object');
    const groupOf = typeof options.groupOf === 'function' ? options.groupOf : () => '';
    const marks = normalizeMarks(options.marks);
    const prepared = list.map(model => ({ plmId: model.plmId, label: model.label, bom: { status: bomStatus(model), components: checkedComponents(model) } }));
    const images = new Map();
    for (const model of prepared) {
      for (const component of model.bom.components) {
        const id = itemIdOf(component);
        const url = clean(component.imageUrl, 2000);
        if (id && url && !images.has(id)) images.set(id, url);
      }
    }
    const grouped = new Map();
    prepared.forEach((model, index) => {
      const key = clean(groupOf(list[index]), 300);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(model);
    });
    const groupKeys = [...grouped.keys()].sort((a, b) => (a === '') - (b === '') || compare(a, b));
    const items = new Map();
    const slots = new Map();
    const suspects = new Map();
    const groups = [];
    let errors = 0, warnings = 0;
    for (const key of groupKeys) {
      const groupModels = grouped.get(key);
      const result = evaluate(aggregate(groupModels, 'category'), { marks, autoRatio: options.autoRatio });
      const n = result.bomModelCount;
      groups.push({ key, plmIds: groupModels.map(model => model.plmId), bomCount: n });
      for (const slot of result.slots) {
        let slotEntry = slots.get(slot.markKey);
        if (!slotEntry) {
          slotEntry = { markKey: slot.markKey, label: slot.label, mark: slot.mark, itemIds: [] };
          slots.set(slot.markKey, slotEntry);
        }
        const severity = slot.mode === 'common' ? 'error' : slot.mode === 'auto-common' ? 'warning' : '';
        const compared = slot.mode === 'common' || slot.mode === 'auto-common';
        for (const code of slot.codes) {
          const id = slot.markKey + ITEM_SEP + code.key;
          let item = items.get(id);
          if (!item) {
            item = { id, markKey: slot.markKey, slotLabel: slot.label, code: code.code, name: code.name, description: code.description, imageUrl: images.get(id) || '', plmIds: new Set(), cells: new Map() };
            items.set(id, item);
            slotEntry.itemIds.push(id);
          }
          if (!item.name && code.name) item.name = code.name;
          code.plmIds.forEach(plmId => item.plmIds.add(plmId));
          let state = 'free', flagged = [];
          if (compared && code.majority) {
            flagged = slot.findings.filter(finding => finding.missing.includes(code.code)).map(finding => finding.plmId);
            state = flagged.length ? 'gap' : 'ok';
          } else if (compared) {
            state = 'odd';
            flagged = code.plmIds.slice();
          } else if (slot.mode === 'scattered') state = 'mixed';
          item.cells.set(key, { count: code.count, n, state, severity: state === 'free' || state === 'ok' ? '' : (severity || 'warning'), plmIds: code.plmIds, flagged });
        }
        for (const finding of slot.findings) {
          if (finding.severity === 'error') errors += 1; else warnings += 1;
          if (!suspects.has(finding.plmId)) suspects.set(finding.plmId, []);
          suspects.get(finding.plmId).push({ group: key, markKey: slot.markKey, slotLabel: slot.label, kind: finding.kind, missing: finding.missing, extra: finding.extra, severity: finding.severity });
        }
      }
    }
    const bomCount = prepared.filter(model => model.bom.status === 'full').length;
    const out = [...items.values()].map(item => {
      let worst = 'ok', severity = '';
      for (const cell of item.cells.values()) {
        if (STATE_RANK[cell.state] > STATE_RANK[worst]) worst = cell.state;
        if (cell.severity === 'error' || (cell.severity === 'warning' && !severity)) severity = cell.severity;
      }
      if (worst === 'ok' && [...item.cells.values()].every(cell => cell.state === 'free')) worst = 'free';
      return { ...item, count: item.plmIds.size, n: bomCount, plmIds: [...item.plmIds], worst, severity };
    });
    const slotOrder = new Map([...slots.values()].sort((a, b) => compare(a.label, b.label)).map((slot, index) => [slot.markKey, index]));
    out.sort((a, b) => slotOrder.get(a.markKey) - slotOrder.get(b.markKey) || b.count - a.count || compare(a.code, b.code));
    const notFull = prepared.filter(model => model.bom.status !== 'full');
    return {
      groups,
      items: out,
      slots: [...slots.values()].sort((a, b) => slotOrder.get(a.markKey) - slotOrder.get(b.markKey)),
      suspects,
      summary: { items: out.length, flaggedItems: out.filter(item => STATE_RANK[item.worst] > 0).length, suspectModels: suspects.size, errors, warnings },
      scope: { modelCount: prepared.length, bomCount, noBom: notFull.map(model => model.plmId), partial: notFull.filter(model => model.bom.status === 'partial').map(model => model.plmId) },
    };
  }

  /* Kalem kuralı: { id, code, name, field, values[], type, enabled }.
     field bir model alanıdır (ör. canonical 'license', 'season', 'category');
     değer '' "(Boş)" demektir. Model alanın değerlerinden biri seçili
     değerlerdeyse "kapsamda"dır. Tipler:
       only    — kapsamda olmalı, dışında olmamalı
       except  — kapsamda olmamalı, dışında olmalı
       require — kapsamda olmalı (dışı serbest)
       forbid  — kapsamda olmamalı (dışı serbest)
     Kalem kimliği kalemin kodudur (codeOf anahtarı). BOM'u tam okunmamış
     model doğrulanamadı sayılır, ihlal üretmez. */
  const RULE_TYPES = Object.freeze(['only', 'except', 'require', 'forbid']);
  const MAX_RULES = 300;
  const MAX_RULE_VALUES = 100;
  /* Kural eşleşmesi büyük/küçük harf ve I/ı farkına duyarsızdır: tr-TR küçük
     harfte "DISNEY" → "dısney", "Disney" → "disney" olur; ikisi aynı değerdir. */
  function looseKey(value) {
    return norm(value).replace(/\u0131/g, 'i');
  }
  function normalizeRules(raw) {
    const out = [];
    const ids = new Set();
    for (const item of (Array.isArray(raw) ? raw : []).slice(0, MAX_RULES)) {
      if (!item || typeof item !== 'object') continue;
      const id = clean(item.id, 80);
      const code = clean(item.code, 120);
      const key = looseKey(code);
      const field = clean(item.field, 80);
      const type = RULE_TYPES.includes(item.type) ? item.type : '';
      const values = [];
      const seen = new Set();
      for (const value of (Array.isArray(item.values) ? item.values : []).slice(0, MAX_RULE_VALUES)) {
        const text = clean(value, 300);
        if (seen.has(looseKey(text))) continue;
        seen.add(looseKey(text));
        values.push(text);
      }
      if (!id || ids.has(id) || !key || !field || !type || !values.length) continue;
      ids.add(id);
      out.push({ id, code, key, name: clean(item.name, 300), field, values, type, enabled: item.enabled !== false });
    }
    return out;
  }
  function ruleExpectation(type, inScope) {
    if (type === 'only') return inScope ? 'present' : 'absent';
    if (type === 'except') return inScope ? 'absent' : 'present';
    if (type === 'require') return inScope ? 'present' : null;
    if (type === 'forbid') return inScope ? 'absent' : null;
    return null;
  }
  /* Modelin kalem kodlarının kural anahtarları; BOM nesnesi başına bir kez
     (kural formundaki canlı önizleme her değişiklikte yeniden değerlendirir).
     codeOf anahtarı zaten norm'dan geçmiştir; yalnız I/ı farkı kaldırılır. */
  const ruleKeysCache = new WeakMap();
  function ruleKeysOf(model) {
    const cacheKey = model.bom && typeof model.bom === 'object' ? model.bom : model;
    let keys = ruleKeysCache.get(cacheKey);
    if (!keys) {
      keys = new Set();
      for (const component of checkedComponents(model)) {
        const code = codeOf(component);
        if (code) keys.add(code.key.replace(/\u0131/g, 'i'));
      }
      ruleKeysCache.set(cacheKey, keys);
    }
    return keys;
  }
  /* options.valuesOf(model, field) → değer listesi (boş liste = '' değeri). */
  function evaluateRules(models, rules, options = {}) {
    const valuesOf = typeof options.valuesOf === 'function'
      ? options.valuesOf
      : (model, field) => (model && model.dimValues && model.dimValues[field]) || [];
    const prepared = (Array.isArray(models) ? models : []).filter(model => model && typeof model === 'object').map(model => {
      const full = bomStatus(model) === 'full';
      return { model, full, keys: full ? ruleKeysOf(model) : null };
    });
    /* Alan değerleri modeller arasında çok tekrar eder (lisans, sezon). */
    const looseValues = new Map();
    const loose = value => {
      let key = looseValues.get(value);
      if (key === undefined) { key = looseKey(value); looseValues.set(value, key); }
      return key;
    };
    const byModel = new Map();
    let violationCount = 0;
    const results = normalizeRules(rules).map(rule => {
      const entry = { rule, enabled: rule.enabled, checked: 0, inScope: 0, unverified: 0, violations: [] };
      if (!rule.enabled) return entry;
      const wanted = new Set(rule.values.map(looseKey));
      for (const item of prepared) {
        const raw = valuesOf(item.model, rule.field);
        const values = Array.isArray(raw) && raw.length ? raw : [''];
        const inScope = values.some(value => wanted.has(loose(value)));
        const expect = ruleExpectation(rule.type, inScope);
        if (!expect) continue;
        if (!item.full) { entry.unverified += 1; continue; }
        entry.checked += 1;
        if (inScope) entry.inScope += 1;
        const has = item.keys.has(rule.key);
        if ((expect === 'present') === has) continue;
        const violation = { ruleId: rule.id, plmId: item.model.plmId, expect };
        entry.violations.push(violation);
        if (!byModel.has(violation.plmId)) byModel.set(violation.plmId, []);
        byModel.get(violation.plmId).push(violation);
        violationCount += 1;
      }
      return entry;
    });
    return { rules: results, byModel, violationCount };
  }

  return Object.freeze({
    SLOT_LEVELS, MARKS, AUTO_COMMON_RATIO, MIN_AUTO_GROUP, BOM_STATUSES, RULES, RULE_TYPES,
    slotOf, codeOf, normalizeMarks, bomStatus, aggregate, evaluate, analyze, modelsFromRows,
    licenceKind, libraryRequests, integrityOf, analyzeIntegrity,
    isCheckedItem, checkedComponents, itemIdOf, itemMatrix, normalizeRules, evaluateRules, ruleKey: looseKey,
  });
});
