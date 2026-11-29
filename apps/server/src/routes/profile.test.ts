import type { Db } from '@hourmere/db'
import { createFixtures, createTestUser } from '@hourmere/scheduling/testing'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  createTestApp,
  escapedJson,
  openApiDocument,
  PUBLIC_URL,
  productApp,
  resolve,
  responseAndRequestStrictness,
  type TestApp,
} from './test-app.ts'

const serverUrl = process.env.DATABASE_URL

describe('profile routes in the OpenAPI document', () => {
  it('documents open responses and strict request bodies', async () => {
    const doc = await openApiDocument(productApp({} as Db))
    expect(responseAndRequestStrictness(doc, ['/api/v1/profile', '/api/v1/profile/name'])).toEqual({
      closedResponses: [],
      openRequests: [],
    })
  })

  it('keeps legacy profile writes valid and the original read fields available', async () => {
    const doc = await openApiDocument(productApp({} as Db))
    const route = doc.paths['/api/v1/profile']
    const request = route?.put?.requestBody?.content?.['application/json']?.schema
    const response = route?.get?.responses['200']?.content?.['application/json']?.schema
    if (!request || !response) throw new Error('Missing profile PUT or GET schema')

    const input = resolve(doc, request)
    expect(input.required).toHaveLength(3)
    expect(input.required).toEqual(expect.arrayContaining(['handle', 'timeZone', 'locale']))
    expect(input.properties).toMatchObject({
      clock: { type: 'string' },
      weekStart: { type: 'string' },
    })

    const output = resolve(doc, response)
    expect(output.required).toEqual(
      expect.arrayContaining(['handle', 'timeZone', 'locale', 'createdAt', 'updatedAt']),
    )
    expect(output.properties).toMatchObject({
      handle: { type: 'string' },
      timeZone: { type: 'string' },
      locale: { type: 'string' },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    })
  })

  it('lists every route as authenticated, with its error responses', async () => {
    const { paths } = await openApiDocument(productApp({} as Db))
    expect(Object.keys(paths['/api/v1/profile'] ?? {})).toEqual(['get', 'put'])
    expect(Object.keys(paths['/api/v1/profile/name'] ?? {})).toEqual(['patch'])
    expect(paths['/api/v1/profile/name']?.patch?.security).toEqual([
      { apiKey: [] },
      { session: [] },
    ])
    for (const operation of Object.values(paths['/api/v1/profile'] ?? {})) {
      expect(operation.security).toEqual([{ apiKey: [] }, { session: [] }])
      expect(Object.keys(operation.responses)).toEqual(expect.arrayContaining(['401', '429']))
    }
    expect(Object.keys(paths['/api/v1/profile']?.put?.responses ?? {})).toEqual(
      expect.arrayContaining(['200', '201', '400', '409']),
    )
  })
})

describe.skipIf(!serverUrl)('profile routes', () => {
  let t: TestApp

  beforeAll(async () => {
    t = await createTestApp(serverUrl as string)
  })

  afterAll(async () => {
    await t?.drop()
  })

  const valid = { handle: 'ada', timeZone: 'europe/berlin', locale: 'en-gb' }

  it('updates only the caller name through the independent API before onboarding', async () => {
    const user = await createTestUser(t.db, 'Old name')
    const peer = await createTestUser(t.db, 'Peer name')
    expect(
      await t.as(user.principal).patch('/api/v1/profile/name', { name: '  Ada 👩‍💻  ' }),
    ).toEqual({ status: 200, body: { name: 'Ada 👩‍💻' } })
    expect((await t.as(user.principal).get('/api/v1/profile')).status).toBe(404)
    expect(
      (
        await t.db
          .selectFrom('auth.user')
          .select('name')
          .where('id', '=', peer.id)
          .executeTakeFirstOrThrow()
      ).name,
    ).toBe('Peer name')
  })

  it.each([
    [{ name: '' }, 'invalid_display_name'],
    [{ name: 'A'.repeat(201) }, 'invalid_display_name'],
    [{ name: 'A\nB' }, 'invalid_display_name'],
    [{ name: 'A\u0085B' }, 'invalid_display_name'],
    [{ name: 'A\u2028B' }, 'invalid_display_name'],
    [{ name: 'A\ud800B' }, 'invalid_request'],
    [{ name: null }, 'invalid_request'],
    [{ name: 'Ada', userId: 'other' }, 'invalid_request'],
    [{ name: 'Ada', email: 'other@example.com' }, 'invalid_request'],
    [{}, 'invalid_request'],
  ])('rejects invalid name bodies with no mutation (%#)', async (body, code) => {
    const user = await createTestUser(t.db, 'Unchanged')
    const result = await t.as(user.principal).patch('/api/v1/profile/name', body)
    expect(result.status).toBe(400)
    expect(result.body).toMatchObject({ error: code })
    expect(
      (
        await t.db
          .selectFrom('auth.user')
          .select('name')
          .where('id', '=', user.id)
          .executeTakeFirstOrThrow()
      ).name,
    ).toBe('Unchanged')
  })

  it('authenticates before parsing and enforces same-origin session writes', async () => {
    expect((await t.anonymous.raw('PATCH', '/api/v1/profile/name', '{')).status).toBe(401)
    const user = await createTestUser(t.db)
    const session = { ...user.principal, kind: 'session' as const, sessionId: 'name-session' }
    expect(
      (
        await t
          .as(session, { origin: 'https://evil.example' })
          .patch('/api/v1/profile/name', { name: 'Wrong' })
      ).status,
    ).toBe(403)
    expect(
      (await t.as(session, { origin: PUBLIC_URL }).patch('/api/v1/profile/name', { name: 'Own' }))
        .status,
    ).toBe(200)
  })

  it('allows maximally escaped valid names but caps larger bodies', async () => {
    const user = await createTestUser(t.db)
    const client = t.as(user.principal)
    expect(
      (await client.raw('PATCH', '/api/v1/profile/name', escapedJson({ name: '😀'.repeat(100) })))
        .status,
    ).toBe(200)
    expect((await client.patch('/api/v1/profile/name', { name: 'x'.repeat(5000) })).status).toBe(
      413,
    )
    expect((await client.raw('PATCH', '/api/v1/profile/name', '{')).status).toBe(400)
  })

  it('requires a caller', async () => {
    expect(await t.anonymous.get('/api/v1/profile')).toEqual({
      status: 401,
      body: { error: 'unauthorized' },
    })
    expect((await t.anonymous.put('/api/v1/profile', valid)).status).toBe(401)
  })

  it('answers 404 before onboarding, 201 on creation and 200 on replacement', async () => {
    const user = await createTestUser(t.db)
    const api = t.as(user.principal)
    expect(await api.get('/api/v1/profile')).toEqual({
      status: 404,
      body: { error: 'profile_not_found', message: 'Create a profile with PUT /api/v1/profile' },
    })

    const created = await api.put('/api/v1/profile', valid)
    expect(created.status).toBe(201)
    expect(created.body).toEqual({
      handle: 'ada',
      timeZone: 'Europe/Berlin',
      locale: 'en-GB',
      clock: 'auto',
      weekStart: 'auto',
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      updatedAt: expect.stringMatching(/Z$/),
    })
    expect(await api.get('/api/v1/profile')).toEqual({ status: 200, body: created.body })

    const replaced = await api.put('/api/v1/profile', { ...valid, handle: 'ada-l' })
    expect(replaced.status).toBe(200)
    expect(replaced.body).toMatchObject({ handle: 'ada-l' })
  })

  it('persists preferences across old-client saves and keeps them private to their owner', async () => {
    const owner = await createTestUser(t.db)
    const visitor = await createTestUser(t.db)
    const api = t.as(owner.principal)
    const input = { ...valid, handle: 'time-preference-owner' }
    expect(
      await api.put('/api/v1/profile', { ...input, clock: '24h', weekStart: 'saturday' }),
    ).toMatchObject({ status: 201, body: { clock: '24h', weekStart: 'saturday' } })
    const visitorApi = t.as(visitor.principal)
    const visitorInput = { ...valid, handle: 'time-preference-visitor' }
    expect((await visitorApi.put('/api/v1/profile', visitorInput)).status).toBe(201)
    expect(
      await visitorApi.put('/api/v1/profile', { ...visitorInput, userId: owner.id, clock: '12h' }),
    ).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await visitorApi.get('/api/v1/profile')).toMatchObject({
      status: 200,
      body: { handle: visitorInput.handle, clock: 'auto', weekStart: 'auto' },
    })
    const legacySave = await api.put('/api/v1/profile', { ...input, locale: 'de' })
    expect(legacySave).toMatchObject({
      status: 200,
      body: {
        handle: input.handle,
        timeZone: 'Europe/Berlin',
        locale: 'de',
        clock: '24h',
        weekStart: 'saturday',
      },
    })
    expect(await api.get('/api/v1/profile')).toEqual(legacySave)

    const f = createFixtures(t.db)
    await f.schedule(owner.id, { timeZone: 'Europe/Berlin' })
    await f.eventType(owner.principal.organization.id, owner.id, { slug: 'intro' })
    const publicEvent = await t.anonymous.get(`/api/v1/public/${input.handle}/intro`)
    expect(publicEvent.status).toBe(200)
    expect(JSON.stringify(publicEvent.body)).not.toMatch(/"(?:clock|weekStart)"/)

    expect(await api.put('/api/v1/profile', { ...input, clock: 'auto' })).toMatchObject({
      status: 200,
      body: { clock: 'auto', weekStart: 'saturday' },
    })
    expect(await api.get('/api/v1/profile')).toMatchObject({
      status: 200,
      body: { clock: 'auto', weekStart: 'saturday' },
    })
  })

  it.each<[string, Record<string, unknown>, number, string]>([
    ['a reserved handle', { handle: 'admin' }, 400, 'handle_reserved'],
    ['a reserved handle in capitals', { handle: 'SIGN-IN' }, 400, 'handle_reserved'],
    ["the web app's booking page", { handle: 'booking' }, 400, 'handle_reserved'],
    ["one of the app's top-level pages", { handle: 'event-types' }, 400, 'handle_reserved'],
    ['a static file at the root', { handle: 'robots.txt' }, 400, 'handle_reserved'],
    ['a malformed handle', { handle: 'Ada!' }, 400, 'invalid_handle'],
    ['an unknown time zone', { timeZone: 'Mars/Olympus' }, 400, 'invalid_time_zone'],
    ['a malformed locale', { locale: 'en_US' }, 400, 'invalid_locale'],
    ['a missing field', { locale: undefined }, 400, 'invalid_request'],
    ['a field of the wrong type', { handle: 42 }, 400, 'invalid_request'],
    ['an unknown field', { nickname: 'x' }, 400, 'invalid_request'],
    ['an unknown clock preference', { clock: 'h24' }, 400, 'invalid_request'],
    ['an unknown week start', { weekStart: 'friday' }, 400, 'invalid_request'],
    ['a null preference', { clock: null }, 400, 'invalid_request'],
  ])('refuses %s', async (_, change, status, error) => {
    const user = await createTestUser(t.db)
    const res = await t
      .as(user.principal)
      .put('/api/v1/profile', { ...valid, handle: `h-${user.id.slice(0, 8)}`, ...change })
    expect(res.status).toBe(status)
    expect(res.body).toMatchObject({ error })
  })

  it('keeps the default 64 KB body limit', async () => {
    const user = await createTestUser(t.db)
    const res = await t
      .as(user.principal)
      .put('/api/v1/profile', { ...valid, locale: 'x'.repeat(64 * 1024) })
    expect(res).toEqual({ status: 413, body: { error: 'payload_too_large' } })
  })

  it('answers 409 handle_taken for a handle another user has', async () => {
    const [a, b] = [await createTestUser(t.db), await createTestUser(t.db)]
    expect(
      (await t.as(a.principal).put('/api/v1/profile', { ...valid, handle: 'taken' })).status,
    ).toBe(201)
    expect(await t.as(b.principal).put('/api/v1/profile', { ...valid, handle: 'taken' })).toEqual({
      status: 409,
      body: { error: 'handle_taken', message: 'This handle is already taken' },
    })
  })

  describe('the claim-reserved handle route', () => {
    const reserved = {
      status: 400,
      body: { error: 'handle_reserved', message: 'This handle is reserved' },
    }
    const stored = (userId: string) =>
      t.db
        .selectFrom('profiles')
        .select(['handle', 'time_zone', 'locale'])
        .where('user_id', '=', userId)
        .executeTakeFirst()

    afterEach(async () => {
      await t.db.deleteFrom('profiles').where('handle', '=', 'route').execute()
      await t.db.deleteFrom('auth.organization').where('slug', '=', 'route').execute()
    })

    it.each(['route', 'Route', 'ROUTE'])(
      'refuses %s as a first handle and as a changed handle, writing nothing',
      async (handle) => {
        const fresh = await createTestUser(t.db)
        expect(await t.as(fresh.principal).put('/api/v1/profile', { ...valid, handle })).toEqual(
          reserved,
        )
        expect((await t.as(fresh.principal).get('/api/v1/profile')).status).toBe(404)

        const editor = await createTestUser(t.db)
        const api = t.as(editor.principal)
        const own = `own-${editor.id.slice(0, 8)}`
        expect((await api.put('/api/v1/profile', { ...valid, handle: own })).status).toBe(201)
        expect(await api.put('/api/v1/profile', { ...valid, handle, locale: 'de' })).toEqual(
          reserved,
        )
        expect(await stored(editor.id)).toEqual({
          handle: own,
          time_zone: 'Europe/Berlin',
          locale: 'en-GB',
        })
      },
    )

    it("keeps a legacy route owner's handle, pages and saves, and never gives route back", async () => {
      const f = createFixtures(t.db)
      const owner = await createTestUser(t.db, 'Legacy route owner')
      await t.db
        .insertInto('profiles')
        .values({ user_id: owner.id, handle: 'route', time_zone: 'UTC', locale: 'en' })
        .execute()
      await f.schedule(owner.id, { timeZone: 'UTC' })
      await f.eventType(owner.principal.organization.id, owner.id, { slug: 'intro' })
      const api = t.as(owner.principal)
      expect((await t.anonymous.get('/api/v1/public/route/intro')).status).toBe(200)

      const saved = await api.put('/api/v1/profile', {
        handle: 'route',
        timeZone: 'america/new_york',
        locale: 'de',
      })
      expect(saved).toMatchObject({
        status: 200,
        body: { handle: 'route', timeZone: 'America/New_York', locale: 'de' },
      })
      expect(await api.put('/api/v1/profile', { ...valid, handle: 'Route' })).toEqual(reserved)
      const other = await createTestUser(t.db)
      expect(
        await t.as(other.principal).put('/api/v1/profile', { ...valid, handle: 'route' }),
      ).toEqual(reserved)
      expect((await t.anonymous.get('/api/v1/public/route/intro')).status).toBe(200)

      const away = `away-${owner.id.slice(0, 8)}`
      expect((await api.put('/api/v1/profile', { ...valid, handle: away })).status).toBe(200)
      expect(await api.put('/api/v1/profile', { ...valid, handle: 'route' })).toEqual(reserved)
      expect(await stored(owner.id)).toMatchObject({ handle: away })
      expect((await t.anonymous.get('/api/v1/public/route/intro')).status).toBe(404)
      expect((await t.anonymous.get(`/api/v1/public/${away}/intro`)).status).toBe(200)
    })

    it('leaves the team slug route to teams', async () => {
      const f = createFixtures(t.db)
      const host = await f.host({ timeZone: 'UTC' })
      await f.schedule(host.userId, { timeZone: 'UTC' })
      const team = await f.organization('route')
      await f.member(host.userId, team, 'owner')
      await f.eventType(team, null, { slug: 'intro', hosts: [{ userId: host.userId }] })
      expect(await t.anonymous.get('/api/v1/public/teams/route/intro')).toMatchObject({
        status: 200,
        body: { slug: 'intro' },
      })
    })
  })

  it('refuses cookie-authenticated writes from another origin', async () => {
    const user = await createTestUser(t.db)
    const session = { ...user.principal, kind: 'session' as const, sessionId: 'session-1' }
    const foreign = await t.as(session, { origin: 'https://evil.example' }).put('/api/v1/profile', {
      ...valid,
      handle: 'cookie-user',
    })
    expect(foreign.status).toBe(403)
    expect(foreign.body).toMatchObject({ error: 'forbidden' })
    const own = await t.as(session, { origin: PUBLIC_URL }).put('/api/v1/profile', {
      ...valid,
      handle: 'cookie-user',
    })
    expect(own.status).toBe(201)
  })
})
