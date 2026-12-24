'use strict';

const modelQuery = require('./modelQuery');
const modelHorizon = require('./modelHorizon');
const modelScopes = require('./model-scopes');
const modelFields = require('./model-fields');
const merchHierarchy = require('./merch-hierarchy');
const horizonFields = require('./horizon-fields');
const horizonFilterMapping = require('./horizon-filter-mapping');
const { createSourceQueryCoordinator } = require('./horizon-source-planner');

const DEFAULT_REFRESH_TIMEOUT_MS = 5 * 60 * 1000;
const filterValueTypes = require('./filter-value-types');
const { parseASASRowsAsync, parseAntrepoRowsAsync, warmAntrepoLookup, antrepoParseMeta, findAntrepoHit, findAntrepoHits, orderCodeKey, orderLineKey, antrepoMatchKey, normalizeAntrepoMatchRule, normalizeAntrepoMatchConfig, prepareAntrepoMatchConfig, antrepoMatchConfigLabel, dynamicAntrepoMatchKey, auditAntrepoMatching, ANTREPO_MATCH_RULE_LABELS, matchOperandForRole, matchOperandForSource, matchConditionsForPair } = require('./parse');
const { parseLFLRowsAsync, withFabricDimensions } = require('./lfl');
const { STEP_MASK, yieldToEventLoop, runStepsAsync } = require('./cooperative-steps');

class ModelRefreshError extends Error {
  constructor(message, code = 'MODEL_REFRESH_FAILED', statusCode = 500, extra = {}) {
    super(message);
    this.name = 'ModelRefreshError';
    this.code = code;
    this.statusCode = statusCode;
    Object.assign(this, extra);
  }
}

function connectionLabel(item) {
  const name = String(item && (item.name || item.catalog || item.server) || '').trim() || 'Veri modeli';
  const server = String(item && item.server || '').trim();
  const catalog = String(item && item.catalog || '').trim();
  return `${name}${server || catalog ? ` (${[server, catalog].filter(Boolean).join(' / ')})` : ''}`;
}

function debugGeneratedDax(label, query, options = {}) {
  const enabled = options.debugDax === true || String(process.env.BUYER_LOG_DEBUG_DAX || '').trim() === '1';
  if (!enabled) return;
  const message = `[MODEL_QUERY_DAX] ${label}\n${String(query || '')}`;
  if (typeof options.debugLogger === 'function') options.debugLogger(message);
  else console.debug(message);
}

// Kumaş alanları ana ASAS rolünün parçasıdır; ayrı Fabric rolü yoktur.
function normalizedRole(item) {
  return item && item.role === 'antrepo' ? 'antrepo' : 'asas';
}

function selectRefreshConnections(items, options = {}) {
  const list = (Array.isArray(items) ? items : []).filter(item => item && item.refreshEnabled !== false && item.server && item.catalog);
  const selected = { asas: null, antrepo: null };
  const warnings = [];
  for (const role of ['asas', 'antrepo']) {
    const matches = list.filter(item => normalizedRole(item) === role);
    // Aynı roldeki birden çok bağlantı artık DESTEKLENİYOR: her biri farklı
    // hedefleri besleyebilir (ör. bir ASAS bağlantısı CP + Backlog, çoğaltılmış
    // ikinci bir ASAS bağlantısı LFL). Hedef çakışırsa listedeki ilk bağlantı kazanır.
    selected[role] = matches[0] || null;
    selected[`${role}List`] = matches;
  }
  if (!selected.asas && options.includeAsas !== false) {
    throw new ModelRefreshError(
      'Refresh için aktif bir ASAS veri modeli bağlantısı bulunamadı. Data Model Connection ekranında Siparişler rolündeki bağlantıyı “Refresh’te kullan” olarak işaretleyin.',
      'MODEL_REFRESH_ASAS_CONNECTION_MISSING', 400);
  }
  if (!selected.antrepo && options.includeAntrepo !== false) warnings.push('Aktif Antrepo veri modeli bağlantısı bulunamadı; Antrepo bilgileri boş olarak yenilendi.');
  return { ...selected, warnings };
}


// Sorguya gömülecek sipariş kodu sayısı için üst sınır. Üstünde sorgu metni
// yönetilemez ölçüde büyür; o durumda süzme uygulama tarafında yapılır.
const ORDER_CODE_PUSHDOWN_LIMIT = 10000;
// Sorguya gömülecek sipariş kodu listesinin karakter bütçesi. Karar SAYIYA değil
// BOYUTA bakar: kod uzunlukları değişkendir ve asıl sınırlayıcı olan üretilen
// sorgunun büyüklüğüdür. Bütçe aşılırsa süzme uygulama tarafında yapılır.
const ORDER_CODE_PUSHDOWN_BUDGET = 2000000;

// Kod listesini DAX değer listesine çevirir; bütçeyi aşarsa null döner.
function buildOrderCodeList(codes) {
  let length = 0;
  const parts = [];
  for (const code of codes) {
    const literal = `"${String(code).replace(/"/g, '""')}"`;
    length += literal.length + 2;
    if (length > ORDER_CODE_PUSHDOWN_BUDGET) return null;
    parts.push(literal);
  }
  return parts.join(', ');
}

// Eski kayıtların renk-parçası normalizasyonu için korunan yardımcı. Yeni kumaş
// kayıtları Sipariş Kod + Model Adı + Renk Kod tam kimliğiyle oluşturulur.


// Antrepo tarafındaki sipariş kodu sütununun DAX adı, alan eşlemesinden okunur.

function normalizedConnectionMapping(item) {
  const fallbackTable = String(item && item.horizon && item.horizon.table || '').trim();
  const source = item && item.mapping && typeof item.mapping === 'object' ? item.mapping : {};
  const mapping = {};
  const invalidHeaders = [];
  for (const [header, value] of Object.entries(source)) {
    const entry = modelFields.normalizeMappingEntry(value, fallbackTable);
    if (entry && entry.name) mapping[header] = entry;
    else invalidHeaders.push(header);
  }
  return { mapping, invalidHeaders };
}

/* v10.14 — ÇALIŞMA ZAMANI FIELD MAPPING ONARIMI.
 *
 * Tabular model şeması, kaydedilmiş eşlemeden sonra değişebilir. Bu durumda
 * DAX motoru "Column 'X' in table 'Y' cannot be found" der; eski davranış
 * yalnız ham hatayı gösteriyordu. Burada hata, onu üreten GERÇEK bağlantı ve
 * saklanmış Buyer Log alanıyla ilişkilendirilir. İstemci böylece doğru kaynağın
 * Field Mapping düzenleyicisini tek tıkla açabilir.
 *
 * Tahmin yapılmaz: fiziksel sütun kayıtlı mapping/cpColumns içinde bulunamıyorsa
 * veya rol kataloğunda birebir başlık/takma ad değilse onarım eylemi üretilmez.
 */
function fieldMappingRepairFromError(item, error) {
  const message = String(error && (error.publicMessage || error.message) || error || '');
  const match = message.match(/Column\s+['"]([^'"]+)['"]\s+in\s+table\s+['"]([^'"]+)['"]\s+cannot\s+be\s+found/i)
    || message.match(/Column\s+['"]([^'"]+)['"][\s\S]{0,120}?table\s+['"]([^'"]+)['"]/i);
  if (!match) return null;

  const missingColumn = String(match[1] || '').trim();
  const missingTable = String(match[2] || '').trim();
  if (!missingColumn) return null;

  const fold = value => String(value == null ? '' : value)
    .trim().normalize('NFC').toLocaleUpperCase('tr-TR');
  const role = normalizedRole(item);
  const normalized = normalizedConnectionMapping(item);
  const entries = Object.entries(normalized.mapping || {});
  const samePhysical = ([, entry]) => entry && fold(entry.name) === fold(missingColumn)
    && (!missingTable || !entry.table || fold(entry.table) === fold(missingTable));
  const sameColumn = ([, entry]) => entry && fold(entry.name) === fold(missingColumn);

  let matched = entries.find(samePhysical) || entries.find(sameColumn) || null;

  // CP'ye taşınan ilave model sütunları da aynı DAX'a katılır. Bunlardan biri
  // silindiyse kanonik mapping listesinde olmayabilir; yine doğru başlığı bul.
  if (!matched) {
    const extra = (Array.isArray(item && item.cpColumns) ? item.cpColumns : []).find(column =>
      column && fold(column.name) === fold(missingColumn)
      && (!missingTable || !column.table || fold(column.table) === fold(missingTable)));
    if (extra && extra.header) {
      matched = [String(extra.header), {
        table: String(extra.table || missingTable || ''),
        name: String(extra.name || missingColumn),
        kind: extra.kind === 'measure' ? 'measure' : 'column',
      }];
    }
  }

  const fields = modelFields.fieldsForRole(role);
  if (!matched) {
    const field = fields.find(candidate =>
      [candidate.header, ...(candidate.aliases || [])].some(name => fold(name) === fold(missingColumn)));
    if (field) matched = [field.header, { table: missingTable, name: missingColumn, kind: 'column' }];
  }
  if (!matched) return null;

  const [header, entry] = matched;
  const field = fields.find(candidate => candidate.header === header) || null;
  return {
    kind: 'field-mapping',
    reason: 'missing-column',
    sourceId: String(item && item.id || ''),
    sourceName: String(item && (item.name || item.catalog || item.server) || ''),
    role,
    header: String(header || ''),
    table: String(entry && entry.table || missingTable || ''),
    column: String(entry && entry.name || missingColumn || ''),
    expected: field ? [field.header, ...(field.aliases || [])].slice(0, 6) : [String(header || '')],
    required: Boolean(field && field.required),
    targets: Array.isArray(item && item._scopeTargets) ? item._scopeTargets.slice() : [],
  };
}


/* IASv2 bazen dağıtım/işleme sırasında bir calculated column'u geçici olarak
 * "recalculated or refreshed" durumunda bırakabiliyor. Bağlantı ve şema okuması
 * sağlıklı olsa bile herhangi bir IAS sorgusu bu model hatasıyla kesilebilir.
 * Bu bir ağ/VPN veya Buyer Log Field Mapping hatası değildir.
 *
 * Buyer Log bu hatada YENİ/eksik IAS sonucu yazmaz. Önceki başarılı IAS
 * snapshot'ı varsa onu koruyup ASAS gibi bağımsız kaynakların yenilenmesine izin
 * verir. Snapshot yoksa fail-closed davranış korunur.
 */
function staleCalculatedColumnFromError(error) {
  const message = String(error && (error.publicMessage || error.message) || error || '');
  const match = message.match(/column\s+['"]([^'"]+)['"]\s*\[([^\]]+)\][\s\S]{0,240}?does not hold any data[\s\S]{0,240}?needs to be recalculated or refreshed/i);
  if (!match) return null;
  return {
    table: String(match[1] || '').trim(),
    column: String(match[2] || '').trim(),
    message,
  };
}

function buildAntrepoStaleFallback(options = {}, requestedTargets = [], error) {
  const staleColumn = staleCalculatedColumnFromError(error);
  if (!staleColumn || options.allowStaleAntrepoFallback !== true) return null;

  // Boş bir IAS kümesi de geçerli olabilir; bu yüzden "satır var mı" yerine
  // gerçekten daha önce yayınlanmış bir snapshot zamanı aranır.
  const previousLoadedAt = String(options.previousAntrepoLoadedAt || '').trim();
  if (!previousLoadedAt) return null;

  const previousByTarget = options.previousAntrepoMapByTarget
    && typeof options.previousAntrepoMapByTarget === 'object'
    ? options.previousAntrepoMapByTarget : {};
  const previousLegacy = options.previousAntrepoMap
    && typeof options.previousAntrepoMap === 'object'
    ? options.previousAntrepoMap : null;
  const allowed = new Set(modelScopes.allowedTargets('antrepo'));
  const targets = [...new Set((Array.isArray(requestedTargets) ? requestedTargets : [])
    .filter(target => allowed.has(target)))];
  if (!targets.length) return null;

  const byTarget = {};
  for (const target of targets) {
    if (Object.prototype.hasOwnProperty.call(previousByTarget, target)) {
      byTarget[target] = previousByTarget[target];
    } else if (previousLegacy) {
      byTarget[target] = previousLegacy;
    } else {
      // Bir hedef için bile son başarılı IAS verisi yoksa kısmi/uydurulmuş
      // antrepo görünümü yayınlamayız.
      return null;
    }
  }
  return {
    byTarget,
    previousLoadedAt,
    targets,
    table: staleColumn.table,
    column: staleColumn.column,
    originalCode: String(error && error.code || ''),
  };
}


/* v10.15 — CANLI ŞEMA İLE HORIZON/FİLTRE ONARIMI.
 *
 * Kaynak modelde tablo/sütun adı değiştiğinde saklanmış scope filtresi eski
 * fiziksel referansı taşımaya devam edebilir. Yalnız exact/alias ve TEKİL
 * eşleşmeler otomatik yazılır; fuzzy/belirsiz eşleşmeler kullanıcıya bırakılır.
 */
function schemaFold(value) {
  return String(value == null ? '' : value).trim().normalize('NFC').toLocaleUpperCase('tr-TR');
}
function schemaColumnKey(table, name) {
  return schemaFold(table) + '\u0000' + schemaFold(name);
}
function liveSchemaIndex(schema) {
  const columns = (Array.isArray(schema && schema.columns) ? schema.columns : [])
    .filter(entry => entry && entry.kind !== 'measure' && String(entry.name || '').trim());
  const keys = new Set(columns.map(entry => schemaColumnKey(entry.table, entry.name)));
  const tables = new Set(columns.map(entry => schemaFold(entry.table)).filter(Boolean));
  const fields = horizonFields.fromSchema(schema).filter(field => field && field.dynamic && field.name && field.table);
  const indexed = horizonFilterMapping._indexTargetFields(fields);
  return { columns, keys, tables, fields, indexed };
}
function conditionSchemaRef(condition, fallbackTable) {
  return {
    table: String(condition && condition.table || fallbackTable || '').trim(),
    name: String(condition && (condition.name || condition.field) || '').trim(),
  };
}
function safeHorizonFieldMatch(sourceName, preferredTable, indexed, taken) {
  const key = modelFields.fieldKey(sourceName);
  if (!key) return null;
  const tableKey = schemaFold(preferredTable);
  const free = entry => !taken.has(schemaColumnKey(entry.field && entry.field.table, entry.field && entry.field.name));

  const exactHits = indexed.filter(entry => free(entry) && (entry.key === key || entry.nameKey === key));
  const exactSameTable = tableKey ? exactHits.filter(entry => schemaFold(entry.field && entry.field.table) === tableKey) : [];
  if (exactSameTable.length === 1) return { entry: exactSameTable[0], confidence: 'exact' };
  if (exactHits.length === 1) return { entry: exactHits[0], confidence: 'exact' };

  const concept = horizonFilterMapping._conceptOf(sourceName);
  if (!concept) return null;
  const aliasHits = indexed.filter(entry => free(entry) && entry.concept === concept);
  const aliasSameTable = tableKey ? aliasHits.filter(entry => schemaFold(entry.field && entry.field.table) === tableKey) : [];
  if (aliasSameTable.length === 1) return { entry: aliasSameTable[0], confidence: 'alias' };
  if (aliasHits.length === 1) return { entry: aliasHits[0], confidence: 'alias' };
  return null;
}
function repairHorizonAgainstSchema(item, schema) {
  const horizon = item && item.horizon && typeof item.horizon === 'object' ? item.horizon : null;
  const groups = horizon && Array.isArray(horizon.groups) ? horizon.groups : [];
  const active = groups.some(group => group && Array.isArray(group.conditions)
    && group.conditions.some(condition => condition && String(condition.field || '').trim()));
  if (!horizon || !active || !schema || !Array.isArray(schema.columns)) {
    return { repaired: false, horizon, warnings: [] };
  }

  const index = liveSchemaIndex(schema);
  if (!index.columns.length) return { repaired: false, horizon, warnings: [] };
  // Field Mapping'de açıkça eşlenmiş başlık sorgu üretiminde o eşlemeden çözülür
  // (modelHorizon.conditionColumnRef). Canlı onarım bu koşulu bayat sayıp başka
  // bir sütuna taşımamalıdır.
  const mapping = normalizedConnectionMapping(item).mapping;
  const mappedColumn = condition => {
    const entry = mapping[String(condition && condition.field || '').trim()];
    return Boolean(entry && entry.name && entry.kind !== 'measure');
  };

  const currentTableValid = !String(horizon.table || '').trim() || index.tables.has(schemaFold(horizon.table));
  let changed = !currentTableValid;
  const warnings = [];
  const nextGroups = [];

  for (const group of groups) {
    if (!group || !Array.isArray(group.conditions)) {
      nextGroups.push(group);
      continue;
    }
    const taken = new Set();
    const nextConditions = [];
    for (const condition of group.conditions) {
      if (!condition || !String(condition.field || '').trim() || mappedColumn(condition)) {
        nextConditions.push(condition);
        continue;
      }
      const ref = conditionSchemaRef(condition, horizon.table);
      const physicalKey = schemaColumnKey(ref.table, ref.name);
      if (ref.table && ref.name && index.keys.has(physicalKey)) {
        taken.add(physicalKey);
        nextConditions.push(condition);
        continue;
      }

      const hit = safeHorizonFieldMatch(ref.name || condition.field, ref.table || horizon.table, index.indexed, taken);
      if (!hit || !hit.entry || !hit.entry.field) {
        return {
          repaired: false,
          horizon,
          warnings: [],
          unresolved: { field: String(condition.field || ''), table: ref.table, name: ref.name },
        };
      }
      const field = hit.entry.field;
      const next = Object.assign({}, condition, {
        field: field.header || field.name,
        name: field.name,
        table: field.table,
      });
      if (field.typeSource === 'schema' && field.type) {
        next.valueType = field.type;
        next.valueTypeSource = 'schema';
      }
      nextConditions.push(next);
      taken.add(schemaColumnKey(field.table, field.name));
      changed = true;
      const before = ref.table ? ref.table + '[' + ref.name + ']' : ref.name;
      const after = field.table + '[' + field.name + ']';
      warnings.push(connectionLabel(item) + ' filtresi canlı şemaya göre onarıldı: ' + before + ' → ' + after + ' (' + hit.confidence + ').');
    }
    nextGroups.push(Object.assign({}, group, { conditions: nextConditions }));
  }

  if (!changed) return { repaired: false, horizon, warnings: [] };

  const mappedTables = [...new Set(nextGroups.flatMap(group =>
    (group && Array.isArray(group.conditions) ? group.conditions : [])
      .filter(condition => condition && String(condition.field || '').trim())
      .map(condition => String(condition.table || '').trim())
      .filter(Boolean)))];

  const nextHorizon = Object.assign({}, horizon, { groups: nextGroups });
  if (mappedTables.length === 1) nextHorizon.table = mappedTables[0];
  else if (mappedTables.length > 1) nextHorizon.table = '';

  for (const key of Object.keys(horizon)) delete horizon[key];
  Object.assign(horizon, nextHorizon);
  return { repaired: true, horizon, warnings };
}

/**
 * v3.46'daki depolama hatası eşleme nesnelerini "[object Object]" metnine
 * çevirebildi. Refresh sırasında kullanıcıdan tekrar seçim istemek yerine model
 * şeması taranır, bozuk/zorunlu eksik alanlar otomatik eşlenir ve bağlantı nesnesi
 * yerinde güncellenir. Çağıran katman güncellenen bağlantıları kalıcı kaydeder.
 */
/* ASAS KUMAŞ MODU (v20261118, Kaynak Veri › ASAS Kumaş Bilgileri)
     inline   — bugünkü tek sorgu: kumaş alanları ana ASAS sorgusunda (varsayılan
                seçenek verilmezse; eski çağıranlar ve testler için).
     separate — ana sorgu kumaşsız; kumaş yalnız Ana Kumaş Mı = 1 satırlarını
                getiren ayrı sorgudan sipariş+model+renk anahtarıyla eklenir.
     off      — kumaş hiç çekilmez.
   Saha (2026-11-18): inline kumaş satırları sonucu 2,07 kat çoğaltıyor ve
   COUNTROWS('Kumaş') satır koruması kumaş kaydı olmayan 58 siparişi düşürüyordu. */
function asasFabricMode(options = {}) {
  const value = String(options && options.asasFabricMode || '').toLowerCase();
  return value === 'separate' || value === 'off' ? value : 'inline';
}
function requiredMissing(role, mapping, options = {}) {
  const missing = modelFields.missingRequired(role, mapping);
  if (role !== 'asas' || asasFabricMode(options) === 'inline') return missing;
  const fabric = new Set(modelFields.FABRIC_HEADERS);
  return missing.filter(header => !fabric.has(header));
}

/* IAS gerçekleşen kilometre taşı sütunları (Cut Off, Fiili Yükleme, Antrepo /
   Tema Depo Giriş, gümrük adımları). Yalnız BİREBİR sütun adıyla, yalnız IAS
   satır tablolarından (tahmini tarih / İthalat Dosya No tablosu ya da adı
   İTHALAT/ANTREPO/IAS içeren tablo) ve zaten eşlenmiş fiziksel sütunlar
   dışlanarak eklenir: "Tahmini Antrepo Giriş Tarihi" asla gerçekleşen giriş
   sayılmaz, ilgisiz tablodan satır çoğaltan sütun alınmaz. */
// v6: v5 bağlantılarındaki tarih eşlemelerine dokunmadan eksik parsiyel alanlarını tamamla.
const IAS_MILESTONE_SCAN_VERSION = 6;
const IAS_FLOW_FIELDS = modelFields.FIELD_CATALOGUE.antrepo
  .filter(field => ['Varış Liman', 'Gemi Ad', 'Yükleme Talep Tarih'].includes(field.header))
  .map(field => ({ header: field.header, names: [field.header, ...field.aliases] }));
const IAS_OPTIONAL_FIELDS = [...modelFields.IAS_MILESTONE_FIELDS, ...IAS_FLOW_FIELDS];
function iasMilestoneColumns(mapping, schema, fallbackTable, fields) {
  const key = value => modelFields.fieldKey(value);
  const entries = Object.values(mapping || {}).map(value => modelFields.normalizeMappingEntry(value, fallbackTable)).filter(entry => entry && entry.name);
  const taken = new Set(entries.map(entry => `${key(entry.table)}|${key(entry.name)}`));
  const preferred = ['Tahmini Antrepo Giriş Tarihi', 'İthalat Dosya No']
    .map(header => modelFields.normalizeMappingEntry(mapping && mapping[header], fallbackTable))
    .filter(entry => entry && entry.table).map(entry => key(entry.table));
  const columns = Array.isArray(schema && schema.columns) ? schema.columns : [];
  const out = {};
  for (const field of fields) {
    if (mapping && mapping[field.header]) continue;
    const names = new Set(field.names.map(key));
    const candidates = columns.filter(column => column && column.name && names.has(key(column.name)) && !taken.has(`${key(column.table)}|${key(column.name)}`));
    const hit = (field.header === 'Varış Liman' && candidates.find(column => key(column.table) === 'DIM ITHALAT'))
      || candidates.find(column => preferred.includes(key(column.table)))
      || candidates.find(column => /ITHALAT|ANTREPO|IAS/.test(key(column.table)));
    if (!hit) continue;
    out[field.header] = { table: hit.table, name: hit.name, kind: 'column' };
    taken.add(`${key(hit.table)}|${key(hit.name)}`);
  }
  return out;
}

/* MMYG adı (v5, yalnız ASAS): kayıtlı bağlantılara bir kez, yalnız birebir adla ve
   yalnız MMYG kodunun tablosundan eklenir (bkz. modelFields.MMYG_NAME_FIELD). */
const ASAS_MMYG_NAME_SCAN_VERSION = 5;
function asasMmygNameColumn(mapping, schema, fallbackTable) {
  const field = modelFields.MMYG_NAME_FIELD;
  if (mapping && mapping[field.header]) return {};
  const key = value => modelFields.fieldKey(value);
  const code = modelFields.normalizeMappingEntry(mapping && mapping[field.codeHeader], fallbackTable);
  if (!code || !code.name || !code.table || code.kind === 'measure') return {};
  const names = new Set(field.names.map(key));
  const columns = Array.isArray(schema && schema.columns) ? schema.columns : [];
  const hit = columns.find(column => column && column.name && key(column.table) === key(code.table)
    && names.has(key(column.name)) && key(column.name) !== key(code.name));
  return hit ? { [field.header]: { table: hit.table, name: hit.name, kind: 'column' } } : {};
}

async function ensureConnectionMapping(item, options = {}) {
  const role = normalizedRole(item);
  const normalized = normalizedConnectionMapping(item);
  const missingBefore = requiredMissing(role, normalized.mapping, options);
  // V6.62 ile eklenen Teknik Resim zorunlu bir sipariş alanı değildir; ancak
  // eski, eksiksiz bağlantılar yalnız zorunlu alanlara bakıldığı için yeni alanı
  // kendiliğinden öğrenemezdi. ASAS bağlantısında bir kez şema taraması yapıp
  // alanı bulursak mevcut eşlemeye ekler ve kalıcı bağlantıya kaydederiz.
  const enhancementFields = role === 'asas' ? ['Teknik Resim', 'Ürün Tanım'] : [];
  const mappingEnhancementScanVersion = Math.max(0, Number(item && item.mappingEnhancementScanVersion) || 0);
  // v3: üretici kartı termin performansı için Initial Inspection Geçme Tarih
  // (ilk ex-factory sözü) mevcut ASAS bağlantılarına bir kez taranıp eklenir.
  const INITIAL_INSPECTION = 'Initial Inspection Geçme Tarih';
  const ORIGINAL_EXF_DATE = 'Initial Inspection Geçme Tarih Gün Ay Yıl';
  const missingEnhancements = (mappingEnhancementScanVersion < 1
    ? enhancementFields.filter(header => !normalized.mapping[header]) : [])
    .concat(role === 'asas' && mappingEnhancementScanVersion < 3 && !normalized.mapping[INITIAL_INSPECTION] ? [INITIAL_INSPECTION] : [])
    .concat(role === 'asas' && mappingEnhancementScanVersion < 4 && !normalized.mapping[ORIGINAL_EXF_DATE] ? [ORIGINAL_EXF_DATE] : []);
  const productDescriptionRepairNeeded = role === 'asas' && modelFields.productDescriptionNeedsRepair(normalized.mapping);
  const brokenManualQuery = item && item.mode === 'manual' && /\[object Object\]/i.test(String(item.query || ''));
  const scanFields = mappingEnhancementScanVersion >= 5 ? IAS_FLOW_FIELDS : IAS_OPTIONAL_FIELDS;
  const milestoneScan = role === 'antrepo' && item && item.mode !== 'manual' && mappingEnhancementScanVersion < IAS_MILESTONE_SCAN_VERSION
    && item.iasMilestonesDisabled !== true
    && scanFields.some(field => !normalized.mapping[field.header]);
  // v5: MMYG adı merch hiyerarşisi (filtre bağlamı) için bir kez taranır (otomatik sorgu modunda).
  const mmygNameScan = role === 'asas' && item && item.mode !== 'manual' && mappingEnhancementScanVersion < ASAS_MMYG_NAME_SCAN_VERSION
    && !normalized.mapping[modelFields.MMYG_NAME_FIELD.header] && Boolean(normalized.mapping[modelFields.MMYG_NAME_FIELD.codeHeader]);
  const needsRepair = normalized.invalidHeaders.length > 0 || missingBefore.length > 0 || missingEnhancements.length > 0 || productDescriptionRepairNeeded || brokenManualQuery || milestoneScan || mmygNameScan;
  const softEnhancementOnly = needsRepair && !normalized.invalidHeaders.length && !missingBefore.length && !productDescriptionRepairNeeded && !brokenManualQuery
    && missingEnhancements.every(header => header === INITIAL_INSPECTION || header === ORIGINAL_EXF_DATE);
  const markMmygNameScanned = () => { if (mmygNameScan) item.mappingEnhancementScanVersion = Math.max(ASAS_MMYG_NAME_SCAN_VERSION, Number(item.mappingEnhancementScanVersion) || 0); };
  const mmygNameAdded = mapping => Object.keys(mapping || {}).length
    ? [`${connectionLabel(item)}: MMYG adı sütunu eklendi (${modelFields.MMYG_NAME_FIELD.header}); filtrelerde kodların yanında gösterilecek. / ${connectionLabel(item)}: MMYG name column added; filters will show it next to codes.`]
    : [];


  // Eşleme "eksiksiz" olsa bile kimlik alanları yanlış sütuna bağlanmış olabilir;
  // bu durumda sorgu sorunsuz çalışır ama hiçbir satır birebir eşleşmez.
  const suspectWarnings = modelFields.suspectIdentityMappings(role, normalized.mapping).map(item2 =>
    `${connectionLabel(item)}: "${item2.header}" alanı "${item2.column}" sütununa bağlı. ` +
    `Bu alan sipariş eşleşmesinde birebir kullanılıyor; beklenen sütun adları: ${item2.expected.slice(0, 4).join(', ')}. ` +
    `Yanlışsa Kaynak > bağlantı > alan eşlemesinden düzeltin.`);

  if (!needsRepair) {
    item.mapping = normalized.mapping;
    return { repaired: false, mapping: item.mapping, warnings: suspectWarnings };
  }

  // Yalnız MMYG adı taraması gerekiyorsa eşleme olduğu gibi korunur; şema okunamazsa
  // yenileme DURMAZ ve tarama bir daha denenmez.
  if (mmygNameScan && softEnhancementOnly && !missingEnhancements.length && !milestoneScan) {
    const discover = options.discoverSchema || modelQuery.discoverSchema;
    let schemaForName = null;
    try {
      schemaForName = await discover({ server: item.server, catalog: item.catalog, timeoutMs: options.schemaTimeoutMs || 120000 }, options.queryOptions || {});
    } catch (_) { schemaForName = null; }
    const added = schemaForName ? asasMmygNameColumn(normalized.mapping, schemaForName, String(item && item.horizon && item.horizon.table || '').trim()) : {};
    item.mapping = { ...normalized.mapping, ...added };
    markMmygNameScanned();
    return { repaired: Object.keys(added).length > 0, mapping: item.mapping, repairedHeaders: Object.keys(added), warnings: [...mmygNameAdded(added), ...suspectWarnings] };
  }

  // Eşleme sağlam fakat eski üretilmiş manuel DAX bozuksa yeniden şema taramaya
  // gerek yok; bağlantıyı otomatik moda döndürmek yeterlidir.
  if (brokenManualQuery && normalized.invalidHeaders.length === 0 && missingBefore.length === 0) {
    item.mapping = normalized.mapping;
    item.mode = 'auto';
    item.query = '';
    return {
      repaired: true,
      mapping: item.mapping,
      repairedHeaders: [],
      warnings: [`${connectionLabel(item)} içindeki bozuk eski manuel DAX kaldırıldı; bağlantı otomatik sorgu moduna geçirildi.`, ...suspectWarnings],
    };
  }

  const discoverSchema = options.discoverSchema || modelQuery.discoverSchema;
  const telemetry = typeof options.telemetry === 'function' ? options.telemetry : null;
  /* Yalnız isteğe bağlı IAS alanlarının taraması gerekiyorsa eşleme olduğu gibi korunur;
     şemadan yalnız bu sütunlar eklenir. Şema okunamazsa yenileme DURMAZ ve
     tarama bir daha denenmez (alanlar Veri Yönetimi'nden elle eşlenebilir). */
  const milestoneOnly = milestoneScan && !normalized.invalidHeaders.length && !missingBefore.length
    && !missingEnhancements.length && !productDescriptionRepairNeeded && !brokenManualQuery;
  if (milestoneOnly) {
    let schemaForMilestones = null;
    try {
      schemaForMilestones = await discoverSchema({ server: item.server, catalog: item.catalog, timeoutMs: options.schemaTimeoutMs || 120000 }, options.queryOptions || {});
    } catch (_) { schemaForMilestones = null; }
    const fallbackTable = String(item && item.horizon && item.horizon.table || '').trim();
    const added = schemaForMilestones ? iasMilestoneColumns(normalized.mapping, schemaForMilestones, fallbackTable, scanFields) : {};
    item.mapping = { ...normalized.mapping, ...added };
    item.iasMilestoneHeaders = Object.keys(added);
    item.mappingEnhancementScanVersion = Math.max(IAS_MILESTONE_SCAN_VERSION, mappingEnhancementScanVersion);
    return {
      repaired: true,
      mapping: item.mapping,
      repairedHeaders: Object.keys(added),
      warnings: [
        ...(Object.keys(added).length ? [`${connectionLabel(item)}: IAS lojistik sütunları eklendi: ${Object.keys(added).join(', ')}. / ${connectionLabel(item)}: IAS logistics columns added: ${Object.keys(added).join(', ')}.`] : []),
        ...suspectWarnings,
      ],
    };
  }
  const schemaStartedMs = Date.now();
  if (telemetry) telemetry({ type:'start', category:'query', connection:connectionLabel(item), operation:'schema-discovery', timestampMs:schemaStartedMs });
  let schema;
  try {
    schema = await discoverSchema({
      server: item.server,
      catalog: item.catalog,
      timeoutMs: options.schemaTimeoutMs || 120000,
    }, options.queryOptions || {});
  } catch (err) {
    if (telemetry) telemetry({ type:'end', category:'query', connection:connectionLabel(item), operation:'schema-discovery', timestampMs:Date.now(), durationMs:Date.now() - schemaStartedMs, error:String(err && err.message || err) });
    /* İsteğe bağlı Initial Inspection / Original Ex-F. taraması için şema okunamadıysa
       yenileme DURMAZ: eşleme olduğu gibi kullanılır, tarama bir daha denenmez
       (alan Veri Yönetimi'nden elle eşlenebilir). */
    if (softEnhancementOnly) {
      item.mapping = normalized.mapping;
      item.mappingEnhancementScanVersion = Math.max(missingEnhancements.includes(ORIGINAL_EXF_DATE) ? 4 : 3, Number(item.mappingEnhancementScanVersion) || 0);
      markMmygNameScanned();
      return { repaired: false, mapping: item.mapping, warnings: suspectWarnings };
    }
    throw new ModelRefreshError(
      `${connectionLabel(item)} alan eşlemesi bozuk veya eksik ve model şeması otomatik okunamadı: ${String(err && err.message || err)}`,
      'MODEL_REFRESH_MAPPING_REPAIR_FAILED', 502,
      { invalidHeaders: normalized.invalidHeaders, missingRequired: missingBefore });
  }
  if (telemetry) telemetry({ type:'end', category:'query', connection:connectionLabel(item), operation:'schema-discovery', timestampMs:Date.now(), durationMs:Date.now() - schemaStartedMs });

  const auto = modelFields.autoMapSchema(role, schema);
  // Otomatik eşleme temel olur; bozulmamış kullanıcı seçimleri daha sonra üzerine
  // yazılarak özel seçimler korunur.
  const repairedMapping = modelFields.repairAsasProductDescriptionMapping(
    { ...(auto.mapping || {}), ...normalized.mapping }, schema);
  const missingAfter = requiredMissing(role, repairedMapping, options);
  if (missingAfter.length) {
    throw new ModelRefreshError(
      `${connectionLabel(item)} alan eşlemesi otomatik onarıldı ancak zorunlu alanlar modelde bulunamadı: ${missingAfter.join(', ')}`,
      'MODEL_REFRESH_MAPPING_REPAIR_INCOMPLETE', 422,
      { invalidHeaders: normalized.invalidHeaders, missingRequired: missingAfter, schemaErrors: schema.errors || [] });
  }

  if (milestoneScan) {
    const added = iasMilestoneColumns(repairedMapping, schema, String(item && item.horizon && item.horizon.table || '').trim(), scanFields);
    Object.assign(repairedMapping, added);
    item.iasMilestoneHeaders = Object.keys(added);
    item.mappingEnhancementScanVersion = Math.max(IAS_MILESTONE_SCAN_VERSION, Number(item.mappingEnhancementScanVersion) || 0);
  }
  const mmygNameMapping = mmygNameScan ? asasMmygNameColumn(repairedMapping, schema, String(item && item.horizon && item.horizon.table || '').trim()) : {};
  Object.assign(repairedMapping, mmygNameMapping);
  item.mapping = repairedMapping;
  const productDescriptionRepaired = productDescriptionRepairNeeded
    && modelFields.fieldKey(repairedMapping['Ürün Tanım'] && repairedMapping['Ürün Tanım'].name) === modelFields.fieldKey('Ürün Ana Tanım');
  if (missingEnhancements.length) item.mappingEnhancementScanVersion = Math.max(1, Number(item.mappingEnhancementScanVersion) || 0);
  if (missingEnhancements.includes(INITIAL_INSPECTION)) item.mappingEnhancementScanVersion = Math.max(3, Number(item.mappingEnhancementScanVersion) || 0);
  if (missingEnhancements.includes(ORIGINAL_EXF_DATE)) item.mappingEnhancementScanVersion = Math.max(4, Number(item.mappingEnhancementScanVersion) || 0);
  if (productDescriptionRepaired) item.mappingEnhancementScanVersion = Math.max(2, Number(item.mappingEnhancementScanVersion) || 0);
  markMmygNameScanned();
  if (brokenManualQuery) {
    item.mode = 'auto';
    item.query = '';
  }
  const repairedHeaders = [...new Set([
    ...normalized.invalidHeaders,
    ...missingBefore,
    ...missingEnhancements.filter(header => repairedMapping[header]),
    ...(productDescriptionRepaired ? ['Ürün Tanım'] : []),
    ...Object.keys(mmygNameMapping),
  ])];
  return {
    repaired: true,
    mapping: repairedMapping,
    repairedHeaders,
    warnings: [
      `${connectionLabel(item)} alan eşlemesi otomatik onarıldı${repairedHeaders.length ? `: ${repairedHeaders.join(', ')}` : ''}.`,
      ...(brokenManualQuery ? [`${connectionLabel(item)} otomatik sorgu moduna geçirildi.`] : []),
      ...modelFields.suspectIdentityMappings(role, repairedMapping).map(field =>
        `${connectionLabel(item)}: "${field.header}" alanı "${field.column}" sütununa bağlı; sipariş eşleşmesi bu alanı birebir kullanıyor.`),
    ],
  };
}

function alignHorizonWithMapping(item, mapping) {
  const horizon = { ...(item && item.horizon || {}) };
  const warnings = [];
  let repaired = false;

  const alignField = (header, tableKey, fieldKey, active) => {
    if (!active) return;
    const entry = modelFields.normalizeMappingEntry(mapping && mapping[header], horizon.table);
    if (!entry || !entry.name) {
      // Eşlemede bu başlık yoksa, kullanıcının ufukta ELLE yazdığı sütuna güvenilir.
      // Antrepo (IAS) rolünün alan kataloğunda "Sezon" yoktur; eskiden bu durum
      // sezon filtresini tamamen engelliyordu. Artık yalnız gidilecek hiçbir sütun
      // bilgisi yoksa hata verilir.
      if (String(horizon[fieldKey] || '').trim()) return;
      throw new ModelRefreshError(
        `${connectionLabel(item)} için ${header} sütunu ne alan eşlemesinde ne de ufuk ayarında belirtilmiş; zaman ufku uygulanamadı.`,
        'MODEL_REFRESH_HORIZON_MAPPING_MISSING', 400, { header });
    }
    if (entry.kind === 'measure') {
      throw new ModelRefreshError(
        `${connectionLabel(item)} için ${header} bir ölçüye eşlenmiş. Sezon/tarih filtresi normal bir model sütununa bağlanmalıdır.`,
        'MODEL_REFRESH_HORIZON_MEASURE_INVALID', 400, { header, entry });
    }
    const nextTable = String(entry.table || horizon.table || '').trim();
    const nextField = String(entry.name || '').trim();
    if (!nextTable || !nextField) return;
    // Kullanıcı ufuk sütununu elle doldurduysa eşlemeden gelen değer onu ezmez.
    if (String(horizon[fieldKey] || '').trim() && String(horizon[tableKey] || '').trim()) return;
    if (String(horizon[tableKey] || '').trim() !== nextTable || String(horizon[fieldKey] || '').trim() !== nextField) {
      horizon[tableKey] = nextTable;
      horizon[fieldKey] = nextField;
      repaired = true;
      warnings.push(`${header} filtresi model eşlemesine göre ${nextTable}[${nextField}] alanına bağlandı.`);
    }
  };

  alignField('Sezon', 'seasonTable', 'seasonField', Array.isArray(horizon.seasons) && horizon.seasons.length > 0);
  alignField('Orijinal Exfactory Merch Tarih', 'dateTable', 'dateField', Boolean(horizon.dateStart || horizon.dateEnd));

  if (repaired && item) item.horizon = horizon;
  return { horizon, repaired, warnings };
}

function sameMappingEntry(a, b, fallbackTable = '') {
  const left = modelFields.normalizeMappingEntry(a, fallbackTable);
  const right = modelFields.normalizeMappingEntry(b, fallbackTable);
  return Boolean(left && right && left.kind === right.kind
    && String(left.table || fallbackTable) === String(right.table || fallbackTable)
    && String(left.name || '') === String(right.name || ''));
}

function matchingProjectionMapping(item, role, existingMapping, ruleValue) {
  if (role !== 'asas' && role !== 'antrepo') return {};
  const config = normalizeAntrepoMatchConfig(ruleValue);
  const fallbackTable = String(item && item.horizon && item.horizon.table || '').trim();
  const out = {};
  // Yalnız sipariş ↔ antrepo birleştirmesini kısıtlayan koşullar projekte edilir.
  // Başka bir kaynak çiftine ait koşulu buraya eklemek sorgunun granülerliğini
  // sessizce değiştirir ve satırları böler.
  for (const condition of matchConditionsForPair(config, 'asas', 'antrepo')) {
    // Operand önce KAYNAK KİMLİĞİYLE aranır: aynı rolde birden çok bağlantı
    // varsa her biri kendi sütununu projekte etmelidir.
    const side = matchOperandForSource(condition, item && item.id, role);
    let entry = null;
    if (side && side.table && side.name) entry = { table: side.table, name: side.name, kind: 'column' };
    const canonical = side && (side.canonicalHeader || side.header);
    if (!entry && canonical && existingMapping && existingMapping[canonical]) entry = existingMapping[canonical];
    entry = modelFields.normalizeMappingEntry(entry, fallbackTable);
    if (!entry || !entry.name || entry.kind === 'measure') continue;
    // Aynı model sütunu zaten kanonik bir başlıkla sorgulanıyorsa ikinci kez
    // SUMMARIZECOLUMNS'a eklemek hata üretir. Parser kanonik alanı config içindeki
    // canonicalHeader üzerinden okuyabilir.
    const duplicate = Object.values(existingMapping || {}).some(value => sameMappingEntry(value, entry, fallbackTable));
    if (!duplicate) out[`__MATCH_${condition.id}`] = entry;
  }
  return out;
}


// IAS sorgusu yalnız Backlog/CP'nin gerçekten kullandığı satır alanlarını projekte
// eder. Sezon/MAG/MMYG gibi Ufuk alanları filtre ifadesinde kullanılmaya devam
// eder; çıktı gruplamasına katılmaz. Bu alanların farklı boyut tablolarından
// gelmesi eski sorguda gereksiz kombinasyonlar üretebiliyordu.
function antrepoProjectionMapping(mapping, ruleValue) {
  const source = mapping && typeof mapping === 'object' ? mapping : {};
  const excluded = new Set(modelFields.fieldsForRole('antrepo')
    .filter(field => field.usedBy === 'Ufuk')
    .map(field => field.header));
  // Net Alım Sipariş Miktarı IAS projeksiyonuna alınmaz; sipariş toplamının
  // tek yetkili kaynağı ASAS'tır. IAS yalnız parsiyel Yükleme Toplam Adet ve
  // operasyon alanlarını sağlar.

  const config = normalizeAntrepoMatchConfig(ruleValue);
  const requiredByRule = new Set(config.conditions
    .map(condition => {
      const side = matchOperandForRole(condition, 'antrepo');
      return side && (side.canonicalHeader || side.header);
    })
    .filter(Boolean));
  const out = {};
  for (const [header, entry] of Object.entries(source)) {
    if (header === 'Net Alım Sipariş Miktarı') continue;
    if (excluded.has(header) && !requiredByRule.has(header)) continue;
    out[header] = entry;
  }
  return out;
}

// IAS sorgusunun başlayacağı gerçek parsiyel fact/grain tablosu. İthalat
// Dosya No ve Konteyner No gibi alanlar ölçü değil, fact satırının normal
// sütunlarıdır. SUMMARIZECOLUMNS yerine bu tablo satır satır projekte edilir.
/* IAS satır granülü yükleme (parsiyel) fact tablosudur. İthalat Dosya No bir
   boyut tablosuna (ör. Dim_Ithalat) bağlanmış olabilir; dosya düzeyindeki bu
   tablo bir dosyadaki birden çok siparişi tek satırda taşır ve sipariş alanları
   SELECTEDVALUE ile BLANK döner. Bu yüzden ufuk tablosu dışında en çok eşlenmiş
   sütunu taşıyan tablo seçilir; eşitlikte İthalat Dosya No / Konteyner No
   tablosu kazanır. */
function antrepoGrainTable(mapping, fallbackTable = '', horizonTable = '') {
  const key = name => String(name || '').toLocaleUpperCase('tr-TR');
  const horizonKey = key(horizonTable);
  const counts = new Map();
  for (const [header, value] of Object.entries(mapping && typeof mapping === 'object' ? mapping : {})) {
    // Varış bilgisi boyut tablosundan gelir, parsiyelin satır granülünü seçemez.
    if (header === 'Varış Liman') continue;
    const entry = modelFields.normalizeMappingEntry(value, fallbackTable);
    if (!entry || entry.kind !== 'column' || !entry.table || key(entry.table) === horizonKey) continue;
    const current = counts.get(key(entry.table)) || { table: entry.table, count: 0 };
    current.count += 1;
    counts.set(key(entry.table), current);
  }
  const preferred = [];
  for (const header of ['İthalat Dosya No', 'Konteyner No']) {
    const entry = modelFields.normalizeMappingEntry(mapping && mapping[header], fallbackTable);
    if (entry && entry.kind === 'column' && entry.table) preferred.push(entry.table);
  }
  if (!preferred.length) return '';
  let best = null;
  for (const candidate of counts.values()) {
    if (!best || candidate.count > best.count) best = candidate;
  }
  const preferredBest = preferred
    .map(table => counts.get(key(table)) || { table, count: 0 })
    .reduce((a, b) => (b.count > a.count ? b : a));
  return best && best.count > preferredBest.count ? best.table : preferredBest.table;
}

/* IAS DATABASE İŞ GRANÜLÜ NORMALİZASYONU
 *
 * Otomatik IAS sorgusu gerçek 'Ithalat' fact tablosunu satır satır okur. Bu
 * bilinçli seçim sipariş/renk alanlarının BLANK kalmasını ve çapraz çarpımı
 * önler; fakat IASv2'de tek iş parsiyeli birden fazla teknik fact satırına
 * ayrılabilir. Yükleme Toplam Adet ölçüsü bu alt satırlarda parçalı döner.
 * Antrepo Excel / Power BI iş görünümü ise bu parçaları tek parsiyelde toplar.
 *
 * Ayrıca teknik fact tablosunda Supplier Portal Statü boş olan hazırlık
 * satırları bulunur. Antrepo Excel bunları operasyon satırı olarak yayınlamaz;
 * Buyer Log bunları daha önce "Durum Belirsiz" (çoğunlukla Tır) diye gerçek
 * sevkiyat sanıyordu.
 *
 * Bu katman DAX'ı tekrar SUMMARIZECOLUMNS'a çevirmeden aynı iş semantiğini
 * uygular:
 *   1) statüsüz teknik satırları dışarıda bırakır,
 *   2) projekte edilen bütün iş alanları aynı olan satırları tek parsiyelde
 *      birleştirir,
 *   3) yalnız Yükleme Toplam Adet'i toplar.
 *
 * İthalat Dosya No, Konteyner No, tarih, taşıt, statü vb. projekte edilen
 * alanların tamamı kimlikte kaldığı için gerçek farklı parsiyeller birleşmez.
 */
const ANTREPO_DATABASE_QTY_HEADER = 'Yükleme Toplam Adet';
const ANTREPO_DATABASE_STATUS_HEADER = 'Supplier Portal Statü';
const ANTREPO_DATABASE_FILE_HEADER = 'İthalat Dosya No';
const ANTREPO_DATABASE_REQUEST_HEADER = 'Yükleme Talep Tarih';
/* v20261118 — Statüsü boş AMA ithalat dosyası henüz oluşmamış ve yükleme
   talebi açılmış satırlar Antrepo Excel'de "Dosyası Oluşmamıştır" diye ayrı
   parsiyel olarak görünür (saha: 210 satır, hepsi Kamyon, HANDOVER yok).
   Database bunları da atıyordu; adetleri yanlışlıkla "Üretimde" kalıyordu.
   BL yeni statü metni üretmez: aşama mevcut "Yükleme Operasyonları"dır,
   dosya etiketi Excel'in kendi etiketidir. Dosyası OLAN statüsüz satırlar
   (saha: 7.547) Antrepo Excel'de yoktur ve atılmaya devam eder. */
const ANTREPO_LOADING_REQUEST_STATUS = 'Yükleme Operasyonları'; // i18n-ignore
const ANTREPO_NO_FILE_LABEL = 'Dosyası Oluşmamıştır'; // i18n-ignore

function antrepoDatabaseIdentityValue(value) {
  if (value == null) return '';
  return typeof value === 'string' ? value.trim() : value;
}

function antrepoDatabaseQuantity(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value == null ? '' : value).trim();
  if (!text) return null;
  const direct = Number(text);
  if (Number.isFinite(direct)) return direct;
  // Model sağlayıcısı bazı makinelerde ondalığı virgülle metin olarak döndürebilir.
  // Miktar normalde tam sayıdır; bu fallback yalnız açıkça sayısal metni kurtarır.
  if (/^-?\d+,\d+$/.test(text)) {
    const comma = Number(text.replace(',', '.'));
    if (Number.isFinite(comma)) return comma;
  }
  return null;
}

function normalizeAntrepoDatabaseRows(rows) {
  const input = Array.isArray(rows) ? rows : [];
  const output = [];
  const byBusinessGrain = new Map();
  let blankStatusRows = 0;
  let loadingRequestRows = 0;
  let retainedInputRows = 0;

  for (let sourceRow of input) {
    if (!sourceRow || typeof sourceRow !== 'object' || Array.isArray(sourceRow)) {
      // Sağlayıcı normalde yalnız nesne satırı döndürür. Beklenmeyen bir değer
      // varsa sessiz veri kaybı yaratmamak için olduğu gibi koru.
      output.push(sourceRow);
      continue;
    }

    const status = String(sourceRow[ANTREPO_DATABASE_STATUS_HEADER] == null
      ? '' : sourceRow[ANTREPO_DATABASE_STATUS_HEADER]).trim();
    if (!status) {
      const text = header => String(sourceRow[header] == null ? '' : sourceRow[header]).trim();
      const loadingRequestWithoutFile = !text(ANTREPO_DATABASE_FILE_HEADER) && Boolean(text(ANTREPO_DATABASE_REQUEST_HEADER));
      if (!loadingRequestWithoutFile) {
        blankStatusRows += 1;
        continue;
      }
      loadingRequestRows += 1;
      sourceRow = {
        ...sourceRow,
        [ANTREPO_DATABASE_STATUS_HEADER]: ANTREPO_LOADING_REQUEST_STATUS,
        [ANTREPO_DATABASE_FILE_HEADER]: ANTREPO_NO_FILE_LABEL,
      };
    }
    retainedInputRows += 1;

    const quantity = antrepoDatabaseQuantity(sourceRow[ANTREPO_DATABASE_QTY_HEADER]);
    const keyFields = Object.keys(sourceRow)
      .filter(key => key !== ANTREPO_DATABASE_QTY_HEADER && key !== modelHorizon.BLANK_ROW_GUARD)
      .sort();
    const keyParts = keyFields.map(key => [key, antrepoDatabaseIdentityValue(sourceRow[key])]);
    // Sayısal olmayan dolu miktarı yanlışlıkla başka satırla toplamayalım.
    if (quantity == null && String(sourceRow[ANTREPO_DATABASE_QTY_HEADER] == null
      ? '' : sourceRow[ANTREPO_DATABASE_QTY_HEADER]).trim()) {
      keyParts.push(['__RAW_QTY__', String(sourceRow[ANTREPO_DATABASE_QTY_HEADER]).trim()]);
    }
    const identity = JSON.stringify(keyParts);

    const existingIndex = byBusinessGrain.get(identity);
    if (existingIndex == null) {
      const row = { ...sourceRow };
      output.push(row);
      byBusinessGrain.set(identity, output.length - 1);
      continue;
    }

    const target = output[existingIndex];
    const current = antrepoDatabaseQuantity(target && target[ANTREPO_DATABASE_QTY_HEADER]);
    if (quantity != null) {
      target[ANTREPO_DATABASE_QTY_HEADER] = (current == null ? 0 : current) + quantity;
    }
  }

  return {
    rows: output,
    stats: {
      inputRows: input.length,
      outputRows: output.length,
      blankStatusRows,
      loadingRequestRows,
      collapsedRows: Math.max(0, retainedInputRows - byBusinessGrain.size),
    },
  };
}

/* v7.83 — FİLTRE DEĞERLERİNİN TİPİ KAYNAĞIN ŞEMASINDAN ÇÖZÜLÜR.

   Kaydedilmiş bir koşul, kurulduğu andaki arayüz tahminini (`valueType`)
   taşır. Model sütunu sayıysa ve kayıtta 'text' yazıyorsa DAX'a `IN { "123" }`
   yazılıyor ve yenileme tip hatasıyla düşüyordu. Şema tipi otoriterdir ve
   kayıtlı tahmini ezer.

   BEST-EFFORT: şema okunamazsa (VPN, yetki, zaman aşımı) çözücü null döner ve
   predicate üreticisi kayıtlı `valueType` ile bugünkü davranışına düşer. Tip
   metadata'sı için bir yenilemeyi DURDURMAK, düzelttiğinden büyük bir zarardır.
   Şema keşfi 10 dakika önbelleklidir; yenileme başına ek bir tarama doğurmaz. */
async function resolveColumnTypes(item, options = {}) {
  if (typeof options.columnType === 'function') return options.columnType;
  if (options.columnType === false) return null;
  try {
    const discoverSchema = options.discoverSchema || modelQuery.discoverSchema;
    const schema = await discoverSchema({
      server: item && item.server, catalog: item && item.catalog,
      timeoutMs: options.schemaTimeoutMs || 120000,
    }, options.queryOptions || {});
    const resolver = filterValueTypes.columnTypeIndex(schema);
    if (resolver && typeof resolver === 'function') resolver.schema = schema;
    return resolver;
  } catch (_) {
    return null;
  }
}
function buildConnectionQuery(item, options = {}) {
  const mode = item && item.mode === 'manual' ? 'manual' : 'auto';
  const role = normalizedRole(item);
  if (mode === 'manual') {
    const query = String(item && item.query || '').trim();
    if (!query) throw new ModelRefreshError(`${connectionLabel(item)} için manuel sorgu boş.`, 'MODEL_REFRESH_QUERY_MISSING', 400);
    return { query, headerMap: null, warnings: [], role, mode, generated: false };
  }
  const horizon = item && item.horizon || {};
  const activeGroups = Array.isArray(horizon.groups)
    ? horizon.groups.flatMap(group => group && Array.isArray(group.conditions) ? group.conditions : [])
      .filter(condition => condition && String(condition.field || '').trim())
    : [];
  const fullyQualifiedGroups = activeGroups.length > 0
    && activeGroups.every(condition => String(condition.table || '').trim() && String(condition.name || condition.field || '').trim());
  if (!String(horizon.table || '').trim() && !(role === 'antrepo' && fullyQualifiedGroups)) {
    throw new ModelRefreshError(`${connectionLabel(item)} için otomatik sorgu tablosu seçilmedi.`, 'MODEL_REFRESH_TABLE_MISSING', 400);
  }
  const baseMapping = item && item.mapping && Object.keys(item.mapping).length ? item.mapping : null;
  const cpMapping = {};
  const scopeTargets = Array.isArray(item && item._scopeTargets) ? item._scopeTargets : [];
  const includeCpColumns = !scopeTargets.length || scopeTargets.includes('cp');
  if (includeCpColumns) {
    for (const col of Array.isArray(item && item.cpColumns) ? item.cpColumns : []) {
      if (!col || !col.header || !col.name) continue;
      cpMapping[col.header] = { table: col.table || '', name: col.name, kind: col.kind === 'measure' ? 'measure' : 'column', folder: col.folder || '' };
    }
  }
  const mappedBase = baseMapping ? { ...baseMapping, ...cpMapping } : (Object.keys(cpMapping).length ? cpMapping : null);
  const matchMapping = matchingProjectionMapping(item, role, mappedBase || {}, options.matchRule);
  const fullMapping = mappedBase ? { ...mappedBase, ...matchMapping } : (Object.keys(matchMapping).length ? matchMapping : null);
  if (!fullMapping) {
    throw new ModelRefreshError(`${connectionLabel(item)} için alan eşlemesi yapılmadı.`, 'MODEL_REFRESH_MAPPING_MISSING', 400);
  }
  const missing = requiredMissing(role, fullMapping, options);
  if (missing.length) {
    throw new ModelRefreshError(`${connectionLabel(item)} için zorunlu alanlar eşleştirilmedi: ${missing.join(', ')}`, 'MODEL_REFRESH_MAPPING_INCOMPLETE', 400, { missingRequired: missing });
  }
  // Ufuk sütunları çıktıdan çıkarılsa bile sezon/tarih filtrelerinin hangi model
  // alanına bağlı olduğu önce tam eşleme üzerinden çözülür.
  const aligned = alignHorizonWithMapping(item, fullMapping);
  let mapping = role === 'antrepo'
    ? antrepoProjectionMapping(fullMapping, options.matchRule)
    : fullMapping;
  if (role === 'asas' && asasFabricMode(options) !== 'inline') {
    const fabric = new Set(modelFields.FABRIC_HEADERS);
    mapping = Object.fromEntries(Object.entries(mapping).filter(([header]) => !fabric.has(header)));
  }
  const horizonWithExtra = options.extraExpression
    ? { ...aligned.horizon, extraExpression: options.extraExpression }
    : aligned.horizon;
  let built;
  if (role === 'antrepo') {
    // _grainTable yalnız Yol Süresi Analizi'nin şirket sorgusu kopyasında bulunur:
    // filtre fact tablosundaki tarih sütununa yazıldığı için ufuk tablosu fact
    // olur; satır tablosu normal yenilemenin seçtiği tabloyla sabitlenir.
    // Kalıcı bağlantılarda bu alan yoktur, normal yenileme değişmez.
    const grainTable = String(item && item._grainTable || '').trim()
      || antrepoGrainTable(mapping, aligned.horizon.table, aligned.horizon.table);
    if (!grainTable) {
      throw new ModelRefreshError(
        `${connectionLabel(item)} için IAS parsiyel fact tablosu belirlenemedi. Field Mapping içinde İthalat Dosya No alanını gerçek bir model sütununa bağlayın.`,
        'MODEL_REFRESH_ANTREPO_GRAIN_MISSING', 422,
        { requiredField: 'İthalat Dosya No' });
    }
    // DAX katmanında gerçek fact tablosu satır satır SELECTCOLUMNS ile
    // projekte edilir; bu, farklı tablolardan gelen alanların çapraz çoğalmasını
    // ve sipariş/model/renk alanlarının BLANK kalmasını önler. IASv2'nin aynı iş
    // parsiyelini birden fazla teknik fact satırına bölmesi ise sorgu sonucundan
    // sonra normalizeAntrepoDatabaseRows() ile Antrepo Excel iş granülüne
    // indirilir. Gerçek farklı parsiyellerin kimlik alanları korunur.
    // Ufuk alanları (Sezon, MAG, MMYG, Buyer Grup…) çıktıya projekte edilmez ama
    // filtre koşulları onları Field Mapping'deki gerçek sütuna çözmelidir. Aksi
    // halde ASAS başlığı IAS tablosunda sütun adı sanılıp DAX'a yazılıyordu.
    built = modelHorizon.buildFactRowQuery(horizonWithExtra, mapping, {
      grainTable, columnType: options.columnType, filterMapping: fullMapping,
      // v20261118 — fact dışı alanlar varsayılan olarak RELATED ile okunur.
      // Saha ölçümü (37.031 IAS satırı, 5 tur): sonuç birebir aynı, IAS sunucu
      // süresi ~19,7 sn → ~5,3 sn. Model ilişkisi çoka-bir değilse SSAS
      // RELATED'ı reddeder; queryConnectionRows bir kez eski ifadeye döner.
      lookup: options.iasLookup === 'selectedvalue' ? 'selectedvalue' : 'related',
    });
  } else {
    built = modelHorizon.buildMappedQuery(horizonWithExtra, mapping, { columnType: options.columnType });
  }
  return {
    query: built.query,
    headerMap: built.headerMap || null,
    warnings: [...(aligned.warnings || []), ...(built.warnings || [])],
    role,
    mode,
    horizonRepaired: Boolean(aligned.repaired),
    generated: true,
  };
}

const FABRIC_KEY_HEADERS = Object.freeze(['Sipariş Kod', 'Model Adı', 'Renk Kod']); // i18n-ignore
const MAIN_FABRIC_TRUE_TEXT = Object.freeze(['1', '1.0', 'True', 'TRUE', 'true', 'Evet', 'EVET', 'Yes', 'YES']); // i18n-ignore

/* Ayrı kumaş sorgusu: yalnız sipariş anahtarı + kumaş alanları, yalnız
   Ana Kumaş Mı = 1 satırları, ana sorguyla AYNI ufuk. Ana Kumaş Mı sütununun
   veri tipi (sayı / metin / mantıksal) modelden modele değiştiği için filtre
   tipten bağımsız metin karşılaştırmasıyla kurulur (parse.isMainFabricFlag ile
   aynı değerler). Satır koruması ölçü olmasa da zorunludur: yalnız gruplama
   sütunlu SUMMARIZECOLUMNS tablolar arası çarpım üretir. */
function buildFabricQuery(item, options = {}) {
  const baseMapping = item && item.mapping && typeof item.mapping === 'object' ? item.mapping : {};
  const fallbackTable = String(item && item.horizon && item.horizon.table || '');
  const mainEntry = modelFields.normalizeMappingEntry(baseMapping['Ana Kumaş Mı'], fallbackTable);
  if (!mainEntry || mainEntry.kind !== 'column' || !mainEntry.table) return null;
  if (!FABRIC_KEY_HEADERS.every(header => baseMapping[header])) return null;
  const picked = [...FABRIC_KEY_HEADERS, ...modelFields.FABRIC_HEADERS].filter(header => baseMapping[header]);
  const fabricMapping = Object.fromEntries(picked.map(header => [header, baseMapping[header]]));
  const aligned = alignHorizonWithMapping(item, baseMapping);
  const column = modelHorizon.quoteColumn(mainEntry.table, mainEntry.name);
  const mainFilter = `FILTER(ALL(${column}), ${column} & "" IN { ${MAIN_FABRIC_TRUE_TEXT.map(value => `"${value}"`).join(', ')} })`;
  const horizon = options.extraExpression ? { ...aligned.horizon, extraExpression: options.extraExpression } : aligned.horizon;
  const built = modelHorizon.buildSummarizeQuery(horizon, fabricMapping, {
    columnType: options.columnType, filterMapping: baseMapping, extraFilterArgs: [mainFilter], forceRowGuard: true,
  });
  return { query: built.query, headerMap: built.headerMap || null, role: 'asas', mode: 'auto', generated: true };
}

/* Kumaş değerlerini ana ASAS satırlarına sipariş+model+renk ile ekler. Ana
   satır başına TEK satır kaldığı için parseASASRows / LFL değişmeden çalışır.
   Aynı anahtarda birden çok ana kumaş satırı varsa inline yolla aynı kural:
   alan bazında son DOLU değer kazanır. */
function enrichAsasRowsWithFabric(rows, fabricRows) {
  const entries = new Map();
  const duplicateKeys = new Set();
  for (const row of Array.isArray(fabricRows) ? fabricRows : []) {
    if (!row || typeof row !== 'object') continue;
    const key = antrepoMatchKey(row['Sipariş Kod'], row['Model Adı'], row['Renk Kod']);
    const current = entries.get(key);
    if (!current) { entries.set(key, { ...row }); continue; }
    duplicateKeys.add(key);
    for (const header of modelFields.FABRIC_HEADERS) {
      const value = row[header];
      if (value != null && String(value).trim() !== '') current[header] = value;
    }
  }
  let matched = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const entry = entries.get(antrepoMatchKey(row['Sipariş Kod'], row['Model Adı'], row['Renk Kod']));
    if (entry) matched += 1;
    for (const header of modelFields.FABRIC_HEADERS) {
      row[header] = header === 'Ana Kumaş Mı' ? (entry ? 1 : 0) : (entry && entry[header] != null ? entry[header] : '');
    }
  }
  return { matched, keys: entries.size, duplicates: duplicateKeys.size };
}

/* IAS UFKU UYUŞMAZLIĞI (v20261118, kullanıcı kararı)
   IAS'ta eşi bulunmayan ASAS siparişi, IAS kapsamının ufkunun DIŞINDAYSA
   sorun ufuktadır: sessizce "Üretimde" görünmesin, uyarılsın. Ufkun İÇİNDEYSE
   IAS'ta verisi yoktur; "Üretimde" doğru davranıştır, uyarı yok.
   Ufuk, Excel modundaki süzmeyle aynı motorla (horizon-fields.matchesHorizon)
   sipariş satırı üzerinde sınanır. Alanı ASAS siparişlerinde okunamayan koşul
   değerlendirmeden çıkarılır; bir grup boşalırsa her şeyi kapsar sayılır.
   Belirsizlikte uyarı VERMEMEK tarafında kalınır (yanlış alarm yok). */
function evaluableIasHorizon(horizon, orders) {
  const item = horizon && typeof horizon === 'object' ? horizon : {};
  const readable = field => orders.some(order => String(horizonFields.rowValue(order, field) == null ? '' : horizonFields.rowValue(order, field)).trim() !== '');
  if (horizonFields.hasActiveGroups(item)) {
    // DAX ile aynı: alanı seçilmiş en az bir koşulu olan gruplar etkindir.
    const active = (Array.isArray(item.groups) ? item.groups : [])
      .map(group => (Array.isArray(group && group.conditions) ? group.conditions : [])
        .filter(condition => condition && String(condition.field || '').trim()))
      .filter(conditions => conditions.length)
      .map(conditions => ({
        // Fiziksel IAS sütun adı değil, Buyer Log başlığı ASAS siparişinde okunur.
        conditions: conditions.map(condition => ({ ...condition, name: '' })).filter(condition => readable(condition.field)),
      }));
    if (!active.length || active.some(group => !group.conditions.length)) return null;
    return { horizon: { ...item, groups: active }, fields: [...new Set(active.flatMap(group => group.conditions.map(condition => condition.field)))] };
  }
  const seasons = Array.isArray(item.seasons) && item.seasons.length;
  const dates = Boolean(item.dateStart || item.dateEnd);
  if (!seasons && !dates) return null;
  // Eski ufukta sezon VEYA tarih: biri okunamıyorsa ufuk dar sınanır → sınama yok.
  if ((seasons && !readable('Sezon')) || (dates && !readable('Orijinal Exfactory Merch Tarih'))) return null;
  return { horizon: item, fields: [...(seasons ? ['Sezon'] : []), ...(dates ? ['Orijinal Exfactory Merch Tarih'] : [])] };
}
function iasHorizonExcludedOrders(orders, map, horizon, ruleValue) {
  const list = Array.isArray(orders) ? orders : [];
  const evaluable = evaluableIasHorizon(horizon, list);
  if (!evaluable) return null;
  // Yapılandırma sipariş başına yeniden normalleştirilmez (salt okunur, paylaşılan).
  const rule = prepareAntrepoMatchConfig(ruleValue);
  const excluded = list.filter(order => !findAntrepoHits(map || {}, order, { rule }).length
    && !horizonFields.matchesHorizon(order, evaluable.horizon));
  return { excluded, fields: evaluable.fields };
}

/* SSAS'ın RELATED'ı reddetmesi: fact tablosundan bu tabloya çoka-bir ilişki
   yok (çoka-çok, pasif ya da ters yönde). Gerçekten eksik bir sütun da aynı
   metni üretebilir; bu yüzden eski ifadeyle yalnız BİR kez yeniden denenir ve
   o denemenin hatası olağan Field Mapping onarım yoluna gider. */
function isRelatedLookupError(error, query) {
  if (!/\bRELATED\(/.test(String(query || ''))) return false;
  const text = String(error && (error.publicMessage || error.message) || error || '');
  return /have a relationship|relationship to any table|ilişki/i.test(text);
}

async function queryConnectionRows(item, options = {}) {
  if (options.signal && options.signal.aborted) {
    throw new ModelRefreshError('Yenileme kullanıcı tarafından durduruldu.', 'REFRESH_CANCELLED', 409);
  }
  const telemetry = typeof options.telemetry === 'function' ? options.telemetry : null;
  const label = connectionLabel(item);
  const mappingStartedMs = Date.now();
  if (telemetry) telemetry({ type:'start', category:'wait', connection:label, operation:'mapping-check', timestampMs:mappingStartedMs });
  let repair;
  try {
    repair = await ensureConnectionMapping(item, options);
  } catch (error) {
    if (telemetry) telemetry({ type:'end', category:'wait', connection:label, operation:'mapping-check', timestampMs:Date.now(), durationMs:Date.now() - mappingStartedMs, error:String(error && error.message || error) });
    throw error;
  }
  const mappingMs = Date.now() - mappingStartedMs;
  if (telemetry) telemetry({ type:'end', category:'wait', connection:label, operation:'mapping-check', timestampMs:Date.now(), durationMs:mappingMs });
  const columnType = await resolveColumnTypes(item, options);
  const liveHorizonRepair = repairHorizonAgainstSchema(item, columnType && columnType.schema);
  let iasLookupUsed = options.iasLookup;
  let built = buildConnectionQuery(item, { extraExpression: options.extraExpression, matchRule: options.matchRule, columnType, iasLookup: iasLookupUsed, asasFabricMode: options.asasFabricMode });
  debugGeneratedDax(label, built.query, options);
  const runRows = options.runModelRows || modelQuery.runModelRows;
  const queryStartedMs = Date.now();
  const lookupWarnings = [];
  const planFor = current => ({
    connectionId:item.id, server:item.server, catalog:item.catalog, role:item.role,
    query:current.query, requiredFields:current.headerMap||null,
    queryOptions:Object.fromEntries(Object.entries(options.queryOptions||{}).filter(([key])=>key!=='signal')),
  });
  const executeFor = current => () => runRows({
    server: item.server,
    catalog: item.catalog,
    query: current.query,
    headerMap: current.headerMap,
    // Uygulamanın ürettiği sorgular kullanıcı metni değildir; uzunluk sınırı ayrıdır.
    generated: Boolean(current.generated),
    maxRows: 2000000,
    timeoutMs: options.timeoutMs || DEFAULT_REFRESH_TIMEOUT_MS,
  }, { ...(options.queryOptions || {}), signal:options.signal || (options.queryOptions && options.queryOptions.signal) });
  const runBuilt = current => options.queryCoordinator
    ? options.queryCoordinator.run(planFor(current), executeFor(current))
    : executeFor(current)();
  let queryPlan = planFor(built);
  const fabricMode = normalizedRole(item) === 'asas' && built.generated ? asasFabricMode(options) : 'inline';
  let fabricBuilt = null;
  if (fabricMode === 'separate') {
    try { fabricBuilt = buildFabricQuery(item, { extraExpression: options.extraExpression, columnType }); }
    catch (error) { lookupWarnings.push(`${label}: kumaş sorgusu kurulamadı; kumaş alanları bu yenilemede boş. ${String(error && error.message || error)} / ${label}: the fabric query could not be built; fabric fields are empty in this refresh.`); }
    if (!fabricBuilt) {
      lookupWarnings.push(`${label}: "Ana Kumaş Mı" (ya da Sipariş Kod / Model Adı / Renk Kod) Field Mapping'de bir model sütununa eşlenmemiş; kumaş alanları bu yenilemede boş. / ${label}: "Ana Kumaş Mı" (or Sipariş Kod / Model Adı / Renk Kod) is not mapped to a model column in Field Mapping; fabric fields are empty in this refresh.`);
    } else debugGeneratedDax(`${label} · kumaş`, fabricBuilt.query, options);
  }
  const fabricStartedMs = Date.now();
  const fabricPromise = fabricBuilt
    ? runBuilt(fabricBuilt).then(value => ({ value, ms: Date.now() - fabricStartedMs }), error => ({ error, ms: Date.now() - fabricStartedMs }))
    : null;
  // Canlı ilerleme: model sorgusu dakikalar sürebilir; ayrıntılı bileşen
  // süreleri ancak sorgu bittiğinde ölçülür. Bu başlangıç/bitiş çifti yenileme
  // panelinin "şu an ne çalışıyor" bilgisini sorgu sürerken gösterebilmesi için.
  let liveQueryEnded = false;
  const endLiveQuery = error => {
    if (liveQueryEnded || !telemetry) return;
    liveQueryEnded = true;
    telemetry({ type:'end', category:'query', connection:label, source:normalizedRole(item), operation:'model-query', timestampMs:Date.now(), durationMs:Date.now() - queryStartedMs, ...(error ? { error:String(error && error.message || error) } : {}) });
  };
  if (telemetry) telemetry({ type:'start', category:'query', connection:label, source:normalizedRole(item), operation:'model-query', timestampMs:queryStartedMs });
  let result;
  try {
    try {
      result = await runBuilt(built);
    } catch (error) {
      if (!(built.generated && built.role === 'antrepo' && isRelatedLookupError(error, built.query))) throw error;
      if (telemetry) telemetry({ type:'measure', category:'query', connection:label, operation:'model-query-related-fallback', timestampMs:queryStartedMs, durationMs:Date.now() - queryStartedMs, error:String(error && error.message || error) });
      iasLookupUsed = 'selectedvalue';
      built = buildConnectionQuery(item, { extraExpression: options.extraExpression, matchRule: options.matchRule, columnType, iasLookup: iasLookupUsed, asasFabricMode: options.asasFabricMode });
      debugGeneratedDax(label, built.query, options);
      queryPlan = planFor(built);
      lookupWarnings.push(`${label}: IAS modelinde ilişki çoka-bir olmadığı için RELATED okuma reddedildi; sorgu eski CALCULATE(SELECTEDVALUE(...)) ifadesiyle yeniden çalıştırıldı (veri aynı, sunucu süresi daha uzun). / ${label}: the IAS model rejected RELATED because the relationship is not many-to-one; the query was re-run with the previous CALCULATE(SELECTEDVALUE(...)) form (same data, longer server time).`);
      result = await runBuilt(built);
    }
  } catch (firstError) {
    let error = firstError;
    /* Otomatik eklenen IAS gerçekleşen tarih sütunları sorguyu bozuyorsa CP /
       Backlog yenilemesi DURMAZ: bu sütunlar olmadan bir kez yeniden denenir.
       Yeniden deneme başarılıysa sütunlar kalıcı olarak çıkarılır ve bir daha
       eklenmez; o da başarısızsa sorun bu sütunlar değildir, eşleme geri konur. */
    const milestoneHeaders = normalizedRole(item) === 'antrepo' && Array.isArray(item.iasMilestoneHeaders)
      ? item.iasMilestoneHeaders.filter(header => item.mapping && item.mapping[header]) : [];
    if (milestoneHeaders.length && !(options.signal && options.signal.aborted)) {
      const saved = Object.fromEntries(milestoneHeaders.map(header => [header, item.mapping[header]]));
      milestoneHeaders.forEach(header => { delete item.mapping[header]; });
      try {
        built = buildConnectionQuery(item, { extraExpression: options.extraExpression, matchRule: options.matchRule, columnType, iasLookup: iasLookupUsed, asasFabricMode: options.asasFabricMode });
        queryPlan = planFor(built);
        result = await runBuilt(built);
        item.iasMilestoneHeaders = [];
        item.iasMilestonesDisabled = true;
        repair = { ...repair, repaired: true };
        lookupWarnings.push(`${label}: IAS lojistik sütunları (${milestoneHeaders.join(', ')}) sorguyu bozduğu için çıkarıldı; yenileme bu sütunlar olmadan tamamlandı. / ${label}: the IAS logistics columns (${milestoneHeaders.join(', ')}) broke the query and were removed; the refresh completed without them.`);
        error = null;
      } catch (retryError) {
        Object.assign(item.mapping, saved);
        built = buildConnectionQuery(item, { extraExpression: options.extraExpression, matchRule: options.matchRule, columnType, iasLookup: iasLookupUsed, asasFabricMode: options.asasFabricMode });
        queryPlan = planFor(built);
      }
    }
    if (error) {
    endLiveQuery(error);
    if (telemetry) telemetry({ type:'measure', category:'query', connection:label, operation:'model-query-failed', timestampMs:queryStartedMs, durationMs:Date.now() - queryStartedMs, error:String(error && error.message || error) });
    const repairAction = fieldMappingRepairFromError(item, error);
    if (repairAction && repairAction.sourceId && repairAction.header) {
      const raw = String(error && (error.publicMessage || error.message) || error);
      throw new ModelRefreshError(
        `${raw}\n→ ${label}: "${repairAction.header}" alanını Field Mapping'de bu modeldeki gerçek sütuna eşleyin.`,
        'MODEL_REFRESH_FIELD_MAPPING_REQUIRED',
        422,
        {
          repairAction,
          originalCode: String(error && error.code || ''),
        });
    }
    throw error;
    }
  }
  endLiveQuery(null);
  const providerMs = Number(result.elapsedMs) || 0;
  const parseMs = Number(result.parseMs) || 0;
  const connectionOpenMs = Number(result.connectionOpenMs) || 0;
  const executeMs = Number(result.executeMs) || 0;
  const writeMs = Number(result.writeMs) || 0;
  const retryMs = Number(result.retryMs) || 0;
  const setupMs = Number(result.setupMs) || 0;
  const cleanupMs = Number(result.cleanupMs) || 0;
  const overheadMs = Number(result.overheadMs) || Math.max(0, providerMs - connectionOpenMs - executeMs - writeMs - retryMs);
  if (telemetry) {
    let componentStartedMs = queryStartedMs;
    const components = [
      ['wait', 'provider-setup', setupMs || overheadMs],
      ['connection-open', 'connection-open', connectionOpenMs],
      ['query', 'server-query', executeMs],
      ['retry', 'retry', retryMs],
      ['wait', 'result-write', writeMs],
      ['wait', 'provider-cleanup', cleanupMs],
      ['wait', 'node-parse', parseMs],
    ];
    for (const [category, operation, durationMs] of components) {
      telemetry({ type:'measure', category, connection:label, operation, timestampMs:componentStartedMs, durationMs });
      componentStartedMs += durationMs;
    }
  }
  if (result.truncated) {
    throw new ModelRefreshError(`${connectionLabel(item)} sonucu 2.000.000 satır sınırına ulaştı; eksik veriyle refresh yapılmadı. Ufuk ayarını daraltın.`, 'MODEL_REFRESH_TRUNCATED', 409);
  }
  // Boş-ölçü satırı eleme koruması yalnız DAX'ı ayakta tutmak için vardır; sonuçta
  // görünmesi gerekmez. Ayrıştırıcılar zaten yok sayıyor, ama önizleme ve sütun
  // listelerinde kafa karıştırmasın diye burada temizlenir.
  let rows = Array.isArray(result.rows) ? result.rows : [];
  for (const row of rows) {
    if (row && typeof row === 'object' && Object.prototype.hasOwnProperty.call(row, modelHorizon.BLANK_ROW_GUARD)) {
      delete row[modelHorizon.BLANK_ROW_GUARD];
    }
  }

  let fabricSummary = null;
  if (fabricMode !== 'inline') {
    let fabricRows = [];
    if (fabricPromise) {
      const fabric = await fabricPromise;
      if (fabric.error) {
        lookupWarnings.push(`${label}: kumaş sorgusu çalışmadı; sipariş verisi güncellendi ama kumaş alanları bu yenilemede boş. ${String(fabric.error && (fabric.error.publicMessage || fabric.error.message) || fabric.error)} / ${label}: the fabric query failed; orders were refreshed but fabric fields are empty in this refresh.`);
      } else {
        fabricRows = Array.isArray(fabric.value && fabric.value.rows) ? fabric.value.rows : [];
        if (telemetry) telemetry({ type:'measure', category:'query', connection:label, operation:'fabric-query', timestampMs:fabricStartedMs, durationMs:fabric.ms });
      }
      fabricSummary = {
        rows: fabricRows.length, ms: fabric.ms,
        executeMs: Number(fabric.value && fabric.value.executeMs) || 0, writeMs: Number(fabric.value && fabric.value.writeMs) || 0,
        error: fabric.error ? String(fabric.error && fabric.error.message || fabric.error) : '',
      };
    }
    const enrichment = enrichAsasRowsWithFabric(rows, fabricRows);
    if (fabricSummary) Object.assign(fabricSummary, enrichment);
    if (enrichment.duplicates) {
      lookupWarnings.push(`${enrichment.duplicates} sipariş kimliğinde birden fazla Ana Kumaş Mı = 1 satırı bulundu; her kumaş alanı dolu olan son satırdan alındı. / ${enrichment.duplicates} order identities have more than one main-fabric row; each fabric field was taken from the last non-empty row.`);
    }
  } else if (fabricPromise) {
    await fabricPromise;
  }

  // Yalnız Buyer Log'un ürettiği otomatik IAS Database sorgusunda uygulanır.
  // Manuel sorgu kullanan kullanıcı kendi satır semantiğini tanımladığı için
  // burada yeniden gruplandırılmaz.
  let databaseNormalization = null;
  if (built.generated && built.role === 'antrepo') {
    databaseNormalization = normalizeAntrepoDatabaseRows(rows);
    rows = databaseNormalization.rows;
    const kept = databaseNormalization.stats.loadingRequestRows;
    if (kept) {
      lookupWarnings.push(`${label}: Supplier Portal statüsü boş, ithalat dosyası oluşmamış ve yükleme talebi açılmış ${kept} IAS satırı Antrepo Excel'deki gibi "Yükleme Operasyonları · Dosyası Oluşmamıştır" parsiyeli olarak alındı. / ${label}: ${kept} IAS rows with a blank Supplier Portal status, no import file yet and an open loading request were included as "Loading Operations · no import file" partials, as in the Antrepo Excel.`);
    }
  }

  return {
    item,
    rows,
    query: built.query,
    queryFingerprint: options.queryCoordinator ? options.queryCoordinator.fingerprint(queryPlan) : '',
    warnings: [...(repair.warnings || []), ...(liveHorizonRepair.warnings || []), ...(built.warnings || []), ...lookupWarnings],
    mappingRepaired: Boolean(repair.repaired || liveHorizonRepair.repaired || built.horizonRepaired),
    repairedHeaders: repair.repairedHeaders || [],
    summary: {
      at: new Date().toISOString(),
      ok: true,
      // Tüketicilerin gördüğü satır sayısı iş granülüne normalize edilmiş
      // satır sayısıdır; sağlayıcının ham fact satır sayısı ayrıca tutulur.
      rowCount: rows.length,
      rawRowCount: Number(result.rowCount) || (Array.isArray(result.rows) ? result.rows.length : 0),
      normalization: databaseNormalization ? databaseNormalization.stats : null,
      elapsedMs: Number(result.elapsedMs) || 0,
      provider: String(result.provider || ''),
      // ModelQuery.ps1: 'csharp' (derlenmiş hızlı yazıcı) | 'powershell' (geri dönüş)
      csvWriter: String(result.csvWriter || ''),
      asasFabricMode: fabricMode,
      fabricQuery: fabricSummary,
      outFile: '',
      error: '',
    },
    // Bileşenlerin toplamı bağlantının gerçek uçtan uca süresidir. PowerShell
    // süreç/sağlayıcı hazırlığı ve bağlantı açma artık SQL execution'a karışmaz.
    timings: {
      totalMs: mappingMs + providerMs + parseMs,
      mappingMs,
      connectionOpenMs: Number(result.connectionOpenMs) || 0,
      executeMs: Number(result.executeMs) || 0,
      writeMs: Number(result.writeMs) || 0,
      parseMs,
      retryMs: Number(result.retryMs) || 0,
      setupMs,
      cleanupMs,
      overheadMs,
      uiBlockingMs: Number(result.uiBlockingMs) || 0,
    },
  };
}

async function mapWithConcurrency(values, concurrency, mapper) {
  const items = Array.from(values || []), results = new Array(items.length);
  const limit = Math.max(1, Math.min(items.length || 1, Number(concurrency) || 2));
  let cursor = 0;
  async function worker() {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length:limit }, () => worker()));
  return results;
}

/**
 * Bir bağlantının etkin kapsamlarını çalıştırır.
 * Aynı kapsam birden çok hedefi besliyorsa TEK sorgu çalışır; hedefler ayrı
 * kapsamlara konmuşsa her biri kendi koşullarıyla ayrı sorgu olur.
 * Döner: Map(hedef → { scope, run })
 */
// Bir roldeki TÜM aktif bağlantıların kapsamlarını birlikte çözer.
// Her hedef tek bir (bağlantı, kapsam) çiftine bağlanır; ilk talep eden kazanır.
function resolveRoleTargets(items, role) {
  const claimed = new Map();
  const conflicts = [];
  for (const item of items) {
    for (const scope of effectiveScopes(item)) {
      if (scope.enabled === false) continue;
      for (const target of scope.targets || []) {
        if (claimed.has(target)) {
          conflicts.push(`${connectionLabel(item)} · ${modelScopes.scopeLabel(scope)} kapsamı ${target.toUpperCase()} hedefini de istiyor, ancak bu hedef ${connectionLabel(claimed.get(target).item)} tarafından karşılanıyor.`);
          continue;
        }
        claimed.set(target, { item, scope });
      }
    }
  }
  return { claimed, conflicts };
}

function effectiveScopes(item) {
  if (Array.isArray(item.scopes) && item.scopes.length) return item.scopes;
  // Kapsamsız (eski) kayıt rolün tüm hedeflerini besler sayılır — ancak kullanıcının
  // Veri Yönetimi'nden bilerek kapattığı modüller HARİÇ; yoksa kapatılan besleme
  // bu kurtarma dalından geri girerdi.
  const detached = new Set((Array.isArray(item.parkedBindings) ? item.parkedBindings : [])
    .map(entry => String(entry && entry.moduleId || '').trim()).filter(Boolean));
  const targets = modelScopes.allowedTargets(normalizedRole(item)).filter(target => !detached.has(target));
  if (!targets.length) return [];
  return [{
    id: `${item.id || 'conn'}-default`, name: '',
    targets,
    enabled: true, limitToCpOrders: false, horizon: item.horizon || {},
  }];
}

/**
 * Roldeki bağlantıların kapsamlarını çalıştırır.
 * Döner: { byTarget: Map(hedef → {item, scope, run}), warnings }
 */
async function runRoleScopes(items, role, options = {}, perScopeOptions = () => ({})) {
  const { claimed, conflicts } = resolveRoleTargets(items, role);
  let entries = [...claimed.entries()];
  if (Array.isArray(options.targets) && options.targets.length) {
    const wanted = new Set(options.targets);
    entries = entries.filter(([target]) => wanted.has(target));
  }
  // Aynı (bağlantı, kapsam) çiftini iki kez sorgulamayalım.
  const jobs = new Map();
  for (const [, entry] of entries) {
    const key = `${entry.item.id}|${entry.scope.id}`;
    if (!jobs.has(key)) jobs.set(key, entry);
  }
  const results = await mapWithConcurrency([...jobs.entries()], options.maxConcurrency || 2, async ([key, entry]) => {
    const scoped = { ...entry.item, horizon: entry.scope.horizon, _scopeTargets: entry.scope.targets || [] };
    const extra = await perScopeOptions(entry.scope, entry.item);
    return [key, await queryConnectionRows(scoped, { ...options, ...extra })];
  });
  const runs = new Map(results);
  const byTarget = new Map();
  for (const [target, entry] of entries) {
    byTarget.set(target, { ...entry, run: runs.get(`${entry.item.id}|${entry.scope.id}`) });
  }
  return { byTarget, warnings: conflicts };
}

async function runConnectionScopes(item, options = {}, perScopeOptions = () => ({})) {
  // Kapsam tanımlanmamışsa bağlantının tek ufku, rolün izin verdiği tüm hedefleri
  // besleyen bir kapsam sayılır. Böylece eski kayıtlar ve doğrudan kurulan
  // bağlantı nesneleri davranış değiştirmeden çalışır.
  const scopes = (Array.isArray(item.scopes) && item.scopes.length)
    ? item.scopes
    : [{ id: `${item.id || 'conn'}-default`, name: '', targets: modelScopes.allowedTargets(normalizedRole(item)), enabled: true, horizon: item.horizon || {} }];
  let byTarget = modelScopes.scopeByTarget(scopes);
  // Kısmi yenileme: yalnız istenen sayfaların kapsamları çalışır. Bir sayfayı tek
  // başına güncellerken diğerlerinin sorgusu hiç atılmaz.
  if (Array.isArray(options.targets) && options.targets.length) {
    const wanted = new Set(options.targets);
    byTarget = new Map([...byTarget].filter(([target]) => wanted.has(target)));
  }
  const uniqueScopes = [...new Map([...byTarget.values()].map(scope => [scope.id, scope])).values()];
  // Kapsamlar birbirinden bağımsız sorgulardır; sırayla çalıştırmak toplam süreyi
  // gereksiz yere sürelerin toplamına çıkarırdı.
  const results = await mapWithConcurrency(uniqueScopes, options.maxConcurrency || 2, async scope => {
    const scoped = { ...item, horizon: scope.horizon, _scopeTargets: scope.targets || [] }; // kapsamın ufku geçerlidir
    const extra = await perScopeOptions(scope);
    return [scope.id, await queryConnectionRows(scoped, { ...options, ...extra })];
  });
  const runs = new Map(results);
  const out = new Map();
  for (const [target, scope] of byTarget) out.set(target, { scope, run: runs.get(scope.id) });
  return out;
}

// v4.09: Antrepo'yu ASAS sipariş kodlarına göre daraltan mekanizma kaldırıldı.
// Gerekçe: bu daraltma, iki modelden gelen sipariş kodu biçimleri birebir
// tutmadığında Antrepo satırlarını sessizce eleyip CP'de yanlış "Üretimde"
// üretiyordu. Antrepo artık yalnız kendi kapsam koşullarıyla çalışır ve
// ASAS sorgusunu beklemez (iki sorgu paralel gider).

/**
 * Antrepo sonucunun CP tarafıyla gerçekten eşleşip eşleşmediğini raporlar.
 *
 * Bu rapor olmadan, sütun adı tutmadığında ya da anahtarlar uyuşmadığında sistem
 * SESSİZCE bütün siparişleri "Üretimde" gösteriyordu: kullanıcı için hata yok,
 * uyarı yok, yalnız yanlış veri. Artık her yenilemede kaç satır geldiği, hangi
 * sütunların hangi model sütunlarından okunduğu ve kaç siparişin eşleştiği
 * bildirimde görünür.
 */
function describeAntrepoMatch(target, map, orders, run, ruleValue, cooperative = {}) {
  return runStepsAsync(describeAntrepoMatchSteps(target, map, orders, run, ruleValue), cooperative);
}
// Sipariş döngüsü süre bütçesiyle olay döngüsüne döner; uyarılar birebir aynıdır.
function* describeAntrepoMatchSteps(target, map, orders, run, ruleValue) {
  const label = String(target || '').toUpperCase();
  const meta = antrepoParseMeta(map) || {};
  const warnings = [];
  const columns = Array.isArray(meta.columns) ? meta.columns : [];
  // Salt okunur, paylaşılan yapılandırma: sipariş döngüsünde yeniden normalleştirilmez.
  const config = prepareAntrepoMatchConfig(ruleValue);

  if (meta.ok === false) {
    warnings.push(
      `Antrepo (${label}): ${meta.reason || 'sonuç okunamadı.'} Modelden dönen sütunlar: ${columns.length ? columns.join(', ') : '(yok)'}. ` +
      `Horizon ve Bağlantı içindeki IAS Field Mapping alanlarını doğrulayın.`);
    return warnings;
  }

  const diag = {};
  let matched = 0;
  const unmatchedSamples = [];
  let step = 0;
  for (const order of Array.isArray(orders) ? orders : []) {
    if ((++step & STEP_MASK) === 0) yield;
    const hit = findAntrepoHit(map, order, { rule: config, diag });
    if (hit) matched++;
    else if (unmatchedSamples.length < 5) {
      unmatchedSamples.push(dynamicAntrepoMatchKey(order, 'asas', config) || '(eksik koşul)');
    }
  }

  const total = Array.isArray(orders) ? orders.length : 0;
  warnings.push(
    `Antrepo (${label}): eşleştirme kuralı "${antrepoMatchConfigLabel(config)}". ` +
    `Modelden ${meta.dataRows || 0} satır, ${meta.keyCount || 0} kayıt; ${total} ASAS satırının ${matched} tanesi bütün koşullarla birebir eşleşti.`);

  if (!meta.matchableRows) {
    warnings.push(
      `Antrepo (${label}): seçili koşulların tamamı dolu olan IAS satırı bulunamadı. ` +
      `ASAS - IAS Eşleştirme Kuralı ekranındaki sütun seçimlerini ve IAS Field Mapping ayarlarını doğrulayın.`);
  } else if (meta.matchableRows < (meta.dataRows || 0)) {
    warnings.push(
      `Antrepo (${label}): ${(meta.dataRows || 0) - meta.matchableRows} IAS satırında seçili koşullardan en az biri boş olduğu için satır eşleştirmeye alınmadı.`);
  }
  if (diag.ambiguous) {
    if (label === 'BACKLOG') {
      warnings.push(
        `Antrepo (${label}): ${diag.ambiguous} ASAS siparişi birden fazla birebir IAS kaydına denk geldi. ` +
        `Bu kayıtlar Backlog'da ayrı parsiyeller olarak korunur; her parsiyelin miktarı IAS Yükleme Toplam Adet alanından alınır.`);
    } else if (label === 'CP') {
      warnings.push(
        `Antrepo (${label}): ${diag.ambiguous} ASAS satırı birden fazla birebir IAS kaydına denk geldi. ` +
        `CP'nin mevcut çalışma düzeni gereği Tahmini Antrepo Giriş Tarihi en yeni olan IAS satırı, alanları başka satırlarla birleştirilmeden, tek parça hâlinde kullanılır.`);
    } else {
      warnings.push(
        `Antrepo (${label}): ${diag.ambiguous} ASAS satırı birden fazla birebir IAS kaydına denk geldi; hedef ekran kendi parsiyel kuralına göre bu kayıtları işler.`);
    }
  }
  if (diag.targetIncomplete) {
    warnings.push(
      `Antrepo (${label}): ${diag.targetIncomplete} ASAS satırında seçili koşullardan en az biri boş olduğu için IAS verisi bağlanmadı.`);
  }
  if (matched < total) {
    const iasSamples = Object.values(map || {}).slice(0, 5)
      .map(entry => dynamicAntrepoMatchKey(entry, 'ias', config) || '(eksik koşul)');
    warnings.push(
      `Antrepo (${label}): eşleşmeyen ASAS anahtar örnekleri — ${unmatchedSamples.join(' , ') || '(yok)'}. ` +
      `IAS anahtar örnekleri — ${iasSamples.join(' , ') || '(yok)'}. Bütün koşullar AND ile bağlıdır; tek fark bile eşleşmeyi engeller.`);
  }

  const counts = Array.isArray(meta.statusCounts) ? meta.statusCounts : [];
  if (counts.length) {
    const shown = counts.slice(0, 12).map(([name, count]) => `${name} ${count}`).join(' · ');
    const rest = counts.length > 12 ? ` (+${counts.length - 12} statü daha)` : '';
    warnings.push(`Antrepo (${label}): modelden gelen statü dağılımı — ${shown}${rest}.`);
  }
  if (meta.blankStatus) {
    warnings.push(`Antrepo (${label}): ${meta.blankStatus} satırda Supplier Portal Statü boş geldi; eşleşse bile bu satırlar CP'de Üretimde görünür.`);
  }
  if (meta.blankLoadedQty) {
    warnings.push(
      `Antrepo (${label}): ${meta.blankLoadedQty} IAS satırında Yükleme Toplam Adet boş veya sayısal değil. ` +
      `Backlog parsiyel miktarı bu alan olmadan doğru hesaplanamaz; IAS Field Mapping içindeki Yükleme Toplam Adet eşlemesini ve kaynak veriyi kontrol edin.`);
  }
  if (total && !matched) {
    const audit = auditAntrepoMatching(orders, map, config);
    const risky = Object.values(audit.fields || {})
      .filter(field => field.shared === 0)
      .map(field => field.label)
      .slice(0, 4);
    warnings.push(
      `Antrepo (${label}): HİÇBİR satır eşleşmedi; IAS bilgisi bağlanmadı. ` +
      `${risky.length ? `Ortak değeri olmayan koşullar: ${risky.join(' · ')}. ` : ''}` +
      `ASAS - IAS Eşleştirme Kuralı ekranındaki Denetle işlevini kullanın.`);
  }
  return warnings;
}


// IAS model sonucunu Backlog'a vermeden önce yalnız kesin, tahminsiz veri
// bütünlüğü kontrolleri uygulanır. Sipariş miktarının aşılması tek başına hata
// değildir; manuel IAS verisinde gerçek fazla yüklemeler bulunabildiği için oran
// veya tolerans üzerinden satır silinmez ya da refresh engellenmez.
function validateAntrepoIntegrity(target, map, orders, ruleValue) {
  const meta = antrepoParseMeta(map) || {};
  const label = String(target || '').toUpperCase();
  const warnings = [];
  if (meta.ok === false) {
    // IAS'da hiç satır bulunmaması geçerli bir durumdur: ASAS siparişlerinin
    // tamamı henüz üretimde olabilir. Başlıksız/boş sonuçta zorunlu alanları
    // tahmin etmeyiz ama refresh'i de yanlışlıkla engellemeyiz. Satır geldiyse
    // ve zorunlu sütunlar çözülemiyorsa veri bütünlüğü hatasıdır.
    const returnedRows = Math.max(Number(meta.dataRows) || 0, Number(meta.rowCount) || 0);
    if (!returnedRows) return warnings;
    throw new ModelRefreshError(
      `Antrepo (${label}) veri bütünlüğü hatası: ${meta.reason || 'zorunlu IAS sütunları çözülemedi.'} Yanlış Backlog üretilmedi.`,
      'MODEL_REFRESH_ANTREPO_COLUMNS_MISSING', 422,
      { target: label, missing: meta.missing || [] });
  }
  if (Number(meta.blankLoadedQty) > 0) {
    throw new ModelRefreshError(
      `Antrepo (${label}) veri bütünlüğü hatası: ${meta.blankLoadedQty} IAS satırında Yükleme Toplam Adet boş veya sayısal değil. Parsiyel miktarı tahmin edilmedi ve yanlış Backlog üretilmedi.`,
      'MODEL_REFRESH_ANTREPO_LOADED_QTY_MISSING', 422,
      { target: label, blankLoadedQty: meta.blankLoadedQty });
  }

  // IAS Net Alım Sipariş Miktarı bilinçli olarak doğrulanmaz; bu alan Backlog
  // hesabında kullanılmaz. Sipariş toplamı her zaman ASAS'tan gelir.

  if (Number(meta.keyCount) !== Number(meta.matchableRows)) {
    throw new ModelRefreshError(
      `Antrepo (${label}) veri bütünlüğü hatası: eşleşebilir IAS satırlarının tamamı bağımsız parsiyel olarak korunamadı. Yanlış Backlog üretilmedi.`,
      'MODEL_REFRESH_ANTREPO_ROW_GRAIN_LOST', 409,
      { target: label, keyCount: meta.keyCount, matchableRows: meta.matchableRows });
  }
  if (meta.blankPartialIdentity > 0) {
    warnings.push(
      `Antrepo (${label}): ${meta.blankPartialIdentity} IAS satırında İthalat Dosya No boş geldi. Fact satırları yine ayrı parsiyel olarak korunmuştur; kaynak veri kalitesi için dosya numarasını kontrol edin.`);
  }
  return warnings;
}

async function loadFromModelConnections(items, options = {}) {
  const includeAntrepo = options.includeAntrepo !== false;
  const includeAsas = options.includeAsas !== false;
  // LFL'in kaynağı artık ASAS'tan bağımsız seçilebilir. Belirtilmezse eski davranış
  // korunur (LFL, ASAS ile aynı kaynağı kullanır).
  const includeLfl = options.includeLfl === undefined ? includeAsas : options.includeLfl !== false;
  // ASAS bağlantısı, sipariş hedeflerinden VEYA LFL'den en az biri Database'den
  // besleniyorsa gereklidir.
  const needsAsasConnection = includeAsas || includeLfl;
  const selected = selectRefreshConnections(items, { includeAntrepo, includeAsas: needsAsasConnection });

  // 1) ASAS kapsamları. CP, Orders, Backlog ve LFL aynı kapsamdaysa tek sorgu; ayrı
  //    kapsamlardaysa her hedef kendi koşullarıyla ayrı sorgu alır. ASAS Kaynağı
  //    Excel seçiliyse bu bağlantı hiç sorgulanmaz; çağıran katman ASAS Excel'den
  //    okunan sipariş/LFL satırlarını presetAsasOrdersByTarget/presetLfl ile geçirir.
  // Antrepo artık ASAS sipariş kodlarına bağlı olmadığı için iki bağlantı
  // her zaman paralel başlar.
  // Yalnız gerçekten Database'den beslenen hedefler sorgulanır: ASAS Excel + LFL
  // Database seçiliyken CP/Orders/Backlog kapsamları boşuna çalıştırılmaz.
  const requestedTargets = Array.isArray(options.targets) && options.targets.length
    ? options.targets : ['cp', 'orders', 'backlog', 'lfl', 'priceanalysis'];
  const asasQueryTargets = requestedTargets.filter(target => (target === 'lfl' ? includeLfl : includeAsas));
  const queryCoordinator = options.queryCoordinator || createSourceQueryCoordinator();
  const queryOptions = { ...options, queryCoordinator };
  const asasPromise = needsAsasConnection && asasQueryTargets.length
    ? runRoleScopes(selected.asasList, 'asas', { ...queryOptions, targets: asasQueryTargets })
    : null;
  const antrepoPromise = includeAntrepo && selected.antrepoList.length
    ? runRoleScopes(selected.antrepoList, 'antrepo', queryOptions)
    : null;
  const asasResult = asasPromise ? await asasPromise : { byTarget: new Map(), warnings: [] };
  const asasByTarget = asasResult.byTarget;
  if (asasPromise && !asasByTarget.size) {
    const wanted = Array.isArray(options.targets) && options.targets.length ? ` (${options.targets.join(', ')})` : '';
    throw new ModelRefreshError(
      `${connectionLabel(selected.asas)} için${wanted} etkin bir kapsam yok; hangi sayfaları besleyeceği tanımlanmalı.`,
      'MODEL_REFRESH_NO_SCOPE', 400);
  }

  const connectionWarnings = [...asasResult.warnings];
  // Ayrıştırma aşamaları süre bütçesiyle olay döngüsüne döner (cooperative-steps.js).
  // `cooperativeParse` yalnız test/ölçüm içindir: { budgetMs, yieldControl }.
  const cooperative = options.cooperativeParse && typeof options.cooperativeParse === 'object' ? options.cooperativeParse : {};
  const yieldStage = typeof cooperative.yieldControl === 'function' ? cooperative.yieldControl : yieldToEventLoop;
  const asasOrdersByTarget = {};
  const fabricHeaderInfoByTarget = {};
  const merchHierarchyParts = [];
  if (includeAsas) {
    /* Aynı (bağlantı, kapsam) run'ı birden çok hedefi besliyorsa (runRoleScopes
       tek sorgu atar) sonuç bir kez ayrıştırılır ve hedefler aynı diziyi paylaşır.
       Hedef başına ayrı ayrıştırma bayt bayt aynı kopyalar üretiyordu: bellekte
       dört dizi, snapshot'ta (kimlik tabanlı takma adlardan kaçtığı için) dört
       kopya. Excel/Dashboard kaynakları zaten tek diziyi paylaşır. */
    const parsedByRun = new Map();
    for (const target of ['cp', 'orders', 'backlog', 'priceanalysis']) {
      const entry = asasByTarget.get(target);
      if (!entry) continue;
      let parsed = parsedByRun.get(entry.run);
      // 60 bin satırlık sonuçta senkron ayrıştırma ana iş parçacığını saniyelerce
      // kilitliyordu; işbirlikçi sürüm aynı çıktıyı süre bütçesiyle üretir.
      if (!parsed) { parsed = await parseASASRowsAsync(entry.run.rows, options.matchRule, cooperative); parsedByRun.set(entry.run, parsed); }
      if (!parsed || !Array.isArray(parsed.orders)) {
        throw new ModelRefreshError(
          `${connectionLabel(selected.asas)} · ${modelScopes.scopeLabel(entry.scope)} sonucunda “Sipariş Kod” alanı bulunamadı.`,
          'MODEL_REFRESH_ASAS_PARSE_FAILED', 422);
      }
      asasOrdersByTarget[target] = parsed.orders;
      fabricHeaderInfoByTarget[target] = parsed.fabricHeaderInfo || null;
      if (parsed.merchHierarchy) merchHierarchyParts.push(parsed.merchHierarchy);
    }
  } else {
    const preset = options.presetAsasOrdersByTarget || {};
    for (const target of ['cp', 'orders', 'backlog', 'priceanalysis']) {
      if (preset[target]) asasOrdersByTarget[target] = preset[target];
    }
  }

  // 2) LFL kendi kapsamından; kapsamı yoksa CP kapsamının satırlarından üretilir.
  //    ASAS Excel modunda LFL de aynı ASAS çalışma kitabından (presetLfl) gelir.
  const wantsLfl = !Array.isArray(options.targets) || !options.targets.length || options.targets.includes('lfl');
  let parsedLfl;
  if (!includeLfl) {
    const presetLfl = wantsLfl && options.presetLfl ? options.presetLfl : null;
    parsedLfl = presetLfl ? { rows: presetLfl.rows, meta: presetLfl.meta } : { rows: null, meta: null };
  } else {
    const lflEntry = wantsLfl ? (asasByTarget.get('lfl') || asasByTarget.get('cp') || asasByTarget.get('backlog')) : null;
    if (!lflEntry) parsedLfl = { rows: null, meta: null };
    else
    try { parsedLfl = await parseLFLRowsAsync(lflEntry.run.rows, connectionLabel(selected.asas), cooperative); }
    catch (err) {
      connectionWarnings.push(`LFL verisi model sonucundan üretilemedi; son başarılı LFL verisi korundu. / LFL could not be parsed from the model result; the last successful LFL data was preserved: ${err.message}`);
      parsedLfl = { rows: null, meta: null };
    }
  }
  // null means this refresh has no LFL replacement (for example CP-only).
  // Turning it into [] would erase the last successful LFL source on publish.
  if (Array.isArray(parsedLfl.rows)) {
    await yieldStage();
    parsedLfl = { ...parsedLfl, meta: withFabricDimensions(parsedLfl.meta, parsedLfl.rows) };
  }

  // 3) Antrepo (IAS) yalnız CP, Orders ve Backlog için çalışır. Sipariş kodu daraltması
  //    yoktur: her kapsam kendi koşullarının döndürdüğü tüm satırları getirir ve
  //    eşleştirme Sipariş Kod + Model/Ürün Ad + Renk Kod koşullarının tamamı
  //    birebir sağlandığında yapılır.
  const antrepoMapByTarget = {};
  const horizonWarningDetails = [];
  let antrepoRuns = [];
  let antrepoFallback = null;
  if (antrepoPromise) {
    let antrepoResult = null;
    try {
      antrepoResult = await antrepoPromise;
    } catch (error) {
      antrepoFallback = buildAntrepoStaleFallback(options, requestedTargets, error);
      if (!antrepoFallback) throw error;

      Object.assign(antrepoMapByTarget, antrepoFallback.byTarget);
      const staleRef = antrepoFallback.table && antrepoFallback.column
        ? `'${antrepoFallback.table}'[${antrepoFallback.column}]`
        : 'IAS calculated column';
      const previousAt = (() => {
        const parsed = Date.parse(antrepoFallback.previousLoadedAt);
        return Number.isFinite(parsed) ? new Date(parsed).toISOString() : antrepoFallback.previousLoadedAt;
      })();
      connectionWarnings.push(
        `IAS Database canlı sorgusu, ${staleRef} model sütunu yeniden hesaplanmayı/yenilenmeyi beklediği için tamamlanamadı. ` +
        `Yanlış veya eksik IAS verisi yazılmadı; ${previousAt} tarihli son başarılı IAS verisi korundu. ` +
        `ASAS ve diğer bağımsız kaynaklar güncellendi. IASv2 modeli yeniden işlendiğinde sonraki yenileme otomatik olarak canlı veriye döner.`);
    }

    if (antrepoResult) {
      connectionWarnings.push(...antrepoResult.warnings);
      const horizonGroups = new Map();
      const mapByRun = new Map(); // ASAS ile aynı gerekçe: paylaşılan IAS run'ı tek harita
      for (const [target, entry] of antrepoResult.byTarget) {
        const run = entry.run;
        let map = mapByRun.get(run);
        // Aşamalar arasında olay döngüsüne dönülür; her aşama kendi içinde kısa kalır.
        if (!map) {
          map = await parseAntrepoRowsAsync(run.rows, options.matchRule, cooperative);
          // Eşleştirme tablosu burada işbirlikçi kurulur; aşağıdaki aşamalar önbellekten okur.
          await warmAntrepoLookup(map, options.matchRule, cooperative);
          mapByRun.set(run, map);
        }
        await yieldStage();
        const outside = iasHorizonExcludedOrders(asasOrdersByTarget[target] || [], map, entry.scope && entry.scope.horizon, options.matchRule);
        if (outside && outside.excluded.length) {
          const key = JSON.stringify(outside.excluded.map(order => antrepoMatchKey(order.ocode, order.model, order.ccode)).sort());
          if (!horizonGroups.has(key)) horizonGroups.set(key, { targets: [], ...outside });
          horizonGroups.get(key).targets.push(target);
        }
        await yieldStage();
        connectionWarnings.push(...validateAntrepoIntegrity(target, map, asasOrdersByTarget[target] || [], options.matchRule));
        antrepoMapByTarget[target] = map && typeof map === 'object' ? map : {};
        antrepoRuns.push(run);
        await yieldStage();
        connectionWarnings.push(...await describeAntrepoMatch(target, map, asasOrdersByTarget[target] || [], run, options.matchRule, cooperative));
      }
      for (const group of horizonGroups.values()) {
        const label = group.targets.map(target => target.toUpperCase()).join(', ');
        const count = group.excluded.length;
        const fieldText = group.fields.join(', ');
        const message = `Antrepo (${label}): ${count} ASAS siparişi IAS ufkunun (Data Source and Filters) dışında kaldığı için IAS ile eşleşmedi ve "Üretimde" görünüyor. IAS ufkunu ASAS ufkuyla hizalayın. Değerlendirilen IAS ufuk alanları: ${fieldText}. / Antrepo (${label}): ${count} ASAS orders fell outside the IAS horizon (Data Source and Filters), found no IAS match and show as "In Production". Align the IAS horizon with the ASAS horizon. Evaluated IAS horizon fields: ${fieldText}.`;
        connectionWarnings.push(message);
        const limit = 5000;
        horizonWarningDetails.push({
          id: 'ias-horizon-excluded',
          message,
          title: 'IAS Ufku Dışında Kalan Siparişler / Orders Outside the IAS Horizon',
          source: 'ASAS ⇄ IAS',
          columns: [
            { key: 'orderCode', label: 'Sipariş Kod / Order Code' },
            { key: 'model', label: 'Model Adı / Model' },
            { key: 'colourCode', label: 'Renk Kod / Colour Code' },
            ...group.fields.map(field => ({ key: `field:${field}`, label: `${field} (ASAS)` })),
          ],
          rows: group.excluded.slice(0, limit).map(order => ({
            orderCode: order.ocode == null ? '' : String(order.ocode),
            model: order.model || '',
            colourCode: order.ccode || '',
            ...Object.fromEntries(group.fields.map(field => {
              const value = horizonFields.rowValue(order, field);
              return [`field:${field}`, value instanceof Date ? value.toISOString().slice(0, 10) : (value == null ? '' : String(value))];
            })),
          })),
          totalRows: count,
          truncated: count > limit,
        });
      }
      /* Kapatılan IAS beslemesi SESSİZ KALMAZ. Siparişler'den IAS bağlantısını
         kaldırmak desteklenen bir karardır (ASAS verisi gelmeye ve yenilenmeye
         devam eder), ama sayfa eksik sütunlarla açılacağı için bunun nedeni
         görünür olmalı — yoksa kullanıcı boş antrepo sütunlarını arıza sanar. */
      for (const target of requestedTargets) {
        if (!modelScopes.allowedTargets('antrepo').includes(target)) continue;
        if (antrepoResult.byTarget.has(target)) continue;
        const label = modelScopes.TARGET_LABELS[target] || target;
        connectionWarnings.push(
          `${label} sayfası antrepo verisi olmadan yenilendi: ${connectionLabel(selected.antrepo)} bağlantısı bu modül için kapalı. Sipariş satırları güncel, antrepo/sevkiyat sütunları boş.`);
      }
    }
  }

  const uniqueRuns = values => [...new Map((values || []).filter(Boolean).map(run => [
    run.queryFingerprint || `${run.item && run.item.id || ''}|${run.query || ''}`,
    run,
  ])).values()];
  const asasRuns = includeAsas ? uniqueRuns([...asasByTarget.values()].map(entry => entry.run)) : [];
  // Tek Antrepo scope'u CP/Orders/Backlog'u birlikte besleyebilir. Aynı run'ı üç
  // kez raporlamak süre/persistence satırlarını çoğaltıyordu; sorgu yalnız bir kez
  // çalıştığı için bağlantı listesi de tekil olmalıdır.
  antrepoRuns = uniqueRuns(antrepoRuns);
  const primary = asasOrdersByTarget.cp || asasOrdersByTarget.orders || asasOrdersByTarget.backlog || [];
  const warnings = [
    ...selected.warnings,
    ...connectionWarnings,
    ...asasRuns.flatMap(run => run.warnings || []),
    ...antrepoRuns.flatMap(run => run.warnings || []),
    ...(parsedLfl.meta && parsedLfl.meta.warnings || []),
    ...Object.values(fabricHeaderInfoByTarget).flatMap(info => info && Array.isArray(info.warnings) ? info.warnings : []),
  ];
  const warningDetails = [...new Map(
    [...Object.values(fabricHeaderInfoByTarget)
      .flatMap(info => info && Array.isArray(info.warningDetails) ? info.warningDetails : []), ...horizonWarningDetails]
      .map(detail => [`${String(detail && detail.id || '')}\u0000${String(detail && detail.message || '')}`, detail])
  ).values()];
  const scopeSummary = [...asasByTarget.entries()].map(([target, entry]) => ({
    connection: connectionLabel(entry.item), target, scope: modelScopes.scopeLabel(entry.scope), rowCount: entry.run.rows.length,
    // Ufuk rozeti bu alanları kullanır: sayfada hangi sınırla çalışıldığı görünsün.
    horizon: modelHorizon.describeHorizon(entry.scope.horizon),
    personalHorizon: Boolean(entry.scope._personalHorizon),
    // v20260929 — Bu sayfa ASAS bağlı grubunun (ortak filtre) üyesi mi? Rozet söyler.
    sharedFilter: modelScopes.linkedTargetsOf(entry.item).includes(target),
    orderCount: Array.isArray(asasOrdersByTarget[target]) ? asasOrdersByTarget[target].length : null,
  }));
  const appliedHorizons = Object.fromEntries([...asasByTarget.entries()].map(([target, entry]) => [target, entry.scope.horizon || {}]));

  const partialTargets = Array.isArray(options.targets) && options.targets.length ? options.targets.slice() : null;
  return {
    partialTargets,
    loadedAt: new Date().toISOString(),
    // Geriye dönük alanlar: CP kümesi birincil kabul edilir (Genel Bakış sipariş özeti, Koleksiyon ve
    // Ön Maliyet gibi hedefi ayrıca tanımlanmamış sayfalar bunu kullanır).
    asasOrders: primary,
    antrepoMap: antrepoMapByTarget.cp || antrepoMapByTarget.orders || antrepoMapByTarget.backlog || {},
    asasOrdersByTarget,
    antrepoMapByTarget,
    fabricHeaderInfo: fabricHeaderInfoByTarget.cp || fabricHeaderInfoByTarget.orders || fabricHeaderInfoByTarget.backlog || null,
    fabricHeaderInfoByTarget,
    merchHierarchy: merchHierarchy.combine(merchHierarchyParts),
    lflRows: parsedLfl.rows,
    lflMeta: parsedLfl.meta,
    lflLoadedAt: new Date().toISOString(),
    sources: {
      asas: includeAsas ? `Model: ${connectionLabel(selected.asas)}` : null,
      antrepo: includeAntrepo && selected.antrepo
        ? `Model: ${connectionLabel(selected.antrepo)}${antrepoFallback ? ' · son başarılı IAS verisi korundu' : ''}`
        : null,
      lfl: includeLfl ? `Model: ${connectionLabel(selected.asas)}` : null,
    },
    warnings,
    warningDetails,
    scopes: scopeSummary,
    appliedHorizons,
    mappingRepairs: [...asasRuns, ...antrepoRuns].filter(run => run && run.mappingRepaired).length,
    antrepoFallback,
    runs: [...asasRuns, ...antrepoRuns],
    queryMetrics: queryCoordinator.metrics(),
  };
}

/* Yenilemede onarılan eşleme ve tarama işaretlerini kalıcı bağlantılara geri
   yazar (kimlikle). Aynı bağlantının birden çok kapsamı varsa: sütunları kalıcı
   çıkaran (iasMilestonesDisabled) kapsam önceliklidir; tarama sürümü en büyüğü. */
function applyRunMappingRepairs(items, runs) {
  const byId = new Map((Array.isArray(items) ? items : []).filter(item => item && item.id).map(item => [String(item.id), item]));
  let changed = 0;
  for (const run of Array.isArray(runs) ? runs : []) {
    const source = run && run.mappingRepaired && run.item;
    const target = source && byId.get(String(source.id || ''));
    if (!target) continue;
    // Yeni tarama yalnız kendi eklediği sütunları geri alabilir. v6 sorgusu
    // başarısızsa v5 ile doğrulanmış tarih eşlemelerini silme.
    if (Array.isArray(source.iasMilestoneHeaders) && Number(source.mappingEnhancementScanVersion) > (Number(target.mappingEnhancementScanVersion) || 0)) {
      target.iasMilestoneHeaders = [];
    }
    if (source.mapping && typeof source.mapping === 'object') target.mapping = { ...source.mapping };
    target.mappingEnhancementScanVersion = Math.max(Number(target.mappingEnhancementScanVersion) || 0, Number(source.mappingEnhancementScanVersion) || 0);
    if (source.iasMilestonesDisabled === true || target.iasMilestonesDisabled === true) {
      target.iasMilestonesDisabled = true;
      for (const field of IAS_OPTIONAL_FIELDS) {
        if (Array.isArray(target.iasMilestoneHeaders) && target.iasMilestoneHeaders.includes(field.header)) delete target.mapping[field.header];
        if (Array.isArray(source.iasMilestoneHeaders) && source.iasMilestoneHeaders.includes(field.header)) delete target.mapping[field.header];
      }
      target.iasMilestoneHeaders = [];
    } else if (Array.isArray(source.iasMilestoneHeaders)) {
      target.iasMilestoneHeaders = [...new Set([...(target.iasMilestoneHeaders || []), ...source.iasMilestoneHeaders])];
    }
    changed += 1;
  }
  return changed;
}

module.exports = {
  applyRunMappingRepairs,
  ModelRefreshError,
  DEFAULT_REFRESH_TIMEOUT_MS,
  connectionLabel,
  selectRefreshConnections,
  runConnectionScopes,
  runRoleScopes,
  resolveRoleTargets,
  effectiveScopes,
  normalizedRole,
  normalizedConnectionMapping,
  fieldMappingRepairFromError,
  staleCalculatedColumnFromError,
  buildAntrepoStaleFallback,
  repairHorizonAgainstSchema,
  ensureConnectionMapping,
  alignHorizonWithMapping,
  buildConnectionQuery, resolveColumnTypes, isRelatedLookupError,
  antrepoProjectionMapping,
  antrepoGrainTable,
  normalizeAntrepoDatabaseRows,
  validateAntrepoIntegrity,
  queryConnectionRows, buildFabricQuery, enrichAsasRowsWithFabric, asasFabricMode,
  mapWithConcurrency,
  ORDER_CODE_PUSHDOWN_LIMIT,
  ORDER_CODE_PUSHDOWN_BUDGET,
  buildOrderCodeList,
  loadFromModelConnections,
};
