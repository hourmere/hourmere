// Availability: public event pages, offered slots, and the mapping from the database to
// the availability engine (@hourmere/core). Every path that needs slots (the public page,
// creating and rescheduling bookings, later the MCP server) goes through
// buildAvailabilityInput, so they all see the same rules.
import {
  AVAILABILITY_REASON_CODES,
  type AvailabilityInput,
  AvailabilityInputError,
  type AvailabilityReason,
  type DateOverride,
  type EventPayment,
  type ExistingBooking,
  type ExplainAvailabilityInput,
  type ExplainedSlot,
  explainAvailability,
  getAvailableSlots,
  type InstantInterval,
  isPublicTeamSlug,
  isReservedName,
  resolveDurationMinutes,
  type Slot,
  type WeeklyHours,
} from '@hourmere/core'
import { publicAvatarImage } from '@hourmere/core/public-avatar'
import type { Database, Db, Json } from '@hourmere/db'
import { type Expression, type ExpressionBuilder, sql } from 'kysely'
import { jsonArrayFrom } from 'kysely/helpers/postgres'
import {
  getPublicBranding,
  getPublicBrandPrimaryColor,
  type PublicBranding,
  personalPagePublished,
  teamPagePublished,
} from './branding.ts'
import {
  automaticMeet,
  automaticZoom,
  eligibleMeetHosts,
  meetOrganizer,
  requireMeetDestination,
  requireZoomConnection,
  withLocationAvailability,
} from './conferences.ts'
import type { PublicContext, ServiceContext } from './context.ts'
import { DomainError } from './errors.ts'
import { eventFeatures, publicAdmission, publicEventAdmission } from './event-admission.ts'
import { assertCanExplainEventType } from './event-types.ts'
import { requireGroupSlotConferenceUsable } from './group-conferences.ts'
import { assertHosts, currentTeamHostMembership, hasValidHostShape } from './hosts.ts'
import { LOCATION_KINDS, type LocationKind } from './location-kinds.ts'
import {
  type LocationOption,
  type PublicLocationOption,
  publicLocationOptions,
  selectLocationOption,
} from './location-options.ts'
import { microsoftTeamsLocation, requireMicrosoftTeamsHost } from './microsoft-teams.ts'
import { type OneTimeBookingLinkPrefill, resolveOneTimeBookingLink } from './one-time-links.ts'
import { PAYMENT_HOLD_MINUTES } from './payment-provider.ts'
import { parseQuestions, type Question } from './questions.ts'
import { type EventRecurrence, publicEventRecurrence } from './recurring-event-settings.ts'
import { eligibleRoundRobinHosts } from './round-robin.ts'
import type { SuccessRedirect } from './success-redirect.ts'

/** Longest range one public slots request may cover. */
export const MAX_SLOT_RANGE_DAYS = 62

/**
 * Most candidate start times (bookable minutes / slot step) one public slots request may
 * make the engine check, so that 1-minute steps cannot keep a core busy. Only the part of
 * the range that can be booked counts (from now plus the minimum notice to the end of the
 * booking window): with a 30-minute step any 62 days fit, with a 1-minute step about 13
 * bookable days.
 */
export const MAX_SLOT_CANDIDATES = 20_000

// The engine accepts instants in years 0001–9999; nothing bookable lies near either end.
const LATEST_RANGE_END = Temporal.Instant.from('9999-12-01T00:00:00Z')

const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

/** RFC 3339 in UTC with milliseconds, e.g. `2026-10-15T09:30:00.000Z` (https://hourmere.com/docs/api-conventions). */
export function toIso(instant: Temporal.Instant): string {
  return instant.toString({ fractionalSecondDigits: 3 })
}

/** A timestamptz as node-postgres returns it. */
export function toInstant(date: Date): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(date.getTime())
}

const later = (a: Temporal.Instant, b: Temporal.Instant) =>
  Temporal.Instant.compare(a, b) >= 0 ? a : b
const earlier = (a: Temporal.Instant, b: Temporal.Instant) =>
  Temporal.Instant.compare(a, b) <= 0 ? a : b

// --- Locations (JSON column of event_types and bookings) ---------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export { LOCATION_KINDS, type LocationKind } from './location-kinds.ts'

/**
 * Where a meeting happens: `event_types.location` as configured, `bookings.location` as
 * resolved for one booking. Details (`number`, `address`, `url`) depend on the kind.
 */
export interface Location {
  kind: LocationKind
  [detail: string]: unknown
}

export function parseLocation(value: Json | null): Location | null {
  if (!isRecord(value) || !LOCATION_KINDS.includes(value.kind as LocationKind)) return null
  return value as Location
}

// --- Public event types ----------------------------------------------------------------

/** A bookable single-host event type, as the public page and booking path need it. */
export interface PublicEventTypeRecord {
  id: string
  organizationId: string
  listed: boolean
  /** The assigned host, or the owner on a personal page. */
  hostUserId: string
  hostUserIds: string[]
  eligibleHostUserIds: string[]
  successRedirect: SuccessRedirect | null
  waitlistEnabled: boolean
  zoomConnectionId?: string | null
  conferenceOrganizerUserId: string | null
  schedulingType: 'individual' | 'collective' | 'round_robin'
  hosts: { name: string; timeZone: string }[]
  handle: string
  slug: string
  title: string
  description: string | null
  durationMinutes: number
  allowedDurationsMinutes: number[]
  payment?: EventPayment | null
  recurrence?: Json | null
  recurrenceRevision: string
  /** Distance between candidate starts (the duration unless set). */
  slotStepMinutes: number
  configuredSlotStepMinutes: number | null
  minimumNoticeMinutes: number
  bookingWindowDays: number | null
  location: Location | null
  locations: LocationOption[] | null
  bookingMode?: 'individual' | 'group'
  groupCapacity?: number | null
  questions: Question[]
  allowGuests: boolean
  smsRemindersEnabled: boolean
  hostName: string
  hostImage?: string
  hostTimeZone: string
  team?: { name: string; slug: string }
}

/**
 * The handle as stored (lowercase), or undefined when no public page can have it: not a
 * handle, or a reserved name. A stored handle that became reserved after it was chosen is not
 * served, so nobody keeps a page at a path the app or the product now uses (/support, …).
 */
export function servedHandle(handle: string): string | undefined {
  const h = handle.toLowerCase()
  return HANDLE.test(h) && !isReservedName(h) ? h : undefined
}

interface PublicEventLookupOptions {
  lock?: boolean
  scimResourcesEnabled?: boolean | undefined
  /** Restrict an alias to its owner before checking host eligibility or plan admission. */
  organizationId?: string | undefined
  /** Discovery surfaces must not reveal unlisted events that accept direct bookings. */
  listedOnly?: boolean
  /** Unfiltered event settings are needed to authorize a receipt or a management operation. */
  deferAdmission?: boolean
}

/**
 * Finds the active, non-deleted personal event type at /{handle}/{slug}. The owner must
 * have a profile with a handle that is not reserved, and still belong to the event type's
 * organization.
 */
export async function findPublicEventType(
  db: Db,
  handle: string,
  slug: string,
  options: PublicEventLookupOptions = {},
): Promise<PublicEventTypeRecord | undefined> {
  const h = servedHandle(handle)
  const s = slug.toLowerCase()
  if (h === undefined || !SLUG.test(s)) return undefined
  const event = await findPersonalEventType(db, { handle: h, slug: s }, options)
  return !event || options.deferAdmission ? event : publicEventAdmission(db, event, !!options.lock)
}

async function findPersonalEventType(
  db: Db,
  identity: { handle: string; slug: string } | { id: string },
  options: PublicEventLookupOptions = {},
): Promise<PublicEventTypeRecord | undefined> {
  let query = db
    .selectFrom('profiles as p')
    .innerJoin('auth.user as u', 'u.id', 'p.user_id')
    .innerJoin('event_types as et', 'et.owner_user_id', 'p.user_id')
    .innerJoin('auth.member as m', (join) =>
      join.onRef('m.userId', '=', 'p.user_id').onRef('m.organizationId', '=', 'et.organization_id'),
    )
    .select([
      'et.id',
      'et.organization_id',
      'et.is_hidden',
      'et.slug',
      'et.title',
      'et.description',
      'et.duration_minutes',
      'et.allowed_durations_minutes',
      'et.payment',
      'et.recurrence',
      'et.recurrence_revision',
      'et.slot_step_minutes',
      'et.minimum_notice_minutes',
      'et.booking_window_days',
      'et.location',
      'et.locations',
      'et.booking_mode',
      'et.group_capacity',
      'et.zoom_connection_id',
      'et.questions',
      'et.allow_guests',
      'et.sms_reminders_enabled',
      'et.success_redirect',
      'et.waitlist_enabled',
      'p.user_id',
      'p.handle',
      'p.time_zone',
      'u.name',
      'u.image',
    ])
    .where(
      sql<boolean>`NOT EXISTS (SELECT FROM deletion_barriers WHERE scope='account' AND subject_id=p.user_id::text)`,
    )
    .where(
      sql<boolean>`NOT EXISTS (SELECT FROM deletion_barriers WHERE scope='organization' AND subject_id=et.organization_id::text)`,
    )
    .where('et.is_active', '=', true)
    .where('et.deleted_at', 'is', null)
  if (options.organizationId !== undefined)
    query = query.where('et.organization_id', '=', options.organizationId)
  if (options.listedOnly) query = query.where('et.is_hidden', '=', false)
  if ('id' in identity) query = query.where('et.id', '=', identity.id)
  else query = query.where('p.handle', '=', identity.handle).where('et.slug', '=', identity.slug)
  // Serialize host settings changes with approval of a new booking.
  if (options.lock) query = query.forShare('et')
  const row = await query.executeTakeFirst()
  if (!row) return undefined
  if ('id' in identity) {
    if (servedHandle(row.handle) === undefined) return undefined
    try {
      await assertHosts(
        db,
        row.organization_id,
        [row.user_id],
        options.lock,
        options.scimResourcesEnabled,
      )
    } catch (error) {
      if (error instanceof DomainError && error.code === 'invalid_hosts') return undefined
      throw error
    }
  }
  const image = publicAvatarImage(row.image)
  return {
    id: row.id,
    organizationId: row.organization_id,
    listed: !row.is_hidden,
    hostUserId: row.user_id,
    hostUserIds: [row.user_id],
    eligibleHostUserIds: [row.user_id],
    conferenceOrganizerUserId: null,
    zoomConnectionId: row.zoom_connection_id,
    schedulingType: 'individual',
    hosts: [{ name: row.name.trim() || row.handle, timeZone: row.time_zone }],
    handle: row.handle,
    slug: row.slug,
    title: row.title,
    description: row.description,
    durationMinutes: row.duration_minutes,
    allowedDurationsMinutes: row.allowed_durations_minutes,
    payment: row.payment as EventPayment | null,
    recurrence: row.recurrence,
    recurrenceRevision: row.recurrence_revision,
    slotStepMinutes: row.slot_step_minutes ?? row.duration_minutes,
    configuredSlotStepMinutes: row.slot_step_minutes,
    minimumNoticeMinutes: row.minimum_notice_minutes,
    bookingWindowDays: row.booking_window_days,
    location: parseLocation(row.location),
    locations: row.locations as LocationOption[] | null,
    bookingMode: row.booking_mode === 'group' ? 'group' : 'individual',
    groupCapacity: row.group_capacity,
    questions: parseQuestions(row.questions),
    allowGuests: row.allow_guests,
    smsRemindersEnabled: row.sms_reminders_enabled,
    successRedirect: row.success_redirect as unknown as SuccessRedirect | null,
    waitlistEnabled: row.waitlist_enabled,
    hostName: row.name.trim() || row.handle,
    ...(image && { hostImage: image }),
    hostTimeZone: row.time_zone,
  }
}

/**
 * A team link has its own namespace, /team/{teamSlug}/{slug}. The lookup keeps the
 * stored case for existing links. New team slugs are lowercase.
 * Team events require a supported scheduling mode and current eligible hosts.
 */
export async function findPublicTeamEventType(
  db: Db,
  teamSlug: string,
  slug: string,
  options: PublicEventLookupOptions = {},
): Promise<PublicEventTypeRecord | undefined> {
  const s = slug.toLowerCase()
  if (!isPublicTeamSlug(teamSlug) || !SLUG.test(s)) return undefined
  const event = await findTeamEventType(db, { teamSlug, slug: s }, options)
  return !event || options.deferAdmission ? event : publicEventAdmission(db, event, !!options.lock)
}

async function findTeamEventType(
  db: Db,
  identity: { teamSlug: string; slug: string } | { id: string },
  options: PublicEventLookupOptions & { explain?: boolean } = {},
): Promise<PublicEventTypeRecord | undefined> {
  let query = activeTeamEvents(db)
    .innerJoin('auth.organization as o', 'o.id', 'et.organization_id')
    .selectAll('et')
    .select(['o.slug as team_slug', 'o.name as team_name'])
    .where('o.id', 'not in', (eb) =>
      eb.selectFrom('personal_organizations').select('organization_id'),
    )
  if (options.organizationId !== undefined)
    query = query.where('et.organization_id', '=', options.organizationId)
  if (options.listedOnly) query = query.where('et.is_hidden', '=', false)
  if ('id' in identity) query = query.where('et.id', '=', identity.id)
  else query = query.where('o.slug', '=', identity.teamSlug).where('et.slug', '=', identity.slug)
  if (options.lock) query = query.forShare('et')
  const row = await query.executeTakeFirst()
  if (!row) return undefined
  const hosts = await db
    .selectFrom('event_type_hosts as h')
    .innerJoin('auth.user as u', 'u.id', 'h.user_id')
    .leftJoin('profiles as p', 'p.user_id', 'h.user_id')
    .leftJoin('schedules as sc', (join) =>
      join
        .onRef('sc.user_id', '=', 'h.user_id')
        .on((eb) =>
          eb.or([
            eb('sc.id', '=', eb.ref('h.schedule_id')),
            eb.and([eb('h.schedule_id', 'is', null), eb('sc.is_default', '=', true)]),
          ]),
        ),
    )
    .select([
      'h.user_id',
      'u.name',
      sql<string>`coalesce(p.time_zone, sc.time_zone, 'UTC')`.as('time_zone'),
    ])
    .where('h.event_type_id', '=', row.id)
    .orderBy('h.user_id')
    .limit(9)
    .execute()
  const hostUserIds = hosts.map((h) => h.user_id)
  if (!hasValidHostShape(row.scheduling_type, hostUserIds)) return undefined
  let eligibleHostUserIds = hostUserIds
  if (row.scheduling_type === 'round_robin') {
    eligibleHostUserIds = await eligibleRoundRobinHosts(
      db,
      row.organization_id,
      hostUserIds,
      options.lock,
      options.scimResourcesEnabled,
    )
    if (!eligibleHostUserIds.length && !options.explain) return undefined
    if (options.lock) {
      const current = await db
        .selectFrom('event_type_hosts')
        .select('user_id')
        .where('event_type_id', '=', row.id)
        .orderBy('user_id')
        .execute()
      if (current.map((host) => host.user_id).join() !== hostUserIds.join())
        throw new DomainError('conflict', 'booking_changed', 'The host pool changed; try again')
    }
  } else {
    try {
      await assertHosts(
        db,
        row.organization_id,
        hostUserIds,
        options.lock,
        options.scimResourcesEnabled,
      )
    } catch (error) {
      if (error instanceof DomainError && error.code === 'invalid_hosts') return undefined
      throw error
    }
  }
  const views = hosts.map((h) => ({ name: h.name.trim() || row.team_name, timeZone: h.time_zone }))
  return {
    id: row.id,
    organizationId: row.organization_id,
    listed: !row.is_hidden,
    hostUserId: hostUserIds[0] as string,
    hostUserIds,
    eligibleHostUserIds,
    conferenceOrganizerUserId: row.conference_organizer_user_id,
    zoomConnectionId: row.zoom_connection_id,
    schedulingType: row.scheduling_type as PublicEventTypeRecord['schedulingType'],
    hosts: views,
    handle: row.team_slug,
    slug: row.slug,
    title: row.title,
    description: row.description,
    durationMinutes: row.duration_minutes,
    allowedDurationsMinutes: row.allowed_durations_minutes,
    payment: row.payment as EventPayment | null,
    recurrence: row.recurrence,
    recurrenceRevision: row.recurrence_revision,
    slotStepMinutes: row.slot_step_minutes ?? row.duration_minutes,
    configuredSlotStepMinutes: row.slot_step_minutes,
    minimumNoticeMinutes: row.minimum_notice_minutes,
    bookingWindowDays: row.booking_window_days,
    location: parseLocation(row.location),
    locations: row.locations as LocationOption[] | null,
    bookingMode: row.booking_mode === 'group' ? 'group' : 'individual',
    groupCapacity: row.group_capacity,
    questions: parseQuestions(row.questions),
    allowGuests: row.allow_guests,
    smsRemindersEnabled: row.sms_reminders_enabled,
    successRedirect: row.success_redirect as unknown as SuccessRedirect | null,
    waitlistEnabled: row.waitlist_enabled,
    hostName:
      row.scheduling_type === 'round_robin' ? row.team_name : views.map((h) => h.name).join(', '),
    hostTimeZone: views[0]?.timeZone ?? 'UTC',
    team: { name: row.team_name, slug: row.team_slug },
  }
}

function activeTeamEvents(db: Db) {
  return db
    .selectFrom('event_types as et')
    .where('et.owner_user_id', 'is', null)
    .where(
      sql<boolean>`NOT EXISTS (SELECT FROM deletion_barriers WHERE scope='organization' AND subject_id=et.organization_id::text)`,
    )
    .where('et.is_active', '=', true)
    .where('et.deleted_at', 'is', null)
    .where((eb) =>
      eb.or([
        eb('et.scheduling_type', 'in', ['individual', 'collective']),
        eb.and([
          eb('et.scheduling_type', '=', 'round_robin'),
          eb.exists(
            eb
              .selectFrom('round_robin_state as rr')
              .select('rr.event_type_id')
              .whereRef('rr.event_type_id', '=', 'et.id')
              .where('rr.enabled', '=', true),
          ),
        ]),
      ]),
    )
}

/** Resolve by capability-bound identity, without requiring a public catalog address. */
export async function findOneTimeEventType(
  db: Db,
  eventTypeId: string,
  options: PublicEventLookupOptions = {},
): Promise<PublicEventTypeRecord | undefined> {
  const event = await db
    .selectFrom('event_types')
    .select('owner_user_id')
    .where('id', '=', eventTypeId)
    .executeTakeFirst()
  if (!event) return undefined
  const resolved =
    event.owner_user_id === null
      ? await findTeamEventType(db, { id: eventTypeId }, options)
      : await findPersonalEventType(db, { id: eventTypeId }, options)
  return !resolved || options.deferAdmission
    ? resolved
    : publicEventAdmission(db, resolved, !!options.lock)
}

/** Resolve a live booking path by event identity so a reused slug cannot redirect it. */
export async function findPublicBookingPath(
  db: Db,
  eventTypeId: string,
  scimResourcesEnabled: boolean,
) {
  const eventType = await findOneTimeEventType(db, eventTypeId, { scimResourcesEnabled })
  if (!eventType || !SLUG.test(eventType.slug)) return
  if (eventType.team && !isPublicTeamSlug(eventType.handle)) return
  return `${eventType.team ? '/team' : ''}/${encodeURIComponent(eventType.handle)}/${encodeURIComponent(eventType.slug)}`
}

/** Presentation only: no reusable personal or team booking address. */
export interface OneTimeEventType
  extends Omit<
    PublicEventType,
    'handle' | 'slug' | 'team' | 'allowEmbedParentRedirect' | 'recurrence'
  > {
  team?: { name: string }
}

export interface OneTimeBookingPage {
  eventType: OneTimeEventType
  prefill: OneTimeBookingLinkPrefill
}

export async function getOneTimeBookingPage(
  ctx: PublicContext,
  token: string | undefined,
): Promise<OneTimeBookingPage> {
  const link = await resolveOneTimeBookingLink(ctx, token)
  const eventType = await findOneTimeEventType(ctx.db, link.eventTypeId, {
    scimResourcesEnabled: ctx.scimResourcesEnabled,
  })
  if (!eventType || eventType.payment) throw new DomainError('not_found', 'one_time_link_not_found')
  const page = publicEventType(
    { ...eventType, waitlistEnabled: false },
    false,
    ctx.smsRemindersAvailable,
  )
  const branding = await getPublicBranding(ctx.db, eventType.organizationId)
  // Keep this projection explicit: additions to the reusable public page must not
  // silently expose an address or navigation capability to one-time recipients.
  return {
    eventType: {
      ...(branding && { branding }),
      hideAttribution: (await ctx.hideBookingAttribution?.(eventType.organizationId)) === true,
      title: page.title,
      description: page.description,
      durationMinutes: page.durationMinutes,
      ...(page.allowedDurationsMinutes && {
        allowedDurationsMinutes: page.allowedDurationsMinutes,
      }),
      location: page.location,
      locations: page.locations,
      questions: page.questions,
      allowGuests: page.allowGuests,
      smsRemindersEnabled: page.smsRemindersEnabled,
      host: page.host,
      ...(page.hosts && { hosts: page.hosts }),
      ...(page.schedulingType && { schedulingType: page.schedulingType }),
      ...(page.team && { team: { name: page.team.name } }),
    },
    prefill: link.prefill,
  }
}

export function eventTypeNotFound(): DomainError {
  return new DomainError('not_found', 'event_type_not_found', 'No such event type')
}

/** What a public booking page shows. Location details are only revealed once booked. */
export interface PublicEventType {
  hideAttribution: boolean
  payment?: EventPayment
  paymentAvailable?: boolean
  recurrence?: EventRecurrence
  branding?: PublicBranding
  handle: string
  slug: string
  title: string
  description: string | null
  durationMinutes: number
  /** Omitted for a single offered length to retain the original public response. */
  allowedDurationsMinutes?: number[]
  location: { kind: LocationKind } | null
  locations: PublicLocationOption[] | null
  questions: Question[]
  allowGuests: boolean
  smsRemindersEnabled: boolean
  waitlist?: { enabled: true }
  /** Only the saved parent-navigation opt-in; never the redirect target or parameters. */
  allowEmbedParentRedirect?: boolean
  host: { name: string; timeZone?: string; image?: string }
  /** Every required host, without private identities or availability. */
  hosts?: { name: string; timeZone: string }[]
  schedulingType?: 'round_robin'
  team?: { name: string; slug: string }
}

export async function getPublicEventType(
  ctx: PublicContext,
  { handle, slug }: { handle: string; slug: string },
): Promise<PublicEventType> {
  const event = await findPublicEventType(ctx.db, handle, slug, {
    scimResourcesEnabled: ctx.scimResourcesEnabled,
  })
  if (!event) throw eventTypeNotFound()
  const page = publicEventType(
    event,
    ctx.smtpConfigured,
    ctx.smsRemindersAvailable,
    ctx.paidCheckoutAvailable,
  )
  return publicEventMetadata(ctx, event, page)
}

export async function getPublicTeamEventType(
  ctx: PublicContext,
  { handle, slug }: { handle: string; slug: string },
): Promise<PublicEventType> {
  const event = await findPublicTeamEventType(ctx.db, handle, slug, {
    scimResourcesEnabled: ctx.scimResourcesEnabled,
  })
  if (!event) throw eventTypeNotFound()
  const page = publicEventType(event, ctx.smtpConfigured, ctx.smsRemindersAvailable)
  return publicEventMetadata(ctx, event, page)
}

async function publicEventMetadata(
  ctx: PublicContext,
  event: PublicEventTypeRecord,
  page: PublicEventType,
): Promise<PublicEventType> {
  const branding = await getPublicBranding(ctx.db, event.organizationId)
  const recurrence =
    event.bookingMode === 'group' || event.payment
      ? undefined
      : publicEventRecurrence(event.recurrence, ctx)
  return {
    ...page,
    hideAttribution: (await ctx.hideBookingAttribution?.(event.organizationId)) === true,
    ...(branding && { branding }),
    ...(recurrence && { recurrence }),
  }
}

/** Match public booking semantics, including hidden events accessible by direct link. */
export async function publicBookingOrganization(
  db: Db,
  bookingPath: string,
  scimResourcesEnabled: boolean,
) {
  return (await publicBookingTarget(db, bookingPath, scimResourcesEnabled))?.organizationId
}

/** Resolve a validated booking path without exposing event settings to the document renderer. */
export async function publicBookingTarget(
  db: Db,
  bookingPath: string,
  scimResourcesEnabled: boolean,
  organizationId?: string,
) {
  const [, first, second, third] = bookingPath.split('/')
  if (!first || !second) return
  const options = { scimResourcesEnabled, organizationId }
  const event =
    first === 'team' && third
      ? await findPublicTeamEventType(db, second, third, options)
      : await findPublicEventType(db, first, second, options)
  if (!event) return
  return {
    eventId: event.id,
    organizationId: event.organizationId,
    listed: event.listed,
    paid: !!event.payment,
  }
}

export interface PublicEventOgImage {
  title: string
  durationMinutes: number
  name: string
  primaryColor?: string
}

/** Share previews are a discovery surface, even for booking URLs that bypass the directory. */
export async function getPublicEventOgImage(
  db: Db,
  { kind, handle, slug }: { kind: 'personal' | 'team'; handle: string; slug: string },
  scimResourcesEnabled: boolean,
): Promise<PublicEventOgImage | undefined> {
  const find = kind === 'team' ? findPublicTeamEventType : findPublicEventType
  const event = await find(db, handle, slug, { listedOnly: true, scimResourcesEnabled })
  if (!event) return undefined
  const primaryColor = await getPublicBrandPrimaryColor(db, event.organizationId)
  return {
    title: event.title,
    durationMinutes: event.durationMinutes,
    name: event.team?.name ?? event.hostName,
    ...(primaryColor && { primaryColor }),
  }
}

function publicEventType(
  et: PublicEventTypeRecord | undefined,
  smtpConfigured = false,
  smsRemindersAvailable = false,
  paidCheckoutAvailable = false,
): PublicEventType {
  if (!et) throw eventTypeNotFound()
  return {
    hideAttribution: false,
    handle: et.handle,
    slug: et.slug,
    title: et.title,
    description: et.description,
    durationMinutes: et.durationMinutes,
    ...(et.payment && { payment: et.payment, paymentAvailable: paidCheckoutAvailable }),
    ...(et.allowedDurationsMinutes.length > 1 && {
      allowedDurationsMinutes: [...et.allowedDurationsMinutes].sort((a, b) => a - b),
    }),
    location: et.location && { kind: et.location.kind },
    locations: publicLocationOptions(et.locations),
    questions: et.questions,
    allowGuests: et.allowGuests,
    smsRemindersEnabled: smsRemindersAvailable && et.smsRemindersEnabled,
    ...(smtpConfigured &&
      !et.payment &&
      et.waitlistEnabled &&
      et.schedulingType === 'individual' &&
      et.hostUserIds.length === 1 &&
      et.eligibleHostUserIds.length === 1 && { waitlist: { enabled: true as const } }),
    ...(et.successRedirect?.allowEmbedParent === true && { allowEmbedParentRedirect: true }),
    host: {
      name: et.hostName,
      ...(et.hostImage && { image: et.hostImage }),
      ...(et.schedulingType !== 'round_robin' && { timeZone: et.hostTimeZone }),
    },
    ...(et.schedulingType === 'collective' && et.hosts.length > 1 && { hosts: et.hosts }),
    ...(et.schedulingType === 'round_robin' && { schedulingType: 'round_robin' as const }),
    ...(et.team && { team: et.team }),
  }
}

/** The event fields a public directory needs to render a booking link. */
export interface PublicDirectoryEvent {
  slug: string
  title: string
  description: string | null
  durationMinutes: number
  location: { kind: LocationKind } | null
}

/** One event type as the host's page (/{handle}) lists it. */
export interface PublicEventTypeSummary extends PublicDirectoryEvent {
  branding?: PublicBranding
  /** Team space name when the event belongs outside the host’s personal space. */
  organizationName?: string
}

/** The public team homepage identity and its listed events. */
export interface PublicTeam {
  hideAttribution: boolean
  team: { name: string; slug: string }
  eventTypes: PublicDirectoryEvent[]
}

const publicTeamNotFound = () =>
  new DomainError('not_found', 'team_not_found', 'No such team booking page')

export async function getPublicTeam(
  ctx: PublicContext,
  { handle }: { handle: string },
): Promise<PublicTeam> {
  const allowedIds = ctx.teamPublicHomeOrganizationIds
  if (!allowedIds?.length || !isPublicTeamSlug(handle)) throw publicTeamNotFound()

  // Read publication, listing and host eligibility from one snapshot. Hidden or deleted
  // events never enter the result, even when their direct link still resolves.
  const team = await ctx.db
    .selectFrom('auth.organization as o')
    .select(['o.id', 'o.name', 'o.slug'])
    .select((eb) =>
      jsonArrayFrom(
        activeTeamEvents(ctx.db)
          .select([
            'et.slug',
            'et.title',
            'et.description',
            'et.duration_minutes',
            'et.location',
            'et.scheduling_type',
            'et.booking_mode',
            'et.locations',
          ])
          .select((eb) =>
            jsonArrayFrom(
              eb
                .selectFrom('event_type_hosts as h')
                .innerJoin('auth.user as u', 'u.id', 'h.user_id')
                .select('h.user_id')
                .select((eb) =>
                  eb
                    .and([
                      eb('u.emailVerified', '=', true),
                      eb.exists(
                        currentTeamHostMembership(
                          ctx.db,
                          eb.ref('et.organization_id'),
                          ctx.scimResourcesEnabled,
                        )
                          .select('id')
                          .where('userId', '=', eb.ref('h.user_id')),
                      ),
                    ])
                    .as('eligible'),
                )
                .whereRef('h.event_type_id', '=', 'et.id')
                .limit(9),
            ).as('hosts'),
          )
          .where('et.organization_id', '=', eb.ref('o.id'))
          .where('et.is_hidden', '=', false)
          .orderBy('et.position')
          .orderBy('et.id'),
      ).as('events'),
    )
    .where('o.id', 'in', allowedIds)
    .where(
      sql<boolean>`NOT EXISTS (SELECT FROM deletion_barriers WHERE scope='organization' AND subject_id=o.id::text)`,
    )
    .where(teamPagePublished())
    .where('o.slug', '=', handle)
    .where('o.id', 'not in', (eb) =>
      eb.selectFrom('personal_organizations').select('organization_id'),
    )
    .executeTakeFirst()
  if (!team) throw publicTeamNotFound()
  const policy = await publicAdmission(ctx.db, team.id, false, 'team.publicHome')
  if (policy === false) throw publicTeamNotFound()

  return {
    hideAttribution: (await ctx.hideBookingAttribution?.(team.id)) === true,
    team: { name: team.name, slug: team.slug },
    eventTypes: team.events
      .filter((event) => {
        if (
          policy &&
          eventFeatures(event.scheduling_type, event.booking_mode, event.locations).some(
            (key) => !policy.features[key],
          )
        )
          return false
        if (
          !hasValidHostShape(
            event.scheduling_type,
            event.hosts.map((host) => host.user_id),
          )
        )
          return false
        return event.scheduling_type === 'round_robin'
          ? event.hosts.some((host) => host.eligible)
          : event.hosts.every((host) => host.eligible)
      })
      .map((event) => {
        const location = parseLocation(event.location)
        return {
          slug: event.slug,
          title: event.title,
          description: event.description,
          durationMinutes: event.duration_minutes,
          location: location && { kind: location.kind },
        }
      }),
  }
}

/** What the host's page at /{handle} shows: who they are and what can be booked. */
export interface PublicHost {
  hideAttribution: boolean
  branding?: PublicBranding
  handle: string
  host: { name: string; timeZone: string; image?: string }
  eventTypes: PublicEventTypeSummary[]
}

/**
 * The host at /{handle} and their listed, bookable personal event types (active, not hidden or deleted, in an
 * organization they still belong to), in the order they arranged them. `host_not_found` for
 * an unknown or reserved handle; a host with nothing to book has an empty list.
 */
export async function getPublicHost(
  ctx: PublicContext,
  { handle }: { handle: string },
): Promise<PublicHost> {
  const h = servedHandle(handle)
  const profile =
    h === undefined
      ? undefined
      : await ctx.db
          .selectFrom('profiles as p')
          .innerJoin('auth.user as u', 'u.id', 'p.user_id')
          .select(['p.user_id', 'p.handle', 'p.time_zone', 'u.name', 'u.image'])
          .where(
            sql<boolean>`NOT EXISTS (SELECT FROM deletion_barriers WHERE scope='account' AND subject_id=p.user_id::text)`,
          )
          .where(sql<boolean>`(${personalPagePublished('p.user_id')})`)
          .where('p.handle', '=', h)
          .executeTakeFirst()
  if (!profile) throw new DomainError('not_found', 'host_not_found', 'No such booking page')
  const personal = await ctx.db
    .selectFrom('personal_organizations')
    .select('organization_id')
    .where('user_id', '=', profile.user_id)
    .executeTakeFirst()
  const branding = personal ? await getPublicBranding(ctx.db, personal.organization_id) : undefined
  const image = publicAvatarImage(profile.image)
  const rows = await ctx.db
    .selectFrom('event_types as et')
    .innerJoin('auth.member as m', (join) =>
      join
        .onRef('m.organizationId', '=', 'et.organization_id')
        .on('m.userId', '=', profile.user_id),
    )
    .innerJoin('auth.organization as o', 'o.id', 'et.organization_id')
    .select([
      'et.slug',
      'et.title',
      'et.description',
      'et.duration_minutes',
      'et.location',
      'et.organization_id',
      'o.name as organization_name',
      'et.booking_mode',
      'et.locations',
    ])
    .where('et.owner_user_id', '=', profile.user_id)
    .where(
      sql<boolean>`NOT EXISTS (SELECT FROM deletion_barriers WHERE scope='organization' AND subject_id=et.organization_id::text)`,
    )
    .where('et.is_active', '=', true)
    .where('et.is_hidden', '=', false)
    .where('et.deleted_at', 'is', null)
    .orderBy('et.position')
    .orderBy('et.id')
    .execute()
  // Resolve each listed space once; never project branding from hidden or departed-owner types.
  const brands = new Map<string, PublicBranding | undefined>()
  if (personal) brands.set(personal.organization_id, branding)
  const policies = new Map<string, Awaited<ReturnType<typeof publicAdmission>>>()
  for (const row of rows) {
    if (!policies.has(row.organization_id))
      policies.set(row.organization_id, await publicAdmission(ctx.db, row.organization_id, false))
    if (!brands.has(row.organization_id))
      brands.set(row.organization_id, await getPublicBranding(ctx.db, row.organization_id))
  }
  return {
    ...(branding && { branding }),
    hideAttribution:
      !!personal && (await ctx.hideBookingAttribution?.(personal.organization_id)) === true,
    handle: profile.handle,
    host: {
      name: profile.name.trim() || profile.handle,
      timeZone: profile.time_zone,
      ...(image && { image }),
    },
    eventTypes: rows
      .filter((row) => {
        const policy = policies.get(row.organization_id)
        return (
          policy !== false &&
          (!policy ||
            eventFeatures('individual', row.booking_mode, row.locations).every(
              (key) => policy.features[key],
            ))
        )
      })
      .map((row) => {
        const location = parseLocation(row.location)
        const eventBranding = brands.get(row.organization_id)
        return {
          ...(eventBranding && { branding: eventBranding }),
          ...(row.organization_id !== personal?.organization_id && {
            organizationName: row.organization_name,
          }),
          slug: row.slug,
          title: row.title,
          description: row.description,
          durationMinutes: row.duration_minutes,
          location: location && { kind: location.kind },
        }
      }),
  }
}

export interface SlotView {
  start: string
  end: string
  /** Aggregate availability only; no attendee identity or occurrence capability. */
  seatsRemaining?: number
  capacity?: number
}

/**
 * Checks a public slots request's range before anything is looked up: `invalid_range` when
 * end is not after start, `range_too_long` beyond MAX_SLOT_RANGE_DAYS.
 */
export function checkSlotRange(start: Temporal.Instant, end: Temporal.Instant): void {
  if (Temporal.Instant.compare(end, start) <= 0) {
    throw new DomainError('invalid', 'invalid_range', 'end must be after start')
  }
  if (end.since(start).total('hours') > MAX_SLOT_RANGE_DAYS * 24) {
    throw new DomainError(
      'invalid',
      'range_too_long',
      `The range may span at most ${MAX_SLOT_RANGE_DAYS} days`,
    )
  }
}

/**
 * Whether [start, end] has a part that can still be booked under these rules (from now plus
 * the minimum notice to the end of the booking window). Throws `range_too_long` when that
 * part holds more than MAX_SLOT_CANDIDATES start times at the slot step.
 */
export function hasBookablePart(
  rules: {
    minimumNoticeMinutes: number
    bookingWindowDays: number | null
    slotStepMinutes: number
  },
  start: Temporal.Instant,
  end: Temporal.Instant,
  now: Temporal.Instant,
  hostCount = 1,
): boolean {
  // Nothing before now plus the minimum notice, nothing after the booking window (calendar
  // days in the host's zone, so one spare day here).
  const bookableStart = later(start, now.add({ minutes: rules.minimumNoticeMinutes }))
  const bookableEnd =
    rules.bookingWindowDays === null
      ? end
      : earlier(end, now.add({ hours: (rules.bookingWindowDays + 1) * 24 }))
  if (Temporal.Instant.compare(bookableEnd, bookableStart) <= 0) return false
  if (
    bookableEnd.since(bookableStart).total('minutes') / rules.slotStepMinutes >
    MAX_SLOT_CANDIDATES / hostCount
  ) {
    throw new DomainError(
      'invalid',
      'range_too_long',
      'This event type offers too many start times in that range; ask for a shorter one',
    )
  }
  return true
}

/**
 * The slots a public page offers in [start, end]. Throws `invalid_range` when end is not
 * after start, and `range_too_long` for more than MAX_SLOT_RANGE_DAYS or more than
 * MAX_SLOT_CANDIDATES candidate starts at the event type's step in the bookable part.
 */
export async function listPublicSlots(
  ctx: PublicContext,
  input: {
    handle: string
    slug: string
    start: Temporal.Instant
    end: Temporal.Instant
    durationMinutes?: number
    locationOptionId?: string
  },
): Promise<SlotView[]> {
  return publicSlots(ctx, input, findPublicEventType)
}

export async function listPublicTeamSlots(
  ctx: PublicContext,
  input: {
    handle: string
    slug: string
    start: Temporal.Instant
    end: Temporal.Instant
    durationMinutes?: number
    locationOptionId?: string
  },
): Promise<SlotView[]> {
  return publicSlots(ctx, input, findPublicTeamEventType)
}

async function publicSlots(
  ctx: PublicContext,
  input: {
    handle: string
    slug: string
    start: Temporal.Instant
    end: Temporal.Instant
    durationMinutes?: number
    locationOptionId?: string
  },
  resolve: typeof findPublicEventType,
): Promise<SlotView[]> {
  checkSlotRange(input.start, input.end)
  const et = await resolve(ctx.db, input.handle, input.slug, {
    scimResourcesEnabled: ctx.scimResourcesEnabled,
  })
  if (!et) throw eventTypeNotFound()
  return eventSlots(ctx, input, et)
}

export async function listOneTimeBookingSlots(
  ctx: PublicContext,
  input: {
    token: string
    start: Temporal.Instant
    end: Temporal.Instant
    durationMinutes?: number
    locationOptionId?: string
  },
): Promise<SlotView[]> {
  const link = await resolveOneTimeBookingLink(ctx, input.token)
  const et = await findOneTimeEventType(ctx.db, link.eventTypeId, {
    scimResourcesEnabled: ctx.scimResourcesEnabled,
  })
  if (!et || et.payment) throw new DomainError('not_found', 'one_time_link_not_found')
  checkSlotRange(input.start, input.end)
  return eventSlots(ctx, input, et)
}

/** Shared seats use the slot's configured default, never a per-invitee location or phone. */
export function selectBookableLocationOption(
  event: Pick<PublicEventTypeRecord, 'locations' | 'bookingMode'>,
  optionId?: string,
): LocationOption | null {
  const chosen = selectLocationOption(event.locations, optionId)
  if (
    event.bookingMode === 'group' &&
    (chosen?.id !== selectLocationOption(event.locations)?.id ||
      (chosen?.kind === 'phone' && 'askInvitee' in chosen))
  )
    throw new DomainError(
      'conflict',
      'location_unavailable',
      'Group seats share the configured location.',
    )
  return chosen
}

/**
 * Checks that the option a query would book is usable and returns the round-robin pool that
 * can host it; Meet narrows that pool to hosts with a Meet-capable destination.
 */
export async function requireLocationAvailability(
  ctx: Pick<PublicContext, 'db' | 'automaticMeet' | 'automaticZoom' | 'microsoftCalendarEnabled'>,
  et: PublicEventTypeRecord,
  optionId?: string,
): Promise<string[]> {
  const chosenOption = selectBookableLocationOption(et, optionId)
  return withLocationAvailability(et.locations, optionId, async () => {
    if (microsoftTeamsLocation(chosenOption)) {
      await requireMicrosoftTeamsHost(
        ctx.db,
        et.schedulingType,
        et.hostUserIds,
        et.id,
        ctx.microsoftCalendarEnabled,
      )
    }
    if (automaticZoom(chosenOption)) {
      if (et.schedulingType !== 'individual' || et.hostUserIds.length !== 1)
        throw new DomainError('conflict', 'automatic_zoom_host_policy')
      await requireZoomConnection(
        ctx.db,
        et.hostUserId,
        et.zoomConnectionId,
        ctx.automaticZoom,
        true,
      )
    }
    if (automaticMeet(chosenOption)) {
      if (et.schedulingType === 'round_robin')
        return eligibleMeetHosts(ctx.db, et.eligibleHostUserIds, et.id, ctx.automaticMeet)
      await requireMeetDestination(
        ctx.db,
        meetOrganizer(et.schedulingType, et.hostUserIds, et.conferenceOrganizerUserId) as string,
        et.id,
        ctx.automaticMeet,
      )
    }
    return et.eligibleHostUserIds
  })
}

export async function eventSlots(
  ctx: PublicContext,
  input: {
    start: Temporal.Instant
    end: Temporal.Instant
    durationMinutes?: number
    locationOptionId?: string
  },
  et: PublicEventTypeRecord,
): Promise<SlotView[]> {
  const durationMinutes = selectDurationMinutes(et, input.durationMinutes)
  const now = ctx.now()
  const start = et.payment
    ? later(input.start, now.add({ minutes: PAYMENT_HOLD_MINUTES }))
    : input.start
  if (et.payment && !ctx.paidCheckoutAvailable) return []
  if (et.bookingMode === 'group') return groupEventSlots(ctx, input, et, durationMinutes, now)
  const eligibleHostUserIds = await requireLocationAvailability(ctx, et, input.locationOptionId)
  // Without an explicit step, each selected duration supplies its own start grid.
  const rules = { ...et, slotStepMinutes: et.configuredSlotStepMinutes ?? durationMinutes }
  if (!hasBookablePart(rules, start, input.end, now, et.hostUserIds.length)) return []
  if (et.schedulingType === 'round_robin')
    return unionRoundRobinSlots(
      ctx.db,
      et.id,
      eligibleHostUserIds,
      start,
      input.end,
      now,
      durationMinutes,
    )
  return intersectSlots(
    ctx.db,
    et.id,
    et.hostUserIds,
    start,
    input.end,
    now,
    undefined,
    et.hostUserIds.length > 1,
    durationMinutes,
  )
}

/**
 * Existing occurrences already reserve the host and consume one booking-limit allowance.
 * Mirror admission's mailbox-independent snapshot checks; never query seat membership here.
 * New occurrences still pass the ordinary availability engine with all occupancy intact.
 */
async function groupEventSlots(
  ctx: PublicContext,
  input: { start: Temporal.Instant; end: Temporal.Instant; locationOptionId?: string },
  et: PublicEventTypeRecord,
  durationMinutes: number,
  now: Temporal.Instant,
): Promise<SlotView[]> {
  if (et.schedulingType !== 'individual' || et.hostUserIds.length !== 1 || !et.groupCapacity)
    return []
  const rules = { ...et, slotStepMinutes: et.configuredSlotStepMinutes ?? durationMinutes }
  if (!hasBookablePart(rules, input.start, input.end, now)) return []
  const occurrences = await ctx.db
    .selectFrom('group_slots')
    .selectAll()
    .where('original_event_type_id', '=', et.id)
    .where('state', 'in', ['open', 'host_cancelled'])
    .where('start_at', '>=', new Date(input.start.epochMilliseconds))
    .where('end_at', '<=', new Date(input.end.epochMilliseconds))
    .execute()
  const offered: SlotView[] = []
  for (const slot of occurrences) {
    const start = toInstant(slot.start_at)
    const end = toInstant(slot.end_at)
    const location = parseLocation(slot.location)
    if (
      slot.state !== 'open' ||
      slot.active_seats >= slot.capacity ||
      slot.host_user_id !== et.hostUserIds[0] ||
      end.since(start).total('minutes') !== durationMinutes ||
      Temporal.Instant.compare(start, now.add({ minutes: et.minimumNoticeMinutes })) < 0 ||
      (et.bookingWindowDays !== null &&
        Temporal.Instant.compare(
          start,
          now
            .toZonedDateTimeISO(slot.host_time_zone)
            .add({ days: et.bookingWindowDays })
            .toInstant(),
        ) > 0) ||
      (location?.kind === 'phone' && location.askInvitee === true) ||
      (input.locationOptionId !== undefined &&
        (slot.location_option as { id?: string } | null)?.id !== input.locationOptionId)
    )
      continue
    try {
      await requireGroupSlotConferenceUsable(ctx, ctx.db, slot)
    } catch (error) {
      if (
        error instanceof DomainError &&
        (error.code === 'slot_unavailable' || error.code === 'location_unavailable')
      )
        continue
      throw error
    }
    offered.push({
      start: toIso(start),
      end: toIso(end),
      seatsRemaining: slot.capacity - slot.active_seats,
      capacity: slot.capacity,
    })
  }
  let fresh: SlotView[] = []
  try {
    await requireLocationAvailability(ctx, et, input.locationOptionId)
    fresh = await intersectSlots(
      ctx.db,
      et.id,
      et.hostUserIds,
      input.start,
      input.end,
      now,
      undefined,
      false,
      durationMinutes,
    )
  } catch (error) {
    // Current logistics/calendar problems cannot invalidate an already reserved occurrence.
    // Preserve the original error when there is no usable occurrence to offer.
    if (!(error instanceof DomainError) || !offered.length) throw error
  }
  const occupied = new Set(
    occurrences.map((slot) => `${slot.start_at.toISOString()}/${slot.end_at.toISOString()}`),
  )
  for (const slot of fresh) {
    // Includes host-cancelled tuples: those cannot be recreated through public admission.
    if (occupied.has(`${slot.start}/${slot.end}`)) continue
    offered.push({ ...slot, seatsRemaining: et.groupCapacity, capacity: et.groupCapacity })
  }
  return offered.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))
}

// --- The database → engine mapping ------------------------------------------------------

/** Shared service validation for an explicit selected duration or the default. */
export function selectDurationMinutes(
  eventType: { durationMinutes: number; allowedDurationsMinutes?: readonly number[] },
  selected?: number,
): number {
  try {
    return resolveDurationMinutes(eventType, selected)
  } catch (error) {
    if (!(error instanceof AvailabilityInputError)) throw error
    throw new DomainError('invalid', 'invalid_duration', error.message)
  }
}

export interface AvailabilityQuery {
  /** The event type whose rules (duration, step, buffers, notice, window, limit) apply. */
  eventTypeId: string
  /** Explicit selected duration; omitted = default, or original when rescheduling. */
  durationMinutes?: number | undefined
  /** The host whose time is checked. */
  hostUserId: string
  /**
   * Slots must lie fully inside [rangeStart, rangeEnd]. buildAvailabilityInput passes the
   * range on unchanged, so it must meet the engine's contract (at most 400 days, years
   * 0001–9999); findSlots trims it to what can be booked first. Public callers cap it far
   * lower (MAX_SLOT_RANGE_DAYS).
   */
  rangeStart: Temporal.Instant
  rangeEnd: Temporal.Instant
  now: Temporal.Instant
  /** A booking that must not block, e.g. the one being rescheduled. */
  excludeBookingId?: string | undefined
  /** Exact slot generations omitted for a validated join or final-seat move. */
  excludeGroupSlotIds?: readonly string[] | undefined
  /** Collective snapshots always use each original host’s current default schedule. */
  useDefaultSchedule?: boolean | undefined
}

export interface CachedCalendarSync {
  status: string
  last_synced_at: Date | null
  sync_state: Json | null
  sync_error: string | null
  time_zone: string | null
}

/** Cache-only metadata guard; a supplied window also requires full snapshot coverage. */
export function assertCachedCalendarSync(
  calendars: readonly CachedCalendarSync[],
  now: Temporal.Instant,
  window?: { start: Temporal.Instant; end: Temporal.Instant },
): void {
  for (const calendar of calendars) {
    const unavailable = () =>
      new DomainError(
        'conflict',
        'calendar_sync_unavailable',
        'The host calendar is temporarily unavailable. Try again shortly.',
      )
    if (
      calendar.status !== 'active' ||
      calendar.sync_error ||
      !calendar.last_synced_at ||
      calendar.last_synced_at.getTime() > now.epochMilliseconds + 60_000 ||
      now.epochMilliseconds - calendar.last_synced_at.getTime() > 10 * 60_000
    )
      throw unavailable()
    const state = calendar.sync_state
    if (
      !state ||
      typeof state !== 'object' ||
      Array.isArray(state) ||
      state.version !== 2 ||
      state.timeZone !== calendar.time_zone ||
      typeof state.start !== 'string' ||
      typeof state.end !== 'string'
    )
      throw unavailable()
    try {
      const start = Temporal.Instant.from(state.start)
      const end = Temporal.Instant.from(state.end)
      if (
        Temporal.Instant.compare(start, end) >= 0 ||
        (window &&
          (Temporal.Instant.compare(start, window.start) > 0 ||
            Temporal.Instant.compare(end, window.end) < 0))
      )
        throw unavailable()
    } catch {
      throw unavailable()
    }
  }
}

/**
 * Builds the availability engine's input for one host and event type from the database:
 *
 * - schedule: the host's schedule for this event type (`event_type_hosts.schedule_id`), or
 *   the host's default schedule; with neither, there is nothing to offer (`undefined`).
 *   Date overrides near the range are included.
 * - busy: intervals mirrored from the host's calendars that have `check_conflicts` on,
 *   clipped to the window around the range (so unbounded and infinite ones work), except
 *   the calendar event mirrored from `excludeBookingId` itself. All-day dates expand at
 *   local day boundaries in the schedule being evaluated, independently of calendar zone.
 * - bookings: the host's active bookings (`booking_hosts.active`, in any organization),
 *   each with the buffers of its own event type (0 when it has none). Bookings of this
 *   event type are passed as `bookings`, so they count toward the daily, weekly and
 *   monthly limits. Complete local weeks/months are loaded when those limits are set;
 *   bookings of other event types block the same time (widened by their own buffers) but
 *   are passed as busy time, so booking limits count this event type only.
 * - eventType: the rules of the event type.
 *
 * Works on a transaction too. Throws `event_type_not_found` for an unknown event type.
 */
export async function buildAvailabilityInput(
  db: Db,
  query: AvailabilityQuery,
): Promise<AvailabilityInput | undefined> {
  return buildAvailabilityInputForMode(db, query, false)
}

/** Explanation-only provenance stays out of the default engine input and query plan. */
async function buildAvailabilityInputForMode(
  db: Db,
  query: AvailabilityQuery,
  explain: boolean,
): Promise<ExplainAvailabilityInput | undefined> {
  const { eventTypeId, hostUserId, rangeStart, rangeEnd, now, excludeBookingId } = query
  const eventType = await db
    .selectFrom('event_types as et')
    .leftJoin('event_type_hosts as h', (join) =>
      join.onRef('h.event_type_id', '=', 'et.id').on('h.user_id', '=', hostUserId),
    )
    .select([
      'et.duration_minutes',
      'et.allowed_durations_minutes',
      'et.slot_step_minutes',
      'et.buffer_before_minutes',
      'et.buffer_after_minutes',
      'et.minimum_notice_minutes',
      'et.booking_window_days',
      'et.max_bookings_per_day',
      'et.max_bookings_per_week',
      'et.max_bookings_per_month',
      'h.schedule_id',
    ])
    .where('et.id', '=', eventTypeId)
    .executeTakeFirst()
  if (!eventType) throw eventTypeNotFound()
  let durationMinutes: number
  if (excludeBookingId !== undefined && query.durationMinutes === undefined) {
    const original = await db
      .selectFrom('bookings')
      .select(['start_at', 'end_at'])
      .where('id', '=', excludeBookingId)
      .where('event_type_id', '=', eventTypeId)
      .executeTakeFirstOrThrow()
    durationMinutes = toInstant(original.end_at)
      .since(toInstant(original.start_at))
      .total('minutes')
  } else if (explain && query.durationMinutes !== undefined) {
    durationMinutes = query.durationMinutes
    if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440)
      throw new DomainError('invalid', 'invalid_duration', 'Duration must be 1–1440 whole minutes')
  } else {
    durationMinutes = selectDurationMinutes(
      {
        durationMinutes: eventType.duration_minutes,
        allowedDurationsMinutes: eventType.allowed_durations_minutes,
      },
      query.durationMinutes,
    )
  }

  const scheduleId = query.useDefaultSchedule ? null : eventType.schedule_id
  const schedule = await db
    .selectFrom('schedules')
    .select(['id', 'time_zone', 'weekly_hours'])
    .where('user_id', '=', hostUserId)
    .$if(scheduleId !== null, (q) => q.where('id', '=', scheduleId as string))
    .$if(scheduleId === null, (q) => q.where('is_default', '=', true))
    .executeTakeFirst()
  if (!schedule && !explain) return undefined
  const timeZone = schedule?.time_zone ?? 'UTC'

  // Wide enough for anything that can affect a slot in the range: the engine visits one
  // extra local day on each side (UTC offsets stay within ±14 hours), and a booking's
  // buffers plus the new slot's reach at most 2 × 1440 minutes.
  const window = availabilityFactWindow({ start: rangeStart, end: rangeEnd })
  // Limit counts must see starts anywhere in the target local period, even for a
  // single-slot transaction check. Keep calendar synchronization and other-event busy
  // time on the original short window; only this event type needs complete periods.
  // Like the engine, include one local date on each side for zones that have moved
  // backwards across midnight. Calendar arithmetic preserves DST and month lengths.
  const firstDate = rangeStart.toZonedDateTimeISO(timeZone).toPlainDate().subtract({ days: 1 })
  const lastDate = rangeEnd.toZonedDateTimeISO(timeZone).toPlainDate().add({ days: 1 })
  const periodWindows: { start: Temporal.Instant; end: Temporal.Instant }[] = []
  if (eventType.max_bookings_per_week !== null) {
    periodWindows.push({
      start: firstDate
        .subtract({ days: firstDate.dayOfWeek - 1 })
        .toZonedDateTime(timeZone)
        .toInstant(),
      end: lastDate
        .add({ days: 8 - lastDate.dayOfWeek })
        .toZonedDateTime(timeZone)
        .toInstant(),
    })
  }
  if (eventType.max_bookings_per_month !== null) {
    periodWindows.push({
      start: firstDate.with({ day: 1 }).toZonedDateTime(timeZone).toInstant(),
      end: lastDate.with({ day: 1 }).add({ months: 1 }).toZonedDateTime(timeZone).toInstant(),
    })
  }
  const bookingWindow = periodWindows.reduce(
    (bounds, period) => ({
      // A rollback just after midnight can revisit the preceding period after
      // its nominal end (St_Johns, November 2009). Include the full possible
      // 24-hour offset change; the engine's local keys discard extra starts.
      start: earlier(bounds.start, period.start.subtract({ hours: 24 })),
      end: later(bounds.end, period.end.add({ hours: 24 })),
    }),
    window,
  )
  const syncedCalendars = await cachedConflictCalendars(db)
    .where('cc.user_id', '=', hostUserId)
    .execute()
  assertCachedCalendarSync(syncedCalendars, now, window)
  const windowRange = factWindowRange(window)
  const windowDates = {
    start: boundedDate(window.start, timeZone),
    end: boundedDate(window.end, timeZone),
  }
  const hostBookings = activeHostBookings(db)
    .where('bh.user_id', '=', hostUserId)
    .$if(excludeBookingId !== undefined, (q) => q.where('b.id', '<>', excludeBookingId as string))

  // A slot owns one occupancy regardless of the number of seats. Its immutable buffers
  // survive event edits, and complete local periods use the same window as normal rows.
  const groupBookings = (expression: ExpressionBuilder<Database, never>) =>
    activeGroupBookings(expression)
      .where('gh.user_id', '=', hostUserId)
      .$if(!!query.excludeGroupSlotIds?.length, (q) =>
        q.where('gs.id', 'not in', query.excludeGroupSlotIds as readonly string[]),
      )
      .where((eb) =>
        eb.or([
          eb('gh.period', '&&', windowRange(eb)),
          ...(periodWindows.length > 0
            ? [
                eb.and([
                  eb('gs.event_type_id', '=', eventTypeId),
                  eb('gs.start_at', '>=', new Date(bookingWindow.start.epochMilliseconds)),
                  eb('gs.start_at', '<', new Date(bookingWindow.end.epochMilliseconds)),
                ]),
              ]
            : []),
        ]),
      )

  const [overrides, busy, bookings] = await Promise.all([
    schedule
      ? db
          .selectFrom('schedule_overrides')
          .select(['date', 'intervals'])
          .where('schedule_id', '=', schedule.id)
          .where('date', '>=', boundedDate(window.start))
          .where('date', '<=', boundedDate(window.end))
          .orderBy('date')
          .execute()
      : Promise.resolve([]),
    calendarBusyFacts(db, window)
      .where('cc.user_id', '=', hostUserId)
      .where((eb) =>
        eb.or([
          eb('cb.period', '&&', windowRange(eb)),
          eb.and([
            eb('cb.all_day_start', '<=', windowDates.end),
            eb('cb.all_day_end', '>', windowDates.start),
          ]),
        ]),
      )
      // Slot identity, never interval/title, identifies the shared provider copy. A
      // second connection to the same Google calendar has the same external identity.
      .$if(!!query.excludeGroupSlotIds?.length, (q) =>
        q.where(sql<boolean>`NOT EXISTS (
          SELECT 1 FROM group_slot_calendar_events gsce
          JOIN calendars wc ON wc.id=gsce.calendar_id
          JOIN calendar_connections wcc ON wcc.id=wc.connection_id
          WHERE gsce.group_slot_id IN (${sql.join(query.excludeGroupSlotIds ?? [])})
            AND gsce.external_event_id=cb.external_event_id
            AND (gsce.calendar_id=cb.calendar_id OR (
              cc.provider='google' AND wcc.provider='google'
              AND wcc.user_id=${hostUserId}::uuid AND wc.external_id=c.external_id
            ))
        )`),
      )
      // The moved booking's own event in the host's calendar must not block its new time.
      .$if(excludeBookingId !== undefined, (q) =>
        q.where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('booking_calendar_events as bce')
                .innerJoin(
                  'calendars as written_calendar',
                  'written_calendar.id',
                  'bce.calendar_id',
                )
                .innerJoin(
                  'calendar_connections as written_connection',
                  'written_connection.id',
                  'written_calendar.connection_id',
                )
                .select('bce.booking_id')
                .where(sql<boolean>`bce.booking_id IN (
                  WITH RECURSIVE ancestors(id,rescheduled_from_id) AS (
                    SELECT id,rescheduled_from_id FROM bookings WHERE id=${excludeBookingId as string}::uuid
                    UNION ALL SELECT b.id,b.rescheduled_from_id FROM bookings b JOIN ancestors a ON b.id=a.rescheduled_from_id
                  ) CYCLE id SET is_cycle USING path SELECT id FROM ancestors WHERE NOT is_cycle
                )`)
                .where(({ or, and, eb }) =>
                  or([
                    eb('bce.calendar_id', '=', eb.ref('cb.calendar_id')),
                    and([
                      eb('cc.provider', '=', 'google'),
                      eb('written_connection.provider', '=', 'google'),
                      eb('written_connection.user_id', '=', hostUserId),
                      eb('written_calendar.external_id', '=', eb.ref('c.external_id')),
                    ]),
                  ]),
                )
                .whereRef('bce.external_event_id', '=', 'cb.external_event_id'),
            ),
          ),
        ),
      )
      .execute(),
    hostBookings
      .where((eb) => eb('bh.period', '&&', windowRange(eb)))
      // Keep the overlap GiST and event-type/start indexes usable in separate branches.
      // Unlimited types need only the short window. Exclude its rows from the complete
      // period branch so UNION ALL cannot count a booking twice.
      .$if(periodWindows.length > 0, (q) =>
        q.unionAll(
          hostBookings
            .where('b.event_type_id', '=', eventTypeId)
            .where('b.start_at', '>=', new Date(bookingWindow.start.epochMilliseconds))
            .where('b.start_at', '<', new Date(bookingWindow.end.epochMilliseconds))
            .where((eb) => eb.not(eb('bh.period', '&&', windowRange(eb)))),
        ),
      )
      .unionAll(groupBookings)
      .execute(),
  ])

  const busyIntervals = calendarBusyIntervals(busy, timeZone, window)
  const ownBookings: ExistingBooking[] = []
  const blockingBookings: ExistingBooking[] | undefined = explain ? [] : undefined
  for (const row of bookings) {
    const booking = bookingFact(row)
    if (row.event_type_id === eventTypeId) {
      ownBookings.push(booking)
    } else if (blockingBookings) {
      blockingBookings.push(booking)
    } else {
      busyIntervals.push(bufferedBookingInterval(booking))
    }
  }

  return {
    schedule: availabilitySchedule(timeZone, schedule?.weekly_hours ?? {}, overrides),
    eventType: availabilityRules(
      eventType,
      explain ? eventType.duration_minutes : durationMinutes,
      explain,
    ),
    ...(explain && { durationMinutes, blockingBookings }),
    busy: busyIntervals,
    bookings: ownBookings,
    rangeStart,
    rangeEnd,
    now,
  }
}

export function availabilityFactWindow({ start, end }: InstantInterval): InstantInterval {
  return { start: start.subtract({ hours: 72 }), end: end.add({ hours: 72 }) }
}

export function factWindowRange(window: InstantInterval) {
  return <DB, TB extends keyof DB>(eb: ExpressionBuilder<DB, TB>) =>
    eb.fn<string>('tstzrange', [eb.val(window.start.toString()), eb.val(window.end.toString())])
}

export const CACHED_CONFLICT_PROVIDERS: readonly string[] = ['google', 'caldav', 'microsoft']

export function cachedConflictCalendars(db: Db) {
  return db
    .selectFrom('calendars as c')
    .innerJoin('calendar_connections as cc', 'cc.id', 'c.connection_id')
    .select(['cc.status', 'c.last_synced_at', 'c.sync_state', 'c.sync_error', 'c.time_zone'])
    .where('cc.provider', 'in', CACHED_CONFLICT_PROVIDERS)
    .where('c.check_conflicts', '=', true)
}

// Postgres keeps microseconds, node-postgres Dates milliseconds: round blocked time out.
function floorMs<DB, TB extends keyof DB>(
  eb: ExpressionBuilder<DB, TB>,
  instant: Expression<unknown>,
) {
  return eb.fn<Date>('date_trunc', [eb.val('milliseconds'), instant])
}

function ceilMs<DB, TB extends keyof DB>(
  eb: ExpressionBuilder<DB, TB>,
  instant: Expression<unknown>,
) {
  return eb.fn<Date>('date_trunc', [
    eb.val('milliseconds'),
    sql`${instant} + interval '999 microseconds'`,
  ])
}

export function calendarBusyFacts(db: Db, window: InstantInterval) {
  const range = factWindowRange(window)
  return (
    db
      .selectFrom('calendar_busy as cb')
      .innerJoin('calendars as c', 'c.id', 'cb.calendar_id')
      .innerJoin('calendar_connections as cc', 'cc.id', 'c.connection_id')
      // PostgreSQL clips unbounded/infinite endpoints before they become JavaScript Dates.
      .select((eb) => {
        const clipped = eb('cb.period', '*', range(eb))
        return [
          floorMs(eb, eb.fn('lower', [clipped])).as('start'),
          ceilMs(eb, eb.fn('upper', [clipped])).as('end'),
          'cb.all_day_start',
          'cb.all_day_end',
        ]
      })
      .where('c.check_conflicts', '=', true)
  )
}

export function occupyingHostBookings(db: Db) {
  return db
    .selectFrom('booking_hosts as bh')
    .innerJoin('bookings as b', 'b.id', 'bh.booking_id')
    .where('bh.active', '=', true)
    .where((eb) =>
      eb.or([
        eb('b.status', '!=', 'pending_payment'),
        eb('b.payment_hold_expires_at', '>', sql<Date>`clock_timestamp()`),
      ]),
    )
}

export function activeHostBookings(db: Db) {
  return occupyingHostBookings(db)
    .leftJoin('event_types as bet', 'bet.id', 'b.event_type_id')
    .select((eb) => [
      floorMs(eb, eb.ref('b.start_at')).as('start_at'),
      ceilMs(eb, eb.ref('b.end_at')).as('end_at'),
      'b.event_type_id',
      'bet.buffer_before_minutes',
      'bet.buffer_after_minutes',
    ])
}

type GroupBookingSource = Pick<ExpressionBuilder<Database, never>, 'selectFrom'>

export function occupyingGroupBookings(db: GroupBookingSource) {
  return db
    .selectFrom('booking_hosts as gh')
    .innerJoin('group_slots as gs', 'gs.id', 'gh.group_slot_id')
    .where('gh.active', '=', true)
}

export function activeGroupBookings(db: GroupBookingSource) {
  return occupyingGroupBookings(db).select((eb) => [
    floorMs(eb, eb.ref('gs.start_at')).as('start_at'),
    ceilMs(eb, eb.ref('gs.end_at')).as('end_at'),
    'gs.event_type_id',
    'gs.buffer_before_minutes',
    'gs.buffer_after_minutes',
  ])
}

type CalendarBusyFact = {
  start: Date
  end: Date
  all_day_start: string | null
  all_day_end: string | null
}

export function calendarBusyIntervals(
  busy: readonly CalendarBusyFact[],
  timeZone: string,
  window: InstantInterval,
): InstantInterval[] {
  return (
    busy
      .map((row) => {
        if (row.all_day_start !== null && row.all_day_end !== null) {
          // A local day can span 23 or 25 hours across DST.
          const start = Temporal.PlainDate.from(row.all_day_start)
            .toZonedDateTime(timeZone)
            .toInstant()
          const end = Temporal.PlainDate.from(row.all_day_end).toZonedDateTime(timeZone).toInstant()
          return { start: later(start, window.start), end: earlier(end, window.end) }
        }
        return { start: toInstant(row.start), end: toInstant(row.end) }
      })
      // The engine refuses empty intervals, including a local date skipped by a zone change.
      .filter((i) => Temporal.Instant.compare(i.end, i.start) > 0)
  )
}

type BookingFact = {
  start_at: Date
  end_at: Date
  buffer_before_minutes: number | null
  buffer_after_minutes: number | null
}

export function bookingFact(row: BookingFact): Required<ExistingBooking> {
  return {
    start: toInstant(row.start_at),
    end: toInstant(row.end_at),
    bufferBeforeMinutes: row.buffer_before_minutes ?? 0,
    bufferAfterMinutes: row.buffer_after_minutes ?? 0,
  }
}

function bufferedBookingInterval(booking: Required<ExistingBooking>): InstantInterval {
  return {
    start: booking.start.subtract({ minutes: booking.bufferBeforeMinutes }),
    end: booking.end.add({ minutes: booking.bufferAfterMinutes }),
  }
}

export function availabilitySchedule(
  timeZone: string,
  weeklyHours: Json,
  overrides: readonly { date: string; intervals: Json }[],
): AvailabilityInput['schedule'] {
  return {
    timeZone,
    // Validated by the owner-side API when stored, and again by the engine.
    weeklyHours: weeklyHours as WeeklyHours,
    dateOverrides: overrides.map(
      (o): DateOverride => ({
        date: o.date,
        intervals: o.intervals as unknown as DateOverride['intervals'],
      }),
    ),
  }
}

type AvailabilityRulesFact = {
  allowed_durations_minutes: number[]
  slot_step_minutes: number | null
  buffer_before_minutes: number
  buffer_after_minutes: number
  minimum_notice_minutes: number
  max_bookings_per_day: number | null
  max_bookings_per_week: number | null
  max_bookings_per_month: number | null
  booking_window_days: number | null
}

export function availabilityRules(
  eventType: AvailabilityRulesFact,
  durationMinutes: number,
  explain = false,
): AvailabilityInput['eventType'] {
  return {
    durationMinutes,
    ...(explain && { allowedDurationsMinutes: eventType.allowed_durations_minutes }),
    slotStepMinutes: eventType.slot_step_minutes ?? undefined,
    bufferBeforeMinutes: eventType.buffer_before_minutes,
    bufferAfterMinutes: eventType.buffer_after_minutes,
    minimumNoticeMinutes: eventType.minimum_notice_minutes,
    maxBookingsPerDay: eventType.max_bookings_per_day ?? undefined,
    maxBookingsPerWeek: eventType.max_bookings_per_week ?? undefined,
    maxBookingsPerMonth: eventType.max_bookings_per_month ?? undefined,
    bookingWindowDays: eventType.booking_window_days ?? undefined,
  }
}

/** A window's date, kept inside the years Postgres and the engine accept. */
export function boundedDate(instant: Temporal.Instant, timeZone = 'UTC'): string {
  const date = instant.toZonedDateTimeISO(timeZone).toPlainDate()
  if (date.year < 1) return '0001-01-01'
  if (date.year > 9999) return '9999-12-31'
  return date.toString()
}

/**
 * The slots one host offers for an event type in [rangeStart, rangeEnd], computed from the
 * database by the engine. The range is first trimmed to what can still be booked (nothing
 * before `now`); an empty range or a host without a schedule offers nothing.
 */
export async function findSlots(db: Db, query: AvailabilityQuery): Promise<Slot[]> {
  const rangeStart = later(query.rangeStart, query.now)
  const rangeEnd = earlier(query.rangeEnd, LATEST_RANGE_END)
  if (Temporal.Instant.compare(rangeEnd, rangeStart) <= 0) return []
  const input = await buildAvailabilityInput(db, { ...query, rangeStart, rangeEnd })
  return input ? getAvailableSlots(input) : []
}

/** Full interval intersection; all hosts share the public candidate budget. */
export async function intersectSlots(
  db: Db,
  eventTypeId: string,
  hostUserIds: readonly string[],
  rangeStart: Temporal.Instant,
  rangeEnd: Temporal.Instant,
  now: Temporal.Instant,
  excludeBookingId?: string,
  useDefaultSchedule = hostUserIds.length > 1,
  durationMinutes?: number,
): Promise<SlotView[]> {
  let offered: SlotView[] | undefined
  for (const hostUserId of hostUserIds) {
    const slots = await findSlots(db, {
      eventTypeId,
      hostUserId,
      rangeStart,
      rangeEnd,
      now,
      excludeBookingId,
      useDefaultSchedule,
      durationMinutes,
    })
    const views = slots.map((s) => ({ start: toIso(s.start), end: toIso(s.end) }))
    if (offered === undefined) offered = views
    else {
      const keys = new Set(views.map((v) => `${v.start}/${v.end}`))
      offered = offered.filter((v) => keys.has(`${v.start}/${v.end}`))
    }
  }
  return offered ?? []
}

/** Only known stale-calendar failures degrade one pool member; every other error propagates. */
export async function unionRoundRobinSlots(
  db: Db,
  eventTypeId: string,
  userIds: readonly string[],
  rangeStart: Temporal.Instant,
  rangeEnd: Temporal.Instant,
  now: Temporal.Instant,
  durationMinutes?: number,
): Promise<SlotView[]> {
  const offered = new Map<string, SlotView>()
  let stale = false
  for (const hostUserId of userIds) {
    try {
      const slots = await findSlots(db, {
        eventTypeId,
        hostUserId,
        rangeStart,
        rangeEnd,
        now,
        useDefaultSchedule: true,
        durationMinutes,
      })
      for (const slot of slots) {
        const view = { start: toIso(slot.start), end: toIso(slot.end) }
        offered.set(`${view.start}/${view.end}`, view)
      }
    } catch (error) {
      if (!(error instanceof DomainError) || error.code !== 'calendar_sync_unavailable') throw error
      stale = true
    }
  }
  if (!offered.size && stale)
    throw new DomainError(
      'conflict',
      'calendar_sync_unavailable',
      'The host calendars are temporarily unavailable. Try again shortly.',
    )
  return [...offered.values()].sort(
    (a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end),
  )
}

/** Engine-only diagnostics. Transports must preserve this explicit safe projection. */
export interface ExplainEventAvailabilityQuery {
  eventTypeId: string
  rangeStart: Temporal.Instant
  rangeEnd: Temporal.Instant
  durationMinutes?: number
}

/**
 * Explains availability only to event-type managers; unauthorized callers see not_found.
 * Team host identities require the same current, verified management permission as writes.
 * Calendar readiness errors remain errors, matching normal availability; stale round-robin
 * members are omitted only when another member can actually offer a slot in the range.
 */
export async function explainEventAvailability(
  ctx: ServiceContext,
  query: ExplainEventAvailabilityQuery,
): Promise<ExplainedSlot[]> {
  await assertCanExplainEventType(ctx, query.eventTypeId)
  checkSlotRange(query.rangeStart, query.rangeEnd)
  if (Temporal.Instant.compare(query.rangeEnd, LATEST_RANGE_END) > 0)
    throw new DomainError(
      'invalid',
      'invalid_range',
      'The explanation range ends too far in the future',
    )
  const identity = await ctx.db
    .selectFrom('event_types')
    .select(['owner_user_id', 'organization_id'])
    .where('id', '=', query.eventTypeId)
    .executeTakeFirst()
  if (!identity) throw eventTypeNotFound()
  const et =
    identity.owner_user_id === null
      ? await findTeamEventType(
          ctx.db,
          { id: query.eventTypeId },
          { explain: true, scimResourcesEnabled: ctx.scimResourcesEnabled },
        )
      : await findPersonalEventType(
          ctx.db,
          { id: query.eventTypeId },
          { scimResourcesEnabled: ctx.scimResourcesEnabled },
        )
  if (!et) throw eventTypeNotFound()
  const durationMinutes = query.durationMinutes ?? et.durationMinutes
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440)
    throw new DomainError('invalid', 'invalid_duration', 'Duration must be 1–1440 whole minutes')
  const step = et.configuredSlotStepMinutes ?? durationMinutes
  // Explain visits the entire range, including past/notice/window exclusions, and both
  // the diagnostic day grid and each host's normal working-interval grids.
  if (
    (query.rangeEnd.since(query.rangeStart).total('minutes') / step) * et.hostUserIds.length * 2 >
    MAX_SLOT_CANDIDATES
  )
    throw new DomainError('invalid', 'range_too_long', 'Ask for a shorter explanation range')
  const now = ctx.now()
  // Diagnostics describe the same default option and host pool as an omitted-choice query.
  const eligibleHostUserIds = await requireLocationAvailability(ctx, et)
  const discloseHosts = et.team !== undefined
  const hosts = et.schedulingType === 'round_robin' ? eligibleHostUserIds : et.hostUserIds
  const maximumCandidates = Math.floor(MAX_SLOT_CANDIDATES / Math.max(1, hosts.length))
  const inputs: { hostUserId: string; input: ExplainAvailabilityInput; slots: ExplainedSlot[] }[] =
    []
  let stale = false
  for (const hostUserId of hosts) {
    try {
      const input = await buildAvailabilityInputForMode(
        ctx.db,
        {
          ...query,
          hostUserId,
          now,
          useDefaultSchedule: et.schedulingType !== 'individual',
        },
        true,
      )
      if (!input) continue
      inputs.push({ hostUserId, input, slots: explainWithinBudget(input, maximumCandidates) })
    } catch (error) {
      if (
        et.schedulingType !== 'round_robin' ||
        !(error instanceof DomainError) ||
        error.code !== 'calendar_sync_unavailable'
      )
        throw error
      stale = true
    }
  }
  if (stale && !inputs.some((host) => host.slots.some((slot) => slot.status === 'available')))
    throw new DomainError(
      'conflict',
      'calendar_sync_unavailable',
      'The host calendars are temporarily unavailable. Try again shortly.',
    )
  // An empty eligible pool still has diagnostic candidates, with no invented host facts.
  const candidates = new Map<string, ExplainedSlot>()
  const source = inputs.length
    ? inputs.flatMap((host) => host.slots)
    : explainWithinBudget(
        {
          schedule: { timeZone: 'UTC', weeklyHours: {} },
          eventType: {
            durationMinutes: et.durationMinutes,
            allowedDurationsMinutes: et.allowedDurationsMinutes,
            slotStepMinutes: step,
            minimumNoticeMinutes: et.minimumNoticeMinutes,
          },
          durationMinutes,
          rangeStart: query.rangeStart,
          rangeEnd: query.rangeEnd,
          now,
        },
        maximumCandidates,
      )
  for (const slot of source) candidates.set(explanationSlotKey(slot), slot)
  if (candidates.size > maximumCandidates)
    throw new DomainError('invalid', 'range_too_long', 'Ask for a shorter explanation range')
  const candidateStarts = [...candidates.values()].map((slot) => slot.start)
  const byHost = inputs.map((host) => ({
    hostUserId: host.hostUserId,
    slots: new Map(
      explainWithinBudget({ ...host.input, candidateStarts }, maximumCandidates).map((slot) => [
        explanationSlotKey(slot),
        slot,
      ]),
    ),
  }))
  const result: ExplainedSlot[] = []
  for (const [key, slot] of candidates) {
    const hostSlots = byHost.map((host) => ({
      hostUserId: host.hostUserId,
      slot: host.slots.get(key) as ExplainedSlot,
    }))
    const available =
      et.schedulingType === 'round_robin'
        ? hostSlots.some((host) => host.slot.status === 'available')
        : hostSlots.length > 0 && hostSlots.every((host) => host.slot.status === 'available')
    const reasons: AvailabilityReason[] = []
    if (!available) {
      // An empty pool has no host schedule facts, but these slot-wide reasons remain known.
      if (!hostSlots.length)
        for (const reason of slot.reasons)
          if (
            reason.code === 'past' ||
            reason.code === 'duration_not_offered' ||
            reason.code === 'minimum_notice'
          )
            reasons.push({
              code: reason.code,
              interval: { start: reason.interval.start, end: reason.interval.end },
            })
      for (const host of hostSlots) {
        for (const reason of host.slot.reasons)
          reasons.push({
            code: reason.code,
            interval: { start: reason.interval.start, end: reason.interval.end },
            ...(discloseHosts && { hostUserId: host.hostUserId }),
          })
      }
      if (et.schedulingType === 'collective')
        reasons.push({
          code: 'collective_member_unavailable',
          interval: { start: slot.start, end: slot.end },
        })
      if (et.schedulingType === 'round_robin')
        reasons.push({
          code: 'no_eligible_round_robin_host',
          interval: { start: slot.start, end: slot.end },
        })
    }
    result.push({
      start: slot.start,
      end: slot.end,
      status: available ? 'available' : 'unavailable',
      reasons: sortedExplanationReasons(reasons),
    })
  }
  return result.sort(
    (a, b) => Temporal.Instant.compare(a.start, b.start) || Temporal.Instant.compare(a.end, b.end),
  )
}

function explainWithinBudget(input: ExplainAvailabilityInput, maximumCandidates: number) {
  try {
    return explainAvailability({ ...input, maximumCandidates })
  } catch (error) {
    if (
      error instanceof AvailabilityInputError &&
      error.message === 'explain candidate limit exceeded'
    )
      throw new DomainError('invalid', 'range_too_long', 'Ask for a shorter explanation range')
    throw error
  }
}

function explanationSlotKey(slot: Slot): string {
  return `${slot.start.epochNanoseconds}/${slot.end.epochNanoseconds}`
}

function sortedExplanationReasons(reasons: AvailabilityReason[]): AvailabilityReason[] {
  const unique = new Map<string, AvailabilityReason>()
  for (const reason of reasons)
    unique.set(
      `${reason.code}/${reason.hostUserId ?? ''}/${reason.interval.start.epochNanoseconds}/${reason.interval.end.epochNanoseconds}`,
      reason,
    )
  return [...unique.values()].sort(
    (a, b) =>
      AVAILABILITY_REASON_CODES.indexOf(a.code) - AVAILABILITY_REASON_CODES.indexOf(b.code) ||
      (a.hostUserId ?? '').localeCompare(b.hostUserId ?? '') ||
      Temporal.Instant.compare(a.interval.start, b.interval.start) ||
      Temporal.Instant.compare(a.interval.end, b.interval.end),
  )
}
