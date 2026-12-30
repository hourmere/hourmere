import '@hono/zod-openapi'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { get } from 'node:http'
import { createServer } from 'node:net'
import { createDb, type Db } from '@hourmere/db'
import {
  advanceBookingDomain,
  createBookingDomain,
  rotateBookingDomain,
} from '@hourmere/db/booking-domains'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bookingTlsSettings,
  createTlsAdmission,
  type TlsSettings,
  tlsRegistrableDomain,
} from './booking-domain-tls-policy.ts'
import { checkTlsExpiry, createTlsQueue } from './booking-domain-tls-queue.ts'
import { loadConfig } from './config.ts'
import { startServer } from './server.ts'

const env = {
  PUBLIC_URL: 'https://app.hourmere.com',
  BETTER_AUTH_SECRET: randomBytes(32).toString('base64'),
  HOURMERE_ROLE: 'web',
  PORT: '0',
  CUSTOM_DOMAINS_ENABLED: 'true',
  CUSTOM_DOMAINS_TARGET: 'domains.hourmere.com',
  // The web role validates the worker configuration but performs no DNS.
  CUSTOM_DOMAINS_RESOLVERS: '10.0.0.1,10.0.0.2',
  CUSTOM_DOMAINS_INGRESS_IPS: '8.8.8.8',
  CUSTOM_DOMAINS_ASK_ADDRESS: '127.0.0.1',
  CUSTOM_DOMAINS_PROXY_IP: '127.0.0.1',
  TRUSTED_PROXIES: '127.0.0.1',
  CUSTOM_DOMAINS_RESERVED_ZONES: 'operator.net,tenant.github.io',
}

function settings(url: string, cloud = true) {
  const config = loadConfig({
    ...env,
    DATABASE_URL: url,
    ...(cloud && {
      HOURMERE_DEPLOYMENT: 'cloud',
      CLOUD_DEFAULT_PLAN: 'free',
      SIGNUP: 'open',
      FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
    }),
  })
  const tls = bookingTlsSettings(config, env)
  if (!tls) throw new Error('Expected TLS enabled')
  return tls
}

it('never starts by default, on a standalone worker, or with an unsafe ingress', () => {
  const { config } = settings('postgres://localhost/unused')
  expect(
    bookingTlsSettings(
      loadConfig({ DATABASE_URL: config.DATABASE_URL, BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET }),
      {},
    ),
  ).toBeNull()
  expect(bookingTlsSettings({ ...config, CUSTOM_DOMAINS_ENABLED: false }, env)).toBeNull()
  expect(bookingTlsSettings({ ...config, HOURMERE_ROLE: 'worker' }, env)).toBeNull()
  for (const invalid of [
    { CUSTOM_DOMAINS_ASK_ADDRESS: '0.0.0.0' },
    { CUSTOM_DOMAINS_PROXY_IP: '10.0.0.0/8' },
    { CUSTOM_DOMAINS_PROXY_IP: 'edge' },
    { CUSTOM_DOMAINS_ASK_ADDRESS: '' },
    { CUSTOM_DOMAINS_PROXY_IP: '' },
    { CUSTOM_DOMAINS_ASK_PORT: '0' },
  ])
    expect(() => bookingTlsSettings(config, { ...env, ...invalid })).toThrow('Invalid custom')
  expect(tlsRegistrableDomain('meet.tenant.github.io')).toBe('tenant.github.io')
  expect(tlsRegistrableDomain('meet.tenant.co.uk')).toBe('tenant.co.uk')
  expect(tlsRegistrableDomain('meet.café.org')).toBeNull()
})

it('rejects inconsistent DNS and ingress settings before opening the database', async () => {
  const config = { ...env, DATABASE_URL: 'postgres://127.0.0.1:1/unused' }
  for (const role of ['web', 'worker', 'all']) {
    await expect(
      startServer({ ...config, HOURMERE_ROLE: role, CUSTOM_DOMAINS_INGRESS_IPS: '' }),
    ).rejects.toThrow('Invalid booking domain DNS configuration')
    await expect(
      startServer({ ...config, HOURMERE_ROLE: role, CUSTOM_DOMAINS_RESOLVERS: '' }),
    ).rejects.toThrow('Expected two CUSTOM_DOMAINS_RESOLVERS')
  }
  for (const role of ['web', 'all']) {
    await expect(
      startServer({ ...config, HOURMERE_ROLE: role, CUSTOM_DOMAINS_ASK_ADDRESS: '' }),
    ).rejects.toThrow('Invalid custom domain TLS settings')
    await expect(
      startServer({ ...config, HOURMERE_ROLE: role, TRUSTED_PROXIES: '10.0.0.1' }),
    ).rejects.toThrow('TRUSTED_PROXIES')
  }
})

const serverUrl = process.env.DATABASE_URL
const challenge = () => ({
  generation: randomUUID(),
  challengeDigest: randomBytes(32).toString('hex'),
})
describe.skipIf(!serverUrl)('booking domain TLS admission', () => {
  let fixture: TestDatabase
  let db: Db
  let tls: TlsSettings
  let admission: ReturnType<typeof createTlsAdmission>
  let expiry: Date
  beforeAll(async () => {
    fixture = await createTestDatabase(serverUrl as string)
    db = createDb(fixture.pool)
    tls = settings(fixture.url)
    expiry = (
      await db
        .selectNoFrom(sql<Date>`statement_timestamp() + interval '90 days'`.as('end'))
        .executeTakeFirstOrThrow()
    ).end
  })
  beforeEach(async () => {
    await db.deleteFrom('auth.organization').execute()
    await db.deleteFrom('booking_domain_quotas').execute()
    admission = createTlsAdmission(db, tls)
  })
  afterAll(async () => {
    await fixture?.drop()
  })

  async function claim(name = `meet-${randomUUID()}.customer.org`, plan: string | null = 'pro') {
    const organizationId = randomUUID()
    await fixture.pool.query(
      `INSERT INTO auth.organization(id,name,slug,"createdAt") VALUES ($1,'Studio',$2,now())`,
      [organizationId, `studio-${organizationId}`],
    )
    if (plan)
      await db
        .insertInto('organization_entitlements')
        .values({ organization_id: organizationId, plan })
        .execute()
    const pending = await db.transaction().execute((trx) =>
      createBookingDomain(trx, {
        organizationId,
        name,
        ...challenge(),
      }),
    )
    const verify = async () => {
      const verified = await db.transaction().execute((trx) =>
        advanceBookingDomain(
          trx,
          {
            ...pending,
            organizationId,
          },
          { type: 'verify', delaySeconds: 19_800 },
        ),
      )
      return { ...verified, organizationId }
    }
    return { name, organizationId, verify }
  }
  const queue = (probe: (address: string, name: string) => Promise<Date>) =>
    createTlsQueue(db, tls, admission.invalidate, probe)
  const snapshot = () =>
    db
      .selectFrom('booking_domains')
      .select(['state', 'tls_not_after', 'last_check_outcome', 'next_check_at'])
      .where('organization_id', 'is not', null)
      .executeTakeFirstOrThrow()
  const counters = () =>
    db.selectFrom('booking_domain_quotas').select(['scope', 'used']).orderBy('scope').execute()
  const leases = () => db.selectFrom('booking_domain_issuance').select('claim_id').execute()
  async function change(organizationId: string, plan: string | null, restricted = false) {
    await db
      .updateTable('organization_entitlements')
      .where('organization_id', '=', organizationId)
      .set({
        revision: sql`revision + 1`,
        plan,
        overrides: restricted ? { 'domain.custom': false } : {},
      })
      .execute()
  }

  it('coalesces concurrent activation across replicas and never charges individual asks', async () => {
    const { name, verify } = await claim()
    const otherReplica = createTlsAdmission(db, tls)
    expect(await admission.ask(name)).toBe(403)
    expect(await otherReplica.ask(name)).toBe(403)
    const verified = await verify()
    expect(await createTlsAdmission(db, tls).ask(name)).toBe(429)
    const answers: number[] = []
    const probe = vi.fn(async (_address: string, host: string) => {
      answers.push(
        ...(await Promise.all(
          Array.from({ length: 8 }, (_, i) => (i % 2 ? admission : otherReplica).ask(host)),
        )),
      )
      return expiry
    })
    await Promise.all(Array.from({ length: 4 }, () => queue(probe)('verified')))
    expect(probe).toHaveBeenCalledExactlyOnceWith(env.CUSTOM_DOMAINS_PROXY_IP, name)
    expect(answers).toEqual(Array(8).fill(204))
    expect(await counters()).toEqual(
      ['account', 'domain', 'name'].map((scope) => ({ scope, used: 1 })),
    )
    expect(await leases()).toEqual([])
    expect(await snapshot()).toMatchObject({
      state: 'active',
      tls_not_after: expiry,
      next_check_at: verified.next_check_at,
    })
    expect(await admission.ask(name)).toBe(204)
    expect(await admission.ask(`other.${name}`)).toBe(403)
    await queue(probe)('active')
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('rechecks effective grant on each ask and after a downgrade during the handshake', async () => {
    const { name, organizationId, verify } = await claim(undefined, 'team')
    await verify()
    const answers: number[] = []
    await queue(async () => {
      answers.push(await admission.ask(name))
      await change(organizationId, 'free')
      answers.push(await admission.ask(name))
      return expiry
    })('verified')
    expect(answers).toEqual([204, 403])
    expect(await snapshot()).toMatchObject({ state: 'verified', tls_not_after: null })
    expect(await leases()).toEqual([])
    const probe = vi.fn(async () => expiry)
    await queue(probe)('verified')
    expect(probe).not.toHaveBeenCalled()
  })

  it('denies restricted, cleared, unassigned and operator names even on a warm cache', async () => {
    const { name, organizationId, verify } = await claim()
    await verify()
    await queue(async () => expiry)('verified')
    expect(await admission.ask(name)).toBe(204)
    await change(organizationId, 'pro', true)
    expect(await admission.ask(name)).toBe(403)
    await change(organizationId, null)
    expect(await admission.ask(name)).toBe(403)
    const unassigned = await claim(undefined, null)
    await unassigned.verify()
    expect(await admission.ask(unassigned.name)).toBe(403)
    const self = settings(fixture.url, false)
    const local = createTlsAdmission(db, self)
    expect(await local.ask(name)).toBe(204)
    for (const host of ['internal.hourmere.com', 'meet.operator.net', 'meet.tenant.github.io']) {
      await (await claim(host)).verify()
      expect(await local.ask(host)).toBe(403)
    }
  })

  it.each(['unknown', 'suspend', 'retire', 'expired proof', 'expired certificate'] as const)(
    'denies %s immediately even with a previously active certificate',
    async (reason) => {
      const { name, organizationId, verify } = await claim()
      await verify()
      await queue(async () => expiry)('verified')
      expect(await admission.ask(name)).toBe(204)
      if (reason === 'expired proof') {
        await sql`update booking_domains set revision = revision + 1, proof_expires_at = statement_timestamp()
          where name = ${name}`.execute(db)
      } else if (reason === 'expired certificate') {
        await sql`update booking_domains set revision = revision + 1, tls_not_after = statement_timestamp()
          where name = ${name}`.execute(db)
      } else {
        const row = await db
          .selectFrom('booking_domains')
          .selectAll()
          .where('name', '=', name)
          .executeTakeFirstOrThrow()
        await db
          .transaction()
          .execute((trx) => advanceBookingDomain(trx, { ...row, organizationId }, { type: reason }))
      }
      expect(await admission.ask(name)).toBe(403)
    },
  )

  it('discards stale probe results after a concurrent claim change', async () => {
    const verified = await (await claim()).verify()
    await queue(async () => {
      await db.transaction().execute((trx) => rotateBookingDomain(trx, verified, challenge()))
      return expiry
    })('verified')
    expect(await snapshot()).toMatchObject({ state: 'verified', tls_not_after: null })
    expect(await leases()).toEqual([])
  })

  it('closes a failed window, backs off across replicas and never refunds an attempt', async () => {
    const { name, verify } = await claim()
    await verify()
    const probe = vi.fn(async () => {
      throw new Error('private TLS failure')
    })
    await queue(probe)('verified')
    expect(await leases()).toEqual([])
    expect(await admission.ask(name)).toBe(429)
    await queue(probe)('verified')
    expect(probe).toHaveBeenCalledTimes(1)
    await sql`update audit_events set occurred_at = occurred_at - interval '7 minutes'
      where action = 'booking_domain.tls_failed'`.execute(db)
    await queue(probe)('verified')
    await sql`update audit_events set occurred_at = occurred_at - interval '7 minutes'
      where action = 'booking_domain.tls_failed'`.execute(db)
    await queue(probe)('verified')
    expect(probe).toHaveBeenCalledTimes(2)
    expect(await counters()).toEqual(
      ['account', 'domain', 'name'].map((scope) => ({ scope, used: 2 })),
    )
    expect(await snapshot()).toMatchObject({ state: 'verified', last_check_outcome: 'positive' })
  })

  it('reserves maintenance capacity when the initial account and domain budgets run out', async () => {
    const active = await (await claim()).verify()
    await queue(async () => expiry)('verified')
    await sql`update booking_domains set revision = revision + 1,
      tls_checked_at = statement_timestamp() - interval '24 hours' where id = ${active.id}`.execute(
      db,
    )
    const next = await (await claim()).verify()
    const probe = vi.fn(async () => expiry)
    await db
      .updateTable('booking_domain_quotas')
      .set({ used: 20 })
      .where('scope', '=', 'domain')
      .execute()
    await queue(probe)('verified')
    expect(probe).not.toHaveBeenCalled()
    await db
      .updateTable('booking_domain_quotas')
      .set({ used: 100 })
      .where('scope', '=', 'account')
      .execute()
    await db
      .updateTable('booking_domain_quotas')
      .set({ used: 1 })
      .where('scope', '=', 'domain')
      .execute()
    await queue(probe)('verified')
    expect(await admission.ask(next.name)).toBe(429)
    const before = await counters()
    await queue(probe)('active')
    expect(probe).toHaveBeenCalledExactlyOnceWith(env.CUSTOM_DOMAINS_PROXY_IP, active.name)
    expect(await admission.ask(active.name)).toBe(204)
    expect(await counters()).toEqual(before)
  })

  it('alerts on stored certificate expiry without logging a tenant name', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const days of [13, 6]) {
        await (await claim()).verify()
        await queue(async () => new Date(expiry.getTime() - (90 - days) * 86400000))('verified')
      }
      await checkTlsExpiry(db)
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        'WARN booking-domain-tls: 1 certificates within 14 days of expiry',
      )
      expect(error).toHaveBeenCalledExactlyOnceWith(
        'ERROR booking-domain-tls: 1 certificates within 7 days of expiry or expired',
      )
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  it('serves only the private socket, fails closed on a stalled database and shuts down', async () => {
    const { name, verify } = await claim()
    await verify()
    await queue(async () => expiry)('verified')
    const reservation = createServer().listen(0, '127.0.0.1')
    await once(reservation, 'listening')
    const address = reservation.address()
    if (!address || typeof address === 'string') throw new Error('Missing address')
    await reservation[Symbol.asyncDispose]()
    const server = await startServer({
      ...env,
      DATABASE_URL: fixture.url,
      CUSTOM_DOMAINS_ASK_PORT: String(address.port),
    })
    const ask = (port: number) => fetch(`http://127.0.0.1:${port}/internal/tls/ask?domain=${name}`)
    try {
      // The host router refuses direct loopback traffic. Even a request
      // carrying the canonical main Host never reaches the private service.
      expect((await ask(server.port)).status).toBe(421)
      const request = get({
        host: '127.0.0.1',
        port: server.port,
        path: `/internal/tls/ask?domain=${name}`,
        headers: { Host: new URL(env.PUBLIC_URL).host },
      })
      const [response] = await once(request, 'response')
      response.resume()
      expect(response.statusCode).toBe(403)
      expect((await ask(address.port)).status).toBe(204)
      await db.transaction().execute(async (trx) => {
        await sql`lock table booking_domains in access exclusive mode`.execute(trx)
        const refused = await ask(address.port)
        expect(refused.status).toBe(503)
        expect(await refused.text()).toBe('')
      })
      expect((await ask(address.port)).status).toBe(204)
    } finally {
      await server.close()
    }
    await expect(ask(address.port)).rejects.toThrow()
    const withoutVerifier = await startServer({
      ...env,
      DATABASE_URL: fixture.url,
      CUSTOM_DOMAINS_ASK_PORT: String(address.port),
      CUSTOM_DOMAINS_RESOLVERS: '',
      CUSTOM_DOMAINS_INGRESS_IPS: '',
    })
    try {
      await expect(ask(address.port)).rejects.toThrow()
    } finally {
      await withoutVerifier.close()
    }
  })
})
