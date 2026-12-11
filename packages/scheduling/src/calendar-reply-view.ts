import type { CalendarReplyPartstat } from '@hourmere/db'
import { sql } from 'kysely'
import { getHostBookingDetail } from './bookings.ts'
import type { ServiceContext } from './context.ts'
import { currentTeamHostMembership } from './hosts.ts'

const statuses = { ACCEPTED: 'accepted', DECLINED: 'declined', TENTATIVE: 'tentative' } as const

type ReplyRow =
  | { attendee_id: string; partstat: CalendarReplyPartstat; received_at: Date }
  | { attendee_id: null; partstat: null; received_at: null }

/** Select only responses on the eligible current revision, together with live host access. */
async function currentHostReplies(
  { db, principal, scimResourcesEnabled }: ServiceContext,
  bookingId: string,
) {
  const { id: organizationId } = principal.organization
  const { id: userId } = principal.user
  const leaf = db
    .selectFrom('bookings as b')
    .innerJoin('booking_hosts as host', 'host.booking_id', 'b.id')
    .innerJoin('auth.user as u', 'u.id', 'host.user_id')
    .select(['b.id', 'b.rescheduled_from_id', 'b.calendar_reply_eligible'])
    .select(sql<number>`0`.as('depth'))
    .where('b.id', '=', bookingId)
    .where('b.organization_id', '=', organizationId)
    .where('b.status', '=', 'confirmed')
    .where('b.source', '<>', 'import')
    .where('host.user_id', '=', userId)
    .where('u.emailVerified', '=', true)
    .where((eb) =>
      eb.and([
        eb.exists(
          currentTeamHostMembership(
            db,
            organizationId,
            scimResourcesEnabled || principal.scimResourcesEnabled,
          )
            .select('userId')
            .where('userId', '=', userId),
        ),
        eb.not(
          eb.exists(
            eb
              .selectFrom('bookings as successor')
              .select('successor.id')
              .whereRef('successor.rescheduled_from_id', '=', 'b.id'),
          ),
        ),
      ]),
    )

  // The left join preserves an eligible revision even when it has no recorded responses.
  const { rows } = await sql<ReplyRow>`
    WITH RECURSIVE chain AS (
      ${leaf}
      UNION ALL
      SELECT parent.id, parent.rescheduled_from_id, parent.calendar_reply_eligible, chain.depth + 1
      FROM bookings parent JOIN chain ON parent.id = chain.rescheduled_from_id
      WHERE parent.organization_id = ${organizationId}
    ) CYCLE id SET is_cycle USING path
    SELECT reply.attendee_id, reply.partstat, reply.received_at
    FROM chain root LEFT JOIN booking_attendee_replies reply
      ON reply.organization_id = ${organizationId}
      AND reply.booking_id = ${bookingId}
      AND reply.booking_root_id = root.id
      AND reply.sequence = root.depth
    WHERE root.rescheduled_from_id IS NULL AND root.calendar_reply_eligible AND NOT root.is_cycle
  `.execute(db)
  return rows
}

/** Host detail read for the dashboard and its REST endpoint. */
export async function getHostBookingCalendarReplyDetail(
  ctx: ServiceContext,
  id: string,
  calendarRepliesEnabled: boolean,
) {
  const booking = await getHostBookingDetail(ctx, id)
  const rows =
    calendarRepliesEnabled && booking.status === 'confirmed' && !booking.isGroupSeat
      ? await currentHostReplies(ctx, booking.id)
      : []
  const replies = new Map(
    rows.flatMap((row) =>
      row.attendee_id === null
        ? []
        : [
            [
              row.attendee_id,
              { status: statuses[row.partstat], repliedAt: row.received_at.toISOString() },
            ],
          ],
    ),
  )
  return {
    ...booking,
    ...(rows.length > 0 && { calendarRepliesEnabled: true as const }),
    attendees: booking.attendees.map((attendee) => ({
      ...attendee,
      calendarReply: (attendee.id && replies.get(attendee.id)) || null,
    })),
  }
}
