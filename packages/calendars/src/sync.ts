import { InvalidApiKeyError, type Principal } from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { DomainError } from '@hourmere/scheduling/errors'
import { sql } from 'kysely'
import { z } from 'zod'
import { configureCalDavCalendar, syncCalDavCalendar } from './caldav-sync.ts'
import { CalDavError } from './caldav-transport.ts'
import { configureCalDavWriteCalendar } from './caldav-write-selection.ts'
import { calendarEncryptionKey, encryptCredential } from './credentials.ts'
import { GOOGLE_CALENDAR_SYNC_SCOPES, GoogleCalendarError } from './google.ts'
import { GoogleCalendarRemoved, type GoogleEvent, GoogleSyncReset } from './google-events.ts'
import {
  type CalendarDeps,
  lockUser,
  readTokens,
  requireCalendarSession,
  tokenAad,
} from './index.ts'
import { hasMicrosoftCalendarListAccess, hasMicrosoftCalendarWriteAccess } from './microsoft.ts'
import { syncMicrosoftCalendar } from './microsoft-sync.ts'
import { CalendarProviderError } from './provider.ts'

export const SYNC_MAX_AGE_MS = 10 * 60_000
// v2 retains all-day dates. Never extend a v1 snapshot of calendar-zone instant ranges.
const cursor = z.object({
  version: z.literal(2),
  start: z.string(),
  end: z.string(),
  token: z.string().min(1).max(4096),
  timeZone: z.string().nullable(),
})
export type CalendarSyncState = z.infer<typeof cursor>
const failure = () => new GoogleCalendarError('provider_unavailable')

/**
 * Keep deletion/disconnect behind the owner key-share lock, and serialize token rotations
 * through this connection row. Booking verification share-locks the owner without waiting
 * for a provider network call. Network errors retain refreshed credentials on commit.
 */
export async function useGoogleConnection<T>(
  deps: CalendarDeps,
  id: string,
  signal: AbortSignal,
  work: (trx: Db, accessToken: string, userId: string) => Promise<T>,
  principal?: Principal,
): Promise<T | undefined> {
  if (!deps.google) return undefined
  const google = deps.google
  const owner = await deps.db
    .selectFrom('calendar_connections')
    .select('user_id')
    .where('id', '=', id)
    .executeTakeFirst()
  if (!owner) return undefined
  const result = await deps.db.transaction().execute(async (trx) => {
    if (principal) await lockUser(trx, principal, deps.now ?? Date.now, 'key_share')
    else
      await trx
        .selectFrom('auth.user')
        .select('id')
        .where('id', '=', owner.user_id)
        .forKeyShare()
        .execute()
    const connection = await trx
      .selectFrom('calendar_connections')
      .selectAll()
      .where('id', '=', id)
      .where('provider', '=', 'google')
      .forUpdate()
      .executeTakeFirst()
    if (!connection) return { ok: true as const, value: undefined }
    try {
      if (connection.status !== 'active') throw new GoogleCalendarError('needs_reauth')
      if (!GOOGLE_CALENDAR_SYNC_SCOPES.every((scope) => connection.scopes.includes(scope)))
        throw new GoogleCalendarError('permissions_missing')
      const key = calendarEncryptionKey(google.encryptionKey)
      const previous = readTokens(
        key,
        owner.user_id,
        connection.external_account_id,
        connection.credentials,
      )
      let accessToken = previous.accessToken
      if (previous.expiresAt <= (deps.now ?? Date.now)() + 60_000) {
        const next = await google.client.refresh(previous.refreshToken, signal)
        const scopes = next.scopes ?? connection.scopes
        const credentials = encryptCredential(
          key,
          tokenAad(owner.user_id, connection.external_account_id),
          JSON.stringify({
            accessToken: next.accessToken,
            refreshToken: next.refreshToken ?? previous.refreshToken,
            expiresAt: next.expiresAt,
          }),
        )
        await trx
          .updateTable('calendar_connections')
          .set({ credentials, scopes })
          .where('id', '=', id)
          .execute()
        if (!GOOGLE_CALENDAR_SYNC_SCOPES.every((scope) => scopes.includes(scope)))
          throw new GoogleCalendarError('permissions_missing')
        accessToken = next.accessToken
      }
      const value = await work(trx, accessToken, owner.user_id)
      // Only a transient failure clears itself. A permissions failure recorded by one booking
      // write stays visible while unrelated busy syncs and writes on the same connection
      // succeed; reconnecting clears it and queues recovery of the copies that were refused.
      await trx
        .updateTable('calendar_connections')
        .set({ last_error: null })
        .where('id', '=', id)
        .where('last_error', '=', 'provider_unavailable')
        .execute()
      return { ok: true as const, value }
    } catch (error) {
      if (!(error instanceof GoogleCalendarError)) throw error
      await trx
        .updateTable('calendar_connections')
        .set({
          last_error: error.code,
          ...(error.code === 'needs_reauth' ? { status: 'needs_reauth' } : {}),
        })
        .where('id', '=', id)
        .execute()
      return { ok: false as const, error }
    }
  })
  if (!result.ok) throw result.error
  return result.value
}

function eventInstant(
  value: NonNullable<GoogleEvent['start']>,
  zone: string | null,
): Temporal.Instant {
  try {
    if (!value.dateTime) throw failure()
    try {
      return Temporal.Instant.from(value.dateTime)
    } catch {
      return Temporal.PlainDateTime.from(value.dateTime)
        .toZonedDateTime(value.timeZone ?? zone ?? '', { disambiguation: 'reject' })
        .toInstant()
    }
  } catch {
    throw failure()
  }
}
export function eventPeriod(
  event: GoogleEvent,
  zone: string | null,
): { kind: 'timed' | 'all_day'; start: string; end: string } | null {
  if (
    event.status === 'cancelled' ||
    event.transparency === 'transparent' ||
    event.attendees?.some((a) => a.self && a.responseStatus === 'declined')
  )
    return null
  if (!event.start || !event.end) throw failure()
  if (Boolean(event.start.date) !== Boolean(event.end.date)) throw failure()
  if (event.start.date && event.end.date) {
    try {
      if (
        event.start.dateTime ||
        event.end.dateTime ||
        !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(event.start.date) ||
        !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(event.end.date)
      )
        throw failure()
      const start = Temporal.PlainDate.from(event.start.date)
      const end = Temporal.PlainDate.from(event.end.date)
      if (Temporal.PlainDate.compare(end, start) <= 0) throw failure()
      return { kind: 'all_day', start: start.toString(), end: end.toString() }
    } catch {
      throw failure()
    }
  }
  const start = eventInstant(event.start, zone)
  const end = eventInstant(event.end, zone)
  if (Temporal.Instant.compare(end, start) <= 0) throw failure()
  return {
    kind: 'timed',
    start: start.round({ smallestUnit: 'millisecond', roundingMode: 'floor' }).toString(),
    end: end.round({ smallestUnit: 'millisecond', roundingMode: 'ceil' }).toString(),
  }
}

/** Full/expanded snapshot first, then deltas. A daily new window covers the next 400 days. */
export async function syncGoogleCalendar(
  deps: CalendarDeps,
  calendarId: string,
  signal = AbortSignal.timeout(60_000),
  principal?: Principal,
) {
  const owned = await deps.db
    .selectFrom('calendars')
    .select(['connection_id', 'sync_error'])
    .where('id', '=', calendarId)
    .executeTakeFirst()
  if (!owned || !deps.google) return
  // Jobs queued before removal should not even refresh credentials.
  if (!principal && owned.sync_error === 'calendar_removed') return
  const client = deps.google.client
  const removed = () => new DomainError('conflict', 'google_calendar_removed')
  try {
    const failure = await useGoogleConnection(
      deps,
      owned.connection_id,
      signal,
      async (trx, accessToken) => {
        const calendar = await trx
          .selectFrom('calendars')
          .selectAll()
          .where('id', '=', calendarId)
          .where('check_conflicts', '=', true)
          .executeTakeFirst()
        if (!calendar) return
        if (calendar.sync_error === 'calendar_removed') return principal ? removed() : undefined
        const now = Temporal.Instant.fromEpochMilliseconds((deps.now ?? Date.now)())
        const day = now.toZonedDateTimeISO('UTC').toPlainDate().toZonedDateTime('UTC').toInstant()
        const start = day.subtract({ hours: 72 }).toString()
        const end = day.add({ hours: 403 * 24 }).toString()
        // Google filters date-only events in the calendar zone. Fetch beyond our
        // advertised instant coverage so a different schedule zone keeps its edge days.
        const fetchWindow = {
          start: Temporal.Instant.from(start).subtract({ hours: 48 }).toString(),
          end: Temporal.Instant.from(end).add({ hours: 48 }).toString(),
        }
        const saved = cursor.safeParse(calendar.sync_state)
        let incremental =
          saved.success &&
          saved.data.start === start &&
          saved.data.end === end &&
          saved.data.timeZone === calendar.time_zone
        let page: Awaited<ReturnType<typeof client.events>>
        let timeZone = calendar.time_zone
        try {
          page = await client
            .events(
              accessToken,
              calendar.external_id,
              {
                ...fetchWindow,
                token: incremental && saved.success ? saved.data.token : undefined,
              },
              signal,
            )
            .catch((error: unknown) => {
              if (!(error instanceof GoogleSyncReset)) throw error
              incremental = false
              return client.events(accessToken, calendar.external_id, fetchWindow, signal)
            })
          // Offset-less timed events use the collection timezone, which can be newer than
          // the list metadata. Rebuild them when it changes, even after an empty delta.
          timeZone = page.timeZone ?? calendar.time_zone
          if (incremental && page.timeZone !== null && page.timeZone !== calendar.time_zone) {
            incremental = false
            page = await client.events(accessToken, calendar.external_id, fetchWindow, signal)
            timeZone = page.timeZone ?? timeZone
          }
        } catch (error) {
          if (!(error instanceof GoogleCalendarRemoved)) throw error
          // Commit the calendar-local failure under the same lock as list refresh.
          await trx
            .updateTable('calendars')
            .set({ sync_error: error.code })
            .where('id', '=', calendarId)
            .execute()
          return principal ? removed() : undefined
        }
        // Validate every interval before changing the snapshot; partial pages never become live.
        const events = page.items.map((event) => ({
          id: event.id,
          period: eventPeriod(event, timeZone),
        }))
        if (!incremental)
          await trx.deleteFrom('calendar_busy').where('calendar_id', '=', calendarId).execute()
        // A date can overlap the covered instant window in any schedule timezone.
        // Keep the neighboring UTC dates too; expand them only during availability.
        const firstDate = Temporal.Instant.from(start)
          .toZonedDateTimeISO('UTC')
          .toPlainDate()
          .subtract({ days: 1 })
        const lastDate = Temporal.Instant.from(end)
          .toZonedDateTimeISO('UTC')
          .toPlainDate()
          .add({ days: 1 })
        for (const event of events) {
          if (
            !event.period ||
            (event.period.kind === 'all_day'
              ? Temporal.PlainDate.compare(Temporal.PlainDate.from(event.period.end), firstDate) <=
                  0 ||
                Temporal.PlainDate.compare(Temporal.PlainDate.from(event.period.start), lastDate) >=
                  0
              : Temporal.Instant.compare(
                  Temporal.Instant.from(event.period.end),
                  Temporal.Instant.from(start),
                ) <= 0 ||
                Temporal.Instant.compare(
                  Temporal.Instant.from(event.period.start),
                  Temporal.Instant.from(end),
                ) >= 0)
          ) {
            await trx
              .deleteFrom('calendar_busy')
              .where('calendar_id', '=', calendarId)
              .where('external_event_id', '=', event.id)
              .execute()
          } else {
            await trx
              .insertInto('calendar_busy')
              .values({
                calendar_id: calendarId,
                external_event_id: event.id,
                period:
                  event.period.kind === 'timed'
                    ? sql<string>`tstzrange(${event.period.start}::timestamptz,${event.period.end}::timestamptz,'[)')`
                    : null,
                all_day_start: event.period.kind === 'all_day' ? event.period.start : null,
                all_day_end: event.period.kind === 'all_day' ? event.period.end : null,
              })
              .onConflict((oc) =>
                oc.columns(['calendar_id', 'external_event_id']).doUpdateSet((eb) => ({
                  period: eb.ref('excluded.period'),
                  all_day_start: eb.ref('excluded.all_day_start'),
                  all_day_end: eb.ref('excluded.all_day_end'),
                })),
              )
              .execute()
          }
        }
        await trx
          .updateTable('calendars')
          .set({
            sync_state: JSON.stringify({ version: 2, start, end, token: page.token, timeZone }),
            time_zone: timeZone,
            last_synced_at: new Date(now.epochMilliseconds),
            sync_error: null,
          })
          .where('id', '=', calendarId)
          .execute()
      },
      principal,
    )
    if (failure) throw failure
  } catch (error) {
    if (error instanceof InvalidApiKeyError || error instanceof DomainError) throw error
    await deps.db
      .updateTable('calendars')
      .set({
        sync_error: error instanceof GoogleCalendarError ? error.code : 'provider_unavailable',
      })
      .where('id', '=', calendarId)
      .where('sync_error', 'is distinct from', 'calendar_removed')
      .execute()
    throw error
  }
}

export async function configureCalendar(
  deps: CalendarDeps,
  principal: Principal,
  id: string,
  checkConflicts: boolean,
) {
  if (await isOwnedCalDav(deps, principal, id)) {
    if (!deps.caldav && checkConflicts)
      throw new DomainError('conflict', 'caldav_calendar_disabled')
    return configureCalDavCalendar(
      {
        db: deps.db,
        ...deps.caldav,
        ...(deps.now ? { now: deps.now } : {}),
      },
      principal,
      id,
      checkConflicts,
    )
  }

  if (!z.uuid().safeParse(id).success || typeof checkConflicts !== 'boolean')
    throw new DomainError('invalid', 'invalid_calendar_settings')
  await deps.db.transaction().execute(async (trx) => {
    await lockUser(trx, principal, deps.now ?? Date.now)
    const row = await trx
      .selectFrom('calendars as c')
      .innerJoin('calendar_connections as cc', 'cc.id', 'c.connection_id')
      .select([
        'c.id',
        'cc.provider',
        'cc.scopes',
        'cc.status',
        'c.access_role',
        'c.check_conflicts',
        'c.sync_error',
      ])
      .where('c.id', '=', id)
      .where('cc.user_id', '=', principal.user.id)
      .where('cc.provider', 'in', ['google', 'microsoft'])
      .executeTakeFirst()
    if (!row) throw new DomainError('not_found', 'calendar_not_found')
    const microsoft = row.provider === 'microsoft'
    if (checkConflicts && row.sync_error === 'calendar_removed')
      throw new DomainError('conflict', `${row.provider}_calendar_removed`)
    if (checkConflicts && microsoft && !deps.microsoft)
      throw new DomainError('conflict', 'microsoft_calendar_disabled')
    if (checkConflicts && !row.check_conflicts) {
      const selected = await trx
        .selectFrom('calendars as c')
        .innerJoin('calendar_connections as cc', 'cc.id', 'c.connection_id')
        .select(sql<number>`count(*)::int`.as('count'))
        .where('cc.user_id', '=', principal.user.id)
        .where('c.check_conflicts', '=', true)
        .executeTakeFirstOrThrow()
      if (selected.count >= 20)
        throw new DomainError(
          'conflict',
          'calendar_selection_limit',
          'Select at most 20 conflict calendars.',
        )
    }
    const authorized = microsoft
      ? hasMicrosoftCalendarListAccess(row.scopes)
      : GOOGLE_CALENDAR_SYNC_SCOPES.every((s) => row.scopes.includes(s))
    if (checkConflicts && (row.status !== 'active' || !authorized))
      throw new DomainError(
        'conflict',
        `${row.provider}_calendar_permissions_missing`,
        `Reconnect ${microsoft ? 'Microsoft' : 'Google'} Calendar to enable synchronization.`,
      )
    if (checkConflicts && row.access_role === 'freeBusyReader')
      throw new DomainError(
        'conflict',
        'calendar_events_unreadable',
        'This calendar does not allow event synchronization.',
      )
    await trx
      .updateTable('calendars')
      .set({
        check_conflicts: checkConflicts,
        ...(microsoft && checkConflicts && !row.check_conflicts
          ? { last_synced_at: null, sync_state: null, sync_error: null }
          : {}),
      })
      .where('id', '=', id)
      .execute()
    if (checkConflicts) await deps.enqueueSync?.(id, trx)
  })
}

export async function syncOwnedCalendar(deps: CalendarDeps, principal: Principal, id: string) {
  if (await isOwnedCalDav(deps, principal, id)) {
    requireCalendarSession(principal)
    if (!deps.caldav) throw new DomainError('conflict', 'caldav_calendar_disabled')
    await deps.db.transaction().execute((trx) => lockUser(trx, principal, deps.now ?? Date.now))
    const calendar = await deps.db
      .selectFrom('calendars')
      .select('check_conflicts')
      .where('id', '=', id)
      .executeTakeFirst()
    if (!calendar?.check_conflicts) throw new DomainError('conflict', 'calendar_sync_disabled')
    try {
      await syncCalDavCalendar(
        {
          db: deps.db,
          ...deps.caldav,
          client: deps.caldav.syncClient,
          ...(deps.now ? { now: deps.now } : {}),
        },
        id,
        undefined,
        principal,
      )
    } catch (error) {
      if (error instanceof DomainError) throw error
      if (error instanceof CalDavError && error.code === 'shard_changed')
        throw new DomainError('conflict', 'caldav_reconnect_required')
      throw new DomainError(
        'conflict',
        error instanceof CalDavError && error.code === 'unauthorized'
          ? 'caldav_needs_reauth'
          : 'caldav_provider_unavailable',
      )
    }
    return
  }

  if (!z.uuid().safeParse(id).success) throw new DomainError('not_found', 'calendar_not_found')
  const calendar = await deps.db
    .selectFrom('calendars as c')
    .innerJoin('calendar_connections as cc', 'cc.id', 'c.connection_id')
    .select(['c.check_conflicts', 'c.sync_error', 'cc.provider'])
    .where('c.id', '=', id)
    .where('cc.user_id', '=', principal.user.id)
    .where('cc.provider', 'in', ['google', 'microsoft'])
    .executeTakeFirst()
  if (!calendar) throw new DomainError('not_found', 'calendar_not_found')
  const microsoft = calendar.provider === 'microsoft'
  if (microsoft ? !deps.microsoft : !deps.google)
    throw new DomainError('conflict', `${calendar.provider}_calendar_disabled`)
  if (!calendar.check_conflicts) throw new DomainError('conflict', 'calendar_sync_disabled')
  if (!microsoft && calendar.sync_error === 'calendar_removed')
    throw new DomainError('conflict', 'google_calendar_removed')
  try {
    if (microsoft) await syncMicrosoftCalendar(deps, id, undefined, principal)
    else await syncGoogleCalendar(deps, id, undefined, principal)
  } catch (error) {
    if (
      microsoft &&
      error instanceof CalendarProviderError &&
      error.code === 'permissions_missing' &&
      error.status === 403
    )
      throw new DomainError(
        'conflict',
        'calendar_events_unreadable',
        'Microsoft denied event access to this calendar.',
        { cause: error },
      )
    if (error instanceof CalendarProviderError)
      throw new DomainError(
        'conflict',
        `${calendar.provider}_calendar_${error.code}`,
        'Calendar synchronization could not complete. Reconnect if access has expired, or try again shortly.',
        { cause: error },
      )
    throw error
  }
}

export async function setCalendarDestination(
  deps: CalendarDeps,
  principal: Principal,
  calendarId: string | null,
) {
  if (calendarId !== null && (await isOwnedCalDav(deps, principal, calendarId))) {
    if (!deps.caldav) throw new DomainError('conflict', 'caldav_calendar_disabled')
    return configureCalDavWriteCalendar(deps, principal, calendarId)
  }

  if (calendarId !== null && !z.uuid().safeParse(calendarId).success)
    throw new DomainError('invalid', 'invalid_calendar_settings')
  await deps.db.transaction().execute(async (trx) => {
    await lockUser(trx, principal, deps.now ?? Date.now)
    const currentCalDav = await trx
      .selectFrom('profiles as p')
      .innerJoin('calendars as c', 'c.id', 'p.destination_calendar_id')
      .innerJoin('calendar_connections as cc', 'cc.id', 'c.connection_id')
      .select('c.id')
      .where('p.user_id', '=', principal.user.id)
      .where('cc.provider', '=', 'caldav')
      .executeTakeFirst()
    if (currentCalDav) requireCalendarSession(principal)
    if (calendarId !== null) {
      const row = await trx
        .selectFrom('calendars as c')
        .innerJoin('calendar_connections as cc', 'cc.id', 'c.connection_id')
        .select(['c.access_role', 'c.sync_error', 'cc.provider', 'cc.status', 'cc.scopes'])
        .where('c.id', '=', calendarId)
        .where('cc.user_id', '=', principal.user.id)
        .where('cc.provider', 'in', ['google', 'microsoft'])
        .executeTakeFirst()
      if (!row) throw new DomainError('not_found', 'calendar_not_found')
      if (row.provider === 'microsoft') {
        if (!deps.microsoft) throw new DomainError('conflict', 'microsoft_calendar_disabled')
        if (row.status !== 'active')
          throw new DomainError('conflict', 'microsoft_calendar_needs_reauth')
        if (row.sync_error === 'calendar_removed')
          throw new DomainError('conflict', 'microsoft_calendar_removed')
        if (!hasMicrosoftCalendarWriteAccess(row.scopes))
          throw new DomainError('conflict', 'microsoft_calendar_permissions_missing')
        if (row.access_role !== 'owner')
          throw new DomainError('conflict', 'microsoft_calendar_not_writable')
      } else if (row.sync_error === 'calendar_removed')
        throw new DomainError('conflict', 'google_calendar_removed')
      else if (
        row.access_role !== 'owner' ||
        row.status !== 'active' ||
        !GOOGLE_CALENDAR_SYNC_SCOPES.every((s) => row.scopes.includes(s))
      )
        throw new DomainError(
          'conflict',
          'calendar_not_writable',
          'Choose an owned Google calendar and enable synchronization first.',
        )
    }
    const updated = await trx
      .updateTable('profiles')
      .set({ destination_calendar_id: calendarId })
      .where('user_id', '=', principal.user.id)
      .returning('user_id')
      .executeTakeFirst()
    if (!updated)
      throw new DomainError(
        'not_found',
        'profile_not_found',
        'Create a profile before selecting a booking calendar.',
      )
  })
}

async function isOwnedCalDav(deps: CalendarDeps, principal: Principal, id: string) {
  if (!z.uuid().safeParse(id).success) return false
  return Boolean(
    await deps.db
      .selectFrom('calendars as c')
      .innerJoin('calendar_connections as cc', 'cc.id', 'c.connection_id')
      .select('c.id')
      .where('c.id', '=', id)
      .where('cc.user_id', '=', principal.user.id)
      .where('cc.provider', '=', 'caldav')
      .executeTakeFirst(),
  )
}
