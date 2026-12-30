import { teamRoles } from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { memberSuspended } from '@hourmere/db/scim-suspension'
import { type Expression, sql } from 'kysely'

export function teamBlocked(organizationId: Expression<string> | string) {
  return sql<boolean>`EXISTS (
    SELECT FROM deletion_barriers b
    WHERE b.scope='organization' AND b.subject_id=${organizationId}::uuid::text
  )`
}

// Only a request-time owner with the same live membership can use SSO outside
// the team picker. The caller already holds the account and organization locks.
export async function teamRecoveryReceipt(db: Db, organizationId: string, userId: string) {
  const owner = await db
    .selectFrom('team_deletion_owners as o')
    .innerJoin('deletion_requests as r', 'r.generation', 'o.generation')
    .innerJoin('deletion_barriers as b', 'b.generation', 'r.generation')
    .innerJoin('auth.member as m', 'm.id', 'o.member_id')
    .select(['r.receipt', 'm.role'])
    .where('b.scope', '=', 'organization')
    .where('b.subject_id', '=', organizationId)
    .where('r.scope', '=', 'organization')
    .where('r.subject_id', '=', organizationId)
    .where('r.state', '=', 'pending')
    .where('r.cancel_before', '>', sql<Date>`clock_timestamp()`)
    .where('o.user_id', '=', userId)
    .where('m.userId', '=', userId)
    .where('m.organizationId', '=', organizationId)
    .where((eb) => eb.not(memberSuspended(organizationId, userId)))
    .executeTakeFirst()
  return owner && teamRoles(owner.role).includes('owner') ? owner.receipt : undefined
}
