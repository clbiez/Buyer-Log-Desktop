'use strict';

// CP / Siparişler lojistik alt detayı (2026-12-16, kullanıcı talebi — seçenek B):
// plana göre gecikmeye / erken gelmeye neden olan aşamalar parsiyel bazında,
// ortak zaman ekseninde ve tek kırılımla (kalemlerin toplamı = gösterilen fark)
// gösterilir; gecikme/iyileşme yazısına tıklayınca alt detay açılır.

const test = require('node:test');
const assert = require('node:assert/strict');
const parse = require('../server/lib/parse.js');
const SM = require('../public/transit-stage-model.js');

const DAY = 86400000;
const now = new Date();
const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
const iso = offset => new Date(todayUtc + offset * DAY).toISOString().slice(0, 10);

function model() {
  const list = [];
  for (let i = 0; i < 12; i += 1) {
    const s = -200 + i * 4;
    list.push({ country: 'Hindistan', vehicle: 'Gemi', arrived: true, loadingRequest: iso(s), handover: iso(s + 3), cutOff: iso(s + 7),
      actualLoading: iso(s + 9), eta: iso(s + 49), summaryDeclaration: iso(s + 50), warehouseApproval: iso(s + 51), transitDeclaration: iso(s + 52), warehouseEntry: iso(s + 54) });
  }
  return SM.buildModel(list, { today: iso(0) });
}
const order = () => ({
  ocode: 93001, _matchOcode: '93001', model: 'MODEL-CP', ccode: 'C1', colour: 'BLACK', qty: 200, kalan: 100, antrepo: 0, merkezSevkeHazirKalan: 0,
  fob: 5, plm: '', ozel: '', manufacturer: 'MF', season: '26SS', category: 'K', merch: 'MAG', ageGroup: 'A', buyerGrup: 'BG', countryRaw: 'HINDISTAN',
  license: '', productDescription: '', ex: new Date(todayUtc - 30 * DAY), retail: new Date(todayUtc + 20 * DAY), mb: new Date(todayUtc + 35 * DAY),
  opd: new Date(todayUtc - 90 * DAY), shipConf: null, buyer: 'B', line: 'L',
});
const ias = over => ({ 'Sipariş Kod': 93001, 'Ürün Adı': 'MODEL-CP', 'Renk Kod': 'C1', 'Renk Tanım': 'BLACK', 'Supplier Portal Statü': 'Yolda', // i18n-ignore
  'Vasita Tanim': 'Gemi', 'Yükleme Toplam Adet': 100, 'Tahmini Antrepo Giriş Tarihi': iso(40), ...over }); // i18n-ignore
// Kural 28 g: geçmiş ortalama Handover → Antrepo 51 g → plan farkı geç yönde.
const RULE = [{ id: 'sea', exfStart: '', exfEnd: '', seasons: [], countries: [], delType: 'Gemi', days: 28 }];

function cpRow() {
  const ov = { ...require('../server/db').defaultOverrides(), transitRules: RULE, transitAnalysis: model() };
  const map = parse.parseAntrepoRows([
    // Parsiyel 1: Cut Off 9 g sonra (ortalama 4), yükleme 2 g sonra; planlı ETA gelecekte.
    ias({ 'İthalat Dosya No': 'F1', 'Yükleme Talep Tarih': iso(-40), 'HANDOVER Tarihi': iso(-37), 'Cut Off Tarihi': iso(-28), 'Fiili Yükleme Tarih': iso(-26), 'ETA Tarih': iso(30) }), // i18n-ignore
    // Parsiyel 2: Handover 5 gün önce, henüz yüklenmedi.
    ias({ 'İthalat Dosya No': 'F2', 'Yükleme Talep Tarih': iso(-8), 'HANDOVER Tarihi': iso(-5) }), // i18n-ignore
  ], ov);
  return parse.buildCPRowsFromASAS([order()], map, ov)[0];
}
const partials = row => row._logisticSegments.filter(s => s.kind === 'partial').sort((a, b) => a.partialNo - b.partialNo);

test('sunucu: parsiyelin aşama özeti tarihli kilometre taşlarını (Handover ve sonrası) taşır', () => {
  const [p1, p2] = partials(cpRow());
  assert.ok(p1.stage && p2.stage, 'iki yoldaki parsiyelde aşama özeti');
  assert.deepEqual(p1.stage.ms, { handover: iso(-37), cutOff: iso(-28), actualLoading: iso(-26), eta: iso(30) });
  assert.deepEqual(p2.stage.ms, { handover: iso(-5) });
  assert.equal(p1.stage.plan, 'eta', 'gelecekteki ETA tarifedir');
});

test('sunucu: kırılım kalemleri (plan farkı + aşama kalemleri) tam olarak gösterilen farka eşittir', () => {
  const row = cpRow();
  for (const segment of partials(row)) {
    const st = segment.stage, why = st.why;
    assert.ok(why, 'kural tanımlı: kırılım var');
    const planGap = why.basisToHandover + why.base - why.ruleDays;
    const late = planGap + why.items.reduce((sum, item) => sum + item.days, 0);
    assert.equal(late, -st.vsRule, JSON.stringify(why));
  }
  const plan = partials(row)[0].stage.why.items.find(item => item.kind === 'plan');
  assert.ok(plan && plan.from && Number.isInteger(plan.actual) && Number.isInteger(plan.expected), JSON.stringify(plan));
  assert.equal(plan.days, plan.actual - plan.expected);
});

// ---------- istemci: app-main.js'in GERÇEK fonksiyonları (kaynaktan çıkarılır) ----------
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const BR = require('../public/business-rules.js');
const { extractFunction } = require('./helpers/app-main-functions');
const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');
const UI = fs.readFileSync(path.join(__dirname, '..', 'public', 'ui-components.css'), 'utf8');

function constSource(name) {
  const match = new RegExp(`\\nconst ${name} ?=`).exec(APP);
  assert.ok(match, `const ${name} bulunmalı`);
  const start = match.index + 1;
  let i = APP.indexOf('=', start) + 1, depth = 0;
  for (; i < APP.length; i += 1) {
    const ch = APP[i];
    if (ch === "'" || ch === '"' || ch === '`') { const q = ch; for (i += 1; APP[i] !== q; i += 1) if (APP[i] === '\\') i += 1; continue; }
    if ('{[('.includes(ch)) depth += 1;
    else if ('}])'.includes(ch)) depth -= 1;
    else if (ch === ';' && depth === 0) break;
  }
  return APP.slice(start, i + 1);
}
const CONSTS = ['STATUS_EN', 'STATUS_TR', 'CP_STAGE_SHORT_LABELS', 'CP_STAGE_SPANS', 'CP_STAGE_MILESTONE_LABELS', 'CP_STAGE_MILESTONE_ORDER', 'CP_STAGE_GROUPS', 'CP_STAGE_GROUP_ORDER', 'cpRealizedCache', 'cpLogisticFocus', 'CP_FLOW_NODE_GAP', 'cpFlowTone'];
const FUNCTIONS = ['escapeHtml', 'fmtDate', 'coerceDateLoose', 'makeDateOnly', 'dateOnlyFromDateObject', 'excelSerialToDateOnly', 'norm', 'dateOrdinal', 'toNum', 'fmtInt', 'nfIntTR',
  'statusDisplay', 'statusTone', 'badge', 'transitDelTypeDisplay', 'normalizeTransitDelType', 'turknorm', 'lineKeyOfRow', 'isWarehouseShortageStatus', 'isShortageStatus',
  'cpLogisticSegments', 'cpLogisticHasDetails', 'cpLogisticExpandedSet', 'cpLogisticSegmentTitle', 'cpLogisticPriorityText', 'cpShortageActionHtml', 'cpManualStatusActionHtml', 'cpManualStatusEditable', 'cpManualStatusSource',
  'cpSegmentArrived', 'cpSegmentRealized', 'cpVesselLinkHtml', 'cpRealizedWhyText', 'resolveTransitDaysForValues', 'cpStageRunText', 'cpStageRunTitle', 'cpStageShiftText', 'cpStageShiftHtml', 'cpPartialViewShiftHtml',
  'cpStageGroupLabel', 'cpStageGroupsBetween', 'cpDaysEffectText', 'cpFlowDevText', 'cpStageBreakdown', 'cpStageItemText', 'cpStageWhyText',
  'cpLogisticFocusMap', 'cpLogisticFocusKey', 'cpLogisticLatestStageSegment', 'cpLogisticFocusSegment', 'cpFlowDateOf', 'cpFlowFmt', 'cpFlowPct', 'cpFlowAxis', 'cpFlowTicks', 'cpFlowMarks', 'cpFlowAxisHtml',
  'cpFlowStartPoints', 'cpFlowAddStart', 'cpFlowTrackHtml', 'cpFlowStageSpec', 'cpFlowRealizedSpec', 'cpFlowPlainSpec', 'cpFlowLaneInfoHtml', 'cpFlowRetailText', 'cpFlowResultHtml', 'cpFlowLaneHtml', 'cpFlowSummaryHtml', 'cpFlowWhyHtml',
  'cpLogisticDetailCardHtml', 'cpLogisticDetailRowHtml'];
function loadClient(lang = 'tr') {
  // Statü çeviri tablolarının normalize yedekleri (app-main.js'teki üç satır olduğu gibi).
  const statusIndex = APP.slice(APP.indexOf('const STATUS_EN_TN={},STATUS_TR_TN={};'), APP.indexOf('\n', APP.indexOf('Object.entries(STATUS_TR).forEach')));
  const code = [...CONSTS.map(constSource), statusIndex, ...FUNCTIONS.map(name => extractFunction(APP, name))].join('\n');
  const context = vm.createContext({
    appLang: lang, window: {}, BLBusinessRules: BR, ISO_DAY_CACHE_MAX: 20000, _isoDayCache: new Map(), _nfIntTR: null,
    state: { cpLogisticExpanded: new Set(), ordersLogisticExpanded: new Set(), overrides: { transitRules: RULE } },
    BLRevision: { isAutomaticExFactory: () => false }, cpShortagePending: new Map(), Intl, Date, Math, JSON, Number, String, Map, Set, WeakMap, Array, Object, isNaN,
  });
  vm.runInContext(`${code}\n;globalThis.__x={${FUNCTIONS.join(',')},cpLogisticFocus};`, context, { filename: 'app-main.js (seçili fonksiyonlar)' });
  return context.__x;
}
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const clientRow = () => JSON.parse(JSON.stringify(cpRow()));

test('istemci: tek kırılım — liste kalemleri ve özet çubuğu gösterilen farka eşit, grup etiketli', () => {
  const c = loadClient('tr');
  const row = clientRow();
  const [p1] = partials(row);
  const b = c.cpStageBreakdown(p1.stage.vsRule, p1.stage.why, p1.stage);
  assert.equal(b.late, -p1.stage.vsRule);
  assert.equal(b.items.reduce((sum, item) => sum + item.days, 0), b.late, 'kalemlerin toplamı = plana göre geç gün');
  assert.deepEqual(JSON.parse(JSON.stringify(b.items.map(item => [item.kind, item.group]))), [['planGap', 'plan'], ['done', 'loading'], ['plan', 'transit']]);
  // Etki metni işaretsiz, yön kelimeyle (ürün kararı).
  assert.equal(c.cpDaysEffectText(5), '5 g geç');
  assert.equal(c.cpDaysEffectText(-2), '2 g erken');
  // Üzerine gelince metni aynı kalemlerden.
  const tip = c.cpStageWhyText(p1.stage.vsRule, p1.stage.why, p1.stage);
  assert.match(tip, /Kural ↔ geçmiş ortalama \(ortalama Handover → Antrepo 51 g, kural 28 g\): 23 g geç/);
  assert.match(tip, /Handover → Cut Off \(9 g sürdü, beklenen 4 g\): 5 g geç/);
  assert.match(tip, /Taşıyıcı tarifesi: ETA \d\d\.\d\d\.\d\d \(IAS\) \(Fiili Yükleme → ETA 56 g, beklenen 40 g\): 16 g geç/);
});

test('istemci: alt detay — özet, ortak eksende parsiyel şeritleri ve en geç varan parsiyelin kırılımı', () => {
  const c = loadClient('tr');
  const row = clientRow();
  row._id = 7;
  c.cpLogisticExpandedSet('cp').add(7);
  const html = c.cpLogisticDetailRowHtml(row, [{ k: 'a' }, { k: 'b' }], true, 'cp');
  assert.match(html, /^<td colspan="3" class="cpLogisticDetailCell"><div class="cpLogisticDetailCard cpFlowCard">/);
  const [p1, p2] = partials(row);
  const latest = p2.stage.eta > p1.stage.eta ? p2 : p1;
  assert.equal(row._stageVsRule, latest.stage.vsRule, 'satırdaki fark yazısı = en geç varan parsiyel');
  const flat = text(html);
  // Özet: plana göre, Retail'e göre, farkın kaynağı.
  assert.match(flat, new RegExp(`Plana göre ${-latest.stage.vsRule} g geç Parsiyel ${latest.partialNo} · en geç varan`));
  assert.match(flat, /Retail'e göre \d+ g (geç|erken)/);
  assert.match(flat, /Farkın kaynağı · Parsiyel \d/);
  assert.match(flat, /Farkın 23 günü operasyonel değil: kural 28 g, geçmiş ortalama 51 g\./);
  // Sipariş tarihleri bir kez; her segment bir şerit.
  assert.equal((html.match(/class="cpFlowOrderLine"/g) || []).length, 1);
  assert.equal((html.match(/class="cpFlowLane /g) || []).length, row._logisticSegments.length);
  assert.equal((html.match(/class="cpFlowTrack"/g) || []).length, row._logisticSegments.length);
  // Kırılım odaktaki (en geç varan) parsiyelde; toplam satırı farka eşit.
  assert.match(html, new RegExp(`<div class="cpFlowWhy" data-seg="${latest.id}">`));
  assert.match(flat, new RegExp(`Parsiyel ${latest.partialNo} · plana göre neden ${-latest.stage.vsRule} g geç\\?`));
  assert.match(flat, new RegExp(`Toplam .*?${-latest.stage.vsRule} g geç$`));
  // Parsiyel 1 şeridi: Handover → Cut Off 9 g (5 g geç) gerçekleşen; tarife segmenti geç tonda; kural planı çizgisi.
  const lane1 = html.slice(html.indexOf(`data-seg="${p1.id}"`), html.indexOf('</div></div>', html.indexOf(`data-seg="${p1.id}"`) + 1));
  assert.match(lane1, /class="cpFlowSeg is-done is-late"[^>]*title="Handover → Cut Off: 9 g · 9 g sürdü, beklenen 4 g · 5 g geç"/);
  assert.match(lane1, /class="cpFlowSeg is-next is-late"[^>]*title="Taşıyıcı tarifesi: ETA/);
  assert.match(lane1, /class="cpFlowPlan"/);
  assert.match(lane1, /class="cpFlowMark is-today"/);
  assert.match(lane1, /class="cpFlowMark is-retail"/);
  // Her yoldaki parsiyelde odak düğmesi; odaktaki basılı.
  assert.match(html, new RegExp(`class="cpStageShift cpFlowWhyBtn is-late is-focus" data-id="7" data-seg="${latest.id}" aria-pressed="true"`));
  const other = latest === p1 ? p2 : p1;
  assert.match(html, new RegExp(`class="cpStageShift cpFlowWhyBtn is-late" data-id="7" data-seg="${other.id}" aria-pressed="false"`));
});

test('istemci: Bugün ve Retail eksen etiketleri birbirinden uzağa yaslanır (yakın tarihlerde çakışmaz)', () => {
  const c = loadClient('tr');
  const row = clientRow(), segments = c.cpLogisticSegments(row), today = c.dateOrdinal('2026-12-16');
  const labels = retail => {
    row['Retail Date'] = retail;
    const html = c.cpFlowAxisHtml(c.cpFlowAxis(row, segments, today), today, row);
    return [/cpFlowMarkLabel is-today (is-before|is-after)/.exec(html)?.[1], /cpFlowMarkLabel is-retail (is-before|is-after)/.exec(html)?.[1]];
  };
  assert.deepEqual(labels('2027-01-05'), ['is-before', 'is-after'], 'Retail sonra: Bugün sola, Retail sağa');
  assert.deepEqual(labels('2026-12-01'), ['is-after', 'is-before'], 'Retail önce: Retail sola, Bugün sağa');
  assert.deepEqual(labels(''), ['is-after', undefined], 'Retail yoksa Bugün sağda');
  assert.match(CSS, /\.cpFlowMarkLabel\.is-after\{transform:translateX\(4px\);\}/);
  assert.match(CSS, /\.cpFlowMarkLabel\.is-before\{transform:translateX\(calc\(-100% - 4px\)\);\}/);
});

test('istemci: odak değişince kırılım ve özet o parsiyele geçer; kapalı / Partial View satırında detay yok', () => {
  const c = loadClient('tr');
  const row = clientRow();
  row._id = 3;
  const [p1, p2] = partials(row);
  const early = p1.stage.eta < p2.stage.eta ? p1 : p2;
  assert.equal(c.cpLogisticDetailRowHtml(row, [], false, 'cp'), '', 'kapalı satır');
  c.cpLogisticExpandedSet('cp').add(3);
  c.cpLogisticFocus.cp.set(c.cpLogisticFocusKey(row), early.id);
  const html = c.cpLogisticDetailRowHtml(row, [], false, 'cp');
  assert.match(html, new RegExp(`<div class="cpFlowWhy" data-seg="${early.id}">`));
  assert.match(text(html), new RegExp(`Plana göre ${-early.stage.vsRule} g geç Parsiyel ${early.partialNo} Planlanan`), 'özet odaktaki parsiyel; "en geç varan" yazmaz');
  assert.equal(c.cpLogisticDetailRowHtml({ ...row, _partialViewActive: true }, [], false, 'cp'), '');
});

test('istemci: satırdaki plana göre fark yazısı alt detayı açan düğmedir; detay yoksa düz metin', () => {
  const c = loadClient('tr');
  const row = clientRow();
  row._id = 11;
  const html = c.cpStageShiftHtml(row);
  assert.match(html, /^<button type="button" class="cpStageShift is-action is-late" data-flow-open="11" title="Aşama ETA&#39;sı planlanan ETA&#39;ya göre/);
  assert.equal(text(html), `${-row._stageVsRule} g geç`);
  const bare = c.cpStageShiftHtml({ ...row, _logisticSegments: [] });
  assert.match(bare, /^<small class="cpStageShift is-late"/);
  // Tıklama işleyicisi: ok ve fark yazısı aynı açılır kümeyi kullanır; odak düğmesi yalnız kartı yeniden çizer.
  assert.match(APP, /const toggle=e\.target\.closest\('\.cpLogisticToggle,\[data-flow-open\]'\);/);
  assert.match(APP, /if\(cpFlowFocusClick\(e,el,tableKey,rerender\)\)return;/);
  assert.match(APP, /cell\.innerHTML=cpLogisticDetailCardHtml\(row,tableKey\);\n  cpFlowPlay\(table,id,'\.cpFlowWhy'\);/);
  // Motion+: açılan kart ve değişen kırılım ortak 'card' hareketiyle.
  assert.match(APP, /function cpFlowPlay\(table,id,selector\)\{[\s\S]*?window\.BLMotionPlus\?\.play\?\.\('card',el\);/);
  // Excel: fark yazısı dışa aktarımda süs olarak atılır (sınıf korunur).
  assert.match(APP, /const XLS_EXPORT_DECORATION_SELECTOR='[^']*\.cpStageShift'/);
});

test('istemci: depodaki parsiyel gerçekleşen süreyle, üretim bakiyesi hesaplanan tarihle şeritte', () => {
  const c = loadClient('tr');
  const row = clientRow();
  row._id = 5;
  row._logisticSegments.push(
    { id: 'partial-9', kind: 'partial', partialNo: 3, priority: 3, quantity: 50, status: 'Depoda', delType: 'Gemi', handover: iso(-80), arrival: iso(-30), entry: iso(-28) }, // i18n-ignore
    { id: 'production', kind: 'production', priority: 1, quantity: 20, status: 'Üretimde', delType: 'Gemi', arrival: iso(60) }, // i18n-ignore
  );
  c.cpLogisticExpandedSet('cp').add(5);
  const html = c.cpLogisticDetailRowHtml(row, [], false, 'cp');
  const flat = text(html);
  assert.match(flat, /Antrepo girişi \d\d\.\d\d\.\d\d ✓ 52 g · 24 g geç/, 'Handover → giriş 52 g, kural 28 g');
  assert.match(flat, /Üretimde kalan .* Antrepo tarihi \d\d\.\d\d\.\d\d Ex-Factory üzerinden hesaplandı/);
  assert.match(html, /Antrepo \d\d\.\d\d\.\d\d \(hesap\)/);
});

test('istemci: TR/EN — dil değişince tüm alt detay metni İngilizce', () => {
  const c = loadClient('en');
  const row = clientRow();
  row._id = 1;
  c.cpLogisticExpandedSet('cp').add(1);
  assert.match(text(c.cpLogisticDetailRowHtml(row, [], false, 'cp')), /Vs plan \d+ d late Partial \d · latest arrival/);
  // Kırılımı çok kalemli parsiyele odakla: tüm kalem metinleri görünür.
  const [p1] = partials(row);
  c.cpLogisticFocus.cp.set(c.cpLogisticFocusKey(row), p1.id);
  const flat = text(c.cpLogisticDetailRowHtml(row, [], false, 'cp'));
  assert.match(flat, /Logistics flow .* loaded/);
  assert.match(flat, /Vs retail \d+ d (late|early)/);
  assert.match(flat, /Source of the difference/);
  assert.match(flat, /Transit rule vs\. historical average/);
  assert.match(flat, /Carrier schedule: ETA/);
  assert.doesNotMatch(flat, /Plana göre|Farkın|geç|erken|Bugün|Sipariş|Yükleme onayı/);
});

test('sözleşme: istemci aşama grupları modelin STAGES gruplarıyla aynı; eski tablo kalktı; stiller token tabanlı', () => {
  const c = loadClient('tr');
  const groups = vm.runInNewContext(`(${constSource('CP_STAGE_GROUPS').replace(/^const CP_STAGE_GROUPS=/, '').replace(/;$/, '')})`);
  assert.deepEqual(JSON.parse(JSON.stringify(groups)), Object.fromEntries(SM.STAGES.map(stage => [stage.code, stage.group])));
  assert.equal(c.cpStageGroupsBetween('actualLoading', 'summaryDeclaration'), 'transit+customs');
  assert.doesNotMatch(APP, /cpLogisticDetailGridHead|cpLogisticDetailLine|function cpLogisticStageHtml|function cpLogisticRealizedHtml/);
  assert.doesNotMatch(CSS, /cpLogisticDetailGridHead|cpLogisticDetailLine|cpLogisticPriorityLegend/);
  assert.doesNotMatch(UI, /cpLogisticDetailGridHead|cpLogisticDetailLine|cpLogisticPriorityLegend/);
  // Görünüm yalnız ortak tokenlardan: yeni stil bloklarında sabit renk yok.
  const flowRules = UI.split('\n').filter(line => line.includes('.cpFlow')).join('\n');
  assert.ok(flowRules.length > 0, 'cpFlow görünüm kuralları ui-components.css içinde');
  assert.doesNotMatch(flowRules, /#[0-9a-f]{3,8}\b|rgba?\(|gradient/i);
  // Odaktaki parsiyel düğmesi aria-pressed taşır: genel seçili düğme vurgu zemini (\[aria-pressed="true"\]) ezilir.
  assert.match(UI, /html\[data-ui-system="manifest"\] button\.cpStageShift\.cpFlowWhyBtn\[aria-pressed\] \{background:transparent !important;/);
  // Sipariş satırı kendi TR/EN metnini taşır; sözlük ağı "Retail"i "Retail Depo"ya çevirmez.
  assert.match(APP, /<div class="cpFlowOrderLine" data-no-i18n>/);
});

// 2026-12-18 kullanıcı talebi: şeritte gün bilgisinin yanında ortalamadan sapma
// "+X g" (ortalamadan uzun) / "−Y g" (kısa). Plana göre farklar ve kırılım listesi
// yön kelimesiyle kalır (ürün kararı); işaretin anlamını lejant yazar.
test('istemci: şerit etiketleri ortalamaya göre sapmayı işaretli gösterir (+ uzun, − kısa)', () => {
  const c = loadClient('tr');
  assert.equal(c.cpFlowDevText(5), '+5 g');
  assert.equal(c.cpFlowDevText(-2), '−2 g');
  assert.equal(c.cpFlowDevText(0), '');
  assert.equal(c.cpFlowDevText(3, false), '+3');
  const row = clientRow(), [p1] = partials(row), today = c.dateOrdinal(iso(0));
  const segs = c.cpFlowStageSpec(p1, today).segments;
  const pick = seg => [seg.label, seg.short, seg.tiny];
  // Handover → Cut Off 9 g, ortalama 4 g.
  assert.deepEqual(pick(segs.find(seg => seg.style === 'done' && seg.tone === 'late')), ['9 g · +5 g', '9 g +5', '+5']);
  // Taşıyıcı tarifesi: Fiili Yükleme → ETA 56 g, ortalama 40 g.
  assert.deepEqual(pick(segs.find(seg => seg.style === 'next' && seg.tone === 'late')), ['tarife · +16 g', '+16 g', '+16']);
  // Koşan adım: ortalama aşılmadıysa sapma yok; aşıldıysa aşım "+N g".
  const run = st => pick(c.cpFlowStageSpec({ ...p1, stage: { ...p1.stage, ...st } }, today).segments.find(seg => seg.style === 'run'));
  assert.deepEqual(run({ days: 30, mean: 40, over: 0 }), ['şu an 30/40 g', '30/40 g', '']);
  assert.deepEqual(run({ days: 45, mean: 40, over: 5 }), ['şu an 45/40 g · +5 g', '45/40 g +5', '+5']);
  const e = loadClient('en'), en = e.cpFlowStageSpec(p1, today).segments;
  assert.equal(en.find(seg => seg.style === 'done' && seg.tone === 'late').label, '9 d · +5 d');
  assert.equal(en.find(seg => seg.style === 'next' && seg.tone === 'late').label, 'schedule · +16 d');
});

test('istemci: segment etiketinin biçimleri ve sığacağı yer (komşu etiketlerle birleşmez)', () => {
  const c = loadClient('tr');
  const axis = { min: 0, max: 100, x: d => Math.max(0, Math.min(100, d)) };
  const seg = (a, b, label = '', short = '', tiny = '') => ({ a, b, style: 'done', tone: 'late', label, short, tiny, title: '' });
  const parse = html => [...html.matchAll(/<span class="cpFlowSeg [^"]*" style="([^"]*)"[^>]*>(.*?)<\/span>/g)].map(([, style, inner]) => ({
    room: /--room:([\d.]+)/.exec(style)?.[1] ?? null,
    ems: [...inner.matchAll(/<em style="([^"]*)">([^<]*)<\/em>/g)].map(([, st, t]) => [t, st]),
  }));
  // Etiketli komşu: yer yalnız segmentin kendisi; şerit başı boşluğu tek yanda olduğu için kullanılmaz.
  const tight = parse(c.cpFlowTrackHtml(axis, 50, {}, { segments: [seg(10, 20, '9 g · +5 g', '9 g +5', '+5'), seg(20, 24, '4 g · −2 g', '4 g −2', '−2'), seg(24, 50, 'şu an 26/40 g', '26/40 g'), seg(50, 80)], nodes: [], plan: null }));
  assert.deepEqual(tight.map(s => s.room), ['10', '4', '26', null]);
  assert.deepEqual(tight[0].ems, [['9 g · +5 g', '--n:10'], ['9 g +5', '--n:6;--p:10'], ['+5', '--n:2;--p:6']], 'uzundan kısaya; her biçim bir öncekinin uzunluğunu taşır');
  assert.deepEqual(tight[2].ems, [['şu an 26/40 g', '--n:13'], ['26/40 g', '--n:7;--p:13']]);
  assert.deepEqual(tight[3].ems, [], 'etiketsiz segment');
  // Etiketsiz komşular arasında: segment + iki yana eşit boşluk (dar olan yan).
  const free = parse(c.cpFlowTrackHtml(axis, 50, {}, { segments: [seg(0, 40), seg(40, 45, '5 g · +1 g', '5 g +1', '+1'), seg(45, 100)], nodes: [], plan: null }));
  assert.equal(free[1].room, '85');
  // Biçim seçimi CSS'te: şerit sorgu kabı, sığmayan biçimin genişliği 0.
  assert.match(CSS, /\.cpFlowTrack\{position:relative;height:64px;min-width:0;container-type:inline-size;\}/);
  assert.match(CSS, /@supports\(width:1cqw\)\{\.cpFlowSeg>em\{--fit:calc\(var\(--room,0\) \* 1cqw\);--need:calc\(var\(--n,0\) \* 1ch \+ 6px\);--longer:calc\(var\(--p,999\) \* 1ch \+ 6px\);width:clamp\(0px,min\(\(var\(--fit\) - var\(--need\) \+ 0\.5px\) \* 1000,\(var\(--longer\) - var\(--fit\) - 0\.5px\) \* 1000\),var\(--need\)\);\}\}/);
  assert.match(CSS, /@supports not \(width:1cqw\)\{\.cpFlowSeg>em\+em\{display:none;\}\}/);
});

test('istemci: lejant + / − işaretinin ortalamaya göre olduğunu yazar (TR/EN)', () => {
  for (const [lang, late, early] of [['tr', '+g ortalamadan uzun', '−g ortalamadan kısa'], ['en', '+d longer than average', '−d shorter than average']]) {
    const c = loadClient(lang);
    const row = clientRow();
    row._id = 11;
    c.cpLogisticExpandedSet('cp').add(11);
    const flat = text(c.cpLogisticDetailRowHtml(row, [], false, 'cp'));
    assert.ok(flat.includes(late) && flat.includes(early), lang);
  }
});

test('IAS parsiyelinde gemi ve varış bağımsızdır, talep ve ASAS onayı ortak eksende Handover öncesinde görünür', () => {
  const ov = { ...require('../server/db').defaultOverrides(), transitRules: RULE, transitAnalysis: model() };
  const map = parse.parseAntrepoRows([
    ias({ 'İthalat Dosya No': 'A', 'Gemi Ad': 'BLUE & SEA / 01', 'Varış Liman': 'Depo <1>', 'Yükleme Talep Tarih': iso(-41), 'Yükleme İthalat Onay Tarih': iso(-40), 'HANDOVER Tarihi': iso(-37) }),
    ias({ 'İthalat Dosya No': 'B', 'Gemi Ad': 'SKY / 02', 'Varış Liman': 'İzmir', 'Yükleme Talep Tarih': iso(-39), 'HANDOVER Tarihi': iso(-30), 'Supplier Portal Statü':'Depoda', 'Tahmini Antrepo Giriş Tarihi':iso(-1) }),
  ], ov);
  const row = JSON.parse(JSON.stringify(parse.buildCPRowsFromASAS([{...order(),shipConf:new Date(todayUtc-39*DAY)}],map,ov)[0]));
  const [a,b] = partials(row);
  assert.deepEqual([a.arrivalPort,b.arrivalPort],['Depo <1>','İzmir']);
  assert.equal(a.loadingRequest,iso(-41));
  for (const lang of ['tr','en']) {
    const c = loadClient(lang), today = c.dateOrdinal(iso(0)), axis = c.cpFlowAxis(row,[a,b],today);
    assert.ok(axis.min < today-41);
    const lane = seg => c.cpFlowLaneHtml(row,seg,[a,b],axis,today,null);
    const first = lane(a), second = lane(b);
    assert.match(first,/BLUE &amp; SEA \/ 01/);
    assert.match(first,/Depo &lt;1&gt;/);
    assert.doesNotMatch(first,/SKY|İzmir/);
    assert.match(second,/SKY \/ 02/);
    assert.match(second,/İzmir/);
    assert.doesNotMatch(second,/BLUE|cpVesselLink/);
    const request = lang==='en'?'Loading Request':'Yükleme Talebi';
    const approval = lang==='en'?'Shipment Approval Date':'Sevkiyat Onay Tarihi';
    assert.ok(first.includes(lang==='en'?'Arrival Port':'Varış Liman'));
    for (const [html,offset,h] of [[first,-41,-37],[second,-39,-30]]) {
      const dates = text(html.match(/<div class="cpFlowStartDates".*?<\/div>/)[0]);
      assert.equal(dates,request+' '+c.cpFlowFmt(today+offset)+' → '+approval+' '+c.cpFlowFmt(today-39)+' → Handover '+c.cpFlowFmt(today+h));
      assert.ok(html.includes('class="cpFlowNode is-done" style="left:'+c.cpFlowPct(axis.x(today+offset))+'"'));
      assert.equal(html.split('class="cpFlowNode is-done" style="left:'+c.cpFlowPct(axis.x(today-39))+'"').length,2);
    }
    const plain = lane({...a,stage:null,arrivalPort:'',vesselName:''});
    assert.match(plain,/cpFlowStartDates/);
    assert.doesNotMatch(plain,/BLUE|İzmir|SKY/);
    for(const extra of [{kind:'production'},{kind:'shortage'},{synthetic:'warehouse'}]){
      assert.doesNotMatch(lane({...a,...extra,stage:null}),/cpFlowStartDates|BLUE|Depo &lt;/);
    }
  }
});

test('eksik veya aynı gün tarihlerinde çizgi uydurma adım üretmez ve gerçekleşen planı değiştirmez', () => {
  const c=loadClient('en'), today=c.dateOrdinal(iso(0));
  const seg={kind:'partial',partialNo:1,handover:iso(-4),loadingRequest:iso(-10)};
  const points=row=>c.cpFlowStartPoints(row,seg);
  const spec=c.cpFlowPlainSpec({},seg,today);
  c.cpFlowAddStart(spec,points({}),today);
  assert.deepEqual(Array.from(spec.segments,s=>[s.a,s.b]),[[today-10,today-4]]);
  assert.deepEqual(Array.from(spec.startDates,p=>p.name),['Loading Request','Handover']);
  const done={start:iso(-10),basis:'loadingRequest',entry:iso(-1),days:9,ruleDays:12,vsRule:3,ruleBasis:'loadingRequest'};
  const realized=c.cpFlowRealizedSpec(done);
  const before=JSON.stringify([realized.segments,realized.plan]);
  c.cpFlowAddStart(realized,points({'Buying Son Onay Tarihi':iso(-7)}),today);
  assert.equal(JSON.stringify([realized.segments,realized.plan]),before);
  assert.equal(realized.nodes.length,4);
  const same=c.cpFlowPlainSpec({},seg,today);
  c.cpFlowAddStart(same,points({'Buying Son Onay Tarihi':seg.handover}),today);
  assert.equal(same.nodes.length,2);
  assert.match(same.nodes.find(n=>n.d===today-4).title,/Shipment Approval Date .* · Handover/);
  assert.ok(same.segments.every(s=>s.b>s.a));
});

test('depodaki parsiyellerde aşama tarihleri model olmadan da görünür, plan ve fiili giriş korunur', () => {
  const ov = { ...require('../server/db').defaultOverrides(), transitRules: RULE };
  const map = parse.parseAntrepoRows([
    ias({ 'İthalat Dosya No': 'W1', 'Supplier Portal Statü': 'Depoda', 'Yükleme Talep Tarih': iso(-42),
      'HANDOVER Tarihi': iso(-40), 'Cut Off Tarihi': iso(-39), 'Fiili Yükleme Tarih': iso(-36), 'ETA Tarih': iso(-6),
      'Özet Beyan Onay Tarih': iso(-5), 'Ambar Onay Tarih': iso(-5), 'Transit Beyanname Tarih': iso(-4),
      'Antrepo Giriş Tarihi': iso(-3), 'Tahmini Antrepo Giriş Tarihi': iso(-1) }),
    ias({ 'İthalat Dosya No': 'W2', 'Supplier Portal Statü': 'Depoda', 'HANDOVER Tarihi': iso(-20),
      'Fiili Yükleme Tarih': iso(-18), 'Tahmini Antrepo Giriş Tarihi': iso(-2) }),
  ], ov);
  for (const [build, lang] of [[parse.buildCPRowsFromASAS, 'tr'], [parse.buildOrdersRowsFromASAS, 'en']]) {
    const row = JSON.parse(JSON.stringify(build([order()], map, ov)[0]));
    const c = loadClient(lang), today = c.dateOrdinal(iso(0)), fmt = n => c.cpFlowFmt(today + n);
    const [a, b] = partials(row);
    assert.ok(!a.stage && !b.stage);
    const lane = s => c.cpFlowLaneHtml(row, s, [a,b], c.cpFlowAxis(row,[a,b],today), today, null);
    const html = lane(a), flat = text(html), other = text(lane(b));
    const labels = lang === 'en'
      ? ['Cut-off', 'Actual Loading', 'ETA', 'Summary Declaration', 'Warehouse Approval', 'Transit Declaration', 'Antrepo Entry']
      : ['Cut Off', 'Fiili Yükleme', 'ETA', 'Özet Beyan', 'Ambar Onay', 'Transit Beyanname', 'Antrepo Giriş'];
    const dates = [-39,-36,-6,-5,-5,-4,-3].map((d,i) => labels[i] + ' ' + fmt(d));
    assert.ok(flat.includes(dates.join(' → ')), flat);
    assert.equal((html.match(/class="cpFlowNode is-done"/g)||[]).length, 8);
    assert.ok(flat.includes('plan ' + fmt(-12)));
    assert.ok(flat.includes(lang === 'en' ? '✓ 37 d · 9 d late' : '✓ 37 g · 9 g geç'));
    assert.ok(other.includes(labels[1] + ' ' + fmt(-18)));
    assert.ok(other.includes(lang === 'en' ? 'Warehouse date (IAS)' : 'Antrepo tarihi (IAS)'));
    assert.ok(!other.includes(labels[0]) && !other.includes(labels[6]));
    assert.doesNotMatch(html, /is-run|is-next|cpFlowWhyBtn/);
  }
});

test('Handover eksikse giriş ve ara aşamalar okunur, süre veya tahmin üretilmez', () => {
  const ov = { ...require('../server/db').defaultOverrides(), transitAnalysis:model(), transitRules:[{...RULE[0],basis:'actualLoading'}] };
  const map = parse.parseAntrepoRows([ias({
    'Supplier Portal Statü':'Retaile Aktarım Bekleniyor', 'Fiili Yükleme Tarih':iso(-23),
    'ETA Tarih':iso(-7), 'Tema Depo Giriş Tarih':iso(-1),
  })],ov);
  const row = JSON.parse(JSON.stringify(parse.buildCPRowsFromASAS([order()],map,ov)[0]));
  const [s] = partials(row), c = loadClient('en'), today = c.dateOrdinal(iso(0));
  assert.equal(s.basisDates.actualLoading,iso(-23));
  assert.equal(s.stage,undefined);
  const axis = c.cpFlowAxis(row,[s],today);
  assert.ok(axis.min < today-23);
  const flat = text(c.cpFlowLaneHtml(row,s,[s],axis,today,null));
  assert.ok(flat.includes('Actual Loading '+c.cpFlowFmt(today-23)+' → ETA '+c.cpFlowFmt(today-7)));
  assert.ok(flat.endsWith('Antrepo entry '+c.cpFlowFmt(today-1)),flat);
  assert.doesNotMatch(flat,/Handover|Stage forecast|✓/);
});
