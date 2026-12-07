import { findLiveScimMembershipBlock } from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { sql } from 'kysely'
import { z } from 'zod'
import type { SsoProviderRevision } from './sso-configuration.ts'
import { databaseClock } from './sso-mailbox-proof.ts'

export const scimClaimBinding = z.strictObject({
  claimId: z.uuid(),
  userId: z.uuid(),
  admissionRevision: z.int().positive(),
  connectionId: z.uuid(),
  bindingRevision: z.int().positive(),
  trustGeneration: z.int().positive(),
  link: z.strictObject({ id: z.uuid(), generation: z.int().positive() }).nullable(),
})
export type ScimClaimBinding = z.infer<typeof scimClaimBinding>

type ClaimActor = { userId: string; sessionId: string; mailbox: string }

/** The caller holds the verified account, team update, member and session locks. */
export async function lockScimClaimCandidate(
  trx: Db,
  { organizationId, providerId }: SsoProviderRevision,
  actor: ClaimActor,
  requestedUserId?: string,
) {
  const { userId, sessionId, mailbox } = actor
  const connection = await trx
    .selectFrom('scim_connections')
    .select(['id', 'sso_binding_revision'])
    .where('organization_id', '=', organizationId)
    .where('sso_provider_id', '=', providerId)
    .forUpdate()
    .executeTakeFirst()
  if (!connection) return undefined

  // Refuse a session identified by its SSO browser proof, even after the
  // proof deadline. The caller must separately prove the local mailbox.
  const ssoSession = await trx
    .selectFrom('sso_browser_proofs')
    .select('session_id')
    .where('session_id', '=', sessionId)
    .executeTakeFirst()
  if (ssoSession || (await findLiveScimMembershipBlock(trx, { organizationId, userId, mailbox })))
    return undefined

  const policy = await trx
    .selectFrom('sso_policies')
    .select('trust_generation')
    .where('organization_id', '=', organizationId)
    .forShare()
    .executeTakeFirst()

  // A live claim can compete even when it was issued for an invitation or its
  // User is inactive. An explicit ID never bypasses that check.
  const claims = await trx
    .selectFrom('scim_user_claims as claim')
    .innerJoin('scim_users as entry', (join) =>
      join
        .onRef('entry.id', '=', 'claim.scim_user_id')
        .onRef('entry.organization_id', '=', 'claim.organization_id')
        .onRef('entry.connection_id', '=', 'claim.connection_id'),
    )
    .select([
      'claim.id',
      'claim.scim_user_id',
      'claim.purpose',
      'claim.invitation_id',
      sql<string>`claim.expires_at::text`.as('deadline'),
    ])
    .where('claim.organization_id', '=', organizationId)
    .where('claim.connection_id', '=', connection.id)
    .where(sql<string>`lower(btrim(claim.work_email))`, '=', mailbox)
    .where('claim.completed_at', 'is', null)
    .where('claim.invalidated_at', 'is', null)
    .where('claim.expires_at', '>', sql<Date>`clock_timestamp()`)
    .where('entry.retired_at', 'is', null)
    .orderBy('claim.id')
    .forUpdate('claim')
    .execute()
  if (!claims.length) return undefined
  const entries = await trx
    .selectFrom('scim_users')
    .select(['id', 'admission_revision', 'active', 'linked_user_id', 'retired_at'])
    .select(sql<string | null>`lower(btrim(work_email))`.as('mailbox'))
    .where('organization_id', '=', organizationId)
    .where('connection_id', '=', connection.id)
    .where(
      'id',
      'in',
      claims.map((claim) => claim.scim_user_id),
    )
    .orderBy('id')
    .forUpdate()
    .execute()
  const entryById = new Map(entries.map((entry) => [entry.id, entry]))
  const linkedEntry = await trx
    .selectFrom('scim_users')
    .select('id')
    .where('organization_id', '=', organizationId)
    .where('connection_id', '=', connection.id)
    .where('linked_user_id', '=', userId)
    .where('retired_at', 'is', null)
    .executeTakeFirst()
  if (linkedEntry) return undefined
  const link = await trx
    .selectFrom('sso_identity_links')
    .select(['id', 'generation', 'proven_email'])
    .where('organization_id', '=', organizationId)
    .where('provider_id', '=', providerId)
    .where('user_id', '=', userId)
    .where('retired_at', 'is', null)
    .forUpdate()
    .executeTakeFirst()
  if (link && link.proven_email !== mailbox) return undefined
  const now = await databaseClock(trx)
  const live = claims.filter(
    (claim) =>
      entryById.get(claim.scim_user_id)?.retired_at === null &&
      Temporal.Instant.compare(claim.deadline, now) > 0,
  )
  const [claim] = live
  if (
    live.length !== 1 ||
    !claim ||
    claim.purpose !== 'sso_enrollment' ||
    claim.invitation_id !== null ||
    (requestedUserId !== undefined && claim.scim_user_id !== requestedUserId)
  )
    return undefined
  const entry = entryById.get(claim.scim_user_id)
  if (!entry?.active || entry.linked_user_id !== null || entry.mailbox !== mailbox) return undefined

  const binding: ScimClaimBinding = {
    claimId: claim.id,
    userId: entry.id,
    admissionRevision: entry.admission_revision,
    connectionId: connection.id,
    bindingRevision: connection.sso_binding_revision,
    trustGeneration: policy?.trust_generation ?? 1,
    link: link ? { id: link.id, generation: link.generation } : null,
  }
  return { binding, deadline: claim.deadline }
}

export function matchesScimClaimBinding(current: ScimClaimBinding, frozen: ScimClaimBinding) {
  return (
    current.claimId === frozen.claimId &&
    current.userId === frozen.userId &&
    current.admissionRevision === frozen.admissionRevision &&
    current.connectionId === frozen.connectionId &&
    current.bindingRevision === frozen.bindingRevision &&
    current.trustGeneration === frozen.trustGeneration &&
    current.link?.id === frozen.link?.id &&
    current.link?.generation === frozen.link?.generation
  )
}
