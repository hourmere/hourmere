import { createHmac } from 'node:crypto'
import { createDb, type Db, findMailSuppression } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import { MAIL_FEEDBACK_PATH } from './mail-feedback.ts'

const databaseUrl = process.env.DATABASE_URL
const secret = 'synthetic-test-agent-authentication-key'
const recipientHashSecret = 'synthetic-test-recipient-hash-key'
const now = Date.parse('2024-10-29T10:00:00Z')

// Projected from Zoho's hard/soft bounce examples, preserving the array structure,
// timestamps, reason and distinction between the failed and original recipients.
// https://www.zoho.com/cpaas/webhooks-instant-notification.html
function bounce(type: 'hardbounce' | 'softbounce', id: string, address = 'nate@zohomail.com') {
  const time = type === 'hardbounce' ? '2024-10-29T09:15:19Z' : '2024-10-29T07:47:42Z'
  return {
    event_name: [type],
    event_message: [
      {
        email_info: {
          to: [
            { email_address: { address: 'nikki@zohomail.com' } },
            { email_address: { address } },
          ],
          processed_time: time,
          object: 'email',
        },
        event_data: [
          {
            object: type,
            details: [
              {
                reason: 'relaying-issues',
                bounced_recipient: address,
                time,
                diagnostic_message: type === 'hardbounce' ? 'bad-mailbox' : 'policy-related',
              },
            ],
          },
        ],
        request_id: `synthetic.m1.${id}`,
      },
    ],
    mailagent_key: 'synthetic-agent',
    webhook_request_id: `synthetic.w1.${id}`,
  }
}

// Field reference for Feedback loop (Zoho does not publish a full JSON sample here).
// https://www.zoho.com/cpaas/help/webhooks.html
const complaint = {
  event_name: ['fbl_complaint'],
  event_message: [
    {
      email_info: {
        to: [
          { email_address: { address: 'another@example.com' } },
          { email_address: { address: 'complainer@example.com' } },
        ],
        object: 'fbl_complaint',
      },
      event_data: [
        {
          object: 'fbl_complaint',
          details: [{ fblFrom: ' Complainer@Example.com ', to: 'another@example.com' }],
        },
      ],
      request_id: 'synthetic.m1.complaint',
    },
  ],
  mailagent_key: 'synthetic-agent',
  webhook_request_id: 'synthetic.w1.complaint',
}

function signature(body: string, timestamp = now, key = secret): string {
  const mac = createHmac('sha256', key).update(body).digest('base64')
  return `ts=${timestamp};s=${encodeURIComponent(mac)};s-algorithm=HmacSHA256`
}

describe.skipIf(!databaseUrl)('Zoho CPaaS feedback at the public endpoint', () => {
  let database: TestDatabase
  let db: Db

  beforeAll(async () => {
    database = await createTestDatabase(databaseUrl as string)
    db = createDb(database.pool)
  })
  afterAll(async () => {
    await database?.drop()
  })

  function app(key: string | undefined = secret) {
    return createApp({
      checkDb: async () => {},
      authHandler: async () => new Response(null, { status: 404 }),
      resolveCaller: async () => ({ ok: false, error: 'unauthorized', setCookie: [] }),
      publicUrl: 'https://hourmere.invalid',
      trustedProxies: ['192.0.2.1'],
      mailFeedback: key ? { db, secret: key, recipientHashSecret, now: () => now } : undefined,
    })
  }

  function post(server: ReturnType<typeof app>, body: string, signed = signature(body)) {
    return server.request(MAIL_FEEDBACK_PATH, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/json', 'producer-signature': signed },
    })
  }

  it('disables the endpoint with an empty key even for an oversized declared body', async () => {
    const body = JSON.stringify(bounce('hardbounce', 'disabled'))
    expect((await post(app(''), body)).status).toBe(404)
    expect(
      (
        await app('').request(MAIL_FEEDBACK_PATH, {
          method: 'POST',
          headers: { 'Content-Length': '99999' },
        })
      ).status,
    ).toBe(404)
  })

  it('rejects forged signatures and raw-body tampering before writing anything', async () => {
    const failed = 'signed-target@example.com'
    const body = JSON.stringify(bounce('hardbounce', 'auth', failed))
    const server = app()
    expect((await post(server, body, '')).status).toBe(401)
    const signed = signature(body)
    for (const field of ['ts', 's', 's-algorithm']) {
      const incomplete = signed
        .split(';')
        .filter((part) => !part.startsWith(`${field}=`))
        .join(';')
      expect((await post(server, body, incomplete)).status).toBe(401)
    }
    expect((await post(server, body, signature(body, now, 'a different key'))).status).toBe(401)
    expect((await post(server, `${body}\n`, signature(body))).status).toBe(401)
    expect(await findMailSuppression(db, failed)).toBeUndefined()
    // Leading/trailing whitespace is allowed when it was part of the signed payload.
    const padded = ` ${body}\n`
    expect((await post(server, padded, `${signature(padded)};version=2`)).status).toBe(200)
    expect(await findMailSuppression(db, failed)).toBe('mail_hard_bounce')
  })

  it('rejects stale and future signatures and acknowledges a duplicate delivery with 200', async () => {
    const failed = 'replay-target@example.com'
    const body = JSON.stringify(bounce('hardbounce', 'replay', failed))
    const server = app()
    for (const offset of [-300_001, 300_001]) {
      expect((await post(server, body, signature(body, now + offset))).status).toBe(401)
    }
    expect(await findMailSuppression(db, failed)).toBeUndefined()
    expect((await post(server, body)).status).toBe(200)
    const replay = await post(server, body, signature(body, now + 1))
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ duplicate: true })
  })

  it('stores one normalized hard bounce per provider email even through two distinct deliveries', async () => {
    const server = app()
    const payload = bounce('hardbounce', 'hard', ' Nate@ZohoMail.com ')
    const repeated = { ...payload, webhook_request_id: 'synthetic.w1.hard-redelivery' }
    expect((await post(server, JSON.stringify(payload))).status).toBe(200)
    const replay = await post(server, JSON.stringify(repeated))
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ duplicate: true })
    expect(await findMailSuppression(db, 'nate@zohomail.com')).toBe('mail_hard_bounce')
    expect(await findMailSuppression(db, 'nikki@zohomail.com')).toBeUndefined()
    const key = createHmac('sha256', recipientHashSecret)
      .update('hourmere/notification-recipient-hash/v1')
      .digest()
    const recipientHash = createHmac('sha256', key)
      .update('mail-feedback\0nate@zohomail.com')
      .digest()
    expect(
      await db
        .selectFrom('mail_feedback_events')
        .select(['event_type', 'reason', 'recipient_hash', 'occurred_at'])
        .where('recipient_hash', '=', recipientHash)
        .execute(),
    ).toEqual([
      {
        event_type: 'hard_bounce',
        reason: 'relaying-issues',
        recipient_hash: recipientHash,
        occurred_at: new Date('2024-10-29T09:15:19Z'),
      },
    ])
  })

  it('acknowledges unsigned probes and event-shaped bodies without recording them', async () => {
    const server = app()
    const countWrites = () =>
      Promise.all([
        db
          .selectFrom('mail_feedback_requests')
          .select((eb) => eb.fn.countAll().as('count'))
          .executeTakeFirstOrThrow(),
        db
          .selectFrom('mail_feedback_events')
          .select((eb) => eb.fn.countAll().as('count'))
          .executeTakeFirstOrThrow(),
        db
          .selectFrom('mail_suppressions')
          .select((eb) => eb.fn.countAll().as('count'))
          .executeTakeFirstOrThrow(),
      ])
    const before = await countWrites()
    const probeBodies = [
      undefined,
      'console probe',
      '{"verify":true}',
      JSON.stringify(bounce('hardbounce', 'unsigned', 'unsigned@example.com')),
      '{"event_message":[null]}',
      ' '.repeat(64 * 1024 + 1),
    ]
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      for (const body of probeBodies) {
        const response = await server.request(MAIL_FEEDBACK_PATH, {
          method: 'POST',
          body,
          headers: {
            'Content-Type': 'application/json',
            ...(body !== undefined && { 'Content-Length': String(body.length) }),
          },
        })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({})
      }
      expect(log.mock.calls).toEqual(
        probeBodies.map(() => ['Mail feedback unsigned request ignored']),
      )
    } finally {
      log.mockRestore()
    }
    expect(await countWrites()).toEqual(before)

    // Both the probes above and these failures have no resolved client IP.
    for (let i = 0; i < 120; i++) {
      expect((await post(server, '{}', 'invalid')).status).toBe(401)
    }
    expect((await post(server, '{}', 'invalid')).status).toBe(429)
  })

  it('skips and counts malformed signed details while processing the rest of the batch', async () => {
    const first = bounce('hardbounce', 'batch-first', 'batch-first@example.com')
    const last = bounce('hardbounce', 'batch-last', 'batch-last@example.com')
    first.event_message[0]?.event_data[0]?.details.unshift(
      {
        reason: 'relaying-issues',
        bounced_recipient: 'invalid address',
        time: '2024-10-29T09:15:19Z',
        diagnostic_message: 'bad-mailbox',
      },
      {
        reason: 'relaying-issues',
        bounced_recipient: 'bad-time@example.com',
        time: 'October 29',
        diagnostic_message: 'bad-mailbox',
      },
    )
    const body = JSON.stringify({
      ...first,
      event_message: [...first.event_message, ...last.event_message],
    })
    const server = app()
    const response = await post(server, body)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ skipped: 2 })
    expect(await findMailSuppression(db, 'batch-first@example.com')).toBe('mail_hard_bounce')
    expect(await findMailSuppression(db, 'batch-last@example.com')).toBe('mail_hard_bounce')
    expect(await findMailSuppression(db, 'bad-time@example.com')).toBeUndefined()

    const repeated = await post(
      server,
      JSON.stringify({
        ...first,
        webhook_request_id: 'synthetic.w1.mixed-detail-redelivery',
        event_message: [...first.event_message, ...last.event_message],
      }),
    )
    expect(repeated.status).toBe(200)
    expect(await repeated.json()).toEqual({ duplicate: true, skipped: 2 })
  })

  it('suppresses a feedback-loop complaint only for its identified recipient', async () => {
    expect((await post(app(), JSON.stringify(complaint))).status).toBe(200)
    expect(await findMailSuppression(db, 'complainer@example.com')).toBe('mail_complaint')
    expect(await findMailSuppression(db, 'another@example.com')).toBeUndefined()
  })

  it('counts distinct soft bounces and supports a batch of provider event messages', async () => {
    const failed = 'soft-target@example.com'
    const server = app()
    const first = bounce('softbounce', 'soft-one', failed)
    const second = bounce('softbounce', 'soft-two', failed)
    const third = bounce('softbounce', 'soft-three', failed)
    expect((await post(server, JSON.stringify(first))).status).toBe(200)
    expect(
      (
        await post(
          server,
          JSON.stringify({ ...first, webhook_request_id: 'synthetic.w1.soft-one-redelivery' }),
        )
      ).status,
    ).toBe(200)
    expect((await post(server, JSON.stringify(second))).status).toBe(200)
    expect(await findMailSuppression(db, failed)).toBeUndefined()
    const batch = { ...third, event_message: [...second.event_message, ...third.event_message] }
    const mixed = await post(server, JSON.stringify(batch))
    expect(mixed.status).toBe(200)
    expect(await mixed.json()).toEqual({})
    expect(await findMailSuppression(db, failed)).toBe('mail_soft_bounce')
  })

  it('caps streamed bytes and rate limits only failed signatures by the trusted client IP', async () => {
    const server = app()
    const body = ' '.repeat(64 * 1024 + 1)
    expect((await post(server, body)).status).toBe(413)

    const payload = JSON.stringify(bounce('hardbounce', 'rate-limit', 'rate-limit@example.com'))
    const hit = (address: string, client: string, signed: string | null = 'invalid') =>
      server.request(
        MAIL_FEEDBACK_PATH,
        {
          method: 'POST',
          body: payload,
          headers: {
            'X-Forwarded-For': `${address}, ${client}`,
            ...(signed !== null && { 'producer-signature': signed }),
          },
        },
        { incoming: { socket: { remoteAddress: '192.0.2.1' } } },
      )
    expect((await hit('198.51.100.1', '203.0.113.11', signature(payload))).status).toBe(200)
    for (let i = 0; i < 120; i++) {
      expect((await hit('198.51.100.1', '203.0.113.11')).status).toBe(401)
    }
    const refused = await hit('198.51.100.2', '203.0.113.11')
    expect(refused.status).toBe(429)
    expect(refused.headers.get('Retry-After')).toBe('60')
    expect((await hit('198.51.100.2', '203.0.113.11', null)).status).toBe(200)
    expect((await hit('198.51.100.2', '203.0.113.12')).status).toBe(401)
    expect((await hit('198.51.100.2', '203.0.113.11', signature(payload))).status).toBe(200)
  })
})
