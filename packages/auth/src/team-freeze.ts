import { type Database, pinDeletionCredentials } from '@hourmere/db'
import { retirePendingOwnershipTransfer } from '@hourmere/db/ownership-transfer'
import { sql, type Transaction } from 'kysely'

export class TeamMappingDetachRequiredError extends Error {
  constructor() {
    super('scim_mapping_detach_required')
  }
}

/** The caller holds the team UPDATE lock, memberships and policies. Retire
 * authority before installing the barrier, in the same transaction. */
export async function freezeTeamAccess(
  trx: Transaction<Database>,
  organizationId: string,
  at: Date,
) {
  const mapping = await trx
    .selectFrom('scim_team_mappings')
    .select('id')
    .where((eb) =>
      eb.or([
        eb('live_parent_organization_id', '=', organizationId),
        eb('live_child_organization_id', '=', organizationId),
      ]),
    )
    .executeTakeFirst()
  if (mapping) throw new TeamMappingDetachRequiredError()

  await retirePendingOwnershipTransfer(trx, { organizationId })
  // Even a previously cancelled invitation can become pending during a
  // provisioning retry. Serialize with that transition before retiring invites.
  await trx
    .selectFrom('auth.invitation')
    .select('id')
    .where('organizationId', '=', organizationId)
    .orderBy('id')
    .forUpdate()
    .execute()
  await trx
    .updateTable('auth.invitation')
    .set({ status: 'canceled' })
    .where('organizationId', '=', organizationId)
    .where('status', '=', 'pending')
    .execute()
  await trx
    .updateTable('scim_user_claims')
    .set({ invalidated_at: at })
    .where('organization_id', '=', organizationId)
    .where('completed_at', 'is', null)
    .where('invalidated_at', 'is', null)
    .execute()
  await trx
    .updateTable('scim_team_mapping_intents')
    .set({ consumed_at: sql`clock_timestamp()` })
    .where('consumed_at', 'is', null)
    .where((eb) =>
      eb.or([
        eb('parent_organization_id', '=', organizationId),
        eb('child_organization_id', '=', organizationId),
      ]),
    )
    .execute()
  await trx
    .updateTable('scim_provisioning_tokens')
    .set({
      revoked_at: at,
      token_hash: null,
      previous_token_hash: null,
      previous_valid_until: null,
    })
    .where('organization_id', '=', organizationId)
    .where('revoked_at', 'is', null)
    .execute()

  // A browser session can still use other spaces. Never sign the member out
  // globally or remove a proof/delegation scoped to another team.
  await trx
    .updateTable('auth.session')
    .set({ activeOrganizationId: null, updatedAt: at })
    .where(sql<string>`lower("activeOrganizationId")`, '=', organizationId)
    .execute()
  await trx
    .deleteFrom('team_credential_authorizations')
    .where('organization_id', '=', organizationId)
    .where('session_id', 'is not', null)
    .execute()
  // A consumed recovery attempt remains a live, one-use policy repair grant.
  await trx
    .deleteFrom('sso_attempts')
    .where('organization_id', '=', organizationId)
    .where((eb) => eb.or([eb('consumed_at', 'is', null), eb('operation', '=', 'useSsoRecovery')]))
    .execute()
  await trx.deleteFrom('sso_browser_proofs').where('organization_id', '=', organizationId).execute()
  await trx
    .deleteFrom('sso_delegation_bindings')
    .where('organization_id', '=', organizationId)
    .execute()
  await pinDeletionCredentials(trx, 'organization', organizationId)
  await trx
    .deleteFrom('auth.apikey')
    .where(sql<string>`auth.scim_api_key_organization_id(metadata)`, '=', organizationId)
    .execute()

  // One client may have multiple grants under the same user; revoke only
  // provider records with a reference to this team's exact grant generation.
  const grants = trx
    .selectFrom('mcp_oauth_grants')
    .select(sql<string>`id::text`.as('referenceId'))
    .where('organization_id', '=', organizationId)
  await sql`DELETE FROM auth.verification WHERE CASE WHEN pg_input_is_valid(value, 'jsonb')
    THEN value::jsonb->>'type' = 'authorization_code'
      AND value::jsonb->>'referenceId' IN ${grants}
    ELSE false END`.execute(trx)
  for (const table of [
    'auth.oauthAccessToken',
    'auth.oauthRefreshToken',
    'auth.oauthConsent',
  ] as const) {
    await trx.deleteFrom(table).where('referenceId', 'in', grants).execute()
  }
  await trx.deleteFrom('mcp_oauth_intents').where('organization_id', '=', organizationId).execute()
  await trx.deleteFrom('mcp_oauth_grants').where('organization_id', '=', organizationId).execute()
}
