// Real keys, MCP transport and REST parity against an owned throwaway database.
import '@hono/zod-openapi'
import { randomBytes, randomUUID } from 'node:crypto'
import { type Auth, createAuth, createAuthPool, createCallerResolver } from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import {
  DEFAULT_NOTIFICATIONS,
  listEventTypeCatalog,
  listScheduleCatalog,
  MAX_SCHEDULE_OVERRIDES,
  putProfile,
} from '@hourmere/scheduling'
import {
  createFixtures,
  createTestTeam,
  createTestUser,
  domainError,
  type Fixtures,
  type TestTeam,
  type TestUser,
  testContext,
} from '@hourmere/scheduling/testing'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { eventTypeRoutes } from '../routes/event-types.ts'
import { profileRoutes } from '../routes/profile.ts'
import { scheduleRoutes } from '../routes/schedules.ts'
import { catalogTools } from './catalog.ts'
import { mcpEndpoint } from './endpoint.ts'
import { whoamiTool } from './whoami.ts'

const serverUrl = process.env.DATABASE_URL
const PUBLIC_URL = 'http://localhost:4188'
type Result = { isError?: boolean; content?: unknown; structuredContent?: unknown }
type Page = { data: { id: string; [key: string]: unknown }[]; nextAfter: string | null }

describe.skipIf(!serverUrl)('MCP configuration catalog with real keys', () => {
  let testDb: TestDatabase
  let db: Db
  let authPool: pg.Pool
  let auth: Auth
  let f: Fixtures
  let ada: TestUser
  let grace: TestUser
  let admin: TestUser
  let team: TestTeam
  let key: string
  let teamKey: string
  let graceTeamKey: string
  let adminTeamKey: string
  let readKey: string
  let bookingsKey: string
  let eventId: string
  let teamEventId: string
  let graceEventId: string
  let deletedId: string
  let scheduleId: string
  let foreignScheduleId: string
  let app: ReturnType<typeof createApp>
  function makeApp(followUpHostNotesEnabled = true) {
    return createApp({
      checkDb: async () => {},
      authHandler: auth.handler,
      resolveCaller: createCallerResolver({ auth, db }),
      publicUrl: PUBLIC_URL,
      routes: [
        profileRoutes({ db }),
        scheduleRoutes({ db }),
        eventTypeRoutes({ db, followUpHostNotesEnabled }),
      ],
      mcp: mcpEndpoint({ tools: [whoamiTool, ...catalogTools({ db, followUpHostNotesEnabled })] }),
    })
  }
  async function makeKey(user: TestUser, organizationId?: string) {
    const created = await auth.api.createApiKey({
      body: {
        userId: user.id,
        name: 'catalog-test',
        ...(organizationId ? { metadata: { organizationId } } : {}),
      },
    })
    return created.key
  }
  beforeAll(async () => {
    testDb = await createTestDatabase(serverUrl as string)
    db = createDb(testDb.pool)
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
    ada = await createTestUser(db, 'Ada')
    grace = await createTestUser(db, 'Grace')
    admin = await createTestUser(db, 'Admin')
    team = await createTestTeam(db, [
      { user: ada, role: 'owner' },
      { user: grace, role: 'member' },
      { user: admin, role: 'admin' },
    ])
    key = await makeKey(ada)
    teamKey = await makeKey(ada, team.id)
    graceTeamKey = await makeKey(grace, team.id)
    adminTeamKey = await makeKey(admin, team.id)
    for (const scope of ['read', 'bookings'] as const) {
      const created = await auth.api.createApiKey({
        body: { userId: ada.id, metadata: { scope } },
      })
      if (scope === 'read') readKey = created.key
      else bookingsKey = created.key
    }
    await putProfile(testContext(db, ada.principal), {
      handle: 'catalog-ada',
      timeZone: 'America/Los_Angeles',
      locale: 'en',
    })
    eventId = await f.eventType(ada.principal.organization.id, ada.id, {
      description: 'private detail',
      questions: [{ id: 'topic', type: 'short_text', label: 'Topic', required: true }],
      location: { kind: 'link', url: 'https://example.com/meeting' },
      isActive: false,
    })
    teamEventId = await f.eventType(team.id, null, { hosts: [{ userId: ada.id }] })
    graceEventId = await f.eventType(team.id, grace.id)
    deletedId = await f.eventType(team.id, null, { deletedAt: '2026-10-01T00:00:00Z' })
    scheduleId = await f.schedule(ada.id, {
      timeZone: 'America/Los_Angeles',
      weeklyHours: { sunday: [{ start: '00:00', end: '24:00' }] },
      overrides: [{ date: '2026-11-01', intervals: [] }],
    })
    foreignScheduleId = await f.schedule(grace.id)
    app = makeApp()
  })
  afterAll(async () => {
    await authPool?.end()
    await testDb?.drop()
  })
  async function connect(token = key, target = app) {
    const client = new Client({ name: 'catalog-test', version: '1.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${PUBLIC_URL}/mcp`), {
        fetch: async (input, init) => target.request(input, init),
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    )
    return client
  }
  async function call(name: string, args: Record<string, unknown> = {}, token = key, target = app) {
    const client = await connect(token, target)
    try {
      return (await client.callTool({ name, arguments: args })) as Result
    } finally {
      await client.close()
    }
  }
  function ok<T>(result: Result): T {
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
    const content = result.content as { type: string; text: string }[]
    expect(content).toHaveLength(1)
    expect(JSON.parse(content[0]?.text ?? 'null')).toEqual(result.structuredContent)
    return result.structuredContent as T
  }
  function error(result: Result) {
    expect(result.isError).toBe(true)
    return JSON.parse((result.content as { text: string }[])[0]?.text ?? 'null') as {
      error: string
      message?: string
    }
  }
  async function rest(path: string, token = key) {
    const response = await app.request(`${PUBLIC_URL}/api/v1/${path}`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.status).toBe(200)
    return response.json()
  }
  it('advertises strict configuration tools and bounded page output schemas', async () => {
    const client = await connect()
    try {
      const { tools } = await client.listTools()
      expect(tools.map((t) => t.name).sort()).toEqual([
        'get_event_type',
        'get_profile',
        'get_schedule',
        'get_schedule_availability',
        'list_event_types',
        'list_schedules',
        'save_schedule_availability',
        'set_event_type_notifications',
        'update_profile',
        'whoami',
      ])
      for (const tool of tools.filter((t) => t.name !== 'whoami')) {
        expect(tool.inputSchema.additionalProperties).toBe(false)
        expect(tool.annotations).toMatchObject({
          readOnlyHint: ![
            'set_event_type_notifications',
            'save_schedule_availability',
            'update_profile',
          ].includes(tool.name),
          destructiveHint: ['save_schedule_availability', 'update_profile'].includes(tool.name),
          idempotentHint: true,
          openWorldHint: false,
        })
        if (tool.name === 'save_schedule_availability') {
          expect(tool.description).toContain('omitted overrides are removed')
          expect(tool.description).toContain('Confirm with the user before removing overrides')
        }
        if (tool.name.startsWith('list_')) {
          expect(tool.outputSchema).toMatchObject({ properties: { data: { maxItems: 100 } } })
          expect(tool.inputSchema.properties?.limit).toMatchObject({ minimum: 1, maximum: 100 })
        }
        if (tool.name === 'get_event_type' || tool.name === 'set_event_type_notifications')
          expect(tool.outputSchema).toMatchObject({
            properties: { notifications: expect.any(Object) },
          })
      }
    } finally {
      await client.close()
    }
  })
  it('reads and saves the same complete snapshot through MCP and REST, rejecting replay', async () => {
    const snapshot = ok<{
      schedule: { name: string; timeZone: string; weeklyHours: unknown }
      overrides: unknown[]
      version: string
    }>(await call('get_schedule_availability', { id: scheduleId }))
    expect(snapshot).toEqual(await rest(`schedules/${scheduleId}/availability`))
    const input = {
      id: scheduleId,
      name: snapshot.schedule.name,
      timeZone: snapshot.schedule.timeZone,
      weeklyHours: snapshot.schedule.weeklyHours,
      overrides: [{ date: '2026-12-31', intervals: [] }],
      expectedVersion: snapshot.version,
    }
    expect(
      error(
        await call('save_schedule_availability', {
          ...input,
          overrides: Array.from({ length: MAX_SCHEDULE_OVERRIDES + 1 }, () => input.overrides[0]),
        }),
      ).error,
    ).toBe('too_many_overrides')
    expect(ok(await call('get_schedule_availability', { id: scheduleId }))).toEqual(snapshot)
    const saved = ok(await call('save_schedule_availability', input))
    expect(saved).toEqual(await rest(`schedules/${scheduleId}/availability`))
    expect(error(await call('save_schedule_availability', input)).error).toBe('schedule_conflict')
  })

  it('returns the exact REST profile, including when using a team key', async () => {
    expect(ok(await call('get_profile'))).toEqual(await rest('profile'))
    expect(ok(await call('get_profile', {}, teamKey))).toEqual(await rest('profile', teamKey))
  })
  it('reports a missing profile with the service error', async () => {
    expect(error(await call('get_profile', {}, graceTeamKey))).toEqual({
      error: 'profile_not_found',
      message: 'Create a profile with PUT /api/v1/profile',
    })
  })

  it('updates only the caller profile with full key scope and returns the REST representation', async () => {
    const input = {
      handle: 'catalog-ada',
      timeZone: 'America/Los_Angeles',
      locale: 'en',
      clock: '24h',
      weekStart: 'saturday',
    }
    for (const restrictedKey of [readKey, bookingsKey]) {
      expect(error(await call('update_profile', input, restrictedKey))).toMatchObject({
        error: 'insufficient_scope',
      })
    }
    expect(await rest('profile')).toMatchObject({ clock: 'auto', weekStart: 'auto' })
    const saved = ok(await call('update_profile', input, teamKey))
    expect(saved).toMatchObject(input)
    expect(saved).toEqual(await rest('profile'))
    expect(error(await call('get_profile', {}, graceTeamKey))).toMatchObject({
      error: 'profile_not_found',
    })
  })
  it('returns full event and schedule configurations identical to REST', async () => {
    const event = ok<Record<string, unknown>>(await call('get_event_type', { id: eventId }))
    expect(event).toEqual(await rest(`event-types/${eventId}`))
    expect(event).toMatchObject({
      isActive: false,
      description: 'private detail',
      questions: [{ id: 'topic' }],
      location: { kind: 'link' },
      notifications: DEFAULT_NOTIFICATIONS,
    })
    const schedule = ok<Record<string, unknown>>(await call('get_schedule', { id: scheduleId }))
    expect(schedule).toEqual(await rest(`schedules/${scheduleId}`))
    expect(schedule).toMatchObject({
      timeZone: 'America/Los_Angeles',
      weeklyHours: { sunday: [{ start: '00:00', end: '24:00' }] },
    })
    expect(schedule).not.toHaveProperty('overrides')
  })
  it('replaces settings through MCP and reads the exact normalized REST configuration', async () => {
    const notifications = {
      reminders: [
        { id: 'soon', offsetMinutes: 5, recipients: { invitee: true, guests: false, host: true } },
        {
          id: 'early',
          offsetMinutes: 43200,
          recipients: { invitee: false, guests: true, host: false },
        },
      ],
      followUps: [
        {
          id: 'thanks',
          offsetMinutes: 5,
          recipients: { invitee: true, guests: false, host: false },
          hostNote: 'Thanks\r\n\u202e{invitee.name}<b>hello</b>',
        },
      ],
    }
    try {
      const written = ok<Record<string, unknown>>(
        await call('set_event_type_notifications', { id: eventId, notifications }),
      )
      expect(written).toMatchObject({
        id: eventId,
        title: 'Intro call',
        notifications: {
          reminders: [notifications.reminders[1], notifications.reminders[0]],
          followUps: [
            { ...notifications.followUps[0], hostNote: 'Thanks\n{invitee.name}<b>hello</b>' },
          ],
        },
      })
      expect(written).toEqual(await rest(`event-types/${eventId}`))
      expect(ok(await call('get_event_type', { id: eventId }))).toEqual(written)
      expect(
        ok(await call('set_event_type_notifications', { id: eventId, notifications })),
      ).toEqual(written)
      expect(ok<Page>(await call('list_event_types')).data[0]).not.toHaveProperty('notifications')
      expect(
        ok(
          await call('set_event_type_notifications', {
            id: eventId,
            notifications: { reminders: [], followUps: [] },
          }),
        ),
      ).toMatchObject({ notifications: { reminders: [], followUps: [] } })
    } finally {
      await call('set_event_type_notifications', {
        id: eventId,
        notifications: DEFAULT_NOTIFICATIONS,
      })
    }
  })
  it('allows team owners/admins and personal owners but rejects ordinary members and invisible types', async () => {
    const notifications = { reminders: [], followUps: [] }
    for (const token of [teamKey, adminTeamKey])
      expect(
        ok(await call('set_event_type_notifications', { id: teamEventId, notifications }, token)),
      ).toMatchObject({ id: teamEventId, notifications })
    expect(
      error(
        await call(
          'set_event_type_notifications',
          { id: teamEventId, notifications },
          graceTeamKey,
        ),
      ).error,
    ).toBe('insufficient_role')
    expect(
      ok(
        await call(
          'set_event_type_notifications',
          { id: graceEventId, notifications },
          graceTeamKey,
        ),
      ),
    ).toMatchObject({ id: graceEventId, notifications })
    for (const id of [eventId, graceEventId, deletedId, randomUUID()])
      expect(
        error(await call('set_event_type_notifications', { id, notifications }, teamKey)).error,
      ).toBe('event_type_not_found')
  })
  it('limits notification writes to full keys while retaining read access for read and bookings keys', async () => {
    for (const token of [readKey, bookingsKey]) {
      expect(ok(await call('get_event_type', { id: eventId }, token))).toMatchObject({
        notifications: DEFAULT_NOTIFICATIONS,
      })
      const client = await connect(token)
      try {
        expect(
          (await client.listTools()).tools.some(
            (tool) => tool.name === 'set_event_type_notifications',
          ),
        ).toBe(false)
      } finally {
        await client.close()
      }
      expect(
        error(
          await call(
            'set_event_type_notifications',
            { id: eventId, notifications: { reminders: [], followUps: [] } },
            token,
          ),
        ).error,
      ).toBe('insufficient_scope')
    }
    expect(ok(await call('get_event_type', { id: eventId }))).toMatchObject({
      notifications: DEFAULT_NOTIFICATIONS,
    })
  })
  it('enforces the instance host-note switch through the MCP write context', async () => {
    const disabled = makeApp(false)
    const followUp = {
      id: 'thanks',
      offsetMinutes: 5,
      recipients: { invitee: true, guests: false, host: false },
    }
    try {
      expect(
        error(
          await call(
            'set_event_type_notifications',
            {
              id: eventId,
              notifications: { reminders: [], followUps: [{ ...followUp, hostNote: 'Thanks' }] },
            },
            key,
            disabled,
          ),
        ).error,
      ).toBe('invalid_notifications')
      expect(ok(await call('get_event_type', { id: eventId }))).toMatchObject({
        notifications: DEFAULT_NOTIFICATIONS,
      })
      expect(
        ok(
          await call(
            'set_event_type_notifications',
            { id: eventId, notifications: { reminders: [], followUps: [followUp] } },
            key,
            disabled,
          ),
        ),
      ).toMatchObject({ notifications: { reminders: [], followUps: [followUp] } })
    } finally {
      await call('set_event_type_notifications', {
        id: eventId,
        notifications: DEFAULT_NOTIFICATIONS,
      })
    }
  })
  it('returns invalid_request for notification shapes and rejects pre-meeting host notes', async () => {
    const rule = {
      id: 'a',
      offsetMinutes: 5,
      recipients: { invitee: true, guests: false, host: false },
    }
    for (const notifications of [
      null,
      [],
      {},
      { reminders: [] },
      { followUps: [] },
      { reminders: null, followUps: [] },
      { reminders: [], followUps: [], unknown: true },
      { reminders: [{ ...rule, hostNote: 'forbidden' }], followUps: [] },
      { reminders: [], followUps: [{ ...rule, hostNote: null }] },
      { reminders: [], followUps: [{ ...rule, hostNote: 3 }] },
      { reminders: [{ ...rule, offsetMinutes: '5' }], followUps: [] },
      { reminders: [{ ...rule, recipients: { invitee: true, host: false } }], followUps: [] },
      { reminders: [{ ...rule, recipients: { ...rule.recipients, other: true } }], followUps: [] },
      { reminders: [{ ...rule, unknown: true }], followUps: [] },
    ])
      expect(
        error(await call('set_event_type_notifications', { id: eventId, notifications })).error,
      ).toBe('invalid_request')
    for (const args of [
      { id: eventId },
      { notifications: DEFAULT_NOTIFICATIONS },
      { id: 'bad', notifications: DEFAULT_NOTIFICATIONS },
      { id: eventId, notifications: DEFAULT_NOTIFICATIONS, organizationId: team.id },
    ])
      expect(error(await call('set_event_type_notifications', args)).error).toBe('invalid_request')
  })
  it('returns shared semantic validation errors without replacing valid stored settings', async () => {
    const rule = {
      id: 'a',
      offsetMinutes: 5,
      recipients: { invitee: true, guests: false, host: false },
    }
    for (const notifications of [
      {
        reminders: Array.from({ length: 6 }, (_, i) => ({
          ...rule,
          id: `r${i}`,
          offsetMinutes: 5 + i,
        })),
        followUps: [],
      },
      {
        reminders: [],
        followUps: Array.from({ length: 4 }, (_, i) => ({
          ...rule,
          id: `f${i}`,
          offsetMinutes: 5 + i,
        })),
      },
      ...[4, 43201, 5.5].map((offsetMinutes) => ({
        reminders: [{ ...rule, offsetMinutes }],
        followUps: [],
      })),
      ...[4, 43201, 5.5].map((offsetMinutes) => ({
        reminders: [],
        followUps: [{ ...rule, offsetMinutes }],
      })),
      ...['', 'bad id', '__proto__', 'x'.repeat(65)].map((id) => ({
        reminders: [{ ...rule, id }],
        followUps: [],
      })),
      { reminders: [rule, { ...rule, offsetMinutes: 6 }], followUps: [] },
      { reminders: [rule], followUps: [{ ...rule, offsetMinutes: 6 }] },
      { reminders: [rule, { ...rule, id: 'b' }], followUps: [] },
      { reminders: [], followUps: [rule, { ...rule, id: 'b' }] },
      {
        reminders: [{ ...rule, recipients: { invitee: false, guests: false, host: false } }],
        followUps: [],
      },
      { reminders: [], followUps: [{ ...rule, hostNote: 'x'.repeat(2001) }] },
      { reminders: [], followUps: [{ ...rule, hostNote: 'bad\u0001text' }] },
      { reminders: [], followUps: [{ ...rule, hostNote: 'bad\u007ftext' }] },
    ])
      expect(
        error(await call('set_event_type_notifications', { id: eventId, notifications })).error,
      ).toBe('invalid_notifications')
    expect(ok(await call('get_event_type', { id: eventId }))).toMatchObject({
      notifications: DEFAULT_NOTIFICATIONS,
    })
  })
  it('lists only personal-organization types for a personal key, including inactive ones', async () => {
    expect(ok<Page>(await call('list_event_types'))).toEqual({
      data: [expect.objectContaining({ id: eventId, ownerUserId: ada.id, isActive: false })],
      nextAfter: null,
    })
  })
  it('limits a team owner to team types and their own personal types, excluding deleted rows', async () => {
    const ownTeamPersonal = await f.eventType(team.id, ada.id)
    try {
      const page = ok<Page>(await call('list_event_types', {}, teamKey))
      expect(page.data.map((r) => r.id)).toEqual([teamEventId, ownTeamPersonal].sort())
      expect(error(await call('get_event_type', { id: graceEventId }, teamKey)).error).toBe(
        'event_type_not_found',
      )
    } finally {
      await db.deleteFrom('event_types').where('id', '=', ownTeamPersonal).execute()
    }
    for (const id of [eventId, deletedId, randomUUID()]) {
      expect(error(await call('get_event_type', { id }, teamKey)).error).toBe(
        'event_type_not_found',
      )
    }
  })
  it('allows ordinary team members to discover team configuration and their own types', async () => {
    const page = ok<Page>(await call('list_event_types', {}, graceTeamKey))
    expect(page.data.map((r) => r.id)).toEqual([teamEventId, graceEventId].sort())
    expect(
      ok<Record<string, unknown>>(await call('get_event_type', { id: teamEventId }, graceTeamKey))
        .id,
    ).toBe(teamEventId)
  })
  it('schedules follow the user across organizations, never another member', async () => {
    const personal = ok<Page>(await call('list_schedules'))
    expect(personal.data.map((r) => r.id)).toEqual([scheduleId])
    expect(ok(await call('list_schedules', {}, teamKey))).toEqual(personal)
    expect(ok(await call('get_schedule', { id: scheduleId }, teamKey))).toEqual(
      await rest(`schedules/${scheduleId}`, teamKey),
    )
    for (const id of [foreignScheduleId, randomUUID()])
      expect(error(await call('get_schedule', { id }, teamKey)).error).toBe('schedule_not_found')
  })
  it('summary pages omit large fields and expose only discovery metadata', async () => {
    const event = ok<Page>(await call('list_event_types')).data[0]
    expect(Object.keys(event ?? {}).sort()).toEqual(
      [
        'id',
        'organizationId',
        'ownerUserId',
        'slug',
        'title',
        'durationMinutes',
        'schedulingType',
        'isActive',
        'isHidden',
        'smsRemindersEnabled',
        'allowGuests',
        'position',
      ].sort(),
    )
    const schedule = ok<Page>(await call('list_schedules')).data[0]
    expect(Object.keys(schedule ?? {}).sort()).toEqual(
      ['id', 'name', 'timeZone', 'isDefault'].sort(),
    )
    expect(JSON.stringify(event)).not.toContain('private detail')
    expect(JSON.stringify(schedule)).not.toContain('weeklyHours')
  })
  it.each(['list_event_types', 'list_schedules'])(
    'paginates %s with an exclusive id, exact tail, and a 100-row ceiling',
    async (name) => {
      const user = await createTestUser(db, 'Page owner')
      const token = await makeKey(user)
      const ids: string[] = []
      for (let i = 0; i < 105; i++)
        ids.push(
          name === 'list_event_types'
            ? await f.eventType(user.principal.organization.id, user.id, {
                title: 'Same title',
                description: 'x'.repeat(4000),
              })
            : await f.schedule(user.id, { isDefault: i === 0 }),
        )
      ids.sort()
      const first = ok<Page>(await call(name, {}, token))
      expect(first.data.map((r) => r.id)).toEqual(ids.slice(0, 20))
      expect(first.nextAfter).toBe(ids[19])
      const all: string[] = []
      let after: string | null = null
      do {
        const page: Page = ok(await call(name, { limit: 17, ...(after ? { after } : {}) }, token))
        expect(page.data.length).toBeLessThanOrEqual(17)
        expect(JSON.stringify(page).length).toBeLessThan(18000)
        all.push(...page.data.map((r) => r.id))
        after = page.nextAfter
        if (after) expect(after).toBe(page.data.at(-1)?.id)
        expect(all.length).toBeLessThanOrEqual(105)
      } while (after)
      expect(all).toEqual(ids)
      const max = ok<Page>(await call(name, { limit: 100 }, token))
      expect(max.data.map((r) => r.id)).toEqual(ids.slice(0, 100))
      expect(max.nextAfter).toBe(ids[99])
      expect(ok<Page>(await call(name, { limit: 5, after: ids[99] }, token))).toEqual({
        data: expect.any(Array),
        nextAfter: null,
      })
      expect(ok<Page>(await call(name, { after: ids.at(-1) }, token))).toEqual({
        data: [],
        nextAfter: null,
      })
      // A removed cursor row is still a position, not a required record lookup.
      if (name === 'list_event_types')
        await db
          .updateTable('event_types')
          .set({ deleted_at: new Date() })
          .where('id', '=', ids[19] as string)
          .execute()
      else
        await db
          .deleteFrom('schedules')
          .where('id', '=', ids[19] as string)
          .execute()
      expect(
        ok<Page>(await call(name, { limit: 2, after: ids[19] }, token)).data.map((r) => r.id),
      ).toEqual(ids.slice(20, 22))
    },
    20000,
  )
  it.each(['list_event_types', 'list_schedules'])(
    'validates %s bounds, UUIDs and unknown authority fields',
    async (name) => {
      for (const args of [
        { limit: 0 },
        { limit: 101 },
        { limit: 1.5 },
        { limit: null },
        { after: 'bad' },
        { userId: grace.id },
        { organizationId: team.id },
      ])
        expect(error(await call(name, args)).error).toBe('invalid_request')
    },
  )
  it.each(['get_profile', 'get_event_type', 'get_schedule'])(
    'rejects forged authority or malformed selectors in %s',
    async (name) => {
      expect(error(await call(name, { userId: grace.id })).error).toBe('invalid_request')
      if (name !== 'get_profile')
        for (const args of [{}, { id: 'bad' }, { id: randomUUID(), organizationId: team.id }])
          expect(error(await call(name, args)).error).toBe('invalid_request')
    },
  )
  it('fetches at most one lookahead row and no large JSON columns from SQL', async () => {
    const user = await createTestUser(db, 'Bounded queries')
    for (let i = 0; i < 6; i++) {
      await f.eventType(user.principal.organization.id, user.id)
      await f.schedule(user.id, { isDefault: i === 0 })
    }
    const seen: Record<string, unknown>[][] = []
    const observed = db.withPlugin({
      transformQuery: ({ node }) => node,
      async transformResult({ result }) {
        seen.push(result.rows)
        return result
      },
    })
    const ctx = testContext(observed, user.principal)
    for (const list of [listEventTypeCatalog, listScheduleCatalog]) {
      seen.length = 0
      expect((await list(ctx, { limit: 3 })).data).toHaveLength(3)
      expect(seen).toHaveLength(1)
      expect(seen[0]).toHaveLength(4)
      for (const row of seen[0] ?? []) {
        for (const large of ['description', 'questions', 'location', 'weekly_hours'])
          expect(row).not.toHaveProperty(large)
      }
    }
  })
  it('validates service cursors and limits without echoing input', async () => {
    const ctx = testContext(db, ada.principal)
    for (const list of [listEventTypeCatalog, listScheduleCatalog]) {
      for (const limit of [0, 101, 1.5, Number.NaN])
        expect((await domainError(() => list(ctx, { limit }))).code).toBe('invalid_limit')
      const err = await domainError(() => list(ctx, { after: 'bad'.repeat(10000) }))
      expect(err.code).toBe('invalid_cursor')
      expect(err.detail).not.toContain('bad')
      expect(err.detail?.length).toBeLessThan(100)
    }
  })
})
