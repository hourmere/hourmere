import { createHash, randomUUID } from 'node:crypto'
import {
  createDb,
  type Db,
  listMailSuppressions,
  recordCalendarReplyReceipt,
  recordMailFeedback,
  removeMailSuppression,
  setCalendarReplyEnablement,
} from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import type { Mailer, MailMessage } from '@hourmere/mail'
import {
  cancelManagedBooking,
  createPublicBooking,
  rescheduleManagedBooking,
} from '@hourmere/scheduling'
import { createFixtures, type Fixtures } from '@hourmere/scheduling/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createSeries } from '../../db/src/recurring-series-protections.ts'
import {
  dispatchConferenceNotifications,
  type NotificationDeps,
  type NotificationKind,
  sendBookingNotification,
} from './index.ts'
import {
  notificationEmailCleanupJob,
  notificationRecipientHash,
  purgeNotificationEmailSends,
} from './mail-limits.ts'

const serverUrl = process.env.DATABASE_URL
const NOW = Temporal.Instant.from('2026-11-01T12:00Z')
const EMAIL = 'ada@example.test'
const SECRET = 'synthetic-notification-secret'

describe.skipIf(!serverUrl)('durable notification mail limits (real PostgreSQL)', () => {
  let owned: TestDatabase
  let db: Db
  let f: Fixtures
  let now = NOW
  let sent: MailMessage[]
  let logs: string[]
  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string)
    db = createDb(owned.pool)
    f = createFixtures(db)
  })
  afterAll(async () => {
    expect(owned.pool.totalCount).toBeLessThanOrEqual(10)
    await owned?.drop()
  })
  beforeEach(async () => {
    await db.deleteFrom('bookings').execute()
    await db.deleteFrom('notification_email_sends').execute()
    now = NOW
    sent = []
    logs = []
  })
  const deps = (overrides: Partial<NotificationDeps> = {}): NotificationDeps => ({
    db,
    secret: SECRET,
    publicUrl: 'https://hourmere.example',
    now: () => now,
    log: (line) => logs.push(line),
    mailer: { send: async (message) => void sent.push(message) },
    ...overrides,
  })
  async function booked(guests = false, email = EMAIL) {
    const host = await f.host()
    await f.schedule(host.userId)
    await f.eventType(host.organizationId, host.userId, { slug: 'limits', allowGuests: guests })
    const result = await createPublicBooking(
      { db, now: () => NOW },
      {
        handle: host.handle,
        slug: 'limits',
        start: Temporal.Instant.from('2026-11-03T09:00Z'),
        invitee: { name: 'Synthetic Ada', email, timeZone: 'UTC' },
        guests: guests ? [{ name: 'Synthetic Guest', email: 'guest@example.test' }] : [],
      },
    )
    if (!result.manageToken) throw new Error('Synthetic booking needs a management token')
    return { id: result.booking.id, token: result.manageToken, host }
  }
  async function history(count: number, email: string | null = EMAIL, at = now) {
    if (!count) return
    await db
      .insertInto('notification_email_sends')
      .values(
        Array.from({ length: count }, () => ({
          recipient_hash: email === null ? null : notificationRecipientHash(email, SECRET),
          sent_at: new Date(at.epochMilliseconds),
        })),
      )
      .execute()
  }
  const receipts = (id: string) =>
    db
      .selectFrom('booking_notifications')
      .selectAll()
      .where('booking_id', '=', id)
      .orderBy('recipient')
      .execute()
  const ledger = () => db.selectFrom('notification_email_sends').selectAll().execute()

  it.each(['hard_bounce', 'complaint'] as const)(
    'records %s suppression and delivers new booking mail after removal',
    async (type) => {
      const email = `${type}@example.test`
      const at = new Date(now.epochMilliseconds)
      await recordMailFeedback(db, {
        requestId: randomUUID(),
        secret: SECRET,
        events: [
          { providerEventId: randomUUID(), type, recipient: email, occurredAt: at, reason: null },
        ],
        receivedAt: at,
      })
      const before = await booked(false, email.toUpperCase())
      const options = deps({ mailSuppressionEnabled: true })
      await sendBookingNotification(options, before.id, 'confirmed')
      expect(sent).toHaveLength(1)
      expect(sent[0]?.to).not.toBe(email)
      expect(await ledger()).toHaveLength(1)
      expect(
        (await receipts(before.id)).find((row) => row.recipient.startsWith('attendee:')),
      ).toMatchObject({
        outcome: 'suppressed',
        suppression_reason: `mail_${type}`,
        manage_token_hash: null,
      })
      expect(logs).toHaveLength(1)
      expect(logs[0]).toContain(`mail_${type}`)
      expect(logs[0]).not.toContain(email)

      const disabled = await booked(false, email)
      await sendBookingNotification(deps(), disabled.id, 'confirmed')
      expect(sent.filter((message) => message.to === email)).toHaveLength(1)

      const entry = (await listMailSuppressions(db, { limit: 10 })).find(
        (row) => row.recipient === email,
      )
      expect(entry).toBeDefined()
      expect(await removeMailSuppression(db, entry?.id as string, SECRET)).toBe(true)
      await sendBookingNotification(options, before.id, 'confirmed')
      expect(sent.filter((message) => message.to === email)).toHaveLength(1)
      const after = await booked(false, email)
      await sendBookingNotification(options, after.id, 'confirmed')
      expect(sent.filter((message) => message.to === email)).toHaveLength(2)
      expect(
        (await receipts(after.id)).find((row) => row.recipient.startsWith('attendee:')),
      ).toMatchObject({ outcome: 'sent', suppression_reason: null })
    },
  )

  it('sends the fifth normalized recipient email, then suppresses the sixth across bookings', async () => {
    await history(4, '  ADA@EXAMPLE.TEST ')
    const first = await booked(false, 'Ada@Example.Test')
    await sendBookingNotification(deps(), first.id, 'confirmed')
    expect(sent).toHaveLength(2)
    const second = await booked()
    await sendBookingNotification(deps(), second.id, 'confirmed')
    expect(sent).toHaveLength(3)
    expect(
      (await receipts(second.id)).find((r) => r.recipient.startsWith('attendee:')),
    ).toMatchObject({
      outcome: 'suppressed',
      suppression_reason: 'recipient_hourly_limit',
      manage_token_hash: null,
    })
    expect(logs.map((line) => JSON.parse(line))).toEqual([
      {
        level: 'warn',
        event: 'notification_email_suppressed',
        bookingId: second.id,
        kind: 'confirmed',
        reason: 'recipient_hourly_limit',
        recipientHash: notificationRecipientHash(EMAIL, SECRET).toString('hex'),
      },
    ])
    expect(logs.join('\n')).not.toMatch(/ada@|example\.test/i)
    expect((await ledger()).filter((r) => r.recipient_hash === null)).toHaveLength(2)
  })

  it.each(['confirmed', 'rescheduled', 'cancelled', 'reminder'] as const)(
    'suppresses invitee and guest %s mail while delivering the host',
    async (kind: NotificationKind) => {
      const original = await booked(true)
      let id = original.id
      if (kind === 'rescheduled') {
        const moved = await rescheduleManagedBooking({ db, now: () => now }, original.token, {
          start: Temporal.Instant.from('2026-11-03T10:00Z'),
        })
        id = moved.booking.id
      } else if (kind === 'cancelled')
        await cancelManagedBooking({ db, now: () => now }, original.token)
      await history(5)
      await history(5, 'guest@example.test')
      await sendBookingNotification(deps(), id, kind)
      expect(sent).toHaveLength(1)
      const rows = await receipts(id)
      expect(rows.filter((row) => row.outcome === 'suppressed')).toHaveLength(2)
      expect(rows.find((row) => row.recipient.startsWith('host:'))?.outcome).toBe('sent')
    },
  )

  it('enforces the daily rolling window independently of the hourly window', async () => {
    await history(19, EMAIL, now.subtract({ hours: 2 }))
    await history(5, EMAIL, now.subtract({ hours: 24 }))
    const first = await booked()
    await sendBookingNotification(deps(), first.id, 'confirmed')
    const second = await booked()
    await sendBookingNotification(deps(), second.id, 'confirmed')
    expect(sent).toHaveLength(3)
    expect((await receipts(second.id)).find((r) => r.outcome === 'suppressed')).toMatchObject({
      suppression_reason: 'recipient_daily_limit',
    })
  })

  it('excludes sends exactly one hour old from the hourly window', async () => {
    await history(5, EMAIL, now.subtract({ hours: 1 }))
    const { id } = await booked()
    await sendBookingNotification(deps(), id, 'confirmed')
    expect(sent).toHaveLength(2)
    expect(logs).toEqual([])
  })

  it('counts migration-era unkeyed hashes only toward the instance budget', async () => {
    const legacyHash = createHash('sha256').update(EMAIL).digest()
    await db
      .insertInto('notification_email_sends')
      .values(
        Array.from({ length: 5 }, () => ({
          recipient_hash: legacyHash,
          sent_at: new Date(now.epochMilliseconds),
        })),
      )
      .execute()
    const first = await booked()
    await sendBookingNotification(deps(), first.id, 'confirmed')
    expect(sent).toHaveLength(2)
    expect(
      (await ledger()).filter((row) =>
        row.recipient_hash?.equals(notificationRecipientHash(EMAIL, SECRET)),
      ),
    ).toHaveLength(1)
    const second = await booked(false, 'another@example.test')
    await sendBookingNotification(deps({ mailMaxPerHour: 7 }), second.id, 'confirmed')
    expect(sent).toHaveLength(3)
    expect((await receipts(second.id)).find((row) => row.outcome === 'suppressed')).toMatchObject({
      suppression_reason: 'instance_hourly_limit',
    })
  })

  it('suppresses invitees at the instance cap and reserves the last twenty percent for hosts', async () => {
    await history(99, null)
    const first = await booked()
    await sendBookingNotification(deps(), first.id, 'confirmed')
    expect(sent).toHaveLength(1)
    expect((await receipts(first.id)).find((r) => r.outcome === 'suppressed')).toMatchObject({
      suppression_reason: 'instance_hourly_limit',
    })
    await history(19, null)
    const second = await booked(false, 'second@example.test')
    await sendBookingNotification(deps(), second.id, 'confirmed')
    expect(sent).toHaveLength(2)
    expect((await ledger()).length).toBe(120)
    const third = await booked(false, 'third@example.test')
    await sendBookingNotification(deps(), third.id, 'confirmed')
    expect(sent).toHaveLength(2)
    expect((await receipts(third.id)).every((row) => row.outcome === 'suppressed')).toBe(true)
    expect(logs.map((line) => JSON.parse(line).reason)).toEqual(
      Array.from({ length: 4 }, () => 'instance_hourly_limit'),
    )
  })

  it('disables the instance cap with zero while retaining the recipient cap', async () => {
    await history(150, null)
    await history(5)
    const { id } = await booked()
    await sendBookingNotification(deps({ mailMaxPerHour: 0 }), id, 'confirmed')
    expect(sent).toHaveLength(1)
    expect((await receipts(id)).find((r) => r.outcome === 'suppressed')?.suppression_reason).toBe(
      'recipient_hourly_limit',
    )
  })

  it('does not resend a suppressed recipient when a later failed guest retries after the window', async () => {
    await history(5)
    const { id } = await booked(true)
    let fail = true
    const mailer: Mailer = {
      async send(message) {
        if (fail && message.to === 'guest@example.test') throw new Error('Synthetic SMTP failure')
        sent.push(message)
      },
    }
    await expect(sendBookingNotification(deps({ mailer }), id, 'confirmed')).rejects.toThrow(
      'Synthetic SMTP failure',
    )
    expect(sent).toHaveLength(1)
    expect(await receipts(id)).toHaveLength(2)
    fail = false
    now = now.add({ hours: 2 })
    await sendBookingNotification(deps({ mailer }), id, 'confirmed')
    await sendBookingNotification(deps({ mailer }), id, 'confirmed')
    expect(sent).toHaveLength(2)
    expect(sent.some((message) => message.to === EMAIL)).toBe(false)
    expect(logs).toHaveLength(1)
    expect(await receipts(id)).toHaveLength(3)
    // Only actual successful SMTP deliveries consume slots; the failed attempt rolls back.
    expect(await ledger()).toHaveLength(7)
  })

  it.each(['recipient', 'instance'] as const)(
    'serializes concurrent workers spending the last %s slot',
    async (budget) => {
      const first = await booked()
      const second = await booked()
      await history(budget === 'recipient' ? 4 : 98, budget === 'recipient' ? EMAIL : null)
      const config = deps({
        mailMaxPerHour: budget === 'recipient' ? 0 : 100,
        mailer: {
          async send(message) {
            // Give the other worker time to race its check before this SMTP acceptance.
            await new Promise((resolve) => setTimeout(resolve, 30))
            sent.push(message)
          },
        },
      })
      await Promise.all([
        sendBookingNotification(config, first.id, 'confirmed'),
        sendBookingNotification(config, second.id, 'confirmed'),
      ])
      expect(sent.filter((message) => message.to === EMAIL)).toHaveLength(
        budget === 'recipient' ? 1 : 0,
      )
      expect(sent).toHaveLength(budget === 'recipient' ? 3 : 2)
      expect((await receipts(first.id)).concat(await receipts(second.id))).toHaveLength(4)
    },
  )

  it('retains recipient accounting when a booking is deleted', async () => {
    const first = await booked()
    await sendBookingNotification(deps(), first.id, 'confirmed')
    await db.deleteFrom('bookings').where('id', '=', first.id).execute()
    expect(await ledger()).toHaveLength(2)
    const second = await booked()
    await sendBookingNotification(deps({ mailRecipientMaxPerHour: 1 }), second.id, 'confirmed')
    expect(sent).toHaveLength(3)
    expect((await receipts(second.id)).find((r) => r.outcome === 'suppressed')).toBeDefined()
  })

  it('finishes a suppressed conference outbox without retrying it later', async () => {
    const { id, host } = await booked()
    await db
      .updateTable('bookings')
      .set({ location: { kind: 'google_meet', autoCreate: true } })
      .where('id', '=', id)
      .execute()
    await db
      .insertInto('booking_conferences')
      .values({
        root_booking_id: id,
        booking_id: id,
        organization_id: host.organizationId,
        organizer_user_id: host.userId,
        state: 'failed',
        error_code: 'provider_unavailable',
      })
      .execute()
    await db
      .insertInto('booking_conference_notifications')
      .values({
        booking_id: id,
        kind: 'conference_failed',
        due_at: new Date(now.epochMilliseconds),
      })
      .execute()
    await history(120, null)
    await dispatchConferenceNotifications(deps())
    now = now.add({ hours: 2 })
    await dispatchConferenceNotifications(deps())
    expect(sent).toHaveLength(0)
    expect(await receipts(id)).toHaveLength(2)
    expect((await receipts(id)).every((row) => row.outcome === 'suppressed')).toBe(true)
    expect(
      await db
        .selectFrom('booking_conference_notifications')
        .select(['delivered', 'attempts', 'last_error', 'exhausted_at'])
        .where('booking_id', '=', id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ delivered: true, attempts: 1, last_error: null, exhausted_at: null })
  })

  it('purges only accounting older than two days and schedules the cleanup', async () => {
    await history(1, EMAIL, now.subtract({ hours: 48 }).subtract({ milliseconds: 1 }))
    await history(1, EMAIL, now.subtract({ hours: 48 }))
    await history(1, null)
    expect(
      (await purgeNotificationEmailSends(db, new Date(now.epochMilliseconds))).numDeletedRows,
    ).toBe(1n)
    expect(await ledger()).toHaveLength(2)
    const job = notificationEmailCleanupJob({ db, now: () => now })
    expect(job.name).toBe('notification-email-cleanup')
    expect(job.schedule).toEqual({ cron: '17 * * * *', payload: {} })
    now = now.add({ hours: 49 })
    await job.handler(
      {},
      { id: 'synthetic-cleanup', attempt: 1, signal: new AbortController().signal },
    )
    expect(await ledger()).toHaveLength(0)
    expect((await purgeNotificationEmailSends(db)).numDeletedRows).toBe(0n)
  })

  it('retains private Cloud controls on self-host and expires only old Cloud journal entries', async () => {
    await owned.pool.query(`INSERT INTO host_mail_journal(scope_id,event,occurred_at)
      SELECT id,'attempt',now()-interval '38 days' FROM host_mail_scopes WHERE organization_id IS NULL`)
    const run = (cloud: boolean) =>
      notificationEmailCleanupJob({ db, cloud }).handler(
        {},
        { id: 'synthetic-host-cleanup', attempt: 1, signal: new AbortController().signal },
      )
    await run(false)
    expect((await owned.pool.query('SELECT FROM host_mail_journal')).rowCount).toBe(1)
    const event = randomUUID()
    await owned.pool.query(
      `INSERT INTO mail_feedback_events(provider_event_id,event_type,recipient_hash,occurred_at)
      VALUES ($1,'complaint',$2,now()-interval '60 days')`,
      [event, Buffer.alloc(32)],
    )
    await owned.pool.query('INSERT INTO host_mail_feedback(provider_event_id) VALUES ($1)', [event])
    await run(true)
    expect((await owned.pool.query('SELECT FROM host_mail_journal')).rowCount).toBe(0)
    const linked = () =>
      owned.pool.query(
        'SELECT FROM mail_feedback_events JOIN host_mail_feedback USING(provider_event_id) WHERE provider_event_id=$1',
        [event],
      )
    expect((await linked()).rowCount).toBe(1)
    await owned.pool.query(
      "UPDATE host_mail_feedback SET received_at=now()-interval '38 days' WHERE provider_event_id=$1",
      [event],
    )
    await run(true)
    expect((await linked()).rowCount).toBe(0)
    expect(
      (
        await owned.pool.query('SELECT FROM mail_feedback_events WHERE provider_event_id=$1', [
          event,
        ])
      ).rowCount,
    ).toBe(0)
  })

  it('purges expired calendar reply dedupe keys in batches and stops between batches on abort', async () => {
    const recipientDigest = 'a'.repeat(64)
    await db
      .insertInto('calendar_reply_dedupe')
      .values(
        Array.from({ length: 503 }, (_, index) => ({
          body_digest: index.toString(16).padStart(64, '0'),
          envelope_recipient_digest: recipientDigest,
          expires_at: new Date(now.epochMilliseconds + (index < 501 ? -1 : index - 501)),
        })),
      )
      .execute()
    const keys = () =>
      db
        .selectFrom('calendar_reply_dedupe')
        .select('body_digest')
        .where('envelope_recipient_digest', '=', recipientDigest)
        .orderBy('body_digest')
        .execute()

    const controller = new AbortController()
    const stoppedDb = db.withPlugin({
      transformQuery: ({ node }) => node,
      async transformResult({ result }) {
        if (result.numAffectedRows === 500n) controller.abort()
        return result
      },
    })
    const stoppedJob = notificationEmailCleanupJob({ db: stoppedDb, now: () => now })
    await expect(
      stoppedJob.handler(
        {},
        { id: 'synthetic-dedupe-cleanup', attempt: 1, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(await keys()).toHaveLength(3)

    const job = notificationEmailCleanupJob({ db, now: () => now })
    await job.handler(
      {},
      { id: 'synthetic-dedupe-cleanup', attempt: 2, signal: new AbortController().signal },
    )
    expect(await keys()).toEqual([{ body_digest: (502).toString(16).padStart(64, '0') }])
  })

  it('purges feedback events outside the 37-day retention window and keeps suppressions', async () => {
    const receivedAt = new Date(now.epochMilliseconds)
    const cutoff = now.subtract({ hours: 37 * 24 }).epochMilliseconds
    const requestId = randomUUID()
    const expired = randomUUID()
    const atCutoff = randomUUID()
    const recent = randomUUID()
    const email = 'feedback-cleanup@example.test'
    await recordMailFeedback(db, {
      requestId,
      receivedAt,
      secret: SECRET,
      events: (
        [
          { providerEventId: expired, type: 'hard_bounce', occurredAt: new Date(cutoff - 1) },
          { providerEventId: atCutoff, type: 'soft_bounce', occurredAt: new Date(cutoff) },
          { providerEventId: recent, type: 'soft_bounce', occurredAt: receivedAt },
        ] as const
      ).map((event) => ({ ...event, recipient: email, reason: null })),
    })
    const job = notificationEmailCleanupJob({ db, now: () => now })
    await job.handler(
      {},
      { id: 'synthetic-feedback-cleanup', attempt: 1, signal: new AbortController().signal },
    )
    expect(
      (
        await db
          .selectFrom('mail_feedback_events')
          .select('provider_event_id')
          .where('provider_event_id', 'in', [expired, atCutoff, recent])
          .execute()
      ).map((row) => row.provider_event_id),
    ).toEqual(expect.arrayContaining([atCutoff, recent]))
    expect(
      await db
        .selectFrom('mail_feedback_events')
        .select('provider_event_id')
        .where('provider_event_id', '=', expired)
        .executeTakeFirst(),
    ).toBeUndefined()
    expect(
      await db
        .selectFrom('mail_feedback_requests')
        .select('provider_request_id')
        .where('provider_request_id', '=', requestId)
        .executeTakeFirst(),
    ).toBeDefined()
    expect(
      await db
        .selectFrom('mail_suppressions')
        .select('reason')
        .where('recipient', '=', email)
        .executeTakeFirst(),
    ).toEqual({ reason: 'mail_hard_bounce' })
  })

  it('purges expired calendar reply mail across batches and accepts the same delivery as new', async () => {
    const { rows } = await owned.pool.query<{ now: Date }>('SELECT clock_timestamp() AS now')
    const dbNow = rows[0]?.now
    if (!dbNow) throw new Error('Database clock unavailable')
    const expiredAt = new Date(dbNow.getTime() - 3_600_000)
    const receivedAt = new Date(expiredAt.getTime() - 86_400_000)
    const deliveryKey = createHash('sha256').update('synthetic-expired-calendar-delivery').digest()
    const unexpiredKey = createHash('sha256').update('synthetic-live-calendar-delivery').digest()
    const encryptedPayload = Buffer.from('synthetic calendar reply ciphertext')
    const expired = {
      received_at: receivedAt,
      expires_at: expiredAt,
      outcome: 202,
      encrypted_payload: encryptedPayload,
      next_attempt_at: receivedAt,
    }
    const spool = () => db.selectFrom('calendar_reply_spool').selectAll().execute()
    await db
      .insertInto('calendar_reply_spool')
      .values([
        { ...expired, delivery_key: deliveryKey },
        ...Array.from({ length: 500 }, (_, i) => ({
          ...expired,
          delivery_key: createHash('sha256').update(`synthetic-calendar-backlog-${i}`).digest(),
        })),
      ])
      .execute()
    const generation = await setCalendarReplyEnablement(db, true)
    const admission = { generation, maxPendingRows: 2000, maxPendingBytes: 134217728 }
    await recordCalendarReplyReceipt(db, {
      ...admission,
      deliveryKey: unexpiredKey,
      receivedAt: dbNow,
      outcome: 202,
      encryptedPayload,
    })

    const job = notificationEmailCleanupJob({ db })
    await job.handler(
      {},
      { id: 'synthetic-spool-cleanup', attempt: 1, signal: new AbortController().signal },
    )
    const live = {
      delivery_key: unexpiredKey,
      enablement_generation: generation,
      received_at: dbNow,
      expires_at: new Date(dbNow.getTime() + 86_400_000),
      outcome: 202,
      encrypted_payload: encryptedPayload,
      next_attempt_at: dbNow,
      attempt_count: 0,
      processing_outcome: null,
      failure_reason: null,
    }
    expect(await spool()).toEqual([live])

    await expect(
      recordCalendarReplyReceipt(db, {
        ...admission,
        deliveryKey,
        receivedAt: dbNow,
        outcome: 400,
        encryptedPayload: null,
      }),
    ).resolves.toBe(400)
    expect(await spool()).toEqual(
      expect.arrayContaining([
        live,
        {
          ...live,
          enablement_generation: null,
          delivery_key: deliveryKey,
          outcome: 400,
          encrypted_payload: null,
          next_attempt_at: null,
        },
      ]),
    )
  })

  it('purges recurring admissions strictly older than two days in bounded batches', async () => {
    const { id, host } = await booked()
    const booking = await db
      .selectFrom('bookings')
      .select('event_type_id')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    if (!booking.event_type_id) throw new Error('Synthetic booking needs an event type')
    const oldestLocked = randomUUID()
    const nextBatch = randomUUID()
    const atCutoff = randomUUID()
    const recent = randomUUID()
    const cutoff = now.subtract({ hours: 48 }).epochMilliseconds
    const admission = {
      organization_id: host.organizationId,
      event_type_id: booking.event_type_id,
      actor_digest: createHash('sha256').update('synthetic-oauth-consent-id').digest(),
    }
    await db
      .insertInto('booking_series_admissions')
      .values([
        { ...admission, id: oldestLocked, admitted_at: new Date(cutoff - 3) },
        ...Array.from({ length: 500 }, () => ({ ...admission, admitted_at: new Date(cutoff - 2) })),
        { ...admission, id: nextBatch, admitted_at: new Date(cutoff - 1) },
        { ...admission, id: atCutoff, admitted_at: new Date(cutoff) },
        { ...admission, id: recent, admitted_at: new Date(cutoff + 1) },
      ])
      .execute()

    const job = notificationEmailCleanupJob({ db, now: () => now })
    const runCleanup = () =>
      job.handler({}, { id: 'synthetic-cleanup', attempt: 1, signal: new AbortController().signal })
    const remainingAdmissions = async () =>
      (
        await db
          .selectFrom('booking_series_admissions')
          .select('id')
          .where('event_type_id', '=', admission.event_type_id)
          .orderBy('admitted_at')
          .orderBy('id')
          .execute()
      ).map((row) => row.id)

    await db.transaction().execute(async (tx) => {
      await tx
        .selectFrom('booking_series_admissions')
        .select('id')
        .where('id', '=', oldestLocked)
        .forUpdate()
        .executeTakeFirstOrThrow()
      await runCleanup()
    })
    expect(await remainingAdmissions()).toEqual([oldestLocked, nextBatch, atCutoff, recent])

    const { series, first, second } = await createSeries(owned.pool, {
      organization: host.organizationId,
      event: booking.event_type_id,
    })
    try {
      const old = new Date(cutoff - 1)
      const seriesIdentity = { organization_id: host.organizationId, series_id: series }
      const replay = await db
        .insertInto('booking_series_receipts')
        .values({
          ...seriesIdentity,
          operation_kind: 'create',
          authority_scope: createHash('sha256').update('synthetic-authority').digest(),
          idempotency_key: createHash('sha256').update('synthetic-request-key').digest(),
          fingerprint: createHash('sha256').update('synthetic-request').digest(),
          affected_occurrence_ids: [first.occurrence, second.occurrence],
          result_booking_ids: [first.root, second.root],
          created_at: old,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      await db
        .insertInto('booking_series_notifications')
        .values([
          {
            ...seriesIdentity,
            row_type: 'receipt',
            kind: 'confirmation',
            sequence: 1,
            recipient_role: 'host',
            recipient_id: host.userId,
            outcome: 'delivered',
            sent_at: old,
            reported_ordinals: [1, 2],
            reported_link_states: ['no_conference', 'no_conference'],
          },
          {
            ...seriesIdentity,
            row_type: 'outbox',
            kind: 'confirmation',
            sequence: 1,
            due_at: old,
            attempts: 0,
            outbox_state: 'done',
          },
        ])
        .execute()

      await runCleanup()
      expect(await remainingAdmissions()).toEqual([atCutoff, recent])
      expect(
        await db
          .selectFrom('bookings')
          .select('event_type_id')
          .where('id', '=', id)
          .executeTakeFirst(),
      ).toEqual(booking)
      expect(
        await db
          .selectFrom('booking_series_receipts')
          .select('id')
          .where('series_id', '=', series)
          .execute(),
      ).toEqual([replay])
      expect(
        await db
          .selectFrom('booking_series_notifications')
          .select('row_type')
          .where('series_id', '=', series)
          .orderBy('row_type')
          .execute(),
      ).toEqual([{ row_type: 'outbox' }, { row_type: 'receipt' }])
    } finally {
      await owned.pool.query('DELETE FROM auth.organization WHERE id = $1', [host.organizationId])
    }
  })
})
