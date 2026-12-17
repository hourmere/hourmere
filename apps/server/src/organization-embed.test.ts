import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Principal } from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createFixtures, createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { configureDeployment } from './entitlement-context.ts'
import { cloudEmbedPolicy } from './organization-embed.ts'
import { bookingAttribution } from './organization-entitlements.ts'
import { instanceRoutes } from './routes/instance.ts'
import { publicRoutes } from './routes/public.ts'
import { APP_CSP } from './security-headers.ts'

const publicUrl = 'https://book.example'
const a = 'https://a.example'
const b = 'https://b.example'
const local = 'http://localhost:8080'
const capabilities = { ssoOidcEnabled: false, ssoSamlEnabled: false }
const read = '/api/v1/instance/embed'
const header = 'X-Expected-Organization-Id'
const doc = (path: string, parentOrigin: string) =>
  `/embed${path}?${new URLSearchParams({ parentOrigin, embedId: 'abcdefghijklmnop' })}`

describe.skipIf(!process.env.DATABASE_URL)('organization embed admission and settings', () => {
  let owned: TestDatabase
  let db: Db
  let dist: string
  beforeAll(async () => {
    owned = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(owned.pool)
    dist = await mkdtemp(join(tmpdir(), 'hourmere-org-embed-'))
    await writeFile(join(dist, 'index.html'), '<!doctype html><title>Booking</title>')
  })
  afterAll(async () => {
    await owned?.drop()
    if (dist) await rm(dist, { recursive: true })
  })

  async function session(user: Principal) {
    const { id: sessionId } = await db
      .insertInto('auth.session')
      .values({
        token: randomUUID(),
        userId: user.user.id,
        activeOrganizationId: user.organization.id,
        expiresAt: new Date(Date.now() + 3600000),
        updatedAt: new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return { kind: 'session', sessionId, user: user.user, organization: user.organization } as const
  }

  function client(principal: Principal, origins = [a, b, local], mode = 'cloud') {
    const config = loadConfig({
      DATABASE_URL: owned.url,
      PUBLIC_URL: publicUrl,
      BETTER_AUTH_SECRET: 'synthetic-embed-origin-tests-only-32-characters',
      ...(mode !== 'default' && { HOURMERE_DEPLOYMENT: mode }),
      ...(mode === 'cloud' && {
        CLOUD_DEFAULT_PLAN: 'free',
        SIGNUP: 'open',
        FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
      }),
      EMBED_ALLOWED_ORIGINS: origins.join(','),
    })
    // Clients can have different deployment settings while sharing the same database.
    const appDb = createDb(owned.pool)
    configureDeployment(appDb, config, false)
    const cloudEmbed = cloudEmbedPolicy(appDb, config, false, capabilities)
    const app = createApp({
      checkDb: async () => {},
      authHandler: async () => new Response(null, { status: 404 }),
      resolveCaller: async () => ({ ok: true, principal, setCookie: [] }),
      publicUrl,
      webDist: dist,
      embedOrigins: config.EMBED_ALLOWED_ORIGINS,
      cloudEmbed,
      ssoTeamReads: { db: appDb, capabilities },
      routes: [
        publicRoutes({ db: appDb, hideBookingAttribution: bookingAttribution(appDb, config) }),
        instanceRoutes({
          publicUrl,
          socialProviders: {},
          embedAllowedOrigins: config.EMBED_ALLOWED_ORIGINS,
          cloudEmbed,
        }),
      ],
    })
    const id = principal.organization.id
    return {
      get: (path = read, headers: Record<string, string> = {}) => app.request(path, { headers }),
      put: (values: string[], target = id, expected: string | null = id, origin = publicUrl) =>
        app.request(`/api/v1/organizations/${target}/embed-origins`, {
          method: 'PUT',
          headers: {
            origin,
            'content-type': 'application/json',
            ...(expected && { [header]: expected }),
          },
          body: JSON.stringify({ origins: values }),
        }),
    }
  }

  async function assign(
    id: string,
    plan: 'team' | 'free' | 'pro' | null,
    overrides: Record<string, unknown> = {},
  ) {
    await owned.pool.query(
      `INSERT INTO organization_entitlements (organization_id,plan,overrides)
      VALUES ($1,$2,$3) ON CONFLICT (organization_id) DO UPDATE SET
      plan=excluded.plan, overrides=excluded.overrides, revision=organization_entitlements.revision+1`,
      [id, plan, overrides],
    )
  }

  async function space() {
    const f = createFixtures(db)
    const user = await createTestUser(db)
    const team = await createTestTeam(db, [{ user, role: 'owner' }])
    const handle = `ada-${user.id.slice(0, 8)}`
    await db.insertInto('profiles').values({ user_id: user.id, handle, time_zone: 'UTC' }).execute()
    const personal = user.principal.organization.id
    await f.eventType(personal, user.id, { slug: 'intro' })
    await f.eventType(team.id, null, { slug: 'intro', hosts: [{ userId: user.id }] })
    const owner = await session(team.as(user))
    return {
      owner,
      handle,
      personal,
      team: team.id,
      personalPath: `/${handle}/intro`,
      teamPath: `/team/${owner.organization.slug}/intro`,
    }
  }

  async function denied(response: Response) {
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'embedding_not_allowed' })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('content-security-policy')).toBeNull()
  }

  it('keeps legacy origins and headers for default deployment and unassigned Cloud spaces', async () => {
    const { owner, team, teamPath } = await space()
    const origins = ['https://A.example:443/', local, a]
    const legacy = client(owner, origins, 'default')
    const cloud = client(owner, origins)
    const verify = async () => {
      for (const c of [legacy, cloud]) {
        expect(await (await c.get()).json()).toEqual({ publicUrl, embedAllowedOrigins: [a, local] })
        for (const parent of [a, local]) {
          const response = await c.get(doc(teamPath, parent))
          expect(response.status).toBe(200)
          expect(response.headers.get('content-security-policy')).toBe(
            APP_CSP.replace("frame-ancestors 'none'", `frame-ancestors ${parent}`),
          )
          expect(response.headers.get('x-frame-options')).toBeNull()
          expect(response.headers.get('cache-control')).toBe('no-store')
          expect(response.headers.get('referrer-policy')).toBe('no-referrer')
        }
        await denied(await c.get(doc(teamPath, b)))
      }
    }
    await verify() // No policy row on upgrade.
    await assign(team, 'free')
    expect((await cloud.put([a])).status).toBe(200)
    await denied(await cloud.get(doc(teamPath, local)))
    expect((await legacy.get(doc(teamPath, local))).status).toBe(200)
    await assign(team, null)
    await verify() // Explicit clear with a narrower list still in storage.
    await assign(team, 'free')
    await denied(await cloud.get(doc(teamPath, local)))
    expect((await cloud.get(doc(teamPath, a))).status).toBe(200)
  })

  it('isolates unrelated owners and rejects stale session reads and writes after a switch', async () => {
    const first = await space()
    const second = await space()
    await assign(first.team, 'team')
    await assign(second.team, 'team')
    const left = client(first.owner)
    const right = client(second.owner)
    expect((await left.put([a])).status).toBe(200)
    expect((await right.put([b])).status).toBe(200)
    const foreign = await left.get(read, { [header]: second.team })
    expect(foreign.status).toBe(409)
    expect(await foreign.json()).toEqual({ error: 'organization_context_changed' })
    expect((await left.put([a], second.team)).status).toBe(403)
    expect((await left.put([a], second.team, second.team)).status).toBe(403)
    expect(await (await left.get()).json()).toEqual({
      publicUrl,
      embedAllowedOrigins: [a],
      embedMaxOrigins: 3,
    })
    expect(await (await right.get()).json()).toEqual({
      publicUrl,
      embedAllowedOrigins: [b],
      embedMaxOrigins: 3,
    })
    // The request resolved the old principal just before the session switched.
    await db
      .updateTable('auth.session')
      .set({ activeOrganizationId: first.personal })
      .where('id', '=', first.owner.sessionId)
      .execute()
    expect((await left.get()).status).toBe(409)
    expect((await left.put([b])).status).toBe(409)
    await denied(await left.get(doc(first.teamPath, b)))
    expect((await left.get(doc(first.teamPath, a))).status).toBe(200)
  })

  it('uses the persisted booking owner for HTML and exact framing, regardless of the active session', async () => {
    const { owner, personal, team, personalPath, teamPath } = await space()
    await assign(team, 'team')
    await assign(personal, 'free')
    const c = client(owner)
    expect(await (await c.get()).json()).toEqual({
      publicUrl,
      embedAllowedOrigins: [],
      embedMaxOrigins: 3,
    })
    await denied(await c.get(doc(teamPath, a)))
    expect((await c.put([a])).status).toBe(200)
    const allowed = await c.get(doc(teamPath, a))
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get('content-security-policy')).toBe(
      APP_CSP.replace("frame-ancestors 'none'", `frame-ancestors ${a}`),
    )
    expect(allowed.headers.get('x-frame-options')).toBeNull()
    expect(allowed.headers.get('cache-control')).toBe('no-store')
    await denied(await c.get(doc(personalPath, a)))
    await denied(await c.get(doc(teamPath, b)))
    await denied(await c.get(doc(`${teamPath}-missing`, a)))
    await assign(personal, null)
    expect((await c.get(doc(personalPath, b))).status).toBe(200)
    await denied(await c.get(doc(teamPath, b)))
  })

  it('uses the team policy for attribution, framing and admission under a personal handle', async () => {
    const { owner, team, personal, handle } = await space()
    const f = createFixtures(db)
    await f.eventType(team, owner.user.id, { slug: 'shared' })
    await assign(personal, 'free')
    await assign(team, 'team', { 'branding.hideAttribution': false })
    const c = client(owner)
    expect((await c.put([a])).status).toBe(200)
    const page = `/api/v1/public/${handle}/shared`
    const framed = doc(`/${handle}/shared`, a)
    expect(await (await c.get(page)).json()).toHaveProperty('hideAttribution', false)
    expect((await c.get(framed)).status).toBe(200)

    await assign(team, 'team', { 'embed.widget': false })
    expect(await (await c.get(page)).json()).toHaveProperty('hideAttribution', true)
    await denied(await c.get(framed))

    await f.member((await createTestUser(db)).id, team)
    await assign(team, 'free')
    expect((await c.get(page)).status).toBe(404)
    await denied(await c.get(framed))
  })

  it('intersects in stored order after instance and policy shrink, then ignores storage on clear or self-host', async () => {
    const { owner, team, teamPath } = await space()
    const c = client(owner)
    expect(await (await c.get()).json()).toEqual({ publicUrl, embedAllowedOrigins: [a, b, local] })
    expect((await c.put([b])).status).toBe(403)
    await assign(team, 'pro')
    expect((await c.put([a, local, b])).status).toBe(200)
    const smaller = client(owner, [b, local])
    expect(await (await smaller.get()).json()).toEqual({
      publicUrl,
      embedAllowedOrigins: [local, b],
      embedMaxOrigins: 2,
    })
    await denied(await smaller.get(doc(teamPath, a)))
    await assign(team, 'pro', { 'embed.origins': [local, b], 'embed.maxOrigins': 1 })
    expect(await (await c.get()).json()).toEqual({
      publicUrl,
      embedAllowedOrigins: [local],
      embedMaxOrigins: 1,
    })
    await denied(await c.get(doc(teamPath, a)))
    await denied(await c.get(doc(teamPath, b)))
    expect((await c.get(doc(teamPath, local))).status).toBe(200)
    expect(await (await c.put([b, local])).json()).toEqual({
      error: 'entitlement_denied',
      key: 'embed.maxOrigins',
    })
    expect((await c.put([a])).status).toBe(400)
    await assign(team, 'pro', { 'embed.widget': false })
    await denied(await c.get(doc(teamPath, local)))
    expect(await (await c.put([b])).json()).toEqual({
      error: 'entitlement_denied',
      key: 'embed.widget',
    })
    expect((await c.put([])).status).toBe(200)
    const legacy = client(owner, [a, b], 'self-hosted')
    expect((await legacy.put([a])).status).toBe(403)
    expect(await (await legacy.get()).json()).toEqual({ publicUrl, embedAllowedOrigins: [a, b] })
    expect((await legacy.get(doc('/missing/intro', a))).status).toBe(200)
    await assign(team, null)
    const restored = client(owner, [a, b])
    expect(await (await restored.get()).json()).toEqual({ publicUrl, embedAllowedOrigins: [a, b] })
    for (const path of [doc(teamPath, b), doc(teamPath, local)]) {
      const before = await legacy.get(path),
        after = await restored.get(path)
      expect(after.status).toBe(before.status)
      expect([...after.headers]).toEqual([...before.headers])
      expect(await after.text()).toEqual(await before.text())
    }
  })

  it('binds verified managers to one space, canonicalizes exact origins and audits only successful replacements', async () => {
    const user = await createTestUser(db),
      admin = await createTestUser(db),
      member = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user, role: 'owner' },
      { user: admin, role: 'admin' },
      { user: member, role: 'member' },
    ])
    await assign(team.id, 'team')
    await assign(user.principal.organization.id, 'free')
    const owner = await session(team.as(user)),
      c = client(owner)
    const personal = user.principal.organization.id
    expect((await c.put([a], personal)).status).toBe(403)
    expect((await c.put([a], personal, personal)).status).toBe(409)
    expect((await c.put([a], team.id, null)).status).toBe(409)
    expect((await c.put([a], team.id, personal)).status).toBe(409)
    expect((await c.get(read, { [header]: personal })).status).toBe(409)
    expect((await c.put([a], team.id, team.id, b)).status).toBe(403)
    const reader = client(await session(team.as(member)))
    expect((await reader.put([a])).status).toBe(403)
    expect((await client(team.as(user)).put([a])).status).toBe(403)
    for (const origin of [
      'https://*.example',
      `${a}/path`,
      `${a}?q=1`,
      'http://a.example',
      'https://user@a.example',
      'https://outside.example',
    ])
      expect((await c.put([origin])).status).toBe(400)
    expect((await c.put(Array(33).fill(a))).status).toBe(400)
    expect(await (await c.put(['https://A.example:443/', a, local])).json()).toEqual({
      origins: [a, local],
    })
    const manager = client(await session(team.as(admin)))
    expect((await manager.put([b])).status).toBe(200)
    const response = await reader.get()
    expect(response.headers.get('vary')).toBe('Cookie, Authorization')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      publicUrl,
      embedAllowedOrigins: [b],
      embedMaxOrigins: 3,
    })
    expect(
      await db
        .selectFrom('audit_events')
        .select(['actor_id', 'target_id', 'details', 'credential_type'])
        .where('organization_id', '=', team.id)
        .where('action', '=', 'organization.embed_origins_updated')
        .orderBy('id')
        .execute(),
    ).toEqual(
      [user, admin].map((actor) => ({
        actor_id: actor.id,
        target_id: team.id,
        details: {},
        credential_type: 'session',
      })),
    )
    await db
      .updateTable('auth.user')
      .set({ emailVerified: false })
      .where('id', '=', user.id)
      .execute()
    expect((await c.put([])).status).toBe(403)
    expect((await c.get()).status).toBe(403)
    expect((await client(await session(admin.principal)).put([])).status).toBe(403)
    await assign(admin.principal.organization.id, 'free')
    expect((await client(await session(admin.principal)).put([b])).status).toBe(200)
  })

  it('fails closed when stored policy is unknown instead of inheriting the instance', async () => {
    const { owner, team, teamPath } = await space()
    await assign(team, 'team', { 'embed.origins': ['https://NOT-CANONICAL.example'] })
    const c = client(owner)
    await denied(await c.get(doc(teamPath, a)))
    expect((await c.get()).status).toBe(503)
    expect((await c.put([a])).status).toBe(503)
  })
})
