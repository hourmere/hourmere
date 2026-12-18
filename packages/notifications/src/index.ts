import { sendRescheduleRequestNotification } from './reschedule-request.ts'
import { enqueueBookingSmsReminders, type SmsReminderQueue } from './sms-reminders.ts'

export {
  type BookingDomainNoticeQueue,
  bookingDomainNoticeJob,
  notifyBookingDomainOwner,
} from './booking-domain-notices.ts'
export { calendarReplyNoticeJob, captureCalendarReplyNotice } from './calendar-reply-notices.ts'
export {
  createDepartureHandoffEmailQueue,
  DEPARTURE_HANDOFF_EMAIL_JOB,
  deliverDepartureHandoffEmail,
  departureHandoffCleanupJob,
  departureHandoffEmailJob,
} from './departure-handoff.ts'
export { rescheduleRequestExpiryJob } from './reschedule-request.ts'

// Booking notifications (https://hourmere.com/docs/notifications): the job that emails attendees and hosts
// when a booking is confirmed, rescheduled or cancelled and before it starts, and the helper
// the booking services call inside their transactions to queue those jobs.

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { bookingOrigin } from '@hourmere/core/booking-origin'
import { type InterfaceLanguage, interfaceLanguage } from '@hourmere/core/language'
import {
  bookingDispatchBlocked,
  type Db,
  importedBookingCondition,
  isImportedBooking,
  type Json,
} from '@hourmere/db'
import { defineJob, type EnqueueOptions, type KyselyTransactionLike } from '@hourmere/jobs'
import {
  type BookingEmailKind,
  type BookingEmailMeeting,
  bookingAnswerText,
  bookingEmail,
  bookingHostName,
  bookingHostNames,
  bookingLocationForRecipient,
  calendarBookingDescription,
  calendarMeetingLocation,
  calendarResponseDescription,
  calendarSummary,
  type IcsPerson,
  icsAttachment,
  type Mailer,
  type MailMessage,
  MailRejectedError,
  type ManageLinks,
  type MeetingLocation,
} from '@hourmere/mail'
import type { BookingEvent } from '@hourmere/scheduling'
import { readBookingPayment } from '@hourmere/scheduling/booking-payment-details'
import {
  isProtectedCalendarReplyOrganizer,
  openCalendarReplyOrganizer,
  stagedCalendarReplyOrganizer,
} from '@hourmere/scheduling/calendar-reply-organizer'
import { conferenceOrganizerAvailable } from '@hourmere/scheduling/conferences'
import { readTeamsMeetingLocations } from '@hourmere/scheduling/teams-meeting-locations'
import { sql } from 'kysely'
import { z } from 'zod'
import {
  inviteeBookingProse,
  lockBookingHostMembership,
  lockVerifiedHostAddress,
  sendAndRecordBookingEmail,
} from './booking-email-send.ts'
import { enqueueGroupHostMail } from './group-host-mail.ts'

export { groupHostMailJob } from './group-host-mail.ts'

import {
  lockNotificationEmailBudget,
  type NotificationMailLimits,
  notificationEmailBudget,
  notificationRecipientHash,
  type SuppressionReason,
} from './mail-limits.ts'
import {
  enqueueScheduledBookingEmails,
  REMINDER_MIN_GAP,
  type ScheduledEmailQueue,
} from './scheduled.ts'

export {
  createInvitationEmailDispatcher,
  createInvitationEmailRepairer,
  INVITATION_EMAIL_JOB,
  INVITATION_EMAIL_REPAIR_JOB,
  InvitationEmailPayload,
  type InvitationEmailQueue,
  InvitationEmailQueueError,
  type InvitationEmailRequest,
  invitationEmailJob,
  invitationEmailRepairJob,
} from './invitation-email.ts'
export {
  type InvitationMailLimits,
  invitationEmailBudgetAvailable,
  reserveInvitationEmailBudget,
} from './invitation-mail-limits.ts'
export { deliverInvitationEmail, type InvitationEmailSenderDeps } from './invitation-sender.ts'
export {
  lockNotificationEmailBudget,
  type MailSuppressionSettings,
  mailboxProofRecipientHash,
  mailSuppressionReason,
  notificationEmailCleanupJob,
  type SignInMailLimits,
  signInEmailBudget,
  workflowRecipientHash,
} from './mail-limits.ts'
export { seriesNotificationDispatchJob } from './series-notifications.ts'
export {
  createWaitlistEmailWorker,
  deliverWaitlistEmail,
  type WaitlistEmailDeps,
  type WaitlistEmailRequest,
  waitlistEmailJob,
} from './waitlist.ts'

export const NOTIFICATION_KINDS = [
  'confirmed',
  'rescheduled',
  'cancelled',
  'reminder',
  'conference_failed',
] as const satisfies readonly BookingEmailKind[]
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

export const BOOKING_NOTIFICATION_JOB = 'booking-notification'

export async function hasPendingHandoffCancellation(db: Db, bookingId: string): Promise<boolean> {
  // The handoff and this job commit together. A skipped or exhausted job cannot make
  // further progress, even after pg-boss prunes its terminal history.
  const result = await sql`
    SELECT 1 FROM pgboss.job
    WHERE name = ${BOOKING_NOTIFICATION_JOB}
      AND policy = 'exclusive'
      AND state <= 'active'
      AND COALESCE(singleton_key, '') = ${`${bookingId}:cancelled`}
      AND data = ${JSON.stringify({ bookingId, kind: 'cancelled', handoff: 'source' })}::jsonb
    LIMIT 1
  `.execute(db)
  return result.rows.length > 0
}

/**
 * How long before a meeting its reminder goes out: an absolute 24 hours, so across a
 * daylight saving change it arrives an hour earlier or later on the clock.
 */
export const REMINDER_LEAD = { hours: 24 } as const
const TEAMS_CONFIRMATION_GRACE = { seconds: 20 } as const
const BOOKING_NOTIFICATION_RETRIES = 12

export { REMINDER_MIN_GAP } from './scheduled.ts'

/** Fixed, so changing PUBLIC_URL does not orphan calendar entries made before. */
export const CALENDAR_UID_DOMAIN = 'hourmere'

/**
 * The job's payload: which booking and what happened. Nothing else, and never a secret:
 * the job loads the booking when it runs and mints the invitee's link secret itself.
 */
export const BookingNotificationPayload = z.union([
  z.strictObject({
    bookingId: z.uuid(),
    kind: z.literal('cancelled'),
    deletionGeneration: z.uuid(),
  }),
  z.strictObject({
    bookingId: z.uuid(),
    kind: z.literal('cancelled'),
    handoff: z.literal('source'),
  }),
  z.strictObject({
    bookingId: z.uuid(),
    kind: z.literal('confirmed'),
    handoff: z.literal('replacement'),
  }),
  z.strictObject({
    bookingId: z.uuid(),
    kind: z.enum(NOTIFICATION_KINDS),
  }),
  z.strictObject({
    bookingId: z.uuid(),
    requestId: z.uuid(),
    kind: z.enum(['reschedule_requested', 'reschedule_request_expired']),
  }),
])

export interface NotificationDeps extends NotificationMailLimits {
  db: Db
  /** Omit host-written follow-up text when the instance operator disables it. */
  followUpHostNotesEnabled?: boolean | undefined
  mailer: Mailer
  /** BETTER_AUTH_SECRET: purpose-derived key for private recipient accounting. */
  secret: string
  /** PUBLIC_URL: the origin used for invitee manage links and host booking links. */
  publicUrl: string
  now?: (() => Temporal.Instant) | undefined
  /** Permanent refusals and structured suppression warnings. Default: console.warn. */
  log?: ((line: string) => void) | undefined
}

/** The job definition, with its handler bound to the database and mailer. */
export function bookingNotificationJob(deps: NotificationDeps) {
  return defineJob({
    name: BOOKING_NOTIFICATION_JOB,
    payload: BookingNotificationPayload,
    // One queued or running job per booking and kind (singletonKey below), so a repeated
    // enqueue while one is pending does nothing. booking_notifications makes sends idempotent.
    policy: 'exclusive',
    // A mail server that is down gets about seven hours: 1 minute, doubling, at most an hour.
    retry: {
      limit: BOOKING_NOTIFICATION_RETRIES,
      delaySeconds: 60,
      backoff: true,
      maxDelaySeconds: 3600,
    },
    expireInSeconds: 300,
    concurrency: 2,
    handler: async (payload, { attempt, signal }) => {
      if ('requestId' in payload) return sendRescheduleRequestNotification(deps, payload, signal)
      try {
        if ('deletionGeneration' in payload) {
          await deliverDeletionCancellation(deps, payload, signal)
          return
        }
        await sendBookingNotification(deps, payload.bookingId, payload.kind, {
          signal,
          handoff: 'handoff' in payload ? payload.handoff : undefined,
        })
      } catch (error) {
        if ('deletionGeneration' in payload) {
          // Do not retain transport details in the job or lifecycle history.
          if (attempt > BOOKING_NOTIFICATION_RETRIES)
            await deps.db
              .updateTable('deletion_work')
              .set({ payload: { outcome: 'delivery_failed' } })
              .where('generation', '=', payload.deletionGeneration)
              .where('kind', '=', 'booking_cancelled')
              .where('target_id', '=', payload.bookingId)
              .where('completed_at', 'is', null)
              .execute()
          throw new NotificationRetryError('Cancellation delivery failed')
        }
        // pg-boss marks the final failed attempt terminal and keeps its error output.
        if (
          error instanceof ProtectedCalendarPrerequisiteError &&
          attempt > BOOKING_NOTIFICATION_RETRIES
        )
          throw new ProtectedCalendarDeliveryFailed(error.reason)
        throw error
      }
    },
  })
}

// Cancellation is already committed. Recovery must not invalidate its delivery, and
// an old or forged job must not be able to select recipients from another booking.
async function deliverDeletionCancellation(
  deps: NotificationDeps,
  { bookingId, deletionGeneration }: { bookingId: string; deletionGeneration: string },
  signal: AbortSignal,
) {
  const intent = await deps.db
    .selectFrom('deletion_work as w')
    .innerJoin('deletion_requests as r', 'r.generation', 'w.generation')
    .select('w.target_id')
    .where('w.generation', '=', deletionGeneration)
    .where('w.kind', '=', 'booking_cancelled')
    .where('w.target_id', '=', bookingId)
    .where('w.completed_at', 'is', null)
    .where('r.purge_before', '>', sql<Date>`clock_timestamp()`)
    .executeTakeFirst()
  if (!intent) return
  if (deps.mailer.deliveryAvailable === false)
    throw new NotificationRetryError('Cancellation delivery unavailable')
  const outcome = await deliverBookingNotification(deps, bookingId, 'cancelled', {
    signal,
    privateCancellation: true,
  })
  if (outcome !== 'completed') throw new NotificationRetryError('Cancellation delivery incomplete')
  await deps.db
    .updateTable('deletion_work')
    .set({
      completed_at: sql`clock_timestamp()`,
      payload: sql`jsonb_build_object(
      'suppressed',counted.suppressed,'rejected',counted.rejected,'sent',counted.sent)`,
    })
    .from(
      deps.db
        .selectFrom('booking_notifications')
        .select([
          sql<number>`count(*) filter (where outcome = 'suppressed')`.as('suppressed'),
          sql<number>`count(*) filter (where outcome = 'rejected')`.as('rejected'),
          sql<number>`count(*) filter (where outcome = 'sent')`.as('sent'),
        ])
        .where('booking_id', '=', bookingId)
        .where('kind', '=', 'cancelled')
        .as('counted'),
    )
    .where('generation', '=', deletionGeneration)
    .where('kind', '=', 'booking_cancelled')
    .where('target_id', '=', bookingId)
    .where('completed_at', 'is', null)
    .execute()
}

// --- Queueing (called by the booking services, inside their transactions) ----------------

export type { BookingEvent } from '@hourmere/scheduling'

/** What enqueueBookingNotifications needs of a Jobs instance. */
export interface NotificationQueue {
  enqueue(
    name: typeof BOOKING_NOTIFICATION_JOB,
    payload: z.input<typeof BookingNotificationPayload>,
    options?: EnqueueOptions,
  ): Promise<string | null>
}

/**
 * Queues the notifications for a booking event through the caller's transaction, so they
 * exist exactly when the booking change commits: the email about the event, and for a new
 * or moved booking a reminder REMINDER_LEAD before it starts (unless that is less than
 * REMINDER_MIN_GAP away). The old booking's reminder of a reschedule needs no cancelling:
 * it finds that booking cancelled when it runs and sends nothing.
 */
export async function enqueueBookingNotifications(
  queue: NotificationQueue,
  transaction: KyselyTransactionLike & { readonly isTransaction: boolean },
  event: BookingEvent,
  now: Temporal.Instant,
): Promise<void> {
  // Outside a transaction the jobs would commit on their own, without the booking change.
  if (!transaction.isTransaction) {
    throw new Error('enqueueBookingNotifications needs the transaction that writes the booking')
  }
  // A bulk series action owns its cancellation mail. Other booking-change consumers
  // still receive the ordinary cancellation event for each affected booking.
  if (event.type === 'cancelled' && event.seriesAction === 'bulk_cancel') return
  if (await isImportedBooking(transaction as Db, event.bookingId)) return
  if ('requestId' in event) {
    await queue.enqueue(
      BOOKING_NOTIFICATION_JOB,
      { bookingId: event.bookingId, requestId: event.requestId, kind: event.type },
      { transaction, singletonKey: `${event.requestId}:${event.type}` },
    )
    return
  }
  if (event.type === 'cancelled' && event.deletionGeneration) {
    const queued = await queue.enqueue(
      BOOKING_NOTIFICATION_JOB,
      {
        bookingId: event.bookingId,
        kind: 'cancelled',
        deletionGeneration: event.deletionGeneration,
      },
      { transaction, singletonKey: `${event.bookingId}:cancelled` },
    )
    if (!queued) throw new Error('Could not enqueue mandatory booking cancellation')
    return
  }
  await enqueueGroupHostMail(transaction as Db, event.bookingId, now)
  const send = (kind: NotificationKind, startAfter?: Temporal.Instant) =>
    queue.enqueue(
      BOOKING_NOTIFICATION_JOB,
      event.type === 'cancelled' && event.handoff && kind === 'cancelled'
        ? { bookingId: event.bookingId, kind, handoff: event.handoff }
        : event.type === 'created' && event.handoff && kind === 'confirmed'
          ? { bookingId: event.bookingId, kind, handoff: event.handoff }
          : { bookingId: event.bookingId, kind },
      { transaction, singletonKey: `${event.bookingId}:${kind}`, startAfter },
    )
  if (event.type === 'cancelled') {
    await send('cancelled')
    return
  }
  // Series creation owns the confirmation. Scheduled member email remains per booking.
  if (event.type === 'rescheduled') await send('rescheduled')
  else if (!event.series) {
    // Give Graph's initial write a chance to return the link while allowing short-notice
    // bookings to receive a confirmation promptly.
    const graceEnd = now.add(TEAMS_CONFIRMATION_GRACE)
    const teams =
      event.teamsMeeting && Temporal.Instant.compare(graceEnd.add({ minutes: 1 }), event.start) <= 0
    await send('confirmed', teams ? graceEnd : undefined)
  }
  await enqueueBookingSmsReminders(
    queue as unknown as SmsReminderQueue,
    transaction,
    event.bookingId,
    now,
  )
  if (
    await enqueueScheduledBookingEmails(
      queue as unknown as Partial<ScheduledEmailQueue>,
      transaction,
      event.bookingId,
      now,
    )
  )
    return
  const remindAt = event.start.subtract(REMINDER_LEAD)
  if (Temporal.Instant.compare(remindAt, now.add(REMINDER_MIN_GAP)) > 0) {
    await send('reminder', remindAt)
  }
}

/**
 * The booking services' `notify` (BookingNotifier in @hourmere/scheduling, given in their
 * contexts): queues each booking change's notifications through the transaction that makes
 * the change, judged by the instant the service used for its checks.
 */
export function bookingNotifier(queue: NotificationQueue) {
  return (
    transaction: KyselyTransactionLike & { readonly isTransaction: boolean },
    event: BookingEvent,
    now: Temporal.Instant,
  ): Promise<void> => enqueueBookingNotifications(queue, transaction, event, now)
}

// --- Sending ------------------------------------------------------------------------------

/**
 * The invitee's manage links. The secret is in the fragment, which browsers send neither to
 * servers nor in Referer; the web app reads it and calls the API with `X-Manage-Token`.
 */
export function inviteeManageLinks(publicUrl: string, token: string): ManageLinks {
  const base = `${bookingOrigin(publicUrl, 'manage')}/booking#token=${encodeURIComponent(token)}`
  return { details: base, reschedule: `${base}&action=reschedule`, cancel: `${base}&action=cancel` }
}

/** The booking ID alone locates the page; the server resolves authorized space access. */
export function hostBookingUrl(publicUrl: string, bookingId: string): string {
  return new URL(`/app/bookings/${encodeURIComponent(bookingId)}`, bookingOrigin(publicUrl, 'host'))
    .href
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest()

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const instant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime())

/** A valid IANA zone or undefined. */
function timeZone(value: string | null | undefined): string | undefined {
  if (!value || /^[+-]/.test(value)) return undefined
  try {
    return new Temporal.ZonedDateTime(0n, value).timeZoneId
  } catch {
    return undefined
  }
}

/** `bookings.location` as the emails show it; unknown shapes are left out. */
function meetingLocation(value: Json | null): MeetingLocation | null {
  if (!isRecord(value)) return null
  const text = (key: string) => {
    const v = value[key]
    return typeof v === 'string' && v.trim() !== '' ? v : undefined
  }
  const url = text('url')
  switch (value.kind) {
    case 'link':
      return url ? { kind: 'link', url } : null
    case 'google_meet':
    case 'zoom': {
      const label = value.kind === 'zoom' ? 'Zoom' : 'Google Meet'
      return url ? { kind: 'link', url, label } : { kind: 'custom', text: label }
    }
    case 'phone': {
      const number = text('number')
      return number ? { kind: 'phone', number } : null
    }
    case 'in_person': {
      const address = text('address')
      return address ? { kind: 'address', address } : null
    }
    default:
      return null
  }
}

/** Answers in question order, labelled; answers to removed questions keep their id. */
export function answersOf(
  questions: Json | null,
  responses: Json,
  language: InterfaceLanguage,
): { question: string; answer: string | string[] }[] {
  const given = isRecord(responses) ? responses : {}
  const answers: { question: string; answer: string | string[] }[] = []
  const seen = new Set<string>()
  const answerValue = (value: unknown) => {
    const text = bookingAnswerText(value, language)
    // Retain the option boundaries for HTML while using the existing plain-text separator.
    return text && Array.isArray(value) ? value.filter((item) => typeof item === 'string') : text
  }
  for (const q of Array.isArray(questions) ? questions : []) {
    if (!isRecord(q) || typeof q.id !== 'string' || !Object.hasOwn(given, q.id)) continue
    seen.add(q.id)
    const answer = answerValue(given[q.id])
    if (answer) answers.push({ question: typeof q.label === 'string' ? q.label : q.id, answer })
  }
  for (const [id, value] of Object.entries(given)) {
    const answer = seen.has(id) ? undefined : answerValue(value)
    if (answer) answers.push({ question: id, answer })
  }
  return answers
}

export interface NotificationData {
  /**
   * Several required hosts. Invitee and guest mail then carries no host address at all:
   * no host Reply-To and no host ATTENDEE (https://hourmere.com/docs/notifications).
   */
  collective: boolean
  booking: {
    id: string
    organizationId: string
    groupSlotId?: string | null
    status: string
    start: Temporal.Instant
    end: Temporal.Instant
    eventName: string
    location: MeetingLocation | null
    inviteePhone: boolean
    questions: Json | null
    responses: Json
    cancelReason: string | null
    rescheduledFromId: string | null
  }
  hosts: {
    id: string
    name: string
    displayName: string
    email: string
    timeZone: string
    locale: string | null
  }[]
  /** The invitee first, then guests. */
  attendees: {
    id: string
    name: string
    email: string
    timeZone: string
    locale: string | null
    isBooker: boolean
  }[]
  /** The booking this chain of reschedules began with, and how many reschedules ago. */
  root: {
    id: string
    depth: number
    ical_version: number
    ical_organizer_name: string | null
    ical_organizer_email: string | null
    calendar_reply_eligible: boolean
    calendar_reply_token_digest: string | null
    notification_snapshot: Json
    payment_confirmed_at: string | null
  }
  /** Hosts with a pinned provider calendar copy; do not email a second new invitation. */
  calendarCopyHosts: Set<string>
  /** The booking this one replaced. */
  previous: { start: Temporal.Instant; end: Temporal.Instant; status: string } | undefined
  /** A booking that replaced this one (it was cancelled by a reschedule). */
  replaced: boolean
  departureHandoffReplacement: boolean
  automaticConference: boolean
  conferenceRevision: number | undefined
  conferenceIdentity:
    | { organizerId: string; name: string | null; email: string | null; available: boolean }
    | undefined
}

/**
 * Everything the emails need, read now (the booking may have changed since the event), one
 * query at a time on one connection: a running job holds at most this one and its send
 * transaction's.
 */
export function loadNotificationData(
  db: Db,
  bookingId: string,
): Promise<NotificationData | undefined> {
  async function load(conn: Db): Promise<NotificationData | undefined> {
    const b = await conn
      .selectFrom('bookings as b')
      .leftJoin('event_types as et', 'et.id', 'b.event_type_id')
      .leftJoin('group_slots as gs', 'gs.id', 'b.group_slot_id')
      .select([
        'b.id',
        'b.organization_id',
        'b.group_slot_id',
        'b.status',
        'b.start_at',
        'b.end_at',
        'b.title',
        sql<Json | null>`CASE WHEN b.group_slot_id IS NULL THEN b.location ELSE gs.location END`.as(
          'location',
        ),
        'b.location_option',
        'b.responses',
        'b.cancel_reason',
        'b.notification_snapshot',
        'b.rescheduled_from_id',
        'et.title as event_title',
        'et.questions',
        'et.scheduling_type',
      ])
      .where('b.id', '=', bookingId)
      .executeTakeFirst()
    if (!b) return undefined
    const hosts = await conn
      .selectFrom('booking_hosts as bh')
      .innerJoin('auth.user as u', 'u.id', 'bh.user_id')
      .innerJoin('auth.member as member', (j) =>
        j.onRef('member.userId', '=', 'u.id').on('member.organizationId', '=', b.organization_id),
      )
      .leftJoin('profiles as p', 'p.user_id', 'bh.user_id')
      .leftJoin('schedules as s', (join) =>
        join.onRef('s.user_id', '=', 'bh.user_id').on('s.is_default', '=', true),
      )
      .select([
        'u.id',
        'u.name',
        'u.email',
        'p.handle as profile_handle',
        'p.time_zone as profile_zone',
        'p.locale as profile_locale',
        's.time_zone as schedule_zone',
      ])
      .where((eb) =>
        b.group_slot_id
          ? eb('bh.group_slot_id', '=', b.group_slot_id)
          : eb('bh.booking_id', '=', bookingId),
      )
      // Only addresses their owner proved. Accounts start verified; should one not be, it
      // gets nothing and is not named as organizer or attendee.
      .where('u.emailVerified', '=', true)
      .orderBy('u.id')
      .execute()
    // Every required host row, verified or not: a collective booking stays collective for
    // its invitee after hosts leave, so a remaining host's address is not newly revealed.
    const hostRows = await conn
      .selectFrom('booking_hosts')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where((eb) =>
        b.group_slot_id
          ? eb('group_slot_id', '=', b.group_slot_id)
          : eb('booking_id', '=', bookingId),
      )
      .executeTakeFirstOrThrow()
    const attendees = await conn
      .selectFrom('booking_attendees')
      .select(['id', 'name', 'email', 'time_zone', 'locale', 'is_booker'])
      .where('booking_id', '=', bookingId)
      .orderBy('is_booker', 'desc')
      .orderBy('id')
      .execute()
    const chain = await sql<NotificationData['root']>`
      WITH RECURSIVE chain (id, rescheduled_from_id, depth) AS (
        SELECT id, rescheduled_from_id, 0 FROM bookings WHERE id = ${bookingId}
        UNION ALL
        SELECT b.id, b.rescheduled_from_id, c.depth + 1
          FROM bookings b JOIN chain c ON b.id = c.rescheduled_from_id
         WHERE c.depth < 1000
      )
      SELECT c.id, c.depth, b.ical_version, b.ical_organizer_name, b.ical_organizer_email,
        b.calendar_reply_eligible, b.calendar_reply_token_digest, b.notification_snapshot,
        b.payment_confirmed_at
        FROM chain c JOIN bookings b ON b.id=c.id ORDER BY c.depth DESC LIMIT 1`.execute(conn)
    const root = chain.rows[0]
    if (!root) return undefined
    const copyHosts = await conn
      .selectFrom('booking_calendar_targets')
      .select('user_id')
      .where('root_booking_id', '=', root.id)
      .union(
        conn
          .selectFrom('booking_conference_mirrors')
          .select('user_id')
          .where('root_booking_id', '=', root.id)
          .where('calendar_id', 'is not', null),
      )
      .execute()
    const conference = await conn
      .selectFrom('booking_notification_conference_context')
      .selectAll()
      .where('booking_id', '=', bookingId)
      .executeTakeFirst()
    const conferenceIdentity =
      conference?.organizer_user_id && conference.organization_id
        ? {
            organizerId: conference.organizer_user_id,
            name: conference.invitation_organizer_name,
            email: conference.invitation_organizer_email,
            available: await conferenceOrganizerAvailable(conn, {
              ...conference,
              organizer_user_id: conference.organizer_user_id,
              organization_id: conference.organization_id,
            }),
          }
        : undefined
    const previous = b.rescheduled_from_id
      ? await conn
          .selectFrom('bookings')
          .select(['start_at', 'end_at', 'status'])
          .where('id', '=', b.rescheduled_from_id)
          .executeTakeFirst()
      : undefined
    const successor = await conn
      .selectFrom('bookings')
      .select('id')
      .where('rescheduled_from_id', '=', bookingId)
      .executeTakeFirst()
    const teamsLocation =
      isRecord(b.location) && b.location.kind === 'microsoft_teams'
        ? (await readTeamsMeetingLocations(conn, [b])).get(bookingId)
        : undefined

    return {
      collective: b.scheduling_type === 'collective' || Number(hostRows.count) > 1,
      conferenceIdentity,
      conferenceRevision: conference?.revision ?? undefined,
      booking: {
        id: b.id,
        organizationId: b.organization_id,
        groupSlotId: b.group_slot_id,
        status: b.status,
        start: instant(b.start_at),
        end: instant(b.end_at),
        eventName: b.event_title ?? b.title,
        location:
          b.group_slot_id && conference
            ? b.status === 'confirmed' &&
              conference.state === 'ready' &&
              conference.applied_revision === conference.revision &&
              conference.join_url &&
              isRecord(b.location)
              ? meetingLocation({ ...b.location, url: conference.join_url })
              : null
            : (teamsLocation ?? meetingLocation(b.location)),
        inviteePhone: isRecord(b.location_option) && b.location_option.askInvitee === true,
        questions: b.questions,
        responses: b.responses,
        cancelReason: b.cancel_reason,
        rescheduledFromId: b.rescheduled_from_id,
      },
      // Times in the host's profile zone, else their default schedule's, else UTC.
      hosts: hosts.map((h) => ({
        id: h.id,
        name: h.name.trim() || h.profile_handle || h.email,
        displayName: h.name.trim() || h.profile_handle || '',
        email: h.email,
        timeZone: timeZone(h.profile_zone) ?? timeZone(h.schedule_zone) ?? 'UTC',
        locale: h.profile_locale,
      })),
      attendees: attendees.map((a) => ({
        id: a.id,
        name: a.name,
        email: a.email,
        timeZone: timeZone(a.time_zone) ?? 'UTC',
        locale: a.locale,
        isBooker: a.is_booker,
      })),
      root,
      calendarCopyHosts: new Set([
        ...copyHosts.map((h) => h.user_id),
        ...(conference?.provider === 'google_meet' &&
        conference.calendar_id &&
        conference.organizer_user_id
          ? [conference.organizer_user_id]
          : []),
      ]),
      previous: previous && {
        start: instant(previous.start_at),
        end: instant(previous.end_at),
        status: previous.status,
      },
      replaced: successor !== undefined,
      departureHandoffReplacement:
        isRecord(b.notification_snapshot) &&
        b.notification_snapshot.departureHandoff === 'replacement',
      automaticConference: isRecord(b.location) && b.location.autoCreate === true,
    }
  }
  return db.isTransaction ? load(db) : db.connection().execute(load)
}

/** Whether the booking, as it is now, is still what the email says. */
function stillTrue(
  kind: NotificationKind,
  booking: { status: string; start: Temporal.Instant },
  now: Temporal.Instant,
): boolean {
  if (kind === 'cancelled') return booking.status === 'cancelled'
  if (kind === 'conference_failed') return booking.status === 'confirmed'
  return booking.status === 'confirmed' && Temporal.Instant.compare(booking.start, now) > 0
}

/** Whether the job's email still applies, judged from everything it loaded. */
function stillApplies(kind: NotificationKind, data: NotificationData, now: Temporal.Instant) {
  if (!stillTrue(kind, data.booking, now)) return false
  // A reschedule email needs the booking it replaced, cancelled by that reschedule.
  if (kind === 'rescheduled') return data.previous?.status === 'cancelled'
  // A booking cancelled by a reschedule is announced by the reschedule email.
  if (kind === 'cancelled') return !data.replaced
  return true
}

/** Thrown inside a send transaction to roll it back when the booking changed meanwhile. */
export class Overtaken extends Error {}
/** An obsolete host recipient must not suppress the original invitee's failure notice. */
class RecipientUnavailable extends Error {}

/** Private worker fence, never an externally supplied send/force-send capability. */
interface ConferenceNotificationClaim {
  leaseId: string
  attempt: number
}

interface CalendarReplyIssuance {
  organizationId: string
  rootId: string
  attendeeId: string
  organizerDigest: string
  sequence: number
  issuedAt: Date
}

const notificationReceiptKey = ['booking_id', 'kind', 'message_key', 'recipient'] as const

/**
 * Sends one recipient's email once, with a narrow duplicate window. The row in
 * booking_notifications is inserted first and the transaction stays open while the mail
 * server takes the email: a failed send rolls the row back (the job retries it), and a
 * concurrent attempt for the same recipient waits on the row and then skips. If the commit
 * fails after the server accepted the email, the retry sends it again (and the first copy's
 * manage link does not work: its hash was rolled back).
 */
export async function sendOnce(
  deps: NotificationDeps,
  key: {
    bookingId: string
    kind: NotificationKind | 'follow_up' | 'reschedule_requested' | 'reschedule_request_expired'
    messageKey?: string
    finalCheck?: (db: Db) => Promise<void>
    recipient: string
    email: string
    verifiedHost?: { id: string; email: string } | undefined
    conferenceRevision: number | undefined
    calendarReply?: CalendarReplyIssuance | undefined
    protectedCalendar?: boolean | undefined
    mandatoryCancellation?: boolean | undefined
  },
  withManageLink: boolean,
  message: (manageToken: string | undefined) => MailMessage,
  clock: () => Temporal.Instant,
  signal: AbortSignal | undefined,
  conferenceClaim: ConferenceNotificationClaim | undefined,
): Promise<'sent' | 'sent before' | 'overtaken' | 'recipient unavailable' | 'suppressed'> {
  const informational =
    key.kind === 'follow_up' ||
    key.kind === 'reschedule_requested' ||
    key.kind === 'reschedule_request_expired'
  const receiptKey = {
    booking_id: key.bookingId,
    kind: key.kind,
    message_key: key.messageKey ?? '',
    recipient: key.recipient,
  }
  // The same format as the token the booking services issue (32 random bytes, base64url).
  const token = withManageLink ? randomBytes(32).toString('base64url') : undefined
  const manageHash = token === undefined ? null : sha256(token)
  const replyMail = key.calendarReply && message(token)
  const hasRequest = (mail: MailMessage) =>
    deps.mailer.deliveryAvailable !== false &&
    (key.kind === 'confirmed' || key.kind === 'rescheduled') &&
    mail.attachments?.some((a) => a.contentType.startsWith('text/calendar; method=REQUEST;'))
  const issuance = replyMail && hasRequest(replyMail) ? key.calendarReply : undefined
  if (issuance) {
    // Commit the immutable snapshot first. A reply racing SMTP can distinguish a
    // pending handoff from a never-issued address. No manage link works until delivery.
    await deps.db
      .insertInto('booking_notifications')
      .values({
        ...receiptKey,
        calendar_reply_organization_id: issuance.organizationId,
        calendar_reply_booking_root_id: issuance.rootId,
        calendar_reply_attendee_id: issuance.attendeeId,
        calendar_reply_organizer_digest: issuance.organizerDigest,
        calendar_reply_sequence: issuance.sequence,
        calendar_reply_address: key.email,
        calendar_reply_issued_at: issuance.issuedAt,
      })
      .onConflict((oc) => oc.doNothing())
      .execute()
  }
  let suppression: { reason: SuppressionReason; recipientHash: string } | undefined
  try {
    const outcome = await deps.db.transaction().execute(async (trx) => {
      if (await isImportedBooking(trx, key.bookingId)) throw new Overtaken()
      if (key.verifiedHost) {
        const host = await lockVerifiedHostAddress(trx, key.verifiedHost)
        if (!host) throw new RecipientUnavailable()
        const member = await lockBookingHostMembership(trx, key.bookingId, host.id)
        if (!member) throw new RecipientUnavailable()
      }
      const receipt = () =>
        trx
          .updateTable('booking_notifications')
          .where('booking_id', '=', receiptKey.booking_id)
          .where('kind', '=', receiptKey.kind)
          .where('message_key', '=', receiptKey.message_key)
          .where('recipient', '=', receiptKey.recipient)
      const claimed = issuance
        ? await receipt()
            .set({ manage_token_hash: manageHash })
            .where('outcome', '=', 'sent')
            .where('calendar_reply_smtp_accepted_at', 'is', null)
            .where('calendar_reply_organization_id', '=', issuance.organizationId)
            .where('calendar_reply_booking_root_id', '=', issuance.rootId)
            .where('calendar_reply_attendee_id', '=', issuance.attendeeId)
            .where('calendar_reply_organizer_digest', '=', issuance.organizerDigest)
            .where('calendar_reply_sequence', '=', issuance.sequence)
            .where('calendar_reply_address', '=', key.email)
            .returning('calendar_reply_issued_at')
            .executeTakeFirst()
        : await trx
            .insertInto('booking_notifications')
            .values({ ...receiptKey, manage_token_hash: manageHash })
            .onConflict((oc) => {
              if (!key.protectedCalendar) return oc.doNothing()
              // A previously pending REQUEST may no longer qualify on retry. Clearing
              // the root binding also clears the rest of the snapshot via its trigger.
              return oc
                .columns(notificationReceiptKey)
                .doUpdateSet({
                  manage_token_hash: manageHash,
                  calendar_reply_booking_root_id: null,
                })
                .where('booking_notifications.outcome', '=', 'sent')
                .where('booking_notifications.calendar_reply_issued_at', 'is not', null)
                .where('booking_notifications.calendar_reply_smtp_accepted_at', 'is', null)
            })
            .returning('calendar_reply_issued_at')
            .executeTakeFirst()
      if (!claimed) return 'sent before'
      // Identity/member locks can wait behind an account edit after the host send. Read
      // the lifecycle only after those waits, without holding a booking lock over SMTP.
      if (!informational)
        await requireConferenceInvitationIdentity(
          trx,
          key.bookingId,
          key.kind as NotificationKind,
          true,
        )
      await lockNotificationEmailBudget(trx)
      // Read the booking and the clock again: it may have been cancelled, or have started,
      // while an earlier recipient's email went out. Without a lock, which would hold up
      // that cancel.
      const current = await trx
        .selectFrom('bookings as b')
        .leftJoin('booking_notification_conference_context as c', 'c.booking_id', 'b.id')
        .select(['b.status', 'b.start_at', 'c.revision as conference_revision'])
        .where('b.id', '=', key.bookingId)
        .executeTakeFirst()
      if (
        !current ||
        (informational
          ? current.status !== 'confirmed'
          : !stillTrue(
              key.kind as NotificationKind,
              { status: current.status, start: instant(current.start_at) },
              clock(),
            ))
      ) {
        throw new Overtaken()
      }
      if (!informational && (current.conference_revision ?? undefined) !== key.conferenceRevision)
        throw new NotificationRetryError(
          'The meeting changed before delivery; retry with its current details',
        )
      if (
        !key.finalCheck &&
        !informational &&
        !(await conferenceNotificationAllowed(trx, key.bookingId, key.kind as NotificationKind))
      )
        throw new Overtaken()
      if (
        conferenceClaim &&
        !(await trx
          .selectFrom('booking_conference_notifications')
          .select('booking_id')
          .where('booking_id', '=', key.bookingId)
          .where('kind', '=', key.kind)
          .where('lease_id', '=', conferenceClaim.leaseId)
          .where('attempts', '=', conferenceClaim.attempt)
          .where('lease_until', '>', new Date(clock().epochMilliseconds))
          .where('delivered', '=', false)
          .where('skipped_at', 'is', null)
          .where('exhausted_at', 'is', null)
          .executeTakeFirst())
      )
        throw new Overtaken()
      await key.finalCheck?.(trx)
      const recipientHash = notificationRecipientHash(key.email, deps.secret)
      const inviteeFacing = key.verifiedHost === undefined
      const reason = await notificationEmailBudget(
        trx,
        deps,
        recipientHash,
        inviteeFacing,
        new Date(clock().epochMilliseconds),
        key.email,
      )
      if (reason) {
        await receipt()
          .set({ outcome: 'suppressed', suppression_reason: reason, manage_token_hash: null })
          .execute()
        suppression = { reason, recipientHash: recipientHash.toString('hex') }
        return 'suppressed' as const
      }
      // An abort (worker shutdown) rejects here and rolls the row back for another worker.
      const bookingBrand = await trx
        .selectFrom('bookings')
        .select(['organization_id', 'series_occurrence_id'])
        .where('id', '=', key.bookingId)
        .executeTakeFirstOrThrow()
      if (!key.mandatoryCancellation && (await bookingDispatchBlocked(trx, key.bookingId)))
        throw new Overtaken()
      const mail = replyMail ?? message(token)
      const sentAt = await sendAndRecordBookingEmail(
        trx,
        deps.mailer,
        bookingBrand.organization_id,
        inviteeFacing ? recipientHash : null,
        () => mail,
        () => new Date(clock().epochMilliseconds),
        signal,
      ).catch((err: unknown) => {
        // A transport can echo part of the message. Keep only known-safe SMTP refusals.
        if (key.protectedCalendar && !(err instanceof MailRejectedError)) {
          throw new NotificationRetryError('Could not send the protected calendar notification')
        }
        throw err
      })
      if (claimed.calendar_reply_issued_at)
        await receipt()
          .set({
            calendar_reply_smtp_accepted_at: new Date(
              Math.max(sentAt.getTime(), claimed.calendar_reply_issued_at.getTime()),
            ),
          })
          .execute()
      if (bookingBrand.series_occurrence_id !== null && hasRequest(mail))
        await receipt().set({ calendar_attached: true }).execute()
      return 'sent' as const
    })
    // A rolled-back attempt is never reported as durable suppression.
    if (suppression)
      (deps.log ?? console.warn)(
        JSON.stringify({
          level: 'warn',
          event: 'notification_email_suppressed',
          bookingId: key.bookingId,
          kind: key.kind,
          ...suppression,
        }),
      )
    return outcome
  } catch (err) {
    if (err instanceof Overtaken) return 'overtaken'
    if (err instanceof RecipientUnavailable) return 'recipient unavailable'
    throw err
  }
}

/** Some recipients' emails were refused for now; a retry sends only those. */
export class NotificationRetryError extends Error {
  override name = 'NotificationRetryError'
}

const protectedCalendarFailureMessages = {
  protected_calendar_organizer_missing: 'The eligible booking has no protected calendar organizer',
  protected_calendar_smtp_unavailable: 'A protected calendar notification requires SMTP',
} as const
type ProtectedCalendarFailure = keyof typeof protectedCalendarFailureMessages

class ProtectedCalendarPrerequisiteError extends NotificationRetryError {
  readonly reason: ProtectedCalendarFailure

  constructor(reason: ProtectedCalendarFailure) {
    super(protectedCalendarFailureMessages[reason])
    this.reason = reason
  }
}

class ProtectedCalendarDeliveryFailed extends Error {
  override name = 'ProtectedCalendarDeliveryFailed'
}

const codesOf = (err: MailRejectedError) =>
  [err.responseCode, err.enhancedCode].filter(Boolean).join(' ') || 'no code'

export function invitationOrganizer(data: NotificationData) {
  const identity = data.conferenceIdentity
  return identity?.email && identity.name
    ? { id: identity.organizerId, name: identity.name, email: identity.email }
    : identity
      ? data.hosts.find((host) => host.id === identity.organizerId)
      : data.hosts[0]
}

/** Compare and set the root snapshot before SMTP. Every later version keeps this organizer. */
export async function pinCalendarOrganizer(db: Db, rootId: string, candidate: IcsPerson) {
  const update = db
    .updateTable('bookings')
    .set({ ical_organizer_name: candidate.name, ical_organizer_email: candidate.email })
    .where('id', '=', rootId)
    .where('ical_organizer_email', 'is', null)
  await (isProtectedCalendarReplyOrganizer(candidate.email)
    ? update
        .set({ notification_snapshot: sql<Json>`notification_snapshot - 'calendarReplyOrganizer'` })
        .where('calendar_reply_eligible', '=', true)
    : update
  ).execute()
  const pinned = await db
    .selectFrom('bookings')
    .select(['ical_organizer_name', 'ical_organizer_email'])
    .where('id', '=', rootId)
    .executeTakeFirstOrThrow()
  if (pinned.ical_organizer_name && pinned.ical_organizer_email)
    return { name: pinned.ical_organizer_name, email: pinned.ical_organizer_email }
}

/**
 * Sends the emails for one booking event to every host and attendee who has not had them
 * yet, if they still describe the booking (a later change may have overtaken them).
 */
async function deliverBookingNotification(
  deps: NotificationDeps,
  bookingId: string,
  kind: NotificationKind,
  {
    signal,
    conferenceClaim,
    handoff: handoffIntent,
    privateCancellation = false,
  }: {
    signal?: AbortSignal | undefined
    conferenceClaim?: ConferenceNotificationClaim | undefined
    handoff?: 'source' | 'replacement' | undefined
    privateCancellation?: boolean
  } = {},
): Promise<'completed' | 'skipped'> {
  const clock = deps.now ?? (() => Temporal.Now.instant())
  const now = clock()
  if (!(await conferenceNotificationAllowed(deps.db, bookingId, kind))) return 'skipped'
  const data = await loadNotificationData(deps.db, bookingId)
  if (!data || !stillApplies(kind, data, now)) return 'skipped'
  // Automatic conference jobs can enqueue a confirmation after the lifecycle job ran.
  // Keep the marker with its own root, without consulting the other booking chain.
  const handoff =
    kind === 'cancelled' && handoffIntent === 'source'
      ? 'source'
      : (kind === 'confirmed' || kind === 'conference_failed') &&
          (handoffIntent === 'replacement' || data.departureHandoffReplacement)
        ? 'replacement'
        : undefined
  let calendarOrganizer: IcsPerson | undefined =
    data.root.ical_organizer_name && data.root.ical_organizer_email
      ? { name: data.root.ical_organizer_name, email: data.root.ical_organizer_email }
      : undefined
  const plainText = handoff === 'source' && !calendarOrganizer
  const senderEmail = deps.mailer.senderEmail
  const modern = data.root.ical_version === 2 && Boolean(calendarOrganizer || senderEmail)
  const sendsCalendar = !plainText && kind !== 'reminder' && kind !== 'conference_failed'
  const stagedOrganizer = data.root.calendar_reply_eligible
    ? stagedCalendarReplyOrganizer(data.root.notification_snapshot)
    : undefined
  if (sendsCalendar && data.root.calendar_reply_eligible && !calendarOrganizer && !stagedOrganizer)
    throw new ProtectedCalendarPrerequisiteError('protected_calendar_organizer_missing')
  if (
    sendsCalendar &&
    (stagedOrganizer ||
      (calendarOrganizer && isProtectedCalendarReplyOrganizer(calendarOrganizer.email))) &&
    (!senderEmail || deps.mailer.deliveryAvailable === false)
  )
    throw new ProtectedCalendarPrerequisiteError('protected_calendar_smtp_unavailable')
  if (handoff && deps.mailer.deliveryAvailable === false) return 'skipped'
  const { booking, hosts, attendees } = data
  const payment =
    data.root.payment_confirmed_at &&
    (kind === 'confirmed' || kind === 'rescheduled' || kind === 'cancelled')
      ? await readBookingPayment(deps.db, data.root.id, booking.organizationId)
      : undefined
  const identity = data.conferenceIdentity
  const organizer = invitationOrganizer(data)
  if (
    data.automaticConference &&
    kind !== 'cancelled' &&
    kind !== 'conference_failed' &&
    (!identity?.available || !organizer)
  )
    throw new NotificationRetryError(
      'The pinned invitation organizer is unavailable; delivery remains pending',
    )
  const teams = booking.location?.kind === 'microsoft_teams'
  const invitee =
    attendees.find((a) => a.isBooker) ??
    (teams || kind === 'conference_failed' ? undefined : attendees[0])
  const log = deps.log ?? ((line: string) => console.warn(line))
  // Automatic invitation proof is checked above. Preserve the legacy no-host behavior.
  if (!organizer && kind !== 'conference_failed' && kind !== 'cancelled') {
    log(
      `${new Date().toISOString()} WARN ${BOOKING_NOTIFICATION_JOB}: booking ${bookingId} has no host with a verified email address; not sending its ${kind} emails`,
    )
    return 'skipped'
  }
  // Nobody it is for.
  if (!invitee) {
    if (kind === 'conference_failed')
      throw new NotificationRetryError(
        'The original invitee is unavailable; failure notification remains pending',
      )
    return 'skipped'
  }
  const bookingLanguage = interfaceLanguage(invitee.locale) ?? 'en'
  const guests = kind === 'conference_failed' ? [] : attendees.filter((a) => a !== invitee)
  const email: typeof bookingEmail = (...args) => ({
    ...bookingEmail(args[0], args[1], args[2], { ...args[3], handoff, plainText }),
    sensitive:
      data.automaticConference ||
      teams ||
      handoff !== undefined ||
      privateCancellation ||
      Boolean(protectedOrganizer && args[3]?.attachment),
    // A collective booking's invitee and guests get no host address: their replies go to
    // MAIL_FROM, and the email says so. Single-host and round-robin reply to their host.
    replyTo:
      args[2].role === 'host'
        ? { name: invitee.name, email: invitee.email }
        : organizer && !data.collective
          ? { name: organizer.name, email: organizer.email }
          : undefined,
  })

  const meeting: BookingEmailMeeting = {
    eventName: booking.eventName,
    // A logistical failure needs no calendar organizer and must still reach the original
    // invitee when the pinned host was deleted or is no longer verified.
    hostName: organizer?.name ?? bookingHostName(bookingLanguage),
    // Collective mail names hosts by display name only, never by an address fallback.
    hostNames:
      hosts.length > 1 || data.collective ? hosts.map((host) => host.displayName) : undefined,
    inviteeName: invitee.name,
    inviteeEmail: invitee.email,
    inviteeTimeZone: invitee.timeZone,
    guests: guests.map(({ name, email }) => ({ name, email })),
    start: booking.start,
    end: booking.end,
    location: booking.location,
    previous: data.previous,
    payment: payment?.summary,
  }
  // Persist before any SMTP call, with a compare-and-set: concurrent jobs and a changed
  // MAIL_FROM must never give the same UID two calendar organizers. The short UPDATE ends
  // before sendOnce opens its delivery transaction, so it holds no booking lock over SMTP.
  if (
    sendsCalendar &&
    !calendarOrganizer &&
    organizer &&
    (senderEmail || handoff === 'replacement')
  ) {
    // A collective root never pins a host address, even a legacy (v1) one first sent now.
    const candidate =
      data.collective && senderEmail
        ? {
            name:
              hosts.find((h) => h.id === organizer.id)?.displayName ||
              bookingHostName(bookingLanguage),
            email: senderEmail,
          }
        : { name: organizer.name, email: modern && senderEmail ? senderEmail : organizer.email }
    calendarOrganizer = await pinCalendarOrganizer(
      deps.db,
      data.root.id,
      stagedOrganizer ? { ...candidate, email: stagedOrganizer } : candidate,
    )
    if (stagedOrganizer && !calendarOrganizer)
      throw new NotificationRetryError('Calendar reply eligibility changed before delivery')
  }
  let protectedOrganizer = false
  if (
    sendsCalendar &&
    calendarOrganizer &&
    isProtectedCalendarReplyOrganizer(calendarOrganizer.email)
  ) {
    const reply = openCalendarReplyOrganizer(
      deps.secret,
      { bookingRootId: data.root.id, organizationId: booking.organizationId },
      calendarOrganizer.email,
    )
    if (reply.tokenDigest !== data.root.calendar_reply_token_digest) {
      throw new NotificationRetryError('The protected calendar organizer does not match its route')
    }
    calendarOrganizer = { ...calendarOrganizer, email: reply.address }
    protectedOrganizer = true
  }
  const organizerDigest =
    (kind === 'confirmed' || kind === 'rescheduled') &&
    protectedOrganizer &&
    data.root.calendar_reply_eligible &&
    calendarOrganizer
      ? sha256(calendarOrganizer.email).toString('hex')
      : undefined
  if (!plainText) calendarOrganizer ??= organizer
  // Hosts listed with their addresses in a calendar invitation. Hosts see each other; an
  // invitee or guest of a collective booking sees none (ORGANIZER stays as pinned) and finds
  // every host's name in SUMMARY and DESCRIPTION.
  const calendarHosts = (role: 'invitee' | 'host' | 'guest') =>
    role === 'host' || !data.collective ? hosts : []
  const calendarReplyIssuance = (
    attendee: (typeof attendees)[number],
  ): CalendarReplyIssuance | undefined => {
    if (!organizerDigest) return undefined
    // A deduplicated or host-only ATTENDEE entry cannot authorize an attendee reply.
    const address = attendee.email.toLowerCase()
    if (
      calendarHosts('invitee').some((host) => host.email.toLowerCase() === address) ||
      attendees.filter((person) => person.email.toLowerCase() === address).length !== 1 ||
      Buffer.byteLength(attendee.email) > 254 ||
      /[\s\p{Cc}]/u.test(attendee.email)
    )
      return undefined
    return {
      organizationId: booking.organizationId,
      rootId: data.root.id,
      attendeeId: attendee.id,
      organizerDigest,
      sequence: data.root.depth,
      issuedAt: new Date(now.epochMilliseconds),
    }
  }
  const invitation = (
    other: string,
    language: InterfaceLanguage,
    role: 'invitee' | 'host' | 'guest',
    hostId?: string,
    recipientId?: string,
  ) => {
    if (
      kind === 'reminder' ||
      kind === 'conference_failed' ||
      !calendarOrganizer ||
      (hostId !== undefined &&
        (Boolean(booking.groupSlotId) || (modern && data.calendarCopyHosts.has(hostId))))
    )
      return undefined
    const visibleAttendees = privateCancellation
      ? attendees.filter((a) => a.id === recipientId)
      : attendees
    const method = kind === 'cancelled' ? 'CANCEL' : 'REQUEST'
    const location = bookingLocationForRecipient(
      booking.location,
      booking.inviteePhone,
      role,
      language,
      Boolean(handoff),
    )
    const calendarLocation = calendarMeetingLocation(location, method, language)
    return icsAttachment({
      method,
      // The first booking of the chain: a reschedule updates the same calendar entry.
      uid: `${data.root.id}@${CALENDAR_UID_DOMAIN}`,
      // Each reschedule is a new version; a cancellation supersedes the current one.
      sequence: data.root.depth + (kind === 'cancelled' ? 1 : 0),
      stamp: now,
      start: booking.start,
      end: booking.end,
      // Each recipient sees the other person, while UID/SEQUENCE retain event identity.
      summary: calendarSummary(booking.eventName, other, language),
      description:
        [
          modern
            ? calendarBookingDescription(
                meeting.hostNames
                  ? bookingHostNames(meeting.hostNames, language)
                  : calendarOrganizer.name,
                language,
              )
            : undefined,
          kind !== 'cancelled' ? calendarResponseDescription(role, language) : undefined,
          calendarLocation.description,
        ]
          .filter(Boolean)
          .join('\n\n') || undefined,
      location: calendarLocation.location,
      organizer: {
        ...calendarOrganizer,
        sentBy:
          deps.mailer.senderEmail &&
          deps.mailer.senderEmail.toLowerCase() !== calendarOrganizer.email.toLowerCase()
            ? deps.mailer.senderEmail
            : undefined,
      },
      attendees: modern
        ? [
            ...calendarHosts(role).map(({ id, name, email }) => ({
              name,
              email,
              role: id === organizer?.id ? ('CHAIR' as const) : ('REQ-PARTICIPANT' as const),
              partstat: 'ACCEPTED' as const,
            })),
            ...visibleAttendees.map(({ name, email }) => ({
              name,
              email,
              partstat: 'NEEDS-ACTION' as const,
            })),
          ].filter(
            (a, index, people) =>
              people.findIndex((p) => p.email.toLowerCase() === a.email.toLowerCase()) === index,
          )
        : [
            ...visibleAttendees.map(({ name, email }) => ({ name, email })),
            ...calendarHosts(role)
              .filter((h) => h.id !== organizer?.id)
              .map(({ name, email }) => ({ name, email })),
          ],
    })
  }
  const toAttendee = (attendee: (typeof attendees)[number]) => ({
    key: `attendee:${attendee.id}`,
    email: attendee.email,
    verifiedHost: undefined,
    calendarReply: calendarReplyIssuance(attendee),
    withLinks: attendee === invitee && kind !== 'cancelled',
    message: (token: string | undefined) =>
      email(
        kind,
        {
          ...meeting,
          cancelReason: inviteeBookingProse(deps.db, booking.cancelReason),
          location: bookingLocationForRecipient(
            meeting.location,
            booking.inviteePhone,
            attendee === invitee ? 'invitee' : 'guest',
            bookingLanguage,
            Boolean(handoff),
          ),
        },
        {
          role: 'attendee',
          email: attendee.email,
          timeZone: attendee.timeZone,
          // Guests have no independent interface choice; follow the booking language.
          locale: bookingLanguage,
          manageLinks: token === undefined ? undefined : inviteeManageLinks(deps.publicUrl, token),
          repliesNotDelivered: data.collective,
        },
        {
          attachment: invitation(
            meeting.hostNames
              ? bookingHostNames(meeting.hostNames, bookingLanguage)
              : meeting.hostName,
            bookingLanguage,
            attendee === invitee ? 'invitee' : 'guest',
            hosts.find((h) => h.email.toLowerCase() === attendee.email.toLowerCase())?.id,
            attendee.id,
          ),
        },
      ),
  })
  // Hosts first (verified addresses, and they most need to know), then the invitee, then
  // guests: a guest address that is slow to answer must not hold up the others.
  const recipients = [
    ...hosts
      .filter(() => !privateCancellation && (!booking.groupSlotId || kind !== 'reminder'))
      .map((host) => ({
        key: `host:${host.id}`,
        email: host.email,
        verifiedHost: { id: host.id, email: host.email },
        calendarReply: undefined,
        withLinks: false,
        message: () =>
          email(
            kind,
            {
              ...meeting,
              cancelReason: booking.cancelReason,
              location: bookingLocationForRecipient(
                meeting.location,
                booking.inviteePhone,
                'host',
                host.locale,
              ),
            },
            {
              role: 'host',
              email: host.email,
              timeZone: host.timeZone,
              locale: host.locale,
              coHostNames: hosts
                .filter((other) => other.id !== host.id)
                .map((other) => other.displayName),
              answers: answersOf(
                booking.questions,
                booking.responses,
                interfaceLanguage(host.locale) ?? 'en',
              ),
            },
            {
              bookingUrl: hostBookingUrl(deps.publicUrl, bookingId),
              attachment: invitation(
                invitee.name,
                interfaceLanguage(host.locale) ?? 'en',
                'host',
                host.id,
              ),
            },
          ),
      })),
    toAttendee(invitee),
    ...guests.map(toAttendee),
  ]

  // One refused address must not hold up everyone else's email: refusals of an address are
  // collected and dealt with at the end. Anything else (the mail server unreachable, sign-in
  // or relaying refused, a sending limit, shutdown) would hit every remaining recipient the
  // same way, so it ends the attempt at once and the job is retried.
  const refused: string[] = []
  const gone: { key: string; err: MailRejectedError }[] = []
  // Recipients this run tried to send to (not those done in an earlier attempt).
  let attempted = 0
  for (const r of recipients) {
    signal?.throwIfAborted()
    try {
      const outcome = await sendOnce(
        deps,
        {
          bookingId,
          kind,
          recipient: r.key,
          email: r.email,
          verifiedHost: r.verifiedHost,
          conferenceRevision: data.conferenceRevision,
          calendarReply: r.calendarReply,
          protectedCalendar: protectedOrganizer,
          mandatoryCancellation:
            kind === 'cancelled' && (privateCancellation || handoff === 'source'),
        },
        r.withLinks,
        r.message,
        clock,
        signal,
        conferenceClaim,
      )
      // A later change (e.g. a cancellation) sends its own email.
      if (outcome === 'overtaken') return 'skipped'
      if (outcome === 'sent') attempted++
    } catch (err) {
      if (!(err instanceof MailRejectedError) || !err.recipientOnly) throw err
      attempted++
      if (err.permanent) gone.push({ key: r.key, err })
      else refused.push(`${r.key} (${codesOf(err)})`)
    }
  }
  // Every address tried in this run refused for good says more about the mail server than
  // about the addresses.
  if (gone.length > 0 && gone.length === attempted) {
    throw new NotificationRetryError(
      `the mail server refused every recipient it was offered for good (${gone.map((g) => codesOf(g.err)).join(', ')}); retrying rather than giving up on them`,
    )
  }
  for (const { key, err } of gone) {
    await deps.db
      .insertInto('booking_notifications')
      .values({ booking_id: bookingId, kind, recipient: key, outcome: 'rejected' })
      .onConflict((oc) =>
        oc
          .columns(notificationReceiptKey)
          .doUpdateSet({ outcome: 'rejected' })
          .where('booking_notifications.outcome', '=', 'sent')
          .where('booking_notifications.calendar_reply_issued_at', 'is not', null)
          .where('booking_notifications.calendar_reply_smtp_accepted_at', 'is', null),
      )
      .execute()
    log(
      `${new Date().toISOString()} WARN ${BOOKING_NOTIFICATION_JOB}: the mail server refused the ${kind} email for booking ${bookingId} to ${key} for good (${codesOf(err)}); not retrying`,
    )
  }
  if (refused.length) {
    throw new NotificationRetryError(
      `the mail server refused ${refused.length} of ${recipients.length} emails for now: ${refused.join(', ')}`,
    )
  }
  return 'completed'
}

/** Legacy jobs retain their void handler contract; the outbox records skipped outcomes. */
export async function sendBookingNotification(
  deps: NotificationDeps,
  bookingId: string,
  kind: NotificationKind,
  options: Parameters<typeof deliverBookingNotification>[3] = {},
): Promise<void> {
  await deliverBookingNotification(deps, bookingId, kind, options)
}

export {
  deliverSignInEmail,
  queuedSignInEmail,
  SIGN_IN_EMAIL_JOB,
  type SignInEmailDeps,
  SignInEmailPayload,
  signInEmailJobs,
  signInEmailMatches,
} from './sign-in.ts'

/** Legacy queued jobs and outbox jobs share this gate; no final invitation while unready. */
export async function conferenceNotificationAllowed(
  db: Db,
  bookingId: string,
  kind: NotificationKind,
  configurable = false,
) {
  if (await isImportedBooking(db, bookingId)) return false
  if (kind === 'cancelled') return true
  const row = await db
    .selectFrom('bookings as b')
    .leftJoin('booking_notification_conference_context as c', 'c.booking_id', 'b.id')
    .leftJoin('group_slots as gs', 'gs.id', 'b.group_slot_id')
    .select([
      sql<Json | null>`CASE WHEN b.group_slot_id IS NULL THEN b.location ELSE gs.location END`.as(
        'location',
      ),
      'b.status',
      'b.notification_snapshot',
      'c.state',
      'c.revision',
      'c.applied_revision',
      'c.join_url',
      'gs.state as slot_state',
    ])
    .where('b.id', '=', bookingId)
    .executeTakeFirst()
  if (row?.status !== 'confirmed' || (row.slot_state !== null && row.slot_state !== 'open'))
    return false
  if (
    !configurable &&
    kind === 'reminder' &&
    isRecord(row.notification_snapshot) &&
    row.notification_snapshot.executionMode === 'configurable'
  )
    return false
  const automatic = isRecord(row.location) && row.location.autoCreate === true
  if (!automatic) return kind !== 'conference_failed'
  if (kind === 'conference_failed') return row.state === 'failed'
  return (
    row.state === 'ready' &&
    row.applied_revision === row.revision &&
    isRecord(row.location) &&
    (typeof row.location.url === 'string' || typeof row.join_url === 'string')
  )
}

// An initial attempt plus twelve retries, counted durably across cron jobs and crashes.
const CONFERENCE_NOTIFICATION_ATTEMPTS = 13
const CONFERENCE_NOTIFICATION_LEASE_MS = 600_000
const CONFERENCE_NOTIFICATION_SEND_MS = 240_000
const conferenceRetryDelay = (attempt: number) => Math.min(60_000 * 2 ** (attempt - 1), 3_600_000)

function logConferenceNotificationExhausted(
  deps: NotificationDeps,
  row: { booking_id: string; kind: string },
  reason?: ProtectedCalendarFailure,
) {
  const log = deps.log ?? ((line: string) => console.warn(line))
  log(
    `WARN conference-notification-dispatch: booking ${row.booking_id} kind ${row.kind} exhausted its delivery budget${reason ? ` (${reason})` : ''}`,
  )
}

/** Claim only the outbox row; commit before any recipient transaction or network I/O. */
async function claimConferenceNotification(
  deps: NotificationDeps,
  now: Date,
  attempted: { booking_id: string; kind: string }[],
) {
  return deps.db.transaction().execute(async (trx) => {
    let query = trx
      .selectFrom('booking_conference_notifications as n')
      .innerJoin('bookings as b', 'b.id', 'n.booking_id')
      .innerJoin('booking_notification_conference_context as c', 'c.booking_id', 'b.id')
      .select(['n.booking_id', 'n.kind', 'n.attempts'])
      .where('n.delivered', '=', false)
      .where((eb) => eb.not(importedBookingCondition(eb.ref('n.booking_id'))))
      .where('n.skipped_at', 'is', null)
      .where('n.exhausted_at', 'is', null)
      .where('n.attempts', '<', CONFERENCE_NOTIFICATION_ATTEMPTS)
      .where('n.due_at', '<=', now)
      .where((eb) => eb.or([eb('n.lease_until', 'is', null), eb('n.lease_until', '<=', now)]))
      .where('b.status', '=', 'confirmed')
      .where((eb) => eb.or([eb('n.kind', '=', 'conference_failed'), eb('b.start_at', '>', now)]))
      .where((eb) =>
        eb.or([
          eb.and([eb('n.kind', '=', 'conference_failed'), eb('c.state', '=', 'failed')]),
          eb.and([eb('n.kind', '!=', 'conference_failed'), eb('c.state', '=', 'ready')]),
        ]),
      )
      .orderBy('n.due_at')
      .orderBy('n.booking_id')
      .orderBy('n.kind')
      .limit(1)
      .forUpdate('n')
      .skipLocked()
    if (attempted.length)
      query = query.where((eb) =>
        eb.not(
          eb.or(
            attempted.map((row) =>
              eb.and([eb('n.booking_id', '=', row.booking_id), eb('n.kind', '=', row.kind)]),
            ),
          ),
        ),
      )
    const row = await query.executeTakeFirst()
    if (!row) return
    const attempt = row.attempts + 1
    const leaseId = randomUUID()
    await trx
      .updateTable('booking_conference_notifications')
      .set({
        attempts: attempt,
        lease_id: leaseId,
        lease_until: new Date(now.getTime() + CONFERENCE_NOTIFICATION_LEASE_MS),
        due_at: new Date(now.getTime() + conferenceRetryDelay(attempt)),
      })
      .where('booking_id', '=', row.booking_id)
      .where('kind', '=', row.kind)
      .execute()
    return { ...row, attempt, leaseId }
  })
}

/** A durable, bounded per-row outbox independent of legacy exclusive notification keys. */
export async function dispatchConferenceNotifications(
  deps: NotificationDeps,
  signal?: AbortSignal,
) {
  const clock = () => new Date((deps.now?.() ?? Temporal.Now.instant()).epochMilliseconds)
  signal?.throwIfAborted()
  // A crashed last attempt already consumed the budget. Its expired claim becomes an
  // inspectable failure, not permission for a fourteenth send or a fabricated receipt.
  const expiredAt = clock()
  // Lifecycle changes need no delivery attempt. Leave live claims alone: their owner
  // records a skipped result after its per-recipient recheck, or a later sweep does.
  await sql`
    WITH obsolete AS (
      SELECT n.booking_id,n.kind FROM booking_conference_notifications AS n
      JOIN bookings AS b ON b.id=n.booking_id
      LEFT JOIN booking_notification_conference_context AS c ON c.booking_id=b.id
      WHERE NOT n.delivered AND n.skipped_at IS NULL AND n.exhausted_at IS NULL
        AND (n.lease_until IS NULL OR n.lease_until <= ${expiredAt})
        AND (b.status <> 'confirmed'
          OR EXISTS (SELECT 1 FROM bookings AS successor WHERE successor.rescheduled_from_id=b.id)
          OR (n.kind = 'conference_failed' AND c.state = 'ready')
          OR (n.kind <> 'conference_failed' AND b.start_at <= ${expiredAt}))
      ORDER BY n.due_at,n.booking_id,n.kind LIMIT 100 FOR UPDATE OF n SKIP LOCKED
    )
    UPDATE booking_conference_notifications AS n
      SET skipped_at=${expiredAt},last_error=NULL,lease_id=NULL,lease_until=NULL
      FROM obsolete WHERE n.booking_id=obsolete.booking_id AND n.kind=obsolete.kind`.execute(
    deps.db,
  )
  const expired = await sql<{ booking_id: string; kind: string }>`
    WITH expired AS (
      SELECT booking_id,kind FROM booking_conference_notifications
       WHERE NOT delivered AND skipped_at IS NULL AND exhausted_at IS NULL
         AND attempts >= ${CONFERENCE_NOTIFICATION_ATTEMPTS} AND lease_until <= ${expiredAt}
       ORDER BY lease_until,booking_id,kind LIMIT 100 FOR UPDATE SKIP LOCKED
    )
    UPDATE booking_conference_notifications AS n
       SET exhausted_at=${expiredAt},last_error='attempt_expired',lease_id=NULL,lease_until=NULL
      FROM expired WHERE n.booking_id=expired.booking_id AND n.kind=expired.kind
    RETURNING n.booking_id,n.kind`.execute(deps.db)
  for (const row of expired.rows) logConferenceNotificationExhausted(deps, row)
  const attempted: { booking_id: string; kind: string }[] = []
  for (let batch = 0; batch < 100; batch++) {
    signal?.throwIfAborted()
    const row = await claimConferenceNotification(deps, clock(), attempted)
    if (!row) return
    attempted.push(row)
    const kind = row.kind as NotificationKind
    const finish = () =>
      deps.db
        .updateTable('booking_conference_notifications')
        .where('booking_id', '=', row.booking_id)
        .where('kind', '=', row.kind)
        .where('lease_id', '=', row.leaseId)
        .where('attempts', '=', row.attempt)
        .where('lease_until', '>', clock())
        .where('exhausted_at', 'is', null)
        .where('delivered', '=', false)
        .where('skipped_at', 'is', null)
    let errorCode: 'recipient_retry' | 'delivery_failed' | 'interrupted' | undefined
    let protectedFailure: ProtectedCalendarFailure | undefined
    let outcome: 'completed' | 'skipped' | undefined
    const timeout = AbortSignal.timeout(CONFERENCE_NOTIFICATION_SEND_MS)
    try {
      outcome = await deliverBookingNotification(deps, row.booking_id, kind, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        conferenceClaim: { leaseId: row.leaseId, attempt: row.attempt },
      })
    } catch (error) {
      // Never retain the SMTP/provider/error body: it may contain private recipients.
      if (!signal?.aborted && error instanceof ProtectedCalendarPrerequisiteError)
        protectedFailure = error.reason
      errorCode = signal?.aborted
        ? 'interrupted'
        : error instanceof NotificationRetryError && !protectedFailure
          ? 'recipient_retry'
          : 'delivery_failed'
    }
    const exhausted = errorCode !== undefined && row.attempt >= CONFERENCE_NOTIFICATION_ATTEMPTS
    const result = await finish()
      .set({
        delivered: errorCode === undefined && outcome === 'completed',
        skipped_at: outcome === 'skipped' ? clock() : null,
        last_error: errorCode ?? null,
        exhausted_at: exhausted ? clock() : null,
        lease_id: null,
        lease_until: null,
      })
      .returning('booking_id')
      .execute()
    if (exhausted && result.length) logConferenceNotificationExhausted(deps, row, protectedFailure)
    signal?.throwIfAborted()
  }
}
export function conferenceNotificationDispatchJob(deps: NotificationDeps) {
  return defineJob({
    name: 'conference-notification-dispatch',
    payload: z.strictObject({}),
    policy: 'exclusive',
    concurrency: 1,
    schedule: { cron: '* * * * *', payload: {} },
    expireInSeconds: 300,
    retry: { limit: 12, delaySeconds: 30, backoff: true, maxDelaySeconds: 3600 },
    handler: (_payload, { signal }) => dispatchConferenceNotifications(deps, signal),
  })
}

async function requireConferenceInvitationIdentity(
  db: Db,
  bookingId: string,
  kind: NotificationKind,
  lock = false,
) {
  if (kind === 'cancelled' || kind === 'conference_failed') return
  const c = await db
    .selectFrom('booking_notification_conference_context')
    .selectAll()
    .where('booking_id', '=', bookingId)
    .executeTakeFirst()
  if (!c) return
  let user = db
    .selectFrom('auth.user')
    .select('id')
    .where('id', '=', c.organizer_user_id)
    .where('emailVerified', '=', true)
  if (c.invitation_organizer_email !== null)
    user = user.where('email', '=', c.invitation_organizer_email)
  if (lock) user = user.forShare()
  const u = await user.executeTakeFirst()
  let member = db
    .selectFrom('auth.member')
    .select('id')
    .where('userId', '=', c.organizer_user_id)
    .where('organizationId', '=', c.organization_id)
  if (lock) member = member.forShare()
  const m = await member.executeTakeFirst()
  if (!u || !m)
    throw new NotificationRetryError(
      'The pinned invitation organizer is unavailable; delivery remains pending',
    )
}

export {
  cleanupInvitationDeliveries,
  type InvitationDeliveryState,
  listPendingInvitationDeliveries,
  type PendingInvitationDelivery,
} from './invitation-deliveries.ts'
export {
  createMeetingPollEmailWorker,
  deliverMeetingPollEmail,
  type MeetingPollEmailDeps,
  type MeetingPollEmailRequest,
  meetingPollEmailJob,
} from './meeting-polls.ts'
export {
  deliverScheduledBookingEmail,
  enqueueScheduledBookingEmails,
  repairScheduledBookingEmails,
  type ScheduledEmailQueue,
  scheduledBookingEmailJob,
  scheduledBookingEmailRepairJob,
} from './scheduled.ts'
