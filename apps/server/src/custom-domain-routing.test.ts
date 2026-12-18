import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createDb, type Db } from '@hourmere/db'
import {
  acquireBookingDomainIssuance,
  advanceBookingDomain,
  createBookingDomain,
  rotateBookingDomain,
} from '@hourmere/db/booking-domains'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createFixtures, type Fixtures } from '@hourmere/scheduling/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { customDomainPolicy } from './custom-domain-policy.ts'
import { publicRoutes } from './routes/public.ts'
import { APP_CSP } from './security-headers.ts'

const publicUrl = 'https://hourmere.app'
const edge = '192.0.2.7'
const personal = 'meet.customer.org'
const team = 'meet.studio.org'
const secret = randomBytes(32).toString('base64')
const challenge = () => ({
  generation: randomUUID(),
  challengeDigest: randomBytes(32).toString('hex'),
})
const authHandler = vi.fn(async () => new Response('main auth'))
const path = '/ada/demo'
const teamPath = '/team/Acme/demo'
const contextHeader = 'X-Hourmere-Booking-Context'

type Claim = Awaited<ReturnType<typeof createBookingDomain>>
function version(c: Claim) {
  if (!c.organization_id) throw new Error('Missing fixture owner')
  return {
    organizationId: c.organization_id,
    id: c.id,
    revision: c.revision,
    generation: c.generation,
  }
}

function frame(html: string) {
  const src = /<iframe [^>]*src="([^"]+)"/.exec(html)?.[1]
  if (!src) throw new Error('Missing dedicated booking frame')
  const url = new URL(src)
  expect(url.origin).toBe(publicUrl)
  return url
}

function isolated(response: Response) {
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.has('set-cookie')).toBe(false)
}

async function neutral(response: Response, status = 404) {
  expect(response.status).toBe(status)
  isolated(response)
  expect(response.headers.get('x-frame-options')).toBe('DENY')
  expect(response.headers.has('location')).toBe(false)
  expect(await response.text()).toBe('')
}

describe.skipIf(!process.env.DATABASE_URL)('custom booking authorities', () => {
  let fixture: TestDatabase
  let db: Db
  let f: Fixtures
  let app: ReturnType<typeof createApp>
  let ada: Awaited<ReturnType<Fixtures['host']>>
  let demo: string

  function server(mode: 'cloud' | 'self-hosted' | 'off' = 'self-hosted') {
    const config = loadConfig({
      DATABASE_URL: fixture.url,
      PUBLIC_URL: publicUrl,
      BETTER_AUTH_SECRET: secret,
      CUSTOM_DOMAINS_ENABLED: String(mode !== 'off'),
      CUSTOM_DOMAINS_TARGET: 'domains.hourmere.app',
      ...(mode === 'cloud' && {
        HOURMERE_DEPLOYMENT: mode,
        CLOUD_DEFAULT_PLAN: 'free',
        SIGNUP: 'open',
        FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
      }),
    })
    return createApp({
      publicUrl,
      authHandler,
      checkDb: async () => {},
      resolveCaller: async () => ({ ok: false, error: 'unauthorized', setCookie: [] }),
      domainRouting: { db, policy: customDomainPolicy(config, false), secret },
      trustedProxies: [edge],
      webDist: fileURLToPath(new URL('../../web/', import.meta.url)),
      routes: [publicRoutes({ db })],
      eventOgImageDb: db,
    })
  }
  function custom(host: string, target: string, method = 'GET', serverApp = app, peer = edge) {
    return serverApp.request(
      `http://${host}${target}`,
      {
        method,
        headers: {
          host,
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'hourmere.app',
          forwarded: 'host=hourmere.app;proto=https',
          'x-forwarded-for': edge,
          authorization: 'Bearer dummy',
          cookie: 'private=ignored',
        },
      },
      { incoming: { socket: { remoteAddress: peer }, url: target, rawHeaders: ['Host', host] } },
    )
  }
  const create = (organizationId: string, name: string) =>
    db
      .transaction()
      .execute((trx) => createBookingDomain(trx, { organizationId, name, ...challenge() }))
  const advance = (c: Claim, action: Parameters<typeof advanceBookingDomain>[2]) =>
    db.transaction().execute((trx) => advanceBookingDomain(trx, version(c), action))
  async function activate(c: Claim) {
    const lease = await db.transaction().execute((trx) =>
      acquireBookingDomainIssuance(trx, version(c), {
        secret,
        account: 'test',
        registrableDomain: c.name.split('.').slice(1).join('.'),
      }),
    )
    if (!lease) throw new Error('Missing fixture lease')
    return advance(c, {
      type: 'activate',
      token: lease.token,
      notAfter: new Date(Date.now() + 86400000),
    })
  }
  const bind = async (id: string, name: string) =>
    activate(await advance(await create(id, name), { type: 'verify' }))
  beforeAll(async () => {
    fixture = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(fixture.pool)
    f = createFixtures(db)
    app = server()
    ada = await f.host({ handle: 'ada' })
    const acme = await f.organization('Acme')
    await f.member(ada.userId, acme, 'owner')
    demo = await f.eventType(ada.organizationId, ada.userId, { slug: 'demo' })
    await f.eventType(acme, null, { slug: 'demo', hosts: [{ userId: ada.userId }] })
    await f.eventType(ada.organizationId, ada.userId, { slug: 'disabled', isActive: false })
    await bind(ada.organizationId, personal)
    await bind(acme, team)
  })
  afterAll(async () => {
    await fixture?.drop()
  })

  it.each([
    [personal, path, '/event/ada/demo'],
    [team, teamPath, teamPath],
  ])(
    'serves only an isolated owner page and a separately admitted main form for %s',
    async (name, booking, image) => {
      const response = await custom(
        name,
        `${booking}?language=zh-CN&start=2028-05-10T10:00:00Z&durationMinutes=30&token=untrusted`,
      )
      expect(response.status).toBe(200)
      isolated(response)
      expect(response.headers.has('strict-transport-security')).toBe(false)
      expect(response.headers.get('x-frame-options')).toBe('DENY')
      const html = await response.text()
      const css = /<style>([^<]+)<\/style>/.exec(html)?.[1]
      expect(css).toBeTruthy()
      const hash = createHash('sha256')
        .update(css ?? '')
        .digest('base64')
      expect(response.headers.get('content-security-policy')).toBe(
        `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; frame-src ${publicUrl}; style-src 'sha256-${hash}'`,
      )
      expect(html).toContain(`rel="canonical" href="${publicUrl}${booking}"`)
      expect(html).toContain(`property="og:url" content="${publicUrl}${booking}"`)
      expect(html).toContain(`property="og:image" content="${publicUrl}/api/og${image}"`)
      expect(html).toContain('在 Hourmere 打开')
      expect(html).toContain('title="预约表单"')
      for (const value of [
        '<script',
        'untrusted',
        name,
        ada.organizationId,
        demo,
        'parentOrigin',
        'postMessage',
      ])
        expect(html).not.toContain(value)
      const url = frame(html)
      expect(url.pathname).toBe(`/booking/frame${booking}`)
      const form = await app.request(url.href)
      expect(form.status).toBe(200)
      isolated(form)
      expect(form.headers.has('x-frame-options')).toBe(false)
      expect(form.headers.get('content-security-policy')).toBe(
        APP_CSP.replace("frame-ancestors 'none'", `frame-ancestors https://${name}`),
      )
      const body = await form.text()
      expect(body).toContain('/src/booking-frame.tsx')
      expect(body).not.toContain('main.tsx')
      expect(body.includes(`data-context="${url.searchParams.get('context')}"`)).toBe(true)
      expect(decodeURIComponent(body)).toContain(
        `${booking}?language=zh-CN&start=2028-05-10T10%3A00%3A00.000Z&durationMinutes=30`,
      )
      expect(body).not.toContain('untrusted')
      const head = await custom(name, booking, 'HEAD')
      expect(head.status).toBe(200)
      expect(await head.text()).toBe('')
      isolated(head)
      expect((await app.request(url.href, { method: 'HEAD' })).status).toBe(200)
    },
  )

  it('keeps the named frame and main fallback in keyboard order even when the frame never loads', async () => {
    // Keep DOM globals out of the server TypeScript project.
    const domModule = 'jsdom'
    const userModule = '@testing-library/user-event'
    const { JSDOM } = await import(domModule)
    const { default: userEvent } = await import(userModule)
    const html = await (await custom(team, `${teamPath}?language=en&returnTo=ignored`)).text()
    const { window } = new JSDOM(html)
    try {
      const { document } = window
      const user = userEvent.setup({ document })
      const form = document.querySelector('iframe')
      const fallback = document.querySelector('a')
      expect(form.title).toBe('Booking form')
      expect(form.hasAttribute('credentialless')).toBe(true)
      expect(form.getAttribute('referrerpolicy')).toBe('no-referrer')
      expect(fallback.textContent).toBe('Open on Hourmere')
      expect(fallback.href).toBe(`${publicUrl}${teamPath}?language=en`)
      expect(fallback.rel).toBe('noopener noreferrer')
      // jsdom cannot tab out of a child document. Traverse the shell in reverse.
      await user.tab({ shift: true })
      expect(document.activeElement === fallback).toBe(true)
      await user.tab({ shift: true })
      expect(document.activeElement === form).toBe(true)
    } finally {
      window.close()
    }
  })

  it('allows hidden direct links without discovery metadata', async () => {
    const id = await f.eventType(ada.organizationId, ada.userId, {
      slug: 'hidden',
      title: 'Unlisted title',
    })
    await db.updateTable('event_types').set({ is_hidden: true }).where('id', '=', id).execute()
    const page = await custom(personal, '/ada/hidden')
    expect(page.headers.get('x-robots-tag')).toContain('noindex')
    const body = await page.text()
    expect(body).not.toMatch(/canonical|og:|twitter:|Unlisted title/)
    expect(body).toContain('Open on Hourmere')
    expect((await app.request(frame(body).href)).status).toBe(200)
  })

  it('isolates colliding personal and team slugs, including a team member’s own page', async () => {
    const other = await f.host({ handle: 'grace' })
    await f.eventType(other.organizationId, other.userId, { slug: 'demo' })
    const otherTeam = await f.organization('Acme-East')
    await f.member(ada.userId, otherTeam)
    await f.eventType(otherTeam, null, { slug: 'demo', hosts: [{ userId: ada.userId }] })
    for (const [host, target] of [
      [team, path],
      [personal, teamPath],
      [personal, '/grace/demo'],
      [team, '/team/Acme-East/demo'],
      [team, '/team/acme/demo'],
      [personal, '/ada/disabled'],
      [personal, '/ada/missing'],
    ] as const)
      await neutral(await custom(host, target))
  })

  it('blocks main-only and noncanonical paths before auth, API, files and SPA dispatch', async () => {
    authHandler.mockClear()
    const legacy = await f.host({ handle: 'series' })
    await f.eventType(legacy.organizationId, legacy.userId, { slug: 'manage' })
    await bind(legacy.organizationId, 'meet.legacy.org')
    await neutral(await custom('meet.legacy.org', '/series/manage'))
    const provisioning = await f.host({ handle: 'scim' })
    await f.eventType(provisioning.organizationId, provisioning.userId, { slug: 'v2' })
    await bind(provisioning.organizationId, 'meet.provisioning.org')
    await neutral(await custom('meet.provisioning.org', '/scim/v2'))
    for (const target of [
      '/',
      '/ada',
      '/team/Acme',
      '/app',
      '/sign-in',
      '/sign-in/confirm',
      '/api/v1/public/ada/demo',
      '/api/health',
      '/api/auth/session',
      '/api/og/event/ada/demo',
      '/oauth/authorize',
      '/mcp',
      '/.well-known/openid-configuration',
      '/app/sw.js',
      '/embed/ada/demo',
      '/book/private',
      '/booking',
      '/booking/handoff',
      '/booking/payment',
      '/booking/frame/ada/demo',
      '/poll/voter',
      '/route/continue',
      '/ada/demo/waitlist/private',
      '/internal/tls/ask',
      '/index.html',
      '/assets/app.js',
      '/ada/demo/',
      '/Ada/demo',
      '/ada/DEMO',
      '/ada/%64emo',
      '/ada%2fdemo',
      '/x/%2e%2e/ada/demo',
      '/ada/demo/extra',
    ])
      await neutral(await custom(personal, target))
    for (const method of ['POST', 'OPTIONS', 'PUT', 'DELETE', 'PATCH'])
      await neutral(await custom(personal, path, method))
    expect(authHandler).not.toHaveBeenCalled()
    expect(await (await app.request(`${publicUrl}/api/auth/session`)).text()).toBe('main auth')
    const main = await app.request(publicUrl + path, { headers: { 'x-forwarded-host': personal } })
    expect(await main.text()).toContain('/src/main.tsx')
    expect(main.headers.get('x-frame-options')).toBe('DENY')
    expect(
      (
        await app.request(
          `${publicUrl}/embed/ada/demo?parentOrigin=https://${personal}&embedId=abcdefghijklmnop`,
        )
      ).status,
    ).toBe(403)
  })

  it('redirects payable events to main with only validated hints and no fragment inheritance', async () => {
    const id = await f.eventType(ada.organizationId, ada.userId, { slug: 'paid' })
    await db
      .updateTable('event_types')
      .set({ payment: { currency: 'usd', prices: [{ durationMinutes: 30, amountMinor: 5000 }] } })
      .where('id', '=', id)
      .execute()
    const paid = '/ada/paid'
    for (const method of ['GET', 'HEAD']) {
      const response = await custom(
        personal,
        `${paid}?next=https://evil.invalid&language=en&start=2028-05-10T10:00:00Z&durationMinutes=30`,
        method,
      )
      expect(response.status).toBe(302)
      isolated(response)
      expect(response.headers.get('location')).toBe(
        `${publicUrl}${paid}?language=en&start=2028-05-10T10%3A00%3A00.000Z&durationMinutes=30#`,
      )
    }
    for (const query of [
      'language=en&language=de',
      'language=bogus&start=2028-05-10T10:00:00Z',
      'start=2028-02-31T10:00:00Z&durationMinutes=30',
      'durationMinutes=30&durationMinutes=60&start=2028-05-10T10:00:00Z',
    ]) {
      expect((await custom(personal, `${paid}?${query}`)).headers.get('location')).toBe(
        `${publicUrl}${paid}#`,
      )
    }
    await neutral(await custom(team, paid))
    await neutral(await custom(personal, paid, 'POST'))
  })

  it('denies spoofed peers, conflicting authorities, unknown names and the kill switch', async () => {
    await neutral(await custom(personal, path, 'GET', app, '192.0.2.99'), 421)
    await neutral(await app.request(publicUrl + path, { headers: { host: personal } }), 421)
    await neutral(await custom('unknown.customer.org', path), 421)
    await neutral(await custom(personal, path, 'GET', server('off')), 421)
    expect((await custom('Meet.Customer.org:443', path)).status).toBe(200)
  })

  it('requires active TLS, rechecks the generation and denies suspended or retired names', async () => {
    const host = await f.host({ handle: 'amy' })
    const name = 'meet.lifecycle.org'
    const target = '/amy/demo'
    await f.eventType(host.organizationId, host.userId, { slug: 'demo' })
    const pending = await create(host.organizationId, name)
    await neutral(await custom(name, target), 421)
    const verified = await advance(pending, { type: 'verify' })
    await neutral(await custom(name, target), 421)
    const active = await activate(verified)
    const old = frame(await (await custom(name, target)).text())
    const staged = await db
      .transaction()
      .execute((trx) => rotateBookingDomain(trx, version(active), challenge()))
    const promoted = await advance(staged, { type: 'promote' })
    await neutral(await app.request(old.href))
    const current = frame(await (await custom(name, target)).text())
    const suspended = await advance(promoted, { type: 'suspend' })
    await neutral(await custom(name, target), 421)
    await neutral(await app.request(current.href))
    await advance(suspended, { type: 'retire' })
    await neutral(await custom(name, target), 421)
  })

  it.each(['proof', 'certificate'])(
    'refuses expired %s evidence even when workers leave the claim active',
    async (kind) => {
      const { organizationId, userId, handle } = await f.host({ handle: kind })
      const name = `meet.${kind}.org`
      const target = `/${handle}/demo`
      await f.eventType(organizationId, userId, { slug: 'demo' })
      const claim = await bind(organizationId, name)
      const src = frame(await (await custom(name, target)).text())
      await fixture.pool.query(
        kind === 'proof'
          ? "UPDATE booking_domains SET revision=revision+1, proof_expires_at=now()-interval '1 minute' WHERE id=$1"
          : "UPDATE booking_domains SET revision=revision+1, tls_checked_at=now()-interval '2 days', tls_not_after=now()-interval '1 day' WHERE id=$1",
        [claim.id],
      )
      await neutral(await custom(name, target), 421)
      await neutral(await app.request(src.href))
    },
  )

  it('pins the exact event and URL and expires public contexts without granting a session', async () => {
    const slug = 'replace'
    const id = await f.eventType(ada.organizationId, ada.userId, { slug })
    const src = frame(await (await custom(personal, '/ada/replace')).text())
    for (const url of [
      `${src.href}x`,
      `${src.href}&language=de`,
      `${src.href}&context=other`,
      src.href.replace('/ada/replace', '/ada/demo'),
      src.href.replace('/ada/replace', '/team/Acme/demo'),
      publicUrl + src.pathname,
    ])
      await neutral(await app.request(url))
    await neutral(await app.request(src.href, { method: 'POST' }))
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 16 * 60_000)
    try {
      await neutral(await app.request(src.href))
    } finally {
      clock.mockRestore()
    }
    await db.updateTable('event_types').set({ slug: 'renamed' }).where('id', '=', id).execute()
    await f.eventType(ada.organizationId, ada.userId, { slug })
    await neutral(await app.request(src.href))
    expect(
      (await app.request(frame(await (await custom(personal, '/ada/replace')).text()).href)).status,
    ).toBe(200)
  })

  it('scopes context-bearing requests to the pinned public event and checks write origin and JSON', async () => {
    const src = frame(await (await custom(personal, path)).text())
    const headers = {
      [contextHeader]: src.searchParams.get('context') ?? '',
      cookie: 'ignore=yes',
      authorization: 'Bearer scim_dummy',
    }
    const base = `${publicUrl}/api/v1/public/ada/demo`
    const valid = await app.request(base, { headers })
    expect(valid.status).toBe(200)
    expect(valid.headers.get('cache-control')).toBe('no-store')
    expect(await valid.json()).toMatchObject({ slug: 'demo' })
    for (const url of [
      `${publicUrl}/api/v1/me`,
      `${publicUrl}/api/v1/public/teams/Acme/demo`,
      `${publicUrl}/api/v1/public/branding/${randomUUID()}/logo/${'f'.repeat(64)}`,
    ])
      await neutral(await app.request(url, { headers }))
    for (const extra of [
      { origin: 'https://evil.invalid', 'content-type': 'application/json' },
      { origin: publicUrl, 'content-type': 'text/plain' },
    ])
      await neutral(
        await app.request(`${base}/bookings`, {
          headers: { ...headers, ...extra },
          method: 'POST',
          body: '{}',
        }),
      )
    const stale = await app.request(base, { headers: { [contextHeader]: 'invalid' } })
    await neutral(stale)
    expect(stale.headers.has('x-hourmere-frame-invalid')).toBe(true)
  })

  it('checks current Cloud grants and fails closed if policy cannot be read', async () => {
    const cloud = server('cloud')
    const visit = () => custom(personal, path, 'GET', cloud)
    await neutral(await visit(), 421)
    await fixture.pool.query(
      "INSERT INTO organization_entitlements (organization_id,plan,overrides) VALUES ($1,'pro','{}')",
      [ada.organizationId],
    )
    const src = frame(await (await visit()).text())
    const set = async (overrides: Record<string, unknown>) =>
      fixture.pool.query(
        'UPDATE organization_entitlements SET overrides=$1,revision=revision+1 WHERE organization_id=$2',
        [overrides, ada.organizationId],
      )
    await set({ 'domain.custom': false })
    await neutral(await visit(), 421)
    await neutral(await cloud.request(src.href))
    await set({ 'embed.origins': ['https://NOT-CANONICAL.example'] })
    await neutral(await visit(), 503)
    await neutral(await cloud.request(src.href), 503)
  })
})
