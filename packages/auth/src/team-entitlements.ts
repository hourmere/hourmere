import type { Db } from '@hourmere/db'
import { EntitlementDenied, EntitlementUnavailable, entitlements } from '@hourmere/db/entitlements'
import { APIError } from 'better-auth/api'

/** Issuance checks availability without reserving a seat. Membership writes repeat
 * the check under the same organization update lock, after native authorization. */
export async function requireTeamSeats(trx: Db, organizationId: string, seats = 1, scim = false) {
  const policy = await entitlements(trx, organizationId)
  if (!policy) return null
  if (scim && !policy.features['identity.scim']) throw new EntitlementDenied('identity.scim')
  const { total } = await trx
    .selectFrom('auth.member')
    .select((eb) => eb.fn.countAll<string>().as('total'))
    .where('organizationId', '=', organizationId)
    .executeTakeFirstOrThrow()
  if (Number(total) + seats > policy.limits['team.members'])
    throw new EntitlementDenied('team.members')
  return policy
}

export function nativeEntitlementError(error: unknown) {
  if (error instanceof EntitlementDenied)
    throw new APIError('FORBIDDEN', { code: 'ENTITLEMENT_DENIED', key: error.key })
  if (error instanceof EntitlementUnavailable)
    throw new APIError('SERVICE_UNAVAILABLE', { code: 'ENTITLEMENT_UNAVAILABLE' })
}
