import assert from 'node:assert/strict';
import test from 'node:test';
import { collectFloodNotices, collectRiverLevels } from './hrfco.js';

const station = { serviceKey: 'test+key/with=', stationCode: '2302661' };
const notice = { serviceKey: station.serviceKey, date: '20250719' };
const waterRow = '<content><wlobsCd>2302661</wlobsCd><ymdhm>202611271650</ymdhm><wl>2.88</wl><fw>0.00</fw></content>';

test('reads repeat river observations and preserves zero flow and null values', async () => {
  const result = await collectRiverLevels({
    ...station,
    fetchImpl: async (url, options) => {
      assert.equal(url.pathname, '/test%2Bkey%2Fwith%3D/waterlevel/list/10M/2302661.xml');
      assert.equal(options.redirect, 'manual');
      assert.ok(options.signal instanceof AbortSignal);
      return new Response(
        '<?xml version="1.0" encoding="UTF-8"?><x:List xmlns:x="urn:test" xmlns:atom="http://www.w3.org/2005/Atom">'
        + waterRow + waterRow + '<x:content><wlobscd>2302661</wlobscd><ymdhm>202611271640</ymdhm><wl/><fw> </fw></x:content>'
        + '</x:List>',
      );
    },
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.records.length, 2);
  const [latest, previous] = result.records;
  assert.equal(latest.kind, 'river_level_observation');
  assert.equal(latest.valid_at, '2026-11-27T07:50:00.000Z');
  assert.equal(latest.river_level, 2.88);
  assert.equal(latest.river_flow, 0);
  assert.equal(previous.river_level, null);
  assert.equal(previous.river_flow, null);
  assert.equal(latest.depth_m, undefined);
});

test('reads dated flood notices and keeps agency, level, action and river data', async () => {
  const data = (kind, timestamp, height) => '<content><ancdt>' + timestamp + '</ancdt>'
    + '<ancnm>홍수통제소 &amp; 기관</ancnm><no>17</no><kind>' + kind
    + '</kind><obsnm>관측소</obsnm><sttnm>2302661</sttnm><rvrnm>수영강</rvrnm><fctdt />'
    + '<wrnaranm>하천 주변</wrnaranm><sttcurhgt>' + height + '</sttcurhgt></content>';
  const result = await collectFloodNotices({
    ...notice,
    fetchImpl: async (url) => {
      assert.match(url.pathname, /\/fldfct\/list\/20250719\.xml$/);
      return new Response('<List>' + data('홍수주의보 발령', '202507190030', '0') +
        data('홍수경보 해제', '202507190600', '') + data('4', '202507190800', '') + '</List>');
    },
  });
  const [issue, clear, unknown] = result.records;
  assert.equal(result.status, 'ok');
  assert.equal(issue.issuer, '홍수통제소 & 기관');
  assert.equal(issue.issued_at, '2025-07-18T15:30:00.000Z');
  assert.equal(issue.station_code, '2302661');
  assert.equal(issue.level, 'advisory');
  assert.equal(issue.action, 'issue');
  assert.equal(issue.observed_height, 0);
  assert.equal(issue.forecast_at, null);
  assert.equal(clear.level, 'warning');
  assert.equal(clear.action, 'clear');
  assert.notEqual(issue.source_record_id, clear.source_record_id);
  assert.equal(unknown.provider_notice_kind, '4');
  assert.equal(unknown.action, null);
  assert.equal(unknown.level, null);
});

test('reads the live entities envelope and ignores the credential-bearing Atom link', async () => {
  const result = await collectRiverLevels({
    ...station,
    fetchImpl: async () => new Response(
      '<entities xmlns:atom="http://www.w3.org/2005/Atom">'
      + '<atom:link rel="self" href="https://api.hrfco.go.kr/test%2Bkey%2Fwith%3D/waterlevel/list/10M/2302661.xml"/>'
      + '<content><Waterlevel><fw>0.00</fw><wl>3.38</wl><wlobscd>2302661</wlobscd>'
      + '<ymdhm>202611271920</ymdhm></Waterlevel></content></entities>',
    ),
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].station_code, '2302661');
  assert.equal(result.records[0].valid_at, '2026-11-27T10:20:00.000Z');
  assert.equal(result.records[0].river_level, 3.38);
  assert.equal(result.records[0].river_flow, 0);
  assert.doesNotMatch(JSON.stringify(result), /api\.hrfco\.go\.kr|test%2Bkey/);
});

test('separates ambiguous 990 from authorization, transient failures and an empty body', async () => {
  const info = (code) => '<Info xmlns:atom="http://www.w3.org/2005/Atom"><code>' + code + '</code>'
    + '<message>echoed test+key/with=</message></Info>';
  const result = await collectFloodNotices({
    serviceKey: 'example', fetchImpl: async (url) => {
      assert.match(url.pathname, /\/fldfct\/list\.xml$/);
      return new Response(info(990));
    },
  });
  assert.deepEqual(result, { status: 'no_data', records: [], reason: 'provider_990' });
  await assert.rejects(() => collectFloodNotices({
    ...notice, fetchImpl: async () => new Response(info(940)),
  }), { code: 'UPSTREAM_REJECTED' });
  await assert.rejects(() => collectFloodNotices({
    ...notice, fetchImpl: async () => new Response('secret', { status: 500 }),
  }), { code: 'UPSTREAM_UNAVAILABLE' });
  await assert.rejects(() => collectFloodNotices({
    ...notice, fetchImpl: async () => new Response(''),
  }), { code: 'UPSTREAM_INVALID_RESPONSE' });
});

test('rejects invalid input, station substitution, malformed XML and XML document declarations', async () => {
  await assert.rejects(() => collectRiverLevels({ ...station, stationCode: '../../example' }),
    { code: 'INVALID_CONFIGURATION' });
  await assert.rejects(() => collectFloodNotices({ ...notice, date: '20250229' }),
    { code: 'INVALID_CONFIGURATION' });
  const samples = [
    '<List>' + waterRow.replace('2302661', '2302650') + '</List>',
    '<List>' + waterRow.replace('</wl>', '</invalid>') + '</List>',
    '<!DOCTYPE List [<!ENTITY foo SYSTEM "file:///some-file">]><List>' + waterRow + '</List>',
    '<List>' + waterRow.replace('2.88', '&unrecognized;') + '</List>',
    '<List>' + waterRow.replace('<wl>2.88</wl>', '<wl>2.88</wl><wl>4</wl>') + '</List>',
  ];
  for (const body of samples) {
    await assert.rejects(() => collectRiverLevels({
      ...station, fetchImpl: async () => new Response(body),
    }), { code: 'UPSTREAM_INVALID_RESPONSE' });
  }
});

test('never copies keys or transport errors into its error object', async () => {
  await assert.rejects(() => collectRiverLevels({
    ...station, fetchImpl: async (url) => { throw new Error(String(url)); },
  }), (error) => {
    assert.equal(error.code, 'UPSTREAM_UNAVAILABLE');
    assert.doesNotMatch(error.stack, /test\+key\/with=|test%2Bkey%2Fwith%3D/);
    assert.equal(error.cause, undefined);
    return true;
  });
});
