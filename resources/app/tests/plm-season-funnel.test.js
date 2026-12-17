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
function pageOf(start, count) {
  return Array.from({ length: count }, (_, i) => ({ styleId: 700000 + start + i, plmCode: 910000 + start + i, styleName: `DEMO-P${start + i}`, workflowStatusId: 13, workflowStatusName: '1- In Design Process' }));
}
function pager(pages, counters = {}) {
  counters.calls = 0; counters.active = 0; counters.peak = 0; counters.requested = [];
  return async ({ pageNumber, pageSize }) => {
    counters.calls += 1; counters.active += 1; counters.peak = Math.max(counters.peak, counters.active);
    counters.requested.push({ pageNumber, pageSize });
    await new Promise(resolve => setImmediate(resolve));
    counters.active -= 1;
    const page = typeof pages === 'function' ? pages(pageNumber, pageSize) : pages[pageNumber - 1];
    if (page instanceof Error) throw page;
    return page == null ? [] : page;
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

test('duplicates, rows without identity and season filtering are counted, never silently dropped', () => {
  const a = row(STATUS.design);
  const other = row(STATUS.design, { seasonId: 72, seasonName: 'DEMO SEASON 2' });
  const noSeason = row(STATUS.design, { seasonId: null, seasonName: '' });
  const rows = [a, { ...a }, { styleName: 'DEMO-NO-ID' }, other, noSeason];
  const all = funnel.buildFunnel(rows);
  assert.equal(all.total, 3);
  assert.equal(all.duplicates, 1);
  assert.equal(all.skipped, 1);
  const filtered = funnel.buildFunnel(rows, { seasonIds: ['71'] });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.excluded, 2);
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

test('whole-season scope requires a season and a subgroup or buyer group filter', () => {
  const required = code => error => error.code === code && error.statusCode === 400 && Boolean(error.messageEn);
  assert.throws(() => funnel.validateFunnelScope({ mode: 'season', seasonIds: [71] }), required('PLM_FUNNEL_FILTER_REQUIRED'));
  assert.throws(() => funnel.validateFunnelScope({ mode: 'season', merchSubGroupIds: [501] }), required('PLM_FUNNEL_SEASON_REQUIRED'));
  assert.throws(() => funnel.validateFunnelScope({ mode: 'season', seasonIds: [71], workflowStatusIds: [13] }), required('PLM_FUNNEL_FILTER_REQUIRED'));
  assert.throws(() => funnel.validateFunnelScope({ mode: 'all' }), required('PLM_FUNNEL_INVALID_MODE'));
  assert.throws(() => funnel.validateFunnelScope({ mode: 'season', seasonIds: [71], buyerGroupIds: ['abc'] }), required('PLM_FUNNEL_INVALID_ID'));
  const tooMany = Array.from({ length: funnel.MAX_FILTER_IDS + 1 }, (_, i) => 1000 + i);
  assert.throws(() => funnel.validateFunnelScope({ mode: 'season', seasonIds: [71], merchSubGroupIds: tooMany }), required('PLM_FUNNEL_FILTER_TOO_LARGE'));
  const byBuyer = funnel.validateFunnelScope({ mode: 'season', seasonIds: ['71', 71, '071'], buyerGroupIds: [602, '601'] });
  assert.deepEqual(byBuyer.seasonIds, ['71']);
  assert.deepEqual(byBuyer.buyerGroupIds, ['601', '602']);
  assert.deepEqual(byBuyer.merchSubGroupIds, []);
});

test('my-models scope requires PLM codes and caps their number', () => {
  assert.throws(() => funnel.validateFunnelScope({ mode: 'bl', plmCodes: [] }), error => error.code === 'PLM_FUNNEL_MODELS_REQUIRED');
  assert.throws(() => funnel.validateFunnelScope({ mode: 'bl', plmCodes: ['x1'] }), error => error.code === 'PLM_FUNNEL_INVALID_ID');
  const many = Array.from({ length: funnel.MAX_BL_MODELS + 1 }, (_, i) => 900000 + i);
  assert.throws(() => funnel.validateFunnelScope({ mode: 'bl', plmCodes: many }), error => error.code === 'PLM_FUNNEL_TOO_MANY_MODELS');
  const scope = funnel.validateFunnelScope({ mode: 'bl', plmCodes: [900002, '900001', '900002'], seasonIds: [71] });
  assert.deepEqual(scope.plmCodes, ['900001', '900002']);
  assert.deepEqual(scope.seasonIds, ['71']);
});

test('whole-season filter criterias use operator 10 with sorted ids in a fixed column order', () => {
  const criterias = funnel.seasonFilterCriterias({ mode: 'season', buyerGroupIds: [602, 601], seasonIds: [71], merchSubGroupIds: [502, 501], workflowStatusIds: [13] });
  assert.deepEqual(criterias, [
    { filterColumnName: 'seasonId', filterOperator: 10, filterValue: '71' },
    { filterColumnName: 'merchSubGroupId', filterOperator: 10, filterValue: '501,502' },
    { filterColumnName: 'buyerGroupId', filterOperator: 10, filterValue: '601,602' },
    { filterColumnName: 'workflowStatusId', filterOperator: 10, filterValue: '13' },
  ]);
  assert.throws(() => funnel.seasonFilterCriterias({ mode: 'bl', plmCodes: [900001] }), error => error.code === 'PLM_FUNNEL_INVALID_MODE');
  assert.throws(() => funnel.seasonFilterCriterias({ mode: 'season', seasonIds: [71] }), error => error.code === 'PLM_FUNNEL_FILTER_REQUIRED');
});

test('pages are read one at a time and a short page ends the list', async () => {
  const counters = {};
  const result = await funnel.collectPages(pager([pageOf(0, 50), pageOf(50, 50), pageOf(100, 7)], counters));
  assert.equal(counters.calls, 3);
  assert.equal(counters.peak, 1);
  assert.deepEqual(counters.requested.map(item => item.pageNumber), [1, 2, 3]);
  assert.ok(counters.requested.every(item => item.pageSize === 50));
  assert.equal(result.rows.length, 107);
  assert.equal(result.partial, false);
  assert.equal(result.stopReason, 'short-page');
  assert.equal(result.error, null);
});

test('an exact multiple of the page size ends on the empty page', async () => {
  const counters = {};
  const result = await funnel.collectPages(pager([pageOf(0, 50), pageOf(50, 50), []], counters));
  assert.equal(counters.calls, 3);
  assert.equal(result.rows.length, 100);
  assert.equal(result.partial, false);
  assert.equal(result.stopReason, 'short-page');
});

test('a server that ignores the page number stops after one repeated page and is marked partial', async () => {
  const counters = {};
  const result = await funnel.collectPages(pager(() => pageOf(0, 50), counters));
  assert.equal(counters.calls, 2);
  assert.equal(result.rows.length, 50);
  assert.equal(result.duplicates, 50);
  assert.equal(result.partial, true);
  assert.equal(result.stopReason, 'repeated-page');
});

test('the page limit stops reading and marks the result partial instead of cutting silently', async () => {
  const counters = {};
  const result = await funnel.collectPages(pager(pageNumber => pageOf(pageNumber * 100, 20), counters), { pageSize: 20, maxPages: 3 });
  assert.equal(counters.calls, 3);
  assert.equal(result.rows.length, 60);
  assert.equal(result.partial, true);
  assert.equal(result.stopReason, 'max-pages');
  assert.equal(funnel.DEFAULT_MAX_PAGES, 60);
});

test('a reported total stops without an extra request, and fewer records than the total is partial', async () => {
  const counters = {};
  const complete = await funnel.collectPages(pager([{ records: pageOf(0, 50), totalCount: 100 }, { records: pageOf(50, 50), totalCount: 100 }], counters));
  assert.equal(counters.calls, 2);
  assert.equal(complete.stopReason, 'total-reached');
  assert.equal(complete.partial, false);
  assert.equal(complete.totalCount, 100);
  const short = await funnel.collectPages(pager([{ records: pageOf(0, 50), totalCount: 120 }, { records: pageOf(50, 10), totalCount: 120 }]));
  assert.equal(short.stopReason, 'short-page');
  assert.equal(short.partial, true);
});

test('a failure after the first page keeps the rows already read and marks the result partial', async () => {
  const failure = Object.assign(new Error('CoreNectum API isteği zaman aşımına uğradı.'), { code: 'CORENECTUM_API_TIMEOUT', details: { secret: 'never-copied' } });
  const result = await funnel.collectPages(pager([pageOf(0, 50), failure]));
  assert.equal(result.rows.length, 50);
  assert.equal(result.partial, true);
  assert.equal(result.stopReason, 'error');
  assert.deepEqual(Object.keys(result.error), ['code', 'message']);
  assert.equal(result.error.code, 'CORENECTUM_API_TIMEOUT');
  assert.equal(JSON.stringify(result).includes('never-copied'), false);
});

test('a failure on the first page is thrown', async () => {
  const failure = Object.assign(new Error('denied'), { code: 'CORENECTUM_API_TOKEN_INVALID' });
  await assert.rejects(funnel.collectPages(pager([failure])), error => error.code === 'CORENECTUM_API_TOKEN_INVALID');
});

test('cancelling stops further page requests', async () => {
  const controller = new AbortController();
  const counters = {};
  const read = pager(pageNumber => pageOf(pageNumber * 100, 50), counters);
  const fetchPage = async args => { const page = await read(args); if (args.pageNumber === 2) controller.abort(); return page; };
  await assert.rejects(funnel.collectPages(fetchPage, { signal: controller.signal }), error => error.name === 'AbortError');
  assert.equal(counters.calls, 2);
  const already = new AbortController(); already.abort();
  const idle = {};
  await assert.rejects(funnel.collectPages(pager([pageOf(0, 5)], idle), { signal: already.signal }));
  assert.equal(idle.calls, 0);
});

test('records from a raw GetStyleList response envelope are read too', async () => {
  const envelope = { data: { coreNectumResultData: { styleListResult: pageOf(0, 3) } } };
  const result = await funnel.collectPages(pager([envelope]));
  assert.equal(result.rows.length, 3);
  assert.equal(result.totalCount, null);
  assert.equal(result.stopReason, 'short-page');
});
