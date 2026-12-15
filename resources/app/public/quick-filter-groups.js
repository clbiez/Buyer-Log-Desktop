/* ===================================================================
   v7.36 — HIZLI FİLTRE BAŞLIKLARI (kullanıcı ekler/çıkarır)

   Kullanıcı talebi (birebir): "modüllerdeki hızlı filtre alanlarına yeni
   hızlı filtreleme başlıkları ekleyip çıkarabilsin kullanıcı."

   TASARIM KARARLARI

   1) HAZIR BAŞLIKLAR KORUNUR. Sezon, Unified Action Priority, Status,
      Ex-Factory ve Del. Type kendi filtre davranışlarını kullanır. Priority
      artık Handover/Delay gibi çoklu warning metni değil, tek kanonik severity
      kodudur; Ex-Factory tarih kovaları ve diğer görünüm dönüşümleri korunur.

   2) EKLENEN BAŞLIK GERÇEK SÜTUNDUR. Kullanıcı tablonun herhangi bir
      sütununu başlık yapabilir; çipler o sütunun DEĞERLERİdir ve sayıları
      gerçek satır sayımıdır. Hesaplanan sütunlar ve ASAS/IAS'tan eklenen
      sütunlar da seçilebilir (v7.31/v7.34).

   3) SAYIM KAPSAMI DÜRÜSTTÜR. Bir başlıkta değer seçiliyken o başlığın
      çipleri, KENDİ filtresi hariç tutularak sayılır. Aksi hâlde seçim
      yapıldığı anda diğer değerler 0 olup kaybolur ve kullanıcı seçimini
      temizlemeden başka bir değere geçemezdi.

   4) AYAR KİŞİSELDİR. Kullanıcının kendi çalışma alanına yazılır ("columns"
      kategorisi), böylece Profil Kopyalama ile aktarılabilir. Başkasının
      ekranını değiştirmez.

   5) SIFIR VERİ KAYBI. Başlık çıkarmak yalnız ŞERİDİ değiştirir; sütun,
      satır ya da filtre silinmez. Çıkarılan başlığın o an aktif bir filtresi
      varsa filtre olduğu gibi çalışmaya devam eder ve üstteki "Aktif
      Filtreler" alanında görünür — sessizce kaybolmaz.
   =================================================================== */
(() => {
  'use strict';

  const KEY_PREFIX = 'bl.quickFilterGroups.';
  const MAX_EXTRA = 6;      // şerit okunabilir kalsın
  const MAX_CHIPS = 12;     // bir başlıkta gösterilecek en çok çip
  const MAX_DISTINCT = 400; // sayım sırasında izlenecek en çok farklı değer

  const en = () => typeof appLang !== 'undefined' && appLang === 'en';
  const T = (tr, enText) => (en() ? enText : tr);
  const esc = value => (typeof escapeHtml === 'function' ? escapeHtml(String(value == null ? '' : value))
    : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])));
  const clean = value => String(value == null ? '' : value).trim();

  /* Modüller. tableKey, sütun listesinin ve filtre kabının anahtarıdır;
     Genel Bakış şeridi CP sütunlarını kullanır ama tıklandığında CP'ye
     GİDER (yerinde filtrelemez) — bu, şeridin v1'den beri süregelen
     davranışıdır ve korunur. */
  const MODULES = {
    overview: { tableKey: 'cp', host: 'kpiCP', navigates: true, label: { tr: 'Genel Bakış', en: 'Overview' } },
    cp: { tableKey: 'cp', host: 'cpKpi', navigates: false, label: { tr: 'CP', en: 'CP' } },
    orders: { tableKey: 'orders', host: 'ordersKpi', navigates: false, label: { tr: 'Siparişler', en: 'Orders' } },
  };
  /* Hazır başlıklar. Sıra, şeritte çizildikleri sıradır. Etiketler ŞERİTTE
     yazanın aynısıdır: pencerede "Order Status", şeritte "Sipariş Durumu"
     yazsaydı kullanıcı hangi başlığı kapattığını eşleştiremezdi. */
  const BUILT_INS = {
    overview: [['season', { tr: 'Sezon', en: 'SEASON' }], ['pri', 'Priority'], ['status', 'Status'], ['exf', 'Ex-Factory'], ['del', 'Del. Type']],
    cp: [['season', 'Season'], ['pri', 'Priority'], ['status', 'Status'], ['exf', 'Ex-Factory'], ['del', 'Del. Type']],
    orders: [['orderStatus', { tr: 'Sipariş Durumu', en: 'Order Status' }], ['season', 'Season'], ['status', 'Status'], ['exf', 'Ex-Factory'], ['del', 'Del. Type']],
  };
  const builtInLabel = label => (label && typeof label === 'object' ? (en() ? label.en : label.tr) : label);
  // Hazır başlıkların dayandığı sütunlar; ekleme listesinde ikinci kez çıkmasınlar.
  const BUILT_IN_COLUMNS = new Set(['Season', 'Priority', 'STATUS', 'Ex-factory', 'Del. Type', 'Active/Inactive']);

  /* ---------------- ayar deposu ---------------- */

  function storageKey(moduleKey) { return `${KEY_PREFIX}${moduleKey}.v1`; }
  function config(moduleKey) {
    if (!MODULES[moduleKey]) return { hidden: [], extra: [] };
    try {
      const raw = window.BLStorage ? BLStorage.getItem(storageKey(moduleKey)) : localStorage.getItem(storageKey(moduleKey));
      const parsed = JSON.parse(raw || '{}');
      const known = new Set((BUILT_INS[moduleKey] || []).map(([id]) => id));
      return {
        hidden: (Array.isArray(parsed.hidden) ? parsed.hidden : []).filter(id => known.has(id)),
        extra: (Array.isArray(parsed.extra) ? parsed.extra : []).map(clean).filter(key=>key&&(moduleKey!=='orders'||key!=='Priority')).slice(0, MAX_EXTRA),
      };
    } catch (_) { return { hidden: [], extra: [] }; }
  }
  function saveConfig(moduleKey, next) {
    const value = JSON.stringify({ hidden: next.hidden || [], extra: (next.extra || []).slice(0, MAX_EXTRA) });
    try {
      if (window.BLStorage) BLStorage.setItem(storageKey(moduleKey), value);
      else localStorage.setItem(storageKey(moduleKey), value);
    } catch (_) { /* kota dolu: ekrandaki ayar yine de çalışır */ }
  }
  function isVisible(moduleKey, id) { return !config(moduleKey).hidden.includes(id); }

  /* ---------------- eklenebilir sütunlar ---------------- */

  function availableColumns(moduleKey) {
    const module = MODULES[moduleKey];
    if (!module) return [];
    const cols = (window.COLS_BY_TABLE && window.COLS_BY_TABLE[module.tableKey]) || [];
    const out = [];
    const seen = new Set();
    for (const col of cols) {
      if (!col || !col.k) continue;
      if (BUILT_IN_COLUMNS.has(col.k)) continue;      // hazır başlık zaten var
      if (col.type === 'cpImage' || col.k === '__picture') continue; // görselin çipi olmaz
      if (String(col.k).startsWith('__') && !col.formulaCustom && !col.modelCustom) continue;
      if (seen.has(col.k)) continue;
      seen.add(col.k);
      const label = typeof window.tableColumnLabel === 'function'
        ? window.tableColumnLabel(module.tableKey, col) : (col.label || col.k);
      out.push({ key: col.k, label: label || col.k, calculated: Boolean(col.formulaCustom), model: Boolean(col.modelCustom) });
    }
    return out.sort((a, b) => String(a.label).localeCompare(String(b.label), 'tr', { sensitivity: 'base' }));
  }
  function columnLabel(moduleKey, key) {
    const found = availableColumns(moduleKey).find(item => item.key === key);
    return found ? found.label : key;
  }

  /* ---------------- eklenen başlıkların çipleri ---------------- */

  /* Değer sayımı. Boş hücreler "—" altında toplanır: kaç kaydın o alanı boş
     olduğunu görmek çoğu zaman en çok işe yarayan bilgidir ve gizlenirse
     toplam tutmaz. */
  function countValues(rows, key) {
    const counts = new Map();
    for (const row of rows || []) {
      const raw = row ? row[key] : '';
      const value = clean(raw instanceof Date ? (typeof window.fmtDate === 'function' ? window.fmtDate(raw) : raw.toISOString().slice(0, 10)) : raw) || '—';
      if (!counts.has(value) && counts.size >= MAX_DISTINCT) continue;
      counts.set(value, (counts.get(value) || 0) + 1);
    }
    const entries=[...counts.entries()],rules=window.BLBusinessRules;
    const chronological=entries.some(([value])=>rules.chronologyParts(value));
    return entries.sort((a,b)=>chronological?rules.compareChronologicalValues(a[0],b[0]):b[1]-a[1]||String(a[0]).localeCompare(String(b[0]),'tr'));
  }

  function activeValues(tableKey, key) {
    const entry = state && state.colFilters && state.colFilters[tableKey] && state.colFilters[tableKey][key];
    return entry && entry.values ? new Set([...entry.values].map(value => clean(value))) : new Set();
  }

  /* Bir başlığın sayım kapsamı: KENDİ filtresi hariç. scopeFor, modülün
     kendi değerlendiricisini çağıran işlevdir (CP/Siparişler'de tam tarama).
     Kendi filtresi yoksa fazladan tarama yapılmaz. */
  function scopedRows(tableKey, key, baseRows, scopeFor) {
    const bucket = state && state.colFilters && state.colFilters[tableKey];
    const saved = bucket && bucket[key];
    if (!saved || typeof scopeFor !== 'function') return baseRows;
    delete bucket[key];
    try { return scopeFor() || baseRows; }
    catch (_) { return baseRows; }
    finally { bucket[key] = saved; }
  }

  function groupHtml(moduleKey, key, baseRows, scopeFor) {
    const module = MODULES[moduleKey];
    const rows = scopedRows(module.tableKey, key, baseRows, scopeFor);
    const entries = countValues(rows, key);
    if (!entries.length) return '';
    const active = activeValues(module.tableKey, key);
    const shown = entries.slice(0, MAX_CHIPS);
    const hiddenCount = entries.length - shown.length;
    const chips = shown.map(([value, count]) => {
      const on = active.has(value) ? ' active' : '';
      return `<div class="kpi tone-gray${on}" data-qfg-col="${esc(key)}" data-qfg-value="${esc(value)}"><span class="n">${count}</span><span class="l">${esc(value)}</span></div>`;
    }).join('');
    /* Kesilen çip sayısı SÖYLENİR. Sessizce kesmek, kullanıcıya "başka değer
       yok" demek olurdu; sütun başlığındaki tam filtre hâlâ hepsini gösterir.
       Sayı BAŞLIĞIN içine yazılır: şerit, çipleri başlığın altına toplayan bir
       katmandan geçiyor ve başlıkla çipler arasındaki her yabancı düğüm o
       grubun çip toplamasını erken keserdi. */
    const more = hiddenCount > 0
      ? ` <span class="kpiGroupMore" title="${esc(T('Tümü için sütun başlığındaki filtreyi kullanın.', 'Use the column header filter to see them all.'))}">+${hiddenCount}</span>`
      : '';
    return `<div class="kpiSep"></div><span class="kpiGroupLabel">${esc(columnLabel(moduleKey, key))}${more}</span>${chips}`;
  }

  function extraHtml(moduleKey, baseRows, scopeFor) {
    return config(moduleKey).extra.map(key => groupHtml(moduleKey, key, baseRows, scopeFor)).join('');
  }

  /* Eklenen çiplerin tıklaması. Hazır başlıklarla aynı mekanizmayı kullanır:
     değer state.colFilters'a yazılır, yani sütun başlığındaki filtre ile
     AYNI kaynağı paylaşır ve "Aktif Filtreler" alanında görünür. */
  function bindExtra(moduleKey, host, rerender) {
    if (!host) return;
    host.querySelectorAll('[data-qfg-col]').forEach(el => {
      el.style.cursor = 'pointer';
      // MAG/MMYG çipleri: dar şeritte iki satır yerine ipucu olarak MMYG adı ve müdürlük.
      const merchField = window.BLMerchHierarchy?.fieldOf?.(el.dataset.qfgCol);
      if (merchField && el.dataset.qfgValue !== '—') window.BLMerchHierarchy.ensure().then(() => { el.title = window.BLMerchHierarchy.optionText(merchField, el.dataset.qfgValue); });
      el.addEventListener('click', () => {
        const module = MODULES[moduleKey];
        const key = el.dataset.qfgCol, value = el.dataset.qfgValue;
        if (typeof window.toggleMirroredQuickFilter === 'function') {
          window.toggleMirroredQuickFilter(module.tableKey, key, null, value === '—' ? '' : value);
        }
        if (module.navigates && typeof window.switchTab === 'function') {
          window.switchTab(module.tableKey);
          if (typeof window.renderCP === 'function' && module.tableKey === 'cp') window.renderCP();
          return;
        }
        if (typeof rerender === 'function') rerender();
      });
    });
  }

  /* ---------------- düzenleme çekmecesi ---------------- */

  /* 2026-12-15 — Ayrı pencere yerine Alanlar çekmecesiyle aynı başlık/sütun
     ağacı (app-main.js: BLQuickFilterFields). Hazır başlıklar kendi
     sütunlarının satırında görünür ve tik onları gizler/gösterir; diğer
     sütunlar ek başlıktır ve en çok MAX_EXTRA tanesi seçilebilir (şerit
     okunabilir kalsın, CP/Siparişler pencereli okuma yolu korunur). */
  const BUILT_IN_COLUMN = { season: 'Season', pri: 'Priority', status: 'STATUS', exf: 'Ex-factory', del: 'Del. Type', orderStatus: 'Active/Inactive' };
  function builtInFor(moduleKey, key) { return (BUILT_INS[moduleKey] || []).find(([id]) => BUILT_IN_COLUMN[id] === key) || null; }
  function eligibleKeys(moduleKey) {
    const keys = new Set(availableColumns(moduleKey).map(col => col.key));
    (BUILT_INS[moduleKey] || []).forEach(([id]) => keys.add(BUILT_IN_COLUMN[id]));
    return keys;
  }
  /* Başlıklar tablonun Alanlar kataloğundan gelir (aynı ad ve sıra). Katalogda
     başlığı olmayan uygun sütun "Diğer" altında listelenir; seçenek kaybolmaz. */
  function fieldsCatalog(moduleKey) {
    const module = MODULES[moduleKey], keys = eligibleKeys(moduleKey), seen = new Set();
    const source = (window.BLTableFields && typeof window.BLTableFields.catalog === 'function' && window.BLTableFields.catalog(module.tableKey)) || [];
    const out = source.map(entry => {
      const list = entry.keys.filter(key => keys.has(key) && !seen.has(key));
      list.forEach(key => seen.add(key));
      return { group: entry.group, label: entry.label, keys: list };
    }).filter(entry => entry.keys.length);
    const rest = [...keys].filter(key => !seen.has(key));
    if (rest.length) out.push({ group: '__qfgOther__', label: T('Diğer', 'Other'), keys: rest });
    return out;
  }
  function fieldsSpec(moduleKey, rerender) {
    const module = MODULES[moduleKey];
    const commit = next => { saveConfig(moduleKey, next); if (typeof rerender === 'function') rerender(); };
    return {
      id: moduleKey,
      title: { tr: 'Hızlı filtreler', en: 'Quick filters' },
      description: {
        tr: `Başlığı açıp sütunları görün. Tik, sütunu ${module.label.tr} hızlı filtre şeridinde başlık yapar. Yalnız sizin ekranınızı etkiler; başlık çıkarmak hiçbir veriyi ya da filtreyi silmez.`,
        en: `Open a heading to see its columns. A tick makes the column a heading on the ${module.label.en} quick filter strip. It affects only your screen; removing a heading deletes no data and no filter.`,
      },
      catalog: () => fieldsCatalog(moduleKey),
      label(key) { const builtIn = builtInFor(moduleKey, key); return builtIn ? builtInLabel(builtIn[1]) : columnLabel(moduleKey, key); },
      isOn(key) {
        const cfg = config(moduleKey), builtIn = builtInFor(moduleKey, key);
        return builtIn ? !cfg.hidden.includes(builtIn[0]) : cfg.extra.includes(key);
      },
      blockReason(key) {
        if (builtInFor(moduleKey, key)) return '';
        const cfg = config(moduleKey);
        return cfg.extra.includes(key) || cfg.extra.length < MAX_EXTRA ? '' : T(`En çok ${MAX_EXTRA} başlık eklenebilir`, `At most ${MAX_EXTRA} headings`);
      },
      set(keys, on) {
        const cfg = config(moduleKey), hidden = new Set(cfg.hidden), extra = cfg.extra.slice();
        let skipped = 0;
        keys.forEach(key => {
          const builtIn = builtInFor(moduleKey, key);
          if (builtIn) { if (on) hidden.delete(builtIn[0]); else hidden.add(builtIn[0]); return; }
          const at = extra.indexOf(key);
          if (!on) { if (at >= 0) extra.splice(at, 1); return; }
          if (at >= 0) return;
          if (extra.length >= MAX_EXTRA) { skipped += 1; return; }
          extra.push(key);
        });
        commit({ hidden: [...hidden], extra });
        return skipped ? T(`En çok ${MAX_EXTRA} başlık eklenebilir; ${skipped} sütun eklenmedi.`, `At most ${MAX_EXTRA} headings; ${skipped} columns were not added.`) : '';
      },
      reset() { commit({ hidden: [], extra: [] }); },
      customized() { const cfg = config(moduleKey); return cfg.hidden.length > 0 || cfg.extra.length > 0; },
      footNote() { const n = config(moduleKey).extra.length; return T(`Eklenen başlık: ${n}/${MAX_EXTRA}`, `Added headings: ${n}/${MAX_EXTRA}`); },
      trigger: () => document.querySelector(`#${module.host} [data-qfg-open]`),
    };
  }

  function open(moduleKey, rerender) {
    if (!MODULES[moduleKey] || !window.BLQuickFilterFields) return;
    window.BLQuickFilterFields.open(fieldsSpec(moduleKey, rerender));
  }
  function close() { if (window.BLQuickFilterFields) window.BLQuickFilterFields.close(); }

  /* Şeride düzenleme düğmesi. Şerit her çizimde yeniden kurulduğu için düğme
     de her çizimde eklenir; iki kez eklenmemesi için varlığı kontrol edilir. */
  function attachEditButton(moduleKey, rerender) {
    const module = MODULES[moduleKey];
    const host = module && document.getElementById(module.host);
    if (!host || host.querySelector('[data-qfg-open]')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'kpiGroupEdit';
    button.dataset.qfgOpen = moduleKey;
    button.title = T('Hızlı filtre başlıklarını düzenle', 'Edit quick filter headings');
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', String(Boolean(window.BLQuickFilterFields && window.BLQuickFilterFields.isOpenFor(moduleKey))));
    button.innerHTML = '<svg class="ic"><use href="#i-settings"/></svg>';
    button.addEventListener('click', event => { event.stopPropagation(); open(moduleKey, rerender); });
    host.prepend(button);
  }

  window.BLQuickFilterGroups = {
    MODULES, BUILT_INS, MAX_EXTRA, MAX_CHIPS,
    config, saveConfig, isVisible, availableColumns, columnLabel, fieldsCatalog, fieldsSpec,
    countValues, extraHtml, groupHtml, bindExtra, attachEditButton, open, close,
  };
})();
