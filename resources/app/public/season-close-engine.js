/* ===================================================================
   Buyer Log — SEZON KAPANIŞ RAPORU MOTORU (saf, tarayıcı + Node.js)

   Buyer'ın sorusu: "Bu sezon nasıl kapandı: ne planladım, ne sipariş ettim, ne
   sevk edildi, zamanında mıydı, fiyatım geçen yıla göre ne oldu, hangi
   üreticilerle çalıştım?"

   Bu motor DOM ve ağ kullanmaz; hesap kopyalamaz, mevcut motorları yeniden
   kullanır:
     · Termin    → manufacturer-cards-engine (rowDelivery + summarizePerformance;
                   sipariş sayısı sonucu üretici kartıyla birebir aynıdır)
     · Fiyat     → lfl-calculation-engine (ortak kırılım çiftlerinde Fisher LFL
                   ve adet ağırlıklı değişim; TR=TRY, diğer=USD, kurlar karışmaz)
     · Landed    → lfl-calculation-engine.buildCostIndex (FOB Sonrası satırları)
     · Pazarlık  → pricing-desk-engine.requestGain (Fiyat Defteri turları)
     · Karma     → price-supplier-insights-engine (yeni / çıkan üretici, pay)

   KURALLAR
   1) Her sayı kendi listesinden türetilir: report.lists[id].items toplamı/adedi
      ekrandaki sayıdır. Sayı ile liste ayrışamaz (backlog-delivery-insights
      "her yorum kendi listesini taşır" ilkesi).
   2) Eksik kaynak 0 değildir: bölüm {status:'missing', reason} döner.
   3) Aynı girdi → aynı sonuç: `today` açık girdidir, saat okunmaz.
   =================================================================== */
(function attachSeasonClose(root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? {
    rules: require('./business-rules'),
    cards: require('./manufacturer-cards-engine'),
    lfl: require('./lfl-calculation-engine'),
    pricing: require('./pricing-desk-engine'),
    insights: require('./price-supplier-insights-engine'),
  } : null, () => ({
    rules: root.BLBusinessRules, cards: root.BLManufacturerCards, lfl: root.BLLflCalculationEngine,
    pricing: root.BLPricingDeskEngine, insights: root.BLPriceSupplierInsights,
  }));
  if (node) module.exports = api;
  if (root) root.BLSeasonCloseEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createSeasonClose(nodeDeps, browserDeps) {
  'use strict';

  const deps = () => nodeDeps || browserDeps();
  const BREAKDOWNS = Object.freeze(['buyingGroup', 'mag']);
  const MODULE = 'orders';
  const clean = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const num = value => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const parsed = Number(clean(value).replace(/\s/g, '').replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const positive = value => Math.max(0, num(value));
  const ratio = (a, b) => (b ? a / b : null);

  function reader(fields) {
    if (!fields || typeof fields.value !== 'function') throw new Error('season-close: canonical fields registry is required');
    const token = typeof fields.token === 'function' ? fields.token : value => clean(value).toUpperCase();
    return { text: (row, id) => clean(fields.value(row, MODULE, id)), number: (row, id) => positive(fields.value(row, MODULE, id)), token };
  }
  function compareNewest(a, b) {
    const rules = deps().rules;
    return rules && rules.compareSeasonNewestFirst ? rules.compareSeasonNewestFirst(a, b) : String(b).localeCompare(String(a));
  }
  function seasons(orders, fields) {
    const read = reader(fields), out = new Set();
    for (const row of Array.isArray(orders) ? orders : []) { const season = read.text(row, 'season'); if (season) out.add(season); }
    return [...out].sort(compareNewest);
  }

  /* Liste deposu: her metrik bir kimlikle kendi satırlarını taşır. */
  function listStore() {
    const lists = {};
    return {
      lists,
      add(id, kind, valueKind, items) { lists[id] = { kind, valueKind, items }; return id; },
    };
  }
  const sumItems = items => items.reduce((sum, item) => sum + item.value, 0);

  /* ---------------- Hacim ---------------- */
  function isWarehouse(status, token) { return token(status) === 'DEPODA'; }
  function volume(scope, read, store, prefix) {
    const ordered = [], loaded = [], warehouse = [], transit = [], remaining = [];
    let segmentsKnown = false;
    for (const row of scope) {
      ordered.push({ row, value: read.number(row, 'orderQuantity') });
      const shipped = read.number(row, 'shipmentQuantity');
      if (shipped > 0) loaded.push({ row, value: shipped });
      const left = read.number(row, 'remainingUnits');
      if (left > 0) remaining.push({ row, value: left });
      if (Array.isArray(row && row._logisticSegments)) {
        segmentsKnown = true;
        const inWarehouse = row._logisticSegments.filter(seg => seg && seg.kind === 'partial' && isWarehouse(seg.status, read.token)).reduce((sum, seg) => sum + positive(seg.quantity), 0);
        if (inWarehouse > 0) warehouse.push({ row, value: inWarehouse });
        const onTheWay = Math.max(0, shipped - inWarehouse);
        if (onTheWay > 0) transit.push({ row, value: onTheWay });
      }
    }
    const metric = (key, items, extra) => ({ qty: sumItems(items), list: store.add(`${prefix}volume.${key}`, 'orders', 'qty', items), ...(extra || {}) });
    const out = {
      ordered: metric('ordered', ordered, { orders: ordered.length }),
      loaded: metric('loaded', loaded),
      remaining: metric('remaining', remaining),
      warehouse: segmentsKnown ? metric('warehouse', warehouse) : { status: 'missing', reason: 'no-logistics', qty: null, list: null },
      transit: segmentsKnown ? metric('transit', transit) : { status: 'missing', reason: 'no-logistics', qty: null, list: null },
      // OAB / INTAKE plan adedi bu rapora bağlı değil: 0 değil "kaynak yok".
      plan: { status: 'missing', reason: 'no-plan-source', qty: null, list: null },
    };
    out.loaded.share = ratio(out.loaded.qty, out.ordered.qty);
    return out;
  }

  /* ---------------- Termin ---------------- */
  function delivery(scope, read, store, today, prefix) {
    const cards = deps().cards;
    const weight = row => read.number(row, 'orderQuantity');
    const summary = cards.summarizePerformance(scope, today, { weight });
    const day = cards.dayValue(today);
    const onTime = [], late = [], revised = [], openOverdue = [];
    for (const row of scope) {
      const d = cards.rowDelivery(row, day);
      if (d.delayDays != null) (d.delayDays <= 0 ? onTime : late).push({ row, value: d.delayDays });
      if (d.revised) revised.push({ row, value: d.revisionDays });
      if (d.openOverdueDays != null) openOverdue.push({ row, value: d.openOverdueDays });
    }
    const id = key => `${prefix}delivery.${key}`;
    return {
      orders: summary.orders,
      units: summary.units,
      lists: {
        onTime: store.add(id('onTime'), 'orders', 'days', onTime),
        late: store.add(id('late'), 'orders', 'days', late),
        revised: store.add(id('revised'), 'orders', 'days', revised),
        openOverdue: store.add(id('openOverdue'), 'orders', 'days', openOverdue),
        onTimeUnits: store.add(id('onTimeUnits'), 'orders', 'qty', onTime.map(item => ({ row: item.row, value: weight(item.row) }))),
        loadedUnits: store.add(id('loadedUnits'), 'orders', 'qty', [...onTime, ...late].map(item => ({ row: item.row, value: weight(item.row) }))),
      },
    };
  }

  /* ---------------- LFL fiyat ---------------- */
  function lflRowsOf(observations) {
    return (Array.isArray(observations) ? observations : []).map(obs => obs && (obs.row || obs.raw) || null).filter(row => row && typeof row === 'object');
  }
  function lflHelpers(lfl) {
    const meta = row => {
      const quantity = positive(row.quantity), fob = positive(row.fob);
      return { valid: quantity > 0 && fob > 0, quantity, fob, currency: lfl.currencyForRow(row), order: clean(row.orderCode), model: clean(row.modelName) };
    };
    const groupValue = (row, dims) => dims.map(dim => clean(row[dim]).toUpperCase()).join('\u0001');
    return { rowMeta: meta, groupValue, dtrTypeForRow: () => 'DTR' };
  }
  function previousSeasonOf(season, list) {
    const rules = deps().rules;
    if (!rules || !rules.previousSeasonByPrefix) return '';
    const prev = rules.previousSeasonByPrefix(season, list);
    // Kural, aynı önekli önceki yıl yoksa kronolojideki önceki sezona düşer (6W26 → 6S27).
    // LFL kıyası yalnız aynı önekli bir önceki yılla yapılır: tek adaylı çağrı yalnız
    // tam önek eşleşmesinde adayı döndürür; aksi hâlde kıyas "kaynak yok"tur.
    return prev && prev !== season && rules.previousSeasonByPrefix(season, [prev]) === prev ? prev : '';
  }
  function price(lflRows, season, previousSeason, store, prefix) {
    const lfl = deps().lfl, helpers = lflHelpers(lfl);
    const current = lflRows.filter(row => clean(row.season) === season && helpers.rowMeta(row).valid);
    const previous = lflRows.filter(row => clean(row.season) === previousSeason && helpers.rowMeta(row).valid);
    if (!current.length) return { status: 'missing', reason: 'no-current-lfl', previousSeason };
    const dims = lfl.DEFAULT_BREAKDOWN.slice();
    const curSummary = lfl.summary(current, helpers), prevSummary = lfl.summary(previous, helpers);
    const comparable = lfl.comparablePeriodRows(current, previous, dims, helpers);
    const changes = lfl.comparableChanges(comparable);
    const currencies = ['USD', 'TRY'].filter(code => curSummary.byCurrency[code]).map(code => ({
      currency: code,
      current: curSummary.byCurrency[code].avg, currentQty: curSummary.byCurrency[code].qty,
      previous: prevSummary.byCurrency[code] ? prevSummary.byCurrency[code].avg : null, previousQty: prevSummary.byCurrency[code] ? prevSummary.byCurrency[code].qty : 0,
    }));
    const item = row => ({ row, value: helpers.rowMeta(row).quantity });
    const comparableQty = comparable.currentRows.reduce((sum, row) => sum + helpers.rowMeta(row).quantity, 0);
    return {
      status: previous.length && comparable.currentRows.length ? 'ok' : 'missing',
      reason: !previous.length ? 'no-previous-season' : (!comparable.currentRows.length ? 'no-comparable' : ''),
      previousSeason, breakdown: dims, currencies,
      fisher: changes.fisher, weighted: changes.weighted,
      comparableQty, coverage: ratio(comparableQty, curSummary.qty),
      lists: {
        current: store.add(`${prefix}price.current`, 'lfl', 'qty', current.map(item)),
        previous: store.add(`${prefix}price.previous`, 'lfl', 'qty', previous.map(item)),
        comparable: store.add(`${prefix}price.comparable`, 'lfl', 'qty', comparable.currentRows.map(item)),
      },
    };
  }

  /* ---------------- FOB sonrası (landed / FOB) ---------------- */
  function landed(scope, read, costRows, store) {
    if (!Array.isArray(costRows) || !costRows.length) return { status: 'missing', reason: 'no-post-fob' };
    const lfl = deps().lfl, index = lfl.buildCostIndex(costRows);
    const items = [];let landedSum = 0, fobSum = 0;
    for (const row of scope) {
      // FOB Sonrası değerleri USD'dir: yalnız USD (Türkiye dışı) sipariş FOB'u ile oranlanır.
      if (lfl.isTurkeyCountry(read.text(row, 'country'))) continue;
      const found = index.lookup({ orderCode: read.text(row, 'orderCode'), colourCode: read.text(row, 'colourCode') });
      const landedValue = found && Number(found.landedActual), fob = read.number(row, 'fob'), qty = read.number(row, 'orderQuantity');
      if (!(landedValue > 0) || !(fob > 0) || !(qty > 0)) continue;
      landedSum += qty * landedValue; fobSum += qty * fob;
      items.push({ row, value: qty, landed: landedValue, fob });
    }
    if (!items.length) return { status: 'missing', reason: 'no-matching-post-fob' };
    return { status: 'ok', ratio: landedSum / fobSum, landedAvg: landedSum / sumItems(items), fobAvg: fobSum / sumItems(items), qty: sumItems(items), list: store.add('landed', 'orders', 'qty', items) };
  }

  /* ---------------- Pazarlık kazancı (Fiyat Masası) ---------------- */
  function negotiation(requests, season, read, store) {
    if (!Array.isArray(requests)) return { status: 'missing', reason: 'no-pricing' };
    const pricing = deps().pricing, wanted = read.token(season);
    let firstSum = 0, currentSum = 0, models = 0, used = 0;const items = [];
    for (const request of requests) {
      const lines = (request && Array.isArray(request.items) ? request.items : []).filter(line => line && !line.removed && read.token(line.season) === wanted);
      if (!lines.length) continue;
      const gain = pricing.requestGain({ ...request, items: lines });
      if (!gain) continue;
      used += 1; models += gain.models; firstSum += gain.firstAvg * gain.models; currentSum += gain.currentAvg * gain.models;
      lines.forEach(line => { const neg = pricing.negotiation(line, request); if (neg) items.push({ row: { ...line, requestId: request.id, requestName: clean(request.name) }, value: neg.last, first: neg.first, rounds: neg.rounds }); });
    }
    if (!models) return { status: 'missing', reason: 'no-season-requests' };
    return { status: 'ok', scope: 'season', requests: used, models, firstAvg: firstSum / models, currentAvg: currentSum / models, gainPct: pricing.pct(currentSum, firstSum), list: store.add('negotiation', 'pricing', 'price', items) };
  }

  /* ---------------- Üretici karması ---------------- */
  function mix(observations, season, previousSeason, breakdown, group, store) {
    const insights = deps().insights;
    const dataset = insights.prepare(observations);
    const model = insights.analyze(dataset, { currentSeason: season, previousSeason, filters: group ? { [breakdown]: [group] } : {} });
    if (!model.hasComparison) return { status: 'missing', reason: 'no-previous-season' };
    const items = list => list.filter(Boolean).map(obs => ({ row: obs.row || obs.raw || obs, value: positive(obs.quantity) }));
    const entry = (m, side, key) => ({ name: m.name, volume: side === 'prev' ? m.previousVolume : m.volume, share: m.share, previousShare: m.previousShare,
      list: store.add(`mix.${key}.${m.key}`, 'lfl', 'qty', items(side === 'prev' ? m.previousItems : m.items)) });
    const shares = model.manufacturers.filter(m => m.records > 0 || m.previousRecords > 0)
      .map(m => ({ ...entry(m, m.records > 0 ? 'cur' : 'prev', 'share'), delta: m.share - m.previousShare, status: m.status }))
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.name.localeCompare(b.name, 'tr'));
    return {
      status: 'ok', previousSeason,
      manufacturers: model.totals.manufacturers,
      newcomers: insights.newcomers(model).map(m => entry(m, 'cur', 'new')),
      leavers: insights.leavers(model).map(m => entry(m, 'prev', 'exit')),
      shares,
      top3Share: model.totals.top3Share,
    };
  }

  /* ---------------- Ana hesap ---------------- */
  function build(input = {}) {
    if (input.today == null || input.today === '') throw new Error('season-close: today is an explicit input');
    const read = reader(input.fields);
    const breakdown = BREAKDOWNS.includes(input.breakdown) ? input.breakdown : BREAKDOWNS[0];
    const orders = Array.isArray(input.orders) ? input.orders : [];
    const all = seasons(orders, input.fields);
    const season = clean(input.season) || all[0] || '';
    const inSeason = orders.filter(row => read.text(row, 'season') === season);
    const groupMap = new Map();
    for (const row of inSeason) {
      const label = read.text(row, breakdown), key = read.token(label);
      if (key && !groupMap.has(key)) groupMap.set(key, label);
    }
    const groups = [...groupMap.entries()].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label, 'tr'));
    const wanted = read.token(input.group);
    const group = wanted && groupMap.has(wanted) ? groupMap.get(wanted) : '';
    const inGroup = (row, label) => read.token(read.text(row, breakdown)) === read.token(label);
    const scope = group ? inSeason.filter(row => inGroup(row, group)) : inSeason;
    const store = listStore();

    const lflObservations = Array.isArray(input.lflObservations) ? input.lflObservations : null;
    const lflAll = lflObservations ? lflRowsOf(lflObservations) : null;
    const lflScoped = lflAll && group ? lflAll.filter(row => read.token(row[breakdown]) === read.token(group)) : lflAll;
    const lflSeasons = lflAll ? [...new Set(lflAll.map(row => clean(row.season)).filter(Boolean))] : [];
    const previousSeason = lflAll ? previousSeasonOf(season, lflSeasons) : '';
    const priceFor = (rows, prefix) => {
      if (!rows) return { status: 'missing', reason: 'no-lfl' };
      if (!previousSeason) return { status: 'missing', reason: 'no-previous-season' };
      return price(rows, season, previousSeason, store, prefix);
    };

    const table = (group ? groups.filter(g => g.label === group) : groups).map(g => {
      const rows = inSeason.filter(row => inGroup(row, g.label)), prefix = `group.${g.key}.`;
      const v = volume(rows, read, store, prefix), d = delivery(rows, read, store, input.today, prefix);
      const p = lflAll ? priceFor(lflAll.filter(row => read.token(row[breakdown]) === g.key), prefix) : { status: 'missing', reason: 'no-lfl' };
      return { key: g.key, label: g.label, ordered: v.ordered.qty, orders: v.ordered.orders, loaded: v.loaded.qty, remaining: v.remaining.qty, list: v.ordered.list,
        onTimeRate: d.orders.onTimeRate, onTimeRateUnits: d.units.onTimeRate, revisionRate: d.orders.revisionRate, avgDelayDays: d.orders.avgDelayDays,
        lfl: p.status === 'ok' ? p.fisher : null, lflStatus: p.status, lflReason: p.reason || '' };
    });

    return {
      version: 1, season, seasons: all, breakdown, group, groups, today: clean(input.today),
      volume: volume(scope, read, store, ''),
      delivery: delivery(scope, read, store, input.today, ''),
      price: priceFor(lflScoped, ''),
      landed: landed(scope, read, input.costRows, store),
      negotiation: negotiation(input.pricingRequests, season, read, store),
      mix: !lflObservations ? { status: 'missing', reason: 'no-lfl' } : !previousSeason ? { status: 'missing', reason: 'no-previous-season' } : mix(lflObservations, season, previousSeason, breakdown, group, store),
      table,
      lists: store.lists,
      scopeOrders: scope.length,
    };
  }

  /* ---------------- Excel sayfaları (saf) ---------------- */
  const REASONS = {
    'no-plan-source': ['Kaynak yok: OAB/INTAKE plan adedi bu rapora bağlı değil.', 'No source: OAB/INTAKE plan quantity is not connected to this report.'],
    'no-logistics': ['Kaynak yok: Antrepo/IAS parsiyel bilgisi yok.', 'No source: no Antrepo/IAS partial data.'],
    'no-lfl': ['Kaynak yok: LFL verisi yüklenmedi.', 'No source: LFL data is not loaded.'],
    'no-current-lfl': ['Kaynak yok: LFL verisinde bu sezon yok.', 'No source: this season is not in the LFL data.'],
    'no-previous-season': ['Kaynak yok: LFL verisinde kıyas sezonu yok.', 'No source: the comparison season is not in the LFL data.'],
    'no-comparable': ['Ortak kırılım yok: iki sezonda eşleşen MAG/MMYG/klasman yok.', 'No shared breakdown: no MAG/MMYG/class pair in both seasons.'],
    'no-post-fob': ['Kaynak yok: FOB Sonrası verisi yok.', 'No source: no post-FOB data.'],
    'no-matching-post-fob': ['Kaynak yok: FOB Sonrası verisi bu siparişlerle eşleşmedi.', 'No source: post-FOB data does not match these orders.'],
    'no-pricing': ['Kaynak yok: Fiyat Masası kaydı okunamadı.', 'No source: Pricing Desk records could not be read.'],
    'no-season-requests': ['Kaynak yok: bu sezona ait Fiyat Masası turu yok.', 'No source: no Pricing Desk rounds for this season.'],
  };
  function reasonText(reason, lang) { const copy = REASONS[reason]; return copy ? copy[lang === 'en' ? 1 : 0] : ''; }
  const round = (value, digits = 4) => (value == null || !Number.isFinite(value) ? null : Math.round(value * 10 ** digits) / 10 ** digits);
  function exportSheets(report, lang = 'tr') {
    const en = lang === 'en', L = (tr, eng) => (en ? eng : tr);
    const K = { metric: L('Metrik', 'Metric'), value: L('Değer', 'Value'), source: L('Kaynak', 'Source'), note: L('Not', 'Note') };
    const row = (metric, value, source, note) => ({ [K.metric]: metric, [K.value]: value, [K.source]: source, [K.note]: note || '' });
    const section = (part, metric, value, source) => (part && part.status === 'missing' ? row(metric, null, source, reasonText(part.reason, lang)) : row(metric, value, source, ''));
    const v = report.volume, d = report.delivery, p = report.price;
    const usd = p.currencies && p.currencies.find(item => item.currency === 'USD');
    const summary = [
      row(L('Sezon', 'Season'), report.season, 'ASAS', report.group ? `${report.breakdown}: ${report.group}` : L('Tüm kapsam', 'Whole scope')),
      row(L('Sipariş adedi', 'Ordered quantity'), v.ordered.qty, 'ASAS', `${v.ordered.orders} ${L('sipariş', 'orders')}`),
      row(L('Yüklenen adet', 'Loaded quantity'), v.loaded.qty, 'Antrepo/IAS', ''),
      section(v.warehouse, L('Depoya giren', 'In warehouse'), v.warehouse.qty, 'Antrepo/IAS'),
      section(v.transit, L('Yolda', 'In transit'), v.transit.qty, 'Antrepo/IAS'),
      row(L('Kalan adet', 'Remaining quantity'), v.remaining.qty, 'ASAS', ''),
      section(v.plan, 'Plan (OAB/INTAKE)', null, 'OAB/INTAKE'),
      row(L('Zamanında yükleme (sipariş)', 'On-time loading (orders)'), round(d.orders.onTimeRate), L('Üretici kartı motoru', 'Manufacturer card engine'), `${d.orders.onTime}/${d.orders.loaded}`),
      row(L('Zamanında yükleme (adet)', 'On-time loading (units)'), round(d.units.onTimeRate), L('Üretici kartı motoru', 'Manufacturer card engine'), `${d.units.onTimeQty}/${d.units.loadedQty}`),
      row(L('Ortalama gecikme (gün)', 'Average delay (days)'), d.orders.avgDelayDays, L('Üretici kartı motoru', 'Manufacturer card engine'), L('Geç yüklenen siparişlerde', 'Across late orders')),
      row(L('Revize oranı (sipariş)', 'Revision rate (orders)'), round(d.orders.revisionRate), L('Üretici kartı motoru', 'Manufacturer card engine'), `${d.orders.revised}/${d.orders.measured}`),
      row(L('Revize oranı (adet)', 'Revision rate (units)'), round(d.units.revisionRate), L('Üretici kartı motoru', 'Manufacturer card engine'), ''),
      section(p, L('Adet ağırlıklı FOB (USD)', 'Quantity-weighted FOB (USD)'), usd ? round(usd.current) : null, 'LFL'),
      section(p, L('LFL FOB değişimi % (Fisher)', 'LFL FOB change % (Fisher)'), round(p.fisher, 2), 'LFL'),
      section(p, L('LFL FOB değişimi % (ağırlıklı)', 'LFL FOB change % (weighted)'), round(p.weighted, 2), 'LFL'),
      section(report.landed, 'Landed / FOB', round(report.landed.ratio), L('FOB Sonrası', 'Post-FOB')),
      section(report.negotiation, L('Pazarlık kazancı %', 'Negotiation gain %'), round(report.negotiation.gainPct, 2), L('Fiyat Masası', 'Pricing Desk')),
      section(report.mix, L('Yeni üreticiler', 'New manufacturers'), report.mix.newcomers ? report.mix.newcomers.map(m => m.name).join(', ') : null, 'LFL'),
      section(report.mix, L('Çıkan üreticiler', 'Exiting manufacturers'), report.mix.leavers ? report.mix.leavers.map(m => m.name).join(', ') : null, 'LFL'),
    ];
    const breakdown = report.table.map(item => ({
      [report.breakdown === 'mag' ? 'MAG' : L('Buyer grubu', 'Buying group')]: item.label,
      [L('Sipariş', 'Orders')]: item.orders, [L('Sipariş adedi', 'Ordered quantity')]: item.ordered, [L('Yüklenen', 'Loaded')]: item.loaded, [L('Kalan', 'Remaining')]: item.remaining,
      [L('Zamanında % (sipariş)', 'On-time % (orders)')]: round(item.onTimeRate), [L('Zamanında % (adet)', 'On-time % (units)')]: round(item.onTimeRateUnits),
      [L('Revize %', 'Revised %')]: round(item.revisionRate), [L('LFL FOB % (Fisher)', 'LFL FOB % (Fisher)')]: round(item.lfl, 2),
    }));
    const contribution = new Map();
    const note = (id, key) => (report.lists[id] ? report.lists[id].items : []).forEach(item => { const out = contribution.get(item.row) || {}; out[key] = item.value; contribution.set(item.row, out); });
    note(v.loaded.list, 'loaded'); note(v.remaining.list, 'remaining');
    if (v.warehouse.list) note(v.warehouse.list, 'warehouse');
    if (v.transit.list) note(v.transit.list, 'transit');
    note(d.lists.onTime, 'delay'); note(d.lists.late, 'delay');
    const orders = report.lists[v.ordered.list].items.map(item => {
      const extra = contribution.get(item.row) || {};
      const r = item.row;
      return {
        [L('Sipariş Kod', 'Order Code')]: r['Order Code'] ?? r['Sipariş Kod'] ?? '', 'Model': r['Model Name'] ?? r['Model Adı'] ?? '', [L('Renk Kod', 'Colour Code')]: r['C.Code'] ?? '',
        [L('Üretici', 'Manufacturer')]: r.Manufacturer ?? '', [L('Sipariş adedi', 'Ordered quantity')]: item.value, [L('Yüklenen', 'Loaded')]: extra.loaded ?? 0,
        [L('Depoda', 'In warehouse')]: extra.warehouse ?? 0, [L('Yolda', 'In transit')]: extra.transit ?? 0, [L('Kalan', 'Remaining')]: extra.remaining ?? 0,
        [L('Gecikme (gün)', 'Delay (days)')]: extra.delay ?? null,
      };
    });
    return [
      { name: L('Özet', 'Summary'), rows: summary },
      { name: L('Kırılım', 'Breakdown'), rows: breakdown },
      { name: L('Siparişler', 'Orders'), rows: orders },
    ];
  }

  return Object.freeze({ BREAKDOWNS, seasons, build, exportSheets, reasonText });
});
