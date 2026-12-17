'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const funnel = require('../server/lib/plm-season-funnel');

/* Sentetik fixture: kurgusal kodlar (9000xx), DEMO adlar. Gerçek model,
   kumaş, tedarikçi verisi ya da kişi adı yoktur. İş akışı durumu adları ve
   id'leri PLM lookup'ındaki gibi bilinçli olarak SIRASIZ id'lerle verilir. */
const STATUS = Object.freeze({
  design: { workflowStatusId: 13, workflowStatusName: '1- In Design Process' },
  sampling: { workflowStatusId: 12, workflowStatusName: '2- Sample Development' },
  measurement: { workflowStatusId: 11, workflowStatusName: '3- Measurement Table Ready' },
  handover: { workflowStatusId: 10, workflowStatusName: '4- Ready to Handover' },
  approved: { workflowStatusId: 14, workflowStatusName: '5-Approved / Create Product Card' },
});
let nextId = 1;
function row(status, extra = {}) {
  const n = nextId++;
  return {
    styleId: 800000 + n,
    plmCode: 900000 + n,
    styleName: `DEMO-${n}`,
    seasonId: 71,
    seasonName: 'DEMO SEASON',
    merchSubGroupId: 501,
    merchSubGroupName: 'Demo Subgroup A',
    buyerGroupId: 601,
    buyerGroupName: 'Demo Buyer Group',
    orderStatusName: 'Demo Stage 1',
    ...(status || {}),
    ...extra,
  };
}
test('stageOrderNumber reads the number from the name prefix only', () => {
  assert.equal(funnel.stageOrderNumber('1- In Design Process'), 1);
  assert.equal(funnel.stageOrderNumber('5-Approved / Create Product Card'), 5);
  assert.equal(funnel.stageOrderNumber('  3 - Measurement Table Ready'), 3);
  assert.equal(funnel.stageOrderNumber('12. Later Stage'), 12);
  assert.equal(funnel.stageOrderNumber('7) Other'), 7);
  assert.equal(funnel.stageOrderNumber('Cancelled'), null);
  assert.equal(funnel.stageOrderNumber('2024 Season'), null);
  assert.equal(funnel.stageOrderNumber(''), null);
  assert.equal(funnel.stageOrderNumber(null), null);
});

test('funnel orders stages by name prefix even though status ids are not sequential', () => {
  const rows = [row(STATUS.approved), row(STATUS.handover), row(STATUS.design), row(STATUS.measurement), row(STATUS.sampling), row(STATUS.design)];
  const result = funnel.buildFunnel(rows);
  assert.deepEqual(result.stages.map(stage => stage.id), ['13', '12', '11', '10', '14']);
  assert.deepEqual(result.stages.map(stage => stage.order), [1, 2, 3, 4, 5]);
  assert.equal(result.stages[0].count, 2);
  assert.equal(result.total, 6);
  // Girdi sırası sonucu değiştirmez.
  const reversed = funnel.buildFunnel([...rows].reverse());
  assert.deepEqual(reversed.stages.map(stage => stage.key), result.stages.map(stage => stage.key));
  assert.deepEqual(reversed.models.map(model => model.key), result.models.map(model => model.key));
});

test('unnumbered statuses follow numbered ones by name and missing status is the last Unknown group', () => {
  const rows = [
    row({ workflowStatusId: 30, workflowStatusName: 'Cancelled' }),
    row({ workflowStatusId: null, workflowStatusName: '' }),
    row(STATUS.handover),
    row({ workflowStatusId: 31, workflowStatusName: 'Archived' }),
    row({ workflowStatusId: null, workflowStatusName: '  ' }),
    row(STATUS.design),
  ];
  const { stages } = funnel.buildFunnel(rows);
  assert.deepEqual(stages.map(stage => stage.name), ['1- In Design Process', '4- Ready to Handover', 'Archived', 'Cancelled', '']);
  const unknown = stages[stages.length - 1];
  assert.equal(unknown.unknown, true);
  assert.equal(unknown.key, funnel.UNKNOWN_KEY);
  assert.equal(unknown.order, null);
  assert.equal(unknown.count, 2);
});

test('a status that arrives with a name but no id is grouped by name', () => {
  const rows = [row({ workflowStatusId: null, workflowStatusName: '2- Sample Development' }), row({ workflowStatusId: null, workflowStatusName: '2- sample development ' })];
  const { stages } = funnel.buildFunnel(rows);
  assert.equal(stages.length, 1);
  assert.equal(stages[0].count, 2);
  assert.equal(stages[0].order, 2);
});

test('subgroup breakdown counts per stage with a stable legend order and an Unknown segment last', () => {
  const rows = [
    row(STATUS.design, { merchSubGroupId: 502, merchSubGroupName: 'Demo Subgroup B' }),
    row(STATUS.design, { merchSubGroupId: 502, merchSubGroupName: 'Demo Subgroup B' }),
    row(STATUS.design, { merchSubGroupId: 501, merchSubGroupName: 'Demo Subgroup A' }),
    row(STATUS.handover, { merchSubGroupId: 501, merchSubGroupName: 'Demo Subgroup A' }),
    row(STATUS.handover, { merchSubGroupId: null, merchSubGroupName: '' }),
    row(STATUS.approved, { merchSubGroupId: 502, merchSubGroupName: 'Demo Subgroup B' }),
  ];
  const result = funnel.buildFunnel(rows, { breakdown: 'merchSubGroup' });
  assert.deepEqual(result.segments.map(segment => [segment.name, segment.count]), [['Demo Subgroup B', 3], ['Demo Subgroup A', 2], ['', 1]]);
  assert.equal(result.segments[2].unknown, true);
  const [design, handover, approved] = result.stages;
  assert.deepEqual(design.segments.map(segment => [segment.id, segment.count]), [['502', 2], ['501', 1]]);
  assert.deepEqual(handover.segments.map(segment => [segment.key, segment.count]), [['g:501', 1], [funnel.UNKNOWN_KEY, 1]]);
  assert.deepEqual(approved.segments.map(segment => segment.key), ['g:502']);
  for (const stage of result.stages) assert.equal(stage.segments.reduce((sum, segment) => sum + segment.count, 0), stage.count);
});

test('order stage breakdown groups by orderStatusName', () => {
  const rows = [
    row(STATUS.design, { orderStatusName: 'Demo Stage 2' }),
    row(STATUS.design, { orderStatusName: 'Demo Stage 1' }),
    row(STATUS.design, { orderStatusName: 'demo stage 1' }),
    row(STATUS.design, { orderStatusName: '' }),
  ];
  const result = funnel.buildFunnel(rows, { breakdown: 'orderStatus' });
  assert.equal(result.breakdown, 'orderStatus');
  assert.deepEqual(result.stages[0].segments.map(segment => segment.count), [2, 1, 1]);
  assert.equal(result.stages[0].segments[2].unknown, true);
  assert.throws(() => funnel.buildFunnel(rows, { breakdown: 'designer' }), error => error.code === 'PLM_FUNNEL_INVALID_BREAKDOWN' && error.statusCode === 400);
});

test('clicking a stage or segment returns its model list', () => {
  const a = row(STATUS.design, { merchSubGroupId: 501 });
  const b = row(STATUS.design, { merchSubGroupId: 502, merchSubGroupName: 'Demo Subgroup B' });
  const c = row(STATUS.approved, { merchSubGroupId: 501 });
  const result = funnel.buildFunnel([c, b, a]);
  const design = result.stages[0];
  assert.deepEqual(funnel.modelsFor(result, design.key).map(model => model.plmCode), [String(a.plmCode), String(b.plmCode)]);
  assert.deepEqual(funnel.modelsFor(result, design.key, 'g:502').map(model => model.plmCode), [String(b.plmCode)]);
  assert.deepEqual(funnel.modelsFor(result, design.key, 'g:999'), []);
  assert.deepEqual(funnel.modelsFor(result, 'w:999'), []);
});

test('duplicates, rows without identity and local filters are counted, never silently dropped', () => {
  const a = row(STATUS.design);
  const other = row(STATUS.design, { seasonId: 72, seasonName: 'DEMO SEASON 2' });
  const noSeason = row(STATUS.design, { seasonId: null, seasonName: '' });
  const rows = [a, { ...a }, { styleName: 'DEMO-NO-ID' }, other, noSeason];
  const all = funnel.buildFunnel(rows);
  assert.equal(all.total, 3);
  assert.equal(all.duplicates, 1);
  assert.equal(all.skipped, 1);
  assert.equal(all.excluded, 0);
  const filtered = funnel.buildFunnel(rows, { seasonIds: ['71'] });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.excluded, 2);
});

test('subgroup and buyer group filters apply to the BL rows locally and combine', () => {
  const rows = [
    row(STATUS.design, { merchSubGroupId: 501, buyerGroupId: 601 }),
    row(STATUS.design, { merchSubGroupId: 502, merchSubGroupName: 'Demo Subgroup B', buyerGroupId: 601 }),
    row(STATUS.handover, { merchSubGroupId: 501, buyerGroupId: 602, buyerGroupName: 'Demo Buyer Group 2' }),
    row(STATUS.handover, { merchSubGroupId: null, merchSubGroupName: '', buyerGroupId: 601 }),
  ];
  const bySubgroup = funnel.buildFunnel(rows, { merchSubGroupIds: ['501'] });
  assert.equal(bySubgroup.total, 2);
  assert.equal(bySubgroup.excluded, 2);
  const byBuyer = funnel.buildFunnel(rows, { buyerGroupIds: [601] });
  assert.equal(byBuyer.total, 3);
  const both = funnel.buildFunnel(rows, { merchSubGroupIds: [501, 502], buyerGroupIds: [601] });
  assert.deepEqual(both.models.map(model => model.merchSubGroupId), ['501', '502']);
  assert.equal(both.excluded, 2);
  // Geçersiz ya da boş filtre değeri filtre sayılmaz.
  assert.equal(funnel.buildFunnel(rows, { merchSubGroupIds: [] }).total, 4);
});

test('BL models whose PLM code returned no row are listed as not found', () => {
  const a = row(STATUS.design);
  const b = row(STATUS.approved);
  const result = funnel.buildFunnel([a, b], { plmCodes: [String(a.plmCode), '900999', String(b.plmCode), '0900998'], merchSubGroupIds: [999] });
  // Filtre dışında kalan model "bulunamadı" sayılmaz; yalnız PLM'den satırı gelmeyenler.
  assert.deepEqual(result.notFound, ['900998', '900999']);
  assert.equal(result.total, 0);
  assert.equal(result.excluded, 2);
  assert.deepEqual(funnel.buildFunnel([a]).notFound, []);
});

test('row normalization keeps only whitelisted fields, trims names and is idempotent', () => {
  const raw = row(STATUS.design, {
    styleName: '  DEMO   Trimmed  ',
    merchSubGroupName: ' Demo Subgroup A ',
    designerName: 'Person Name',
    createdBy: 'Person Name',
    buyer: 'Person Name',
    updatedUserName: 'Person Name',
    imageUrl: 'https://example.invalid/x.png',
  });
  const normalized = funnel.normalizeFunnelRow(raw);
  assert.deepEqual(Object.keys(normalized), funnel.ROW_FIELDS);
  assert.equal(normalized.styleName, 'DEMO Trimmed');
  assert.equal(normalized.merchSubGroupName, 'Demo Subgroup A');
  assert.equal(JSON.stringify(normalized).includes('Person Name'), false);
  assert.deepEqual(funnel.normalizeFunnelRow(normalized), normalized);
  assert.equal(funnel.normalizeFunnelRow({ styleName: 'x' }), null);
  assert.equal(funnel.normalizeFunnelRow({ plmCode: '000900123.0' }).key, 'p:900123');
  const built = funnel.buildFunnel([raw]);
  assert.equal(JSON.stringify(built).includes('Person Name'), false);
});

test('filter options come from the user rows; values without an id cannot be options', () => {
  const rows = [
    row(STATUS.design, { merchSubGroupId: 502, merchSubGroupName: 'Demo Subgroup B', buyerGroupId: 602, buyerGroupName: 'Demo Buyer Group 2' }),
    row(STATUS.design),
    row(STATUS.design),
    row(STATUS.design, { merchSubGroupId: null, merchSubGroupName: 'Demo Subgroup Without Id' }),
  ];
  const options = funnel.filterOptions([...rows, rows[0]]);
  assert.deepEqual(options.seasons, [{ id: '71', name: 'DEMO SEASON', count: 4 }]);
  assert.deepEqual(options.merchSubGroups.map(item => [item.id, item.count]), [['501', 2], ['502', 1]]);
  assert.deepEqual(options.buyerGroups.map(item => [item.id, item.count]), [['601', 3], ['602', 1]]);
  assert.deepEqual(options.withoutId, { seasons: 0, merchSubGroups: 1, buyerGroups: 0 });
});

test('scope requires BL PLM codes, caps their number and normalizes local filters', () => {
  const code = expected => error => error.code === expected && error.statusCode === 400 && Boolean(error.messageEn);
  assert.throws(() => funnel.validateFunnelScope({ plmCodes: [] }), code('PLM_FUNNEL_MODELS_REQUIRED'));
  assert.throws(() => funnel.validateFunnelScope({}), code('PLM_FUNNEL_MODELS_REQUIRED'));
  assert.throws(() => funnel.validateFunnelScope({ plmCodes: ['x1'] }), code('PLM_FUNNEL_INVALID_ID'));
  const many = Array.from({ length: funnel.MAX_BL_MODELS + 1 }, (_, i) => 900000 + i);
  assert.throws(() => funnel.validateFunnelScope({ plmCodes: many }), code('PLM_FUNNEL_TOO_MANY_MODELS'));
  assert.throws(() => funnel.validateFunnelScope({ plmCodes: [900001], buyerGroupIds: ['abc'] }), code('PLM_FUNNEL_INVALID_ID'));
  const tooMany = Array.from({ length: funnel.MAX_FILTER_IDS + 1 }, (_, i) => 1000 + i);
  assert.throws(() => funnel.validateFunnelScope({ plmCodes: [900001], merchSubGroupIds: tooMany }), code('PLM_FUNNEL_FILTER_TOO_LARGE'));
  const scope = funnel.validateFunnelScope({ plmCodes: [900002, '900001', '900002'], seasonIds: ['71', 71, '071'], buyerGroupIds: [602, '601'] });
  assert.deepEqual(scope, { plmCodes: ['900001', '900002'], seasonIds: ['71'], merchSubGroupIds: [], buyerGroupIds: ['601', '602'] });
});
