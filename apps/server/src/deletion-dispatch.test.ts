import { randomUUID } from 'node:crypto'
import { calendarEncryptionKey, encryptCredential } from '@hourmere/calendars'
import { createZoomMeetingsClient } from '@hourmere/conferences/zoom-meetings'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { bookingNotificationJob } from '@hourmere/notifications'
import { cancelManagedBooking, createPublicBooking } from '@hourmere/scheduling'
import { createFixtures } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { fakeGoogle, TEST_CALENDAR_KEY } from '../../../packages/calendars/src/testing.ts'
import { runDeletionProviderCleanup } from './deletion-provider-job.ts'
import { cancelDeletionProviderCleanup, disconnectDeletionProviders } from './deletion-providers.ts'

const now = () => Temporal.Instant.from('2026-11-01T12:00:00Z')
const start = Temporal.Instant.from('2026-11-03T09:00:00Z')
describe.skipIf(!process.env.DATABASE_URL)('deletion dispatch fencing', () => {
  let database: TestDatabase
  let db: Db
  beforeAll(async () => {
    database = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(database.pool)
  })
  afterAll(async () => {
    await database?.drop()
  })
  async function booked() {
    const f = createFixtures(db)
    const host = await f.host()
    await f.schedule(host.userId)
    await f.eventType(host.organizationId, host.userId, { slug: 'check-in' })
    const result = await createPublicBooking(
      { db, now },
      {
        handle: host.handle,
        slug: 'check-in',
        start,
        invitee: { name: 'Guest', email: 'guest@example.test', timeZone: 'UTC' },
        guests: [],
        responses: {},
      },
    )
    return {
      userId: host.userId,
      personalOrganizationId: host.organizationId,
      bookingId: result.booking.id,
      token: result.manageToken as string,
    }
  }
  async function pending(entry: Awaited<ReturnType<typeof booked>>) {
    const requestedAt = new Date()
    const { generation } = await db
      .insertInto('deletion_requests')
      .values({
        scope: 'account',
        subject_id: entry.userId,
        requested_by: entry.userId,
        requested_at: requestedAt,
        cancel_before: new Date(requestedAt.getTime() + 672 * 3600000),
        purge_before: new Date(requestedAt.getTime() + 720 * 3600000),
      })
      .returning('generation')
      .executeTakeFirstOrThrow()
    await db
      .insertInto('deletion_barriers')
      .values([
        { scope: 'account', subject_id: entry.userId, generation },
        { scope: 'organization', subject_id: entry.personalOrganizationId, generation },
      ])
      .execute()
    return { ...entry, generation, requestedAt }
  }
  async function recover(generation: string) {
    await db.transaction().execute(async (trx) => {
      await cancelDeletionProviderCleanup(trx, generation)
      await trx.deleteFrom('deletion_barriers').where('generation', '=', generation).execute()
      await trx
        .updateTable('deletion_requests')
        .set({ state: 'cancelled' })
        .where('generation', '=', generation)
        .execute()
    })
  }

  it('checks the barrier after a leased booking job waits and keeps discarded work fenced after recovery', async () => {
    const entry = await booked()
    const other = await booked()
    const send = vi.fn(async () => {})
    const worker = bookingNotificationJob({
      db,
      mailer: { send },
      now,
      publicUrl: 'https://hourmere.example',
      secret: randomUUID(),
    })
    const run = (bookingId: string) =>
      worker.handler(
        { bookingId, kind: 'confirmed' },
        { id: randomUUID(), attempt: 1, signal: new AbortController().signal },
      )
    const blocker = await database.pool.connect()
    await blocker.query('SELECT pg_advisory_lock(1852798057,1835100524)')
    const sending = run(entry.bookingId)
    try {
      await vi.waitFor(async () => {
        const waiting =
          await sql`SELECT FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'`.execute(
            db,
          )
        expect(waiting.rows.length).toBeGreaterThan(0)
      })
      const deletion = await pending(entry)
      await db.transaction().execute((trx) => disconnectDeletionProviders(trx, deletion))
    } finally {
      await blocker.query('SELECT pg_advisory_unlock(1852798057,1835100524)')
      blocker.release()
    }
    await sending
    expect(send.mock.calls.length).toBe(0)
    const { generation } = await db
      .selectFrom('deletion_requests')
      .select('generation')
      .where('subject_id', '=', entry.userId)
      .executeTakeFirstOrThrow()
    await recover(generation)
    await run(entry.bookingId)
    expect(send.mock.calls.length).toBe(0)
    await run(other.bookingId)
    expect(send.mock.calls.length).toBe(2)
  })

  async function connect(userId: string) {
    const external = 'fake-calendar'
    const connection = await db
      .insertInto('calendar_connections')
      .values({
        user_id: userId,
        provider: 'google',
        external_account_id: external,
        credentials: encryptCredential(
          calendarEncryptionKey(TEST_CALENDAR_KEY),
          `google:${userId}:${external}`,
          JSON.stringify({
            accessToken: randomUUID(),
            refreshToken: randomUUID(),
            expiresAt: Date.now() + 3600000,
          }),
        ),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    const calendar = await db
      .insertInto('calendars')
      .values({
        connection_id: connection.id,
        external_id: 'owner-copy',
        name: 'Calendar',
        access_role: 'owner',
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return calendar.id
  }

  it.each(['complete', 'failure', 'recovery', 'disabled'] as const)(
    'isolates the disconnected grant and consumes it once on %s',
    async (mode) => {
      const entry = await booked()
      const other = await booked()
      const calendarId = await connect(entry.userId)
      const otherId = await connect(other.userId)
      const google = fakeGoogle()
      google.controls.storedEvents.set('private-copy', {
        id: 'private-copy',
        iCalUID: `${entry.bookingId}@hourmere`,
        etag: '"v1"',
        status: 'confirmed',
        start: { dateTime: start.toString() },
        end: { dateTime: start.add({ minutes: 30 }).toString() },
      })
      if (mode === 'failure') google.controls.eventPatchStatus = 503
      await db
        .insertInto('booking_calendar_events')
        .values([
          {
            booking_id: entry.bookingId,
            calendar_id: calendarId,
            external_event_id: 'private-copy',
          },
          { booking_id: entry.bookingId, calendar_id: otherId, external_event_id: 'other-copy' },
        ])
        .execute()
      await cancelManagedBooking({ db, now }, entry.token)
      const deletion = await pending(entry)
      const { generation } = deletion
      await db.transaction().execute(async (trx) => {
        await trx
          .insertInto('deletion_work')
          .values({ generation, kind: 'booking_cancelled', target_id: entry.bookingId })
          .execute()
        await disconnectDeletionProviders(trx, deletion)
      })
      const grants = () =>
        db
          .selectFrom('deletion_work')
          .select('target_id')
          .where('generation', '=', generation)
          .where('kind', '=', 'provider_credential')
          .execute()
      expect(await grants()).toHaveLength(1)
      expect(
        await db
          .selectFrom('calendars')
          .select('id')
          .where('id', 'in', [calendarId, otherId])
          .execute(),
      ).toEqual([{ id: otherId }])
      if (mode === 'recovery') await recover(generation)
      const deps = {
        db,
        calendar: { db, google: { client: google.client, encryptionKey: TEST_CALENDAR_KEY } },
        caldav: undefined,
        zoom: undefined,
        meetings: createZoomMeetingsClient(async () => {
          throw new Error('unexpected provider')
        }),
        enabled: mode !== 'disabled',
      }
      await runDeletionProviderCleanup(deps, new AbortController().signal)
      await runDeletionProviderCleanup(deps, new AbortController().signal)
      expect(await grants()).toEqual([])
      const expected = mode === 'complete' ? 'complete' : 'unresolved'
      const work = await db
        .selectFrom('deletion_work')
        .select(['target_id', 'payload'])
        .where('generation', '=', generation)
        .where('kind', '=', 'provider_cleanup')
        .execute()
      expect(work).toEqual([
        {
          target_id: `${entry.bookingId}:${calendarId}`,
          payload: { provider: 'google', outcome: expected },
        },
      ])
      expect(google.calls.filter((call) => call.init.method === 'PATCH')).toHaveLength(
        mode === 'complete' || mode === 'failure' ? 1 : 0,
      )
      expect(google.controls.storedEvents.get('private-copy')?.status).toBe(
        mode === 'complete' ? 'cancelled' : 'confirmed',
      )
    },
  )
})
