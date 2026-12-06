'use strict';

/* FİYAT DEFTERİ (Price Ledger) — quotation satırlarının değişmez olay kaydı.

   Bir teklif satırının fiyatı, onayı ve drop işareti artık yalnız "son hâl"
   olarak saklanmaz: her değişiklik satırın `history` listesine bir olay olarak
   eklenir (offer · approve · unapprove · drop · undrop). Böylece:
     · pazarlık turları kaybolmaz (yeni fiyat eskisinin üstüne yazılmaz),
     · Fiyat Geçmişi gerçek tarih/kişi/tur bilgisini gösterir,
     · iki kişi aynı talepte farklı satırları düzenlediğinde satır bazında
       birleşim yapılabilir (`rev` + `updatedAt`).

   Defter sunucu tarafından yazılır: istemcinin gönderdiği `history` asla
   olduğu gibi kabul edilmez; sunucu mevcut defteri korur ve yalnız gerçekten
   değişen alan için yeni olay ekler. Bu modül saf yardımcıdır; dosya/kilit
   işi quotations-store.js'tedir. */

const MAX_HISTORY = 200;
const MAX_ROUNDS = 50;
// remove/restore (v2026-12-02): model fiyat talebinden silindi / geri alındı (satır durumu `removed`).
const EVENT_TYPES = new Set(['offer', 'approve', 'unapprove', 'drop', 'undrop', 'remove', 'restore']);
const EVENT_SOURCES = new Set(['manual', 'matrix', 'paste', 'import', 'bulk', 'exclusive', 'merge', 'legacy', 'ai', 'collection', 'undo']);

function clean(value, max = 500) { return String(value == null ? '' : value).trim().slice(0, max); }
function cleanId(value) { return clean(value, 160).replace(/[^A-Za-z0-9_.:-]/g, '_'); }
function now() { return new Date().toISOString(); }
/* Aynı milisaniyede yazılan olaylar (ör. fiyat silinip onayın düşmesi) zamana
   göre eşit olur; sıralama kimliğe düşer. Sayaç, aynı süreçteki yazım sırasını
   kimlikte korur. */
let eventSeq = 0;
function eventId() {
  eventSeq = (eventSeq + 1) % 1679616;
  return `qe-${Date.now().toString(36)}-${eventSeq.toString(36).padStart(4, '0')}-${Math.random().toString(36).slice(2, 7)}`;
}
function positiveInt(value, fallback = 0) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/* Para metnini sayıya çevirir (9,45 · 9.45 · $9.45 · 1.234,50). Defter
   karşılaştırması yalnız "fiyat gerçekten değişti mi?" sorusu içindir; görünen
   metin satırda olduğu gibi kalır. */
function priceNumber(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  let text = clean(value, 120).replace(/\s+/g, '').replace(/[$€£₺]/g, '');
  if (!text) return null;
  if (text.includes(',') && text.includes('.')) {
    if (text.lastIndexOf(',') > text.lastIndexOf('.')) text = text.replace(/\./g, '').replace(',', '.');
    else text = text.replace(/,/g, '');
  } else if (text.includes(',')) {
    const parts = text.split(',');
    text = parts.length === 2 && parts[1].length <= 3 ? `${parts[0].replace(/\./g, '')}.${parts[1]}` : text.replace(/,/g, '');
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function samePrice(a, b) {
  const x = priceNumber(a), y = priceNumber(b);
  if (x != null || y != null) return x != null && y != null && Math.round(x * 10000) === Math.round(y * 10000);
  return clean(a, 120) === clean(b, 120);
}

function normalizeEvent(value) {
  const src = value && typeof value === 'object' ? value : {};
  const type = clean(src.type, 20);
  if (!EVENT_TYPES.has(type)) return null;
  const at = clean(src.at, 80);
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  const event = { id: cleanId(src.id) || eventId(), type, at, by: cleanId(src.by), byName: clean(src.byName, 240), round: Math.max(1, positiveInt(src.round, 1)) };
  const source = clean(src.source, 20);
  event.source = EVENT_SOURCES.has(source) ? source : 'manual';
  if (type === 'offer') event.price = clean(src.price, 120);
  return event;
}
function sortEvents(list) {
  return list.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id)));
}
function normalizeHistory(value) {
  const seen = new Set(), out = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const event = normalizeEvent(raw);
    if (!event || seen.has(event.id)) continue;
    seen.add(event.id); out.push(event);
  }
  return sortEvents(out).slice(-MAX_HISTORY);
}
function unionHistory(a, b) { return normalizeHistory([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]); }

function normalizeRounds(value) {
  const out = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const n = positiveInt(src.n, 0), at = clean(src.at, 80);
    if (n < 2 || !at) continue;
    out.push({ n, at, by: cleanId(src.by), byName: clean(src.byName, 240), note: clean(src.note, 1000) });
  }
  const unique = new Map();
  out.forEach(round => { if (!unique.has(round.n)) unique.set(round.n, round); });
  return [...unique.values()].sort((a, b) => a.n - b.n).slice(-MAX_ROUNDS);
}

function actor(profile) {
  return { by: cleanId(profile && profile.id), byName: clean(profile && (profile.displayName || profile.username || profile.id), 240) };
}
function makeEvent(type, profile, { price, round = 1, source = 'manual', at = now() } = {}) {
  return normalizeEvent({ id: eventId(), type, at, ...actor(profile), round, source, ...(type === 'offer' ? { price } : {}) });
}

/* Bir satırın eski hâlinden yeni hâline geçişin olayları. Satır nesnesine
   dokunmaz; çağıran olayları ekler ve rev/updatedAt'i ilerletir. */
function lineEvents(before, after, profile, { round = 1, source = 'manual', at = now() } = {}) {
  const prev = before || {}, next = after || {}, events = [];
  // Fiyatın silinmesi de bir olaydır (boş teklif = geri çekildi); defterde iz kalır.
  if (!samePrice(prev.price, next.price) && (clean(next.price, 120) || clean(prev.price, 120))) events.push(makeEvent('offer', profile, { price: clean(next.price, 120), round, source, at }));
  if (Boolean(prev.dropped) !== Boolean(next.dropped)) events.push(makeEvent(next.dropped ? 'drop' : 'undrop', profile, { round, source, at }));
  if (Boolean(prev.removed) !== Boolean(next.removed)) events.push(makeEvent(next.removed ? 'remove' : 'restore', profile, { round, source, at }));
  if (Boolean(prev.approved) !== Boolean(next.approved)) events.push(makeEvent(next.approved ? 'approve' : 'unapprove', profile, { round, source, at }));
  return events.filter(Boolean);
}

/* Satır durumunu olaylarla birlikte uygular. Değişiklik yoksa satır aynen
   döner (rev artmaz, gereksiz kayıt/senkron olmaz). */
function applyLineChange(line, patch, profile, options = {}) {
  const current = line || {};
  const next = { ...current };
  if (Object.prototype.hasOwnProperty.call(patch, 'price')) next.price = clean(patch.price, 120);
  if (Object.prototype.hasOwnProperty.call(patch, 'dropped')) next.dropped = Boolean(patch.dropped);
  if (Object.prototype.hasOwnProperty.call(patch, 'approved')) next.approved = Boolean(patch.approved);
  if (Object.prototype.hasOwnProperty.call(patch, 'removed')) next.removed = Boolean(patch.removed);
  // Geçerli fiyatı olmayan satır onaylı kalamaz (istemcideki qApplyPrice ile aynı kural).
  if (next.approved && priceNumber(next.price) == null) next.approved = false;
  const at = options.at || now();
  const events = lineEvents(current, next, profile, { ...options, at });
  if (!events.length) return { line: current, events, changed: false };
  next.history = normalizeHistory([...(current.history || []), ...events]);
  next.rev = positiveInt(current.rev, 0) + 1;
  next.updatedAt = at;
  next.updatedBy = actor(profile).by;
  return { line: next, events, changed: true };
}

/* Eski kayıtların defteri yoktur. Okuyan taraf, satırın son hâlinden tek bir
   "legacy" teklif olayı türetir (talep tarihinde, 1. tur). Diske yazılmaz. */
function effectiveHistory(line, request) {
  const history = normalizeHistory(line && line.history);
  if (history.some(event => event.type === 'offer')) return history;
  const synthetic = [];
  const price = clean(line && line.price, 120);
  const createdAt = clean(request && request.createdAt, 80) || clean(request && request.updatedAt, 80);
  if (price && priceNumber(price) != null && createdAt) synthetic.push({ id: `legacy-offer-${cleanId(line.id)}`, type: 'offer', price, at: createdAt, by: cleanId(request && request.ownerId), byName: clean(request && request.ownerName, 240), round: 1, source: 'legacy' });
  if (line && line.approved && !history.some(event => event.type === 'approve')) {
    const at = clean(request && (request.updatedAt || request.createdAt), 80);
    if (at) synthetic.push({ id: `legacy-approve-${cleanId(line.id)}`, type: 'approve', at, by: cleanId(request && request.ownerId), byName: clean(request && request.ownerName, 240), round: 1, source: 'legacy' });
  }
  return sortEvents([...synthetic, ...history]);
}

/* İKİ CİHAZDAN GELEN AYNI TALEBİN BİRLEŞİMİ.
   Talep alanları (not, durum, kapasite, sıra) daha yeni updatedAt taşıyan
   kopyadan gelir. Ortak satırlarda satırın kendi updatedAt'i daha yeni olan
   kopyanın fiyat/onay/drop durumu kazanır ve iki defter birleşir.
   Satır kümesi kimlikle BİRLEŞİR: istemcide satır silen akış yoktur (drop bir
   işarettir), bu yüzden yalnız diğer kopyada olan satır başka cihazın eşzamanlı
   eklemesidir ve korunur; üreticisi de listede kalır. Pazarlık turları her
   zaman birleşir. Birleşim değişmeli, birleşmeli (satır/üretici görüntü sırası
   hariç) ve tekrarlanabilirdir. */
function newerRequest(a, b) {
  const at = String(a && a.updatedAt || ''), bt = String(b && b.updatedAt || '');
  if (at !== bt) return at > bt ? a : b;
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
}
const manufacturerKey = value => clean(value, 240).toLocaleUpperCase('tr-TR').replace(/\s+/g, ' ');
// Alternatif fiyat / etiket de durumdur (defterlenmez; düşerse kaybolur).
function lineHasState(item) {
  return Boolean(clean(item && item.price, 120) || (item && item.approved) || (item && item.dropped) || (item && item.removed) || (Array.isArray(item && item.history) && item.history.length)
    || (Array.isArray(item && item.options) && item.options.length) || clean(item && item.priceLabel, 120) || clean(item && item.priceNote, 500));
}
const sameLineState = (a, b) => a.updatedBy === b.updatedBy && a.price === b.price && Boolean(a.approved) === Boolean(b.approved) && Boolean(a.dropped) === Boolean(b.dropped) && Boolean(a.removed) === Boolean(b.removed) && a.priceLabel === b.priceLabel && a.priceNote === b.priceNote;
// Aynı zaman damgalı iki satır kopyasında seçim içerikten yapılır; hangi talep kopyasının "yeni" sayıldığından bağımsızdır.
function lineStateKey(item) {
  // removed son öğedir: diğer her şey eşitken (alanı bilmeyen eski sürüm kopyası) silme kazanır ("true" > "false").
  return JSON.stringify([clean(item.updatedAt, 80), clean(item.updatedBy, 160), clean(item.price, 120), Boolean(item.approved), Boolean(item.dropped), clean(item.priceLabel, 120), clean(item.priceNote, 500), Boolean(item.removed)]);
}
// Aynı tur numarası iki cihazda eşzamanlı açıldıysa ilk açılış kalır (sıradan bağımsız seçim).
const roundKey = round => JSON.stringify([clean(round && round.at, 80), clean(round && round.by, 160), clean(round && round.byName, 240), clean(round && round.note, 1000)]);
function mergeRounds(a, b) {
  return normalizeRounds([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])].sort((x, y) => (Number(x && x.n) || 0) - (Number(y && y.n) || 0) || roundKey(x).localeCompare(roundKey(y))));
}
/* Alan grupları kendi zaman damgasıyla birleşir (v2026-11-30, Shared Hub
   fiyat talebi paylaşımı). Satır düzenlemesi talebin updatedAt'ini ilerletir;
   bu yüzden eski kopyadaki gizlilik/düzenleyici listesi ya da durum/not, salt
   "daha yeni talep" kuralıyla sahibin değişikliğini geri alabilirdi.
     access → private, editorIds        (accessUpdatedAt)
     meta   → note, capacityConfirmed (metaUpdatedAt)
     durum  → status, closedAt, statusUpdatedAt (aşağıda: kapanış yapışkandır)
   Damgası büyük kopya kazanır; eşitlikte talep kazananı korunur (eski kayıtlar
   damgasızdır: davranış değişmez). Arşiv (birleştirmeyle kapanan talep) geri
   alınamaz: kopyalardan biri arşivliyse sonuç arşivlidir. */
const REQUEST_FIELD_GROUPS = Object.freeze({
  accessUpdatedAt: ['private', 'editorIds'],
  metaUpdatedAt: ['note', 'capacityConfirmed'],
});
/* DURUM BİRLEŞİMİ (v2026-12-03). Kapanış, ancak ondan sonra yapılmış açık bir "yeniden aç" ile geri
   alınır. Eskiden durum notla aynı damgayı (metaUpdatedAt) paylaşıyordu: kapanmadan önceki eski kopyada
   not düzenlemek, ya da damgasız (30 Kasım öncesi) kapanışta talebin updatedAt'i daha yeni olan eski
   kopya, kaydı her cihazda yeniden AÇIYORDU. Damga: statusUpdatedAt (yalnız setStatus yazar); damgasız
   kapalı kopyada kapanış zamanı. Damgasız açık kopya kapanışı geri alamaz. Seçim tam sıralı bir anahtarla
   yapılır: birleşme sırasından bağımsız (değişmeli, birleşmeli, eşgüçlü). */
// Yalnız ISO-8601 UTC damga karşılaştırılır; bozuk/yerel biçimli değer ("25.11.2026") metin sırasıyla
// her ISO damgasını geçip kaydı kalıcı kilitleyebilirdi. Bozuk kapanış damgası en düşük kapanış sayılır.
const ISO_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
function isoStamp(value) { const text = clean(value, 80); return ISO_STAMP.test(text) && Number.isFinite(Date.parse(text)) ? text : ''; }
function statusStamp(copy) {
  const explicit = isoStamp(copy && copy.statusUpdatedAt);
  if (explicit) return explicit;
  return copy && copy.status === 'closed' ? (isoStamp(copy.closedAt) || '0') : '';
}
function statusKey(copy) {
  return `${statusStamp(copy)}\u0000${copy && copy.status === 'closed' ? 1 : 0}\u0000${clean(copy && copy.closedAt, 80)}\u0000${clean(copy && copy.statusUpdatedAt, 80)}`;
}
function applyStatus(out, a, b) {
  if (!a || !b) return out;
  const winner = statusKey(a) >= statusKey(b) ? a : b;
  const status = winner.status === 'closed' ? 'closed' : 'active', closedAt = status === 'closed' ? clean(winner.closedAt, 80) : '', statusUpdatedAt = clean(winner.statusUpdatedAt, 80);
  if (out.status === status && clean(out.closedAt, 80) === closedAt && clean(out.statusUpdatedAt, 80) === statusUpdatedAt) return out;
  return { ...out, status, closedAt, statusUpdatedAt };
}
const ARCHIVE_FIELDS = ['archived', 'archiveReason', 'mergedIntoId', 'mergedAt'];
function applyRequestFieldGroups(merged, a, b) {
  let out = merged;
  for (const [stamp, fields] of Object.entries(REQUEST_FIELD_GROUPS)) {
    const at = String(a && a[stamp] || ''), bt = String(b && b[stamp] || '');
    if (at === bt) continue;
    const winner = at > bt ? a : b;
    const differs = String(out[stamp] || '') !== String(winner[stamp] || '') || fields.some(field => JSON.stringify(out[field]) !== JSON.stringify(winner[field]));
    if (!differs) continue;
    out = out === merged ? { ...merged } : out;
    out[stamp] = winner[stamp];
    for (const field of fields) if (Object.prototype.hasOwnProperty.call(winner, field)) out[field] = winner[field];
  }
  // Arşiv alanları kopya kümesinin deterministik maksimumudur (mergedAt, sonra içerik):
  // birleşme sırası ne olursa olsun her cihaz aynı hedefi seçer (birleşmeli/eşgüçlü).
  const archived = [a, b].filter(copy => copy && copy.archived);
  if (archived.length) {
    const key = copy => `${String(copy.mergedAt || '')}\u0000${JSON.stringify(ARCHIVE_FIELDS.map(field => copy[field] == null ? '' : copy[field]))}`;
    const source = archived.length === 2 && key(archived[1]) > key(archived[0]) ? archived[1] : archived[0];
    if (ARCHIVE_FIELDS.some(field => JSON.stringify(out[field]) !== JSON.stringify(source[field]))) {
      out = out === merged ? { ...merged } : out;
      for (const field of ARCHIVE_FIELDS) out[field] = source[field];
    }
  }
  return out;
}
/* SATIR DURUMU = OLAYLARIN ARDIŞIK UYGULANMASI (v2026-12-06, 10 cihaz E2E bulguları B1/B2/B8).
   Eskiden ortak satırın fiyat/onay/drop/silme alanlarının HEPSİ satır updatedAt'i daha yeni olan
   kopyadan alınıyordu. Onay, onay kaldırma ya da model silme updatedAt'i ilerlettiği için fiyatı
   görmemiş (bayat) kopya, başka cihazda daha sonra girilmiş fiyatı da "kazanıyordu": kabul edilmiş
   fiyat 10 cihazda sessizce eski değere (ya da boşa) dönüyordu; yalnız defterde kalıyordu.
   Kural: birleşim sonucu, birleşik defterdeki olayların (at, id) sırasıyla TEK cihazda ardışık
   uygulanmasıyla aynıdır. Her alan grubu kendi son olayından gelir:
     offer → price · approve/unapprove → approved · drop/undrop → dropped · remove/restore → removed
   Olayı olmayan (eski) grup için önceki updatedAt kuralı geçerlidir. Tek cihazda olduğu gibi onaylı
   satıra sonradan girilen geçerli fiyat onayı düşürmez; geçersiz (boş) fiyat düşürür.
   Model başına tek onay (patchLine) da aynı kuralla: aynı talepte aynı modelin başka satırına daha
   sonra verilen onay, önceki onayı kaldırır. Aynı model × üretici hücresinde iki durumlu satır
   (iki cihazın eşzamanlı aynı üretici eklemesi) en küçük kimlikli satırda birleşir; defterler
   birleşir, hiçbir olay kaybolmaz.
   Birleşimin türettiği onay kaldırma olayları (kimlik öneki DERIVED_PREFIX) gerçek olay değildir:
   her birleşimde atılır ve birleşik kümeden yeniden üretilir; böylece birleşim değişmeli,
   birleşmeli ve eşgüçlü kalır (ara birleşim sırası farklı "kaldıran" seçemez). */
const DERIVED_PREFIX = 'qez-';
const LINE_GROUPS = [
  { types: new Set(['offer']), apply: (line, event) => { line.price = clean(event.price, 120); } },
  { types: new Set(['approve', 'unapprove']), apply: (line, event) => { line.approved = event.type === 'approve'; } },
  { types: new Set(['drop', 'undrop']), apply: (line, event) => { line.dropped = event.type === 'drop'; } },
  { types: new Set(['remove', 'restore']), apply: (line, event) => { line.removed = event.type === 'remove'; } },
];
const OFFER_GROUP = LINE_GROUPS[0];
const eventKey = event => `${event.at}\u0000${event.id}`;
const isDerived = event => String(event && event.id || '').startsWith(DERIVED_PREFIX);
function realHistory(list) { return normalizeHistory(list).filter(event => !isDerived(event)); }
function lastEventOf(history, types) {
  for (let i = history.length - 1; i >= 0; i--) if (types.has(history[i].type)) return history[i];
  return null;
}
/* Grup alanlarını defterden türetir (yerinde). Olayı olmayan grup dokunulmadan kalır. */
function applyEventState(line, history) {
  for (const group of LINE_GROUPS) { const event = lastEventOf(history, group.types); if (event) group.apply(line, event); }
  line.removed = Boolean(line.removed); line.approved = Boolean(line.approved); line.dropped = Boolean(line.dropped);
  return line;
}
function sameGroupState(a, b) {
  return a.price === b.price && Boolean(a.approved) === Boolean(b.approved) && Boolean(a.dropped) === Boolean(b.dropped) && Boolean(a.removed) === Boolean(b.removed);
}
/* İki satır kopyası (aynı kimlik ya da aynı hücrede emilen satır). item'in kimliği/yapısı korunur. */
function mergeLinePair(item, twin) {
  const itemAt = String(item.updatedAt || ''), twinAt = String(twin.updatedAt || '');
  const winner = twinAt !== itemAt ? (twinAt > itemAt ? twin : item) : (sameLineState(item, twin) || lineStateKey(twin) <= lineStateKey(item) ? item : twin);
  const own = realHistory(item.history), theirs = realHistory(twin.history);
  const history = normalizeHistory([...own, ...theirs]);
  const rev = Math.max(positiveInt(item.rev, 0), positiveInt(twin.rev, 0));
  const merged = { ...item, price: winner.price, approved: winner.approved, dropped: winner.dropped, removed: Boolean(winner.removed), updatedAt: winner.updatedAt, updatedBy: winner.updatedBy, history, rev };
  // Ana fiyatın etiketi/notu fiyatla birlikte taşınır: son teklif olayını taşıyan kopyadan (yoksa satır kazananından).
  const offer = lastEventOf(history, OFFER_GROUP.types);
  const priceSource = offer ? (own.some(event => event.id === offer.id) ? item : twin) : winner;
  if (priceSource !== item && priceSource.priceLabel !== undefined) { merged.priceLabel = priceSource.priceLabel; merged.priceNote = priceSource.priceNote; }
  if (!(Array.isArray(merged.options) && merged.options.length) && Array.isArray(twin.options) && twin.options.length) merged.options = twin.options;
  applyEventState(merged, history);
  // Geçerli fiyatı olmayan satır onaylı kalamaz (applyLineChange ile aynı kural).
  if (merged.approved && priceNumber(merged.price) == null) merged.approved = false;
  const itemReal = Array.isArray(item.history) ? item.history.filter(event => !isDerived(event)).length : 0;
  const unchanged = winner === item && sameGroupState(merged, item) && history.length === itemReal && rev === positiveInt(item.rev, 0)
    && merged.priceLabel === item.priceLabel && merged.priceNote === item.priceNote && merged.options === item.options;
  return unchanged ? item : merged;
}
/* Birleşik satır kümesinin normal biçimi (sıradan bağımsız; birleşik kümenin fonksiyonu):
   1) aynı model × üretici hücresinde: durumlu satırlar en küçük kimlikli durumlu satırda birleşir,
      durumsuz kopyalar düşer (durumlu yoksa en küçük kimlikli kalır); silinmiş satır hücre saymaz,
   2) model başına tek onay: daha sonra başka satıra verilen onay önceki onayı kaldırır,
   3) birleşimin türettiği olaylar yeniden üretilir. */
function normalizeLines(items) {
  const keyOf = new Map(), cellOf = item => {
    const name = item.manufacturer;
    if (!keyOf.has(name)) keyOf.set(name, manufacturerKey(name));
    return `${item.modelKey}\u0000${keyOf.get(name)}`;
  };
  const cells = new Map();
  for (const item of items) {
    if (!item || item.removed || !clean(item.modelKey, 300) || !clean(item.manufacturer, 240)) continue;
    const cell = cellOf(item);
    if (!cells.has(cell)) cells.set(cell, []);
    cells.get(cell).push(item);
  }
  const drop = new Set(), replace = new Map();
  for (const lines of cells.values()) {
    if (lines.length < 2) continue;
    const stateful = lines.filter(lineHasState).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    if (stateful.length) {
      lines.forEach(line => { if (!stateful.includes(line)) drop.add(line); });
      if (stateful.length > 1) {
        let survivor = stateful[0];
        for (const other of stateful.slice(1)) { survivor = mergeLinePair(survivor, other); drop.add(other); }
        replace.set(stateful[0], survivor);
      }
    } else {
      const keep = lines.reduce((best, line) => (String(line.id) < String(best.id) ? line : best));
      lines.forEach(line => { if (line !== keep) drop.add(line); });
    }
  }
  let out = drop.size || replace.size ? items.filter(item => !drop.has(item)).map(item => replace.get(item) || item) : items.slice();
  /* Taban onay: saklı işaret (birleşen satırda mergeLinePair onu defterden türetmiştir). Birleşimin
     daha önce düşürdüğü satırda (türetilmiş olay taşır) işaret, gerçek defterden yeniden hesaplanır:
     o kaldıran artık yoksa onay geri gelir. Eski (olaysız) satırın işaretine dokunulmaz. */
  const histories = out.map(item => realHistory(item && item.history));
  const lastApproval = histories.map(history => lastEventOf(history, LINE_GROUPS[1].types));
  const base = out.map((item, index) => {
    if (!item) return false;
    const derivedBefore = Array.isArray(item.history) && item.history.some(isDerived);
    const flag = derivedBefore && lastApproval[index] ? lastApproval[index].type === 'approve' : Boolean(item.approved);
    return flag && priceNumber(item.price) != null;
  });
  // Model başına tek onay (talep içi; silinmiş satırlar da patchLine'daki gibi kapsamdadır).
  const byModel = new Map();
  out.forEach((item, index) => { if (item && item.modelKey) { if (!byModel.has(item.modelKey)) byModel.set(item.modelKey, []); byModel.get(item.modelKey).push(index); } });
  const killedBy = new Map();
  for (const indexes of byModel.values()) {
    if (indexes.length < 2 || !indexes.some(index => base[index])) continue;
    const approvals = indexes.map(index => histories[index].filter(event => event.type === 'approve'));
    indexes.forEach((index, k) => {
      if (!base[index]) return;
      const mine = lastApproval[index] ? eventKey(lastApproval[index]) : null;
      let killer = null;
      approvals.forEach((list, j) => {
        if (j === k) return;
        const other = indexes[j];
        for (const event of list) {
          // Olaysız (eski) onay yalnız, hâlâ geçerli olaylı bir onay karşısında düşer.
          if (mine == null ? !(base[other] && lastApproval[other] && eventKey(event) === eventKey(lastApproval[other])) : eventKey(event) <= mine) continue;
          if (!killer || eventKey(event) < eventKey(killer)) killer = event;
        }
      });
      if (killer) killedBy.set(index, killer);
    });
  }
  out = out.map((item, index) => {
    if (!item) return item;
    const killer = killedBy.get(index), real = histories[index];
    const hadDerived = Array.isArray(item.history) && item.history.some(isDerived);
    const derived = [];
    if (killer) derived.push({ id: cleanId(`${DERIVED_PREFIX}x-${item.id}-${killer.id}`), type: 'unapprove', at: killer.at, by: killer.by, byName: killer.byName, round: killer.round, source: 'exclusive' });
    else if (lastApproval[index] && lastApproval[index].type === 'approve' && priceNumber(item.price) == null) {
      const offer = lastEventOf(real, OFFER_GROUP.types);
      if (offer && eventKey(offer) > eventKey(lastApproval[index])) derived.push({ id: cleanId(`${DERIVED_PREFIX}p-${item.id}-${offer.id}`), type: 'unapprove', at: offer.at, by: offer.by, byName: offer.byName, round: offer.round, source: 'merge' });
    }
    const approved = base[index] && !killer;
    if (!derived.length && !hadDerived && approved === Boolean(item.approved)) return item;
    return { ...item, approved, history: derived.length ? normalizeHistory([...real, ...derived]) : real };
  });
  return out;
}
/* BİRLEŞTİRİLMİŞ (ARŞİV) KAYNAĞA SONRADAN GELEN SATIR OLAYLARI (v2026-12-06, B6). Sahip iki talebi
   birleştirirken başka cihazda kaynak talebe girilen fiyat, arşivli kaynakta kalıyor ve hedefe hiç
   ulaşmıyordu. Kaynak satırın hedefte bilinmeyen gerçek olayları, hedefteki aynı kimlikli (yoksa aynı
   model × üretici hücresindeki etkin) satıra mergeLinePair kuralıyla iletilir. Birleştirmenin hedefte
   koruduğu değer kendi 'merge' olayıyla defterdedir (quotations-store.mergeRequests); bu yüzden yalnız
   gerçekten sonra gelen olay onu geçer. Birleşik kümenin fonksiyonudur: eşgüçlü, sıradan bağımsız. */
function forwardArchivedLines(requests) {
  const list = Array.isArray(requests) ? requests : [];
  if (!list.some(request => request && request.archived && request.mergedIntoId)) return list;
  const index = new Map(list.map((request, at) => [request && request.id, at]));
  let out = list;
  for (const source of list) {
    if (!source || !source.archived || !source.mergedIntoId || !index.has(source.mergedIntoId)) continue;
    const at = index.get(source.mergedIntoId), target = out[at];
    if (!target || target.archived || target.ownerId !== source.ownerId) continue;
    let items = Array.isArray(target.items) ? target.items : [], touched = false;
    for (const line of Array.isArray(source.items) ? source.items : []) {
      const real = realHistory(line && line.history);
      if (!real.length) continue;
      let k = items.findIndex(item => item.id === line.id);
      if (k < 0 && !line.removed) k = items.findIndex(item => !item.removed && item.modelKey === line.modelKey && manufacturerKey(item.manufacturer) === manufacturerKey(line.manufacturer));
      if (k < 0) continue;
      const known = new Set((items[k].history || []).map(event => event.id));
      if (real.every(event => known.has(event.id))) continue;
      const merged = mergeLinePair(items[k], { ...line, id: items[k].id });
      if (merged === items[k]) continue;
      if (!touched) { items = items.slice(); touched = true; }
      items[k] = merged;
    }
    if (!touched) continue;
    if (out === list) out = list.slice();
    out[at] = { ...target, items: normalizeLines(items) };
  }
  return out;
}
function mergeRequestCopies(a, b) {
  if (!a || typeof a !== 'object') return b;
  if (!b || typeof b !== 'object') return a;
  return applyStatus(applyRequestFieldGroups(mergeRequestContent(a, b), a, b), a, b);
}
function mergeRequestContent(a, b) {
  let newer = newerRequest(a, b);
  const other = newer === a ? b : a;
  /* Üreticisiz talebin bekleyen modelleri (request.models) yeni sürüm alanıdır.
     Alanı tanımayan eski sürüm kopyası (anahtar hiç yok) seçilirse modeller
     kaybolmasın: diğer kopyadakiler, satırı açılmamış olanlarla taşınır. */
  if (!Array.isArray(newer.models) && Array.isArray(other.models) && other.models.length) {
    const lined = new Set((Array.isArray(newer.items) ? newer.items : []).map(item => item && item.modelKey));
    newer = { ...newer, models: other.models.filter(model => model && !lined.has(model.modelKey)) };
  }
  const otherItems = new Map((Array.isArray(other.items) ? other.items : []).filter(item => item && item.id).map(item => [String(item.id), item]));
  const newerItems = Array.isArray(newer.items) ? newer.items : [];
  let changed = false, twins = 0;
  let items = newerItems.map(item => {
    const twin = item && otherItems.get(String(item.id));
    if (!twin) return item;
    twins++;
    const merged = mergeLinePair(item, twin);
    if (merged !== item) changed = true;
    return merged;
  });
  // Yalnız diğer kopyada olan satır, başka cihazın eşzamanlı eklemesidir.
  if (twins < otherItems.size) {
    const known = new Set(newerItems.filter(item => item && item.id).map(item => String(item.id)));
    for (const [id, item] of otherItems) if (!known.has(id)) items.push(item);
    changed = true;
  }
  // Hücre ve onay normalizasyonu yalnız birleşim bir şey değiştirdiyse çalışır: aksi hâlde sonuç
  // (zaten normalize edilmiş) yeni kopyadır. Seçim birleşik kümenin fonksiyonudur (bkz. normalizeLines).
  if (changed) items = normalizeLines(items);
  // Diğer kopyadaki üretici yalnız bir satır onu hâlâ kullanıyorsa eklenir (yeniden adlandırılan eski ad geri gelmez).
  const listed = new Set((Array.isArray(newer.manufacturers) ? newer.manufacturers : []).map(item => manufacturerKey(item && item.name)));
  let extraManufacturers = (Array.isArray(other.manufacturers) ? other.manufacturers : []).filter(item => { const key = manufacturerKey(item && item.name); return key && !listed.has(key); });
  if (extraManufacturers.length) {
    const used = new Set([...new Set(items.map(item => item && item.manufacturer))].map(manufacturerKey));
    extraManufacturers = extraManufacturers.filter(item => { const key = manufacturerKey(item.name); if (listed.has(key) || !used.has(key)) return false; listed.add(key); return true; });
  }
  const round = Math.max(positiveInt(newer.round, 1), positiveInt(other.round, 1));
  const otherRounds = Array.isArray(other.rounds) ? other.rounds : [];
  const rounds = otherRounds.length ? mergeRounds(newer.rounds, otherRounds) : normalizeRounds(newer.rounds);
  const roundsChanged = round !== positiveInt(newer.round, 1) || (otherRounds.length > 0 && JSON.stringify(rounds) !== JSON.stringify(normalizeRounds(newer.rounds)));
  // Bekleyen model yalnız azalır: birleşik kümede satırı açılan model listeden düşer.
  let models = newer.models;
  if (Array.isArray(newer.models) && newer.models.length) {
    const lined = new Set(items.map(item => item && item.modelKey));
    models = newer.models.filter(model => !(model && lined.has(model.modelKey)));
  }
  const modelsChanged = Array.isArray(newer.models) && models.length !== newer.models.length;
  if (!changed && !extraManufacturers.length && !roundsChanged && !modelsChanged) return newer;
  const out = { ...newer, items, round, rounds };
  if (extraManufacturers.length) out.manufacturers = [...(Array.isArray(newer.manufacturers) ? newer.manufacturers : []), ...extraManufacturers];
  if (Array.isArray(newer.models)) out.models = models;
  return out;
}

module.exports = {
  MAX_HISTORY, MAX_ROUNDS, EVENT_TYPES,
  priceNumber, samePrice, normalizeEvent, normalizeHistory, unionHistory, normalizeRounds,
  makeEvent, lineEvents, applyLineChange, effectiveHistory, mergeRequestCopies, newerRequest, statusStamp, isoStamp,
  mergeLinePair, applyEventState, realHistory, forwardArchivedLines, DERIVED_PREFIX,
};
