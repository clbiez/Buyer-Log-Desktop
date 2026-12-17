/* Buyer Log — PLM model kartı (Koleksiyon).
 *
 * İki giriş:
 *   openForRow(row)  — satır menüsünden "PLM Kartı": kart PLM'den okunur
 *                      (sunucu önbelleğiyle), BL'de boş alanlar doldurulur,
 *                      farklı alanlar "BL'de X, PLM'de Y" uyarısı ve "PLM
 *                      değerini al" eylemiyle gösterilir. Kullanıcı girişi
 *                      asla sessizce ezilmez. "PLM'den yenile" önbelleği atlar.
 *   openAddByCode()  — PLM koduyla tek adımda ekleme: kod → kart önizlemesi →
 *                      Koleksiyona ekle (sürükle-bırakla aynı ekleme hattı);
 *                      set modelin alt modelleri isteğe bağlı eklenir.
 * Alan eşlemesi ve karar kuralları plm-card-engine.js'tedir (tek tablo).
 * Yazma yalnız BLCollectionSpreadsheetBridge.batchEdit ile olur (geri alınabilir,
 * satır yetkisi ve bağlı model kuralları korunur). PLM'ye hiçbir yazma gitmez. */
(function (global) {
  'use strict';
  if (global.BLPlmStyleCard) return;

  const isEn = () => typeof appLang !== 'undefined' && appLang === 'en';
  const L = (tr, en) => (isEn() ? en : tr);
  const T = pair => (pair ? (isEn() ? pair.en : pair.tr) : '');
  const esc = value => (typeof escapeHtml === 'function' ? escapeHtml(String(value == null ? '' : value))
    : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])));
  const text = value => String(value == null ? '' : value).trim();
  const toast = (message, options) => { try { global.showToast?.(message, { icon: false, ...(options || {}) }); } catch (_) { /* yalnız bildirim */ } };
  const engine = () => global.BLPlmCardEngine;
  const bridge = () => global.BLCollectionSpreadsheetBridge;
  // Ürün kartı hazırlığı + BOM kontrolü bölümleri (plm-card-checks.js; aynı lazy paket).
  const checks = () => global.BLPlmCardChecks;

  const SECTION_LABELS = {
    general: { tr: 'Genel bilgi (A)', en: 'General information (A)' },
    model: { tr: 'Model bilgisi (B)', en: 'Model information (B)' },
    other: { tr: 'Diğer (C)', en: 'Other (C)' },
    size: { tr: 'Beden ve fit (D)', en: 'Size and fit (D)' },
    fmh: { tr: 'FMH (E)', en: 'FMH (E)' },
    dates: { tr: 'Tarihler (G)', en: 'Dates (G)' },
    options: { tr: 'Renk seçenekleri', en: 'Colour options' },
  };
  const ERROR_TEXT = {
    PLM_STYLE_NOT_FOUND: { tr: 'PLM\'de bu kodla birebir eşleşen model bulunamadı.', en: 'No PLM style matches this code exactly.' },
    PLM_STYLE_AMBIGUOUS: { tr: 'Bu kod PLM\'de birden fazla modelle eşleşti; kod tek modele ait olmalı.', en: 'This code matched more than one PLM style; it must belong to a single style.' },
    PLM_CODE_REQUIRED: { tr: 'PLM kodu gerekli.', en: 'A PLM code is required.' },
    CORENECTUM_API_TOKEN_REQUIRED: { tr: 'PLM oturumu yok. CoreNectum oturumunu açıp tekrar deneyin.', en: 'No PLM session. Sign in to CoreNectum and try again.' },
    CORENECTUM_API_TOKEN_INVALID: { tr: 'PLM oturumu geçersiz. CoreNectum oturumunu yenileyip tekrar deneyin.', en: 'The PLM session is no longer valid. Renew the CoreNectum session and try again.' },
    CORENECTUM_API_TIMEOUT: { tr: 'PLM zamanında yanıt vermedi. Biraz sonra tekrar deneyin.', en: 'PLM did not respond in time. Try again shortly.' },
    CORENECTUM_API_NETWORK_ERROR: { tr: 'PLM\'e ulaşılamadı. Şirket ağı veya VPN bağlantısını kontrol edin.', en: 'PLM could not be reached. Check the company network or VPN.' },
    PLM_API_UNSUCCESSFUL: { tr: 'PLM isteği başarısız döndü.', en: 'PLM returned an unsuccessful response.' },
    PLM_NOT_READY: { tr: 'PLM bağlantısı hazır değil. CoreNectum oturumunu açıp tekrar deneyin.', en: 'The PLM connection is not ready. Sign in to CoreNectum and try again.' },
  };
  function errorText(error) {
    const known = ERROR_TEXT[error && error.code];
    if (known) return T(known);
    // Sunucunun Türkçe hata metni yalnız Türkçe arayüzde gösterilir.
    const detail = isEn() ? '' : text(error && error.message);
    const code = error && error.code ? ` (${error.code})` : '';
    return detail || L(`PLM kartı okunamadı${code}.`, `PLM card could not be read${code}.`);
  }

  async function requestJson(url, options) {
    const response = await fetch(url, { cache: 'no-store', ...(options || {}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      throw Object.assign(new Error(payload.error || response.statusText || 'PLM'), { code: payload.code || '', status: response.status });
    }
    return payload;
  }

  async function ensurePlmReady() {
    if (typeof ensureCoreNectumApiConnection !== 'function') return true;
    try { return await ensureCoreNectumApiConnection(); } catch (_) { return false; }
  }

  async function fetchCard(plmCode, fresh) {
    const payload = await requestJson('/api/plm/style-card', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plmCode, fresh: Boolean(fresh), language: isEn() ? 'en' : 'tr' }),
    });
    if (payload.styleLinks && typeof applyPlmStyleLinksPayload === 'function') {
      try { applyPlmStyleLinksPayload(payload.styleLinks); } catch (_) { /* bağlantı haritası tazeleme isteğe bağlı */ }
    }
    return payload.card;
  }

  /* Onaylı PLM→ASAS çevirisi; kullanıcının "olduğu gibi taşı" seçimi de
     geçerli çeviridir. Bilinmeyen çeviri boş döner (motor tahmin yapmaz). */
  let translationsLoaded = null;
  function loadTranslations() {
    if (!translationsLoaded && typeof kolPlmLoadApprovedTranslations === 'function') {
      translationsLoaded = kolPlmLoadApprovedTranslations().catch(() => null);
    }
    return translationsLoaded || Promise.resolve(null);
  }
  const transforms = {
    translate(kind, raw) {
      if (typeof kolPlmTranslate !== 'function') return '';
      const direct = text(kolPlmTranslate(kind, raw));
      if (direct) return direct;
      const remembered = typeof kolPlmRememberedChoice === 'function' ? kolPlmRememberedChoice(kind, raw) : null;
      return text(remembered && remembered.target);
    },
  };

  function samePlm(a, b) {
    try { if (typeof kolPlmNormalizeId === 'function') return kolPlmNormalizeId(a) === kolPlmNormalizeId(b); } catch (_) { /* düz karşılaştırma */ }
    return text(a) === text(b);
  }
  function collectionRows() {
    const rows = bridge()?.rows?.();
    return Array.isArray(rows) ? rows : [];
  }
  function rowsForPlm(plmCode) {
    return plmCode ? collectionRows().filter(row => samePlm(row && row.plmId, plmCode)) : [];
  }
  function currentRow(rowId) {
    return collectionRows().find(row => String(row && row.id) === String(rowId)) || null;
  }
  function blValue(row, key) {
    if (!row) return '';
    const groups = global.BLCollectionModelGroups;
    const value = groups?.effectiveValue ? groups.effectiveValue(row, key, collectionRows()) : row[key];
    return text(value);
  }
  function canEditRow(row) {
    const api = bridge();
    return Boolean(row && api?.canEdit?.() && (api.canEditRow ? api.canEditRow(row.id) : true));
  }

  /* ---------------- Görünüm parçaları ---------------- */
  function tag(tone, label) { return `<span class="cpaPlm tone-${tone}">${esc(label)}</span>`; }

  function statusCell(entry, mode, filled) {
    const S = engine().STATUS;
    if (filled) return tag('ok', L('PLM\'den dolduruldu', 'Filled from PLM'));
    switch (entry.status) {
      case S.SAME: return tag('ok', L('Aynı', 'Same'));
      case S.FILL: return mode === 'add' ? tag('ok', L('Eklenince dolar', 'Filled on add')) : tag('wait', L('BL\'de boş', 'Empty in BL'));
      case S.DIFFERS: return tag('wait', L(`BL'de ${entry.blValue}, PLM'de ${entry.plmValue}`, `BL has ${entry.blValue}, PLM has ${entry.plmValue}`));
      case S.UNTRANSLATED: return tag('wait', L('Onaylı ASAS çevirisi yok', 'No approved ASAS translation'));
      case S.PLM_EMPTY: return tag('off', L('PLM\'de boş', 'Empty in PLM'));
      default: return tag('off', L('Yalnız PLM (BL\'de sütun yok)', 'PLM only (no BL column)'));
    }
  }

  function fieldsTable(state) {
    const S = engine().STATUS;
    const editable = state.mode === 'row' && canEditRow(currentRow(state.rowId));
    const rows = state.compare.map(entry => {
      const plmShown = entry.plmValue && entry.plmValue !== entry.plmRaw ? `${entry.plmValue} · ${entry.plmRaw}` : (entry.plmRaw || '—');
      const action = entry.status === S.DIFFERS && editable
        ? `<button type="button" class="cpaBtn ghost" data-card-take="${esc(entry.id)}">${esc(L('PLM değerini al', 'Use PLM value'))}</button>` : '';
      return `<tr data-card-field="${esc(entry.id)}"><th scope="row">${esc(T(entry.label))}</th>
        ${state.mode === 'row' ? `<td>${esc(entry.blKey ? (entry.blValue || '—') : '')}</td>` : ''}
        <td>${esc(plmShown)}</td><td>${statusCell(entry, state.mode, state.filled.has(entry.id))}</td><td>${action}</td></tr>`;
    }).join('');
    return `<section class="plmCardSection"><h3>${esc(L('Alanlar', 'Fields'))}</h3><div class="cpaScroll"><table class="cpaTable plmCardFields"><thead><tr>
      <th>${esc(L('Alan', 'Field'))}</th>${state.mode === 'row' ? `<th>BL</th>` : ''}<th>PLM</th><th>${esc(L('Durum', 'Status'))}</th><th></th>
      </tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }

  function licenseLine(state) {
    const license = state.card && state.card.license || {};
    const brand = text(license.brand && license.brand.name);
    const character = text(license.character && (license.character.displayName || license.character.name));
    let body;
    if (license.status === 'resolved') body = tag('ok', `${brand} · ${character}`);
    else if (license.status === 'unlicensed') body = tag('off', L('Lisanssız', 'Unlicensed'));
    else if (license.status === 'needs-character') body = tag('wait', L(`${brand} · lisans karakteri eksik`, `${brand} · licence character missing`));
    else body = tag('off', L('PLM\'de lisans bilgisi yok', 'No licence data in PLM'));
    const row = state.mode === 'row' ? currentRow(state.rowId) : null;
    const current = row ? `<span>BL: <b>${esc(blValue(row, 'lisans') || '—')}</b></span>` : '';
    return `<section class="plmCardSection plmCardInline"><h3>${esc(L('Lisans (PLM)', 'Licence (PLM)'))}</h3>${body}${current}${characterPicker(state, license, row)}</section>`;
  }

  /* Karakter PLM'de boşsa içe aktarma pencere açmaz; kullanıcı burada PLM'in
     karakter listesinden seçer. Seçim lisansa yazılır (geri alınabilir). */
  function needsCharacterPicker(state, license, row) {
    return state.mode === 'row' && license.status === 'needs-character' && Boolean(license.brand && license.brand.id) && canEditRow(row);
  }
  function characterPicker(state, license, row) {
    if (!needsCharacterPicker(state, license, row)) return '';
    const items = state.characters;
    if (!Array.isArray(items)) {
      return `<span class="cpaEmpty" role="status">${esc(items === 'error'
        ? L('Karakter listesi PLM\'den alınamadı.', 'The character list could not be read from PLM.')
        : L('Karakter listesi yükleniyor…', 'Loading the character list…'))}</span>`;
    }
    if (!items.length) return `<span class="cpaEmpty" role="status">${esc(L('PLM karakter listesi boş.', 'The PLM character list is empty.'))}</span>`;
    return `<label class="plmCardFilter">${esc(L('Karakter', 'Character'))}<select data-card-character>
        <option value="">${esc(L('— Seçin —', '— Choose —'))}</option>
        ${items.map((item, index) => `<option value="${index}">${esc(item.displayName || item.name)}</option>`).join('')}</select></label>
      <button type="button" class="cpaBtn ghost" data-card-licence-apply disabled>${esc(L('Lisansa yaz', 'Write to licence'))}</button>`;
  }
  async function loadCharacters(state, handle) {
    const license = state.card && state.card.license || {};
    if (state.characters !== undefined || !needsCharacterPicker(state, license, currentRow(state.rowId))) return;
    state.characters = 'loading';
    try {
      await global.BLPerf?.ensureFeature?.('plmLicense');
      state.characters = await global.BLPlmLicenseResolver.characterOptions(license.brand);
    } catch (error) {
      state.characters = 'error';
    }
    if (!handle.closed) renderCard(state, handle);
  }
  function applyCharacter(state, index) {
    const license = state.card && state.card.license || {};
    const item = Array.isArray(state.characters) ? state.characters[index] : null;
    const resolver = global.BLPlmLicenseResolver;
    if (!item || !resolver?.applyChoice) return;
    const deps = typeof kolPlmLicenceDeps === 'function' ? kolPlmLicenceDeps() : {};
    const result = resolver.applyChoice({ plmId: state.plmCode, brand: license.brand, character: item }, deps);
    if (result && result.written) toast(L('Lisans PLM karakteriyle yazıldı · geri alınabilir.', 'Licence written from the PLM character · can be undone.'));
    else if (result && result.readonly) toast(L('Bu satırda düzenleme yetkiniz yok.', 'You cannot edit this row.'), { duration: 7000 });
    else toast(L('Lisans zaten bu değerde.', 'The licence already has this value.'));
    compare(state);
  }

  /* state.family: null = tüm aileler, '' = ailesiz, metin = o aile. Seçenek
     değeri aile sırasıdır; "Tümü" ile "Ailesiz" aynı boş değeri paylaşmaz. */
  function swatchesSection(state) {
    const grouped = engine().groupSwatches(state.card && state.card.options);
    const visible = state.family == null ? grouped.groups : grouped.groups.filter(group => group.family === state.family);
    if (!grouped.total) {
      return `<section class="plmCardSection"><h3>${esc(L('Renkler', 'Colours'))}</h3><p class="cpaEmpty">${esc(L('PLM\'de renk seçeneği yok.', 'No colour options in PLM.'))}</p></section>`;
    }
    const familyLabel = family => family || L('Ailesiz', 'No family');
    const filter = grouped.families.length > 1
      ? `<label class="plmCardFilter">${esc(L('Renk ailesi', 'Colour family'))}
          <select data-card-family><option value="">${esc(L(`Tümü (${grouped.total})`, `All (${grouped.total})`))}</option>
          ${grouped.families.map((family, index) => `<option value="f${index}" data-family="${esc(family)}"${family === state.family ? ' selected' : ''}>${esc(familyLabel(family))}</option>`).join('')}</select></label>`
      : '';
    const groups = visible.map(group => `<div class="plmCardSwatchGroup"><h4>${esc(familyLabel(group.family))} · ${group.items.length}</h4>
      <ul class="plmCardSwatches">${group.items.map(item => {
        const title = [item.code, item.name, item.pantone, item.hasHex ? item.hexCode : L('PLM\'de renk kodu (hex) yok', 'No hex colour in PLM')].filter(Boolean).join(' · ');
        return `<li class="plmCardSwatch" title="${esc(title)}"><span class="kolColourDot${item.hasHex ? '' : ' isUnknown'}"${item.hasHex ? ` style="--kol-dot:${item.hexCode}"` : ''} aria-hidden="true"></span>
          <b>${esc(item.code || '—')}</b><span>${esc(item.name)}</span></li>`;
      }).join('')}</ul></div>`).join('');
    return `<section class="plmCardSection"><div class="plmCardSectionHead"><h3>${esc(L('Renkler', 'Colours'))}</h3>${filter}</div>${groups}</section>`;
  }

  function childrenSection(state) {
    const children = state.card && Array.isArray(state.card.children) ? state.card.children : [];
    if (!children.length) return '';
    const editable = state.mode === 'add' || Boolean(bridge()?.canEdit?.());
    const items = children.map(child => {
      const exists = rowsForPlm(child.plmCode).length > 0;
      const box = exists || !editable ? '' : `<input type="checkbox" data-card-child="${esc(child.plmCode)}"${state.children.has(child.plmCode) ? ' checked' : ''}>`;
      return `<li><label class="plmCardChild">${box}<b>${esc(child.plmCode)}</b><span>${esc(child.styleName || '—')}</span>
        ${exists ? tag('off', L('Koleksiyon\'da var', 'In Collection')) : ''}</label></li>`;
    }).join('');
    const action = state.mode === 'row' && editable
      ? `<button type="button" class="cpaBtn ghost" data-card-add-children${state.children.size ? '' : ' disabled'}>${esc(L('Seçili alt modelleri ekle', 'Add selected sub-styles'))}</button>` : '';
    return `<section class="plmCardSection"><div class="plmCardSectionHead"><h3>${esc(L('Set alt modelleri', 'Set sub-styles'))}</h3>${action}</div>
      <ul class="plmCardChildren">${items}</ul></section>`;
  }

  function sectionErrors(card) {
    const errors = card && card.errors ? Object.keys(card.errors) : [];
    if (!errors.length) return '';
    return `<p class="cpaEmpty" role="status">${esc(L('PLM\'den okunamayan bölümler: ', 'Sections PLM could not return: '))}${errors.map(key => esc(T(SECTION_LABELS[key]) || key)).join(', ')}</p>`;
  }

  /* ---------------- Modal ---------------- */
  function openModal(title) {
    const overlay = document.createElement('div');
    overlay.className = 'cpaModalOverlay';
    overlay.innerHTML = `<div class="cpaModal plmCardModal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header>
      <div><b data-card-title>${esc(title)}</b><small data-card-subtitle></small></div>
      <button type="button" data-card-close aria-label="${esc(L('Kapat', 'Close'))}">×</button></header>
      <div class="cpaModalBody" data-card-body></div><footer data-card-footer></footer></div>`;
    let release = () => {};
    const handle = {
      overlay,
      body: overlay.querySelector('[data-card-body]'),
      footer: overlay.querySelector('[data-card-footer]'),
      closed: false,
      close() { if (handle.closed) return; handle.closed = true; release(); overlay.remove(); },
    };
    overlay.querySelector('[data-card-close]').onclick = () => handle.close();
    document.body.appendChild(overlay);
    release = global.BLUI?.bindDialogKeyboard?.(overlay, { onEscape: () => handle.close() }) || (() => {});
    if (global.BLMotionPlus?.enabled?.()) global.BLMotionPlus.play('overlay', overlay.querySelector('.cpaModal'));
    return handle;
  }
  function setSubtitle(handle, card) {
    const node = handle.overlay.querySelector('[data-card-subtitle]');
    if (!node) return;
    const when = card && card.fetchedAt ? new Date(card.fetchedAt) : null;
    const time = when && !Number.isNaN(when.getTime()) ? when.toLocaleTimeString(isEn() ? 'en-GB' : 'tr-TR', { hour: '2-digit', minute: '2-digit' }) : '';
    node.textContent = card ? [card.plmCode, card.styleName, time ? L(`PLM'den okundu ${time}`, `Read from PLM ${time}`) : ''].filter(Boolean).join(' · ') : '';
  }
  function showBusy(handle, message) {
    handle.body.innerHTML = `<p class="cpaEmpty" role="status">${esc(message)}</p>`;
  }

  function compare(state) {
    const row = state.mode === 'row' ? currentRow(state.rowId) : null;
    state.compare = engine().compareCard(state.card, key => blValue(row, key), transforms);
  }

  /* BL'de boş alanları doldurur (tek geri alma adımı). Yetkisiz/bağlı hücre
     atlanır ve 'BL'de boş' olarak kalır. */
  function fillEmpty(state) {
    const row = currentRow(state.rowId);
    if (!row || !canEditRow(row)) return 0;
    const fills = engine().fillOperations(state.compare);
    if (!fills.length) return 0;
    const result = bridge().batchEdit(fills.map(op => ({ rowId: row.id, key: op.key, value: op.value })), { source: 'plm-card-fill' });
    if (!result || !result.ok || !result.changed) return 0;
    const before = new Map(state.compare.map(entry => [entry.id, entry.status]));
    compare(state);
    state.compare.forEach(entry => { if (before.get(entry.id) === engine().STATUS.FILL && entry.status === engine().STATUS.SAME) state.filled.add(entry.id); });
    return result.changed;
  }

  function takePlmValue(state, fieldId) {
    const entry = state.compare.find(item => item.id === fieldId);
    const row = currentRow(state.rowId);
    if (!entry || !row || !entry.blKey) return;
    const check = bridge().validateValue(row.id, entry.blKey, entry.plmValue);
    if (!check || !check.ok) {
      toast(check && check.reason === 'linked'
        ? L('Bu alan model grubundan geliyor; ana renk satırında değiştirin.', 'This field comes from the model group; change it on the main colour row.')
        : L('Bu satırda düzenleme yetkiniz yok veya değer geçersiz.', 'You cannot edit this row or the value is invalid.'), { duration: 7000 });
      return;
    }
    const result = bridge().batchEdit([{ rowId: row.id, key: entry.blKey, value: entry.plmValue }], { source: 'plm-card-take' });
    if (result && result.ok && result.changed) toast(L(`${T(entry.label)}: PLM değeri alındı · geri alınabilir.`, `${T(entry.label)}: PLM value applied · can be undone.`));
    compare(state);
  }

  function renderCard(state, handle) {
    handle.body.innerHTML = [
      state.notice ? `<p class="cpaEmpty" role="status">${esc(state.notice)}</p>` : '',
      sectionErrors(state.card),
      fieldsTable(state),
      licenseLine(state),
      checks()?.render?.(state) || '',
      childrenSection(state),
      swatchesSection(state),
      fabricSlot(state),
    ].join('');
    handle.body.querySelectorAll('[data-card-take]').forEach(button => {
      button.onclick = () => { takePlmValue(state, button.dataset.cardTake); renderCard(state, handle); };
    });
    const character = handle.body.querySelector('[data-card-character]');
    const applyLicence = handle.body.querySelector('[data-card-licence-apply]');
    if (character && applyLicence) {
      character.onchange = () => { applyLicence.disabled = !character.value; };
      applyLicence.onclick = () => { applyCharacter(state, Number(character.value)); renderCard(state, handle); };
    }
    loadCharacters(state, handle);
    const family = handle.body.querySelector('[data-card-family]');
    if (family) family.onchange = () => { state.family = family.value ? family.selectedOptions[0].dataset.family : null; renderCard(state, handle); };
    handle.body.querySelectorAll('[data-card-child]').forEach(box => {
      box.onchange = () => {
        if (box.checked) state.children.add(box.dataset.cardChild); else state.children.delete(box.dataset.cardChild);
        const button = handle.body.querySelector('[data-card-add-children]');
        if (button) button.disabled = !state.children.size;
        state.onChildrenChange?.();
      };
    });
    const addChildren = handle.body.querySelector('[data-card-add-children]');
    if (addChildren) addChildren.onclick = () => addToCollection([...state.children], { button: addChildren }).then(result => {
      if (result && result.ok) { state.children.clear(); renderCard(state, handle); }
    });
    global.BLPlmFabricCard?.bind(handle.body, state);
    checks()?.bind?.(state, handle.body, () => { if (!handle.closed) renderCard(state, handle); });
  }

  /* Kumaş bölümü (özet + kullanan modeller) plm-fabric-card.js'tedir: ayrı
     tembel grup, yalnız satır kartında ve kart PLM'den okunduktan sonra. */
  function fabricSlot(state) {
    return state.mode === 'row' ? `<div data-fabric-slot>${global.BLPlmFabricCard?.section(state) || ''}</div>` : '';
  }
  function loadFabrics(state, handle, fresh) {
    Promise.resolve(global.BLPerf?.ensureFeature?.('plmFabric'))
      .then(() => { if (!handle.closed) return global.BLPlmFabricCard?.load(state, handle.body, fresh); })
      .catch(error => { if (!handle.closed) toast(L('Kumaş bölümü yüklenemedi: ', 'The fabric section could not be loaded: ') + (error && error.message || String(error))); });
  }

  async function addToCollection(codes, options = {}) {
    const importer = global.BLCollectionPlmDragImport;
    if (!importer?.createFromPlmIds) { toast(L('Koleksiyon ekleme hattı yüklenemedi.', 'The Collection add pipeline is not loaded.')); return null; }
    if (typeof kolRequireWorkspaceEdit === 'function' && !kolRequireWorkspaceEdit()) return null;
    if (options.button) options.button.disabled = true;
    try {
      const result = await importer.createFromPlmIds(codes);
      if (result && !result.ok && result.reason === 'duplicate') toast(L('Seçilen PLM modelleri zaten Koleksiyon\'da.', 'The selected PLM styles are already in Collection.'));
      return result;
    } catch (error) {
      toast(L('PLM modeli Koleksiyona eklenemedi: ', 'The PLM style could not be added to Collection: ') + (error && error.message || String(error)), { duration: 10000 });
      return null;
    } finally {
      if (options.button) options.button.disabled = false;
    }
  }

  /* ---------------- Satır kartı ---------------- */
  async function openForRow(row) {
    if (!engine()) throw new Error(L('PLM kart motoru yüklenemedi.', 'The PLM card engine is not loaded.'));
    const plmCode = text(row && row.plmId);
    if (!plmCode) { toast(L('Bu satırda PLM kodu yok.', 'This row has no PLM code.')); return null; }
    const handle = openModal(L('PLM Kartı', 'PLM card'));
    const state = { mode: 'row', rowId: row.id, plmCode, card: null, compare: [], filled: new Set(), children: new Set(), family: null, notice: '' };
    handle.footer.innerHTML = `<button type="button" class="cpaBtn ghost" data-card-refresh>${esc(L('PLM\'den yenile', 'Refresh from PLM'))}</button>
      <button type="button" class="cpaBtn" data-card-done>${esc(L('Kapat', 'Close'))}</button>`;
    const refresh = handle.footer.querySelector('[data-card-refresh]');
    handle.footer.querySelector('[data-card-done]').onclick = () => handle.close();

    async function load(fresh) {
      refresh.disabled = true;
      showBusy(handle, L('PLM\'den okunuyor…', 'Reading from PLM…'));
      try {
        if (!await ensurePlmReady()) throw Object.assign(new Error('PLM'), { code: 'PLM_NOT_READY' });
        const [card] = await Promise.all([fetchCard(plmCode, fresh), loadTranslations()]);
        if (handle.closed) return;
        state.card = card;
        state.characters = undefined; // marka değişmiş olabilir: liste yeniden alınır
        state.filled.clear();
        compare(state);
        const filled = fillEmpty(state);
        const pending = state.compare.filter(entry => entry.status === engine().STATUS.FILL).length;
        state.notice = filled
          ? L(`${filled} boş alan PLM'den dolduruldu (geri alınabilir).`, `${filled} empty field(s) filled from PLM (can be undone).`)
          : (pending && !canEditRow(currentRow(state.rowId)) ? L('Bu satırda düzenleme yetkiniz yok; boş alanlar doldurulmadı.', 'You cannot edit this row; empty fields were not filled.') : '');
        setSubtitle(handle, card);
        renderCard(state, handle);
        loadFabrics(state, handle, fresh);
      } catch (error) {
        if (!handle.closed) showBusy(handle, errorText(error));
      } finally {
        refresh.disabled = false;
      }
    }
    refresh.onclick = () => load(true);
    await load(false);
    return handle;
  }

  /* ---------------- PLM koduyla ekleme ---------------- */
  function openAddByCode() {
    if (!engine()) throw new Error(L('PLM kart motoru yüklenemedi.', 'The PLM card engine is not loaded.'));
    const handle = openModal(L('PLM Koduyla Ekle', 'Add by PLM Code'));
    const state = { mode: 'add', rowId: null, plmCode: '', card: null, compare: [], filled: new Set(), children: new Set(), family: null, notice: '' };
    const form = document.createElement('form');
    form.className = 'plmCardForm';
    form.innerHTML = `<label>${esc(L('PLM kodu', 'PLM code'))}<input type="text" inputmode="numeric" autocomplete="off" spellcheck="false" data-card-code required></label>
      <button type="submit" class="cpaBtn">${esc(L('PLM\'de bul', 'Find in PLM'))}</button>`;
    handle.body.before(form);
    handle.footer.innerHTML = `<button type="button" class="cpaBtn ghost" data-card-done>${esc(L('Kapat', 'Close'))}</button>
      <button type="button" class="cpaBtn" data-card-add disabled>${esc(L('Koleksiyona ekle', 'Add to Collection'))}</button>`;
    handle.footer.querySelector('[data-card-done]').onclick = () => handle.close();
    const addButton = handle.footer.querySelector('[data-card-add]');
    const input = form.querySelector('[data-card-code]');
    showBusy(handle, L('PLM kodunu girin; model PLM\'deki birebir kodla bulunur.', 'Enter the PLM code; the style is found by its exact PLM code.'));
    setTimeout(() => input.focus(), 0);

    function updateAddButton() {
      const exists = state.card && rowsForPlm(state.card.plmCode).length > 0;
      const extra = [...state.children].length;
      addButton.disabled = !state.card || (exists && !extra);
      addButton.textContent = extra
        ? L(`Koleksiyona ekle (+${extra} alt model)`, `Add to Collection (+${extra} sub-style(s))`)
        : L('Koleksiyona ekle', 'Add to Collection');
    }
    state.onChildrenChange = updateAddButton;

    form.onsubmit = async event => {
      event.preventDefault();
      const code = text(input.value);
      if (!code) return;
      state.card = null; state.children.clear(); state.family = null; state.notice = '';
      updateAddButton();
      showBusy(handle, L('PLM\'de aranıyor…', 'Searching PLM…'));
      try {
        if (!await ensurePlmReady()) throw Object.assign(new Error('PLM'), { code: 'PLM_NOT_READY' });
        const [card] = await Promise.all([fetchCard(code, false), loadTranslations()]);
        if (handle.closed) return;
        state.card = card;
        state.plmCode = card.plmCode;
        compare(state);
        const existing = rowsForPlm(card.plmCode);
        state.notice = existing.length ? L('Bu model Koleksiyon\'da zaten var; tekrar eklenmez.', 'This style is already in Collection; it will not be added again.') : '';
        setSubtitle(handle, card);
        renderCard(state, handle);
        if (existing.length) {
          const open = document.createElement('button');
          open.type = 'button'; open.className = 'cpaBtn ghost plmCardOpenExisting';
          open.textContent = L('Mevcut kartı aç', 'Open existing card');
          open.onclick = () => { handle.close(); openForRow(existing[0]); };
          handle.body.prepend(open);
        }
      } catch (error) {
        if (!handle.closed) showBusy(handle, errorText(error));
      }
      updateAddButton();
    };

    addButton.onclick = async () => {
      if (!state.card) return;
      const parentNew = rowsForPlm(state.card.plmCode).length === 0;
      const codes = [...(parentNew ? [state.card.plmCode] : []), ...state.children];
      const result = await addToCollection(codes, { button: addButton });
      if (!result || !result.ok) { updateAddButton(); return; }
      // İçe aktarmanın boş bıraktığı alanlar karttan doldurulur (ör. fit, ERP kodu).
      const parent = parentNew ? rowsForPlm(state.card.plmCode)[0] : null;
      if (parent) {
        state.mode = 'row'; state.rowId = parent.id;
        compare(state);
        fillEmpty(state);
      }
      handle.close();
    };
    return handle;
  }

  const api = { openForRow, openAddByCode, errorText, openModal };
  global.BLPlmStyleCard = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
