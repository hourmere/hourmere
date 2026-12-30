// Event types: what invitees can book. They belong to the organization the caller acts in.
// In a personal organization an event type is its user's (personal page /{handle}/{slug});
// in a team it belongs to the team page (owner_user_id NULL), readable by every member and
// managed by owners and admins. Deleting one only marks it deleted, so past bookings keep
// pointing at the event type they were made with.
import { isDeepStrictEqual } from 'node:util'
import { requireActiveApiKey } from '@hourmere/auth'
import { PHONE_NUMBER_PATTERN, validateEventTypeRules } from '@hourmere/core'
import type { EventPayment, EventPaymentAvailability } from '@hourmere/core/payment'
import type { Db, Json } from '@hourmere/db'
import { auditActor, writeAuditEvent } from '@hourmere/db/audit'
import { admission } from '@hourmere/db/entitlements'
import { teamWriteTransaction } from '@hourmere/db/team-write'
import { sql } from 'kysely'
import { z } from 'zod'
import {
  type CatalogPage,
  type CatalogPageInput,
  catalogPage,
  checkedCatalogPage,
} from './catalog-page.ts'
import { validCutoff } from './change-deadlines.ts'
import {
  automaticMeet,
  automaticZoom,
  eligibleMeetHosts,
  meetOrganizer,
  requireMeetDestination,
  requireZoomConnection,
} from './conferences.ts'
import type { ServiceContext } from './context.ts'
import { DomainError } from './errors.ts'
import { eventFeatures } from './event-admission.ts'
import {
  assertPaidEventSupported,
  paymentAvailability,
  validateEventPayment,
} from './event-type-payment.ts'
import { assertHosts, lockOrganization } from './hosts.ts'
import {
  engineValidation,
  isConstraintViolation,
  isUuid,
  jsonb,
  SQLSTATE,
  timestamp,
} from './internal.ts'
import { LOCATION_KINDS } from './location-kinds.ts'
import {
  applyLegacyLocation,
  compatLocation,
  type EventTypeLocation,
  isLegacyLocationEcho,
  type LocationOption,
  type LocationSettings,
  locationOptionsFromLegacy,
  validateLocationOptions,
} from './location-options.ts'
import { hasMicrosoftTeamsDestination, microsoftTeamsLocation } from './microsoft-teams.ts'
import {
  type NotificationSettings,
  parseNotifications,
  validateNotifications,
} from './notification-settings.ts'
import { parseQuestions, type Question, validateQuestions } from './questions.ts'
import {
  assertEventSupportsRecurrence,
  type EventRecurrence,
  type EventRecurrenceInput,
  eventRecurrenceChange,
  readEventRecurrence,
} from './recurring-event-settings.ts'
import { refreshRoutingTargetHealth } from './routing-target-lifecycle.ts'
import {
  type SuccessRedirect,
  type SuccessRedirectInput,
  type SuccessRedirectPolicy,
  validateSuccessRedirect,
} from './success-redirect.ts'
import { allowsManagedTeamOperations, lockVersionedTeamWrite } from './team-permission.ts'
import { cleanText } from './text.ts'
import { lockWorkflowOwner } from './workflow-owner-lock.ts'

export type { EventTypeLocation } from './location-options.ts'

/** A question as written by the caller (see questions.ts); `required` defaults to false. */
export type QuestionInput = Omit<Question, 'required'> & { required?: boolean | undefined }

export type SchedulingType = 'individual' | 'round_robin' | 'collective'

export interface EventType {
  id: string
  organizationId: string
  /** The user whose personal page lists it; null for a team event type. */
  ownerUserId: string | null
  slug: string
  title: string
  description: string | null
  durationMinutes: number
  /** Distinct permitted lengths kept in ascending order; includes durationMinutes, the default. */
  allowedDurationsMinutes: number[]
  /** null = the selected duration. */
  slotStepMinutes: number | null
  bufferBeforeMinutes: number
  bufferAfterMinutes: number
  minimumNoticeMinutes: number
  /** null = no limit. */
  bookingWindowDays: number | null
  /** null = no limit. */
  maxBookingsPerDay: number | null
  /** null = no limit; periods use each host's schedule time zone. */
  maxBookingsPerWeek: number | null
  /** null = no limit; calendar months in each host's schedule time zone. */
  maxBookingsPerMonth: number | null
  /** Minutes before the start from which the invitee may no longer reschedule; null = none. */
  rescheduleCutoffMinutes: number | null
  /** Minutes before the start from which the invitee may no longer cancel; null = none. */
  cancelCutoffMinutes: number | null
  bookingMode: 'individual' | 'group'
  groupCapacity: number | null
  schedulingType: SchedulingType
  /** Round-robin booking requires a separate explicit activation action. */
  roundRobinActive: boolean
  /** Current configured hosts; at most eight. */
  hosts: { userId: string }[]
  zoomConnectionId?: string | null | undefined
  conferenceOrganizer: { userId: string } | null
  /** Read compatibility projection of the default (or first) location option. */
  location: LocationSettings | null
  /** Ordered location choices exposed through REST and MCP event-type reads and writes. */
  locations: LocationOption[] | null
  successRedirect: SuccessRedirect | null
  questions: Question[]
  smsRemindersAvailable?: boolean
  notifications: NotificationSettings
  waitlist: WaitlistSettings
  payment: EventPayment | null
  paymentAvailability: EventPaymentAvailability
  recurrence: EventRecurrence | null
  isActive: boolean
  /** Hidden from public listings; the direct link remains bookable. */
  isHidden: boolean
  /** Whether new bookings may add guest recipients; existing attendees are preserved. */
  allowGuests: boolean
  smsRemindersEnabled: boolean
  position: number
  /** The host's schedule; null = the host's default schedule. */
  scheduleId: string | null
  createdAt: string
  updatedAt: string
}

export interface EventTypeInput {
  bookingMode?: 'individual' | 'group' | undefined
  groupCapacity?: number | null | undefined
  schedulingType?: SchedulingType | undefined
  hosts?: { userId: string }[] | undefined
  zoomConnectionId?: string | null | undefined
  conferenceOrganizer?: { userId: string } | null | undefined
  slug: string
  title: string
  description?: string | null | undefined
  durationMinutes: number
  /** Omitted on creation = [durationMinutes]. */
  allowedDurationsMinutes?: number[] | undefined
  slotStepMinutes?: number | null | undefined
  bufferBeforeMinutes?: number | undefined
  bufferAfterMinutes?: number | undefined
  minimumNoticeMinutes?: number | undefined
  bookingWindowDays?: number | null | undefined
  maxBookingsPerDay?: number | null | undefined
  maxBookingsPerWeek?: number | null | undefined
  maxBookingsPerMonth?: number | null | undefined
  rescheduleCutoffMinutes?: number | null | undefined
  cancelCutoffMinutes?: number | null | undefined
  location?: LocationSettings | null | undefined
  /** Replaces the ordered list. Cannot be combined with a legacy location write. */
  locations?: LocationOption[] | null | undefined
  successRedirect?: SuccessRedirectInput | null | undefined
  questions?: QuestionInput[] | undefined
  notifications?: NotificationSettings | undefined
  waitlist?: WaitlistSettings | undefined
  payment?: EventPayment | null | undefined
  recurrence?: EventRecurrenceInput | null | undefined
  isActive?: boolean | undefined
  isHidden?: boolean | undefined
  allowGuests?: boolean | undefined
  smsRemindersEnabled?: boolean | undefined
  position?: number | undefined
  /** One of the host's schedules; null or omitted = the host's default schedule. */
  scheduleId?: string | null | undefined
}

/** Omitted fields stay as they are; null clears a nullable field. */
export type EventTypeUpdate = Partial<EventTypeInput>

/** Lowercase letters, digits and inner hyphens, 1–64 characters (the `event_types` CHECK). */
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

/**
 * Limits of the fields the availability engine does not read (its rules have their own;
 * questions have theirs in questions.ts).
 */
export const EVENT_TYPE_LIMITS = {
  slugMaxLength: 64,
  titleMaxLength: 200,
  descriptionMaxLength: 5000,
  addressMaxLength: 500,
  urlMaxLength: 2000,
  /** position is a Postgres integer. */
  positionMin: -2_147_483_648,
  positionMax: 2_147_483_647,
} as const

/** The columns a caller sets, validated and normalized. */
interface Fields {
  bookingMode: 'individual' | 'group'
  groupCapacity: number | null
  slug: string
  title: string
  description: string | null
  durationMinutes: number
  allowedDurationsMinutes: number[]
  slotStepMinutes: number | null
  bufferBeforeMinutes: number
  bufferAfterMinutes: number
  minimumNoticeMinutes: number
  bookingWindowDays: number | null
  maxBookingsPerDay: number | null
  maxBookingsPerWeek: number | null
  maxBookingsPerMonth: number | null
  rescheduleCutoffMinutes: number | null
  cancelCutoffMinutes: number | null
  location: LocationSettings | null
  locations: LocationOption[] | null
  successRedirect: SuccessRedirect | null
  questions: Question[]
  isActive: boolean
  /** Hidden from public listings; the direct link remains bookable. */
  isHidden: boolean
  /** Whether new bookings may add guest recipients; existing attendees are preserved. */
  allowGuests: boolean
  smsRemindersEnabled: boolean
  position: number
}

const FIELD_NAMES = [
  'bookingMode',
  'groupCapacity',
  'slug',
  'title',
  'description',
  'durationMinutes',
  'allowedDurationsMinutes',
  'slotStepMinutes',
  'bufferBeforeMinutes',
  'bufferAfterMinutes',
  'minimumNoticeMinutes',
  'bookingWindowDays',
  'maxBookingsPerDay',
  'maxBookingsPerWeek',
  'maxBookingsPerMonth',
  'rescheduleCutoffMinutes',
  'cancelCutoffMinutes',
  'location',
  'locations',
  'successRedirect',
  'questions',
  'isActive',
  'isHidden',
  'allowGuests',
  'smsRemindersEnabled',
  'position',
] as const satisfies readonly (keyof Fields)[]

const SERIES_ADMISSION_FIELDS = [
  'bookingMode',
  'groupCapacity',
  'durationMinutes',
  'allowedDurationsMinutes',
  'slotStepMinutes',
  'bufferBeforeMinutes',
  'bufferAfterMinutes',
  'minimumNoticeMinutes',
  'bookingWindowDays',
  'maxBookingsPerDay',
  'maxBookingsPerWeek',
  'maxBookingsPerMonth',
  'rescheduleCutoffMinutes',
  'cancelCutoffMinutes',
  'locations',
  'questions',
  'isActive',
  'allowGuests',
  'smsRemindersEnabled',
] as const satisfies readonly (keyof Fields)[]

const nextRecurrenceRevision = sql<string>`recurrence_revision + 1`

const DEFAULTS = {
  bookingMode: 'individual',
  groupCapacity: null,
  description: null,
  slotStepMinutes: null,
  bufferBeforeMinutes: 0,
  bufferAfterMinutes: 0,
  minimumNoticeMinutes: 0,
  bookingWindowDays: null,
  maxBookingsPerDay: null,
  maxBookingsPerWeek: null,
  maxBookingsPerMonth: null,
  rescheduleCutoffMinutes: null,
  cancelCutoffMinutes: null,
  location: null,
  locations: null,
  successRedirect: null,
  questions: [],
  isActive: true,
  isHidden: false,
  allowGuests: false,
  smsRemindersEnabled: false,
  position: 0,
} as const satisfies Partial<Fields>

const notFound = () => new DomainError('not_found', 'event_type_not_found')

const insufficientRole = () =>
  new DomainError(
    'forbidden',
    'insufficient_role',
    "Only the organization's owners and admins can manage its event types",
  )

/** The event types the caller can see in the organization they act in, by position. */
export async function listEventTypes(ctx: ServiceContext): Promise<EventType[]> {
  const rows = await selectEventTypes(ctx.db)
    .where('e.organization_id', '=', ctx.principal.organization.id)
    .where('e.deleted_at', 'is', null)
    .where((eb) =>
      eb.or([eb('e.owner_user_id', 'is', null), eb('e.owner_user_id', '=', ctx.principal.user.id)]),
    )
    .orderBy('e.position')
    .orderBy('e.id')
    .execute()
  return rows.map((row) => toEventType(row, ctx))
}

export async function getEventType(ctx: ServiceContext, id: string): Promise<EventType> {
  const row = await visibleRow(ctx.db, ctx, id)
  return toEventType(await loadEventType(ctx.db, row.id), ctx)
}

/** The complete saved notification settings visible to the caller. */
export async function getEventTypeNotifications(
  ctx: ServiceContext,
  id: string,
): Promise<NotificationSettings> {
  const row = await visibleRow(ctx.db, ctx, id)
  return parseNotifications(row.notifications)
}

/** Replace the whole policy under the same write lock used by event type updates. */
export async function setEventTypeNotifications(
  ctx: ServiceContext,
  id: string,
  value: unknown,
): Promise<NotificationSettings> {
  const notifications = validateNotifications(value, ctx)
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id, id)
    await lockOrganization(trx, ctx.principal.organization.id)
    const row = await visibleRow(trx, ctx, id, { lock: true })
    await assertCanWrite(trx, ctx, row, true, ['event_notifications.update'])
    if (JSON.stringify(parseNotifications(row.notifications)) !== JSON.stringify(notifications)) {
      await admission(
        trx,
        row.organization_id,
        ...eventFeatures(row.scheduling_type, row.booking_mode, row.locations),
      )
      await trx
        .updateTable('event_types')
        .set({ notifications: jsonb(notifications), recurrence_revision: nextRecurrenceRevision })
        .where('id', '=', row.id)
        .execute()
    }
    await auditEventType(ctx, trx, row.id, 'event_type.notifications_updated')
    return notifications
  })
}

export const WaitlistSettingsSchema = z.strictObject({ enabled: z.boolean() })
export type WaitlistSettings = z.infer<typeof WaitlistSettingsSchema>

async function waitlistManager(
  db: Db,
  ctx: ServiceContext,
  row: { owner_user_id: string | null },
  operation: string,
) {
  const current = await access(db, ctx, true)
  if (row.owner_user_id !== null) {
    if (current.personalOwnerId !== ctx.principal.user.id) throw notFound()
  } else if (!(await managedEventAccess(db, ctx, current, [operation], true)))
    throw insufficientRole()
}

/** Only personal owners and team owners/admins can manage waitlist settings. */
export async function getEventTypeWaitlist(
  ctx: ServiceContext,
  id: string,
): Promise<WaitlistSettings> {
  return ctx.db.transaction().execute(async (trx) => {
    await lockOrganization(trx, ctx.principal.organization.id)
    const row = await visibleRow(trx, ctx, id)
    await waitlistManager(trx, ctx, row, 'waitlists.read_settings')
    return { enabled: row.waitlist_enabled }
  })
}

/** Narrow replacement; disabling atomically erases contacts and revokes pending work. */
export async function setEventTypeWaitlist(
  ctx: ServiceContext,
  id: string,
  value: unknown,
): Promise<WaitlistSettings> {
  const settings = WaitlistSettingsSchema.parse(value)
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id, id)
    await lockOrganization(trx, ctx.principal.organization.id)
    const row = await visibleRow(trx, ctx, id, { lock: true })
    await waitlistManager(trx, ctx, row, 'waitlists.update_settings')
    await writeWaitlistSettings(trx, row, settings, ctx.scimResourcesEnabled === true)
    await auditEventType(ctx, trx, row.id, 'event_type.waitlist_updated')
    return settings
  })
}

/** Used after host writes so one save validates and commits its complete configuration. */
async function writeWaitlistSettings(
  db: Db,
  row: Pick<
    EventTypeRow,
    'id' | 'scheduling_type' | 'organization_id' | 'owner_user_id' | 'waitlist_enabled' | 'payment'
  >,
  settings: WaitlistSettings,
  scimResourcesEnabled: boolean,
) {
  if (settings.enabled) {
    if (row.payment) throw new DomainError('invalid', 'payment_flow_unsupported')
    const hosts = await db
      .selectFrom('event_type_hosts')
      .select('user_id')
      .where('event_type_id', '=', row.id)
      .execute()
    if (
      row.scheduling_type !== 'individual' ||
      hosts.length !== 1 ||
      (row.owner_user_id !== null && hosts[0]?.user_id !== row.owner_user_id)
    )
      throw new DomainError('invalid', 'waitlist_unsupported')
    try {
      await assertHosts(
        db,
        row.organization_id,
        hosts.map((host) => host.user_id),
        true,
        scimResourcesEnabled,
      )
    } catch (error) {
      if (error instanceof DomainError) throw new DomainError('invalid', 'waitlist_unsupported')
      throw error
    }
    await admission(db, row.organization_id, 'booking.waitlist')
  }
  if (row.waitlist_enabled !== settings.enabled)
    await db
      .updateTable('event_types')
      .set({ waitlist_enabled: settings.enabled })
      .where('id', '=', row.id)
      .execute()
}

export type WaitlistEntryState =
  | 'pending_verification'
  | 'active'
  | 'notified'
  | 'booked'
  | 'removed'
  | 'expired'
export interface ManagedWaitlistEntry {
  id: string
  state: WaitlistEntryState
  email: string | null
  name: string | null
  preferredWindow: { start: string; end: string; timeZone: string } | null
  createdAt: string
  lastNotifiedAt: string | null
}

/** Contacts are restricted separately from the team-readable event configuration. */
export async function listEventTypeWaitlistEntries(
  ctx: ServiceContext,
  id: string,
  input: CatalogPageInput = {},
): Promise<CatalogPage<ManagedWaitlistEntry>> {
  const { limit, after } = checkedCatalogPage(input)
  return ctx.db.transaction().execute(async (trx) => {
    await lockOrganization(trx, ctx.principal.organization.id)
    const row = await visibleRow(trx, ctx, id)
    await waitlistManager(trx, ctx, row, 'waitlists.list_entries')
    let query = trx
      .selectFrom('waitlist_entries as e')
      .select([
        'e.id',
        'e.email',
        'e.name',
        'e.window_start',
        'e.window_end',
        'e.time_zone',
        'e.created_at',
        sql<WaitlistEntryState>`CASE WHEN e.status IN ('pending_verification','active','notified')
        AND (e.expires_at <= clock_timestamp() OR (e.status='pending_verification' AND e.pending_expires_at <= clock_timestamp()))
        THEN 'expired' ELSE e.status END`.as('state'),
        sql<Date | null>`(SELECT max(c.accepted_at) FROM waitlist_candidates c WHERE c.entry_id=e.id)`.as(
          'last_notified_at',
        ),
      ])
      .where('e.event_type_id', '=', row.id)
      .where('e.organization_id', '=', row.organization_id)
    if (after !== undefined) query = query.where('e.id', '>', after)
    const entries = await query
      .orderBy('e.id')
      .limit(limit + 1)
      .execute()
    return catalogPage(
      entries.map((entry) => ({
        id: entry.id,
        state: entry.state,
        email: entry.email,
        name: entry.name,
        preferredWindow:
          entry.window_start && entry.window_end && entry.time_zone
            ? {
                start: timestamp(entry.window_start),
                end: timestamp(entry.window_end),
                timeZone: entry.time_zone,
              }
            : null,
        createdAt: timestamp(entry.created_at),
        lastNotifiedAt: entry.last_notified_at ? timestamp(entry.last_notified_at) : null,
      })),
      limit,
    )
  })
}

/** Removal sends no email; the database erases contacts and revokes all pending work. */
export async function removeEventTypeWaitlistEntry(
  ctx: ServiceContext,
  id: string,
  entryId: string,
) {
  if (!isUuid(entryId)) throw new DomainError('not_found', 'waitlist_entry_not_found')
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id, id)
    await lockOrganization(trx, ctx.principal.organization.id)
    const row = await visibleRow(trx, ctx, id, { lock: true })
    await waitlistManager(trx, ctx, row, 'waitlists.remove_entry')
    const entry = await trx
      .selectFrom('waitlist_entries')
      .select(['id', 'status'])
      .where('id', '=', entryId)
      .where('event_type_id', '=', row.id)
      .where('organization_id', '=', row.organization_id)
      .forUpdate()
      .executeTakeFirst()
    if (!entry) throw new DomainError('not_found', 'waitlist_entry_not_found')
    if (['pending_verification', 'active', 'notified'].includes(entry.status))
      await trx
        .updateTable('waitlist_entries')
        .set({
          status: 'removed',
          terminal_reason: 'host_removed',
          terminal_at: sql<Date>`clock_timestamp()`,
        })
        .where('id', '=', entry.id)
        .execute()
    return { removed: true as const }
  })
}

/** Only aggregate lifecycle/delivery results, with no per-entry identity or preferences. */
export async function getEventTypeWaitlistSummary(ctx: ServiceContext, id: string) {
  return ctx.db.transaction().execute(async (trx) => {
    await lockOrganization(trx, ctx.principal.organization.id)
    const row = await visibleRow(trx, ctx, id)
    await waitlistManager(trx, ctx, row, 'waitlists.list_entries')
    const counts = await sql<{
      pending: number
      active: number
      notified: number
      suppressed: number
      failed: number
    }>`
      WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS at)
      SELECT
        (SELECT count(*)::int FROM waitlist_entries e, instant t WHERE e.event_type_id=${id}
          AND e.status='pending_verification' AND e.expires_at>t.at AND e.pending_expires_at>t.at) AS pending,
        (SELECT count(*)::int FROM waitlist_entries e, instant t WHERE e.event_type_id=${id}
          AND e.status='active' AND e.expires_at>t.at) AS active,
        (SELECT count(*)::int FROM waitlist_entries e, instant t WHERE e.event_type_id=${id}
          AND e.status='notified' AND e.expires_at>t.at) AS notified,
        (SELECT count(*)::int FROM waitlist_candidates c WHERE c.event_type_id=${id} AND c.state='suppressed') AS suppressed,
        (SELECT count(*)::int FROM waitlist_candidates c WHERE c.event_type_id=${id} AND c.state IN ('failed','rejected')) AS failed
    `.execute(trx)
    const summary = counts.rows[0]
    if (!summary) throw new Error('Missing waitlist aggregate')
    return summary
  })
}

/** Compact metadata for discovery; details are read explicitly with getEventType. */
export type EventTypeSummary = Pick<
  EventType,
  | 'id'
  | 'organizationId'
  | 'ownerUserId'
  | 'slug'
  | 'title'
  | 'durationMinutes'
  | 'schedulingType'
  | 'isActive'
  | 'isHidden'
  | 'allowGuests'
  | 'smsRemindersEnabled'
  | 'position'
>

/** Visible configurations by id, with no description, location or question blobs in the list. */
export async function listEventTypeCatalog(
  ctx: ServiceContext,
  input: CatalogPageInput = {},
): Promise<CatalogPage<EventTypeSummary>> {
  const { limit, after } = checkedCatalogPage(input)
  let query = ctx.db
    .selectFrom('event_types')
    .select([
      'id',
      'organization_id',
      'owner_user_id',
      'slug',
      'title',
      'duration_minutes',
      'scheduling_type',
      'is_active',
      'is_hidden',
      'allow_guests',
      'sms_reminders_enabled',
      'position',
    ])
    .where('organization_id', '=', ctx.principal.organization.id)
    .where('deleted_at', 'is', null)
    .where((eb) =>
      eb.or([eb('owner_user_id', 'is', null), eb('owner_user_id', '=', ctx.principal.user.id)]),
    )
  if (after !== undefined) query = query.where('id', '>', after)
  const rows = await query
    .orderBy('id')
    .limit(limit + 1)
    .execute()
  return catalogPage(
    rows.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      ownerUserId: r.owner_user_id,
      slug: r.slug,
      title: r.title,
      durationMinutes: r.duration_minutes,
      schedulingType: r.scheduling_type as SchedulingType,
      isActive: r.is_active,
      isHidden: r.is_hidden,
      allowGuests: r.allow_guests,
      smsRemindersEnabled: r.sms_reminders_enabled,
      position: r.position,
    })),
    limit,
  )
}

/**
 * Creates an event type in the organization the caller acts in, hosted by the caller. In
 * a personal organization it goes on the caller's personal page; in a team, on the team
 * page, which needs the owner or admin role.
 */
export async function createEventType(
  ctx: ServiceContext,
  input: EventTypeInput,
): Promise<EventType> {
  return createEventTypeWrite(ctx, input)
}

/** Copies configuration only, under the same owner admission lock as ordinary creation. */
export async function duplicateEventType(ctx: ServiceContext, id: string): Promise<EventType> {
  return createEventTypeWrite(ctx, undefined, id)
}

async function createEventTypeWrite(
  ctx: ServiceContext,
  originalInput?: EventTypeInput,
  sourceId?: string,
): Promise<EventType> {
  return withWriteErrors(() =>
    teamWriteTransaction(ctx.db.transaction(), async (trx) => {
      await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id)
      await lockOrganization(trx, ctx.principal.organization.id)
      const current = await access(trx, ctx, true)
      const { personalOwnerId } = current
      const operation = sourceId === undefined ? 'event_types.create' : 'event_types.duplicate'
      if (
        personalOwnerId !== null
          ? personalOwnerId !== ctx.principal.user.id
          : !(await managedEventAccess(trx, ctx, current, [operation], true))
      ) {
        throw insufficientRole()
      }
      await lockWorkflowOwner(trx, ctx.principal.organization.id, personalOwnerId)
      let input = originalInput
      if (sourceId !== undefined) {
        await visibleRow(trx, ctx, sourceId, { lock: true })
        const source = toEventType(await loadEventType(trx, sourceId), ctx)
        const slugs = new Set(
          (
            await trx
              .selectFrom('event_types')
              .select('slug')
              .where('organization_id', '=', ctx.principal.organization.id)
              .where('deleted_at', 'is', null)
              .execute()
          ).map((row) => row.slug),
        )
        let suffix = '-copy'
        let slug = source.slug.slice(0, EVENT_TYPE_LIMITS.slugMaxLength - suffix.length) + suffix
        for (let number = 2; slugs.has(slug); number++) {
          suffix = `-copy-${number}`
          slug = source.slug.slice(0, EVENT_TYPE_LIMITS.slugMaxLength - suffix.length) + suffix
        }
        // Explicit allow-list: identity, activation and related history are never copied.
        input = {
          ...Object.fromEntries(
            FIELD_NAMES.filter((name) => name !== 'location').map((name) => [name, source[name]]),
          ),
          slug,
          title: source.title,
          durationMinutes: source.durationMinutes,
          locations: source.locations,
          schedulingType: source.schedulingType,
          hosts: source.hosts,
          scheduleId: source.scheduleId,
          conferenceOrganizer: source.conferenceOrganizer,
          zoomConnectionId: source.zoomConnectionId,
          notifications: source.notifications,
          waitlist: source.waitlist,
          payment: source.payment,
        }
      }
      if (!input) throw notFound()
      if (personalOwnerId === null) {
        const effects = [operation]
        if (
          input.hosts !== undefined ||
          (input.schedulingType !== undefined && input.schedulingType !== 'individual') ||
          input.scheduleId != null ||
          input.conferenceOrganizer != null ||
          input.zoomConnectionId != null
        )
          effects.push('event_types.assign_hosts')
        if (input.notifications !== undefined || input.smsRemindersEnabled === true)
          effects.push('event_notifications.update')
        if (input.waitlist?.enabled === true) effects.push('waitlists.update_settings')
        if (input.successRedirect != null) effects.push('event_types.update_success_redirect')
        if (!(await managedEventAccess(trx, ctx, current, effects))) throw insufficientRole()
      }
      const recurrence = eventRecurrenceChange(input.recurrence, null, ctx)
      const fields = validFields({ ...DEFAULTS, ...defined(input) }, ctx.successRedirectPolicy)
      const notifications =
        input.notifications === undefined
          ? undefined
          : validateNotifications(input.notifications, ctx)
      const waitlist =
        input.waitlist === undefined ? undefined : WaitlistSettingsSchema.parse(input.waitlist)

      const schedulingType = input.schedulingType ?? 'individual'
      const hostIds = validHosts(
        input.hosts ?? [{ userId: ctx.principal.user.id }],
        schedulingType,
        personalOwnerId,
      )
      validateGroupConfiguration(fields, schedulingType)
      const payment = validateEventPayment(input.payment ?? null, fields.allowedDurationsMinutes)
      if (recurrence) assertEventSupportsRecurrence(fields.bookingMode, payment !== null)
      if (payment) {
        assertPaidEventSupported(
          {
            personal: personalOwnerId !== null,
            schedulingType,
            bookingMode: fields.bookingMode,
            hostCount: hostIds.length,
            allowGuests: fields.allowGuests,
            waitlistEnabled: waitlist?.enabled ?? false,
            locationKinds: fields.locations?.map(({ kind }) => kind) ?? [],
          },
          ctx.paidBookingAvailability,
          true,
        )
      }
      const scheduleId = validScheduleId(input.scheduleId) ?? null
      if (schedulingType !== 'individual' && scheduleId !== null) throw invalidScheduleId()
      await assertHosts(
        trx,
        ctx.principal.organization.id,
        hostIds,
        true,
        ctx.scimResourcesEnabled === true,
      )
      const organizer = validOrganizer(input.conferenceOrganizer) ?? null,
        zoomConnection = validZoomConnection(input.zoomConnectionId) ?? null
      if (zoomConnection && !fields.locations?.some(automaticZoom))
        throw new DomainError('invalid', 'invalid_zoom_connection')
      await validateConference(
        trx,
        ctx,
        fields.locations,
        schedulingType,
        hostIds,
        organizer,
        undefined,
        { zoomConnectionId: zoomConnection },
      )

      const required = eventFeatures(schedulingType, fields.bookingMode, fields.locations)
      if (recurrence) required.push('booking.recurring')
      if (fields.smsRemindersEnabled) required.push('mail.sms')
      if (payment) required.push('booking.paid')
      await admission(trx, ctx.principal.organization.id, ...required)
      const { id } = await trx
        .insertInto('event_types')
        .values({
          ...insertColumns(fields),
          ...(payment !== null && { payment: jsonb(payment) }),
          ...(recurrence && { recurrence: jsonb(recurrence) }),
          ...(notifications === undefined ? {} : { notifications: jsonb(notifications) }),
          organization_id: ctx.principal.organization.id,
          owner_user_id: personalOwnerId,
          scheduling_type: schedulingType,
          conference_organizer_user_id: organizer,
          zoom_connection_id: zoomConnection,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      await trx
        .insertInto('event_type_hosts')
        .values(
          hostIds.map((user_id) => ({
            event_type_id: id,
            user_id,
            schedule_id: scheduleId,
          })),
        )
        .execute()
      if (waitlist)
        await writeWaitlistSettings(
          trx,
          await loadEventType(trx, id),
          waitlist,
          ctx.scimResourcesEnabled === true,
        )
      await auditEventType(ctx, trx, id, 'event_type.created')
      return toEventType(await loadEventType(trx, id), ctx)
    }),
  )
}

/** Changes the given fields; see EventTypeUpdate. */
export async function updateEventType(
  ctx: ServiceContext,
  id: string,
  input: EventTypeUpdate,
): Promise<EventType> {
  const notifications =
    input.notifications === undefined ? undefined : validateNotifications(input.notifications, ctx)
  const waitlist =
    input.waitlist === undefined ? undefined : WaitlistSettingsSchema.parse(input.waitlist)
  return withWriteErrors(() =>
    teamWriteTransaction(ctx.db.transaction(), async (trx) => {
      await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id, id)
      await lockOrganization(trx, ctx.principal.organization.id)
      // Locked, so concurrent updates of different fields cannot undo each other.
      const row = await visibleRow(trx, ctx, id, { lock: true })
      const previousFields = fieldsOf(row)
      const changes = defined(input, previousFields.locations)
      const notificationsChanged =
        notifications !== undefined &&
        JSON.stringify(parseNotifications(row.notifications)) !== JSON.stringify(notifications)
      const changingHosts = input.hosts !== undefined || input.schedulingType !== undefined
      const effects: string[] = []
      if (
        changingHosts ||
        input.scheduleId !== undefined ||
        input.conferenceOrganizer !== undefined ||
        input.zoomConnectionId !== undefined
      )
        effects.push('event_types.assign_hosts')
      if (input.notifications !== undefined || input.smsRemindersEnabled !== undefined)
        effects.push('event_notifications.update')
      if (waitlist !== undefined && waitlist.enabled !== row.waitlist_enabled)
        effects.push('waitlists.update_settings')
      if (
        input.successRedirect !== undefined &&
        (input.successRedirect !== null || row.success_redirect !== null)
      )
        effects.push('event_types.update_success_redirect')
      if (
        effects.length === 0 ||
        input.payment !== undefined ||
        input.recurrence !== undefined ||
        Object.keys(changes).some(
          (field) => !['successRedirect', 'smsRemindersEnabled'].includes(field),
        )
      )
        effects.push('event_types.update')
      await assertCanWrite(trx, ctx, row, true, effects)
      const recurrence = eventRecurrenceChange(input.recurrence, row.recurrence, ctx)
      if (
        input.schedulingType !== undefined &&
        input.schedulingType !== row.scheduling_type &&
        input.hosts === undefined
      ) {
        throw invalidHosts('Changing schedulingType requires the complete hosts list')
      }
      const schedulingType = input.schedulingType ?? row.scheduling_type
      const existing = await trx
        .selectFrom('event_type_hosts')
        .select(['user_id', 'schedule_id'])
        .where('event_type_id', '=', row.id)
        .orderBy('user_id')
        .execute()
      const scheduleId = validScheduleId(input.scheduleId)
      let hostIds: string[] | undefined
      if (changingHosts) {
        hostIds = validHosts(
          input.hosts ?? existing.map((h) => ({ userId: h.user_id })),
          schedulingType,
          row.owner_user_id,
        )
        await assertHosts(
          trx,
          row.organization_id,
          hostIds,
          true,
          ctx.scimResourcesEnabled === true,
        )
      }
      if (schedulingType !== 'individual' && scheduleId != null) throw invalidScheduleId()
      const configuredSchedule =
        schedulingType !== 'individual'
          ? null
          : scheduleId !== undefined
            ? scheduleId
            : existing.length === 1 && existing[0]?.user_id === hostIds?.[0]
              ? (existing[0]?.schedule_id ?? null)
              : null
      const hostsChanged = hostIds
        ? !isDeepStrictEqual(
            hostIds.toSorted().map((user_id) => ({ user_id, schedule_id: configuredSchedule })),
            existing,
          )
        : scheduleId !== undefined && existing.some((host) => host.schedule_id !== scheduleId)
      const organizer = validOrganizer(input.conferenceOrganizer),
        zoomConnection = validZoomConnection(input.zoomConnectionId)
      if (
        Object.keys(changes).length > 0 ||
        recurrence !== undefined ||
        notificationsChanged ||
        input.payment !== undefined ||
        scheduleId !== undefined ||
        changingHosts ||
        organizer !== undefined ||
        zoomConnection !== undefined
      ) {
        const fields = validFields(
          {
            ...previousFields,
            ...changes,
            // A legacy duration-only edit keeps a single-duration type single-duration.
            ...(changes.durationMinutes !== undefined &&
            changes.allowedDurationsMinutes === undefined &&
            row.allowed_durations_minutes.length === 1
              ? { allowedDurationsMinutes: [changes.durationMinutes] }
              : {}),
          },
          ctx.successRedirectPolicy,
          input.successRedirect !== undefined,
          changes.locations !== undefined,
        )
        validateGroupConfiguration(fields, schedulingType)
        const payment = validateEventPayment(
          input.payment === undefined ? (row.payment ?? null) : input.payment,
          fields.allowedDurationsMinutes,
        )
        if (recurrence) assertEventSupportsRecurrence(fields.bookingMode, payment !== null)
        if (payment) {
          assertPaidEventSupported(
            {
              personal: ctx.principal.organization.personal && row.owner_user_id !== null,
              schedulingType,
              bookingMode: fields.bookingMode,
              hostCount: hostIds?.length ?? existing.length,
              allowGuests: fields.allowGuests,
              waitlistEnabled: waitlist?.enabled ?? row.waitlist_enabled,
              recurringEnabled:
                recurrence === undefined ? row.recurrence != null : recurrence !== null,
              locationKinds: fields.locations?.map(({ kind }) => kind) ?? [],
            },
            ctx.paidBookingAvailability,
            input.payment !== undefined,
          )
        }
        if (
          zoomConnection &&
          zoomConnection !== row.zoom_connection_id &&
          !fields.locations?.some(automaticZoom)
        )
          throw new DomainError('invalid', 'invalid_zoom_connection')
        if (
          changes.locations !== undefined ||
          changingHosts ||
          scheduleId !== undefined ||
          organizer !== undefined ||
          zoomConnection !== undefined ||
          (input.isActive === true && !row.is_active)
        ) {
          const configuredHosts = hostIds ?? existing.map((h) => h.user_id)
          await assertHosts(
            trx,
            row.organization_id,
            configuredHosts,
            true,
            ctx.scimResourcesEnabled === true,
          )
          const reauthorizingHost =
            schedulingType !== row.scheduling_type ||
            [...configuredHosts].sort().join() !==
              existing
                .map((h) => h.user_id)
                .sort()
                .join() ||
            (input.isActive === true && !row.is_active)
          await validateConference(
            trx,
            ctx,
            fields.locations,
            schedulingType,
            configuredHosts,
            organizer === undefined ? row.conference_organizer_user_id : organizer,
            row.id,
            {
              zoomConnectionId:
                zoomConnection === undefined ? row.zoom_connection_id : zoomConnection,
              authorizeZoom:
                !previousFields.locations?.some(automaticZoom) ||
                reauthorizingHost ||
                (zoomConnection !== undefined && zoomConnection !== row.zoom_connection_id),
              authorizeTeams:
                reauthorizingHost || !previousFields.locations?.some(microsoftTeamsLocation),
            },
          )
        }
        // A pure disable remains available after downgrade, including while over seats.
        const disabling = Object.entries(input).every(
          ([key, value]) =>
            value === undefined ||
            (key === 'isActive' && value === false) ||
            (key === 'waitlist' && waitlist?.enabled === false) ||
            (key === 'smsRemindersEnabled' && value === false) ||
            ((key === 'recurrence' || key === 'payment') && value === null),
        )
        if (!disabling) {
          const required = eventFeatures(schedulingType, fields.bookingMode, fields.locations)
          if (recurrence || (input.isActive === true && recurrence === undefined && row.recurrence))
            required.push('booking.recurring')
          if (input.isActive === true && (waitlist?.enabled ?? row.waitlist_enabled))
            required.push('booking.waitlist')
          if (fields.smsRemindersEnabled) required.push('mail.sms')
          if (payment) required.push('booking.paid')
          await admission(trx, row.organization_id, ...required)
        }
        const invalidateSeriesPreview =
          recurrence !== undefined ||
          notificationsChanged ||
          hostsChanged ||
          schedulingType !== row.scheduling_type ||
          (organizer !== undefined && organizer !== row.conference_organizer_user_id) ||
          (zoomConnection !== undefined && zoomConnection !== row.zoom_connection_id) ||
          !isDeepStrictEqual(payment, row.payment ?? null) ||
          SERIES_ADMISSION_FIELDS.some(
            (field) => !isDeepStrictEqual(fields[field], previousFields[field]),
          )
        await trx
          .updateTable('event_types')
          .set({
            ...columns(fields),
            ...(input.payment !== undefined && {
              payment: payment === null ? null : jsonb(payment),
            }),
            ...(recurrence !== undefined && {
              recurrence: recurrence === null ? null : jsonb(recurrence),
            }),
            ...(invalidateSeriesPreview && { recurrence_revision: nextRecurrenceRevision }),
            ...(notifications === undefined ? {} : { notifications: jsonb(notifications) }),
            scheduling_type: schedulingType,
            ...(organizer !== undefined ? { conference_organizer_user_id: organizer } : {}),
            ...(zoomConnection !== undefined ? { zoom_connection_id: zoomConnection } : {}),
          })
          .where('id', '=', row.id)
          .execute()
      }
      if (hostIds) {
        await trx
          .deleteFrom('event_type_hosts')
          .where('event_type_id', '=', row.id)
          .where('user_id', 'not in', hostIds)
          .execute()
        await trx
          .insertInto('event_type_hosts')
          .values(
            hostIds.map((user_id) => ({
              event_type_id: row.id,
              user_id,
              schedule_id: configuredSchedule,
            })),
          )
          .onConflict((conflict) =>
            conflict
              .columns(['event_type_id', 'user_id'])
              .doUpdateSet({ schedule_id: configuredSchedule }),
          )
          .execute()
      } else if (scheduleId !== undefined) {
        await trx
          .updateTable('event_type_hosts')
          .set({ schedule_id: scheduleId })
          .where('event_type_id', '=', row.id)
          .execute()
      }
      if (input.schedulingType !== undefined && input.schedulingType !== row.scheduling_type) {
        // Preserve the sequence and all surviving host rows; switching back needs Activate.
        await trx
          .updateTable('round_robin_state')
          .set({ enabled: false })
          .where('event_type_id', '=', row.id)
          .execute()
      }
      if (waitlist)
        await writeWaitlistSettings(
          trx,
          await loadEventType(trx, row.id),
          waitlist,
          ctx.scimResourcesEnabled === true,
        )
      // Routing targets on this event type follow its updated row, disabling included.
      await refreshRoutingTargetHealth(
        trx,
        row.organization_id,
        [row.id],
        new Date(ctx.now().epochMilliseconds),
      )
      await auditEventType(ctx, trx, row.id, 'event_type.updated')
      return toEventType(await loadEventType(trx, row.id), ctx)
    }),
  )
}

/**
 * Marks the event type deleted; its slug becomes free and its bookings keep it. Routing forms
 * never block deletion: their targets on it are marked unavailable in the same transaction.
 */
export async function deleteEventType(ctx: ServiceContext, id: string): Promise<void> {
  await teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id, id)
    await lockOrganization(trx, ctx.principal.organization.id)
    const row = await visibleRow(trx, ctx, id, { lock: true })
    await assertCanWrite(trx, ctx, row, true, ['event_types.delete'])
    const deletedAt = new Date(ctx.now().epochMilliseconds)
    await trx
      .updateTable('event_types')
      .set({ deleted_at: deletedAt })
      .where('id', '=', row.id)
      .where('deleted_at', 'is', null)
      .execute()
    await refreshRoutingTargetHealth(trx, row.organization_id, [row.id], deletedAt)
    await auditEventType(ctx, trx, row.id, 'event_type.deleted')
  })
}

function selectEventTypes(db: Db) {
  return db
    .selectFrom('event_types as e')
    .selectAll('e')
    .select(
      sql<boolean>`coalesce((SELECT r.enabled FROM round_robin_state r WHERE r.event_type_id=e.id),false)`.as(
        'round_robin_active',
      ),
    )
    .select(
      sql<
        { userId: string }[]
      >`(SELECT coalesce(jsonb_agg(host), '[]'::jsonb) FROM (SELECT h.user_id AS "userId" FROM event_type_hosts h WHERE h.event_type_id = e.id ORDER BY h.user_id LIMIT 8) host)`.as(
        'hosts',
      ),
    )
    .select((eb) =>
      eb
        .selectFrom('event_type_hosts as h')
        .select('h.schedule_id')
        .whereRef('h.event_type_id', '=', 'e.id')
        .orderBy('h.user_id')
        .limit(1)
        .as('schedule_id'),
    )
}

type EventTypeRow = Awaited<
  ReturnType<ReturnType<typeof selectEventTypes>['executeTakeFirstOrThrow']>
>

async function loadEventType(db: Db, id: string): Promise<EventTypeRow> {
  return selectEventTypes(db).where('e.id', '=', id).executeTakeFirstOrThrow()
}

/**
 * A live event type of the caller's organization that the caller may see: team event types
 * are visible to every member, personal ones only to their owner. Anything else is as good
 * as missing.
 */
async function visibleRow(db: Db, ctx: ServiceContext, id: string, { lock = false } = {}) {
  if (!isUuid(id)) throw notFound()
  let query = db
    .selectFrom('event_types')
    .selectAll()
    .where('id', '=', id)
    .where('organization_id', '=', ctx.principal.organization.id)
    .where('deleted_at', 'is', null)
  if (lock) query = query.forUpdate()
  const row = await query.executeTakeFirst()
  if (!row || (row.owner_user_id !== null && row.owner_user_id !== ctx.principal.user.id)) {
    throw notFound()
  }
  return row
}

/** Manager-only diagnostics hide both existence and the reason authorization failed. */
export async function assertCanExplainEventType(ctx: ServiceContext, id: string): Promise<void> {
  if (!ctx.principal) throw notFound()
  if (ctx.principal.kind === 'api_key' && ctx.principal.apiKeyScope !== 'full') throw notFound()
  const row = await visibleRow(ctx.db, ctx, id)
  try {
    await assertCanWrite(ctx.db, ctx, row, false, ['event_types.diagnose_availability'])
  } catch (error) {
    if (error instanceof DomainError && error.code === 'insufficient_role') throw notFound()
    throw error
  }
}

/** A visible personal event type is the caller's own; a team one needs owner or admin. */
async function assertCanWrite(
  db: Db,
  ctx: ServiceContext,
  row: { owner_user_id: string | null },
  lock = false,
  operations: readonly string[] = ['event_types.update'],
) {
  if (row.owner_user_id !== null) return
  const current = await access(db, ctx, lock)
  if (
    current.personalOwnerId !== null ||
    !(await managedEventAccess(db, ctx, current, operations, lock))
  )
    throw insufficientRole()
}

async function managedEventAccess(
  db: Db,
  ctx: ServiceContext,
  current: Awaited<ReturnType<typeof access>>,
  operations: readonly string[],
  lock = false,
) {
  if (current.canManageTeam && (current.generation === null || current.generation === 1))
    return true
  if (lock) await lockVersionedTeamWrite(db, ctx.principal, () => ctx.now().epochMilliseconds)
  return allowsManagedTeamOperations(
    db,
    ctx.principal,
    operations,
    current.canManageTeam,
    current.generation,
  )
}

/** The caller's standing in the organization they act in. */
async function access(db: Db, ctx: ServiceContext, lock = false) {
  // User before member, matching auth.user deletion's membership cascade.
  if (lock) {
    const actor = await db
      .selectFrom('auth.user')
      .select('emailVerified')
      .where('id', '=', ctx.principal.user.id)
      .forShare()
      .executeTakeFirst()
    if (!actor?.emailVerified)
      return { personalOwnerId: null, canManageTeam: false, generation: null }
  }
  let query = db
    .selectFrom('auth.member as m')
    .innerJoin('auth.user as u', 'u.id', 'm.userId')
    .where('u.emailVerified', '=', true)
    .leftJoin('personal_organizations as p', 'p.organization_id', 'm.organizationId')
    .leftJoin('team_member_authorizations as authorization', 'authorization.member_id', 'm.id')
    .select(['m.role', 'p.user_id as personalOwnerId', 'authorization.generation'])
    .where('m.userId', '=', ctx.principal.user.id)
    .where('m.organizationId', '=', ctx.principal.organization.id)
  if (lock) query = query.forShare('m')
  const row = await query.executeTakeFirst()
  // Better Auth stores several roles comma-separated.
  const roles = row?.role.split(',').map((role) => role.trim()) ?? []
  return {
    personalOwnerId: row?.personalOwnerId ?? null,
    canManageTeam: roles.includes('owner') || roles.includes('admin'),
    generation: row?.generation ?? null,
  }
}

/** Maps constraint violations of event type writes to the caller's mistake. */
async function withWriteErrors<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (isConstraintViolation(error, SQLSTATE.checkViolation, 'event_types_group_mode_work'))
      throw new DomainError(
        'conflict',
        'group_mode_has_bookings',
        'Booking mode cannot change while confirmed bookings have not ended',
      )
    const unique = SQLSTATE.uniqueViolation
    if (
      isConstraintViolation(error, unique, 'event_types_personal_slug') ||
      isConstraintViolation(error, unique, 'event_types_team_slug')
    ) {
      throw new DomainError(
        'conflict',
        'slug_taken',
        'Another event type on this page already uses this slug',
        { cause: error },
      )
    }
    if (
      isConstraintViolation(
        error,
        SQLSTATE.foreignKeyViolation,
        'event_type_hosts_schedule_id_user_id_fkey',
      )
    ) {
      throw invalidScheduleId({ cause: error })
    }
    throw error
  }
}

/** The fields of `input` that are set, so they can be laid over defaults or current values. */
function defined(
  input: EventTypeUpdate,
  currentLocations?: LocationOption[] | null,
): Partial<Record<keyof Fields, unknown>> {
  if (input.location !== undefined && input.locations !== undefined) {
    throw new DomainError('invalid', 'invalid_locations', 'Specify location or locations, not both')
  }
  const result: Partial<Record<keyof Fields, unknown>> = {}
  for (const name of FIELD_NAMES)
    if (name !== 'location' && input[name] !== undefined) result[name] = input[name]
  if (input.location !== undefined) {
    if (currentLocations !== undefined && isLegacyLocationEcho(currentLocations, input.location))
      return result
    const location = validLocation(input.location)
    result.locations =
      currentLocations === undefined
        ? locationOptionsFromLegacy(location)
        : applyLegacyLocation(currentLocations, location)
    if (result.locations === currentLocations) delete result.locations
  }
  return result
}

const invalid = (message: string) => new DomainError('invalid', 'invalid_event_type', message)

function validFields(
  candidate: Partial<Record<keyof Fields, unknown>>,
  policy?: SuccessRedirectPolicy,
  validateRedirect = true,
  validateLocations = true,
): Fields {
  const c = candidate
  if (c.bookingMode !== 'individual' && c.bookingMode !== 'group')
    throw invalidGroup('bookingMode must be individual or group')
  if (
    c.bookingMode === 'group'
      ? !Number.isInteger(c.groupCapacity) ||
        (c.groupCapacity as number) < 2 ||
        (c.groupCapacity as number) > 100
      : c.groupCapacity !== null
  )
    throw invalidGroup(
      'Group capacity must be a whole number from 2 to 100; individual bookings require null',
    )
  const locations = validateLocations
    ? validateLocationOptions(c.locations)
    : (c.locations as LocationOption[] | null)
  const allowedDurationsMinutes =
    c.allowedDurationsMinutes === undefined ? [c.durationMinutes] : c.allowedDurationsMinutes
  // The engine's own check, so a stored event type can never make availability fail.
  engineValidation('invalid_event_type', () =>
    validateEventTypeRules(
      {
        durationMinutes: c.durationMinutes,
        allowedDurationsMinutes,
        slotStepMinutes: c.slotStepMinutes ?? undefined,
        bufferBeforeMinutes: c.bufferBeforeMinutes,
        bufferAfterMinutes: c.bufferAfterMinutes,
        minimumNoticeMinutes: c.minimumNoticeMinutes,
        bookingWindowDays: c.bookingWindowDays ?? undefined,
        maxBookingsPerDay: c.maxBookingsPerDay ?? undefined,
        maxBookingsPerWeek: c.maxBookingsPerWeek ?? undefined,
        maxBookingsPerMonth: c.maxBookingsPerMonth ?? undefined,
      },
      '',
    ),
  )
  if (typeof c.isActive !== 'boolean') throw invalid('isActive must be true or false')
  if (typeof c.isHidden !== 'boolean') throw invalid('isHidden must be true or false')
  if (typeof c.smsRemindersEnabled !== 'boolean')
    throw invalid('smsRemindersEnabled must be true or false')
  if (typeof c.allowGuests !== 'boolean') throw invalid('allowGuests must be true or false')
  const { positionMin, positionMax } = EVENT_TYPE_LIMITS
  if (
    !Number.isSafeInteger(c.position) ||
    (c.position as number) < positionMin ||
    (c.position as number) > positionMax
  ) {
    throw invalid(`position must be a whole number from ${positionMin} to ${positionMax}`)
  }
  return {
    bookingMode: c.bookingMode,
    groupCapacity: c.groupCapacity as number | null,
    slug: validSlug(c.slug),
    title: validTitle(c.title),
    description: validDescription(c.description),
    durationMinutes: c.durationMinutes as number,
    allowedDurationsMinutes: [...(allowedDurationsMinutes as number[])].sort((a, b) => a - b),
    slotStepMinutes: (c.slotStepMinutes ?? null) as number | null,
    bufferBeforeMinutes: c.bufferBeforeMinutes as number,
    bufferAfterMinutes: c.bufferAfterMinutes as number,
    minimumNoticeMinutes: c.minimumNoticeMinutes as number,
    bookingWindowDays: (c.bookingWindowDays ?? null) as number | null,
    maxBookingsPerDay: (c.maxBookingsPerDay ?? null) as number | null,
    maxBookingsPerWeek: (c.maxBookingsPerWeek ?? null) as number | null,
    maxBookingsPerMonth: (c.maxBookingsPerMonth ?? null) as number | null,
    rescheduleCutoffMinutes: validCutoff(
      c.rescheduleCutoffMinutes ?? null,
      'rescheduleCutoffMinutes',
    ),
    cancelCutoffMinutes: validCutoff(c.cancelCutoffMinutes ?? null, 'cancelCutoffMinutes'),
    location: compatLocation(locations),
    locations,
    // A policy change must not block unrelated edits. Only an explicitly supplied
    // redirect needs current-policy validation; otherwise preserve the saved value.
    successRedirect: validateRedirect
      ? validateSuccessRedirect(c.successRedirect, policy)
      : (c.successRedirect as SuccessRedirect | null),
    questions: validateQuestions(c.questions),
    isActive: c.isActive,
    isHidden: c.isHidden,
    allowGuests: c.allowGuests,
    smsRemindersEnabled: c.smsRemindersEnabled,
    position: c.position as number,
  }
}

function validSlug(value: unknown): string {
  if (typeof value !== 'string' || !SLUG_PATTERN.test(value)) {
    throw new DomainError(
      'invalid',
      'invalid_slug',
      'slug must be 1–64 lowercase letters, digits or hyphens, and start and end with a letter or digit',
    )
  }
  return value
}

/** One line of text (see text.ts). */
function validTitle(value: unknown): string {
  const max = EVENT_TYPE_LIMITS.titleMaxLength
  const title = cleanText(value, { max })
  if (title === undefined) {
    throw invalid(`title must be one line of 1–${max} characters without control characters`)
  }
  return title
}

/** Text that may span lines (see text.ts); blank means none. */
function validDescription(value: unknown): string | null {
  if (value === null || (typeof value === 'string' && value.trim() === '')) return null
  const max = EVENT_TYPE_LIMITS.descriptionMaxLength
  const description = cleanText(value, { multiline: true, max })
  if (description === undefined) {
    throw invalid(
      `description must be text of at most ${max} characters without control characters other than tabs and line breaks, or null`,
    )
  }
  return description
}

/**
 * A `scheduleId` in the body that is not one of the host's schedules. Not
 * `schedule_not_found`, which is the 404 for a schedule named in the path.
 */
const invalidScheduleId = (options?: { cause?: unknown }) =>
  new DomainError(
    'invalid',
    'invalid_schedule_id',
    "scheduleId must be one of the host's schedules",
    options,
  )

function validScheduleId(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value
  if (!isUuid(value)) throw invalidScheduleId()
  return value
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether `value` has only these keys, so a misspelled field is reported, not dropped. */
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key))

function validLocation(value: unknown): LocationSettings | null {
  if (value === null) return null
  const fail = (message: string): never => {
    throw new DomainError('invalid', 'invalid_location', message)
  }
  if (!isPlainObject(value)) return fail('location must be an object with a kind, or null')
  const { kind } = value
  const expect = (keys: readonly string[]) => {
    if (!onlyKeys(value, ['kind', ...keys])) {
      fail(
        `A ${kind} location has ${keys.length ? `only kind and ${keys.join(', ')}` : 'only a kind'}`,
      )
    }
  }
  switch (kind) {
    case 'google_meet':
    case 'zoom':
      expect(['autoCreate'])
      if (value.autoCreate !== undefined && value.autoCreate !== true)
        return fail('autoCreate must be true when specified')
      return value.autoCreate === true ? { kind, autoCreate: true } : { kind }
    case 'microsoft_teams':
      expect([])
      return { kind }
    case 'phone': {
      expect(['number', 'askInvitee'])
      if (value.askInvitee !== undefined)
        return fail('Invitee phone collection is not available yet')
      const { number } = value
      if (typeof number !== 'string' || !PHONE_NUMBER_PATTERN.test(number)) {
        return fail('location.number must be a phone number in E.164 format, e.g. +14155550123')
      }
      return { kind, number }
    }
    case 'in_person': {
      expect(['address'])
      const max = EVENT_TYPE_LIMITS.addressMaxLength
      const address = cleanText(value.address, { max })
      if (address === undefined) {
        return fail(
          `location.address must be one line of 1–${max} characters without control characters`,
        )
      }
      return { kind, address }
    }
    case 'link': {
      expect(['url'])
      const max = EVENT_TYPE_LIMITS.urlMaxLength
      // Checked as given, like other text (the parser would silently drop tabs and line
      // breaks), then stored in its parsed, normalized form.
      const given = cleanText(value.url, { max })
      const href = given !== undefined && URL.canParse(given) ? new URL(given) : undefined
      if (!href || !['http:', 'https:'].includes(href.protocol) || href.href.length > max) {
        return fail(
          `location.url must be an http or https URL of at most ${max} characters without control characters`,
        )
      }
      return { kind, url: href.href }
    }
    default:
      return fail(`location.kind must be one of ${LOCATION_KINDS.join(', ')}`)
  }
}

function fieldsOf(row: {
  booking_mode: string
  group_capacity: number | null
  slug: string
  title: string
  description: string | null
  duration_minutes: number
  allowed_durations_minutes: number[]
  slot_step_minutes: number | null
  buffer_before_minutes: number
  buffer_after_minutes: number
  minimum_notice_minutes: number
  booking_window_days: number | null
  max_bookings_per_day: number | null
  max_bookings_per_week: number | null
  max_bookings_per_month: number | null
  reschedule_cutoff_minutes: number | null
  cancel_cutoff_minutes: number | null
  location: Json | null
  locations: Json | null
  success_redirect: Json | null
  questions: Json
  is_active: boolean
  is_hidden: boolean
  allow_guests: boolean
  sms_reminders_enabled: boolean
  position: number
}): Fields {
  const locations =
    (row.locations as LocationOption[] | null) ??
    locationOptionsFromLegacy(row.location as EventTypeLocation | null)
  return {
    bookingMode: row.booking_mode as 'individual' | 'group',
    groupCapacity: row.group_capacity,
    slug: row.slug,
    title: row.title,
    description: row.description,
    durationMinutes: row.duration_minutes,
    allowedDurationsMinutes: [...row.allowed_durations_minutes].sort((a, b) => a - b),
    slotStepMinutes: row.slot_step_minutes,
    bufferBeforeMinutes: row.buffer_before_minutes,
    bufferAfterMinutes: row.buffer_after_minutes,
    minimumNoticeMinutes: row.minimum_notice_minutes,
    bookingWindowDays: row.booking_window_days,
    maxBookingsPerDay: row.max_bookings_per_day,
    maxBookingsPerWeek: row.max_bookings_per_week,
    maxBookingsPerMonth: row.max_bookings_per_month,
    rescheduleCutoffMinutes: row.reschedule_cutoff_minutes,
    cancelCutoffMinutes: row.cancel_cutoff_minutes,
    location: compatLocation(locations),
    locations,
    successRedirect: row.success_redirect as unknown as SuccessRedirect | null,
    questions: parseQuestions(row.questions),
    isActive: row.is_active,
    isHidden: row.is_hidden,
    allowGuests: row.allow_guests,
    smsRemindersEnabled: row.sms_reminders_enabled,
    position: row.position,
  }
}

/**
 * The columns of a new event type. Unset change deadlines are left to the column default
 * (NULL), so creation writes nothing the schema before them lacks (upgrade tests write
 * through the application at earlier schema versions).
 */
function insertColumns(fields: Fields) {
  const { reschedule_cutoff_minutes, cancel_cutoff_minutes, ...rest } = columns(fields)
  return {
    ...rest,
    ...(reschedule_cutoff_minutes !== null && { reschedule_cutoff_minutes }),
    ...(cancel_cutoff_minutes !== null && { cancel_cutoff_minutes }),
  }
}

function columns(fields: Fields) {
  return {
    booking_mode: fields.bookingMode,
    group_capacity: fields.groupCapacity,
    slug: fields.slug,
    title: fields.title,
    description: fields.description,
    duration_minutes: fields.durationMinutes,
    allowed_durations_minutes: fields.allowedDurationsMinutes,
    slot_step_minutes: fields.slotStepMinutes,
    buffer_before_minutes: fields.bufferBeforeMinutes,
    buffer_after_minutes: fields.bufferAfterMinutes,
    minimum_notice_minutes: fields.minimumNoticeMinutes,
    booking_window_days: fields.bookingWindowDays,
    max_bookings_per_day: fields.maxBookingsPerDay,
    max_bookings_per_week: fields.maxBookingsPerWeek,
    max_bookings_per_month: fields.maxBookingsPerMonth,
    reschedule_cutoff_minutes: fields.rescheduleCutoffMinutes,
    cancel_cutoff_minutes: fields.cancelCutoffMinutes,
    location: fields.location === null ? null : jsonb(fields.location),
    locations: fields.locations === null ? null : jsonb(fields.locations),
    success_redirect: fields.successRedirect === null ? null : jsonb(fields.successRedirect),
    questions: jsonb(fields.questions),
    is_active: fields.isActive,
    is_hidden: fields.isHidden,
    allow_guests: fields.allowGuests,
    sms_reminders_enabled: fields.smsRemindersEnabled,
    position: fields.position,
  }
}

function toEventType(row: EventTypeRow, ctx: ServiceContext): EventType {
  const fields = fieldsOf(row)
  return {
    id: row.id,
    organizationId: row.organization_id,
    ownerUserId: row.owner_user_id,
    ...fields,
    payment: (row.payment ?? null) as unknown as EventPayment | null,
    recurrence: readEventRecurrence(row.recurrence),
    smsRemindersAvailable: ctx.smsRemindersAvailable ?? false,
    paymentAvailability: paymentAvailability(
      {
        personal: ctx.principal.organization.personal && row.owner_user_id !== null,
        schedulingType: row.scheduling_type,
        bookingMode: row.booking_mode,
        hostCount: row.hosts.length,
        allowGuests: row.allow_guests,
        waitlistEnabled: row.waitlist_enabled,
        recurringEnabled: row.recurrence != null,
        locationKinds: fields.locations?.map(({ kind }) => kind) ?? [],
      },
      ctx.paidBookingAvailability,
    ),
    notifications: parseNotifications(row.notifications),
    waitlist: { enabled: row.waitlist_enabled },
    schedulingType: row.scheduling_type as SchedulingType,
    roundRobinActive: row.scheduling_type === 'round_robin' && row.round_robin_active,
    hosts: row.hosts,
    ...(row.zoom_connection_id ? { zoomConnectionId: row.zoom_connection_id } : {}),
    conferenceOrganizer: row.conference_organizer_user_id
      ? { userId: row.conference_organizer_user_id }
      : null,
    scheduleId: row.schedule_id,
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  }
}

const invalidHosts = (
  message = 'hosts must name distinct current verified members: one individual host or two to eight collective hosts',
) => new DomainError('invalid', 'invalid_hosts', message)

function validHosts(value: unknown, mode: string, personalOwnerId: string | null): string[] {
  if (mode !== 'individual' && mode !== 'collective' && mode !== 'round_robin')
    throw invalidHosts('This scheduling mode cannot be configured')
  if (
    !Array.isArray(value) ||
    value.length < (mode === 'collective' ? 2 : 1) ||
    value.length > (mode === 'individual' ? 1 : 8)
  )
    throw invalidHosts()
  const ids: string[] = []
  for (const host of value) {
    if (!isPlainObject(host) || !onlyKeys(host, ['userId']) || !isUuid(host.userId))
      throw invalidHosts()
    ids.push((host.userId as string).toLowerCase())
  }
  if (new Set(ids).size !== ids.length) throw invalidHosts()
  if (personalOwnerId !== null && (mode !== 'individual' || ids[0] !== personalOwnerId))
    throw invalidHosts('Personal event types must be hosted by their owner')
  return ids.sort()
}

/** Host assignment exposes names and stable member/user IDs to current owners/admins. */
export async function listEventTypeHosts(
  ctx: ServiceContext,
  input: CatalogPageInput = {},
): Promise<CatalogPage<{ id: string; memberId: string; name: string }>> {
  if (!ctx.principal.customRoleAuthorization?.credential) return readEventTypeHosts(ctx, input)
  return ctx.db
    .transaction()
    .setIsolationLevel('repeatable read')
    .execute((db) => readEventTypeHosts({ ...ctx, db }, input))
}

async function readEventTypeHosts(ctx: ServiceContext, input: CatalogPageInput) {
  const current = await access(ctx.db, ctx)
  if (
    current.personalOwnerId !== ctx.principal.user.id &&
    !(await managedEventAccess(ctx.db, ctx, current, ['event_types.list_host_candidates']))
  )
    throw insufficientRole()
  const { limit, after } = checkedCatalogPage(input)
  let query = ctx.db
    .selectFrom('auth.member as m')
    .innerJoin('auth.user as u', 'u.id', 'm.userId')
    .select(['u.id', 'm.id as memberId', 'u.name'])
    .where('m.organizationId', '=', ctx.principal.organization.id)
    .where('u.emailVerified', '=', true)
  if (after !== undefined) query = query.where('u.id', '>', after)
  return catalogPage(
    await query
      .orderBy('u.id')
      .limit(limit + 1)
      .execute(),
    limit,
  )
}

/** Explicit activation; metadata saves and mode changes never invoke this operation. */
export async function activateRoundRobin(ctx: ServiceContext, id: string): Promise<EventType> {
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id, id)
    await lockOrganization(trx, ctx.principal.organization.id)
    const row = await visibleRow(trx, ctx, id, { lock: true })
    await assertCanWrite(trx, ctx, row, true, ['event_types.activate_round_robin'])
    if (row.owner_user_id !== null || row.scheduling_type !== 'round_robin')
      throw invalidHosts('Only team round-robin configurations can be activated')
    const hosts = await trx
      .selectFrom('event_type_hosts')
      .select(['user_id', 'schedule_id'])
      .where('event_type_id', '=', row.id)
      .orderBy('user_id')
      .execute()
    const ids = validHosts(
      hosts.map((host) => ({ userId: host.user_id })),
      'round_robin',
      null,
    )
    if (hosts.some((host) => host.schedule_id !== null)) throw invalidScheduleId()
    await assertHosts(trx, row.organization_id, ids, true, ctx.scimResourcesEnabled === true)
    await admission(trx, row.organization_id, 'team.roundRobin')
    const activated = await trx
      .insertInto('round_robin_state')
      .values({ event_type_id: row.id, enabled: true })
      .onConflict((conflict) =>
        conflict
          .column('event_type_id')
          .doUpdateSet({ enabled: true })
          .where('round_robin_state.enabled', '=', false),
      )
      .returning('enabled')
      .executeTakeFirst()
    if (activated)
      await trx
        .updateTable('event_types')
        .set({ recurrence_revision: nextRecurrenceRevision })
        .where('id', '=', row.id)
        .execute()
    await auditEventType(ctx, trx, row.id, 'event_type.round_robin_activated')
    return toEventType(await loadEventType(trx, row.id), ctx)
  })
}

function validOrganizer(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return value
  if (!isPlainObject(value) || !onlyKeys(value, ['userId']) || !isUuid(value.userId))
    throw new DomainError('invalid', 'invalid_conference_organizer')
  return (value.userId as string).toLowerCase()
}
function validZoomConnection(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return value
  if (!isUuid(value))
    throw new DomainError('invalid', 'invalid_zoom_connection', 'Choose your own Zoom connection.')
  return (value as string).toLowerCase()
}

async function hasLiveEventTypeSession(db: Db, ctx: ServiceContext): Promise<boolean> {
  if (ctx.principal.kind !== 'session') return false
  const session = await db
    .selectFrom('auth.session')
    .select('id')
    .where('id', '=', ctx.principal.sessionId)
    .where('userId', '=', ctx.principal.user.id)
    .where('expiresAt', '>', new Date(ctx.now().epochMilliseconds))
    .forShare()
    .executeTakeFirst()
  return session !== undefined
}

// REST and MCP create/update share this validation; the CLI delegates to MCP.
// Cal.com imports only static locations (or null), never automatic providers. Older
// writes rejected multi-host automatic Meet before organizers were introduced, and
// automatic Zoom has always required an individual host. Thus collective Meet with
// no organizer and round-robin automatic Zoom cannot originate from supported writes;
// booking readiness need not preserve historical error codes for those invalid rows.
async function validateConference(
  db: Db,
  ctx: ServiceContext,
  locations: LocationOption[] | null,
  mode: string,
  hosts: string[],
  selected: string | null,
  eventTypeId?: string,
  {
    zoomConnectionId,
    authorizeZoom = true,
    authorizeTeams = true,
  }: {
    zoomConnectionId?: string | null
    authorizeZoom?: boolean
    authorizeTeams?: boolean
  } = {},
) {
  if (selected !== null && (mode !== 'collective' || !hosts.includes(selected)))
    throw new DomainError(
      'invalid',
      'invalid_conference_organizer',
      'Choose an organizer from the required hosts.',
    )
  if (locations?.some(microsoftTeamsLocation)) {
    const [host] = hosts
    if (mode !== 'individual' || !host || hosts.length !== 1)
      throw new DomainError(
        'invalid',
        'microsoft_teams_host_policy',
        'Microsoft Teams requires individual scheduling with one host.',
      )
    if (
      authorizeTeams &&
      (host !== ctx.principal.user.id || !(await hasLiveEventTypeSession(db, ctx)))
    )
      throw new DomainError(
        'forbidden',
        'microsoft_teams_host_session_required',
        'The assigned host must configure Microsoft Teams in their own signed-in session.',
      )
    if (
      !ctx.microsoftCalendarEnabled ||
      !(await hasMicrosoftTeamsDestination(db, host, eventTypeId))
    )
      throw new DomainError(
        'conflict',
        'microsoft_teams_calendar_unavailable',
        'The host needs a connected Microsoft calendar selected for booking writeback.',
      )
  }
  if (locations?.some(automaticZoom)) {
    if (mode !== 'individual' || hosts.length !== 1)
      throw new DomainError(
        'invalid',
        'automatic_zoom_host_policy',
        'Automatic Zoom requires one explicitly authorized host.',
      )
    if (authorizeZoom) {
      if (hosts[0] !== ctx.principal.user.id)
        throw new DomainError(
          'forbidden',
          'zoom_host_session_required',
          'Only the host can choose their Zoom connection.',
        )
      if (ctx.principal.kind === 'session' && !(await hasLiveEventTypeSession(db, ctx)))
        throw new DomainError(
          'forbidden',
          'zoom_host_session_required',
          'Sign in again before choosing a private Zoom connection.',
        )
      if (ctx.principal.kind === 'api_key')
        await requireActiveApiKey(db, ctx.principal, () => ctx.now().epochMilliseconds)
      await requireZoomConnection(db, hosts[0] as string, zoomConnectionId, ctx.automaticZoom)
    }
  }
  if (!locations?.some(automaticMeet)) return
  if (mode === 'round_robin') await eligibleMeetHosts(db, hosts, eventTypeId, ctx.automaticMeet)
  else
    await requireMeetDestination(
      db,
      meetOrganizer(mode, hosts, selected) as string,
      eventTypeId,
      ctx.automaticMeet,
    )
}

async function auditEventType(
  ctx: ServiceContext,
  trx: Db,
  id: string,
  action:
    | 'event_type.created'
    | 'event_type.updated'
    | 'event_type.deleted'
    | 'event_type.notifications_updated'
    | 'event_type.waitlist_updated'
    | 'event_type.round_robin_activated',
) {
  await writeAuditEvent(trx, {
    organizationId: ctx.principal.organization.id,
    ...auditActor(ctx.principal),
    action,
    targetType: 'event_type',
    targetId: id,
    requestId: ctx.requestId,
  })
}

const invalidGroup = (message: string) =>
  new DomainError('invalid', 'invalid_group_configuration', message)
function validateGroupConfiguration(fields: Fields, schedulingType: string) {
  if (fields.bookingMode !== 'group') return
  if (schedulingType !== 'individual') throw invalidGroup('Group bookings require a single host')
  if (fields.allowGuests) throw invalidGroup('Group bookings cannot allow guests')
  const location = fields.locations?.find((option) => option.isDefault) ?? fields.locations?.[0]
  if (location?.kind === 'phone' && 'askInvitee' in location)
    throw invalidGroup('Group bookings require a shared location, not an invitee phone number')
}
