import { randomBytes, randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { advanceBookingDomain, createBookingDomain } from '@hourmere/db/booking-domains'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createJobs, type Jobs } from '@hourmere/jobs'
import type { MailMessage } from '@hourmere/mail'
import { createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bookingDomainNoticeJob, notifyBookingDomainOwner } from './booking-domain-notices.ts'

const url = process.env.DATABASE_URL
const publicUrl = 'https://main.example.test'
type Job = ReturnType<typeof bookingDomainNoticeJob>

describe.skipIf(!url)('booking domain owner notices', () => {
  let owned: TestDatabase
  let db: Db
  let queue: Jobs<readonly [Job]>
  let job: Job
  const messages: MailMessage[] = []
  const options = {
    publicUrl,
    secret: randomUUID(),
    mailer: { send: async (message: MailMessage) => void messages.push(message) },
  }
  beforeAll(async () => {
    owned = await createTestDatabase(url as string)
    db = createDb(owned.pool)
    job = bookingDomainNoticeJob({ db, ...options })
    queue = createJobs({
      connectionString: owned.url,
      definitions: [job],
      work: false,
      migrate: true,
      maxConnections: 2,
    })
    await queue.start()
  })
  afterAll(async () => {
    try {
      await queue?.stop()
    } finally {
      await owned?.drop()
    }
  })

  async function expiringClaim(organizationId: string) {
    const claim = await db.transaction().execute((trx) =>
      createBookingDomain(trx, {
        organizationId,
        name: `meet-${randomUUID()}.example.org`,
        generation: randomUUID(),
        challengeDigest: randomBytes(32).toString('hex'),
      }),
    )
    return db
      .updateTable('booking_domains')
      .where('id', '=', claim.id)
      .set({
        state: 'verified',
        revision: 2,
        challenge_expires_at: null,
        generation_expires_at: sql<Date>`now() + interval '20 days'`,
        proof_expires_at: sql<Date>`now() + interval '12 hours'`,
        last_checked_at: sql<Date>`now()`,
        last_check_outcome: 'positive',
      })
      .returningAll()
      .executeTakeFirstOrThrow()
  }

  async function queued(claimId: string) {
    const { rows } = await sql<{ id: string; data: unknown }>`
      SELECT id, data FROM pgboss.job WHERE name=${job.name} AND data->>'claimId'=${claimId}
    `.execute(db)
    return rows.map(({ id, data }) => ({ id, data: job.payload.parse(data) }))
  }

  function run(row: Awaited<ReturnType<typeof queued>>[number], worker = job) {
    return worker.handler(row.data, {
      id: row.id,
      attempt: 1,
      signal: new AbortController().signal,
    })
  }

  it('commits only the verified owner intents and deduplicates concurrent delivery and retries', async () => {
    const owner = await createTestUser(db)
    const unverified = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: await createTestUser(db), role: 'admin' },
      { user: unverified, role: 'owner' },
    ])
    await db
      .updateTable('auth.user')
      .set({ emailVerified: false })
      .where('id', '=', unverified.id)
      .execute()
    const claim = await expiringClaim(team.id)
    await expect(
      db.transaction().execute(async (trx) => {
        await notifyBookingDomainOwner(trx, claim, 'expiring', queue)
        throw new Error('abort')
      }),
    ).rejects.toThrow('abort')
    expect(await queued(claim.id)).toEqual([])
    await db.transaction().execute(async (trx) => {
      await notifyBookingDomainOwner(trx, claim, 'expiring', queue)
      await notifyBookingDomainOwner(trx, claim, 'expiring', queue)
    })
    const rows = await queued(claim.id)
    expect(rows.map(({ data }) => data)).toEqual([
      {
        organizationId: team.id,
        userId: owner.id,
        claimId: claim.id,
        generation: claim.generation,
        reason: 'expiring',
      },
    ])
    const [row] = rows
    if (!row) throw new Error('Missing intent')
    const start = messages.length
    await run(row, bookingDomainNoticeJob(undefined))
    await run({ ...row, data: { ...row.data, generation: randomUUID() } })
    await run({ ...row, data: { ...row.data, organizationId: owner.principal.organization.id } })
    expect(messages).toHaveLength(start)
    await Promise.all([run(row), run(row)])
    await run(row)
    expect(messages.slice(start)).toEqual([
      expect.objectContaining({
        sensitive: true,
        to: owner.email,
        subject: 'Renew your booking domain verification',
        text: expect.stringContaining(`${publicUrl}/app/settings#booking-domain-heading`),
      }),
    ])
    expect(messages[start]?.text).toContain(claim.generation_expires_at?.toISOString())
    expect(messages[start]?.text).not.toContain(claim.name)
  })

  it('skips a demoted owner and stale warnings after suspension', async () => {
    const former = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: former, role: 'owner' },
      { user: await createTestUser(db), role: 'owner' },
    ])
    const claim = await expiringClaim(team.id)
    await db.transaction().execute((trx) => notifyBookingDomainOwner(trx, claim, 'expiring', queue))
    const rows = await queued(claim.id)
    expect(rows).toHaveLength(2)
    await db
      .updateTable('auth.member')
      .set({ role: 'admin' })
      .where('userId', '=', former.id)
      .where('organizationId', '=', team.id)
      .execute()
    const start = messages.length
    const previous = rows.find(({ data }) => data.userId === former.id)
    if (!previous) throw new Error('Missing intent')
    await run(previous)
    await db
      .transaction()
      .execute((trx) =>
        advanceBookingDomain(trx, { ...claim, organizationId: team.id }, { type: 'suspend' }),
      )
    for (const row of rows) await run(row)
    expect(messages).toHaveLength(start)
  })

  it('retries a failed personal suspension send without disclosing transport errors', async () => {
    const user = await createTestUser(db)
    const organizationId = user.principal.organization.id
    await db
      .insertInto('profiles')
      .values({ user_id: user.id, handle: user.id, time_zone: 'UTC', locale: 'zh-CN' })
      .execute()
    const claim = await expiringClaim(organizationId)
    await db.transaction().execute(async (trx) => {
      const suspended = await advanceBookingDomain(
        trx,
        { ...claim, organizationId },
        { type: 'failed' },
      )
      await notifyBookingDomainOwner(trx, suspended, 'suspended', queue)
    })
    const [row] = await queued(claim.id)
    if (!row) throw new Error('Missing intent')
    const start = messages.length
    await expect(
      run(
        row,
        bookingDomainNoticeJob({
          ...options,
          db,
          mailer: {
            send: async () => {
              throw new Error(user.email)
            },
          },
        }),
      ),
    ).rejects.toThrow(/^Booking domain owner email could not be sent$/)
    await run(row)
    await run(row)
    expect(messages.slice(start)).toEqual([
      expect.objectContaining({
        to: user.email,
        subject: '你的自定义预约域名已暂停使用',
        text: expect.stringContaining(`${publicUrl}/app/settings#booking-domain-heading`),
      }),
    ])
  })
})
