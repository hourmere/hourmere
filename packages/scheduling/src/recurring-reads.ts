import type { Db, Json } from '@hourmere/db'
import { sql } from 'kysely'
import { type Location, parseLocation } from './availability.ts'
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './booking-page.ts'
import type { BookingStatus } from './bookings.ts'
import {
  automaticConference,
  bookingConferenceViews,
  type ConferenceStatus,
  unresolvedLocation,
} from './conferences.ts'
import type { PublicContext, ServiceContext } from './context.ts'
import { DomainError } from './errors.ts'
import { isUuid, timestamp } from './internal.ts'
import { resolveSeriesCapability } from './recurring-capabilities.ts'
import { MAX_RECURRING_OCCURRENCES } from './recurring-rules.ts'
import { readTeamsMeetingLocations, type TeamsMeetingLocation } from './teams-meeting-locations.ts'

export interface ListBookingSeriesInput {
  limit?: number | undefined
  after?: string | undefined
}

export interface BookingSeriesSummary {
  seriesId: string
  eventTypeId: string | null
  revision: string
  timeZone: string
  count: number
  createdAt: string
}

export interface BookingSeriesOccurrence {
  id: string
  ordinal: number
  bookingId: string
  title: string
  start: string
  end: string
  status: BookingStatus
  updatedSeparately: boolean
  linkState: 'none' | 'pending' | 'ready' | 'failed'
  location: Location | null
}

export interface BookingSeriesDetail extends BookingSeriesSummary {
  access: 'host' | 'booker' | 'guest'
  occurrences: BookingSeriesOccurrence[]
}

const seriesNotFound = () => new DomainError('not_found', 'series_not_found')

function seriesQuery(db: Db, organizationId: string) {
  return db.selectFrom('booking_series as s').where('s.organization_id', '=', organizationId)
}

const seriesColumns = [
  's.id',
  's.event_type_id',
  's.revision',
  's.time_zone',
  's.requested_count',
  's.created_at',
] as const

function seriesSummary(row: {
  id: string
  event_type_id: string | null
  revision: string
  time_zone: string
  requested_count: number
  created_at: Date
}): BookingSeriesSummary {
  return {
    seriesId: row.id,
    eventTypeId: row.event_type_id,
    revision: row.revision,
    timeZone: row.time_zone,
    count: row.requested_count,
    createdAt: timestamp(row.created_at),
  }
}

function currentMembers(db: Db) {
  return db.selectFrom('booking_series_occurrences as o').innerJoinLateral(
    (eb) =>
      eb
        .selectFrom('bookings as current')
        .select(['id', 'title', 'start_at', 'end_at', 'status', 'location', 'location_option'])
        .whereRef('current.series_occurrence_id', '=', 'o.id')
        .whereRef('current.organization_id', '=', 'o.organization_id')
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('bookings as successor')
                .select('successor.id')
                .whereRef('successor.rescheduled_from_id', '=', 'current.id')
                .whereRef('successor.series_occurrence_id', '=', 'o.id')
                .whereRef('successor.organization_id', '=', 'o.organization_id'),
            ),
          ),
        )
        .orderBy('current.id', 'desc')
        .limit(1)
        .as('b'),
    (join) => join.onTrue(),
  )
}

function hostedMembers(db: Db, userId: string) {
  return currentMembers(db).where(({ exists, selectFrom }) =>
    exists(
      selectFrom('booking_hosts as h')
        .innerJoin('auth.member as m', 'm.userId', 'h.user_id')
        .select('h.booking_id')
        .whereRef('h.booking_id', '=', 'b.id')
        .whereRef('m.organizationId', '=', 'o.organization_id')
        .where('h.user_id', '=', userId),
    ),
  )
}

/** A bounded page of series with at least one currently hosted member. */
export async function listBookingSeries(
  { db, principal }: ServiceContext,
  { limit = DEFAULT_PAGE_SIZE, after }: ListBookingSeriesInput = {},
): Promise<{ data: BookingSeriesSummary[]; nextAfter: string | null }> {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE)
    throw new DomainError('invalid', 'invalid_request', 'limit is out of range')
  if (after !== undefined && !isUuid(after))
    throw new DomainError('invalid', 'invalid_cursor', 'after is not valid')

  let query = seriesQuery(db, principal.organization.id)
    .select(seriesColumns)
    .where(({ exists }) =>
      exists(
        hostedMembers(db, principal.user.id)
          .select('o.id')
          .where(sql<boolean>`o.series_id = s.id AND o.organization_id = s.organization_id`),
      ),
    )
  if (after !== undefined) query = query.where('s.id', '<', after)
  const rows = await query
    .orderBy('s.id', 'desc')
    .limit(limit + 1)
    .execute()
  const data = rows.slice(0, limit).map(seriesSummary)
  return { data, nextAfter: rows.length > limit ? (data.at(-1)?.seriesId ?? null) : null }
}

function seriesReadSnapshot(db: Db) {
  // Keep authorization, the member pointer and conference state in the same snapshot.
  return db.transaction().setIsolationLevel('repeatable read').setAccessMode('read only')
}

export async function getHostBookingSeries(
  { db, principal }: ServiceContext,
  seriesId: string,
): Promise<BookingSeriesDetail> {
  if (!isUuid(seriesId)) throw seriesNotFound()
  return seriesReadSnapshot(db).execute((trx) =>
    readSeriesDetail(
      trx,
      seriesId,
      principal.organization.id,
      'host',
      hostedMembers(trx, principal.user.id),
    ),
  )
}

export async function getManagedBookingSeries(
  { db }: PublicContext,
  token: string | undefined,
): Promise<BookingSeriesDetail> {
  if (token === undefined) throw seriesNotFound()
  return seriesReadSnapshot(db).execute(async (trx) => {
    const capability = await resolveSeriesCapability(trx, token, { scope: 'read' })
    if (!capability) throw seriesNotFound()
    const { seriesId, organizationId, guestEmail, recipientEmail } = capability
    const members = currentMembers(trx).where(({ exists, selectFrom }) =>
      exists(
        selectFrom('booking_attendees as a')
          .select('a.id')
          .whereRef('a.booking_id', '=', 'b.id')
          .where('a.is_booker', '=', guestEmail === undefined)
          .where('a.email', '=', recipientEmail),
      ),
    )
    return readSeriesDetail(
      trx,
      seriesId,
      organizationId,
      guestEmail === undefined ? 'booker' : 'guest',
      members,
    )
  })
}

function guestLocation(location: Location | null, option: Json | null): Location | null {
  // Match guest booking mail while keeping the API's structured location marker.
  if (location?.kind === 'microsoft_teams') return { kind: 'microsoft_teams' }
  if (
    location?.kind === 'phone' &&
    typeof option === 'object' &&
    option !== null &&
    !Array.isArray(option) &&
    option.askInvitee === true
  )
    return { kind: 'phone' }
  return location
}

/** Shared by series detail and the selected member's manage read. */
export function seriesMemberMeeting(
  row: { status: string; location: Json | null; location_option: Json | null },
  conference: ConferenceStatus | undefined,
  teams: TeamsMeetingLocation | undefined,
  isGuest: boolean,
): Pick<BookingSeriesOccurrence, 'linkState' | 'location'> {
  if (row.status !== 'confirmed') return { linkState: 'none', location: null }
  const linkState = teams
    ? teams.status === 'ready'
      ? 'ready'
      : teams.status === 'join_url_pending'
        ? 'pending'
        : 'failed'
    : (conference?.status ?? (automaticConference(row.location) ? 'pending' : 'none'))
  const location =
    teams ?? parseLocation(linkState === 'ready' ? row.location : unresolvedLocation(row.location))
  return {
    linkState: isGuest && linkState === 'failed' ? 'none' : linkState,
    location: isGuest ? guestLocation(location, row.location_option) : location,
  }
}

async function readSeriesDetail(
  db: Db,
  seriesId: string,
  organizationId: string,
  access: BookingSeriesDetail['access'],
  members: ReturnType<typeof currentMembers>,
): Promise<BookingSeriesDetail> {
  const series = await seriesQuery(db, organizationId)
    .select(seriesColumns)
    .where('s.id', '=', seriesId)
    .executeTakeFirst()
  if (!series) throw seriesNotFound()

  const rows = await members
    .select([
      'o.id as occurrence_id',
      'o.ordinal',
      'o.root_booking_id',
      'b.id',
      'b.title',
      'b.start_at',
      'b.end_at',
      'b.status',
      'b.location',
      'b.location_option',
    ])
    .where('o.series_id', '=', series.id)
    .where('o.organization_id', '=', organizationId)
    .orderBy('o.ordinal')
    .limit(MAX_RECURRING_OCCURRENCES)
    .execute()
  if (!rows.length) throw seriesNotFound()

  const active = rows.filter(({ status }) => status === 'confirmed')
  const conferences = await bookingConferenceViews(
    db,
    active.map(({ id }) => id),
  )
  const teams = await readTeamsMeetingLocations(db, active, {
    activeOnly: true,
    requireCurrentMapping: true,
  })
  const isGuest = access === 'guest'
  const occurrences = rows.map(
    (row): BookingSeriesOccurrence => ({
      id: row.occurrence_id,
      ordinal: row.ordinal,
      bookingId: row.id,
      title: row.title,
      start: timestamp(row.start_at),
      end: timestamp(row.end_at),
      status: row.status as BookingStatus,
      updatedSeparately: row.id !== row.root_booking_id,
      ...seriesMemberMeeting(row, conferences.get(row.id)?.conference, teams.get(row.id), isGuest),
    }),
  )
  return { ...seriesSummary(series), access, occurrences }
}
