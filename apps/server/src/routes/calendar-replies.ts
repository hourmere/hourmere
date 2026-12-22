import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import type { HttpBindings } from '@hono/node-server'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { encryptCredential } from '@hourmere/calendars'
import { type Db, isConnectionTimeout, recordCalendarReplyReceipt } from '@hourmere/db'
import {
  calendarReplyCanonical,
  calendarReplyHeaderLimit,
} from '@hourmere/mail/calendar-reply-transport'
import { parseCalendarReplyAlias } from '@hourmere/scheduling/calendar-replies'
import type { MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'
import { apiBodyLimit, routeBodyLimit } from '../body-limit.ts'
import { calendarReplySpoolAad } from '../calendar-reply-spool-codec.ts'
import { CALENDAR_REPLY_MAX_BODY_BYTES } from '../config.ts'
import { createRateLimiter, rateLimitKey } from '../rate-limit.ts'

export const CALENDAR_REPLIES_PATH = '/api/inbound/calendar-replies'
const MAX_CLOCK_SKEW_SECONDS = 300
const nonAscii = /\P{ASCII}/u

// SMTP envelope mailboxes, including quoted local parts. Header display names and
// address lists are not envelope addresses. Only RCPT TO must be on the configured domain.
const envelopeLocalPart =
  /^(?:[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*|"(?:[\x20-\x21\x23-\x5b\x5d-\x7e]|\\[\x20-\x7e])*")$/i

const singleHeaders = new Set([
  'hourmere-inbound-timestamp',
  'hourmere-inbound-delivery-id',
  'hourmere-inbound-signature',
  'hourmere-envelope-to',
  'hourmere-envelope-from',
])

function* headerFields(headers: Headers, raw: string[] | undefined) {
  if (!raw) {
    yield* headers
    return
  }
  for (let i = 0; i < raw.length; i += 2) {
    yield [raw[i]?.toLowerCase() ?? '', raw[i + 1] ?? ''] as const
  }
}

const checkCustomHeaders = createMiddleware<{ Bindings: Partial<HttpBindings> }>(
  async (c, next) => {
    const seen = new Set<string>()
    const raw = c.env?.incoming?.rawHeaders
    let size = 0
    for (const [name, value] of headerFields(c.req.raw.headers, raw)) {
      if (name.startsWith('hourmere-inbound-') || name.startsWith('hourmere-envelope-')) {
        size += Buffer.byteLength(name) + Buffer.byteLength(value, raw ? 'latin1' : 'utf8') + 4
        if (size > calendarReplyHeaderLimit || (singleHeaders.has(name) && seen.has(name))) {
          return c.json({ error: 'invalid_request' }, 400)
        }
        seen.add(name)
      }
    }
    await next()
  },
)

function mailboxDomain(value: string): string | undefined {
  const separator = value.lastIndexOf('@')
  if (separator < 1 || separator > 64 || value.length > 254) return undefined
  if (!envelopeLocalPart.test(value.slice(0, separator))) return undefined
  const host = value.slice(separator + 1).toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) {
    const literal = host.slice(1, -1)
    const valid = literal.startsWith('ipv6:') ? isIP(literal.slice(5)) === 6 : isIP(literal) === 4
    return valid ? host : undefined
  }
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
    host,
  )
    ? host
    : undefined
}

function transientStoreError(error: unknown): boolean {
  if (isConnectionTimeout(error)) return true
  if (!(error instanceof Error)) return false
  if (/^Connection terminated/.test(error.message)) return true
  if (!('code' in error) || typeof error.code !== 'string') return false
  return (
    error.code.startsWith('08') ||
    [
      '40001',
      '40P01',
      '55P03',
      '57014',
      '57P01',
      '57P02',
      '57P03',
      '53300',
      'ECONNREFUSED',
      'ECONNRESET',
      'EPIPE',
      'ETIMEDOUT',
    ].includes(error.code)
  )
}

export interface CalendarReplyIngressDeps {
  db: Db
  generation: string
  domain: string
  localPart: string
  secret: string
  previousSecret?: string | undefined
  maxBytes: number
  maxPendingRows: number
  maxPendingBytes: number
  encryptionKey: Buffer
  now?: () => number
}

/** Private adapter transport, outside the public REST API and browser authentication. */
export function mountCalendarReplies(
  app: OpenAPIHono,
  resolveClientIp: MiddlewareHandler,
  deps: CalendarReplyIngressDeps | undefined,
): void {
  app.use(CALENDAR_REPLIES_PATH, async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    await next()
  })
  if (!deps) {
    app.post(CALENDAR_REPLIES_PATH, (c) => c.json({ error: 'not_found' }, 404))
    return
  }
  const { db, encryptionKey, secret, previousSecret, now = Date.now } = deps
  const domain = deps.domain.toLowerCase()
  const failures = createRateLimiter({ limit: 120, windowSeconds: 60 }, { now })
  const probation = createRateLimiter({ limit: 20, windowSeconds: 60 }, { now })
  let warned = false
  function onGenerationChanged() {
    if (warned) return
    warned = true
    console.warn('Calendar reply ingress is using a newer enablement generation than at startup')
  }

  app.post(
    CALENDAR_REPLIES_PATH,
    resolveClientIp,
    createMiddleware<{ Variables: { adapterVerified?: boolean } }>(async (c, next) => {
      // Charge unverified failures only, including streamed 413s.
      await next()
      if (c.var.adapterVerified) return
      const status = c.res.status
      if (status !== 400 && status !== 401 && status !== 413) return
      const retryAfter = failures.hit(rateLimitKey(c.var.clientIp))
      if (retryAfter === undefined) return
      c.header('Retry-After', String(retryAfter))
      c.res = c.json({ error: 'rate_limited' }, 429)
    }),
    checkCustomHeaders,
    routeBodyLimit(Math.min(deps.maxBytes, CALENDAR_REPLY_MAX_BODY_BYTES)),
    apiBodyLimit(),
    async (c) => {
      const receivedAt = new Date(now())
      const signature = /^v1=([0-9a-fA-F]{64})$/.exec(
        c.req.header('hourmere-inbound-signature') ?? '',
      )?.[1]
      const timestamp = c.req.header('hourmere-inbound-timestamp') ?? ''
      if (
        !signature ||
        !/^\d{1,15}$/.test(timestamp) ||
        Math.abs(Math.floor(receivedAt.getTime() / 1000) - Number(timestamp)) >
          MAX_CLOCK_SKEW_SECONDS
      ) {
        return c.json({ error: 'unauthorized' }, 401)
      }

      const deliveryId = c.req.header('hourmere-inbound-delivery-id') ?? ''
      const envelopeTo = c.req.header('hourmere-envelope-to')
      const envelopeFrom = c.req.header('hourmere-envelope-from')
      const mediaType = c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
      if (
        !/^[\x20-\x7e]{1,128}$/.test(deliveryId) ||
        envelopeTo === undefined ||
        nonAscii.test(envelopeTo) ||
        envelopeFrom === undefined ||
        nonAscii.test(envelopeFrom) ||
        mediaType !== 'message/rfc822'
      ) {
        return c.json({ error: 'invalid_request' }, 400)
      }

      // Reserve before any read so concurrent requests cannot overdraw the budget.
      // Malformed headers cost no reads. Verified adapters get their place back.
      const key = rateLimitKey(c.var.clientIp)
      const retryAfter = failures.peek(key)
      let refund: (() => void) | undefined
      if (retryAfter !== undefined) {
        const reservation = probation.reserve(key)
        if (typeof reservation === 'number') {
          c.header('Retry-After', String(Math.min(reservation, retryAfter)))
          return c.json({ error: 'rate_limited' }, 429)
        }
        refund = reservation
      }

      let body: Buffer
      try {
        body = Buffer.from(await c.req.arrayBuffer())
      } catch {
        // apiBodyLimit replaces this response with 413 when the stream exceeded its limit.
        return c.json({ error: 'invalid_request' }, 400)
      }
      const bodyHash = createHash('sha256').update(body).digest('hex')
      const canonical = calendarReplyCanonical(
        timestamp,
        deliveryId,
        envelopeTo,
        envelopeFrom,
        bodyHash,
      )
      const supplied = Buffer.from(signature, 'hex')
      const matches = (key: string) =>
        timingSafeEqual(createHmac('sha256', key).update(canonical).digest(), supplied)
      const currentMatch = matches(secret)
      const previousMatch = previousSecret !== undefined && matches(previousSecret)
      if (!currentMatch && !previousMatch) return c.json({ error: 'unauthorized' }, 401)

      refund?.()
      c.set('adapterVerified', true)
      const validEnvelope =
        mailboxDomain(envelopeTo) === domain &&
        (envelopeFrom === '' || mailboxDomain(envelopeFrom) !== undefined)
      // Both secrets authenticate the same adapter during rotation. Keep one replay namespace.
      const deliveryKey = createHash('sha256').update(deliveryId).digest()
      const encryptedPayload =
        validEnvelope && parseCalendarReplyAlias(envelopeTo, deps)
          ? encryptCredential(
              encryptionKey,
              calendarReplySpoolAad(deliveryKey),
              JSON.stringify({ envelopeTo, envelopeFrom, bodyBase64: body.toString('base64') }),
            )
          : null
      try {
        const outcome = await recordCalendarReplyReceipt(db, {
          deliveryKey,
          receivedAt,
          generation: deps.generation,
          onGenerationChanged,
          outcome: validEnvelope ? 202 : 400,
          encryptedPayload,
          maxPendingRows: deps.maxPendingRows,
          maxPendingBytes: deps.maxPendingBytes,
        })
        if (outcome === 503) return c.json({ error: 'service_unavailable' }, 503)
        return outcome === 202 ? c.json({}, 202) : c.json({ error: 'invalid_request' }, 400)
      } catch (error) {
        console.error('Calendar reply ingress persistence failed')
        return transientStoreError(error)
          ? c.json({ error: 'service_unavailable' }, 503)
          : c.json({ error: 'internal_error' }, 500)
      }
    },
  )
}
