import { randomBytes, randomUUID } from 'node:crypto'
import { createDb } from '@hourmere/db'
import {
  acquireBookingDomainIssuance,
  advanceBookingDomain,
  createBookingDomain,
} from '@hourmere/db/booking-domains'
import { enableCloudEntitlements } from '@hourmere/db/entitlements'
import { createTestDatabase } from '@hourmere/db/testing'
import { createFixtures } from '@hourmere/scheduling/testing'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { customDomainPolicy } from './custom-domain-policy.ts'
import { publicRoutes } from './routes/public.ts'

export const publicUrl = 'https://hourmere.app'
export const secret = randomBytes(32).toString('base64')
const edge = '192.0.2.7'

type Claim = Awaited<ReturnType<typeof createBookingDomain>>
export function version(claim: Claim) {
  if (!claim.organization_id) throw new Error('Missing fixture owner')
  return {
    organizationId: claim.organization_id,
    id: claim.id,
    revision: claim.revision,
    generation: claim.generation,
  }
}

export async function createDomainTest(
  mode: 'cloud' | 'self-hosted' = 'self-hosted',
  now = () => Temporal.Instant.from('2027-03-01T00:00:00Z'),
) {
  const fixture = await createTestDatabase(process.env.DATABASE_URL as string)
  const db = createDb(fixture.pool)
  if (mode === 'cloud') enableCloudEntitlements(db)
  const f = createFixtures(db)
  const config = loadConfig({
    DATABASE_URL: fixture.url,
    PUBLIC_URL: publicUrl,
    BETTER_AUTH_SECRET: secret,
    CUSTOM_DOMAINS_ENABLED: 'true',
    CUSTOM_DOMAINS_TARGET: 'domains.hourmere.app',
    ...(mode === 'cloud' && {
      HOURMERE_DEPLOYMENT: mode,
      CLOUD_DEFAULT_PLAN: 'free',
      SIGNUP: 'open',
      FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
    }),
  })
  // Change real database state between successful HTTP admission and the service call.
  let action: (() => Promise<unknown>) | undefined
  function afterAdmissionOnce(fn: () => Promise<unknown>) {
    action = fn
  }
  const app = createApp({
    publicUrl,
    authHandler: async () => new Response(null, { status: 404 }),
    checkDb: async () => {},
    resolveCaller: async () => ({ ok: false, error: 'unauthorized', setCookie: [] }),
    domainRouting: { db, policy: customDomainPolicy(config, false), secret },
    trustedProxies: [edge],
    routes: [
      ({ app }) => {
        app.use('/api/v1/public/*', async (_c, next) => {
          const run = action
          action = undefined
          await run?.()
          await next()
        })
      },
      publicRoutes({
        db,
        now,
        publicUrl,
        smtpConfigured: true,
        waitlistSecret: secret,
        recurringBookingsEnabled: true,
        seriesAdmissionSecret: secret,
      }),
    ],
  })

  async function bind(
    organizationId: string,
    name: string,
    proof: { generation: string; challengeDigest: string } = {
      generation: randomUUID(),
      challengeDigest: randomBytes(32).toString('hex'),
    },
  ) {
    const pending = await db.transaction().execute((trx) =>
      createBookingDomain(trx, {
        organizationId,
        name,
        generation: proof.generation,
        challengeDigest: proof.challengeDigest,
      }),
    )
    const verified = await db
      .transaction()
      .execute((trx) =>
        advanceBookingDomain(trx, version(pending), { type: 'verify', delaySeconds: 21600 }),
      )
    const lease = await db.transaction().execute((trx) =>
      acquireBookingDomainIssuance(trx, version(verified), {
        secret,
        account: 'test',
        registrableDomain: name.split('.').slice(1).join('.'),
      }),
    )
    if (!lease) throw new Error('Missing fixture lease')
    return db.transaction().execute((trx) =>
      advanceBookingDomain(trx, version(verified), {
        type: 'activate',
        token: lease.token,
        notAfter: new Date(Date.now() + 86400000),
      }),
    )
  }

  async function context(host: string, path: string) {
    const response = await app.request(
      `http://${host}${path}`,
      { headers: { host, 'x-forwarded-proto': 'https' } },
      { incoming: { socket: { remoteAddress: edge }, url: path, rawHeaders: ['Host', host] } },
    )
    const src = /<iframe [^>]*src="([^"]+)"/.exec(await response.text())?.[1]
    const token = src && new URL(src).searchParams.get('context')
    if (!token) throw new Error(`No booking frame (HTTP ${response.status})`)
    return token
  }

  async function request(
    path: string,
    token?: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) {
    return app.request(publicUrl + path, {
      ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
      headers: {
        ...(token !== undefined && { 'X-Hourmere-Booking-Context': token }),
        ...(body !== undefined && { origin: publicUrl, 'content-type': 'application/json' }),
        ...headers,
      },
    })
  }

  return { fixture, db, f, app, config, bind, context, request, afterAdmissionOnce }
}
