import '@hono/zod-openapi'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { ApiKeyScope, Principal } from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import {
  createEventType,
  createPublicTeamBookingSeries,
  DomainError,
  MAX_PAGE_SIZE,
  MAX_RECURRING_OCCURRENCES,
  previewPublicTeamBookingSeries,
} from '@hourmere/scheduling'
import {
  createFixtures,
  createTestTeam,
  createTestUser,
  testContext,
} from '@hourmere/scheduling/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import { BookingSeriesDetail, BookingSeriesPage, bookingRoutes } from './bookings.ts'
import { openApiDocument, productApp, responseAndRequestStrictness } from './test-app.ts'

const serverUrl = process.env.DATABASE_URL
const now = () => Temporal.Instant.from('2027-03-01T00:00:00Z')
const listPath = '/api/v1/booking-series'
const managePath = `${listPath}/manage`
const hostPath = `${listPath}/{id}`
const seriesHeader = (token: string) => ({ 'X-Series-Manage-Token': token })
const tokenDigest = (token: string) => createHash('sha256').update(token).digest()
const booker = { name: 'Series booker', email: 'booker@example.test', timeZone: 'UTC' }
const guest = { name: 'Series guest', email: 'guest@example.test' }

async function expectNotFound(response: Response) {
  expect(response.status).toBe(404)
  expect(await response.json()).toEqual({ error: 'series_not_found' })
}

it('publishes all read operations, bounds, and the private manage header', async () => {
  const db = {} as Db
  const doc = await openApiDocument(productApp(db, undefined, [bookingRoutes({ db })]))
  expect(doc.paths[listPath]?.get).toMatchObject({
    operationId: 'listBookingSeries',
    security: [{ apiKey: [] }, { session: [] }],
    parameters: expect.arrayContaining([
      expect.objectContaining({
        name: 'limit',
        in: 'query',
        schema: expect.objectContaining({ minimum: 1, maximum: MAX_PAGE_SIZE }),
      }),
      expect.objectContaining({ name: 'after', in: 'query' }),
    ]),
  })
  expect(doc.paths[hostPath]?.get).toMatchObject({
    operationId: 'getHostBookingSeries',
    security: [{ apiKey: [] }, { session: [] }],
  })
  expect(doc.paths[managePath]?.get).toMatchObject({
    operationId: 'getManagedBookingSeries',
    security: [{}, { apiKey: [] }],
    parameters: [expect.objectContaining({ name: 'x-series-manage-token', in: 'header' })],
    responses: {
      401: { description: expect.any(String) },
      403: { description: expect.stringContaining('insufficient_scope') },
      404: { description: expect.stringContaining('series_not_found') },
      429: { headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } } },
    },
  })
  expect(doc.components.schemas.BookingSeriesDetail?.allOf).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        properties: expect.objectContaining({
          occurrences: expect.objectContaining({ maxItems: MAX_RECURRING_OCCURRENCES }),
        }),
      }),
    ]),
  )
  expect(responseAndRequestStrictness(doc, [listPath, hostPath, managePath])).toEqual({
    closedResponses: [],
    openRequests: [],
  })
})

it('charges failed series reads to the existing single-booking manage budget per address', async () => {
  const db = {} as Db
  const app = productApp(db, undefined, [
    bookingRoutes({ db, rateLimits: { manage: { limit: 1, windowSeconds: 60 } } }),
  ])
  const address = (remoteAddress: string) => ({ incoming: { socket: { remoteAddress } } })
  const sameIp = address('192.0.2.19')
  await expectNotFound(await app.request(managePath, undefined, sameIp))
  const throttled = await app.request('/api/v1/bookings/manage', undefined, sameIp)
  expect(throttled.status).toBe(429)
  expect(throttled.headers.get('retry-after')).toMatch(/^\d+$/)
  expect(await throttled.json()).toEqual({ error: 'rate_limited' })
  await expectNotFound(await app.request(managePath, undefined, address('192.0.2.20')))
})

it.each([
  ['GET', managePath, 'series_not_found'],
  ['GET', '/api/v1/bookings/manage?ordinal=1', 'booking_not_found'],
  ['GET', '/api/v1/bookings/manage/slots?ordinal=1', 'booking_not_found'],
  ['POST', '/api/v1/bookings/manage/cancel', 'booking_not_found'],
  ['POST', '/api/v1/bookings/manage/reschedule', 'booking_not_found'],
  ['HEAD', '/api/v1/bookings/manage?ordinal=1', 'booking_not_found'],
])(
  'keeps the capability out of diagnostics and the response for %s %s',
  async (method, path, code) => {
    const db = {} as Db
    const token = randomBytes(32).toString('base64url')
    const app = createApp({
      checkDb: async () => {},
      authHandler: async () => new Response(null, { status: 404 }),
      resolveCaller: async (headers) => {
        const capability = headers.get('x-series-manage-token')
        throw new DomainError('not_found', code, `Detail ${capability}`, {
          cause: new Error(`Diagnostic ${capability}`),
        })
      },
      publicUrl: 'https://app.example.test',
      routes: [bookingRoutes({ db })],
    })
    const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => {})
    const requestLogs = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const response = await app.request(path === managePath ? `${path}?token=${token}` : path, {
        method,
        headers: { ...seriesHeader(token), authorization: 'Bearer synthetic-key' },
      })
      expect(response.status).toBe(404)
      const body = await response.text()
      expect(body.includes(token)).toBe(false)
      if (method === 'HEAD') expect(body).toBe('')
      else
        expect(JSON.parse(body)).toEqual(
          code === 'booking_not_found'
            ? { error: code, message: 'No such booking' }
            : { error: code },
        )
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('referrer-policy')).toBe('no-referrer')
      expect(JSON.stringify([diagnostics.mock.calls, requestLogs.mock.calls]).includes(token)).toBe(
        false,
      )
      expect(diagnostics).toHaveBeenCalledWith(
        expect.stringContaining('series manage request failed'),
      )
    } finally {
      diagnostics.mockRestore()
      requestLogs.mockRestore()
    }
  },
)

describe.skipIf(!serverUrl)('booking series reads on PostgreSQL', () => {
  let owned: TestDatabase
  let db: Db

  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string, undefined, { tag: 'series_read_rest' })
    db = createDb(owned.pool)
  })

  afterAll(async () => {
    await owned?.drop()
  })

  it('serves bounded host and booker/guest capability reads with admission hard-off', async () => {
    const owner = await createTestUser(db)
    const nonHost = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: nonHost, role: 'admin' },
    ])
    const host = team.as(owner)
    await createFixtures(db).schedule(owner.id, { timeZone: 'UTC' })
    const enabled = { ...testContext(db, host, now), recurringBookingsEnabled: true }
    const event = await createEventType(enabled, {
      slug: 'series-read',
      title: 'Series read fixture',
      durationMinutes: 30,
      allowGuests: true,
      recurrence: { timeZone: 'UTC', allowedPatterns: ['weekly'], maxOccurrences: 2 },
    })
    const create = async (hour: string) => {
      const input = {
        handle: host.organization.slug,
        slug: event.slug,
        firstLocalStart: `2027-03-02T${hour}:00:00+00:00`,
        rule: { pattern: 'weekly', count: 2 },
      }
      const expectedPreview = await previewPublicTeamBookingSeries(enabled, input)
      return createPublicTeamBookingSeries(
        enabled,
        {
          ...input,
          expectedPreview,
          idempotencyKey: randomUUID(),
          invitee: booker,
          guests: [guest],
        },
        { actorDigest: tokenDigest('series read actor'), recurringBookingsEnabled: true },
      )
    }
    const first = await create('09')
    const second = await create('10')
    const root = first.occurrences[0]
    if (!root || !first.manageToken) throw new Error('Series fixture did not create a capability')
    const { id: recipientId } = await db
      .selectFrom('booking_attendees')
      .select('id')
      .where('booking_id', '=', root.bookingId)
      .where('email', '=', guest.email)
      .executeTakeFirstOrThrow()
    const guestToken = randomBytes(32).toString('base64url')
    await db
      .insertInto('booking_series_notifications')
      .values({
        organization_id: team.id,
        series_id: first.seriesId,
        recipient_role: 'guest',
        recipient_id: recipientId,
        kind: 'confirmation',
        row_type: 'receipt',
        sequence: 1,
        outcome: 'delivered',
        sent_at: now().toString(),
        capability_scope: 'read',
        manage_token_hash: tokenDigest(guestToken),
        reported_ordinals: [1, 2],
        reported_link_states: ['no_conference', 'no_conference'],
      })
      .execute()

    const principals = new Map<string, Principal>()
    const bearer = (principal: Principal, apiKeyScope: ApiKeyScope = 'bookings') => {
      const key = randomUUID()
      principals.set(key, { ...principal, kind: 'api_key', apiKeyScope, apiKeyId: randomUUID() })
      return { authorization: `Bearer ${key}` }
    }
    const app = productApp(db, principals, [bookingRoutes({ db, now })])
    const ownerKey = bearer(host)
    const get = (path: string, headers?: Record<string, string>) => app.request(path, { headers })

    expect((await get(listPath)).status).toBe(401)
    const ordered = [first.seriesId, second.seriesId].sort().reverse()
    const page = BookingSeriesPage.parse(await (await get(`${listPath}?limit=1`, ownerKey)).json())
    expect(page.data.map(({ seriesId }) => seriesId)).toEqual([ordered[0]])
    expect(page.nextAfter).toBe(ordered[0])
    const nextPage = BookingSeriesPage.parse(
      await (await get(`${listPath}?limit=1&after=${page.nextAfter}`, ownerKey)).json(),
    )
    expect(nextPage.data.map(({ seriesId }) => seriesId)).toEqual([ordered[1]])
    expect(nextPage.nextAfter).toBeNull()
    const bounded = await get(`${listPath}?limit=${MAX_PAGE_SIZE + 1}`, ownerKey)
    expect(bounded.status).toBe(400)

    const detailPath = `${listPath}/${first.seriesId}`
    const response = await get(detailPath, ownerKey)
    expect(response.status).toBe(200)
    expect(BookingSeriesDetail.parse(await response.json())).toMatchObject({
      seriesId: first.seriesId,
      access: 'host',
      count: 2,
      occurrences: first.occurrences.map(({ id, ordinal, bookingId }) => ({
        id,
        ordinal,
        bookingId,
        linkState: 'none',
      })),
    })
    for (const principal of [team.as(nonHost), owner.principal]) {
      const key = bearer(principal)
      await expectNotFound(await get(detailPath, key))
      expect(await (await get(listPath, key)).json()).toEqual({ data: [], nextAfter: null })
    }
    await expectNotFound(await get(`${listPath}/invalid-id`, ownerKey))
    await expectNotFound(await get(`${listPath}/${randomUUID()}`, ownerKey))

    // Neither a valid key nor a query parameter is a series capability.
    await expectNotFound(await get(managePath, ownerKey))
    await expectNotFound(await get(`${managePath}?token=${first.manageToken}`))
    await expectNotFound(await get(managePath, seriesHeader('invalid-token')))
    await expectNotFound(await get(managePath, seriesHeader(randomBytes(32).toString('base64url'))))
    const invalid = await get(managePath, {
      ...seriesHeader(first.manageToken),
      authorization: 'Bearer invalid',
    })
    expect(invalid.status).toBe(401)
    expect(await invalid.json()).toEqual({ error: 'unauthorized' })

    for (const { token, access, authorization } of [
      { token: first.manageToken, access: 'booker', authorization: {} },
      { token: guestToken, access: 'guest', authorization: {} },
      ...(['read', 'bookings', 'full'] as const).map((scope) => ({
        token: guestToken,
        access: 'guest',
        authorization: bearer(nonHost.principal, scope),
      })),
    ]) {
      const managed = await get(managePath, { ...seriesHeader(token), ...authorization })
      expect(managed.status).toBe(200)
      expect(managed.headers.get('cache-control')).toBe('no-store')
      expect(managed.headers.get('referrer-policy')).toBe('no-referrer')
      const result = await managed.text()
      for (const privateValue of [first.manageToken, guestToken, booker.email, guest.email])
        expect(result.includes(privateValue)).toBe(false)
      expect(BookingSeriesDetail.parse(JSON.parse(result))).toMatchObject({
        seriesId: first.seriesId,
        access,
        count: 2,
      })
    }
  })
})
