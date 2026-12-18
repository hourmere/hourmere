import { randomBytes, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  advanceBookingDomain,
  BookingDomainConflict,
  createBookingDomain,
  rotateBookingDomain,
} from './booking-domains.ts'
import { createDb, type Db, eraseRoots } from './index.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'

const serverUrl = process.env.DATABASE_URL
const challenge = () => ({
  generation: randomUUID(),
  challengeDigest: randomBytes(32).toString('hex'),
})
type Claim = Awaited<ReturnType<typeof createBookingDomain>>

function expected({ organization_id, id, revision, generation }: Claim) {
  if (!organization_id) throw new Error('Expected a tenant claim')
  return { organizationId: organization_id, id, revision, generation }
}

describe.skipIf(!serverUrl)('booking domain claims', () => {
  let fixture: TestDatabase
  let db: Db

  beforeAll(async () => {
    fixture = await createTestDatabase(serverUrl as string)
    db = createDb(fixture.pool)
  })
  afterAll(async () => {
    await fixture?.drop()
  })

  async function organization() {
    const id = randomUUID()
    await fixture.pool.query(
      `INSERT INTO auth.organization(id,name,slug,"createdAt") VALUES ($1,'Studio',$2,now())`,
      [id, `studio-${id}`],
    )
    return id
  }
  const create = (organizationId: string, name: string) =>
    db
      .transaction()
      .execute((trx) => createBookingDomain(trx, { organizationId, name, ...challenge() }))
  const rotate = (claim: Claim, next = challenge()) =>
    db.transaction().execute((trx) => rotateBookingDomain(trx, expected(claim), next))
  const advance = (claim: Claim, action: Parameters<typeof advanceBookingDomain>[2]) =>
    db.transaction().execute((trx) => advanceBookingDomain(trx, expected(claim), action))
  const read = (id: string) =>
    db.selectFrom('booking_domains').selectAll().where('id', '=', id).executeTakeFirst()
  async function certificateExpiry() {
    const { expiry } = await db
      .selectNoFrom(sql<Date>`clock_timestamp() + interval '90 days'`.as('expiry'))
      .executeTakeFirstOrThrow()
    return expiry
  }

  it('lets both owners attempt the same name and commits exactly one verification', async () => {
    const name = 'race.example.org'
    const claims = [
      await create(await organization(), name),
      await create(await organization(), name),
    ]
    // Both transactions must have a connection and BEGIN before either tries to verify.
    const ready = Promise.withResolvers<void>()
    let started = 0
    const outcomes = await Promise.allSettled(
      claims.map((claim) =>
        db.transaction().execute(async (trx) => {
          if (++started === claims.length) ready.resolve()
          await ready.promise
          return advanceBookingDomain(trx, expected(claim), { type: 'verify' })
        }),
      ),
    )
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const loser = outcomes.find((result) => result.status === 'rejected')
    expect(loser?.reason).toBeInstanceOf(BookingDomainConflict)
    expect(loser?.reason.message).toBe('booking_domain_conflict')
    const rows = await db
      .selectFrom('booking_domains')
      .select('state')
      .where('name', '=', name)
      .orderBy('state')
      .execute()
    expect(rows).toEqual([{ state: 'pending' }, { state: 'verified' }])
  })

  it('rejects a stale generation, a stale revision and another organization separately', async () => {
    const owner = await organization()
    const other = await organization()
    const first = await create(owner, 'rotate.example.org')
    await expect(create(owner, 'second.example.org')).rejects.toBeInstanceOf(BookingDomainConflict)
    const next = challenge()
    const current = await rotate(first, next)
    expect(current).toMatchObject({
      id: first.id,
      generation: next.generation,
      revision: first.revision + 1,
      challenge_digest: next.challengeDigest,
      state: 'pending',
    })
    for (const stale of [
      { ...current, generation: first.generation },
      { ...current, revision: first.revision },
      { ...current, organization_id: other },
    ]) {
      await expect(advance(stale, { type: 'verify' })).rejects.toBeInstanceOf(BookingDomainConflict)
      await expect(rotate(stale)).rejects.toBeInstanceOf(BookingDomainConflict)
    }
    expect(await read(current.id)).toEqual(current)
    await expect(advance(current, { type: 'verify' })).resolves.toMatchObject({ state: 'verified' })
  })

  it('keeps the current lease on uncertainty, promotes a staged proof and requires fresh proof after failure', async () => {
    const pending = await create(await organization(), 'active.example.org')
    const verified = await advance(pending, { type: 'verify' })
    const day = 24 * 60 * 60 * 1000
    expect(pending.challenge_expires_at?.getTime()).toBe(pending.next_check_at.getTime() + 2 * day)
    const checkedAt = verified.last_checked_at
    if (!checkedAt) throw new Error('Missing verification time')
    expect(verified.proof_expires_at?.getTime()).toBe(checkedAt.getTime() + day)
    expect(verified.generation_expires_at?.getTime()).toBe(checkedAt.getTime() + 365 * day)
    const notAfter = await certificateExpiry()
    const active = await advance(verified, { type: 'activate', notAfter })
    expect(active).toMatchObject({ state: 'active', tls_not_after: notAfter })
    const next = challenge()
    const staged = await rotate(active, next)
    expect(staged).toMatchObject({
      state: 'active',
      generation: active.generation,
      challenge_digest: active.challenge_digest,
      staged_generation: next.generation,
      staged_digest: next.challengeDigest,
    })
    const unknown = await advance(staged, { type: 'unknown' })
    expect(unknown).toMatchObject({
      last_check_outcome: 'unknown',
      proof_expires_at: active.proof_expires_at,
      generation_expires_at: active.generation_expires_at,
    })
    const renewed = await advance(unknown, { type: 'verify' })
    expect(renewed).toMatchObject({
      last_check_outcome: 'positive',
      generation_expires_at: active.generation_expires_at,
      staged_generation: next.generation,
      staged_expires_at: staged.staged_expires_at,
    })
    await expect(advance(unknown, { type: 'promote' })).rejects.toBeInstanceOf(
      BookingDomainConflict,
    )
    const promoted = await advance(renewed, { type: 'promote' })
    expect(promoted).toMatchObject({
      generation: next.generation,
      challenge_digest: next.challengeDigest,
      staged_generation: null,
      staged_digest: null,
      staged_expires_at: null,
    })
    const suspended = await advance(promoted, { type: 'failed' })
    expect(suspended.state).toBe('suspended')
    await expect(advance(suspended, { type: 'verify' })).rejects.toBeInstanceOf(
      BookingDomainConflict,
    )
    const replacement = await rotate(suspended)
    await expect(advance(replacement, { type: 'promote' })).resolves.toMatchObject({
      state: 'verified',
      generation: replacement.staged_generation,
    })
  })

  it('rejects late initial verification and promotion after the staged or current proof lapses', async () => {
    const owner = await organization()
    const past = sql<Date>`clock_timestamp() - interval '1 minute'`
    const expired = await db
      .insertInto('booking_domains')
      .values({
        organization_id: owner,
        name: 'late.example.org',
        generation: randomUUID(),
        challenge_digest: challenge().challengeDigest,
        challenge_expires_at: past,
        next_check_at: past,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    await expect(advance(expired, { type: 'verify' })).rejects.toBeInstanceOf(BookingDomainConflict)
    const verified = await advance(await rotate(expired), { type: 'verify' })
    const staged = await rotate(verified)
    // Move the deadlines on the database clock; pass the new revision each time.
    const lapse = (column: 'staged_expires_at' | 'proof_expires_at') =>
      db
        .updateTable('booking_domains')
        .set(column, past)
        .set('revision', sql<number>`revision+1`)
        .where('id', '=', staged.id)
        .returningAll()
        .executeTakeFirstOrThrow()
    const late = await lapse('staged_expires_at')
    await expect(advance(late, { type: 'promote' })).rejects.toBeInstanceOf(BookingDomainConflict)
    await rotate(late)
    const lapsed = await lapse('proof_expires_at')
    await expect(advance(lapsed, { type: 'promote' })).rejects.toBeInstanceOf(BookingDomainConflict)
    await expect(advance(lapsed, { type: 'verify' })).rejects.toBeInstanceOf(BookingDomainConflict)
    await expect(
      advance(lapsed, { type: 'activate', notAfter: await certificateExpiry() }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
  })

  it('requires positive DNS evidence and a current certificate to activate', async () => {
    const pending = await create(await organization(), 'tls.example.org')
    const verified = await advance(pending, { type: 'verify' })
    await expect(
      advance(verified, { type: 'activate', notAfter: new Date(0) }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    const uncertain = await advance(verified, { type: 'unknown' })
    await expect(
      advance(uncertain, { type: 'activate', notAfter: await certificateExpiry() }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    expect(await read(verified.id)).toEqual(uncertain)
  })

  it('frees the organization slot on retirement, but keeps the name exclusive through quarantine', async () => {
    const owner = await organization()
    const name = 'retire.example.org'
    const pending = await create(await organization(), name)
    const verified = await advance(await create(owner, name), { type: 'verify' })
    const retiring = await advance(verified, { type: 'retire' })
    await expect(create(owner, 'new.example.org')).resolves.toMatchObject({ state: 'pending' })
    await expect(
      advance(retiring, { type: 'release', cleanupComplete: true }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    await expect(advance(pending, { type: 'verify' })).rejects.toBeInstanceOf(BookingDomainConflict)
    await advance(pending, { type: 'release' })
    expect(await read(pending.id)).toBeUndefined()
    expect(await read(retiring.id)).toEqual(retiring)
  })

  it('discards pending attempts, freezes held names and removes tenant data without reopening a purged name', async () => {
    const owner = await organization()
    const applicant = await organization()
    const name = 'purge.example.org'
    const old = await advance(await create(owner, 'old.example.org'), { type: 'verify' })
    const retired = await advance(old, { type: 'retire' })
    const verified = await advance(await create(owner, name), { type: 'verify' })
    const staged = await rotate(
      await advance(verified, { type: 'activate', notAfter: await certificateExpiry() }),
    )
    const pending = await create(applicant, name)
    const other = await create(await organization(), name)
    const generation = randomUUID()
    for (const id of [owner, applicant]) {
      await fixture.pool.query(
        `WITH request AS (
           INSERT INTO deletion_requests(generation,scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
           VALUES ($1,'organization',$2,$3,now()-interval '700 hours',now()-interval '28 hours',now()+interval '20 hours')
           RETURNING scope,subject_id,generation
         ) INSERT INTO deletion_barriers SELECT * FROM request`,
        [id === owner ? generation : randomUUID(), id, randomUUID()],
      )
    }
    expect(await read(pending.id)).toBeUndefined()
    await expect(create(applicant, name)).rejects.toBeInstanceOf(BookingDomainConflict)
    const frozen = await read(staged.id)
    if (!frozen) throw new Error('Lost held name')
    expect(frozen).toMatchObject({
      state: 'suspended',
      challenge_digest: null,
      staged_digest: null,
      tls_not_after: null,
    })
    await expect(rotate(frozen)).rejects.toBeInstanceOf(BookingDomainConflict)
    await expect(advance(other, { type: 'verify' })).rejects.toBeInstanceOf(BookingDomainConflict)
    await fixture.pool.query("UPDATE deletion_requests SET state='purging' WHERE generation=$1", [
      generation,
    ])
    await db.transaction().execute((trx) =>
      eraseRoots(trx, {
        generation,
        scope: 'organization',
        organizationId: owner,
        userId: null,
        email: null,
      }),
    )
    const detached = await read(staged.id)
    if (!detached) throw new Error('Lost quarantine record')
    expect(detached).toMatchObject({
      name,
      state: 'retiring',
      organization_id: null,
      challenge_digest: null,
      staged_digest: null,
      tls_not_after: null,
      quarantine_until: expect.any(Date),
    })
    await expect(
      db
        .transaction()
        .execute((trx) =>
          advanceBookingDomain(
            trx,
            { ...expected(staged), organizationId: null, revision: detached.revision },
            { type: 'release', cleanupComplete: true },
          ),
        ),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    expect(await read(retired.id)).toMatchObject({
      state: 'retiring',
      organization_id: null,
      retired_at: retired.retired_at,
      quarantine_until: retired.quarantine_until,
      challenge_digest: null,
    })
    await expect(advance(other, { type: 'verify' })).rejects.toBeInstanceOf(BookingDomainConflict)
  })
})
