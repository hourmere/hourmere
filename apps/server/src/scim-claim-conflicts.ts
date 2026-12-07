import type { Db } from '@hourmere/db'
import { sql } from 'kysely'

/** Read under the organization lock. Callers check expiry using the database clock. */
export function scimUnfinishedClaimsForMailbox(
  trx: Db,
  scope: { organizationId: string; connectionId: string; mailbox: string },
) {
  return trx
    .selectFrom('scim_user_claims as claim')
    .innerJoin('scim_users as entry', (join) =>
      join
        .onRef('entry.id', '=', 'claim.scim_user_id')
        .onRef('entry.organization_id', '=', 'claim.organization_id')
        .onRef('entry.connection_id', '=', 'claim.connection_id'),
    )
    .where('claim.organization_id', '=', scope.organizationId)
    .where('claim.connection_id', '=', scope.connectionId)
    .where(sql<string>`lower(btrim(claim.work_email))`, '=', scope.mailbox)
    .where('claim.completed_at', 'is', null)
    .where('claim.invalidated_at', 'is', null)
    .where('entry.retired_at', 'is', null)
}
