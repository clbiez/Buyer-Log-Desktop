/* Buyer Log — Sipariş checklist'leri arayüzü (2026-12-16).
 *
 * Saf motor public/order-checklists.js'tedir (BLOrderChecklists); burada yalnız:
 *  - CP "Checklist" sütunu: koşula uyan her checklist tek hücrede etiket olur
 *    (açık: turuncu, sürüyor: mavi "ad · 2/3", tamam: yeşil "✓ ad"); uymayan
 *    siparişte hücre boştur.
 *  - Etikete tıklayınca aşama menüsü: aşamalar sıralıdır, bir aşamaya tıklamak
 *    ondan öncekileri de tamamlar; tamamlanmış bir aşamaya tıklamak onu ve
 *    sonrakileri geri alır.
 *  - "Checklist'ler" penceresi: LCW AI ile doğal dilden kurma (öneri doğrulanır,
 *    önizlenir, kullanıcı kaydeder), elle kurma, düzenleme, kapatma, silme.
 *
 * Tanımlar ve ilerleme kişiseldir (BLStorage, hesapla eşitlenir). Uygulamaya
 * yük bindirmemek için: checklist yoksa hiçbir hesap yapılmaz; hücre yalnız
 * çizilen satır için değerlendirilir; türetilmiş alan (Aşama, Yüklemeye kalan
 * gün…) yalnız formül onu kullanıyorsa ve öncelik geçişinin aynı analizinden
 * okunur (BLCpAssistant.ruleFactsFor). Sayaç/önizleme tam taraması yalnız
 * pencere açıkken, parçalara bölünerek yapılır.
 *
 * app-main.js köprüsü: window.BLCpChecklistHost { columnKey, rows(), showColumn(),
 * rerender(), viewDependsOnChecklists() }. */
(function () {
  'use strict';
  const C = window.BLOrderChecklists;
  if (!C) return;

  const isEn = () => (typeof appLang !== 'undefined' ? appLang : document.documentElement.lang) === 'en';
  const L = (tr, en) => (isEn() ? en : tr);
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const toast = message => { if (typeof showToast === 'function') showToast(message); };
  const Rules = () => window.BLCpRulesEngine || null;
  const host = () => window.BLCpChecklistHost || {};
  const fmtInt = value => Number(value || 0).toLocaleString(isEn() ? 'en-GB' : 'tr-TR');
  const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));
  /* Tam tarama (önizleme, sayaç) zaman dilimlidir: parça boyu ~8 ms'lik işe göre ayarlanır,
     her parçadan sonra tarayıcıya dönülür (>50 ms bloklayan görev üretmez). */
  async function sliced(rows, run, stale) {
    let size = 64;
    for (let i = 0; i < rows.length;) {
      if (stale()) return false;
      const start = performance.now();
      const end = Math.min(rows.length, i + size);
      run(i, end);
      i = end;
      const spent = performance.now() - start;
      size = Math.max(16, Math.min(4000, Math.round(size * 8 / Math.max(0.5, spent))));
      await nextTask();
    }
    return !stale();
  }

  // Gün açık girdidir (TODAY formülde kullanılabilir); saniyede bir okunur.
  let todayCache = { at: 0, value: '' };
  function todayIso() {
    const now = Date.now();
    if (now - todayCache.at > 1000) todayCache = { at: now, value: new Date(now).toLocaleDateString('en-CA') };
    return todayCache.value;
  }

  /* ------------------------------------------------------------ kayıt */
  let defs = { items: [] }, progress = { p: {} };
  let defsRev = 0, factsRev = 0, compiled = null, compiledPlain = null, memo = new WeakMap();
  function read(key) { try { return window.BLStorage ? window.BLStorage.getItem(key) : null; } catch (_) { return null; } }
  function write(key, value) {
    try { if (!window.BLStorage) return false; window.BLStorage.setItem(key, value); return true; } catch (_) { return false; }
  }
  function invalidate() { defsRev += 1; compiled = null; compiledPlain = null; memo = new WeakMap(); }
  function load() { defs = C.parseDefs(read(C.DEFS_KEY)); progress = C.parseProgress(read(C.PROGRESS_KEY)); invalidate(); }
  function hasChecklists() { return defs.items.some(item => item.enabled); }
  function compiledAll() {
    if (!compiled) {
      compiled = C.compile(defs.items, Rules());
      compiledPlain = { ...compiled, list: compiled.list.filter(entry => !entry.usesDerived), needsDerived: false };
    }
    return compiled;
  }

  /* ------------------------------------------------------ değerlendirme */
  let assistantWanted = false;
  function ensureAssistant() {
    if (window.BLCpAssistant && typeof window.BLCpAssistant.ruleFactsFor === 'function') return Promise.resolve(true);
    return Promise.resolve(window.BLPerf && window.BLPerf.ensureFeature ? window.BLPerf.ensureFeature('cpAssistant') : null)
      .then(() => Boolean(window.BLCpAssistant && typeof window.BLCpAssistant.ruleFactsFor === 'function'));
  }
  function wantAssistant() {
    if (assistantWanted) return;
    assistantWanted = true;
    ensureAssistant().then(ok => {
      if (!ok) { assistantWanted = false; return; }
      memo = new WeakMap();
      if (typeof host().rerender === 'function') host().rerender();
    }).catch(() => { assistantWanted = false; });
  }
  /* Türetilmiş alanlı checklist varken tüm satırların analizi mevcut karar worker'ında
     arka planda bir kez hazırlanır (veri revizyonu/gün başına); böylece Checklist filtresi,
     sıralaması ve sayaçları ana iş parçacığında satır satır analiz yapmaz. Yalnız sütun
     çizildiğinde (kullanıcı checklist kurmuş ve sütun açık) tetiklenir. */
  let warmKey = '', warmRows = null, warmTimer = 0, warmPromise = null;
  function warmFacts() {
    const rows = typeof host().loadedRows === 'function' ? host().loadedRows() : null;
    if (!rows || !rows.length || !compiledAll().needsDerived) return Promise.resolve(false);
    // Checklist tanımı değişince yeniden ısıtılmaz: analiz yalnız satır verisine/güne/karar bağlamına bağlıdır.
    const data = typeof window.BL_CP_DECISION_DATA_REVISION === 'function' ? window.BL_CP_DECISION_DATA_REVISION() : 0;
    const key = `${todayIso()}|${data}|${factsRev}`;
    if (warmKey === key && warmRows === rows && warmPromise) return warmPromise;
    warmKey = key; warmRows = rows;
    warmPromise = ensureAssistant().then(ok => (ok && typeof window.BLCpAssistant.warmRuleFacts === 'function'
      ? window.BLCpAssistant.warmRuleFacts(rows) : false)).catch(() => false);
    return warmPromise;
  }
  function scheduleWarm() {
    if (warmTimer) return;
    warmTimer = setTimeout(() => { warmTimer = 0; void warmFacts(); }, 1500);
  }
  /* Türetilmiş alan gerekmiyorsa satırın kendisi yeter. Gerekiyor ama karar
     modülü henüz yüklenmediyse null: o checklist'ler yüklenene kadar
     değerlendirilmez (bilinmeyen değer eşleşmez; ISBLANK yanlış pozitif vermez). */
  function factsOf(row, needsDerived, today) {
    if (!needsDerived) return { row, derived: {}, today };
    const api = window.BLCpAssistant;
    const base = api && typeof api.ruleFactsFor === 'function' ? api.ruleFactsFor(row) : null;
    if (base) return { row: base.row || row, derived: base.derived || {}, today };
    wantAssistant();
    return null;
  }
  function evaluate(row) {
    const all = compiledAll();
    if (!all.list.length) return { ids: [], final: true };
    const today = todayIso();
    const facts = factsOf(row, all.needsDerived, today);
    if (facts) return { ids: C.matchIds(all, facts), final: true };
    return { ids: C.matchIds(compiledPlain, { row, derived: {}, today }), final: false };
  }
  function signature() {
    const data = typeof window.BL_CP_DECISION_DATA_REVISION === 'function' ? window.BL_CP_DECISION_DATA_REVISION() : 0;
    return `${defsRev}|${todayIso()}|${data}|${factsRev}`;
  }
  /* fresh: hücre çizimi her seferinde yeniden değerlendirir (düzenlenen satır
     bayat kalmaz); filtre/sıralama/sayaç aynı imzadaki sonucu yeniden kullanır. */
  function idsOf(row, fresh) {
    if (!row || typeof row !== 'object' || !defs.items.length) return [];
    const sig = signature();
    const hit = memo.get(row);
    if (!fresh && hit && hit.sig === sig) return hit.ids;
    const result = evaluate(row);
    if (result.final) memo.set(row, { sig, ids: result.ids }); else memo.delete(row);
    return result.ids;
  }
  const keyOf = row => (typeof lineKeyOfRow === 'function' ? lineKeyOfRow(row) : '') || '';
  function tagsOfRow(row, fresh) {
    const ids = idsOf(row, fresh);
    return ids.length ? C.tagsFor(ids, defs, progress.p[keyOf(row)]) : [];
  }
  function plainText(row) { return C.plainText(tagsOfRow(row, false)); }
  function filterTokens(row) { return C.filterTokens(tagsOfRow(row, false)); }
  function sortValue(row) { return C.sortValue(tagsOfRow(row, false)); }

  /* --------------------------------------------------------- hücre */
  const TONE = { open: 'orange', progress: 'blue', done: 'green' };
  function tagLabel(tag) {
    if (tag.state === 'done') return `✓ ${tag.name}`;
    if (tag.state === 'progress') return `${tag.name} · ${tag.done}/${tag.total}`;
    return tag.name;
  }
  function tagTitle(tag) {
    if (tag.state === 'done') return L(`${tag.name}: tamamlandı. Geri almak için tıklayın.`, `${tag.name}: done. Click to undo.`);
    if (tag.state === 'progress') return L(`${tag.name}: ${tag.done}/${tag.total} — son: ${tag.lastStep}, sıradaki: ${tag.nextStep}`, `${tag.name}: ${tag.done}/${tag.total} — last: ${tag.lastStep}, next: ${tag.nextStep}`);
    return tag.nextStep ? L(`${tag.name}: ilk adım “${tag.nextStep}”. İşaretlemek için tıklayın.`, `${tag.name}: first step “${tag.nextStep}”. Click to tick it.`)
      : L(`${tag.name}: yapılacak. Bitince tıklayıp işaretleyin.`, `${tag.name}: to do. Click to tick it when done.`);
  }
  function tagsHtml(tags) {
    return tags.map(tag => `<button type="button" class="impChip chkTag" data-tone="${TONE[tag.state]}" data-chk-id="${esc(tag.id)}" aria-haspopup="menu" aria-expanded="false" title="${esc(tagTitle(tag))}">${esc(tagLabel(tag))}</button>`).join('');
  }
  function cellHtml(row) {
    if (compiled && compiled.needsDerived) scheduleWarm();
    const tags = tagsOfRow(row, true);
    if (!tags.length) return '<td class="chkTd"></td>';
    return `<td class="chkTd" data-no-i18n data-chk-key="${esc(keyOf(row))}" data-chk-ids="${esc(tags.map(tag => tag.id).join(','))}">${tagsHtml(tags)}</td>`;
  }
  /* İlerleme değişince tablo yeniden çizilmez: aynı satır anahtarlı hücreler
     yerinde güncellenir. Görünüm Checklist sütununa göre süzülüyor/sıralanıyorsa
     satır üyeliği değişebileceği için tablo yeniden çizilir. */
  function repaintKey(key) {
    const selector = `td.chkTd[data-chk-key="${window.CSS && CSS.escape ? CSS.escape(key) : key.replace(/["\\]/g, '\\$&')}"]`;
    document.querySelectorAll(selector).forEach(td => {
      const ids = String(td.dataset.chkIds || '').split(',').filter(Boolean);
      td.innerHTML = tagsHtml(C.tagsFor(ids, defs, progress.p[key]));
    });
    if (typeof invalidateCoreFacetCaches === 'function') invalidateCoreFacetCaches();
    const h = host();
    if (typeof h.viewDependsOnChecklists === 'function' && h.viewDependsOnChecklists() && typeof h.rerender === 'function') h.rerender();
  }
  function setDone(key, def, value) {
    const next = C.pruneProgress(C.setProgress(progress, key, def.id, value, Date.now(), C.stepCount(def)), defs);
    if (!write(C.PROGRESS_KEY, C.serializeProgress(next))) { toast(L('İşaret kaydedilemedi.', 'The tick could not be saved.')); return; }
    progress = next;
    repaintKey(key);
  }

  /* ------------------------------------------------------ aşama menüsü */
  let menu = null, trigger = null;
  function closeMenu() {
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
    if (menu) menu.remove();
    menu = null; trigger = null;
  }
  function openMenu(btn) {
    if (trigger === btn) { closeMenu(); return; }
    closeMenu();
    const td = btn.closest('td.chkTd');
    const key = td ? String(td.dataset.chkKey || '') : '';
    const def = defs.items.find(item => item.id === btn.dataset.chkId);
    if (!def) return;
    const total = C.stepCount(def);
    const entry = progress.p[key] && progress.p[key][def.id];
    const done = Math.max(0, Math.min(total, entry ? Number(entry.d) || 0 : 0));
    const steps = def.steps.length ? def.steps : [L('Yapıldı', 'Done')];
    trigger = btn; btn.setAttribute('aria-expanded', 'true');
    menu = document.createElement('div');
    menu.className = 'delTypeMenu impMenu chkMenu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', def.name);
    menu.setAttribute('data-no-i18n', '');
    menu.innerHTML = `<div class="chkMenuHead"><b>${esc(def.name)}</b>${def.note ? `<small>${esc(def.note)}</small>` : ''}</div>`
      + steps.map((step, index) => `<button type="button" class="delTypeOption impOption chkStep" role="menuitemcheckbox" aria-checked="${index < done ? 'true' : 'false'}" data-chk-step="${index}"><span class="chkStepMark" aria-hidden="true">${index < done ? '✓' : index + 1}</span><span>${esc(step)}</span></button>`).join('')
      + '<div class="impMenuSep" role="separator"></div>'
      + `<button type="button" class="delTypeOption impOption impOptionAction" data-chk-manage>${esc(L('Checklist’leri yönet…', 'Manage checklists…'))}</button>`;
    document.body.appendChild(menu);
    menu.style.width = Math.max(btn.getBoundingClientRect().width, 240) + 'px';
    menu.style.maxHeight = Math.min(360, window.innerHeight - 20) + 'px';
    if (typeof window.positionBuyerLogPopup === 'function') window.positionBuyerLogPopup(menu, btn, { gap: 4 });
    else { const rect = btn.getBoundingClientRect(); menu.style.left = rect.left + 'px'; menu.style.top = (rect.bottom + 4) + 'px'; }
    window.BLMotionPlus?.play?.('overlay', menu);
    menu.addEventListener('click', event => {
      event.stopPropagation();
      const el = event.target.closest('[data-chk-step],[data-chk-manage]');
      if (!el) return;
      closeMenu();
      if (el.hasAttribute('data-chk-manage')) { openManager(); return; }
      if (!key) { toast(L('Bu satırın sipariş kodu yok; işaret kaydedilemez.', 'This row has no order code; the tick cannot be saved.')); return; }
      const index = Number(el.dataset.chkStep);
      setDone(key, def, index < done ? index : index + 1);
    });
    requestAnimationFrame(() => (menu && (menu.querySelector('.chkStep[aria-checked="false"]') || menu.querySelector('.chkStep')))?.focus());
  }
  // Yakalama aşamasında: etikete tıklamak satır seçimini/hücre düzenlemesini tetiklemez.
  document.addEventListener('click', event => {
    const btn = event.target && event.target.closest ? event.target.closest('.chkTag') : null;
    if (btn) { event.preventDefault(); event.stopPropagation(); openMenu(btn); return; }
    if (menu && !menu.contains(event.target)) closeMenu();
  }, true);
  document.addEventListener('keydown', event => {
    if (!menu) return;
    if (event.key === 'Escape') { event.preventDefault(); const back = trigger; closeMenu(); back?.focus?.(); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const options = [...menu.querySelectorAll('.impOption')], index = options.indexOf(document.activeElement);
      options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
    }
  });
  window.addEventListener('resize', closeMenu);
  window.addEventListener('scroll', event => { if (event.target instanceof Element && event.target.closest('.chkMenu')) return; closeMenu(); }, true);
  // Karar bağlamı (hedef tipi, yol süresi kuralları…) değişince türetilmiş alanlar yeniden okunur.
  window.addEventListener('bl:cp-decision-context-changed', () => { factsRev += 1; });

  /* -------------------------------------------------------- yönetici */
  const EXAMPLES = [
    { tr: 'Üretimdeki siparişlerde yüklemeye 30 gün kala Fabric booking', en: 'Fabric booking for orders in production, 30 days before loading' },
    { tr: 'DTR siparişlerde A, B, C, D, E lisansları için Portal girişi. Aşamalar: Girildi, Kontrol edildi, Onaylandı', en: 'Portal entry for DTR orders with licenses A, B, C, D, E. Stages: Entered, Checked, Approved' },
  ];
  let modal = null;
  const session = {
    request: '', conversation: [], ai: null, busy: false, error: '', errorAction: '', controller: null,
    draft: null, rows: null, catalog: null, aiCatalog: null, fieldIds: null, preview: null, previewSeq: 0, previewTimer: 0, counts: null, countsSeq: 0,
  };
  function resetAi() {
    session.controller?.abort?.();
    Object.assign(session, { request: '', conversation: [], ai: null, busy: false, error: '', errorAction: '', controller: null });
  }

  async function loadRows() {
    if (session.rows) return session.rows;
    const h = host();
    const rows = typeof h.rows === 'function' ? await h.rows() : [];
    session.rows = Array.isArray(rows) ? rows : [];
    return session.rows;
  }
  /* Kategorik sütunların (≤25 farklı kısa değer) örnek değerleri LCW AI rehberine
     girer: "DTR" gibi bir değerin hangi sütunda olduğunu model böyle bulur. */
  function withSamples(columns, rows) {
    const buckets = new Map();
    for (const column of columns) if (!column.numeric && !column.date) buckets.set(column.id, new Set());
    const stride = Math.max(1, Math.floor(rows.length / 2000));
    for (let i = 0; i < rows.length && buckets.size; i += stride) {
      const row = rows[i] || {};
      for (const [id, set] of buckets) {
        const raw = row[id];
        if (raw == null || typeof raw === 'object') continue;
        const value = String(raw).trim();
        if (!value || value.length > 40) continue;
        set.add(value);
        if (set.size > 25) buckets.delete(id);
      }
    }
    return columns.map(column => {
      const set = buckets.get(column.id);
      return set && set.size ? { ...column, samples: [...set].sort((a, b) => a.localeCompare(b, 'tr-TR')).slice(0, 8) } : column;
    });
  }
  async function ensureCatalog() {
    if (session.catalog) return session.catalog;
    const rows = await loadRows();
    const R = Rules();
    let columnCatalog = [];
    try { columnCatalog = window.BLCpAttentionColumns?.catalog?.() || []; } catch (_) { columnCatalog = []; }
    const formulaColumns = window.BLFormulaColumns?.definitions ? window.BLFormulaColumns.definitions('cp') : [];
    const base = R.fieldCatalog(rows, { columnCatalog, formulaColumns, priorityRules: [] });
    const own = host().columnKey;
    const columns = (base.columns || []).filter(item => item.id !== own);
    session.catalog = { derived: base.derived || [], rules: [], columns };
    session.fieldIds = [...session.catalog.derived, ...columns].map(item => item.id);
    return session.catalog;
  }
  // Örnek değerler yalnız LCW AI'a sorulduğunda (bir kez) taranır.
  async function aiCatalog() {
    if (session.aiCatalog) return session.aiCatalog;
    const catalog = await ensureCatalog();
    session.aiCatalog = { ...catalog, columns: withSamples(catalog.columns, await loadRows()) };
    return session.aiCatalog;
  }
  const fieldLabel = item => String((isEn() ? item.en : item.tr) || item.label || item.id || '');

  async function aiClient() {
    if (window.BuyerLogAI && typeof window.BuyerLogAI.ask === 'function') return window.BuyerLogAI;
    try { await window.BLPerf?._loadScript?.('lcwai-assistant.js?rev=1'); } catch (_) { /* aşağıda kullanılamıyor mesajı */ }
    return window.BuyerLogAI && typeof window.BuyerLogAI.ask === 'function' ? window.BuyerLogAI : null;
  }
  function startAi(text) {
    const request = String(text || '').trim();
    if (!request) { modal?.querySelector('[data-chk-input]')?.focus(); return; }
    Object.assign(session, { request, conversation: [{ role: 'user', text: request }], ai: null, error: '', errorAction: '' });
    void askAi(request);
  }
  function continueAi(text) {
    const message = String(text || '').trim();
    if (!message) return;
    if (!session.request) { startAi(message); return; }
    session.conversation.push({ role: 'user', text: message });
    void askAi(message);
  }
  async function askAi(task) {
    const AI = await aiClient();
    if (!AI) {
      Object.assign(session, { busy: false, error: L('LCW AI şu an kullanılamıyor. “Elle kur” ile checklist’i kendiniz kurabilirsiniz.', 'LCW AI is not available right now. Use “Set up manually” to build the checklist yourself.'), errorAction: '' });
      renderComposerBody();
      return;
    }
    session.controller?.abort?.();
    const controller = new AbortController();
    Object.assign(session, { controller, busy: true, error: '', errorAction: '' });
    renderComposerBody();
    try {
      const catalog = await aiCatalog();
      const lang = isEn() ? 'en' : 'tr';
      const draft = session.draft;
      const context = {
        today: todayIso(),
        existingChecklists: defs.items.map(item => item.name).slice(0, C.LIMITS.checklists),
        previousDraft: draft ? { name: draft.name, formula: draft.formulaText, steps: draft.steps.filter(Boolean) } : undefined,
        previousQuestion: session.ai && session.ai.mode === 'clarify' ? session.ai.question : undefined,
        conversation: session.conversation.slice(-8).map(item => ({ role: item.role, text: String(item.text || '').slice(0, 600) })),
      };
      const guide = Rules().buildAiGuide({ lang, kind: 'checklist', fields: catalog, request: session.request });
      const result = await AI.ask({ source: 'checklists', task, context, guide, lang, signal: controller.signal });
      if (controller.signal.aborted || !modal) return;
      const ai = C.readAiResult(result, { catalog, Rules: Rules() });
      session.busy = false;
      if (ai.mode === 'error') {
        session.error = L('LCW AI anlaşılır bir checklist döndürmedi. İsteği biraz farklı yazmayı deneyin ya da “Elle kur”u kullanın.', 'LCW AI did not return a usable checklist. Try phrasing it differently or use “Set up manually”.');
        renderComposerBody();
        return;
      }
      session.ai = ai;
      if (ai.mode === 'clarify') session.conversation.push({ role: 'ai', text: ai.question });
      if (ai.mode === 'build') {
        openDraft({
          id: draft && draft.id, name: ai.name, note: ai.explanation, formula: ai.formula, steps: ai.steps,
          source: draft && draft.source === 'edit' ? 'edit' : 'ai', notes: [...ai.assumptions, ...ai.warnings],
        });
        return;
      }
      renderComposerBody();
    } catch (error) {
      if (!modal) return;
      if (error && error.code === 'LCWAI_CANCELLED') { session.busy = false; renderComposerBody(); return; }
      Object.assign(session, {
        busy: false,
        error: String(error && error.message || '').trim() || L('LCW AI isteği tamamlanamadı.', 'The LCW AI request failed.'),
        errorAction: error && error.action === 'login' ? 'login' : '',
      });
      renderComposerBody();
    } finally { if (session.controller === controller) session.controller = null; }
  }

  /* Taslak: AI önerisi, elle kurulum ya da var olan checklist'in düzenlenmesi.
     Formül ekranda alan ADLARIYLA durur; kaydederken kimliklere çevrilir ve
     kural motoruyla doğrulanır. Hiçbir şey kullanıcı Kaydet demeden yazılmaz. */
  async function openDraft(spec) {
    const catalog = await ensureCatalog();
    if (!modal) return;
    const R = Rules();
    session.draft = {
      id: spec.id || '', name: spec.name || '', note: spec.note || '',
      formulaText: spec.formula ? R.formulaToDisplay(spec.formula, catalog, isEn() ? 'en' : 'tr') : '',
      steps: Array.isArray(spec.steps) ? spec.steps.slice(0, C.LIMITS.steps) : [],
      source: spec.source || 'manual', notes: Array.isArray(spec.notes) ? spec.notes.slice(0, 8) : [], errors: [],
    };
    session.preview = null;
    render();
    schedulePreview(0);
    modal?.querySelector(session.draft.source === 'manual' ? '[data-chk-draft="name"]' : '[data-chk-save]')?.focus();
  }
  function clearComposer() { const input = modal && modal.querySelector('[data-chk-input]'); if (input) input.value = ''; }
  function closeDraft() {
    session.draft = null; session.preview = null; session.previewSeq += 1;
    resetAi();
    clearComposer();
    render();
  }

  function schedulePreview(delay) {
    clearTimeout(session.previewTimer);
    session.previewTimer = setTimeout(() => { void runPreview(); }, delay == null ? 400 : delay);
  }
  function draftFormula(catalog) {
    const draft = session.draft;
    let text = String(draft && draft.formulaText || '').trim();
    if (!text) return '';
    if (text.charAt(0) !== '=') text = '=' + text;
    return Rules().formulaFromDisplay(text, catalog);
  }
  async function runPreview() {
    const draft = session.draft;
    if (!draft || !modal) return;
    const seq = ++session.previewSeq;
    const R = Rules();
    const catalog = await ensureCatalog();
    const formula = draftFormula(catalog);
    if (!formula) { session.preview = null; renderPreview(); return; }
    const check = R.validateExpression(formula, { fields: session.fieldIds });
    if (!check.valid) { session.preview = { error: check.errors.join(' · ') }; renderPreview(); return; }
    const entry = C.compile([{ id: 'chk_preview', name: 'preview', formula }], R).list[0];
    if (!entry || entry.error) { session.preview = { error: entry ? entry.error : '' }; renderPreview(); return; }
    session.preview = { busy: true }; renderPreview();
    if (entry.usesDerived && !(await ensureAssistant())) {
      if (seq === session.previewSeq) { session.preview = { error: L('Hesaplanan alanlar yüklenemedi.', 'Calculated fields could not be loaded.') }; renderPreview(); }
      return;
    }
    const rows = await loadRows();
    if (entry.usesDerived) await warmFacts();
    const today = todayIso();
    const sum = { count: 0, total: 0, qty: 0, sample: [] };
    const done = await sliced(rows, (from, to) => {
      const chunk = rows.slice(from, to);
      const facts = chunk.map(row => factsOf(row, entry.usesDerived, today) || { row, derived: {}, today });
      const part = C.preview(entry, facts, chunk, R);
      sum.count += part.count; sum.total += part.total; sum.qty += part.qty;
      for (const item of part.sample) if (sum.sample.length < 4) sum.sample.push(item);
    }, () => seq !== session.previewSeq || !modal);
    if (!done) return;
    session.preview = sum;
    renderPreview();
  }

  async function saveDraft() {
    const draft = session.draft;
    if (!draft) return;
    const R = Rules();
    const catalog = await ensureCatalog();
    const existing = draft.id ? defs.items.find(item => item.id === draft.id) : null;
    if (!existing && defs.items.length >= C.LIMITS.checklists) {
      draft.errors = [{ tr: `En fazla ${C.LIMITS.checklists} checklist kurulabilir.`, en: `At most ${C.LIMITS.checklists} checklists can be set up.` }];
      renderDraft();
      return;
    }
    const now = new Date().toISOString();
    const candidate = {
      id: existing ? existing.id : C.newId(), name: draft.name, note: draft.note, formula: draftFormula(catalog),
      steps: draft.steps, enabled: existing ? existing.enabled : true, ta: existing ? existing.ta : null, createdAt: existing ? existing.createdAt : now, updatedAt: now,
    };
    const check = C.validateDraft(candidate, { fieldIds: session.fieldIds, existing: defs.items, Rules: R });
    if (!check.ok) { draft.errors = check.errors; renderDraft(); return; }
    const items = existing ? defs.items.map(item => (item.id === existing.id ? check.checklist : item)) : [...defs.items, check.checklist];
    const saved = persistDefs(items, { reveal: true });
    if (!saved) return;
    const shown = saved.shown;
    session.draft = null; session.preview = null; session.previewSeq += 1;
    resetAi();
    clearComposer();
    render();
    toast(shown
      ? L(`“${check.checklist.name}” kaydedildi. CP’de “Checklist” sütunu açıldı.`, `“${check.checklist.name}” saved. The “Checklist” column is now shown in CP.`)
      : L(`“${check.checklist.name}” kaydedildi.`, `“${check.checklist.name}” saved.`));
  }
  /* reveal: sütun gizliyse tablo yeniden çizilmeden önce açılır; böylece tek çizim yeter. */
  function persistDefs(items, options) {
    const text = C.serializeDefs({ items });
    if (!write(C.DEFS_KEY, text)) { toast(L('Checklist’ler kaydedilemedi.', 'Checklists could not be saved.')); return false; }
    defs = C.parseDefs(text);
    // Silinen checklist'in işaretleri düşer; aşaması azalanınki sınırlanır.
    const pruned = C.pruneProgress(progress, defs);
    const prunedText = C.serializeProgress(pruned);
    if (prunedText !== C.serializeProgress(progress)) write(C.PROGRESS_KEY, prunedText);
    progress = pruned;
    invalidate();
    session.counts = null;
    if (typeof invalidateCoreFacetCaches === 'function') invalidateCoreFacetCaches();
    const shown = Boolean(options && options.reveal && typeof host().showColumn === 'function' && host().showColumn());
    if (typeof host().rerender === 'function') host().rerender();
    void runCounts();
    return { shown };
  }
  function removeChecklist(id) {
    const def = defs.items.find(item => item.id === id);
    if (!def) return;
    if (!window.confirm(L(`“${def.name}” silinsin mi? Bu checklist’in tüm işaretleri de silinir.`, `Delete “${def.name}”? All of its ticks are deleted too.`))) return;
    if (session.draft && session.draft.id === id) { session.draft = null; resetAi(); }
    if (persistDefs(defs.items.filter(item => item.id !== id))) { render(); toast(L(`“${def.name}” silindi.`, `“${def.name}” deleted.`)); }
  }
  function toggleChecklist(id, enabled) {
    if (persistDefs(defs.items.map(item => (item.id === id ? { ...item, enabled, updatedAt: new Date().toISOString() } : item)))) renderList();
  }

  /* Sayaç: her checklist kaç siparişte açık / sürüyor / tamam. Yalnız pencere açıkken. */
  async function runCounts() {
    if (!modal || !defs.items.length) return;
    const seq = ++session.countsSeq;
    const rows = await loadRows();
    if (compiledAll().needsDerived) await warmFacts();
    const counts = new Map(defs.items.map(item => [item.id, { open: 0, progress: 0, done: 0 }]));
    const done = await sliced(rows, (from, to) => {
      for (let j = from; j < to; j += 1) {
        const ids = idsOf(rows[j], false);
        if (!ids.length) continue;
        for (const tag of C.tagsFor(ids, defs, progress.p[keyOf(rows[j])])) counts.get(tag.id)[tag.state] += 1;
      }
    }, () => seq !== session.countsSeq || !modal);
    if (!done) return;
    session.counts = counts;
    renderList();
  }

  /* --------------------------------------------------------- çizim */
  function composerHtml() {
    return `<div class="autoComposer chkComposer">
      <div class="autoComposerHead"><b>${esc(L('Ne takip etmek istiyorsunuz?', 'What do you want to track?'))}</b><span>${esc(L('Kendi cümlenizle yazın: hangi siparişler ve hangi adımlar. LCW AI checklist’i kurar, siz kontrol edip kaydedersiniz.', 'Describe it in your own words: which orders and which steps. LCW AI sets up the checklist; you check it and save.'))}</span></div>
      <div class="autoComposerInput"><textarea data-chk-input rows="2" maxlength="2000" placeholder="${esc(L('Örn: Üretimdeki siparişlerde yüklemeye 30 gün kala Fabric booking', 'E.g. Fabric booking for orders in production, 30 days before loading'))}"></textarea><button type="button" class="tbtn primary" data-chk-send>${esc(L('Oluştur', 'Create'))}</button></div>
      <div class="autoComposerExamples">${EXAMPLES.map((item, index) => `<button type="button" class="autoComposerChip" data-chk-example="${index}">${esc(L(item.tr, item.en))}</button>`).join('')}</div>
      <div class="autoComposerBody" data-chk-ai aria-live="polite"></div>
    </div>`;
  }
  function refineHtml(placeholder) {
    return `<div class="autoComposerRefine"><input type="text" data-chk-refine maxlength="600" placeholder="${esc(placeholder)}"><button type="button" class="tbtn" data-chk-refine-send>${esc(L('Gönder', 'Send'))}</button></div>`;
  }
  function renderComposerBody() {
    const el = modal && modal.querySelector('[data-chk-ai]');
    if (!el) return;
    if (session.busy) {
      const orb = window.BLUI && window.BLUI.orbHtml ? window.BLUI.orbHtml('thinking') : '';
      el.innerHTML = `<div class="autoComposerStatus">${orb}<span>${esc(L('LCW AI checklist’i hazırlıyor…', 'LCW AI is preparing the checklist…'))}</span><button type="button" class="tbtn" data-chk-cancel-ai>${esc(L('Vazgeç', 'Cancel'))}</button></div>`;
      return;
    }
    if (session.error) {
      el.innerHTML = `<div class="autoComposerNote isError">${esc(session.error)}${session.errorAction === 'login' ? ` <button type="button" class="tbtn" data-chk-login>${esc(L('LCW AI’a bağlan', 'Connect LCW AI'))}</button>` : ''}</div>`;
      return;
    }
    const ai = session.ai;
    if (ai && ai.mode === 'clarify') {
      el.innerHTML = `<div class="autoComposerAsk"><b>${esc(ai.question)}</b><div class="autoComposerOptions">${ai.options.map((option, index) => `<button type="button" class="autoComposerChip" data-chk-answer="${index}">${esc(option)}</button>`).join('')}</div>${refineHtml(L('Ya da kendiniz yazın…', 'Or type your answer…'))}</div>`;
      return;
    }
    if (ai && ai.mode === 'unsupported') {
      el.innerHTML = `<div class="autoComposerNote isWarn"><b>${esc(L('Bu bir checklist ile yapılamıyor.', 'This cannot be done with a checklist.'))}</b> ${esc(ai.explanation)}</div>${refineHtml(L('İsteği değiştirip yeniden yazın…', 'Rephrase the request…'))}`;
      return;
    }
    el.innerHTML = '';
  }

  function draftHtml() {
    const draft = session.draft;
    if (!draft) return '';
    const catalog = session.catalog || { derived: [], columns: [] };
    const title = draft.source === 'edit' ? L('Checklist’i düzenle', 'Edit checklist')
      : draft.source === 'ai' ? L('LCW AI önerisi — kontrol edip kaydedin', 'LCW AI suggestion — check it and save') : L('Yeni checklist', 'New checklist');
    const options = [...catalog.derived, ...catalog.columns]
      .map(item => `<option value="${esc(fieldLabel(item))}">${esc(fieldLabel(item))}</option>`).join('');
    const steps = draft.steps.map((step, index) => `<div class="chkStepRow" data-chk-step-row="${index}">
        <span class="chkStepNo" aria-hidden="true">${index + 1}</span>
        <input type="text" maxlength="${C.LIMITS.step}" data-chk-step-input="${index}" value="${esc(step)}" aria-label="${esc(L(`${index + 1}. aşama`, `Stage ${index + 1}`))}" placeholder="${esc(L('Aşama adı', 'Stage name'))}">
        <button type="button" class="pricingRuleIconBtn" data-chk-step-up="${index}" ${index === 0 ? 'disabled' : ''} title="${esc(L('Yukarı taşı', 'Move up'))}" aria-label="${esc(L('Yukarı taşı', 'Move up'))}"><svg class="ic"><use href="#i-chevron-up"/></svg></button>
        <button type="button" class="pricingRuleIconBtn" data-chk-step-del="${index}" title="${esc(L('Aşamayı sil', 'Delete stage'))}" aria-label="${esc(L('Aşamayı sil', 'Delete stage'))}"><svg class="ic"><use href="#i-trash"/></svg></button>
      </div>`).join('');
    const errors = draft.errors.length ? `<div class="autoComposerNote isError">${draft.errors.map(item => esc(L(item.tr, item.en))).join('<br>')}</div>` : '';
    const notes = draft.notes.length ? `<ul class="autoPlanNotes">${draft.notes.map(note => `<li>${esc(note)}</li>`).join('')}</ul>` : '';
    return `<div class="autoPlanCard chkDraft" data-no-i18n>
      <div class="autoPlanTitle"><b>${esc(title)}</b></div>
      <label class="chkField"><span>${esc(L('Ad', 'Name'))}</span><input type="text" maxlength="${C.LIMITS.name}" data-chk-draft="name" value="${esc(draft.name)}" placeholder="${esc(L('Örn: Fabric booking', 'E.g. Fabric booking'))}"></label>
      <label class="chkField"><span>${esc(L('Hangi siparişlerde çıksın? (açıklama)', 'Which orders get it? (description)'))}</span><input type="text" maxlength="${C.LIMITS.note}" data-chk-draft="note" value="${esc(draft.note)}" placeholder="${esc(L('Örn: Üretimdeki ve yüklemesine 30 gün ya da daha az kalan siparişler', 'E.g. Orders in production with 30 days or less to loading'))}"></label>
      <details class="chkFormula"${draft.source === 'manual' || !draft.formulaText ? ' open' : ''}>
        <summary>${esc(L('Koşul (formül) — gelişmiş', 'Condition (formula) — advanced'))}</summary>
        <textarea data-chk-draft="formulaText" rows="3" maxlength="${C.LIMITS.formula}" spellcheck="false" placeholder='=AND([${esc(L('Aşama', 'Stage'))}]="PRODUCTION", [${esc(L('Yüklemeye kalan gün', 'Days to load'))}]<=30)'>${esc(draft.formulaText)}</textarea>
        <div class="chkFormulaTools"><select data-chk-field-insert aria-label="${esc(L('Alan ekle', 'Insert field'))}"><option value="">${esc(L('+ Alan ekle…', '+ Insert field…'))}</option>${options}</select><small>${esc(L('Tablodaki tüm sütunlar ve hesaplanan alanlar kullanılabilir: AND, OR, NOT, IN, CONTAINS, TODAY…', 'Every table column and calculated field can be used: AND, OR, NOT, IN, CONTAINS, TODAY…'))}</small></div>
      </details>
      <div class="chkField"><span>${esc(L('Aşamalar (isteğe bağlı, sırayla)', 'Stages (optional, in order)'))}</span>
        <div class="chkSteps">${steps || `<small class="chkHint">${esc(L('Aşama yoksa tek adım: “Yapıldı”.', 'Without stages it is a single step: “Done”.'))}</small>`}</div>
        <div><button type="button" class="tbtn" data-chk-step-add ${draft.steps.length >= C.LIMITS.steps ? 'disabled' : ''}>＋ ${esc(L('Aşama ekle', 'Add stage'))}</button></div>
      </div>
      ${notes}
      <div class="autoPlanPreview chkPreview" data-chk-preview aria-live="polite"></div>
      ${errors}
      <div class="autoPlanActions"><button type="button" class="navActionBtn" data-chk-save>${esc(L('Kaydet', 'Save'))}</button><button type="button" class="tbtn ghost" data-chk-discard>${esc(L('Vazgeç', 'Discard'))}</button></div>
      ${refineHtml(L('LCW AI’a değişiklik söyleyin: “yalnız A lisansı”, “15 gün olsun”…', 'Tell LCW AI what to change: “only license A”, “make it 15 days”…'))}
    </div>`;
  }
  function renderDraft() {
    const slot = modal && modal.querySelector('[data-chk-draft-slot]');
    if (!slot) return;
    slot.innerHTML = draftHtml();
    renderPreview();
    if (session.draft) window.BLMotionPlus?.play?.('card', slot.querySelector('.chkDraft'));
  }
  function renderPreview() {
    const el = modal && modal.querySelector('[data-chk-preview]');
    if (!el) return;
    const preview = session.preview;
    if (!preview) { el.innerHTML = ''; return; }
    if (preview.busy) { el.innerHTML = `<span>${esc(L('Siparişler kontrol ediliyor…', 'Checking orders…'))}</span>`; return; }
    if (preview.error != null) { el.innerHTML = `<div class="autoComposerNote isWarn">${esc(L('Koşul henüz geçerli değil', 'The condition is not valid yet'))}${preview.error ? `: ${esc(preview.error)}` : '.'}</div>`; return; }
    const count = preview.count
      ? L(`Şu an ${fmtInt(preview.count)} siparişte çıkar (toplam ${fmtInt(preview.total)}; ${fmtInt(preview.qty)} adet).`, `Shows on ${fmtInt(preview.count)} orders right now (of ${fmtInt(preview.total)}; ${fmtInt(preview.qty)} pcs).`)
      : L(`Şu an hiçbir siparişte çıkmaz (toplam ${fmtInt(preview.total)}). Koşula uyan sipariş olunca kendiliğinden görünür.`, `Shows on no order right now (of ${fmtInt(preview.total)}). It appears by itself when orders match.`);
    el.innerHTML = `<b>${esc(count)}</b>${preview.sample.length ? `<small data-no-i18n>${esc(L('Örnek: ', 'E.g. '))}${esc(preview.sample.join(' · '))}</small>` : ''}`;
  }

  function listHtml() {
    const counts = session.counts;
    const R = Rules();
    const catalog = session.catalog;
    const cards = defs.items.map(item => {
      const count = counts && counts.get(item.id);
      const countText = !item.enabled ? L('Kapalı — tabloda görünmez.', 'Off — not shown in the table.')
        : count ? L(`${fmtInt(count.open)} açık · ${fmtInt(count.progress)} sürüyor · ${fmtInt(count.done)} tamam`, `${fmtInt(count.open)} open · ${fmtInt(count.progress)} in progress · ${fmtInt(count.done)} done`)
          : L('Sayılıyor…', 'Counting…');
      const condition = item.note || (catalog && R ? R.formulaToDisplay(item.formula, catalog, isEn() ? 'en' : 'tr') : item.formula);
      const steps = item.steps.length ? item.steps.join(' → ') : L('Tek adım', 'Single step');
      return `<div class="chkCard${item.enabled ? '' : ' isOff'}" data-chk-card="${esc(item.id)}">
        <div class="chkCardMain" data-no-i18n><b>${esc(item.name)}</b><span>${esc(condition)}</span><small>${esc(L('Aşamalar: ', 'Stages: '))}${esc(steps)}</small><small>${esc(countText)}</small></div>
        <label class="chkSwitch"><input type="checkbox" data-chk-enabled="${esc(item.id)}"${item.enabled ? ' checked' : ''}> ${esc(L('Açık', 'On'))}</label>
        <button type="button" class="pricingRuleIconBtn" data-chk-edit="${esc(item.id)}" title="${esc(L('Düzenle', 'Edit'))}" aria-label="${esc(L('Düzenle', 'Edit'))}"><svg class="ic"><use href="#i-pencil"/></svg></button>
        <button type="button" class="pricingRuleIconBtn" data-chk-delete="${esc(item.id)}" title="${esc(L('Sil', 'Delete'))}" aria-label="${esc(L('Sil', 'Delete'))}"><svg class="ic"><use href="#i-trash"/></svg></button>
      </div>`;
    }).join('');
    return `<div class="impSetSectionHead"><b>${esc(L(`Checklist’lerim (${defs.items.length})`, `My checklists (${defs.items.length})`))}</b><span>${esc(L('CP’de “Checklist” sütununda etiket olarak görünür. Etikete tıklayıp aşamayı işaretleyin.', 'They show as tags in the CP “Checklist” column. Click a tag to tick a stage.'))}</span></div>
      <div class="chkCards">${cards || `<div class="impSetEmpty">${esc(L('Henüz checklist yok. Yukarıya ne takip etmek istediğinizi yazın.', 'No checklists yet. Type above what you want to track.'))}</div>`}</div>`;
  }
  function renderList() {
    const slot = modal && modal.querySelector('[data-chk-list]');
    if (slot) slot.innerHTML = listHtml();
  }
  function render() {
    if (!modal) return;
    const typed = modal.querySelector('[data-chk-input]')?.value || '';
    modal.innerHTML =`<div class="modalCard chkStudio" role="dialog" aria-modal="true" aria-labelledby="chkStudioTitle">
      <div class="modelConnHead"><div><div class="modalTitle" id="chkStudioTitle">${esc(L('Checklist’ler', 'Checklists'))}</div>
        <div class="modelConnSub">${esc(L('Belirli siparişlerde yapılacak işleri takip edin. Koşula uyan siparişte checklist kendiliğinden çıkar; uymayanda hücre boş kalır. Checklist’ler size özeldir.', 'Track tasks for specific orders. A checklist appears by itself on orders that match; other cells stay empty. Checklists are personal to you.'))}</div></div>
        <button type="button" class="pricingRuleIconBtn" data-chk-close aria-label="${esc(L('Kapat', 'Close'))}"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="chkBody">
        ${composerHtml()}
        <div data-chk-draft-slot></div>
        <section class="impSetSection" data-chk-list></section>
      </div>
      <div class="modelConnFoot"><button type="button" class="tbtn" data-chk-manual>${esc(L('Elle kur', 'Set up manually'))}</button><span class="chkFootSpacer"></span><button type="button" class="tbtn" data-chk-close>${esc(L('Kapat', 'Close'))}</button></div>
    </div>`;
    const input = modal.querySelector('[data-chk-input]');
    if (input) input.value = typed || (session.draft ? '' : session.request);
    renderComposerBody();
    renderDraft();
    renderList();
  }

  function insertAtCursor(textarea, value) {
    const start = textarea.selectionStart == null ? textarea.value.length : textarea.selectionStart;
    const end = textarea.selectionEnd == null ? start : textarea.selectionEnd;
    textarea.value = textarea.value.slice(0, start) + value + textarea.value.slice(end);
    textarea.focus();
    textarea.selectionStart = textarea.selectionEnd = start + value.length;
  }
  function bindModal() {
    modal.addEventListener('click', event => {
      const target = event.target;
      const draft = session.draft;
      if (target === modal || target.closest('[data-chk-close]')) { closeManager(); return; }
      if (target.closest('[data-chk-send]')) { startAi(modal.querySelector('[data-chk-input]')?.value); return; }
      const example = target.closest('[data-chk-example]');
      if (example) { const input = modal.querySelector('[data-chk-input]'); const item = EXAMPLES[Number(example.dataset.chkExample)]; if (input && item) { input.value = L(item.tr, item.en); input.focus(); } return; }
      if (target.closest('[data-chk-cancel-ai]')) { session.controller?.abort?.(); return; }
      if (target.closest('[data-chk-login]')) { window.BuyerLogAI?.openConnectionDialog?.(); return; }
      const answer = target.closest('[data-chk-answer]');
      if (answer && session.ai && session.ai.mode === 'clarify') { continueAi(session.ai.options[Number(answer.dataset.chkAnswer)]); return; }
      const refineSend = target.closest('[data-chk-refine-send]');
      if (refineSend) { const box = refineSend.parentElement.querySelector('[data-chk-refine]'); if (box) continueAi(box.value); return; }
      if (target.closest('[data-chk-manual]')) { resetAi(); void openDraft({ source: 'manual' }); return; }
      if (target.closest('[data-chk-save]')) { void saveDraft(); return; }
      if (target.closest('[data-chk-discard]')) { closeDraft(); return; }
      if (draft && target.closest('[data-chk-step-add]')) {
        if (draft.steps.length >= C.LIMITS.steps) return;
        draft.steps.push('');
        renderDraft();
        modal.querySelector(`[data-chk-step-input="${draft.steps.length - 1}"]`)?.focus();
        return;
      }
      const up = target.closest('[data-chk-step-up]');
      if (draft && up) { const i = Number(up.dataset.chkStepUp); if (i > 0) { [draft.steps[i - 1], draft.steps[i]] = [draft.steps[i], draft.steps[i - 1]]; renderDraft(); } return; }
      const del = target.closest('[data-chk-step-del]');
      if (draft && del) { draft.steps.splice(Number(del.dataset.chkStepDel), 1); renderDraft(); return; }
      const edit = target.closest('[data-chk-edit]');
      if (edit) { const def = defs.items.find(item => item.id === edit.dataset.chkEdit); if (def) { resetAi(); void openDraft({ ...def, source: 'edit' }); } return; }
      const remove = target.closest('[data-chk-delete]');
      if (remove) { removeChecklist(remove.dataset.chkDelete); return; }
    });
    modal.addEventListener('input', event => {
      const draft = session.draft;
      const field = event.target.dataset && event.target.dataset.chkDraft;
      if (draft && field) {
        draft[field] = event.target.value;
        if (field === 'formulaText') schedulePreview();
        return;
      }
      const stepIndex = event.target.dataset && event.target.dataset.chkStepInput;
      if (draft && stepIndex != null) draft.steps[Number(stepIndex)] = event.target.value;
    });
    modal.addEventListener('change', event => {
      if (event.target.matches('[data-chk-enabled]')) { toggleChecklist(event.target.dataset.chkEnabled, event.target.checked); return; }
      if (event.target.matches('[data-chk-field-insert]') && event.target.value) {
        const textarea = modal.querySelector('[data-chk-draft="formulaText"]');
        if (textarea && session.draft) {
          insertAtCursor(textarea, `[${event.target.value}]`);
          session.draft.formulaText = textarea.value;
          schedulePreview();
        }
        event.target.value = '';
      }
    });
    modal.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); closeManager(); return; }
      if (event.key !== 'Enter' || event.shiftKey) return;
      if (event.target.matches('[data-chk-input]')) { event.preventDefault(); startAi(event.target.value); return; }
      if (event.target.matches('[data-chk-refine]')) { event.preventDefault(); continueAi(event.target.value); return; }
      if (event.target.matches('[data-chk-step-input]')) { event.preventDefault(); modal.querySelector('[data-chk-step-add]')?.click(); }
    });
  }

  function openManager() {
    closeMenu();
    if (modal) { modal.querySelector('[data-chk-input]')?.focus(); return; }
    load();
    modal = document.createElement('div');
    modal.id = 'orderChecklistsModal';
    modal.className = 'warnOverlay';
    document.body.appendChild(modal);
    bindModal();
    render();
    window.BLMotionPlus?.play?.('overlay', modal.querySelector('.chkStudio'));
    setTimeout(() => modal?.querySelector('[data-chk-input]')?.focus(), 0);
    // Pencere hemen açılır; sayaçlar arka planda, zaman dilimli hesaplanır. Alan listesi
    // yalnız açıklaması olmayan bir checklist'in koşulunu göstermek için gerekiyorsa hazırlanır.
    if (defs.items.some(item => !item.note)) void ensureCatalog().then(() => renderList()).catch(() => {});
    void runCounts();
  }
  function closeManager() {
    if (!modal) return;
    session.controller?.abort?.();
    clearTimeout(session.previewTimer);
    session.previewSeq += 1; session.countsSeq += 1;
    modal.remove();
    modal = null;
    Object.assign(session, { request: '', conversation: [], ai: null, busy: false, error: '', errorAction: '', controller: null, draft: null, rows: null, catalog: null, aiCatalog: null, fieldIds: null, preview: null, counts: null });
  }

  /* ------------------------------------------------- CP Yol görünümü
     Satırın checklist'leri T&A kuralıyla yolda taş olur (cp-road-engine.js checklistMilestones).
     Tamamlanma günü işaretin yerel günüdür; kural ve işaret kişiseldir (aynı depo). */
  const localDay = t => { const d = new Date(Number(t)); return Number.isFinite(d.getTime()) && Number(t) > 0 ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : ''; };
  function roadItems(row) {
    const tags = tagsOfRow(row, false);
    if (!tags.length) return [];
    const byId = new Map(defs.items.map(item => [item.id, item]));
    const marks = progress.p[keyOf(row)] || {};
    return tags.map(tag => ({
      id: tag.id, name: tag.name, state: tag.state, done: tag.done, total: tag.total, steps: tag.steps.slice(),
      lastStep: tag.lastStep, nextStep: tag.nextStep,
      doneAt: tag.state === 'done' && marks[tag.id] ? localDay(marks[tag.id].t) : '',
      rule: (byId.get(tag.id) || {}).ta || null,
    }));
  }
  function roadDefs() { return defs.items.map(item => ({ id: item.id, name: item.name, enabled: item.enabled, steps: item.steps.slice(), rule: item.ta || null })); }
  /* rules: { <id>: {anchor, offset} | null }; listede olmayan checklist'e dokunulmaz. */
  function setRoadRules(rules) {
    const source = rules && typeof rules === 'object' ? rules : {};
    let changed = false;
    const items = defs.items.map(item => {
      if (!Object.prototype.hasOwnProperty.call(source, item.id)) return item;
      const ta = C.normalizeChecklist({ ...item, ta: source[item.id] }).ta;
      if (JSON.stringify(ta) === JSON.stringify(item.ta || null)) return item;
      changed = true;
      return { ...item, ta, updatedAt: new Date().toISOString() };
    });
    return changed ? Boolean(persistDefs(items)) : true;
  }
  /* Sıradaki adımı işaretler (+1) ya da son adımı geri alır (−1); yalnız satıra uyan checklist'te. */
  function stepRow(row, id, delta) {
    const tag = tagsOfRow(row, true).find(item => item.id === id);
    const def = defs.items.find(item => item.id === id);
    const key = keyOf(row);
    if (!tag || !def || !key) return false;
    const value = Math.max(0, Math.min(tag.total, tag.done + (delta < 0 ? -1 : 1)));
    if (value === tag.done) return true;
    setDone(key, def, value);
    return (progress.p[key] && progress.p[key][id] ? progress.p[key][id].d : 0) === value;
  }

  load();
  window.BLOrderChecklistsUI = Object.freeze({
    cellHtml, plainText, filterTokens, sortValue, hasChecklists, openManager, closeManager,
    roadItems, roadDefs, setRoadRules, stepRow,
    reload() { load(); },
  });
})();
