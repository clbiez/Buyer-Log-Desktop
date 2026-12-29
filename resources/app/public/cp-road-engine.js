/* Buyer Log — CP Yol görünümü saf motoru (2026-12-18).
 *
 * Siparişin uçtan uca yolu: Dummy PO → OPD → LD / Artwork / Fit / Kumaş /
 * Aksesuar / PPS / GS onayları → Üretim → Final inspection → Ex-Factory →
 * Yükleme onayı → Handover → Antrepo → Model Bütçe (MB) / Retail.
 *
 * Üç kaynak tek yolda birleşir:
 *  - Sistem tarihleri (OPD, Ex-F., yükleme onayı, handover, antrepo, retail):
 *    CP satırından okunur, burada değiştirilmez.
 *  - PLM numune kanıtı (PPS / Artwork / S-Off / Kritik numune): yalnız gerçek
 *    talep varsa kanıttır; talep yoksa "onay yok" DEMEK DEĞİLDİR.
 *  - Elle girilen kilometre taşları (ekip ortak, cp-order 'milestones' alanı):
 *    PLM kanıtının önüne geçer. Her taş ayrı alt alandır; iki kişinin farklı
 *    taşları aynı anda düzenlemesi çakışmaz.
 *
 * Plan hedefi (T&A şablonu): taş başına çapa (Ex-F. ya da OPD) + gün ofseti.
 * Hedef tatil / haftalık tatil / kapanış gününe düşerse önceki iş gününe
 * alınır (Ex-F. uyarısıyla aynı yön: güvenli taraf). Siparişe özel hedef
 * elle girilirse şablonun önüne geçer.
 *
 * SAF: DOM yok, fetch yok, saat yok (today girdi), AI yok. Sunucu (doğrulama)
 * ve istemci (çizim) aynı kuralı kullanır.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BLCpRoad = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  const DAY_MS = 86400000;
  const LIMITS = Object.freeze({ note: 300, label: 40, offset: 400, shiftDays: 30, history: 6, lostDays: 365 });

  /* Elle düzenlenebilen taşlar. Sıra ve kimlikler SABİTTİR: ortak kayıtta
     alt alan kimliğidir (server/lib/local-db.js COMPOSITE_FIELDS). Yeni taş
     sona eklenir; kimlik yeniden adlandırılmaz. */
  const MANUAL_IDS = Object.freeze(['dummyPo', 'ld', 'fabric', 'trims', 'artwork', 'fit', 'pps', 'gs', 'production', 'inspection', 'closure', 'custom1', 'custom2', 'custom3', 'lost1', 'lost2', 'lost3', 'lost4', 'lost5']);
  const CUSTOM_IDS = Object.freeze(['custom1', 'custom2', 'custom3']);
  /* Kayıp zaman: sürecin kaybettiği tarih aralığı yolda kırmızı boyanır.
     Fabrika kapanışından farkı: hedef hesabını kaydırmaz; isteğe bağlı olarak bir sürece bağlanır. */
  const LOST_IDS = Object.freeze(['lost1', 'lost2', 'lost3', 'lost4', 'lost5']);

  /* type: approval (onay/red/yorum) | inspection (geçti/kaldı) | event (gerçekleşti) | period (başlangıç–bitiş)
     source: manual | system | plm (+manual: PLM kanıtı, elle girilen kayıt öne geçer) */
  const CATALOG = Object.freeze([
    { id: 'dummyPo', phase: 'production', type: 'event', source: 'manual', label: { tr: 'Dummy PO', en: 'Dummy PO' }, short: { tr: 'Dummy PO', en: 'Dummy PO' } },
    { id: 'opd', phase: 'production', type: 'event', source: 'system', label: { tr: 'Sipariş açılışı (OPD)', en: 'Order placement (OPD)' }, short: { tr: 'OPD', en: 'OPD' } },
    { id: 'ld', phase: 'production', type: 'approval', source: 'manual', label: { tr: 'LD onayı', en: 'Lab dip approval' }, short: { tr: 'LD', en: 'LD' } },
    { id: 'artwork', phase: 'production', type: 'approval', source: 'plm', plm: 'artwork', label: { tr: 'Artwork onayı', en: 'Artwork approval' }, short: { tr: 'Artwork', en: 'Artwork' } },
    { id: 'fit', phase: 'production', type: 'approval', source: 'manual', label: { tr: 'Fit onayı', en: 'Fit approval' }, short: { tr: 'Fit', en: 'Fit' } },
    { id: 'criticalSample', phase: 'production', type: 'approval', source: 'plm', plm: 'criticalSample', plmOnly: true, label: { tr: 'Kritik numune', en: 'Critical sample' }, short: { tr: 'Kritik', en: 'Critical' } },
    { id: 'fabric', phase: 'production', type: 'approval', source: 'manual', label: { tr: 'Kumaş onayı', en: 'Fabric approval' }, short: { tr: 'Kumaş', en: 'Fabric' } },
    { id: 'trims', phase: 'production', type: 'approval', source: 'manual', label: { tr: 'Aksesuar onayı', en: 'Trims approval' }, short: { tr: 'Aksesuar', en: 'Trims' } },
    { id: 'soff', phase: 'production', type: 'approval', source: 'plm', plm: 'soff', plmOnly: true, label: { tr: 'S-Off', en: 'S-Off' }, short: { tr: 'S-Off', en: 'S-Off' } },
    { id: 'pps', phase: 'production', type: 'approval', source: 'plm', plm: 'pps', label: { tr: 'PPS onayı', en: 'PPS approval' }, short: { tr: 'PPS', en: 'PPS' } },
    { id: 'gs', phase: 'production', type: 'approval', source: 'manual', label: { tr: 'GS onayı', en: 'GS approval' }, short: { tr: 'GS', en: 'GS' } },
    { id: 'production', phase: 'production', type: 'event', source: 'manual', label: { tr: 'Üretim başlangıcı', en: 'Production start' }, short: { tr: 'Üretim', en: 'Prod.' } },
    { id: 'inspection', phase: 'production', type: 'inspection', source: 'manual', label: { tr: 'Final inspection', en: 'Final inspection' }, short: { tr: 'Final', en: 'Final' } },
    { id: 'exFactory', phase: 'production', type: 'event', source: 'system', label: { tr: 'Ex-Factory', en: 'Ex-Factory' }, short: { tr: 'Ex-F.', en: 'Ex-F.' } },
    { id: 'loading', phase: 'logistics', type: 'event', source: 'system', label: { tr: 'Yükleme onayı', en: 'Loading approval' }, short: { tr: 'Yükleme', en: 'Loading' } },
    { id: 'handover', phase: 'logistics', type: 'event', source: 'system', label: { tr: 'Handover', en: 'Handover' }, short: { tr: 'Handover', en: 'Handover' } },
    { id: 'arrival', phase: 'logistics', type: 'event', source: 'system', label: { tr: 'Antrepo', en: 'Warehouse' }, short: { tr: 'Antrepo', en: 'Warehouse' } },
    { id: 'inStore', phase: 'sales', type: 'event', source: 'system', label: { tr: 'Model Bütçe', en: 'MB' }, short: { tr: 'MB', en: 'MB' } },
    { id: 'retail', phase: 'sales', type: 'event', source: 'system', label: { tr: 'Retail', en: 'Retail' }, short: { tr: 'Retail', en: 'Retail' } },
    { id: 'closure', phase: 'production', type: 'period', source: 'manual', label: { tr: 'Fabrika kapanışı', en: 'Factory closure' }, short: { tr: 'Kapanış', en: 'Closure' } },
    { id: 'custom1', phase: 'production', type: 'event', source: 'manual', custom: true, label: { tr: 'Diğer olay 1', en: 'Other event 1' }, short: { tr: 'Olay', en: 'Event' } },
    { id: 'custom2', phase: 'production', type: 'event', source: 'manual', custom: true, label: { tr: 'Diğer olay 2', en: 'Other event 2' }, short: { tr: 'Olay', en: 'Event' } },
    { id: 'custom3', phase: 'production', type: 'event', source: 'manual', custom: true, label: { tr: 'Diğer olay 3', en: 'Other event 3' }, short: { tr: 'Olay', en: 'Event' } },
    ...LOST_IDS.map(id => ({ id, phase: 'production', type: 'period', source: 'manual', lost: true, label: { tr: 'Kayıp zaman', en: 'Lost time' }, short: { tr: 'Kayıp zaman', en: 'Lost time' } })),
  ].map(item => Object.freeze({ ...item, editable: MANUAL_IDS.includes(item.id) })));
  const BY_ID = Object.freeze(Object.fromEntries(CATALOG.map(item => [item.id, item])));

  // İlk kaydın kimliği sabittir. Tekrarın sıra numarası tarihten ve diğer kayıtların
  // silinmesinden bağımsızdır. Serbest metin hiçbir zaman ortak alan anahtarı olmaz.
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const CUSTOM_ID = /^custom[1-9]\d{0,5}$/;
  const LOST_ID = /^lost[1-9]\d{0,5}$/;
  function itemFor(id) {
    if (typeof id !== 'string' || id.length > 24) return null;
    if (own(BY_ID, id)) return BY_ID[id];
    if (LOST_ID.test(id)) return { ...BY_ID.lost1, id };
    const match = /^([a-zA-Z]+\d*)_([1-9]\d{0,5})$/.exec(id);
    const baseId = match ? match[1] : id;
    const base = CUSTOM_ID.test(baseId) ? BY_ID.custom1 : own(BY_ID, baseId) && BY_ID[baseId];
    if (!base || !base.editable || base.lost || (match && match[2] === '1')) return null;
    return { ...base, id, baseId, number: match ? Number(match[2]) : 1, plm: null, source: 'manual' };
  }
  function isManualId(id) {
    return own(BY_ID, id) ? BY_ID[id].editable : !!itemFor(id);
  }
  const labelKey = name => text(name, LIMITS.label).normalize('NFC').toLowerCase();
  // Menüyü oluştururken her etiket için siparişi tekrar tarama. PLM kanıtı
  // ve kayıp zamanın bağlı olduğu eski adım da kendi numarasını korur.
  function additions(entries, milestones = []) {
    const counts = new Map(), names = new Map();
    let lastCustom = 0;
    function reserve(id, label) {
      const item = itemFor(id);
      if (!item?.editable || item.lost) return;
      const base = item.baseId || id;
      counts.set(base, Math.max(counts.get(base) || 0, item.number || 1));
      if (item.custom) {
        lastCustom = Math.max(lastCustom, Number(base.slice(6)));
        if (label) names.set(labelKey(label), base);
      }
    }
    for (const [id, entry] of Object.entries(entries)) {
      reserve(id, entry.label);
      if (entry.process) reserve(entry.process);
    }
    for (const m of milestones) if (m.source === 'plm') reserve(m.id);
    function nextId(base) {
      const last = counts.get(base) || 0;
      return last ? base + '_' + (last + 1) : base;
    }
    function nextCustomId(label) {
      const base = names.get(labelKey(label));
      return base ? nextId(base) : 'custom' + (lastCustom + 1);
    }
    return { nextId, nextCustomId };
  }

  const STATUSES = Object.freeze({
    approval: ['done', 'failed', 'open'],
    inspection: ['done', 'failed', 'open'],
    event: ['done', 'failed', 'open'],
    period: [],
  });
  const PROCESS_STATUSES = Object.freeze(['start', 'open', 'done', 'failed']);
  const PROCESS_LABELS = Object.freeze({
    start: { tr: 'Başlangıç', en: 'Start' },
    open: { tr: 'Devam Etmekte', en: 'In progress' },
    done: { tr: 'Bitiş', en: 'End' },
    failed: { tr: 'Reddedildi', en: 'Rejected' },
  });
  const STATUS_LABELS = Object.freeze({
    approval: PROCESS_LABELS,
    inspection: PROCESS_LABELS,
    event: PROCESS_LABELS,
    period: {},
  });

  // Başlangıç, yalnız başlangıç tarihiyle saklanır. Açık seçimi 'open' olarak ayrışır.
  function processStatus(entry) {
    if (entry.status === 'open' || entry.status === 'failed') return entry.status;
    if (entry.date || entry.status === 'done') return 'done';
    return entry.start ? 'start' : '';
  }

  /* T&A şablonu: taş → {anchor, offset}. Değerler EKİP KURALIDIR ve Moderatör
     yayımıyla dağılır; buradakiler yalnız ilk açılış örneğidir. */
  const ANCHORS = Object.freeze(['exFactory', 'opd']);
  const TEMPLATE_IDS = Object.freeze(['dummyPo', 'ld', 'artwork', 'fit', 'fabric', 'trims', 'pps', 'gs', 'production', 'inspection']);
  const DEFAULT_TEMPLATE = Object.freeze({
    items: Object.freeze({
      ld: Object.freeze({ anchor: 'exFactory', offset: -75 }),
      artwork: Object.freeze({ anchor: 'exFactory', offset: -60 }),
      fit: Object.freeze({ anchor: 'exFactory', offset: -60 }),
      fabric: Object.freeze({ anchor: 'exFactory', offset: -45 }),
      trims: Object.freeze({ anchor: 'exFactory', offset: -40 }),
      production: Object.freeze({ anchor: 'exFactory', offset: -30 }),
      pps: Object.freeze({ anchor: 'exFactory', offset: -21 }),
      gs: Object.freeze({ anchor: 'exFactory', offset: -14 }),
      inspection: Object.freeze({ anchor: 'exFactory', offset: -3 }),
    }),
    shiftToWorkday: true,
  });

  /* ---------- tarih yardımcıları (UTC gün sırası; saat dilimi etkisiz) ---------- */
  const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  function isoDate(value) {
    if (value == null || value === '') return '';
    if (value instanceof Date) {
      if (!Number.isFinite(value.getTime())) return '';
      return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    }
    const text = String(value).trim().slice(0, 10);
    const m = ISO_RE.exec(text);
    if (!m) return '';
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const d = new Date(t);
    return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? text : '';
  }
  function ordinal(iso) { const d = isoDate(iso); return d ? Math.round(Date.parse(d + 'T00:00:00Z') / DAY_MS) : null; }
  function fromOrdinal(n) { return Number.isFinite(n) ? new Date(n * DAY_MS).toISOString().slice(0, 10) : ''; }
  function addDays(iso, days) { const n = ordinal(iso); return n == null ? '' : fromOrdinal(n + days); }
  function diffDays(a, b) { const x = ordinal(a), y = ordinal(b); return x == null || y == null ? null : x - y; }
  const text = (value, max) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
  const T = (pair, lang) => (pair ? (lang === 'en' ? pair.en : pair.tr) : '');

  /* ---------- elle girilen taş: doğrulama ---------- */
  function statusLabel(id, status, lang) {
    const item = itemFor(id);
    return item ? T(STATUS_LABELS[item.type][status], lang) : '';
  }
  function entryLabel(id, entry, lang, short = false) {
    const item = itemFor(id);
    if (!item) return String(id || '');
    const name = item.custom && entry && text(entry.label, LIMITS.label);
    const label = name || T(short || item.number > 1 ? item.short : item.label, lang);
    return item.number > 1 ? item.number + '. ' + label : label;
  }

  /* raw → {ok, value, errors}. value null = kayıt silinir (hiç bilgi yok).
     Yazar ve zaman damgası çağıranın işidir (sunucu oturumdan yazar). */
  function validateEntry(id, raw) {
    const item = itemFor(id);
    const errors = [];
    const err = (code, tr, en) => errors.push({ code, tr, en });
    if (!item || !item.editable) { err('MILESTONE_UNKNOWN', 'Bilinmeyen kilometre taşı.', 'Unknown milestone.'); return { ok: false, value: null, errors }; }
    if (raw == null) return { ok: true, value: null, errors };
    if (typeof raw !== 'object' || Array.isArray(raw)) { err('MILESTONE_INVALID', 'Kilometre taşı kaydı geçersiz.', 'Invalid milestone record.'); return { ok: false, value: null, errors }; }
    const value = {};
    const dateField = (key, label) => {
      if (raw[key] == null || raw[key] === '') return '';
      const iso = isoDate(raw[key]);
      if (!iso) err('MILESTONE_DATE_INVALID', `${label.tr} tarihi geçersiz.`, `${label.en} date is invalid.`);
      return iso;
    };
    // Tek tarihli eski taşlarda date gerçekleşen günü tutar. Aralık eklendiğinde
    // aynı alan bitiştir. Kapanış ve kayıp zamanın date / until biçimi değişmez.
    const start = item.type === 'period' ? '' : dateField('start', { tr: 'Başlangıç', en: 'Start' });
    const date = dateField('date', { tr: 'Gerçekleşen', en: 'Actual' });
    if (start && date && date < start) err('MILESTONE_PERIOD_ORDER', 'Bitiş başlangıçtan önce olamaz.', 'The end cannot be before the start.');
    const target = item.type === 'period' ? '' : dateField('target', { tr: 'Hedef', en: 'Target' });
    const until = item.type === 'period' ? dateField('until', { tr: 'Bitiş', en: 'End' }) : '';
    const status = text(raw.status, 12);
    const note = text(raw.note, LIMITS.note);
    const label = item.custom ? text(raw.label, LIMITS.label) : '';
    // Kayıp zamanın bağlı olduğu süreç: dönem olmayan bir taş kimliği (boş = genel).
    const process = item.lost ? text(raw.process, 24) : '';
    const linked = process && itemFor(process);
    if (process && (!linked || linked.type === 'period')) err('MILESTONE_PROCESS_INVALID', 'Kayıp zamanın süreci geçersiz.', 'The process of the lost time is not valid.');
    if (status && !STATUSES[item.type].includes(status)) err('MILESTONE_STATUS_INVALID', 'Durum bu kilometre taşı için geçersiz.', 'Status is not valid for this milestone.');
    if ((status === 'done' || status === 'failed') && !date) err('MILESTONE_DATE_REQUIRED', 'Bitiş tarihini girin.', 'Enter the end date.');
    if (start && date && status === 'open') err('MILESTONE_OPEN_END', 'Devam eden süreçte bitiş tarihini boş bırakın.', 'Leave End blank for a process in progress.');
    if (item.type === 'period' && item.lost) {
      if (!(date && until) && (date || until || process || note)) err('MILESTONE_PERIOD_INCOMPLETE', 'Kayıp zaman için başlangıç ve bitiş girin.', 'Enter a start and an end for the lost time.');
      if (date && until && until < date) err('MILESTONE_PERIOD_ORDER', 'Bitiş başlangıçtan önce olamaz.', 'The end cannot be before the start.');
      if (date && until && diffDays(until, date) > LIMITS.lostDays) err('MILESTONE_PERIOD_LONG', `Kayıp zaman en çok ${LIMITS.lostDays} gün olabilir.`, `Lost time can last at most ${LIMITS.lostDays} days.`);
    } else if (item.type === 'period') {
      if ((date || until) && !(date && until)) err('MILESTONE_PERIOD_INCOMPLETE', 'Kapanış için başlangıç ve bitiş girin.', 'Enter a start and an end for the closure.');
      if (date && until && until < date) err('MILESTONE_PERIOD_ORDER', 'Bitiş başlangıçtan önce olamaz.', 'The end cannot be before the start.');
      if (date && until && diffDays(until, date) > 120) err('MILESTONE_PERIOD_LONG', 'Kapanış en çok 120 gün olabilir.', 'A closure can last at most 120 days.');
    }
    if (item.custom && (start || date || target || status || note) && !label) err('MILESTONE_LABEL_REQUIRED', 'Diğer olay için kısa bir ad girin.', 'Enter a short name for the other event.');
    if (errors.length) return { ok: false, value: null, errors };
    if (start) value.start = start;
    if (date) value.date = date;
    if (until) value.until = until;
    if (target) value.target = target;
    if (status) value.status = status;
    if (note) value.note = note;
    if (label) value.label = label;
    if (process) value.process = process;
    if (!value.start && !value.date && !value.target && !value.status && !value.note) return { ok: true, value: null, errors };
    return { ok: true, value, errors };
  }

  /* Kayıtlı değeri okurken: bilinmeyen anahtar ve geçersiz kayıt düşer (eski
     sürüm / elle bozulmuş veri çizimi kırmaz). Damga alanları korunur. */
  function normalizeEntries(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const id of Object.keys(raw)) {
      const check = validateEntry(id, raw[id]);
      if (!check.ok || !check.value) continue;
      const stamp = raw[id] || {};
      out[id] = { ...check.value, ...stampOf(stamp) };
    }
    return out;
  }
  function stampOf(raw) {
    const out = {};
    const by = text(raw && raw.by, 80), byName = text(raw && raw.byName, 120), at = text(raw && raw.at, 40);
    if (by) out.by = by;
    if (byName) out.byName = byName;
    if (at && Number.isFinite(Date.parse(at))) out.at = at;
    if (Array.isArray(raw && raw.history)) {
      const history = raw.history.map(item => {
        const start = isoDate(item && item.start);
        return { ...(start ? { start } : {}), status: text(item && item.status, 12), date: isoDate(item && item.date), note: text(item && item.note, LIMITS.note), byName: text(item && item.byName, 120), at: text(item && item.at, 40) };
      })
        .filter(item => item.start || item.status || item.date || item.note).slice(-LIMITS.history);
      if (history.length) out.history = history;
    }
    return out;
  }

  /* Sunucu yazımı: önceki kayda göre yeni kayıt (damga + kısa geçmiş).
     Durum/tarih değiştiyse önceki hâl geçmişe eklenir (ör. inspection önce
     kaldı, sonra geçti: iki olay da görünür). */
  function stampEntry(previous, value, actor, nowIso) {
    if (!value) return null;
    const prev = previous && typeof previous === 'object' ? previous : null;
    const out = { ...value };
    const by = actor && actor.id != null ? text(actor.id, 80) : '';
    const byName = actor && actor.name != null ? text(actor.name, 120) : '';
    if (by) out.by = by;
    if (byName) out.byName = byName;
    out.at = text(nowIso, 40);
    let history = prev && Array.isArray(prev.history) ? prev.history.slice() : [];
    const changed = prev && (prev.start || prev.status || prev.date) && (prev.start !== value.start || prev.status !== value.status || prev.date !== value.date);
    if (changed) history.push({ ...(prev.start ? { start: prev.start } : {}), status: prev.status || '', date: prev.date || '', note: prev.note || '', byName: prev.byName || '', at: prev.at || '' });
    history = history.slice(-LIMITS.history);
    if (history.length) out.history = history;
    return out;
  }

  /* ---------- T&A şablonu ---------- */
  function validateTemplate(raw) {
    const errors = [];
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
    if (!source) return { ok: false, errors: [{ code: 'TEMPLATE_INVALID', tr: 'Şablon geçersiz.', en: 'Invalid template.' }] };
    const items = source.items && typeof source.items === 'object' && !Array.isArray(source.items) ? source.items : {};
    for (const [id, item] of Object.entries(items)) {
      if (!TEMPLATE_IDS.includes(id)) { errors.push({ code: 'TEMPLATE_MILESTONE_UNKNOWN', tr: `Bilinmeyen taş: ${id}`, en: `Unknown milestone: ${id}` }); continue; }
      if (item == null) continue;
      if (typeof item !== 'object' || !ANCHORS.includes(item.anchor)) errors.push({ code: 'TEMPLATE_ANCHOR_INVALID', tr: `${T(BY_ID[id].label, 'tr')}: çapa Ex-Factory ya da OPD olmalı.`, en: `${T(BY_ID[id].label, 'en')}: anchor must be Ex-Factory or OPD.` });
      const offset = Number(item && item.offset);
      if (!Number.isInteger(offset) || Math.abs(offset) > LIMITS.offset) errors.push({ code: 'TEMPLATE_OFFSET_INVALID', tr: `${T(BY_ID[id].label, 'tr')}: gün ofseti −${LIMITS.offset} ile +${LIMITS.offset} arasında tam sayı olmalı.`, en: `${T(BY_ID[id].label, 'en')}: the day offset must be a whole number between −${LIMITS.offset} and +${LIMITS.offset}.` });
    }
    if ('showPlm' in source && typeof source.showPlm !== 'boolean') errors.push({ code: 'TEMPLATE_OPTION_INVALID', tr: 'PLM numune seçimi açık ya da kapalı olmalı.', en: 'The PLM sample option must be on or off.' });
    return { ok: !errors.length, errors };
  }
  /* null/eksik → örnek şablon. Kayıtlı şablonda bir taşın null olması "hedef yok" demektir. */
  function normalizeTemplate(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
    if (!source) return { items: { ...DEFAULT_TEMPLATE.items }, shiftToWorkday: true, showPlm: true };
    const items = {};
    const rawItems = source.items && typeof source.items === 'object' && !Array.isArray(source.items) ? source.items : {};
    for (const id of TEMPLATE_IDS) {
      const item = rawItems[id];
      if (!item || typeof item !== 'object' || !ANCHORS.includes(item.anchor)) continue;
      const offset = Number(item.offset);
      if (!Number.isInteger(offset) || Math.abs(offset) > LIMITS.offset) continue;
      items[id] = { anchor: item.anchor, offset };
    }
    // showPlm: PLM numune kanıtı (Kritik, S-Off, PLM onay tarihleri) yolda gösterilir; ekip kapatabilir.
    return { items, shiftToWorkday: source.shiftToWorkday !== false, showPlm: source.showPlm !== false };
  }

  /* Hedef tarih: elle girilen hedef > şablon. calendar.isOff(iso) → null | {level,label}.
     Şablon hedefi çalışılmayan güne düşerse önceki iş gününe alınır. */
  function targetFor(id, facts, template, entry, calendar) {
    const manual = entry && isoDate(entry.target);
    if (manual) return { date: manual, source: 'manual', shiftedFrom: '', shiftReason: null };
    const rule = template && template.items && template.items[id];
    if (!rule) return null;
    return ruleTarget(rule, facts, template.shiftToWorkday !== false, calendar);
  }
  // Kural hedefi (şablon taşı ya da kişisel checklist): çapa + gün; çalışılmayan güne düşerse önceki iş günü.
  function ruleTarget(rule, facts, shift, calendar) {
    const anchor = isoDate(facts && facts[rule.anchor]);
    if (!anchor) return null;
    let date = addDays(anchor, rule.offset), shiftedFrom = '', shiftReason = null;
    const off = calendar && typeof calendar.isOff === 'function' ? calendar.isOff : null;
    if (off && shift) {
      let reason = off(date);
      if (reason) {
        shiftedFrom = date; shiftReason = reason;
        for (let step = 0; step < LIMITS.shiftDays && reason; step++) { date = addDays(date, -1); reason = off(date); }
        if (reason) { date = shiftedFrom; shiftedFrom = ''; shiftReason = null; }
      }
    }
    return { date, source: 'template', anchor: rule.anchor, offset: rule.offset, shiftedFrom, shiftReason };
  }

  /* ---------- yol ---------- */
  /* input: {facts, entries, plm, template, today, calendar, stage}
     stage: satırın operasyon aşaması (BLBusinessRules.operationalStageOf(STATUS); yükleme onayı verilmiş
     üretim bakiyesi 'LOADING_APPROVAL'). Boş/bilinmiyorsa plan tarihinden gerçekleşme çıkarılmaz.
     facts: {opd, exFactory, originalExFactory, loading, handover, arrival, entry, inStore, retail} (ISO ya da Date)
     plm: BLPlmSampleRequestsEngine.summarizeMilestones çıktısı (milestone → {state, date, ...}) ya da null
     Dönüş: {milestones, periods, summary, span} */
  function buildRoad(input) {
    const source = input || {};
    const facts = {};
    for (const key of ['opd', 'exFactory', 'originalExFactory', 'loading', 'handover', 'arrival', 'entry', 'inStore', 'retail']) facts[key] = isoDate(source.facts && source.facts[key]);
    const entries = normalizeEntries(source.entries);
    const template = normalizeTemplate(source.template === undefined ? null : source.template);
    const plm = template.showPlm && source.plm && typeof source.plm === 'object' ? source.plm : {};
    const today = isoDate(source.today);
    const calendar = source.calendar || null;
    const stage = String(source.stage == null ? '' : source.stage).trim().toUpperCase();
    const milestones = [], periods = [];
    let catalog = CATALOG;
    for (const id of Object.keys(entries)) {
      if (own(BY_ID, id)) continue;
      if (catalog === CATALOG) catalog = CATALOG.slice();
      catalog.push(itemFor(id));
    }
    for (const item of catalog) {
      if (item.type === 'period') {
        const entry = entries[item.id];
        if (entry && entry.date && entry.until) periods.push({ id: item.id, kind: item.lost ? 'lost' : 'closure', from: entry.date, to: entry.until, days: diffDays(entry.until, entry.date) + 1, process: entry.process || '', note: entry.note || '', byName: entry.byName || '', at: entry.at || '', source: 'manual' });
        continue;
      }
      if (item.source === 'system') { const m = systemMilestone(item, facts, today, stage); if (m) milestones.push(m); continue; }
      const entry = entries[item.id] || null;
      const evidence = item.plm && plm[item.plm] && typeof plm[item.plm] === 'object' ? plm[item.plm] : null;
      if (item.plmOnly && !evidence) continue;
      const target = item.plmOnly ? null : targetFor(item.id, facts, template, entry, calendar);
      const m = trackedMilestone(item, entry, evidence, target, today);
      if (m) milestones.push(m);
    }
    milestones.push(...checklistMilestones(source.checklists, facts, template, calendar, today));
    settleUntracked(milestones);

    const points = [];
    for (const m of milestones) {
      if (m.date) points.push(m.date);
      if (m.target && m.target.date) points.push(m.target.date);
      if (m.interval) points.push(m.interval.from, m.interval.to);
    }
    for (const p of periods) points.push(p.from, p.to);
    if (facts.originalExFactory) points.push(facts.originalExFactory);
    if (today) points.push(today);
    points.sort();
    const summary = summarize(milestones, facts, today, entries);
    summary.lostDays = lostDays(periods);
    return { milestones, periods, summary, span: points.length ? { min: points[0], max: points[points.length - 1] } : null };
  }

  /* Kişisel checklist'ler (public/order-checklists.js; tanım ve ilerleme kullanıcınındır): siparişe
     uyan checklist, kişisel T&A kuralı varsa hedefiyle, tamamlandıysa tamamlandığı günde taş olur.
     Kuralı olmayan açık checklist'in tarihi yoktur: yolda yer almaz. Kimlik "chk:<id>". */
  const CHECKLIST_ID_RE = /^chk_[a-z0-9]{1,24}$/;
  function checklistRule(rule) {
    if (!rule || typeof rule !== 'object' || !ANCHORS.includes(rule.anchor)) return null;
    const offset = Number(rule.offset);
    return Number.isInteger(offset) && Math.abs(offset) <= LIMITS.offset ? { anchor: rule.anchor, offset } : null;
  }
  function checklistMilestones(list, facts, template, calendar, today) {
    const out = [];
    for (const c of Array.isArray(list) ? list : []) {
      const name = String(c && c.name || '').trim().slice(0, 60);
      if (!c || !CHECKLIST_ID_RE.test(String(c.id)) || !name) continue;
      const rule = checklistRule(c.rule);
      const target = rule ? ruleTarget(rule, facts, template.shiftToWorkday !== false, calendar) : null;
      const done = c.state === 'done', date = done ? isoDate(c.doneAt) : '';
      if (!date && !(target && target.date)) continue;
      const total = Math.max(1, Number(c.total) || 1), count = Math.max(0, Math.min(total, Number(c.done) || 0));
      const note = c.state === 'progress' ? [`${count}/${total}`, String(c.lastStep || '').trim()].filter(Boolean).join(' · ') : '';
      const status = done ? 'done' : c.state === 'progress' ? 'open' : 'pending';
      out.push(finish({ id: 'chk:' + c.id, phase: null, type: 'checklist', source: 'checklist', editable: false, label: name, target, date, status, note, byName: '', at: '', history: [] }, today));
    }
    return out;
  }

  /* Alarm yorgunluğunu önler: sonraki bir sistem adımı (ör. Ex-F.) gerçekleştiyse, ondan
     önceki ve hiç kaydı olmayan (yalnız şablon hedefi olan) taş "gecikmiş" değil "kayıt yok"tur.
     Elle açık bırakılan ya da PLM'de açık görünen taş bilerek izlendiği için gecikmiş kalır. */
  function settleUntracked(milestones) {
    const index = id => CATALOG.findIndex(item => item.id === id);
    let reached = -1;
    for (const m of milestones) if (m.source === 'system' && m.status === 'done') reached = Math.max(reached, index(m.id));
    if (reached < 0) return;
    for (const m of milestones) {
      if (m.source !== 'template' || !m.overdue || index(m.id) >= reached) continue;
      delete m.overdue;
      m.status = 'unrecorded'; m.tone = 'muted'; m.delta = null;
    }
  }

  /* Plan tarihi kanıt değildir. before: süreç henüz bu aşamaya gelmedi, after: statü
     gerçekleşmeyi doğruluyor. Diğer durumlarda geçen tarihin sonucu belirsizdir.
     Depoda ve Retaile Aktarım Bekleniyor antrepo girişini doğrular. CP'deki Retail
     ve MB tarihleri ise hedeftir; antrepo girişi Retail'e aktarım veya mağaza girişi değildir. */
  const SALES_TARGET = Object.freeze({
    before: ['PRODUCTION', 'LOADING_APPROVAL', 'LOADING', 'IN_TRANSIT', 'CUSTOMS', 'AWAITING_RETAIL_TRANSFER'],
    after: [],
  });
  const STAGE_FACTS = Object.freeze({
    exFactory: Object.freeze({ before: ['PRODUCTION'], after: ['LOADING_APPROVAL', 'IN_TRANSIT', 'CUSTOMS', 'IN_WAREHOUSE', 'AWAITING_RETAIL_TRANSFER', 'SHORTAGE'] }),
    handover: Object.freeze({ before: ['PRODUCTION', 'LOADING_APPROVAL'], after: ['IN_TRANSIT', 'CUSTOMS', 'IN_WAREHOUSE', 'AWAITING_RETAIL_TRANSFER'] }),
    arrival: Object.freeze({ before: ['PRODUCTION', 'LOADING_APPROVAL', 'LOADING', 'IN_TRANSIT', 'CUSTOMS'], after: ['IN_WAREHOUSE', 'AWAITING_RETAIL_TRANSFER'] }),
    retail: SALES_TARGET,
    inStore: SALES_TARGET,
  });
  function stageReached(id, stage) {
    const rule = STAGE_FACTS[id];
    if (!rule || !stage) return null;
    if (rule.after.includes(stage)) return true;
    if (rule.before.includes(stage)) return false;
    return null;
  }
  function systemStatus(id, date, today, stage) {
    // OPD ve Buying Son Onay kayıt tarihleridir. Üretimde kalan bakiyeye önceki
    // parsiyelin onayını taşımayız (business-rules.loadingApprovalBalanceStatus).
    if (id === 'opd' || (id === 'loading' && stage !== 'PRODUCTION')) {
      return today && date <= today ? 'done' : 'planned';
    }
    if (id === 'exFactory' && stage === 'LOADING_APPROVAL' && (!today || date > today)) return 'planned';
    const reached = stageReached(id, stage);
    if (reached === true) return 'done';
    if (!today || date >= today) return 'planned';
    return reached === false ? 'overdue' : 'unconfirmed';
  }
  function systemMilestone(item, facts, today, stage) {
    // Yalnız varmış birincil parsiyelin gerçekleşen antrepo girişi tahminin önüne geçer.
    const entry = item.id === 'arrival' && facts.entry && today && facts.entry <= today && stageReached('arrival', stage);
    const date = entry ? facts.entry : facts[item.id];
    if (!date) return null;
    const status = systemStatus(item.id, date, today, stage);
    const out = { id: item.id, phase: item.phase, type: item.type, source: 'system', editable: false, date, target: null, status, tone: 'muted', delta: null, note: '' };
    if (status === 'done' && ((item.id === 'arrival' && !entry) || (today && date > today))) out.statusOnly = true;
    // Orijinal Ex-F. ile karşılaştırma (revizyon): görünümde "Hedef" değil "Original Ex-Factory" diye yazılır
    // (ürün sahibi 2026-12-19); target.source === 'original'.
    if (item.id === 'exFactory' && facts.originalExFactory && facts.originalExFactory !== date) {
      out.target = { date: facts.originalExFactory, source: 'original' };
      out.delta = diffDays(date, facts.originalExFactory);
      out.tone = out.delta > 0 ? 'late' : 'early';
    }
    if (item.id === 'arrival' && facts.retail) {
      out.target = { date: facts.retail, source: 'retail' };
      out.delta = diffDays(date, facts.retail);
      out.tone = out.delta > 0 ? 'late' : 'ok';
    }
    // Tarihi geçmiş ama aşaması gelmemiş: gecikmiş (kaç gün geçtiği ayrı; delta orijinal Ex-F./retail farkıdır).
    if (status === 'overdue') { out.overdue = true; out.overdueDays = diffDays(today, date); out.tone = 'late'; }
    if (status === 'unconfirmed') out.tone = 'warn';
    return out;
  }

  // Yalnız açıkça girilen başlangıç paralel yol oluşturur. Hedef geçerse
  // bekleme süresi bugüne kadar uzar, otomatik onay veya kayıp zaman yazılmaz.
  function processInterval(from, end, target, today) {
    const now = today || from;
    const latest = now > from ? now : from;
    const to = end || (target && target.date > latest ? target.date : latest);
    const elapsed = Math.max(0, diffDays(now < to ? now : to, from));
    return { from, to, elapsed, remaining: diffDays(to, from) - elapsed, closed: !!end };
  }

  function trackedMilestone(item, entry, evidence, target, today) {
    const base = { id: item.id, phase: item.phase, type: item.type, editable: item.editable, label: entry && entry.label || '', target, note: '', byName: '', at: '', history: [] };
    if (entry && (entry.start || entry.date || entry.status || entry.note)) {
      const status = entry.status || (entry.date ? 'done' : 'open');
      const date = entry.date || '';
      base.processStatus = processStatus(entry);
      if (entry.start) base.interval = processInterval(entry.start, date, target, today);
      return finish({ ...base, source: 'manual', date, status, note: entry.note || '', byName: entry.byName || '', at: entry.at || '', history: entry.history || [] }, today);
    }
    if (evidence) {
      const state = evidence.state === 'approved' ? 'done' : evidence.state === 'rejected' ? 'failed' : evidence.state === 'cancelled' ? '' : 'open';
      if (state) {
        const date = state === 'open' ? '' : isoDate(evidence.date);
        return finish({ ...base, source: 'plm', date, status: state, note: [evidence.requestCode, evidence.statusName].filter(Boolean).join(' · '), inferredFrom: evidence.inferredFrom || '' }, today);
      }
    }
    if (target && target.date) return finish({ ...base, source: entry ? 'manual' : 'template', date: '', status: 'pending' }, today);
    return null;
  }

  /* Ton: gerçekleşen tarih hedefin ötesindeyse geç, öncesi/aynı gün zamanında.
     Açık taş hedefi geçtiyse "gecikmiş" (overdue). */
  function finish(m, today) {
    const target = m.target && m.target.date;
    m.delta = null; m.tone = 'muted';
    if (m.status === 'failed') { m.tone = 'late'; if (target && m.date) m.delta = diffDays(m.date, target); return m; }
    if (m.status === 'done') {
      if (!m.date) return m; // Onay var, tarihi yok: gecikme ya da sapma hesaplanamaz.
      if (target) { m.delta = diffDays(m.date, target); m.tone = m.delta > 0 ? 'late' : 'ok'; } else m.tone = 'ok';
      return m;
    }
    // Açık (yorum/bekliyor) ya da hiç girilmemiş: hedefe göre.
    if (target && today) {
      if (target < today) { m.overdue = true; m.delta = diffDays(today, target); m.tone = 'late'; if (m.status === 'pending') m.status = 'overdue'; }
      else { m.delta = -diffDays(target, today); m.tone = m.status === 'open' ? 'warn' : 'muted'; }
    } else if (m.status === 'open') m.tone = 'warn';
    return m;
  }

  function summarize(milestones, facts, today, entries) {
    const overdue = [], unconfirmed = [], failed = [], late = [];
    let total = 0, done = 0, exShift = null, retailGap = null;
    for (const m of milestones) {
      if (m.overdue) overdue.push(m.id);
      if (m.status === 'unconfirmed') unconfirmed.push(m.id);
      if (m.status === 'failed') failed.push(m.id);
      if (m.source === 'system') {
        if (m.id === 'exFactory' && facts.originalExFactory) exShift = m.delta ?? 0;
        if (m.id === 'arrival') retailGap = m.delta;
        continue;
      }
      total++;
      if (m.status === 'done') {
        done++;
        if (m.delta > 0) late.push(m.id);
      }
    }
    const upcoming = milestones.filter(m => !m.overdue && m.status !== 'done' && m.status !== 'failed' && m.source !== 'system' && m.target && m.target.date && (!today || m.target.date >= today))
      .sort((a, b) => a.target.date.localeCompare(b.target.date));
    const next = upcoming[0] ? { id: upcoming[0].id, date: upcoming[0].target.date, days: today ? diffDays(upcoming[0].target.date, today) : null } : null;
    const warnings = [];
    const dummy = entries.dummyPo && entries.dummyPo.date;
    if (dummy && facts.opd && dummy > facts.opd) warnings.push({ code: 'DUMMY_PO_AFTER_OPD', tr: 'Dummy PO tarihi OPD\'den sonra.', en: 'The Dummy PO date is after the OPD.' });
    return { overdue, unconfirmed, failed, late, next, warnings, exShift, retailGap, done, total };
  }

  /* Kayıp zaman toplamı: çakışan aralıklar bir kez sayılır (takvim günü). */
  function lostDays(periods) {
    const spans = periods.filter(p => p.kind === 'lost').map(p => [ordinal(p.from), ordinal(p.to)]).sort((a, b) => a[0] - b[0]);
    let total = 0, end = -Infinity;
    for (const [from, to] of spans) {
      if (to <= end) continue;
      total += to - Math.max(from, end + 1) + 1;
      end = to;
    }
    return total;
  }

  // Yol sürelerinde başlangıç anından itibaren geçen günler sayılır. Aynı gün
  // birden çok takvimde kapalı olsa bile iş günlerinden yalnız bir kez düşer.
  function measureDays(start, end, isOff, periods = [], includeFirst = false) {
    const a = ordinal(start), b = ordinal(end);
    if (a == null || b == null) return null;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const first = includeFirst ? lo : lo + 1, total = hi - first + 1;
    const closures = periods.filter(p => p.kind === 'closure');
    let off = 0;
    for (let day = first; day <= hi; day++) {
      const iso = fromOrdinal(day);
      if (isOff(iso) || closures.some(p => iso >= p.from && iso <= p.to)) off++;
    }
    return {from: fromOrdinal(lo), to: fromOrdinal(hi), total, off, working: total - off};
  }

  /* ---------- tatil / kapanış bantları ----------
     dayInfo(iso) → null | {level:'holiday'|'closure'|'weekly', label}
     Haftalık tatil bant çizmez (her hafta tekrar eden gürültü); yalnız hedef kaydırmada sayılır.
     Ardışık aynı seviyedeki günler tek banda birleşir. */
  function offBands(fromIso, toIso, dayInfo, maxDays = 800) {
    const from = ordinal(fromIso), to = ordinal(toIso);
    if (from == null || to == null || to < from || typeof dayInfo !== 'function') return [];
    const bands = [];
    let current = null;
    for (let n = from; n <= Math.min(to, from + maxDays); n++) {
      const iso = fromOrdinal(n), info = dayInfo(iso);
      const level = info && (info.level === 'holiday' || info.level === 'closure') ? info.level : '';
      if (!level) { current = null; continue; }
      const label = text(info.label, 160);
      if (current && current.level === level && ordinal(current.to) === n - 1) {
        current.to = iso;
        if (label && !current.labels.includes(label)) current.labels.push(label);
      } else {
        current = { from: iso, to: iso, level, labels: label ? [label] : [] };
        bands.push(current);
      }
    }
    return bands;
  }

  return Object.freeze({
    MANUAL_IDS, CUSTOM_IDS, LOST_IDS, CATALOG, BY_ID, STATUSES, STATUS_LABELS, ANCHORS, TEMPLATE_IDS, DEFAULT_TEMPLATE, LIMITS,
    isoDate, ordinal, fromOrdinal, addDays, diffDays,
    itemFor, isManualId, additions, labelKey,
    PROCESS_STATUSES, processStatus, statusLabel, entryLabel, validateEntry, normalizeEntries, stampEntry,
    validateTemplate, normalizeTemplate, targetFor, ruleTarget, checklistRule, stageReached, buildRoad, offBands, measureDays,
  });
});
