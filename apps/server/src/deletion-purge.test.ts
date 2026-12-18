import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type Db } from '@hourmere/db'
import {
  acquireBookingDomainIssuance,
  advanceBookingDomain,
  createBookingDomain,
  rotateBookingDomain,
} from '@hourmere/db/booking-domains'
import { configureEntitlements, enableCloudEntitlements } from '@hourmere/db/entitlements'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { queuedSignInEmail } from '@hourmere/notifications'
import { runPaymentRefunds } from '@hourmere/scheduling'
import { createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { PgBoss } from 'pg-boss'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deletionStatus, prepareAccountLockout } from './account-deletion.ts'
import { readExclusions } from './deletion-exclusions.ts'
import {
  checkPurgeDeadlines,
  claimPurge,
  drainPurge,
  type PurgeDeps,
  purgeBatch,
  resumePurge,
  scanPurges,
} from './deletion-purge.ts'
import { deletionPurgeJobs } from './deletion-purge-job.ts'
import { replayExclusions } from './deletion-replay-cli.ts'

describe.skipIf(!process.env.DATABASE_URL)('deletion purge', () => {
  let database: TestDatabase, db: Db, directory: string, deps: PurgeDeps
  const alert = vi.fn()
  beforeAll(async () => {
    database = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(database.pool)
  })
  afterAll(async () => {
    await database?.drop()
  })
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'hourmere-exclusions-'))
    alert.mockClear()
    configureEntitlements(db)
    deps = {
      db,
      alert,
      enabled: true,
      secret: randomUUID(),
      directory,
      publicUrl: 'https://purge.example.test',
    }
  })
  afterEach(async () => {
    await database.pool.query(
      'DELETE FROM deletion_barriers; DELETE FROM deletion_work; DELETE FROM deletion_requests; DELETE FROM deletion_events',
    )
    if (directory) {
      for (const name of await readdir(directory)) await unlink(join(directory, name))
      await rmdir(directory)
    }
  })

  async function pending(team = false) {
    const user = await createTestUser(db)
    const org = team
      ? (await createTestTeam(db, [{ user, role: 'owner' }])).as(user).organization
      : user.principal.organization
    const request = await db
      .insertInto('deletion_requests')
      .values({
        scope: team ? 'organization' : 'account',
        subject_id: team ? org.id : user.id,
        requested_by: user.id,
        requested_at: sql`now()`,
        cancel_before: sql`now()+interval '672 hours'`,
        purge_before: sql`now()+interval '720 hours'`,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    const { generation, receipt } = request
    await db
      .insertInto('deletion_barriers')
      .values([
        { scope: 'organization', subject_id: org.id, generation },
        ...(team ? [] : [{ scope: 'account', subject_id: user.id, generation }]),
      ])
      .execute()
    await db
      .insertInto('deletion_work')
      .values({ generation, kind: 'purge', target_id: request.subject_id })
      .execute()
    const age = async (hours = 672) => {
      await sql`UPDATE deletion_requests SET requested_at=t,cancel_before=t+interval '672 hours',purge_before=t+interval '720 hours'
        FROM (SELECT date_trunc('milliseconds',clock_timestamp())-make_interval(hours=>${hours}) AS t) a WHERE generation=${generation}`.execute(
        db,
      )
    }
    const status = () =>
      db
        .selectFrom('deletion_requests')
        .selectAll()
        .where('generation', '=', generation)
        .executeTakeFirstOrThrow()
    const cancel = () =>
      prepareAccountLockout(
        { ...deps, queue: { enqueue: async () => randomUUID() }, notify: async () => {} },
        { action: 'cancel', userId: user.id, mailbox: user.email, target: receipt },
      )
    return { user, org, generation, receipt, age, status, cancel }
  }
  async function acquire(generation: string) {
    const lease = await claimPurge(deps, generation)
    if (!lease) throw new Error('Expected a lease')
    return lease
  }
  it('keeps early work cancellable and rechecks the cutoff when cancellation and claim race', async () => {
    const first = await pending()
    expect(await claimPurge(deps, first.generation)).toBeUndefined()
    const cancelled = await (await first.cancel()).confirm('verified-lockout', first.receipt)
    expect(cancelled.state).toBe('cancelled')
    await first.age(721)
    expect(await claimPurge(deps, first.generation)).toBeUndefined()
    const second = await pending()
    const approval = await second.cancel()
    await second.age()
    const [attempt, worker] = await Promise.allSettled([
      approval.confirm('verified-lockout', second.receipt),
      claimPurge(deps, second.generation),
    ])
    expect(attempt.status).toBe('rejected')
    if (worker.status !== 'fulfilled' || !worker.value) await acquire(second.generation)
    expect((await second.status()).state).toBe('purging')
    expect(await readExclusions(deps)).toHaveLength(1)
  })

  it('fences two workers by generation and current lease and resumes a crashed child batch', async () => {
    const { generation, org, user, status, age, receipt } = await pending()
    await age()
    await sql`INSERT INTO bookings(organization_id,title,start_at,end_at,source)
      SELECT ${org.id},'Private',now(),now()+interval '1 hour','web' FROM generate_series(1,125)`.execute(
      db,
    )
    await db
      .insertInto('deletion_work')
      .values([
        {
          generation,
          kind: 'provider_cleanup',
          target_id: randomUUID(),
          payload: { outcome: 'unresolved' },
        },
        {
          generation,
          kind: 'booking_cancelled',
          target_id: randomUUID(),
          payload: { outcome: 'delivery_failed' },
        },
      ])
      .execute()
    const claims = await Promise.all([claimPurge(deps, generation), claimPurge(deps, generation)])
    expect(claims.filter(Boolean)).toHaveLength(1)
    const first = claims[0] ?? claims[1]
    if (!first) throw new Error('Missing claim')
    for (let i = 0; i < 10 && (await status()).purge_phase !== 'erase:bookings'; i++)
      await purgeBatch(deps, first)
    const checkpoint = await status()
    expect(checkpoint.purge_cursor).toBeTruthy()
    expect(checkpoint.purge_phase).toBe('erase:bookings')
    await database.pool.query(`CREATE FUNCTION fail_batch() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated crash'; END $$;
      CREATE TRIGGER fail_batch BEFORE DELETE ON bookings FOR EACH ROW EXECUTE FUNCTION fail_batch()`)
    await expect(purgeBatch(deps, first)).rejects.toThrow('simulated crash')
    expect(await status()).toEqual(checkpoint)
    await database.pool.query('DROP TRIGGER fail_batch ON bookings')
    expect(await resumePurge(db, receipt)).toBe(false)
    await sql`UPDATE deletion_requests SET lease_until=clock_timestamp() WHERE generation=${generation}`.execute(
      db,
    )
    const second = await acquire(generation)
    expect(second.token).not.toBe(first.token)
    expect((await status()).purge_cursor).toBe(checkpoint.purge_cursor)
    expect(await purgeBatch(deps, first)).toBe('stale')
    expect(await purgeBatch(deps, { ...second, generation: randomUUID() })).toBe('stale')
    expect(await drainPurge(deps, second)).toBe('complete')
    expect(await purgeBatch(deps, second)).toBe('stale')
    expect(await status()).toMatchObject({
      state: 'purged',
      subject_id: '',
      requested_by: '',
      purge_cursor: null,
      purge_lease: null,
    })
    expect(await deletionStatus(db, receipt)).toMatchObject({
      unresolvedExternalCopies: 1,
      failedCancellationNotices: 1,
    })
    expect((await sql`SELECT FROM auth."user" WHERE id=${user.id}`.execute(db)).rows).toHaveLength(
      0,
    )
    expect((await sql`SELECT FROM bookings`.execute(db)).rows).toHaveLength(0)
    expect(
      (await sql`SELECT FROM deletion_events WHERE action='complete'`.execute(db)).rows,
    ).toHaveLength(1)
    expect(await readExclusions(deps)).toHaveLength(1)
  })

  it('rolls back root deletion on residue, alerts, rewinds and finishes on retry', async () => {
    const { generation, receipt, age, status, user } = await pending()
    await age()
    const lease = await acquire(generation)
    for (let i = 0; i < 10 && (await status()).purge_phase !== 'roots'; i++)
      await purgeBatch(deps, lease)
    expect((await status()).purge_phase).toBe('roots')
    await sql`INSERT INTO mail_suppressions(recipient,reason,suppressed_at) VALUES (${user.email},'mail_complaint',now())`.execute(
      db,
    )
    expect(await drainPurge(deps, lease)).toBe('residue')
    expect(alert).toHaveBeenCalledWith('residue', expect.any(String))
    expect((await status()).state).toBe('purging')
    expect((await sql`SELECT FROM auth."user" WHERE id=${user.id}`.execute(db)).rows).toHaveLength(
      1,
    )
    expect(await resumePurge(db, receipt)).toBe(true)
    await scanPurges(deps, new AbortController().signal)
    expect((await status()).state).toBe('purged')
    expect((await sql`SELECT FROM erased_mail_suppressions`.execute(db)).rows).toHaveLength(1)
  })

  it('alerts separately on every overdue request even if locked, unclaimed or stalled, and defaults off', async () => {
    const one = await pending(),
      two = await pending(true),
      stalled = await pending()
    await one.age(720)
    await two.age(721)
    await stalled.age(673)
    const off = { ...deps, enabled: false }
    expect(deletionPurgeJobs(off, null).every((job) => !job.schedule)).toBe(true)
    await scanPurges(off, new AbortController().signal)
    await checkPurgeDeadlines(off)
    expect(alert).not.toHaveBeenCalled()
    expect((await one.status()).state).toBe('pending')
    await db.transaction().execute(async (trx) => {
      await trx.selectFrom('deletion_requests').select('receipt').forUpdate().execute()
      await checkPurgeDeadlines(deps)
      expect(await claimPurge(deps, two.generation)).toBeUndefined()
    })
    expect(alert.mock.calls.map((c) => c[0]).sort()).toEqual(['overdue', 'overdue', 'stalled'])
    expect(new Set(alert.mock.calls.map((c) => c[1])).size).toBe(3)
    expect(JSON.stringify(alert.mock.calls)).not.toContain(one.receipt)
    await scanPurges({ ...deps, directory: undefined }, new AbortController().signal)
    expect((await one.status()).state).toBe('pending')
    expect(alert).toHaveBeenCalledWith('failed', expect.any(String))
  })

  it('releases the folded slug only at completion, preserving earlier rename holds and other accounts', async () => {
    const { org, user, age, generation } = await pending(true)
    await age()
    await sql`INSERT INTO team_slug_reservations(slug,organization_id,expires_at)
      VALUES ('older-team',${org.id},now()+interval '1 day')`.execute(db)
    const lease = await acquire(generation)
    const reuse = (slug: string) =>
      db
        .insertInto('auth.organization')
        .values({ name: 'Another team', slug, createdAt: sql`now()` })
        .execute()
    await expect(reuse(org.slug.toUpperCase())).rejects.toMatchObject({ code: '23505' })
    expect(await drainPurge(deps, lease)).toBe('complete')
    await expect(reuse(org.slug.toUpperCase())).resolves.toBeDefined()
    await expect(reuse('OLDER-TEAM')).rejects.toMatchObject({ constraint: 'team_slug_reserved' })
    expect((await sql`SELECT FROM auth."user" WHERE id=${user.id}`.execute(db)).rows).toHaveLength(
      1,
    )
  })

  it('fences all restored booking domains only after authenticating the complete inventory', async () => {
    const { generation, receipt, org, user, age } = await pending(true)
    await age()
    await acquire(generation)
    // Reconstruct a pre-request dump. Only the team is in the sealed inventory.
    await database.pool.query(
      'DELETE FROM deletion_barriers; DELETE FROM deletion_work; DELETE FROM deletion_requests; DELETE FROM deletion_events',
    )
    const challenge = () => ({
      generation: randomUUID(),
      challengeDigest: randomBytes(32).toString('hex'),
    })
    const verify = (organizationId: string, name: string) =>
      db.transaction().execute(async (trx) => {
        const claim = await createBookingDomain(trx, { organizationId, name, ...challenge() })
        const verified = await advanceBookingDomain(
          trx,
          { ...claim, organizationId },
          { type: 'verify' },
        )
        return {
          organizationId,
          id: verified.id,
          generation: verified.generation,
          revision: verified.revision,
        }
      })
    const excluded = await verify(org.id, 'excluded.example.org')
    const leased = await verify(user.principal.organization.id, 'leased.example.org')
    const other = await verify(
      (await createTestUser(db)).principal.organization.id,
      'active.example.org',
    )
    const applicant = (await createTestUser(db)).principal.organization.id
    await db.transaction().execute(async (trx) => {
      await createBookingDomain(trx, {
        organizationId: applicant,
        name: 'pending.example.org',
        ...challenge(),
      })
      const { notAfter } = await trx
        .selectNoFrom(sql<Date>`clock_timestamp() + interval '90 days'`.as('notAfter'))
        .executeTakeFirstOrThrow()
      const budget = {
        secret: deps.secret,
        account: 'test',
        registrableDomain: 'example.org',
      }
      const lease = await acquireBookingDomainIssuance(trx, other, budget)
      if (!lease) throw new Error('Expected an issuance lease')
      const active = await advanceBookingDomain(trx, other, {
        type: 'activate',
        notAfter,
        token: lease.token,
      })
      await rotateBookingDomain(trx, { ...other, revision: active.revision }, challenge())
      await acquireBookingDomainIssuance(trx, leased, budget)
    })
    const claims = () => db.selectFrom('booking_domains').selectAll().orderBy('name').execute()
    const leases = () => db.selectFrom('booking_domain_issuance').select('claim_id').execute()
    const before = await claims()
    expect(before).toHaveLength(4)
    const io = { ask: async () => receipt, show: vi.fn() }
    await expect(replayExclusions(deps, { ...io, ask: async () => randomUUID() })).rejects.toThrow(
      'Incorrect receipt',
    )
    expect(await claims()).toEqual(before)
    expect(await leases()).toEqual([{ claim_id: leased.id }])

    await replayExclusions(deps, io)
    expect(await leases()).toEqual([])
    const after = await claims()
    expect(after).toMatchObject([
      {
        id: other.id,
        organization_id: other.organizationId,
        state: 'suspended',
        tls_not_after: null,
        staged_digest: null,
      },
      {
        id: excluded.id,
        organization_id: null,
        state: 'retiring',
        generation: excluded.generation,
        quarantine_until: expect.any(Date),
      },
      { id: leased.id, organization_id: leased.organizationId, state: 'suspended' },
    ])
    for (const claim of after)
      expect(claim).toMatchObject({
        challenge_digest: null,
        proof_expires_at: null,
        last_check_outcome: null,
      })
    await replayExclusions(deps, io)
    expect(await claims()).toEqual(after)
    expect(JSON.stringify(io.show.mock.calls)).not.toContain('example.org')
  })

  it('rebuilds team cancellation from a pre-request dump and leaves the owner active', async () => {
    const { generation, receipt, org, user, age, status } = await pending(true)
    await age()
    await acquire(generation)
    await database.pool.query(
      'DELETE FROM deletion_barriers; DELETE FROM deletion_work; DELETE FROM deletion_requests; DELETE FROM deletion_events',
    )
    const paid = await db
      .insertInto('bookings')
      .values({
        organization_id: org.id,
        title: 'Team meeting',
        payment_hold_expires_at: sql`now()+interval '10 minutes'`,
        payment_reference: 'pi_offline',
        source: 'web',
        start_at: sql`now()+interval '1 day'`,
        end_at: sql`now()+interval '2 days'`,
        required_host_user_ids: [user.id],
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await db
      .insertInto('payment_checkout_attempts')
      .values({
        id: randomUUID(),
        booking_id: paid.id,
        account_id: 'acct_restore',
        mode: 'test',
        amount_minor: 1000,
        currency: 'usd',
        idempotency_key: randomUUID(),
        started_at: new Date(),
        session_id: 'cs_offline',
      })
      .execute()
    await replayExclusions(deps, { ask: async () => receipt, show: vi.fn() })
    const createRefund = vi.fn()
    await runPaymentRefunds(db, { accountId: 'acct_restore', mode: 'test', createRefund })
    expect(createRefund).not.toHaveBeenCalled()
    expect(
      (
        await sql`SELECT state FROM payment_refund_obligations WHERE payment_reference='pi_offline'`.execute(
          db,
        )
      ).rows,
    ).toEqual([{ state: 'failed' }])
    expect((await status()).state).toBe('purged')
    expect(
      (await sql`SELECT FROM bookings WHERE organization_id=${org.id}`.execute(db)).rows,
    ).toHaveLength(0)
    expect((await sql`SELECT FROM auth."user" WHERE id=${user.id}`.execute(db)).rows).toHaveLength(
      1,
    )
  })

  it('authenticates the external list and replays an older database and queues without sending or affecting another subject', async () => {
    const { generation, user, org, age, receipt, status } = await pending()
    await age()
    await acquire(generation)
    const entry = join(directory, `${receipt}.excluded`)
    const sealed = await readFile(entry)
    expect(sealed.includes(Buffer.from(user.id))).toBe(false)
    // Model the request tables as they were in a dump before T.
    await database.pool.query(
      'DELETE FROM deletion_barriers;DELETE FROM deletion_work;DELETE FROM deletion_requests;DELETE FROM deletion_events',
    )
    const other = await createTestUser(db)
    const team = (
      await createTestTeam(db, [
        { user: other, role: 'owner' },
        { user, role: 'member' },
      ])
    ).as(other).organization
    const meeting = await db
      .insertInto('bookings')
      .values({
        organization_id: team.id,
        title: 'Surviving meeting',
        source: 'web',
        start_at: sql`now()+interval '1 day'`,
        end_at: sql`now()+interval '2 days'`,
        required_host_user_ids: [user.id],
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    for (const email of [user.email, other.email]) {
      const token = randomUUID()
      await db
        .insertInto('auth.verification')
        .values({
          identifier: `magic-link:${createHash('sha256').update(token).digest('base64url')}`,
          value: JSON.stringify({ type: 'magic-link', email }),
          expiresAt: new Date(Date.now() + 900000),
        })
        .execute()
      await queuedSignInEmail(
        { enqueue: async () => randomUUID() },
        deps,
      )({ email, url: `${deps.publicUrl}/sign-in/confirm#token=${token}` })
    }
    expect((await sql`SELECT FROM sign_in_emails`.execute(db)).rows).toHaveLength(2)
    const boss = new PgBoss({
      connectionString: database.url,
      max: 2,
      schedule: false,
      supervise: false,
    })
    try {
      await boss.start()
      await boss.createQueue('restored')
      await boss.send('restored', { organizationId: org.id })
      await boss.send('restored', { organizationId: other.principal.organization.id })
    } finally {
      await boss.stop()
    }
    const io = { ask: async () => receipt, show: vi.fn() }
    enableCloudEntitlements(db)
    const safety = () =>
      sql`SELECT suspended, generation FROM host_mail_scopes
      WHERE organization_id IS NULL`.execute(db)
    await sql`INSERT INTO host_mail_blocks(organization_id, mailbox_hash)
      VALUES (${team.id}, decode(repeat('01',32),'hex'))`.execute(db)
    await expect(
      replayExclusions(deps, { ...io, ask: async () => `${receipt} ` }),
    ).rejects.toThrow()
    await writeFile(entry, sealed.subarray(1))
    await expect(replayExclusions(deps, io)).rejects.toThrow()
    expect((await safety()).rows).toEqual([{ suspended: false, generation: 1 }])
    await writeFile(entry, sealed)
    expect((await sql`SELECT FROM auth."user" WHERE id=${user.id}`.execute(db)).rows).toHaveLength(
      1,
    )
    await database.pool.query(`CREATE FUNCTION suppress_outbox_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RETURN NULL; END $$;
      CREATE TRIGGER suppress_outbox_delete BEFORE DELETE ON sign_in_emails FOR EACH ROW EXECUTE FUNCTION suppress_outbox_delete()`)
    await expect(replayExclusions(deps, io)).rejects.toThrow('Replay incomplete')
    expect((await safety()).rows).toEqual([{ suspended: true, generation: 2 }])
    expect((await status()).state).toBe('purging')
    await database.pool.query('DROP TRIGGER suppress_outbox_delete ON sign_in_emails')
    await replayExclusions(deps, io)
    await replayExclusions(deps, io)
    expect((await safety()).rows).toEqual([{ suspended: true, generation: 2 }])
    expect(
      (
        await sql`SELECT event,actor,j.generation FROM host_mail_journal j
      JOIN host_mail_scopes s ON s.id=j.scope_id WHERE s.organization_id IS NULL
      AND j.reason='restore_replay'`.execute(db)
      ).rows,
    ).toEqual([{ event: 'suspend', actor: 'operator', generation: 2 }])
    expect(
      (await sql`SELECT FROM host_mail_blocks WHERE organization_id=${team.id}`.execute(db)).rows,
    ).toHaveLength(1)
    expect((await status()).state).toBe('purged')
    expect((await sql`SELECT FROM sign_in_emails`.execute(db)).rows).toHaveLength(1)
    expect(
      await db
        .selectFrom('bookings')
        .select(['status', 'required_host_user_ids'])
        .where('id', '=', meeting.id)
        .executeTakeFirst(),
    ).toEqual({
      status: 'cancelled',
      required_host_user_ids: ['00000000-0000-0000-0000-000000000000'],
    })
    expect((await sql`SELECT data FROM pgboss.job WHERE name='restored'`.execute(db)).rows).toEqual(
      [{ data: { organizationId: other.principal.organization.id } }],
    )
    expect(
      (await sql`SELECT id FROM auth."user" WHERE id IN (${user.id},${other.id})`.execute(db)).rows,
    ).toEqual([{ id: other.id }])
    expect(JSON.stringify(io.show.mock.calls)).not.toContain(user.id)
  })
})
