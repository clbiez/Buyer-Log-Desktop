/* ===================================================================
   v7.31 — MODEL ADINA SAĞ TIK MENÜSÜ

   Kullanıcı talebi (birebir): "e-mail tarama butonlarını tablolardan kaldır.
   E-mail taramasını model adına sağ tıklayarak açılacak olan pencerede seçmek
   istiyorum. Ayrıca tools kısmındaki araçlar da modellere sağ tıkladığımda
   açılır pencere ile görebileyim."

   TASARIM KARARLARI

   1) ARAÇLAR KOPYALANMAZ, ÇALIŞTIRILIR. Araçlar menüsündeki düğmeler gerçek
      DOM düğümleridir (app-main.js onları araç çubuğundan menüye TAŞIR). Menü
      burada yeniden yazılsaydı iki ayrı işlem yolu doğar ve zamanla birbirinden
      ayrılırdı. Bu yüzden sağ tık menüsü o düğmeleri canlı okur, seçilince
      GERÇEK düğmeye tıklar. Yeni bir araç eklendiğinde burada hiçbir şey
      değişmesi gerekmez.

   2) HANGİ SATIRA UYGULANACAĞI GİZLİ KALMAZ. Araçların çoğu SEÇİLİ satırlara
      göre çalışır. Sağ tıklanan satır seçili değilken aracı çalıştırmak,
      kullanıcının bakmadığı bir kümeye işlem yapmak olurdu. Bu yüzden sağ
      tıklanan satır seçili değilse yalnız o satır seçilir (Excel/Dosya
      Gezgini davranışı) ve menü başlığı neye uygulanacağını yazar.

   3) MODEL ADI HÜCRESİ. Satır araçları yalnız burada açılır; CP / Orders
      tablolarında tüm hücreler ayrıca ortak kopyalama menüsünü taşır.
   =================================================================== */
(() => {
  'use strict';

  const MODEL_COLUMN_KEYS = new Set(['Model Name', 'Model Adı', 'modelName', 'model']);
  const TABLES = [
    { sel: '#cpTable', module: 'cp', tools: 'cpToolsMenu', excel: 'cpExcelMenu' },
    { sel: '#ordersTable', module: 'orders', tools: 'ordersToolsMenu' },
    { sel: '#kolTable', module: 'collection', tools: 'kolToolsMenu', excel: 'kolExcelMenu' },
    // Alt detay raporu çekmecesi (BLDetailDrawer): yalnız ortak kopyalama menüsü.
    { sel: '#blDetailTable', module: 'detail', tools: '' },
  ];

  const en = () => typeof appLang !== 'undefined' && appLang === 'en';
  const T = (tr, enText) => (en() ? enText : tr);
  const esc = value => (typeof escapeHtml === 'function' ? escapeHtml(String(value == null ? '' : value))
    : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])));

  let menu = null;

  function close() {
    menu?.remove();
    menu = null;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onOutside, true);
  }
  function onKey(event) {
    if (event.key !== 'Escape' || !menu) return;
    event.preventDefault(); event.stopImmediatePropagation();
    close();
  }
  function onOutside(event) { if (menu && !menu.contains(event.target)) close(); }

  /* Sağ tıklanan hücrenin sütun anahtarı. Hücrelerde data-k yok; başlık
     satırındaki th'lerde var, aynı sıradaki th okunur. */
  function columnKeyOfCell(table, cell) {
    const row = cell.parentElement;
    if (!row) return '';
    const index = [...row.children].indexOf(cell);
    if (index < 0) return '';
    const heads = table.querySelectorAll('thead tr.colRow th');
    const head = heads[index];
    return head ? String(head.dataset.k || '') : '';
  }

  function rowIdOfCell(cell) {
    const row = cell.closest('tr');
    if (!row) return '';
    return String(row.dataset.id || row.getAttribute('data-shipid') || row.getAttribute('data-kolid') || '');
  }

  function selectionSetFor(module) {
    if (module === 'collection') return typeof window.BLGetCollectionSelected === 'function' ? window.BLGetCollectionSelected() : null;
    const state = window.state;
    if (!state) return null;
    if (module === 'cp') return state.cpSelected;
    if (module === 'orders') return state.ordersSelected;
    return null;
  }

  /* Araçlar menüsündeki GERÇEK düğümleri okur. Etiket ve simge o düğmeden
     alınır; seçilince o düğmeye tıklanır. */
  function toolEntries(toolsMenuId) {
    const host = document.getElementById(toolsMenuId);
    if (!host) return [];
    return [...host.querySelectorAll('button')]
      .filter(button => !button.disabled && button.offsetParent !== null || !button.disabled)
      .map(button => {
        const label = String(button.textContent || '').trim() || String(button.title || '').trim();
        const icon = button.querySelector('use')?.getAttribute('href') || '';
        return label ? { label, icon, run: () => button.click() } : null;
      })
      .filter(Boolean);
  }

  function render(items, x, y, headline, options = {}) {
    close();
    menu = document.createElement('div');
    menu.className = 'rowCtxMenu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML = `${headline ? `<div class="rowCtxHead">${esc(headline)}</div>` : ''}${items.map((item, index) => (item.separator
      ? '<div class="rowCtxSep"></div>'
      : `<button type="button" class="rowCtxItem" role="menuitem" data-ctx="${index}">${item.icon ? `<svg class="ic"><use href="${esc(item.icon)}"/></svg>` : '<span class="rowCtxDot"></span>'}<span>${esc(item.label)}</span>${item.key ? `<kbd class="rowCtxKey">${esc(item.key)}</kbd>` : ''}</button>`)).join('')}`;
    // Detay çekmecesi gibi üst katmanlarda menü katmanın altında kalmasın.
    if (options.zIndex) menu.style.zIndex = String(options.zIndex);
    document.body.appendChild(menu);

    // Ekrandan taşmasın: menü imlecin yanına, sığmıyorsa içeri doğru açılır.
    const rect = menu.getBoundingClientRect();
    const left = Math.max(6, Math.min(x, window.innerWidth - rect.width - 6));
    const top = Math.max(6, Math.min(y, window.innerHeight - rect.height - 6));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    menu.addEventListener('click', event => {
      const button = event.target.closest('[data-ctx]');
      if (!button) return;
      const item = items[Number(button.dataset.ctx)];
      close();
      try { item?.run?.(); } catch (error) { if (typeof showToast === 'function') showToast(String(error && error.message || error)); }
    });
    document.addEventListener('keydown', onKey, true);
    // pointerdown: menü açıkken başka bir yere basıldığında kapansın.
    setTimeout(() => document.addEventListener('pointerdown', onOutside, true), 0);
  }

  /* Ctrl+C = "Kopyala" (başlıksız, Excel gibi). Başlıklı kopya menüden
     bilerek seçilir. İşaretli satır varken menü iki hedefi de açıkça sunar:
     seçili hücre/aralık ya da işaretli satırlar — kullanıcı tahmin etmez. */
  function managedClipboardEntries(config, table, cell) {
    if (!config.report && config.module !== 'cp' && config.module !== 'orders' && config.module !== 'detail') return [];
    if (!window.BLGridClipboard?.prepareContextMenu?.(table.id, cell)) return [];
    const copyEvent = { preventDefault() {}, stopImmediatePropagation() {} };
    const items = [
      { label: T('Kopyala', 'Copy'), key: 'Ctrl+C', run: () => void window.BLGridClipboard?.copyActive?.(copyEvent, { includeHeaders: false }) },
      { label: T('Başlıklarla kopyala', 'Copy with headers'), run: () => void window.BLGridClipboard?.copyActive?.(copyEvent, { includeHeaders: true }) },
    ];
    const checked = selectionSetFor(config.module);
    const navCopy = document.getElementById(config.module==='collection'?'kolCopySelectedBtn':'navCopy');
    if (checked && checked.size > 0 && navCopy && !navCopy.disabled) {
      items.push({ label: T(`İşaretli ${checked.size} satırı kopyala`, `Copy ${checked.size} checked row(s)`), run: () => navCopy.click() });
    }
    // Özel sütun profili / hassaslar gizli kopya: işaretli satırlar, yoksa seçili aralığın satırları.
    const copyColumns = window.BLCopyColumnsAction;
    if ((config.module === 'cp' || config.module === 'orders') && copyColumns?.supported?.(config.module)) {
      items.push(
        { label: T('Özel sütunlarla kopyala', 'Copy custom columns'), run: () => void copyColumns.copy(config.module, 'profile') },
        { label: T('Hassaslar gizli kopyala', 'Copy without sensitive columns'), run: () => void copyColumns.copy(config.module, 'safe') },
      );
    }
    // Görsel kopya (CP/Orders): hücre aralığı ve işaretli satırlar ayrı hedeflerdir.
    const imageCopy = window.BLTableImageCopyAction;
    if ((config.module === 'cp' || config.module === 'orders') && imageCopy?.supported?.()) {
      items.push({ label: T('Seçili hücreleri görsel olarak kopyala', 'Copy selected cells as image'), run: () => void imageCopy.copy({ source: 'range' }) });
      if (checked && checked.size > 0) items.push({ label: T(`İşaretli ${checked.size} satırı görsel olarak kopyala`, `Copy ${checked.size} checked row(s) as image`), run: () => void imageCopy.copy({ source: 'checked' }) });
    }
    return items;
  }

  function suppFobCalculatorEntry(config, table, cell) {
    if (config.module !== 'cp' && config.module !== 'orders') return null;
    const key = cell.dataset.key || columnKeyOfCell(table, cell);
    if (key !== 'Supp. FOB' || !window.BLSuppFobCalculator) return null;
    const row = window.BLGetContextRow?.(config.module, rowIdOfCell(cell));
    if (!row) return null;
    return { label: T('Supp. FOB → Final FOB Hesapla', 'Supp. FOB → Calculate Final FOB'), icon: '#i-calculator', run: () => void window.BLSuppFobCalculator.openForRow(row, config.module, table) };
  }

  /* Kişisel satır sabitleme (app-main BLRowPinActions): sağ tıklanan satır; işaretli satırların
     içindeyse işaretli satırların tümü. Seçimi değiştirmez. */
  function pinEntries(config, cell) {
    if (config.report || !window.BLRowPinActions) return [];
    const id = rowIdOfCell(cell);
    return id ? window.BLRowPinActions.menuEntries(config.module, id) || [] : [];
  }

  function openManagedGridCopyMenu(config, table, cell, event) {
    const items = managedClipboardEntries(config, table, cell);
    const calculator = suppFobCalculatorEntry(config, table, cell);
    if (calculator) items.unshift(calculator, { separator: true });
    const pins = config.module === 'cp' || config.module === 'orders' ? pinEntries(config, cell) : [];
    if (pins.length) items.push(...(items.length ? [{ separator: true }] : []), ...pins);
    if (!items.length) return false;
    event.preventDefault();
    render(items, event.clientX, event.clientY, calculator ? T('Fiyat kontrolü', 'Price check') : T('Kopyalama', 'Copy'), config.module === 'detail' ? { zIndex: 'var(--ui-z-modal-menu)' } : {});
    return true;
  }

  function openForCell(config, table, cell, event) {
    const id = rowIdOfCell(cell);
    if (!id) return false;
    const row = config.row || (typeof window.BLGetContextRow === 'function' ? window.BLGetContextRow(config.module, id) : null);
    const modelName = String((row && (row['Model Name'] || row.modelName || row.model)) || cell.textContent || '').trim();
    const clipboardItems = managedClipboardEntries(config, table, cell);

    /* Araçlar seçili satırlara göre çalışır: sağ tıklanan satır seçili değilse
       yalnız o satır seçilir, böylece işlem görünmeyen bir kümeye uygulanmaz. */
    const selection = selectionSetFor(config.module);
    let scopeText = '';
    if (selection && !config.report) {
      if (!selection.has(id) && !selection.has(Number(id))) {
        selection.clear();
        selection.add(row && row._id != null ? row._id : id);
        const rerender = config.module === 'orders' ? window.renderOrders : config.module === 'collection' ? window.renderKol : window.renderCP;
        if (typeof rerender === 'function') rerender();
      }
      scopeText = selection.size > 1
        ? T(`${selection.size} seçili satır`, `${selection.size} selected rows`)
        : (modelName || T('bu satır', 'this row'));
    } else {
      scopeText = modelName || T('bu satır', 'this row');
    }

    const items = [...clipboardItems];
    const pins = pinEntries(config, cell);
    if (pins.length) items.push(...(items.length ? [{ separator: true }] : []), ...pins);
    if(config.report){
      for(const link of config.links||[])items.push({label:link.label,run:()=>window.open(link.url,'_blank','noopener,noreferrer')});
    }
    if (clipboardItems.length || pins.length) items.push({ separator: true });
    // PLM numune talepleri (CoreNectum Requests): CP aşamasında takip edilir,
    // koleksiyonda numune çalışılmaz. Yalnız PLM ID'si olan CP/Sipariş satırı.
    const sampleRequests = window.BLPlmSampleRequests;
    if (sampleRequests && row && config.module !== 'collection' && sampleRequests.plmIdOfRow(row, config.module)) {
      items.push({
        label: T('PLM numune talepleri', 'PLM sample requests'),
        run: () => sampleRequests.openForRow(row, config.module),
      });
    }
    // PLM BOM / Baskı Detayı: Collection, CP ve Orders aynı PLM kanıtını
    // okur. BOM yalnız PLM Sync sırasında alınır; sağ tık yeni ağ taraması yapmaz.
    const plmBom = window.BLPlmBom;
    // PLM Kartı: Koleksiyon modelinin PLM alanları, fark uyarısı ve renkleri.
    // Pencere ilk açılışta yüklenir; açılışta sunucu önbelleği kullanılır.
    if (plmBom && row && config.module === 'collection' && plmBom.plmIdOfRow(row, 'collection')) {
      items.push({
        label: T('PLM Kartı', 'PLM card'),
        run: async () => {
          try { await window.BLPerf.ensureFeature('plmStyleCard'); window.BLPlmStyleCard.openForRow(row); }
          catch (error) { window.showToast?.(T('PLM kartı açılamadı: ', 'PLM card could not be opened: ') + String(error && error.message || error), { icon: false }); }
        },
      });
    }
    if (plmBom && row && plmBom.plmIdOfRow(row, config.module)) {
      items.push({
        label: T('PLM BOM / Baskı Detayı', 'PLM BOM / Print Details'),
        run: () => plmBom.openForRow(row, config.module),
      });
    }
    // PLM Ölçü Tablosu: model ölçüsü, kopyalanan modelle fark ve blok kalıp
    // karşılaştırması. Pencere ilk açılışta yüklenir; PLM okuması sunucu önbelleğiyle.
    if (plmBom && row && plmBom.plmIdOfRow(row, config.module)) {
      items.push({
        label: T('PLM Ölçü Tablosu', 'PLM Measurements'),
        run: async () => {
          try { await window.BLPerf.ensureFeature('plmMeasurement'); window.BLPlmMeasurement.openForRow(row, config.module); }
          catch (error) { window.showToast?.(T('PLM ölçü tablosu açılamadı: ', 'PLM measurements could not be opened: ') + String(error && error.message || error), { icon: false }); }
        },
      });
    }
    const tools = [...toolEntries(config.tools), ...toolEntries(config.excel)].map(item=>!config.report?item:{...item,run:()=>{
      // Only a row action changes checked rows; opening/copying preserves the cell range.
      const selected=selectionSetFor(config.module),rowId=row?._partialViewSourceId??row?._id??row?.id??id;
      if(selected&&![...selected].some(value=>String(value)===String(rowId))){selected.clear();selected.add(rowId);config.refresh?.();}
      item.run();
    }});
    if (items.length && tools.length) items.push({ separator: true });
    items.push(...tools);
    if (!items.length) return false;

    event.preventDefault();
    render(items, event.clientX, event.clientY, scopeText);
    if(config.report)window.BLMotionPlus?.play('overlay',menu);
    return true;
  }

  function openOrderCodeMenu(config, cell, event) {
    const table = cell && cell.closest ? cell.closest(config.sel) : null;
    if (!table) return false;
    return openForCell(config, table, cell, event);
  }

  document.addEventListener('contextmenu', event => {
    const cell = event.target.closest('td');
    if (!cell) return;
    for (const config of TABLES) {
      const table = cell.closest(config.sel);
      if (!table) continue;
      // Koleksiyon'da model adı hücresi kendi sınıfını taşır; CP/Siparişler'de
      // sütun anahtarından bulunur.
      const isModelCell = cell.classList.contains('plmModelLinkCell')
        || MODEL_COLUMN_KEYS.has(columnKeyOfCell(table, cell));
      if (isModelCell) { openForCell(config, table, cell, event); return; }
      if (cell.dataset.ordercodeCell === '1') { openOrderCodeMenu(config, cell, event); return; }
      if (config.module === 'cp' || config.module === 'orders') { openManagedGridCopyMenu(config, table, cell, event); return; }
      if (config.module === 'detail') { openManagedGridCopyMenu(config, table, cell, event); return; }
      return;
    }
  });

  // render/close dışa açılır: Nakliye Kıyaslama satırları (kart tablosu, TABLES
  // listesindeki cp/orders/collection hücre modeline uymuyor) aynı menü kabuğunu
  // kendi öğe listesiyle yeniden kullanır — ikinci bir popover bileşeni kurulmaz.
  window.BLRowMenu = { close, render, toolEntries, columnKeyOfCell, MODEL_COLUMN_KEYS, TABLES };
  window.BLRowMenu.openReport=function({module,table,cell,row,links,event,refresh}){
      const base=TABLES.find(config=>config.module===module);if(!base||!row)return false;
      return openForCell({...base,report:true,row,links,refresh},table,cell,event);
  };

})();
