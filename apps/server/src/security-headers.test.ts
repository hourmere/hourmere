import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CallerResult, Principal } from '@hourmere/auth'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type AppDeps, createApp } from './app.ts'
import { mcpEndpoint } from './mcp/endpoint.ts'
import { whoamiTool } from './mcp/whoami.ts'
import { APP_CSP, DEFAULT_HSTS_MAX_AGE, strictTransportSecurity } from './security-headers.ts'
import { createWorkerHealthApp } from './worker-health.ts'

const principal: Principal = {
  kind: 'api_key',
  apiKeyScope: 'full' as const,
  apiKeyId: '00000000-0000-7000-8000-000000000001',
  user: { id: '00000000-0000-7000-8000-000000000002', name: 'Ada', email: 'ada@example.com' },
  organization: {
    id: '00000000-0000-7000-8000-000000000003',
    name: 'Ada',
    slug: 'ada',
    personal: true,
  },
}

const resolveCaller = async (headers: Headers): Promise<CallerResult> =>
  headers.get('authorization') === 'Bearer hm_good'
    ? { ok: true, principal, setCookie: [] }
    : { ok: false, error: 'unauthorized', setCookie: [] }

/**
 * Stands in for Better Auth: JSON, redirects (one with immutable headers), and responses with
 * headers of their own, sensible or not.
 */
const authHandler = async (request: Request) => {
  const { pathname } = new URL(request.url)
  if (pathname === '/api/auth/redirect') {
    return new Response(null, { status: 302, headers: { location: '/sign-in?error=x' } })
  }
  if (pathname === '/api/auth/immutable') {
    return Response.redirect('http://localhost:3000/sign-in?error=x', 302)
  }
  if (pathname === '/api/auth/odd-headers') {
    return new Response('{}', {
      headers: {
        'content-type': 'application/json',
        'x-content-type-options': 'sniff-away',
        'strict-transport-security': 'max-age=1',
        'referrer-policy': '',
        'x-frame-options': ' ',
      },
    })
  }
  if (pathname === '/api/auth/own-headers') {
    return new Response('{}', {
      headers: {
        'content-type': 'application/json',
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'SAMEORIGIN',
      },
    })
  }
  return Response.json({ ok: true })
}

const deps = (overrides: Partial<AppDeps> = {}): AppDeps => ({
  checkDb: async () => {},
  authHandler,
  resolveCaller,
  publicUrl: 'http://localhost:3000',
  mcp: mcpEndpoint({ tools: [whoamiTool] }),
  ...overrides,
})

/** The headers this module adds, as a response has them (null when absent). */
function securityHeadersOf(res: Response) {
  const h = res.headers
  return {
    nosniff: h.get('x-content-type-options'),
    frame: h.get('x-frame-options'),
    referrer: h.get('referrer-policy'),
    csp: h.get('content-security-policy'),
    coop: h.get('cross-origin-opener-policy'),
    hsts: h.get('strict-transport-security'),
  }
}

const EVERY_RESPONSE = {
  nosniff: 'nosniff',
  frame: 'DENY',
  referrer: 'strict-origin-when-cross-origin',
  hsts: null,
}
const NOT_HTML = { ...EVERY_RESPONSE, csp: null, coop: null }
const APP_PAGE = { ...EVERY_RESPONSE, csp: APP_CSP, coop: 'same-origin' }

describe('security headers', () => {
  let dist: string
  let app: ReturnType<typeof createApp>

  beforeAll(async () => {
    dist = await mkdtemp(join(tmpdir(), 'hourmere-web-'))
    await mkdir(join(dist, 'assets'))
    await mkdir(join(dist, 'app'))
    await writeFile(join(dist, 'app', 'sw.js'), '// static worker')
    await writeFile(join(dist, 'app', 'manifest.webmanifest'), '{"name":"Hourmere"}')
    await writeFile(join(dist, 'index.html'), '<!doctype html><title>Hourmere</title>')
    await writeFile(join(dist, 'assets', 'app-abc123.js'), 'console.log(1)')
    await writeFile(join(dist, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    app = createApp(deps({ webDist: dist }))
  })

  afterAll(async () => {
    await rm(dist, { recursive: true, force: true })
  })

  it('permits only dedicated booking HTML in an explicitly approved exact parent', async () => {
    const enabled = createApp(deps({ webDist: dist, embedOrigins: ['https://site.example'] }))
    const query = '?parentOrigin=https%3A%2F%2Fsite.example&embedId=abcdefghijklmnop1234'
    for (const path of ['/embed/ada/intro', '/embed/team/Alpha/intro']) {
      const response = await enabled.request(path + query)
      expect(response.status).toBe(200)
      expect(response.headers.get('X-Frame-Options')).toBeNull()
      expect(response.headers.get('Content-Security-Policy')).toBe(
        APP_CSP.replace("frame-ancestors 'none'", 'frame-ancestors https://site.example'),
      )
      expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect((await app.request(path + query)).status).toBe(403)
    }
    for (const path of [
      '/embed/ada/intro',
      `/embed/app/settings${query}`,
      `/embed/oauth/consent${query}`,
      `/embed/ada/intro${query.replace('site.example', 'evil.example')}`,
      `/embed/ada/intro${query}&parentOrigin=https://site.example`,
    ]) {
      const response = await enabled.request(path)
      expect(response.status).toBe(403)
      expect(response.headers.get('X-Frame-Options')).toBe('DENY')
    }
    for (const path of [
      '/app/settings',
      '/sign-in',
      '/booking',
      '/ada/intro',
      '/oauth/authorize',
    ]) {
      const response = await enabled.request(path + query)
      expect(response.headers.get('X-Frame-Options')).toBe('DENY')
      expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    }
  })

  it('rejects normalized wildcard parents even if supplied directly in dependencies', async () => {
    for (const parentOrigin of [
      'https://%2a',
      'https://%2A.example.invalid',
      'https://＊.example.invalid',
    ]) {
      const enabled = createApp(
        deps({ webDist: dist, embedOrigins: [new URL(parentOrigin).origin] }),
      )
      const query = new URLSearchParams({ parentOrigin, embedId: 'abcdefghijklmnop1234' })
      const response = await enabled.request(`/embed/ada/intro?${query}`)
      expect(response.status).toBe(403)
      expect(response.headers.get('X-Frame-Options')).toBe('DENY')
      expect(response.headers.get('Content-Security-Policy')).toBeNull()
    }
  })

  it('allow the web app only its own files, plus inlined images', () => {
    // Checked against the built app in a browser; see APP_CSP. Changes here need that again.
    expect(APP_CSP.split('; ')).toEqual([
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "worker-src 'self'",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
    ])
  })

  it('give the web app shell its CSP and opener isolation, at the root and on deep links', async () => {
    for (const path of ['/', '/index.html', '/event-types', '/acme/intro-call?month=2026-11']) {
      const res = await app.request(path)
      expect(res.status, path).toBe(200)
      expect(res.headers.get('content-type'), path).toMatch(/^text\/html/)
      expect(securityHeadersOf(res), path).toEqual(APP_PAGE)
      // Still revalidated on every load.
      expect(res.headers.get('cache-control'), path).toBe('no-cache')
    }
  })

  it('serves PWA resources with their exact types and limited worker scope', async () => {
    const worker = await app.request('/app/sw.js')
    expect(worker.status).toBe(200)
    expect(worker.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(worker.headers.get('cache-control')).toBe('no-cache')
    expect(worker.headers.get('service-worker-allowed')).toBe('/app/')
    expect(securityHeadersOf(worker)).toEqual(NOT_HTML)
    const manifest = await app.request('/app/manifest.webmanifest')
    expect(manifest.status).toBe(200)
    expect(manifest.headers.get('content-type')).toBe('application/manifest+json; charset=utf-8')
    expect(manifest.headers.get('cache-control')).toBe('no-cache')
    expect(manifest.headers.get('service-worker-allowed')).toBeNull()
    const absent = createApp(deps({ webDist: join(dist, 'assets') }))
    for (const path of ['/app/sw.js', '/app/manifest.webmanifest']) {
      const response = await absent.request(path)
      expect(response.status).toBe(404)
      expect(await response.text()).toBe('Not found')
    }
  })

  it('send no Referer from the invitee manage page', async () => {
    for (const path of ['/booking', '/booking/', '/booking/anything', '/Booking', '/BOOKING/x']) {
      const res = await app.request(path)
      expect(securityHeadersOf(res), path).toEqual({ ...APP_PAGE, referrer: 'no-referrer' })
    }
    // Other pages that only start alike keep the default.
    for (const path of ['/bookings', '/booking-x']) {
      expect((await app.request(path)).headers.get('referrer-policy'), path).toBe(
        'strict-origin-when-cross-origin',
      )
    }
  })

  it('keeps the series manage page private', async () => {
    for (const path of [
      '/series/manage',
      '/SERIES/manage/',
      '/series/manage//',
      '/%73eries/%6danage',
    ]) {
      const response = await app.request(path)
      expect(securityHeadersOf(response)).toEqual({ ...APP_PAGE, referrer: 'no-referrer' })
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
    }
    expect((await app.request('/series/intro')).headers.get('Referrer-Policy')).toBe(
      'strict-origin-when-cross-origin',
    )
  })

  it('keeps the default referrer policy for join and sign-in navigation', async () => {
    const invitationId = '00000000-0000-4000-8000-000000000071'
    const next = `/app/join?invitationId=${invitationId}`
    for (const path of [next, `/sign-in?${new URLSearchParams({ next })}`]) {
      const response = await app.request(path)
      expect(response.status).toBe(200)
      expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
      expect(response.headers.get('content-security-policy')).toBe(APP_CSP)
    }
    for (const path of ['/app/joined', '/sign-in-other']) {
      expect((await app.request(path)).headers.get('referrer-policy')).toBe(
        'strict-origin-when-cross-origin',
      )
    }
  })

  it('keeps every poll entry private, uncacheable, unindexed and unembeddable', async () => {
    for (const path of [
      '/poll',
      '/poll/voter',
      '/poll/recover',
      '/poll/reminder-opt-out',
      '/POLL/reminder-opt-out/?source=email',
      '/POLL/',
      '/%70oll/voter',
      '/poll/%76oter/',
    ]) {
      const response = await app.request(path)
      expect(response.status).toBe(200)
      expect(securityHeadersOf(response)).toEqual({ ...APP_PAGE, referrer: 'no-referrer' })
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow')
      const missing = await createApp(deps()).request(path)
      expect(missing.headers.get('cache-control')).toBe('no-store')
      expect(missing.headers.get('referrer-policy')).toBe('no-referrer')
      expect(missing.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    }
    expect((await app.request('/polls')).headers.get('referrer-policy')).toBe(
      'strict-origin-when-cross-origin',
    )
  })

  it('keeps the handoff offer page and equivalent paths private', async () => {
    for (const path of ['/booking/handoff', '/BOOKING/handoff/', '/%62ooking/%68andoff']) {
      const response = await app.request(path)
      expect(response.status).toBe(200)
      expect(securityHeadersOf(response)).toEqual({ ...APP_PAGE, referrer: 'no-referrer' })
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    }
    expect((await app.request('/booking-handoffs/offer')).headers.get('referrer-policy')).toBe(
      'strict-origin-when-cross-origin',
    )
  })

  it('keeps public routing form HTML private only while the capability is enabled', async () => {
    const enabled = createApp(deps({ webDist: dist, routingFormsEnabled: true }))
    for (const path of [
      '/route/ada/intro',
      '/route/team/alpha/intro',
      '/%72oute/ada/intro/',
      '/route/acme%2Ffoo/intro',
      '/route/team/acme%2Ffoo/intro',
    ]) {
      const on = await enabled.request(path)
      expect(on.status).toBe(200)
      expect(on.headers.get('cache-control'), path).toBe('no-store')
      expect(securityHeadersOf(on)).toEqual({ ...APP_PAGE, referrer: 'no-referrer' })
      const off = await app.request(path)
      expect(off.headers.get('cache-control'), path).toBe('no-cache')
      expect(securityHeadersOf(off)).toEqual(APP_PAGE)
    }
    for (const path of [
      '/route',
      '/route/legacy',
      '/team/route/legacy',
      '/route%2Fteam/alpha/intro',
      '/%2572oute/ada/intro',
      '/route%2Fcontinue',
    ]) {
      const response = await enabled.request(path)
      expect(response.headers.get('cache-control'), path).toBe('no-cache')
      expect(securityHeadersOf(response)).toEqual(APP_PAGE)
    }
  })

  it('keeps continuation link documents private even while routing is disabled', async () => {
    const enabled = createApp(deps({ webDist: dist, routingFormsEnabled: true }))
    for (const server of [app, enabled]) {
      for (const path of ['/route/continue', '/%72oute/contin%75e/', '/ROUTE/CONTINUE']) {
        const response = await server.request(path)
        expect(response.status, path).toBe(200)
        expect(response.headers.get('cache-control'), path).toBe('no-store')
        expect(securityHeadersOf(response), path).toEqual({ ...APP_PAGE, referrer: 'no-referrer' })
      }
    }
  })

  it('leave hashed bundles and other files their own type and long-lived cache', async () => {
    const bundle = await app.request('/assets/app-abc123.js')
    expect(bundle.status).toBe(200)
    expect(securityHeadersOf(bundle)).toEqual(NOT_HTML)
    expect(bundle.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    const missing = await app.request('/assets/app-old999.js')
    expect(missing.status).toBe(404)
    expect(securityHeadersOf(missing)).toEqual(NOT_HTML)

    const icon = await app.request('/favicon.svg')
    expect(icon.headers.get('content-type')).toMatch(/^image\/svg\+xml/)
    expect(securityHeadersOf(icon)).toEqual(NOT_HTML)
  })

  it('keep the sign-in confirm page its own stricter CSP and no-referrer', async () => {
    const res = await app.request('/sign-in/confirm')
    expect(res.status).toBe(200)
    const headers = securityHeadersOf(res)
    expect(headers).toEqual({
      ...APP_PAGE,
      referrer: 'no-referrer',
      csp: expect.stringMatching(/^default-src 'none'; script-src 'sha256-/),
    })
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('cover the API, its errors and the health check', async () => {
    const cases: [string, RequestInit | undefined, number][] = [
      ['/api/health', undefined, 200],
      ['/api/v1/openapi.json', undefined, 200],
      ['/api/v1/me', undefined, 401],
      ['/api/v1/me', { headers: { authorization: 'Bearer hm_good' } }, 200],
      ['/api/nope', undefined, 404],
      // 413 from the body limit, answered by the error handler.
      [
        '/api/v1/me',
        { method: 'POST', headers: { 'content-length': '70000' }, body: 'x'.repeat(70_000) },
        413,
      ],
    ]
    for (const [path, init, status] of cases) {
      const res = await app.request(path, init)
      expect(res.status, path).toBe(status)
      expect(securityHeadersOf(res), `${path} ${status}`).toEqual(NOT_HTML)
    }
    // Next to the API's own Cache-Control.
    expect((await app.request('/api/v1/me')).headers.get('cache-control')).toBe('private, no-store')
  })

  it("cover Better Auth's responses without replacing headers it sets", async () => {
    const ok = await app.request('/api/auth/get-session')
    expect(securityHeadersOf(ok)).toEqual(NOT_HTML)
    const redirect = await app.request('/api/auth/redirect')
    expect(redirect.status).toBe(302)
    expect(securityHeadersOf(redirect)).toEqual(NOT_HTML)
    const own = await app.request('/api/auth/own-headers')
    expect(securityHeadersOf(own)).toEqual({
      ...NOT_HTML,
      referrer: 'no-referrer',
      frame: 'SAMEORIGIN',
    })
  })

  it('rebuild a response whose headers cannot be changed, instead of failing it', async () => {
    const res = await app.request('/api/auth/immutable')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('http://localhost:3000/sign-in?error=x')
    expect(securityHeadersOf(res)).toEqual(NOT_HTML)
  })

  it('always send nosniff and HSTS, and fill in empty values', async () => {
    expect(securityHeadersOf(await app.request('/api/auth/odd-headers'))).toEqual({
      ...NOT_HTML,
      hsts: 'max-age=1',
    })
    const https = createApp(deps({ publicUrl: 'https://cal.example.com' }))
    expect(securityHeadersOf(await https.request('/api/auth/odd-headers'))).toEqual({
      ...NOT_HTML,
      hsts: `max-age=${DEFAULT_HSTS_MAX_AGE}`,
    })
  })

  it('keeps refused and answered MCP requests private', async () => {
    const initialize = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      },
    }
    const post = (headers: Record<string, string>) =>
      app.request('/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify(initialize),
      })
    const refused = await post({})
    expect(refused.status).toBe(401)
    expect(securityHeadersOf(refused)).toEqual({ ...NOT_HTML, referrer: 'no-referrer' })
    expect(refused.headers.get('cache-control')).toBe('no-store')
    const answered = await post({ authorization: 'Bearer hm_good' })
    expect(answered.status).toBe(200)
    expect(securityHeadersOf(answered)).toEqual({ ...NOT_HTML, referrer: 'no-referrer' })
    expect(answered.headers.get('cache-control')).toBe('no-store')
    await answered.body?.cancel()
  })

  it('cover requests that match no route', async () => {
    const res = await app.request('/anything', { method: 'PUT' })
    expect(res.status).toBe(404)
    expect(securityHeadersOf(res)).toEqual(NOT_HTML)
  })

  it('cover the worker role, which only answers health checks', async () => {
    const worker = createWorkerHealthApp({ checkDb: async () => {}, checkJobs: async () => {} })
    for (const path of ['/api/health', '/']) {
      expect(securityHeadersOf(await worker.request(path)), path).toEqual(NOT_HTML)
    }
  })

  describe('Strict-Transport-Security', () => {
    it('is sent on every response when PUBLIC_URL is https on a real host name', async () => {
      const https = createApp(deps({ publicUrl: 'https://cal.example.com', webDist: dist }))
      for (const path of ['/', '/api/health', '/api/auth/get-session', '/sign-in/confirm']) {
        expect((await https.request(path)).headers.get('strict-transport-security'), path).toBe(
          `max-age=${DEFAULT_HSTS_MAX_AGE}`,
        )
      }
      expect(DEFAULT_HSTS_MAX_AGE).toBe(31_536_000)
      const custom = createApp(deps({ publicUrl: 'https://cal.example.com', hstsMaxAge: 0 }))
      expect((await custom.request('/api/health')).headers.get('strict-transport-security')).toBe(
        'max-age=0',
      )
    })

    it('is not sent over http, on localhost or on IP addresses', async () => {
      for (const publicUrl of [
        'http://cal.example.com',
        'https://localhost:3000',
        'https://hourmere.localhost',
        'https://127.0.0.1',
        'https://[::1]:8443',
      ]) {
        expect(strictTransportSecurity(publicUrl, 3600), publicUrl).toBeUndefined()
        const res = await createApp(deps({ publicUrl })).request('/api/health')
        expect(res.headers.get('strict-transport-security'), publicUrl).toBeNull()
      }
      expect(strictTransportSecurity('https://cal.example.com', 3600)).toBe('max-age=3600')
    })
  })
})
