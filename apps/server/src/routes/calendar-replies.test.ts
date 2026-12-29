import { createHash, createHmac } from 'node:crypto'
import { decryptCredential } from '@hourmere/calendars'
import { createDb, type Db, setCalendarReplyEnablement } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import emailWorker from '../../../../tools/calendar-reply-email-worker/src/index.ts'
import { createApp } from '../app.ts'
import { CALENDAR_REPLIES_PATH, type CalendarReplyIngressDeps } from './calendar-replies.ts'

const databaseUrl = process.env.DATABASE_URL
const currentSecret = 'synthetic-current-calendar-ingress-key'
const previousSecret = 'synthetic-previous-calendar-ingress-key'
const encryptionKey = Buffer.alloc(32, 19)
const time = Date.parse('2026-12-11T12:00:00Z')
const timestamp = String(time / 1000)
const mailbox = 'Rsvp+ABCDEFGHIJKLMNOPQRST234567@Replies.Example.test'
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
  { rawHeaders, peer }: { rawHeaders?: string[]; peer?: string } = {},
) {
  return app.request(
    new Request(`https://hourmere.invalid${CALENDAR_REPLIES_PATH}`, {
      method: 'POST',
      headers,
      body,
      duplex: 'half',
    }),
    undefined,
    { incoming: { rawHeaders, socket: { remoteAddress: peer } } },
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
  let generation: string

  beforeAll(async () => {
    database = await createTestDatabase(databaseUrl as string)
    db = createDb(database.pool)
    generation = await setCalendarReplyEnablement(db, true)
  })

  beforeEach(async () => {
    await db.deleteFrom('calendar_reply_spool').execute()
  })

  afterAll(async () => {
    await database?.drop()
  })

  function app(overrides: Partial<CalendarReplyIngressDeps> = {}) {
    return createApp({
      ...appDeps,
      trustedProxies: ['192.0.2.1'],
      calendarReplyIngress: {
        db,
        generation,
        domain: 'replies.example.test',
        localPart: 'rsvp',
        secret: currentSecret,
        previousSecret,
        maxBytes: cap,
        maxPendingRows: 100,
        maxPendingBytes: 10 * cap,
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

  it('accepts the reference Email Worker delivery without rewriting MIME or SMTP addresses', async () => {
    const ingress = app({ now: Date.now })
    const url = `https://hourmere.invalid${CALENDAR_REPLIES_PATH}`
    const from = 'Guest@Sender.test'
    const send = vi.fn(async (request: Request) =>
      ingress.request(request, undefined, {
        incoming: { socket: { remoteAddress: '192.0.2.1' } },
      }),
    )
    vi.stubGlobal('fetch', send)
    try {
      await emailWorker.email(
        { to: mailbox, from, rawSize: raw.length, raw: new Blob([raw]).stream() },
        { HOURMERE_INGRESS_URL: url, CALENDAR_REPLY_INGRESS_SECRET: currentSecret },
        {},
      )
      expect(send).toHaveBeenCalledTimes(1)
      expect((await send.mock.results[0]?.value)?.status).toBe(202)
      const id = send.mock.calls[0]?.[0].headers.get('Hourmere-Inbound-Delivery-Id')
      const row = await receipt(id ?? '')
      if (!row?.encrypted_payload) throw new Error('Missing delivery')
      const aad = `calendar-reply-spool:v1:${row.delivery_key.toString('hex')}`
      expect(JSON.parse(decryptCredential(encryptionKey, aad, row.encrypted_payload))).toEqual({
        bodyBase64: raw.toString('base64'),
        envelopeTo: mailbox,
        envelopeFrom: from,
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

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

  it.each([
    'support',
    'rsvp+abcdefghijklmnopqrst234567',
    'book.me+abcdefghijklmnopqrst23456',
    'book.me+abcdefghijklmnopqrst234567a',
    'book.me+abcdefghijklmnopqrst234568',
    '"book.me+abcdefghijklmnopqrst234567"',
  ])('acknowledges %s without retaining mail or scheduling work', async (local) => {
    const server = app({ localPart: 'Book.Me' })
    const id = 'junk-alias'
    const headers = signedHeaders(id, { to: `${local}@replies.example.test` })
    await expectResponse(await post(server, headers), 202, {})
    const first = await receipt(id)
    expect(first).toMatchObject({
      outcome: 202,
      processing_outcome: 'ineligible',
      encrypted_payload: null,
      next_attempt_at: null,
      attempt_count: 0,
    })
    const to = mailbox.replace('Rsvp', 'BOOK.me')
    await expectResponse(await post(server, signedHeaders(id, { to })), 202, {})
    expect(await receipt(id)).toEqual(first)
    await expectResponse(await post(server, signedHeaders('valid-alias', { to })), 202, {})
    expect((await receipt('valid-alias'))?.encrypted_payload).toBeInstanceOf(Buffer)
  })

  it('admits only one contender for the last row and keeps replays and junk out of quota', async () => {
    const server = app({ maxPendingRows: 1 })
    const [left, right] = await Promise.all([
      post(server, signedHeaders('left')),
      post(server, signedHeaders('right')),
    ])
    const accepted = left.status === 202 ? 'left' : 'right'
    const deferred = left.status === 202 ? 'right' : 'left'
    await expectResponse(left.status === 202 ? left : right, 202, {})
    await expectResponse(left.status === 202 ? right : left, 503, { error: 'service_unavailable' })
    expect(await receipt(deferred)).toBeUndefined()
    const first = await receipt(accepted)
    expect(first?.encrypted_payload).toBeInstanceOf(Buffer)
    await expectResponse(await post(server, signedHeaders(accepted)), 202, {})
    expect(await receipt(accepted)).toEqual(first)
    await expectResponse(
      await post(server, signedHeaders('junk', { to: 'other@replies.example.test' })),
      202,
      {},
    )
    expect(await receipt('junk')).toMatchObject({ processing_outcome: 'ineligible' })
    await expectResponse(await post(app({ maxPendingRows: 2 }), signedHeaders(deferred)), 202, {})
  })

  it('counts encrypted payload bytes and admits a retry exactly at capacity', async () => {
    await expectResponse(await post(app(), signedHeaders('first')), 202, {})
    const payload = (await receipt('first'))?.encrypted_payload
    if (!payload) throw new Error('Missing first delivery')
    const limit = 2 * payload.length
    const headers = signedHeaders('next')
    await expectResponse(await post(app({ maxPendingBytes: limit - 1 }), headers), 503, {
      error: 'service_unavailable',
    })
    expect(await receipt('next')).toBeUndefined()
    await expectResponse(await post(app({ maxPendingBytes: limit }), headers), 202, {})
    expect((await receipt('next'))?.encrypted_payload?.length).toBe(payload.length)
  })

  it('resumes on an old web replica with the current generation after disable and re-enable', async () => {
    const server = app()
    const old = generation
    const id = 'reenabled'
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await setCalendarReplyEnablement(db, false)
      await expectResponse(await post(server, signedHeaders(id)), 503, {
        error: 'service_unavailable',
      })
      expect(await receipt(id)).toBeUndefined()
      expect(warn).not.toHaveBeenCalled()

      generation = await setCalendarReplyEnablement(db, true)
      expect(generation).not.toBe(old)
      await expectResponse(await post(server, signedHeaders(id)), 202, {})
      expect((await receipt(id))?.enablement_generation).toBe(generation)
      await expectResponse(await post(server, signedHeaders('another')), 202, {})
      expect(warn.mock.calls).toEqual([
        ['Calendar reply ingress is using a newer enablement generation than at startup'],
      ])
    } finally {
      warn.mockRestore()
      generation = await setCalendarReplyEnablement(db, true)
    }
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

  it.each([envelopeHeader, 'Hourmere-Envelope-From'])(
    'rejects non-ASCII %s before verifying the signature',
    async (field) => {
      const id = `non-ascii-${field}`
      const headers = signedHeaders(id)
      // The changed address no longer matches the signature. Field validation wins.
      headers.set(field, 'caf\u00e9@replies.example.test')
      await expectResponse(await post(app(), headers), 400, { error: 'invalid_request' })
      expect(await receipt(id)).toBeUndefined()
    },
  )

  it.each(['to', 'from'] as const)(
    'rejects signed envelope %s containing an injected header continuation',
    async (field) => {
      const id = `envelope-injection-${field}`
      // Model a folded header after transport unfolding. Sign the exact field so
      // signature verification alone cannot prevent the injected content from spooling.
      const injected = `${mailbox}\tBcc: copy@replies.example.test`
      await expectResponse(await post(app(), signedHeaders(id, { [field]: injected })), 400, {
        error: 'invalid_request',
      })
      expect(await receipt(id)).toMatchObject({ outcome: 400, encrypted_payload: null })
    },
  )

  it('accepts a case-insensitive message/rfc822 media type with parameters', async () => {
    const id = 'content-type-parameters'
    const headers = signedHeaders(id)
    headers.set('Content-Type', 'Message/RFC822 ; name="reply.eml"')
    await expectResponse(await post(app(), headers), 202, {})
    expect(await receipt(id)).toMatchObject({ outcome: 202 })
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
    await expectResponse(
      await post(app(), headers, undefined, { rawHeaders: [...raw, ...repeated.flat()] }),
      400,
      { error: 'invalid_request' },
    )
    await expectResponse(
      await post(app(), headers, undefined, {
        rawHeaders: [...raw, 'Hourmere-Inbound-Delivery-Id', id],
      }),
      400,
      { error: 'invalid_request' },
    )
  })

  it('charges 400, 401 and both kinds of 413 to the trusted client IP failure limit', async () => {
    let now = time
    const server = app({ maxBytes: raw.length, now: () => now })
    const id = 'limited-delivery'
    const malformed = signedHeaders(id)
    malformed.set('Content-Type', 'text/plain')
    const unauthorized = signedHeaders(id)
    unauthorized.delete(signatureHeader)
    const declaredTooLarge = signedHeaders(id)
    declaredTooLarge.set('Content-Length', String(raw.length + 1))
    const streamedTooLarge = signedHeaders(id)
    const oversized = Buffer.concat([raw, Buffer.from('x')])

    const fromClient = (
      original: Headers,
      body: Buffer | ReadableStream<Uint8Array> = raw,
      forwarded = '198.51.100.1, 203.0.113.11',
      peer = '192.0.2.1',
    ) => {
      const headers = new Headers(original)
      headers.set('X-Forwarded-For', forwarded)
      return post(server, headers, body, { peer })
    }
    for (let i = 0; i < 30; i++) {
      expect((await fromClient(malformed)).status).toBe(400)
      expect((await fromClient(unauthorized)).status).toBe(401)
      expect((await fromClient(declaredTooLarge)).status).toBe(413)
      expect((await fromClient(streamedTooLarge, oversized)).status).toBe(413)
    }

    const refused = await fromClient(unauthorized, raw, '198.51.100.2, 203.0.113.11')
    await expectResponse(refused, 429, { error: 'rate_limited' })
    expect(refused.headers.get('Retry-After')).toBe('60')
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      controller.enqueue(raw)
      controller.close()
    })
    const body = new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 })
    const refusedStream = await fromClient(unauthorized, body)
    expect(pull).not.toHaveBeenCalled()
    await expectResponse(refusedStream, 429, { error: 'rate_limited' })
    expect(refusedStream.headers.get('Retry-After')).toBe('60')
    expect((await fromClient(unauthorized, raw, '203.0.113.12')).status).toBe(401)
    expect((await fromClient(unauthorized, raw, '203.0.113.12', '203.0.113.11')).status).toBe(429)
    expect((await fromClient(signedHeaders(id, { secret: 'wrong' }))).status).toBe(429)
    const hugeHeaders = signedHeaders(id)
    hugeHeaders.set('Hourmere-Envelope-Test', 'x'.repeat(8192))
    expect((await fromClient(hugeHeaders)).status).toBe(429)
    expect((await fromClient(signedHeaders(id, { body: oversized }), oversized)).status).toBe(429)
    expect(await receipt(id)).toBeUndefined()
    await expectResponse(await fromClient(signedHeaders(id)), 202, {})
    expect((await receipt(id))?.encrypted_payload).toBeInstanceOf(Buffer)
    await expectResponse(
      await fromClient(signedHeaders('rotating', { secret: previousSecret })),
      202,
      {},
    )
    const rejected = signedHeaders('wrong-domain-limited', { to: 'someone@other.test' })
    await expectResponse(await fromClient(rejected), 400, { error: 'invalid_request' })
    await expectResponse(await fromClient(signedHeaders('wrong-domain-limited')), 400, {
      error: 'invalid_request',
    })
    expect((await fromClient(unauthorized)).status).toBe(429)
    now += 60_000
    await expectResponse(await fromClient(signedHeaders(id)), 202, {})
    expect((await fromClient(unauthorized)).status).toBe(401)
  })

  it('refunds verified probation reads and refuses exhausted IPs before pulling any body', async () => {
    let now = time
    const server = app({ now: () => now })
    const peer = '203.0.113.15'
    const invalid = signedHeaders('missing')
    invalid.delete(signatureHeader)
    for (let i = 0; i < 120; i++) {
      expect((await post(server, invalid, raw, { peer })).status).toBe(401)
    }
    const wrong = signedHeaders('bad-key', { secret: 'wrong' })
    for (let i = 0; i < 19; i++) {
      expect((await post(server, wrong, raw, { peer })).status).toBe(429)
    }

    // One place remains. Neither signing key should consume it permanently.
    for (const [id, secret] of [
      ['old', previousSecret],
      ['new', currentSecret],
    ] as const) {
      await expectResponse(
        await post(server, signedHeaders(id, { secret }), raw, { peer }),
        202,
        {},
      )
      expect((await receipt(id))?.encrypted_payload).toBeInstanceOf(Buffer)
    }
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      controller.enqueue(raw)
      controller.close()
    })
    const stream = () => new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 })
    expect((await post(server, wrong, stream(), { peer })).status).toBe(429)
    expect(pull).toHaveBeenCalledTimes(1)
    pull.mockClear()
    now += 1_000
    const exhausted = await post(server, wrong, stream(), { peer })
    await expectResponse(exhausted, 429, { error: 'rate_limited' })
    expect(exhausted.headers.get('Retry-After')).toBe('59')
    expect(pull).not.toHaveBeenCalled()
    expect(await receipt('bad-key')).toBeUndefined()
    expect((await post(server, wrong, raw, { peer: '203.0.113.16' })).status).toBe(401)
    now += 59_000
    expect((await post(server, wrong, stream(), { peer })).status).toBe(401)
    expect(pull).toHaveBeenCalledTimes(1)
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
