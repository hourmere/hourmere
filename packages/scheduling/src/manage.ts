import { readAdmission } from '@hourmere/db/entitlements'
// Booking details for invitee links and reschedule slots shared by invitees and hosts.
// Invitee reads share manage-token authorization, while host slots use getHostBooking so
// the same availability rules retain each caller's authorization boundary.
import { jsonArrayFrom, jsonObjectFrom } from 'kysely/helpers/postgres'
import {
  checkSlotRange,
  hasBookablePart,
  intersectSlots,
  type SlotView,
  selectDurationMinutes,
  toIso,
} from './availability.ts'
import { type BookingPaymentSummary, readBookingPayment } from './booking-payment-details.ts'
import {
  assertBookingLocallyManaged,
  assertInviteeRescheduleAllowed,
  assertPaidRescheduleDuration,
  type Booking,
  getHostBooking,
  getManagedBooking,
  type ManagedBookingSelector,
  type ManagedRescheduleRequestState,
  managedLinkRescheduleRequestQuery,
  managedLinkRescheduleRequestState,
  prepareManagedBookingRead,
} from './bookings.ts'
import { getPublicBranding, type PublicBranding } from './branding.ts'
import {
  assertInviteeChangeOpen,
  changeDeadline,
  cutoffsOf,
  effectiveRescheduleCutoff,
} from './change-deadlines.ts'
import type { PublicContext, ServiceContext } from './context.ts'
import { DomainError } from './errors.ts'
import { publicAdmission } from './event-admission.ts'
import { bookingHostIds, resolvedBookingHosts } from './hosts.ts'
import type { BookingSeriesOccurrence } from './recurring-reads.ts'
import { readManagedRoutingAnswers } from './routing-booking.ts'

/** The booking behind a manage token, with what the invitee needs to recognize it. */
export interface ManagedBooking extends Booking {
  /** Recipient-visible state of a series member's meeting link. */
  linkState?: BookingSeriesOccurrence['linkState']
  branding?: PublicBranding
  payment?: BookingPaymentSummary
  /** The current event type, with the purchased duration for paid bookings. */
  eventType: { title: string; durationMinutes: number; allowedDurationsMinutes?: number[] } | null
  /** The people the invitee meets: each host's name (their handle if they have no name). */
  hosts: { name: string }[]
  /** The invitee's original answers with the saved labels, in question order. */
  routingAnswers?: { label: string; answer: string }[]
  /** Only for a reschedule request email's link: what became of that request. */
  rescheduleRequest?: { id: string; state: ManagedRescheduleRequestState }
  /** True when this link still resolves to a cancelled predecessor with a successor. */
  wasRescheduled?: true
  /**
   * The invitee's change deadlines this booking keeps (the ones that applied when it was
   * booked): from these instants on, the invitee can no longer reschedule or cancel it
   * through this link. null = until the meeting starts.
   */
  changeDeadlines: { rescheduleBy: string | null; cancelBy: string | null }
}

/** getManagedBooking plus the event type, the hosts' names and the link's own request. */
export async function getManagedBookingDetails(
  ctx: PublicContext,
  token: ManagedBookingSelector,
): Promise<ManagedBooking> {
  // The seed read picks the booking. Hydration can see changes committed since that
  // read, but its lifecycle, pending request and link state share one snapshot.
  const now = ctx.now()
  const at = { ...ctx, now: () => now }
  const hydrate = await prepareManagedBookingRead(at, token)
  return ctx.db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (db) => readManagedBookingDetails({ ...at, db }, token, await hydrate(db)))
}

async function readManagedBookingDetails(
  ctx: PublicContext,
  token: ManagedBookingSelector,
  booking: Booking,
): Promise<ManagedBooking> {
  const [eventType, details] = await Promise.all([
    booking.eventTypeId === null
      ? undefined
      : ctx.db
          .selectFrom('event_types')
          .select(['title', 'duration_minutes', 'allowed_durations_minutes'])
          .where('id', '=', booking.eventTypeId)
          .where('deleted_at', 'is', null)
          .executeTakeFirst(),
    // Fold these projections into one statement to offset the transaction's two statements.
    ctx.db
      .selectFrom('bookings as b')
      .leftJoin('payment_checkout_attempts as moved', 'moved.current_booking_id', 'b.id')
      .select([
        'b.organization_id',
        'b.reschedule_cutoff_minutes',
        'b.cancel_cutoff_minutes',
        'b.has_routing_snapshot',
        'b.payment_hold_expires_at',
        'moved.current_booking_id',
      ])
      .select(({ exists, selectFrom }) => [
        exists(
          selectFrom('bookings as successor')
            .select('successor.id')
            .whereRef('successor.rescheduled_from_id', '=', 'b.id')
            .whereRef('successor.organization_id', '=', 'b.organization_id'),
        ).as('has_successor'),
        jsonArrayFrom(
          selectFrom(resolvedBookingHosts(ctx.db).as('bh'))
            .innerJoin('auth.user as u', 'u.id', 'bh.user_id')
            .leftJoin('profiles as p', 'p.user_id', 'bh.user_id')
            .select(['u.name', 'p.handle'])
            .whereRef('bh.booking_id', '=', 'b.id')
            .orderBy('bh.user_id'),
        ).as('hosts'),
        jsonObjectFrom(
          managedLinkRescheduleRequestQuery(ctx.db, typeof token === 'string' ? token : undefined),
        ).as('link_request'),
      ])
      .where('b.id', '=', booking.id)
      .executeTakeFirstOrThrow(),
  ])
  const rescheduleRequest = managedLinkRescheduleRequestState(
    details.link_request,
    booking.id,
    ctx.now(),
  )
  const branding = await getPublicBranding(ctx.db, details.organization_id)
  // Keep the same statements for ordinary bookings. Recurring member selectors have
  // their own authority, including guest links, and do not carry routing answers.
  const routingAnswers =
    typeof token === 'string' && details.has_routing_snapshot
      ? await readManagedRoutingAnswers(ctx.db, booking.id, details.organization_id)
      : undefined
  const start = Temporal.Instant.from(booking.start)
  const paid = details.payment_hold_expires_at || details.current_booking_id
  const payment =
    paid || booking.rescheduledFromId
      ? await readBookingPayment(ctx.db, booking.id, details.organization_id)
      : undefined
  const durationOptions =
    !paid && eventType && eventType.allowed_durations_minutes.length > 1
      ? {
          allowedDurationsMinutes: [...eventType.allowed_durations_minutes].sort((a, b) => a - b),
        }
      : {}
  const instant = (minutes: number | null) => {
    const deadline = changeDeadline(start, minutes)
    return deadline && toIso(deadline)
  }
  return {
    ...booking,
    ...(branding && { branding }),
    ...(payment && { payment: payment.summary }),
    eventType: eventType
      ? {
          title: eventType.title,
          durationMinutes: paid
            ? Temporal.Instant.from(booking.end).since(start).total('minutes')
            : eventType.duration_minutes,
          ...durationOptions,
        }
      : null,
    hosts: details.hosts.map((h) => ({ name: h.name.trim() || h.handle || '' })),
    ...(rescheduleRequest && { rescheduleRequest }),
    ...(booking.status === 'cancelled' && details.has_successor && { wasRescheduled: true }),
    changeDeadlines: {
      rescheduleBy: instant(effectiveRescheduleCutoff(cutoffsOf(details))),
      cancelBy: instant(details.cancel_cutoff_minutes),
    },
    ...(routingAnswers && { routingAnswers }),
  }
}

/**
 * The times the booking behind `token` can be rescheduled to within [start, end]: the slots
 * every host offers for its event type with this booking itself ignored, which is what
 * rescheduleManagedBooking accepts (so the new time may overlap the old one). The same range
 * rules as public slots (`invalid_range`, `range_too_long`); `booking_cancelled`,
 * `booking_in_past`, `booking_reschedule_limit`, `event_type_unavailable` and
 * `booking_has_no_host` as for rescheduling.
 */
export function listManagedSlots(
  ctx: PublicContext,
  token: ManagedBookingSelector,
  range: { start: Temporal.Instant; end: Temporal.Instant; durationMinutes?: number },
): Promise<SlotView[]> {
  return withManagedSlots(ctx, token, (list) => list(range))
}

export type ManagedSlotRead = (range: {
  start: Temporal.Instant
  end: Temporal.Instant
  durationMinutes?: number
}) => Promise<SlotView[]>

/** Authorize a series member before validating slot parameters, then exclude the
 * selected booking from availability in that same snapshot, even if it moves again. */
export async function withManagedSlots<T>(
  ctx: PublicContext,
  token: ManagedBookingSelector,
  read: (list: ManagedSlotRead) => Promise<T>,
): Promise<T> {
  if (typeof token === 'object') {
    const hydrate = await prepareManagedBookingRead(ctx, token, 'manage')
    return ctx.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async (db) => {
        const member = await hydrate(db)
        return read(async (range) => {
          checkSlotRange(range.start, range.end)
          return listBookingSlots({ ...ctx, db }, member, range, true)
        })
      })
  }
  // Occurrence tokens keep their range-first validation and ordinary availability read.
  return read(async (range) => {
    checkSlotRange(range.start, range.end)
    return listBookingSlots(ctx, await getManagedBooking(ctx, token), range, true)
  })
}

/** The same reschedule slots, scoped to a booking the caller hosts in their organization. */
export async function listHostBookingSlots(
  ctx: ServiceContext,
  id: string,
  {
    start,
    end,
    durationMinutes,
  }: { start: Temporal.Instant; end: Temporal.Instant; durationMinutes?: number },
): Promise<SlotView[]> {
  checkSlotRange(start, end)
  const booking = await getHostBooking(ctx, id)
  return listBookingSlots(ctx, booking, { start, end, durationMinutes })
}

async function listBookingSlots(
  ctx: PublicContext,
  booking: Booking,
  {
    start,
    end,
    durationMinutes,
  }: { start: Temporal.Instant; end: Temporal.Instant; durationMinutes?: number },
  asInvitee = false,
): Promise<SlotView[]> {
  const paid = await assertBookingLocallyManaged(ctx.db, booking.id, true)
  const now = ctx.now()
  if (booking.status === 'cancelled') {
    throw new DomainError('conflict', 'booking_cancelled', 'This booking is already cancelled')
  }
  if (Temporal.Instant.compare(Temporal.Instant.from(booking.start), now) <= 0) {
    throw new DomainError('conflict', 'booking_in_past', 'This booking has already started')
  }
  if (asInvitee) {
    const cutoffs = await ctx.db
      .selectFrom('bookings')
      .select(['organization_id', 'reschedule_cutoff_minutes', 'cancel_cutoff_minutes'])
      .where('id', '=', booking.id)
      .executeTakeFirstOrThrow()
    assertInviteeChangeOpen(
      'reschedule',
      Temporal.Instant.from(booking.start),
      cutoffsOf(cutoffs),
      now,
    )
    await assertInviteeRescheduleAllowed(ctx, booking.id, cutoffs.organization_id, {
      readOnly: true,
    })
  }
  const eventType =
    booking.eventTypeId === null
      ? undefined
      : await ctx.db
          .selectFrom('event_types')
          .select([
            'id',
            'duration_minutes',
            'allowed_durations_minutes',
            'slot_step_minutes',
            'minimum_notice_minutes',
            'booking_window_days',
          ])
          .where('id', '=', booking.eventTypeId)
          .where('is_active', '=', true)
          .where('deleted_at', 'is', null)
          .executeTakeFirst()
  if (!eventType) {
    throw new DomainError(
      'conflict',
      'event_type_unavailable',
      'This event type no longer takes bookings',
    )
  }
  const snapshot = await ctx.db
    .selectFrom('bookings')
    .select(['organization_id', 'required_host_user_ids', 'hosts_use_default_schedule'])
    .where('id', '=', booking.id)
    .executeTakeFirstOrThrow()
  const hostIds = await bookingHostIds(
    ctx.db,
    booking.id,
    snapshot.organization_id,
    snapshot.required_host_user_ids,
    false,
    ctx.scimResourcesEnabled === true,
  )
  if (!asInvitee) await readAdmission(ctx.db, snapshot.organization_id)
  else if ((await publicAdmission(ctx.db, snapshot.organization_id, false)) === false)
    throw new DomainError('conflict', 'event_type_unavailable')
  const originalDuration = Temporal.Instant.from(booking.end)
    .since(Temporal.Instant.from(booking.start))
    .total('minutes')
  if (paid) assertPaidRescheduleDuration(originalDuration, durationMinutes)
  const selectedDuration =
    paid || durationMinutes === undefined
      ? originalDuration
      : selectDurationMinutes(
          {
            durationMinutes: eventType.duration_minutes,
            allowedDurationsMinutes: eventType.allowed_durations_minutes,
          },
          durationMinutes,
        )
  const rules = {
    minimumNoticeMinutes: eventType.minimum_notice_minutes,
    bookingWindowDays: eventType.booking_window_days,
    slotStepMinutes: eventType.slot_step_minutes ?? selectedDuration,
  }
  if (!hasBookablePart(rules, start, end, now, hostIds.length)) return []

  return intersectSlots(
    ctx.db,
    eventType.id,
    hostIds,
    start,
    end,
    now,
    booking.id,
    snapshot.hosts_use_default_schedule,
    paid ? undefined : durationMinutes,
  )
}
