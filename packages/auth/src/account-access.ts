import type { Database, Db } from '@hourmere/db'
import { retirePendingOwnershipTransfer } from '@hourmere/db/ownership-transfer'
import { lockScimCredentialRevocation } from '@hourmere/db/scim-suspension'
import { APIError } from 'better-auth/api'
import { sql, type Transaction } from 'kysely'

export function suspendedMailbox(db: Db, email: string) {
  return db
    .selectFrom('auth.user as account')
    .innerJoin('deletion_barriers as barrier', (join) =>
      join
        .on('barrier.scope', '=', 'account')
        .on(sql<boolean>`barrier.subject_id = account.id::text`),
    )
    .where('account.email', '=', email.toLowerCase())
    .select('account.id')
    .executeTakeFirst()
}

/** Read the barrier alongside the personal-space marker, including for legacy
 * users with no marker. Never bootstrap a suspended account. */
export async function activePersonalOrganization(db: Db, userId: string) {
  const result = await db
    .selectNoFrom((eb) => [
      eb
        .exists(
          eb
            .selectFrom('deletion_barriers')
            .select('subject_id')
            .where('scope', '=', 'account')
            .where('subject_id', '=', userId.toLowerCase()),
        )
        .as('blocked'),
      eb
        .selectFrom('personal_organizations')
        .select('organization_id')
        .where('user_id', '=', userId)
        .as('organizationId'),
    ])
    .executeTakeFirstOrThrow()
  if (result.blocked)
    throw new APIError('FORBIDDEN', { code: 'UNAUTHORIZED', message: 'Unauthorized' })
  return result.organizationId
}

/** Caller holds the actor, affected organizations, memberships and policy locks. */
export async function revokeAccountAccess(trx: Transaction<Database>, userId: string) {
  await lockScimCredentialRevocation(trx, userId)
  const account = await trx
    .selectFrom('auth.user')
    .select('email')
    .where('id', '=', userId)
    .executeTakeFirstOrThrow()
  // Retirement preserves the original expiry and writes the same audit fact as a departure.
  const transfers = await trx
    .selectFrom('organization_ownership_transfers')
    .select('organization_id')
    .where('state', '=', 'pending')
    .where((eb) => eb.or([eb('initiator_user_id', '=', userId), eb('target_user_id', '=', userId)]))
    .orderBy('organization_id')
    .execute()
  for (const transfer of transfers) {
    await retirePendingOwnershipTransfer(trx, { organizationId: transfer.organization_id, userId })
  }
  await trx
    .updateTable('auth.invitation')
    .set({ status: 'canceled' })
    .where('inviterId', '=', userId)
    .where('status', '=', 'pending')
    .execute()
  await trx
    .deleteFrom('sso_recovery_nominations')
    .where((eb) => eb.or([eb('user_id', '=', userId), eb('nominated_by_user_id', '=', userId)]))
    .execute()
  // Better Auth stores both verification formats in a text column. Preserve other
  // providers' opaque state, including unrelated records that are not JSON.
  await sql`DELETE FROM auth.verification WHERE CASE WHEN pg_input_is_valid(value, 'jsonb')
    THEN (value::jsonb->>'type' = 'magic-link' AND lower(value::jsonb->>'email') = lower(${account.email}))
      OR (value::jsonb->>'type' = 'authorization_code' AND lower(value::jsonb->>'userId') = ${userId})
    ELSE false END`.execute(trx)
  await trx
    .updateTable('auth.account')
    .set({
      accessToken: null,
      refreshToken: null,
      idToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
    })
    .where('userId', '=', userId)
    .execute()
  // Remove all provider credentials, including rotated replay responses and
  // grants that have already outlived their originating browser session.
  await trx.deleteFrom('auth.oauthAccessToken').where('userId', '=', userId).execute()
  await trx.deleteFrom('auth.oauthRefreshToken').where('userId', '=', userId).execute()
  await trx.deleteFrom('auth.oauthConsent').where('userId', '=', userId).execute()
  await trx.deleteFrom('mcp_oauth_intents').where('user_id', '=', userId).execute()
  await trx.deleteFrom('mcp_oauth_grants').where('user_id', '=', userId).execute()
  await trx
    .deleteFrom('auth.apikey')
    .where(sql<string>`lower("referenceId")`, '=', userId)
    .execute()
  // Session deletion cascades to SSO proofs, fresh attempts, mailbox tokens
  // and cached role authorizations. Grants and keys own the delegation rows.
  await trx.deleteFrom('auth.session').where('userId', '=', userId).execute()
}
