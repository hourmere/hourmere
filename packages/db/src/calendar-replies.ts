import { sql } from 'kysely'
import { isCalendarReplyDigest } from './calendar-reply-routing.ts'
import type { Db } from './index.ts'

export type CalendarReplyPartstat = 'ACCEPTED' | 'DECLINED' | 'TENTATIVE'

export interface CalendarReplyInput {
  organizationId: string
  bookingRootId: string
  /** The exact REQUEST revision matched by the caller. */
  bookingId: string
  attendeeId: string
  tokenDigest: string
  sequence: number
  partstat: CalendarReplyPartstat
  dtstamp: Date
  /** First trusted ingress receipt time, preserved on retries. */
  receivedAt: Date
}

export type CalendarReplyResult =
  | 'changed'
  | 'advanced'
  | 'duplicate'
  | 'conflict'
  | 'stale'
  | 'ineligible'
  | 'inactive_revision'
  | 'future_sequence'
  | 'unknown_attendee'
  | 'unissued'
  | 'issuance_pending'
  | 'outside_window'

export type CalendarReplyTransition = Pick<
  CalendarReplyInput,
  | 'organizationId'
  | 'bookingRootId'
  | 'bookingId'
  | 'attendeeId'
  | 'sequence'
  | 'partstat'
  | 'dtstamp'
> & { previousPartstat: string | null }

export type CaptureCalendarReplyTransition = (
  trx: Db,
  transition: CalendarReplyTransition,
) => Promise<void>

const FIVE_MINUTES = 5 * 60 * 1_000
const ONE_DAY = 24 * 60 * 60 * 1_000

/** Compare a stored attendee address with the issuance snapshot. */
function mailboxKey(address: string): string {
  const separator = address.lastIndexOf('@')
  return address.slice(0, separator + 1) + address.slice(separator + 1).toLowerCase()
}

/**
 * Takes only a reply that has passed transport and attendee authorization. The transaction
 * rechecks the mutable booking and issuance scope. A changed result denotes a status
 * transition; advancing the watermark for the same status is a separate result.
 */
export async function recordCalendarReply(
  db: Db,
  reply: CalendarReplyInput,
  captureTransition?: CaptureCalendarReplyTransition,
): Promise<CalendarReplyResult> {
  const {
    organizationId,
    bookingRootId,
    bookingId,
    attendeeId,
    tokenDigest,
    sequence,
    partstat,
    dtstamp,
    receivedAt,
  } = reply
  if (!isCalendarReplyDigest(tokenDigest)) return 'ineligible'
  if (!Number.isInteger(sequence) || sequence < 0 || sequence > 2_147_483_647) {
    return 'inactive_revision'
  }
  if (!Number.isFinite(dtstamp.getTime()) || !Number.isFinite(receivedAt.getTime())) {
    return 'outside_window'
  }

  return db.transaction().execute(async (trx) => {
    // Like cancellation, lock the organization before the booking. RSVP writes have no
    // auth.user or host dependency. Lock a root before its leaf, as with chain traversal.
    const organization = await trx
      .selectFrom('auth.organization')
      .select('id')
      .where('id', '=', organizationId)
      .forKeyShare()
      .executeTakeFirst()
    if (!organization) return 'ineligible'

    const booking = trx
      .selectFrom('bookings')
      .select(['id', 'status', 'end_at'])
      .where('organization_id', '=', organization.id)
    const root = await booking
      .where('id', '=', bookingRootId)
      .where('rescheduled_from_id', 'is', null)
      .where('calendar_reply_eligible', '=', true)
      .where('calendar_reply_token_digest', '=', tokenDigest)
      .forUpdate()
      .executeTakeFirst()
    if (!root) return 'ineligible'

    const leaf =
      root.id === bookingId
        ? root
        : await booking.where('id', '=', bookingId).forUpdate().executeTakeFirst()
    if (leaf?.status !== 'confirmed') return 'inactive_revision'

    const { rows } = await sql<{ depth: number }>`
      WITH RECURSIVE chain(id, rescheduled_from_id, depth) AS (
        SELECT id, rescheduled_from_id, 0 FROM bookings WHERE id = ${leaf.id}
        UNION ALL
        SELECT parent.id, parent.rescheduled_from_id, chain.depth + 1
        FROM bookings parent JOIN chain ON parent.id = chain.rescheduled_from_id
        WHERE parent.organization_id = ${organization.id}
      ) CYCLE id SET is_cycle USING path
      SELECT depth FROM chain
      WHERE id = ${root.id} AND NOT is_cycle
        AND NOT EXISTS (SELECT 1 FROM bookings successor WHERE successor.rescheduled_from_id = ${leaf.id})
    `.execute(trx)
    const revision = rows[0]
    if (!revision) return 'inactive_revision'
    if (sequence < revision.depth) return 'stale'
    if (sequence > revision.depth) return 'future_sequence'

    const attendee = await trx
      .selectFrom('booking_attendees')
      .select(['id', 'email'])
      .where('booking_id', '=', leaf.id)
      .where('id', '=', attendeeId)
      .forShare()
      .executeTakeFirst()
    if (!attendee) return 'unknown_attendee'

    // Only a committed, accepted REQUEST receipt can authorize a write. Read without
    // locking the receipt because SMTP transactions can take booking FK locks at commit.
    const issuance = await trx
      .selectFrom('booking_notifications')
      .select([
        'outcome',
        'calendar_reply_address',
        'calendar_reply_issued_at',
        'calendar_reply_smtp_accepted_at',
      ])
      .where('booking_id', '=', leaf.id)
      .where('kind', '=', sequence === 0 ? 'confirmed' : 'rescheduled')
      .where('message_key', '=', '')
      .where('recipient', '=', `attendee:${attendee.id}`)
      .where('calendar_reply_organization_id', '=', organization.id)
      .where('calendar_reply_booking_root_id', '=', root.id)
      .where('calendar_reply_attendee_id', '=', attendee.id)
      .where('calendar_reply_sequence', '=', sequence)
      .executeTakeFirst()
    if (
      issuance?.outcome !== 'sent' ||
      !issuance.calendar_reply_issued_at ||
      !issuance.calendar_reply_address ||
      mailboxKey(issuance.calendar_reply_address) !== mailboxKey(attendee.email)
    )
      return 'unissued'
    if (!issuance.calendar_reply_smtp_accepted_at) return 'issuance_pending'
    if (
      receivedAt.getTime() - leaf.end_at.getTime() > ONE_DAY ||
      issuance.calendar_reply_issued_at.getTime() - dtstamp.getTime() > FIVE_MINUTES ||
      dtstamp.getTime() - receivedAt.getTime() > FIVE_MINUTES
    )
      return 'outside_window'

    // Holding the booking lock serializes readers of this watermark and their writes.
    const current = await trx
      .selectFrom('booking_attendee_replies')
      .select(['partstat', 'dtstamp'])
      .where('organization_id', '=', organization.id)
      .where('booking_id', '=', leaf.id)
      .where('attendee_id', '=', attendee.id)
      .executeTakeFirst()
    if (current && dtstamp < current.dtstamp) return 'stale'
    if (current && dtstamp.getTime() === current.dtstamp.getTime()) {
      return partstat === current.partstat ? 'duplicate' : 'conflict'
    }

    await trx
      .insertInto('booking_attendee_replies')
      .values({
        organization_id: organization.id,
        booking_root_id: root.id,
        booking_id: leaf.id,
        attendee_id: attendee.id,
        partstat,
        sequence,
        dtstamp,
        received_at: receivedAt,
      })
      .onConflict((key) =>
        key
          .columns(['organization_id', 'booking_id', 'attendee_id'])
          .doUpdateSet({ partstat, dtstamp, received_at: receivedAt }),
      )
      .execute()
    if (current?.partstat === partstat) return 'advanced'
    await captureTransition?.(trx, {
      organizationId,
      bookingRootId,
      bookingId,
      attendeeId,
      sequence,
      partstat,
      dtstamp,
      previousPartstat: current?.partstat ?? null,
    })
    return 'changed'
  })
}

/** Read one exact booking revision in a tenant. Callers must authorize the host separately. */
export function readCalendarReplyState(
  db: Db,
  scope: { organizationId: string; bookingId: string },
) {
  return db
    .selectFrom('booking_attendee_replies')
    .select(['booking_root_id', 'attendee_id', 'partstat', 'sequence', 'dtstamp', 'received_at'])
    .where('organization_id', '=', scope.organizationId)
    .where('booking_id', '=', scope.bookingId)
    .orderBy('attendee_id')
    .execute()
}
