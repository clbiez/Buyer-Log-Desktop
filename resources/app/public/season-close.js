(function () {
  'use strict';

  /* SEZON KAPANIŞ RAPORU — Genel Bakış › Ticari seçmeli widget'ı.
     Bu dosya yalnız görünüm ve etkileşimdir; hesap season-close-engine.js'tedir.
     Betik app-main.js watchOverviewSeasonClose ile widget ekranda görünür olunca
     yüklenir; o ana dek hiçbir istek/hesap/çizim yapılmaz.
     Kaynaklar (yalnız okuma, yeni dış kaynak yok):
       · Siparişler projeksiyonu (BLEnsureOrdersLoaded) — hacim ve termin
       · LFL (BLPriceSupplierLFLBridge) — LFL fiyat ve üretici karması
       · FOB Sonrası anlık görüntüsü (/api/postfob/state) — landed/FOB
       · Fiyat Masası kayıtları (/api/quotations) — pazarlık kazancı
     Bulunamayan/yetkisiz kaynak hata değil "kaynak yok" olarak görünür. */
  const section = document.getElementById('seasonCloseSection');
  if (!section || window.BLSeasonClose) return;

  const ENGINE_FILES = ['manufacturer-cards-engine.js?rev=1', 'lfl-calculation-engine.js', 'pricing-desk-engine.js?rev=3', 'price-supplier-insights-engine.js', 'season-close-engine.js?rev=20261214'];
  const PREFS_KEY = 'buyerlog.seasonClose.prefs.v1';
  const byId = id => document.getElementById(id);
  const isEn = () => typeof appLang !== 'undefined' && appLang === 'en';
  const T = (tr, en) => (isEn() ? en : tr);
  const locale = () => (isEn() ? 'en-GB' : 'tr-TR');
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const view = {
    started: false, loading: false, error: '', exporting: false,
    prefs: readPrefs(), report: null, computeMs: null, loadMs: null,
    inputs: { orders: null, lfl: null, lflError: '', cost: null, pricing: null },
  };

  function readPrefs() {
    try { const raw = JSON.parse((window.BLStorage || localStorage).getItem(PREFS_KEY) || '{}'); return raw && typeof raw === 'object' ? raw : {}; } catch (_) { return {}; }
  }
  function savePrefs() { try { (window.BLStorage || localStorage).setItem(PREFS_KEY, JSON.stringify(view.prefs)); } catch (_) { /* tercih kaydı isteğe bağlıdır */ } }

  /* ---------- biçim ---------- */
  const int = value => (Number.isFinite(value) ? Math.round(value).toLocaleString(locale()) : '—');
  const pct = (value, digits = 0) => (Number.isFinite(value) ? `%${(value * 100).toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: digits })}` : '—');
  const pctEn = (value, digits = 0) => (Number.isFinite(value) ? `${(value * 100).toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: digits })}%` : '—');
  const rate = (value, digits = 0) => (isEn() ? pctEn(value, digits) : pct(value, digits));
  const signedPct = value => {
    if (!Number.isFinite(value)) return '—';
    const r = Math.round(value * 10) / 10, body = Math.abs(r).toLocaleString(locale(), { maximumFractionDigits: 1, minimumFractionDigits: 1 });
    const sign = r > 0 ? '+' : r < 0 ? '−' : '';
    return isEn() ? `${sign}${body}%` : `${sign}%${body}`;
  };
  // Pay farkı yüzde PUANDIR (yüzde değişim değil): 8,5 → 0 = −8,5 puan.
  const points = value => {
    if (!Number.isFinite(value)) return '—';
    const r = Math.round(value * 10) / 10, sign = r > 0 ? '+' : r < 0 ? '−' : '';
    return `${sign}${Math.abs(r).toLocaleString(locale(), { maximumFractionDigits: 1, minimumFractionDigits: 1 })} ${T('puan', 'pp')}`;
  };
  const money = (value, currency) => (Number.isFinite(value) ? `${currency === 'TRY' ? '₺' : '$'}${value.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
  const reason = part => (window.BLSeasonCloseEngine ? window.BLSeasonCloseEngine.reasonText(part && part.reason, isEn() ? 'en' : 'tr') : '');
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  /* ---------- kaynaklar ---------- */
  async function loadEngines() {
    const loader = window.BLPerf && window.BLPerf._loadScript;
    if (typeof loader !== 'function') throw new Error('loader');
    for (const file of ENGINE_FILES) await loader(file);
  }
  async function getJson(url) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (response.status === 401 || response.status === 403 || response.status === 404) return null;
    const data = await response.json().catch(() => null);
    return response.ok ? data : null;
  }
  async function loadOrders() {
    if (typeof window.BLEnsureOrdersLoaded !== 'function') return null;
    const ok = await window.BLEnsureOrdersLoaded({ deferRender: true });
    // Siparişler satırları app-main.js'in genel `state` nesnesindedir (selection-action-bar.js ile aynı okuma).
    // eslint-disable-next-line no-undef
    return ok && typeof state !== 'undefined' && state.orders && Array.isArray(state.orders.rows) ? state.orders.rows : null;
  }
  async function loadLfl() {
    try {
      await window.BLPerf.ensureFeature('lfl');
      const bridge = window.BLPriceSupplierLFLBridge;
      if (!bridge) return { observations: null, error: '' };
      const data = await bridge.get('all');
      return { observations: Array.isArray(data && data.observations) ? data.observations : null, error: '' };
    } catch (error) { return { observations: null, error: String(error && error.message || error) }; }
  }
  async function loadCost() {
    const data = await getJson('/api/postfob/state').catch(() => null);
    const rows = data && data.snapshot && Array.isArray(data.snapshot.rows) ? data.snapshot.rows : null;
    return rows && rows.length ? rows : null;
  }
  async function loadPricing() {
    const data = await getJson('/api/quotations').catch(() => null);
    return data && Array.isArray(data.requests) ? data.requests : null;
  }
  async function loadAll() {
    if (view.loading) return;
    view.loading = true; view.error = '';
    paintStatus(T('Sezon verisi hazırlanıyor…', 'Preparing season data…'), 'loading');
    const started = performance.now();
    window.BLPerf?.mark?.('SEASON_CLOSE_LOAD_START', {});
    try {
      await loadEngines();
      const [orders, lfl, cost, pricing] = await Promise.all([loadOrders(), loadLfl(), loadCost(), loadPricing()]);
      view.inputs = { orders, lfl: lfl.observations, lflError: lfl.error, cost, pricing };
      view.loadMs = Math.round(performance.now() - started);
      if (!orders) throw new Error(T('Siparişler okunamadı ya da bu alana erişim yetkin yok.', 'Orders could not be read, or you have no access to that area.'));
      compute();
    } catch (error) {
      view.error = String(error && error.message || error);
      view.report = null;
    } finally {
      view.loading = false;
      window.BLPerf?.mark?.('SEASON_CLOSE_LOAD_READY', { ms: view.loadMs });
      render();
    }
  }
  function compute() {
    const engine = window.BLSeasonCloseEngine, fields = window.BLCanonicalFields;
    const seasons = engine.seasons(view.inputs.orders, fields);
    if (!seasons.includes(view.prefs.season)) view.prefs.season = seasons[0] || '';
    const started = performance.now();
    view.report = engine.build({
      orders: view.inputs.orders, fields, today: today(),
      season: view.prefs.season, breakdown: view.prefs.breakdown, group: view.prefs.group,
      lflObservations: view.inputs.lfl, costRows: view.inputs.cost, pricingRequests: view.inputs.pricing,
    });
    view.computeMs = Math.round(performance.now() - started);
    if (view.prefs.group && !view.report.group) view.prefs.group = '';
    section.dataset.seasonCloseComputeMs = String(view.computeMs);
  }

  /* ---------- çizim ---------- */
  function paintStatus(text, kind) {
    const node = byId('seasonCloseStatus');
    if (!node) return;
    node.hidden = !text;
    node.className = `intakeStatus${kind ? ` ${kind}` : ''}`;
    node.textContent = text || '';
  }
  function fillControls() {
    const report = view.report, seasonSel = byId('seasonCloseSeason'), dimSel = byId('seasonCloseBreakdown'), groupSel = byId('seasonCloseGroup');
    const options = (list, current) => list.map(([value, label]) => `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`).join('');
    if (seasonSel) seasonSel.innerHTML = options((report ? report.seasons : []).map(s => [s, s]), report ? report.season : '');
    if (dimSel) dimSel.innerHTML = options([['buyingGroup', T('Buyer grubu', 'Buying group')], ['mag', 'MAG']], report ? report.breakdown : 'buyingGroup');
    if (groupSel) groupSel.innerHTML = options([['', T('Tümü', 'All')], ...(report ? report.groups.map(g => [g.label, g.label]) : [])], report ? report.group : '');
    [seasonSel, dimSel, groupSel].forEach(node => { if (node) node.disabled = !report; });
    const excel = byId('seasonCloseExcelBtn');
    if (excel) excel.disabled = !report || view.exporting;
  }
  function kpi(value, label, options = {}) {
    const tone = options.tone ? ` tone-${options.tone}` : '', hint = options.hint ? ` title="${esc(options.hint)}"` : '';
    const sub = options.sub ? `<span class="seasonCloseSub">${esc(options.sub)}</span>` : '';
    if (options.missing) {
      return `<div class="kpi seasonCloseKpi isMissing"${hint}><span class="n">${esc(T('Kaynak yok', 'No source'))}</span><span class="l">${esc(label)}</span><span class="seasonCloseSub">${esc(options.missing)}</span></div>`;
    }
    if (options.list) {
      return `<button type="button" class="kpi seasonCloseKpi${tone}" data-sc-list="${esc(options.list)}" data-sc-title="${esc(options.title || label)}"${hint}><span class="n">${esc(value)}</span><span class="l">${esc(label)}</span>${sub}</button>`;
    }
    return `<div class="kpi seasonCloseKpi${tone}"${hint}><span class="n">${esc(value)}</span><span class="l">${esc(label)}</span>${sub}</div>`;
  }
  const block = (title, body, note) => `<section class="seasonCloseBlock"><h4 class="seasonCloseBlockTitle">${esc(title)}</h4>${body}${note ? `<p class="seasonCloseNote">${note}</p>` : ''}</section>`;
  const listLink = (id, label, title) => `<button type="button" class="seasonCloseLink" data-sc-list="${esc(id)}" data-sc-title="${esc(title || label)}">${esc(label)}</button>`;

  function volumeBlock(r) {
    const v = r.volume, share = q => (v.ordered.qty ? rate(q / v.ordered.qty) : '');
    const items = [
      kpi(int(v.ordered.qty), T('Sipariş adedi', 'Ordered qty'), { list: v.ordered.list, sub: T(`${int(v.ordered.orders)} sipariş · ASAS`, `${int(v.ordered.orders)} orders · ASAS`) }),
      kpi(int(v.loaded.qty), T('Yüklenen', 'Loaded'), { list: v.loaded.list, sub: `${share(v.loaded.qty)} · Antrepo/IAS`, tone: 'blue' }),
      v.warehouse.status === 'missing' ? kpi('', T('Depoya giren', 'In warehouse'), { missing: reason(v.warehouse) }) : kpi(int(v.warehouse.qty), T('Depoya giren', 'In warehouse'), { list: v.warehouse.list, sub: share(v.warehouse.qty), tone: 'green' }),
      v.transit.status === 'missing' ? kpi('', T('Yolda', 'In transit'), { missing: reason(v.transit) }) : kpi(int(v.transit.qty), T('Yolda', 'In transit'), { list: v.transit.list, sub: share(v.transit.qty) }),
      kpi(int(v.remaining.qty), T('Kalan', 'Remaining'), { list: v.remaining.list, sub: share(v.remaining.qty), tone: v.remaining.qty ? 'orange' : '' }),
      kpi('', T('Plan (OAB/INTAKE)', 'Plan (OAB/INTAKE)'), { missing: reason(v.plan) }),
    ];
    return block(T('Hacim · sipariş → yükleme → kalan', 'Volume · ordered → loaded → remaining'), `<div class="kpirow seasonCloseKpis">${items.join('')}</div>`);
  }
  function deliveryBlock(r) {
    const d = r.delivery, o = d.orders, u = d.units;
    const items = [
      kpi(rate(o.onTimeRate), T('Zamanında yükleme · sipariş', 'On-time loading · orders'), { list: d.lists.onTime, sub: `${int(o.onTime)} / ${int(o.loaded)}`, tone: o.onTimeRate == null ? '' : o.onTimeRate >= 0.85 ? 'green' : o.onTimeRate >= 0.6 ? 'orange' : 'red' }),
      kpi(rate(u.onTimeRate), T('Zamanında yükleme · adet', 'On-time loading · units'), { list: d.lists.onTimeUnits, sub: `${int(u.onTimeQty)} / ${int(u.loadedQty)}` }),
      kpi(o.loaded > o.onTime ? T(`${o.avgDelayDays} gün`, `${o.avgDelayDays} days`) : '—', T('Ortalama gecikme', 'Average delay'), { list: d.lists.late, sub: T(`${int(o.loaded - o.onTime)} geç sipariş`, `${int(o.loaded - o.onTime)} late orders`), tone: o.loaded > o.onTime ? 'orange' : '' }),
      kpi(rate(o.revisionRate), T('Revize oranı · sipariş', 'Revision rate · orders'), { list: d.lists.revised, sub: `${int(o.revised)} / ${int(o.measured)} · ${T('adet', 'units')} ${rate(u.revisionRate)}` }),
      kpi(int(o.openOverdue), T('Açık ve gecikmiş', 'Open and overdue'), { list: d.lists.openOverdue, sub: o.openOverdue ? T(`ort. ${o.avgOpenOverdueDays} gün`, `avg ${o.avgOpenOverdueDays} days`) : '', tone: o.openOverdue ? 'red' : '' }),
    ];
    const note = esc(T(
      'Termin hesabı Üretici Kartları ile aynıdır (ilk söz: Initial Inspection, yoksa ASAS ilk ex-factory; gerçekleşen: Buying Son Onay). Varsayım: adet oranında ağırlık sipariş adedidir.',
      'Delivery uses the Manufacturer Cards calculation (first promise: Initial Inspection, else ASAS first ex-factory; actual: Buying final approval). Assumption: unit rates are weighted by order quantity.'));
    return block(T('Termin', 'On-time delivery'), `<div class="kpirow seasonCloseKpis">${items.join('')}</div>`, note);
  }
  function priceBlock(r) {
    const p = r.price, l = r.landed, n = r.negotiation;
    const items = [];
    if (p.status === 'ok' || (p.currencies && p.currencies.length)) {
      (p.currencies || []).forEach(c => items.push(kpi(money(c.current, c.currency), T(`Adet ağırlıklı FOB · ${c.currency}`, `Qty-weighted FOB · ${c.currency}`), { list: p.lists && p.lists.current, sub: `${p.previousSeason || '—'}: ${money(c.previous, c.currency)}` })));
    }
    if (p.status === 'ok') {
      items.push(kpi(signedPct(p.fisher), T(`LFL FOB değişimi · ${r.season} / ${p.previousSeason}`, `LFL FOB change · ${r.season} / ${p.previousSeason}`), {
        list: p.lists.comparable, title: T('LFL kıyas kapsamındaki satırlar', 'Rows inside the LFL comparison'),
        sub: T(`ağırlıklı ${signedPct(p.weighted)} · kapsam ${rate(p.coverage)}`, `weighted ${signedPct(p.weighted)} · coverage ${rate(p.coverage)}`),
        tone: p.fisher > 0 ? 'red' : p.fisher < 0 ? 'green' : '',
        hint: T('Fisher LFL: iki sezonda da bulunan MAG/MMYG/klasman çiftlerinde karma etkisinden arındırılmış FOB değişimi.', 'Fisher LFL: mix-neutral FOB change over MAG/MMYG/class pairs present in both seasons.'),
      }));
    } else items.push(kpi('', T('LFL FOB değişimi', 'LFL FOB change'), { missing: reason(p) }));
    items.push(l.status === 'ok'
      ? kpi(`${l.ratio.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}×`, 'Landed / FOB', { list: l.list, sub: `${money(l.landedAvg, 'USD')} / ${money(l.fobAvg, 'USD')}` })
      : kpi('', 'Landed / FOB', { missing: reason(l) }));
    items.push(n.status === 'ok'
      ? kpi(signedPct(n.gainPct), T('Pazarlık kazancı', 'Negotiation gain'), { list: n.list, sub: T(`${n.models} model · ilk tur ${money(n.firstAvg, 'USD')} → ${money(n.currentAvg, 'USD')}`, `${n.models} models · first round ${money(n.firstAvg, 'USD')} → ${money(n.currentAvg, 'USD')}`), tone: n.gainPct < 0 ? 'green' : '' })
      : kpi('', T('Pazarlık kazancı', 'Negotiation gain'), { missing: reason(n) }));
    const notes = [T('Fiyat kaynağı LFL verisidir; TR siparişleri TRY, diğerleri USD — para birimleri birlikte ortalanmaz.', 'Price source is the LFL data; Turkey orders are TRY, others USD — currencies are never averaged together.')];
    if (n.status === 'ok') notes.push(T('Varsayım: Fiyat Masası satırlarında buyer grubu/MAG yok; pazarlık kazancı yalnız sezonla süzülür.', 'Assumption: Pricing Desk lines carry no buying group/MAG; negotiation gain is filtered by season only.'));
    return block(T('Fiyat', 'Price'), `<div class="kpirow seasonCloseKpis">${items.join('')}</div>`, esc(notes.join(' ')));
  }
  function mixBlock(r) {
    const m = r.mix;
    if (m.status !== 'ok') return block(T('Üretici karması', 'Supplier mix'), `<div class="kpirow seasonCloseKpis">${kpi('', T('Yeni / çıkan üretici', 'New / exiting suppliers'), { missing: reason(m) })}</div>`);
    const names = (list, empty) => (list.length ? list.map(x => listLink(x.list, `${x.name} · ${int(x.volume)}`, x.name)).join('') : `<span class="seasonCloseMuted">${esc(empty)}</span>`);
    const rows = m.shares.slice(0, 8).map(x => `<tr><td>${listLink(x.list, x.name)}</td><td class="num">${rate(x.share / 100, 1)}</td><td class="num">${rate(x.previousShare / 100, 1)}</td><td class="num">${points(x.delta)}</td></tr>`).join('');
    const body = `<div class="seasonCloseMix">
      <div><span class="seasonCloseMixLabel">${esc(T(`Yeni (${m.newcomers.length})`, `New (${m.newcomers.length})`))}</span><div class="seasonCloseChips">${names(m.newcomers, T('Yok', 'None'))}</div></div>
      <div><span class="seasonCloseMixLabel">${esc(T(`Çıkan (${m.leavers.length})`, `Exiting (${m.leavers.length})`))}</span><div class="seasonCloseChips">${names(m.leavers, T('Yok', 'None'))}</div></div>
    </div>
    <div class="cardBox intakeTableWrap seasonCloseTableWrap"><table class="miniTable seasonCloseTable"><thead><tr><th>${esc(T('Üretici', 'Manufacturer'))}</th><th class="num">${esc(r.season)}</th><th class="num">${esc(m.previousSeason)}</th><th class="num">${esc(T('Pay farkı', 'Share change'))}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    return block(T(`Üretici karması · ${r.season} / ${m.previousSeason}`, `Supplier mix · ${r.season} / ${m.previousSeason}`), body, esc(T('Pay = LFL adedindeki pay; pay farkı yüzde puandır.', 'Share = share of LFL quantity; share change is in percentage points.')));
  }
  function tableBlock(r) {
    const dim = r.breakdown === 'mag' ? 'MAG' : T('Buyer grubu', 'Buying group');
    const rows = r.table.map(g => `<tr>
      <td>${listLink(g.list, g.label)}</td><td class="num">${int(g.orders)}</td><td class="num">${int(g.ordered)}</td><td class="num">${int(g.loaded)}</td><td class="num">${int(g.remaining)}</td>
      <td class="num">${rate(g.onTimeRate)}</td><td class="num">${rate(g.onTimeRateUnits)}</td><td class="num">${rate(g.revisionRate)}</td>
      <td class="num"${g.lflStatus === 'ok' ? '' : ` title="${esc(reason({ reason: g.lflReason }))}"`}>${g.lflStatus === 'ok' ? signedPct(g.lfl) : esc(T('kaynak yok', 'no source'))}</td></tr>`).join('');
    const head = [dim, T('Sipariş', 'Orders'), T('Adet', 'Qty'), T('Yüklenen', 'Loaded'), T('Kalan', 'Remaining'), T('Zamanında · sip.', 'On-time · ord.'), T('Zamanında · adet', 'On-time · units'), T('Revize', 'Revised'), 'LFL FOB']
      .map((label, i) => `<th${i ? ' class="num"' : ''}>${esc(label)}</th>`).join('');
    return block(T(`Kırılım · ${dim}`, `Breakdown · ${dim}`), `<div class="cardBox intakeTableWrap seasonCloseTableWrap"><table class="miniTable seasonCloseTable"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`);
  }
  function render() {
    fillControls();
    const body = byId('seasonCloseBody'), meta = byId('seasonCloseStateMeta');
    if (view.loading) return;
    if (view.error) { paintStatus(view.error, 'error'); if (body) body.hidden = true; return; }
    const r = view.report;
    if (!r) return;
    if (!r.season) { paintStatus(T('Siparişlerde sezon bulunamadı.', 'No season found in Orders.'), ''); if (body) body.hidden = true; return; }
    paintStatus('', '');
    if (meta) meta.textContent = T(`${r.season}${r.group ? ` · ${r.group}` : ''} · ${int(r.scopeOrders)} sipariş · ${r.today}`, `${r.season}${r.group ? ` · ${r.group}` : ''} · ${int(r.scopeOrders)} orders · ${r.today}`);
    if (!body) return;
    // Giriş hareketi yalnız ilk çizimde; dil değişimi/kabuk yeniden kurulumu tekrar oynatmaz.
    const first = !view.entered;
    view.entered = true;
    body.innerHTML = volumeBlock(r) + deliveryBlock(r) + priceBlock(r) + mixBlock(r) + tableBlock(r)
      + `<p class="seasonCloseNote">${esc(T('Her sayı tıklanınca kendi sipariş/satır listesini açar; liste toplamı sayının kendisidir.', 'Click any number to open its own order/row list; the list total is the number itself.'))}</p>`;
    body.hidden = false;
    if (first) body.querySelectorAll(':scope > .seasonCloseBlock').forEach((el, i) => { if (i < 5) window.BLMotionPlus?.play?.('card', el); });
  }

  /* ---------- liste (detay çekmecesi) ---------- */
  function openList(id, title) {
    const report = view.report, list = report && report.lists[id];
    if (!list || !window.BLDetailDrawer?.open) return;
    const valueLabel = { qty: T('Adet (bu sayıya katkı)', 'Quantity (contribution)'), days: T('Gün', 'Days'), price: T('Güncel fiyat', 'Current price') }[list.valueKind] || T('Değer', 'Value');
    let rows, columns, moduleId = '';
    if (list.kind === 'orders') {
      moduleId = 'orders';
      rows = list.items.map(item => ({ ...item.row, __scValue: item.value }));
      columns = [
        { key: 'Order Code', label: T('Sipariş Kod', 'Order Code') }, { key: 'Model Name', label: T('Model', 'Model') }, { key: 'C.Code', label: T('Renk Kod', 'Colour Code') },
        { key: 'Season', label: T('Sezon', 'Season') }, { key: 'Buyer Grup (TR)', label: T('Buyer Grubu', 'Buying Group') }, { key: 'Manufacturer', label: T('Üretici', 'Manufacturer') },
        { key: 'Order Quantity', label: T('Sipariş Adedi', 'Order Quantity'), type: 'number' }, { key: 'Ex-factory', label: 'Ex-Factory' }, { key: 'Buying Son Onay Tarihi', label: T('Yükleme Onayı', 'Loading Approval') },
        { key: '__scValue', label: valueLabel, type: 'number' },
      ];
    } else if (list.kind === 'lfl') {
      moduleId = 'lfl';
      rows = list.items.map(item => ({ ...item.row, __scValue: item.value }));
      columns = [
        { key: 'orderCode', label: T('Sipariş Kod', 'Order Code') }, { key: 'modelName', label: 'Model' }, { key: 'season', label: T('Sezon', 'Season') },
        { key: 'buyingGroup', label: T('Buyer Grubu', 'Buying Group') }, { key: 'mag', label: 'MAG' }, { key: 'mmyg', label: 'MMYG' }, { key: 'classification', label: T('Klasman', 'Class') },
        { key: 'manufacturer', label: T('Üretici', 'Manufacturer') }, { key: 'country', label: T('Ülke', 'Country') }, { key: 'fob', label: 'FOB', type: 'number' },
        { key: '__scValue', label: valueLabel, type: 'number' },
      ];
    } else {
      rows = list.items.map(item => ({ ...item.row, __scFirst: item.first, __scValue: item.value, __scRounds: item.rounds }));
      columns = [
        { key: 'requestName', label: T('Talep', 'Request') }, { key: 'modelKey', label: 'Model' }, { key: 'manufacturer', label: T('Üretici', 'Manufacturer') }, { key: 'season', label: T('Sezon', 'Season') },
        { key: '__scFirst', label: T('İlk teklif', 'First offer'), type: 'number' }, { key: '__scValue', label: valueLabel, type: 'number' }, { key: '__scRounds', label: T('Tur', 'Rounds'), type: 'number' },
      ];
    }
    const subtitle = list.valueKind === 'qty'
      ? T(`${int(rows.length)} kayıt · toplam ${int(list.items.reduce((s, i) => s + i.value, 0))}`, `${int(rows.length)} records · total ${int(list.items.reduce((s, i) => s + i.value, 0))}`)
      : T(`${int(rows.length)} kayıt`, `${int(rows.length)} records`);
    window.BLDetailDrawer.open({ storageKey: 'seasonClose.detail.' + list.kind, moduleId, source: 'season-close', flatColumns: true, title, subtitle, rows, columns, fileName: `${T('Sezon_Kapanis', 'Season_Close')}_${report.season}_${title}`.replace(/[^\wÇĞİÖŞÜçğıöşü.-]+/g, '_') });
  }

  /* ---------- Excel ---------- */
  async function exportExcel() {
    if (view.exporting || !view.report) return;
    view.exporting = true; fillControls();
    try {
      if (!window.XLSX && window.BLPerf?.ensureLibrary) await window.BLPerf.ensureLibrary('xlsx');
      const X = window.XLSX;
      if (!X) throw new Error('XLSX');
      const book = X.utils.book_new();
      window.BLSeasonCloseEngine.exportSheets(view.report, isEn() ? 'en' : 'tr').forEach(sheet => X.utils.book_append_sheet(book, X.utils.json_to_sheet(sheet.rows), sheet.name.slice(0, 31)));
      X.writeFile(book, `${T('Sezon_Kapanis', 'Season_Close')}_${view.report.season}${view.report.group ? `_${view.report.group}` : ''}_${view.report.today.replace(/-/g, '')}.xlsx`.replace(/[^\w.-]+/g, '_'), { compression: true });
    } catch (_) {
      paintStatus(T('Excel dosyası oluşturulamadı.', 'The Excel file could not be created.'), 'error');
    } finally { view.exporting = false; fillControls(); }
  }

  /* ---------- kabuk (başlık, araç çubuğu, gövde) ----------
     index.html'de yalnız boş kapsayıcı durur (açılışta DOM/i18n maliyeti yok); kabuk
     burada kurulur ve dil değişince metinleri yeniden yazılır. Başlık .intakeHeader
     sınıfını taşır: Genel Bakış düzenleyicisi widget'ı buradan sürükler. */
  function shellHtml() {
    return `<div class="intakeHeader">
        <div class="intakeHeaderMain">
          <p class="cardTitle ovSectionTitle"><svg class="ic" aria-hidden="true"><use href="#i-calendar"/></svg><span>${esc(T('Sezon Kapanış Raporu', 'Season Close Report'))}</span></p>
          <span id="seasonCloseStateMeta" class="intakeStateMeta"></span>
        </div>
        <div class="intakeHeaderActions">
          <button type="button" class="navActionBtn" id="seasonCloseRefreshBtn" title="${esc(T('Raporu yeniden hesapla', 'Recalculate the report'))}"><svg class="ic" aria-hidden="true"><use href="#i-refresh"/></svg><span>${esc(T('Yenile', 'Refresh'))}</span></button>
          <button type="button" class="navActionBtn" id="seasonCloseExcelBtn" disabled title="${esc(T('Özeti, kırılımı ve siparişleri Excel’e aktar', 'Export the summary, breakdown and orders to Excel'))}" aria-label="${esc(T('Excel’e Aktar', 'Export Excel'))}"><svg class="ic" aria-hidden="true"><use href="#i-file-export"/></svg></button>
        </div>
      </div>
      <div class="postFobToolbar seasonCloseToolbar">
        <label class="postFobControl"><span>${esc(T('Sezon', 'Season'))}</span><select id="seasonCloseSeason" aria-label="${esc(T('Sezon', 'Season'))}"></select></label>
        <label class="postFobControl"><span>${esc(T('Kırılım', 'Breakdown'))}</span><select id="seasonCloseBreakdown" aria-label="${esc(T('Kırılım', 'Breakdown'))}"></select></label>
        <label class="postFobControl"><span>${esc(T('Kapsam', 'Scope'))}</span><select id="seasonCloseGroup" aria-label="${esc(T('Kapsam', 'Scope'))}"></select></label>
      </div>
      <div id="seasonCloseStatus" class="intakeStatus" hidden></div>
      <div id="seasonCloseBody" class="intakeBody seasonCloseBody" hidden></div>`;
  }
  function buildShell() {
    section.setAttribute('data-no-i18n', '');
    section.innerHTML = shellHtml();
  }

  /* ---------- bağlama ---------- */
  function bind() {
    // Kabuk dil değişiminde yeniden kurulduğu için olaylar kapsayıcıya bağlanır.
    section.addEventListener('click', event => {
      if (event.target.closest('#seasonCloseRefreshBtn')) { void loadAll(); return; }
      if (event.target.closest('#seasonCloseExcelBtn')) { void exportExcel(); return; }
      const trigger = event.target.closest('[data-sc-list]');
      if (!trigger || !section.contains(trigger)) return;
      openList(trigger.dataset.scList, trigger.dataset.scTitle || '');
    });
    const keys = { seasonCloseSeason: 'season', seasonCloseBreakdown: 'breakdown', seasonCloseGroup: 'group' };
    section.addEventListener('change', event => {
      const key = keys[event.target && event.target.id];
      if (!key) return;
      view.prefs[key] = event.target.value;
      if (key !== 'group') view.prefs.group = '';
      savePrefs();
      if (!view.inputs.orders) return;
      compute(); render();
    });
    // applyLanguage olay göndermez; postfob.js / oab-cube.js gibi <html lang> izlenir.
    let lastLang = document.documentElement.lang;
    new MutationObserver(() => {
      if (document.documentElement.lang === lastLang) return;
      lastLang = document.documentElement.lang;
      buildShell();
      if (view.loading) paintStatus(T('Sezon verisi hazırlanıyor…', 'Preparing season data…'), 'loading');
      render();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  }
  function loadStyle() {
    if (document.querySelector('link[data-season-close-style]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = 'season-close.css?rev=20261214'; link.dataset.seasonCloseStyle = '1';
    document.head.appendChild(link);
  }

  loadStyle();
  buildShell();
  bind();
  view.started = true;
  void loadAll();
  window.BLSeasonClose = Object.freeze({ view, refresh: loadAll, openList });
})();
