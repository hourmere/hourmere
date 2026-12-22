import '@hono/zod-openapi'
import { randomUUID } from 'node:crypto'
import type { Principal } from '@hourmere/auth'
import { type EntitlementOverrides, featureKeys, limitKeys } from '@hourmere/core/entitlements'
import { createDb, type Db } from '@hourmere/db'
import { admission, EntitlementUnavailable } from '@hourmere/db/entitlements'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import {
  archiveRoutingForm,
  createRoutingForm,
  getBranding,
  getPublicBranding,
  getPublicRoutingForm,
  getRoutingForm,
  publishRoutingForm,
  resolveRoutingContinuation,
  setBranding,
  submitRoutingForm,
  updateRoutingForm,
} from '@hourmere/scheduling'
import {
  createFixtures,
  createTestTeam,
  createTestUser,
  testContext,
} from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runCli } from '../../../tools/cli/src/cli.ts'
import { entitlementKeys } from '../../../tools/cli/src/client.ts'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { configureDeployment } from './entitlement-context.ts'
import { type DiscoverEntitlements, entitlementDiscovery } from './entitlement-discovery.ts'
import { bookingTools } from './mcp/bookings.ts'
import { mcpEndpoint } from './mcp/endpoint.ts'
import { organizationEntitlementsTool } from './mcp/entitlements.ts'
import { runTool } from './mcp/tools.ts'
import { operateEntitlements } from './organization-entitlements.ts'
import { analyticsRoutes } from './routes/analytics.ts'
import { publicRoutes } from './routes/public.ts'

const url = process.env.DATABASE_URL
const range = { startDate: '2026-11-01', endDate: '2026-11-02', timeZone: 'UTC' }
const activity = `/api/v1/analytics/bookings?${new URLSearchParams(range)}`
const headers = { authorization: 'Bearer hm_fixture' }
const publicUrl = 'http://localhost:4186'
const unavailable = { error: 'entitlement_denied', key: 'team.analytics' }
const env = {
  DATABASE_URL: 'postgres://localhost/unused',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  HOURMERE_DEPLOYMENT: 'cloud',
  CLOUD_DEFAULT_PLAN: 'free',
  SIGNUP: 'open',
  FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
}
const cloud = loadConfig(env)

it('pins the standalone CLI error key allowlist to the resolver', () => {
  expect(entitlementKeys).toEqual(new Set([...featureKeys, ...limitKeys]))
})
it('keeps Cloud stops above configuration and leaves self-hosted host notes alone', () => {
  const enabled = { ...env, FOLLOW_UP_HOST_NOTES_ENABLED: 'true', PAID_BOOKINGS_ENABLED: 'true' }
  expect(() => loadConfig(enabled)).toThrow('HOURMERE_DEPLOYMENT=cloud')
  expect(cloud).toMatchObject({
    FOLLOW_UP_HOST_NOTES_ENABLED: false,
    PAID_BOOKINGS_ENABLED: false,
  })
  expect(loadConfig({ ...enabled, HOURMERE_DEPLOYMENT: 'self-hosted' })).toMatchObject({
    FOLLOW_UP_HOST_NOTES_ENABLED: true,
    PAID_BOOKINGS_ENABLED: true,
  })
})

describe.skipIf(!url)('resource owner admission and credential budgets', () => {
  let owned: TestDatabase
  let db: Db
  let caller: Principal
  beforeAll(async () => {
    owned = await createTestDatabase(url as string, undefined, { tag: 'plan_admission' })
    db = createDb(owned.pool)
    configureDeployment(db, cloud, true)
  })
  afterAll(async () => owned?.drop())
  function app(database = db, config = cloud) {
    const discoverEntitlements = entitlementDiscovery(database, config, true)
    return createApp({
      publicUrl,
      teamPermissionsDb: database,
      discoverEntitlements,
      checkDb: async () => {},
      authHandler: async () => new Response(null, { status: 404 }),
      resolveCaller: async () => ({ ok: true, principal: caller, setCookie: [] }),
      routes: [analyticsRoutes({ db: database }), publicRoutes({ db: database })],
      mcp: mcpEndpoint({
        tools: [
          organizationEntitlementsTool(discoverEntitlements),
          ...bookingTools({ db: database }),
        ],
        oauth: {
          resolve: async () =>
            caller.kind === 'oauth'
              ? { ok: true, principal: caller }
              : { ok: false, error: 'invalid_token' },
          handler: async () => new Response(null, { status: 404 }),
        },
      }),
    })
  }
  function assign(
    id: string,
    plan: 'team' | 'free' | 'pro',
    overrides: EntitlementOverrides = {},
    expectedRevision = 0,
  ) {
    return operateEntitlements(db, cloud, true, id, {
      action: 'write',
      actor: 'test',
      reason: 'fixture',
      expectedRevision,
      change: { action: 'set', plan, overrides },
    })
  }
  function session(principal: Principal): Principal {
    return {
      kind: 'session',
      sessionId: randomUUID(),
      user: principal.user,
      organization: principal.organization,
    }
  }
  const usage = async (id: string) =>
    Number(
      (
        await db
          .selectFrom('organization_api_minute_counters')
          .where('organization_id', '=', id)
          .select((eb) => eb.fn.sum('request_count').as('total'))
          .executeTakeFirstOrThrow()
      ).total,
    )
  it('projects only effective policy for a member, including lowered limits and read-key CLI parity', async () => {
    const owner = await createTestUser(db)
    const member = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: member, role: 'member' },
    ])
    const server = app()
    const path = `/api/v1/organizations/${team.id}/entitlements`
    caller = session(team.as(member))
    const read = async () => {
      const response = await server.request(path, {
        headers: caller.kind === 'api_key' ? headers : {},
      })
      expect(response.status).toBe(200)
      return response.json() as ReturnType<DiscoverEntitlements>
    }
    expect(await read()).toMatchObject({
      plan: null,
      revision: 0,
      limits: { 'api.requestsPerMinute': null },
    })
    await assign(team.id, 'team', {
      'team.analytics': false,
      'team.members': 4,
      'embed.origins': [],
    })
    const expected = await read()
    expect(expected).toMatchObject({
      plan: 'team',
      revision: 1,
      features: { 'team.analytics': false, 'team.roundRobin': true, 'mail.templates': false },
      limits: { 'team.members': 4, 'api.requestsPerMinute': 600 },
    })
    expect(Object.keys(expected).sort()).toEqual(['features', 'limits', 'plan', 'revision'])
    expect(Object.keys(expected.features).sort()).toEqual([...featureKeys].sort())
    expect(Object.keys(expected.limits).sort()).toEqual([...limitKeys].sort())
    expect(await (await server.request('/api/v1/me')).json()).toMatchObject({
      organization: { entitlements: expected },
    })
    caller = { ...team.as(member), kind: 'api_key', apiKeyScope: 'read', apiKeyId: randomUUID() }
    expect(await read()).toEqual(expected)
    let stdout = ''
    expect(
      await runCli({
        argv: ['entitlements'],
        env: { HOURMERE_URL: publicUrl, HOURMERE_API_KEY: 'hm_fixture' },
        stdin: (async function* () {})(),
        stdout: (line) => {
          stdout += line
        },
        stderr: () => {},
        fetch: async (input, init) => server.request(input, init),
      }),
    ).toBe(0)
    expect(JSON.parse(stdout)).toEqual(expected)
    caller = session(member.principal)
    expect((await server.request(path)).status).toBe(404)
    await assign(team.id, 'free', {}, 1)
    caller = session(team.as(member))
    expect(await read()).toMatchObject({
      plan: 'free',
      revision: 2,
      features: { 'team.roundRobin': false },
      limits: { 'team.members': 1 },
    })
  })

  it('checks scope and live role before plan, preserves personal analytics and transports the same denial', async () => {
    const owner = await createTestUser(db)
    const member = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: member, role: 'member' },
    ])
    const server = app()
    await assign(team.id, 'free')
    await assign(owner.principal.organization.id, 'free')
    caller = owner.principal
    expect((await server.request(activity, { headers })).status).toBe(200)
    caller = team.as(member)
    expect(await (await server.request(activity, { headers })).json()).toMatchObject({
      error: 'insufficient_role',
    })
    caller = { ...team.as(owner), kind: 'api_key', apiKeyScope: 'bookings', apiKeyId: randomUUID() }
    expect(await (await server.request(activity, { headers })).json()).toMatchObject({
      error: 'insufficient_scope',
    })
    caller = { ...caller, apiKeyScope: 'read' }
    const response = await server.request(activity, { headers })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual(unavailable)
    const tool = bookingTools({ db }).find((t) => t.name === 'get_booking_activity')
    if (!tool) throw new Error('missing activity tool')
    expect(await runTool(tool, range, { caller, rateLimit: () => {} }, () => {})).toEqual({
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(unavailable) }],
    })
    let stderr = ''
    const result = await runCli({
      argv: ['booking-activity', '--input', '-'],
      env: { HOURMERE_URL: publicUrl, HOURMERE_API_KEY: 'hm_fixture' },
      stdin: (async function* () {
        yield JSON.stringify(range)
      })(),
      stdout: () => {},
      stderr: (line) => {
        stderr += line
      },
      fetch: async (input, init) => server.request(input, init),
    })
    expect(result).toBe(1)
    expect(JSON.parse(stderr)).toMatchObject(unavailable)
    await assign(team.id, 'team', {}, 1)
    expect((await server.request(activity, { headers })).status).toBe(200)
  })
  it('charges optional-key REST and key/OAuth MCP once across replicas, excluding browser and anonymous calls', async () => {
    const user = await createTestUser(db)
    const id = user.principal.organization.id
    const second = createDb(owned.pool)
    configureDeployment(second, cloud, true)
    const a = app(),
      b = app(second)
    await assign(id, 'free', { 'api.requestsPerMinute': 0 })
    caller = session(user.principal)
    expect((await a.request(activity)).status).toBe(200)
    const path = '/api/v1/public/missing/example'
    expect((await a.request(path)).status).toBe(404)
    expect(await usage(id)).toBe(0)
    caller = user.principal
    const mcp = (token: string) =>
      b.request('/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: '{}',
      })
    const responses = [await a.request(path, { headers }), await mcp('hm_another')]
    caller = {
      ...caller,
      kind: 'oauth',
      clientId: 'fixture',
      oauthConsentId: randomUUID(),
      scopes: ['mcp:tools'],
    }
    responses.push(await mcp('fixture.oauth'))
    for (const response of responses) {
      expect(response.status).toBe(429)
      expect(await response.json()).toEqual({ error: 'rate_limited' })
      expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0)
      expect(Number(response.headers.get('Retry-After'))).toBeLessThanOrEqual(60)
    }
    expect(await usage(id)).toBe(3)
    await assign(id, 'pro', { 'api.requestsPerMinute': 1 }, 1)
    caller = user.principal
    const res = await a.request(activity, { headers })
    const windows = await db
      .selectFrom('organization_api_minute_counters')
      .select('request_count')
      .where('organization_id', '=', id)
      .execute()
    // A minute change can admit the first request of a new window.
    if (windows.length === 1) expect(res.status).toBe(429)
    expect(await usage(id)).toBe(4)
    const other = await createTestUser(db)
    caller = other.principal
    expect((await a.request(activity, { headers })).status).toBe(200)
    expect(await usage(other.principal.organization.id)).toBe(0)
  })
  it('ignores assigned rows on self-hosted, keeps unassigned Cloud responses identical and fails closed on unknown policies', async () => {
    const user = await createTestUser(db)
    const team = await createTestTeam(db, [{ user, role: 'owner' }])
    const legacy = createDb(owned.pool)
    configureDeployment(legacy, cloud, true)
    configureDeployment(legacy, loadConfig({ ...env, HOURMERE_DEPLOYMENT: 'self-hosted' }), true)
    caller = team.as(user)
    const unassigned = await app().request(activity, { headers })
    expect(unassigned.status).toBe(200)
    await assign(team.id, 'free', { 'api.requestsPerMinute': 0 })
    const selfHosted = app(legacy, loadConfig({ ...env, HOURMERE_DEPLOYMENT: 'self-hosted' }))
    const path = `/api/v1/organizations/${team.id}/entitlements`
    expect(await (await selfHosted.request(path, { headers })).json()).toMatchObject({
      plan: null,
      revision: 0,
      limits: { 'api.requestsPerMinute': null, 'team.members': 100 },
    })
    const self = await selfHosted.request(activity, { headers })
    expect(self.status).toBe(200)
    expect(await self.text()).toBe(await unassigned.text())
    expect(await usage(team.id)).toBe(0)
    await db.transaction().execute(async (trx) => {
      await sql`create temporary table organization_entitlements as select organization_id, 'unknown'::text plan, overrides, revision from public.organization_entitlements`.execute(
        trx,
      )
      await expect(admission(trx, team.id)).rejects.toBeInstanceOf(EntitlementUnavailable)
      caller = session(team.as(user))
      const unknown = app(trx)
      const me = await unknown.request('/api/v1/me')
      expect(me.status).toBe(200)
      expect(await me.json()).not.toHaveProperty('organization.entitlements')
      const direct = await unknown.request(path)
      expect(direct.status).toBe(503)
      expect(await direct.json()).toEqual({ error: 'service_unavailable' })
      await sql`drop table pg_temp.organization_entitlements`.execute(trx)
    })
  })
  it('keeps the Cloud text ceiling on Team while allowing built-in workflow mail', async () => {
    const owner = await createTestUser(db)
    const team = await createTestTeam(db, [{ user: owner, role: 'owner' }])
    await assign(team.id, 'team')
    const policy = await admission(db, team.id, 'workflows')
    expect(policy?.features['mail.templates']).toBe(false)
    expect(policy?.features['mail.hostNotes']).toBe(false)
  })
  it('retains authorized branding reads and removal while suppressing public presentation and new writes', async () => {
    const user = await createTestUser(db)
    const id = user.principal.organization.id
    const ctx = testContext(db, session(user.principal))
    const changes = { brandPrimaryColor: '#253254' }
    await setBranding(ctx, changes)
    expect(await getPublicBranding(db, id)).toMatchObject({ primaryColor: '#253254' })
    await assign(id, 'team', { branding: false })
    expect(await getPublicBranding(db, id)).toBeUndefined()
    expect(await getBranding(ctx)).toMatchObject(changes)
    await expect(setBranding(ctx, changes)).rejects.toMatchObject({ key: 'branding' })
    expect(await setBranding(ctx, { brandPrimaryColor: null })).toMatchObject({
      brandPrimaryColor: null,
    })
  })
  it('serializes form growth, retains replays, blocks live continuations on downgrade and permits archive', async () => {
    const user = await createTestUser(db)
    const team = await createTestTeam(db, [{ user, role: 'owner' }])
    const principal = session(team.as(user))
    const ctx = testContext(db, principal)
    const id = team.id
    const eventTypeId = await createFixtures(db).eventType(id, null, {
      hosts: [{ userId: user.id }],
    })
    const input = {
      requestId: randomUUID(),
      slug: 'lead',
      title: 'Lead',
      questions: [{ id: randomUUID(), type: 'short_text', label: 'Company' }],
      fallback: { kind: 'event', eventTypeId, mappings: [] },
    }
    await assign(id, 'team', {
      'routing.unarchived': 1,
      'routing.versionsPerForm': 1,
      'routing.liveReceiptsPerForm': 1,
    })
    const f = await createRoutingForm(ctx, input)
    await expect(
      createRoutingForm(ctx, { ...input, slug: 'next', requestId: randomUUID() }),
    ).rejects.toMatchObject({ key: 'routing.unarchived' })
    const published = await publishRoutingForm(ctx, f.id, { expectedRevision: 1 })
    await expect(publishRoutingForm(ctx, f.id, { expectedRevision: 2 })).rejects.toMatchObject({
      key: 'routing.versionsPerForm',
    })
    const live = await updateRoutingForm(ctx, f.id, { expectedRevision: 2, enabled: true })
    const address = { teamSlug: principal.organization.slug, slug: input.slug }
    expect(await getPublicRoutingForm(db, address)).toMatchObject({ title: input.title })
    const deps = { db, now: ctx.now, routingFormsEnabled: true, routingSecret: 'r'.repeat(32) }
    const submit = () =>
      submitRoutingForm(
        deps,
        { organizationId: id, formId: f.id },
        { versionId: published.version.id, answers: {} },
      )
    const receipt = await submit()
    if (receipt.kind !== 'continuation') throw new Error('missing continuation')
    await expect(submit()).rejects.toMatchObject({ code: 'routing_unavailable' })
    await assign(id, 'free', { 'routing.forms': false }, 1)
    expect(await createRoutingForm(ctx, input)).toEqual(live)
    expect(await getRoutingForm(ctx, f.id)).toEqual(live)
    await expect(getPublicRoutingForm(db, address)).rejects.toMatchObject({
      code: 'routing_form_not_found',
    })
    await expect(resolveRoutingContinuation(deps, receipt.routeToken)).rejects.toMatchObject({
      code: 'routing_unavailable',
    })
    await expect(
      updateRoutingForm(ctx, f.id, { expectedRevision: 3, title: 'New' }),
    ).rejects.toMatchObject({ key: 'routing.forms' })
    await updateRoutingForm(ctx, f.id, { expectedRevision: 3, enabled: false })
    await archiveRoutingForm(ctx, f.id, { expectedRevision: 4 })
    await assign(id, 'team', { 'routing.total': 1 }, 2)
    await expect(
      createRoutingForm(ctx, { ...input, slug: 'new', requestId: randomUUID() }),
    ).rejects.toMatchObject({ key: 'routing.total' })
  })
})
