'use strict';

/* ===================================================================
   ÜRETİCİ E-POSTA GRUPLARI — ORTAK DEPO (v7.32)

   Kullanıcı talebi (birebir):
     "Prepaire e-mail alanındaki üretici e-posta verilerini ayrı bir ekranda
      takip etmek istiyorum. source Data ekranına e-mail groups adı altında bir
      buton ekle, üretici e-posta adreslerini gruplayarak organize edebileyim.
      Gruplamayı ülke olarak ve Dokuma / Örme / Triko / Denim gibi gruplarla
      yöneteceğim. Bu başlıkları dilediğim gibi ekle/çıkar şeklinde
      düzenleyeceğim. Bu alan kullanıcılar arasında görünür olsun, herkesin
      girdiği veri ortak alanda görünür durumda olsun."
     "birisi bir e posta kaydını düzenliyorken, diğer kullanıcılar için edit
      özelliğini o e posta kaydında kapat. o an kimin editledigi de diger
      kisiler tarafından görülsün. son güncelleme tarihi kayıt bazlı görünür
      olsun."

   TASARIM KARARLARI

   1) ORTAK ALAN. Veri kullanıcı çalışma alanında değil, paylaşılan sunucu
      dosyasında durur; herkes aynı kaydı görür. Yazma işlemleri dosya
      kirasıyla (withFileLeaseSync) ve revizyon kontrolüyle korunur: ağ
      klasöründe iki Buyer Log aynı anda yazarsa biri sessizce kaybolmaz.

   2) KİLİDİN SÜRESİ VARDIR. "Düzenleyen varken diğerlerine kapat" isteğinin
      en tehlikeli yanı budur: süresiz bir kilit, tarayıcısını kapatan
      kullanıcının kaydı HERKESE KALICI OLARAK kilitlemesi demektir. Kilit bu
      yüzden LOCK_TTL_MS sonunda kendiliğinden düşer ve düzenleme ekranı açık
      durdukça kalp atışıyla tazelenir. Süresi geçmiş kilit, kimse elle
      müdahale etmeden devralınabilir.

   3) YETKİ SUNUCUDA (§32). Kaydı yalnız kilidi TUTAN kullanıcı
      değiştirebilir. İstemcinin "ben kilitliyim" demesi yeterli değildir;
      her yazma isteğinde kilit sunucuda doğrulanır.

   4) BAŞLIK SİLMEK VERİ KAYBETTİRMEZ (§142). İçinde kayıt olan bir ülke ya da
      tür başlığı silinemez; kaç kayıt bağlı olduğu söylenir. Aksi hâlde
      kayıtlar sahipsiz kalır ve ekranda hiçbir grupta görünmezdi.
   =================================================================== */

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { SERVER_DATA_ROOT, atomicWriteJson } = require('../user-data');
const { withFileLeaseSync } = require('./shared-file-transaction');
const { readJsonWithValidatedBackup } = require('./safe-json-read');
const manufacturerCards = require('../../public/manufacturer-cards-engine.js');
const businessRules = require('../../public/business-rules.js');

const FILE = path.join(SERVER_DATA_ROOT, 'email-groups.json');
/* Delta motoruna taşınmış belge. Kimlik veri köküne göreli yol; db.js'teki
   ortak store koleksiyonuyla aynı uzayda durur. */
const DOCUMENT_ID = 'email-groups.json';
const { createDocumentApi } = require('./delta-store');
let documents = createDocumentApi(null);
function attachDeltaStore(store) { documents = createDocumentApi(store); return documents; }
const MAX_RECORDS = 20000;
const MAX_HEADINGS = 200;
/* Kilit ömrü. Düzenleme penceresi açıkken istemci ~20 saniyede bir tazeler;
   iki dakika, tarayıcı çökse bile kaydın makul sürede serbest kalması ile
   düzenleme sırasında kilidin elden gitmemesi arasındaki dengedir. */
const LOCK_TTL_MS = 120000;

function clean(value, max = 500) { return String(value == null ? '' : value).trim().slice(0, max); }
function cleanId(value) { return clean(value, 160).replace(/[^A-Za-z0-9_.:-]/g, '_'); }
function cleanObject(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
function now() { return new Date().toISOString(); }
function newId(prefix) { return `${prefix}-${crypto.randomUUID()}`; }
function turkishKey(value) { return clean(value, 300).toLocaleLowerCase('tr-TR'); }

function storeError(message, code, statusCode, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

/* İlk açılışta boş bir ekran yerine kullanıcının saydığı türler hazır gelir;
   hepsi silinebilir/yeniden adlandırılabilir. Ülke başlığı ÖNERİLMEZ: ülke
   listesi kuruluşa göre değişir, uydurma bir liste yazmak yanlış olurdu. */
const DEFAULT_TYPES = ['Dokuma', 'Örme', 'Triko', 'Denim'];

function defaultStore() {
  return {
    schemaVersion: 1,
    countries: [],
    types: DEFAULT_TYPES.map((name, index) => ({ id: `type-${turkishKey(name).replace(/[^a-z0-9]+/g, '')}`, name, order: index })),
    records: [],
    // Silinen kaydın kimliği → silinme zamanı. Senkron birleşimi (local-db
    // DOCUMENT_LIST_MERGE) başka cihazdaki eski kopyanın kaydı diriltmesini
    // bununla engeller.
    deletedRecords: {},
    migratedNonDtrNames: [],
    _revision: 0,
    _updatedAt: null,
  };
}
// Deletion identities are durable sync facts. Count pruning without proof that
// every peer has seen the deletion can resurrect records from delayed events.
function normalizeDeletedRecords(value) {
  const src = cleanObject(value);
  return Object.fromEntries(Object.entries(src)
    .map(([id, at]) => [cleanId(id), clean(at, 80)]).filter(([id, at]) => id && at)
    .sort((a, b) => String(b[1]).localeCompare(String(a[1]))));
}
function withoutDeleted(records, deletedRecords) {
  return records.filter(record => !(deletedRecords[record.id] && String(deletedRecords[record.id]) >= String(record.updatedAt || '')));
}

function normalizeHeading(value, index) {
  const src = cleanObject(value);
  const name = clean(src.name, 120);
  return name ? { id: cleanId(src.id) || newId('h'), name, order: Number.isFinite(Number(src.order)) ? Number(src.order) : index } : null;
}
function normalizeHeadings(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .slice(0, MAX_HEADINGS)
    .map(normalizeHeading)
    .filter(item => {
      if (!item) return false;
      const key = turkishKey(item.name);
      if (seen.has(key)) return false; // aynı ad iki kez eklenmesin
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'tr'))
    .map((item, index) => ({ ...item, order: index }));
}

/* Kilit yalnız SÜRESİ GEÇMEMİŞSE geçerlidir. */
function activeLock(lock, at = Date.now()) {
  const src = cleanObject(lock);
  const userId = cleanId(src.userId);
  const stamp = Date.parse(src.at || '');
  if (!userId || !Number.isFinite(stamp)) return null;
  if (at - stamp > LOCK_TTL_MS) return null;
  return { userId, userName: clean(src.userName, 240), at: new Date(stamp).toISOString() };
}

/* v7.0.229 — ÜRETİCİ KARTI. Kayıt artık ASAS üreticisinin kartıdır:
   `manufacturer` ASAS'taki TAM addır; eski/alternatif yazımlar `aliases`
   içinde tutulur ki otomasyon ve kurallar eski adla gelen siparişi de aynı
   karta bağlasın. `origin` kaydın ASAS'tan mı (öncelikli) yoksa elle mi
   açıldığını söyler. */
const MAX_ALIASES = 30;
function normalizeAliases(value, manufacturer) {
  const list = Array.isArray(value) ? value : String(value == null ? '' : value).split(/[;\n]+/);
  const own = manufacturerCards.nameKey(manufacturer), seen = new Set(own ? [own] : []);
  const out = [];
  for (const item of list) {
    const name = clean(item, 240), key = manufacturerCards.nameKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= MAX_ALIASES) break;
  }
  return out;
}
/* Üretim alanı listesi. Bir üretici birden çok alanda üretebilir (Dokuma +
   Denim); typeId geriye uyumluluk için listenin ilk (en büyük hacimli)
   elemanıdır. typeId listede olmayan bir değere ayarlanırsa bu açık tek
   seçimdir ve listenin yerini alır. */
const MAX_TYPE_IDS = 20;
// İstemci database kökenini iddia edemez: bu alanları yalnız classifyRecords yazar.
const DATABASE_CLASSIFICATION_ONLY = Object.freeze({ typeIds: [], classifiedAt: '' });
function normalizeTypeIds(list, primary) {
  const ids = [...new Set((Array.isArray(list) ? list : []).map(cleanId).filter(Boolean))].slice(0, MAX_TYPE_IDS);
  const first = cleanId(primary);
  if (!first) return ids;
  return ids.includes(first) ? [first, ...ids.filter(id => id !== first)] : [first];
}
function normalizeRecord(value) {
  const src = cleanObject(value);
  const typeIds = normalizeTypeIds(src.typeIds, src.typeId);
  const createdAt = clean(src.createdAt, 80) || now();
  const manufacturer = clean(src.manufacturer, 240);
  return {
    id: cleanId(src.id) || newId('em'),
    manufacturer,
    dtrStatus: src.dtrStatus === 'NON-DTR' ? 'NON-DTR' : 'DTR',
    dtrStatusAssigned: src.dtrStatusAssigned === true || (src.dtrStatusAssigned == null && Object.hasOwn(src, 'dtrStatus')),
    aliases: normalizeAliases(src.aliases, manufacturer),
    origin: ['asas', 'manual'].includes(clean(src.origin, 20)) ? clean(src.origin, 20) : '',
    email: clean(src.email, 2000),
    contact: clean(src.contact, 240),
    phone: clean(src.phone, 80),
    note: clean(src.note, 2000),
    countryId: cleanId(src.countryId),
    typeId: typeIds[0] || '',
    typeIds,
    // Ülke ve üretim alanı siparişlerden otomatik yazıldıysa zamanı; boşsa elle.
    classifiedAt: clean(src.classifiedAt, 80),
    createdAt,
    createdBy: cleanId(src.createdBy),
    createdByName: clean(src.createdByName, 240),
    updatedAt: clean(src.updatedAt, 80) || createdAt,
    updatedBy: cleanId(src.updatedBy),
    updatedByName: clean(src.updatedByName, 240),
    lock: activeLock(src.lock),
  };
}

function normalizeStore(raw) {
  const base = defaultStore();
  return {
    ...base,
    ...cleanObject(raw),
    schemaVersion: 1,
    migratedNonDtrNames: businessRules.normalizeManufacturerList(raw && raw.migratedNonDtrNames),
    countries: normalizeHeadings(raw && raw.countries),
    types: normalizeHeadings(raw && raw.types),
    deletedRecords: normalizeDeletedRecords(raw && raw.deletedRecords),
    records: withoutDeleted((Array.isArray(raw && raw.records) ? raw.records : []).slice(0, MAX_RECORDS).map(normalizeRecord), normalizeDeletedRecords(raw && raw.deletedRecords)),
    _revision: Math.max(0, Number(raw && raw._revision) || 0),
  };
}

function loadStore() {
  // Delta yetkili fazda kayıt motordan gelir; aynı normalizasyondan geçtiği
  // için biçim iki kaynakta da birebir aynıdır. Delta bilmiyorsa eski dosyaya
  // düşülür — geçiş sırasında veri görünmez olamaz.
  const fromDelta = documents.read(DOCUMENT_ID);
  if (fromDelta) return normalizeStore(fromDelta);
  return readJsonWithValidatedBackup(FILE, {
    fallback: () => defaultStore(),
    normalize: normalizeStore,
    restore: value => atomicWriteJson(FILE, value),
  });
}

/* Yazma. Revizyon beklenenden farklıysa başka biri araya girmiştir; üzerine
   yazmak yerine 409 döner (sessiz üzerine yazma yok). expectedRevision null
   ise denetim atlanır — bunu yalnız kilit tazeleme gibi çekişmesiz işlemler
   kullanır. */
function saveStore(next, expectedRevision, options={}) {
  const write=() => {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const current = loadStore();options.assertAuthority?.();
    if (expectedRevision != null) {
      const expected = Math.max(0, Number(expectedRevision) || 0);
      if (current._revision !== expected) {
        throw storeError('E-posta grupları başka bir kullanıcı tarafından değiştirildi. Ekranı yenileyip tekrar deneyin.',
          'REVISION_CONFLICT', 409, { expectedRevision: expected, currentRevision: current._revision });
      }
    }
    // Kayıt ekleme gibi güvenli append işlemleri güncel store lease altında
    // kurar; iki kullanıcı farklı üretici eklediğinde ikinci eski snapshot
    // birincinin kaydını ezmez.
    const resolved = typeof next === 'function' ? next(current) : next;
    const saved = {
      schemaVersion: 1,
      migratedNonDtrNames: businessRules.normalizeManufacturerList(resolved.migratedNonDtrNames || current.migratedNonDtrNames),
      countries: normalizeHeadings(resolved.countries),
      types: normalizeHeadings(resolved.types),
      records: (Array.isArray(resolved.records) ? resolved.records : []).slice(0, MAX_RECORDS).map(normalizeRecord),
      deletedRecords: normalizeDeletedRecords(resolved.deletedRecords !== undefined ? resolved.deletedRecords : current.deletedRecords),
      _revision: current._revision + 1,
      _updatedAt: now(),
    };
    options.assertAuthority?.();if (documents.writesLegacy) {
      if(options.legacyWrites)options.legacyWrites.push(()=>atomicWriteJson(FILE,saved));else atomicWriteJson(FILE,saved);
    }
    const mirrored=documents.mirror(DOCUMENT_ID,saved,{guardSource:!!options.mirrorResults,assertAuthority:options.assertAuthority,guardCollection:options.guardCollection===true,guardDocumentIds:options.guardDocumentIds||[],guardCollections:options.guardCollections||[]});options.mirrorResults?.push(mirrored);
    return saved;
  };
  return options[require('./guarded-document-mutation').HELD_DOCUMENT_LEASE]?write():withFileLeaseSync(FILE,write);
}
function mutateSharedResource(work){return require('./guarded-document-mutation').guardedDocumentMutation(documents,FILE,work);}

/* ---------------- okuma ---------------- */

function publicStore(store = loadStore()) {
  return {
    countries: store.countries,
    types: store.types,
    records: store.records,
    revision: store._revision,
    updatedAt: store._updatedAt,
    lockTtlMs: LOCK_TTL_MS,
  };
}

/* ---------------- kilit ---------------- */

function recordIndex(store, id) {
  const key = cleanId(id);
  const index = store.records.findIndex(item => item.id === key);
  if (index < 0) throw storeError('E-posta kaydı bulunamadı.', 'EMAIL_RECORD_NOT_FOUND', 404);
  return index;
}

/* Kilidi almaya çalışır. Başkası tutuyorsa KİMİN tuttuğu bildirilir; kullanıcı
   "neden düzenleyemiyorum" sorusunu ekranda görür. */
function acquireLock(id, actor, options={}) {
  const store = loadStore();
  const index = recordIndex(store, id);
  const record = store.records[index];
  const held = activeLock(record.lock);
  const me = cleanId(actor && actor.id);
  if (held && held.userId !== me) {
    throw storeError(`Bu kaydı şu anda ${held.userName || held.userId} düzenliyor.`, 'EMAIL_RECORD_LOCKED', 409, { lock: held });
  }
  const records = store.records.slice();
  records[index] = { ...record, lock: { userId: me, userName: clean(actor && actor.name, 240), at: now() } };
  const saved = saveStore({ ...store, records }, options.expectedRevision??store._revision,options);
  return { record: saved.records[index], revision: saved._revision };
}

function releaseLock(id, actor, options={}) {
  const store = loadStore();
  const index = recordIndex(store, id);
  const record = store.records[index];
  const held = activeLock(record.lock);
  const me = cleanId(actor && actor.id);
  // Kendi kilidini bırakabilir; süresi geçmiş kilit zaten yok sayılır.
  if (held && held.userId !== me) {
    throw storeError(`Bu kaydın kilidi ${held.userName || held.userId} kullanıcısında.`, 'EMAIL_RECORD_LOCKED', 409, { lock: held });
  }
  const records = store.records.slice();
  records[index] = { ...record, lock: null };
  const saved = saveStore({ ...store, records }, store._revision,options);
  return { record: saved.records[index], revision: saved._revision };
}

/* Yazmadan önce kilit doğrulaması — YETKİ SUNUCUDA (§32). */
function assertHoldsLock(record, actor) {
  const held = activeLock(record.lock);
  const me = cleanId(actor && actor.id);
  if (!held) throw storeError('Bu kaydın düzenleme kilidi sizde değil. Kaydı düzenlemek için yeniden açın.', 'EMAIL_RECORD_LOCK_REQUIRED', 409);
  if (held.userId !== me) throw storeError(`Bu kaydı şu anda ${held.userName || held.userId} düzenliyor.`, 'EMAIL_RECORD_LOCKED', 409, { lock: held });
}

/* ---------------- kayıtlar ---------------- */

function validateDtrStatus(input) {
  if (Object.hasOwn(cleanObject(input), 'dtrStatus') && !['DTR', 'NON-DTR'].includes(input.dtrStatus)) {
    throw storeError('Geçersiz DTR durumu / Invalid DTR status.', 'VALIDATION_ERROR', 400);
  }
}

function createRecord(input, actor, expectedRevision, options={}) {
  validateDtrStatus(input);
  const stamp = now();
  const record = normalizeRecord({
    ...cleanObject(input),
    // Elle tanımlanan üreticide ülke / alan (countryId, typeId) elle girilebilir.
    ...DATABASE_CLASSIFICATION_ONLY,
    id: '',
    dtrStatusAssigned: Object.hasOwn(cleanObject(input), 'dtrStatus'),
    createdAt: stamp, createdBy: actor && actor.id, createdByName: actor && actor.name,
    updatedAt: stamp, updatedBy: actor && actor.id, updatedByName: actor && actor.name,
    lock: null,
  });
  if (!record.manufacturer && !record.email) {
    throw storeError('Üretici adı veya e-posta adresi zorunludur.', 'VALIDATION_ERROR', 400);
  }
  // Yeni ID her çağrıda benzersizdir; bu nedenle stale genel revizyon, farklı
  // bir yeni kaydı reddetmek yerine güncel listeye güvenle eklenebilir. Mevcut
  // kayıt düzenlemeleri hâlâ expectedRevision + record lock ile korunur.
  const saved = saveStore(current => {
    if (current.records.length >= MAX_RECORDS) throw storeError('E-posta kaydı sınırına ulaşıldı.', 'EMAIL_RECORD_LIMIT', 409);
    return { ...current, records: [...current.records, record] };
  }, options.expectedRevision??null,options);
  return { record: saved.records.find(item => item.id === record.id), revision: saved._revision };
}

function updateRecord(id, patch, actor, expectedRevision, options={}) {
  validateDtrStatus(patch);
  const store = loadStore();
  const index = recordIndex(store, id);
  const record = store.records[index];
  assertHoldsLock(record, actor);
  const src = cleanObject(patch);
  // Ülke / üretim alanı yalnız database'in tanımadığı (classifiedAt boş, elle
  // tanımlanmış) üreticide elle değişir; database'in tanıdığında yok sayılır.
  const manualClassification = !record.classifiedAt;
  const manualType = manualClassification && Object.hasOwn(src, 'typeId') && cleanId(src.typeId) !== record.typeId;
  const next = normalizeRecord({
    ...record,
    ...(manualType ? { typeIds: [] } : {}),
    // Yalnız gönderilen alanlar değişir; kimlik ve oluşturma bilgisi korunur.
    ...Object.fromEntries(['manufacturer', 'aliases', 'origin', 'dtrStatus', 'email', 'contact', 'phone', 'note', ...(manualClassification ? ['countryId', 'typeId'] : [])]
      .filter(field => Object.prototype.hasOwnProperty.call(src, field))
      .map(field => [field, src[field]])),
    dtrStatusAssigned: Object.hasOwn(src, 'dtrStatus') ? true : record.dtrStatusAssigned,
    id: record.id,
    createdAt: record.createdAt, createdBy: record.createdBy, createdByName: record.createdByName,
    updatedAt: now(), updatedBy: actor && actor.id, updatedByName: actor && actor.name,
    // Kaydettikten sonra kilit bırakılır: kayıt başkalarına açılır.
    lock: null,
  });
  const records = store.records.slice();
  records[index] = next;
  const saved = saveStore({ ...store, records }, expectedRevision,options);
  return { record: saved.records[index], revision: saved._revision };
}

function deleteRecord(id, actor, expectedRevision, options={}) {
  const store = loadStore();
  const index = recordIndex(store, id);
  assertHoldsLock(store.records[index], actor);
  const records = store.records.filter((_, position) => position !== index);
  const deletedRecords = { ...(store.deletedRecords || {}), [store.records[index].id]: now() };
  const saved = saveStore({ ...store, records, deletedRecords }, expectedRevision,options);
  return { deleted: true, revision: saved._revision };
}

/* ---------------- başlıklar ---------------- */

function headingField(kind) {
  if (kind === 'country') return { list: 'countries', ref: 'countryId', label: 'Ülke' };
  if (kind === 'type') return { list: 'types', ref: 'typeId', label: 'Grup' };
  throw storeError('Geçersiz başlık türü.', 'VALIDATION_ERROR', 400);
}

function planHeadings(kind, list, store = loadStore()) {
  const field = headingField(kind);
  const next = normalizeHeadings(list);
  /* SİLİNEN BAŞLIKTA KAYIT VARSA İŞLEM DURUR. Kayıtları sahipsiz bırakmak,
     onları ekranda hiçbir grupta göstermemek demekti (§142). */
  const keep = new Set(next.map(item => item.id));
  const orphaned = new Map();
  for (const record of store.records) {
    const refs = field.ref === 'typeId' ? normalizeTypeIds(record.typeIds, record.typeId) : [record[field.ref]];
    for (const ref of refs) {
      if (!ref || keep.has(ref)) continue;
      orphaned.set(ref, (orphaned.get(ref) || 0) + 1);
    }
  }
  if (orphaned.size) {
    const names = [...orphaned.entries()].map(([id, count]) => {
      const heading = store[field.list].find(item => item.id === id);
      return `${heading ? heading.name : id} (${count} kayıt)`;
    });
    throw storeError(`Silinmek istenen ${field.label.toLocaleLowerCase('tr-TR')} başlıklarında kayıt var: ${names.join(', ')}. Önce kayıtları başka bir başlığa taşıyın.`,
      'EMAIL_HEADING_IN_USE', 409, { inUse: [...orphaned.keys()] });
  }
  return {field,next};
}
function replaceHeadings(kind, list, expectedRevision, options={}) {
  const store=loadStore(),{field,next}=planHeadings(kind,list,store);
  const saved = saveStore({ ...store, [field.list]: next }, expectedRevision,options);
  return { [field.list]: saved[field.list], revision: saved._revision };
}

/* ---------------- Prepare E-Mail kayıtlarının taşınması (v7.35) ----------

   Kullanıcı talebi (birebir): "Manufacturer Email Groups alanına, Prepare
   E-Mail alanındaki kayıtları taşı."

   Prepare E-Mail'in üretici listesi KULLANICININ KENDİ tarayıcı çalışma
   alanındadır; sunucu onu okuyamaz. Bu yüzden aday listesini istemci gönderir,
   birleştirmeyi sunucu yapar. Birleştirme tek bir yazma işleminde olur:
   20 kayıt 20 ayrı istek olsaydı, ortadaki bir hata yarım taşınmış bir liste
   bırakırdı.

   ÜZERİNE YAZILMAZ (§142/§152). Kurallar:
     · Ortak alanda o üretici yoksa → yeni kayıt eklenir.
     · Varsa ve adresi BOŞSA, adayda adres varsa → yalnız boş alan doldurulur.
       Bu bir kazançtır, kayıp değil.
     · Varsa ve adresi FARKLIYSA → HİÇBİR ŞEY yapılmaz; çakışma adıyla
       bildirilir. Hangi adresin doğru olduğuna program karar veremez.
     · Kaydı o an başkası düzenliyorsa → dokunulmaz, atlananlar bildirilir.
   Hiçbir kayıt silinmez; taşıma yalnız ekler ve boş alan doldurur. */
/* Üretici adı eşleştirme anahtarı. turkishKey tek başına YETMEZ: Türkçe
   küçültmede "ELSIWA" → "elsıwa" olur, kullanıcının yazdığı "elsiwa" ile
   eşleşmez ve aynı üretici ikinci kez kaydedilirdi. Noktalı/noktasız i tek
   harfe indirgenir ve aradaki fazla boşluklar toplanır. */
function mailKey(value) { return clean(value, 320).toLowerCase(); }
function matchKey(value) {
  return turkishKey(value).replace(/[ıi]/g, 'i').replace(/\s+/g, ' ').trim();
}

function planImportRecords(list, actor, store = loadStore(), options = {}) {
  const byName = new Map();
  for (const record of store.records) {
    const key = matchKey(record.manufacturer);
    if (key && !byName.has(key)) byName.set(key, record);
  }
  const stamp = options.stamp || now();
  const added = [], filled = [], conflicts = [], locked = [], unchanged = [];
  const seenInBatch = new Set();
  const records = store.records.slice();
  const positions = new Map();records.forEach((record,index)=>{if(!positions.has(record.id))positions.set(record.id,index);});
  const indexOfId = id => positions.get(id) ?? -1;
  const candidates = Array.isArray(list) ? list.slice(0, MAX_RECORDS) : [];
  const stats = { inputCount:Array.isArray(list)?list.length:0, ignored:0, duplicates:0, unprocessed:Math.max(0,(Array.isArray(list)?list.length:0)-candidates.length) };
  const affectedIds = [];

  for (const [position,value] of candidates.entries()) {
    const src = cleanObject(value);
    const manufacturer = clean(src.manufacturer, 240);
    const email = clean(src.email, 2000);
    if (!manufacturer && !email) { stats.ignored++; continue; }
    const key = matchKey(manufacturer) || matchKey(email);
    // Aynı üretici aday listesinde iki kez geçebilir (eski eşleme + liste).
    if (seenInBatch.has(key)) { stats.duplicates++; continue; }
    seenInBatch.add(key);

    const existing = byName.get(key);
    if (!existing) {
      if (records.length >= MAX_RECORDS) { stats.unprocessed+=candidates.length-position; break; }
      const record = normalizeRecord({
        manufacturer, email, contact: clean(src.contact, 240), phone: clean(src.phone, 80),
        note: clean(src.note, 2000),
        id: options.newRecordId ? options.newRecordId(position) : '', createdAt: stamp, createdBy: actor && actor.id, createdByName: actor && actor.name,
        updatedAt: stamp, updatedBy: actor && actor.id, updatedByName: actor && actor.name, lock: null,
      });
      records.push(record);
      affectedIds.push(record.id);
      byName.set(key, record);
      added.push(record.manufacturer || record.email);
      continue;
    }
    // E-posta adresi Türkçe kurala göre küçültülmez: "INFO@" → "ınfo@" olur
    // ve aynı adres farklı sanılırdı. Adresler ASCII küçük harfle karşılaştırılır.
    if (!email || mailKey(existing.email) === mailKey(email)) { unchanged.push(existing.manufacturer); continue; }
    if (existing.email) { conflicts.push({ manufacturer: existing.manufacturer, current: existing.email, incoming: email }); continue; }
    if (activeLock(existing.lock) && activeLock(existing.lock).userId !== cleanId(actor && actor.id)) {
      locked.push(existing.manufacturer); continue;
    }
    const index = indexOfId(existing.id);
    if (index < 0) continue;
    const next = { ...existing, email, updatedAt: stamp, updatedBy: cleanId(actor && actor.id), updatedByName: clean(actor && actor.name, 240) };
    records[index] = next;
    affectedIds.push(next.id);
    byName.set(key, next);
    filled.push(next.manufacturer);
  }

  const summary = { added, filled, conflicts, locked, unchanged };
  return { store, records, summary, stats, affectedIds };
}

function commitImportRecords(plan, expectedRevision, options = {}) {
  const {store,records,summary} = plan;options.assertAuthority?.();
  // Değişiklik yoksa yazma yapılmaz: gereksiz revizyon artışı diğer
  // kullanıcıların ekranını boş yere tazelerdi.
  if (!summary.added.length && !summary.filled.length) return { summary, revision: store._revision };
  const saved = saveStore({ ...store, records }, expectedRevision, options);
  return { summary, revision: saved._revision };
}

function importRecords(list, actor, expectedRevision, options = {}) {
  return commitImportRecords(planImportRecords(list,actor),expectedRevision,options);
}

function restoreImportRecords(receipt, actor, options = {}) {
  const entries = new Map((receipt.entries||[]).map(entry=>[entry.id,entry]));
  if(!entries.size||entries.size!==receipt.entries.length)throw storeError('Import inverse receipt is invalid.','OFFICE_ROLLBACK_INVALID',409);
  return saveStore(current=>{
    for(const record of current.records)if(entries.has(record.id)){const held=activeLock(record.lock);if(held&&held.userId!==cleanId(actor&&actor.id))throw storeError('Record locked.','EMAIL_RECORD_LOCKED',409,{lock:held});}
    const records=current.records.filter(record=>!entries.has(record.id)||entries.get(record.id).before).map(record=>{const entry=entries.get(record.id);return entry?.before?{...entry.before,lock:activeLock(record.lock)}:record;});
    const restoredIds=new Set(records.map(record=>record.id));
    if([...entries.values()].some(entry=>entry.before&&!restoredIds.has(entry.id)))throw storeError('Import inverse record is missing.','OFFICE_ROLLBACK_INVALID',409);
    const deletedRecords={...(current.deletedRecords||{})},stamp=now();
    for(const entry of entries.values())if(!entry.before)deletedRecords[entry.id]=stamp;
    // An inverse may remove only headings introduced by its own effect. Legacy
    // orphan references already present before that effect must survive intact;
    // validate every reference to an actual current heading through the same
    // native removal guard, without turning unrelated legacy data into a change.
    const currentHeadingIds = new Set(current.countries.map(heading=>heading.id));
    const countries = receipt.countries ? planHeadings('country', receipt.countries, {...current,records:records.filter(record=>currentHeadingIds.has(record.countryId))}).next : current.countries;
    return {...current,records,deletedRecords,countries};
  },receipt.expectedRevision,options);
}

/* ---------------- ASAS üreticileriyle eşleme (v7.0.229) ----------------

   Kullanıcı talebi: "Buyer Log'a ASAS'ta olmayan bir üretici de eklenebilir
   ancak öncelik ASAS'ta olanlardan yana olmalı. Yoksa formüller ve kurallar
   çalışmaz. Üreticilerin isimleri tam ve doğru yazılmalı."

   createFromAsas: kartı olmayan ASAS üreticileri için TAM ASAS adıyla kart
   açar. Aynı ad (ya da alternatif adı) zaten bir kartta varsa dokunulmaz.
   Ülke başlığı ASAS ülkesinden bulunur; yoksa açılır.
   linkRecord: ASAS'ta karşılığı olmayan kartı seçilen ASAS adına bağlar; eski
   ad alternatif ad olarak korunur (veri kaybı yok, §142). */
// Shared native planners: preview and confirmed effects use the same matching,
// headings, capacity and lock decisions as the existing manufacturer UI.
/* Siparişten gelen ülke / üretim alanı adını başlığa çevirir. Aynı ad (ya da
   aynı üretim alanının başka yazımı: Knit = Örme) mevcut başlığa bağlanır;
   yoksa başlık açılır. Başlık sınırı doluysa boş döner (sayılır). */
function headingResolver(list, keyOf, makeId, onCreate) {
  const items = list.slice(), byKey = new Map();
  for (const item of items) { const key = keyOf(item.name); if (key && !byKey.has(key)) byKey.set(key, item); }
  return {
    items,
    resolve(name, idHint) {
      const label = clean(name, 120), key = keyOf(label);
      if (!key) return '';
      let heading = byKey.get(key);
      if (!heading && items.length < MAX_HEADINGS) {
        heading = { id: makeId(idHint), name: label, order: items.length };
        items.push(heading); byKey.set(key, heading); onCreate();
      }
      return heading ? heading.id : '';
    },
  };
}
function classificationResolvers(current, stats, options = {}) {
  return {
    countries: headingResolver(current.countries, manufacturerCards.nameKey, hint => (options.newHeadingId ? options.newHeadingId(hint) : newId('h')), () => { stats.countriesCreated++; }),
    types: headingResolver(current.types, manufacturerCards.productionAreaKey, hint => (options.newTypeHeadingId ? options.newTypeHeadingId(hint) : newId('h')), () => { stats.typesCreated++; }),
  };
}
function resolvedAreaIds(resolver, names, idHint) {
  const out = [];
  (Array.isArray(names) ? names : []).slice(0, MAX_TYPE_IDS).forEach((name, index) => {
    const id = resolver.resolve(manufacturerCards.productionArea(name), `${idHint}:${index}`);
    if (id && !out.includes(id)) out.push(id);
  });
  return out;
}

function planCreateFromAsas(list, actor, current = loadStore(), options = {}) {
  const stamp = options.stamp || now(), summary = { added: [], unchanged: [] };
  const records = current.records.slice(), affectedIds = [];
  const taken = manufacturerCards.buildDirectoryIndex(records);
  const candidates = Array.isArray(list) ? list.slice(0, MAX_RECORDS) : [];
  const stats = { inputCount: Array.isArray(list) ? list.length : 0, ignored: 0, unprocessed: Math.max(0, (list?.length || 0) - MAX_RECORDS), countriesCreated: 0, typesCreated: 0, missingCountry: 0 };
  const resolve = classificationResolvers(current, stats, options);
  for (let position = 0; position < candidates.length; position++) {
    const src = cleanObject(candidates[position]), manufacturer = clean(src.manufacturer, 240), key = manufacturerCards.nameKey(manufacturer);
    if (!key) { stats.ignored++; continue; }
    if (taken.has(key)) { summary.unchanged.push(manufacturer); continue; }
    if (records.length >= MAX_RECORDS) { stats.unprocessed += candidates.length-position; break; }
    const countryName = clean(src.countryName, 120);
    const countryId = resolve.countries.resolve(countryName, position);
    if (manufacturerCards.nameKey(countryName) && !countryId) stats.missingCountry++;
    const typeIds = resolvedAreaIds(resolve.types, src.areaNames, position);
    const record = normalizeRecord({ manufacturer, origin: 'asas', email: '', countryId, typeIds, typeId: typeIds.length ? '' : cleanId(src.typeId),
      classifiedAt: countryId || typeIds.length ? stamp : '',
      id: options.newRecordId ? options.newRecordId(position) : '', createdAt: stamp, createdBy: actor && actor.id, createdByName: actor && actor.name,
      updatedAt: stamp, updatedBy: actor && actor.id, updatedByName: actor && actor.name, lock: null });
    records.push(record); taken.set(key, record); summary.added.push(manufacturer); affectedIds.push(record.id);
  }
  return { store: current, records, countries: resolve.countries.items, types: resolve.types.items, summary, stats, affectedIds };
}
function commitCreateFromAsas(plan, expectedRevision, options = {}) {
  options.assertAuthority?.();
  if (options.skipNoop && !plan.affectedIds.length) return { summary: plan.summary, revision: plan.store._revision };
  const saved = saveStore({ ...plan.store, countries: plan.countries, types: plan.types, records: plan.records }, expectedRevision, options);
  return { summary: plan.summary, revision: saved._revision };
}
function createFromAsas(list, actor, expectedRevision = null, options = {}) {
  let plan;
  const saved = saveStore(current => { plan = planCreateFromAsas(list, actor, current); return { ...current, records: plan.records, countries: plan.countries, types: plan.types }; }, expectedRevision, options);
  return { summary: plan.summary, revision: saved._revision };
}

/* ---------------- Ülke / üretim alanı otomatik sınıflandırması ----------

   Kullanıcı talebi (özet): "Üretici kartlarında ülke ve üretim alanını
   (örme, dokuma, denim…) Buyer Log siparişlerden kendisi doldursun.
   Üretici kartlarını Yenile butonu bu özelliklerin hepsini revize etsin."
   "Mevcut bütün üretici kartlarını sıfırlasın. Manuel girişleri de silsin.
   Hepsini database ile kontrol ederek eşlesin. Manuel yazılmış bir şey
   kalmasın."

   "Sisteme manuel tanımlanmış bir üretici varsa bunu silmesin."

   Adaylar istemcinin yüklü Orders verisinden hesaplanır (aynı motor:
   manufacturer-cards-engine.js); yazma kararını sunucu verir:
     · Listede gelen (siparişte görünen = database'in tanıdığı) kart database
       değerini alır; eski elle girilmiş değerin üzerine yazılır, database
       boşsa alan boşalır. Kart classifiedAt ile işaretlenir; artık elle
       değişmez.
     · Listede olmayan karta DOKUNULMAZ: ya elle tanımlanmış (database'de yok)
       bir üreticidir ya da Yenile'yi yapanın Orders kapsamı (Horizon) dışında
       kalmıştır. İkisinde de silmek veri kaybıdır.
     · Kaydı o an biri düzenliyorsa dokunulmaz, atlananlar bildirilir.
     · Hiçbir kartın kullanmadığı ülke / alan başlığı kalmaz (elle açılmış
       başlıklar dahil); değişiklik yoksa revizyon artmaz. */
function planClassifyRecords(list, actor, current = loadStore(), options = {}) {
  const stamp = options.stamp || now(), summary = { updated: [], unchanged: 0, locked: [], missing: 0 };
  const stats = { countriesCreated: 0, typesCreated: 0 };
  const resolve = classificationResolvers(current, stats, options);
  const records = current.records.slice(), positions = new Map(records.map((record, index) => [record.id, index]));
  const targets = new Map(), affectedIds = [];
  (Array.isArray(list) ? list.slice(0, MAX_RECORDS) : []).forEach((item, position) => {
    const src = cleanObject(item), id = cleanId(src.id);
    if (!positions.has(id)) { summary.missing++; return; }
    targets.set(id, { countryId: resolve.countries.resolve(src.countryName, position), typeIds: resolvedAreaIds(resolve.types, src.areaNames, position), classifiedAt: stamp });
  });
  records.forEach((record, index) => {
    const target = targets.get(record.id);
    if (!target) return;
    const storedTypes = normalizeTypeIds(record.typeIds, record.typeId);
    const same = target.countryId === record.countryId && JSON.stringify(target.typeIds) === JSON.stringify(storedTypes) && Boolean(target.classifiedAt) === Boolean(record.classifiedAt);
    if (same) { summary.unchanged++; return; }
    if (activeLock(record.lock)) { summary.locked.push(record.manufacturer); return; }
    records[index] = normalizeRecord({ ...record, countryId: target.countryId, typeIds: target.typeIds, typeId: '', classifiedAt: target.classifiedAt,
      updatedAt: stamp, updatedBy: actor && actor.id, updatedByName: actor && actor.name });
    summary.updated.push(record.manufacturer);
    affectedIds.push(record.id);
  });
  const used = new Set(records.flatMap(record => [record.countryId, ...normalizeTypeIds(record.typeIds, record.typeId)]));
  const countries = resolve.countries.items.filter(item => used.has(item.id));
  const types = resolve.types.items.filter(item => used.has(item.id));
  const headingsChanged = countries.length !== current.countries.length || types.length !== current.types.length;
  return { store: current, records, countries, types, summary, stats, affectedIds, changed: affectedIds.length > 0 || headingsChanged };
}
function classifyRecords(list, actor, expectedRevision = null, options = {}) {
  const current = loadStore();
  let plan = planClassifyRecords(list, actor, current, options);
  if (!plan.changed) return { summary: plan.summary, revision: current._revision, changed: false };
  const saved = saveStore(latest => {
    plan = planClassifyRecords(list, actor, latest, options);
    return { ...latest, records: plan.records, countries: plan.countries, types: plan.types };
  }, expectedRevision, options);
  return { summary: plan.summary, revision: saved._revision, changed: true };
}
function planLinkRecord(id, asasName, actor, current = loadStore(), options = {}) {
  const name = clean(asasName, 240);
  if (!manufacturerCards.nameKey(name)) throw storeError('ASAS üretici adı zorunludur.', 'VALIDATION_ERROR', 400);
  const index = recordIndex(current, id), record = current.records[index], held = activeLock(record.lock);
  if (held && held.userId !== cleanId(actor && actor.id)) throw storeError(`Bu kaydı şu anda ${held.userName || held.userId} düzenliyor.`, 'EMAIL_RECORD_LOCKED', 409, { lock: held });
  const other = current.records.find((item, position) => position !== index
    && [item.manufacturer].concat(item.aliases || []).some(value => manufacturerCards.nameKey(value) === manufacturerCards.nameKey(name)));
  if (other) throw storeError(`"${name}" zaten "${other.manufacturer}" kartına bağlı.`, 'MANUFACTURER_ALREADY_LINKED', 409);
  const records = current.records.slice();
  records[index] = normalizeRecord({ ...record, manufacturer: name, aliases: [record.manufacturer].concat(record.aliases || []), origin: 'asas',
    updatedAt: options.stamp || now(), updatedBy: actor && actor.id, updatedByName: actor && actor.name });
  return { store: current, records, index, record: records[index], before: record };
}
function commitLinkRecord(plan, expectedRevision, options = {}) {
  const saved = saveStore({ ...plan.store, records: plan.records }, expectedRevision, options);
  return { record: saved.records.find(item => item.id === plan.record.id), revision: saved._revision };
}
function linkRecord(id, asasName, actor, expectedRevision = null, options = {}) {
  let plan;
  const saved = saveStore(current => { plan = planLinkRecord(id, asasName, actor, current); return { ...current, records: plan.records }; }, expectedRevision, options);
  return { record: saved.records.find(item => item.id === plan.record.id), revision: saved._revision };
}

/* Eski istisnalar tek belge işleminde taşınır. Ad günlüğü eski cihazdan
   gelen listenin daha sonra yapılan DTR seçimini geri almasını engeller.
   Kaynak liste silinmez; kilitli kayıtlar sonraki okumada tekrar denenir. */
function migrateNonDtrManufacturers(legacyNames) {
  const names = businessRules.normalizeManufacturerList(legacyNames);
  const store = loadStore();
  const migrated = new Set(store.migratedNonDtrNames.map(businessRules.manufacturerKey));
  if (!names.some(name => !migrated.has(businessRules.manufacturerKey(name)))) return store;
  const records = store.records.slice(), completed = store.migratedNonDtrNames.slice();
  const index = new Map();
  for (const record of records) for (const name of [record.manufacturer, ...record.aliases]) {
    const key = businessRules.manufacturerKey(name);
    if (!index.has(key)) index.set(key, record);
  }
  for (const name of names) {
    const key = businessRules.manufacturerKey(name);
    if (migrated.has(key)) continue;
    const existing = index.get(key);
    if (existing && !existing.dtrStatusAssigned && activeLock(existing.lock)) continue;
    if (existing) {
      if (!existing.dtrStatusAssigned) {
        const next = { ...existing, dtrStatus: 'NON-DTR', dtrStatusAssigned: true, updatedAt: now() };
        records[records.indexOf(existing)] = next;
        for (const [alias, record] of index) if (record.id === existing.id) index.set(alias, next);
      }
    } else {
      if (records.length >= MAX_RECORDS) throw storeError('Üretici kartı sınırına ulaşıldı / Manufacturer card limit reached.', 'EMAIL_RECORD_LIMIT', 409);
      const record = normalizeRecord({ id: `em-nondtr-${crypto.createHash('sha256').update(key).digest('hex')}`, manufacturer: name, dtrStatus: 'NON-DTR', origin: 'manual' });
      records.push(record); index.set(key, record);
    }
    completed.push(name); migrated.add(key);
  }
  if (completed.length === store.migratedNonDtrNames.length) return store;
  return saveStore({ ...store, records, migratedNonDtrNames: completed }, store._revision);
}

function nonDtrManufacturers(legacyNames, store = migrateNonDtrManufacturers(legacyNames)) {
  const migrated = new Set(store.migratedNonDtrNames.map(businessRules.manufacturerKey));
  return businessRules.normalizeManufacturerList([
    ...businessRules.normalizeManufacturerList(legacyNames).filter(name => !migrated.has(businessRules.manufacturerKey(name))),
    ...store.records.filter(record => record.dtrStatus === 'NON-DTR').flatMap(record => [record.manufacturer, ...record.aliases]),
  ]);
}

function restoreRecord(receipt,actor,options={}) {
 return saveStore(current=>{const prior=receipt.before,record=current.records.find(r=>r.id===receipt.id);if(record&&activeLock(record.lock)&&record.lock.userId!==actor.id)throw storeError('Record locked.','EMAIL_RECORD_LOCKED',409);const records=current.records.filter(r=>r.id!==receipt.id);if(prior)records.splice(Math.max(0,receipt.index??records.length),0,{...prior,lock:null});const deletedRecords={...current.deletedRecords};if(!prior)deletedRecords[receipt.id]=now();else if(receipt.deletedAt)deletedRecords[receipt.id]=receipt.deletedAt;else delete deletedRecords[receipt.id];return {...current,records,deletedRecords};},receipt.expectedRevision,options);
}
module.exports = {
  mutateSharedResource,restoreRecord,migrateNonDtrManufacturers, nonDtrManufacturers,
  attachDeltaStore, createFromAsas, classifyRecords, planClassifyRecords, linkRecord, planCreateFromAsas, commitCreateFromAsas, planLinkRecord, commitLinkRecord, normalizeAliases,
  FILE, LOCK_TTL_MS, DEFAULT_TYPES,
  loadStore, saveStore, publicStore, defaultStore,
  normalizeHeadings, normalizeRecord, activeLock,
  acquireLock, releaseLock, assertHoldsLock,
  createRecord, updateRecord, deleteRecord, planHeadings, replaceHeadings, importRecords, planImportRecords, commitImportRecords, restoreImportRecords,
};
