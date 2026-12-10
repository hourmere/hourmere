import { randomBytes, randomUUID } from 'node:crypto'
import type { CallerResolver, Principal } from '@hourmere/auth'
import { createDb, type Db, findMailSuppression, recordMailFeedback } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import { MAIL_SUPPRESSIONS_PATH, mailSuppressionAdminRoutes } from './mail-suppressions.ts'
import { openApiDocument } from './test-app.ts'

const token = randomBytes(32).toString('hex')
const hashSecret = 'synthetic-mail-feedback-hash-secret'
const operatorHeaders = { authorization: `Bearer ${token}` }
const productKey = `hm_${randomUUID()}`
const oauthToken = randomUUID()
const productSession = 'hourmere_test_session=owner'
const owner: Extract<Principal, { kind: 'session' }> = {
  kind: 'session',
  sessionId: randomUUID(),
  user: { id: randomUUID(), name: 'Team owner', email: 'owner@example.test' },
  organization: { id: randomUUID(), name: 'Team', slug: 'team', personal: false },
}

const resolveCaller: CallerResolver = async (headers) => {
  const auth = headers.get('authorization')
  if (auth === `Bearer ${productKey}`)
    return {
      ok: true,
      principal: { ...owner, kind: 'api_key', apiKeyId: randomUUID(), apiKeyScope: 'full' },
      setCookie: [],
    }
  if (auth === `Bearer ${oauthToken}`)
    return {
      ok: true,
      principal: {
        ...owner,
        kind: 'oauth',
        oauthConsentId: randomUUID(),
        clientId: 'synthetic-client',
        scopes: ['mcp:tools'],
      },
      setCookie: [],
    }
  if (!auth && headers.get('cookie') === productSession)
    return { ok: true, principal: owner, setCookie: [] }
  return { ok: false, error: 'unauthorized', setCookie: [] }
}

function composition({ db = {} as Db, adminToken }: { db?: Db; adminToken?: string } = {}) {
  return createApp({
    checkDb: async () => {},
    publicUrl: 'https://hourmere.example.test',
    authHandler: async () => new Response(null, { status: 404 }),
    resolveCaller,
    routes: [
      mailSuppressionAdminRoutes({
        db,
        credentials: adminToken
          ? { token: adminToken, recipientHashSecret: hashSecret }
          : undefined,
      }),
    ],
  })
}

describe('the instance-operator credential boundary', () => {
  it('answers 404 when disabled before examining credentials or fields', async () => {
    const app = composition()
    expect(
      (await app.request(`${MAIL_SUPPRESSIONS_PATH}?limit=broken`, { headers: operatorHeaders }))
        .status,
    ).toBe(404)
    expect(
      (
        await app.request(`${MAIL_SUPPRESSIONS_PATH}/invalid`, {
          method: 'DELETE',
          headers: operatorHeaders,
        })
      ).status,
    ).toBe(404)
  })

  it.each([
    ['anonymous', {}],
    ['product session', { cookie: productSession }],
    ['full API key', { authorization: `Bearer ${productKey}` }],
    ['MCP OAuth grant', { authorization: `Bearer ${oauthToken}` }],
    [
      'wrong operator token with a product session',
      { authorization: `Bearer ${'x'.repeat(64)}`, cookie: productSession },
    ],
  ])('denies %s before validation or data access', async (_name, headers) => {
    const app = composition({ adminToken: token })
    for (const [method, path] of [
      ['GET', `${MAIL_SUPPRESSIONS_PATH}?limit=broken`],
      ['DELETE', `${MAIL_SUPPRESSIONS_PATH}/invalid`],
    ]) {
      const res = await app.request(path ?? '', { method, headers })
      expect(res.status).toBe(401)
      expect(res.headers.get('Cache-Control')).toBe('no-store')
      expect(await res.json()).toEqual({ error: 'unauthorized' })
    }
  })

  it('documents operator security and omits invalid recipient paths from logs', async () => {
    const app = composition({ adminToken: token })
    const doc = await openApiDocument(app)
    expect(doc.paths[MAIL_SUPPRESSIONS_PATH]?.get?.security).toEqual([
      { mailSuppressionOperator: [] },
    ])
    expect(doc.paths[`${MAIL_SUPPRESSIONS_PATH}/{id}`]?.delete?.security).toEqual([
      { mailSuppressionOperator: [] },
    ])
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const recipient = 'private-target@example.test'
      const res = await app.request(`${MAIL_SUPPRESSIONS_PATH}/${recipient}`, {
        method: 'DELETE',
        headers: operatorHeaders,
      })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'invalid_request' })
      expect(log).toHaveBeenCalledWith(`--> DELETE ${MAIL_SUPPRESSIONS_PATH} 400`)
      expect(log.mock.calls.flat().join(' ')).not.toContain(recipient)
    } finally {
      log.mockRestore()
    }
  })
})

const databaseUrl = process.env.DATABASE_URL
describe.skipIf(!databaseUrl)('operator suppression administration with real Postgres', () => {
  let database: TestDatabase
  let db: Db

  beforeAll(async () => {
    database = await createTestDatabase(databaseUrl as string)
    db = createDb(database.pool)
  })
  afterAll(async () => database?.drop())

  it('pages through private entries and removes only the requested suppression', async () => {
    const now = new Date()
    const hardBounce = 'bounced@example.test'
    const complaint = 'complained@example.test'
    await recordMailFeedback(db, {
      requestId: randomUUID(),
      receivedAt: now,
      secret: hashSecret,
      events: [
        {
          providerEventId: randomUUID(),
          recipient: hardBounce,
          type: 'hard_bounce',
          occurredAt: now,
          reason: 'bad-mailbox',
        },
        {
          providerEventId: randomUUID(),
          recipient: complaint,
          type: 'complaint',
          occurredAt: now,
          reason: null,
        },
      ],
    })
    const app = composition({ db, adminToken: token })
    const first = await app.request(`${MAIL_SUPPRESSIONS_PATH}?limit=1`, {
      headers: operatorHeaders,
    })
    expect(first.status).toBe(200)
    expect(first.headers.get('Cache-Control')).toBe('no-store')
    expect(first.headers.get('Referrer-Policy')).toBe('no-referrer')
    const page = (await first.json()) as {
      suppressions: { id: string; recipient: string; reason: string }[]
      nextCursor: string
    }
    expect(page.suppressions).toHaveLength(1)
    expect(page.nextCursor).toBe(page.suppressions[0]?.id)
    const second = await app.request(
      `${MAIL_SUPPRESSIONS_PATH}?limit=1&cursor=${page.nextCursor}`,
      {
        headers: operatorHeaders,
      },
    )
    expect(second.status).toBe(200)
    const finalPage = (await second.json()) as typeof page
    expect(finalPage.nextCursor).toBeNull()
    const entries = [...page.suppressions, ...finalPage.suppressions]
    expect(entries).toEqual(
      expect.arrayContaining([
        {
          id: expect.any(String),
          recipient: hardBounce,
          reason: 'mail_hard_bounce',
          suppressedAt: now.toISOString(),
        },
        {
          id: expect.any(String),
          recipient: complaint,
          reason: 'mail_complaint',
          suppressedAt: now.toISOString(),
        },
      ]),
    )

    const target = entries.find(({ recipient }) => recipient === hardBounce)
    expect(target).toBeDefined()
    const path = `${MAIL_SUPPRESSIONS_PATH}/${target?.id}`
    expect(
      (await app.request(path, { method: 'DELETE', headers: { cookie: productSession } })).status,
    ).toBe(401)
    expect(await findMailSuppression(db, hardBounce)).toBe('mail_hard_bounce')
    expect((await app.request(path, { method: 'DELETE', headers: operatorHeaders })).status).toBe(
      204,
    )
    expect(await findMailSuppression(db, hardBounce)).toBeUndefined()
    expect(await findMailSuppression(db, complaint)).toBe('mail_complaint')
    expect((await app.request(path, { method: 'DELETE', headers: operatorHeaders })).status).toBe(
      404,
    )
  })
})
