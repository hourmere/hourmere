import { randomBytes } from 'node:crypto'
import {
  type Auth,
  createAuth,
  createAuthPool,
  createBrowserSession,
  createCallerResolver,
  createMcpOAuthResolver,
} from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { advanceBookingDomain } from '@hourmere/db/booking-domains'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { bookingDomainDigest } from './booking-domain.ts'
import { loadConfig } from './config.ts'
import { productionAppOptions } from './server.ts'

const publicUrl = 'https://hourmere.app'
const secret = randomBytes(32).toString('base64')
const target = 'domains.hourmere.app'
const name = 'book.customer.org'
const expected = 'X-Expected-Organization-Id'
const unavailable = async (): Promise<never> => {
  throw new Error('No external calls for domain management')
}
type App = ReturnType<typeof createApp>
type Version = { id: string; revision: number }
type Challenge = { domain: Version; txtValue: string }

describe.skipIf(!process.env.DATABASE_URL)('booking domain management', () => {
  let owned: TestDatabase
  let db: Db
  let authPool: ReturnType<typeof createAuthPool>
  let auth: Auth
  let cloud: App
  let selfHosted: App
  let disabled: App

  function server(mode: 'cloud' | 'self-hosted', enabled = true) {
    const config = loadConfig({
      DATABASE_URL: owned.url,
      PUBLIC_URL: publicUrl,
      BETTER_AUTH_SECRET: secret,
      HOURMERE_DEPLOYMENT: mode,
      ...(mode === 'cloud' && {
        CLOUD_DEFAULT_PLAN: 'free',
        SIGNUP: 'open',
        FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
      }),
      ...(enabled && {
        CUSTOM_DOMAINS_ENABLED: 'true',
        CUSTOM_DOMAINS_TARGET: target,
        CUSTOM_DOMAINS_RESERVED_ZONES: 'operator.net',
      }),
    })
    // Each server owns its deployment settings, all use the same test pool.
    const appDb = createDb(owned.pool)
    return createApp(
      productionAppOptions({
        config,
        db: appDb,
        auth,
        resolveCaller: createCallerResolver({ auth, db: appDb }),
        resolveMcpOAuth: createMcpOAuthResolver({ auth, db: appDb, publicUrl }),
        checkDb: unavailable,
        waitlist: { verify: unavailable, remove: unavailable },
        invitationMailLimits: { secret },
        webhookSettings: { enabled: false },
        webhookQueue: { enqueue: unavailable },
        notify: unavailable,
        notifyAttendeeNoShow: unavailable,
        googleCalendar: undefined,
        microsoftCalendar: undefined,
        zoomConference: undefined,
        enqueueCalendarSync: unavailable,
        enqueueCalendarWritebackRecovery: unavailable,
        mailboxProofQueue: { enqueue: unavailable },
        scimMappingNotices: { enqueue: unavailable },
        enqueueScimInvitation: unavailable,
      }),
    )
  }

  beforeAll(async () => {
    owned = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(owned.pool)
    const { signup } = loadConfig({ DATABASE_URL: owned.url, BETTER_AUTH_SECRET: secret })
    authPool = createAuthPool(owned.url, signup)
    auth = createAuth({
      db,
      pool: authPool,
      baseURL: publicUrl,
      secret,
      signup,
      mailer: { send: unavailable },
    })
    cloud = server('cloud')
    selfHosted = server('self-hosted')
    disabled = server('self-hosted', false)
  })
  afterAll(async () => {
    await authPool?.end()
    await owned?.drop()
  })

  async function browser(userId: string, organizationId: string, app = cloud) {
    const session = await db.transaction().execute((trx) =>
      createBrowserSession(
        trx,
        { secret, publicUrl },
        {
          userId,
          organizationId,
          now: Temporal.Now.instant().toString(),
          headers: new Headers(),
        },
      ),
    )
    const cookie = session.cookie.split(';')[0] as string
    function client(
      pathId = organizationId,
      extra: Record<string, string | null> = {},
      base = publicUrl,
    ) {
      const path = `${base}/api/v1/organizations/${pathId}/booking-domain`
      const headers = new Headers({
        cookie,
        host: new URL(publicUrl).host,
        origin: publicUrl,
        [expected]: organizationId,
      })
      for (const [key, value] of Object.entries(extra))
        if (value === null) headers.delete(key)
        else headers.set(key, value)
      const post = (body: unknown) =>
        app.request(`${path}/challenges`, {
          method: 'POST',
          headers: { ...Object.fromEntries(headers), 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      return {
        me: () => app.request(`${publicUrl}/api/v1/me`, { headers }),
        status: () => app.request(path, { headers }),
        claim: (hostname = name) => post({ name: hostname, expectedRevision: 0 }),
        rotate: ({ id, revision }: Version) => post({ id, expectedRevision: revision }),
        disconnect: ({ id, revision }: Version) =>
          app.request(`${path}?id=${id}&expectedRevision=${revision}`, {
            method: 'DELETE',
            headers,
          }),
      }
    }
    return { ...client(), client }
  }

  function assign(
    id: string,
    plan: 'team' | 'pro' | 'free' | null,
    overrides: Record<string, unknown> = {},
  ) {
    return owned.pool.query(
      `INSERT INTO organization_entitlements (organization_id,plan,overrides)
       VALUES ($1,$2,$3) ON CONFLICT (organization_id) DO UPDATE SET
       plan=excluded.plan, overrides=excluded.overrides, revision=organization_entitlements.revision+1`,
      [id, plan, overrides],
    )
  }
  function stored(id: string) {
    return db
      .selectFrom('booking_domains')
      .selectAll()
      .where('organization_id', '=', id)
      .executeTakeFirst()
  }
  function journal(id: string) {
    return db
      .selectFrom('audit_events')
      .select(['action', 'actor_id', 'credential_type', 'target_type', 'target_id', 'details'])
      .where('organization_id', '=', id)
      .where('action', 'like', 'booking_domain.%')
      .orderBy('id')
      .execute()
  }
  async function challenged(response: Response) {
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const result = (await response.json()) as Challenge
    expect(/^hourmere-booking=[A-Za-z0-9_-]{43}$/.test(result.txtValue)).toBe(true)
    return result
  }
  async function denied(response: Response) {
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'entitlement_denied', key: 'domain.custom' })
  }

  it('requires an explicit Cloud grant, preserves inspection and disconnect after a restriction', async () => {
    const user = await createTestUser(db)
    const id = user.principal.organization.id
    const c = await browser(user.id, id)
    await denied(await c.claim())
    for (const plan of ['free', null] as const) {
      await assign(id, plan)
      await denied(await c.claim())
      expect(await (await c.status()).json()).toEqual({ allowed: false, domain: null })
    }
    expect(await stored(id)).toBeUndefined()
    expect(await journal(id)).toEqual([])
    await assign(id, 'pro')
    expect(await (await c.me()).json()).toMatchObject({
      organization: { entitlements: { plan: 'pro', features: { 'domain.custom': true } } },
    })
    const { domain } = await challenged(await c.claim())
    await assign(id, 'pro', { 'domain.custom': false })
    await denied(await c.rotate(domain))
    expect(await (await c.status()).json()).toMatchObject({
      allowed: false,
      domain: { id: domain.id, name },
    })
    expect((await c.disconnect(domain)).status).toBe(204)
    expect(await stored(id)).toBeUndefined()
    await denied(await c.claim())
  })

  it('shares five challenges per day across rotations, disconnects and managers of one space', async () => {
    const owner = await createTestUser(db)
    const admin = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: admin, role: 'admin' },
    ])
    const a = await browser(owner.id, team.id, selfHosted)
    const b = await browser(admin.id, team.id, selfHosted)
    const first = await challenged(await a.claim())
    expect((await a.claim()).status).toBe(409)
    expect((await b.disconnect(first.domain)).status).toBe(204)
    let { domain } = await challenged(await b.claim())
    for (let i = 0; i < 3; i++) domain = (await challenged(await a.rotate(domain))).domain
    const blocked = await b.rotate(domain)
    expect(blocked.status).toBe(429)
    expect(await blocked.json()).toEqual({ error: 'rate_limited' })
    expect((await stored(team.id))?.revision).toBe(domain.revision)
    expect(await journal(team.id)).toHaveLength(6)
    expect((await a.disconnect(domain)).status).toBe(204)
    expect((await a.claim('another.customer.org')).status).toBe(429)
    const other = await browser(owner.id, owner.principal.organization.id, selfHosted)
    await challenged(await other.claim())
  })

  it('serializes competing tabs, shows proof once and journals only committed transitions', async () => {
    const owner = await createTestUser(db)
    const admin = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: admin, role: 'admin' },
    ])
    await assign(team.id, 'team')
    const c = await browser(owner.id, team.id)
    const a = await browser(admin.id, team.id)
    const first = await challenged(await c.claim('Book.Customer.ORG'))
    const row = await stored(team.id)
    if (!row) throw new Error('Missing claim')
    const digest = bookingDomainDigest(publicUrl, team.id, name, row.generation, first.txtValue)
    expect(digest === row.challenge_digest).toBe(true)
    expect(
      digest ===
        bookingDomainDigest(
          publicUrl,
          owner.principal.organization.id,
          name,
          row.generation,
          first.txtValue,
        ),
    ).toBe(false)
    expect(JSON.stringify(row).includes(first.txtValue.slice('hourmere-booking='.length))).toBe(
      false,
    )
    expect(first.domain).toMatchObject({
      id: row.id,
      name,
      revision: 1,
      state: 'pending',
      txtName: `_hourmere-booking.${name}`,
      cnameTarget: target,
      lastCheckOutcome: null,
      challengeExpiresAt: row.challenge_expires_at?.toISOString(),
      nextCheckAt: row.next_check_at.toISOString(),
    })
    expect((await a.claim('second.customer.org')).status).toBe(409)
    const attempts = await Promise.all([a.rotate(first.domain), a.rotate(first.domain)])
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 409])
    const second = await challenged(attempts.find((r) => r.ok) as Response)
    expect(second.txtValue === first.txtValue).toBe(false)
    const next = await stored(team.id)
    if (!next?.challenge_digest) throw new Error('Missing rotated claim')
    expect(next.generation).not.toBe(row.generation)
    expect(next.challenge_digest === row.challenge_digest).toBe(false)
    expect(second.domain).toMatchObject({ id: first.domain.id, revision: 2 })
    const stale = await c.disconnect(first.domain)
    expect(stale.status).toBe(409)
    expect(await stale.json()).toEqual({ error: 'booking_domain_conflict' })
    const status = await c.client(team.id, { [expected]: null }).status()
    expect(status.headers.get('cache-control')).toBe('private, no-store')
    const result = await status.json()
    expect(JSON.stringify(result).includes(second.txtValue.slice('hourmere-booking='.length))).toBe(
      false,
    )
    expect(JSON.stringify(result).includes(next.challenge_digest)).toBe(false)
    expect(result).toEqual({ allowed: true, domain: second.domain })
    expect((await c.disconnect(second.domain)).status).toBe(204)
    expect(await (await c.status()).json()).toEqual({ allowed: true, domain: null })
    const audit = (action: string, actor: string, generation: string) => ({
      action: `booking_domain.${action}`,
      actor_id: actor,
      credential_type: 'session',
      details: {},
      target_type: 'booking_domain_generation',
      target_id: `${first.domain.id}:${generation}`,
    })
    expect(await journal(team.id)).toEqual([
      audit('claimed', owner.id, row.generation),
      audit('rotated', admin.id, next.generation),
      audit('disconnected', owner.id, next.generation),
    ])
  })

  it('stages proof for a held name, retires it and frees the slot without reusing a stale id', async () => {
    const user = await createTestUser(db)
    const id = user.principal.organization.id
    const c = await browser(user.id, id, selfHosted)
    const first = await challenged(await c.claim('held.customer.org'))
    const competitor = await createTestUser(db)
    const other = await browser(competitor.id, competitor.principal.organization.id, selfHosted)
    const competing = await challenged(await other.claim('held.customer.org'))
    const claim = await stored(id)
    if (!claim) throw new Error('Missing claim')
    const verified = await db.transaction().execute((trx) =>
      advanceBookingDomain(
        trx,
        {
          ...claim,
          organizationId: id,
        },
        { type: 'verify' },
      ),
    )
    const lost = await other.rotate(competing.domain)
    expect(lost.status).toBe(409)
    expect(await lost.json()).toEqual({ error: 'booking_domain_conflict' })
    expect((await other.disconnect(competing.domain)).status).toBe(204)
    await assign(id, 'free')
    const second = await challenged(await c.rotate(verified))
    const staged = await stored(id)
    expect(staged?.generation).toBe(verified.generation)
    expect(staged?.staged_generation).toEqual(expect.any(String))
    expect((await c.disconnect(second.domain)).status).toBe(204)
    expect((await stored(id))?.state).toBe('retiring')
    expect((await other.claim('held.customer.org')).status).toBe(409)
    await challenged(await c.claim('other.customer.org'))
    expect((await c.disconnect(first.domain)).status).toBe(409)
    expect(await (await c.status()).json()).toMatchObject({
      allowed: true,
      domain: { name: 'other.customer.org' },
    })
  })

  it('does not treat an unknown policy as unassigned or persist a downgrade', async () => {
    const user = await createTestUser(db)
    const id = user.principal.organization.id
    await assign(id, 'pro')
    const c = await browser(user.id, id)
    const { domain } = await challenged(await c.claim())
    const initial = await stored(id)
    await assign(id, 'pro', { 'embed.origins': ['https://NOT-CANONICAL.example'] })
    for (const response of [await c.status(), await c.rotate(domain)]) {
      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ error: 'service_unavailable' })
    }
    expect(await stored(id)).toEqual(initial)
    expect(await journal(id)).toHaveLength(1)
    expect((await c.disconnect(domain)).status).toBe(204)
    expect(await stored(id)).toBeUndefined()
  })

  it('isolates a foreign space even when the same owner controls both and both have grants', async () => {
    const user = await createTestUser(db)
    const personal = user.principal.organization.id
    const team = await createTestTeam(db, [{ user, role: 'owner' }])
    await assign(personal, 'pro')
    await assign(team.id, 'team')
    const c = await browser(user.id, personal)
    const other = await browser(user.id, team.id)
    const { domain } = await challenged(await other.claim('foreign.customer.org'))
    const foreign = c.client(team.id)
    expect((await foreign.status()).status).toBe(403)
    expect((await foreign.claim()).status).toBe(403)
    expect((await foreign.rotate(domain)).status).toBe(403)
    expect((await foreign.disconnect(domain)).status).toBe(403)
    expect((await c.client(personal, { [expected]: team.id }).claim()).status).toBe(409)
    expect((await c.disconnect(domain)).status).toBe(409)
    expect(await stored(personal)).toBeUndefined()
    expect((await stored(team.id))?.revision).toBe(1)
  })

  it('requires verified managers, a same-origin browser write and fresh SSO on reads and writes', async () => {
    const user = await createTestUser(db)
    const member = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user, role: 'owner' },
      { user: member, role: 'member' },
    ])
    await assign(team.id, 'team')
    const c = await browser(user.id, team.id)
    const ordinary = await browser(member.id, team.id)
    expect((await ordinary.status()).status).toBe(403)
    expect((await ordinary.claim()).status).toBe(403)
    const foreignHost = c.client(team.id, { host: name })
    expect((await foreignHost.status()).status).toBe(421)
    expect((await foreignHost.claim()).status).toBe(421)
    expect((await c.client(team.id, {}, `https://${name}`).status()).status).toBe(421)
    expect((await c.client(team.id, { [expected]: null }).claim()).status).toBe(409)
    expect((await c.client(team.id, { origin: null, referer: publicUrl }).claim()).status).toBe(403)
    expect((await c.client(team.id, { origin: 'https://other.customer.org' }).claim()).status).toBe(
      403,
    )
    const { key } = await auth.api.createApiKey({
      body: { userId: user.id, metadata: { organizationId: team.id, scope: 'full' } },
    })
    const agent = c.client(team.id, { authorization: `Bearer ${key}` })
    expect((await agent.status()).status).toBe(403)
    expect((await agent.claim()).status).toBe(403)
    expect((await c.client(team.id, { authorization: 'Bearer oauth-token' }).claim()).status).toBe(
      403,
    )
    const { domain } = await challenged(await c.claim())
    await db
      .insertInto('sso_policies')
      .values({ organization_id: team.id, require_sso: true })
      .execute()
    for (const response of [await c.status(), await c.rotate(domain), await c.disconnect(domain)]) {
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ error: 'sso_required' })
    }
    expect((await stored(team.id))?.revision).toBe(1)
    const personal = user.principal.organization.id
    const own = await browser(user.id, personal, selfHosted)
    await db
      .updateTable('auth.user')
      .set({ emailVerified: false })
      .where('id', '=', user.id)
      .execute()
    expect((await own.claim()).status).toBe(403)
  })

  it('rejects ambiguous, reserved, operator-owned and registrable names before storage', async () => {
    const user = await createTestUser(db)
    const id = user.principal.organization.id
    const c = await browser(user.id, id, selfHosted)
    for (const invalid of [
      'customer.org',
      'book.example.org',
      'meet.customer.arpa',
      'meet.customer.in-addr.arpa',
      'tenant.co.uk',
      'tenant.github.io',
      'meet.hourmere.app',
      'book.operator.net',
      'book.customer.org.',
      'book.customer.org:443',
      'book.127.0.0.1',
      'meet.xn--caf-dma.org',
      'café.customer.org',
      'user@book.customer.org',
      'book%2ecustomer.org',
    ]) {
      expect((await c.claim(invalid)).status, invalid).toBe(400)
    }
    expect(await stored(id)).toBeUndefined()
  })

  it('returns 404 for every management operation by default, even with a stored claim', async () => {
    const user = await createTestUser(db)
    const id = user.principal.organization.id
    const c = await browser(user.id, id, disabled)
    const enabled = await browser(user.id, id, selfHosted)
    const { domain } = await challenged(await enabled.claim())
    for (const app of [disabled, selfHosted, cloud]) {
      const res = await app.request(`${publicUrl}/api/v1/instance`)
      expect(res.status).toBe(200)
      const instance = await res.json()
      expect(instance).toMatchObject({ customDomainsEnabled: app !== disabled })
      for (const privateField of [target, 'operator.net', id, name, 'domain.custom'])
        expect(JSON.stringify(instance)).not.toContain(privateField)
    }
    expect(await (await enabled.me()).json()).toMatchObject({
      organization: {
        entitlements: {
          plan: null,
          features: { 'domain.custom': true, 'branding.hideAttribution': false },
        },
      },
    })
    for (const response of [
      await c.status(),
      await c.claim(),
      await c.rotate(domain),
      await c.disconnect(domain),
    ]) {
      expect(response.status).toBe(404)
    }
    expect((await stored(id))?.revision).toBe(1)
  })
})
