// Booking tools: the same services, schemas and rules as the REST booking routes
// (routes/public.ts, routes/bookings.ts), shaped for agents.
import { z } from '@hono/zod-openapi'
import { retryBookingConference, retryConferenceMirror } from '@hourmere/calendars'
import type { Db } from '@hourmere/db'
import { auditActor } from '@hourmere/db/audit'
import {
  type AttendeeNoShowNotifier,
  type BookingNotifier,
  type BookingOrigin,
  cancelGroupOccurrence,
  cancelHostBooking,
  cancelHostBookingSeries,
  cancelManagedBooking,
  cancelManagedBookingSeries,
  createOneTimeBooking,
  createPublicBooking,
  createPublicBookingSeries,
  createPublicTeamBooking,
  createPublicTeamBookingSeries,
  DEFAULT_PAGE_SIZE,
  DomainError,
  getBookingActivity,
  getGroupOccurrenceAttendees,
  getHostBookingDetail,
  getHostBookingSeries,
  getManagedBookingSeries,
  getPublicEventType,
  getPublicTeamEventType,
  listBookingAttendeeNoShows,
  listBookingSeries,
  listHostBookings,
  listPublicSlots,
  listPublicTeamSlots,
  MAX_PAGE_SIZE,
  MAX_SLOT_RANGE_DAYS,
  type PublicContext,
  prepareBookingExport,
  previewPublicBookingSeries,
  previewPublicTeamBookingSeries,
  type RecurringBookingAdmissionDeps,
  type RoutingContinuationContext,
  recurringBookingAdmissionEnabled,
  requestReschedule,
  rescheduleHostBooking,
  rescheduleManagedBooking,
  type ServiceContext,
  setAttendeeNoShow,
  validTimeZone,
} from '@hourmere/scheduling'
import { createRateLimiter, PUBLIC_RATE_LIMITS, type RateLimit } from '../rate-limit.ts'
import { BookingActivity } from '../routes/analytics.ts'
import {
  AttendeeNoShow,
  Booking,
  BookingAttendees,
  BookingPage,
  BookingSeriesCancellation,
  BookingSeriesDetail,
  BookingSeriesPage,
  BookingWithToken,
  CancelBody,
  CancelBookingSeriesBody,
  CancelGroupOccurrenceResult,
  GroupAttendeesQuery,
  GroupOccurrenceAttendees,
  HostBooking,
  Instant,
  ListBookingSeriesQuery,
  ListBookingsQuery,
  RequestRescheduleBody,
  RescheduleBody,
  RescheduleRequestId,
  SelectedDurationMinutes,
  SeriesCancellationKey,
} from '../routes/bookings.ts'
import {
  BookingSeriesCreation,
  BookingSeriesPreview,
  BookingSeriesPreviewInput,
  bookRoutingContinuation,
  CreateBooking,
  CreateBookingSeries,
  PageParams,
  PublicEventType,
  RouteBookingToken,
  SeriesIdempotencyKey,
  Slot,
} from '../routes/public.ts'
import { defineTool, type McpCaller, type Tool } from './tools.ts'

const handle = PageParams.shape.handle.openapi({
  description:
    "The host's handle: the first path segment of their booking link https://<host>/<handle>/<slug>",
})
const slug = PageParams.shape.slug.openapi({
  description: 'The event type: the second path segment of the booking link',
})
const teamSlug = z.string().min(1).max(64).optional().openapi({
  description:
    'Exact-case team organization slug from /team/{teamSlug}/{slug}; give exactly one of handle or teamSlug',
})

const manageToken = z.string().openapi({
  description:
    'The manageToken returned when booking or moving as the invitee, or the token in a link from an invitee booking email (https://<host>/booking#token=<token>). Email tokens follow the meeting. A response token follows host moves, but stays on the cancelled booking after an invitee move.',
})

/** RFC 3339 with the zone's offset, e.g. 2026-11-02T10:00:00+01:00. */
const localTime = (iso: string, timeZone: string) =>
  Temporal.Instant.from(iso)
    .toZonedDateTimeISO(timeZone)
    .toString({ timeZoneName: 'never', fractionalSecondDigits: 0 })

const DEFAULT_MCP_SLOTS = 100
const MAX_MCP_SLOTS = 500

const FindSlotsInput = z
  .strictObject({
    locationOptionId: z
      .string()
      .optional()
      .describe('Selected event location; keep unchanged while paging and pass to create_booking.'),
    handle: handle.optional(),
    teamSlug,
    slug,
    durationMinutes: SelectedDurationMinutes.optional().openapi({
      description:
        'Selected meeting length in minutes from eventType.allowedDurationsMinutes; omitted uses the default. Keep this selection unchanged while paging and pass it to create_booking.',
    }),
    timeZone: z.string().min(1).max(64).openapi({
      description:
        'IANA time zone name, e.g. Europe/Berlin or America/New_York (numeric offsets such as +01:00 are refused: they ignore daylight saving time). startDate and endDate are days in this zone, and each slot is also given in it. Use the time zone of the person you are booking for.',
      example: 'Europe/Berlin',
    }),
    maxSlots: z.number().int().min(1).max(MAX_MCP_SLOTS).optional().openapi({
      description:
        'Maximum slots in this page; use after=nextAfter to continue with the same query',
      default: DEFAULT_MCP_SLOTS,
    }),
    after: Instant.optional().openapi({
      description:
        'Exclusive start instant from the previous page nextAfter; keep the same handle, slug, durationMinutes, dates and timeZone',
    }),
    startDate: z.iso.date().openapi({ description: 'First day to search, YYYY-MM-DD in timeZone' }),
    endDate: z.iso.date().openapi({
      description: `Last day to search (inclusive), YYYY-MM-DD in timeZone; at most ${MAX_SLOT_RANGE_DAYS} days in all`,
    }),
  })
  .refine((v) => (v.handle === undefined) !== (v.teamSlug === undefined), {
    message: 'Give exactly one of handle or teamSlug',
  })

const LocalSlot = Slot.extend({
  localStart: z.string().openapi({
    description: 'start in the requested timeZone, RFC 3339 with its UTC offset',
  }),
  localEnd: z.string().openapi({
    description: 'end in the requested timeZone, RFC 3339 with its UTC offset',
  }),
})

const FindSlotsOutput = z.object({
  eventType: PublicEventType,
  timeZone: z.string().openapi({
    description:
      'The requested time zone, with its letter case normalized (europe/berlin → Europe/Berlin)',
  }),
  slots: z.array(LocalSlot).max(MAX_MCP_SLOTS).openapi({
    description:
      "Bookable slots, sorted by start. Pass a slot's `start` unchanged to create_booking.",
  }),
  nextAfter: Instant.nullable().openapi({
    description:
      'Pass as after with the same query to get the next page; null when this page finishes the results. Availability is recalculated on every request.',
  }),
})

const PreviewSeriesInput = BookingSeriesPreviewInput.extend({
  handle: handle.optional(),
  teamSlug,
  slug,
}).refine((v) => (v.handle === undefined) !== (v.teamSlug === undefined), {
  message: 'Give exactly one of handle or teamSlug',
})

const CreateSeriesInput = CreateBookingSeries.extend({
  handle: handle.optional(),
  teamSlug,
  slug,
  idempotencyKey: SeriesIdempotencyKey,
}).refine((v) => (v.handle === undefined) !== (v.teamSlug === undefined), {
  message: 'Give exactly one of handle or teamSlug',
})

// The REST body's fields, after the page they belong to.
const CreateBookingInput = z
  .strictObject({
    handle: handle.optional(),
    teamSlug,
    slug: slug.optional(),
    oneTimeToken: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .optional()
      .openapi({
        description:
          'Secret token from the path of /book/{token}. Give this instead of handle, teamSlug and slug to consume a one-time link; keep it private. Prefilled name/email are editable and do not prove identity.',
      }),
    ...CreateBooking.omit({ source: true }).shape,
    start: CreateBooking.shape.start.openapi({
      description: 'The exact `start` of a slot from find_available_slots, unchanged',
    }),
    idempotencyKey: z.string().optional().openapi({
      description:
        'Makes retries safe: a retry with the same key and the same arguments returns the original booking (replayed: true, manageToken null) instead of booking again; the same key with different arguments fails with idempotency_key_reused. Use a new random value (e.g. a UUIDv4) per booking; 1–255 printable ASCII characters. Keys are scoped to your API key.',
    }),
    routeToken: RouteBookingToken.optional().openapi({
      description:
        'Private routing capability from route_lead. Use the start returned by find_routed_slots. Omit handle, teamSlug, slug, oneTimeToken and waitlistToken. Routing forms must be enabled to create a booking; exact authorized replays still work while off.',
    }),
  })
  .refine(
    (v) =>
      v.routeToken !== undefined ||
      (v.oneTimeToken !== undefined
        ? v.handle === undefined && v.teamSlug === undefined && v.slug === undefined
        : (v.handle === undefined) !== (v.teamSlug === undefined) && v.slug !== undefined),
    { message: 'Give oneTimeToken, or exactly one of handle or teamSlug together with slug' },
  )
  .refine(
    ({ routeToken, handle, teamSlug, slug, oneTimeToken, waitlistToken }) =>
      routeToken === undefined ||
      [handle, teamSlug, slug, oneTimeToken, waitlistToken].every(
        (selector) => selector === undefined,
      ),
    { message: 'Use routeToken without any public booking selector or waitlistToken' },
  )

const hasRouteToken = (args: unknown) =>
  typeof args === 'object' && args !== null && 'routeToken' in args

const CreateBookingOutput = BookingWithToken.extend({
  replayed: z.boolean().openapi({
    description:
      'True when an earlier call with the same idempotencyKey made this booking (manageToken is then null)',
  }),
})

const hasSeriesManageToken = (args: unknown) =>
  typeof args === 'object' && args !== null && 'seriesManageToken' in args

const RescheduleInput = z
  .strictObject({
    bookingId: z
      .uuid()
      .optional()
      .openapi({ description: 'Move a booking you host, by its id (see list_bookings)' }),
    manageToken: manageToken.optional(),
    seriesManageToken: z.string().optional().describe('Private primary-booker series capability.'),
    ordinal: CancelBookingSeriesBody.shape.fromOrdinal.openapi({
      description:
        'Immutable occurrence ordinal from get_booking_series. Use with seriesManageToken.',
    }),
    expectedRevision: CancelBookingSeriesBody.shape.expectedRevision.optional(),
    rescheduleRequestId: RescheduleRequestId,
    durationMinutes: SelectedDurationMinutes.optional().openapi({
      description:
        'Optional new length in minutes from the event type’s current allowedDurationsMinutes. Omitted preserves the booking’s original elapsed length, even if that option was removed.',
    }),
    start: RescheduleBody.shape.start.openapi({
      description:
        'The new start: the exact `start` of a slot from find_available_slots for the same event type',
    }),
  })
  .refine(
    (v) =>
      [v.bookingId, v.manageToken, v.seriesManageToken].filter((id) => id !== undefined).length ===
      1,
    { message: 'Give exactly one of bookingId, manageToken or seriesManageToken' },
  )
  .refine(
    (v) =>
      v.seriesManageToken === undefined
        ? v.ordinal === undefined && v.expectedRevision === undefined
        : v.ordinal !== undefined && v.expectedRevision !== undefined,
    { message: 'Provide ordinal and expectedRevision with seriesManageToken only' },
  )
  .refine((v) => v.rescheduleRequestId === undefined || v.bookingId === undefined, {
    message: 'rescheduleRequestId requires an invitee capability',
  })

const CancelInput = CancelBody.extend({
  rescheduleRequestId: RescheduleRequestId,
  bookingId: z.uuid().optional().openapi({
    description: 'Cancel as the host: the id of a booking you host (see list_bookings)',
  }),
  manageToken: manageToken.optional(),
  reason: CancelBody.shape.reason.openapi({
    description: 'Why the booking is cancelled, kept with it; at most 1000 characters',
  }),
})
  .refine((v) => (v.bookingId === undefined) !== (v.manageToken === undefined), {
    message:
      'Give exactly one of bookingId (to cancel as the host) or manageToken (to cancel as the invitee)',
  })
  .refine((v) => v.rescheduleRequestId === undefined || v.manageToken !== undefined, {
    message: 'rescheduleRequestId requires manageToken',
  })

const ListBookingsInput = z.strictObject(ListBookingsQuery.shape)

export interface BookingToolsDeps extends RecurringBookingAdmissionDeps {
  db: Db
  paidCheckoutAvailable?: boolean | undefined
  waitlistSecret?: string | undefined
  routingFormsEnabled?: boolean | undefined
  routingSecret?: string | undefined
  receiptNow?: RoutingContinuationContext['receiptNow']
  smtpConfigured?: boolean | undefined
  bookingMaxInviteeReschedules?: number | undefined
  now?: () => Temporal.Instant
  notifyAttendeeNoShow?: AttendeeNoShowNotifier | undefined
  /** Queues the booking emails in the transaction of each change, as for REST. */
  notify?: BookingNotifier | undefined
  automaticMeet?: boolean | undefined
  smsRemindersAvailable?: boolean | undefined
  automaticZoom?: boolean | undefined
  microsoftCalendarEnabled?: boolean | undefined
  /**
   * Per-user limits for discovery, booking and management; defaults to the public endpoints'
   * per-address limits (PUBLIC_RATE_LIMITS). Replaced in tests.
   */
  rateLimits?: Partial<Record<keyof typeof PUBLIC_RATE_LIMITS, RateLimit>>
}

/**
 * Tools for booking someone's public event type (as the invitee, like the booking page)
 * and for the bookings the caller hosts. Public-page actions, host reschedules and series
 * cancellation use the public endpoints' per-address limits, counted per user across their keys.
 * An agent behind a shared address (a hosted assistant) is not throttled by other
 * people's agents, and a person gets no more through agents than the booking page gives.
 */
export function bookingTools({
  db,
  paidCheckoutAvailable,
  waitlistSecret,
  routingFormsEnabled,
  routingSecret,
  receiptNow,
  smtpConfigured,
  bookingMaxInviteeReschedules,
  now = () => Temporal.Now.instant(),
  notify,
  notifyAttendeeNoShow,
  automaticMeet,
  smsRemindersAvailable,
  automaticZoom,
  microsoftCalendarEnabled,
  recurringBookingsEnabled,
  rateLimits = {},
}: BookingToolsDeps): Tool[] {
  const publicContext = (caller: McpCaller): PublicContext => ({
    db,
    paidCheckoutAvailable,
    waitlistSecret,
    smtpConfigured,
    now,
    notify,
    automaticMeet,
    smsRemindersAvailable,
    automaticZoom,
    microsoftCalendarEnabled,
    recurringBookingsEnabled,
    bookingMaxInviteeReschedules,
    ...(caller.scimResourcesEnabled && { scimResourcesEnabled: true }),
  })
  const context = (caller: McpCaller): ServiceContext => ({
    db,
    principal: caller,
    ...(caller.scimResourcesEnabled && { scimResourcesEnabled: true }),
    routingFormsEnabled,
    notifyAttendeeNoShow,
    now,
    notify,
    automaticMeet,
    smsRemindersAvailable,
    automaticZoom,
    microsoftCalendarEnabled,
  })
  const origin = (caller: McpCaller): BookingOrigin => ({
    source: 'mcp',
    audit: auditActor(caller),
    apiKeyId: caller.kind === 'api_key' ? caller.apiKeyId : null,
    oauthConsentId: caller.kind === 'oauth' ? caller.oauthConsentId : null,
    actorUserId: caller.user.id,
  })
  const limiter = (group: keyof typeof PUBLIC_RATE_LIMITS) =>
    createRateLimiter(rateLimits[group] ?? PUBLIC_RATE_LIMITS[group])
  const slotsLimit = limiter('slots')
  const bookLimit = limiter('book')
  const manageLimit = limiter('manage')

  const findAvailableSlots = defineTool({
    name: 'find_available_slots',
    scopeModes: ['personal', 'team'],
    scopeMode: (args) =>
      typeof args === 'object' && args !== null && 'teamSlug' in args ? 'team' : 'personal',
    title: 'Find available slots',
    description: `Lists the times someone's event type can be booked between two dates, and the event type itself (title, default and allowed durations, selectable locations with public labels and phone collection requirements, the questions its booking form asks, and the host's time zone when applicable; round-robin metadata omits it). Choose locationOptionId from eventType.locations and pass the same id to create_booking; omission uses the default or first option. Host phone numbers, addresses and custom links are revealed only after booking. Choose durationMinutes from allowedDurationsMinutes when a different length is needed; omission uses the default. Use it before create_booking or reschedule_booking. The event type is identified by its booking link https://<host>/<handle>/<slug>. Each slot is given in UTC (start, end) and in the requested timeZone (localStart, localEnd); pass start unchanged to create_booking. Returns at most maxSlots slots (default 100, maximum 500) from a search of at most ${MAX_SLOT_RANGE_DAYS} days. If nextAfter is not null, pass it as after with the same query to continue. Availability can change between pages; recheck before booking. Paid events require checkout through the public booking page. eventType.recurrence lists the permitted patterns, zone and occurrence limit when recurring bookings are available for the event.`,
    input: FindSlotsInput,
    output: FindSlotsOutput,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run(args, call) {
      call.rateLimit(slotsLimit)
      const timeZone = validTimeZone(args.timeZone)
      const first = Temporal.PlainDate.from(args.startDate)
      const last = Temporal.PlainDate.from(args.endDate)
      if (Temporal.PlainDate.compare(last, first) < 0) {
        throw new DomainError('invalid', 'invalid_range', 'endDate must not be before startDate')
      }
      if (first.until(last).days >= MAX_SLOT_RANGE_DAYS) {
        throw new DomainError(
          'invalid',
          'range_too_long',
          `Search at most ${MAX_SLOT_RANGE_DAYS} days at a time`,
        )
      }
      const start = first.toZonedDateTime(timeZone).toInstant()
      // Midnight after the last day. A daylight saving change can make the days an hour
      // longer than the service's limit; that hour is cut from the end of the range.
      const nextDay = last.add({ days: 1 }).toZonedDateTime(timeZone).toInstant()
      const longest = start.add({ hours: MAX_SLOT_RANGE_DAYS * 24 })
      const end = Temporal.Instant.compare(nextDay, longest) > 0 ? longest : nextDay
      const pageInput = { handle: (args.teamSlug ?? args.handle) as string, slug: args.slug }
      const pub = publicContext(call.caller)
      const eventType = await (args.teamSlug !== undefined
        ? getPublicTeamEventType
        : getPublicEventType)(pub, pageInput)
      const slots = await (args.teamSlug !== undefined ? listPublicTeamSlots : listPublicSlots)(
        pub,
        {
          ...pageInput,
          start,
          end,
          durationMinutes: args.durationMinutes,
          locationOptionId: args.locationOptionId,
        },
      )
      const after = args.after === undefined ? null : Temporal.Instant.from(args.after)
      const remaining =
        after === null
          ? slots
          : slots.filter((slot) => Temporal.Instant.compare(slot.start, after) > 0)
      const limit = args.maxSlots ?? DEFAULT_MCP_SLOTS
      const page = remaining.slice(0, limit)
      return {
        eventType,
        timeZone,
        nextAfter: remaining.length > limit ? (page.at(-1)?.start ?? null) : null,
        slots: page.map((s) => ({
          ...s,
          localStart: localTime(s.start, timeZone),
          localEnd: localTime(s.end, timeZone),
        })),
      }
    },
  })

  const previewBookingSeries = defineTool({
    name: 'preview_booking_series',
    scopeModes: ['personal', 'team'],
    scopeMode: (args) =>
      typeof args === 'object' && args !== null && 'teamSlug' in args ? 'team' : 'personal',
    title: 'Preview a booking series',
    description:
      'Checks every date in a recurring booking request without placing a hold. Give exactly one of handle or teamSlug from the event booking link, together with slug. Use eventType.recurrence from find_available_slots for the allowed patterns, maximum count and governing time zone. Include the numeric UTC offset for firstLocalStart in that time zone. Review all returned dates and availability before proceeding. Returns recurrence_not_supported while recurring bookings are disabled on the instance.',
    input: PreviewSeriesInput,
    output: BookingSeriesPreview,
    privateInput: () => true,
    privateValidationMessage: 'Invalid series preview request',
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    checkRateLimit(call) {
      call.rateLimit(slotsLimit)
    },
    async run({ handle, teamSlug, ...input }, call) {
      const context = publicContext(call.caller)
      if (teamSlug !== undefined)
        return previewPublicTeamBookingSeries(context, { handle: teamSlug, ...input })
      return previewPublicBookingSeries(context, { handle: handle as string, ...input })
    },
  })

  const createBooking = defineTool({
    name: 'create_booking',
    scopeModes: ['personal', 'team', 'oneTimeLink', 'routed'],
    privateInput: (args) =>
      hasRouteToken(args) ||
      (typeof args === 'object' &&
        args !== null &&
        ('oneTimeToken' in args || 'waitlistToken' in args)),
    privateDiagnostics: hasRouteToken,
    scopeMode: (args) =>
      hasRouteToken(args)
        ? 'routed'
        : typeof args === 'object' && args !== null && 'oneTimeToken' in args
          ? 'oneTimeLink'
          : typeof args === 'object' && args !== null && 'teamSlug' in args
            ? 'team'
            : 'personal',
    title: 'Create a booking',
    description:
      "Books a slot of someone's event type for an invitee, as their booking page would. start must be the exact start of a slot find_available_slots returned. Answer the event type's questions in responses, keyed by question id (required ones must be answered). Returns the booking and its manageToken: keep the token, it is shown only this once and is what reschedule_booking and cancel_booking need to act as the invitee. Fails with slot_unavailable if the time is not offered and slot_taken if someone else just booked it; then pick another slot. Fails with booking_changed if the round-robin host pool or activation changed while the call waited; call find_available_slots again before retrying. Choose locationOptionId from the event locations; askInvitee phone options require inviteePhone normalized to E.164 (common phone separators are removed). Use the same locationOptionId for slot lookup and booking. location_unavailable means the chosen option cannot be used by the assigned host. Pass the same durationMinutes used to find the slot; omission uses the event type’s default. Pass an idempotencyKey so that a retry after a lost response cannot book twice. For a one-time link, provide only oneTimeToken instead of handle/teamSlug/slug; it is consumed atomically with the booking. Unavailable links return the same one_time_link_not_found error; reschedule the resulting booking with its manageToken. For paid events, send the invitee to the public booking page to complete Stripe Checkout.",
    input: CreateBookingInput,
    output: CreateBookingOutput,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    async run(args, call) {
      call.rateLimit(bookLimit)
      const pub = publicContext(call.caller)
      if (args.routeToken !== undefined) {
        return bookRoutingContinuation(
          { ...pub, routingFormsEnabled, routingSecret, receiptNow },
          {
            routeToken: args.routeToken,
            start: args.start,
            durationMinutes: args.durationMinutes,
            locationOptionId: args.locationOptionId,
            inviteePhone: args.inviteePhone,
            smsConsent: args.smsConsent,
            invitee: args.invitee,
            guests: args.guests,
            responses: args.responses,
          },
          origin(call.caller),
          args.idempotencyKey,
        )
      }
      if (args.oneTimeToken !== undefined) {
        return createOneTimeBooking(
          pub,
          {
            token: args.oneTimeToken,
            start: Temporal.Instant.from(args.start),
            durationMinutes: args.durationMinutes,
            locationOptionId: args.locationOptionId,
            inviteePhone: args.inviteePhone,
            smsConsent: args.smsConsent,
            invitee: args.invitee,
            guests: args.guests,
            responses: args.responses,
            idempotencyKey: args.idempotencyKey,
          },
          origin(call.caller),
        )
      }
      const { replayed, ...result } = await (args.teamSlug !== undefined
        ? createPublicTeamBooking
        : createPublicBooking)(
        pub,
        {
          handle: (args.teamSlug ?? args.handle) as string,
          slug: args.slug as string,
          start: Temporal.Instant.from(args.start),
          durationMinutes: args.durationMinutes,
          locationOptionId: args.locationOptionId,
          inviteePhone: args.inviteePhone,
          smsConsent: args.smsConsent,
          invitee: args.invitee,
          guests: args.guests,
          responses: args.responses,
          waitlistToken: args.waitlistToken,
          idempotencyKey: args.idempotencyKey,
        },
        origin(call.caller),
      )
      return { ...result, replayed }
    },
  })

  const createBookingSeries = defineTool({
    name: 'create_booking_series',
    scopeModes: ['personal', 'team'],
    scopeMode: (args) =>
      typeof args === 'object' && args !== null && 'teamSlug' in args ? 'team' : 'personal',
    title: 'Create a booking series',
    description:
      'Books every date in a personal or team series together. Give exactly one of handle or teamSlug with slug, and send the same firstLocalStart, rule and durationMinutes used with preview_booking_series. Confirm every date and its time zone with the invitee before passing the preview unchanged as expectedPreview together with the invitee details. Use a fresh random idempotencyKey for each new request. After a lost response, send identical input and key to recover the current bookings with replayed: true and manageToken: null. Keep the first response’s series manageToken private. If dates are unavailable or the series changed, preview again and confirm the dates before sending a new request. Returns recurrence_not_supported for new bookings while recurring bookings are disabled on the instance.',
    input: CreateSeriesInput,
    output: BookingSeriesCreation,
    privateInput: () => true,
    privateValidationMessage: 'Invalid series booking request',
    privateDiagnostics: true,
    invalidInputError(issues = []) {
      if (!recurringBookingAdmissionEnabled({ recurringBookingsEnabled }))
        return { error: 'recurrence_not_supported' }
      if (issues.some(({ path }) => path[0] === 'idempotencyKey'))
        return { error: 'invalid_idempotency_key' }
      if (
        issues.some(({ path }) =>
          ['firstLocalStart', 'rule', 'expectedPreview'].some((field) => field === path[0]),
        )
      )
        return { error: 'invalid_recurrence' }
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    checkRateLimit(call) {
      call.rateLimit(bookLimit)
    },
    async run({ handle, teamSlug, ...input }, call) {
      const create =
        teamSlug === undefined ? createPublicBookingSeries : createPublicTeamBookingSeries
      return create(
        publicContext(call.caller),
        { ...input, handle: (teamSlug ?? handle) as string },
        { origin: origin(call.caller), recurringBookingsEnabled, notifyMember: notify },
      )
    },
  })

  const requestRescheduleTool = defineTool({
    name: 'request_reschedule',
    title: 'Ask the invitee to choose another time',
    description:
      'Requests a new time for a confirmed future booking you host. The original slot remains booked until the invitee reschedules through the normal manage link or cancels. Expiry keeps the original booking and notifies the host. Supply a random UUID idempotencyKey; repeat the same input to replay safely, or use a new key to replace the request. Optional plain-text note appears only in the email body. Imported and group-seat bookings are refused. Expires after 48 hours, at the start, or at the invitee reschedule deadline of the booking, whichever comes first; after that deadline the request is refused with booking_reschedule_deadline_passed (move the booking yourself instead).',
    input: RequestRescheduleBody.extend({ bookingId: z.uuid() }),
    output: Booking,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    async run(args, call) {
      call.rateLimit(manageLimit)
      return requestReschedule(context(call.caller), args.bookingId, {
        idempotencyKey: args.idempotencyKey,
        note: args.note,
      })
    },
  })

  const rescheduleBooking = defineTool({
    name: 'reschedule_booking',
    scopeModes: ['host', 'manageToken', 'seriesManageToken'],
    scopeMode: (args) => {
      if (hasSeriesManageToken(args)) return 'seriesManageToken'
      return typeof args === 'object' && args !== null && 'bookingId' in args
        ? 'host'
        : 'manageToken'
    },
    title: 'Reschedule a booking',
    description:
      "Moves a booking you host by bookingId, an invitee booking by manageToken, or one occurrence by the primary booker’s seriesManageToken (give exactly one selector). Series mode requires the immutable ordinal and latest expectedRevision from get_booking_series. A stale revision returns series_changed. Guest capabilities return booking_not_found. A series move returns manageToken:null and the same series capability follows the ordinal. Existing series can still be moved while recurring booking admission is off. Cancels the old booking and creates its successor at start with the same location choice, invitee phone, invitee, guests and answers; the new time may overlap the old one. Omitted durationMinutes preserves the original elapsed length; an explicit new length must belong to the event type’s current allowedDurationsMinutes. Host moves return manageToken:null and preserve the invitee's existing token on the successor. Moves by manageToken return a new manageToken; the previous response token stays on the cancelled booking. Email tokens always follow the meeting. Invitee moves have an instance-configured limit across the entire chain (default five); booking_reschedule_limit means contact the host, and cancellation remains available. Host moves are unlimited and do not consume this limit. Invitee moves also stop at the booking's reschedule deadline or its cancel deadline, whichever comes first (the event type's rescheduleCutoffMinutes and cancelCutoffMinutes when it was booked): booking_reschedule_deadline_passed means contact the host; host moves are not limited by it. When answering a host request, pass its pendingReschedule.id as rescheduleRequestId in either invitee mode to fence replacements and safely replay the same pick, including a series pick whose expectedRevision is now stale. A changed answer, or an expired, replaced or already resolved request, fails with reschedule_request_changed (REST 409). Do not retry that answer automatically. Without that request ID, retrying a series move with its original revision returns series_changed. Retrying the old bookingId or ordinary response token fails with booking_cancelled; an occurrence email token would move the meeting again. Never retry automatically. Imported records fail with imported_booking_read_only and remain managed in the original system. Fails with booking_in_past once the meeting has started, and booking_changed if the token's meeting keeps moving while the call waits.",
    input: RescheduleInput,
    output: BookingWithToken,
    privateInput: hasSeriesManageToken,
    privateValidationMessage: 'Invalid series reschedule request',
    privateDiagnostics: hasSeriesManageToken,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    async run(args, call) {
      call.rateLimit(manageLimit)
      if (args.bookingId !== undefined) {
        return rescheduleHostBooking(
          context(call.caller),
          args.bookingId,
          { start: Temporal.Instant.from(args.start), durationMinutes: args.durationMinutes },
          origin(call.caller),
        )
      }
      const selector =
        args.seriesManageToken !== undefined &&
        args.ordinal !== undefined &&
        args.expectedRevision !== undefined
          ? {
              seriesManageToken: args.seriesManageToken,
              ordinal: args.ordinal,
              expectedRevision: args.expectedRevision,
            }
          : args.manageToken
      return rescheduleManagedBooking(
        publicContext(call.caller),
        selector,
        {
          start: Temporal.Instant.from(args.start),
          durationMinutes: args.durationMinutes,
          rescheduleRequestId: args.rescheduleRequestId,
        },
        origin(call.caller),
      )
    },
  })

  const cancelBooking = defineTool({
    name: 'cancel_booking',
    scopeModes: ['host', 'manageToken'],
    scopeMode: (args) =>
      typeof args === 'object' && args !== null && 'bookingId' in args ? 'host' : 'manageToken',
    title: 'Cancel a booking',
    description:
      "Cancels a booking that has not started yet: either one you host, by bookingId, or one you made as the invitee, by its manageToken (give exactly one). Imported records fail with imported_booking_read_only and remain managed in the original system. Returns the cancelled booking. When answering a host request, pass pendingReschedule.id as rescheduleRequestId with manageToken for safe replay and replacement fencing. A changed answer, or an expired, replaced or already resolved request, fails with reschedule_request_changed (REST 409). Do not retry that answer automatically. Cancelling cannot be undone; a booking that is already cancelled fails with booking_cancelled, one that has started with booking_in_past, and an invitee cancel by manageToken at or after the booking's cancel deadline (the event type's cancelCutoffMinutes when it was booked) with booking_cancel_deadline_passed (hosts are not limited by it) (and booking_changed, try again, if with an email's token the meeting kept being rescheduled while the call waited).",
    input: CancelInput,
    output: Booking,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    async run(args, call) {
      if (args.bookingId !== undefined) {
        return cancelHostBooking(
          context(call.caller),
          args.bookingId,
          { reason: args.reason },
          origin(call.caller),
        )
      }
      call.rateLimit(manageLimit)
      return cancelManagedBooking(
        publicContext(call.caller),
        args.manageToken,
        { reason: args.reason, rescheduleRequestId: args.rescheduleRequestId },
        origin(call.caller),
      )
    },
  })

  const listBookings = defineTool({
    name: 'list_bookings',
    title: 'List my bookings',
    description:
      "Lists bookings you host (you: the API key's user, see whoami) in the organization the key acts in, ordered by start time and id, ascending by default, a page at a time. Use order=desc for newest first. Filter by start time (from inclusive, to exclusive, RFC 3339) and status (cancelled for the cancelled view). q searches partial invitee names, invitee emails and event type titles, ignoring case but not accents (Jose does not match José), within these bookings only. Guests and answers are not searched. Search is trimmed, limited to 100 characters, and treats % and _ literally; blank means no search. Cancelled results include predecessors replaced by rescheduling (rescheduledToId identifies them). When nextCursor is not null, call again with it as cursor and the same filters, q and order for the next page. Times are UTC; each attendee has their own timeZone. Imported records carry managementPolicy=local_only_read_only and remain managed in the original system; they cannot be changed or retried here.",
    input: ListBookingsInput,
    output: BookingPage,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run(args, call) {
      return listHostBookings(context(call.caller), {
        order: args.order,
        from: args.from === undefined ? undefined : Temporal.Instant.from(args.from),
        to: args.to === undefined ? undefined : Temporal.Instant.from(args.to),
        endAfter: args.endAfter === undefined ? undefined : Temporal.Instant.from(args.endAfter),
        endTo: args.endTo === undefined ? undefined : Temporal.Instant.from(args.endTo),
        status: args.status,
        q: args.q,
        limit: args.limit,
        cursor: args.cursor,
      })
    },
  })

  const getBooking = defineTool({
    name: 'get_booking',
    title: 'Read booking details',
    description:
      'Read a single booking you currently host in the acting organization. A routed booking includes its original form, version, matched and resolved rule IDs, and saved question and answer snapshots, even while routing forms are disabled. Requires a full, read or bookings API key, or an MCP OAuth grant with the same host access.',
    input: z.strictObject({ bookingId: z.uuid() }),
    output: HostBooking,
    privateDiagnostics: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run({ bookingId }, call) {
      return getHostBookingDetail(context(call.caller), bookingId)
    },
  })

  const listSeries = defineTool({
    name: 'list_booking_series',
    title: 'List booking series you host',
    description:
      'Lists booking series you host in the acting organization. Pass nextAfter as after to read the next page. Recurring booking admission is off in this release. Existing series remain readable, and an empty result has no visible series on that page.',
    input: z.strictObject({
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_PAGE_SIZE)
        .optional()
        .describe(`Defaults to ${DEFAULT_PAGE_SIZE}.`),
      after: ListBookingSeriesQuery.shape.after,
    }),
    output: BookingSeriesPage,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run(args, call) {
      return listBookingSeries(context(call.caller), args)
    },
  })

  const getSeries = defineTool({
    name: 'get_booking_series',
    scopeModes: ['host', 'seriesManageToken'],
    scopeMode: (args) =>
      typeof args === 'object' && args !== null && 'seriesId' in args
        ? 'host'
        : 'seriesManageToken',
    title: 'Read a booking series',
    description:
      'Give exactly one of seriesId for a series you host in the acting organization or seriesManageToken for a booker or guest series capability. Each occurrence shows its current booking and meeting-link state. Hosts and bookers receive ready join URLs for confirmed occurrences, including after they start. Guest locations omit automatic Teams URLs and collected invitee phone numbers. Guests see none for failed link states. Recurring booking admission is off in this release. Existing series remain readable. Missing or inaccessible series return series_not_found.',
    input: z
      .strictObject({
        seriesId: z.string().optional().describe('The seriesId from list_booking_series.'),
        seriesManageToken: z.string().optional().describe('The private series capability.'),
      })
      .refine((args) => (args.seriesId === undefined) !== (args.seriesManageToken === undefined)),
    output: BookingSeriesDetail,
    privateInput: () => true,
    privateValidationMessage: 'Give exactly one of seriesId or seriesManageToken',
    privateDiagnostics: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run(args, call) {
      if (args.seriesId !== undefined)
        return getHostBookingSeries(context(call.caller), args.seriesId)
      call.rateLimit(manageLimit)
      return getManagedBookingSeries(publicContext(call.caller), args.seriesManageToken)
    },
  })

  const cancelSeries = defineTool({
    name: 'cancel_booking_series',
    scopeModes: ['host', 'seriesManageToken'],
    scopeMode: (args) =>
      typeof args === 'object' && args !== null && 'seriesId' in args
        ? 'host'
        : 'seriesManageToken',
    title: 'Cancel a booking series',
    description:
      'Atomically cancels future confirmed occurrences. Give exactly one of seriesId for a series you host in the acting organization or seriesManageToken for the primary booker. Guest capabilities are read-only. Use scope all for the whole series or following with fromOrdinal for that ordinal and higher ordinals, even if a date moved. Pass the latest revision from get_booking_series as expectedRevision and a fresh random idempotencyKey. An exact replay returns the saved affected occurrences and current state without another cancellation or notification. A stale revision returns series_changed. A booker request fails in full with booking_cancel_deadline_passed if any selected future occurrence is past its cancel deadline. Recurring booking admission is off in this release. Existing series can still be cancelled.',
    input: CancelBookingSeriesBody.extend({
      seriesId: z.string().optional().describe('The seriesId from list_booking_series.'),
      seriesManageToken: z.string().optional().describe('The private primary-booker capability.'),
      idempotencyKey: SeriesCancellationKey,
    }).refine((args) => (args.seriesId === undefined) !== (args.seriesManageToken === undefined)),
    output: BookingSeriesCancellation,
    privateInput: () => true,
    privateValidationMessage: 'Invalid series cancellation request',
    privateDiagnostics: true,
    invalidInputError(issues = []) {
      if (issues.some(({ path }) => path[0] === 'idempotencyKey'))
        return { error: 'invalid_idempotency_key' }
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    checkRateLimit(call) {
      call.rateLimit(manageLimit)
    },
    async run({ seriesId, seriesManageToken, ...input }, call) {
      const source = origin(call.caller)
      if (seriesId !== undefined)
        return cancelHostBookingSeries(context(call.caller), seriesId, input, source)
      return cancelManagedBookingSeries(
        publicContext(call.caller),
        seriesManageToken ?? '',
        input,
        source,
      )
    },
  })

  const getGroupAttendees = defineTool({
    name: 'get_group_occurrence_attendees',
    title: 'Read group occurrence attendees',
    description:
      'Read private seat holders, answers, booking status and no-show markers for an occurrence ID from a booking groupSlotId. Host-only for API keys and OAuth; non-host team administrators use the browser dashboard. Defaults to active seats; request cancelled or all explicitly. Pages contain at most 100 seats. Invitee manage tokens do not authorize this operation.',
    input: z.strictObject({ occurrenceId: z.uuid(), ...GroupAttendeesQuery.shape }),
    output: GroupOccurrenceAttendees,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run(args, call) {
      return getGroupOccurrenceAttendees(context(call.caller), args.occurrenceId, args)
    },
  })
  const cancelGroup = defineTool({
    name: 'cancel_group_occurrence',
    title: 'Cancel a whole group occurrence',
    description:
      'Cancel every confirmed seat and close the occurrence to new bookings. Host-only for API keys and OAuth. Use cancel_booking with bookingId to cancel only one seat. Repeating cancellation changes no further seats.',
    input: z.strictObject({ occurrenceId: z.uuid(), reason: CancelBody.shape.reason }),
    output: CancelGroupOccurrenceResult,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    async run({ occurrenceId, ...input }, call) {
      call.rateLimit(manageLimit)
      return cancelGroupOccurrence(context(call.caller), occurrenceId, input, origin(call.caller))
    },
  })

  const getAttendees = defineTool({
    name: 'get_booking_attendees',
    title: 'Read booking attendees',
    description:
      'Read attendee identifiers and no-show markers for a known booking ID. Only booked hosts may read via API keys or OAuth. Non-host team administrators must use the browser dashboard; other bookings return booking_not_found.',
    input: z.strictObject({ bookingId: z.uuid() }),
    output: BookingAttendees,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run(args, call) {
      return { data: await listBookingAttendeeNoShows(context(call.caller), args.bookingId) }
    },
  })
  const setNoShow = defineTool({
    name: 'set_attendee_no_show',
    title: 'Mark or unmark an attendee no-show',
    description:
      'Set noShow true to mark or false to unmark one attendee after the scheduled start. Only booked hosts may act via API keys or OAuth. Non-host team administrators must use the browser dashboard; other bookings return booking_not_found. Imported and cancelled bookings refuse changes. Replays preserve the original marker. Invitee pages, email and scheduled follow-ups are unchanged. Get attendeeId from authenticated booking reads.',
    input: z.strictObject({ bookingId: z.uuid(), attendeeId: z.uuid(), noShow: z.boolean() }),
    output: AttendeeNoShow,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run(args, call) {
      return setAttendeeNoShow(context(call.caller), args.bookingId, args.attendeeId, args.noShow)
    },
  })
  const exportBookings = defineTool({
    name: 'export_bookings',
    title: 'Export bookings as CSV',
    description:
      'Returns a small authenticated download pointer, never CSV rows. Personal owners export their own bookings. Team exports are browser-session only and unavailable to MCP/CLI credentials. Requires read/full API key scope. Download with the same instance and an authorized API key (OAuth MCP grants cannot authenticate REST). Maximum 366 days, from inclusive and to exclusive. Files contain personal data. Set includeRoutingAnswers=true to include saved routing provenance and answers in a personal export when routing forms are enabled; otherwise the opt-in returns routing_forms_disabled. Use the CLI export command to stream to a private file or stdout.',
    input: z.strictObject({
      from: Instant,
      to: Instant,
      timeZone: z.string().optional(),
      bom: z.boolean().optional(),
      includeRoutingAnswers: z.boolean().optional(),
      status: z.enum(['confirmed', 'cancelled']).optional(),
      eventTypeId: z.uuid().optional(),
      hostUserId: z.uuid().optional(),
      endAfter: Instant.optional(),
      endTo: Instant.optional(),
      order: z.enum(['asc', 'desc']).optional(),
    }),
    output: z.object({
      downloadPath: z.string(),
      authentication: z.literal('api_key_or_session'),
      containsPersonalData: z.literal(true),
    }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run(args, call) {
      await prepareBookingExport(context(call.caller), args)
      const query = new URLSearchParams()
      for (const [key, value] of Object.entries(args)) {
        if (key === 'includeRoutingAnswers' && value === false) continue
        if (value !== undefined) query.set(key, String(value))
      }
      query.set('expectedOrganizationId', call.caller.organization.id)
      return {
        downloadPath: `/api/v1/bookings/export.csv?${query}`,
        authentication: 'api_key_or_session' as const,
        containsPersonalData: true as const,
      }
    },
  })

  const retryInput = z.strictObject({ bookingId: z.uuid() })
  const retryOutput = z.object({ accepted: z.literal(true) })
  const retryAnnotations = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  }
  const retryConference = defineTool({
    name: 'retry_conference',
    title: 'Reconcile the original meeting',
    description:
      'For the current verified pinned organizer only. Safely reconciles a failed original Google Meet or Zoom meeting, or its cancellation. Never changes the pinned account/organizer/calendar or creates a replacement after an unknown outcome; a Zoom create with no validated ID remains ambiguous. Give the current booking ID, not a management token.',
    input: retryInput,
    output: retryOutput,
    annotations: retryAnnotations,
    async run(args, call) {
      await retryBookingConference(context(call.caller), args.bookingId)
      return { accepted: true as const }
    },
  })
  const retryCalendarCopy = defineTool({
    name: 'retry_calendar_copy',
    title: 'Reconcile my original calendar copy',
    description:
      'For the current verified original host only. Reconciles this caller’s failed pinned ordinary Google copy, without replacing the shared meeting or changing calendars. A copy that was not configured at creation cannot be added by retry. Inspect list_bookings.calendarCopy first.',
    input: retryInput,
    output: retryOutput,
    annotations: retryAnnotations,
    async run(args, call) {
      await retryConferenceMirror(context(call.caller), args.bookingId)
      return { accepted: true as const }
    },
  })
  const getActivity = defineTool({
    name: 'get_booking_activity',
    title: 'Read daily booking activity',
    description:
      'Same report as GET /api/v1/analytics/bookings: daily created, rescheduled, cancelled and noShows counts for the acting organization, inclusive startDate/endDate (YYYY-MM-DD, at most 90 local dates) in an IANA timeZone. Creations, reschedules and cancellations count by operation date; noShows counts attendees currently marked as no-shows on still-confirmed bookings by the local date of the scheduled start. Personal owner or team owner/admin only (insufficient_role otherwise). Requires read/full API key scope. No names, emails or booking IDs.',
    input: z.strictObject({
      startDate: z.iso.date(),
      endDate: z.iso.date(),
      timeZone: z.string().min(1).max(64),
    }),
    output: BookingActivity,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run(args, call) {
      return getBookingActivity(context(call.caller), args)
    },
  })

  return [
    findAvailableSlots,
    previewBookingSeries,
    createBooking,
    createBookingSeries,
    rescheduleBooking,
    requestRescheduleTool,
    cancelBooking,
    listBookings,
    getBooking,
    listSeries,
    getSeries,
    cancelSeries,
    exportBookings,
    retryConference,
    retryCalendarCopy,
    setNoShow,
    getAttendees,
    getGroupAttendees,
    cancelGroup,
    getActivity,
  ]
}
