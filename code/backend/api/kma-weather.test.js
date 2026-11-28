import assert from 'node:assert/strict';
import test from 'node:test';
import { openForecastStore } from '../forecast/src/index.js';
import { collectKmaWeather } from './kma-weather.js';

const site = { area_id: 'test-haeundae', point: { lat: 35.16, lon: 129.16 }, grid: { nx: 99, ny: 75 } };
const serviceKey = 'test+key/only=';
const now = new Date('2026-11-27T07:50:00Z');

function item(category, attributes) {
  return { baseDate: '20261127', baseTime: '1600', nx: 99, ny: 75, category, ...attributes };
}

function response(url, items, totalCount = items.length) {
  return Response.json({
    response: {
      header: { resultCode: '00' },
      body: {
        pageNo: Number(url.searchParams.get('pageNo')),
        numOfRows: Number(url.searchParams.get('numOfRows')),
        totalCount,
        items: { item: items },
      },
    },
  });
}

function noData() {
  return Response.json({ response: { header: { resultCode: '03' } } });
}

test('observations preserve a real zero and reproducible, key-free provenance', async () => {
  async function collect(time, amount) {
    return collectKmaWeather({
      operation: 'getUltraSrtNcst',
      serviceKey,
      site,
      now: time,
      fetchImpl: async (input) => {
        const url = new URL(input);
        assert.equal(url.pathname.split('/').at(-1), 'getUltraSrtNcst');
        assert.equal(url.searchParams.get('serviceKey'), serviceKey);
        assert.equal(url.searchParams.get('base_time'), '1600');
        const rain = item('RN1', { obsrValue: amount });
        return response(url, [item('PTY', { obsrValue: '0' }), rain, rain]);
      },
    });
  }
  const first = await collect(now, '0');
  const second = await collect(new Date('2026-11-27T07:55:00Z'), '0');
  const corrected = await collect(now, '12.3');
  assert.equal(first.status, 'ok');
  assert.equal(first.issued_at, '2026-11-27T07:00:00Z');
  assert.equal(first.age_minutes, 50);
  assert.equal(first.records.length, 1);
  const { record, provenance } = first.records[0];
  assert.equal(record.kind, 'observation');
  assert.equal(record.data_mode, 'live');
  assert.equal(record.area_id, site.area_id);
  assert.deepEqual(record.point, site.point);
  assert.equal(record.issued_at, record.valid_at);
  assert.equal(record.rain_mm, 0);
  assert.equal(record.interval_min, 60);
  assert.equal(provenance.raw_value, '0');
  assert.equal(provenance.interval_start_at, '2026-11-27T06:00:00Z');
  assert.equal(new URL(provenance.requery_url).searchParams.has('serviceKey'), false);
  assert.equal(record.revision, second.records[0].record.revision);
  assert.notEqual(record.collected_at, second.records[0].record.collected_at);
  assert.equal(record.source_record_id, corrected.records[0].record.source_record_id);
  assert.notEqual(record.revision, corrected.records[0].record.revision);
  assert.equal(corrected.records[0].record.rain_mm, 12.3);

  const store = openForecastStore(':memory:');
  try {
    const firstInsert = store.ingestRain(record);
    assert.equal(firstInsert.inserted, true);
    assert.deepEqual(store.ingestRain(second.records[0].record), { id: firstInsert.id, inserted: false });
    const secondInsert = store.ingestRain(corrected.records[0].record);
    assert.equal(secondInsert.inserted, true);
    assert.equal(store.readInput(firstInsert.id).rain_mm, 0);
    assert.equal(store.readInput(secondInsert.id).rain_mm, 12.3);
  } finally {
    store.close();
  }
});

test('short-range forecast preserves returned cycle and partial/missing categories around midnight', async () => {
  const result = await collectKmaWeather({
    operation: 'getUltraSrtFcst',
    serviceKey,
    site,
    now: new Date('2026-11-30T14:50:00Z'),
    fetchImpl: async (input) => {
      const url = new URL(input);
      assert.equal(url.pathname.split('/').at(-1), 'getUltraSrtFcst');
      assert.equal(url.searchParams.get('base_time'), '2330');
      const common = { baseDate: '20261130', baseTime: 2300 };
      return response(url, [
        item('RN1', { ...common, fcstDate: '20261201', fcstTime: '0200', fcstValue: '강수 없음' }),
        item('RN1', { ...common, fcstDate: '20261201', fcstTime: 100, fcstValue: '1mm 미만' }),
        item('RN1', { ...common, fcstDate: '20261201', fcstTime: '0000', fcstValue: '12.3mm' }),
        item('POP', { ...common, fcstDate: '20261201', fcstTime: '0300', fcstValue: '80' }),
      ]);
    },
  });
  assert.equal(result.issued_at, '2026-11-30T14:00:00Z');
  assert.deepEqual(result.records.map(({ record }) => record.valid_at), [
    '2026-11-30T15:00:00Z', '2026-11-30T16:00:00Z', '2026-11-30T17:00:00Z', '2026-11-30T18:00:00Z',
  ]);
  assert.deepEqual(result.records.map(({ record }) => record.rain_mm), [12.3, null, 0, null]);
  assert.deepEqual(result.records.map(({ provenance }) => provenance.raw_value), [
    '12.3mm', '1mm 미만', '강수 없음', null,
  ]);
});

test('village forecast queries the previous release across a KST date boundary', async () => {
  const attempts = [];
  const result = await collectKmaWeather({
    operation: 'getVilageFcst',
    serviceKey,
    site,
    now: new Date('2026-11-27T17:10:00Z'),
    fetchImpl: async (input) => {
      const url = new URL(input);
      assert.equal(url.pathname.split('/').at(-1), 'getVilageFcst');
      attempts.push([url.searchParams.get('base_date'), url.searchParams.get('base_time')]);
      if (attempts.length === 1) return noData();
      const amounts = [0, '30.0~50.0mm', '50.0mm 이상', '약한 비', '2', '', '6.2', '30'];
      return response(url, amounts.map((fcstValue, index) =>
        item('PCP', {
          baseTime: '2300',
          fcstDate: '20261128',
          fcstTime: `0${index}00`,
          fcstValue,
        })));
    },
  });
  assert.deepEqual(attempts, [['20261128', '0200'], ['20261127', '2300']]);
  assert.equal(result.cycles_back, 1);
  assert.deepEqual(result.records.map(({ record }) => record.rain_mm), [0, null, null, null, null, null, 6.2, null]);
  assert.ok(result.records.every(({ record }) => record.interval_min === 60 && record.kind === 'forecast'));
});

test('no publication remains no_data after a limited search, with no synthetic zeros', async () => {
  const attempted = [];
  const result = await collectKmaWeather({
    operation: 'getUltraSrtNcst',
    serviceKey,
    site,
    now: new Date('2026-11-27T15:09:00Z'),
    fetchImpl: async (input) => {
      const { searchParams } = new URL(input);
      attempted.push([searchParams.get('base_date'), searchParams.get('base_time')]);
      return noData();
    },
  });
  assert.deepEqual(attempted, [['20261127', '2300'], ['20261127', '2200'], ['20261127', '2100']]);
  assert.equal(result.status, 'no_data');
  assert.equal(result.issued_at, null);
  assert.deepEqual(result.records, []);
});

test('bad location configuration never calls the provider', async () => {
  await assert.rejects(collectKmaWeather({
    operation: 'getUltraSrtNcst',
    serviceKey,
    site: { ...site, grid: { nx: 150, ny: 75 } },
    fetchImpl: async () => assert.fail('unexpected request'),
  }), TypeError);
});

test('wrong grid, malformed release and conflicting rows fail independently of no_data', async () => {
  const invalidResults = [
    [item('RN1', { ny: 76, obsrValue: '0' })],
    [item('RN1', { baseDate: '20261131', obsrValue: '0' })],
    [item('RN1', { obsrValue: '0' }), item('RN1', { obsrValue: '1' })],
  ];
  for (const rows of invalidResults) {
    await assert.rejects(collectKmaWeather({
      operation: 'getUltraSrtNcst',
      serviceKey,
      site,
      now,
      fetchImpl: async (input) => response(new URL(input), rows),
    }), { code: 'UPSTREAM_INVALID_RESPONSE' });
  }
});
