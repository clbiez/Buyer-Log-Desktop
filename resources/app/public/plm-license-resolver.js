/* Buyer Log — PLM lisansı, içe aktarmadan SONRA arka planda.
 *
 * İçe aktarma lisans için PLM'yi beklemez: satırlar mevcut akışla (model
 * adından tahmin + ASAS çevirisi) yazılır; ardından bu kuyruk PLM genel
 * bilgisindeki (GetStyleGeneralInformation) lisans markası/karakterini okur
 * ve Koleksiyon'a yazar.
 *   - Sıra: istek başına BATCH model, istekler arka arkaya; sunucu da modelleri
 *     tek tek okur (PLM'ye tek eşzamanlı çağrı). İptal: cancel(), bildirimdeki
 *     "Durdur" ya da çalışma alanı değişimi; açık istek AbortController ile
 *     kesilir, yazılmamış sonuçlar atılır.
 *   - Yazma yalnız BLCollectionSpreadsheetBridge.batchEdit ile (geri alınabilir,
 *     source 'plm-licence'); açık pencere, süren içe aktarma/senkron ya da
 *     yazılmakta olan hücre varken beklenir (deps.isBusy).
 *   - Sahiplik (kolPlmClassifyChanges ile aynı kural): lisans boşsa ya da
 *     içe aktarmanın yazdığı son PLM değeriyle (_plmValues.lisans) aynıysa
 *     yazılır. Kullanıcının girdiği değer ezilmez.
 *   - resolved        → aynı PLM ID'nin ASAS siparişindeki tek lisans
 *                       (deps.knownValue), yoksa onaylı ASAS karşılığı
 *                       (deps.translate); karşılık yoksa yazılmaz, satır
 *                       'untranslated' işaretlenir
 *   - unlicensed      → lisans boşaltılır (sahiplik kuralı izin verirse)
 *   - needs-character → pencere açılmaz; satır işaretlenir, kullanıcı PLM
 *                       kartında seçer (applyChoice)
 *   - missing / unavailable / PLM'e ulaşılamadı → satıra dokunulmaz
 * suggestedLicenseBrand* (PLM AI önerisi) asıl değer olarak kullanılmaz.
 * Bu istemci CoreNectum'a doğrudan bağlanmaz; sunucu route'larını kullanır. */
(function (global) {
  'use strict';
  if (global.BLPlmLicenseResolver) return;

  const BATCH = 10;            // istek başına model
  const APPLY_EVERY = 50;      // bu kadar sonuç birikince Koleksiyon'a yazılır
  const BUSY_RETRY_MS = 1500;  // arayüz meşgulken yeniden deneme aralığı
  const PROGRESS_TOAST_MIN = 20;
  const STATUS_WRITE = new Set(['resolved', 'unlicensed']);
  const STATUS_KNOWN = new Set(['resolved', 'unlicensed', 'needs-character']);

  const isEn = () => typeof appLang !== 'undefined' && appLang === 'en';
  const L = (tr, en) => (isEn() ? en : tr);
  const text = value => String(value == null ? '' : value).trim();
  const toast = (message, options) => { try { return global.showToast?.(message, { icon: false, ...(options || {}) }); } catch (_) { return null; } };
  const bridge = () => global.BLCollectionSpreadsheetBridge;
  const own = (object, key) => Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);
  const same = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});

  async function requestJson(url, options) {
    const response = await fetch(url, { cache: 'no-store', ...(options || {}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      throw Object.assign(new Error(payload.error || L('PLM lisans bilgisi okunamadı.', 'PLM licence data could not be read.')), { code: payload.code || '' });
    }
    return payload;
  }

  async function characterOptions(brand, options = {}) {
    const query = new URLSearchParams({ licenseBrandId: String(brand && brand.id), brandName: text(brand && brand.name) });
    const payload = await requestJson('/api/plm/license-characters?' + query.toString(), { signal: options.signal });
    return Array.isArray(payload.items) ? payload.items : [];
  }

  /* ---------------- Koleksiyon'a yazma ---------------- */
  function indexRows(rows, normalizeId) {
    const map = new Map();
    (Array.isArray(rows) ? rows : []).forEach(row => {
      const id = normalizeId(row && row.plmId);
      if (!id) return;
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(row);
    });
    return map;
  }
  function effectiveLicence(row, rows) {
    const groups = global.BLCollectionModelGroups;
    return text(groups?.effectiveValue ? groups.effectiveValue(row, 'lisans', rows) : row && row.lisans);
  }
  /* Değer PLM'e mi ait (boş ya da son PLM değerine eşit)? Kural tek yerde:
     BLCollectionModelGroups.kolPlmClassifyChanges. */
  function ownedByPlm(row, current, next) {
    const classify = global.BLCollectionModelGroups?.kolPlmClassifyChanges;
    if (typeof classify === 'function') {
      return classify({ target: row, changes: [{ key: 'lisans', from: current, to: next }] }).apply.length === 1;
    }
    return !current || (own(row && row._plmValues, 'lisans') && text(row._plmValues.lisans) === current);
  }
  function resultMeta(result, mark) {
    const brand = result && result.brand || null;
    return {
      licenseStatus: mark || text(result && result.status),
      licenseBrand: text(brand && brand.name),
      licenseBrandId: brand && brand.id != null ? String(brand.id) : '',
      licenseToken: text(result && result.token),
    };
  }
  function emptyTotals() { return { written: 0, kept: 0, needsCharacter: [], untranslated: [], unavailable: 0, missing: 0, readonly: false }; }

  /* results: /api/plm/license/resolve sonuçları. options.force: kullanıcı
     kartta seçti (sahiplik kuralı atlanır). Dönen özet bildirim içindir. */
  function applyResults(results, d = {}, options = {}) {
    const out = emptyTotals();
    const api = bridge();
    const list = Array.isArray(results) ? results : [];
    if (!list.length) return out;
    if (!api || typeof api.rows !== 'function' || typeof api.batchEdit !== 'function' || (api.canEdit && !api.canEdit())) {
      out.readonly = true;
      return out;
    }
    const normalizeId = typeof d.normalizeId === 'function' ? d.normalizeId : text;
    const translate = typeof d.translate === 'function' ? d.translate : () => '';
    const rows = api.rows();
    const byPlm = indexRows(rows, normalizeId);
    const ops = [];
    const written = new Set();
    const plans = [];
    for (const result of list) {
      const plmId = normalizeId(result && result.plmId);
      const editable = (byPlm.get(plmId) || []).filter(row => !api.canEditRow || api.canEditRow(row.id));
      if (!editable.length) continue;
      // Aynı PLM ID'nin ASAS siparişindeki tek lisans (içe aktarma çevirisindeki
      // önceliğin aynısı) PLM adının çevirisinden önce gelir. Kullanıcı seçiminde kullanılmaz.
      const known = !options.force && STATUS_KNOWN.has(result.status) && typeof d.knownValue === 'function' ? text(d.knownValue(plmId)) : '';
      if (!known && result.status === 'needs-character' && result.brand && result.brand.id) {
        plans.push({ plmId, mark: 'needs-character', result });
        out.needsCharacter.push(editable[0].id);
        continue;
      }
      if (!known && !STATUS_WRITE.has(result.status)) {
        if (result.status === 'unavailable') out.unavailable += 1; else out.missing += 1;
        continue;
      }
      const value = known || (result.status === 'unlicensed' ? '' : text(translate(text(result.token))));
      if (!value && result.status !== 'unlicensed') {
        plans.push({ plmId, mark: 'untranslated', result });
        out.untranslated.push(editable[0].id);
        continue;
      }
      let kept = false;
      for (const row of editable) {
        const current = effectiveLicence(row, rows);
        if (current === value) continue;
        if (!options.force && !ownedByPlm(row, current, value)) { kept = true; continue; }
        const check = typeof api.validateValue === 'function' ? api.validateValue(row.id, 'lisans', value) : { ok: true };
        if (!check || !check.ok) continue; // bağlı renk satırı: değer ana satırdan gelir
        ops.push({ rowId: row.id, key: 'lisans', value });
        written.add(plmId);
      }
      if (kept) out.kept += 1;
      plans.push({ plmId, value, result });
    }
    const edit = ops.length ? api.batchEdit(ops, { source: options.source || 'plm-licence' }) : null;
    if (edit && edit.ok && edit.changed) out.written = written.size;

    // İz: lisansın kaynağı ve PLM durumu. Satırlar batchEdit sonrası yeniden
    // okunur (model grubu yazımı satır nesnelerini yenileyebilir).
    const fresh = api.rows();
    const freshByPlm = indexRows(fresh, normalizeId);
    let metaChanged = false;
    for (const plan of plans) {
      for (const row of freshByPlm.get(plan.plmId) || []) {
        const source = { ...(row._plmSource || {}), ...resultMeta(plan.result, plan.mark) };
        if (!plan.mark && effectiveLicence(row, fresh) === plan.value) {
          source.licenseSource = 'plm';
          const values = { ...(row._plmValues || {}) };
          if (plan.value) values.lisans = plan.value; else delete values.lisans;
          if (!same(values, row._plmValues)) { row._plmValues = values; metaChanged = true; }
        }
        if (!same(source, row._plmSource)) { row._plmSource = source; metaChanged = true; }
      }
    }
    if (metaChanged) {
      try { api.saveRows?.(); } catch (error) { console.warn('PLM lisans izi kaydedilemedi:', error); }
      try { api.render?.(); } catch (_) { /* yalnız görünüm */ }
    }
    return out;
  }

  /* Kullanıcı PLM kartında karakter seçti: değer yazılır (sahiplik kuralı
     atlanır; seçimi kullanıcı yaptı). Onaylı ASAS karşılığı yoksa seçilen ad
     olduğu gibi yazılır; hücre ASAS dışı değeri ⚠ ile gösterir. */
  function applyChoice(choice, d = {}) {
    const character = choice && choice.character || null;
    const token = text(character && (character.displayName || character.name));
    if (!token || !choice.plmId) return null;
    const translate = typeof d.translate === 'function' ? d.translate : () => '';
    return applyResults([{ plmId: choice.plmId, status: 'resolved', token, brand: choice.brand || null, character }],
      { ...d, translate: value => text(translate(value)) || value }, { force: true, source: 'plm-card-licence' });
  }

  /* ---------------- Arka plan kuyruğu ---------------- */
  const queue = new Map();
  let deps = {};
  let job = null;

  function contextOf(d) { try { return typeof d.contextKey === 'function' ? String(d.contextKey()) : ''; } catch (_) { return ''; } }
  function busy(d) { try { return typeof d.isBusy === 'function' && Boolean(d.isBusy()); } catch (_) { return false; } }
  function wait(ms, signal) {
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', done);
    });
  }
  function addTotals(total, part) {
    total.written += part.written; total.kept += part.kept; total.unavailable += part.unavailable; total.missing += part.missing;
    total.needsCharacter.push(...part.needsCharacter); total.untranslated.push(...part.untranslated);
    total.readonly = total.readonly || part.readonly;
  }

  async function flush(current, pending) {
    if (!pending.size) return;
    while (busy(deps) && !current.controller.signal.aborted) await wait(BUSY_RETRY_MS, current.controller.signal);
    if (current.controller.signal.aborted) return;
    if (contextOf(deps) !== current.context) { stop(current, 'context'); return; }
    const results = [...pending.values()];
    pending.clear();
    addTotals(current.totals, applyResults(results, deps));
  }

  async function run(current) {
    const pending = new Map();
    const signal = current.controller.signal;
    try {
      while (queue.size && !signal.aborted) {
        if (contextOf(deps) !== current.context) { stop(current, 'context'); break; }
        const items = [...queue.values()].slice(0, BATCH);
        items.forEach(item => queue.delete(item.plmId));
        const payload = await requestJson('/api/plm/license/resolve', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items }), signal,
        });
        if (payload.styleLinks && typeof deps.onLinks === 'function') { try { deps.onLinks(payload.styleLinks); } catch (_) { /* bağlantı haritası tazeleme isteğe bağlı */ } }
        for (const result of Array.isArray(payload.results) ? payload.results : []) pending.set(text(result.plmId), result);
        if (pending.size >= APPLY_EVERY) await flush(current, pending);
      }
      if (!signal.aborted) await flush(current, pending);
    } catch (error) {
      if (!signal.aborted) { current.error = error; queue.clear(); }
    } finally {
      if (job === current) job = null;
      if (typeof current.progressClose === 'function') { try { current.progressClose(); } catch (_) { /* bildirim zaten kapanmış olabilir */ } }
      report(current);
      // İptalden sonra kuyruğa girenler (ör. yeni çalışma alanında içe aktarma) yeni işle sürer.
      if (!job && queue.size) start();
    }
    return current.totals;
  }

  function stop(current, reason) {
    if (!current || current.controller.signal.aborted) return;
    current.reason = reason || 'cancel';
    current.controller.abort();
  }

  function start() {
    const current = { controller: new AbortController(), context: contextOf(deps), totals: emptyTotals(), reason: '', error: null, progressClose: null };
    job = current;
    if (queue.size > PROGRESS_TOAST_MIN) {
      current.progressClose = toast(L(`PLM lisansları arka planda okunuyor · ${queue.size} model`, `Reading PLM licences in the background · ${queue.size} styles`), {
        duration: 8000,
        actions: [{ id: 'stop', label: L('Durdur', 'Stop') }],
        onAction: (id, context) => { if (id === 'stop') { cancel('user'); context?.close?.(); } },
      });
    }
    current.done = run(current);
    return current;
  }

  /* items: [{ plmId, styleId? }] — plmId normalize edilmiş olmalı. nextDeps
     her çağrıda tazelenir (çeviri sözlüğü, çalışma alanı). */
  function enqueue(items, nextDeps = {}) {
    deps = nextDeps || {};
    if (job && job.context !== contextOf(deps)) { queue.clear(); stop(job, 'context'); }
    let added = 0;
    (Array.isArray(items) ? items : []).forEach(item => {
      const plmId = text(item && item.plmId);
      if (!plmId || queue.has(plmId)) return;
      const styleId = Number(item.styleId);
      queue.set(plmId, Number.isSafeInteger(styleId) && styleId > 0 ? { plmId, styleId } : { plmId });
      added += 1;
    });
    if (!job && queue.size) start();
    return { queued: added, done: job ? job.done : Promise.resolve(emptyTotals()) };
  }

  function cancel(reason) {
    queue.clear();
    if (job) stop(job, reason || 'cancel');
  }

  /* ---------------- Bildirim ---------------- */
  function report(current) {
    const t = current.totals;
    if (current.reason === 'user') { toast(L('PLM lisans okuması durduruldu.', 'PLM licence reading stopped.')); return; }
    if (current.reason) return; // bağlam değişti / programatik iptal: sessiz
    if (current.error) {
      const noSession = /CORENECTUM_API_TOKEN_(REQUIRED|INVALID)/.test(String(current.error.code || ''));
      toast(noSession
        ? L('PLM oturumu yok; lisans PLM\'den okunamadı, model adından belirlenen değer kaldı.', 'No PLM session; the licence could not be read from PLM and the value set from the style name was kept.')
        : L('PLM lisans bilgisi okunamadı; lisans model adından belirlenen değerle kaldı.', 'PLM licence data could not be read; the licence set from the style name was kept.'), { duration: 9000 });
      return;
    }
    const parts = [];
    if (t.written) parts.push(L(`${t.written} modelde lisans yazıldı`, `licence written for ${t.written} style(s)`));
    if (t.needsCharacter.length) parts.push(L(`${t.needsCharacter.length} modelde lisans karakteri eksik (PLM kartından seçin)`, `licence character missing for ${t.needsCharacter.length} style(s) (choose it in the PLM card)`));
    if (t.untranslated.length) parts.push(L(`${t.untranslated.length} modelde PLM lisansının onaylı ASAS karşılığı yok`, `${t.untranslated.length} style(s) have no approved ASAS value for the PLM licence`));
    if (t.unavailable) parts.push(L(`${t.unavailable} model PLM'den okunamadı`, `${t.unavailable} style(s) could not be read from PLM`));
    if (!parts.length) return;
    const flagged = [...t.needsCharacter, ...t.untranslated];
    const attention = flagged.length || t.unavailable;
    const canOpen = flagged.length && typeof deps.openCard === 'function';
    toast(L('PLM lisansı: ', 'PLM licence: ') + parts.join(' · ') + '.', {
      kind: attention ? 'warning' : 'info',
      duration: attention ? 12000 : 6000,
      actions: canOpen ? [{ id: 'card', label: L('PLM kartını aç', 'Open PLM card'), primary: true }] : [],
      onAction: canOpen ? (id, context) => { if (id === 'card') { deps.openCard(flagged[0]); context?.close?.(); } } : undefined,
    });
  }

  const api = {
    enqueue, cancel, applyResults, applyChoice, characterOptions,
    isRunning: () => Boolean(job),
    pendingCount: () => queue.size,
    BATCH, APPLY_EVERY,
  };
  global.BLPlmLicenseResolver = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
