import { bookingOrigin } from '@hourmere/core/booking-origin'
import type { Db } from '@hourmere/db'
import { publicBookingTarget } from '@hourmere/scheduling'
import { bookingDomainName } from './booking-domain-name.ts'
import { activeBookingDomains, reusableBookingPath } from './custom-domain-lookup.ts'
import { type CustomDomainPolicy, resolveCustomDomainGrant } from './custom-domain-policy.ts'

export interface BookingLinks {
  db: Db
  publicUrl: string
  customDomains: CustomDomainPolicy | undefined
}

interface Target {
  path: string
  eventTypeId?: string | undefined
  organizationId?: string | undefined
  scimResourcesEnabled: boolean
}

/** Use a fresh snapshot even after a long availability query. Failure to read an
 * optional alias must neither abort the caller's transaction nor publish stale DNS. */
export async function bookingLinkOrigin(
  { db, publicUrl, customDomains }: BookingLinks,
  purpose: 'share' | 'slot' | 'open',
  { path, eventTypeId, organizationId, scimResourcesEnabled }: Target,
) {
  // Legacy personal addresses can overlap explicit main-only routes.
  if (!reusableBookingPath(path)) return bookingOrigin(publicUrl, purpose)
  const name =
    customDomains &&
    (await db
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async (trx) => {
        const event = await publicBookingTarget(trx, path, scimResourcesEnabled, organizationId)
        if (!event || event.paid || (eventTypeId && event.eventId !== eventTypeId)) return
        const claim = await activeBookingDomains(trx)
          .where('organization_id', '=', event.organizationId)
          // A timeout may leave an existing page live, but forbids publishing new links.
          .where('last_check_outcome', '=', 'positive')
          .executeTakeFirst()
        if (
          !claim ||
          customDomains.heldNames.includes(claim.name) ||
          !(await resolveCustomDomainGrant(trx, customDomains, event.organizationId))
        )
          return
        return bookingDomainName(claim.name, customDomains.reservedZones)
      })
      .catch(() => undefined))
  return bookingOrigin(publicUrl, purpose, name)
}
