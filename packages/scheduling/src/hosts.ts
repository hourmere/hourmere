import type { Db } from '@hourmere/db'
import { scimSuspended } from '@hourmere/db/scim-suspension'
import { recordTeamWriteOrganizationLock } from '@hourmere/db/team-write'
import { type Expression, sql } from 'kysely'
import { DomainError } from './errors.ts'

const invalidHosts = () =>
  new DomainError('invalid', 'invalid_hosts', 'Hosts must be current verified organization members')

export interface HostUserFact {
  id: string
  emailVerified: boolean
}

export interface HostMembershipFact {
  userId: string
  organizationId: string
}

/** The same host cardinality applies to cached configuration reads and public resolution. */
export function hasValidHostShape(mode: string, hostIds: readonly string[]): boolean {
  if (mode !== 'individual' && mode !== 'collective' && mode !== 'round_robin') return false
  return (
    new Set(hostIds).size === hostIds.length &&
    hostIds.length >= (mode === 'collective' ? 2 : 1) &&
    hostIds.length <= (mode === 'individual' ? 1 : 8)
  )
}

/** Evaluate complete, already loaded facts without making one query per event or member. */
export function eligibleHostIds(
  organizationId: string,
  configured: readonly string[],
  users: readonly HostUserFact[],
  members: readonly HostMembershipFact[],
): string[] {
  const ids = [...new Set(configured)].sort()
  if (!ids.length || ids.length > 8) return []
  const verified = new Set(users.filter((user) => user.emailVerified).map((user) => user.id))
  const membership = new Set(
    members
      .filter((member) => member.organizationId === organizationId)
      .map((member) => member.userId),
  )
  return ids.filter((id) => verified.has(id) && membership.has(id))
}

/** Read current team eligibility. A locking caller already holds the organization lock. */
export async function readEligibleHostIds(
  db: Db,
  organizationId: string,
  userIds: readonly string[],
  lock = false,
  scimResourcesEnabled = false,
): Promise<string[]> {
  const ids = [...new Set(userIds)].sort()
  if (!ids.length || ids.length > 8) return []
  let users = db
    .selectFrom('auth.user')
    .select(['id', 'emailVerified'])
    .where('id', 'in', ids)
    .orderBy('id')
  if (lock) users = users.forShare()
  const verified = await users.execute()
  let members = currentTeamHostMembership(db, organizationId, scimResourcesEnabled)
    .select(['userId', 'organizationId'])
    .where('userId', 'in', ids)
    .orderBy('userId')
  if (lock) members = members.forShare()
  return eligibleHostIds(organizationId, ids, verified, await members.execute())
}

export function currentTeamHostMembership(
  db: Db,
  organizationId: string | Expression<string>,
  scimResourcesEnabled = false,
) {
  return db
    .selectFrom('auth.member')
    .where('organizationId', '=', organizationId)
    .where((eb) =>
      eb.not(scimSuspended(eb.ref('organizationId'), eb.ref('userId'), scimResourcesEnabled)),
    )
}

/** Hold current membership and verification until a host assignment or booking commits. */
export async function assertHosts(
  db: Db,
  organizationId: string,
  userIds: readonly string[],
  lock = false,
  scimResourcesEnabled = false,
): Promise<void> {
  const included = await readEligibleHostIds(
    db,
    organizationId,
    userIds,
    lock,
    scimResourcesEnabled,
  )
  if (!included.length || included.length !== new Set(userIds).size) throw invalidHosts()
}

/**
 * Read host membership without creating an exclusion-bearing row for every seat.
 * Keep lifecycle filtering at the caller: cancelled seat history still has a host.
 * This relation does not grant access or replace current membership checks.
 */
export function resolvedBookingHosts(db: Db) {
  return db
    .selectFrom('booking_hosts')
    .select(['booking_id', 'user_id'])
    .where('booking_id', 'is not', null)
    .$narrowType<{ booking_id: string }>()
    .unionAll(
      db
        .selectFrom('bookings as seat')
        .innerJoin('group_slots as slot', 'slot.id', 'seat.group_slot_id')
        .innerJoin('booking_hosts as host', (join) =>
          join
            .onRef('host.group_slot_id', '=', 'slot.id')
            .onRef('host.user_id', '=', 'slot.host_user_id'),
        )
        .select(['seat.id as booking_id', 'host.user_id']),
    )
}

/** Missing original hosts fail closed even after auth.user cascades booking_hosts. */
export async function bookingHostIds(
  db: Db,
  bookingId: string,
  organizationId: string,
  required: readonly string[],
  lock = false,
  scimResourcesEnabled = false,
): Promise<string[]> {
  const hosts = await db
    .selectFrom(resolvedBookingHosts(db).as('host'))
    .select('user_id')
    .where('booking_id', '=', bookingId)
    .orderBy('user_id')
    .execute()
  const ids = required.length ? [...required].sort() : hosts.map((h) => h.user_id)
  if (!ids.length)
    throw new DomainError(
      'conflict',
      'booking_has_no_host',
      'This booking has no host, so it cannot be rescheduled',
    )
  if (ids.length !== hosts.length || ids.some((id, index) => id !== hosts[index]?.user_id)) {
    throw new DomainError(
      'conflict',
      'booking_hosts_unavailable',
      'An original required host is no longer available',
    )
  }
  try {
    await assertHosts(db, organizationId, ids, lock, scimResourcesEnabled)
  } catch (error) {
    if (error instanceof DomainError && error.code === 'invalid_hosts')
      throw new DomainError(
        'conflict',
        'booking_hosts_unavailable',
        'An original required host is no longer a verified organization member',
      )
    throw error
  }
  return ids
}

/** Parent first: organization deletion cascades through members, event types and bookings. */
export async function lockOrganization(db: Db, id: string): Promise<void> {
  // Deleting a personal owner first locks auth.user, then deletes its personal org.
  // Team deletion instead locks the organization before cascading its dependent rows.
  const personal = await db
    .selectFrom('personal_organizations')
    .select('user_id')
    .where('organization_id', '=', id)
    .executeTakeFirst()
  if (personal) {
    const user = await db
      .selectFrom('auth.user')
      .select('id')
      .where('id', '=', personal.user_id)
      .forShare()
      .executeTakeFirst()
    if (!user) throw new DomainError('not_found', 'event_type_not_found', 'No such event type')
  }
  // Personal deletion already serialized on the owner above. A team can be
  // deleted while THIS statement waits, so its snapshot cannot authorize a write.
  const row = await db
    .selectFrom('auth.organization')
    .select('id')
    .where('id', '=', id)
    .$if(!!personal, (query) =>
      query.where(sql<boolean>`NOT EXISTS (SELECT FROM deletion_barriers
        WHERE scope='organization' AND subject_id="auth"."organization".id::text)`),
    )
    .forShare()
    .executeTakeFirst()
  const teamBlocked =
    !personal &&
    row &&
    (await db
      .selectFrom('deletion_barriers')
      .select('subject_id')
      .where('scope', '=', 'organization')
      .where('subject_id', '=', row.id)
      .executeTakeFirst())
  if (!row || teamBlocked)
    throw new DomainError('not_found', 'event_type_not_found', 'No such event type')
  recordTeamWriteOrganizationLock(db, id)
}
