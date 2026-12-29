import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { inspect } from 'node:util'
import {
  type CaptureCalendarReplyTransition,
  calendarReplyEligibilityAtCreation,
  claimCalendarReplySpool,
  createDb,
  type Db,
  lockCalendarReplySpool,
  readCalendarReplyState,
  setCalendarReplyEnablement,
} from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createJobs } from '@hourmere/jobs'
import type { MailMessage } from '@hourmere/mail'
import {
  calendarReplyNoticeJob,
  captureCalendarReplyNotice,
  notificationEmailCleanupJob,
} from '@hourmere/notifications'
import {
  openCalendarReplyOrganizer,
  stageCalendarReplyOrganizer,
} from '@hourmere/scheduling/calendar-reply-organizer'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  entity,
  gmailReplyPart,
  replyType,
  wire,
} from '../../../packages/mail/src/fixtures/calendar-reply-mime.ts'
import { createApp } from './app.ts'
import { CALENDAR_REPLY_WORKER_JOB, calendarReplyWorkerJob } from './calendar-reply-worker.ts'
import { CALENDAR_REPLIES_PATH } from './routes/calendar-replies.ts'
import { startServer } from './server.ts'

const databaseUrl = process.env.DATABASE_URL
const domain = 'replies.example.test'
const trustedAuthservId = 'mx.receiver.example'
const attendeeAddress = 'Ada+tag@example.net'
const encryptionKey = Buffer.alloc(32, 21)
const ingressSecret = 'synthetic-calendar-worker-ingress-key'
const issuedAt = new Date('2026-12-11T17:30:00Z')
const receivedAt = new Date('2026-12-11T17:33:00Z')
const startAt = new Date('2026-12-15T17:30:00Z')
const endAt = new Date('2026-12-15T18:00:00Z')
const fixtureStamp = '20261211T173234Z'
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest()
const at = (seconds: number) => new Date(receivedAt.getTime() + seconds * 1_000)
const inviteFixture = readFileSync(
  new URL('../../../packages/mail/src/fixtures/itip-reply/gmail-accepted.ics', import.meta.url),
  'utf8',
)

function calendar({ bookingId, alias }: { bookingId: string; alias: string }) {
  return inviteFixture
    .replace('gmail-example@hourmere', `${bookingId}@hourmere`)
    .replace('rsvp%2Bfixture%40example.com', encodeURIComponent(alias))
    .replaceAll('\n', '\r\n')
}

function message(
  part: string,
  {
    from = attendeeAddress,
    authservId = trustedAuthservId,
    messageId,
  }: { from?: string; authservId?: string; messageId?: string } = {},
) {
  return Buffer.from(
    wire(
      `Authentication-Results: ${authservId}; dmarc=pass header.from=example.net`,
      `From: <${from}>`,
      'To: unrelated@example.test',
      ...(messageId ? [`Message-ID: <${messageId}>`] : []),
      'MIME-Version: 1.0',
      part,
    ),
  )
}

function reply(booking: Parameters<typeof calendar>[0]) {
  return message(gmailReplyPart(calendar(booking)))
}

function hasMailLeak(value: string, sensitive: string[]) {
  const lower = value.toLowerCase()
  return sensitive.some((marker) => lower.includes(marker.toLowerCase()))
}

async function findMailLeaks(db: Db, sensitive: string[]) {
  const { rows: tables } = await sql<{ schemaname: string; tablename: string }>`
    SELECT schemaname, tablename FROM pg_tables
    WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
  `.execute(db)
  const locations = new Set<string>()
  for (const { schemaname, tablename } of tables) {
    const { rows } = await sql<{ fields: Record<string, unknown> }>`
      SELECT to_jsonb(stored) AS fields FROM ${sql.id(schemaname, tablename)} AS stored
    `.execute(db)
    for (const { fields } of rows) {
      for (const [column, value] of Object.entries(fields)) {
        const location = `${schemaname}.${tablename}.${column}`
        // The pre-reply roster and REQUEST issuance already contain this exact address.
        if (
          value === attendeeAddress &&
          (location === 'public.booking_attendees.email' ||
            location === 'public.booking_notifications.calendar_reply_address')
        ) {
          continue
        }
        if (hasMailLeak(JSON.stringify(value), sensitive)) locations.add(location)
      }
    }
  }
  return [...locations].sort()
}

describe.skipIf(!databaseUrl)('calendar reply worker', () => {
  let database: TestDatabase
  let db: Db
  let organizationId: string
  let generation: string

  beforeAll(async () => {
    database = await createTestDatabase(databaseUrl as string, undefined, { tag: 'rsvp_worker' })
    db = createDb(database.pool)
    generation = await setCalendarReplyEnablement(db, true)
    organizationId = randomUUID()
    await db
      .insertInto('auth.organization')
      .values({
        id: organizationId,
        name: 'Calendar reply worker fixtures',
        slug: organizationId,
        createdAt: issuedAt,
      })
      .execute()
    // Each test can opt a single booking into a real PostgreSQL lock-timeout error.
    await database.pool.query(`
      CREATE TABLE test_calendar_reply_locked_bookings (booking_id uuid PRIMARY KEY);
      CREATE FUNCTION test_calendar_reply_lock_timeout() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM test_calendar_reply_locked_bookings WHERE booking_id = NEW.booking_id) THEN
          RAISE EXCEPTION 'synthetic lock timeout' USING ERRCODE = '55P03';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER test_calendar_reply_lock_timeout
      BEFORE INSERT ON booking_attendee_replies
      FOR EACH ROW EXECUTE FUNCTION test_calendar_reply_lock_timeout();
    `)
  })

  afterAll(async () => {
    await database?.drop()
  })

  async function fixture(
    issuance: 'accepted' | 'pending' | 'missing' = 'accepted',
    receiptTime = receivedAt,
  ) {
    const offset = receiptTime.getTime() - receivedAt.getTime()
    const shift = (time: Date) => new Date(time.getTime() + offset)
    const bookingId = randomUUID()
    const scope = { organizationId, bookingRootId: bookingId }
    const secret = 'synthetic-calendar-worker-organizer-key'
    const { protectedOrganizer, tokenDigest } = stageCalendarReplyOrganizer(
      { secret, domain, localPart: 'rsvp' },
      scope,
    )
    const { address: alias } = openCalendarReplyOrganizer(secret, scope, protectedOrganizer)
    await db
      .insertInto('bookings')
      .values({
        id: bookingId,
        organization_id: organizationId,
        ical_organizer_name: 'Reply organizer',
        ical_organizer_email: protectedOrganizer,
        ...calendarReplyEligibilityAtCreation(tokenDigest),
        title: 'Calendar reply worker fixture',
        source: 'web',
        start_at: shift(startAt),
        end_at: shift(endAt),
      })
      .execute()
    const { id: attendeeId } = await db
      .insertInto('booking_attendees')
      .values({
        booking_id: bookingId,
        name: 'Calendar reply fixture',
        email: attendeeAddress,
        time_zone: 'UTC',
        is_booker: true,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    if (issuance !== 'missing') {
      await db
        .insertInto('booking_notifications')
        .values({
          booking_id: bookingId,
          kind: 'confirmed',
          recipient: `attendee:${attendeeId}`,
          calendar_reply_organization_id: organizationId,
          calendar_reply_booking_root_id: bookingId,
          calendar_reply_attendee_id: attendeeId,
          calendar_reply_organizer_digest: sha256(alias).toString('hex'),
          calendar_reply_sequence: 0,
          calendar_reply_address: attendeeAddress,
          calendar_reply_issued_at: shift(issuedAt),
          calendar_reply_smtp_accepted_at: issuance === 'accepted' ? shift(issuedAt) : null,
        })
        .execute()
    }
    return { alias, bookingId, organizationId, attendeeId }
  }

  function signedDelivery(
    raw: Buffer,
    envelope: string,
    id: string,
    time: Date,
    envelopeFrom = '',
  ): RequestInit {
    const timestamp = String(Math.floor(time.getTime() / 1_000))
    const signature = createHmac('sha256', ingressSecret)
      .update(['v1', timestamp, id, envelope, envelopeFrom, sha256(raw).toString('hex')].join('\n'))
      .digest('hex')
    return {
      method: 'POST',
      headers: {
        'Content-Type': 'message/rfc822',
        'Hourmere-Inbound-Timestamp': timestamp,
        'Hourmere-Inbound-Delivery-Id': id,
        'Hourmere-Envelope-To': envelope,
        'Hourmere-Envelope-From': envelopeFrom,
        'Hourmere-Inbound-Signature': `v1=${signature}`,
      },
      body: raw,
    }
  }

  async function spool(
    raw: Buffer,
    envelope: string,
    id = randomUUID(),
    time = receivedAt,
    envelopeFrom = '',
  ) {
    const app = createApp({
      checkDb: async () => {},
      authHandler: async () => new Response(null, { status: 404 }),
      resolveCaller: async () => ({ ok: false as const, error: 'unauthorized', setCookie: [] }),
      publicUrl: 'https://hourmere.invalid',
      calendarReplyIngress: {
        db,
        domain,
        generation,
        localPart: 'rsvp',
        maxPendingRows: 2000,
        maxPendingBytes: 134217728,
        secret: ingressSecret,
        maxBytes: 1024 * 1024,
        encryptionKey,
        now: () => time.getTime(),
      },
    })
    const response = await app.request(
      CALENDAR_REPLIES_PATH,
      signedDelivery(raw, envelope, id, time, envelopeFrom),
    )
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({})
    return id
  }

  function receipt(id: string) {
    return db
      .selectFrom('calendar_reply_spool')
      .selectAll()
      .where('delivery_key', '=', sha256(id))
      .executeTakeFirstOrThrow()
  }

  async function expectTerminal(
    id: string,
    outcome: string,
    attempts = 1,
    reason: string | null = null,
  ) {
    expect(await receipt(id)).toMatchObject({
      outcome: 202,
      processing_outcome: outcome,
      failure_reason: reason,
      attempt_count: attempts,
      encrypted_payload: null,
      next_attempt_at: null,
    })
  }

  function run({
    time = receivedAt,
    enabled = true,
    key = encryptionKey,
    monotonicNow,
    captureTransition,
  }: {
    time?: Date
    enabled?: boolean
    key?: Buffer
    monotonicNow?: () => number
    captureTransition?: CaptureCalendarReplyTransition
  } = {}) {
    const job = calendarReplyWorkerJob(
      enabled
        ? {
            db,
            domain,
            generation,
            trustedAuthservId,
            encryptionKey: key,
            now: () => time,
            monotonicNow,
            captureTransition,
          }
        : undefined,
    )
    return job.handler({}, { id: randomUUID(), attempt: 1, signal: new AbortController().signal })
  }

  it('stops claiming at the deadline and drains more than 20 due receipts on the next run', async () => {
    const booking = await fixture()
    const raw = reply(booking)
    const first = await spool(raw, booking.alias)
    const rest = []
    for (let i = 0; i < 21; i++) {
      rest.push(await spool(raw, booking.alias, randomUUID(), at(1)))
    }

    let elapsed = 0
    await run({
      time: at(1),
      monotonicNow: () => elapsed,
      captureTransition: async () => {
        elapsed += 45_000
      },
    })
    await expectTerminal(first, 'changed')
    for (const id of rest) {
      expect(await receipt(id)).toMatchObject({ attempt_count: 0, next_attempt_at: at(1) })
    }

    await run({ time: at(1) })
    for (const id of rest) await expectTerminal(id, 'duplicate')
  })

  it('processes signed wire bytes using the envelope and retains a terminal receipt on replay', async () => {
    const booking = await fixture()
    const id = await spool(reply(booking), booking.alias)
    expect((await receipt(id)).encrypted_payload).toBeInstanceOf(Buffer)

    await run()
    await expectTerminal(id, 'changed')
    expect(await readCalendarReplyState(db, booking)).toMatchObject([
      { attendee_id: booking.attendeeId, partstat: 'ACCEPTED', received_at: receivedAt },
    ])

    const completed = await receipt(id)
    const other = await fixture()
    await spool(reply(other), other.alias, id, at(120))
    await run({ time: at(120) })
    expect(await receipt(id)).toEqual(completed)
    expect(await readCalendarReplyState(db, other)).toEqual([])

    await spool(reply(other), other.alias, id, at(86_400))
    expect(await receipt(id)).toMatchObject({
      received_at: at(86_400),
      attempt_count: 0,
      processing_outcome: null,
      failure_reason: null,
    })
    await run({ time: at(86_400) })
    await expectTerminal(id, 'changed')
    expect(await readCalendarReplyState(db, other)).toMatchObject([
      { partstat: 'ACCEPTED', received_at: at(86_400) },
    ])
  })

  it('rejects a signed alias and organizer paired with another root UID in the same space', async () => {
    const routed = await fixture()
    const other = await fixture()
    const raw = reply({ bookingId: other.bookingId, alias: routed.alias })
    const id = await spool(raw, routed.alias)

    await run()

    await expectTerminal(id, 'uid_mismatch')
    expect(await readCalendarReplyState(db, routed)).toEqual([])
    expect(await readCalendarReplyState(db, other)).toEqual([])
  })

  it('rejects an aligned sender whose matching attendee address was never on the roster', async () => {
    const booking = await fixture()
    const uninvited = 'uninvited@example.net'
    const ics = calendar(booking).replace('Ada%2Btag@example.net', uninvited)
    const raw = message(gmailReplyPart(ics), { from: uninvited })
    const id = await spool(raw, booking.alias)

    await run()

    await expectTerminal(id, 'unknown_attendee')
    expect(await readCalendarReplyState(db, booking)).toEqual([])
  })

  it.each([
    'ineligible',
    'unauthenticated',
    'invalid_mime',
    'invalid_itip',
    'method_mismatch',
    'uid_mismatch',
    'organizer_mismatch',
    'unknown_attendee',
    'inactive_revision',
    'future_sequence',
    'unissued',
    'outside_window',
  ])('erases accepted raw mail after the terminal %s outcome', async (outcome) => {
    const booking = await fixture(outcome === 'unissued' ? 'missing' : 'accepted')
    const ics = calendar(booking)
    let raw = reply(booking)
    switch (outcome) {
      case 'ineligible':
        await db
          .updateTable('bookings')
          .set({ calendar_reply_eligible: false })
          .where('id', '=', booking.bookingId)
          .execute()
        break
      case 'unauthenticated':
        raw = message(gmailReplyPart(ics), { authservId: 'mail.untrusted.example' })
        break
      case 'invalid_mime':
        raw = message(entity(['Content-Type: text/plain'], 'Accepted'))
        break
      case 'invalid_itip':
        raw = message(gmailReplyPart(ics.replace('METHOD:REPLY', 'METHOD:COUNTER')))
        break
      case 'method_mismatch':
        raw = message(entity([replyType.replace('method=REPLY', 'method=CANCEL')], ics))
        break
      case 'uid_mismatch':
        raw = message(gmailReplyPart(ics.replace('@hourmere', '@wrong.example')))
        break
      case 'organizer_mismatch':
        raw = message(gmailReplyPart(calendar({ ...booking, alias: `rsvp+wrong@${domain}` })))
        break
      case 'unknown_attendee':
        raw = message(gmailReplyPart(ics), { from: 'other@example.net' })
        break
      case 'inactive_revision':
        await db
          .updateTable('bookings')
          .set({ status: 'cancelled', cancelled_at: receivedAt })
          .where('id', '=', booking.bookingId)
          .execute()
        break
      case 'future_sequence':
        raw = message(gmailReplyPart(ics.replace('END:VEVENT', 'SEQUENCE:1\r\nEND:VEVENT')))
        break
      case 'outside_window':
        raw = message(gmailReplyPart(ics.replace(fixtureStamp, '20261211T174000Z')))
        break
    }

    const id = await spool(raw, booking.alias)
    const captureTransition = vi.fn<CaptureCalendarReplyTransition>()
    await run({ captureTransition })
    await expectTerminal(id, outcome)
    expect(await readCalendarReplyState(db, booking)).toEqual([])
    expect(captureTransition).not.toHaveBeenCalled()
  })

  it('records a safe terminal failure for unreadable ciphertext', async () => {
    const booking = await fixture()
    const id = await spool(reply(booking), booking.alias)
    await run({ key: Buffer.alloc(32, 50) })
    await expectTerminal(id, 'failed', 1, 'unreadable_payload')
    expect(await readCalendarReplyState(db, booking)).toEqual([])
  })

  it('backs off on a database lock timeout and retries with the original receipt time', async () => {
    const booking = await fixture()
    await database.pool.query('INSERT INTO test_calendar_reply_locked_bookings VALUES ($1)', [
      booking.bookingId,
    ])
    const raw = reply(booking)
    const id = await spool(raw, booking.alias)
    const ciphertext = (await receipt(id)).encrypted_payload

    await run()
    expect(await receipt(id)).toMatchObject({
      processing_outcome: null,
      failure_reason: null,
      attempt_count: 1,
      next_attempt_at: at(60),
      encrypted_payload: ciphertext,
    })
    expect(await readCalendarReplyState(db, booking)).toEqual([])
    expect(
      await db
        .selectFrom('calendar_reply_dedupe')
        .select('body_digest')
        .where('body_digest', '=', sha256(raw).toString('hex'))
        .execute(),
    ).toEqual([])

    await database.pool.query(
      'DELETE FROM test_calendar_reply_locked_bookings WHERE booking_id = $1',
      [booking.bookingId],
    )
    await run({ time: at(59) })
    expect((await receipt(id)).attempt_count).toBe(1)
    expect(await readCalendarReplyState(db, booking)).toEqual([])

    await run({ time: at(60) })
    await expectTerminal(id, 'changed', 2)
    expect(await readCalendarReplyState(db, booking)).toMatchObject([
      { partstat: 'ACCEPTED', received_at: receivedAt },
    ])
  })

  it('retries pending issuance and completes after durable SMTP acceptance', async () => {
    const booking = await fixture('pending')
    const id = await spool(reply(booking), booking.alias)
    await run()
    expect(await receipt(id)).toMatchObject({ processing_outcome: null, attempt_count: 1 })
    expect(await readCalendarReplyState(db, booking)).toEqual([])

    await db
      .updateTable('booking_notifications')
      .set({ calendar_reply_smtp_accepted_at: at(30) })
      .where('booking_id', '=', booking.bookingId)
      .execute()
    await run({ time: at(60) })
    await expectTerminal(id, 'changed', 2)
  })

  it('exhausts bounded retries and saves a redacted failure without raw mail', async () => {
    const booking = await fixture()
    await database.pool.query('INSERT INTO test_calendar_reply_locked_bookings VALUES ($1)', [
      booking.bookingId,
    ])
    const id = await spool(reply(booking), booking.alias)
    const attemptTimes = [0, 60, 180, 420, 900]
    for (const [index, seconds] of attemptTimes.entries()) {
      await run({ time: at(seconds) })
      const next = attemptTimes[index + 1]
      if (next !== undefined) {
        expect(await receipt(id)).toMatchObject({
          processing_outcome: null,
          failure_reason: null,
          attempt_count: index + 1,
          next_attempt_at: at(next),
        })
        expect((await receipt(id)).encrypted_payload).toBeInstanceOf(Buffer)
      }
    }
    await expectTerminal(id, 'failed', 5, 'retry_exhausted')
    await run({ time: at(1800) })
    await expectTerminal(id, 'failed', 5, 'retry_exhausted')
    expect(await readCalendarReplyState(db, booking)).toEqual([])
  })

  it('recovers abandoned claims and terminates an abandoned final attempt', async () => {
    const booking = await fixture()
    const id = await spool(reply(booking), booking.alias)
    const attemptTimes = [0, 60, 180, 420, 900]
    for (const [index, seconds] of attemptTimes.entries()) {
      // Each durable claim stands in for a process that stops before its processing transaction starts.
      expect(await claimCalendarReplySpool(db, at(seconds), generation)).toMatchObject({
        deliveryKey: sha256(id),
        attemptCount: index + 1,
      })
    }
    const lastClaim = await receipt(id)
    expect(lastClaim.processing_outcome).toBeNull()
    expect(lastClaim.encrypted_payload).toBeInstanceOf(Buffer)

    await run({ time: at(1380) })
    await expectTerminal(id, 'failed', 5, 'retry_exhausted')
    expect(await readCalendarReplyState(db, booking)).toEqual([])
  })

  it('deduplicates delivery replays and MTA resends without another state write or notice', async () => {
    const booking = await fixture()
    const userId = randomUUID()
    const hostEmail = 'calendar-worker-host@example.test'
    await db
      .insertInto('auth.user')
      .values({
        id: userId,
        name: 'Booking host',
        email: hostEmail,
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
        createdAt: issuedAt,
      })
      .execute()
    await db
      .insertInto('booking_hosts')
      .values({ booking_id: booking.bookingId, user_id: userId })
      .execute()

    const messages: MailMessage[] = []
    const notice = calendarReplyNoticeJob({
      db,
      enabled: true,
      mailer: { send: async (message) => void messages.push(message) },
      limits: { mailMaxPerHour: 0 },
      secret: 'synthetic-calendar-worker-notice-key',
    })
    const queue = createJobs({
      connectionString: database.url,
      definitions: [notice],
      migrate: true,
      work: false,
    })
    const logSpies = (['debug', 'info', 'log', 'warn', 'error'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    )
    try {
      await queue.start()
      const captureTransition = captureCalendarReplyNotice(queue, true)
      const envelopeFrom = 'private-calendar-envelope@example.test'
      const privateText = 'private-calendar-reply-body-canary'
      const ics = calendar(booking)
        .replace('ACCEPTED', 'DECLINED')
        .replace('END:VEVENT', `COMMENT:${privateText}\r\nEND:VEVENT`)
      const part = gmailReplyPart(ics)
      const raw = message(part, { messageId: 'original@example.net' })
      const token = booking.alias.slice('rsvp+'.length, booking.alias.indexOf('@'))
      const markers = [token, attendeeAddress, envelopeFrom, privateText]
      const sensitive = [
        ...markers,
        ...[...markers, token.toUpperCase()].map((marker) => Buffer.from(marker).toString('hex')),
        raw.toString('base64'),
      ]
      const original = await spool(
        raw,
        booking.alias.toUpperCase(),
        randomUUID(),
        receivedAt,
        envelopeFrom,
      )
      expect((await receipt(original)).encrypted_payload).toBeInstanceOf(Buffer)
      expect(await findMailLeaks(db, sensitive)).toEqual([])
      await run({ captureTransition })
      await expectTerminal(original, 'changed')

      const readStateRow = () =>
        db
          .selectFrom('booking_attendee_replies')
          .selectAll()
          .select(sql<string>`xmin::text`.as('row_version'))
          .where('booking_id', '=', booking.bookingId)
          .executeTakeFirstOrThrow()
      const before = await readStateRow()
      expect(before).toMatchObject({ attendee_id: booking.attendeeId, partstat: 'DECLINED' })

      const queuedNotices = async () =>
        (
          await sql<{ id: string; data: unknown }>`
        SELECT id, data FROM pgboss.job
        WHERE name = ${notice.name} AND data->>'bookingId' = ${booking.bookingId}
      `.execute(db)
        ).rows
      const queued = await queuedNotices()
      expect(queued).toHaveLength(1)
      for (const { id, data } of queued) {
        await notice.handler(notice.payload.parse(data), {
          id,
          attempt: 1,
          signal: new AbortController().signal,
        })
      }
      expect(messages.map(({ to }) => to)).toEqual([hostEmail])

      const terminal = await receipt(original)
      await spool(raw, booking.alias.toUpperCase(), original, at(1), envelopeFrom)
      await run({ time: at(1), captureTransition })
      expect(await receipt(original)).toEqual(terminal)
      expect(await readStateRow()).toEqual(before)
      expect(await queuedNotices()).toEqual(queued)

      const resend = await spool(raw, booking.alias, randomUUID(), at(1))
      await run({ time: at(1), captureTransition })
      await expectTerminal(resend, 'duplicate')
      expect(await readStateRow()).toEqual(before)
      expect(await queuedNotices()).toEqual(queued)

      // A new Message-ID changes the body digest and reaches the RSVP ordering check.
      const rebuilt = message(part, { messageId: 'resend@example.net' })
      const semanticResend = await spool(rebuilt, booking.alias, randomUUID(), at(2))
      await run({ time: at(2), captureTransition })
      await expectTerminal(semanticResend, 'duplicate')
      expect(await readStateRow()).toEqual(before)
      expect(await queuedNotices()).toEqual(queued)

      // Revoking the route proves dedupe runs before matching and the RSVP watermark.
      await db
        .updateTable('bookings')
        .set({ calendar_reply_eligible: false })
        .where('id', '=', booking.bookingId)
        .execute()
      const afterRevocation = await spool(raw, booking.alias.toUpperCase(), randomUUID(), at(3))
      await run({ time: at(3), captureTransition })
      await expectTerminal(afterRevocation, 'duplicate')
      expect(await readStateRow()).toEqual(before)
      expect(await queuedNotices()).toEqual(queued)

      const finalSensitive = [...sensitive, rebuilt.toString('base64')]
      expect(await findMailLeaks(db, finalSensitive)).toEqual([])
      expect(hasMailLeak(inspect(messages, { depth: null }), finalSensitive)).toBe(false)
      expect(
        logSpies.some((spy) =>
          spy.mock.calls.some((args) => {
            const logged = args.map((arg) => (Buffer.isBuffer(arg) ? arg.toString('utf8') : arg))
            return hasMailLeak(
              inspect(logged, { depth: null, maxStringLength: null }),
              finalSensitive,
            )
          }),
        ),
        'calendar reply data appeared in application logs',
      ).toBe(false)
    } finally {
      try {
        await queue.stop()
      } finally {
        for (const spy of logSpies) spy.mockRestore()
      }
    }
  })

  it('keeps the newest DTSTAMP across delayed and conflicting messages', async () => {
    const booking = await fixture()
    const ics = calendar(booking)
    const newest = await spool(reply(booking), booking.alias)
    await run()
    await expectTerminal(newest, 'changed')

    const decline = ics.replace('PARTSTAT=ACCEPTED', 'PARTSTAT=DECLINED')
    const stale = await spool(
      message(gmailReplyPart(decline.replace(fixtureStamp, '20261211T173200Z'))),
      booking.alias,
      randomUUID(),
      at(1),
    )
    const conflict = await spool(
      message(gmailReplyPart(decline)),
      booking.alias,
      randomUUID(),
      at(2),
    )
    await run({ time: at(2) })
    await expectTerminal(stale, 'stale')
    await expectTerminal(conflict, 'conflict')
    expect(await readCalendarReplyState(db, booking)).toMatchObject([
      { partstat: 'ACCEPTED', dtstamp: new Date('2026-12-11T17:32:34Z') },
    ])
  })

  it('lets concurrent workers skip a locked head and terminally process each row once', async () => {
    const first = await fixture()
    const second = await fixture()
    const firstId = await spool(reply(first), first.alias)
    const secondId = await spool(reply(second), second.alias, randomUUID(), at(1))
    const client = await database.pool.connect()
    let workers: Promise<PromiseSettledResult<void>[]> | undefined
    try {
      await client.query('BEGIN')
      await client.query(
        'SELECT delivery_key FROM calendar_reply_spool WHERE delivery_key = $1 FOR UPDATE',
        [sha256(firstId)],
      )
      workers = Promise.allSettled([run({ time: at(1) }), run({ time: at(1) })])
      await vi.waitFor(() => expectTerminal(secondId, 'changed'), { timeout: 2_000 })
      expect((await receipt(firstId)).processing_outcome).toBeNull()
    } finally {
      try {
        await client.query('ROLLBACK')
      } finally {
        client.release()
        await workers
      }
    }
    expect(await workers).toEqual([
      { status: 'fulfilled', value: undefined },
      { status: 'fulfilled', value: undefined },
    ])
    await Promise.all([run({ time: at(2) }), run({ time: at(2) })])
    await expectTerminal(firstId, 'changed')
    await expectTerminal(secondId, 'changed')
    expect(await readCalendarReplyState(db, first)).toHaveLength(1)
    expect(await readCalendarReplyState(db, second)).toHaveLength(1)
  })

  it('queues only a host notice with Google, Microsoft and CalDAV write-back enabled', async () => {
    const server = await startServer({
      DATABASE_URL: database.url,
      PORT: '0',
      PUBLIC_URL: 'http://localhost',
      BETTER_AUTH_SECRET: randomBytes(32).toString('base64'),
      HOURMERE_ROLE: 'all',
      CALENDAR_REPLIES_ENABLED: 'true',
      CALENDAR_REPLY_DOMAIN: domain,
      CALENDAR_REPLY_INGRESS_SECRET: ingressSecret,
      CALENDAR_REPLY_TRUSTED_AUTHSERV_ID: trustedAuthservId,
      SMTP_URL: 'smtp://127.0.0.1:1',
      MAIL_FROM: 'Hourmere <bookings@example.test>',
      GOOGLE_CALENDAR_CLIENT_ID: 'synthetic-google-client',
      GOOGLE_CALENDAR_CLIENT_SECRET: 'synthetic-google-secret',
      MICROSOFT_CALENDAR_CLIENT_ID: 'synthetic-microsoft-client',
      MICROSOFT_CALENDAR_CLIENT_SECRET: 'synthetic-microsoft-secret',
      CALENDAR_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    })
    const queue = createJobs({
      connectionString: database.url,
      definitions: [calendarReplyWorkerJob()],
      migrate: false,
      work: false,
    })
    try {
      await queue.start()
      const now = new Date()
      const booking = await fixture('accepted', now)
      for (const provider of ['google', 'microsoft', 'caldav']) {
        const userId = randomUUID()
        await db
          .insertInto('auth.user')
          .values({
            id: userId,
            name: provider,
            email: `${userId}@example.test`,
            emailVerified: false,
          })
          .execute()
        await db
          .insertInto('booking_hosts')
          .values({ booking_id: booking.bookingId, user_id: userId })
          .execute()
        const connection = await db
          .insertInto('calendar_connections')
          .values({
            user_id: userId,
            provider,
            external_account_id: provider,
            // This fixture exercises the outbox. Unreadable credentials keep an
            // accidental job from reaching any external transport.
            credentials: Buffer.from('synthetic offline connection'),
          })
          .returning('id')
          .executeTakeFirstOrThrow()
        const target = await db
          .insertInto('calendars')
          .values({
            connection_id: connection.id,
            external_id: provider,
            name: provider,
            access_role: provider === 'caldav' ? 'writer' : 'owner',
            check_conflicts: false,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
        await db
          .insertInto('booking_calendar_targets')
          .values({ root_booking_id: booking.bookingId, user_id: userId, calendar_id: target.id })
          .execute()
        await db
          .insertInto('booking_calendar_events')
          .values({
            booking_id: booking.bookingId,
            calendar_id: target.id,
            external_event_id: provider,
          })
          .execute()
      }
      const calendarState = () =>
        Promise.all([
          db
            .selectFrom('booking_calendar_targets')
            .selectAll()
            .where('root_booking_id', '=', booking.bookingId)
            .orderBy('calendar_id')
            .execute(),
          db
            .selectFrom('booking_calendar_events')
            .selectAll()
            .where('booking_id', '=', booking.bookingId)
            .orderBy('calendar_id')
            .execute(),
        ])
      const originalCalendarState = await calendarState()
      const stamp = now
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}Z$/, 'Z')
      const ics = calendar(booking).replace(fixtureStamp, stamp).replace('ACCEPTED', 'DECLINED')
      const id = randomUUID()
      const response = await fetch(
        `http://127.0.0.1:${server.port}${CALENDAR_REPLIES_PATH}`,
        signedDelivery(message(gmailReplyPart(ics)), booking.alias, id, now),
      )
      expect(response.status).toBe(202)
      await response.json()
      await queue.enqueue(CALENDAR_REPLY_WORKER_JOB, {})
      await vi.waitFor(() => expectTerminal(id, 'changed'), { timeout: 10_000 })
      const { rows } = await sql<{ name: string; data: { attendeeId: string; partstat: string } }>`
        SELECT name, data FROM pgboss.job
        WHERE data->>'bookingId' = ${booking.bookingId}
           OR data->>'rootBookingId' = ${booking.bookingId}
           OR data->>'bookingRootId' = ${booking.bookingId}
           OR singleton_key = ${booking.bookingId}
      `.execute(db)
      expect(rows).toMatchObject([
        {
          name: 'calendar-reply-notice-v1',
          data: { attendeeId: booking.attendeeId, partstat: 'DECLINED' },
        },
      ])
      expect(await calendarState()).toEqual(originalCalendarState)
    } finally {
      await queue.stop().finally(() => server.close())
    }
  }, 30_000)

  it('fences queued and claimed replies across disable and re-enable before dedupe or RSVP writes', async () => {
    const booking = await fixture()
    const raw = reply(booking)
    const claimed = await spool(raw, booking.alias)
    const old = generation
    expect(await setCalendarReplyEnablement(db, true)).toBe(old)
    const claim = await claimCalendarReplySpool(db, receivedAt, old)
    if (!claim) throw new Error('Expected a durable claim')
    const queued = await spool(raw, booking.alias)
    const legacy = await spool(raw, booking.alias)
    await db
      .updateTable('calendar_reply_spool')
      .set({ enablement_generation: null })
      .where('delivery_key', '=', sha256(legacy))
      .execute()
    await setCalendarReplyEnablement(db, false)
    await run()
    expect((await receipt(queued)).attempt_count).toBe(0)
    generation = await setCalendarReplyEnablement(db, true)
    expect(generation).not.toBe(old)
    expect(
      await db.transaction().execute((trx) => lockCalendarReplySpool(trx, claim, receivedAt)),
    ).toBeUndefined()
    const captureTransition = vi.fn<CaptureCalendarReplyTransition>()
    await run({ time: at(60), captureTransition })
    await expectTerminal(claimed, 'ineligible', 1)
    await expectTerminal(queued, 'ineligible', 0)
    await expectTerminal(legacy, 'ineligible', 0)
    expect(await readCalendarReplyState(db, booking)).toEqual([])
    expect(captureTransition).not.toHaveBeenCalled()

    await spool(raw, booking.alias, queued, at(61))
    await expectTerminal(queued, 'ineligible', 0)
    const fresh = await spool(raw, booking.alias, randomUUID(), at(61))
    expect(await claimCalendarReplySpool(db, at(61), old)).toBeUndefined()
    await run({ time: at(61), captureTransition })
    await expectTerminal(fresh, 'changed')
    expect(captureTransition).toHaveBeenCalledOnce()
  })

  it('leaves pending rows untouched when disabled and still purges expired mail', async () => {
    const booking = await fixture()
    const id = await spool(reply(booking), booking.alias)
    const pending = await receipt(id)
    const captureTransition = vi.fn<CaptureCalendarReplyTransition>()
    await run({ enabled: false, captureTransition })
    expect(await receipt(id)).toEqual(pending)
    expect(await readCalendarReplyState(db, booking)).toEqual([])
    expect(captureTransition).not.toHaveBeenCalled()

    const expired = await spool(reply(booking), booking.alias, randomUUID(), new Date(0))
    await notificationEmailCleanupJob({ db }).handler(
      {},
      { id: randomUUID(), attempt: 1, signal: new AbortController().signal },
    )
    expect(
      await db
        .selectFrom('calendar_reply_spool')
        .select('delivery_key')
        .where('delivery_key', '=', sha256(expired))
        .executeTakeFirst(),
    ).toBeUndefined()
  })
})
