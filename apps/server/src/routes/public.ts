import { createHmac } from 'node:crypto'
import { createRoute, z } from '@hono/zod-openapi'
import { PAYMENT_CURRENCIES } from '@hourmere/core/payment'
import type { Db } from '@hourmere/db'
import {
  assertRecurringBookingAdmission,
  type BookingNotifier,
  type BookingOrigin,
  cancelPublicCheckout,
  createPublicBooking,
  createPublicBookingSeries,
  createPublicTeamBooking,
  createPublicTeamBookingSeries,
  createRoutedBooking,
  getPublicBrandLogo,
  getPublicCheckoutStatus,
  getPublicEventType,
  getPublicHost,
  getPublicTeam,
  getPublicTeamEventType,
  joinWaitlist,
  listPublicSlots,
  listPublicTeamSlots,
  MAX_GUESTS,
  MAX_RECURRING_OCCURRENCES,
  MAX_SLOT_RANGE_DAYS,
  MIN_RECURRING_OCCURRENCES,
  type PaymentProvider,
  type PublicContext,
  previewPublicBookingSeries,
  previewPublicTeamBookingSeries,
  type RecurringBookingAdmissionDeps,
  type RoutingContinuationContext,
  recurrenceSchema,
  recurringBookingAdmissionEnabled,
  resendWaitlistVerification,
  startPublicCheckout,
  WaitlistRateLimitError,
} from '@hourmere/scheduling'
import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { routeBodyLimit } from '../body-limit.ts'
import { frameHeader } from '../custom-domain-routing.ts'
import { localeDescription } from '../i18n/locale-description.ts'
import { ErrorBody, json, Question, type RouteModule } from '../openapi.ts'
import {
  createRateLimiter,
  PUBLIC_RATE_LIMITS,
  type RateLimit,
  rateLimit,
  rateLimitKey,
} from '../rate-limit.ts'
import {
  credentialBoundBookingOrigin,
  featureGate,
  publicBookingAuditOrigin,
} from '../rest-scopes.ts'
import {
  Booking,
  BookingWithToken,
  Instant,
  LocationKind,
  RECURRING_BOOKING_ADMISSION_DESCRIPTION,
  Responses,
  SelectedDurationMinutes,
  Slot,
} from './bookings.ts'
import { PublicBranding } from './public-branding.ts'
import { publicRoutingFormRoutes } from './public-routing-forms.ts'

function bookingContext(c: Context, ctx: PublicContext): PublicContext {
  return c.var.bookingBinding ? { ...ctx, bookingBinding: c.var.bookingBinding } : ctx
}

/** Read the event, availability or selected logo in the same snapshot as the grant. */
function bookingRead<T>(c: Context, ctx: PublicContext, read: (ctx: PublicContext) => Promise<T>) {
  const binding = c.var.bookingBinding
  if (!binding) return read(ctx)
  return ctx.db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (db) => {
      await binding.validate(db, false)
      const hide = ctx.hideBookingAttribution
      return read({
        ...ctx,
        db,
        bookingBinding: binding,
        hideBookingAttribution: hide && ((id) => hide(id, db)),
      })
    })
}

/** Only creation can offer a continuation; manage, cancel and reschedule never do. */
export const PublicBookingResult = BookingWithToken.extend({
  successRedirect: z
    .object({
      url: z.url({ protocol: /^https$/ }).openapi({
        description:
          'Saved booking-time continuation URL, with only explicitly selected parameters. Never taken from request parameters. The same idempotent creation replay returns the same URL.',
      }),
      allowEmbedParent: z.boolean().openapi({
        description:
          'Explicit event-type opt-in for a user-activated continuation in the embedding parent. Otherwise embedded pages open a new tab with noopener noreferrer.',
      }),
    })
    .optional()
    .openapi({
      description:
        'Present only after successful creation of a booking with saved redirect settings. Show the normal confirmation and an explicit Continue link; do not automatically navigate.',
    }),
}).openapi('PublicBookingResult')

const RecurrencePattern = recurrenceSchema.shape.allowedPatterns.element
const OccurrenceCount = {
  minimum: MIN_RECURRING_OCCURRENCES,
  maximum: MAX_RECURRING_OCCURRENCES,
}
const MonthlyOrdinal = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal('last'),
])

// The service checks the rule values and their combinations, so semantic failures use
// invalid_recurrence on both REST and MCP.
export const BookingSeriesPreviewInput = z.strictObject({
  firstLocalStart: z.string().openapi({
    description:
      'First local start with a required numeric UTC offset valid in the event time zone.',
    example: '2027-02-02T09:00:00-05:00',
  }),
  rule: z.strictObject({
    pattern: z.string().openapi({ enum: RecurrencePattern.options }),
    count: z.number().openapi({
      type: 'integer',
      ...OccurrenceCount,
      description: `Whole number from ${MIN_RECURRING_OCCURRENCES} to ${MAX_RECURRING_OCCURRENCES}, including the first date. The event may set a lower maximum.`,
    }),
    ordinal: z
      .union([
        z.number().openapi({ type: 'integer', enum: [1, 2, 3, 4] }),
        z.string().openapi({ enum: ['last'] }),
      ])
      .optional()
      .openapi({
        description: '1, 2, 3, 4 or "last" for monthly_weekday. Omit for other patterns.',
      }),
    weekday: z.number().optional().openapi({
      type: 'integer',
      minimum: 1,
      maximum: 7,
      description:
        'ISO weekday, 1 for Monday through 7 for Sunday. Required for monthly_weekday only.',
    }),
  }),
  durationMinutes: SelectedDurationMinutes.optional().openapi({
    description: 'An offered meeting length in minutes. Omit to use the event’s default.',
  }),
})

const SeriesOrdinal = z.int().min(1).max(MAX_RECURRING_OCCURRENCES)
const SeriesPreviewDate = z.object({
  ordinal: SeriesOrdinal,
  localStart: z.string().openapi({ description: 'Wall-clock start in the event time zone.' }),
  start: Instant.nullable(),
  end: Instant.nullable(),
  offset: z.string().nullable().openapi({ description: 'Numeric UTC offset at the start.' }),
})

export const BookingSeriesPreview = z
  .object({
    canBook: z.boolean(),
    timeZone: z.string().openapi({ description: 'The event’s governing IANA time zone.' }),
    eventRevision: z.string().openapi({ description: 'Opaque revision of the event settings.' }),
    checkedAt: Instant,
    rule: z.discriminatedUnion('pattern', [
      z.object({
        pattern: z.enum(['weekly', 'fortnightly']),
        count: z.int().min(OccurrenceCount.minimum).max(OccurrenceCount.maximum),
      }),
      z.object({
        pattern: z.literal('monthly_weekday'),
        count: z.int().min(OccurrenceCount.minimum).max(OccurrenceCount.maximum),
        ordinal: MonthlyOrdinal,
        weekday: z.int().min(1).max(7),
      }),
    ]),
    durationMinutes: SelectedDurationMinutes.openapi({
      description: 'The selected meeting length in minutes applied to every occurrence.',
    }),
    occurrences: z
      .array(
        SeriesPreviewDate.extend({
          available: z.boolean(),
          reason: z.string().optional().openapi({
            description:
              'Safe availability reason, such as unavailable, nonexistent_local_time or outside_booking_window.',
          }),
        }),
      )
      .min(MIN_RECURRING_OCCURRENCES)
      .max(MAX_RECURRING_OCCURRENCES),
    seriesReason: z.string().optional().openapi({
      description: 'A series-wide availability reason, such as no_common_host.',
    }),
  })
  .openapi('BookingSeriesPreview')

export const PublicEventType = z
  .object({
    hideAttribution: z.boolean().openapi({
      description: 'Hide only the Powered by Hourmere mark on this booking page when true',
    }),
    branding: PublicBranding.optional(),
    handle: z.string(),
    slug: z.string(),
    title: z.string(),
    description: z.string().nullable(),
    durationMinutes: z.number().int(),
    recurrence: recurrenceSchema.optional().openapi({
      description:
        'Permitted series patterns, maximum occurrence count and governing time zone. Omitted when recurring bookings are off or the event does not offer them.',
    }),
    payment: z
      .object({
        currency: z.enum(PAYMENT_CURRENCIES),
        prices: z.array(
          z.object({
            durationMinutes: SelectedDurationMinutes,
            amountMinor: z.number().int().positive().max(99_999_999),
          }),
        ),
      })
      .optional()
      .openapi({
        description:
          'Price in minor units for each offered meeting length, when payment is required.',
      }),
    paymentAvailable: z.boolean().optional().openapi({
      description:
        'Whether a paid event can currently start Checkout. Only present for priced events.',
    }),
    allowedDurationsMinutes: z.array(SelectedDurationMinutes).min(1).max(12).optional().openapi({
      description:
        'Allowed meeting lengths kept in ascending order. Present when invitees have a choice; omitted means only durationMinutes is offered.',
    }),
    location: z.object({ kind: LocationKind }).nullable().openapi({
      description: 'Only the kind; details such as a phone number come with the booking',
    }),
    locations: z
      .array(
        z.object({
          id: z.string(),
          kind: LocationKind,
          label: z.string().optional(),
          isDefault: z.literal(true).optional(),
          askInvitee: z.literal(true).optional(),
        }),
      )
      .nullable()
      .openapi({
        description:
          'Ordered location choices; private host details are disclosed only after booking.',
      }),
    smsRemindersEnabled: z.boolean(),
    allowGuests: z.boolean().openapi({ description: 'Whether invitees may add guest recipients' }),
    allowEmbedParentRedirect: z.boolean().optional().openapi({
      description:
        'Whether saved event-type settings permit user-activated continuation in the embedding parent. Omitted means false. No redirect URL or parameters are exposed.',
    }),
    waitlist: z
      .object({ enabled: z.literal(true) })
      .optional()
      .openapi({
        description:
          'Present only when a supported event offers a waitlist. Join only after a successful empty availability query.',
      }),
    questions: z
      .array(Question)
      .openapi({ description: 'Booking-form fields beyond name and email' }),
    host: z.object({
      name: z.string(),
      image: z.string().optional().openapi({
        description:
          'An existing first-party raster image path; external profile pictures are omitted',
      }),
      timeZone: z
        .string()
        .optional()
        .openapi({ description: "The host's IANA time zone; omitted for round-robin pools" }),
    }),
    team: z
      .object({ name: z.string(), slug: z.string() })
      .optional()
      .openapi({ description: 'Present for a team booking link' }),
  })
  .extend({
    schedulingType: z.literal('round_robin').optional(),
    hosts: z
      .array(z.object({ name: z.string(), timeZone: z.string() }))
      .max(8)
      .optional(),
  })
  .openapi('PublicEventType')

export const PublicHost = z
  .object({
    hideAttribution: z.boolean().openapi({
      description: 'Hide only the Powered by Hourmere mark on this booking page when true',
    }),
    branding: PublicBranding.optional(),
    handle: z.string(),
    host: z.object({
      name: z.string(),
      image: z.string().optional().openapi({
        description:
          'An existing first-party raster image path; external profile pictures are omitted',
      }),
      timeZone: z.string().openapi({ description: "The host's IANA time zone" }),
    }),
    eventTypes: z
      .array(
        z.object({
          branding: PublicBranding.optional(),
          organizationName: z.string().optional().openapi({
            description: 'Owning team space name; omitted for personal event types',
          }),
          slug: z.string().openapi({ description: 'The booking page is /{handle}/{slug}' }),
          title: z.string(),
          description: z.string().nullable(),
          durationMinutes: z.number().int(),
          location: z.object({ kind: LocationKind }).nullable(),
        }),
      )
      .openapi({ description: 'Bookable event types, in the order the host arranged them' }),
  })
  .openapi('PublicHost')

export const PublicTeam = z
  .object({
    hideAttribution: z.boolean().openapi({
      description: 'Hide only the Powered by Hourmere mark on this booking page when true',
    }),
    team: z.object({ name: z.string(), slug: z.string() }),
    eventTypes: z.array(
      z.object({
        slug: z.string().openapi({ description: 'The booking page is /team/{handle}/{slug}' }),
        title: z.string(),
        description: z.string().nullable(),
        durationMinutes: z.number().int(),
        location: z.object({ kind: LocationKind }).nullable(),
      }),
    ),
  })
  .openapi('PublicTeam')

export { Slot }

const name = z.string().min(1).max(200)
const email = z.email().max(254)

export const CreateBooking = z
  .strictObject({
    start: Instant.openapi({ description: 'The start of an offered slot' }),
    durationMinutes: SelectedDurationMinutes.optional(),
    locationOptionId: z.string().optional().openapi({
      description:
        'An id from the public event locations. Omission selects the default or first option.',
    }),
    smsConsent: z.boolean().optional().openapi({
      description: 'Explicit invitee consent to SMS booking reminders. Requires inviteePhone.',
    }),
    inviteePhone: z.string().optional().openapi({
      description:
        'Required for an askInvitee phone option: + and 7–15 total digits including the country code, first digit nonzero. Spaces, parentheses, dots and hyphens are removed before E.164 validation.',
    }),
    invitee: z.strictObject({
      name,
      email,
      timeZone: z.string().min(1).max(64).openapi({ description: 'IANA time zone' }),
      locale: z.string().max(35).optional().openapi({ description: localeDescription }),
    }),
    guests: z.array(z.strictObject({ name, email })).max(MAX_GUESTS).optional().openapi({
      description:
        'Up to ten additional email recipients, only when the event type has allowGuests enabled; otherwise guests_not_allowed',
    }),
    responses: Responses.optional(),
    waitlistToken: z.string().max(256).optional().openapi({
      description:
        'Optional waitlist attribution capability; grants no booking priority or permission',
    }),
    source: z.literal('embed').optional().openapi({
      description:
        'Optional untrusted attribution hint for an embedded public booking; never grants privileges',
    }),
  })
  .openapi('CreateBooking')

const ExpectedSeriesPreview = z
  .object({
    ...BookingSeriesPreview.pick({
      eventRevision: true,
      timeZone: true,
      rule: true,
      durationMinutes: true,
    }).shape,
    occurrences: z
      .array(SeriesPreviewDate)
      .min(MIN_RECURRING_OCCURRENCES)
      .max(MAX_RECURRING_OCCURRENCES),
  })
  .openapi('ExpectedSeriesPreview', {
    description:
      'Pass the preview returned by series-preview. Only the stable fields shown here are compared. Availability, check time and display fields are ignored.',
  })

export const CreateBookingSeries = z
  .strictObject({
    ...CreateBooking.omit({ start: true, source: true, waitlistToken: true }).shape,
    ...BookingSeriesPreviewInput.shape,
    waitlistToken: z.string().max(256).optional().openapi({
      description: 'Omit for series bookings. Waitlist capabilities are unsupported for series.',
    }),
    expectedPreview: ExpectedSeriesPreview,
  })
  .openapi('CreateBookingSeries')

export const SeriesIdempotencyKey = z.string().openapi({
  description:
    'A fresh random key for each new series, e.g. a UUIDv4. Use the same key and request after a lost response.',
  minLength: 1,
  maxLength: 255,
  pattern: '^[\\x21-\\x7e]{1,255}$',
})

export const BookingSeriesCreation = z
  .object({
    seriesId: z.uuid(),
    manageToken: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .nullable()
      .openapi({
        description: 'Private booker series capability, returned only on first creation.',
      }),
    replayed: z.boolean(),
    occurrences: z
      .array(
        z.object({
          id: z.uuid(),
          ordinal: SeriesOrdinal,
          bookingId: z.uuid(),
          start: Instant,
          end: Instant,
          status: z.string().openapi({ description: 'Known values: confirmed, cancelled.' }),
        }),
      )
      .min(MIN_RECURRING_OCCURRENCES)
      .max(MAX_RECURRING_OCCURRENCES),
  })
  .openapi('BookingSeriesCreation')

const StartPublicCheckoutBody = z
  .strictObject({
    ...CreateBooking.omit({ guests: true, waitlistToken: true, source: true }).shape,
    expectedAmountMinor: z.number().int().positive().max(99_999_999).openapi({
      description:
        'Displayed price in minor units. A stale quote is rejected; the saved price controls the charge.',
    }),
    expectedCurrency: z.enum(PAYMENT_CURRENCIES),
  })
  .openapi('StartPublicCheckout')

const PublicCheckoutStarted = z
  .object({
    statusToken: z.string().openapi({
      description: 'Private capability for local status and cancellation. Keep out of URLs.',
    }),
    expiresAt: Instant,
    checkoutUrl: z
      .url({ protocol: /^https$/ })
      .optional()
      .openapi({
        description:
          'Hosted Stripe Checkout. Omitted when the hold cannot start or resume an open Session.',
      }),
  })
  .openapi('PublicCheckoutStarted')

const PublicCheckoutStatus = z
  .object({
    status: z.string().openapi({
      description: 'Known values: pending_payment, expired, cancelled, paid.',
    }),
    refundStatus: z.string().optional().openapi({
      description:
        'Known values: requested, pending, succeeded, failed. Omitted before a refund exists.',
    }),
    latePayment: z.literal(true).optional(),
    manageToken: BookingWithToken.shape.manageToken.unwrap().optional().openapi({
      description: 'Only issued for a payment that confirmed a booking.',
    }),
    successRedirect: PublicBookingResult.shape.successRedirect,
  })
  .openapi('PublicCheckoutStatus')

const privateCheckout = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'no-referrer')
  await next()
})

export const RouteBookingToken = z.string().openapi({
  description:
    'Private capability from route submission. Use it instead of a direct booking address or one-time token.',
})

export const RoutedBookingInput = z
  .strictObject({
    ...CreateBooking.omit({ source: true, waitlistToken: true }).shape,
    routeToken: RouteBookingToken,
  })
  .openapi('RoutedBookingInput')

export const RoutedBookingResult = z
  .object({
    booking: Booking.pick({
      id: true,
      series: true,
      eventTypeId: true,
      status: true,
      start: true,
      end: true,
      title: true,
      location: true,
      conference: true,
      responses: true,
      attendees: true,
      rescheduledFromId: true,
      cancelledAt: true,
      cancelReason: true,
      source: true,
      createdAt: true,
      assignedHost: true,
    }),
    manageToken: BookingWithToken.shape.manageToken,
  })
  .openapi('RoutedBookingResult')

export async function bookRoutingContinuation(
  ctx: RoutingContinuationContext,
  input: z.infer<typeof RoutedBookingInput>,
  origin: BookingOrigin,
  idempotencyKey?: string,
) {
  const result = await createRoutedBooking(
    ctx,
    { ...input, start: Temporal.Instant.from(input.start), idempotencyKey },
    origin,
  )
  return { ...RoutedBookingResult.parse(result), replayed: result.replayed }
}

export const WaitlistJoinBody = z
  .strictObject({
    email,
    name: z.string().max(200).optional(),
    preferredWindow: z.strictObject({
      start: Instant,
      end: Instant,
      timeZone: z.string().min(1).max(64),
    }),
    locale: z.string().max(35).optional().openapi({ description: localeDescription }),
    consent: z.literal(true),
  })
  .openapi('JoinWaitlist', {
    description:
      'Request verification for an empty future window of at most 62 days. Nothing is reserved; the first successful ordinary booking wins. The personal event owner or authorized team owners/admins can see the submitted email, optional name and requested period. Contact details are erased on removal; separate pseudonymous abuse and exact-slot deduplication records have bounded retention.',
  })
export const WaitlistResendBody = z.strictObject({ email }).openapi('ResendWaitlistVerification')
const WaitlistAccepted = z.object({ accepted: z.literal(true) }).openapi('WaitlistAccepted')

export const HostParams = z.object({ handle: z.string().openapi({ example: 'ada' }) })

export const PublicTeamParams = z.object({
  handle: z.string().openapi({
    description: 'Exact-case organization slug (1–64 ASCII letters/digits/inner hyphens)',
    example: 'cobaltmere',
  }),
})

export const PageParams = z.object({
  handle: z.string().openapi({ example: 'ada' }),
  slug: z.string().openapi({ example: 'intro-call' }),
})

/**
 * The largest legal booking request, with every string at its maximum length and every
 * character escaped as \uXXXX (6 bytes), is about 1.23 MB: 20 multi_select answers, each
 * choosing all 50 options of 200 characters (20 × 50 × (200 × 6 + 3) ≈ 1.20 MB), plus a
 * 200-character name for the invitee and each of 10 guests (≈ 15 KB) and fixed-size fields.
 * (Long text answers come to at most 20 × 5000 × 6 = 600 KB.) Rounded up.
 */
export const BOOKING_BODY_LIMIT = 2 * 1024 * 1024
const SERIES_PREVIEW_BODY_LIMIT = 4096

const error = (description: string) => ({ description, content: json(ErrorBody) })
const rateLimited = error('Too many requests from this address (`rate_limited`); see Retry-After')
const eventTypeNotFound = error('No such public event type (`event_type_not_found`)')

export interface PublicRoutesDeps extends RecurringBookingAdmissionDeps {
  db: Db
  hideBookingAttribution?: PublicContext['hideBookingAttribution']
  teamPublicHomeOrganizationIds?: readonly string[] | undefined
  smtpConfigured?: boolean | undefined
  waitlistSecret?: string | undefined
  publicUrl?: string | undefined
  successRedirectPolicy?: PublicContext['successRedirectPolicy']
  calendarReplyOrganizer?: PublicContext['calendarReplyOrganizer']
  automaticMeet?: boolean | undefined
  smsRemindersAvailable?: boolean | undefined
  automaticZoom?: boolean | undefined
  microsoftCalendarEnabled?: boolean | undefined
  now?: () => Temporal.Instant
  paidBookingsEnabled?: boolean | undefined
  paymentProvider?: PaymentProvider | undefined
  paymentStatusSecret?: string | undefined
  routingFormsEnabled?: boolean
  /** BETTER_AUTH_SECRET. Fixtures may omit it while routing forms are off. */
  routingSecret?: string | undefined
  /** BETTER_AUTH_SECRET, used to digest anonymous rate-limit address keys. */
  seriesAdmissionSecret?: string | undefined
  receiptNow?: RoutingContinuationContext['receiptNow']
  /** Queues the booking emails in the booking's transaction; none are sent without it. */
  notify?: BookingNotifier | undefined
  /** Overrides an endpoint group's default rate limit in tests. */
  rateLimits?: Partial<Record<keyof typeof PUBLIC_RATE_LIMITS, RateLimit>>
}

/**
 * Unauthenticated routes of public booking pages. Each group is rate limited per client IP,
 * in memory (see rate-limit.ts). The invitee's manage endpoints are in bookings.ts.
 */
export function publicRoutes({
  db,
  hideBookingAttribution,
  teamPublicHomeOrganizationIds,
  now = () => Temporal.Now.instant(),
  notify,
  automaticMeet,
  smsRemindersAvailable,
  automaticZoom,
  microsoftCalendarEnabled,
  successRedirectPolicy,
  calendarReplyOrganizer,
  waitlistSecret,
  smtpConfigured,
  publicUrl = 'http://localhost:3000',
  routingFormsEnabled = false,
  routingSecret,
  receiptNow,
  recurringBookingsEnabled,
  seriesAdmissionSecret,
  paidBookingsEnabled,
  paymentProvider,
  paymentStatusSecret,
  rateLimits = {},
}: PublicRoutesDeps): RouteModule {
  const publicDeps: PublicContext = {
    db,
    hideBookingAttribution,
    teamPublicHomeOrganizationIds,
    now,
    notify,
    automaticMeet,
    smsRemindersAvailable,
    automaticZoom,
    microsoftCalendarEnabled,
    successRedirectPolicy,
    calendarReplyOrganizer,
    waitlistSecret,
    smtpConfigured,
    recurringBookingsEnabled,
    paidCheckoutAvailable: Boolean(paidBookingsEnabled && paymentProvider && paymentStatusSecret),
  }
  const limit = (group: keyof typeof PUBLIC_RATE_LIMITS) =>
    rateLimit(createRateLimiter(rateLimits[group] ?? PUBLIC_RATE_LIMITS[group]))
  const pageLimit = limit('page')
  const slotsLimit = limit('slots')
  const bookLimit = limit('book')
  const routedSecurity: Record<string, string[]>[] = [{}, { apiKey: [] }]
  return (shared) => {
    const { app } = shared
    const ctx: PublicContext = shared.scimResourcesEnabled
      ? { ...publicDeps, scimResourcesEnabled: true }
      : publicDeps
    const paymentCtx = { ...ctx, paidBookingsEnabled, paymentProvider, paymentStatusSecret }
    const seriesPreviewGate = featureGate(() => assertRecurringBookingAdmission(ctx))
    for (const action of ['status', 'cancel'] as const) {
      app.openapi(
        createRoute({
          method: 'post',
          path: `/api/v1/public/checkout/${action}`,
          operationId: action === 'status' ? 'getPublicCheckoutStatus' : 'cancelPublicCheckout',
          tags: ['Public'],
          security: routedSecurity,
          summary:
            action === 'status'
              ? 'Check a private paid booking attempt'
              : 'Release an unpaid reservation',
          description:
            'Use the private status capability from checkout creation. Checking a Stripe return changes no booking.',
          middleware: [
            privateCheckout,
            action === 'status' ? pageLimit : bookLimit,
            routeBodyLimit(1024),
          ],
          request: {
            body: { content: json(z.strictObject({ token: z.string().max(128) })), required: true },
          },
          responses: {
            200: { description: 'Current local outcome', content: json(PublicCheckoutStatus) },
            400: error('Invalid request'),
            404: error('payment_checkout_not_found'),
            429: rateLimited,
          },
        }),
        async (c) => {
          const { token } = c.req.valid('json')
          const method = action === 'status' ? getPublicCheckoutStatus : cancelPublicCheckout
          return c.json(await method(paymentCtx, token), 200)
        },
      )
    }
    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/public/{handle}/{slug}/checkout',
        operationId: 'startPublicCheckout',
        tags: ['Public'],
        security: routedSecurity,
        summary: 'Reserve a paid time and start Stripe Checkout',
        description:
          'Paid personal events only. Matching replays keep the original hold and Session. Stripe-hosted Checkout collects payment.',
        middleware: [privateCheckout, bookLimit, routeBodyLimit(BOOKING_BODY_LIMIT)],
        request: {
          params: PageParams,
          headers: z.object({
            'idempotency-key': z
              .uuid()
              .openapi({ description: 'Random UUID kept for identical retries.' }),
          }),
          body: { content: json(StartPublicCheckoutBody), required: true },
        },
        responses: {
          200: {
            description: 'Private paid checkout attempt',
            content: json(PublicCheckoutStarted),
          },
          400: error('Invalid booking request or unsupported payment flow'),
          404: eventTypeNotFound,
          409: error(
            'Paid checkout is unavailable, the quote changed, or the slot cannot be reserved',
          ),
          413: error('payload_too_large (maximum 2,097,152 bytes)'),
          429: rateLimited,
        },
      }),
      async (c) => {
        const { expectedAmountMinor, expectedCurrency, ...body } = c.req.valid('json')
        const result = await startPublicCheckout(
          paymentCtx,
          {
            ...c.req.valid('param'),
            ...body,
            start: Temporal.Instant.from(body.start),
            idempotencyKey: c.req.valid('header')['idempotency-key'],
          },
          { amountMinor: expectedAmountMinor, currency: expectedCurrency },
        )
        return c.json(result, 200)
      },
    )
    publicRoutingFormRoutes({
      db,
      pageLimit,
      submissionRateLimit: rateLimits.routingSubmission,
      routingFormsEnabled,
      routingSecret,
      publicUrl,
    })(shared)
    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/routing-continuations/bookings',
        operationId: 'createRoutedBooking',
        tags: ['Public'],
        summary: 'Book a slot through a routing continuation',
        description:
          'Books the event selected by the private route capability. Anonymous access is allowed. A supplied bearer must be a valid bookings or full API key. New routed bookings require routing forms to be enabled, which is the default. An exact committed replay with the same capability, Idempotency-Key and booking authority still succeeds after expiry or disablement.',
        security: routedSecurity,
        middleware: [bookLimit, routeBodyLimit(BOOKING_BODY_LIMIT)],
        request: {
          headers: z.object({
            'idempotency-key': z.string().optional().openapi({
              description: 'A random key (1–255 printable ASCII characters), e.g. a UUIDv4',
            }),
          }),
          body: { content: json(RoutedBookingInput), required: true },
        },
        responses: {
          201: { description: 'Booked', content: json(RoutedBookingResult) },
          200: { description: 'Exact booking replay', content: json(RoutedBookingResult) },
          400: error('Invalid booking request or Idempotency-Key'),
          404: error('routing_forms_disabled'),
          409: error('routing_unavailable, idempotency_key_reused or ordinary booking conflicts'),
          413: error('payload_too_large (maximum 2,097,152 bytes)'),
          429: rateLimited,
        },
      }),
      async (c) => {
        const { replayed, ...result } = await bookRoutingContinuation(
          { ...ctx, routingFormsEnabled, routingSecret, receiptNow },
          c.req.valid('json'),
          credentialBoundBookingOrigin(c),
          c.req.valid('header')['idempotency-key'],
        )
        return replayed ? c.json(result, 200) : c.json(result, 201)
      },
    )
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/public/branding/{organizationId}/logo/{hash}',
        operationId: 'getPublicBrandLogo',
        tags: ['Public'],
        summary: 'Read an organization’s selected public logo by content hash',
        middleware: pageLimit,
        request: {
          params: z.object({
            organizationId: z.uuid(),
            hash: z.string().regex(/^[a-f0-9]{64}$/),
          }),
        },
        responses: {
          200: {
            description: 'Normalized PNG, at most 512 pixels per dimension and 64 KiB',
            content: { 'image/png': { schema: z.string().openapi({ format: 'binary' }) } },
          },
          404: { description: 'brand_logo_not_found', content: json(ErrorBody) },
        },
      }),
      async (c) => {
        const { organizationId, hash } = c.req.valid('param')
        const data = await bookingRead(c, ctx, ({ db }) =>
          getPublicBrandLogo(db, organizationId, hash),
        )
        return new Response(new Uint8Array(data), {
          headers: {
            'Content-Type': 'image/png',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'Cache-Control': 'public, max-age=31536000, immutable',
            Vary: frameHeader,
            'Content-Disposition': 'inline; filename="logo.png"',
          },
        })
      },
    )
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/public/{handle}',
        summary: "A host's public page",
        description:
          'What the page at /{handle} shows: the host and their bookable event types. A handle that is reserved (see the profile) has no page.',
        middleware: pageLimit,
        request: { params: HostParams },
        responses: {
          200: { description: 'The host and their event types', content: json(PublicHost) },
          404: error('No such host (`host_not_found`)'),
          429: rateLimited,
        },
      }),
      async (c) => c.json(await getPublicHost(ctx, c.req.valid('param')), 200),
    )

    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/public/teams/{handle}',
        operationId: 'getPublicTeam',
        tags: ['Public'],
        summary: 'A team’s public booking directory',
        description:
          'The saved public name, exact-case slug and listed event summaries of an opted-in team. An enabled team with no eligible events returns an empty list. Hidden events remain accessible only through their existing direct or private links.',
        security: routedSecurity,
        middleware: pageLimit,
        request: { params: PublicTeamParams },
        responses: {
          200: { description: 'The public team and its listed events', content: json(PublicTeam) },
          404: error('No such public team page (`team_not_found`)'),
          429: rateLimited,
        },
      }),
      async (c) => c.json(await getPublicTeam(ctx, c.req.valid('param')), 200),
    )

    // Team routes precede the personal wildcard routes, including an event named 'slots'.
    for (const target of [
      {
        prefix: '/api/v1/public/teams',
        team: true,
        get: getPublicTeamEventType,
        slots: listPublicTeamSlots,
        preview: previewPublicTeamBookingSeries,
        book: createPublicTeamBooking,
        bookSeries: createPublicTeamBookingSeries,
      },
      {
        prefix: '/api/v1/public',
        team: false,
        get: getPublicEventType,
        slots: listPublicSlots,
        preview: previewPublicBookingSeries,
        book: createPublicBooking,
        bookSeries: createPublicBookingSeries,
      },
    ]) {
      app.openapi(
        createRoute({
          method: 'get',
          path: `${target.prefix}/{handle}/{slug}`,
          summary: 'A public event type',
          description: target.team
            ? 'The individual or collective team page at /team/{handle}/{slug}. handle is the exact-case organization slug; personal organizations and unsupported scheduling modes are not served.'
            : 'What the booking page at /{handle}/{slug} shows.',
          middleware: pageLimit,
          request: {
            params: target.team ? PageParams.extend(PublicTeamParams.shape) : PageParams,
          },
          responses: {
            200: { description: 'The event type', content: json(PublicEventType) },
            404: eventTypeNotFound,
            429: rateLimited,
          },
        }),
        async (c) =>
          c.json(await bookingRead(c, ctx, (page) => target.get(page, c.req.valid('param'))), 200),
      )

      app.openapi(
        createRoute({
          method: 'get',
          path: `${target.prefix}/{handle}/{slug}/slots`,
          summary: 'Available slots',
          description: `Bookable slots that lie fully inside [start, end]. The range may span at most ${MAX_SLOT_RANGE_DAYS} days.`,
          middleware: slotsLimit,
          request: {
            params: target.team
              ? PageParams.extend({
                  handle: z.string().openapi({
                    description: 'Exact-case organization slug',
                    example: 'cobaltmere',
                  }),
                })
              : PageParams,
            query: z.object({
              start: Instant,
              end: Instant,
              durationMinutes: z.coerce.number().pipe(SelectedDurationMinutes).optional(),
              locationOptionId: z.string().optional(),
            }),
          },
          responses: {
            200: {
              description: 'Slots, sorted by start',
              content: json(z.object({ data: z.array(Slot) })),
            },
            400: error(
              "Invalid parameters (`invalid_request`), a length outside the allowed list (`invalid_duration`), end not after start (`invalid_range`), or a range that is too long (`range_too_long`: over 62 days, or over 20000 possible start times at the event type's step in its bookable part)",
            ),
            404: eventTypeNotFound,
            429: rateLimited,
          },
        }),
        async (c) => {
          const { start, end, durationMinutes, locationOptionId } = c.req.valid('query')
          const slots = await bookingRead(c, ctx, (page) =>
            target.slots(page, {
              ...c.req.valid('param'),
              start: Temporal.Instant.from(start),
              end: Temporal.Instant.from(end),
              durationMinutes,
              locationOptionId,
            }),
          )
          return c.json({ data: slots }, 200)
        },
      )

      app.openapi(
        createRoute({
          method: 'post',
          path: `${target.prefix}/{handle}/{slug}/series-preview`,
          operationId: target.team
            ? 'createPublicTeamBookingSeriesPreview'
            : 'createPublicBookingSeriesPreview',
          tags: ['Public'],
          summary: 'Preview recurring dates',
          description: `Checks all requested dates against cached availability without reserving them. Uses the event’s saved time zone. An optional bearer API key requires read, bookings or full scope. ${RECURRING_BOOKING_ADMISSION_DESCRIPTION} Preview returns recurrence_not_supported while admission is off.`,
          security: routedSecurity,
          middleware: [slotsLimit, routeBodyLimit(SERIES_PREVIEW_BODY_LIMIT), seriesPreviewGate],
          request: {
            params: target.team ? PageParams.extend(PublicTeamParams.shape) : PageParams,
            body: { content: json(BookingSeriesPreviewInput), required: true },
          },
          responses: {
            200: {
              description: 'All requested dates in order, with their safe availability results',
              content: json(BookingSeriesPreview),
            },
            400: error(
              'invalid_request, invalid_recurrence, invalid_duration or recurrence_not_supported',
            ),
            404: eventTypeNotFound,
            409: error('calendar_sync_unavailable: current availability could not be determined'),
            413: error('payload_too_large: request body exceeds 4096 bytes'),
            429: rateLimited,
            503: error(
              'series_check_unavailable: event policy changed during the check or the check exceeded its work budget',
            ),
          },
        }),
        async (c) => {
          const preview = await bookingRead(c, ctx, (page) =>
            target.preview(page, {
              ...c.req.valid('param'),
              ...c.req.valid('json'),
            }),
          )
          return c.json(BookingSeriesPreview.parse(preview), 200)
        },
        (result, c) => {
          if (!result.success) return c.json({ error: 'invalid_request' }, 400)
        },
      )

      app.openapi(
        createRoute({
          method: 'post',
          path: `${target.prefix}/{handle}/{slug}/booking-series`,
          operationId: target.team ? 'createPublicTeamBookingSeries' : 'createPublicBookingSeries',
          tags: ['Public'],
          summary: 'Book a series',
          description: `Books every date in the supplied preview atomically. An optional bearer API key requires bookings or full scope. ${RECURRING_BOOKING_ADMISSION_DESCRIPTION} New requests return recurrence_not_supported while admission is off. An exact authorized replay returns current lifecycle state and no manage capability, even while off.`,
          security: routedSecurity,
          middleware: [bookLimit, routeBodyLimit(BOOKING_BODY_LIMIT)],
          request: {
            params: target.team ? PageParams.extend(PublicTeamParams.shape) : PageParams,
            headers: z.object({ 'idempotency-key': SeriesIdempotencyKey }),
            body: { content: json(CreateBookingSeries), required: true },
          },
          responses: {
            201: {
              description: 'Created the whole series with its booker capability',
              content: json(BookingSeriesCreation),
            },
            200: {
              description: 'Exact replay with current occurrence state and a null manageToken',
              content: json(BookingSeriesCreation),
            },
            400: error(
              'Invalid request or booking details (`invalid_request`, `invalid_recurrence`, `invalid_idempotency_key`, `recurrence_not_supported`)',
            ),
            404: eventTypeNotFound,
            409: error(
              'Dates are unavailable (`series_unavailable`), the preview changed (`series_changed`), the request key was reused (`idempotency_key_reused`), or calendar availability is unknown (`calendar_sync_unavailable`)',
            ),
            413: error('payload_too_large: request body exceeds 2 MiB'),
            429: {
              ...error('Public booking limit or series admission cap reached (`rate_limited`)'),
              headers: {
                'Retry-After': {
                  description: 'Seconds until another request can be attempted',
                  schema: { type: 'integer', minimum: 1 },
                },
              },
            },
            503: error('series_check_unavailable: the series check could not safely finish'),
          },
        }),
        async (c) => {
          const origin = credentialBoundBookingOrigin(c)
          const actorDigest =
            origin.apiKeyId === null && seriesAdmissionSecret
              ? createHmac('sha256', seriesAdmissionSecret)
                  .update(`booking-series-admission:${rateLimitKey(c.var.clientIp)}`)
                  .digest()
              : undefined
          const result = BookingSeriesCreation.parse(
            await target.bookSeries(
              bookingContext(c, ctx),
              {
                ...c.req.valid('param'),
                ...c.req.valid('json'),
                idempotencyKey: c.req.valid('header')['idempotency-key'],
              },
              { actorDigest, origin, recurringBookingsEnabled, notifyMember: notify },
            ),
          )
          return c.json(result, result.replayed ? 200 : 201)
        },
        (result, c) => {
          if (result.success) return
          if (!recurringBookingAdmissionEnabled(ctx))
            return c.json({ error: 'recurrence_not_supported' }, 400)
          if (result.target === 'header') return c.json({ error: 'invalid_idempotency_key' }, 400)
          if (
            result.error.issues.some(({ path }) =>
              ['firstLocalStart', 'rule', 'expectedPreview'].some((field) => field === path[0]),
            )
          )
            return c.json({ error: 'invalid_recurrence' }, 400)
          return c.json({ error: 'invalid_request' }, 400)
        },
      )

      for (const resend of [false, true]) {
        app.openapi(
          createRoute({
            method: 'post',
            path: `${target.prefix}/{handle}/{slug}/waitlist${resend ? '/resend' : ''}`,
            operationId: `${resend ? 'resend' : 'join'}${target.team ? 'Team' : 'Personal'}Waitlist`,
            summary: resend
              ? 'Explicitly request another verification email'
              : 'Request to join a booking waitlist',
            description:
              'Personal and team individual events only, including hidden direct links and embedded pages. The admission service rechecks current availability, eligibility and durable email/IP/event/capacity limits. SMTP must be configured. A full waitlist returns 409 waitlist_full. The same accepted response covers new, existing and rate-suppressed requests; no capability or entry identity is returned. Resend is explicit and subject to the same limits and a 15-minute cooldown.',
            middleware: bookLimit,
            request: {
              params: PageParams,
              body: {
                content: json(resend ? WaitlistResendBody : WaitlistJoinBody),
                required: true,
              },
            },
            responses: {
              202: {
                description:
                  'Accepted; check email to confirm. Does not reveal membership or mail delivery.',
                content: json(WaitlistAccepted),
              },
              400: error(
                'invalid_request, invalid_waitlist_input, waitlist_unsupported, invalid_range, range_too_long',
              ),
              404: eventTypeNotFound,
              409: error(
                'waitlist_smtp_not_configured: SMTP is required; waitlist_full: 100 active entries reached; waitlist_unavailable or availability_changed: refresh availability before trying again',
              ),
              429: rateLimited,
            },
          }),
          async (c) => {
            if (!waitlistSecret) return c.json({ error: 'waitlist_unavailable' }, 409)
            if (!smtpConfigured) return c.json({ error: 'waitlist_smtp_not_configured' }, 409)
            const context = {
              ...bookingContext(c, ctx),
              secret: waitlistSecret,
              publicUrl,
              trustedIp: c.var.clientIp,
            }
            const reference = { ...c.req.valid('param'), team: target.team }
            const body = c.req.valid('json')
            try {
              const result = resend
                ? await resendWaitlistVerification(context, { ...reference, email: body.email })
                : await joinWaitlist(context, { ...reference, ...WaitlistJoinBody.parse(body) })
              return c.json(result, 202)
            } catch (error) {
              if (!(error instanceof WaitlistRateLimitError)) throw error
              c.header('Retry-After', String(error.retryAfterSeconds))
              return c.json({ error: 'rate_limited' }, 429)
            }
          },
        )
      }

      app.openapi(
        createRoute({
          method: 'post',
          path: `${target.prefix}/{handle}/{slug}/bookings`,
          operationId: target.team ? 'createPublicTeamBooking' : 'createPublicBooking',
          summary: 'Book a slot',
          description:
            "Books an offered slot and returns the booking with the booking's own manage token (`manageToken`, returned only this once; it stays with this booking, and emails carry their own). Send an `Idempotency-Key` to make retries safe: a retry with the same key and the same request returns the original booking (200) instead of booking again. All anonymous callers share one key space per organization, so the key must be random (e.g. a UUIDv4), never derived from the request.",
          middleware: [bookLimit, routeBodyLimit(BOOKING_BODY_LIMIT)],
          request: {
            params: target.team
              ? PageParams.extend({
                  handle: z.string().openapi({
                    description: 'Exact-case organization slug',
                    example: 'cobaltmere',
                  }),
                })
              : PageParams,
            headers: z.object({
              'idempotency-key': z.string().optional().openapi({
                description: 'A random key (1–255 printable ASCII characters), e.g. a UUIDv4',
              }),
            }),
            body: { content: json(CreateBooking), required: true },
          },
          responses: {
            201: { description: 'Booked', content: json(PublicBookingResult) },
            200: {
              description: 'A retry of an earlier request with the same Idempotency-Key',
              content: json(PublicBookingResult),
            },
            400: error(
              'Invalid request (`invalid_request`, `invalid_duration`, `invalid_location_choice`, `invalid_invitee_phone`, `invalid_responses`, `invalid_invitee`, `invalid_guests`, `invalid_time_zone`, `too_many_guests`, `guests_not_allowed`, `invalid_idempotency_key`)',
            ),
            404: eventTypeNotFound,
            409: error(
              'The event requires checkout (`payment_required`), the chosen location is unavailable (`location_unavailable`), the time is not offered (`slot_unavailable`) or was just booked by someone else (`slot_taken`), the Idempotency-Key was used for a different request (`idempotency_key_reused`), or the round-robin host pool or activation changed while the request waited (`booking_changed`; fetch current availability before retrying)',
            ),
            429: rateLimited,
          },
        }),
        async (c) => {
          const body = c.req.valid('json')
          const { replayed, ...result } = await target.book(
            bookingContext(c, ctx),
            {
              ...c.req.valid('param'),
              start: Temporal.Instant.from(body.start),
              durationMinutes: body.durationMinutes,
              locationOptionId: body.locationOptionId,
              inviteePhone: body.inviteePhone,
              smsConsent: body.smsConsent,
              invitee: body.invitee,
              guests: body.guests,
              responses: body.responses,
              waitlistToken: body.waitlistToken,
              idempotencyKey: c.req.valid('header')['idempotency-key'],
            },
            publicBookingAuditOrigin(c, body.source ?? 'web'),
          )
          return replayed ? c.json(result, 200) : c.json(result, 201)
        },
      )
    }
  }
}
