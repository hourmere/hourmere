import { publicBookingPath } from '@hourmere/core/embed'
import type { Db } from '@hourmere/db'
import { publicBookingTarget } from '@hourmere/scheduling'
import { sql } from 'kysely'
import { bookingDomainName } from './booking-domain-name.ts'
import {
  type CustomDomainPolicy,
  liveCustomDomainGrant,
  resolveCustomDomainGrant,
} from './custom-domain-policy.ts'

// These explicit routes outrank otherwise valid legacy personal event addresses on main.
const mainOnly = new Set([
  '/poll/voter',
  '/poll/recover',
  '/poll/reminder-opt-out',
  '/route/continue',
  '/series/manage',
])

export function reusableBookingPath(path: string) {
  return publicBookingPath(path) === path && !mainOnly.has(path) && !path.startsWith('/scim/')
}

export function activeBookingDomains(db: Db) {
  return db
    .selectFrom('booking_domains')
    .select(['id', 'generation', 'name', 'organization_id'])
    .where('state', '=', 'active')
    .where('generation_expires_at', '>', sql<Date>`clock_timestamp()`)
    .where('proof_expires_at', '>', sql<Date>`clock_timestamp()`)
    .where('tls_not_after', '>', sql<Date>`clock_timestamp()`)
}

export interface CustomDomainPage {
  id: string
  organizationId: string
  generation: string
  name: string
  eventId: string
  listed: boolean
  paid: boolean
}

type Binding = { name: string } | Omit<CustomDomainPage, 'listed' | 'paid'>

/** Resolve the outer page by authority and the frame by its signed, pinned identities.
 * Read binding, grant, bookability and visibility from one snapshot. A DNS timeout
 * may leave an active lease in force, but never beyond its proven deadlines. */
export async function lookupCustomDomain(
  db: Db,
  policy: CustomDomainPolicy,
  scimResourcesEnabled: boolean,
  binding: Binding,
  path: string | undefined,
): Promise<CustomDomainPage | 'redirect' | 404 | 421> {
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (trx) => {
      const page = await resolveCustomDomain(trx, policy, scimResourcesEnabled, binding, path)
      // A pinned frame, service read or write can never enter the fallback.
      if (page !== 421 || 'id' in binding || policy.heldNames.includes(binding.name)) return page
      const claim = await trx
        .selectFrom('booking_domains')
        .select('organization_id')
        .where('name', '=', binding.name)
        .where('state', '=', 'retiring')
        .where('cleanup_completed_at', 'is', null)
        .where('last_check_outcome', '=', 'positive')
        .whereRef('last_checked_at', '>=', 'retired_at')
        .where('next_check_at', '>', sql<Date>`clock_timestamp()`)
        .where('retired_at', '>', sql<Date>`clock_timestamp() - interval '24 hours'`)
        .where('proof_expires_at', '>', sql<Date>`clock_timestamp()`)
        .where('tls_not_after', '>', sql<Date>`clock_timestamp()`)
        .executeTakeFirst()
      if (!claim?.organization_id || !bookingDomainName(binding.name, policy.reservedZones))
        return 421
      // A known denial is expected after downgrade. An unknown policy throws.
      if ((await liveCustomDomainGrant(trx, policy, claim.organization_id)) === null) return 421
      if (!path || !reusableBookingPath(path)) return 404
      const event = await publicBookingTarget(
        trx,
        path,
        scimResourcesEnabled,
        claim.organization_id,
      )
      return event ? 'redirect' : 404
    })
}

/** Indexed lease check, also safe to repeat after a wait under existing locks. */
export function activeBookingClaim(trx: Db, binding: Binding, lock = false) {
  let active = activeBookingDomains(trx).where('name', '=', binding.name)
  if ('id' in binding)
    active = active
      .where('id', '=', binding.id)
      .where('generation', '=', binding.generation)
      .where('organization_id', '=', binding.organizationId)
  return active.$if(lock, (query) => query.forShare()).executeTakeFirst()
}

/** Reuse the booking operation's snapshot or its locked write connection. */
export async function resolveCustomDomain(
  trx: Db,
  policy: CustomDomainPolicy,
  scimResourcesEnabled: boolean,
  binding: Binding,
  path: string | undefined,
  lock = false,
): Promise<CustomDomainPage | 404 | 421> {
  const claim = await activeBookingClaim(trx, binding, lock)
  if (
    !claim?.organization_id ||
    policy.heldNames.includes(claim.name) ||
    !bookingDomainName(claim.name, policy.reservedZones) ||
    !(await resolveCustomDomainGrant(trx, policy, claim.organization_id))
  )
    return 421
  if (!path || !reusableBookingPath(path)) return 404

  const event = await publicBookingTarget(trx, path, scimResourcesEnabled, claim.organization_id)
  if (!event || ('eventId' in binding && binding.eventId !== event.eventId)) return 404
  return {
    id: claim.id,
    organizationId: claim.organization_id,
    generation: claim.generation,
    name: claim.name,
    eventId: event.eventId,
    listed: event.listed,
    paid: event.paid,
  }
}
