/* Buyer Log — İçe aktarmada PLM lisansı.
 *
 * Model adından lisans tahmini yerine PLM genel bilgisindeki (GetStyle
 * GeneralInformation) licenseBrand/licenseCharacter kullanılır:
 *   - resolved    → karakter adı lisans kaynağı olur (PLM→ASAS çevirisi
 *                   Hat/Kategori ile aynı sözlükten geçer)
 *   - unlicensed  → lisans boş, soru yok
 *   - needs-character → yalnız bunlar kullanıcıya PLM'in karakter listesiyle
 *                   sorulur; seçilmeyen satır mevcut akışa bırakılır
 *   - missing / unavailable / PLM'e ulaşılamadı → mevcut soru akışı aynen
 *                   (ad tahmini en fazla önseçimdir)
 * suggestedLicenseBrand* (PLM AI önerisi) asıl değer olarak kullanılmaz.
 * Bu istemci CoreNectum'a doğrudan bağlanmaz; sunucu route'larını kullanır. */
(function (global) {
  'use strict';
  if (global.BLPlmLicenseResolver) return;

  const BATCH = 100;
  const isEn = () => typeof appLang !== 'undefined' && appLang === 'en';
  const L = (tr, en) => (isEn() ? en : tr);
  const esc = value => (typeof escapeHtml === 'function' ? escapeHtml(String(value == null ? '' : value))
    : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])));
  const text = value => String(value == null ? '' : value).trim();
  const toast = (message, options) => { try { global.showToast?.(message, { icon: false, ...(options || {}) }); } catch (_) { /* yalnız bildirim */ } };

  async function requestJson(url, options) {
    const response = await fetch(url, { cache: 'no-store', ...(options || {}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok === false) {
      throw Object.assign(new Error(payload.error || L('PLM lisans bilgisi okunamadı.', 'PLM licence data could not be read.')), { code: payload.code || '' });
    }
    return payload;
  }

  async function resolveItems(items, onLinks) {
    const results = new Map();
    for (let index = 0; index < items.length; index += BATCH) {
      const payload = await requestJson('/api/plm/license/resolve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: items.slice(index, index + BATCH) }),
      });
      if (payload.styleLinks && typeof onLinks === 'function') { try { onLinks(payload.styleLinks); } catch (_) { /* bağlantı haritası tazeleme isteğe bağlı */ } }
      for (const result of Array.isArray(payload.results) ? payload.results : []) results.set(text(result.plmId), result);
    }
    return results;
  }

  async function characterOptions(brand) {
    const query = new URLSearchParams({ licenseBrandId: String(brand.id), brandName: text(brand.name) });
    const payload = await requestJson('/api/plm/license-characters?' + query.toString());
    return Array.isArray(payload.items) ? payload.items : [];
  }

  /* needs-character satırları: marka başına seçenek listesi bir kez alınır.
     Kullanıcı satır satır seçer; boş bırakılan satır mevcut akışa kalır. */
  function askCharacters(entries) {
    return new Promise(resolve => {
      const brands = new Map();
      entries.forEach(entry => { const key = String(entry.result.brand.id); if (!brands.has(key)) brands.set(key, entry.result.brand); });
      const modal = document.createElement('div');
      modal.className = 'cpaModalOverlay';
      const title = L('PLM lisans karakteri seçin', 'Choose the PLM licence character');
      modal.innerHTML = `<div class="cpaModal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header>
        <div><b>${esc(title)}</b><small>${esc(L('Bu modellerde PLM lisans markası dolu ama karakter boş. Seçenekler PLM karakter listesinden gelir; boş bırakılan model mevcut lisans sorusuna kalır.', 'These styles have a licence brand in PLM but no character. Options come from the PLM character list; styles left empty fall back to the existing licence question.'))}</small></div>
        <button type="button" data-lic-cancel aria-label="${esc(L('Kapat', 'Close'))}">×</button></header>
        <div class="cpaModalBody"><div class="cpaScroll"><table class="cpaTable"><thead><tr>
          <th>PLM</th><th>${esc(L('Model', 'Style'))}</th><th>${esc(L('Lisans markası', 'Licence brand'))}</th><th>${esc(L('Karakter', 'Character'))}</th>
        </tr></thead><tbody>${entries.map((entry, index) => `<tr>
          <td>${esc(entry.plmId)}</td><td>${esc(entry.styleName || '—')}</td><td>${esc(entry.result.brand.name || '—')}</td>
          <td><select data-lic-row="${index}" data-lic-brand="${esc(entry.result.brand.id)}" disabled><option value="">${esc(L('Yükleniyor…', 'Loading…'))}</option></select></td>
        </tr>`).join('')}</tbody></table></div><p class="cpaEmpty" data-lic-status role="status"></p></div>
        <footer><button type="button" class="cpaBtn ghost" data-lic-cancel>${esc(L('İçe aktarmayı iptal et', 'Cancel import'))}</button>
        <button type="button" class="cpaBtn" data-lic-ok>${esc(L('Devam', 'Continue'))}</button></footer></div>`;
      let releaseKeyboard = () => {};
      const finish = value => { releaseKeyboard(); modal.remove(); resolve(value); };
      modal.querySelectorAll('[data-lic-cancel]').forEach(el => { el.onclick = () => finish({ cancelled: true, picks: new Map() }); });
      modal.querySelector('[data-lic-ok]').onclick = () => {
        const picks = new Map();
        modal.querySelectorAll('select[data-lic-row]').forEach(select => {
          const option = select.selectedOptions[0];
          if (!select.value || !option) return;
          picks.set(Number(select.dataset.licRow), { id: Number(select.value), name: option.dataset.name || '', displayName: option.textContent || '' });
        });
        finish({ cancelled: false, picks });
      };
      document.body.appendChild(modal);
      releaseKeyboard = global.BLUI?.bindDialogKeyboard?.(modal, { onEscape: () => finish({ cancelled: true, picks: new Map() }) }) || (() => {});
      if (global.BLMotionPlus?.enabled?.()) global.BLMotionPlus.play('overlay', modal.querySelector('.cpaModal'));
      const status = modal.querySelector('[data-lic-status]');
      brands.forEach(async (brand, key) => {
        const selects = [...modal.querySelectorAll(`select[data-lic-brand="${CSS.escape(key)}"]`)];
        try {
          const options = await characterOptions(brand);
          const html = `<option value="">${esc(L('— Seçilmedi (mevcut soru) —', '— Not chosen (existing question) —'))}</option>`
            + options.map(item => `<option value="${esc(item.id)}" data-name="${esc(item.name)}">${esc(item.displayName || item.name)}</option>`).join('');
          selects.forEach(select => { select.innerHTML = html; select.disabled = false; });
        } catch (error) {
          selects.forEach(select => { select.innerHTML = `<option value="">${esc(L('Liste alınamadı', 'List unavailable'))}</option>`; });
          status.textContent = L('Bazı karakter listeleri PLM\'den alınamadı; o modeller mevcut lisans sorusuna kalır.', 'Some character lists could not be read from PLM; those styles fall back to the existing licence question.');
        }
      });
    });
  }

  /* rows: kolPlmNormalizeDirectRecord / PLM Excel normalize satırları.
     options.translate(token) → ASAS lisans değeri (kolPlmTranslate('license')). */
  async function applyToRows(rows, options = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const byPlm = new Map();
    list.forEach(row => {
      const plmId = text(row && row.plmId);
      if (!plmId) return;
      if (!byPlm.has(plmId)) byPlm.set(plmId, { plmId, styleId: text(row._plmStyleId), styleName: text(row.modelKod), rows: [] });
      byPlm.get(plmId).rows.push(row);
    });
    if (!byPlm.size) return { cancelled: false, applied: 0, asked: 0 };
    let results;
    try {
      if (byPlm.size > 20) toast(L(`PLM lisans bilgisi okunuyor · ${byPlm.size} model`, `Reading PLM licence data · ${byPlm.size} styles`));
      results = await resolveItems([...byPlm.values()].map(item => ({ plmId: item.plmId, styleId: item.styleId || undefined })), options.onLinks);
    } catch (error) {
      toast(L('PLM lisans bilgisi alınamadı; lisans mevcut akışla belirlenecek.', 'PLM licence data could not be read; the licence will be set with the existing flow.'), { duration: 8000 });
      return { cancelled: false, applied: 0, asked: 0, unavailable: true, error };
    }
    const tokens = new Map();
    const needs = [];
    byPlm.forEach((item, plmId) => {
      const result = results.get(plmId);
      if (!result) return;
      if (result.status === 'resolved' || result.status === 'unlicensed') tokens.set(plmId, { token: text(result.token), result });
      else if (result.status === 'needs-character' && result.brand && result.brand.id) needs.push({ plmId, styleName: item.styleName, result });
    });
    if (needs.length && options.ask !== false) {
      const answer = await askCharacters(needs);
      if (answer.cancelled) return { cancelled: true, applied: 0, asked: needs.length };
      answer.picks.forEach((pick, index) => {
        const entry = needs[index];
        if (entry && pick.displayName) tokens.set(entry.plmId, { token: text(pick.displayName), result: { ...entry.result, status: 'resolved', character: pick } });
      });
    }
    const translate = typeof options.translate === 'function' ? options.translate : () => '';
    let applied = 0;
    tokens.forEach(({ token, result }, plmId) => {
      for (const row of byPlm.get(plmId).rows) {
        row._plmSource = { ...(row._plmSource || {}), brandToken: token, licenseSource: 'plm', licenseBrand: text(result.brand && result.brand.name), licenseStatus: result.status };
        row.lisans = token ? text(translate(token)) : '';
        applied += 1;
      }
    });
    return { cancelled: false, applied, asked: needs.length };
  }

  const api = { applyToRows, resolveItems, characterOptions };
  global.BLPlmLicenseResolver = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
