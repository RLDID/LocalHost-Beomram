import { randomUUID } from 'node:crypto'

const api = 'https://imsend.kr/api/v1'
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const maxPngBytes = 2_000_000
const requestIdPattern = /^[A-Za-z0-9:_.-]{1,100}$/

function pngBase64(imageBody) {
  let bytes
  if (imageBody instanceof Uint8Array) {
    if (imageBody.byteLength > maxPngBytes) return null
    bytes = Buffer.from(imageBody)
  } else if (typeof imageBody === 'string') {
    const value = imageBody.replace(/^data:image\/png;base64,/i, '')
    if (value.length > 4 * Math.ceil(maxPngBytes / 3) || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null
    bytes = Buffer.from(value, 'base64')
    if (bytes.length > maxPngBytes || bytes.toString('base64') !== value) return null
  } else {
    return null
  }
  if (!bytes.subarray(0, pngSignature.length).equals(pngSignature) || bytes.length <= pngSignature.length) return null
  return bytes.toString('base64')
}

function classifySend(response, body, sender) {
  const batchId = typeof body?.batchId === 'string' && /^[a-zA-Z0-9-]{1,36}$/.test(body.batchId) ? body.batchId : null
  const reference = batchId ? { batchId } : {}
  if (response.status >= 400 && response.status < 500 && body?.success === false) {
    return { status: 'failed', code: 'PROVIDER_REJECTED' }
  }
  if (!response.ok || body?.success !== true || !batchId) {
    return { status: 'unknown', code: 'UNCONFIRMED', ...reference }
  }
  if (body.successCount === 0 && body.failCount === 1 && !body.queuedCount) {
    return { status: 'failed', code: 'NO_RECIPIENT_QUEUED', ...reference }
  }
  if (body.queued !== true || (body.totalCount !== undefined && body.totalCount !== 1)
      || (body.successCount !== 1 && body.queuedCount !== 1) || body.failCount !== 0) {
    return { status: 'unknown', code: 'UNCONFIRMED', ...reference }
  }
  if (body.senderWarning || (body.sender != null && body.sender !== sender)) {
    return { status: 'accepted', code: 'SENDER_SUBSTITUTED', ...reference }
  }
  return { status: 'accepted', ...reference }
}

/**
 * Send one card to the configured handset. An accepted batch is awaiting carrier delivery.
 * @param {{imageBody: Uint8Array | string, message: string, clientRequestId?: string}} payload
 * @param {{env?: Record<string,string | undefined>, fetchImpl?: typeof fetch}} [options]
 */
export async function sendMms({ imageBody, message, clientRequestId = randomUUID() }, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const mode = env.IMSEND_MODE || 'mock'
  if (mode === 'mock') return { status: 'simulated' }
  const key = env.IMSEND_API_KEY?.trim()
  const sender = env.IMSEND_SENDER?.replaceAll('-', '')
  const receiver = env.IMSEND_RECIPIENT?.replaceAll('-', '')
  if (mode !== 'real' || !key || !/^[0-9]{8,11}$/.test(sender) || !/^010[0-9]{8}$/.test(receiver)) {
    return { status: 'failed', code: 'MMS_CONFIGURATION' }
  }
  const image = pngBase64(imageBody)
  if (!image || typeof clientRequestId !== 'string' || !requestIdPattern.test(clientRequestId)
      || typeof message !== 'string' || !message.trim() || Buffer.byteLength(message, 'utf8') > 2000) {
    return { status: 'failed', code: 'INVALID_MMS' }
  }

  const headers = { 'X-API-Key': key }
  try {
    const lookup = await fetchImpl(`${api}/sender/list?status=APPROVED`, {
      headers, redirect: 'error', signal: AbortSignal.timeout(8000),
    })
    if (!lookup.ok) return { status: 'failed', code: 'SENDER_CHECK_FAILED' }
    const list = await lookup.json()
    if (list?.success !== true || !Array.isArray(list.senders)) return { status: 'failed', code: 'SENDER_CHECK_FAILED' }
    if (!list.senders.some(entry => entry?.status === 'APPROVED' && (entry.phone_number ?? entry.number) === sender)) {
      return { status: 'failed', code: 'SENDER_NOT_APPROVED' }
    }
  } catch {
    return { status: 'failed', code: 'SENDER_CHECK_FAILED' }
  }

  // Once the POST starts, a transport failure cannot establish that no message was queued.
  try {
    const response = await fetchImpl(`${api}/sms/send`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiver, callback: sender, msgType: 'MMS', imageBody: image, message, clientRequestId }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
    return classifySend(response, await response.json(), sender)
  } catch {
    return { status: 'unknown', code: 'UNCONFIRMED' }
  }
}
