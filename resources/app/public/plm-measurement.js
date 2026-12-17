/* Buyer Log — PLM Ölçü Tablosu (Koleksiyon, CP, Siparişler sağ tık menüsü).
 *
 * Üç görünüm:
 *   Ölçü tablosu   POM × beden ızgarası, baz beden vurgulu, ± tolerans, isteğe bağlı
 *                  grade adımları; pasif bedenler gizli; Excel'e aktarım.
 *   Kopya farkı    model PLM'de başka modelden kopyalandıysa (copiedFrom) iki tablo
 *                  karşılaştırılır: fark = bu model − kaynak; eşik ayarlanabilir.
 *   Blok kalıp     modelin blok kalıptan sapması (kritik POM'lar önde), aynı bloğu
 *                  kullanan modeller ve seçilenlerin yan yana karşılaştırması.
 * Fark kuralları tek yerde: plm-measurement-diff.js (BLPlmMeasurementDiff).
 * PLM'ye yalnız sunucu route'larıyla (yalnız okuma, sunucu önbelleği) gidilir;
 * eşik değişince yeniden istek atılmaz. PLM'ye hiçbir yazma gitmez. */
(function (global) {
  'use strict';
  if (global.BLPlmMeasurement) return;

  const isEn = () => typeof appLang !== 'undefined' && appLang === 'en';
  const L = (tr, en) => (isEn() ? en : tr);
  const esc = value => (typeof escapeHtml === 'function' ? escapeHtml(String(value == null ? '' : value))
    : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])));
  const text = value => String(value == null ? '' : value).trim();
  const diffApi = () => global.BLPlmMeasurementDiff;
  const COMPARE_PICK_MAX = 10;
  const DEFAULT_THRESHOLD = 0.5;

  const ERROR_TEXT = {
    PLM_STYLE_NOT_FOUND: ['PLM\'de bu kodla birebir eşleşen model bulunamadı.', 'No PLM style matches this code exactly.'],
    PLM_STYLE_AMBIGUOUS: ['Bu kod PLM\'de birden fazla modelle eşleşti; otomatik seçim yapılmadı.', 'This code matched more than one PLM style; nothing was picked automatically.'],
    PLM_CODE_REQUIRED: ['Bu satırda PLM kodu yok.', 'This row has no PLM code.'],
    CORENECTUM_API_TOKEN_REQUIRED: ['PLM oturumu yok. CoreNectum oturumunu açıp tekrar deneyin.', 'No PLM session. Sign in to CoreNectum and try again.'],
    CORENECTUM_API_TOKEN_INVALID: ['PLM oturumu geçersiz. CoreNectum oturumunu yenileyip tekrar deneyin.', 'The PLM session is no longer valid. Renew the CoreNectum session and try again.'],
    CORENECTUM_API_TIMEOUT: ['PLM zamanında yanıt vermedi. Biraz sonra tekrar deneyin.', 'PLM did not respond in time. Try again shortly.'],
    CORENECTUM_API_NETWORK_ERROR: ['PLM\'e ulaşılamadı. Şirket ağı veya VPN bağlantısını kontrol edin.', 'PLM could not be reached. Check the company network or VPN.'],
    PLM_API_UNSUCCESSFUL: ['PLM isteği başarısız döndü.', 'PLM returned an unsuccessful response.'],
    PLM_NOT_READY: ['PLM bağlantısı hazır değil. CoreNectum oturumunu açıp tekrar deneyin.', 'The PLM connection is not ready. Sign in to CoreNectum and try again.'],
  };
  function errorText(error) {
    const known = ERROR_TEXT[error && error.code];
    if (known) return L(known[0], known[1]);
    const detail = isEn() ? '' : text(error && error.message); // sunucu metni Türkçedir
    const code = error && error.code ? ` (${error.code})` : '';
    return detail || L(`PLM ölçü bilgisi okunamadı${code}.`, `PLM measurements could not be read${code}.`);
  }

  async function requestJson(url, body) {
    const response = await fetch(url, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) throw Object.assign(new Error(payload.error || response.statusText || 'PLM'), { code: payload.code || '', status: response.status });
    if (payload.styleLinks && typeof applyPlmStyleLinksPayload === 'function') {
      try { applyPlmStyleLinksPayload(payload.styleLinks); } catch (_) { /* bağlantı haritası tazeleme isteğe bağlı */ }
    }
    return payload;
  }
  async function ensurePlmReady() {
    if (typeof ensureCoreNectumApiConnection !== 'function') return true;
    try { return await ensureCoreNectumApiConnection(); } catch (_) { return false; }
  }

  /* ---------------- Biçim ---------------- */
  const locale = () => (isEn() ? 'en-GB' : 'tr-TR');
  function num(value) { return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString(locale(), { maximumFractionDigits: 2 }) : ''; }
  function signed(value) { return typeof value === 'number' && value > 0 ? `+${num(value)}` : num(value); }
  /* Sayılı etiket: TR tekil/çoğul aynı; EN tekilde ayrı. */
  function count(n, tr, enOne, enMany) { return isEn() ? `${n} ${n === 1 ? enOne : enMany}` : `${n} ${tr}`; }
  function tag(tone, label, title) { return `<span class="cpaPlm tone-${tone}"${title ? ` title="${esc(title)}"` : ''}>${esc(label)}</span>`; }
  function chip(label, value) { return value ? `<div class="cpaChip is-static"><span class="l">${esc(label)}</span><b>${esc(value)}</b></div>` : ''; }
  function tolText(tolerance) {
    if (!tolerance || (tolerance.minus == null && tolerance.plus == null)) return '';
    return `−${num(tolerance.minus) || '?'} / +${num(tolerance.plus) || '?'}`;
  }
  function pomLabel(pom, duplicated) { return duplicated ? `${pom.code} · ${pom.occurrence}` : pom.code; }
  function duplicatedCodes(poms) {
    const counts = new Map();
    for (const pom of poms || []) counts.set(pom.code, (counts.get(pom.code) || 0) + 1);
    return new Set([...counts].filter(([, count]) => count > 1).map(([code]) => code));
  }
  function styleLabel(style) { return [style && style.plmCode, style && style.styleName].filter(Boolean).join(' · '); }
  function warningText(table) {
    if (!table) return L('PLM ölçü tablosu okunamadı.', 'The PLM measurement table could not be read.');
    if (table.warnings.includes('unexpectedShape')) return L('PLM ölçü yanıtı beklenen biçimde değil.', 'The PLM measurement response is not in the expected shape.');
    if (!table.poms.length) return L('PLM\'de bu model için ölçü tablosu yok.', 'PLM has no measurement table for this style.');
    return '';
  }

  /* ---------------- Modal ---------------- */
  function openModal(title) {
    const overlay = document.createElement('div');
    overlay.className = 'cpaModalOverlay';
    overlay.innerHTML = `<div class="cpaModal plmMeasureModal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header>
      <div><b>${esc(title)}</b><small data-measure-subtitle></small></div>
      <button type="button" data-measure-close aria-label="${esc(L('Kapat', 'Close'))}">×</button></header>
      <div class="cpaModalBody plmMeasureBody" data-measure-body></div><footer data-measure-footer></footer></div>`;
    let release = () => {};
    const handle = {
      overlay,
      body: overlay.querySelector('[data-measure-body]'),
      footer: overlay.querySelector('[data-measure-footer]'),
      subtitle: overlay.querySelector('[data-measure-subtitle]'),
      closed: false,
      close() { if (handle.closed) return; handle.closed = true; release(); overlay.remove(); },
    };
    overlay.querySelector('[data-measure-close]').onclick = () => handle.close();
    document.body.appendChild(overlay);
    release = global.BLUI?.bindDialogKeyboard?.(overlay, { onEscape: () => handle.close() }) || (() => {});
    if (global.BLMotionPlus?.enabled?.()) global.BLMotionPlus.play('overlay', overlay.querySelector('.cpaModal'));
    return handle;
  }

  /* ---------------- Görünüm: başlık ve sekmeler ---------------- */
  function renderHeader(state) {
    const data = state.data, header = data.header || {};
    const revision = header.latestRevisionNumber != null
      ? (header.basedOnRevisionNumber != null ? `${num(header.latestRevisionNumber)} (${L('temel', 'based on')} ${num(header.basedOnRevisionNumber)})` : num(header.latestRevisionNumber)) : '';
    const chips = [
      chip(L('Beden aralığı', 'Size range'), header.sizeRange && header.sizeRange.name),
      chip(L('Baz beden', 'Base size'), (data.table && data.table.baseSizeCode) || (header.baseSize && header.baseSize.code)),
      chip('Fit', header.fit3d),
      chip(L('Blok kalıp', 'Block pattern'), header.blockFit && header.blockFit.name),
      chip(L('Revizyon', 'Revision'), revision),
      chip(L('Değiştirilme', 'Modified'), header.modifiedDate),
      chip(L('Birim', 'Unit'), data.table && data.table.unit ? `${data.table.unit} (${L('varsayım', 'assumed')})` : ''),
    ].join('');
    const notes = [
      header.technicalMeetingNotes ? `<p class="plmMeasureNote"><b>${esc(L('Teknik toplantı notu', 'Technical meeting note'))}:</b> ${esc(header.technicalMeetingNotes)}</p>` : '',
      header.modelRiskNote ? `<p class="plmMeasureNote"><b>${esc(L('Model risk notu', 'Model risk note'))}:</b> ${esc(header.modelRiskNote)}</p>` : '',
    ].join('');
    const failed = Object.keys(data.errors || {});
    const errorNote = failed.length ? `<p class="cpaEmpty" role="status">${esc(L('PLM\'den okunamayan bölümler: ', 'Sections PLM could not return: '))}${esc(failed.map(key => ({
      model: L('model bilgisi', 'style information'), info: L('ölçü bilgisi', 'measurement information'), detail: L('ölçü tablosu', 'measurement table'),
    }[key] || key)).join(', '))}</p>` : '';
    return `<div class="cpaChips">${chips}</div>${notes}${errorNote}`;
  }
  function renderTabs(state) {
    const tabs = [['table', L('Ölçü tablosu', 'Measurements')]];
    if (state.data.copiedFrom) tabs.push(['copy', L('Kopya farkı', 'Copy difference')]);
    if (state.data.pattern) tabs.push(['pattern', L('Blok kalıp', 'Block pattern')]);
    if (tabs.length < 2) return '';
    return `<div class="cpaSeg" role="group" aria-label="${esc(L('Görünüm', 'View'))}">${tabs.map(([key, label]) =>
      `<button type="button" data-measure-tab="${key}" class="${state.tab === key ? 'is-on' : ''}" aria-pressed="${state.tab === key}">${esc(label)}</button>`).join('')}</div>`;
  }

  /* ---------------- Görünüm: ölçü tablosu ---------------- */
  function renderMeasurementTable(state) {
    const table = state.data.table;
    const warning = warningText(table);
    if (warning) return `<p class="cpaEmpty">${esc(warning)}</p>`;
    const base = table.baseSizeCode, dup = duplicatedCodes(table.poms);
    const head = table.sizeCodes.map(size => `<th scope="col" class="plmMeasureNum">${esc(size)}${size === base ? ` ${tag('ok', L('Baz', 'Base'))}` : ''}</th>`).join('');
    const rows = table.poms.map(pom => {
      const cells = table.sizeCodes.map(size => {
        const cell = pom.values[size];
        if (!cell || cell.value == null) return '<td class="plmMeasureNum">—</td>';
        const grade = state.showGrade && size !== base && cell.grade != null ? `<small>${esc(signed(cell.grade))}</small>` : '';
        const value = size === base ? `<strong>${esc(num(cell.value))}</strong>` : esc(num(cell.value));
        return `<td class="plmMeasureNum">${value}${grade}</td>`;
      }).join('');
      const description = isEn() ? (pom.descriptionEn || pom.description) : (pom.description || pom.descriptionEn);
      return `<tr><th scope="row">${esc(pomLabel(pom, dup.has(pom.code)))}</th>
        <td class="plmMeasureName">${esc(pom.name)}${description ? `<small>${esc(description)}</small>` : ''}</td>
        <td class="plmMeasureNum">${esc(num(pom.tolerance.minus))}</td><td class="plmMeasureNum">${esc(num(pom.tolerance.plus))}</td>${cells}</tr>`;
    }).join('');
    return `<section class="plmCardSection plmMeasureSection">
      <div class="plmMeasureBar"><label><input type="checkbox" data-measure-grade${state.showGrade ? ' checked' : ''}> ${esc(L('Grade adımlarını göster', 'Show grade steps'))}</label>
        ${table.hasPassiveSizes ? `<span>${esc(L('Pasif bedenler gizli.', 'Passive sizes are hidden.'))}</span>` : ''}
        ${table.warnings.includes('baseSizeUnknown') ? tag('wait', L('Baz beden PLM\'de belirsiz', 'Base size unclear in PLM')) : ''}</div>
      <div class="cpaScroll plmMeasureScroll"><table class="cpaTable plmMeasureGrid"><thead><tr>
        <th scope="col">POM</th><th scope="col">${esc(L('Ölçü noktası', 'Point of measure'))}</th>
        <th scope="col" class="plmMeasureNum">${esc(L('Tol −', 'Tol −'))}</th><th scope="col" class="plmMeasureNum">${esc(L('Tol +', 'Tol +'))}</th>${head}
      </tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }

  /* ---------------- Görünüm: fark tablosu (kopya ve kalıp ortak) ---------------- */
  function thresholdBar(state, extra) {
    return `<div class="plmMeasureBar">
      <label>${esc(L('Fark eşiği', 'Difference threshold'))} <input type="number" min="0" step="0.5" value="${esc(state.threshold)}" data-measure-threshold> ${esc(state.data.table?.unit || 'cm')}</label>
      <label><input type="checkbox" data-measure-only-changed${state.onlyChanged ? ' checked' : ''}> ${esc(L('Yalnız eşik üstü satırlar', 'Only rows over the threshold'))}</label>${extra || ''}</div>`;
  }
  function diffSummary(diff, labels) {
    const s = diff.summary, out = [];
    if (diff.baseSize.changed) out.push(tag('wait', L(`Baz beden değişti: ${diff.baseSize.reference} → ${diff.baseSize.target}`, `Base size changed: ${diff.baseSize.reference} → ${diff.baseSize.target}`)));
    out.push(tag('off', count(s.matched, 'eşleşen POM', 'matched POM', 'matched POMs')));
    if (s.added) out.push(tag('ok', L(`${s.added} yalnız ${labels.target}`, `${s.added} only in ${labels.target}`)));
    if (s.removed) out.push(tag('off', L(`${s.removed} yalnız ${labels.reference}`, `${s.removed} only in ${labels.reference}`)));
    if (s.ambiguousRows) out.push(tag('wait', count(s.ambiguousRows, 'satırda eşleme belirsiz', 'row matched ambiguously', 'rows matched ambiguously'), L('Aynı POM kodu iki tarafta farklı sayıda; sırayla eşlendi, kontrol edin.', 'The same POM code occurs a different number of times on each side; matched by order, please check.')));
    out.push(tag(s.overThresholdCells ? 'wait' : 'ok', count(s.overThresholdCells, 'hücre eşik üstü', 'cell over threshold', 'cells over threshold')));
    out.push(tag(s.overToleranceCells ? 'bad' : 'ok', count(s.overToleranceCells, 'hücre tolerans dışı', 'cell out of tolerance', 'cells out of tolerance')));
    if (diff.sizes.added.length) out.push(tag('ok', L(`Yeni beden: ${diff.sizes.added.join(', ')}`, `New sizes: ${diff.sizes.added.join(', ')}`)));
    if (diff.sizes.removed.length) out.push(tag('off', L(`Çıkan beden: ${diff.sizes.removed.join(', ')}`, `Removed sizes: ${diff.sizes.removed.join(', ')}`)));
    return `<div class="plmMeasureBar">${out.join('')}</div>`;
  }
  function deltaCell(cell, labels) {
    if (!cell || cell.status === 'empty') return '<td class="plmMeasureNum">—</td>';
    if (cell.status === 'missingReference') return `<td class="plmMeasureNum" title="${esc(L(`Yalnız ${labels.target}: ${num(cell.target)}`, `Only ${labels.target}: ${num(cell.target)}`))}">—</td>`;
    if (cell.status === 'missingTarget') return `<td class="plmMeasureNum" title="${esc(L(`Yalnız ${labels.reference}: ${num(cell.reference)}`, `Only ${labels.reference}: ${num(cell.reference)}`))}">—</td>`;
    const title = `${labels.reference} ${num(cell.reference)} → ${labels.target} ${num(cell.target)}`;
    const label = cell.delta === 0 ? '0' : signed(cell.delta);
    if (cell.overTolerance) return `<td class="plmMeasureNum">${tag('bad', label, `${title} · ${L('tolerans dışı', 'out of tolerance')}`)}</td>`;
    if (cell.overThreshold) return `<td class="plmMeasureNum">${tag('wait', label, title)}</td>`;
    return `<td class="plmMeasureNum" title="${esc(title)}">${esc(label)}</td>`;
  }
  function renderDiffTable(state, diff, labels) {
    const sizes = diff.sizes.order;
    const rows = diff.rows.filter(row => !state.onlyChanged || row.status !== 'matched' || row.ambiguous || row.overThresholdCount > 0 || row.overToleranceCount > 0);
    const head = sizes.map(size => {
      const mark = diff.sizes.added.includes(size) ? ` ${tag('ok', L('yeni', 'new'))}` : diff.sizes.removed.includes(size) ? ` ${tag('off', L('çıktı', 'removed'))}` : '';
      return `<th scope="col" class="plmMeasureNum">${esc(size)}${size === diff.baseSize.target ? ` ${tag('ok', L('Baz', 'Base'))}` : ''}${mark}</th>`;
    }).join('');
    const repeated = duplicatedCodes(diff.rows);
    const body = rows.map(row => {
      const pom = row.target || row.reference;
      const tags = [
        row.critical ? tag('bad', L('Kritik', 'Critical')) : '',
        row.status === 'added' ? tag('ok', L(`Yalnız ${labels.target}`, `Only ${labels.target}`)) : '',
        row.status === 'removed' ? tag('off', L(`Yalnız ${labels.reference}`, `Only ${labels.reference}`)) : '',
        row.ambiguous ? tag('wait', L('Eşleme belirsiz', 'Ambiguous match')) : '',
      ].join(' ');
      const code = pomLabel(row, repeated.has(row.code));
      return `<tr><th scope="row">${esc(code)}</th><td class="plmMeasureName">${esc(pom && pom.name)}${tags ? `<small>${tags}</small>` : ''}</td>
        <td class="plmMeasureNum">${esc(tolText(row.tolerance))}</td>${sizes.map(size => deltaCell(row.cells[size], labels)).join('')}</tr>`;
    }).join('');
    if (!body) return `<p class="cpaEmpty">${esc(L('Eşiği aşan satır yok.', 'No rows exceed the threshold.'))}</p>`;
    return `<div class="cpaScroll plmMeasureScroll"><table class="cpaTable plmMeasureGrid"><thead><tr>
      <th scope="col">POM</th><th scope="col">${esc(L('Ölçü noktası', 'Point of measure'))}</th><th scope="col" class="plmMeasureNum">${esc(L(`Tolerans (${labels.reference})`, `Tolerance (${labels.reference})`))}</th>${head}
    </tr></thead><tbody>${body}</tbody></table></div>`;
  }

  function renderCopy(state) {
    const copy = state.copy;
    const source = state.data.copiedFrom;
    const intro = `<p class="plmMeasureNote">${esc(L(`Bu model PLM'de ${styleLabel(source) || 'başka bir modelden'} kopyalandı. Fark = bu model − kaynak.`, `In PLM this style was copied from ${styleLabel(source) || 'another style'}. Difference = this style − source.`))}</p>`;
    if (copy.status === 'loading') return `${intro}<p class="cpaEmpty" role="status">${esc(L('Kaynak modelin ölçüsü PLM\'den okunuyor…', 'Reading the source style measurements from PLM…'))}</p>`;
    if (copy.status === 'error') return `${intro}<p class="cpaEmpty">${esc(copy.error)}</p>`;
    if (copy.status !== 'ready') return intro;
    const warning = warningText(state.data.table) || warningText(copy.table);
    if (warning) return `${intro}<p class="cpaEmpty">${esc(warning)}</p>`;
    const labels = { reference: L('kaynak', 'source'), target: L('bu model', 'this style') };
    const diff = diffApi().diffMeasurementTables(copy.table, state.data.table, { threshold: state.threshold });
    return `<section class="plmCardSection plmMeasureSection">${intro}${thresholdBar(state)}${diffSummary(diff, labels)}${renderDiffTable(state, diff, labels)}</section>`;
  }

  function renderPattern(state) {
    const pattern = state.pattern;
    if (pattern.status === 'loading') return `<p class="cpaEmpty" role="status">${esc(L('Blok kalıp PLM\'den okunuyor…', 'Reading the block pattern from PLM…'))}</p>`;
    if (pattern.status === 'error') return `<p class="cpaEmpty">${esc(pattern.error)}</p>`;
    if (pattern.status !== 'ready') return '';
    const labels = { reference: L('kalıp', 'pattern'), target: L('bu model', 'this style') };
    const name = state.data.pattern.name || pattern.header?.patternId || '';
    let deviation = `<p class="cpaEmpty">${esc(warningText(state.data.table) || warningText(pattern.table))}</p>`;
    if (!warningText(state.data.table) && !warningText(pattern.table)) {
      const diff = diffApi().diffMeasurementTables(pattern.table, state.data.table, { threshold: state.threshold, criticalFirst: true });
      deviation = `${diffSummary(diff, labels)}${renderDiffTable(state, diff, labels)}`;
    }
    return `<section class="plmCardSection plmMeasureSection"><h3>${esc(L(`Model ↔ blok kalıp (${name})`, `Style ↔ block pattern (${name})`))}</h3>
        ${thresholdBar(state)}${deviation}</section>
      <section class="plmCardSection plmMeasureSection"><h3>${esc(L('Aynı bloğu kullanan modeller', 'Styles using the same block'))}</h3>${renderWhereUsed(state)}</section>
      ${renderCompare(state)}`;
  }

  function renderWhereUsed(state) {
    const wu = state.pattern.whereUsed;
    if (wu.status === 'loading' && !wu.items.length) return `<p class="cpaEmpty" role="status">${esc(L('Liste PLM\'den okunuyor…', 'Reading the list from PLM…'))}</p>`;
    if (wu.status === 'error' && !wu.items.length) return `<p class="cpaEmpty">${esc(wu.error)}</p>`;
    const own = String(state.data.style && state.data.style.styleId || '');
    const others = wu.items.filter(item => item.styleId !== own);
    if (!others.length) return `<p class="cpaEmpty">${esc(L('Bu bloğu kullanan başka model bulunamadı.', 'No other style uses this block.'))}</p>`;
    const rows = others.map(item => {
      const key = item.styleId ? `s:${item.styleId}` : `p:${item.plmCode}`;
      const checked = state.pattern.selected.has(key);
      const disabled = !checked && state.pattern.selected.size >= COMPARE_PICK_MAX;
      return `<tr><td><input type="checkbox" data-wu-pick="${esc(key)}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''} aria-label="${esc(L('Karşılaştırmaya ekle', 'Add to comparison'))}"></td>
        <td>${esc(item.plmCode || '—')}</td><td class="plmMeasureName">${esc(item.styleName)}</td><td>${esc(item.season)}</td><td>${esc(item.workflowStatus)}</td></tr>`;
    }).join('');
    const total = wu.total != null ? L(`${num(wu.total)} kayıt`, `${num(wu.total)} records`) : '';
    return `<div class="cpaScroll plmMeasureScroll"><table class="cpaTable plmMeasureGrid"><thead><tr><th scope="col"></th><th scope="col">PLM</th>
        <th scope="col">${esc(L('Model', 'Style'))}</th><th scope="col">${esc(L('Sezon', 'Season'))}</th><th scope="col">${esc(L('Durum', 'Status'))}</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="plmMeasureBar">${total ? `<span>${esc(total)}</span>` : ''}
        ${wu.hasMore ? `<button type="button" class="cpaBtn ghost" data-wu-more${wu.status === 'loading' ? ' disabled' : ''}>${esc(L('Daha fazla yükle', 'Load more'))}</button>` : ''}
        <button type="button" class="cpaBtn" data-compare-run${state.pattern.selected.size && state.pattern.compare.status !== 'loading' ? '' : ' disabled'}>${esc(L(`Seçilenleri karşılaştır (${state.pattern.selected.size}/${COMPARE_PICK_MAX})`, `Compare selected (${state.pattern.selected.size}/${COMPARE_PICK_MAX})`))}</button>
        ${wu.status === 'error' ? `<span>${esc(wu.error)}</span>` : ''}</div>`;
  }

  function renderCompare(state) {
    const compare = state.pattern.compare;
    if (compare.status === 'idle') return '';
    const heading = `<h3>${esc(L('Yan yana karşılaştırma', 'Side-by-side comparison'))}</h3>`;
    if (compare.status === 'loading') return `<section class="plmCardSection plmMeasureSection">${heading}<p class="cpaEmpty" role="status">${esc(L('Seçilen modellerin ölçüsü sırayla okunuyor…', 'Reading the selected styles one by one…'))}</p></section>`;
    if (compare.status === 'error') return `<section class="plmCardSection plmMeasureSection">${heading}<p class="cpaEmpty">${esc(compare.error)}</p></section>`;
    const columns = [
      { label: L('Kalıp', 'Pattern'), table: state.pattern.table },
      { label: L('Bu model', 'This style'), table: state.data.table },
      ...compare.results.filter(result => result.table).map(result => ({ label: result.label, table: result.table })),
    ].filter(column => column.table && column.table.poms.length);
    const failed = compare.results.filter(result => !result.table);
    if (columns.length < 2) return `<section class="plmCardSection plmMeasureSection">${heading}<p class="cpaEmpty">${esc(L('Karşılaştırılacak en az iki ölçü tablosu yok.', 'At least two measurement tables are needed to compare.'))}</p></section>`;
    const sizes = [];
    for (const column of columns) for (const size of column.table.sizeCodes) if (!sizes.includes(size)) sizes.push(size);
    const view = diffApi().alignMany(columns.map(column => column.table), { threshold: state.threshold, criticalFirst: true, size: compare.size || undefined });
    const sizeSelect = `<label>${esc(L('Beden', 'Size'))} <select data-compare-size>${sizes.map(size => `<option value="${esc(size)}"${size === view.size ? ' selected' : ''}>${esc(size)}</option>`).join('')}</select></label>`;
    const head = view.columns.map((column, index) => `<th scope="col" class="plmMeasureNum">${esc(columns[index].label)}${column.reference ? ` ${tag('ok', L('referans', 'reference'))}` : ''}${!column.hasSize ? ` ${tag('off', L('beden yok', 'no size'))}` : ''}</th>`).join('');
    const repeated = duplicatedCodes(view.rows);
    const body = view.rows.map(row => {
      const cells = row.values.map((value, index) => {
        if (!row.present[index] || value == null) return '<td class="plmMeasureNum">—</td>';
        if (index === view.referenceIndex || row.deltas[index] == null) return `<td class="plmMeasureNum">${esc(num(value))}</td>`;
        const delta = row.deltas[index] === 0 ? '0' : signed(row.deltas[index]);
        const tone = row.overTolerance[index] ? 'bad' : row.overThreshold[index] ? 'wait' : '';
        return `<td class="plmMeasureNum">${esc(num(value))} <small>${tone ? tag(tone, delta) : esc(delta)}</small></td>`;
      }).join('');
      const tags = [row.critical ? tag('bad', L('Kritik', 'Critical')) : '', row.ambiguous ? tag('wait', L('Eşleme belirsiz', 'Ambiguous match')) : ''].join(' ');
      return `<tr><th scope="row">${esc(pomLabel(row, repeated.has(row.code)))}</th><td class="plmMeasureName">${esc(row.name)}${tags.trim() ? `<small>${tags}</small>` : ''}</td>${cells}</tr>`;
    }).join('');
    return `<section class="plmCardSection plmMeasureSection">${heading}
      <div class="plmMeasureBar">${sizeSelect}<span>${esc(L(`Küçük sayı: ${columns[view.referenceIndex].label} sütununa göre fark.`, `Small figure: difference from the ${columns[view.referenceIndex].label} column.`))}</span></div>
      ${failed.length ? `<p class="cpaEmpty">${esc(L('Okunamayan modeller: ', 'Styles that could not be read: '))}${esc(failed.map(result => `${result.label} (${result.error})`).join(', '))}</p>` : ''}
      <div class="cpaScroll plmMeasureScroll"><table class="cpaTable plmMeasureGrid"><thead><tr><th scope="col">POM</th><th scope="col">${esc(L('Ölçü noktası', 'Point of measure'))}</th>${head}</tr></thead><tbody>${body}</tbody></table></div></section>`;
  }

  function render(state, handle) {
    if (handle.closed || !state.data) return;
    const panel = state.tab === 'copy' ? renderCopy(state) : state.tab === 'pattern' ? renderPattern(state) : renderMeasurementTable(state);
    const focused = document.activeElement && handle.body.contains(document.activeElement) ? document.activeElement.getAttribute('data-measure-threshold') != null : false;
    handle.body.innerHTML = `${renderHeader(state)}${renderTabs(state)}${panel}`;
    if (focused) handle.body.querySelector('[data-measure-threshold]')?.focus();
  }

  /* ---------------- Excel ---------------- */
  async function exportExcel(state) {
    const table = state.data && state.data.table;
    if (warningText(table)) { global.showToast?.(warningText(table), { icon: false }); return; }
    if (!global.XLSX && global.BLPerf?.ensureLibrary) await global.BLPerf.ensureLibrary('xlsx');
    const X = global.XLSX;
    if (!X) throw new Error(L('Excel kütüphanesi yüklenemedi.', 'Excel library could not be loaded.'));
    const header = state.data.header || {};
    const info = [
      [L('PLM Ölçü Tablosu', 'PLM Measurements'), styleLabel(state.data.style)],
      [L('Beden aralığı', 'Size range'), header.sizeRange?.name || ''],
      [L('Baz beden', 'Base size'), table.baseSizeCode],
      ['Fit', header.fit3d || ''],
      [L('Blok kalıp', 'Block pattern'), header.blockFit?.name || ''],
      [L('Revizyon', 'Revision'), header.latestRevisionNumber ?? ''],
      [L('Teknik toplantı notu', 'Technical meeting note'), header.technicalMeetingNotes || ''],
      [L('Birim', 'Unit'), table.unit ? `${table.unit} (${L('varsayım', 'assumed')})` : ''],
      [],
    ];
    const columns = ['POM', L('Ölçü noktası', 'Point of measure'), L('Açıklama', 'Description'), L('Tol −', 'Tol −'), L('Tol +', 'Tol +'), ...table.sizeCodes.map(size => size === table.baseSizeCode ? `${size} (${L('baz', 'base')})` : size)];
    const dup = duplicatedCodes(table.poms);
    const rows = table.poms.map(pom => [pomLabel(pom, dup.has(pom.code)), pom.name, isEn() ? (pom.descriptionEn || pom.description) : (pom.description || pom.descriptionEn),
      pom.tolerance.minus ?? '', pom.tolerance.plus ?? '', ...table.sizeCodes.map(size => pom.values[size]?.value ?? '')]);
    const book = X.utils.book_new();
    X.utils.book_append_sheet(book, X.utils.aoa_to_sheet([...info, columns, ...rows]), L('Ölçü', 'Measurements'));
    if (state.showGrade) {
      const grades = table.poms.map(pom => [pomLabel(pom, dup.has(pom.code)), pom.name, pom.gradeRule?.name || '', ...table.sizeCodes.map(size => pom.values[size]?.grade ?? '')]);
      X.utils.book_append_sheet(book, X.utils.aoa_to_sheet([['POM', L('Ölçü noktası', 'Point of measure'), 'Grade rule', ...columns.slice(5)], ...grades]), 'Grade');
    }
    const code = text(state.data.style?.plmCode).replace(/[^0-9A-Za-z_-]/g, '') || 'PLM';
    X.writeFile(book, `PLM_${L('Olcu', 'Measurements')}_${code}.xlsx`, { compression: true });
  }

  /* ---------------- Yükleme ---------------- */
  function openForPlm(plmCode, title) {
    const code = text(plmCode);
    if (!code) { global.showToast?.(L('Bu satırda PLM kodu yok.', 'This row has no PLM code.'), { icon: false }); return null; }
    if (!diffApi()) throw new Error(L('PLM ölçü fark modülü yüklenemedi.', 'The PLM measurement difference module is not loaded.'));
    const handle = openModal(title ? `${L('PLM Ölçü Tablosu', 'PLM Measurements')} · ${title}` : L('PLM Ölçü Tablosu', 'PLM Measurements'));
    const state = {
      plmCode: code, data: null, tab: 'table', showGrade: false, onlyChanged: false, threshold: DEFAULT_THRESHOLD,
      generation: 0, fresh: false,
      copy: { status: 'idle' },
      pattern: null,
    };
    const resetPattern = () => ({ status: 'idle', table: null, header: null, error: '', selected: new Set(), whereUsed: { status: 'idle', items: [], total: null, hasMore: false, page: 0, error: '' }, compare: { status: 'idle', results: [], size: '', error: '' } });
    state.pattern = resetPattern();
    handle.footer.innerHTML = `<button type="button" class="cpaBtn ghost" data-measure-refresh>${esc(L('PLM\'den yenile', 'Refresh from PLM'))}</button>
      <button type="button" class="cpaBtn ghost" data-measure-excel>${esc(L('Excel\'e aktar', 'Export to Excel'))}</button>
      <button type="button" class="cpaBtn" data-measure-done>${esc(L('Kapat', 'Close'))}</button>`;
    const refresh = handle.footer.querySelector('[data-measure-refresh]');
    const excel = handle.footer.querySelector('[data-measure-excel]');
    handle.footer.querySelector('[data-measure-done]').onclick = () => handle.close();
    const busy = message => { handle.body.innerHTML = `<p class="cpaEmpty" role="status">${esc(message)}</p>`; };
    const live = generation => !handle.closed && generation === state.generation;
    const takeFresh = () => state.fresh; // "PLM'den yenile" sonrası alt bölümler de önbelleği atlar

    async function load(fresh) {
      const generation = ++state.generation;
      refresh.disabled = true; excel.disabled = true;
      busy(L('PLM\'den okunuyor…', 'Reading from PLM…'));
      try {
        if (!await ensurePlmReady()) throw Object.assign(new Error('PLM'), { code: 'PLM_NOT_READY' });
        const payload = await requestJson('/api/plm/measurement/style', { plmCode: code, fresh: Boolean(fresh), language: isEn() ? 'en' : 'tr' });
        if (!live(generation)) return;
        state.data = payload;
        state.fresh = Boolean(fresh);
        state.copy = { status: 'idle' };
        state.pattern = resetPattern();
        if ((state.tab === 'copy' && !payload.copiedFrom) || (state.tab === 'pattern' && !payload.pattern)) state.tab = 'table';
        handle.subtitle.textContent = styleLabel(payload.style);
        excel.disabled = Boolean(warningText(payload.table));
        render(state, handle);
        if (state.tab === 'copy') void loadCopy(generation);
        if (state.tab === 'pattern') void loadPattern(generation);
      } catch (error) {
        if (live(generation)) busy(errorText(error));
      } finally {
        if (live(generation)) refresh.disabled = false;
      }
    }
    async function loadCopy(generation) {
      const source = state.data.copiedFrom;
      state.copy = { status: 'loading' };
      render(state, handle);
      try {
        // Fark için yalnız kaynağın ölçü detayı gerekir (tek PLM okuması).
        const payload = await requestJson('/api/plm/measurement/styles', { items: [{ styleId: source.styleId || undefined, plmCode: source.plmCode || undefined }], fresh: takeFresh(), language: isEn() ? 'en' : 'tr' });
        if (!live(generation)) return;
        const result = (payload.results || [])[0];
        if (!result || !result.table) throw (result && result.error) || Object.assign(new Error(''), { code: 'PLM_SECTION_FAILED' });
        state.copy = { status: 'ready', table: result.table };
      } catch (error) {
        if (!live(generation)) return;
        state.copy = { status: 'error', error: errorText(error) };
      }
      render(state, handle);
    }
    async function loadWhereUsed(generation, page) {
      const wu = state.pattern.whereUsed;
      wu.status = 'loading';
      render(state, handle);
      try {
        const payload = await requestJson('/api/plm/measurement/pattern/where-used', { patternId: state.data.pattern.patternId, pageNumber: page, fresh: page === 1 && takeFresh(), language: isEn() ? 'en' : 'tr' });
        if (!live(generation)) return;
        const seen = new Set(wu.items.map(item => item.styleId || `p:${item.plmCode}`));
        for (const item of payload.items || []) if (!seen.has(item.styleId || `p:${item.plmCode}`)) wu.items.push(item);
        Object.assign(wu, { status: 'ready', total: payload.total, hasMore: Boolean(payload.hasMore), page, error: '' });
      } catch (error) {
        if (!live(generation)) return;
        Object.assign(wu, { status: 'error', error: errorText(error) });
      }
      render(state, handle);
    }
    async function loadPattern(generation) {
      state.pattern.status = 'loading';
      render(state, handle);
      try {
        const payload = await requestJson('/api/plm/measurement/pattern', { patternId: state.data.pattern.patternId, fresh: takeFresh(), language: isEn() ? 'en' : 'tr' });
        if (!live(generation)) return;
        Object.assign(state.pattern, { status: 'ready', table: payload.table, header: payload.pattern });
      } catch (error) {
        if (!live(generation)) return;
        Object.assign(state.pattern, { status: 'error', error: errorText(error) });
        render(state, handle);
        return;
      }
      await loadWhereUsed(generation, 1);
    }
    async function runCompare(generation) {
      const picked = state.pattern.whereUsed.items.filter(item => state.pattern.selected.has(item.styleId ? `s:${item.styleId}` : `p:${item.plmCode}`));
      if (!picked.length) return;
      state.pattern.compare = { status: 'loading', results: [], size: state.pattern.compare.size, error: '' };
      render(state, handle);
      try {
        const payload = await requestJson('/api/plm/measurement/styles', { items: picked.map(item => ({ styleId: item.styleId || undefined, plmCode: item.plmCode || undefined })), fresh: takeFresh(), language: isEn() ? 'en' : 'tr' });
        if (!live(generation)) return;
        const results = (payload.results || []).map(result => {
          const item = picked.find(entry => (result.styleId && entry.styleId === result.styleId) || (result.plmCode && entry.plmCode === result.plmCode)) || {};
          const label = item.plmCode || result.plmCode || result.styleId;
          return { label, table: result.table, error: result.error ? errorText(result.error) : '' };
        });
        state.pattern.compare = { status: 'ready', results, size: state.pattern.compare.size, error: '' };
      } catch (error) {
        if (!live(generation)) return;
        state.pattern.compare = { status: 'error', results: [], size: '', error: errorText(error) };
      }
      render(state, handle);
    }

    handle.body.addEventListener('click', event => {
      const tab = event.target.closest('[data-measure-tab]');
      if (tab) {
        state.tab = tab.getAttribute('data-measure-tab');
        render(state, handle);
        if (state.tab === 'copy' && state.copy.status === 'idle') void loadCopy(state.generation);
        if (state.tab === 'pattern' && state.pattern.status === 'idle') void loadPattern(state.generation);
        return;
      }
      if (event.target.closest('[data-wu-more]')) { void loadWhereUsed(state.generation, state.pattern.whereUsed.page + 1); return; }
      if (event.target.closest('[data-compare-run]')) { void runCompare(state.generation); }
    });
    handle.body.addEventListener('change', event => {
      const target = event.target;
      if (target.matches('[data-measure-grade]')) { state.showGrade = target.checked; render(state, handle); return; }
      if (target.matches('[data-measure-only-changed]')) { state.onlyChanged = target.checked; render(state, handle); return; }
      if (target.matches('[data-compare-size]')) { state.pattern.compare.size = target.value; render(state, handle); return; }
      if (target.matches('[data-measure-threshold]')) {
        const value = Number(String(target.value).replace(',', '.'));
        state.threshold = Number.isFinite(value) && value >= 0 ? value : DEFAULT_THRESHOLD;
        render(state, handle);
        return;
      }
      const pick = target.closest('[data-wu-pick]');
      if (pick) {
        const key = pick.getAttribute('data-wu-pick');
        if (pick.checked && state.pattern.selected.size < COMPARE_PICK_MAX) state.pattern.selected.add(key);
        else state.pattern.selected.delete(key);
        render(state, handle);
      }
    });
    refresh.onclick = () => load(true);
    excel.onclick = async () => {
      excel.disabled = true;
      try { await exportExcel(state); } catch (error) { global.showToast?.(L('Excel oluşturulamadı: ', 'Excel could not be created: ') + String(error && error.message || error), { icon: false }); }
      finally { if (!handle.closed) excel.disabled = Boolean(warningText(state.data && state.data.table)); }
    };
    void load(false);
    return handle;
  }

  function openForRow(row, moduleId) {
    const plmBom = global.BLPlmBom;
    const plmCode = plmBom && plmBom.plmIdOfRow ? plmBom.plmIdOfRow(row, moduleId || 'collection') : text(row && (row.plmId || row['PLM ID']));
    const title = text(row && (row['Model Name'] || row.modelName || row.model || row.modelKod));
    return openForPlm(plmCode, title);
  }

  const api = { openForRow, openForPlm, errorText };
  global.BLPlmMeasurement = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
