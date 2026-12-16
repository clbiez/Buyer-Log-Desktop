'use strict';

/* OTOMASYON PLANI — "Ne olsun?" kutusunun sunucu tarafı.

   Kullanıcı isteğini doğal dille yazar; LCW AI bunu aşağıdaki küçük JSON
   PLANINA çevirir. Plan bir program değildir: yalnız mevcut otomasyon kaydının
   (automation-recipe-store) alanlarını doldurur. Bu modül planı denetler ve
   kayda çevirir; hiçbir şeyi çalıştırmaz, dosyaya/ağa dokunmaz.

   Eski "Automation Code" metin dili ve onun gizli koşul yolu (recipe.ai.definition)
   bu modülle kalktı: AI'ın kurduğu her koşul artık editörde görünen, normal
   bir filtredir (tek tanım yolu).

   Sessiz yanlışlara karşı:
     · Alan veride yoksa plan REDDEDİLİR (en yakın başlıklar seçenek olarak döner).
     · "eşittir / eşit değil / şunlardan biri" değeri veride hiç yoksa plan
       REDDEDİLİR: "Durum ≠ Yüklendi" gibi var olmayan bir değer tüm satırları
       geçirirdi. Kullanıcıya gerçek değerler seçenek olarak gösterilir.
     · Farklı alanlar arasında "veya" planda ifade EDİLEMEZ; filtreler hep "ve"
       ile birleşir. Aynı alanda "veya" `in` ile yazılır.
     · E-posta grubu adı bulunamazsa uydurulmaz; kullanıcıya gruplar sorulur. */

// Kaynak listesi LCW AI veri kataloğuyla aynı tek listedir (tek yer).
const SOURCES = require('./ai-capability-registry').DATASET_IDS;
const VALUE_OPERATORS = Object.freeze(['eq', 'neq', 'contains', 'not_contains', 'starts_with', 'in', 'not_in', 'gt', 'gte', 'lt', 'lte']);
const NO_VALUE_OPERATORS = Object.freeze(['empty', 'not_empty', 'changed']);
const PLAN_OPERATORS = Object.freeze([...VALUE_OPERATORS, ...NO_VALUE_OPERATORS, 'within_days']);
const CHANNELS = Object.freeze(['bell', 'inbox', 'email']);
const MEASURES = Object.freeze(['count', 'sum', 'avg', 'min', 'max']);
const MAX_FILTERS = 20;
const LIST_SEPARATOR = /[\n,;|]/;
const MAX_DISTINCT_CHECK = 120;
const TODAY_TOKEN = /^@today(?:\s*([+-])\s*(\d{1,4})d)?$/i;
const OPERATOR_ALIASES = Object.freeze({
  '=': 'eq', '==': 'eq', equals: 'eq', is: 'eq',
  '!=': 'neq', '<>': 'neq', not_equals: 'neq', is_not: 'neq',
  '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte',
  is_blank: 'empty', blank: 'empty', is_not_blank: 'not_empty', not_blank: 'not_empty',
  'not in': 'not_in', nin: 'not_in', one_of: 'in', any_of: 'in',
  days_between: 'within_days', days_from_today: 'within_days', between_days: 'within_days',
});

function clean(value) { return String(value == null ? '' : value).trim(); }
function lower(value) { return clean(value).toLocaleLowerCase('tr-TR'); }
function msg(tr, en) { return { tr, en }; }

function weekdayNumber(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value === 7 ? 0 : value;
  const text = clean(value).toLocaleUpperCase('en-US').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/I/g, 'I');
  if (/^\d$/.test(text)) return Number(text) === 7 ? 0 : Number(text);
  const names = { SUNDAY: 0, SUN: 0, PAZAR: 0, MONDAY: 1, MON: 1, PAZARTESI: 1, TUESDAY: 2, TUE: 2, SALI: 2, WEDNESDAY: 3, WED: 3, CARSAMBA: 3, THURSDAY: 4, THU: 4, PERSEMBE: 4, FRIDAY: 5, FRI: 5, CUMA: 5, SATURDAY: 6, SAT: 6, CUMARTESI: 6 };
  return names[text.replace(/[^A-Z]/g, '')];
}

function normalizeSchedule(raw, issues) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const mode = lower(item.mode) || 'manual';
  if (!['manual', 'daily', 'weekly', 'interval'].includes(mode)) {
    issues.push({ kind: 'schedule_invalid', blocking: true, message: msg('Zamanlama anlaşılamadı. Elle, her gün, haftalık ya da her N saatte bir seçin.', 'The schedule could not be understood. Choose manual, daily, weekly or every N hours.') });
    return { enabled: false, mode: 'manual', time: '09:00', weekdays: [1], intervalHours: 24 };
  }
  const timeText = clean(item.time) || '09:00';
  const time = /^([01]?\d|2[0-3]):[0-5]\d$/.test(timeText) ? timeText.padStart(5, '0') : '';
  if ((mode === 'daily' || mode === 'weekly') && !time) issues.push({ kind: 'schedule_invalid', blocking: true, message: msg(`Saat anlaşılamadı: "${timeText}".`, `The time could not be understood: "${timeText}".`) });
  const weekdays = [...new Set((Array.isArray(item.weekdays) ? item.weekdays : item.weekdays != null ? [item.weekdays] : []).map(weekdayNumber).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))];
  if (mode === 'weekly' && !weekdays.length) issues.push({ kind: 'schedule_invalid', blocking: true, message: msg('Haftalık çalışma için en az bir gün gerekli.', 'A weekly schedule needs at least one day.') });
  const hours = Math.floor(Number(item.everyHours != null ? item.everyHours : item.intervalHours));
  if (mode === 'interval' && !(hours >= 1 && hours <= 168)) issues.push({ kind: 'schedule_invalid', blocking: true, message: msg('Saat aralığı 1 ile 168 arasında olmalı.', 'The hour interval must be between 1 and 168.') });
  return {
    enabled: mode !== 'manual',
    mode,
    time: time || '09:00',
    weekdays: weekdays.length ? weekdays.sort((a, b) => a - b) : [1],
    intervalHours: hours >= 1 && hours <= 168 ? hours : 24,
  };
}

function token(value) {
  return clean(value).replace(/[ıİşŞğĞüÜöÖçÇ]/g, ch => ({ ı: 'i', İ: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ü: 'u', Ü: 'u', ö: 'o', Ö: 'o', ç: 'c', Ç: 'c' }[ch] || ch))
    .toLocaleLowerCase('en-US').replace(/[^a-z0-9]+/g, ' ').trim();
}
// En yakın adaylar: içerme ve ortak kelime sayısına göre sıralanır.
function closestOptions(wanted, candidates, limit = 6) {
  const w = token(wanted);
  const words = new Set(w.split(' ').filter(Boolean));
  return (Array.isArray(candidates) ? candidates : [])
    .map(candidate => {
      const c = token(candidate);
      let score = 0;
      if (!c) return null;
      if (c === w) score += 100;
      if (w && (c.includes(w) || w.includes(c))) score += 40;
      for (const part of c.split(' ')) if (words.has(part)) score += 10;
      if (w && c[0] === w[0]) score += 1;
      return { candidate, score };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || String(a.candidate).localeCompare(String(b.candidate), 'tr'))
    .slice(0, limit)
    .map(item => item.candidate);
}

function relativeToken(days) {
  const n = Math.round(Number(days));
  if (!Number.isFinite(n) || Math.abs(n) > 3650) return '';
  return n === 0 ? '@today' : `@today${n > 0 ? '+' : '-'}${Math.abs(n)}d`;
}

function listOf(raw) {
  if (Array.isArray(raw)) return raw.map(clean).filter(Boolean);
  return clean(raw).split(/[\n,;|]+/).map(clean).filter(Boolean);
}

/* ctx:
     keys          → seçilen kaynağın satırlarında gerçekten bulunan başlıklar
     resolveKey    → (field, keys, source) → {key} | null (kanonik eşleme dahil)
     distinct      → (key) → değer listesi | null (çok değerli alanda null)
     emailGroups   → [{id,name}] (adresler planlamaya gelmez)
     selfEmail     → kullanıcının profil e-postası (yoksa '')
     recipientKey  → (keys, source) → üretici alanının gerçek başlığı | '' */
function compile(rawPlan, ctx = {}) {
  const issues = [], notes = [];
  const plan = rawPlan && typeof rawPlan === 'object' && !Array.isArray(rawPlan) ? rawPlan : null;
  if (!plan) return { ok: false, recipe: null, issues: [{ kind: 'plan_invalid', blocking: true, message: msg('LCW AI geçerli bir plan döndürmedi.', 'LCW AI did not return a valid plan.') }], notes };
  const keys = Array.isArray(ctx.keys) ? ctx.keys : [];
  const resolveKey = typeof ctx.resolveKey === 'function' ? ctx.resolveKey : (field, list) => (list.includes(field) ? { key: field } : null);
  const distinct = typeof ctx.distinct === 'function' ? ctx.distinct : () => null;
  const source = lower(plan.source);
  if (!SOURCES.includes(source)) {
    issues.push({ kind: 'source_invalid', blocking: true, message: msg(`Bilinmeyen veri kaynağı: "${clean(plan.source)}".`, `Unknown data source: "${clean(plan.source)}".`), options: SOURCES.slice() });
  }
  const resolve = (field, where) => {
    const name = clean(field);
    if (!name) return '';
    if (!keys.length) return name; // veri yüklenmemiş: çalışma anı denetimi (automation-field-check) karar verir
    const hit = resolveKey(name, keys, source);
    if (hit && hit.key) return hit.key;
    issues.push({ kind: 'field_missing', blocking: where === 'filter' || where === 'recipient', field: name, where,
      message: msg(`"${name}" alanı bu veride yok.`, `The field "${name}" is not in this data.`),
      options: closestOptions(name, keys.filter(key => !String(key).startsWith('_'))) });
    return '';
  };

  /* Veri okunamadıysa (İnceleme kaynağı önizlemede yüklenmez; boş kaynak) alan ve
     değer denetimi çalışma anına kalır. "Yuklendi" gibi yanlış bir değer "değilse"
     koşulunda her satırı seçer; kullanıcı bunu önizleme 0/0 iken bilmeli. */
  if (!keys.length && SOURCES.includes(source)) notes.push(msg('Bu kaynağın verisi önizlemede okunamadı; alan ve değerler ilk çalıştırmada denetlenir. İlk sonucu kontrol edin.', 'This source’s data could not be read for the preview; fields and values are checked on the first run. Review the first result.'));
  const filters = [];
  const rawFilters = Array.isArray(plan.filters) ? plan.filters : [];
  if (rawFilters.length > MAX_FILTERS) issues.push({ kind: 'too_many_filters', blocking: true, message: msg(`En fazla ${MAX_FILTERS} koşul kullanılabilir.`, `At most ${MAX_FILTERS} conditions can be used.`) });
  rawFilters.slice(0, MAX_FILTERS).forEach((raw, index) => {
    const item = raw && typeof raw === 'object' ? raw : {};
    const opText = lower(item.op || item.operator);
    let op = OPERATOR_ALIASES[opText] || opText;
    if (!PLAN_OPERATORS.includes(op)) {
      issues.push({ kind: 'operator_invalid', blocking: true, index, message: msg(`Koşul anlaşılamadı: "${clean(item.op || item.operator)}".`, `Condition not understood: "${clean(item.op || item.operator)}".`) });
      return;
    }
    const key = resolve(item.field, 'filter');
    if (!key) return;
    if (op === 'within_days') {
      const from = Number(item.from), to = Number(item.to);
      const fromToken = relativeToken(from), toToken = relativeToken(to);
      if (!fromToken || !toToken || from > to) {
        issues.push({ kind: 'value_required', blocking: true, index, field: key, message: msg(`"${key}" için gün aralığı geçersiz.`, `The day range for "${key}" is invalid.`) });
        return;
      }
      filters.push({ field: key, operator: 'gte', value: fromToken }, { field: key, operator: 'lte', value: toToken });
      return;
    }
    if (NO_VALUE_OPERATORS.includes(op)) {
      filters.push({ field: key, operator: op, value: '' });
      if (op === 'changed') notes.push(msg(`"${key}" değişikliği ilk çalışmadan SONRA izlenir; ilk çalışma yalnız başlangıç durumunu kaydeder.`, `Changes to "${key}" are tracked AFTER the first run; the first run only records the starting state.`));
      return;
    }
    let values = ['in', 'not_in'].includes(op) ? listOf(item.values != null ? item.values : item.value) : [];
    /* Liste koşulu çalışma anında , ; | ve satır sonundan bölünür. Ayraç içeren
       tek değer eşittir/eşit değildir koşuluna çevrilir (aynı anlam); birden çok
       değerde böyle bir değer sessizce ikiye bölüneceği için kabul edilmez. */
    if (['in', 'not_in'].includes(op) && values.some(entry => LIST_SEPARATOR.test(entry))) {
      if (values.length === 1) {
        op = op === 'in' ? 'eq' : 'neq';
        values = [];
      } else {
        const bad = values.find(entry => LIST_SEPARATOR.test(entry));
        issues.push({ kind: 'value_separator', blocking: true, index, field: key, message: msg(`"${bad}" değeri virgül/noktalı virgül içerdiği için listede kullanılamaz; bu değer için ayrı bir otomasyon kurun.`, `"${bad}" contains a comma/semicolon, so it cannot be used in a list; set up a separate automation for this value.`) });
        return;
      }
    }
    const single = item.value != null ? (Array.isArray(item.value) ? item.value[0] : item.value) : Array.isArray(item.values) ? item.values[0] : '';
    let value = ['in', 'not_in'].includes(op) ? values.join(',') : (typeof single === 'number' ? String(single) : clean(single));
    if (!value) {
      issues.push({ kind: 'value_required', blocking: true, index, field: key, message: msg(`"${key}" koşulu için bir değer gerekli.`, `The condition on "${key}" needs a value.`) });
      return;
    }
    if (['gt', 'gte', 'lt', 'lte'].includes(op) && /^@today/i.test(value) && !TODAY_TOKEN.test(value)) {
      issues.push({ kind: 'value_required', blocking: true, index, field: key, message: msg(`Tarih ifadesi anlaşılamadı: "${value}".`, `Date expression not understood: "${value}".`) });
      return;
    }
    /* Değer denetimi: az sayıda farklı değeri olan alanda (durum, üretici,
       öncelik…) yazılan değer veride yoksa koşul sessizce hiçbir şeyi ya da
       her şeyi eşleştirir. Bunu kabul etmek yerine gerçek değerler sorulur. */
    if (['eq', 'neq', 'in', 'not_in'].includes(op)) {
      const known = distinct(key);
      if (Array.isArray(known) && known.length) {
        const knownSet = new Set(known.map(lower));
        const wanted = ['in', 'not_in'].includes(op) ? values : [value];
        const unknown = wanted.filter(entry => !knownSet.has(lower(entry)) && !(Number.isFinite(Number(entry)) && known.some(k => Number(k) === Number(entry))));
        if (unknown.length) {
          issues.push({ kind: 'value_unknown', blocking: true, index, field: key, value: unknown[0], op,
            message: msg(`"${key}" alanında "${unknown[0]}" değeri yok.`, `"${key}" has no value "${unknown[0]}".`),
            options: closestOptions(unknown[0], known, known.length <= 8 ? 8 : 6) });
          return;
        }
        // Büyük/küçük harf farkını gerçek yazımla eşitle (görünüm tutarlılığı).
        const canonical = entry => known.find(k => lower(k) === lower(entry)) || entry;
        value = ['in', 'not_in'].includes(op) ? wanted.map(canonical).join(',') : canonical(value);
      }
    }
    /* Boş hücre "<" ve "<=" koşulunu geçer (filtre motorunda boş en küçük değerdir):
       "termini bugünden önce" isteği tarihi olmayan siparişleri de seçer, e-posta
       modunda bunlar üretici taslağına girerdi. Plan, kartta görünen bir "dolu"
       koşulu ekler; ">" ve ">=" boş hücreyi zaten dışarıda bırakır. */
    if ((op === 'lt' || op === 'lte') && !filters.some(rule => rule.field === key && rule.operator === 'not_empty')) filters.push({ field: key, operator: 'not_empty', value: '' });
    filters.push({ field: key, operator: op, value });
  });

  // "N gün içinde" iki koşula açılır; tarif deposu 20'den fazlasını keser, bu yüzden açılmış sayı da denetlenir.
  if (rawFilters.length <= MAX_FILTERS && filters.length > MAX_FILTERS) issues.push({ kind: 'too_many_filters', blocking: true, message: msg(`En fazla ${MAX_FILTERS} koşul kullanılabilir ("gün içinde" koşulları iki koşul sayılır).`, `At most ${MAX_FILTERS} conditions can be used ("within days" counts as two).`) });

  const schedule = normalizeSchedule(plan.schedule, issues);
  const action = plan.action && typeof plan.action === 'object' ? plan.action : {};
  const type = lower(action.type) || 'notify';
  const columns = (Array.isArray(action.columns) ? action.columns : []).slice(0, 40).map(column => resolve(column, 'column')).filter(Boolean);
  const recipe = {
    name: (clean(plan.name) || clean(ctx.fallbackName) || 'Yeni otomasyon').slice(0, 120), // i18n-ignore — varsayılan kayıt adı; istemci kendi dilinde ad verir
    description: clean(ctx.request).slice(0, 2000),
    enabled: true,
    source: SOURCES.includes(source) ? source : 'cp',
    filters,
    limit: 200,
    schedule,
    analysis: { groupBy: '', valueField: '', operation: 'count', topN: 10 },
    steps: [], terminalCode: '', appActions: [],
  };
  if (type === 'email') {
    recipe.purpose = 'email';
    const to = lower(action.to || action.recipients) || 'group';
    const email = { subject: clean(action.subject).slice(0, 200) || recipe.name, body: clean(action.body).slice(0, 4000), includeReport: true, reportFields: columns, deliveryMode: 'draft', openDraftOnManual: true, languageMode: to === 'manufacturer' ? 'auto' : 'tr' };
    if (to === 'manufacturer' || to === 'supplier' || to === 'manufacturers') {
      const key = typeof ctx.recipientKey === 'function' ? ctx.recipientKey(keys, source) : '';
      if (keys.length && !key) issues.push({ kind: 'recipient_field_missing', blocking: true, message: msg('Bu veride üretici alanı yok; e-posta üreticilere bölünemez.', 'This data has no manufacturer field; the email cannot be split by manufacturer.') });
      recipe.email = { ...email, recipientMode: 'field', recipientField: key || 'Manufacturer', groupId: '' }; // i18n-ignore — kanonik üretici alanı
    } else {
      const groups = Array.isArray(ctx.emailGroups) ? ctx.emailGroups : [];
      const wanted = lower(action.group);
      const group = wanted ? groups.find(item => lower(item.name) === wanted) || null : null;
      if (!group) {
        issues.push({ kind: 'email_group', blocking: true, value: clean(action.group),
          message: wanted ? msg(`"${clean(action.group)}" adlı e-posta grubu bulunamadı. Hangisine gitsin?`, `No email group named "${clean(action.group)}". Which one should it go to?`) : msg('E-posta hangi gruba gitsin?', 'Which group should the email go to?'),
          options: (wanted ? closestOptions(action.group, groups.map(item => item.name), 12) : groups.map(item => item.name)).slice(0, 12) });
      }
      recipe.email = { ...email, recipientMode: 'group', recipientField: '', groupId: group ? group.id : '' };
    }
  } else if (type === 'notify') {
    recipe.purpose = 'notify';
    let channels = [...new Set((Array.isArray(action.channels) && action.channels.length ? action.channels : CHANNELS).map(lower).filter(item => CHANNELS.includes(item)))];
    if (!channels.length) channels = ['bell', 'inbox'];
    if (channels.includes('email') && !clean(ctx.selfEmail)) {
      channels = channels.filter(item => item !== 'email');
      notes.push(msg('Profilinizde e-posta adresi olmadığı için e-posta kanalı kapatıldı; bildirim zil ve İstisna Kutusu’na gelir.', 'Your profile has no email address, so the email channel was turned off; the notice goes to the bell and the Exception inbox.'));
      if (!channels.length) channels = ['bell', 'inbox'];
    }
    recipe.notify = { channels, message: clean(action.message).slice(0, 500) };
    recipe.email = { recipientMode: 'group', groupId: '', recipientField: '', subject: recipe.name, includeReport: true, reportFields: columns, deliveryMode: 'draft', openDraftOnManual: false, languageMode: 'tr' };
  } else {
    issues.push({ kind: 'action_invalid', blocking: true, message: msg('Ne yapılacağı anlaşılamadı: e-posta ya da bildirim olmalı.', 'The action could not be understood: it must be an email or a notice.') });
    recipe.purpose = 'notify';
    recipe.notify = { channels: ['bell', 'inbox'], message: '' };
  }

  const summary = plan.summary && typeof plan.summary === 'object' ? plan.summary : null;
  if (summary && clean(summary.by)) {
    const by = resolve(summary.by, 'summary');
    const measure = MEASURES.includes(lower(summary.measure)) ? lower(summary.measure) : 'count';
    const field = measure === 'count' ? '' : resolve(summary.field, 'summary');
    if (by && (measure === 'count' || field)) recipe.analysis = { groupBy: by, valueField: field, operation: measure, topN: Math.max(1, Math.min(20, Math.floor(Number(summary.top) || 10))) };
  }
  for (const issue of issues.filter(item => item.kind === 'field_missing' && !item.blocking)) {
    notes.push(msg(`"${issue.field}" alanı veride olmadığı için atlandı.`, `"${issue.field}" was skipped because it is not in the data.`));
  }
  const blocking = issues.filter(item => item.blocking);
  return { ok: blocking.length === 0, recipe, issues: blocking, notes };
}

module.exports = { compile, closestOptions, weekdayNumber, relativeToken, SOURCES, PLAN_OPERATORS, CHANNELS };
