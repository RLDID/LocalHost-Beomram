import assert from 'node:assert/strict';
import test from 'node:test';
import { kstToUtc, PortalError, portalItems } from './data-portal.js';

const serviceKey = 'fake-key+/=';
const baseUrl = 'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0';

function collect(fetchImpl, options = {}) {
  return portalItems({ baseUrl, operation: 'getUltraSrtFcst', serviceKey, fetchImpl, pageSize: 2, ...options });
}

function page(pageNo, totalCount, item, numOfRows = 2) {
  return Response.json({ response: { header: { resultCode: '00' }, body: { pageNo, totalCount, numOfRows, items: { item } } } });
}

function errorCode(code) {
  return error => {
    assert.ok(error instanceof PortalError);
    assert.equal(error.code, code);
    assert.ok(!error.message.includes(serviceKey));
    assert.ok(!error.message.includes('http'));
    assert.equal(error.cause, undefined);
    return true;
  };
}

test('converts KST across midnight and leap day, rejecting invalid calendar dates', () => {
  assert.equal(kstToUtc('20261127', '1600'), '2026-11-27T07:00:00.000Z');
  assert.equal(kstToUtc('20261128', '0030'), '2026-11-27T15:30:00.000Z');
  assert.equal(kstToUtc('20240301', '0000'), '2024-02-29T15:00:00.000Z');
  for (const [date, time] of [['20260229', '0000'], ['20260101', '2400'], ['20260001', '0100'], ['20260101', '900']]) {
    assert.throws(() => kstToUtc(date, time), TypeError);
  }
});

test('encodes a decoded service key once and assembles complete ordered pages', async () => {
  const items = [{ category: 'RN1' }, { category: 'PTY' }, { category: 'POP' }];
  const queries = [];
  const result = await collect((url, options) => {
    queries.push(url);
    assert.equal(options.redirect, 'manual');
    assert.equal(url.pathname, '/1360000/VilageFcstInfoService_2.0/getUltraSrtFcst');
    assert.equal(url.searchParams.get('serviceKey'), serviceKey);
    assert.match(url.search, /serviceKey=fake-key%2B%2F%3D/);
    assert.equal(url.searchParams.get('dataType'), 'JSON');
    assert.equal(url.searchParams.get('nx'), '99');
    const pageNo = queries.length;
    assert.equal(url.searchParams.get('pageNo'), String(pageNo));
    return page(String(pageNo), '3', items.slice((pageNo - 1) * 2, pageNo * 2), '2');
  }, { params: { nx: 99, ny: 75 } });
  assert.equal(queries.length, 2);
  assert.deepEqual(result, { status: 'ok', items });
});

test('reports first-page no-data and successful empty pages without treating malformed bodies as empty', async () => {
  for (const stub of [
    () => Response.json({ response: { header: { resultCode: '03' } } }),
    () => page(1, 0, []),
    () => new Response('<?xml version="1.0"?><response><header><resultCode>03</resultCode><resultMsg>NODATA_ERROR</resultMsg></header></response>')
  ]) {
    assert.deepEqual(await collect(stub), { status: 'no_data', items: [] });
  }
  for (const input of ['', '{', '<!-- <resultCode>03</resultCode> -->', '<response><header><resultCode>03</resultCode></header>',
    JSON.stringify({ response: { header: { resultCode: 0 } } })]) {
    await assert.rejects(collect(() => new Response(input)), errorCode('UPSTREAM_INVALID_RESPONSE'));
  }
});

test('rejects lost, truncated, inconsistent and repeated pages atomically', async () => {
  const prior = [{ id: 'first' }, { id: 'second' }];
  for (const next of [
    () => Response.json({ response: { header: { resultCode: '03' } } }),
    () => page(1, 4, [{ id: 'third' }, { id: 'fourth' }]),
    () => page(2, 3, [{ id: 'third' }]),
    () => page(2, 4, [{ id: 'third' }]),
    () => page(2, 4, prior)
  ]) {
    let calls = 0;
    await assert.rejects(collect(() => ++calls === 1 ? page(1, 4, prior) : next()), errorCode('UPSTREAM_INVALID_RESPONSE'));
    assert.equal(calls, 2);
  }
});

test('retries temporary status, network failure and timeout within bounds', async () => {
  let calls = 0;
  const items = [{ id: 1 }];
  assert.deepEqual(await collect(url => {
    switch (++calls) {
      case 1: throw new Error(`Connection error ${url}`);
      case 2: return new Response('temporary', { status: 503 });
      default: return page(1, 1, items);
    }
  }), { status: 'ok', items });
  assert.equal(calls, 3);

  calls = 0;
  await assert.rejects(collect((_url, { signal }) => {
    calls++;
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error(serviceKey)), { once: true }));
  }, { timeoutMs: 5 }), errorCode('UPSTREAM_UNAVAILABLE'));
  assert.equal(calls, 3);
});

test('retries HTTP 200 gateway errors from both JSON and XML', async () => {
  const items = [{ id: 1 }];
  const jsonError = code => Response.json({ response: { header: { resultCode: code } } });
  const xmlError = code => new Response(`<OpenAPI_ServiceResponse><cmmMsgHeader><returnReasonCode>${code}</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`);

  let calls = 0;
  const errors = [jsonError('01'), xmlError('23')];
  assert.deepEqual(await collect(() => errors[calls++] ?? page(1, 1, items)), { status: 'ok', items });
  assert.equal(calls, 3);

  calls = 0;
  const repeatedErrors = [xmlError('01'), jsonError('23'), xmlError('23')];
  await assert.rejects(collect(() => repeatedErrors[calls++] ?? page(1, 1, items)), errorCode('UPSTREAM_UNAVAILABLE'));
  assert.equal(calls, 3);
});

test('preserves throttling and rejects service authorization without retry or secret disclosure', async () => {
  for (const [stub, code] of [
    [() => new Response(serviceKey, { status: 429, headers: { 'retry-after': '60' } }), 'UPSTREAM_UNAVAILABLE'],
    [() => Response.json({ response: { header: { resultCode: 22, resultMsg: serviceKey } } }), 'UPSTREAM_UNAVAILABLE'],
    [() => new Response(serviceKey, { status: 403 }), 'UPSTREAM_REJECTED'],
    [() => new Response(`<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>${serviceKey}</errMsg><returnAuthMsg>DENIED</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`), 'UPSTREAM_REJECTED']
  ]) {
    let calls = 0;
    await assert.rejects(collect(() => { calls++; return stub(); }), errorCode(code));
    assert.equal(calls, 1);
  }
});
