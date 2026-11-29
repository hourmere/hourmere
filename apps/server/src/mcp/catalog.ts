// Owner configuration discovery and notification settings, using shared REST services and schemas.
import { z } from '@hono/zod-openapi'
import type { Db } from '@hourmere/db'
import {
  DEFAULT_CATALOG_PAGE_SIZE,
  EVENT_TYPE_LIMITS,
  getEventType,
  getProfile,
  getSchedule,
  getScheduleAvailability,
  listEventTypeCatalog,
  listScheduleCatalog,
  MAX_CATALOG_PAGE_SIZE,
  NotificationSettingsSchema,
  putProfile,
  SCHEDULE_NAME_MAX_LENGTH,
  type ServiceContext,
  saveScheduleAvailability,
  updateEventType,
} from '@hourmere/scheduling'
import { EventType } from '../routes/event-types.ts'
import { Profile, ProfileInput } from '../routes/profile.ts'
import { Schedule, ScheduleAvailability, ScheduleAvailabilityInput } from '../routes/schedules.ts'
import { defineTool, type McpCaller, type Tool } from './tools.ts'

const PageInput = z.strictObject({
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_CATALOG_PAGE_SIZE)
    .optional()
    .openapi({
      description: `Maximum summaries in this page (default ${DEFAULT_CATALOG_PAGE_SIZE}, maximum ${MAX_CATALOG_PAGE_SIZE})`,
    }),
  after: z.uuid().optional().openapi({
    description: 'Exclusive nextAfter from the previous page; keep the same key and organization',
  }),
})
const IdInput = z.strictObject({
  id: z.uuid().openapi({ description: 'The id from the corresponding list tool' }),
})
const EventTypeSummary = z.object({
  id: z.uuid(),
  organizationId: z.uuid(),
  ownerUserId: z.uuid().nullable(),
  slug: z.string().max(EVENT_TYPE_LIMITS.slugMaxLength),
  title: z.string().max(EVENT_TYPE_LIMITS.titleMaxLength),
  durationMinutes: z.number().int(),
  schedulingType: z.enum(['individual', 'round_robin', 'collective']),
  isActive: z.boolean(),
  isHidden: z.boolean(),
  allowGuests: z.boolean(),
  smsRemindersEnabled: z.boolean(),
  position: z.number().int(),
})
const ScheduleSummary = z.object({
  id: z.uuid(),
  name: z.string().max(SCHEDULE_NAME_MAX_LENGTH),
  timeZone: z.string().max(64),
  isDefault: z.boolean(),
})
const page = <T extends z.ZodType>(item: T) =>
  z.object({
    data: z.array(item).max(MAX_CATALOG_PAGE_SIZE),
    nextAfter: z.uuid().nullable(),
  })
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}

export function catalogTools({
  db,
  smsRemindersAvailable,
  paidBookingAvailability,
  followUpHostNotesEnabled,
}: {
  db: Db
  smsRemindersAvailable?: boolean | undefined
  paidBookingAvailability?: ServiceContext['paidBookingAvailability']
  followUpHostNotesEnabled?: boolean | undefined
}): Tool[] {
  const context = (principal: McpCaller): ServiceContext => ({
    db,
    principal,
    ...(principal.scimResourcesEnabled && { scimResourcesEnabled: true }),
    now: () => Temporal.Now.instant(),
    smsRemindersAvailable,
    paidBookingAvailability,
    followUpHostNotesEnabled,
  })
  return [
    defineTool({
      name: 'get_profile',
      title: 'Get my profile',
      description:
        "Reads your booking-page handle, IANA time zone, language, and clock and week start preferences, as GET /api/v1/profile does. The handle is used with an event type's slug in find_available_slots. profile_not_found means you have not created a profile yet.",
      input: z.strictObject({}),
      output: Profile,
      annotations,
      async run(_args, call) {
        return getProfile(context(call.caller))
      },
    }),
    defineTool({
      name: 'update_profile',
      title: 'Update my profile',
      description:
        'Creates or updates your own profile as PUT /api/v1/profile does. Use get_profile to reuse your current handle, timeZone and locale. Changing the handle changes your public booking URLs. Optional clock and weekStart affect only your signed-in app. Omitted preferences keep their existing values, or default to auto for a new profile. Requires a full API key or an authorized MCP OAuth grant.',
      input: ProfileInput,
      output: Profile,
      annotations: { ...annotations, readOnlyHint: false, destructiveHint: true },
      async run(args, call) {
        const { profile } = await putProfile(context(call.caller), args)
        return profile
      },
    }),
    defineTool({
      name: 'list_event_types',
      title: 'List my event types',
      description: `Compact summaries of visible event type configurations in the key's organization: team types and your own personal types, including inactive configurations. Sorted by id, up to limit (default ${DEFAULT_CATALOG_PAGE_SIZE}, maximum ${MAX_CATALOG_PAGE_SIZE}); pass after=nextAfter until null. Pages are recalculated and exclude deleted types. Use get_event_type for questions, location and rules; find_available_slots checks current public availability.`,
      input: PageInput,
      output: page(EventTypeSummary),
      annotations,
      async run(args, call) {
        return listEventTypeCatalog(context(call.caller), args)
      },
    }),
    defineTool({
      name: 'get_event_type',
      title: 'Get an event type',
      description:
        "Reads a visible event type's full configuration (questions, location, schedule, booking rules and notification settings) by id from list_event_types, with the same ownership and organization boundaries as GET /api/v1/event-types/{id}.",
      input: IdInput,
      output: EventType,
      annotations,
      async run(args, call) {
        return getEventType(context(call.caller), args.id)
      },
    }),
    defineTool({
      name: 'set_event_type_notifications',
      title: 'Set event type notifications',
      description:
        'Replaces reminders and follow-ups for future bookings and returns the full event type, as PUT /api/v1/event-types/{id}/notifications does. Supply both arrays; empty arrays disable these messages. At most 5 reminders and 3 follow-ups, each 5 to 43200 integer minutes before the start or after the end. IDs are unique across both arrays; offsets are unique within each. Select at least one recipient class. Only follow-ups accept an optional plain-text hostNote (at most 2000 UTF-16 code units, normalized); an operator may disable host notes. Personal types require their owner; team types require an owner or admin. Requires a full API key or an authorized MCP OAuth grant. Sends no immediate email and leaves existing bookings unchanged.',
      input: z.strictObject({ ...IdInput.shape, notifications: NotificationSettingsSchema }),
      output: EventType,
      annotations: { ...annotations, readOnlyHint: false },
      async run(args, call) {
        return updateEventType(context(call.caller), args.id, {
          notifications: args.notifications,
        })
      },
    }),
    defineTool({
      name: 'list_schedules',
      title: 'List my schedules',
      description: `Compact summaries of your working-hours schedules (id, name, IANA timeZone, isDefault), sorted by id. Schedules belong to your user and follow you across organizations. Up to limit (default ${DEFAULT_CATALOG_PAGE_SIZE}, maximum ${MAX_CATALOG_PAGE_SIZE}); pass after=nextAfter until null. Use get_schedule for weekly hours.`,
      input: PageInput,
      output: page(ScheduleSummary),
      annotations,
      async run(args, call) {
        return listScheduleCatalog(context(call.caller), args)
      },
    }),
    defineTool({
      name: 'get_schedule_availability',
      title: 'Get complete availability',
      description:
        'Reads your schedule, all date overrides and their opaque version in one consistent snapshot. Use its version as expectedVersion when saving with save_schedule_availability. Requires full or read API key scope.',
      input: IdInput,
      output: ScheduleAvailability,
      annotations,
      async run(args, call) {
        return ScheduleAvailability.parse(
          await getScheduleAvailability(context(call.caller), args.id),
        )
      },
    }),
    defineTool({
      name: 'save_schedule_availability',
      title: 'Save complete availability',
      description:
        'Atomically saves your schedule and replaces all date overrides. Supply id, name, timeZone, weeklyHours, overrides and expectedVersion from get_schedule_availability; isDefault is optional. Empty override intervals make that date unavailable; omitted overrides are removed and those dates resume weekly hours. Confirm with the user before removing overrides. At most 10,000 overrides; excess returns too_many_overrides. Stale versions return schedule_conflict without changes; reread and reconcile before retrying. Requires full API key scope or authorized MCP OAuth.',
      input: ScheduleAvailabilityInput.extend(IdInput.shape),
      output: ScheduleAvailability,
      annotations: { ...annotations, readOnlyHint: false, destructiveHint: true },
      async run({ id, ...input }, call) {
        return ScheduleAvailability.parse(
          await saveScheduleAvailability(context(call.caller), id, input),
        )
      },
    }),
    defineTool({
      name: 'get_schedule',
      title: 'Get my schedule',
      description:
        'Reads one of your schedules by id from list_schedules, including weekly working hours in its IANA time zone (monday to sunday; HH:MM local start/end, end may be 24:00). Date overrides are separate from weekly hours. Same ownership as GET /api/v1/schedules/{id}.',
      input: IdInput,
      output: Schedule,
      annotations,
      async run(args, call) {
        // Normalize the core's readonly weekly-hour arrays through the shared response shape.
        return Schedule.parse(await getSchedule(context(call.caller), args.id))
      },
    }),
  ]
}
