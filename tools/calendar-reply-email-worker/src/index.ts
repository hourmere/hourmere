import {
  calendarReplyCanonical,
  calendarReplyHeaderLimit,
} from '../../../packages/mail/src/calendar-reply-transport.ts'
import { type CaptureBindings, capture } from './capture.ts'

interface Message {
  to: string
  from: string
  rawSize: number
  raw: ReadableStream<Uint8Array>
}

type Env =
  | { MODE?: 'forward'; HOURMERE_INGRESS_URL: string; CALENDAR_REPLY_INGRESS_SECRET: string }
  | ({ MODE: 'capture' } & CaptureBindings)

const maxBytes = 1024 * 1024
const encoder = new TextEncoder()

async function readRaw(message: Message) {
  if (message.rawSize > maxBytes) return
  const reader = message.raw.getReader()
  const buffer = new Uint8Array(maxBytes)
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return size ? buffer.subarray(0, size) : undefined
      if (size + value.length > maxBytes) {
        await reader.cancel()
        return
      }
      buffer.set(value, size)
      size += value.length
    }
  } finally {
    reader.releaseLock()
  }
}

function hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function prepare(message: Message, env: Env) {
  const { to, from } = message
  if (!to || to.length + from.length > calendarReplyHeaderLimit) return
  if (![to, from].every((field) => /^[ -~]*$/.test(field) && field === field.trim())) return

  const timestamp = String(Math.floor(Date.now() / 1000))
  const deliveryId = crypto.randomUUID()
  const headers = {
    'Hourmere-Inbound-Timestamp': timestamp,
    'Hourmere-Inbound-Delivery-Id': deliveryId,
    'Hourmere-Envelope-To': to,
    'Hourmere-Envelope-From': from,
    // Reserve the exact wire length before reading any MIME.
    'Hourmere-Inbound-Signature': `v1=${'0'.repeat(64)}`,
  }
  let size = 0
  for (const [name, value] of Object.entries(headers)) size += name.length + value.length + 4
  if (size > calendarReplyHeaderLimit) return

  const body = await readRaw(message)
  if (!body) return
  if (env.MODE === 'capture') {
    await capture({ to, from }, body, env)
    return
  }
  if (env.MODE !== undefined && env.MODE !== 'forward') return
  const url = new URL(env.HOURMERE_INGRESS_URL)
  if (
    url.protocol !== 'https:' ||
    !/^[!-~]{32,1024}$/.test(env.CALENDAR_REPLY_INGRESS_SECRET ?? '')
  )
    return
  const hash = hex(await crypto.subtle.digest('SHA-256', body))
  const canonical = calendarReplyCanonical(timestamp, deliveryId, to, from, hash)
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(env.CALENDAR_REPLY_INGRESS_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  headers['Hourmere-Inbound-Signature'] =
    `v1=${hex(await crypto.subtle.sign('HMAC', key, encoder.encode(canonical)))}`
  return new Request(url, {
    method: 'POST',
    redirect: 'manual',
    headers: { ...headers, 'Content-Type': 'message/rfc822' },
    body,
  })
}

export default {
  async email(message: Message, env: Env, _ctx: unknown) {
    let request: Request | undefined
    try {
      request = await prepare(message, env)
    } catch {
      // Stream, configuration and storage exceptions can include private data.
      console.error('Calendar reply preparation failed')
      return
    }
    if (!request) return
    const response = await fetch(request).catch(() => undefined)
    if (!response || response.status === 429 || response.status >= 500) {
      throw new Error('Calendar reply ingress temporarily unavailable')
    }
  },
}
