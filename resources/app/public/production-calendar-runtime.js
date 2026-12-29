/* Buyer Log — Üretim takvimi çalışma katmanı (CP / Orders Ex-Factory, Retail, MB).
 *
 * Kural public/production-calendar.js'tedir (BLProductionCalendar). Burada:
 *  - Ortak ayar (haftalık tatil + fabrika kapanış dönemleri) okunur/kaydedilir.
 *  - Ülke tatilleri ülke × yıl başına bir kez, yalnız bir tarih hücresi ya da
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
    changeReasons: new Set(),
  };
  // Hücre durumu önbelleği (bkz. cellState); ayar/tatil yazılınca boşalır.
  const CELL_CACHE_LIMIT = 20000;
  const cellCache = new Map();
  let makerScopes = null;
  function clearCellCache() { cellCache.clear(); makerScopes = null; }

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
  // Kısa aralıkta gelen değişiklikler tek olayda birleşir; hiçbir neden kaybolmaz.
  function emitChange(reason) {
    state.changeReasons.add(reason);
    if (state.changeTimer) return;
    state.changeTimer = setTimeout(() => {
      state.changeTimer = 0;
      const reasons = [...state.changeReasons];
      state.changeReasons.clear();
      patchDom(document);
      window.dispatchEvent(new CustomEvent('bl:production-calendar-change', { detail: { reason: reasons[0], reasons } }));
    }, 30);
  }

  /* ---------- ortak ayar ---------- */
  function setSettings(next, revision) {
    state.settings = PC.normalizeSettings(next);
    clearCellCache();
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
    clearCellCache();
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
    const result = PC.assess({ country: code, date, settings: state.settings, holidays: holidaysFor(code), makers: options.makers });
    return { result, status: entry ? entry.status : 'loading', entry };
  }
  // Uzun tatil/kapanış sonrası ilk iş günleri (geri dönüş riski). Çalışılmayan
  // günde null döner; o gün zaten assess ile işaretlenir.
  function restart(country, iso, makers) {
    const code = PC.countryCode(country), date = PC.isoDate(iso);
    if (!code || !date) return null;
    return PC.restartRisk({ country: code, date, settings: state.settings, holidays: holidaysFor(code), makers });
  }
  // Türkiye katmanı yalnız ulusal tatillerden oluşur. Fabrika kuralları ve
  // haftalık tatil yalnız üretim ülkesinin assess sonucunda kalır.
  const publicOnly = { weeklyRest: { TR: [] }, closures: [] };
  function turkeyHoliday(iso, request = true) {
    const year = Number(iso.slice(0, 4)), entry = holidayEntry('TR', year);
    if (!entry && request) requestHolidays('TR', year);
    const rows = entry?.index?.get(iso);
    return rows ? PC.assess({ country: 'TR', date: iso, holidays: rows, settings: publicOnly }) : null;
  }
  function calendarCodes(code) { return code && code !== 'TR' ? [code, 'TR'] : ['TR']; }
  function settled(country, iso) {
    const code = PC.countryCode(country), date = PC.isoDate(iso);
    if (!date) return true;
    if (code && !state.settingsSeen) return false;
    return calendarCodes(code).every(cc => {
      const entry = holidayEntry(cc, Number(date.slice(0, 4)));
      return !!entry && entry.status !== 'loading';
    });
  }
  function whenSettled(country, iso, timeoutMs = 2500) {
    if (!PC.isoDate(iso)) return Promise.resolve(true);
    if (country) assess(country, iso);
    if (country !== 'TR') turkeyHoliday(iso);
    if (settled(country, iso)) return Promise.resolve(true);
    return new Promise(resolve => {
      const done = ok => { clearTimeout(timer); window.removeEventListener('bl:production-calendar-change', check); resolve(ok); };
      const check = () => { if (settled(country, iso)) done(true); };
      const timer = setTimeout(() => done(settled(country, iso)), timeoutMs);
      window.addEventListener('bl:production-calendar-change', check);
    });
  }
  /* CP Takvim Çakışmaları paneli için toplu değerlendirici: hücre işaretiyle
     aynı kural, eldeki tatillerle; eksik yılları ister. */
  // track (isteğe bağlı): {loading, failed} — eksik/başarısız tatil yılı görüldü mü.
  function evaluator(track) {
    ensureSettings();
    return PC.createEvaluator({
      settings: state.settings,
      today: localToday(),
      holidays: (code, iso) => {
        const year = Number(iso.slice(0, 4)), entry = holidayEntry(code, year);
        if (!entry) requestHolidays(code, year);
        if (track) {
          if (!entry || entry.status === 'loading') track.loading = true;
          else if (entry.status === 'error' || entry.status === 'unavailable') track.failed = true;
        }
        return entry && entry.index ? entry.index.get(iso) || [] : [];
      },
    });
  }
  function localToday() {
    const now = new Date(), pad = value => String(value).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }
  function previousWorkingDay(country, iso, makers) {
    const code = PC.countryCode(country);
    const production = holidaysFor(code), tr = holidaysFor('TR');
    const holidays = code === 'TR' ? production : day => production(day).concat(tr(day));
    return PC.previousWorkingDay({ country: code, date: iso, settings: state.settings, holidays, makers });
  }
  // Ülke kanonik alan + modül bağlamasıyla okunur ("Bangladesh" → BD).
  function rowCountry(row, moduleId) {
    const fields = window.BLCanonicalFields;
    if (!row || !fields || typeof fields.normalizedValue !== 'function') return '';
    try { return PC.countryCode(fields.normalizedValue(row, moduleId === 'orders' ? 'orders' : 'cp', 'country')); }
    catch (_) { return ''; }
  }
  // Üreticiye özel kapanış için siparişin Üretici ve Alt Üretici değerleri.
  function rowMakers(row, moduleId) {
    const fields = window.BLCanonicalFields;
    if (!row || !fields || typeof fields.value !== 'function') return [];
    const mod = moduleId === 'orders' ? 'orders' : 'cp';
    const out = [];
    for (const id of ['manufacturer', 'subManufacturer']) {
      try { const value = String(fields.value(row, mod, id) ?? '').trim(); if (value) out.push(value); } catch (_) {}
    }
    return out;
  }
  const makerKeys = makers => [...new Set((Array.isArray(makers) ? makers : []).map(PC.makerKey).filter(Boolean))].sort();
  const spanText = span => (span.holidays.length ? span.holidays.join(', ') : '') + (span.closures.length ? (span.holidays.length ? ' · ' : '') + span.closures.map(item => item.label || L('Kapanış dönemi', 'Closure period')).join(', ') : '')
    + ' (' + displayDate(span.from) + ' – ' + displayDate(span.to) + ', ' + span.days + ' ' + L('gün', 'days') + ')';
  function describeRestart(risk, country) {
    if (!risk) return { title: '', lines: [] };
    return {
      title: countryName(PC.countryCode(country) || risk.country),
      lines: [L(`Uzun tatil/kapanış sonrası ${risk.workingDay}. iş günü`, `Working day ${risk.workingDay} after a long holiday/closure`) + ': ' + spanText(risk),
        L('Üretime geri dönüş yavaş olabilir; yükleme tarihini fabrikayla teyit edin.', 'Production may restart slowly; confirm the loading date with the factory.')],
    };
  }

  function describe(result) {
    if (!result) return { title: '', lines: [] };
    const lines = [];
    for (const item of result.closures) {
      lines.push(L('Fabrika kapanışı', 'Factory closure') + (item.manufacturer ? ' (' + item.manufacturer + ')' : '') + ': ' + (item.label || L('Kapanış dönemi', 'Closure period'))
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
    if (level === 'restart') return L('Tatil sonrası dönüş riski', 'Post-holiday restart risk');
    return L('Haftalık tatil', 'Weekly rest day');
  }

  /* ---------- hücre işareti ---------- */
  function dayWarning(result, risk, tr, iso) {
    if (!result && !risk && !tr) return null;
    const info = result ? describe(result) : risk ? describeRestart(risk, risk.country) : null;
    const turkey = !!tr || (result?.country === 'TR' && result.holidays.length > 0);
    const level = result?.level || (risk ? 'restart' : 'holiday');
    const text = [];
    if (info) text.push(risk ? displayDate(iso) + ' · ' + info.title : info.title, ...info.lines);
    if (tr) {
      const extra = describe(tr);
      text.push(extra.title, ...extra.lines);
    }
    return { level: level === 'holiday' && (!result || result.country === 'TR') ? 'turkey' : level, turkey, estimated: !!(result?.estimatedOnly || tr?.estimatedOnly), title: text.join('\n') };
  }
  function markHtml(result, risk, tr, iso) {
    const off = dayWarning(result, risk, tr, iso);
    if (!off) return '';
    const text = esc(off.title);
    return `<span class="exfCalMark" data-level="${off.level}"${off.turkey ? ' data-cal-tr="1"' : ''} role="img" title="${text}" aria-label="${text}"></span>`;
  }
  const EMPTY_CELL = Object.freeze({ attr: '', mark: '' });
  // Hücre durumu: çalışılmayan gün ya da (değilse) tatil sonrası dönüş riski.
  /* Hücre durumu önbelleği (CP/Siparişler çiziminin sıcak yolu; dönüş riski taraması
     hücre başına assess'in ~3 katı): aynı ülke + gün — o ülkede üreticiye özel kapanış
     varsa yalnız ilgili üretici kapsamı — bir kez hesaplanır. Yalnız ayar okunmuş ve
     o yılın tatil verisi kesinleşmişken (ready/unavailable) saklanır; yüklenen/hatalı
     yıl her çizimde yeniden denenir. Ayar ya da tatil verisi yazılınca boşalır. */
  function makerScope(code, keys) {
    if (!keys.length) return '';
    if (!makerScopes) {
      makerScopes = new Set();
      for (const item of state.settings.closures) if (item.manufacturer) makerScopes.add(item.country + '|' + PC.makerKey(item.manufacturer));
    }
    return keys.filter(key => makerScopes.has(code + '|' + key)).join('~');
  }
  function cellState(code, date, makers, request) {
    const entry = state.settingsSeen ? holidayEntry(code, Number(date.slice(0, 4))) : null;
    const final = !!entry && (entry.status === 'ready' || entry.status === 'unavailable');
    const key = final ? code + '|' + date + '|' + makerScope(code, makers) : '';
    if (key && cellCache.has(key)) return cellCache.get(key);
    const { result } = assess(code, date, { makers, request });
    const value = { result, risk: result ? null : restart(code, date, makers) };
    if (key) {
      if (cellCache.size >= CELL_CACHE_LIMIT) cellCache.clear();
      cellCache.set(key, value);
    }
    return value;
  }
  function cellMark(code, date, keys, request) {
    const tr = code === 'TR' ? null : turkeyHoliday(date, request);
    if (!code) return tr ? markHtml(null, null, tr) : '';
    const { result, risk } = cellState(code, date, keys, request);
    return markHtml(result, risk, tr, date);
  }
  // Boş üretim ülkesi: Retail / MB veya ülkesi henüz bilinmeyen Ex-F.
  function cellParts(country, iso, makers) {
    const code = PC.countryCode(country), date = PC.isoDate(iso);
    if (!date) return EMPTY_CELL;
    const keys = code ? makerKeys(makers) : [];
    return { attr: ` data-exf-cal="${code}|${date}|${esc(keys.join('~'))}"`, mark: cellMark(code, date, keys, true) };
  }
  function patchDom(root) {
    const scope = root && root.querySelectorAll ? root : document;
    for (const el of scope.querySelectorAll('[data-exf-cal]')) {
      const [code, date, keys] = String(el.dataset.exfCal || '').split('|');
      if (!date) continue;
      const current = el.querySelector('.exfCalMark');
      const html = cellMark(code, date, keys ? keys.split('~') : [], false);
      if (!html) { if (current) current.remove(); continue; }
      if (current && current.outerHTML === html) continue;
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      const next = tpl.content.firstElementChild;
      if (current) current.replaceWith(next);
      else (el.querySelector('.viewOnlyValue') || el).appendChild(next);
    }
  }

  /* ---------- tarih seçici ---------- */
  // 2429 sayılı Kanun kapsamındaki sabit, tam gün tatiller. Kaynak gecikirse
  // veya gün eksikse yalnız uyarıyı tamamla, iş günü hesabını değiştirme.
  const fixedTurkeyDays = {
    '01-01': ['Yılbaşı', "New Year's Day"],
    '04-23': ['Ulusal Egemenlik ve Çocuk Bayramı', "National Sovereignty and Children's Day"],
    '05-01': ['Emek ve Dayanışma Günü', 'Labour and Solidarity Day', 2009],
    '05-19': ['Atatürk’ü Anma, Gençlik ve Spor Bayramı', 'Commemoration of Atatürk, Youth and Sports Day'],
    '07-15': ['Demokrasi ve Millî Birlik Günü', 'Democracy and National Unity Day', 2017],
    '08-30': ['Zafer Bayramı', 'Victory Day'],
    '10-29': ['Cumhuriyet Bayramı', 'Republic Day'],
  };
  function fixedTurkeyHoliday(iso, settings, makers) {
    const day = fixedTurkeyDays[iso.slice(5)];
    if (!day) return null;
    const [tr, en, since = 2000] = day, year = Number(iso.slice(0, 4));
    if (year < since || year > 2100) return null;
    return PC.assess({ country: 'TR', date: iso, holidays: [{ date: iso, name: L(tr, en) }], settings, makers });
  }
  // Kayıt/yapıştırma kontrolü (forDisplay=false) yalnız asıl takvimi kullanır.
  function calendarDay(country, iso, makers, forDisplay = true) {
    if (!PC.isoDate(iso)) return null;
    const code = PC.countryCode(country);
    let result = code ? assess(code, iso, { makers }).result : null;
    let tr = code === 'TR' ? null : turkeyHoliday(iso);
    if (forDisplay) {
      if (code !== 'TR') tr ||= fixedTurkeyHoliday(iso, publicOnly);
      else if (!result?.holidays.length) result = fixedTurkeyHoliday(iso, state.settings, makers) || result;
    }
    const risk = forDisplay && code && !result ? restart(code, iso, makers) : null;
    return dayWarning(result, risk, tr, iso);
  }
  function calendarLegendHtml(country, isoDates) {
    const code = PC.countryCode(country);
    const years = [...new Set((isoDates || []).map(iso => Number(String(iso).slice(0, 4))).filter(Number.isInteger))];
    const notes = [];
    for (const cc of calendarCodes(code)) {
      const statuses = years.map(year => {
        const entry = holidayEntry(cc, year);
        if (!entry) requestHolidays(cc, year);
        return entry ? entry.status : 'loading';
      });
      if (statuses.includes('loading')) notes.push(countryName(cc) + ' · ' + L('Resmi tatiller yükleniyor…', 'Loading public holidays…'));
      else if (statuses.includes('error') || statuses.includes('unavailable')) notes.push(countryName(cc) + ' · ' + L('Tatil listesi eksik olabilir.', 'The holiday list may be incomplete.'));
    }
    const chip = (level, label) => `<span class="pcLegendItem" data-level="${level}"><i aria-hidden="true"></i>${esc(label)}</span>`;
    const holiday = cc => chip(cc === 'TR' ? 'turkey' : 'holiday', countryName(cc) + ' · ' + L('Resmi tatil', 'Public holiday'));
    return `<div class="pcCalendarLegend" data-pc-country="${code || 'TR'}">`
      + (code && code !== 'TR' ? holiday(code) : '') + holiday('TR')
      + (code ? chip('closure', L('Kapanış', 'Closure')) + chip('weekly', L('Haftalık tatil', 'Weekly rest')) + chip('restart', L('Dönüş riski', 'Restart risk')) : '')
      + (notes.length ? `<small class="pcLegendNote" role="status">${esc(notes.join(' · '))}</small>` : '')
      + (code ? `<button type="button" class="pcLegendSettings" data-pc-open-settings="${code}">${esc(L('Takvim ayarları', 'Calendar settings'))}</button>` : '')
      + '</div>';
  }

  /* ---------- kayıt öncesi onay ---------- */
  let confirmOpen = null;
  function confirmExFactory(input) {
    if (confirmOpen) confirmOpen('cancel');
    const source = input || {};
    const { warnings, date } = source;
    const code = PC.countryCode(source.country);
    const candidate = code ? previousWorkingDay(code, date, source.makers) : '';
    // Yıl değiştiğinde henüz yüklenmemiş bir günü iş günü diye önermeyelim.
    const previous = candidate && settled(code, candidate) ? candidate : '';
    const title = code ? L('Ex-Factory çalışılmayan güne denk geliyor', 'Ex-Factory falls on a non-working day')
      : L('Resmi tatil uyarısı', 'Public holiday warning');
    const items = warnings.map(({ label, off }) => {
      const [heading, ...lines] = off.title.split('\n');
      return `<li><span class="exfCalMark" data-level="${off.level}"${off.turkey ? ' data-cal-tr="1"' : ''} aria-hidden="true"></span> <b>${esc(label)} · ${esc(heading)}</b><br>${lines.map(esc).join('<br>')}</li>`;
    }).join('');
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'warnOverlay pcConfirmOverlay';
      overlay.dataset.uiMigrated = 'dialog';
      const titleId = 'pcConfirmTitle' + Date.now();
      const estimatedNote = warnings.some(item => item.off.estimated)
        ? `<p class="pcConfirmNote">${esc(L('Bayram tarihi ay gözlemine göre ±1 gün kayabilir; resmi ilanı kontrol edin.', 'The Eid date may shift by ±1 day with the moon sighting; check the official announcement.'))}</p>` : '';
      overlay.innerHTML = `<div class="modalCard pcConfirmCard blMotionEnter" role="dialog" aria-modal="true" aria-hidden="false" aria-labelledby="${titleId}">
        <div class="modalTitle" id="${titleId}">${esc(title)}</div>
        ${source.orderLabel ? `<p class="pcConfirmLead">${esc(source.orderLabel)}</p>` : ''}
        <ul class="pcConfirmList">${items}</ul>
        ${estimatedNote}
        <p class="pcConfirmNote">${esc(L('Kayıt engellenmez. Tarihi koruyabilir veya geri dönüp değiştirebilirsiniz.', 'You can keep the date or go back and change it.'))}</p>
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
        resolve(choice === 'previous' ? { action: 'previous', date: previous } : { action: choice === 'keep' ? 'keep' : 'cancel', date: choice === 'keep' ? date : '' });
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
      case 'MANUFACTURER_INVALID': return at + L('Üretici adı harf ya da rakam içermeli.', 'Manufacturer name must contain letters or digits.');
      case 'RESTART_INVALID': return error.field === 'rampWorkingDays'
        ? L(`Dönüş süresi ${error.min}–${error.max} iş günü olmalı.`, `Restart window must be ${error.min}–${error.max} working days.`)
        : L(`Uzun dönem ${(error.min ?? 2)}–${(error.max ?? 14)} gün olmalı.`, `Long period must be ${(error.min ?? 2)}–${(error.max ?? 14)} days.`);
      default: return L('Ayar geçersiz.', 'Settings are invalid.');
    }
  }
  async function openSettings(focusCountry) {
    document.getElementById('pcSettingsModal')?.remove();
    await reloadSettings();
    const editable = canManage();
    const working = JSON.parse(JSON.stringify(state.settings));
    const baseRevision = state.revision;
    const disabled = editable ? '' : ' disabled';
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
        <div class="pcSection" role="group" aria-labelledby="pcRestartTitle"><div class="pcSectionHead"><strong id="pcRestartTitle">${esc(L('Tatil sonrası dönüş riski', 'Post-holiday restart risk'))}</strong>
          <small>${esc(L('Uzun bir tatil ya da kapanıştan sonraki ilk iş günlerine düşen Ex-Factory hücrede ve CP Araçlar › Takvim Çakışmaları’nda işaretlenir; işçilerin dönüşü ve üretimin toparlanması zaman alır. Dönüş süresi 0 olursa bu uyarı kapanır.', 'An Ex-Factory on the first working days after a long holiday or closure is marked in the cell and in CP Tools › Calendar Conflicts; workers return and production recovers slowly. A restart window of 0 turns this warning off.'))}</small></div>
          <div class="pcRestartRow">
            <label><span>${esc(L('Uzun dönem (en az gün)', 'Long period (minimum days)'))}</span><input type="number" min="${PC.RESTART_LIMITS.minSpanDays[0]}" max="${PC.RESTART_LIMITS.minSpanDays[1]}" step="1" data-pc-restart="minSpanDays" value="${esc(working.restart.minSpanDays)}"${disabled}></label>
            <label><span>${esc(L('Dönüş süresi (iş günü)', 'Restart window (working days)'))}</span><input type="number" min="${PC.RESTART_LIMITS.rampWorkingDays[0]}" max="${PC.RESTART_LIMITS.rampWorkingDays[1]}" step="1" data-pc-restart="rampWorkingDays" value="${esc(working.restart.rampWorkingDays)}"${disabled}></label>
          </div>
        </div>
        <div class="pcSection" role="group" aria-labelledby="pcSuggestTitle"><div class="pcSectionHead"><strong id="pcSuggestTitle">${esc(L('Tatillerden kapanış önerisi', 'Closure suggestions from holidays'))}</strong>
          <small>${esc(L('Seçilen ülkede önümüzdeki 12 ayda uzun dönem sayılan resmi tatiller. Fabrikalar bu dönemlerde çoğu zaman kapanır; uygun olanı kapanış olarak ekleyip gerekirse uzatın. Mevcut kapanışla çakışan dönem önerilmez.', 'Public holidays in the selected country over the next 12 months that count as a long period. Factories often close then; add the right ones as closures and extend them if needed. Periods overlapping an existing closure are not suggested.'))}</small></div>
          <label class="pcSuggestCountry"><span>${esc(L('Ülke', 'Country'))}</span><select data-pc-suggest-country></select></label>
          <div class="pcSuggestList" data-pc-suggestions role="status" aria-live="polite"></div>
        </div>
      </div>
      <div class="pcSettingsFoot"><span class="pcSettingsStatus" role="status" data-pc-status>${editable ? '' : esc(L('Değiştirmek için iş kuralı yönetim yetkisi gerekir.', 'Business-rule management permission is required to change this.'))}</span>
        <button type="button" class="tbtn" data-pc-close>${esc(editable ? L('Vazgeç', 'Cancel') : L('Kapat', 'Close'))}</button>
        ${editable ? `<button type="button" class="navActionBtn" data-pc-save><svg class="ic"><use href="#i-device-floppy"/></svg>${esc(L('Kaydet', 'Save'))}</button>` : ''}</div>
    </div>`;
    document.body.appendChild(overlay);
    const card = overlay.querySelector('.pcSettingsCard');
    const status = overlay.querySelector('[data-pc-status]');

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
        <label class="pcClosureMaker"><span>${esc(L('Üretici (isteğe bağlı)', 'Manufacturer (optional)'))}</span><input type="text" maxlength="${PC.MAX_MAKER}" data-pc-field="manufacturer" list="pcMakerOptions" value="${esc(item.manufacturer || '')}" placeholder="${esc(L('Tüm üreticiler', 'All manufacturers'))}"${disabled}></label>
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
    // Üretici önerileri: CP verisi yüklüyse bilinen Üretici / Alt Üretici adları.
    const makerOptions = typeof window.BLProductionCalendarMakerOptions === 'function' ? window.BLProductionCalendarMakerOptions() : [];
    if (makerOptions.length) card.insertAdjacentHTML('beforeend', `<datalist id="pcMakerOptions">${makerOptions.map(name => `<option value="${esc(name)}"></option>`).join('')}</datalist>`);
    const suggestSelect = overlay.querySelector('[data-pc-suggest-country]');
    const suggestCodes = settingsCountries(working);
    const firstSuggest = PC.countryCode(focusCountry) || (suggestCodes.includes('BD') ? 'BD' : suggestCodes[0]);
    suggestSelect.innerHTML = suggestCodes.map(code => `<option value="${code}"${code === firstSuggest ? ' selected' : ''}>${esc(countryName(code))} (${code})</option>`).join('');
    function renderSuggestions() {
      const host = overlay.querySelector('[data-pc-suggestions]');
      const code = PC.countryCode(suggestSelect.value);
      if (!host || !code) return;
      const from = localToday(), to = PC.addDays(from, 365);
      const statuses = [Number(from.slice(0, 4)), Number(to.slice(0, 4))].map(year => {
        const entry = holidayEntry(code, year);
        if (!entry) requestHolidays(code, year);
        return entry ? entry.status : 'loading';
      });
      if (statuses.includes('loading')) { host.innerHTML = `<div class="pcEmpty">${esc(L('Resmi tatiller yükleniyor…', 'Loading public holidays…'))}</div>`; return; }
      const note = statuses.includes('error') || statuses.includes('unavailable')
        ? `<div class="pcEmpty">${esc(L('Tatil kaynağına ulaşılamadı; öneriler eksik olabilir.', 'Holiday source unreachable; suggestions may be incomplete.'))}</div>` : '';
      const list = PC.suggestClosures({ country: code, from, to, holidays: holidaysFor(code), settings: working });
      if (!list.length) { host.innerHTML = note + `<div class="pcEmpty">${esc(L('Bu ülke için önerilecek uzun tatil dönemi yok.', 'No long holiday period to suggest for this country.'))}</div>`; return; }
      host.innerHTML = note + list.map((item, index) => `<div class="pcSuggestRow">
        <span><b>${esc(item.holidays.join(', '))}</b>${item.estimated ? ` <small>${esc(L('(tahmini, ±1 gün)', '(estimated, ±1 day)'))}</small>` : ''}</span>
        <span>${esc(displayDate(item.from))} – ${esc(displayDate(item.to))} · ${item.days} ${esc(L('gün', 'days'))}</span>
        ${editable ? `<button type="button" class="tbtn" data-pc-suggest-add="${index}">${esc(L('Kapanış olarak ekle', 'Add as closure'))}</button>` : ''}
      </div>`).join('');
      host._pcSuggestions = list;
    }
    const onCalendarChange = event => { if (overlay.isConnected && event.detail && event.detail.reason === 'holidays') renderSuggestions(); };
    window.addEventListener('bl:production-calendar-change', onCalendarChange);
    renderClosures();
    renderWeekly();
    renderSuggestions();
    if (typeof enhanceAllDateInputs === 'function') enhanceAllDateInputs(overlay);

    const close = () => { unbind(); window.removeEventListener('bl:production-calendar-change', onCalendarChange); overlay.remove(); };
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
      const suggestion = event.target.closest('[data-pc-suggest-add]');
      if (suggestion) {
        const item = (overlay.querySelector('[data-pc-suggestions]')._pcSuggestions || [])[Number(suggestion.dataset.pcSuggestAdd)];
        if (!item) return;
        working.closures.push({ id: '', country: item.country, manufacturer: '', from: item.from, to: item.to, label: item.holidays.join(', ').slice(0, PC.MAX_LABEL) });
        renderClosures();
        if (typeof enhanceAllDateInputs === 'function') enhanceAllDateInputs(overlay);
        renderWeekly();
        renderSuggestions();
        status.textContent = L('Kapanış eklendi; kaydetmeyi unutmayın.', 'Closure added; remember to save.');
        return;
      }
      const reset = event.target.closest('[data-pc-reset]');
      if (reset) { delete working.weeklyRest[reset.dataset.pcReset]; renderWeekly(); status.textContent = ''; return; }
      if (event.target.closest('[data-pc-save]')) void save(event.target.closest('[data-pc-save]'));
    });
    overlay.addEventListener('change', event => {
      if (event.target === suggestSelect) { renderSuggestions(); return; }
      if (!editable) return;
      const restartField = event.target.closest('[data-pc-restart]');
      if (restartField) {
        working.restart = { ...working.restart, [restartField.dataset.pcRestart]: Number(restartField.value) };
        renderSuggestions();
        status.textContent = '';
        return;
      }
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
      if (key === 'from' || key === 'to' || key === 'country') renderSuggestions();
      status.textContent = '';
    });

    async function save(button) {
      const payload = {
        version: PC.VERSION, weeklyRest: working.weeklyRest, restart: working.restart,
        closures: working.closures.map(item => ({ ...item, label: String(item.label || '').trim(), manufacturer: String(item.manufacturer || '').trim() })),
      };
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

  /* ---------- CP · Araçlar › Takvim Çakışmaları ----------
     Yalnız açıldığında, bellekteki CP satırlarıyla istemcide hesaplanır (sunucu ve
     sıcak yol maliyeti yok). Satır kaynağı ve kayıt açma app-main'den
     window.BLProductionCalendarConflictSource ile gelir:
       { entries(): Promise<[{ref, order, model, country, makers, date, qty, preLoad, loadingApproved}] | null>, open(ref) }
     entries() tam satırlar bellekte yoksa önce yükler; null = yüklenemedi. */
  const CONFLICT_LIST_LIMIT = 300;
  function conflictTypeLabel(type) {
    return type === 'EXF_RESTART_RISK' ? L('Tatil sonrası dönüş', 'Post-holiday restart') : L('Ex-F. tatile denk', 'Ex-F. on non-working day');
  }
  function periodName(period) {
    const names = period.holidays.concat(period.closures.map(item => (item.label || L('Kapanış dönemi', 'Closure period')) + (item.manufacturer ? ' (' + item.manufacturer + ')' : '')));
    return names.length ? names.join(', ') : levelLabel(period.kind === 'weekly' ? 'weekly' : period.kind);
  }
  function openConflicts() {
    document.getElementById('pcConflictsModal')?.remove();
    const source = window.BLProductionCalendarConflictSource;
    const view = { type: '', period: '' };
    let data = null, timer = 0, run = 0;
    const overlay = document.createElement('div');
    overlay.id = 'pcConflictsModal';
    overlay.className = 'warnOverlay pcSettingsOverlay';
    overlay.dataset.uiMigrated = 'dialog';
    overlay.innerHTML = `<div class="modalCard pcSettingsCard pcConflictsCard" role="dialog" aria-modal="true" aria-hidden="false" aria-labelledby="pcConflictsTitle">
      <div class="pcSettingsHead"><div><div class="modalTitle" id="pcConflictsTitle">${esc(L('Takvim Çakışmaları', 'Calendar Conflicts'))}</div>
        <p>${esc(L('Yükleme öncesi CP siparişlerinin bugünden sonraki Ex-Factory günleri üretim takvimiyle karşılaştırılır: resmi tatil, fabrika kapanışı, haftalık tatil ve uzun dönem sonrası dönüş riski. Dönüş riski yükleme onaylı siparişte sayılmaz. Yalnız uyarıdır.', 'Ex-Factory days from today on of CP orders not yet loaded are checked against the production calendar: public holiday, factory closure, weekly rest day and restart risk after a long period. Restart risk is not counted for orders with loading approval. Warning only.'))}</p></div>
        <button type="button" class="pricingRuleIconBtn" data-pc-close title="${esc(L('Kapat', 'Close'))}" aria-label="${esc(L('Kapat', 'Close'))}"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="pcSettingsBody" data-pc-conflicts-body></div>
      <div class="pcSettingsFoot"><span class="pcSettingsStatus" role="status" aria-live="polite" data-pc-status></span>
        <button type="button" class="tbtn" data-pc-open-settings=""><svg class="ic"><use href="#i-settings"/></svg>${esc(L('Üretim takvimi ayarları', 'Production calendar settings'))}</button>
        <button type="button" class="tbtn" data-pc-close>${esc(L('Kapat', 'Close'))}</button></div>
    </div>`;
    document.body.appendChild(overlay);
    const card = overlay.querySelector('.pcConflictsCard');
    const body = overlay.querySelector('[data-pc-conflicts-body]');
    const status = overlay.querySelector('[data-pc-status]');

    async function compute() {
      const entries = source && typeof source.entries === 'function' ? await source.entries() : null;
      if (!Array.isArray(entries)) return null;
      const track = { loading: false, failed: false };
      const summary = PC.summarizeConflicts(evaluator(track), entries);
      return { ...summary, track, scanned: entries.length };
    }
    function render() {
      if (!data) {
        body.innerHTML = `<div class="pcEmpty">${esc(L('CP satırları yüklenemedi; CP’yi yenileyip paneli yeniden açın.', 'CP rows could not be loaded; reload CP and open the panel again.'))}</div>`;
        status.textContent = '';
        return;
      }
      if (view.period && !data.periods.some(period => period.id === view.period)) view.period = '';
      const tabs = [['', L('Tümü', 'All'), data.total], ['EXF_NON_WORKING_DAY', conflictTypeLabel('EXF_NON_WORKING_DAY'), data.counts.EXF_NON_WORKING_DAY], ['EXF_RESTART_RISK', conflictTypeLabel('EXF_RESTART_RISK'), data.counts.EXF_RESTART_RISK]]
        .map(([type, label, count]) => `<button type="button" class="tbtn" data-pc-conflict-type="${type}" aria-pressed="${view.type === type}">${esc(label)} <b>${count}</b></button>`).join('');
      const periods = data.periods.length
        ? data.periods.map(period => `<button type="button" class="pcPeriodBtn" data-pc-period="${esc(period.id)}" aria-pressed="${view.period === period.id}">
            <b>${esc(countryName(period.country))} · ${esc(periodName(period))}</b>
            <span>${esc(displayDate(period.from))} – ${esc(displayDate(period.to))} · ${period.days} ${esc(L('gün', 'days'))}${period.estimated ? ' · ' + esc(L('tahmini', 'estimated')) : ''}</span>
            <small>${esc(L(`${period.orders} sipariş · ${period.qty.toLocaleString('tr-TR')} adet`, `${period.orders} orders · ${period.qty.toLocaleString('en-US')} pcs`))}</small></button>`).join('')
        : `<div class="pcEmpty">${esc(L('Önümüzdeki 60 günde siparişlere denk gelen uzun tatil ya da kapanış yok.', 'No long holiday or closure in the next 60 days falls on orders.'))}</div>`;
      const filtered = data.items.filter(item => (!view.type || item.type === view.type) && (!view.period || item.period === view.period));
      const rows = filtered.slice(0, CONFLICT_LIST_LIMIT).map(item => {
        const reason = item.type === 'EXF_RESTART_RISK'
          ? L(`${item.workingDay}. iş günü`, `working day ${item.workingDay}`) + ' · ' + spanText(item.span)
          : levelLabel(item.level) + ' · ' + spanText(item.span);
        return `<button type="button" class="pcConflictRow" data-pc-conflict-ref="${esc(item.ref)}" data-level="${esc(item.level)}">
          <span class="exfCalMark" data-level="${esc(item.level)}" aria-hidden="true"></span>
          <b>${esc(item.order)}</b><span>${esc(item.model || '')}</span>
          <span>Ex-F. ${esc(displayDate(item.date))} · ${esc(countryName(item.span.country))}</span>
          <small>${esc(conflictTypeLabel(item.type))} — ${esc(reason)}</small></button>`;
      }).join('');
      const more = filtered.length > CONFLICT_LIST_LIMIT
        ? `<div class="pcEmpty">${esc(L(`+${filtered.length - CONFLICT_LIST_LIMIT} kayıt daha; dönem ya da türle daraltın.`, `+${filtered.length - CONFLICT_LIST_LIMIT} more; narrow by period or type.`))}</div>` : '';
      body.innerHTML = `<div class="pcSection" role="group" aria-labelledby="pcPeriodsTitle"><div class="pcSectionHead"><strong id="pcPeriodsTitle">${esc(L('Yaklaşan uzun tatil ve kapanışlar', 'Upcoming long holidays and closures'))}</strong>
          <small>${esc(L('Önümüzdeki 60 gün; Ex-F.’i dönemin içine ya da hemen sonrasına düşen sipariş sayısı ve adedi. Döneme tıklayınca liste süzülür.', 'Next 60 days; number and quantity of orders whose Ex-F. falls in or right after the period. Click a period to filter the list.'))}</small></div>
          <div class="pcPeriodList">${periods}</div></div>
        <div class="pcSection" role="group" aria-labelledby="pcConflictListTitle"><div class="pcSectionHead"><strong id="pcConflictListTitle">${esc(L('Etkilenen siparişler', 'Affected orders'))}</strong>
          <small>${esc(L('Kayda tıklayınca CP detayı açılır.', 'Click a record to open its CP detail.'))}</small></div>
          <div class="pcConflictTabs" role="group">${tabs}</div>
          <div class="pcConflictList">${rows || `<div class="pcEmpty">${esc(L('Bu seçimde takvim çakışması yok.', 'No calendar conflict for this selection.'))}</div>`}</div>${more}</div>`;
      status.textContent = data.track.loading ? L('Bazı ülkelerin tatil verisi yükleniyor; gelince liste güncellenir.', 'Holiday data for some countries is loading; the list updates when it arrives.')
        : data.track.failed ? L('Bazı ülkelerin tatil kaynağına ulaşılamadı; yalnız kapanış ve haftalık tatil değerlendirildi.', 'Some holiday sources were unreachable; only closures and weekly rest days were evaluated for them.')
          : L(`Ex-F.’i bugün ya da sonra olan ${data.scanned.toLocaleString('tr-TR')} CP satırı tarandı.`, `${data.scanned.toLocaleString('en-US')} CP rows with Ex-F. today or later scanned.`);
    }
    // Tam satır yüklemesi beklenebilir: yalnız son istek ve hâlâ açık panel çizer.
    async function refresh() {
      clearTimeout(timer); timer = 0;
      if (!overlay.isConnected) return;
      const id = ++run;
      let next = null;
      try { next = await compute(); } catch (error) { console.warn('Takvim Çakışmaları:', error); }
      if (id !== run || !overlay.isConnected) return;
      data = next; render();
    }
    const onCalendarChange = () => { if (overlay.isConnected && !timer) timer = setTimeout(() => { void refresh(); }, 250); };
    window.addEventListener('bl:production-calendar-change', onCalendarChange);
    const close = () => { clearTimeout(timer); unbind(); window.removeEventListener('bl:production-calendar-change', onCalendarChange); overlay.remove(); };
    const unbind = window.BLUI && typeof window.BLUI.bindDialogKeyboard === 'function'
      ? window.BLUI.bindDialogKeyboard(card, { onEscape: close }) : () => {};
    body.innerHTML = `<div class="pcEmpty">${esc(L('CP satırları hazırlanıyor ve hesaplanıyor…', 'Preparing CP rows and calculating…'))}</div>`;
    // Modal önce çizilir; tarama bir sonraki karede yapılır.
    requestAnimationFrame(() => setTimeout(() => { void refresh(); }, 0));

    overlay.addEventListener('click', event => {
      if (event.target === overlay || event.target.closest('[data-pc-close]')) { close(); return; }
      if (event.target.closest('[data-pc-open-settings]')) { close(); return; }
      const type = event.target.closest('[data-pc-conflict-type]');
      if (type) { view.type = type.dataset.pcConflictType; render(); return; }
      const period = event.target.closest('[data-pc-period]');
      if (period) { view.period = view.period === period.dataset.pcPeriod ? '' : period.dataset.pcPeriod; render(); return; }
      const row = event.target.closest('[data-pc-conflict-ref]');
      if (row && source && typeof source.open === 'function') void source.open(row.dataset.pcConflictRef);
    });
  }

  document.addEventListener('click', event => {
    const button = event.target.closest && event.target.closest('[data-pc-open-settings]');
    if (!button) return;
    event.preventDefault();
    void openSettings(button.dataset.pcOpenSettings || '');
  });

  window.BLProductionCalendarRuntime = Object.freeze({
    turkeyHoliday, assess, restart, evaluator, settled, whenSettled, previousWorkingDay, describe, describeRestart, rowCountry, rowMakers, makerKeys, cellParts, markHtml, patchDom,
    calendarDay, calendarLegendHtml, confirmExFactory, openSettings, openConflicts, reloadSettings, setSettings,
    settings: () => state.settings, settingsStatus: () => state.settingsStatus, countryName,
  });
})();
