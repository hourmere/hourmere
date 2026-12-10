import '@hono/zod-openapi'
import { randomUUID } from 'node:crypto'
import type { Principal } from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createOneTimeBookingLink } from '@hourmere/scheduling'
import { createTestTeam, createTestUser, testContext } from '@hourmere/scheduling/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { productRoutes } from '../server.ts'
import { EXPECTED_ORGANIZATION_HEADER } from '../team-management.ts'
import { openApiDocument, PUBLIC_URL, productApp, syntheticSessionCookie } from './test-app.ts'

const bootstrap = process.env.DATABASE_URL
const collection = '/api/v1/event-types'
const recurrence = {
  timeZone: 'America/New_York',
  allowedPatterns: ['weekly', 'monthly_weekday'],
  maxOccurrences: 6,
}
const base = { slug: 'intro', title: 'Introduction', durationMinutes: 30 }

const routes = (db: Db, recurringBookingsEnabled?: boolean) =>
  productRoutes({
    db,
    publicUrl: PUBLIC_URL,
    socialProviders: {},
    invitationMailLimits: { secret: 'synthetic-recurrence-route-test-only' },
    recurringBookingsEnabled,
  })

it('documents recurrence across existing REST operations with a separate open response shape', async () => {
  const db = {} as Db
  const doc = await openApiDocument(productApp(db, new Map(), routes(db)))
  const schemas = doc.components.schemas
  for (const name of ['EventTypeInput', 'EventTypeUpdate']) {
    expect(schemas[name]?.properties).toMatchObject({
      recurrence: {
        required: ['timeZone', 'allowedPatterns'],
        additionalProperties: false,
        type: ['object', 'null'],
      },
    })
    expect(schemas[name]?.required ?? []).not.toContain('recurrence')
  }
  expect(schemas.EventType?.properties).toMatchObject({
    recurrence: {
      required: ['timeZone', 'allowedPatterns', 'maxOccurrences'],
      type: ['object', 'null'],
    },
  })
  expect(schemas.EventType?.required).not.toContain('recurrence')
  expect(schemas.PublicEventType?.properties).toMatchObject({
    recurrence: { required: ['timeZone', 'allowedPatterns', 'maxOccurrences'], type: 'object' },
  })
  expect(schemas.PublicEventType?.properties).not.toHaveProperty(
    'recurrence.additionalProperties',
    false,
  )
  expect(schemas.PublicEventType?.required).not.toContain('recurrence')
  expect(schemas.OneTimeEventType?.properties).not.toHaveProperty('recurrence')
  expect(doc.paths[collection]?.post?.responses['400']).toHaveProperty(
    'description',
    expect.stringContaining('recurrence_not_supported'),
  )
  expect(doc.paths[`${collection}/{id}`]?.patch?.responses['400']).toHaveProperty(
    'description',
    expect.stringContaining('recurrence_not_supported'),
  )
})

describe.skipIf(!bootstrap)('event recurrence REST interfaces', () => {
  let owned: TestDatabase
  let db: Db
  let off: ReturnType<typeof productApp>
  let on: ReturnType<typeof productApp>
  const principals = new Map<string, Principal>()
  beforeAll(async () => {
    owned = await createTestDatabase(bootstrap as string)
    db = createDb(owned.pool)
    off = productApp(db, principals, routes(db))
    on = productApp(db, principals, routes(db, true))
  })
  afterAll(async () => {
    await owned?.drop()
  })

  function key(principal: Principal) {
    const token = `hm_${randomUUID()}`
    principals.set(token, principal)
    return { authorization: `Bearer ${token}` }
  }

  async function session(principal: Principal) {
    const token = randomUUID()
    const { id: sessionId } = await db
      .insertInto('auth.session')
      .values({
        token,
        userId: principal.user.id,
        activeOrganizationId: principal.organization.id,
        expiresAt: new Date(Date.now() + 3_600_000),
        updatedAt: new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    const caller = { ...principal, kind: 'session' as const, sessionId }
    principals.set(token, caller)
    return {
      caller,
      headers: {
        cookie: syntheticSessionCookie(token),
        origin: PUBLIC_URL,
        [EXPECTED_ORGANIZATION_HEADER]: principal.organization.id,
      },
    }
  }

  const write = (
    app: ReturnType<typeof productApp>,
    method: 'POST' | 'PATCH',
    path: string,
    body: object,
    headers: Record<string, string>,
  ) =>
    app.request(path, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  it('refuses changed non-null values while off and keeps saved settings readable and clearable', async () => {
    const owner = await createTestUser(db)
    const headers = key(owner.principal)
    const rejected = await write(off, 'POST', collection, { ...base, recurrence }, headers)
    expect(rejected.status).toBe(400)
    expect(await rejected.json()).toMatchObject({
      error: 'recurrence_not_supported',
      field: 'recurrence',
    })
    const ordinary = await write(
      off,
      'POST',
      collection,
      { ...base, slug: 'single', recurrence: null },
      headers,
    )
    expect(ordinary.status).toBe(201)
    expect(await ordinary.json()).toMatchObject({ recurrence: null })
    const created = await write(on, 'POST', collection, { ...base, recurrence }, headers)
    expect(created.status).toBe(201)
    const { id } = (await created.json()) as { id: string }
    const path = `${collection}/${id}`
    expect(await (await off.request(path, { headers })).json()).toMatchObject({ recurrence })
    expect(await (await off.request(collection, { headers })).json()).toMatchObject({
      data: expect.arrayContaining([expect.objectContaining({ id, recurrence })]),
    })
    const outsider = await createTestUser(db)
    expect((await on.request(path, { headers: key(outsider.principal) })).status).toBe(404)
    expect(
      (await write(on, 'PATCH', path, { recurrence: null }, key(outsider.principal))).status,
    ).toBe(404)

    const changed = await write(
      off,
      'PATCH',
      path,
      { recurrence: { ...recurrence, maxOccurrences: 5 } },
      headers,
    )
    expect(changed.status).toBe(400)
    expect(await changed.json()).toMatchObject({
      error: 'recurrence_not_supported',
      field: 'recurrence',
    })
    for (const body of [{ title: 'Edited' }, { recurrence }]) {
      const response = await write(off, 'PATCH', path, body, headers)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ title: 'Edited', recurrence })
    }
    const cleared = await write(off, 'PATCH', path, { recurrence: null }, headers)
    expect(cleared.status).toBe(200)
    expect(await cleared.json()).toMatchObject({ recurrence: null })
  })

  it('uses team owner and admin authority and binds recurrence writes to the expected organization', async () => {
    const owner = await createTestUser(db)
    const admin = await createTestUser(db)
    const member = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: admin, role: 'admin' },
      { user: member, role: 'member' },
    ])
    const ownerSession = await session(team.as(owner))
    const adminSession = await session(team.as(admin))
    const memberSession = await session(team.as(member))
    const created = await write(
      on,
      'POST',
      collection,
      { ...base, recurrence },
      ownerSession.headers,
    )
    expect(created.status).toBe(201)
    const { id } = (await created.json()) as { id: string }
    const path = `${collection}/${id}`
    const patch = { recurrence: { ...recurrence, maxOccurrences: 4 } }
    expect(
      (
        await write(
          on,
          'POST',
          collection,
          { ...base, slug: 'member-event', recurrence },
          memberSession.headers,
        )
      ).status,
    ).toBe(403)
    expect((await write(on, 'PATCH', path, patch, memberSession.headers)).status).toBe(403)
    const staleHeaders = {
      ...adminSession.headers,
      [EXPECTED_ORGANIZATION_HEADER]: admin.principal.organization.id,
    }
    const stale = await write(on, 'PATCH', path, patch, staleHeaders)
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ error: 'organization_context_changed' })
    expect(await (await on.request(path, { headers: ownerSession.headers })).json()).toMatchObject({
      recurrence,
    })
    const accepted = await write(on, 'PATCH', path, patch, adminSession.headers)
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toMatchObject(patch)
  })

  it.each(['personal', 'team'] as const)(
    'only exposes the configured choices on eligible %s links while admission is on',
    async (kind) => {
      const owner = await createTestUser(db)
      const team =
        kind === 'team' ? await createTestTeam(db, [{ user: owner, role: 'owner' }]) : null
      const principal = team?.as(owner) ?? owner.principal
      const handle = team ? principal.organization.slug : `host-${randomUUID().slice(0, 8)}`
      await db
        .insertInto('profiles')
        .values({ user_id: owner.id, handle, time_zone: 'UTC' })
        .execute()
      const headers = key(principal)
      const created = await write(on, 'POST', collection, { ...base, recurrence }, headers)
      expect(created.status).toBe(201)
      const { id } = (await created.json()) as { id: string }
      const prefix = team ? '/api/v1/public/teams' : '/api/v1/public'
      const path = `${prefix}/${handle}/${base.slug}`
      const disabled = await off.request(path)
      expect(disabled.status).toBe(200)
      expect(await disabled.json()).not.toHaveProperty('recurrence')
      const enabled = await on.request(path)
      expect(enabled.status).toBe(200)
      expect(await enabled.json()).toHaveProperty('recurrence', recurrence)
      expect(await (await off.request('/api/v1/instance')).json()).toMatchObject({
        recurringBookingsEnabled: false,
      })
      expect(await (await on.request('/api/v1/instance')).json()).toMatchObject({
        recurringBookingsEnabled: true,
      })

      const { caller } = await session(principal)
      const link = await createOneTimeBookingLink(testContext(db, caller), { eventTypeId: id })
      const oneTime = await on.request(`/api/v1/book/${link.token}`)
      expect(oneTime.status).toBe(200)
      const oneTimeBody = (await oneTime.json()) as { eventType: unknown }
      expect(oneTimeBody.eventType).not.toHaveProperty('recurrence')

      const cleared = await write(on, 'PATCH', `${collection}/${id}`, { recurrence: null }, headers)
      expect(cleared.status).toBe(200)
      expect(await (await on.request(path)).json()).not.toHaveProperty('recurrence')
    },
  )
})
