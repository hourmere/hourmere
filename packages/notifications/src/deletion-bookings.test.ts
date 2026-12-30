import { randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createJobs } from '@hourmere/jobs'
import type { MailMessage } from '@hourmere/mail'
import { cancelDeletionBookings, deletionBookingOrganizations } from '@hourmere/scheduling'
import { createFixtures, createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { groupFixture, occupiedSlot, slotState } from '../../db/src/group-seats-fixtures.ts'
import { createSeries, createTenant } from '../../db/src/recurring-series-protections.ts'
import { bookingNotificationJob, bookingNotifier } from './index.ts'

const databaseUrl = process.env.DATABASE_URL
describe.skipIf(!databaseUrl)('account deletion meeting boundary', () => {
  let owned: TestDatabase, db: Db
  let stopJobs: (() => Promise<void>) | undefined
  let notify: ReturnType<typeof bookingNotifier>
  const messages: MailMessage[] = []
  let failNext = false
  function job() {
    return bookingNotificationJob({
      db,
      publicUrl: 'https://example.test',
      secret: 'test-deletion-mail',
      mailer: {
        senderEmail: 'calendar@example.test',
        async send(message) {
          if (failNext) {
            failNext = false
            throw new Error('temporary delivery error')
          }
          messages.push(message)
        },
      },
    })
  }
  beforeAll(async () => {
    owned = await createTestDatabase(databaseUrl as string)
    owned.pool.options.max = 6
    db = createDb(owned.pool)
    const jobs = createJobs({
      connectionString: owned.url,
      definitions: [job()],
      work: false,
      migrate: true,
      maxConnections: 2,
    })
    stopJobs = () => jobs.stop()
    await jobs.start()
    notify = bookingNotifier(jobs)
  })
  afterAll(async () => {
    try {
      await stopJobs?.()
    } finally {
      await owned?.drop()
    }
  })
  async function request(userId: string, personalOrganizationId: string | null, notifier = notify) {
    return db.transaction().execute(async (trx) => {
      const { generation, requested_at } = await trx
        .insertInto('deletion_requests')
        .values({
          scope: 'account',
          subject_id: userId,
          requested_by: userId,
          requested_at: sql`now()`,
          cancel_before: sql`now()+interval '672 hours'`,
          purge_before: sql`now()+interval '720 hours'`,
        })
        .returning(['generation', 'requested_at'])
        .executeTakeFirstOrThrow()
      await trx
        .insertInto('deletion_barriers')
        .values({ scope: 'account', subject_id: userId, generation })
        .execute()
      await cancelDeletionBookings(trx, {
        userId,
        personalOrganizationId,
        generation,
        requestedAt: requested_at,
        notify: notifier,
      })
      return generation
    })
  }
  async function status(id: string) {
    return (
      await db.selectFrom('bookings').select('status').where('id', '=', id).executeTakeFirst()
    )?.status
  }
  function work(generation: string) {
    return db
      .selectFrom('deletion_work')
      .select(['kind', 'target_id', 'completed_at'])
      .where('generation', '=', generation)
      .execute()
  }
  it('freezes current hosts across organizations and privately delivers each cancellation even after recovery', async () => {
    const f = createFixtures(db)
    const departing = await createTestUser(db),
      retained = await createTestUser(db)
    const personal = departing.principal.organization.id
    const team = await createTestTeam(db, [{ user: retained, role: 'owner' }])
    const unrelated = await createTestTeam(db, [{ user: retained, role: 'owner' }])
    const booker = 'person-a@example.test',
      guest = 'guest-b@example.test'
    const meeting = await f.booking(
      personal,
      [departing.id],
      '2032-03-01T10:00Z',
      '2032-03-01T10:30Z',
      { attendee: { name: 'Booker', email: booker } },
    )
    await db
      .insertInto('booking_attendees')
      .values({
        booking_id: meeting,
        email: guest,
        name: 'Guest',
        time_zone: 'UTC',
        is_booker: false,
      })
      .execute()
    const past = await f.booking(personal, [departing.id], '2020-03-01T10:00Z', '2020-03-01T10:30Z')
    const imported = await f.booking(
      personal,
      [departing.id],
      '2032-03-02T10:00Z',
      '2032-03-02T10:30Z',
      { source: 'import' },
    )
    const shared = await f.booking(
      team.id,
      [departing.id, retained.id],
      '2032-03-03T10:00Z',
      '2032-03-03T10:30Z',
    )
    const outside = await f.booking(
      unrelated.id,
      [retained.id],
      '2032-03-04T10:00Z',
      '2032-03-04T10:30Z',
      { attendee: { name: 'Attendee', email: departing.email } },
    )
    const previous = await f.booking(
      team.id,
      [departing.id],
      '2032-03-05T10:00Z',
      '2032-03-05T10:30Z',
      { status: 'cancelled' },
    )
    const reassigned = await f.booking(
      team.id,
      [retained.id],
      '2032-03-05T10:00Z',
      '2032-03-05T10:30Z',
    )
    expect((await deletionBookingOrganizations(db, departing.id)).sort()).toEqual(
      [personal, team.id].sort(),
    )
    const generation = await request(departing.id, personal)
    expect(await status(imported)).toBeUndefined()
    expect(await status(past)).toBe('confirmed')
    expect(await status(outside)).toBe('confirmed')
    expect(await status(reassigned)).toBe('confirmed')
    expect(await status(previous)).toBe('cancelled')
    expect(await status(meeting)).toBe('cancelled')
    expect(await status(shared)).toBe('cancelled')
    expect((await work(generation)).map((row) => row.target_id).sort()).toEqual(
      [imported, meeting, shared].sort(),
    )
    const queued = await owned.pool.query(
      `SELECT data FROM pgboss.job WHERE name='booking-notification'
      AND data->>'deletionGeneration'=$1`,
      [generation],
    )
    expect(queued.rows).toHaveLength(2)
    const data = queued.rows.find((row) => row.data.bookingId === meeting)?.data
    expect(data).toEqual({ bookingId: meeting, kind: 'cancelled', deletionGeneration: generation })
    const definition = job()
    const run = (payload: unknown) =>
      definition.handler(definition.payload.parse(payload), {
        id: randomUUID(),
        attempt: 1,
        signal: new AbortController().signal,
      })
    await run({ ...data, deletionGeneration: randomUUID() })
    expect(messages).toHaveLength(0)
    await db.deleteFrom('deletion_barriers').where('generation', '=', generation).execute()
    await db
      .updateTable('deletion_requests')
      .set({ state: 'cancelled' })
      .where('generation', '=', generation)
      .execute()
    failNext = true
    await expect(run(data)).rejects.toThrow()
    expect(
      (await work(generation)).find((row) => row.target_id === meeting)?.completed_at,
    ).toBeNull()
    await Promise.all([run(data), run(data)])
    await run(data)
    expect(messages.map((message) => message.to).sort()).toEqual([booker, guest].sort())
    for (const message of messages) {
      expect(message.text).toContain('has been cancelled')
      expect(JSON.stringify(message)).not.toMatch(/deletion|deleted|#token=/i)
      expect(message.attachments?.[0]?.content).toContain('METHOD:CANCEL')
      expect(JSON.stringify(message)).not.toContain(message.to === booker ? guest : booker)
    }
    expect(
      await db
        .selectFrom('deletion_work')
        .select(['payload', 'completed_at'])
        .where('generation', '=', generation)
        .where('kind', '=', 'booking_cancelled')
        .where('target_id', '=', meeting)
        .executeTakeFirstOrThrow(),
    ).toEqual({ completed_at: expect.any(Date), payload: { sent: 2, suppressed: 0, rejected: 0 } })
  })

  it('rolls back every cancellation and the request if the mandatory outbox cannot accept a job', async () => {
    const f = createFixtures(db)
    const host = await f.host()
    const id = await f.booking(
      host.organizationId,
      [host.userId],
      '2032-09-01T10:00Z',
      '2032-09-01T10:30Z',
    )
    await expect(
      request(host.userId, host.organizationId, bookingNotifier({ enqueue: async () => null })),
    ).rejects.toThrow('mandatory booking cancellation')
    expect(await status(id)).toBe('confirmed')
    expect(
      await db
        .selectFrom('deletion_requests')
        .select('generation')
        .where('subject_id', '=', host.userId)
        .execute(),
    ).toEqual([])
  })
  it('cancels each required group seat and each current recurring occurrence under the existing locks', async () => {
    const f = await groupFixture(owned.pool)
    const { slot, bookings } = await occupiedSlot(f, 2)
    const tenant = await createTenant(owned.pool)
    const series = await createSeries(owned.pool, tenant)
    const members = [series.first.root, series.second.root]
    for (const id of members) {
      await db.insertInto('booking_hosts').values({ booking_id: id, user_id: f.host }).execute()
      await db
        .insertInto('booking_attendees')
        .values({
          booking_id: id,
          email: 'series@example.test',
          is_booker: true,
          time_zone: 'UTC',
          name: 'Booker',
        })
        .execute()
    }
    const generation = await request(f.host, null)
    expect((await work(generation)).map((row) => row.target_id).sort()).toEqual(
      [...bookings, ...members].sort(),
    )
    expect(await slotState(f, slot)).toMatchObject({
      active_seats: 0,
      confirmed: 0,
      active_hosts: 0,
    })
    for (const id of members) expect(await status(id)).toBe('cancelled')
  })

  it('expires holds, requests one verified refund and separates payments without a binding', async () => {
    const f = createFixtures(db)
    const host = await f.host()
    async function hold(hour: number, reference: string | null) {
      const { id } = await db
        .insertInto('bookings')
        .values({
          organization_id: host.organizationId,
          source: 'web',
          title: 'Paid booking',
          status: reference ? 'confirmed' : 'pending_payment',
          payment_reference: reference,
          payment_hold_expires_at: sql`now()+interval '20 minutes'`,
          start_at: sql`now()+${hour} * interval '1 hour'`,
          end_at: sql`now()+${hour} * interval '1 hour'+interval '30 minutes'`,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      await db
        .insertInto('booking_hosts')
        .values({ booking_id: id, user_id: host.userId })
        .execute()
      await db
        .insertInto('booking_attendees')
        .values({
          booking_id: id,
          email: 'paid@example.test',
          is_booker: true,
          time_zone: 'UTC',
          name: 'Booker',
        })
        .execute()
      return id
    }
    const unpaid = await hold(3, null),
      paid = await hold(4, null),
      uncertain = await hold(5, 'pi_unbound')
    await db
      .insertInto('payment_checkout_attempts')
      .values({
        id: randomUUID(),
        booking_id: paid,
        account_id: 'acct_example',
        mode: 'test',
        amount_minor: 2000,
        currency: 'usd',
        idempotency_key: randomUUID(),
        started_at: new Date(),
        session_id: 'cs_paid',
      })
      .execute()
    // The verified payment writes first but has not committed when deletion freezes
    // its candidates. Deletion must re-read the hold after waiting for the lock.
    const payment = await owned.pool.connect()
    let pending: Promise<string> | undefined
    try {
      await payment.query('BEGIN')
      await payment.query(
        `UPDATE bookings SET status='confirmed', payment_reference='pi_verified' WHERE id=$1`,
        [paid],
      )
      pending = request(host.userId, host.organizationId)
      await vi.waitFor(async () => {
        await payment.query('SELECT pg_stat_clear_snapshot()')
        const result = await payment.query(`SELECT FROM pg_stat_activity
          WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`)
        expect(result.rowCount).toBe(1)
      })
      await payment.query('COMMIT')
    } catch (error) {
      await payment.query('ROLLBACK')
      await pending?.catch(() => undefined)
      throw error
    } finally {
      payment.release()
    }
    const generation = await pending
    expect(await status(unpaid)).toBe('expired')
    expect(await status(paid)).toBe('cancelled')
    expect(await status(uncertain)).toBe('confirmed')
    expect(await work(generation)).toContainEqual({
      kind: 'payment_reconciliation',
      target_id: uncertain,
      completed_at: null,
    })
    expect(
      await db
        .selectFrom('payment_refund_obligations')
        .select(['payment_reference', 'state'])
        .execute(),
    ).toEqual([{ payment_reference: 'pi_verified', state: 'requested' }])
  })
})
