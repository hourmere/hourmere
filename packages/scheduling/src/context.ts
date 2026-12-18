import type { Principal } from '@hourmere/auth'
import type { PaymentProviderAvailability } from '@hourmere/core/payment'
import type { Db } from '@hourmere/db'
import type { CalendarReplyOrganizerConfig } from './calendar-reply-organizer.ts'
import type { RecurringBookingAdmissionDeps } from './recurring-admission.ts'
import type { SuccessRedirectPolicy } from './success-redirect.ts'

/**
 * A change to a booking that people are told about (https://hourmere.com/docs/notifications).
 * The recipient loads current booking details when it acts.
 */
export type BookingEvent =
  | {
      type: 'created'
      bookingId: string
      start: Temporal.Instant
      series?: { id: string; ordinal: number; count: number }
      teamsMeeting?: true
      handoff?: 'replacement'
    }
  /** `bookingId` is the new booking, the one that replaced the old. */
  | { type: 'rescheduled'; bookingId: string; start: Temporal.Instant }
  | {
      type: 'cancelled'
      bookingId: string
      seriesAction?: 'bulk_cancel'
      handoff?: 'source'
      deletionGeneration?: string
    }
  | { type: 'reschedule_requested'; bookingId: string; requestId: string }
  | { type: 'reschedule_request_expired'; bookingId: string; requestId: string }

/**
 * Called by the booking services inside the transaction that makes the change, with that
 * transaction and the instant the service used for its checks; whatever it writes through
 * `trx` commits or rolls back with the booking. If it throws, the change fails. The server
 * queues the notification jobs here (enqueueBookingNotifications); scheduling itself knows
 * nothing about jobs or email.
 */
export type BookingNotifier = (trx: Db, event: BookingEvent, now: Temporal.Instant) => Promise<void>

export type AttendeeNoShowNotifier = (
  trx: Db,
  event: {
    bookingId: string
    attendeeId: string
    noShowMarkedAt: string | null
    noShowMarkedBy: string | null
  },
  now: Temporal.Instant,
) => Promise<void>

/**
 * What a service function receives for an authenticated call. REST routes and MCP tools
 * build it the same way, so people and agents get exactly the same behavior.
 */
export interface ServiceContext extends RecurringBookingAdmissionDeps {
  /** Cloud-only presentation decision for a persisted page owner or authorized preview. */
  hideBookingAttribution?: ((organizationId: string) => Promise<boolean>) | undefined
  notifyAttendeeNoShow?: AttendeeNoShowNotifier | undefined
  db: Db
  /** Server-generated correlation ID; never a raw header value. */
  requestId?: string | undefined
  /** Explicit operator SMS capability; defaults off. */
  smsRemindersAvailable?: boolean | undefined
  /** Present only when trusted server configuration enables new reply organizers. */
  calendarReplyOrganizer?: CalendarReplyOrganizerConfig | undefined
  paidBookingAvailability?: PaymentProviderAvailability | undefined
  /** Host-written follow-up body text; enabled unless the operator explicitly disables it. */
  followUpHostNotesEnabled?: boolean | undefined
  /** In-process SCIM resource capability. Defaults off. */
  scimResourcesEnabled?: boolean | undefined
  successRedirectPolicy?: SuccessRedirectPolicy | undefined
  /** Explicit instance capability; defaults off. */
  automaticMeet?: boolean | undefined
  automaticZoom?: boolean | undefined
  /** Whether the instance has a configured Microsoft Calendar connection flow. */
  microsoftCalendarEnabled?: boolean | undefined
  /** Per-process export capacity from validated server configuration; defaults to 2. */
  bookingExportMaxConcurrent?: number | undefined
  /** Effective routing forms availability for opt-in CSV columns. */
  routingFormsEnabled?: boolean | undefined
  principal: Principal
  /** The clock, injectable for tests. */
  now: () => Temporal.Instant
  /** Told about booking changes in their transaction; nobody is told when absent. */
  notify?: BookingNotifier | undefined
  /** Optional web draft binding, rechecked inside the organization write's transaction. */
  authorizeOrganizationWrite?:
    | ((trx: Db, organizationId: string, targetId?: string) => Promise<void>)
    | undefined
}

/** For unauthenticated flows such as public booking pages and invitee links. */
export interface PublicContext extends RecurringBookingAdmissionDeps {
  /** Trusted frame admission only. Recheck the signed target on the operation's connection. */
  bookingBinding?:
    | {
        organizationId: string
        eventId: string
        name: string
        generation: string
        validate: (trx: Db, lock: boolean) => Promise<void>
        /** Check time-based expiry again after queuing with the above locks held. */
        checkLease: (trx: Db) => Promise<void>
      }
    | undefined
  /** Cloud-only presentation decision for a persisted page owner or authorized preview. */
  hideBookingAttribution?:
    | ((organizationId: string, connection?: Db) => Promise<boolean>)
    | undefined
  paidCheckoutAvailable?: boolean | undefined
  /** Immutable team IDs the operator has opted into the public homepage catalog. */
  teamPublicHomeOrganizationIds?: readonly string[] | undefined
  smsRemindersAvailable?: boolean | undefined
  calendarReplyOrganizer?: CalendarReplyOrganizerConfig | undefined
  /** In-process SCIM resource capability. Defaults off. */
  scimResourcesEnabled?: boolean | undefined
  /** Whether trusted server configuration enables SMTP; waitlist enrollment needs mail. */
  smtpConfigured?: boolean | undefined
  db: Db
  /** Server-generated correlation ID; never a raw header value. */
  requestId?: string | undefined
  /** Shared waitlist attribution and enrollment secret, supplied only by trusted transports. */
  waitlistSecret?: string | undefined
  successRedirectPolicy?: SuccessRedirectPolicy | undefined
  /** Maximum invitee moves across one booking chain; defaults to 5, and 0 disables them. */
  bookingMaxInviteeReschedules?: number | undefined
  /** Explicit instance capability; defaults off. */
  automaticMeet?: boolean | undefined
  automaticZoom?: boolean | undefined
  /** Whether the instance has a configured Microsoft Calendar connection flow. */
  microsoftCalendarEnabled?: boolean | undefined
  now: () => Temporal.Instant
  /** Told about booking changes in their transaction; nobody is told when absent. */
  notify?: BookingNotifier | undefined
}
