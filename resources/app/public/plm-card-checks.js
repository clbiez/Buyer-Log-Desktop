/* Buyer Log — PLM model kartında iki kontrol bölümü.
 *
 *   Ürün kartı hazırlığı — kartın zaten okuduğu PLM bölümlerinden (ek istek
 *     yok) plm-product-card-readiness.js ile; yalnız model "5-Approved /
 *     Create Product Card" aşamasından önceyse (ya da aşama bilinmiyorsa)
 *     gösterilir. Yalnız gösterim: PLM'e ve BL'ye yazmaz.
 *   BOM kontrolü — kart açılınca yerel BOM deposuyla (PLM isteği yok);
 *     "Ayrıntılı kontrol" yalnız bu modeli PLM'den okur. Kurallar sunucuda
 *     plm-bom-control-engine.js ile çalışır (/api/plm/bom-check).
 * plm-style-card.js çağırır: render(state) → HTML, bind(state, root, rerender). */
(function (global) {
  'use strict';
  if (global.BLPlmCardChecks) return;

  const isEn = () => typeof appLang !== 'undefined' && appLang === 'en';
  const L = (tr, en) => (isEn() ? en : tr);
  const T = pair => (pair ? (isEn() ? pair.en : pair.tr) : '');
  const esc = value => (typeof escapeHtml === 'function' ? escapeHtml(String(value == null ? '' : value))
    : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])));
  const text = value => String(value == null ? '' : value).trim();
  const readiness = () => global.BLPlmProductCardReadiness;
  const tag = (tone, label) => `<span class="cpaPlm tone-${tone}">${esc(label)}</span>`;

  const SEVERITY = {
    error: { tone: 'bad', tr: 'Hata', en: 'Error' },
    warning: { tone: 'wait', tr: 'Uyarı', en: 'Warning' },
    unverified: { tone: 'off', tr: 'Doğrulanamadı', en: 'Unverified' },
  };
  const READINESS_TONE = { missing: 'bad', notApproved: 'bad', unrecognized: 'wait', unverified: 'off' };
  /* Bulgu metni: kural + tür. {actual} / {actualName} bulgudan gelir. */
  const FINDING_TEXT = {
    'Y1:general-missing': { tr: 'Ana kumaş genel bilgide girilmemiş.', en: 'The main fabric is not set in general information.' },
    'Y1:bom-main-missing': { tr: 'BOM\'da ana kumaş (isMain) satırı yok.', en: 'The BOM has no main fabric (isMain) row.' },
    'Y1:bom-main-multiple': { tr: 'BOM\'da birden çok ana kumaş satırı var.', en: 'The BOM has more than one main fabric row.' },
    'Y1:mismatch': { tr: 'Genel bilgideki ana kumaş BOM\'daki ana kumaşla aynı değil.', en: 'The main fabric in general information differs from the BOM main fabric.' },
    'Y2:gsm-missing': { tr: 'Kumaş satırında gramaj (gsm) boş.', en: 'The fabric row has no weight (gsm).' },
    'Y3:composition-missing': { tr: 'Kumaş satırında kompozisyon boş.', en: 'The fabric row has no composition.' },
    'Y4:composition-total': { tr: 'Kumaş kompozisyonu toplamı %100 değil (%{actual}).', en: 'The fabric composition does not add up to 100% ({actual}%).' },
    'Y4:composition-unread': { tr: 'Kumaş kompozisyonu PLM\'den okunamadı.', en: 'The fabric composition could not be read from PLM.' },
    'Y5:library-not-approved': { tr: 'Kütüphane kaydı iş akışında onaylı değil ({actualName}).', en: 'The library record is not approved in the workflow ({actualName}).' },
    'Y5:approval-values-unknown': { tr: 'Kütüphane onayının "onaylı" değerleri henüz tanımlı değil; onay denetlenemedi.', en: 'The approved values for library approval are not defined yet; approval could not be checked.' },
    'Y5:workflow-unread': { tr: 'Kütüphane kaydında iş akışı durumu yok.', en: 'The library record has no workflow status.' },
    'Y6:graphic-not-approved': { tr: 'Lisanslı modelde baskının grafik onayı yok ({actualName}).', en: 'A print on a licensed style has no graphic approval ({actualName}).' },
    'Y6:approval-values-unknown': { tr: 'Grafik onayının "onaylı" değerleri henüz tanımlı değil; grafik onayı denetlenemedi.', en: 'The approved values for graphic approval are not defined yet; graphic approval could not be checked.' },
    'Y6:model-licence-unknown': { tr: 'Modelin lisans durumu bilinmiyor; grafik onayı denetlenemedi.', en: 'The style licence is unknown; graphic approval could not be checked.' },
    'Y6:licence-rule-unavailable': { tr: 'Lisans kuralı yüklenemedi; grafik onayı denetlenemedi.', en: 'The licence rule is unavailable; graphic approval could not be checked.' },
    'Y7:licence-brand-mismatch': { tr: 'Baskının lisans markası ({actualName}) modelin lisansıyla uyuşmuyor.', en: 'The print licence brand ({actualName}) does not match the style licence.' },
    'Y7:model-licence-unknown': { tr: 'Modelin lisans durumu bilinmiyor; baskı lisansı denetlenemedi.', en: 'The style licence is unknown; print licences could not be checked.' },
    'Y7:licence-rule-unavailable': { tr: 'Lisans kuralı yüklenemedi; baskı lisansı denetlenemedi.', en: 'The licence rule is unavailable; print licences could not be checked.' },
    'Y8:rfid-trim-missing': { tr: 'Genel bilgideki RFID trimi BOM\'un Trim satırlarında yok.', en: 'The RFID trim in general information is not among the BOM trim rows.' },
    'Y9:set-children-missing': { tr: 'Takımın parçaları okunamadı.', en: 'The set parts could not be read.' },
    'bom:fabric-fields-unread': { tr: 'Kayıtlı BOM ana kumaş, gramaj ve kompozisyon alanlarını tutmaz; bunlar ayrıntılı kontrolde denetlenir.', en: 'The stored BOM does not keep main fabric, weight and composition; the detailed check covers them.' },
    'general:unread': { tr: 'Genel bilgi okunamadı.', en: 'General information could not be read.' },
  };
  function findingText(item, phase) {
    if (item.rule === 'bom' && item.kind === 'unread') {
      return phase === 'local'
        ? L('Bu model için kayıtlı tam BOM yok (CP\'de PLM BOM senkronu doldurur).', 'There is no fully stored BOM for this style (the CP PLM BOM sync stores it).')
        : L('BOM PLM\'den okunamadı.', 'The BOM could not be read from PLM.');
    }
    const pair = FINDING_TEXT[item.rule + ':' + item.kind];
    const base = pair ? T(pair) : `${item.rule} · ${item.kind}`;
    return base.replace('{actual}', text(item.actual)).replace('{actualName}', text(item.actualName) || text(item.actual) || '—');
  }
  const RULE_NAME = {
    Y1: { tr: 'Ana kumaş', en: 'Main fabric' }, Y2: { tr: 'Gramaj', en: 'Weight' }, Y3: { tr: 'Kompozisyon', en: 'Composition' },
    Y4: { tr: 'Kompozisyon toplamı', en: 'Composition total' }, Y5: { tr: 'Kütüphane onayı', en: 'Library approval' },
    Y6: { tr: 'Grafik onayı', en: 'Graphic approval' }, Y7: { tr: 'Lisans markası', en: 'Licence brand' },
    Y8: { tr: 'RFID trimi', en: 'RFID trim' }, Y9: { tr: 'Takım', en: 'Set' },
    bom: { tr: 'BOM', en: 'BOM' }, general: { tr: 'Genel bilgi', en: 'General information' },
  };

  /* ---------------- Durum ---------------- */
  function prepare(state) {
    if (!state || !state.card) return null;
    if (state.checks && state.checks.card === state.card) return state.checks;
    let ready = null;
    try { ready = readiness()?.fromCard ? readiness().fromCard(state.card) : null; } catch (_) { ready = null; }
    state.checks = { card: state.card, readiness: ready, bom: { status: 'idle', data: null } };
    return state.checks;
  }

  async function requestJson(url, options) {
    const response = await fetch(url, { cache: 'no-store', ...(options || {}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) throw Object.assign(new Error(payload.error || 'PLM'), { code: payload.code || '' });
    return payload;
  }

  async function run(state, checks, detail, rerender) {
    const card = checks.card;
    const previous = checks.bom.data;
    checks.bom = { status: 'loading', detail, data: previous };
    if (detail) rerender();
    try {
      if (detail && typeof ensureCoreNectumApiConnection === 'function' && !await ensureCoreNectumApiConnection().catch(() => false)) {
        throw Object.assign(new Error('PLM'), { code: 'PLM_NOT_READY' });
      }
      const general = { ...(card.general || {}), isSet: Boolean(card.model && card.model.isSet === true) };
      const data = await requestJson('/api/plm/bom-check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(detail
          ? { plmCode: card.plmCode, styleId: card.styleId, detail: true, language: isEn() ? 'en' : 'tr' }
          : { plmCode: card.plmCode, general }),
      });
      if (state.checks !== checks) return;
      checks.bom = { status: 'done', detail, data, revealed: !detail };
    } catch (error) {
      if (state.checks !== checks) return;
      checks.bom = { status: 'error', detail, data: previous, error };
    }
    rerender();
  }

  /* ---------------- Görünüm ---------------- */
  function readinessSection(checks) {
    const ready = checks.readiness;
    const R = readiness();
    if (!ready || !R || !ready.visible) return '';
    const stage = ready.stage.known ? ready.stage.name : L('aşama bilinmiyor', 'stage unknown');
    const summary = ready.ready
      ? tag('ok', L('Hazır', 'Ready'))
      : [ready.blocking ? tag('bad', L(`${ready.blocking} eksik`, `${ready.blocking} missing`)) : '',
        ready.unverified ? tag('off', L(`${ready.unverified} doğrulanamadı`, `${ready.unverified} unverified`)) : ''].join('');
    const rows = ready.bySection.flatMap(group => group.items.map((item, index) => `<tr>
        ${index === 0 ? `<th scope="rowgroup" rowspan="${group.items.length}">${esc(T(group.label))}</th>` : ''}
        <td>${esc(item.label)}</td><td>${tag(READINESS_TONE[item.status] || 'off', T(R.STATUS_TEXT[item.status]))}</td>
        <td>${esc(item.reason || '')}</td></tr>`)).join('');
    const body = rows
      ? `<div class="cpaScroll"><table class="cpaTable plmCardFields"><thead><tr><th>${esc(L('PLM sekmesi', 'PLM tab'))}</th><th>${esc(L('Alan', 'Field'))}</th><th>${esc(L('Durum', 'Status'))}</th><th>${esc(L('Not', 'Note'))}</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<p class="cpaEmpty">${esc(L('Ürün kartı için zorunlu alanların hepsi dolu.', 'All fields required for the product card are complete.'))}</p>`;
    return `<section class="plmCardSection" data-card-readiness><div class="plmCardSectionHead"><h3>${esc(L('Ürün kartı hazırlığı', 'Product card readiness'))}</h3>
      <span class="plmCardInline">${summary}</span></div>
      <p class="plmCardNote">${esc(L(`Aşama: ${stage}. Liste "5-Approved / Create Product Card" aşamasına kadar gösterilir; yalnız bilgi verir.`, `Stage: ${stage}. Shown until "5-Approved / Create Product Card"; display only.`))}</p>${body}</section>`;
  }

  function findingRows(findings, phase) {
    const order = { error: 0, warning: 1, unverified: 2 };
    const unreadLibrary = findings.filter(item => item.rule === 'library' && item.kind === 'detail-unread');
    const shown = findings.filter(item => !(item.rule === 'library' && item.kind === 'detail-unread'))
      .sort((a, b) => (order[a.severity] - order[b.severity]) || String(a.part).localeCompare(String(b.part)));
    const rows = shown.map(item => {
      const severity = SEVERITY[item.severity] || SEVERITY.unverified;
      const component = [item.componentCode, item.componentName].map(text).filter(Boolean).join(' · ');
      return `<tr><td>${tag(severity.tone, T(severity))}</td><td>${esc(T(RULE_NAME[item.rule]) || item.rule)}</td>
        <td>${esc(findingText(item, phase))}</td><td>${esc(component)}</td><td>${esc(item.part || '')}</td></tr>`;
    });
    if (unreadLibrary.length) {
      rows.push(`<tr><td>${tag('off', T(SEVERITY.unverified))}</td><td>${esc(L('Kütüphane', 'Library'))}</td>
        <td>${esc(phase === 'local'
          ? L(`${unreadLibrary.length} kumaş/baskı kaydı okunmadı; kompozisyon, grafik onayı ve baskı lisansı ayrıntılı kontrolde denetlenir.`, `${unreadLibrary.length} fabric/print record(s) not read; composition, graphic approval and print licence are checked in the detailed check.`)
          : L(`${unreadLibrary.length} kütüphane kaydı PLM'den okunamadı.`, `${unreadLibrary.length} library record(s) could not be read from PLM.`))}</td><td></td><td></td></tr>`);
    }
    return rows.join('');
  }

  function bomSection(checks) {
    const bom = checks.bom;
    const data = bom.data;
    const loadingDetail = bom.status === 'loading' && bom.detail;
    let status = '';
    if (bom.status === 'idle' || (bom.status === 'loading' && !data)) status = L('Kayıtlı BOM denetleniyor…', 'Checking the stored BOM…');
    if (loadingDetail) status = L('Yalnız bu model PLM\'den okunuyor…', 'Reading this style only from PLM…');
    if (bom.status === 'error') {
      const code = text(bom.error && bom.error.code);
      status = bom.detail
        ? L(`Ayrıntılı kontrol yapılamadı${code ? ` (${code})` : ''}. CoreNectum oturumunu kontrol edip tekrar deneyin.`, `The detailed check failed${code ? ` (${code})` : ''}. Check the CoreNectum session and try again.`)
        : L(`Kayıtlı BOM denetlenemedi${code ? ` (${code})` : ''}.`, `The stored BOM could not be checked${code ? ` (${code})` : ''}.`);
    }
    let source = '';
    let table = '';
    let summary = '';
    if (data && data.result) {
      const result = data.result;
      if (data.phase === 'local') {
        const when = data.storedAt ? new Date(data.storedAt) : null;
        source = when && !Number.isNaN(when.getTime())
          ? L(`Kayıtlı BOM'a göre (${when.toLocaleDateString('tr-TR')}). PLM'e istek gönderilmedi.`, `Based on the stored BOM (${when.toLocaleDateString('en-GB')}). No PLM request was sent.`)
          : L('Kayıtlı BOM\'a göre. PLM\'e istek gönderilmedi.', 'Based on the stored BOM. No PLM request was sent.');
      } else {
        const when = data.readAt ? new Date(data.readAt) : null;
        const time = when && !Number.isNaN(when.getTime()) ? when.toLocaleTimeString(isEn() ? 'en-GB' : 'tr-TR', { hour: '2-digit', minute: '2-digit' }) : '';
        const lib = data.library || {};
        source = L(`PLM'den okundu ${time} · yalnız bu model · ${lib.read || 0}/${lib.requested || 0} kütüphane kaydı.`, `Read from PLM ${time} · this style only · ${lib.read || 0}/${lib.requested || 0} library record(s).`);
      }
      summary = !result.errors && !result.warnings
        ? tag('ok', L('Hata yok', 'No errors'))
        : [result.errors ? tag('bad', L(`${result.errors} hata`, `${result.errors} error(s)`)) : '',
          result.warnings ? tag('wait', L(`${result.warnings} uyarı`, `${result.warnings} warning(s)`)) : ''].join('');
      if (result.unverified) summary += tag('off', L(`${result.unverified} doğrulanamadı`, `${result.unverified} unverified`));
      const rows = findingRows(Array.isArray(result.findings) ? result.findings : [], data.phase);
      table = rows
        ? `<div class="cpaScroll"><table class="cpaTable plmCardFields"><thead><tr><th>${esc(L('Sonuç', 'Result'))}</th><th>${esc(L('Kural', 'Rule'))}</th><th>${esc(L('Açıklama', 'Description'))}</th><th>${esc(L('Bileşen', 'Component'))}</th><th>${esc(L('Parça', 'Part'))}</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : `<p class="cpaEmpty">${esc(L('BOM kontrolünde bulgu yok.', 'The BOM check found nothing.'))}</p>`;
    }
    const button = `<button type="button" class="cpaBtn ghost" data-card-bom-detail${bom.status === 'loading' ? ' disabled' : ''}>${esc(data && data.phase === 'detail' ? L('PLM\'den yeniden denetle', 'Check again from PLM') : L('Ayrıntılı kontrol (PLM\'den oku)', 'Detailed check (read from PLM)'))}</button>`;
    return `<section class="plmCardSection" data-card-bom-check><div class="plmCardSectionHead"><h3>${esc(L('BOM kontrolü', 'BOM check'))}</h3>
      <span class="plmCardInline">${summary}${button}</span></div>
      ${source ? `<p class="plmCardNote">${esc(source)}</p>` : ''}${status ? `<p class="plmCardNote" role="status">${esc(status)}</p>` : ''}${table}</section>`;
  }

  function render(state) {
    const checks = prepare(state);
    if (!checks) return '';
    return readinessSection(checks) + bomSection(checks);
  }

  function bind(state, root, rerender) {
    const checks = state && state.checks;
    if (!checks || !root) return;
    if (checks.bom.status === 'idle') run(state, checks, false, rerender);
    const detail = root.querySelector('[data-card-bom-detail]');
    if (detail) detail.onclick = () => (checks.bom.status === 'loading' ? null : run(state, checks, true, rerender));
    if (checks.bom.status === 'done' && checks.bom.detail && !checks.bom.revealed) {
      checks.bom.revealed = true;
      const section = root.querySelector('[data-card-bom-check]');
      if (section && global.BLMotionPlus?.enabled?.()) global.BLMotionPlus.play('card', section);
    }
  }

  const api = { render, bind, findingText, FINDING_TEXT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.BLPlmCardChecks = api;
})(typeof window !== 'undefined' ? window : globalThis);
