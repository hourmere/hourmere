import { randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createJobs } from '@hourmere/jobs'
import { createFixtures, createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { lockAccountForPurge } from './account-deletion.ts'
import { runDeletionOperator } from './deletion-operator-cli.ts'

const secret = randomUUID()
const verified = 'verified-lockout'

describe.skipIf(!process.env.DATABASE_URL)('local deletion operator', () => {
  let owned: TestDatabase, db: Db
  beforeAll(async () => {
    owned = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(owned.pool)
    const jobs = createJobs({
      connectionString: owned.url,
      definitions: [],
      work: false,
      migrate: true,
      maxConnections: 2,
    })
    try {
      await jobs.start()
    } finally {
      await jobs.stop()
    }
  })
  afterAll(async () => {
    await owned?.drop()
  })

  async function pendingReceipt(subject: string) {
    return (
      await db
        .selectFrom('deletion_requests')
        .select('receipt')
        .where('subject_id', '=', subject)
        .where('state', '=', 'pending')
        .executeTakeFirstOrThrow()
    ).receipt
  }

  async function run(command: string, answers: string[], beforeConfirm?: () => Promise<void>) {
    const shown: object[] = []
    let index = 0
    const exit = await runDeletionOperator(
      [command],
      { DATABASE_URL: owned.url, BETTER_AUTH_SECRET: secret, ACCOUNT_DELETION_ENABLED: 'true' },
      {
        async ask() {
          if (index === 2) await beforeConfirm?.()
          const value = answers[index++]
          if (value === undefined) throw new Error('Unexpected prompt')
          return value
        },
        show(value) {
          shown.push(value)
        },
      },
    )
    expect(JSON.stringify(shown)).not.toContain(secret)
    return {
      exit,
      shown,
      last: shown.at(-1) as { state: string; remaining?: number } | undefined,
    }
  }

  it('refuses disabled instances, any flags and direct purge commands', async () => {
    const env = { DATABASE_URL: owned.url, BETTER_AUTH_SECRET: secret }
    const io = { ask: vi.fn(), show: vi.fn() }
    expect(await runDeletionOperator(['inspect'], env, io)).toBe(1)
    for (const args of [['resume', '--force'], ['purge'], ['cancel', '--override-deadline']]) {
      expect(
        await runDeletionOperator(args, { ...env, ACCOUNT_DELETION_ENABLED: 'true' }, io),
      ).toBe(1)
    }
    expect(io.ask).not.toHaveBeenCalled()
    expect(io.show).not.toHaveBeenCalled()
  })

  it('requires verified identity, lockout attestation and exact confirmation, audits safely and enqueues real cancellations', async () => {
    const owner = await createTestUser(db),
      stranger = await createTestUser(db)
    const { id, slug } = owner.principal.organization
    const booking = await createFixtures(db).booking(
      id,
      [owner.id],
      '2050-04-01T09:00Z',
      '2050-04-01T10:00Z',
    )
    for (const answers of [
      [slug, stranger.email, verified, slug],
      [slug, owner.email, '', slug],
      [slug, owner.email, verified, `${slug} `],
    ]) {
      expect((await run('initiate-account', answers)).exit).toBe(1)
    }
    expect(
      await db
        .selectFrom('deletion_barriers')
        .select('subject_id')
        .where('subject_id', '=', owner.id)
        .execute(),
    ).toHaveLength(0)
    const start = await run('initiate-account', [slug, owner.email, verified, slug])
    expect(start.exit).toBe(0)
    expect(start.last?.state).toBe('pending')
    const receipt = await pendingReceipt(owner.id)
    expect(
      (
        await db
          .selectFrom('bookings')
          .select('status')
          .where('id', '=', booking)
          .executeTakeFirstOrThrow()
      ).status,
    ).toBe('cancelled')
    expect(
      (
        await sql`SELECT FROM pgboss.job WHERE name='booking-notification' AND data->>'bookingId'=${booking} AND data ? 'deletionGeneration'`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(1)
    const inspect = await run('inspect', [receipt])
    expect(inspect.last).toMatchObject({ scope: 'account', state: 'pending' })
    const dry = await run('dry-run', [receipt])
    expect(dry.exit).toBe(0)
    expect(dry.last?.remaining).toBeGreaterThan(0)
    expect((await run('retry', [receipt, receipt])).exit).toBe(1)
    expect((await run('cancel', [receipt, stranger.email, verified, receipt])).exit).toBe(1)
    expect((await run('cancel', [receipt, owner.email, verified, randomUUID()])).exit).toBe(1)
    const cancel = await run('cancel', [receipt, owner.email, verified, receipt])
    expect(cancel.last).toMatchObject({ state: 'cancelled' })
    expect((await run('resume', [receipt, receipt])).exit).toBe(1)
    const events = await db
      .selectFrom('deletion_events')
      .selectAll()
      .where('receipt', '=', receipt)
      .orderBy('occurred_at')
      .execute()
    expect(events.map((e) => [e.action, e.actor, e.outcome])).toEqual([
      ['request', 'operator', 'ok'],
      ['inspect', 'operator', 'ok'],
      ['dry-run', 'operator', 'ok'],
      ['retry', 'operator', 'denied'],
      ['cancel', 'operator', 'denied'],
      ['cancel', 'operator', 'denied'],
      ['cancel', 'operator', 'ok'],
      ['resume', 'operator', 'denied'],
    ])
    expect(JSON.stringify([start, inspect, dry, cancel])).not.toContain(receipt)
    const output = JSON.stringify([events, start, inspect, dry, cancel])
    for (const privateValue of [slug, owner.email, owner.id, id, booking, secret])
      expect(output).not.toContain(privateValue)
  })

  it('rechecks owner identity, approved recovery, frozen ownership and preview under lock', async () => {
    const owner = await createTestUser(db),
      admin = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: admin, role: 'admin' },
    ])
    const slug = team.as(owner).organization.slug
    const begin = (email: string, change?: () => Promise<void>) =>
      run('initiate-team', [slug, email, verified, slug], change)
    expect((await begin(admin.email)).exit).toBe(1)
    expect(
      (
        await begin(owner.email, async () => {
          await createFixtures(db).booking(
            team.id,
            [owner.id],
            '2050-05-01T09:00Z',
            '2050-05-01T10:00Z',
          )
        })
      ).exit,
    ).toBe(1)
    await db
      .insertInto('sso_policies')
      .values({ organization_id: team.id, require_sso: true })
      .execute()
    expect((await begin(owner.email)).exit).toBe(1)
    const member = await db
      .selectFrom('auth.member')
      .select('id')
      .where('userId', '=', owner.id)
      .where('organizationId', '=', team.id)
      .executeTakeFirstOrThrow()
    await db
      .insertInto('sso_recovery_owners')
      .values({
        organization_id: team.id,
        user_id: owner.id,
        member_id: member.id,
        nominated_by_user_id: owner.id,
      })
      .execute()
    const start = await begin(owner.email)
    expect(start.exit).toBe(0)
    const receipt = await pendingReceipt(team.id)
    expect((await run('cancel', [receipt, admin.email, verified, receipt])).exit).toBe(1)
    expect((await run('cancel', [receipt, owner.email, verified, receipt])).last?.state).toBe(
      'cancelled',
    )
  })

  it('keeps exact team dependencies, refuses late cancellation and never changes deadlines when retrying', async () => {
    const owner = await createTestUser(db)
    const team = await createTestTeam(db, [{ user: owner, role: 'owner' }])
    const slug = team.as(owner).organization.slug,
      personal = owner.principal.organization.slug
    const account = () => run('initiate-account', [personal, owner.email, verified, personal])
    expect((await account()).exit).toBe(1)
    const teamRequest = await run('initiate-team', [slug, owner.email, verified, slug])
    expect(teamRequest.exit).toBe(0)
    const start = await account()
    expect(start.exit).toBe(0)
    const receipt = await pendingReceipt(owner.id)
    const teamReceipt = await pendingReceipt(team.as(owner).organization.id)
    expect((await run('cancel', [teamReceipt, owner.email, verified, teamReceipt])).exit).toBe(1)
    const request = await db
      .selectFrom('deletion_requests')
      .selectAll()
      .where('receipt', '=', receipt)
      .executeTakeFirstOrThrow()
    const allowed = () =>
      db.transaction().execute((trx) => lockAccountForPurge(trx, owner.id, request.generation))
    expect(await allowed()).toBe(true)
    await db
      .deleteFrom('deletion_work')
      .where('generation', '=', request.generation)
      .where('kind', '=', 'linked_team')
      .execute()
    expect(await allowed()).toBe(false)
    const dates = await db
      .updateTable('deletion_requests')
      .set({
        requested_at: sql`now()-interval '672 hours'`,
        cancel_before: sql`now()`,
        purge_before: sql`now()+interval '48 hours'`,
      })
      .where('receipt', '=', receipt)
      .returning(['cancel_before', 'purge_before'])
      .executeTakeFirstOrThrow()
    expect((await run('cancel', [receipt, owner.email, verified, receipt])).exit).toBe(1)
    expect((await run('resume', [receipt, `${receipt} `])).exit).toBe(1)
    expect((await run('resume', [receipt, receipt])).exit).toBe(0)
    expect(
      await db
        .selectFrom('deletion_requests')
        .selectAll()
        .where('receipt', '=', receipt)
        .executeTakeFirstOrThrow(),
    ).toMatchObject({ ...dates, state: 'pending' })
  })
})
