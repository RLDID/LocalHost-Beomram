import assert from 'node:assert/strict'
import test from 'node:test'
import { sendMms } from './imsend.mjs'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yVZkAAAAASUVORK5CYII='
const input = { imageBody: Buffer.from(png, 'base64'), message: '범람 시연 안내', clientRequestId: 'test-motion-1' }
// The provider is stubbed; all numbers below are synthetic fixtures.
const sampleSubscriber = '0000-0000'
const sender = '070-' + sampleSubscriber
const recipient = '010-' + sampleSubscriber
const senderDigits = sender.replaceAll('-', '')
const recipientDigits = recipient.replaceAll('-', '')
const alternateRecipient = recipientDigits.slice(0, -1) + '1'
const env = { IMSEND_MODE: 'real', IMSEND_API_KEY: 'unit-test', IMSEND_SENDER: sender, IMSEND_RECIPIENT: recipient }
const approved = { success: true, senders: [{ number: senderDigits, status: 'APPROVED' }] }
const queued = { success: true, batchId: 'example-batch', queued: true, totalCount: 1, successCount: 1, failCount: 0 }

function provider(...responses) {
  const calls = []
  return {
    calls,
    async fetchImpl(url, options) {
      calls.push({ url, options })
      assert.ok(calls.length <= responses.length, 'unexpected provider request')
      const result = responses[calls.length - 1]
      if (result instanceof Error) throw result
      return result
    },
  }
}

test('default simulation and invalid inputs make zero provider requests', async () => {
  const remote = provider()
  assert.deepEqual(await sendMms(input, { env: {}, fetchImpl: remote.fetchImpl }), { status: 'simulated' })
  for (const change of [{ IMSEND_API_KEY: '' }, { IMSEND_RECIPIENT: [recipientDigits, alternateRecipient].join(',') }, { IMSEND_MODE: 'typo' }]) {
    assert.equal((await sendMms(input, { env: { ...env, ...change }, fetchImpl: remote.fetchImpl })).status, 'failed')
  }
  for (const change of [{ imageBody: 'https://example.test/card' }, { imageBody: Buffer.alloc(2_000_001) }, { clientRequestId: 'key with spaces' }]) {
    assert.equal((await sendMms({ ...input, ...change }, { env, fetchImpl: remote.fetchImpl })).status, 'failed')
  }
  assert.equal(remote.calls.length, 0)
})

test('one approved sender, one preconfigured receiver, one POST and a queue receipt', async () => {
  const remote = provider(Response.json(approved), Response.json(queued))
  const result = await sendMms({ ...input, imageBody: 'data:image/png;base64,' + png, receiver: alternateRecipient }, { env, fetchImpl: remote.fetchImpl })
  assert.deepEqual(result, { status: 'accepted', batchId: 'example-batch' })
  assert.equal(remote.calls.length, 2)
  const [lookup, submission] = remote.calls
  assert.equal(lookup.url, 'https://imsend.kr/api/v1/sender/list?status=APPROVED')
  assert.equal(submission.url, 'https://imsend.kr/api/v1/sms/send')
  assert.equal(submission.options.method, 'POST')
  assert.equal(submission.options.headers['X-API-Key'], env.IMSEND_API_KEY)
  assert.equal(submission.options.redirect, 'error')
  assert.deepEqual(JSON.parse(submission.options.body), {
    receiver: recipientDigits, callback: senderDigits, msgType: 'MMS',
    imageBody: png, message: input.message, clientRequestId: input.clientRequestId,
  })
})

test('pending/unavailable sender check cannot submit a message', async () => {
  for (const response of [Response.json({ success: true, senders: [{ number: senderDigits, status: 'PENDING' }] }),
    Response.json({ message: 'sensitive details' }, { status: 503 }), new Error('sensitive details')]) {
    const remote = provider(response)
    const result = await sendMms(input, { env, fetchImpl: remote.fetchImpl })
    assert.equal(result.status, 'failed')
    assert.equal(remote.calls.length, 1)
    assert.doesNotMatch(JSON.stringify(result), new RegExp('sensitive|' + senderDigits))
  }
})

test('reject, unknown admission and sender substitution are distinct and never retried', async () => {
  const cases = [
    [Response.json({ success: false, message: env.IMSEND_API_KEY }, { status: 402 }), 'failed'],
    [Response.json({ ...queued, successCount: 0, failCount: 1 }), 'failed'],
    [Response.json({ ...queued, senderWarning: env.IMSEND_RECIPIENT }), 'accepted'],
    [Response.json({ ...queued, queuedCount: 1, successCount: 0 }), 'accepted'],
    [Response.json({ success: false, code: 'IN_PROGRESS', batchId: 'example-batch' }, { status: 503 }), 'unknown'],
    [Response.json({ success: true, batchId: 'example-batch' }), 'unknown'],
    [new Response('not json', { status: 200 }), 'unknown'],
    [new Error('timeout: ' + env.IMSEND_API_KEY), 'unknown'],
  ]
  for (const [response, status] of cases) {
    const remote = provider(Response.json(approved), response)
    const result = await sendMms(input, { env, fetchImpl: remote.fetchImpl })
    assert.equal(result.status, status)
    assert.equal(remote.calls.length, 2)
    assert.doesNotMatch(JSON.stringify(result), new RegExp(env.IMSEND_API_KEY + '|' + recipient))
  }
})
