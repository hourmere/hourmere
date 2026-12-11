import { createHash, createHmac } from 'node:crypto'
import { decryptCredential } from '@hourmere/calendars'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import { CALENDAR_REPLIES_PATH, type CalendarReplyIngressDeps } from './calendar-replies.ts'

const databaseUrl = process.env.DATABASE_URL
const currentSecret = 'synthetic-current-calendar-ingress-key'
const previousSecret = 'synthetic-previous-calendar-ingress-key'
const encryptionKey = Buffer.alloc(32, 19)
const time = Date.parse('2026-12-11T12:00:00Z')
const timestamp = String(time / 1000)
const mailbox = 'rsvp+opaque-token@Replies.Example.test'
const raw = Buffer.concat([
  Buffer.from('To: unrelated@other.test\r\nAuthentication-Results: untrusted; dmarc=pass\r\n\r\n'),
  Buffer.from([0, 255, 128, 10, 13]),
])

const appDeps = {
  checkDb: async () => {},
  authHandler: async () => new Response(null, { status: 404 }),
  resolveCaller: async () => ({
    ok: false as const,
    error: 'unauthorized' as const,
    setCookie: [],
  }),
  publicUrl: 'https://hourmere.invalid',
}
const signatureHeader = 'Hourmere-Inbound-Signature'
const envelopeHeader = 'Hourmere-Envelope-To'
const cap = 1024 * 1024

function signedHeaders(
  id: string,
  {
    body = raw,
    to = mailbox,
    from = '',
    at = timestamp,
    secret = currentSecret,
  }: { body?: Buffer; to?: string; from?: string; at?: string; secret?: string } = {},
): Headers {
  const hash = createHash('sha256').update(body).digest('hex')
  const signature = createHmac('sha256', secret)
    .update(`v1\n${at}\n${id}\n${to}\n${from}\n${hash}`)
    .digest('hex')
  return new Headers({
    'Content-Type': 'message/rfc822',
    'Hourmere-Inbound-Timestamp': at,
    'Hourmere-Inbound-Delivery-Id': id,
    [signatureHeader]: `v1=${signature}`,
    [envelopeHeader]: to,
    'Hourmere-Envelope-From': from,
  })
}

function post(
  app: ReturnType<typeof createApp>,
  headers: Headers,
  body: Buffer | ReadableStream<Uint8Array> = raw,
  rawHeaders?: string[],
) {
  return app.request(
    new Request(`https://hourmere.invalid${CALENDAR_REPLIES_PATH}`, {
      method: 'POST',
      headers,
      body,
      duplex: 'half',
    }),
    undefined,
    rawHeaders && { incoming: { rawHeaders } },
  )
}

async function expectResponse(response: Response, status: number, body: object) {
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(await response.json()).toEqual(body)
}

it('returns the fixed 404 when disabled, before rejecting an oversized request', async () => {
  const headers = signedHeaders('disabled')
  headers.set('Content-Length', String(cap + 1))
  await expectResponse(await post(createApp(appDeps), headers), 404, { error: 'not_found' })
})

describe.skipIf(!databaseUrl)('calendar replies adapter transport', () => {
  let database: TestDatabase
  let db: Db

  beforeAll(async () => {
    database = await createTestDatabase(databaseUrl as string)
    db = createDb(database.pool)
  })

  afterAll(async () => {
    await database?.drop()
  })

  function app(overrides: Partial<CalendarReplyIngressDeps> = {}) {
    return createApp({
      ...appDeps,
      calendarReplyIngress: {
        db,
        domain: 'replies.example.test',
        secret: currentSecret,
        previousSecret,
        maxBytes: cap,
        encryptionKey,
        now: () => time,
        ...overrides,
      },
    })
  }

  function receipt(id: string) {
    const deliveryKey = createHash('sha256').update(id).digest()
    return db
      .selectFrom('calendar_reply_spool')
      .selectAll()
      .where('delivery_key', '=', deliveryKey)
      .executeTakeFirst()
  }

  it.each([
    ['current', currentSecret, ''],
    ['previous', previousSecret, 'invitee@sender.test'],
  ])('durably accepts exact raw bytes and envelope with the %s key', async (id, secret, from) => {
    await expectResponse(await post(app(), signedHeaders(id, { secret, from })), 202, {})
    const row = await receipt(id)
    expect(row).toMatchObject({ outcome: 202 })
    expect(new Date(row?.received_at ?? '').getTime()).toBe(time)
    expect(new Date(row?.expires_at ?? '').getTime()).toBe(time + 86_400_000)
    expect(row?.encrypted_payload).toBeInstanceOf(Buffer)
    const ciphertext = row?.encrypted_payload as Buffer
    expect(ciphertext.includes(raw)).toBe(false)
    expect(ciphertext.includes(mailbox)).toBe(false)
    const aad = `calendar-reply-spool:v1:${row?.delivery_key.toString('hex')}`
    expect(JSON.parse(decryptCredential(encryptionKey, aad, ciphertext))).toEqual({
      bodyBase64: raw.toString('base64'),
      envelopeTo: mailbox,
      envelopeFrom: from,
    })
  })

  it.each(['missing', 'invalid', 'other key', 'swapped body', 'swapped envelope'] as const)(
    'rejects %s authentication before writing a receipt',
    async (variant) => {
      const headers = signedHeaders(variant)
      let body = raw
      if (variant === 'missing') headers.delete(signatureHeader)
      if (variant === 'invalid') headers.set(signatureHeader, 'v1=invalid')
      if (variant === 'other key') {
        headers.set(
          signatureHeader,
          signedHeaders(variant, { secret: 'synthetic-unrelated-key' }).get(signatureHeader) ?? '',
        )
      }
      if (variant === 'swapped body') body = Buffer.concat([raw, Buffer.from('changed')])
      if (variant === 'swapped envelope') headers.set(envelopeHeader, 'other@replies.example.test')
      await expectResponse(await post(app(), headers, body), 401, { error: 'unauthorized' })
      expect(await receipt(variant)).toBeUndefined()
    },
  )

  it.each([-301, -300, 300, 301])('enforces the clock window at %i seconds', async (skew) => {
    const id = `skew-${skew}`
    const headers = signedHeaders(id, { at: String(time / 1000 + skew) })
    if (Math.abs(skew) > 300) {
      await expectResponse(await post(app(), headers), 401, { error: 'unauthorized' })
      expect(await receipt(id)).toBeUndefined()
    } else {
      await expectResponse(await post(app(), headers), 202, {})
    }
  })

  it('returns the first outcome after rotation and never replaces its receipt or payload', async () => {
    const id = 'accepted-replay'
    await expectResponse(await post(app(), signedHeaders(id, { secret: previousSecret })), 202, {})
    const first = await receipt(id)
    const retryTime = time + 600_000
    const rotated = app({ now: () => retryTime, previousSecret: undefined })
    await expectResponse(await post(rotated, signedHeaders(id)), 401, { error: 'unauthorized' })
    const rejected = signedHeaders(id, { to: 'other@unrelated.test', at: String(retryTime / 1000) })
    await expectResponse(await post(rotated, rejected), 202, {})
    expect(await receipt(id)).toEqual(first)
    rejected.delete(signatureHeader)
    await expectResponse(await post(rotated, rejected), 401, { error: 'unauthorized' })
  })

  it('records an authenticated wrong-domain outcome without spooling content', async () => {
    const id = 'wrong-domain'
    const headers = signedHeaders(id, { to: 'rsvp+token@not-replies.example.test' })
    await expectResponse(await post(app(), headers), 400, { error: 'invalid_request' })
    const first = await receipt(id)
    expect(first).toMatchObject({ outcome: 400, encrypted_payload: null })
    await expectResponse(await post(app(), signedHeaders(id)), 400, { error: 'invalid_request' })
    expect(await receipt(id)).toEqual(first)
  })

  it('requires one envelope recipient, a sender field, the media type and a bounded delivery ID', async () => {
    for (const [id, headers] of [
      ['multiple-rcpt', signedHeaders('multiple-rcpt', { to: `${mailbox}, ${mailbox}` })],
      ['missing-rcpt', signedHeaders('missing-rcpt')],
      ['missing-from', signedHeaders('missing-from')],
      ['content-type', signedHeaders('content-type')],
      ['x'.repeat(129), signedHeaders('x'.repeat(129))],
    ] as const) {
      if (id === 'missing-rcpt') headers.delete(envelopeHeader)
      if (id === 'missing-from') headers.delete('Hourmere-Envelope-From')
      if (id === 'content-type') headers.set('Content-Type', 'application/json')
      await expectResponse(await post(app(), headers), 400, { error: 'invalid_request' })
      expect((await receipt(id))?.encrypted_payload ?? null).toBeNull()
    }
  })

  it('accepts exactly the 1 MiB default limit', async () => {
    const body = Buffer.alloc(cap, 0xff)
    await expectResponse(await post(app(), signedHeaders('at-cap', { body }), body), 202, {})
  })

  it.each([undefined, '10'])('stops reading mid-stream with Content-Length %s', async (length) => {
    const id = `stream-limit-${length}`
    const headers = signedHeaders(id)
    if (length) headers.set('Content-Length', length)
    let pulls = 0
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++
          if (pulls <= 2) controller.enqueue(new Uint8Array(cap / 2 + 1))
          else controller.close()
        },
      },
      { highWaterMark: 0 },
    )
    await expectResponse(await post(app(), headers, body), 413, { error: 'payload_too_large' })
    expect(pulls).toBe(2)
    expect(await receipt(id)).toBeUndefined()
  })

  it('enforces a lower configured limit', async () => {
    await expectResponse(
      await post(app({ maxBytes: raw.length - 1 }), signedHeaders('custom-limit')),
      413,
      { error: 'payload_too_large' },
    )
  })

  it('caps all custom headers in aggregate, including name and framing bytes', async () => {
    const id = 'header-limit'
    const headers = signedHeaders(id)
    headers.set('Hourmere-Envelope-Test', 'e'.repeat(4000))
    headers.set('Hourmere-Inbound-Test', 'i')
    const headerBytes = [...headers]
      .filter(([name]) => name.startsWith('hourmere-'))
      .reduce((size, [name, value]) => size + name.length + value.length + 4, 0)
    headers.set('Hourmere-Inbound-Test', 'i'.repeat(8192 - headerBytes + 2))
    await expectResponse(await post(app(), headers), 400, { error: 'invalid_request' })
    expect(await receipt(id)).toBeUndefined()
    headers.set('Hourmere-Inbound-Test', 'i'.repeat(8192 - headerBytes + 1))
    await expectResponse(await post(app(), headers), 202, {})
  })

  it('counts repeated raw field names and declines duplicate signed fields', async () => {
    const id = 'raw-header-limit'
    const headers = signedHeaders(id)
    const raw = [...headers].flat()
    const repeated = Array.from({ length: 30 }, () => ['Hourmere-Inbound-Test', 'x'.repeat(250)])
    headers.set('Hourmere-Inbound-Test', repeated.map(([, value]) => value).join(', '))
    await expectResponse(await post(app(), headers), 202, {})
    await expectResponse(await post(app(), headers, undefined, [...raw, ...repeated.flat()]), 400, {
      error: 'invalid_request',
    })
    await expectResponse(
      await post(app(), headers, undefined, [...raw, 'Hourmere-Inbound-Delivery-Id', id]),
      400,
      { error: 'invalid_request' },
    )
  })

  it('keeps transient store errors retryable and redacts diagnostics', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const connect = vi
      .spyOn(database.pool, 'connect')
      .mockRejectedValueOnce(
        Object.assign(new Error(`private detail: ${mailbox}`), { code: 'ECONNREFUSED' }),
      )
    const id = 'transient-store-error'
    try {
      await expectResponse(await post(app(), signedHeaders(id)), 503, {
        error: 'service_unavailable',
      })
      expect(log.mock.calls).toEqual([['Calendar reply ingress persistence failed']])
    } finally {
      connect.mockRestore()
      log.mockRestore()
    }
    expect(await receipt(id)).toBeUndefined()
    await expectResponse(await post(app(), signedHeaders(id)), 202, {})
  })
})
