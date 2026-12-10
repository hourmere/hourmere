import '@hono/zod-openapi'
import { randomUUID } from 'node:crypto'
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type PublicRoutesDeps, publicRoutes } from './public.ts'
import { openApiDocument, productApp, responseAndRequestStrictness } from './test-app.ts'

const bootstrap = process.env.DATABASE_URL
const now = () => Temporal.Instant.from('2027-03-01T00:00:00Z')
const timeZone = 'America/New_York'
const body = {
  firstLocalStart: '2027-03-07T02:30:00-05:00',
  rule: { pattern: 'weekly', count: 3 },
  durationMinutes: 45,
}
const previewPaths = [
  ['/api/v1/public/{handle}/{slug}/series-preview', 'createPublicBookingSeriesPreview'],
  ['/api/v1/public/teams/{handle}/{slug}/series-preview', 'createPublicTeamBookingSeriesPreview'],
] as const
const modes = [
  { name: 'personal', team: false },
  { name: 'team', team: true },
]

const post = (
  app: ReturnType<typeof productApp>,
  path: string,
  input: object = body,
  headers = {},
) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(input),
  })

it('publishes both public preview operations with optional bearer security and open responses', async () => {
  const db = {} as Db
  const doc = await openApiDocument(productApp(db, undefined, [publicRoutes({ db })]))
  for (const [path, operationId] of previewPaths) {
    expect(doc.paths[path]?.post).toMatchObject({
      operationId,
      security: [{}, { apiKey: [] }],
      responses: {
        200: {
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/BookingSeriesPreview' } },
          },
        },
        400: { description: expect.stringContaining('recurrence_not_supported') },
        401: { description: expect.any(String) },
        409: { description: expect.stringContaining('calendar_sync_unavailable') },
        429: { description: expect.any(String) },
        503: { description: expect.stringContaining('series_check_unavailable') },
      },
    })
  }
  expect(
    responseAndRequestStrictness(
      doc,
      previewPaths.map(([path]) => path),
    ),
  ).toEqual({
    closedResponses: [],
    openRequests: [],
  })
})

describe.skipIf(!bootstrap)('public recurring booking previews', () => {
  let owned: TestDatabase
  let db: Db
  let f: ReturnType<typeof createFixtures>
  const principals = new Map<string, Principal>()

  beforeAll(async () => {
    owned = await createTestDatabase(bootstrap as string)
    db = createDb(owned.pool)
    f = createFixtures(db)
  })

  afterAll(async () => {
    await owned?.drop()
  })

  const appWith = (options: Partial<PublicRoutesDeps> = {}) =>
    productApp(db, principals, [
      publicRoutes({ db, now, recurringBookingsEnabled: true, ...options }),
    ])

  async function setup(team: boolean) {
    const owner = await createTestUser(db)
    const organization = team ? await createTestTeam(db, [{ user: owner, role: 'owner' }]) : null
    const principal = organization?.as(owner) ?? owner.principal
    const handle = team
      ? `Research-${randomUUID().slice(0, 8)}`
      : `host-${randomUUID().slice(0, 8)}`
    if (organization) {
      await db
        .updateTable('auth.organization')
        .set({ slug: handle })
        .where('id', '=', organization.id)
        .execute()
    } else {
      await db
        .insertInto('profiles')
        .values({ user_id: owner.id, handle, time_zone: timeZone })
        .execute()
    }
    await f.schedule(owner.id, {
      timeZone,
      weeklyHours: { sunday: [{ start: '00:00', end: '08:00' }] },
    })
    const event = await createEventType(
      { ...testContext(db, principal, now), recurringBookingsEnabled: true },
      {
        slug: 'hidden-intro',
        title: 'Private title',
        durationMinutes: 30,
        allowedDurationsMinutes: [30, 45],
        slotStepMinutes: 30,
        isHidden: true,
        recurrence: { timeZone, allowedPatterns: ['weekly'], maxOccurrences: 6 },
      },
    )
    const directory = `/api/v1/public/${team ? 'teams/' : ''}${handle}`
    const path = `${directory}/${event.slug}`
    return { owner, organization, event, path, directory, preview: `${path}/series-preview` }
  }

  it.each(modes)(
    'returns every date on the hidden direct link and fails closed when its calendar is stale ($name)',
    async ({ team }) => {
      const { owner, organization, event, directory, preview } = await setup(team)
      const { calendarId } = await f.calendarBusy(
        owner.id,
        [['2027-03-21T06:30:00Z', '2027-03-21T07:15:00Z']],
        { now: now() },
      )
      const app = appWith({ teamPublicHomeOrganizationIds: organization ? [organization.id] : [] })

      const catalog = await app.request(directory)
      expect(catalog.status).toBe(200)
      expect(await catalog.json()).toMatchObject({ eventTypes: [] })
      if (team) {
        const wrongCase = `${directory.toLowerCase()}/${event.slug}/series-preview`
        const missing = await post(app, wrongCase)
        expect(missing.status).toBe(404)
        expect(await missing.json()).toMatchObject({ error: 'event_type_not_found' })
      }

      const response = await post(app, preview)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toEqual({
        canBook: false,
        timeZone,
        eventRevision: expect.any(String),
        checkedAt: now().toString(),
        rule: body.rule,
        durationMinutes: body.durationMinutes,
        occurrences: [
          {
            ordinal: 1,
            localStart: '2027-03-07T02:30:00',
            start: '2027-03-07T07:30:00Z',
            end: '2027-03-07T08:15:00Z',
            offset: '-05:00',
            available: true,
          },
          {
            ordinal: 2,
            localStart: '2027-03-14T02:30:00',
            start: null,
            end: null,
            offset: null,
            available: false,
            reason: 'nonexistent_local_time',
          },
          {
            ordinal: 3,
            localStart: '2027-03-21T02:30:00',
            start: '2027-03-21T06:30:00Z',
            end: '2027-03-21T07:15:00Z',
            offset: '-04:00',
            available: false,
            reason: 'unavailable',
          },
        ],
      })
      for (const table of ['bookings', 'booking_series', 'booking_series_admissions'] as const) {
        expect(
          await db
            .selectFrom(table)
            .select('event_type_id')
            .where('event_type_id', '=', event.id)
            .execute(),
        ).toEqual([])
      }

      await db
        .updateTable('calendars')
        .set({ last_synced_at: new Date(now().subtract({ minutes: 11 }).epochMilliseconds) })
        .where('id', '=', calendarId)
        .execute()
      const stale = await post(app, preview)
      expect(stale.status).toBe(409)
      expect(await stale.json()).toEqual({
        error: 'calendar_sync_unavailable',
        message: expect.stringMatching(/^The host calendars? (?:is|are) temporarily unavailable\./),
      })
    },
  )

  it.each(modes)(
    'honors optional read credentials and refuses an invalid bearer even while off ($name)',
    async ({ team }) => {
      const { preview } = await setup(team)
      const outsider = await createTestUser(db)
      const disabled = appWith({ recurringBookingsEnabled: undefined })
      const enabled = appWith()

      for (const app of [enabled, disabled]) {
        const invalid = await post(app, preview, body, { authorization: 'Bearer invalid-test-key' })
        expect(invalid.status).toBe(401)
        expect(invalid.headers.get('www-authenticate')).toBe('Bearer')
        expect(await invalid.json()).toEqual({ error: 'unauthorized' })
      }
      for (const scope of ['full', 'bookings', 'read'] satisfies ApiKeyScope[]) {
        const bearer = randomUUID()
        principals.set(bearer, {
          ...outsider.principal,
          kind: 'api_key',
          apiKeyId: randomUUID(),
          apiKeyScope: scope,
        })
        const headers = { authorization: `Bearer ${bearer}` }
        expect((await post(enabled, preview, body, headers)).status).toBe(200)
        const off = await post(disabled, preview, body, headers)
        expect(off.status).toBe(400)
        expect(await off.json()).toMatchObject({ error: 'recurrence_not_supported' })
      }

      const off = await post(disabled, preview, {})
      expect(off.status).toBe(400)
      expect(await off.json()).toMatchObject({ error: 'recurrence_not_supported' })
    },
  )

  it('charges personal and team previews against the same limiter as ordinary slots', async () => {
    const personal = await setup(false)
    const team = await setup(true)
    const app = appWith({ rateLimits: { slots: { limit: 2, windowSeconds: 60 } } })
    expect((await post(app, personal.preview)).status).toBe(200)
    expect((await post(app, team.preview)).status).toBe(200)

    const slots = await app.request(
      `${personal.path}/slots?start=2027-03-07T07:00:00Z&end=2027-03-07T10:00:00Z`,
    )
    for (const refused of [
      slots,
      await post(app, personal.preview),
      await post(app, team.preview),
    ]) {
      expect(refused.status).toBe(429)
      expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(await refused.json()).toEqual({ error: 'rate_limited' })
    }
  })

  it('returns safe error codes for invalid requests, rules, offsets and durations', async () => {
    const { preview } = await setup(false)
    const app = appWith()
    for (const [input, error] of [
      [{ ...body, 'private-fixture@example.test': true }, 'invalid_request'],
      [{ ...body, rule: { pattern: 'weekly', count: 13 } }, 'invalid_recurrence'],
      [{ ...body, rule: { pattern: 'weekly', count: 7 } }, 'invalid_recurrence'],
      [{ ...body, rule: { pattern: 'weekly', count: 3, weekday: 7 } }, 'invalid_recurrence'],
      [{ ...body, firstLocalStart: '2027-03-07T02:30:00-04:00' }, 'invalid_recurrence'],
      [{ ...body, durationMinutes: 15 }, 'invalid_duration'],
    ] as const) {
      const response = await post(app, preview, input)
      expect(response.status).toBe(400)
      const result = await response.text()
      const parsed = JSON.parse(result)
      expect(parsed).toMatchObject({ error })
      expect(result).not.toContain('private-fixture@example.test')
      expect(parsed).not.toHaveProperty('occurrences')
    }
  })

  it('returns a temporary service error when the batch exceeds its fact budget', async () => {
    const { owner, preview } = await setup(false)
    const { calendarId } = await f.calendarBusy(owner.id, [], { now: now() })
    await sql`
      insert into calendar_busy (calendar_id, external_event_id, period)
      select ${calendarId}::uuid, 'dense-fixture-' || n,
             tstzrange('2027-03-07T07:30:00Z', '2027-03-07T08:15:00Z')
      from generate_series(1, 10001) as n
    `.execute(db)

    const response = await post(appWith(), preview)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'series_check_unavailable',
      message: 'Series availability is temporarily unavailable. Try again shortly.',
    })
  })
})
