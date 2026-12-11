import { createRoute, z } from '@hono/zod-openapi'
import { retryBookingConference, retryConferenceMirror } from '@hourmere/calendars'
import type { Db } from '@hourmere/db'
import {
  type AttendeeNoShowNotifier,
  type BookingNotifier,
  cancelGroupOccurrence,
  cancelHostBooking,
  cancelHostBookingSeries,
  cancelManagedBooking,
  cancelManagedBookingSeries,
  DEFAULT_PAGE_SIZE,
  DomainError,
  exportBookingsCsv,
  getGroupOccurrenceAttendees,
  getHostBookingCalendarReplyDetail,
  getHostBookingSeries,
  getManagedBookingDetails,
  getManagedBookingSeries,
  LOCATION_KINDS,
  listBookingAttendeeNoShows,
  listBookingSeries,
  listHostBookingSlots,
  listHostBookings,
  MAX_PAGE_SIZE,
  MAX_RECURRING_OCCURRENCES,
  MAX_SEARCH_LENGTH,
  MAX_SLOT_RANGE_DAYS,
  type ManagedBookingMutationSelector,
  type ManagedBookingSelector,
  type ManagedSlotRead,
  MIN_RECURRING_OCCURRENCES,
  type PublicContext,
  RescheduleRequestNoteSchema,
  ResponsesSchema,
  requestReschedule,
  rescheduleHostBooking,
  rescheduleManagedBooking,
  resolveBookingOrganization,
  type ServiceContext,
  setAttendeeNoShow,
  withManagedSlots,
} from '@hourmere/scheduling'
import type { HonoRequest, MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'
import type { CallerEnv } from '../caller.ts'
import { localeDescription } from '../i18n/locale-description.ts'
import { authenticated, ErrorBody, json, Question, type RouteModule } from '../openapi.ts'
import { createRateLimiter, PUBLIC_RATE_LIMITS, type RateLimit, rateLimit } from '../rate-limit.ts'
import { credentialBoundBookingOrigin, publicBookingAuditOrigin } from '../rest-scopes.ts'
import { restTeamReadAccess } from '../sso-read-routes.ts'
import { requireTeamRead } from '../sso-team-reads.ts'
import { bookingWriteAccess, EXPECTED_ORGANIZATION_HEADER } from '../team-management.ts'
import { PublicBranding } from './public-branding.ts'

// Schemas shared with the public routes (public.ts).

/** Whether Temporal (and so every service) can read it: e.g. at most nine fractional digits. */
const isTemporalInstant = (value: string) => {
  try {
    Temporal.Instant.from(value)
    return true
  } catch {
    return false
  }
}

export const Instant = z.iso
  .datetime({ offset: true })
  .refine(isTemporalInstant, 'must be an instant with at most nine fractional digits')
  .openapi({
    description:
      'An instant (RFC 3339, up to nine fractional digits; stored with microsecond precision). Responses always use UTC with a Z suffix.',
    example: '2026-11-02T09:00:00.000Z',
  })

export const LocationKind = z.enum(LOCATION_KINDS)

/** A bookable time: public slots and the times a booking can move to. */
export const Slot = z
  .object({
    start: Instant,
    end: Instant,
    seatsRemaining: z.number().int().positive().optional().openapi({
      description:
        'Group sessions only: seats currently available. Full sessions are omitted; availability is not a reservation.',
    }),
    capacity: z.number().int().positive().optional().openapi({
      description:
        'Group sessions only: total capacity of this occurrence. No attendee identities are exposed.',
    }),
  })
  .openapi('Slot')

/** A selected length is checked against the event type's current allowed list by the service. */
export const SelectedDurationMinutes = z.number().int().min(1).max(1440).openapi({
  description:
    "Selected meeting length in whole minutes, from the event type's allowedDurationsMinutes. Omitted uses the default for a new booking, or preserves the original booking length when rescheduling.",
})

const SlotRange = z.object({
  start: Instant,
  end: Instant,
  durationMinutes: z.coerce.number().pipe(SelectedDurationMinutes).optional(),
})

const ExpectedOrganizationHeaders = z.object({
  'x-expected-organization-id': z.string().optional().openapi({
    description:
      'Browser host actions bind this to the organization where the action opened. When supplied by a browser session, mismatched, removed or stale organization context returns 409 organization_context_changed. Optional for older clients and ignored for API keys.',
  }),
})

export const BookingLocation = z
  .looseObject({
    kind: LocationKind,
    url: z.unknown().optional().openapi({
      description: 'A ready Teams booking includes a validated HTTPS participant URL.',
    }),
    status: z.unknown().optional().openapi({
      description:
        'Microsoft Teams meeting state when available: join_url_pending, ready, teams_unavailable or writeback_failed. Clients must tolerate additional values.',
    }),
  })
  .openapi('BookingLocation', {
    description:
      'Where the meeting happens. Details depend on the kind: `number` (phone), `address` (in_person), `url` (link or a ready online meeting). A Teams join URL requires host access or the invitee’s booking capability.',
  })

const Attendee = z
  .object({
    id: z
      .uuid()
      .optional()
      .openapi({ description: 'Authenticated reads only: attendee identifier for host actions.' }),
    noShowMarkedAt: Instant.nullable().optional().openapi({
      description: 'Authenticated reads only: when this attendee was marked as a no-show.',
    }),
    noShowMarkedBy: z
      .string()
      .nullable()
      .optional()
      .openapi({ description: 'Authenticated reads only: the user who marked this attendee.' }),
    name: z.string(),
    email: z.string(),
    timeZone: z.string().openapi({ description: 'IANA time zone' }),
    locale: z.string().nullable().openapi({ description: localeDescription }),
    isBooker: z.boolean().openapi({
      description: 'The invitee who made the booking; the others are guests they added',
    }),
  })
  .openapi('Attendee')

export const Responses = ResponsesSchema.openapi('Responses', {
  description:
    "Answers to the event type's questions, keyed by question id: text for short_text, long_text and phone; one option for select; a list of options for multi_select; true or false for checkbox",
})

export const Booking = z
  .object({
    id: z.uuid(),
    series: z
      .object({
        id: z.uuid(),
        ordinal: z.int().min(1),
        count: z.int().min(2),
      })
      .nullable()
      .openapi({
        description:
          'The recurring series ID, stable 1-based occurrence ordinal and original occurrence count. A rescheduled successor keeps the same series metadata. Null for ordinary and imported bookings.',
      }),
    eventTypeId: z.uuid().nullable(),
    status: z.enum(['confirmed', 'cancelled']),
    groupSlotId: z.uuid().optional().openapi({
      description:
        'Authenticated host/team reads only: shared group occurrence identifier. Each booking is one independently managed seat.',
    }),
    isGroupSeat: z.boolean().optional().openapi({
      description:
        'True for a group-seat booking, which does not support host reschedule requests.',
    }),
    pendingReschedule: z
      .object({
        id: z.uuid(),
        expiresAt: Instant,
        note: z.string().nullable(),
      })
      .optional()
      .openapi({
        description:
          'An outstanding host request to choose another time. The original booking stays confirmed and blocks its slot; expiry keeps the original time.',
      }),
    start: Instant,
    end: Instant,
    title: z.string(),
    eventTypeTitle: z.string().nullable().optional().openapi({
      description:
        "Authenticated host reads only: the event type's current title, or null when deleted. The stored booking title remains historical; clients must verify its exact composition before localizing it.",
    }),
    location: BookingLocation.nullable(),
    conference: z
      .object({
        provider: z.enum(['google_meet', 'zoom']),
        status: z.enum(['pending', 'ready', 'failed']),
        errorCode: z.string().max(64).nullable().openapi({
          description:
            'Stable failure code, or null. conference_pending_timeout means Google still reports a pending conference after the polling budget; provider_unavailable means a provider or transport failure. Clients must accept additional codes.',
          example: 'conference_pending_timeout',
        }),
      })
      .optional(),
    conferenceCanRetry: z.boolean().optional().openapi({
      description: 'Authenticated host reads only: whether this caller is the pinned organizer.',
    }),
    calendarCopy: z
      .object({
        status: z.enum(['pending', 'ready', 'failed', 'not_configured']),
        errorCode: z.string().max(64).nullable(),
        canRetry: z.boolean(),
      })
      .optional()
      .openapi({
        description: 'Authenticated host reads only: this caller’s ordinary calendar copy.',
      }),
    responses: Responses,
    questions: z.array(Question).optional().openapi({
      description:
        'Authenticated host reads only: the imported booking’s original question definitions, including preserved notes.',
    }),
    canManageNoShow: z.boolean().optional().openapi({
      description:
        'Authenticated reads only: whether this caller can change attendee no-show markers now.',
    }),
    paidManagementUnavailable: z.literal(true).optional().openapi({
      description:
        'Authenticated host reads only: the payment binding prevents cancellation, rescheduling and reschedule requests.',
    }),
    attendees: z.array(Attendee).openapi({ description: 'The invitee first, then guests' }),
    coHosts: z
      .array(z.object({ name: z.string() }))
      .optional()
      .openapi({
        description:
          'Authenticated host reads only: the other booked hosts’ names, with no email addresses or internal identifiers. Omitted for single-host bookings.',
      }),
    rescheduledFromId: z.uuid().nullable().openapi({
      description: 'The booking this one replaced when it was rescheduled',
    }),
    rescheduledToId: z.uuid().nullable().optional().openapi({
      description:
        'Authenticated host reads only: the immediate successor booking in the same organization that this caller also hosts, or null. A rescheduled predecessor keeps status cancelled.',
    }),
    cancelledAt: Instant.nullable(),
    cancelReason: z.string().nullable(),
    source: z.enum(['web', 'embed', 'api', 'mcp', 'import']).openapi({
      description:
        'How the booking was made; import means a read-only busy record managed in the original system',
    }),
    managementPolicy: z.literal('local_only_read_only').optional().openapi({
      description:
        'Present for imported busy records: managed in the original system, without Hourmere management links, changes, retries, calendar writes or notifications.',
    }),
    createdAt: Instant,
    assignedHost: z
      .object({ name: z.string(), timeZone: z.string() })
      .nullable()
      .optional()
      .openapi({
        description:
          'The actual round-robin winner; no private host identity or availability mapping',
      }),
  })
  .openapi('Booking')

// Historical question and option IDs use the full PostgreSQL UUID format.
const StoredRoutingLabel = { id: z.guid(), label: z.string() }
const StoredRoutingQuestion = z.discriminatedUnion('type', [
  z.object({ ...StoredRoutingLabel, required: z.boolean(), type: z.enum(['short_text', 'email']) }),
  z.object({
    ...StoredRoutingLabel,
    required: z.boolean(),
    type: z.literal('select'),
    options: z.array(z.object(StoredRoutingLabel)),
  }),
])

const BookingRouting = z
  .object({
    formId: z.guid(),
    versionId: z.guid(),
    versionNumber: z.number().int().positive(),
    matchedRuleId: z.union([z.guid(), z.literal('fallback')]),
    resolvedRuleId: z.union([z.guid(), z.literal('fallback')]),
    questions: z.array(StoredRoutingQuestion),
    answers: z.record(z.string(), z.string()).openapi({
      description:
        'Original answers keyed by question UUID. Select answers are option UUIDs with labels in the stored questions.',
    }),
  })
  .openapi('BookingRouting')

const BookingPayment = z.object({
  status: z.string().openapi({ description: 'Currently paid. Clients must accept new values.' }),
  amountMinor: z.number().int().positive(),
  currency: z.string(),
  refundStatus: z.string().nullable().openapi({
    description:
      'None (null), requested, pending, succeeded or failed. Clients must accept new values.',
  }),
})

export const HostBookingCore = Booking.extend({
  payment: BookingPayment.extend({ stripeDashboardUrl: z.url().optional() }).optional(),
  routing: BookingRouting.optional().openapi({
    description: 'The original stored routing provenance and question and answer snapshots.',
  }),
})

const HostBookingAttendee = Attendee.extend({
  calendarReply: z
    .object({
      status: z.enum(['accepted', 'declined', 'tentative']),
      repliedAt: Instant.openapi({ description: 'Trusted receipt time of the recorded reply.' }),
    })
    .nullable()
    .openapi({
      description: 'Calendar RSVP intent. Null when unavailable or no reply is recorded.',
    }),
}).openapi('HostBookingAttendee')

export const HostBooking = HostBookingCore.extend({
  attendees: z
    .array(HostBookingAttendee)
    .openapi({ description: 'The invitee first, then guests' }),
  calendarRepliesEnabled: z.literal(true).optional().openapi({
    description: 'Present when the caller can see calendar replies for this invitation revision.',
  }),
}).openapi('HostBooking')

const SeriesMemberLinkState = z.enum(['none', 'pending', 'ready', 'failed'])

export const ManagedBooking = Booking.extend({
  linkState: SeriesMemberLinkState.optional().openapi({
    description:
      'Series-mode reads report the selected occurrence’s conference link state for the recipient. Guests see none for failed links.',
  }),
  branding: PublicBranding.optional(),
  payment: BookingPayment.optional(),
  eventType: z
    .object({
      title: z.string(),
      durationMinutes: z.number().int(),
      allowedDurationsMinutes: z.array(SelectedDurationMinutes).min(1).max(12).optional(),
    })
    .nullable()
    .openapi({
      description:
        'The event type as it is now; null once it is deleted. The booking start and end retain its actual length even if the default changes.',
    }),
  hosts: z.array(z.object({ name: z.string() })).openapi({
    description: "Who the invitee meets: each host's name",
  }),
  routingAnswers: z
    .array(z.object({ label: z.string(), answer: z.string() }))
    .optional()
    .openapi({
      description:
        'For a booking with stored routing provenance, the original answers in question order, using the saved question and selected option labels.',
    }),
  rescheduleRequest: z
    .object({
      id: z.uuid(),
      state: z.enum(['pending', 'expired', 'replaced', 'rescheduled', 'cancelled']).openapi({
        description:
          'pending: still open (also in pendingReschedule). expired: its deadline passed. replaced: the host sent a newer request. rescheduled: the booking was moved after the email was sent, by the invitee or a host. cancelled: the booking was cancelled. Clients must accept additional values.',
      }),
    })
    .optional()
    .openapi({
      description:
        "Present only when the manage token came from a host's reschedule request email: the request that email was sent for and what became of it. Other manage tokens omit it.",
    }),
  wasRescheduled: z.literal(true).optional().openapi({
    description:
      'Present when the manage link still resolves to a cancelled booking that was moved to a new time.',
  }),
  changeDeadlines: z
    .object({
      rescheduleBy: z.iso.datetime().nullable(),
      cancelBy: z.iso.datetime().nullable(),
    })
    .openapi({
      description:
        "The invitee's change deadlines this booking keeps (those of its event type when it was booked; later event type changes do not affect it). `rescheduleBy` is the earlier of the configured reschedule and cancel deadlines (a null setting imposes no limit from that side). From `rescheduleBy` on, rescheduling with this token fails with 409 `booking_reschedule_deadline_passed`; from `cancelBy` on, cancelling fails with 409 `booking_cancel_deadline_passed`. null = until the meeting starts. The host can still change the booking.",
    }),
}).openapi('ManagedBooking')

export const BookingWithToken = z
  .object({
    booking: Booking,
    manageToken: z.string().nullable().openapi({
      description:
        "The invitee's own manage token, sent as X-Manage-Token to /api/v1/bookings/manage. Returned once on creation or a single-booking invitee reschedule. Series-mode moves, creation replays and host reschedules return null. A host reschedule transfers the existing hash to the successor so the invitee's original token keeps working; an invitee reschedule leaves the old token on the cancelled booking. Emails carry their own tokens that follow the chain.",
    }),
  })
  .openapi('BookingWithToken')

export const BookingAttendees = z
  .object({
    data: z.array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        email: z.string(),
        isBooker: z.boolean(),
        noShowMarkedAt: Instant.nullable(),
        noShowMarkedBy: z.string().nullable(),
      }),
    ),
  })
  .openapi('BookingAttendees')

export const AttendeeNoShow = z
  .object({
    attendeeId: z.uuid(),
    noShowMarkedAt: Instant.nullable(),
    noShowMarkedBy: z.string().nullable(),
  })
  .openapi('AttendeeNoShow')

export const GroupAttendeesQuery = z.object({
  status: z.enum(['active', 'cancelled', 'all']).default('active').openapi({
    description: 'Active seats by default; request cancelled or all seats explicitly.',
  }),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
})

export const GroupOccurrenceAttendees = z
  .object({
    id: z.uuid(),
    eventTypeId: z.uuid().nullable(),
    title: z.string(),
    start: Instant,
    end: Instant,
    capacity: z.int(),
    activeSeats: z.int(),
    state: z.enum(['open', 'retired', 'host_cancelled']),
    pagination: z.object({ limit: z.int(), offset: z.int(), hasMore: z.boolean() }),
    attendees: z.array(
      z.object({
        bookingId: z.uuid(),
        id: z.uuid(),
        name: z.string(),
        email: z.string(),
        responses: Responses,
        status: z.enum(['confirmed', 'cancelled']),
        noShowMarkedAt: Instant.nullable(),
        noShowMarkedBy: z.string().nullable(),
      }),
    ),
  })
  .openapi('GroupOccurrenceAttendees')
export const CancelGroupOccurrenceResult = z
  .object({ id: z.uuid(), cancelledSeatCount: z.int() })
  .openapi('CancelGroupOccurrenceResult')

export const CancelBody = z
  .strictObject({ reason: z.string().max(1000).optional() })
  .openapi('CancelBooking')

export const RescheduleBody = z
  .strictObject({ start: Instant, durationMinutes: SelectedDurationMinutes.optional() })
  .openapi('Reschedule')

export const RescheduleRequestId = z.uuid().optional().openapi({
  description:
    'The pendingReschedule.id being answered. Fences replaced requests and makes a matching pick or cancellation safe to replay.',
})
export const ManagedCancelBody = z.strictObject({
  ...CancelBody.shape,
  rescheduleRequestId: RescheduleRequestId,
})
export const ManagedRescheduleBody = z.strictObject({
  ...RescheduleBody.shape,
  rescheduleRequestId: RescheduleRequestId,
})

export const RequestRescheduleBody = z
  .strictObject({
    idempotencyKey: z.uuid().openapi({
      description:
        'Retain this random UUID for retries. A new key replaces the current request; changed input with an existing key is refused.',
    }),
    note: RescheduleRequestNoteSchema.optional().openapi({
      description:
        'Optional plain text, at most 2000 UTF-16 code units, normalized like follow-up host notes. Included only in the email body.',
    }),
  })
  .openapi('RequestReschedule')

export const BookingPage = z
  .object({
    data: z.array(Booking),
    nextCursor: z.string().nullable().openapi({
      description: 'Pass as `cursor` to get the next page; null on the last page',
    }),
  })
  .openapi('BookingPage')

export const BookingSeriesSummary = z
  .object({
    seriesId: z.uuid(),
    eventTypeId: z.uuid().nullable(),
    revision: z.string().openapi({ description: 'Decimal series revision' }),
    timeZone: z.string().openapi({ description: 'Governing IANA time zone' }),
    count: z.number().int().min(MIN_RECURRING_OCCURRENCES).max(MAX_RECURRING_OCCURRENCES),
    createdAt: Instant,
  })
  .openapi('BookingSeriesSummary')

export const BookingSeriesPage = z
  .object({
    data: z.array(BookingSeriesSummary).max(MAX_PAGE_SIZE),
    nextAfter: z.uuid().nullable().openapi({
      description: 'Pass as after to get the next page. Null on the last page.',
    }),
  })
  .openapi('BookingSeriesPage')

const BookingSeriesOccurrence = z
  .object({
    id: z.uuid().openapi({ description: 'Stable occurrence identifier' }),
    ordinal: z.number().int().min(1).max(MAX_RECURRING_OCCURRENCES),
    bookingId: z.uuid().openapi({ description: 'Current booking at this ordinal' }),
    title: z.string(),
    start: Instant,
    end: Instant,
    status: z.enum(['confirmed', 'cancelled']),
    updatedSeparately: z.boolean(),
    linkState: SeriesMemberLinkState,
    location: BookingLocation.nullable(),
  })
  .openapi('BookingSeriesOccurrence', {
    description:
      'For a confirmed occurrence with a ready automatic conference, hosts and bookers receive the current join URL in location, including after it starts. Guest locations omit automatic Teams URLs and collected invitee phone numbers. Guests see none for failed link states.',
  })

export const BookingSeriesDetail = BookingSeriesSummary.extend({
  access: z.enum(['host', 'booker', 'guest']),
  occurrences: z.array(BookingSeriesOccurrence).max(MAX_RECURRING_OCCURRENCES),
}).openapi('BookingSeriesDetail')

export const CancelBookingSeriesBody = z
  .strictObject({
    scope: z.enum(['all', 'following']).openapi({
      description:
        'Select all occurrences or start at the given ordinal and include later ordinals.',
    }),
    fromOrdinal: BookingSeriesOccurrence.shape.ordinal.optional().openapi({
      description:
        'The first immutable ordinal to select. Required for following and omitted for all.',
    }),
    expectedRevision: z
      .string()
      .regex(/^\d{1,19}$/)
      .openapi({
        description: 'The decimal revision from the last series read.',
      }),
    reason: CancelBody.shape.reason,
  })
  .openapi('CancelBookingSeries')

function memberMutationBody<Shape extends z.ZodRawShape>(shape: Shape) {
  return z
    .strictObject({
      ...shape,
      // Resolve malformed ordinals as missing members, like the series-mode manage reads.
      ordinal: z.unknown().optional().openapi({
        type: 'integer',
        minimum: 1,
        maximum: MAX_RECURRING_OCCURRENCES,
      }),
      expectedRevision: CancelBookingSeriesBody.shape.expectedRevision.optional(),
    })
    .openapi({
      oneOf: [
        {
          // Neither property is nullable in the outer object, so this branch permits only omission.
          properties: { ordinal: { type: 'null' }, expectedRevision: { type: 'null' } },
        },
        {
          properties: { ordinal: { type: 'integer' }, expectedRevision: { type: 'string' } },
          required: ['ordinal', 'expectedRevision'],
        },
      ],
    })
}

const MemberCancelBody = memberMutationBody(ManagedCancelBody.shape)
const MemberRescheduleBody = memberMutationBody(ManagedRescheduleBody.shape)

function manageMutationSelector(
  req: HonoRequest,
  body: { ordinal?: unknown; expectedRevision?: string | undefined },
): ManagedBookingMutationSelector {
  const occurrenceToken = req.header('x-manage-token')
  const seriesManageToken = req.header('x-series-manage-token')
  if (
    occurrenceToken !== undefined &&
    (seriesManageToken !== undefined ||
      body.ordinal !== undefined ||
      body.expectedRevision !== undefined)
  )
    throw new DomainError('invalid', 'invalid_request')
  if (seriesManageToken === undefined) return occurrenceToken
  const ordinal = BookingSeriesOccurrence.shape.ordinal.safeParse(body.ordinal)
  if (!ordinal.success) throw new DomainError('not_found', 'booking_not_found', 'No such booking')
  if (body.expectedRevision === undefined) throw new DomainError('invalid', 'invalid_request')
  return { seriesManageToken, ordinal: ordinal.data, expectedRevision: body.expectedRevision }
}

const BookingSeriesCancellationMember = BookingSeriesOccurrence.pick({
  id: true,
  ordinal: true,
  bookingId: true,
  start: true,
  end: true,
  status: true,
}).openapi('BookingSeriesCancellationMember')

export const BookingSeriesCancellation = z
  .object({
    seriesId: z.uuid(),
    revision: BookingSeriesSummary.shape.revision,
    replayed: z.boolean(),
    affected: z.array(BookingSeriesCancellationMember).max(MAX_RECURRING_OCCURRENCES),
    unchanged: z.array(BookingSeriesCancellationMember).max(MAX_RECURRING_OCCURRENCES),
  })
  .openapi('BookingSeriesCancellation')

export const ListBookingSeriesQuery = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_SIZE)
    .optional()
    .openapi({
      description: `Page size, 1–${MAX_PAGE_SIZE} (default ${DEFAULT_PAGE_SIZE})`,
    }),
  after: z.uuid().optional().openapi({ description: 'nextAfter from the previous page' }),
})

/** Filters and paging for the host's bookings (GET /api/v1/bookings, MCP list_bookings). */
export const ListBookingsQuery = z.object({
  order: z.enum(['asc', 'desc']).optional().openapi({
    description: 'Order by start time and id: asc (default) or desc. Keep unchanged between pages.',
  }),
  from: Instant.optional().openapi({ description: 'Only bookings starting at or after' }),
  to: Instant.optional().openapi({ description: 'Only bookings starting before' }),
  endAfter: Instant.optional().openapi({ description: 'Only bookings ending after (exclusive)' }),
  endTo: Instant.optional().openapi({
    description: 'Only bookings ending at or before (inclusive)',
  }),
  status: z.enum(['confirmed', 'cancelled']).optional().openapi({
    description:
      'Only bookings with this status. cancelled includes bookings replaced by a reschedule; their rescheduledToId tells them apart.',
  }),
  q: z
    .string()
    .trim()
    .max(MAX_SEARCH_LENGTH)
    .refine((value) => !/\p{Cc}/u.test(value), 'q must not contain control characters')
    .optional()
    .openapi({
      description: `Search: bookings whose invitee name or email, or whose event type title, contains this text, ignoring case but not accents (Jose does not match José). Guests and answers are not searched. Trimmed; at most ${MAX_SEARCH_LENGTH} characters; % and _ match themselves; blank means no search. Narrows the caller's own list and never widens it. Keep it unchanged between pages.`,
    }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_SIZE)
    .optional()
    .openapi({ description: `Page size, 1–${MAX_PAGE_SIZE} (default 50)` }),
  cursor: z.string().optional(),
})

const error = (description: string) => ({ description, content: json(ErrorBody) })

const ManageToken = z.object({
  'x-manage-token': z.string().optional().openapi({
    description:
      "The invitee's secret: the `manageToken` the booking API returned, or the `token` in a link from a booking email (https://<app>/booking#token=…). A missing or unknown token gets 404 `booking_not_found`. After an invitee reschedule, the previous response token shows the cancelled booking; a host reschedule transfers that token's hash to the successor so it keeps working. Email tokens always follow the reschedule chain.",
  }),
})
const ManageMutationHeaders = ManageToken.extend({
  'x-series-manage-token': z.string().optional().openapi({
    description:
      'Private primary booker capability. Supply ordinal and expectedRevision in the body and omit X-Manage-Token.',
  }),
})
const SeriesManageToken = z.object({
  'x-series-manage-token': z.string().optional().openapi({
    description:
      'Private booker token returned on series creation or booker/guest token from a series email. A missing or unknown token returns 404 series_not_found.',
  }),
})
function manageReadSelector(req: HonoRequest): ManagedBookingSelector {
  const occurrenceToken = req.header('x-manage-token')
  const seriesManageToken = req.header('x-series-manage-token')
  if (occurrenceToken !== undefined && seriesManageToken !== undefined)
    throw new DomainError('invalid', 'invalid_request')

  const ordinals = req.queries('ordinal')
  if (occurrenceToken !== undefined && !ordinals) return occurrenceToken
  const ordinal = ordinals?.length === 1 ? ordinals[0] : undefined
  if (seriesManageToken !== undefined && ordinal && /^[1-9]\d*$/.test(ordinal))
    return { seriesManageToken, ordinal: Number(ordinal) }
  throw new DomainError('not_found', 'booking_not_found', 'No such booking')
}
const ManageReadHeaders = ManageToken.extend({
  'x-series-manage-token': z.string().optional().openapi({
    description:
      'Private booker or guest capability for a series. Supply the ordinal query parameter with this header.',
  }),
})
const SeriesMemberQuery = z.object({
  // The capability selector handles malformed and repeated ordinals with the same 404 as an unknown member.
  ordinal: z.unknown().optional().openapi({
    type: 'integer',
    minimum: 1,
    maximum: MAX_RECURRING_OCCURRENCES,
    description:
      'Stable occurrence number within the authorized series, starting at 1. Required with X-Series-Manage-Token.',
  }),
})
export const RECURRING_BOOKING_ADMISSION_DESCRIPTION =
  'New recurring series are refused unless the operator sets RECURRING_BOOKINGS_ENABLED=true, and existing series remain readable, manageable and cancellable regardless.'

const manageReadSelectorDescription = `Send one capability header. X-Manage-Token selects an ordinary booking or occurrence. X-Series-Manage-Token with ordinal selects the current booking for that occurrence, including after a move. Both headers together return 400 invalid_request. ${RECURRING_BOOKING_ADMISSION_DESCRIPTION}`
const manageReadNotFound = error(
  'Missing or unknown capability, or missing, invalid or inaccessible series ordinal (`booking_not_found`)',
)
export const SeriesCancellationKey = z.string().openapi({
  description: 'A fresh random key for each cancellation. Retry with the same key and input.',
  minLength: 1,
  maxLength: 255,
  pattern: '^[\\x21-\\x7e]{1,255}$',
})
const seriesManageSecurity: Record<string, string[]>[] = [{}, { apiKey: [] }]
const manageMutationNotFound = error(
  'Missing or unknown capability, guest capability, or unavailable series ordinal (`booking_not_found`)',
)
const rateLimited = error('Too many requests from this address (`rate_limited`); see Retry-After')
const seriesNotFound = error('No accessible booking series (`series_not_found`)')
const hostNotFound = error(
  'No such booking among those the caller hosts in this organization (`booking_not_found`)',
)
const unauthorized = error('No valid session or API key')
const keyRateLimited = error(
  "The API key's rate limit is used up (`rate_limited`); see Retry-After",
)
const hostRateLimited = error(
  "The caller's per-user limit or the API key's rate limit is used up (`rate_limited`); see Retry-After",
)
const crossOrigin = error(
  'A cookie-authenticated write that does not come from the app itself (`forbidden`)',
)
const invalidId = error('The id is not a UUID (`invalid_request`)')
const invalidCancel = error(
  'Invalid request (`invalid_request`), or a reason over 1000 characters or with control characters (`invalid_reason`)',
)
const invalidSeriesCancel = error(
  'Invalid request, request key, selection or reason (`invalid_request`, `invalid_idempotency_key`, `invalid_series_scope`, `invalid_reason`)',
)
const seriesCancelResult = {
  description: 'Affected and unchanged visible occurrences and the current series revision',
  content: json(BookingSeriesCancellation),
}
const seriesCancelBehavior = `Atomically cancels eligible confirmed occurrences that have not started. Following is determined by immutable ordinals. A no-op advances the revision without sending mail. Exact retries reuse the saved affected IDs and return current state. ${RECURRING_BOOKING_ADMISSION_DESCRIPTION}`

export interface BookingRoutesDeps {
  db: Db
  bookingExportMaxConcurrent?: number | undefined
  routingFormsEnabled?: boolean | undefined
  bookingMaxInviteeReschedules?: number | undefined
  automaticMeet?: boolean | undefined
  smsRemindersAvailable?: boolean | undefined
  automaticZoom?: boolean | undefined
  microsoftCalendarEnabled?: boolean | undefined
  now?: () => Temporal.Instant
  notifyAttendeeNoShow?: AttendeeNoShowNotifier | undefined
  /** Queues the booking emails in the transaction of each change; none are sent without it. */
  notify?: BookingNotifier | undefined
  /** Replaces PUBLIC_RATE_LIMITS.manage (and .slots for the reschedule slots), e.g. in tests. */
  rateLimits?: Partial<Record<keyof typeof PUBLIC_RATE_LIMITS, RateLimit>>
  /** Per-user host limits, separate from invitee IP counters; defaults are 30/120 per minute. */
  hostRateLimits?: Partial<Record<'manage' | 'slots', RateLimit>>
}

/**
 * /api/v1/bookings: the invitee's manage endpoints (unauthenticated, token in the
 * X-Manage-Token header, rate limited per client IP) and the host's bookings
 * (authenticated, scoped to the caller's organization).
 */
export function bookingRoutes({
  db,
  bookingMaxInviteeReschedules,
  bookingExportMaxConcurrent,
  routingFormsEnabled,
  now = () => Temporal.Now.instant(),
  notify,
  notifyAttendeeNoShow,
  automaticMeet,
  smsRemindersAvailable,
  automaticZoom,
  microsoftCalendarEnabled,
  rateLimits = {},
  hostRateLimits = {},
}: BookingRoutesDeps): RouteModule {
  const publicDeps: PublicContext = {
    db,
    now,
    notify,
    automaticMeet,
    smsRemindersAvailable,
    automaticZoom,
    microsoftCalendarEnabled,
    bookingMaxInviteeReschedules,
  }
  const manageLimit = rateLimit(createRateLimiter(rateLimits.manage ?? PUBLIC_RATE_LIMITS.manage))
  // Picking a new time pages through months of slots, so it counts like public slots.
  const manageSlotsLimit = rateLimit(
    createRateLimiter(rateLimits.slots ?? PUBLIC_RATE_LIMITS.slots),
  )
  // Authentication must run first: these counters follow the user across sessions, keys,
  // organizations and IPs, without consuming the anonymous invitee's address budget.
  const hostLimit = (limit: RateLimit) => {
    const limiter = createRateLimiter(limit)
    return createMiddleware<CallerEnv>(async (c, next) => {
      const retryAfter = limiter.hit(c.var.principal.user.id)
      if (retryAfter !== undefined) {
        c.header('Retry-After', String(retryAfter))
        return c.json({ error: 'rate_limited' }, 429)
      }
      await next()
    })
  }
  const hostManageLimit = hostLimit(hostRateLimits.manage ?? PUBLIC_RATE_LIMITS.manage)
  const hostSlotsLimit = hostLimit(hostRateLimits.slots ?? PUBLIC_RATE_LIMITS.slots)

  return ({ app, caller, scimResourcesEnabled, calendarRepliesEnabled }) => {
    const publicContext: PublicContext = scimResourcesEnabled
      ? { ...publicDeps, scimResourcesEnabled: true }
      : publicDeps
    type SlotReadEnv = { Variables: { managedSlots: ManagedSlotRead } }
    const selectSlotMember = createMiddleware<SlotReadEnv>(async (c, next) => {
      await withManagedSlots(publicContext, manageReadSelector(c.req), async (list) => {
        c.set('managedSlots', list)
        await next()
      })
    })
    const readSlots: [MiddlewareHandler<SlotReadEnv>, typeof selectSlotMember] = [
      manageSlotsLimit,
      selectSlotMember,
    ]
    // Tuples preserve caller's principal type through createRoute's middleware inference.
    const hostManage: [typeof caller, MiddlewareHandler<CallerEnv>] = [caller, hostManageLimit]
    const hostSlots: [typeof caller, MiddlewareHandler<CallerEnv>] = [caller, hostSlotsLimit]
    const context = (
      principal: ServiceContext['principal'],
      expectedOrganizationId?: string,
    ): ServiceContext => ({
      db,
      principal,
      notifyAttendeeNoShow,
      now,
      notify,
      automaticMeet,
      smsRemindersAvailable,
      automaticZoom,
      microsoftCalendarEnabled,
      bookingExportMaxConcurrent,
      routingFormsEnabled,
      authorizeOrganizationWrite: bookingWriteAccess(principal, expectedOrganizationId),
      ...(scimResourcesEnabled && { scimResourcesEnabled }),
    })

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/booking-series',
        operationId: 'listBookingSeries',
        summary: 'List hosted series',
        description: `Lists series hosted by the caller in their current organization, ordered by descending series ID. API keys require read, bookings or full scope. ${RECURRING_BOOKING_ADMISSION_DESCRIPTION}`,
        security: authenticated,
        middleware: caller,
        request: { query: ListBookingSeriesQuery },
        responses: {
          200: { description: 'A page of series summaries', content: json(BookingSeriesPage) },
          400: error('Invalid page size or cursor (`invalid_request`)'),
          401: unauthorized,
          429: keyRateLimited,
        },
      }),
      async (c) =>
        c.json(await listBookingSeries(context(c.var.principal), c.req.valid('query')), 200),
    )

    // Register the literal manage path before the authenticated series ID route.
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/booking-series/manage',
        operationId: 'getManagedBookingSeries',
        summary: 'Read a series by token',
        description: `A valid booker or guest capability in X-Series-Manage-Token is required. An optional bearer API key requires read, bookings or full scope and cannot substitute for the token. ${RECURRING_BOOKING_ADMISSION_DESCRIPTION}`,
        security: seriesManageSecurity,
        middleware: manageLimit,
        request: { headers: SeriesManageToken },
        responses: {
          200: {
            description: 'The series and its current members',
            content: json(BookingSeriesDetail),
          },
          401: unauthorized,
          404: seriesNotFound,
          429: {
            ...rateLimited,
            headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
          },
        },
      }),
      async (c) => {
        const series = await getManagedBookingSeries(
          publicContext,
          c.req.valid('header')['x-series-manage-token'],
        )
        return c.json(series, 200)
      },
    )

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/booking-series/{id}',
        operationId: 'getHostBookingSeries',
        summary: 'Read a hosted series',
        description: `A current host in the series organization can read the series and the current members they host. API keys require read, bookings or full scope. ${RECURRING_BOOKING_ADMISSION_DESCRIPTION}`,
        security: authenticated,
        middleware: caller,
        request: { params: z.object({ id: z.string().openapi({ description: 'Series UUID' }) }) },
        responses: {
          200: {
            description: 'The series and its current members',
            content: json(BookingSeriesDetail),
          },
          401: unauthorized,
          404: seriesNotFound,
          429: keyRateLimited,
        },
      }),
      async (c) =>
        c.json(await getHostBookingSeries(context(c.var.principal), c.req.valid('param').id), 200),
    )

    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/booking-series/manage/cancel',
        operationId: 'cancelManagedBookingSeries',
        summary: 'Cancel a series with the primary booker capability',
        description: `${seriesCancelBehavior} Supply the private primary booker capability in X-Series-Manage-Token. Guest capabilities cannot cancel. An optional bearer API key requires bookings or full scope and cannot substitute for the capability. The entire action fails if a selected upcoming occurrence has passed its booker cancellation deadline.`,
        security: seriesManageSecurity,
        middleware: manageLimit,
        request: {
          headers: z.object({
            'x-series-manage-token': z.string().optional().openapi({
              description:
                'Private primary booker capability. A missing or unauthorized capability returns 404 series_not_found.',
            }),
            'idempotency-key': SeriesCancellationKey,
          }),
          body: { content: json(CancelBookingSeriesBody), required: true },
        },
        responses: {
          200: seriesCancelResult,
          400: invalidSeriesCancel,
          401: unauthorized,
          404: seriesNotFound,
          409: error(
            'Series revision changed (`series_changed`), key reused with different input (`idempotency_key_reused`), or a selected occurrence reached the booker cancellation deadline (`booking_cancel_deadline_passed`)',
          ),
          429: {
            ...rateLimited,
            headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
          },
        },
      }),
      async (c) => {
        const headers = c.req.valid('header')
        return c.json(
          await cancelManagedBookingSeries(
            publicContext,
            headers['x-series-manage-token'] ?? '',
            { ...c.req.valid('json'), idempotencyKey: headers['idempotency-key'] },
            credentialBoundBookingOrigin(c),
          ),
          200,
        )
      },
      (result, c) => {
        if (!result.success)
          return c.json(
            { error: result.target === 'header' ? 'invalid_idempotency_key' : 'invalid_request' },
            400,
          )
      },
    )

    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/booking-series/{id}/cancel',
        operationId: 'cancelHostBookingSeries',
        summary: 'Cancel a hosted series',
        description: `${seriesCancelBehavior} The caller must host every targeted occurrence in the acting organization. Hosts can cancel after the booker cancellation deadline. API keys require bookings or full scope.`,
        security: authenticated,
        middleware: hostManage,
        request: {
          params: z.object({ id: z.string().openapi({ description: 'Series UUID' }) }),
          headers: ExpectedOrganizationHeaders.extend({
            'idempotency-key': SeriesCancellationKey,
          }),
          body: { content: json(CancelBookingSeriesBody), required: true },
        },
        responses: {
          200: seriesCancelResult,
          400: invalidSeriesCancel,
          401: unauthorized,
          403: crossOrigin,
          404: seriesNotFound,
          409: error(
            'Series revision changed (`series_changed`), key reused with different input (`idempotency_key_reused`), or browser organization context changed (`organization_context_changed`)',
          ),
          429: {
            ...hostRateLimited,
            headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
          },
        },
      }),
      async (c) => {
        const headers = c.req.valid('header')
        return c.json(
          await cancelHostBookingSeries(
            context(c.var.principal, headers['x-expected-organization-id']),
            c.req.valid('param').id,
            { ...c.req.valid('json'), idempotencyKey: headers['idempotency-key'] },
          ),
          200,
        )
      },
      (result, c) => {
        if (!result.success)
          return c.json(
            { error: result.target === 'header' ? 'invalid_idempotency_key' : 'invalid_request' },
            400,
          )
      },
    )

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/group-occurrences/{id}/attendees',
        operationId: 'getGroupOccurrenceAttendees',
        security: authenticated,
        middleware: caller,
        tags: ['Bookings'],
        summary: 'Read the private attendee list for a group occurrence',
        description:
          'Booked host or browser-session team owner/admin only. API keys and MCP OAuth are host-only. Missing and unauthorized occurrences return the same denial. Defaults to active seats; cancelled seats require an explicit filter. Pages contain at most 100 seats. Invitee manage tokens grant no access.',
        request: { params: z.object({ id: z.uuid() }), query: GroupAttendeesQuery },
        responses: {
          200: {
            description: 'Occurrence and private seat holders',
            content: json(GroupOccurrenceAttendees),
          },
          400: invalidId,
          401: unauthorized,
          403: error('insufficient_scope'),
          404: error('group_occurrence_not_found'),
          429: keyRateLimited,
        },
      }),
      async (c) =>
        c.json(
          await getGroupOccurrenceAttendees(
            context(c.var.principal),
            c.req.valid('param').id,
            c.req.valid('query'),
          ),
          200,
        ),
    )
    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/group-occurrences/{id}/cancel',
        operationId: 'cancelGroupOccurrence',
        security: authenticated,
        middleware: hostManage,
        tags: ['Bookings'],
        summary: 'Cancel a whole group occurrence',
        description:
          'Cancels all confirmed seats and closes the occurrence to new bookings. To cancel only one seat use the existing booking cancellation operation. Host or browser-session team owner/admin only; API keys and OAuth are host-only.',
        request: {
          params: z.object({ id: z.uuid() }),
          headers: ExpectedOrganizationHeaders,
          body: { required: true, content: json(CancelBody) },
        },
        responses: {
          200: {
            description: 'Cancelled occurrence and changed seat count',
            content: json(CancelGroupOccurrenceResult),
          },
          400: invalidId,
          401: unauthorized,
          403: crossOrigin,
          404: error('group_occurrence_not_found'),
          409: error('booking_in_past or organization_context_changed'),
          429: hostRateLimited,
        },
      }),
      async (c) =>
        c.json(
          await cancelGroupOccurrence(
            context(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
            c.req.valid('param').id,
            c.req.valid('json'),
          ),
          200,
        ),
    )

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/bookings/{id}/attendees',
        operationId: 'getBookingAttendees',
        security: authenticated,
        middleware: caller,
        tags: ['Bookings'],
        summary: 'Read attendees and no-show markers for a booking',
        description:
          'Booked hosts and browser-session team owners/admins only. API keys of every scope and MCP OAuth may read only bookings they host; other bookings return booking_not_found. Team administrators can obtain booking IDs from the team dashboard. No general listing visibility is expanded.',
        request: { params: z.object({ id: z.uuid() }) },
        responses: {
          200: {
            description: 'Attendee identifiers and attendance metadata',
            content: json(BookingAttendees),
          },
          400: invalidId,
          401: unauthorized,
          403: error('insufficient_scope'),
          404: hostNotFound,
          429: keyRateLimited,
        },
      }),
      async (c) =>
        c.json(
          {
            data: await listBookingAttendeeNoShows(
              context(c.var.principal),
              c.req.valid('param').id,
            ),
          },
          200,
        ),
    )
    app.openapi(
      createRoute({
        method: 'patch',
        path: '/api/v1/bookings/{id}/attendees/{attendeeId}/no-show',
        operationId: 'setAttendeeNoShow',
        security: authenticated,
        middleware: hostManage,
        tags: ['Bookings'],
        summary: 'Mark or unmark one attendee as a no-show',
        description:
          'Only booked hosts and browser-session team owners/admins, after the scheduled start. API keys of every scope and MCP OAuth are host-only; other bookings return booking_not_found. Imported and cancelled bookings are read-only for this action. Repeating the desired state preserves the marker. No invitee email, manage-page change or follow-up schedule change occurs.',
        request: {
          params: z.object({ id: z.uuid(), attendeeId: z.uuid() }),
          headers: ExpectedOrganizationHeaders,
          body: { required: true, content: json(z.strictObject({ noShow: z.boolean() })) },
        },
        responses: {
          200: {
            description: 'The current attendee no-show marker',
            content: json(AttendeeNoShow),
          },
          400: invalidId,
          401: unauthorized,
          403: error('Forbidden or insufficient_scope'),
          404: error('booking_not_found (also used for an unknown attendee)'),
          409: error(
            'booking_not_started, booking_cancelled, imported_booking_read_only or organization_context_changed',
          ),
          429: hostRateLimited,
        },
      }),
      async (c) => {
        if (
          c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !==
          'application/json'
        )
          return c.json({ error: 'invalid_request' }, 400)
        const { id, attendeeId } = c.req.valid('param')
        return c.json(
          await setAttendeeNoShow(
            context(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
            id,
            attendeeId,
            c.req.valid('json').noShow,
          ),
          200,
        )
      },
    )
    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/bookings/{id}/request-reschedule',
        operationId: 'requestReschedule',
        summary: 'Ask the invitee to choose another time',
        description:
          'For a confirmed future booking the caller hosts. Keeps the original slot booked while the invitee chooses through their manage link or cancels. A second request replaces the first. Imported and group-seat bookings are refused. The request expires after 48 hours, at the start, or at the invitee reschedule deadline of the booking, whichever comes first; once that deadline has passed the request is refused with 409 `booking_reschedule_deadline_passed` (move the booking yourself instead).',
        security: authenticated,
        middleware: hostManage,
        tags: ['Bookings'],
        request: {
          params: z.object({ id: z.uuid() }),
          headers: ExpectedOrganizationHeaders,
          body: { required: true, content: json(RequestRescheduleBody) },
        },
        responses: {
          200: {
            description: 'Booking with its outstanding request, or the current booking on replay',
            content: json(Booking),
          },
          400: error('Invalid input or note (`invalid_request`)'),
          401: unauthorized,
          403: crossOrigin,
          404: hostNotFound,
          409: error(
            'Booking cancelled, already started, the invitee reschedule deadline passed (`booking_reschedule_deadline_passed`), imported read-only, group-seat unsupported, idempotency key reused or organization context changed',
          ),
          429: hostRateLimited,
        },
      }),
      async (c) =>
        c.json(
          await requestReschedule(
            context(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
            c.req.valid('param').id,
            c.req.valid('json'),
          ),
          200,
        ),
    )

    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/bookings/{id}/conference/retry',
        operationId: 'retryBookingConference',
        security: authenticated,
        middleware: caller,
        tags: ['Bookings'],
        summary: 'Retry safe conference reconciliation for an assigned host',
        description:
          'A Google Meet conference_pending_timeout retry rechecks the same event and conference request without creating a replacement. Only an explicit conference_failed result permits a new request on that event.',
        request: {
          params: z.object({ id: z.uuid() }),
          headers: ExpectedOrganizationHeaders,
          body: { required: true, content: json(z.strictObject({})) },
        },
        responses: {
          204: { description: 'Durable reconciliation requested' },
          400: invalidId,
          401: unauthorized,
          403: crossOrigin,
          404: { description: 'No such booking or conference', content: json(ErrorBody) },
          409: {
            description: 'conference_not_retryable or organization_context_changed',
            content: json(ErrorBody),
          },
        },
      }),
      async (c) => {
        // Hono can skip JSON validation when Content-Type is absent. The documented
        // empty-object command still requires JSON, after authentication/CSRF checks.
        if (
          c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !==
          'application/json'
        )
          return c.json({ error: 'invalid_request', message: 'Send an empty JSON object.' }, 400)
        await retryBookingConference(
          context(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
          c.req.valid('param').id,
        )
        return c.body(null, 204)
      },
    )
    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/bookings/{id}/calendar-copy/retry',
        operationId: 'retryBookingCalendarCopy',
        security: authenticated,
        middleware: caller,
        tags: ['Bookings'],
        summary: 'Reconcile my pinned ordinary calendar copy',
        request: {
          params: z.object({ id: z.uuid() }),
          headers: ExpectedOrganizationHeaders,
          body: { required: true, content: json(z.strictObject({})) },
        },
        responses: {
          204: { description: 'Durable copy reconciliation requested' },
          400: invalidId,
          401: unauthorized,
          403: crossOrigin,
          404: hostNotFound,
          409: error('calendar_copy_not_retryable or organization_context_changed'),
        },
      }),
      async (c) => {
        if (
          c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !==
          'application/json'
        )
          return c.json({ error: 'invalid_request', message: 'Send an empty JSON object.' }, 400)
        await retryConferenceMirror(
          context(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
          c.req.valid('param').id,
        )
        return c.body(null, 204)
      },
    )
    // Registered before /api/v1/bookings/{id}…: Hono runs matching routes in registration
    // order, and "manage" would otherwise be taken for an id (and need a caller).
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/bookings/manage',
        summary: 'Read a booking with an occurrence or series capability',
        description: `${manageReadSelectorDescription} Series guests see only their own attendee record and permitted location details.`,
        middleware: manageLimit,
        request: { headers: ManageReadHeaders, query: SeriesMemberQuery },
        responses: {
          200: {
            description: 'The booking, with its event type, hosts and any saved routing answers',
            content: json(ManagedBooking),
          },
          400: error('Both capability headers supplied (`invalid_request`)'),
          404: manageReadNotFound,
          429: rateLimited,
        },
      }),
      async (c) => {
        const booking = await getManagedBookingDetails(publicContext, manageReadSelector(c.req))
        return c.json(booking, 200)
      },
    )

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/bookings/manage/slots',
        summary: 'Times the booking can move to',
        description: `${manageReadSelectorDescription} Series guest capabilities return 404 booking_not_found. Returns slots fully inside [start, end] with the booking itself ignored, so they may overlap its current time. Paid bookings keep their original duration. The same range limits as public slots (at most ${MAX_SLOT_RANGE_DAYS} days).`,
        middleware: readSlots,
        request: {
          headers: ManageReadHeaders,
          query: SlotRange.extend(SeriesMemberQuery.shape),
        },
        responses: {
          200: {
            description: 'Slots, sorted by start',
            content: json(z.object({ data: z.array(Slot) })),
          },
          400: error(
            'Both capability headers supplied or invalid parameters (`invalid_request`), a length outside the allowed list (`invalid_duration`), end not after start (`invalid_range`), or a range that is too long (`range_too_long`)',
          ),
          404: manageReadNotFound,
          409: error(
            'Already cancelled (`booking_cancelled`), the invitee reschedule limit is reached (`booking_reschedule_limit`), the reschedule deadline of the booking, or its cancel deadline, has passed (`booking_reschedule_deadline_passed`), already started (`booking_in_past`), the event type no longer takes bookings (`event_type_unavailable`) or the booking has no host (`booking_has_no_host`)',
          ),
          429: rateLimited,
        },
      }),
      async (c) => {
        const { start, end, durationMinutes } = c.req.valid('query')
        const slots = await c.var.managedSlots({
          start: Temporal.Instant.from(start),
          end: Temporal.Instant.from(end),
          durationMinutes,
        })
        return c.json({ data: slots }, 200)
      },
    )

    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/bookings/manage/cancel',
        operationId: 'cancelManagedBooking',
        summary: 'Cancel one booking with an occurrence or series capability',
        description: `With X-Manage-Token, cancels the booking selected by that token. With the primary booker’s X-Series-Manage-Token, supply the occurrence ordinal and the latest expectedRevision in the body. This cancels only its current booking, advances the series revision once and sends the ordinary occurrence notification. Guest capabilities return 404 booking_not_found. Both headers together return 400 invalid_request. ${RECURRING_BOOKING_ADMISSION_DESCRIPTION} Cancelling a paid booking requests a full refund. When answering a host request, pass pendingReschedule.id as rescheduleRequestId. Replaying that cancellation returns the cancelled booking with its original reason, even if the series revision has since changed. A picked, replaced or expired request returns reschedule_request_changed. Without that request ID, a stale series revision returns series_changed. An ordinary retry of a cancelled booking returns booking_cancelled.`,
        middleware: manageLimit,
        request: {
          headers: ManageMutationHeaders,
          body: { content: json(MemberCancelBody), required: false },
        },
        responses: {
          200: { description: 'The cancelled booking', content: json(Booking) },
          400: invalidCancel,
          404: manageMutationNotFound,
          409: error(
            "Series revision changed (`series_changed`), already cancelled (`booking_cancelled`), already started (`booking_in_past`), the booking's cancel deadline has passed (`booking_cancel_deadline_passed`; the host can still cancel it), the answered `rescheduleRequestId` expired, was replaced or was already resolved (`reschedule_request_changed`; load the booking again), or, with an email's token, the meeting kept being rescheduled while the request waited (`booking_changed`; try again)",
          ),
          429: rateLimited,
        },
      }),
      async (c) => {
        const body = c.req.valid('json') ?? {}
        const booking = await cancelManagedBooking(
          publicContext,
          manageMutationSelector(c.req, body),
          { reason: body.reason, rescheduleRequestId: body.rescheduleRequestId },
          publicBookingAuditOrigin(c),
        )
        return c.json(booking, 200)
      },
    )

    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/bookings/manage/reschedule',
        operationId: 'rescheduleManagedBooking',
        summary: 'Reschedule one booking with an occurrence or series capability',
        description: `Cancels the booking and books the new time in one step. The new time may overlap the old one. A paid booking keeps its duration and payment without another charge or a refund. With X-Manage-Token, returns the new booking and its manage token. With the primary booker’s X-Series-Manage-Token, supply the occurrence ordinal and the latest expectedRevision in the body. This moves only that occurrence, advances the series revision and returns manageToken null. Guest capabilities return 404 booking_not_found. Both headers together return 400 invalid_request. ${RECURRING_BOOKING_ADMISSION_DESCRIPTION} Invitee moves are limited across the entire chain (default five); reaching the instance limit returns 409 \`booking_reschedule_limit\`, while cancellation stays available. Host moves do not consume that limit. When answering a host request, pass pendingReschedule.id as rescheduleRequestId: an identical pick replay returns the saved successor with manageToken null even if its expectedRevision is now stale; a changed answer, replaced request or expired request returns reschedule_request_changed. Without that request ID, a stale series revision returns 409 series_changed. In single-booking mode the token returned for the old booking shows the cancelled booking, so a retry after a lost response gets 409 \`booking_cancelled\`; tokens from booking emails open the new booking (and would move it again). Group seats require an Idempotency-Key; an exact replay returns the same successor seat without a new manage token.`,
        middleware: manageLimit,
        request: {
          headers: ManageMutationHeaders.extend({
            'idempotency-key': z.string().optional().openapi({
              description:
                'Required for group-seat moves. Reuse the same key and request after a lost response; replay returns the same seat without recovering its manage token.',
            }),
          }),
          body: {
            content: json(MemberRescheduleBody),
            required: true,
          },
        },
        responses: {
          200: { description: 'The new booking', content: json(BookingWithToken) },
          400: error(
            'Invalid request (`invalid_request`) or length outside the allowed list (`invalid_duration`)',
          ),
          404: manageMutationNotFound,
          409: error(
            "Series revision changed (`series_changed`), already cancelled (`booking_cancelled`), the invitee reschedule limit is reached (`booking_reschedule_limit`), the booking's reschedule deadline, or its cancel deadline, has passed (`booking_reschedule_deadline_passed`; the host can still move it), already started (`booking_in_past`), without a host (`booking_has_no_host`), the event type no longer takes bookings (`event_type_unavailable`), the time is not offered (`slot_unavailable`, `slot_taken`), the answered `rescheduleRequestId` expired, was replaced or was already resolved (`reschedule_request_changed`; load the booking again), or, with an email's token, the meeting kept being rescheduled while the request waited (`booking_changed`; try again)",
          ),
          429: rateLimited,
        },
      }),
      async (c) => {
        const body = c.req.valid('json')
        const result = await rescheduleManagedBooking(
          publicContext,
          manageMutationSelector(c.req, body),
          {
            start: Temporal.Instant.from(body.start),
            durationMinutes: body.durationMinutes,
            rescheduleRequestId: body.rescheduleRequestId,
            idempotencyKey: c.req.valid('header')['idempotency-key'],
          },
          publicBookingAuditOrigin(c),
        )
        return c.json(result, 200)
      },
    )

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/bookings/{id}/slots',
        summary: 'Times a booking the caller hosts can move to',
        description: `The same reschedule slots as the invitee sees, with the current booking ignored so a new time may overlap it. Paid bookings keep their original duration. The caller must host this booking in their acting organization. The range is at most ${MAX_SLOT_RANGE_DAYS} days.`,
        security: authenticated,
        middleware: hostSlots,
        request: {
          params: z.object({ id: z.uuid() }),
          query: SlotRange,
        },
        responses: {
          200: {
            description: 'Slots, sorted by start',
            content: json(z.object({ data: z.array(Slot) })),
          },
          400: error(
            'Invalid parameters (`invalid_request`, `invalid_duration`, `invalid_range`, `range_too_long`)',
          ),
          401: unauthorized,
          404: hostNotFound,
          409: error(
            'Already cancelled (`booking_cancelled`), already started (`booking_in_past`), the event type no longer takes bookings (`event_type_unavailable`), or required hosts are unavailable (`booking_has_no_host`, `booking_hosts_unavailable`)',
          ),
          429: hostRateLimited,
        },
      }),
      async (c) => {
        const { start, end, durationMinutes } = c.req.valid('query')
        const slots = await listHostBookingSlots(
          context(c.var.principal),
          c.req.valid('param').id,
          {
            start: Temporal.Instant.from(start),
            end: Temporal.Instant.from(end),
            durationMinutes,
          },
        )
        return c.json({ data: slots }, 200)
      },
    )

    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/bookings/{id}/reschedule',
        operationId: 'rescheduleHostBooking',
        summary: 'Reschedule a booking the caller hosts',
        description:
          'Cancels the old booking and creates its successor in one transaction. A paid booking keeps its duration and payment without another charge or a refund. The caller must host the booking in their acting organization. Invitee links keep working, and manageToken is always null: host authority does not reveal an invitee bearer secret. Retrying the old id gets booking_cancelled.',
        security: authenticated,
        middleware: hostManage,
        request: {
          params: z.object({ id: z.uuid() }),
          headers: ExpectedOrganizationHeaders,
          body: { content: json(RescheduleBody), required: true },
        },
        responses: {
          200: {
            description: 'The successor booking, with manageToken null',
            content: json(BookingWithToken),
          },
          400: error(
            'Invalid request (`invalid_request`) or length outside the allowed list (`invalid_duration`)',
          ),
          401: unauthorized,
          403: crossOrigin,
          404: hostNotFound,
          409: error(
            'Already cancelled (`booking_cancelled`), already started (`booking_in_past`), the event type no longer takes bookings (`event_type_unavailable`), required hosts are unavailable (`booking_has_no_host`, `booking_hosts_unavailable`), the time is not offered (`slot_unavailable`, `slot_taken`), or the browser organization context changed (`organization_context_changed`)',
          ),
          429: hostRateLimited,
        },
      }),
      async (c) => {
        const result = await rescheduleHostBooking(
          context(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
          c.req.valid('param').id,
          {
            start: Temporal.Instant.from(c.req.valid('json').start),
            durationMinutes: c.req.valid('json').durationMinutes,
          },
        )
        return c.json(result, 200)
      },
    )

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/bookings',
        summary: 'Bookings the caller hosts',
        description:
          'Bookings in the organization the caller acts in where the caller is a host, ordered by start time and id, ascending by default. Use order=desc for newest first. Filter with status=cancelled for the cancelled view and q to search invitee name, invitee email and event type title. Paginated with a cursor: pass `nextCursor` from one page as `cursor` for the next (keep the other parameters, including order, status and q, the same).',
        security: authenticated,
        middleware: caller,
        request: { query: ListBookingsQuery },
        responses: {
          200: { description: 'A page of bookings', content: json(BookingPage) },
          400: error('Invalid parameters (`invalid_request`, `invalid_range`, `invalid_cursor`)'),
          401: unauthorized,
          429: keyRateLimited,
        },
      }),
      async (c) => {
        const q = c.req.valid('query')
        const page = await listHostBookings(context(c.var.principal), {
          order: q.order,
          from: q.from === undefined ? undefined : Temporal.Instant.from(q.from),
          to: q.to === undefined ? undefined : Temporal.Instant.from(q.to),
          endAfter: q.endAfter === undefined ? undefined : Temporal.Instant.from(q.endAfter),
          endTo: q.endTo === undefined ? undefined : Temporal.Instant.from(q.endTo),
          status: q.status,
          q: q.q,
          limit: q.limit,
          cursor: q.cursor,
        })
        return c.json(page, 200)
      },
    )

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/bookings/export.csv',
        operationId: 'exportBookingsCsv',
        summary: 'Download bookings as CSV',
        description:
          'Personal owners keep the full column set with a browser session or read/full API key. Personal exports end with series_id and series_ordinal, empty for ordinary and imported bookings. Team owners/admins require a current verified browser session; API keys and OAuth cannot export teams. Team columns follow the team-admin read whitelist: no booking title, custom answers, location, source, created_at or host email addresses. A repeatable-read snapshot streams 100-row keyset pages; one export per organization across processes, one export per user per process, and BOOKING_EXPORT_MAX_CONCURRENT per process (default 2), a 30-second stalled-reader timeout and five-minute deadline. Required [from,to) start range at most 366 days. UTF-8 without BOM by default; bom=true supports Excel. Personal JSON answers retain stable question IDs. Contains personal data; keep downloaded files private.',
        security: authenticated,
        middleware: caller,
        request: {
          query: ListBookingsQuery.omit({ limit: true, cursor: true, q: true })
            .extend({
              from: Instant,
              to: Instant,
              timeZone: z.string().optional(),
              eventTypeId: z.uuid().optional(),
              hostUserId: z.uuid().optional(),
              expectedOrganizationId: z.uuid().optional(),
              bom: z.enum(['true', 'false']).optional(),
              includeRoutingAnswers: z.enum(['true', 'false']).optional().openapi({
                description:
                  'Include routing provenance and saved answers before the final series columns in personal exports. Requires routing forms to be enabled, which is the default. False is equivalent to omitting the option.',
              }),
            })
            .strict(),
        },
        responses: {
          200: {
            description: 'CSV download with RFC 4180 quoting and formula protection',
            content: { 'text/csv': { schema: z.string() } },
          },
          400: error(
            'Invalid export filters or range, or routing answers requested for a team (`invalid_request`)',
          ),
          401: unauthorized,
          403: error(
            'Personal ownership or verified browser team-admin access required; team_management_access_denied for team agent credentials',
          ),
          404: error(
            'Routing answers requested while routing forms are disabled (`routing_forms_disabled`)',
          ),
          409: error(
            'export_user_in_progress when this user already has an export in this process, export_busy when the process cap is reached, export_in_progress for an active organization export, or organization_context_changed',
          ),
          429: keyRateLimited,
        },
      }),
      async (c) => {
        const q = c.req.valid('query')
        const body = await exportBookingsCsv(
          context(c.var.principal),
          {
            ...q,
            bom: q.bom === 'true',
            includeRoutingAnswers: q.includeRoutingAnswers === 'true',
          },
          c.req.raw.signal,
        )
        return new Response(body, {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="bookings.csv"',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      },
    )

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/bookings/{id}/organization',
        summary: 'Resolve the space of a booking visible to the browser session',
        description:
          'Read-only browser handoff. Rechecks the verified live session and membership in the booking space. Only a booked host or a team owner/admin receives its organization and access kind. Everyone else receives uniform booking_not_found. API keys and OAuth grants cannot resolve other spaces. Does not switch the session or grant host authority.',
        security: [{ session: [] }],
        middleware: caller,
        request: { params: z.object({ id: z.uuid() }) },
        responses: {
          200: {
            description: 'Authorized booking space',
            content: json(
              z.object({
                organizationId: z.uuid(),
                access: z.enum(['host', 'team_admin']),
              }),
            ),
          },
          400: invalidId,
          401: unauthorized,
          404: hostNotFound,
          429: keyRateLimited,
        },
      }),
      async (c) => {
        const check = restTeamReadAccess(c)
        return c.json(
          await resolveBookingOrganization(
            context(c.var.principal),
            c.req.valid('param').id,
            check && (async (scope) => requireTeamRead(await check(scope))),
          ),
          200,
        )
      },
    )

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/bookings/{id}',
        operationId: 'getBooking',
        summary: 'A booking the caller hosts',
        description:
          'A current host in the booking organization can read any stored routing snapshot and, when available, attendee calendar replies to the current invitation revision. API keys require read, bookings or full scope. Stored snapshots remain readable while routing forms are off.',
        security: authenticated,
        middleware: caller,
        request: { params: z.object({ id: z.uuid() }) },
        responses: {
          200: { description: 'The booking', content: json(HostBooking) },
          400: invalidId,
          401: unauthorized,
          404: hostNotFound,
          429: keyRateLimited,
        },
      }),
      async (c) =>
        c.json(
          await getHostBookingCalendarReplyDetail(
            context(c.var.principal),
            c.req.valid('param').id,
            calendarRepliesEnabled,
          ),
          200,
        ),
    )

    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/bookings/{id}/cancel',
        operationId: 'cancelHostBooking',
        summary: 'Cancel a booking the caller hosts',
        description: 'Cancelling a paid booking requests a full refund.',
        security: authenticated,
        middleware: caller,
        request: {
          params: z.object({ id: z.uuid() }),
          headers: ExpectedOrganizationHeaders,
          body: { content: json(CancelBody), required: false },
        },
        responses: {
          200: { description: 'The cancelled booking', content: json(Booking) },
          400: invalidCancel,
          401: unauthorized,
          403: crossOrigin,
          404: hostNotFound,
          409: error(
            'Already cancelled (`booking_cancelled`), already started (`booking_in_past`), or the browser organization context changed (`organization_context_changed`)',
          ),
          429: keyRateLimited,
        },
      }),
      async (c) => {
        const { reason } = (c.req.valid('json') as z.infer<typeof CancelBody> | undefined) ?? {}
        const booking = await cancelHostBooking(
          context(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
          c.req.valid('param').id,
          { reason },
        )
        return c.json(booking, 200)
      },
    )
  }
}
