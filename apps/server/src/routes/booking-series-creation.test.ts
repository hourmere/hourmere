import '@hono/zod-openapi'
import { createHash, randomUUID } from 'node:crypto'
import type { ApiKeyScope, Principal } from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createEventType } from '@hourmere/scheduling'
import {
  createFixtures,
  createTestTeam,
  createTestUser,
  testContext,
} from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  BookingSeriesCreation,
  BookingSeriesPreview,
  type PublicRoutesDeps,
  publicRoutes,
} from './public.ts'
import { openApiDocument, productApp, responseAndRequestStrictness } from './test-app.ts'

const bootstrap = process.env.DATABASE_URL
const now = () => Temporal.Instant.from('2027-03-01T00:00:00Z')
const invitee = { name: 'Series booker fixture', email: 'Booker@example.test', timeZone: 'UTC' }
const guests = [{ name: 'Series guest fixture', email: 'Guest@example.test' }]
const request = (hour = '09') => ({
  firstLocalStart: `2027-03-02T${hour}:00:00+00:00`,
  rule: { pattern: 'weekly', count: 2 },
  durationMinutes: 30,
})
const creationPaths = [
  ['/api/v1/public/{handle}/{slug}/booking-series', 'createPublicBookingSeries'],
  ['/api/v1/public/teams/{handle}/{slug}/booking-series', 'createPublicTeamBookingSeries'],
] as const

const post = (
  app: ReturnType<typeof productApp>,
  path: string,
  input: object,
  headers: Record<string, string> = {},
  address?: string,
) =>
  app.request(
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(input),
    },
    address ? { incoming: { socket: { remoteAddress: address } } } : undefined,
  )

async function refusal(response: Response, status: number, error: string) {
  expect(response.status).toBe(status)
  expect(await response.json()).toEqual({ error })
}

it('publishes both series creation operations with a required request key and open responses', async () => {
  const db = {} as Db
  const doc = await openApiDocument(productApp(db, undefined, [publicRoutes({ db })]))
  for (const [path, operationId] of creationPaths) {
    expect(doc.paths[path]?.post).toMatchObject({
      operationId,
      security: [{}, { apiKey: [] }],
      parameters: expect.arrayContaining([
        expect.objectContaining({ name: 'idempotency-key', in: 'header', required: true }),
      ]),
      responses: {
        200: { description: expect.stringContaining('replay') },
        201: { description: expect.stringContaining('booker') },
        400: { description: expect.stringContaining('recurrence_not_supported') },
        401: { description: expect.any(String) },
        403: { description: expect.any(String) },
        409: { description: expect.stringContaining('series_changed') },
        413: { description: expect.any(String) },
        429: {
          description: expect.any(String),
          headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
        },
        503: { description: expect.stringContaining('series_check_unavailable') },
      },
    })
  }
  expect(
    responseAndRequestStrictness(
      doc,
      creationPaths.map(([path]) => path),
    ),
  ).toEqual({ closedResponses: [], openRequests: [] })
})

describe.skipIf(!bootstrap)('public booking series creation', () => {
  let owned: TestDatabase
  let db: Db
  let fixtures: ReturnType<typeof createFixtures>
  const principals = new Map<string, Principal>()

  beforeAll(async () => {
    owned = await createTestDatabase(bootstrap as string)
    db = createDb(owned.pool)
    fixtures = createFixtures(db)
    await sql`create table series_test_mail_intents (booking_id uuid not null)`.execute(db)
  })

  afterAll(async () => {
    await owned?.drop()
  })

  const appWith = (options: Partial<PublicRoutesDeps> = {}) =>
    productApp(db, principals, [
      publicRoutes({
        db,
        now,
        seriesAdmissionSecret: 'synthetic-series-admission-fixture',
        recurringBookingsEnabled: true,
        ...options,
      }),
    ])

  async function setup(team = false) {
    const owner = await createTestUser(db)
    const organization = team ? await createTestTeam(db, [{ user: owner, role: 'owner' }]) : null
    const principal = organization?.as(owner) ?? owner.principal
    const handle = `${team ? 'Research' : 'host'}-${randomUUID().slice(0, 8)}`
    if (organization) {
      await db
        .updateTable('auth.organization')
        .set({ slug: handle })
        .where('id', '=', organization.id)
        .execute()
    } else {
      await db
        .insertInto('profiles')
        .values({ user_id: owner.id, handle, time_zone: 'UTC' })
        .execute()
    }
    await fixtures.schedule(owner.id, {
      timeZone: 'UTC',
      weeklyHours: { tuesday: [{ start: '09:00', end: '17:00' }] },
    })
    const event = await createEventType(
      { ...testContext(db, principal, now), recurringBookingsEnabled: true },
      {
        slug: 'hidden-series',
        title: 'Unlisted event',
        durationMinutes: 30,
        isHidden: true,
        allowGuests: true,
        recurrence: { timeZone: 'UTC', allowedPatterns: ['weekly'], maxOccurrences: 4 },
      },
    )
    const path = `/api/v1/public/${team ? 'teams/' : ''}${handle}/${event.slug}`
    return {
      owner,
      path,
      event,
      preview: `${path}/series-preview`,
      create: `${path}/booking-series`,
    }
  }

  async function input(app: ReturnType<typeof productApp>, previewPath: string, hour?: string) {
    const rule = request(hour)
    const preview = await post(app, previewPath, rule)
    expect(preview.status).toBe(200)
    const expectedPreview = BookingSeriesPreview.parse(await preview.json())
    expect(expectedPreview.canBook).toBe(true)
    return { ...rule, expectedPreview, invitee, guests }
  }

  async function counts() {
    const { rows } = await sql`
      select (select count(*) from bookings) as bookings,
        (select count(*) from booking_series) as series,
        (select count(*) from booking_series_occurrences) as occurrences,
        (select count(*) from booking_series_admissions) as admissions,
        (select count(*) from booking_series_receipts) as receipts,
        (select count(*) from booking_series_notifications) as series_mail,
        (select count(*) from series_test_mail_intents) as member_mail
    `.execute(db)
    return rows[0]
  }

  const newKey = () => ({ 'idempotency-key': randomUUID() })
  const bearer = (principal: Principal, apiKeyScope: ApiKeyScope) => {
    const token = randomUUID()
    principals.set(token, { ...principal, kind: 'api_key', apiKeyId: randomUUID(), apiKeyScope })
    return { authorization: `Bearer ${token}` }
  }

  it.each(['personal', 'team'])(
    'books the exact preview for a hidden %s event and redacts capabilities on replay, also while off',
    async (mode) => {
      const { path, create, preview } = await setup(mode === 'team')
      const notify = vi.fn(async () => {})
      const enabled = appWith({ notify })
      const disabled = appWith({ recurringBookingsEnabled: undefined, notify })
      const body = await input(enabled, preview)
      const key = newKey()
      const before = await counts()
      await refusal(await post(disabled, create, body, key), 400, 'recurrence_not_supported')
      expect(await counts()).toEqual(before)
      expect(notify).not.toHaveBeenCalled()
      if (mode === 'team')
        await refusal(
          await post(enabled, `${path.toLowerCase()}/booking-series`, body, key),
          404,
          'event_type_not_found',
        )

      const created = await post(enabled, create, body, key)
      expect(created.status).toBe(201)
      expect(created.headers.get('cache-control')).toBe('no-store')
      expect(created.headers.get('referrer-policy')).toBe('no-referrer')
      const result = BookingSeriesCreation.parse(await created.clone().json())
      expect(await created.json()).toEqual(result)
      expect(result.replayed).toBe(false)
      expect(result.manageToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(
        result.occurrences.map(({ ordinal, start, end }) => ({
          ordinal,
          start: Temporal.Instant.from(start).toString(),
          end: Temporal.Instant.from(end).toString(),
        })),
      ).toEqual(
        body.expectedPreview.occurrences.map(({ ordinal, start, end }) => ({
          ordinal,
          start,
          end,
        })),
      )
      const persisted = await db
        .selectFrom('booking_series')
        .select('manage_token_hash')
        .where('id', '=', result.seriesId)
        .executeTakeFirstOrThrow()
      expect(persisted.manage_token_hash).toEqual(
        createHash('sha256')
          .update(result.manageToken as string)
          .digest(),
      )
      const bookingIds = result.occurrences.map(({ bookingId }) => bookingId)
      expect(
        await db
          .selectFrom('bookings')
          .select('manage_token_hash')
          .where('id', 'in', bookingIds)
          .execute(),
      ).toEqual(bookingIds.map(() => ({ manage_token_hash: null })))
      expect(notify.mock.calls).toHaveLength(2)
      const afterCreate = await counts()

      const first = result.occurrences[0]
      if (!first) throw new Error('Missing first series occurrence')
      await db
        .updateTable('bookings')
        .set({ status: 'cancelled', cancelled_at: now().toString() })
        .where('id', '=', first.bookingId)
        .execute()
      const transientChanges = {
        ...body,
        expectedPreview: {
          ...body.expectedPreview,
          checkedAt: now().add({ minutes: 1 }).toString(),
          canBook: false,
          occurrences: body.expectedPreview.occurrences.map((occurrence) => ({
            ...occurrence,
            available: false,
            reason: 'unavailable',
            label: 'Different display text',
          })),
        },
      }
      for (const app of [enabled, disabled]) {
        const replay = await post(app, create, transientChanges, key)
        expect(replay.status).toBe(200)
        expect(await replay.json()).toEqual({
          ...result,
          manageToken: null,
          replayed: true,
          occurrences: [{ ...first, status: 'cancelled' }, result.occurrences[1]],
        })
      }
      await refusal(
        await post(enabled, create, { ...body, guests: [] }, key),
        409,
        'idempotency_key_reused',
      )
      await refusal(
        await post(disabled, create, { ...body, guests: [] }, key),
        400,
        'recurrence_not_supported',
      )
      expect(await counts()).toEqual(afterCreate)
      expect(notify.mock.calls).toHaveLength(2)
    },
  )

  it('refuses invalid credentials before replay or admission and binds receipts to their key', async () => {
    const { create, preview, owner } = await setup()
    const enabled = appWith()
    const disabled = appWith({ recurringBookingsEnabled: undefined })
    const body = await input(enabled, preview)
    const key = newKey()
    const read = bearer(owner.principal, 'read')
    const allowed = bearer(owner.principal, 'bookings')
    for (const app of [enabled, disabled]) {
      await refusal(
        await post(app, create, body, { ...key, authorization: 'Bearer invalid-test-key' }),
        401,
        'unauthorized',
      )
      const forbidden = await post(app, create, body, { ...key, ...read })
      expect(forbidden.status).toBe(403)
      expect(await forbidden.json()).toMatchObject({ error: 'insufficient_scope' })
    }
    expect((await post(enabled, create, body, { ...key, ...allowed })).status).toBe(201)
    await refusal(await post(enabled, create, body, key), 409, 'series_unavailable')
    await refusal(
      await post(disabled, create, body, { ...key, ...bearer(owner.principal, 'full') }),
      400,
      'recurrence_not_supported',
    )
    expect((await post(disabled, create, body, { ...key, ...allowed })).status).toBe(200)
  })

  it('charges one request to the shared booking limiter, including for an exact replay', async () => {
    const personal = await setup()
    const team = await setup(true)
    const app = appWith({ rateLimits: { book: { limit: 3, windowSeconds: 60 } } })
    const body = await input(app, personal.preview)
    const teamBody = await input(app, team.preview)
    const key = newKey()
    expect((await post(app, personal.create, body, key)).status).toBe(201)
    expect((await post(app, personal.create, body, key)).status).toBe(200)
    expect((await post(app, team.create, teamBody, newKey())).status).toBe(201)
    const ordinary = await post(app, `${personal.path}/bookings`, {
      invitee,
      start: '2027-03-02T11:00:00Z',
    })
    expect(Number(ordinary.headers.get('retry-after'))).toBeGreaterThan(0)
    await refusal(ordinary, 429, 'rate_limited')
  })

  it('counts only committed admissions per event and canonical client address', async () => {
    const personal = await setup()
    const team = await setup(true)
    const app = appWith({ rateLimits: { book: { limit: 20, windowSeconds: 60 } } })
    const first = await input(app, personal.preview)
    const second = await input(app, personal.preview, '10')
    const third = await input(app, personal.preview, '11')
    const otherEvent = await input(app, team.preview)
    const firstIp = '2001:db8:4::1'
    const sameNetwork = '2001:db8:4::abcd'
    const otherNetwork = '2001:db8:5::1'
    const originalKey = newKey()
    const send = (body: object, headers = newKey(), ip = firstIp) =>
      post(app, personal.create, body, headers, ip)

    await refusal(
      await send({ ...first, expectedPreview: { ...first.expectedPreview, eventRevision: '900' } }),
      409,
      'series_changed',
    )
    expect((await send(first, originalKey)).status).toBe(201)
    await refusal(await send(first), 409, 'series_unavailable')
    expect((await send(second, newKey(), sameNetwork)).status).toBe(201)
    expect((await send(first, originalKey, sameNetwork)).status).toBe(200)
    const capped = await post(
      app,
      personal.create,
      third,
      { ...newKey(), 'x-forwarded-for': otherNetwork },
      sameNetwork,
    )
    expect(Number(capped.headers.get('retry-after'))).toBeGreaterThan(0)
    await refusal(capped, 429, 'rate_limited')

    expect((await post(app, team.create, otherEvent, newKey(), sameNetwork)).status).toBe(201)
    expect((await send(third, newKey(), otherNetwork)).status).toBe(201)
    const admissions = await db
      .selectFrom('booking_series_admissions')
      .select('actor_digest')
      .where('event_type_id', '=', personal.event.id)
      .execute()
    expect(admissions).toHaveLength(3)
    expect(new Set(admissions.map(({ actor_digest }) => actor_digest.toString('hex'))).size).toBe(2)
  })

  it('maps invalid input and availability failures without a booking or mail intent', async () => {
    const { create, preview, owner } = await setup()
    const notify = vi.fn(async () => {})
    const app = appWith({ notify })
    const body = await input(app, preview)
    const before = await counts()
    await refusal(await post(app, create, body), 400, 'invalid_idempotency_key')
    await refusal(
      await post(app, create, { ...body, rule: { pattern: 'weekly', count: 13 } }, newKey()),
      400,
      'invalid_recurrence',
    )
    for (const [timeZone, status, error] of [
      ['America/New_York', 409, 'series_changed'],
      ['Unknown/Zone', 400, 'invalid_recurrence'],
    ] as const) {
      await refusal(
        await post(
          app,
          create,
          { ...body, expectedPreview: { ...body.expectedPreview, timeZone } },
          newKey(),
        ),
        status,
        error,
      )
    }
    await refusal(
      await post(app, create, { ...body, waitlistToken: 'synthetic-unused' }, newKey()),
      400,
      'recurrence_not_supported',
    )
    const occurrences = body.expectedPreview.occurrences.map((date) => ({
      ...date,
      offset: '+01:00',
    }))
    await refusal(
      await post(
        app,
        create,
        { ...body, expectedPreview: { ...body.expectedPreview, occurrences } },
        newKey(),
      ),
      409,
      'series_changed',
    )
    const { calendarId } = await fixtures.calendarBusy(owner.id, [], {
      now: now().subtract({ minutes: 11 }),
    })
    await refusal(await post(app, create, body, newKey()), 409, 'calendar_sync_unavailable')
    await db
      .updateTable('calendars')
      .set({ last_synced_at: now().toString() })
      .where('id', '=', calendarId)
      .execute()
    await sql`
      insert into calendar_busy (calendar_id, external_event_id, period)
      select ${calendarId}::uuid, 'dense-fixture-' || n,
             tstzrange('2027-03-02T09:00:00Z', '2027-03-02T09:30:00Z')
      from generate_series(1, 10001) as n
    `.execute(db)
    await refusal(await post(app, create, body, newKey()), 503, 'series_check_unavailable')
    expect(await counts()).toEqual(before)
    expect(notify).not.toHaveBeenCalled()
  })

  it('fails closed when anonymous admission lacks its secret and still serves an exact replay', async () => {
    const { create, preview } = await setup()
    const notify = vi.fn(async () => {})
    const enabled = appWith()
    const missingSecret = appWith({ seriesAdmissionSecret: undefined, notify })
    const disabled = appWith({
      recurringBookingsEnabled: undefined,
      seriesAdmissionSecret: undefined,
      notify,
    })
    const body = await input(enabled, preview)
    const key = newKey()
    const before = await counts()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await refusal(await post(disabled, create, body, key), 400, 'recurrence_not_supported')
      expect(log).not.toHaveBeenCalled()
      await refusal(await post(missingSecret, create, body, key), 503, 'series_check_unavailable')
      expect(log.mock.calls).toEqual([['Series admission requires a trusted actor digest']])
      expect(await counts()).toEqual(before)

      const created = await post(enabled, create, body, key)
      expect(created.status).toBe(201)
      const result = BookingSeriesCreation.parse(await created.json())
      const afterCreate = await counts()
      log.mockClear()
      const replay = await post(missingSecret, create, body, key)
      expect(replay.status).toBe(200)
      expect(await replay.json()).toEqual({ ...result, manageToken: null, replayed: true })
      expect(log).not.toHaveBeenCalled()
      expect(await counts()).toEqual(afterCreate)
      expect(notify).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })

  it('rolls back member mail and bookings after a late enqueue failure without logging contacts', async () => {
    const { create, preview } = await setup()
    const before = await counts()
    let enqueues = 0
    const app = appWith({
      notify: async (trx, event) => {
        await sql`insert into series_test_mail_intents (booking_id) values (${event.bookingId})`.execute(
          trx,
        )
        if (++enqueues === 2)
          throw new Error(`synthetic enqueue failure mentioning ${invitee.email}`)
      },
    })
    const body = await input(app, preview)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await refusal(await post(app, create, body, newKey()), 500, 'internal_error')
      expect(log).toHaveBeenCalledOnce()
      expect(JSON.stringify(log.mock.calls)).not.toContain(invitee.email)
    } finally {
      log.mockRestore()
    }
    expect(enqueues).toBe(2)
    expect(await counts()).toEqual(before)
  })
})
