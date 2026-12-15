import { createRoute, z } from '@hono/zod-openapi'
import type { Principal } from '@hourmere/auth'
import { EVENT_TYPE_RULE_BOUNDS, MAX_ALLOWED_DURATIONS } from '@hourmere/core'
import {
  PAYMENT_CURRENCIES,
  PAYMENT_MAX_MINOR,
  PAYMENT_PROVIDER_AVAILABILITIES,
} from '@hourmere/core/payment'
import {
  activateRoundRobin,
  CHANGE_CUTOFF_MAX_MINUTES,
  createEventType,
  deleteEventType,
  duplicateEventType,
  EVENT_TYPE_LIMITS,
  getEventType,
  getEventTypeWaitlist,
  type LocationOption,
  type LocationSettings,
  listEventTypeHosts,
  listEventTypes,
  listEventTypeWaitlistEntries,
  MAX_OPTION_LENGTH,
  MAX_OPTIONS,
  MAX_QUESTION_LABEL,
  MAX_QUESTIONS,
  NotificationSettingsSchema,
  PHONE_NUMBER_PATTERN,
  QuestionSchema,
  recurrenceInputSchema,
  recurrenceSchema,
  removeEventTypeWaitlistEntry,
  type EventType as ServiceEventType,
  SLUG_PATTERN,
  SUCCESS_REDIRECT_MAX_LENGTH,
  SUCCESS_REDIRECT_PARAMETERS,
  type SuccessRedirectParameter,
  setEventTypeWaitlist,
  updateEventType,
} from '@hourmere/scheduling'
import {
  authenticated,
  CROSS_ORIGIN_WRITE,
  callerWithBodyLimit,
  errorResponses,
  json,
  Question,
  type RouteModule,
  type ServiceDeps,
  serviceContext,
} from '../openapi.ts'
import {
  EXPECTED_ORGANIZATION_HEADER,
  ORGANIZATION_CONTEXT_CHANGED,
  organizationWriteAccess,
} from '../team-management.ts'

// Schemas check the JSON shape (400 invalid_request); the service checks values (the rule
// bounds are the availability engine's) and answers with specific codes, the same for REST
// and MCP. Limits are documented here.
//
// Request bodies are strict (a misspelled field is an error, not ignored); responses are
// open, because fields may be added to them within /api/v1.

const L = EVENT_TYPE_LIMITS

// Location choices and daily, weekly and monthly limits are public configuration.
const eventTypeResponse = (eventType: ServiceEventType) => eventType

const locationKinds = {
  googleMeet: { kind: z.literal('google_meet'), autoCreate: z.literal(true).optional() },
  zoom: { kind: z.literal('zoom'), autoCreate: z.literal(true).optional() },
  microsoftTeams: { kind: z.literal('microsoft_teams') },
  phone: {
    kind: z.literal('phone'),
    number: z.string().openapi({
      description: "The host's number in E.164",
      pattern: PHONE_NUMBER_PATTERN.source,
      example: '+14155550123',
    }),
  },
  inPerson: {
    kind: z.literal('in_person'),
    address: z.string().openapi({ minLength: 1, maxLength: L.addressMaxLength }),
  },
  link: {
    kind: z.literal('link'),
    url: z.string().openapi({
      description: 'An http or https URL, stored as parsed (normalized)',
      format: 'uri',
      maxLength: L.urlMaxLength,
    }),
  },
}
const locationDoc = {
  description:
    'Where the meeting happens, by kind. Microsoft Teams uses microsoft_teams with no other settings, requires individual scheduling with one host, and uses that host’s selected writable Microsoft calendar. New phone configuration requires a host number. askInvitee: true is accepted only as an unchanged echo of an existing saved location; creating or changing to it returns invalid_location. Configure invitee phone collection through locations. null = not set. An unchanged legacy value preserves all location options. Changing it is supported only for a single unlabelled option; otherwise use locations through an option-aware client.',
}
// Not named components: zod-to-openapi would add the null of `.nullable()` to the
// component itself, and flattens a union with null.
const Location = z
  .discriminatedUnion('kind', [
    z.object(locationKinds.googleMeet),
    z.object(locationKinds.zoom),
    z.object({
      ...locationKinds.phone,
      number: locationKinds.phone.number.optional(),
      askInvitee: z.literal(true).optional(),
    }),
    z.object(locationKinds.inPerson),
    z.object(locationKinds.link),
    z.object(locationKinds.microsoftTeams),
  ])
  .nullable()
  .openapi(locationDoc)
const LocationInput = z
  .discriminatedUnion('kind', [
    z.strictObject(locationKinds.googleMeet),
    z.strictObject(locationKinds.zoom),
    z
      .strictObject({
        ...locationKinds.phone,
        number: locationKinds.phone.number.optional(),
        askInvitee: z.literal(true).optional(),
      })
      .refine(
        (phone): phone is Extract<LocationSettings, { kind: 'phone' }> =>
          (phone.number !== undefined) !== (phone.askInvitee === true),
        { message: 'Phone requires exactly one of number or askInvitee: true' },
      ),
    z.strictObject(locationKinds.inPerson),
    z.strictObject(locationKinds.link),
    z.strictObject(locationKinds.microsoftTeams),
  ])
  .nullable()
  .openapi(locationDoc)

const optionMetadata = {
  id: z.string().openapi({
    description:
      'Stable option id: 1–64 letters, digits, underscores or hyphens; __proto__ is reserved.',
  }),
  label: z.string().optional(),
  isDefault: z.literal(true).optional(),
}
const locationOptionVariants = [
  { ...locationKinds.googleMeet, ...optionMetadata },
  { ...locationKinds.zoom, ...optionMetadata },
  {
    ...locationKinds.phone,
    number: locationKinds.phone.number.optional(),
    askInvitee: z.literal(true).optional(),
    ...optionMetadata,
  },
  { ...locationKinds.inPerson, ...optionMetadata },
  { ...locationKinds.link, ...optionMetadata },
  { ...locationKinds.microsoftTeams, ...optionMetadata },
] as const
const locationsDescription =
  'Ordered list of 1–5 options with distinct ids and kinds, and at most one default. Omitted on update preserves options; null clears. Cannot be supplied together with location. Phone requires either number or askInvitee: true; the latter collects an invitee phone number at booking. microsoft_teams requires individual scheduling with one host and a writable Microsoft calendar selected for booking events.'
const LocationsInput = z
  .array(
    z.discriminatedUnion('kind', [
      z.strictObject(locationOptionVariants[0]),
      z.strictObject(locationOptionVariants[1]),
      z
        .strictObject(locationOptionVariants[2])
        .refine(
          (phone): phone is Extract<LocationOption, { kind: 'phone' }> =>
            (phone.number !== undefined) !== (phone.askInvitee === true),
          { message: 'Phone requires exactly one of number or askInvitee: true' },
        ),
      z.strictObject(locationOptionVariants[3]),
      z.strictObject(locationOptionVariants[4]),
      z.strictObject(locationOptionVariants[5]),
    ]),
  )
  .nullable()
  .openapi({ description: locationsDescription })
export const Locations = z
  .array(
    z.discriminatedUnion('kind', [
      z.object(locationOptionVariants[0]),
      z.object(locationOptionVariants[1]),
      z.object(locationOptionVariants[2]),
      z.object(locationOptionVariants[3]),
      z.object(locationOptionVariants[4]),
      z.object(locationOptionVariants[5]),
    ]),
  )
  .nullable()
  .openapi({ description: locationsDescription })

// Questions: responses show the shared Question component (openapi.ts). Writes are checked
// for shape here and as a whole by validateQuestions in the service (400 invalid_questions),
// so this schema takes its types and limits from questions.ts but enforces only the shape.
const QuestionInput = z
  .strictObject({
    id: z.string().openapi({
      description:
        'Unique within the event type; answers are stored under it. 1–64 letters, digits, "_" or "-", not __proto__.',
      maxLength: 64,
      example: 'company',
    }),
    label: z.string().openapi({ minLength: 1, maxLength: MAX_QUESTION_LABEL }),
    type: QuestionSchema.shape.type,
    required: z.boolean().optional().openapi({ default: false }),
    options: z
      .array(z.string().openapi({ minLength: 1, maxLength: MAX_OPTION_LENGTH }))
      .optional()
      .openapi({
        description: 'The distinct choices; only (and required) for select and multi_select',
        minItems: 1,
        maxItems: MAX_OPTIONS,
      }),
  })
  .openapi('QuestionInput', {
    description: 'A booking-form field beyond name and email, as written (see Question)',
  })

// Keep the shared transport shape; bounds and normalization are service validation so
// every interface returns invalid_notifications for the same values.
const notificationRule = NotificationSettingsSchema.shape.reminders.element
const notificationFields = {
  id: z.string().openapi({
    description: 'Stable rule ID, unique across reminders and followUps; __proto__ is reserved',
    minLength: 1,
    maxLength: 64,
    pattern: '^[A-Za-z0-9_-]+$',
  }),
  offsetMinutes: z.number().openapi({
    description: 'Elapsed minutes before the meeting starts or after it ends',
    type: 'integer',
    minimum: 5,
    maximum: 43200,
  }),
  recipients: z.strictObject(notificationRule.shape.recipients.shape).openapi({
    description: 'All flags are required; at least one must be true',
  }),
}
const followUpNote = z.string().optional().openapi({
  description:
    'Optional plain text, follow-ups only. At most 2000 UTF-16 code units after CRLF normalization and bidi-control removal; controls other than LF are refused. Placeholders are literal. Operators can disable host notes.',
  maxLength: 2000,
})
const notificationsDescription =
  'Complete email settings for future new bookings only; existing bookings and reschedules keep their snapshot. IDs are unique across both arrays, offsets are distinct within each array. Reminders return by descending offset, follow-ups ascending. Omitted on creation = one 24-hour reminder to all roles and no follow-ups; omitted on update = unchanged. Empty arrays disable both categories.'
const NotificationSettingsInput = z
  .strictObject({
    reminders: z.array(z.strictObject(notificationFields)).openapi({ maxItems: 5 }),
    followUps: z
      .array(z.strictObject({ ...notificationFields, hostNote: followUpNote }))
      .openapi({ maxItems: 3 }),
  })
  .openapi('EventTypeNotificationsInput', { description: notificationsDescription })
const responseNotificationFields = {
  ...notificationFields,
  recipients: z.object(notificationRule.shape.recipients.shape),
}
const NotificationSettings = z
  .object({
    reminders: z.array(z.object(responseNotificationFields)).openapi({ maxItems: 5 }),
    followUps: z
      .array(z.object({ ...responseNotificationFields, hostNote: followUpNote }))
      .openapi({ maxItems: 3 }),
  })
  .openapi('EventTypeNotifications', { description: notificationsDescription })

// Validate only the transport shape here. URL policy, allowed parameter names, uniqueness
// and personal-data consent all belong to validateSuccessRedirect in the service.
const redirectParameter = z.string().openapi({
  enum: [...SUCCESS_REDIRECT_PARAMETERS],
}) as z.ZodType<SuccessRedirectParameter>
const redirectFields = {
  url: z.string().openapi({
    description:
      'Absolute HTTPS target without user information, whitespace or controls. Local hosts and IP literals require the operator exception or the instance hostname. IDN hosts and Unicode paths are accepted and normalized by the scheduling service, the authoritative validator; no server-side request is made.',
    maxLength: SUCCESS_REDIRECT_MAX_LENGTH,
  }),
  parameters: z.array(redirectParameter).optional().openapi({
    description:
      'Distinct names to append using URL encoding; existing query text and fragment are preserved. Invitee name/email additionally require includeInviteePersonalData.',
    default: [],
    uniqueItems: true,
  }),
  includeInviteePersonalData: z.boolean().optional().openapi({
    description:
      'Explicit opt-in: selected invitee name/email become visible to the target website and its analytics, and may enter browser history.',
    default: false,
  }),
  allowEmbedParent: z.boolean().optional().openapi({
    description:
      'Separate permission for the invitee’s Continue click to navigate the embedding parent. Otherwise embedded continuations open a new tab. There is no automatic redirect.',
    default: false,
  }),
}
const redirectDescription =
  'After-booking continuation for future successful public web/embed bookings only. Omitted on create = unset; omitted on update = unchanged; null clears. Explicitly supplied configuration must pass current operator policy; unrelated edits preserve a stale saved target.'
const SuccessRedirectInput = z.strictObject(redirectFields).nullable().openapi({
  description: redirectDescription,
})
const SuccessRedirect = z
  .object({
    ...redirectFields,
    parameters: z.array(z.enum(SUCCESS_REDIRECT_PARAMETERS)),
    includeInviteePersonalData: z.boolean(),
    allowEmbedParent: z.boolean(),
  })
  .nullable()
  .openapi({ description: redirectDescription })

const rule = (name: keyof typeof EVENT_TYPE_RULE_BOUNDS, description: string) =>
  z.int().openapi({ description, ...minMax(EVENT_TYPE_RULE_BOUNDS[name]) })
const minMax = ({ min, max }: { min: number; max: number }) => ({ minimum: min, maximum: max })

const paymentPriceFields = {
  durationMinutes: rule('durationMinutes', 'The corresponding offered duration in whole minutes'),
  amountMinor: z.int().openapi({
    description:
      'Amount in currency minor units. The minimum is 30 for GBP, 50 for other supported currencies. JPY has zero decimal places.',
    minimum: 30,
    maximum: PAYMENT_MAX_MINOR,
  }),
}
const paymentDetails = {
  description:
    'Stripe Checkout price for every offered duration. Available for personal, individual events with one host and without recurrence, guests, waitlist, phone or automatic conferences. Omission preserves the saved price on update; null makes future bookings free.',
}
const PaymentInput = z
  .strictObject({
    currency: z.enum(PAYMENT_CURRENCIES),
    prices: z.array(z.strictObject(paymentPriceFields)).min(1).max(MAX_ALLOWED_DURATIONS),
  })
  .nullable()
  .openapi(paymentDetails)
const Payment = z
  .object({
    currency: z.enum(PAYMENT_CURRENCIES),
    prices: z.array(z.object(paymentPriceFields)),
  })
  .nullable()
  .openapi(paymentDetails)

export const WaitlistSettings = z.object({ enabled: z.boolean() }).openapi('WaitlistSettings')
const WaitlistSettingsInput = z
  .strictObject({ enabled: z.boolean() })
  .openapi('WaitlistSettingsInput', {
    description:
      'Off by default. Supported only for personal and team individual events with one current verified host. Disabling removes waiting entries; enabling again never restores them.',
  })
export const WaitlistEntryPage = z
  .object({
    data: z.array(
      z.object({
        id: z.uuid(),
        state: z.enum([
          'pending_verification',
          'active',
          'notified',
          'booked',
          'removed',
          'expired',
        ]),
        email: z.string().nullable(),
        name: z.string().nullable(),
        preferredWindow: z
          .object({ start: z.iso.datetime(), end: z.iso.datetime(), timeZone: z.string() })
          .nullable(),
        createdAt: z.iso.datetime(),
        lastNotifiedAt: z.iso.datetime().nullable(),
      }),
    ),
    nextAfter: z.string().nullable(),
  })
  .openapi('WaitlistEntryPage', {
    description:
      'Manager-only page. Erased contact fields stay null; no verification or management capabilities are returned.',
  })

const fields = {
  bookingMode: z.enum(['individual', 'group']).openapi({
    description:
      'individual (default) or group: independent seats in a single-host occurrence. Group mode requires no guests and capacity 2–100. Mode cannot change after bookings exist.',
  }),
  groupCapacity: z.int().nullable().openapi({
    description:
      'Group capacity, 2–100; null in individual mode. Changes apply to future occurrences only.',
    minimum: 2,
    maximum: 100,
  }),
  slug: z.string().openapi({
    description:
      'The last part of the booking URL, unique on its page: lowercase letters, digits and hyphens, starting and ending with a letter or digit',
    pattern: SLUG_PATTERN.source,
    maxLength: L.slugMaxLength,
    example: 'intro-call',
  }),
  title: z.string().openapi({ minLength: 1, maxLength: L.titleMaxLength, example: 'Intro call' }),
  description: z.string().nullable().openapi({ maxLength: L.descriptionMaxLength }),
  durationMinutes: rule('durationMinutes', 'Default length of a meeting, in whole minutes'),
  allowedDurationsMinutes: z
    .array(rule('durationMinutes', 'Permitted meeting length, in whole minutes'))
    .openapi({
      description:
        'Distinct permitted whole-minute lengths kept in ascending order, including durationMinutes; omitted on creation = [durationMinutes]',
      minItems: 1,
      maxItems: MAX_ALLOWED_DURATIONS,
      uniqueItems: true,
    }),
  slotStepMinutes: rule(
    'slotStepMinutes',
    'Distance between start times, in whole minutes; null = the selected duration',
  ).nullable(),
  bufferBeforeMinutes: rule(
    'bufferBeforeMinutes',
    'Free time kept before a meeting, in whole minutes',
  ),
  bufferAfterMinutes: rule(
    'bufferAfterMinutes',
    'Free time kept after a meeting, in whole minutes',
  ),
  minimumNoticeMinutes: rule(
    'minimumNoticeMinutes',
    'How far ahead a meeting must be booked, in whole minutes',
  ),
  bookingWindowDays: rule(
    'bookingWindowDays',
    'How many whole calendar days ahead can be booked in the host schedule time zone; null = no limit',
  ).nullable(),
  maxBookingsPerDay: rule(
    'maxBookingsPerDay',
    "Bookings per host's day; null = no limit",
  ).nullable(),
  maxBookingsPerWeek: rule(
    'maxBookingsPerWeek',
    "Bookings per host schedule's ISO week (Monday–Sunday); null = no limit. Set limits must satisfy day ≤ week ≤ month, including day ≤ month when week is unset. Lowering a limit never cancels bookings.",
  ).nullable(),
  maxBookingsPerMonth: rule(
    'maxBookingsPerMonth',
    "Bookings per host schedule's calendar month; null = no limit. Counts confirmed bookings by local start date, for this event type and each active assigned host. Omitted on update = unchanged.",
  ).nullable(),
  rescheduleCutoffMinutes: z.int().min(1).max(CHANGE_CUTOFF_MAX_MINUTES).nullable().openapi({
    description:
      "Invitee reschedule deadline: from this many minutes before the start, the invitee can no longer reschedule through their manage link (409 `booking_reschedule_deadline_passed`); null = no reschedule deadline of its own. Rescheduling also closes once the cancel deadline (cancelCutoffMinutes) has passed, so the earlier of the two applies. Elapsed minutes, so a deadline across a daylight saving change is still exactly this long before the start. Each booking keeps the value that applied when it was booked; changing it never affects existing bookings. The deadline is closed at the exact instant; the invitee display time zone does not change it. Authorized hosts can still move or cancel by booking ID. Non-host team owners/admins can cancel through the team browser-session route, but cannot move another host's booking.",
  }),
  cancelCutoffMinutes: z.int().min(1).max(CHANGE_CUTOFF_MAX_MINUTES).nullable().openapi({
    description:
      'Invitee cancel deadline: from this many minutes before the start, the invitee can no longer cancel through their manage link (409 `booking_cancel_deadline_passed`); null = until the meeting starts. Once it has passed the invitee can no longer reschedule either, whatever rescheduleCutoffMinutes says. Same snapshot and host rules.',
  }),
  location: Location,
  locations: Locations,
  smsRemindersEnabled: z.boolean().openapi({
    description: 'Enable SMS reminders for consenting invitees when the operator configures SMS.',
  }),
  allowGuests: z.boolean().openapi({
    description:
      'Whether new bookings may add up to ten guest email recipients; existing booking attendees are preserved',
  }),
  isActive: z.boolean().openapi({ description: 'Whether invitees can book it' }),
  isHidden: z.boolean().openapi({
    description:
      'Hidden from public listings; anyone with the direct link can still book it. This is not access control.',
  }),
  position: z.int().openapi({
    description: 'Order on the page, ascending',
    ...minMax({ min: L.positionMin, max: L.positionMax }),
  }),
  scheduleId: z.string().nullable().openapi({
    description: "One of the host's schedules; null = the host's default schedule",
    format: 'uuid',
  }),
}

export const EventType = z
  .object({
    id: z.uuid(),
    organizationId: z.uuid(),
    ownerUserId: z.uuid().nullable().openapi({
      description: 'The user whose personal page lists it; null for a team event type',
    }),
    ...fields,
    schedulingType: z.enum(['individual', 'round_robin', 'collective']),
    roundRobinActive: z
      .boolean()
      .openapi({ description: 'Explicit round-robin activation; metadata saves never enable it' }),
    hosts: z.array(z.object({ userId: z.uuid() })).max(8),
    conferenceOrganizer: z.object({ userId: z.uuid() }).nullable(),
    zoomConnectionId: z.uuid().nullable().optional(),
    questions: z.array(Question),
    smsRemindersAvailable: z.boolean().optional(),
    notifications: NotificationSettings,
    waitlist: WaitlistSettings,
    recurrence: recurrenceSchema.nullable().optional().openapi({
      description:
        'Saved series choices, or null when disabled on this event type. Absent on older servers.',
    }),
    payment: Payment.optional(),
    paymentAvailability: z
      .string()
      .optional()
      .openapi({
        description: `Known values: ${[...PAYMENT_PROVIDER_AVAILABILITIES, 'unsupported_event'].join(', ')}. Treat unknown values as unavailable.`,
      }),
    successRedirect: SuccessRedirect.optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi('EventType')

const questions = z
  .array(QuestionInput)
  .openapi({ description: 'Extra booking-form fields', maxItems: MAX_QUESTIONS })

const recurrenceInput = recurrenceInputSchema.nullable().optional().openapi({
  description:
    'Saved series choices in the event time zone. Omission preserves the setting on update; null disables it. While recurring bookings are off, a changed non-null value returns recurrence_not_supported.',
})

export const EventTypeInput = z
  .strictObject({
    slug: fields.slug,
    title: fields.title,
    durationMinutes: fields.durationMinutes,
    allowedDurationsMinutes: fields.allowedDurationsMinutes.optional(),
    bookingMode: fields.bookingMode.optional(),
    groupCapacity: fields.groupCapacity.optional(),
    description: fields.description.optional(),
    slotStepMinutes: fields.slotStepMinutes.optional(),
    bufferBeforeMinutes: fields.bufferBeforeMinutes.optional().openapi({ default: 0 }),
    bufferAfterMinutes: fields.bufferAfterMinutes.optional().openapi({ default: 0 }),
    minimumNoticeMinutes: fields.minimumNoticeMinutes.optional().openapi({ default: 0 }),
    bookingWindowDays: fields.bookingWindowDays.optional(),
    maxBookingsPerDay: fields.maxBookingsPerDay.optional(),
    maxBookingsPerWeek: fields.maxBookingsPerWeek.optional(),
    maxBookingsPerMonth: fields.maxBookingsPerMonth.optional(),
    rescheduleCutoffMinutes: fields.rescheduleCutoffMinutes.optional(),
    cancelCutoffMinutes: fields.cancelCutoffMinutes.optional(),
    location: LocationInput.optional(),
    locations: LocationsInput.optional(),
    conferenceOrganizer: z.strictObject({ userId: z.string() }).nullable().optional(),
    zoomConnectionId: z.string().nullable().optional(),
    questions: questions.optional(),
    notifications: NotificationSettingsInput.optional(),
    waitlist: WaitlistSettingsInput.optional(),
    recurrence: recurrenceInput,
    payment: PaymentInput.optional(),
    successRedirect: SuccessRedirectInput.optional(),
    isActive: fields.isActive.optional().openapi({ default: true }),
    isHidden: fields.isHidden.optional().openapi({ default: false }),
    smsRemindersEnabled: fields.smsRemindersEnabled.optional(),
    allowGuests: fields.allowGuests.optional().openapi({ default: false }),
    position: fields.position.optional().openapi({ default: 0 }),
    scheduleId: fields.scheduleId.optional(),
    schedulingType: z.enum(['individual', 'collective', 'round_robin']).optional(),
    hosts: z
      .array(z.strictObject({ userId: z.string() }))
      .optional()
      .openapi({ minItems: 1, maxItems: 8 }),
  })
  .openapi('EventTypeInput')

export const EventTypeUpdate = z
  .strictObject({
    slug: fields.slug.optional(),
    title: fields.title.optional(),
    durationMinutes: fields.durationMinutes.optional(),
    allowedDurationsMinutes: fields.allowedDurationsMinutes.optional(),
    bookingMode: fields.bookingMode.optional(),
    groupCapacity: fields.groupCapacity.optional(),
    description: fields.description.optional(),
    slotStepMinutes: fields.slotStepMinutes.optional(),
    bufferBeforeMinutes: fields.bufferBeforeMinutes.optional(),
    bufferAfterMinutes: fields.bufferAfterMinutes.optional(),
    minimumNoticeMinutes: fields.minimumNoticeMinutes.optional(),
    bookingWindowDays: fields.bookingWindowDays.optional(),
    maxBookingsPerDay: fields.maxBookingsPerDay.optional(),
    maxBookingsPerWeek: fields.maxBookingsPerWeek.optional(),
    maxBookingsPerMonth: fields.maxBookingsPerMonth.optional(),
    rescheduleCutoffMinutes: fields.rescheduleCutoffMinutes.optional(),
    cancelCutoffMinutes: fields.cancelCutoffMinutes.optional(),
    location: LocationInput.optional(),
    locations: LocationsInput.optional(),
    conferenceOrganizer: z.strictObject({ userId: z.string() }).nullable().optional(),
    zoomConnectionId: z.string().nullable().optional(),
    questions: questions.optional(),
    notifications: NotificationSettingsInput.optional(),
    waitlist: WaitlistSettingsInput.optional(),
    recurrence: recurrenceInput,
    payment: PaymentInput.optional(),
    successRedirect: SuccessRedirectInput.optional(),
    isActive: fields.isActive.optional(),
    isHidden: fields.isHidden.optional(),
    smsRemindersEnabled: fields.smsRemindersEnabled.optional(),
    allowGuests: fields.allowGuests.optional(),
    position: fields.position.optional(),
    scheduleId: fields.scheduleId.optional(),
    schedulingType: z.enum(['individual', 'collective', 'round_robin']).optional(),
    hosts: z
      .array(z.strictObject({ userId: z.string() }))
      .optional()
      .openapi({ minItems: 1, maxItems: 8 }),
  })
  .openapi('EventTypeUpdate', {
    description: 'Omitted fields stay as they are; null clears a nullable field',
  })

const EventTypeList = z.object({ data: z.array(EventType) }).openapi('EventTypeList')

const IdParams = z.object({ id: z.string().openapi({ format: 'uuid' }) })
const ExpectedOrganizationHeaders = z.object({
  'x-expected-organization-id': z.string().optional().openapi({
    description:
      'The organization bound to the web form when it opened. Required for session event-type writes, including personal forms; ignored for API keys. A stale or missing context is refused with organization_context_changed; reload before retrying.',
  }),
})

const tags = ['Event types']

/**
 * Body limit (see routeBodyLimit in body-limit.ts) for creating and changing an event type.
 * Its largest legal request, with every string at its maximum length and every character
 * escaped as \uXXXX (6 bytes), is about 1.33 MB: 20 questions with a 64-character id, a
 * 200-character label and 50 options of 200 characters (20 × ≈ 62 KB ≈ 1.24 MB), a
 * 5000-character description (30 KB), a 2000-character link (12 KB), a 200-character title,
 * three 2000-code-unit follow-up notes (36 KB), and the keys and other fields (under
 * 5 KB). Rounded up.
 */
export const EVENT_TYPE_BODY_LIMIT = 2 * 1024 * 1024
const notFound =
  'event_type_not_found: no such event type in the organization, or one the caller cannot see'
const invalid =
  'invalid_request, invalid_slug, invalid_event_type, invalid_location, invalid_questions, invalid_notifications (message identifies the notification array or zero-based rule index, field and violated constraint; no submitted values), invalid_success_redirect (field identifies the setting; no submitted values), invalid_hosts, microsoft_teams_host_policy, invalid_schedule_id (scheduleId is not one of the host’s schedules), invalid_payment_price, or payment_flow_unsupported'
const invalidRecurrence =
  'invalid_recurrence or recurrence_not_supported (field: recurrence). While admission is off, a changed non-null recurrence is refused.'
const forbidden = `insufficient_role: team event types need the owner or admin role; team_management_access_denied: session writes require current verified owner or admin access; ${CROSS_ORIGIN_WRITE}`
const teamsSessionForbidden = `${forbidden}; microsoft_teams_host_session_required: adding a Microsoft Teams location, changing its host, reactivating or duplicating it requires the assigned host’s signed-in session`
const slugTaken = 'slug_taken: another event type on the same page has this slug'
const paymentSettingsUnavailable =
  'payment_settings_unavailable: the instance does not currently accept new Checkout payments'
const locationOptionsConflict =
  'location_options_conflict: changing legacy location would replace multiple or labelled options; use locations through an option-aware client'
const microsoftTeamsUnavailable =
  'microsoft_teams_calendar_unavailable: the host needs a connected Microsoft calendar selected for booking writeback'

export function eventTypeRoutes(deps: ServiceDeps): RouteModule {
  const writeContext = (principal: Principal, expectedOrganizationId?: string) => ({
    ...serviceContext(deps, principal),
    authorizeOrganizationWrite: organizationWriteAccess(principal, expectedOrganizationId),
  })
  return ({ app, caller }) => {
    const route = { security: authenticated, middleware: caller, tags }

    app.openapi(
      createRoute({
        ...route,
        method: 'get',
        path: '/api/v1/event-types/{id}/waitlist',
        operationId: 'getEventTypeWaitlist',
        summary: 'Read waitlist settings as an event manager',
        request: { params: IdParams },
        responses: {
          200: { description: 'Current settings', content: json(WaitlistSettings) },
          ...errorResponses({ 403: forbidden, 404: notFound }),
        },
      }),
      async (c) =>
        c.json(
          await getEventTypeWaitlist(
            serviceContext(deps, c.var.principal),
            c.req.valid('param').id,
          ),
          200,
        ),
    )
    app.openapi(
      createRoute({
        ...route,
        middleware: callerWithBodyLimit(caller, 1024),
        method: 'put',
        path: '/api/v1/event-types/{id}/waitlist',
        operationId: 'setEventTypeWaitlist',
        summary: 'Enable or disable an event waitlist',
        request: {
          params: IdParams,
          headers: ExpectedOrganizationHeaders,
          body: { content: json(WaitlistSettingsInput), required: true },
        },
        responses: {
          200: { description: 'Saved settings', content: json(WaitlistSettings) },
          ...errorResponses({
            400: 'invalid_request, waitlist_unsupported, payment_flow_unsupported',
            403: forbidden,
            404: notFound,
            409: ORGANIZATION_CONTEXT_CHANGED,
          }),
        },
      }),
      async (c) =>
        c.json(
          await setEventTypeWaitlist(
            writeContext(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
            c.req.valid('param').id,
            c.req.valid('json'),
          ),
          200,
        ),
    )
    app.openapi(
      createRoute({
        ...route,
        method: 'get',
        path: '/api/v1/event-types/{id}/waitlist/entries',
        operationId: 'listWaitlistEntries',
        summary: 'List waitlist entries as an event manager',
        description:
          'Personal owners and team owners/admins only. Ordinary team members cannot read contacts or entry preferences. Read API-key scope is required.',
        request: {
          params: IdParams,
          query: z.object({
            after: z.uuid().optional(),
            limit: z.coerce.number().int().min(1).max(100).optional(),
          }),
        },
        responses: {
          200: { description: 'Bounded entry page', content: json(WaitlistEntryPage) },
          ...errorResponses({
            400: 'invalid_limit, invalid_cursor',
            403: forbidden,
            404: notFound,
          }),
        },
      }),
      async (c) =>
        c.json(
          await listEventTypeWaitlistEntries(
            serviceContext(deps, c.var.principal),
            c.req.valid('param').id,
            c.req.valid('query'),
          ),
          200,
        ),
    )
    app.openapi(
      createRoute({
        ...route,
        method: 'delete',
        path: '/api/v1/event-types/{id}/waitlist/entries/{entryId}',
        operationId: 'removeWaitlistEntry',
        summary: 'Remove an entry as an event manager',
        description:
          'Idempotent while the entry is retained. Immediately erases contact data and cancels pending mail. Sends no removal email and never changes a terminal entry back to waiting.',
        request: {
          params: IdParams.extend({ entryId: z.uuid() }),
          headers: ExpectedOrganizationHeaders,
        },
        responses: {
          200: {
            description: 'Removed or already terminal',
            content: json(z.object({ removed: z.literal(true) })),
          },
          ...errorResponses({
            403: forbidden,
            404: 'event_type_not_found, waitlist_entry_not_found',
            409: ORGANIZATION_CONTEXT_CHANGED,
          }),
        },
      }),
      async (c) =>
        c.json(
          await removeEventTypeWaitlistEntry(
            writeContext(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
            c.req.valid('param').id,
            c.req.valid('param').entryId,
          ),
          200,
        ),
    )

    app.openapi(
      createRoute({
        ...route,
        middleware: callerWithBodyLimit(caller, EVENT_TYPE_BODY_LIMIT),
        method: 'put',
        path: '/api/v1/event-types/{id}/notifications',
        operationId: 'setEventTypeNotifications',
        summary: 'Replace reminder and follow-up settings',
        description:
          'Replaces notifications atomically for future new bookings, without sending mail or changing existing booking snapshots. Requires full API-key scope or the same session write access as other event-type changes.',
        request: {
          params: IdParams,
          headers: ExpectedOrganizationHeaders,
          body: {
            content: json(z.strictObject({ notifications: NotificationSettingsInput })),
            required: true,
          },
        },
        responses: {
          200: { description: 'The changed event type', content: json(EventType) },
          ...errorResponses({
            400: 'invalid_request: malformed shape; invalid_notifications: message identifies the notification array or zero-based rule index, field and violated constraint, e.g. notifications.followUps[0].offsetMinutes: must be between 5 and 43200 minutes. Submitted values and host-note content are never included.',
            403: forbidden,
            404: notFound,
            409: ORGANIZATION_CONTEXT_CHANGED,
          }),
        },
      }),
      async (c) =>
        c.json(
          eventTypeResponse(
            await updateEventType(
              writeContext(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
              c.req.valid('param').id,
              c.req.valid('json'),
            ),
          ),
          200,
        ),
    )

    app.openapi(
      createRoute({
        ...route,
        method: 'get',
        path: '/api/v1/event-type-hosts',
        summary: 'Current verified members available for host assignment',
        request: {
          query: z.object({
            after: z.uuid().optional(),
            limit: z.coerce.number().int().min(1).max(100).optional(),
          }),
        },
        responses: {
          200: {
            description: 'A bounded member page',
            content: json(
              z.object({
                data: z.array(z.object({ id: z.uuid(), memberId: z.uuid(), name: z.string() })),
                nextAfter: z.string().nullable(),
              }),
            ),
          },
          ...errorResponses({ 403: forbidden, 400: 'invalid_limit, invalid_cursor' }),
        },
      }),
      async (c) =>
        c.json(
          await listEventTypeHosts(serviceContext(deps, c.var.principal), c.req.valid('query')),
          200,
        ),
    )

    app.openapi(
      createRoute({
        ...route,
        method: 'get',
        path: '/api/v1/event-types',
        summary: 'Event types of the organization the caller acts in',
        description:
          'Team event types, and the personal ones the caller owns, by position. Deleted ones are left out.',
        responses: {
          200: { description: 'By position', content: json(EventTypeList) },
          ...errorResponses({}),
        },
      }),
      async (c) =>
        c.json(
          {
            data: (await listEventTypes(serviceContext(deps, c.var.principal))).map(
              eventTypeResponse,
            ),
          },
          200,
        ),
    )

    app.openapi(
      createRoute({
        ...route,
        middleware: callerWithBodyLimit(caller, EVENT_TYPE_BODY_LIMIT),
        method: 'post',
        path: '/api/v1/event-types',
        operationId: 'createEventType',
        summary: 'Create an event type (non-null recurrence requires recurring booking admission)',
        description:
          "Created in the organization the caller acts in and hosted by the caller: on the caller's personal page in a personal organization, on the team page in a team (owners and admins only).",
        request: {
          headers: ExpectedOrganizationHeaders,
          body: { content: json(EventTypeInput), required: true },
        },
        responses: {
          201: { description: 'The new event type', content: json(EventType) },
          ...errorResponses({
            400: `${invalid}; ${invalidRecurrence}`,
            403: teamsSessionForbidden,
            409: `${slugTaken}; ${microsoftTeamsUnavailable}; ${paymentSettingsUnavailable}; ${ORGANIZATION_CONTEXT_CHANGED}`,
          }),
        },
      }),
      async (c) =>
        c.json(
          eventTypeResponse(
            await createEventType(
              writeContext(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
              c.req.valid('json'),
            ),
          ),
          201,
        ),
    )

    app.openapi(
      createRoute({
        ...route,
        middleware: callerWithBodyLimit(caller, 1024),
        method: 'post',
        path: '/api/v1/event-types/{id}/duplicate',
        operationId: 'duplicateEventType',
        summary: 'Duplicate event type settings with a new booking link',
        description:
          'Copies configuration in the current organization with a unique -copy slug. Bookings, history, statistics, one-time links and round-robin activation are not copied. Requires the same permission as creation. Not idempotent; inspect the list after an uncertain response before retrying.',
        request: {
          params: IdParams,
          headers: ExpectedOrganizationHeaders,
          body: { content: json(z.strictObject({})), required: true },
        },
        responses: {
          201: { description: 'The copied event type', content: json(EventType) },
          ...errorResponses({
            400: invalid,
            403: teamsSessionForbidden,
            404: notFound,
            409: `${slugTaken}; ${microsoftTeamsUnavailable}; ${paymentSettingsUnavailable}; ${ORGANIZATION_CONTEXT_CHANGED}`,
          }),
        },
      }),
      async (c) =>
        c.json(
          await duplicateEventType(
            writeContext(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
            c.req.valid('param').id,
          ),
          201,
        ),
    )

    app.openapi(
      createRoute({
        ...route,
        method: 'get',
        path: '/api/v1/event-types/{id}',
        summary: 'An event type',
        request: { params: IdParams },
        responses: {
          200: { description: 'The event type', content: json(EventType) },
          ...errorResponses({ 404: notFound }),
        },
      }),
      async (c) =>
        c.json(
          eventTypeResponse(
            await getEventType(serviceContext(deps, c.var.principal), c.req.valid('param').id),
          ),
          200,
        ),
    )

    app.openapi(
      createRoute({
        ...route,
        middleware: callerWithBodyLimit(caller, EVENT_TYPE_BODY_LIMIT),
        method: 'patch',
        path: '/api/v1/event-types/{id}',
        operationId: 'updateEventType',
        summary: 'Change an event type (changed non-null recurrence requires admission)',
        description:
          'An unchanged legacy location preserves the complete option list. A changed legacy location edits a single unlabelled option in place; changing its kind allocates a new option id. Multiple or labelled options require an option-aware locations write and return location_options_conflict.',
        request: {
          params: IdParams,
          headers: ExpectedOrganizationHeaders,
          body: { content: json(EventTypeUpdate), required: true },
        },
        responses: {
          200: { description: 'The changed event type', content: json(EventType) },
          ...errorResponses({
            400: `${invalid}; ${invalidRecurrence}`,
            403: teamsSessionForbidden,
            404: notFound,
            409: `${slugTaken}; ${locationOptionsConflict}; ${microsoftTeamsUnavailable}; ${paymentSettingsUnavailable}; ${ORGANIZATION_CONTEXT_CHANGED}`,
          }),
        },
      }),
      async (c) =>
        c.json(
          eventTypeResponse(
            await updateEventType(
              writeContext(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
              c.req.valid('param').id,
              c.req.valid('json'),
            ),
          ),
          200,
        ),
    )

    app.openapi(
      createRoute({
        ...route,
        middleware: callerWithBodyLimit(caller, 1024),
        method: 'post',
        path: '/api/v1/event-types/{id}/round-robin/activate',
        operationId: 'activateRoundRobin',
        summary: 'Explicitly activate a team round-robin pool',
        description:
          'Validates the complete current verified host pool. Ordinary metadata saves and mode changes never activate it. Existing fairness sequence values are preserved.',
        request: {
          params: IdParams,
          headers: ExpectedOrganizationHeaders,
          body: { content: json(z.strictObject({})), required: true },
        },
        responses: {
          200: { description: 'The activated configuration', content: json(EventType) },
          ...errorResponses({
            400: invalid,
            403: forbidden,
            404: notFound,
            409: ORGANIZATION_CONTEXT_CHANGED,
          }),
        },
      }),
      async (c) =>
        c.json(
          eventTypeResponse(
            await activateRoundRobin(
              writeContext(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
              c.req.valid('param').id,
            ),
          ),
          200,
        ),
    )

    app.openapi(
      createRoute({
        ...route,
        method: 'delete',
        path: '/api/v1/event-types/{id}',
        operationId: 'deleteEventType',
        summary: 'Delete an event type',
        description:
          'It disappears from the API and its slug becomes free; past bookings keep pointing at it.',
        request: { params: IdParams, headers: ExpectedOrganizationHeaders },
        responses: {
          204: { description: 'Deleted' },
          ...errorResponses({ 403: forbidden, 404: notFound, 409: ORGANIZATION_CONTEXT_CHANGED }),
        },
      }),
      async (c) => {
        await deleteEventType(
          writeContext(c.var.principal, c.req.header(EXPECTED_ORGANIZATION_HEADER)),
          c.req.valid('param').id,
        )
        return c.body(null, 204)
      },
    )
  }
}
