'use strict';

/* Shared Hub sınıflandırma sınırı.
 * Bu dosya ağ taşıma katmanının hangi kalıcı state'i taşıyabileceğini tek yerde
 * tarif eder. Renderer/UI bu kararı vermez; secret/device-local alanlar paket
 * oluşturulmadan önce burada elenir. */

const MASTER_OVERRIDE_FIELDS = new Set([
  'pricingRules', 'licenseCards', 'transitRules', 'nonDtrManufacturers', 'landedMultipliers',
  // Vasıtaya göre yurtdışı landed standardı (TR/YD); landedMultipliers ile aynı revizyon.
  'landedVehicleStandards',
  'freightRates', 'transitAnalysis', 'antrepoMatchRule', 'antrepoMatchConfig', 'antrepoSourceMode',
  'asasSourceMode', 'asasFabricMode', 'lflSourceMode', 'antrepoMatchConfigVersion', 'noteColumnDefs',
  // Önem etiketi kataloğu + Line kuralları: Moderatör yayımıyla ekibe dağılır.
  'importanceSettings',
  // Üretim takvimi (haftalık tatil + fabrika kapanış dönemleri): Ex-F. uyarısı ekipçe aynı kuralı okur.
  'productionCalendar',
  // CP Yol görünümü T&A şablonu (taş başına çapa + gün ofseti): ekip aynı plan hedefini okur.
  'cpRoadTemplate',
  'storeRevisionMeta',
  // v7.0.290 — Moderatörün tüm kullanıcılara yayımladığı CP öncelik kuralı seti.
  'cpManagedRules', 'tableReportLayouts',
]);
const CP_OVERRIDE_FIELDS = new Set([
  'notesmap', 'submap', 'suppfobmap', 'suppfobmetamap', 'delmap', 'licensormap',
  'noteColumnValues', 'datemap', 'shortagemap', 'statusmap', 'importancemap', 'milestonemap',
]);
const DEVICE_SETTING_FIELDS = new Set(['sourceFolder', 'sourceFolders']);

/* EŞLER ARASI KANAL — İZİN LİSTESİ (v20261009).
   200 eşzamanlı kullanıcıda her cihaz her cihazın değişikliğini okur. Bu
   kanaldan geçen her alan, iki kişinin aynı anda yazabildiği bir çakışma
   yüzeyidir. Bu yüzden kanal "varsayılan: paylaş" değil "varsayılan: yerel"
   çalışır; yalnız kullanıcılar arası aktarılması GEREKEN iş verisi buradan
   geçer:
     - cp-order:*            → Ex-Factory revizeleri (dates), Sub-Manufacturer,
                               Supp. FOB (+ meta), Importance, manuel statü,
                               eksik adet işareti, sipariş notları (Notes / Ek Not),
                               CP Yol kilometre taşları (milestones).
                               Kullanıcı tanımlı not sütunları, teslim tipi vb. yereldir.
     - store:email-groups    → Manufacturers e-posta rehberi (kimlikle
                               birleşir, aynı alan yarışı çakışma üretmez).
   Koleksiyon kendi sahip-bazlı replikasyonuyla, görünüm/filtre ön ayarları
   talep üzerine paylaşımla taşınır. Çalışma kuralları (bağlantılar, kur,
   endeksmatik, yol süreleri, DTR/Non-DTR, fiyat kuralları) bu kanaldan HİÇ
   geçmez: yalnız Moderatörün yayımladığı Master checkpoint'ten alınır. */
// 'status': manuel statü (statusmap) ekipçe paylaşılır; yazma yetkisi diğer paylaşılan alanlar gibi sipariş sahibindedir.
// 'shortage': eksik adet işareti (shortagemap) bakiyenin Backlog/CP/rapor statüsünü belirler; yerel kalınca diğer
// kullanıcılar aynı siparişi "Üretimde" görüyordu. Ekipçe paylaşılır, yazma sipariş sahibindedir.
// 'notes': sipariş notu (notesmap: Notes + Ek Not, yazar/tarih damgalı). Yerel kalınca ekip arkadaşının notu
// CP'de ve Backlog 'buying note' sütununda görünmüyordu (2026-12-08). Ekipçe paylaşılır.
// 'milestones': CP Yol görünümünün elle girilen kilometre taşları (milestonemap: Dummy PO, LD/Kumaş/Aksesuar,
// Fit/PPS/GS, final inspection, fabrika kapanışı …; 2026-12-18 ürün sahibi kararı: ekip ortak). Her taş ayrı alt
// alandır (local-db COMPOSITE_FIELDS): iki kişinin farklı taşları aynı anda yazması çakışmaz.
const PEER_CP_FIELDS = new Set(['dates', 'subManufacturer', 'suppFob', 'suppFobMeta', 'importance', 'status', 'shortage', 'notes', 'milestones']);
/* Paylaşılan ama sahibe bağlı OLMAYAN alanlar: not ve kilometre taşları, siparişi düzenleme kapsamı olan herkesin
   yazabildiği ortak alanlardır (istemci de _canEditShared ile kilitlemez). Eşzamanlı yazım alan çakışması üretir. */
const COLLABORATIVE_CP_FIELDS = new Set(['notes', 'milestones']);
/* Yazması sipariş sahibine ait paylaşılan alanlar. Tek kaynak: local-db SHARED_CP_FIELDS,
   server.js rejectSharedOwnerWrites ve Shared Hub sahip filtresi bu kümeyi okur. */
const OWNER_CP_FIELDS = new Set([...PEER_CP_FIELDS].filter(field => !COLLABORATIVE_CP_FIELDS.has(field)));
/* Paylaşıma açılmadan önce yazılmış (hiç taşınmamış) yerel notların yazar izi bu ekle işaretlenir.
   Hiçbir eş bu yazarı "görmüş" olamaz; böylece aynı satıra eşin farklı notu gelirse yerel not sessizce
   ezilmez, alan çakışması açılır. Yerel cihaz notu yeniden yazınca iz gerçek yazara döner. */
const PRE_SHARE_NOTES_WRITER_SUFFIX = '#pre-share-notes';
const PEER_DOCUMENTS = new Set(['store:email-groups.json']);
const META_FIELD = /^_/;
const SECRET_KEY = /(password|passphrase|secret|token|authorization|cookie|credential|private.?key|client.?secret|api.?key)/i;
const RUNTIME_KEY = /^(lastRun|lastError|lastAttempt|outFile|localPath|cachePath|tempPath)$/i;

function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
function scrubSecrets(value) {
  if (Array.isArray(value)) return value.map(scrubSecrets);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) continue;
    out[key] = scrubSecrets(item);
  }
  return out;
}
function sanitizeSettings(record) {
  const source = scrubSecrets(clone(record || {}));
  for (const key of DEVICE_SETTING_FIELDS) delete source[key];
  if (Array.isArray(source.modelConnections)) {
    source.modelConnections = source.modelConnections.map(item => {
      const next = item && typeof item === 'object' ? { ...item } : item;
      if (!next || typeof next !== 'object') return next;
      for (const key of Object.keys(next)) if (RUNTIME_KEY.test(key)) delete next[key];
      return next;
    });
  }
  return source;
}
function sanitizeOverridesMaster(record) {
  const source = scrubSecrets(clone(record || {})), out = {};
  for (const key of MASTER_OVERRIDE_FIELDS) if (Object.hasOwn(source, key)) out[key] = source[key];
  return out;
}
function sanitizeOverridesBusiness(record) {
  const source = scrubSecrets(clone(record || {})), out = {};
  for (const key of CP_OVERRIDE_FIELDS) if (Object.hasOwn(source, key)) out[key] = source[key];
  return out;
}
function classifyRecordId(id) {
  const key = String(id || '');
  if (/^license-card:(?:state|stage-templates|licensor-merges|license-[a-f0-9]{24})$/.test(key)) return 'SHARED_BUSINESS';
  if (/^store:settings\.json$/.test(key)) return 'GLOBAL_MASTER';
  if (/^store:overrides\.json$/.test(key)) return 'MIXED_OVERRIDE';
  if (/^store:(email-groups|fx-rates)\.json$/.test(key)) return 'GLOBAL_MASTER';
  if (/^endeksmatik:/.test(key)) return 'GLOBAL_MASTER';
  // Ekip çapında tek LCW iş takvimi: Moderatör yayımıyla herkese dağılır.
  if (/^merch-calendar:current$/.test(key)) return 'GLOBAL_MASTER';
  if (/^fabric-card:\d{3,12}$/.test(key)) return 'SHARED_BUSINESS';
  if (/^cp-order:/.test(key)) return 'SHARED_BUSINESS';
  if (/^store:collection-workspaces\/shared-collection\.json$/.test(key)) return 'SHARED_BUSINESS';
  if (/^store:collection-workspaces\//.test(key)) return 'LEGACY_COLLECTION';
  if (/imagemap|model-image|asset/i.test(key)) return 'SHARED_ASSET';
  if (/user-preferences|views|filters|refresh-history/i.test(key)) return 'USER_OR_DEVICE';
  // Tanınmayan kayıt cihazda kalır. Eskiden varsayılan SHARED_BUSINESS idi;
  // kullanıcıya özel dosyalar (sevkiyat karşılaştırması, açık maliyet, şablon,
  // fiyat talebi…) farkında olunmadan 200 cihaza yayılıyordu.
  return 'LOCAL_ONLY';
}
function isCpOrderId(id) { return /^cp-order:/.test(String(id || '')); }
/* Kayıt eşler arası delta kanalında taşınabilir mi? */
function peerChannelAllows(id) {
  const key = String(id || '');
  return /^fabric-card:\d{3,12}$/.test(key) || isCpOrderId(key) || PEER_DOCUMENTS.has(key) || /^license-card:(?:state|stage-templates|licensor-merges|license-[a-f0-9]{24})$/.test(key);
}
/* cp-order kaydından yalnız paylaşılan alanları (ve motor metasını) bırakır.
   Meta alanlarının alan bazlı haritaları da aynı kapsama indirilir. */
function pickPeerCpFields(record, { keepMeta = true } = {}) {
  const out = {};
  for (const [key, value] of Object.entries(record && typeof record === 'object' ? record : {})) {
    if (PEER_CP_FIELDS.has(key)) out[key] = value;
    else if (keepMeta && META_FIELD.test(key)) {
      if ((key === '_fieldRevisions' || key === '_fieldWriters') && value && typeof value === 'object') {
        const scoped = {};
        for (const [field, item] of Object.entries(value)) if (PEER_CP_FIELDS.has(field)) scoped[field] = item;
        out[key] = scoped;
      } else out[key] = value;
    }
  }
  return out;
}
/* Açık bir çakışma hâlâ eşler arası kapsamda mı? Kapsam dışına alınmış
   kayıt/alan için kullanıcıya "hangisini tutayım" sorusu artık anlamsızdır. */
function conflictInPeerScope(conflict) {
  if (!conflict || typeof conflict !== 'object') return false;
  const id = String(conflict.id || '');
  if (!peerChannelAllows(id)) return false;
  if (isCpOrderId(id)) return conflict.type === 'field' && PEER_CP_FIELDS.has(String(conflict.field || ''));
  return true;
}
/* Eşler arası kanal filtresi. İki yönde de aynı kural uygulanır: eski sürüm
   bir eş kapsam dışı kayıt yayımlasa bile bu cihaz onu uygulamaz. */
function sanitizeDelta(delta, direction = 'outgoing') {
  if (!delta || typeof delta !== 'object') return null;
  if (!peerChannelAllows(delta.id)) return null;
  const cpOrder = isCpOrderId(delta.id);
  if(/^fabric-card:/.test(String(delta.id||''))){
    if(delta.delete||delta.tombstone)return null;
    const payload=delta.patch||delta.value||{};
    const allowed=new Set(['card','deleted','revisionId']);
    if(!payload||typeof payload!=='object'||!Object.keys(payload).length||Object.keys(payload).some(key=>!allowed.has(key)))return null;
    if(payload.card!=null && (typeof payload.card!=='object'||Array.isArray(payload.card)||String(payload.card.code||'')!==String(delta.id).slice(12)))return null;
    if(payload.deleted===true && payload.card!=null)return null;
    const next=clone(delta);
    next.patch=Object.fromEntries(Object.entries(payload).map(([k,v])=>[k,scrubSecrets(v)]));
    delete next.value;next.syncClass='SHARED_BUSINESS';return next;
  }
  // cp-order kaydının bütünü silinmez: kayıtta artık yerel kalan alanlar da
  // (notlar vb.) var. Paylaşılan alan temizliği alan değeri null ile taşınır.
  if (cpOrder && (delta.delete || delta.tombstone)) return null;
  const next = clone(delta), patch = next.patch || next.value;
  if(String(delta.id).startsWith('license-card:')){
    if(delta.delete||delta.tombstone||!patch||typeof patch!=='object')return null;
    const allowed=delta.id==='license-card:state'?['initialized','lastImportedAt']:delta.id==='license-card:stage-templates'?['templates']:delta.id==='license-card:licensor-merges'?['merges']:['profile','contracts'];
    next.patch=Object.fromEntries(allowed.filter(key=>Object.hasOwn(patch,key)).map(key=>[key,scrubSecrets(patch[key])]));
    if(!Object.keys(next.patch).length)return null;
    delete next.value;next.syncClass='SHARED_BUSINESS';return next;
  }
  if (patch && typeof patch === 'object') {
    next.patch = cpOrder ? pickPeerCpFields(scrubSecrets(patch), { keepMeta: false }) : scrubSecrets(patch);
    // Giden yerel yazım paylaşım işareti taşımıyorsa (eski sürüm / tohumlama) notu yerel kalır.
    if (cpOrder && direction === 'outgoing' && delta.notesShared !== true) delete next.patch.notes;
    if (cpOrder && !Object.keys(next.patch).length) return null;
    if ('value' in next) delete next.value;
  } else if (cpOrder) return null;
  next.syncClass = 'SHARED_BUSINESS';
  return next;
}
/* Sahip olmayan kullanıcının cp-order paketi: sahibe bağlı alanlar düşer, ortak alanlar (not) kalır.
   Geriye ortak alan kalmazsa null. Alan bazlı meta da aynı kapsama indirilir. */
function withoutOwnerCpFields(delta) {
  if (!delta || typeof delta !== 'object' || !isCpOrderId(delta.id)) return null;
  const payload = delta.patch || delta.value;
  if (!payload || typeof payload !== 'object') return null;
  const kept = {};
  for (const [key, value] of Object.entries(payload)) if (COLLABORATIVE_CP_FIELDS.has(key)) kept[key] = value;
  if (!Object.keys(kept).length) return null;
  const next = clone(delta);
  next.patch = kept; delete next.value;
  if (next.subfields && typeof next.subfields === 'object') {
    for (const key of Object.keys(next.subfields)) if (!COLLABORATIVE_CP_FIELDS.has(key)) delete next.subfields[key];
    if (!Object.keys(next.subfields).length) delete next.subfields;
  }
  return next;
}
function noteText(notes) {
  if (!notes || typeof notes !== 'object') return '';
  return ['Notes', 'NotesHtml', 'EkNot', 'EkNotHtml'].map(key => String(notes[key] == null ? '' : notes[key]).trim()).join('\u0000');
}
function hasNoteText(notes) { return noteText(notes).replace(/\u0000/g, '') !== ''; }
function isPreShareNotesWriter(writer) { return Boolean(writer && String(writer.d || '').endsWith(PRE_SHARE_NOTES_WRITER_SUFFIX)); }
/* Tek seferlik geçiş: paylaşıma açılmadan önce yazılmış dolu notların yazar izini işaretler. */
function markPreShareNotes(state) {
  if (!state || typeof state !== 'object') return 0;
  state.migrations = state.migrations && typeof state.migrations === 'object' ? state.migrations : {};
  if (state.migrations.notesPeerShare) return 0;
  let marked = 0;
  const device = String(state.deviceId || 'local');
  for (const [id, record] of Object.entries(state.records && typeof state.records === 'object' ? state.records : {})) {
    if (!isCpOrderId(id) || !record || typeof record !== 'object' || !hasNoteText(record.notes)) continue;
    const writers = record._fieldWriters && typeof record._fieldWriters === 'object' ? record._fieldWriters : {};
    const previous = writers.notes || {};
    record._fieldWriters = { ...writers, notes: { d: `${String(previous.d || device)}${PRE_SHARE_NOTES_WRITER_SUFFIX}`, s: Number(previous.s) || 0 } };
    marked++;
  }
  state.migrations.notesPeerShare = { version: 1, marked };
  return marked;
}
/* Paylaşım işareti taşımayan yerel yazımın notu (eski sürüm işlemi / tohumlama) paylaşım öncesi sayılır. */
function markPreShareNotesWrite(id, patch, record, deviceId) {
  if (!isCpOrderId(id) || !patch || typeof patch !== 'object' || !Object.hasOwn(patch, 'notes')) return false;
  if (!record || typeof record !== 'object' || !hasNoteText(record.notes)) return false;
  const writers = record._fieldWriters && typeof record._fieldWriters === 'object' ? record._fieldWriters : {};
  const previous = writers.notes || {};
  record._fieldWriters = { ...writers, notes: { d: `${String(previous.d || deviceId || 'local').replace(PRE_SHARE_NOTES_WRITER_SUFFIX, '')}${PRE_SHARE_NOTES_WRITER_SUFFIX}`, s: Number(previous.s) || 0 } };
  return true;
}
/* Checkpoint onarımı paylaşım öncesi yerel notu ezmez: yerel not dolu, işaretli ve uzak nottan farklıysa
   yerel değer (ve yazar izi) korunur; çağıran bunu alan çakışması olarak açar. */
function preShareNotesHold(local, remote) {
  if (!local || typeof local !== 'object' || !remote || typeof remote !== 'object' || !Object.hasOwn(remote, 'notes')) return null;
  const writer = local._fieldWriters && local._fieldWriters.notes;
  if (!isPreShareNotesWriter(writer) || !hasNoteText(local.notes)) return null;
  if (noteText(local.notes) === noteText(remote.notes)) return null;
  return { field: 'notes', current: clone(local.notes), incoming: clone(remote.notes), writer: clone(writer) };
}
/* Paylaşım öncesi yazılmış not, yazarı yerel sandığı için kendiliğinden yayımlanmaz (iş checkpoint'i ve
   paylaşılan özet dışında): yalnız yeniden kaydedilen not ekibe gider. Yerinde çalışır; yalnız
   pickPeerCpFields'in yeni ürettiği nesnede çağrılır (paylaşılan meta haritası kopyalanarak değiştirilir). */
function dropPreShareNotes(scoped) {
  if (!scoped || !Object.hasOwn(scoped, 'notes') || !isPreShareNotesWriter(scoped._fieldWriters && scoped._fieldWriters.notes)) return false;
  delete scoped.notes;
  delete scoped._fieldWriters.notes;
  if (scoped._fieldRevisions && typeof scoped._fieldRevisions === 'object') delete scoped._fieldRevisions.notes;
  if (scoped._fieldOrders && typeof scoped._fieldOrders === 'object' && Object.hasOwn(scoped._fieldOrders, 'notes')) {
    scoped._fieldOrders = { ...scoped._fieldOrders }; delete scoped._fieldOrders.notes;
  }
  return true;
}
function filterDeltas(deltas, direction = 'outgoing') {
  const out = [];
  for (const delta of Array.isArray(deltas) ? deltas : []) {
    const safe = sanitizeDelta(delta, direction);
    if (safe) out.push(safe);
  }
  return out;
}

function businessRecordsFromState(state) {
  const records = {};
  for (const [id, value] of Object.entries(state && state.records || {})) {
    if (classifyRecordId(id) !== 'SHARED_BUSINESS') continue;
    if (isCpOrderId(id)) {
      const scoped = pickPeerCpFields(scrubSecrets(value)), dropped = dropPreShareNotes(scoped);
      // Yalnız paylaşım öncesi notu olan satır değersiz (yalnız meta) kalır: checkpoint karşılaştırması onu
      // "yerelde eksik" saymaz, alıcı kapsamı (scopeCheckpointRecords) ve paylaşılan özet onu yok sayar.
      if (dropped || Object.keys(scoped).some(key => PEER_CP_FIELDS.has(key))) records[id] = scoped;
      continue;
    }
    records[id] = scrubSecrets(value);
  }
  return records;
}
/* Ortak klasördeki checkpoint, eski sürümlerin yayımladığı kapsam dışı
   kayıtları taşıyabilir. Karşılaştırma ve onarım yalnız bu sürümün kapsamı
   üzerinden yapılır; aksi hâlde "yerelde eksik" sayılan kayıt yayımı kalıcı
   olarak kilitler ya da yerel alanı uzak kopyayla ezerdi. */
function scopeCheckpointRecords(area, records) {
  const out = {};
  for (const [id, value] of Object.entries(records && typeof records === 'object' ? records : {})) {
    const classification = classifyRecordId(id);
    if (area === 'master') {
      if (classification === 'GLOBAL_MASTER' || classification === 'MIXED_OVERRIDE') out[id] = value;
    } else if (classification === 'SHARED_BUSINESS') {
      if (!isCpOrderId(id)) { out[id] = value; continue; }
      const scoped = pickPeerCpFields(value);
      if (Object.keys(scoped).some(key => PEER_CP_FIELDS.has(key))) out[id] = scoped;
    }
  }
  return out;
}
function masterRecordsFromState(state) {
  const records = {};
  for (const [id, value] of Object.entries(state && state.records || {})) {
    const classification = classifyRecordId(id);
    if (classification === 'GLOBAL_MASTER') records[id] = /^store:settings\.json$/.test(id) ? sanitizeSettings(value) : scrubSecrets(value);
    else if (classification === 'MIXED_OVERRIDE') {
      const safe = sanitizeOverridesMaster(value);
      if (!Object.keys(safe).length) continue;
      // Revizyon saati de taşınır: checkpoint'ten onarılan cihazın sonraki
      // yazımı doğru tabanı gösterir, diğer cihazlarda sahte çakışma olmaz.
      const fields = {};
      for (const key of Object.keys(safe)) if (value._fieldRevisions && value._fieldRevisions[key] != null) fields[key] = value._fieldRevisions[key];
      if (value._revision != null) safe._revision = value._revision;
      if (Object.keys(fields).length) safe._fieldRevisions = fields;
      // Nedensel çakışma algılaması için alanın son yazanı da taşınır.
      const writers = {};
      for (const key of Object.keys(safe)) if (value._fieldWriters && value._fieldWriters[key]) writers[key] = value._fieldWriters[key];
      if (Object.keys(writers).length) safe._fieldWriters = writers;
      records[id] = safe;
    }
  }
  return records;
}

/* Checkpoint onarımı yerel kaydı ezmez: checkpoint'teki alanlar alınır,
   checkpoint'te olmayan cihaza özel/iş alanları (settings.sourceFolders,
   overrides.notesmap) korunur ve revizyon saati hiçbir zaman geri gitmez. */
function checkpointRecordRevision(record) {
  let max = Number(record && record._revision) || 0;
  for (const value of Object.values(record && record._fieldRevisions || {})) max = Math.max(max, Number(value) || 0);
  return max;
}
/* Master checkpoint'teki bağlantı listesi cihaz alanlarından (son çalıştırma,
   yerel yol, gizli alan) arındırılmış gelir. Listeyi bütün olarak almak bu
   cihazın kendi çalıştırma bilgisini silerdi; aynı kimlikli bağlantıda yalnız
   arındırılmış alanlar yerelden geri konur. */
function keepLocalConnectionState(localList, remoteList) {
  if (!Array.isArray(remoteList) || !Array.isArray(localList)) return remoteList;
  const byId = new Map(localList.filter(item => item && typeof item === 'object' && item.id != null).map(item => [String(item.id), item]));
  return remoteList.map(item => {
    const local = item && typeof item === 'object' && item.id != null ? byId.get(String(item.id)) : null;
    if (!local) return item;
    const next = { ...item };
    for (const [key, value] of Object.entries(local)) {
      if (!Object.hasOwn(next, key) && (RUNTIME_KEY.test(key) || SECRET_KEY.test(key))) next[key] = value;
    }
    return next;
  });
}
function mergeCheckpointRecord(local, remote) {
  const incoming = clone(remote || {});
  if (!local || typeof local !== 'object') return incoming;
  const out = clone(local);
  const fields = { ...(local._fieldRevisions || {}) };
  const remoteFields = incoming._fieldRevisions || {};
  const writers = { ...(local._fieldWriters || {}) };
  const remoteWriters = incoming._fieldWriters || {};
  for (const [key, value] of Object.entries(incoming)) {
    if (key === '_revision' || key === '_fieldRevisions' || key === '_fieldWriters') continue;
    out[key] = key === 'modelConnections' ? keepLocalConnectionState(local[key], value) : value;
    const revision = Number(remoteFields[key]) || 0;
    if (revision > (Number(fields[key]) || 0)) fields[key] = revision;
    if (remoteWriters[key]) writers[key] = remoteWriters[key];
  }
  out._fieldRevisions = fields;
  if (Object.keys(writers).length) out._fieldWriters = writers;
  out._revision = Math.max(Number(local._revision) || 0, checkpointRecordRevision(incoming));
  return out;
}

/* Checkpoint'ten alınan değerler, yazan cihazların o sıraya kadarki
   değişikliklerinin bu cihazda bulunduğunu gösterir. Sürüm vektörüne eklenir;
   yoksa checkpoint ile güncellenen cihazın sonraki yazımı "görmeden yazılmış"
   sayılıp sahte çakışma üretirdi. */
function checkpointWriterKnowledge(records) {
  const out = {};
  for (const record of Object.values(records && typeof records === 'object' ? records : {})) {
    for (const writer of Object.values(record && record._fieldWriters || {})) {
      const device = String(writer && writer.d || '').trim(), seq = Number(writer && writer.s) || 0;
      if (device && seq > (out[device] || 0)) out[device] = seq;
    }
  }
  return out;
}
function mergeKnowledge(current, incoming) {
  const out = { ...(current && typeof current === 'object' ? current : {}) };
  for (const [device, seq] of Object.entries(incoming || {})) if ((Number(seq) || 0) > (Number(out[device]) || 0)) out[device] = Number(seq);
  return out;
}

/* KURAL DEĞERİ — sürüm eşitliğinin tek tanımı (v20261128).
   Master kaydının üst düzey `_` alanları (motor revizyonu, alan saatleri,
   yazan izi) ve storeRevisionMeta (belge revizyon defteri) kural değeri
   değildir: overrides belgesine yazılan iş verisi (CP notu, tarih…) de
   bunları artırır. Yeni Moderatör kural sürümü yalnız kural değeri
   değiştiğinde açılır; checkpoint üstveriyi yine olduğu gibi taşır. */
function ruleValueRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return record;
  const out = {};
  for (const [key, value] of Object.entries(record)) if (!key.startsWith('_') && key !== 'storeRevisionMeta') out[key] = value;
  return out;
}
function ruleValueContent(payload) {
  const source = payload && typeof payload === 'object' ? payload : {}, out = {};
  for (const [key, value] of Object.entries(source)) {
    // Envanter kayıtlardan türetilir; release yayım üstverisidir.
    if (key === 'release' || key === 'inventory') continue;
    out[key] = value;
  }
  if (source.records && typeof source.records === 'object') {
    out.records = {};
    for (const [id, record] of Object.entries(source.records)) out.records[id] = ruleValueRecord(record);
  }
  return out;
}

module.exports = {
  PEER_CP_FIELDS, OWNER_CP_FIELDS, COLLABORATIVE_CP_FIELDS, PRE_SHARE_NOTES_WRITER_SUFFIX,
  withoutOwnerCpFields, markPreShareNotes, markPreShareNotesWrite, preShareNotesHold, isPreShareNotesWriter,
  PEER_DOCUMENTS, peerChannelAllows, conflictInPeerScope, scopeCheckpointRecords,
  checkpointWriterKnowledge, mergeKnowledge,
  MASTER_OVERRIDE_FIELDS, CP_OVERRIDE_FIELDS, classifyRecordId, scrubSecrets,
  sanitizeSettings, sanitizeOverridesMaster, sanitizeOverridesBusiness,
  sanitizeDelta, filterDeltas, masterRecordsFromState, businessRecordsFromState,
  mergeCheckpointRecord, checkpointRecordRevision, ruleValueRecord, ruleValueContent,
};
