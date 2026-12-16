/* ===================================================================
   OTOMASYON ASİSTANI (saf yardımcılar)

   Otomasyonun ne yapacağını DÜZ CÜMLELERLE anlatır (kartlar, "Ne olsun?"
   plan kartı, gelişmiş editör) ve "Hazır mı?" denetimini yapar (eksik ya da
   yanlış olanı düzeltme önerisiyle listeler).

   Eski "Automation Code" sözlüğü, şablon listesi ve dış AI aracına
   kopyalanan istem kaldırıldı: otomasyon artık "Ne olsun?" kutusunda LCW AI
   ile konuşarak kurulur (public/automation-composer.js) ve sunucu planı
   gerçek veriye karşı denetler (server/lib/automation-plan.js).

   Bu dosya DOM'a dokunmaz: hem tarayıcıda (window.BLAutomationAssistant) hem
   düğüm testlerinde (module.exports) aynı kod çalışır. Sunucudaki doğrulama
   tek yetkili olarak kalır; buradaki kontroller yalnız erken geri bildirimdir.
   =================================================================== */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BLAutomationAssistant = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const clean = value => String(value == null ? '' : value).trim();
  const lowerTr = value => clean(value).toLocaleLowerCase('tr-TR');
  const pick = (lang, trText, enText) => (lang === 'en' ? enText : trText);

  function distance(a, b) {
    const s = String(a), t = String(b);
    if (s === t) return 0;
    const row = Array.from({ length: t.length + 1 }, (_, index) => index);
    for (let i = 1; i <= s.length; i++) {
      let previous = row[0];
      row[0] = i;
      for (let j = 1; j <= t.length; j++) {
        const current = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (s[i - 1] === t[j - 1] ? 0 : 1));
        previous = current;
      }
    }
    return row[t.length];
  }
  // En yakın ad; yakın bir aday yoksa '' (yanlış öneri, öneri vermemekten kötüdür).
  function closest(name, candidates) {
    const target = lowerTr(name);
    if (!target) return '';
    let best = '', bestScore = Infinity;
    for (const candidate of candidates || []) {
      const value = lowerTr(candidate);
      if (!value) continue;
      let score = distance(target, value);
      if (value.includes(target) || target.includes(value)) score = Math.min(score, Math.abs(value.length - target.length) * 0.5 + 0.5);
      if (score < bestScore) { bestScore = score; best = candidate; }
    }
    return best && bestScore <= Math.max(2, Math.floor(target.length / 3)) ? best : '';
  }

  /* ---------------- düz dille anlatım ---------------- */

  const OPERATOR_WORDS = {
    eq: ['eşittir', 'equals'], neq: ['eşit değil', 'is not'], contains: ['içerir', 'contains'], not_contains: ['içermez', 'does not contain'],
    starts_with: ['ile başlar', 'starts with'], in: ['şunlardan biri', 'is one of'], not_in: ['şunlardan biri değil', 'is none of'],
    empty: ['boş', 'is empty'], not_empty: ['dolu', 'is not empty'], changed: ['değişti', 'changed'],
    gt: ['büyük / sonra', 'greater / after'], gte: ['en az / o gün ya da sonra', 'at least / on or after'],
    lt: ['küçük / önce', 'less / before'], lte: ['en fazla / o gün ya da önce', 'at most / on or before'],
  };
  const NO_VALUE_OPERATORS = new Set(['empty', 'not_empty', 'changed']);
  const DATE_TOKEN = /^@today(?:\s*([+-])\s*(\d{1,4})d)?$/i;

  // "@today+7d" → "bugünden 7 gün sonra". Çalışma anında çözülen belirteçtir.
  function valueLabel(value, lang) {
    const match = DATE_TOKEN.exec(clean(value));
    if (!match) return clean(value);
    const days = Number(match[2] || 0);
    if (!days) return pick(lang, 'bugün', 'today');
    return match[1] === '-'
      ? pick(lang, `bugünden ${days} gün önce`, `${days} days before today`)
      : pick(lang, `bugünden ${days} gün sonra`, `${days} days after today`);
  }
  function describeFilter(filter, lang) {
    const rule = filter || {};
    const field = clean(rule.field) || pick(lang, '(alan seçilmedi)', '(no field chosen)');
    const words = OPERATOR_WORDS[rule.operator] || OPERATOR_WORDS.eq;
    if (rule.operator === 'changed') return pick(lang, `“${field}” önceki çalışmaya göre değişti`, `“${field}” changed since the previous run`);
    if (NO_VALUE_OPERATORS.has(rule.operator)) return `“${field}” ${pick(lang, words[0], words[1])}`;
    return `“${field}” ${pick(lang, words[0], words[1])} “${valueLabel(rule.value, lang) || '…'}”`;
  }

  /* Aynı alanda art arda gelen "en az A" + "en fazla B" (ör. "N gün içinde")
     tek cümleye iner: “Ex-factory” “bugün” ile “bugünden 7 gün sonra” arasında. */
  function describeFilters(filters, lang) {
    const list = Array.isArray(filters) ? filters : [];
    const parts = [];
    for (let i = 0; i < list.length; i++) {
      const rule = list[i] || {}, next = list[i + 1] || {};
      if (rule.operator === 'gte' && next.operator === 'lte' && clean(rule.field) && clean(rule.field) === clean(next.field) && clean(rule.value) && clean(next.value)) {
        const field = clean(rule.field), from = valueLabel(rule.value, lang), to = valueLabel(next.value, lang);
        parts.push(pick(lang, `“${field}” “${from}” ile “${to}” arasında`, `“${field}” between “${from}” and “${to}”`));
        i++;
        continue;
      }
      parts.push(describeFilter(rule, lang));
    }
    return parts;
  }

  const WEEKDAYS = { tr: ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'], en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] };
  function describeSchedule(schedule, lang) {
    const s = schedule || {};
    if (!s.enabled || s.mode === 'manual') return pick(lang, 'Siz “Çalıştır”a bastığınızda', 'When you press “Run”');
    if (s.mode === 'daily') return pick(lang, `Her gün ${s.time || '09:00'}’da`, `Every day at ${s.time || '09:00'}`);
    if (s.mode === 'interval') return pick(lang, `Her ${Number(s.intervalHours) || 24} saatte bir`, `Every ${Number(s.intervalHours) || 24} hours`);
    const days = (s.weekdays || []).slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(day => WEEKDAYS[lang === 'en' ? 'en' : 'tr'][day]).filter(Boolean);
    if (days.length === 5 && !(s.weekdays || []).some(day => day === 0 || day === 6)) return pick(lang, `Her iş günü ${s.time || '09:00'}’da`, `Every weekday at ${s.time || '09:00'}`);
    return pick(lang, `Her ${days.join(', ') || '(gün seçilmedi)'} ${s.time || '09:00'}’da`, `Every ${days.join(', ') || '(no day chosen)'} at ${s.time || '09:00'}`);
  }

  /* Otomasyonun ne yapacağını DÜZ CÜMLELERLE anlatır. ctx: { lang, sourceLabel,
     groupName(id) } — etiketler çağıran ekrandan gelir (tek kaynak). */
  function summarize(recipe, ctx = {}) {
    const lang = ctx.lang === 'en' ? 'en' : 'tr';
    const r = recipe || {};
    const lines = [];
    const sourceName = typeof ctx.sourceLabel === 'function' ? ctx.sourceLabel(r.source) : clean(r.source).toUpperCase();
    lines.push({ kind: 'when', text: describeSchedule(['email', 'notify'].includes(r.purpose) ? r.schedule : { enabled: false }, lang) });
    if (r.source && r.source !== 'manual') {
      const filters = (r.filters || []).filter(item => item && (clean(item.field) || item.operator));
      lines.push({ kind: 'data', text: filters.length
        ? pick(lang, `${sourceName} verisinde şu koşulların HEPSİNE uyan kayıtlar alınır: ${describeFilters(filters, lang).join(' VE ')}.`, `records in ${sourceName} matching ALL of: ${describeFilters(filters, lang).join(' AND ')}.`)
        : pick(lang, `${sourceName} verisindeki TÜM kayıtlar alınır (en fazla ${Number(r.limit) || 50}).`, `ALL records in ${sourceName} are taken (at most ${Number(r.limit) || 50}).`) });
      if (r.join && r.join.source) {
        const joinName = typeof ctx.sourceLabel === 'function' ? ctx.sourceLabel(r.join.source) : r.join.source;
        lines.push({ kind: 'data', text: pick(lang, `Kayıtlar sipariş kodundan ${joinName} verisiyle eşleştirilir.`, `Records are matched with ${joinName} by order code.`) });
      }
    }
    if (['analysis', 'email', 'app', 'mixed'].includes(r.purpose) && r.analysis && r.analysis.groupBy) {
      const op = { count: ['sayılır', 'counted'], sum: ['toplanır', 'summed'], avg: ['ortalaması alınır', 'averaged'], min: ['en küçüğü bulunur', 'minimum found'], max: ['en büyüğü bulunur', 'maximum found'] }[r.analysis.operation] || ['sayılır', 'counted'];
      lines.push({ kind: 'do', text: r.analysis.operation && r.analysis.operation !== 'count' && r.analysis.valueField
        ? pick(lang, `“${r.analysis.groupBy}” bazında “${r.analysis.valueField}” ${op[0]}.`, `“${r.analysis.valueField}” is ${op[1]} per “${r.analysis.groupBy}”.`)
        : pick(lang, `“${r.analysis.groupBy}” bazında kayıtlar ${op[0]}.`, `Records are ${op[1]} per “${r.analysis.groupBy}”.`) });
    }
    if (['email', 'mixed'].includes(r.purpose)) {
      const email = r.email || {};
      const group = typeof ctx.groupName === 'function' ? ctx.groupName(email.groupId) : '';
      const target = email.recipientMode === 'field'
        ? pick(lang, `“${email.recipientField || '…'}” alanındaki her değere (ör. her üreticiye) KENDİ listesiyle ayrı e-posta`, `a separate email to every value of “${email.recipientField || '…'}” (e.g. each supplier) with its own list`)
        : pick(lang, `${group ? `“${group}”` : '(grup seçilmedi)'} grubuna tek e-posta`, `one email to ${group ? `“${group}”` : '(no group chosen)'}`);
      lines.push({ kind: 'do', text: pick(lang, `${target} TASLAK olarak hazırlanır; siz kontrol edip gönderirsiniz.`, `${target} is prepared as a DRAFT; you check and send it.`) });
    }
    if (r.purpose === 'notify') {
      const words = { bell: ['zil (Bildirimler)', 'the bell (Notifications)'], inbox: ['İstisna Kutusu', 'the Exception inbox'], email: ['kendi adresinize e-posta taslağı', 'an email draft to your own address'] };
      const channels = ((r.notify && r.notify.channels) || ['bell', 'inbox']).map(item => words[item]).filter(Boolean);
      lines.push({ kind: 'do', text: pick(lang, `Uyan kayıt varsa size haber verilir: ${channels.map(item => item[0]).join(', ')}. Kayıt yoksa bildirim gelmez.`, `If records match, you are notified via ${channels.map(item => item[1]).join(', ')}. No match, no notice.`) });
    }
    if (['browser', 'mixed'].includes(r.purpose)) {
      const steps = (r.steps || []).length;
      lines.push({ kind: 'do', text: pick(lang, `Web sitesinde kaydedilen ${steps} adım her kayıt için tekrarlanır.`, `The ${steps} recorded web step(s) are repeated for every record.`) });
    }
    if (['app', 'mixed'].includes(r.purpose) && (r.appActions || []).length) {
      lines.push({ kind: 'do', text: pick(lang, `Buyer Log içinde ${(r.appActions || []).length} adım uygulanır.`, `${(r.appActions || []).length} Buyer Log step(s) run.`) });
    }
    if (r.purpose === 'analysis' && !(r.analysis && r.analysis.groupBy)) {
      lines.push({ kind: 'do', text: pick(lang, 'Eşleşen kayıtlar listelenir; hiçbir şey gönderilmez.', 'Matching records are listed; nothing is sent.') });
    }
    return lines;
  }

  /* ---------------- "HAZIR MI?" ----------------

     ctx: { lang, fields: [...], fieldsLoaded, groups: [{id,name}] }
     Döner: [{ level: 'error'|'warn'|'info', tr, en, target, suggestion?, index? }]
     "error" kaydı engellemez (yarım bir taslak kaydedilebilir) ama Çalıştır'dan
     önce gösterilir; sunucu kendi doğrulamasını yine yapar. */
  function readiness(recipe, ctx = {}) {
    const r = recipe || {};
    const out = [];
    const add = (level, tr, en, extra) => out.push({ level, tr, en, ...(extra || {}) });
    const fields = Array.isArray(ctx.fields) ? ctx.fields : [];
    const knowsFields = Boolean(ctx.fieldsLoaded) && fields.length > 0;
    const hasField = name => fields.some(item => lowerTr(item) === lowerTr(name));
    /* Alıcı alanı kanonik eşdeğeriyle de kabul edilir: AI ile yazılan
       RECIPIENT_FIELD [Üretici], Orders verisinde "Manufacturer" başlığıdır;
       sunucu da aynı kanonik eşlemeyle çözer (automation-field-check). */
    const canonical = typeof globalThis !== 'undefined' ? globalThis.BLCanonicalFields : null;
    const sameCanonical = (a, b) => {
      try {
        if (!canonical || typeof canonical.canonicalId !== 'function') return false;
        const source = clean(r.source).toLowerCase(), left = canonical.canonicalId(source, a);
        return Boolean(left) && left === canonical.canonicalId(source, b);
      } catch (_) { return false; }
    };
    const hasRecipientField = name => hasField(name) || fields.some(item => sameCanonical(item, name));
    if (!clean(r.name)) add('error', 'Otomasyona bir ad verin.', 'Give the automation a name.', { target: 'name' });
    if (r.source && r.source !== 'manual') {
      (r.filters || []).forEach((rule, index) => {
        const item = rule || {};
        if (!clean(item.field)) { add('error', `${index + 1}. koşulda alan seçilmedi.`, `Condition ${index + 1} has no field.`, { target: 'filter', index }); return; }
        if (knowsFields && !hasField(item.field)) {
          const suggestion = closest(item.field, fields);
          add('error', `${index + 1}. koşuldaki “${item.field}” alanı bu veride yok.`, `Field “${item.field}” in condition ${index + 1} is not in this data.`, { target: 'filter', index, field: item.field, suggestion });
        }
        if (!NO_VALUE_OPERATORS.has(item.operator) && clean(item.value) === '') add('error', `${index + 1}. koşulda değer boş.`, `Condition ${index + 1} has no value.`, { target: 'filter', index });
        if (item.operator === 'changed') add('info', 'İlk gerçek çalıştırma yalnız mevcut değerleri “başlangıç” olarak kaydeder; bildirim sonraki değişiklikte gelir.', 'The first real run only stores the current values as a baseline; you are notified on the next change.', { target: 'filter', index });
      });
      if (!(r.filters || []).length && r.purpose !== 'analysis') add('info', `Koşul yok: kaynaktaki tüm kayıtlar işlenir (en fazla ${Number(r.limit) || 50}).`, `No condition: all records are processed (at most ${Number(r.limit) || 50}).`, { target: 'filter' });
    }
    if (['email', 'mixed'].includes(r.purpose)) {
      const email = r.email || {};
      if (email.recipientMode === 'field') {
        if (!clean(email.recipientField)) add('error', 'Alıcıyı belirleyecek alanı seçin (ör. Üretici).', 'Choose the field that decides the recipient (e.g. Supplier).', { target: 'email' });
        else if (knowsFields && !hasRecipientField(email.recipientField)) add('error', `Alıcı alanı “${email.recipientField}” bu veride yok.`, `Recipient field “${email.recipientField}” is not in this data.`, { target: 'email', suggestion: closest(email.recipientField, fields) });
      } else if (!clean(email.groupId)) add('error', 'E-postanın gideceği grubu seçin.', 'Choose the email group.', { target: 'email' });
      else if (Array.isArray(ctx.groups) && ctx.groups.length && !ctx.groups.some(group => group.id === email.groupId)) add('error', 'Seçili e-posta grubu artık yok; yeniden seçin.', 'The chosen email group no longer exists; choose again.', { target: 'email' });
      if (!clean(email.subject)) add('warn', 'E-posta konusu boş.', 'The email subject is empty.', { target: 'email' });
    }
    const schedule = r.schedule || {};
    if (schedule.enabled) {
      if (!['email', 'notify'].includes(r.purpose)) add('error', 'Planlı çalışma yalnız E-posta ve “Bana haber ver” otomasyonlarında kullanılabilir.', 'Scheduling is available only for Email and “Notify me” automations.', { target: 'schedule' });
      if (schedule.mode === 'weekly' && !(schedule.weekdays || []).length) add('error', 'Haftalık çalışma için en az bir gün seçin.', 'Choose at least one day for the weekly run.', { target: 'schedule' });
      if (r.enabled === false) add('warn', 'Otomasyon kapalı; planlı saatte çalışmaz. Üstteki “Aktif”i açın.', 'The automation is off; it will not run on schedule. Turn on “Enabled” above.', { target: 'enabled' });
    }
    if (['browser', 'mixed'].includes(r.purpose)) {
      if (!clean(r.url)) add('error', 'Web sitesinin adresini (https://…) girin.', 'Enter the website address (https://…).', { target: 'browser' });
      if (!(r.steps || []).length && !clean(r.terminalCode)) add('error', 'Henüz web adımı yok: “Yaptıklarımı Kaydet” ile işlemi bir kez gösterin.', 'No web steps yet: show the task once with “Record My Actions”.', { target: 'browser' });
    }
    const analysis = r.analysis || {};
    if (analysis.groupBy && ['sum', 'avg', 'min', 'max'].includes(analysis.operation) && !clean(analysis.valueField)) add('error', 'Toplam / ortalama için sayısal alanı seçin.', 'Choose the numeric field for sum / average.', { target: 'analysis' });
    if (knowsFields && analysis.groupBy && !hasField(analysis.groupBy)) add('warn', `Gruplama alanı “${analysis.groupBy}” bu veride yok.`, `Group-by field “${analysis.groupBy}” is not in this data.`, { target: 'analysis', suggestion: closest(analysis.groupBy, fields) });
    return out;
  }

  return {
    OPERATOR_WORDS, NO_VALUE_OPERATORS,
    closest, valueLabel, describeFilter, describeFilters, describeSchedule, summarize, readiness,
  };
});
