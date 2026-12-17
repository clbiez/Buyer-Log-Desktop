/* Buyer Log — PLM kumaş görünümleri (Koleksiyon).
 *
 *   Model kartı "Kumaşlar (PLM BOM)" bölümü — load(state, root, fresh):
 *     standart kumaş özeti (tek satır, kopyalanabilir), kumaş satırları ve
 *     kumaş başına "bu kumaşı kullanan diğer modeller" (sezon filtresi,
 *     PLM adedi, BL'de olan modeller işaretli).
 *   openBulk({ sources }) — toplu alım fırsatları: BL modellerini PLM SYNC'in
 *     yerel BOM deposundaki kumaş kimliğine göre gruplar. PLM'ye istek yok.
 *
 * Hesap saf motorlardadır (plm-fabric-summary.js, plm-fabric-bulk.js); modal ve
 * PLM hata metni PLM kartından gelir (plm-style-card.js). PLM'ye yazma yok;
 * BL satırları değiştirilmez. */
(function (global) {
  'use strict';
  if (global.BLPlmFabricCard) return;

  const isEn = () => typeof appLang !== 'undefined' && appLang === 'en';
  const lang = () => (isEn() ? 'en' : 'tr');
  const L = (tr, en) => (isEn() ? en : tr);
  const esc = value => (typeof escapeHtml === 'function' ? escapeHtml(String(value == null ? '' : value))
    : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])));
  const text = value => String(value == null ? '' : value).trim();
  const toast = (message, options) => { try { global.showToast?.(message, { icon: false, ...(options || {}) }); } catch (_) { /* yalnız bildirim */ } };
  const summaryEngine = () => global.BLPlmFabricSummary;
  const bulkEngine = () => global.BLPlmFabricBulk;
  const card = () => global.BLPlmStyleCard;
  const BOM_BATCH = 1000;

  function errorText(error) {
    const fromCard = card()?.errorText;
    if (fromCard) return fromCard(error);
    return L('PLM okunamadı.', 'PLM could not be read.');
  }
  async function postJson(url, body) {
    const response = await fetch(url, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      throw Object.assign(new Error(payload.error || response.statusText || 'PLM'), { code: payload.code || '', status: response.status });
    }
    return payload;
  }
  function number(value) { return value == null ? '—' : Number(value).toLocaleString(isEn() ? 'en-GB' : 'tr-TR'); }
  function tag(tone, label) { return `<span class="cpaPlm tone-${tone}">${esc(label)}</span>`; }
  function busy(message) { return `<p class="cpaEmpty" role="status">${esc(message)}</p>`; }
  function blPlmIds() {
    const rows = global.BLCollectionSpreadsheetBridge?.rows?.();
    return Array.isArray(rows) ? rows.map(row => row && row.plmId).filter(Boolean) : [];
  }
  async function copyText(value) {
    try { await navigator.clipboard.writeText(value); return true; } catch (_) { return false; }
  }

  /* ---------------- Model kartı: kumaş bölümü ---------------- */
  let activeCard = null; // { state, root } — dil değişince yeniden çizilir

  function fabricState(state) {
    if (!state.fabric) state.fabric = { status: 'idle', rows: [], error: null, token: 0, whereUsed: null, whereUsedCache: new Map() };
    return state.fabric;
  }

  function quantityLabel() { return L('PLM adedi', 'PLM qty'); }
  function quantityHint() {
    return L('PLM\'nin kumaş kullanım listesindeki adet. Anlamı doğrulanmadı; BL adetleriyle toplanmaz.',
      'The quantity in PLM\'s fabric where-used list. Its meaning is not verified; it is not added to BL quantities.');
  }

  /* Kumaş kartlarıyla aynı terim kuralı (özet satırıyla tutarlı). */
  function term(value) {
    const cards = global.BLFabricCards;
    return value && cards && typeof cards.translateTerms === 'function' ? cards.translateTerms(value, lang()) : (value || '');
  }

  function fabricTable(items) {
    const engine = summaryEngine();
    const rows = items.map(item => {
      const button = item.materialId
        ? `<button type="button" class="cpaBtn ghost sm" data-fabric-where-used="${esc(item.materialId)}">${esc(L('Kullanan modeller', 'Used by'))}</button>` : '';
      return `<tr><th scope="row">${esc(engine.roleLabel(item, lang()))}</th><td>${esc(term(item.category || item.name) || '—')}</td>
        <td>${esc(item.gsm != null ? `${number(item.gsm)} gsm` : '—')}</td><td>${esc(term(item.composition) || '—')}</td>
        <td>${esc(item.usages.join(' + ') || '—')}</td><td>${button}</td></tr>`;
    }).join('');
    return `<div class="cpaScroll"><table class="cpaTable plmFabricTable"><thead><tr>
      <th>${esc(L('Rol', 'Role'))}</th><th>${esc(L('Kumaş', 'Fabric'))}</th><th>${esc(L('Gramaj', 'Weight'))}</th>
      <th>${esc(L('Karışım', 'Composition'))}</th><th>${esc(L('Kullanım yeri', 'Usage'))}</th><th></th>
      </tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function whereUsedPanel(state, items) {
    const fabric = fabricState(state);
    const current = fabric.whereUsed;
    if (!current) return '';
    const item = items.find(entry => entry.materialId === current.materialId);
    const title = item ? `${summaryEngine().roleLabel(item, lang())}: ${item.category || item.name || current.materialId}` : current.materialId;
    let body;
    if (current.status === 'loading') body = busy(L('PLM\'den okunuyor…', 'Reading from PLM…'));
    else if (current.status === 'error') body = busy(errorText(current.error));
    else {
      const view = bulkEngine().whereUsedView(current.data, {
        season: current.season,
        currentStyleId: state.card && state.card.styleId,
        currentPlmCode: state.plmCode,
        blPlmIds: blPlmIds(),
      });
      const seasons = view.seasons.length > 1
        ? `<label class="plmCardFilter">${esc(L('Sezon', 'Season'))}<select data-fabric-season>
            <option value="">${esc(L('Tümü', 'All'))}</option>
            ${view.seasons.map(season => `<option value="${esc(season)}"${season === current.season ? ' selected' : ''}>${esc(season)}</option>`).join('')}</select></label>` : '';
      const total = view.totalStyleCount != null ? L(`PLM'de ${number(view.totalStyleCount)} model`, `${number(view.totalStyleCount)} style(s) in PLM`) : '';
      const notes = [
        total,
        view.partial ? L(`ilk ${number(current.data.rows.length)} model okundu; sezon filtresi okunanlara uygulanır`, `first ${number(current.data.rows.length)} read; the season filter applies to those`) : '',
        view.inBlCount ? L(`${view.inBlCount} model BL Koleksiyon'da`, `${view.inBlCount} in BL Collection`) : '',
      ].filter(Boolean).join(' · ');
      const table = view.rows.length
        ? `<div class="cpaScroll"><table class="cpaTable plmFabricTable"><thead><tr>
            <th>${esc(L('PLM kodu', 'PLM code'))}</th><th>${esc(L('Model', 'Style'))}</th><th>${esc(L('Sezon', 'Season'))}</th>
            <th>${esc(L('PLM durumu', 'PLM status'))}</th><th>${esc(L('Alım grubu', 'Buying group'))}</th>
            <th title="${esc(quantityHint())}">${esc(quantityLabel())}</th><th></th></tr></thead><tbody>
            ${view.rows.map(row => `<tr><td>${esc(row.plmCode || '—')}</td><td>${esc(row.styleName || '—')}</td><td>${esc(row.seasonName || '—')}</td>
              <td>${esc(row.workflowStatusName || '—')}</td><td>${esc(row.buyerGroupName || '—')}</td><td>${esc(number(row.plmQuantity))}</td>
              <td>${row.inBl ? tag('ok', L('BL\'de', 'In BL')) : ''}</td></tr>`).join('')}
            </tbody><tfoot><tr><th colspan="5">${esc(L('Toplam', 'Total'))}</th>
            <td title="${esc(quantityHint())}">${esc(number(view.plmQuantity))}${view.unknownQuantityRows ? ` <small>${esc(L(`(${view.unknownQuantityRows} bilinmiyor)`, `(${view.unknownQuantityRows} unknown)`))}</small>` : ''}</td><td></td></tr></tfoot></table></div>`
        : `<p class="cpaEmpty">${esc(current.season ? L('Seçili sezonda bu kumaşı kullanan başka model yok.', 'No other style uses this fabric in the selected season.') : L('PLM\'de bu kumaşı kullanan başka model yok.', 'No other style uses this fabric in PLM.'))}</p>`;
      body = `${notes ? `<p class="cpaEmpty plmFabricNote">${esc(notes)}</p>` : ''}${table}`;
      if (seasons) body = `<div class="plmCardSectionHead">${seasons}</div>${body}`;
    }
    return `<div class="plmFabricWhereUsed" data-fabric-where-used-panel>
      <div class="plmCardSectionHead"><h4>${esc(L('Bu kumaşı kullanan diğer modeller', 'Other styles using this fabric'))} · ${esc(title)}</h4>
      <button type="button" class="cpaBtn ghost sm" data-fabric-where-used-close>${esc(L('Kapat', 'Close'))}</button></div>${body}</div>`;
  }

  function section(state) {
    if (!state || state.mode !== 'row') return '';
    const fabric = fabricState(state);
    const head = text => `<div class="plmCardSectionHead"><h3>${esc(L('Kumaşlar (PLM BOM)', 'Fabrics (PLM BOM)'))}</h3>${text || ''}</div>`;
    if (fabric.status === 'idle' || fabric.status === 'loading') return `<section class="plmCardSection">${head()}${busy(L('Kumaşlar PLM BOM\'undan okunuyor…', 'Reading fabrics from the PLM BOM…'))}</section>`;
    if (fabric.status === 'error') return `<section class="plmCardSection">${head()}${busy(errorText(fabric.error))}</section>`;
    const engine = summaryEngine();
    const summary = engine.summarize(fabric.rows);
    if (!summary.items.length) return `<section class="plmCardSection">${head()}<p class="cpaEmpty">${esc(L('PLM BOM\'unda kumaş satırı yok.', 'The PLM BOM has no fabric lines.'))}</p></section>`;
    const line = engine.format(summary, lang());
    const missing = [
      summary.missingWeight ? L(`${summary.missingWeight} kumaşta gramaj PLM'de girilmemiş`, `weight missing in PLM for ${summary.missingWeight} fabric(s)`) : '',
      summary.missingComposition ? L(`${summary.missingComposition} kumaşta karışım PLM'de girilmemiş`, `composition missing in PLM for ${summary.missingComposition} fabric(s)`) : '',
    ].filter(Boolean).join(' · ');
    const copy = `<button type="button" class="cpaBtn ghost sm" data-fabric-copy>${esc(L('Özeti kopyala', 'Copy summary'))}</button>`;
    return `<section class="plmCardSection">${head(copy)}
      <p class="plmFabricSummary" data-fabric-summary>${esc(line)}</p>
      ${missing ? `<p class="cpaEmpty plmFabricNote">${esc(missing)}</p>` : ''}
      ${fabricTable(summary.items)}${whereUsedPanel(state, summary.items)}</section>`;
  }

  function paint(state, root) {
    const slot = root && root.querySelector('[data-fabric-slot]');
    if (!slot) return;
    slot.innerHTML = section(state);
    bind(root, state);
  }

  function bind(root, state) {
    const slot = root && root.querySelector('[data-fabric-slot]');
    if (!slot || !state || state.mode !== 'row') return;
    activeCard = { state, root };
    const fabric = fabricState(state);
    const copy = slot.querySelector('[data-fabric-copy]');
    if (copy) copy.onclick = async () => {
      const line = text(slot.querySelector('[data-fabric-summary]')?.textContent);
      if (line && await copyText(line)) toast(L('Kumaş özeti kopyalandı.', 'Fabric summary copied.'));
      else toast(L('Kopyalanamadı; özeti seçip kopyalayın.', 'Could not copy; select the summary and copy it.'));
    };
    slot.querySelectorAll('[data-fabric-where-used]').forEach(button => {
      button.onclick = () => openWhereUsed(state, root, button.dataset.fabricWhereUsed);
    });
    const close = slot.querySelector('[data-fabric-where-used-close]');
    if (close) close.onclick = () => { fabric.whereUsed = null; paint(state, root); };
    const season = slot.querySelector('[data-fabric-season]');
    if (season) season.onchange = () => { if (fabric.whereUsed) fabric.whereUsed.season = season.value; paint(state, root); };
  }

  async function openWhereUsed(state, root, materialId) {
    const fabric = fabricState(state);
    if (fabric.whereUsed && fabric.whereUsed.materialId === materialId && fabric.whereUsed.status !== 'error') {
      fabric.whereUsed = null; paint(state, root); return; // aynı düğme paneli kapatır
    }
    const cached = fabric.whereUsedCache.get(materialId);
    if (cached) { fabric.whereUsed = { materialId, status: 'ready', data: cached, season: '' }; paint(state, root); return; }
    const current = { materialId, status: 'loading', data: null, season: '', error: null };
    fabric.whereUsed = current;
    paint(state, root);
    try {
      const payload = await postJson('/api/plm/fabric-where-used', { materialId });
      fabric.whereUsedCache.set(materialId, payload);
      current.data = payload; current.status = 'ready';
    } catch (error) {
      current.error = error; current.status = 'error';
    }
    if (fabric.whereUsed === current && root.isConnected) paint(state, root);
  }

  /* Kart açıldıktan (ya da "PLM'den yenile"den) sonra çağrılır; kartın
     ilk çizimini beklemez. Eski istek sonucu yeni kartın üstüne yazılmaz. */
  async function load(state, root, fresh) {
    if (!state || state.mode !== 'row') return;
    const fabric = fabricState(state);
    const styleId = Number(state.card && state.card.styleId);
    const token = fabric.token + 1;
    fabric.token = token;
    if (fresh) { fabric.whereUsed = null; fabric.whereUsedCache.clear(); }
    if (!(styleId > 0)) { fabric.status = 'error'; fabric.error = { code: 'PLM_STYLE_ID_REQUIRED' }; paint(state, root); return; }
    fabric.status = 'loading'; fabric.error = null;
    paint(state, root);
    try {
      const payload = await postJson('/api/plm/style-fabrics', { styleId, fresh: Boolean(fresh) });
      if (fabric.token !== token) return;
      fabric.rows = Array.isArray(payload.fabrics) ? payload.fabrics : [];
      fabric.status = 'ready';
    } catch (error) {
      if (fabric.token !== token) return;
      fabric.status = 'error'; fabric.error = error;
    }
    if (root.isConnected) paint(state, root);
  }

  /* ---------------- Toplu alım fırsatları (yalnız BL verisi) ---------------- */
  let activeBulk = null; // { handle, model }

  function qtyCell(qty) {
    if (!qty || !qty.rows) return '—';
    const unknown = qty.unknownRows ? ` <small>${esc(L(`(+${qty.unknownRows} satır bilinmiyor)`, `(+${qty.unknownRows} row(s) unknown)`))}</small>` : '';
    return `${esc(number(qty.total))}${unknown}`;
  }

  /* Gruplama sezon değişince bir kez hesaplanır; dil değişimi yalnız yeniden
     çizer. Model listeleri grup açılınca çizilir ve ilk BULK_ROWS fırsat
     gösterilir: büyük Koleksiyon'da (binlerce grup) DOM'u küçük tutar. */
  const BULK_ROWS = 200;
  function bulkResult(model) {
    if (!model.result || model.resultSeason !== model.season) {
      model.result = bulkEngine().group(model.input, { season: model.season, minModels: 2 });
      model.resultSeason = model.season;
      model.showAll = false;
    }
    if (!model.seasons) model.seasons = bulkEngine().seasonsOf(model.input);
    return model.result;
  }

  function modelList(model, group) {
    return group.models.map(item => `<li><b>${esc(item.plmId)}</b> <span>${esc(item.label || '')}</span>
      <small>${esc([item.seasons.join(', '), item.usages.join(' + ')].filter(Boolean).join(' · '))}</small>
      <small>${esc(L('Koleksiyon', 'Collection'))}: ${qtyCell(item.collectionQty)} · ${esc(L('Sipariş', 'Order'))}: ${model.ordersMissing ? '—' : qtyCell(item.ordersQty)}</small></li>`).join('');
  }

  function bulkBody(model) {
    const result = bulkResult(model);
    const filter = `<label class="plmCardFilter">${esc(L('Sezon', 'Season'))}<select data-bulk-season>
        <option value="">${esc(L('Tümü', 'All'))}</option>
        ${model.seasons.map(season => `<option value="${esc(season)}"${season === model.season ? ' selected' : ''}>${esc(season)}</option>`).join('')}</select></label>`;
    const notes = [
      L(`${number(result.stats.models)} model incelendi`, `${number(result.stats.models)} style(s) checked`),
      result.stats.modelsWithoutBom ? L(`${number(result.stats.modelsWithoutBom)} modelin BOM'u BL'de yok ya da eski (PLM Senkronizasyonu ile yenileyin)`, `${number(result.stats.modelsWithoutBom)} without a BOM in BL or with an old one (refresh with PLM Synchronization)`) : '',
      result.stats.modelsWithoutFabric ? L(`${number(result.stats.modelsWithoutFabric)} modelin BOM'unda kumaş satırı yok`, `${number(result.stats.modelsWithoutFabric)} with no fabric line in the BOM`) : '',
      model.ordersMissing ? L('Siparişler henüz yüklenmedi; sipariş adedi gösterilmiyor', 'Orders are not loaded yet; order quantities are not shown') : '',
    ].filter(Boolean).join(' · ');
    const groups = result.opportunities;
    const shown = model.showAll ? groups : groups.slice(0, BULK_ROWS);
    const more = shown.length < groups.length
      ? `<p class="cpaEmpty plmFabricNote">${esc(L(`En çok modeli olan ${number(shown.length)} fırsat gösteriliyor (toplam ${number(groups.length)}).`, `Showing the ${number(shown.length)} opportunities with the most styles (${number(groups.length)} in total).`))}
          <button type="button" class="cpaBtn ghost sm" data-bulk-all>${esc(L('Tümünü göster', 'Show all'))}</button></p>` : '';
    const table = groups.length
      ? `<div class="cpaScroll"><table class="cpaTable plmFabricTable"><thead><tr>
          <th>${esc(L('Kumaş', 'Fabric'))}</th><th>${esc(L('Model', 'Styles'))}</th><th>${esc(L('Sezonlar', 'Seasons'))}</th>
          <th>${esc(L('Koleksiyon adedi', 'Collection qty'))}</th><th>${esc(L('Sipariş adedi', 'Order qty'))}</th></tr></thead><tbody>
          ${shown.map((group, index) => {
            const name = [group.category, group.code, group.name].filter(Boolean).join(' · ') || group.materialId;
            return `<tr><td><details data-bulk-group="${index}"><summary>${esc(name)}</summary><ul class="plmFabricModels"></ul></details></td>
              <td>${esc(number(group.modelCount))}</td><td>${esc(group.seasons.map(bucket => `${bucket.season} (${bucket.modelCount})`).join(', ') || '—')}</td>
              <td>${qtyCell(group.collectionQty)}</td><td>${model.ordersMissing ? '—' : qtyCell(group.ordersQty)}</td></tr>`;
          }).join('')}</tbody></table></div>${more}`
      : `<p class="cpaEmpty">${esc(model.season ? L('Seçili sezonda aynı kumaşı kullanan birden fazla model yok.', 'No fabric is shared by more than one style in the selected season.') : L('Aynı kumaşı kullanan birden fazla model yok.', 'No fabric is shared by more than one style.'))}</p>`;
    return `<div class="plmCardSectionHead">${filter}</div>
      <p class="cpaEmpty plmFabricNote">${esc(notes)}</p>
      <p class="cpaEmpty plmFabricNote">${esc(L('Koleksiyon adedi (plan) ve sipariş adedi (onaylı) ayrı gösterilir; aynı modelin adedini iki kez saymamak için toplanmaz.', 'Collection quantity (plan) and order quantity (confirmed) are shown separately and not added, so the same style is not counted twice.'))}</p>
      ${table}`;
  }

  function paintBulk() {
    if (!activeBulk || activeBulk.handle.closed) return;
    const { handle, model } = activeBulk;
    handle.body.innerHTML = bulkBody(model);
    const season = handle.body.querySelector('[data-bulk-season]');
    if (season) season.onchange = () => { model.season = season.value; paintBulk(); };
    const all = handle.body.querySelector('[data-bulk-all]');
    if (all) all.onclick = () => { model.showAll = true; paintBulk(); };
    handle.body.querySelectorAll('details[data-bulk-group]').forEach(details => {
      details.ontoggle = () => {
        const list = details.querySelector('.plmFabricModels');
        const group = model.result.opportunities[Number(details.dataset.bulkGroup)];
        if (details.open && list && group && !list.childElementCount) list.innerHTML = modelList(model, group);
      };
    });
  }

  async function fetchBomFabrics(plmIds) {
    const boms = {};
    for (let index = 0; index < plmIds.length; index += BOM_BATCH) {
      const payload = await postJson('/api/plm-sync/bom/fabrics', { plmIds: plmIds.slice(index, index + BOM_BATCH) });
      Object.entries(payload.entries || {}).forEach(([plmId, entry]) => {
        // Eski (yalnız baskı) kayıtta kumaş satırı yoktur: "BOM yok" sayılır, "kumaş yok" değil.
        if (entry && entry.coverage === 'full') boms[plmId] = entry.fabrics || [];
      });
    }
    return boms;
  }

  async function openBulk(options) {
    const modal = card()?.openModal;
    if (!modal || !bulkEngine()) throw new Error(L('PLM kumaş modülü yüklenemedi.', 'The PLM fabric module is not loaded.'));
    const handle = modal(L('Toplu Alım Fırsatları', 'Bulk Buying Opportunities'));
    handle.overlay.querySelector('.cpaModal')?.classList.add('plmFabricBulkModal');
    handle.footer.innerHTML = `<button type="button" class="cpaBtn" data-bulk-close>${esc(L('Kapat', 'Close'))}</button>`;
    handle.footer.querySelector('[data-bulk-close]').onclick = () => handle.close();
    handle.body.innerHTML = busy(L('BL\'deki BOM kayıtları okunuyor…', 'Reading BOM records in BL…'));
    const subtitle = handle.overlay.querySelector('[data-card-subtitle]');
    if (subtitle) subtitle.textContent = L('Aynı PLM kumaşını kullanan BL modelleri · PLM\'ye istek atılmaz', 'BL styles sharing the same PLM fabric · no PLM request');
    try {
      const sources = typeof options?.sources === 'function' ? options.sources() : { collection: [], orders: null };
      const collection = Array.isArray(sources.collection) ? sources.collection : [];
      const orders = Array.isArray(sources.orders) ? sources.orders : [];
      const plmIds = [...new Set([...collection, ...orders].map(row => bulkEngine().plmIdOf(row && row.plmId)).filter(Boolean))];
      if (!plmIds.length) { handle.body.innerHTML = busy(L('PLM ID\'si olan model yok.', 'No style has a PLM ID.')); return handle; }
      const boms = await fetchBomFabrics(plmIds);
      if (handle.closed) return handle;
      activeBulk = { handle, model: { input: { collection, orders, boms }, season: '', ordersMissing: !Array.isArray(sources.orders) } };
      paintBulk();
    } catch (error) {
      if (!handle.closed) handle.body.innerHTML = busy(L('BOM kayıtları okunamadı: ', 'BOM records could not be read: ') + text(error && error.message));
    }
    return handle;
  }

  /* Dil değişince açık görünümler aktif dille yeniden çizilir. */
  function refreshLanguage() {
    if (activeCard && activeCard.root.isConnected) paint(activeCard.state, activeCard.root);
    if (activeBulk && !activeBulk.handle.closed) paintBulk();
  }

  const api = { section, bind, load, openBulk, refreshLanguage };
  global.BLPlmFabricCard = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
