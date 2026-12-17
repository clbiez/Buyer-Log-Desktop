/* Buyer Log — PLM Sezon Hunisi penceresi (Koleksiyon › Araçlar).
 *
 * Kapsam: Koleksiyon'da seçili satırlar, seçim yoksa görünen (filtrelenmiş)
 * satırlar; model kimliği kanonik plmId alanıdır. Satırlar bir kez
 * /api/plm/season-funnel ile PLM'den okunur (yalnız okuma). Kırılım ve filtre
 * değişimi PLM'ye yeniden gitmez: huni BLPlmSeasonFunnel ile burada hesaplanır.
 * Koleksiyon satırları değiştirilmez.
 *
 * Biçim: aşama satırı × kırılım sütunu matrisi. Aşama toplamı tek tonlu
 * (vurgu) çubuk + sayı; kırılım hücreleri tıklanabilir sayılardır. Kategorik
 * renk kullanılmaz (çok sayıda alt grup renkle ayırt edilemez); her değer
 * tabloda metin olarak durur. Hücreye tıklayınca model listesi açılır.
 */
(function () {
  'use strict';
  if (window.BLPlmSeasonFunnelWindow) return;

  const MAX_SEGMENT_COLUMNS = 10;
  const MODEL_LIST_LIMIT = 500;
  const OTHER_KEY = '__other__';
  const isEn = () => typeof appLang !== 'undefined' && appLang === 'en';
  const L = (tr, en) => (isEn() ? en : tr);
  const T = pair => (isEn() ? pair.en : pair.tr);
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const engine = () => window.BLPlmSeasonFunnel;

  const ERROR_TEXT = {
    CORENECTUM_API_TOKEN_REQUIRED: { tr: 'PLM oturumu yok. CoreNectum oturumunu açıp tekrar deneyin.', en: 'No PLM session. Sign in to CoreNectum and try again.' },
    CORENECTUM_API_TOKEN_INVALID: { tr: 'PLM oturumu geçersiz. CoreNectum oturumunu yenileyip tekrar deneyin.', en: 'The PLM session is no longer valid. Renew the CoreNectum session and try again.' },
    CORENECTUM_API_TIMEOUT: { tr: 'PLM zamanında yanıt vermedi. Biraz sonra tekrar deneyin.', en: 'PLM did not respond in time. Try again shortly.' },
    CORENECTUM_API_NETWORK_ERROR: { tr: 'PLM\'e ulaşılamadı. Şirket ağı veya VPN bağlantısını kontrol edin.', en: 'PLM could not be reached. Check the company network or VPN.' },
    PLM_NOT_READY: { tr: 'PLM bağlantısı hazır değil. CoreNectum oturumunu açıp tekrar deneyin.', en: 'The PLM connection is not ready. Sign in to CoreNectum and try again.' },
    PLM_FUNNEL_MODELS_REQUIRED: { tr: 'Kapsamdaki satırlarda PLM ID yok.', en: 'Rows in scope have no PLM ID.' },
  };
  function errorText(error) {
    if (error && error.code === 'PLM_FUNNEL_TOO_MANY_MODELS') {
      const max = count(engine().MAX_BL_MODELS);
      return L(`Huni en çok ${max} model gösterir. Koleksiyonu filtreleyin ya da satır seçin.`, `The funnel shows at most ${max} styles. Filter the Collection or select rows.`);
    }
    const known = ERROR_TEXT[error && error.code];
    if (known) return T(known);
    const code = error && error.code ? ` (${error.code})` : '';
    // Sunucunun Türkçe hata metni yalnız Türkçe arayüzde gösterilir.
    const detail = isEn() ? '' : String(error && error.message || '').trim();
    return detail || L(`PLM sezon hunisi okunamadı${code}.`, `The PLM season funnel could not be read${code}.`);
  }

  async function requestRows(plmCodes, fresh, signal) {
    const response = await fetch('/api/plm/season-funnel', {
      method: 'POST', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plmCodes, fresh: fresh === true }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok !== true) throw Object.assign(new Error(payload.error || response.statusText || 'PLM'), { code: payload.code || '', status: response.status });
    return payload;
  }

  async function ensurePlmReady() {
    if (typeof ensureCoreNectumApiConnection !== 'function') return true;
    try { return await ensureCoreNectumApiConnection(); } catch (_) { return false; }
  }

  function stageLabel(stage) {
    return stage.unknown ? L('İş akışı durumu yok', 'No workflow status') : stage.name;
  }
  function segmentLabel(segment, breakdown) {
    if (segment.key === OTHER_KEY) return L('Diğer', 'Other');
    if (!segment.unknown) return segment.name;
    return breakdown === 'orderStatus' ? L('Aşama yok', 'No stage') : L('Alt grup yok', 'No subgroup');
  }
  function count(value) {
    return Number(value || 0).toLocaleString(isEn() ? 'en-GB' : 'tr-TR');
  }

  /* Sütunlar: en kalabalık bilinen kırılımlar; fazlası "Diğer"de toplanır,
     "yok" sütunu her zaman ayrı ve sonda kalır. */
  function segmentColumns(funnel) {
    const known = funnel.segments.filter(segment => !segment.unknown);
    const unknown = funnel.segments.filter(segment => segment.unknown);
    if (known.length + unknown.length <= MAX_SEGMENT_COLUMNS) return { columns: [...known, ...unknown], otherKeys: new Set() };
    const room = MAX_SEGMENT_COLUMNS - 1 - unknown.length;
    const shown = known.slice(0, room);
    const folded = known.slice(room);
    const other = { key: OTHER_KEY, id: '', name: '', unknown: false, count: folded.reduce((sum, segment) => sum + segment.count, 0) };
    return { columns: [...shown, other, ...unknown], otherKeys: new Set(folded.map(segment => segment.key)) };
  }

  function open(options = {}) {
    const E = engine();
    if (!E) throw new Error('BLPlmSeasonFunnel');
    // PLM kodu sunucuyla aynı kuralla (motorun coreId'si) okunur; geçersiz/boş kod kapsam dışıdır.
    const plmCodes = [...new Set((Array.isArray(options.models) ? options.models : []).map(model => E.coreId(model && model.plmId)).filter(Boolean))];
    const scopeLabel = options.scope === 'selected' ? { tr: 'seçili satırlar', en: 'selected rows' } : { tr: 'görünen satırlar', en: 'visible rows' };
    const view = {
      loading: false, error: null, data: null, controller: null,
      breakdown: 'merchSubGroup', filters: { seasonIds: [], merchSubGroupIds: [], buyerGroupIds: [] },
      pick: null, funnel: null,
    };

    const overlay = document.createElement('div');
    overlay.className = 'cpaModalOverlay psfOverlay';
    const titleId = 'psfTitle' + Date.now().toString(36);
    overlay.innerHTML = `<div class="cpaModal psfModal" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
      <header><div><b id="${titleId}" data-psf-title></b><small data-psf-sub></small></div>
        <button type="button" data-psf-close></button></header>
      <div class="psfToolbar" data-psf-toolbar></div>
      <section class="psfBody" data-psf-body></section>
      <footer><button type="button" class="cpaBtn" data-psf-refresh></button><button type="button" class="cpaBtn ghost" data-psf-close></button></footer></div>`;
    const $ = selector => overlay.querySelector(selector);
    let releaseKeyboard = () => {};
    const onLanguage = () => render();
    const close = () => {
      view.controller?.abort();
      document.removeEventListener('bl:language-changed', onLanguage);
      releaseKeyboard();
      overlay.remove();
      try { options.trigger?.focus?.(); } catch (_) { /* tetikleyici kaybolmuş olabilir */ }
    };
    overlay.querySelectorAll('[data-psf-close]').forEach(el => { el.onclick = close; });
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    $('[data-psf-refresh]').onclick = () => { void load(true); };
    document.addEventListener('bl:language-changed', onLanguage);
    document.body.appendChild(overlay);
    releaseKeyboard = window.BLUI?.bindDialogKeyboard?.(overlay, { onEscape: close }) || (() => {});
    if (window.BLMotionPlus?.enabled?.()) window.BLMotionPlus.play('overlay', overlay.querySelector('.psfModal'));

    function recompute() {
      const rows = view.data ? view.data.rows : [];
      view.funnel = E.buildFunnel(rows, { breakdown: view.breakdown, ...view.filters });
      if (view.pick && !view.funnel.stages.some(stage => stage.key === view.pick.stageKey)) view.pick = null;
    }

    function renderChrome() {
      $('[data-psf-title]').textContent = L('Sezon Hunisi', 'Season Funnel');
      const closeButtons = overlay.querySelectorAll('[data-psf-close]');
      closeButtons[0].setAttribute('aria-label', L('Kapat', 'Close'));
      closeButtons[0].textContent = '×';
      closeButtons[1].textContent = L('Kapat', 'Close');
      const refresh = $('[data-psf-refresh]');
      refresh.textContent = L('PLM\'den yenile', 'Refresh from PLM');
      refresh.disabled = view.loading || !plmCodes.length;
      const parts = [L(`${count(plmCodes.length)} model`, `${count(plmCodes.length)} styles`), T(scopeLabel)];
      if (view.data && view.data.fetchedAt) {
        const time = new Date(view.data.fetchedAt).toLocaleTimeString(isEn() ? 'en-GB' : 'tr-TR', { hour: '2-digit', minute: '2-digit' });
        parts.push(L(`PLM ${time}`, `PLM ${time}`));
      }
      $('[data-psf-sub]').textContent = parts.join(' · ');
    }

    function selectHtml(field, label, items) {
      const current = view.filters[field][0] || '';
      const optionsHtml = items.map(item => `<option value="${esc(item.id)}" ${item.id === current ? 'selected' : ''}>${esc(item.name || item.id)} (${count(item.count)})</option>`).join('');
      return `<label class="psfField"><span>${esc(label)}</span><select data-psf-filter="${field}"><option value="">${esc(L('Tümü', 'All'))}</option>${optionsHtml}</select></label>`;
    }

    /* Yeniden çizim odaktaki denetimi siler; klavye (Escape, Tab) pencerede kalsın
       diye aynı denetim yeniden odaklanır. */
    function focusedControl(host) {
      const el = document.activeElement;
      if (!el || !host.contains(el)) return '';
      if (el.dataset.psfFilter) return `[data-psf-filter="${el.dataset.psfFilter}"]`;
      if (el.dataset.psfBreakdown) return `[data-psf-breakdown="${el.dataset.psfBreakdown}"]`;
      return '';
    }

    function renderToolbar() {
      const host = $('[data-psf-toolbar]');
      const keep = focusedControl(host);
      if (!view.data) { host.innerHTML = ''; return; }
      const options = E.filterOptions(view.data.rows);
      const seg = [['merchSubGroup', L('Alt grup', 'Subgroup')], ['orderStatus', L('Sipariş aşaması', 'Order stage')]]
        .map(([key, label]) => `<button type="button" data-psf-breakdown="${key}" class="${view.breakdown === key ? 'is-on' : ''}" aria-pressed="${view.breakdown === key}">${esc(label)}</button>`).join('');
      host.innerHTML = `<div class="psfGroup"><span class="psfCap">${esc(L('Kırılım', 'Breakdown'))}</span><div class="cpaSeg" role="group" aria-label="${esc(L('Kırılım', 'Breakdown'))}">${seg}</div></div>
        ${selectHtml('seasonIds', L('Sezon', 'Season'), options.seasons)}
        ${selectHtml('merchSubGroupIds', L('Alt grup', 'Subgroup'), options.merchSubGroups)}
        ${selectHtml('buyerGroupIds', L('Buyer grup', 'Buyer group'), options.buyerGroups)}`;
      host.querySelectorAll('[data-psf-breakdown]').forEach(button => {
        button.onclick = () => { view.breakdown = button.dataset.psfBreakdown; view.pick = null; render(); };
      });
      host.querySelectorAll('[data-psf-filter]').forEach(select => {
        select.onchange = () => { view.filters[select.dataset.psfFilter] = select.value ? [select.value] : []; view.pick = null; render(); };
      });
      if (keep) host.querySelector(keep)?.focus();
    }

    function codeList(codes) {
      return `<span class="psfCodes">${codes.map(code => `<code>${esc(code)}</code>`).join(' ')}</span>`;
    }

    function noticeHtml() {
      const data = view.data;
      const items = [];
      if (data.notFound.length) items.push(`<details><summary>${esc(L(`PLM'de bulunamadı: ${count(data.notFound.length)} model`, `Not found in PLM: ${count(data.notFound.length)} styles`))}</summary>${codeList(data.notFound)}</details>`);
      if (data.ambiguous.length) items.push(`<details><summary>${esc(L(`Birden çok PLM modeline eşleşti, hunide yok: ${count(data.ambiguous.length)}`, `Matched more than one PLM style, left out: ${count(data.ambiguous.length)}`))}</summary>${codeList(data.ambiguous)}</details>`);
      if (data.unreadable.length) items.push(`<details><summary>${esc(L(`Okunamadı: ${count(data.unreadable.length)} model. PLM'den yenile ile tekrar deneyin.`, `Could not be read: ${count(data.unreadable.length)} styles. Try Refresh from PLM.`))}</summary>${codeList(data.unreadable)}</details>`);
      return items.length ? `<div class="cpaWarn psfNotice">${items.join('')}</div>` : '';
    }

    function matrixHtml(funnel) {
      const { columns, otherKeys } = segmentColumns(funnel);
      const max = Math.max(1, ...funnel.stages.map(stage => stage.count));
      const cellCount = (stage, column) => (column.key === OTHER_KEY
        ? stage.segments.filter(segment => otherKeys.has(segment.key)).reduce((sum, segment) => sum + segment.count, 0)
        : (stage.segments.find(segment => segment.key === column.key) || { count: 0 }).count);
      const picked = (stageKey, segmentKey) => Boolean(view.pick && view.pick.stageKey === stageKey && view.pick.segmentKey === segmentKey);
      const head = columns.map(column => {
        const label = segmentLabel(column, funnel.breakdown);
        return `<th scope="col" class="psfNum" title="${esc(label)}"><span class="psfHead">${esc(label)}</span></th>`;
      }).join('');
      const body = funnel.stages.map(stage => {
        const label = stageLabel(stage);
        const width = Math.round((stage.count / max) * 1000) / 10;
        const share = funnel.total ? Math.round((stage.count / funnel.total) * 1000) / 10 : 0;
        const totalTitle = L(`${label}: ${count(stage.count)} model (%${share})`, `${label}: ${count(stage.count)} styles (${share}%)`);
        const cells = columns.map(column => {
          const n = cellCount(stage, column);
          if (!n) return '<td class="psfNum psfZero">–</td>';
          const columnLabel = segmentLabel(column, funnel.breakdown);
          const title = L(`${label} · ${columnLabel}: ${count(n)} model`, `${label} · ${columnLabel}: ${count(n)} styles`);
          return `<td class="psfNum"><button type="button" class="psfCell${picked(stage.key, column.key) ? ' is-on' : ''}" data-psf-stage="${esc(stage.key)}" data-psf-segment="${esc(column.key)}" title="${esc(title)}" aria-label="${esc(title)}" aria-pressed="${picked(stage.key, column.key)}">${count(n)}</button></td>`;
        }).join('');
        return `<tr><th scope="row" class="psfStage">${esc(label)}</th>
          <td class="psfTotalCell"><button type="button" class="psfTotal${picked(stage.key, null) ? ' is-on' : ''}" data-psf-stage="${esc(stage.key)}" title="${esc(totalTitle)}" aria-label="${esc(totalTitle)}" aria-pressed="${picked(stage.key, null)}">
            <span class="psfBar" aria-hidden="true"><i style="--psf-w:${width}%"></i></span><b>${count(stage.count)}</b></button></td>${cells}</tr>`;
      }).join('');
      const foot = columns.map(column => `<td class="psfNum">${count(column.count)}</td>`).join('');
      return `<div class="psfScroll"><table class="cpaTable psfTable">
        <caption class="psfCaption">${esc(L('Aşamaya göre modeller. Sayıya tıklayınca model listesi açılır.', 'Styles by stage. Click a number to list its styles.'))}</caption>
        <thead><tr><th scope="col">${esc(L('İş akışı durumu', 'Workflow status'))}</th><th scope="col">${esc(L('Model', 'Styles'))}</th>${head}</tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><th scope="row">${esc(L('Toplam', 'Total'))}</th><td class="psfNum"><b>${count(funnel.total)}</b></td>${foot}</tr></tfoot></table></div>`;
    }

    function listHtml(funnel) {
      if (!view.pick) return '';
      const stage = funnel.stages.find(item => item.key === view.pick.stageKey);
      if (!stage) return '';
      let models;
      let segmentText = '';
      if (view.pick.segmentKey == null) {
        models = E.modelsFor(funnel, stage.key);
      } else if (view.pick.segmentKey === OTHER_KEY) {
        const { otherKeys } = segmentColumns(funnel);
        const keys = new Set(stage.segments.filter(segment => otherKeys.has(segment.key)).flatMap(segment => segment.modelKeys));
        models = funnel.models.filter(model => keys.has(model.key));
        segmentText = L('Diğer', 'Other');
      } else {
        models = E.modelsFor(funnel, stage.key, view.pick.segmentKey);
        const segment = funnel.segments.find(item => item.key === view.pick.segmentKey);
        segmentText = segment ? segmentLabel(segment, funnel.breakdown) : '';
      }
      const shown = models.slice(0, MODEL_LIST_LIMIT);
      const heading = [stageLabel(stage), segmentText].filter(Boolean).join(' · ');
      const rows = shown.map(model => `<tr><td><code>${esc(model.plmCode)}</code></td><td>${esc(model.styleName)}</td><td>${esc(model.seasonName)}</td><td>${esc(model.merchSubGroupName)}</td><td>${esc(model.buyerGroupName)}</td><td>${esc(model.orderStatusName)}</td></tr>`).join('');
      const more = models.length > shown.length ? `<p class="psfHint">${esc(L(`İlk ${count(shown.length)} model gösteriliyor (toplam ${count(models.length)}).`, `Showing the first ${count(shown.length)} styles (${count(models.length)} in total).`))}</p>` : '';
      return `<section class="psfList" data-psf-list>
        <div class="psfListHead"><b>${esc(heading)}</b><span class="psfHint">${esc(L(`${count(models.length)} model`, `${count(models.length)} styles`))}</span>
          <button type="button" class="cpaBtn sm ghost" data-psf-list-close>${esc(L('Listeyi kapat', 'Close list'))}</button></div>
        <div class="psfScroll"><table class="cpaTable psfModels"><thead><tr><th scope="col">${esc(L('PLM kodu', 'PLM code'))}</th><th scope="col">${esc(L('Model adı', 'Style name'))}</th><th scope="col">${esc(L('Sezon', 'Season'))}</th><th scope="col">${esc(L('Alt grup', 'Subgroup'))}</th><th scope="col">${esc(L('Buyer grup', 'Buyer group'))}</th><th scope="col">${esc(L('Sipariş aşaması', 'Order stage'))}</th></tr></thead>
        <tbody>${rows}</tbody></table></div>${more}</section>`;
    }

    function renderBody() {
      const host = $('[data-psf-body]');
      host.setAttribute('aria-busy', String(view.loading));
      if (!plmCodes.length) {
        host.innerHTML = `<p class="cpaEmpty">${esc(T(ERROR_TEXT.PLM_FUNNEL_MODELS_REQUIRED))}</p>`;
        return;
      }
      if (view.loading) {
        const text = L(`PLM'den okunuyor… ${count(plmCodes.length)} model`, `Reading from PLM… ${count(plmCodes.length)} styles`);
        host.innerHTML = `<div class="psfLoading"><p class="psfHint">${esc(text)}</p><div class="plmOpsBar" role="progressbar" aria-label="${esc(L('İlerleme', 'Progress'))}" aria-valuetext="${esc(text)}"><span style="width:100%"></span></div></div>`;
        return;
      }
      if (view.error) {
        host.innerHTML = `<p class="cpaEmpty psfError" role="alert">${esc(errorText(view.error))}</p>`;
        return;
      }
      if (!view.data) { host.innerHTML = ''; return; }
      const funnel = view.funnel;
      const excluded = funnel.excluded ? `<p class="psfHint">${esc(L(`Filtre dışında: ${count(funnel.excluded)} model`, `Outside the filter: ${count(funnel.excluded)} styles`))}</p>` : '';
      const partial = view.data.errors.length ? `<p class="psfHint">${esc(L('Bazı PLM partileri okunamadı; huni eksik olabilir.', 'Some PLM batches could not be read; the funnel may be incomplete.'))}</p>` : '';
      const matrix = funnel.stages.length
        ? matrixHtml(funnel)
        : `<p class="cpaEmpty">${esc(view.data.rows.length ? L('Filtreye uyan model yok.', 'No styles match the filter.') : L('PLM\'den hunide gösterilecek model gelmedi.', 'PLM returned no styles to show in the funnel.'))}</p>`;
      const hadList = Boolean(host.querySelector('[data-psf-list]'));
      host.innerHTML = `${noticeHtml()}${partial}${excluded}${matrix}${listHtml(funnel)}`;
      host.querySelectorAll('[data-psf-stage]').forEach(button => {
        button.onclick = () => {
          const segmentKey = button.dataset.psfSegment == null ? null : button.dataset.psfSegment;
          const same = view.pick && view.pick.stageKey === button.dataset.psfStage && view.pick.segmentKey === segmentKey;
          view.pick = same ? null : { stageKey: button.dataset.psfStage, segmentKey };
          renderBody();
          host.querySelector(`[data-psf-stage="${CSS.escape(button.dataset.psfStage)}"]${segmentKey == null ? ':not([data-psf-segment])' : `[data-psf-segment="${CSS.escape(segmentKey)}"]`}`)?.focus();
        };
      });
      const list = host.querySelector('[data-psf-list]');
      if (list) {
        list.querySelector('[data-psf-list-close]').onclick = () => { view.pick = null; renderBody(); };
        if (!hadList && window.BLMotionPlus?.enabled?.()) window.BLMotionPlus.play('card', list);
      }
    }

    function render() {
      if (view.data) recompute();
      renderChrome();
      renderToolbar();
      renderBody();
    }

    async function load(fresh) {
      if (!plmCodes.length) { render(); return; }
      view.controller?.abort();
      const controller = new AbortController();
      view.controller = controller;
      view.loading = true; view.error = null;
      render();
      try {
        E.validateFunnelScope({ plmCodes });
        if (!await ensurePlmReady()) throw Object.assign(new Error('PLM'), { code: 'PLM_NOT_READY' });
        const payload = await requestRows(plmCodes, fresh, controller.signal);
        if (controller.signal.aborted || !overlay.isConnected) return;
        view.data = {
          rows: Array.isArray(payload.rows) ? payload.rows : [],
          notFound: Array.isArray(payload.notFound) ? payload.notFound : [],
          ambiguous: Array.isArray(payload.ambiguous) ? payload.ambiguous : [],
          unreadable: Array.isArray(payload.unreadable) ? payload.unreadable : [],
          errors: Array.isArray(payload.errors) ? payload.errors : [],
          fetchedAt: payload.fetchedAt || '',
        };
        // Yenilemede artık olmayan filtre değeri temizlenir.
        const available = E.filterOptions(view.data.rows);
        const has = (list, id) => list.some(item => item.id === id);
        view.filters.seasonIds = view.filters.seasonIds.filter(id => has(available.seasons, id));
        view.filters.merchSubGroupIds = view.filters.merchSubGroupIds.filter(id => has(available.merchSubGroups, id));
        view.filters.buyerGroupIds = view.filters.buyerGroupIds.filter(id => has(available.buyerGroups, id));
      } catch (error) {
        if (controller.signal.aborted || !overlay.isConnected) return;
        view.error = error;
      } finally {
        if (view.controller === controller) { view.loading = false; view.controller = null; }
      }
      if (overlay.isConnected) render();
    }

    render();
    $('[data-psf-close]')?.focus();
    void load(false);
    return { close };
  }

  window.BLPlmSeasonFunnelWindow = Object.freeze({ open });
})();
