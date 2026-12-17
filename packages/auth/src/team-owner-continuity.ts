import type { Db } from '@hourmere/db'
import { memberSuspended } from '@hourmere/db/scim-suspension'
import { MemberDepartureOwnerRequiredError } from './member-departure.ts'
import { teamRoles } from './team-management.ts'

/** The caller holds the organization's UPDATE lock through this check and the write. */
export async function assertTeamOwnerRemains(
  db: Db,
  organizationId: string,
  departingUserId?: string,
): Promise<void> {
  const others = await db
    .selectFrom('auth.member')
    .select('role')
    .where('organizationId', '=', organizationId)
    .$if(departingUserId !== undefined, (query) =>
      query.where('userId', '!=', departingUserId as string),
    )
    .where((eb) => eb.not(memberSuspended(organizationId, eb.ref('userId'))))
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('auth.user')
          .select('id')
          .whereRef('auth.user.id', '=', 'auth.member.userId')
          .where('emailVerified', '=', true),
      ),
    )
    .execute()
  if (!others.some((member) => teamRoles(member.role).includes('owner'))) {
    throw new MemberDepartureOwnerRequiredError()
  }
}
