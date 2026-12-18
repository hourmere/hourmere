import '@hono/zod-openapi'
import { randomUUID } from 'node:crypto'
import {
  acquireBookingDomainIssuance,
  advanceBookingDomain,
  BookingDomainConflict,
  createBookingDomain,
  rotateBookingDomain,
} from '@hourmere/db/booking-domains'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { disconnectBookingDomain, issueBookingChallenge } from './booking-domain.ts'
import { issueBookingDomainProof } from './booking-domain-dns.ts'
import { applyBookingDomainHolds } from './booking-domain-retirement.ts'
import {
  bookingTlsSettings,
  createTlsAdmission,
  type TlsSettings,
} from './booking-domain-tls-policy.ts'
import { createTlsQueue } from './booking-domain-tls-queue.ts'
import { bookingDomainVerifierJob } from './booking-domain-verifier.ts'
import { bookingLinkOrigin } from './booking-links.ts'
import { createDomainTest, publicUrl, secret, version } from './custom-domain-testing.ts'
import { type EntitlementOperation, operateEntitlements } from './organization-entitlements.ts'

const target = 'domains.hourmere.app'
const ingress = ['8.8.8.8']
const queue = { enqueue: vi.fn(async () => randomUUID()) }
const proxy = { CUSTOM_DOMAINS_ASK_ADDRESS: '127.0.0.1', CUSTOM_DOMAINS_PROXY_IP: '127.0.0.1' }
type Change = Extract<EntitlementOperation, { action: 'write' }>['change']
const pro = { action: 'set', plan: 'pro', overrides: {} } as const
const free = { ...pro, plan: 'free' }
const restrict = { action: 'restrict', overrides: { 'domain.custom': false } } as const

describe.skipIf(!process.env.DATABASE_URL)('booking domain retirement', () => {
  let test: Awaited<ReturnType<typeof createDomainTest>>
  let tls: TlsSettings
  beforeAll(async () => {
    test = await createDomainTest('cloud')
    const settings = bookingTlsSettings(test.config, proxy)
    if (!settings) throw new Error('TLS unavailable')
    tls = settings
  })
  afterAll(async () => {
    await test?.fixture.drop()
  })
  beforeEach(async () => {
    await sql`truncate booking_domains, booking_domain_issuance`.execute(test.db)
    queue.enqueue.mockClear()
  })

  const change = (id: string, expectedRevision: number, change: Change) =>
    operateEntitlements(test.db, test.config, false, id, {
      action: 'write',
      actor: 'ops',
      reason: 'plan change',
      expectedRevision,
      change,
    })
  const read = (id: string) =>
    test.db.selectFrom('booking_domains').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
  const due = (id: string) =>
    test.db
      .updateTable('booking_domains')
      .where('id', '=', id)
      .set({ revision: sql<number>`revision+1`, next_check_at: sql<Date>`now()` })
      .execute()
  const visit = (host: string, path: string, method = 'GET') =>
    test.app.request(
      `http://${host}${path}`,
      {
        method,
        headers: {
          host,
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'attacker.invalid',
          cookie: 'ignored',
          authorization: 'Bearer ignored',
        },
      },
      {
        incoming: { socket: { remoteAddress: '192.0.2.7' }, url: path, rawHeaders: ['Host', host] },
      },
    )
  async function setup(handle: string, team = false) {
    const { db, f, bind } = test
    const host = await f.host({ handle })
    const slug = `Studio-${handle}`
    const organizationId = team ? await f.organization(slug) : host.organizationId
    if (team) await f.member(host.userId, organizationId, 'owner')
    await change(organizationId, 0, pro)
    await f.eventType(organizationId, team ? null : host.userId, {
      slug: 'demo',
      hosts: [{ userId: host.userId }],
    })
    const path = team ? `/team/${slug}/demo` : `/${handle}/demo`
    const name = `${handle}.customer.org`
    const proof = issueBookingDomainProof(publicUrl, organizationId, name)
    const claim = await bind(organizationId, name, proof)
    const actor = {
      kind: 'session' as const,
      sessionId: randomUUID(),
      user: { id: host.userId, name: handle, email: 'owner@example.test' },
      organization: { id: organizationId, slug, name: slug, personal: !team },
    }
    const disconnect = () =>
      db
        .transaction()
        .execute((trx) =>
          disconnectBookingDomain(trx, actor, { id: claim.id, expectedRevision: claim.revision }),
        )
    const tick = (
      answer: 'match' | 'unknown' | 'lost TXT' | 'lost CNAME' = 'match',
      heldNames: string[] = [],
    ) => {
      const resolver = (id: string) => ({
        id,
        lookup: async () => ({
          txt:
            answer === 'lost TXT' || (answer === 'unknown' && id === 'one')
              ? []
              : [[proof.txtValue]],
          cname: answer === 'lost CNAME' ? [] : [target],
          txtAliases: [],
          targetAliases: [],
          ipv4: ingress,
          ipv6: [],
        }),
      })
      return bookingDomainVerifierJob({
        db,
        queue,
        deployment: 'cloud',
        dns: {
          instance: publicUrl,
          target,
          ingress,
          heldNames,
          resolvers: [resolver('one'), resolver('two')],
        },
      }).handler({}, { signal: new AbortController().signal, id: randomUUID(), attempt: 1 })
    }
    return { claim, organizationId, name, path, actor, disconnect, tick }
  }

  it('redirects only a rechecked cached HTTPS booking to its own main page with safe Location', async () => {
    const { name, path, claim, disconnect, tick } = await setup('cached', true)
    const foreign = await setup('foreign')
    const token = await test.context(name, path)
    const warm = createTlsAdmission(test.db, tls)
    expect(await warm.ask(name)).toBe(204)
    const lease = await test.db.transaction().execute((trx) =>
      acquireBookingDomainIssuance(trx, version(claim), {
        secret,
        account: 'test',
        registrableDomain: 'customer.org',
      }),
    )
    if (!lease) throw new Error('Missing renewal')
    await disconnect()
    expect((await visit(name, path)).status).toBe(421)
    await tick()
    expect(await warm.ask(name)).toBe(403)
    expect(await createTlsAdmission(test.db, tls).ask(name)).toBe(403)
    await expect(
      test.db.transaction().execute((trx) =>
        advanceBookingDomain(trx, version(claim), {
          type: 'activate',
          token: lease.token,
          notAfter: new Date(Date.now() + 86400000),
        }),
      ),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    expect(await warm.ask(foreign.name)).toBe(204)
    expect((await test.request('/api/v1/public/teams/Studio-cached/demo', token)).status).toBe(404)
    for (const method of ['GET', 'HEAD']) {
      const response = await visit(
        name,
        path +
          '?next=//evil.invalid&language=zh-CN&start=2028-05-10T10:00:00Z&durationMinutes=30&token=private%0D%0ALocation:evil',
        method,
      )
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe(
        `${publicUrl}${path}?language=zh-CN&start=2028-05-10T10%3A00%3A00.000Z&durationMinutes=30#`,
      )
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('x-hourmere-retired')).toBe('1')
      expect(response.headers.has('set-cookie')).toBe(false)
      expect(await response.text()).toBe('')
    }
    expect(
      (
        await visit(
          name,
          `${path}?language=en&language=de&durationMinutes=30&url=https://evil.invalid`,
        )
      ).headers.get('location'),
    ).toBe(`${publicUrl}${path}#`)
    for (const [address, method] of [
      [foreign.path, 'GET'],
      [path, 'POST'],
      ['//evil.invalid/demo', 'GET'],
      ['/admin/../team/Studio-cached/demo', 'GET'],
      ['/team/Studio-cached/%2fdemo', 'GET'],
      ['/api/health', 'HEAD'],
    ] as const) {
      const response = await visit(name, address, method)
      expect(response.status).toBe(404)
      expect(response.headers.has('location')).toBe(false)
    }
  })

  it.each([free, restrict, { action: 'clear' } as const])(
    'retires in the Cloud policy transaction for %o and never resumes on upgrade',
    async (loss) => {
      const { name, path, claim, organizationId, tick } = await setup(`plan-${loss.action}`)
      await change(organizationId, 1, loss)
      expect(await read(claim.id)).toMatchObject({
        state: 'retiring',
        revision: claim.revision + 1,
      })
      expect(await createTlsAdmission(test.db, tls).ask(name)).toBe(403)
      await tick()
      expect((await visit(name, path)).headers.get('location')).toBe(`${publicUrl}${path}#`)
      expect(
        await bookingLinkOrigin({ db: test.db, publicUrl, customDomains: tls.policy }, 'share', {
          path,
          scimResourcesEnabled: false,
        }),
      ).toBe(publicUrl)
      await change(organizationId, 2, pro)
      expect(await createTlsAdmission(test.db, tls).ask(name)).toBe(403)
      expect((await read(claim.id)).state).toBe('retiring')
      await test.db
        .updateTable('organization_entitlements')
        .where('organization_id', '=', organizationId)
        .set({ revision: 4, overrides: { 'embed.origins': ['https://NOT-CANONICAL.example'] } })
        .execute()
      const unavailable = await visit(name, path)
      expect(unavailable.status).toBe(503)
      expect(unavailable.headers.has('location')).toBe(false)
    },
  )

  it.each(['lost TXT', 'lost CNAME'] as const)(
    'stops redirects on uncertainty and burns proof on %s',
    async (loss) => {
      const { name, path, claim, disconnect, tick } = await setup(
        loss === 'lost TXT' ? 'txt' : 'cname',
      )
      await disconnect()
      await tick('unknown')
      expect((await visit(name, path)).status).toBe(421)
      await due(claim.id)
      await tick()
      expect((await visit(name, path)).status).toBe(302)
      expect((await read(claim.id)).proof_expires_at).toEqual(claim.proof_expires_at)
      await due(claim.id)
      expect((await visit(name, path)).status).toBe(421)
      await tick(loss)
      expect(await read(claim.id)).toMatchObject({
        state: 'retiring',
        challenge_digest: null,
        proof_expires_at: null,
        tls_not_after: null,
      })
      await due(claim.id)
      await tick()
      expect((await visit(name, path)).status).toBe(421)
    },
  )

  it.each(['proof', 'certificate', 'retirement'])(
    'stops a cached redirect at the %s deadline without another worker pass',
    async (kind) => {
      const { name, path, claim, disconnect, tick } = await setup(kind)
      await disconnect()
      await tick()
      expect((await visit(name, path)).status).toBe(302)
      // Move just one immutable deadline in this throwaway database.
      await test.db.transaction().execute(async (trx) => {
        await sql`alter table booking_domains disable trigger booking_domains_guard`.execute(trx)
        const elapsed =
          kind === 'retirement'
            ? sql`retired_at = now() - interval '24 hours', quarantine_until = now() + interval '144 hours'`
            : kind === 'certificate'
              ? sql`tls_checked_at = now() - interval '1 day', tls_not_after = now()`
              : sql`proof_expires_at = now()`
        await sql`update booking_domains set ${elapsed} where id = ${claim.id}`.execute(trx)
        await sql`alter table booking_domains enable trigger booking_domains_guard`.execute(trx)
      })
      expect((await visit(name, path)).status).toBe(421)
    },
  )

  it('cancels an initial order during a downgrade and discards the late success', async () => {
    const { db, f } = test
    const { organizationId } = await f.host()
    const name = 'issuing.customer.org'
    await change(organizationId, 0, pro)
    const verified = await db.transaction().execute(async (trx) => {
      const pending = await createBookingDomain(trx, {
        organizationId,
        name,
        ...issueBookingDomainProof(publicUrl, organizationId, name),
      })
      return advanceBookingDomain(trx, version(pending), { type: 'verify' })
    })
    const admission = createTlsAdmission(db, tls)
    const answers: number[] = []
    await createTlsQueue(db, tls, admission.invalidate, async () => {
      answers.push(await admission.ask(name))
      await change(organizationId, 1, free)
      answers.push(await admission.ask(name))
      return new Date(Date.now() + 86400000)
    })('verified')
    expect(answers).toEqual([204, 403])
    expect(await db.selectFrom('booking_domain_issuance').select('claim_id').execute()).toEqual([])
    expect(await read(verified.id)).toMatchObject({
      state: 'retiring',
      tls_not_after: null,
      challenge_digest: null,
    })
  })

  it('blocks exact names, destroys staged and retiring proof, and ages only unheld suspensions', async () => {
    const { db } = test
    const live = await setup('held')
    const other = await setup('neighbor')
    const redirect = await setup('retired')
    await redirect.disconnect()
    await redirect.tick()
    await db
      .transaction()
      .execute((trx) =>
        rotateBookingDomain(
          trx,
          version(live.claim),
          issueBookingDomainProof(publicUrl, live.organizationId, live.name),
        ),
      )
    const held = [live.name, redirect.name]
    const policy = { ...tls.policy, heldNames: held }
    // New links must respect a hold before the startup sweep reaches the owner.
    const share = (customDomains: TlsSettings['policy']) =>
      bookingLinkOrigin({ db, publicUrl, customDomains }, 'share', {
        path: live.path,
        scimResourcesEnabled: false,
      })
    expect(await share(tls.policy)).toBe(`https://${live.name}`)
    expect(await share(policy)).toBe(publicUrl)
    expect(await createTlsAdmission(db, { ...tls, policy }).ask(live.name)).toBe(403)
    await applyBookingDomainHolds(db, held, queue)
    await applyBookingDomainHolds(db, held, queue)
    expect(queue.enqueue).toHaveBeenCalledTimes(1)
    expect((await visit(redirect.name, redirect.path)).status).toBe(421)
    const suspended = await read(live.claim.id)
    expect(suspended).toMatchObject({
      state: 'suspended',
      staged_digest: null,
      challenge_digest: null,
    })
    expect(await createTlsAdmission(db, tls).ask(live.name)).toBe(403)
    expect(await createTlsAdmission(db, tls).ask(other.name)).toBe(204)
    await expect(
      db.transaction().execute((trx) =>
        issueBookingChallenge(trx, policy, live.actor, publicUrl, {
          id: suspended.id,
          expectedRevision: suspended.revision,
        }),
      ),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    await sql`update booking_domains set revision=revision+1,suspended_at=now()-interval '169 hours'
      where id=${suspended.id}`.execute(db)
    await live.tick('match', held)
    expect((await read(suspended.id)).state).toBe('suspended')
    await live.tick()
    expect(await read(suspended.id)).toMatchObject({
      state: 'retiring',
      quarantine_until: expect.any(Date),
      tls_not_after: null,
    })
  })
})
