// The MCP server end to end against a throwaway database: real API keys (Better Auth), the
// per-key rate limit, and the booking tools on the shared services.
import { randomBytes, randomUUID } from 'node:crypto'
import {
  type ApiKeyScope,
  type Auth,
  createAuth,
  createAuthPool,
  createCallerResolver,
} from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import type {
  BookingSeriesDetail,
  CancelBookingSeriesResult,
  CreateBookingSeriesResult,
  HostBookingDetail,
} from '@hourmere/scheduling'
import { createFixtures, type Fixtures } from '@hourmere/scheduling/testing'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import { PUBLIC_RATE_LIMITS, type RateLimit } from '../rate-limit.ts'
import { bookingRoutes } from '../routes/bookings.ts'
import { publicRoutes } from '../routes/public.ts'
import { type BookingToolsDeps, bookingTools } from './bookings.ts'
import { mcpEndpoint } from './endpoint.ts'
import { whoamiTool } from './whoami.ts'

const serverUrl = process.env.DATABASE_URL
const PUBLIC_URL = 'http://localhost:3000'
// Mon 2026-11-02; Berlin is on CET (+01:00), so 09:00–17:00 local is 08:00Z–16:00Z.
const NOW = Temporal.Instant.from('2026-11-01T12:00:00Z')
const SERIALIZED = { timeout: 20_000 }
const plenty: RateLimit = { limit: 100_000, windowSeconds: 60 }

interface Booked {
  booking: {
    id: string
    status: string
    start: string
    source: string
    rescheduledFromId: string | null
  }
  manageToken: string | null
  replayed?: boolean
}

type ToolResult = { isError?: boolean; content?: unknown; structuredContent?: unknown }

describe.skipIf(!serverUrl)('MCP with real API keys and bookings', () => {
  let testDb: TestDatabase
  let db: Db
  let authPool: pg.Pool
  let auth: Auth
  let f: Fixtures
  let ada: Awaited<ReturnType<Fixtures['host']>>
  let agent: { userId: string; key: string; keyId: string }
  let adaKey: { key: string; keyId: string }

  function appWith(
    rateLimits: BookingToolsDeps['rateLimits'] = {},
    automaticMeet = false,
    bookingMaxInviteeReschedules?: number,
    features: Pick<BookingToolsDeps, 'automaticZoom' | 'recurringBookingsEnabled'> = {},
  ) {
    const { automaticZoom, recurringBookingsEnabled } = features
    const limits = { page: plenty, slots: plenty, book: plenty, manage: plenty, ...rateLimits }
    return createApp({
      checkDb: async () => {},
      authHandler: auth.handler,
      resolveCaller: createCallerResolver({ auth, db }),
      publicUrl: PUBLIC_URL,
      routes: [
        publicRoutes({
          db,
          now: () => NOW,
          rateLimits: limits,
          automaticMeet,
          automaticZoom,
          recurringBookingsEnabled,
        }),
        bookingRoutes({
          db,
          now: () => NOW,
          rateLimits: limits,
          automaticMeet,
          automaticZoom,
          bookingMaxInviteeReschedules,
        }),
      ],
      mcp: mcpEndpoint({
        tools: [
          whoamiTool,
          ...bookingTools({
            db,
            now: () => NOW,
            rateLimits: limits,
            automaticMeet,
            automaticZoom,
            bookingMaxInviteeReschedules,
            recurringBookingsEnabled,
          }),
        ],
      }),
    })
  }
  let app: ReturnType<typeof createApp>

  async function createKey(
    userId: string,
    name: string,
    organizationId?: string,
    scope?: ApiKeyScope,
  ) {
    const created = await auth.api.createApiKey({
      body: {
        userId,
        name,
        ...((organizationId || scope) && {
          metadata: { ...(organizationId && { organizationId }), ...(scope && { scope }) },
        }),
      },
    })
    return { key: created.key, keyId: created.id }
  }

  beforeAll(async () => {
    testDb = await createTestDatabase(serverUrl as string)
    db = createDb(testDb.pool)
    // Users come from fixtures; the sign-up policy is not what these tests are about.
    const signup = { mode: 'open', allowedDomains: [] } as const
    authPool = createAuthPool(testDb.url, signup)
    auth = createAuth({
      pool: authPool,
      db,
      baseURL: PUBLIC_URL,
      secret: randomBytes(32).toString('base64'),
      mailer: { send: async () => {} },
      signup,
    })
    f = createFixtures(db)
    ada = await f.host({ name: 'Ada Lovelace', handle: 'ada' })
    await f.schedule(ada.userId)
    await f.eventType(ada.organizationId, ada.userId, {
      slug: 'intro',
      title: 'Intro call',
      durationMinutes: 30,
      questions: [{ id: 'topic', label: 'Topic', type: 'short_text', required: true }],
    })
    adaKey = await createKey(ada.userId, 'ada')
    const grace = await f.host({ name: 'Grace Hopper', handle: null })
    agent = { userId: grace.userId, ...(await createKey(grace.userId, 'assistant')) }
    app = appWith()
  })

  afterAll(async () => {
    await authPool?.end()
    await testDb?.drop()
  })

  async function connect(key: string, a = app) {
    const client = new Client({ name: 'test-agent', version: '1.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${PUBLIC_URL}/mcp`), {
        fetch: async (input, init) => a.request(input, init),
        requestInit: { headers: { authorization: `Bearer ${key}` } },
      }),
    )
    return client
  }

  /** Calls one tool on a fresh connection, as a stateless client may. */
  async function call(name: string, args: Record<string, unknown>, key = agent.key, a = app) {
    const client = await connect(key, a)
    try {
      return (await client.callTool({ name, arguments: args })) as ToolResult
    } finally {
      await client.close()
    }
  }

  const ok = <T>(result: ToolResult): T => {
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
    return result.structuredContent as T
  }
  const errorOf = (result: ToolResult) => {
    expect(result.isError).toBe(true)
    return JSON.parse((result.content as { text: string }[])[0]?.text ?? 'null') as {
      error: string
      message?: string
      retryAfterSeconds?: number
    }
  }

  it('reads retained routing details with current host access while routing forms are off', async () => {
    const organizationId = await f.organization()
    await f.member(ada.userId, organizationId)
    await f.member(agent.userId, organizationId, 'admin')
    const bookingId = await f.booking(
      organizationId,
      [ada.userId],
      '2026-12-01T12:00:00Z',
      '2026-12-01T12:30:00Z',
    )
    const args = { bookingId }
    const keys = []
    for (const scope of ['full', 'read', 'bookings'] as const) {
      keys.push(
        await auth.api.createApiKey({
          body: { userId: ada.userId, metadata: { scope, organizationId } },
        }),
      )
    }
    for (const { key } of keys) {
      const detail = ok(await call('get_booking', args, key))
      expect(detail).toMatchObject({ id: bookingId })
      expect(detail).not.toHaveProperty('routing')
    }

    const questionId = '415bd292-8c4e-09a8-088f-367017c5399a'
    const optionId = 'c71e5848-c074-0ef8-0f29-d46433ab9585'
    const routing = {
      formId: randomUUID(),
      versionId: randomUUID(),
      versionNumber: 7,
      matchedRuleId: randomUUID(),
      resolvedRuleId: 'fallback',
      questions: [
        {
          id: questionId,
          type: 'select',
          label: 'Original question',
          required: true,
          options: [{ id: optionId, label: 'Original answer' }],
        },
      ],
      answers: { [questionId]: optionId },
    }
    await db
      .insertInto('booking_routing')
      .values({
        booking_id: bookingId,
        organization_id: organizationId,
        form_id: routing.formId,
        version_id: routing.versionId,
        version_number: routing.versionNumber,
        matched_rule_id: routing.matchedRuleId,
        resolved_rule_id: routing.resolvedRuleId,
        questions: JSON.stringify(routing.questions),
        answers: JSON.stringify(routing.answers),
        replay_fingerprint: Buffer.alloc(32, 1),
      })
      .execute()
    for (const { key } of keys) {
      const detail = ok<HostBookingDetail>(await call('get_booking', args, key))
      expect(detail.routing).toEqual(routing)

      const rest = await app.request(`/api/v1/bookings/${bookingId}`, {
        headers: { authorization: `Bearer ${key}` },
      })
      expect(rest.status).toBe(200)
      expect(await rest.json()).toEqual({
        ...detail,
        attendees: detail.attendees.map((attendee) => ({ ...attendee, calendarReply: null })),
      })

      const page = ok<{ data: { id: string }[] }>(await call('list_bookings', {}, key))
      const listed = page.data.find((booking) => booking.id === bookingId)
      expect(listed).toBeDefined()
      expect(listed).not.toHaveProperty('routing')
    }

    const admin = await createKey(agent.userId, 'non-host-admin', organizationId)
    const missing = errorOf(await call('get_booking', { bookingId: randomUUID() }, admin.key))
    expect(missing.error).toBe('booking_not_found')
    expect(errorOf(await call('get_booking', args, admin.key))).toEqual(missing)
    expect(errorOf(await call('get_booking', args, adaKey.key))).toEqual(missing)
    expect(errorOf(await call('get_booking', { bookingId: 'invalid' }, admin.key)).error).toBe(
      'invalid_request',
    )
  })

  it('passes an invitee location choice and phone to the shared booking service', async () => {
    const host = await f.host({ handle: `choice-${randomUUID().slice(0, 8)}` })
    await f.schedule(host.userId)
    const id = await f.eventType(host.organizationId, host.userId, { slug: 'choice' })
    await db
      .updateTable('event_types')
      .set({
        locations: JSON.stringify([
          { id: 'office', kind: 'in_person', address: 'Private address' },
          { id: 'call', kind: 'phone', askInvitee: true },
        ]),
      })
      .where('id', '=', id)
      .execute()
    const input = {
      handle: host.handle,
      slug: 'choice',
      start: '2026-11-02T08:00:00Z',
      locationOptionId: 'call',
      idempotencyKey: randomUUID(),
      invitee: { name: 'Guest', email: 'guest@example.test', timeZone: 'UTC' },
    }
    expect(errorOf(await call('create_booking', input)).error).toBe('invalid_invitee_phone')
    const selected = { ...input, inviteePhone: '+14155550123' }
    const result = ok<{ booking: { location: unknown }; replayed: boolean }>(
      await call('create_booking', selected),
    )
    expect(result.booking.location).toEqual({ kind: 'phone', number: '+14155550123' })
    expect(ok<{ replayed: boolean }>(await call('create_booking', selected)).replayed).toBe(true)
    expect(
      errorOf(await call('create_booking', { ...selected, locationOptionId: 'office' })).error,
    ).toBe('idempotency_key_reused')
  })

  // The same acceptance path exercises real REST and MCP transports. Provider connections
  // are synthetic; booking only queues conference intents, with no external calls.
  it.each(['rest', 'mcp'] as const)(
    '%s discovers private-safe choices and books every supported location configuration',
    async (transport) => {
      const host = await f.host({ handle: `choices-${randomUUID().slice(0, 8)}` })
      await f.schedule(host.userId)
      const connection = await db
        .insertInto('calendar_connections')
        .values({
          user_id: host.userId,
          provider: 'google',
          external_account_id: randomUUID(),
          credentials: Buffer.from('synthetic-unused'),
          scopes: [
            'https://www.googleapis.com/auth/calendar.events.owned',
            'https://www.googleapis.com/auth/calendar.events.readonly',
          ],
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      const calendar = await db
        .insertInto('calendars')
        .values({
          connection_id: connection.id,
          external_id: randomUUID(),
          name: 'Synthetic',
          access_role: 'owner',
          supports_google_meet: true,
          check_conflicts: false,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      await db
        .updateTable('profiles')
        .set({ destination_calendar_id: calendar.id })
        .where('user_id', '=', host.userId)
        .execute()
      const zoom = await db
        .insertInto('conference_connections')
        .values({
          user_id: host.userId,
          provider: 'zoom',
          mode: 'meetings',
          status: 'active',
          external_user_id: randomUUID(),
          credentials: Buffer.from('synthetic-unused'),
          scopes: [
            'user:read:user',
            'meeting:write:meeting',
            'meeting:read:meeting',
            'meeting:update:meeting',
            'meeting:delete:meeting',
          ],
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      const enabled = appWith({}, true, undefined, { automaticZoom: true })
      const options = [
        { id: 'office', kind: 'in_person', address: 'Private acceptance office', isDefault: true },
        { id: 'phone', kind: 'phone', number: '+14155550127' },
        { id: 'link', kind: 'link', url: 'https://example.test/private-room' },
        { id: 'meet', kind: 'google_meet', autoCreate: true },
        { id: 'zoom', kind: 'zoom', autoCreate: true },
      ]
      for (const choice of [...options, { id: 'phone', kind: 'phone', askInvitee: true }]) {
        const configured = options.map((option) => (option.id === choice.id ? choice : option))
        const slug = `choice-${randomUUID().slice(0, 8)}`
        const eventId = await f.eventType(host.organizationId, host.userId, { slug })
        await db
          .updateTable('event_types')
          .set({
            locations: JSON.stringify(configured),
            zoom_connection_id: zoom.id,
          })
          .where('id', '=', eventId)
          .execute()
        const page = { handle: host.handle, slug }
        const path = `/api/v1/public/${host.handle}/${slug}`
        const expectedPublic = configured.map(({ id, kind, ...settings }) => ({
          id,
          kind,
          ...('isDefault' in settings ? { isDefault: true } : {}),
          ...('askInvitee' in settings ? { askInvitee: true } : {}),
        }))
        // Each configuration has its own offered time; the second phone mode uses Tuesday.
        const day = 'askInvitee' in choice ? '2026-11-03' : '2026-11-02'
        const hour = String(8 + options.findIndex((option) => option.id === choice.id)).padStart(
          2,
          '0',
        )
        const requestedStart = Temporal.Instant.from(`${day}T${hour}:00:00Z`)
        let discovered: { locations: unknown }
        let slots: { start: string }[]
        if (transport === 'mcp') {
          const found = ok<{ eventType: { locations: unknown }; slots: { start: string }[] }>(
            await call(
              'find_available_slots',
              {
                ...page,
                timeZone: 'UTC',
                startDate: day,
                endDate: day,
                locationOptionId: choice.id,
              },
              agent.key,
              enabled,
            ),
          )
          discovered = found.eventType
          slots = found.slots
        } else {
          const metadata = await enabled.request(path)
          expect(metadata.status).toBe(200)
          discovered = (await metadata.json()) as { locations: unknown }
          const query = new URLSearchParams({
            start: `${day}T00:00:00Z`,
            end: `${day}T23:59:59Z`,
            locationOptionId: choice.id,
          })
          const response = await enabled.request(`${path}/slots?${query}`)
          expect(response.status).toBe(200)
          slots = ((await response.json()) as { data: { start: string }[] }).data
        }
        expect(discovered.locations).toEqual(expectedPublic)
        for (const hidden of [
          'Private acceptance office',
          '+14155550127',
          'private-room',
          'autoCreate',
        ])
          expect(JSON.stringify(discovered)).not.toContain(hidden)
        const offered = slots.find(
          (slot) =>
            Temporal.Instant.compare(Temporal.Instant.from(slot.start), requestedStart) === 0,
        )
        expect(offered).toBeDefined()
        if (!offered) throw new Error('The selected location must offer the requested time')
        const selectedStart = offered.start
        const input = {
          start: selectedStart,
          locationOptionId: choice.id,
          inviteePhone: '+1 (415) 555-0198',
          invitee: { name: 'Location invitee', email: 'choice@example.test', timeZone: 'UTC' },
        }
        const create = async (body: Record<string, unknown>) => {
          if (transport === 'mcp')
            return call('create_booking', { ...page, ...body }, agent.key, enabled)
          return enabled.request(`${path}/bookings`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        }
        const rejected = await create({ ...input, locationOptionId: 'not-offered' })
        if (rejected instanceof Response) {
          expect(rejected.status).toBe(400)
          expect(await rejected.json()).toMatchObject({ error: 'invalid_location_choice' })
        } else expect(errorOf(rejected).error).toBe('invalid_location_choice')
        const result = await create(input)
        if (result instanceof Response) expect(result.status).toBe(201)
        const booked =
          result instanceof Response ? ((await result.json()) as Booked) : ok<Booked>(result)
        const snapshot = await db
          .selectFrom('bookings')
          .select(['location', 'location_option'])
          .where('id', '=', booked.booking.id)
          .executeTakeFirstOrThrow()
        expect(snapshot.location_option).toEqual(choice)
        const {
          id: _id,
          isDefault: _default,
          ...settings
        } = choice as (typeof options)[number] & { askInvitee?: true }
        expect(snapshot.location).toEqual(
          'askInvitee' in choice ? { kind: 'phone', number: '+14155550198' } : settings,
        )
        const intents = await db
          .selectFrom('booking_conferences')
          .select(['provider', 'organizer_user_id'])
          .where('root_booking_id', '=', booked.booking.id)
          .execute()
        expect(intents).toEqual(
          choice.kind === 'google_meet' || choice.kind === 'zoom'
            ? [
                {
                  provider: choice.kind === 'google_meet' ? 'google_meet' : 'zoom',
                  organizer_user_id: host.userId,
                },
              ]
            : [],
        )
        // A later editor change cannot replace the accepted booking location on a move.
        await db
          .updateTable('event_types')
          .set({ locations: JSON.stringify([options[0]]) })
          .where('id', '=', eventId)
          .execute()
        const moveStart = Temporal.Instant.from(selectedStart).add({ minutes: 30 }).toString()
        let moved: Booked
        if (transport === 'mcp')
          moved = ok<Booked>(
            await call(
              'reschedule_booking',
              {
                manageToken: booked.manageToken,
                start: moveStart,
              },
              agent.key,
              enabled,
            ),
          )
        else {
          const response = await enabled.request('/api/v1/bookings/manage/reschedule', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-manage-token': booked.manageToken as string,
            },
            body: JSON.stringify({ start: moveStart }),
          })
          expect(response.status).toBe(200)
          moved = (await response.json()) as Booked
        }
        expect(
          await db
            .selectFrom('bookings')
            .select(['location', 'location_option'])
            .where('id', '=', moved.booking.id)
            .executeTakeFirstOrThrow(),
        ).toEqual(snapshot)
      }
    },
  )

  it('documents host-pool and activation conflicts with availability refresh in create_booking', async () => {
    const client = await connect(agent.key)
    try {
      const { tools } = await client.listTools()
      const description = tools.find((tool) => tool.name === 'create_booking')?.description
      expect(description).toContain('locationOptionId')
      expect(description).toContain('inviteePhone')
      expect(tools.find((tool) => tool.name === 'find_available_slots')?.description).toContain(
        'eventType.locations',
      )
      expect(description).toContain('booking_changed')
      expect(description).toContain('round-robin host pool or activation changed')
      expect(description).toContain('call find_available_slots again before retrying')
    } finally {
      await client.close()
    }
  })

  it.each([
    ['reschedule', 'reschedule_booking'],
    ['cancel', 'cancel_booking'],
  ])('documents the managed %s request conflict in REST and MCP', async (action, name) => {
    const response = await app.request('/api/v1/openapi.json')
    expect(response.status).toBe(200)
    const { paths } = (await response.json()) as {
      paths: Record<string, { post: { responses: Record<string, { description: string }> } }>
    }
    const conflict = paths[`/api/v1/bookings/manage/${action}`]?.post.responses['409']
    expect(conflict?.description).toMatch(/\breschedule_request_changed\b/)

    const client = await connect(agent.key)
    try {
      const { tools } = await client.listTools()
      expect(tools.find((tool) => tool.name === name)?.description).toContain(
        'reschedule_request_changed (REST 409)',
      )
    } finally {
      await client.close()
    }
  })

  it('discovers and books a collective team with exact-case teamSlug and an unambiguous namespace', async () => {
    const teamSlug = `Collective-${randomUUID().slice(0, 8)}`
    const org = await f.organization(teamSlug)
    const second = await f.host({ name: 'Second required host', handle: null })
    await f.schedule(second.userId)
    await f.member(ada.userId, org, 'owner')
    await f.member(second.userId, org)
    const eventId = await f.eventType(org, null, {
      slug: 'interview',
      hosts: [{ userId: ada.userId }, { userId: second.userId }],
    })
    await db
      .updateTable('event_types')
      .set({
        scheduling_type: 'collective',
        locations: JSON.stringify([
          { id: 'office', kind: 'in_person', address: 'Team office', isDefault: true },
          { id: 'room', kind: 'link', url: 'https://example.test/team-room' },
        ]),
      })
      .where('id', '=', eventId)
      .execute()
    const args = {
      teamSlug,
      slug: 'interview',
      timeZone: 'Europe/Berlin',
      startDate: '2026-11-03',
      endDate: '2026-11-03',
      locationOptionId: 'room',
    }
    const found = ok<{
      eventType: { hosts: { name: string; timeZone: string }[] }
      slots: { start: string }[]
    }>(await call('find_available_slots', args))
    expect(found.eventType.hosts).toHaveLength(2)
    expect(found.slots.length).toBeGreaterThan(0)
    expect(errorOf(await call('find_available_slots', { ...args, handle: 'ada' })).error).toBe(
      'invalid_request',
    )
    expect(
      errorOf(await call('find_available_slots', { ...args, teamSlug: teamSlug.toLowerCase() }))
        .error,
    ).toBe('event_type_not_found')
    const key = randomUUID()
    const request = {
      teamSlug,
      slug: 'interview',
      start: found.slots[0]?.start,
      locationOptionId: 'room',
      idempotencyKey: key,
      invitee: { name: 'Synthetic invitee', email: 'synthetic@example.com', timeZone: 'UTC' },
    }
    const created = ok<Booked>(await call('create_booking', request))
    expect(created.booking).toMatchObject({
      source: 'mcp',
      location: { kind: 'link', url: 'https://example.test/team-room' },
    })
    expect(ok<Booked>(await call('create_booking', request)).replayed).toBe(true)
    expect(
      await db
        .selectFrom('booking_hosts')
        .select('user_id')
        .where('booking_id', '=', created.booking.id)
        .execute(),
    ).toHaveLength(2)
    expect(errorOf(await call('create_booking', { ...request, handle: 'ada' })).error).toBe(
      'invalid_request',
    )
    const cancelled = ok<{ status: string }>(
      await call('cancel_booking', { manageToken: created.manageToken }),
    )
    expect(cancelled.status).toBe('cancelled')
    const rest = await app.request(`/api/v1/public/teams/${teamSlug}/interview/bookings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        start: '2026-11-04T09:00:00Z',
        locationOptionId: 'office',
        invitee: request.invitee,
      }),
    })
    expect(rest.status).toBe(201)
    expect(await rest.json()).toMatchObject({
      booking: { location: { kind: 'in_person', address: 'Team office' } },
    })
  })

  it.each(['rest', 'mcp'] as const)(
    '%s keeps group seats on the shared default location',
    async (transport) => {
      const host = await f.host({ handle: `group-choice-${randomUUID().slice(0, 8)}` })
      await f.schedule(host.userId)
      const id = await f.eventType(host.organizationId, host.userId, { slug: 'group' })
      await db
        .updateTable('event_types')
        .set({
          booking_mode: 'group',
          group_capacity: 3,
          locations: JSON.stringify([
            { id: 'room', kind: 'link', url: 'https://example.test/shared', isDefault: true },
            { id: 'office', kind: 'in_person', address: 'Other room' },
          ]),
        })
        .where('id', '=', id)
        .execute()
      const input = {
        handle: host.handle,
        slug: 'group',
        start: '2026-11-02T09:00:00Z',
        invitee: { name: 'Group invitee', email: 'group-choice@example.test', timeZone: 'UTC' },
      }
      if (transport === 'mcp') {
        expect(
          errorOf(await call('create_booking', { ...input, locationOptionId: 'office' })).error,
        ).toBe('location_unavailable')
        expect(
          ok<Booked>(await call('create_booking', { ...input, locationOptionId: 'room' })).booking,
        ).toMatchObject({ location: { kind: 'link', url: 'https://example.test/shared' } })
      } else {
        for (const [locationOptionId, status] of [
          ['office', 409],
          ['room', 201],
        ] as const) {
          const response = await app.request(`/api/v1/public/${host.handle}/group/bookings`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ start: input.start, invitee: input.invitee, locationOptionId }),
          })
          expect(response.status).toBe(status)
          expect(await response.json()).toMatchObject(
            status === 409
              ? { error: 'location_unavailable' }
              : { booking: { location: { kind: 'link', url: 'https://example.test/shared' } } },
          )
        }
      }
      expect(
        await db
          .selectFrom('group_slots')
          .select('active_seats')
          .where('original_event_type_id', '=', id)
          .execute(),
      ).toEqual([{ active_seats: 1 }])
    },
  )

  const initialize = (key: string) =>
    app.request(`${PUBLIC_URL}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'c', version: '1' },
        },
      }),
    })

  it('MCP books an explicit collective Meet and exposes/retries only the caller’s original copy', async () => {
    const org = await f.organization(`Meet-${randomUUID().slice(0, 8)}`)
    const second = await f.host({
      name: 'Explicit MCP Organizer',
      handle: `mh-${randomUUID().slice(0, 8)}`,
      timeZone: 'UTC',
    })
    const third = await f.host({ name: 'No-calendar MCP host', handle: null, timeZone: 'UTC' })
    await f.schedule(second.userId, { timeZone: 'UTC' })
    await f.schedule(third.userId, { timeZone: 'UTC' })
    for (const id of [ada.userId, second.userId, third.userId])
      await f.member(id, org, id === ada.userId ? 'owner' : 'member')
    for (const id of [ada.userId, second.userId]) {
      const cc = await db
        .insertInto('calendar_connections')
        .values({
          user_id: id,
          provider: 'google',
          external_account_id: `synthetic-${id}`,
          credentials: Buffer.from('unused-synthetic-no-provider-work'),
          scopes: [
            'https://www.googleapis.com/auth/calendar.events.owned',
            'https://www.googleapis.com/auth/calendar.events.readonly',
          ],
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      const cal = await db
        .insertInto('calendars')
        .values({
          connection_id: cc.id,
          external_id: `synthetic-${id}`,
          name: 'Synthetic',
          access_role: 'owner',
          supports_google_meet: true,
          check_conflicts: false,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      await db
        .updateTable('profiles')
        .set({ destination_calendar_id: cal.id })
        .where('user_id', '=', id)
        .execute()
    }
    const eventId = await f.eventType(org, null, {
      slug: 'meet',
      location: { kind: 'google_meet', autoCreate: true },
      hosts: [{ userId: ada.userId }, { userId: second.userId }, { userId: third.userId }],
    })
    await db
      .updateTable('event_types')
      .set({
        scheduling_type: 'collective',
        conference_organizer_user_id: second.userId,
        locations: JSON.stringify([
          { id: 'office', kind: 'in_person', address: 'Collective office', isDefault: true },
          { id: 'meet', kind: 'google_meet', autoCreate: true },
        ]),
      })
      .where('id', '=', eventId)
      .execute()
    const teamSlug = (
      await db
        .selectFrom('auth.organization')
        .select('slug')
        .where('id', '=', org)
        .executeTakeFirstOrThrow()
    ).slug
    const enabled = appWith({}, true),
      ownerKey = await createKey(ada.userId, 'meet-owner', org),
      organizerKey = await createKey(second.userId, 'meet-organizer', org),
      thirdKey = await createKey(third.userId, 'meet-no-calendar', org)
    const found = ok<{ slots: unknown[] }>(
      await call(
        'find_available_slots',
        {
          teamSlug,
          slug: 'meet',
          timeZone: 'UTC',
          startDate: '2030-11-04',
          endDate: '2030-11-04',
          locationOptionId: 'meet',
        },
        agent.key,
        enabled,
      ),
    )
    expect(found.slots.length).toBeGreaterThan(0)
    const request = {
      teamSlug,
      slug: 'meet',
      locationOptionId: 'meet',
      start: '2030-11-04T09:00:00Z',
      invitee: { name: 'Synthetic invitee', email: 'meet-invitee@example.com', timeZone: 'UTC' },
      idempotencyKey: randomUUID(),
    }
    const created = ok<Booked>(await call('create_booking', request, agent.key, enabled))
    expect(JSON.stringify(created)).not.toContain('invitation_organizer')
    expect(JSON.stringify(created)).not.toContain(second.userId)
    expect(created.booking).not.toHaveProperty('calendarCopy')
    expect(ok<Booked>(await call('create_booking', request, agent.key, enabled)).replayed).toBe(
      true,
    )
    const intent = await db
      .selectFrom('booking_conferences')
      .selectAll()
      .where('root_booking_id', '=', created.booking.id)
      .executeTakeFirstOrThrow()
    expect(intent.organizer_user_id).toBe(second.userId)
    expect(intent.invitation_organizer_email).toBeTruthy()
    const mine = ok<{ data: { id: string; calendarCopy?: unknown }[] }>(
      await call('list_bookings', {}, ownerKey.key, enabled),
    ).data.find((b) => b.id === created.booking.id)
    expect(mine?.calendarCopy).toEqual({ status: 'pending', errorCode: null, canRetry: false })
    expect(
      ok<{ data: { calendarCopy?: unknown }[] }>(
        await call('list_bookings', {}, thirdKey.key, enabled),
      ).data[0]?.calendarCopy,
    ).toEqual({ status: 'not_configured', errorCode: 'not_configured', canRetry: false })
    await db
      .updateTable('booking_conference_mirrors')
      .set({ state: 'failed', error_code: 'ambiguous_create', create_started: true })
      .where('root_booking_id', '=', created.booking.id)
      .where('user_id', '=', ada.userId)
      .execute()
    expect(
      errorOf(
        await call('retry_calendar_copy', { bookingId: created.booking.id }, thirdKey.key, enabled),
      ).error,
    ).toBe('calendar_copy_not_retryable')
    expect(
      ok(
        await call('retry_calendar_copy', { bookingId: created.booking.id }, ownerKey.key, enabled),
      ),
    ).toEqual({ accepted: true })
    expect(
      errorOf(
        await call(
          'retry_calendar_copy',
          { bookingId: created.booking.id, forceCreate: true },
          ownerKey.key,
          enabled,
        ),
      ).error,
    ).toBe('invalid_request')
    await db
      .updateTable('booking_conferences')
      .set({ state: 'failed', error_code: 'provider_unavailable' })
      .where('root_booking_id', '=', created.booking.id)
      .execute()
    expect(
      errorOf(
        await call('retry_conference', { bookingId: created.booking.id }, ownerKey.key, enabled),
      ).error,
    ).toBe('conference_not_found')
    expect(
      ok(
        await call(
          'retry_conference',
          { bookingId: created.booking.id },
          organizerKey.key,
          enabled,
        ),
      ),
    ).toEqual({ accepted: true })
  })

  const bookingArgs = (start: string, more: Record<string, unknown> = {}) => ({
    handle: 'ada',
    slug: 'intro',
    start,
    invitee: { name: 'Grace Hopper', email: 'grace@example.com', timeZone: 'America/New_York' },
    responses: { topic: 'Compilers' },
    ...more,
  })

  it('keeps the anonymous embed hint out of MCP booking arguments', async () => {
    expect(
      errorOf(
        await call('create_booking', bookingArgs('2026-11-02T06:00:00Z', { source: 'embed' })),
      ).error,
    ).toBe('invalid_request')
  })

  async function hostedBooking() {
    const host = await f.host()
    await f.schedule(host.userId)
    await f.eventType(host.organizationId, host.userId, {
      slug: 'intro',
      durationMinutes: 30,
      slotStepMinutes: 15,
    })
    const key = await createKey(host.userId, 'host-move')
    const booked = ok<Booked>(
      await call(
        'create_booking',
        bookingArgs('2026-11-02T09:00:00Z', {
          handle: host.handle,
          responses: {},
        }),
      ),
    )
    return { host, key, booked }
  }

  it('requests another time through MCP with host permission and replay safety', async () => {
    const { key, booked } = await hostedBooking()
    const input = {
      bookingId: booked.booking.id,
      idempotencyKey: randomUUID(),
      note: 'Could you choose a new time?',
    }
    expect(errorOf(await call('request_reschedule', input, agent.key)).error).toBe(
      'booking_not_found',
    )
    const result = ok<{
      id: string
      status: string
      pendingReschedule: { id: string; note: string }
    }>(await call('request_reschedule', input, key.key))
    expect(result).toMatchObject({
      id: booked.booking.id,
      status: 'confirmed',
      pendingReschedule: { note: input.note },
    })
    expect(
      errorOf(await call('request_reschedule', { ...input, note: 'bad\tcontrol' }, key.key)),
    ).toMatchObject({
      error: 'invalid_request',
      message: 'note: must not contain control characters other than LF',
    })
    expect(ok(await call('request_reschedule', input, key.key))).toEqual(result)
    expect(
      errorOf(await call('request_reschedule', { ...input, note: 'Changed' }, key.key)).error,
    ).toBe('idempotency_key_reused')
    expect(
      errorOf(await call('request_reschedule', { ...input, note: 'x'.repeat(2001) }, key.key))
        .error,
    ).toBe('invalid_request')
  })

  it.each(['pick', 'cancel'])(
    'forwards the request generation for an idempotent invitee %s',
    async (action) => {
      const { key, booked } = await hostedBooking()
      const pending = ok<{ pendingReschedule: { id: string } }>(
        await call(
          'request_reschedule',
          { bookingId: booked.booking.id, idempotencyKey: randomUUID() },
          key.key,
        ),
      )
      const args = {
        manageToken: booked.manageToken,
        rescheduleRequestId: pending.pendingReschedule.id,
        ...(action === 'pick' ? { start: '2026-11-02T10:00:00Z' } : {}),
      }
      const tool = action === 'pick' ? 'reschedule_booking' : 'cancel_booking'
      const first = ok<Record<string, unknown>>(await call(tool, args))
      const replay = ok<Record<string, unknown>>(await call(tool, args))
      expect(replay).toEqual(action === 'pick' ? { ...first, manageToken: null } : first)
    },
  )

  describe('rescheduling as the host', () => {
    it('applies the configured invitee cap without limiting host moves or cancellation', async () => {
      const { key, booked } = await hostedBooking()
      const disabled = appWith({}, false, 0)
      expect(
        errorOf(
          await call(
            'reschedule_booking',
            { manageToken: booked.manageToken, start: '2026-11-02T10:00:00Z' },
            agent.key,
            disabled,
          ),
        ),
      ).toMatchObject({
        error: 'booking_reschedule_limit',
        message:
          'This booking has been rescheduled the maximum number of times. Contact the host to change it again.',
      })
      const moved = ok<Booked>(
        await call(
          'reschedule_booking',
          { bookingId: booked.booking.id, start: '2026-11-02T10:00:00Z' },
          key.key,
          disabled,
        ),
      )
      expect(
        ok(await call('cancel_booking', { manageToken: booked.manageToken }, agent.key, disabled)),
      ).toMatchObject({ id: moved.booking.id, status: 'cancelled' })
    })

    it('moves by bookingId and attributes the withdrawal/new booking to the host key', async () => {
      const { host, key, booked } = await hostedBooking()
      const moved = ok<Booked>(
        await call(
          'reschedule_booking',
          { bookingId: booked.booking.id, start: '2026-11-02T09:15:00Z' },
          key.key,
        ),
      )
      expect(moved.booking).toMatchObject({
        status: 'confirmed',
        start: '2026-11-02T09:15:00.000Z',
        rescheduledFromId: booked.booking.id,
        source: 'mcp',
      })
      expect(moved.manageToken === null).toBe(true)
      const old = await db
        .selectFrom('bookings')
        .select(['source', 'api_key_id', 'cancelled_source', 'cancelled_api_key_id'])
        .where('id', '=', booked.booking.id)
        .executeTakeFirstOrThrow()
      expect(old).toEqual({
        source: 'mcp',
        api_key_id: agent.keyId,
        cancelled_source: 'mcp',
        cancelled_api_key_id: key.keyId,
      })
      expect(
        (
          await db
            .selectFrom('bookings')
            .select('api_key_id')
            .where('id', '=', moved.booking.id)
            .executeTakeFirstOrThrow()
        ).api_key_id,
      ).toBe(key.keyId)
      expect(
        errorOf(
          await call(
            'reschedule_booking',
            { bookingId: booked.booking.id, start: '2026-11-02T10:00:00Z' },
            key.key,
          ),
        ).error,
      ).toBe('booking_cancelled')
      const listed = ok<{ data: { id: string }[] }>(await call('list_bookings', {}, key.key))
      expect(listed.data.some((b) => b.id === moved.booking.id)).toBe(true)
      expect(host.userId).not.toBe(agent.userId)
    })

    it('gives a removed team host no invitee capability while preserving the invitee link', async () => {
      const host = await f.host()
      await f.schedule(host.userId)
      const team = await f.organization()
      await f.member(host.userId, team)
      await f.eventType(team, null, { slug: 'intro', hosts: [{ userId: host.userId }] })
      const teamSlug = (
        await db
          .selectFrom('auth.organization')
          .select('slug')
          .where('id', '=', team)
          .executeTakeFirstOrThrow()
      ).slug
      const key = await createKey(host.userId, 'team-host-move', team)
      const booked = ok<Booked>(
        await call('create_booking', {
          teamSlug,
          slug: 'intro',
          start: '2026-11-02T09:00:00Z',
          invitee: { name: 'Invitee', email: 'invitee@example.com', timeZone: 'UTC' },
        }),
      )
      const moved = ok<Booked>(
        await call(
          'reschedule_booking',
          {
            bookingId: booked.booking.id,
            start: '2026-11-02T10:00:00Z',
          },
          key.key,
        ),
      )
      // Compare capability presence as a boolean so an intentional regression cannot print it.
      expect(moved.manageToken === null).toBe(true)
      await db
        .deleteFrom('auth.member')
        .where('userId', '=', host.userId)
        .where('organizationId', '=', team)
        .execute()
      const revoked = await app.request('/api/v1/bookings', {
        headers: { authorization: `Bearer ${key.key}` },
      })
      expect(revoked.status).toBe(401)
      const denied = await app.request('/api/v1/bookings/manage/cancel', {
        method: 'POST',
        headers: { 'x-manage-token': moved.manageToken ?? '' },
      })
      expect(denied.status).toBe(404)
      const invitee = await app.request('/api/v1/bookings/manage', {
        headers: { 'x-manage-token': booked.manageToken as string },
      })
      expect(invitee.status).toBe(200)
      expect(((await invitee.json()) as { id: string }).id).toBe(moved.booking.id)
      const current = await db
        .selectFrom('bookings')
        .select('status')
        .where('id', '=', moved.booking.id)
        .executeTakeFirstOrThrow()
      expect(current.status).toBe('confirmed')
    })

    it('requires exactly one selector and refuses forged audit fields', async () => {
      const { key, booked } = await hostedBooking()
      for (const args of [
        { start: '2026-11-02T10:00:00Z' },
        {
          bookingId: booked.booking.id,
          manageToken: booked.manageToken,
          start: '2026-11-02T10:00:00Z',
        },
        { bookingId: 'bad-id', start: '2026-11-02T10:00:00Z' },
        { bookingId: booked.booking.id, start: '2026-11-02T10:00:00Z', source: 'web' },
      ])
        expect(errorOf(await call('reschedule_booking', args, key.key)).error).toBe(
          'invalid_request',
        )
      expect(
        (
          await db
            .selectFrom('bookings')
            .select('status')
            .where('id', '=', booked.booking.id)
            .executeTakeFirstOrThrow()
        ).status,
      ).toBe('confirmed')
    })

    it('hides another host booking and a booking outside the key organization', async () => {
      const { host, booked } = await hostedBooking()
      const elsewhere = await f.organization()
      await f.member(host.userId, elsewhere)
      const wrongOrg = await createKey(host.userId, 'other-org', elsewhere)
      for (const key of [agent.key, wrongOrg.key]) {
        expect(
          errorOf(
            await call(
              'reschedule_booking',
              { bookingId: booked.booking.id, start: '2026-11-02T10:00:00Z' },
              key,
            ),
          ).error,
        ).toBe('booking_not_found')
      }
      expect(
        (
          await db
            .selectFrom('bookings')
            .select('status')
            .where('id', '=', booked.booking.id)
            .executeTakeFirstOrThrow()
        ).status,
      ).toBe('confirmed')
    })

    it('shares the per-user manage limit across host/invitee moves and keys', async () => {
      const { host, key, booked } = await hostedBooking()
      const second = await createKey(host.userId, 'second-host-move')
      const limited = appWith({ manage: { limit: 1, windowSeconds: 60 } })
      const moved = ok<Booked>(
        await call(
          'reschedule_booking',
          { bookingId: booked.booking.id, start: '2026-11-02T10:00:00Z' },
          key.key,
          limited,
        ),
      )
      expect(
        errorOf(
          await call(
            'reschedule_booking',
            { manageToken: booked.manageToken, start: '2026-11-02T11:00:00Z' },
            second.key,
            limited,
          ),
        ).error,
      ).toBe('rate_limited')
      expect(moved.manageToken === null).toBe(true)
      ok(await call('cancel_booking', { manageToken: booked.manageToken }, agent.key, limited))
    })
  })

  describe('API keys', () => {
    it('whoami names the key, its user and the organization it acts in', async () => {
      const me = ok<{
        user: { id: string }
        organization: { personal: boolean }
        principal: unknown
      }>(await call('whoami', {}))
      expect(me.user.id).toBe(agent.userId)
      expect(me.organization.personal).toBe(true)
      expect(me.principal).toEqual({
        kind: 'api_key',
        apiKeyId: agent.keyId,
        apiKeyScope: 'full',
      })
    })

    it('refuses disabled and deleted keys with 401', async () => {
      const disabled = await createKey(agent.userId, 'disabled')
      expect((await initialize(disabled.key)).status).toBe(200)
      await auth.api.updateApiKey({
        body: { keyId: disabled.keyId, userId: agent.userId, enabled: false },
      })
      const refused = await initialize(disabled.key)
      expect(refused.status).toBe(401)
      expect(refused.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"')

      const deleted = await createKey(agent.userId, 'deleted')
      await testDb.pool.query('DELETE FROM auth.apikey WHERE id = $1', [deleted.keyId])
      expect((await initialize(deleted.key)).status).toBe(401)
      expect((await initialize('hm_not-a-real-key')).status).toBe(401)
    })

    it("applies the key's rate limit to MCP requests as to REST", async () => {
      const limited = await createKey(agent.userId, 'limited')
      await auth.api.updateApiKey({
        body: { keyId: limited.keyId, userId: agent.userId, rateLimitMax: 1 },
      })
      expect((await initialize(limited.key)).status).toBe(200)
      const res = await initialize(limited.key)
      expect(res.status).toBe(429)
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
      // The same budget: REST is refused too.
      const rest = await app.request('/api/v1/me', {
        headers: { authorization: `Bearer ${limited.key}` },
      })
      expect(rest.status).toBe(429)
    })
  })

  describe('preview_booking_series', () => {
    const body = {
      firstLocalStart: '2026-11-02T09:00:00+01:00',
      rule: { pattern: 'weekly', count: 3 },
    }

    it('advertises the read tool while admission is off and refuses both modes', async () => {
      const client = await connect(agent.key)
      try {
        const { tools } = await client.listTools()
        const tool = tools.find(({ name }) => name === 'preview_booking_series')
        expect(tool?.description).toContain('recurrence_not_supported')
        expect(tool?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false })
        for (const target of [{ handle: 'ada' }, { teamSlug: 'Example-team' }]) {
          const result = await client.callTool({
            name: 'preview_booking_series',
            arguments: { ...target, slug: 'intro', ...body },
          })
          expect(errorOf(result as ToolResult)).toEqual({ error: 'recurrence_not_supported' })
        }
      } finally {
        await client.close()
      }
    })

    it('returns the same complete preview as REST for either direct hidden link', async () => {
      const host = await f.host({ name: 'Series host', handle: 'series-preview-host' })
      await f.schedule(host.userId, { overrides: [{ date: '2026-11-09', intervals: [] }] })
      const teamSlug = 'Preview-Team'
      const teamId = await f.organization(teamSlug)
      await f.member(host.userId, teamId, 'owner')
      const slug = 'preview-event'
      const personal = await f.eventType(host.organizationId, host.userId, { slug })
      const team = await f.eventType(teamId, null, { slug, hosts: [{ userId: host.userId }] })
      await db
        .updateTable('event_types')
        .set({
          is_hidden: true,
          recurrence: JSON.stringify({
            timeZone: 'Europe/Berlin',
            allowedPatterns: ['weekly'],
            maxOccurrences: 3,
          }),
        })
        .where('id', 'in', [personal, team])
        .execute()
      const enabled = appWith({}, false, undefined, { recurringBookingsEnabled: true })
      const tool = 'preview_booking_series'
      for (const [target, prefix] of [
        [{ handle: host.handle }, host.handle],
        [{ teamSlug }, `teams/${teamSlug}`],
      ] as const) {
        const result = ok(await call(tool, { ...target, slug, ...body }, agent.key, enabled))
        const response = await enabled.request(`/api/v1/public/${prefix}/${slug}/series-preview`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        expect(response.status).toBe(200)
        expect(result).toEqual(await response.json())
        expect(result).toMatchObject({
          canBook: false,
          timeZone: 'Europe/Berlin',
          occurrences: [
            { ordinal: 1, start: '2026-11-02T08:00:00Z', available: true },
            { ordinal: 2, start: '2026-11-09T08:00:00Z', available: false, reason: 'unavailable' },
            { ordinal: 3, start: '2026-11-16T08:00:00Z', available: true },
          ],
        })
      }
      expect(
        errorOf(
          await call(tool, { teamSlug: teamSlug.toLowerCase(), slug, ...body }, agent.key, enabled),
        ).error,
      ).toBe('event_type_not_found')
      expect(
        errorOf(
          await call(tool, { handle: host.handle, teamSlug, slug, ...body }, agent.key, enabled),
        ),
      ).toEqual({ error: 'invalid_request', message: 'Invalid series preview request' })

      await f.calendarBusy(host.userId, [], { now: NOW.subtract({ hours: 1 }) })
      expect(
        errorOf(await call(tool, { handle: host.handle, slug, ...body }, agent.key, enabled)),
      ).toEqual({
        error: 'calendar_sync_unavailable',
      })
    })

    it('counts previews against the shared per-user slot limiter', async () => {
      const limited = appWith({ slots: { limit: 1, windowSeconds: 60 } })
      const args = { handle: 'ada', slug: 'intro', ...body }
      expect(errorOf(await call('preview_booking_series', args, adaKey.key, limited)).error).toBe(
        'recurrence_not_supported',
      )
      expect(
        errorOf(
          await call(
            'find_available_slots',
            {
              handle: args.handle,
              slug: args.slug,
              timeZone: 'Europe/Berlin',
              startDate: '2026-11-02',
              endDate: '2026-11-02',
            },
            adaKey.key,
            limited,
          ),
        ).error,
      ).toBe('rate_limited')
    })
  })

  describe('booking series', () => {
    const tool = 'create_booking_series'
    const slug = 'series-event'
    const invitee = { name: 'Series invitee', email: 'series@example.test', timeZone: 'UTC' }
    const rule = { pattern: 'weekly', count: 2 }
    type Page = { slug: string; handle?: string; teamSlug?: string }

    async function makeEvent(team: boolean): Promise<Page & { id: string; hostUserId: string }> {
      const host = await f.host()
      await f.schedule(host.userId)
      const teamSlug = `Series-${randomUUID()}`
      const organizationId = team ? await f.organization(teamSlug) : host.organizationId
      if (team) await f.member(host.userId, organizationId, 'owner')
      const id = await f.eventType(organizationId, team ? null : host.userId, {
        slug,
        ...(team && { hosts: [{ userId: host.userId }] }),
      })
      await db
        .updateTable('event_types')
        .set({
          is_hidden: true,
          recurrence: JSON.stringify({
            timeZone: 'Europe/Berlin',
            allowedPatterns: ['weekly'],
            maxOccurrences: 2,
          }),
        })
        .where('id', '=', id)
        .execute()
      return {
        id,
        slug,
        hostUserId: host.userId,
        ...(team ? { teamSlug } : { handle: host.handle }),
      }
    }

    async function request(target: Page, enabled: ReturnType<typeof appWith>, localTime = '09:00') {
      // Only the public selector leaves the fixture. Its database ID is for assertions.
      const page = target.teamSlug
        ? { teamSlug: target.teamSlug, slug: target.slug }
        : { handle: target.handle, slug: target.slug }
      const previewInput = { ...page, firstLocalStart: `2026-11-02T${localTime}:00+01:00`, rule }
      const preview = ok<{
        canBook: boolean
        eventRevision: string
        occurrences: { ordinal: number; start: string; end: string }[]
      }>(await call('preview_booking_series', previewInput, agent.key, enabled))
      expect(preview.canBook).toBe(true)
      return { ...previewInput, invitee, expectedPreview: preview, idempotencyKey: randomUUID() }
    }

    it.each([false, true])(
      'creates and replays through a hidden direct link (team %s)',
      SERIALIZED,
      async (team) => {
        const target = await makeEvent(team)
        const enabled = appWith({}, false, undefined, { recurringBookingsEnabled: true })
        const args = await request(target, enabled)
        const { manageToken, ...created } = ok<CreateBookingSeriesResult>(
          await call(tool, args, agent.key, enabled),
        )
        expect(typeof manageToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(manageToken)).toBe(
          true,
        )
        expect(created).toEqual({
          seriesId: expect.any(String),
          replayed: false,
          occurrences: args.expectedPreview.occurrences.map(({ ordinal, start, end }) => ({
            id: expect.any(String),
            bookingId: expect.any(String),
            status: 'confirmed',
            ordinal,
            start: new Date(start).toISOString(),
            end: new Date(end).toISOString(),
          })),
        })
        expect(JSON.stringify(created).includes(manageToken as string)).toBe(false)

        const { manageToken: replayToken, ...replayed } = ok<CreateBookingSeriesResult>(
          await call(tool, args),
        )
        expect(replayToken === null).toBe(true)
        expect(replayed).toEqual({ ...created, replayed: true })
        expect(errorOf(await call(tool, { ...args, idempotencyKey: randomUUID() }))).toEqual({
          error: 'recurrence_not_supported',
        })
        expect(errorOf(await call(tool, { ...args, idempotencyKey: undefined }))).toEqual({
          error: 'recurrence_not_supported',
        })
        const unsafe = { ...args, invitee: { ...invitee, name: `${invitee.name}\u0000` } }
        expect(errorOf(await call(tool, unsafe))).toEqual({ error: 'recurrence_not_supported' })
        expect(errorOf(await call(tool, unsafe, agent.key, enabled)).error).toBe('invalid_request')
        expect(
          errorOf(await call(tool, { ...args, idempotencyKey: undefined }, agent.key, enabled)),
        ).toEqual({ error: 'invalid_idempotency_key' })
        expect(
          errorOf(await call(tool, { ...args, expectedPreview: null }, agent.key, enabled)),
        ).toEqual({
          error: 'invalid_recurrence',
        })
        expect(
          errorOf(
            await call(
              tool,
              { ...args, invitee: { ...invitee, name: 'Another invitee' } },
              agent.key,
              enabled,
            ),
          ),
        ).toEqual({ error: 'idempotency_key_reused' })
        const admissions = await db
          .selectFrom('booking_series_admissions')
          .select('event_type_id')
          .where('event_type_id', '=', target.id)
          .execute()
        expect(admissions).toHaveLength(1)
      },
    )

    it(
      'separates the committed admission cap from safe conflicts and replays',
      SERIALIZED,
      async () => {
        const target = await makeEvent(false)
        const enabled = appWith({}, false, undefined, { recurringBookingsEnabled: true })
        const first = await request(target, enabled)
        const invalidRule = { ...first, rule: { ...rule, count: 999 } }
        expect(errorOf(await call(tool, invalidRule, agent.key, enabled))).toEqual({
          error: 'invalid_recurrence',
        })
        const stale = {
          ...first,
          expectedPreview: { ...first.expectedPreview, eventRevision: '99999' },
        }
        expect(errorOf(await call(tool, stale, agent.key, enabled))).toEqual({
          error: 'series_changed',
        })
        ok(await call(tool, first, agent.key, enabled))
        expect(
          errorOf(await call(tool, { ...first, idempotencyKey: randomUUID() }, agent.key, enabled)),
        ).toEqual({
          error: 'series_unavailable',
        })
        const second = await request(target, enabled, '10:00')
        const { handle, slug, idempotencyKey, ...body } = second
        const response = await enabled.request(`/api/v1/public/${handle}/${slug}/booking-series`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${agent.key}`,
            'content-type': 'application/json',
            'idempotency-key': idempotencyKey,
          },
          body: JSON.stringify(body),
        })
        expect(response.status).toBe(201)
        const { manageToken, ...restCreated } = (await response.json()) as CreateBookingSeriesResult
        expect(typeof manageToken === 'string').toBe(true)
        const third = await request(target, enabled, '11:00')
        const limited = errorOf(await call(tool, third, agent.key, enabled))
        expect(limited.error).toBe('rate_limited')
        expect(limited.retryAfterSeconds).toBeGreaterThan(0)
        const replay = ok<CreateBookingSeriesResult>(await call(tool, first, agent.key, enabled))
        expect(replay.replayed).toBe(true)
        expect(replay.manageToken === null).toBe(true)
        const { manageToken: restReplayToken, ...restReplayed } = ok<CreateBookingSeriesResult>(
          await call(tool, second, agent.key, enabled),
        )
        expect(restReplayToken === null).toBe(true)
        expect(restReplayed).toEqual({ ...restCreated, replayed: true })
        const admissions = await db
          .selectFrom('booking_series_admissions')
          .select('event_type_id')
          .where('event_type_id', '=', target.id)
          .execute()
        expect(admissions).toHaveLength(2)
      },
    )

    it(
      'charges each series once against the same MCP limiter as a single booking',
      SERIALIZED,
      async () => {
        const target = await makeEvent(false)
        const limited = appWith({ book: { limit: 2, windowSeconds: 60 } }, false, undefined, {
          recurringBookingsEnabled: true,
        })
        const args = await request(target, limited)
        const book = {
          handle: target.handle,
          slug,
          start: '2026-11-02T10:00:00Z',
          invitee,
        }
        ok(await call(tool, args, agent.key, limited))
        ok(await call('create_booking', book, agent.key, limited))
        expect(errorOf(await call(tool, args, agent.key, limited)).error).toBe('rate_limited')
      },
    )

    it(
      'pages visible series and reads host and capability details with admission off',
      SERIALIZED,
      async () => {
        const target = await makeEvent(false)
        const [hostReader, bookerReader] = await Promise.all([
          createKey(target.hostUserId, 'series host', undefined, 'read'),
          createKey(agent.userId, 'series booker', undefined, 'bookings'),
        ])
        const enabled = appWith({}, false, undefined, { recurringBookingsEnabled: true })
        const list = 'list_booking_series'
        const get = 'get_booking_series'
        expect(ok(await call(list, {}, hostReader.key))).toEqual({ data: [], nextAfter: null })
        const first = ok<CreateBookingSeriesResult>(
          await call(tool, await request(target, enabled), agent.key, enabled),
        )
        const second = ok<CreateBookingSeriesResult>(
          await call(tool, await request(target, enabled, '10:00'), agent.key, enabled),
        )
        type Page = { data: { seriesId: string }[]; nextAfter: string | null }
        const page = ok<Page>(await call(list, { limit: 1 }, hostReader.key))
        expect(page.data).toHaveLength(1)
        expect(page.nextAfter).toBe(page.data[0]?.seriesId)
        const next = ok<Page>(await call(list, { limit: 1, after: page.nextAfter }, hostReader.key))
        expect(next.data).toHaveLength(1)
        expect(next.nextAfter).toBeNull()
        expect([...page.data, ...next.data].map(({ seriesId }) => seriesId).sort()).toEqual(
          [first.seriesId, second.seriesId].sort(),
        )
        expect(errorOf(await call(list, { limit: 101 }, hostReader.key)).error).toBe(
          'invalid_request',
        )
        expect(ok(await call(list, {}, bookerReader.key))).toEqual({ data: [], nextAfter: null })
        const { seriesId, manageToken } = first
        const host = ok<BookingSeriesDetail>(await call(get, { seriesId }, hostReader.key))
        expect(host.access).toBe('host')
        expect(host.occurrences).toMatchObject(first.occurrences)
        const bookerResponse = await call(get, { seriesManageToken: manageToken }, bookerReader.key)
        const booker = ok<BookingSeriesDetail>(bookerResponse)
        expect(booker.access).toBe('booker')
        expect(booker.occurrences).toMatchObject(first.occurrences)
        expect(JSON.stringify(bookerResponse).includes(manageToken as string)).toBe(false)

        const unknown = { error: 'series_not_found' }
        expect(errorOf(await call(get, { seriesId }, bookerReader.key))).toEqual(unknown)
        expect(errorOf(await call(get, { seriesId: 'malformed-id' }, hostReader.key))).toEqual(
          unknown,
        )
        expect(
          errorOf(await call(get, { seriesManageToken: 'malformed-token' }, bookerReader.key)),
        ).toEqual(unknown)
        const ambiguous = await call(
          get,
          { seriesId, seriesManageToken: manageToken },
          bookerReader.key,
        )
        expect(errorOf(ambiguous).error).toBe('invalid_request')
        expect(JSON.stringify(ambiguous).includes(manageToken as string)).toBe(false)
      },
    )

    it(
      'shares the manage limit with existing booking tools for capability reads',
      SERIALIZED,
      async () => {
        const limited = appWith({ manage: { limit: 1, windowSeconds: 60 } })
        const selector = { seriesManageToken: 'invalid' }
        expect(errorOf(await call('get_booking_series', selector, adaKey.key, limited)).error).toBe(
          'series_not_found',
        )
        const result = errorOf(
          await call('cancel_booking', { manageToken: 'invalid' }, adaKey.key, limited),
        )
        expect(result.error).toBe('rate_limited')
        expect(result.retryAfterSeconds).toBeGreaterThan(0)
        expect(errorOf(await call('get_booking_series', selector, adaKey.key, limited)).error).toBe(
          'rate_limited',
        )
      },
    )

    it('cancels a series through both MCP modes while admission is off', SERIALIZED, async () => {
      const target = await makeEvent(false)
      const [host, booker, reader] = await Promise.all([
        createKey(target.hostUserId, 'series host', undefined, 'bookings'),
        createKey(agent.userId, 'series booker', undefined, 'bookings'),
        createKey(agent.userId, 'series reader', undefined, 'read'),
      ])
      const enabled = appWith({}, false, undefined, { recurringBookingsEnabled: true })
      const { seriesId, manageToken, occurrences } = ok<CreateBookingSeriesResult>(
        await call(tool, await request(target, enabled), agent.key, enabled),
      )
      if (!manageToken) throw new Error('Series creation did not issue a capability')
      const { revision } = ok<BookingSeriesDetail>(
        await call('get_booking_series', { seriesId }, host.key),
      )
      const cancel = 'cancel_booking_series'
      const following = {
        scope: 'following',
        fromOrdinal: 2,
        expectedRevision: revision,
        idempotencyKey: randomUUID(),
      }
      const managed = { ...following, seriesManageToken: manageToken }
      expect(errorOf(await call(cancel, managed, reader.key)).error).toBe('insufficient_scope')
      expect(errorOf(await call(cancel, { ...following, seriesId }, booker.key))).toEqual({
        error: 'series_not_found',
      })
      const ambiguous = await call(cancel, { ...managed, seriesId }, booker.key)
      expect(errorOf(ambiguous)).toEqual({
        error: 'invalid_request',
        message: 'Invalid series cancellation request',
      })
      expect(JSON.stringify(ambiguous).includes(manageToken)).toBe(false)
      const extra = await call(
        cancel,
        { ...managed, [manageToken]: 'unexpected field' },
        booker.key,
      )
      expect(JSON.stringify(extra).includes(manageToken)).toBe(false)
      expect(errorOf(extra).error).toBe('invalid_request')

      const result = await call(cancel, managed, booker.key)
      const tail = ok<CancelBookingSeriesResult>(result)
      expect(JSON.stringify(result).includes(manageToken)).toBe(false)
      expect(tail).toEqual({
        seriesId,
        revision: (BigInt(revision) + 1n).toString(),
        replayed: false,
        affected: [{ ...occurrences[1], status: 'cancelled' }],
        unchanged: [occurrences[0]],
      })
      expect(ok(await call(cancel, managed, booker.key))).toEqual({ ...tail, replayed: true })

      const all = {
        seriesId,
        scope: 'all',
        expectedRevision: revision,
        idempotencyKey: randomUUID(),
      }
      expect(errorOf(await call(cancel, all, host.key))).toEqual({ error: 'series_changed' })
      expect(ok(await call(cancel, { ...all, expectedRevision: tail.revision }, host.key))).toEqual(
        {
          seriesId,
          revision: (BigInt(tail.revision) + 1n).toString(),
          replayed: false,
          affected: [{ ...occurrences[0], status: 'cancelled' }],
          unchanged: tail.affected,
        },
      )
    })

    it.each(['reschedule_booking', 'cancel_booking'])(
      '%s answers a requested occurrence and replays the original input with admission off',
      SERIALIZED,
      async (action) => {
        const target = await makeEvent(false)
        const [host, booker, reader] = await Promise.all([
          createKey(target.hostUserId, 'series host', undefined, 'bookings'),
          createKey(agent.userId, 'series booker', undefined, 'bookings'),
          createKey(agent.userId, 'series reader', undefined, 'read'),
        ])
        const enabled = appWith({}, false, undefined, { recurringBookingsEnabled: true })
        const { manageToken, occurrences } = ok<CreateBookingSeriesResult>(
          await call(tool, await request(target, enabled), agent.key, enabled),
        )
        const member = occurrences[1]
        if (!member || !manageToken) throw new Error('Series fixture is incomplete')
        const { pendingReschedule } = ok<{ pendingReschedule: { id: string } }>(
          await call(
            'request_reschedule',
            { bookingId: member.bookingId, idempotencyKey: randomUUID() },
            host.key,
          ),
        )
        const { revision } = ok<BookingSeriesDetail>(
          await call('get_booking_series', { seriesManageToken: manageToken }, booker.key),
        )
        const input = {
          seriesManageToken: manageToken,
          ordinal: member.ordinal,
          expectedRevision: revision,
          ...(action === 'reschedule_booking'
            ? { start: '2026-11-09T10:00:00Z' }
            : { reason: 'Plans changed' }),
          rescheduleRequestId: pendingReschedule.id,
        }
        expect(errorOf(await call(action, input, reader.key)).error).toBe('insufficient_scope')
        for (const invalid of [
          { ...input, expectedRevision: undefined },
          { ...input, ordinal: undefined },
          { ...input, manageToken },
          { ...input, bookingId: member.bookingId },
          { ...input, [manageToken]: true },
        ]) {
          const response = await call(action, invalid, booker.key)
          expect(JSON.stringify(response).includes(manageToken)).toBe(false)
          expect(errorOf(response).error).toBe('invalid_request')
        }
        expect(errorOf(await call(action, { ...input, ordinal: 3 }, booker.key))).toEqual({
          error: 'booking_not_found',
        })
        const result = await call(action, input, booker.key)
        expect(JSON.stringify(result).includes(manageToken)).toBe(false)
        const answer = ok(result)
        if (action === 'reschedule_booking')
          expect(answer).toMatchObject({
            booking: { rescheduledFromId: member.bookingId },
            manageToken: null,
          })
        else
          expect(answer).toMatchObject({
            id: member.bookingId,
            status: 'cancelled',
            cancelReason: 'Plans changed',
          })
        expect(ok(await call(action, input, booker.key))).toEqual(answer)
        expect(
          errorOf(await call(action, { ...input, rescheduleRequestId: undefined }, booker.key)),
        ).toEqual({
          error: 'series_changed',
        })
      },
    )

    it.each(['reschedule_booking', 'cancel_booking'])(
      '%s charges series and ordinary invitee modes against the same per-user limit',
      async (action) => {
        const limited = appWith({ manage: { limit: 1, windowSeconds: 60 } })
        const fields = action === 'reschedule_booking' ? { start: '2026-11-09T10:00:00Z' } : {}
        expect(
          errorOf(
            await call(
              action,
              {
                seriesManageToken: 'invalid',
                ordinal: 1,
                expectedRevision: '1',
                ...fields,
              },
              adaKey.key,
              limited,
            ),
          ).error,
        ).toBe('booking_not_found')
        expect(
          errorOf(await call(action, { manageToken: 'invalid', ...fields }, adaKey.key, limited))
            .error,
        ).toBe('rate_limited')
      },
    )

    it('shares the single-booking cancellation limit', async () => {
      const limited = appWith({ manage: { limit: 1, windowSeconds: 60 } })
      const args = {
        seriesManageToken: 'invalid',
        scope: 'all',
        expectedRevision: '1',
        idempotencyKey: randomUUID(),
      }
      expect(errorOf(await call('cancel_booking_series', args, adaKey.key, limited))).toEqual({
        error: 'series_not_found',
      })
      const result = errorOf(
        await call('cancel_booking', { manageToken: 'invalid' }, adaKey.key, limited),
      )
      expect(result.error).toBe('rate_limited')
      expect(result.retryAfterSeconds).toBeGreaterThan(0)
    })
  })

  describe('find_available_slots', () => {
    it('validates the selected location when finding slots', async () => {
      expect(
        errorOf(
          await call('find_available_slots', {
            handle: 'ada',
            slug: 'intro',
            timeZone: 'UTC',
            startDate: '2026-11-02',
            endDate: '2026-11-02',
            locationOptionId: 'missing',
          }),
        ).error,
      ).toBe('invalid_location_choice')
    })

    it('reads the dates in the requested time zone and gives each slot in UTC and in it', async () => {
      const berlin = ok<{
        eventType: { title: string; questions: unknown[]; host: { timeZone: string } }
        timeZone: string
        slots: { start: string; end: string; localStart: string; localEnd: string }[]
      }>(
        await call('find_available_slots', {
          handle: 'ada',
          slug: 'intro',
          timeZone: 'europe/berlin',
          startDate: '2026-11-02',
          endDate: '2026-11-02',
        }),
      )
      expect(berlin.timeZone).toBe('Europe/Berlin')
      expect(berlin.eventType).toMatchObject({
        title: 'Intro call',
        questions: [{ id: 'topic', label: 'Topic', type: 'short_text', required: true }],
        host: { timeZone: 'Europe/Berlin' },
      })
      expect(berlin.slots).toHaveLength(16)
      expect(berlin.slots[0]).toEqual({
        start: '2026-11-02T08:00:00.000Z',
        end: '2026-11-02T08:30:00.000Z',
        localStart: '2026-11-02T09:00:00+01:00',
        localEnd: '2026-11-02T09:30:00+01:00',
      })

      // 2 November in Tokyo ends at 15:00Z, so only Berlin's morning is left.
      const tokyo = ok<{ slots: { start: string; localStart: string }[] }>(
        await call('find_available_slots', {
          handle: 'ada',
          slug: 'intro',
          timeZone: 'Asia/Tokyo',
          startDate: '2026-11-02',
          endDate: '2026-11-02',
        }),
      )
      expect(tokyo.slots.at(-1)).toMatchObject({
        start: '2026-11-02T14:30:00.000Z',
        localStart: '2026-11-02T23:30:00+09:00',
      })
      expect(tokyo.slots).toHaveLength(14)
    })

    it('cuts the hour a daylight saving change adds to a 62-day search', async () => {
      // New York leaves daylight saving time on 1 November, so these 62 days last
      // 62 × 24 + 1 hours, one more than the slots service takes.
      const result = ok<{ slots: { start: string }[] }>(
        await call('find_available_slots', {
          handle: 'ada',
          slug: 'intro',
          timeZone: 'America/New_York',
          maxSlots: 500,
          startDate: '2026-10-02',
          endDate: '2026-12-02',
        }),
      )
      expect(result.slots.length).toBeGreaterThan(100)
      expect(result.slots.at(-1)?.start.startsWith('2026-12-02')).toBe(true)
    })

    it('bounds both structured and text slot results by default and returns a continuation', async () => {
      const raw = await call('find_available_slots', {
        handle: 'ada',
        slug: 'intro',
        timeZone: 'Europe/Berlin',
        startDate: '2026-11-02',
        endDate: '2027-01-01',
      })
      const result = ok<{ slots: { start: string }[]; nextAfter: string | null }>(raw)
      expect(result.slots).toHaveLength(100)
      expect(result.nextAfter).toBe(result.slots.at(-1)?.start)
      const text = JSON.parse((raw.content as { text: string }[])[0]?.text ?? 'null')
      expect(text).toEqual(result)
      expect(JSON.stringify(raw).length).toBeLessThan(50_000)
    })

    it.each([7, 16])(
      'paginates in pages of %s without gaps and terminates at the end',
      async (limit) => {
        const query = {
          handle: 'ada',
          slug: 'intro',
          timeZone: 'Europe/Berlin',
          startDate: '2026-11-02',
          endDate: '2026-11-06',
        }
        type Page = {
          slots: { start: string; end: string; localStart: string; localEnd: string }[]
          nextAfter: string | null
        }
        const all = ok<Page>(await call('find_available_slots', { ...query, maxSlots: 500 }))
        expect(all.nextAfter).toBeNull()
        expect(all.slots.length).toBeGreaterThan(7)
        const collected: Page['slots'] = []
        let after: string | undefined
        for (let count = 0; count < 20; count++) {
          const page = ok<Page>(
            await call('find_available_slots', {
              ...query,
              maxSlots: limit,
              ...(after && { after }),
            }),
          )
          expect(page.slots.length).toBeLessThanOrEqual(limit)
          collected.push(...page.slots)
          if (page.nextAfter === null) break
          expect(page.nextAfter).toBe(page.slots.at(-1)?.start)
          expect(page.nextAfter).not.toBe(after)
          after = page.nextAfter
        }
        expect(collected).toEqual(all.slots)
        const empty = ok<Page>(
          await call('find_available_slots', { ...query, after: '2026-11-07T00:00:00Z' }),
        )
        expect(empty.slots).toEqual([])
        expect(empty.nextAfter).toBeNull()
      },
    )

    it('ends an exactly full final slot page without a continuation', async () => {
      const query = {
        handle: 'ada',
        slug: 'intro',
        timeZone: 'Europe/Berlin',
        startDate: '2026-11-05',
        endDate: '2026-11-05',
      }
      type Page = { slots: { start: string }[]; nextAfter: string | null }
      const all = ok<Page>(await call('find_available_slots', { ...query, maxSlots: 500 }))
      expect(all.slots.length).toBeGreaterThan(1)
      const exact = ok<Page>(
        await call('find_available_slots', { ...query, maxSlots: all.slots.length }),
      )
      expect(exact.slots).toEqual(all.slots)
      expect(exact.nextAfter).toBeNull()
      const after = all.slots[0]?.start
      const final = ok<Page>(
        await call('find_available_slots', { ...query, after, maxSlots: all.slots.length - 1 }),
      )
      expect(final.slots).toEqual(all.slots.slice(1))
      expect(final.nextAfter).toBeNull()
    })

    it('compares continuation instants by time rather than their UTC-offset spelling', async () => {
      const query = {
        handle: 'ada',
        slug: 'intro',
        timeZone: 'Europe/Berlin',
        startDate: '2026-11-02',
        endDate: '2026-11-02',
        maxSlots: 3,
      }
      type Page = { slots: { start: string }[]; nextAfter: string }
      const first = ok<Page>(await call('find_available_slots', query))
      const after = Temporal.Instant.from(first.nextAfter)
        .toZonedDateTimeISO('Asia/Tokyo')
        .toString({ timeZoneName: 'never' })
      const offset = ok<Page>(await call('find_available_slots', { ...query, after }))
      const utc = ok<Page>(await call('find_available_slots', { ...query, after: first.nextAfter }))
      expect(offset).toEqual(utc)
      expect(offset.slots[0]?.start).toBe('2026-11-02T09:30:00.000Z')
    })

    it.each([
      [{ maxSlots: 0 }],
      [{ maxSlots: 501 }],
      [{ maxSlots: 1.5 }],
      [{ maxSlots: '10' }],
      [{ after: 'not-an-instant' }],
      [{ after: '2026-11-02' }],
    ])('refuses invalid pagination input %j', async (change) => {
      const result = await call('find_available_slots', {
        handle: 'ada',
        slug: 'intro',
        timeZone: 'Europe/Berlin',
        startDate: '2026-11-02',
        endDate: '2026-11-02',
        ...change,
      })
      expect(errorOf(result).error).toBe('invalid_request')
    })

    it.each([
      [{ timeZone: '+01:00' }, 'invalid_time_zone'],
      [{ timeZone: 'Mars/Olympus' }, 'invalid_time_zone'],
      [{ startDate: '2026-11-03', endDate: '2026-11-02' }, 'invalid_range'],
      [{ startDate: '2026-11-01', endDate: '2027-01-15' }, 'range_too_long'],
      [{ slug: 'nope' }, 'event_type_not_found'],
      [{ startDate: '2026-11-31' }, 'invalid_request'],
    ])('answers %j with %s', async (change, code) => {
      const result = await call('find_available_slots', {
        handle: 'ada',
        slug: 'intro',
        timeZone: 'Europe/Berlin',
        startDate: '2026-11-02',
        endDate: '2026-11-02',
        ...change,
      })
      expect(errorOf(result).error).toBe(code)
    })
  })

  describe('booking', () => {
    it('books a slot as an agent, then refuses the same slot', async () => {
      const booked = ok<Booked>(await call('create_booking', bookingArgs('2026-11-02T08:00:00Z')))
      expect(booked.booking).toMatchObject({
        status: 'confirmed',
        start: '2026-11-02T08:00:00.000Z',
        source: 'mcp',
      })
      expect(booked.manageToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(booked.replayed).toBe(false)
      const row = await testDb.pool.query('SELECT source, api_key_id FROM bookings WHERE id = $1', [
        booked.booking.id,
      ])
      expect(row.rows).toEqual([{ source: 'mcp', api_key_id: agent.keyId }])

      const again = await call(
        'create_booking',
        bookingArgs('2026-11-02T08:00:00Z', {
          invitee: { name: 'Someone', email: 's@example.com', timeZone: 'UTC' },
        }),
      )
      expect(errorOf(again)).toEqual({
        error: 'slot_unavailable',
        message: 'This time is not available',
      })
    })

    it('lets exactly one of concurrent bookings of one slot succeed', SERIALIZED, async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          call(
            'create_booking',
            bookingArgs('2026-11-02T08:30:00Z', {
              invitee: { name: `Invitee ${i}`, email: `i${i}@example.com`, timeZone: 'UTC' },
            }),
          ),
        ),
      )
      expect(results.filter((r) => !r.isError)).toHaveLength(1)
      for (const r of results.filter((r) => r.isError)) {
        expect(['slot_taken', 'slot_unavailable']).toContain(errorOf(r).error)
      }
    })

    it('refuses invalid bookings with the REST codes', async () => {
      const noAnswer = await call(
        'create_booking',
        bookingArgs('2026-11-02T09:00:00Z', { responses: {} }),
      )
      expect(errorOf(noAnswer).error).toBe('invalid_responses')
      const badEmail = await call(
        'create_booking',
        bookingArgs('2026-11-02T09:00:00Z', {
          invitee: { name: 'G', email: 'nope', timeZone: 'UTC' },
        }),
      )
      expect(errorOf(badEmail)).toMatchObject({
        error: 'invalid_request',
        message: expect.stringMatching(/invitee\.email/),
      })
      const offGrid = await call('create_booking', bookingArgs('2026-11-02T09:10:00Z'))
      expect(errorOf(offGrid).error).toBe('slot_unavailable')
    })

    it('replays a retry with the same idempotencyKey, scoped to the API key', async () => {
      const idempotencyKey = randomUUID()
      const first = ok<Booked>(
        await call('create_booking', bookingArgs('2026-11-02T10:00:00Z', { idempotencyKey })),
      )
      const retry = ok<Booked>(
        await call('create_booking', bookingArgs('2026-11-02T10:00:00Z', { idempotencyKey })),
      )
      expect(retry).toEqual({ booking: first.booking, manageToken: null, replayed: true })

      const different = await call(
        'create_booking',
        bookingArgs('2026-11-02T10:30:00Z', { idempotencyKey }),
      )
      expect(errorOf(different).error).toBe('idempotency_key_reused')

      // Another key's agent, and the anonymous booking page, have scopes of their own.
      const other = ok<Booked>(
        await call(
          'create_booking',
          bookingArgs('2026-11-02T11:00:00Z', { idempotencyKey }),
          adaKey.key,
        ),
      )
      expect(other.booking.id).not.toBe(first.booking.id)
      const page = await app.request('/api/v1/public/ada/intro/bookings', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
        body: JSON.stringify({
          start: '2026-11-02T11:30:00Z',
          invitee: { name: 'Grace Hopper', email: 'grace@example.com', timeZone: 'UTC' },
          responses: { topic: 'Compilers' },
        }),
      })
      expect(page.status).toBe(201)
    })

    it('reschedules and cancels with the manage token, never logging it', async () => {
      const lines: string[] = []
      const spies = (['log', 'info', 'warn', 'error'] as const).map((m) =>
        vi.spyOn(console, m).mockImplementation((...args) => {
          lines.push(args.map(String).join(' '))
        }),
      )
      const tokens: string[] = []
      try {
        const booked = ok<Booked>(await call('create_booking', bookingArgs('2026-11-02T12:00:00Z')))
        tokens.push(booked.manageToken as string)
        const moved = ok<Booked>(
          await call('reschedule_booking', {
            manageToken: booked.manageToken,
            start: '2026-11-02T12:30:00Z',
          }),
        )
        tokens.push(moved.manageToken as string)
        expect(moved.booking).toMatchObject({
          start: '2026-11-02T12:30:00.000Z',
          status: 'confirmed',
          source: 'mcp',
          rescheduledFromId: booked.booking.id,
        })
        expect(moved.manageToken).not.toBe(booked.manageToken)

        const retry = await call('reschedule_booking', {
          manageToken: booked.manageToken,
          start: '2026-11-02T13:00:00Z',
        })
        expect(errorOf(retry).error).toBe('booking_cancelled')

        const cancelled = ok<{ status: string; cancelReason: string | null }>(
          await call('cancel_booking', { manageToken: moved.manageToken, reason: 'Plans changed' }),
        )
        expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'Plans changed' })
        const attribution = await db
          .selectFrom('bookings')
          .select(['id', 'source', 'api_key_id', 'cancelled_source', 'cancelled_api_key_id'])
          .where('id', 'in', [booked.booking.id, moved.booking.id])
          .execute()
        expect(attribution).toEqual(
          expect.arrayContaining(
            [booked.booking.id, moved.booking.id].map((id) => ({
              id,
              source: 'mcp',
              api_key_id: agent.keyId,
              cancelled_source: 'mcp',
              cancelled_api_key_id: agent.keyId,
            })),
          ),
        )
        expect(
          await db
            .selectFrom('organization_operations')
            .select(['booking_id', 'actor_user_id', 'source', 'api_key_id'])
            .where('booking_id', 'in', [booked.booking.id, moved.booking.id])
            .execute(),
        ).toEqual([
          {
            booking_id: moved.booking.id,
            actor_user_id: agent.userId,
            source: 'mcp',
            api_key_id: agent.keyId,
          },
        ])
        const twice = await call('cancel_booking', { manageToken: moved.manageToken })
        expect(errorOf(twice).error).toBe('booking_cancelled')
        const unknown = await call('cancel_booking', { manageToken: 'x'.repeat(43) })
        expect(errorOf(unknown).error).toBe('booking_not_found')
      } finally {
        for (const spy of spies) spy.mockRestore()
      }
      expect(tokens).toHaveLength(2)
      for (const token of tokens) {
        expect(lines.some((l) => l.includes(token))).toBe(false)
      }
    })

    it("lists and cancels the host's bookings with the host's key", async () => {
      const booked = ok<Booked>(await call('create_booking', bookingArgs('2026-11-02T14:00:00Z')))

      const page = ok<{ data: { id: string; source: string }[]; nextCursor: string | null }>(
        await call(
          'list_bookings',
          { from: '2026-11-02T14:00:00Z', to: '2026-11-02T15:00:00Z', limit: 10 },
          adaKey.key,
        ),
      )
      expect(page.data.map((b) => b.id)).toEqual([booked.booking.id])
      expect(page.nextCursor).toBeNull()
      // The agent hosts nothing.
      expect(ok<{ data: unknown[] }>(await call('list_bookings', {})).data).toEqual([])

      const notMine = await call('cancel_booking', { bookingId: booked.booking.id })
      expect(errorOf(notMine).error).toBe('booking_not_found')
      const cancelled = ok<{ id: string; status: string }>(
        await call('cancel_booking', { bookingId: booked.booking.id }, adaKey.key),
      )
      expect(cancelled).toMatchObject({ id: booked.booking.id, status: 'cancelled' })
      expect(
        await db
          .selectFrom('bookings')
          .select(['source', 'api_key_id', 'cancelled_source', 'cancelled_api_key_id'])
          .where('id', '=', booked.booking.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        source: 'mcp',
        api_key_id: agent.keyId,
        cancelled_source: 'mcp',
        cancelled_api_key_id: adaKey.keyId,
      })
    })

    it('records the cancelling MCP key on a web booking, retaining it after key deletion', async () => {
      const response = await app.request('/api/v1/public/ada/intro/bookings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          start: '2026-11-03T10:00:00Z',
          invitee: { name: 'Grace Hopper', email: 'grace@example.com', timeZone: 'UTC' },
          responses: { topic: 'Compilers' },
        }),
      })
      expect(response.status).toBe(201)
      const booked = (await response.json()) as Booked
      const key = await createKey(agent.userId, 'cancellation audit')
      const cancelled = ok<Record<string, unknown>>(
        await call('cancel_booking', { manageToken: booked.manageToken }, key.key),
      )
      expect(cancelled).toMatchObject({ id: booked.booking.id, status: 'cancelled', source: 'web' })
      for (const field of [
        'apiKeyId',
        'cancelledSource',
        'cancelledApiKeyId',
        'cancelled_source',
        'cancelled_api_key_id',
      ]) {
        expect(cancelled).not.toHaveProperty(field)
      }
      expect(JSON.stringify(cancelled)).not.toContain(key.keyId)
      await testDb.pool.query('DELETE FROM auth.apikey WHERE id = $1', [key.keyId])
      expect(
        await db
          .selectFrom('bookings')
          .select(['source', 'api_key_id', 'cancelled_source', 'cancelled_api_key_id'])
          .where('id', '=', booked.booking.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        source: 'web',
        api_key_id: null,
        cancelled_source: 'mcp',
        cancelled_api_key_id: key.keyId,
      })
    })

    it('records api rather than mcp when the host cancels through REST', async () => {
      const booked = ok<Booked>(await call('create_booking', bookingArgs('2026-11-03T11:00:00Z')))
      const response = await app.request(`/api/v1/bookings/${booked.booking.id}/cancel`, {
        method: 'POST',
        headers: { authorization: `Bearer ${adaKey.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'Host cancelled through REST' }),
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        id: booked.booking.id,
        status: 'cancelled',
        source: 'mcp',
      })
      expect(
        await db
          .selectFrom('bookings')
          .select(['source', 'api_key_id', 'cancelled_source', 'cancelled_api_key_id'])
          .where('id', '=', booked.booking.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        source: 'mcp',
        api_key_id: agent.keyId,
        cancelled_source: 'api',
        cancelled_api_key_id: adaKey.keyId,
      })
    })

    it('lists host bookings newest first with descending continuation', async () => {
      const ids = []
      for (const hour of ['09', '10', '11'])
        ids.push(
          await f.booking(
            ada.organizationId,
            [ada.userId],
            `2026-11-11T${hour}:00Z`,
            `2026-11-11T${hour}:30Z`,
            { status: 'cancelled' },
          ),
        )
      const args = {
        order: 'desc',
        status: 'cancelled',
        from: '2026-11-11T00:00:00Z',
        to: '2026-11-12T00:00:00Z',
        limit: 2,
      }
      const first = ok<{ data: { id: string }[]; nextCursor: string }>(
        await call('list_bookings', args, adaKey.key),
      )
      const last = ok<{ data: { id: string }[]; nextCursor: null }>(
        await call('list_bookings', { ...args, cursor: first.nextCursor }, adaKey.key),
      )
      expect([...first.data, ...last.data].map((b) => b.id)).toEqual(ids.toReversed())
      expect(last.nextCursor).toBeNull()
      expect(ok<{ data: unknown[] }>(await call('list_bookings', args)).data).toEqual([])
      expect(errorOf(await call('list_bookings', { order: 'newest' }, adaKey.key)).error).toBe(
        'invalid_request',
      )
      const ended = ok<{ data: { id: string }[] }>(
        await call('list_bookings', { ...args, endTo: '2026-11-11T10:30:00Z' }, adaKey.key),
      )
      expect(ended.data.map((b) => b.id)).toEqual(ids.slice(0, 2).toReversed())
      const inProgress = ok<{ data: { id: string }[] }>(
        await call(
          'list_bookings',
          { ...args, limit: 3, endAfter: '2026-11-11T10:15:00Z' },
          adaKey.key,
        ),
      )
      expect(inProgress.data.map((b) => b.id)).toEqual(ids.slice(1).toReversed())
      expect(errorOf(await call('list_bookings', { endAfter: 'invalid' }, adaKey.key)).error).toBe(
        'invalid_request',
      )
    })

    it('needs exactly one of bookingId and manageToken to cancel', async () => {
      for (const args of [{}, { bookingId: randomUUID(), manageToken: 'x'.repeat(43) }]) {
        expect(errorOf(await call('cancel_booking', args))).toMatchObject({
          error: 'invalid_request',
          message: expect.stringMatching(/exactly one/),
        })
      }
    })

    it('counts create_booking per user, across keys: the 11th call in a minute is refused', async () => {
      const real = appWith({ book: PUBLIC_RATE_LIMITS.book })
      const busy = await f.host({ name: 'Busy Agent', handle: null })
      const first = await createKey(busy.userId, 'first')
      const second = await createKey(busy.userId, 'second')
      const other = await f.host({ name: 'Other Agent', handle: null })
      const otherKey = await createKey(other.userId, 'other')
      // Not a slot, so nothing is booked, but every call counts.
      const args = bookingArgs('2026-11-02T09:10:00Z')
      const client = await connect(first.key, real)
      try {
        for (let i = 0; i < PUBLIC_RATE_LIMITS.book.limit; i++) {
          const result = await client.callTool({ name: 'create_booking', arguments: args })
          expect(errorOf(result as ToolResult).error).toBe('slot_unavailable')
        }
        const eleventh = await client.callTool({ name: 'create_booking', arguments: args })
        expect(errorOf(eleventh as ToolResult)).toMatchObject({
          error: 'rate_limited',
          retryAfterSeconds: expect.any(Number),
        })
      } finally {
        await client.close()
      }
      // Another key of the same user shares the count; another user does not.
      expect(errorOf(await call('create_booking', args, second.key, real)).error).toBe(
        'rate_limited',
      )
      expect(errorOf(await call('create_booking', args, otherKey.key, real)).error).toBe(
        'slot_unavailable',
      )
    })

    it('counts find_available_slots and the manage-token tools per user too', async () => {
      const once = { limit: 1, windowSeconds: 60 }
      const limited = appWith({ slots: once, manage: once })
      const busy = await f.host({ name: 'Busy Agent', handle: null })
      const first = await createKey(busy.userId, 'first')
      const second = await createKey(busy.userId, 'second')
      const other = await f.host({ name: 'Other Agent', handle: null })
      const otherKey = await createKey(other.userId, 'other')
      const slotArgs = {
        handle: 'ada',
        slug: 'intro',
        timeZone: 'UTC',
        startDate: '2026-11-03',
        endDate: '2026-11-03',
      }
      ok(await call('find_available_slots', slotArgs, first.key, limited))
      expect(
        errorOf(await call('find_available_slots', slotArgs, second.key, limited)),
      ).toMatchObject({ error: 'rate_limited' })
      ok(await call('find_available_slots', slotArgs, otherKey.key, limited))

      // Rescheduling and cancelling with a manage token share one count.
      const booked = ok<Booked>(
        await call('create_booking', bookingArgs('2026-11-03T08:00:00Z'), first.key, limited),
      )
      const moved = ok<Booked>(
        await call(
          'reschedule_booking',
          { manageToken: booked.manageToken, start: '2026-11-03T08:30:00Z' },
          first.key,
          limited,
        ),
      )
      expect(
        errorOf(
          await call('cancel_booking', { manageToken: moved.manageToken }, second.key, limited),
        ),
      ).toMatchObject({ error: 'rate_limited' })
      ok(await call('cancel_booking', { manageToken: moved.manageToken }, otherKey.key, limited))
    })
  })
})
