/* Buyer Log — Üretim takvimi çalışma katmanı (CP / Orders Ex-Factory).
 *
 * Kural public/production-calendar.js'tedir (BLProductionCalendar). Burada:
 *  - Ortak ayar (haftalık tatil + fabrika kapanış dönemleri) okunur/kaydedilir.
 *  - Ülke tatilleri ülke × yıl başına bir kez, yalnız bir Ex-F. hücresi ya da
 *    takvim onları sorduğunda toplu istenir (açılışta indirme yok).
 *  - Hücre işareti, takvim gün işareti, kayıt öncesi onay penceresi ve ayar
 *    penceresi üretilir. Kayıt ENGELLENMEZ; kullanıcı onaylar ya da önceki
 *    iş gününe alır (ürün sahibi kararı 2026-12-15).
 * Veri gelince 'bl:production-calendar-change' olayı yayılır; görünür
 * hücre işaretleri tablo yeniden çizilmeden yerinde güncellenir.
 */
(function () {
  'use strict';
  const PC = window.BLProductionCalendar;
  if (!PC) return;

  const HOLIDAY_API = '/api/production-calendar/holidays';
  const SETTINGS_API = '/api/production-calendar';
  const MAX_COUNTRIES_PER_REQUEST = 20;
  const MAX_YEARS_PER_REQUEST = 4;
  const RETRY_AFTER_MS = 60000;

  const isEn = () => (typeof appLang !== 'undefined' ? appLang : document.documentElement.lang) === 'en';
  const L = (tr, en) => (isEn() ? en : tr);
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const toast = (message, options) => { if (typeof showToast === 'function') showToast(message, options); };
  const displayDate = iso => (typeof dateDisplayFromISO === 'function' ? dateDisplayFromISO(iso) : iso) || iso;
  const canManage = () => typeof window.BLHasPermission !== 'function' || window.BLHasPermission('manageBusinessRules') === true;

  const state = {
    settings: PC.normalizeSettings(null),
    revision: 0,
    settingsStatus: 'idle', // idle | loading | ready | error
    settingsSeen: false, // ilk okuma (başarılı/başarısız) bitti mi
    holidays: new Map(),    // 'CC|YYYY' → { status, index, source, stale, retryAt }
    pending: new Set(),
    flushTimer: 0,
    changeTimer: 0,
  };

  /* ---------- ülke ve gün adları ---------- */
  const regionNames = new Map();
  function countryName(code) {
    const lang = isEn() ? 'en' : 'tr';
    try {
      if (!regionNames.has(lang)) regionNames.set(lang, new Intl.DisplayNames([lang], { type: 'region' }));
      return regionNames.get(lang).of(code) || code;
    } catch (_) { return code; }
  }
  const weekdayFormats = new Map();
  function weekdayName(day, style = 'long') {
    const locale = isEn() ? 'en-GB' : 'tr-TR', key = locale + '|' + style;
    try {
      if (!weekdayFormats.has(key)) weekdayFormats.set(key, new Intl.DateTimeFormat(locale, { weekday: style, timeZone: 'UTC' }));
      return weekdayFormats.get(key).format(new Date(Date.UTC(2023, 0, 1 + day)));
    } catch (_) { return String(day); }
  }

  /* ---------- değişiklik bildirimi ---------- */
  function emitChange(reason) {
    if (state.changeTimer) return;
    state.changeTimer = setTimeout(() => {
      state.changeTimer = 0;
      patchDom(document);
      window.dispatchEvent(new CustomEvent('bl:production-calendar-change', { detail: { reason } }));
    }, 30);
  }

  /* ---------- ortak ayar ---------- */
  function setSettings(next, revision) {
    state.settings = PC.normalizeSettings(next);
    if (revision != null && Number.isFinite(Number(revision))) state.revision = Number(revision);
    state.settingsStatus = 'ready';
    state.settingsSeen = true;
    emitChange('settings');
  }
  async function reloadSettings() {
    state.settingsStatus = 'loading';
    try {
      const res = await fetch(SETTINGS_API, { credentials: 'same-origin', cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || res.statusText);
      setSettings(data.settings, data.revision);
    } catch (_) {
      // Ayar okunamazsa ön tanımlı haftalık tatiller geçerli kalır.
      state.settingsStatus = 'error';
      state.settingsSeen = true;
      emitChange('settings-error');
    }
    return state.settings;
  }
  function ensureSettings() {
    if (state.settingsStatus === 'idle') void reloadSettings();
  }

  /* ---------- ülke tatilleri ---------- */
  const holidayKey = (code, year) => code + '|' + year;
  function holidayEntry(code, year) {
    const entry = state.holidays.get(holidayKey(code, year));
    if (entry && entry.status === 'error' && Date.now() >= entry.retryAt) {
      state.holidays.delete(holidayKey(code, year));
      return null;
    }
    return entry || null;
  }
  function requestHolidays(code, year) {
    const key = holidayKey(code, year);
    if (state.holidays.has(key) || state.pending.has(key)) return;
    state.pending.add(key);
    if (!state.flushTimer) state.flushTimer = setTimeout(flushHolidays, 0);
  }
  function chunk(list, size) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
  }
  async function flushHolidays() {
    state.flushTimer = 0;
    const keys = [...state.pending];
    state.pending.clear();
    if (!keys.length) return;
    for (const key of keys) state.holidays.set(key, { status: 'loading', index: null });
    const countries = [...new Set(keys.map(key => key.slice(0, 2)))];
    const years = [...new Set(keys.map(key => Number(key.slice(3))))].sort();
    const requests = [];
    for (const countryChunk of chunk(countries, MAX_COUNTRIES_PER_REQUEST)) {
      for (const yearChunk of chunk(years, MAX_YEARS_PER_REQUEST)) {
        const url = HOLIDAY_API + '?countries=' + encodeURIComponent(countryChunk.join(',')) + '&years=' + encodeURIComponent(yearChunk.join(','));
        requests.push(fetch(url, { credentials: 'same-origin', cache: 'no-store' })
          .then(res => res.ok ? res.json() : Promise.reject(new Error(String(res.status))))
          .then(data => {
            for (const item of Array.isArray(data && data.items) ? data.items : []) storeHolidays(item);
          })
          .catch(() => {
            for (const code of countryChunk) for (const year of yearChunk) {
              const key = holidayKey(code, year);
              const current = state.holidays.get(key);
              if (!current || current.status === 'loading') state.holidays.set(key, { status: 'error', index: null, retryAt: Date.now() + RETRY_AFTER_MS });
            }
          }));
      }
    }
    await Promise.all(requests);
    // Yanıtta gelmeyen anahtar "yükleniyor"da asılı kalmasın.
    for (const key of keys) {
      const entry = state.holidays.get(key);
      if (entry && entry.status === 'loading') state.holidays.set(key, { status: 'error', index: null, retryAt: Date.now() + RETRY_AFTER_MS });
    }
    emitChange('holidays');
  }
  function storeHolidays(item) {
    const code = PC.countryCode(item && item.countryCode);
    const year = Number(item && item.year);
    if (!code || !Number.isInteger(year)) return;
    const index = new Map();
    for (const row of Array.isArray(item.rows) ? item.rows : []) {
      const iso = PC.isoDate(row && row.date);
      if (!iso) continue;
      if (!index.has(iso)) index.set(iso, []);
      index.get(iso).push(row);
    }
    const unavailable = !item.ok || item.source === 'unavailable';
    state.holidays.set(holidayKey(code, year), {
      status: unavailable ? 'unavailable' : 'ready',
      index,
      source: String(item.source || ''),
      stale: item.stale === true,
      fetchedAt: item.fetchedAt || null,
    });
  }
  function holidaysFor(code) {
    return iso => {
      const entry = state.holidays.get(holidayKey(code, Number(iso.slice(0, 4))));
      return entry && entry.index ? entry.index.get(iso) || [] : [];
    };
  }

  /* ---------- değerlendirme ---------- */
  function assess(country, iso, options = {}) {
    const code = PC.countryCode(country), date = PC.isoDate(iso);
    if (!code || !date) return { result: null, status: 'none' };
    ensureSettings();
    const year = Number(date.slice(0, 4));
    const entry = holidayEntry(code, year);
    if (!entry && options.request !== false) requestHolidays(code, year);
    const result = PC.assess({ country: code, date, settings: state.settings, holidays: holidaysFor(code) });
    return { result, status: entry ? entry.status : 'loading', entry };
  }
  // Ayar ve ilgili yılın tatilleri okunduysa (başarısız olsa bile) değerlendirme kesindir.
  function settled(country, iso) {
    const code = PC.countryCode(country), date = PC.isoDate(iso);
    if (!code || !date) return true;
    if (!state.settingsSeen) return false;
    const entry = holidayEntry(code, Number(date.slice(0, 4)));
    return !!entry && entry.status !== 'loading';
  }
  // Kayıt öncesi kısa bekleme: ilk düzenlemede tatil verisi henüz gelmediyse uyarı
  // kaçmasın. Süre dolarsa eldeki bilgiyle (kapanış + haftalık tatil) devam edilir.
  function whenSettled(country, iso, timeoutMs = 2500) {
    assess(country, iso);
    if (settled(country, iso)) return Promise.resolve(true);
    return new Promise(resolve => {
      const done = ok => { clearTimeout(timer); window.removeEventListener('bl:production-calendar-change', check); resolve(ok); };
      const check = () => { if (settled(country, iso)) done(true); };
      const timer = setTimeout(() => done(settled(country, iso)), timeoutMs);
      window.addEventListener('bl:production-calendar-change', check);
    });
  }
  function previousWorkingDay(country, iso) {
    const code = PC.countryCode(country);
    return PC.previousWorkingDay({ country: code, date: iso, settings: state.settings, holidays: holidaysFor(code) });
  }
  // Ülke kanonik alan + modül bağlamasıyla okunur ("Bangladesh" → BD).
  function rowCountry(row, moduleId) {
    const fields = window.BLCanonicalFields;
    if (!row || !fields || typeof fields.normalizedValue !== 'function') return '';
    try { return PC.countryCode(fields.normalizedValue(row, moduleId === 'orders' ? 'orders' : 'cp', 'country')); }
    catch (_) { return ''; }
  }

  function describe(result) {
    if (!result) return { title: '', lines: [] };
    const lines = [];
    for (const item of result.closures) {
      lines.push(L('Fabrika kapanışı', 'Factory closure') + ': ' + (item.label || L('Kapanış dönemi', 'Closure period'))
        + ' (' + displayDate(item.from) + ' – ' + displayDate(item.to) + ')');
    }
    if (result.holidays.length) {
      const names = result.holidays.map(item => item.name + (item.estimated ? ' ' + L('(tahmini, ±1 gün)', '(estimated, ±1 day)') : ''));
      lines.push(L('Resmi tatil', 'Public holiday') + ': ' + names.join(', '));
    }
    if (result.weeklyRest) lines.push(L('Haftalık tatil', 'Weekly rest day') + ': ' + weekdayName(PC.weekday(result.date)));
    return { title: displayDate(result.date) + ' · ' + countryName(result.country), lines };
  }
  function levelLabel(level) {
    if (level === 'closure') return L('Fabrika kapanışı', 'Factory closure');
    if (level === 'holiday') return L('Resmi tatil', 'Public holiday');
    return L('Haftalık tatil', 'Weekly rest day');
  }

  /* ---------- hücre işareti ---------- */
  function markHtml(result) {
    if (!result) return '';
    const info = describe(result);
    const text = [info.title].concat(info.lines).join('\n');
    return `<span class="exfCalMark" data-level="${esc(result.level)}" role="img" title="${esc(text)}" aria-label="${esc(levelLabel(result.level) + ' · ' + info.lines.join(' · '))}"></span>`;
  }
  const EMPTY_CELL = Object.freeze({ attr: '', mark: '' });
  function cellParts(country, iso) {
    const code = PC.countryCode(country), date = PC.isoDate(iso);
    if (!code || !date) return EMPTY_CELL;
    const { result } = assess(code, date);
    return { attr: ` data-exf-cal="${code}|${date}"`, mark: markHtml(result) };
  }
  function patchDom(root) {
    const scope = root && root.querySelectorAll ? root : document;
    for (const el of scope.querySelectorAll('[data-exf-cal]')) {
      const [code, date] = String(el.dataset.exfCal || '').split('|');
      const { result } = assess(code, date, { request: false });
      const current = el.querySelector('.exfCalMark');
      const html = markHtml(result);
      if (!html) { if (current) current.remove(); continue; }
      const level = result.level;
      if (current && current.dataset.level === level && current.outerHTML === html) continue;
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      const next = tpl.content.firstElementChild;
      if (current) current.replaceWith(next);
      else (el.querySelector('.viewOnlyValue') || el).appendChild(next);
    }
  }

  /* ---------- tarih seçici ---------- */
  function calendarDay(country, iso) {
    const { result } = assess(country, iso);
    if (!result) return null;
    const info = describe(result);
    return { level: result.level, estimated: result.estimatedOnly, title: [info.title].concat(info.lines).join('\n') };
  }
  function calendarLegendHtml(country, isoDates) {
    const code = PC.countryCode(country);
    if (!code) return '';
    const years = [...new Set((isoDates || []).map(iso => Number(String(iso).slice(0, 4))).filter(Number.isInteger))];
    const statuses = years.map(year => { const entry = holidayEntry(code, year); if (!entry) requestHolidays(code, year); return entry ? entry.status : 'loading'; });
    let note = '';
    if (statuses.includes('loading')) note = L('Resmi tatiller yükleniyor…', 'Loading public holidays…');
    else if (statuses.includes('error')) note = L('Resmi tatiller alınamadı; yalnız kapanış dönemleri ve haftalık tatil gösteriliyor.', 'Public holidays could not be loaded; only closure periods and weekly rest days are shown.');
    else if (statuses.includes('unavailable')) note = L('Tatil kaynağına ulaşılamadı; yalnız tahmini bayramlar, kapanış dönemleri ve haftalık tatil gösteriliyor.', 'Holiday source unreachable; only estimated Eid dates, closure periods and weekly rest days are shown.');
    const chip = (level, label) => `<span class="pcLegendItem" data-level="${level}"><i aria-hidden="true"></i>${esc(label)}</span>`;
    return `<div class="pcCalendarLegend" data-pc-country="${code}">`
      + `<strong>${esc(countryName(code))}</strong>`
      + chip('holiday', L('Resmi tatil', 'Public holiday'))
      + chip('closure', L('Kapanış', 'Closure'))
      + chip('weekly', L('Haftalık tatil', 'Weekly rest'))
      + (note ? `<small class="pcLegendNote" role="status">${esc(note)}</small>` : '')
      + `<button type="button" class="pcLegendSettings" data-pc-open-settings="${code}">${esc(L('Takvim ayarları', 'Calendar settings'))}</button>`
      + `</div>`;
  }

  /* ---------- kayıt öncesi onay ---------- */
  let confirmOpen = null;
  function confirmExFactory(input) {
    if (confirmOpen) confirmOpen('cancel');
    const source = input || {};
    const result = source.result;
    const code = PC.countryCode(source.country);
    const info = describe(result);
    const previous = previousWorkingDay(code, result.date);
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'warnOverlay pcConfirmOverlay';
      overlay.dataset.uiMigrated = 'dialog';
      const titleId = 'pcConfirmTitle' + Date.now();
      const estimatedNote = result.estimatedOnly
        ? `<p class="pcConfirmNote">${esc(L('Bayram tarihi ay gözlemine göre ±1 gün kayabilir; resmi ilanı kontrol edin.', 'The Eid date may shift by ±1 day with the moon sighting; check the official announcement.'))}</p>` : '';
      overlay.innerHTML = `<div class="modalCard pcConfirmCard" role="dialog" aria-modal="true" aria-hidden="false" aria-labelledby="${titleId}">
        <div class="modalTitle" id="${titleId}">${esc(L('Ex-Factory çalışılmayan güne denk geliyor', 'Ex-Factory falls on a non-working day'))}</div>
        <p class="pcConfirmLead">${esc(source.orderLabel ? source.orderLabel + ' · ' : '')}${esc(info.title)}</p>
        <ul class="pcConfirmList">${info.lines.map(line => `<li>${esc(line)}</li>`).join('')}</ul>
        ${estimatedNote}
        <p class="pcConfirmNote">${esc(L('Kayıt engellenmez; fabrikayla teyit edilmiş bir tarihse yine de kaydedebilirsiniz.', 'Saving is not blocked; if the factory confirmed this date you can still save it.'))}</p>
        <div class="pcConfirmFoot">
          ${previous ? `<button type="button" class="tbtn primary" data-pc-choice="previous">${esc(L('Önceki iş gününe al', 'Move to previous working day'))}: ${esc(displayDate(previous))} · ${esc(weekdayName(PC.weekday(previous), 'short'))}</button>` : ''}
          <button type="button" class="tbtn${previous ? '' : ' primary'}" data-pc-choice="keep">${esc(L('Yine de kaydet', 'Save anyway'))}</button>
          <button type="button" class="tbtn" data-pc-choice="cancel">${esc(L('Vazgeç', 'Cancel'))}</button>
        </div>
      </div>`;
      document.body.appendChild(overlay);
      const card = overlay.querySelector('.pcConfirmCard');
      let unbind = () => {};
      const finish = choice => {
        if (!overlay.isConnected) return;
        confirmOpen = null;
        unbind();
        overlay.remove();
        resolve(choice === 'previous' ? { action: 'previous', date: previous } : { action: choice === 'keep' ? 'keep' : 'cancel', date: choice === 'keep' ? result.date : '' });
      };
      confirmOpen = finish;
      overlay.addEventListener('click', event => {
        const button = event.target.closest('[data-pc-choice]');
        if (button) finish(button.dataset.pcChoice);
        else if (event.target === overlay) finish('cancel');
      });
      unbind = window.BLUI && typeof window.BLUI.bindDialogKeyboard === 'function'
        ? window.BLUI.bindDialogKeyboard(card, { onEscape: () => finish('cancel') })
        : (() => { const keydown = event => { if (event.key === 'Escape') finish('cancel'); }; overlay.addEventListener('keydown', keydown); card.querySelector('button')?.focus(); return () => overlay.removeEventListener('keydown', keydown); })();
    });
  }

  /* ---------- ayar penceresi ---------- */
  const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
  function settingsCountries(working) {
    const set = new Set(Object.keys(PC.DEFAULT_WEEKLY_REST));
    for (const code of Object.keys(working.weeklyRest)) set.add(code);
    for (const item of working.closures) if (PC.countryCode(item.country)) set.add(PC.countryCode(item.country));
    return [...set].sort((a, b) => countryName(a).localeCompare(countryName(b), isEn() ? 'en' : 'tr'));
  }
  function errorText(error) {
    const at = error && error.index != null ? L(`Kapanış satırı ${error.index + 1}: `, `Closure row ${error.index + 1}: `) : '';
    switch (error && error.code) {
      case 'COUNTRY_INVALID': return at + L('Ülke kodu iki harf olmalı (ör. BD).', 'Country code must be two letters (e.g. BD).');
      case 'DATE_INVALID': return at + L('Başlangıç ve bitiş tarihini girin.', 'Enter a start and end date.');
      case 'RANGE_REVERSED': return at + L('Bitiş tarihi başlangıçtan önce olamaz.', 'End date cannot be before the start date.');
      case 'RANGE_TOO_LONG': return at + L(`Bir dönem en fazla ${PC.MAX_CLOSURE_DAYS} gün olabilir.`, `A period can be at most ${PC.MAX_CLOSURE_DAYS} days.`);
      case 'CLOSURES_TOO_MANY': return L(`En fazla ${PC.MAX_CLOSURES} kapanış dönemi girilebilir.`, `At most ${PC.MAX_CLOSURES} closure periods are allowed.`);
      default: return L('Ayar geçersiz.', 'Settings are invalid.');
    }
  }
  async function openSettings(focusCountry) {
    document.getElementById('pcSettingsModal')?.remove();
    await reloadSettings();
    const editable = canManage();
    const working = JSON.parse(JSON.stringify(state.settings));
    const baseRevision = state.revision;
    const overlay = document.createElement('div');
    overlay.id = 'pcSettingsModal';
    overlay.className = 'warnOverlay pcSettingsOverlay';
    overlay.dataset.uiMigrated = 'dialog';
    overlay.innerHTML = `<div class="modalCard pcSettingsCard" role="dialog" aria-modal="true" aria-hidden="false" aria-labelledby="pcSettingsTitle">
      <div class="pcSettingsHead"><div><div class="modalTitle" id="pcSettingsTitle">${esc(L('Üretim Takvimi', 'Production Calendar'))}</div>
        <p>${esc(L('CP ve Siparişler’de Ex-Factory günü resmi tatile, fabrika kapanışına ya da haftalık tatile denk gelirse uyarı verilir. Kayıt engellenmez. Ayar ekipçe ortaktır; Moderatör yayımıyla dağılır.', 'CP and Orders warn when an Ex-Factory day falls on a public holiday, a factory closure or a weekly rest day. Saving is not blocked. The setting is shared by the team and distributed with the Moderator release.'))}</p></div>
        <button type="button" class="pricingRuleIconBtn" data-pc-close title="${esc(L('Kapat', 'Close'))}" aria-label="${esc(L('Kapat', 'Close'))}"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="pcSettingsBody">
        <div class="pcSection" role="group" aria-labelledby="pcClosureTitle"><div class="pcSectionHead"><strong id="pcClosureTitle">${esc(L('Fabrika kapanış dönemleri', 'Factory closure periods'))}</strong>
          <small>${esc(L('Resmi tatil tek gün olsa da fabrikalar bayramda daha uzun kapanabilir (ör. Bangladeş’te Kurban Bayramı 7–10 gün). Dönemdeki her gün uyarı verir.', 'Factories may close longer than the official holiday (e.g. 7–10 days for Eid al-Adha in Bangladesh). Every day in a period triggers a warning.'))}</small></div>
          <div class="pcClosureList" data-pc-closures></div>
          ${editable ? `<button type="button" class="tbtn" data-pc-add-closure><svg class="ic"><use href="#i-plus"/></svg>${esc(L('Kapanış dönemi ekle', 'Add closure period'))}</button>` : ''}
        </div>
        <div class="pcSection" role="group" aria-labelledby="pcWeeklyTitle"><div class="pcSectionHead"><strong id="pcWeeklyTitle">${esc(L('Haftalık tatil', 'Weekly rest day'))}</strong>
          <small>${esc(L('Ön tanımlı: Bangladeş ve Mısır Cuma, diğer üretim ülkeleri Pazar. Hiç gün seçilmezse o ülke için haftalık tatil uyarısı verilmez.', 'Default: Friday for Bangladesh and Egypt, Sunday for other production countries. With no day selected, no weekly rest warning is given for that country.'))}</small></div>
          <div class="pcWeeklyTable" data-pc-weekly></div>
        </div>
      </div>
      <div class="pcSettingsFoot"><span class="pcSettingsStatus" role="status" data-pc-status>${editable ? '' : esc(L('Değiştirmek için iş kuralı yönetim yetkisi gerekir.', 'Business-rule management permission is required to change this.'))}</span>
        <button type="button" class="tbtn" data-pc-close>${esc(editable ? L('Vazgeç', 'Cancel') : L('Kapat', 'Close'))}</button>
        ${editable ? `<button type="button" class="navActionBtn" data-pc-save><svg class="ic"><use href="#i-device-floppy"/></svg>${esc(L('Kaydet', 'Save'))}</button>` : ''}</div>
    </div>`;
    document.body.appendChild(overlay);
    const card = overlay.querySelector('.pcSettingsCard');
    const status = overlay.querySelector('[data-pc-status]');
    const disabled = editable ? '' : ' disabled';

    function countryOptions(selected) {
      const list = settingsCountries(working);
      if (selected && !list.includes(selected)) list.push(selected);
      return list.map(code => `<option value="${code}"${code === selected ? ' selected' : ''}>${esc(countryName(code))} (${code})</option>`).join('');
    }
    function renderClosures() {
      const host = overlay.querySelector('[data-pc-closures]');
      if (!working.closures.length) {
        host.innerHTML = `<div class="pcEmpty">${esc(L('Kapanış dönemi yok. Yalnız resmi tatiller ve haftalık tatil uyarı verir.', 'No closure periods. Only public holidays and weekly rest days trigger warnings.'))}</div>`;
        return;
      }
      host.innerHTML = working.closures.map((item, index) => `<div class="pcClosureRow" data-pc-row="${index}">
        <label><span>${esc(L('Ülke', 'Country'))}</span><select data-pc-field="country"${disabled}>${countryOptions(item.country)}</select></label>
        <label><span>${esc(L('Başlangıç', 'Start'))}</span><input type="date" data-pc-field="from" value="${esc(item.from)}"${disabled}></label>
        <label><span>${esc(L('Bitiş', 'End'))}</span><input type="date" data-pc-field="to" value="${esc(item.to)}"${disabled}></label>
        <label class="pcClosureLabel"><span>${esc(L('Açıklama', 'Label'))}</span><input type="text" maxlength="${PC.MAX_LABEL}" data-pc-field="label" value="${esc(item.label)}" placeholder="${esc(L('ör. Kurban Bayramı kapanışı', 'e.g. Eid al-Adha closure'))}"${disabled}></label>
        ${editable ? `<button type="button" class="pricingRuleIconBtn" data-pc-remove="${index}" title="${esc(L('Dönemi sil', 'Remove period'))}" aria-label="${esc(L('Dönemi sil', 'Remove period'))}"><svg class="ic"><use href="#i-trash"/></svg></button>` : ''}
      </div>`).join('');
    }
    function renderWeekly() {
      const host = overlay.querySelector('[data-pc-weekly]');
      const head = `<div class="pcWeeklyRow pcWeeklyHead"><span>${esc(L('Ülke', 'Country'))}</span>${WEEK_ORDER.map(day => `<span>${esc(weekdayName(day, 'short'))}</span>`).join('')}<span></span></div>`;
      host.innerHTML = head + settingsCountries(working).map(code => {
        const custom = Object.prototype.hasOwnProperty.call(working.weeklyRest, code);
        const days = PC.weeklyRestFor(working, code);
        return `<div class="pcWeeklyRow" data-pc-country="${code}"${code === focusCountry ? ' data-pc-focus="1"' : ''}><span>${esc(countryName(code))} <small>${code}</small></span>`
          + WEEK_ORDER.map(day => `<label class="pcDay"><input type="checkbox" data-pc-day="${day}"${days.includes(day) ? ' checked' : ''}${disabled} aria-label="${esc(countryName(code) + ' · ' + weekdayName(day))}"></label>`).join('')
          + `<span>${custom ? `<small class="pcCustom">${esc(L('Özel', 'Custom'))}</small>${editable ? `<button type="button" class="tbtn pcResetBtn" data-pc-reset="${code}">${esc(L('Varsayılan', 'Default'))}</button>` : ''}` : `<small>${esc(L('Varsayılan', 'Default'))}</small>`}</span></div>`;
      }).join('');
    }
    renderClosures();
    renderWeekly();
    if (typeof enhanceAllDateInputs === 'function') enhanceAllDateInputs(overlay);

    const close = () => { unbind(); overlay.remove(); };
    const unbind = window.BLUI && typeof window.BLUI.bindDialogKeyboard === 'function'
      ? window.BLUI.bindDialogKeyboard(card, { onEscape: close }) : () => {};
    overlay.querySelector('[data-pc-focus]')?.scrollIntoView({ block: 'nearest' });

    overlay.addEventListener('click', event => {
      if (event.target === overlay || event.target.closest('[data-pc-close]')) { close(); return; }
      if (!editable) return;
      if (event.target.closest('[data-pc-add-closure]')) {
        const country = PC.countryCode(focusCountry) || 'BD';
        working.closures.push({ id: '', country, from: '', to: '', label: '' });
        renderClosures();
        if (typeof enhanceAllDateInputs === 'function') enhanceAllDateInputs(overlay);
        overlay.querySelector(`[data-pc-row="${working.closures.length - 1}"] [data-pc-field="from"]`)?.closest('label')?.querySelector('input:not([type="date"])')?.focus();
        status.textContent = '';
        return;
      }
      const remove = event.target.closest('[data-pc-remove]');
      if (remove) {
        working.closures.splice(Number(remove.dataset.pcRemove), 1);
        renderClosures();
        if (typeof enhanceAllDateInputs === 'function') enhanceAllDateInputs(overlay);
        renderWeekly();
        status.textContent = '';
        return;
      }
      const reset = event.target.closest('[data-pc-reset]');
      if (reset) { delete working.weeklyRest[reset.dataset.pcReset]; renderWeekly(); status.textContent = ''; return; }
      if (event.target.closest('[data-pc-save]')) void save(event.target.closest('[data-pc-save]'));
    });
    overlay.addEventListener('change', event => {
      if (!editable) return;
      const day = event.target.closest('[data-pc-day]');
      if (day) {
        const code = day.closest('[data-pc-country]').dataset.pcCountry;
        const days = new Set(PC.weeklyRestFor(working, code));
        if (day.checked) days.add(Number(day.dataset.pcDay)); else days.delete(Number(day.dataset.pcDay));
        working.weeklyRest[code] = PC.normalizeWeekdays([...days]);
        renderWeekly();
        status.textContent = '';
        return;
      }
      const field = event.target.closest('[data-pc-field]');
      const row = field && field.closest('[data-pc-row]');
      if (!row) return;
      const item = working.closures[Number(row.dataset.pcRow)];
      if (!item) return;
      const key = field.dataset.pcField;
      item[key] = key === 'from' || key === 'to'
        ? (typeof dateValueISO === 'function' ? dateValueISO(field) : field.value)
        : field.value;
      if (key === 'from' && item.from && !item.to) {
        item.to = item.from;
        renderClosures();
        if (typeof enhanceAllDateInputs === 'function') enhanceAllDateInputs(overlay);
      }
      if (key === 'country') renderWeekly();
      status.textContent = '';
    });

    async function save(button) {
      const payload = { version: PC.VERSION, weeklyRest: working.weeklyRest, closures: working.closures.map(item => ({ ...item, label: String(item.label || '').trim() })) };
      const check = PC.validateSettings(payload);
      if (!check.ok) { status.textContent = check.errors.slice(0, 3).map(errorText).join(' '); return; }
      button.disabled = true;
      status.textContent = L('Kaydediliyor…', 'Saving…');
      try {
        const res = await fetch(SETTINGS_API, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'If-Match': String(baseRevision), ...(window.BL_CLIENT_ID ? { 'X-Client-Id': window.BL_CLIENT_ID } : {}) },
          body: JSON.stringify({ settings: payload }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 409) {
          status.textContent = L('Bu ayarı başka biri değiştirdi. Pencereyi kapatıp yeniden açın; son hali yüklenir.', 'Someone else changed this setting. Close and reopen the window to load the latest version.');
          return;
        }
        if (!res.ok) {
          status.textContent = Array.isArray(data.details) && data.details.length ? data.details.slice(0, 3).map(errorText).join(' ') : L('Üretim takvimi kaydedilemedi.', 'Production calendar could not be saved.');
          return;
        }
        setSettings(data.settings, data.revision);
        toast(L('Üretim takvimi kaydedildi.', 'Production calendar saved.'));
        close();
      } catch (_) {
        status.textContent = L('Üretim takvimi kaydedilemedi.', 'Production calendar could not be saved.');
      } finally {
        if (button.isConnected) button.disabled = false;
      }
    }
  }

  document.addEventListener('click', event => {
    const button = event.target.closest && event.target.closest('[data-pc-open-settings]');
    if (!button) return;
    event.preventDefault();
    void openSettings(button.dataset.pcOpenSettings || '');
  });

  window.BLProductionCalendarRuntime = Object.freeze({
    assess, settled, whenSettled, previousWorkingDay, describe, rowCountry, cellParts, markHtml, patchDom,
    calendarDay, calendarLegendHtml, confirmExFactory, openSettings, reloadSettings, setSettings,
    settings: () => state.settings, countryName,
  });
})();
