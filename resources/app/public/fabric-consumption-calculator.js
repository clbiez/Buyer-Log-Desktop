(() => {
  'use strict';

  /* Sarfiyat Hesaplama: birden çok yüzen hesap penceresi + kıyas penceresi +
     alt şeritte (dock) açık hesaplar. Hesap motoru fabric-consumption-engine.js;
     bu dosya yalnız girdi, PLM/Excel okuma ve çizimdir. Hiçbir şey kaydedilmez:
     pencereler kapanınca ya da sayfa yenilenince hesaplar gider. */
  const engine = window.BLFabricConsumptionEngine;
  const en = () => document.documentElement.lang === 'en';
  const T = (tr, english) => (en() ? english : tr);
  const LINE_IDS = ['main', 'rib', 'bag'];
  const DEFAULT_WIDTH = { main: 1.80, rib: 1.20, bag: 1.80 };
  const MAX_WINDOWS = 8;
  const calcs = [];
  let seq = 0;
  let stack = 0;
  let compare = null;
  let dock = null;
  let opener = null;

  const lineLabel = id => ({
    main: T('Ana kumaş', 'Main fabric'),
    rib: T('Ribana', 'Rib'),
    bag: T('Cep torbası', 'Pocket bag'),
  })[id];
  const familyLabel = family => (family === 'top' ? T('Üst', 'Top') : family === 'bottom' ? T('Alt', 'Bottom') : '—');
  let numberFormats = {};
  function fmt(value, digits = 0) {
    if (value == null || !Number.isFinite(value)) return '—';
    const key = `${en() ? 'en' : 'tr'}:${digits}`;
    numberFormats[key] ||= new Intl.NumberFormat(en() ? 'en-GB' : 'tr-TR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    return numberFormats[key].format(value);
  }
  // Giriş kutusu: gruplama yok (1.000 gramaj "1" okunmasın), ondalık ayıracı dile göre.
  const inputValue = value => (value == null ? '' : String(value).replace('.', en() ? '.' : ','));
  function parseNumber(text) {
    const value = String(text == null ? '' : text).trim().replace(',', '.');
    if (!value) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  const h = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const icon = id => `<svg class="ic" aria-hidden="true"><use href="#${id}"/></svg>`;
  function iconButton(id, action, label) {
    const button = h('button', 'tbtn fccIcon');
    button.type = 'button';
    button.dataset.action = action;
    button.innerHTML = icon(id);
    button.title = label;
    button.setAttribute('aria-label', label);
    return button;
  }

  /* ---------- durum ---------- */
  function emptyLine(id) {
    return { gsm: null, widthM: DEFAULT_WIDTH[id], fire: engine.CONSTANTS.defaultFire, extraGrams: null, name: '', source: { gsm: '', widthM: 'default', fire: 'default' } };
  }
  const emptyBlock = () => ({ state: 'idle', chart: null, name: '', key: '' });
  function newCalc(seed = {}) {
    seq += 1;
    return {
      id: seq,
      letter: String.fromCharCode(65 + ((seq - 1) % 26)),
      // plmId: yüklü verinin modeli (başlık, kıyas); plmInput: kutuya yazılan.
      plmId: String(seed.plmId || ''),
      plmInput: String(seed.plmInput ?? seed.plmId ?? ''),
      modelName: String(seed.modelName || ''),
      namePlmId: String(seed.namePlmId ?? seed.plmId ?? ''),
      // styleId: yalnız sunucunun doğruladığı eşleşme (takım yanıtındaki parça dahil).
      styleId: String(seed.styleId || ''),
      chart: null,
      chartSource: '',
      // Blok kalıp ölçüsü: model ölçüsü yoksa ya da hesapta eksik kalırsa istenir.
      block: emptyBlock(),
      // Takım kodundan açılan parça: { plmId, name, count } (kıyasta takım toplamı).
      setGroup: seed.setGroup || null,
      fabrics: [],
      family: '',
      familyAuto: false,
      assortment: {},
      assortmentIsDefault: true,
      structure: { ribSeparate: false, bagSeparate: false, layered: false, patternMatching: false },
      lines: Object.fromEntries(LINE_IDS.map(id => [id, emptyLine(id)])),
      status: { kind: '', message: null },
      busy: false,
      inCompare: false,
      ui: null,
    };
  }
  function cloneCalc(source) {
    const copy = newCalc(source);
    Object.assign(copy, {
      styleId: source.styleId,
      chart: source.chart,
      chartSource: source.chartSource,
      block: { ...source.block },
      // Çoğaltılan pencere takım toplamına girmez (aynı parça iki kez sayılmasın).
      setGroup: null,
      fabrics: source.fabrics,
      family: source.family,
      familyAuto: source.familyAuto,
      assortment: { ...source.assortment },
      assortmentIsDefault: source.assortmentIsDefault,
      structure: { ...source.structure },
      lines: Object.fromEntries(LINE_IDS.map(id => [id, { ...source.lines[id], source: { ...source.lines[id].source } }])),
      inCompare: source.inCompare,
    });
    return copy;
  }
  const plmKey = value => String(value == null ? '' : value).trim().replace(/^0+(?=\d)/, '');
  const title = calc => calc.modelName || (calc.plmId ? `PLM ${calc.plmId}` : T(`Hesap ${calc.letter}`, `Calculation ${calc.letter}`));
  const M = (tr, en) => ({ tr, en });

  function compute(calc) {
    if (!calc.chart) return { ok: false, error: 'noChart' };
    return engine.estimate({
      chart: calc.chart,
      chartSource: calc.chartSource === 'block' ? 'block' : '',
      blockChart: calc.chartSource !== 'block' && calc.block.state === 'ready' ? calc.block.chart : null,
      family: calc.family,
      assortment: calc.assortment,
      assortmentIsDefault: calc.assortmentIsDefault,
      structure: calc.structure,
      lines: Object.fromEntries(LINE_IDS.map(id => [id, {
        gsm: calc.lines[id].gsm, widthM: calc.lines[id].widthM, fire: calc.lines[id].fire, extraGrams: calc.lines[id].extraGrams || 0,
      }])),
    });
  }

  function setChart(calc, rawChart, source) {
    const chart = engine.normalizeChart(rawChart);
    calc.chart = chart;
    calc.chartSource = source;
    const family = engine.detectFamily(chart);
    calc.family = family || calc.family || '';
    calc.familyAuto = Boolean(family);
    calc.assortment = engine.defaultAssortment(chart);
    calc.assortmentIsDefault = true;
  }
  function applyFabrics(calc, fabrics) {
    calc.fabrics = Array.isArray(fabrics) ? fabrics : [];
    for (const id of LINE_IDS) {
      const fabric = calc.fabrics.find(item => item.role === id);
      if (id !== 'main') calc.structure[`${id === 'rib' ? 'rib' : 'bag'}Separate`] = Boolean(fabric);
      const line = calc.lines[id];
      if (!fabric) {
        if (line.source.gsm === 'plm') { line.gsm = null; line.source.gsm = ''; line.name = ''; }
        if (line.source.widthM === 'plm') { line.widthM = DEFAULT_WIDTH[id]; line.source.widthM = 'default'; }
        continue;
      }
      line.name = [fabric.categoryName, fabric.usage].filter(Boolean).join(' · ');
      line.gsm = fabric.gsm;
      line.source.gsm = fabric.gsm ? 'plm' : '';
      // En PLM kumaş kütüphanesinden (cm); yoksa varsayılan kalır ya da geri gelir.
      if (fabric.widthM) {
        line.widthM = fabric.widthM;
        line.source.widthM = 'plm';
      } else if (line.source.widthM === 'plm') {
        line.widthM = DEFAULT_WIDTH[id];
        line.source.widthM = 'default';
      }
    }
  }

  /* Yeni model yüklenince önceki modelin adı ve PLM kumaşları taşınmaz;
     başlık ve kıyas her zaman yüklü verinin modelini gösterir. */
  function setIdentity(calc, plmId, modelName = '') {
    const id = String(plmId || '').trim();
    if (plmKey(id) !== plmKey(calc.plmId)) {
      calc.styleId = '';
      calc.block = emptyBlock();
      calc.setGroup = null;
      applyFabrics(calc, []);
    }
    calc.plmId = id;
    calc.plmInput = id;
    if (plmKey(calc.namePlmId) !== plmKey(id)) {
      calc.modelName = modelName || '';
      calc.namePlmId = modelName ? id : '';
    } else if (!calc.modelName && modelName) {
      calc.modelName = modelName;
    }
  }

  /* ---------- PLM ve Excel ---------- */
  function plmErrorText(code, fallback) {
    switch (code) {
      case 'PLM_NOT_FOUND': return M('Model PLM listesinde bulunamadı.', 'The model was not found in the PLM list.');
      case 'VALIDATION_ERROR': return M('Geçerli bir PLM ID girin.', 'Enter a valid PLM ID.');
      case 'CORENECTUM_API_TOKEN_REQUIRED':
      case 'CORENECTUM_API_TOKEN_INVALID': return M('PLM oturumu hazır değil; kurumsal oturum yenilenince tekrar deneyin.', 'The PLM session is not ready; try again once the corporate sign-in refreshes.');
      case 'CORENECTUM_API_TIMEOUT':
      case 'CORENECTUM_API_NETWORK_ERROR': return M('PLM’e ulaşılamadı. VPN veya kurumsal ağ bağlantısını kontrol edin.', 'PLM could not be reached. Check the VPN or corporate network connection.');
      case 'PLM_BOM_STYLE_MISMATCH':
      case 'PLM_STYLE_MISMATCH': return M('PLM başka bir modelin verisini döndürdü; hesap yapılmadı.', 'PLM returned another model’s data; nothing was calculated.');
      case 'PLM_STYLE_NOT_FOUND': return M('Model PLM listesinde bulunamadı.', 'The model was not found in the PLM list.');
      case 'PLM_STYLE_AMBIGUOUS': return M('PLM ID birden çok modele eşleşti; otomatik seçim yapılmadı.', 'The PLM ID matched several models; none was chosen automatically.');
      default: {
        const suffix = code ? ` (${code})` : fallback ? ` (${fallback})` : '';
        return M(`PLM verisi alınamadı${suffix}`, `PLM data could not be retrieved${suffix}`);
      }
    }
  }
  const postJson = (url, body) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(window.BL_CLIENT_ID ? { 'X-Client-Id': window.BL_CLIENT_ID } : {}) },
    body: JSON.stringify(body),
  });
  const chartCounts = calc => M(`${calc.chart.poms.length} ölçü, ${calc.chart.sizes.length} beden`, `${calc.chart.poms.length} measurements, ${calc.chart.sizes.length} sizes`);
  const blockLabel = calc => (calc.block.name ? ` (${calc.block.name})` : '');
  function useBlockChart(calc) {
    setChart(calc, calc.block.chart, 'block');
    const counts = chartCounts(calc);
    setStatus(calc, 'warn', M(`Model ölçü tablosu yok · blok kalıp ölçüsü kullanılıyor${blockLabel(calc)} · ${counts.tr}`, `No style measurement chart · using the block pattern measurements${blockLabel(calc)} · ${counts.en}`));
  }

  async function fetchPlm(calc) {
    if (calc.busy) return;
    const plmId = calc.plmInput.trim();
    if (!plmId) return setStatus(calc, 'error', M('Önce PLM ID girin.', 'Enter a PLM ID first.'));
    if (!window.SERVER_BACKED) return setStatus(calc, 'error', M('PLM bağlantısı için Buyer Log sunucusu gerekli.', 'The Buyer Log server is required for the PLM connection.'));
    calc.busy = true;
    let next = '';
    setStatus(calc, 'busy', M('PLM’den ölçü tablosu ve kumaşlar alınıyor…', 'Getting the measurement chart and fabrics from PLM…'));
    try {
      // Aynı model yeniden istenince doğrulanmış styleId gider; sunucu yine PLM koduyla eşleştirir.
      const styleId = plmKey(plmId) === plmKey(calc.plmId) ? calc.styleId : '';
      const response = await postJson('/api/fabric-consumption/plm-inputs', { plmId, ...(styleId ? { styleId } : {}) });
      const data = await response.json().catch(() => ({}));
      if (!calcs.includes(calc)) return;
      if (!response.ok) { setStatus(calc, 'error', plmErrorText(data.code, data.error)); return; }
      if (data.kind === 'set') {
        // Takımdan açılan parça yine takım dönerse ikinci kez açılmaz (döngü yok).
        if (calc.setGroup && plmKey(plmId) === plmKey(calc.plmId)) { setStatus(calc, 'error', M('Takım parçası PLM’de yine takım kodu olarak görünüyor; açılmadı.', 'The set piece shows up as a set code again in PLM; it was not opened.')); return; }
        next = openSet(calc, data) ? 'fetch' : '';
        return;
      }
      setIdentity(calc, String(data.plmId || plmId), data.styleName);
      if (String(data.styleId || '') !== calc.styleId) calc.block = emptyBlock();
      calc.styleId = String(data.styleId || '');
      applyFabrics(calc, data.fabrics);
      if (data.chart) {
        setChart(calc, data.chart, 'plm');
        const counts = chartCounts(calc);
        setStatus(calc, 'ok', M(`PLM’den alındı · ${counts.tr}`, `Taken from PLM · ${counts.en}`));
      } else if (calc.block.state === 'ready') {
        useBlockChart(calc);
      } else {
        calc.chart = null;
        calc.chartSource = '';
        next = 'block';
      }
    } catch (error) {
      if (calcs.includes(calc)) setStatus(calc, 'error', plmErrorText('', error && error.message));
    } finally {
      calc.busy = false;
      if (calcs.includes(calc)) {
        rebuild(calc);
        if (next === 'fetch') void fetchPlm(calc);
        if (next === 'block') void loadBlock(calc);
      }
    }
  }

  /* Takım kodu: ölçü ve BOM parçalardadır. Bu pencere ilk parçayı, yeni
     pencereler diğer parçaları açar; hepsi kıyasa girer ve kıyasta takım
     toplamı görünür. Açılmış parça penceresi yenisini açtırmaz. */
  function openSet(calc, data) {
    const children = Array.isArray(data.children) ? data.children.filter(child => child && child.plmId) : [];
    if (!children.length) return false;
    const group = { plmId: String(data.plmId || ''), name: String(data.styleName || ''), count: children.length };
    const [first, ...rest] = children;
    setIdentity(calc, String(first.plmId), first.styleName);
    calc.styleId = String(first.styleId || '');
    calc.setGroup = group;
    calc.inCompare = true;
    calc.chart = null;
    calc.chartSource = '';
    let skipped = 0;
    for (const child of rest) {
      const existing = calcs.find(item => plmKey(item.plmId) === plmKey(child.plmId));
      if (existing) {
        existing.setGroup = group;
        existing.inCompare = true;
        continue;
      }
      if (calcs.length >= MAX_WINDOWS) { skipped += 1; continue; }
      const part = newCalc({ plmId: child.plmId, modelName: child.styleName, styleId: child.styleId, setGroup: group });
      part.inCompare = true;
      openCalc(part, { fetch: true });
    }
    setStatus(calc, 'busy', M(`Takım kodu ${group.plmId}: ${children.length} parça ayrı pencerelerde açılıyor…`, `Set code ${group.plmId}: opening ${children.length} pieces in separate windows…`));
    if (skipped) window.showToast?.(T(`${skipped} parça açılmadı: en fazla ${MAX_WINDOWS} hesap açık olabilir.`, `${skipped} pieces were not opened: at most ${MAX_WINDOWS} calculations can be open.`));
    if (calcs.filter(item => item.inCompare).length >= 2) openCompare();
    refreshAll();
    return true;
  }

  /* Blok kalıp ölçüsü (yedek). Model tablosu yoksa tablonun yerine geçer;
     varsa motor yalnız eksik kalan hücreleri ondan doldurur. Pencere başına
     ve model başına bir kez istenir. */
  async function loadBlock(calc) {
    if (calc.block.state !== 'idle' || !calc.styleId || !calc.plmId || !window.SERVER_BACKED) return;
    const key = `${plmKey(calc.plmId)}:${calc.styleId}`;
    const replace = !calc.chart;
    calc.block = { ...emptyBlock(), state: 'loading', key };
    if (replace) setStatus(calc, 'busy', M('PLM’de model ölçü tablosu yok; blok kalıp ölçüsü aranıyor…', 'PLM has no style measurement chart; looking up the block pattern measurements…'));
    else update(calc);
    const noChart = M('PLM’de bu model için ne ölçü tablosu ne de blok kalıp ölçüsü var. Takım koduysa parçaların PLM ID’lerini girin; ya da PLM Excel ölçü dışa aktarımını seçin.', 'PLM has neither a measurement chart nor block pattern measurements for this model. For a set code, enter the pieces’ PLM IDs, or choose the PLM measurement Excel export.');
    try {
      const response = await postJson('/api/fabric-consumption/block-chart', { plmId: calc.plmId, styleId: calc.styleId });
      const data = await response.json().catch(() => ({}));
      if (!calcs.includes(calc) || calc.block.key !== key) return;
      if (!response.ok) {
        calc.block = { ...emptyBlock(), state: 'error', key };
        if (replace) setStatus(calc, 'error', plmErrorText(data.code, data.error));
        return;
      }
      const name = String((data.block && (data.block.name || data.block.id)) || '');
      if (!data.chart) {
        calc.block = { ...emptyBlock(), state: 'none', name, key };
        if (replace) setStatus(calc, 'error', noChart);
        return;
      }
      calc.block = { state: 'ready', chart: engine.normalizeChart(data.chart), name, key };
      if (!calc.chart) useBlockChart(calc);
    } catch (error) {
      if (calcs.includes(calc) && calc.block.key === key) {
        calc.block = { ...emptyBlock(), state: 'error', key };
        if (replace) setStatus(calc, 'error', plmErrorText('', error && error.message));
      }
    } finally {
      if (calcs.includes(calc)) rebuild(calc);
    }
  }
  function sheetRows(sheet) {
    const rows = [];
    for (const [address, cell] of Object.entries(sheet || {})) {
      if (address[0] === '!') continue;
      const match = /^([A-Z]+)(\d+)$/.exec(address);
      if (!match) continue;
      let column = 0;
      for (const char of match[1]) column = column * 26 + char.charCodeAt(0) - 64;
      const index = Number(match[2]) - 1;
      (rows[index] ||= [])[column - 1] = cell && cell.v;
    }
    return Array.from(rows, row => Array.from(row || [], value => value));
  }
  async function readExcel(calc, file) {
    if (!file) return;
    setStatus(calc, 'busy', M('Excel okunuyor…', 'Reading the Excel file…'));
    try {
      const workbook = await window.BLFileParser.readWorkbook(file);
      const sheet = workbook && workbook.Sheets && workbook.Sheets[workbook.SheetNames[0]];
      const parsed = engine.chartFromSheetRows(sheetRows(sheet));
      if (!parsed.ok) { setStatus(calc, 'error', M('Dosyada PLM ölçü tablosu bulunamadı.', 'No PLM measurement chart was found in the file.')); return; }
      const fileCode = plmKey(parsed.chart.plmCode);
      const target = plmKey(calc.plmInput) || plmKey(calc.plmId);
      if (target && fileCode && fileCode !== target) {
        setStatus(calc, 'error', M(`Dosya başka bir modele ait (PLM ${fileCode}); hesap değişmedi.`, `The file belongs to another model (PLM ${fileCode}); the calculation is unchanged.`));
        return;
      }
      setIdentity(calc, fileCode || calc.plmInput.trim() || calc.plmId, parsed.chart.styleName);
      setChart(calc, parsed.chart, 'file');
      setStatus(calc, 'ok', M(`Excel’den alındı · ${calc.chart.poms.length} ölçü, ${calc.chart.sizes.length} beden`, `Taken from Excel · ${calc.chart.poms.length} measurements, ${calc.chart.sizes.length} sizes`));
    } catch (error) {
      setStatus(calc, 'error', M('Excel okunamadı.', 'The Excel file could not be read.'));
      console.warn('Fabric consumption Excel:', error);
    } finally {
      if (calcs.includes(calc)) rebuild(calc);
    }
  }
  function setStatus(calc, kind, message) {
    calc.status = { kind, message: message || null };
    const node = calc.ui && calc.ui.status;
    if (!node) return;
    // Dil değişince rebuild aynı mesajı etkin dilde yeniden yazar.
    const text = message ? T(message.tr, message.en) : '';
    node.textContent = text;
    node.dataset.kind = kind;
    node.hidden = !text;
  }

  /* ---------- pencere ---------- */
  /* Ekrana sığdıkça pencereler sağdan sola yan yana dizilir (kıyas için
     ikisi aynı anda görünür); sığmayanlar kademeli üst üste gelir. */
  function cascade(index) {
    const width = Math.min(460, window.innerWidth - 16);
    const gap = 12;
    const perRow = Math.max(1, Math.floor((window.innerWidth - 16) / (width + gap)));
    if (index < perRow) return { x: Math.max(8, window.innerWidth - 16 - (index + 1) * width - index * gap), y: 64 };
    const step = index - perRow + 1;
    return { x: Math.max(8, window.innerWidth - width - 16 - step * 28), y: 64 + step * 28 };
  }
  function bringToFront(panel) {
    stack += 1;
    panel.dataset.stack = String(stack);
    const panels = [...document.querySelectorAll('.fccCalc')].sort((a, b) => Number(a.dataset.stack || 0) - Number(b.dataset.stack || 0));
    // Ortak katman: --ui-z-popover (100) üstünde, modal katmanının (200) altında kalır.
    panels.forEach((node, index) => { node.style.zIndex = String(101 + Math.min(index, 90)); });
  }
  function makeFloating(panel, grip, onEscape) {
    let position = null;
    let drag = null;
    function setPosition(x, y) {
      const bounds = panel.getBoundingClientRect();
      const margin = 8;
      position = {
        x: Math.max(margin, Math.min(x, window.innerWidth - Math.min(bounds.width, window.innerWidth - 2 * margin) - margin)),
        y: Math.max(margin, Math.min(y, window.innerHeight - 48)),
      };
      panel.style.left = `${position.x}px`;
      panel.style.top = `${position.y}px`;
    }
    grip.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      const bounds = panel.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      grip.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    grip.addEventListener('pointermove', event => { if (drag && drag.id === event.pointerId) setPosition(event.clientX - drag.x, event.clientY - drag.y); });
    grip.addEventListener('lostpointercapture', () => { drag = null; });
    grip.addEventListener('keydown', event => {
      const moves = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };
      if (!moves[event.key]) return;
      event.preventDefault();
      event.stopPropagation();
      const bounds = position || panel.getBoundingClientRect();
      setPosition(bounds.x + moves[event.key][0], bounds.y + moves[event.key][1]);
    });
    panel.addEventListener('pointerdown', () => bringToFront(panel), true);
    panel.addEventListener('focusin', () => bringToFront(panel));
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    });
    return { setPosition, keepInView: () => { const bounds = position || panel.getBoundingClientRect(); setPosition(bounds.x, bounds.y); } };
  }

  function mount(calc, index) {
    const panel = h('section', 'fccCalc');
    panel.dataset.uiMigrated = 'fabric-consumption';
    panel.setAttribute('data-no-i18n', '');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'false');
    const titleId = `fccTitle${calc.id}`;
    panel.setAttribute('aria-labelledby', titleId);
    panel.tabIndex = -1;
    const head = h('header', 'fccCalcHead');
    head.setAttribute('data-bl-choicebar', ''); // ortak basılı görünüm: kıyas düğmesi
    const tag = h('span', 'fccTag', calc.letter);
    tag.setAttribute('aria-hidden', 'true');
    const grip = h('h2', 'fccGrip');
    grip.id = titleId;
    grip.tabIndex = 0;
    const compareButton = iconButton('i-table', 'compare', '');
    const duplicate = iconButton('i-copy-plus', 'duplicate', '');
    const minimize = iconButton('i-chevron-down', 'minimize', '');
    const close = iconButton('i-x', 'close', '');
    head.append(tag, grip, compareButton, duplicate, minimize, close);
    const body = h('div', 'fccBody');
    panel.append(head, body);
    const floating = makeFloating(panel, grip, () => setHidden(calc, true));
    calc.ui = { panel, grip, body, compareButton, duplicate, minimize, close, floating, status: null, result: null };
    head.addEventListener('click', event => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      if (action === 'compare') { calc.inCompare = !calc.inCompare; refreshAll(); }
      if (action === 'duplicate') openCalc(cloneCalc(calc));
      if (action === 'minimize') setHidden(calc, true);
      if (action === 'close') closeCalc(calc);
    });
    document.body.append(panel);
    const start = cascade(index);
    floating.setPosition(start.x, start.y);
    bringToFront(panel);
    rebuild(calc);
    window.BLMotionPlus?.play('overlay', panel);
  }

  function setHidden(calc, hidden) {
    calc.ui.panel.hidden = hidden;
    if (!hidden) {
      bringToFront(calc.ui.panel);
      calc.ui.floating.keepInView();
      window.BLMotionPlus?.play('overlay', calc.ui.panel);
      calc.ui.grip.focus({ preventScroll: true });
    }
    renderDock();
    renderCompare();
  }
  function closeCalc(calc) {
    const index = calcs.indexOf(calc);
    if (index >= 0) calcs.splice(index, 1);
    calc.ui?.panel.remove();
    calc.ui = null;
    if (!calcs.length) closeCompare();
    refreshAll();
    if (!calcs.length) {
      dock?.remove();
      dock = null;
      if (opener?.getClientRects().length) opener.focus({ preventScroll: true });
    }
  }

  /* Girdi bölümleri yalnız yapı değişince yeniden kurulur; yazarken yalnız
     sonuç güncellenir, böylece odak ve imleç kaybolmaz. */
  function rebuild(calc) {
    if (!calc.ui) return;
    const { body, grip, compareButton, duplicate, minimize, close } = calc.ui;
    grip.textContent = title(calc);
    grip.title = T('Pencereyi sürükleyin veya ok tuşlarıyla taşıyın', 'Drag the window or move it with the arrow keys');
    const labels = [
      [compareButton, calc.inCompare ? T('Kıyastan çıkar', 'Remove from comparison') : T('Kıyasa ekle', 'Add to comparison')],
      [duplicate, T('Çoğalt', 'Duplicate')],
      [minimize, T('Küçült', 'Minimize')],
      [close, T('Kapat', 'Close')],
    ];
    for (const [button, text] of labels) { button.title = text; button.setAttribute('aria-label', text); }
    compareButton.setAttribute('aria-pressed', String(calc.inCompare));
    body.replaceChildren(sourceSection(calc), ...(calc.chart ? [setupSection(calc), assortmentSection(calc), fabricSection(calc)] : []), resultSection(calc));
    setStatus(calc, calc.status.kind, calc.status.message);
    update(calc);
  }

  function sourceSection(calc) {
    const section = h('section', 'fccSection fccSource');
    const label = h('label', 'fccField');
    label.append(h('span', '', T('PLM ID', 'PLM ID')));
    const input = h('input');
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.value = calc.plmInput;
    input.addEventListener('input', () => { calc.plmInput = input.value; });
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void fetchPlm(calc); } });
    label.append(input);
    const fetchButton = h('button', 'tbtn');
    fetchButton.type = 'button';
    fetchButton.innerHTML = icon('i-reload');
    fetchButton.append(h('span', '', T('PLM’den al', 'Get from PLM')));
    fetchButton.disabled = calc.busy;
    if (calc.busy) fetchButton.setAttribute('aria-busy', 'true');
    fetchButton.addEventListener('click', () => void fetchPlm(calc));
    const file = h('label', 'tbtn fccFile');
    file.innerHTML = icon('i-file-import');
    file.append(h('span', '', T('Excel ölçü tablosu', 'Measurement Excel')));
    file.title = T('PLM bağlantısı yokken: PLM “Measurement Information” Excel dışa aktarımı', 'Without a PLM connection: the PLM “Measurement Information” Excel export');
    const fileInput = h('input');
    fileInput.type = 'file';
    fileInput.accept = '.xlsx';
    fileInput.hidden = true;
    fileInput.addEventListener('change', () => { void readExcel(calc, fileInput.files && fileInput.files[0]); fileInput.value = ''; });
    file.append(fileInput);
    const status = h('p', 'fccStatus');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    calc.ui.status = status;
    section.append(label, fetchButton, file, status);
    return section;
  }

  function setupSection(calc) {
    const section = h('section', 'fccSection fccSetup');
    const family = h('label', 'fccField');
    family.append(h('span', '', T('Ürün', 'Product')));
    const select = h('select');
    select.append(new Option(T('Seçin', 'Choose'), ''), new Option(familyLabel('top'), 'top'), new Option(familyLabel('bottom'), 'bottom'));
    select.value = calc.family;
    select.addEventListener('change', () => { calc.family = select.value; calc.familyAuto = false; rebuild(calc); });
    family.append(select);
    if (calc.familyAuto) family.append(h('small', 'fccSrc', T('ölçülerden', 'from measurements')));
    const checks = h('div', 'fccChecks');
    const options = [
      ['ribSeparate', T('Ribana ayrı kumaş', 'Separate rib fabric')],
      ['bagSeparate', T('Cep torbası ayrı kumaş', 'Separate pocket-bag fabric')],
      ...(calc.family === 'top' ? [['layered', T('Katmanlı kol', 'Layered sleeve')]] : []),
      ['patternMatching', T('Desen eşleştirme (çizgili/kareli)', 'Pattern matching (stripes/checks)')],
    ];
    for (const [key, text] of options) {
      const item = h('label', 'fccCheck');
      const box = h('input');
      box.type = 'checkbox';
      box.checked = Boolean(calc.structure[key]);
      box.addEventListener('change', () => { calc.structure[key] = box.checked; rebuild(calc); });
      item.append(box, h('span', '', text));
      checks.append(item);
    }
    section.append(family, checks);
    return section;
  }

  function assortmentSection(calc) {
    const section = h('section', 'fccSection');
    const head = h('div', 'fccSectionHead');
    head.append(h('h3', '', T('Asorti (pastaldaki adet)', 'Assortment (garments in the marker)')));
    const badge = h('span', 'fccBadge', T('varsayılan', 'default'));
    badge.hidden = !calc.assortmentIsDefault;
    head.append(badge);
    const reset = h('button', 'tbtn fccLink', T('Varsayılana dön', 'Reset to default'));
    reset.type = 'button';
    reset.addEventListener('click', () => { calc.assortment = engine.defaultAssortment(calc.chart); calc.assortmentIsDefault = true; rebuild(calc); });
    head.append(reset);
    const grid = h('div', 'fccSizes');
    for (const size of calc.chart.sizes) {
      const cell = h('label', 'fccSize');
      const name = h('span', size === calc.chart.baseSize ? 'isBase' : '', size);
      if (size === calc.chart.baseSize) name.title = T('Baz beden', 'Base size');
      const input = h('input');
      input.inputMode = 'numeric';
      input.autocomplete = 'off';
      input.value = calc.assortment[size] ? String(calc.assortment[size]) : '';
      input.setAttribute('aria-label', T(`${size} adedi`, `${size} quantity`));
      input.addEventListener('input', () => {
        const count = parseNumber(input.value);
        if (count == null || count === 0) delete calc.assortment[size];
        else calc.assortment[size] = count;
        calc.assortmentIsDefault = false;
        badge.hidden = true;
        update(calc);
      });
      cell.append(name, input);
      grid.append(cell);
    }
    section.append(head, grid);
    return section;
  }

  function fabricSection(calc) {
    const section = h('section', 'fccSection');
    section.append(h('h3', '', T('Kumaşlar', 'Fabrics')));
    const table = h('table', 'miniTable fccLines');
    const headRow = h('tr');
    for (const text of [T('Satır', 'Line'), T('Gramaj g/m²', 'GSM g/m²'), T('En m', 'Width m'), T('Fire', 'Waste'), T('Ek g', 'Extra g')]) {
      const th = h('th', '', text);
      th.scope = 'col';
      headRow.append(th);
    }
    const thead = h('thead');
    thead.append(headRow);
    const tbody = h('tbody');
    const fields = ['gsm', 'widthM', 'fire', 'extraGrams'];
    for (const id of LINE_IDS) {
      if (id === 'rib' && !calc.structure.ribSeparate) continue;
      if (id === 'bag' && !calc.structure.bagSeparate) continue;
      const line = calc.lines[id];
      const row = h('tr');
      const name = h('th', '', lineLabel(id));
      name.scope = 'row';
      if (line.name) name.append(h('small', '', line.name));
      row.append(name);
      for (const key of fields) {
        const cell = h('td');
        const input = h('input');
        input.inputMode = 'decimal';
        input.autocomplete = 'off';
        input.value = inputValue(line[key]);
        input.setAttribute('aria-label', `${lineLabel(id)} · ${headRow.children[fields.indexOf(key) + 1].textContent}`);
        input.addEventListener('input', () => {
          line[key] = parseNumber(input.value);
          if (line.source[key] !== undefined) { line.source[key] = 'manual'; source.textContent = ''; }
          update(calc);
        });
        cell.append(input);
        const origin = line.source[key];
        const source = h('small', 'fccSrc', origin === 'plm' ? 'PLM' : origin === 'default' ? T('varsayılan', 'default') : '');
        cell.append(source);
        row.append(cell);
      }
      tbody.append(row);
    }
    table.append(thead, tbody);
    section.append(table);
    const others = calc.fabrics.filter(item => item.role === 'other');
    if (others.length) {
      const note = h('p', 'fccHint');
      note.textContent = T(
        `BOM’daki diğer kumaşlar: ${others.map(item => [item.usage || item.name, item.gsm ? `${item.gsm} g/m²` : ''].filter(Boolean).join(' ')).join('; ')}. Küçük kalemleri ilgili satırın “Ek g” alanına yazın.`,
        `Other BOM fabrics: ${others.map(item => [item.usage || item.name, item.gsm ? `${item.gsm} g/m²` : ''].filter(Boolean).join(' ')).join('; ')}. Enter small items in the line’s “Extra g” field.`,
      );
      section.append(note);
    }
    const unknown = calc.fabrics.filter(item => !item.construction);
    if (unknown.length) {
      const names = unknown.map(item => `${item.name || item.categoryName || item.componentCode || '—'} (${item.typeName || '—'})`).join('; ');
      section.append(h('p', 'fccHint isWarn', T(
        `PLM’de türü tanınmayan kumaş (örme/dokuma değil): ${names}. Tahmin örme kumaş içindir; satırı kontrol edin.`,
        `Fabric with an unrecognised type in PLM (neither knit nor woven): ${names}. The estimate is for knitted fabric; check the line.`,
      )));
    }
    const woven = calc.fabrics.some(item => item.construction === 'woven');
    if (woven) section.append(h('p', 'fccHint isWarn', T('BOM’da dokuma kumaş var; model yalnız örme ile sınandı.', 'The BOM has woven fabric; the model was only tested on knits.')));
    return section;
  }

  function resultSection(calc) {
    const section = h('section', 'fccSection fccResult');
    section.setAttribute('aria-live', 'polite');
    calc.ui.result = section;
    return section;
  }

  function blockNote(calc) {
    switch (calc.block.state) {
      case 'loading': return M(' Blok kalıp ölçüsü aranıyor…', ' Looking up the block pattern measurements…');
      case 'ready': return M(' Blok kalıp ölçüsünde de yok.', ' Not in the block pattern measurements either.');
      case 'none': return M(' Modelin blok kalıp ölçüsü yok.', ' The style has no block pattern measurements.');
      case 'error': return M(' Blok kalıp ölçüsü alınamadı.', ' The block pattern measurements could not be retrieved.');
      default: return M('', '');
    }
  }
  function errorText(result, calc) {
    switch (result.error) {
      case 'noChart': return T('Ölçü tablosunu PLM’den alın ya da PLM Excel ölçü dışa aktarımını seçin.', 'Get the measurement chart from PLM or choose the PLM measurement Excel export.');
      case 'family': return T('Ürünün üst mü alt mı olduğunu seçin.', 'Choose whether the product is a top or a bottom.');
      case 'assortment': return T('Asortiye en az bir beden için tam sayı adet girin.', 'Enter a whole-number quantity for at least one size.');
      case 'assortmentSize': return T(`Ölçü tablosunda olmayan beden: ${result.unknownSizes.join(', ')}`, `Size not in the measurement chart: ${result.unknownSizes.join(', ')}`);
      case 'missingMeasurements': {
        const list = result.missing.slice(0, 6).map(item => `${item.code} (${item.size})`).join(', ');
        const more = result.missing.length > 6 ? ` +${result.missing.length - 6}` : '';
        const note = calc.chartSource === 'block' ? M('', '') : blockNote(calc);
        return T(`Ölçü tablosunda eksik ölçü: ${list}${more}. Eksik ölçü sıfır sayılmaz.${note.tr}`, `Missing measurements in the chart: ${list}${more}. A missing measurement is not counted as zero.${note.en}`);
      }
      case 'unsupportedSleeve': return T(`Bu kol boyu ölçüsü henüz hesaplanmıyor: ${result.codes.join(', ')}. Kol sıfır sayılmadığı için sonuç gösterilmedi.`, `This sleeve-length measurement is not supported yet: ${result.codes.join(', ')}. The sleeve is not counted as zero, so no result is shown.`);
      default: return T('Hesaplanamadı.', 'Could not be calculated.');
    }
  }
  function warningText(item, calc) {
    switch (item.code) {
      case 'blockChart': return T(`Modelin ölçü tablosu yok; blok kalıp ölçüsü kullanıldı${blockLabel(calc)}. Tahmin modeli blok ölçüsüyle sınanmadı; aralık geniş (±%15).`, `The style has no measurement chart; the block pattern measurements were used${blockLabel(calc)}. The estimate model was not tested on block measurements; the range is wide (±15%).`);
      case 'blockFill': return T(`Modelde eksik ölçüler blok kalıptan alındı${blockLabel(calc)}: ${item.detail}. Aralık geniş (±%15).`, `Measurements missing on the style were taken from the block pattern${blockLabel(calc)}: ${item.detail}. The range is wide (±15%).`);
      case 'defaultAssortment': return T('Asorti varsayılan (9y-10y … 14y-15y eşit). Gerçek asortiyi girin; yalnız baz bedenle hesap yaklaşık %15 eksik çıkar.', 'Default assortment (9y-10y … 14y-15y, equal). Enter the real assortment; the base size alone comes out about 15% low.');
      case 'sleeveless': return T('Kolsuz model: sınamada yaklaşık %9 eksik tahmin görüldü.', 'Sleeveless model: estimates ran about 9% low in testing.');
      case 'layered': return T('Katmanlı kol: sınamada yaklaşık %9 fazla tahmin görüldü.', 'Layered sleeve: estimates ran about 9% high in testing.');
      case 'patternMatching': return T('Desen eşleştirme verimi (%74) tek örnekten alındı.', 'The pattern-matching efficiency (74%) comes from a single sample.');
      case 'outsideCalibration': return T('Beden aralığı sınama dışında (çocuk 5y–16y ile sınandı).', 'Size range outside testing (tested on kids 5y–16y).');
      case 'duplicatePom': return T(`Aynı ölçü kodu birden çok satırda (${item.detail}); ilk satır kullanıldı.`, `The same measurement code appears on several rows (${item.detail}); the first row was used.`);
      case 'multipleSleeveLengths': return T(`Birden çok kol boyu ölçüsü (${item.detail}); ${item.used} kullanıldı.`, `Several sleeve-length measurements (${item.detail}); ${item.used} was used.`);
      default: return item.code;
    }
  }

  function update(calc) {
    const section = calc.ui && calc.ui.result;
    if (!section) return;
    const result = compute(calc);
    calc.lastResult = result;
    section.replaceChildren();
    if (!result.ok) {
      section.append(h('p', calc.chart ? 'fccHint isWarn' : 'fccHint', errorText(result, calc)));
      renderDock();
      renderCompare();
      // Eksik ölçü: blok kalıp ölçüsü bir kez istenir; gelince hesap yeniden yapılır.
      if (result.error === 'missingMeasurements' && calc.chartSource !== 'block' && calc.block.state === 'idle') void loadBlock(calc);
      return;
    }
    const total = h('p', 'fccTotal');
    if (result.total == null) {
      total.textContent = T('Toplam için eksik kumaş bilgisini tamamlayın.', 'Complete the missing fabric details for a total.');
    } else {
      total.append(
        h('strong', '', `${fmt(result.total)} ${T('g/adet', 'g/garment')}`),
        h('span', '', ` ${T('aralık', 'range')} ${fmt(result.totalLow)}–${fmt(result.totalHigh)} g · ±${fmt(result.band * 100)}%`),
      );
    }
    const table = h('table', 'miniTable fccOut');
    const head = h('tr');
    for (const text of [T('Satır', 'Line'), T('Net m²', 'Net m²'), T('g/adet', 'g/garment'), T('Aralık', 'Range')]) {
      const th = h('th', '', text);
      th.scope = 'col';
      head.append(th);
    }
    const thead = h('thead');
    thead.append(head);
    const tbody = h('tbody');
    for (const line of result.lines) {
      const row = h('tr');
      const name = h('th', '', lineLabel(line.id));
      name.scope = 'row';
      row.append(name, h('td', '', fmt(line.netM2, 3)));
      if (line.status === 'ok') {
        row.append(h('td', '', fmt(line.grams)), h('td', '', `${fmt(line.low)}–${fmt(line.high)}`));
      } else {
        const problem = { gsm: T('gramaj girin', 'enter GSM'), width: T('en girin', 'enter width'), fire: T('fire girin', 'enter waste') }[line.problem] || '—';
        const cell = h('td', 'isWarn', problem);
        cell.colSpan = 2;
        row.append(cell);
      }
      tbody.append(row);
    }
    table.append(thead, tbody);
    section.append(total, table);
    if (result.warnings.length) {
      const list = h('ul', 'fccWarnings');
      for (const item of result.warnings) list.append(h('li', '', warningText(item, calc)));
      section.append(list);
    }
    section.append(perSizeDetails(calc, result));
    const used = h('details', 'fccDetails');
    used.append(h('summary', '', T(`Kullanılan ölçüler (${result.usedPoms.length})`, `Measurements used (${result.usedPoms.length})`)), h('p', 'fccHint', result.usedPoms.join(', ')));
    section.append(used);
    section.append(h('p', 'fccHint', T(
      'Tahmin modeli: 20 örme çocuk modelinin 24 pastal satırıyla sınandı, ortalama sapma %4,6. Dokuma ve yetişkin beden sınanmadı. Pastal çıkınca pastal sarfiyatı esas alınır.',
      'Estimate model: tested on 24 marker rows from 20 knitted kids’ styles, average deviation 4.6%. Woven fabric and adult sizes were not tested. Once a marker exists, its consumption prevails.',
    )));
    renderDock();
    renderCompare();
  }

  function perSizeDetails(calc, result) {
    const details = h('details', 'fccDetails');
    details.append(h('summary', '', T('Beden bazında g/adet', 'g/garment by size')));
    const ready = result.lines.filter(line => line.status === 'ok');
    if (!ready.length) return details;
    const table = h('table', 'miniTable fccOut');
    const head = h('tr');
    const corner = h('th', '', T('Beden', 'Size'));
    corner.scope = 'col';
    head.append(corner, ...ready.map(line => { const th = h('th', '', lineLabel(line.id)); th.scope = 'col'; return th; }));
    const thead = h('thead');
    thead.append(head);
    const tbody = h('tbody');
    for (const size of calc.chart.sizes) {
      const row = h('tr');
      if (calc.assortment[size]) row.className = 'isSelected';
      const name = h('th', '', size);
      name.scope = 'row';
      row.append(name, ...ready.map(line => h('td', '', fmt(line.perSize[size]))));
      tbody.append(row);
    }
    table.append(thead, tbody);
    details.append(table);
    return details;
  }

  /* ---------- kıyas ve şerit ---------- */
  /* Takım toplamı: kıyastaki parçaların sonuçlarının toplamı. Bir parçada
     hesaplanamayan satır toplamı boş bırakır (eksik sıfır sayılmaz); parçada
     hiç olmayan satır (ör. ribanasız alt) sıfırdır. */
  function setTotals(list) {
    const groups = new Map();
    for (const calc of list) {
      if (!calc.setGroup) continue;
      const key = plmKey(calc.setGroup.plmId);
      if (!groups.has(key)) groups.set(key, { group: calc.setGroup, members: [] });
      groups.get(key).members.push(calc);
    }
    return [...groups.values()].map(({ group, members }) => {
      const results = members.map(calc => calc.lastResult);
      const sum = pick => (results.every(result => result && result.ok && pick(result) != null) ? results.reduce((total, result) => total + pick(result), 0) : null);
      const lines = LINE_IDS.map(id => {
        if (!results.some(result => result && result.ok && result.lines.some(line => line.id === id))) return null;
        const grams = sum(result => {
          const line = result.lines.find(item => item.id === id);
          return !line ? 0 : line.status === 'ok' ? line.grams : null;
        });
        return { id, status: grams == null ? 'needsInput' : 'ok', grams };
      }).filter(Boolean);
      return {
        isSetTotal: true,
        letter: 'Σ',
        setGroup: group,
        members,
        plmId: group.plmId,
        modelName: group.name,
        family: 'set',
        lastResult: { ok: results.every(result => result && result.ok), lines, total: sum(result => result.total), totalLow: sum(result => result.totalLow), totalHigh: sum(result => result.totalHigh) },
      };
    });
  }
  function compareRows(list) {
    const first = list[0] && list[0].lastResult;
    const lineGrams = (result, id) => {
      const line = result && result.ok && result.lines.find(item => item.id === id);
      return line && line.status === 'ok' ? line.grams : null;
    };
    const sets = list.some(calc => calc.setGroup);
    return [
      [T('Model', 'Model'), calc => (calc.isSetTotal ? T(`Takım toplamı${calc.modelName ? ` · ${calc.modelName}` : ''}`, `Set total${calc.modelName ? ` · ${calc.modelName}` : ''}`) : title(calc))],
      ['PLM ID', calc => calc.plmId || '—'],
      ...(sets ? [[T('Takım', 'Set'), calc => (calc.isSetTotal ? T(`${calc.members.length}/${calc.setGroup.count} parça`, `${calc.members.length}/${calc.setGroup.count} pieces`) : calc.setGroup ? calc.setGroup.plmId : '—')]] : []),
      [T('Ürün', 'Product'), calc => (calc.isSetTotal ? T('Takım', 'Set') : familyLabel(calc.family))],
      [T('Pastal adedi', 'Marker garments'), calc => (calc.lastResult && calc.lastResult.ok ? fmt(calc.lastResult.markerCount) : '—')],
      ...LINE_IDS.map(id => [`${lineLabel(id)} g`, calc => fmt(lineGrams(calc.lastResult, id))]),
      [T('Toplam g/adet', 'Total g/garment'), calc => fmt(calc.lastResult && calc.lastResult.ok ? calc.lastResult.total : null)],
      [T('Aralık', 'Range'), calc => (calc.lastResult && calc.lastResult.ok && calc.lastResult.total != null ? `${fmt(calc.lastResult.totalLow)}–${fmt(calc.lastResult.totalHigh)}` : '—')],
      [T(`Fark (${list[0] ? list[0].letter : ''})`, `Difference (${list[0] ? list[0].letter : ''})`), calc => {
        const base = first && first.ok ? first.total : null;
        const value = calc.lastResult && calc.lastResult.ok ? calc.lastResult.total : null;
        if (!base || value == null || calc === list[0] || calc.isSetTotal) return '—';
        const delta = (value / base - 1) * 100;
        return `${delta > 0 ? '+' : ''}${fmt(delta, 1)}%`;
      }],
    ];
  }
  function renderCompare() {
    if (!compare) return;
    const list = calcs.filter(calc => calc.inCompare);
    compare.grip.textContent = T('Sarfiyat kıyası', 'Consumption comparison');
    compare.close.title = T('Kapat', 'Close');
    compare.close.setAttribute('aria-label', T('Kapat', 'Close'));
    if (list.length < 2) {
      compare.body.replaceChildren(h('p', 'fccHint', T('Kıyas için en az iki hesabı pencere başlığındaki tablo düğmesiyle ekleyin.', 'Add at least two calculations with the table button in their window header.')));
      return;
    }
    const columns = [...list, ...setTotals(list)];
    const table = h('table', 'miniTable fccOut');
    const head = h('tr');
    head.append(h('th'), ...columns.map(calc => {
      const th = h('th', '', calc.letter);
      th.scope = 'col';
      if (calc.isSetTotal) th.title = T(`Takım ${calc.plmId} toplamı`, `Set ${calc.plmId} total`);
      return th;
    }));
    const thead = h('thead');
    thead.append(head);
    const tbody = h('tbody');
    for (const [label, value] of compareRows(list)) {
      const row = h('tr');
      const name = h('th', '', label);
      name.scope = 'row';
      row.append(name, ...columns.map(calc => h('td', '', value(calc))));
      tbody.append(row);
    }
    table.append(thead, tbody);
    compare.body.replaceChildren(table);
  }
  function openCompare() {
    if (compare) { compare.panel.hidden = false; bringToFront(compare.panel); renderCompare(); return; }
    const panel = h('section', 'fccCalc fccCompare');
    panel.dataset.uiMigrated = 'fabric-consumption';
    panel.setAttribute('data-no-i18n', '');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'false');
    panel.setAttribute('aria-labelledby', 'fccCompareTitle');
    panel.tabIndex = -1;
    const head = h('header', 'fccCalcHead');
    const grip = h('h2', 'fccGrip');
    grip.id = 'fccCompareTitle';
    grip.tabIndex = 0;
    const close = iconButton('i-x', 'close', '');
    head.append(grip, close);
    const body = h('div', 'fccBody');
    panel.append(head, body);
    document.body.append(panel);
    const floating = makeFloating(panel, grip, () => closeCompare());
    compare = { panel, grip, body, close, floating };
    close.addEventListener('click', closeCompare);
    floating.setPosition(16, 72);
    bringToFront(panel);
    renderCompare();
    window.BLMotionPlus?.play('overlay', panel);
  }
  function closeCompare() {
    compare?.panel.remove();
    compare = null;
    renderDock();
  }
  function renderDock() {
    if (!calcs.length) return;
    if (!dock) {
      dock = h('div', 'fccDock');
      dock.setAttribute('role', 'toolbar');
      dock.setAttribute('data-no-i18n', '');
      document.body.append(dock);
    }
    dock.setAttribute('aria-label', T('Sarfiyat hesapları', 'Consumption calculations'));
    const label = h('span', 'fccDockLabel', T('Sarfiyat', 'Consumption'));
    const chips = calcs.map(calc => {
      const chip = h('button', `tbtn fccChip${calc.ui && calc.ui.panel.hidden ? ' isHidden' : ''}`);
      chip.type = 'button';
      const total = calc.lastResult && calc.lastResult.ok ? calc.lastResult.total : null;
      chip.append(h('span', 'fccTag', calc.letter), h('span', 'fccChipName', title(calc)), h('span', 'fccChipValue', total == null ? '—' : `${fmt(total)} g`));
      chip.title = calc.ui && calc.ui.panel.hidden ? T('Geri getir', 'Restore') : T('Öne getir', 'Bring to front');
      chip.addEventListener('click', () => setHidden(calc, false));
      return chip;
    });
    const add = h('button', 'tbtn');
    add.type = 'button';
    add.innerHTML = icon('i-plus');
    add.append(h('span', '', T('Yeni hesap', 'New calculation')));
    add.disabled = calcs.length >= MAX_WINDOWS;
    add.addEventListener('click', () => openCalc(newCalc()));
    const count = calcs.filter(calc => calc.inCompare).length;
    const compareButton = h('button', 'tbtn');
    compareButton.type = 'button';
    compareButton.innerHTML = icon('i-table');
    compareButton.append(h('span', '', T(`Kıyasla (${count})`, `Compare (${count})`)));
    compareButton.title = count ? '' : T('İşaretli hesap yoksa açık hesapların tümü kıyaslanır', 'With none marked, all open calculations are compared');
    compareButton.addEventListener('click', () => {
      if (!count && calcs.length >= 2) { calcs.forEach(calc => { calc.inCompare = true; }); refreshAll(); }
      openCompare();
    });
    dock.replaceChildren(label, ...chips, add, compareButton);
  }
  function refreshAll() {
    calcs.forEach(rebuild);
    renderDock();
    renderCompare();
  }

  function openCalc(calc, { fetch: autoFetch = false } = {}) {
    if (calcs.length >= MAX_WINDOWS) {
      window.showToast?.(T(`En fazla ${MAX_WINDOWS} hesap açık olabilir.`, `At most ${MAX_WINDOWS} calculations can be open.`));
      return null;
    }
    calcs.push(calc);
    mount(calc, calcs.length - 1);
    renderDock();
    if (autoFetch && calc.plmId) void fetchPlm(calc);
    calc.ui.grip.focus({ preventScroll: true });
    return calc;
  }

  /* models: seçili satırlardan { plmId, modelName }. Aynı PLM ID için açık
     pencere varsa yenisi açılmaz, o öne gelir. */
  function open({ models = [], opener: nextOpener } = {}) {
    opener = nextOpener || opener;
    const list = (Array.isArray(models) ? models : []).filter(model => model && model.plmId);
    if (!list.length) {
      const hidden = calcs.filter(calc => calc.ui && calc.ui.panel.hidden);
      if (hidden.length) { hidden.forEach(calc => setHidden(calc, false)); return; }
      if (calcs.length) { setHidden(calcs[calcs.length - 1], false); return; }
      openCalc(newCalc());
      return;
    }
    let skipped = 0;
    for (const model of list) {
      const existing = calcs.find(calc => plmKey(calc.plmId) === plmKey(model.plmId));
      if (existing) { setHidden(existing, false); continue; }
      if (calcs.length >= MAX_WINDOWS) { skipped += 1; continue; }
      openCalc(newCalc(model), { fetch: true });
    }
    if (skipped) window.showToast?.(T(`${skipped} model açılmadı: en fazla ${MAX_WINDOWS} hesap açık olabilir.`, `${skipped} models were not opened: at most ${MAX_WINDOWS} calculations can be open.`));
  }

  window.addEventListener('resize', () => {
    calcs.forEach(calc => calc.ui?.floating.keepInView());
    compare?.floating.keepInView();
  });

  window.BLFabricConsumptionCalculator = {
    open,
    refreshLanguage() { numberFormats = {}; refreshAll(); },
  };
})();
