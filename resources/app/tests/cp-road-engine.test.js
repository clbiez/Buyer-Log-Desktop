'use strict';
/* CP Yol görünümü saf motoru: kilometre taşı doğrulaması, T&A hedefleri
   (tatile düşen hedef önceki iş gününe), PLM kanıtı, sistem tarihleri ve
   tatil/kapanış bantları. */
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/cp-road-engine');

test('catalog ids are stable composite subfields; editable set equals MANUAL_IDS', () => {
  // Yeni kimlik yalnız sona eklenir (ortak kayıtta alt alan kimliği).
  assert.deepEqual([...R.MANUAL_IDS], ['dummyPo', 'ld', 'fabric', 'trims', 'artwork', 'fit', 'pps', 'gs', 'production', 'inspection', 'closure', 'custom1', 'custom2', 'custom3', 'lost1', 'lost2', 'lost3', 'lost4', 'lost5']);
  assert.deepEqual(R.CATALOG.filter(item => item.editable).map(item => item.id).sort(), [...R.MANUAL_IDS].sort());
  for (const item of R.CATALOG) {
    assert.ok(item.label.tr && item.label.en, item.id + ' TR/EN label');
    assert.ok(item.short.tr && item.short.en, item.id + ' TR/EN short label');
  }
  // "In-Store" Buyer Log'da görünmez: tablodaki gibi Model Bütçe / MB (ürün sahibi 2026-12-19).
  assert.deepEqual(R.BY_ID.inStore.label, { tr: 'Model Bütçe', en: 'MB' });
  assert.deepEqual(R.BY_ID.inStore.short, { tr: 'MB', en: 'MB' });
  for (const item of R.CATALOG) assert.doesNotMatch(JSON.stringify([item.label, item.short]), /In[- ]?Store/i, item.id);
  // Sistem taşları elle düzenlenmez.
  for (const id of ['opd', 'exFactory', 'loading', 'handover', 'arrival', 'inStore', 'retail']) assert.equal(R.BY_ID[id].editable, false, id);
});

test('processes: everything up to Ex-Factory is Production, then Logistics and Sales (no Development)', () => {
  // Ürün sahibi kararı (2026-12-19): ayrı bir geliştirme süreci yok; sipariş başından Ex-F.'ye kadar Üretim.
  assert.deepEqual([...new Set(R.CATALOG.map(item => item.phase))].sort(), ['logistics', 'production', 'sales']);
  for (const id of ['dummyPo', 'opd', 'ld', 'artwork', 'fit', 'criticalSample', 'fabric', 'trims', 'soff', 'pps', 'gs', 'production', 'inspection', 'exFactory', 'closure', 'custom1', 'custom2', 'custom3'])
    assert.equal(R.BY_ID[id].phase, 'production', id);
  for (const id of ['loading', 'handover', 'arrival']) assert.equal(R.BY_ID[id].phase, 'logistics', id);
  for (const id of ['inStore', 'retail']) assert.equal(R.BY_ID[id].phase, 'sales', id);
});

test('validateEntry: dates, status per type, period and custom label rules', () => {
  assert.deepEqual(R.validateEntry('ld', { date: '2026-10-01', status: 'done', note: '  B shade  ' }), { ok: true, value: { date: '2026-10-01', status: 'done', note: 'B shade' }, errors: [] });
  // Boş kayıt silme demektir.
  assert.deepEqual(R.validateEntry('ld', { date: '', status: '', note: ' ' }), { ok: true, value: null, errors: [] });
  assert.deepEqual(R.validateEntry('ld', null), { ok: true, value: null, errors: [] });
  // Onay/red tarihsiz olamaz; yorum tarihsiz olabilir.
  assert.equal(R.validateEntry('fit', { status: 'done' }).errors[0].code, 'MILESTONE_DATE_REQUIRED');
  assert.equal(R.validateEntry('inspection', { status: 'failed' }).errors[0].code, 'MILESTONE_DATE_REQUIRED');
  assert.deepEqual(R.validateEntry('fit', { status: 'open', note: 'Bel 1 cm dar' }).value, { status: 'open', note: 'Bel 1 cm dar' });
  // Her süreçte ret geçerli, tanımsız durumlar geçersizdir.
  assert.equal(R.validateEntry('dummyPo', { date: '2026-09-01', status: 'failed' }).ok,true);
  assert.equal(R.validateEntry('dummyPo', { date: '2026-09-01', status: 'invalid' }).errors[0].code, 'MILESTONE_STATUS_INVALID');
  assert.equal(R.validateEntry('ld', { date: '2026-02-30' }).errors[0].code, 'MILESTONE_DATE_INVALID');
  // Sistem / PLM-yalnız taşlar elle yazılmaz.
  assert.equal(R.validateEntry('exFactory', { date: '2026-10-01' }).errors[0].code, 'MILESTONE_UNKNOWN');
  assert.equal(R.validateEntry('soff', { date: '2026-10-01' }).errors[0].code, 'MILESTONE_UNKNOWN');
  // Kapanış: başlangıç + bitiş, sıra, en çok 120 gün; hedef alanı yok.
  assert.equal(R.validateEntry('closure', { date: '2026-10-01' }).errors[0].code, 'MILESTONE_PERIOD_INCOMPLETE');
  assert.equal(R.validateEntry('closure', { date: '2026-10-05', until: '2026-10-01' }).errors[0].code, 'MILESTONE_PERIOD_ORDER');
  assert.equal(R.validateEntry('closure', { date: '2026-01-01', until: '2026-06-01' }).errors[0].code, 'MILESTONE_PERIOD_LONG');
  assert.deepEqual(R.validateEntry('closure', { date: '2026-10-01', until: '2026-10-04', target: '2026-09-01', note: 'Enerji kesintisi' }).value, { date: '2026-10-01', until: '2026-10-04', note: 'Enerji kesintisi' });
  // Diğer olay adı zorunlu; ad uzunluğu sınırlı.
  assert.equal(R.validateEntry('custom1', { date: '2026-10-01' }).errors[0].code, 'MILESTONE_LABEL_REQUIRED');
  assert.equal(R.validateEntry('custom1', { date: '2026-10-01', label: 'x'.repeat(80) }).value.label.length, R.LIMITS.label);
  // Hata TR ve EN taşır.
  for (const error of R.validateEntry('closure', { date: '2026-10-05', until: '2026-10-01' }).errors) assert.ok(error.tr && error.en);
});

test('normalizeEntries drops unknown keys and invalid records, keeps stamps', () => {
  const out = R.normalizeEntries({
    ld: { date: '2026-10-01', status: 'done', by: 'u1', byName: 'Ayşe', at: '2026-10-01T10:00:00.000Z' },
    fit: { status: 'done' }, // tarihsiz onay → düşer
    exFactory: { date: '2026-10-01' }, // sistem taşı → düşer
    hack: { date: '2026-10-01' },
  });
  assert.deepEqual(Object.keys(out), ['ld']);
  assert.equal(out.ld.byName, 'Ayşe');
  assert.deepEqual(R.normalizeEntries(['x']), {});
});

test('stampEntry stamps author/time and keeps a short history when status or date changes', () => {
  const first = R.stampEntry(null, { date: '2026-11-20', status: 'failed', note: 'AQL 2.5 fail' }, { id: 7, name: 'Mert' }, '2026-11-20T09:00:00.000Z');
  assert.deepEqual(first, { date: '2026-11-20', status: 'failed', note: 'AQL 2.5 fail', by: '7', byName: 'Mert', at: '2026-11-20T09:00:00.000Z' });
  const second = R.stampEntry(first, { date: '2026-11-24', status: 'done' }, { id: 8, name: 'Selin' }, '2026-11-24T09:00:00.000Z');
  assert.equal(second.status, 'done');
  assert.deepEqual(second.history, [{ status: 'failed', date: '2026-11-20', note: 'AQL 2.5 fail', byName: 'Mert', at: '2026-11-20T09:00:00.000Z' }]);
  // Yalnız not değişirse geçmiş büyümez.
  const third = R.stampEntry(second, { date: '2026-11-24', status: 'done', note: 'Re-inspection OK' }, { id: 8, name: 'Selin' }, '2026-11-25T09:00:00.000Z');
  assert.equal(third.history.length, 1);
  assert.equal(R.stampEntry(first, null, { id: 1 }, 'x'), null);
});

test('template: validation, normalization and null means example template', () => {
  assert.deepEqual(R.normalizeTemplate(null).items.ld, { anchor: 'exFactory', offset: -75 });
  assert.equal(R.validateTemplate({ items: { ld: { anchor: 'exFactory', offset: -75 } } }).ok, true);
  assert.equal(R.validateTemplate({ items: { ld: { anchor: 'retail', offset: -75 } } }).errors[0].code, 'TEMPLATE_ANCHOR_INVALID');
  assert.equal(R.validateTemplate({ items: { ld: { anchor: 'opd', offset: 1.5 } } }).errors[0].code, 'TEMPLATE_OFFSET_INVALID');
  assert.equal(R.validateTemplate({ items: { exFactory: { anchor: 'opd', offset: 1 } } }).errors[0].code, 'TEMPLATE_MILESTONE_UNKNOWN');
  assert.equal(R.validateTemplate('x').ok, false);
  // Kayıtlı şablonda olmayan taş hedefsizdir (örnek değerler geri gelmez).
  assert.deepEqual(R.normalizeTemplate({ items: { pps: { anchor: 'exFactory', offset: -21 } } }), { items: { pps: { anchor: 'exFactory', offset: -21 } }, shiftToWorkday: true, showPlm: true });
  // PLM numune durumları ekip kuralıyla kapatılabilir; varsayılan açık (önceki davranış).
  assert.equal(R.normalizeTemplate(null).showPlm, true);
  assert.equal(R.normalizeTemplate({ items: {}, showPlm: false }).showPlm, false);
  assert.equal(R.validateTemplate({ items: {}, showPlm: 'no' }).errors[0].code, 'TEMPLATE_OPTION_INVALID');
});

test('buildRoad: PLM sample statuses are hidden when the team template turns them off', () => {
  const input = {
    today: '2026-12-18', facts: { opd: '2026-09-10', exFactory: '2027-01-20' },
    entries: { artwork: { date: '2026-10-05', status: 'done' } },
    plm: { pps: { state: 'approved', date: '2026-12-01' }, criticalSample: { state: 'open' }, artwork: { state: 'rejected', date: '2026-10-01' } },
  };
  const on = Object.fromEntries(R.buildRoad({ ...input, template: { items: { pps: { anchor: 'exFactory', offset: -21 } } } }).milestones.map(m => [m.id, m]));
  assert.equal(on.pps.source, 'plm');
  assert.ok(on.criticalSample);
  const off = Object.fromEntries(R.buildRoad({ ...input, template: { items: { pps: { anchor: 'exFactory', offset: -21 } }, showPlm: false } }).milestones.map(m => [m.id, m]));
  assert.equal(off.criticalSample, undefined, 'yalnız PLM taşı gizlenir');
  assert.equal(off.pps.source, 'template', 'PLM kanıtı yerine şablon hedefi kalır');
  assert.equal(off.pps.status, 'pending');
  assert.equal(off.artwork.source, 'manual', 'elle girilen kayıt etkilenmez');
});

test('buildRoad: personal checklists become milestones with T&A targets', () => {
  const road = R.buildRoad({
    today: '2026-12-18', facts: { opd: '2026-09-10', exFactory: '2027-01-20' }, template: { items: {} },
    checklists: [
      { id: 'chk_fabric01', name: 'Kumaş geliş', state: 'done', done: 1, total: 1, doneAt: '2026-12-10T09:00:00.000Z', rule: { anchor: 'exFactory', offset: -45 } },
      { id: 'chk_portal01', name: 'Portal numune upload', state: 'progress', done: 1, total: 3, lastStep: 'Foto', nextStep: 'Upload', rule: { anchor: 'opd', offset: 30 } },
      { id: 'chk_later01', name: 'Etiket', state: 'open', done: 0, total: 1, rule: { anchor: 'exFactory', offset: -5 } },
      { id: 'chk_norule1', name: 'Kuralı yok', state: 'open', done: 0, total: 1, rule: null },
      { id: 'bad id', name: 'Geçersiz', state: 'done', doneAt: '2026-12-01', rule: null },
    ],
  });
  const byId = Object.fromEntries(road.milestones.map(m => [m.id, m]));
  // Tamamlanan checklist tamamlandığı günde; hedefine göre 4 g geç (hedef 2026-12-06).
  assert.equal(byId['chk:chk_fabric01'].date, '2026-12-10');
  assert.equal(byId['chk:chk_fabric01'].status, 'done');
  assert.equal(byId['chk:chk_fabric01'].delta, 4);
  assert.equal(byId['chk:chk_fabric01'].tone, 'late');
  assert.equal(byId['chk:chk_fabric01'].source, 'checklist');
  assert.equal(byId['chk:chk_fabric01'].label, 'Kumaş geliş');
  assert.equal(byId['chk:chk_fabric01'].editable, false);
  // Süren checklist: hedef 2026-10-10 geçti → gecikmiş; not ilerlemeyi söyler.
  assert.equal(byId['chk:chk_portal01'].overdue, true);
  assert.equal(byId['chk:chk_portal01'].note, '1/3 · Foto');
  assert.equal(byId['chk:chk_later01'].status, 'pending');
  assert.equal(byId['chk:chk_later01'].target.date, '2027-01-15');
  // Kuralsız açık checklist'in tarihi yok: yolda yer almaz. Geçersiz kimlik düşer.
  assert.equal(byId['chk:chk_norule1'], undefined);
  assert.equal(road.milestones.some(m => m.id.includes('bad')), false);
  assert.deepEqual(road.summary.overdue, ['chk:chk_portal01']);
  assert.equal(road.summary.next.id, 'chk:chk_later01');
});

test('targetFor: manual target wins; template target on a non-working day moves to the previous working day', () => {
  const template = R.normalizeTemplate({ items: { pps: { anchor: 'exFactory', offset: -21 }, dummyPo: { anchor: 'opd', offset: -10 } } });
  const facts = { exFactory: '2026-12-31', opd: '2026-09-10' };
  // 2026-12-10 Perşembe; 9–10 Aralık tatil → 8 Aralık.
  const off = iso => (iso === '2026-12-10' || iso === '2026-12-09' ? { level: 'holiday', label: 'Bayram' } : null);
  const target = R.targetFor('pps', facts, template, null, { isOff: off });
  assert.equal(target.date, '2026-12-08');
  assert.equal(target.shiftedFrom, '2026-12-10');
  assert.equal(target.shiftReason.label, 'Bayram');
  assert.equal(R.targetFor('dummyPo', facts, template, null, null).date, '2026-08-31');
  assert.deepEqual(R.targetFor('pps', facts, template, { target: '2026-12-01' }, { isOff: off }), { date: '2026-12-01', source: 'manual', shiftedFrom: '', shiftReason: null });
  // Çapa yoksa hedef yok; şablonda yoksa hedef yok.
  assert.equal(R.targetFor('pps', {}, template, null, null), null);
  assert.equal(R.targetFor('ld', facts, template, null, null), null);
  // Kaydırma kapalıysa hedef olduğu gibi kalır.
  assert.equal(R.targetFor('pps', facts, { ...template, shiftToWorkday: false }, null, { isOff: off }).date, '2026-12-10');
});

test('buildRoad: manual entries beat PLM evidence; overdue, late and failed tones; system dates', () => {
  const road = R.buildRoad({
    today: '2026-12-18',
    facts: { opd: '2026-09-10', exFactory: '2027-01-20', originalExFactory: '2027-01-10', retail: '2027-02-20', arrival: '2027-02-25' },
    template: { items: { ld: { anchor: 'exFactory', offset: -75 }, pps: { anchor: 'exFactory', offset: -21 }, fit: { anchor: 'exFactory', offset: -60 }, inspection: { anchor: 'exFactory', offset: -3 } } },
    entries: {
      ld: { date: '2026-11-15', status: 'done' }, // hedef 2026-11-06 → 9 g geç
      fit: { status: 'open', note: 'Kol boyu' }, // hedef 2026-11-21 geçti → gecikmiş
      dummyPo: { date: '2026-09-01' },
    },
    plm: { pps: { state: 'approved', date: '2026-12-01T08:00:00.000Z', requestCode: 'R-1', statusName: 'Approved' }, artwork: { state: 'rejected', date: '2026-10-01T08:00:00.000Z' } },
  });
  const byId = Object.fromEntries(road.milestones.map(m => [m.id, m]));
  assert.equal(byId.ld.status, 'done');
  assert.equal(byId.ld.delta, 9);
  assert.equal(byId.ld.tone, 'late');
  assert.equal(byId.fit.status, 'open');
  assert.equal(byId.fit.overdue, true);
  assert.equal(byId.fit.tone, 'late');
  assert.equal(byId.pps.source, 'plm');
  assert.equal(byId.pps.date, '2026-12-01');
  assert.equal(byId.pps.tone, 'ok'); // hedef 2026-12-30, 1 Aralık'ta onaylı
  assert.equal(byId.artwork.status, 'failed');
  assert.equal(byId.inspection.status, 'pending'); // hedef 2027-01-17 henüz gelmedi
  assert.equal(byId.inspection.delta, -30);
  // Sistem: Ex-F. orijinale göre +10 g revize (görünümde "Original Ex-Factory"); antrepo retail'den 5 g sonra.
  assert.deepEqual(byId.exFactory.target, { date: '2027-01-10', source: 'original' });
  assert.equal(byId.exFactory.delta, 10);
  assert.equal(byId.arrival.delta, 5);
  assert.equal(byId.arrival.tone, 'late');
  assert.equal(byId.opd.status, 'done');
  // PLM-yalnız taş kanıt yoksa yolda yok; hiç verisi olmayan taş yolda yok.
  assert.equal(byId.soff, undefined);
  assert.equal(byId.gs, undefined);
  assert.deepEqual(road.summary.overdue, ['fit']);
  assert.deepEqual(road.summary.failed, ['artwork']);
  assert.deepEqual(road.summary.late, ['ld']);
  assert.equal(road.summary.next.id, 'inspection');
  assert.equal(road.summary.exShift, 10);
  assert.equal(road.summary.retailGap, 5);
  assert.equal(road.span.min, '2026-09-01');
  assert.equal(road.span.max, '2027-02-25');
});

test('buildRoad: manual record overrides PLM; inspection fail then pass keeps the fail in history', () => {
  const failed = R.stampEntry(null, { date: '2026-12-10', status: 'failed', note: 'Ölçü' }, { id: 1, name: 'A' }, '2026-12-10T08:00:00.000Z');
  const passed = R.stampEntry(failed, { date: '2026-12-14', status: 'done' }, { id: 1, name: 'A' }, '2026-12-14T08:00:00.000Z');
  const road = R.buildRoad({
    today: '2026-12-18', facts: { exFactory: '2026-12-20' }, template: { items: {} },
    entries: { pps: { date: '2026-11-01', status: 'failed', note: 'Yıkama' }, inspection: passed },
    plm: { pps: { state: 'approved', date: '2026-12-01' } },
  });
  const byId = Object.fromEntries(road.milestones.map(m => [m.id, m]));
  assert.equal(byId.pps.source, 'manual');
  assert.equal(byId.pps.status, 'failed');
  assert.equal(byId.inspection.status, 'done');
  assert.equal(byId.inspection.history[0].status, 'failed');
});

/* Alarm yorgunluğu kuralı: Ex-F. gerçekleşmiş (üretim bitmiş) siparişte kaydı olmayan
   önceki taşlar "gecikmiş" sayılmaz, "kayıt yok" olur. Elle açık bırakılan (yorum/bekliyor)
   taş ise gecikmiş kalır: ekip onu bilerek izliyor. */
test('buildRoad: untracked milestones before a completed system step are unrecorded, not overdue', () => {
  const template = { items: { ld: { anchor: 'exFactory', offset: -75 }, pps: { anchor: 'exFactory', offset: -21 }, inspection: { anchor: 'exFactory', offset: -3 } }, shiftToWorkday: false };
  const shipped = R.buildRoad({ stage: 'IN_TRANSIT', today: '2026-12-18', facts: { exFactory: '2026-11-30', retail: '2027-01-20' }, template, entries: { pps: { status: 'open', note: 'yorum bekliyor' } } });
  const by = id => shipped.milestones.find(m => m.id === id);
  assert.equal(by('ld').status, 'unrecorded');
  assert.equal(by('ld').overdue, undefined);
  assert.equal(by('ld').tone, 'muted');
  assert.equal(by('inspection').status, 'unrecorded');
  assert.equal(by('pps').overdue, true, 'elle izlenen açık taş gecikmiş kalır');
  assert.deepEqual(shipped.summary.overdue, ['pps']);
  // Ex-F. henüz gelmediyse hedefi geçmiş kayıtsız taş gecikmiştir.
  const open = R.buildRoad({ today: '2026-12-18', facts: { exFactory: '2027-01-10' }, template });
  assert.equal(open.milestones.find(m => m.id === 'ld').status, 'overdue');
  assert.deepEqual(open.summary.overdue, ['ld']);
});

/* Saha 2026-12-19: STATUS "In Production" iken Ex-F. tarihi (18.12) geçtiği için Yol "Ex-Factory ·
   Happened" gösteriyordu. Sistem tarihleri plan da olabilir; gerçekleşip gerçekleşmediğini satırın
   operasyon aşaması (tablodaki STATUS → BLBusinessRules.operationalStageOf) söyler. Belirsiz aşama gerçekleşme kanıtı değildir. */
test('buildRoad: system dates follow the order stage — Ex-F. is not happened while in production', () => {
  const template = { items: { ld: { anchor: 'exFactory', offset: -75 }, inspection: { anchor: 'exFactory', offset: -3 } }, shiftToWorkday: false };
  const facts = { exFactory: '2026-12-18', originalExFactory: '2026-12-05', handover: '2026-12-17', arrival: '2026-12-10', retail: '2027-03-01' };
  const road = stage => R.buildRoad({ today: '2026-12-19', facts, template, stage });
  const by = (r, id) => r.milestones.find(m => m.id === id);

  const production = road('PRODUCTION');
  for (const id of ['exFactory', 'handover', 'arrival']) {
    assert.equal(by(production, id).status, 'overdue', id + ' üretimdeyken gerçekleşmedi, tarihi geçti');
    assert.equal(by(production, id).overdue, true, id);
    assert.equal(by(production, id).tone, 'late', id);
  }
  assert.equal(by(production, 'exFactory').overdueDays, 1);
  assert.equal(by(production, 'exFactory').date, '2026-12-18', 'taş planlanan tarihinde kalır');
  assert.equal(by(production, 'exFactory').target.source, 'original', 'orijinal Ex-F. bilgi olarak kalır');
  assert.equal(by(production, 'exFactory').delta, 13);
  assert.equal(production.summary.exShift, 13);
  // Ex-F. gerçekleşmediği için kayıtsız taşlar "kayıt yok" değil gecikmiştir.
  assert.equal(by(production, 'ld').status, 'overdue');
  assert.deepEqual(production.summary.overdue, ['ld', 'inspection', 'exFactory', 'handover', 'arrival']);
  // Tarihi gelmemiş sistem taşı planlıdır; aynı gün geç sayılmaz.
  const future = R.buildRoad({ today: '2026-12-18', facts: { exFactory: '2026-12-18', arrival: '2027-01-10' }, template: { items: {} }, stage: 'PRODUCTION' });
  assert.equal(by(future, 'exFactory').status, 'planned');
  assert.equal(by(future, 'exFactory').overdue, undefined);
  assert.equal(by(future, 'arrival').status, 'planned');

  // Yolda: Ex-F. ve handover gerçekleşti; antrepo tarihi geçmiş ama varış yok → gecikmiş.
  const transit = road('IN_TRANSIT');
  assert.equal(by(transit, 'exFactory').status, 'done');
  assert.equal(by(transit, 'handover').status, 'done');
  assert.equal(by(transit, 'arrival').status, 'overdue');
  assert.equal(by(transit, 'ld').status, 'unrecorded');
  // Depoda: hepsi gerçekleşti (aşama tarihten önce gelir).
  const warehouse = R.buildRoad({ today: '2026-12-19', facts: { exFactory: '2026-12-01', arrival: '2026-12-25' }, template: { items: {} }, stage: 'IN_WAREHOUSE' });
  assert.equal(by(warehouse, 'arrival').status, 'done');
  // Yükleme onayı verildi: Ex-F. onay statüsüyle doğrulanır; handover/antrepo henüz yok.
  const approved = road('LOADING_APPROVAL');
  assert.equal(by(approved, 'exFactory').status, 'done');
  assert.equal(by(approved, 'handover').status, 'overdue');
  // Belirsiz statüden kesin gerçekleşme ya da gecikme çıkarılmaz.
  for (const stage of ['LOADING', 'UNKNOWN', '', undefined]) {
    const r = road(stage);
    assert.equal(by(r, 'exFactory').status, 'unconfirmed', String(stage));
    assert.equal(by(r, 'exFactory').overdue, undefined, String(stage));
  }
  assert.equal(by(road('LOADING'), 'arrival').status, 'overdue', 'yükleme operasyonundaki sipariş antrepoya varmadı');
  assert.equal(by(road('CUSTOMS'), 'arrival').status, 'overdue', 'gümrükteki sipariş henüz antrepoya varmadı');
  assert.equal(by(road('SHORTAGE'), 'exFactory').status, 'done');
  // Sistem dışı taşlar ve sistem tarihi olmayan taşlar aşamadan etkilenmez.
  assert.equal(by(road('PRODUCTION'), 'retail').status, 'planned');
  assert.equal(by(road('PRODUCTION'), 'opd'), undefined);
});

test('past Retail target with a later warehouse plan stays overdue, including while awaiting transfer', () => {
  const facts = { retail: '2026-12-14', arrival: '2027-01-06', inStore: '2026-12-28' };
  const input = { today: '2026-12-20', facts, template: { items: {} } };
  for (const stage of ['PRODUCTION', 'LOADING_APPROVAL', 'LOADING', 'IN_TRANSIT', 'CUSTOMS']) {
    const road = R.buildRoad({ ...input, stage });
    const by = id => road.milestones.find(m => m.id === id);
    assert.equal(by('retail').status, 'overdue', stage);
    assert.equal(by('retail').overdueDays, 6);
    assert.equal(by('retail').date, facts.retail);
    assert.equal(by('arrival').status, 'planned');
    assert.equal(by('arrival').delta, 23);
    assert.equal(by('inStore').status, 'planned');
    assert.deepEqual(road.summary.overdue, ['retail']);
  }
  const waiting = R.buildRoad({ ...input, stage: 'AWAITING_RETAIL_TRANSFER', facts: { ...facts, arrival: '2026-12-09' } });
  assert.equal(waiting.milestones.find(m => m.id === 'arrival').status, 'done');
  assert.deepEqual(waiting.summary.overdue, ['retail']);
});

test('Retail and MB are targets, never proof of a sale or transfer, even after warehouse entry', () => {
  const date = '2026-12-14';
  for (const stage of ['IN_WAREHOUSE', 'UNKNOWN', '', 'SHORTAGE', 'NEW_STATUS', 'IN_TRANSIT']) {
    for (const today of ['', '2026-12-13', date, '2026-12-15']) {
      const road = R.buildRoad({ today, stage, facts: { retail: date, inStore: date }, template: { items: {} } });
      const expected = today <= date ? 'planned' : stage === 'IN_TRANSIT' ? 'overdue' : 'unconfirmed';
      assert.deepEqual(road.milestones.map(m => m.status), [expected, expected], stage + ' ' + today);
      assert.deepEqual(road.summary.unconfirmed, expected === 'unconfirmed' ? ['inStore', 'retail'] : []);
    }
  }
});

test('unconfirmed plans cannot hide missed T&A steps or be mistaken for dated confirmations', () => {
  const date = '2026-12-14', today = '2026-12-20';
  const template = { items: { inspection: { anchor: 'exFactory', offset: -3 } }, shiftToWorkday: false };
  const facts = { opd: date, exFactory: date, handover: date, arrival: date, retail: date, inStore: date };
  const road = R.buildRoad({ facts, template, today });
  assert.deepEqual(road.milestones.filter(m => m.status === 'done').map(m => m.id), ['opd']);
  assert.deepEqual(road.summary.overdue, ['inspection']);
  assert.deepEqual(road.summary.unconfirmed, ['exFactory', 'handover', 'arrival', 'inStore', 'retail']);
  const balance = R.buildRoad({ stage: 'PRODUCTION', facts: { ...facts, loading: date }, template, today });
  assert.ok(balance.summary.overdue.includes('inspection'), 'eski parsiyel onayı üretim bakiyesini kapatmaz');
  const approved = R.buildRoad({ stage: 'LOADING_APPROVAL', facts: { loading: today, opd: date }, template, today });
  assert.deepEqual(approved.milestones.map(m => m.status), ['done', 'done']);
  const future = R.buildRoad({ stage: 'LOADING_APPROVAL', facts: { loading: today, opd: today, exFactory: today }, template: { items: {} }, today: date });
  assert.deepEqual(future.milestones.map(m => m.status), ['planned', 'planned', 'planned']);
});

test('the actual warehouse entry supersedes an estimate only for an arrived shipment', () => {
  const facts = { arrival: '2027-01-06', entry: '2026-12-09', retail: '2026-12-14' };
  const road = (stage, overrides) => R.buildRoad({ today: '2026-12-20', stage, facts: { ...facts, ...overrides }, template: { items: {} } });
  const arrival = r => r.milestones.find(m => m.id === 'arrival');
  const waiting = road('AWAITING_RETAIL_TRANSFER');
  assert.equal(arrival(waiting).date, facts.entry);
  assert.equal(waiting.summary.retailGap, -5);
  assert.deepEqual(waiting.summary.overdue, ['retail']);
  assert.equal(arrival(road('IN_WAREHOUSE', { arrival: '' })).date, facts.entry);
  assert.equal(arrival(road('IN_WAREHOUSE', { entry: '2027-03-01' })).statusOnly, true);
  assert.equal(arrival(road('IN_TRANSIT')).date, facts.arrival);
  assert.equal(arrival(road('IN_TRANSIT')).status, 'planned');
});

test('an explicit approval without a recorded date is not simultaneously overdue', () => {
  const road = R.buildRoad({ today: '2026-12-20', facts: { exFactory: '2026-12-14' }, template: { items: { pps: { anchor: 'exFactory', offset: -5 } } },
    plm: { pps: { state: 'approved' } } });
  assert.equal(road.milestones.find(m => m.id === 'pps').status, 'done');
  assert.deepEqual(road.summary.overdue, []);
  assert.deepEqual(road.summary.late, []);
});

test('closure periods and Dummy PO after OPD warning', () => {
  const road = R.buildRoad({ today: '2026-12-18', facts: { opd: '2026-09-10' }, template: { items: {} },
    entries: { closure: { date: '2026-12-20', until: '2026-12-27', note: 'Kış tatili' }, dummyPo: { date: '2026-09-15' } } });
  assert.deepEqual(road.periods.map(p => [p.from, p.to, p.note]), [['2026-12-20', '2026-12-27', 'Kış tatili']]);
  assert.equal(road.summary.warnings[0].code, 'DUMMY_PO_AFTER_OPD');
  assert.equal(road.span.max, '2026-12-27');
});

test('offBands merges consecutive holiday/closure days and ignores weekly rest', () => {
  const info = iso => ({ '2027-03-20': { level: 'holiday', label: 'Ramazan Bayramı' }, '2027-03-21': { level: 'holiday', label: 'Ramazan Bayramı' }, '2027-03-22': { level: 'weekly' },
    '2027-03-23': { level: 'closure', label: 'Fabrika' }, '2027-03-24': { level: 'closure', label: 'Fabrika' } })[iso] || null;
  assert.deepEqual(R.offBands('2027-03-18', '2027-03-26', info), [
    { from: '2027-03-20', to: '2027-03-21', level: 'holiday', labels: ['Ramazan Bayramı'] },
    { from: '2027-03-23', to: '2027-03-24', level: 'closure', labels: ['Fabrika'] },
  ]);
  assert.deepEqual(R.offBands('2027-03-26', '2027-03-18', info), []);
});

test('isoDate is timezone-free and rejects impossible dates', () => {
  assert.equal(R.isoDate('2026-02-29'), '');
  assert.equal(R.isoDate('2028-02-29T00:00:00.000Z'), '2028-02-29');
  assert.equal(R.isoDate(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(R.diffDays('2026-03-01', '2026-02-27'), 2);
  assert.equal(R.addDays('2026-12-31', 1), '2027-01-01');
});

test('lost time: red date ranges, original five identifiers preserved, optionally tied to a process', () => {
  assert.deepEqual([...R.LOST_IDS], ['lost1', 'lost2', 'lost3', 'lost4', 'lost5']);
  for (const id of R.LOST_IDS) {
    const item = R.BY_ID[id];
    assert.equal(item.type, 'period'); assert.equal(item.lost, true); assert.equal(item.editable, true);
    assert.deepEqual(item.label, { tr: 'Kayıp zaman', en: 'Lost time' });
  }
  assert.deepEqual(R.validateEntry('lost1', { date: '2026-11-02', until: '2026-11-14', process: 'pps', note: 'Numune geç geldi', status: '' }).value,
    { date: '2026-11-02', until: '2026-11-14', note: 'Numune geç geldi', process: 'pps' });
  // Sistem taşı da süreç olabilir; dönem ve bilinmeyen kimlik olamaz.
  assert.equal(R.validateEntry('lost2', { date: '2026-11-02', until: '2026-11-03', process: 'exFactory' }).ok, true);
  for (const process of ['closure', 'lost1', 'nope']) assert.equal(R.validateEntry('lost2', { date: '2026-11-02', until: '2026-11-03', process }).errors[0].code, 'MILESTONE_PROCESS_INVALID', process);
  // Süreç yalnız kayıp zamanda tutulur.
  assert.equal(R.validateEntry('pps', { date: '2026-11-02', process: 'fit' }).value.process, undefined);
  const code = raw => R.validateEntry('lost1', raw).errors.map(e => e.code);
  assert.deepEqual(code({ date: '2026-11-02' }), ['MILESTONE_PERIOD_INCOMPLETE']);
  assert.deepEqual(code({ process: 'pps', note: 'x' }), ['MILESTONE_PERIOD_INCOMPLETE']);
  assert.deepEqual(code({ date: '2026-11-05', until: '2026-11-01' }), ['MILESTONE_PERIOD_ORDER']);
  assert.deepEqual(code({ date: '2026-01-01', until: '2027-01-02' }), ['MILESTONE_PERIOD_LONG']);
  assert.equal(R.validateEntry('lost1', { date: '2026-01-01', until: '2026-12-31' }).ok, true, '365 gün sınırında');
  for (const error of R.validateEntry('lost1', { date: '2026-11-02' }).errors) assert.match(error.tr + error.en, /Kayıp zaman.*lost time/);
  assert.equal(R.validateEntry('lost1', {}).value, null, 'boş kayıt silinir');
  // Kapanışın kuralları değişmedi.
  assert.equal(R.validateEntry('closure', { date: '2026-01-01', until: '2026-06-01' }).errors[0].code, 'MILESTONE_PERIOD_LONG');
});

test('lost time on the road: kind, process and days per range; the summary counts overlapping days once', () => {
  const road = R.buildRoad({
    today: '2026-12-19', facts: { exFactory: '2027-01-20' },
    entries: {
      closure: { date: '2026-11-20', until: '2026-11-22' },
      lost1: { date: '2026-11-02', until: '2026-11-11', process: 'pps', note: 'PPS geç' },
      lost2: { date: '2026-11-08', until: '2026-11-15' },
      lost3: { date: '2026-12-01', until: '2026-12-01', process: 'exFactory' },
    },
  });
  const byId = Object.fromEntries(road.periods.map(p => [p.id, p]));
  assert.deepEqual({ ...byId.lost1, at: undefined, byName: undefined }, { id: 'lost1', kind: 'lost', from: '2026-11-02', to: '2026-11-11', days: 10, process: 'pps', note: 'PPS geç', byName: undefined, at: undefined, source: 'manual' });
  assert.equal(byId.lost3.days, 1);
  assert.equal(byId.closure.kind, 'closure');
  // 02–15 Kasım (14 gün, çakışma bir kez) + 1 Aralık; kapanış sayılmaz.
  assert.equal(road.summary.lostDays, 15);
  assert.equal(R.buildRoad({ today: '2026-12-19', facts: {}, entries: {} }).summary.lostDays, 0);
  // Kayıp zaman yolun zaman aralığına girer.
  assert.equal(road.span.min, '2026-11-02');
});

test('road ruler counts elapsed days in either direction; overlapping days off count once', () => {
  const from = '2026-12-30', to = '2027-01-04';
  const off = day => ['2026-12-30', '2027-01-01', '2027-01-03'].includes(day);
  const periods = [
    { kind: 'closure', from: '2026-12-31', to: '2027-01-01' },
    { kind: 'lost', from: '2027-01-02', to: '2027-01-04' },
  ];
  for (const [a, b] of [[from,to],[to,from]]) {
    assert.deepEqual(R.measureDays(a,b,off,periods), {from,to,total:5,off:3,working:2});
    assert.deepEqual(R.measureDays(a,b,off,periods,true), {from,to,total:6,off:4,working:2});
  }
  assert.equal(R.measureDays(from,from,off).total,0);
  assert.equal(R.measureDays(from,from,off,[],true).off,1);
  assert.equal(R.measureDays('2028-02-28','2028-03-01',()=>false).working,2);
  assert.equal(R.measureDays('2026-02-29',to,off),null);
});

test('original Ex-Factory extends the axis even without a current date and never completes a step', () => {
  const road = R.buildRoad({today:'2026-12-20',facts:{originalExFactory:'2026-08-02'},template:{items:{}}});
  assert.equal(road.span.min,'2026-08-02');
  assert.equal(road.milestones.length,0);
  assert.deepEqual(road.summary.overdue,[]);
});

test('an optional process start is kept independently from the actual end and target', () => {
  for (const id of R.MANUAL_IDS.filter(id=>R.BY_ID[id].type!=='period')) {
    const start={start:'2026-12-03',...(R.BY_ID[id].custom?{label:'Test'}:{})};
    assert.deepEqual(R.normalizeEntries({[id]: start})[id], start);
    assert.equal(R.validateEntry(id,{...start,start:'2026-02-29'}).ok,false);
    assert.equal(R.validateEntry(id,{...start,date:'2026-12-02'}).ok,false);
    assert.equal(R.validateEntry(id,{...start,status:'done'}).ok,false);
  }
  assert.equal(R.validateEntry('custom1',{start:'2026-12-03'}).ok,false);
  assert.deepEqual(R.validateEntry('pps',{date:'2026-12-04'}).value,{date:'2026-12-04'});
  assert.equal(R.validateEntry('pps',{start:'2026-12-03',date:'2026-12-03'}).ok,true);
});

test('parallel processes have independent elapsed, forecast and actual times; no inferred OPD start', () => {
  const today='2026-12-10',start='2026-12-03';
  const build=(pps,day=today)=>R.buildRoad({today:day,facts:{opd:'2026-12-06',exFactory:'2026-12-21'},
    template:{items:{pps:{anchor:'exFactory',offset:-6}},shiftToWorkday:false},entries:{pps,ld:{start:'2026-12-08'}}});
  const road=build({start}),at=(r,id='pps')=>r.milestones.find(m=>m.id===id);
  assert.equal(road.span.min,start);
  assert.equal(at(road).status,'open');
  assert.deepEqual(at(road).interval,{from:start,to:'2026-12-15',elapsed:7,remaining:5,closed:false});
  assert.deepEqual(at(road,'ld').interval,{from:'2026-12-08',to:today,elapsed:2,remaining:0,closed:false});
  assert.equal(road.summary.lostDays,0);
  assert.equal(at(build({date:today})).interval,undefined);
  const late=at(build({start,target:'2026-12-05'}));
  assert.equal(late.overdue,true);
  assert.deepEqual(late.interval,{from:start,to:today,elapsed:7,remaining:0,closed:false});
  assert.equal(at(build({start},'2026-12-16')).interval.elapsed,13);
  assert.equal(at(build({start},'2026-12-16')).status,'open');
  const closed=at(build({start,date:'2026-12-07'}));
  assert.deepEqual(closed.interval,{from:start,to:'2026-12-07',elapsed:4,remaining:0,closed:true});
  assert.equal(closed.status,'done');
  assert.equal(at(build({start,date:start,status:'failed'})).interval.elapsed,0);
  assert.equal(at(build({start:'2026-12-13'})).interval.elapsed,0);
});

test('numbered road steps keep independent identities without copying PLM or original dates', () => {
  const entries = {pps:{start:'2026-12-01',date:'2026-12-02',status:'failed',note:'Ink'}};
  assert.equal(R.additions(entries).nextId('pps'),'pps_2');
  entries.pps_2 = {start:'2026-12-03'};
  assert.equal(R.additions(entries).nextId('pps'),'pps_3');
  assert.equal(R.entryLabel('pps_2',entries.pps_2,'en'),'2. PPS');
  assert.equal(R.entryLabel('pps_2',entries.pps_2,'tr'),'2. PPS');
  const build = () => R.buildRoad({today:'2026-12-05',entries,plm:{pps:{state:'approved',date:'2026-12-01'}},template:{items:{}}});
  const road = build();
  assert.deepEqual(road.summary.failed,['pps']);
  assert.deepEqual(road.milestones.map(m=>[m.id,m.date,m.note]),[['pps','2026-12-02','Ink'],['pps_2','','']]);
  delete entries.pps;
  assert.equal(R.additions(entries).nextId('pps'),'pps_3');
  assert.equal(build().milestones.find(m=>m.id==='pps_2').status,'open');
  for(const id of ['opd_2','soff_2','pps_1','pps_02','pps_2_2','custom0','__proto__','constructor','toString','lost1_2','pps_2"']){
    assert.equal(R.validateEntry(id,{start:'2026-12-01'}).ok,false,id);
  }
});

test('custom labels beyond three can repeat, be rejected and link to lost time',()=>{
  const start='2026-12-01',date='2026-12-04',label='AOP CAD';
  const entries={custom1:{start,label:'A'},custom2:{start,label:'B'},custom3:{start,label:'C'}};
  assert.equal(R.additions(entries).nextCustomId(label),'custom4');
  entries.custom4={start,label};
  assert.equal(R.additions(entries).nextCustomId('  aop   cad '),'custom4_2');
  entries.custom4_2={start,date,label,status:'failed'};
  entries.lost6={date:start,until:date,process:'custom4_2'};
  const road=R.buildRoad({entries,today:date,template:{items:{}}});
  assert.equal(R.entryLabel('custom4_2',entries.custom4_2,'tr'),'2. AOP CAD');
  assert.deepEqual(road.summary.failed,['custom4_2']);
  assert.equal(road.periods[0].process,'custom4_2');
  assert.equal(R.statusLabel('custom4_2','failed','en'),'Rejected');
  assert.equal(R.statusLabel('inspection','failed','tr'),'Reddedildi');
  assert.equal(R.validateEntry('custom4',{start,label,status:'failed'}).ok,false);
});

test('numbering respects PLM evidence, deleted links and every factory closure',()=>{
  const choices=R.additions({lost1:{process:'fabric_2'}},[{id:'pps',source:'plm'},{id:'ld',source:'template'}]);
  assert.equal(choices.nextId('pps'),'pps_2');
  assert.equal(choices.nextId('ld'),'ld');
  assert.equal(choices.nextId('fabric'),'fabric_3');
  const periods=R.buildRoad({entries:{
    closure:{date:'2026-11-01',until:'2026-11-02'},
    closure_2:{date:'2026-11-04',until:'2026-11-05'}
  }}).periods;
  assert.equal(R.measureDays('2026-11-01','2026-11-05',()=>false,periods,true).off,4);
});
