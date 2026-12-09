/* Genel Bakış widget değer filtreleri (OAB Küp, FOB Sonrası, TR/YD, INTAKE)
   için ortak "Tümünü seç" davranışı. Modüller listeyi kendisi çizer; bu
   yardımcı yalnız görünen (aramayla süzülmüş) değerlerin seçimini topluca
   tersine çevirir ve seçim sınırını aşan bir filtrenin uygulanmasını engeller.
   Kural:
   - Düğme yalnız listede görünen değerleri etkiler; aramada gizli kalan
     seçimler korunur.
   - Görünenlerin hepsi seçiliyse düğme "Seçimi kaldır" olur.
   - Seçim modülün kaydettiği sınırı (ör. 500) aşarsa Uygula kapanır ve
     uyarı görünür; değerler sessizce kesilmez. */
(function (root) {
  'use strict';

  /* Saf hesaplar: DOM'a dokunmaz; birim test edilir. */
  function allSelected(selected, visible) {
    return visible.length > 0 && visible.every(value => selected.has(value));
  }
  function toggleVisible(selected, visible) {
    const remove = allSelected(selected, visible);
    for (const value of visible) {
      if (remove) selected.delete(value); else selected.add(value);
    }
    return !remove;
  }
  function overLimit(selected, max) {
    return Number.isFinite(max) && max > 0 && selected.size > max;
  }

  function attach(options) {
    const { popover, list, selected, redraw, max, text } = options || {};
    const actions = popover && popover.querySelector('.intakeFilterActions');
    if (!actions || !list || !selected || typeof redraw !== 'function' || typeof text !== 'function') return { sync() {} };
    const apply = actions.querySelector('.primary');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tbtn intakeFilterSelectAll';
    button.dataset.filterSelectAll = '';
    actions.prepend(button);
    const warning = document.createElement('div');
    warning.className = 'intakeConfigEmpty intakeFilterLimitNote';
    warning.setAttribute('role', 'status');
    warning.hidden = true;
    actions.before(warning);
    const visibleValues = () => [...list.querySelectorAll('input[type="checkbox"]')].map(input => input.value);
    const sync = () => {
      const visible = visibleValues();
      const all = allSelected(selected, visible);
      button.textContent = all ? text('Seçimi kaldır', 'Clear selection') : text('Tümünü seç', 'Select all');
      button.title = all
        ? text('Listede görünen değerlerin seçimini kaldırır.', 'Clears the values shown in the list.')
        : text('Listede görünen tüm değerleri seçer.', 'Selects every value shown in the list.');
      button.disabled = !visible.length;
      const over = overLimit(selected, max);
      warning.hidden = !over;
      warning.textContent = over
        ? text(`En fazla ${max} değer seçilebilir (${selected.size} seçili). Aramayı daraltın; tüm değerler için Temizle ile filtreyi kaldırın.`, `Up to ${max} values can be selected (${selected.size} selected). Narrow the search; to include every value, remove the filter with Clear.`)
        : '';
      if (apply) apply.disabled = over;
    };
    button.addEventListener('click', () => { toggleVisible(selected, visibleValues()); redraw(); sync(); });
    // Modülün kendi change dinleyicisi seçimi önce günceller (kayıt sırası).
    popover.addEventListener('change', event => { if (event.target.matches('input[type="checkbox"]')) sync(); });
    // Liste her yeniden çizimde (arama, yüklenen değerler, Temizle) etiket güncel kalır.
    if (typeof root.MutationObserver === 'function') new root.MutationObserver(sync).observe(list, { childList: true });
    sync();
    return { sync };
  }

  const api = { attach, allSelected, toggleVisible, overLimit };
  root.BLFilterValueSelect = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
