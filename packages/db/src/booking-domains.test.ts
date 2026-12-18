import { randomBytes, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  acquireBookingDomainIssuance,
  advanceBookingDomain,
  BookingDomainConflict,
  closeBookingDomainIssuance,
  createBookingDomain,
  invalidateRestoredBookingDomains,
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
    db.transaction().execute((trx) =>
      advanceBookingDomain(
        trx,
        {
          id: claim.id,
          revision: claim.revision,
          generation: claim.generation,
          organizationId: claim.organization_id,
        },
        action,
      ),
    )
  const budget = { secret: randomUUID(), account: 'primary', registrableDomain: 'example.org' }
  const acquire = (claim: Claim) =>
    db.transaction().execute((trx) => acquireBookingDomainIssuance(trx, expected(claim), budget))
  async function leaseToken(claim: Claim) {
    const lease = await acquire(claim)
    if (!lease) throw new Error('Expected an issuance lease')
    return lease.token
  }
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
    const active = await advance(verified, {
      type: 'activate',
      token: await leaseToken(verified),
      notAfter,
    })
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
      advance(lapsed, {
        type: 'activate',
        token: randomUUID(),
        notAfter: await certificateExpiry(),
      }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
  })

  it('requires positive DNS evidence and a current certificate to activate', async () => {
    const pending = await create(await organization(), 'tls.example.org')
    const verified = await advance(pending, { type: 'verify' })
    await expect(
      advance(verified, {
        type: 'activate',
        token: await leaseToken(verified),
        notAfter: new Date(0),
      }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    const uncertain = await advance(verified, { type: 'unknown' })
    await expect(
      advance(uncertain, {
        type: 'activate',
        token: randomUUID(),
        notAfter: await certificateExpiry(),
      }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    expect(await read(verified.id)).toEqual(uncertain)
  })

  it('coalesces issuance, fences expired attempts and closes failures without a refund', async () => {
    const pending = await create(await organization(), 'lease.example.org')
    await expect(acquire(pending)).rejects.toBeInstanceOf(BookingDomainConflict)
    const claim = await advance(pending, { type: 'verify' })
    await expect(
      acquire({ ...claim, organization_id: await organization() }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    const leases = await Promise.all([acquire(claim), acquire(claim)])
    expect(leases.filter(Boolean)).toHaveLength(1)
    const first = leases[0] ?? leases[1]
    if (!first) throw new Error('Expected one lease')
    expect(first.expires_at.getTime() - first.started_at.getTime()).toBe(300_000)
    const close = (token: string) =>
      db.transaction().execute((trx) => closeBookingDomainIssuance(trx, expected(claim), token))
    const notAfter = await certificateExpiry()
    const stale = () => advance(claim, { type: 'activate', token: first.token, notAfter })
    // Recreate the same immutable window in the past, without a wall-clock sleep.
    await sql`WITH previous AS (DELETE FROM booking_domain_issuance WHERE claim_id=${claim.id} RETURNING *)
      INSERT INTO booking_domain_issuance (claim_id,generation,revision,token,started_at,expires_at)
      SELECT claim_id,generation,revision,token,started_at-interval '5 minutes',expires_at-interval '5 minutes'
      FROM previous`.execute(db)
    await expect(stale()).rejects.toBeInstanceOf(BookingDomainConflict)
    await expect(close(first.token)).rejects.toBeInstanceOf(BookingDomainConflict)
    const next = await leaseToken(claim)
    expect(next).not.toEqual(first.token)
    await expect(stale()).rejects.toBeInstanceOf(BookingDomainConflict)
    await expect(close(first.token)).rejects.toBeInstanceOf(BookingDomainConflict)
    await close(next)
    await expect(acquire(claim)).resolves.toBeNull()
    await expect(
      advance(claim, { type: 'activate', token: next, notAfter }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    expect(await read(claim.id)).toEqual(claim)
  })

  it('fences a lease committed outside a claim updater’s repeatable-read snapshot', async () => {
    const verified = await advance(await create(await organization(), 'snapshot.example.org'), {
      type: 'verify',
    })
    const { staged, token } = await db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await trx
          .selectFrom('booking_domains')
          .select('revision')
          .where('id', '=', verified.id)
          .execute()
        // A different connection inserts a lease after this snapshot. Updating
        // the claim cannot see the new row to cancel it in the trigger.
        const token = await leaseToken(verified)
        const staged = await rotateBookingDomain(trx, expected(verified), challenge())
        return { staged, token }
      })
    await expect(
      advance(staged, { type: 'activate', token, notAfter: await certificateExpiry() }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    await expect(
      db.transaction().execute((trx) => closeBookingDomainIssuance(trx, expected(staged), token)),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    expect(await leaseToken(staged)).not.toBe(token)
  })

  it('bounds issuance by proof and TLS deadlines and cancels stale versions', async () => {
    const verified = await advance(await create(await organization(), 'bound.example.org'), {
      type: 'verify',
    })
    const shortened = await db
      .updateTable('booking_domains')
      .set({
        proof_expires_at: sql<Date>`statement_timestamp()+interval '3 minutes'`,
        revision: verified.revision + 1,
      })
      .where('id', '=', verified.id)
      .returningAll()
      .executeTakeFirstOrThrow()
    const first = await acquire(shortened)
    expect(first?.expires_at).toEqual(shortened.proof_expires_at)
    const staged = await rotate(shortened)
    const promoted = await advance(staged, { type: 'promote' })
    if (!first) throw new Error('Missing lease')
    const { notAfter } = await db
      .selectNoFrom(sql<Date>`statement_timestamp()+interval '2 minutes'`.as('notAfter'))
      .executeTakeFirstOrThrow()
    await expect(
      advance(promoted, { type: 'activate', token: first.token, notAfter }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    const active = await advance(promoted, {
      type: 'activate',
      token: await leaseToken(promoted),
      notAfter,
    })
    // Renewal has separate capacity even after the two initial attempts.
    expect((await acquire(active))?.expires_at).toEqual(notAfter)
    const unknown = await advance(active, { type: 'unknown' })
    await expect(acquire(unknown)).rejects.toBeInstanceOf(BookingDomainConflict)
    expect(
      await db
        .selectFrom('booking_domain_issuance')
        .selectAll()
        .where('claim_id', '=', active.id)
        .execute(),
    ).toEqual([])
  })

  it('frees the organization slot on retirement, but keeps the name exclusive through quarantine', async () => {
    const owner = await organization()
    const name = 'retire.example.org'
    const pending = await create(await organization(), name)
    const verified = await advance(await create(owner, name), { type: 'verify' })
    const retiring = await advance(verified, { type: 'retire' })
    await expect(create(owner, 'new.example.org')).resolves.toMatchObject({ state: 'pending' })
    await expect(advance(retiring, { type: 'release' })).rejects.toBeInstanceOf(
      BookingDomainConflict,
    )
    await expect(advance(pending, { type: 'verify' })).rejects.toBeInstanceOf(BookingDomainConflict)
    await advance(pending, { type: 'release' })
    expect(await read(pending.id)).toBeUndefined()
    expect(await read(retiring.id)).toEqual(retiring)
    const cleaned = await advance(retiring, { type: 'cleanup' })
    expect(cleaned.cleanup_completed_at).toBeInstanceOf(Date)
    await expect(advance(cleaned, { type: 'release' })).rejects.toBeInstanceOf(
      BookingDomainConflict,
    )
  })

  it('discards pending attempts, freezes held names and removes tenant data without reopening a purged name', async () => {
    const owner = await organization()
    const applicant = await organization()
    const name = 'purge.example.org'
    const old = await advance(await create(owner, 'old.example.org'), { type: 'verify' })
    const retired = await advance(old, { type: 'retire' })
    const verified = await advance(await create(owner, name), { type: 'verify' })
    const staged = await rotate(
      await advance(verified, {
        type: 'activate',
        token: await leaseToken(verified),
        notAfter: await certificateExpiry(),
      }),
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
            { type: 'release' },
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

  it('serializes reuse with the detached hold until cleanup and release commit', async () => {
    const owner = await organization()
    const name = 'reuse.example.org'
    const verified = await advance(await create(owner, name), { type: 'verify' })
    await leaseToken(verified)
    const quotas = () =>
      db.selectFrom('booking_domain_quotas').selectAll().orderBy('subject_hash').execute()
    const before = await quotas()
    await db.deleteFrom('auth.organization').where('id', '=', owner).execute()
    const hold = await read(verified.id)
    if (!hold) throw new Error('Missing hold')
    expect(hold.organization_id).toBeNull()
    expect(JSON.stringify([hold, ...(await quotas())])).not.toContain(owner)
    expect(await quotas()).toEqual(before)
    expect(
      await db
        .selectFrom('booking_domain_issuance')
        .selectAll()
        .where('claim_id', '=', hold.id)
        .execute(),
    ).toEqual([])
    // Age the fixture through quarantine. Keep release and cleanup guards enabled.
    await db.transaction().execute(async (trx) => {
      await sql`ALTER TABLE booking_domains DISABLE TRIGGER booking_domains_guard`.execute(trx)
      await sql`UPDATE booking_domains SET retired_at=now()-interval '168 hours', quarantine_until=now()
         WHERE id=${hold.id}`.execute(trx)
      await sql`ALTER TABLE booking_domains ENABLE TRIGGER booking_domains_guard`.execute(trx)
    })
    await expect(advance(hold, { type: 'release' })).rejects.toBeInstanceOf(BookingDomainConflict)
    await expect(
      advance({ ...hold, generation: randomUUID() }, { type: 'cleanup' }),
    ).rejects.toBeInstanceOf(BookingDomainConflict)
    const cleaned = await advance(hold, { type: 'cleanup' })
    await db.transaction().execute(invalidateRestoredBookingDomains)
    const restored = await read(hold.id)
    if (!restored) throw new Error('Lost restored hold')
    expect(restored.cleanup_completed_at).toBeNull()
    expect(restored.quarantine_until).toEqual(cleaned.quarantine_until)
    expect(await quotas()).toEqual(before)
    await expect(advance(cleaned, { type: 'release' })).rejects.toBeInstanceOf(
      BookingDomainConflict,
    )
    const ready = await advance(restored, { type: 'cleanup' })
    const pending = await create(await organization(), name)
    // A concurrent verifier must wait on the uncommitted release. Rollback
    // leaves the old reservation intact, even with a completed cleanup.
    const release = {
      id: ready.id,
      generation: ready.generation,
      revision: ready.revision,
      organizationId: null,
    }
    const rollback = new Error('roll back release')
    await expect(
      db.transaction().execute(async (trx) => {
        await advanceBookingDomain(trx, release, { type: 'release' })
        await expect(
          db.transaction().execute(async (contender) => {
            await sql`SET LOCAL lock_timeout='150ms'`.execute(contender)
            await advanceBookingDomain(contender, expected(pending), { type: 'verify' })
          }),
        ).rejects.toMatchObject({ code: '55P03' })
        throw rollback
      }),
    ).rejects.toBe(rollback)
    await expect(advance(pending, { type: 'verify' })).rejects.toBeInstanceOf(BookingDomainConflict)
    await advance(ready, { type: 'release' })
    const newOwner = await advance(pending, { type: 'verify' })
    expect(newOwner.generation).not.toEqual(verified.generation)
    await expect(advance(ready, { type: 'cleanup' })).rejects.toBeInstanceOf(BookingDomainConflict)
    expect(await read(newOwner.id)).toEqual(newOwner)
  })
})
