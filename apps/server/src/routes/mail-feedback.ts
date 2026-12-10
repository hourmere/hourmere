import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { type OpenAPIHono, z } from '@hono/zod-openapi'
import {
  type Db,
  type MailFeedbackEvent,
  mailFeedbackRecipientHash,
  recordMailFeedback,
} from '@hourmere/db'
import type { Context, MiddlewareHandler } from 'hono'
import { apiBodyLimit, routeBodyLimit } from '../body-limit.ts'
import { createRateLimiter, rateLimitKey } from '../rate-limit.ts'

export const MAIL_FEEDBACK_PATH = '/api/mail/zeptomail/events'
const MAX_CLOCK_SKEW_MS = 5 * 60_000
const MAX_BODY_BYTES = 64 * 1024

const identity = z.string().min(1).max(256)
const recipient = z.string().trim().toLowerCase().max(254).pipe(z.email())
const occurred = z.iso.datetime({ offset: true }).transform((value) => new Date(value))
const envelope = z.object({
  event_name: z.array(z.string().min(1).max(64)).min(1),
  event_message: z.array(z.unknown()).min(1),
  mailagent_key: identity,
  webhook_request_id: identity,
})
const bounceDetails = z
  .object({ bounced_recipient: recipient, time: occurred, reason: z.unknown() })
  .transform(({ bounced_recipient, time, reason }) => ({
    recipient: bounced_recipient,
    occurredAt: time,
    reason: typeof reason === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(reason) ? reason : null,
  }))
const complaintDetails = z.object({ fblFrom: recipient })
const messageSchema = z.object({
  request_id: identity,
  event_data: z
    .array(z.object({ object: z.string().min(1), details: z.unknown().optional() }))
    .min(1),
})
const eventDetails = z.array(z.unknown()).min(1)
const feedbackTypes = {
  hardbounce: 'hard_bounce',
  softbounce: 'soft_bounce',
  fbl_complaint: 'complaint',
} as const

function providerId(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function looksLikeFeedback(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(envelope.shape).some((key) => Object.hasOwn(value, key))
  )
}

function parseFeedback(value: unknown, receivedAt: Date, recipientHashSecret: string) {
  const parsed = envelope.safeParse(value)
  if (!parsed.success) return undefined
  const { event_name: names, event_message: messages, mailagent_key: agent } = parsed.data
  const requestId = providerId(agent, parsed.data.webhook_request_id)
  const events: MailFeedbackEvent[] = []
  let skipped = 0

  for (const value of messages) {
    const message = messageSchema.safeParse(value)
    if (!message.success) return undefined
    for (const { object, details } of message.data.event_data) {
      if (!Object.hasOwn(feedbackTypes, object)) continue
      const type = feedbackTypes[object as keyof typeof feedbackTypes]
      const parsedDetails = eventDetails.safeParse(details)
      if (!parsedDetails.success) {
        skipped++
        continue
      }
      for (const value of parsedDetails.data) {
        // A bounce or complaint can concern just one of several recipients on the original mail.
        const detail = parseDetails(type, value, receivedAt)
        if (!detail) {
          skipped++
          continue
        }
        events.push({
          ...detail,
          type,
          // The email request ID outlives a single webhook delivery. Count distinct emails.
          providerEventId: providerId(
            agent,
            message.data.request_id,
            type,
            mailFeedbackRecipientHash(detail.recipient, recipientHashSecret).toString('hex'),
          ),
        })
      }
    }
  }
  if (
    events.length === 0 &&
    skipped === 0 &&
    names.some((name) => Object.hasOwn(feedbackTypes, name))
  )
    return undefined
  return { requestId, events, skipped }
}

function parseDetails(type: MailFeedbackEvent['type'], value: unknown, receivedAt: Date) {
  if (type === 'complaint') {
    const detail = complaintDetails.safeParse(value)
    // Zoho reports no complaint occurrence timestamp. processed_time is the original send.
    return detail.success
      ? { recipient: detail.data.fblFrom, occurredAt: receivedAt, reason: null }
      : undefined
  }
  const detail = bounceDetails.safeParse(value)
  return detail.success ? detail.data : undefined
}

function readSignature(header: string | undefined, now: number): Buffer | undefined {
  if (!header || header.length > 256) return undefined
  const fields = new Map<string, string>()
  for (const part of header.split(';')) {
    const field = /^([\w-]+)=(\S+)$/.exec(part.trim())
    if (!field?.[1] || !field[2] || fields.has(field[1])) return undefined
    fields.set(field[1], field[2])
  }
  const timestamp = fields.get('ts') ?? ''
  const signature = fields.get('s')
  if (
    fields.get('s-algorithm') !== 'HmacSHA256' ||
    !/^\d{1,15}$/.test(timestamp) ||
    Math.abs(now - Number(timestamp)) > MAX_CLOCK_SKEW_MS ||
    !signature
  )
    return undefined

  try {
    const encoded = decodeURIComponent(signature)
    if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) return undefined
    const digest = Buffer.from(encoded, 'base64')
    return digest.toString('base64') === encoded ? digest : undefined
  } catch {
    return undefined
  }
}

function readPayload(body: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    return undefined
  }
}

export interface MailFeedbackDeps {
  db: Db
  secret: string
  recipientHashSecret: string
  now?: () => number
}

/** Zoho CPaaS email feedback is a provider protocol, independent of REST and browser auth. */
export function mountMailFeedback(
  app: OpenAPIHono,
  resolveClientIp: MiddlewareHandler,
  deps: MailFeedbackDeps | undefined,
): void {
  const configured = deps?.secret ? deps : undefined
  if (!configured) {
    app.post(MAIL_FEEDBACK_PATH, (c) => c.json({ error: 'not_found' }, 404))
    return
  }
  const { db, secret, recipientHashSecret, now = Date.now } = configured
  const failures = createRateLimiter({ limit: 120, windowSeconds: 60 }, { now })
  function unauthorized(c: Context) {
    const retryAfter = failures.hit(rateLimitKey(c.var.clientIp))
    if (retryAfter === undefined) return c.json({ error: 'unauthorized' }, 401)
    c.header('Retry-After', String(retryAfter))
    return c.json({ error: 'rate_limited' }, 429)
  }

  app.post(
    MAIL_FEEDBACK_PATH,
    async (c, next) => {
      c.header('Cache-Control', 'no-store')
      c.header('Referrer-Policy', 'no-referrer')
      await next()
    },
    resolveClientIp,
    routeBodyLimit(MAX_BODY_BYTES),
    apiBodyLimit(),
    async (c) => {
      const receivedAt = now()
      const header = c.req.header('producer-signature')
      const signature = readSignature(header, receivedAt)
      if (header && !signature) return unauthorized(c)
      const body = Buffer.from(await c.req.arrayBuffer())
      if (!signature) {
        // Console Verify needs a reachability response. Event-shaped bodies always need auth.
        if (looksLikeFeedback(readPayload(body))) return unauthorized(c)
        return c.json({}, 200)
      }
      // Zoho signs the raw bytes only. Its header timestamp is checked separately.
      const expected = createHmac('sha256', secret).update(body).digest()
      if (!timingSafeEqual(expected, signature)) return unauthorized(c)

      const received = new Date(receivedAt)
      const feedback = parseFeedback(readPayload(body), received, recipientHashSecret)
      if (!feedback) return c.json({ error: 'invalid_request' }, 400)
      const { requestId, events, skipped } = feedback
      try {
        const recorded = await recordMailFeedback(db, {
          requestId,
          events,
          receivedAt: received,
          now,
          secret: recipientHashSecret,
        })
        if (!recorded)
          return c.json(skipped ? { duplicate: true, skipped } : { duplicate: true }, 200)
      } catch {
        // Driver diagnostics can include bound addresses. Keep this label fixed.
        console.error('Mail feedback persistence failed')
        return c.json({ error: 'internal_error' }, 500)
      }
      return c.json(skipped ? { skipped } : {}, 200)
    },
  )
}
