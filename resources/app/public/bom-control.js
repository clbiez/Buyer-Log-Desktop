/* Buyer Log — CP BOM Kontrol penceresi.
 *
 * Soru: kumaş ve baskı/nakış dışındaki BOM kalemleri (etiket, askılık, düğme,
 * ambalaj…) hangi ürünlerde var; hangi üründe klasmanına göre farklı/eksik
 * kalem olabilir; kullanıcının yazdığı kalem kurallarına (ör. "lisans etiketi
 * yalnız lisanslı ürünlerde") uyuluyor mu? Tek ekran, üç görünüm:
 *   Kalemler — kalem × grup (varsayılan klasman) matrisi, PLM görseliyle
 *   Modeller — sapan veya kural ihlali olan ürünler ve nedenleri
 *   Kurallar — kalem kuralları, ihlal sayıları, ekle/düzenle
 * Sağdaki ayrıntı paneli seçilen kalemi, modeli veya kuralı gösterir.
 *
 * Kapsam: CP'de seçili satırlar, seçim yoksa görünen (filtrelenmiş) satırlar.
 * Veri: PLM SYNC'in sakladığı BOM (/api/plm-sync/bom/control; sunucu yalnız
 * kontrol edilen kalemleri ve doğrulanmış PLM görsel adresini verir). Pencere
 * CoreNectum'a veya LCW AI'a istek atmaz, CP satırlarını değiştirmez. Bütün
 * karar kuralları BLPlmBomControlEngine'dedir; burası çizim ve kullanıcı
 * tercihleridir (gruplama, işaretler, kurallar — hesapla senkron
 * 'lcw.cp.bomControl.' öneki, eski sürüm alanları korunarak).
 */
(function () {
  'use strict';
  if (window.BLBomControl) return;

  const PREF_KEY = 'lcw.cp.bomControl.v1';
  const VIEWS = Object.freeze(['items', 'models', 'rules']);
  const CHIP_LIMIT = 40;
  const MODEL_ROW_LIMIT = 400;
  /* Kalem matrisi ilk çizimde en çok bu kadar satır (× grup hücresi) üretir;
     "Daha fazla göster" sınırı artırır, arama daraltır. */
  const ITEM_ROW_STEP = 300;
  /* Gruplama ve kural alanları ortak alan sözlüğündendir (canonical ID + CP
     bağlaması); tablo başlığına bağlı değildir, sütun adı değişse de kural
     aynı alanı okur. Görünen ad da sözlüğün etiketidir (CP sütunu ve ortak
     başlık katmanıyla aynı: 'category' = Ürün Klasman → "Kategori"); buradaki
     tr/en yalnız sözlük yüklenemezse kullanılır. */
  const DIMENSIONS = Object.freeze([
    { id: 'category', tr: 'Kategori', en: 'Category' },
    { id: 'license', tr: 'Lisans', en: 'License' },
    { id: 'season', tr: 'Sezon', en: 'Season' },
    { id: 'productGroup', tr: 'Ürün Grubu', en: 'Product Group' },
    { id: 'productMainDefinition', tr: 'Ürün Ana Tanım', en: 'Product Main Definition' },
    { id: 'mmyg', tr: 'MMYG', en: 'MMYG' },
    { id: 'buyingGroup', tr: 'Buying Group', en: 'Buying Group' },
    { id: 'licensor', tr: 'Lisansör', en: 'Licensor' },
    { id: 'line', tr: 'Line', en: 'Line' },
  ]);
  const DIMENSION_IDS = DIMENSIONS.map(dim => dim.id);
  const isEn = () => typeof appLang !== 'undefined' && appLang === 'en';
  const L = (tr, en) => (isEn() ? en : tr);
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const engine = () => window.BLPlmBomControlEngine;
  const storage = () => { try { return window.BLStorage || window.localStorage; } catch (_) { return null; } };

  function numericId(value) {
    let text = String(value == null ? '' : value).trim().replace(/^_+/, '');
    if (/^\d+\.0+$/.test(text)) text = text.slice(0, text.indexOf('.'));
    text = text.replace(/^0+(?=\d)/, '');
    return /^\d+$/.test(text) && Number(text) > 0 ? text : '';
  }
  /* Ortak alanlar canonical ID + CP bağlamasıyla okunur (ör. PLM ID / Plm Kod /
     plmId); ham başlık eşleştirmesi yapılmaz. */
  function canonicalValue(row, fieldId) {
    try {
      const canonical = window.BLCanonicalFields;
      return canonical && typeof canonical.value === 'function' ? canonical.value(row, 'cp', fieldId) : '';
    } catch (_) { return ''; }
  }
  function dimLabel(id) {
    try {
      const label = window.BLCanonicalFields?.label?.(id, isEn() ? 'en' : 'tr');
      if (label) return label;
    } catch (_) { /* sözlük yoksa yedek ad */ }
    const dim = DIMENSIONS.find(item => item.id === id);
    return dim ? L(dim.tr, dim.en) : String(id || '');
  }
  /* İngilizce tekil/çoğul; Türkçe sayıdan sonra tekildir. */
  const count = (n, tr, one, many) => L(`${n} ${tr}`, `${n} ${n === 1 ? one : many}`);
  const blankLabel = () => L('(Boş)', '(Blank)');
  const valueLabel = value => (value === '' ? blankLabel() : value);

  function readRawPrefs() {
    try {
      const raw = JSON.parse(storage()?.getItem(PREF_KEY) || 'null');
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch (_) { return {}; }
  }
  function loadPrefs() {
    const src = readRawPrefs();
    return {
      groupBy: src.groupBy === '' || DIMENSION_IDS.includes(src.groupBy) ? src.groupBy : 'category',
      view: VIEWS.includes(src.view) ? src.view : 'items',
      onlyIssues: src.onlyDeviations === true,
      marks: engine().normalizeMarks(src.marks),
      rules: engine().normalizeRules(src.rules),
    };
  }
  /* Eski sürümün alanları (levels, slotLevel) olduğu gibi kalır: hesap başka
     cihazda eski sürümle de açılabilir ve aynı anahtarı okur. */
  function savePrefs(prefs) {
    try {
      const next = {
        ...readRawPrefs(),
        groupBy: prefs.groupBy,
        view: prefs.view,
        onlyDeviations: prefs.onlyIssues,
        marks: prefs.marks,
        rules: prefs.rules.map(rule => ({ id: rule.id, code: rule.code, name: rule.name, field: rule.field, values: rule.values, type: rule.type, enabled: rule.enabled })),
      };
      storage()?.setItem(PREF_KEY, JSON.stringify(next));
    } catch (_) { /* tercih kaydı opsiyoneldir */ }
  }

  async function fetchEntries(plmIds) {
    const out = new Map();
    for (let i = 0; i < plmIds.length; i += 500) {
      const response = await fetch('/api/plm-sync/bom/control', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ plmIds: plmIds.slice(i, i + 500) }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || L('BOM verisi okunamadı.', 'BOM data could not be read.'));
      for (const [id, model] of Object.entries(payload.models || {})) out.set(id, model);
    }
    return out;
  }

  function ruleTypeTitle(type) {
    if (type === 'only') return L('Yalnız bu değerlerde olmalı', 'Only for these values');
    if (type === 'except') return L('Bu değerler hariç hepsinde olmalı', 'Everywhere except these values');
    if (type === 'require') return L('Bu değerlerde zorunlu', 'Required for these values');
    return L('Bu değerlerde olmamalı', 'Not allowed for these values');
  }
  function ruleSentence(rule) {
    const field = dimLabel(rule.field);
    const values = (rule.values.length ? rule.values : ['…']).map(valueLabel).join(', ');
    if (rule.type === 'only') return L(`Yalnız ${field}: ${values} olan ürünlerde olmalı; diğerlerinde olmamalı.`, `Only in products with ${field}: ${values}; not in any other product.`);
    if (rule.type === 'except') return L(`${field}: ${values} olan ürünlerde olmamalı; diğer bütün ürünlerde olmalı.`, `Not in products with ${field}: ${values}; required in every other product.`);
    if (rule.type === 'require') return L(`${field}: ${values} olan ürünlerde olmalı (diğerleri serbest).`, `Required in products with ${field}: ${values} (others are free).`);
    return L(`${field}: ${values} olan ürünlerde olmamalı (diğerleri serbest).`, `Not allowed in products with ${field}: ${values} (others are free).`);
  }
  function thumb(url, cls = 'bomcThumb') {
    return url
      ? `<img class="${cls}" src="${esc(url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
      : `<span class="${cls} is-empty" aria-hidden="true"><svg class="ic"><use href="#i-tag"/></svg></span>`;
  }
  function cellTone(cell) {
    if (cell.severity === 'error') return 'bad';
    if (cell.severity === 'warning') return 'wait';
    return cell.state === 'ok' ? 'ok' : 'off';
  }
  function cellText(cell) {
    const base = `${cell.count}/${cell.n}`;
    if (cell.state === 'gap') return `${base} · ${count(cell.flagged.length, 'eksik', 'missing', 'missing')}`;
    if (cell.state === 'odd') return `${base} · ${L('farklı', 'odd')}`;
    if (cell.state === 'mixed') return `${base} · ${L('dağınık', 'scattered')}`;
    return base;
  }
  function markText(mark) {
    if (mark === 'common') return L('Ortak olmalı', 'Must be common');
    if (mark === 'model') return L('Modele göre değişir', 'Varies by style');
    return L('Otomatik', 'Automatic');
  }

  function open(options = {}) {
    const E = engine();
    if (!E) throw new Error('BLPlmBomControlEngine');
    const rows = Array.isArray(options.rows) ? options.rows : [];
    const prefs = loadPrefs();
    const base = E.modelsFromRows(rows, {
      fields: DIMENSION_IDS,
      plmIdOf: row => numericId(canonicalValue(row, 'plmId')),
      labelOf: row => String(canonicalValue(row, 'modelName') || '').trim(),
      getValue: (row, field) => canonicalValue(row, field),
    });
    const view = {
      bom: null, error: '', models: [], byId: new Map(), matrix: null, rules: null, itemById: new Map(),
      rulesByKey: new Map(), issueModels: new Map(), selected: null, draft: null, query: '', expanded: new Set(), itemRowLimit: ITEM_ROW_STEP,
    };

    const overlay = document.createElement('div');
    overlay.className = 'cpaModalOverlay bomcOverlay';
    const titleId = 'bomcTitle' + Date.now().toString(36);
    const groupOptions = [['', L('Gruplama yok', 'No grouping')], ...DIMENSIONS.map(dim => [dim.id, dimLabel(dim.id)])]
      .map(([value, text]) => `<option value="${esc(value)}"${prefs.groupBy === value ? ' selected' : ''}>${esc(text)}</option>`).join('');
    overlay.innerHTML = `<div class="cpaModal bomcModal" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
      <header><div><b id="${titleId}">${esc(L('BOM Kontrol', 'BOM Check'))}</b><small data-bomc-sub></small></div>
        <button type="button" data-bomc-close aria-label="${esc(L('Kapat', 'Close'))}">×</button></header>
      <div class="bomcToolbar">
        <div class="cpaSeg" role="group" aria-label="${esc(L('Görünüm', 'View'))}" data-bomc-views></div>
        <label class="bomcField"><span class="bomcCap">${esc(L('Grupla', 'Group by'))}</span><select data-group-by>${groupOptions}</select></label>
        <label class="bomcField bomcSearch"><svg class="ic" aria-hidden="true"><use href="#i-search"/></svg><input type="search" data-query autocomplete="off"
          placeholder="${esc(L('Kalem kodu, adı veya model ara', 'Search item code, name or style'))}" aria-label="${esc(L('Ara', 'Search'))}"></label>
        <label class="cpaCheck"><input type="checkbox" data-only-issues ${prefs.onlyIssues ? 'checked' : ''}><span>${esc(L('Yalnız sorunlular', 'Issues only'))}</span></label>
      </div>
      <div class="cpaChips bomcKpis" data-bomc-kpis></div>
      <div class="bomcBody">
        <section class="bomcMain" data-bomc-main aria-live="polite"><p class="cpaEmpty">${esc(L('BOM kalemleri yükleniyor…', 'Loading BOM items…'))}</p></section>
        <aside class="bomcDetail" data-bomc-detail aria-label="${esc(L('Ayrıntı', 'Details'))}"></aside>
      </div>
      <footer><button type="button" class="cpaBtn ghost" data-bomc-close>${esc(L('Kapat', 'Close'))}</button></footer></div>`;
    let releaseKeyboard = () => {};
    const close = () => {
      releaseKeyboard();
      overlay.remove();
      try { options.trigger?.focus?.(); } catch (_) { /* tetikleyici kaybolmuş olabilir */ }
    };
    overlay.querySelectorAll('[data-bomc-close]').forEach(el => { el.onclick = close; });
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    document.body.appendChild(overlay);
    releaseKeyboard = window.BLUI?.bindDialogKeyboard?.(overlay, { onEscape: close }) || (() => {});
    if (window.BLMotionPlus?.enabled?.()) window.BLMotionPlus.play('overlay', overlay.querySelector('.bomcModal'));
    overlay.querySelector('[data-bomc-close]')?.focus();

    const $ = sel => overlay.querySelector(sel);
    const modelOf = plmId => view.byId.get(plmId) || { plmId, label: '', dims: {}, dimValues: {}, bom: { status: 'missing', components: [] } };
    const labelOf = plmId => modelOf(plmId).label || 'PLM ' + plmId;
    const groupLabel = key => (prefs.groupBy ? valueLabel(key) : L('Tümü', 'All'));

    /* ---------- hesap ---------- */
    function compute() {
      const field = prefs.groupBy;
      view.matrix = E.itemMatrix(view.models, { groupOf: field ? model => model.dims[field] || '' : () => '', marks: prefs.marks });
      view.rules = E.evaluateRules(view.models, prefs.rules, { valuesOf: (model, key) => (model.dimValues && model.dimValues[key]) || [] });
      view.itemById = new Map(view.matrix.items.map(item => [item.id, item]));
      view.rulesByKey = new Map();
      for (const entry of view.rules.rules) {
        if (!view.rulesByKey.has(entry.rule.key)) view.rulesByKey.set(entry.rule.key, []);
        view.rulesByKey.get(entry.rule.key).push(entry);
      }
      view.issueModels = new Map();
      for (const [plmId, list] of view.matrix.suspects) view.issueModels.set(plmId, { suspects: list, violations: [] });
      for (const [plmId, list] of view.rules.byModel) {
        if (!view.issueModels.has(plmId)) view.issueModels.set(plmId, { suspects: [], violations: [] });
        view.issueModels.get(plmId).violations = list;
      }
      if (view.selected && view.selected.kind === 'item' && !view.itemById.has(view.selected.id)) view.selected = null;
    }
    const rulesOfItem = item => view.rulesByKey.get(E.ruleKey(item.code)) || [];
    const itemViolations = item => rulesOfItem(item).reduce((sum, entry) => sum + entry.violations.length, 0);
    const itemHasIssue = item => item.worst === 'odd' || item.worst === 'gap' || item.worst === 'mixed' || itemViolations(item) > 0;
    const ruleById = id => view.rules.rules.find(entry => entry.rule.id === id) || null;
    function matchesQuery(...parts) {
      const q = view.query.trim().toLocaleLowerCase('tr-TR');
      return !q || parts.some(part => String(part || '').toLocaleLowerCase('tr-TR').includes(q));
    }
    function itemForRule(rule) {
      const key = E.ruleKey(rule.code);
      return view.matrix.items.find(item => E.ruleKey(item.code) === key) || null;
    }

    /* ---------- çizim: üst kısım ---------- */
    function renderHeader() {
      const scope = view.matrix ? view.matrix.scope : { modelCount: view.models.length || base.length, bomCount: 0 };
      $('[data-bomc-sub]').textContent = L(
        `${scope.modelCount} model · ${scope.bomCount} BOM ile · ${rows.length} satır · ${options.scope === 'selected' ? 'seçili satırlar' : 'görünen satırlar'} · kumaş ve baskı/nakış hariç · kaynak: son PLM SYNC BOM`,
        `${scope.modelCount} styles · ${scope.bomCount} with BOM · ${rows.length} rows · ${options.scope === 'selected' ? 'selected rows' : 'visible rows'} · excluding fabric and print/embroidery · source: last PLM SYNC BOM`);
      const ruleCount = prefs.rules.length;
      const views = [['items', L('Kalemler', 'Items')], ['models', L('Modeller', 'Styles')], ['rules', ruleCount ? L(`Kurallar (${ruleCount})`, `Rules (${ruleCount})`) : L('Kurallar', 'Rules')]];
      $('[data-bomc-views]').innerHTML = views.map(([value, text]) => `<button type="button" data-view="${value}" class="${prefs.view === value ? 'is-on' : ''}" aria-pressed="${prefs.view === value}">${esc(text)}</button>`).join('');
      if (!view.matrix) { $('[data-bomc-kpis]').innerHTML = ''; return; }
      const s = view.matrix.summary;
      const flaggedItems = view.matrix.items.filter(itemHasIssue).length;
      const chip = (kpi, label, value, tone, hint) => `<button type="button" class="cpaChip${tone ? ' tone-' + tone : ''}" data-kpi="${kpi}"><span class="l">${esc(label)}</span><span class="n">${value}</span>${hint ? `<span class="q">${esc(hint)}</span>` : ''}</button>`;
      $('[data-bomc-kpis]').innerHTML = [
        chip('items', L('Kalem', 'Items'), s.items, '', L('etiket, askılık, aksesuar…', 'labels, tags, trims…')),
        chip('items-issues', L('Sorunlu kalem', 'Items with issues'), flaggedItems, flaggedItems ? 'orange' : 'green', ''),
        chip('models-issues', L('Sorunlu model', 'Styles with issues'), view.issueModels.size, view.issueModels.size ? 'red' : 'green', ''),
        chip('rules', L('Kural ihlali', 'Rule violations'), view.rules.violationCount, view.rules.violationCount ? 'red' : 'gray', count(prefs.rules.length, 'kural', 'rule', 'rules')),
        chip('no-bom', L('BOM okunmamış', 'BOM not read'), view.matrix.scope.noBom.length, view.matrix.scope.noBom.length ? 'gray' : 'green', L('karşılaştırmaya girmez', 'not compared')),
      ].join('');
    }

    /* ---------- çizim: Kalemler (matris) ---------- */
    function scopeNotice() {
      const scope = view.matrix.scope;
      if (!scope.noBom.length) return '';
      const missing = scope.noBom.length - scope.partial.length;
      return `<p class="cpaWarn bomcNotice">${esc(L(
        `${scope.noBom.length} model karşılaştırmaya girmedi (${missing} BOM kaydı yok, ${scope.partial.length} eski kayıt yalnız baskı içeriyor). CP'de PLM SYNC → Artwork/Fabric ile BOM'u yenileyin.`,
        `${scope.noBom.length} styles are not compared (${missing} without a BOM record, ${scope.partial.length} older records with print items only). Refresh BOM in CP with PLM SYNC → Artwork/Fabric.`))}</p>`;
    }
    function renderItems() {
      const m = view.matrix;
      if (!m.scope.bomCount) return `${scopeNotice()}<p class="cpaEmpty">${esc(L('Kapsamda karşılaştırılabilir BOM yok.', 'No comparable BOM in scope.'))}</p>`;
      const multi = m.groups.length > 1;
      const visible = m.items.filter(item => (!prefs.onlyIssues || itemHasIssue(item)) && matchesQuery(item.code, item.name, item.description, item.slotLabel));
      if (!visible.length) return `${scopeNotice()}<p class="cpaEmpty">${esc(prefs.onlyIssues ? L('Sorunlu kalem yok.', 'No items with issues.') : L('Aramayla eşleşen kalem yok.', 'No item matches the search.'))}</p>`;
      const sel = view.selected && view.selected.kind === 'item' ? view.selected : null;
      const head = `<tr><th class="bomcItemCol" scope="col">${esc(L('Kalem', 'Item'))}</th>${m.groups.map(group => `<th class="num" scope="col"><span class="bomcColHead" title="${esc(groupLabel(group.key))}">${esc(groupLabel(group.key))}</span><small>${esc(count(group.bomCount, 'model', 'style', 'styles'))}</small></th>`).join('')}${multi ? `<th class="num" scope="col">${esc(L('Toplam', 'Total'))}</th>` : ''}</tr>`;
      const width = m.groups.length + (multi ? 2 : 1);
      const shown = visible.slice(0, view.itemRowLimit);
      const bySlot = new Map();
      for (const item of shown) {
        if (!bySlot.has(item.markKey)) bySlot.set(item.markKey, []);
        bySlot.get(item.markKey).push(item);
      }
      const body = m.slots.filter(slot => bySlot.has(slot.markKey)).map(slot => {
        const mark = prefs.marks[slot.markKey] || '';
        const slotRow = `<tr class="bomcSlotRow"><th colspan="${width}" scope="colgroup">${esc(slot.label)}${mark ? ` <span class="cpaPlm tone-off">${esc(markText(mark))}</span>` : ''}</th></tr>`;
        return slotRow + bySlot.get(slot.markKey).map(item => {
          const violations = itemViolations(item);
          const ruleCount = rulesOfItem(item).length;
          const ruleBadge = violations
            ? `<span class="cpaPlm tone-bad">${esc(count(violations, 'kural ihlali', 'rule violation', 'rule violations'))}</span>`
            : ruleCount ? `<span class="cpaPlm tone-ok">${esc(L('kurala uygun', 'meets rules'))}</span>` : '';
          const cells = m.groups.map(group => {
            const cell = item.cells.get(group.key);
            if (!cell) return '<td class="num"><span class="bomcDash" aria-hidden="true">–</span></td>';
            const on = sel && sel.id === item.id && sel.group === group.key;
            return `<td class="num"><button type="button" class="bomcCell cpaPlm tone-${cellTone(cell)}${on ? ' is-on' : ''}" data-item="${esc(item.id)}" data-group="${esc(group.key)}" aria-pressed="${on}"
              title="${esc(groupLabel(group.key))}">${esc(cellText(cell))}</button></td>`;
          }).join('');
          return `<tr class="bomcItemRow${sel && sel.id === item.id ? ' is-on' : ''}"><th scope="row"><button type="button" class="bomcItemBtn" data-item="${esc(item.id)}">${thumb(item.imageUrl)}
              <span class="bomcItemText"><b>${esc(item.code)}</b><small>${esc(item.name || item.description || '—')}</small></span>${ruleBadge}</button></th>
            ${cells}${multi ? `<td class="num bomcTotal">${item.count}/${item.n}</td>` : ''}</tr>`;
        }).join('');
      }).join('');
      const more = visible.length > shown.length
        ? `<p class="bomcHint">${esc(L(`İlk ${shown.length} / ${visible.length} kalem gösteriliyor.`, `Showing the first ${shown.length} of ${visible.length} items.`))}
          <button type="button" class="cpaBtn sm ghost" data-more-items>${esc(L('Daha fazla göster', 'Show more'))}</button></p>`
        : '';
      return `${scopeNotice()}<div class="bomcScroll"><table class="cpaTable bomcMatrix"><thead>${head}</thead><tbody>${body}</tbody></table></div>${more}`;
    }

    /* ---------- çizim: Modeller ---------- */
    function issueChips(plmId, limit = 6) {
      const issues = view.issueModels.get(plmId);
      if (!issues) return '';
      const chips = [];
      for (const s of issues.suspects) {
        const text = s.kind === 'absent'
          ? L(`${s.slotLabel}: kalem yok (beklenen ${s.missing.join(', ')})`, `${s.slotLabel}: missing (expected ${s.missing.join(', ')})`)
          : L(`${s.slotLabel}: ${s.extra.join(', ') || '—'} (beklenen ${s.missing.join(', ') || '—'})`, `${s.slotLabel}: ${s.extra.join(', ') || '—'} (expected ${s.missing.join(', ') || '—'})`);
        chips.push(`<span class="cpaPlm tone-${s.severity === 'error' ? 'bad' : 'wait'}">${esc(text)}</span>`);
      }
      for (const v of issues.violations) {
        const entry = ruleById(v.ruleId);
        if (!entry) continue;
        const text = v.expect === 'present'
          ? L(`Kural: ${entry.rule.code} olmalı (${dimLabel(entry.rule.field)})`, `Rule: ${entry.rule.code} required (${dimLabel(entry.rule.field)})`)
          : L(`Kural: ${entry.rule.code} olmamalı (${dimLabel(entry.rule.field)})`, `Rule: ${entry.rule.code} not allowed (${dimLabel(entry.rule.field)})`);
        chips.push(`<span class="cpaPlm tone-bad">${esc(text)}</span>`);
      }
      const shown = chips.slice(0, limit).join('');
      return chips.length > limit ? shown + `<span class="cpaPlm tone-off">${esc(L(`+${chips.length - limit} daha`, `+${chips.length - limit} more`))}</span>` : shown;
    }
    function issueCount(plmId) {
      const issues = view.issueModels.get(plmId);
      return issues ? issues.suspects.length + issues.violations.length : 0;
    }
    function renderModels() {
      const field = prefs.groupBy;
      const list = view.models
        .filter(model => (!prefs.onlyIssues || issueCount(model.plmId)) && matchesQuery(model.label, model.plmId, ...Object.values(model.dims || {})))
        // Sorunlu modeller önce, sonra BOM'u okunmamışlar, sonra temizler.
        .sort((a, b) => issueCount(b.plmId) - issueCount(a.plmId)
          || (E.bomStatus(a) === 'full') - (E.bomStatus(b) === 'full')
          || String(a.label).localeCompare(String(b.label), 'tr'));
      if (!list.length) return `<p class="cpaEmpty">${esc(prefs.onlyIssues ? L('Sorunlu model yok.', 'No styles with issues.') : L('Aramayla eşleşen model yok.', 'No style matches the search.'))}</p>`;
      const sel = view.selected && view.selected.kind === 'model' ? view.selected.plmId : '';
      const shown = list.slice(0, MODEL_ROW_LIMIT);
      const dimCols = [field, 'license', 'season'].filter((id, index, all) => id && all.indexOf(id) === index);
      const body = shown.map(model => {
        const status = E.bomStatus(model) === 'full' ? '' : `<span class="cpaPlm tone-off">${esc(L('BOM okunmamış', 'BOM not read'))}</span>`;
        return `<tr class="bomcModelRow${sel === model.plmId ? ' is-on' : ''}"><th scope="row"><button type="button" class="bomcItemBtn" data-model="${esc(model.plmId)}">
            <span class="bomcItemText"><b>${esc(model.label || 'PLM ' + model.plmId)}</b><small>PLM ${esc(model.plmId)}</small></span></button></th>
          ${dimCols.map(id => `<td>${esc(model.dims[id] || '—')}</td>`).join('')}
          <td><div class="bomcIssues">${status}${issueChips(model.plmId) || (status ? '' : `<span class="cpaPlm tone-ok">${esc(L('Sorun yok', 'No issues'))}</span>`)}</div></td></tr>`;
      }).join('');
      const more = list.length > shown.length ? `<p class="bomcHint">${esc(L(`İlk ${shown.length} / ${list.length} model gösteriliyor; aramayla daraltın.`, `Showing the first ${shown.length} of ${list.length} styles; narrow it down with search.`))}</p>` : '';
      return `${scopeNotice()}<div class="bomcScroll"><table class="cpaTable bomcModels"><thead><tr><th scope="col">${esc(L('Model', 'Style'))}</th>${dimCols.map(id => `<th scope="col">${esc(dimLabel(id))}</th>`).join('')}<th scope="col">${esc(L('Sorunlar', 'Issues'))}</th></tr></thead><tbody>${body}</tbody></table></div>${more}`;
    }

    /* ---------- çizim: Kurallar ---------- */
    function renderRules() {
      const intro = `<div class="bomcRulesHead"><p class="bomcHint">${esc(L(
        'Kural, bir kalemin hangi ürünlerde olması/olmaması gerektiğini söyler. Ör. "Lisans etiketi yalnız lisanslı ürünlerde" (Lisans: (Boş) hariç hepsinde), "S7 yıkama talimatı W7\'de olmamalı" (Sezon: W7\'de olmamalı).',
        'A rule states which products must or must not carry an item. E.g. "License label only on licensed products" (License: everywhere except (Blank)), "S7 care label must not be on W7" (Season: not allowed for W7).'))}</p>
        <button type="button" class="cpaBtn" data-rule-new=""><svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg>${esc(L('Yeni kural', 'New rule'))}</button></div>`;
      if (!prefs.rules.length) return intro + `<p class="cpaEmpty">${esc(L('Henüz kural yok. Kalemler görünümünde bir kalemi seçip "Bu kalem için kural" ile de ekleyebilirsiniz.', 'No rules yet. You can also add one from the Items view by selecting an item and choosing "Rule for this item".'))}</p>`;
      const sel = view.selected && view.selected.kind === 'rule' ? view.selected.id : '';
      const list = view.rules.rules.filter(entry => (!prefs.onlyIssues || entry.violations.length) && matchesQuery(entry.rule.code, entry.rule.name, ruleSentence(entry.rule)));
      const body = list.map(entry => {
        const rule = entry.rule;
        const item = itemForRule(rule);
        const state = !entry.enabled
          ? `<span class="cpaPlm tone-off">${esc(L('Kapalı', 'Off'))}</span>`
          : entry.violations.length
            ? `<span class="cpaPlm tone-bad">${esc(count(entry.violations.length, 'ihlal', 'violation', 'violations'))}</span>`
            : `<span class="cpaPlm tone-ok">${esc(L('Uygun', 'OK'))}</span>`;
        const meta = entry.enabled ? L(`${entry.checked} model kontrol edildi${entry.unverified ? ` · ${entry.unverified} doğrulanamadı` : ''}`, `${entry.checked} styles checked${entry.unverified ? ` · ${entry.unverified} unverifiable` : ''}`) : '';
        return `<tr class="bomcRuleRow${sel === rule.id ? ' is-on' : ''}"><th scope="row"><button type="button" class="bomcItemBtn" data-rule="${esc(rule.id)}">${thumb(item && item.imageUrl)}
            <span class="bomcItemText"><b>${esc(rule.code)}</b><small>${esc(rule.name || (item && item.name) || '')}</small></span></button></th>
          <td>${esc(ruleSentence(rule))}</td><td>${state}<small>${esc(meta)}</small></td>
          <td class="act"><label class="cpaCheck"><input type="checkbox" data-rule-toggle="${esc(rule.id)}" ${rule.enabled ? 'checked' : ''}><span>${esc(L('Açık', 'On'))}</span></label>
            <button type="button" class="cpaIconBtn" data-rule-edit="${esc(rule.id)}" aria-label="${esc(L('Kuralı düzenle', 'Edit rule'))}" title="${esc(L('Düzenle', 'Edit'))}"><svg class="ic"><use href="#i-pencil"/></svg></button>
            <button type="button" class="cpaIconBtn" data-rule-delete="${esc(rule.id)}" aria-label="${esc(L('Kuralı sil', 'Delete rule'))}" title="${esc(L('Sil', 'Delete'))}"><svg class="ic"><use href="#i-trash"/></svg></button></td></tr>`;
      }).join('');
      const table = list.length
        ? `<div class="bomcScroll"><table class="cpaTable bomcRules"><thead><tr><th scope="col">${esc(L('Kalem', 'Item'))}</th><th scope="col">${esc(L('Kural', 'Rule'))}</th><th scope="col">${esc(L('Durum', 'Status'))}</th><th scope="col" class="act"></th></tr></thead><tbody>${body}</tbody></table></div>`
        : `<p class="cpaEmpty">${esc(L('İhlali olan kural yok.', 'No rule has violations.'))}</p>`;
      return intro + table;
    }

    /* ---------- çizim: ayrıntı paneli ---------- */
    function modelChip(plmId, reason, tone = '') {
      return `<button type="button" class="bomcModelChip${tone ? ' tone-' + tone : ''}" data-model="${esc(plmId)}" title="${esc(L('Modeli göster', 'Show style'))}"><b>${esc(labelOf(plmId))}</b><small>PLM ${esc(plmId)}${reason ? ' · ' + esc(reason) : ''}</small></button>`;
    }
    function chipList(key, ids, render) {
      const open = view.expanded.has(key);
      const shown = open ? ids : ids.slice(0, CHIP_LIMIT);
      const more = ids.length > CHIP_LIMIT
        ? `<button type="button" class="cpaBtn sm ghost" data-expand="${esc(key)}">${esc(open ? L('Daralt', 'Collapse') : L(`Tümü (${ids.length})`, `All (${ids.length})`))}</button>` : '';
      return `<div class="bomcChipList">${shown.map(render).join('')}</div>${more}`;
    }
    function suspectFor(plmId, markKey, group) {
      return (view.matrix.suspects.get(plmId) || []).find(entry => entry.markKey === markKey && entry.group === group) || null;
    }
    function legend() {
      return `<h3>${esc(L('Nasıl okunur?', 'How to read it'))}</h3>
        <ul class="bomcLegend">
          <li><span class="cpaPlm tone-ok">12/12</span>${esc(L('Kalem gruptaki bütün modellerde.', 'The item is on every style in the group.'))}</li>
          <li><span class="cpaPlm tone-wait">11/12 · ${esc(L('1 eksik', '1 missing'))}</span>${esc(L('Grubun ortak kalemi; bir modelde yok veya yerinde başka kod var.', 'The group\'s common item; one style lacks it or has another code in its place.'))}</li>
          <li><span class="cpaPlm tone-wait">1/12 · ${esc(L('farklı', 'odd'))}</span>${esc(L('Grupta başka bir kod ortakken bu kodu taşıyan model: büyük olasılıkla eski veya yanlış kalem.', 'A style with this code while another code is common in the group: most likely an outdated or wrong item.'))}</li>
          <li><span class="cpaPlm tone-off">3/12</span>${esc(L('Kalem bu grupta modele göre değişiyor; karşılaştırılmaz.', 'The item varies by style in this group; not compared.'))}</li>
          <li><span class="cpaPlm tone-bad">${esc(L('kırmızı', 'red'))}</span>${esc(L('"Ortak olmalı" işaretli kalemde sapma veya kural ihlali.', 'Deviation on an item marked "Must be common", or a rule violation.'))}</li>
        </ul>
        <p class="bomcHint">${esc(L(
          'Varsayılan grup kategoridir (Ürün Klasman). Otomatik karşılaştırma, bir kod grubun en az %60\'ında ve en az 3 modelde varsa başlar. Bir kalemi seçip yerini "Ortak olmalı" ya da "Modele göre değişir" diye işaretleyebilirsiniz; işaret hesabınızla senkron kalır.',
          'The default group is the category (product class). Automatic comparison starts when a code is on at least 60% of the group and at least 3 styles. Select an item to mark its position as "Must be common" or "Varies by style"; marks sync with your account.'))}</p>`;
    }
    function renderItemDetail(item, focusGroup) {
      const mark = prefs.marks[item.markKey] || '';
      const markSeg = [['', L('Otomatik', 'Automatic')], ['common', L('Ortak olmalı', 'Must be common')], ['model', L('Modele göre değişir', 'Varies by style')]]
        .map(([value, text]) => `<button type="button" data-mark="${esc(item.markKey)}" data-mark-value="${value}" class="${mark === value ? 'is-on' : ''}" aria-pressed="${mark === value}">${esc(text)}</button>`).join('');
      const groups = view.matrix.groups.filter(group => item.cells.has(group.key))
        .sort((a, b) => (b.key === focusGroup) - (a.key === focusGroup));
      const blocks = groups.map(group => {
        const cell = item.cells.get(group.key);
        let body = '';
        if (cell.state === 'gap') {
          body = `<p class="bomcHint">${esc(L('Bu kalemi taşımayan modeller:', 'Styles without this item:'))}</p>` + chipList(`gap|${item.id}|${group.key}`, cell.flagged, plmId => {
            const s = suspectFor(plmId, item.markKey, group.key);
            const reason = s && s.kind === 'different' ? L(`yerinde ${s.extra.join(', ')}`, `has ${s.extra.join(', ')} instead`) : L('bu yerde kalem yok', 'nothing in this position');
            return modelChip(plmId, reason, cellTone(cell));
          });
        } else if (cell.state === 'odd') {
          const s = cell.flagged.length ? suspectFor(cell.flagged[0], item.markKey, group.key) : null;
          const expected = s && s.missing.length ? s.missing.join(', ') : '—';
          body = `<p class="bomcHint">${esc(L(`Grupta ortak kod: ${expected}. Bu kodu taşıyan modeller:`, `Common code in the group: ${expected}. Styles with this code:`))}</p>` + chipList(`odd|${item.id}|${group.key}`, cell.flagged, plmId => modelChip(plmId, '', cellTone(cell)));
        }
        return `<section class="bomcGroupBlock${group.key === focusGroup ? ' is-on' : ''}"><header><b>${esc(groupLabel(group.key))}</b><span class="cpaPlm tone-${cellTone(cell)}">${esc(cellText(cell))}</span></header>${body}</section>`;
      }).join('');
      const rules = rulesOfItem(item).map(entry => `<li><button type="button" class="bomcRuleLink" data-rule="${esc(entry.rule.id)}">${esc(ruleSentence(entry.rule))}</button>
          ${entry.enabled ? (entry.violations.length ? `<span class="cpaPlm tone-bad">${esc(count(entry.violations.length, 'ihlal', 'violation', 'violations'))}</span>` : `<span class="cpaPlm tone-ok">${esc(L('Uygun', 'OK'))}</span>`) : `<span class="cpaPlm tone-off">${esc(L('Kapalı', 'Off'))}</span>`}</li>`).join('');
      return `<div class="bomcHeroWrap">${thumb(item.imageUrl, 'bomcHero')}</div>
        <h3 class="bomcDetailTitle">${esc(item.code)}</h3>
        <p class="bomcDetailSub">${esc(item.name || '—')}${item.description ? ` · ${esc(item.description)}` : ''}</p>
        <p class="bomcHint">${esc(item.slotLabel)} · ${esc(L(`${item.count}/${item.n} modelde`, `on ${item.count}/${item.n} styles`))}</p>
        <div class="bomcMarkRow"><span class="bomcCap">${esc(L('Bu kalem yeri', 'This item position'))}</span><div class="cpaSeg bomcMarkSeg" role="group" aria-label="${esc(L('Kalem işareti', 'Item mark'))}">${markSeg}</div></div>
        ${blocks}
        <section class="bomcGroupBlock"><header><b>${esc(L('Kurallar', 'Rules'))}</b></header>${rules ? `<ul class="bomcRuleList">${rules}</ul>` : ''}
          <button type="button" class="cpaBtn sm" data-rule-new="${esc(item.id)}"><svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg>${esc(L('Bu kalem için kural', 'Rule for this item'))}</button></section>
        <section class="bomcGroupBlock"><header><b>${esc(L(`Bu kalemi taşıyan modeller (${item.count})`, `Styles with this item (${item.count})`))}</b></header>${chipList(`has|${item.id}`, item.plmIds, plmId => modelChip(plmId, ''))}</section>`;
    }
    function renderModelDetail(plmId) {
      const model = modelOf(plmId);
      const dims = DIMENSIONS.filter(dim => model.dims && model.dims[dim.id])
        .map(dim => `<div><dt>${esc(dimLabel(dim.id))}</dt><dd>${esc(model.dims[dim.id])}</dd></div>`).join('');
      const issues = issueChips(plmId, 100);
      let items = '';
      if (E.bomStatus(model) !== 'full') {
        items = `<p class="cpaEmpty">${esc(L('Bu modelin BOM\'u okunmamış veya eski kayıt; karşılaştırmaya girmedi.', 'This style\'s BOM is not read or outdated; it is not compared.'))}</p>`;
      } else {
        const flaggedCodes = new Set();
        for (const s of (view.matrix.suspects.get(plmId) || [])) s.extra.forEach(code => flaggedCodes.add(E.ruleKey(code)));
        const bySlot = new Map();
        for (const component of E.checkedComponents(model)) {
          const slot = E.slotOf(component, 'category');
          const code = E.codeOf(component);
          if (!code) continue;
          if (!bySlot.has(slot.label)) bySlot.set(slot.label, new Map());
          const list = bySlot.get(slot.label);
          if (list.has(code.key)) continue;
          const id = E.itemIdOf(component);
          list.set(code.key, { code, image: view.itemById.get(id)?.imageUrl || component.imageUrl || '', id });
        }
        items = [...bySlot.entries()].sort((a, b) => a[0].localeCompare(b[0], 'tr')).map(([label, list]) => `<h4>${esc(label)}</h4><ul class="bomcModelItems">${[...list.values()].map(entry => {
          const odd = flaggedCodes.has(E.ruleKey(entry.code.code));
          return `<li><button type="button" class="bomcItemBtn${odd ? ' is-flagged' : ''}" data-item="${esc(entry.id)}">${thumb(entry.image)}<span class="bomcItemText"><b>${esc(entry.code.code)}</b><small>${esc(entry.code.name || entry.code.description || '—')}</small></span>${odd ? `<span class="cpaPlm tone-wait">${esc(L('farklı', 'odd'))}</span>` : ''}</button></li>`;
        }).join('')}</ul>`).join('') || `<p class="cpaEmpty">${esc(L('Bu modelin BOM\'unda kumaş ve baskı/nakış dışında kalem yok.', 'This style\'s BOM has no items besides fabric and print/embroidery.'))}</p>`;
      }
      return `<h3 class="bomcDetailTitle">${esc(model.label || 'PLM ' + plmId)}</h3>
        <p class="bomcDetailSub">PLM ${esc(plmId)}</p>
        <button type="button" class="cpaBtn sm ghost" data-open-bom="${esc(plmId)}">${esc(L('PLM BOM detayını aç', 'Open PLM BOM details'))}</button>
        ${dims ? `<dl class="bomcDims">${dims}</dl>` : ''}
        ${issues ? `<section class="bomcGroupBlock"><header><b>${esc(L('Sorunlar', 'Issues'))}</b></header><div class="bomcIssues">${issues}</div></section>` : ''}
        <section class="bomcGroupBlock"><header><b>${esc(L('Kalemler', 'Items'))}</b></header>${items}</section>`;
    }
    function renderRuleDetail(id) {
      const entry = ruleById(id);
      if (!entry) return legend();
      const rule = entry.rule;
      const item = itemForRule(rule);
      const violations = entry.violations;
      const list = violations.length
        ? chipList(`rule|${rule.id}`, violations.map(v => v.plmId), plmId => {
          const v = violations.find(item2 => item2.plmId === plmId);
          return modelChip(plmId, v.expect === 'present' ? L('kalem yok, olmalı', 'missing, required') : L('kalem var, olmamalı', 'present, not allowed'), 'bad');
        })
        : `<p class="cpaEmpty">${esc(entry.enabled ? L('Kapsamdaki bütün modeller kurala uyuyor.', 'Every style in scope meets the rule.') : L('Kural kapalı.', 'The rule is off.'))}</p>`;
      return `<div class="bomcHeroWrap">${thumb(item && item.imageUrl, 'bomcHero')}</div>
        <h3 class="bomcDetailTitle">${esc(rule.code)}</h3>
        <p class="bomcDetailSub">${esc(rule.name || (item && item.name) || '')}</p>
        <p>${esc(ruleSentence(rule))}</p>
        <p class="bomcHint">${esc(L(`${entry.checked} model kontrol edildi · ${entry.inScope} kural kapsamında${entry.unverified ? ` · ${entry.unverified} BOM okunmadığı için doğrulanamadı` : ''}`, `${entry.checked} styles checked · ${entry.inScope} in rule scope${entry.unverified ? ` · ${entry.unverified} unverifiable (BOM not read)` : ''}`))}</p>
        <div class="bomcActions"><button type="button" class="cpaBtn sm" data-rule-edit="${esc(rule.id)}">${esc(L('Düzenle', 'Edit'))}</button>
          ${item ? `<button type="button" class="cpaBtn sm ghost" data-item="${esc(item.id)}">${esc(L('Kalemi göster', 'Show item'))}</button>` : ''}</div>
        <section class="bomcGroupBlock"><header><b>${esc(L(`İhlal eden modeller (${violations.length})`, `Violating styles (${violations.length})`))}</b></header>${list}</section>`;
    }

    /* ---------- kural formu ---------- */
    function fieldValues(field) {
      const counts = new Map();
      let blank = 0;
      for (const model of view.models) {
        const values = (model.dimValues && model.dimValues[field]) || [];
        if (!values.length) blank += 1;
        for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
      }
      const out = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], 'tr', { numeric: true })).map(([value, count]) => ({ value, count }));
      if (blank) out.push({ value: '', count: blank });
      const known = new Set(out.map(entry => E.ruleKey(entry.value)));
      for (const value of view.draft ? view.draft.values : []) if (!known.has(E.ruleKey(value))) out.push({ value, count: 0 });
      return out;
    }
    function draftRule() {
      const d = view.draft;
      return { id: d.id || 'draft', code: d.code, name: d.name, field: d.field, values: d.values, type: d.type, enabled: true };
    }
    function previewText() {
      const d = view.draft;
      if (!d.code.trim()) return L('Önce kalem kodunu girin.', 'Enter the item code first.');
      if (!d.values.length) return L('En az bir değer seçin.', 'Select at least one value.');
      const entry = E.evaluateRules(view.models, [draftRule()], { valuesOf: (model, key) => (model.dimValues && model.dimValues[key]) || [] }).rules[0];
      if (!entry) return '';
      return L(`Bu kapsamda: ${entry.violations.length} ihlal · ${entry.checked} model kontrol edilir · ${entry.inScope} model kural kapsamında.`,
        `In this scope: ${entry.violations.length} violations · ${entry.checked} styles checked · ${entry.inScope} styles in rule scope.`);
    }
    function renderValueList() {
      const d = view.draft;
      const chosen = new Set(d.values.map(E.ruleKey));
      return fieldValues(d.field).map(entry => `<label class="cpaCheck"><input type="checkbox" data-rule-value="${esc(entry.value)}" ${chosen.has(E.ruleKey(entry.value)) ? 'checked' : ''}>
        <span>${esc(valueLabel(entry.value))}</span><small>${esc(entry.count ? count(entry.count, 'model', 'style', 'styles') : L('kapsamda yok', 'not in scope'))}</small></label>`).join('');
    }
    function renderRuleForm() {
      const d = view.draft;
      const codes = view.matrix.items.map(item => `<option value="${esc(item.code)}">${esc(item.name || item.slotLabel)}</option>`).join('');
      const fieldOptions = DIMENSIONS.map(dim => `<option value="${esc(dim.id)}"${dim.id === d.field ? ' selected' : ''}>${esc(dimLabel(dim.id))}</option>`).join('');
      const types = E.RULE_TYPES.map(type => `<label class="bomcType"><input type="radio" name="bomcRuleType" value="${type}" ${d.type === type ? 'checked' : ''}><span><b>${esc(ruleTypeTitle(type))}</b><small data-type-sentence="${type}">${esc(ruleSentence({ ...draftRule(), type }))}</small></span></label>`).join('');
      const listId = titleId + 'Codes';
      return `<form class="bomcRuleForm" data-rule-form novalidate>
        <h3 class="bomcDetailTitle">${esc(d.id ? L('Kuralı düzenle', 'Edit rule') : L('Yeni kural', 'New rule'))}</h3>
        <label class="bomcFormField"><span class="bomcCap">${esc(L('Kalem kodu', 'Item code'))}</span><input type="text" data-rule-code list="${listId}" value="${esc(d.code)}" required autocomplete="off"></label>
        <datalist id="${listId}">${codes}</datalist>
        <label class="bomcFormField"><span class="bomcCap">${esc(L('Alan', 'Field'))}</span><select data-rule-field>${fieldOptions}</select></label>
        <fieldset class="bomcFormField"><legend class="bomcCap">${esc(L('Değerler', 'Values'))}</legend>
          <div class="bomcValues" data-rule-values>${renderValueList()}</div>
          <div class="bomcAddValue"><input type="text" data-rule-extra placeholder="${esc(L('Kapsamda olmayan değer (ör. W7)', 'Value not in scope (e.g. W7)'))}" aria-label="${esc(L('Değer ekle', 'Add value'))}">
            <button type="button" class="cpaBtn sm ghost" data-add-value>${esc(L('Ekle', 'Add'))}</button></div></fieldset>
        <fieldset class="bomcFormField"><legend class="bomcCap">${esc(L('Beklenti', 'Expectation'))}</legend>${types}</fieldset>
        <p class="bomcHint" data-rule-preview>${esc(previewText())}</p>
        <p class="bomcFormError" data-rule-error role="alert" hidden></p>
        <div class="bomcActions"><button type="submit" class="cpaBtn">${esc(L('Kaydet', 'Save'))}</button>
          <button type="button" class="cpaBtn ghost" data-rule-cancel>${esc(L('Vazgeç', 'Cancel'))}</button>
          ${d.id ? `<button type="button" class="cpaBtn ghost" data-rule-delete="${esc(d.id)}">${esc(L('Sil', 'Delete'))}</button>` : ''}</div></form>`;
    }
    function refreshDraftHints() {
      const form = $('[data-rule-form]');
      if (!form) return;
      form.querySelector('[data-rule-preview]').textContent = previewText();
      for (const type of E.RULE_TYPES) {
        const el = form.querySelector(`[data-type-sentence="${type}"]`);
        if (el) el.textContent = ruleSentence({ ...draftRule(), type });
      }
    }
    function startDraft(source = {}) {
      const item = source.itemId ? view.itemById.get(source.itemId) : null;
      const rule = source.rule || null;
      view.draft = rule
        ? { id: rule.id, code: rule.code, name: rule.name, field: rule.field, values: rule.values.slice(), type: rule.type, enabled: rule.enabled }
        : { id: '', code: item ? item.code : '', name: item ? item.name : '', field: 'license', values: [], type: 'only', enabled: true };
      view.selected = { kind: 'ruleForm' };
      renderDetail();
      $('[data-rule-code]')?.focus();
    }
    function saveDraft() {
      const d = view.draft;
      const error = !d.code.trim() ? L('Kalem kodu zorunlu.', 'Item code is required.') : !d.values.length ? L('En az bir değer seçin.', 'Select at least one value.') : '';
      const box = $('[data-rule-error]');
      if (error) { if (box) { box.textContent = error; box.hidden = false; } return; }
      const item = view.matrix.items.find(entry => E.ruleKey(entry.code) === E.ruleKey(d.code));
      const id = d.id || 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const next = { id, code: d.code.trim(), name: d.name || (item && item.name) || '', field: d.field, values: d.values, type: d.type, enabled: d.enabled !== false };
      const rules = prefs.rules.filter(rule => rule.id !== id);
      const index = prefs.rules.findIndex(rule => rule.id === id);
      rules.splice(index < 0 ? rules.length : index, 0, next);
      prefs.rules = E.normalizeRules(rules);
      view.draft = null;
      commit();
      view.selected = { kind: 'rule', id };
      renderAll();
    }
    function deleteRule(id) {
      const entry = ruleById(id);
      if (!entry) return;
      if (!window.confirm(L(`"${entry.rule.code}" kuralı silinsin mi?`, `Delete the "${entry.rule.code}" rule?`))) return;
      prefs.rules = prefs.rules.filter(rule => rule.id !== id);
      view.draft = null;
      if (view.selected && (view.selected.kind === 'ruleForm' || view.selected.id === id)) view.selected = null;
      commit();
      renderAll();
    }

    function renderDetail() {
      const box = $('[data-bomc-detail]');
      if (!view.matrix) { box.innerHTML = view.error ? '' : legend(); return; }
      const sel = view.selected;
      if (sel && sel.kind === 'item' && view.itemById.has(sel.id)) box.innerHTML = renderItemDetail(view.itemById.get(sel.id), sel.group);
      else if (sel && sel.kind === 'model') box.innerHTML = renderModelDetail(sel.plmId);
      else if (sel && sel.kind === 'rule') box.innerHTML = renderRuleDetail(sel.id);
      else if (sel && sel.kind === 'ruleForm' && view.draft) box.innerHTML = renderRuleForm();
      else box.innerHTML = legend();
      box.scrollTop = 0;
    }
    function renderMain() {
      const box = $('[data-bomc-main]');
      if (view.error) { box.innerHTML = `<p class="cpaEmpty">${esc(view.error)}</p>`; return; }
      if (!view.matrix) return;
      const keep = box.querySelector('.bomcScroll');
      const scroll = keep ? { top: keep.scrollTop, left: keep.scrollLeft } : null;
      box.innerHTML = prefs.view === 'models' ? renderModels() : prefs.view === 'rules' ? renderRules() : renderItems();
      const next = box.querySelector('.bomcScroll');
      if (next && scroll) { next.scrollTop = scroll.top; next.scrollLeft = scroll.left; }
    }
    function renderAll() {
      renderHeader();
      renderMain();
      renderDetail();
    }
    function commit() {
      savePrefs(prefs);
      compute();
    }
    /* Seçim değişince ana tablo yeniden çizilmez (büyük kapsamda binlerce
       hücre): yalnız seçili satır ve hücre işareti güncellenir. */
    function syncSelection() {
      const box = $('[data-bomc-main]');
      box.querySelectorAll('.is-on').forEach(el => {
        el.classList.remove('is-on');
        if (el.hasAttribute('aria-pressed')) el.setAttribute('aria-pressed', 'false');
      });
      const sel = view.selected;
      const attr = sel && { item: 'item', model: 'model', rule: 'rule' }[sel.kind];
      if (!attr) return;
      const value = sel.kind === 'model' ? sel.plmId : sel.id;
      box.querySelectorAll(`[data-${attr}]`).forEach(el => {
        if (el.dataset[attr] !== value) return;
        if (!el.classList.contains('bomcCell')) { el.closest('tr')?.classList.add('is-on'); return; }
        if (el.dataset.group !== sel.group) return;
        el.classList.add('is-on');
        el.setAttribute('aria-pressed', 'true');
      });
    }
    function select(next) {
      view.selected = next;
      if (view.selected?.kind !== 'ruleForm') view.draft = null;
      syncSelection();
      renderDetail();
    }

    /* ---------- olaylar ---------- */
    overlay.addEventListener('error', event => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement) || !img.matches('.bomcThumb,.bomcHero')) return;
      const span = document.createElement('span');
      span.className = img.className + ' is-empty';
      span.setAttribute('aria-hidden', 'true');
      span.innerHTML = '<svg class="ic"><use href="#i-tag"/></svg>';
      img.replaceWith(span);
    }, true);
    let queryTimer = 0;
    overlay.addEventListener('input', event => {
      const target = event.target;
      if (target.matches('[data-query]')) {
        clearTimeout(queryTimer);
        queryTimer = setTimeout(() => { view.query = target.value; renderMain(); }, 120);
      } else if (target.matches('[data-rule-code]') && view.draft) {
        view.draft.code = target.value;
        const item = view.matrix.items.find(entry => E.ruleKey(entry.code) === E.ruleKey(target.value));
        view.draft.name = item ? item.name : view.draft.name;
        refreshDraftHints();
      }
    });
    overlay.addEventListener('change', event => {
      const target = event.target;
      if (target.matches('[data-group-by]')) {
        prefs.groupBy = target.value;
        if (view.selected && view.selected.kind === 'item') view.selected = { kind: 'item', id: view.selected.id };
        commit();
        renderAll();
      } else if (target.matches('[data-only-issues]')) {
        prefs.onlyIssues = target.checked;
        savePrefs(prefs);
        renderMain();
      } else if (target.matches('[data-rule-toggle]')) {
        const rule = prefs.rules.find(item => item.id === target.dataset.ruleToggle);
        if (rule) rule.enabled = target.checked;
        commit();
        renderAll();
      } else if (view.draft && target.matches('[data-rule-field]')) {
        view.draft.field = target.value;
        view.draft.values = [];
        $('[data-rule-values]').innerHTML = renderValueList();
        refreshDraftHints();
      } else if (view.draft && target.matches('[data-rule-value]')) {
        const value = target.dataset.ruleValue;
        const key = E.ruleKey(value);
        view.draft.values = view.draft.values.filter(item => E.ruleKey(item) !== key);
        if (target.checked) view.draft.values.push(value);
        refreshDraftHints();
      } else if (view.draft && target.name === 'bomcRuleType') {
        view.draft.type = target.value;
        refreshDraftHints();
      }
    });
    overlay.addEventListener('submit', event => {
      if (!event.target.matches('[data-rule-form]')) return;
      event.preventDefault();
      saveDraft();
    });
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Enter' && event.target.matches('[data-rule-extra]')) { event.preventDefault(); $('[data-add-value]')?.click(); }
    });
    overlay.addEventListener('click', event => {
      const el = event.target.closest('button');
      if (!el || !overlay.contains(el)) return;
      const d = el.dataset;
      if (d.view) {
        prefs.view = d.view;
        savePrefs(prefs);
        renderHeader();
        renderMain();
      } else if (d.kpi) {
        const target = { items: ['items', false], 'items-issues': ['items', true], 'models-issues': ['models', true], rules: ['rules', false], 'no-bom': ['models', false] }[d.kpi];
        if (!target) return;
        [prefs.view, prefs.onlyIssues] = target;
        $('[data-only-issues]').checked = prefs.onlyIssues;
        savePrefs(prefs);
        renderHeader();
        renderMain();
      } else if (d.moreItems != null) {
        view.itemRowLimit += ITEM_ROW_STEP;
        renderMain();
      } else if (d.item != null) select({ kind: 'item', id: d.item, group: d.group != null ? d.group : undefined });
      else if (d.model != null) select({ kind: 'model', plmId: d.model });
      else if (d.rule != null) select({ kind: 'rule', id: d.rule });
      else if (d.ruleNew != null) startDraft({ itemId: d.ruleNew });
      else if (d.ruleEdit != null) { const entry = ruleById(d.ruleEdit); if (entry) startDraft({ rule: entry.rule }); }
      else if (d.ruleDelete != null) deleteRule(d.ruleDelete);
      else if (d.ruleCancel != null) select(view.draft && view.draft.id ? { kind: 'rule', id: view.draft.id } : null);
      else if (d.addValue != null && view.draft) {
        const input = $('[data-rule-extra]');
        const value = String(input && input.value || '').replace(/\s+/g, ' ').trim();
        if (!value) return;
        if (!view.draft.values.some(item => E.ruleKey(item) === E.ruleKey(value))) view.draft.values.push(value);
        input.value = '';
        $('[data-rule-values]').innerHTML = renderValueList();
        refreshDraftHints();
      } else if (d.mark != null) {
        const key = d.mark, value = d.markValue;
        if (value) prefs.marks[key] = value; else delete prefs.marks[key];
        commit();
        renderAll();
      } else if (d.expand != null) {
        if (view.expanded.has(d.expand)) view.expanded.delete(d.expand); else view.expanded.add(d.expand);
        renderDetail();
      } else if (d.openBom != null) {
        window.BLPlmBom?.openForPlm?.(d.openBom, labelOf(d.openBom), { moduleId: 'cp' });
      }
    });

    /* ---------- yükleme ---------- */
    renderAll();
    const ids = base.map(model => model.plmId);
    if (!ids.length) {
      view.error = L('Kapsamdaki satırlarda PLM ID yok.', 'Rows in scope have no PLM ID.');
      renderAll();
      return { close };
    }
    fetchEntries(ids).then(bom => {
      if (!overlay.isConnected) return;
      view.models = base.map(model => {
        const stored = bom.get(model.plmId);
        // Kaydı olmayan model 'missing'dir; eski (yalnız baskı içeren) kayıt 'partial'.
        return { ...model, bom: stored && stored.bom ? stored.bom : { status: 'missing', components: [] } };
      });
      view.byId = new Map(view.models.map(model => [model.plmId, model]));
      compute();
      renderAll();
    }).catch(error => {
      if (!overlay.isConnected) return;
      view.error = L('BOM verisi okunamadı: ', 'BOM data could not be read: ') + String(error && error.message || error);
      renderAll();
    });
    return { close };
  }

  window.BLBomControl = { open, PREF_KEY, DIMENSIONS };
})();
