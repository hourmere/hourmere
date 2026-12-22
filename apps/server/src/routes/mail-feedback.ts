import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { type OpenAPIHono, z } from '@hono/zod-openapi'
import {
  type Db,
  hostMailCorrelation,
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
  request_id: identity.catch(''),
  email_info: z.unknown().optional(),
  event_data: z.array(z.unknown()).min(1),
})
const referenceSchema = z.object({ client_reference: z.uuidv4() })
const eventSchema = z.object({ object: z.string().min(1), details: z.unknown().optional() })
const eventDetails = z.array(z.unknown()).min(1)
const feedbackTypes = {
  hardbounce: 'hard_bounce',
  softbounce: 'soft_bounce',
  fbl_complaint: 'complaint',
} as const

function providerId(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

type Fault = 'provider_suspended' | 'proof_failed' | 'malformed_feedback'
const providerFault = z.enum(['provider_suspended', 'proof_failed'])
const agentSchema = z.object({ mailagent_key: identity })
// Preserve suppression for individually valid messages even when the signed
// envelope is incomplete. Such a batch cannot authorize tenant attribution.
const customEnvelope = envelope.extend({
  mailagent_key: identity.catch(''),
  event_name: envelope.shape.event_name.catch([]),
  event_message: envelope.shape.event_message.catch([]),
  webhook_request_id: identity.catch(''),
})

function parseFeedback(
  value: unknown,
  receivedAt: Date,
  recipientHashSecret: string,
  custom?: { agentId: string; body: Buffer },
) {
  // A valid dedicated signature authenticates even a malformed batch. Give it
  // a stable opaque identity so a retry cannot restart the unresolved clock.
  const identify = (...parts: string[]) =>
    custom
      ? createHmac('sha256', recipientHashSecret)
          .update('hourmere/host-mail/feedback/v1\0')
          .update(JSON.stringify(parts))
          .digest('hex')
      : providerId(...parts)
  const faults: Fault[] = []
  const parsed = (custom ? customEnvelope : envelope).safeParse(value)
  if (!parsed.success && !custom) return undefined
  const {
    event_name: names,
    event_message: messages,
    mailagent_key: agent,
    webhook_request_id,
  } = parsed.data ?? {
    event_name: [],
    event_message: [],
    mailagent_key: custom?.agentId ?? '',
    webhook_request_id: '',
  }
  const requestId =
    custom && !webhook_request_id
      ? identify(agent, 'invalid', createHash('sha256').update(custom.body).digest('hex'))
      : identify(agent, webhook_request_id)
  const events = new Map<string, MailFeedbackEvent>()
  const validHeader = !!webhook_request_id && names.length > 0 && !!agent
  let skipped = validHeader ? 0 : 1
  function readFault(name: string) {
    const fault = providerFault.safeParse(name)
    if (fault.success && !faults.includes(fault.data)) faults.push(fault.data)
    return fault.success
  }
  if (custom) {
    for (const name of names) {
      if (!readFault(name) && (!messages.length || !Object.hasOwn(feedbackTypes, name))) skipped++
    }
  }
  for (const value of messages) {
    const message = messageSchema.safeParse(value)
    if (!message.success) {
      if (!custom) return undefined
      skipped++
      continue
    }
    if (!message.data.request_id) {
      if (!custom) return undefined
      skipped++
    }
    const reference = referenceSchema.safeParse(message.data.email_info)
    for (const entry of message.data.event_data) {
      const event = eventSchema.safeParse(entry)
      if (!event.success) {
        if (!custom) return undefined
        skipped++
        continue
      }
      const { object, details } = event.data
      if (!Object.hasOwn(feedbackTypes, object)) {
        if (custom && !readFault(object)) skipped++
        continue
      }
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
        // Distinct webhook deliveries can describe the same provider email.
        const providerEventId = identify(
          agent,
          message.data.request_id,
          type,
          mailFeedbackRecipientHash(detail.recipient, recipientHashSecret).toString('hex'),
        )
        const correlation =
          custom && validHeader && message.data.request_id && reference.success
            ? hostMailCorrelation(
                recipientHashSecret,
                agent,
                reference.data.client_reference,
                detail.recipient,
              )
            : null
        const existing = events.get(providerEventId)
        if (existing) {
          // The same provider event cannot identify two different attempts.
          if (custom && (!correlation || !existing.correlation?.equals(correlation)))
            existing.correlation = null
          continue
        }
        events.set(providerEventId, {
          ...detail,
          type,
          providerEventId,
          ...(custom && { correlation, reason: null }),
        })
      }
    }
  }
  if (
    events.size === 0 &&
    skipped === 0 &&
    !faults.length &&
    (custom || names.some((name) => Object.hasOwn(feedbackTypes, name)))
  ) {
    if (!custom) return undefined
    skipped++
  }
  if (custom && skipped) faults.push('malformed_feedback')
  return { requestId, events: [...events.values()], skipped, faults }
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
  hostMail?: { agentId: string; secret: string; agentTag: string }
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
  const { db, secret, recipientHashSecret, hostMail, now = Date.now } = configured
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
      // Zoho Verify can send a sample event before an Authentication Key can be set.
      if (c.req.header('producer-signature') === undefined) {
        console.info('Mail feedback unsigned request ignored')
        return c.json({}, 200)
      }
      await next()
    },
    resolveClientIp,
    routeBodyLimit(MAX_BODY_BYTES),
    apiBodyLimit(),
    async (c) => {
      const receivedAt = now()
      const signature = readSignature(c.req.header('producer-signature'), receivedAt)
      if (!signature) return unauthorized(c)
      const body = Buffer.from(await c.req.arrayBuffer())
      // Zoho signs the raw bytes only. Its header timestamp is checked separately.
      const signedBy = (key: string) =>
        timingSafeEqual(createHmac('sha256', key).update(body).digest(), signature)
      const custom =
        hostMail?.secret && hostMail.secret !== secret && signedBy(hostMail.secret)
          ? { agentId: hostMail.agentId, agentTag: hostMail.agentTag, body }
          : undefined
      if (!custom && !signedBy(secret)) return unauthorized(c)
      const payload = readPayload(body)
      const agent = agentSchema.safeParse(payload)
      // Bind the key both ways: core signatures cannot assert the dedicated
      // agent and the dedicated key cannot sign for another agent.
      if (hostMail && agent.success && (agent.data.mailagent_key === hostMail.agentId) !== !!custom)
        return unauthorized(c)
      const received = new Date(receivedAt)
      const feedback = parseFeedback(payload, received, recipientHashSecret, custom)
      if (!feedback) return c.json({ error: 'invalid_request' }, 400)
      const { requestId, events, skipped } = feedback
      try {
        const recorded = await recordMailFeedback(db, {
          requestId,
          events,
          receivedAt: received,
          now,
          secret: recipientHashSecret,
          ...(custom && { hostMail: { agentTag: custom.agentTag, faults: feedback.faults } }),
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
