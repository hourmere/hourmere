import { createHmac, timingSafeEqual } from 'node:crypto'
import { findLiveScimMembershipBlock, independentSignInSources } from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { optionalAdmission } from '@hourmere/db/entitlements'
import { sql } from 'kysely'
import { z } from 'zod'
import { scimUnfinishedClaimsForMailbox } from './scim-claim-conflicts.ts'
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

type ClaimActor = { userId: string; signInSource: string; mailbox: string }

type SamlClaimCorrelation = {
  id: string
  browserDigest: string
  memberId: string
  mailboxDigest: string
  domainId: string
  domainGeneration: number
  scimClaim: ScimClaimBinding
}

/**
 * ACS is cross-site and cannot read the original browser's Strict cookie. Bind its
 * existing RelayState slot to the claim snapshot so ACS can compare current state
 * without carrying the snapshot or any account data through the IdP.
 */
export function samlClaimRelaySecret(key: Buffer, correlation: SamlClaimCorrelation) {
  const { id, browserDigest, memberId, mailboxDigest, domainId, domainGeneration, scimClaim } =
    correlation
  return createHmac('sha256', key)
    .update('hourmere-saml-directory-claim-v1:')
    .update(
      JSON.stringify([
        id,
        browserDigest,
        memberId,
        mailboxDigest,
        domainId,
        domainGeneration,
        scimClaim,
      ]),
    )
    .digest('base64url')
}

export function matchesSamlClaimRelay(
  key: Buffer,
  correlation: SamlClaimCorrelation,
  relay: string,
) {
  const secret = relay.split('.')[1]
  const expected = samlClaimRelaySecret(key, correlation)
  return (
    secret?.length === expected.length &&
    timingSafeEqual(Buffer.from(secret), Buffer.from(expected))
  )
}

/** The caller holds the verified account, team update, member and session locks. */
export async function lockScimClaimCandidate(
  trx: Db,
  { organizationId, providerId }: SsoProviderRevision,
  actor: ClaimActor,
  requestedUserId?: string,
) {
  const { userId, signInSource, mailbox } = actor
  // Browser proofs can be removed without changing the session's sign-in source.
  if (!independentSignInSources.some((source) => source === signInSource)) return undefined

  const connection = await trx
    .selectFrom('scim_connections')
    .select(['id', 'sso_binding_revision'])
    .where('organization_id', '=', organizationId)
    .where('sso_provider_id', '=', providerId)
    .forUpdate()
    .executeTakeFirst()
  if (!connection) return undefined

  const policy = await trx
    .selectFrom('sso_policies')
    .select('trust_generation')
    .where('organization_id', '=', organizationId)
    .forShare()
    .executeTakeFirst()

  // A live claim can compete even when it was issued for an invitation or its
  // User is inactive. An explicit ID never bypasses that check.
  const claims = await scimUnfinishedClaimsForMailbox(trx, {
    organizationId,
    connectionId: connection.id,
    mailbox,
  })
    .select([
      'claim.id',
      'claim.scim_user_id',
      'claim.purpose',
      'claim.invitation_id',
      sql<string>`claim.expires_at::text`.as('deadline'),
    ])
    .where('claim.expires_at', '>', sql<Date>`clock_timestamp()`)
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
  // The account and mailbox keys cover live-account blocks and detached tombstones.
  if (await findLiveScimMembershipBlock(trx, { organizationId, userId, mailbox })) return undefined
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

  if ((await optionalAdmission(trx, organizationId, 'identity.scim')) === false) return undefined
  const binding: ScimClaimBinding = {
    claimId: claim.id,
    userId: entry.id,
    // Read with the User update lock above, after any concurrent admission change.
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
