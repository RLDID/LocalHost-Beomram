import test from 'node:test';
import assert from 'node:assert/strict';
import { collectKmaWeather } from '../../api/kma-weather.js';
import { validateWeatherCollection } from '../src/weather-validation.js';
import { ForecastValidationError } from '../src/errors.js';

const site = { area_id: 'test-haeundae', point: { lat: 35.16, lon: 129.16 }, grid: { nx: 99, ny: 75 } };

function page(url, rows) {
  return Response.json({ response: {
    header: { resultCode: '00' },
    body: { pageNo: Number(url.searchParams.get('pageNo')), numOfRows: Number(url.searchParams.get('numOfRows')),
      totalCount: rows.length, items: { item: rows } },
  } });
}

async function collect(operation = 'getUltraSrtFcst', options = {}) {
  let calls = 0;
  return collectKmaWeather({
    operation, serviceKey: 'test-only-not-a-real-key', site,
    now: options.now ?? new Date('2026-11-27T07:50:00Z'),
    fetchImpl: async (input) => {
      const url = new URL(input);
      if (options.empty || ++calls <= (options.fallback ?? 0)) {
        return Response.json({ response: { header: { resultCode: '03' } } });
      }
      const common = { baseDate: url.searchParams.get('base_date'),
        baseTime: options.returnedBaseTime ?? url.searchParams.get('base_time'), nx: 99, ny: 75 };
      const category = operation === 'getVilageFcst' ? 'PCP' : 'RN1';
      const rows = operation === 'getUltraSrtNcst'
        ? [{ ...common, category, obsrValue: '0' }]
        : [
          { ...common, category, fcstDate: '20261128', fcstTime: '0100', fcstValue: '12.3mm' },
          { ...common, category, fcstDate: '20261128', fcstTime: '0200', fcstValue: '1mm 미만' },
          { ...common, category, fcstDate: '20261128', fcstTime: '0300', fcstValue: '강수 없음' },
          { ...common, category: 'PTY', fcstDate: '20261128', fcstTime: '0400', fcstValue: '0' },
        ];
      return page(url, rows);
    },
  });
}

for (const operation of ['getUltraSrtNcst', 'getUltraSrtFcst', 'getVilageFcst']) {
  test(`accepts the ${operation} collector output without changing data or order`, async () => {
    const collection = await collect(operation);
    const before = structuredClone(collection);
    const entries = validateWeatherCollection(collection);
    assert.strictEqual(entries, collection.records);
    assert.deepEqual(collection, before);
    assert.deepEqual(entries.map(({ record }) => record.rain_mm),
      operation === 'getUltraSrtNcst' ? [0] : [12.3, null, 0, null]);
    if (operation !== 'getUltraSrtNcst') {
      assert.deepEqual(entries.map(({ provenance }) => provenance.raw_value),
        ['12.3mm', '1mm 미만', '강수 없음', null]);
    }
  });
}

test('fallback across the KST day boundary keeps its requested cycle and returned release distinct', async () => {
  const collection = await collect('getVilageFcst', { now: new Date('2026-11-27T17:10:00Z'), fallback: 1 });
  assert.deepEqual(collection.requested_cycle, { base_date: '20261127', base_time: '2300' });
  assert.equal(collection.cycles_back, 1);
  assert.strictEqual(validateWeatherCollection(collection), collection.records);

  const returnedEarlier = await collect('getUltraSrtFcst', { returnedBaseTime: '1600' });
  assert.equal(returnedEarlier.requested_cycle.base_time, '1630');
  assert.equal(returnedEarlier.issued_at, '2026-11-27T07:00:00Z');
  assert.strictEqual(validateWeatherCollection(returnedEarlier), returnedEarlier.records);
});

test('no_data remains empty rather than becoming synthetic rainfall records', async () => {
  const collection = await collect('getUltraSrtNcst', { empty: true });
  assert.equal(collection.status, 'no_data');
  assert.strictEqual(validateWeatherCollection(collection), collection.records);
  assert.deepEqual(collection.records, []);
  for (const patch of [{ issued_at: '2026-11-27T07:00:00Z' }, { age_minutes: 0 }, { cycles_back: 0 },
    { records: [{}] }, { status: 'ok' }]) {
    assert.throws(() => validateWeatherCollection({ ...collection, ...patch }), ForecastValidationError);
  }
});

test('rejects malformed collections and records before returning any entries', async () => {
  const collection = await collect();
  for (const value of [null, [], {}, { ...collection, operation: 'river-levels' },
    { ...collection, records: [] }, { ...collection, cycles_back: -1 }, { ...collection, age_minutes: 0.5 },
    { ...collection, requested_cycle: { base_date: '20260230', base_time: '1630' } }]) {
    assert.throws(() => validateWeatherCollection(value), ForecastValidationError);
  }
  for (const patch of [{ data_mode: 'fixture' }, { source: 'hrfco' }, { kind: 'observation' },
    { rain_mm: -1 }, { rain_mm: NaN }, { rain_mm: '12.3' }, { interval_min: 30 }, { revision: '' },
    { source_record_id: 'another/source' }, { point: { lat: 91, lon: 129.16 } }]) {
    const invalid = structuredClone(collection);
    Object.assign(invalid.records.at(-1).record, patch);
    assert.throws(() => validateWeatherCollection(invalid), ForecastValidationError);
  }
  const sparse = structuredClone(collection);
  delete sparse.records[1];
  assert.throws(() => validateWeatherCollection(sparse), ForecastValidationError);
});

test('rejects mixed sites, collection times and incompatible source time metadata', async () => {
  const collection = await collect();
  const mutations = [
    (value) => { value.records[1].record.area_id = 'another-area'; },
    (value) => { value.records[1].record.point = { lat: 35.17, lon: 129.16 }; },
    (value) => { value.records[1].record.collected_at = '2026-11-27T07:50:01Z'; },
    (value) => { value.records[1].record.issued_at = '2026-11-27T06:30:00Z'; },
    (value) => { value.records[1].record.valid_at = '2026-11-27T06:00:00Z'; },
    (value) => { value.records[1].provenance.interval_start_at = value.records[1].record.valid_at; },
    (value) => { value.age_minutes += 1; },
    (value) => { value.records[1].provenance.grid = { nx: 98, ny: 75 }; },
  ];
  for (const mutate of mutations) {
    const invalid = structuredClone(collection);
    mutate(invalid);
    assert.throws(() => validateWeatherCollection(invalid), ForecastValidationError);
  }
});

test('rejects unsupported provenance without interpreting category amounts as depths', async () => {
  const collection = await collect();
  for (const patch of [{ source_url: 'https://example.com' }, { grid_system: 'EPSG:4326' },
    { grid: { nx: 150, ny: 75 } }, { category: 'PCP' }, { raw_value: {} }, { raw_value: Infinity }]) {
    const invalid = structuredClone(collection);
    Object.assign(invalid.records[0].provenance, patch);
    assert.throws(() => validateWeatherCollection(invalid), ForecastValidationError);
  }
  assert.equal(validateWeatherCollection(collection)[1].record.rain_mm, null);
});

test('rejects credential-bearing, redirected and inconsistent requery URLs without echoing secrets', async () => {
  const collection = await collect();
  const original = collection.records[0].provenance.requery_url;
  const secret = 'never-include-this-test-credential';
  const invalidUrls = [
    `${original}&serviceKey=${secret}`,
    `${original}&%73erviceKey=${secret}`,
    `${original}&token=${secret}`,
    original.replace('https://', `https://user:${secret}@`),
    `${original}#${secret}`,
    original.replace('apis.data.go.kr', 'untrusted.example'),
    original.replace('https:', 'http:'),
    `${original}&nx=99`,
    original.replace('nx=99', 'nx=98'),
    original.replace('base_time=1630', 'base_time=1530'),
    original.replace('getUltraSrtFcst', 'getVilageFcst'),
    `not-a-url-${secret}`,
  ];
  for (const requeryUrl of invalidUrls) {
    const invalid = structuredClone(collection);
    invalid.records[0].provenance.requery_url = requeryUrl;
    assert.throws(() => validateWeatherCollection(invalid), (error) => {
      assert.ok(error instanceof ForecastValidationError);
      assert.equal(error.code, 'INVALID_INPUT');
      assert.ok(!error.message.includes(secret));
      assert.ok(!error.message.includes(requeryUrl));
      return true;
    });
  }
});

test('equivalent UTC precision is accepted while provenance identities still refer to the same instants', async () => {
  const collection = await collect();
  collection.issued_at = collection.issued_at.replace('Z', '.000Z');
  for (const { record, provenance } of collection.records) {
    record.issued_at = record.issued_at.replace('Z', '.000Z');
    record.valid_at = record.valid_at.replace('Z', '.000Z');
    record.collected_at = record.collected_at.replace('Z', '.000Z');
    provenance.interval_start_at = provenance.interval_start_at.replace('Z', '.000Z');
  }
  assert.strictEqual(validateWeatherCollection(collection), collection.records);
});
