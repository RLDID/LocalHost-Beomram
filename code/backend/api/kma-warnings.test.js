import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectKmaWarningHistory, collectKmaWarningStatus, resolveKmaWarningHistory,
} from './kma-warnings.js';

const areaCode = 'L1082500';
const dateRange = { fromDate: '20261121', toDate: '20261127' };
const issue = {
  areaCode, areaName: '부산동부', stnId: '159', warnVar: '2', warnStress: '0',
  command: '1', tmFc: '202611270030', tmSeq: 11, startTime: '202611270100', cancel: 0,
};

function portalResponse(items, resultCode = '00', pageSize = 10) {
  return new Response(JSON.stringify({
    response: {
      header: { resultCode },
      body: { pageNo: 1, numOfRows: pageSize, totalCount: items.length, items: { item: items } },
    },
  }));
}

async function history(items) {
  return collectKmaWarningHistory({
    serviceKey: 'a+b/c=', areaCode, stationId: '159', ...dateRange, fetchImpl: async (url) => {
      const request = new URL(url);
      assert.match(request.pathname, /\/getPwnCd$/);
      assert.equal(request.searchParams.get('areaCode'), areaCode);
      assert.equal(request.searchParams.get('warningType'), '2');
      assert.equal(request.searchParams.get('stnId'), '159');
      assert.equal(request.searchParams.get('fromTmFc'), dateRange.fromDate);
      assert.equal(request.searchParams.get('toTmFc'), dateRange.toDate);
      assert.equal(request.searchParams.get('serviceKey'), 'a+b/c=');
      return portalResponse(items, '00', 100);
    },
  });
}

test('KMA regional history keeps heavy rain distinct and deduplicates equivalent rows', async () => {
  const { status, records } = await history([
    issue, { ...issue, cancel: '0', warnVar: 2 }, { ...issue, areaCode: 'L1082600' },
    { ...issue, warnVar: '1' },
  ]);
  assert.equal(status, 'ok');
  assert.equal(records.length, 1);
  assert.equal(records[0].hazard, 'heavy_rain');
  assert.equal(records[0].level, 'advisory');
  assert.equal(records[0].issued_at, '2026-11-26T15:30:00.000Z');
  assert.equal(records[0].starts_at, '2026-11-26T16:00:00.000Z');
});

test('uses effective times and handles changes, cancellation, correction and clearing', async () => {
  const correction = {
    ...issue, command: 6, tmSeq: 12, tmFc: '202611270200', startTime: undefined,
  };
  const extension = {
    ...correction, command: 3, tmSeq: 13, tmFc: '202611270300',
  };
  const changed = {
    ...issue, startTime: '202611270500', tmFc: '202611270400', tmSeq: 14, command: 7, warnStress: 1,
  };
  const changeClear = {
    ...changed, command: 8, warnStress: 0, startTime: undefined, endTime: changed.startTime,
  };
  const clear = {
    ...changed, command: 2, tmFc: '202611270600', tmSeq: 15, startTime: undefined, endTime: '202611270700',
  };
  const superseded = { ...clear, tmFc: '202611270800', tmSeq: 16, endTime: '202611270900' };
  const { records } = await history([
    clear, changed, issue, superseded, { ...superseded, cancel: 1 }, changeClear, extension, correction,
  ]);
  const resolve = (asOf) => resolveKmaWarningHistory(records, { areaCode, asOf });
  assert.equal(resolve('2026-11-26T15:59:00Z').state, 'unknown');
  assert.equal(resolve('2026-11-26T16:00:00Z').warning.command, 'issue');
  assert.equal(resolve('2026-11-26T17:59:00Z').warning.command, 'correct');
  assert.equal(resolve('2026-11-26T18:00:00Z').warning.command, 'extend');
  assert.equal(resolve('2026-11-26T20:00:00Z').warning.level, 'warning');
  assert.equal(resolve('2026-11-26T21:59:00Z').state, 'active');
  const cleared = resolve('2026-11-27T01:00:00Z');
  assert.equal(cleared.state, 'cleared');
  assert.equal(cleared.warning.sequence, 15);
});

test('absent history, missing effective time, and conflicting revisions remain unknown', async () => {
  const asOf = '2026-11-27T00:00:00Z';
  assert.equal((await history([])).status, 'no_data');
  assert.equal(resolveKmaWarningHistory([], { areaCode, asOf }).reason, 'insufficient_history');
  const absent = await history([{ ...issue, startTime: undefined }]);
  assert.equal(resolveKmaWarningHistory(absent.records, { areaCode, asOf }).reason, 'missing_effective_time');
  const changed = await history([issue, { ...issue, startTime: '202611270200' }]);
  assert.equal(resolveKmaWarningHistory(changed.records, { areaCode, asOf }).reason, 'conflicting_revisions');
});

test('does not reactivate an older scheduled issue after a newer announcement', async () => {
  const { records } = await history([
    { ...issue, startTime: '202611270300' },
    { ...issue, command: 2, tmFc: '202611270130', tmSeq: 12, startTime: undefined, endTime: '202611270200' },
  ]);
  const asOf = '2026-11-26T18:00:00Z';
  assert.equal(resolveKmaWarningHistory(records, { areaCode, asOf }).reason, 'overlapping_announcement_times');
});

test('bulletin keeps national current and preliminary text separate', async () => {
  const result = await collectKmaWarningStatus({
    serviceKey: 'fake', fetchImpl: async (url) => {
      assert.match(new URL(url).pathname, /\/getPwnStatus$/);
      return portalResponse([{
        tmFc: 202611271600, tmEf: 202611271800, tmSeq: 10,
        t6: '호우주의보 : 부산동부', t7: '호우 예비특보 : 경남', other: '',
      }]);
    },
  });
  assert.equal(result.status, 'ok');
  const [snapshot] = result.snapshots;
  assert.equal(snapshot.issued_at, '2026-11-27T07:00:00.000Z');
  assert.equal(snapshot.effective_at, '2026-11-27T09:00:00.000Z');
  assert.equal(snapshot.current_text, '호우주의보 : 부산동부');
  assert.equal(snapshot.preliminary_text, '호우 예비특보 : 경남');
  assert.equal(snapshot.remarks, null);
  assert.equal(snapshot.area_id, undefined);
});

test('distinguishes provider no-data, provider errors and invalid settings', async () => {
  const noData = await collectKmaWarningStatus({
    serviceKey: 'fake', fetchImpl: async () => portalResponse([], '03'),
  });
  assert.deepEqual(noData, { status: 'no_data', snapshots: [] });
  await assert.rejects(() => collectKmaWarningStatus({
    serviceKey: 'fake', fetchImpl: async () => portalResponse([], '30'),
  }), { code: 'UPSTREAM_REJECTED' });
  await assert.rejects(() => collectKmaWarningHistory({
    serviceKey: 'fake', areaCode: '26350', stationId: '159', ...dateRange,
  }), { code: 'INVALID_CONFIGURATION' });
});

test('requires a valid station ID before requesting warning history', async () => {
  let requests = 0;
  const fetchImpl = async () => { requests++; };
  for (const stationId of [undefined, '', null, '부산', ['159'], '123456', -159]) {
    await assert.rejects(() => collectKmaWarningHistory({
      serviceKey: 'fake', areaCode, stationId, ...dateRange, fetchImpl,
    }), { code: 'INVALID_CONFIGURATION' });
  }
  assert.equal(requests, 0);
});
