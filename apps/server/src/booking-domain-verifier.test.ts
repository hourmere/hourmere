import '@hono/zod-openapi'
import { randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import {
  acquireBookingDomainIssuance,
  advanceBookingDomain,
  BookingDomainConflict,
  createBookingDomain,
  rotateBookingDomain,
} from '@hourmere/db/booking-domains'
import { enableCloudEntitlements } from '@hourmere/db/entitlements'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import type { BookingDomainNoticeQueue } from '@hourmere/notifications'
import { createTestUser } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { type BookingDomainAnswers, issueBookingDomainProof } from './booking-domain-dns.ts'
import {
  type BookingDomainVerifier,
  bookingDomainVerifierJob,
  configuredBookingDomainDns,
} from './booking-domain-verifier.ts'

const instance = 'https://app.hourmere.com'
const target = 'domains.hourmere.app'
const ingress = ['8.8.8.8']
const run = (signal = new AbortController().signal) => ({ signal, attempt: 1, id: randomUUID() })
type Claim = Awaited<ReturnType<typeof createBookingDomain>>
const expected = ({ id, revision, generation, organization_id }: Claim) => {
  if (!organization_id) throw new Error('Expected owner')
  return { id, revision, generation, organizationId: organization_id }
}
const answer = (txt?: string): BookingDomainAnswers => ({
  cname: [target],
  txt: txt ? [[txt]] : [],
  txtAliases: [],
  targetAliases: [],
  ipv4: ingress,
  ipv6: [],
})

it('does not schedule or replay disabled work and accepts only pinned operator configuration', async () => {
  const job = bookingDomainVerifierJob()
  expect(job.schedule).toBeUndefined()
  await job.handler({}, run())
  const config = {
    PUBLIC_URL: instance,
    CUSTOM_DOMAINS_TARGET: target,
    CUSTOM_DOMAINS_ENABLED: true,
  }
  const env = {
    CUSTOM_DOMAINS_INGRESS_IPS: ingress.join(','),
    CUSTOM_DOMAINS_RESOLVERS: '10.0.0.1,10.0.0.2',
  }
  expect(
    configuredBookingDomainDns({ ...config, CUSTOM_DOMAINS_ENABLED: false }, env),
  ).toBeUndefined()
  expect(configuredBookingDomainDns(config, {})).toBeUndefined()
  expect(
    configuredBookingDomainDns(config, {
      CUSTOM_DOMAINS_INGRESS_IPS: '',
      CUSTOM_DOMAINS_RESOLVERS: '',
    }),
  ).toBeUndefined()
  expect(
    configuredBookingDomainDns(
      {
        ...config,
        SMTP_URL: 'smtp://smtp:25',
        MAIL_FROM: 'Booking <mail@operator.org>',
        CALENDAR_REPLY_DOMAIN: 'reply.operator.net',
      },
      env,
    )?.reservedZones,
  ).toEqual(['reply.operator.net', 'smtp', 'operator.org'])
  expect(configuredBookingDomainDns(config, env)?.resolvers.map((r) => r.id)).toEqual([
    '10.0.0.1',
    '10.0.0.2',
  ])
  expect(() =>
    configuredBookingDomainDns(config, { ...env, CUSTOM_DOMAINS_RESOLVERS: '10.0.0.1,10.0.0.1' }),
  ).toThrow()
  expect(() =>
    configuredBookingDomainDns(config, { ...env, CUSTOM_DOMAINS_INGRESS_IPS: '192.168.0.1' }),
  ).toThrow()
})

describe.skipIf(!process.env.DATABASE_URL)('booking domain verifier', () => {
  let fixture: TestDatabase
  let db: Db
  let deps: BookingDomainVerifier
  const enqueue = vi.fn<BookingDomainNoticeQueue['enqueue']>()
  const left = vi.fn<() => Promise<BookingDomainAnswers>>()
  const right = vi.fn<() => Promise<BookingDomainAnswers>>()
  const show = (a?: string, b = a) => {
    left.mockResolvedValue(answer(a))
    right.mockResolvedValue(answer(b))
  }
  const tick = (signal?: AbortSignal) => bookingDomainVerifierJob(deps).handler({}, run(signal))
  beforeAll(async () => {
    fixture = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(fixture.pool)
  })
  afterAll(async () => {
    await fixture?.drop()
  })
  beforeEach(async () => {
    await sql`TRUNCATE booking_domains, booking_domain_issuance`.execute(db)
    enqueue.mockReset().mockResolvedValue(randomUUID())
    left.mockReset()
    right.mockReset()
    deps = {
      db,
      deployment: 'self-hosted',
      queue: { enqueue },
      dns: {
        instance,
        target,
        ingress,
        resolvers: [
          { id: 'one', lookup: left },
          { id: 'two', lookup: right },
        ],
      },
    }
  })

  async function create(name = `meet-${randomUUID()}.customer-site.org`) {
    const organizationId = (await createTestUser(db)).principal.organization.id
    const proof = issueBookingDomainProof(instance, organizationId, name)
    const claim = await db
      .transaction()
      .execute((trx) => createBookingDomain(trx, { organizationId, name, ...proof }))
    return { claim, proof, organizationId }
  }
  const read = (id: string) =>
    db.selectFrom('booking_domains').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
  const due = (id: string) =>
    db
      .updateTable('booking_domains')
      .where('id', '=', id)
      .set({ revision: sql<number>`revision+1`, next_check_at: sql<Date>`now()` })
  const rotate = async (claim: Claim) => {
    const version = expected(claim)
    const proof = issueBookingDomainProof(instance, version.organizationId, claim.name)
    await db.transaction().execute((trx) => rotateBookingDomain(trx, version, proof))
    return proof
  }
  const budget = {
    account: 'primary',
    secret: randomUUID(),
    registrableDomain: 'customer-site.org',
  }
  const acquire = (claim: Claim) =>
    db.transaction().execute((trx) => acquireBookingDomainIssuance(trx, expected(claim), budget))

  it('checks both views across propagation and replaces a generation only on two new answers', async () => {
    const { claim, proof } = await create()
    expect(bookingDomainVerifierJob(deps).schedule).toEqual({ cron: '* * * * *', payload: {} })
    show(proof.txtValue)
    await tick()
    const verified = await read(claim.id)
    expect(verified.state).toBe('verified')
    expect(verified.proof_expires_at?.getTime()).toBe(Number(verified.last_checked_at) + 86_400_000)
    const lease = await acquire(verified)
    if (!lease) throw new Error('Missing issuance window')
    const active = await db.transaction().execute((trx) =>
      advanceBookingDomain(trx, expected(verified), {
        type: 'activate',
        token: lease.token,
        notAfter: new Date(Number(verified.last_checked_at) + 86_400_000 * 7),
      }),
    )
    const next = await rotate(active)
    show(proof.txtValue, next.txtValue)
    await tick()
    const mixed = await read(claim.id)
    expect(mixed).toMatchObject({
      state: 'active',
      last_check_outcome: 'unknown',
      proof_expires_at: active.proof_expires_at,
      generation: active.generation,
    })
    await expect(acquire(mixed)).rejects.toBeInstanceOf(BookingDomainConflict)
    await due(claim.id).execute()
    show(proof.txtValue)
    await tick()
    const old = await read(claim.id)
    expect(old).toMatchObject({
      generation_expires_at: active.generation_expires_at,
      staged_generation: next.generation,
      last_check_outcome: 'positive',
    })
    await due(claim.id).execute()
    show(next.txtValue)
    await tick()
    const promoted = await read(claim.id)
    expect(promoted).toMatchObject({
      state: 'active',
      generation: next.generation,
      staged_digest: null,
      challenge_digest: next.challengeDigest,
    })
    const interval = (Number(promoted.next_check_at) - Number(promoted.last_checked_at)) / 3600000
    expect(interval).toBeGreaterThanOrEqual(5.4)
    expect(interval).toBeLessThanOrEqual(6.6)
    await due(claim.id).execute()
    show(proof.txtValue)
    await tick()
    expect((await read(claim.id)).state).toBe('suspended')
  })

  it('blocks takeover after DNS removal, including replay and a rival with a fresh proof', async () => {
    const { claim, proof } = await create()
    show(proof.txtValue)
    await tick()
    await due(claim.id).execute()
    show()
    await tick()
    const suspended = await read(claim.id)
    expect(suspended).toMatchObject({
      state: 'suspended',
      challenge_digest: null,
      proof_expires_at: null,
      last_check_outcome: 'failed',
    })
    const rival = await create(claim.name)
    show(rival.proof.txtValue)
    await tick()
    expect(await read(rival.claim.id)).toMatchObject({
      state: 'pending',
      last_check_outcome: 'failed',
      proof_expires_at: null,
    })
    const staged = await rotate(suspended)
    show(proof.txtValue)
    await tick()
    expect((await read(claim.id)).state).toBe('suspended')
    await due(claim.id).execute()
    show(staged.txtValue)
    await tick()
    expect(await read(claim.id)).toMatchObject({ state: 'verified', generation: staged.generation })
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(enqueue.mock.calls[0]?.[1]).toMatchObject({
      reason: 'suspended',
      generation: claim.generation,
    })
    const events = await db
      .selectFrom('audit_events')
      .selectAll()
      .where('action', 'like', 'booking_domain.%')
      .where('organization_id', '=', claim.organization_id)
      .orderBy('id')
      .execute()
    expect(events.map((row) => row.action)).toEqual([
      'booking_domain.verified',
      'booking_domain.dns_removed',
      'booking_domain.promoted',
    ])
    expect(JSON.stringify(events)).not.toContain(claim.name)
    expect(JSON.stringify(events)).not.toContain(proof.txtValue)
  })

  it('discards a stale completion after rotation and recovers after an aborted lookup', async () => {
    const { claim, proof } = await create()
    show(proof.txtValue)
    const waiting = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    left.mockImplementationOnce(async () => {
      waiting.resolve()
      await resume.promise
      return answer(proof.txtValue)
    })
    const late = tick()
    await waiting.promise
    const replacement = await rotate(claim)
    resume.resolve()
    await late
    const pending = await read(claim.id)
    expect(pending).toMatchObject({
      state: 'pending',
      generation: replacement.generation,
      last_checked_at: null,
    })
    const stop = new AbortController()
    show(replacement.txtValue)
    left.mockImplementationOnce(async () => {
      stop.abort()
      return answer(replacement.txtValue)
    })
    await tick(stop.signal)
    expect(await read(claim.id)).toEqual(pending)
    await tick()
    expect((await read(claim.id)).state).toBe('verified')
  })

  it('cannot issue or revive after a stopped worker misses expiry, even with staged proof', async () => {
    const { claim, proof } = await create()
    show(proof.txtValue)
    await tick()
    const staged = await rotate(await read(claim.id))
    const expired = await due(claim.id)
      .set({ proof_expires_at: sql<Date>`now() - interval '1 minute'` })
      .returningAll()
      .executeTakeFirstOrThrow()
    await expect(acquire(expired)).rejects.toBeInstanceOf(BookingDomainConflict)
    show(staged.txtValue)
    await tick()
    expect(await read(claim.id)).toMatchObject({
      state: 'suspended',
      staged_generation: null,
      challenge_digest: null,
    })
    expect(left).toHaveBeenCalledTimes(1)
    expect(enqueue).toHaveBeenCalledTimes(1)
    await tick()
    expect(enqueue).toHaveBeenCalledTimes(1)
  })

  it('expires abandoned and staged attempts without granting a stale generation', async () => {
    const { claim, proof } = await create()
    show(proof.txtValue)
    await tick()
    const verified = await read(claim.id)
    await rotate(verified)
    const past = sql<Date>`now() - interval '1 minute'`
    await due(claim.id).set({ staged_expires_at: past }).execute()
    const organization_id = (await createTestUser(db)).principal.organization.id
    const abandoned = await db
      .insertInto('booking_domains')
      .values({
        name: claim.name,
        organization_id,
        generation: randomUUID(),
        challenge_digest: proof.challengeDigest,
        challenge_expires_at: past,
        next_check_at: past,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await tick()
    expect(await read(claim.id)).toMatchObject({
      state: 'verified',
      staged_generation: null,
      proof_expires_at: verified.proof_expires_at,
    })
    expect(
      await db.selectFrom('booking_domains').select('id').where('id', '=', abandoned.id).execute(),
    ).toEqual([])
    expect(left).toHaveBeenCalledTimes(1)
  })

  it('rechecks the persisted Cloud grant after DNS and refuses a concurrent restriction', async () => {
    const { organizationId, proof, claim } = await create()
    deps.deployment = 'cloud'
    enableCloudEntitlements(db)
    show(proof.txtValue)
    await tick()
    expect(left).not.toHaveBeenCalled()
    await db
      .insertInto('organization_entitlements')
      .values({ organization_id: organizationId, plan: 'pro' })
      .execute()
    await due(claim.id).execute()
    left.mockImplementationOnce(async () => {
      await db
        .updateTable('organization_entitlements')
        .where('organization_id', '=', organizationId)
        .set({ revision: 2, overrides: { 'domain.custom': false } })
        .execute()
      return answer(proof.txtValue)
    })
    await tick()
    expect(left).toHaveBeenCalledTimes(1)
    expect(await read(claim.id)).toMatchObject({
      state: 'pending',
      last_check_outcome: 'unknown',
      proof_expires_at: null,
    })
  })

  it('does not lose confirmed DNS removal when a grant is withdrawn during lookup', async () => {
    const { organizationId, claim, proof } = await create()
    deps.deployment = 'cloud'
    enableCloudEntitlements(db)
    await db
      .insertInto('organization_entitlements')
      .values({ organization_id: organizationId, plan: 'team' })
      .execute()
    show(proof.txtValue)
    await tick()
    expect((await read(claim.id)).state).toBe('verified')
    await due(claim.id).execute()
    show()
    left.mockImplementationOnce(async () => {
      await db
        .updateTable('organization_entitlements')
        .where('organization_id', '=', organizationId)
        .set({ revision: 2, plan: 'free' })
        .execute()
      return answer()
    })
    await tick()
    expect((await read(claim.id)).state).toBe('suspended')
  })

  it('sends one warning per generation when the 30-day threshold is crossed', async () => {
    const { claim, proof } = await create()
    await due(claim.id)
      .set({
        state: 'verified',
        challenge_expires_at: null,
        last_check_outcome: 'positive',
        generation_expires_at: sql<Date>`now() + interval '719 hours'`,
        proof_expires_at: sql<Date>`now() + interval '12 hours'`,
        last_checked_at: sql<Date>`now() - interval '2 hours'`,
      })
      .execute()
    show(proof.txtValue)
    await tick()
    await due(claim.id).execute()
    await tick()
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(enqueue.mock.calls[0]?.[1]).toMatchObject({
      generation: claim.generation,
      reason: 'expiring',
    })
  })

  it('persists 5, 15 and 60 minute jittered retries across worker restarts', async () => {
    const { claim } = await create()
    show()
    for (const minutes of [5, 15, 60, 60]) {
      await tick()
      const row = await read(claim.id)
      const gap = (Number(row.next_check_at) - Number(row.last_checked_at)) / 60_000
      expect(gap).toBeGreaterThanOrEqual(minutes * 0.9)
      expect(gap).toBeLessThanOrEqual(minutes * 1.1)
      await due(row.id)
        .set({ last_checked_at: sql<Date>`now() - (next_check_at - last_checked_at)` })
        .execute()
    }
  })

  it('bounds each scan and rolls back a suspension if its notice cannot commit', async () => {
    const { claim, proof } = await create()
    show(proof.txtValue)
    await tick()
    await due(claim.id).execute()
    enqueue.mockRejectedValueOnce(new Error('sensitive database error'))
    show()
    await expect(tick()).rejects.toThrow('Booking domain verification could not complete')
    expect((await read(claim.id)).state).toBe('verified')
    await tick()
    expect((await read(claim.id)).state).toBe('suspended')
    for (let i = 0; i < 21; i++) await create()
    left.mockClear()
    await tick()
    expect(left).toHaveBeenCalledTimes(20)
    await tick()
    expect(left).toHaveBeenCalledTimes(21)
  })
})
