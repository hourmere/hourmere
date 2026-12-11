import { createHash, randomUUID } from 'node:crypto'
import { type CalendarReplyPartstat, createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createJobs, type Jobs } from '@hourmere/jobs'
import type { MailMessage } from '@hourmere/mail'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { calendarReplyNoticeJob, captureCalendarReplyNotice } from './calendar-reply-notices.ts'

const databaseUrl = process.env.DATABASE_URL
const start = new Date('2042-01-02T09:00:00Z')
const end = new Date('2042-01-02T09:30:00Z')

describe.skipIf(!databaseUrl)('calendar reply host notice', () => {
  let owned: TestDatabase
  let db: Db
  let queue: Jobs<readonly [ReturnType<typeof calendarReplyNoticeJob>]>
  let job: ReturnType<typeof calendarReplyNoticeJob>
  const messages: MailMessage[] = []
  const hostEmail = 'host@example.test'
  const options = {
    mailer: { send: async (message: MailMessage) => void messages.push(message) },
    limits: { mailMaxPerHour: 0 },
    secret: 'test-calendar-notice-secret',
  }

  beforeAll(async () => {
    owned = await createTestDatabase(databaseUrl as string, undefined, { tag: 'reply_notice' })
    db = createDb(owned.pool)
    job = calendarReplyNoticeJob({ ...options, db, enabled: true })
    queue = createJobs({
      connectionString: owned.url,
      definitions: [job],
      migrate: true,
      work: false,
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

  async function fixture() {
    const organizationId = randomUUID()
    const userId = randomUUID()
    await db
      .insertInto('auth.organization')
      .values({
        id: organizationId,
        name: 'RSVP team',
        slug: organizationId,
        createdAt: start,
      })
      .execute()
    const email = `${userId}-${hostEmail}`
    await db
      .insertInto('auth.user')
      .values({
        id: userId,
        name: 'Booking host',
        email,
        emailVerified: true,
      })
      .execute()
    await db
      .insertInto('auth.member')
      .values({
        id: randomUUID(),
        organizationId,
        userId,
        role: 'member',
        createdAt: start,
      })
      .execute()
    await db
      .insertInto('profiles')
      .values({
        user_id: userId,
        handle: userId,
        time_zone: 'UTC',
        locale: 'zh-CN',
      })
      .execute()
    const { id: bookingId } = await db
      .insertInto('bookings')
      .values({
        organization_id: organizationId,
        title: 'Review',
        source: 'web',
        start_at: start,
        end_at: end,
        calendar_reply_eligible: true,
        calendar_reply_token_digest: createHash('sha256').update(organizationId).digest('hex'),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await db
      .insertInto('booking_hosts')
      .values({ booking_id: bookingId, user_id: userId })
      .execute()
    const { id: attendeeId } = await db
      .insertInto('booking_attendees')
      .values({
        booking_id: bookingId,
        name: 'Example Guest',
        email: 'guest@example.test',
        time_zone: 'UTC',
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return {
      organizationId,
      bookingId,
      bookingRootId: bookingId,
      attendeeId,
      sequence: 0,
      userId,
      email,
    }
  }

  async function seedReply(
    { userId: _userId, email: _email, ...scope }: Awaited<ReturnType<typeof fixture>>,
    partstat: CalendarReplyPartstat,
    minute: number,
    previousPartstat: CalendarReplyPartstat | null,
    enabled = true,
  ) {
    const dtstamp = new Date(Date.UTC(2042, 0, 2, 8, minute))
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto('booking_attendee_replies')
        .values({
          organization_id: scope.organizationId,
          booking_root_id: scope.bookingRootId,
          booking_id: scope.bookingId,
          attendee_id: scope.attendeeId,
          sequence: scope.sequence,
          partstat,
          dtstamp,
          received_at: dtstamp,
        })
        .onConflict((key) =>
          key
            .columns(['organization_id', 'booking_id', 'attendee_id'])
            .doUpdateSet({ partstat, dtstamp, received_at: dtstamp }),
        )
        .execute()
      await captureCalendarReplyNotice(queue, enabled)(trx, {
        ...scope,
        partstat,
        dtstamp,
        previousPartstat,
      })
    })
  }

  async function queued(bookingId: string) {
    const { rows } = await sql<{ id: string; data: unknown; delayed: boolean }>`
      SELECT id, data, start_after >= created_on + interval '59 seconds' AS delayed
      FROM pgboss.job
      WHERE name = ${job.name} AND data->>'bookingId' = ${bookingId}
      ORDER BY data->>'dtstamp'
    `.execute(db)
    return rows.map((row) => ({ ...row, data: job.payload.parse(row.data) }))
  }

  const run = (row: Awaited<ReturnType<typeof queued>>[number], worker = job) =>
    worker.handler(row.data, { id: row.id, attempt: 1, signal: new AbortController().signal })

  it('queues nothing when disabled or when the first response is accepted or tentative', async () => {
    const declined = await fixture()
    await seedReply(declined, 'DECLINED', 1, null, false)
    expect(await queued(declined.bookingId)).toEqual([])
    for (const status of ['ACCEPTED', 'TENTATIVE'] as const) {
      const first = await fixture()
      await seedReply(first, status, 1, null)
      expect(await queued(first.bookingId)).toEqual([])
    }
    const first = await fixture()
    await seedReply(first, 'DECLINED', 1, null)
    const [row] = await queued(first.bookingId)
    if (!row) throw new Error('Expected a queued notice')
    const before = messages.length
    await run(row, calendarReplyNoticeJob({ ...options, db }))
    expect(messages).toHaveLength(before)
  })

  it('coalesces reversed jobs across a round trip and deduplicates concurrent dispatch', async () => {
    const f = await fixture()
    await seedReply(f, 'DECLINED', 1, null)
    await seedReply(f, 'ACCEPTED', 2, 'DECLINED')
    await seedReply(f, 'DECLINED', 3, 'ACCEPTED')
    // A same-status update advances the watermark without capturing another transition.
    await db
      .updateTable('booking_attendee_replies')
      .set({ dtstamp: new Date('2042-01-02T08:04:00Z') })
      .where('booking_id', '=', f.bookingId)
      .execute()
    const rows = await queued(f.bookingId)
    expect(rows).toHaveLength(3)
    expect(rows.every((row) => row.delayed)).toBe(true)
    expect(rows.map((row) => row.data.partstat)).toEqual(['DECLINED', 'ACCEPTED', 'DECLINED'])
    const [earliest, middle, latest] = rows
    if (!earliest || !middle || !latest) throw new Error('Expected three notices')
    expect(Object.keys(latest.data).sort()).toEqual([
      'attendeeId',
      'bookingId',
      'bookingRootId',
      'dtstamp',
      'organizationId',
      'partstat',
      'previousPartstat',
      'sequence',
    ])
    const before = messages.length
    await Promise.all([run(latest), run(latest)])
    await run(middle)
    await run(earliest)
    expect(messages.slice(before)).toEqual([
      expect.objectContaining({
        to: f.email,
        sensitive: true,
        subject: '收到日历邀请回复',
        text: expect.stringMatching(/^Example Guest\s*已拒绝「Review」的日历邀请。$/),
      }),
    ])
    expect(messages[before]?.attachments).toBeUndefined()
  })

  it('suppresses a quick return to the last status delivered to the host', async () => {
    const f = await fixture()
    const before = messages.length
    await seedReply(f, 'DECLINED', 1, null)
    const [first] = await queued(f.bookingId)
    if (!first) throw new Error('Expected the first decline notice')
    await run(first)
    expect(messages.slice(before)).toEqual([expect.objectContaining({ to: f.email })])

    await seedReply(f, 'ACCEPTED', 2, 'DECLINED')
    await seedReply(f, 'DECLINED', 3, 'ACCEPTED')
    const [, intermediate, returned] = await queued(f.bookingId)
    if (!intermediate || !returned) throw new Error('Expected the two transition notices')
    await run(intermediate)
    await run(returned)
    expect(messages).toHaveLength(before + 1)

    await seedReply(f, 'TENTATIVE', 4, 'DECLINED')
    const latest = (await queued(f.bookingId)).at(-1)
    if (!latest) throw new Error('Expected the tentative notice')
    await run(latest)
    expect(messages.slice(before + 1)).toEqual([
      expect.objectContaining({ to: f.email, text: expect.stringContaining('暂定') }),
    ])
  })

  it('notifies the latest answer after an initial decline that was still pending', async () => {
    const f = await fixture()
    await seedReply(f, 'DECLINED', 1, null)
    await seedReply(f, 'ACCEPTED', 2, 'DECLINED')
    const [declined, accepted] = await queued(f.bookingId)
    if (!declined || !accepted) throw new Error('Expected two transition notices')
    const before = messages.length
    await run(declined)
    await run(accepted)
    expect(messages.slice(before)).toEqual([
      expect.objectContaining({ to: f.email, text: expect.stringContaining('接受') }),
    ])
  })

  it.each(['ACCEPTED', 'TENTATIVE'] as const)(
    'suppresses a quick return to a silent first %s reply',
    async (status) => {
      const f = await fixture()
      await seedReply(f, status, 1, null)
      await seedReply(f, 'DECLINED', 2, status)
      await seedReply(f, status, 3, 'DECLINED')
      const [intermediate, returned] = await queued(f.bookingId)
      if (!intermediate || !returned) throw new Error('Expected two transition notices')
      const before = messages.length
      await run(returned)
      await run(intermediate)
      expect(messages).toHaveLength(before)

      await sql`
        UPDATE pgboss.job SET created_on = clock_timestamp() - interval '2 minutes'
        WHERE name = ${job.name} AND data->>'bookingId' = ${f.bookingId}
      `.execute(db)
      await seedReply(f, 'DECLINED', 4, status)
      await seedReply(f, status, 5, 'DECLINED')
      const [, , secondIntermediate, secondReturn] = await queued(f.bookingId)
      if (!secondIntermediate || !secondReturn) throw new Error('Expected a second round trip')
      await run(secondReturn)
      expect(messages).toHaveLength(before)

      await sql`
        UPDATE pgboss.job AS prior
        SET created_on = current_job.created_on - interval '61 seconds'
        FROM pgboss.job AS current_job
        WHERE prior.name = ${job.name} AND prior.id = ${secondIntermediate.id}::uuid
          AND current_job.name = ${job.name} AND current_job.id = ${secondReturn.id}::uuid
      `.execute(db)
      await run(secondReturn)
      expect(messages.slice(before)).toEqual([expect.objectContaining({ to: f.email })])
    },
  )

  it('suppresses delivery after membership is revoked or the booking is superseded', async () => {
    const revoked = await fixture()
    await seedReply(revoked, 'DECLINED', 1, null)
    await db.deleteFrom('auth.member').where('userId', '=', revoked.userId).execute()
    const superseded = await fixture()
    await seedReply(superseded, 'DECLINED', 1, null)
    await db
      .insertInto('bookings')
      .values({
        organization_id: superseded.organizationId,
        title: 'New revision',
        source: 'web',
        start_at: start,
        end_at: end,
        rescheduled_from_id: superseded.bookingId,
      })
      .execute()
    const before = messages.length
    for (const f of [revoked, superseded]) {
      const [row] = await queued(f.bookingId)
      if (!row) throw new Error('Expected a queued notice')
      await run(row)
    }
    expect(messages).toHaveLength(before)
  })
})
