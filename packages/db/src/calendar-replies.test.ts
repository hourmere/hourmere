import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  type CalendarReplyInput,
  readCalendarReplyState,
  recordCalendarReply,
} from './calendar-replies.ts'
import { createDb, type Db } from './index.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'

const serverUrl = process.env.DATABASE_URL
const issuedAt = new Date('2042-01-02T08:00:00Z')
const startAt = new Date('2042-01-02T09:00:00Z')
const endAt = new Date('2042-01-02T09:30:00Z')
const receivedAt = new Date('2042-01-02T08:10:00Z')
const defaultStamp = new Date('2042-01-02T08:01:00Z')
const mailbox = 'Attendee@example.test'
const organizer = 'Organizer@example.test'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

type ReplyFixture = CalendarReplyInput & { attendeeId: string }

describe.skipIf(!serverUrl)('calendar reply persistence', () => {
  let owned: TestDatabase
  let db: Db
  let organizationId: string
  let otherOrganizationId: string

  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string, undefined, { tag: 'calendar_replies' })
    db = createDb(owned.pool)
    organizationId = randomUUID()
    otherOrganizationId = randomUUID()
    await owned.pool.query(
      `
      INSERT INTO auth.organization (id, name, slug, "createdAt")
      VALUES ($1, 'Calendar replies', 'calendar-replies', now()), ($2, 'Other tenant', 'other-tenant', now())
    `,
      [organizationId, otherOrganizationId],
    )
  })

  afterAll(async () => {
    await owned?.drop()
  })

  async function booking(fields: { rootId?: string; tokenDigest?: string } = {}) {
    const { id } = await db
      .insertInto('bookings')
      .values({
        organization_id: organizationId,
        title: 'Calendar reply fixture',
        source: 'web',
        start_at: startAt,
        end_at: endAt,
        rescheduled_from_id: fields.rootId ?? null,
        ical_organizer_name: 'Example Organizer',
        ical_organizer_email: 'Organizer@EXAMPLE.TEST',
        calendar_reply_eligible: fields.tokenDigest !== undefined,
        calendar_reply_token_digest: fields.tokenDigest ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return id
  }

  async function attendee(bookingId: string, email = mailbox) {
    const { id } = await db
      .insertInto('booking_attendees')
      .values({
        booking_id: bookingId,
        name: 'Example Attendee',
        email,
        time_zone: 'UTC',
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return id
  }

  function issuanceId(reply: ReplyFixture) {
    return {
      booking_id: reply.bookingId,
      kind: reply.sequence === 0 ? 'confirmed' : 'rescheduled',
      recipient: `attendee:${reply.attendeeId}`,
    }
  }

  async function issue(reply: ReplyFixture, accepted = true, address = mailbox) {
    await db
      .insertInto('booking_notifications')
      .values({
        ...issuanceId(reply),
        calendar_reply_organization_id: reply.organizationId,
        calendar_reply_booking_root_id: reply.bookingRootId,
        calendar_reply_attendee_id: reply.attendeeId,
        calendar_reply_organizer_digest: digest(reply.organizer),
        calendar_reply_sequence: reply.sequence,
        calendar_reply_address: address,
        calendar_reply_issued_at: issuedAt,
        calendar_reply_smtp_accepted_at: accepted ? issuedAt : null,
      })
      .execute()
  }

  async function fixture(
    issuance: 'accepted' | 'pending' | 'none' = 'accepted',
  ): Promise<ReplyFixture> {
    const tokenDigest = digest(randomUUID())
    const bookingId = await booking({ tokenDigest })
    const reply: ReplyFixture = {
      organizationId,
      bookingRootId: bookingId,
      bookingId,
      attendeeId: await attendee(bookingId),
      attendeeAddress: mailbox,
      tokenDigest,
      organizer,
      sequence: 0,
      partstat: 'ACCEPTED',
      dtstamp: defaultStamp,
      receivedAt,
    }
    if (issuance !== 'none') await issue(reply, issuance === 'accepted')
    return reply
  }

  it('keeps the latest DTSTAMP when older replies arrive afterward', async () => {
    const reply = await fixture()
    const newer = {
      ...reply,
      partstat: 'DECLINED' as const,
      dtstamp: new Date('2042-01-02T08:02:00Z'),
    }
    expect(await recordCalendarReply(db, reply)).toBe('changed')
    expect(await recordCalendarReply(db, newer)).toBe('changed')
    expect(
      await recordCalendarReply(db, { ...reply, receivedAt: new Date('2042-01-02T08:30:00Z') }),
    ).toBe('stale')
    expect(await readCalendarReplyState(db, reply)).toEqual([
      {
        booking_root_id: reply.bookingRootId,
        attendee_id: reply.attendeeId,
        partstat: 'DECLINED',
        sequence: 0,
        dtstamp: newer.dtstamp,
        received_at: receivedAt,
      },
    ])
  })

  it('keeps equal stamps idempotent and distinguishes an advance from a status change', async () => {
    const reply = await fixture()
    expect(await recordCalendarReply(db, reply)).toBe('changed')
    expect(
      await recordCalendarReply(db, { ...reply, receivedAt: new Date('2042-01-02T08:11:00Z') }),
    ).toBe('duplicate')
    expect(await recordCalendarReply(db, { ...reply, partstat: 'TENTATIVE' })).toBe('conflict')
    expect(await readCalendarReplyState(db, reply)).toMatchObject([
      { partstat: 'ACCEPTED', received_at: receivedAt },
    ])

    const dtstamp = new Date('2042-01-02T08:05:00Z')
    expect(await recordCalendarReply(db, { ...reply, dtstamp })).toBe('advanced')
    expect(
      await recordCalendarReply(db, {
        ...reply,
        partstat: 'DECLINED',
        dtstamp: new Date('2042-01-02T08:04:00Z'),
      }),
    ).toBe('stale')
    expect(await readCalendarReplyState(db, reply)).toMatchObject([
      { partstat: 'ACCEPTED', dtstamp },
    ])
  })

  it('captures only committed status changes and rolls back when capture fails', async () => {
    const reply = await fixture()
    const abort = new Error('Could not write outbox')
    await expect(
      recordCalendarReply(db, reply, async (trx, transition) => {
        expect(trx.isTransaction).toBe(true)
        expect(transition).not.toHaveProperty('tokenDigest')
        expect(await readCalendarReplyState(trx, reply)).toMatchObject([{ partstat: 'ACCEPTED' }])
        throw abort
      }),
    ).rejects.toBe(abort)
    expect(await readCalendarReplyState(db, reply)).toEqual([])

    const capture = vi.fn(async () => {})
    expect(await recordCalendarReply(db, reply, capture)).toBe('changed')
    expect(await recordCalendarReply(db, reply, capture)).toBe('duplicate')
    const dtstamp = new Date('2042-01-02T08:02:00Z')
    expect(await recordCalendarReply(db, { ...reply, dtstamp }, capture)).toBe('advanced')
    expect(capture).toHaveBeenCalledTimes(1)
  })

  it('isolates a rescheduled revision and rejects older and future sequences', async () => {
    const root = await fixture()
    expect(await recordCalendarReply(db, root)).toBe('changed')
    const bookingId = await booking({ rootId: root.bookingId })
    await db
      .updateTable('bookings')
      .set({ status: 'cancelled', cancelled_at: receivedAt })
      .where('id', '=', root.bookingId)
      .execute()
    const moved: ReplyFixture = {
      ...root,
      bookingId,
      attendeeId: await attendee(bookingId),
      sequence: 1,
    }
    await issue(moved)
    expect(await readCalendarReplyState(db, moved)).toEqual([])
    expect(
      await recordCalendarReply(db, { ...root, dtstamp: new Date('2042-01-02T08:03:00Z') }),
    ).toBe('inactive_revision')
    expect(
      await recordCalendarReply(db, {
        ...moved,
        sequence: 0,
        dtstamp: new Date('2042-01-02T08:04:00Z'),
      }),
    ).toBe('stale')
    expect(await recordCalendarReply(db, { ...moved, sequence: 2 })).toBe('future_sequence')
    expect(
      await recordCalendarReply(db, { ...moved, attendeeAddress: 'former@example.test' }),
    ).toBe('unknown_attendee')
    expect(await readCalendarReplyState(db, moved)).toEqual([])
    expect(await recordCalendarReply(db, { ...moved, partstat: 'TENTATIVE' })).toBe('changed')
    expect(await readCalendarReplyState(db, moved)).toMatchObject([
      { sequence: 1, partstat: 'TENTATIVE' },
    ])
    expect(await readCalendarReplyState(db, root)).toMatchObject([
      { sequence: 0, partstat: 'ACCEPTED' },
    ])
  })

  it('keeps the last response when its booking is cancelled and ignores subsequent replies', async () => {
    const reply = await fixture()
    expect(await recordCalendarReply(db, reply)).toBe('changed')
    await db
      .updateTable('bookings')
      .set({ status: 'cancelled', cancelled_at: receivedAt })
      .where('id', '=', reply.bookingId)
      .execute()

    const capture = vi.fn(async () => {})
    const later = { ...reply, partstat: 'DECLINED' as const, dtstamp: receivedAt }
    expect(await recordCalendarReply(db, later, capture)).toBe('inactive_revision')
    expect(capture).not.toHaveBeenCalled()
    expect(await readCalendarReplyState(db, reply)).toMatchObject([
      { partstat: 'ACCEPTED', dtstamp: reply.dtstamp },
    ])
  })

  it('removes RSVP state with its attendee and requires fresh issuance for a replacement row', async () => {
    const reply = await fixture()
    expect(await recordCalendarReply(db, reply)).toBe('changed')
    await db.deleteFrom('booking_attendees').where('id', '=', reply.attendeeId).execute()
    expect(await readCalendarReplyState(db, reply)).toEqual([])

    const later = { ...reply, partstat: 'DECLINED' as const, dtstamp: receivedAt }
    expect(await recordCalendarReply(db, later)).toBe('unknown_attendee')
    await attendee(reply.bookingId)
    expect(await recordCalendarReply(db, later)).toBe('unissued')
    expect(await readCalendarReplyState(db, reply)).toEqual([])
  })

  it('requires the exact eligible tenant root and an issued attendee', async () => {
    const reply = await fixture()
    const otherBooking = await booking()
    expect(await recordCalendarReply(db, { ...reply, tokenDigest: digest('unknown') })).toBe(
      'ineligible',
    )
    expect(await recordCalendarReply(db, { ...reply, tokenDigest: 'raw-token' })).toBe('ineligible')
    expect(await recordCalendarReply(db, { ...reply, organizationId: otherOrganizationId })).toBe(
      'ineligible',
    )
    expect(await recordCalendarReply(db, { ...reply, bookingId: otherBooking })).toBe(
      'inactive_revision',
    )
    const guest = { ...reply, attendeeAddress: 'guest@example.test' }
    await attendee(otherBooking, guest.attendeeAddress)
    expect(await recordCalendarReply(db, guest)).toBe('unknown_attendee')
    await attendee(reply.bookingId, guest.attendeeAddress)
    expect(await recordCalendarReply(db, guest)).toBe('unissued')
    expect(await readCalendarReplyState(db, reply)).toEqual([])

    expect(await recordCalendarReply(db, reply)).toBe('changed')
    expect(
      await readCalendarReplyState(db, { ...reply, organizationId: otherOrganizationId }),
    ).toEqual([])
    await db
      .updateTable('bookings')
      .set({ calendar_reply_eligible: false })
      .where('id', '=', reply.bookingId)
      .execute()
    expect(
      await recordCalendarReply(db, { ...reply, partstat: 'DECLINED', dtstamp: receivedAt }),
    ).toBe('ineligible')
    expect(await readCalendarReplyState(db, reply)).toMatchObject([{ partstat: 'ACCEPTED' }])
  })

  it('waits for a durable SMTP marker and checks the current attendee address', async () => {
    const reply = await fixture('pending')
    expect(await recordCalendarReply(db, reply)).toBe('issuance_pending')
    expect(await readCalendarReplyState(db, reply)).toEqual([])
    const notification = issuanceId(reply)
    await db
      .updateTable('booking_notifications')
      .set({ calendar_reply_smtp_accepted_at: issuedAt })
      .where('booking_id', '=', notification.booking_id)
      .where('kind', '=', notification.kind)
      .where('recipient', '=', notification.recipient)
      .execute()
    await db
      .updateTable('booking_attendees')
      .set({ email: 'attendee@example.test' })
      .where('id', '=', reply.attendeeId)
      .execute()
    expect(await recordCalendarReply(db, reply)).toBe('unknown_attendee')
    expect(
      await recordCalendarReply(db, { ...reply, attendeeAddress: 'attendee@example.test' }),
    ).toBe('unissued')
    await db
      .updateTable('booking_attendees')
      .set({ email: 'Attendee@EXAMPLE.TEST' })
      .where('id', '=', reply.attendeeId)
      .execute()
    expect(await recordCalendarReply(db, reply)).toBe('changed')
  })

  it('uses issuance and trusted receipt time for both skew bounds and the late cutoff', async () => {
    const reply = await fixture()
    const earliest = new Date('2042-01-02T07:55:00Z')
    const latest = new Date('2042-01-02T08:15:00Z')
    const cutoff = new Date('2042-01-03T09:30:00Z')
    expect(
      await recordCalendarReply(db, { ...reply, dtstamp: new Date(earliest.getTime() - 1) }),
    ).toBe('outside_window')
    expect(
      await recordCalendarReply(db, { ...reply, dtstamp: new Date(latest.getTime() + 1) }),
    ).toBe('outside_window')
    expect(
      await recordCalendarReply(db, { ...reply, receivedAt: new Date(cutoff.getTime() + 1) }),
    ).toBe('outside_window')
    expect(await readCalendarReplyState(db, reply)).toEqual([])
    expect(await recordCalendarReply(db, { ...reply, dtstamp: earliest })).toBe('changed')
    expect(await recordCalendarReply(db, { ...reply, dtstamp: latest })).toBe('advanced')
    expect(
      await recordCalendarReply(db, {
        ...reply,
        partstat: 'TENTATIVE',
        dtstamp: cutoff,
        receivedAt: cutoff,
      }),
    ).toBe('changed')
    expect(await readCalendarReplyState(db, reply)).toMatchObject([
      { partstat: 'TENTATIVE', dtstamp: cutoff, received_at: cutoff },
    ])
  })

  it('converges concurrent writes for the same attendee to the newest valid reply', async () => {
    const reply = await fixture()
    const newer: CalendarReplyInput = {
      ...reply,
      partstat: 'TENTATIVE',
      dtstamp: new Date('2042-01-02T08:03:00Z'),
    }
    const [first, second, older] = await Promise.all([
      recordCalendarReply(db, newer),
      recordCalendarReply(db, newer),
      recordCalendarReply(db, reply),
    ])
    expect([first, second].sort()).toEqual(['changed', 'duplicate'])
    expect(['changed', 'stale']).toContain(older)
    expect(await readCalendarReplyState(db, reply)).toMatchObject([
      { partstat: 'TENTATIVE', dtstamp: newer.dtstamp },
    ])
  })
})
