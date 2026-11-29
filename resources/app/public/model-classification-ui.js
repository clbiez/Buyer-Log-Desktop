/* Buyer Log — Koleksiyon "Model Sınıfı" sütunu ve otonom sınıflandırma köprüsü
 *
 * Sütun sentetik ve salt okunurdur (KOL_SYNTHETIC_COL_META.__modelClass__); LFL ile
 * aynı kalıp: ensure() veriyi okur, text()/cell() çizer. Değer Koleksiyon satırına
 * yazılmaz; kaynak /api/model-classes (türetilmiş depo).
 *
 * Otonom çalışma: Koleksiyon görünürken ve sütun açıkken, LCW AI oturumu zaten
 * bağlıysa, sınıflanmamış/değişmiş modeller arka planda tek tek paketlerle
 * gönderilir. Giriş penceresi açılmaz, uyarı penceresi çıkmaz; durum başlıktaki
 * ipucunda görünür. Model başına onay istenmez.
 */
(function (global) {
  'use strict';
  if (global.BLModelClassUI) return;
  const Core = global.BLModelClassCore, Runner = global.BLModelClassRunner;
  // appLang app-main'de üst düzey `let`: window özelliği değildir, adıyla okunur (collection-lfl.js ile aynı).
  const isEn = () => (typeof appLang !== 'undefined' ? appLang === 'en' : String(document.documentElement.lang || '').startsWith('en')); // eslint-disable-line no-undef
  const T = (tr, en) => (isEn() ? en : tr);
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // RETRY_MS: LCW AI'a sessizce bağlanılamadıysa otomatik yol her tablo çiziminde yeniden denemez; ▶ hemen çalışır.
  const FRESH_MS = 60000, AUTO_DELAY_MS = 8000, RECHECK_MS = 30 * 60 * 1000, RETRY_MS = 10 * 60 * 1000;
  // Pafta: 3 × 3 kare (Koleksiyon görselleri ön+arka yan yana, geniş). Üst bant kontrol kodunu taşır.
  const SHEET = Object.freeze({ cols: 3, tileW: 680, tileH: 420, label: 44, band: 72, maxBytes: 9.5 * 1024 * 1024 });
  const ALLOWED_FIELDS = new Set(['productMainDefinition', 'urunTipi', 'plmId', 'modelKod', 'colour', 'line', 'artworkDetail', 'fabric', 'fit', 'licensor', 'lisans', 'mag', 'mmyg', 'buyingGroup', 'season', 'not']);
  const S = { records: new Map(), version: 0, revision: 0, loadedAt: 0, pending: null, status: 'idle', run: null, runStatus: null, lastAutoAt: 0, autoTimer: 0, controller: null };

  function screen() { return global.BLAIScreenData || null; }
  /* Model kimliği: PLM ID (renkten bağımsız); yoksa model adı. Sınıf modele aittir, renge değil. */
  function keyOf(row) {
    const plm = String(row && row.plmId || '').trim().replace(/\.0+$/, '');
    if (plm) return plm;
    const model = String(row && row.modelKod || '').trim().toLocaleUpperCase('tr-TR');
    return model ? 'MODEL:' + model : '';
  }
  function repaint() { if (document.body.dataset.activeTab === 'koleksiyon' && typeof renderKol === 'function') renderKol(); } // eslint-disable-line no-undef

  function ensure() {
    if (S.pending) return S.pending;
    if (S.loadedAt && Date.now() - S.loadedAt < FRESH_MS) { scheduleAuto(); return Promise.resolve(); }
    S.pending = (async () => {
      try {
        // Koşullu okuma: depo revizyonu değişmediyse sunucu kayıtları yeniden göndermez ve hiç çizim yapılmaz.
        const res = await fetch('/api/model-classes' + (S.revision ? `?since=${encodeURIComponent(S.revision)}` : ''), { cache: 'no-store', credentials: 'same-origin' });
        if (!res.ok) { S.status = res.status === 403 ? 'forbidden' : 'error'; return; }
        const data = await res.json();
        S.status = 'ready'; S.loadedAt = Date.now();
        if (data.unchanged) return;
        S.records = new Map(Object.entries(data.models || {})); S.version += 1; S.revision = Number(data.revision) || 0;
        refreshView();
      } catch (_) { S.status = 'error'; }
      finally { S.pending = null; scheduleAuto(); if (S.status === 'ready') void syncFabric(); }
    })();
    return S.pending;
  }
  const displayCode = rec => (rec && (rec.code || (Core && Core.shortCode ? Core.shortCode(rec) : rec.classId))) || '';
  /* Kayıtlı kumaş metni güncel PLM metninden farklı olan sınıflanmış modeller: metin sunucuya bildirilir,
     kumaş fasetleri LCW AI'a sorulmadan kuralla yeniden okunur. En çok 2 dakikada bir; fark yoksa istek yok. */
  const SYNC_EVERY_MS = 2 * 60 * 1000;
  let lastSyncAt = 0, syncing = null;
  function syncFabric() {
    if (syncing || !Core || !Core.fabricKey || Date.now() - lastSyncAt < SYNC_EVERY_MS || document.body.dataset.activeTab !== 'koleksiyon') return syncing;
    lastSyncAt = Date.now();
    syncing = (async () => {
      const items = [];
      for (const m of listModels()) {
        const rec = S.records.get(m.id), text = m.input.fabricText;
        if (rec && text && rec.ffp !== undefined && Core.fabricKey(text) !== rec.ffp) items.push({ id: m.id, fabricText: text });
      }
      for (let i = 0; i < items.length; i += 300) {
        const res = await fetch('/api/model-classes/inputs', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: items.slice(i, i + 300) }) });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        for (const [id, rec] of Object.entries(data.records || {})) S.records.set(id, rec);
        if (Number(data.revision)) S.revision = Number(data.revision);
      }
      if (items.length) { S.version += 1; refreshView(); }
    })().catch(() => {}).finally(() => { syncing = null; });
    return syncing;
  }
  function recordFor(row) { const key = keyOf(row); return key ? S.records.get(key) || null : null; }
  /* Filtre: değer sınıf kodu (dilden bağımsız, kayıtlı filtrede kalıcı); etiket aktif dilde kod + özet.
     Sınıflanmamış satır '' (filtre panelinde "(boş)"). */
  function filterValue(row) { const rec = recordFor(row); return rec ? rec.classId : ''; }
  let labelCache = null;
  function filterLabel(classId) {
    if (!classId || !Core) return '';
    const lang = isEn() ? 'en' : 'tr';
    if (!labelCache || labelCache.version !== S.version || labelCache.lang !== lang) {
      const map = new Map();
      for (const rec of S.records.values()) if (!map.has(rec.classId)) map.set(rec.classId, `${displayCode(rec)} · ${Core.summary(rec, lang)}`);
      labelCache = { version: S.version, lang, map };
    }
    return labelCache.map.get(classId) || classId;
  }
  function text(row) {
    const rec = recordFor(row);
    if (!rec || !Core) return '';
    return Core.summary(rec, isEn() ? 'en' : 'tr');
  }
  /* Sunum Stüdyosu (BLCellChips): kart modeli ve önbellek anahtarı; kayıt yoksa null → stüdyo metne düşer. */
  function chipModel(row) {
    const rec = recordFor(row);
    return rec && Core ? Core.chipLines(rec, isEn() ? 'en' : 'tr') : null;
  }
  function chipKey(row) {
    if (S.status !== 'ready') void ensure();
    const rec = recordFor(row);
    return rec ? `${keyOf(row)}\u0001${rec.classId}\u0001${S.version}` : '';
  }
  function detail(rec) {
    if (!rec) return S.run ? T('Sınıflandırma sürüyor; bu model henüz işlenmedi.', 'Classification is running; this model has not been processed yet.') : T('Henüz sınıflanmadı. Sütun başlığındaki ▶ ile şimdi başlatabilirsiniz.', 'Not classified yet. Use ▶ in the column header to start now.');
    const lines = [displayCode(rec)];
    if (rec.manual) lines.push(T(`✎ Elle düzeltildi (${rec.manual.by || '—'}): ${rec.manual.attrs.map(a => Core.attrName(a.replace(/^[A-Z]\./, ''), 'tr')).join(', ')}`, `✎ Corrected manually (${rec.manual.by || '—'}): ${rec.manual.attrs.map(a => Core.attrName(a.replace(/^[A-Z]\./, ''), 'en')).join(', ')}`));
    if (rec.status === 'partial') lines.push(T(`Eksik: ${rec.unknown.map(id => Core.attrName(id, 'tr')).join(', ') || 'kumaş'}`, `Missing: ${rec.unknown.map(id => Core.attrName(id, 'en')).join(', ') || 'fabric'}`));
    for (const c of rec.conflicts || []) lines.push(T(`Çelişki: ${Core.attrName(c.attr, 'tr')} (LCW AI: ${c.ai}) PLM BOM ile uyuşmuyor; değer kullanılmadı.`, `Conflict: ${Core.attrName(c.attr, 'en')} (LCW AI: ${c.ai}) disagrees with the PLM BOM; value not used.`));
    if (rec.fabric && rec.fabric.typeSource === 'ai') lines.push(T('* Kumaş tipi PLM metninden kuralla okunamadı; LCW AI okuması.', '* Fabric type could not be read by rule from the PLM text; LCW AI reading.'));
    if (!rec.image) lines.push(T('Görsel yoktu; yalnız alanlardan okundu.', 'No image; read from the fields only.'));
    if (rec.reason) lines.push(rec.reason);
    return lines.join('\n');
  }
  /* Hücre: sabit boyutlu, yerleşimi kapalı kutu (.kolMcBox, contain:strict) içinde ortak hücre kartları
     (Core.cardsHtml: sınıf kodu + özellik kartları). Kartların yapısı modele göre değiştiği için veri
     gelince kutu içeriği yeniden yazılır; bu tabloda öğe değişikliği ~100 ms stil hesabı tetikler (ölçüm).
     Bu yüzden yalnız içeriği değişen hücrelere dokunulur (data-mcv) ve çalışma sürerken hücreler en çok
     2 dakikada bir tazelenir; ilerleme başlıkta anlık görünür. */
  const TD_CLASS = 'kolBestCell kolMcTd';
  const PATCH_EVERY_MS = 2 * 60 * 1000;
  // Kayıt nesnesi başına (dil ile) bir kez kurulur: çizim ve 2 dakikalık tazeleme aynı kartları yeniden üretmez.
  // Kayıt güncellenince yeni nesne gelir, önbellek kendiliğinden düşer.
  const cellMemo = new WeakMap();
  function cellState(key) {
    const rec = key ? S.records.get(key) || null : null;
    const lang = isEn() ? 'en' : 'tr';
    if (!rec || !Core) {
      const label = S.run ? T('Sınıflanıyor…', 'Classifying…') : '—';
      return { title: detail(rec), version: `none:${lang}:${label}`, html: `<div class="blCellLine"><span class="blCellNone">${esc(label)}</span></div>` };
    }
    const hit = cellMemo.get(rec);
    if (hit && hit.lang === lang) return hit;
    const out = { lang, title: [Core.summary(rec, lang), detail(rec)].filter(Boolean).join('\n'), version: `${rec.classId}:${lang}:${rec.manual ? rec.manual.at : ''}`, html: Core.cardsHtml(rec, lang) };
    cellMemo.set(rec, out);
    return out;
  }
  function cell(row, attributes) {
    const key = keyOf(row), c = cellState(key);
    return `<td class="${TD_CLASS}"${attributes || ''} data-mc="${esc(key)}" data-mcv="${esc(c.version)}" title="${esc(c.title)}"><div class="kolMcBox">${c.html}</div></td>`;
  }
  function patchCell(td) {
    const c = cellState(td.getAttribute('data-mc'));
    if (td.title !== c.title) td.title = c.title;
    if (td.getAttribute('data-mcv') === c.version) return;
    td.setAttribute('data-mcv', c.version);
    const box = td.firstElementChild;
    if (box && box.classList && box.classList.contains('kolMcBox')) box.innerHTML = c.html; else td.innerHTML = `<div class="kolMcBox">${c.html}</div>`;
  }
  let lastPatchAt = 0;
  /* Veri gelince: bu sütunda filtre/sıralama açıksa satır kümesi değişebilir → tam çizim; değilse
     yalnız içeriği değişen görünür sınıf hücreleri güncellenir (ölçüm: tam çizim ~500 ms/3.000 satır). */
  function refreshView({ during = false } = {}) {
    if (document.body.dataset.activeTab !== 'koleksiyon') return;
    if (during && Date.now() - lastPatchAt < PATCH_EVERY_MS) return;
    lastPatchAt = Date.now();
    let structural = false;
    try { structural = Boolean((kolColFilters.__modelClass__ && kolColFilters.__modelClass__.size) || (kolSort && kolSort.key === '__modelClass__')); } catch (_) { structural = false; } // eslint-disable-line no-undef
    if (structural && !during) { repaint(); return; }
    for (const td of document.querySelectorAll('#kolTable td[data-mc]')) patchCell(td);
  }
  function headerTitle() {
    const st = S.runStatus;
    const base = T('Görselden (LCW AI) ve PLM kumaş/BOM verisinden otomatik model sınıfı. Kumaş ve baskı kuralla okunur.', 'Automatic model class from the image (LCW AI) and PLM fabric/BOM data. Fabric and print are read by rule.');
    if (!st) return base;
    if (st.state === 'running') return `${base}\n${T(`Sınıflanıyor: ${st.done} / ${st.total}`, `Classifying: ${st.done} / ${st.total}`)}`;
    return `${base}\n${stopText(st)}`;
  }
  function stopText(st) {
    const code = st.stopCode;
    if (!code) return T(`Son çalışma tamamlandı: ${st.done} model.`, `Last run finished: ${st.done} models.`);
    if (code === 'VISION_NOT_CONFIRMED') return T('Durdu: LCW AI paftalardaki kontrol kodunu okuyamadı (görsel görülmedi). Hiçbir sonuç görselsiz kaydedilmedi.', 'Stopped: LCW AI could not read the sheet check codes (image not seen). No result was saved without the image.');
    if (code === 'LCWAI_QUOTA_EXCEEDED') return T('Durdu: LCW AI dosya kotası doldu.', 'Stopped: the LCW AI file quota is full.');
    if (/AUTH|SESSION|LOGIN|BROWSER/.test(code)) return T('Bekliyor: LCW AI oturumu açık değil.', 'Waiting: LCW AI is not signed in.');
    if (code === 'RUN_LIMIT') return T(`Bu çalışmanın sınırına gelindi; kalanlar sonraki çalışmada (${st.remaining}).`, `Run limit reached; the rest continue next run (${st.remaining}).`);
    return T(`Durdu (${code}); sonraki çalışmada kaldığı yerden sürer.`, `Stopped (${code}); it resumes from where it left off next run.`);
  }

  /* ---------- Otonom çalışma ---------- */
  function scheduleAuto() {
    if (S.run || S.autoTimer || document.body.dataset.activeTab !== 'koleksiyon') return;
    if (Date.now() - S.lastAutoAt < RECHECK_MS) return;
    S.autoTimer = global.setTimeout(() => { S.autoTimer = 0; void runAuto(); }, AUTO_DELAY_MS);
  }
  async function aiReady() {
    const ai = global.BuyerLogAI;
    if (!ai || typeof ai.ask !== 'function' || typeof ai.uploadFile !== 'function') return false;
    // getStatus() bağlı değilse önce pencere açmadan sessiz arka plan girişini dener (LCW AI sohbetiyle aynı yol).
    try { const st = await ai.getStatus(); return Boolean(st && st.connected); } catch (_) { return false; }
  }
  /* Başlık: ilerleme (120/1500), durduysa "!" (neden ipucunda) ve elle başlatma düğmesi (▶). */
  function headerStatusText() {
    const st = S.runStatus;
    if (S.run && st) return `${st.done}/${st.total}`;
    if (st && st.stopCode && st.stopCode !== 'RUN_LIMIT') return '!';
    return '';
  }
  function headerExtras() {
    const label = S.run ? T('Sınıflandırma sürüyor (durdurmak için tıklayın)', 'Classification is running (click to stop)') : T('Sınıflandır: eksikler, işaretli modeller veya tümü', 'Classify: missing, checked models or all');
    return `<span class="thLabel" data-mc-status>${esc(headerStatusText())}</span><button type="button" class="thFilterBtn" data-mc-run title="${esc(label)}" aria-label="${esc(label)}" aria-haspopup="menu">▶</button>`;
  }
  /* Çizim yapmadan başlığı güncel tutar (metin ve öznitelik; tablo yeniden çizilmez). */
  function updateHeader() {
    const th = document.querySelector('#kolTable th[data-kcol="__modelClass__"]');
    if (!th) return;
    th.title = headerTitle();
    const status = th.querySelector('[data-mc-status]');
    if (status && status.textContent !== headerStatusText()) status.textContent = headerStatusText();
  }
  /* Kumaş: hücrede GÖRÜNEN metin (kart özeti; takımda "A · kod · özet", dile göre değişir) değil, ham PLM
     metni ("A - 3859-… / B - 2832-…"). Sunucu kuralla okur; parçalar ve kumaş kodu ancak bu metinde var. */
  function rawFabric(row) {
    let v = null;
    try { v = typeof kolEffectiveValue === 'function' ? kolEffectiveValue(row, 'fabric') : row && row.fabric; } catch (_) { v = row && row.fabric; } // eslint-disable-line no-undef
    return String(v == null ? '' : v).trim();
  }
  /* only: Set(model anahtarı) verilirse yalnız o modeller (işaretli / sağ tıklanan satırlar). */
  function listModels(only = null) {
    const sd = screen();
    const info = sd && sd.table ? sd.table('koleksiyon', { all: true }) : null;
    const rows = (info && Array.isArray(info.rows) ? info.rows : []).filter(row => !only || only.has(keyOf(row)));
    const columns = (info && info.columns || []).filter(c => ALLOWED_FIELDS.has(c.key));
    const read = (row, key) => { const c = columns.find(x => x.key === key); try { return c ? String(c.readValue(row) || '') : ''; } catch (_) { return ''; } };
    const byKey = new Map();
    for (const row of rows) {
      const key = keyOf(row);
      if (!key) continue;
      const image = (() => { try { return sd.rowImage('koleksiyon', row); } catch (_) { return null; } })();
      const cur = byKey.get(key);
      if (cur && (cur.imageSrc || !image)) continue;
      byKey.set(key, {
        id: key, plmId: /^\d+$/.test(key) ? key : '', imageSrc: image && image.source || '',
        input: { productType: read(row, 'urunTipi') || read(row, 'productMainDefinition'), extra: read(row, 'productMainDefinition'), fabricText: rawFabric(row), imageRef: image && image.source || '', modelName: read(row, 'modelKod') },
        fields: columns.map(c => ({ label: c.label, value: read(row, c.key) })),
      });
    }
    return [...byKey.values()];
  }
  const loadImage = src => new Promise((resolve, reject) => { const img = new Image(); img.decoding = 'async'; img.onload = () => resolve(img); img.onerror = reject; img.src = src; });
  async function encode(canvas) {
    for (const q of [0.88, 0.75, 0.6]) {
      let blob = null;
      try { blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', q)); } catch (_) { return null; }
      if (blob && blob.size <= SHEET.maxBytes) return blob;
    }
    return null;
  }
  /* Etiketli pafta: üst bantta bağlamda olmayan kontrol kodu; her karenin altında anahtar (M1…).
     Okunamayan görsel paftaya girmez (çalıştırıcı o modeli bu turda atlar). */
  async function drawSheets(list, { perSheet, codeOf }) {
    const loaded = await Promise.all(list.map(x => loadImage(x.src).then(img => ({ ...x, img }), () => null)));
    const ok = loaded.filter(x => x && x.img && x.img.naturalWidth);
    const out = [];
    for (let i = 0; i < ok.length; i += perSheet) {
      const part = ok.slice(i, i + perSheet), code = codeOf();
      const rows = Math.ceil(part.length / SHEET.cols), c = document.createElement('canvas');
      c.width = SHEET.cols * SHEET.tileW; c.height = SHEET.band + rows * (SHEET.tileH + SHEET.label);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = '#111111'; ctx.font = 'bold 40px Arial'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(`CHECK CODE: ${code}`, 24, SHEET.band / 2);
      part.forEach((x, j) => {
        const cx = (j % SHEET.cols) * SHEET.tileW, cy = SHEET.band + Math.floor(j / SHEET.cols) * (SHEET.tileH + SHEET.label);
        const k = Math.min((SHEET.tileW - 16) / x.img.naturalWidth, (SHEET.tileH - 16) / x.img.naturalHeight), w = x.img.naturalWidth * k, h = x.img.naturalHeight * k;
        try { ctx.drawImage(x.img, cx + (SHEET.tileW - w) / 2, cy + (SHEET.tileH - h) / 2, w, h); } catch (_) { /* bozuk görsel: kare boş kalır */ }
        ctx.fillStyle = '#111111'; ctx.font = 'bold 30px Arial'; ctx.textAlign = 'center';
        ctx.fillText(x.key, cx + SHEET.tileW / 2, cy + SHEET.tileH + SHEET.label / 2);
        ctx.strokeStyle = '#999999'; ctx.lineWidth = 1; ctx.strokeRect(cx + 0.5, cy + 0.5, SHEET.tileW - 1, SHEET.tileH + SHEET.label - 1);
      });
      const blob = await encode(c);
      if (blob) out.push({ name: `BuyerLog-class-${Date.now().toString(36)}-${out.length + 1}.jpg`, blob, ids: part.map(x => x.id), code });
    }
    return out;
  }
  async function post(payload) {
    const res = await fetch('/api/model-classes/results', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'HTTP ' + res.status), { code: data.code || 'HTTP_' + res.status });
    for (const [id, rec] of Object.entries(data.records || {})) S.records.set(id, rec);
    S.version += 1;
    refreshView({ during: true });
    return data;
  }
  async function runAuto() {
    if (S.run || !Core || !Runner) return null;
    if (!(await aiReady())) { S.lastAutoAt = Date.now() - RECHECK_MS + RETRY_MS; return null; }
    return startRun();
  }
  /* Kapsam: only = yalnız bu model anahtarları; force = kayıtlı sonuç olsa da yeniden sor (elle seçim).
     Varsayılan (otomatik ve "Eksik ve değişenler"): kaydı olmayan, girdisi değişen veya eski okuması
     baskı yerini içermeyen modeller. Karşılaştırma içerik parmak iziyledir (görsel adresi girmez). */
  function startRun({ only = null, force = false } = {}) {
    S.lastAutoAt = Date.now();
    const controller = new AbortController(); S.controller = controller;
    const ai = global.BuyerLogAI;
    S.run = Runner.run({
      listModels: async () => listModels(only),
      fetchStored: async () => (force ? {} : storedPrints()),
      fingerprint: Core.contentFingerprint,
      sheetCode: () => Core.sheetCode(),
      drawSheets,
      upload: (blob, name) => ai.uploadFile(new File([blob], name, { type: 'image/jpeg' }), { signal: controller.signal }),
      ask: payload => ai.ask({ ...payload, lang: isEn() ? 'en' : 'tr', signal: controller.signal }),
      post,
      onStatus: st => { S.runStatus = st; updateHeader(); },
      signal: controller.signal,
    }).catch(err => ({ state: 'stopped', stopCode: err && err.code || 'ERROR', done: 0, total: 0 })).then(st => { S.runStatus = st; S.run = null; S.controller = null; refreshView(); updateHeader(); return st; });
    // Bekleyen hücrelerde "Sınıflanıyor…" görünsün (yalnız metin güncellemesi).
    refreshView(); updateHeader();
    return S.run;
  }
  /* Elle başlatma (başlıktaki ▶): kullanıcının açık eylemi olduğu için LCW AI bağlı değilse LCW AI'ın
     kendi giriş akışı açılır (önce sessiz, gerekirse küçük giriş penceresi). */
  const storedPrints = () => Object.fromEntries([...S.records].map(([id, rec]) => [id, { fp: rec.stale ? '' : rec.cfp || '' }]));
  async function runManual(scope = {}) {
    if (S.run) return S.run;
    if (!Core || !Runner) return null;
    const ai = global.BuyerLogAI;
    if (!ai || typeof ai.ask !== 'function') { global.showToast?.(T('LCW AI bu ekranda kullanılamıyor.', 'LCW AI is not available on this screen.')); return null; }
    if (!(await aiReady())) {
      try { if (typeof ai.connect === 'function') await ai.connect(); } catch (_) { /* hata bildirimini LCW AI giriş akışı gösterir */ }
      if (!(await aiReady())) { S.runStatus = { state: 'stopped', stopCode: 'LCWAI_AUTH_REQUIRED', done: 0, total: 0 }; updateHeader(); return null; }
    }
    if (S.loadedAt === 0) await ensure();
    return startRun(scope);
  }
  /* Satır kimliklerinden (Koleksiyon satır id) model anahtarları; renk satırları aynı modele düşer. */
  function keysForRowIds(ids) {
    const want = new Set((ids || []).map(String)), out = new Set();
    let rows = []; try { rows = kolRows; } catch (_) { rows = []; } // eslint-disable-line no-undef
    for (const row of rows || []) if (want.has(String(row && row.id))) { const k = keyOf(row); if (k) out.add(k); }
    return out;
  }
  function checkedKeys() {
    const sd = screen();
    let info = null; try { info = sd && sd.table ? sd.table('koleksiyon', { all: true }) : null; } catch (_) { info = null; }
    return keysForRowIds(info && info.selectedIds || []);
  }
  function rerun(keys) { return keys && keys.size ? runManual({ only: keys, force: true }) : null; }
  /* Sağ tık menüsü (Model Sınıfı hücresi): sağ tıklanan model ya da aynı sütunda seçili hücrelerin modelleri. */
  function contextActions(row, rowIds) {
    if (!Core || !Runner) return [];
    const keys = keysForRowIds(rowIds && rowIds.length ? rowIds : [row && row.id]);
    if (!keys.size) { const k = keyOf(row); if (k) keys.add(k); }
    const n = keys.size;
    return [{ label: n > 1 ? T(`${n} modeli yeniden sınıfla`, `Reclassify ${n} models`) : T('Bu modeli yeniden sınıfla', 'Reclassify this model'), disabled: Boolean(S.run) || !n, run: () => void rerun(keys) }];
  }
  /* Başlıktaki ▶: kapsam menüsü. Çalışma sürerken yalnız "Durdur". */
  function closeRunMenu() {
    const m = document.querySelector('.mcRunMenu');
    if (!m) return;
    if (global.BLLayerSystem && global.BLLayerSystem.closeMenu) global.BLLayerSystem.closeMenu(m);
    m.remove();
    document.removeEventListener('pointerdown', runMenuOutside, true);
  }
  function runMenuOutside(e) { const m = document.querySelector('.mcRunMenu'); if (m && !m.contains(e.target) && !(e.target.closest && e.target.closest('[data-mc-run]'))) closeRunMenu(); }
  function openRunMenu(anchor) {
    closeRunMenu();
    if (!Core || !Runner) return;
    const items = [];
    if (S.run) items.push({ label: T('Sınıflandırmayı durdur', 'Stop classification'), run: cancel });
    else {
      const models = listModels(), stored = storedPrints();
      const missing = models.filter(m => { const st = stored[m.id]; return !st || st.fp !== Core.contentFingerprint(m.input); }).length;
      const checked = checkedKeys();
      items.push({ label: T(`Eksik ve değişenleri sınıfla (${missing})`, `Classify missing and changed (${missing})`), disabled: !missing, run: () => void runManual() });
      items.push({ label: checked.size ? T(`İşaretli ${checked.size} modeli yeniden sınıfla`, `Reclassify ${checked.size} checked models`) : T('İşaretli modelleri yeniden sınıfla (işaretli yok)', 'Reclassify checked models (none checked)'), disabled: !checked.size, run: () => void rerun(checked) });
      items.push({ label: T(`Tümünü yeniden sınıfla (${models.length})`, `Reclassify all (${models.length})`), disabled: !models.length, run: () => {
        const ok = global.confirm(T(`${models.length} modelin tümü LCW AI'a yeniden sorulacak; mevcut sınıflar yeni okumayla değişir. Devam edilsin mi?`, `All ${models.length} models will be sent to LCW AI again; current classes are replaced by the new reading. Continue?`));
        if (ok) void runManual({ force: true });
      } });
    }
    const menu = document.createElement('div');
    menu.className = 'kolSpreadsheetContextMenu mcRunMenu'; menu.setAttribute('role', 'menu');
    for (const it of items) {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'menuitem'); b.textContent = it.label; b.disabled = Boolean(it.disabled);
      b.addEventListener('click', () => { if (b.disabled) return; closeRunMenu(); it.run(); });
      menu.appendChild(b);
    }
    document.body.appendChild(menu);
    const r = anchor.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(r.left, global.innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.min(global.innerHeight - menu.offsetHeight - 4, r.bottom + 4) + 'px';
    if (global.BLLayerSystem && global.BLLayerSystem.openMenu) global.BLLayerSystem.openMenu(menu, { trigger: anchor, onClose: closeRunMenu, label: T('Sınıflandırma kapsamı', 'Classification scope') });
    setTimeout(() => document.addEventListener('pointerdown', runMenuOutside, true), 0);
  }
  /* ---------- Elle düzeltme (hücreye çift tık) ----------
     Özellik başına seçim: boş = LCW AI değeri, değer = elle düzeltme. Kayıt sunucuda sözlükle doğrulanır ve
     ayrı dosyada saklanır; AI yeniden sınıflasa da kalır. Set modelde her parça (A, B…) ayrı düzeltilir. */
  const langNow = () => (isEn() ? 'en' : 'tr');
  function editFields(rec) {
    const auto = rec.auto || { family: rec.family, values: rec.values, parts: rec.parts };
    const manualOf = (prefix, id) => Boolean(rec.manual && rec.manual.attrs.includes(prefix + id));
    const pieces = Array.isArray(rec.parts) && rec.parts.length
      ? rec.parts.map((p, i) => ({ label: p.label, family: p.family, values: p.values, auto: (auto.parts && auto.parts[i] && auto.parts[i].values) || {} }))
      : [{ label: '', family: rec.family, values: rec.values || {}, auto: auto.values || {} }];
    return { auto, pieces, manualOf };
  }
  function attrSelect(piece, a, manualOf) {
    const lang = langNow(), prefix = piece.label ? piece.label + '.' : '', autoVal = piece.auto[a.id];
    const cur = manualOf(prefix, a.id) ? piece.values[a.id] : '';
    const aiText = autoVal == null ? T('yok', 'none') : Core.label(a.id, autoVal, lang);
    const opts = a.values.map(v => `<option value="${esc(v[0])}"${cur === v[0] ? ' selected' : ''}>${esc(lang === 'en' ? v[2] : v[1])}</option>`).join('');
    return `<label><span>${esc(Core.attrName(a.id, lang))}${cur ? ' ✎' : ''}</span><select data-mc-attr="${esc(a.id)}" data-mc-part="${esc(piece.label)}"><option value="">${esc(`LCW AI: ${aiText}`)}</option>${opts}</select></label>`;
  }
  function detailBoxes(piece, a, manualOf) {
    const lang = langNow(), prefix = piece.label ? piece.label + '.' : '';
    const have = new Set(Array.isArray(piece.values.details) ? piece.values.details : []);
    const mark = manualOf(prefix, 'details') ? ' ✎' : '';
    const id = `_mcDet${piece.label || 'X'}`;
    return `<div class="plmListWide mcEditDetails" role="group" aria-labelledby="${id}" data-mc-details="${esc(piece.label)}"><label id="${id}"><span>${esc(Core.attrName('details', lang))}${mark}</span></label><div class="mcEditOptions">${a.values.map(v => `<label class="mcEditOption"><input type="checkbox" value="${esc(v[0])}"${have.has(v[0]) ? ' checked' : ''}><span>${esc(lang === 'en' ? v[2] : v[1])}</span></label>`).join('')}</div></div>`;
  }
  function pieceHtml(piece, family, manualOf) {
    const attrs = Core.attributesFor(family).filter(a => Core.EDITABLE.includes(a.id));
    return `${piece.label ? `<h4>${esc(T(`Parça ${piece.label}`, `Piece ${piece.label}`))}</h4>` : ''}<div class="plmListOptions" data-mc-piece="${esc(piece.label)}">${attrs.filter(a => a.id !== 'details').map(a => attrSelect(piece, a, manualOf)).join('')}${attrs.filter(a => a.id === 'details').map(a => detailBoxes(piece, a, manualOf)).join('')}</div>`;
  }
  function collectManual(modal, rec, view) {
    const out = { values: {}, parts: {} };
    const famSel = modal.querySelector('[data-mc-family]');
    if (famSel && famSel.value && famSel.value !== view.auto.family) out.family = famSel.value;
    for (const sel of modal.querySelectorAll('[data-mc-attr]')) {
      if (!sel.value) continue;
      const label = sel.getAttribute('data-mc-part'), piece = view.pieces.find(p => p.label === label);
      if (!piece || (sel.value === piece.auto[sel.getAttribute('data-mc-attr')] && !famSel?.value)) continue;
      (label ? (out.parts[label] = out.parts[label] || { values: {} }).values : out.values)[sel.getAttribute('data-mc-attr')] = sel.value;
    }
    for (const box of modal.querySelectorAll('[data-mc-details]')) {
      const label = box.getAttribute('data-mc-details'), piece = view.pieces.find(p => p.label === label);
      const list = [...box.querySelectorAll('input:checked')].map(x => x.value).sort();
      const auto = [...(Array.isArray(piece && piece.auto.details) ? piece.auto.details : [])].sort();
      if (list.join('+') === auto.join('+')) continue;
      (label ? (out.parts[label] = out.parts[label] || { values: {} }).values : out.values).details = list;
    }
    if (!Object.keys(out.values).length) delete out.values;
    if (!Object.keys(out.parts).length) delete out.parts;
    return out;
  }
  async function sendManual(id, body) {
    const res = await fetch('/api/model-classes/manual/' + encodeURIComponent(id), { method: body ? 'PUT' : 'DELETE', credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'HTTP ' + res.status), { code: data.code });
    if (data.record) S.records.set(id, data.record);
    if (Number(data.revision)) S.revision = Number(data.revision);
    S.version += 1;
    refreshView();
    return data.record;
  }
  function openEditor(key, trigger) {
    const rec = key ? S.records.get(key) : null;
    if (!rec || !Core) { global.showToast?.(T('Bu model henüz sınıflanmadı. Önce sınıflandırın (▶ ya da sağ tık).', 'This model is not classified yet. Classify it first (▶ or right-click).')); return; }
    document.getElementById('_mcEditModal')?.remove();
    const lang = langNow(), view = editFields(rec), isSet = view.pieces[0].label !== '';
    const modal = document.createElement('div');
    modal.id = '_mcEditModal'; modal.className = 'warnOverlay'; modal.dataset.uiMigrated = 'dialog';
    const famOptions = Core.FAMILY_KEYS.filter(f => f !== 'set').map(f => `<option value="${esc(f)}"${f === rec.family && rec.manual && rec.manual.attrs.includes('family') ? ' selected' : ''}>${esc(Core.familyLabel(f, lang))}</option>`).join('');
    const famAuto = view.auto.family && view.auto.family !== '?' ? Core.familyLabel(view.auto.family, lang) : T('bilinmiyor', 'unknown');
    const meta = rec.manual ? T(`Elle düzeltildi: ${rec.manual.by || '—'}${rec.manual.at ? ' · ' + new Date(rec.manual.at).toLocaleString('tr-TR') : ''}. Boş seçim LCW AI değerini kullanır.`, `Corrected manually: ${rec.manual.by || '—'}${rec.manual.at ? ' · ' + new Date(rec.manual.at).toLocaleString('en-GB') : ''}. An empty choice uses the LCW AI value.`)
      : T('LCW AI okumasını özellik bazında düzeltin. Düzeltme ayrı saklanır; yeniden sınıflandırmada da korunur. Kumaş ve baskı PLM\'den kuralla gelir.', 'Correct the LCW AI reading per attribute. Corrections are stored separately and kept when the model is classified again. Fabric and print come from PLM by rule.');
    const render = family => `${isSet ? '' : `<div class="plmListOptions"><label><span>${esc(T('Ürün ailesi', 'Product family'))}</span><select data-mc-family><option value="">${esc(`LCW AI: ${famAuto}`)}</option>${famOptions}</select></label></div>`}${view.pieces.map(p => pieceHtml(p, isSet ? p.family : family, view.manualOf)).join('')}`;
    modal.innerHTML = `<div class="modalCard verHistCard plmImportCard mcEditCard" role="dialog" aria-modal="true" aria-labelledby="_mcEditTitle">
      <div class="verHistHead"><div><strong id="_mcEditTitle">${esc(T(`Model Sınıfı · ${rec.code || rec.classId}`, `Model Class · ${rec.code || rec.classId}`))}</strong><div class="muted">${esc(meta)}</div></div></div>
      <div class="plmImportBody" data-mc-body>${render(rec.family)}<div class="muted" data-mc-edit-status></div></div>
      <div class="verHistFoot">${rec.manual ? `<button type="button" class="tbtn danger" data-mc-edit="reset">${esc(T('LCW AI sonucuna dön', 'Back to LCW AI result'))}</button>` : ''}<span class="kolFabricFootSpacer"></span><button type="button" class="tbtn" data-mc-edit="cancel">${esc(T('Vazgeç', 'Cancel'))}</button><button type="button" class="tbtn primary" data-mc-edit="save">${esc(T('Kaydet', 'Save'))}</button></div>
    </div>`;
    const close = () => { global.BLLayerSystem?.closeDialog?.(modal, { trigger }); modal.remove(); };
    const status = () => modal.querySelector('[data-mc-edit-status]');
    modal.addEventListener('change', e => {
      if (!e.target.matches || !e.target.matches('[data-mc-family]')) return;
      const body = modal.querySelector('[data-mc-body]'), chosen = e.target.value;
      body.innerHTML = render(chosen || view.auto.family) + '<div class="muted" data-mc-edit-status></div>';
      body.querySelector('[data-mc-family]').value = chosen;
    });
    modal.addEventListener('click', async e => {
      const btn = e.target.closest && e.target.closest('[data-mc-edit]');
      if (!btn) { if (e.target === modal) close(); return; }
      const act = btn.getAttribute('data-mc-edit');
      if (act === 'cancel') return close();
      btn.disabled = true;
      try {
        if (act === 'reset') await sendManual(key, null);
        else { const body = collectManual(modal, rec, view); await sendManual(key, Object.keys(body).length ? body : null); }
        close();
      } catch (err) { btn.disabled = false; status().textContent = err.message || String(err); }
    });
    document.body.appendChild(modal);
    global.BLLayerSystem?.openDialog?.(modal, { trigger, onClose: close, initialFocus: 'select' });
  }

  /* ---------- Özellik bazlı filtre paneli ----------
     Bölümler: durum, aile, yaka, kapama, kol boyu, bel/paça/boy, gövde, detay, kumaş tipi, şardon,
     gramaj, karışım, baskı yeri, sınıf kodu. Aynı bölümde seçimler VEYA, bölümler arası VE. Sonuç
     mevcut filtre altyapısına sınıf kodu kümesi olarak yazılır (kolColFilters.__modelClass__): kayıt,
     aktif filtre göstergesi ve "Filtreleri temizle" aynı kalır. Ortak panel sınıfları kullanılır. */
  // Set modelinde her parçanın kumaşı ayrı değerdir (A 150 gsm, B 200 gsm); tekrarlar bir kez sayılır.
  const fabricsOf = rec => (!rec ? [] : Array.isArray(rec.parts) && rec.parts.length ? rec.parts.map(p => p.fabric || {}) : [rec.fabric || {}]);
  const FACETS = [
    { id: 'status', tr: 'Durum', en: 'Status', of: rec => (rec ? (rec.manual ? ['classified', 'manual'] : ['classified']) : ['unclassified']), label: v => (v === 'manual' ? T('Elle düzeltilmiş', 'Corrected manually') : v === 'classified' ? T('Sınıflanmış', 'Classified') : T('Sınıflanmamış', 'Not classified')) },
    { id: 'family', tr: 'Ürün ailesi', en: 'Product family', of: rec => (rec ? [rec.family] : []), label: v => (v === '?' ? T('bilinmiyor', 'unknown') : Core.familyLabel(v, isEn() ? 'en' : 'tr')) },
    ...['neckline', 'closure', 'sleeveLength', 'waist', 'legShape', 'legLength', 'dressLength', 'silhouette', 'filling', 'construction'].map(id => ({ id, attr: id, of: rec => (rec && rec.values && rec.values[id] != null ? [rec.values[id]] : []) })),
    { id: 'details', attr: 'details', of: rec => (rec && rec.values && Array.isArray(rec.values.details) ? (rec.values.details.length ? rec.values.details : ['none']) : []), label: v => (v === 'none' ? T('Detay yok', 'No details') : Core.label('details', v, isEn() ? 'en' : 'tr')) },
    { id: 'fabricType', attr: 'fabricType', of: rec => fabricsOf(rec).map(f => f.type || '?') },
    { id: 'brushing', tr: 'Şardon', en: 'Brushing', of: rec => fabricsOf(rec).map(f => f.brushing || '-'), label: v => (v === '-' ? T('Belirtilmemiş', 'Not stated') : Core.BRUSHING[v] ? Core.BRUSHING[v][isEn() ? 'en' : 'tr'] : v) },
    { id: 'gsm', tr: 'Gramaj', en: 'Weight', of: rec => fabricsOf(rec).map(f => (f.gsm != null ? String(f.gsm) : '?')), label: v => (v === '?' ? T('bilinmiyor', 'unknown') : `${v} gsm`) },
    { id: 'composition', tr: 'Karışım', en: 'Composition', of: rec => fabricsOf(rec).map(f => (f.compositionKey ? Core.compositionShort(f.compositionKey) : '?')), label: v => (v === '?' ? T('bilinmiyor', 'unknown') : v) },
    { id: 'print', attr: 'printPlacement', of: rec => (!rec ? [] : !rec.print || !rec.print.known ? ['?'] : rec.print.places.length ? rec.print.places : ['none']), label: v => (v === 'none' ? T('Baskısız', 'No print') : Core.label('printPlacement', v, isEn() ? 'en' : 'tr')) },
    { id: 'code', tr: 'Sınıf kodu', en: 'Class code', of: rec => (rec ? [displayCode(rec)] : []), label: v => v },
  ];
  const facetName = f => (f.attr ? Core.attrName(f.attr, isEn() ? 'en' : 'tr') : T(f.tr, f.en));
  const facetLabel = (f, v) => (f.label ? f.label(v) : v === '?' ? T('bilinmiyor', 'unknown') : Core.label(f.attr, v, isEn() ? 'en' : 'tr'));
  S.facetSel = {};
  function filterRows() {
    let rows = [], filters = {};
    try { rows = Array.isArray(kolRows) ? kolRows : []; filters = kolColFilters || {}; } catch (_) { rows = []; } // eslint-disable-line no-undef
    const others = Object.entries(filters).filter(([k, set]) => k !== '__modelClass__' && set && set.size);
    if (!others.length || typeof kolFilterValue !== 'function') return rows; // eslint-disable-line no-undef
    return rows.filter(r => others.every(([k, set]) => set.has(kolFilterValue(r, k)))); // eslint-disable-line no-undef
  }
  function matches(rec, sel) {
    return FACETS.every(f => { const want = sel[f.id]; if (!want || !want.size) return true; return f.of(rec).some(v => want.has(v)); });
  }
  function applyFacets(sel) {
    const active = Object.values(sel).some(set => set && set.size);
    try {
      if (!active) delete kolColFilters.__modelClass__; // eslint-disable-line no-undef
      else {
        const ids = new Set();
        for (const row of filterRows()) { const rec = recordFor(row); if (matches(rec, sel)) ids.add(rec ? rec.classId : ''); }
        kolColFilters.__modelClass__ = ids.size ? ids : new Set(['\u0000']); // eslint-disable-line no-undef
      }
      if (typeof saveKolColState === 'function') saveKolColState(); // eslint-disable-line no-undef
    } catch (_) { /* Koleksiyon yüklü değil */ }
    repaint();
  }
  function closePanel() { const old = document.querySelector('.mcFilterPanel'); if (old) old.remove(); document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', onKey, true); }
  function outside(e) { const p = document.querySelector('.mcFilterPanel'); if (p && !p.contains(e.target) && !(e.target.closest && e.target.closest('[data-mc-filter]'))) closePanel(); }
  function onKey(e) { if (e.key === 'Escape') closePanel(); }
  function openFilter(anchor) {
    closePanel();
    if (!Core) return;
    const rows = filterRows(), counts = new Map(FACETS.map(f => [f.id, new Map()]));
    for (const row of rows) { const rec = recordFor(row); for (const f of FACETS) for (const v of new Set(f.of(rec))) counts.get(f.id).set(v, (counts.get(f.id).get(v) || 0) + 1); }
    let persisted = 0; try { persisted = kolColFilters.__modelClass__ ? kolColFilters.__modelClass__.size : 0; } catch (_) { persisted = 0; } // eslint-disable-line no-undef
    const sel = {}; for (const [k, set] of Object.entries(S.facetSel)) sel[k] = new Set(set);
    const panel = document.createElement('div');
    panel.className = 'colFilterPanel kolColFilterPanel mcFilterPanel';
    const fields = FACETS.filter(f => counts.get(f.id).size > 1 || (sel[f.id] && sel[f.id].size)).map(f => {
      const vals = [...counts.get(f.id)].sort((a, b) => b[1] - a[1] || facetLabel(f, a[0]).localeCompare(facetLabel(f, b[0]), isEn() ? 'en' : 'tr'));
      const chosen = sel[f.id] ? sel[f.id].size : 0;
      const open = chosen > 0 || ['neckline', 'details', 'fabricType', 'print'].includes(f.id);
      const search = vals.length > 8 ? `<input type="search" class="kolFabricFacetSearch" data-mc-search="${esc(f.id)}" placeholder="${esc(T('Ara…', 'Search…'))}" aria-label="${esc(`${T('Ara', 'Search')}: ${facetName(f)}`)}">` : '';
      return `<details class="kolFabricFacetField"${open ? ' open' : ''}><summary>${esc(facetName(f))}${chosen ? ` (${chosen})` : ''}</summary>${search}<div class="kolFabricFacetOptions">${vals.map(([v, n]) => `<label class="kolFabricFacetOption" data-mc-label="${esc(facetLabel(f, v).toLocaleLowerCase(isEn() ? 'en' : 'tr'))}"><input type="checkbox" data-mc-facet="${esc(f.id)}" value="${esc(v)}"${sel[f.id] && sel[f.id].has(v) ? ' checked' : ''}> <span>${esc(facetLabel(f, v))} <i>${n}</i></span></label>`).join('')}</div></details>`;
    }).join('');
    const note = persisted && !Object.values(sel).some(x => x && x.size) ? `<p class="cfpHeader">${esc(T(`Kayıtlı filtre: ${persisted} sınıf. Yeni seçim onun yerine geçer.`, `Saved filter: ${persisted} classes. A new selection replaces it.`))}</p>` : '';
    panel.innerHTML = `<div class="kolSpreadsheetFilterSort"><button type="button" data-mc-sort="1">${esc(T('A → Z', 'A → Z'))}</button><button type="button" data-mc-sort="-1">${esc(T('Z → A', 'Z → A'))}</button></div>${note}<section class="kolFabricFacetPanel"><strong>${esc(T('Özelliklere göre süz', 'Filter by attributes'))}</strong>${fields || `<p>${esc(T('Henüz süzülecek sınıf yok.', 'No classes to filter yet.'))}</p>`}</section><div class="cfpApplyRow"><button type="button" class="cfpApplySelection" data-mc-apply>${esc(T('Uygula', 'Apply'))}</button><button type="button" class="numFilterClear cfpRemoveSelection" data-mc-clear>${esc(T('Filtreyi Kaldır', 'Remove Filter'))}</button></div>`;
    document.body.appendChild(panel);
    if (global.BLFloatingPlacement && global.BLFloatingPlacement.place) global.BLFloatingPlacement.place(panel, anchor, { left: rect => rect.left - 320 });
    panel.addEventListener('change', e => {
      const box = e.target.closest && e.target.closest('[data-mc-facet]'); if (!box) return;
      const id = box.getAttribute('data-mc-facet'); sel[id] = sel[id] || new Set();
      if (box.checked) sel[id].add(box.value); else sel[id].delete(box.value);
    });
    panel.addEventListener('input', e => {
      const q = e.target.getAttribute && e.target.getAttribute('data-mc-search'); if (!q) return;
      const term = String(e.target.value || '').trim().toLocaleLowerCase(isEn() ? 'en' : 'tr');
      for (const lab of e.target.parentElement.querySelectorAll('[data-mc-label]')) lab.hidden = Boolean(term) && !lab.getAttribute('data-mc-label').includes(term);
    });
    panel.addEventListener('click', e => {
      const t = e.target.closest ? e.target.closest('button') : null; if (!t) return;
      if (t.hasAttribute('data-mc-apply')) { S.facetSel = sel; closePanel(); applyFacets(sel); }
      else if (t.hasAttribute('data-mc-clear')) { S.facetSel = {}; closePanel(); applyFacets({}); }
      else if (t.hasAttribute('data-mc-sort')) { try { kolSort = { key: '__modelClass__', dir: Number(t.getAttribute('data-mc-sort')) || 1 }; } catch (_) { /* yok */ } closePanel(); repaint(); } // eslint-disable-line no-undef
    });
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', onKey, true);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    // Yakalama aşaması: başlık tıklaması (sıralama) tetiklenmeden önce ▶ işlenir.
    document.addEventListener('click', event => {
      const filterBtn = event.target && event.target.closest ? event.target.closest('[data-mc-filter]') : null;
      if (filterBtn) { event.preventDefault(); event.stopPropagation(); if (document.querySelector('.mcFilterPanel')) closePanel(); else openFilter(filterBtn); return; }
      const btn = event.target && event.target.closest ? event.target.closest('[data-mc-run]') : null;
      if (!btn) return;
      event.preventDefault(); event.stopPropagation();
      if (document.querySelector('.mcRunMenu')) closeRunMenu(); else openRunMenu(btn);
    }, true);
    // Hücreye çift tık: elle düzeltme penceresi (tablo bu sütunu düzenlenemez saydığı için çakışma yok).
    document.addEventListener('dblclick', event => {
      // Hedef çoğu zaman hücrenin üstündeki seçim katmanıdır: hücre tıklanan noktadan bulunur.
      let td = event.target && event.target.closest ? event.target.closest('#kolTable td[data-mc]') : null;
      if (!td && document.body.dataset.activeTab === 'koleksiyon' && typeof document.elementsFromPoint === 'function') td = document.elementsFromPoint(event.clientX, event.clientY).map(el => el.closest && el.closest('#kolTable td[data-mc]')).find(Boolean) || null;
      if (!td || event.defaultPrevented) return;
      event.preventDefault();
      openEditor(td.getAttribute('data-mc'), td);
    });
  }
  function cancel() { if (S.controller) S.controller.abort(); }

  global.BLModelClassUI = Object.freeze({ ensure, text, cell, chipModel, chipKey, detail, headerTitle, headerExtras, openFilter, openRunMenu, openEditor, syncFabric, contextActions, matches, FACETS, filterValue, filterLabel, runManual, runNow: () => { S.lastAutoAt = 0; return runAuto(); }, cancel, status: () => ({ loaded: S.status, run: S.runStatus ? { ...S.runStatus } : null, count: S.records.size }) });
})(typeof window !== 'undefined' ? window : globalThis);
